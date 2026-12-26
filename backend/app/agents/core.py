"""Agent 运行时核心：工具注册（Function Calling）、线程安全执行上下文、轨迹事件与结构化工具摘要。

所有专职 Agent（Retriever / Scout / Graph / Writer ...）都通过
`@tool` 注册能力，由 Orchestrator 统一调度；每一步思考、工具调用、
工具结果都会作为 TraceEvent 推送给前端“执行轨迹面板”，实现过程可审查。
"""

from __future__ import annotations

import inspect
import json
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

log = logging.getLogger(__name__)


# ----------------------------------------------------------------------------
# 执行上下文与轨迹
# ----------------------------------------------------------------------------
@dataclass
class AgentContext:
    db: Session
    user_id: int
    conversation_id: int | None = None
    paper_ids: list[int] = field(default_factory=list)  # 用户限定的文献范围（空=全库）
    emit: Callable[[dict], None] | None = None  # SSE 推送回调
    cancel_event: threading.Event | None = None  # 客户端断连/停止取消信号
    mode: str = "deep"  # fast | deep | compare
    use_memory: bool = True
    anchor_ref: str = ""  # 精读跳转聚焦段落对应的 E# 编号（不视作已完成检索）
    has_retrieved: bool = False  # 是否已通过工具真正检索过证据
    trace: list[dict] = field(default_factory=list)
    # 本轮收集到的证据（供回答引用与 Critic 校验）：{ref_id: evidence}
    evidence: dict[str, dict] = field(default_factory=dict)
    tools_called: set[str] = field(default_factory=set)
    scratch: dict[str, Any] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def is_cancelled(self) -> bool:
        return bool(self.cancel_event and self.cancel_event.is_set())

    def event(self, type_: str, **data: Any) -> None:
        ev = {"type": type_, "ts": round(time.time(), 3), **data}
        with self._lock:
            self.trace.append(ev)
        if self.emit and not self.is_cancelled():
            try:
                self.emit(ev)
            except Exception:  # noqa: BLE001 - 推送失败不影响主流程
                log.exception("trace emit failed")

    def stream_token(self, delta: str) -> None:
        """向 SSE 客户端推送实时 Token 增量（不写入持久化 trace 避免膨胀）。"""
        if self.emit and delta and not self.is_cancelled():
            try:
                self.emit({"type": "token", "delta": delta})
            except Exception:  # noqa: BLE001
                log.exception("token stream emit failed")

    def reset_stream(self) -> None:
        """通知前端清空中间过渡草稿，避免工具调用前导语或 replan 与最终答案拼接。"""
        if self.emit and not self.is_cancelled():
            try:
                self.emit({"type": "stream_reset"})
            except Exception:  # noqa: BLE001
                log.exception("stream_reset emit failed")

    def add_evidence(self, ev: dict, *, from_retrieval: bool = True) -> str:
        """线程安全登记一条证据（含间接注入清洗），返回引用编号（如 E3）。分命名空间防 chunk_id / block_id 碰撞。"""
        from app.agents import guardrails

        clean_text, san_warns = guardrails.sanitize_evidence_text(str(ev.get("text") or ""))
        if san_warns:
            ev = {**ev, "text": clean_text}
            self.event("guardrail_sanitized", warnings=san_warns)

        pid = ev.get("paper_id") or 0
        if ev.get("chunk_id") is not None:
            key = f"{pid}:c:{ev['chunk_id']}"
        elif ev.get("block_id") is not None:
            key = f"{pid}:b:{ev['block_id']}"
        else:
            key = f"{pid}:a:{ev.get('page', 0)}:{hash((ev.get('text') or '')[:120])}"

        with self._lock:
            for rid, existing in self.evidence.items():
                if existing.get("_key") == key:
                    if from_retrieval:
                        self.has_retrieved = True
                    return rid
            rid = f"E{len(self.evidence) + 1}"
            self.evidence[rid] = {**ev, "_key": key, "ref": rid}
            if from_retrieval:
                self.has_retrieved = True
            return rid


# ----------------------------------------------------------------------------
# 工具注册
# ----------------------------------------------------------------------------
@dataclass
class Tool:
    name: str
    description: str
    parameters: dict
    func: Callable[..., Any]
    agent: str  # 归属的专职 Agent，用于轨迹展示与分组授权

    def spec(self) -> dict:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


REGISTRY: dict[str, Tool] = {}


def tool(name: str, description: str, parameters: dict, agent: str = "general"):
    """装饰器：注册一个可被大模型 Function Calling 调用的工具。

    被装饰函数签名为 func(ctx: AgentContext, **kwargs) -> Any（可 JSON 序列化）。
    """

    def deco(func: Callable[..., Any]):
        REGISTRY[name] = Tool(name, description, parameters, func, agent)
        return func

    return deco


def tools_for(names: list[str] | None = None, agents: list[str] | None = None) -> list[Tool]:
    out = []
    for t in REGISTRY.values():
        if names is not None and t.name not in names:
            continue
        if agents is not None and t.agent not in agents:
            continue
        out.append(t)
    return out


