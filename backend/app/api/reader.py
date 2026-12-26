"""模块三 API：双向引用跳转映射、局部划词翻译、按页按需极速翻译、后台增量翻译与双语导出。"""

from __future__ import annotations

import html as _html
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pymupdf
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.core.config import settings
from app.db.models import Block, Paper, Reference, Section, Translation, User
from app.db.session import SessionLocal, get_db
from app.llm import client as llm
from app.parsing.detector import MUPDF_LOCK
from app.parsing.layout import (
    is_figure_obstacle_block,
    refine_figure_bbox_on_page,
    refine_table_bbox_on_page,
)
from app.tasks import runner

log = logging.getLogger(__name__)
router = APIRouter(tags=["阅读与双向联动翻译"])

_TERM_CACHE_HINT = (
    "专有名词/模型名（如 Transformer、Attention、BLEU、LayerNorm、BERT、GPT、ReAct、LoRA）"
    "可保留英文或首次出现括注，LaTeX 公式（$...$ / $$...$$）与代码片段必须原样保留英文。"
)

_CANCEL_LOCK = threading.Lock()
_DB_WRITE_LOCK = threading.Lock()
_CANCELLED_TASKS: set[int] = set()
_FIG_BBOX_CACHE: dict[tuple[str, int, int], list[float]] = {}
_FIG_BBOX_CACHE_MAX = 4000


def invalidate_fig_bbox_cache(paper_path_prefix: str = "") -> None:
    """覆盖/重解析/删除文献时失效对应 PDF 的图表框缓存，防止命中旧版坐标或无限增长。"""
    if not paper_path_prefix:
        if len(_FIG_BBOX_CACHE) > _FIG_BBOX_CACHE_MAX:
            _FIG_BBOX_CACHE.clear()
        return
    norm = str(paper_path_prefix).replace("\\", "/")
    stale = [k for k in list(_FIG_BBOX_CACHE.keys()) if str(k[0]).replace("\\", "/").startswith(norm)]
    for k in stale:
        _FIG_BBOX_CACHE.pop(k, None)

_TABLE_CAP_RE = re.compile(r"^Table\s*\d+(?:\.\d+)?(?:\s*[:.]|\s+[A-Z])", re.I)
_FIG_CAP_RE = re.compile(r"^(?:Figure|Fig\.?)\s*\d+(?:\.\d+)?(?:\s*[:.]|\s+[A-Z])", re.I)
_CAPTION_VERB_RE = re.compile(
    r"^(?:Figure|Fig\.?|Table)\s*\d+(?:\.\d+)?[a-z]?\s+"
    r"(?:depicts|shows|illustrates|presents|compares|summarizes|demonstrates|indicates|"
    r"gives|lists|displays|plots|reports|contains|provides|is|are|was|were|can|may|will|has|have|also|further)\b",
    re.I,
)
_SEC_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:[1-9]|1\d|2[0-5])(?:\.\d{1,2}){0,2}\.?\s+[A-Za-z\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff\-\s:]{1,80}"
    r"|[A-H]\.\d+(?:\.\d+)?\.?\s+[A-Za-z][A-Za-z0-9\-\s:]{1,80}"
    r"|[A-H]\.?\s+[A-Z][A-Za-z0-9\-]{2,}(?:\s+[A-Za-z0-9\-\(\):]{1,})*"
    r"|(?:Abstract|Introduction|Related Works?|Background|Method|Methods|Methodology|Experiments?|Evaluation|Discussion|Limitations?|Conclusion|Conclusions|References|Bibliography|Appendix\.?|Supplementary Material|Acknowledgments?|Acknowledgements?|Acknowlegements?|Broader Impact|Checklist|Contributions|Reproducibility Statement|Ethics Statement)\s*$"
    r")",
    re.I,
)
_APPENDIX_START_RE = re.compile(
    r"^(?:appendix(?:\s+[a-z0-9]|\s+for\b|\.?\s*$)|supplementary\s+material\b|broader\s+impact\b|"
    r"checklist\b|ethics\s+statement\b|reproducibility\s+statement\b|"
    r"a(?:\.\d+|\.)\s+[A-Z][A-Za-z])",
    re.I,
)
_BODY_SEC_TITLE_RE = re.compile(
    r"^(?:abstract|(?:\d+(?:\.\d+)*\.?\s+)?(?:introduction|background|related\s+work|method|approach|overview|preliminaries|model|experiments?|results?|discussion|conclusion|appendix|supplementary))",
    re.I,
)
_FOOTNOTE_START_RE = re.compile(r"^(?:[a-z]\s*[A-Z(\[]|\d+\s*[A-Z(\[]|[*∗†‡§])")
_REF_SECTION_RE = re.compile(r"^(?:references|bibliography|参考文献)\b", re.I)
_REF_SIGNAL_RE = re.compile(
    r"(?:\b(?:19|20)\d{2}[a-z]?\b|arXiv[:\s]|https?://|\bURL\b|\bProceedings\b|\bConference\b|\bJournal\b|"
    r"\bTransactions\b|\bWorkshop\b|\bSymposium\b|\bAdvances in\b|\bNeurIPS\b|\bNIPS\b|\bICLR\b|\bICML\b|"
    r"\bACL\b|\bEMNLP\b|\bCVPR\b|\bICCV\b|\bECCV\b|\bAAAI\b|\bIJCAI\b|\bNAACL\b|\bTACL\b|\bAISTATS\b|"
    r"\bpp\.\s*\d+|\bpages?\s+\d+|\bvol\.\s*\d+|\bet\s+al\.|^\[\d+\]\s+[A-Z]|\bMIT Press\b|\bSpringer\b)",
    re.I,
)
_PROSE_NOT_REF_RE = re.compile(
    r"^(?:This\s+section|In\s+this\s+(?:section|appendix|paper)|We\s+(?:now|present|provide|use|show|organize|evaluate|compare|describe)|"
    r"The\s+(?:basic|version|layer|batch|results|numbers|advantage|purpose|following|model|table|figure)|"
    r"These\s+experiments|Layer\s+normalization\s+is|Under\s+(?:batch|layer|weight)\s+normalization|"
    r"where,?\s+|just\s+as\s+before|Note\s+that|For\s+each|Application\s+of\s+|Supplementary\s+Material|"
    r"Appendix\s+for\b|Teaching\s+machines|Modeling\s+binarized|Learning\s+the\s+magnitude|Order\s+embeddings)",
    re.I,
)
_RUNNING_BOOK_HEADER_RE = re.compile(
    r"^(?:\d{1,3}\s+\d{1,2}\s+[A-Z][A-Za-z\s\-:]{2,42}|\d{1,2}\.\d{1,2}\s+[A-Z][A-Za-z\s\-:]{2,42}\s+\d{1,3})$"
)
_CONTINUATION_STUB_RE = re.compile(
    r"^(?:.*[-–—]\s*Continued from previous page|Continued on next page|Continued from previous page)(?:\s+\d{1,3})?\.?$",
    re.I,
)
_FOOTER_LICENSE_RE = re.compile(
    r"(?:creative commons|draft:\s*please send errata|©\s*mit press|\(c\)\s*mit press|all rights reserved|"
    r"preprint\.\s*under review|published as a conference paper|under review as a conference paper|"
    r"proceedings of the \d+|copyright in this work)",
    re.I,
)
_EMAIL_RE = re.compile(r"(?:\{[^}]{2,80}\}|[\w.+-]+)@[\w.-]+\.[a-z]{2,}", re.I)
_META_P1_HINT_RE = re.compile(
    r"(?:@[\w.-]+\.[a-z]{2,}|provided proper attribution|google brain|google research|"
    r"microsoft corporation|microsoft research|openai|deepmind|meta ai|allen institute|"
    r"university of|department of|institute of|mit press|stanford university|princeton university|"
    r"carnegie mellon|arxiv:\d{4}\.\d+|conference on neural information|iclr\s*\d{4}|neurips\s*\d{4}|"
    r"nips\s*\d{4}|icml\s*\d{4}|acl\s*\d{4}|cvpr\s*\d{4}|\(version\s*\d+\)|inquiries regarding rights)",
    re.I,
)
_PURE_URL_RE = re.compile(r"^(?:\d*\s*https?://\S+\s*)+$", re.I)
_PROMPT_LINE_RE = re.compile(
    r"^(?:Input\s*=|Label\s*=|Thought\s*\d*:|Act\s*\d*:|Obs\s*\d*:|Action\s*\d*:|Observation\s*\d*:|"
    r"QUESTION:|MODEL ANSWER|Instruction:|Prompt:|Response:)",
    re.I,
)
_PROMPT_TABLE_HINT_RE = re.compile(
    r"(?:\bQuestion\b|\bThought\s*\d*\b|\bAction\s*\d*\b|\bObservation\s*\d*\b|\bFinish\[|\bSearch\[|"
    r"\bClaim\b|\bHotpot\s*QA\s*Prompts?\b|\bFEVER\s*Prompts?\b|\bExample\s*\d+\b|"
    r"Continued from previous page|\bMODEL ANSWER\b|\bYou are in the middle of a room\b)",
    re.I,
)
_BULLET_LINE_RE = re.compile(r"^(?:[•●▪◦]\s+|Problem\s+\d+\.\d+)")
_TOC_DOTS_RE = re.compile(r"(?:\.\s*){4,}")
_MATH_SYM_RE = re.compile(r"[∑∏∫√∈∉⊂⊃∪∩∀∃∂∇≈≠≤≥×·±∞←→αβγδεζηθλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩℝℤℕ]")
_MATH_OP_WORDS = {
    "sin", "cos", "tan", "exp", "log", "max", "min", "arg", "dim", "mod", "inf", "sup", "lim",
    "det", "var", "cov", "relu", "softmax", "concat", "head", "attn", "attention", "layernorm",
    "multihead", "where", "and", "for", "with", "math", "mathrm", "mathbf", "mathbb", "operatorname",
    "text", "frac", "sqrt", "sum", "prod", "left", "right", "cdot", "times", "latex",
}
_ACRONYM_SKIP = {
    "BERT", "GPT", "GLUE", "LSTM", "RNN", "CNN", "MLP", "SQUAD", "NER", "MNLI", "COLA", "MRPC",
    "RTE", "WNLI", "STSB", "QQP", "QNLI", "HOTPOTQA", "FEVER", "WEBSHOP", "ALFWORLD", "NLI",
    "QA", "NLP", "LLM", "LLMS", "VIT", "LORA", "REACT", "COT", "BART", "ROBERTA", "DISTILBERT",
    "DPR", "RAG", "XGBOOST", "SEGNET", "UNET", "RESNET", "BLEU", "ROUGE", "WMT", "ACC", "RMSE",
}


def _is_real_table_caption(src: str) -> bool:
    s = (src or "").strip()
    return bool(_TABLE_CAP_RE.match(s) and not _CAPTION_VERB_RE.match(s))


def _is_real_figure_caption(src: str) -> bool:
    s = (src or "").strip()
    return bool(_FIG_CAP_RE.match(s) and not _CAPTION_VERB_RE.match(s))


def _unwrap_latex_fence(text: str) -> tuple[str, bool]:
    s = (text or "").strip()
    m = re.match(r"^```(?:latex|tex|math)?\s*\n?([\s\S]*?)\n?```$", s, re.I)
    if m:
        return m.group(1).strip(), True
    return s, False


def _clean_table_markdown_to_readable_text(raw: str) -> str:
    """将 PyMuPDF 导出的多空列 Markdown 表格清洗为紧凑可读的纯文本行，供 Prompt 框自动译或用户手动译表。"""
    lines: list[str] = []
    for ln in (raw or "").splitlines():
        s = ln.strip()
        if not s:
            continue
        # 跳过纯分隔行 | --- | --- |
        if set(s.replace("|", "").replace("-", "").replace(":", "").strip()) == set():
            continue
        cells = [re.sub(r"\s+", " ", c).strip() for c in s.strip("|").split("|")]
        cells = [c for c in cells if c]
        if not cells:
            continue
        # 过滤粘连表头中的重复空白，按 " · " 或 ": " 优雅拼接
        if len(cells) == 2 and len(cells[0]) <= 28:
            lines.append(f"{cells[0]}: {cells[1]}")
        else:
            lines.append(" | ".join(cells))
    return "\n".join(lines).strip()


def _is_narrative_prompt_table(raw: str) -> bool:
    """识别被 PyMuPDF find_tables() 误吞为表格的 Prompt/轨迹示例框或长自然语言框（如 ReAct p.16–21, 26–27）。"""
    cleaned = _clean_table_markdown_to_readable_text(raw)
    if len(cleaned) < 120:
        return False
    words = [w for w in re.findall(r"[A-Za-z]{3,}", cleaned) if w.lower() not in _MATH_OP_WORDS]
    digits = re.findall(r"\b\d+(?:\.\d+)?%?\b", cleaned)
    if _PROMPT_TABLE_HINT_RE.search(cleaned) and len(words) >= 18:
        return True
    # 长英文自然段落框（非数据指标表）
    if len(words) >= 45 and len(words) > len(digits) * 2.5 and "." in cleaned:
        return True
    return False


def _looks_like_real_reference(src: str) -> bool:
    """在 References 节内二次核验是否为真实参考文献条目，防止附录/补充材料正文被误判为 reference 跳过翻译。"""
    s = (src or "").strip()
    if not s:
        return False
    if _APPENDIX_START_RE.match(s) or _PROSE_NOT_REF_RE.match(s):
        return False
    # 以冒号引出公式或下文的句子绝非参考文献
    if s.endswith(":") and len(s) <= 220:
        return False
    if _REF_SIGNAL_RE.search(s):
        return True
    # 短作者名/期刊残片（无动词句号陈述）仍视作参考文献续行
    lower_prose_verbs = re.findall(r"\b(?:is|are|was|were|have|has|can|will|should|shows?|describes?|applies|applied|compared?|given|follows|defined|initialized|utilize)\b", s, re.I)
    if len(lower_prose_verbs) >= 2 and len(s) >= 55:
        return False
    return len(s) <= 260


