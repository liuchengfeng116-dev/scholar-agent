"""矢量 PDF 版面感知解析：双栏阅读顺序恢复、表格提取、图片裁剪与公式识别。"""

from __future__ import annotations

import html as _html
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

from app.core.config import settings
from app.llm import client as llm

log = logging.getLogger(__name__)

_MATH_CHARS = set("∑∏∫√∈∉⊂⊃∪∩∀∃∂∇≈≠≤≥×·±∞αβγδεζηθλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩℝℤℕ")
_EQ_NUM_RE = re.compile(r"\(\d+(?:\.\d+)?\)\s*$")
_FIG_CAPTION_RE = re.compile(r"^(?:Figure|Fig\.?)\s*\d+\s*[:.]", re.I)
_TBL_CAPTION_RE = re.compile(r"^Table\s*\d+\s*[:.]", re.I)


@dataclass
class ParsedBlock:
    type: str  # text | table | figure | formula | caption | heading
    page: int
    bbox: list[float]
    content: str
    latex: str = ""
    html: str = ""
    image_path: str = ""
    font_size: float = 10.0
    is_bold: bool = False
    extra: dict = field(default_factory=dict)


def _rect_overlap(a: list[float], b: list[float], thresh: float = 0.45) -> bool:
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return False
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(1.0, (a[2] - a[0]) * (a[3] - a[1]))
    return (inter / area_a) >= thresh


def _is_garbled_text(s: str) -> bool:
    """检测缺失字体映射导致的 Unicode 乱码块（如插图内大量 \\ufffd / 私有区字符）。"""
    non_ws = [ch for ch in (s or "") if not ch.isspace()]
    if not non_ws:
        return True
    bad = sum(
        1
        for ch in non_ws
        if ch == "\ufffd" or ("\ue000" <= ch <= "\uf8ff") or (ord(ch) < 32 and ch not in "\t\n\r")
    )
    if bad / len(non_ws) >= 0.15:
        return True
    cleaned = "".join(ch for ch in non_ws if ch != "\ufffd" and not ("\ue000" <= ch <= "\uf8ff"))
    meaningful = sum(1 for ch in cleaned if ch.isalnum() or ch in _MATH_CHARS)
    return meaningful < 2 and len(cleaned) < 4


def _clean_text(s: str) -> str:
    # 合并连字符断词（如 "representa-\ntion" -> "representation"）并规范化空白，同时移除孤立乱码符
    s = s.replace("\ufffd", "")
    s = re.sub(r"-\s*\n\s*", "", s)
    s = re.sub(r"\s*\n\s*", " ", s)
    return re.sub(r"\s{2,}", " ", s).strip()


def _extract_tables(
    page: pymupdf.Page, page_no: int, *, fast_mode: bool = False
) -> tuple[list[ParsedBlock], list[list[float]]]:
    """抽取表格并转为 Markdown + HTML；fast_mode 下仅对含 Table 字样的页面执行耗时网格线解析。"""
    if fast_mode:
        page_txt = page.get_text("text")
        if "Table" not in page_txt and "表" not in page_txt:
            return [], []
        if len(page.get_drawings()) > 120:
            return [], []
    blocks: list[ParsedBlock] = []
    bboxes: list[list[float]] = []
    try:
        tf = page.find_tables()
    except Exception:  # noqa: BLE001
        return [], []

    for tbl in tf.tables:
        rows = tbl.extract() or []
        if len(rows) < 2:
            continue
        norm_rows = [[(_clean_text(c or "")) for c in row] for row in rows]
        if not any(any(cell for cell in r) for r in norm_rows):
            continue
        ncol = max(len(r) for r in norm_rows)
        norm_rows = [r + [""] * (ncol - len(r)) for r in norm_rows]

        # Markdown（转义单元格内的 | 防止公式条件概率 P(y|x) 错列）
        esc_md = lambda s: s.replace("|", "\\|").replace("\n", " ")  # noqa: E731
        header = "| " + " | ".join(esc_md(c) for c in norm_rows[0]) + " |"
        sep = "| " + " | ".join(["---"] * ncol) + " |"
        body = ["| " + " | ".join(esc_md(c) for c in r) + " |" for r in norm_rows[1:]]
        md = "\n".join([header, sep, *body])

        # HTML（严格转义避免 <CLS>/<SEP>/<0.01 被浏览器吞掉或造成 XSS）
        ths = "".join(f"<th>{_html.escape(c)}</th>" for c in norm_rows[0])
        trs = "".join(
            "<tr>" + "".join(f"<td>{_html.escape(c)}</td>" for c in r) + "</tr>" for r in norm_rows[1:]
        )
        html = f"<table><thead><tr>{ths}</tr></thead><tbody>{trs}</tbody></table>"

        bbox = [round(x, 1) for x in tbl.bbox]
        refined_tb = refine_table_bbox_on_page(page, raw_bbox=bbox)
        if refined_tb and len(refined_tb) == 4:
            bbox = refined_tb
        bboxes.append(bbox)
        blocks.append(ParsedBlock(type="table", page=page_no, bbox=bbox, content=md, html=html))
    return blocks, bboxes


