"""模块五核心服务：局域引用拓扑图谱构建、图论基石/边缘节点挖掘、自动综述与 Future Work 前沿去伪。"""

from __future__ import annotations

import logging
import math
import re
from concurrent.futures import ThreadPoolExecutor

import networkx as nx
from rapidfuzz import fuzz
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.core.config import settings
from app.db.models import Block, CitationGraph, Paper, Reference, Section
from app.db.session import SessionLocal
from app.llm import client as llm
from app.parsing.structure import (
    _ARXIV_RE,
    _DOI_RE,
    canonicalize_paper_title,
    extract_ref_year,
)
from app.scout import service as scout_svc

log = logging.getLogger(__name__)

_DEFAULT_GRAPH_NAMES = {"局域文献引用图谱", "局域引用图谱"}

_STOP_WORDS = {
    "the", "for", "and", "with", "from", "using", "via", "towards", "based", "into",
    "learning", "deep", "neural", "model", "models", "large", "language", "scale",
    "paper", "pdf", "method", "approach", "system", "networks", "network", "data",
    "understanding", "pre", "training", "tasks", "task", "very", "all", "you", "need",
    "improved", "improving", "enhanced", "robust", "efficient", "fast", "simple",
    "study", "analysis", "beyond", "without", "through", "over", "under",
}

# 通用学科概念词典（严禁硬编码特定演示论文标题，结合无监督 c-TF-IDF 适配任意学科）
_BROAD_CONCEPT_RULES: list[tuple[str, re.Pattern[str]]] = [
    (
        "架构基础与优化理论",
        re.compile(
            r"\b(self-?attention|attention mechanism|layer normalization|batch normalization|"
            r"residual|stochastic optimization|gradient descent|neural architecture|backpropagation)\b",
            re.I,
        ),
    ),
    (
        "双向编码与检索增强",
        re.compile(
            r"\b(masked language|bidirectional|denoising|distil|bert|roberta|bart|"
            r"retrieval-augmented|\brag\b|dense passage|passage retrieval|question answering|knowledge-intensive)\b",
            re.I,
        ),
    ),
    (
        "生成式大模型与高效微调",
        re.compile(
            r"\b(autoregressive|generative pre-?train|unsupervised multitask|long-?context|fixed-?length context|"
            r"rotary position|low-?rank|parameter-?efficient|fine-?tuning|instruction tuning|alignment|rlhf)\b",
            re.I,
        ),
    ),
    (
        "推理规划与智能体",
        re.compile(
            r"\b(chain-?of-?thought|reasoning|multi-?agent|autonomous agent|tool use|planning|prompting|few-?shot)\b",
            re.I,
        ),
    ),
    (
        "计算机视觉与多模态感知",
        re.compile(
            r"\b(computer vision|image segmentation|semantic segmentation|object detection|"
            r"image recognition|vision transformer|convolutional|multimodal|visual|diffusion)\b",
            re.I,
        ),
    ),
    (
        "科学智能与交叉应用 (AI4S)",
        re.compile(
            r"\b(weather|climate|earth system|protein|molecular|drug discovery|genomics|"
            r"physics-?informed|quantum|materials|biomedical|fluid dynamics)\b",
            re.I,
        ),
    ),
    (
        "树模型与经典机器学习",
        re.compile(
            r"\b(tree boosting|gradient boosting|decision tree|random forest|support vector|tabular|kernel method)\b",
            re.I,
        ),
    ),
    (
        "强化学习与具身控制",
        re.compile(
            r"\b(reinforcement learning|policy gradient|q-?learning|robotics|embodied|control policy|markov decision)\b",
            re.I,
        ),
    ),
]


