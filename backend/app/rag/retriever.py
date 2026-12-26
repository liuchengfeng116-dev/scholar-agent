"""混合检索与重排：缓存加速 BM25 + 并行 Chroma 语义检索 + RRF 融合 + Cross-Encoder 重排 + 精准子块定位。"""

from __future__ import annotations

import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import jieba
from rank_bm25 import BM25Okapi
from sqlalchemy.orm import Session

from app.db.models import Chunk, Paper
from app.llm import client as llm
from app.rag.chunker import get_chroma_collection

log = logging.getLogger(__name__)

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_.+-]+|[\u4e00-\u9fff]+")
_BM25_CACHE_LOCK = threading.Lock()
# 进程内按 paper_id 缓存分词结果：{paper_id: (chunk_count, [(chunk_id, tokens), ...])}
_BM25_TOKEN_CACHE: dict[int, tuple[tuple[int, int, int], list[tuple[int, list[str]]]]] = {}


def invalidate_bm25_cache(paper_id: int | None = None) -> None:
    with _BM25_CACHE_LOCK:
        if paper_id is None:
            _BM25_TOKEN_CACHE.clear()
        else:
            _BM25_TOKEN_CACHE.pop(paper_id, None)


_SYMBOL_REPL = (
    ("β", " beta "),
    ("α", " alpha "),
    ("γ", " gamma "),
    ("δ", " delta "),
    ("θ", " theta "),
    ("λ", " lambda "),
    ("μ", " mu "),
    ("σ", " sigma "),
    ("τ", " tau "),
    ("η", " eta "),
    ("ϵ", " epsilon "),
    ("ε", " epsilon "),
    ("Δ", " delta "),
    ("Σ", " sum "),
    ("Ω", " omega "),
    ("₀", "0"),
    ("₁", "1"),
    ("₂", "2"),
    ("₃", "3"),
    ("₄", "4"),
    ("²", "2"),
    ("³", "3"),
)


def _tokenize(text: str) -> list[str]:
    tokens: list[str] = []
    norm = text or ""
    for old, new in _SYMBOL_REPL:
        if old in norm:
            norm = norm.replace(old, new)
    for part in _TOKEN_RE.findall(norm.lower()):
        if re.match(r"[\u4e00-\u9fff]+", part):
            tokens.extend(jieba.lcut(part))
        else:
            tokens.append(part)
            if "_" in part or "-" in part:
                tokens.extend(p for p in re.split(r"[_-]", part) if p)
    return tokens


def _get_tokenized_corpus(chunks: list[Chunk]) -> tuple[list[int], list[list[str]]]:
    """按 paper_id 复用分词结果，避免每次检索重复 jieba.lcut 全库数百页教材。"""
    by_paper: dict[int, list[Chunk]] = {}
    for c in chunks:
        by_paper.setdefault(c.paper_id, []).append(c)

    chunk_ids: list[int] = []
    corpus: list[list[str]] = []
    for pid, p_chunks in by_paper.items():
        # 使用 (分块数, 末块ID, 首块文本长度) 复合签名，杜绝重建索引后命中陈旧缓存
        sig = (len(p_chunks), p_chunks[-1].id if p_chunks else 0, len(p_chunks[0].text) if p_chunks else 0)
        with _BM25_CACHE_LOCK:
            cached = _BM25_TOKEN_CACHE.get(pid)
        if cached and cached[0] == sig:
            for cid, toks in cached[1]:
                chunk_ids.append(cid)
                corpus.append(toks)
        else:
            entries = [(c.id, _tokenize(c.text)) for c in p_chunks]
            with _BM25_CACHE_LOCK:
                if len(_BM25_TOKEN_CACHE) >= 120:
                    _BM25_TOKEN_CACHE.pop(next(iter(_BM25_TOKEN_CACHE)))
                _BM25_TOKEN_CACHE[pid] = (sig, entries)
            for cid, toks in entries:
                chunk_ids.append(cid)
                corpus.append(toks)
    return chunk_ids, corpus


def _bm25_search(chunks: list[Chunk], query: str, top_k: int) -> list[tuple[int, float]]:
    if not chunks:
        return []
    q_toks = _tokenize(query)
    if not q_toks:
        return []
    chunk_ids, corpus = _get_tokenized_corpus(chunks)
    bm25 = BM25Okapi(corpus)
    scores = bm25.get_scores(q_toks)
    ranked = sorted(
        [(chunk_ids[i], float(scores[i])) for i in range(len(chunk_ids)) if scores[i] > 0],
        key=lambda x: x[1],
        reverse=True,
    )
    return ranked[:top_k]


