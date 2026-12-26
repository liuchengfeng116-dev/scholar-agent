"""模块一 API：PDF 文献上传、语义去重决策、细粒度结构查询与 CRUD。"""

from __future__ import annotations

import hashlib
import re
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session, defer

from app.api.collections import link_papers_to_collection, unlink_papers_from_collection
from app.api.deps import get_current_user
from app.core.config import settings
from app.db.models import (
    Block,
    CitationGraph,
    Collection,
    CollectionPaper,
    Conversation,
    DuplicateRecord,
    Paper,
    Reference,
    Section,
    Translation,
    User,
)
from app.db.session import SessionLocal, get_db
from app.dedup import service as dedup_svc
from app.llm import client as llm
from app.parsing.detector import inspect_pdf
from app.parsing.pipeline import get_paper_lock, parse_paper, release_paper_lock
from app.parsing.structure import canonicalize_paper_title, clean_venue_name
from app.rag.chunker import refresh_meta_chunk
from app.tasks import runner

router = APIRouter(prefix="/papers", tags=["文献管理与解析"])

MAX_UPLOAD_BYTES = 100 * 1024 * 1024  # 单文件最大 100 MB
MAX_BATCH_FILES = 20

_LIST_STATS_KEYS = (
    "sections",
    "blocks",
    "tables",
    "figures",
    "formulas",
    "references",
    "has_appendix",
    "read_status",
    "starred",
    "last_page",
    "meta_locked",
    "repro_score",
    "repro_grade",
    "parse_mode",
    "layout_columns",
)

# 删除文献时清理向量索引的可选回调（阶段3注册）
_delete_index_hook = None


def register_delete_index_hook(fn) -> None:
    global _delete_index_hook
    _delete_index_hook = fn


def _sanitize_pdf_filename(filename: str) -> str:
    """跨平台安全文件名清洗：去除路径段、非法字符并确保 .pdf 后缀。"""
    raw = (filename or "paper.pdf").replace("\\", "/")
    base = raw.rsplit("/", 1)[-1].strip()
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", base).strip(" .")
    if not base:
        base = "paper.pdf"
    if not base.lower().endswith(".pdf"):
        base = f"{base}.pdf"
    stem = base[:-4][:120] or "paper"
    return f"{stem}.pdf"


class PaperUpdateReq(BaseModel):
    title: str | None = None
    authors: list[dict | str] | None = None
    venue: str | None = None
    year: int | None = None
    arxiv_id: str | None = None
    doi: str | None = None
    github_url: str | None = None
    abstract: str | None = None
    tags: list[str] | None = None
    note: str | None = None
    read_status: str | None = None  # unread | reading | done
    starred: bool | None = None


class DedupDecisionReq(BaseModel):
    decision: str  # keep_existing | overwrite | keep_both


class BatchPapersReq(BaseModel):
    action: str  # add_tags | remove_tags | delete | reparse | set_read_status | set_starred | add_to_collection | remove_from_collection
    paper_ids: list[int] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    read_status: str | None = None
    starred: bool | None = None
    collection_id: int | None = None


class CompareMatrixReq(BaseModel):
    paper_ids: list[int] = Field(default_factory=list)
    dimensions: list[str] = Field(
        default_factory=lambda: ["核心研究问题", "核心方法与架构", "数据集与实验指标", "主要局限性"]
    )


def _slim_stats(raw_stats: dict | None, *, translated_count: int | None = None) -> dict:
    """列表接口 stats 白名单瘦身：剥离 region_explanations / quick_summary 等数万字节大对象。"""
    src = raw_stats or {}
    out = {k: src[k] for k in _LIST_STATS_KEYS if k in src}
    if translated_count is not None:
        out["translated_count"] = translated_count
    return out


def _paper_dict(
    p: Paper,
    dup: DuplicateRecord | None = None,
    existing: Paper | None = None,
    *,
    lite: bool = False,
    translated_count: int | None = None,
    collection_ids: list[int] | None = None,
) -> dict:
    raw_stats = p.stats or {}
    stats_out = _slim_stats(raw_stats, translated_count=translated_count) if lite else dict(raw_stats)
    if not lite and translated_count is not None:
        stats_out["translated_count"] = translated_count
    abs_text = p.abstract or ""
    if lite and len(abs_text) > 420:
        abs_text = abs_text[:417].rstrip() + "…"
    d = {
        "id": p.id,
        "title": p.title or p.filename,
        "filename": p.filename,
        "authors": p.authors or [],
        "affiliations": [] if lite else (p.affiliations or []),
        "abstract": abs_text,
        "keywords": p.keywords or [],
        "arxiv_id": p.arxiv_id or "",
        "version": p.version or "",
        "year": p.year,
        "pub_date": p.pub_date or "",
        "venue": p.venue or "",
        "doi": p.doi or "",
        "github_url": p.github_url or "",
        "tags": p.tags or [],
        "note": p.note or "",
        "file_size": p.file_size or 0,
        "page_count": p.page_count,
        "has_text_layer": p.has_text_layer,
        "doc_type": p.doc_type,
        "source": p.source,
        "status": p.status,
        "progress": p.progress,
        "status_msg": p.status_msg,
        "stats": stats_out,
        "read_status": raw_stats.get("read_status", "unread"),
        "starred": bool(raw_stats.get("starred", False)),
        "translated_count": translated_count if translated_count is not None else int(raw_stats.get("translated_count", 0) or 0),
        "collection_ids": list(collection_ids or []),
        "created_at": p.created_at.isoformat() if p.created_at else None,
    }
    if dup:
        d["duplicate"] = {
            "id": dup.id,
            "existing_paper_id": dup.existing_paper_id,
            "existing_title": existing.title if existing else "",
            "existing_version": existing.version if existing else "",
            "existing_pub_date": existing.pub_date if existing else "",
            "existing_github_url": existing.github_url if existing else "",
            "existing_repro_score": (existing.stats or {}).get("repro_score") if existing else None,
            "existing_filename": existing.filename if existing else "",
            "existing_page_count": existing.page_count if existing else 0,
            "existing_file_size": existing.file_size if existing else 0,
            "same_file_hash": bool(existing and p.file_hash and existing.file_hash == p.file_hash),
            "text_similarity": dup.text_similarity,
            "semantic_similarity": dup.semantic_similarity,
            "suggestion": dup.suggestion,
            "suggestion_reason": dup.suggestion_reason,
            "diff_summary": dup.diff_summary,
            "diff_detail": (p.stats or {}).get("dedup_diff") or None,
            "decision": dup.decision,
        }
    return d