_SEC_OBSTACLE_RE = re.compile(
    r"^(?:"
    r"(?:[1-9]|1\d|2[0-5])(?:\.\d{1,2}){0,2}\.?\s+[A-Z\u4e00-\u9fff][A-Za-z\u4e00-\u9fff\-]{2,}"
    r"|[A-H]\.\d+(?:\.\d+)?\.?\s+[A-Z][A-Za-z\-]{2,}"
    r"|[A-H]\s+[A-Z][a-z]{2,}(?:\s+[A-Za-z\-]{2,})*"
    r"|(?:Abstract|Introduction|Related Works?|Background|Conclusion|Conclusions|References|Bibliography|Appendix|Acknowledgments?|Acknowledgements?|Reproducibility Statement|Ethics Statement)\s*$"
    r")",
)
_DIAGRAM_TOKEN_RE = re.compile(r"\[(?:CLS|SEP|MASK|PAD|UNK)\]|->|→|\.\.\.|##\w+")


def is_figure_obstacle_block(btype: str, content: str, bbox: list[float], page_w: float) -> bool:
    """判断页面块是否为真正的正文/标题/表格边界（排除插图与表头内部如 'Method' / '100 Coin Flip' / '90 ImageNet' / 'C T1 T[SEP]' 等标签）。"""
    if not bbox or len(bbox) != 4 or bbox[3] < 64.0:
        return False
    if btype in ("table", "caption"):
        return True
    if btype != "text":
        return False
    txt = (content or "").strip()
    if not txt or _is_garbled_text(txt):
        return False
    bw = bbox[2] - bbox[0]
    bh = bbox[3] - bbox[1]
    # 真正的小节标题必为 1~2 行（高度 <=22pt）、位于栏左边距（而非漂浮在图表中间的图例），不含图内 token
    near_col_margin = bbox[0] <= page_w * 0.24 or (page_w * 0.48 <= bbox[0] <= page_w * 0.58)
    if (
        bh <= 22.0
        and len(txt) <= 85
        and near_col_margin
        and not _DIAGRAM_TOKEN_RE.search(txt)
        and _SEC_OBSTACLE_RE.match(txt)
    ):
        return True
    # 图内单行标签/Token 序列（如 BERT Fig.2 的 'E[CLS] Ehe ... Token Embeddings'，高 <=18pt）绝不当作正文障碍
    if bh <= 18.0 and (len(txt) < 120 or _DIAGRAM_TOKEN_RE.search(txt)):
        return False
    if _DIAGRAM_TOKEN_RE.search(txt) and len(txt) < 150:
        return False
    return (bh >= 20.0 and len(txt) >= 85 and bw >= page_w * 0.34) or len(txt) >= 145