def _pick_best_anchor(chunk: Chunk, q_toks: set[str]) -> tuple[int, list[float]]:
    """从 Chunk 的多段子锚点中挑选与查询词最匹配的子块页码与坐标，提升 PDF 高亮精准度。"""
    anchors = chunk.anchors or []
    if not anchors:
        return chunk.page, []
    if len(anchors) == 1 or not q_toks:
        a0 = anchors[0]
        return int(a0.get("page") or chunk.page), a0.get("bbox") or []

    best = anchors[0]
    best_overlap = -1
    for a in anchors:
        head = (a.get("head") or "").lower()
        if not head:
            continue
        overlap = sum(1 for t in q_toks if len(t) >= 2 and t in head)
        if overlap > best_overlap:
            best_overlap = overlap
            best = a
    return int(best.get("page") or chunk.page), best.get("bbox") or []


def _dense_search(
    query: str, user_id: int, paper_ids: list[int] | None, top_k: int
) -> list[tuple[int, float]]:
    try:
        q_vec = llm.embed_one(query)
        col = get_chroma_collection()
        # 纵深防御：无论是否指定 paper_ids，均在 Chroma 过滤层强绑定 owner_id
        if paper_ids and len(paper_ids) == 1:
            where = {"$and": [{"owner_id": user_id}, {"paper_id": paper_ids[0]}]}
        elif paper_ids:
            where = {"$and": [{"owner_id": user_id}, {"paper_id": {"$in": paper_ids}}]}
        else:
            where = {"owner_id": user_id}
        res = col.query(query_embeddings=[q_vec], n_results=top_k, where=where)
        ids = (res.get("ids") or [[]])[0]
        dists = (res.get("distances") or [[]])[0]
        return [(int(cid), max(0.0, 1.0 - float(d))) for cid, d in zip(ids, dists, strict=False)]
    except Exception:  # noqa: BLE001
        log.warning("Chroma 向量检索异常，降级为纯 BM25")
        return []


