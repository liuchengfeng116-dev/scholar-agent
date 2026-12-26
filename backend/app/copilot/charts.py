"""科研 CSV 鲁棒解析与顶会出版级数据可视化引擎（7 大图型、误差棒、多量纲归一化、LaTeX/TikZ/Mermaid、AI 定制与手改重跑）。"""

from __future__ import annotations

import csv
import io
import logging
import math
import re
import uuid
from pathlib import Path

import pandas as pd

from app.copilot.sandbox import run_chart_script, sanitize_sandbox_error
from app.core.config import settings
from app.llm import client as llm

log = logging.getLogger(__name__)

MAX_CSV_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_ROWS = 100
MAX_COLS = 20

VALID_CHART_TYPES = ("bar", "line", "radar2d", "radar3d", "heatmap", "scatter", "table")

CHART_PALETTES: dict[str, list[str]] = {
    # 色盲友好、低刺眼度的顶会学术色板
    "neurips": ["#2563EB", "#0D9488", "#D97706", "#7C3AED", "#E11D48", "#0284C7", "#4F46E5", "#16A34A"],
    "ieee": ["#1E293B", "#2563EB", "#64748B", "#0F766B", "#B45309", "#475569", "#1D4ED8", "#334155"],
    "nature": ["#0072B2", "#009E73", "#E69F00", "#CC79A7", "#D55E00", "#56B4E9", "#332288", "#44AA99"],
    "cvpr": ["#EA580C", "#2563EB", "#0D9488", "#9333EA", "#DC2626", "#CA8A04", "#0891B2", "#16A34A"],
}

_LOWER_BETTER_RE = re.compile(
    r"(memory|mem\b|latency|time|cost|loss|error|err\b|perplexity|\bppl\b|params|flops|"
    r"delay|size|runtime|ms\b|sec\b|wer\b|cer\b|mse\b|mae\b|rmse\b|"
    r"显存|延迟|耗时|误差|损失|成本|参数|时长|内存|功耗)",
    re.I,
)

_MISSING_TOKENS = {"", "-", "--", "—", "–", "n/a", "na", "nan", "null", "none", "nil"}

_MEAN_STD_RE = re.compile(
    r"^\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%?\s*(?:±|\+/-|\+\s*/\s*-)\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%?\s*$"
)
_NUM_UNIT_RE = re.compile(
    r"^\s*([+-]?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:%|ms|s|gb|mb|kb|tb|x|×|m|b|k)?\s*$",
    re.I,
)

_LATEX_ESC_MAP = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "^": r"\textasciicircum{}",
    "~": r"\textasciitilde{}",
}
_LATEX_ESC_RE = re.compile("|".join(re.escape(k) for k in _LATEX_ESC_MAP))


def escape_latex(val: object) -> str:
    """单遍正则 LaTeX 特殊字符转义（杜绝反斜杠二次转义破坏，补全 ^ 与 ~）。"""
    s = str(val if val is not None else "")
    return _LATEX_ESC_RE.sub(lambda m: _LATEX_ESC_MAP[m.group(0)], s)


def _ensure_tikz_cjk_chart(code: str) -> str:
    if not code or not re.search(r"[\u4e00-\u9fff]", code):
        return code
    if re.search(r"\\usepackage(?:\[[^\]]*\])?\{(?:ctex|xeCJK)\}", code):
        return code
    return re.sub(
        r"(\\documentclass(?:\[[^\]]*\])?\{[^\}]+\})",
        r"\1\n% 若在 Overleaf 编译中文，请在 Menu -> Compiler 选择 XeLaTeX\n\\usepackage{ctex}",
        code,
        count=1,
    )


def _decode_csv_bytes(raw_bytes: bytes) -> str:
    if not raw_bytes or not raw_bytes.strip():
        raise ValueError("CSV 内容为空")
    if len(raw_bytes) > MAX_CSV_BYTES:
        raise ValueError(f"CSV 文件过大（上限 {MAX_CSV_BYTES // (1024 * 1024)}MB），请精简后重试")
    if b"\x00" in raw_bytes[:4096]:
        raise ValueError("检测到非文本二进制文件，请上传标准 UTF-8 / GBK 文本 CSV 文件（勿直接改名 .xlsx）")

    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "latin1"):
        try:
            text = raw_bytes.decode(enc)
            if text.strip():
                return text
        except UnicodeDecodeError:
            continue
    raise ValueError("无法解码该 CSV 文件，请保存为 UTF-8 或 GBK 编码后重试")


def _detect_delimiter(text: str) -> str:
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    sample = "\n".join(lines[:10])
    if not sample:
        return ","
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",\t;")
        if dialect.delimiter in (",", "\t", ";"):
            return dialect.delimiter
    except Exception:  # noqa: BLE001
        pass
    first = lines[0]
    counts = {d: first.count(d) for d in (",", "\t", ";")}
    best_d = max(counts, key=lambda k: counts[k])
    return best_d if counts[best_d] > 0 else ","


def _parse_cell_value(raw: str) -> tuple[float, float]:
    """解析单个学术实验表格单元格，返回 (val, std)；非数值返回 (nan, nan)。"""
    s = (raw or "").strip()
    if s.lower() in _MISSING_TOKENS:
        return math.nan, math.nan

    m_std = _MEAN_STD_RE.match(s)
    if m_std:
        try:
            v = float(m_std.group(1).replace(",", ""))
            sd = abs(float(m_std.group(2).replace(",", "")))
            return (v if math.isfinite(v) else math.nan), (sd if math.isfinite(sd) else math.nan)
        except ValueError:
            return math.nan, math.nan

    m_num = _NUM_UNIT_RE.match(s)
    if m_num:
        try:
            v = float(m_num.group(1).replace(",", ""))
            return (v if math.isfinite(v) else math.nan), math.nan
        except ValueError:
            return math.nan, math.nan

    return math.nan, math.nan