def refine_table_bbox_on_page(
    page: pymupdf.Page,
    *,
    raw_bbox: list[float],
    obstacle_bboxes: list[list[float]] | None = None,
) -> list[float]:
    """用 PDF 真实矢量横线（\\toprule / \\bottomrule）与表头行坐标补全 find_tables() 漏切的表头/底线区域。
    彻底解决学术三线表（booktabs）把表头行（如 'Type Definition ReAct CoT' / 'Method MNLI...'）漏切为独立正文块的顽疾。
    """
    if not raw_bbox or len(raw_bbox) != 4:
        return raw_bbox or []
    pw, ph = float(page.rect.width), float(page.rect.height)
    x0, y0, x1, y1 = [float(v) for v in raw_bbox]
    tw = max(1.0, x1 - x0)
    obs = obstacle_bboxes or []

    # 1. 查找覆盖本表宽度（>=45%）且紧邻上方（<=42pt）的 \\toprule 及下方（<=20pt）的 \\bottomrule
    new_x0, new_y0, new_x1, new_y1 = x0, y0, x1, y1
    top_rule_y: float | None = None
    bot_rule_y: float | None = None
    try:
        for d in page.get_drawings():
            r = d.get("rect")
            if not r:
                continue
            if r.height > 4.5 or r.width < max(40.0, tw * 0.45):
                continue
            if r.y0 < 54.0:
                continue  # 跳过顶部页眉横线
            ix = min(float(r.x1), x1 + 14.0) - max(float(r.x0), x0 - 14.0)
            if ix < min(tw, float(r.width)) * 0.45:
                continue
            if y0 - 42.0 <= r.y0 < y0 - 2.0:
                # 确认该横线与原表之间没有夹着长正文段落或标题障碍
                blocked = any(
                    len(ob) == 4
                    and ob[1] >= r.y0 - 2.0
                    and ob[3] <= y0 + 2.0
                    and (min(ob[2], x1) - max(ob[0], x0)) >= tw * 0.35
                    for ob in obs
                )
                if not blocked:
                    if top_rule_y is None or float(r.y0) < top_rule_y:
                        top_rule_y = float(r.y0)
                    new_x0 = min(new_x0, float(r.x0))
                    new_x1 = max(new_x1, float(r.x1))
            elif y1 + 1.0 < r.y1 <= y1 + 20.0:
                blocked = any(
                    len(ob) == 4
                    and ob[1] >= y1 - 2.0
                    and ob[3] <= r.y1 + 2.0
                    and (min(ob[2], x1) - max(ob[0], x0)) >= tw * 0.35
                    for ob in obs
                )
                if not blocked:
                    if bot_rule_y is None or float(r.y1) > bot_rule_y:
                        bot_rule_y = float(r.y1)
                    new_x0 = min(new_x0, float(r.x0))
                    new_x1 = max(new_x1, float(r.x1))
    except Exception:  # noqa: BLE001
        pass

    if top_rule_y is not None:
        new_y0 = min(new_y0, top_rule_y)
    if bot_rule_y is not None:
        new_y1 = max(new_y1, bot_rule_y)

    # 2. 兜底扫描紧贴表顶上方 22pt 内的短表头行（如无 \\toprule 或双层表头场景），绝不吞并表注/章节标题/长正文
    try:
        for tb in page.get_text("blocks"):
            if len(tb) < 5:
                continue
            tx0, ty0, tx1, ty1 = float(tb[0]), float(tb[1]), float(tb[2]), float(tb[3])
            ttxt = _clean_text(str(tb[4] or ""))
            if not ttxt or len(ttxt) > 135 or (ty1 - ty0) > 22.0:
                continue
            if ty0 < 56.0:
                continue
            if _TBL_CAPTION_RE.match(ttxt) or _FIG_CAPTION_RE.match(ttxt):
                continue
            if ttxt.endswith(".") and len(re.findall(r"[A-Za-z]{3,}", ttxt)) >= 7:
                continue
            if any(_rect_overlap([tx0, ty0, tx1, ty1], ob, 0.45) for ob in obs):
                continue
            ix = min(tx1, new_x1 + 12.0) - max(tx0, new_x0 - 12.0)
            if ix >= max(24.0, (tx1 - tx0) * 0.45):
                if new_y0 - 20.0 <= ty1 <= new_y0 + 4.0 and ty0 >= (top_rule_y - 4.0 if top_rule_y else new_y0 - 28.0):
                    new_y0 = min(new_y0, ty0)
                    new_x0 = min(new_x0, tx0)
                    new_x1 = max(new_x1, tx1)
    except Exception:  # noqa: BLE001
        pass

    # 加 3pt 视觉留白确保三线表顶/底线清晰不贴边
    ux0 = max(12.0, new_x0 - 3.0)
    uy0 = max(52.0, new_y0 - 3.0)
    ux1 = min(pw - 12.0, new_x1 + 3.0)
    uy1 = min(ph - 12.0, new_y1 + 3.0)
    return [round(ux0, 1), round(uy0, 1), round(ux1, 1), round(uy1, 1)]


def _collect_visual_union_in_zone(
    page: pymupdf.Page,
    band_x0: float,
    top_y: float,
    band_x1: float,
    bot_y: float,
    obstacle_bboxes: list[list[float]],
) -> tuple[list[float] | None, int]:
    """在指定矩形搜索区 [band_x0, top_y, band_x1, bot_y] 内收集矢量绘图、内嵌位图与非障碍图内文字的精确并集。"""
    pw, ph = float(page.rect.width), float(page.rect.height)
    if bot_y - top_y < 36.0 or band_x1 - band_x0 < 36.0:
        return None, 0

    visual_rects: list[tuple[float, float, float, float]] = []
    non_text_hits = 0

    try:
        for d in page.get_drawings():
            r = d.get("rect")
            if not r:
                continue
            rw, rh = r.width, r.height
            if rw > pw * 0.85 and rh > ph * 0.85:
                continue  # 跳过整页背景框
            if rh < 2.5 and r.y0 < 78.0:
                continue  # 跳过顶部页眉横线
            if r.y0 < top_y - 4.0 or r.y1 > bot_y + 4.0:
                continue
            rcx = (r.x0 + r.x1) * 0.5
            if rcx < band_x0 or rcx > band_x1:
                continue
            visual_rects.append((max(band_x0, float(r.x0)), float(r.y0), min(band_x1, float(r.x1)), float(r.y1)))
            non_text_hits += 1
    except Exception:  # noqa: BLE001
        pass

    try:
        for info in page.get_image_info(xrefs=True):
            bb = info.get("bbox")
            if not bb or len(bb) != 4:
                continue
            iw, ih = bb[2] - bb[0], bb[3] - bb[1]
            if iw < 16.0 and ih < 16.0:
                continue
            if bb[1] < top_y - 6.0 or bb[3] > bot_y + 6.0:
                continue
            bcx = (bb[0] + bb[2]) * 0.5
            if bcx < band_x0 or bcx > band_x1:
                continue
            visual_rects.append((max(band_x0, float(bb[0])), float(bb[1]), min(band_x1, float(bb[2])), float(bb[3])))
            non_text_hits += 2
    except Exception:  # noqa: BLE001
        pass

    try:
        for tb in page.get_text("blocks"):
            if len(tb) < 5:
                continue
            tx0, ty0, tx1, ty1 = float(tb[0]), float(tb[1]), float(tb[2]), float(tb[3])
            if ty0 < top_y - 2.0 or ty1 > bot_y + 2.0:
                continue
            tcx = (tx0 + tx1) * 0.5
            if tcx < band_x0 or tcx > band_x1:
                continue
            if any(_rect_overlap([tx0, ty0, tx1, ty1], ob, 0.45) for ob in obstacle_bboxes):
                continue
            visual_rects.append((max(band_x0, tx0), ty0, min(band_x1, tx1), ty1))
    except Exception:  # noqa: BLE001
        pass

    if not visual_rects:
        return None, 0

    ux0 = max(12.0, band_x0 - 4.0, min(r[0] for r in visual_rects) - 6.0)
    uy0 = max(top_y - 2.0, min(r[1] for r in visual_rects) - 6.0)
    ux1 = min(pw - 12.0, band_x1 + 4.0, max(r[2] for r in visual_rects) + 6.0)
    uy1 = min(bot_y, max(r[3] for r in visual_rects) + 6.0)
    if (uy1 - uy0) < 34.0 or (ux1 - ux0) < 36.0:
        return None, 0
    return [round(ux0, 1), round(uy0, 1), round(ux1, 1), round(uy1, 1)], non_text_hits


