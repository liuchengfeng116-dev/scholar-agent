"""模块四核心服务：论文检索下钻、引用含金量筛选、Sickle arXiv 动态追踪与个性化推荐。"""

from __future__ import annotations

import html
import ipaddress
import logging
import math
import re
import socket
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import wait as futures_wait
from datetime import UTC, datetime
from urllib.parse import urljoin, urlparse

import httpx
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import Paper, Reference
from app.llm import client as llm

log = logging.getLogger(__name__)

_GITHUB_RE = re.compile(r"https?://(?:www\.)?github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", re.I)
_ARXIV_ID_RE = re.compile(r"(?<!\d)((?:0[7-9]|[12]\d)(?:0[1-9]|1[0-2])\.\d{4,5})(?!\d)")
_ARXIV_OLD_ID_RE = re.compile(r"\b([a-z\-]+(?:\.[A-Z]{2})?/\d{7})\b")
_ARXIV_URL_RE = re.compile(
    r"(?:arxiv\.org/(?:abs|pdf)/|arxiv[:\s/]+)((?:0[7-9]|[12]\d)(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?(?:\.pdf)?",
    re.I,
)
_PURE_ARXIV_RE = re.compile(
    r"^(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|arxiv:\s*)?"
    r"((?:0[7-9]|[12]\d)(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z\-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?(?:\.pdf)?/?$",
    re.I,
)
_PURE_DOI_RE = re.compile(
    r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/[^\s]+)$",
    re.I,
)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_NORM_TITLE_RE = re.compile(r"[^a-z0-9\u4e00-\u9fff]+")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_TOKEN_RE = re.compile(r"[a-z0-9\u4e00-\u9fff]{2,}")

# 复用共享 HTTP 连接池与搜索线程池，彻底避免慢源阻塞整条请求
_HTTP_POOL = httpx.Client(
    limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
    timeout=httpx.Timeout(connect=3.5, read=6.5, write=5.0, pool=4.0),
    follow_redirects=True,
)
_SEARCH_POOL = ThreadPoolExecutor(max_workers=12, thread_name_prefix="scout-search")
_CACHE_LOCK = threading.Lock()
_S2_COOLDOWN_UNTIL = 0.0

_TOP_VENUES = (
    "neurips", "nips", "icml", "iclr", "acl", "emnlp", "naacl", "cvpr",
    "iccv", "eccv", "aaai", "ijcai", "nature", "science", "ieee", "acm",
    "jmlr", "tpami", "transactions",
)


def _headers_s2() -> dict[str, str]:
    h = {"User-Agent": "ScholarAgent/0.1"}
    if settings.semantic_scholar_api_key:
        h["x-api-key"] = settings.semantic_scholar_api_key
    return h


def _headers_cr() -> dict[str, str]:
    ua = "ScholarAgent/0.1"
    if settings.crossref_mailto:
        ua += f" (mailto:{settings.crossref_mailto})"
    return {"User-Agent": ua}


def _headers_oa() -> dict[str, str]:
    """OpenAlex Polite Pool 头部（提供 mailto 后可获得更高稳定速率配额）。"""
    mailto = (settings.crossref_mailto or "scholar-agent@research.local").strip()
    return {"User-Agent": f"ScholarAgent/1.0 (mailto:{mailto})"}


# ----------------------------------------------------------------------------
# 1. 论文查找与 PDF 自动下钻抓取（智能路由 + 非阻塞多源并发 + RRF 相关性融合）
# ----------------------------------------------------------------------------
def _normalize_title(title: str) -> str:
    return _NORM_TITLE_RE.sub("", (title or "").lower())


def _clean_external_text(raw: str) -> str:
    """剥离 OpenAlex/Crossref HTML 实体与标签、柔化 LaTeX 英文引号与破折号噪声。"""
    if not raw:
        return ""
    s = html.unescape(str(raw))
    s = _HTML_TAG_RE.sub(" ", s)
    s = s.replace("``", '"').replace("''", '"').replace("---", "—").replace("--", "–")
    return " ".join(s.split()).strip()


def _base_arxiv_id(aid: str) -> str:
    s = (aid or "").strip()
    m = _ARXIV_ID_RE.search(s)
    if m:
        return m.group(1)
    m_old = _ARXIV_OLD_ID_RE.search(s)
    return m_old.group(1) if m_old else ""


def _extract_arxiv_id_strict(*texts: str) -> str:
    """仅从明确带有 arXiv URL/前缀的文本中提取真实 arXiv ID，避免误把 DOI 数字当成 arXiv ID。"""
    for txt in texts:
        if not txt:
            continue
        m = _ARXIV_URL_RE.search(txt)
        if m:
            return m.group(1)
    return ""


def _extract_query_intent(query: str) -> tuple[str, str]:
    """智能识别用户查询意图：arXiv URL/ID、DOI、或常规学术主题词。"""
    q = (query or "").strip()
    if not q:
        return "empty", ""
    m_ax = _PURE_ARXIV_RE.match(q)
    if m_ax:
        return "arxiv_id", m_ax.group(1)
    m_ax_url = _ARXIV_URL_RE.search(q)
    if m_ax_url and len(q) <= 120 and "arxiv.org" in q.lower():
        return "arxiv_id", m_ax_url.group(1)
    m_doi = _PURE_DOI_RE.match(q)
    if m_doi:
        return "doi", m_doi.group(1).rstrip(".,;)]}")
    return "topic", q


def _decode_openalex_abstract(inv_idx: dict | None, max_chars: int = 1600) -> str:
    """将 OpenAlex 的倒排索引摘要还原为连续可读文本（仅解码前 320 词，降低大摘要排序开销）。"""
    if not isinstance(inv_idx, dict) or not inv_idx:
        return ""
    pairs: list[tuple[int, str]] = []
    for word, positions in inv_idx.items():
        if not isinstance(positions, list) or not word:
            continue
        for pos in positions:
            if isinstance(pos, int) and pos < 320:
                pairs.append((pos, str(word)))
    if not pairs:
        return ""
    pairs.sort(key=lambda x: x[0])
    text = _clean_external_text(" ".join(w for _, w in pairs))
    if len(text) <= max_chars:
        return text
    cut = text[:max_chars]
    last_dot = cut.rfind(". ")
    return (cut[: last_dot + 1] if last_dot > max_chars * 0.6 else cut.rstrip()) + "…"