def _cleanup_paper_references(db: Session, user_id: int, deleted_ids: set[int]) -> None:
    """删除文献时同步清理跨表悬挂引用与关联的待去重死锁状态。"""
    if not deleted_ids:
        return

    # 1. 若删除的是去重记录中的已有原文献，解除对应 new_paper 的 duplicate_pending 死锁
    orphan_dups = (
        db.query(DuplicateRecord)
        .filter(DuplicateRecord.existing_paper_id.in_(deleted_ids))
        .all()
    )
    orphan_new_ids = {d.new_paper_id for d in orphan_dups if d.new_paper_id not in deleted_ids}
    if orphan_new_ids:
        for np in db.query(Paper).filter(Paper.id.in_(orphan_new_ids), Paper.status == "duplicate_pending").all():
            np.status = "failed"
            np.status_msg = "原比对文献已删除，点击「重新解析」即可直接入库"

    db.query(DuplicateRecord).filter(
        (DuplicateRecord.new_paper_id.in_(deleted_ids)) | (DuplicateRecord.existing_paper_id.in_(deleted_ids))
    ).delete(synchronize_session=False)

    # 1.5. 清理研究专题多对多关联行
    db.query(CollectionPaper).filter(
        CollectionPaper.paper_id.in_(deleted_ids)
    ).delete(synchronize_session=False)

    # 2. 清理参考文献内部匹配外链
    db.query(Reference).filter(Reference.matched_paper_id.in_(deleted_ids)).update(
        {Reference.matched_paper_id: None}, synchronize_session=False
    )

    # 3. 清理对话与引用图谱 JSON 中的已删文献 ID
    for conv in db.query(Conversation).filter(Conversation.user_id == user_id).all():
        pids = conv.paper_ids or []
        cleaned = [x for x in pids if x not in deleted_ids]
        if len(cleaned) != len(pids):
            conv.paper_ids = cleaned

    for g in db.query(CitationGraph).filter(CitationGraph.user_id == user_id).all():
        pids = g.paper_ids or []
        cleaned = [x for x in pids if x not in deleted_ids]
        data = dict(g.data or {})
        raw_nodes = data.get("nodes") or []
        raw_edges = data.get("edges") or []
        new_nodes = [n for n in raw_nodes if n.get("id") not in deleted_ids]
        new_edges = [
            e for e in raw_edges if e.get("source") not in deleted_ids and e.get("target") not in deleted_ids
        ]
        if len(cleaned) != len(pids) or len(new_nodes) != len(raw_nodes) or len(new_edges) != len(raw_edges):
            g.paper_ids = cleaned
            if raw_nodes:
                data["nodes"] = new_nodes
                data["edges"] = new_edges
                metrics = dict(data.get("metrics") or {})
                metrics["node_count"] = len(new_nodes)
                metrics["edge_count"] = sum(1 for e in new_edges if e.get("kind") == "cites")
                metrics["coupling_count"] = sum(1 for e in new_edges if e.get("kind") == "coupling")
                metrics["semantic_count"] = sum(1 for e in new_edges if e.get("kind") == "semantic")
                for k_arr in ("keystone_ids", "bridge_ids", "derivative_ids", "peripheral_ids", "main_path_ids"):
                    if k_arr in metrics and isinstance(metrics[k_arr], list):
                        metrics[k_arr] = [x for x in metrics[k_arr] if x not in deleted_ids]
                if isinstance(data.get("main_path"), dict):
                    mp = dict(data["main_path"])
                    mp["main_path_ids"] = [x for x in (mp.get("main_path_ids") or []) if x not in deleted_ids]
                    mp["main_path_edges"] = [
                        e for e in (mp.get("main_path_edges") or [])
                        if e.get("source") not in deleted_ids and e.get("target") not in deleted_ids
                    ]
                    data["main_path"] = mp
                    metrics["main_path_length"] = len(mp["main_path_ids"])
                if isinstance(data.get("structural_holes"), list):
                    data["structural_holes"] = [
                        h for h in data["structural_holes"]
                        if h.get("paper_a") not in deleted_ids and h.get("paper_b") not in deleted_ids
                    ]
                if isinstance(data.get("co_citations"), list):
                    data["co_citations"] = [
                        cc for cc in data["co_citations"]
                        if cc.get("source") not in deleted_ids and cc.get("target") not in deleted_ids
                    ]
                if isinstance(data.get("reading_roadmap"), list):
                    data["reading_roadmap"] = [
                        {**st, "paper_ids": [x for x in (st.get("paper_ids") or []) if x not in deleted_ids]}
                        for st in data["reading_roadmap"]
                    ]
                data["metrics"] = metrics
                g.data = data
                from sqlalchemy.orm.attributes import flag_modified

                flag_modified(g, "data")