def _has_hrule_near(page: pymupdf.Page, y_min: float, y_max: float, band_x0: float, band_x1: float) -> bool:
    """检查指定水平带与纵向区间内是否存在三线表横线（\\toprule / \\bottomrule / 表格边框线）。"""
    try:
        for d in page.get_drawings():
            r = d.get("rect")
            if not r:
                continue
            if r.width >= 45.0 and r.height <= 4.0 and y_min <= r.y0 <= y_max:
                rcx = (r.x0 + r.x1) * 0.5
                if band_x0 - 15.0 <= rcx <= band_x1 + 15.0:
                    return True
    except Exception:  # noqa: BLE001
        pass
    return False


def refine_figure_bbox_on_page(
    page: pymupdf.Page,
    *,
    cap_bbox: list[float] | None,
    fallback_bbox: list[float] | None,
    obstacle_bboxes: list[list[float]],
    direction: str = "above",
    is_table: bool = False,
) -> list[float] | None:
    """基于 PDF 真实矢量路径（drawings）+ 内嵌位图 + 图内文字框的精确并集计算图表/原表边界。
    支持：
    - direction='above'（图注/表注在下方，如 ICLR/CVPR/BERT/ReAct）
    - direction='below'（表注在上方，如 NeurIPS/ICML/ACL/CoT/Pre-LN Table 1）
    - direction='auto'（自动检测三线表横线 \\toprule vs \\bottomrule 与页顶约束，精准判别表在注上还是注下）
    - 居中短图注自动识别为通栏图表（修复 BERT Fig.4、Pre-LN Table 1）
    - 右侧边栏竖排图注自动识别左侧图表（修复 Bahdanau NMT Fig.2）
    """
    pw, ph = float(page.rect.width), float(page.rect.height)
    ref_box = cap_bbox if (cap_bbox and len(cap_bbox) == 4) else fallback_bbox
    if not ref_box or len(ref_box) != 4:
        return fallback_bbox

    # 1. 确定水平搜索带
    is_side_right_cap = False
    is_side_left_cap = False
    if cap_bbox and len(cap_bbox) == 4:
        cap_w = cap_bbox[2] - cap_bbox[0]
        cap_h = cap_bbox[3] - cap_bbox[1]
        cap_cx = (cap_bbox[0] + cap_bbox[2]) * 0.5
        # 右侧窄高图注（如 Bahdanau NMT p.5 Fig.2：图在左，注在右）
        if cap_bbox[0] >= pw * 0.56 and cap_w < pw * 0.35 and cap_h >= 42.0 and cap_bbox[1] < 160.0:
            is_side_right_cap = True
            band_x0 = 28.0
            band_x1 = max(60.0, cap_bbox[0] - 6.0)
        # 左侧窄高边注（如 UDL p.16 Fig.1.1：注在左，图在右，且上方无图空间）
        elif cap_bbox[2] <= pw * 0.56 and cap_w < pw * 0.36 and cap_h >= 42.0 and cap_bbox[1] < 175.0:
            is_side_left_cap = True
            band_x0 = min(pw - 60.0, cap_bbox[2] + 6.0)
            band_x1 = pw - 28.0
        # 居中图注/表注或通栏宽图注：搜全页正文宽（修复 BERT Fig.4 / Pre-LN Table 1）
        elif cap_w >= pw * 0.52 or abs(cap_cx - pw * 0.5) <= pw * 0.10:
            band_x0, band_x1 = 28.0, pw - 28.0
        else:
            # 并排/双栏窄图注：严守所在栏避免碰邻栏（修复 ReAct p.5 Table 1 & Fig.2）
            band_x0 = max(18.0, cap_bbox[0] - 8.0)
            band_x1 = min(pw - 18.0, cap_bbox[2] + 10.0)
    else:
        band_x0 = max(20.0, float(ref_box[0]) - 12.0)
        band_x1 = min(pw - 20.0, float(ref_box[2]) + 12.0)

    def _same_col(ob: list[float]) -> bool:
        inter_x = min(float(ob[2]), band_x1) - max(float(ob[0]), band_x0)
        ob_w = max(1.0, float(ob[2]) - float(ob[0]))
        band_w = max(1.0, band_x1 - band_x0)
        return inter_x >= min(36.0, ob_w * 0.35, band_w * 0.35)

    # 特判：图注位于右侧或左侧边栏 -> 检索另一侧平行区域
    if (is_side_right_cap or is_side_left_cap) and cap_bbox:
        top_y = max(56.0, float(cap_bbox[1]) - 40.0) if is_side_left_cap else 56.0
        bot_y = min(ph - 44.0, float(cap_bbox[3]) + 65.0)
        for ob in obstacle_bboxes:
            if len(ob) != 4:
                continue
            if ob[1] >= cap_bbox[3] + 10.0 and _same_col(ob):
                bot_y = min(bot_y, float(ob[1]) - 4.0)
        side_bb, side_hits = _collect_visual_union_in_zone(page, band_x0, top_y, band_x1, bot_y, obstacle_bboxes)
        if side_bb and side_hits >= 1:
            return side_bb

    def _search_above() -> tuple[list[float] | None, int]:
        floor_y = float(cap_bbox[1]) - 2.0 if (cap_bbox and len(cap_bbox) == 4) else float(ref_box[3])
        if floor_y < 90.0:
            return None, 0
        ceil_y = 56.0
        for ob in obstacle_bboxes:
            if len(ob) != 4 or ob[3] < 60.0:
                continue
            if ob[3] <= floor_y - 22.0 and _same_col(ob):
                if ob[3] + 4.0 > ceil_y:
                    ceil_y = float(ob[3]) + 4.0
        return _collect_visual_union_in_zone(page, band_x0, ceil_y, band_x1, floor_y, obstacle_bboxes)

    def _search_below() -> tuple[list[float] | None, int]:
        if not cap_bbox or len(cap_bbox) != 4:
            return None, 0
        top_y = float(cap_bbox[3]) + 2.0
        if top_y > ph - 75.0:
            return None, 0
        floor_y = ph - 44.0
        for ob in obstacle_bboxes:
            if len(ob) != 4:
                continue
            if ob[1] >= top_y + 24.0 and _same_col(ob):
                if ob[1] - 4.0 < floor_y:
                    floor_y = float(ob[1]) - 4.0
        # 若为表格向下搜索，遇到闭合横线（\\bottomrule）且下方紧跟较宽留白或非表内容（如图2曲线图）时及时收口
        if is_table:
            hrules: list[float] = []
            try:
                for d in page.get_drawings():
                    r = d.get("rect")
                    if not r:
                        continue
                    if r.width >= 60.0 and r.height <= 4.0 and top_y + 2.0 <= r.y0 <= floor_y:
                        rcx = (r.x0 + r.x1) * 0.5
                        if band_x0 - 15.0 <= rcx <= band_x1 + 15.0:
                            hrules.append(float(r.y1))
            except Exception:  # noqa: BLE001
                pass
            if len(hrules) >= 2:
                hrules.sort()
                # 合并距离 <6pt 的双线（如 \\hline\\hline）
                dedup_h: list[float] = []
                for hy in hrules:
                    if not dedup_h or hy - dedup_h[-1] > 6.0:
                        dedup_h.append(hy)
                # 从上往下找第一条表格底线：其距顶部规则 >=32pt，且下方 4..18pt 内无紧贴文字行
                txt_ys: list[tuple[float, float]] = []
                try:
                    for tb in page.get_text("blocks"):
                        if len(tb) >= 5 and tb[0] < band_x1 and tb[2] > band_x0 and top_y <= tb[1] <= floor_y:
                            txt_ys.append((float(tb[1]), float(tb[3])))
                except Exception:  # noqa: BLE001
                    pass
                for hy in dedup_h:
                    if hy - dedup_h[0] < 32.0:
                        continue
                    has_close_text_below = any(hy + 1.0 <= ty0 <= hy + 15.0 for ty0, _ in txt_ys)
                    if not has_close_text_below:
                        floor_y = min(floor_y, hy + 5.0)
                        break
        return _collect_visual_union_in_zone(page, band_x0, top_y, band_x1, floor_y, obstacle_bboxes)

    if direction == "below":
        bb, hits = _search_below()
        return bb if (bb and hits >= 1) else fallback_bbox

    if direction == "auto" and cap_bbox and len(cap_bbox) == 4:
        rule_below = _has_hrule_near(page, cap_bbox[3] - 2.0, cap_bbox[3] + 38.0, band_x0, band_x1)
        rule_above = _has_hrule_near(page, cap_bbox[1] - 38.0, cap_bbox[1] + 2.0, band_x0, band_x1)
        # 页顶表注（y0 < 140）必在表上方
        if cap_bbox[1] < 140.0 or (rule_below and not rule_above):
            bb_b, hits_b = _search_below()
            if bb_b and hits_b >= 1:
                return bb_b
        if rule_above and not rule_below:
            bb_a, hits_a = _search_above()
            if bb_a and hits_a >= 1:
                return bb_a
        bb_a, hits_a = _search_above()
        bb_b, hits_b = _search_below()
        if bb_b and hits_b >= 1 and (not bb_a or hits_b > hits_a):
            return bb_b
        if bb_a and hits_a >= 1:
            return bb_a
        return fallback_bbox

    # 默认 direction == "above"
    bb, _ = _search_above()
    return bb if bb else fallback_bbox


