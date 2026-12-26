"""模块六 API：无幻觉论文框架、架构图生成/微调/修复/重渲染、CSV 数据图表/微调/重渲染与学术润色。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.copilot import outline as outline_engine
from app.copilot import service as copilot_svc
from app.copilot.charts import MAX_CSV_BYTES
from app.copilot.sandbox import sanitize_sandbox_error
from app.core.config import settings
from app.db.models import User
from app.db.session import get_db

router = APIRouter(prefix="/copilot", tags=["学术写作与可视化Copilot"])

_ALLOWED_ASSET_SUFFIXES = {".png", ".svg"}

OutlineVenue = Literal["neurips", "acl", "cvpr", "ieee", "cn_journal", "cn_thesis"]


class OutlineReq(BaseModel):
    idea: str = Field(min_length=4, max_length=4000)
    paper_ids: list[int] = Field(default_factory=list, max_length=12)
    lang: Literal["en", "zh"] = "en"
    venue: OutlineVenue = "neurips"
    detail_level: Literal["skeleton", "standard", "draft"] = "standard"
    include_external: bool = True


class OutlineSectionRefineReq(BaseModel):
    title: str = Field(default="", max_length=300)
    idea: str = Field(default="", max_length=4000)
    section_id: str = Field(min_length=1, max_length=64)
    section_title: str = Field(min_length=1, max_length=160)
    current_content: str = Field(default="", max_length=16000)
    instruction: str = Field(default="", max_length=1000)
    action: Literal["expand", "formalize", "sharpen", "add_comparison", "custom"] = "custom"
    references: list[dict[str, Any]] = Field(default_factory=list, max_length=25)
    lang: Literal["en", "zh"] = "en"
    venue: OutlineVenue = "neurips"


class OutlineCritiqueReq(BaseModel):
    title: str = Field(default="", max_length=300)
    idea: str = Field(default="", max_length=4000)
    sections: list[dict[str, Any]] = Field(min_length=1, max_length=16)
    references: list[dict[str, Any]] = Field(default_factory=list, max_length=25)
    venue: OutlineVenue = "neurips"


class OutlineExportReq(BaseModel):
    title: str = Field(default="Paper Outline", max_length=300)
    sections: list[dict[str, Any]] = Field(min_length=1, max_length=16)
    references: list[dict[str, Any]] = Field(default_factory=list, max_length=30)
    venue: OutlineVenue = "neurips"


class DiagramReq(BaseModel):
    idea: str = Field(min_length=2, max_length=2500)
    format: Literal["mermaid", "tikz", "graphviz", "matplotlib"] = "mermaid"
    paper_ids: list[int] = Field(default_factory=list, max_length=5)
    diagram_type: Literal["flowchart", "sequence", "class", "state"] = "flowchart"
    direction: Literal["TD", "LR"] = "TD"
    lang: Literal["zh", "en"] = "zh"
    style_preset: Literal["neurips", "ieee", "nature", "cvpr"] = "neurips"


class DiagramRefineReq(BaseModel):
    current_code: str = Field(min_length=4, max_length=12000)
    instruction: str = Field(min_length=2, max_length=1200)
    format: Literal["mermaid", "tikz", "graphviz", "matplotlib"] = "mermaid"
    direction: Literal["TD", "LR"] = "TD"
    lang: Literal["zh", "en"] = "zh"
    style_preset: Literal["neurips", "ieee", "nature", "cvpr"] = "neurips"


class DiagramFixReq(BaseModel):
    code: str = Field(min_length=4, max_length=12000)
    error_msg: str = Field(default="", max_length=1500)
    format: Literal["mermaid", "tikz", "graphviz", "matplotlib"] = "mermaid"


class DiagramRenderReq(BaseModel):
    code: str = Field(min_length=4, max_length=12000)
    format: Literal["matplotlib", "graphviz"] = "matplotlib"


class ChartRefineReq(BaseModel):
    csv_text: str = Field(min_length=4, max_length=600000)
    current_code: str = Field(min_length=4, max_length=15000)
    instruction: str = Field(min_length=2, max_length=1000)


class ChartRenderReq(BaseModel):
    csv_text: str = Field(min_length=4, max_length=600000)
    code: str = Field(min_length=4, max_length=15000)


class GlossaryItem(BaseModel):
    source: str = Field(default="", max_length=80)
    target: str = Field(min_length=1, max_length=100)


class AcademicTranslateReq(BaseModel):
    text: str = Field(min_length=2, max_length=12000)
    style: str = Field(default="IEEE / NeurIPS", max_length=64)
    mode: Literal["zh2en", "en2en", "zh2zh", "en2zh"] = "zh2en"


class AcademicPolishReq(BaseModel):
    text: str = Field(min_length=2, max_length=12000)
    mode: Literal["zh2en", "en2en", "zh2zh", "en2zh"] = "zh2en"
    venue: Literal[
        "IEEE / NeurIPS",
        "ACL / EMNLP",
        "Nature / Science",
        "CVPR / ICCV",
        "中文顶刊 / 国自然",
        "博硕士学位论文",
    ] = "IEEE / NeurIPS"
    intensity: Literal["light", "standard", "deep", "concise"] = "standard"
    section_type: Literal[
        "general",
        "abstract",
        "introduction",
        "related_work",
        "method",
        "experiment",
        "caption",
        "rebuttal",
    ] = "general"
    glossary: list[GlossaryItem] = Field(default_factory=list, max_length=25)
    custom_instruction: str = Field(default="", max_length=400)
    paper_ids: list[int] = Field(default_factory=list, max_length=3)


class PolishRefineReq(BaseModel):
    source_text: str = Field(default="", max_length=12000)
    current_polished: str = Field(min_length=2, max_length=14000)
    instruction: str = Field(min_length=2, max_length=600)
    mode: Literal["zh2en", "en2en", "zh2zh", "en2zh"] = "zh2en"
    venue: Literal[
        "IEEE / NeurIPS",
        "ACL / EMNLP",
        "Nature / Science",
        "CVPR / ICCV",
        "中文顶刊 / 国自然",
        "博硕士学位论文",
    ] = "IEEE / NeurIPS"
    glossary: list[GlossaryItem] = Field(default_factory=list, max_length=25)


class PolishCritiqueReq(BaseModel):
    text: str = Field(min_length=10, max_length=12000)
    venue: Literal[
        "IEEE / NeurIPS",
        "ACL / EMNLP",
        "Nature / Science",
        "CVPR / ICCV",
        "中文顶刊 / 国自然",
        "博硕士学位论文",
    ] = "IEEE / NeurIPS"
    section_type: Literal[
        "general",
        "abstract",
        "introduction",
        "related_work",
        "method",
        "experiment",
        "caption",
        "rebuttal",
    ] = "general"


class PolishTermsReq(BaseModel):
    paper_ids: list[int] = Field(min_length=1, max_length=3)


def _parse_str_list_form(raw: str) -> list[str] | None:
    s = (raw or "").strip()
    if not s:
        return None
    if s.startswith("["):
        try:
            parsed = json.loads(s)
            if isinstance(parsed, list):
                return [str(x).strip() for x in parsed if str(x).strip()]
        except Exception:  # noqa: BLE001
            pass
    return [x.strip() for x in s.split(",") if x.strip()]


@router.post("/outline")
async def create_outline(
    req: OutlineReq,
    user: User = Depends(get_current_user),
) -> dict:
    """非阻塞证据锚定论文大纲生成（短生命周期会话 + 并发外搜 + 确定性引用审计 + LaTeX 源码包）。"""
    try:
        return await run_in_threadpool(
            copilot_svc.generate_outline,
            None,
            user.id,
            idea=req.idea,
            paper_ids=req.paper_ids or None,
            lang=req.lang,
            venue=req.venue,
            detail_level=req.detail_level,
            include_external=req.include_external,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"论文大纲生成失败：{e}") from e


@router.post("/outline/stream")
async def stream_outline(
    req: OutlineReq,
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    """SSE 实时推送 4 阶段进度（库内混合检索 → 外部并发核验 → 6 节框架撰写 → 引用与编译校验）。"""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def _on_stage(stage: str, progress: int, detail: str) -> None:
        loop.call_soon_threadsafe(
            queue.put_nowait,
            {"type": "stage", "stage": stage, "progress": progress, "detail": detail},
        )

    def _worker() -> None:
        try:
            res = copilot_svc.generate_outline(
                None,
                user.id,
                idea=req.idea,
                paper_ids=req.paper_ids or None,
                lang=req.lang,
                venue=req.venue,
                detail_level=req.detail_level,
                include_external=req.include_external,
                on_stage=_on_stage,
            )
            loop.call_soon_threadsafe(queue.put_nowait, {"type": "done", "result": res})
        except Exception as exc:  # noqa: BLE001
            loop.call_soon_threadsafe(queue.put_nowait, {"type": "error", "message": str(exc)})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    async def _gen():
        fut = loop.run_in_executor(None, _worker)
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield outline_engine.format_sse(item)
        finally:
            await asyncio.shield(fut)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/outline/section/refine")
async def refine_outline_section(
    req: OutlineSectionRefineReq,
    user: User = Depends(get_current_user),
) -> dict:
    """单节 Agentic 扩写与指令精修（编号锁定，不破坏全篇引用对齐）。"""
    _ = user
    try:
        return await run_in_threadpool(
            copilot_svc.refine_outline_section,
            title=req.title,
            idea=req.idea,
            section_id=req.section_id,
            section_title=req.section_title,
            current_content=req.current_content,
            instruction=req.instruction,
            action=req.action,
            references=req.references,
            lang=req.lang,
            venue=req.venue,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"章节精修失败：{e}") from e


@router.post("/outline/critique")
async def critique_outline(
    req: OutlineCritiqueReq,
    user: User = Depends(get_current_user),
) -> dict:
    """Reviewer #2 顶会审稿人预审体检（5 维评分 + Claim 对齐 + 可一键执行的修订指令）。"""
    _ = user
    try:
        return await run_in_threadpool(
            copilot_svc.critique_outline,
            title=req.title,
            idea=req.idea,
            sections=req.sections,
            references=req.references,
            venue=req.venue,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"审稿预审失败：{e}") from e


