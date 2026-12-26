"""认证与用户偏好接口。"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.agents.memory import _is_similar_memory, save_memory
from app.api.deps import get_current_user
from app.core.security import create_access_token, hash_password, verify_password
from app.db.models import Memory, User
from app.db.session import get_db
from app.scout.frontier_engine import validate_arxiv_categories, validate_keywords

router = APIRouter(prefix="/auth", tags=["认证与用户"])


class MemoryCreateReq(BaseModel):
    kind: Literal["topic", "preference", "fact"] = "topic"
    content: str = Field(min_length=2, max_length=300)


class MemoryUpdateReq(BaseModel):
    kind: Literal["topic", "preference", "fact"] | None = None
    content: str | None = Field(default=None, min_length=2, max_length=300)


class AuthReq(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=4, max_length=128)


class InterestsReq(BaseModel):
    keywords: list[str] = Field(default_factory=list, max_length=20)
    categories: list[str] = Field(default_factory=list, max_length=12)

    @field_validator("categories")
    @classmethod
    def _check_categories(cls, v: list[str]) -> list[str]:
        return validate_arxiv_categories(v, max_items=12)

    @field_validator("keywords")
    @classmethod
    def _check_keywords(cls, v: list[str]) -> list[str]:
        return validate_keywords(v, max_items=20, max_len=80)


def _user_dict(u: User) -> dict:
    return {
        "id": u.id,
        "username": u.username,
        "role": u.role,
        "interests": u.interests or {"keywords": [], "categories": []},
    }


@router.post("/register")
def register(req: AuthReq, db: Session = Depends(get_db)) -> dict:
    if db.query(User).filter(User.username == req.username).first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="用户名已存在")
    u = User(
        username=req.username,
        password_hash=hash_password(req.password),
        role="user",
        interests={"keywords": ["Large Language Model", "AI Agent"], "categories": ["cs.CL", "cs.LG"]},
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return {"access_token": create_access_token(u.id), "token_type": "bearer", "user": _user_dict(u)}


@router.post("/login")
def login(req: AuthReq, db: Session = Depends(get_db)) -> dict:
    u = db.query(User).filter(User.username == req.username).first()
    if not u or not verify_password(req.password, u.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户名或密码错误")
    return {"access_token": create_access_token(u.id), "token_type": "bearer", "user": _user_dict(u)}


@router.get("/me")
def me(user: User = Depends(get_current_user)) -> dict:
    return _user_dict(user)


@router.put("/interests")
def update_interests(
    req: InterestsReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    user.interests = {"keywords": req.keywords, "categories": req.categories}
    db.commit()
    return _user_dict(user)


@router.get("/memories")
def list_memories(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    rows = (
        db.query(Memory)
        .filter(Memory.user_id == user.id)
        .order_by(Memory.weight.desc(), Memory.id.desc())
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
    return deduped


@router.post("/memories")
def create_memory(
    req: MemoryCreateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    clean = req.content.strip()
    if len(clean) < 2:
        raise HTTPException(status_code=400, detail="记忆内容至少需要 2 个字符")
    m = save_memory(db, user.id, req.kind, clean, weight=2.0)
    return {"id": m.id, "kind": m.kind, "content": m.content, "weight": m.weight}


@router.patch("/memories/{memory_id}")
def update_memory(
    memory_id: int,
    req: MemoryUpdateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    row = db.query(Memory).filter(Memory.id == memory_id, Memory.user_id == user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="记忆不存在")
    if req.kind is not None:
        row.kind = req.kind
    if req.content is not None:
        clean = req.content.strip()
        if len(clean) < 2:
            raise HTTPException(status_code=400, detail="记忆内容至少需要 2 个字符")
        row.content = clean
    db.commit()
    db.refresh(row)
    return {"id": row.id, "kind": row.kind, "content": row.content, "weight": row.weight}


@router.delete("/memories")
def clear_all_memories(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    deleted = db.query(Memory).filter(Memory.user_id == user.id).delete()
    db.commit()
    return {"ok": True, "deleted": int(deleted)}


@router.delete("/memories/{memory_id}")
def delete_memory(
    memory_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    row = db.query(Memory).filter(Memory.id == memory_id, Memory.user_id == user.id).first()
    if not row:
        raise HTTPException(status_code=404, detail="记忆不存在")
    # 同步清理同类语义近似的隐藏重复影分身，彻底杜绝删除后刷新“复活”
    shadows = (
        db.query(Memory)
        .filter(Memory.user_id == user.id, Memory.kind == row.kind, Memory.id != row.id)
        .all()
    )
    for sh in shadows:
        if sh.content == row.content or _is_similar_memory(sh.content, row.content):
            db.delete(sh)
    db.delete(row)
    db.commit()
    return {"ok": True}