def _extract_figures(
    page: pymupdf.Page,
    page_no: int,
    assets_dir: Path | None,
    caption_blocks: list[tuple[list[float], str]],
    obstacle_bboxes: list[list[float]] | None = None,
) -> list[ParsedBlock]:
    """抽取内嵌位图或带图注的矢量图区域，保存高清裁剪图供结构化与精读预览。"""
    if not assets_dir:
        return []
    figs: list[ParsedBlock] = []
    seen_rects: list[list[float]] = []
    obstacles = obstacle_bboxes or []

    try:
        img_infos = page.get_image_info(xrefs=True)
    except Exception:  # noqa: BLE001
        img_infos = []

    idx = 0
    for info in img_infos:
        bbox = [round(float(x), 1) for x in info.get("bbox", [0, 0, 0, 0])]
        w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
        if w < 45 or h < 45:  # 跳过小图标/装饰线
            continue
        if any(_rect_overlap(bbox, sr, 0.7) for sr in seen_rects):
            continue
        seen_rects.append(bbox)
        idx += 1
        fname = f"fig_p{page_no}_{idx}.png"
        try:
            clip = pymupdf.Rect(bbox) & page.rect
            pix = page.get_pixmap(dpi=200, clip=clip, alpha=False)
            pix.save(str(assets_dir / fname))
            # 查找紧邻下方的 Figure 图注
            cap = ""
            for cb, ctxt in caption_blocks:
                if _FIG_CAPTION_RE.match(ctxt) and cb[1] >= bbox[1] - 10 and cb[1] <= bbox[3] + 90:
                    cap = ctxt
                    break
            figs.append(
                ParsedBlock(
                    type="figure",
                    page=page_no,
                    bbox=bbox,
                    content=cap or f"Figure (Page {page_no})",
                    image_path=fname,
                )
            )
        except Exception:  # noqa: BLE001
            continue

    # 补充：只有矢量图注但无位图（如 Transformer / ReAct 中的架构与轨迹图多为 PDF 矢量绘制）
    for cb, ctxt in caption_blocks:
        if not _FIG_CAPTION_RE.match(ctxt):
            continue
        if any(f.content == ctxt for f in figs):
            continue
        fig_bbox = refine_figure_bbox_on_page(
            page,
            cap_bbox=cb,
            fallback_bbox=[
                round(min(cb[0], 72.0), 1),
                round(max(66.0, cb[1] - 260.0), 1),
                round(max(cb[2], page.rect.width - 72.0), 1),
                round(cb[1] - 4.0, 1),
            ],
            obstacle_bboxes=obstacles,
        )
        if not fig_bbox or fig_bbox[3] - fig_bbox[1] < 40:
            continue
        idx += 1
        fname = f"fig_p{page_no}_{idx}.png"
        try:
            clip = pymupdf.Rect(fig_bbox) & page.rect
            pix = page.get_pixmap(dpi=200, clip=clip, alpha=False)
            pix.save(str(assets_dir / fname))
            figs.append(
                ParsedBlock(
                    type="figure",
                    page=page_no,
                    bbox=fig_bbox,
                    content=ctxt,
                    image_path=fname,
                )
            )
        except Exception:  # noqa: BLE001
            continue

    return figs


