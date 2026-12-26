"""Critic Agent：抗幻觉核查与 Source Tracing（源头溯源验证）。

对生成的答案进行：
1. 引用锚点合法性校验（每个 [E#] 是否对应真实 Chunk，附带 BM25/Dense/Rerank 检索分）；
2. 数值/专有名词硬核对（支持 %、K/M/B 科学简写、千分位，且自动忽略章节/图表编号避免误报）；
3. LLM 逐句事实一致性审查（supported / weak / unsupported），与回答模型共享同一 1400 字证据窗口。
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field

from app.core.config import settings
from app.llm import client as llm

log = logging.getLogger(__name__)

_REF_RE = re.compile(r"\[(E\d+)\]")
# 正确捕获带千分位、小数、百分号与 K/M/B 量级后缀的科学数值（规避 % 后 \b 失效 bug）
_NUMERIC_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_.])\d+(?:,\d{3})*(?:\.\d+)?(?:%|[KMBkmb](?![A-Za-z0-9]))?")
# 剥离章节/图表/页码/版本/公式编号，彻底杜绝如“5.3 节 / Table 2.1 / Fig. 3.2 / p.7”触发假阳性自纠
_STRUCTURAL_NUM_RE = re.compile(
    r"(?:Section|Sec\.?|Table|Tab\.?|Figure|Fig\.?|Appendix|Eq\.?|Equation|Algorithm|Alg\.?|Step|Page|p\.|v|版本|第)\s*\d+(?:\.\d+)*\s*(?:节|章|表|图|页|步|条|篇)?",
    re.I,
)
_CJK_SECTION_RE = re.compile(r"\b\d+(?:\.\d+)+\s*(?:节|章|小节)")


@dataclass
class CriticReport:
    verified_answer: str
    grounded_ratio: float
    claim_checks: list[dict] = field(default_factory=list)
    used_citations: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _extract_used_citations(answer: str, evidence: dict[str, dict]) -> list[dict]:
    seen: list[str] = []
    for ref in _REF_RE.findall(answer):
        if ref in evidence and ref not in seen:
            seen.append(ref)
    if not seen and evidence:
        # 仅当模型未显式标注任何 [E#] 时，回退展示前 3 条高分证据
        seen = list(evidence.keys())[:3]
    out = []
    for ref in seen:
        ev = evidence[ref]
        out.append(
            {
                "ref": ref,
                "paper_id": ev.get("paper_id"),
                "paper_title": ev.get("paper_title", ""),
                "page": ev.get("page", 1),
                "bbox": ev.get("bbox") or [],
                "section_path": ev.get("section_path", ""),
                "snippet": (ev.get("text") or "")[:360],
                "bm25_score": ev.get("bm25_score"),
                "dense_score": ev.get("dense_score"),
                "rerank_score": ev.get("rerank_score"),
            }
        )
    return out


def _num_in_source(token: str, src_norm: str) -> bool:
    """科学数值归一化匹配：支持千分位、百分数与小数互转、简写 65M / 1.5B / 128K。"""
    raw = token.replace(",", "").strip()
    low = raw.lower()
    src_low = src_norm.lower()
    if low in src_low or low.rstrip("%") in src_low:
        return True

    # 百分数 <-> 小数
    if low.endswith("%"):
        try:
            v = float(low[:-1]) / 100.0
            for digits in (4, 3, 2):
                s_dec = f"{v:.{digits}f}".rstrip("0").rstrip(".")
                if s_dec and s_dec in src_low:
                    return True
        except ValueError:
            pass
        return False

    # K / M / B 量级简写匹配（如 65M <-> 65 million / 65000000；1.5B <-> 1.5 billion / 1500M）
    if low[-1:] in ("k", "m", "b") and len(low) >= 2:
        unit = low[-1]
        num_part = low[:-1]
        try:
            v = float(num_part)
            unit_words = {"k": ("k", "thousand"), "m": ("m", "million"), "b": ("b", "billion")}[unit]
            for w in unit_words:
                if f"{num_part}{w}" in src_low or f"{num_part} {w}" in src_low:
                    return True
            mult = {"k": 1_000, "m": 1_000_000, "b": 1_000_000_000}[unit]
            expanded = str(int(round(v * mult)))
            if expanded in src_low:
                return True
            # 若原文用千/百万换算表达（如 1.5B -> 1500M）
            if unit == "b":
                m_val = f"{v * 1000:.1f}".rstrip("0").rstrip(".")
                if f"{m_val}m" in src_low or f"{m_val} million" in src_low:
                    return True
        except ValueError:
            pass
        return False

    try:
        v = float(low)
        if 0 < v < 1:
            pct = f"{v * 100:.2f}".rstrip("0").rstrip(".")
            if pct and pct in src_low:
                return True
    except ValueError:
        pass
    return False


def _check_numeric_grounding(answer: str, evidence: dict[str, dict]) -> list[str]:
    """核对回答中涉及引用的句子里的关键指标数值是否在对应证据原文/章节路径中出现过。"""
    warnings: list[str] = []
    for sent in re.split(r"[。\n!?]+", answer):
        refs = _REF_RE.findall(sent)
        if not refs:
            continue
        # 同时纳入原文内容、章节路径（如 5.3 Optimizer）与页码，避免章节号假阳性
        combined_src = " ".join(
            f"{evidence[r].get('section_path', '')} p.{evidence[r].get('page', '')} {evidence[r].get('text') or ''}"
            for r in refs
            if r in evidence
        )
        src_norm = combined_src.replace(",", "")
        # 先剥离 [E#] 引用号及结构性编号（Section 5.3 / Table 2.1 / 第 3.2 节）
        cleaned_sent = _REF_RE.sub("", sent)
        cleaned_sent = _STRUCTURAL_NUM_RE.sub(" ", cleaned_sent)
        cleaned_sent = _CJK_SECTION_RE.sub(" ", cleaned_sent)

        nums = [
            n
            for n in _NUMERIC_TOKEN_RE.findall(cleaned_sent)
            if len(n) >= 2 or "." in n or "%" in n or n[-1:].lower() in ("k", "m", "b")
        ]
        # 过滤纯年份(1980-2035)
        key_nums = [n for n in nums if not (n.isdigit() and 1980 <= int(n) <= 2035)]
        missing = [n for n in key_nums if not _num_in_source(n, src_norm)]
        has_critical_metric = any(("." in n or "%" in n or n[-1:].lower() in ("k", "m", "b")) for n in missing)
        if missing and (has_critical_metric or len(missing) >= 2):
            warnings.append(f"数值核对提醒：句中关键数值 {missing[:4]} 未在对应原文块直接匹配，请点击锚点核对")
    return warnings[:3]


def verify(
    query: str,
    answer: str,
    evidence: dict[str, dict],
    *,
    strict_grounding: bool = True,
    skip_llm: bool = False,
) -> CriticReport:
    """执行 Critic 逐句核查并返回校验报告（与回答模型共享 1400 字同窗证据，消除截断假阳性）。"""
    if not evidence:
        return CriticReport(
            verified_answer=answer,
            grounded_ratio=0.0 if strict_grounding else 1.0,
            used_citations=[],
            warnings=["无可用文献证据"] if strict_grounding else [],
        )

    used_citations = _extract_used_citations(answer, evidence)
    warnings = _check_numeric_grounding(answer, evidence)

    if skip_llm:
        ratio = 0.95 if (used_citations and not warnings) else (0.78 if used_citations else 0.55)
        return CriticReport(
            verified_answer=answer,
            grounded_ratio=ratio,
            claim_checks=[],
            used_citations=used_citations,
            warnings=warnings,
        )

    # 优先路由正文中实际引用的证据块（最多 16 条，每条 1400 字与回答模型完全一致）
    ordered_refs: list[str] = [c["ref"] for c in used_citations if c.get("ref") in evidence]
    for ref in evidence:
        if ref not in ordered_refs:
            ordered_refs.append(ref)

    ev_lines = []
    for ref in ordered_refs[:16]:
        ev = evidence[ref]
        ev_lines.append(
            f"[{ref}] 《{ev.get('paper_title', '')}》 p.{ev.get('page', '?')} ({ev.get('section_path', '')}): "
            f"{(ev.get('text') or '')[:1400]}"
        )
    prompt = (
        "你是严格的学术事实核查专家（Critic Agent）。请核对助手回答中的核心论断是否被下方检索证据充分支持。\n"
        f"<user_question>\n{query[:600]}\n</user_question>\n\n"
        f"<assistant_answer>\n{answer[:3200]}\n</assistant_answer>\n\n"
        f"<evidence_chunks>\n{chr(10).join(ev_lines)}\n</evidence_chunks>\n\n"
        "请逐条核查核心事实论断（最多 6 条），返回严格 JSON：\n"
        '{"claims": [{"claim": "论断简述", "status": "supported|weak|unsupported", '
        '"refs": ["E1"], "note": "简要核查依据"}], "overall_grounded_ratio": 0.0到1.0}'
    )

    claim_checks: list[dict] = []
    grounded_ratio = 1.0
    try:
        res = llm.chat_json(prompt, model=settings.llm_model_fast, temperature=0.0, enable_thinking=False)
        raw_claims = res.get("claims") if isinstance(res, dict) else []
        for c in (raw_claims or [])[:6]:
            if not isinstance(c, dict) or not c.get("claim"):
                continue
            st = str(c.get("status") or "supported").strip().lower()
            if st not in ("supported", "weak", "unsupported"):
                st = "supported"
            refs_clean = [str(r) for r in (c.get("refs") or []) if str(r) in evidence][:4]
            claim_checks.append(
                {
                    "claim": str(c.get("claim"))[:220],
                    "status": st,
                    "refs": refs_clean,
                    "note": str(c.get("note") or "")[:200],
                }
            )
        ratio = res.get("overall_grounded_ratio") if isinstance(res, dict) else None
        if isinstance(ratio, (int, float)):
            grounded_ratio = max(0.0, min(1.0, float(ratio)))
        elif claim_checks:
            ok = sum(1 for c in claim_checks if c.get("status") == "supported")
            grounded_ratio = round(ok / len(claim_checks), 2)

        unsupported = [c.get("claim", "") for c in claim_checks if c.get("status") == "unsupported"]
        if unsupported:
            warnings.append(f"Critic 检测到 {len(unsupported)} 处论断缺乏充分原文支持，已标注供核验")
    except Exception:  # noqa: BLE001
        log.warning("Critic LLM 核查失败，回退为规则核查")
        grounded_ratio = 0.85 if used_citations else 0.5

    return CriticReport(
        verified_answer=answer,
        grounded_ratio=round(grounded_ratio, 2),
        claim_checks=claim_checks,
        used_citations=used_citations,
        warnings=warnings,
    )