_TRANSLATE_CACHE: dict[str, str] = {}


def translate_academic_query(query: str) -> str:
    """若用户输入中文研究主题/关键词，自动转为紧凑英文学术检索词（带锁缓存 + 跳过 URL/DOI + 防注入）。"""
    q = (query or "").strip()[:300]
    if not q:
        return ""
    kind, val = _extract_query_intent(q)
    if kind in ("arxiv_id", "doi"):
        return val
    if not _CJK_RE.search(q):
        return q
    with _CACHE_LOCK:
        hit = _TRANSLATE_CACHE.get(q)
        if hit:
            return hit
    try:
        with llm.caller_scope("ScoutAgent"):
            en = llm.complete(
                q,
                system=(
                    "你是学术检索词转译器。将用户输入的中文研究问题或关键词精准转译为 2~5 个紧凑英文学术核心检索词，"
                    "保留原有英文专有名词（如 RAG、LoRA、LLM、Agent、GraphRAG），不要扩写无关近义词，"
                    "只输出纯英文检索词，不要标点、引号、解释或换行。"
                ),
                model=settings.llm_model_fast,
                temperature=0.05,
                max_tokens=48,
                enable_thinking=False,
            )
        en_clean = " ".join(re.sub(r'["\'`《》\n\r,，、;；:：]+', " ", en).split())
        if en_clean and len(en_clean) >= 3 and not _CJK_RE.search(en_clean):
            out = en_clean[:160]
            with _CACHE_LOCK:
                if len(_TRANSLATE_CACHE) >= 256:
                    _TRANSLATE_CACHE.pop(next(iter(_TRANSLATE_CACHE)))
                _TRANSLATE_CACHE[q] = out
            return out
    except Exception:  # noqa: BLE001
        log.debug("中文检索词翻译回退原词")
    return q


def _safe_join_names(items: list[str], max_n: int = 6) -> str:
    clean = [str(x).strip() for x in items if x and str(x).strip()]
    return ", ".join(clean[:max_n])


def _format_paper_hit(
    *,
    title: str,
    authors: list[str],
    year: int | None,
    venue: str,
    doi: str,
    arxiv_id: str,
    citations: int,
    influential_citations: int,
    pdf_url: str,
    url: str,
    github_url: str,
    abstract: str,
    source: str,
    src_rank: int,
) -> dict:
    from app.parsing.structure import canonicalize_paper_title, clean_venue_name

    clean_t = canonicalize_paper_title(_clean_external_text(title))
    clean_v = clean_venue_name(_clean_external_text(venue), year) if venue and not venue.startswith("arXiv") else (venue or "")
    clean_abs = _clean_external_text(abstract)
    author_list = [str(a).strip() for a in authors if a and str(a).strip()]
    return {
        "title": clean_t,
        "authors": _safe_join_names(author_list, 6),
        "author_list": author_list[:12],
        "year": year,
        "venue": clean_v,
        "doi": (doi or "").strip(),
        "arxiv_id": arxiv_id,
        "citations": int(citations or 0),
        "influential_citations": int(influential_citations or 0),
        "pdf_url": pdf_url,
        "has_pdf": bool(pdf_url or arxiv_id),
        "url": url,
        "github_url": github_url,
        "abstract": clean_abs,
        "source": source,
        "sources": [source],
        "_src_rank": src_rank,
    }


def _search_s2(query: str, limit: int) -> tuple[list[dict], str]:
    global _S2_COOLDOWN_UNTIL
    if time.time() < _S2_COOLDOWN_UNTIL:
        return [], "rate_limited"
    out: list[dict] = []
    try:
        r = _HTTP_POOL.get(
            "https://api.semanticscholar.org/graph/v1/paper/search",
            params={
                "query": query,
                "limit": limit,
                "fields": "paperId,title,authors,year,venue,citationCount,influentialCitationCount,externalIds,openAccessPdf,abstract",
            },
            headers=_headers_s2(),
            timeout=4.5,
        )
        if r.status_code == 429:
            _S2_COOLDOWN_UNTIL = time.time() + 30.0
            return [], "rate_limited"
        if r.status_code != 200:
            return out, f"http_{r.status_code}"
        for idx, item in enumerate(r.json().get("data") or [], start=1):
            t = (item.get("title") or "").strip()
            if not t:
                continue
            ext = item.get("externalIds") or {}
            oa_pdf = (item.get("openAccessPdf") or {}).get("url") or ""
            aid = _base_arxiv_id(ext.get("ArXiv") or "")
            if not oa_pdf and aid:
                oa_pdf = f"https://arxiv.org/pdf/{aid}.pdf"
            doi = ext.get("DOI") or ""
            abs_txt = (item.get("abstract") or "").strip()
            url = f"https://arxiv.org/abs/{aid}" if aid else (f"https://doi.org/{doi}" if doi else oa_pdf)
            names = [
                a.get("name")
                for a in (item.get("authors") or [])
                if isinstance(a, dict) and a.get("name")
            ]
            out.append(
                _format_paper_hit(
                    title=t,
                    authors=names,
                    year=item.get("year"),
                    venue=item.get("venue") or "",
                    doi=doi,
                    arxiv_id=aid,
                    citations=item.get("citationCount") or 0,
                    influential_citations=item.get("influentialCitationCount") or 0,
                    pdf_url=oa_pdf,
                    url=url,
                    github_url=_extract_github_url(abs_txt),
                    abstract=abs_txt,
                    source="SemanticScholar",
                    src_rank=idx,
                )
            )
        return out, "ok"
    except httpx.TimeoutException:
        return out, "timeout"
    except Exception:  # noqa: BLE001
        log.debug("Semantic Scholar 搜索异常")
        return out, "error"