def parse_scientific_csv(raw_bytes: bytes) -> dict:
    """稳健解析真实科研 CSV（兼容 Excel GBK / UTF-8-BOM / 分号 / TSV / % / ± 误差棒 / 千分位 / 缺失值）。"""
    text = _decode_csv_bytes(raw_bytes)
    delim = _detect_delimiter(text)
    clean_lines = [ln for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if len(clean_lines) < 2:
        raise ValueError("CSV 至少需要包含表头与 1 行有效数据")

    try:
        raw_df = pd.read_csv(
            io.StringIO("\n".join(clean_lines)),
            sep=delim,
            dtype=str,
            keep_default_na=False,
            on_bad_lines="skip",
        )
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"CSV 格式解析失败：{exc}") from exc

    if raw_df.empty:
        raise ValueError("CSV 数据为空")

    # 剔除 Excel 尾随逗号导致的空 Unnamed 列，清理列名空白与重名
    kept_cols: list[str] = []
    seen_names: dict[str, int] = {}
    new_col_names: list[str] = []
    for col in raw_df.columns:
        cname = str(col).replace("\ufeff", "").strip()
        col_vals = [str(v).strip() for v in raw_df[col].tolist()]
        if cname.lower().startswith("unnamed:") and all(v == "" for v in col_vals):
            continue
        if not cname:
            cname = f"Col_{len(kept_cols) + 1}"
        if cname in seen_names:
            seen_names[cname] += 1
            unique_name = f"{cname}_{seen_names[cname]}"
        else:
            seen_names[cname] = 1
            unique_name = cname
        kept_cols.append(col)
        new_col_names.append(unique_name)

    raw_df = raw_df[kept_cols].copy()
    raw_df.columns = new_col_names
    # 剔除全空行
    raw_df = raw_df[raw_df.apply(lambda r: any(str(v).strip() != "" for v in r), axis=1)].reset_index(drop=True)
    if raw_df.empty:
        raise ValueError("CSV 未包含有效数据行")

    truncated = False
    if len(raw_df) > MAX_ROWS:
        raw_df = raw_df.head(MAX_ROWS).copy()
        truncated = True
    if len(raw_df.columns) > MAX_COLS:
        raw_df = raw_df.iloc[:, :MAX_COLS].copy()
        truncated = True

    # 逐列探测数值列与误差棒（± std）
    num_data: dict[str, list[float]] = {}
    std_data: dict[str, list[float]] = {}
    numeric_cols: list[str] = []
    has_std_cols: list[str] = []

    for col in raw_df.columns:
        vals: list[float] = []
        stds: list[float] = []
        non_empty = 0
        parsed_ok = 0
        any_std = False
        for cell in raw_df[col].tolist():
            cs = str(cell).strip()
            if cs and cs.lower() not in _MISSING_TOKENS:
                non_empty += 1
            v, sd = _parse_cell_value(cs)
            vals.append(v)
            stds.append(sd)
            if not math.isnan(v):
                parsed_ok += 1
            if not math.isnan(sd):
                any_std = True
        if non_empty > 0 and parsed_ok / non_empty >= 0.6:
            numeric_cols.append(col)
            num_data[col] = vals
            std_data[col] = stds
            if any_std:
                has_std_cols.append(col)

    non_num_cols = [c for c in raw_df.columns if c not in numeric_cols]
    label_col = non_num_cols[0] if non_num_cols else raw_df.columns[0]
    if label_col in numeric_cols and len(numeric_cols) > 1:
        # 若所有列都是数值（如 Epoch, Loss, Acc），首列当 X 轴标签，剩余列为指标
        numeric_cols = [c for c in numeric_cols if c != label_col]

    if not numeric_cols:
        raise ValueError("未在 CSV 中检测到可绘图的数值指标列，请检查数据格式")

    # 构造供沙箱直接读取的标准 UTF-8 逗号 CSV（含清晰数值列与可选 __std__ 伴随误差列）
    sandbox_df = pd.DataFrame()
    sandbox_df[label_col] = [str(v).strip() or f"Row {i + 1}" for i, v in enumerate(raw_df[label_col].tolist())]
    for col in numeric_cols:
        sandbox_df[col] = num_data[col]
        if col in has_std_cols:
            sandbox_df[f"__std__{col}"] = std_data[col]

    # 供前端表格展示与编辑的纯净 UTF-8 逗号 CSV（保留原始 ± / % 展示文本）
    disp_df = raw_df[[label_col] + [c for c in raw_df.columns if c != label_col]].copy()
    cleaned_display_csv = disp_df.to_csv(index=False)
    sandbox_csv = sandbox_df.to_csv(index=False)

    auto_lower_better = [c for c in numeric_cols if _LOWER_BETTER_RE.search(c)]

    return {
        "raw_df": disp_df,
        "sandbox_df": sandbox_df,
        "num_data": num_data,
        "std_data": std_data,
        "label_col": label_col,
        "numeric_cols": numeric_cols,
        "has_std_cols": has_std_cols,
        "auto_lower_better": auto_lower_better,
        "cleaned_display_csv": cleaned_display_csv,
        "sandbox_csv": sandbox_csv,
        "truncated": truncated,
        "delimiter": delim,
    }


def _fmt_smart(val: float, decimals: int | None = None) -> str:
    if not math.isfinite(val):
        return "--"
    if decimals is not None:
        return f"{val:.{decimals}f}"
    av = abs(val)
    if av == 0:
        return "0"
    if av < 0.01:
        return f"{val:.4f}".rstrip("0").rstrip(".")
    if av < 1:
        return f"{val:.3f}".rstrip("0").rstrip(".")
    if av < 100:
        return f"{val:.2f}".rstrip("0").rstrip(".")
    if av < 10000:
        return f"{val:.1f}".rstrip("0").rstrip(".")
    return f"{val:,.0f}"


def _column_decimals(vals: list[float]) -> int:
    finite = [v for v in vals if math.isfinite(v)]
    if not finite:
        return 2
    mx = max(abs(v) for v in finite)
    if mx >= 1000:
        return 0
    if mx >= 10:
        return 1
    if mx >= 1:
        return 2
    return 3