def _is_formula_block(text: str, spans: list[dict], bbox: list[float], page_w: float) -> bool:
    """启发式识别独立展示公式块（排除含行内数学符号的完整英文正文段落）。"""
    t = text.strip()
    if len(t) < 4 or len(t) > 360:
        return False
    # 含 10 个及以上正常英文单词的是带行内公式的正文段落，绝不能误判为纯公式块
    prose_words = [w for w in re.findall(r"[A-Za-z]{3,}", t) if w.lower() not in {"sin", "cos", "tan", "exp", "log", "max", "min", "arg", "dim", "mod", "inf", "sup", "lim", "det", "var", "cov", "relu", "softmax", "concat", "head", "attn", "attention", "layernorm", "multihead"}]
    if len(prose_words) >= 10:
        return False
    # 以序号结尾且含等号/数学符号，如 "Attention(Q,K,V) = ... (1)"
    if _EQ_NUM_RE.search(t) and ("=" in t or any(c in _MATH_CHARS for c in t)):
        return True
    # 数学符号密度高且较居中/短行
    math_hits = sum(1 for c in t if c in _MATH_CHARS or c in "=∑√∈")
    math_fonts = any("CM" in (sp.get("font") or "") or "Math" in (sp.get("font") or "") for sp in spans)
    cx = (bbox[0] + bbox[2]) / 2
    centered = abs(cx - page_w / 2) < page_w * 0.18
    return (math_hits >= 3 or (math_fonts and "=" in t)) and (centered or len(t) < 120)


