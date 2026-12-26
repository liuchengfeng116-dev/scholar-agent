"""大模型统一访问层（通义千问 · DashScope OpenAI 兼容模式 + 原生 Rerank 重排 + Prompt 审计记录）。

封装：普通对话、流式对话（含 Function Calling 流式拼装）、JSON 结构化输出、
批量向量化、Cross-Encoder 语义重排（gte-rerank-v2）、视觉理解（OCR / 公式识别），
以及全链路 Prompt / Token / 延迟审计台账（用于决赛答辩审计与系统可观测性展示）。
"""

from __future__ import annotations

import base64
import contextvars
import inspect
import json
import logging
import re
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
from openai import APIConnectionError, APIStatusError, OpenAI, RateLimitError

from app.core.config import settings

log = logging.getLogger(__name__)

_client: OpenAI | None = None
_lock = threading.Lock()
_audit_lock = threading.Lock()
_audit_seq = 0

# 当前调用方上下文变量（支持显式 with caller_scope(...) 或基于调用栈自动推断）
_caller_var: contextvars.ContextVar[str] = contextvars.ContextVar("llm_caller", default="")

# 全局 Token 用量统计与最近 200 条 Prompt 审计记录（环形缓冲区，无内存泄漏风险）
usage_stats: dict[str, dict[str, int]] = {}
prompt_audit_log: deque[dict[str, Any]] = deque(maxlen=200)

_MODULE_CALLER_MAP = {
    "planner": "TaskPlanner",
    "orchestrator": "Orchestrator",
    "critic": "CriticAgent",
    "memory": "MemoryManager",
    "retriever": "NeuralReranker",
    "copilot": "CopilotWriter",
    "reader": "AcademicTranslator",
    "graph": "GraphAgent",
    "scout": "ScoutAgent",
    "dedup": "SemanticDedup",
    "ocr": "MultimodalOCR",
    "layout": "FormulaVLM",
}


@contextmanager
def caller_scope(name: str):
    """显式标记当前代码块的大模型调用归属角色（用于 Prompt 审计台账）。"""
    tok = _caller_var.set(name)
    try:
        yield
    finally:
        _caller_var.reset(tok)


def _infer_caller() -> str:
    explicit = _caller_var.get()
    if explicit:
        return explicit
    for frame_info in inspect.stack()[2:10]:
        fname = frame_info.filename.replace("\\", "/").lower()
        for key, label in _MODULE_CALLER_MAP.items():
            if f"/{key}/" in fname or fname.endswith(f"/{key}.py"):
                return label
    return "GeneralAgent"


def _mask_sensitive(text: str, limit: int = 500) -> str:
    if not text:
        return ""
    masked = re.sub(r"sk-[A-Za-z0-9_-]{10,}", "sk-***REDACTED***", text)
    return masked[:limit] + ("…" if len(masked) > limit else "")


def _extract_prompts(messages: list[dict[str, Any]]) -> tuple[str, str]:
    sys_parts: list[str] = []
    user_parts: list[str] = []
    for m in messages:
        role = m.get("role", "")
        content = m.get("content", "")
        if isinstance(content, list):
            texts = [x.get("text", "[image]") for x in content if isinstance(x, dict)]
            content_str = " ".join(texts)
        else:
            content_str = str(content or "")
        if role == "system":
            sys_parts.append(content_str)
        elif role == "user":
            user_parts.append(content_str)
    return "\n".join(sys_parts), (user_parts[-1] if user_parts else "")


def _record_audit(
    *,
    kind: str,
    model: str,
    caller: str,
    system_text: str = "",
    prompt_text: str = "",
    response_text: str = "",
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    latency_ms: int = 0,
    has_tools: bool = False,
    status: str = "ok",
) -> None:
    global _audit_seq
    with _audit_lock:
        _audit_seq += 1
        prompt_audit_log.appendleft(
            {
                "id": _audit_seq,
                "timestamp": datetime.now(UTC).isoformat(),
                "caller": caller,
                "kind": kind,
                "model": model,
                "system_preview": _mask_sensitive(system_text, 420),
                "prompt_preview": _mask_sensitive(prompt_text, 600),
                "response_preview": _mask_sensitive(response_text, 600),
                "prompt_tokens": int(prompt_tokens or 0),
                "completion_tokens": int(completion_tokens or 0),
                "total_tokens": int((prompt_tokens or 0) + (completion_tokens or 0)),
                "latency_ms": int(latency_ms),
                "has_tools": has_tools,
                "status": status,
            }
        )


