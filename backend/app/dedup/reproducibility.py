"""GitHub 开源代码可复现性评估引擎（支持 GitHub API + 限流 HTML/文件清单自动降级 + 论文披露度四维量化）。"""

from __future__ import annotations

import logging
import math
import re
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import Block, Paper

log = logging.getLogger(__name__)

_GH_URL_RE = re.compile(r"https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)", re.I)
_GH_BLACKLIST_OWNERS = {
    "issues",
    "topics",
    "features",
    "pricing",
    "explore",
    "settings",
    "notifications",
    "marketplace",
    "sponsors",
    "orgs",
    "users",
    "login",
    "signup",
}

_HYPERPARAM_RE = re.compile(
    r"\b(learning\s+rate|batch\s+size|dropout|adamw?|warmup|epochs?|weight\s+decay|beta_?1|beta_?2|optimizer)\b|β1|β2",
    re.I,
)
_HARDWARE_RE = re.compile(
    r"\b(gpus?|tpus?|v100|a100|p100|h100|a800|rtx\s*\d{4}|nvidia|cuda|flops?|petaflops?)\b",
    re.I,
)
_DATASET_RE = re.compile(
    r"\b(wmt|imagenet|squad|glue|superglue|cifar|coco|mmlu|hotpotqa|fever|alfworld|webshop|benchmark|dataset|corpus)\b",
    re.I,
)

_COUNT_ABBR_RE = re.compile(r"^\s*([0-9][0-9,\.]*)\s*([kmbKMB]?)\s*$")


def parse_github_owner_repo(url: str) -> tuple[str, str] | None:
    """解析标准化 (owner, repo)，自动剔除 .git 后缀、子路径与非仓库保留路径。"""
    m = _GH_URL_RE.search((url or "").strip())
    if not m:
        return None
    owner = m.group(1).strip()
    repo = m.group(2).strip().rstrip(".,);]'\"}>")
    if repo.lower().endswith(".git"):
        repo = repo[:-4]
    if not owner or not repo:
        return None
    if owner.lower() in _GH_BLACKLIST_OWNERS:
        return None
    return (owner, repo)


def _parse_human_count(raw: str) -> int:
    s = (raw or "").replace(",", "").strip()
    m = _COUNT_ABBR_RE.match(s)
    if not m:
        digits = re.search(r"[0-9][0-9,]*", s)
        return int(digits.group(0).replace(",", "")) if digits else 0
    val = float(m.group(1))
    unit = m.group(2).lower()
    if unit == "k":
        val *= 1_000
    elif unit == "m":
        val *= 1_000_000
    elif unit == "b":
        val *= 1_000_000_000
    return max(0, int(round(val)))


def discover_github_url_from_paper(db: Session, paper: Paper) -> str:
    """若元数据缺失 github_url，自动扫描摘要与前 18 个解析块提取官方仓库链接。"""
    if (paper.github_url or "").strip():
        parsed = parse_github_owner_repo(paper.github_url)
        if parsed:
            return f"https://github.com/{parsed[0]}/{parsed[1]}"
    texts = [paper.abstract or ""]
    blocks = (
        db.query(Block.content)
        .filter(Block.paper_id == paper.id)
        .order_by(Block.page.asc(), Block.order.asc())
        .limit(18)
        .all()
    )
    texts.extend(b[0] or "" for b in blocks)
    for t in texts:
        parsed = parse_github_owner_repo(t)
        if parsed:
            return f"https://github.com/{parsed[0]}/{parsed[1]}"
    return ""


def _detect_artifacts(file_names_lower: list[str], html_text: str = "") -> dict[str, bool]:
    """检测仓库根目录文件或 HTML 内容中的工程复现要素。"""
    hay = " ".join(file_names_lower) + " " + html_text.lower()
    has_readme = any(n.startswith("readme") for n in file_names_lower) or ('"readme.md"' in hay) or ("readme" in file_names_lower)
    dep_tokens = ("requirements.txt", "pyproject.toml", "setup.py", "setup.cfg", "environment.yml", "environment.yaml", "poetry.lock", "conda", "pipfile")
    has_deps = any(t in hay for t in dep_tokens)
    script_tokens = ("train.py", "eval.py", "evaluate.py", "run.py", "run_", "scripts", "examples", "notebooks", "train", "fine-tun", "finetun")
    has_scripts = any(t in hay for t in script_tokens)
    has_docker = ("dockerfile" in hay) or ("docker-compose" in hay)
    has_weights = any(t in hay for t in ("checkpoint", "pretrained", "huggingface", "weights", "model zoo", "model_zoo"))
    return {
        "has_readme": has_readme,
        "has_deps": has_deps,
        "has_scripts": has_scripts,
        "has_docker": has_docker,
        "has_weights": has_weights,
    }


