"""模块六核心引擎：证据锚定（Evidence-Grounded）论文大纲生成、分节 Agentic 扩写精修、Reviewer #2 审稿体检与可编译 Overleaf LaTeX/BibTeX 打包器。"""

from __future__ import annotations

import io
import json
import logging
import re
import time
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx

from app.core.config import settings
from app.db.models import Paper
from app.db.session import SessionLocal
from app.llm import client as llm
from app.parsing.structure import canonicalize_paper_title
from app.rag.retriever import hybrid_search
from app.scout import service as scout_svc

log = logging.getLogger(__name__)

# ----------------------------------------------------------------------------
# 1. 六大真实学术体裁模板（覆盖国际顶会 + 中文核心/学位论文）
# ----------------------------------------------------------------------------
VENUE_SPECS: dict[str, dict[str, Any]] = {
    "neurips": {
        "label": "NeurIPS / ICLR 顶会",
        "default_lang": "en",
        "style_guide": "NeurIPS / ICLR 顶会风格：问题形式化严谨，引言明确列出 3 条可量化验证的贡献点（Contributions），方法章节包含清晰数学符号与公式定义，实验章节包含主对比表、针对每条贡献的消融实验（Ablations）及计算开销/局限性分析。",
        "doc_class": r"\documentclass[11pt]{article}",
        "extra_preamble": (
            r"\usepackage[margin=1in]{geometry}" "\n"
            r"\usepackage{microtype}" "\n"
            r"\usepackage[numbers,sort&compress]{natbib}"
        ),
        "bib_style": "unsrtnat",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "1. Introduction", "introduction"),
            ("related_work", "2. Related Work", "related_work"),
            ("method", "3. Proposed Methodology", "method"),
            ("experiments", "4. Experiments & Ablation Study", "experiment"),
            ("conclusion", "5. Conclusion & Limitations", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要 (Abstract)", "abstract"),
            ("introduction", "1. 引言与核心贡献", "introduction"),
            ("related_work", "2. 相关工作与对比脉络", "related_work"),
            ("method", "3. 核心方法与形式化建模", "method"),
            ("experiments", "4. 实验设计与消融验证", "experiment"),
            ("conclusion", "5. 局限性分析与总结展望", "general"),
        ],
    },
    "acl": {
        "label": "ACL / EMNLP 顶会",
        "default_lang": "en",
        "style_guide": "ACL / EMNLP 顶会风格：双栏结构，重视任务设定、误差分析（Error Analysis）、人类/自动评测双指标以及强制独立的 Limitations & Ethical Considerations 章节。",
        "doc_class": r"\documentclass[11pt,twocolumn]{article}",
        "extra_preamble": (
            r"\usepackage[margin=0.85in]{geometry}" "\n"
            r"\usepackage{microtype}" "\n"
            r"\usepackage[numbers,sort&compress]{natbib}"
        ),
        "bib_style": "unsrtnat",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "1. Introduction", "introduction"),
            ("related_work", "2. Related Work", "related_work"),
            ("method", "3. Method & Framework", "method"),
            ("experiments", "4. Experimental Setup, Baselines & Analysis", "experiment"),
            ("conclusion", "5. Conclusion, Limitations & Ethics", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要 (Abstract)", "abstract"),
            ("introduction", "1. 引言与研究动机", "introduction"),
            ("related_work", "2. 相关研究进展", "related_work"),
            ("method", "3. 模型框架与核心机制", "method"),
            ("experiments", "4. 实验设定、对比与误差分析", "experiment"),
            ("conclusion", "5. 结论、局限性与伦理考量", "general"),
        ],
    },
    "cvpr": {
        "label": "CVPR / ICCV 顶会",
        "default_lang": "en",
        "style_guide": "CVPR / ICCV 顶会风格：视觉与多模态流水线清晰，突出端到端模块数据流、定性可视化对比（Qualitative Results）、推理延迟/FLOPs 权衡及消融验证。",
        "doc_class": r"\documentclass[10pt,twocolumn]{article}",
        "extra_preamble": (
            r"\usepackage[margin=0.8in]{geometry}" "\n"
            r"\usepackage[numbers,sort&compress]{natbib}"
        ),
        "bib_style": "unsrtnat",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "1. Introduction", "introduction"),
            ("related_work", "2. Related Work", "related_work"),
            ("method", "3. Architecture & Method", "method"),
            ("experiments", "4. Experiments, Ablations & Qualitative Analysis", "experiment"),
            ("conclusion", "5. Conclusion & Future Work", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要 (Abstract)", "abstract"),
            ("introduction", "1. 引言", "introduction"),
            ("related_work", "2. 相关工作", "related_work"),
            ("method", "3. 网络架构与关键算法", "method"),
            ("experiments", "4. 定量对比、消融与定性可视化", "experiment"),
            ("conclusion", "5. 总结与局限", "general"),
        ],
    },
    "ieee": {
        "label": "IEEE Transactions 期刊",
        "default_lang": "en",
        "style_guide": "IEEE Transactions 期刊风格：系统工程与理论严谨并重，包含清晰的 Problem Formulation、算法伪代码/复杂度分析、多维度敏感性实验与工程部署讨论。",
        "doc_class": r"\documentclass[journal]{IEEEtran}",
        "extra_preamble": r"\usepackage{cite}",
        "bib_style": "IEEEtran",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "I. Introduction", "introduction"),
            ("related_work", "II. Related Work", "related_work"),
            ("method", "III. Problem Formulation & Proposed Methodology", "method"),
            ("experiments", "IV. Performance Evaluation & Complexity Analysis", "experiment"),
            ("conclusion", "V. Conclusion & Future Directions", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要", "abstract"),
            ("introduction", "一、引言与问题定义", "introduction"),
            ("related_work", "二、相关技术现状", "related_work"),
            ("method", "三、系统建模与方法设计", "method"),
            ("experiments", "四、实验验证与复杂度分析", "experiment"),
            ("conclusion", "五、结论与展望", "general"),
        ],
    },
    "cn_journal": {
        "label": "中文核心期刊 / 国自然",
        "default_lang": "zh",
        "style_guide": "中文顶刊（计算机学报/软件学报）与国自然申请书风格：凝练科学问题与技术痛点，突出国内外研究现状评述、关键科学问题拆解、技术路线与可行性验证方案。",
        "doc_class": r"\documentclass[UTF8,10.5pt]{ctexart}",
        "extra_preamble": (
            "% 编译中文请在 Overleaf 菜单 Compiler 中选择 XeLaTeX\n"
            r"\usepackage[margin=2.5cm]{geometry}" "\n"
            r"\usepackage[numbers,sort&compress]{natbib}"
        ),
        "bib_style": "unsrtnat",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "1. Introduction & Research Significance", "introduction"),
            ("related_work", "2. Literature Review", "related_work"),
            ("method", "3. Key Scientific Problems & Technical Scheme", "method"),
            ("experiments", "4. Experimental Verification Plan", "experiment"),
            ("conclusion", "5. Expected Outcomes & Conclusion", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要", "abstract"),
            ("introduction", "1. 引言与研究意义", "introduction"),
            ("related_work", "2. 国内外研究现状与不足", "related_work"),
            ("method", "3. 关键技术方案与方法设计", "method"),
            ("experiments", "4. 实验设计与验证指标", "experiment"),
            ("conclusion", "5. 局限分析、创新总结与展望", "general"),
        ],
    },
    "cn_thesis": {
        "label": "硕博学位论文 / 开题报告",
        "default_lang": "zh",
        "style_guide": "硕博学位论文与开题报告风格：章-节结构清晰、体系完备，包含选题背景与研究意义、系统性文献综述、核心研究内容与技术路线、实验平台与评估体系、创新点总结与进度规划。",
        "doc_class": r"\documentclass[UTF8,12pt]{ctexart}",
        "extra_preamble": (
            "% 编译中文请在 Overleaf 菜单 Compiler 中选择 XeLaTeX\n"
            r"\usepackage[margin=2.5cm]{geometry}" "\n"
            r"\usepackage[numbers,sort&compress]{natbib}"
        ),
        "bib_style": "unsrtnat",
        "default_sections_en": [
            ("abstract", "Abstract", "abstract"),
            ("introduction", "Chapter 1: Background & Contributions", "introduction"),
            ("related_work", "Chapter 2: Literature Review", "related_work"),
            ("method", "Chapter 3: Core Methodology & System Design", "method"),
            ("experiments", "Chapter 4: Experiments & Evaluation", "experiment"),
            ("conclusion", "Chapter 5: Summary, Limitations & Future Work", "general"),
        ],
        "default_sections_zh": [
            ("abstract", "摘要", "abstract"),
            ("introduction", "第一章 绪论（选题背景、研究意义与主要贡献）", "introduction"),
            ("related_work", "第二章 国内外研究现状与文献综述", "related_work"),
            ("method", "第三章 核心方法与关键技术设计", "method"),
            ("experiments", "第四章 实验平台、对比方案与消融评估", "experiment"),
            ("conclusion", "第五章 总结、不足与后续研究展望", "general"),
        ],
    },
}