def _cosine_vec(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _load_chroma_meta_embeddings(paper_ids: list[int]) -> dict[int, list[float]]:
    """零 API 成本读取本地 Chroma 中已存储的论文元信息向量（type='meta'），支撑语义相似层与结构洞挖掘。"""
    if not paper_ids:
        return {}
    try:
        from app.rag.chunker import get_chroma_collection

        col = get_chroma_collection()
        res = col.get(
            where={"$and": [{"type": "meta"}, {"paper_id": {"$in": [int(x) for x in paper_ids]}}]},
            include=["embeddings", "metadatas"],
        )
        embs = res.get("embeddings")
        metas = res.get("metadatas") or []
        if embs is None or len(embs) == 0:
            return {}
        out: dict[int, list[float]] = {}
        for vec, meta in zip(embs, metas, strict=False):
            if not isinstance(meta, dict):
                continue
            pid = meta.get("paper_id")
            if pid is None or vec is None:
                continue
            pid_i = int(pid)
            if pid_i not in out:
                out[pid_i] = [float(v) for v in vec]
        return out
    except Exception as exc:  # noqa: BLE001
        log.debug("读取本地 Chroma 元信息向量跳过: %s", exc)
        return {}


def _compute_semantic_edges(
    paper_ids: list[int],
    meta_vecs: dict[int, list[float]],
    seen_direct: set[tuple[int, int]],
    *,
    threshold: float = 0.70,
    limit: int = 16,
) -> tuple[list[dict], dict[tuple[int, int], float]]:
    """基于本地 Chroma 向量计算未直接互引论文间的语义相似边与全对相似度表。"""
    sim_lookup: dict[tuple[int, int], float] = {}
    sem_edges: list[dict] = []
    if len(meta_vecs) < 2:
        return sem_edges, sim_lookup
    for i in range(len(paper_ids)):
        a = paper_ids[i]
        va = meta_vecs.get(a)
        if not va:
            continue
        for j in range(i + 1, len(paper_ids)):
            b = paper_ids[j]
            vb = meta_vecs.get(b)
            if not vb:
                continue
            sim = _cosine_vec(va, vb)
            key = (min(a, b), max(a, b))
            sim_lookup[key] = sim
            if (a, b) in seen_direct or (b, a) in seen_direct:
                continue
            if sim >= threshold:
                sem_edges.append(
                    {
                        "source": a,
                        "target": b,
                        "kind": "semantic",
                        "weight": round(sim, 4),
                        "similarity": round(sim, 4),
                    }
                )
    sem_edges.sort(key=lambda e: e["similarity"], reverse=True)
    return sem_edges[:limit], sim_lookup


def _norm_title(s: str) -> str:
    """规范化论文标题用于稳健引用匹配（统一 Unicode 乘号/连字符与连字，消除 16×16 vs 16x16 失配）。"""
    t = (
        (s or "")
        .replace("×", "x")
        .replace("\u2013", " ")
        .replace("\u2014", " ")
        .replace("\u2212", " ")
        .replace("\ufb01", "fi")
        .replace("\ufb02", "fl")
    )
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", t.lower()).strip()


def _base_arxiv(aid: str | None) -> str:
    s = (aid or "").strip().lower()
    s = re.sub(r"^(?:arxiv:|abs/)", "", s)
    return re.sub(r"v\d+$", "", s)


_COMPARE_INTENT_RE = re.compile(
    r"\b(outperform|compar(?:e|ed|es|ing|ison)|baseline|better than|surpass|benchmark|vs\.?|versus|ablation|table\s+\d)\b",
    re.I,
)
_METHOD_INTENT_RE = re.compile(
    r"\b(we (?:use|employ|adopt|follow|extend|build upon|adapt|modify|apply|initialize|fine-?tune)|"
    r"based on|inspired by|similar to|moved to|replace|built on|using the|use the|following)\b",
    re.I,
)
_FOUNDATION_INTENT_RE = re.compile(
    r"\b(architect|framework|optimizer|optimization|pre-?train|backbone|standard|seminal|foundation|transformer|residual|normalization)\b",
    re.I,
)


def _classify_citation_intent(contexts: list[dict], target_in_degree: int = 0) -> str:
    """根据正文引用上下文确定性判定引用意图：method_extend / baseline_compare / foundation / background。"""
    blob = " ".join(str(c.get("snippet") or c.get("context") or "") for c in contexts)
    if not blob.strip():
        return "foundation" if target_in_degree >= 5 else "background"
    if _COMPARE_INTENT_RE.search(blob):
        return "baseline_compare"
    if _METHOD_INTENT_RE.search(blob):
        return "method_extend"
    if _FOUNDATION_INTENT_RE.search(blob) or (target_in_degree >= 5 and len(contexts) >= 2):
        return "foundation"
    return "background"


def _pack_cite_contexts(raw_ctxs: object, max_items: int = 3) -> list[dict]:
    if not isinstance(raw_ctxs, list):
        return []
    out: list[dict] = []
    seen_snip: set[str] = set()
    for c in raw_ctxs:
        if not isinstance(c, dict):
            continue
        snip = " ".join(str(c.get("snippet") or c.get("context") or "").split()).strip()[:240]
        if not snip or snip in seen_snip:
            continue
        seen_snip.add(snip)
        bbox = c.get("bbox")
        clean_bbox = (
            [round(float(x), 1) for x in bbox[:4]]
            if isinstance(bbox, list) and len(bbox) == 4
            else []
        )
        out.append({"page": int(c.get("page") or 1), "bbox": clean_bbox, "snippet": snip})
        if len(out) >= max_items:
            break
    return out


def _compute_main_path_spc(
    G: nx.DiGraph,
    paper_year_by_id: dict[int, int | None],
) -> dict:
    """破环安全的 Search Path Count (SPC) 演进主路径分析（Hummon & Doreian 主路径算法）。

    原图 G 的边 (u -> v) 表示 u 引用 v（新文 -> 旧文）；
    反转后 G_evo 的边 (v -> u) 表示知识从旧基石向新前沿流动，经破环成 DAG 后计算每条边的 SPC 穿越权重，
    提取全局主演进链路 main_path_ids（按时间正序：奠基 -> 演进 -> 前沿）。
    """
    if G.number_of_edges() == 0:
        return {"main_path_ids": [], "main_path_edges": [], "is_dag": True, "cycle_edges_broken": 0}

    G_evo = G.reverse(copy=True)
    original_is_dag = nx.is_directed_acyclic_graph(G_evo)
    broken = 0

    # 仅在存在同年份互引等微小环时，按时间逆向优先 + 被引较低优先最小化破环
    guard = 0
    while not nx.is_directed_acyclic_graph(G_evo) and guard < 64:
        guard += 1
        try:
            cyc = next(nx.simple_cycles(G_evo))
        except StopIteration:
            break
        if len(cyc) < 2:
            if cyc and G_evo.has_edge(cyc[0], cyc[0]):
                G_evo.remove_edge(cyc[0], cyc[0])
                broken += 1
            continue
        cyc_edges = [(cyc[i], cyc[(i + 1) % len(cyc)]) for i in range(len(cyc))]
        # 优先移除违背时间先后 (year(u) > year(v)) 的边，其次移除原图入度较低的源端
        worst = max(
            cyc_edges,
            key=lambda e: (
                (paper_year_by_id.get(e[0]) or 0) - (paper_year_by_id.get(e[1]) or 0),
                -G.in_degree(e[0]),
                e[0],
            ),
        )
        G_evo.remove_edge(*worst)
        broken += 1

    if not nx.is_directed_acyclic_graph(G_evo) or G_evo.number_of_edges() == 0:
        return {"main_path_ids": [], "main_path_edges": [], "is_dag": original_is_dag, "cycle_edges_broken": broken}

    topo = list(nx.topological_sort(G_evo))
    paths_from_src: dict[int, int] = {}
    for u in topo:
        preds = list(G_evo.predecessors(u))
        paths_from_src[u] = 1 if not preds else sum(paths_from_src[p] for p in preds)

    paths_to_sink: dict[int, int] = {}
    for u in reversed(topo):
        succs = list(G_evo.successors(u))
        paths_to_sink[u] = 1 if not succs else sum(paths_to_sink[s] for s in succs)

    spc_edge: dict[tuple[int, int], int] = {}
    for u, v in G_evo.edges():
        spc_edge[(u, v)] = max(1, paths_from_src[u] * paths_to_sink[v])

    # DAG 动态规划寻找全局累计 SPC 权重最大（且兼顾链路长度）的核心演进主路径
    best_score: dict[int, tuple[float, int]] = {}
    prev_node: dict[int, int | None] = {}
    for u in topo:
        preds = list(G_evo.predecessors(u))
        if not preds:
            best_score[u] = (0.0, 1)
            prev_node[u] = None
        else:
            best_p = None
            best_val = (-1.0, -1)
            for p in preds:
                ps, pl = best_score[p]
                # 对数阻尼防止单条爆炸组合吞并正常长主线，同时明显偏好高 SPC 主干
                cand = (ps + spc_edge[(p, u)] ** 0.65, pl + 1)
                if cand > best_val:
                    best_val = cand
                    best_p = p
            best_score[u] = best_val
            prev_node[u] = best_p

    # 在汇点（out_degree == 0 且链路长度 >= 2）中选择全局最优终点
    sinks = [u for u in topo if G_evo.out_degree(u) == 0 and best_score[u][1] >= 2]
    if not sinks:
        return {"main_path_ids": [], "main_path_edges": [], "is_dag": original_is_dag, "cycle_edges_broken": broken}

    end_node = max(sinks, key=lambda u: best_score[u])
    chain: list[int] = []
    cur: int | None = end_node
    while cur is not None:
        chain.append(cur)
        cur = prev_node.get(cur)
    chain.reverse()

    # 转换回原图 cites 方向（newer -> older），方便前端 O(1) 高亮对应引用边
    mp_edges = [
        {"source": chain[i + 1], "target": chain[i], "spc": int(spc_edge.get((chain[i], chain[i + 1]), 1))}
        for i in range(len(chain) - 1)
    ]
    return {
        "main_path_ids": chain,
        "main_path_edges": mp_edges,
        "is_dag": original_is_dag,
        "cycle_edges_broken": broken,
    }


def _compute_co_citations(G: nx.DiGraph, limit: int = 8) -> list[dict]:
    """共被引分析（Co-Citation）：统计经常被同一批后续论文同时引用的基石论文组合。"""
    pair_citers: dict[tuple[int, int], list[int]] = {}
    for src in G.nodes():
        cited = sorted(G.successors(src))
        for i in range(len(cited)):
            for j in range(i + 1, len(cited)):
                pair_citers.setdefault((cited[i], cited[j]), []).append(int(src))
    ranked = [
        {"source": a, "target": b, "count": len(citers), "citing_ids": citers[:8]}
        for (a, b), citers in pair_citers.items()
        if len(citers) >= 2
    ]
    ranked.sort(key=lambda x: (x["count"], -x["source"]), reverse=True)
    return ranked[:limit]


def _compute_structural_holes(
    G: nx.DiGraph,
    nodes_by_id: dict[int, dict],
    coupling_map: dict[tuple[int, int], dict],
    sim_lookup: dict[tuple[int, int], float] | None = None,
    limit: int = 5,
) -> list[dict]:
    """跨流派结构洞与融合空白点挖掘：识别分属不同社区、高语义相近/高影响力却尚无直接引用的跨界候选对。"""
    sim_map = sim_lookup or {}
    nids = [
        nid
        for nid, n in nodes_by_id.items()
        if n.get("doc_type") != "book" and (n.get("core_score", 0.0) >= 0.12 or n.get("in_degree", 0) + n.get("out_degree", 0) >= 2)
    ]
    cands: list[dict] = []
    for i in range(len(nids)):
        for j in range(i + 1, len(nids)):
            a, b = nids[i], nids[j]
            na, nb = nodes_by_id[a], nodes_by_id[b]
            if na["community"] == nb["community"]:
                continue
            if G.has_edge(a, b) or G.has_edge(b, a):
                continue
            key = (min(a, b), max(a, b))
            cp = coupling_map.get(key)
            shared_refs = int(cp.get("weight", 0)) if cp else 0
            jac = float(cp.get("jaccard", 0.0)) if cp else 0.0
            sem_sim = float(sim_map.get(key, 0.0))
            ya, yb = na.get("year") or 2020, nb.get("year") or 2020
            # 排除共享外引极高的同代孪生论文，聚焦真正有跨流派融合价值的结构洞
            if shared_refs >= 12 and abs(ya - yb) <= 1:
                continue
            frontier_bonus = 0.14 if max(ya, yb) >= 2021 else 0.04
            hole_score = round(
                0.34 * ((na.get("core_score", 0.0) + nb.get("core_score", 0.0)) / 2.0)
                + 0.42 * max(0.0, min(1.0, (sem_sim - 0.35) / 0.42))
                + min(0.16, jac * 1.4 + shared_refs * 0.025)
                + frontier_bonus,
                4,
            )
            cands.append(
                {
                    "paper_a": a,
                    "paper_b": b,
                    "comm_a": na.get("community_label") or f"主题簇 {na['community'] + 1}",
                    "comm_b": nb.get("community_label") or f"主题簇 {nb['community'] + 1}",
                    "score": hole_score,
                    "semantic_sim": round(sem_sim, 3),
                    "shared_refs": shared_refs,
                    "jaccard": round(jac, 3),
                }
            )
    cands.sort(key=lambda x: (x["score"], x["semantic_sim"], x["shared_refs"]), reverse=True)
    picked: list[dict] = []
    usage: dict[int, int] = {}
    for c in cands:
        a, b = c["paper_a"], c["paper_b"]
        if usage.get(a, 0) >= 2 or usage.get(b, 0) >= 2:
            continue
        picked.append(c)
        usage[a] = usage.get(a, 0) + 1
        usage[b] = usage.get(b, 0) + 1
        if len(picked) >= limit:
            break
    return picked


def _build_reading_roadmap(nodes: list[dict], main_path_ids: list[int]) -> list[dict]:
    """基于拓扑演进、基石核心度与年份，自动规划 3 阶段最优文献精读路线图。"""
    mp_set = set(main_path_ids)
    used: set[int] = set()

    # 阶段 1：奠基必读（基石论文按年份正序）
    s1_nodes = sorted(
        [n for n in nodes if n["role"] == "keystone"],
        key=lambda n: (n.get("year") or 9999, -n.get("in_degree", 0)),
    )[:6]
    if not s1_nodes:
        s1_nodes = sorted(nodes, key=lambda n: (n.get("core_score", 0.0), n.get("in_degree", 0)), reverse=True)[:4]
    s1_ids = [n["id"] for n in s1_nodes]
    used.update(s1_ids)

    # 阶段 2：脉络承接（演进主干 + 高介数枢纽）
    s2_nodes = sorted(
        [n for n in nodes if n["id"] not in used and (n["id"] in mp_set or n["role"] == "bridge")],
        key=lambda n: (
            1 if n["id"] in mp_set else 0,
            n.get("betweenness", 0.0) + n.get("core_score", 0.0),
            -(n.get("year") or 9999),
        ),
        reverse=True,
    )[:6]
    s2_nodes.sort(key=lambda n: (n.get("year") or 9999, -n.get("core_score", 0.0)))
    s2_ids = [n["id"] for n in s2_nodes]
    used.update(s2_ids)

    # 阶段 3：前沿实战（最新衍生与剩余前沿工作）
    s3_nodes = sorted(
        [n for n in nodes if n["id"] not in used],
        key=lambda n: (n.get("year") or 0, n.get("out_degree", 0), n.get("core_score", 0.0)),
        reverse=True,
    )[:6]
    s3_ids = [n["id"] for n in s3_nodes]

    stages = []
    if s1_ids:
        stages.append(
            {
                "stage": 1,
                "title": "阶段一 · 奠基必读",
                "subtitle": "高频被引基石论文，先建立核心概念与底层架构直觉",
                "paper_ids": s1_ids,
            }
        )
    if s2_ids:
        stages.append(
            {
                "stage": 2,
                "title": "阶段二 · 脉络承接",
                "subtitle": "沿主演进链与高介数枢纽，理清方法改良与流派分化",
                "paper_ids": s2_ids,
            }
        )
    if s3_ids:
        stages.append(
            {
                "stage": 3,
                "title": "阶段三 · 前沿实战",
                "subtitle": "最新衍生与应用突破，直接衔接实验复现与创新选题",
                "paper_ids": s3_ids,
            }
        )
    return stages


def _format_authors_short(authors_raw: object) -> str:
    """格式化 Paper.authors JSON 为简洁作者署名（如 Vaswani et al.），防止综述幻觉张冠李戴。"""
    names: list[str] = []
    if isinstance(authors_raw, list):
        for a in authors_raw:
            if isinstance(a, dict):
                nm = str(a.get("name") or "").strip()
            elif isinstance(a, str):
                nm = a.strip()
            else:
                nm = ""
            if nm:
                names.append(nm)
    elif isinstance(authors_raw, str) and authors_raw.strip():
        names = [x.strip() for x in re.split(r"[,;、]", authors_raw) if x.strip()]
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} & {names[1]}"
    return f"{names[0]} et al."


