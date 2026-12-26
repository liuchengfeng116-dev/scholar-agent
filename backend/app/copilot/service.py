"""模块六核心服务：无幻觉论文框架、学术级架构拓扑图（支持库内论文绑定/多轮微调/自动修复）、CSV 数据可视化与学术润色。"""

from __future__ import annotations

import logging
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path

from sqlalchemy.orm import Session

from app.copilot import charts as chart_engine
from app.copilot import outline as outline_engine
from app.copilot import polish as polish_engine
from app.copilot.sandbox import run_chart_script, sanitize_sandbox_error
from app.core.config import settings
from app.db.models import Block, Paper, Section
from app.llm import client as llm
from app.parsing.structure import canonicalize_paper_title

log = logging.getLogger(__name__)

_LAST_CLEANUP_BY_DIR: dict[str, float] = {}

_VALID_DIAGRAM_FORMATS = ("mermaid", "matplotlib", "tikz", "graphviz")

_STYLE_PALETTES = {
    "neurips": {
        "name": "NeurIPS 学术清蓝",
        "fills": ("#EFF6FF", "#F0FDFA", "#F5F3FF", "#FFFBEB"),
        "borders": ("#2563EB", "#0D9488", "#7C3AED", "#D97706"),
        "text": "#0F172A",
    },
    "ieee": {
        "name": "IEEE 极简学术灰",
        "fills": ("#F8FAFC", "#F1F5F9", "#EFF6FF", "#FEFCE8"),
        "borders": ("#334155", "#475569", "#1D4ED8", "#A16207"),
        "text": "#0F172A",
    },
    "nature": {
        "name": "Nature 清新青碧",
        "fills": ("#ECFEFF", "#F0FDF4", "#EFF6FF", "#FFF7ED"),
        "borders": ("#0891B2", "#16A34A", "#2563EB", "#EA580C"),
        "text": "#0F172A",
    },
    "cvpr": {
        "name": "CVPR 视觉暖琥珀",
        "fills": ("#FFFBEB", "#FFF1F2", "#EFF6FF", "#F0FDFA"),
        "borders": ("#D97706", "#E11D48", "#2563EB", "#0D9488"),
        "text": "#0F172A",
    },
}


def _assets_dir(user_id: int | None = None) -> Path:
    """按用户目录隔离生成图像与临时资产，按目录独立节流自动清理超 48 小时的旧临时文件。"""
    root = settings.data_path / "copilot"
    d = (root / f"u_{int(user_id)}") if user_id is not None else root
    d.mkdir(parents=True, exist_ok=True)

    now = time.time()
    key = str(d)
    if now - _LAST_CLEANUP_BY_DIR.get(key, 0.0) > 1800:
        _LAST_CLEANUP_BY_DIR[key] = now
        cutoff = now - 48 * 3600
        try:
            for item in d.iterdir():
                if item.is_file() and item.suffix.lower() in (".png", ".svg", ".csv", ".dot"):
                    if item.stat().st_mtime < cutoff:
                        item.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
    return d


# ----------------------------------------------------------------------------
# 1. 证据锚定论文框架引擎（委派至独立 app.copilot.outline 模块，兼容旧调用签名）
# ----------------------------------------------------------------------------
def generate_outline(
    db: Session | None,
    user_id: int,
    *,
    idea: str,
    paper_ids: list[int] | None = None,
    lang: str = "en",
    venue: str = "neurips",
    detail_level: str = "standard",
    include_external: bool = True,
    on_stage=None,
) -> dict:
    """根据研究 idea 生成 6 节证据锚定论文框架、Claim 矩阵、真实校验 References 与可编译 LaTeX 源码包。"""
    _ = db  # outline_engine 内部使用短生命周期 SessionLocal，彻底避免长事务占库
    return outline_engine.generate_outline(
        user_id,
        idea=idea,
        paper_ids=paper_ids,
        lang=lang,
        venue=venue,
        detail_level=detail_level,
        include_external=include_external,
        on_stage=on_stage,
    )


def refine_outline_section(**kwargs) -> dict:
    return outline_engine.refine_outline_section(**kwargs)


def critique_outline(**kwargs) -> dict:
    return outline_engine.critique_outline(**kwargs)


def build_outline_latex_bundle(**kwargs) -> dict:
    return outline_engine.build_latex_bundle(**kwargs)


def export_outline_zip(**kwargs) -> bytes:
    return outline_engine.export_outline_zip(**kwargs)


# ----------------------------------------------------------------------------
# 2. 架构拓扑图引擎（Mermaid / Matplotlib / LaTeX TikZ / Graphviz）
#    - 彻底弃用 JSON 承载源码（杜绝 TikZ 反斜杠静默损坏与重试耗时）
#    - 支持绑定库内论文抽取 Method/Architecture 章节 + Mermaid 静态清洗器 + 多轮微调 + AI 定向修错 + 手改重跑
# ----------------------------------------------------------------------------
_MERMAID_HEADER_RE = re.compile(
    r"^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|mindmap|xychart-beta)\b",
    re.I,
)
_RISKY_LABEL_CHARS_RE = re.compile(r"[()\[\]{}:/\\+&<>$（）【】、，,；;]")