def _build_chart_code(
    parsed: dict,
    *,
    chart_type: str,
    title: str,
    selected_metrics: list[str],
    normalize: bool,
    lower_better_cols: list[str],
    style_preset: str,
) -> str:
    """生成 7 大顶会出版级 Matplotlib 绘图脚本（自带误差棒、防图例遮挡、支持 PNG+SVG 双输出）。"""
    label_col = parsed["label_col"]
    metrics = [m for m in selected_metrics if m in parsed["numeric_cols"]] or parsed["numeric_cols"][:6]
    has_std = set(parsed["has_std_cols"])
    lower_set = set(lower_better_cols)
    palette = CHART_PALETTES.get(style_preset, CHART_PALETTES["neurips"])
    disp_df: pd.DataFrame = parsed["raw_df"]

    save_tail = (
        "plt.savefig(OUT_PNG, dpi=240, bbox_inches='tight', facecolor='white')\n"
        "if OUT_SVG:\n"
        "    plt.savefig(OUT_SVG, bbox_inches='tight', facecolor='white')\n"
        "plt.close()\n"
    )

    if chart_type == "table":
        # 真学术 Booktabs 三线表 PNG（白底、粗顶底线、细表头线、0 竖线、列最优自动加粗、动态列宽防顶边）
        show_cols = [label_col] + metrics[:8]
        sub_disp = disp_df[show_cols].head(15)
        col_headers = [f"{c} (↓)" if c in lower_set else str(c) for c in show_cols]
        # 找出每列最优行索引
        best_rows: dict[int, set[int]] = {}
        for ci, col in enumerate(show_cols):
            if col == label_col:
                continue
            vals = parsed["num_data"].get(col, [])[: len(sub_disp)]
            valid = [(ri, v) for ri, v in enumerate(vals) if math.isfinite(v)]
            if valid:
                target_v = min(v for _, v in valid) if col in lower_set else max(v for _, v in valid)
                best_rows[ci] = {ri for ri, v in valid if abs(v - target_v) <= 1e-9}

        cell_rows: list[list[str]] = []
        for ri in range(len(sub_disp)):
            row_cells = []
            for col in show_cols:
                raw_s = str(sub_disp.iloc[ri][col]).strip()
                row_cells.append(raw_s if raw_s and raw_s.lower() not in _MISSING_TOKENS else "--")
            cell_rows.append(row_cells)

        # 按内容宽度自适应分配列宽
        max_lens = [
            max([len(col_headers[ci])] + [len(r[ci]) for r in cell_rows]) + 3
            for ci in range(len(show_cols))
        ]
        total_len = sum(max_lens) or 1
        col_widths = [round(ml / total_len, 4) for ml in max_lens]
        fig_w = max(7.2, min(14.5, total_len * 0.135))
        fig_h = max(2.6, min(9.5, (len(cell_rows) + 2) * 0.44 + 0.9))

        return f"""
col_headers = {repr(col_headers)}
cell_rows = {repr(cell_rows)}
col_widths = {repr(col_widths)}
best_rows = {repr({k: sorted(v) for k, v in best_rows.items()})}

fig, ax = plt.subplots(figsize=({fig_w:.2f}, {fig_h:.2f}), facecolor='white')
ax.set_facecolor('white')
ax.axis('off')

n_rows = len(cell_rows)
n_cols = len(col_headers)
xs = [0.0]
for w in col_widths:
    xs.append(xs[-1] + w)

y_top = n_rows + 1.25
y_mid = n_rows + 0.25
y_bot = 0.05

# Booktabs 三线：粗顶线、细中线、粗底线（无任何竖线）
ax.plot([0.0, 1.0], [y_top, y_top], color='#0F172A', linewidth=2.0)
ax.plot([0.0, 1.0], [y_mid, y_mid], color='#334155', linewidth=1.1)
ax.plot([0.0, 1.0], [y_bot, y_bot], color='#0F172A', linewidth=2.0)

for ci, hdr in enumerate(col_headers):
    ha = 'left' if ci == 0 else 'center'
    tx = xs[ci] + 0.012 if ci == 0 else (xs[ci] + xs[ci + 1]) / 2
    ax.text(tx, (y_top + y_mid) / 2, hdr, ha=ha, va='center', fontsize=10, fontweight='bold', color='#0F172A')

for ri, row in enumerate(cell_rows):
    yc = n_rows - ri - 0.35
    if ri % 2 == 1:
        ax.axhspan(yc - 0.48, yc + 0.48, xmin=0.0, xmax=1.0, facecolor='#F8FAFC', zorder=0)
    for ci, txt in enumerate(row):
        ha = 'left' if ci == 0 else 'center'
        tx = xs[ci] + 0.012 if ci == 0 else (xs[ci] + xs[ci + 1]) / 2
        is_best = ri in best_rows.get(ci, [])
        ax.text(
            tx, yc, txt,
            ha=ha, va='center', fontsize=9.8,
            fontweight='bold' if is_best else 'normal',
            color='{palette[0]}' if is_best else '#1E293B',
            zorder=2,
        )

ax.set_xlim(-0.01, 1.01)
ax.set_ylim(-0.25, y_top + 0.35)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=12)
{save_tail}"""

    if chart_type == "bar":
        return f"""
df = pd.read_csv(CSV_PATH).head(12)
metrics = {repr(metrics[:6])}
has_std = {repr(sorted(has_std))}
lower_set = {repr(sorted(lower_set))}
normalize = {repr(bool(normalize))}
palette = {repr(palette)}

labels = [str(v)[:20] for v in df[{repr(label_col)}]]
x = np.arange(len(labels))
n_m = len(metrics)
w = min(0.76 / max(1, n_m), 0.34)
fig, ax = plt.subplots(figsize=(max(8.2, len(labels) * 1.35), 5.1), facecolor='white')
ax.set_facecolor('white')

max_y = 0.0
for idx, col in enumerate(metrics):
    raw_vals = pd.to_numeric(df[col], errors='coerce').values.astype(float)
    std_col = f'__std__{{col}}'
    raw_stds = pd.to_numeric(df[std_col], errors='coerce').values.astype(float) if (col in has_std and std_col in df.columns) else None
    scale = float(np.nanmax(np.abs(raw_vals))) if (normalize and np.any(np.isfinite(raw_vals))) else 1.0
    if scale <= 0:
        scale = 1.0
    vals = (raw_vals / scale * 100.0) if normalize else raw_vals
    stds = (raw_stds / scale * 100.0) if (raw_stds is not None and normalize) else raw_stds
    vals_plot = np.nan_to_num(vals, nan=0.0)
    stds_plot = np.nan_to_num(stds, nan=0.0) if stds is not None else None

    disp_lbl = f'{{col}} (↓)' if col in lower_set else str(col)
    offs = (idx - (n_m - 1) / 2.0) * w
    bars = ax.bar(
        x + offs, vals_plot, width=w * 0.92,
        yerr=stds_plot, capsize=3 if stds_plot is not None else 0,
        error_kw=dict(ecolor='#334155', lw=1.1, capthick=1.1),
        color=palette[idx % len(palette)], edgecolor='white', linewidth=0.8,
        label=disp_lbl, alpha=0.92, zorder=3,
    )
    finite_top = np.nanmax(vals_plot + (stds_plot if stds_plot is not None else 0.0)) if len(vals_plot) else 0.0
    max_y = max(max_y, float(finite_top))

    if n_m <= 4 or len(labels) <= 5:
        for bi, b in enumerate(bars):
            rv = raw_vals[bi]
            if not np.isfinite(rv):
                continue
            top_h = b.get_height() + (float(stds_plot[bi]) if stds_plot is not None else 0.0)
            txt = f'{{rv:.2f}}' if abs(rv) < 10 else (f'{{rv:.1f}}' if abs(rv) < 1000 else f'{{rv:.0f}}')
            ax.text(
                b.get_x() + b.get_width() / 2, top_h + max_y * 0.015,
                txt, ha='center', va='bottom', fontsize=8.0, color='#334155', fontweight='medium',
            )

ax.set_xticks(x)
ax.set_xticklabels(labels, rotation=16 if len(labels) > 4 else 0, ha='right' if len(labels) > 4 else 'center', fontsize=9.5)
ax.set_ylabel('Normalized Score (% of col max)' if normalize else (metrics[0] if n_m == 1 else 'Metric Value'), fontsize=10, color='#334155')
ax.set_ylim(0, max(1.0, max_y * 1.18))
ax.grid(axis='y', linestyle='--', alpha=0.35, color='#CBD5E1', zorder=0)
ax.spines['top'].set_visible(False)
ax.spines['right'].set_visible(False)
ax.spines['left'].set_color('#94A3B8')
ax.spines['bottom'].set_color('#94A3B8')
n_leg_cols = min(4, max(1, n_m))
leg_rows = (n_m + n_leg_cols - 1) // n_leg_cols
ax.legend(loc='lower center', bbox_to_anchor=(0.5, 1.01), ncol=n_leg_cols, frameon=False, fontsize=9)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=32 + 22 * max(0, leg_rows - 1))
plt.tight_layout()
{save_tail}"""

    if chart_type == "line":
        return f"""
df = pd.read_csv(CSV_PATH).head(40)
metrics = {repr(metrics[:6])}
has_std = {repr(sorted(has_std))}
lower_set = {repr(sorted(lower_set))}
normalize = {repr(bool(normalize))}
palette = {repr(palette)}

labels = [str(v)[:18] for v in df[{repr(label_col)}]]
x = np.arange(len(labels))
n_m = len(metrics)
markers = ['o', 's', '^', 'D', 'v', 'P']
fig, ax = plt.subplots(figsize=(8.6, 5.0), facecolor='white')
ax.set_facecolor('white')

for idx, col in enumerate(metrics):
    raw_vals = pd.to_numeric(df[col], errors='coerce').values.astype(float)
    std_col = f'__std__{{col}}'
    raw_stds = pd.to_numeric(df[std_col], errors='coerce').values.astype(float) if (col in has_std and std_col in df.columns) else None
    scale = float(np.nanmax(np.abs(raw_vals))) if (normalize and np.any(np.isfinite(raw_vals))) else 1.0
    if scale <= 0:
        scale = 1.0
    vals = (raw_vals / scale * 100.0) if normalize else raw_vals
    stds = (raw_stds / scale * 100.0) if (raw_stds is not None and normalize) else raw_stds
    color = palette[idx % len(palette)]
    disp_lbl = f'{{col}} (↓)' if col in lower_set else str(col)
    ax.plot(x, vals, marker=markers[idx % len(markers)], markersize=6.5, linewidth=2.2, color=color, label=disp_lbl, zorder=4)
    if stds is not None and np.any(np.isfinite(stds)):
        sd_clean = np.nan_to_num(stds, nan=0.0)
        ax.fill_between(x, vals - sd_clean, vals + sd_clean, color=color, alpha=0.14, zorder=2)

step = max(1, len(labels) // 12)
ax.set_xticks(x[::step])
ax.set_xticklabels(labels[::step], rotation=18 if len(labels) > 5 else 0, ha='right' if len(labels) > 5 else 'center', fontsize=9.5)
ax.set_ylabel('Normalized Score (% of col max)' if normalize else (metrics[0] if n_m == 1 else 'Metric Value'), fontsize=10, color='#334155')
ax.grid(True, linestyle='--', alpha=0.35, color='#CBD5E1', zorder=0)
ax.spines['top'].set_visible(False)
ax.spines['right'].set_visible(False)
ax.spines['left'].set_color('#94A3B8')
ax.spines['bottom'].set_color('#94A3B8')
ymin, ymax = ax.get_ylim()
yspan = max(1e-6, ymax - ymin)
ax.set_ylim(ymin - yspan * 0.05, ymax + yspan * 0.08)
n_leg_cols = min(4, max(1, n_m))
leg_rows = (n_m + n_leg_cols - 1) // n_leg_cols
ax.legend(loc='lower center', bbox_to_anchor=(0.5, 1.02), ncol=n_leg_cols, frameon=False, fontsize=9)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=32 + 22 * max(0, leg_rows - 1))
plt.tight_layout()
{save_tail}"""

    if chart_type == "radar2d":
        return f"""
df = pd.read_csv(CSV_PATH).head(8)
metrics = {repr(metrics[:8])}
lower_set = {repr(sorted(lower_set))}
palette = {repr(palette)}

labels = [str(v)[:18] for v in df[{repr(label_col)}]]
vals_mat = df[metrics].apply(pd.to_numeric, errors='coerce').values.astype(float)
norm = np.zeros_like(vals_mat, dtype=float)
for ci, col in enumerate(metrics):
    col_v = vals_mat[:, ci]
    valid = col_v[np.isfinite(col_v)]
    if len(valid) == 0:
        continue
    cmin, cmax = float(valid.min()), float(valid.max())
    if col in lower_set:
        # 越低越优指标反向映射，保证雷达图面积越大代表综合性能越强
        if cmax > cmin:
            norm[:, ci] = 0.25 + 0.75 * (cmax - np.nan_to_num(col_v, nan=cmax)) / (cmax - cmin)
        else:
            norm[:, ci] = 0.8
    else:
        denom = cmax if cmax > 0 else 1.0
        norm[:, ci] = np.clip(np.nan_to_num(col_v, nan=0.0) / denom, 0.0, 1.0)

N = len(metrics)
angles = np.linspace(0, 2 * np.pi, N, endpoint=False).tolist()
angles_closed = angles + [angles[0]]

fig, ax = plt.subplots(figsize=(7.6, 5.8), subplot_kw=dict(polar=True), facecolor='white')
ax.set_facecolor('#FCFDFE')
ax.set_theta_offset(np.pi / 2)
ax.set_theta_direction(-1)

spoke_labels = [f'{{m}} (↓优)' if m in lower_set else str(m) for m in metrics]
ax.set_xticks(angles)
ax.set_xticklabels(spoke_labels, fontsize=9.8, fontweight='bold', color='#1E293B')
ax.tick_params(axis='x', pad=12)
ax.set_rlabel_position(30)
ax.set_yticks([0.25, 0.5, 0.75, 1.0])
ax.set_yticklabels(['25%', '50%', '75%', '100%'], fontsize=8, color='#64748B')
ax.set_ylim(0, 1.08)
ax.grid(color='#CBD5E1', linestyle='--', linewidth=0.8)
ax.spines['polar'].set_color('#CBD5E1')

for ri, (lbl, row) in enumerate(zip(labels, norm)):
    vals_c = row.tolist() + [row[0]]
    color = palette[ri % len(palette)]
    ax.plot(angles_closed, vals_c, linewidth=2.2, color=color, marker='o', markersize=5, label=lbl)
    ax.fill(angles_closed, vals_c, color=color, alpha=0.14)

ax.legend(loc='upper left', bbox_to_anchor=(1.08, 1.02), frameon=False, fontsize=9.2)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=24)
plt.tight_layout()
{save_tail}"""

    if chart_type == "heatmap":
        return f"""
df = pd.read_csv(CSV_PATH).head(15)
metrics = {repr(metrics[:10])}
lower_set = {repr(sorted(lower_set))}

labels = [str(v)[:22] for v in df[{repr(label_col)}]]
raw_mat = df[metrics].apply(pd.to_numeric, errors='coerce').values.astype(float)
norm_mat = np.zeros_like(raw_mat, dtype=float)
best_mask = np.zeros_like(raw_mat, dtype=bool)

for ci, col in enumerate(metrics):
    cv = raw_mat[:, ci]
    valid = cv[np.isfinite(cv)]
    if len(valid) == 0:
        continue
    cmin, cmax = float(valid.min()), float(valid.max())
    span = (cmax - cmin) if cmax > cmin else 1.0
    if col in lower_set:
        norm_mat[:, ci] = (cmax - np.nan_to_num(cv, nan=cmax)) / span
        best_mask[:, ci] = np.isfinite(cv) & (np.abs(cv - cmin) <= 1e-9)
    else:
        norm_mat[:, ci] = (np.nan_to_num(cv, nan=cmin) - cmin) / span
        best_mask[:, ci] = np.isfinite(cv) & (np.abs(cv - cmax) <= 1e-9)

fig, ax = plt.subplots(figsize=(max(7.2, len(metrics) * 1.25 + 2.2), max(4.0, len(labels) * 0.62 + 1.5)), facecolor='white')
cmap_name = 'YlGnBu' if {repr(style_preset)} in ('neurips', 'nature') else ('Blues' if {repr(style_preset)} == 'ieee' else 'YlOrBr')
im = ax.imshow(norm_mat, cmap=cmap_name, aspect='auto', vmin=0.0, vmax=1.0)

col_labels = [f'{{m}}\\n(↓)' if m in lower_set else str(m) for m in metrics]
ax.set_xticks(np.arange(len(metrics)))
ax.set_xticklabels(col_labels, fontsize=9.5, fontweight='bold', color='#1E293B')
ax.set_yticks(np.arange(len(labels)))
ax.set_yticklabels(labels, fontsize=9.5, color='#1E293B')

for ri in range(len(labels)):
    for ci in range(len(metrics)):
        rv = raw_mat[ri, ci]
        txt = '--' if not np.isfinite(rv) else (f'{{rv:.2f}}' if abs(rv) < 10 else (f'{{rv:.1f}}' if abs(rv) < 1000 else f'{{rv:.0f}}'))
        dark_bg = norm_mat[ri, ci] > 0.58
        ax.text(
            ci, ri, txt, ha='center', va='center',
            fontsize=9.5, fontweight='bold' if best_mask[ri, ci] else 'normal',
            color='white' if dark_bg else '#0F172A',
        )

cbar = plt.colorbar(im, ax=ax, fraction=0.036, pad=0.03)
cbar.set_label('Normalized Column Rank (1.0 = Best)', fontsize=8.8, color='#475569')
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=14)
plt.tight_layout()
{save_tail}"""

    if chart_type == "scatter":
        # 帕累托前沿散点图（自动选成本/效率列为 X，性能列为 Y；至少 2 个数值列）
        cost_cands = [m for m in metrics if m in lower_set]
        perf_cands = [m for m in metrics if m not in lower_set]
        if cost_cands and perf_cands:
            x_col, y_col = cost_cands[0], perf_cands[-1]
        elif len(metrics) >= 2:
            x_col, y_col = metrics[0], metrics[-1]
        else:
            x_col, y_col = metrics[0], metrics[0]
        x_lower = x_col in lower_set
        y_lower = y_col in lower_set
        return f"""
df = pd.read_csv(CSV_PATH).head(30)
x_col, y_col = {repr(x_col)}, {repr(y_col)}
x_lower, y_lower = {repr(x_lower)}, {repr(y_lower)}
palette = {repr(palette)}

labels = [str(v)[:20] for v in df[{repr(label_col)}]]
xs = pd.to_numeric(df[x_col], errors='coerce').values.astype(float)
ys = pd.to_numeric(df[y_col], errors='coerce').values.astype(float)
valid = np.isfinite(xs) & np.isfinite(ys)

fig, ax = plt.subplots(figsize=(8.0, 5.2), facecolor='white')
ax.set_facecolor('white')

# 计算帕累托非支配前沿点
pts = [(i, xs[i], ys[i]) for i in range(len(xs)) if valid[i]]
pareto = []
for i, xi, yi in pts:
    dominated = False
    for j, xj, yj in pts:
        if i == j:
            continue
        bx = (xj <= xi) if x_lower else (xj >= xi)
        by = (yj <= yi) if y_lower else (yj >= yi)
        strict = ((xj < xi) if x_lower else (xj > xi)) or ((yj < yi) if y_lower else (yj > yi))
        if bx and by and strict:
            dominated = True
            break
    if not dominated:
        pareto.append((i, xi, yi))
pareto.sort(key=lambda t: t[1])
pareto_ids = {{t[0] for t in pareto}}

if len(pareto) >= 2:
    ax.plot([t[1] for t in pareto], [t[2] for t in pareto], linestyle='--', linewidth=1.8, color=palette[0], alpha=0.85, label='Pareto Frontier', zorder=2)

for idx, (i, xi, yi) in enumerate(pts):
    is_p = i in pareto_ids
    c = palette[0] if is_p else palette[(idx % (len(palette) - 1)) + 1]
    ax.scatter(xi, yi, s=115 if is_p else 78, color=c, edgecolor='white', linewidth=1.4, zorder=4)
    ax.annotate(
        labels[i], (xi, yi), xytext=(7, 6), textcoords='offset points',
        fontsize=9, fontweight='bold' if is_p else 'normal', color='#0F172A', zorder=5,
    )

ax.set_xlabel(f'{{x_col}} (↓ better)' if x_lower else f'{{x_col}} (↑ better)', fontsize=10, color='#334155')
ax.set_ylabel(f'{{y_col}} (↓ better)' if y_lower else f'{{y_col}} (↑ better)', fontsize=10, color='#334155')
ax.grid(True, linestyle='--', alpha=0.35, color='#CBD5E1')
ax.spines['top'].set_visible(False)
ax.spines['right'].set_visible(False)
if len(pareto) >= 2:
    ax.legend(loc='best', frameon=False, fontsize=9)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=14)
plt.tight_layout()
{save_tail}"""

    # 美化去噪版 3D 雷达图（radar3d）：隐藏杂乱笛卡尔刻度、纯白透明背景墙、修复 Z 轴重叠与越低越优极性
    return f"""
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
df = pd.read_csv(CSV_PATH).head(6)
metrics = {repr(metrics[:7])}
lower_set = {repr(sorted(lower_set))}
palette = {repr(palette)}

labels = [str(v)[:18] for v in df[{repr(label_col)}]]
vals_mat = df[metrics].apply(pd.to_numeric, errors='coerce').values.astype(float)
norm = np.zeros_like(vals_mat, dtype=float)
for ci, col in enumerate(metrics):
    cv = vals_mat[:, ci]
    valid = cv[np.isfinite(cv)]
    if len(valid) == 0:
        continue
    cmin, cmax = float(valid.min()), float(valid.max())
    if col in lower_set:
        norm[:, ci] = 0.28 + 0.72 * (cmax - np.nan_to_num(cv, nan=cmax)) / (cmax - cmin) if cmax > cmin else 0.8
    else:
        denom = cmax if cmax > 0 else 1.0
        norm[:, ci] = np.clip(np.nan_to_num(cv, nan=0.0) / denom, 0.0, 1.0)

N = len(metrics)
angles = np.linspace(0, 2 * np.pi, N, endpoint=False)
fig = plt.figure(figsize=(8.8, 6.4), facecolor='white')
ax = fig.add_subplot(111, projection='3d')
ax.set_facecolor('white')
ax.set_axis_off()

elev_deg, azim_deg = 27, 36
az_rad = np.deg2rad(azim_deg)
z_step = 0.48
z_top = max(0.8, (len(labels) - 1) * z_step + 0.14)

theta_ring = np.linspace(0, 2 * np.pi, 90)
for rad in (0.33, 0.66, 1.0):
    ax.plot(rad * np.cos(theta_ring), rad * np.sin(theta_ring), 0, color='#CBD5E1', linestyle='--', linewidth=0.85)
for ang, mname in zip(angles, metrics):
    ax.plot([0, 1.05 * np.cos(ang)], [0, 1.05 * np.sin(ang)], [0, 0], color='#94A3B8', linewidth=0.95)
    tag = f'{{mname}} (↓优)' if mname in lower_set else str(mname)
    # 按相机前后象限动态放置标签：前侧放底环外沿，背侧沿浅虚垂线放顶层上方，彻底杜绝遮挡
    front_dot = np.cos(ang) * np.cos(az_rad) + np.sin(ang) * np.sin(az_rad)
    if front_dot >= -0.05:
        ax.text(1.32 * np.cos(ang), 1.32 * np.sin(ang), -0.08, tag, ha='center', va='center', fontsize=9.2, fontweight='bold', color='#1E293B')
    else:
        ax.plot([1.02 * np.cos(ang), 1.02 * np.cos(ang)], [1.02 * np.sin(ang), 1.02 * np.sin(ang)], [0, z_top + 0.10], color='#CBD5E1', linestyle=':', linewidth=0.9)
        ax.text(1.16 * np.cos(ang), 1.16 * np.sin(ang), z_top + 0.22, tag, ha='center', va='center', fontsize=9.2, fontweight='bold', color='#1E293B')

for ri, (lbl, row_vals) in enumerate(zip(labels, norm)):
    z_lvl = ri * z_step + 0.10
    xs = row_vals * np.cos(angles)
    ys = row_vals * np.sin(angles)
    zs = np.full(N, z_lvl)
    c = palette[ri % len(palette)]
    verts = [list(zip(xs, ys, zs))]
    poly = Poly3DCollection(verts, alpha=0.26, facecolor=c, edgecolor=c, linewidth=2.0)
    ax.add_collection3d(poly)
    ax.plot(np.append(xs, xs[0]), np.append(ys, ys[0]), np.full(N + 1, z_lvl), color=c, linewidth=2.1, label=lbl)
    ax.scatter(xs, ys, zs, color=c, s=30)

ax.set_xlim(-1.45, 1.45)
ax.set_ylim(-1.45, 1.45)
ax.set_zlim(-0.15, z_top + 0.36)
ax.view_init(elev=elev_deg, azim=azim_deg)
ax.set_title({repr(title)}, fontsize=12.5, fontweight='bold', color='#0F172A', pad=10)
ax.legend(loc='upper left', bbox_to_anchor=(0.0, 0.98), fontsize=9.0, frameon=False)
plt.tight_layout()
{save_tail}"""