def _inspect_html_fallback(client: httpx.Client, owner: str, repo: str) -> dict[str, Any]:
    """当 GitHub API 触发匿名限流 (403/429) 时，自动降级解析仓库主页 HTML。"""
    url = f"https://github.com/{owner}/{repo}"
    try:
        r = client.get(url)
    except Exception as exc:  # noqa: BLE001
        log.debug("GitHub HTML fallback failed for %s/%s: %s", owner, repo, exc)
        return {"reachable": False, "source": "unreachable", "owner": owner, "repo": repo}

    if r.status_code != 200:
        return {"reachable": False, "source": f"http_{r.status_code}", "owner": owner, "repo": repo}

    html = r.text
    # 提取 stars
    stars = 0
    for pat in (
        re.compile(r'id="repo-stars-counter-star"[^>]*title="([0-9,\.kKmM]+)"'),
        re.compile(r'id="repo-stars-counter-star"[^>]*>\s*([0-9,\.kKmM]+)\s*<'),
        re.compile(r'aria-label="([0-9,]+)\s+users?\s+starred\s+this\s+repository"', re.I),
        re.compile(r'<strong>\s*([0-9,\.kKmM]+)\s*</strong>\s*stars', re.I),
    ):
        m = pat.search(html)
        if m:
            stars = _parse_human_count(m.group(1))
            if stars > 0:
                break

    # 提取 forks
    forks = 0
    for pat in (
        re.compile(r'id="repo-network-counter"[^>]*title="([0-9,\.kKmM]+)"'),
        re.compile(r'id="repo-network-counter"[^>]*>\s*([0-9,\.kKmM]+)\s*<'),
        re.compile(r'<strong>\s*([0-9,\.kKmM]+)\s*</strong>\s*forks', re.I),
    ):
        m = pat.search(html)
        if m:
            forks = _parse_human_count(m.group(1))
            if forks > 0:
                break

    # 提取主语言
    language = ""
    m_lang = re.search(r'itemprop="programmingLanguage">\s*([^<]+?)\s*<', html)
    if not m_lang:
        m_lang = re.search(r'/search\?l=([A-Za-z0-9%+#.-]+)', html)
    if m_lang:
        language = m_lang.group(1).replace("%2B", "+").replace("%23", "#").strip()[:28]

    # 提取开源协议
    license_name = ""
    m_lic = re.search(r'\b(Apache-2\.0|MIT|BSD-3-Clause|BSD-2-Clause|GPL-3\.0|GPL-2\.0|LGPL-3\.0|MPL-2\.0|CC-BY-4\.0)\s*(?:license)?\b', html, re.I)
    if m_lic:
        license_name = m_lic.group(1)

    archived = "this repository has been archived" in html.lower()

    # 提取文件树链接中的文件名
    file_names = re.findall(r'"name"\s*:\s*"([^"]{1,64})"\s*,\s*"path"', html)
    if not file_names:
        file_names = re.findall(r'title="([A-Za-z0-9_.\-]{1,48})"', html)
    arts = _detect_artifacts([f.lower() for f in file_names[:120]], html[:120_000])

    pushed_at = ""
    m_dt = re.search(r'<relative-time[^>]*datetime="([^"]+)"', html)
    if m_dt:
        pushed_at = m_dt.group(1)[:10]

    return {
        "reachable": True,
        "source": "github_html",
        "owner": owner,
        "repo": repo,
        "stars": stars,
        "forks": forks,
        "language": language,
        "license": license_name,
        "archived": archived,
        "pushed_at": pushed_at,
        "artifacts": arts,
    }


