"""模块五 API：引用拓扑图谱构建、查询、历史管理、领域综述生成、Future Work 去伪与多格式学术导出。"""

from __future__ import annotations

import html as _html
import json
import re

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.models import CitationGraph, Paper, User
from app.db.session import SessionLocal, get_db
from app.graph import service as graph_svc

router = APIRouter(prefix="/graph", tags=["引用图谱与综述"])

_XML_ILLEGAL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _xml_safe(val: object) -> str:
    return _html.escape(_XML_ILLEGAL_RE.sub("", str(val or "")))


class BuildGraphReq(BaseModel):
    name: str = Field(default="局域文献引用图谱", max_length=120)
    paper_ids: list[int] = Field(default_factory=list, max_length=200)


class RenameGraphReq(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)


def _graph_dict(
    db: Session,
    g: CitationGraph,
    *,
    live_papers_cache: dict[int, Paper] | None = None,
) -> dict:
    fw = graph_svc.normalize_future_work(g.future_work)
    hydrated = graph_svc.hydrate_graph_data(db, g, live_papers_cache=live_papers_cache)
    return {
        "id": g.id,
        "name": g.name,
        "paper_ids": g.paper_ids or [],
        "data": hydrated,
        "survey": g.survey or "",
        "future_work": fw,
        "has_survey": bool((g.survey or "").strip()),
        "has_future_work": bool(fw["open_directions"] or fw["resolved_ideas"]),
        "created_at": g.created_at.isoformat() if g.created_at else None,
    }


