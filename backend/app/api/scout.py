"""模块四 API：论文自动检索下钻入库、引用含金量筛选、Sickle arXiv 追踪与个性化推荐。"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator
from rapidfuzz import fuzz
from sqlalchemy.orm import Session

from app.agents import memory as mem_svc
from app.api.collections import link_papers_to_collection
from app.api.deps import get_current_user
from app.api.papers import ingest_pdf_bytes
from app.db.models import Collection, Memory, Paper, Recommendation, Reference, User
from app.db.session import SessionLocal, get_db
from app.scout import frontier_engine, idea_engine
from app.scout import service as scout_svc
from app.tasks import runner

router = APIRouter(tags=["检索追踪与智能推荐"])


class FetchReq(BaseModel):
    queries: list[str] = Field(min_length=1, max_length=15)
    skip_dedup: bool = False


class ImportPaperItem(BaseModel):
    title: str = Field(min_length=1, max_length=500)
    authors: str = ""
    year: int | None = None
    venue: str = ""
    doi: str = ""
    arxiv_id: str = ""
    pdf_url: str = ""
    github_url: str = ""
    abstract: str = ""


class ImportItemsReq(BaseModel):
    items: list[ImportPaperItem] = Field(min_length=1, max_length=20)
    skip_dedup: bool = False
    collection_id: int | None = None


class IdeaGuideReq(BaseModel):
    idea: str = Field(min_length=4, max_length=2000)
    focus_direction: str = Field(default="", max_length=500)
    extension_history: list[str] = Field(default_factory=list, max_length=8)
    paper_ids: list[int] = Field(default_factory=list, max_length=6)
    target_venue: str = Field(default="", max_length=80)
    compute_budget: str = Field(default="", max_length=80)
    research_stage: str = Field(default="", max_length=80)
    force_refresh: bool = False

    @field_validator("idea")
    @classmethod
    def _validate_idea_not_blank(cls, v: str) -> str:
        clean = (v or "").strip()
        if len(clean) < 4:
            raise ValueError("研究想法至少需要 4 个有效字符")
        return clean

    @field_validator("extension_history")
    @classmethod
    def _trim_history_items(cls, items: list[str]) -> list[str]:
        return [str(x).strip()[:240] for x in (items or []) if str(x).strip()][:8]


class IdeaCritiqueReq(BaseModel):
    idea: str = Field(min_length=4, max_length=2000)
    refined_topic: str = Field(default="", max_length=300)
    problem_diagnosis: str = Field(default="", max_length=1200)
    innovation_hypotheses: list[dict] = Field(default_factory=list, max_length=5)
    experiment_plan: dict = Field(default_factory=dict)
    retrieved_papers: list[dict] = Field(default_factory=list, max_length=20)
    target_venue: str = Field(default="", max_length=80)
    compute_budget: str = Field(default="", max_length=80)

    @field_validator("idea")
    @classmethod
    def _validate_critique_idea(cls, v: str) -> str:
        clean = (v or "").strip()
        if len(clean) < 4:
            raise ValueError("研究想法至少需要 4 个有效字符")
        return clean


class IdeaRefreshDirReq(BaseModel):
    direction_title: str = Field(default="", max_length=200)
    search_query: str = Field(min_length=2, max_length=200)
    exclude_keys: list[str] = Field(default_factory=list, max_length=60)
    limit: int = Field(default=4, ge=1, le=8)

    @field_validator("search_query")
    @classmethod
    def _validate_sq(cls, v: str) -> str:
        clean = (v or "").strip()
        if len(clean) < 2:
            raise ValueError("检索式至少需要 2 个有效字符")
        return clean


class FetchRefsReq(BaseModel):
    paper_id: int
    only_high_quality: bool = True
    limit: int = Field(default=5, ge=1, le=15)
    collection_id: int | None = None


class TrackReq(BaseModel):
    categories: list[str] = Field(default_factory=list, max_length=12)
    days: int = Field(default=7, ge=1, le=30)
    top_n: int = Field(default=15, ge=5, le=25)
    collection_id: int | None = None

    @field_validator("categories")
    @classmethod
    def _check_track_cats(cls, v: list[str]) -> list[str]:
        return frontier_engine.validate_arxiv_categories(v, max_items=12)


class FeedbackReq(BaseModel):
    feedback: int = Field(ge=-1, le=1)  # 1=赞, -1=踩, 0=重置


class TranslateAbstractReq(BaseModel):
    title: str = Field(default="", max_length=500)
    abstract: str = Field(default="", max_length=3500)


@router.get("/scout/search")
def search_papers_external(
    q: str = Query(min_length=2, max_length=300),
    limit: int = Query(default=8, ge=1, le=30),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    search_q = scout_svc.translate_academic_query(q)
    hits = scout_svc.search_external_papers(search_q, limit=limit)
    return scout_svc.annotate_library_status(db, user.id, hits)


@router.get("/scout/discover")
def discover_papers(
    q: str = Query(min_length=2, max_length=300),
    limit: int = Query(default=14, ge=1, le=30),
    offset: int = Query(default=0, ge=0, le=100),
    sort: str = Query(default="relevance"),
    year_from: int | None = Query(default=None, ge=1950, le=2030),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """在线论文搜索窗口接口：支持 arXiv URL/ID 与 DOI 精确路由、中文转译、非阻塞多源 RRF 融合、分页与源状态透出。"""
    search_q = scout_svc.translate_academic_query(q)
    detail = scout_svc.search_external_papers_detailed(
        search_q,
        limit=limit,
        offset=offset,
        sort=sort,
        year_from=year_from,
    )
    enriched = scout_svc.annotate_library_status(db, user.id, detail["items"])
    return {
        "query": q.strip(),
        "search_query": search_q,
        "query_kind": detail["query_kind"],
        "source_status": detail["source_status"],
        "total": len(enriched),
        "total_available": detail["total_available"],
        "has_more": detail["has_more"],
        "items": enriched,
    }


@router.post("/scout/translate-abstract")
async def translate_search_abstract(
    req: TranslateAbstractReq,
    _: User = Depends(get_current_user),
) -> dict:
    """单篇检索/推荐结果一键 AI 中文速览（中文标题 + 一句话要点 TL;DR + 中文摘要）。"""
    if not req.title.strip() and not req.abstract.strip():
        raise HTTPException(status_code=400, detail="标题与摘要不能同时为空")
    return await run_in_threadpool(scout_svc.translate_abstract_quick, req.title, req.abstract)


def _is_same_paper_title(title_a: str, title_b: str, year_a: int | None, year_b: int | None) -> bool:
    """付费墙回退 arXiv 检索时的严格标题与年份核验，彻底杜绝张冠李戴错下无关 PDF。"""
    na = scout_svc._normalize_title(title_a)
    nb = scout_svc._normalize_title(title_b)
    if not na or not nb or len(na) < 8 or len(nb) < 8:
        return False
    if na != nb and fuzz.ratio(na, nb) < 92:
        return False
    if year_a and year_b and abs(int(year_a) - int(year_b)) > 2:
        return False
    return True


@router.post("/scout/import-items")
def import_selected_papers(
    req: ImportItemsReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """将用户在在线搜文或灵感指引窗口中勾选的 1~N 篇真实论文并发下载 PDF 并安全导入本地文献库解析。"""
    imported = []
    already_exists = []
    duplicate_pending = []
    failed = []

    if req.collection_id is not None:
        own_col = (
            db.query(Collection.id)
            .filter(Collection.id == req.collection_id, Collection.user_id == user.id)
            .first()
        )
        if not own_col:
            raise HTTPException(status_code=404, detail="目标研究专题不存在或无权访问")

    annotated = scout_svc.annotate_library_status(
        db, user.id, [it.model_dump() for it in req.items]
    )

    to_download: list[tuple[int, ImportPaperItem]] = []
    for idx, (item, meta) in enumerate(zip(req.items, annotated, strict=False)):
        # 仅当已在库且非 failed 状态时跳过重复下载；若传了 collection_id，顺便挂入当前专题（一文多组零重复下载）
        if meta.get("in_library") and meta.get("library_status") != "failed" and not req.skip_dedup:
            existing_pid = meta.get("library_paper_id")
            if req.collection_id is not None and existing_pid:
                link_papers_to_collection(db, user.id, req.collection_id, [int(existing_pid)])
            already_exists.append(
                {
                    "index": idx,
                    "title": item.title,
                    "paper_id": existing_pid,
                    "status": meta.get("library_status") or "ready",
                }
            )
            continue
        to_download.append((idx, item))

    def _download_one(pair: tuple[int, ImportPaperItem]) -> tuple[int, ImportPaperItem, tuple[bytes, str] | None, str]:
        idx, item = pair
        try:
            dl = scout_svc.download_pdf_bytes(item.pdf_url, item.arxiv_id, title_hint=item.title)
            # 原链接无开放 PDF 时，尝试按标题寻找同一论文的开放预印本（严格标题+年份核验，绝不张冠李戴）
            if not dl and item.title:
                for alt in scout_svc.search_external_papers(item.title[:160], limit=4):
                    if not (alt.get("pdf_url") or alt.get("arxiv_id")):
                        continue
                    if not _is_same_paper_title(item.title, alt.get("title", ""), item.year, alt.get("year")):
                        continue
                    dl = scout_svc.download_pdf_bytes(
                        alt.get("pdf_url", ""), alt.get("arxiv_id", ""), title_hint=item.title
                    )
                    if dl:
                        if not item.arxiv_id and alt.get("arxiv_id"):
                            item.arxiv_id = alt["arxiv_id"]
                        break
            if not dl:
                return (
                    idx,
                    item,
                    None,
                    "未找到可开放下载的 PDF（出版商付费墙限制），请点「原文 ↗」手动下载后拖拽至文献库",
                )
            return idx, item, dl, ""
        except Exception as exc:  # noqa: BLE001
            return idx, item, None, f"PDF 下载失败: {str(exc)[:120]}"

    downloaded_results: list[tuple[int, ImportPaperItem, tuple[bytes, str] | None, str]] = []
    if to_download:
        with ThreadPoolExecutor(max_workers=min(4, len(to_download))) as dl_pool:
            downloaded_results = list(dl_pool.map(_download_one, to_download))

    for idx, item, downloaded, err_reason in downloaded_results:
        if not downloaded:
            failed.append({"index": idx, "title": item.title, "reason": err_reason})
            continue
        raw, fname = downloaded
        try:
            pdict, tid = ingest_pdf_bytes(
                db,
                user.id,
                fname,
                raw,
                source="discover",
                skip_dedup=req.skip_dedup,
                collection_id=req.collection_id,
                initial_meta={
                    "title": item.title,
                    "authors": item.authors,
                    "year": item.year,
                    "venue": item.venue,
                    "doi": item.doi,
                    "arxiv_id": item.arxiv_id,
                    "github_url": item.github_url,
                    "abstract": item.abstract,
                },
            )
        except HTTPException as exc:
            failed.append({"index": idx, "title": item.title, "reason": str(exc.detail)})
            continue
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            failed.append({"index": idx, "title": item.title, "reason": f"入库异常: {str(exc)[:120]}"})
            continue

        if pdict.get("status") == "duplicate_pending":
            duplicate_pending.append({"index": idx, "title": item.title, "paper": pdict})
        else:
            imported.append({"index": idx, "title": item.title, "paper": pdict, "task_id": tid})

    return {
        "imported": imported,
        "already_exists": already_exists,
        "duplicate_pending": duplicate_pending,
        "failed": failed,
    }


@router.post("/scout/idea-guide")
async def idea_research_guide(
    req: IdeaGuideReq,
    user: User = Depends(get_current_user),
) -> dict:
    """研究想法深度剖析与定向查文（非阻塞线程池 + 短周期 DB 连接 + 全库 Rerank Grounding + 4 维审稿评估）。"""
    try:
        return await run_in_threadpool(
            idea_engine.generate_idea_guidance,
            user.id,
            idea=req.idea,
            focus_direction=req.focus_direction,
            extension_history=req.extension_history,
            paper_ids=req.paper_ids,
            target_venue=req.target_venue,
            compute_budget=req.compute_budget,
            research_stage=req.research_stage,
            force_refresh=req.force_refresh,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"选题剖析服务暂不可用：{str(exc)[:140]}") from exc


@router.post("/scout/idea-critique")
async def idea_reviewer_critique(
    req: IdeaCritiqueReq,
    _: User = Depends(get_current_user),
) -> dict:
    """基于本轮真实检出竞品论文的顶会 Area Chair / Reviewer #2 压力测试与转向建议。"""
    try:
        return await run_in_threadpool(
            idea_engine.critique_research_idea,
            idea=req.idea,
            refined_topic=req.refined_topic,
            problem_diagnosis=req.problem_diagnosis,
            innovation_hypotheses=req.innovation_hypotheses,
            experiment_plan=req.experiment_plan,
            retrieved_papers=req.retrieved_papers,
            target_venue=req.target_venue,
            compute_budget=req.compute_budget,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"审稿压力测试服务暂不可用：{str(exc)[:140]}") from exc