_CONFERENCE_VENUE_RE = re.compile(
    r"(?:neurips|nips|iclr|icml|acl|emnlp|naacl|coling|cvpr|iccv|eccv|aaai|ijcai|kdd|www|sigir|sigmod|vldb|osdi|sosp|chi|conference|proceedings|workshop|symposium|findings of)",
    re.I,
)
_ACRONYM_BRACE_RE = re.compile(
    r"\b(LLMs?|RAG|BERT|RoBERTa|DistilBERT|GPT(?:-\d+(?:\.\d+)?)?|LoRA|ReAct|CoT|ViT|ResNet|SegNet|U-Net|XGBoost|Transformer-XL|BLEU|ROUGE|MMLU|SQuAD|HotpotQA|FEVER|ALFWorld|AI4S|NLP|CV|GNN|OCR|PDF|VLM|BM25|RRF|DPR|BART|LSTM|RNN|CNN|MLP|GPU|TPU|API|SQL|JSON|XML|LaTeX|BibTeX|TikZ)\b"
)
_TEX_ESCAPE_MAP = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "^": r"\textasciicircum{}",
    "~": r"\textasciitilde{}",
}
_TEX_ESCAPE_RE = re.compile(r"[\\&%$#_{}^~]")
_COMPOUND_R_CITE_RE = re.compile(r"\[(\s*R\d+(?:\s*[,;，、]\s*R\d+)*\s*)\]")
_SINGLE_NUM_CITE_RE = re.compile(r"\[(\s*\d+(?:\s*[,;，、]\s*\d+)*\s*)\]")


def _normalize_venue(venue: str | None) -> str:
    v = (venue or "neurips").strip().lower()
    return v if v in VENUE_SPECS else "neurips"


def _escape_tex_single_pass(text: str) -> str:
    """单趟无二次转义的 LaTeX 特殊字符转义（彻底修复 \\textbackslash{} 被二次转义为 \\textbackslash\\{\\} 的 Bug）。"""
    return _TEX_ESCAPE_RE.sub(lambda m: _TEX_ESCAPE_MAP[m.group(0)], text or "")


def _escape_bib_value(val: str, *, protect_acronyms: bool = False) -> str:
    s = re.sub(r"\s+", " ", (val or "").strip())
    s = s.replace("{", "").replace("}", "")
    s = s.replace("&", r"\&").replace("%", r"\%").replace("#", r"\#").replace("_", r"\_")
    if protect_acronyms:
        s = _ACRONYM_BRACE_RE.sub(r"{\1}", s)
    return s


def _format_bibtex_authors(raw_authors: str) -> str:
    """将逗号分隔的作者串转为合法 BibTeX 'A and B and C' 格式（避免 'Too many commas in name 1' 报错）。"""
    s = re.sub(r"\s+", " ", (raw_authors or "").strip())
    if not s:
        return "Anonymous"
    if " and " in s and s.count(",") <= 1:
        return _escape_bib_value(s)
    parts = [p.strip() for p in re.split(r"\s*[,;，、]\s*", s) if p.strip()]
    cleaned: list[str] = []
    for p in parts:
        p = re.sub(r"^and\s+", "", p, flags=re.I).strip()
        if p and p.lower() not in ("et al.", "et al", "others"):
            cleaned.append(_escape_bib_value(p))
    return " and ".join(cleaned) if cleaned else "Anonymous"


def _make_unique_cite_key(authors: str, year: int | None, title: str, used_keys: set[str], seq_idx: int) -> str:
    """生成规范且全局唯一的 BibTeX 引用键（如 vaswani2017attention），彻底杜绝空作者/前导逗号 IndexError 崩溃。"""
    surname = "paper"
    first_chunk = next(
        (p.strip() for p in re.split(r"[,;，、]|\band\b", authors or "", flags=re.I) if p.strip()),
        "",
    )
    alpha_tokens = re.findall(r"[A-Za-z]{2,}", first_chunk)
    if alpha_tokens:
        surname = alpha_tokens[-1].lower()[:14]
    elif re.search(r"[\u4e00-\u9fff]", first_chunk):
        surname = f"cnref{seq_idx}"

    yr_part = str(year) if year else "nd"
    stop_w = {"a", "an", "the", "of", "on", "in", "for", "to", "with", "via", "towards", "using", "from", "by", "and"}
    title_words = [w.lower() for w in re.findall(r"[A-Za-z]{3,}", title or "") if w.lower() not in stop_w]
    word_part = (title_words[0][:12] if title_words else f"r{seq_idx}")

    base = f"{surname}{yr_part}{word_part}"
    key = base
    suffix_idx = 0
    while key in used_keys:
        suffix_idx += 1
        key = f"{base}{chr(96 + suffix_idx) if suffix_idx <= 26 else suffix_idx}"
    used_keys.add(key)
    return key


def _build_bibtex_entry(item: dict[str, Any], cite_key: str) -> str:
    """按文献真实出版类型生成零警告 BibTeX 条目（精准区分 @inproceedings / @misc / @article）。"""
    title_clean = _escape_bib_value(item.get("title") or "Untitled", protect_acronyms=True)
    authors_bib = _format_bibtex_authors(item.get("authors") or "")
    venue_raw = (item.get("venue") or "").strip()
    arxiv_id = (item.get("arxiv_id") or "").strip()
    doi = (item.get("doi") or "").strip()
    url = (item.get("url") or "").strip()
    year = item.get("year")

    is_conf = bool(venue_raw and _CONFERENCE_VENUE_RE.search(venue_raw))
    is_arxiv_only = bool(arxiv_id and (not venue_raw or "arxiv" in venue_raw.lower() or venue_raw == "Local Library"))

    if is_conf:
        entry_type = "inproceedings"
        venue_field = ("booktitle", _escape_bib_value(venue_raw, protect_acronyms=True))
    elif is_arxiv_only:
        entry_type = "misc"
        venue_field = ("howpublished", _escape_bib_value(f"arXiv preprint arXiv:{arxiv_id}"))
    else:
        entry_type = "article"
        venue_field = ("journal", _escape_bib_value(venue_raw or "Preprint", protect_acronyms=True))

    lines = [
        f"@{entry_type}{{{cite_key},",
        f"  title = {{{title_clean}}},",
        f"  author = {{{authors_bib}}},",
        f"  {venue_field[0]} = {{{venue_field[1]}}},",
    ]
    if year:
        lines.append(f"  year = {{{int(year)}}},")
    if doi:
        lines.append(f"  doi = {{{doi}}},")
    if arxiv_id:
        lines.append(f"  eprint = {{{arxiv_id}}},")
        lines.append("  archivePrefix = {arXiv},")
    if url:
        lines.append(f"  url = {{{url}}},")
    # 去掉最后一行末尾多余逗号（更规范）
    if lines[-1].endswith(","):
        lines[-1] = lines[-1][:-1]
    lines.append("}")
    return "\n".join(lines)


def _verify_with_crossref(query: str, limit: int = 6, timeout: float = 8.0) -> list[dict[str, Any]]:
    """实时向 Crossref 检索真实出版物并提取标准 DOI 元数据（限时 8s，避免拖慢主链路）。"""
    out: list[dict[str, Any]] = []
    try:
        headers = {"User-Agent": f"ScholarAgent/1.0 (mailto:{settings.crossref_mailto or 'demo@example.com'})"}
        r = httpx.get(
            "https://api.crossref.org/works",
            params={"query": query, "rows": limit},
            headers=headers,
            timeout=timeout,
        )
        if r.status_code != 200:
            return []
        for it in (r.json().get("message") or {}).get("items") or []:
            title = " ".join(it.get("title") or []).strip()
            if not title or len(title) < 6:
                continue
            authors = ", ".join(
                f"{a.get('given', '')} {a.get('family', '')}".strip()
                for a in (it.get("author") or [])[:5]
                if (a.get("given") or a.get("family"))
            )
            year = None
            issued = (it.get("issued") or {}).get("date-parts") or [[]]
            if issued and issued[0]:
                year = issued[0][0]
            venue = " ".join(it.get("container-title") or [])[:120]
            doi = (it.get("DOI") or "").strip()
            out.append(
                {
                    "title": title,
                    "authors": authors or "Unknown",
                    "year": year,
                    "venue": venue or "Crossref Indexed",
                    "doi": doi,
                    "arxiv_id": "",
                    "url": f"https://doi.org/{doi}" if doi else (it.get("URL") or ""),
                    "verification_source": "Crossref",
                    "abstract": re.sub(r"<[^>]+>", "", it.get("abstract") or "")[:450],
                }
            )
    except Exception:  # noqa: BLE001
        log.debug("Crossref 检索超时或降级")
    return out