def _is_prose_mislabeled_as_formula(raw: str) -> bool:
    """识别旧版解析把含行内公式的完整英文正文段落、引理或算法步骤误标为 formula 的情况，恢复为可翻译正文。"""
    inner, _ = _unwrap_latex_fence(raw)
    if not inner:
        return False
    # 剥离 $...$、LaTeX 命令、花括号与数字后统计真正的英文正文词数
    cleaned = re.sub(r"\$\$[\s\S]*?\$\$|\$[^$\n]*\$", " ", inner)
    cleaned = re.sub(r"\\[A-Za-z]+", " ", cleaned)
    words = [w for w in re.findall(r"[A-Za-z]{3,}", cleaned) if w.lower() not in _MATH_OP_WORDS]
    if len(words) >= 9:
        return True
    if len(words) >= 6 and (
        "." in inner
        or inner.rstrip().endswith(":")
        or re.match(r"^(?:Lemma|Theorem|Proposition|Corollary|Definition|Remark|Proof|We |The |For |Note |Hence|where |randomly|\d+\.\s+[A-Z])", inner)
    ):
        return True
    return False


def _normalize_formula_for_katex(raw: str) -> tuple[str, bool]:
    """规范化公式展示文本，并返回 formula_is_visual（True 表示原文本为碎裂 Unicode，应直接展示 240 DPI 高清原图）。"""
    inner, had_fence = _unwrap_latex_fence(raw)
    if not inner:
        return "", False
    # 已经是规范 LaTeX（含 $$ 或标准反斜杠命令）
    has_clean_latex = bool(
        "$$" in inner
        or re.search(
            r"\\(?:frac|sum|prod|int|sqrt|operatorname|mathrm|mathbf|mathbb|text|cdot|times|leq|geq|partial|leftarrow|rightarrow|alpha|beta|gamma|sigma|mu|phi|theta|ell|nabla|infty|max|min|log|exp)\b",
            inner,
        )
    )
    if has_clean_latex or (had_fence and ("=" in inner or "^" in inner or "_" in inner)):
        if "$$" not in inner:
            # 去掉误混入 fenced block 的单个 $，再用 $$ 包裹以便 KaTeX 渲染
            body = inner.replace("$", "").strip()
            return f"$$\n{body}\n$$", False
        return inner, False
    # 纯 PyMuPDF 碎裂 Unicode 公式（如多行分式/矩阵/下标错位）-> 标记视觉公式卡片渲染 240 DPI 高清原图
    return inner, True


def _is_running_header_or_footer(src: str, bbox: list[float] | None, page: int) -> bool:
    """过滤无阅读价值的页眉页脚、翻页提示与跨页重复版权声明。"""
    s = (src or "").strip()
    if not s:
        return True
    if _CONTINUATION_STUB_RE.match(s):
        return True
    if bbox and len(bbox) == 4:
        bh = bbox[3] - bbox[1]
        if bbox[3] < 58.0 and len(s) < 95:
            return True
        # 教材顶部页眉（如 "88 6 Fitting models"、"1.1 Supervised learning 3"、"2 1 Introduction"）
        if bbox[1] < 125.0 and bh <= 15.0 and _RUNNING_BOOK_HEADER_RE.match(s):
            return True
        # 底部重复版权/草稿页脚（如 MIT Press Creative Commons / Draft errata / ICLR header）
        if page > 1 and (bbox[1] > 690.0 or bbox[3] < 78.0) and len(s) < 165 and _FOOTER_LICENSE_RE.search(s):
            return True
    return False


def _is_meta_block(
    src: str,
    btype: str,
    bbox: list[float] | None,
    page: int,
    is_title_candidate: bool,
    sec_title: str = "",
) -> bool:
    """识别作者/机构/邮箱/会议出处/版权/纯网址等元信息块（绝不误杀首页右栏 Introduction/Abstract 正文段落）。"""
    if btype not in ("text",):
        return False
    s = (src or "").strip()
    if not s:
        return False
    if _PURE_URL_RE.match(s):
        return True
    if len(s) < 180 and _FOOTER_LICENSE_RE.search(s) and (page == 1 or (bbox and len(bbox) == 4 and (bbox[1] < 125 or bbox[1] > 685))):
        return True
    if page == 1 and bbox and len(bbox) == 4:
        if is_title_candidate:
            return False
        # 底部会议出处/版权脚标（即使归入 Abstract/Introduction 节也保留识别）
        if bbox[1] > 695.0 and len(s) < 170 and _META_P1_HINT_RE.search(s):
            return True
        # 长英文自然段落（无邮箱、>=20 个普通小写词或 >=260 字符且含句号）绝不是作者元信息（修复 BERT p.1 右栏导言误吞！）
        has_email = bool(_EMAIL_RE.search(s))
        lower_prose = re.findall(r"\b[a-z]{3,}\b", s)
        if not has_email and (len(lower_prose) >= 20 or (len(s) > 260 and ". " in s)):
            return False
        # 已进入正式章节（如 1 Introduction）且非纯邮箱/作者行 -> 绝不当元信息
        if sec_title and _BODY_SEC_TITLE_RE.match(sec_title) and not has_email and len(lower_prose) >= 10:
            return False
        if bbox[1] < 415.0 and not _SEC_HEADING_RE.match(s) and s.lower() != "abstract":
            if has_email or (_META_P1_HINT_RE.search(s) and len(s) <= 280):
                return True
            # 位于标题下方、摘要上方的作者名/上标行（含多位作者一排如 ReAct p.1 "Shunyu Yao*,1, Jeffrey Zhao2..."）
            if bbox[1] >= 120.0 and len(s) <= 230 and not s.endswith("."):
                toks = s.split()
                if 1 <= len(toks) <= 28 and (
                    re.search(r"[∗*†‡§]|[A-Za-z]\d+,", s)
                    or (len(toks) <= 8 and all(re.match(r"^[A-ZŁÄÖÜÉÈÀÇ][A-Za-z\-.'∗*†‡§\d,]*$", w) for w in toks))
                ):
                    return True
    return False


def _is_pure_noise_block(src: str, btype: str, bbox: list[float] | None) -> bool:
    """过滤无独立阅读意义的碎片噪声块（坐标轴纯数字刻度、纯符号、孤立页码、图内单字符残片）。"""
    if btype in ("figure", "table", "formula", "caption", "reference", "meta"):
        return False
    s = (src or "").strip()
    if not s:
        return True
    if bbox and len(bbox) == 4 and bbox[3] < 58.0 and len(s) < 90:
        return True
    # 纯数字/小数点/百分号/括号/标点/空格组成（坐标轴刻度或孤立页码/方程号）
    if re.fullmatch(r"[\d\s.,:%+\-–—±/()\[\]#∗*†‡]+", s):
        return True
    words = re.findall(r"[A-Za-z]{2,}|[\u4e00-\u9fff]+", s)
    if len(words) == 0:
        return True
    if len(s) <= 32 and len(re.findall(r"\d+(?:\.\d+)?", s)) >= 3 and len(words) <= 2:
        return True
    # 图内碎裂 token 串（如 "C T1 T2 TN"、"Tok 1 ... Tok"、"√dk"、"i∈Bt"）
    if len(s) <= 28 and len(re.findall(r"[A-Za-z]{4,}", s)) == 0 and (
        _MATH_SYM_RE.search(s) or re.search(r"\b[A-Z]\d+\b|\[(?:CLS|SEP|MASK)\]", s)
    ):
        return True
    return False


def _needs_translation(src: str, btype: str) -> bool:
    """清晰界定自动翻译默认翻译哪些内容（手动点击「译本段/强制翻译」永远可覆盖）：
    - 默认不自动译：公式、纯数字表格、参考文献、作者/机构/邮箱/版权元信息、纯数字/刻度、纯缩写、极短期刊年份残片。
    - 默认必译：正文段落、Prompt/轨迹框、图表说明文字、全部章节小标题（含全大写 ABSTRACT/APPENDIX、A. Experimental Settings、Broader Impact 等）。
    """
    if btype in ("formula", "table", "reference", "meta"):
        return False
    s = (src or "").strip()
    if not s:
        return False
    # 已有中文则无需翻译
    if re.search(r"[\u4e00-\u9fff]", s):
        return False
    # 纯缩写/数据集/模型标签不译
    if s.upper() in _ACRONYM_SKIP:
        return False
    # 真正的章节小标题（含全大写 ABSTRACT / REFERENCES / APPENDIX、A. Experimental Settings、5 Training）允许 1+ 个非纯缩写实词翻译
    if _SEC_HEADING_RE.match(s) and len(s) <= 105:
        heading_words = [w for w in re.findall(r"[A-Za-z]{4,}", s) if w.upper() not in _ACRONYM_SKIP]
        return len(heading_words) >= 1
    # 排除纯期刊年份尾行残片（如 "ICLR, 2016." / "Inc., 2015." / "ACL." / "page 622, 2011."）
    if len(s) <= 32 and re.fullmatch(r"(?:[A-Z]{2,10}|Inc\.|Springer|pages?\s*\d+|pp\.\s*\d+|[\d\s,.\-–]+)+", s):
        return False
    # 去掉引用括号、URL、邮箱、行内公式、数字与符号后看是否还有真正的英文自然语句
    stripped = re.sub(r"\([^()]{0,80}(?:19|20)\d{2}[^()]{0,40}\)", " ", s)
    stripped = re.sub(r"https?://\S+|\S+@\S+|\$[^$\n]{1,120}\$", " ", stripped)
    stripped = re.sub(r"\b(?:et\s+al\.?|fig\.?|table)\b", " ", stripped, flags=re.I)
    alpha_words = [w for w in re.findall(r"[A-Za-z]{3,}", stripped) if w.lower() not in _MATH_OP_WORDS and w.upper() not in _ACRONYM_SKIP]
    digits = re.findall(r"\d+(?:\.\d+)?", stripped)
    # 极短纯超参数值行（如 "• Batch size: 16, 32"）或数学变量残片不译
    if len(s) <= 70 and len(digits) >= 3 and len(digits) >= len(alpha_words) and len(alpha_words) <= 3:
        return False
    if len(s) <= 65 and len(_MATH_SYM_RE.findall(s)) >= 2 and len(alpha_words) < 4:
        return False
    # 允许 2 词及以上有意义英文标题/短语（如 "Broader Impact", "Validation Loss", "Cosine similarity"）
    if len(alpha_words) >= 2 and len(stripped.strip()) >= 10 and not _MATH_SYM_RE.search(s):
        return True
    return len(alpha_words) >= 3


def _box_inside_visual(tb: list[float], vb: list[float]) -> bool:
    """判断文本/公式碎块 tb 是否落在图表/原表领地 vb 内部（面积重叠 >=45% 或中心点落入扩张 4pt 的 vb 内）。"""
    if len(tb) != 4 or len(vb) != 4:
        return False
    cx = (tb[0] + tb[2]) * 0.5
    cy = (tb[1] + tb[3]) * 0.5
    if (vb[0] - 4.0) <= cx <= (vb[2] + 4.0) and (vb[1] - 4.0) <= cy <= (vb[3] + 4.0):
        return True
    ix0, iy0 = max(tb[0], vb[0]), max(tb[1], vb[1])
    ix1, iy1 = min(tb[2], vb[2]), min(tb[3], vb[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return False
    inter = (ix1 - ix0) * (iy1 - iy0)
    area = max(1.0, (tb[2] - tb[0]) * (tb[3] - tb[1]))
    return (inter / area) >= 0.45


def _bbox_overlap_ratio(a: list[float], b: list[float]) -> float:
    if len(a) != 4 or len(b) != 4:
        return 0.0
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    a_min = max(1.0, min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])))
    return inter / a_min


def _union_bbox(a: list[float], b: list[float]) -> list[float]:
    return [
        round(min(a[0], b[0]), 1),
        round(min(a[1], b[1]), 1),
        round(max(a[2], b[2]), 1),
        round(max(a[3], b[3]), 1),
    ]


def _reorder_page_items(chunk: list[dict], page_w: float) -> list[dict]:
    """单栏与双栏安全的页内阅读顺序归位：既支持单栏并排图表先左后右，也绝不打乱 IEEE/ACL 双栏顺序。"""
    if len(chunk) <= 1:
        return chunk
    mid = page_w * 0.5
    with_bb = [x for x in chunk if len(x.get("bbox") or []) == 4]
    no_bb = [x for x in chunk if len(x.get("bbox") or []) != 4]
    if len(with_bb) <= 1:
        return chunk

    # 判断是否为双栏正文页（左右栏各自至少 2 个窄非图表块）
    left_narrow = [x for x in with_bb if x["type"] not in ("figure", "table") and x["bbox"][2] < mid + 18.0]
    right_narrow = [x for x in with_bb if x["type"] not in ("figure", "table") and x["bbox"][0] > mid - 18.0]
    is_two_col = len(left_narrow) >= 2 and len(right_narrow) >= 2

    if not is_two_col:
        visuals = [x for x in with_bb if x["type"] in ("figure", "table")]
        others = [x for x in with_bb if x not in visuals]
        visuals.sort(key=lambda x: (round(x["bbox"][1] / 30.0), x["bbox"][0]))
        for v in visuals:
            vy0 = v["bbox"][1]
            insert_at = len(others)
            for k, o in enumerate(others):
                if o["bbox"][1] > vy0 + 18.0:
                    insert_at = k
                    break
            others.insert(insert_at, v)
        return others + no_bb

    # 双栏混排页：按通栏带（wide band）与左右双栏带分段排序，严格保持左栏读完再读右栏
    def _is_wide(x: dict) -> bool:
        bb = x["bbox"]
        return bb[0] < mid - 30.0 and bb[2] > mid + 30.0

    bands: list[list[dict]] = []
    cur_band: list[dict] = []
    for item in sorted(with_bb, key=lambda x: (round(x["bbox"][1], 1), round(x["bbox"][0], 1))):
        if _is_wide(item):
            if cur_band:
                bands.append(cur_band)
                cur_band = []
            bands.append([item])
        else:
            cur_band.append(item)
    if cur_band:
        bands.append(cur_band)

    ordered: list[dict] = []
    for band in bands:
        if len(band) == 1:
            ordered.extend(band)
        else:
            left = sorted([x for x in band if (x["bbox"][0] + x["bbox"][2]) * 0.5 <= mid], key=lambda x: x["bbox"][1])
            right = sorted([x for x in band if (x["bbox"][0] + x["bbox"][2]) * 0.5 > mid], key=lambda x: x["bbox"][1])
            ordered.extend(left)
            ordered.extend(right)
    return ordered + no_bb