def build_latex_table(
    parsed: dict,
    *,
    title: str,
    selected_metrics: list[str],
    lower_better_cols: list[str],
) -> str:
    """生成顶会规范 booktabs LaTeX 三线表（自动 \\textbf 列最优、\\underline 次优、$m \\pm s$ 误差棒与 -- 缺失值）。"""
    label_col = parsed["label_col"]
    metrics = [m for m in selected_metrics if m in parsed["numeric_cols"]] or parsed["numeric_cols"][:8]
    lower_set = set(lower_better_cols)
    sub = parsed["raw_df"][[label_col] + metrics].head(15)
    n_rows = len(sub)

    # 计算每列最优值与次优值集合 + 统一小数位
    best_idx: dict[str, set[int]] = {}
    second_idx: dict[str, set[int]] = {}
    col_dec: dict[str, int] = {}
    for col in metrics:
        vals = parsed["num_data"].get(col, [])[:n_rows]
        col_dec[col] = _column_decimals(vals)
        valid = [(ri, v) for ri, v in enumerate(vals) if math.isfinite(v)]
        uniq = sorted({v for _, v in valid}, reverse=(col not in lower_set))
        if uniq:
            best_idx[col] = {ri for ri, v in valid if abs(v - uniq[0]) <= 1e-9}
        if len(uniq) >= 2:
            second_idx[col] = {ri for ri, v in valid if abs(v - uniq[1]) <= 1e-9}

    hdr_cells = [escape_latex(label_col)] + [
        f"{escape_latex(c)} ($\\downarrow$)" if c in lower_set else escape_latex(c) for c in metrics
    ]
    align = "l" + "r" * len(metrics)
    slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")[:24] or "results"
    lines = [
        "% Requires: \\usepackage{booktabs}",
        "\\begin{table}[htbp]",
        "\\centering",
        f"\\caption{{{escape_latex(title)}}}",
        f"\\label{{tab:{slug}}}",
        f"\\begin{{tabular}}{{{align}}}",
        "\\toprule",
        " & ".join(hdr_cells) + " \\\\",
        "\\midrule",
    ]

    for ri in range(n_rows):
        row_out = [escape_latex(str(sub.iloc[ri][label_col]).strip() or f"Row {ri + 1}")]
        for col in metrics:
            v = parsed["num_data"][col][ri]
            sd = parsed["std_data"][col][ri]
            if not math.isfinite(v):
                row_out.append("--")
                continue
            dec = col_dec[col]
            v_str = f"{v:.{dec}f}"
            if math.isfinite(sd):
                sd_str = f"{sd:.{dec}f}"
                if ri in best_idx.get(col, set()):
                    cell = f"$\\mathbf{{{v_str}}} \\pm {sd_str}$"
                elif ri in second_idx.get(col, set()):
                    cell = f"\\underline{{${v_str} \\pm {sd_str}$}}"
                else:
                    cell = f"${v_str} \\pm {sd_str}$"
            else:
                if ri in best_idx.get(col, set()):
                    cell = f"\\textbf{{{v_str}}}"
                elif ri in second_idx.get(col, set()):
                    cell = f"\\underline{{{v_str}}}"
                else:
                    cell = v_str
            row_out.append(cell)
        lines.append(" & ".join(row_out) + " \\\\")

    lines.extend(["\\bottomrule", "\\end{tabular}", "\\end{table}"])
    return "\n".join(lines)