def _clean_section_markdown(txt: str) -> str:
    """清洗大纲 Markdown 文本，彻底消灭残留 `\\1.` / 粘连标题，同时 100% 保护 `$...$` 与 `$$...$$` 数学公式。"""
    s = str(txt or "").replace("\r\n", "\n").replace("\r", "\n")
    # 1. 先保护代码块与公式块，避免正文清理破坏 LaTeX 符号
    protected: list[str] = []

    def _stash(m: re.Match[str]) -> str:
        idx = len(protected)
        protected.append(m.group(0))
        return f"@@MPROT{idx}@@"

    s = re.sub(r"```[\s\S]*?```|\$\$[\s\S]*?\$\$|\$[^$\n]{1,220}\$", _stash, s)
    # 2. 清理模型偶发残留的 \\1. / \\- / 多余字面 \n
    s = s.replace("\\\\n", "\n").replace("\\n", "\n").replace("\\t", " ")
    s = re.sub(r"\\+(\d+\.)", r"\1", s)
    s = re.sub(r"(?m)^\\+\s*", "", s)
    s = re.sub(r"(?m)\\+$", "", s)
    s = re.sub(r"\\+(?=\s)", "", s)
    s = re.sub(r"([^\n#])\s+(#{2,4}\s+)", r"\1\n\n\2", s)
    s = re.sub(r"(?m)^(#{1,4})([^\s#])", r"\1 \2", s)
    s = re.sub(r"(?m)^\s*[-=]{3,}\s*$", "", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    # 3. 还原公式与代码块
    for idx, orig in enumerate(protected):
        s = s.replace(f"@@MPROT{idx}@@", orig)
    return s.strip()


def _build_verified_reference_pool(
    user_id: int,
    *,
    idea: str,
    paper_ids: list[int] | None = None,
    include_external: bool = True,
    on_stage: Callable[[str, int, str], None] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """阶段 1–2：基于 Hybrid RAG 召回库内真实原文证据块（支持全部 12 篇）+ 并发外部实名核验（SemanticScholar/OpenAlex/arXiv + Crossref）。"""
    pool: list[dict[str, Any]] = []
    seen_title: set[str] = set()
    seen_arxiv: set[str] = set()
    seen_doi: set[str] = set()
    local_evidence_hits = 0

    def _add_ref(item: dict[str, Any]) -> bool:
        t = (item.get("title") or "").strip()
        if not t or len(t) < 5:
            return False
        t_key = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", t.lower())[:64]
        ax_key = re.sub(r"v\d+$", "", (item.get("arxiv_id") or "").strip().lower())
        doi_key = (item.get("doi") or "").strip().lower()
        if t_key in seen_title or (ax_key and ax_key in seen_arxiv) or (doi_key and doi_key in seen_doi):
            return False
        seen_title.add(t_key)
        if ax_key:
            seen_arxiv.add(ax_key)
        if doi_key:
            seen_doi.add(doi_key)
        pool.append(item)
        return True

    if on_stage:
        on_stage("local_rag", 15, "正在通过混合检索（BM25 + 向量 + 重排）召回库内论文真实方法与实验证据…")

    t_local = time.perf_counter()
    with SessionLocal() as db:
        req_pids = [int(pid) for pid in (paper_ids or [])[:12]]
        selected_papers: list[Paper] = []
        evidence_by_pid: dict[int, list[dict[str, Any]]] = {}

        if req_pids:
            found = (
                db.query(Paper)
                .filter(Paper.owner_id == user_id, Paper.status == "ready", Paper.id.in_(req_pids))
                .all()
            )
            by_id = {p.id: p for p in found}
            selected_papers = [by_id[pid] for pid in req_pids if pid in by_id]
            target_pids = [p.id for p in selected_papers]
            if target_pids:
                try:
                    hits = hybrid_search(
                        db,
                        user_id=user_id,
                        query=idea[:600],
                        paper_ids=target_pids,
                        top_k=min(16, max(6, len(target_pids) * 2)),
                        per_paper_balance=True,
                    )
                    for h in hits:
                        evidence_by_pid.setdefault(int(h["paper_id"]), []).append(h)
                except Exception as exc:  # noqa: BLE001
                    log.warning("Outline 本地混合检索降级: %s", exc)
        else:
            # 未手动勾选库内文献时：按语义检索自动挑选与研究构想最相关的 Top-6 本地论文（不再盲抓前 8 篇）
            try:
                hits = hybrid_search(
                    db,
                    user_id=user_id,
                    query=idea[:600],
                    paper_ids=None,
                    top_k=12,
                    per_paper_balance=True,
                )
                ranked_pids: list[int] = []
                for h in hits:
                    pid = int(h["paper_id"])
                    evidence_by_pid.setdefault(pid, []).append(h)
                    if pid not in ranked_pids:
                        ranked_pids.append(pid)
                if ranked_pids:
                    found = (
                        db.query(Paper)
                        .filter(Paper.owner_id == user_id, Paper.status == "ready", Paper.id.in_(ranked_pids[:6]))
                        .all()
                    )
                    by_id = {p.id: p for p in found}
                    selected_papers = [by_id[pid] for pid in ranked_pids[:6] if pid in by_id]
            except Exception as exc:  # noqa: BLE001
                log.warning("Outline 自动库内召回降级: %s", exc)
                selected_papers = (
                    db.query(Paper)
                    .filter(Paper.owner_id == user_id, Paper.status == "ready")
                    .order_by(Paper.id.desc())
                    .limit(6)
                    .all()
                )

        for p in selected_papers:
            authors = ", ".join(
                (a.get("name", "") if isinstance(a, dict) else str(a)).strip()
                for a in (p.authors or [])[:6]
                if ((a.get("name", "") if isinstance(a, dict) else str(a)).strip())
            )
            ev_list = evidence_by_pid.get(p.id, [])
            best_ev = ev_list[0] if ev_list else None
            ev_snippets = [
                f"[p.{ev.get('page', 1)} {ev.get('section_path') or ''}] {(ev.get('text') or '').strip()[:280]}"
                for ev in ev_list[:2]
                if (ev.get("text") or "").strip()
            ]
            if best_ev:
                local_evidence_hits += 1
            url = (
                f"https://arxiv.org/abs/{p.arxiv_id}"
                if p.arxiv_id
                else (f"https://doi.org/{p.doi}" if p.doi else "")
            )
            _add_ref(
                {
                    "title": canonicalize_paper_title(p.title or p.filename),
                    "authors": authors or "Local Paper",
                    "year": p.year,
                    "venue": p.venue or ("arXiv preprint" if p.arxiv_id else "Local Library"),
                    "doi": p.doi or "",
                    "arxiv_id": p.arxiv_id or "",
                    "url": url,
                    "verification_source": "LocalLibrary",
                    "abstract": (p.abstract or "")[:450],
                    "local_paper_id": p.id,
                    "evidence_page": int(best_ev.get("page", 1)) if best_ev else 1,
                    "evidence_bbox": list(best_ev.get("bbox") or []) if best_ev else [],
                    "evidence_section": (best_ev.get("section_path") or "") if best_ev else "",
                    "evidence_snippet": " | ".join(ev_snippets)[:560] if ev_snippets else (p.abstract or "")[:360],
                }
            )
    local_ms = round((time.perf_counter() - t_local) * 1000)

    ext_ms = 0
    kw_query = ""
    if include_external:
        if on_stage:
            on_stage(
                "external_verify",
                36,
                f"已召回 {len(pool)} 篇库内证据论文，正在并发核验 arXiv / OpenAlex / Crossref 外部真实文献…",
            )
        t_ext = time.perf_counter()
        try:
            with llm.caller_scope("OutlineWriter"):
                kw_query = llm.complete(
                    f"将下面研究想法提炼为 4-6 个精准英文学术检索关键词（只输出空格分隔的英文词，不加标点）：{idea[:420]}",
                    model=settings.llm_model_fast,
                    temperature=0.0,
                    max_tokens=48,
                    enable_thinking=False,
                )
        except Exception:  # noqa: BLE001
            kw_query = idea[:80]
        kw_query = re.sub(r"[^A-Za-z0-9\-\s]", " ", kw_query or idea[:80]).strip() or idea[:80]

        ext_scout: list[dict[str, Any]] = []
        ext_crossref: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=2) as executor:
            f_scout = executor.submit(scout_svc.search_external_papers, kw_query, 8)
            f_cr = executor.submit(_verify_with_crossref, kw_query, 6, 8.0)
            try:
                ext_scout = f_scout.result(timeout=10.0) or []
            except Exception:  # noqa: BLE001
                log.debug("外部学术源检索超时降级")
            try:
                ext_crossref = f_cr.result(timeout=9.0) or []
            except Exception:  # noqa: BLE001
                log.debug("Crossref 并发检索超时降级")

        for ext in ext_scout:
            if ext.get("doi") or ext.get("arxiv_id") or ext.get("citations", 0) > 0:
                ax = (ext.get("arxiv_id") or "").strip()
                doi = (ext.get("doi") or "").strip()
                url = (
                    (ext.get("url") or "").strip()
                    or (f"https://arxiv.org/abs/{ax}" if ax else (f"https://doi.org/{doi}" if doi else ""))
                )
                _add_ref(
                    {
                        "title": ext["title"],
                        "authors": ext.get("authors", "") or "Unknown",
                        "year": ext.get("year"),
                        "venue": ext.get("venue", "") or ext.get("source", ""),
                        "doi": doi,
                        "arxiv_id": ax,
                        "url": url,
                        "verification_source": ext.get("source", "OpenAlex"),
                        "abstract": (ext.get("abstract") or "")[:420],
                        "local_paper_id": None,
                        "evidence_page": None,
                        "evidence_bbox": [],
                        "evidence_section": "",
                        "evidence_snippet": (ext.get("abstract") or "")[:320],
                    }
                )
        for cr in ext_crossref:
            cr.setdefault("local_paper_id", None)
            cr.setdefault("evidence_page", None)
            cr.setdefault("evidence_bbox", [])
            cr.setdefault("evidence_section", "")
            cr.setdefault("evidence_snippet", cr.get("abstract", "")[:320])
            _add_ref(cr)
        ext_ms = round((time.perf_counter() - t_ext) * 1000)

    pool = pool[:16]
    stats = {
        "local_ms": local_ms,
        "external_ms": ext_ms,
        "kw_query": kw_query,
        "local_pool_count": sum(1 for x in pool if x.get("verification_source") == "LocalLibrary"),
        "local_evidence_hits": local_evidence_hits,
        "external_pool_count": sum(1 for x in pool if x.get("verification_source") != "LocalLibrary"),
        "pool_size": len(pool),
    }
    return pool, stats


def _audit_and_remap_citations(
    sections: list[dict[str, Any]],
    indexed_refs: dict[str, dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    """阶段 4：确定性引用审计器——拆分多引用 [R1, R2]，过滤未登记幻觉编号，生成全局唯一 BibTeX 键。"""
    used_old_keys: list[str] = []
    stripped_invalid = 0

    for sec in sections:
        txt = sec.get("content") or ""
        for grp in _COMPOUND_R_CITE_RE.findall(txt):
            for rk in re.findall(r"R\d+", grp):
                if rk in indexed_refs:
                    if rk not in used_old_keys:
                        used_old_keys.append(rk)
                else:
                    stripped_invalid += 1

    remap = {old_k: str(idx + 1) for idx, old_k in enumerate(used_old_keys)}

    def _remap_text(txt: str) -> str:
        def _sub(m: re.Match[str]) -> str:
            rks = re.findall(r"R\d+", m.group(1))
            mapped = [remap[k] for k in rks if k in remap]
            if not mapped:
                return ""
            # 去重保持顺序
            uniq = list(dict.fromkeys(mapped))
            return "[" + ", ".join(uniq) + "]"

        return _COMPOUND_R_CITE_RE.sub(_sub, txt)

    audited_sections: list[dict[str, Any]] = []
    for sec in sections:
        c_new = _remap_text(sec.get("content") or "")
        audited_sections.append({**sec, "content": c_new})

    used_bib_keys: set[str] = set()
    verified_refs: list[dict[str, Any]] = []
    for idx, old_k in enumerate(used_old_keys):
        item = dict(indexed_refs[old_k])
        seq_key = remap[old_k]
        cite_key = _make_unique_cite_key(
            item.get("authors", ""), item.get("year"), item.get("title", ""), used_bib_keys, idx + 1
        )
        bib = _build_bibtex_entry(item, cite_key)
        verified_refs.append(
            {
                "key": seq_key,
                "cite_key": cite_key,
                "verified": True,
                "bibtex": bib,
                **item,
            }
        )

    unused_pool_refs: list[dict[str, Any]] = []
    for old_k, item in indexed_refs.items():
        if old_k in remap:
            continue
        copy_item = dict(item)
        cite_key = _make_unique_cite_key(
            copy_item.get("authors", ""), copy_item.get("year"), copy_item.get("title", ""), used_bib_keys, len(verified_refs) + len(unused_pool_refs) + 1
        )
        unused_pool_refs.append(
            {
                "key": old_k,
                "cite_key": cite_key,
                "verified": True,
                "bibtex": _build_bibtex_entry(copy_item, cite_key),
                **copy_item,
            }
        )

    local_cited = sum(1 for r in verified_refs if r.get("verification_source") == "LocalLibrary")
    ext_cited = len(verified_refs) - local_cited
    audit = {
        "cited_count": len(verified_refs),
        "local_cited_count": local_cited,
        "external_cited_count": ext_cited,
        "pool_size": len(indexed_refs),
        "stripped_invalid_count": stripped_invalid,
        "verified_rate": 100.0 if verified_refs else 0.0,
        "zero_hallucination": stripped_invalid == 0 and len(verified_refs) > 0,
    }
    return audited_sections, verified_refs, unused_pool_refs, audit


def _parse_delimited_outline(
    raw: str,
    default_sections: list[tuple[str, str, str]],
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]], str]:
    """解析 ===TITLE=== / ===SECTION:id|Title=== / ===CLAIMS_JSON=== / ===CSV=== 定界格式，彻底免疫 LaTeX 反斜杠 JSON 解析失败。"""
    text = (raw or "").strip()
    title = ""
    tm = re.search(r"===TITLE===\s*([\s\S]*?)(?====SECTION:|===CLAIMS_JSON===|===CSV===|===END===|$)", text, re.I)
    if tm:
        title = _clean_section_markdown(tm.group(1)).splitlines()[0].strip("# ").strip()

    sec_matches = list(re.finditer(r"===SECTION:([a-zA-Z0-9_\-]+)(?:\|([^\n=]+))?===", text, re.I))
    parsed_by_id: dict[str, tuple[str, str]] = {}
    for idx, m in enumerate(sec_matches):
        sid = m.group(1).strip().lower()
        stitle = (m.group(2) or "").strip()
        start = m.end()
        end = sec_matches[idx + 1].start() if idx + 1 < len(sec_matches) else len(text)
        # 截断在 CLAIMS_JSON / CSV / END 之前
        tail = text[start:end]
        cut = re.search(r"===(?:CLAIMS_JSON|CSV|END)===", tail, re.I)
        body = _clean_section_markdown(tail[: cut.start()] if cut else tail)
        parsed_by_id[sid] = (stitle, body)

    sections: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for sid, default_title, polish_sec in default_sections:
        alt_id = "method_outline" if sid == "method" else sid
        hit = parsed_by_id.get(sid) or parsed_by_id.get(alt_id)
        sections.append(
            {
                "id": sid,
                "title": (hit[0] if hit and hit[0] else default_title),
                "polish_section": polish_sec,
                "content": (hit[1] if hit else ""),
            }
        )
        seen_ids.add(sid)
        seen_ids.add(alt_id)

    for sid, (stitle, body) in parsed_by_id.items():
        if sid not in seen_ids and body:
            sections.append(
                {
                    "id": sid,
                    "title": stitle or sid.replace("_", " ").title(),
                    "polish_section": "general",
                    "content": body,
                }
            )

    claims: list[dict[str, Any]] = []
    cm = re.search(r"===CLAIMS_JSON===\s*([\s\S]*?)(?====SECTION:|===CSV===|===END===|$)", text, re.I)
    if cm:
        raw_j = cm.group(1).strip()
        raw_j = re.sub(r"^```(?:json)?\s*\n?|```$", "", raw_j).strip()
        parsed_c: Any = None
        # 优先精确截取 JSON 数组 [...] 或对象 {...}（避开 llm.parse_json 先试 {} 截断多对象数组的问题）
        arr_s, arr_e = raw_j.find("["), raw_j.rfind("]")
        if arr_s != -1 and arr_e > arr_s:
            try:
                parsed_c = json.loads(raw_j[arr_s : arr_e + 1])
            except Exception:  # noqa: BLE001
                parsed_c = None
        if parsed_c is None:
            try:
                parsed_c = llm.parse_json(raw_j)
            except Exception:  # noqa: BLE001
                parsed_c = None
        if isinstance(parsed_c, dict):
            for k in ("claims", "claim_matrix", "items", "contributions"):
                if isinstance(parsed_c.get(k), list):
                    parsed_c = parsed_c[k]
                    break
        if isinstance(parsed_c, list):
            for item in parsed_c[:6]:
                if isinstance(item, dict) and str(item.get("claim") or "").strip():
                    claims.append(
                        {
                            "claim": str(item.get("claim", "")).strip(),
                            "method_module": str(item.get("method_module", "")).strip(),
                            "experiment_validation": str(item.get("experiment_validation", "")).strip(),
                            "status": str(item.get("status", "covered")).strip().lower()
                            if str(item.get("status", "")).strip().lower() in ("covered", "partial", "missing")
                            else "covered",
                        }
                    )

    # 兜底：若模型未按严格 JSON 输出，自动从 Introduction 的核心贡献条目提取 Claim 对齐行，确保矩阵永不空白
    if not claims:
        intro_txt = next((s["content"] for s in sections if s["id"] == "introduction"), "")
        method_title = next((s["title"] for s in sections if s["id"] == "method"), "Method")
        exp_title = next((s["title"] for s in sections if s["id"] == "experiments"), "Experiments")
        bullets = re.findall(r"(?m)^\s*(?:[-*•]|\d+\.)\s+\*{0,2}([^\n]{16,160})", intro_txt)
        for b in bullets[:3]:
            clean_b = re.sub(r"\*{1,2}", "", b).strip()
            claims.append(
                {
                    "claim": clean_b,
                    "method_module": method_title,
                    "experiment_validation": exp_title,
                    "status": "covered",
                }
            )

    csv_template = ""
    cvm = re.search(r"===CSV===\s*([\s\S]*?)(?====SECTION:|===CLAIMS_JSON===|===END===|$)", text, re.I)
    if cvm:
        raw_csv = re.sub(r"^```[a-zA-Z]*\s*\n?|```$", "", cvm.group(1).strip()).strip()
        lines = [ln.strip() for ln in raw_csv.splitlines() if ln.strip() and "," in ln]
        if len(lines) >= 2:
            csv_template = "\n".join(lines[:12])

    return title, sections, claims, csv_template


def _markdown_to_latex_body(md_text: str, key_to_cite_key: dict[str, str]) -> str:
    """AST 级 Markdown → 可编译 LaTeX 正文转换器：
    - 100% 保护 `$...$` / `$$...$$` 数学公式不被转义破坏；
    - 仅将有效参考文献编号 `[1]` / `[1, 2]` 转为与 `.bib` 严格一致的 `~\\cite{cite_key}`（绝不误伤数组下标 `[0]` 或年份 `[2024]`）；
    - 转换 `###`/`####`、`*`/`-` 列表、`1.` 编号列表、Markdown 表格（booktabs）、`**bold**`、`*italic*`、`` `code` ``。
    """
    raw = (md_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not raw:
        return ""

    # 1. 抽取并保护数学公式与行内代码
    tokens: list[str] = []

    def _stash_raw(val: str) -> str:
        idx = len(tokens)
        tokens.append(val)
        return f"@@TEXRAW{idx}@@"

    def _convert_inline(line: str) -> str:
        s = line
        # 保护行间/行内公式
        s = re.sub(r"\$\$[\s\S]*?\$\$|\$[^$\n]+?\$", lambda m: _stash_raw(m.group(0)), s)
        # 保护行内代码
        s = re.sub(r"`([^`\n]+)`", lambda m: _stash_raw(r"\texttt{" + _escape_tex_single_pass(m.group(1)) + "}"), s)
        # 转换有效文献引用 [1] / [1, 2] -> ~\cite{key1,key2}
        def _rep_cite(m: re.Match[str]) -> str:
            nums = [n.strip() for n in re.split(r"[,;，、]", m.group(1)) if n.strip()]
            keys = [key_to_cite_key[n] for n in nums if n in key_to_cite_key]
            if not keys:
                return m.group(0)
            return _stash_raw(r"~\cite{" + ",".join(dict.fromkeys(keys)) + "}")

        s = _SINGLE_NUM_CITE_RE.sub(_rep_cite, s)
        # 转换加粗/斜体（先占位防止转义）
        s = re.sub(
            r"\*\*([^*\n]+?)\*\*",
            lambda m: _stash_raw(r"\textbf{" + _escape_tex_single_pass(m.group(1)) + "}"),
            s,
        )
        s = re.sub(
            r"(?<!\*)\*([^*\n]+?)\*(?!\*)",
            lambda m: _stash_raw(r"\textit{" + _escape_tex_single_pass(m.group(1)) + "}"),
            s,
        )
        # 单趟转义剩余普通正文字符
        s = _escape_tex_single_pass(s)
        # 还原占位（可能嵌套 2 层，循环还原）
        for _ in range(3):
            if "@@TEXRAW" not in s:
                break
            s = re.sub(r"@@TEXRAW(\d+)@@", lambda m: tokens[int(m.group(1))], s)
        return s

    lines = raw.splitlines()
    out: list[str] = []
    i = 0
    while i < len(lines):
        ln = lines[i].rstrip()
        stripped = ln.strip()
        if not stripped:
            out.append("")
            i += 1
            continue

        # 围栏代码块
        if stripped.startswith("```"):
            code_lines: list[str] = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            i += 1
            out.append(r"\begin{verbatim}")
            out.extend(code_lines)
            out.append(r"\end{verbatim}")
            continue

        # 多行 $$ 公式块
        if stripped.startswith("$$"):
            math_lines = [stripped]
            if not (len(stripped) > 2 and stripped.endswith("$$")):
                i += 1
                while i < len(lines):
                    math_lines.append(lines[i])
                    if lines[i].strip().endswith("$$"):
                        break
                    i += 1
            out.append("\n".join(math_lines))
            i += 1
            continue

        # Markdown 表格 -> booktabs tabular
        if stripped.startswith("|") and i + 1 < len(lines) and re.match(r"^\|[\s:\-|]+\|$", lines[i + 1].strip()):
            tbl_rows: list[list[str]] = []
            j = i
            while j < len(lines) and lines[j].strip().startswith("|"):
                row_s = lines[j].strip()
                if not re.match(r"^\|[\s:\-|]+\|$", row_s):
                    cells = [c.strip() for c in row_s.strip("|").split("|")]
                    tbl_rows.append(cells)
                j += 1
            if tbl_rows:
                ncols = max(len(r) for r in tbl_rows)
                col_spec = "l" + "c" * max(0, ncols - 1)
                out.append(r"\begin{table}[t]")
                out.append(r"\centering")
                out.append(r"\small")
                out.append(f"\\begin{{tabular}}{{{col_spec}}}")
                out.append(r"\toprule")
                hdr = tbl_rows[0] + [""] * (ncols - len(tbl_rows[0]))
                out.append(" & ".join(r"\textbf{" + _convert_inline(c) + "}" for c in hdr) + r" \\")
                out.append(r"\midrule")
                for row in tbl_rows[1:]:
                    padded = row + [""] * (ncols - len(row))
                    out.append(" & ".join(_convert_inline(c) for c in padded) + r" \\")
                out.append(r"\bottomrule")
                out.append(r"\end{tabular}")
                out.append(r"\end{table}")
            i = j
            continue

        # Markdown 子标题
        hm = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if hm:
            lvl = len(hm.group(1))
            htxt = _convert_inline(hm.group(2).strip())
            cmd = r"\subsection" if lvl <= 3 else r"\subsubsection"
            out.append(f"{cmd}{{{htxt}}}")
            i += 1
            continue

        # 无序列表
        if re.match(r"^[-*•]\s+", stripped):
            out.append(r"\begin{itemize}")
            while i < len(lines) and re.match(r"^\s*[-*•]\s+", lines[i]):
                item_txt = re.sub(r"^\s*[-*•]\s+", "", lines[i]).strip()
                out.append(f"  \\item {_convert_inline(item_txt)}")
                i += 1
            out.append(r"\end{itemize}")
            continue

        # 有序列表
        if re.match(r"^\d+\.\s+", stripped):
            out.append(r"\begin{enumerate}")
            while i < len(lines) and re.match(r"^\s*\d+\.\s+", lines[i]):
                item_txt = re.sub(r"^\s*\d+\.\s+", "", lines[i]).strip()
                out.append(f"  \\item {_convert_inline(item_txt)}")
                i += 1
            out.append(r"\end{enumerate}")
            continue

        out.append(_convert_inline(stripped))
        i += 1

    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def build_latex_bundle(
    *,
    title: str,
    sections: list[dict[str, Any]],
    references: list[dict[str, Any]],
    venue: str = "neurips",
) -> dict[str, Any]:
    """构建 100% 引用键同步、保留数学公式与 booktabs 表格的可编译 LaTeX + BibTeX 源码包。"""
    v_key = _normalize_venue(venue)
    v_spec = VENUE_SPECS[v_key]

    # 统一收集或补建 cite_key -> 保证 .tex 与 .bib 100% 一致
    used_bib_keys: set[str] = set()
    key_to_cite_key: dict[str, str] = {}
    bib_entries: list[str] = []

    for idx, r in enumerate(references):
        seq_key = str(r.get("key") or idx + 1)
        raw_bib = (r.get("bibtex") or "").strip()
        ck = (r.get("cite_key") or "").strip()
        if not ck and raw_bib:
            km = re.search(r"@\w+\{([^,\s]+)\s*,", raw_bib)
            if km:
                ck = km.group(1).strip()
        if not ck:
            ck = _make_unique_cite_key(r.get("authors", ""), r.get("year"), r.get("title", ""), used_bib_keys, idx + 1)
        else:
            used_bib_keys.add(ck)
        key_to_cite_key[seq_key] = ck
        bib_entries.append(raw_bib if raw_bib else _build_bibtex_entry(r, ck))

    combined_text = title + " " + " ".join(str(s.get("content") or "") for s in sections)
    has_zh = bool(re.search(r"[\u4e00-\u9fff]", combined_text))
    doc_class = v_spec["doc_class"]
    extra_preamble = v_spec["extra_preamble"]
    if has_zh and "ctex" not in doc_class:
        extra_preamble = "% 检测到中文内容：请在 Overleaf 菜单 Compiler 中选择 XeLaTeX\n\\usepackage{ctex}\n" + extra_preamble

    tex_lines = [
        doc_class,
        extra_preamble,
        r"\usepackage{amsmath,amssymb,amsfonts}",
        r"\usepackage{graphicx,booktabs,multirow}",
        r"\usepackage[colorlinks=true,linkcolor=blue,citecolor=teal,urlcolor=blue]{hyperref}",
        "",
        f"\\title{{{_escape_tex_single_pass(title or 'Untitled Paper')}}}",
        r"\author{Anonymous Authors}",
        r"\date{}",
        "",
        r"\begin{document}",
        r"\maketitle",
        "",
    ]

    for sec in sections:
        sid = str(sec.get("id") or "").lower()
        stitle = str(sec.get("title") or sid).strip()
        body_tex = _markdown_to_latex_body(str(sec.get("content") or ""), key_to_cite_key)
        if not body_tex:
            continue
        if sid == "abstract":
            tex_lines.extend([r"\begin{abstract}", body_tex, r"\end{abstract}", ""])
        else:
            # 去掉章节标题自带的前导序号（LaTeX \section 自动编号）
            clean_sec_title = re.sub(r"^(?:(?:[IVX]+|\d+)\.?\s+|第[一二三四五六七八九十]+章\s*|[一二三四五六七八九十]+、\s*)", "", stitle).strip() or stitle
            tex_lines.extend([f"\\section{{{_escape_tex_single_pass(clean_sec_title)}}}", body_tex, ""])

    tex_lines.extend(
        [
            f"\\bibliographystyle{{{v_spec['bib_style']}}}",
            r"\bibliography{references}",
            r"\end{document}",
            "",
        ]
    )

    main_tex = "\n".join(tex_lines)
    references_bib = "\n\n".join(bib_entries) + ("\n" if bib_entries else "")

    # 编译级引用一致性自检：验证 main.tex 中每一个 \cite{k} 均存在于 references.bib
    cited_in_tex = [
        k.strip()
        for grp in re.findall(r"\\cite\{([^}]+)\}", main_tex)
        for k in grp.split(",")
        if k.strip()
    ]
    defined_in_bib = set(re.findall(r"@\w+\{([^,\s]+)\s*,", references_bib))
    missing_keys = sorted(set(cited_in_tex) - defined_in_bib)

    return {
        "main_tex": main_tex,
        "references_bib": references_bib,
        "venue": v_key,
        "venue_label": v_spec["label"],
        "needs_xelatex": has_zh,
        "cite_keys_count": len(set(cited_in_tex)),
        "bib_entries_count": len(defined_in_bib),
        "missing_cite_keys": missing_keys,
        "all_cites_matched": len(missing_keys) == 0,
    }


def export_outline_zip(
    *,
    title: str,
    sections: list[dict[str, Any]],
    references: list[dict[str, Any]],
    venue: str = "neurips",
) -> bytes:
    """打包可直传 Overleaf 一键编译的 ZIP 工程包（main.tex + references.bib + README_OVERLEAF.txt）。"""
    bundle = build_latex_bundle(title=title, sections=sections, references=references, venue=venue)
    compiler = "XeLaTeX（含中文宏包 ctex）" if bundle["needs_xelatex"] else "pdfLaTeX 或 XeLaTeX"
    readme = (
        f"ScholarAgent Overleaf Project Bundle\n"
        f"====================================\n"
        f"Paper Title : {title}\n"
        f"Template    : {bundle['venue_label']} ({bundle['venue']})\n"
        f"Compiler    : {compiler}\n"
        f"Bib Entries : {bundle['bib_entries_count']} (100% synced with \\cite{{}} keys in main.tex)\n\n"
        "Quick Start in Overleaf:\n"
        "1. Upload this ZIP via Overleaf -> New Project -> Upload Project.\n"
        f"2. In Overleaf Menu -> Settings -> Compiler, select {compiler}.\n"
        "3. Click Recompile. All citations and formulas render out of the box.\n"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("main.tex", bundle["main_tex"])
        zf.writestr("references.bib", bundle["references_bib"])
        zf.writestr("README_OVERLEAF.txt", readme)
    return buf.getvalue()


def generate_outline(
    user_id: int,
    *,
    idea: str,
    paper_ids: list[int] | None = None,
    lang: str = "en",
    venue: str = "neurips",
    detail_level: str = "standard",
    include_external: bool = True,
    on_stage: Callable[[str, int, str], None] | None = None,
) -> dict[str, Any]:
    """证据锚定 6 节论文大纲生成引擎（短事务 RAG + 并发外搜 + 定界无损公式生成 + 确定性引用审计 + Claim 矩阵 + LaTeX 束）。"""
    t0 = time.perf_counter()
    v_key = _normalize_venue(venue)
    v_spec = VENUE_SPECS[v_key]
    default_secs = v_spec["default_sections_en"] if lang == "en" else v_spec["default_sections_zh"]

    pool, pool_stats = _build_verified_reference_pool(
        user_id,
        idea=idea,
        paper_ids=paper_ids,
        include_external=include_external,
        on_stage=on_stage,
    )
    indexed_refs = {f"R{i + 1}": item for i, item in enumerate(pool)}

    ref_prompt_lines: list[str] = []
    for rid, r in indexed_refs.items():
        tag = f"库内精读 p.{r['evidence_page']}" if r.get("verification_source") == "LocalLibrary" else r.get("verification_source", "External")
        ev = (r.get("evidence_snippet") or r.get("abstract") or "")[:360].replace("\n", " ")
        ref_prompt_lines.append(
            f"[{rid}] ({tag}) {r['authors']} ({r['year'] or '?'}). {r['title']}. {r['venue']}.\n"
            + (f"    Evidence/Summary: {ev}" if ev else "")
        )
    ref_prompt_list = "\n".join(ref_prompt_lines)

    out_lang = "地道的顶会学术英文（Academic English）" if lang == "en" else "严谨精炼的学术中文（关键术语可首次括注英文）"
    depth_guide = {
        "skeleton": "每节采用高密度分点提纲（含核心公式符号、基线与引用编号），全篇严格控制在 1100~1700 词/字，精炼高效。",
        "standard": "每节撰写精炼但具备直接起草价值的实质学术论证（严禁空洞占位，也不要冗长凑字！推荐篇幅：Abstract ~150词、Introduction ~320词含 3 条贡献点、Related Work ~320词按 2~3 条脉络横向对比、Method ~450词含数学符号与核心公式 `$...$`/`$$...$$`、Experiments ~380词含数据集/强基线 `[R#]`/指标/逐条消融、Conclusion ~180词；全篇约 1900~2800 词/字）。",
        "draft": "每节按近可投稿初稿段落撰写（连贯学术段落 + 精确形式化公式 + 完整对比实验与消融设计 + 明确局限性分析，全篇约 2800~4000 词/字）。",
    }.get(detail_level, "")

    sec_template_block = "\n\n".join(
        f"===SECTION:{sid}|{stitle}===\n（此处撰写 {stitle} 内容）" for sid, stitle, _ in default_secs
    )

    if on_stage:
        on_stage(
            "drafting",
            62,
            f"已核验 {len(pool)} 篇真实候选文献（库内 {pool_stats['local_pool_count']} 篇含原文锚点），正在按「{v_spec['label']}」规范撰写 6 节完整大纲…",
        )

    prompt = (
        f"你是顶级学术会议 Area Chair 兼论文架构师。请严格基于用户研究构想与下方已核验文献池，使用{out_lang}撰写高质量完整论文框架。\n"
        f"【投稿体裁规范】{v_spec['style_guide']}\n"
        f"【详略要求】{depth_guide}\n"
        "【防幻觉与排版硬性铁律】\n"
        "1. 正文（尤其是 Introduction / Related Work / Method / Experiments 基线对比）**只能**引用下方文献池中的 `[R1]`、`[R2]` 或 `[R1, R2]`，严禁编造任何池外文献、作者或未测出的虚假实验分数（预期实验表数值用 `TBD` 或占位符标明）。\n"
        "2. 尽量充分引用文献池中最相关的 5~10 篇真实文献（优先引用标注了「库内精读」的文献及其具体方法/局限证据）。\n"
        "3. **严禁**输出“描述所提出架构的基本组成”“介绍如何设计…”这类空洞元指令占位句！必须写出实质技术机制、数学符号（用标准 `$...$` / `$$...$$`）与可执行的实验方案。\n"
        "4. 严格按以下定界符顺序输出（先输出标题、3 条核心 Claim 对齐矩阵与实验对比 CSV 骨架，再依次撰写 6 节正文），不要输出任何额外前后缀或多余转义符：\n\n"
        "===TITLE===\n拟定学术论文标题（单行，不加引号或 #）\n\n"
        "===CLAIMS_JSON===\n"
        '[{"claim": "核心贡献点 1（简洁明确）", "method_module": "对应的方法模块名称", "experiment_validation": "对应的主实验或消融验证项", "status": "covered"}]\n'
        "（输出 3 条对应本文核心贡献的 JSON 数组）\n\n"
        "===CSV===\n"
        "Method,Metric1,Metric2,Latency_ms\n"
        "Baseline_A,72.4,68.1,145\n"
        "Baseline_B,76.8,71.5,190\n"
        "Ours_Full,84.2,80.6,120\n"
        "（说明：CSV 仅作实验对比表预设骨架，3~6 行即可）\n\n"
        f"{sec_template_block}\n\n"
        "===END===\n\n"
        f"【用户研究构想 / Idea】\n{idea}\n\n"
        f"【已核验真实参考文献与库内原文证据池（共 {len(pool)} 篇）】\n{ref_prompt_list or '（暂无外部文献命中）'}"
    )

    model_pick = settings.llm_model if detail_level == "draft" else settings.llm_model_fast
    tok_budget = {"skeleton": 2400, "standard": 3800, "draft": 4600}.get(detail_level, 3800)

    t_llm = time.perf_counter()
    with llm.caller_scope("OutlineWriter"):
        raw_out = llm.complete(
            prompt,
            model=model_pick,
            temperature=0.3,
            max_tokens=tok_budget,
            enable_thinking=False,
        )
    llm_ms = round((time.perf_counter() - t_llm) * 1000)

    if on_stage:
        on_stage("auditing", 88, "正在执行确定性引用审计、BibTeX 键同步校验与 LaTeX 骨架生成…")

    title, sections, claim_matrix, exp_csv = _parse_delimited_outline(raw_out, default_secs)
    if not title:
        title = idea.strip().splitlines()[0][:80]

    audited_sections, verified_refs, unused_pool_refs, citation_audit = _audit_and_remap_citations(
        sections, indexed_refs
    )

    # 若模型意外零引用，提示状态并保留未引池供用户一键插入，绝不谎称“正文已引用”
    latex_bundle = build_latex_bundle(
        title=title,
        sections=audited_sections,
        references=verified_refs,
        venue=v_key,
    )

    sec_by_id = {s["id"]: s["content"] for s in audited_sections}
    total_ms = round((time.perf_counter() - t0) * 1000)

    # 构建可供 AgentChat 轨迹或 MarkdownView 直接跳转的 CitationAnchor 列表
    evidence_citations = [
        {
            "ref": r["key"],
            "paper_id": r["local_paper_id"],
            "paper_title": r["title"],
            "page": r.get("evidence_page") or 1,
            "bbox": r.get("evidence_bbox") or [],
            "snippet": r.get("evidence_snippet") or "",
        }
        for r in verified_refs
        if r.get("local_paper_id")
    ]

    return {
        "title": title,
        "venue": v_key,
        "venue_label": v_spec["label"],
        "lang": lang,
        "detail_level": detail_level,
        "sections": audited_sections,
        # 向后兼容旧字段
        "abstract": sec_by_id.get("abstract", ""),
        "introduction": sec_by_id.get("introduction", ""),
        "related_work": sec_by_id.get("related_work", ""),
        "method_outline": sec_by_id.get("method", ""),
        "experiments": sec_by_id.get("experiments", ""),
        "conclusion": sec_by_id.get("conclusion", ""),
        "references": verified_refs,
        "unused_pool_refs": unused_pool_refs,
        "claim_matrix": claim_matrix,
        "experiment_csv_template": exp_csv,
        "citation_audit": citation_audit,
        "citations": evidence_citations,
        "latex_bundle": latex_bundle,
        "pool_size": len(pool),
        "timings": {
            "local_ms": pool_stats["local_ms"],
            "external_ms": pool_stats["external_ms"],
            "llm_ms": llm_ms,
            "total_ms": total_ms,
        },
    }


def refine_outline_section(
    *,
    title: str,
    idea: str,
    section_id: str,
    section_title: str,
    current_content: str,
    instruction: str,
    action: str = "custom",
    references: list[dict[str, Any]] | None = None,
    lang: str = "en",
    venue: str = "neurips",
) -> dict[str, Any]:
    """单节 Agentic 扩写与指令精修：严格锁定现有已核验参考文献编号 [1]..[N]，绝不破坏全篇引用对齐。"""
    v_key = _normalize_venue(venue)
    v_spec = VENUE_SPECS[v_key]
    refs = references or []
    valid_keys = {str(r.get("key") or i + 1) for i, r in enumerate(refs)}
    ref_list_txt = "\n".join(
        f"[{r.get('key') or i + 1}] {r.get('authors', '')} ({r.get('year') or '?'}). {r.get('title', '')}. {r.get('venue', '')}."
        + (f" Evidence: {str(r.get('evidence_snippet') or r.get('abstract') or '')[:220]}" if (r.get("evidence_snippet") or r.get("abstract")) else "")
        for i, r in enumerate(refs)
    )

    action_prompt = {
        "expand": "将当前章节提纲全面扩写为逻辑严密、可直接投稿的顶会学术正文段落，补足论证深度、衔接过渡与关键技术细节，严禁保留空洞提纲占位句。",
        "formalize": "为当前章节补充严谨的数学符号定义、核心目标函数/公式（标准 `$...$` / `$$...$$`）与分步算法逻辑描述。",
        "sharpen": "精简冗余措辞、提升学术表达密度与因果逻辑张力，突出与现有工作的本质差异。",
        "add_comparison": "围绕已有参考文献池补充多维度对比分析（可增加 Markdown 对比表格），明确指出各流派优势、局限与本文切入点。",
        "custom": instruction.strip() or "全面优化本节的学术表达、结构清晰度与技术深度。",
    }.get(action, instruction.strip() or "优化本节内容。")

    out_lang = "学术英文" if lang == "en" else "学术中文"
    prompt = (
        f"你是{v_spec['label']}领域顶级作者兼审稿人。请使用{out_lang}精修下面论文中的单个章节。\n"
        f"【论文标题】{title}\n"
        f"【研究构想】{idea[:800]}\n"
        f"【目标章节】{section_title} (id={section_id})\n"
        f"【本次精修指令】{action_prompt}"
        + (f"\n【用户补充要求】{instruction.strip()}" if action != "custom" and instruction.strip() else "")
        + "\n\n【防幻觉引用铁律】\n"
        "1. 只能使用下方已核验列表中的精确数字编号（如 `[1]`、`[2]`、`[1, 3]`），**严禁**新增编号或虚构未列出的文献与实验数字。\n"
        "2. 数学公式使用标准 `$...$` 或 `$$...$$`。\n"
        "3. 直接输出精修后的本节 Markdown 正文，不要重复输出顶级标题，也不要输出多余寒暄。\n\n"
        f"【已核验参考文献列表（编号锁定）】\n{ref_list_txt or '（暂无参考文献）'}\n\n"
        f"【当前章节内容】\n{current_content}"
    )

    with llm.caller_scope("OutlineRefiner"):
        raw = llm.complete(
            prompt,
            model=settings.llm_model_fast,
            temperature=0.25,
            max_tokens=2400,
            enable_thinking=False,
        )

    refined = _clean_section_markdown(raw)
    # 过滤掉模型意外编造的越界编号（只保留存在于 valid_keys 的引用编号）
    stripped = 0

    def _guard_num_cite(m: re.Match[str]) -> str:
        nonlocal stripped
        nums = [n.strip() for n in re.split(r"[,;，、]", m.group(1)) if n.strip()]
        # 跳过形如 [2024] 的年份或非引用的 0
        if all(len(n) == 4 or n == "0" for n in nums):
            return m.group(0)
        if not valid_keys:
            return m.group(0)
        kept = [n for n in nums if n in valid_keys]
        stripped += len(nums) - len(kept)
        return ("[" + ", ".join(dict.fromkeys(kept)) + "]") if kept else ""

    refined = _SINGLE_NUM_CITE_RE.sub(_guard_num_cite, refined)
    return {
        "section_id": section_id,
        "content": refined,
        "stripped_invalid_count": stripped,
    }


def critique_outline(
    *,
    title: str,
    idea: str,
    sections: list[dict[str, Any]],
    references: list[dict[str, Any]] | None = None,
    venue: str = "neurips",
) -> dict[str, Any]:
    """Reviewer #2 顶会审稿预审体检：5 维打分 + 逐条批判 + 缺失实验/基线预警 + 每条附带一键可执行修订指令。"""
    v_key = _normalize_venue(venue)
    v_spec = VENUE_SPECS[v_key]
    sec_dump = "\n\n".join(
        f"### [{s.get('id')}] {s.get('title')}\n{str(s.get('content') or '')[:1400]}"
        for s in sections
    )[:8500]
    ref_dump = "\n".join(
        f"[{r.get('key')}] {r.get('title', '')} ({r.get('year') or '?'}, {r.get('venue', '')})"
        for r in (references or [])[:15]
    )

    prompt = (
        f"你是一位以严苛、专业著称的 {v_spec['label']} 审稿人（Reviewer #2）兼领域主席（Area Chair）。\n"
        "请深度审阅下方论文大纲，输出客观、尖锐且具有直接可操作性的中文预审报告（严禁空泛夸奖）。\n"
        "重点核查：\n"
        "1. 核心贡献（Claims）是否在 Method 中有形式化机制支撑，并在 Experiments 中有对应基线与消融验证（Claim-to-Experiment 对齐）？\n"
        "2. 相关工作是否遗漏关键流派或仅做流水账堆砌而缺乏差异对比？\n"
        "3. 方法细节是否存在黑盒跳步、缺少数学公式定义或复杂度/泛化边界盲区？\n"
        "4. 每条主要缺陷（weakness）必须绑定到最应该修改的 `target_section_id`（必须取自大纲已有章节 id，如 introduction/related_work/method/experiments/conclusion/abstract），并给出可直接交给 AI 精修该节的 `fix_instruction`。\n\n"
        f"【论文标题】{title}\n"
        f"【研究构想】{idea[:600]}\n"
        f"【大纲各节】\n{sec_dump}\n\n"
        f"【已引用文献（{len(references or [])} 篇）】\n{ref_dump or '（无）'}\n\n"
        "严格返回合法 JSON：\n"
        "{\n"
        '  "overall_score": 78,\n'
        '  "decision_tendency": "Weak Accept",\n'
        '  "summary": "一句话总评（<=70字）",\n'
        '  "scores": {\n'
        '    "novelty": 8,\n'
        '    "problem_clarity": 8,\n'
        '    "technical_rigor": 7,\n'
        '    "experimental_design": 7,\n'
        '    "citation_grounding": 8\n'
        "  },\n"
        '  "strengths": ["具体优点1", "具体优点2"],\n'
        '  "weaknesses": [\n'
        "    {\n"
        '      "severity": "high",\n'
        '      "target_section_id": "experiments",\n'
        '      "issue": "具体指出缺陷所在",\n'
        '      "suggestion": "明确的改进建议",\n'
        '      "fix_instruction": "给 AI 精修本节的直接可执行指令（如：补充针对模块A与模块B的独立消融实验组、新增与强基线[1][2]的延迟与精度权衡分析）"\n'
        "    }\n"
        "  ],\n"
        '  "missing_experiments": ["建议补充的数据集/基线/消融项1", "建议补充项2"],\n'
        '  "claim_alignment": [\n'
        '    {"claim": "贡献点描述", "supported_by": "对应实验/消融", "status": "covered"}\n'
        "  ]\n"
        "}"
    )

    with llm.caller_scope("OutlineCritic"):
        res = llm.chat_json(
            prompt,
            model=settings.llm_model_fast,
            temperature=0.2,
            max_tokens=2000,
            enable_thinking=False,
        )

    raw_scores = res.get("scores") if isinstance(res.get("scores"), dict) else {}
    scores = {
        k: max(1, min(10, int(raw_scores.get(k, 7) or 7)))
        for k in ("novelty", "problem_clarity", "technical_rigor", "experimental_design", "citation_grounding")
    }
    overall = int(res.get("overall_score") or round(sum(scores.values()) * 2))
    overall = max(10, min(100, overall))

    valid_sec_ids = {str(s.get("id")) for s in sections}
    weaknesses: list[dict[str, str]] = []
    for w in (res.get("weaknesses") or [])[:6]:
        if not isinstance(w, dict) or not str(w.get("issue") or "").strip():
            continue
        tgt = str(w.get("target_section_id") or "method").strip().lower()
        if tgt not in valid_sec_ids:
            tgt = sections[0]["id"] if sections else "method"
        sev = str(w.get("severity") or "medium").strip().lower()
        if sev not in ("high", "medium", "low"):
            sev = "medium"
        weaknesses.append(
            {
                "severity": sev,
                "target_section_id": tgt,
                "issue": str(w.get("issue", "")).strip(),
                "suggestion": str(w.get("suggestion", "")).strip(),
                "fix_instruction": str(w.get("fix_instruction") or w.get("suggestion") or "").strip(),
            }
        )

    claim_alignment = []
    for c in (res.get("claim_alignment") or [])[:6]:
        if isinstance(c, dict) and str(c.get("claim") or "").strip():
            st = str(c.get("status") or "partial").strip().lower()
            claim_alignment.append(
                {
                    "claim": str(c.get("claim", "")).strip(),
                    "supported_by": str(c.get("supported_by", "")).strip(),
                    "status": st if st in ("covered", "partial", "missing") else "partial",
                }
            )

    return {
        "overall_score": overall,
        "decision_tendency": str(res.get("decision_tendency") or "Borderline").strip(),
        "summary": str(res.get("summary") or "").strip(),
        "scores": scores,
        "strengths": [str(x).strip() for x in (res.get("strengths") or []) if str(x).strip()][:4],
        "weaknesses": weaknesses,
        "missing_experiments": [str(x).strip() for x in (res.get("missing_experiments") or []) if str(x).strip()][:5],
        "claim_alignment": claim_alignment,
    }


def format_sse(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