def _invalidate_reader_cache(pdir: Path) -> None:
    try:
        from app.api.reader import invalidate_fig_bbox_cache

        invalidate_fig_bbox_cache(str(pdir))
    except Exception:  # noqa: BLE001
        pass


def submit_parse_task(paper_id: int, user_id: int) -> int:
    def _job(task_id: int) -> dict:
        return parse_paper(
            paper_id,
            progress_cb=lambda pct, msg: runner.update_task(task_id, progress=pct, message=msg),
        )

    return runner.submit("parse_paper", user_id, _job, payload={"paper_id": paper_id})


def ingest_pdf_bytes(
    db: Session,
    user_id: int,
    filename: str,
    raw: bytes,
    *,
    source: str = "upload",
    skip_dedup: bool = False,
    auto_parse: bool = True,
    initial_meta: dict | None = None,
    collection_id: int | None = None,
) -> tuple[dict, int | None]:
    """统一入库入口（本地上传与在线搜索/推荐导入共用）：先校验 PDF 合法性，再原子落库与去重。"""
    safe_name = _sanitize_pdf_filename(filename)
    if not raw:
        raise HTTPException(status_code=400, detail=f"文件为空: {safe_name}")
    if len(raw) > MAX_UPLOAD_BYTES:
        mb = len(raw) / (1024 * 1024)
        raise HTTPException(status_code=400, detail=f"文件过大 ({mb:.1f} MB)，单文件上限为 100 MB: {safe_name}")
    if not raw[:8].lstrip().startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail=f"文件内容不是合法 PDF（缺少 %PDF 文件头）: {safe_name}")

    # 先在临时文件中探测 PDF 完整性，失败时绝不产生数据库脏记录与孤儿目录
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tf:
            tf.write(raw)
            tmp_path = Path(tf.name)
        prof = inspect_pdf(tmp_path, safe_name)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"PDF 文件损坏或无法打开 ({safe_name}): {e}") from e
    finally:
        if tmp_path and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    sha = hashlib.sha256(raw).hexdigest()
    meta = initial_meta or {}
    init_title = canonicalize_paper_title(str(meta.get("title") or "")) or Path(safe_name).stem
    init_authors: list[dict] = []
    raw_authors = meta.get("authors")
    if isinstance(raw_authors, str):
        for name in re.split(r"[,，;\n]+|\s+and\s+", raw_authors):
            clean = name.strip()
            if clean and len(clean) >= 2:
                init_authors.append({"name": clean, "affiliations": []})
    elif isinstance(raw_authors, list):
        for a in raw_authors:
            if isinstance(a, dict) and str(a.get("name") or "").strip():
                init_authors.append(a)
            elif isinstance(a, str) and a.strip():
                init_authors.append({"name": a.strip(), "affiliations": []})

    init_year = meta.get("year") if isinstance(meta.get("year"), int) else None
    init_venue = clean_venue_name(str(meta.get("venue") or ""), init_year)

    paper = Paper(
        owner_id=user_id,
        filename=safe_name,
        title=init_title[:480],
        authors=init_authors,
        abstract=str(meta.get("abstract") or "")[:4000],
        year=init_year,
        venue=init_venue[:240],
        doi=str(meta.get("doi") or "")[:128],
        arxiv_id=str(meta.get("arxiv_id") or prof.arxiv_id or "")[:32],
        version=prof.version or "",
        pub_date=prof.pub_date or "",
        github_url=str(meta.get("github_url") or "")[:256],
        file_hash=sha,
        file_size=len(raw),
        page_count=prof.page_count,
        has_text_layer=prof.has_text_layer,
        doc_type=prof.doc_type,
        source=source,
        status="uploaded",
        status_msg="已接收，准备去重检测",
    )
    db.add(paper)
    db.commit()
    db.refresh(paper)

    pdir = settings.data_path / "papers" / str(paper.id)
    pdir.mkdir(parents=True, exist_ok=True)
    pdf_path = pdir / safe_name
    pdf_path.write_bytes(raw)
    paper.file_path = str(pdf_path)
    db.commit()

    # 若指定了研究专题，幂等挂入（严格校验归属，防越权）
    assigned_cids: list[int] = []
    if collection_id is not None and link_papers_to_collection(db, user_id, collection_id, [paper.id]):
        assigned_cids = [collection_id]

    # 语义去重检测（含 O(1) SHA-256 秒判）
    if not skip_dedup:
        dup = dedup_svc.detect_duplicate(db, user_id, paper, pdf_path)
        if dup:
            existing = db.get(Paper, dup.existing_paper_id)
            return _paper_dict(paper, dup, existing, lite=True, collection_ids=assigned_cids), None

    task_id = submit_parse_task(paper.id, user_id) if auto_parse else None
    db.refresh(paper)
    return _paper_dict(paper, lite=True, collection_ids=assigned_cids), task_id