def hybrid_search(
    db: Session,
    *,
    user_id: int,
    query: str,
    paper_ids: list[int] | None = None,
    top_k: int = 8,
    per_paper_balance: bool = True,
) -> list[dict]:
    """执行 BM25 + 向量混合检索，使用 RRF 融合并保留多篇均衡覆盖。"""
    pq = db.query(Paper).filter(Paper.owner_id == user_id, Paper.status == "ready")
    if paper_ids:
        pq = pq.filter(Paper.id.in_(paper_ids))
    papers = pq.all()
    if not papers:
        return []
    paper_map = {p.id: p for p in papers}
    target_pids = list(paper_map.keys())

    all_chunks = db.query(Chunk).filter(Chunk.paper_id.in_(target_pids)).all()
    if not all_chunks:
        return []
    chunk_map = {c.id: c for c in all_chunks}

    recall_k = max(top_k * 3, len(target_pids) * 6) if len(target_pids) > 1 else top_k * 3

    # 并行执行 BM25 词法召回与 Chroma 向量召回，同时采集毫秒耗时用于专业透视面板
    timings: dict[str, int] = {}

    def _run_bm25():
        t0 = time.perf_counter()
        res = _bm25_search(all_chunks, query, top_k=recall_k)
        timings["bm25_ms"] = round((time.perf_counter() - t0) * 1000)
        return res

    def _run_dense():
        t0 = time.perf_counter()
        res = _dense_search(query, user_id, target_pids, top_k=recall_k)
        timings["dense_ms"] = round((time.perf_counter() - t0) * 1000)
        return res

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_bm25 = pool.submit(_run_bm25)
        f_dense = pool.submit(_run_dense)
        bm25_hits = f_bm25.result()
        dense_hits = f_dense.result()

    bm25_score_map = dict(bm25_hits)
    dense_score_map = dict(dense_hits)

    # RRF 倒数秩融合
    rrf: dict[int, float] = {}
    for rank, (cid, _) in enumerate(bm25_hits, start=1):
        rrf[cid] = rrf.get(cid, 0.0) + 1.0 / (50 + rank)
    for rank, (cid, _) in enumerate(dense_hits, start=1):
        rrf[cid] = rrf.get(cid, 0.0) + 1.2 / (50 + rank)

    # 表格与首页元数据/摘要轻微加权（数值/作者/模型总规模问答更稳定）
    for cid in list(rrf.keys()):
        c = chunk_map.get(cid)
        if c and c.type == "meta":
            rrf[cid] *= 1.22
        elif c and c.type == "table":
            rrf[cid] *= 1.15

    ranked_ids = sorted(rrf.keys(), key=lambda cid: rrf[cid], reverse=True)

    # 第三阶段：Cross-Encoder 语义重排（gte-rerank-v2），融合词法精确度与深层语义相关性
    rerank_map: dict[int, float] = {}
    cand_limit = min(len(ranked_ids), max(top_k * 2 + 4, 20, min(len(target_pids), 8) * 4))
    if cand_limit > 1:
        cand_ids: list[int] = []
        if per_paper_balance and len(target_pids) > 1:
            if len(target_pids) <= 8:
                per_paper_pool = max(3, cand_limit // len(target_pids))
                by_p_rrf: dict[int, list[int]] = {pid: [] for pid in target_pids}
                for cid in ranked_ids:
                    c = chunk_map.get(cid)
                    if c and c.paper_id in by_p_rrf:
                        by_p_rrf[c.paper_id].append(cid)
                for pid in target_pids:
                    for cid in by_p_rrf[pid][:per_paper_pool]:
                        if cid not in cand_ids:
                            cand_ids.append(cid)
            else:
                # 超过 8 篇全库场景：重排前即按每篇上限封顶，杜绝 500 页长书垄断全部重排席位
                max_cand_per_paper = max(3, cand_limit // 6)
                p_cand_cnt: dict[int, int] = {}
                for cid in ranked_ids:
                    c = chunk_map.get(cid)
                    if not c:
                        continue
                    if p_cand_cnt.get(c.paper_id, 0) >= max_cand_per_paper:
                        continue
                    cand_ids.append(cid)
                    p_cand_cnt[c.paper_id] = p_cand_cnt.get(c.paper_id, 0) + 1
                    if len(cand_ids) >= cand_limit:
                        break
        for cid in ranked_ids:
            if len(cand_ids) >= cand_limit:
                break
            if cid not in cand_ids:
                cand_ids.append(cid)

        cand_docs = [chunk_map[cid].text for cid in cand_ids]
        t_rr = time.perf_counter()
        rerank_hits = llm.rerank(query, cand_docs, top_n=len(cand_ids))
        timings["rerank_ms"] = round((time.perf_counter() - t_rr) * 1000)
        if rerank_hits:
            max_rrf = max((rrf[cid] for cid in cand_ids), default=1.0) or 1.0
            for idx, r_score in rerank_hits:
                if 0 <= idx < len(cand_ids):
                    rerank_map[cand_ids[idx]] = r_score
            combined: dict[int, float] = {}
            for cid in cand_ids:
                c = chunk_map.get(cid)
                boost = 1.12 if (c and c.type == "meta") else (1.08 if (c and c.type == "table") else 1.0)
                combined[cid] = (0.42 * (rrf[cid] / max_rrf) + 0.58 * rerank_map.get(cid, 0.0)) * boost
            cand_sorted = sorted(cand_ids, key=lambda cid: combined[cid], reverse=True)
            rest_ids = [cid for cid in ranked_ids if cid not in set(cand_sorted)]
            ranked_ids = cand_sorted + rest_ids

    # 多篇文献动态均衡（含 20+ 篇全库场景：防止单本 541 页教材垄断 Top-K）
    selected: list[int] = []
    if per_paper_balance and len(target_pids) > 1:
        if len(target_pids) <= 8:
            by_paper: dict[int, list[int]] = {pid: [] for pid in target_pids}
            for cid in ranked_ids:
                c = chunk_map.get(cid)
                if c and c.paper_id in by_paper:
                    by_paper[c.paper_id].append(cid)
            quota = max(1, top_k // len(target_pids))
            for pid in target_pids:
                selected.extend(by_paper[pid][:quota])
        else:
            # 超过 8 篇（如全库问答）：按每篇上限封顶，确保多篇相关论文均有席位
            max_per_paper = max(2, math.ceil(top_k / min(len(target_pids), 4)))
            p_counts: dict[int, int] = {}
            for cid in ranked_ids:
                c = chunk_map.get(cid)
                if not c:
                    continue
                if p_counts.get(c.paper_id, 0) >= max_per_paper:
                    continue
                selected.append(cid)
                p_counts[c.paper_id] = p_counts.get(c.paper_id, 0) + 1
                if len(selected) >= top_k:
                    break

    for cid in ranked_ids:
        if cid not in selected:
            selected.append(cid)
        if len(selected) >= top_k:
            break

    q_tok_set = set(_tokenize(query))
    out = []
    for cid in selected[:top_k]:
        c = chunk_map.get(cid)
        if not c:
            continue
        p = paper_map.get(c.paper_id)
        best_page, best_bbox = _pick_best_anchor(c, q_tok_set)
        out.append(
            {
                "chunk_id": c.id,
                "paper_id": c.paper_id,
                "paper_title": (p.title or p.filename) if p else "",
                "section_path": c.section_path,
                "type": c.type,
                "page": best_page,
                "bbox": best_bbox,
                "score": round(rrf.get(cid, 0.0), 4),
                "bm25_score": round(bm25_score_map.get(cid, 0.0), 3),
                "dense_score": round(dense_score_map.get(cid, 0.0), 3),
                "rerank_score": round(rerank_map[cid], 4) if cid in rerank_map else None,
                "timings": timings,
                "text": c.text,
            }
        )
    return out