def get_audit_report(limit: int = 80) -> dict[str, Any]:
    """返回聚合统计与最近 N 条结构化 Prompt 审计记录。"""
    with _audit_lock:
        items = list(prompt_audit_log)[: max(1, min(limit, 200))]
        stats_snap = {k: dict(v) for k, v in usage_stats.items()}
    by_caller: dict[str, dict[str, int]] = {}
    latencies: list[int] = []
    for it in items:
        c = it["caller"]
        slot = by_caller.setdefault(c, {"calls": 0, "tokens": 0})
        slot["calls"] += 1
        slot["tokens"] += it["total_tokens"]
        if it["latency_ms"] > 0:
            latencies.append(it["latency_ms"])

    total_calls = sum(v.get("calls", 0) for v in stats_snap.values())
    total_prompt = sum(v.get("prompt", 0) for v in stats_snap.values())
    total_comp = sum(v.get("completion", 0) for v in stats_snap.values())
    return {
        "summary": {
            "total_calls": total_calls,
            "total_prompt_tokens": total_prompt,
            "total_completion_tokens": total_comp,
            "total_tokens": total_prompt + total_comp,
            "avg_latency_ms": round(sum(latencies) / len(latencies)) if latencies else 0,
            "by_model": stats_snap,
            "by_caller": by_caller,
        },
        "items": items,
    }


def client() -> OpenAI:
    global _client
    with _lock:
        if _client is None:
            if not settings.dashscope_api_key:
                raise RuntimeError("未配置 DASHSCOPE_API_KEY，请在 .env 中设置")
            _client = OpenAI(
                api_key=settings.dashscope_api_key,
                base_url=settings.llm_base_url,
                timeout=120,
                max_retries=0,  # 重试由 _with_retry 统一控制
            )
        return _client


def _record_usage(model: str, usage: Any) -> tuple[int, int]:
    if not usage:
        return 0, 0
    pt = int(getattr(usage, "prompt_tokens", 0) or getattr(usage, "total_tokens", 0) or 0)
    ct = int(getattr(usage, "completion_tokens", 0) or 0)
    with _audit_lock:
        s = usage_stats.setdefault(model, {"calls": 0, "prompt": 0, "completion": 0})
        s["calls"] += 1
        s["prompt"] += pt
        s["completion"] += ct
    return pt, ct


def _with_retry(fn, *, retries: int = 4):
    """指数退避重试：限流、网络错误、5xx。"""
    delay = 1.5
    for attempt in range(retries + 1):
        try:
            return fn()
        except (RateLimitError, APIConnectionError) as e:
            err = e
        except APIStatusError as e:
            if e.status_code < 500 and e.status_code != 429:
                raise
            err = e
        if attempt == retries:
            raise err
        log.warning("LLM 调用失败，%.1fs 后重试（%s）", delay, err)
        time.sleep(delay)
        delay *= 2


# ----------------------------------------------------------------------------
# 对话与流式工具调用
# ----------------------------------------------------------------------------
@dataclass
class _StreamFn:
    name: str = ""
    arguments: str = ""


@dataclass
class _StreamToolCall:
    id: str = ""
    function: _StreamFn = field(default_factory=_StreamFn)


@dataclass
class _StreamedMessage:
    content: str = ""
    tool_calls: list[_StreamToolCall] = field(default_factory=list)


