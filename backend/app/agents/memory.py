"""Memory 管理：短期对话记忆（防引用串号 + 严格交替滑窗 + 滚动摘要）与长期用户画像记忆（读写双去重）。"""

from __future__ import annotations

import logging
import re
import threading

from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.models import Conversation, Memory, Message, User
from app.llm import client as llm

log = logging.getLogger(__name__)

RECENT_WINDOW = 6
SUMMARY_TRIGGER = 10
_OLD_REF_RE = re.compile(r"\[E\d+\]")
_COMPRESS_LOCK = threading.Lock()


def _sanitize_history_content(role: str, content: str, citations: list | None = None) -> str:
    """清理历史助手回复中的旧 [E#] 标记，防止下一轮对话把旧 E1 张冠李戴到本轮新检索的 E1。"""
    if role != "assistant":
        return content
    cleaned = _OLD_REF_RE.sub("", content or "").strip()
    if citations:
        titles: list[str] = []
        for c in citations[:4]:
            if isinstance(c, dict) and c.get("paper_title"):
                t = str(c["paper_title"]).strip()
                if t and t not in titles:
                    titles.append(t[:48])
        if titles:
            cleaned += f"\n（该轮曾参考论文：{'；'.join(titles)}）"
    return cleaned


def load_short_term(
    db: Session,
    conversation_id: int | None,
    *,
    exclude_message_id: int | None = None,
) -> tuple[str, list[dict]]:
    """读取短期记忆：返回 (压缩摘要, 最近 N 条历史消息，保证严格以 user 起头且不含旧 [E#] 串号)。"""
    if not conversation_id:
        return "", []
    conv = db.get(Conversation, conversation_id)
    if not conv:
        return "", []
    q = db.query(Message).filter(Message.conversation_id == conversation_id)
    if exclude_message_id is not None:
        q = q.filter(Message.id != exclude_message_id)
    rows = q.order_by(Message.id.desc()).limit(RECENT_WINDOW + 2).all()
    ordered = list(reversed(rows))[-RECENT_WINDOW:]
    # 确保消息列表严格从 user 角色起头（部分模型不接受 system 后直接跟 assistant）
    while ordered and ordered[0].role != "user":
        ordered.pop(0)
    recent = [
        {"role": r.role, "content": _sanitize_history_content(r.role, r.content, r.citations)}
        for r in ordered
    ]
    return conv.summary or "", recent


def compress_conversation(db: Session, conversation_id: int) -> None:
    """对话较长时，将早期历史压缩为滚动摘要（加锁避免并发覆盖，显式关闭思考链提速）。"""
    with _COMPRESS_LOCK:
        conv = db.get(Conversation, conversation_id)
        if not conv:
            return
        total = db.query(Message).filter(Message.conversation_id == conversation_id).count()
        # 在 10, 14, 18, 22... 轮触发滚动压缩，避免错过 SUMMARY_TRIGGER=10
        if total < SUMMARY_TRIGGER or (total - SUMMARY_TRIGGER) % 4 != 0:
            return

        rows = (
            db.query(Message)
            .filter(Message.conversation_id == conversation_id)
            .order_by(Message.id.asc())
            .all()
        )
        older = rows[:-RECENT_WINDOW]
        if not older:
            return
        # 仅增量取最近尚未充分覆盖的 4~8 条早期消息，减少摘要漂移
        slice_msgs = older[-8:] if not conv.summary else older[-4:]
        transcript = "\n".join(
            f"{m.role}: {_OLD_REF_RE.sub('', m.content)[:360]}" for m in slice_msgs
        )
        prompt = (
            f"已有对话摘要：\n{conv.summary or '（无）'}\n\n"
            f"新增待压缩历史消息：\n{transcript}\n\n"
            "请用 3-5 句话凝练关键研究主题、已涉及的论文名称和用户的核心约束条件，不要包含 [E#] 编号。"
        )
        try:
            conv.summary = llm.complete(
                prompt,
                model=settings.llm_model_fast,
                temperature=0.1,
                enable_thinking=False,
            )
            db.commit()
        except Exception:  # noqa: BLE001
            log.warning("对话摘要压缩失败，跳过")