def _parse_openalex_work(w: dict, src_rank: int) -> dict | None:
    t = (w.get("title") or "").strip()
    if not t:
        return None
    oa_url = (w.get("open_access") or {}).get("oa_url") or ""
    loc = w.get("primary_location") or {}
    best_oa = w.get("best_oa_location") or {}
    pdf_url = (
        loc.get("pdf_url")
        or best_oa.get("pdf_url")
        or (oa_url if ".pdf" in oa_url.lower() else "")
    )
    doi = (w.get("doi") or "").replace("https://doi.org/", "").strip()
    aid = _extract_arxiv_id_strict(
        pdf_url,
        oa_url,
        loc.get("landing_page_url") or "",
        best_oa.get("landing_page_url") or "",
        str(w.get("ids") or ""),
    )
    if not pdf_url and aid:
        pdf_url = f"https://arxiv.org/pdf/{aid}.pdf"
    abs_txt = _decode_openalex_abstract(w.get("abstract_inverted_index"))
    landing = loc.get("landing_page_url") or best_oa.get("landing_page_url") or ""
    url = f"https://arxiv.org/abs/{aid}" if aid else (f"https://doi.org/{doi}" if doi else landing or pdf_url)
    names = [
        (a.get("author") or {}).get("display_name")
        for a in (w.get("authorships") or [])
        if isinstance(a, dict) and (a.get("author") or {}).get("display_name")
    ]
    venue = ((loc.get("source") or {}).get("display_name")) or ""
    return _format_paper_hit(
        title=t,
        authors=names,
        year=w.get("publication_year"),
        venue=venue,
        doi=doi,
        arxiv_id=aid,
        citations=w.get("cited_by_count") or 0,
        influential_citations=0,
        pdf_url=pdf_url,
        url=url,
        github_url=_extract_github_url(abs_txt),
        abstract=abs_txt,
        source="OpenAlex",
        src_rank=src_rank,
    )


def _search_openalex(query: str, limit: int) -> tuple[list[dict], str]:
    out: list[dict] = []
    try:
        r = _HTTP_POOL.get(
            "https://api.openalex.org/works",
            params={"search": query, "per-page": min(25, max(8, limit))},
            headers=_headers_oa(),
            timeout=6.5,
        )
        if r.status_code == 429:
            return out, "rate_limited"
        if r.status_code != 200:
            return out, f"http_{r.status_code}"
        for idx, w in enumerate(r.json().get("results") or [], start=1):
            parsed = _parse_openalex_work(w, idx)
            if parsed:
                out.append(parsed)
        return out, "ok"
    except httpx.TimeoutException:
        return out, "timeout"
    except Exception:  # noqa: BLE001
        log.debug("OpenAlex 搜索异常")
        return out, "error"


def _sanitize_arxiv_query(query: str) -> str:
    """清洗 arXiv Lucene 保留符号（如冒号、括号），避免 'ReAct: Synergizing...' 触发字段语法错误。"""
    cleaned = re.sub(r"[:()\[\]{}\"]+", " ", query or "")
    cleaned = " ".join(cleaned.split()).strip()
    return cleaned or (query or "").strip()


def _search_arxiv(query: str, limit: int, *, exact_id: str = "") -> tuple[list[dict], str]:
    """用共享 httpx 连接池直查 arXiv Atom API（带严格 6s 超时，杜绝 arxiv.Client 阻塞拖死线程池）。"""
    out: list[dict] = []
    ns = {"atom": "http://www.w3.org/2005/Atom", "arxiv": "http://arxiv.org/schemas/atom"}
    params: dict[str, str | int] = {"start": 0, "max_results": min(20, max(4, limit))}
    if exact_id:
        params["id_list"] = exact_id
        params["max_results"] = 2
    else:
        params["search_query"] = f"all:{_sanitize_arxiv_query(query)}"
        params["sortBy"] = "relevance"
        params["sortOrder"] = "descending"
    try:
        r = _HTTP_POOL.get(
            "https://export.arxiv.org/api/query",
            params=params,
            headers={"User-Agent": "ScholarAgent/1.0"},
            timeout=6.0,
        )
        if r.status_code == 429:
            return out, "rate_limited"
        if r.status_code != 200:
            return out, f"http_{r.status_code}"
        root = ET.fromstring(r.text)
        entries = root.findall("atom:entry", ns)
        for idx, entry in enumerate(entries, start=1):
            t = (entry.findtext("atom:title", "", ns) or "").strip()
            entry_id = (entry.findtext("atom:id", "", ns) or "").strip()
            if not t or t.lower() == "error":
                continue
            aid = _extract_arxiv_id_strict(entry_id) or _base_arxiv_id(entry_id)
            abs_txt = " ".join((entry.findtext("atom:summary", "", ns) or "").split())
            comment = (entry.findtext("arxiv:comment", "", ns) or "").strip()
            doi = (entry.findtext("arxiv:doi", "", ns) or "").strip()
            pub_str = (entry.findtext("atom:published", "", ns) or "").strip()
            yr = int(pub_str[:4]) if len(pub_str) >= 4 and pub_str[:4].isdigit() else None
            cat_el = entry.find("arxiv:primary_category", ns)
            prim_cat = cat_el.attrib.get("term", "") if cat_el is not None else ""
            names = [
                (a.findtext("atom:name", "", ns) or "").strip()
                for a in entry.findall("atom:author", ns)
            ]
            pdf_url = f"https://arxiv.org/pdf/{aid}.pdf" if aid else ""
            for link in entry.findall("atom:link", ns):
                if link.attrib.get("title") == "pdf" and link.attrib.get("href"):
                    pdf_url = link.attrib["href"]
                    break
            out.append(
                _format_paper_hit(
                    title=t,
                    authors=names,
                    year=yr,
                    venue="arXiv" + (f" · {prim_cat}" if prim_cat else ""),
                    doi=doi,
                    arxiv_id=aid,
                    citations=0,
                    influential_citations=0,
                    pdf_url=pdf_url,
                    url=f"https://arxiv.org/abs/{aid}" if aid else entry_id,
                    github_url=_extract_github_url(abs_txt + " " + comment),
                    abstract=abs_txt,
                    source="arXiv",
                    src_rank=idx,
                )
            )
        return out, "ok"
    except httpx.TimeoutException:
        return out, "timeout"
    except Exception:  # noqa: BLE001
        log.debug("arXiv Atom API 搜索异常")
        return out, "error"


