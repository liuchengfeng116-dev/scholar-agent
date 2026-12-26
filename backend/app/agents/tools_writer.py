"""Writer Agent 工具：允许中央 Agent 调用无幻觉框架、拓扑图脚本与学术中译英。"""

from __future__ import annotations

from app.agents.core import AgentContext, tool
from app.copilot import service as copilot_svc


@tool(
    name="draft_paper_outline",
    agent="writer",
    description="基于库内混合检索真实原文证据与外部实名文献核验，生成包含 Abstract/Introduction/Related Work/Method/Experiments/Conclusion、Claim-to-Experiment 矩阵与可编译 BibTeX 的论文大纲。",
    parameters={
        "type": "object",
        "properties": {
            "idea": {"type": "string", "description": "研究构想或主题"},
            "lang": {"type": "string", "enum": ["en", "zh"], "default": "en"},
            "venue": {
                "type": "string",
                "enum": ["neurips", "acl", "cvpr", "ieee", "cn_journal", "cn_thesis"],
                "default": "neurips",
            },
            "detail_level": {
                "type": "string",
                "enum": ["skeleton", "standard", "draft"],
                "default": "standard",
            },
        },
        "required": ["idea"],
    },
)
def draft_paper_outline(
    ctx: AgentContext,
    idea: str,
    lang: str = "en",
    venue: str = "neurips",
    detail_level: str = "standard",
) -> dict:
    return copilot_svc.generate_outline(
        ctx.db,
        ctx.user_id,
        idea=idea,
        paper_ids=ctx.paper_ids or None,
        lang=lang,
        venue=venue,
        detail_level=detail_level,
    )


@tool(
    name="generate_architecture_diagram",
    agent="writer",
    description="根据系统/模型描述生成架构拓扑图脚本（支持 mermaid / tikz / graphviz / matplotlib）。",
    parameters={
        "type": "object",
        "properties": {
            "idea": {"type": "string"},
            "format": {"type": "string", "enum": ["mermaid", "tikz", "graphviz", "matplotlib"], "default": "mermaid"},
        },
        "required": ["idea"],
    },
)
def generate_architecture_diagram(ctx: AgentContext, idea: str, format: str = "mermaid") -> dict:
    return copilot_svc.generate_diagram(
        idea,
        fmt=format,
        paper_ids=ctx.paper_ids or None,
        db=ctx.db,
        user_id=ctx.user_id,
    )


@tool(
    name="academic_polish",
    agent="writer",
    description="对学术段落进行顶会风格中译英、英译中或中英文学术润色，确定性锁定 LaTeX 公式与引用零破坏并返回完整性核验。",
    parameters={
        "type": "object",
        "properties": {
            "text": {"type": "string", "description": "待翻译或润色的学术段落"},
            "mode": {"type": "string", "enum": ["zh2en", "en2en", "zh2zh", "en2zh"], "default": "zh2en"},
            "venue": {
                "type": "string",
                "enum": [
                    "IEEE / NeurIPS",
                    "ACL / EMNLP",
                    "Nature / Science",
                    "CVPR / ICCV",
                    "中文顶刊 / 国自然",
                    "博硕士学位论文",
                ],
                "default": "IEEE / NeurIPS",
            },
            "intensity": {"type": "string", "enum": ["light", "standard", "deep", "concise"], "default": "standard"},
            "section_type": {
                "type": "string",
                "enum": ["general", "abstract", "introduction", "related_work", "method", "experiment", "caption", "rebuttal"],
                "default": "general",
            },
        },
        "required": ["text"],
    },
)
def academic_polish_tool(
    ctx: AgentContext,
    text: str,
    mode: str = "zh2en",
    venue: str = "IEEE / NeurIPS",
    intensity: str = "standard",
    section_type: str = "general",
) -> dict:
    return copilot_svc.academic_polish(
        text,
        mode=mode,
        venue=venue,
        intensity=intensity,
        section_type=section_type,
        paper_ids=ctx.paper_ids or None,
        db=ctx.db,
        user_id=ctx.user_id,
    )