def _should_merge_adjacent(prev: dict, cur: dict) -> bool:
    """判断相邻两块是否属于同一逻辑阅读单元（作者卡、连续脚注、断句续段、紧贴列表/提示词示例、拆行参考文献）。"""
    if prev["page"] != cur["page"]:
        return False
    pt, ct = prev["type"], cur["type"]
    if pt in ("figure", "table", "formula") or ct in ("figure", "table", "formula"):
        return False

    pb, cb = prev.get("bbox") or [], cur.get("bbox") or []
    if len(pb) != 4 or len(cb) != 4:
        return False

    # 1) 首页顶部许可声明续行（如 "Provided proper attribution..." + "scholarly works."）或作者/机构网格合并
    if pt == "meta" and ct == "text" and prev["page"] == 1 and pb[1] < 130.0 and -2.0 <= (cb[1] - pb[3]) <= 8.0 and len(cur.get("source") or "") < 60 and not (cur.get("source") or "A")[0].isupper():
        return True
    if pt == "meta" and ct == "meta" and prev["page"] == 1 and pb[1] < 415.0 and cb[1] < 415.0:
        if abs(cb[1] - pb[3]) <= 65.0 and len(prev.get("source") or "") + len(cur.get("source") or "") <= 750:
            return True

    # 2) 被硬拆行的参考文献续行（支持悬挂缩进 x0 右移 +5pt 及年份/URL/小写续行）
    if pt == "reference" and ct == "reference":
        gap_y = cb[1] - pb[3]
        c_src = (cur.get("source") or "").strip()
        if -3.0 <= gap_y <= 6.0 and (
            cb[0] >= pb[0] + 5.0
            or re.match(r"^(?:(?:19|20)\d{2}\b|URL\b|https?://|arXiv|In\s+|Proceedings\b|[a-z])", c_src)
        ):
            return True
        return False

    if pt in ("meta", "reference") or ct in ("meta", "reference"):
        return False

    gap_y = cb[1] - pb[3]
    if gap_y < -14.0 or gap_y > 16.0:
        return False
    inter_x = min(pb[2], cb[2]) - max(pb[0], cb[0])
    min_w = max(1.0, min(pb[2] - pb[0], cb[2] - cb[0]))
    if inter_x < min(30.0, min_w * 0.4):
        return False

    p_src = (prev.get("source") or "").strip()
    c_src = (cur.get("source") or "").strip()
    if not p_src or not c_src:
        return False
    # 绝不把新小节标题并入上一段，也绝不把正文并入上一小节标题
    if _SEC_HEADING_RE.match(c_src) or _SEC_HEADING_RE.match(p_src):
        return False
    if _is_real_figure_caption(c_src) or _is_real_table_caption(c_src):
        return False

    # 3) 连续短脚注（如 ReAct p.5 #13 aHotpotQA... + #14 b(Zhu et al...)、Attention p.1 ∗Equal... + †Work...）
    if _FOOTNOTE_START_RE.match(p_src) and _FOOTNOTE_START_RE.match(c_src) and len(p_src) < 620 and len(c_src) < 320 and gap_y <= 10.0:
        return True
    # 4) 图注/表注后紧贴的续行（如 ReAct p.14 Table 5 caption 断开成 2 块）
    if pt == "caption" and ct == "text" and gap_y <= 6.0 and len(c_src) < 220 and not c_src[0].isupper():
        return True
    # 5) 紧贴的提示词/示例对话块（如 BERT p.13 Input = ... / Label = ...、CoT QUESTION/MODEL ANSWER）
    if (_PROMPT_LINE_RE.match(p_src) or _PROMPT_LINE_RE.match(c_src)) and gap_y <= 16.0 and len(p_src) + len(c_src) <= 600:
        return True
    # 6) 紧贴的短要点列表 / 目录行 / 图片致谢列表（如 UDL p.7 目录点线、p.14 • Chessboard...）
    if (
        (_BULLET_LINE_RE.match(p_src) and _BULLET_LINE_RE.match(c_src))
        or (_TOC_DOTS_RE.search(p_src) and _TOC_DOTS_RE.search(c_src))
    ) and gap_y <= 9.0 and len(p_src) + len(c_src) <= 560:
        return True
    # 7) 纵向轻微重叠的同段被截断续行（如含行内上下标被 PyMuPDF 撕开的两段，gap_y <= 0）
    if pt == "text" and ct == "text" and gap_y <= 1.0 and (not re.search(r"[.!?。！？]$", p_src) or re.match(r"^[a-z0-9(\[]", c_src)):
        return True
    # 8) 前段未句号结尾且下段小写/数字开头（或紧贴断句续段）
    if pt == "text" and ct == "text" and gap_y <= 7.0:
        if not re.search(r"[.!?。！？:;\"”\])]$", p_src) or re.match(r"^[a-z0-9]", c_src):
            return True
    # 9) 极短纯引用/附注紧贴在短注脚下方
    if len(c_src) <= 65 and not _needs_translation(c_src, ct) and len(p_src) <= 240 and gap_y <= 8.0:
        return True
    return False


def _is_garbled_block(b: Block) -> bool:
    """过滤缺失 ToUnicode 映射导致的插图乱码块（大量 \\ufffd / 私有区字符），防止污染译文区与浪费额度。"""
    if b.type == "formula" and (b.latex or "").strip():
        return False
    raw = (b.latex or b.content or "").strip()
    non_ws = [ch for ch in raw if not ch.isspace()]
    if not non_ws:
        return True
    bad = sum(
        1
        for ch in non_ws
        if ch == "\ufffd" or ("\ue000" <= ch <= "\uf8ff") or (ord(ch) < 32 and ch not in "\t\n\r")
    )
    if bad / len(non_ws) >= 0.15:
        return True
    cleaned = "".join(ch for ch in non_ws if ch != "\ufffd" and not ("\ue000" <= ch <= "\uf8ff"))
    meaningful = sum(1 for ch in cleaned if ch.isalnum() or "\u4e00" <= ch <= "\u9fff")
    return meaningful < 2 and len(cleaned) < 4


def _clean_display_text(text: str) -> str:
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd\ue000-\uf8ff]+", "", text or "").strip()


def _is_garbled_markdown_table(md: str) -> bool:
    """检测 PyMuPDF find_tables() 对无竖线学术三线表解析出的粘连/错列/空列脏 Markdown。"""
    s = (md or "").strip()
    if not s or "|" not in s:
        return True
    if re.search(r"[a-z]{16,}", s):
        return True
    if re.search(r"\|\s*\|\s*\|", s):
        return True
    cells = [
        c.strip()
        for ln in s.splitlines()
        if ln.startswith("|") and set(ln.replace("|", "").replace("-", "").strip()) != set()
        for c in ln.strip("|").split("|")
    ]
    if not cells:
        return True
    return max(len(c) for c in cells) >= 95


def _is_false_p1_author_table(src: str, page: int, bbox: list[float] | None, has_p1_table_cap: bool) -> bool:
    """识别第 1 页作者网格被 find_tables() 误判为表格的情况（如 GPT-3 p.1 31 位作者）。"""
    if page != 1 or has_p1_table_cap or not bbox or len(bbox) != 4 or bbox[1] >= 400.0:
        return False
    plain = re.sub(r"[|\-]+", " ", src or "")
    return bool(re.search(r"[∗*†‡@]|OpenAI|Google|Microsoft|University|Department", plain, re.I))


def _is_visual_border_label(src: str, bbox: list[float], *, near_table: bool) -> bool:
    """判断紧贴图表/表格边缘的短文本是否属于表头行、坐标轴名或子图标题（绝不吞并正文句子、小节标题与脚注）。"""
    s = (src or "").strip()
    if not s or len(s) > 125:
        return False
    bh = bbox[3] - bbox[1]
    if bh > 30.0:
        return False
    if _is_real_figure_caption(s) or _is_real_table_caption(s):
        return False
    if _SEC_HEADING_RE.match(s) and (bbox[0] <= 128.0 or 295.0 <= bbox[0] <= 325.0):
        return False
    if _FOOTNOTE_START_RE.match(s):
        return False
    # 排除完整英文陈述句（含 >=7 个小写正文词，或以句号/冒号结尾的长句）
    lower_words = re.findall(r"\b[a-z]{3,}\b", s)
    if len(lower_words) >= 8 and not (near_table and _PROMPT_LINE_RE.match(s)):
        return False
    if s.endswith(".") and len(lower_words) >= 4:
        return False
    if s.endswith(":") and not _PROMPT_LINE_RE.match(s) and len(lower_words) >= 3:
        return False
    return True


def _is_stale_english_fallback(source: str, translation: str, block_type: str) -> bool:
    """识别旧版翻译失败或回写原文导致的脏译文（含旧版 Table/Caption 回写英文），视为未译允许重译覆盖。"""
    tr = (translation or "").strip()
    src = (source or "").strip()
    if not tr:
        return True
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", tr))
    if has_cjk:
        return False
    if block_type in ("formula", "table", "reference", "meta"):
        # 这些类型只有真正含中文的译文才算已翻译，纯英文原文一律不算译文
        return True
    en_letters = sum(1 for ch in src if "a" <= ch.lower() <= "z")
    return tr.lower() == src.lower() or (en_letters >= 10 and len(tr) >= 10)


class SnippetTranslateReq(BaseModel):
    text: str
    context: str = ""
    target_lang: str = "zh"


class FullTranslateReq(BaseModel):
    target_lang: str = "zh"
    page_from: int = Field(default=1, ge=1)
    page_to: int | None = Field(default=None, ge=1)
    include_all: bool = False


class TranslatePageReq(BaseModel):
    page: int = Field(ge=1)
    block_ids: list[int] | None = None
    target_lang: str = "zh"
    force: bool = False
    retranslate: bool = False


class ExplainRegionReq(BaseModel):
    page: int = Field(ge=1)
    bbox: list[float] = Field(min_length=4, max_length=4)
    block_id: int | None = None
    question: str = ""
    force: bool = False