def _lookup_exact_doi(doi: str) -> tuple[list[dict], dict[str, str]]:
    """DOI 精确路由：并发查 OpenAlex + Crossref，返回完整元数据与开放 PDF。"""
    clean_doi = doi.strip()
    status_map: dict[str, str] = {}

    def _oa_doi() -> list[dict]:
        try:
            r = _HTTP_POOL.get(
                f"https://api.openalex.org/works/https://doi.org/{clean_doi}",
                headers=_headers_oa(),
                timeout=5.5,
            )
            if r.status_code == 200:
                parsed = _parse_openalex_work(r.json(), 1)
                status_map["OpenAlex"] = "ok"
                return [parsed] if parsed else []
            status_map["OpenAlex"] = f"http_{r.status_code}"
        except Exception:  # noqa: BLE001
            status_map["OpenAlex"] = "error"
        return []

    def _cr_doi() -> list[dict]:
        try:
            r = _HTTP_POOL.get(
                f"https://api.crossref.org/works/{clean_doi}",
                headers=_headers_cr(),
                timeout=5.5,
            )
            if r.status_code != 200:
                status_map["Crossref"] = f"http_{r.status_code}"
                return []
            m = (r.json().get("message") or {})
            titles = m.get("title") or []
            t = titles[0] if titles else ""
            if not t:
                return []
            names = [
                f"{a.get('given', '')} {a.get('family', '')}".strip()
                for a in (m.get("author") or [])
                if isinstance(a, dict)
            ]
            dp = ((m.get("published") or m.get("issued") or {}).get("date-parts") or [[]])[0]
            yr = int(dp[0]) if dp and isinstance(dp[0], int) else None
            venue = ((m.get("container-title") or [""])[0] or "").strip()
            aid = _extract_arxiv_id_strict(clean_doi, m.get("URL") or "")
            pdf_url = f"https://arxiv.org/pdf/{aid}.pdf" if aid else ""
            status_map["Crossref"] = "ok"
            return [
                _format_paper_hit(
                    title=t,
                    authors=names,
                    year=yr,
                    venue=venue,
                    doi=clean_doi,
                    arxiv_id=aid,
                    citations=m.get("is-referenced-by-count") or 0,
                    influential_citations=0,
                    pdf_url=pdf_url,
                    url=f"https://doi.org/{clean_doi}",
                    github_url="",
                    abstract=m.get("abstract") or "",
                    source="Crossref",
                    src_rank=1,
                )
            ]
        except Exception:  # noqa: BLE001
            status_map["Crossref"] = "error"
            return []

    f_oa = _SEARCH_POOL.submit(_oa_doi)
    f_cr = _SEARCH_POOL.submit(_cr_doi)
    futures_wait([f_oa, f_cr], timeout=6.5)
    batches: list[list[dict]] = []
    for fut in (f_oa, f_cr):
        if fut.done() and not fut.cancelled():
            try:
                batches.append(fut.result())
            except Exception:  # noqa: BLE001
                pass
    return _merge_and_rank_hits(batches, clean_doi), status_map


def _merge_and_rank_hits(batches: list[list[dict]], query: str) -> list[dict]:
    """多源去重合并（DOI + arXiv ID + 清洗标题）+ RRF 相关性与标题匹配融合排序。"""
    merged: list[dict] = []
    by_key: dict[str, dict] = {}
    rrf_scores: dict[int, float] = {}

    for batch in batches:
        for idx, raw_item in enumerate(batch, start=1):
            item = dict(raw_item)
            src_rank = int(item.pop("_src_rank", idx) or idx)
            norm_t = _normalize_title(item.get("title", ""))
            aid = _base_arxiv_id(item.get("arxiv_id", ""))
            doi_key = (item.get("doi") or "").strip().lower()

            existing = (
                (by_key.get(f"ax:{aid}") if aid else None)
                or (by_key.get(f"doi:{doi_key}") if doi_key else None)
                or (by_key.get(f"t:{norm_t}") if norm_t else None)
            )
            rrf_add = 1.0 / (12.0 + src_rank)

            if existing is not None:
                eid = id(existing)
                rrf_scores[eid] = rrf_scores.get(eid, 0.0) + rrf_add
                src_name = item.get("source")
                if src_name and src_name not in (existing.get("sources") or []):
                    existing.setdefault("sources", [existing.get("source")]).append(src_name)
                if (item.get("citations") or 0) > (existing.get("citations") or 0):
                    existing["citations"] = item["citations"]
                if (item.get("influential_citations") or 0) > (existing.get("influential_citations") or 0):
                    existing["influential_citations"] = item["influential_citations"]
                if not existing.get("pdf_url") and item.get("pdf_url"):
                    existing["pdf_url"] = item["pdf_url"]
                    existing["has_pdf"] = True
                if not existing.get("arxiv_id") and aid:
                    existing["arxiv_id"] = aid
                    existing["has_pdf"] = True
                    by_key[f"ax:{aid}"] = existing
                if not existing.get("doi") and doi_key:
                    existing["doi"] = item["doi"]
                    by_key[f"doi:{doi_key}"] = existing
                if len(item.get("abstract") or "") > len(existing.get("abstract") or ""):
                    existing["abstract"] = item["abstract"]
                if not existing.get("github_url") and item.get("github_url"):
                    existing["github_url"] = item["github_url"]
                if not existing.get("year") and item.get("year"):
                    existing["year"] = item["year"]
                if len(item.get("author_list") or []) > len(existing.get("author_list") or []):
                    existing["authors"] = item["authors"]
                    existing["author_list"] = item["author_list"]
                if (not existing.get("venue") or existing.get("venue", "").startswith("arXiv")) and item.get("venue") and not item["venue"].startswith("arXiv"):
                    existing["venue"] = item["venue"]
                continue

            if aid:
                by_key[f"ax:{aid}"] = item
            if doi_key:
                by_key[f"doi:{doi_key}"] = item
            if norm_t:
                by_key[f"t:{norm_t}"] = item
            rrf_scores[id(item)] = rrf_add
            merged.append(item)

    # 计算查询相关性融合分：RRF 多源排序 + 标题/词元精确匹配 + 温和引用/时效/开放 PDF 加权
    q_clean = (query or "").strip().lower()
    q_norm = _normalize_title(q_clean)
    q_tokens = [t for t in _TOKEN_RE.findall(q_clean) if len(t) >= 2]
    cur_year = datetime.now(UTC).year

    def _relevance_score(x: dict) -> float:
        base_rrf = rrf_scores.get(id(x), 0.0)
        title_low = (x.get("title") or "").lower()
        t_norm = _normalize_title(title_low)
        abs_low = (x.get("abstract") or "").lower()
        auth_low = (x.get("authors") or "").lower()

        # 精确/高度标题匹配加分
        title_bonus = 0.0
        if q_norm and t_norm:
            if q_norm == t_norm:
                title_bonus = 0.35
            elif q_norm in t_norm or t_norm in q_norm:
                title_bonus = 0.22
            elif q_tokens:
                t_hits = sum(1 for tok in q_tokens if tok in title_low)
                all_hits = sum(1 for tok in q_tokens if tok in title_low or tok in auth_low or tok in abs_low)
                title_bonus = 0.16 * (t_hits / len(q_tokens)) + 0.06 * (all_hits / len(q_tokens))

        # 温和引用影响力与时效性分
        cite_score = min(0.11, 0.024 * math.log10((x.get("citations") or 0) + 1))
        yr = x.get("year") or 0
        recency = 0.035 if yr >= cur_year - 1 else (0.02 if yr >= cur_year - 3 else 0.0)
        pdf_bonus = 0.025 if x.get("has_pdf") else 0.0
        multi_src_bonus = 0.02 * max(0, len(x.get("sources") or []) - 1)
        return base_rrf + title_bonus + cite_score + recency + pdf_bonus + multi_src_bonus

    merged.sort(key=_relevance_score, reverse=True)
    return merged