def _sort_reading_order(blocks: list[dict], page_w: float) -> list[dict]:
    """恢复单栏/双栏学术论文阅读顺序。"""
    if len(blocks) <= 1:
        return blocks
    mid = page_w * 0.5
    # 判断是否双栏：左右两栏各自都有窄文本块
    left_only = [b for b in blocks if b["bbox"][2] < mid + 18]
    right_only = [b for b in blocks if b["bbox"][0] > mid - 18]
    is_two_col = len(left_only) >= 2 and len(right_only) >= 2
    if not is_two_col:
        return sorted(blocks, key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))

    # 混合版面（如第1页：通栏标题+作者 -> 左栏 -> 右栏）按“通栏带”分段排序
    def _is_wide(b: dict) -> bool:
        return b["bbox"][0] < mid - 30 and b["bbox"][2] > mid + 30

    bands: list[list[dict]] = []
    cur_band: list[dict] = []
    for b in sorted(blocks, key=lambda x: x["bbox"][1]):
        if _is_wide(b):
            if cur_band:
                bands.append(cur_band)
                cur_band = []
            bands.append([b])
        else:
            cur_band.append(b)
    if cur_band:
        bands.append(cur_band)

    ordered: list[dict] = []
    for band in bands:
        if len(band) == 1:
            ordered.extend(band)
        else:
            left = sorted([b for b in band if (b["bbox"][0] + b["bbox"][2]) / 2 <= mid], key=lambda x: x["bbox"][1])
            right = sorted([b for b in band if (b["bbox"][0] + b["bbox"][2]) / 2 > mid], key=lambda x: x["bbox"][1])
            ordered.extend(left)
            ordered.extend(right)
    return ordered


def parse_vector_page(
    page: pymupdf.Page,
    page_no: int,
    *,
    assets_dir: Path | None = None,
    fast_mode: bool = False,
) -> list[ParsedBlock]:
    """解析单个矢量 PDF 页面，返回按阅读顺序排列的结构化块。"""
    pw, ph = page.rect.width, page.rect.height
    table_blocks, table_bboxes = _extract_tables(page, page_no, fast_mode=fast_mode)

    raw_dict = page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE)
    text_items: list[dict] = []
    caption_candidates: list[tuple[list[float], str]] = []

    for blk in raw_dict.get("blocks", []):
        if blk.get("type") != 0:
            continue
        bbox = [round(float(x), 1) for x in blk["bbox"]]
        # 过滤左侧竖排 arXiv 印记、页眉与页脚页码
        if bbox[2] < 40 and (bbox[3] - bbox[1]) > 80:
            continue
        if bbox[3] < 42 or bbox[1] > ph - 40:
            # 仅过滤纯页码或极短页眉
            lines_txt = "".join(sp["text"] for ln in blk.get("lines", []) for sp in ln.get("spans", [])).strip()
            if len(lines_txt) < 60:
                continue

        if any(_rect_overlap(bbox, tb, 0.5) for tb in table_bboxes):
            continue

        spans: list[dict] = []
        line_items: list[tuple[str, float]] = []
        for ln in blk.get("lines", []):
            lt = "".join(sp.get("text", "") for sp in ln.get("spans", []))
            if lt.strip():
                lx0 = float((ln.get("bbox") or bbox)[0])
                line_items.append((lt, lx0))
            spans.extend(ln.get("spans", []))

        if not line_items:
            continue

        # 若单个文本块内包含独立小节标题或逐条 [n]/[ABC+16] 参考文献，按行切分成独立逻辑块
        split_groups: list[tuple[list[str], float]] = []
        cur_grp: list[str] = []
        cur_x0 = line_items[0][1]
        for lt, lx0 in line_items:
            s_lt = lt.strip()
            is_boundary = bool(
                re.match(
                    r"^(?:\[\d+\]\s+|\[[A-Z][A-Za-z0-9\+\-\s]{1,12}\d{2}[a-z]?\]\s+|"
                    r"R\s*eferences\b|Bibliography\b|Appendix\b|Acknowledgements?\b|"
                    r"\d+(?:\.\d+){0,2}\.?\s+[A-Z])",
                    s_lt,
                    re.I,
                )
            )
            if is_boundary and cur_grp:
                split_groups.append((cur_grp, cur_x0))
                cur_grp = [lt]
                cur_x0 = lx0
            else:
                if not cur_grp:
                    cur_x0 = lx0
                cur_grp.append(lt)
        if cur_grp:
            split_groups.append((cur_grp, cur_x0))

        sizes = [sp.get("size", 10.0) for sp in spans if sp.get("text", "").strip()]
        avg_size = round(sum(sizes) / max(1, len(sizes)), 1)
        bold = any((sp.get("flags", 0) & 16) or "Bold" in (sp.get("font") or "") for sp in spans)

        n_grp = max(1, len(split_groups))
        bh = max(1.0, bbox[3] - bbox[1])
        for gi, (grp, grp_x0) in enumerate(split_groups):
            raw_txt = "\n".join(grp).strip()
            if not raw_txt or _is_garbled_text(raw_txt):
                continue
            clean = _clean_text(raw_txt)
            if not clean:
                continue
            sub_bbox = (
                bbox
                if n_grp == 1
                else [
                    round(grp_x0, 1),
                    round(bbox[1] + (gi / n_grp) * bh, 1),
                    bbox[2],
                    round(bbox[1] + ((gi + 1) / n_grp) * bh, 1),
                ]
            )
            if _FIG_CAPTION_RE.match(clean) or _TBL_CAPTION_RE.match(clean):
                caption_candidates.append((sub_bbox, clean))
                btype = "caption"
            elif _is_formula_block(raw_txt, spans, sub_bbox, pw):
                btype = "formula"
            else:
                btype = "text"

            text_items.append(
                {
                    "type": btype,
                    "bbox": sub_bbox,
                    "raw": raw_txt,
                    "clean": clean,
                    "font_size": avg_size,
                    "bold": bold,
                    "x0": round(grp_x0, 1),
                }
            )

    obstacle_bboxes = [
        it["bbox"]
        for it in text_items
        if is_figure_obstacle_block(it["type"], it["clean"], it["bbox"], pw)
    ] + table_bboxes
    fig_blocks = (
        _extract_figures(page, page_no, assets_dir, caption_candidates, obstacle_bboxes=obstacle_bboxes)
        if not fast_mode
        else []
    )
    # 将表格与图表随正文块一同送入双栏阅读顺序排序，绝不在末尾用 y 坐标二次重排破坏双栏阅读流
    all_items: list[dict] = []
    for item in text_items:
        btype = item["type"]
        content = item["raw"] if btype == "formula" else item["clean"]
        all_items.append(
            {
                "bbox": item["bbox"],
                "block": ParsedBlock(
                    type=btype,
                    page=page_no,
                    bbox=item["bbox"],
                    content=content,
                    latex=content if btype == "formula" else "",
                    font_size=item["font_size"],
                    is_bold=item["bold"],
                    extra={"x0": item["x0"], "page_w": round(pw, 1)},
                ),
            }
        )
    for tb in table_blocks:
        all_items.append({"bbox": tb.bbox, "block": tb})
    for fb in fig_blocks:
        all_items.append({"bbox": fb.bbox, "block": fb})

    ordered = _sort_reading_order(all_items, pw)
    return [it["block"] for it in ordered]


