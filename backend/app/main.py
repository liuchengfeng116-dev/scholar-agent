"""FastAPI 应用入口：挂载六大模块路由、Agent 工具注册、定时 arXiv 追踪与评审账号初始化。"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

# 导入以触发全部专职 Agent 工具注册
from app.agents import (  # noqa: F401
    tools_graph,
    tools_parser,
    tools_rag,
    tools_scout,
    tools_writer,
)
from app.agents.core import REGISTRY
from app.api import audit, auth, collections, copilot, graph, papers, qa, reader, scout, tasks
from app.core.config import PROJECT_ROOT, settings
from app.core.logging import setup_logging
from app.core.security import hash_password
from app.core.spa import mount_frontend_dist
from app.db.models import Collection, CollectionPaper, Paper, Task, User
from app.db.session import Base, SessionLocal, engine
from app.llm import client as llm
from app.parsing.pipeline import register_index_hook
from app.rag.chunker import build_chunks_for_paper, delete_paper_index

setup_logging()
log = logging.getLogger(__name__)


def _seed_reviewer() -> None:
    """首次启动自动创建评审专用测试账号，方便评审专家免注册体验。"""
    with SessionLocal() as db:
        exists = db.query(User).filter(User.username == settings.reviewer_username).first()
        if not exists:
            db.add(
                User(
                    username=settings.reviewer_username,
                    password_hash=hash_password(settings.reviewer_password),
                    role="reviewer",
                    interests={
                        "keywords": ["Transformer", "Large Language Model", "RAG", "AI Agent"],
                        "categories": ["cs.CL", "cs.LG", "cs.AI"],
                    },
                )
            )
            db.commit()
            log.info("已初始化评审测试账号: %s", settings.reviewer_username)


def _seed_default_collections() -> None:
    """幂等预置 4 个演示研究专题（仅在 reviewer 尚无专题且库内已有 >=10 篇论文时触发）。"""
    with SessionLocal() as db:
        reviewer = db.query(User).filter(User.username == settings.reviewer_username).first()
        if not reviewer:
            return
        if db.query(Collection).filter(Collection.user_id == reviewer.id).count() > 0:
            return
        user_papers = db.query(Paper).filter(Paper.owner_id == reviewer.id).order_by(Paper.id.asc()).all()
        if len(user_papers) < 10:
            return

        defs: list[tuple[str, str, str, tuple[str, ...]]] = [
            (
                "Transformer 与大模型主干",
                "涵盖 Attention、预训练架构、归一化与高效微调主干演进脉络",
                "#2563eb",
                (
                    "attention is all you need",
                    "bert",
                    "improving language understanding",
                    "language models are",
                    "layer normalization",
                    "neural machine translation",
                    "adam:",
                    "transformer-xl",
                    "roberta",
                    "distilbert",
                    "bart:",
                    "roformer",
                    "lora:",
                ),
            ),
            (
                "RAG 检索与 Agent 推理",
                "聚焦检索增强生成、思维链与推理-行动协同智能体",
                "#7c3aed",
                (
                    "attention is all you need",
                    "few-shot learners",
                    "dense passage retrieval",
                    "retrieval-augmented generation",
                    "chain-of-thought",
                    "react:",
                ),
            ),
            (
                "计算机视觉与 AI4S",
                "视觉分割、残差主干、树模型与气象科学大模型",
                "#0d9488",
                (
                    "attention is all you need",
                    "segnet",
                    "xgboost",
                    "u-net",
                    "pangu-weather",
                    "deep residual learning",
                    "an image is worth",
                ),
            ),
        ]

        created_total = 0
        for name, desc, color, kws in defs:
            col = Collection(user_id=reviewer.id, name=name, description=desc, color=color, archived=False)
            db.add(col)
            db.flush()
            for p in user_papers:
                if p.status != "ready" or not p.has_text_layer or p.doc_type == "book":
                    continue
                tl = (p.title or "").lower()
                if any(kw in tl for kw in kws):
                    db.add(CollectionPaper(collection_id=col.id, paper_id=p.id))
            created_total += 1

        # 官方极限评测专项：541 页长篇教材 + v1/v7 语义查重样本 + 15 页纯扫描件 OCR
        eval_papers = [
            p
            for p in user_papers
            if p.doc_type == "book" or p.status == "duplicate_pending" or not p.has_text_layer
        ]
        if eval_papers:
            eval_col = Collection(
                user_id=reviewer.id,
                name="官方极限评测专项",
                description="541 页长篇教材、v1/v7 语义查重样本与 15 页纯扫描件 OCR 用例",
                color="#d97706",
                archived=False,
            )
            db.add(eval_col)
            db.flush()
            for p in eval_papers:
                db.add(CollectionPaper(collection_id=eval_col.id, paper_id=p.id))
            created_total += 1

        db.commit()
        log.info("已为评审账号预置 %d 个默认研究专题", created_total)


def _delete_index(paper_id: int) -> None:
    with SessionLocal() as db:
        delete_paper_index(db, paper_id)


def _scheduled_arxiv_track() -> None:
    try:
        from app.scout.frontier_engine import sync_arxiv_recent

        res = sync_arxiv_recent(days=5)
        log.info(
            "定时 arXiv 前沿同步完成：新增 %d 篇，自愈修复 %d 篇元数据",
            res.get("fetched_new", 0),
            res.get("updated_meta", 0),
        )
    except Exception:  # noqa: BLE001
        log.exception("定时 arXiv 追踪任务失败")


def _recover_zombies() -> None:
    """服务重启时清理残留的僵尸解析/运行任务，防止前端永久卡在加载态。"""
    with SessionLocal() as db:
        stale_tasks = db.query(Task).filter(Task.status.in_(["running", "pending"])).all()
        for t in stale_tasks:
            t.status = "failed"
            t.message = "服务重启中断，可按需重新发起"
        stale_papers = db.query(Paper).filter(Paper.status.in_(["parsing", "indexing"])).all()
        for p in stale_papers:
            p.status = "failed"
            p.status_msg = "解析过程因服务重启中断，请点击「重新解析」"
        if stale_tasks or stale_papers:
            db.commit()
            log.info("已恢复 %d 个僵尸任务与 %d 篇中断文献", len(stale_tasks), len(stale_papers))


def _ensure_indexes() -> None:
    """为存量 SQLite 数据库补齐高频查询索引与唯一约束（幂等无副作用）。"""
    from sqlalchemy import text

    # 建唯一索引前先幂等去重 recommendations 中重复的 (user_id, arxiv_id)，保留有赞踩反馈或最新行
    dedup_sql = """
        DELETE FROM recommendations
        WHERE id NOT IN (
            SELECT keep_id FROM (
                SELECT id AS keep_id,
                       ROW_NUMBER() OVER (
                           PARTITION BY user_id, arxiv_id
                           ORDER BY ABS(COALESCE(feedback, 0)) DESC, id DESC
                       ) AS rn
                FROM recommendations
            )
            WHERE rn = 1
        )
    """
    stmts = (
        "CREATE INDEX IF NOT EXISTS ix_papers_status ON papers (status)",
        "CREATE INDEX IF NOT EXISTS ix_papers_owner_status ON papers (owner_id, status)",
        "CREATE INDEX IF NOT EXISTS ix_duplicate_records_new_paper_id ON duplicate_records (new_paper_id)",
        "CREATE INDEX IF NOT EXISTS ix_duplicate_records_existing_paper_id ON duplicate_records (existing_paper_id)",
        "CREATE INDEX IF NOT EXISTS ix_recommendations_user_fb ON recommendations (user_id, feedback)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_recommendations_user_arxiv ON recommendations (user_id, arxiv_id)",
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_collection_paper ON collection_papers (collection_id, paper_id)",
        "CREATE INDEX IF NOT EXISTS ix_collections_user ON collections (user_id, archived)",
    )
    with engine.begin() as conn:
        try:
            conn.execute(text(dedup_sql))
        except Exception:  # noqa: BLE001
            pass
        for sql in stmts:
            try:
                conn.execute(text(sql))
            except Exception:  # noqa: BLE001
                pass


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    _ensure_indexes()
    _seed_reviewer()
    _seed_default_collections()
    _recover_zombies()
    register_index_hook(build_chunks_for_paper)
    papers.register_delete_index_hook(_delete_index)

    scheduler = BackgroundScheduler()
    if settings.app_env != "test":
        parts = settings.arxiv_track_cron.split()
        if len(parts) == 5:
            minute, hour, day, month, dow = parts
            scheduler.add_job(
                _scheduled_arxiv_track,
                "cron",
                minute=minute,
                hour=hour,
                day=day,
                month=month,
                day_of_week=dow,
                id="arxiv_sickle_daily",
                replace_existing=True,
            )
            scheduler.start()
    try:
        yield
    finally:
        if scheduler.running:
            scheduler.shutdown(wait=False)


app = FastAPI(
    title="ScholarAgent · 智研助手 API",
    version="0.2.0",
    description="基于大模型与 Multi-Agent 架构的全流程科研助手后端服务",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_list or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(collections.router, prefix="/api")
app.include_router(papers.router, prefix="/api")
app.include_router(reader.router, prefix="/api")
app.include_router(qa.router, prefix="/api")
app.include_router(scout.router, prefix="/api")
app.include_router(graph.router, prefix="/api")
app.include_router(copilot.router, prefix="/api")
app.include_router(tasks.router, prefix="/api")
app.include_router(audit.router, prefix="/api")


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "llm_configured": bool(settings.dashscope_api_key),
        "tools_registered": sorted(REGISTRY.keys()),
        "models": {
            "chat": settings.llm_model,
            "strong": settings.llm_model_strong,
            "fast": settings.llm_model_fast,
            "vlm": settings.vlm_model,
            "embedding": settings.embedding_model,
            "rerank": settings.rerank_model,
        },
        "usage": llm.usage_stats,
    }


mount_frontend_dist(app, PROJECT_ROOT / "frontend" / "dist")