def inspect_github_repo(owner: str, repo: str) -> dict[str, Any]:
    """探测 GitHub 仓库元数据与文件结构（优先官方 API，403/429 自动降级 HTML 解析）。"""
    api_headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "ScholarAgent/1.0",
    }
    if settings.github_token:
        api_headers["Authorization"] = f"Bearer {settings.github_token}"

    with httpx.Client(
        timeout=httpx.Timeout(connect=3.5, read=5.0, write=3.5, pool=3.5),
        follow_redirects=True,
        headers={"User-Agent": "ScholarAgent/1.0"},
    ) as client:
        try:
            r = client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=api_headers)
            if r.status_code == 200:
                meta = r.json()
                file_names: list[str] = []
                try:
                    rc = client.get(f"https://api.github.com/repos/{owner}/{repo}/contents", headers=api_headers)
                    if rc.status_code == 200 and isinstance(rc.json(), list):
                        file_names = [str(it.get("name") or "").lower() for it in rc.json()[:100]]
                except Exception:  # noqa: BLE001
                    pass
                arts = _detect_artifacts(file_names, "")
                lic = meta.get("license") or {}
                return {
                    "reachable": True,
                    "source": "github_api",
                    "owner": owner,
                    "repo": repo,
                    "stars": int(meta.get("stargazers_count") or 0),
                    "forks": int(meta.get("forks_count") or 0),
                    "language": str(meta.get("language") or ""),
                    "license": str(lic.get("spdx_id") or lic.get("name") or ""),
                    "archived": bool(meta.get("archived")),
                    "pushed_at": str(meta.get("pushed_at") or "")[:10],
                    "artifacts": arts,
                }
        except Exception as exc:  # noqa: BLE001
            log.debug("GitHub API failed for %s/%s: %s", owner, repo, exc)

        # API 触发限流或异常时无缝回退主页 HTML
        return _inspect_html_fallback(client, owner, repo)


def analyze_paper_repro_signals(db: Session, paper: Paper) -> dict[str, bool]:
    """从论文摘要与正文中提取三大复现披露信号：超参细节、硬件算力、公开数据集/基准。"""
    chunks = [paper.abstract or ""]
    rows = (
        db.query(Block.content)
        .filter(Block.paper_id == paper.id)
        .order_by(Block.page.asc(), Block.order.asc())
        .limit(50)
        .all()
    )
    chunks.extend(r[0] or "" for r in rows)
    blob = "\n".join(chunks)
    return {
        "has_hyperparams": bool(_HYPERPARAM_RE.search(blob)),
        "has_hardware": bool(_HARDWARE_RE.search(blob)),
        "has_datasets": bool(_DATASET_RE.search(blob)),
    }


def _compute_grade(score: int) -> str:
    if score >= 85:
        return "A+"
    if score >= 72:
        return "A"
    if score >= 55:
        return "B"
    return "C"


