"""安全 Python 沙箱执行器：精确子模块白名单 + 文件 IO/后端逃逸全封堵 + 画布像素防 OOM + PNG/SVG 双产物输出。"""

from __future__ import annotations

import ast
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# 精确安全模块与子模块白名单（封堵 pandas.io.* / matplotlib.backends.* / numpy.lib.npyio 等内部绕过）
_ALLOWED_EXACT_MODULES = {
    "matplotlib",
    "matplotlib.pyplot",
    "matplotlib.patches",
    "matplotlib.colors",
    "matplotlib.ticker",
    "matplotlib.lines",
    "matplotlib.gridspec",
    "matplotlib.patheffects",
    "matplotlib.cm",
    "mpl_toolkits",
    "mpl_toolkits.mplot3d",
    "mpl_toolkits.mplot3d.art3d",
    "numpy",
    "pandas",
    "math",
    "statistics",
    "collections",
    "itertools",
}

_FORBIDDEN_CALLS = {
    "eval",
    "exec",
    "compile",
    "__import__",
    "open",
    "getattr",
    "setattr",
    "delattr",
    "globals",
    "locals",
    "vars",
    "breakpoint",
    "input",
    "dir",
}

# 彻底封堵 pandas / numpy / matplotlib 任意文件读写、PdfPages、DataSource 与 canvas.print_* 逃逸
_FORBIDDEN_ATTRS = {
    "open",
    "get_handle",
    "DataSource",
    "PdfPages",
    "ExcelWriter",
    "ExcelFile",
    "HDFStore",
    "canvas",
    "print_png",
    "print_svg",
    "print_pdf",
    "print_figure",
    "print_raw",
    "io",
    "backends",
    "read_table",
    "read_fwf",
    "read_json",
    "read_xml",
    "read_excel",
    "read_parquet",
    "read_pickle",
    "read_html",
    "read_sql",
    "read_sql_query",
    "read_sql_table",
    "read_feather",
    "read_orc",
    "read_stata",
    "read_sas",
    "read_spss",
    "read_hdf",
    "read_clipboard",
    "read_gbq",
    "to_csv",
    "to_json",
    "to_pickle",
    "to_excel",
    "to_parquet",
    "to_hdf",
    "to_html",
    "to_sql",
    "to_feather",
    "to_stata",
    "to_clipboard",
    "loadtxt",
    "genfromtxt",
    "fromfile",
    "fromregex",
    "load",
    "save",
    "savez",
    "savez_compressed",
    "savetxt",
    "memmap",
    "tofile",
    "imread",
    "imsave",
    "urlretrieve",
    "urlopen",
    "system",
    "popen",
}


def sanitize_sandbox_error(raw: str) -> str:
    """脱敏沙箱报错信息，隐去宿主机绝对路径与临时目录，仅保留对用户和 AI 自修有用的 Python 报错摘要。"""
    s = (raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"[A-Za-z]:\\[^\s\"'()]+?run_chart\.py", "chart_script.py", s)
    s = re.sub(r"/[^\s\"'()]+?/run_chart\.py", "chart_script.py", s)
    s = re.sub(r"[A-Za-z]:\\[^\s\"'()]+?scholar_sbx_[^\s\"'()]*", "<sandbox>", s)
    s = re.sub(r"/tmp/[^\s\"'()]*scholar_sbx_[^\s\"'()]*", "<sandbox>", s)
    s = re.sub(r"[A-Za-z]:\\[^\s\"'()]+?copilot[^\s\"'()]*", "<workspace>", s)
    lines = [ln for ln in s.splitlines() if "UserWarning" not in ln and "findfont:" not in ln]
    return "\n".join(lines[-12:])[:500]


def validate_code_safety(code: str) -> None:
    """AST 严格精确子模块白名单检查，封堵文件读写逃逸、内部子模块绕过、dunder 反射与危险调用。"""
    tree = ast.parse(code)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                mod = alias.name
                if mod not in _ALLOWED_EXACT_MODULES:
                    raise ValueError(f"沙箱仅允许安全科学绘图模块，禁止导入: {mod}")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod not in _ALLOWED_EXACT_MODULES:
                raise ValueError(f"沙箱仅允许安全科学绘图模块，禁止导入: {mod}")
            for alias in node.names:
                if alias.name in _FORBIDDEN_ATTRS or alias.name in _FORBIDDEN_CALLS or alias.name.startswith("_"):
                    raise ValueError(f"沙箱禁止导入受限符号: {alias.name}")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                raise ValueError(f"沙箱禁止访问私有/反射属性: .{node.attr}")
            if node.attr in _FORBIDDEN_ATTRS:
                raise ValueError(f"沙箱禁止文件或受限底层属性: .{node.attr}")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in _FORBIDDEN_CALLS:
                raise ValueError(f"沙箱禁止调用函数: {node.func.id}")
        elif isinstance(node, ast.Name) and node.id.startswith("__") and node.id.endswith("__"):
            raise ValueError(f"沙箱禁止访问内置魔术符号: {node.id}")