def build_tikz_pgfplots(
    parsed: dict,
    *,
    chart_type: str,
    title: str,
    selected_metrics: list[str],
    normalize: bool,
) -> str:
    """生成 100% Overleaf 可编译的 LaTeX TikZ/PGFPlots 脚本（索引坐标杜绝 symbolic x coords 崩溃 + 自动中文 ctex）。"""
    label_col = parsed["label_col"]
    metrics = [m for m in selected_metrics if m in parsed["numeric_cols"]] or parsed["numeric_cols"][:5]
    n_rows = min(12, len(parsed["raw_df"]))
    x_ticks = ",".join(str(i) for i in range(n_rows))
    x_labels = ",".join(
        f"{{{escape_latex(str(parsed['raw_df'].iloc[i][label_col]).strip()[:20])}}}" for i in range(n_rows)
    )
    is_bar = chart_type in ("bar", "table", "heatmap")
    bar_w = max(5, min(14, int(36 / max(1, len(metrics)))))
    plot_style = (
        f"ybar, bar width={bar_w}pt, ymin=0, enlarge x limits=0.18,"
        if is_bar
        else "enlarge x limits=0.08,"
    )
    colors = ["blue!75!black", "teal!80!black", "orange!85!black", "violet!75!black", "red!75!black"]

    lines = [
        "\\documentclass[border=8pt]{standalone}",
        "\\usepackage{pgfplots}",
        "\\pgfplotsset{compat=1.18}",
        "\\begin{document}",
        "\\begin{tikzpicture}",
        "\\begin{axis}[",
        f"    title={{{escape_latex(title)}}},",
        f"    {plot_style}",
        "    width=12.4cm, height=7.2cm,",
        f"    xtick={{{x_ticks}}},",
        f"    xticklabels={{{x_labels}}},",
        "    x tick label style={rotate=18, anchor=east, font=\\small},",
        f"    ylabel={{{'Normalized (% of max)' if normalize else 'Metric Value'}}},",
        "    ymajorgrids=true, grid style=dashed,",
        "    legend style={at={(0.5,1.03)}, anchor=south, legend columns=-1, draw=none, font=\\small},",
        "]",
    ]
    for idx, col in enumerate(metrics[:5]):
        raw_vals = parsed["num_data"][col][:n_rows]
        finite = [abs(v) for v in raw_vals if math.isfinite(v)]
        scale = (max(finite) if finite else 1.0) if normalize else 1.0
        if scale <= 0:
            scale = 1.0
        pts = " ".join(
            f"({i},{(v / scale * 100.0 if normalize else v):.3f})"
            for i, v in enumerate(raw_vals)
            if math.isfinite(v)
        )
        c_name = colors[idx % len(colors)]
        if is_bar:
            lines.append(f"    \\addplot+[color={c_name}, fill={c_name}!35, thick] coordinates {{{pts}}};")
        else:
            lines.append(f"    \\addplot+[color={c_name}, mark=*, thick, sharp plot] coordinates {{{pts}}};")
        lines.append(f"    \\addlegendentry{{{escape_latex(col)}}}")

    lines.extend(["\\end{axis}", "\\end{tikzpicture}", "\\end{document}"])
    return _ensure_tikz_cjk_chart("\n".join(lines))