def _extract_paper_method_context(
    db: Session | None,
    user_id: int | None,
    paper_ids: list[int] | None,
) -> tuple[str, list[dict]]:
    """从选中的 1~3 篇库内论文精准抽取 Abstract + Method/Architecture/Framework 章节与图注，严格控制上下文预算。"""
    if db is None or user_id is None or not paper_ids:
        return "", []

    clean_ids = [int(pid) for pid in paper_ids[:3]]
    papers = (
        db.query(Paper)
        .filter(Paper.owner_id == user_id, Paper.status == "ready", Paper.id.in_(clean_ids))
        .all()
    )
    if not papers:
        return "", []

    found_ids = [p.id for p in papers]
    secs = (
        db.query(Section.id, Section.paper_id, Section.title, Section.kind)
        .filter(Section.paper_id.in_(found_ids))
        .all()
    )
    method_sec_ids_by_paper: dict[int, list[int]] = {}
    for sid, pid, title, kind in secs:
        if kind in ("references", "appendix"):
            continue
        if re.search(
            r"(method|methodology|architecture|model|framework|approach|system|overview|"
            r"design|pipeline|attention|transformer|algorithm|mechanism|方法|架构|模型|框架|设计)",
            title or "",
            re.I,
        ):
            method_sec_ids_by_paper.setdefault(pid, []).append(sid)

    all_target_sids = [sid for sids in method_sec_ids_by_paper.values() for sid in sids]
    blocks_by_sec: dict[int, list[str]] = {}
    if all_target_sids:
        for sid, content in (
            db.query(Block.section_id, Block.content)
            .filter(Block.paper_id.in_(found_ids), Block.section_id.in_(all_target_sids), Block.type.in_(("text", "caption")))
            .order_by(Block.paper_id.asc(), Block.order.asc())
            .all()
        ):
            txt = (content or "").strip()
            if sid is not None and len(txt) >= 24:
                lst = blocks_by_sec.setdefault(sid, [])
                if len(lst) < 8:
                    lst.append(txt)

    # 同步抓取图注（Figure captions 往往最精准地描述了论文核心框架图）
    captions_by_paper: dict[int, list[str]] = {}
    for pid, content in (
        db.query(Block.paper_id, Block.content)
        .filter(Block.paper_id.in_(found_ids), Block.type == "caption")
        .order_by(Block.paper_id.asc(), Block.order.asc())
        .all()
    ):
        txt = (content or "").strip()
        if re.match(r"^(?:fig(?:ure)?|图)\s*\d", txt, re.I):
            lst = captions_by_paper.setdefault(pid, [])
            if len(lst) < 4:
                lst.append(txt[:260])

    per_paper_budget = min(2200, 6200 // max(1, len(papers)))
    parts: list[str] = []
    source_papers: list[dict] = []
    for p in papers:
        title = canonicalize_paper_title(p.title or p.filename)
        source_papers.append({"id": p.id, "title": title, "year": p.year})
        method_chunks: list[str] = []
        for sid in method_sec_ids_by_paper.get(p.id, [])[:4]:
            method_chunks.extend(blocks_by_sec.get(sid, []))
        method_excerpt = "\n".join(method_chunks)[: max(600, per_paper_budget - 600)]
        cap_excerpt = "\n".join(captions_by_paper.get(p.id, []))[:450]
        entry = (
            f"【论文：{title} ({p.year or '?'})】\n"
            f"摘要：{(p.abstract or '')[:420]}\n"
            + (f"核心方法/架构章节摘录：\n{method_excerpt}\n" if method_excerpt else "")
            + (f"原文架构图注参考：\n{cap_excerpt}\n" if cap_excerpt else "")
        )
        parts.append(entry[:per_paper_budget])

    return "\n---\n".join(parts)[:6500], source_papers


def _strip_code_fences(raw: str) -> str:
    s = (raw or "").strip()
    m = re.search(r"```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```", s)
    if m:
        return m.group(1).strip()
    s = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", s)
    s = re.sub(r"\s*```$", "", s)
    return s.strip()


def _parse_delimited_diagram(raw: str, fmt: str) -> tuple[str, str]:
    """用明确边界标记 ===CODE=== / ===CAPTION=== 解析源码与图注，完全绕开 JSON 反斜杠转义破坏。"""
    txt = (raw or "").strip()
    code = ""
    caption = ""

    cm = re.search(r"===CODE===\s*([\s\S]*?)(?:===CAPTION===|===END===|$)", txt, re.I)
    if cm:
        code = _strip_code_fences(cm.group(1))
    else:
        code = _strip_code_fences(txt)

    capm = re.search(r"===CAPTION===\s*([\s\S]*?)(?:===END===|$)", txt, re.I)
    if capm:
        caption = " ".join(capm.group(1).strip().splitlines()).strip()[:260]

    # 清理模型偶发残留的围栏或末尾注释
    code = re.sub(r"^===CODE===\s*", "", code, flags=re.I).strip()
    if fmt == "tikz":
        # 剔除 \documentclass 之前的闲聊说明
        dm = re.search(r"(\\documentclass\b[\s\S]*\\end\{document\})", code)
        if dm:
            code = dm.group(1).strip()
    elif fmt == "graphviz":
        gm = re.search(r"((?:strict\s+)?(?:di)?graph\b[\s\S]*\})", code, re.I)
        if gm:
            code = gm.group(1).strip()
    return code, caption


def sanitize_mermaid(code: str, *, direction: str = "TD", diagram_type: str = "flowchart") -> str:
    """对 LLM 生成的 Mermaid 源码做确定性静态清洗，杜绝未加引号的括号/冒号、中文 subgraph ID、保留字 end 等高频渲染崩溃。"""
    s = _strip_code_fences(code)
    if not s:
        return ""
    s = s.replace("\r\n", "\n").replace("\r", "\n")
    # 剥离首行 Mermaid 关键字之前的解释性前缀
    lines = s.splitlines()
    start_idx = 0
    for idx, ln in enumerate(lines):
        if _MERMAID_HEADER_RE.match(ln):
            start_idx = idx
            break
    lines = lines[start_idx:]
    if not lines or not _MERMAID_HEADER_RE.match(lines[0]):
        default_hdr = {
            "sequence": "sequenceDiagram",
            "class": "classDiagram",
            "state": "stateDiagram-v2",
        }.get(diagram_type, f"flowchart {direction}")
        lines.insert(0, default_hdr)

    first_low = lines[0].strip().lower()
    is_flow = first_low.startswith("flowchart") or first_low.startswith("graph")

    if not is_flow:
        return "\n".join(ln.rstrip() for ln in lines).strip()

    sg_counter = 0
    cleaned: list[str] = []

    def _quote_inner(inner: str) -> str:
        t = inner.strip()
        if len(t) >= 2 and t[0] == '"' and t[-1] == '"':
            return t
        safe = t.replace('"', "'").replace("\\n", "<br/>")
        return f'"{safe}"'

    def _fix_node_shapes(line: str) -> str:
        # 0) 先保护边标签 |...|，防止标签内形如 Top-K(10) 的括号被圆角节点正则误改
        edge_stash: list[str] = []

        def _stash_edge(m: re.Match[str]) -> str:
            inner = m.group(1).strip()
            if inner.startswith('"') and inner.endswith('"'):
                saved = m.group(0)
            elif _RISKY_LABEL_CHARS_RE.search(inner):
                safe = inner.replace('"', "'")
                saved = f'|"{safe}"|'
            else:
                saved = m.group(0)
            idx = len(edge_stash)
            edge_stash.append(saved)
            return f"\x00EDGE{idx}\x00"

        line = re.sub(r"\|([^|\n]+)\|", _stash_edge, line)

        # 1) 避免裸保留字 end 被当作节点 ID（保留独立行 `end` 用于闭合 subgraph）
        line = re.sub(r"(?<![A-Za-z0-9_])end(?=\s*(?:\[|\(|\{|<--|\-\->|---|==>))", "EndNode", line)
        line = re.sub(r"(?<=(?:-->|---|==>)\s)end(?=\s|$|;)", "EndNode", line)

        # 2) 修复方括号节点 ID[label]（跳过已经是 ID["..."] 或 ID[[...]] 或 ID[(...)]）
        def _rep_sq(m: re.Match[str]) -> str:
            nid, inner = m.group(1), m.group(2)
            if inner.startswith('"') and inner.endswith('"'):
                return m.group(0)
            if (inner.startswith("[") and inner.endswith("]")) or (inner.startswith("(") and inner.endswith(")")):
                return m.group(0)
            return f"{nid}[{_quote_inner(inner)}]"

        line = re.sub(r"\b([A-Za-z][A-Za-z0-9_]*)\[([^\[\]\n]+)\]", _rep_sq, line)

        # 3) 修复圆角节点 ID(label)（跳过 ID((...)) 与 ID(["..."])）
        def _rep_rd(m: re.Match[str]) -> str:
            nid, inner = m.group(1), m.group(2)
            if inner.startswith('"') and inner.endswith('"'):
                return m.group(0)
            if inner.startswith("(") or inner.startswith("["):
                return m.group(0)
            return f"{nid}({_quote_inner(inner)})"

        line = re.sub(r"\b([A-Za-z][A-Za-z0-9_]*)\(([^()\n]+)\)", _rep_rd, line)

        # 4) 修复菱形判断节点 ID{label}（跳过 ID{{...}}）
        def _rep_dm(m: re.Match[str]) -> str:
            nid, inner = m.group(1), m.group(2)
            if inner.startswith('"') and inner.endswith('"'):
                return m.group(0)
            if inner.startswith("{"):
                return m.group(0)
            return f"{nid}{{{_quote_inner(inner)}}}"

        line = re.sub(r"\b([A-Za-z][A-Za-z0-9_]*)\{([^{}\n]+)\}", _rep_dm, line)

        # 5) 还原已规范化的边标签
        for idx, saved in enumerate(edge_stash):
            line = line.replace(f"\x00EDGE{idx}\x00", saved)
        return line

    for raw_ln in lines:
        ln = raw_ln.rstrip()
        stripped = ln.strip()
        if not stripped:
            cleaned.append("")
            continue
        if stripped.startswith("%%"):
            cleaned.append(ln)
            continue
        # 剔除模型擅自塞入的刺眼硬编码 style/classDef 颜色，交由前端 4 套学术主题统一渲染更美观
        if re.match(r"^(?:style|classDef)\s+", stripped, re.I):
            continue
        # 规范化 subgraph 行：统一为 `subgraph sg_N["标题"]`
        sg_m = re.match(r"^(\s*)subgraph\s+(.+)$", ln, re.I)
        if sg_m:
            indent, rest = sg_m.group(1), sg_m.group(2).strip()
            # 已经是 `id["label"]` 或 `id[label]` 合法 ASCII ID
            valid_sg = re.match(r'^([A-Za-z][A-Za-z0-9_]*)\s*\[(.+)\]$', rest)
            if valid_sg:
                sid, slbl = valid_sg.group(1), valid_sg.group(2).strip().strip('"')
                slbl = slbl.replace('"', "'")
                cleaned.append(f'{indent}subgraph {sid}["{slbl}"]')
            else:
                sg_counter += 1
                slbl = rest.strip('"').strip("'").replace('"', "'")
                cleaned.append(f'{indent}subgraph sg_{sg_counter}["{slbl}"]')
            continue

        if stripped.lower() == "end":
            cleaned.append(ln)
            continue

        cleaned.append(_fix_node_shapes(ln))

    return "\n".join(cleaned).strip()


def _ensure_tikz_cjk(code: str) -> str:
    """若 LaTeX TikZ 源码包含中文字符但未加载 ctex/xeCJK，自动补全 ctex 宏包确保 Overleaf XeLaTeX 一次编译通过。"""
    if not code or not re.search(r"[\u4e00-\u9fff]", code):
        return code
    if re.search(r"\\usepackage(?:\[[^\]]*\])?\{(?:ctex|xeCJK)\}", code):
        return code
    injected = re.sub(
        r"(\\documentclass(?:\[[^\]]*\])?\{[^\}]+\})",
        r"\1\n% 若在 Overleaf 编译中文，请在左上角 Menu -> Compiler 选择 XeLaTeX\n\\usepackage{ctex}",
        code,
        count=1,
    )
    return injected


def _ensure_graphviz_cjk(code: str) -> str:
    """确保含中文的 Graphviz DOT 指定跨平台中文字体，防止方框乱码。"""
    if not code or not re.search(r"[\u4e00-\u9fff]", code):
        return code
    return re.sub(
        r'fontname\s*=\s*"(?:Helvetica|Arial|Times-Roman)"',
        'fontname="Microsoft YaHei, Noto Sans CJK SC, Sans-Serif"',
        code,
        flags=re.I,
    )


def _sanitize_matplotlib(code: str) -> str:
    """确定性清洗 LLM 生成的 Matplotlib 架构图脚本：防止覆盖 OUT_PNG、自动修正 FancyBboxPatch 4 参经典笔误。"""
    s = _strip_code_fences(code)
    if not s:
        return ""
    # 1) 剔除模型擅自重定义 OUT_PNG 的语句（保留沙箱注入的唯一安全输出路径）
    s = re.sub(r"(?m)^\s*OUT_PNG\s*=\s*.+$", "", s)
    # 2) 自动修正经典笔误 FancyBboxPatch(x, y, w, h, ...) -> FancyBboxPatch((x, y), w, h, ...)
    s = re.sub(
        r"(FancyBboxPatch\s*\()\s*([^(),\n]+?)\s*,\s*([^(),\n]+?)\s*,\s*([^(),\n]+?)\s*,\s*([^(),\n]+?)\s*,",
        r"\1(\2, \3), \4, \5,",
        s,
    )
    # 3) 若脚本遗漏 savefig(OUT_PNG)，自动补全安全白底保存
    if "savefig" not in s:
        s = s.rstrip() + "\nplt.savefig(OUT_PNG, dpi=200, bbox_inches='tight', facecolor='white')\nplt.close()\n"
    return s.strip()


def _render_matplotlib_with_heal(
    code: str,
    *,
    user_id: int | None,
    allow_heal: bool = True,
) -> tuple[str, str, str]:
    """在安全沙箱中运行 Matplotlib 架构图脚本，支持 1 轮带 stderr 反馈的自修闭环。"""
    code = _sanitize_matplotlib(code)
    assets_d = _assets_dir(user_id)
    fname = f"diag_{uuid.uuid4().hex[:10]}.png"
    out_png = assets_d / fname
    preview_url = ""
    render_error = ""
    try:
        ok, msg = run_chart_script(code, work_dir=assets_d, out_png=out_png)
        if not ok and msg and allow_heal:
            fix_prompt = (
                "下面的 Python Matplotlib 架构图脚本在安全沙箱执行报错，请直接修复并输出完整可运行的纯 Python 代码。\n"
                "要求：不要 Markdown 围栏；禁止导入 os/sys/subprocess/requests；严禁写 `OUT_PNG = ...`；"
                "注意 `FancyBboxPatch((x, y), w, h, ...)` 第一个参数必须是坐标元组 `(x, y)`；"
                "最后必须调用 plt.savefig(OUT_PNG, dpi=200, bbox_inches='tight', facecolor='white') 与 plt.close()。\n"
                f"报错信息：{msg[:400]}\n\n原代码：\n{code[:3200]}"
            )
            try:
                with llm.caller_scope("DiagramAutoFix"):
                    fixed = llm.complete(fix_prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
                fixed = _sanitize_matplotlib(fixed or "")
                if fixed:
                    ok2, msg2 = run_chart_script(fixed, work_dir=assets_d, out_png=out_png)
                    if ok2:
                        code, ok, msg = fixed, True, ""
                    else:
                        msg = msg2 or msg
            except Exception as heal_exc:  # noqa: BLE001
                log.warning("Matplotlib auto-heal failed: %s", heal_exc)
        if ok:
            preview_url = f"/api/copilot/assets/{fname}"
        else:
            render_error = sanitize_sandbox_error(msg) or "Matplotlib 沙箱执行失败"
    except Exception as e:  # noqa: BLE001
        render_error = sanitize_sandbox_error(str(e))
    return code, preview_url, render_error


def _render_graphviz_svg(code: str, *, user_id: int | None) -> tuple[str, str]:
    """若宿主环境（如 Docker Linux）安装了 Graphviz `dot`，自动安全渲染矢量 SVG 预览。"""
    dot_bin = shutil.which("dot")
    if not dot_bin or not code.strip():
        return "", ""
    assets_d = _assets_dir(user_id)
    fname = f"dot_{uuid.uuid4().hex[:10]}.svg"
    out_svg = assets_d / fname
    try:
        proc = subprocess.run(
            [dot_bin, "-Tsvg"],
            input=code,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if proc.returncode == 0 and "<svg" in (proc.stdout or ""):
            out_svg.write_text(proc.stdout, encoding="utf-8")
            return f"/api/copilot/assets/{fname}", ""
        return "", (proc.stderr or "Graphviz 渲染失败")[:300]
    except Exception as exc:  # noqa: BLE001
        log.debug("Graphviz dot render failed: %s", exc)
        return "", ""


def _build_format_rules(
    fmt: str,
    *,
    diagram_type: str = "flowchart",
    direction: str = "TD",
    lang: str = "zh",
    style_preset: str = "neurips",
) -> str:
    pal = _STYLE_PALETTES.get(style_preset, _STYLE_PALETTES["neurips"])
    lang_rule = "全部节点与边标签使用简洁准确的简体中文（专有缩写如 LLM/RAG/MHA/FFN 可保留英文）" if lang == "zh" else "Use crisp, publication-grade academic English labels (NeurIPS/ICLR style)"

    if fmt == "mermaid":
        header_hint = {
            "sequence": "使用 `sequenceDiagram` 描述各模块/智能体之间的时序消息往返与激活块",
            "class": "使用 `classDiagram` 描述核心系统组件、数据结构与组合/依赖关系",
            "state": "使用 `stateDiagram-v2` 描述任务/推理状态机与条件跳转",
        }.get(
            diagram_type,
            f"使用 `flowchart {direction}`（{'自上而下分层' if direction == 'TD' else '从左到右流水线'}），用 2~4 个 `subgraph sg_1[\"层名\"]` 清晰划分逻辑模块",
        )
        return (
            f"1. {header_hint}；\n"
            f"2. {lang_rule}；\n"
            '3. 每个节点用简短 ASCII 字母编号（如 A, B1, C2），标签不超过 14 个字且**必须全部用双引号包裹**，如 `A["输入 PDF 文档"]`、`B{"语义查重"}`；绝不可使用保留字 `end` 当节点名；\n'
            '4. 若使用 subgraph，必须写为 `subgraph sg_1["层级名称"]` 格式（ASCII ID + 双引号标题）；\n'
            "5. 箭头上若有说明文字且含括号或符号，必须用双引号包裹如 `A -->|\"Top-K 片段\"| B`；\n"
            "6. **不要手写 `style` 或 `classDef` 颜色代码**（前端画布会自动套用顶会学术浅色主题），聚焦严谨清晰的拓扑逻辑与节点分层。"
        )

    if fmt == "matplotlib":
        fills_str = ", ".join(pal["fills"])
        borders_str = ", ".join(pal["borders"])
        return (
            f"1. 输出**简洁高效（60~95 行以内）**的 Python Matplotlib 论文级矢量架构图脚本，风格参考 {pal['name']}；\n"
            f"2. {lang_rule}；\n"
            f"3. 必须使用浅色白底学术配色：柔和浅底填充色 {fills_str}，搭配深色边框 {borders_str} 与深灰文字 `#0F172A`，画布纯白 `facecolor='white'`；\n"
            "4. **严禁箭头穿过方框文字（使用中心坐标 + zorder 分层 + 充足箭头间距）**：必须按以下精确签名编写辅助函数：\n"
            "   `def draw_box(ax, cx, cy, w, h, text, fc, ec):` 内部用 `patches.FancyBboxPatch((cx-w/2, cy-h/2), w, h, boxstyle='round,pad=0.02,rounding_size=0.14', facecolor=fc, edgecolor=ec, linewidth=1.6, zorder=3)` 和 `ax.text(cx, cy, text, ha='center', va='center', fontsize=9.5, color='#0F172A', zorder=4)`；\n"
            "   `def draw_arrow(ax, x1, y1, x2, y2):` 内部用 `ax.annotate('', xy=(x2, y2), xytext=(x1, y1), arrowprops=dict(arrowstyle='-|>', lw=1.7, color='#475569', mutation_scale=14), zorder=2)`；\n"
            "   注意 Matplotlib 坐标系 Y 轴**向上递增**，且相邻方框间必须留出清晰箭头间隙（竖排相邻中心距 `cy1 - cy2 >= h + 0.85`，横排 `cx2 - cx1 >= w + 0.95`）：上方框指向下方框时起点 `(cx1, cy1 - h1/2 - 0.06)`、终点 `(cx2, cy2 + h2/2 + 0.06)`；左框指右框时起点 `(cx1 + w1/2 + 0.06, cy1)`、终点 `(cx2 - w2/2 - 0.06, cy2)`；\n"
            "5. **严禁裁切与遮挡**：标题统一用 `ax.set_title(..., fontsize=12.5, fontweight='bold', pad=14, color='#0F172A')` 置于顶部；`ax.set_xlim`/`ax.set_ylim` 在全部方框外沿四周各留 `>= 0.9` 空白，不要叠放多余底部图例；\n"
            "6. 仅可使用 `matplotlib` / `matplotlib.patches` / `numpy`，严禁导入 `os`/`sys`/`subprocess`，**绝不要写 `OUT_PNG = ...`（运行环境已预注入）**，最后必须调用 `plt.savefig(OUT_PNG, dpi=200, bbox_inches='tight', facecolor='white')` 与 `plt.close()`。"
        )

    if fmt == "tikz":
        cjk_note = "若包含中文必须加入 `\\usepackage{ctex}` 并注明使用 XeLaTeX 编译；" if lang == "zh" else ""
        return (
            "1. 输出完整可直接在 Overleaf 编译的 LaTeX TikZ 源码（含 `\\documentclass[border=10pt]{standalone}`、`\\usepackage{tikz}`、"
            "`\\usetikzlibrary{arrows.meta, positioning, shapes.geometric, fit, backgrounds}`）；\n"
            f"2. {cjk_note}{lang_rule}；\n"
            "3. 采用顶会论文风格：浅色填充、圆角矩形、清晰分组虚线背景框 (`fit`) 与规范正交箭头，所有 LaTeX 反斜杠保持原样单反斜杠（不要双写转义）。"
        )

    return (
        f"1. 输出规范美观的 Graphviz DOT 源码（`digraph G {{ rankdir={'TB' if direction == 'TD' else 'LR'}; ... }}`）；\n"
        f"2. {lang_rule}；节点采用 `shape=box, style=\"rounded,filled\"` 与柔和浅色分层 `subgraph cluster_*`；\n"
        '3. 中文字体统一写 `fontname="Microsoft YaHei, Noto Sans CJK SC, Sans-Serif"`。'
    )


def generate_diagram(
    idea: str,
    fmt: str = "mermaid",
    *,
    paper_ids: list[int] | None = None,
    diagram_type: str = "flowchart",
    direction: str = "TD",
    lang: str = "zh",
    style_preset: str = "neurips",
    db: Session | None = None,
    user_id: int | None = None,
) -> dict:
    """生成论文级架构拓扑图脚本（支持库内论文方法章节绑定、语法清洗、快速沙箱渲染与自修）。"""
    fmt = (fmt or "mermaid").lower().strip()
    if fmt not in _VALID_DIAGRAM_FORMATS:
        raise ValueError("format 必须为 mermaid / matplotlib / tikz / graphviz")

    paper_ctx, source_papers = _extract_paper_method_context(db, user_id, paper_ids)
    rules = _build_format_rules(
        fmt,
        diagram_type=diagram_type,
        direction=direction,
        lang=lang,
        style_preset=style_preset,
    )

    prompt_parts = [
        f"你是顶会科研论文配图架构师。请为以下科研系统/模型构想绘制一张结构严谨、可直接用于论文或答辩的架构拓扑图（目标格式：`{fmt}`）。",
        f"格式与排版硬性规范：\n{rules}",
        f"用户绘图需求：\n{idea.strip()[:2200]}",
    ]
    if paper_ctx:
        prompt_parts.append(
            "以下是用户从文献库选中的目标论文原文摘要与核心方法章节（请忠实还原论文真实模块名称与数据流，不要编造原文不存在的组件）：\n"
            f"{paper_ctx}"
        )
    prompt_parts.append(
        "严格按下方定界格式输出（不要使用 JSON，不要在 ===CODE=== 内包裹多余 Markdown 围栏）：\n"
        "===CODE===\n"
        "<这里直接输出完整纯净的绘图源码>\n"
        "===CAPTION===\n"
        "<这里输出一句话中文或英文学术图注>\n"
        "===END==="
    )

    try:
        with llm.caller_scope("DiagramArchitect"):
            raw = llm.complete(
                "\n\n".join(prompt_parts),
                model=settings.llm_model,
                temperature=0.18,
                enable_thinking=False,
            )
    except Exception as exc:  # noqa: BLE001
        log.warning("generate_diagram LLM failed: %s", exc)
        raise RuntimeError(f"架构图生成失败：{exc}") from exc

    code, caption = _parse_delimited_diagram(raw, fmt)
    if not code:
        raise RuntimeError("模型未返回有效绘图源码，请微调描述后重试")

    if fmt == "mermaid":
        code = sanitize_mermaid(code, direction=direction, diagram_type=diagram_type)
    elif fmt == "tikz":
        code = _ensure_tikz_cjk(code)
    elif fmt == "graphviz":
        code = _ensure_graphviz_cjk(code)

    preview_url = ""
    render_error = ""
    if fmt == "matplotlib":
        code, preview_url, render_error = _render_matplotlib_with_heal(code, user_id=user_id, allow_heal=True)
    elif fmt == "graphviz":
        preview_url, render_error = _render_graphviz_svg(code, user_id=user_id)

    return {
        "format": fmt,
        "diagram_type": diagram_type,
        "direction": direction,
        "lang": lang,
        "style_preset": style_preset,
        "code": code,
        "caption": caption or "系统架构与数据流拓扑示意图",
        "preview_url": preview_url,
        "render_error": render_error,
        "source_papers": source_papers,
    }


def refine_diagram(
    current_code: str,
    instruction: str,
    *,
    fmt: str = "mermaid",
    direction: str = "TD",
    lang: str = "zh",
    style_preset: str = "neurips",
    user_id: int | None = None,
) -> dict:
    """基于现有绘图源码与自然语言微调指令进行增量修改（保留原拓扑主体，仅按需调整局部结构/方向/语言）。"""
    fmt = (fmt or "mermaid").lower().strip()
    if fmt not in _VALID_DIAGRAM_FORMATS:
        raise ValueError("format 必须为 mermaid / matplotlib / tikz / graphviz")

    rules = _build_format_rules(fmt, direction=direction, lang=lang, style_preset=style_preset)
    prompt = (
        f"你是顶会科研论文配图架构师。请严格基于下方【现有 {fmt} 源码】，按照【用户修改要求】进行精准增量修改。\n"
        "原则：保留原图中用户未要求改动的主体结构与节点命名，只做精准修改，确保语法 100% 合法可渲染。\n"
        f"格式规范：\n{rules}\n\n"
        f"现有源码：\n{current_code[:6500]}\n\n"
        f"用户修改要求：\n{instruction.strip()[:1000]}\n\n"
        "严格按下方定界格式输出（不要 JSON）：\n"
        "===CODE===\n<修改后的完整源码>\n===CAPTION===\n<更新后的一句话学术图注>\n===END==="
    )
    try:
        with llm.caller_scope("DiagramArchitect"):
            raw = llm.complete(prompt, model=settings.llm_model, temperature=0.15, enable_thinking=False)
    except Exception as exc:  # noqa: BLE001
        log.warning("refine_diagram LLM failed: %s", exc)
        raise RuntimeError(f"架构图微调失败：{exc}") from exc

    code, caption = _parse_delimited_diagram(raw, fmt)
    if not code:
        raise RuntimeError("模型未返回有效修改源码，请重试")

    if fmt == "mermaid":
        # 若用户指令明确要求改方向，同步识别
        eff_dir = "LR" if re.search(r"(横向|从左到右|\bLR\b)", instruction, re.I) else (
            "TD" if re.search(r"(竖向|纵向|自上而下|\bTD\b|\bTB\b)", instruction, re.I) else direction
        )
        code = sanitize_mermaid(code, direction=eff_dir)
    elif fmt == "tikz":
        code = _ensure_tikz_cjk(code)
    elif fmt == "graphviz":
        code = _ensure_graphviz_cjk(code)

    preview_url = ""
    render_error = ""
    if fmt == "matplotlib":
        code, preview_url, render_error = _render_matplotlib_with_heal(code, user_id=user_id, allow_heal=True)
    elif fmt == "graphviz":
        preview_url, render_error = _render_graphviz_svg(code, user_id=user_id)

    return {
        "format": fmt,
        "code": code,
        "caption": caption,
        "preview_url": preview_url,
        "render_error": render_error,
    }


def fix_diagram(
    code: str,
    error_msg: str,
    *,
    fmt: str = "mermaid",
    user_id: int | None = None,
) -> dict:
    """根据前端 Mermaid 解析报错或沙箱执行报错，一键定向修复绘图源码。"""
    fmt = (fmt or "mermaid").lower().strip()
    if fmt not in _VALID_DIAGRAM_FORMATS:
        raise ValueError("format 必须为 mermaid / matplotlib / tikz / graphviz")

    # Mermaid 先尝试纯本地静态清洗器；若用户已触发后端 AI 修复则直接交给模型结合报错精准修复
    extra_hint = (
        "注意：Mermaid 节点标签必须全部用双引号包裹如 `A[\"标题(说明)\"]`，subgraph 必须写为 `subgraph sg_1[\"名称\"]`，禁止用 `end` 作节点 ID，不要输出 style/classDef。"
        if fmt == "mermaid"
        else (
            "注意：禁止 os/sys/文件读写，仅使用 matplotlib/numpy，必须调用 plt.savefig(OUT_PNG, dpi=200, bbox_inches='tight', facecolor='white') 与 plt.close()。"
            if fmt == "matplotlib"
            else "注意：保持原图形语义不变，仅修复语法/编译错误。"
        )
    )
    prompt = (
        f"下面的 `{fmt}` 绘图代码渲染失败，请根据报错信息精准修复并输出完整可运行源码。\n"
        f"{extra_hint}\n"
        f"报错信息：\n{(error_msg or '语法解析失败')[:600]}\n\n"
        f"原代码：\n{code[:6500]}\n\n"
        "严格按定界格式输出：\n===CODE===\n<修复后的完整源码>\n===END==="
    )
    try:
        with llm.caller_scope("DiagramAutoFix"):
            raw = llm.complete(prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
    except Exception as exc:  # noqa: BLE001
        log.warning("fix_diagram LLM failed: %s", exc)
        raise RuntimeError(f"AI 自动修复失败：{exc}") from exc

    fixed_code, _ = _parse_delimited_diagram(raw, fmt)
    if not fixed_code:
        raise RuntimeError("AI 未能输出有效的修复代码")

    if fmt == "mermaid":
        fixed_code = sanitize_mermaid(fixed_code)
    elif fmt == "tikz":
        fixed_code = _ensure_tikz_cjk(fixed_code)
    elif fmt == "graphviz":
        fixed_code = _ensure_graphviz_cjk(fixed_code)

    preview_url = ""
    render_error = ""
    if fmt == "matplotlib":
        fixed_code, preview_url, render_error = _render_matplotlib_with_heal(fixed_code, user_id=user_id, allow_heal=False)
    elif fmt == "graphviz":
        preview_url, render_error = _render_graphviz_svg(fixed_code, user_id=user_id)

    return {
        "format": fmt,
        "code": fixed_code,
        "preview_url": preview_url,
        "render_error": render_error,
    }


def render_diagram_code(
    code: str,
    *,
    fmt: str = "matplotlib",
    user_id: int | None = None,
) -> dict:
    """用户手动编辑 Matplotlib / Graphviz 源码后，重新在安全沙箱中执行渲染预览。"""
    fmt = (fmt or "matplotlib").lower().strip()
    clean_code = _strip_code_fences(code)
    if not clean_code:
        raise ValueError("源码不能为空")

    if fmt == "matplotlib":
        final_code, preview_url, render_error = _render_matplotlib_with_heal(
            clean_code, user_id=user_id, allow_heal=False
        )
        return {"format": fmt, "code": final_code, "preview_url": preview_url, "render_error": render_error}
    if fmt == "graphviz":
        clean_code = _ensure_graphviz_cjk(clean_code)
        preview_url, render_error = _render_graphviz_svg(clean_code, user_id=user_id)
        if not preview_url and not render_error:
            render_error = "当前运行环境未安装 Graphviz dot 命令行工具，可下载 .dot 文件或切换为 Mermaid 实时预览。"
        return {"format": fmt, "code": clean_code, "preview_url": preview_url, "render_error": render_error}
    raise ValueError("仅支持 matplotlib / graphviz 后端重新渲染")


# ----------------------------------------------------------------------------
# 3. CSV 科研数据可视化（委托独立引擎 charts.py：7 图型 / 误差棒 / 归一化 / AI 微调 / 手改重跑）
# ----------------------------------------------------------------------------
_escape_latex = chart_engine.escape_latex


def visualize_csv(
    csv_bytes: bytes,
    *,
    chart_type: str = "bar",
    title: str = "Experimental Results Comparison",
    instruction: str = "",
    style_preset: str = "neurips",
    normalize: bool = False,
    selected_metrics: list[str] | None = None,
    lower_better_cols: list[str] | None = None,
    user_id: int | None = None,
) -> dict:
    return chart_engine.visualize_csv_enhanced(
        csv_bytes,
        work_dir=_assets_dir(user_id),
        chart_type=chart_type,
        title=title,
        instruction=instruction,
        style_preset=style_preset,
        normalize=normalize,
        selected_metrics=selected_metrics,
        lower_better_cols=lower_better_cols,
    )


def refine_chart_code(
    csv_bytes: bytes,
    *,
    current_code: str,
    instruction: str,
    user_id: int | None = None,
) -> dict:
    return chart_engine.refine_chart_code_enhanced(
        csv_bytes,
        current_code=current_code,
        instruction=instruction,
        work_dir=_assets_dir(user_id),
    )


def render_chart_code(
    csv_bytes: bytes,
    *,
    code: str,
    user_id: int | None = None,
) -> dict:
    return chart_engine.render_chart_code_enhanced(
        csv_bytes,
        code=code,
        work_dir=_assets_dir(user_id),
    )


# ----------------------------------------------------------------------------
# 4. 学术润色与中英顶会互译（委托独立引擎 polish.py：确定性 LaTeX 护盾 / 4模式×4强度×8体裁 / 多轮精修 / 审稿挑刺）
# ----------------------------------------------------------------------------
def academic_translate(text: str, *, style: str = "IEEE / NeurIPS", mode: str = "zh2en") -> dict:
    return polish_engine.run_polish(text, mode=mode, venue=style)


def academic_polish(
    text: str,
    *,
    mode: str = "zh2en",
    venue: str = "IEEE / NeurIPS",
    intensity: str = "standard",
    section_type: str = "general",
    glossary: list[dict[str, str]] | None = None,
    custom_instruction: str = "",
    paper_ids: list[int] | None = None,
    db: Session | None = None,
    user_id: int | None = None,
) -> dict:
    return polish_engine.run_polish(
        text,
        mode=mode,
        venue=venue,
        intensity=intensity,
        section_type=section_type,
        glossary=glossary,
        custom_instruction=custom_instruction,
        paper_ids=paper_ids,
        db=db,
        user_id=user_id,
    )


def refine_academic_polish(
    *,
    source_text: str,
    current_polished: str,
    instruction: str,
    mode: str = "zh2en",
    venue: str = "IEEE / NeurIPS",
    glossary: list[dict[str, str]] | None = None,
) -> dict:
    return polish_engine.refine_polish(
        source_text=source_text,
        current_polished=current_polished,
        instruction=instruction,
        mode=mode,
        venue=venue,
        glossary=glossary,
    )


def critique_academic_text(
    text: str,
    *,
    venue: str = "IEEE / NeurIPS",
    section_type: str = "general",
) -> dict:
    return polish_engine.critique_manuscript(text, venue=venue, section_type=section_type)


def extract_polish_terms(db: Session, user_id: int, paper_ids: list[int]) -> list[dict[str, str]]:
    return polish_engine.extract_paper_glossary(db, user_id, paper_ids)