def chat(
    messages: list[dict],
    *,
    model: str | None = None,
    temperature: float = 0.3,
    max_tokens: int | None = None,
    tools: list[dict] | None = None,
    json_mode: bool = False,
    enable_thinking: bool | None = None,
) -> Any:
    """返回完整的 ChatCompletion message 对象，并登记 Prompt 审计记录。"""
    model = model or settings.llm_model
    caller = _infer_caller()
    kwargs: dict[str, Any] = {"model": model, "messages": messages, "temperature": temperature}
    if max_tokens:
        kwargs["max_tokens"] = max_tokens
    if tools:
        kwargs["tools"] = tools
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    if enable_thinking is not None:
        kwargs["extra_body"] = {"enable_thinking": enable_thinking}

    t0 = time.perf_counter()
    resp = _with_retry(lambda: client().chat.completions.create(**kwargs))
    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    pt, ct = _record_usage(model, resp.usage)
    msg = resp.choices[0].message
    sys_txt, usr_txt = _extract_prompts(messages)
    tc_list = getattr(msg, "tool_calls", None) or []
    resp_preview = msg.content or (
        "tool_calls: " + ", ".join(f"{tc.function.name}({tc.function.arguments[:80]})" for tc in tc_list)
        if tc_list
        else ""
    )
    _record_audit(
        kind="chat",
        model=model,
        caller=caller,
        system_text=sys_txt,
        prompt_text=usr_txt,
        response_text=resp_preview,
        prompt_tokens=pt,
        completion_tokens=ct,
        latency_ms=elapsed_ms,
        has_tools=bool(tools),
    )
    return msg


