"""Agent 对话与抗幻觉问答路由（异步非阻塞 SSE 流式推送、断连实时取消、会话与消息完整管理）。"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.agents import guardrails, orchestrator
from app.agents.core import AgentContext
from app.api.deps import get_current_user
from app.db.models import Conversation, Message, Paper, User
from app.db.session import SessionLocal, get_db

log = logging.getLogger(__name__)
router = APIRouter(tags=["Agent问答"])

# 有界对话执行池（替代无界 threading.Thread，防止高并发雪崩）
_CHAT_POOL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="scholar-chat")


class ConvCreateReq(BaseModel):
    title: str = Field(default="新研究对话", max_length=120)
    paper_ids: list[int] = Field(default_factory=list, max_length=40)


class ConvUpdateReq(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    paper_ids: list[int] | None = Field(default=None, max_length=40)


class ChatReq(BaseModel):
    query: str = Field(min_length=1, max_length=6000)
    conversation_id: int | None = None
    paper_ids: list[int] = Field(default_factory=list, max_length=40)
    stream: bool = True
    anchor_context: dict | None = None
    mode: Literal["fast", "deep", "compare"] = "deep"
    use_memory: bool = True

    @field_validator("query")
    @classmethod
    def _strip_query(cls, v: str) -> str:
        clean = (v or "").strip()
        if not clean:
            raise ValueError("请输入有效的研究问题")
        return clean


def _filter_owned_paper_ids(db: Session, user_id: int, raw_ids: list[int]) -> list[int]:
    """严格属主校验：仅保留属于当前用户的 paper_id，彻底杜绝跨账号 IDOR。"""
    uniq = list(dict.fromkeys(int(pid) for pid in (raw_ids or []) if isinstance(pid, int) and pid > 0))
    if not uniq:
        return []
    owned = {
        r[0]
        for r in db.query(Paper.id)
        .filter(Paper.owner_id == user_id, Paper.id.in_(uniq))
        .all()
    }
    return [pid for pid in uniq if pid in owned]


@router.get("/conversations")
def list_conversations(
    q: str = Query(default="", max_length=120),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    """列出用户研究会话（支持标题搜索、按最新消息时间倒序、返回消息数）。"""
    query = db.query(Conversation).filter(Conversation.user_id == user.id)
    if q.strip():
        query = query.filter(Conversation.title.ilike(f"%{q.strip()}%"))
    rows = query.order_by(Conversation.id.desc()).limit(60).all()
    conv_ids = [c.id for c in rows]
    msg_stats: dict[int, tuple[int, datetime | None]] = {}
    if conv_ids:
        for cid, cnt, last_ts in (
            db.query(Message.conversation_id, func.count(Message.id), func.max(Message.created_at))
            .filter(Message.conversation_id.in_(conv_ids))
            .group_by(Message.conversation_id)
            .all()
        ):
            msg_stats[cid] = (int(cnt), last_ts)

    def _sort_key(c: Conversation) -> tuple[float, int]:
        last_ts = msg_stats.get(c.id, (0, None))[1] or c.created_at
        return (last_ts.timestamp() if last_ts else 0.0, c.id)

    rows.sort(key=_sort_key, reverse=True)
    return [
        {
            "id": c.id,
            "title": c.title,
            "paper_ids": c.paper_ids or [],
            "message_count": msg_stats.get(c.id, (0, None))[0],
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "updated_at": (
                (msg_stats.get(c.id, (0, None))[1] or c.created_at).isoformat()
                if (msg_stats.get(c.id, (0, None))[1] or c.created_at)
                else None
            ),
        }
        for c in rows
    ]


@router.post("/conversations")
def create_conversation(
    req: ConvCreateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    safe_pids = _filter_owned_paper_ids(db, user.id, req.paper_ids)
    c = Conversation(user_id=user.id, title=(req.title or "新研究对话").strip()[:120], paper_ids=safe_pids)
    db.add(c)
    db.commit()
    db.refresh(c)
    return {"id": c.id, "title": c.title, "paper_ids": c.paper_ids, "message_count": 0}


@router.patch("/conversations/{conv_id}")
def update_conversation(
    conv_id: int,
    req: ConvUpdateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """重命名会话或显式更新/清空会话文献检索范围。"""
    c = db.query(Conversation).filter(Conversation.id == conv_id, Conversation.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="对话不存在")
    if req.title is not None:
        clean_t = req.title.strip()[:120]
        if not clean_t:
            raise HTTPException(status_code=400, detail="会话标题不能为空")
        c.title = clean_t
    if req.paper_ids is not None:
        c.paper_ids = _filter_owned_paper_ids(db, user.id, req.paper_ids)
    db.commit()
    db.refresh(c)
    return {
        "id": c.id,
        "title": c.title,
        "paper_ids": c.paper_ids or [],
    }


@router.get("/conversations/{conv_id}/messages")
def get_messages(
    conv_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    c = db.query(Conversation).filter(Conversation.id == conv_id, Conversation.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="对话不存在")
    rows = db.query(Message).filter(Message.conversation_id == conv_id).order_by(Message.id.asc()).all()
    out = []
    for m in rows:
        trace_list = m.trace or []
        critic_ev = next((ev for ev in reversed(trace_list) if ev.get("type") == "critic"), None)
        critic_obj = (
            {
                "grounded_ratio": critic_ev.get("grounded_ratio", 1.0),
                "claim_checks": critic_ev.get("claim_checks") or [],
                "warnings": critic_ev.get("warnings") or [],
            }
            if critic_ev
            else None
        )
        out.append(
            {
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "citations": m.citations or [],
                "trace": trace_list,
                "critic": critic_obj,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
        )
    return out


@router.delete("/conversations/{conv_id}/messages/{msg_id}")
def delete_message(
    conv_id: int,
    msg_id: int,
    truncate_after: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """删除单条消息，或配合 truncate_after=true 截断该条及后续轮次（用于无损「编辑重发 / 重新生成」）。"""
    c = db.query(Conversation).filter(Conversation.id == conv_id, Conversation.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="对话不存在")
    target = (
        db.query(Message)
        .filter(Message.id == msg_id, Message.conversation_id == conv_id)
        .first()
    )
    if not target:
        raise HTTPException(status_code=404, detail="消息不存在")
    if truncate_after:
        deleted = (
            db.query(Message)
            .filter(Message.conversation_id == conv_id, Message.id >= msg_id)
            .delete()
        )
        # 若回滚截断后剩余消息较少，重置滚动摘要避免残留已删除轮次的陈旧上下文
        c.summary = ""
    else:
        db.delete(target)
        deleted = 1
    db.commit()
    return {"ok": True, "deleted": int(deleted)}


@router.get("/conversations/{conv_id}/export")
def export_conversation_md(
    conv_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """将完整研究对话导出为结构化 Markdown 研学纪要（附带 Critic 可信度、逐句核查与去重原文出处总表）。"""
    c = db.query(Conversation).filter(Conversation.id == conv_id, Conversation.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="对话不存在")
    rows = db.query(Message).filter(Message.conversation_id == conv_id).order_by(Message.id.asc()).all()
    lines = [
        f"# 研学问答纪要：{c.title}\n",
        f"> 由 ScholarAgent（智研助手）生成 · 导出时间：{datetime.now(UTC).strftime('%Y-%m-%d %H:%M UTC')} · 附带原文页码溯源与 Critic 核验\n",
    ]
    all_refs: list[dict] = []
    seen_ref_keys: set[str] = set()
    turn_no = 0
    for m in rows:
        if m.role == "user":
            turn_no += 1
            lines.append(f"## 第 {turn_no} 轮提问\n\n{m.content}\n")
        else:
            lines.append(f"### 解答\n\n{m.content}\n")
            trace_list = m.trace or []
            critic_ev = next((ev for ev in reversed(trace_list) if ev.get("type") == "critic"), None)
            if critic_ev:
                pct = round(float(critic_ev.get("grounded_ratio", 1.0)) * 100)
                checks = critic_ev.get("claim_checks") or []
                lines.append(f"> **Critic 溯源可信度**：{pct}%（逐句核查 {len(checks)} 条）\n")
                for ck in checks[:6]:
                    st = str(ck.get("status") or "supported")
                    badge = "已实证" if st == "supported" else ("弱支撑" if st == "weak" else "存疑")
                    lines.append(f"> - [{badge}] {ck.get('claim', '')}" + (f" — {ck.get('note')}" if ck.get("note") else ""))
                if checks:
                    lines.append("")
            cits = m.citations or []
            if cits:
                lines.append("#### 本轮引用原文出处\n")
                for cit in cits:
                    lines.append(
                        f"- **[{cit.get('ref')}]** 《{cit.get('paper_title', '')}》 · 第 {cit.get('page', '?')} 页"
                        + (f"（{cit.get('section_path')}）" if cit.get("section_path") else "")
                    )
                    rkey = f"{cit.get('paper_id')}:{cit.get('page')}:{str(cit.get('snippet') or '')[:40]}"
                    if rkey not in seen_ref_keys:
                        seen_ref_keys.add(rkey)
                        all_refs.append(cit)
                lines.append("")

    if all_refs:
        lines.append("---\n\n## 附录：本会话引用原文摘录汇总\n")
        for idx, cit in enumerate(all_refs, start=1):
            lines.append(
                f"{idx}. **《{cit.get('paper_title', '')}》 · p.{cit.get('page', '?')}**"
                + (f" · `{cit.get('section_path')}`" if cit.get("section_path") else "")
            )
            if cit.get("snippet"):
                snip = str(cit["snippet"]).replace("\n", " ").strip()[:240]
                lines.append(f"   > {snip}")
        lines.append("")

    return PlainTextResponse(
        "\n".join(lines),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="scholar_agent_memo_{conv_id}.md"'},
    )


@router.delete("/conversations/{conv_id}")
def delete_conversation(
    conv_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    c = db.query(Conversation).filter(Conversation.id == conv_id, Conversation.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="对话不存在")
    db.delete(c)
    db.commit()
    return {"ok": True}


def _inject_anchor_safe(db: Session, user_id: int, ctx: AgentContext, anchor_context: dict | None) -> None:
    """安全注入精读聚焦段落（校验 paper_id 属主，且标记 from_retrieval=False 绝不绕过严格溯源检索）。"""
    if not isinstance(anchor_context, dict) or not str(anchor_context.get("text") or "").strip():
        return
    raw_pid = anchor_context.get("paper_id")
    safe_pid = None
    safe_title = str(anchor_context.get("paper_title") or "当前精读文献")[:160]
    if isinstance(raw_pid, int) and raw_pid > 0:
        p = db.query(Paper).filter(Paper.id == raw_pid, Paper.owner_id == user_id).first()
        if p:
            safe_pid = p.id
            safe_title = p.title or p.filename or safe_title
    ref = ctx.add_evidence(
        {
            "paper_id": safe_pid,
            "paper_title": safe_title,
            "page": int(anchor_context.get("page") or 1),
            "bbox": anchor_context.get("bbox") if isinstance(anchor_context.get("bbox"), list) else [],
            "section_path": str(anchor_context.get("section_path") or "当前聚焦段落")[:120],
            "text": str(anchor_context.get("text"))[:1800],
        },
        from_retrieval=False,
    )
    ctx.anchor_ref = ref


@router.post("/chat")
async def chat(
    req: ChatReq,
    request: Request,
    user: User = Depends(get_current_user),
):
    """异步非阻塞 Multi-Agent SSE 问答（前置 Guardrails 防空会话、首帧 meta、断连实时中止）。"""
    # 1. 前置输入防护：被拦截的问题不落库、不创建幽灵空会话
    gr = guardrails.check_input(req.query)
    if not gr.allowed:
        blocked_payload = {
            "conversation_id": req.conversation_id,
            "answer": gr.reason,
            "citations": [],
            "trace": [{"type": "guardrail_blocked", "reason": gr.reason}],
            "critic": {"grounded_ratio": 1.0, "warnings": [gr.reason], "claim_checks": []},
            "followups": [],
        }
        if not req.stream:
            return blocked_payload

        async def _blocked_sse():
            yield f"data: {json.dumps({'type': 'guardrail_blocked', 'reason': gr.reason}, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'type': 'done', **blocked_payload}, ensure_ascii=False)}\n\n"

        return StreamingResponse(_blocked_sse(), media_type="text/event-stream")

    # 2. 短周期 DB 事务：属主校验 paper_ids + 获取/创建 Conversation + 预写入 user Message
    def _prepare_turn() -> tuple[int, int, list[int]]:
        with SessionLocal() as db:
            safe_pids = _filter_owned_paper_ids(db, user.id, req.paper_ids)
            conv_id = req.conversation_id
            if conv_id:
                c = (
                    db.query(Conversation)
                    .filter(Conversation.id == conv_id, Conversation.user_id == user.id)
                    .first()
                )
                if not c:
                    raise HTTPException(status_code=404, detail="对话不存在")
                # 显式同步最新范围（允许切回 [] 全库）
                c.paper_ids = safe_pids
            else:
                c = Conversation(
                    user_id=user.id,
                    title=gr.sanitized_query[:36] or "新研究对话",
                    paper_ids=safe_pids,
                )
                db.add(c)
                db.flush()
                conv_id = c.id
            um = Message(conversation_id=conv_id, role="user", content=gr.sanitized_query)
            db.add(um)
            db.commit()
            db.refresh(um)
            return conv_id, um.id, safe_pids

    conv_id, user_msg_id, safe_pids = await run_in_threadpool(_prepare_turn)

    if not req.stream:
        def _sync_run() -> dict:
            with SessionLocal() as wdb:
                ctx = AgentContext(
                    db=wdb,
                    user_id=user.id,
                    conversation_id=conv_id,
                    paper_ids=safe_pids,
                    mode=req.mode,
                    use_memory=req.use_memory,
                )
                _inject_anchor_safe(wdb, user.id, ctx, req.anchor_context)
                result = orchestrator.run(ctx, gr.sanitized_query, existing_user_msg_id=user_msg_id)
                return {"conversation_id": conv_id, **result}

        return await run_in_threadpool(_sync_run)

    # 3. 异步非阻塞 SSE 流：asyncio.Queue + 断连监听 cancel_event + 有界线程池
    loop = asyncio.get_running_loop()
    ev_q: asyncio.Queue[dict | None] = asyncio.Queue()
    cancel_event = threading.Event()

    def _emit_threadsafe(ev: dict) -> None:
        if not cancel_event.is_set():
            loop.call_soon_threadsafe(ev_q.put_nowait, ev)

    def _worker() -> None:
        try:
            with SessionLocal() as wdb:
                ctx = AgentContext(
                    db=wdb,
                    user_id=user.id,
                    conversation_id=conv_id,
                    paper_ids=safe_pids,
                    emit=_emit_threadsafe,
                    cancel_event=cancel_event,
                    mode=req.mode,
                    use_memory=req.use_memory,
                )
                _inject_anchor_safe(wdb, user.id, ctx, req.anchor_context)
                res = orchestrator.run(ctx, gr.sanitized_query, existing_user_msg_id=user_msg_id)
                if not cancel_event.is_set() and not res.get("cancelled"):
                    _emit_threadsafe({"type": "done", "conversation_id": conv_id, **res})
        except Exception as exc:  # noqa: BLE001
            log.exception("Agent chat worker error conv_id=%s", conv_id)
            if not cancel_event.is_set():
                _emit_threadsafe({"type": "error", "detail": f"智能体执行异常：{str(exc)[:180]}"})
        finally:
            loop.call_soon_threadsafe(ev_q.put_nowait, None)

    _CHAT_POOL.submit(_worker)

    async def _sse():
        # 首帧立即推送 conversation_id 与 user_message_id，前端即时绑定，杜绝停止/异常后产生孤儿会话
        yield f"data: {json.dumps({'type': 'meta', 'conversation_id': conv_id, 'user_message_id': user_msg_id, 'paper_ids': safe_pids, 'mode': req.mode}, ensure_ascii=False)}\n\n"
        idle_ticks = 0
        try:
            while True:
                if await request.is_disconnected():
                    cancel_event.set()
                    break
                try:
                    item = await asyncio.wait_for(ev_q.get(), timeout=0.8)
                except TimeoutError:
                    idle_ticks += 1
                    if idle_ticks >= 18:  # ~14.4s 心跳保活
                        idle_ticks = 0
                        yield ": ping\n\n"
                    continue
                idle_ticks = 0
                if item is None:
                    break
                yield f"data: {json.dumps(item, ensure_ascii=False, default=str)}\n\n"
        finally:
            cancel_event.set()

    return StreamingResponse(
        _sse(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
