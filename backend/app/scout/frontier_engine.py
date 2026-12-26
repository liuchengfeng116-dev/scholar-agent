"""前沿追踪与个性化推荐引擎（arXiv Atom 并发主通道 + 规范化 Sickle 补源 + 4 维透明百分制打分）。

设计目标：
1. 彻底解决 OAI-PMH 作者缺失与旧文更新倒序问题：默认用并发 arXiv Atom API 按 submittedDate 降序抓最新前沿，
   保留规范化 Sickle (`oaipmh.arxiv.org/oai`) 作为可选补源，并通过单次批量 id_list 自动修复存量空作者元数据。
2. 零长占 DB 连接与零主键冲突：网络 I/O 与 AI 计算全程在 Session 外执行，仅在短生命周期事务内持锁安全 Upsert。
3. 4 维透明可解释百分制推荐打分（0–100，各项分值相加精确对齐总分）：
   - 兴趣关键词与 Cross-Encoder 精排（0–38 分，透出命中关键词）
   - 本地文献库逐篇缓存向量对齐（0–34 分，透出精确对齐的本地《论文名》）
   - Rocchio 赞/踩正负偏好驯化 + 封顶多用户协同（-15 ~ +12 分）
   - 温和开源代码加权（+8 分，兼容 GitHub/HuggingFace/GitLab）+ 真实 YYMM 新鲜度（0–8 分）
"""

from __future__ import annotations

import logging
import math
import re
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sickle import Sickle

from app.core.config import settings
from app.db.models import ArxivPaper, Collection, CollectionPaper, Paper, Recommendation, User
from app.db.session import SessionLocal
from app.llm import client as llm

log = logging.getLogger(__name__)

# arXiv 学科分区正则校验（允许 cs.CL / stat.ML / math.OC / quant-ph / hep-th 等标准格式）
ARXIV_CAT_RE = re.compile(r"^[a-z][a-z\-]{1,18}(?:\.[A-Za-z][A-Za-z\-]{0,16})?$")
_ARXIV_MODERN_ID_RE = re.compile(r"^(\d{2})(\d{2})\.\d{4,5}(?:v\d+)?$")
_ARXIV_ANY_ID_RE = re.compile(r"(?<!\d)((?:0[7-9]|[12]\d)(?:0[1-9]|1[0-2])\.\d{4,5})(?!\d)")
_ARXIV_OLD_ID_RE = re.compile(r"\b([a-z\-]+(?:\.[A-Z]{2})?/\d{7})\b")