def build_mermaid_chart(
    parsed: dict,
    *,
    chart_type: str,
    title: str,
    selected_metrics: list[str],
    normalize: bool,
) -> str:
    """生成可直接由 Mermaid v11 渲染的 xychart-beta 源码（多量纲差距 >8x 时自动按列最大值归一化防压扁）。"""
    label_col = parsed["label_col"]
    metrics = [m for m in selected_metrics if m in parsed["numeric_cols"]] or parsed["numeric_cols"][:5]
    n_rows = min(12, len(parsed["raw_df"]))
    x_labels = ", ".join(
        '"' + re.sub(r'[\r\n"]+', " ", str(parsed["raw_df"].iloc[i][label_col]).strip())[:16] + '"'
        for i in range(n_rows)
    )
    clean_title = re.sub(r'[\r\n"]+', " ", title).strip() or "Experimental Results"

    # 若多指标量纲差异过大，Mermaid 自动归一化到 0~100 保证每条系列都清晰可见
    col_maxes = []
    for col in metrics[:5]:
        fv = [abs(v) for v in parsed["num_data"][col][:n_rows] if math.isfinite(v)]
        col_maxes.append(max(fv) if fv else 1.0)
    auto_norm = normalize or (
        len(col_maxes) >= 2 and min(m for m in col_maxes if m > 0) > 0 and max(col_maxes) / min(m for m in col_maxes if m > 0) > 8.0
    )

    y_lbl = (
        "Normalized (% of col max)"
        if auto_norm
        else " / ".join(re.sub(r'[\r\n"]+', " ", c) for c in metrics[:4])
    )
    lines = [
        "xychart-beta",
        f'    title "{clean_title}"',
        f"    x-axis [{x_labels}]",
        f'    y-axis "{y_lbl}"',
    ]
    for idx, col in enumerate(metrics[:5]):
        scale = col_maxes[idx] if (auto_norm and col_maxes[idx] > 0) else 1.0
        vals = ", ".join(
            f"{((v / scale * 100.0) if auto_norm else v):.2f}" if math.isfinite(v) else "0.00"
            for v in parsed["num_data"][col][:n_rows]
        )
        kw = "bar" if (chart_type in ("bar", "table", "heatmap") and idx == 0) else "line"
        lines.append(f"    %% {col}")
        lines.append(f"    {kw} [{vals}]")
    return "\n".join(lines)