@router.get("/papers/{paper_id}/citations-map")
def get_citations_map(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """返回正文引用标注 [n] 与 References 条目之间的双向锚点映射。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    refs = db.query(Reference).filter(Reference.paper_id == paper_id).order_by(Reference.idx.asc()).all()
    forward: dict[str, list[dict]] = {}
    items = []
    for r in refs:
        ctxs = r.cite_contexts or []
        items.append(
            {
                "id": r.id,
                "idx": r.idx,
                "raw_text": _clean_display_text(r.raw_text),
                "title": _clean_display_text(r.title),
                "year": r.year,
                "page": r.page,
                "bbox": r.bbox or [],
                "cite_contexts": ctxs,
            }
        )
        for c in ctxs:
            pg = str(c.get("page", 1))
            forward.setdefault(pg, []).append(
                {
                    "ref_idx": r.idx,
                    "ref_page": r.page,
                    "ref_bbox": r.bbox or [],
                    "bbox": c.get("bbox") or [],
                    "snippet": c.get("snippet", ""),
                }
            )
    return {"paper_id": paper_id, "references": items, "by_page": forward}


@router.post("/translate/snippet")
async def translate_snippet(
    req: SnippetTranslateReq,
    user: User = Depends(get_current_user),
) -> dict:
    """局部划词/悬停翻译：精准翻译选中英文片段，保留公式与代码（异步非阻塞）。"""
    txt = _clean_display_text(req.text)
    if not txt:
        raise HTTPException(status_code=400, detail="待翻译文本不能为空")

    def _run() -> dict:
        prompt = (
            f"请将以下学术论文片段精准翻译为流畅中文。{_TERM_CACHE_HINT}\n"
            + (f"上下文参考：{req.context[:300]}\n" if req.context else "")
            + f"待译片段：\n{txt[:2500]}\n\n"
            '返回 JSON：{"translation": "中文译文", "terms": [{"en": "原词", "zh": "译法"}]}'
        )
        try:
            res = llm.chat_json(prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
            return {
                "source": txt,
                "translation": res.get("translation", ""),
                "terms": res.get("terms") or [],
            }
        except Exception:  # noqa: BLE001
            trans = llm.complete(
                f"将下面学术英文翻译成流畅中文，代码与公式保留原文：\n{txt[:2500]}",
                model=settings.llm_model_fast,
                temperature=0.1,
                max_tokens=2048,
                enable_thinking=False,
            )
            return {"source": txt, "translation": trans, "terms": []}

    return await run_in_threadpool(_run)


_PROTECT_RE = re.compile(r"(\$\$[\s\S]+?\$\$|\$[^$\n]{1,120}\$|\[\d+(?:\s*[,–-]\s*\d+)*\])")


def _protect_math_cites(text: str) -> tuple[str, dict[str, str]]:
    """翻译前用不可变占位符保护行间/行内 LaTeX 公式与 [12] 引用标记，防止翻译模型改写符号。"""
    saved: dict[str, str] = {}

    def _rep(m: re.Match[str]) -> str:
        key = f"@@KEEP_{len(saved)}@@"
        saved[key] = m.group(0)
        return key

    return _PROTECT_RE.sub(_rep, text), saved


def _restore_math_cites(text: str, saved: dict[str, str]) -> str:
    if not saved:
        return text
    out = text
    for k, v in saved.items():
        out = out.replace(k, v)
    return out


def _block_trans_source(b: Block, *, force: bool = False) -> str:
    raw = _clean_display_text(b.latex or b.content)
    if b.type == "table":
        return _clean_table_markdown_to_readable_text(b.content or raw)[:3200]
    if b.type == "formula" and (force or _is_prose_mislabeled_as_formula(raw)):
        inner, _ = _unwrap_latex_fence(raw)
        return inner[:3200]
    return _clean_display_text(b.content or raw)[:3200]


def _translate_single_batch(batch: list[Block], *, force: bool = False) -> tuple[dict[int, str], list[int]]:
    """翻译单批（<=5 段）文本块，保持数学公式、引用编号与代码原样保留，返回 (译文表, 失败ID列表)。"""
    results: dict[int, str] = {}
    prot_maps: dict[int, dict[str, str]] = {}
    numbered_parts: list[str] = []
    for b in batch:
        clean_src = _block_trans_source(b, force=force)
        if not clean_src:
            continue
        p_txt, p_map = _protect_math_cites(clean_src)
        prot_maps[b.id] = p_map
        numbered_parts.append(f"[[B{b.id}]]\n{p_txt}")
    if not numbered_parts:
        return results, []

    extra_force_hint = (
        "\n补充规则：若某段为参考文献条目，请保留作者与年份并将论文标题/核心主题准确译为中文；"
        "若为 Prompt/对话轨迹/表格内容，请按行译为清晰易读的中文并保留原始结构与关键标签；"
        "若为数学公式，请保留原公式并在下方给出简明中文含义解释；若为章节标题或元信息，请准确译为规范中文。"
        if force
        else "\n补充规则：若某段包含 Prompt/对话轨迹（Question/Thought/Action/Observation 等），请按行译为清晰中文并保留步骤结构。"
    )
    numbered = "\n\n".join(numbered_parts)
    prompt = (
        f"请将以下带 [[B数字]] 编号的学术论文段落逐段翻译为自然流畅、适合直接阅读的学术中文。{_TERM_CACHE_HINT}{extra_force_hint}\n"
        "严格保留每个 [[B数字]] 标记行与所有 @@KEEP_数字@@ 占位符原样不动，不要合并、省略或新增编号，也不要输出多余解释：\n\n"
        f"{numbered}"
    )
    try:
        out = llm.complete(
            prompt,
            model=settings.llm_model_fast,
            temperature=0.1,
            max_tokens=4096,
            enable_thinking=False,
        )
        parts = re.split(r"\[\[B(\d+)\]\]\s*", out)
        if len(parts) >= 3:
            for k in range(1, len(parts) - 1, 2):
                bid = int(parts[k])
                val = _restore_math_cites(parts[k + 1].strip(), prot_maps.get(bid, {}))
                if val:
                    results[bid] = val
    except Exception as exc:  # noqa: BLE001
        log.warning("批量翻译片段失败，降级逐块翻译: %s", exc)

    failed_ids: list[int] = []
    for b in batch:
        if b.id in results:
            continue
        clean_src = _block_trans_source(b, force=force)
        if not clean_src:
            continue
        p_txt, p_map = _protect_math_cites(clean_src)
        try:
            single_prompt = (
                "将下面学术论文内容准确译为自然流畅的中文（所有 @@KEEP_数字@@ 占位符与代码原样保留；"
                "若为参考文献则保留作者年份并翻译论文标题；若为表格/Prompt则按行清晰译出；若为公式则保留公式并给出一句中文解释）：\n"
                f"{p_txt}"
            )
            out_one = llm.complete(
                single_prompt,
                model=settings.llm_model_fast,
                temperature=0.1,
                max_tokens=2048,
                enable_thinking=False,
            )
            if out_one and out_one.strip():
                results[b.id] = _restore_math_cites(out_one.strip(), p_map)
            else:
                failed_ids.append(b.id)
        except Exception as exc:  # noqa: BLE001
            log.warning("单块翻译失败，保留待重试状态 block_id=%s err=%s", b.id, exc)
            failed_ids.append(b.id)
    return results, failed_ids


def _translate_block_batch(
    blocks: list[Block],
    *,
    parallel: bool = False,
    force: bool = False,
) -> tuple[dict[int, str], list[int]]:
    """批量翻译文本块：自动模式跳过乱码与普通纯公式/数值表；force=True 时无条件翻译所有可读块（含参考文献/表格/公式/元信息）。"""
    results: dict[int, str] = {}
    failed_all: list[int] = []
    to_translate: list[Block] = []
    for b in blocks:
        if _is_garbled_block(b):
            continue
        raw_src = _clean_display_text(b.latex or b.content)
        if not force and b.type == "formula" and not _is_prose_mislabeled_as_formula(raw_src):
            continue
        if not force and b.type == "table" and not _is_narrative_prompt_table(b.content or raw_src):
            continue
        if _block_trans_source(b, force=force):
            to_translate.append(b)

    # 长文本块（如整页 Prompt 框）单独成批防止超出输出上下文
    chunks: list[list[Block]] = []
    cur: list[Block] = []
    cur_chars = 0
    for b in to_translate:
        blen = len(_block_trans_source(b, force=force))
        if cur and (len(cur) >= 5 or cur_chars + blen > 4200):
            chunks.append(cur)
            cur = []
            cur_chars = 0
        cur.append(b)
        cur_chars += blen
    if cur:
        chunks.append(cur)

    if parallel and len(chunks) > 1:
        with ThreadPoolExecutor(max_workers=min(3, len(chunks))) as pool:
            for part_map, part_failed in pool.map(lambda ch: _translate_single_batch(ch, force=force), chunks):
                results.update(part_map)
                failed_all.extend(part_failed)
    else:
        for ch in chunks:
            part_map, part_failed = _translate_single_batch(ch, force=force)
            results.update(part_map)
            failed_all.extend(part_failed)
    return results, failed_all


def _render_pdf_crop_png(pdf_path: Path, page_no: int, bbox: list[float], dpi: int = 240, pad: float = 4.0) -> bytes:
    """用 PyMuPDF 矢量重渲染指定 PDF 区域为高清晰度 PNG（240~280 DPI），彻底消除缩放模糊。"""
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="原始 PDF 文件不存在")
    safe_dpi = max(120, min(300, int(dpi)))
    x0, y0, x1, y1 = [float(v) for v in bbox[:4]]
    if x1 < x0:
        x0, x1 = x1, x0
    if y1 < y0:
        y0, y1 = y1, y0
    with MUPDF_LOCK:
        doc = pymupdf.open(pdf_path)
        try:
            if page_no < 1 or page_no > len(doc):
                raise HTTPException(status_code=400, detail=f"页码越界（1~{len(doc)}）")
            pg = doc[page_no - 1]
            clip = pymupdf.Rect(x0 - pad, y0 - pad, x1 + pad, y1 + pad) & pg.rect
            if clip.width < 8 or clip.height < 8:
                raise HTTPException(status_code=400, detail="裁剪区域过小，请框选更大范围")
            pix = pg.get_pixmap(dpi=safe_dpi, clip=clip, alpha=False)
            return pix.tobytes("png")
        finally:
            doc.close()


def _tighten_figure_bbox(bbox: list[float], obstacles: list[list[float]]) -> list[float]:
    """动态收紧旧版解析中向上越界的矢量图 bbox，避免吞并上一节正文或小节标题。"""
    if not bbox or len(bbox) != 4:
        return bbox or []
    x0, y0, x1, y1 = [float(v) for v in bbox]
    if y1 - y0 < 40:
        return bbox
    new_y0 = y0
    for ob in obstacles:
        if len(ob) != 4:
            continue
        if ob[3] <= y1 - 24.0 and ob[3] > new_y0 and ob[2] > x0 + 12.0 and ob[0] < x1 - 12.0:
            new_y0 = ob[3] + 4.0
    if y1 - new_y0 >= 44.0 and new_y0 > y0:
        return [round(x0, 1), round(new_y0, 1), round(x1, 1), round(y1, 1)]
    return bbox


def _serialize_blocks(
    blocks: list[Block],
    trans_map: dict[int, str],
    sec_map: dict[int, str],
    *,
    paper_id: int | None = None,
    pdf_path: Path | None = None,
    region_explanations: dict[str, str] | None = None,
    sec_kind_map: dict[int, str] | None = None,
) -> list[dict]:
    # 1. 预先按页收集有效障碍框、已有图表/表格框、图注映射与首页标题候选
    obstacles_by_page: dict[int, list[list[float]]] = {}
    existing_tables_by_page: dict[int, list[list[float]]] = {}
    existing_figs_by_page: dict[int, list[list[float]]] = {}
    caption_bbox_by_key: dict[tuple[int, str], list[float]] = {}
    has_p1_table_cap = any(
        b.page == 1 and b.type == "caption" and _is_real_table_caption(_clean_display_text(b.content))
        for b in blocks
    )
    false_p1_author_table_ids: set[int] = set()
    page1_title_id: int | None = None
    max_page_seen = max((b.page for b in blocks), default=1)
    for b in blocks:
        if _is_garbled_block(b) or not b.bbox or len(b.bbox) != 4:
            continue
        src_clean = _clean_display_text(b.latex or b.content)
        if not src_clean:
            continue
        if b.type == "table" and _is_false_p1_author_table(src_clean, b.page, list(b.bbox), has_p1_table_cap):
            false_p1_author_table_ids.add(b.id)
            continue
        if (
            page1_title_id is None
            and b.page == 1
            and b.type == "text"
            and 58.0 <= b.bbox[1] <= 235.0
            and not _EMAIL_RE.search(src_clean)
            and not _FOOTER_LICENSE_RE.search(src_clean)
            and not _META_P1_HINT_RE.search(src_clean)
            and len(src_clean) >= 12
            and src_clean[0].isupper()
            and not src_clean.endswith(".")
        ):
            page1_title_id = b.id
        src_norm = re.sub(r"\s+", " ", src_clean.lower())[:180]
        if b.type == "caption" and src_norm:
            caption_bbox_by_key[(b.page, src_norm)] = list(b.bbox)
        if b.type == "table":
            existing_tables_by_page.setdefault(b.page, []).append(list(b.bbox))
        if b.type == "figure":
            existing_figs_by_page.setdefault(b.page, []).append(list(b.bbox))
        if is_figure_obstacle_block(b.type, b.content, b.bbox, 612.0):
            obstacles_by_page.setdefault(b.page, []).append(list(b.bbox))

    # 2. 按「已有原表精修 -> 缺失原表合成 -> 已有插图精修 -> 缺失插图合成」顺序精准标定全部真实视觉边界
    refined_tbl_map: dict[int, list[float]] = {}
    refined_map: dict[int, list[float]] = {}
    synth_table_map: dict[int, list[float]] = {}
    synth_fig_map: dict[int, list[float]] = {}
    page_widths: dict[int, float] = {}
    to_refine_tbl: list[Block] = []
    to_synth_tbl: list[Block] = []
    to_refine_fig: list[tuple[Block, list[float] | None]] = []
    to_synth_fig: list[Block] = []

    for b in blocks:
        if b.id in false_p1_author_table_ids or _is_garbled_block(b) or not b.bbox or len(b.bbox) != 4:
            continue
        pid_key = paper_id or b.paper_id or 0
        src_c = _clean_display_text(b.content)
        if b.type == "table":
            cached_rt = _FIG_BBOX_CACHE.get(("tbl", pid_key, b.id))
            if cached_rt:
                refined_tbl_map[b.id] = cached_rt
            else:
                to_refine_tbl.append(b)
        elif b.type == "caption" and _is_real_table_caption(src_c):
            pg_tbls = existing_tables_by_page.get(b.page, [])
            has_near_tbl = any(
                min(tb[2], b.bbox[2]) - max(tb[0], b.bbox[0]) > 40.0
                and (abs(tb[3] - b.bbox[1]) < 130.0 or abs(tb[1] - b.bbox[3]) < 130.0)
                for tb in pg_tbls
            )
            if not has_near_tbl:
                cached_t = _FIG_BBOX_CACHE.get(("stbl", pid_key, b.id))
                if cached_t:
                    synth_table_map[b.id] = cached_t
                else:
                    to_synth_tbl.append(b)
        elif b.type == "figure":
            cached = _FIG_BBOX_CACHE.get(("fig", pid_key, b.id))
            if cached:
                refined_map[b.id] = cached
            else:
                src_norm = re.sub(r"\s+", " ", _clean_display_text(b.latex or b.content).lower())[:180]
                to_refine_fig.append((b, caption_bbox_by_key.get((b.page, src_norm))))
        elif b.type == "caption" and _is_real_figure_caption(src_c):
            pg_figs = existing_figs_by_page.get(b.page, [])
            has_near_fig = any(
                min(fb[2], b.bbox[2]) - max(fb[0], b.bbox[0]) > 35.0
                and (abs(fb[3] - b.bbox[1]) < 170.0 or _box_inside_visual(list(b.bbox), fb))
                for fb in pg_figs
            )
            if not has_near_fig:
                cached_sf = _FIG_BBOX_CACHE.get(("sfig", pid_key, b.id))
                if cached_sf:
                    synth_fig_map[b.id] = cached_sf
                else:
                    to_synth_fig.append(b)

    if (to_refine_tbl or to_synth_tbl or to_refine_fig or to_synth_fig) and pdf_path and pdf_path.exists():
        try:
            with MUPDF_LOCK:
                doc = pymupdf.open(pdf_path)
                try:
                    # 2a) 先精修已有 find_tables() 表格边界（补全被漏切的 \\toprule 表头行与底线，如 ReAct p.6 Table 2 / LoRA p.23）
                    for tb in to_refine_tbl:
                        if tb.page < 1 or tb.page > len(doc):
                            continue
                        pg = doc[tb.page - 1]
                        pw = float(pg.rect.width)
                        page_widths[tb.page] = pw
                        tbl_obs = [
                            ob.bbox
                            for ob in blocks
                            if ob.page == tb.page
                            and ob.id != tb.id
                            and ob.bbox
                            and len(ob.bbox) == 4
                            and (
                                ob.type == "caption"
                                or (
                                    ob.type == "text"
                                    and (
                                        (
                                            _SEC_HEADING_RE.match(_clean_display_text(ob.content))
                                            and (ob.bbox[0] <= pw * 0.24 or pw * 0.48 <= ob.bbox[0] <= pw * 0.58)
                                        )
                                        or (
                                            len(_clean_display_text(ob.content)) >= 120
                                            and (ob.bbox[3] - ob.bbox[1]) >= 22.0
                                        )
                                    )
                                )
                            )
                        ]
                        rt_bb = refine_table_bbox_on_page(pg, raw_bbox=list(tb.bbox), obstacle_bboxes=tbl_obs)
                        if rt_bb and len(rt_bb) == 4:
                            refined_tbl_map[tb.id] = rt_bb
                            _FIG_BBOX_CACHE[("tbl", paper_id or tb.paper_id or 0, tb.id)] = rt_bb
                            obstacles_by_page.setdefault(tb.page, []).append(rt_bb)

                    # 2b) 再合成缺少表格实体的 Table N: 原表（支持表注在上方或下方），并立刻加入同页障碍列表
                    for tb in to_synth_tbl:
                        if tb.page < 1 or tb.page > len(doc):
                            continue
                        pg = doc[tb.page - 1]
                        pw = float(pg.rect.width)
                        page_widths[tb.page] = pw
                        pg_obs = [
                            ob.bbox
                            for ob in blocks
                            if ob.page == tb.page
                            and ob.id != tb.id
                            and ob.bbox
                            and len(ob.bbox) == 4
                            and (
                                (ob.type == "caption" and (_is_real_figure_caption(_clean_display_text(ob.content)) or _is_real_table_caption(_clean_display_text(ob.content))))
                                or (
                                    ob.type == "text"
                                    and (
                                        (
                                            _SEC_HEADING_RE.match(_clean_display_text(ob.content))
                                            and (ob.bbox[0] <= pw * 0.24 or pw * 0.48 <= ob.bbox[0] <= pw * 0.58)
                                        )
                                        or (
                                            len(_clean_display_text(ob.content)) >= 145
                                            and (ob.bbox[2] - ob.bbox[0]) >= pw * 0.55
                                            and not _PROMPT_LINE_RE.match(_clean_display_text(ob.content))
                                        )
                                    )
                                )
                            )
                        ]
                        t_bb = refine_figure_bbox_on_page(
                            pg,
                            cap_bbox=list(tb.bbox),
                            fallback_bbox=None,
                            obstacle_bboxes=pg_obs,
                            direction="auto",
                            is_table=True,
                        )
                        if t_bb and len(t_bb) == 4 and (t_bb[3] - t_bb[1]) >= 42.0:
                            synth_table_map[tb.id] = t_bb
                            _FIG_BBOX_CACHE[("stbl", paper_id or tb.paper_id or 0, tb.id)] = t_bb
                            obstacles_by_page.setdefault(tb.page, []).append(t_bb)

                    # 2c) 精修已有 figure 块（已包含精修与合成的原表框作为障碍，彻底杜绝插图向上吞并原表）
                    for b, cap_bb in to_refine_fig:
                        if b.page < 1 or b.page > len(doc):
                            continue
                        pg = doc[b.page - 1]
                        pw = float(pg.rect.width)
                        page_widths[b.page] = pw
                        pg_obs = [
                            ob.bbox
                            for ob in blocks
                            if ob.page == b.page
                            and ob.id != b.id
                            and ob.bbox
                            and len(ob.bbox) == 4
                            and is_figure_obstacle_block(ob.type, ob.content, ob.bbox, pw)
                            and ob.bbox != cap_bb
                        ] + [
                            st_bb
                            for bid_st, st_bb in list(synth_table_map.items()) + list(refined_tbl_map.items())
                            if any(x.id == bid_st and x.page == b.page for x in blocks)
                        ]
                        ref_bb = refine_figure_bbox_on_page(
                            pg,
                            cap_bbox=cap_bb,
                            fallback_bbox=list(b.bbox or []),
                            obstacle_bboxes=pg_obs,
                            direction="above",
                        )
                        if ref_bb and len(ref_bb) == 4:
                            refined_map[b.id] = ref_bb
                            _FIG_BBOX_CACHE[("fig", paper_id or b.paper_id or 0, b.id)] = ref_bb

                    # 2d) 为无图实体的真 Figure N 图注合成原图视觉框（500 页长教材自动出高清插图卡）
                    for fb in to_synth_fig:
                        if fb.page < 1 or fb.page > len(doc):
                            continue
                        pg = doc[fb.page - 1]
                        pw = float(pg.rect.width)
                        page_widths[fb.page] = pw
                        pg_obs = [
                            ob.bbox
                            for ob in blocks
                            if ob.page == fb.page
                            and ob.id != fb.id
                            and ob.bbox
                            and len(ob.bbox) == 4
                            and is_figure_obstacle_block(ob.type, ob.content, ob.bbox, pw)
                        ] + [
                            st_bb
                            for bid_st, st_bb in list(synth_table_map.items()) + list(refined_tbl_map.items())
                            if any(x.id == bid_st and x.page == fb.page for x in blocks)
                        ]
                        sf_bb = refine_figure_bbox_on_page(
                            pg,
                            cap_bbox=list(fb.bbox),
                            fallback_bbox=None,
                            obstacle_bboxes=pg_obs,
                            direction="above",
                        )
                        if sf_bb and len(sf_bb) == 4 and (sf_bb[3] - sf_bb[1]) >= 45.0:
                            synth_fig_map[fb.id] = sf_bb
                            _FIG_BBOX_CACHE[("sfig", paper_id or fb.paper_id or 0, fb.id)] = sf_bb
                finally:
                    doc.close()
        except Exception:  # noqa: BLE001
            log.warning("运行时 PDF 矢量图表/原表边界精修降级: paper_id=%s", paper_id)

    # 2e) 去重被大图包裹的无名子位图（如 Pangu-Weather p.2/11、SegNet p.2）及文末作者头像小图（如 SegNet p.14）
    captioned_fig_boxes_by_page: dict[int, list[list[float]]] = {}
    for b in blocks:
        if _is_garbled_block(b) or not b.bbox or len(b.bbox) != 4:
            continue
        if b.type == "figure":
            src_c = _clean_display_text(b.content)
            if not re.fullmatch(r"Figure\s*\(Page\s*\d+\)", src_c, re.I):
                captioned_fig_boxes_by_page.setdefault(b.page, []).append(refined_map.get(b.id) or list(b.bbox))
        elif b.id in synth_fig_map:
            captioned_fig_boxes_by_page.setdefault(b.page, []).append(synth_fig_map[b.id])

    skipped_subfig_ids: set[int] = set()
    for b in blocks:
        if b.type == "figure" and b.bbox and len(b.bbox) == 4:
            src_c = _clean_display_text(b.content)
            if re.fullmatch(r"Figure\s*\(Page\s*\d+\)", src_c, re.I):
                fb = refined_map.get(b.id) or list(b.bbox)
                fw, fh = fb[2] - fb[0], fb[3] - fb[1]
                # 被带图注大图包裹的无名子图，或 IEEE 文末作者小头像（宽<115且高<125）直接过滤
                if any(_bbox_overlap_ratio(fb, big) >= 0.35 for big in captioned_fig_boxes_by_page.get(b.page, [])):
                    skipped_subfig_ids.add(b.id)
                elif b.page >= max(4, max_page_seen - 1) and fw < 115.0 and fh < 125.0:
                    skipped_subfig_ids.add(b.id)

    # 2f) 视觉边界外围孤立标签吸收（自动把紧贴图/表外沿 <=22pt 的表头行、坐标轴名与子图标题纳入图/表裁剪框）
    visual_entries_by_page: dict[int, list[tuple[int, str, list[float]]]] = {}
    for b in blocks:
        if b.id in skipped_subfig_ids or b.id in false_p1_author_table_ids or _is_garbled_block(b) or not b.bbox or len(b.bbox) != 4:
            continue
        if b.type == "figure":
            vb = list(refined_map.get(b.id) or b.bbox)
            visual_entries_by_page.setdefault(b.page, []).append((b.id, "figure", vb))
        elif b.type == "table":
            vb = list(refined_tbl_map.get(b.id) or b.bbox)
            visual_entries_by_page.setdefault(b.page, []).append((b.id, "table", vb))
        elif b.id in synth_table_map:
            visual_entries_by_page.setdefault(b.page, []).append((b.id, "stbl", list(synth_table_map[b.id])))
        elif b.id in synth_fig_map:
            visual_entries_by_page.setdefault(b.page, []).append((b.id, "sfig", list(synth_fig_map[b.id])))

    # 同页所有 caption 框，用于避免把 caption 另一侧的正文误吸进图表
    cap_boxes_by_page: dict[int, list[list[float]]] = {}
    for b in blocks:
        if b.type == "caption" and b.bbox and len(b.bbox) == 4:
            cap_boxes_by_page.setdefault(b.page, []).append(list(b.bbox))

    for b in blocks:
        if b.type != "text" or _is_garbled_block(b) or not b.bbox or len(b.bbox) != 4:
            continue
        entries = visual_entries_by_page.get(b.page)
        if not entries:
            continue
        tb = list(b.bbox)
        # 已经在某个视觉框内则无需扩展
        if any(_box_inside_visual(tb, v[2]) for v in entries):
            continue
        src_c = _clean_display_text(b.content)
        tw = max(1.0, tb[2] - tb[0])
        pg_caps = cap_boxes_by_page.get(b.page, [])
        for idx_v, (vid, vkind, vb) in enumerate(entries):
            near_tbl = vkind in ("table", "stbl")
            if not _is_visual_border_label(src_c, tb, near_table=near_tbl):
                continue
            ix = min(vb[2] + 8.0, tb[2]) - max(vb[0] - 8.0, tb[0])
            if ix < min(22.0, tw * 0.45):
                continue
            gap_above = vb[1] - tb[3]
            gap_below = tb[1] - vb[3]
            is_adj = (-10.0 <= gap_above <= 22.0) or (-10.0 <= gap_below <= 18.0)
            if not is_adj:
                continue
            # 若本文本块与视觉框之间隔着一条图注/表注，则绝不跨过图注去吸收
            lo_y, hi_y = min(tb[1], vb[1]), max(tb[3], vb[3])
            cap_between = any(
                (min(cb[2], vb[2]) - max(cb[0], vb[0])) >= 30.0
                and ((tb[3] <= cb[1] + 2.0 and cb[3] <= vb[1] + 2.0) or (vb[3] <= cb[1] + 2.0 and cb[3] <= tb[1] + 2.0))
                for cb in pg_caps
            )
            if cap_between or (hi_y - lo_y) > 650.0:
                continue
            new_vb = [
                round(min(vb[0], tb[0] - 3.0), 1),
                round(min(vb[1], tb[1] - 3.0), 1),
                round(max(vb[2], tb[2] + 3.0), 1),
                round(max(vb[3], tb[3] + 3.0), 1),
            ]
            entries[idx_v] = (vid, vkind, new_vb)
            if vkind == "figure":
                refined_map[vid] = new_vb
            elif vkind == "table":
                refined_tbl_map[vid] = new_vb
            elif vkind == "stbl":
                synth_table_map[vid] = new_vb
            elif vkind == "sfig":
                synth_fig_map[vid] = new_vb
            break

    # 3. 汇总本页全部「视觉图/表领地」，吞并落在图/表内部的碎裂坐标轴刻度、表头行、图例与表内公式残片
    visual_zones_by_page: dict[int, list[list[float]]] = {
        pg: [v[2] for v in entries] for pg, entries in visual_entries_by_page.items()
    }

    explanations = region_explanations or {}
    sk_map = sec_kind_map or {}
    items: list[dict] = []
    seen_page_norm: dict[tuple[int, str], int] = {}
    reordered_pages: set[int] = set()

    # 3b. 按页预统计「参考文献节内真正含引文特征（年份/会议/arXiv/[n]）的块数」，彻底防止 References 泄漏吞并整页附录（如 LayerNorm p.13–14）
    ref_signal_pages: dict[int, int] = {}
    for b in blocks:
        if b.id in skipped_subfig_ids or _is_garbled_block(b) or b.type != "text":
            continue
        sec_t = _clean_display_text(sec_map.get(b.section_id, "")) if b.section_id else ""
        sec_k = sk_map.get(b.section_id, "") if b.section_id else ""
        if sec_k == "references" or bool(_REF_SECTION_RE.match(sec_t)):
            txt_chk = _clean_display_text(b.latex or b.content)
            if _REF_SIGNAL_RE.search(txt_chk) and not _PROSE_NOT_REF_RE.match(txt_chk):
                ref_signal_pages[b.page] = ref_signal_pages.get(b.page, 0) + 1

    exited_ref_sec = False

    for idx_in_seq, b in enumerate(blocks):
        if b.id in skipped_subfig_ids or _is_garbled_block(b):
            continue
        raw_src = _clean_display_text(b.latex or b.content)
        if not raw_src:
            continue

        sec_title = _clean_display_text(sec_map.get(b.section_id, "")) if b.section_id else ""
        sec_kind = sk_map.get(b.section_id, "") if b.section_id else ""
        raw_is_ref_sec = sec_kind == "references" or bool(_REF_SECTION_RE.match(sec_title))
        if raw_is_ref_sec and _APPENDIX_START_RE.match(raw_src):
            exited_ref_sec = True
        elif not raw_is_ref_sec:
            exited_ref_sec = False
        is_ref_sec = raw_is_ref_sec and not exited_ref_sec and ref_signal_pages.get(b.page, 0) >= 1

        eff_type = b.type
        eff_bbox = list(b.bbox or [])
        eff_cap_bbox: list[float] = []
        src = raw_src
        table_md_clean = ""
        formula_is_visual = False
        is_visual_tbl = False
        is_prompt_box = False

        # 纠偏 0：首页被 find_tables() 误判为表格的多作者网格（如 GPT-3 p.1）还原为清爽元信息卡
        if b.id in false_p1_author_table_ids:
            eff_type = "meta"
            plain_lines = [
                re.sub(r"\s{2,}", " ", ln.replace("|", " ")).strip()
                for ln in raw_src.splitlines()
                if ln.strip() and not set(ln.replace("|", "").replace("-", "").strip()) == set()
            ]
            src = "\n".join(x for x in plain_lines if x) or raw_src
        # 纠偏 A：把旧版误判为 formula 的含行内公式正文段落、引理或 Prompt 示例行救回为正文
        elif eff_type == "formula" and (_is_prose_mislabeled_as_formula(raw_src) or _PROMPT_LINE_RE.match(raw_src)):
            src, _ = _unwrap_latex_fence(raw_src)
            eff_type = "text"
        # 纠偏 B：把正文里引用插图的普通句子（如 "Figure 1.2 depicts..."）从 caption 救回为正文
        elif eff_type == "caption" and b.id not in synth_table_map and b.id not in synth_fig_map and _CAPTION_VERB_RE.match(src):
            eff_type = "text"

        if eff_type == "figure":
            if b.id in refined_map:
                if refined_map[b.id] != eff_bbox:
                    reordered_pages.add(b.page)
                eff_bbox = refined_map[b.id]
            elif len(eff_bbox) == 4:
                tight = _tighten_figure_bbox(eff_bbox, obstacles_by_page.get(b.page, []))
                if tight != eff_bbox:
                    eff_bbox = tight
                    reordered_pages.add(b.page)
        elif eff_type == "table":
            if b.id in refined_tbl_map:
                if refined_tbl_map[b.id] != eff_bbox:
                    reordered_pages.add(b.page)
                eff_bbox = refined_tbl_map[b.id]
            # 统一采用视觉优先学术表格卡片（240 DPI 高清原表直出，绝不默认展示粘连错列的脏 Markdown）
            is_visual_tbl = True
            table_md_clean = "" if _is_garbled_markdown_table(raw_src) else raw_src
            if _is_narrative_prompt_table(b.content or raw_src):
                # Prompt / 轨迹 / 长文本示例框（如 ReAct p.16–21, 26–27）：保留高清原图，同时提取可读文本支持自动与手动翻译
                is_prompt_box = True
                src = _clean_table_markdown_to_readable_text(b.content or raw_src) or f"表格（第 {b.page} 页）"
            else:
                src = f"表格（第 {b.page} 页）"
        elif b.id in synth_table_map:
            eff_type = "table"
            eff_cap_bbox = list(b.bbox or [])
            eff_bbox = synth_table_map[b.id]
            is_visual_tbl = True
            reordered_pages.add(b.page)
        elif b.id in synth_fig_map:
            eff_type = "figure"
            eff_cap_bbox = list(b.bbox or [])
            eff_bbox = synth_fig_map[b.id]
            reordered_pages.add(b.page)
        elif eff_type != "meta":
            # 吞并落在图表/原表领地内部的碎裂正文与公式残片（如 ReAct p.6 表头、Pre-LN p.4 Table 1 公式碎行、BERT Fig.1/4 标签）
            if eff_type in ("text", "formula") and len(eff_bbox) == 4:
                if any(_box_inside_visual(eff_bbox, vz) for vz in visual_zones_by_page.get(b.page, [])):
                    continue
            # 过滤跨页重复页眉页脚与翻页提示
            if eff_type == "text" and _is_running_header_or_footer(src, eff_bbox, b.page):
                continue
            # 归类参考文献（二次校验 _looks_like_real_reference，绝不吞并附录/补充材料正文）
            if eff_type == "text" and (
                (is_ref_sec and not _REF_SECTION_RE.fullmatch(src.strip()) and len(src) > 16 and _looks_like_real_reference(src))
                or (b.page >= 6 and re.match(r"^\[\d+\]\s+[A-Z]", src) and len(src) <= 520)
            ):
                eff_type = "reference"
            # 归类首页作者/机构/邮箱/会议出处/纯网址元信息（绝不误杀首页右栏 Introduction/Abstract 段落）
            elif eff_type == "text" and _is_meta_block(src, eff_type, eff_bbox, b.page, b.id == page1_title_id, sec_title):
                eff_type = "meta"
            # 过滤坐标轴纯数字、纯符号与孤立噪声碎块
            elif eff_type == "text" and _is_pure_noise_block(src, eff_type, eff_bbox):
                continue

        if eff_type == "formula":
            src, formula_is_visual = _normalize_formula_for_katex(src)

        raw_tr = _clean_display_text(trans_map.get(b.id, ""))
        has_cjk_tr = bool(raw_tr and re.search(r"[\u4e00-\u9fff]", raw_tr))
        if eff_type in ("reference", "meta", "formula"):
            # 默认跳过自动翻译，但若用户已手动翻译过（库中含有效中文译文），必须完整保留展示！
            clean_tr = raw_tr if has_cjk_tr else ""
        elif eff_type == "table" and b.id not in synth_table_map:
            clean_tr = raw_tr if has_cjk_tr else ""
        else:
            check_type = "caption" if (b.id in synth_table_map or b.id in synth_fig_map) else eff_type
            clean_tr = "" if _is_stale_english_fallback(src, raw_tr, check_type) else raw_tr
            if (b.id in synth_table_map or b.id in synth_fig_map) and has_cjk_tr:
                clean_tr = raw_tr

        # 同页完全重复的图注/图表文本块自动去重（优先保留 figure 图像信息与已有中文译文）
        norm_key = (b.page, re.sub(r"\s+", " ", src.lower())[:180])
        if eff_type != "table" and norm_key in seen_page_norm:
            prev_idx = seen_page_norm[norm_key]
            prev = items[prev_idx]
            if clean_tr and not prev["translation"]:
                prev["translation"] = clean_tr
                if re.search(r"[\u4e00-\u9fff]", clean_tr):
                    prev["needs_translation"] = False
            if b.type == "caption" and len(eff_bbox) == 4 and prev["type"] in ("figure", "table"):
                prev["caption_bbox"] = eff_bbox
                prev["caption_block_id"] = b.id
            continue

        pid = paper_id or b.paper_id
        img_url = ""
        if eff_type in ("figure", "table", "formula") and len(eff_bbox) == 4 and pid:
            img_url = (
                f"/api/papers/{pid}/page-crop?page={b.page}"
                f"&x0={eff_bbox[0]}&y0={eff_bbox[1]}&x1={eff_bbox[2]}&y1={eff_bbox[3]}&dpi=240"
            )

        if eff_type == "figure" and not eff_cap_bbox:
            eff_cap_bbox = caption_bbox_by_key.get(norm_key, [])

        if b.id in synth_table_map or b.id in synth_fig_map:
            need_tr = _needs_translation(src, "caption")
        elif is_prompt_box:
            need_tr = _needs_translation(src, "text")
        else:
            need_tr = _needs_translation(src, eff_type)
        if clean_tr and re.search(r"[\u4e00-\u9fff]", clean_tr):
            need_tr = False
        elif need_tr and clean_tr:
            # 防止出现 needs_translation=True 与非空英文回写 translation 同时存在的矛盾
            clean_tr = ""

        if eff_type != "table":
            seen_page_norm[norm_key] = len(items)
        items.append(
            {
                "block_id": b.id,
                "caption_block_id": b.id if (b.id in synth_table_map or b.id in synth_fig_map) else None,
                "merged_block_ids": [b.id],
                "type": eff_type,
                "page": b.page,
                "bbox": eff_bbox,
                "caption_bbox": eff_cap_bbox,
                "section": sec_title,
                "source": src,
                "translation": clean_tr,
                "needs_translation": need_tr,
                "is_visual_table": is_visual_tbl,
                "is_prompt_box": is_prompt_box,
                "table_markdown": table_md_clean,
                "formula_is_visual": formula_is_visual,
                "html": b.html or "",
                "image_url": img_url,
                "vlm_explanation": explanations.get(str(b.id), ""),
                "_orig_seq": idx_in_seq,
            }
        )

    # 4. 单双栏安全的页内阅读顺序归位（绝不打乱双栏论文左右栏顺序）
    if reordered_pages:
        grouped: list[dict] = []
        i = 0
        while i < len(items):
            pg = items[i]["page"]
            j = i
            while j < len(items) and items[j]["page"] == pg:
                j += 1
            chunk = items[i:j]
            if pg in reordered_pages:
                pw = page_widths.get(pg, 612.0)
                chunk = _reorder_page_items(chunk, pw)
            grouped.extend(chunk)
            i = j
        items = grouped

    # 5a. 公式碎片合并与重叠吸收：支持在同页最近 6 个块内检测重叠（解决跨块穿插的上下标残片、Hessian 矩阵与行内嵌套公式）
    pid_global = paper_id or (blocks[0].paper_id if blocks else None)
    formula_cleaned: list[dict] = []
    for it in items:
        absorbed = False
        cb = it.get("bbox") or []
        if len(cb) == 4 and formula_cleaned:
            # 先在同页近邻（最多回溯 6 个块）检查高度重叠块（如 Attention p.5 的 i, KW K / 行内嵌入 formula）
            for back_idx in range(len(formula_cleaned) - 1, max(-1, len(formula_cleaned) - 7), -1):
                prev = formula_cleaned[back_idx]
                if prev["page"] != it["page"]:
                    break
                pb = prev.get("bbox") or []
                if len(pb) != 4:
                    continue
                ov = _bbox_overlap_ratio(pb, cb)
                gap_y = cb[1] - pb[3]
                inter_x = min(pb[2], cb[2]) - max(pb[0], cb[0])
                same_band_y = abs(pb[1] - cb[1]) <= 16.0 and abs(pb[3] - cb[3]) <= 18.0
                gap_x = max(cb[0] - pb[2], pb[0] - cb[2])
                is_direct_prev = back_idx == len(formula_cleaned) - 1

                # 1) 两块 formula 重叠或紧邻 -> 合并为统一公式块，重算高清裁剪链接
                if prev["type"] == "formula" and it["type"] == "formula":
                    if ov >= 0.15 or (is_direct_prev and (-6.0 <= gap_y <= 15.0 and inter_x >= -12.0)) or (same_band_y and gap_x <= 36.0):
                        prev["bbox"] = _union_bbox(pb, cb)
                        prev["source"] = f"{prev['source']}\n{it['source']}".strip()
                        prev["merged_block_ids"].extend(it.get("merged_block_ids") or [it["block_id"]])
                        prev["formula_is_visual"] = bool(prev.get("formula_is_visual") or it.get("formula_is_visual"))
                        if pid_global:
                            ub = prev["bbox"]
                            prev["image_url"] = (
                                f"/api/papers/{pid_global}/page-crop?page={prev['page']}"
                                f"&x0={ub[0]}&y0={ub[1]}&x1={ub[2]}&y1={ub[3]}&dpi=240"
                            )
                        absorbed = True
                        break

                # 2) 重叠在正文段落内部的行内短公式块（如 Attention p.4 #12 / Pre-LN p.5 行内公式）-> 吸收进所属正文块避免重叠双框
                if prev["type"] == "text" and it["type"] == "formula" and ov >= 0.55 and len(prev["source"]) >= 55:
                    prev["bbox"] = _union_bbox(pb, cb)
                    prev["merged_block_ids"].extend(it.get("merged_block_ids") or [it["block_id"]])
                    absorbed = True
                    break

                # 3) 重叠或紧贴公式的极短数学残片 text（如 √dk、i∈Bt、i , KW K）或被 VLM 公式覆盖的残缺前缀直接并入公式框
                if prev["type"] == "formula" and it["type"] == "text" and (
                    (not it["needs_translation"] and len(it["source"]) <= 52)
                    or (ov >= 0.70 and len(it["source"]) <= len(prev["source"]))
                ):
                    if ov >= 0.25 or (is_direct_prev and -6.0 <= gap_y <= 8.0 and inter_x >= 0.0) or (same_band_y and gap_x <= 26.0):
                        prev["bbox"] = _union_bbox(pb, cb)
                        prev["merged_block_ids"].extend(it.get("merged_block_ids") or [it["block_id"]])
                        if pid_global:
                            ub = prev["bbox"]
                            prev["image_url"] = (
                                f"/api/papers/{pid_global}/page-crop?page={prev['page']}"
                                f"&x0={ub[0]}&y0={ub[1]}&x1={ub[2]}&y1={ub[3]}&dpi=240"
                            )
                        absorbed = True
                        break
                if prev["type"] == "text" and it["type"] == "formula" and (
                    (not prev["needs_translation"] and len(prev["source"]) <= 52)
                    or (ov >= 0.70 and len(prev["source"]) <= len(it["source"]))
                ):
                    if ov >= 0.25 or (is_direct_prev and -6.0 <= gap_y <= 8.0 and inter_x >= 0.0) or (same_band_y and gap_x <= 26.0):
                        it["bbox"] = _union_bbox(pb, cb)
                        it["merged_block_ids"] = list(prev.get("merged_block_ids") or [prev["block_id"]]) + list(
                            it.get("merged_block_ids") or [it["block_id"]]
                        )
                        if pid_global:
                            ub = it["bbox"]
                            it["image_url"] = (
                                f"/api/papers/{pid_global}/page-crop?page={it['page']}"
                                f"&x0={ub[0]}&y0={ub[1]}&x1={ub[2]}&y1={ub[3]}&dpi=240"
                            )
                        formula_cleaned[back_idx] = it
                        absorbed = True
                        break

                # 4) 吞并完全重叠在同一行正文里的极短数学上/下标碎块（或重复公式短文本）
                if prev["type"] == "text" and it["type"] == "text" and ov >= 0.55:
                    if not it["needs_translation"] and len(it["source"]) <= 60 and len(prev["source"]) >= len(it["source"]) * 1.5:
                        prev["merged_block_ids"].extend(it.get("merged_block_ids") or [it["block_id"]])
                        absorbed = True
                        break
                    if not prev["needs_translation"] and len(prev["source"]) <= 60 and len(it["source"]) >= len(prev["source"]) * 1.5:
                        it["merged_block_ids"] = list(prev.get("merged_block_ids") or [prev["block_id"]]) + list(
                            it.get("merged_block_ids") or [it["block_id"]]
                        )
                        formula_cleaned[back_idx] = it
                        absorbed = True
                        break
        if not absorbed:
            formula_cleaned.append(it)

    # 5b. 智能合并同栏相邻逻辑单元（首页作者卡、拆行参考文献、连续脚注、紧贴示例/列表、断句续段）
    merged_items: list[dict] = []
    for it in formula_cleaned:
        if merged_items and _should_merge_adjacent(merged_items[-1], it):
            prev = merged_items[-1]
            prev["bbox"] = _union_bbox(prev["bbox"], it["bbox"])
            use_newline = bool(
                prev["type"] == "meta"
                or _FOOTNOTE_START_RE.match(it["source"])
                or _PROMPT_LINE_RE.match(it["source"])
                or _BULLET_LINE_RE.match(it["source"])
                or _TOC_DOTS_RE.search(it["source"])
            )
            joiner = "\n" if use_newline else " "
            prev["source"] = f"{prev['source']}{joiner}{it['source']}".strip()
            p_tr = (prev.get("translation") or "").strip()
            c_tr = (it.get("translation") or "").strip()
            p_need = bool(prev.get("needs_translation"))
            c_need = bool(it.get("needs_translation"))
            if prev["type"] in ("meta", "reference"):
                # 若用户手动翻译过其中子块，完整拼接保留中文译文
                if p_tr and c_tr:
                    prev["translation"] = f"{p_tr}{joiner}{c_tr}".strip()
                elif p_tr or c_tr:
                    prev["translation"] = p_tr or c_tr
                else:
                    prev["translation"] = ""
                prev["needs_translation"] = False
            else:
                if p_tr and c_tr:
                    prev["translation"] = f"{p_tr}{joiner}{c_tr}".strip()
                elif p_tr and not c_need:
                    prev["translation"] = f"{p_tr}{joiner}{it['source']}".strip()
                elif c_tr and not p_need:
                    prev["translation"] = f"{prev['source']}{joiner}{c_tr}".strip()
                elif p_tr or c_tr:
                    # 半截已译（另一子块仍待译）：先展示已有部分，但保持 needs_translation=True 以便自动/手动补齐
                    prev["translation"] = f"{p_tr or prev['source']}{joiner}{c_tr or it['source']}".strip()
                else:
                    prev["translation"] = ""
                has_untr_sub = (p_need and not p_tr) or (c_need and not c_tr)
                prev["needs_translation"] = has_untr_sub
                if not has_untr_sub and prev["translation"] and re.search(r"[\u4e00-\u9fff]", prev["translation"]):
                    prev["needs_translation"] = False
                elif has_untr_sub and not (p_tr or c_tr):
                    prev["translation"] = ""
            prev["merged_block_ids"].extend(it.get("merged_block_ids") or [it["block_id"]])
        else:
            merged_items.append(it)

    # 5c. 强制「表 ↔ 表注」与「图 ↔ 图注」一体化绑定（放在断行续段合并之后，确保如 ReAct p.14 Table 5 这类 2 块表注先拼完整再整体绑定）
    bound_items: list[dict] = []
    i = 0
    while i < len(merged_items):
        pg = merged_items[i]["page"]
        j = i
        while j < len(merged_items) and merged_items[j]["page"] == pg:
            j += 1
        chunk = list(merged_items[i:j])
        removed_idxs: set[int] = set()

        for c_idx, cap in enumerate(chunk):
            if cap["type"] != "caption" or len(cap.get("bbox") or []) != 4:
                continue
            c_src = cap["source"]
            want_type = "table" if _is_real_table_caption(c_src) else ("figure" if _is_real_figure_caption(c_src) else "")
            if not want_type:
                continue
            cb = cap["bbox"]
            best_v_idx: int | None = None
            best_dist = 1e9
            for v_idx, vis in enumerate(chunk):
                if v_idx == c_idx or vis["type"] != want_type or len(vis.get("bbox") or []) != 4:
                    continue
                if vis.get("caption_block_id") is not None:
                    continue
                if want_type == "figure" and _is_real_figure_caption(vis.get("source") or ""):
                    m1 = re.match(r"^(?:Figure|Fig\.?)\s*(\d+(?:\.\d+)?)", c_src, re.I)
                    m2 = re.match(r"^(?:Figure|Fig\.?)\s*(\d+(?:\.\d+)?)", vis.get("source") or "", re.I)
                    if m1 and m2 and m1.group(1) != m2.group(1):
                        continue
                vb = vis["bbox"]
                ix = min(vb[2], cb[2]) - max(vb[0], cb[0])
                if ix < min(28.0, (cb[2] - cb[0]) * 0.35, (vb[2] - vb[0]) * 0.35):
                    continue
                if cb[3] <= vb[1] + 8.0:
                    dist = max(0.0, vb[1] - cb[3])
                elif cb[1] >= vb[3] - 8.0:
                    dist = max(0.0, cb[1] - vb[3])
                else:
                    dist = 0.0
                if dist <= 85.0 and dist < best_dist:
                    best_dist = dist
                    best_v_idx = v_idx

            if best_v_idx is not None:
                vis = chunk[best_v_idx]
                vis["caption_bbox"] = list(cb)
                vis["caption_block_id"] = cap["block_id"]
                vis["is_prompt_box"] = False
                vis["source"] = c_src
                cap_tr = (cap.get("translation") or "").strip()
                vis_tr = (vis.get("translation") or "").strip()
                if cap_tr and vis_tr and cap_tr != vis_tr:
                    vis["translation"] = f"{cap_tr}\n\n{vis_tr}"
                elif cap_tr:
                    vis["translation"] = cap_tr
                vis["needs_translation"] = (
                    False
                    if (vis.get("translation") and re.search(r"[\u4e00-\u9fff]", vis["translation"]))
                    else _needs_translation(c_src, "caption")
                )
                for mid in cap.get("merged_block_ids") or [cap["block_id"]]:
                    if mid not in vis["merged_block_ids"]:
                        vis["merged_block_ids"].append(mid)
                removed_idxs.add(c_idx)

        for k, it in enumerate(chunk):
            if k not in removed_idxs:
                bound_items.append(it)
        i = j

    for it in bound_items:
        it.pop("_orig_seq", None)
    return bound_items


def _has_valid_cjk(text: str | None) -> bool:
    return bool(text and re.search(r"[\u4e00-\u9fff]", text))


def _collect_pending_blocks_for_page(
    all_page_blocks: list[Block],
    pre_items: list[dict],
    pre_trans: dict[int, str],
    *,
    req_block_ids: list[int] | None = None,
    force: bool = False,
    retranslate: bool = False,
) -> tuple[list[Block], bool]:
    """统一计算本页或指定块实际待翻译的原始 Block 列表，并返回是否启用 force 强制翻译模式。"""
    block_by_id = {b.id: b for b in all_page_blocks if not _is_garbled_block(b)}
    req_id_set = set(req_block_ids) if req_block_ids else None
    effective_force = bool(force or req_id_set is not None)
    target_ids: set[int] = set()

    def _item_target_block_ids(it: dict, *, allow_table_body: bool) -> list[int]:
        mids = [m for m in (it.get("merged_block_ids") or [it["block_id"]]) if m in block_by_id]
        if not mids:
            return []
        src_str = (it.get("source") or "").strip()
        if it["type"] == "figure":
            cap_mids = [m for m in mids if block_by_id[m].type != "figure"]
            if cap_mids:
                return cap_mids
            # 若图注文本直接保存在 figure 块本体（如 Attention p.13–15 Figure 3–5、BERT p.16 Figure 5），则直接翻译该 figure 块
            if not re.fullmatch(r"Figure\s*\(Page\s*\d+\)", src_str, re.I) and _needs_translation(src_str, "caption"):
                return [m for m in mids if m == it["block_id"]] or mids[:1]
            return []
        if it["type"] == "table":
            if it.get("is_prompt_box"):
                return mids
            cap_mids = [m for m in mids if block_by_id[m].type != "table"]
            if cap_mids:
                if allow_table_body and not retranslate and all(_has_valid_cjk(pre_trans.get(m)) for m in cap_mids):
                    return [m for m in mids if block_by_id[m].type == "table"] or cap_mids
                return cap_mids
            if allow_table_body:
                return mids
            return []
        return mids

    if req_id_set is not None:
        matched_any = False
        for it in pre_items:
            mids = list(it.get("merged_block_ids") or [it["block_id"]])
            if it["block_id"] in req_id_set or any(m in req_id_set for m in mids):
                matched_any = True
                target_ids.update(_item_target_block_ids(it, allow_table_body=True))
        if not matched_any:
            target_ids.update(m for m in req_id_set if m in block_by_id)
    else:
        for it in pre_items:
            if not effective_force:
                if not it.get("needs_translation"):
                    continue
                target_ids.update(_item_target_block_ids(it, allow_table_body=False))
            else:
                target_ids.update(_item_target_block_ids(it, allow_table_body=True))

    pending: list[Block] = []
    for b in all_page_blocks:
        if b.id not in target_ids or _is_garbled_block(b):
            continue
        if not retranslate and _has_valid_cjk(pre_trans.get(b.id)):
            continue
        if not _block_trans_source(b, force=effective_force):
            continue
        pending.append(b)
    return pending, effective_force


@router.post("/papers/{paper_id}/translate-page")
async def translate_page_now(
    paper_id: int,
    req: TranslatePageReq,
    user: User = Depends(get_current_user),
) -> dict:
    """按需极速翻译单页或指定段落（异步非阻塞；支持 force/retranslate 强制覆盖参考文献/表格/公式/元信息与重译）。"""
    uid = user.id

    def _prepare() -> tuple[list[Block], bool, dict[int, str], dict[int, str], dict, Path | None]:
        with SessionLocal() as s:
            p = s.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == uid).first()
            if not p:
                raise HTTPException(status_code=404, detail="文献不存在")
            all_page_blocks_pre = (
                s.query(Block)
                .filter(Block.paper_id == paper_id, Block.page == req.page)
                .order_by(Block.order.asc())
                .all()
            )
            pre_trans = {
                t.block_id: t.text
                for t in s.query(Translation)
                .filter(
                    Translation.paper_id == paper_id,
                    Translation.lang == req.target_lang,
                    Translation.block_id.in_([b.id for b in all_page_blocks_pre] or [-1]),
                )
                .all()
            }
            secs_all = s.query(Section).filter(Section.paper_id == paper_id).all()
            sec_map = {sec.id: sec.title for sec in secs_all}
            sec_kind_map = {sec.id: sec.kind for sec in secs_all}
            reg_exp = (p.stats or {}).get("region_explanations") if isinstance(p.stats, dict) else {}
            pdf_p = Path(p.file_path) if p.file_path else None
            pre_items = _serialize_blocks(
                all_page_blocks_pre,
                pre_trans,
                sec_map,
                paper_id=paper_id,
                pdf_path=pdf_p,
                region_explanations=reg_exp if isinstance(reg_exp, dict) else {},
                sec_kind_map=sec_kind_map,
            )
            pending, eff_force = _collect_pending_blocks_for_page(
                all_page_blocks_pre,
                pre_items,
                pre_trans,
                req_block_ids=req.block_ids,
                force=req.force,
                retranslate=req.retranslate,
            )
            # 脱离 Session 前确保必要字段已加载
            for b in pending:
                _ = (b.id, b.type, b.content, b.latex, b.page)
            s.expunge_all()
            return pending, eff_force, sec_map, sec_kind_map, (reg_exp if isinstance(reg_exp, dict) else {}), pdf_p

    pending, eff_force, sec_map, sec_kind_map, reg_exp, pdf_p = await run_in_threadpool(_prepare)

    trans_map: dict[int, str] = {}
    failed_ids: list[int] = []
    if pending:
        trans_map, failed_ids = await run_in_threadpool(
            lambda: _translate_block_batch(pending, parallel=True, force=eff_force)
        )

    def _commit_and_serialize() -> tuple[int, list[dict]]:
        translated_now = 0
        with _DB_WRITE_LOCK:
            with SessionLocal() as s:
                if pending and trans_map:
                    latest_rows = (
                        s.query(Translation)
                        .filter(
                            Translation.paper_id == paper_id,
                            Translation.lang == req.target_lang,
                            Translation.block_id.in_([b.id for b in pending]),
                        )
                        .all()
                    )
                    latest_by_bid = {t.block_id: t for t in latest_rows}
                    for b in pending:
                        txt = (trans_map.get(b.id) or "").strip()
                        if not txt:
                            continue
                        if b.id in latest_by_bid:
                            latest_by_bid[b.id].text = txt
                        else:
                            s.add(
                                Translation(
                                    paper_id=paper_id,
                                    block_id=b.id,
                                    lang=req.target_lang,
                                    text=txt,
                                )
                            )
                        translated_now += 1
                    s.commit()

                all_page_blocks = (
                    s.query(Block)
                    .filter(Block.paper_id == paper_id, Block.page == req.page)
                    .order_by(Block.order.asc())
                    .all()
                )
                all_trans = (
                    s.query(Translation)
                    .filter(
                        Translation.paper_id == paper_id,
                        Translation.lang == req.target_lang,
                        Translation.block_id.in_([b.id for b in all_page_blocks] or [-1]),
                    )
                    .all()
                )
                full_tmap = {t.block_id: t.text for t in all_trans}
                items = _serialize_blocks(
                    all_page_blocks,
                    full_tmap,
                    sec_map,
                    paper_id=paper_id,
                    pdf_path=pdf_p,
                    region_explanations=reg_exp,
                    sec_kind_map=sec_kind_map,
                )
                return translated_now, items

    translated_now, items = await run_in_threadpool(_commit_and_serialize)
    return {
        "paper_id": paper_id,
        "page": req.page,
        "attempted": len(pending),
        "translated_now": translated_now,
        "failed_count": len(failed_ids),
        "items": items,
    }


@router.post("/papers/{paper_id}/translate")
def start_full_translation(
    paper_id: int,
    req: FullTranslateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """触发指定页码范围或整篇后台逐批翻译（含附录与 Prompt 框；长文档明确提示批次页码区间）。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    def _job(task_id: int) -> dict:
        with SessionLocal() as s:
            eff_page_to = req.page_to
            is_long_batch = False
            if not eff_page_to and p.page_count > 60:
                eff_page_to = min(p.page_count, req.page_from + 29)
                is_long_batch = True
            bq = s.query(Block).filter(Block.paper_id == paper_id, Block.page >= req.page_from)
            if eff_page_to:
                bq = bq.filter(Block.page <= eff_page_to)
            raw_blocks = bq.order_by(Block.page.asc(), Block.order.asc()).all()

            existing_rows = (
                s.query(Translation)
                .filter(Translation.paper_id == paper_id, Translation.lang == req.target_lang)
                .all()
            )
            existing_by_bid = {t.block_id: t.text for t in existing_rows}
            secs_all = s.query(Section).filter(Section.paper_id == paper_id).all()
            sec_map = {sec.id: sec.title for sec in secs_all}
            sec_kind_map = {sec.id: sec.kind for sec in secs_all}
            pre_items = _serialize_blocks(
                raw_blocks,
                existing_by_bid,
                sec_map,
                paper_id=paper_id,
                pdf_path=Path(p.file_path) if p.file_path else None,
                sec_kind_map=sec_kind_map,
            )
            pending, eff_force = _collect_pending_blocks_for_page(
                raw_blocks,
                pre_items,
                existing_by_bid,
                force=req.include_all,
                retranslate=False,
            )
            total = len(pending)
            if total == 0:
                runner.update_task(task_id, progress=100.0, message="所选范围已全部完成翻译")
                return {"translated": 0, "total": len(raw_blocks), "cancelled": False}

            done = 0
            translated_ok = 0
            cancelled = False
            for i in range(0, total, 6):
                with _CANCEL_LOCK:
                    if task_id in _CANCELLED_TASKS:
                        _CANCELLED_TASKS.discard(task_id)
                        cancelled = True
                if cancelled:
                    runner.update_task(
                        task_id,
                        progress=round((done / total) * 100.0, 1),
                        message=f"已停止翻译（已完成 {translated_ok}/{total} 段）",
                    )
                    break

                batch = pending[i : i + 6]
                cur_page = batch[0].page
                runner.update_task(
                    task_id,
                    progress=round(5.0 + (done / total) * 90.0, 1),
                    message=f"正在翻译第 {cur_page} 页（已完成 {done}/{total} 段）",
                )
                trans_map, _failed = _translate_block_batch(batch, parallel=True, force=eff_force)
                with _DB_WRITE_LOCK:
                    latest_by_bid = {
                        t.block_id: t
                        for t in s.query(Translation).filter(
                            Translation.paper_id == paper_id,
                            Translation.lang == req.target_lang,
                            Translation.block_id.in_([b.id for b in batch]),
                        )
                    }
                    for b in batch:
                        txt = (trans_map.get(b.id) or "").strip()
                        if not txt:
                            continue
                        if b.id in latest_by_bid:
                            latest_by_bid[b.id].text = txt
                        else:
                            s.add(
                                Translation(
                                    paper_id=paper_id,
                                    block_id=b.id,
                                    lang=req.target_lang,
                                    text=txt,
                                )
                            )
                        translated_ok += 1
                    s.commit()
                done += len(batch)
                runner.update_task(
                    task_id,
                    progress=round(5.0 + (done / total) * 95.0, 1),
                    message=f"第 {batch[-1].page} 页已更新（已完成 {translated_ok}/{total} 段）",
                )
            if not cancelled:
                done_msg = (
                    f"第 {req.page_from}~{eff_page_to} 页翻译完成（新增 {translated_ok} 段，长书按 30 页分批，可翻至后续页继续）"
                    if is_long_batch
                    else f"翻译完成（新增 {translated_ok} 段）"
                )
                runner.update_task(task_id, progress=100.0, message=done_msg)
            return {"translated": translated_ok, "total": len(raw_blocks), "cancelled": cancelled}

    tid = runner.submit("translate_paper", user.id, _job, payload={"paper_id": paper_id})
    return {"paper_id": paper_id, "task_id": tid}


@router.post("/papers/{paper_id}/quick-summary")
async def generate_quick_summary(
    paper_id: int,
    user: User = Depends(get_current_user),
) -> dict:
    """生成论文「AI 一分钟速读卡」（研究问题 / 核心方法 / 关键结论 / 局限性），异步非阻塞。"""
    uid = user.id

    def _run() -> dict:
        with SessionLocal() as s:
            p = s.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == uid).first()
            if not p:
                raise HTTPException(status_code=404, detail="文献不存在")
            stats = dict(p.stats or {})
            if isinstance(stats.get("quick_summary"), dict) and stats["quick_summary"].get("one_liner"):
                return {"paper_id": paper_id, **stats["quick_summary"]}
            head_blocks = (
                s.query(Block)
                .filter(Block.paper_id == paper_id, Block.page <= 4)
                .order_by(Block.page.asc(), Block.order.asc())
                .limit(24)
                .all()
            )
            title_txt = p.title or p.filename
            abs_txt = (p.abstract or "")[:1000]
            excerpts = "\n".join(
                _clean_display_text(b.content)[:400]
                for b in head_blocks
                if not _is_garbled_block(b) and _clean_display_text(b.content)
            )[:3600]

        prompt = (
            "你是面向科研新生的论文速读导师。请根据下面论文标题、摘要与前几页节选，用通俗清晰的简体中文提炼一份「一分钟速读卡」，禁止编造原文未提及的实验指标。\n"
            f"论文标题：{title_txt}\n"
            f"论文摘要：{abs_txt}\n"
            f"正文节选：\n{excerpts}\n\n"
            "严格返回 JSON：\n"
            "{\n"
            '  "one_liner": "一句话通俗总结这篇论文干了什么（<=45字）",\n'
            '  "problem": "要解决什么痛点/研究问题（1~2句）",\n'
            '  "method": "核心方法与关键创新（2~3句，通俗易懂）",\n'
            '  "findings": "主要实验结论或效果亮点（1~2句，忠于原文）",\n'
            '  "limitations": "局限性或值得继续延伸的方向（1~2句）"\n'
            "}"
        )
        with llm.caller_scope("QuickReader"):
            res = llm.chat_json(
                prompt,
                model=settings.llm_model_fast,
                temperature=0.2,
                enable_thinking=False,
            )
        summary_obj = {
            "one_liner": str(res.get("one_liner") or "").strip(),
            "problem": str(res.get("problem") or "").strip(),
            "method": str(res.get("method") or "").strip(),
            "findings": str(res.get("findings") or "").strip(),
            "limitations": str(res.get("limitations") or "").strip(),
        }
        with _DB_WRITE_LOCK:
            with SessionLocal() as s:
                p2 = s.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == uid).first()
                if p2:
                    st2 = dict(p2.stats or {})
                    st2["quick_summary"] = summary_obj
                    p2.stats = st2
                    s.commit()
        return {"paper_id": paper_id, **summary_obj}

    return await run_in_threadpool(_run)