def chat_stream_with_tools(
    messages: list[dict],
    *,
    model: str | None = None,
    temperature: float = 0.2,
    tools: list[dict] | None = None,
    on_token: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> _StreamedMessage:
    """支持 Function Calling、断连实时中止与工具前导语防闪烁的流式对话接口。"""
    model = model or settings.llm_model
    caller = _infer_caller()
    kwargs: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if tools:
        kwargs["tools"] = tools

    t0 = time.perf_counter()
    stream = _with_retry(lambda: client().chat.completions.create(**kwargs))

    content_parts: list[str] = []
    tc_by_idx: dict[int, _StreamToolCall] = {}
    pt, ct = 0, 0
    # 若允许工具调用，先轻缓冲前 48 字防止模型输出“我先检索一下…”造成前端气泡闪烁清空
    hold_buf: list[str] = []
    hold_len = 0
    flushed = not bool(tools)

    try:
        for chunk in stream:
            if cancel_event and cancel_event.is_set():
                try:
                    stream.close()
                except Exception:  # noqa: BLE001
                    pass
                break
            if getattr(chunk, "usage", None):
                pt, ct = _record_usage(model, chunk.usage)
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta
            if delta.tool_calls:
                hold_buf.clear()
                for tc_delta in delta.tool_calls:
                    idx = tc_delta.index or 0
                    slot = tc_by_idx.setdefault(idx, _StreamToolCall())
                    if tc_delta.id:
                        slot.id = tc_delta.id
                    if tc_delta.function:
                        if tc_delta.function.name:
                            slot.function.name += tc_delta.function.name
                        if tc_delta.function.arguments:
                            slot.function.arguments += tc_delta.function.arguments
            if delta.content:
                content_parts.append(delta.content)
                if on_token and not tc_by_idx:
                    if flushed:
                        on_token(delta.content)
                    else:
                        hold_buf.append(delta.content)
                        hold_len += len(delta.content)
                        if hold_len >= 48:
                            flushed = True
                            on_token("".join(hold_buf))
                            hold_buf.clear()
        # 正常结束且未发起工具调用：冲刷短回答缓冲
        if not tc_by_idx and hold_buf and on_token and not (cancel_event and cancel_event.is_set()):
            on_token("".join(hold_buf))
            hold_buf.clear()
    finally:
        try:
            stream.close()
        except Exception:  # noqa: BLE001
            pass

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    full_content = "".join(content_parts)
    assembled_tcs = [tc_by_idx[k] for k in sorted(tc_by_idx.keys())]
    sys_txt, usr_txt = _extract_prompts(messages)
    resp_preview = full_content or (
        "tool_calls: " + ", ".join(f"{t.function.name}({t.function.arguments[:80]})" for t in assembled_tcs)
        if assembled_tcs
        else ""
    )
    _record_audit(
        kind="stream",
        model=model,
        caller=caller,
        system_text=sys_txt,
        prompt_text=usr_txt,
        response_text=resp_preview,
        prompt_tokens=pt,
        completion_tokens=ct,
        latency_ms=elapsed_ms,
        has_tools=bool(tools),
    )
    return _StreamedMessage(content=full_content, tool_calls=assembled_tcs)


def complete(prompt: str, *, system: str | None = None, **kw) -> str:
    """单轮文本补全的便捷函数。"""
    msgs = ([{"role": "system", "content": system}] if system else []) + [
        {"role": "user", "content": prompt}
    ]
    return (chat(msgs, **kw).content or "").strip()


def chat_stream(
    messages: list[dict],
    *,
    model: str | None = None,
    temperature: float = 0.3,
    cancel_event: threading.Event | None = None,
) -> Iterator[str]:
    """流式输出文本增量（支持 cancel_event 实时中止）。"""
    model = model or settings.llm_model
    caller = _infer_caller()

    def _create():
        return client().chat.completions.create(
            model=model,
            messages=messages,
            temperature=temperature,
            stream=True,
            stream_options={"include_usage": True},
        )

    t0 = time.perf_counter()
    stream = _with_retry(_create)
    parts: list[str] = []
    pt, ct = 0, 0
    try:
        for chunk in stream:
            if cancel_event and cancel_event.is_set():
                break
            if chunk.usage:
                pt, ct = _record_usage(model, chunk.usage)
            if chunk.choices and chunk.choices[0].delta.content:
                piece = chunk.choices[0].delta.content
                parts.append(piece)
                yield piece
    finally:
        try:
            stream.close()
        except Exception:  # noqa: BLE001
            pass
    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    sys_txt, usr_txt = _extract_prompts(messages)
    _record_audit(
        kind="stream",
        model=model,
        caller=caller,
        system_text=sys_txt,
        prompt_text=usr_txt,
        response_text="".join(parts),
        prompt_tokens=pt,
        completion_tokens=ct,
        latency_ms=elapsed_ms,
    )


_JSON_BLOCK = re.compile(r"```(?:json)?\s*([\s\S]*?)```")


def parse_json(text: str) -> Any:
    """容错解析模型输出的 JSON（去除 markdown 代码块、截取首个对象/数组）。"""
    text = text.strip()
    m = _JSON_BLOCK.search(text)
    if m:
        text = m.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    for open_c, close_c in (("{", "}"), ("[", "]")):
        s, e = text.find(open_c), text.rfind(close_c)
        if s != -1 and e > s:
            try:
                return json.loads(text[s : e + 1])
            except json.JSONDecodeError:
                continue
    raise ValueError(f"无法解析 JSON：{text[:200]}")


def chat_json(prompt: str, *, system: str | None = None, retries: int = 2, **kw) -> Any:
    """要求模型输出 JSON，并做解析失败重试。"""
    sys_msg = (system or "你是严谨的学术助手。") + "\n只输出合法 JSON，不要输出任何解释。"
    last_err: Exception | None = None
    for _ in range(retries + 1):
        out = complete(prompt, system=sys_msg, json_mode=True, **kw)
        try:
            return parse_json(out)
        except ValueError as e:
            last_err = e
    raise last_err  # type: ignore[misc]


# ----------------------------------------------------------------------------
# 向量与 Cross-Encoder 语义重排（Neural Rerank）
# ----------------------------------------------------------------------------
EMBED_BATCH = 10  # DashScope text-embedding-v3 单次最多 10 条
EMBED_MAX_CHARS = 6000
DASHSCOPE_RERANK_URL = "https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank"


def embed(texts: list[str], *, dim: int = 1024) -> list[list[float]]:
    """批量向量化，自动分批。"""
    out: list[list[float]] = []
    for i in range(0, len(texts), EMBED_BATCH):
        batch = [(t or " ")[:EMBED_MAX_CHARS] for t in texts[i : i + EMBED_BATCH]]

        def _create(b=batch):
            return client().embeddings.create(
                model=settings.embedding_model, input=b, dimensions=dim, encoding_format="float"
            )

        resp = _with_retry(_create)
        _record_usage(settings.embedding_model, resp.usage)
        out.extend(d.embedding for d in sorted(resp.data, key=lambda d: d.index))
    return out


_EMBED_CACHE: dict[str, list[float]] = {}
_EMBED_CACHE_LOCK = threading.Lock()
_RERANK_HTTP = httpx.Client(timeout=12.0)


def embed_one(text: str) -> list[float]:
    key = (text or "").strip()[:EMBED_MAX_CHARS]
    with _EMBED_CACHE_LOCK:
        cached = _EMBED_CACHE.get(key)
        if cached is not None:
            return cached
    vec = embed([key])[0]
    with _EMBED_CACHE_LOCK:
        if len(_EMBED_CACHE) >= 256:
            _EMBED_CACHE.pop(next(iter(_EMBED_CACHE)))
        _EMBED_CACHE[key] = vec
    return vec


def rerank(
    query: str,
    documents: list[str],
    *,
    top_n: int | None = None,
    model: str | None = None,
) -> list[tuple[int, float]]:
    """调用 Cross-Encoder 语义重排模型（默认 gte-rerank-v2），复用连接池并支持瞬时 429/5xx 重试。"""
    if not documents or not query.strip() or not settings.dashscope_api_key:
        return []
    raw_model = (model or settings.rerank_model or "gte-rerank-v2").strip()
    target_model = "gte-rerank-v2" if raw_model == "gte-rerank" else raw_model
    n = min(len(documents), top_n or len(documents))
    docs_trimmed = [(d or " ")[:1800] for d in documents]

    t0 = time.perf_counter()
    try:
        resp = None
        for attempt in range(2):
            resp = _RERANK_HTTP.post(
                DASHSCOPE_RERANK_URL,
                headers={
                    "Authorization": f"Bearer {settings.dashscope_api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": target_model,
                    "input": {"query": query[:600], "documents": docs_trimmed},
                    "parameters": {"return_documents": False, "top_n": n},
                },
            )
            if resp.status_code in (429, 500, 502, 503, 504) and attempt == 0:
                time.sleep(0.6)
                continue
            break
        assert resp is not None
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        if resp.status_code != 200:
            log.warning("Rerank 接口返回 %d，平滑降级为 RRF：%s", resp.status_code, resp.text[:160])
            return []
        body = resp.json()
        results = (body.get("output") or {}).get("results") or []
        total_toks = int((body.get("usage") or {}).get("total_tokens") or 0)
        with _audit_lock:
            s = usage_stats.setdefault(target_model, {"calls": 0, "prompt": 0, "completion": 0})
            s["calls"] += 1
            s["prompt"] += total_toks
        ranked = [(int(r["index"]), float(r["relevance_score"])) for r in results if "index" in r]
        _record_audit(
            kind="rerank",
            model=target_model,
            caller="NeuralReranker",
            prompt_text=f"Query: {query} | Candidates: {len(docs_trimmed)}",
            response_text=", ".join(f"idx={i}:{sc:.3f}" for i, sc in ranked[:5]),
            prompt_tokens=total_toks,
            latency_ms=elapsed_ms,
        )
        return ranked
    except Exception as e:  # noqa: BLE001
        log.warning("Rerank 调用异常，降级为 RRF：%s", e)
        return []


# ----------------------------------------------------------------------------
# 视觉
# ----------------------------------------------------------------------------
def vision(
    image: bytes,
    prompt: str,
    *,
    model: str | None = None,
    mime: str = "image/png",
    max_tokens: int = 4096,
) -> str:
    """图像理解：扫描页 OCR、公式转 LaTeX、表格结构化、图表描述。"""
    model = model or settings.vlm_model
    caller = _infer_caller()
    b64 = base64.b64encode(image).decode()
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                {"type": "text", "text": prompt},
            ],
        }
    ]
    t0 = time.perf_counter()
    resp = _with_retry(
        lambda: client().chat.completions.create(
            model=model, messages=messages, temperature=0.0, max_tokens=max_tokens
        )
    )
    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    pt, ct = _record_usage(model, resp.usage)
    out_txt = (resp.choices[0].message.content or "").strip()
    _record_audit(
        kind="vision",
        model=model,
        caller=caller,
        prompt_text=f"[Image {len(image)//1024}KB] {prompt}",
        response_text=out_txt,
        prompt_tokens=pt,
        completion_tokens=ct,
        latency_ms=elapsed_ms,
    )
    return out_txt