_EXT_SEARCH_CACHE: dict[str, tuple[float, list[dict], str, dict[str, str]]] = {}
_EXT_SEARCH_TTL = 1800.0  # 30 分钟 TTL 缓存（严禁缓存空结果，防网络抖动毒化缓存）


def search_external_papers_detailed(
    query: str,
    *,
    limit: int = 14,
    offset: int = 0,
    sort: str = "relevance",
    year_from: int | None = None,
    pool: ThreadPoolExecutor | None = None,
    timeout: float = 7.5,
) -> dict:
    """智能路由 + 非阻塞多源并发搜索（带分页切片、源状态透出、可选隔离线程池与线程安全防空缓存）。"""
    q = (query or "").strip()[:300]
    if not q:
        return {"items": [], "total_available": 0, "has_more": False, "query_kind": "empty", "source_status": {}}

    exec_pool = pool or _SEARCH_POOL
    wait_timeout = max(2.0, min(15.0, float(timeout or 7.5)))
    kind, target_val = _extract_query_intent(q)
    cache_key = f"{kind}:{target_val.lower()}"
    now_ts = time.time()

    pool_items: list[dict] | None = None
    source_status: dict[str, str] = {}

    with _CACHE_LOCK:
        cached = _EXT_SEARCH_CACHE.get(cache_key)
        if cached and (now_ts - cached[0]) < _EXT_SEARCH_TTL and cached[1]:
            pool_items = [dict(item) for item in cached[1]]
            kind = cached[2]
            source_status = dict(cached[3])

    if pool_items is None:
        if kind == "arxiv_id":
            # 精确 arXiv ID/URL：并发查 arXiv 原条目 + OpenAlex 补齐引用数与正式会议
            f_ax = exec_pool.submit(_search_arxiv, target_val, 2, exact_id=target_val)
            f_oa = exec_pool.submit(_search_openalex, target_val, 4)
            futures_wait([f_ax, f_oa], timeout=min(6.5, wait_timeout))
            batches: list[list[dict]] = []
            for name, fut in (("arXiv", f_ax), ("OpenAlex", f_oa)):
                if fut.done() and not fut.cancelled():
                    try:
                        res_list, st = fut.result()
                        source_status[name] = st
                        if name == "OpenAlex":
                            res_list = [x for x in res_list if _base_arxiv_id(x.get("arxiv_id", "")) == target_val]
                        batches.append(res_list)
                    except Exception:  # noqa: BLE001
                        source_status[name] = "error"
                else:
                    source_status[name] = "timeout"
            pool_items = _merge_and_rank_hits(batches, target_val)
        elif kind == "doi":
            pool_items, source_status = _lookup_exact_doi(target_val)
        else:
            # 常规主题词：三源非阻塞并发检索（超时即先行返回已完成源结果）
            f_ax = exec_pool.submit(_search_arxiv, target_val, 20)
            f_oa = exec_pool.submit(_search_openalex, target_val, 25)
            f_s2 = exec_pool.submit(_search_s2, target_val, 15)
            futures_wait([f_ax, f_oa, f_s2], timeout=wait_timeout)
            batches = []
            for name, fut in (("arXiv", f_ax), ("SemanticScholar", f_s2), ("OpenAlex", f_oa)):
                if fut.done() and not fut.cancelled():
                    try:
                        res_list, st = fut.result()
                        source_status[name] = st
                        batches.append(res_list)
                    except Exception:  # noqa: BLE001
                        source_status[name] = "error"
                else:
                    source_status[name] = "timeout"
            pool_items = _merge_and_rank_hits(batches, target_val)[:40]

        # 仅缓存非空有效结果，杜绝网络抖动导致空结果卡死 30 分钟
        if pool_items:
            with _CACHE_LOCK:
                if len(_EXT_SEARCH_CACHE) >= 160:
                    _EXT_SEARCH_CACHE.pop(next(iter(_EXT_SEARCH_CACHE)))
                _EXT_SEARCH_CACHE[cache_key] = (
                    time.time(),
                    [dict(x) for x in pool_items],
                    kind,
                    dict(source_status),
                )

    working = list(pool_items)
    if year_from:
        working = [x for x in working if (x.get("year") or 0) >= year_from]
    if sort == "citations":
        working.sort(key=lambda x: (x.get("citations") or 0, x.get("year") or 0), reverse=True)
    elif sort == "year":
        working.sort(key=lambda x: (x.get("year") or 0, x.get("citations") or 0), reverse=True)

    total_avail = len(working)
    start = max(0, int(offset))
    end = start + max(1, int(limit))
    sliced = working[start:end]
    return {
        "items": sliced,
        "total_available": total_avail,
        "has_more": end < total_avail,
        "query_kind": kind,
        "source_status": source_status,
    }