@router.post("/papers/{paper_id}/translate/cancel")
def cancel_translation_task(
    paper_id: int,
    task_id: int = Query(ge=1),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """停止正在进行的后台翻译任务（已翻译落库的页面会完整保留）。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    with _CANCEL_LOCK:
        _CANCELLED_TASKS.add(task_id)
    return {"ok": True, "task_id": task_id}


@router.get("/papers/{paper_id}/translation")
def get_translation(
    paper_id: int,
    page_from: int = Query(default=1, ge=1),
    page_to: int | None = Query(default=None, ge=1),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """返回过滤乱码后的原文块与中文译文逐块对齐数据（支持按单页/页码区间高效拉取）。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    bq = db.query(Block).filter(Block.paper_id == paper_id, Block.page >= page_from)
    if page_to:
        bq = bq.filter(Block.page <= page_to)
    elif p.page_count > 60:
        bq = bq.filter(Block.page <= page_from + 24)
    blocks = bq.order_by(Block.page.asc(), Block.order.asc()).all()

    trans_rows = db.query(Translation).filter(Translation.paper_id == paper_id).all()
    trans_map = {t.block_id: t.text for t in trans_rows}

    secs = db.query(Section).filter(Section.paper_id == paper_id).all()
    sec_map = {s.id: s.title for s in secs}
    sec_kind_map = {s.id: s.kind for s in secs}
    reg_exp = (p.stats or {}).get("region_explanations") if isinstance(p.stats, dict) else {}

    items = _serialize_blocks(
        blocks,
        trans_map,
        sec_map,
        paper_id=paper_id,
        pdf_path=Path(p.file_path) if p.file_path else None,
        region_explanations=reg_exp if isinstance(reg_exp, dict) else {},
        sec_kind_map=sec_kind_map,
    )
    translated_count = sum(1 for it in items if it["translation"])
    return {
        "paper_id": paper_id,
        "total_blocks": len(items),
        "translated_blocks": translated_count,
        "items": items,
    }


@router.get("/papers/{paper_id}/search")
def search_in_paper(
    paper_id: int,
    q: str = Query(min_length=1, max_length=120),
    limit: int = Query(default=30, ge=1, le=80),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """跨全书所有页（含 500+ 页长教材）即时检索原文与译文，返回页码、坐标与高亮上下文。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    needle = q.strip().lower()
    secs = {s.id: s.title for s in db.query(Section).filter(Section.paper_id == paper_id).all()}
    trans_map = {t.block_id: t.text for t in db.query(Translation).filter(Translation.paper_id == paper_id).all()}
    blocks = (
        db.query(Block)
        .filter(Block.paper_id == paper_id)
        .order_by(Block.page.asc(), Block.order.asc())
        .all()
    )
    hits: list[dict] = []
    for b in blocks:
        if _is_garbled_block(b):
            continue
        src = _clean_display_text(b.latex or b.content)
        tr = _clean_display_text(trans_map.get(b.id, ""))
        idx_src = src.lower().find(needle)
        idx_tr = tr.lower().find(needle)
        if idx_src == -1 and idx_tr == -1:
            continue
        matched_in = "zh" if idx_tr != -1 else "en"
        text_pool = tr if idx_tr != -1 else src
        pos = idx_tr if idx_tr != -1 else idx_src
        start = max(0, pos - 48)
        end = min(len(text_pool), pos + len(needle) + 92)
        snippet = ("…" if start > 0 else "") + text_pool[start:end] + ("…" if end < len(text_pool) else "")
        hits.append(
            {
                "block_id": b.id,
                "page": b.page,
                "bbox": b.bbox or [],
                "section": _clean_display_text(secs.get(b.section_id, "")) if b.section_id else "",
                "matched_in": matched_in,
                "snippet": snippet,
            }
        )
        if len(hits) >= limit:
            break
    return {"paper_id": paper_id, "query": q.strip(), "total": len(hits), "hits": hits}


@router.get("/papers/{paper_id}/page-crop")
def get_page_crop(
    paper_id: int,
    page: int = Query(ge=1),
    x0: float = Query(...),
    y0: float = Query(...),
    x1: float = Query(...),
    y1: float = Query(...),
    dpi: int = Query(default=240, ge=120, le=300),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """按 240~300 DPI 高清矢量重渲染 PDF 任意区域（图表/公式/复杂版式/用户框选区），彻底解决看不清小字痛点。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    png = _render_pdf_crop_png(Path(p.file_path), page, [x0, y0, x1, y1], dpi=dpi)
    return Response(
        content=png,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.post("/papers/{paper_id}/explain-region")
async def explain_pdf_region(
    paper_id: int,
    req: ExplainRegionReq,
    user: User = Depends(get_current_user),
) -> dict:
    """多模态 VLM 读图翻译与精讲：对 PDF 任意图表、复杂框图、表格或手动画框区域做 260 DPI 裁剪并逐项中文译解（异步非阻塞）。"""
    uid = user.id

    def _run() -> dict:
        with SessionLocal() as s:
            p = s.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == uid).first()
            if not p:
                raise HTTPException(status_code=404, detail="文献不存在")
            stats = dict(p.stats or {})
            cached_map = dict(stats.get("region_explanations") or {}) if isinstance(stats.get("region_explanations"), dict) else {}
            cache_key = str(req.block_id) if req.block_id and not req.question.strip() else ""
            if cache_key and not req.force and cached_map.get(cache_key):
                return {"paper_id": paper_id, "block_id": req.block_id, "explanation": cached_map[cache_key], "cached": True}
            file_path = Path(p.file_path)
            paper_title = p.title or p.filename

        png = _render_pdf_crop_png(file_path, req.page, req.bbox, dpi=260, pad=6.0)
        user_q = req.question.strip()
        prompt = (
            f"你是一位精通顶会学术论文图表与复杂版式解读的双语科研导师。当前截图取自论文《{paper_title}》第 {req.page} 页。\n"
            + (f"用户特别追问：{user_q}\n\n" if user_q else "")
            + "请严格基于截图里真实可见的文字、框图、箭头、表格或公式，用极度清晰的简体中文 Markdown 输出（绝不编造图中没有的内容）：\n"
            "### 1. 一句话看懂\n用 1~2 句大白话说清这个区域（图/表/公式/流程框）核心在展示或对比什么。\n\n"
            "### 2. 图内文字与内容逐块中文翻译\n"
            "- 如果是流程图/对比示例图（例如多个子框、Thought/Act/Obs 轨迹、模块连线），请按子框或从左到右、从上到下的顺序，把图中看不清的小字逐条翻译成中文并保留关键英文标签；\n"
            "- 如果是数据表格，请还原为清晰的中文表头 Markdown 表格并标出最优指标；\n"
            "- 如果是数学公式，请还原标准 `$...$` / `$$...$$` LaTeX 并解释每个符号含义。\n\n"
            "### 3. 核心看图要点\n给出 2~3 条最值得注意的结论或设计动机。"
        )
        with llm.caller_scope("RegionVLM"):
            try:
                explanation = llm.vision(png, prompt, model=settings.vlm_model, max_tokens=2200)
            except Exception as exc:  # noqa: BLE001
                log.warning("VLM 区域读图失败，降级 OCR 模型重试: %s", exc)
                explanation = llm.vision(png, prompt, model=settings.ocr_model, max_tokens=2200)

        explanation = (explanation or "").strip()
        if cache_key and explanation:
            with _DB_WRITE_LOCK:
                with SessionLocal() as s:
                    p2 = s.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == uid).first()
                    if p2:
                        st2 = dict(p2.stats or {})
                        cm2 = dict(st2.get("region_explanations") or {}) if isinstance(st2.get("region_explanations"), dict) else {}
                        cm2[cache_key] = explanation
                        st2["region_explanations"] = cm2
                        p2.stats = st2
                        s.commit()

        return {
            "paper_id": paper_id,
            "block_id": req.block_id,
            "explanation": explanation,
            "cached": False,
        }

    return await run_in_threadpool(_run)


@router.get("/papers/{paper_id}/translation/export")
def export_translation(
    paper_id: int,
    fmt: str = Query(default="md", pattern="^(md|html)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """导出整篇（含 500+ 页长书完整无截断）双语/中文译文为 Markdown 或安全转义的 HTML。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    full_page_to = max(1, int(p.page_count or 1000))
    data = get_translation(paper_id=paper_id, page_from=1, page_to=full_page_to, user=user, db=db)
    title = p.title or p.filename or f"Paper {paper_id}"

    if fmt == "md":
        lines = [f"# {title}\n"]
        cur_sec = ""
        for it in data["items"]:
            if it["section"] and it["section"] != cur_sec:
                cur_sec = it["section"]
                lines.append(f"\n## {cur_sec}\n")
            lines.append(it["translation"] or it["source"])
            lines.append("")
        return PlainTextResponse("\n".join(lines), media_type="text/markdown; charset=utf-8")

    rows_html = "\n".join(
        f"<div class='pair'><div class='src'><span class='badge'>p.{it['page']} · EN</span>{_html.escape(it['source'])}</div>"
        f"<div class='tgt'><span class='badge zh'>p.{it['page']} · 中文译文</span>{_html.escape(it['translation']) if it['translation'] else '<em>（尚未翻译）</em>'}</div></div>"
        for it in data["items"]
    )
    safe_title = _html.escape(title)
    html = (
        f"<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><title>{safe_title} - 双语对照译文</title>"
        "<link rel='stylesheet' href='https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css'>"
        "<script defer src='https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js'></script>"
        "<script defer src='https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js' "
        "onload='renderMathInElement(document.body,{delimiters:[{left:\"$$\",right:\"$$\",display:true},{left:\"$\",right:\"$\",display:false}]});'></script>"
        "<style>"
        "body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;max-width:1280px;margin:auto;padding:32px;background:#f8fafc;color:#0f172a;line-height:1.75}"
        "h1{font-size:24px;border-bottom:2px solid #1e3a8a;padding-bottom:12px;color:#1e3a8a}"
        ".pair{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:14px 16px;margin-bottom:10px;background:#fff;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,0.05)}"
        ".src{color:#334155;font-size:14px;white-space:pre-wrap}.tgt{color:#0f172a;font-size:14.5px;background:#f0fdf4;padding:10px 12px;border-radius:6px;white-space:pre-wrap}"
        ".badge{display:block;font-size:11px;color:#64748b;margin-bottom:4px;font-weight:600}.badge.zh{color:#15803d}"
        "</style></head><body>"
        f"<h1>{safe_title}（ScholarAgent 中英双语学术对照导出）</h1>{rows_html}</body></html>"
    )
    return PlainTextResponse(html, media_type="text/html; charset=utf-8")