@router.post("/outline/latex-preview")
async def preview_outline_latex(
    req: OutlineExportReq,
    user: User = Depends(get_current_user),
) -> dict:
    """实时构建与当前编辑内容同步的可编译 LaTeX + BibTeX 源码束（含引用键一致性自检）。"""
    _ = user
    return await run_in_threadpool(
        copilot_svc.build_outline_latex_bundle,
        title=req.title,
        sections=req.sections,
        references=req.references,
        venue=req.venue,
    )


@router.post("/outline/export-zip")
async def export_outline_zip(
    req: OutlineExportReq,
    user: User = Depends(get_current_user),
) -> Response:
    """一键打包可直传 Overleaf 编译的 ZIP 工程包（main.tex + references.bib + README_OVERLEAF.txt）。"""
    _ = user
    zip_bytes = await run_in_threadpool(
        copilot_svc.export_outline_zip,
        title=req.title,
        sections=req.sections,
        references=req.references,
        venue=req.venue,
    )
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="scholar_overleaf_project.zip"'},
    )


@router.post("/diagram")
def create_diagram(
    req: DiagramReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    try:
        return copilot_svc.generate_diagram(
            req.idea,
            fmt=req.format,
            paper_ids=req.paper_ids or None,
            diagram_type=req.diagram_type,
            direction=req.direction,
            lang=req.lang,
            style_preset=req.style_preset,
            db=db,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/diagram/refine")
def refine_diagram(
    req: DiagramRefineReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return copilot_svc.refine_diagram(
            req.current_code,
            req.instruction,
            fmt=req.format,
            direction=req.direction,
            lang=req.lang,
            style_preset=req.style_preset,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/diagram/fix")
def fix_diagram(
    req: DiagramFixReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return copilot_svc.fix_diagram(
            req.code,
            req.error_msg,
            fmt=req.format,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/diagram/render")
def render_diagram(
    req: DiagramRenderReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return copilot_svc.render_diagram_code(
            req.code,
            fmt=req.format,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/chart")
async def create_csv_chart(
    chart_type: str = Form(default="bar"),
    title: str = Form(default="Experimental Results"),
    instruction: str = Form(default=""),
    style_preset: str = Form(default="neurips"),
    normalize: bool = Form(default=False),
    selected_metrics: str = Form(default=""),
    lower_better: str = Form(default=""),
    csv_text: str = Form(default=""),
    file: UploadFile | None = File(default=None),
    user: User = Depends(get_current_user),
) -> dict:
    """非阻塞科研 CSV 绘图端点（限制 5MB + 二进制校验 + 线程池卸载，避免单进程事件循环阻塞）。"""
    if file is not None:
        raw = await file.read(MAX_CSV_BYTES + 1)
        if len(raw) > MAX_CSV_BYTES:
            raise HTTPException(status_code=413, detail="CSV 文件超过 5MB 上限，请精简后上传")
    elif csv_text.strip():
        raw = csv_text.encode("utf-8")
        if len(raw) > MAX_CSV_BYTES:
            raise HTTPException(status_code=413, detail="CSV 文本超过 5MB 上限")
    else:
        raise HTTPException(status_code=400, detail="请上传 CSV 文件或提供 CSV 文本")

    sel_list = _parse_str_list_form(selected_metrics)
    # 明确区分“未传 lower_better（后端自动识别）”与“传了 '[]'（用户手动清空）”
    low_raw = (lower_better or "").strip()
    if not low_raw:
        low_list = None
    elif low_raw == "[]":
        low_list = []
    else:
        low_list = _parse_str_list_form(low_raw)

    try:
        return await run_in_threadpool(
            copilot_svc.visualize_csv,
            raw,
            chart_type=chart_type,
            title=title[:160],
            instruction=instruction[:900],
            style_preset=style_preset,
            normalize=normalize,
            selected_metrics=sel_list,
            lower_better_cols=low_list,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=sanitize_sandbox_error(str(e))) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"CSV 可视化失败: {sanitize_sandbox_error(str(e))}") from e


@router.post("/chart/refine")
async def refine_csv_chart(
    req: ChartRefineReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return await run_in_threadpool(
            copilot_svc.refine_chart_code,
            req.csv_text.encode("utf-8"),
            current_code=req.current_code,
            instruction=req.instruction,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=sanitize_sandbox_error(str(e))) from e


@router.post("/chart/render")
async def render_csv_chart(
    req: ChartRenderReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return await run_in_threadpool(
            copilot_svc.render_chart_code,
            req.csv_text.encode("utf-8"),
            code=req.code,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=sanitize_sandbox_error(str(e))) from e


@router.post("/translate")
async def translate_to_academic_en(
    req: AcademicTranslateReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return await run_in_threadpool(
            copilot_svc.academic_translate, req.text, style=req.style, mode=req.mode
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/polish")
async def polish_academic_manuscript(
    req: AcademicPolishReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """全功能学术润色/顶会互译（非阻塞线程池 + 确定性 LaTeX 护盾 + 完整性体检）。"""
    try:
        gloss = [{"source": g.source, "target": g.target} for g in req.glossary]
        return await run_in_threadpool(
            copilot_svc.academic_polish,
            req.text,
            mode=req.mode,
            venue=req.venue,
            intensity=req.intensity,
            section_type=req.section_type,
            glossary=gloss,
            custom_instruction=req.custom_instruction,
            paper_ids=req.paper_ids or None,
            db=db,
            user_id=user.id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/polish/refine")
async def refine_academic_manuscript(
    req: PolishRefineReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        gloss = [{"source": g.source, "target": g.target} for g in req.glossary]
        return await run_in_threadpool(
            copilot_svc.refine_academic_polish,
            source_text=req.source_text,
            current_polished=req.current_polished,
            instruction=req.instruction,
            mode=req.mode,
            venue=req.venue,
            glossary=gloss,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/polish/critique")
async def critique_academic_manuscript(
    req: PolishCritiqueReq,
    user: User = Depends(get_current_user),
) -> dict:
    try:
        return await run_in_threadpool(
            copilot_svc.critique_academic_text,
            req.text,
            venue=req.venue,
            section_type=req.section_type,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/polish/terms")
async def extract_polish_glossary_terms(
    req: PolishTermsReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    try:
        terms = await run_in_threadpool(
            copilot_svc.extract_polish_terms, db, user.id, req.paper_ids
        )
        return {"terms": terms}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.get("/assets/{filename}")
def get_copilot_asset(
    filename: str,
    user: User = Depends(get_current_user),
):
    """严格按当前用户目录隔离与后缀白名单（仅 .png/.svg）返回生成图表，彻底封堵跨用户 IDOR 与原始 CSV 读取。"""
    safe = Path(filename).name
    if safe != filename or Path(safe).suffix.lower() not in _ALLOWED_ASSET_SUFFIXES:
        raise HTTPException(status_code=404, detail="资源不存在")
    user_path = settings.data_path / "copilot" / f"u_{user.id}" / safe
    if not user_path.exists() or not user_path.is_file():
        raise HTTPException(status_code=404, detail="资源不存在")
    media = "image/svg+xml" if user_path.suffix.lower() == ".svg" else "image/png"
    return FileResponse(user_path, media_type=media)