def search_external_papers(query: str, limit: int = 8) -> list[dict]:
    """兼容旧调用方（选题灵感 / 引文评估 / 元数据补全）：返回合并去重后的真实论文列表。"""
    return search_external_papers_detailed(query, limit=limit)["items"]


_ABSTRACT_TRANS_CACHE: dict[str, dict] = {}


def translate_abstract_quick(title: str, abstract: str) -> dict:
    """单篇搜索结果一键 AI 中文速览（中文标题 + 一句话核心贡献 TL;DR + 精炼中文摘要，带缓存）。"""
    clean_t = (title or "").strip()[:300]
    clean_a = (abstract or "").strip()[:2200]
    if not clean_t and not clean_a:
        return {"title_zh": "", "tldr_zh": "", "abstract_zh": ""}
    key = f"{clean_t.lower()}|{len(clean_a)}|{clean_a[:64].lower()}"
    with _CACHE_LOCK:
        cached = _ABSTRACT_TRANS_CACHE.get(key)
        if cached:
            return dict(cached)
    prompt = (
        f"论文标题：{clean_t}\n"
        f"英文摘要：{clean_a or '（无摘要，仅根据标题提炼）'}\n\n"
        "请用简洁专业、易懂的简体中文返回严格 JSON：\n"
        '{"title_zh": "必须将英文标题意译为自然准确的简体中文译名（仅可保留 LoRA/ReAct/RAG/LLM 等简短专有缩写，严禁原样照搬整句英文标题）", '
        '"tldr_zh": "一句话点明这篇论文解决什么痛点、核心方法与结论（<=45字）", '
        '"abstract_zh": "忠实流畅的中文摘要译文（若无英文摘要则返回空字符串）"}'
    )
    with llm.caller_scope("ScoutAgent"):
        res = llm.chat_json(prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
    out = {
        "title_zh": str(res.get("title_zh") or "").strip(),
        "tldr_zh": str(res.get("tldr_zh") or "").strip(),
        "abstract_zh": str(res.get("abstract_zh") or "").strip(),
    }
    with _CACHE_LOCK:
        if len(_ABSTRACT_TRANS_CACHE) >= 300:
            _ABSTRACT_TRANS_CACHE.pop(next(iter(_ABSTRACT_TRANS_CACHE)))
        _ABSTRACT_TRANS_CACHE[key] = dict(out)
    return out


_LIB_STATUS_PRIORITY = {
    "ready": 4,
    "indexing": 3,
    "parsing": 3,
    "uploaded": 3,
    "duplicate_pending": 2,
    "failed": 1,
}


def annotate_library_status(db: Session, user_id: int, hits: list[dict]) -> list[dict]:
    """轻量列投影标注外部论文的本地入库状态（支持 arXiv ID / DOI / 标题三重匹配与状态优先级）。"""
    if not hits:
        return hits
    rows = (
        db.query(Paper.id, Paper.arxiv_id, Paper.doi, Paper.title, Paper.status)
        .filter(Paper.owner_id == user_id)
        .all()
    )
    by_arxiv: dict[str, tuple[int, str]] = {}
    by_doi: dict[str, tuple[int, str]] = {}
    by_title: dict[str, tuple[int, str]] = {}

    def _put(mapping: dict[str, tuple[int, str]], k: str, pid: int, st: str) -> None:
        if not k:
            return
        prev = mapping.get(k)
        if prev is None or _LIB_STATUS_PRIORITY.get(st, 0) >= _LIB_STATUS_PRIORITY.get(prev[1], 0):
            mapping[k] = (pid, st)

    for pid, ax, doi, title, st in rows:
        _put(by_arxiv, _base_arxiv_id(ax or ""), pid, st)
        _put(by_doi, (doi or "").strip().lower(), pid, st)
        nt = _normalize_title(title or "")
        if len(nt) >= 8:
            _put(by_title, nt, pid, st)

    enriched: list[dict] = []
    for h in hits:
        aid = _base_arxiv_id(h.get("arxiv_id", ""))
        doi = (h.get("doi") or "").strip().lower()
        nt = _normalize_title(h.get("title", ""))
        matched = (
            (by_arxiv.get(aid) if aid else None)
            or (by_doi.get(doi) if doi else None)
            or (by_title.get(nt) if len(nt) >= 8 else None)
        )
        item = dict(h)
        item["in_library"] = matched is not None
        item["library_paper_id"] = matched[0] if matched else None
        item["library_status"] = matched[1] if matched else ""
        enriched.append(item)
    return enriched


def generate_idea_guidance(
    db: Session | None,
    user_id: int,
    *,
    idea: str,
    focus_direction: str = "",
    extension_history: list[str] | None = None,
    paper_ids: list[int] | None = None,
    target_venue: str = "",
    compute_budget: str = "",
    research_stage: str = "",
    force_refresh: bool = False,
) -> dict:
    """兼容转发至独立隔离的 Research Idea Engine（app.scout.idea_engine）。"""
    del db  # idea_engine 内部按阶段使用短生命周期 DB Session，绝不跨网络 I/O 占用连接
    from app.scout.idea_engine import generate_idea_guidance as _run_idea_guide

    return _run_idea_guide(
        user_id,
        idea=idea,
        focus_direction=focus_direction,
        extension_history=extension_history,
        paper_ids=paper_ids,
        target_venue=target_venue,
        compute_budget=compute_budget,
        research_stage=research_stage,
        force_refresh=force_refresh,
    )


_MAX_REMOTE_PDF_BYTES = 80 * 1024 * 1024  # 80 MB 安全下载上限
_BLOCKED_NETS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
)
_FAKE_IP_NET = ipaddress.ip_network("198.18.0.0/15")