def enrich_formulas_with_vlm(
    doc_or_path: pymupdf.Document | Path,
    blocks: list[ParsedBlock],
    *,
    max_formulas: int = 12,
) -> None:
    """对论文中的关键独立公式块裁剪图像并调用 VLM 还原标准 LaTeX（先加锁截图再释放锁走网络请求）。"""
    from app.parsing.detector import MUPDF_LOCK

    targets = [b for b in blocks if b.type == "formula"][:max_formulas]
    if not targets:
        return

    clips: list[tuple[ParsedBlock, bytes]] = []
    with MUPDF_LOCK:
        own_doc = not isinstance(doc_or_path, pymupdf.Document)
        doc = pymupdf.open(doc_or_path) if own_doc else doc_or_path
        try:
            for blk in targets:
                page = doc[blk.page - 1]
                pad = 6.0
                clip = pymupdf.Rect(
                    max(0.0, blk.bbox[0] - pad),
                    max(0.0, blk.bbox[1] - pad),
                    min(page.rect.width, blk.bbox[2] + pad),
                    min(page.rect.height, blk.bbox[3] + pad),
                )
                if clip.width < 20 or clip.height < 10:
                    continue
                try:
                    pix = page.get_pixmap(dpi=180, clip=clip, alpha=False)
                    clips.append((blk, pix.tobytes("png")))
                except Exception:  # noqa: BLE001
                    continue
        finally:
            if own_doc:
                doc.close()

    def _ocr_formula(item: tuple[ParsedBlock, bytes]) -> None:
        blk, png_bytes = item
        try:
            latex = llm.vision(
                png_bytes,
                "请将图片中的数学公式精准转为标准 LaTeX 代码，只输出公式本身（用 $$...$$ 包裹），不要额外解释。",
                model=settings.ocr_model,
                max_tokens=512,
            )
            if latex and ("=" in latex or "\\" in latex):
                blk.latex = latex.strip()
        except Exception:  # noqa: BLE001
            log.debug("公式 VLM 增强跳过 p.%d", blk.page)

    if len(clips) > 1:
        with ThreadPoolExecutor(max_workers=min(4, len(clips))) as pool:
            list(pool.map(_ocr_formula, clips))
    elif clips:
        _ocr_formula(clips[0])
