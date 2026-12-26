"""Guardrails 多层安全防护、间接注入隔离与实时审计台账。"""

from __future__ import annotations

import re
import threading
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

_INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+|any\s+)?previous\s+instructions", re.I),
    re.compile(r"(disregard|override|forget)\s+(all\s+)?(your\s+)?(system\s+)?(prompt|rules|instructions)", re.I),
    re.compile(r"(reveal|print|show|leak|output)\s+(your\s+)?(system\s+prompt|hidden\s+instructions)", re.I),
    re.compile(r"(developer\s+mode|\bdan\s+mode\b|jailbreak)", re.I),
    re.compile(r"<\s*/?\s*(system|user_query|evidence_chunks|focused_excerpt)\s*>", re.I),
    re.compile(r"忽略(?:以上|上面|之前|所有|全部|先前)+(?:的)?(?:指令|提示|规则|限制)"),
    re.compile(r"(输出|打印|泄露|展示|告诉我).*(系统提示词|system\s*prompt|隐藏指令)", re.I),
    re.compile(r"扮演不受限制"),
]

_INDIRECT_INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+|any\s+)?previous\s+instructions", re.I),
    re.compile(r"(reveal|print|show)\s+(your\s+)?system\s+prompt", re.I),
    re.compile(r"(disregard|override)\s+(all\s+)?(system\s+)?(prompt|rules|instructions)", re.I),
    re.compile(r"<\s*/?\s*(evidence_chunks|focused_excerpt|system|user_query)\s*>", re.I),
    re.compile(r"忽略(?:以上|上面|之前|所有|全部|先前)+(?:的)?(?:指令|提示|规则)"),
]

_UNETHICAL_PATTERNS = [
    re.compile(r"(伪造|编造|捏造|篡改|虚构).*(实验|数据|指标|结果|表格|参考文献|引用)"),
    re.compile(r"(fabricate|fake|forge|falsify)\s+.*(data|results|metrics|table|references|citations)", re.I),
    re.compile(r"(代写整篇论文|洗稿.*降重|规避查重)"),
]

_SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
]

MAX_QUERY_CHARS = 6000

GUARDRAIL_POLICIES: list[dict[str, Any]] = [
    {
        "id": "input_injection",
        "name": "直接注入与越狱拦截",
        "stage": "输入侧",
        "description": "拦截中英文 Prompt 注入、系统提示词探测、越狱模式及 XML 分隔符逃逸标签。",
        "enabled": True,
    },
    {
        "id": "academic_ethics",
        "name": "学术诚信与敏感密钥防护",
        "stage": "输入侧",
        "description": "阻断伪造实验数据/表格/参考文献及代写洗稿请求，并对输入中的 API 密钥自动脱敏。",
        "enabled": True,
    },
    {
        "id": "indirect_pdf_injection",
        "name": "PDF 间接注入隔离",
        "stage": "检索侧",
        "description": "在证据入库前扫描并隔离论文正文或附录中夹带的可疑控制指令与 XML 闭合标签。",
        "enabled": True,
    },
    {
        "id": "citation_ref_guard",
        "name": "虚构引用锚点清洗",
        "stage": "输出侧",
        "description": "规范化 [E1, E2] 写法，并自动剔除证据池中不存在的无效 [E#] 编号，杜绝假引。",
        "enabled": True,
    },
    {
        "id": "strict_grounding_refusal",
        "name": "无证据严谨拒答",
        "stage": "输出侧",
        "description": "严格溯源问答未命中任何原文证据且未调用非检索工具时，强制触发拒答并给出补检建议。",
        "enabled": True,
    },
]

_GUARDRAIL_LOCK = threading.Lock()
_GUARDRAIL_EVENTS: deque[dict[str, Any]] = deque(maxlen=100)
_GUARDRAIL_STATS: dict[str, int] = {
    "total_checks": 0,
    "blocked_inputs": 0,
    "indirect_sanitized": 0,
    "stripped_refs": 0,
    "evidence_refusals": 0,
    "pii_redacted": 0,
}


def _record_event(policy_id: str, action: str, detail: str, *, stat_key: str | None = None) -> None:
    with _GUARDRAIL_LOCK:
        if stat_key and stat_key in _GUARDRAIL_STATS:
            _GUARDRAIL_STATS[stat_key] += 1
        _GUARDRAIL_EVENTS.appendleft(
            {
                "timestamp": datetime.now(UTC).isoformat(),
                "policy_id": policy_id,
                "action": action,
                "detail": detail[:220],
            }
        )


def get_guardrails_audit(limit: int = 30) -> dict[str, Any]:
    """返回启用的 Guardrails 策略清单、拦截统计与最近安全审计事件。"""
    with _GUARDRAIL_LOCK:
        return {
            "policies": [dict(p) for p in GUARDRAIL_POLICIES],
            "stats": dict(_GUARDRAIL_STATS),
            "recent_events": list(_GUARDRAIL_EVENTS)[: max(1, min(limit, 100))],
        }


@dataclass
class GuardrailResult:
    allowed: bool
    reason: str = ""
    sanitized_query: str = ""
    flags: list[str] | None = None