def _is_safe_public_url(url: str) -> bool:
    """SSRF 防护：仅允许 http/https 外网公开地址，拦截环回、内网与云元数据 IP（兼容本机代理 TUN Fake-IP 198.18.0.0/15）。"""
    try:
        parsed = urlparse((url or "").strip())
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        host = parsed.hostname.strip().lower()
        if host in ("localhost", "0.0.0.0") or host.endswith((".local", ".internal")):
            return False
        # 若直接传入 IP 字面量，严禁私网/环回/保留/Fake-IP
        try:
            lit_ip = ipaddress.ip_address(host)
            if any(lit_ip in net for net in _BLOCKED_NETS) or lit_ip in _FAKE_IP_NET or lit_ip.is_multicast:
                return False
            return True
        except ValueError:
            pass
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        if not infos:
            return False
        for _, _, _, _, sockaddr in infos:
            ip = ipaddress.ip_address(sockaddr[0])
            if ip in _FAKE_IP_NET:
                continue
            if any(ip in net for net in _BLOCKED_NETS) or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
                return False
        return True
    except Exception:  # noqa: BLE001
        return False


def download_pdf_bytes(pdf_url: str, arxiv_id: str = "", title_hint: str = "") -> tuple[bytes, str] | None:
    """下载 PDF 二进制内容（逐跳 SSRF 外网校验、80MB 流式上限、20s 超时与 %PDF 头检验）。"""
    urls = []
    if pdf_url:
        urls.append(pdf_url)
    aid_clean = _base_arxiv_id(arxiv_id)
    if aid_clean:
        ax_pdf = f"https://arxiv.org/pdf/{aid_clean}.pdf"
        if ax_pdf not in urls:
            urls.append(ax_pdf)
    for start_url in urls:
        cur_url = start_url
        try:
            for _hop in range(6):
                if not _is_safe_public_url(cur_url):
                    log.warning("拦截不安全外部下载链接: %s", cur_url[:160])
                    break
                with httpx.stream(
                    "GET",
                    cur_url,
                    follow_redirects=False,
                    timeout=20,
                    headers={"User-Agent": "ScholarAgent/1.0"},
                ) as r:
                    if r.status_code in (301, 302, 303, 307, 308):
                        loc = r.headers.get("location")
                        if not loc:
                            break
                        cur_url = urljoin(cur_url, loc)
                        continue
                    if r.status_code != 200:
                        break
                    chunks: list[bytes] = []
                    total = 0
                    header_checked = False
                    for part in r.iter_bytes(chunk_size=65536):
                        if not part:
                            continue
                        total += len(part)
                        if total > _MAX_REMOTE_PDF_BYTES:
                            chunks.clear()
                            break
                        chunks.append(part)
                        if not header_checked and total >= 5:
                            head = b"".join(chunks)[:5]
                            if not head.startswith(b"%PDF"):
                                chunks.clear()
                                break
                            header_checked = True
                    if not chunks:
                        break
                    raw = b"".join(chunks)
                    if not raw.startswith(b"%PDF"):
                        break
                    raw_stem = aid_clean or title_hint[:60] or cur_url.split("?")[0].rstrip("/").split("/")[-1] or "downloaded"
                    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_stem).strip("._-") or "downloaded"
                    if safe_stem.lower().endswith(".pdf"):
                        safe_stem = safe_stem[:-4]
                    return raw, f"{safe_stem[:80]}.pdf"
        except Exception:  # noqa: BLE001
            continue
    return None


def enrich_paper_metadata_external(
    *,
    title: str = "",
    arxiv_id: str = "",
    doi: str = "",
) -> dict:
    """利用 arXiv / Crossref / OpenAlex 外部权威库自动补全文献缺失的作者、标准会议、年份、DOI、摘要与开源仓库。"""
    from app.parsing.structure import canonicalize_paper_title, clean_venue_name

    query = _base_arxiv_id(arxiv_id) or (doi or "").strip() or (title or "").strip()[:180]
    if not query:
        return {}
    hits = search_external_papers(query, limit=5)
    if not hits:
        return {}

    aid_clean = _base_arxiv_id(arxiv_id)
    doi_clean = (doi or "").strip().lower()
    norm_t = _NORM_TITLE_RE.sub("", (title or "").lower())

    best = None
    best_rank = -1
    for h in hits:
        rank = 0
        if aid_clean and _base_arxiv_id(h.get("arxiv_id") or "") == aid_clean:
            rank += 10
        if doi_clean and (h.get("doi") or "").strip().lower() == doi_clean:
            rank += 10
        ht = _NORM_TITLE_RE.sub("", (h.get("title") or "").lower())
        if norm_t and ht and (norm_t[:28] == ht[:28] or norm_t in ht or ht in norm_t):
            rank += 6
        if h.get("venue"):
            rank += 2
        if h.get("authors"):
            rank += 1
        if rank > best_rank:
            best_rank = rank
            best = h

    if not best or best_rank < 3:
        return {}

    authors_out: list[dict] = []
    raw_auth = best.get("author_list") or best.get("authors")
    if isinstance(raw_auth, str):
        for name in re.split(r"[,，;\n]+|\s+and\s+", raw_auth):
            clean = name.strip()
            if clean and len(clean) >= 2:
                authors_out.append({"name": clean, "affiliations": []})
    elif isinstance(raw_auth, list):
        for a in raw_auth:
            if isinstance(a, dict) and str(a.get("name") or "").strip():
                authors_out.append(a)
            elif isinstance(a, str) and a.strip():
                authors_out.append({"name": a.strip(), "affiliations": []})

    yr = best.get("year")
    year_val = int(yr) if isinstance(yr, int) or (isinstance(yr, str) and yr.isdigit()) else None
    return {
        "title": canonicalize_paper_title(best.get("title") or ""),
        "authors": authors_out,
        "year": year_val,
        "venue": clean_venue_name(best.get("venue") or "", year_val),
        "doi": (best.get("doi") or "").strip()[:128],
        "arxiv_id": _base_arxiv_id(best.get("arxiv_id") or ""),
        "github_url": (best.get("github_url") or "").strip()[:256],
        "abstract": (best.get("abstract") or "").strip()[:4000],
        "source": best.get("source") or "external",
    }


