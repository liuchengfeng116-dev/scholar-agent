"""研究专题 / 文献分组 API：多课题并行隔离，一文可归多组，删组/归档绝不删除原论文。"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.models import Collection, CollectionPaper, Paper, User
from app.db.session import get_db

router = APIRouter(prefix="/collections", tags=["研究专题分组"])

ALLOWED_COLORS = (
    "#2563eb",
    "#7c3aed",
    "#0d9488",
    "#d97706",
    "#e11d48",
    "#059669",
    "#4f46e5",
    "#0891b2",
)
DEFAULT_COLOR = "#2563eb"


def _normalize_color(color: str | None) -> str:
    c = (color or "").strip().lower()
    if c in ALLOWED_COLORS:
        return c
    return DEFAULT_COLOR


class CollectionCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=240)
    color: str = Field(default=DEFAULT_COLOR, max_length=24)
    paper_ids: list[int] = Field(default_factory=list, max_length=200)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        clean = " ".join((v or "").split()).strip()
        if not clean:
            raise ValueError("专题名称不能为空")
        return clean

    @field_validator("description")
    @classmethod
    def _strip_desc(cls, v: str) -> str:
        return (v or "").strip()


class CollectionUpdateReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=240)
    color: str | None = Field(default=None, max_length=24)
    archived: bool | None = None

    @field_validator("name")
    @classmethod
    def _strip_opt_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        clean = " ".join(v.split()).strip()
        if not clean:
            raise ValueError("专题名称不能为空")
        return clean


class CollectionPapersReq(BaseModel):
    paper_ids: list[int] = Field(default_factory=list, max_length=200)
    mode: Literal["add", "remove", "replace"] = "add"


def _build_collection_dicts(db: Session, rows: list[Collection]) -> list[dict]:
    """批量组装专题列表，单次聚合关联表查询，零 N+1。"""
    if not rows:
        return []
    cids = [c.id for c in rows]
    links = (
        db.query(CollectionPaper.collection_id, CollectionPaper.paper_id)
        .filter(CollectionPaper.collection_id.in_(cids))
        .order_by(CollectionPaper.id.asc())
        .all()
    )
    pids_by_col: dict[int, list[int]] = {cid: [] for cid in cids}
    all_pids: set[int] = set()
    for cid, pid in links:
        pids_by_col.setdefault(cid, []).append(int(pid))
        all_pids.add(int(pid))

    ready_set: set[int] = set()
    if all_pids:
        ready_rows = (
            db.query(Paper.id)
            .filter(Paper.id.in_(all_pids), Paper.status == "ready")
            .all()
        )
        ready_set = {int(r[0]) for r in ready_rows}

    out: list[dict] = []
    for c in rows:
        pids = list(dict.fromkeys(pids_by_col.get(c.id, [])))
        out.append(
            {
                "id": c.id,
                "name": c.name,
                "description": c.description or "",
                "color": c.color or DEFAULT_COLOR,
                "archived": bool(c.archived),
                "paper_ids": pids,
                "paper_count": len(pids),
                "ready_count": sum(1 for pid in pids if pid in ready_set),
                "created_at": c.created_at.isoformat() if c.created_at else None,
            }
        )
    return out


def _get_owned_collection(db: Session, user_id: int, collection_id: int) -> Collection:
    col = (
        db.query(Collection)
        .filter(Collection.id == collection_id, Collection.user_id == user_id)
        .first()
    )
    if not col:
        raise HTTPException(status_code=404, detail="研究专题不存在或无权访问")
    return col


def _filter_owned_paper_ids(db: Session, user_id: int, paper_ids: list[int]) -> list[int]:
    """严格校验论文归属当前用户，防止 IDOR 越权挂接。"""
    clean_ids = list(dict.fromkeys(int(x) for x in paper_ids if int(x) > 0))
    if not clean_ids:
        return []
    owned = (
        db.query(Paper.id)
        .filter(Paper.owner_id == user_id, Paper.id.in_(clean_ids))
        .all()
    )
    owned_set = {int(r[0]) for r in owned}
    return [pid for pid in clean_ids if pid in owned_set]


def link_papers_to_collection(
    db: Session,
    user_id: int,
    collection_id: int,
    paper_ids: list[int],
) -> bool:
    """幂等将属于 user_id 的论文挂入指定专题，供 papers.py / scout.py 复用。"""
    col = (
        db.query(Collection)
        .filter(Collection.id == collection_id, Collection.user_id == user_id)
        .first()
    )
    if not col:
        return False
    valid_pids = _filter_owned_paper_ids(db, user_id, paper_ids)
    if not valid_pids:
        return True
    existing = {
        int(r[0])
        for r in db.query(CollectionPaper.paper_id)
        .filter(
            CollectionPaper.collection_id == col.id,
            CollectionPaper.paper_id.in_(valid_pids),
        )
        .all()
    }
    added = False
    for pid in valid_pids:
        if pid not in existing:
            db.add(CollectionPaper(collection_id=col.id, paper_id=pid))
            added = True
    if added:
        db.commit()
    return True


def unlink_papers_from_collection(
    db: Session,
    user_id: int,
    collection_id: int,
    paper_ids: list[int],
) -> int:
    """将指定论文移出某专题（绝不删除原论文）。"""
    col = (
        db.query(Collection)
        .filter(Collection.id == collection_id, Collection.user_id == user_id)
        .first()
    )
    if not col or not paper_ids:
        return 0
    clean_ids = list(dict.fromkeys(int(x) for x in paper_ids if int(x) > 0))
    deleted = (
        db.query(CollectionPaper)
        .filter(
            CollectionPaper.collection_id == col.id,
            CollectionPaper.paper_id.in_(clean_ids),
        )
        .delete(synchronize_session=False)
    )
    db.commit()
    return int(deleted or 0)


@router.get("")
def list_collections(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = (
        db.query(Collection)
        .filter(Collection.user_id == user.id)
        .order_by(Collection.archived.asc(), Collection.id.asc())
        .all()
    )
    return _build_collection_dicts(db, rows)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_collection(
    req: CollectionCreateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    dup = (
        db.query(Collection)
        .filter(Collection.user_id == user.id, Collection.name == req.name)
        .first()
    )
    if dup:
        raise HTTPException(status_code=409, detail=f"专题「{req.name}」已存在，请换一个名称")

    col = Collection(
        user_id=user.id,
        name=req.name,
        description=req.description,
        color=_normalize_color(req.color),
        archived=False,
    )
    db.add(col)
    db.flush()

    if req.paper_ids:
        valid_pids = _filter_owned_paper_ids(db, user.id, req.paper_ids)
        for pid in valid_pids:
            db.add(CollectionPaper(collection_id=col.id, paper_id=pid))

    db.commit()
    db.refresh(col)
    return _build_collection_dicts(db, [col])[0]


@router.patch("/{collection_id}")
def update_collection(
    collection_id: int,
    req: CollectionUpdateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    col = _get_owned_collection(db, user.id, collection_id)
    if req.name is not None and req.name != col.name:
        dup = (
            db.query(Collection)
            .filter(
                Collection.user_id == user.id,
                Collection.name == req.name,
                Collection.id != col.id,
            )
            .first()
        )
        if dup:
            raise HTTPException(status_code=409, detail=f"专题「{req.name}」已存在")
        col.name = req.name
    if req.description is not None:
        col.description = req.description.strip()
    if req.color is not None:
        col.color = _normalize_color(req.color)
    if req.archived is not None:
        col.archived = bool(req.archived)
    db.commit()
    db.refresh(col)
    return _build_collection_dicts(db, [col])[0]


@router.delete("/{collection_id}")
def delete_collection(
    collection_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """仅删除专题分组与多对多关联行，绝不删除任何原论文与笔记。"""
    col = _get_owned_collection(db, user.id, collection_id)
    unlinked = (
        db.query(CollectionPaper)
        .filter(CollectionPaper.collection_id == col.id)
        .delete(synchronize_session=False)
    )
    db.delete(col)
    db.commit()
    return {"ok": True, "id": collection_id, "unlinked_papers": int(unlinked or 0)}


@router.post("/{collection_id}/papers")
def mutate_collection_papers(
    collection_id: int,
    req: CollectionPapersReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    col = _get_owned_collection(db, user.id, collection_id)
    valid_pids = _filter_owned_paper_ids(db, user.id, req.paper_ids)

    if req.mode == "add":
        existing = {
            int(r[0])
            for r in db.query(CollectionPaper.paper_id)
            .filter(CollectionPaper.collection_id == col.id)
            .all()
        }
        for pid in valid_pids:
            if pid not in existing:
                db.add(CollectionPaper(collection_id=col.id, paper_id=pid))
    elif req.mode == "remove":
        if valid_pids:
            db.query(CollectionPaper).filter(
                CollectionPaper.collection_id == col.id,
                CollectionPaper.paper_id.in_(valid_pids),
            ).delete(synchronize_session=False)
    else:  # replace
        db.query(CollectionPaper).filter(
            CollectionPaper.collection_id == col.id
        ).delete(synchronize_session=False)
        for pid in valid_pids:
            db.add(CollectionPaper(collection_id=col.id, paper_id=pid))

    db.commit()
    db.refresh(col)
    return _build_collection_dicts(db, [col])[0]