def _sig_tokens(norm_s: str) -> set[str]:
    return {w for w in norm_s.split() if len(w) >= 3 and w not in _STOP_WORDS}


def _match_short_punct_title(ct: str, raw_lower: str) -> bool:
    """对短标题（如 'layer normalization'）要求标点或引号边界，避免命中长标题子串。"""
    pat = r"(?:^|[\.\n:\"“‘\(])\s*" + re.escape(ct) + r"\s*(?:[\.,:\"”’\)\n]|$)"
    return bool(re.search(pat, raw_lower))


def _scan_book_citations(
    db: Session,
    book_paper: Paper,
    candidates: list[Paper],
    by_arxiv: dict[str, int],
    by_doi: dict[str, int],
    norm_titles: dict[int, str],
) -> set[int]:
    """对 0 Reference 行的超长教材/书籍（如 541 页 UDL），从 Bibliography/References 章节块做稳健引用兜底扫描。"""
    secs = db.query(Section.id, Section.kind, Section.title).filter(Section.paper_id == book_paper.id).all()
    bib_sec_ids = [
        sid
        for sid, kind, title in secs
        if kind == "references" or re.search(r"(bibliography|references|参考文献)", title or "", re.I)
    ]
    if bib_sec_ids:
        blk_rows = (
            db.query(Block.content)
            .filter(Block.paper_id == book_paper.id, Block.section_id.in_(bib_sec_ids))
            .all()
        )
    else:
        # 若无显式 Bibliography 章节，扫描末尾 15% 文本块
        total_blks = db.query(Block.id).filter(Block.paper_id == book_paper.id, Block.type == "text").count()
        tail_n = max(40, min(600, int(total_blks * 0.15)))
        blk_rows = (
            db.query(Block.content)
            .filter(Block.paper_id == book_paper.id, Block.type == "text")
            .order_by(Block.order.desc())
            .limit(tail_n)
            .all()
        )
    if not blk_rows:
        return set()

    joined = "\n".join(c for (c,) in blk_rows if c)
    # 合并跨行断字（如 "trans-\nformer" -> "transformer"）
    joined_unwrapped = re.sub(r"-\s*\n\s*", "", joined)
    raw_lower = joined_unwrapped.lower().replace("×", "x")
    norm_blob = f" {_norm_title(joined_unwrapped)} "

    found: set[int] = set()
    for ax in _ARXIV_RE.findall(joined_unwrapped):
        dst = by_arxiv.get(_base_arxiv(ax))
        if dst and dst != book_paper.id:
            found.add(dst)
    for dm in _DOI_RE.findall(joined_unwrapped):
        dst = by_doi.get(dm.rstrip(".").lower())
        if dst and dst != book_paper.id:
            found.add(dst)

    src_year = book_paper.year
    for cand in candidates:
        if cand.id == book_paper.id or cand.id in found:
            continue
        if src_year and cand.year and cand.year > src_year + 1:
            continue
        ct = norm_titles.get(cand.id, "")
        if not ct or len(ct) < 12:
            continue
        words = ct.split()
        if len(ct) >= 20 and len(words) >= 3 and f" {ct} " in norm_blob:
            found.add(cand.id)
        elif len(words) >= 2 and _match_short_punct_title(ct, raw_lower):
            found.add(cand.id)
    return found


def _label_communities(papers: list[Paper], comm_map: dict[int, int]) -> list[dict]:
    """无监督 c-TF-IDF 区分度关键词 + 通用学科概念表决，为任意领域社区生成精准且无碰撞的主题流派标签。"""
    comm_papers: dict[int, list[Paper]] = {}
    for p in papers:
        comm_papers.setdefault(comm_map.get(p.id, 0), []).append(p)

    # 计算跨社区文档频次 (IDF)，优先提取仅在当前社区高频出现的区分性术语（c-TF-IDF）
    def _extract_terms(p: Paper) -> list[tuple[str, str]]:
        t = canonicalize_paper_title(p.title or p.filename)
        tokens = [
            w
            for w in re.findall(r"[A-Za-z][A-Za-z0-9\-]{2,}|[\u4e00-\u9fff]{2,6}", t)
            if w.lower() not in _STOP_WORDS
        ]
        terms: list[tuple[str, str]] = []
        seen: set[str] = set()
        for w in tokens:
            wl = w.lower()
            if wl not in seen:
                seen.add(wl)
                terms.append((wl, w))
        for i in range(len(tokens) - 1):
            bg_disp = f"{tokens[i]} {tokens[i + 1]}"
            bg_low = bg_disp.lower()
            if bg_low not in seen and len(bg_disp) <= 26:
                seen.add(bg_low)
                terms.append((bg_low, bg_disp))
        return terms

    comm_term_tf: dict[int, dict[str, tuple[int, str]]] = {}
    term_comm_df: dict[str, int] = {}
    for cid, plist in comm_papers.items():
        tf_map: dict[str, tuple[int, str]] = {}
        for p in plist:
            for key, disp in _extract_terms(p):
                cnt, prev_disp = tf_map.get(key, (0, disp))
                tf_map[key] = (cnt + 1, prev_disp)
        comm_term_tf[cid] = tf_map
        for key in tf_map:
            term_comm_df[key] = term_comm_df.get(key, 0) + 1

    n_comms = max(1, len(comm_papers))

    def _top_ctfidf_terms(cid: int, k: int = 2) -> list[str]:
        tf_map = comm_term_tf.get(cid, {})
        scored_terms: list[tuple[float, str, str]] = []
        for key, (cnt, disp) in tf_map.items():
            idf = math.log(1.0 + n_comms / (1.0 + term_comm_df.get(key, 1)))
            bigram_bonus = 1.25 if " " in disp and cnt >= 2 else (0.75 if " " in disp else 1.0)
            scored_terms.append((cnt * idf * bigram_bonus, key, disp))
        scored_terms.sort(key=lambda x: (-x[0], -len(x[2])))
        picked: list[str] = []
        for _, key, disp in scored_terms:
            if any(key in p.lower() or p.lower() in key for p in picked):
                continue
            picked.append(disp)
            if len(picked) >= k:
                break
        return picked

    communities_meta: list[dict] = []
    used_labels: set[str] = set()
    for cid in sorted(comm_papers.keys()):
        plist = comm_papers[cid]
        concept_scores: dict[str, float] = {}
        concept_docs: dict[str, int] = {}
        for p in plist:
            title_s = canonicalize_paper_title(p.title or p.filename)
            abs_s = (p.abstract or "")[:400]
            for lbl, pat in _BROAD_CONCEPT_RULES:
                t_hits = len(pat.findall(title_s))
                a_hits = len(pat.findall(abs_s))
                if t_hits > 0 or a_hits > 0:
                    concept_docs[lbl] = concept_docs.get(lbl, 0) + 1
                    concept_scores[lbl] = concept_scores.get(lbl, 0.0) + min(3.6, t_hits * 2.2) + min(1.0, a_hits * 0.4)

        ranked = sorted(
            concept_scores.items(),
            key=lambda kv: (concept_docs.get(kv[0], 0), kv[1]),
            reverse=True,
        )
        ctfidf = _top_ctfidf_terms(cid, k=2)
        base_label = ""
        for cand_lbl, sc in ranked:
            doc_cnt = concept_docs.get(cand_lbl, 0)
            if len(plist) == 1:
                if sc >= 1.8:
                    base_label = cand_lbl
                    break
            elif doc_cnt >= max(2, int(len(plist) * 0.3)) or sc >= 3.6:
                base_label = cand_lbl
                break

        if base_label:
            # 若存在高区分度 c-TF-IDF 词则作为精准后缀区分流派细分方向
            label = base_label
            if label in used_labels:
                suffix = f"（{ctfidf[0]}）" if ctfidf else f" #{cid + 1}"
                label = f"{label}{suffix}"
        else:
            label = " / ".join(ctfidf) if ctfidf else f"研究簇 #{cid + 1}"
            if label in used_labels:
                label = f"{label} #{cid + 1}"

        used_labels.add(label)
        communities_meta.append(
            {
                "id": cid,
                "label": label,
                "count": len(plist),
                "keywords": ctfidf,
            }
        )
    return communities_meta


def hydrate_graph_data(
    db: Session,
    graph: CitationGraph,
    *,
    live_papers_cache: dict[int, Paper] | None = None,
) -> dict:
    """返回图谱前实时水合最新文献标题/年份/会议/作者并校验 owner_id 归属，消除全大写标题与 404 死链。"""
    raw_data = graph.data or {}
    nodes_raw = raw_data.get("nodes") or []
    if not nodes_raw:
        return raw_data

    nids = [int(n["id"]) for n in nodes_raw if n.get("id") is not None]
    if live_papers_cache is not None:
        live_papers = live_papers_cache
    else:
        live_papers = {
            p.id: p
            for p in db.query(Paper)
            .filter(Paper.id.in_(nids), Paper.owner_id == graph.user_id)
            .all()
        }
    hydrated_nodes = []
    for n in nodes_raw:
        nid = int(n["id"])
        p = live_papers.get(nid)
        item = dict(n)
        if p:
            item["title"] = canonicalize_paper_title(p.title or p.filename)
            item["year"] = p.year
            item["venue"] = p.venue or item.get("venue") or ""
            item["arxiv_id"] = p.arxiv_id or item.get("arxiv_id") or ""
            item["doc_type"] = p.doc_type or "paper"
            item["authors_short"] = _format_authors_short(p.authors)
            item["deleted"] = False
        else:
            item["title"] = canonicalize_paper_title(str(item.get("title") or f"文献 #{nid}"))
            item["deleted"] = True
        hydrated_nodes.append(item)

    out = dict(raw_data)
    out["nodes"] = hydrated_nodes
    return out


