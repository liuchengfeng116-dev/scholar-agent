"""Prompt 审计与系统可观测性路由（服务于国赛评审标准 4.3.c 答辩审计与 Token 规划分析）。"""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from app.agents import guardrails
from app.agents.core import REGISTRY
from app.api.deps import get_current_user
from app.core.config import settings
from app.db.models import User
from app.llm import client as llm

router = APIRouter(prefix="/audit", tags=["Prompt审计与观测"])


def _attach_runtime_meta(report: dict) -> dict:
    report["guardrails"] = guardrails.get_guardrails_audit(limit=30)
    report["registered_tools"] = [
        {"name": t.name, "agent": t.agent, "description": t.description}
        for t in REGISTRY.values()
    ]
    return report


@router.get("/prompts")
def get_prompt_audit(
    limit: int = Query(default=60, ge=1, le=200),
    _: User = Depends(get_current_user),
) -> dict:
    """获取实时 Token 消耗汇总、模型路由分布、Guardrails 策略与已注册工具清单。"""
    report = llm.get_audit_report(limit=limit)
    report["models_configured"] = {
        "chat": settings.llm_model,
        "strong": settings.llm_model_strong,
        "fast": settings.llm_model_fast,
        "vlm": settings.vlm_model,
        "ocr": settings.ocr_model,
        "embedding": settings.embedding_model,
        "rerank": settings.rerank_model,
    }
    return _attach_runtime_meta(report)


@router.get("/export")
def export_prompt_audit(
    _: User = Depends(get_current_user),
) -> Response:
    """导出完整 Prompt / Guardrails / 工具总线审计台账 JSON 文件。"""
    report = _attach_runtime_meta(llm.get_audit_report(limit=200))
    payload = json.dumps(report, ensure_ascii=False, indent=2)
    return Response(
        content=payload,
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="scholar_agent_prompt_audit.json"'},
    )
