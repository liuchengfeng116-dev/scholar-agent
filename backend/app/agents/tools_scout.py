"""Scout Agent 工具：外部文献检索（默认只读候选避免静默下载）、属主校验的引用含金量评估与个性化推荐。"""

from __future__ import annotations

from app.agents.core import AgentContext, tool
from app.api.papers import ingest_pdf_bytes
from app.db.models import Paper
from app.scout import service as scout_svc


@tool(
    name="search_and_fetch_paper",
    agent="scout",
    description="根据论文标题或关键词检索外部学术库（Semantic Scholar/OpenAlex/arXiv）；默认返回候选列表，仅当用户明确要求下载入库时才设 auto_ingest=true。",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "论文标题或 arXiv ID"},
            "auto_ingest": {
                "type": "boolean",
                "default": False,
                "description": "仅当用户明确指示“帮我下载/抓取入库”时才设为 true，否则保持 false 返回候选供确认",
            },
        },
        "required": ["query"],
    },
)
def search_and_fetch_paper(ctx: AgentContext, query: str, auto_ingest: bool = False) -> dict:
    hits = scout_svc.search_external_papers(query, limit=5)
    if not hits:
        return {"found": False, "message": f"未检索到与 {query} 匹配的公开论文"}
    if not auto_ingest:
        return {"found": True, "ingested": False, "candidates": hits}

    for h in hits:
        res = scout_svc.download_pdf_bytes(h.get("pdf_url", ""), h.get("arxiv_id", ""), title_hint=h.get("title", ""))
        if res:
            raw, fname = res
            pdict, tid = ingest_pdf_bytes(ctx.db, ctx.user_id, fname, raw, source="agent_scout")
            return {
                "found": True,
                "ingested": True,
                "paper": pdict,
                "task_id": tid,
                "meta": h,
            }
    return {"found": True, "ingested": False, "candidates": hits}


@tool(
    name="evaluate_reference_quality",
    agent="scout",
    description="评估指定论文参考文献的「引用含金量」，识别核心基石引用与低价值应付式引用。",
    parameters={
        "type": "object",
        "properties": {"paper_id": {"type": "integer", "description": "论文ID"}},
        "required": ["paper_id"],
    },
)
def evaluate_reference_quality(ctx: AgentContext, paper_id: int) -> dict:
    if ctx.paper_ids and paper_id not in set(ctx.paper_ids):
        return {"error": f"论文 {paper_id} 不在当前会话限定的检索范围内"}
    owned = ctx.db.query(Paper.id).filter(Paper.id == paper_id, Paper.owner_id == ctx.user_id).first()
    if not owned:
        return {"error": f"论文 {paper_id} 不存在或无访问权限"}
    items = scout_svc.evaluate_references_quality(ctx.db, paper_id, user_id=ctx.user_id)
    core = [it for it in items if it["label"] == "core"][:8]
    perf = [it for it in items if it["label"] == "perfunctory"][:6]
    return {
        "total": len(items),
        "core_highlights": core,
        "filtered_perfunctory": perf,
    }


@tool(
    name="get_recommended_papers",
    agent="scout",
    description="获取基于用户本地库、arXiv 最新动态与 GitHub 开源代码加权的个性化论文推荐。",
    parameters={"type": "object", "properties": {"top_n": {"type": "integer", "default": 5}}},
)
def get_recommended_papers(ctx: AgentContext, top_n: int = 5) -> list[dict]:
    return scout_svc.generate_recommendations(ctx.db, ctx.user_id, top_n=min(10, top_n))