def build_citation_graph(
    db: Session,
    user_id: int,
    *,
    paper_ids: list[int] | None = None,
    name: str = "局域文献引用图谱",
    persist: bool = True,
    reuse_same_default: bool = True,
) -> CitationGraph:
    """解析批量文献之间的引用关系，用加权图论算法计算中心性、社区流派与基石/枢纽/衍生/边缘角色。"""
    pq = db.query(Paper).filter(Paper.owner_id == user_id, Paper.status == "ready")
    if paper_ids:
        pq = pq.filter(Paper.id.in_(paper_ids))
    papers = pq.order_by(Paper.year.asc(), Paper.id.asc()).all()
    if not papers:
        raise ValueError("没有可用于构建图谱的已解析论文")

    # 预建快速索引（arXiv 去版本号 / DOI 小写 / 规范化标题 / 显著词集合 / 年份表）
    paper_ids_all = [p.id for p in papers]
    paper_year_by_id = {p.id: p.year for p in papers}
    by_arxiv = {_base_arxiv(p.arxiv_id): p.id for p in papers if p.arxiv_id}
    by_doi = {p.doi.strip().lower(): p.id for p in papers if p.doi}
    norm_titles = {p.id: _norm_title(canonicalize_paper_title(p.title or p.filename)) for p in papers}
    title_toks = {pid: _sig_tokens(nt) for pid, nt in norm_titles.items()}

    G = nx.DiGraph()
    for p in papers:
        clean_title = canonicalize_paper_title(p.title or p.filename)
        G.add_node(
            p.id,
            title=clean_title,
            year=p.year or 0,
            venue=p.venue or "",
            arxiv_id=p.arxiv_id or "",
        )

    edges: list[dict] = []
    seen_edges: set[tuple[int, int]] = set()

    # 列投影加载 Reference，跳过体积庞大的 cite_contexts / quality JSON 提升性能
    ref_rows = (
        db.query(
            Reference.id,
            Reference.paper_id,
            Reference.raw_text,
            Reference.title,
            Reference.year,
            Reference.doi,
            Reference.arxiv_id,
            Reference.matched_paper_id,
        )
        .filter(Reference.paper_id.in_(paper_ids_all))
        .all()
    )

    ref_count_by_paper: dict[int, int] = {pid: 0 for pid in paper_ids_all}
    internal_matched_ref_ids: set[int] = set()
    matched_updates: dict[int, int] = {}

    for ref_id, src_id, raw_text, ref_title, stored_year, ref_doi, ref_arxiv, prev_matched in ref_rows:
        ref_count_by_paper[src_id] = ref_count_by_paper.get(src_id, 0) + 1
        src_year = paper_year_by_id.get(src_id)
        raw_s = raw_text or ""
        is_merged = len(raw_s) > 260
        raw_lower = raw_s.lower().replace("×", "x")
        raw_norm = _norm_title(raw_s)
        raw_padded = f" {raw_norm} "
        rt = _norm_title(ref_title or "")
        rt_toks = _sig_tokens(rt) if len(rt) >= 12 else set()

        matched_dsts: list[int] = []

        # 1) 精确 arXiv ID（支持单条与合并多条，同时扫描 raw_text 里的 arXiv: / CoRR abs/）
        cand_arxivs = []
        if ref_arxiv:
            cand_arxivs.append(ref_arxiv)
        cand_arxivs.extend(_ARXIV_RE.findall(raw_s))
        for ax in cand_arxivs:
            dst = by_arxiv.get(_base_arxiv(ax))
            if dst and dst != src_id and dst not in matched_dsts:
                matched_dsts.append(dst)

        # 2) 精确 DOI（支持单条与合并多条）
        cand_dois = []
        if ref_doi:
            cand_dois.append(ref_doi)
        cand_dois.extend(_DOI_RE.findall(raw_s))
        for dm in cand_dois:
            dst = by_doi.get(dm.rstrip(".").strip().lower())
            if dst and dst != src_id and dst not in matched_dsts:
                matched_dsts.append(dst)

        # 3) 标题匹配：若尚未命中，或者当前是合并多条参考文献（如 RoFormer / U-Net），继续扫描全部候选
        if not matched_dsts or is_merged:
            clean_ref_year = None if is_merged else (extract_ref_year(raw_s) or stored_year)
            single_ref_ax = "" if is_merged else _base_arxiv(ref_arxiv)
            for cand in papers:
                if cand.id == src_id or cand.id in matched_dsts:
                    continue
                # 明确指向不同 arXiv 编号时（仅针对单条非合并文献），跳过
                if single_ref_ax and cand.arxiv_id and single_ref_ax != _base_arxiv(cand.arxiv_id):
                    continue
                # 防止不可能的时间倒流（容忍 2 年预印本→会议正式出版跨度）
                if clean_ref_year and cand.year and clean_ref_year < cand.year - 2:
                    continue
                if src_year and cand.year and cand.year > src_year + 1:
                    continue

                ct = norm_titles.get(cand.id, "")
                if len(ct) < 12:
                    continue
                c_words = ct.split()
                hit = False

                # 3a) 长标题全字边界命中原文（覆盖双栏/合并条目）
                if len(ct) >= 20 and len(c_words) >= 3 and f" {ct} " in raw_padded:
                    hit = True
                # 3b) 短标题（如 "Layer Normalization"）需标点边界或抽取标题精确一致，杜绝子串误连
                elif len(c_words) >= 2 and (
                    (rt and rt == ct)
                    or _match_short_punct_title(ct, raw_lower)
                ):
                    hit = True
                # 3c) 抽取标题词序模糊匹配（快速词交集预筛 + 长度比门禁 + token_sort >= 85）
                elif len(rt) >= 12:
                    ratio_len = min(len(ct), len(rt)) / max(len(ct), len(rt))
                    if ratio_len >= 0.65:
                        c_toks = title_toks.get(cand.id, set())
                        if not c_toks or len(c_toks & rt_toks) >= max(1, min(2, len(c_toks) // 2)):
                            if fuzz.token_sort_ratio(ct, rt) >= 85:
                                hit = True

                if hit:
                    matched_dsts.append(cand.id)
                    if not is_merged:
                        break

        if matched_dsts:
            internal_matched_ref_ids.add(ref_id)
            primary_dst = matched_dsts[0]
            if prev_matched != primary_dst:
                matched_updates[ref_id] = primary_dst
            for dst_id in matched_dsts:
                if dst_id != src_id and (src_id, dst_id) not in seen_edges:
                    seen_edges.add((src_id, dst_id))
                    G.add_edge(src_id, dst_id, kind="cites", weight=3.0)
                    edges.append({"source": src_id, "target": dst_id, "kind": "cites", "weight": 3.0})

    # 4) 0 Reference 行的教材/扫描件/解析稀疏文献兜底块级引用扫描
    for p in papers:
        if ref_count_by_paper.get(p.id, 0) == 0:
            book_hits = _scan_book_citations(db, p, papers, by_arxiv, by_doi, norm_titles)
            for dst_id in sorted(book_hits):
                if dst_id != p.id and (p.id, dst_id) not in seen_edges:
                    seen_edges.add((p.id, dst_id))
                    G.add_edge(p.id, dst_id, kind="cites", weight=3.0)
                    edges.append({"source": p.id, "target": dst_id, "kind": "cites", "weight": 3.0})

    # 批量写回 Reference.matched_paper_id（单次 bulk_update_mappings 替代 N+1 UPDATE 循环）
    if persist and matched_updates:
        db.bulk_update_mappings(
            Reference,
            [{"id": rid, "matched_paper_id": dst_id} for rid, dst_id in matched_updates.items()],
        )

    # 4.5) 为已命中的直接引用边加载真实正文引用上下文（仅查询命中的 ~80 条 Reference，毫秒级无负担）
    edge_contexts_map: dict[tuple[int, int], list[dict]] = {}
    if internal_matched_ref_ids:
        ctx_rows = (
            db.query(Reference.id, Reference.paper_id, Reference.matched_paper_id, Reference.cite_contexts)
            .filter(Reference.id.in_(list(internal_matched_ref_ids)))
            .all()
        )
        for rid, src_id, dst_id, raw_ctxs in ctx_rows:
            eff_dst = matched_updates.get(rid, dst_id)
            if not eff_dst or (src_id, eff_dst) not in seen_edges:
                continue
            packed = _pack_cite_contexts(raw_ctxs, max_items=3)
            if packed:
                bucket = edge_contexts_map.setdefault((src_id, eff_dst), [])
                for item in packed:
                    if len(bucket) < 3:
                        bucket.append(item)

    # 5) 文献耦合边（Bibliographic Coupling）：扫描 raw_text 补全 arXiv/DOI + Jaccard 归一化，避免与库内直接引用双重计权
    ext_refs_by_paper: dict[int, set[str]] = {pid: set() for pid in paper_ids_all}
    for ref_id, src_id, raw_text, ref_title, _yr, ref_doi, ref_arxiv, _pm in ref_rows:
        if ref_id in internal_matched_ref_ids:
            continue
        ax = _base_arxiv(ref_arxiv)
        if not ax and raw_text:
            ax_hits = _ARXIV_RE.findall(raw_text)
            if ax_hits:
                ax = _base_arxiv(ax_hits[0])
        if ax:
            key = f"ax:{ax}"
        else:
            doi_clean = (ref_doi or "").strip().lower()
            if not doi_clean and raw_text:
                dm = _DOI_RE.findall(raw_text)
                if dm:
                    doi_clean = dm[0].rstrip(".").strip().lower()
            if doi_clean:
                key = f"doi:{doi_clean}"
            else:
                nt = _norm_title(ref_title or "")[:52]
                key = nt if len(nt) >= 14 else ""
        if key:
            ext_refs_by_paper.setdefault(src_id, set()).add(key)

    coupling_edges: list[dict] = []
    for i in range(len(paper_ids_all)):
        for j in range(i + 1, len(paper_ids_all)):
            a, b = paper_ids_all[i], paper_ids_all[j]
            if (a, b) in seen_edges or (b, a) in seen_edges:
                continue
            sa, sb = ext_refs_by_paper.get(a, set()), ext_refs_by_paper.get(b, set())
            if not sa or not sb:
                continue
            shared = len(sa & sb)
            if shared >= 2:
                jaccard = shared / max(1, len(sa | sb))
                coupling_edges.append(
                    {
                        "source": a,
                        "target": b,
                        "kind": "coupling",
                        "weight": shared,
                        "jaccard": round(jaccard, 4),
                    }
                )
    coupling_edges.sort(key=lambda e: (e["weight"], e["jaccard"]), reverse=True)
    top_couplings = coupling_edges[:25]
    edges.extend(top_couplings)

    # 5.5) 本地 Chroma 语义相似层（零 API 成本）：既兜底稀疏/新传语料不断连，又为跨流派结构洞提供精确语义重叠度
    meta_vecs = _load_chroma_meta_embeddings(paper_ids_all)
    sem_edges, sim_lookup = _compute_semantic_edges(
        paper_ids_all, meta_vecs, seen_edges, threshold=0.63, limit=16
    )
    coupling_pair_set = {(min(e["source"], e["target"]), max(e["source"], e["target"])) for e in top_couplings}
    sem_edges_unique = [
        e for e in sem_edges if (min(e["source"], e["target"]), max(e["source"], e["target"])) not in coupling_pair_set
    ]
    edges.extend(sem_edges_unique)

    # 6) 图论指标计算：PageRank、HITS、介数中心性、Burt 结构洞约束系数、加权 Louvain 社区发现
    try:
        pr = nx.pagerank(G, alpha=0.85) if len(G.nodes) > 0 else {}
    except Exception:  # noqa: BLE001
        pr = {n: 1.0 / max(1, len(G.nodes)) for n in G.nodes}
    try:
        hubs, auths = nx.hits(G, max_iter=100, normalized=True) if G.number_of_edges() > 0 else ({}, {})
    except Exception:  # noqa: BLE001
        hubs, auths = {}, {}
    btw = nx.betweenness_centrality(G) if len(G.nodes) >= 3 else {n: 0.0 for n in G.nodes}

    ug = nx.Graph()
    for n in G.nodes:
        ug.add_node(n)
    for u, v in G.edges():
        # 直接引用赋予更高权重（3.0 + 引用频次增益），确保社区划分忠实于真实引用血脉
        ctxs_uv = edge_contexts_map.get((u, v), [])
        ug.add_edge(u, v, weight=round(3.0 + min(1.5, 0.35 * max(0, len(ctxs_uv) - 1)), 2))
    for ce in top_couplings:
        if not ug.has_edge(ce["source"], ce["target"]):
            cw = round(min(1.4, 0.35 + 0.12 * ce["weight"] + 1.2 * ce["jaccard"]), 3)
            ug.add_edge(ce["source"], ce["target"], weight=cw)
    for se in sem_edges_unique:
        if not ug.has_edge(se["source"], se["target"]):
            ug.add_edge(se["source"], se["target"], weight=round(min(0.95, se["similarity"]), 3))

    try:
        raw_constraint = nx.constraint(ug, weight="weight") if ug.number_of_edges() > 0 else {}
        burt_constraint = {
            n: (round(float(v), 4) if (v is not None and not math.isnan(float(v))) else 1.0)
            for n, v in raw_constraint.items()
        }
    except Exception:  # noqa: BLE001
        burt_constraint = {n: 1.0 for n in G.nodes}

    comm_map: dict[int, int] = {n: 0 for n in G.nodes}
    modularity_q = 0.0
    try:
        if ug.number_of_edges() > 0:
            if hasattr(nx.community, "louvain_communities"):
                comms = list(nx.community.louvain_communities(ug, weight="weight", seed=42))
            else:
                comms = list(nx.community.greedy_modularity_communities(ug, weight="weight"))
            comms.sort(key=len, reverse=True)
            for cid, comp in enumerate(comms):
                for n in comp:
                    comm_map[n] = cid
            modularity_q = round(float(nx.community.modularity(ug, comms, weight="weight")), 4)
    except Exception:  # noqa: BLE001
        pass
    try:
        avg_clustering = round(float(nx.average_clustering(ug)), 4) if len(ug.nodes) >= 3 else 0.0
    except Exception:  # noqa: BLE001
        avg_clustering = 0.0

    # 为直接引用边补充原文引证与确定性引用意图分类（按引用频次增强权重）
    intent_counts = {"foundation": 0, "method_extend": 0, "baseline_compare": 0, "background": 0}
    cited_with_context_count = 0
    for e in edges:
        if e.get("kind") != "cites":
            continue
        ctxs = edge_contexts_map.get((e["source"], e["target"]), [])
        intent = _classify_citation_intent(ctxs, target_in_degree=G.in_degree(e["target"]))
        e["intent"] = intent
        e["cite_count"] = max(1, len(ctxs))
        e["weight"] = round(3.0 + min(2.0, 0.5 * max(0, len(ctxs) - 1)), 2)
        e["contexts"] = ctxs
        intent_counts[intent] = intent_counts.get(intent, 0) + 1
        if ctxs:
            cited_with_context_count += 1

    # 6.5) SPC 演进主路径分析（Main Path）与共被引分析
    main_path_info = _compute_main_path_spc(G, paper_year_by_id)
    co_citations = _compute_co_citations(G, limit=8)

    communities_meta = _label_communities(papers, comm_map)
    comm_label_by_id = {c["id"]: c["label"] for c in communities_meta}

    # 7) 混合核心度（兼顾直接被引入度与 PageRank，修正 DAG 零出度汇点偏差）与严格语义四类角色划分
    max_in = max((G.in_degree(p.id) for p in papers), default=0)
    max_pr = max((pr.get(p.id, 0.0) for p in papers), default=0.0)
    core_scores: dict[int, float] = {}
    for p in papers:
        ind = G.in_degree(p.id)
        in_norm = (ind / max_in) if max_in > 0 else 0.0
        pr_norm = (pr.get(p.id, 0.0) / max_pr) if max_pr > 0 else 0.0
        core_scores[p.id] = round(0.58 * in_norm + 0.42 * pr_norm, 4)

    # 社区内最高被引入度（用于识别独立学科簇的源头基石，避免零出度奠基文被误标为枢纽）
    comm_max_in: dict[int, int] = {}
    for p in papers:
        cid = comm_map.get(p.id, 0)
        comm_max_in[cid] = max(comm_max_in.get(cid, 0), G.in_degree(p.id))

    cs_sorted = sorted(core_scores.values(), reverse=True)
    ks_idx = min(len(cs_sorted) - 1, max(0, int(len(cs_sorted) * 0.28)))
    core_cutoff = cs_sorted[ks_idx] if cs_sorted else 0.0
    # 平滑自适应被引入度门槛（无 N=10 断崖）
    adaptive_in_min = max(2, min(4, int(round(max_in * 0.25)))) if max_in >= 2 else 1

    nodes: list[dict] = []
    keystone_ids: list[int] = []
    bridge_ids: list[int] = []
    derivative_ids: list[int] = []
    peripheral_ids: list[int] = []

    for p in papers:
        ind = G.in_degree(p.id)
        outd = G.out_degree(p.id)
        raw_pr = pr.get(p.id, 0.0)
        p_rank = round(raw_pr, 4)
        b_cent = round(btw.get(p.id, 0.0), 4)
        cid = comm_map.get(p.id, 0)
        cscore = core_scores.get(p.id, 0.0)
        is_cluster_root = ind >= 2 and outd == 0 and ind == comm_max_in.get(cid, 0)
        is_founding_root = ind >= adaptive_in_min and outd == 0

        is_keystone = (ind >= adaptive_in_min and cscore + 1e-9 >= core_cutoff) or is_cluster_root or is_founding_root

        if is_keystone:
            role = "keystone"
            keystone_ids.append(p.id)
        elif (ind >= 1 and outd >= 1) or b_cent > 0.02:
            # 严格承上启下（既有上游引用又有下游被引，或高介数中心性）才划为枢纽
            role = "bridge"
            bridge_ids.append(p.id)
        elif outd >= 1 and ind == 0:
            role = "derivative"
            derivative_ids.append(p.id)
        else:
            role = "peripheral"
            peripheral_ids.append(p.id)

        nodes.append(
            {
                "id": p.id,
                "title": canonicalize_paper_title(p.title or p.filename),
                "year": p.year,
                "venue": p.venue or "",
                "arxiv_id": p.arxiv_id or "",
                "doc_type": p.doc_type or "paper",
                "authors_short": _format_authors_short(p.authors),
                "in_degree": ind,
                "out_degree": outd,
                "pagerank": p_rank,
                "core_score": cscore,
                "authority": round(float(auths.get(p.id, 0.0)), 4),
                "hub": round(float(hubs.get(p.id, 0.0)), 4),
                "betweenness": b_cent,
                "constraint": burt_constraint.get(p.id, 1.0),
                "community": cid,
                "community_label": comm_label_by_id.get(cid, f"主题簇 {cid + 1}"),
                "role": role,
                "deleted": False,
            }
        )

    # 默认按核心度 & 被引入度降序排列，首屏表格直接展示领域最核心论文
    nodes.sort(key=lambda n: (n["in_degree"], n["core_score"], n["pagerank"], -(n["year"] or 9999)), reverse=True)

    nodes_by_id_map = {n["id"]: n for n in nodes}
    coupling_lookup = {
        (min(e["source"], e["target"]), max(e["source"], e["target"])): e
        for e in top_couplings
    }
    structural_holes = _compute_structural_holes(
        G, nodes_by_id_map, coupling_lookup, sim_lookup=sim_lookup, limit=5
    )
    reading_roadmap = _build_reading_roadmap(nodes, main_path_info["main_path_ids"])

    data = {
        "nodes": nodes,
        "edges": edges,
        "communities": communities_meta,
        "main_path": main_path_info,
        "co_citations": co_citations,
        "structural_holes": structural_holes,
        "reading_roadmap": reading_roadmap,
        "metrics": {
            "node_count": len(nodes),
            "edge_count": sum(1 for e in edges if e.get("kind") == "cites"),
            "coupling_count": sum(1 for e in edges if e.get("kind") == "coupling"),
            "semantic_count": sum(1 for e in edges if e.get("kind") == "semantic"),
            "density": round(nx.density(G), 4) if len(nodes) > 1 else 0.0,
            "modularity_q": modularity_q,
            "avg_clustering": avg_clustering,
            "main_path_ids": main_path_info["main_path_ids"],
            "main_path_length": len(main_path_info["main_path_ids"]),
            "is_dag": main_path_info["is_dag"],
            "cited_with_context_count": cited_with_context_count,
            "intent_counts": intent_counts,
            "keystone_ids": keystone_ids,
            "bridge_ids": bridge_ids,
            "derivative_ids": derivative_ids,
            "peripheral_ids": peripheral_ids,
        },
    }

    if not persist:
        return CitationGraph(
            id=0,
            user_id=user_id,
            name=name,
            paper_ids=paper_ids_all,
            data=data,
        )

    clean_name = (name or "").strip() or "局域文献引用图谱"
    sorted_target_ids = sorted(paper_ids_all)

    # 若使用默认图谱名且论文集合完全一致，原地更新既有图谱避免产生大量重复空白记录
    if reuse_same_default and clean_name in _DEFAULT_GRAPH_NAMES:
        existing_rows = (
            db.query(CitationGraph)
            .filter(CitationGraph.user_id == user_id)
            .order_by(CitationGraph.id.desc())
            .all()
        )
        for ex in existing_rows:
            if (ex.name or "").strip() in _DEFAULT_GRAPH_NAMES and sorted(ex.paper_ids or []) == sorted_target_ids:
                ex.name = clean_name
                ex.paper_ids = paper_ids_all
                ex.data = data
                flag_modified(ex, "data")
                db.commit()
                db.refresh(ex)
                return ex

    graph = CitationGraph(
        user_id=user_id,
        name=clean_name,
        paper_ids=paper_ids_all,
        data=data,
    )
    db.add(graph)
    db.commit()
    db.refresh(graph)
    return graph


def _validate_survey_refs(text: str, valid_ids: set[int]) -> str:
    """移除综述中编造的不存在 [P#] 编号，保障引用 100% 可点击追溯。"""
    def _repl(m: re.Match[str]) -> str:
        pid = int(m.group(1))
        return m.group(0) if pid in valid_ids else ""

    return re.sub(r"\[P(\d+)\]", _repl, text or "", flags=re.I)


def _generate_survey_from_snapshot(
    graph_data: dict,
    paper_snaps: list[dict],
) -> str:
    nodes_by_id = {int(n["id"]): n for n in (graph_data.get("nodes") or []) if n.get("id") is not None}
    cites_edges = [e for e in (graph_data.get("edges") or []) if e.get("kind") == "cites"]
    paper_titles = {p["id"]: p["title"] for p in paper_snaps}

    def _importance(p: dict) -> tuple[int, float, int]:
        n = nodes_by_id.get(p["id"], {})
        return (int(n.get("in_degree") or 0), float(n.get("core_score") or n.get("pagerank") or 0.0), int(p["year"] or 0))

    if len(paper_snaps) > 30:
        newest = sorted(paper_snaps, key=lambda x: (x["year"] or 0, x["id"]), reverse=True)[:10]
        newest_ids = {p["id"] for p in newest}
        core = sorted([p for p in paper_snaps if p["id"] not in newest_ids], key=_importance, reverse=True)[:20]
        selected_papers = sorted(newest + core, key=lambda x: (x["year"] or 9999, x["id"]))
    else:
        selected_papers = sorted(paper_snaps, key=lambda x: (x["year"] or 9999, x["id"]))

    selected_ids = {p["id"] for p in selected_papers}
    paper_briefs = []
    for p in selected_papers:
        n = nodes_by_id.get(p["id"], {})
        role = n.get("role", "paper")
        authors_str = p["authors_short"] or "作者未注明"
        venue_str = f" · {p['venue']}" if p["venue"] else ""
        comm_str = n.get("community_label") or ""
        paper_briefs.append(
            f"[P{p['id']}] ({p['year'] or '?'}{venue_str} | 作者={authors_str} | 角色={role} | 流派={comm_str} | "
            f"入度={n.get('in_degree', 0)}, 核心度={n.get('core_score', n.get('pagerank', 0))})\n"
            f"标题：《{paper_titles[p['id']]}》\n摘要：{(p['abstract'] or '（无摘要）')[:340]}"
        )

    valid_cites = [e for e in cites_edges if e.get("source") in selected_ids and e.get("target") in selected_ids]
    valid_cites.sort(
        key=lambda e: (nodes_by_id.get(e["target"], {}).get("in_degree", 0), e.get("cite_count", 1), e["source"]),
        reverse=True,
    )
    edge_lines = [
        f"- [P{e['source']}] 《{paper_titles.get(e['source'], e['source'])}》 -> ({e.get('intent', 'cites')}) -> [P{e['target']}] 《{paper_titles.get(e['target'], e['target'])}》"
        for e in valid_cites[:65]
    ]
    mp_ids = (graph_data.get("main_path") or {}).get("main_path_ids") or []
    mp_line = " → ".join(f"[P{pid}]《{paper_titles.get(pid, pid)}》" for pid in mp_ids if pid in paper_titles)

    prompt = (
        "你是严谨的 AI4S 学术综述专家。请严格基于以下局部文献集合、SPC 演进主路径与真实引用拓扑关系，撰写一篇结构清晰、零幻觉的领域演进综述（800-1150字，使用标准 Markdown 排版）。\n"
        "硬性约束：\n"
        "1. 严格以「文献列表」给出的作者、年份、标题、摘要和引用边为准，**严禁凭记忆猜作者或张冠李戴**；\n"
        "2. 清晰梳理演进脉络：先阐明图论算法挖掘出的「基石论文（keystone）」核心突破与演进主干，再通过真实引用边串联「枢纽/衍生论文（bridge/derivative）」的流派分化与技术演进，最后归纳尚未解决的共同局限与跨流派融合方向；\n"
        "3. 每条具体事实或观点末尾必须标注来源，格式严格使用单个方括号 `[P论文ID]`（多篇并列写成 `[P1][P2]`，严禁编造列表中不存在的 ID）；\n"
        "4. 使用三个 `###` 三级标题分节：`### 一、研究主线与基石突破`、`### 二、技术演进与流派对比`、`### 三、当前局限与演进趋势`。\n\n"
        + (f"SPC 算法提取的核心演进主干：{mp_line}\n\n" if mp_line else "")
        + f"文献列表（共 {len(selected_papers)} 篇）：\n{chr(10).join(paper_briefs)}\n\n"
        f"直接引用关系（共 {len(edge_lines)} 条）：\n{chr(10).join(edge_lines) or '（当前批内直接引用边较少，按年份与摘要演进梳理）'}"
    )
    try:
        with llm.caller_scope("GraphAgent"):
            survey = llm.complete(
                prompt,
                model=settings.llm_model_strong,
                temperature=0.15,
                max_tokens=2800,
                enable_thinking=False,
            )
    except Exception as exc:  # noqa: BLE001
        log.warning("generate_survey LLM failed: %s", exc)
        raise RuntimeError(f"领域综述生成失败：{exc}") from exc

    clean_survey = _validate_survey_refs((survey or "").strip(), selected_ids)
    if not clean_survey:
        raise RuntimeError("模型未返回有效综述内容，请稍后重试")
    return clean_survey


def generate_survey(db: Session, graph: CitationGraph) -> str:
    """兼容同步调用入口：生成严格忠实于元数据的领域综述并写库。"""
    papers = db.query(Paper).filter(Paper.id.in_(graph.paper_ids or []), Paper.owner_id == graph.user_id).all()
    if not papers:
        raise RuntimeError("图谱中已无有效文献，请重新构建图谱")
    snaps = [
        {
            "id": p.id,
            "title": canonicalize_paper_title(p.title or p.filename),
            "year": p.year,
            "venue": p.venue or "",
            "authors_short": _format_authors_short(p.authors),
            "abstract": p.abstract or "",
        }
        for p in papers
    ]
    clean_survey = _generate_survey_from_snapshot(graph.data or {}, snaps)
    graph.survey = clean_survey
    db.commit()
    return clean_survey


def generate_survey_by_id(graph_id: int, user_id: int) -> str:
    """非阻塞短生命周期会话版：读取快照 → 释放 DB → 调 LLM → 短事务写回。"""
    with SessionLocal() as db:
        g = db.query(CitationGraph).filter(CitationGraph.id == graph_id, CitationGraph.user_id == user_id).first()
        if not g:
            raise LookupError("图谱不存在")
        papers = db.query(Paper).filter(Paper.id.in_(g.paper_ids or []), Paper.owner_id == user_id).all()
        if not papers:
            raise RuntimeError("图谱中已无有效文献，请重新构建图谱")
        g_data = dict(g.data or {})
        snaps = [
            {
                "id": p.id,
                "title": canonicalize_paper_title(p.title or p.filename),
                "year": p.year,
                "venue": p.venue or "",
                "authors_short": _format_authors_short(p.authors),
                "abstract": p.abstract or "",
            }
            for p in papers
        ]

    clean_survey = _generate_survey_from_snapshot(g_data, snaps)

    with SessionLocal() as db:
        g = db.query(CitationGraph).filter(CitationGraph.id == graph_id, CitationGraph.user_id == user_id).first()
        if g:
            g.survey = clean_survey
            db.commit()
    return clean_survey


def normalize_future_work(raw: dict | None, *, valid_paper_ids: set[int] | None = None) -> dict:
    """规范化 Future Work JSON：统一评分、gap_type、supporting_papers，并校验合法 P# 与语义去重。"""
    import json

    data = raw if isinstance(raw, dict) else {}
    resolved = data.get("resolved_ideas")
    resolved_list: list[dict] = []
    if isinstance(resolved, list):
        for x in resolved:
            if not isinstance(x, dict) or not str(x.get("idea") or "").strip():
                continue
            deg = str(x.get("resolution_degree") or "partially_solved").strip().lower()
            if deg not in ("fully_solved", "partially_solved"):
                deg = "partially_solved"
            resolved_list.append(
                {
                    "idea": str(x.get("idea") or "").strip(),
                    "origin_paper": str(x.get("origin_paper") or "").strip(),
                    "resolved_by": str(x.get("resolved_by") or "").strip(),
                    "resolution_degree": deg,
                }
            )

    def _unpack_supporting(sp: object) -> list[str]:
        raw_items: list[str] = []
        if isinstance(sp, str) and sp.strip():
            s = sp.strip()
            if s.startswith("["):
                try:
                    parsed = json.loads(s)
                    if isinstance(parsed, list):
                        raw_items = [str(x).strip() for x in parsed if str(x).strip()]
                except Exception:  # noqa: BLE001
                    raw_items = [s]
            else:
                raw_items = [s]
        elif isinstance(sp, list):
            for el in sp:
                es = str(el or "").strip()
                if not es:
                    continue
                if es.startswith("["):
                    try:
                        parsed = json.loads(es)
                        if isinstance(parsed, list):
                            raw_items.extend(str(x).strip() for x in parsed if str(x).strip())
                            continue
                    except Exception:  # noqa: BLE001
                        pass
                raw_items.append(es)

        out: list[str] = []
        seen_sp: set[str] = set()
        for item in raw_items:
            pids = re.findall(r"P(\d+)", item, re.I)
            if pids:
                for num in pids:
                    if valid_paper_ids is not None and int(num) not in valid_paper_ids:
                        continue
                    tag = f"P{num}"
                    if tag not in seen_sp:
                        seen_sp.add(tag)
                        out.append(tag)
            else:
                clean = item.strip("[]\"' ")
                if clean and clean not in seen_sp:
                    seen_sp.add(clean)
                    out.append(clean)
        return out

    def _clamp_score(val: object, default: int = 4) -> int:
        try:
            return max(1, min(5, int(round(float(val)))))  # type: ignore[arg-type]
        except Exception:  # noqa: BLE001
            return default

    valid_gaps = {"unresolved_limitation", "cross_community_bridge", "scaling_bottleneck", "evaluation_gap"}
    open_dirs = data.get("open_directions")
    normalized_open: list[dict] = []
    if isinstance(open_dirs, list):
        for item in open_dirs:
            if not isinstance(item, dict):
                continue
            direction = str(item.get("direction") or "").strip()
            rationale = str(item.get("rationale") or "").strip()
            if not direction:
                continue
            # 语义去重：过滤高度重合的方向条目
            if any(fuzz.token_set_ratio(direction.lower(), prev["direction"].lower()) >= 74 for prev in normalized_open):
                continue
            gtype = str(item.get("gap_type") or "unresolved_limitation").strip().lower()
            if gtype not in valid_gaps:
                gtype = "unresolved_limitation"
            normalized_open.append(
                {
                    "direction": direction,
                    "gap_type": gtype,
                    "rationale": rationale,
                    "entry_hypothesis": str(item.get("entry_hypothesis") or "").strip(),
                    "novelty": _clamp_score(item.get("novelty"), 4),
                    "feasibility": _clamp_score(item.get("feasibility"), 4),
                    "impact": _clamp_score(item.get("impact"), 4),
                    "supporting_papers": _unpack_supporting(item.get("supporting_papers")),
                }
            )

    normalized_open.sort(key=lambda x: (x["novelty"] + x["feasibility"] + x["impact"], len(x["supporting_papers"])), reverse=True)
    return {"resolved_ideas": resolved_list, "open_directions": normalized_open}


def _collect_fw_snapshot(db: Session, graph: CitationGraph) -> dict:
    all_papers = (
        db.query(Paper)
        .filter(Paper.id.in_(graph.paper_ids or []), Paper.owner_id == graph.user_id)
        .all()
    )
    if not all_papers:
        raise RuntimeError("图谱中已无有效文献，请重新构建图谱")

    g_data = dict(graph.data or {})
    nodes_by_id = {int(n["id"]): n for n in (g_data.get("nodes") or []) if n.get("id") is not None}

    newest_first = sorted(all_papers, key=lambda x: (x.year or 0, x.id), reverse=True)
    picked_ids: set[int] = set()
    picked: list[Paper] = []
    for p in newest_first[:12]:
        picked.append(p)
        picked_ids.add(p.id)
    core_rest = sorted(
        [p for p in all_papers if p.id not in picked_ids],
        key=lambda x: (
            nodes_by_id.get(x.id, {}).get("in_degree", 0),
            nodes_by_id.get(x.id, {}).get("core_score", 0.0),
        ),
        reverse=True,
    )
    for p in core_rest[: max(0, 22 - len(picked))]:
        picked.append(p)
        picked_ids.add(p.id)
    selected_papers = sorted(picked, key=lambda x: (x.year or 9999, x.id))
    sel_ids = [p.id for p in selected_papers]

    all_secs = (
        db.query(Section.id, Section.paper_id, Section.title, Section.kind)
        .filter(Section.paper_id.in_(sel_ids))
        .all()
    )
    excluded_sec_ids: set[int] = set()
    priority_sec_ids: dict[int, tuple[list[int], list[int], list[int]]] = {}
    for sid, pid, title, kind in all_secs:
        if kind in ("references", "appendix") or re.search(r"^(references|bibliography|appendix)\b", title or "", re.I):
            excluded_sec_ids.add(sid)
            continue
        p1, p2, p3 = priority_sec_ids.setdefault(pid, ([], [], []))
        if re.search(r"(future\s*work|limitation|open\s*problem|outlook|challenge)", title or "", re.I):
            p1.append(sid)
        elif re.search(r"(conclusion|concluding|summary)", title or "", re.I):
            p2.append(sid)
        elif re.search(r"(discussion|broader\s*impact|ethic)", title or "", re.I):
            p3.append(sid)

    target_all_sids = {sid for p1, p2, p3 in priority_sec_ids.values() for sid in (p1 + p2 + p3)}
    target_blocks_by_sec: dict[int, list[str]] = {}
    if target_all_sids:
        for sid, content in (
            db.query(Block.section_id, Block.content)
            .filter(Block.paper_id.in_(sel_ids), Block.type == "text", Block.section_id.in_(target_all_sids))
            .order_by(Block.paper_id.asc(), Block.order.asc())
            .all()
        ):
            if sid is not None and content and content.strip():
                lst = target_blocks_by_sec.setdefault(sid, [])
                if len(lst) < 10:
                    lst.append(content.strip())

    fallback_pids = [pid for pid in sel_ids if not any(priority_sec_ids.get(pid, ([], [], [])))]
    fallback_blocks_by_paper: dict[int, list[str]] = {}
    if fallback_pids:
        fq = db.query(Block.paper_id, Block.section_id, Block.content).filter(
            Block.paper_id.in_(fallback_pids), Block.type == "text"
        )
        for pid, sid, content in fq.order_by(Block.paper_id.asc(), Block.order.desc()).all():
            if sid in excluded_sec_ids:
                continue
            txt = (content or "").strip()
            if not txt or len(txt) < 30 or re.match(r"^\[\d+\]\s", txt):
                continue
            lst = fallback_blocks_by_paper.setdefault(pid, [])
            if len(lst) < 6:
                lst.append(txt)

    fw_extracts: list[dict] = []
    for p in selected_papers:
        p1, p2, p3 = priority_sec_ids.get(p.id, ([], [], []))
        chosen_chunks: list[str] = []
        for bucket in (p1, p2, p3):
            for sid in bucket:
                chosen_chunks.extend(target_blocks_by_sec.get(sid, []))
            if sum(len(c) for c in chosen_chunks) >= 600:
                break
        if not chosen_chunks:
            chosen_chunks = list(reversed(fallback_blocks_by_paper.get(p.id, [])))
        snippet = "\n".join(chosen_chunks)[:1100] or (p.abstract or "")[:500]
        fw_extracts.append(
            {
                "paper_id": p.id,
                "title": canonicalize_paper_title(p.title or p.filename),
                "year": p.year or 0,
                "community": nodes_by_id.get(p.id, {}).get("community", 0),
                "role": nodes_by_id.get(p.id, {}).get("role", "paper"),
                "excerpt": snippet,
            }
        )

    # 挑选最多 2 篇分属不同社区的最新非教材论文作为外部前沿去伪检索种子
    seeds: list[str] = []
    seen_comm: set[int] = set()
    for p in newest_first:
        if p.doc_type == "book" or not p.title:
            continue
        cid = int(nodes_by_id.get(p.id, {}).get("community", -1))
        if cid in seen_comm and len(seeds) >= 1:
            continue
        seen_comm.add(cid)
        seeds.append(canonicalize_paper_title(p.title)[:68])
        if len(seeds) >= 2:
            break

    later_papers = [
        f"[P{p.id} | {p.year or '?'}] {canonicalize_paper_title(p.title or p.filename)}: {(p.abstract or '')[:220]}"
        for p in newest_first[:10]
    ]
    return {
        "valid_ids": {p.id for p in all_papers},
        "fw_extracts": fw_extracts,
        "later_papers": later_papers,
        "external_seeds": seeds,
        "structural_holes": g_data.get("structural_holes") or [],
        "nodes_by_id": nodes_by_id,
    }


def _run_future_work_llm(snap: dict) -> dict:
    later_papers = list(snap["later_papers"])
    seeds = snap.get("external_seeds") or []
    if seeds:
        def _search_seed(q: str) -> list[dict]:
            try:
                return scout_svc.search_external_papers(q, limit=4)
            except Exception:  # noqa: BLE001
                return []

        with ThreadPoolExecutor(max_workers=min(2, len(seeds))) as pool:
            for hits in pool.map(_search_seed, seeds):
                for h in hits:
                    later_papers.append(f"(外部 {h.get('year') or '?'}) {h['title']}: {(h.get('abstract') or '')[:180]}")

    fw_text = "\n\n".join(
        f"[P{x['paper_id']} | {x['year'] or '?'} | 角色={x['role']}] 《{x['title']}》\n局限与FutureWork摘录：{x['excerpt'][:620]}"
        for x in snap["fw_extracts"]
    )
    nodes_by_id = snap["nodes_by_id"]
    hole_lines = []
    for h in (snap.get("structural_holes") or [])[:4]:
        na = nodes_by_id.get(h.get("paper_a"), {})
        nb = nodes_by_id.get(h.get("paper_b"), {})
        if na and nb:
            hole_lines.append(
                f"- [P{na['id']}]《{na.get('title', '')[:45]}》（{h.get('comm_a')}） × [P{nb['id']}]《{nb.get('title', '')[:45]}》（{h.get('comm_b')}）"
                f" | 语义相似={h.get('semantic_sim', 0)} · 共同外引={h.get('shared_refs', 0)} · 尚未直接互引"
            )

    prompt = (
        "你是顶会 Area Chair 与前沿科研趋势专家。下面给出多篇论文按时间线排列的 Limitation / Future Work 原文摘录、后续进展，以及图论挖掘出的「跨流派结构洞空白点」。\n"
        "请完成两项高标准任务：\n"
        "1. **去伪排旧（resolved_ideas）**：从早期论文摘录中识别 2-4 个已被后续论文真正攻克或大幅缓解的旧 Future Work。\n"
        "   - 铁律：解决论文年份必须 >= 原提出论文年份，且**必须机制直接对应**（严禁牵强附会，例如绝不可说 ViT 解决了 1000 层 ResNet 优化问题）；\n"
        "   - 明确标注 `resolution_degree`：`fully_solved`（已彻底攻克）或 `partially_solved`（部分缓解）。\n"
        "2. **提炼去重的高价值前沿方向（open_directions）**：合并多篇论文重叠局限后，结合跨流派结构洞，提炼 **4-5 个至今仍未被充分解决、具体可落地** 的前沿研究切入点：\n"
        "   - **严禁空洞口号**（禁止出现“提高模型性能/增强常识推理/开发更高效预训练”这类泛泛标题），也**严禁把库内已发表的成熟方法（如普通 RAG、LoRA）当成新方向**；\n"
        "   - 每条必须给出：`gap_type`（四选一：`unresolved_limitation` | `cross_community_bridge` | `scaling_bottleneck` | `evaluation_gap`）、"
        "`rationale`（点明具体瓶颈并带 `[P#]` 编号）、`entry_hypothesis`（1-2 句可直接开展实验的方法假设或跨流派融合方案）、"
        "`novelty`(1-5)、`feasibility`(1-5)、`impact`(1-5) 及 `supporting_papers`（严格如 `[\"P28\", \"P30\"]`，仅限列表已有 ID）。\n\n"
        f"论文 Future Work / Limitation 摘录：\n{fw_text[:9800]}\n\n"
        + (f"图论结构洞（高相关但跨社区未融合候选对）：\n{chr(10).join(hole_lines)}\n\n" if hole_lines else "")
        + f"后续时间线与外部前沿进展：\n{chr(10).join(later_papers[:16])[:3400]}\n\n"
        "返回严格 JSON：\n"
        "{\n"
        '  "resolved_ideas": [{"idea": "旧想法", "origin_paper": "[P16 | 2015] ...", "resolved_by": "[P1 | 2017] 具体如何解决", "resolution_degree": "fully_solved"}],\n'
        '  "open_directions": [{"direction": "具体技术问题标题", "gap_type": "cross_community_bridge", "rationale": "结合[P#]说明为何至今未解", "entry_hypothesis": "具体可验证的实验/方法切入假设", "novelty": 5, "feasibility": 4, "impact": 5, "supporting_papers": ["P28", "P30"]}]\n'
        "}"
    )
    try:
        with llm.caller_scope("GraphAgent"):
            raw_res = llm.chat_json(
                prompt,
                model=settings.llm_model_strong,
                temperature=0.2,
                max_tokens=3072,
                enable_thinking=False,
            )
    except Exception as exc:  # noqa: BLE001
        log.warning("explore_future_work LLM failed: %s", exc)
        raise RuntimeError(f"探索未来方向失败（已保留原有结果）：{exc}") from exc

    res = normalize_future_work(raw_res, valid_paper_ids=snap["valid_ids"])
    if not res["open_directions"] and not res["resolved_ideas"]:
        raise RuntimeError("模型未能解析出有效的未来方向结构，已保留原有结果，请稍后重试")
    return res


def explore_future_work(db: Session, graph: CitationGraph) -> dict:
    """兼容同步调用入口：批量提取 Future Work 并写库。"""
    snap = _collect_fw_snapshot(db, graph)
    res = _run_future_work_llm(snap)
    graph.future_work = res
    flag_modified(graph, "future_work")
    db.commit()
    return res


def explore_future_work_by_id(graph_id: int, user_id: int) -> dict:
    """非阻塞短生命周期会话版：读取快照 → 释放 DB → 并发外部查新 + LLM 去伪 → 短事务写回。"""
    with SessionLocal() as db:
        g = db.query(CitationGraph).filter(CitationGraph.id == graph_id, CitationGraph.user_id == user_id).first()
        if not g:
            raise LookupError("图谱不存在")
        snap = _collect_fw_snapshot(db, g)

    res = _run_future_work_llm(snap)

    with SessionLocal() as db:
        g = db.query(CitationGraph).filter(CitationGraph.id == graph_id, CitationGraph.user_id == user_id).first()
        if g:
            g.future_work = res
            flag_modified(g, "future_work")
            db.commit()
    return res


def export_graph_markdown(payload: dict) -> str:
    """生成完整、可直接用于汇报或论文相关工作整理的 Markdown 学术分析报告。"""
    data = payload.get("data") or {}
    nodes = data.get("nodes") or []
    metrics = data.get("metrics") or {}
    communities = data.get("communities") or []
    main_path = (data.get("main_path") or {}).get("main_path_ids") or metrics.get("main_path_ids") or []
    roadmap = data.get("reading_roadmap") or []
    holes = data.get("structural_holes") or []
    fw = payload.get("future_work") or {}
    node_map = {int(n["id"]): n for n in nodes if n.get("id") is not None}

    lines = [
        f"# {payload.get('name', '局域文献引用图谱')} · 学术拓扑分析报告",
        "",
        "## 一、网络拓扑核心指标",
        f"- **覆盖文献**：{metrics.get('node_count', len(nodes))} 篇",
        f"- **直接引用边**：{metrics.get('edge_count', 0)} 条（含原文引用定位上下文 {metrics.get('cited_with_context_count', 0)} 条）",
        f"- **文献耦合边**：{metrics.get('coupling_count', 0)} 条 · **语义相似边**：{metrics.get('semantic_count', 0)} 条",
        f"- **网络密度**：{metrics.get('density', 0)} · **Louvain 模块度 Q**：{metrics.get('modularity_q', 0)} · **平均聚类系数**：{metrics.get('avg_clustering', 0)}",
        "",
    ]

    if main_path:
        chain_txt = " → ".join(
            f"**{node_map[pid]['title']}** ({node_map[pid].get('year') or '?'})"
            for pid in main_path
            if pid in node_map
        )
        lines.extend(["## 二、SPC 领域演进主干（Main Path）", chain_txt, ""])

    if communities:
        lines.append("## 三、研究流派社区分布")
        for c in communities:
            kws = "、".join(c.get("keywords") or [])
            lines.append(f"- **{c.get('label')}**（{c.get('count', 0)} 篇）" + (f" · 特征词：{kws}" if kws else ""))
        lines.append("")

    if roadmap:
        lines.append("## 四、推荐研读路线图")
        for st in roadmap:
            lines.append(f"### {st.get('title')} — {st.get('subtitle')}")
            for pid in st.get("paper_ids") or []:
                n = node_map.get(pid)
                if n:
                    lines.append(f"- 《{n['title']}》（{n.get('year') or '?'} · 被引 {n.get('in_degree', 0)} · Core {n.get('core_score', 0)}）")
            lines.append("")

    if holes:
        lines.append("## 五、跨流派融合空白点（结构洞）")
        for h in holes:
            na = node_map.get(h.get("paper_a"))
            nb = node_map.get(h.get("paper_b"))
            if na and nb:
                lines.append(
                    f"- 《{na['title']}》（{h.get('comm_a')}） × 《{nb['title']}》（{h.get('comm_b')}）"
                    f" — 语义相似 {round(float(h.get('semantic_sim', 0)) * 100)}%，尚无直接互引"
                )
        lines.append("")

    if payload.get("survey"):
        lines.extend(["## 六、领域演进综述", payload["survey"], ""])

    open_dirs = fw.get("open_directions") or []
    resolved = fw.get("resolved_ideas") or []
    if open_dirs or resolved:
        lines.append("## 七、Future Work 去伪与高价值开放方向")
        for i, d in enumerate(open_dirs, 1):
            lines.append(f"### {i}. {d.get('direction')}")
            lines.append(f"- **依据**：{d.get('rationale')}")
            if d.get("entry_hypothesis"):
                lines.append(f"- **实验切入假设**：{d.get('entry_hypothesis')}")
            lines.append(
                f"- **机会评估**：创新性 {d.get('novelty', '-')}/5 · 可行性 {d.get('feasibility', '-')}/5 · 影响力 {d.get('impact', '-')}/5"
            )
            lines.append("")
        if resolved:
            lines.append("### 已随时间线攻克的旧方向")
            for r in resolved:
                lines.append(f"- ~~{r.get('idea')}~~（原：{r.get('origin_paper')} → 解决：{r.get('resolved_by')}）")
            lines.append("")

    return "\n".join(lines).strip() + "\n"