def evaluate_paper_reproducibility(
    db: Session,
    paper: Paper,
    *,
    force: bool = False,
    repo_info_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """执行论文四维 GitHub 代码可复现性评分并持久化到 paper.stats。"""
    existing_stats = dict(paper.stats or {})
    cached = existing_stats.get("reproducibility")
    if not force and isinstance(cached, dict) and "score" in cached and repo_info_override is None:
        return cached

    gh_url = discover_github_url_from_paper(db, paper)
    if gh_url and not (paper.github_url or "").strip():
        paper.github_url = gh_url

    parsed = parse_github_owner_repo(gh_url)
    repo_name = f"{parsed[0]}/{parsed[1]}" if parsed else ""

    if repo_info_override is not None:
        info = repo_info_override
    elif parsed:
        info = inspect_github_repo(parsed[0], parsed[1])
    else:
        info = {"reachable": False, "source": "no_repo", "stars": 0, "forks": 0, "language": "", "license": "", "archived": False, "pushed_at": "", "artifacts": {}}

    reachable = bool(info.get("reachable"))
    stars = int(info.get("stars") or 0)
    forks = int(info.get("forks") or 0)
    language = str(info.get("language") or "")
    license_name = str(info.get("license") or "")
    archived = bool(info.get("archived"))
    pushed_at = str(info.get("pushed_at") or "")
    arts = info.get("artifacts") if isinstance(info.get("artifacts"), dict) else {}

    paper_sig = analyze_paper_repro_signals(db, paper)

    # 1) 工程完备度 (0–35)
    has_readme = bool(arts.get("has_readme"))
    has_deps = bool(arts.get("has_deps"))
    has_scripts = bool(arts.get("has_scripts"))
    has_docker_or_lic = bool(arts.get("has_docker") or license_name)
    code_artifacts = 0
    if reachable:
        code_artifacts += 10
        if has_readme:
            code_artifacts += 5
        if has_deps:
            code_artifacts += 8
        if has_scripts:
            code_artifacts += 7
        if has_docker_or_lic:
            code_artifacts += 5

    # 2) 社区验证度 (0–30)
    community_proof = 0
    if reachable:
        star_pts = min(24, round(math.log10(stars + 1) * 6)) if stars > 0 else 0
        fork_pts = min(6, round(math.log10(forks + 1) * 2)) if forks > 0 else 0
        community_proof = min(30, star_pts + fork_pts)

    # 3) 维护活跃度 (0–15)
    maintenance = 0
    if reachable:
        if not archived:
            maintenance += 8
        recent_bonus = 0
        if pushed_at:
            try:
                pdt = datetime.strptime(pushed_at[:10], "%Y-%m-%d").replace(tzinfo=UTC)
                age_days = max(0, (datetime.now(UTC) - pdt).days)
                if age_days <= 365:
                    recent_bonus = 7
                elif age_days <= 900:
                    recent_bonus = 5
            except ValueError:
                pass
        if recent_bonus == 0 and stars >= 5000:
            recent_bonus = 4
        maintenance += recent_bonus

    # 4) 论文披露度 (0–20)
    paper_disclosure = (
        (8 if paper_sig["has_hyperparams"] else 0)
        + (6 if paper_sig["has_hardware"] else 0)
        + (6 if paper_sig["has_datasets"] else 0)
    )

    total = max(0, min(100, code_artifacts + community_proof + maintenance + paper_disclosure))
    grade = _compute_grade(total)

    checklist = [
        {"label": "官方仓库可达", "passed": reachable, "detail": repo_name if reachable else "暂未关联或无法访问"},
        {"label": "README 与依赖清单", "passed": reachable and has_readme and has_deps, "detail": "含依赖声明" if has_deps else "未检测到依赖文件"},
        {"label": "训练 / 评测脚本", "passed": reachable and has_scripts, "detail": "含可运行脚本" if has_scripts else "未检测到脚本"},
        {"label": "开源协议 / 容器", "passed": reachable and has_docker_or_lic, "detail": license_name or ("含 Dockerfile" if arts.get("has_docker") else "未标注协议")},
        {"label": "超参与算力披露", "passed": paper_sig["has_hyperparams"] and paper_sig["has_hardware"], "detail": "正文含优化器/GPU细节" if (paper_sig["has_hyperparams"] and paper_sig["has_hardware"]) else "部分超参或硬件未提及"},
        {"label": "公开基准数据集", "passed": paper_sig["has_datasets"], "detail": "含公开评测集说明" if paper_sig["has_datasets"] else "未检测到常见基准名"},
    ]

    if reachable:
        summary = (
            f"仓库 {repo_name} 可达（★ {stars:,} / Fork {forks:,}"
            f"{f' · {language}' if language else ''}{' · 已归档' if archived else ''}），"
            f"综合复现评级 {grade}（{total}/100）。"
        )
    elif gh_url:
        summary = f"已关联仓库 {repo_name or gh_url}，当前探测受限，暂基于论文披露度评分（{total}/100）。"
    else:
        summary = f"暂未关联开源 GitHub 仓库，当前仅按论文实验披露度评分（{total}/100）。"

    report: dict[str, Any] = {
        "score": total,
        "grade": grade,
        "github_url": gh_url,
        "repo_name": repo_name,
        "reachable": reachable,
        "source": str(info.get("source") or ""),
        "stars": stars,
        "forks": forks,
        "language": language,
        "license": license_name,
        "archived": archived,
        "pushed_at": pushed_at,
        "breakdown": {
            "code_artifacts": code_artifacts,
            "community_proof": community_proof,
            "maintenance": maintenance,
            "paper_disclosure": paper_disclosure,
        },
        "checklist": checklist,
        "summary": summary,
        "evaluated_at": datetime.now(UTC).isoformat(),
    }

    existing_stats["reproducibility"] = report
    existing_stats["repro_score"] = total
    existing_stats["repro_grade"] = grade
    paper.stats = existing_stats
    db.commit()
    return report