def run_chart_script(
    script_body: str,
    *,
    work_dir: Path,
    csv_path: Path | None = None,
    out_png: Path,
    out_svg: Path | None = None,
    timeout_sec: int = 20,
) -> tuple[bool, str]:
    """在独立临时目录与受限子进程中安全执行 Matplotlib 脚本（支持 PNG + 可选矢量 SVG 双输出与像素 OOM 防护）。"""
    try:
        validate_code_safety(script_body)
    except ValueError as exc:
        return False, str(exc)
    work_dir.mkdir(parents=True, exist_ok=True)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    if out_svg is not None:
        out_svg.parent.mkdir(parents=True, exist_ok=True)

    mpl_cache_dir = work_dir.parent / ".mplcache" if work_dir.name.startswith("u_") else work_dir / ".mplcache"
    mpl_cache_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="scholar_sbx_") as tmp_str:
        tmp_dir = Path(tmp_str)
        isolated_csv: Path | None = None
        if csv_path and csv_path.exists():
            isolated_csv = tmp_dir / "input.csv"
            shutil.copy2(csv_path, isolated_csv)
        isolated_png = tmp_dir / "output.png"
        isolated_svg = (tmp_dir / "output.svg") if out_svg is not None else None
        runner_path = tmp_dir / "run_chart.py"

        preamble = (
            "import matplotlib\n"
            "matplotlib.use('Agg')\n"
            "import matplotlib.pyplot as plt\n"
            "from matplotlib.figure import Figure as _MplFigure\n"
            "import numpy as np\n"
            "import pandas as pd\n"
            "plt.rcParams['axes.unicode_minus'] = False\n"
            "plt.rcParams['svg.fonttype'] = 'none'\n"
            "plt.rcParams['font.sans-serif'] = [\n"
            "    'Microsoft YaHei', 'SimHei', 'Noto Sans CJK SC', 'WenQuanYi Zen Hei', 'PingFang SC', 'DejaVu Sans'\n"
            "]\n"
            f"CSV_PATH = {repr(str(isolated_csv)) if isolated_csv else 'None'}\n"
            f"OUT_PNG = {repr(str(isolated_png))}\n"
            f"OUT_SVG = {repr(str(isolated_svg)) if isolated_svg else 'None'}\n"
            "_ALLOWED_SAVE_PATHS = {p for p in (OUT_PNG, OUT_SVG) if p}\n"
            "_orig_read_csv = pd.read_csv\n"
            "def _safe_read_csv(path, *args, **kwargs):\n"
            "    if CSV_PATH is None or str(path) != CSV_PATH:\n"
            "        raise PermissionError('沙箱仅允许读取当前任务 CSV_PATH')\n"
            "    return _orig_read_csv(CSV_PATH, *args, **kwargs)\n"
            "pd.read_csv = _safe_read_csv\n"
            "def _check_fig_size(fig, kwargs):\n"
            "    dpi = float(kwargs.get('dpi') or fig.dpi or 150)\n"
            "    if dpi > 600 or fig.get_figwidth() * dpi > 8500 or fig.get_figheight() * dpi > 8500:\n"
            "        raise ValueError('画布分辨率超出安全上限（最大 8500px / 600dpi）')\n"
            "_orig_plt_savefig = plt.savefig\n"
            "def _safe_plt_savefig(fname, *args, **kwargs):\n"
            "    if str(fname) not in _ALLOWED_SAVE_PATHS:\n"
            "        raise PermissionError('沙箱仅允许保存图像至 OUT_PNG 或 OUT_SVG')\n"
            "    _check_fig_size(plt.gcf(), kwargs)\n"
            "    return _orig_plt_savefig(str(fname), *args, **kwargs)\n"
            "plt.savefig = _safe_plt_savefig\n"
            "_orig_fig_savefig = _MplFigure.savefig\n"
            "def _safe_fig_savefig(self, fname, *args, **kwargs):\n"
            "    if str(fname) not in _ALLOWED_SAVE_PATHS:\n"
            "        raise PermissionError('沙箱仅允许保存图像至 OUT_PNG 或 OUT_SVG')\n"
            "    _check_fig_size(self, kwargs)\n"
            "    return _orig_fig_savefig(self, str(fname), *args, **kwargs)\n"
            "_MplFigure.savefig = _safe_fig_savefig\n"
        )
        runner_path.write_text(preamble + "\n" + script_body, encoding="utf-8")

        safe_env = {
            "PATH": os.environ.get("PATH", ""),
            "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
            "WINDIR": os.environ.get("WINDIR", ""),
            "MPLCONFIGDIR": str(mpl_cache_dir),
            "TEMP": str(tmp_dir),
            "TMP": str(tmp_dir),
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUTF8": "1",
        }
        try:
            proc = subprocess.run(
                [sys.executable, "-I", str(runner_path)],
                cwd=str(tmp_dir),
                env=safe_env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_sec,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return False, f"绘图脚本执行超时（>{timeout_sec}s），请简化图形元素后重试"

        ok = proc.returncode == 0 and isolated_png.exists() and isolated_png.stat().st_size > 0
        if ok:
            shutil.copy2(isolated_png, out_png)
            if out_svg is not None and isolated_svg is not None and isolated_svg.exists() and isolated_svg.stat().st_size > 0:
                shutil.copy2(isolated_svg, out_svg)
        raw_msg = (proc.stderr or proc.stdout or "").strip()
        return ok, sanitize_sandbox_error(raw_msg)