@router.get("")
def list_graphs(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    """批量一次 SQL 水合全部历史图谱（消除 20 次 N+1 查询）。"""
    rows = (
        db.query(CitationGraph)
        .filter(CitationGraph.user_id == user.id)
        .order_by(CitationGraph.id.desc())
        .limit(20)
        .all()
    )
    if not rows:
        return []
    all_nids: set[int] = set()
    for g in rows:
        for n in (g.data or {}).get("nodes") or []:
            if n.get("id") is not None:
                all_nids.add(int(n["id"]))
    live_cache = (
        {
            p.id: p
            for p in db.query(Paper)
            .filter(Paper.id.in_(list(all_nids)), Paper.owner_id == user.id)
            .all()
        }
        if all_nids
        else {}
    )
    return [_graph_dict(db, g, live_papers_cache=live_cache) for g in rows]


@router.post("/build")
async def build_graph(
    req: BuildGraphReq,
    user: User = Depends(get_current_user),
) -> dict:
    """异步非阻塞构建局域引用拓扑图谱（短生命周期会话 + 4 层边融合 + Louvain/SPC 主路径/结构洞）。"""
    def _run() -> dict:
        with SessionLocal() as db:
            g = graph_svc.build_citation_graph(
                db, user.id, paper_ids=req.paper_ids or None, name=req.name
            )
            return _graph_dict(db, g)

    try:
        return await run_in_threadpool(_run)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.get("/{graph_id}")
def get_graph(
    graph_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    g = (
        db.query(CitationGraph)
        .filter(CitationGraph.id == graph_id, CitationGraph.user_id == user.id)
        .first()
    )
    if not g:
        raise HTTPException(status_code=404, detail="图谱不存在")
    return _graph_dict(db, g)


@router.patch("/{graph_id}")
def rename_graph(
    graph_id: int,
    req: RenameGraphReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    g = (
        db.query(CitationGraph)
        .filter(CitationGraph.id == graph_id, CitationGraph.user_id == user.id)
        .first()
    )
    if not g:
        raise HTTPException(status_code=404, detail="图谱不存在")
    clean = req.name.strip()
    if not clean:
        raise HTTPException(status_code=400, detail="图谱名称不能为空")
    g.name = clean
    db.commit()
    db.refresh(g)
    return _graph_dict(db, g)


@router.delete("/{graph_id}")
def delete_graph(
    graph_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    g = (
        db.query(CitationGraph)
        .filter(CitationGraph.id == graph_id, CitationGraph.user_id == user.id)
        .first()
    )
    if not g:
        raise HTTPException(status_code=404, detail="图谱不存在")
    db.delete(g)
    db.commit()
    return {"deleted": True, "id": graph_id}


@router.post("/{graph_id}/survey")
async def create_survey(
    graph_id: int,
    user: User = Depends(get_current_user),
) -> dict:
    """非阻塞生成带 [P#] 溯源锚点的领域综述（LLM 期间绝不占用 SQLite 会话）。"""
    try:
        survey = await run_in_threadpool(graph_svc.generate_survey_by_id, graph_id, user.id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return {"graph_id": graph_id, "survey": survey}


@router.post("/{graph_id}/future-work")
async def create_future_work(
    graph_id: int,
    user: User = Depends(get_current_user),
) -> dict:
    """非阻塞提取与去伪 Future Work（结合结构洞与并发外部查新，LLM/HTTP 期间绝不占用 DB 会话）。"""
    try:
        fw = await run_in_threadpool(graph_svc.explore_future_work_by_id, graph_id, user.id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return {"graph_id": graph_id, "future_work": fw}


@router.get("/{graph_id}/export")
def export_graph(
    graph_id: int,
    fmt: str = Query(default="graphml", pattern="^(graphml|json|markdown)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """导出引用图谱为标准 GraphML（兼容 Gephi / Cytoscape，含完整图论指标与引用意图）、JSON 或 Markdown 完整分析报告。"""
    g = (
        db.query(CitationGraph)
        .filter(CitationGraph.id == graph_id, CitationGraph.user_id == user.id)
        .first()
    )
    if not g:
        raise HTTPException(status_code=404, detail="图谱不存在")
    payload = _graph_dict(db, g)
    if fmt == "json":
        return PlainTextResponse(
            json.dumps(payload, ensure_ascii=False, indent=2),
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="scholar_agent_graph_{graph_id}.json"'},
        )
    if fmt == "markdown":
        md = graph_svc.export_graph_markdown(payload)
        return PlainTextResponse(
            md,
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="scholar_agent_graph_{graph_id}_report.md"'},
        )

    data = payload["data"] or {}
    nodes = data.get("nodes") or []
    edges = data.get("edges") or []
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
        '  <key id="d0" for="node" attr.name="title" attr.type="string"/>',
        '  <key id="d1" for="node" attr.name="role" attr.type="string"/>',
        '  <key id="d2" for="node" attr.name="year" attr.type="int"/>',
        '  <key id="d3" for="node" attr.name="pagerank" attr.type="double"/>',
        '  <key id="d5" for="node" attr.name="authority" attr.type="double"/>',
        '  <key id="d6" for="node" attr.name="hub" attr.type="double"/>',
        '  <key id="d7" for="node" attr.name="community" attr.type="string"/>',
        '  <key id="d8" for="node" attr.name="in_degree" attr.type="int"/>',
        '  <key id="d9" for="node" attr.name="out_degree" attr.type="int"/>',
        '  <key id="d10" for="node" attr.name="betweenness" attr.type="double"/>',
        '  <key id="d11" for="node" attr.name="venue" attr.type="string"/>',
        '  <key id="d12" for="node" attr.name="arxiv_id" attr.type="string"/>',
        '  <key id="d13" for="node" attr.name="core_score" attr.type="double"/>',
        '  <key id="d14" for="node" attr.name="authors_short" attr.type="string"/>',
        '  <key id="d15" for="node" attr.name="constraint" attr.type="double"/>',
        '  <key id="d4" for="edge" attr.name="kind" attr.type="string"/>',
        '  <key id="e1" for="edge" attr.name="weight" attr.type="double"/>',
        '  <key id="e2" for="edge" attr.name="intent" attr.type="string"/>',
        '  <key id="e3" for="edge" attr.name="cite_count" attr.type="int"/>',
        '  <graph id="G" edgedefault="directed">',
    ]
    for n in nodes:
        lines.append(f'    <node id="n{n["id"]}">')
        lines.append(f'      <data key="d0">{_xml_safe(n.get("title", ""))}</data>')
        lines.append(f'      <data key="d1">{_xml_safe(n.get("role", ""))}</data>')
        lines.append(f'      <data key="d2">{int(n.get("year") or 0)}</data>')
        lines.append(f'      <data key="d3">{float(n.get("pagerank") or 0.0)}</data>')
        lines.append(f'      <data key="d5">{float(n.get("authority") or 0.0)}</data>')
        lines.append(f'      <data key="d6">{float(n.get("hub") or 0.0)}</data>')
        lines.append(f'      <data key="d7">{_xml_safe(n.get("community_label", ""))}</data>')
        lines.append(f'      <data key="d8">{int(n.get("in_degree") or 0)}</data>')
        lines.append(f'      <data key="d9">{int(n.get("out_degree") or 0)}</data>')
        lines.append(f'      <data key="d10">{float(n.get("betweenness") or 0.0)}</data>')
        lines.append(f'      <data key="d11">{_xml_safe(n.get("venue", ""))}</data>')
        lines.append(f'      <data key="d12">{_xml_safe(n.get("arxiv_id", ""))}</data>')
        lines.append(f'      <data key="d13">{float(n.get("core_score") or 0.0)}</data>')
        lines.append(f'      <data key="d14">{_xml_safe(n.get("authors_short", ""))}</data>')
        lines.append(f'      <data key="d15">{float(n.get("constraint") or 1.0)}</data>')
        lines.append("    </node>")
    for i, e in enumerate(edges):
        lines.append(f'    <edge id="e{i}" source="n{e["source"]}" target="n{e["target"]}">')
        lines.append(f'      <data key="d4">{_xml_safe(e.get("kind", "cites"))}</data>')
        lines.append(f'      <data key="e1">{float(e.get("weight") or 1.0)}</data>')
        lines.append(f'      <data key="e2">{_xml_safe(e.get("intent", ""))}</data>')
        lines.append(f'      <data key="e3">{int(e.get("cite_count") or 1)}</data>')
        lines.append("    </edge>")
    lines.extend(["  </graph>", "</graphml>"])
    return PlainTextResponse(
        "\n".join(lines),
        media_type="application/xml; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="scholar_agent_graph_{graph_id}.graphml"'},
    )