@router.post("/upload")
def upload_papers(
    files: list[UploadFile] = File(...),
    skip_dedup: bool = Query(default=False),
    auto_parse: bool = Query(default=True),
    collection_id: int | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """支持单篇/批量 PDF 上传（线程池非阻塞执行），单文件容错并返回成功与失败清单。"""
    if not files:
        raise HTTPException(status_code=400, detail="请选择至少一个 PDF 文件")
    if len(files) > MAX_BATCH_FILES:
        raise HTTPException(status_code=400, detail=f"单次最多批量上传 {MAX_BATCH_FILES} 篇 PDF")

    if collection_id is not None:
        own_col = (
            db.query(Collection.id)
            .filter(Collection.id == collection_id, Collection.user_id == user.id)
            .first()
        )
        if not own_col:
            raise HTTPException(status_code=404, detail="目标研究专题不存在或无权访问")

    results = []
    failed = []
    for f in files:
        fname = f.filename or "paper.pdf"
        if not fname.lower().endswith(".pdf"):
            failed.append({"filename": fname, "reason": "仅支持 PDF 格式文件"})
            continue
        raw = f.file.read(MAX_UPLOAD_BYTES + 1)
        if not raw:
            failed.append({"filename": fname, "reason": "文件内容为空"})
            continue
        if len(raw) > MAX_UPLOAD_BYTES:
            failed.append({"filename": fname, "reason": "文件超过 100 MB 大小限制"})
            continue
        try:
            pdict, task_id = ingest_pdf_bytes(
                db,
                user.id,
                fname,
                raw,
                skip_dedup=skip_dedup,
                auto_parse=auto_parse,
                collection_id=collection_id,
            )
            results.append({"paper": pdict, "task_id": task_id})
        except HTTPException as exc:
            failed.append({"filename": fname, "reason": str(exc.detail)})
        except Exception as exc:  # noqa: BLE001
            failed.append({"filename": fname, "reason": f"上传失败: {exc}"})

    if not results and failed:
        raise HTTPException(status_code=400, detail=failed[0]["reason"])
    return {"items": results, "failed": failed}


@router.post("/{paper_id}/dedup-decision")
def resolve_duplicate(
    paper_id: int,
    req: DedupDecisionReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """处理语义去重预警：保留现有版本(keep_existing) / 覆盖更新(overwrite) / 两者都保留(keep_both)。"""
    if req.decision not in ("keep_existing", "overwrite", "keep_both"):
        raise HTTPException(status_code=400, detail="decision 必须为 keep_existing / overwrite / keep_both")

    new_paper = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not new_paper:
        raise HTTPException(status_code=404, detail="文献不存在")

    dup = (
        db.query(DuplicateRecord)
        .filter(DuplicateRecord.new_paper_id == paper_id, DuplicateRecord.decision == "pending")
        .first()
    )
    if not dup:
        raise HTTPException(status_code=400, detail="该文献没有待处理的去重记录")

    existing = db.get(Paper, dup.existing_paper_id)
    if req.decision == "keep_existing":
        existing_id = dup.existing_paper_id
        pdir = settings.data_path / "papers" / str(new_paper.id)
        db.delete(dup)
        db.delete(new_paper)
        db.commit()
        shutil.rmtree(pdir, ignore_errors=True)
        _invalidate_reader_cache(pdir)
        release_paper_lock(paper_id)
        return {"action": "keep_existing", "paper_id": existing_id, "task_id": None}

    if req.decision == "overwrite":
        if not existing:
            raise HTTPException(status_code=404, detail="目标已有文献已被删除，请改选「两者都保留」以直接入库")
        with get_paper_lock(existing.id):
            old_dir = settings.data_path / "papers" / str(existing.id)
            old_dir.mkdir(parents=True, exist_ok=True)
            old_pdf = Path(existing.file_path) if existing.file_path else None
            target_pdf = old_dir / new_paper.filename
            shutil.copy2(new_paper.file_path, target_pdf)
            # 若新旧文件名不同，清理旧 PDF 与旧切图缓存避免孤儿文件堆积
            if old_pdf and old_pdf.exists() and old_pdf.resolve() != target_pdf.resolve():
                old_pdf.unlink(missing_ok=True)
            shutil.rmtree(old_dir / "assets", ignore_errors=True)
            _invalidate_reader_cache(old_dir)

            keep_user_stats = {
                k: (existing.stats or {})[k]
                for k in ("read_status", "starred", "meta_locked")
                if k in (existing.stats or {})
            }
            existing.filename = new_paper.filename
            existing.file_path = str(target_pdf)
            existing.file_hash = new_paper.file_hash
            existing.file_size = new_paper.file_size
            existing.page_count = new_paper.page_count
            existing.has_text_layer = new_paper.has_text_layer
            existing.doc_type = new_paper.doc_type
            existing.arxiv_id = new_paper.arxiv_id or existing.arxiv_id
            existing.version = new_paper.version or existing.version
            existing.pub_date = new_paper.pub_date or existing.pub_date
            existing.fingerprint = new_paper.fingerprint or existing.fingerprint
            existing.stats = keep_user_stats
            existing.status = "uploaded"
            existing.progress = 1.0
            existing.status_msg = "已按用户决策覆盖为新版本，准备重新解析"

            new_dir = settings.data_path / "papers" / str(new_paper.id)
            db.delete(dup)
            db.delete(new_paper)
            db.commit()
            shutil.rmtree(new_dir, ignore_errors=True)
            _invalidate_reader_cache(new_dir)
            release_paper_lock(paper_id)
            if _delete_index_hook:
                _delete_index_hook(existing.id)
            tid = submit_parse_task(existing.id, user.id)
            return {"action": "overwrite", "paper_id": existing.id, "task_id": tid}

    # keep_both
    dup.decision = "keep_both"
    new_paper.status = "uploaded"
    new_paper.progress = 1.0
    new_paper.status_msg = "用户选择保留双版本，正在解析"
    db.commit()
    tid = submit_parse_task(new_paper.id, user.id)
    return {"action": "keep_both", "paper_id": new_paper.id, "task_id": tid}


@router.get("")
def list_papers(
    q: str = Query(default=""),
    tag: str = Query(default=""),
    status: str = Query(default=""),
    collection_id: int | None = Query(default=None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    # 延迟加载大字段 fingerprint，避免列表查询反序列化全库 MinHash 签名
    query = db.query(Paper).options(defer(Paper.fingerprint)).filter(Paper.owner_id == user.id)
    if collection_id is not None:
        own_col = (
            db.query(Collection.id)
            .filter(Collection.id == collection_id, Collection.user_id == user.id)
            .first()
        )
        if not own_col:
            raise HTTPException(status_code=404, detail="研究专题不存在或无权访问")
        scope_pids = [
            int(r[0])
            for r in db.query(CollectionPaper.paper_id)
            .filter(CollectionPaper.collection_id == collection_id)
            .all()
        ]
        if not scope_pids:
            return []
        query = query.filter(Paper.id.in_(scope_pids))
    if status:
        query = query.filter(Paper.status == status)
    rows = query.order_by(Paper.id.desc()).all()

    # 批量预加载 pending 去重记录、各文献已译段数与所属研究专题，零 N+1 查询
    row_ids = [p.id for p in rows]
    dup_by_new: dict[int, DuplicateRecord] = {}
    existing_map: dict[int, Paper] = {}
    tr_counts: dict[int, int] = {}
    col_ids_by_paper: dict[int, list[int]] = {}
    if row_ids:
        dups = (
            db.query(DuplicateRecord)
            .filter(DuplicateRecord.new_paper_id.in_(row_ids), DuplicateRecord.decision == "pending")
            .all()
        )
        for d in dups:
            dup_by_new[d.new_paper_id] = d
        ex_ids = list({d.existing_paper_id for d in dups if d.existing_paper_id})
        if ex_ids:
            for ep in db.query(Paper).options(defer(Paper.fingerprint)).filter(Paper.id.in_(ex_ids)).all():
                existing_map[ep.id] = ep

        for pid, cnt in (
            db.query(Translation.paper_id, func.count(Translation.id))
            .filter(Translation.paper_id.in_(row_ids))
            .group_by(Translation.paper_id)
            .all()
        ):
            tr_counts[pid] = int(cnt)

        for cid, pid in (
            db.query(CollectionPaper.collection_id, CollectionPaper.paper_id)
            .join(Collection, Collection.id == CollectionPaper.collection_id)
            .filter(Collection.user_id == user.id, CollectionPaper.paper_id.in_(row_ids))
            .all()
        ):
            col_ids_by_paper.setdefault(int(pid), []).append(int(cid))

    out = []
    for p in rows:
        if q:
            ql = q.lower()
            authors_str = " ".join(
                (a.get("name", "") if isinstance(a, dict) else str(a)) for a in (p.authors or [])
            )
            hay = f"{p.title} {authors_str} {p.venue} {p.filename} {p.abstract} {p.arxiv_id} {p.doi} {p.note}".lower()
            if ql not in hay:
                continue
        if tag and tag not in (p.tags or []):
            continue
        dup = dup_by_new.get(p.id)
        existing = existing_map.get(dup.existing_paper_id) if dup else None
        out.append(
            _paper_dict(
                p,
                dup,
                existing,
                lite=True,
                translated_count=tr_counts.get(p.id, 0),
                collection_ids=col_ids_by_paper.get(p.id, []),
            )
        )
    return out


@router.post("/batch")
def batch_papers_action(
    req: BatchPapersReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """文献库批量操作：打/删标签、标记阅读状态/星标、重新解析或安全删除。"""
    if not req.paper_ids:
        raise HTTPException(status_code=400, detail="请先勾选至少一篇文献")
    targets = (
        db.query(Paper)
        .filter(Paper.owner_id == user.id, Paper.id.in_(req.paper_ids))
        .all()
    )
    affected = 0
    if req.action == "add_tags":
        clean_tags = [t.strip() for t in req.tags if t.strip()]
        for p in targets:
            merged = list(dict.fromkeys([*(p.tags or []), *clean_tags]))
            p.tags = merged
            affected += 1
        db.commit()
    elif req.action == "remove_tags":
        rm = {t.strip() for t in req.tags if t.strip()}
        for p in targets:
            p.tags = [t for t in (p.tags or []) if t not in rm]
            affected += 1
        db.commit()
    elif req.action == "set_read_status":
        rs = (req.read_status or "").strip()
        if rs not in ("unread", "reading", "done"):
            raise HTTPException(status_code=400, detail="read_status 必须为 unread / reading / done")
        for p in targets:
            st = dict(p.stats or {})
            st["read_status"] = rs
            p.stats = st
            affected += 1
        db.commit()
    elif req.action == "set_starred":
        flag = bool(req.starred)
        for p in targets:
            st = dict(p.stats or {})
            st["starred"] = flag
            p.stats = st
            affected += 1
        db.commit()
    elif req.action == "reparse":
        to_parse: list[int] = []
        for p in targets:
            if p.status in ("parsing", "indexing"):
                continue
            p.status = "uploaded"
            p.progress = 1.0
            p.status_msg = "已重新排队，准备解析"
            to_parse.append(p.id)
            affected += 1
        db.commit()
        for pid in to_parse:
            submit_parse_task(pid, user.id)
    elif req.action == "add_to_collection":
        if req.collection_id is None:
            raise HTTPException(status_code=400, detail="请指定目标研究专题 collection_id")
        col_ok = link_papers_to_collection(db, user.id, req.collection_id, [p.id for p in targets])
        if not col_ok:
            raise HTTPException(status_code=404, detail="目标研究专题不存在或无权访问")
        affected = len(targets)
    elif req.action == "remove_from_collection":
        if req.collection_id is None:
            raise HTTPException(status_code=400, detail="请指定研究专题 collection_id")
        own_col = (
            db.query(Collection.id)
            .filter(Collection.id == req.collection_id, Collection.user_id == user.id)
            .first()
        )
        if not own_col:
            raise HTTPException(status_code=404, detail="目标研究专题不存在或无权访问")
        affected = unlink_papers_from_collection(db, user.id, req.collection_id, [p.id for p in targets])
    elif req.action == "delete":
        del_ids = {p.id for p in targets}
        _cleanup_paper_references(db, user.id, del_ids)
        for p in targets:
            db.delete(p)
            affected += 1
        db.commit()
        # 事务提交成功后再安全清理磁盘与向量索引
        for pid in del_ids:
            with get_paper_lock(pid):
                pdir = settings.data_path / "papers" / str(pid)
                if _delete_index_hook:
                    _delete_index_hook(pid)
                shutil.rmtree(pdir, ignore_errors=True)
                _invalidate_reader_cache(pdir)
            release_paper_lock(pid)
    else:
        raise HTTPException(status_code=400, detail=f"不支持的批量操作: {req.action}")
    return {"ok": True, "action": req.action, "affected": affected}


@router.post("/compare-matrix")
def build_compare_matrix(
    req: CompareMatrixReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """多论文结构化横向对比矩阵（支持自定义维度、每格带页码溯源、输出 LaTeX 三线表与 CSV）。"""
    pids = list(dict.fromkeys(req.paper_ids))[:8]
    if len(pids) < 2:
        raise HTTPException(status_code=400, detail="请至少选择 2 篇已就绪论文生成对比矩阵")
    dims = [d.strip() for d in (req.dimensions or []) if d.strip()][:7]
    if not dims:
        dims = ["核心研究问题", "核心方法与架构", "数据集与实验指标", "主要局限性"]

    papers = (
        db.query(Paper)
        .filter(Paper.owner_id == user.id, Paper.id.in_(pids), Paper.status == "ready")
        .all()
    )
    by_id = {p.id: p for p in papers}
    ordered = [by_id[pid] for pid in pids if pid in by_id]
    if len(ordered) < 2:
        raise HTTPException(status_code=400, detail="所选论文中已解析完成的数量不足 2 篇")

    def _extract_one(p: Paper) -> dict:
        with SessionLocal() as sdb:
            blks = (
                sdb.query(Block)
                .filter(Block.paper_id == p.id)
                .order_by(Block.page.asc(), Block.order.asc())
                .limit(36)
                .all()
            )
            excerpts = "\n".join(
                f"[p.{b.page}] {(b.content or '')[:360]}"
                for b in blks
                if b.content and "\ufffd" not in b.content
            )[:4200]
        prompt = (
            "你是严谨的顶会综述专家。请严格基于下面论文摘要与正文节选，按给定维度提炼横向对比表单元格内容。\n"
            "要求：每项用简洁专业的简体中文（<=55字），优先保留精确数字/模型名/基准名；若原文未提及写“原文未明确说明”；"
            "同时标出最关键依据所在页码 page（整数）。\n"
            f"论文标题：{p.title or p.filename} ({p.year or '?'})\n"
            f"摘要：{(p.abstract or '')[:900]}\n"
            f"正文节选：\n{excerpts}\n\n"
            f"需要提取的维度列表：{dims}\n"
            '严格返回 JSON：{"cells": {"维度名": {"value": "简明总结", "page": 1}}}'
        )
        try:
            with llm.caller_scope("LiteratureMatrix"):
                res = llm.chat_json(prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
            cells_raw = res.get("cells") or {}
        except Exception:  # noqa: BLE001
            cells_raw = {}
        cells: dict[str, dict] = {}
        for d in dims:
            raw_c = cells_raw.get(d)
            if isinstance(raw_c, dict):
                cells[d] = {
                    "value": str(raw_c.get("value") or "原文未明确说明").strip(),
                    "page": max(1, int(raw_c.get("page") or 1)),
                }
            elif isinstance(raw_c, str):
                cells[d] = {"value": raw_c.strip(), "page": 1}
            else:
                cells[d] = {"value": "原文未明确说明", "page": 1}
        return {
            "paper_id": p.id,
            "title": p.title or p.filename,
            "year": p.year,
            "venue": p.venue or "",
            "cells": cells,
        }

    with ThreadPoolExecutor(max_workers=min(4, len(ordered))) as pool:
        rows = list(pool.map(_extract_one, ordered))

    def _esc_tex(s: str) -> str:
        for ch, rep in (("\\", "\\textbackslash{}"), ("&", "\\&"), ("%", "\\%"), ("$", "\\$"), ("#", "\\#"), ("_", "\\_")):
            s = s.replace(ch, rep)
        return s

    cols_spec = "l" + "p{3.4cm}" * len(dims)
    tex_lines = [
        "\\begin{table*}[htbp]",
        "\\centering",
        "\\caption{Multi-Paper Structured Comparison Matrix}",
        f"\\begin{{tabular}}{{{cols_spec}}}",
        "\\toprule",
        "Paper & " + " & ".join(_esc_tex(d) for d in dims) + " \\\\",
        "\\midrule",
    ]
    csv_lines = ['"Paper","Year",' + ",".join(f'"{d.replace(chr(34), chr(39))}"' for d in dims)]
    for r in rows:
        short_t = (r["title"] or "")[:36]
        tex_cells = [_esc_tex(f"{short_t} ({r['year'] or '?'})")]
        csv_cells = [f'"{short_t.replace(chr(34), chr(39))}"', f'"{r["year"] or ""}"']
        for d in dims:
            v = r["cells"][d]["value"]
            tex_cells.append(_esc_tex(v))
            csv_cells.append('"' + v.replace('"', "'").replace("\n", " ") + '"')
        tex_lines.append(" & ".join(tex_cells) + " \\\\")
        csv_lines.append(",".join(csv_cells))
    tex_lines.extend(["\\bottomrule", "\\end{tabular}", "\\end{table*}"])

    return {
        "dimensions": dims,
        "rows": rows,
        "latex_table": "\n".join(tex_lines),
        "csv_text": "\n".join(csv_lines),
    }


@router.get("/{paper_id}")
def get_paper(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    dup = (
        db.query(DuplicateRecord)
        .filter(DuplicateRecord.new_paper_id == p.id, DuplicateRecord.decision == "pending")
        .first()
    )
    existing = db.get(Paper, dup.existing_paper_id) if dup else None
    return _paper_dict(p, dup, existing)


@router.patch("/{paper_id}")
def update_paper(
    paper_id: int,
    req: PaperUpdateReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    bib_changed = False
    for field in ("title", "venue", "year", "arxiv_id", "doi", "github_url", "abstract"):
        val = getattr(req, field)
        if val is not None:
            if isinstance(val, str):
                val = val.strip()
            setattr(p, field, val)
            bib_changed = True

    if req.authors is not None:
        norm_authors: list[dict] = []
        for a in req.authors:
            if isinstance(a, dict) and str(a.get("name") or "").strip():
                norm_authors.append(
                    {
                        "name": str(a.get("name")).strip(),
                        "affiliations": a.get("affiliations") or [],
                        "email": a.get("email") or "",
                    }
                )
            elif isinstance(a, str) and a.strip():
                norm_authors.append({"name": a.strip(), "affiliations": []})
        p.authors = norm_authors
        bib_changed = True

    if req.tags is not None:
        p.tags = list(dict.fromkeys([t.strip() for t in req.tags if t.strip()]))
    if req.note is not None:
        p.note = req.note

    stats = dict(p.stats or {})
    stats_changed = False
    if req.read_status is not None:
        if req.read_status not in ("unread", "reading", "done"):
            raise HTTPException(status_code=400, detail="read_status 必须为 unread / reading / done")
        stats["read_status"] = req.read_status
        stats_changed = True
    if req.starred is not None:
        stats["starred"] = bool(req.starred)
        stats_changed = True
    if bib_changed:
        stats["meta_locked"] = True
        stats_changed = True
    if stats_changed:
        p.stats = stats

    db.commit()
    db.refresh(p)
    if bib_changed and p.status == "ready":
        try:
            refresh_meta_chunk(db, p)
        except Exception:  # noqa: BLE001
            pass
    tr_cnt = db.query(func.count(Translation.id)).filter(Translation.paper_id == p.id).scalar() or 0
    return _paper_dict(p, lite=True, translated_count=int(tr_cnt))


@router.post("/{paper_id}/enrich-metadata")
def enrich_paper_metadata(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """一键联网从 arXiv / Crossref / OpenAlex 补全缺失的作者、标准会议简称、年份、DOI、摘要与开源代码链接。"""
    from app.scout import service as scout_svc

    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    ext = scout_svc.enrich_paper_metadata_external(
        title=p.title or p.filename,
        arxiv_id=p.arxiv_id or "",
        doi=p.doi or "",
    )
    if not ext:
        raise HTTPException(status_code=404, detail="未在外部学术库检索到可匹配的权威元数据")

    updated: list[str] = []
    if ext.get("title") and (not p.title or p.title == Path(p.filename).stem or p.title.isupper()):
        p.title = ext["title"]
        updated.append("标题")
    if ext.get("authors") and len(ext["authors"]) > len(p.authors or []):
        p.authors = ext["authors"]
        updated.append("作者")
    if ext.get("year") and (not p.year or p.year > 2025):
        p.year = ext["year"]
        updated.append("年份")
    if ext.get("venue") and (not p.venue or len(p.venue) > 48 or "preprint" in p.venue.lower()):
        p.venue = ext["venue"]
        updated.append("期刊/会议")
    if ext.get("doi") and not p.doi:
        p.doi = ext["doi"]
        updated.append("DOI")
    if ext.get("arxiv_id") and not p.arxiv_id:
        p.arxiv_id = ext["arxiv_id"]
        updated.append("arXiv ID")
    if ext.get("github_url") and not p.github_url:
        p.github_url = ext["github_url"]
        updated.append("开源代码")
    if ext.get("abstract") and len(ext["abstract"]) > len(p.abstract or "") + 40:
        p.abstract = ext["abstract"]
        updated.append("摘要")

    if updated:
        st = dict(p.stats or {})
        st["meta_locked"] = True
        p.stats = st
        db.commit()
        db.refresh(p)
        if p.status == "ready":
            try:
                refresh_meta_chunk(db, p)
            except Exception:  # noqa: BLE001
                pass

    tr_cnt = db.query(func.count(Translation.id)).filter(Translation.paper_id == p.id).scalar() or 0
    return {
        "paper": _paper_dict(p, lite=True, translated_count=int(tr_cnt)),
        "updated_fields": updated,
        "source": ext.get("source") or "external",
    }


@router.post("/{paper_id}/reproducibility")
def evaluate_reproducibility_endpoint(
    paper_id: int,
    force: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """评估论文 GitHub 开源代码与实验披露度四维可复现性评分（0–100，结果缓存至 paper.stats）。"""
    from app.dedup.reproducibility import evaluate_paper_reproducibility

    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    report = evaluate_paper_reproducibility(db, p, force=force)
    return {
        "paper_id": p.id,
        "github_url": p.github_url or "",
        "reproducibility": report,
    }


@router.delete("/{paper_id}")
def delete_paper(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    pdir = settings.data_path / "papers" / str(p.id)
    with get_paper_lock(paper_id):
        _cleanup_paper_references(db, user.id, {p.id})
        db.delete(p)
        db.commit()
        if _delete_index_hook:
            _delete_index_hook(paper_id)
        shutil.rmtree(pdir, ignore_errors=True)
        _invalidate_reader_cache(pdir)
    release_paper_lock(paper_id)
    return {"ok": True}


@router.post("/{paper_id}/reparse")
def reparse_paper(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    if p.status in ("parsing", "indexing"):
        raise HTTPException(status_code=409, detail="该文献正在解析中，请稍候")
    p.status = "uploaded"
    p.progress = 1.0
    p.status_msg = "已重新排队，准备解析"
    db.commit()
    tid = submit_parse_task(p.id, user.id)
    return {"paper_id": p.id, "task_id": tid}


@router.get("/{paper_id}/structure")
def get_structure(
    paper_id: int,
    page_from: int = Query(default=1, ge=1),
    page_to: int | None = Query(default=None, ge=1),
    block_type: str = Query(default=""),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """获取细粒度解析结构：元数据、1-3级标题树、真实全量类型统计及按页/按类型分页加载的内容块。"""
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    # 始终返回全库真实的各类型块计数，彻底消除百页教材详情抽屉 Tab 计数与列表统计矛盾
    type_counts_rows = (
        db.query(Block.type, func.count(Block.id))
        .filter(Block.paper_id == paper_id)
        .group_by(Block.type)
        .all()
    )
    block_counts = {str(t): int(c) for t, c in type_counts_rows}

    secs = (
        db.query(Section)
        .filter(Section.paper_id == paper_id)
        .order_by(Section.order.asc())
        .all()
    )
    bq = db.query(Block).filter(Block.paper_id == paper_id, Block.page >= page_from)
    if page_to is not None:
        bq = bq.filter(Block.page <= page_to)
    elif p.page_count > 60 and not block_type:
        # 百页以上超长书籍默认返回前 20 页块；按 block_type 查询时跨全书按需分页加载
        bq = bq.filter(Block.page <= page_from + 19)
    if block_type:
        bq = bq.filter(Block.type == block_type)
    total_matched = bq.count() if (block_type or limit is not None) else 0
    bq = bq.order_by(Block.page.asc(), Block.order.asc())
    if offset:
        bq = bq.offset(offset)
    eff_limit = limit if limit is not None else (80 if (block_type and p.page_count > 60) else None)
    if eff_limit is not None:
        bq = bq.limit(eff_limit)
    blocks = bq.all()

    refs = (
        db.query(Reference)
        .filter(Reference.paper_id == paper_id)
        .order_by(Reference.idx.asc())
        .all()
    )

    tr_cnt = db.query(func.count(Translation.id)).filter(Translation.paper_id == paper_id).scalar() or 0
    return {
        "paper": _paper_dict(p, lite=False, translated_count=int(tr_cnt)),
        "block_counts": block_counts,
        "has_more": bool(eff_limit is not None and (offset + len(blocks)) < total_matched),
        "total_matched": total_matched if (block_type or limit is not None) else len(blocks),
        "sections": [
            {
                "id": s.id,
                "parent_id": s.parent_id,
                "level": s.level,
                "number": s.number,
                "title": s.title,
                "page": s.page,
                "kind": s.kind,
            }
            for s in secs
        ],
        "blocks": [
            {
                "id": b.id,
                "section_id": b.section_id,
                "type": b.type,
                "page": b.page,
                "bbox": b.bbox,
                "content": (b.content or "").replace("\ufffd", ""),
                "latex": (b.latex or "").replace("\ufffd", ""),
                "html": b.html,
                "image_url": f"/api/papers/{paper_id}/assets/{b.image_path}" if b.image_path else "",
            }
            for b in blocks
            if not (
                (b.content or b.latex)
                and ((b.content or b.latex).count("\ufffd") / max(1, len((b.content or b.latex).strip())) >= 0.15)
            )
        ],
        "references": [
            {
                "id": r.id,
                "idx": r.idx,
                "raw_text": r.raw_text,
                "title": r.title,
                "authors": r.authors,
                "year": r.year,
                "venue": r.venue,
                "doi": r.doi,
                "arxiv_id": r.arxiv_id,
                "page": r.page,
                "bbox": r.bbox,
                "cite_contexts": r.cite_contexts or [],
            }
            for r in refs
        ],
    }


@router.get("/{paper_id}/file")
def get_pdf_file(
    paper_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p or not p.file_path or not Path(p.file_path).exists():
        raise HTTPException(status_code=404, detail="PDF 文件不存在")
    return FileResponse(p.file_path, media_type="application/pdf", filename=p.filename)


@router.get("/{paper_id}/assets/{filename}")
def get_asset_file(
    paper_id: int,
    filename: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")
    safe = Path(filename).name
    asset = settings.data_path / "papers" / str(paper_id) / "assets" / safe
    if not asset.exists():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    return FileResponse(asset)


def parse_existing_local_pdf(user_id: int, pdf_path: Path) -> int:
    """辅助函数：供预置脚本直接导入本地 PDF 并解析。"""
    with SessionLocal() as db:
        raw = pdf_path.read_bytes()
        pdict, _ = ingest_pdf_bytes(db, user_id, pdf_path.name, raw, source="preset", skip_dedup=True)
        pid = pdict["id"]
    parse_paper(pid)
    return pid