# 增强版开源代码/模型仓库提取（兼容带协议 GitHub、裸域 github.com、HuggingFace、GitLab）
_CODE_URL_PATTERNS = (
    re.compile(r"https?://(?:www\.)?github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.I),
    re.compile(r"(?<![A-Za-z0-9@./])github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.I),
    re.compile(r"https?://(?:www\.)?huggingface\.co/(?:[A-Za-z0-9_.-]+/)?[A-Za-z0-9_.-]+", re.I),
    re.compile(r"https?://(?:www\.)?gitlab\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.I),
)
_CODE_URL_BLACKLIST = {
    "github.com/issues",
    "github.com/topics",
    "github.com/features",
    "github.com/pricing",
    "huggingface.co/papers",
    "huggingface.co/docs",
}

_ATOM_NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "arxiv": "http://arxiv.org/schemas/atom",
}

_ATOM_HTTP = httpx.Client(
    limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
    timeout=httpx.Timeout(connect=4.0, read=9.0, write=5.0, pool=4.0),
    follow_redirects=True,
    headers={"User-Agent": "ScholarAgent/1.0 (Frontier-Scout)"},
)

_ARXIV_SYNC_LOCK = threading.Lock()
_LAST_SYNC_AT: str = ""

# 进程级轻量向量缓存，避免每次刷新重复对同一篇本地库论文或候选 arXiv 论文调用 Embedding API
_VEC_LOCK = threading.Lock()
_PAPER_VEC_CACHE: dict[tuple[int, str], list[float]] = {}
_ARXIV_VEC_CACHE: dict[str, list[float]] = {}
_MAX_VEC_CACHE = 800

_CATEGORY_NAME_MAP = {
    "cs.CL": "Natural Language Processing & Computational Linguistics",
    "cs.LG": "Machine Learning",
    "cs.AI": "Artificial Intelligence & Agents",
    "cs.CV": "Computer Vision",
    "cs.IR": "Information Retrieval & RAG",
    "cs.SE": "Software Engineering",
    "cs.RO": "Robotics & Embodied AI",
    "cs.CR": "Security & Privacy",
    "cs.HC": "Human-Computer Interaction",
    "cs.DC": "Distributed Systems",
    "stat.ML": "Statistical Machine Learning",
}


def validate_arxiv_categories(cats: list[str] | None, *, max_items: int = 12) -> list[str]:
    """严格校验并去重 arXiv 分区列表，阻止注入与非法字段写入。"""
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in cats or []:
        c = str(raw or "").strip()
        if not c:
            continue
        if len(c) > 36 or not ARXIV_CAT_RE.match(c):
            raise ValueError(f"无效的 arXiv 学科分区：{c[:30]}")
        if c not in seen:
            seen.add(c)
            cleaned.append(c)
        if len(cleaned) > max_items:
            raise ValueError(f"arXiv 订阅分区最多支持 {max_items} 个")
    return cleaned


def validate_keywords(kws: list[str] | None, *, max_items: int = 20, max_len: int = 80) -> list[str]:
    """清理、去重并限制研究兴趣关键词数量与长度。"""
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in kws or []:
        k = " ".join(str(raw or "").split()).strip()
        if not k:
            continue
        if len(k) > max_len:
            k = k[:max_len].strip()
        low = k.lower()
        if low not in seen:
            seen.add(low)
            cleaned.append(k)
        if len(cleaned) >= max_items:
            break
    return cleaned


def extract_code_url(text: str) -> str:
    """从摘要与注释中提取标准化开源代码/模型链接。"""
    src = text or ""
    for pat in _CODE_URL_PATTERNS:
        m = pat.search(src)
        if not m:
            continue
        url = m.group(0).rstrip(".,);]'\"}>")
        if url.lower().endswith(".git"):
            url = url[:-4]
        if not url.lower().startswith(("http://", "https://")):
            url = "https://" + url
        low = url.lower().split("://", 1)[-1].removeprefix("www.")
        if any(low == blk or low.startswith(blk + "/") for blk in _CODE_URL_BLACKLIST):
            continue
        return url[:250]
    return ""


def _base_arxiv_id(raw: str) -> str:
    s = (raw or "").strip()
    m = _ARXIV_ANY_ID_RE.search(s)
    if m:
        return m.group(1)
    m_old = _ARXIV_OLD_ID_RE.search(s)
    return m_old.group(1) if m_old else ""


def arxiv_yymm_tuple(aid: str, published: str = "") -> tuple[int, int]:
    """解析 arXiv 论文真实首次提交年月 (YYYY, MM)，防止 OAI 元数据刷新把 2018 旧文伪装成最新论文。"""
    m = _ARXIV_MODERN_ID_RE.match((aid or "").strip())
    if m:
        yy, mm = int(m.group(1)), int(m.group(2))
        if 7 <= yy <= 40 and 1 <= mm <= 12:
            return (2000 + yy, mm)
    pub = (published or "").strip()
    if len(pub) >= 7 and pub[:4].isdigit() and pub[5:7].isdigit():
        return (int(pub[:4]), int(pub[5:7]))
    return (0, 0)


def _arxiv_recency_sort_key(aid: str, published: str) -> tuple[int, int, str, str]:
    ym = arxiv_yymm_tuple(aid, published)
    # 若 published 年份比真实 arXiv ID 提交年份晚超过 1 年，视为旧文修订日期，不抬升其新鲜度排序
    eff_pub = (published or "")[:10]
    if ym[0] > 0 and len(eff_pub) >= 4 and eff_pub[:4].isdigit():
        if int(eff_pub[:4]) - ym[0] > 1:
            eff_pub = f"{ym[0]:04d}-{ym[1]:02d}-01"
    return (ym[0], ym[1], eff_pub, aid or "")


def _effective_age_days(aid: str, published: str, now_dt: datetime) -> int:
    """估算真实距今天数，同时校正 OAI-PMH 改写旧论文 created 日期导致的误判。"""
    ym = arxiv_yymm_tuple(aid, published)
    pub_dt: datetime | None = None
    pub = (published or "").strip()[:10]
    if len(pub) == 10:
        try:
            pub_dt = datetime.strptime(pub, "%Y-%m-%d").replace(tzinfo=UTC)
        except ValueError:
            pub_dt = None
    if ym[0] > 0:
        ym_dt = datetime(ym[0], ym[1], 15, tzinfo=UTC)
        if pub_dt is None or (pub_dt.year - ym[0]) > 1 or (pub_dt.year == ym[0] and pub_dt.month - ym[1] > 2):
            pub_dt = ym_dt
    if pub_dt is None:
        return 365
    return max(0, (now_dt - pub_dt).days)


def _recency_bonus_pts(aid: str, published: str, now_dt: datetime) -> int:
    age = _effective_age_days(aid, published, now_dt)
    if age <= 10:
        return 8
    if age <= 25:
        return 6
    if age <= 60:
        return 4
    if age <= 150:
        return 2
    return 0


def _parse_atom_entries(xml_text: str) -> list[dict[str, str]]:
    """解析 arXiv Atom API XML，提取 100% 完整作者、分类、真实发布日期与开源链接。"""
    items: list[dict[str, str]] = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items

    for entry in root.findall("atom:entry", _ATOM_NS):
        id_raw = (entry.findtext("atom:id", "", _ATOM_NS) or "").strip()
        aid = _base_arxiv_id(id_raw)
        if not aid:
            continue
        title = " ".join((entry.findtext("atom:title", "", _ATOM_NS) or "").split()).strip()
        if not title or title.lower() == "error":
            continue
        abstract = " ".join((entry.findtext("atom:summary", "", _ATOM_NS) or "").split()).strip()
        comments = " ".join((entry.findtext("arxiv:comment", "", _ATOM_NS) or "").split()).strip()
        published = ((entry.findtext("atom:published", "", _ATOM_NS) or "").strip())[:10]

        author_names: list[str] = []
        for a_el in entry.findall("atom:author", _ATOM_NS):
            nm = " ".join((a_el.findtext("atom:name", "", _ATOM_NS) or "").split()).strip()
            if nm:
                author_names.append(nm)
        authors = ", ".join(author_names[:10])

        cats_list: list[str] = []
        for c_el in entry.findall("atom:category", _ATOM_NS):
            term = (c_el.attrib.get("term") or "").strip()
            if term and term not in cats_list:
                cats_list.append(term)
        categories = " ".join(cats_list)[:120]
        gh = extract_code_url(f"{abstract} {comments}")
        items.append(
            {
                "arxiv_id": aid,
                "title": title[:500],
                "authors": authors,
                "abstract": abstract,
                "categories": categories,
                "comments": comments,
                "published": published,
                "github_url": gh,
            }
        )
    return items


def _fetch_atom_category(cat: str, max_results: int = 20) -> list[dict[str, str]]:
    url = "https://export.arxiv.org/api/query"
    params = {
        "search_query": f"cat:{cat}",
        "sortBy": "submittedDate",
        "sortOrder": "descending",
        "max_results": str(max(5, min(max_results, 35))),
    }
    for attempt in range(2):
        try:
            r = _ATOM_HTTP.get(url, params=params)
            if r.status_code in (429, 500, 502, 503, 504) and attempt == 0:
                time.sleep(0.9)
                continue
            if r.status_code != 200:
                log.warning("arXiv Atom API [%s] 返回 %d", cat, r.status_code)
                return []
            return _parse_atom_entries(r.text)
        except Exception as exc:  # noqa: BLE001
            if attempt == 0:
                time.sleep(0.6)
                continue
            log.warning("arXiv Atom API [%s] 请求失败: %s", cat, exc)
    return []


def _fetch_atom_by_ids(arxiv_ids: list[str]) -> dict[str, dict[str, str]]:
    """单次批量按 id_list 查询 arXiv Atom API，毫秒级修复历史空作者/缺源码行。"""
    clean_ids = []
    seen: set[str] = set()
    for raw in arxiv_ids:
        aid = _base_arxiv_id(raw)
        if aid and aid not in seen:
            seen.add(aid)
            clean_ids.append(aid)
    if not clean_ids:
        return {}
    out: dict[str, dict[str, str]] = {}
    for offset in range(0, min(len(clean_ids), 60), 25):
        batch = clean_ids[offset : offset + 25]
        try:
            r = _ATOM_HTTP.get(
                "https://export.arxiv.org/api/query",
                params={"id_list": ",".join(batch), "max_results": str(len(batch))},
            )
            if r.status_code == 200:
                for it in _parse_atom_entries(r.text):
                    out[it["arxiv_id"]] = it
        except Exception as exc:  # noqa: BLE001
            log.warning("arXiv id_list 批量补全失败: %s", exc)
    return out


def _fetch_sickle_fallback(cats: list[str], days: int = 7, limit_per_cat: int = 12) -> list[dict[str, str]]:
    """规范化 Sickle OAI-PMH 补源：使用新端点 oaipmh.arxiv.org、XML 解析作者、严检分区与扫描上限。"""
    from_date = (datetime.now(UTC) - timedelta(days=max(1, min(days, 30)))).strftime("%Y-%m-%d")
    now_ym = (datetime.now(UTC).year, datetime.now(UTC).month)
    out: list[dict[str, str]] = []
    try:
        sickle = Sickle("https://oaipmh.arxiv.org/oai", max_retries=1, timeout=14)
    except Exception as exc:  # noqa: BLE001
        log.warning("Sickle OAI-PMH 初始化跳过: %s", exc)
        return out

    for cat in cats[:3]:
        set_spec = "cs" if cat.startswith("cs.") else cat.split(".")[0]
        try:
            recs = sickle.ListRecords(
                metadataPrefix="arXiv",
                **{"from": from_date, "set": set_spec},
                ignore_deleted=True,
            )
            matched_cnt = 0
            scanned = 0
            for rec in recs:
                scanned += 1
                if scanned > 80:
                    break
                meta = rec.metadata
                aid = _base_arxiv_id(((meta.get("id") or [""])[0]).strip())
                if not aid:
                    continue
                rec_cat_tokens = " ".join(x for x in (meta.get("categories") or []) if x).split()
                if cat not in rec_cat_tokens:
                    continue
                # 仅保留近 18 个月真实提交的论文，过滤历史旧文修订噪音
                ym = arxiv_yymm_tuple(aid)
                if ym[0] > 0 and (now_ym[0] * 12 + now_ym[1]) - (ym[0] * 12 + ym[1]) > 18:
                    continue
                # 直接从 XML 解析作者全名，彻底规避 Sickle rec.metadata["authors"]=[None] 缺陷
                author_names: list[str] = []
                for a_el in rec.xml.findall(".//{*}author"):
                    fore = (a_el.findtext("{*}forenames") or "").strip()
                    key = (a_el.findtext("{*}keyname") or "").strip()
                    full = f"{fore} {key}".strip()
                    if full:
                        author_names.append(full)
                title = " ".join(((meta.get("title") or [""])[0] or "").split())
                abstract = " ".join(((meta.get("abstract") or [""])[0] or "").split())
                comments = " ".join(((meta.get("comments") or [""])[0] or "").split())
                created = ((meta.get("created") or [""])[0] or "").strip()[:10]
                out.append(
                    {
                        "arxiv_id": aid,
                        "title": title[:500],
                        "authors": ", ".join(author_names[:10]),
                        "abstract": abstract,
                        "categories": " ".join(rec_cat_tokens)[:120],
                        "comments": comments,
                        "published": created,
                        "github_url": extract_code_url(f"{abstract} {comments}"),
                    }
                )
                matched_cnt += 1
                if matched_cnt >= limit_per_cat:
                    break
        except Exception as exc:  # noqa: BLE001
            log.warning("Sickle 补源分类 %s 跳过: %s", cat, exc)
    return out


def _upsert_arxiv_rows(fetched_map: dict[str, dict[str, str]]) -> tuple[int, int]:
    """在模块锁与短生命周期 DB 会话内原子写入并修复已有空作者/缺源码行，彻底杜绝 IntegrityError。"""
    if not fetched_map:
        return 0, 0
    added = 0
    updated = 0
    with _ARXIV_SYNC_LOCK:
        with SessionLocal() as db:
            aids = list(fetched_map.keys())
            existing_map = {
                row.arxiv_id: row
                for row in db.query(ArxivPaper).filter(ArxivPaper.arxiv_id.in_(aids)).all()
            }
            for aid, item in fetched_map.items():
                ex = existing_map.get(aid)
                if ex is None:
                    db.add(
                        ArxivPaper(
                            arxiv_id=aid,
                            title=item["title"],
                            authors=item["authors"],
                            abstract=item["abstract"],
                            categories=item["categories"],
                            comments=item["comments"],
                            published=item["published"],
                            github_url=item["github_url"],
                        )
                    )
                    added += 1
                else:
                    changed = False
                    if not (ex.authors or "").strip() and item["authors"]:
                        ex.authors = item["authors"]
                        changed = True
                    if not (ex.github_url or "").strip() and item["github_url"]:
                        ex.github_url = item["github_url"]
                        changed = True
                    if not (ex.published or "").strip() and item["published"]:
                        ex.published = item["published"]
                        changed = True
                    if not (ex.categories or "").strip() and item["categories"]:
                        ex.categories = item["categories"]
                        changed = True
                    if not (ex.abstract or "").strip() and item["abstract"]:
                        ex.abstract = item["abstract"]
                        changed = True
                    if changed:
                        updated += 1

            # 顺带修复已有 recommendations 表中空作者/缺源码的存量行
            recs_to_fix = (
                db.query(Recommendation)
                .filter(Recommendation.arxiv_id.in_(aids))
                .all()
            )
            for rec in recs_to_fix:
                item = fetched_map.get(rec.arxiv_id)
                if not item:
                    continue
                if not (rec.authors or "").strip() and item["authors"]:
                    rec.authors = item["authors"]
                if not (rec.github_url or "").strip() and item["github_url"]:
                    rec.github_url = item["github_url"]
                if not (rec.categories or "").strip() and item["categories"]:
                    rec.categories = item["categories"]
            db.commit()
    return added, updated


def sync_arxiv_recent(
    *,
    categories: list[str] | None = None,
    days: int = 7,
    limit_per_cat: int = 20,
) -> dict[str, Any]:
    """同步最新 arXiv 前沿论文：并发 Atom API 主通道 + Sickle 规范补源 + 存量元数据自愈。"""
    global _LAST_SYNC_AT
    default_cats = [c.strip() for c in settings.arxiv_track_categories.split(",") if c.strip()] or [
        "cs.CL",
        "cs.LG",
        "cs.AI",
    ]
    cats = validate_arxiv_categories(categories) if categories else default_cats
    if not cats:
        cats = default_cats

    fetched_map: dict[str, dict[str, str]] = {}

    # 1. 主通道：按订阅分区并发拉取 arXiv Atom API（按 submittedDate 降序，确保拿到最新论文与 100% 作者）
    target_cats = cats[:8]
    with ThreadPoolExecutor(max_workers=min(3, len(target_cats)), thread_name_prefix="arxiv-atom") as pool:
        futs = [pool.submit(_fetch_atom_category, cat, limit_per_cat) for cat in target_cats]
        for fut in futs:
            try:
                for it in fut.result(timeout=16):
                    prev = fetched_map.get(it["arxiv_id"])
                    if prev is None or (not prev["authors"] and it["authors"]):
                        fetched_map[it["arxiv_id"]] = it
            except Exception as exc:  # noqa: BLE001
                log.warning("arXiv Atom 并发拉取单项超时: %s", exc)

    # 2. 若主通道结果不足 8 篇，再启用规范化 Sickle OAI-PMH 补源
    if len(fetched_map) < 8:
        for it in _fetch_sickle_fallback(target_cats, days=days, limit_per_cat=12):
            if it["arxiv_id"] not in fetched_map:
                fetched_map[it["arxiv_id"]] = it

    # 3. 写入并自愈元数据
    added, updated = _upsert_arxiv_rows(fetched_map)
    _LAST_SYNC_AT = datetime.now(UTC).isoformat()
    return {
        "fetched_new": added,
        "updated_meta": updated,
        "total_fetched": len(fetched_map),
        "categories": target_cats,
        "synced_at": _LAST_SYNC_AT,
    }


def _repair_empty_authors_for_ids(arxiv_ids: list[str]) -> int:
    """对历史空作者 arXiv ID 做单次 id_list 批量自愈（最多 25 篇，<1s）。"""
    missing = [a for a in arxiv_ids if a][:25]
    if not missing:
        return 0
    fetched = _fetch_atom_by_ids(missing)
    if not fetched:
        return 0
    _, updated = _upsert_arxiv_rows(fetched)
    return updated


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _embed_cached_papers(paper_snaps: list[dict[str, Any]]) -> dict[int, list[float]]:
    if not paper_snaps:
        return {}
    result: dict[int, list[float]] = {}
    to_compute: list[tuple[int, tuple[int, str], str]] = []
    with _VEC_LOCK:
        for p in paper_snaps:
            key = (int(p["id"]), str(p["title"] or "")[:40])
            vec = _PAPER_VEC_CACHE.get(key)
            if vec is not None:
                result[int(p["id"])] = vec
            else:
                to_compute.append((int(p["id"]), key, f"{p['title']}. {(p.get('abstract') or '')[:480]}"))
    if to_compute:
        try:
            with llm.caller_scope("ScoutAgent"):
                vecs = llm.embed([x[2] for x in to_compute])
            with _VEC_LOCK:
                for (pid, key, _), vec in zip(to_compute, vecs, strict=False):
                    if len(_PAPER_VEC_CACHE) >= _MAX_VEC_CACHE:
                        _PAPER_VEC_CACHE.pop(next(iter(_PAPER_VEC_CACHE)))
                    _PAPER_VEC_CACHE[key] = vec
                    result[pid] = vec
        except Exception as exc:  # noqa: BLE001
            log.warning("本地库论文批量向量化失败，降级词重合: %s", exc)
    return result


def _embed_cached_arxiv(items: list[dict[str, Any]]) -> dict[str, list[float]]:
    if not items:
        return {}
    result: dict[str, list[float]] = {}
    to_compute: list[tuple[str, str]] = []
    with _VEC_LOCK:
        for it in items:
            aid = str(it["arxiv_id"])
            vec = _ARXIV_VEC_CACHE.get(aid)
            if vec is not None:
                result[aid] = vec
            else:
                to_compute.append((aid, f"{it['title']}. {(it.get('abstract') or '')[:550]}"))
    if to_compute:
        try:
            with llm.caller_scope("ScoutAgent"):
                vecs = llm.embed([x[1] for x in to_compute])
            with _VEC_LOCK:
                for (aid, _), vec in zip(to_compute, vecs, strict=False):
                    if len(_ARXIV_VEC_CACHE) >= _MAX_VEC_CACHE:
                        _ARXIV_VEC_CACHE.pop(next(iter(_ARXIV_VEC_CACHE)))
                    _ARXIV_VEC_CACHE[aid] = vec
                    result[aid] = vec
        except Exception as exc:  # noqa: BLE001
            log.warning("候选 arXiv 论文批量向量化失败: %s", exc)
    return result


def _compute_cf_boost_snapshot(my_likes: set[str], other_likes_by_user: dict[int, set[str]]) -> dict[str, float]:
    """多用户协同加分（严格封顶，避免冷启动或高频刷赞支配排序）。"""
    boost: dict[str, float] = {}
    for their_likes in other_likes_by_user.values():
        if not their_likes:
            continue
        if not my_likes:
            sim = 0.20
        else:
            inter = len(my_likes & their_likes)
            union = len(my_likes | their_likes)
            sim = inter / union if union else 0.0
        if sim <= 0:
            continue
        for aid in their_likes - my_likes:
            boost[aid] = min(6.0, boost.get(aid, 0.0) + sim * 4.5)
    return boost


def _match_keywords(text: str, keywords: list[str]) -> list[str]:
    low = (text or "").lower()
    hits: list[str] = []
    for kw in keywords:
        k = kw.strip()
        if not k:
            continue
        kl = k.lower()
        if len(kl) <= 3 and kl.isascii():
            if re.search(rf"\b{re.escape(kl)}\b", low):
                hits.append(k)
        elif kl in low:
            hits.append(k)
    return hits


def _matches_any_category(cand_cats: str, sub_cats: list[str]) -> bool:
    if not sub_cats:
        return True
    tokens = {t.strip().lower() for t in (cand_cats or "").split() if t.strip()}
    if not tokens:
        return False
    for sc in sub_cats:
        sl = sc.strip().lower()
        if sl in tokens or any(t.startswith(sl + ".") for t in tokens):
            return True
    return False


def _serialize_rec(r: Recommendation) -> dict[str, Any]:
    return {
        "id": r.id,
        "arxiv_id": r.arxiv_id,
        "title": r.title,
        "authors": r.authors or "",
        "abstract": r.abstract or "",
        "categories": r.categories or "",
        "published": r.published or "",
        "github_url": r.github_url or "",
        "has_code": bool(r.github_url),
        "score": float(r.score or 0.0),
        "score_detail": dict(r.score_detail or {}),
        "reason": r.reason or "",
        "feedback": int(r.feedback or 0),
    }


def _annotate_recs_with_library(db, user_id: int, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    from app.scout.service import annotate_library_status

    if not items:
        return []
    return annotate_library_status(db, user_id, items)


def _load_pool_stats(db, sub_cats: list[str], sub_kws: list[str]) -> dict[str, Any]:
    rows = db.query(ArxivPaper.arxiv_id, ArxivPaper.categories, ArxivPaper.published).all()
    total = len(rows)
    matched = [r for r in rows if _matches_any_category(r[1] or "", sub_cats)]
    latest_pub = ""
    if matched:
        best = max(matched, key=lambda r: _arxiv_recency_sort_key(r[0], r[2] or ""))
        latest_pub = (best[2] or "")[:10]
    elif rows:
        best = max(rows, key=lambda r: _arxiv_recency_sort_key(r[0], r[2] or ""))
        latest_pub = (best[2] or "")[:10]
    return {
        "total_candidates": total,
        "matched_category_candidates": len(matched),
        "latest_published": latest_pub,
        "last_synced_at": _LAST_SYNC_AT,
        "categories_used": sub_cats,
        "keywords_used": sub_kws,
        "fallback_used": len(matched) < 10,
    }


def _resolve_collection_scope(
    db,
    user_id: int,
    collection_id: int | None,
) -> tuple[int | None, str, set[int] | None]:
    """校验并返回专题隔离作用域：(collection_id, collection_name, allowed_paper_ids)。"""
    if collection_id is None:
        return None, "", None
    col = (
        db.query(Collection)
        .filter(Collection.id == collection_id, Collection.user_id == user_id)
        .first()
    )
    if not col:
        raise ValueError("指定的研究专题不存在或无权访问")
    pids = {
        int(r[0])
        for r in db.query(CollectionPaper.paper_id)
        .filter(CollectionPaper.collection_id == col.id)
        .all()
    }
    return int(col.id), str(col.name or ""), pids


def generate_recommendations_v2(
    user_id: int,
    *,
    top_n: int = 15,
    auto_sync_if_empty: bool = True,
    collection_id: int | None = None,
) -> dict[str, Any]:
    """4 维透明可校准前沿推荐引擎（非阻塞短会话 + 订阅分区过滤 + 逐篇库对齐 + 专题作用域隔离）。"""
    # ---------- 阶段 1：短生命周期读取用户画像、文献库、反馈与候选池 ----------
    scope_col_id: int | None = None
    scope_col_name = ""
    scope_paper_ids: set[int] | None = None
    with SessionLocal() as db:
        scope_col_id, scope_col_name, scope_paper_ids = _resolve_collection_scope(
            db, user_id, collection_id
        )
        user = db.get(User, user_id)
        interests = (user.interests or {}) if user else {}
        sub_cats = validate_arxiv_categories(interests.get("categories") or []) or ["cs.CL", "cs.LG", "cs.AI"]
        sub_kws = validate_keywords(interests.get("keywords") or [])

        all_arxiv = db.query(ArxivPaper).all()
        need_initial_sync = auto_sync_if_empty and (
            len(all_arxiv) == 0
            or sum(1 for a in all_arxiv if _matches_any_category(a.categories, sub_cats) and (a.authors or "").strip()) < 8
        )

    if need_initial_sync:
        sync_arxiv_recent(categories=sub_cats, days=7, limit_per_cat=18)

    with SessionLocal() as db:
        all_arxiv = db.query(ArxivPaper).all()
        if not all_arxiv:
            empty_stats = _load_pool_stats(db, sub_cats, sub_kws)
            empty_stats["scope_collection_id"] = scope_col_id
            empty_stats["scope_collection_name"] = scope_col_name
            empty_stats["scope_paper_count"] = 0
            return {
                "items": [],
                "liked_items": [],
                "disliked_items": [],
                "pool_stats": empty_stats,
            }

        paper_q = db.query(Paper.id, Paper.title, Paper.abstract, Paper.tags).filter(
            Paper.owner_id == user_id, Paper.status == "ready"
        )
        if scope_paper_ids is not None:
            if scope_paper_ids:
                my_papers_rows = (
                    paper_q.filter(Paper.id.in_(scope_paper_ids))
                    .order_by(Paper.id.desc())
                    .limit(24)
                    .all()
                )
            else:
                my_papers_rows = []
        else:
            my_papers_rows = paper_q.order_by(Paper.id.desc()).limit(24).all()
        # 优先取星标论文，再按最近入库补满 12 篇
        def _is_starred(tags: Any) -> bool:
            if not isinstance(tags, list):
                return False
            return any(str(t).strip().lower() in ("⭐", "star", "starred", "精选", "星标") for t in tags)

        sorted_papers = sorted(my_papers_rows, key=lambda r: (0 if _is_starred(r[3]) else 1, -r[0]))[:12]
        my_papers = [
            {"id": int(r[0]), "title": str(r[1] or ""), "abstract": str(r[2] or "")}
            for r in sorted_papers
        ]

        existing_recs_rows = (
            db.query(Recommendation)
            .filter(Recommendation.user_id == user_id)
            .order_by(Recommendation.id.desc())
            .all()
        )
        existing_by_aid: dict[str, dict[str, Any]] = {}
        for r in existing_recs_rows:
            if r.arxiv_id not in existing_by_aid:
                existing_by_aid[r.arxiv_id] = _serialize_rec(r)

        my_likes = {aid for aid, r in existing_by_aid.items() if r["feedback"] == 1}
        my_dislikes = {aid for aid, r in existing_by_aid.items() if r["feedback"] == -1}

        other_likes_rows = (
            db.query(Recommendation.user_id, Recommendation.arxiv_id)
            .filter(Recommendation.user_id != user_id, Recommendation.feedback == 1)
            .all()
        )
        other_likes_by_user: dict[int, set[str]] = {}
        for uid, aid in other_likes_rows:
            other_likes_by_user.setdefault(int(uid), set()).add(str(aid))

        arxiv_snaps = [
            {
                "arxiv_id": a.arxiv_id,
                "title": a.title or "",
                "authors": a.authors or "",
                "abstract": a.abstract or "",
                "categories": a.categories or "",
                "comments": a.comments or "",
                "published": a.published or "",
                "github_url": a.github_url or extract_code_url(f"{a.abstract or ''} {a.comments or ''}"),
            }
            for a in all_arxiv
        ]

    # ---------- 阶段 2：在 DB 会话外进行候选筛选、空作者自愈与 4 维透明计算 ----------
    matched_cat_pool = [c for c in arxiv_snaps if _matches_any_category(c["categories"], sub_cats)]
    matched_cat_pool.sort(key=lambda c: _arxiv_recency_sort_key(c["arxiv_id"], c["published"]), reverse=True)

    fallback_used = False
    if len(matched_cat_pool) >= 10:
        pool_ordered = matched_cat_pool
    else:
        fallback_used = True
        seen_aids = {c["arxiv_id"] for c in matched_cat_pool}
        rest = [c for c in arxiv_snaps if c["arxiv_id"] not in seen_aids]
        rest.sort(key=lambda c: _arxiv_recency_sort_key(c["arxiv_id"], c["published"]), reverse=True)
        pool_ordered = matched_cat_pool + rest

    # 优先选近 45 篇未踩的真实最新候选参与精排（避免陈旧空作者僵尸进入）
    cand_list = [c for c in pool_ordered if c["arxiv_id"] not in my_dislikes][:45]
    if not cand_list:
        cand_list = pool_ordered[:20]

    # 若候选或已赞/已踩论文中存在历史空作者行，单次批量 id_list 补齐（<0.8s）
    missing_author_ids = [
        c["arxiv_id"] for c in cand_list if not c["authors"].strip()
    ] + [
        r["arxiv_id"]
        for r in existing_by_aid.values()
        if r["feedback"] != 0 and not (r["authors"] or "").strip()
    ]
    if missing_author_ids:
        repaired_map = _fetch_atom_by_ids(missing_author_ids[:25])
        if repaired_map:
            _upsert_arxiv_rows(repaired_map)
            for c in cand_list:
                rep = repaired_map.get(c["arxiv_id"])
                if rep:
                    if not c["authors"].strip() and rep["authors"]:
                        c["authors"] = rep["authors"]
                    if not c["github_url"].strip() and rep["github_url"]:
                        c["github_url"] = rep["github_url"]

    # (A) 维度 1：兴趣关键词 + Cross-Encoder (gte-rerank-v2) + 单关键词最优向量对齐 (0..38 pts)
    cat_labels = [_CATEGORY_NAME_MAP.get(c, c) for c in sub_cats[:4]]
    if scope_col_id is not None and my_papers:
        interest_query = "; ".join(p["title"] for p in my_papers[:4])
    elif sub_kws:
        interest_query = ", ".join(sub_kws)
    elif my_papers:
        interest_query = "; ".join(p["title"] for p in my_papers[:4])
    else:
        interest_query = ", ".join(cat_labels)

    cand_docs = [f"{c['title']}. {c['abstract'][:680]}" for c in cand_list]
    rerank_scores: dict[int, float] = {}
    try:
        with llm.caller_scope("ScoutAgent"):
            ranked = llm.rerank(interest_query, cand_docs, top_n=len(cand_docs))
        for idx, sc in ranked:
            rerank_scores[idx] = max(0.0, min(1.0, float(sc)))
    except Exception as exc:  # noqa: BLE001
        log.warning("前沿推荐 Rerank 降级: %s", exc)

    # (B) 维度 2：本地文献库逐篇缓存向量对齐 (0..34 pts) + 维度 3：Rocchio 正负偏好向量
    liked_snaps = [existing_by_aid[aid] for aid in list(my_likes)[:8] if aid in existing_by_aid]
    disliked_snaps = [existing_by_aid[aid] for aid in list(my_dislikes)[:8] if aid in existing_by_aid]

    paper_vecs = _embed_cached_papers(my_papers)
    arxiv_vecs = _embed_cached_arxiv(cand_list + liked_snaps + disliked_snaps)
    cf_boost = _compute_cf_boost_snapshot(my_likes, other_likes_by_user)

    # 为每个订阅关键词单独取缓存向量，避免多关键词拼接稀释单方向论文的余弦匹配度
    kw_queries = sub_kws[:8] if sub_kws else cat_labels[:3]
    kw_vecs: list[tuple[str, list[float]]] = []
    try:
        with llm.caller_scope("ScoutAgent"):
            for kq in kw_queries:
                kw_vecs.append((kq, llm.embed_one(kq)))
    except Exception:  # noqa: BLE001
        kw_vecs = []

    now_dt = datetime.now(UTC)
    scored: list[tuple[dict[str, Any], float, dict[str, Any]]] = []
    q_tokens = set(re.findall(r"[a-z0-9]{2,}", interest_query.lower()))

    # 动态校准本批 Rerank 分位（兼顾绝对相关度与批内区分度，防止多词查询将相关论文压低到 0.1）
    rr_max = max(rerank_scores.values(), default=0.0)
    rr_scale = max(0.28, min(0.75, rr_max * 1.15)) if rr_max > 0.02 else 0.40

    for idx, c in enumerate(cand_list):
        aid = c["arxiv_id"]
        c_text = f"{c['title']} {c['abstract']} {c['categories']}"
        c_vec = arxiv_vecs.get(aid)

        # --- 维度 1：兴趣精排 (0..38) ---
        matched_kws = _match_keywords(c_text, sub_kws)
        best_kw_cos = 0.0
        best_kw_label = ""
        if c_vec and kw_vecs:
            for kq, kv in kw_vecs:
                sim_k = _cosine(c_vec, kv)
                if sim_k > best_kw_cos:
                    best_kw_cos = sim_k
                    best_kw_label = kq
        kw_sem_norm = max(0.0, min(1.0, (best_kw_cos - 0.30) / 0.42)) if kw_vecs and c_vec else 0.0
        # 若语义极契合某关键词且标题未直白命中，也保留纯文本命中结果为主、避免虚标
        if idx in rerank_scores:
            rr_raw = rerank_scores[idx]
            rr_norm = min(1.0, math.log1p(rr_raw * 16.0) / math.log1p(rr_scale * 16.0))
            blend_int = 0.55 * rr_norm + 0.45 * kw_sem_norm if kw_vecs and c_vec else rr_norm
            rr_pts = blend_int * 32.0
        elif kw_vecs and c_vec:
            rr_raw = kw_sem_norm
            rr_pts = kw_sem_norm * 32.0
        else:
            ctoks = set(re.findall(r"[a-z0-9]{2,}", c_text.lower()))
            rr_raw = len(q_tokens & ctoks) / max(1, min(len(q_tokens), 12))
            rr_pts = min(32.0, rr_raw * 32.0)

        kw_pts = min(6.0, len(matched_kws) * 3.0)
        interest_pts = int(round(min(38.0, rr_pts + kw_pts)))
        if not matched_kws and best_kw_label and best_kw_cos >= 0.56 and best_kw_label in sub_kws:
            matched_kws = [best_kw_label]

        # --- 维度 2：本地文献库逐篇对齐 (0..34) ---
        matched_papers: list[dict[str, Any]] = []
        top1_sim = 0.0
        if my_papers and c_vec:
            pair_sims: list[tuple[dict[str, Any], float]] = []
            for p in my_papers:
                pv = paper_vecs.get(p["id"])
                if pv:
                    pair_sims.append((p, _cosine(pv, c_vec)))
            pair_sims.sort(key=lambda x: x[1], reverse=True)
            if pair_sims:
                top1_sim = pair_sims[0][1]
                top2_sim = pair_sims[1][1] if len(pair_sims) > 1 else top1_sim
                blend = 0.65 * top1_sim + 0.35 * top2_sim
                lib_pts = int(round(max(0.0, min(1.0, (blend - 0.30) / 0.48)) * 34.0))
                matched_papers = [
                    {"id": p["id"], "title": p["title"][:90], "sim": round(s, 2)}
                    for p, s in pair_sims[:2]
                    if s >= 0.42
                ]
            else:
                lib_pts = 0
        else:
            lib_pts = 0

        # --- 维度 3：Rocchio 正负偏好驯化 + 封顶多用户协同 (-15..+12) ---
        pos_pts = 0.0
        neg_pts = 0.0
        if c_vec:
            pos_sims = [
                _cosine(c_vec, arxiv_vecs[s["arxiv_id"]])
                for s in liked_snaps
                if s["arxiv_id"] != aid and s["arxiv_id"] in arxiv_vecs
            ]
            if pos_sims:
                best_pos = max(pos_sims)
                if best_pos > 0.46:
                    pos_pts = min(8.0, ((best_pos - 0.46) / 0.34) * 8.0)
            if aid in my_likes:
                pos_pts = max(pos_pts, 6.0)

            neg_sims = [
                _cosine(c_vec, arxiv_vecs[s["arxiv_id"]])
                for s in disliked_snaps
                if s["arxiv_id"] in arxiv_vecs
            ]
            if neg_sims:
                best_neg = max(neg_sims)
                if best_neg > 0.50:
                    neg_pts = min(15.0, ((best_neg - 0.50) / 0.30) * 15.0)
        cf_pts = float(cf_boost.get(aid, 0.0))
        feedback_pts = int(round(max(-15.0, min(12.0, pos_pts + cf_pts - neg_pts))))

        # --- 维度 4：温和开源代码加权 (+8) + 真实新鲜度 (0..8) ---
        code_pts = 8 if c["github_url"] else 0
        recency_pts = _recency_bonus_pts(aid, c["published"], now_dt)

        raw_total = interest_pts + lib_pts + feedback_pts + code_pts + recency_pts
        total_pts = max(5, min(99, raw_total))
        score = round(total_pts / 100.0, 4)

        detail = {
            "version": 2,
            "total": total_pts,
            "interest_match": interest_pts,
            "interest_max": 38,
            "library_alignment": lib_pts,
            "library_max": 34,
            "feedback_adjust": feedback_pts,
            "collaborative_bonus": round(cf_pts, 1),
            "code_bonus": code_pts,
            "recency_bonus": recency_pts,
            "matched_papers": matched_papers,
            "matched_keywords": matched_kws[:4],
            "rerank_raw": round(rr_raw, 3),
            "semantic_sim": round(top1_sim, 3),
            "cold_start": len(my_papers) == 0,
        }
        scored.append((c, score, detail))

    scored.sort(key=lambda x: (x[1], _arxiv_recency_sort_key(x[0]["arxiv_id"], x[0]["published"])), reverse=True)
    top_items = scored[: max(1, min(top_n, 25))]

    # ---------- 阶段 3：单次批量生成有据可依的中文推荐理由（仅针对缺失或旧版理由） ----------
    need_reason: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for c, _, detail in top_items:
        ex = existing_by_aid.get(c["arxiv_id"])
        ex_v2 = bool(ex and isinstance(ex.get("score_detail"), dict) and ex["score_detail"].get("version") == 2)
        if not ex or not (ex.get("reason") or "").strip() or not ex_v2:
            need_reason.append((c, detail))

    reasons_map: dict[str, str] = {}
    if need_reason:
        lines: list[str] = []
        for c, det in need_reason[:15]:
            mp_str = "、".join(f"《{m['title'][:36]}》" for m in det["matched_papers"]) or "无直接本地对齐"
            kw_str = "、".join(det["matched_keywords"]) or "订阅方向语义相关"
            code_str = "含开源代码" if c["github_url"] else "暂无开源链接"
            lines.append(
                f"- {c['arxiv_id']} | 标题：《{c['title'][:120]}》 | 对齐本地库：{mp_str} | 命中兴趣：{kw_str} | {code_str} | 摘要：{c['abstract'][:220]}"
            )
        prompt = (
            f"用户订阅分区：{', '.join(sub_cats)}；研究关键词：{', '.join(sub_kws) or '综合 AI 研究'}。\n"
            "请为以下每篇 arXiv 前沿论文写一句精准、具体、自然易懂的中文推荐理由（35~65 字）：\n"
            "要求：① 明确指出核心方法/解决的痛点；② 结合提供的「对齐本地库论文」或「命中兴趣」说明为何值得读；③ 若含开源代码点出便于复现；严禁空洞套话。\n\n"
            + "\n".join(lines)
            + '\n\n返回严格 JSON：{"reasons": {"arxiv_id": "推荐理由"}}'
        )
        try:
            with llm.caller_scope("ScoutAgent"):
                res = llm.chat_json(
                    prompt,
                    model=settings.llm_model_fast,
                    temperature=0.2,
                    max_tokens=2048,
                    enable_thinking=False,
                )
            raw_reasons = res.get("reasons") if isinstance(res, dict) else {}
            if isinstance(raw_reasons, dict):
                reasons_map = {str(k).strip(): str(v).strip() for k, v in raw_reasons.items() if v}
        except Exception as exc:  # noqa: BLE001
            log.warning("前沿推荐理由批量生成降级: %s", exc)

    # ---------- 阶段 4：短生命周期原子 Upsert（专题模式下不覆写/不删除全库推荐分值与反馈） ----------
    top_aids: list[str] = []
    is_scoped = scope_col_id is not None
    with SessionLocal() as db:
        existing_objs = {
            r.arxiv_id: r
            for r in db.query(Recommendation).filter(Recommendation.user_id == user_id).all()
        }
        scoped_out_rows: list[dict[str, Any]] = []
        for c, score, detail in top_items:
            aid = c["arxiv_id"]
            top_aids.append(aid)
            ex_obj = existing_objs.get(aid)
            fallback_parts = []
            if detail["matched_papers"]:
                fallback_parts.append(f"与您库中《{detail['matched_papers'][0]['title'][:32]}》主题高度呼应")
            if detail["matched_keywords"]:
                fallback_parts.append(f"命中关注方向 {', '.join(detail['matched_keywords'][:2])}")
            if c["github_url"]:
                fallback_parts.append("附带开源代码便于快速复现")
            fallback_reason = "，".join(fallback_parts) or f"与您的 {sub_cats[0]} 研究方向综合匹配度 {detail['total']}%"
            reason = (
                reasons_map.get(aid)
                or (
                    ex_obj.reason
                    if not is_scoped and ex_obj and ex_obj.reason and (ex_obj.score_detail or {}).get("version") == 2
                    else ""
                )
                or fallback_reason
            )
            if ex_obj is None:
                ex_obj = Recommendation(
                    user_id=user_id,
                    arxiv_id=aid,
                    title=c["title"],
                    authors=c["authors"],
                    abstract=c["abstract"],
                    categories=c["categories"],
                    published=c["published"],
                    github_url=c["github_url"],
                    score=score,
                    score_detail=detail,
                    reason=reason,
                    feedback=0,
                )
                db.add(ex_obj)
                db.flush()
                existing_objs[aid] = ex_obj
            elif not is_scoped:
                # 严禁覆写 ex_obj.feedback！同步修复可能过时/空白的元数据
                ex_obj.title = c["title"] or ex_obj.title
                if c["authors"]:
                    ex_obj.authors = c["authors"]
                if c["abstract"]:
                    ex_obj.abstract = c["abstract"]
                if c["categories"]:
                    ex_obj.categories = c["categories"]
                if c["published"]:
                    ex_obj.published = c["published"]
                if c["github_url"]:
                    ex_obj.github_url = c["github_url"]
                ex_obj.score = score
                ex_obj.score_detail = detail
                ex_obj.reason = reason

            if is_scoped:
                row_ser = _serialize_rec(ex_obj)
                row_ser["score"] = score
                row_ser["score_detail"] = detail
                row_ser["reason"] = reason
                scoped_out_rows.append(row_ser)

        # 仅全库模式清理落榜且无反馈的陈旧推荐行；专题模式严禁触碰全库推荐缓存
        if not is_scoped:
            top_aid_set = set(top_aids)
            for aid_old, obj_old in list(existing_objs.items()):
                if obj_old.feedback == 0 and aid_old not in top_aid_set:
                    db.delete(obj_old)
                    existing_objs.pop(aid_old, None)

        db.commit()

        # 组装当前推荐列表 + 全量已赞收藏 + 全量已踩屏蔽 + 候选池遥测
        top_serialized = (
            scoped_out_rows
            if is_scoped
            else [_serialize_rec(existing_objs[aid]) for aid in top_aids if aid in existing_objs]
        )
        liked_rows = (
            db.query(Recommendation)
            .filter(Recommendation.user_id == user_id, Recommendation.feedback == 1)
            .order_by(Recommendation.score.desc(), Recommendation.id.desc())
            .all()
        )
        disliked_rows = (
            db.query(Recommendation)
            .filter(Recommendation.user_id == user_id, Recommendation.feedback == -1)
            .order_by(Recommendation.id.desc())
            .all()
        )

        items_out = _annotate_recs_with_library(db, user_id, top_serialized)
        liked_out = _annotate_recs_with_library(db, user_id, [_serialize_rec(r) for r in liked_rows])
        disliked_out = _annotate_recs_with_library(db, user_id, [_serialize_rec(r) for r in disliked_rows])
        pool_stats = _load_pool_stats(db, sub_cats, sub_kws)
        pool_stats["fallback_used"] = fallback_used
        pool_stats["scope_collection_id"] = scope_col_id
        pool_stats["scope_collection_name"] = scope_col_name
        pool_stats["scope_paper_count"] = len(my_papers)

    return {
        "items": items_out,
        "liked_items": liked_out,
        "disliked_items": disliked_out,
        "pool_stats": pool_stats,
    }


def get_frontier_feed(
    user_id: int,
    *,
    refresh: bool = False,
    top_n: int = 15,
    collection_id: int | None = None,
) -> dict[str, Any]:
    """获取前沿追踪完整工作台数据：专题模式下按当前专题文献实时重排（命中向量缓存），全库模式优先直出缓存。"""
    if refresh or collection_id is not None:
        return generate_recommendations_v2(
            user_id,
            top_n=top_n,
            auto_sync_if_empty=True,
            collection_id=collection_id,
        )

    with SessionLocal() as db:
        user = db.get(User, user_id)
        interests = (user.interests or {}) if user else {}
        sub_cats = validate_arxiv_categories(interests.get("categories") or []) or ["cs.CL", "cs.LG", "cs.AI"]
        sub_kws = validate_keywords(interests.get("keywords") or [])

        active_rows = (
            db.query(Recommendation)
            .filter(Recommendation.user_id == user_id, Recommendation.feedback >= 0)
            .order_by(Recommendation.score.desc(), Recommendation.id.desc())
            .limit(top_n)
            .all()
        )
        has_v2 = bool(
            active_rows
            and all(isinstance(r.score_detail, dict) and r.score_detail.get("version") == 2 for r in active_rows[:5])
            and any((r.authors or "").strip() for r in active_rows[:5])
        )
        if not has_v2:
            need_recompute = True
        else:
            need_recompute = False
            liked_rows = (
                db.query(Recommendation)
                .filter(Recommendation.user_id == user_id, Recommendation.feedback == 1)
                .order_by(Recommendation.score.desc(), Recommendation.id.desc())
                .all()
            )
            disliked_rows = (
                db.query(Recommendation)
                .filter(Recommendation.user_id == user_id, Recommendation.feedback == -1)
                .order_by(Recommendation.id.desc())
                .all()
            )
            items_out = _annotate_recs_with_library(db, user_id, [_serialize_rec(r) for r in active_rows])
            liked_out = _annotate_recs_with_library(db, user_id, [_serialize_rec(r) for r in liked_rows])
            disliked_out = _annotate_recs_with_library(db, user_id, [_serialize_rec(r) for r in disliked_rows])
            pool_stats = _load_pool_stats(db, sub_cats, sub_kws)

    if need_recompute:
        return generate_recommendations_v2(user_id, top_n=top_n, auto_sync_if_empty=True)

    return {
        "items": items_out,
        "liked_items": liked_out,
        "disliked_items": disliked_out,
        "pool_stats": pool_stats,
    }


def extract_interests_from_library(
    user_id: int,
    *,
    collection_id: int | None = None,
) -> dict[str, Any]:
    """根据用户本地文献库（或指定研究专题）自动归纳推荐的 arXiv 学科分区与高区分度研究兴趣关键词。"""
    with SessionLocal() as db:
        _, scope_name, scope_pids = _resolve_collection_scope(db, user_id, collection_id)
        q = db.query(Paper.title, Paper.abstract, Paper.keywords, Paper.tags).filter(
            Paper.owner_id == user_id, Paper.status == "ready"
        )
        if scope_pids is not None:
            if not scope_pids:
                raise ValueError(f"专题「{scope_name}」暂无已完成解析的论文，请先导入或归入文献")
            rows = q.filter(Paper.id.in_(scope_pids)).order_by(Paper.id.desc()).limit(24).all()
        else:
            rows = q.order_by(Paper.id.desc()).limit(24).all()
        if not rows:
            raise ValueError(
                f"专题「{scope_name}」暂无已完成解析的论文，请先归入至少 1 篇已就绪论文"
                if scope_pids is not None
                else "文献库中暂无已完成解析的论文，请先上传或导入至少 1 篇论文"
            )
        paper_lines = [
            f"- 《{str(t or '')[:120]}》 | 关键词：{', '.join(k[:4] if isinstance(k, list) else [])} | 摘要：{str(a or '')[:180]}"
            for t, a, k, _ in rows
        ]

    valid_cats_hint = ", ".join(_CATEGORY_NAME_MAP.keys())
    prompt = (
        "请分析以下学者个人文献库中的已读论文，归纳其最核心的前沿追踪订阅配置：\n"
        + "\n".join(paper_lines[:20])
        + f"\n\n可选常见 arXiv 学科分区（也可包含其它标准 arXiv 分区）：{valid_cats_hint}\n"
        "请返回严格 JSON：\n"
        '{"categories": ["2到4个最匹配的 arXiv 分区代码，如 cs.CL"], '
        '"keywords": ["6到8个精准、高区分度的学术主题短语，优先使用英文标准术语如 Retrieval-Augmented Generation、AI Agent、LoRA"], '
        '"rationale": "一句简洁中文说明您的文献库研究画像聚焦方向（<=50字）"}'
    )
    try:
        with llm.caller_scope("ScoutAgent"):
            res = llm.chat_json(
                prompt,
                model=settings.llm_model_fast,
                temperature=0.15,
                max_tokens=1024,
                enable_thinking=False,
            )
        raw_cats = res.get("categories") if isinstance(res, dict) else []
        raw_kws = res.get("keywords") if isinstance(res, dict) else []
        rationale = str((res or {}).get("rationale") or "").strip()

        clean_cats: list[str] = []
        for c in raw_cats or []:
            cs = str(c or "").strip()
            if ARXIV_CAT_RE.match(cs) and cs not in clean_cats:
                clean_cats.append(cs)
        clean_kws = validate_keywords(raw_kws or [], max_items=10)
        if not clean_cats:
            clean_cats = ["cs.CL", "cs.LG", "cs.AI"]
        if not clean_kws:
            clean_kws = ["Large Language Model", "Retrieval-Augmented Generation", "AI Agent"]
        return {
            "categories": clean_cats[:5],
            "keywords": clean_kws[:8],
            "rationale": rationale or f"已基于您文献库中的 {len(paper_lines)} 篇论文归纳核心研究方向",
            "paper_count": len(paper_lines),
        }
    except Exception as exc:  # noqa: BLE001
        log.warning("从文献库提取兴趣画像降级: %s", exc)
        return {
            "categories": ["cs.CL", "cs.LG", "cs.AI"],
            "keywords": ["Large Language Model", "Retrieval-Augmented Generation", "AI Agent", "Transformer"],
            "rationale": f"已基于您文献库中的 {len(paper_lines)} 篇论文生成默认 AI 前沿订阅配置",
            "paper_count": len(paper_lines),
        }