# ----------------------------------------------------------------------------
# 2. 「引用含金量」筛选机制（自动剔除应付式引用）
# ----------------------------------------------------------------------------
def _heuristic_ref_quality(ref: Reference, ext_meta: dict | None) -> tuple[float, str, str]:
    """结合正文引用语境、频次、会议影响力与被引次数计算引用含金量（0-100）。"""
    ctxs = ref.cite_contexts or []
    cite_count = len(ctxs)

    # 检测是否只在 [1, 2, 3, 4] 大段凑数罗列中出现
    perfunctory_hits = 0
    substantive_hits = 0
    for c in ctxs:
        snip = (c.get("snippet") or "").lower()
        if re.search(r"\[\d+(?:\s*,\s*\d+){2,}\]|\[\d+\s*[-–]\s*\d+\]", snip):
            perfunctory_hits += 1
        if any(
            kw in snip
            for kw in (
                "follow", "based on", "similar to", "unlike", "compare", "outperform",
                "table", "baseline", "architecture", "optimizer", "proposed by", "extend",
            )
        ):
            substantive_hits += 1

    score = 35.0
    score += min(25.0, cite_count * 7.0)
    score += min(20.0, substantive_hits * 10.0)
    score -= min(18.0, perfunctory_hits * 6.0)

    venue_low = (ref.venue or (ext_meta or {}).get("venue") or "").lower()
    if any(v in venue_low for v in _TOP_VENUES):
        score += 15.0

    cites = (ext_meta or {}).get("citations") or 0
    if cites > 0:
        score += min(20.0, math.log10(cites + 1) * 5.0)
    inf_cites = (ext_meta or {}).get("influential_citations") or 0
    if inf_cites >= 20:
        score += 8.0

    score = round(max(0.0, min(100.0, score)), 1)
    top_venue = any(v in venue_low for v in _TOP_VENUES)
    if substantive_hits >= 1 or cite_count >= 2 or score >= 62:
        label = "core"
        parts = [f"正文实质引用 {max(1, cite_count)} 次" if cite_count else "高影响力基石文献"]
        if cites:
            parts.append(f"外部被引 {cites} 次")
        if top_venue:
            parts.append("顶会/主流期刊")
        reason = " · ".join(parts)
    elif perfunctory_hits > 0 and substantive_hits == 0 and cite_count <= 1:
        label = "perfunctory"
        reason = "仅在引言背景中被顺带打包罗列，与本文核心方法关联较弱"
    else:
        label = "normal"
        parts = [f"正文出现 {cite_count} 次" if cite_count else "常规背景参考"]
        if cites:
            parts.append(f"外部被引 {cites} 次")
        if top_venue:
            parts.append("发表于主流期刊/会议")
        else:
            parts.append("用于常规背景或对比说明")
        reason = " · ".join(parts)
    return score, label, reason


def evaluate_references_quality(db: Session, paper_id: int, *, user_id: int | None = None) -> list[dict]:
    """评估某篇论文全部参考文献的「引用含金量」，并落库保存结果（可选属主纵深校验）。"""
    if user_id is not None:
        owned = db.query(Paper.id).filter(Paper.id == paper_id, Paper.owner_id == user_id).first()
        if not owned:
            return []
    refs = db.query(Reference).filter(Reference.paper_id == paper_id).order_by(Reference.idx.asc()).all()
    if not refs:
        return []

    # 对前 25 条做轻量外部检索补充被引次数（并行加速）
    ext_by_idx: dict[int, dict] = {}

    def _lookup(r: Reference) -> tuple[int, dict | None]:
        if not r.title or len(r.title) < 10:
            return r.idx, None
        hits = search_external_papers(r.title[:140], limit=1)
        return r.idx, (hits[0] if hits else None)

    with ThreadPoolExecutor(max_workers=4) as pool:
        for idx, meta in pool.map(_lookup, refs[:25]):
            if meta:
                ext_by_idx[idx] = meta

    results = []
    for r in refs:
        meta = ext_by_idx.get(r.idx)
        score, label, reason = _heuristic_ref_quality(r, meta)
        qobj = {
            "score": score,
            "label": label,  # core | normal | perfunctory
            "reason": reason,
            "citations": (meta or {}).get("citations", 0),
            "pdf_url": (meta or {}).get("pdf_url", ""),
            "arxiv_id": r.arxiv_id or (meta or {}).get("arxiv_id", ""),
        }
        r.quality = qobj
        results.append(
            {
                "id": r.id,
                "idx": r.idx,
                "title": r.title,
                "authors": r.authors,
                "year": r.year,
                "raw_text": r.raw_text,
                **qobj,
            }
        )
    db.commit()
    return results


# ----------------------------------------------------------------------------
# 3. arXiv 前沿动态追踪与 4 维透明个性化推荐（委托至 app.scout.frontier_engine）
# ----------------------------------------------------------------------------
def _extract_github_url(text: str) -> str:
    from app.scout.frontier_engine import extract_code_url

    return extract_code_url(text)


def track_arxiv_with_sickle(
    db: Session | None = None,
    *,
    categories: list[str] | None = None,
    days: int = 5,
    limit_per_cat: int = 20,
) -> int:
    """兼容转发至并发 Atom + 规范化 Sickle 前沿同步引擎（返回新增论文篇数）。"""
    del db
    from app.scout.frontier_engine import sync_arxiv_recent

    res = sync_arxiv_recent(categories=categories, days=days, limit_per_cat=limit_per_cat)
    return int(res.get("fetched_new", 0))


def generate_recommendations(db: Session | None, user_id: int, top_n: int = 15) -> list[dict]:
    """兼容转发至 4 维透明可校准前沿推荐引擎（返回推荐列表，供 Agent 工具与旧接口共用）。"""
    del db
    from app.scout.frontier_engine import generate_recommendations_v2

    feed = generate_recommendations_v2(user_id, top_n=top_n, auto_sync_if_empty=True)
    return feed.get("items") or []