def _bigrams(text: str) -> set[str]:
    norm = "".join(ch for ch in (text or "").lower() if ch.isalnum() or "\u4e00" <= ch <= "\u9fff")
    if len(norm) < 2:
        return {norm} if norm else set()
    return {norm[i : i + 2] for i in range(len(norm) - 1)}


def _is_similar_memory(a: str, b: str, thresh: float = 0.58) -> bool:
    ba, bb = _bigrams(a), _bigrams(b)
    if not ba or not bb:
        return False
    return (len(ba & bb) / max(1, len(ba | bb))) >= thresh


def load_long_term(db: Session, user_id: int, limit: int = 8) -> list[dict]:
    """读取用户长期记忆（按权重排序并实时语义去重）与研究兴趣画像。"""
    items: list[dict] = []
    user = db.get(User, user_id)
    if user and user.interests:
        kws = user.interests.get("keywords") or []
        cats = user.interests.get("categories") or []
        if kws or cats:
            items.append(
                {
                    "kind": "profile",
                    "content": f"研究关键词: {', '.join(kws)}; arXiv 方向: {', '.join(cats)}",
                }
            )
    rows = (
        db.query(Memory)
        .filter(Memory.user_id == user_id)
        .order_by(Memory.weight.desc(), Memory.id.desc())
        .limit(limit * 3)
        .all()
    )
    deduped: list[dict] = []
    for r in rows:
        if any(
            d["kind"] == r.kind and (d["content"] == r.content or _is_similar_memory(d["content"], r.content))
            for d in deduped
        ):
            continue
        deduped.append({"id": r.id, "kind": r.kind, "content": r.content, "weight": r.weight})
        if len(deduped) >= limit:
            break
    items.extend(deduped)
    return items


def save_memory(
    db: Session, user_id: int, kind: str, content: str, weight: float = 1.0
) -> Memory:
    """写入或强化一条长期记忆（基于字符双元组相似度去重，并清理历史近似影分身）。"""
    clean = (content or "").strip()[:300]
    existing_rows = (
        db.query(Memory)
        .filter(Memory.user_id == user_id, Memory.kind == kind)
        .order_by(Memory.weight.desc(), Memory.id.desc())
        .limit(80)
        .all()
    )
    matched: Memory | None = None
    for row in existing_rows:
        if row.content == clean or _is_similar_memory(row.content, clean):
            if matched is None:
                row.weight = min(5.0, max(row.weight, weight) + 0.5)
                if len(clean) > len(row.content):
                    row.content = clean
                matched = row
            else:
                db.delete(row)
    if matched is not None:
        db.commit()
        db.refresh(matched)
        return matched
    mem = Memory(user_id=user_id, kind=kind, content=clean, weight=weight)
    db.add(mem)
    db.commit()
    db.refresh(mem)
    return mem


def extract_and_update(db: Session, user_id: int, query: str, answer: str) -> None:
    """从对话中沉淀用户长期研究兴趣或偏好（轻量模型异步友好调用，关闭思考链）。"""
    if len(query.strip()) < 8:
        return
    prompt = (
        "判断以下科研对话是否包含值得长期记忆的用户研究主题、关注模型/任务或阅读偏好。"
        '如果没有明确长期价值，返回 {"items": []}。\n'
        f"<query>{query[:500]}</query>\n<answer_brief>{answer[:300]}</answer_brief>\n"
        '返回 JSON：{"items": [{"kind": "topic|preference|fact", "content": "简短中文描述(<=40字)"}]}'
    )
    try:
        data = llm.chat_json(
            prompt,
            model=settings.llm_model_fast,
            temperature=0.1,
            enable_thinking=False,
        )
        for item in (data.get("items") or [])[:2]:
            kind = item.get("kind", "topic")
            if kind not in ("topic", "preference", "fact"):
                kind = "topic"
            content = (item.get("content") or "").strip()
            if content:
                save_memory(db, user_id, kind, content)
    except Exception:  # noqa: BLE001
        log.debug("长期记忆提炼跳过")