@router.post("/scout/idea-refresh-direction")
async def idea_refresh_direction(
    req: IdeaRefreshDirReq,
    user: User = Depends(get_current_user),
) -> dict:
    """单方向检索式在线微调与秒级重搜（不重跑 LLM 规划）。"""
    try:
        return await run_in_threadpool(
            idea_engine.refresh_idea_direction,
            user.id,
            direction_title=req.direction_title,
            search_query=req.search_query,
            exclude_keys=req.exclude_keys,
            limit=req.limit,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"单方向检索刷新失败：{str(exc)[:140]}") from exc


@router.post("/scout/fetch")
def fetch_and_ingest(
    req: FetchReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """给定论文名称/arXiv ID 列表，自动检索下载 PDF 并入库解析。"""
    imported = []
    failed = []
    for q in req.queries:
        hits = scout_svc.search_external_papers(q.strip(), limit=3)
        downloaded = None
        picked = None
        for h in hits:
            if h.get("pdf_url") or h.get("arxiv_id"):
                res = scout_svc.download_pdf_bytes(h.get("pdf_url", ""), h.get("arxiv_id", ""))
                if res:
                    downloaded = res
                    picked = h
                    break
        if not downloaded or not picked:
            failed.append({"query": q, "reason": "未找到可开放下载的 PDF"})
            continue
        raw, fname = downloaded
        pdict, tid = ingest_pdf_bytes(
            db,
            user.id,
            fname,
            raw,
            source="scout",
            skip_dedup=req.skip_dedup,
            initial_meta={
                "title": picked.get("title"),
                "authors": picked.get("authors"),
                "year": picked.get("year"),
                "venue": picked.get("venue"),
                "doi": picked.get("doi"),
                "arxiv_id": picked.get("arxiv_id"),
                "github_url": picked.get("github_url"),
                "abstract": picked.get("abstract"),
            },
        )
        imported.append({"query": q, "paper": pdict, "task_id": tid})
    return {"imported": imported, "failed": failed}


def _eval_refs_in_short_session(paper_id: int, user_id: int) -> list[dict]:
    with SessionLocal() as db:
        return scout_svc.evaluate_references_quality(db, paper_id, user_id=user_id)


@router.get("/scout/references/{paper_id}/quality")
async def get_references_quality(
    paper_id: int,
    refresh: bool = Query(default=False),
    user: User = Depends(get_current_user),
) -> dict:
    """获取或评估论文参考文献的「引用含金量」：refresh=false 时毫秒直出缓存，不再静默阻塞外网抓取。"""
    with SessionLocal() as db:
        p = db.query(Paper).filter(Paper.id == paper_id, Paper.owner_id == user.id).first()
        if not p:
            raise HTTPException(status_code=404, detail="文献不存在")
        refs = db.query(Reference).filter(Reference.paper_id == paper_id).order_by(Reference.idx.asc()).all()
        total_refs = len(refs)
        evaluated = any(bool(r.quality) for r in refs)
        cached_items = [
            {
                "id": r.id,
                "idx": r.idx,
                "title": r.title,
                "authors": r.authors,
                "year": r.year,
                "raw_text": r.raw_text,
                **(r.quality or {"score": 40.0, "label": "normal", "reason": "待评估", "citations": 0}),
                "arxiv_id": r.arxiv_id or (r.quality or {}).get("arxiv_id", ""),
                "pdf_url": (r.quality or {}).get("pdf_url", ""),
            }
            for r in refs
        ]

    if refresh:
        items = await run_in_threadpool(_eval_refs_in_short_session, paper_id, user.id)
        evaluated = True
    elif evaluated:
        items = cached_items
    else:
        # 未评估时不阻塞外网检索，直接告知前端参考文献总数由用户点击触发评估
        return {
            "paper_id": paper_id,
            "evaluated": False,
            "ref_count": total_refs,
            "total": 0,
            "core_count": 0,
            "perfunctory_count": 0,
            "items": [],
        }

    perfunctory_count = sum(1 for it in items if it.get("label") == "perfunctory")
    core_count = sum(1 for it in items if it.get("label") == "core")
    return {
        "paper_id": paper_id,
        "evaluated": evaluated,
        "ref_count": total_refs,
        "total": len(items),
        "core_count": core_count,
        "perfunctory_count": perfunctory_count,
        "items": items,
    }


@router.post("/scout/fetch-references")
def fetch_high_value_references(
    req: FetchRefsReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """智能下钻下载：先按「引用含金量」过滤应付式引用，再将高价值参考文献自动抓取入库。"""
    p = db.query(Paper).filter(Paper.id == req.paper_id, Paper.owner_id == user.id).first()
    if not p:
        raise HTTPException(status_code=404, detail="文献不存在")

    items = scout_svc.evaluate_references_quality(db, req.paper_id)
    filtered = [
        it for it in items if (not req.only_high_quality or it.get("label") != "perfunctory")
    ]
    filtered.sort(key=lambda x: x.get("score", 0), reverse=True)
    targets = filtered[: req.limit]

    def _job(task_id: int) -> dict:
        ok, skipped = [], []
        with SessionLocal() as s:
            for i, it in enumerate(targets, start=1):
                runner.update_task(
                    task_id,
                    progress=round((i / max(1, len(targets))) * 95, 1),
                    message=f"正在下钻抓取 [{it['idx']}] {it['title'][:40]}",
                )
                res = scout_svc.download_pdf_bytes(it.get("pdf_url", ""), it.get("arxiv_id", ""))
                if not res:
                    hits = scout_svc.search_external_papers(it.get("title") or it["raw_text"][:100], limit=2)
                    for h in hits:
                        res = scout_svc.download_pdf_bytes(h.get("pdf_url", ""), h.get("arxiv_id", ""))
                        if res:
                            break
                if not res:
                    skipped.append({"idx": it["idx"], "title": it["title"], "reason": "无开放 PDF"})
                    continue
                raw, fname = res
                pdict, tid = ingest_pdf_bytes(
                    s, user.id, fname, raw, source="drilldown", collection_id=req.collection_id
                )
                ok.append({"idx": it["idx"], "paper_id": pdict["id"], "task_id": tid})
        return {"imported": ok, "skipped": skipped, "filtered_perfunctory": len(items) - len(filtered)}

    task_id = runner.submit("drilldown_refs", user.id, _job, payload={"paper_id": req.paper_id})
    return {
        "task_id": task_id,
        "selected_count": len(targets),
        "filtered_perfunctory_count": sum(1 for it in items if it.get("label") == "perfunctory"),
    }


@router.post("/scout/track")
async def trigger_arxiv_track(
    req: TrackReq,
    user: User = Depends(get_current_user),
) -> dict:
    """触发并发 arXiv Atom API 同步最新前沿论文，并运行 4 维透明个性化推荐。"""
    cats = req.categories or (user.interests or {}).get("categories") or None

    def _run() -> dict:
        sync_res = frontier_engine.sync_arxiv_recent(categories=cats, days=req.days)
        feed = frontier_engine.generate_recommendations_v2(
            user.id,
            top_n=req.top_n,
            auto_sync_if_empty=False,
            collection_id=req.collection_id,
        )
        return {
            "fetched_new": sync_res.get("fetched_new", 0),
            "updated_meta": sync_res.get("updated_meta", 0),
            "recommendations": feed["items"],
            "liked_items": feed["liked_items"],
            "disliked_items": feed["disliked_items"],
            "pool_stats": feed["pool_stats"],
        }

    try:
        return await run_in_threadpool(_run)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/scout/frontier")
async def get_frontier_dashboard(
    refresh: bool = Query(default=False),
    top_n: int = Query(default=15, ge=5, le=25),
    collection_id: int | None = Query(default=None),
    user: User = Depends(get_current_user),
) -> dict:
    """获取前沿追踪工作台完整数据（主推荐列表 + 已赞收藏 + 已踩屏蔽 + 候选池新鲜度统计）。"""
    try:
        return await run_in_threadpool(
            frontier_engine.get_frontier_feed,
            user.id,
            refresh=refresh,
            top_n=top_n,
            collection_id=collection_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/scout/extract-interests")
async def extract_library_interests(
    collection_id: int | None = Query(default=None),
    user: User = Depends(get_current_user),
) -> dict:
    """从用户本地文献库（或指定专题）自动提炼推荐的 arXiv 学科分区与研究主题关键词。"""
    try:
        return await run_in_threadpool(
            frontier_engine.extract_interests_from_library,
            user.id,
            collection_id=collection_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/recommend")
async def get_recommendations(
    refresh: bool = Query(default=False),
    top_n: int = Query(default=15, ge=5, le=25),
    user: User = Depends(get_current_user),
) -> list[dict]:
    """兼容旧客户端与 Agent 工具的推荐列表接口。"""
    feed = await run_in_threadpool(
        frontier_engine.get_frontier_feed, user.id, refresh=refresh, top_n=top_n
    )
    return feed["items"]


@router.post("/recommend/{rec_id}/feedback")
def submit_feedback(
    rec_id: int,
    req: FeedbackReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """点赞 / 踩 / 取消互动：原子维护推荐状态，并清理该论文相反或已撤销的偏好记忆。"""
    rec = (
        db.query(Recommendation)
        .filter(Recommendation.id == rec_id, Recommendation.user_id == user.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=404, detail="推荐条目不存在")
    rec.feedback = req.feedback

    # 原子清理同一篇论文历史残留的“感兴趣/不感兴趣”偏好记忆，避免撤销或反向切换产生矛盾画像
    title_anchor = (rec.title or "").strip()[:48]
    if title_anchor:
        old_mems = (
            db.query(Memory)
            .filter(Memory.user_id == user.id, Memory.kind == "preference")
            .all()
        )
        for m in old_mems:
            if title_anchor in (m.content or "") and (
                (m.content or "").startswith("感兴趣论文：") or (m.content or "").startswith("不感兴趣方向：")
            ):
                db.delete(m)
    db.commit()

    if req.feedback == 1:
        mem_svc.save_memory(db, user.id, "preference", f"感兴趣论文：{rec.title[:120]}", weight=1.5)
    elif req.feedback == -1:
        mem_svc.save_memory(db, user.id, "preference", f"不感兴趣方向：{rec.title[:100]}", weight=0.8)

    return {"id": rec.id, "arxiv_id": rec.arxiv_id, "feedback": rec.feedback}