def _sanitize_chart_python(code: str) -> str:
    s = (code or "").strip()
    m = re.search(r"```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```", s)
    if m:
        s = m.group(1).strip()
    s = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", s)
    s = re.sub(r"\s*```$", "", s)
    s = re.sub(r"(?m)^\s*(?:OUT_PNG|OUT_SVG|CSV_PATH)\s*=\s*.+$", "", s)
    if "savefig" not in s:
        s = (
            s.rstrip()
            + "\nplt.savefig(OUT_PNG, dpi=240, bbox_inches='tight', facecolor='white')\n"
            + "if OUT_SVG:\n    plt.savefig(OUT_SVG, bbox_inches='tight', facecolor='white')\nplt.close()\n"
        )
    return s.strip()


def _customize_chart_code_with_llm(
    base_code: str,
    instruction: str,
    *,
    columns: list[str],
    sample_rows: str,
    work_dir: Path,
    csv_path: Path,
    out_png: Path,
    out_svg: Path,
) -> tuple[str, bool, str]:
    """用 LLM 按用户自然语言定制/微调 Matplotlib 图表脚本，带 1 轮沙箱报错自修闭环。"""
    prompt = (
        "你是顶会科研论文数据可视化专家。请基于下方【当前可运行的 Matplotlib 绘图脚本】与【CSV 表结构】，按【用户定制需求】修改脚本。\n"
        "硬性规范：\n"
        "1. 直接输出纯 Python 代码（不要 JSON、不要多余解释）；\n"
        "2. 仅允许使用 matplotlib / numpy / pandas / math，严禁导入 os/sys/subprocess 或调用文件读写方法；\n"
        "3. 严禁重新定义 `CSV_PATH` / `OUT_PNG` / `OUT_SVG`（运行环境已预注入）；数据必须用 `pd.read_csv(CSV_PATH)` 读取；\n"
        "4. 图例放在图外顶部或右侧防遮挡，白底 `facecolor='white'`，结尾必须执行：\n"
        "   `plt.savefig(OUT_PNG, dpi=240, bbox_inches='tight', facecolor='white')`\n"
        "   `if OUT_SVG: plt.savefig(OUT_SVG, bbox_inches='tight', facecolor='white')`\n"
        "   `plt.close()`\n\n"
        f"CSV 列名：{columns}\n前 5 行样本：\n{sample_rows}\n\n"
        f"当前脚本：\n{base_code[:4500]}\n\n"
        f"用户定制需求：{instruction[:900]}"
    )
    with llm.caller_scope("ChartCustomizer"):
        raw = llm.complete(prompt, model=settings.llm_model, temperature=0.15, enable_thinking=False)
    cand = _sanitize_chart_python(raw)
    if not cand:
        return base_code, False, "模型未返回有效脚本"

    ok, msg = run_chart_script(cand, work_dir=work_dir, csv_path=csv_path, out_png=out_png, out_svg=out_svg)
    if ok:
        return cand, True, ""

    # 1 轮自动修复
    fix_prompt = (
        "下面 Matplotlib 图表脚本在沙箱报错，请精准修复并直接输出完整纯 Python 代码（严禁覆盖 CSV_PATH/OUT_PNG/OUT_SVG，严禁非法导入或文件读写）：\n"
        f"报错：{msg[:450]}\n\n代码：\n{cand[:4200]}"
    )
    try:
        with llm.caller_scope("ChartAutoFix"):
            fixed_raw = llm.complete(fix_prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
        fixed = _sanitize_chart_python(fixed_raw)
        if fixed:
            ok2, msg2 = run_chart_script(fixed, work_dir=work_dir, csv_path=csv_path, out_png=out_png, out_svg=out_svg)
            if ok2:
                return fixed, True, ""
            return fixed, False, msg2 or msg
    except Exception as exc:  # noqa: BLE001
        log.warning("ChartAutoFix failed: %s", exc)
    return cand, False, msg


def visualize_csv_enhanced(
    csv_bytes: bytes,
    *,
    work_dir: Path,
    chart_type: str = "bar",
    title: str = "Experimental Results Comparison",
    instruction: str = "",
    style_preset: str = "neurips",
    normalize: bool = False,
    selected_metrics: list[str] | None = None,
    lower_better_cols: list[str] | None = None,
) -> dict:
    """全流程科研 CSV 可视化：智能解析 -> 出版级双格式渲染（PNG+SVG）-> 可选自然语言定制 -> 零幻觉双语图注与 LaTeX/TikZ/Mermaid。"""
    if chart_type not in VALID_CHART_TYPES:
        raise ValueError(f"chart_type 必须为 {' / '.join(VALID_CHART_TYPES)}")

    parsed = parse_scientific_csv(csv_bytes)
    all_num_cols = parsed["numeric_cols"]
    eff_metrics = [m for m in (selected_metrics or []) if m in all_num_cols] or all_num_cols[:6]
    eff_lower = (
        [c for c in lower_better_cols if c in all_num_cols]
        if lower_better_cols is not None
        else parsed["auto_lower_better"]
    )

    uid = uuid.uuid4().hex[:10]
    csv_path = work_dir / f"data_{uid}.csv"
    out_png = work_dir / f"chart_{uid}.png"
    out_svg = work_dir / f"chart_{uid}.svg"

    try:
        csv_path.write_text(parsed["sandbox_csv"], encoding="utf-8")
        base_code = _build_chart_code(
            parsed,
            chart_type=chart_type,
            title=title,
            selected_metrics=eff_metrics,
            normalize=normalize,
            lower_better_cols=eff_lower,
            style_preset=style_preset,
        )

        final_code = base_code
        custom_note = ""
        if instruction.strip():
            cand_code, ok_custom, err_custom = _customize_chart_code_with_llm(
                base_code,
                instruction.strip(),
                columns=list(parsed["sandbox_df"].columns),
                sample_rows=parsed["sandbox_df"].head(5).to_string(index=False),
                work_dir=work_dir,
                csv_path=csv_path,
                out_png=out_png,
                out_svg=out_svg,
            )
            if ok_custom:
                final_code = cand_code
            else:
                custom_note = f"自然语言定制脚本执行未通过（{err_custom[:120]}），已自动回退到高可靠出版级模板。"
                ok_fb, msg_fb = run_chart_script(
                    base_code, work_dir=work_dir, csv_path=csv_path, out_png=out_png, out_svg=out_svg
                )
                if not ok_fb:
                    raise RuntimeError(f"图表渲染失败: {msg_fb}")
        else:
            ok, msg = run_chart_script(
                base_code, work_dir=work_dir, csv_path=csv_path, out_png=out_png, out_svg=out_svg
            )
            if not ok:
                raise RuntimeError(f"图表渲染失败: {msg}")
    finally:
        # 无论成功还是失败，100% 清理临时 CSV 文件，绝不残留
        csv_path.unlink(missing_ok=True)

    # 预计算每列精确最优模型统计，杜绝图注数值幻觉
    label_col = parsed["label_col"]
    raw_df: pd.DataFrame = parsed["raw_df"]
    stat_bullets: list[str] = []
    for col in eff_metrics:
        vals = parsed["num_data"][col]
        valid = [(i, v) for i, v in enumerate(vals) if math.isfinite(v)]
        if not valid:
            continue
        is_low = col in eff_lower
        best_i, best_v = min(valid, key=lambda x: x[1]) if is_low else max(valid, key=lambda x: x[1])
        worst_i, worst_v = max(valid, key=lambda x: x[1]) if is_low else min(valid, key=lambda x: x[1])
        best_lbl = str(raw_df.iloc[best_i][label_col]).strip()
        worst_lbl = str(raw_df.iloc[worst_i][label_col]).strip()
        dir_tag = "越低越优" if is_low else "越高越优"
        stat_bullets.append(
            f"- {col} ({dir_tag}): 最优={best_lbl} ({_fmt_smart(best_v)}), 最弱={worst_lbl} ({_fmt_smart(worst_v)})"
        )

    cap_prompt = (
        "你是顶会学术论文图表撰稿人。请严格根据下方真实统计数据，撰写符合 NeurIPS/IEEE 规范的双语 Figure Caption（英文与中文各一段）"
        "以及 2~3 条核心数据洞察。严禁编造任何数据集中不存在的数字。\n"
        f"图表标题：{title}\n图型：{chart_type} | 是否归一化：{'是' if normalize else '否'}\n"
        + (f"用户定制说明：{instruction}\n" if instruction.strip() else "")
        + f"核心极值统计：\n{chr(10).join(stat_bullets)}\n\n"
        + f"原始数据表（前 12 行）：\n{raw_df[[label_col] + eff_metrics].head(12).to_string(index=False)[:2200]}\n\n"
        + '返回 JSON：{"caption_en": "Figure X: ...", "caption_zh": "图 X：...", "insights": ["洞察1", "洞察2"]}'
    )
    try:
        with llm.caller_scope("ChartCaptioner"):
            cap = llm.chat_json(cap_prompt, model=settings.llm_model_fast, temperature=0.1, enable_thinking=False)
    except Exception:  # noqa: BLE001
        cap = {"caption_en": f"Figure: {title}.", "caption_zh": f"图：{title}。", "insights": []}

    latex_table = build_latex_table(
        parsed, title=title, selected_metrics=eff_metrics, lower_better_cols=eff_lower
    )
    tikz_code = build_tikz_pgfplots(
        parsed, chart_type=chart_type, title=title, selected_metrics=eff_metrics, normalize=normalize
    )
    mermaid_code = build_mermaid_chart(
        parsed, chart_type=chart_type, title=title, selected_metrics=eff_metrics, normalize=normalize
    )

    return {
        "chart_type": chart_type,
        "style_preset": style_preset,
        "normalize": normalize,
        "image_url": f"/api/copilot/assets/{out_png.name}",
        "svg_url": f"/api/copilot/assets/{out_svg.name}" if out_svg.exists() else "",
        "code": final_code.strip(),
        "caption_en": cap.get("caption_en", ""),
        "caption_zh": cap.get("caption_zh", ""),
        "insights": cap.get("insights") or [],
        "latex_table": latex_table,
        "tikz_code": tikz_code,
        "mermaid_code": mermaid_code,
        "columns": list(raw_df.columns),
        "label_col": label_col,
        "numeric_columns": all_num_cols,
        "selected_metrics": eff_metrics,
        "lower_better_cols": eff_lower,
        "has_std_cols": parsed["has_std_cols"],
        "cleaned_csv": parsed["cleaned_display_csv"],
        "row_count": len(raw_df),
        "truncated": parsed["truncated"],
        "custom_note": custom_note,
    }


def refine_chart_code_enhanced(
    csv_bytes: bytes,
    *,
    current_code: str,
    instruction: str,
    work_dir: Path,
) -> dict:
    """对现有数据图表 Python 脚本进行多轮自然语言增量微调，沙箱自修并返回新 PNG+SVG。"""
    parsed = parse_scientific_csv(csv_bytes)
    uid = uuid.uuid4().hex[:10]
    csv_path = work_dir / f"data_{uid}.csv"
    out_png = work_dir / f"chart_{uid}.png"
    out_svg = work_dir / f"chart_{uid}.svg"
    try:
        csv_path.write_text(parsed["sandbox_csv"], encoding="utf-8")
        new_code, ok, msg = _customize_chart_code_with_llm(
            current_code,
            instruction,
            columns=list(parsed["sandbox_df"].columns),
            sample_rows=parsed["sandbox_df"].head(5).to_string(index=False),
            work_dir=work_dir,
            csv_path=csv_path,
            out_png=out_png,
            out_svg=out_svg,
        )
        if not ok:
            raise RuntimeError(sanitize_sandbox_error(msg) or "AI 图表微调执行失败")
        return {
            "code": new_code,
            "image_url": f"/api/copilot/assets/{out_png.name}",
            "svg_url": f"/api/copilot/assets/{out_svg.name}" if out_svg.exists() else "",
            "render_error": "",
        }
    finally:
        csv_path.unlink(missing_ok=True)


def render_chart_code_enhanced(
    csv_bytes: bytes,
    *,
    code: str,
    work_dir: Path,
) -> dict:
    """用户在前端手改数据图表 Python 脚本后，重新在安全沙箱中渲染 PNG+SVG。"""
    parsed = parse_scientific_csv(csv_bytes)
    clean = _sanitize_chart_python(code)
    if not clean:
        raise ValueError("Python 脚本不能为空")
    uid = uuid.uuid4().hex[:10]
    csv_path = work_dir / f"data_{uid}.csv"
    out_png = work_dir / f"chart_{uid}.png"
    out_svg = work_dir / f"chart_{uid}.svg"
    try:
        csv_path.write_text(parsed["sandbox_csv"], encoding="utf-8")
        ok, msg = run_chart_script(clean, work_dir=work_dir, csv_path=csv_path, out_png=out_png, out_svg=out_svg)
        return {
            "code": clean,
            "image_url": f"/api/copilot/assets/{out_png.name}" if ok else "",
            "svg_url": f"/api/copilot/assets/{out_svg.name}" if (ok and out_svg.exists()) else "",
            "render_error": "" if ok else (sanitize_sandbox_error(msg) or "脚本渲染失败"),
        }
    finally:
        csv_path.unlink(missing_ok=True)