def _summarize_tool_result(name: str, result: Any, ok: bool) -> str:
    """为前端轨迹面板生成准确可读的结构化中文摘要（取代截断 JSON 导致永远降级的占位句）。"""
    if not ok:
        err = result.get("error", "") if isinstance(result, dict) else str(result)
        return f"执行异常：{str(err)[:100]}"
    if isinstance(result, dict):
        if result.get("error"):
            return f"受限/提示：{str(result['error'])[:100]}"
        if "citation_audit" in result or "claim_matrix" in result:
            sec_cnt = len(result.get("sections") or [])
            ref_cnt = len(result.get("references") or [])
            return f"已生成 {sec_cnt} 节证据锚定论文大纲（{ref_cnt} 篇参考文献实名核验）"
        if "sections" in result:
            return f"已读取目录 {len(result.get('sections') or [])} 节及首页元数据"
        if "metrics" in result and "nodes" in result:
            m = result.get("metrics") or {}
            return f"构建引用图谱：{m.get('node_count', len(result.get('nodes') or []))} 节点 · {m.get('edge_count', 0)} 引用边"
        if "core_highlights" in result:
            return f"评估 {result.get('total', 0)} 条参考文献：核心 {len(result.get('core_highlights') or [])} 条"
        if "candidates" in result:
            return f"外部检索命中 {len(result.get('candidates') or [])} 篇候选论文"
        if "outline" in result or "sections_markdown" in result:
            return "已生成结构化写作大纲草案"
        if "polished" in result:
            return "已完成学术润色改写"
        if "message" in result:
            return str(result["message"])[:100]
        return f"已完成 {name} 结构化分析"
    if isinstance(result, list):
        if not result:
            return "未检索到匹配片段"
        if isinstance(result[0], dict) and result[0].get("error"):
            return f"提示：{str(result[0]['error'])[:100]}"
        pids = {x.get("paper_id") for x in result if isinstance(x, dict) and x.get("paper_id")}
        timings = next((x.get("timings") for x in result if isinstance(x, dict) and x.get("timings")), None)
        timing_str = ""
        if isinstance(timings, dict):
            parts = []
            if timings.get("bm25_ms") is not None:
                parts.append(f"BM25 {timings['bm25_ms']}ms")
            if timings.get("dense_ms") is not None:
                parts.append(f"向量 {timings['dense_ms']}ms")
            if timings.get("rerank_ms") is not None:
                parts.append(f"重排 {timings['rerank_ms']}ms")
            if parts:
                timing_str = "（" + " · ".join(parts) + "）"
        if pids:
            return f"命中 {len(result)} 条原文证据 · 覆盖 {len(pids)} 篇论文{timing_str}"
        return f"返回 {len(result)} 条结构化记录"
    return str(result)[:100]


def execute_tool(
    ctx: AgentContext,
    name: str,
    args: dict,
    *,
    db_override: Session | None = None,
) -> Any:
    """执行工具并记录轨迹；异常转为错误信息返回给模型，让其自我纠正。"""
    t = REGISTRY.get(name)
    if not t:
        return {"error": f"未知工具 {name}"}
    with ctx._lock:
        ctx.tools_called.add(name)
    ctx.event("tool_call", agent=t.agent, tool=name, args=args)
    start = time.time()

    # 若并发执行传入了独立短周期 db_override，构造轻量视图共享 evidence/lock/trace
    run_ctx = ctx
    if db_override is not None and db_override is not ctx.db:
        run_ctx = AgentContext(
            db=db_override,
            user_id=ctx.user_id,
            conversation_id=ctx.conversation_id,
            paper_ids=ctx.paper_ids,
            emit=ctx.emit,
            cancel_event=ctx.cancel_event,
            mode=ctx.mode,
            use_memory=ctx.use_memory,
            anchor_ref=ctx.anchor_ref,
            has_retrieved=ctx.has_retrieved,
            trace=ctx.trace,
            evidence=ctx.evidence,
            tools_called=ctx.tools_called,
            scratch=ctx.scratch,
            _lock=ctx._lock,
        )

    try:
        sig = inspect.signature(t.func)
        valid = {k: v for k, v in args.items() if k in sig.parameters}
        result = t.func(run_ctx, **valid)
        ok = not (isinstance(result, dict) and bool(result.get("error")))
        if run_ctx is not ctx and run_ctx.has_retrieved:
            with ctx._lock:
                ctx.has_retrieved = True
    except Exception as e:  # noqa: BLE001
        log.exception("tool %s failed", name)
        result = {"error": f"{type(e).__name__}: {e}"}
        ok = False

    summary = _summarize_tool_result(name, result, ok)
    ctx.event(
        "tool_result",
        agent=t.agent,
        tool=name,
        ok=ok,
        elapsed=round(time.time() - start, 2),
        summary=summary,
        preview=_preview(result),
    )
    return result


def _preview(obj: Any, limit: int = 400) -> str:
    s = obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False, default=str)
    return s if len(s) <= limit else s[:limit] + "…"


def to_tool_message(result: Any, limit: int = 12000) -> str:
    s = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)
    return s if len(s) <= limit else s[:limit] + "\n…（结果已截断）"