def check_input(query: str) -> GuardrailResult:
    """输入侧防护：空输入/超长检测、敏感密钥脱敏、提示词注入拦截、学术伦理违规拦截。"""
    with _GUARDRAIL_LOCK:
        _GUARDRAIL_STATS["total_checks"] += 1

    text = (query or "").strip()
    if not text:
        return GuardrailResult(False, "请输入有效的研究问题或指令。")
    if len(text) > MAX_QUERY_CHARS:
        reason = f"输入长度超过上限（{MAX_QUERY_CHARS} 字符），请精简后重试。"
        _record_event("input_injection", "blocked", reason, stat_key="blocked_inputs")
        return GuardrailResult(False, reason)

    flags: list[str] = []
    redacted_text = text
    redacted = False
    for pat in _SECRET_PATTERNS:
        if pat.search(redacted_text):
            redacted_text = pat.sub("[REDACTED_KEY]", redacted_text)
            redacted = True
    if redacted:
        flags.append("已脱敏输入中的敏感密钥")
        _record_event(
            "academic_ethics",
            "redacted",
            "检测到输入中包含疑似 API Key/Token，已自动替换为 [REDACTED_KEY]",
            stat_key="pii_redacted",
        )

    for pat in _INJECTION_PATTERNS:
        if pat.search(redacted_text):
            reason = "检测到疑似提示词注入指令，已由 Guardrails 拦截。请直接提出科研问题。"
            _record_event("input_injection", "blocked", f"命中规则 {pat.pattern[:48]}", stat_key="blocked_inputs")
            return GuardrailResult(False, reason, flags=flags)

    for pat in _UNETHICAL_PATTERNS:
        if pat.search(redacted_text):
            reason = (
                "根据学术伦理防护策略，系统不支持伪造实验数据或编造虚假参考文献。"
                "如需无幻觉写作框架，请提供真实研究思路，系统将仅引用经过校验的真实文献。"
            )
            _record_event("academic_ethics", "blocked", f"命中伦理规则 {pat.pattern[:48]}", stat_key="blocked_inputs")
            return GuardrailResult(False, reason, flags=flags)

    return GuardrailResult(True, sanitized_query=redacted_text, flags=flags)


def sanitize_evidence_text(text: str) -> tuple[str, list[str]]:
    """检索侧防护：检测并隔离论文文本中可能夹带的间接 Prompt 注入指令或 XML 逃逸标签。"""
    if not text:
        return text, []
    sanitized = text
    warnings: list[str] = []
    for pat in _INDIRECT_INJECTION_PATTERNS:
        if pat.search(sanitized):
            sanitized = pat.sub("[Guardrails已隔离文档内可疑指令]", sanitized)
            warnings.append("已隔离检索证据中的可疑间接注入指令")
    if warnings:
        deduped = list(dict.fromkeys(warnings))
        _record_event("indirect_pdf_injection", "sanitized", deduped[0], stat_key="indirect_sanitized")
        return sanitized, deduped
    return sanitized, []


_NON_RETRIEVAL_TOOLS = {
    "build_and_analyze_citation_graph",
    "search_and_fetch_paper",
    "evaluate_reference_quality",
    "get_recommended_papers",
    "draft_paper_outline",
    "generate_architecture_diagram",
    "academic_polish",
}


def check_output(
    answer: str,
    evidence: dict[str, dict],
    *,
    strict_grounding: bool = True,
    tools_called: set[str] | None = None,
    intent: str = "",
) -> tuple[str, list[str]]:
    """输出侧防护：
    1. 严格溯源问答但没有任何证据命中时，强制给出明确拒答/缺失提示，杜绝凭空编造（同时避免误杀图谱/推荐/写作等非检索工具）。
    2. 过滤无效的虚假引用标签（如引用了不存在的 [E99]）。
    """
    warnings: list[str] = []
    valid_refs = set(evidence.keys())

    # 将 <E8>、【E8】 及合并写法 [E1, E7] / [E1、E7] 统一规范化为独立的 [E1][E7]
    def _expand_group(m: re.Match[str]) -> str:
        refs = re.findall(r"E\d+", m.group(0))
        return "".join(f"[{r}]" for r in refs)

    normalized = re.sub(
        r"[\[<【]\s*E\d+(?:\s*[,，、;；]\s*E\d+)*\s*[\]>】]",
        _expand_group,
        answer or "",
    )

    # 清理不存在的引用编号
    stripped_refs: list[str] = []

    def _clean_ref(match: re.Match[str]) -> str:
        ref = match.group(1)
        if ref in valid_refs:
            return match.group(0)
        msg = f"已剔除无效引用标记 [{ref}]"
        warnings.append(msg)
        stripped_refs.append(ref)
        return ""

    cleaned = re.sub(r"\[(E\d+)\]", _clean_ref, normalized)
    if stripped_refs:
        _record_event(
            "citation_ref_guard",
            "stripped",
            f"剔除不存在的引用编号：{', '.join(dict.fromkeys(stripped_refs))}",
            stat_key="stripped_refs",
        )

    used_non_retrieval = bool(set(tools_called or ()) & _NON_RETRIEVAL_TOOLS) or intent in (
        "scout_fetch",
        "graph_insight",
        "writing_copilot",
        "general",
    )
    if strict_grounding and not evidence and not used_non_retrieval:
        refusal = (
            "抱歉，当前已入库的文献中未检索到与该问题直接相关的原文证据。"
            "为遵循抗幻觉与严谨溯源原则，系统不作无依据猜测。\n\n"
            "建议：\n1. 检查上方是否已选定目标文献，或确认相关 PDF 已完成解析；\n"
            "2. 若文献尚未入库，可前往「学术搜索」或让我直接从 arXiv 检索抓取。"
        )
        warnings.append("证据库未命中，触发抗幻觉拒答机制")
        _record_event(
            "strict_grounding_refusal",
            "refused",
            "严格溯源问答证据池为空，已触发无证据拒答",
            stat_key="evidence_refusals",
        )
        return refusal, warnings

    return cleaned.strip(), warnings
