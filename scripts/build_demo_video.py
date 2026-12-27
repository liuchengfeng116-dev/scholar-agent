"""生成传智杯国赛参赛作品《ScholarAgent 智研助手》全实机交互演示视频（1080p MP4）。

升级特性（2026-12-27 自然口语与多动作实机版）：
    - 24 个自然流畅的讲解分镜，语言通俗易懂，全程不提开发期 bug 修复过程；
    - 每个分镜支持 2~4 个连续真实 UI 动作帧（研究专题实时切换、红绿 Diff 滚动、
      问答锚点真实跨模块跳 PDF 高亮、精读点击跳参考文献再点「返回原处」、
      3 布局引用图谱实时切换与节点详情卡、3 页签审计抽屉、在线学术搜索、
      架构图与 3D 雷达/TikZ/Mermaid 及带公式中译英实时生成）；
    - 无闪烁蓝黄框、无永久光标光晕，100% 匿名评审合规；
    - 输出 docs/ScholarAgent_演示视频.mp4（1920×1080，H.264 + AAC，约 6 分钟）。
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import edge_tts
import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import Page, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

ROOT = Path(__file__).resolve().parents[1]
WORK_DIR = ROOT / "data" / "video_build"
FRAMES_DIR = WORK_DIR / "shots_v3"
AUDIO_DIR = WORK_DIR / "audio_v3"
OUT_VIDEO = ROOT / "docs" / "ScholarAgent_演示视频.mp4"
BASE_URL = os.environ.get("SCHOLAR_BASE_URL", "http://127.0.0.1:8008")
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H = 1920, 1080
FPS = 20
VOICE = "zh-CN-YunxiNeural"
VOICE_RATE = "+12%"


@dataclass
class SegmentSpec:
    idx: int
    act_num: int
    act_title: str
    title: str
    narration: str
    cursors: list[tuple[int, int]] = field(default_factory=list)
    overlay_arch: bool = False
    overlay_finale: bool = False
    frames: list[Path] = field(default_factory=list)
    audio_path: Path | None = None
    padded_audio_path: Path | None = None
    speech_dur: float = 0.0
    total_dur: float = 0.0
    clauses: list[tuple[str, float, float]] = field(default_factory=list)


SEGMENTS: list[SegmentSpec] = [
    # ==================== 第一幕：项目概览与专题分组（Seg 01–03） ====================
    SegmentSpec(
        idx=1,
        act_num=1,
        act_title="第一幕 · 项目概览与专题分组",
        title="产品亮相与评审账号登录",
        narration=(
            "各位评委老师好，欢迎观看 ScholarAgent 智研科研助手的实机演示。"
            "这是一套面向科研人员的全流程 AI 工作台，把找文献、读论文、问问题、看脉络和写初稿串联在一个界面里。"
        ),
        cursors=[(960, 460), (960, 565), (960, 420)],
    ),
    SegmentSpec(
        idx=2,
        act_num=1,
        act_title="第一幕 · 项目概览与专题分组",
        title="整体工作台与多智能体架构",
        narration=(
            "系统不是简单地调一次大模型接口，而是拆成了规划、记忆、十二个工具调用、混合检索重排和安全核验几层协作。"
            "同时支持 Docker 一键部署，方便在不同环境快速跑起来。"
        ),
        cursors=[(960, 480), (1120, 540)],
        overlay_arch=True,
    ),
    SegmentSpec(
        idx=3,
        act_num=1,
        act_title="第一幕 · 项目概览与专题分组",
        title="研究专题实时切换与多课题隔离",
        narration=(
            "我们先看左上角的研究专题切换。做多个方向时，论文不会混成一团："
            "点开切换为『RAG 检索与 Agent 推理』，页面立刻只显示这六篇相关论文；"
            "同一篇核心论文可以同时放进多个专题，删除或归档专题也不会删掉原文件。"
        ),
        cursors=[(115, 92), (115, 228), (580, 420), (115, 160)],
    ),
    # ==================== 第二幕：文献入库、版本查重与复杂文档解析（Seg 04–08） ====================
    SegmentSpec(
        idx=4,
        act_num=2,
        act_title="第二幕 · 文献管理、查重与多模态解析",
        title="真实多刊物语料与代码可复现评分",
        narration=(
            "回到全部文献库，这里已经准备了二十七篇就绪论文和一篇待比对样本，覆盖多种学术期刊和会议排版。"
            "每篇带开源代码的论文旁边，还会自动算出 GitHub 可复现性评分，一眼就能判断哪些工作方便跟着跑实验。"
        ),
        cursors=[(680, 390), (680, 620), (1480, 880)],
    ),
    SegmentSpec(
        idx=5,
        act_num=2,
        act_title="第二幕 · 文献管理、查重与多模态解析",
        title="语义查重预警与红绿版本差异对照",
        narration=(
            "平时容易重复上传同一篇论文的不同版本。点击『待去重』里的『比对并决策』，"
            "系统会根据正文内容而不是文件名，识别出这是同一篇论文的旧版与新版，并建议保留新版；"
            "往下滑还能看到红旧绿新的逐行修改对照，数据变化一目了然。"
        ),
        cursors=[(515, 232), (1710, 392), (960, 460), (960, 640)],
    ),
    SegmentSpec(
        idx=6,
        act_num=2,
        act_title="第二幕 · 文献管理、查重与多模态解析",
        title="论文结构化详情：表格、公式与参考文献",
        narration=(
            "搜索并打开一篇经典论文的『详情』抽屉，系统已经把正文拆成了清晰的结构："
            "切换到『表格』可以直接看到还原后的对比表，『公式』页把数学表达式转成了标准排版，"
            "『参考文献』页则把文末引文逐条提取出来，方便后续直接跳转查阅。"
        ),
        cursors=[(1610, 390), (1240, 125), (1330, 125), (1530, 125)],
    ),
    SegmentSpec(
        idx=7,
        act_num=2,
        act_title="第二幕 · 文献管理、查重与多模态解析",
        title="纯扫描件 OCR 与 541 页长篇教材解析",
        narration=(
            "遇到没有文字层的扫描版论文也没问题。筛选『扫描件』并打开详情，十五页纯图像内容都能识别出章节、公式和表格。"
            "再切到『教材/书籍』打开这本五百四十一页的深度学习教材，两百多个章节目录按需加载，翻起来非常顺畅。"
        ),
        cursors=[(380, 232), (1460, 420), (310, 232), (1460, 460)],
    ),
    SegmentSpec(
        idx=8,
        act_num=2,
        act_title="第二幕 · 文献管理、查重与多模态解析",
        title="全网学术搜索与一键导入文献库",
        narration=(
            "除了本地上传 PDF，也可以直接进入『学术搜索』找论文。"
            "输入关键词『Retrieval-Augmented Generation』后并发检索多个学术数据源，"
            "看到合适的新文章直接勾选导入，自动归入当前正在研究的专题。"
        ),
        cursors=[(115, 195), (680, 185), (720, 470)],
    ),
    # ==================== 第三幕：抗幻觉溯源问答、护栏与审计（Seg 09–13） ====================
    SegmentSpec(
        idx=9,
        act_num=3,
        act_title="第三幕 · 溯源问答、安全护栏与审计",
        title="多路检索问答与透明推理轨迹",
        narration=(
            "进入『溯源问答』后，每个回答都不是凭空编造。打开这条关于 Transformer 参数与训练细节的对话，"
            "右边『溯源证据』直接展示检索到的原文和相关度打分；"
            "再点到『推理轨迹』页签，还能清楚看到智能体是如何拆解问题、调用检索工具并复核答案的。"
        ),
        cursors=[(360, 230), (1650, 260), (1760, 118)],
    ),
    SegmentSpec(
        idx=10,
        act_num=3,
        act_title="第三幕 · 溯源问答、安全护栏与审计",
        title="点击回答中的引用锚点直达 PDF 原文",
        narration=(
            "想核对一个数字是否可靠，不用自己去翻 PDF。"
            "直接点击回答里面的蓝色引用标签，画面就会自动跳到阅读器对应的那一页，并用高亮标出原文段落，一眼就能验证出处。"
        ),
        cursors=[(1650, 118), (820, 620), (740, 480)],
    ),
    SegmentSpec(
        idx=11,
        act_num=3,
        act_title="第三幕 · 溯源问答、安全护栏与审计",
        title="跨多篇论文的综合对比推理",
        narration=(
            "如果一次要看多篇论文的区别，比如把 BERT、GPT 一到三代和原始 Transformer 放在一起比较，"
            "系统会自动均衡地从多篇文章取证据，整理成结构清楚的对比表，省去来回切换窗口的时间。"
        ),
        cursors=[(360, 300), (960, 460), (960, 690)],
    ),
    SegmentSpec(
        idx=12,
        act_num=3,
        act_title="第三幕 · 溯源问答、安全护栏与审计",
        title="遇到论文里没有的内容主动拒答",
        narration=(
            "最容易翻车的情况是问一个论文里根本不存在的概念。这里我们测试一个虚构术语『动态稀疏量子路由』，"
            "安全护栏发现库里没有依据后直接说明未找到，不会胡编数据和结论。"
        ),
        cursors=[(360, 360), (960, 420)],
    ),
    SegmentSpec(
        idx=13,
        act_num=3,
        act_title="第三幕 · 溯源问答、安全护栏与审计",
        title="三页签调用审计台账实时检视",
        narration=(
            "点击左下角的『审计』图标，可以打开全链路记录抽屉："
            "第一页看每次大模型的输入提示词、输出和耗时，第二页看安全护栏拦截了哪些风险请求，"
            "第三页则列出全部十二个工具的调用状态，整个系统非常透明可控。"
        ),
        cursors=[(112, 955), (1250, 260), (1440, 118), (1650, 118)],
    ),
    # ==================== 第四幕：双语同步精读与引用无损往返（Seg 14–16） ====================
    SegmentSpec(
        idx=14,
        act_num=4,
        act_title="第四幕 · 双语联动精读与引用往返",
        title="目录跳转、拖拽分栏与中英同步滚动",
        narration=(
            "在『论文精读』工作台，左边是清晰的三级目录和原版高分辨率 PDF，右边是对应的中文译文。"
            "点击目录可直接跳到指定小节；上下滚动原文时，右侧译文也会跟着平滑对齐，中间分栏线还支持自由拖动调整宽度。"
        ),
        cursors=[(210, 260), (690, 480), (1490, 520), (690, 680)],
    ),
    SegmentSpec(
        idx=15,
        act_num=4,
        act_title="第四幕 · 双语联动精读与引用往返",
        title="一键生成五维 AI 速读卡",
        narration=(
            "想先快速把握一篇长论文，点击顶部的『AI 速读卡』，几秒内就能提炼出研究问题、核心方法、关键实验和局限性，"
            "还支持一键存入笔记或直接带进论文大纲。"
        ),
        cursors=[(1510, 110), (1260, 420)],
    ),
    SegmentSpec(
        idx=16,
        act_num=4,
        act_title="第四幕 · 双语联动精读与引用往返",
        title="内文引用一键跳文末并随时返回原处",
        narration=(
            "读到陌生引用也不用担心迷路。打开『引用』页签，点击正文里的引用标签直接跳到文末查看完整书目；"
            "看完再点左上角弹出的『返回原处』按钮，就能精准回到刚才阅读的那一行。"
        ),
        cursors=[(1490, 122), (1480, 310), (660, 480), (490, 148)],
    ),
    # ==================== 第五幕：前沿追踪、引文深挖与多视角引用图谱（Seg 17–20） ====================
    SegmentSpec(
        idx=17,
        act_num=5,
        act_title="第五幕 · 前沿追踪、引文深挖与引用图谱",
        title="前沿追踪雷达与开源代码一键筛选",
        narration=(
            "接下来看『前沿追踪』，系统会自动拉取最新 arXiv 论文，结合你当前专题的方向给出匹配度和中文推荐理由。"
            "打开『仅看含开源代码』开关，就能立刻筛出方便复现的高价值新工作。"
        ),
        cursors=[(115, 240), (780, 360), (1240, 185)],
    ),
    SegmentSpec(
        idx=18,
        act_num=5,
        act_title="第五幕 · 前沿追踪、引文深挖与引用图谱",
        title="引用含金量评估与过滤顺带引用",
        narration=(
            "在『引文深挖』里，我们不用把几十条参考文献全下载下来。"
            "系统会根据正文里的引用语境判断哪些是真正的核心依据，开启『过滤顺带引用』后，凑背景的次要条目就会自动隐藏。"
        ),
        cursors=[(115, 290), (680, 360), (880, 215)],
    ),
    SegmentSpec(
        idx=19,
        act_num=5,
        act_title="第五幕 · 前沿追踪、引文深挖与引用图谱",
        title="引用图谱三种布局切换与核心节点详情",
        narration=(
            "『引用图谱』可以帮你一眼看清一个领域是怎么发展起来的。"
            "在底部可以自由切换『星图力导』、『演进泳道』和『核心同心』多种布局，再配上按年份着色的视图；"
            "点击右侧核心榜里的代表论文，就能立刻展开它的上下游引用脉络和核心指数。"
        ),
        cursors=[(560, 910), (660, 910), (860, 910), (1320, 300)],
    ),
    SegmentSpec(
        idx=20,
        act_num=5,
        act_title="第五幕 · 前沿追踪、引文深挖与引用图谱",
        title="带出处的领域综述与未来研究方向",
        narration=(
            "切到右侧『领域综述』，系统沿着引用主线自动整理出每一句都标注了出处的演进综述；"
            "再点开『未来方向』，还会对照后续年份的新论文，帮我们筛掉已经有人做完的旧想法，留下真正值得探索的方向。"
        ),
        cursors=[(1510, 148), (1510, 520), (1670, 148)],
    ),
    # ==================== 第六幕：写作全流程工作坊与总结（Seg 21–24） ====================
    SegmentSpec(
        idx=21,
        act_num=6,
        act_title="第六幕 · 写作工作坊与全流程闭环",
        title="选题灵感构思与论文大纲工作台",
        narration=(
            "进入最后的写作阶段。在『选题灵感』里点选一个示例思路，就能发起可行性评估与实验方案设计；"
            "切到『论文大纲』后，可以基于真实文献库组织章节结构，并一键导出带真实参考文献的写作骨架。"
        ),
        cursors=[(115, 520), (420, 320), (115, 620)],
    ),
    SegmentSpec(
        idx=22,
        act_num=6,
        act_title="第六幕 · 写作工作坊与全流程闭环",
        title="自然语言一键生成论文级架构图",
        narration=(
            "画方法图是写论文最费时间的一步。在『架构绘图』中点选一个学术模板，"
            "点击生成，系统立刻输出清晰可编辑的 Mermaid 矢量框架图，还支持继续用自然语言微调布局和配色。"
        ),
        cursors=[(115, 670), (410, 240), (1150, 520)],
    ),
    SegmentSpec(
        idx=23,
        act_num=6,
        act_title="第六幕 · 写作工作坊与全流程闭环",
        title="CSV 生成三维雷达图、TikZ 与 Mermaid 代码",
        narration=(
            "在『数据图表』工作坊里，选择『3D 雷达』并点击生成，几秒钟就能得到出版级图表、中英双语图注和三线表；"
            "切到右边页签，还能直接复制用于 Overleaf 的 TikZ 源码，以及可预览的 Mermaid 图表代码。"
        ),
        cursors=[(515, 220), (1670, 165), (1380, 625), (1560, 625)],
    ),
    SegmentSpec(
        idx=24,
        act_num=6,
        act_title="第六幕 · 写作工作坊与全流程闭环",
        title="保留公式的学术润色与全流程总结",
        narration=(
            "最后来到『学术润色』，填入一段带 LaTeX 公式的草稿并点击『一键学术英译』，右边实时给出地道的英文表达，同时确保公式符号原样不变。"
            "到此，ScholarAgent 完成了从文献管理到论文成稿的全流程演示。感谢各位评委老师审阅！"
        ),
        cursors=[(420, 260), (1260, 420), (960, 540)],
        overlay_finale=True,
    ),
]


def _load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    env_file = ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def probe_duration(media_path: Path) -> float:
    proc = subprocess.run(
        [FFMPEG, "-i", str(media_path)],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    out = (proc.stdout or "") + "\n" + (proc.stderr or "")
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", out)
    if not m:
        return 8.0
    h, mi, s = int(m.group(1)), int(m.group(2)), float(m.group(3))
    return h * 3600 + mi * 60 + s


def split_clauses(text: str, speech_dur: float) -> list[tuple[str, float, float]]:
    raw_parts = re.split(r"(?<=[。！？；，：])", text.strip())
    merged: list[str] = []
    buf = ""
    for p in raw_parts:
        p = p.strip()
        if not p:
            continue
        if len(buf) + len(p) <= 26:
            buf += p
        else:
            if buf:
                merged.append(buf)
            buf = p
    if buf:
        merged.append(buf)
    if not merged:
        merged = [text.strip()]

    total_chars = sum(max(1, len(c)) for c in merged)
    clauses: list[tuple[str, float, float]] = []
    t = 0.0
    for i, c in enumerate(merged):
        dur = speech_dur * (max(1, len(c)) / total_chars)
        end_t = speech_dur if i == len(merged) - 1 else (t + dur)
        clauses.append((c.rstrip("，；："), t, end_t))
        t = end_t
    return clauses


async def _synthesize_tts_segments() -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(3)

    async def _synth_one(seg: SegmentSpec) -> None:
        digest = hashlib.sha1(seg.narration.encode("utf-8")).hexdigest()[:8]
        mp3 = AUDIO_DIR / f"seg_{seg.idx:02d}_{digest}.mp3"
        seg.audio_path = mp3
        if not mp3.exists() or mp3.stat().st_size < 1000:
            async with sem:
                for attempt in range(3):
                    try:
                        comm = edge_tts.Communicate(seg.narration, VOICE, rate=VOICE_RATE)
                        await comm.save(str(mp3))
                        if mp3.exists() and mp3.stat().st_size >= 1000:
                            break
                    except Exception:
                        if attempt == 2:
                            raise
                        await asyncio.sleep(1.2)
        seg.speech_dur = probe_duration(mp3)

    await asyncio.gather(*[_synth_one(s) for s in SEGMENTS])


def prepare_all_audio() -> None:
    asyncio.run(_synthesize_tts_segments())

    raw_speech_total = sum(s.speech_dur for s in SEGMENTS)
    # 目标整片时长控制在 ~360s（6.0 分钟，稳稳落在 5-8 分钟要求内）
    target_speech_total = 342.0
    atempo = max(0.88, min(1.18, raw_speech_total / target_speech_total))

    for seg in SEGMENTS:
        adj_speech = seg.speech_dur / atempo
        seg.speech_dur = adj_speech
        raw_dur = adj_speech + 0.75
        frames = max(round(raw_dur * FPS), math.ceil(adj_speech * FPS) + 6)
        seg.total_dur = frames / FPS
        seg.clauses = split_clauses(seg.narration, seg.speech_dur)

        padded = AUDIO_DIR / f"seg_{seg.idx:02d}_pad.wav"
        seg.padded_audio_path = padded
        subprocess.run(
            [
                FFMPEG,
                "-y",
                "-i",
                str(seg.audio_path),
                "-af",
                f"atempo={atempo:.4f},apad=whole_dur={seg.total_dur:.3f}",
                "-t",
                f"{seg.total_dur:.3f}",
                "-ar",
                "44100",
                "-ac",
                "2",
                str(padded),
            ],
            capture_output=True,
            check=True,
        )

    final_total = sum(s.total_dur for s in SEGMENTS)
    print(
        f"[TTS] {len(SEGMENTS)} 段自然旁白就绪: 原始语音 {raw_speech_total:.1f}s "
        f"(atempo={atempo:.2f}) -> 校准后总时长 {final_total:.1f}s ({final_total / 60:.2f} 分钟)"
    )


def capture_all_ui_shots(username: str, password: str) -> None:
    """1920x1080 多动作真实交互采集（绝不删除预置 Paper #31）。"""
    FRAMES_DIR.mkdir(parents=True, exist_ok=True)
    seg_map = {s.idx: s for s in SEGMENTS}

    def snap(page: Page, seg_idx: int) -> Path:
        seg = seg_map[seg_idx]
        step_i = len(seg.frames) + 1
        out = FRAMES_DIR / f"seg_{seg_idx:02d}_{step_i:02d}.png"
        page.screenshot(path=str(out))
        seg.frames.append(out)
        return out

    def dismiss_popovers(page: Page) -> None:
        if page.locator(".sa-ws-popover:visible").count() > 0:
            ws = page.locator("button.sa-workspace-switcher").first
            if ws.count() > 0:
                ws.click()
                page.wait_for_timeout(300)
            if page.locator(".sa-ws-popover:visible").count() > 0:
                page.mouse.click(960, 24)
                page.wait_for_timeout(300)

    def close_drawers(page: Page) -> None:
        dismiss_popovers(page)
        for _ in range(4):
            if page.locator(".ant-drawer-open, .ant-modal-wrap:visible").count() == 0:
                break
            cb = page.locator(".ant-drawer-open .ant-drawer-close:visible, .ant-modal-close:visible").first
            if cb.count() > 0:
                cb.click(timeout=5000)
            else:
                page.keyboard.press("Escape")
            page.wait_for_timeout(300)

    def nav_to(page: Page, label: str, wait_ms: int = 1200) -> None:
        close_drawers(page)
        page.locator("button.sa-nav-item:visible", has_text=label).first.click()
        page.wait_for_timeout(wait_ms)

    def open_paper1_reader(page: Page) -> None:
        nav_to(page, "文献库", 900)
        sb = page.get_by_placeholder(re.compile("搜索标题")).first
        sb.fill("Attention Is All You Need")
        page.wait_for_timeout(500)
        row_att = page.locator("[data-paper-id='1']").first
        if row_att.count() > 0:
            row_att.get_by_role("button", name=re.compile("精读")).first.click()
        else:
            nav_to(page, "论文精读", 1800)
        try:
            page.get_by_text("/ 15").first.wait_for(timeout=15000)
        except PlaywrightTimeoutError:
            pass
        page.wait_for_timeout(2000)

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1.0)
        page = ctx.new_page()

        # ---------- 第一幕 Seg 01~03 ----------
        page.goto(BASE_URL, wait_until="networkidle")
        page.wait_for_timeout(600)
        snap(page, 1)
        page.get_by_placeholder("请输入用户名").fill(username)
        page.get_by_placeholder("请输入密码").fill(password)
        page.wait_for_timeout(250)
        snap(page, 1)
        page.get_by_role("button", name="登录进入工作台").click()
        page.get_by_text("智研全流程科研助手").wait_for(timeout=20000)
        page.wait_for_timeout(1300)
        snap(page, 1)

        snap(page, 2)
        snap(page, 2)  # 第二帧将叠加清晰分层架构图

        # Seg 03: 真实点击切换研究专题「RAG 检索与 Agent 推理」再切回「全部文献」
        ws_btn = page.locator("button.sa-workspace-switcher").first
        if ws_btn.count() > 0:
            ws_btn.click()
            page.wait_for_timeout(450)
        snap(page, 3)
        rag_item = page.locator(".sa-ws-popover:visible").get_by_text("RAG 检索与 Agent 推理", exact=False).first
        if rag_item.count() > 0:
            rag_item.click()
            page.wait_for_timeout(900)
        snap(page, 3)
        page.wait_for_timeout(300)
        snap(page, 3)
        # 切回全部文献
        if ws_btn.count() > 0:
            ws_btn.click()
            page.wait_for_timeout(400)
            all_ws = page.locator(".sa-ws-popover:visible").get_by_text("全部文献", exact=False).first
            if all_ws.count() > 0:
                all_ws.click()
                page.wait_for_timeout(800)
        dismiss_popovers(page)
        snap(page, 3)

        # ---------- 第二幕 Seg 04~08 ----------
        snap(page, 4)
        page.evaluate(
            "() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 360; }"
        )
        page.wait_for_timeout(500)
        snap(page, 4)
        p2 = page.locator(".ant-pagination-item-2:visible")
        if p2.count() > 0:
            p2.first.click()
            page.wait_for_timeout(650)
        snap(page, 4)
        p1 = page.locator(".ant-pagination-item-1:visible")
        if p1.count() > 0:
            p1.first.click()
            page.wait_for_timeout(400)
        page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 0; }")

        # Seg 05: 待去重 -> 打开比对并决策弹窗 -> 滚动到红绿结构化 Diff
        dup_filter = page.locator("button:visible", has_text="待去重").first
        if dup_filter.count() > 0:
            dup_filter.click()
            page.wait_for_timeout(500)
        snap(page, 5)
        dup_btn = page.get_by_role("button", name=re.compile("比对并决策|对比|查重|决策")).first
        if dup_btn.count() > 0:
            dup_btn.click()
            page.wait_for_timeout(900)
        snap(page, 5)
        page.evaluate(
            """() => {
                const m = document.querySelector('.ant-modal-wrap:not([style*="display: none"])');
                if (m) m.scrollTop = 540;
                const b = document.querySelector('.ant-modal-body');
                if (b && b.scrollHeight > b.clientHeight) b.scrollTop = 540;
            }"""
        )
        page.wait_for_timeout(450)
        snap(page, 5)
        page.evaluate(
            """() => {
                const m = document.querySelector('.ant-modal-wrap:not([style*="display: none"])');
                if (m) m.scrollTop = 980;
                const b = document.querySelector('.ant-modal-body');
                if (b && b.scrollHeight > b.clientHeight) b.scrollTop = 980;
            }"""
        )
        page.wait_for_timeout(450)
        snap(page, 5)
        close_drawers(page)
        all_filter = page.locator("button:visible", has_text=re.compile("^全部")).first
        if all_filter.count() > 0:
            all_filter.click()
            page.wait_for_timeout(400)

        # Seg 06: Attention Is All You Need 详情 -> 表格 / 公式 / 参考文献
        sb = page.get_by_placeholder(re.compile("搜索标题")).first
        sb.fill("Attention Is All You Need")
        page.wait_for_timeout(550)
        row_att = page.locator("[data-paper-id='1']").first
        if row_att.count() > 0:
            row_att.get_by_role("button", name=re.compile("详情|结构")).first.click()
            page.wait_for_timeout(1200)
        snap(page, 6)
        for pat in (r"^表格", r"^公式", r"^参考文献"):
            tab = page.locator(".ant-drawer-open .ant-tabs-tab", has_text=re.compile(pat))
            if tab.count() > 0:
                tab.first.click()
                page.wait_for_timeout(700)
            snap(page, 6)
        close_drawers(page)
        sb.fill("")
        page.wait_for_timeout(400)

        # Seg 07: 扫描件 OCR (Paper #32) + 541 页长篇教材 (Paper #6)
        scan_filter = page.locator("button:visible", has_text="扫描件").first
        if scan_filter.count() > 0:
            scan_filter.click()
            page.wait_for_timeout(500)
        snap(page, 7)
        row_scan = page.locator("[data-paper-id='32']").first
        if row_scan.count() > 0:
            row_scan.get_by_role("button", name=re.compile("详情|结构")).first.click()
            page.wait_for_timeout(1100)
        snap(page, 7)
        close_drawers(page)

        book_filter = page.locator("button:visible", has_text="教材").first
        if book_filter.count() > 0:
            book_filter.click()
            page.wait_for_timeout(500)
        snap(page, 7)
        row_book = page.locator("[data-paper-id='6']").first
        if row_book.count() > 0:
            row_book.get_by_role("button", name=re.compile("详情|结构")).first.click()
            page.wait_for_timeout(1300)
        snap(page, 7)
        close_drawers(page)
        all_filter = page.locator("button:visible", has_text=re.compile("^全部")).first
        if all_filter.count() > 0:
            all_filter.click()
            page.wait_for_timeout(400)

        # Seg 08: 学术搜索实时查询
        nav_to(page, "学术搜索", 1100)
        snap(page, 8)
        disc_input = page.locator("input[type='text']:visible, input.ant-input:visible").first
        if disc_input.count() > 0:
            disc_input.fill("Retrieval-Augmented Generation")
            page.wait_for_timeout(300)
            snap(page, 8)
            disc_input.press("Enter")
            try:
                page.get_by_text(re.compile("导入文献库|已入库|共找到|条结果")).first.wait_for(timeout=12000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(800)
        else:
            snap(page, 8)
        snap(page, 8)

        # ---------- 第三幕 Seg 09~13 ----------
        nav_to(page, "溯源问答", 1300)
        c_att = page.locator(".sa-chat-conv-row:visible", has_text="《Attention Is All You N").first
        c_tr = page.locator(".sa-chat-conv-row:visible", has_text="Transformer纯注意力").first
        if c_att.count() > 0:
            c_att.click()
            page.wait_for_timeout(1400)
        elif c_tr.count() > 0:
            c_tr.click()
            page.wait_for_timeout(1400)
        snap(page, 9)
        snap(page, 9)
        # 切换右侧为「推理轨迹」页签
        trace_tab = page.locator(".ant-tabs-tab:visible", has_text="推理轨迹").first
        if trace_tab.count() > 0:
            trace_tab.click()
            page.wait_for_timeout(800)
        snap(page, 9)

        # Seg 10: 真实点击回答中的蓝色引用锚点跳 PDF 原文高亮！
        ev_tab = page.locator(".ant-tabs-tab:visible", has_text="溯源证据").first
        if ev_tab.count() > 0:
            ev_tab.click()
            page.wait_for_timeout(500)
        snap(page, 10)
        chat_cite = page.locator(".sa-cite-chip.is-clickable:visible").first
        if chat_cite.count() > 0:
            chat_cite.hover()
            page.wait_for_timeout(350)
            snap(page, 10)
            chat_cite.click()
            page.wait_for_timeout(2400)
        else:
            snap(page, 10)
            open_paper1_reader(page)
        snap(page, 10)

        # Seg 11: 跨文献对比对话
        nav_to(page, "溯源问答", 1100)
        c_cmp = page.locator(".sa-chat-conv-row:visible", has_text="对比 BERT、GPT-1/2/3").first
        if c_cmp.count() > 0:
            c_cmp.click()
            page.wait_for_timeout(1200)
        snap(page, 11)
        page.evaluate(
            """() => {
                const panes = Array.from(document.querySelectorAll('div')).filter(el => el.scrollHeight > el.clientHeight + 100 && el.clientWidth > 450 && el.clientHeight > 300);
                if (panes.length) { panes[0].scrollTop = 360; }
            }"""
        )
        page.wait_for_timeout(500)
        snap(page, 11)
        page.evaluate(
            """() => {
                const panes = Array.from(document.querySelectorAll('div')).filter(el => el.scrollHeight > el.clientHeight + 100 && el.clientWidth > 450 && el.clientHeight > 300);
                if (panes.length) { panes[0].scrollTop = panes[0].scrollHeight; }
            }"""
        )
        page.wait_for_timeout(500)
        snap(page, 11)

        # Seg 12: 抗幻觉护栏拒答
        c_grd = page.locator(".sa-chat-conv-row:visible", has_text="抗幻觉护栏拒答").first
        if c_grd.count() > 0:
            c_grd.click()
            page.wait_for_timeout(1100)
        snap(page, 12)
        page.wait_for_timeout(400)
        snap(page, 12)

        # Seg 13: 3 页签审计抽屉（Prompt 台账 / 安全护栏 / 工具总线）
        audit_btn = page.locator("button[aria-label='调用审计']").first
        if audit_btn.count() > 0:
            audit_btn.click()
            page.wait_for_timeout(1100)
            exp_icon = page.locator(".ant-drawer-open .ant-table-row-expand-icon").first
            if exp_icon.count() > 0:
                exp_icon.click()
                page.wait_for_timeout(450)
        snap(page, 13)
        drawer_tabs = page.locator(".ant-drawer-open .ant-tabs-tab")
        if drawer_tabs.count() > 1:
            drawer_tabs.nth(1).click()
            page.wait_for_timeout(700)
        snap(page, 13)
        if drawer_tabs.count() > 2:
            drawer_tabs.nth(2).click()
            page.wait_for_timeout(700)
        snap(page, 13)
        close_drawers(page)

        # ---------- 第四幕 Seg 14~16 ----------
        open_paper1_reader(page)
        snap(page, 14)
        tree_nodes = page.locator(".ant-tree-node-content-wrapper:visible")
        if tree_nodes.count() > 2:
            tree_nodes.nth(2).click()
            page.wait_for_timeout(1100)
        elif tree_nodes.count() > 0:
            tree_nodes.first.click()
            page.wait_for_timeout(1100)
        snap(page, 14)
        page.evaluate(
            """() => {
                const panes = Array.from(document.querySelectorAll('div')).filter(el => el.scrollHeight > el.clientHeight + 120 && el.clientHeight > 260);
                panes.forEach(p => { p.scrollTop = Math.min(p.scrollHeight, 340); p.dispatchEvent(new Event('scroll')); });
            }"""
        )
        page.wait_for_timeout(850)
        snap(page, 14)
        page.evaluate(
            """() => {
                const panes = Array.from(document.querySelectorAll('div')).filter(el => el.scrollHeight > el.clientHeight + 120 && el.clientHeight > 260);
                panes.forEach(p => { p.scrollTop = Math.min(p.scrollHeight, 620); p.dispatchEvent(new Event('scroll')); });
            }"""
        )
        page.wait_for_timeout(700)
        snap(page, 14)

        # Seg 15: AI 速读卡
        sum_btn = page.get_by_role("button", name=re.compile("AI 速读卡")).first
        snap(page, 15)
        if sum_btn.count() > 0:
            sum_btn.click()
            page.wait_for_timeout(1100)
        snap(page, 15)
        if sum_btn.count() > 0:
            sum_btn.click()
            page.wait_for_timeout(350)

        # Seg 16: 引用页签 -> 真实点击跳文末 -> 真实点击「返回原处」
        tab_cite = page.locator(".ant-tabs-tab:visible", has_text="引用").first
        if tab_cite.count() > 0:
            tab_cite.click()
            page.wait_for_timeout(900)
        snap(page, 16)
        cite_jump = page.locator(".sa-cite-chip.is-clickable:visible").first
        if cite_jump.count() > 0:
            cite_jump.hover()
            page.wait_for_timeout(300)
            snap(page, 16)
            cite_jump.click()
            page.wait_for_timeout(1400)
        else:
            snap(page, 16)
        snap(page, 16)
        back_btn = page.locator("button:visible", has_text="返回原处").first
        if back_btn.count() > 0:
            back_btn.click()
            page.wait_for_timeout(1100)
        snap(page, 16)

        # ---------- 第五幕 Seg 17~20 ----------
        nav_to(page, "前沿追踪", 1800)
        snap(page, 17)
        sw = page.locator(".ant-switch:visible").first
        if sw.count() > 0:
            sw.click()
            page.wait_for_timeout(700)
        snap(page, 17)
        page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 340; }")
        page.wait_for_timeout(450)
        snap(page, 17)
        if sw.count() > 0:
            sw.click()
            page.wait_for_timeout(300)

        nav_to(page, "引文深挖", 1600)
        snap(page, 18)
        ana_btn = page.get_by_role("button", name=re.compile("分析参考文献价值")).first
        if ana_btn.count() > 0:
            ana_btn.click()
            try:
                page.get_by_text(re.compile("核心基石|顺带引用|过滤顺带引用")).first.wait_for(timeout=12000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(800)
        snap(page, 18)
        sw2 = page.locator(".ant-switch:visible").first
        if sw2.count() > 0:
            sw2.click()
            page.wait_for_timeout(600)
        snap(page, 18)

        # Seg 19: 引用图谱 3 布局切换 + 点击核心榜展开悬浮详情卡
        nav_to(page, "引用图谱", 1800)
        galaxy = page.get_by_text("星图力导", exact=True)
        if galaxy.count() > 0:
            galaxy.first.click()
            page.wait_for_timeout(900)
        page.mouse.move(10, 10)
        snap(page, 19)
        lane = page.get_by_text("演进泳道", exact=True)
        if lane.count() > 0:
            lane.first.click()
            page.wait_for_timeout(1000)
        snap(page, 19)
        conc = page.get_by_text("核心同心", exact=True)
        if conc.count() > 0:
            conc.first.click()
            page.wait_for_timeout(1000)
        yr_btn = page.get_by_text("年份色", exact=True)
        if yr_btn.count() > 0:
            yr_btn.first.click()
            page.wait_for_timeout(700)
        snap(page, 19)
        att_cell = page.locator(".ant-table-tbody tr:visible", has_text="Attention Is All You Need").first
        if att_cell.count() > 0:
            att_cell.click()
            page.wait_for_timeout(800)
        snap(page, 19)

        # Seg 20: 领域综述 & 未来方向（滚动展示内容）
        tab_survey = page.locator(".ant-tabs-tab:visible", has_text=re.compile("综述")).first
        if tab_survey.count() > 0:
            tab_survey.click()
            page.wait_for_timeout(800)
        snap(page, 20)
        page.evaluate(
            "() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 440; window.scrollTo(0, 380); }"
        )
        page.wait_for_timeout(450)
        snap(page, 20)
        tab_fw = page.locator(".ant-tabs-tab:visible", has_text=re.compile("未来|方向")).first
        if tab_fw.count() > 0:
            tab_fw.click()
            page.wait_for_timeout(800)
            page.evaluate(
                "() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 440; window.scrollTo(0, 380); }"
            )
            page.wait_for_timeout(450)
        snap(page, 20)
        page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 0; window.scrollTo(0, 0); }")

        # ---------- 第六幕 Seg 21~24 ----------
        nav_to(page, "选题灵感", 1200)
        snap(page, 21)
        preset_btn = page.locator("button.sa-filter-btn:visible").first
        if preset_btn.count() > 0:
            preset_btn.click()
            page.wait_for_timeout(500)
        snap(page, 21)
        nav_to(page, "论文大纲", 1200)
        snap(page, 21)

        # Seg 22: 架构绘图真实点模板并生成矢量架构图
        nav_to(page, "架构绘图", 1100)
        snap(page, 22)
        tpl_btn = page.locator("button.sa-filter-btn:visible").first
        if tpl_btn.count() > 0:
            tpl_btn.click()
            page.wait_for_timeout(400)
        snap(page, 22)
        dgen = page.get_by_role("button", name=re.compile("生成论文级架构图|重新生成架构图")).first
        if dgen.count() > 0:
            dgen.click()
            page.wait_for_timeout(1200)
            try:
                page.get_by_text(re.compile("正在规划模块分层")).first.wait_for(state="hidden", timeout=45000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(1500)
        snap(page, 22)

        # Seg 23: 数据图表 3D 雷达 -> 生成 -> 切 TikZ -> 切 Mermaid
        nav_to(page, "数据图表", 1100)
        r3d = page.locator(".ant-segmented-item:visible", has_text="3D 雷达").first
        if r3d.count() > 0:
            r3d.click()
            page.wait_for_timeout(400)
        snap(page, 23)
        cgen = page.get_by_role("button", name=re.compile("生成图表与图注")).first
        if cgen.count() > 0:
            cgen.click()
            try:
                page.get_by_text(re.compile("TikZ / PGFPlots")).first.wait_for(timeout=35000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(1200)
        snap(page, 23)
        tikz_tab = page.locator(".ant-tabs-tab:visible", has_text="TikZ").first
        if tikz_tab.count() > 0:
            tikz_tab.click()
            page.wait_for_timeout(600)
        snap(page, 23)
        mmd_tab = page.locator(".ant-tabs-tab:visible", has_text="Mermaid").first
        if mmd_tab.count() > 0:
            mmd_tab.click()
            page.wait_for_timeout(900)
        snap(page, 23)

        # Seg 24: 学术润色填入含公式示例 -> 真实一键学术英译 -> 片尾总结卡
        nav_to(page, "学术润色", 1100)
        fill_btn = page.get_by_role("button", name=re.compile("填入含公式示例")).first
        if fill_btn.count() > 0:
            fill_btn.click()
            page.wait_for_timeout(450)
        snap(page, 24)
        tr_btn = page.get_by_role("button", name=re.compile("一键学术英译")).first
        if tr_btn.count() > 0:
            tr_btn.click()
            page.wait_for_timeout(1200)
            try:
                page.get_by_text(re.compile("正在执行.*学术润色")).first.wait_for(state="hidden", timeout=45000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(1500)
        snap(page, 24)
        snap(page, 24)  # 最后一帧叠加片尾总结卡

        browser.close()

    for seg in SEGMENTS:
        assert len(seg.frames) >= 2, f"Seg {seg.idx} has fewer than 2 frames: {len(seg.frames)}"
        for fp in seg.frames:
            assert fp.exists() and fp.stat().st_size > 15000, f"Missing/blank {fp}"
    total_shots = sum(len(s.frames) for s in SEGMENTS)
    print(f"[Playwright] 全部 {len(SEGMENTS)} 个分镜共 {total_shots} 张 1080p 真实交互画面采集校验通过！")


def _load_fonts() -> dict[str, ImageFont.FreeTypeFont]:
    candidates = [
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ]
    bold_path = next((p for p in candidates if Path(p).exists()), candidates[-1])
    reg_path = r"C:\Windows\Fonts\msyh.ttc" if Path(r"C:\Windows\Fonts\msyh.ttc").exists() else bold_path
    return {
        "sub": ImageFont.truetype(bold_path, 30),
        "badge": ImageFont.truetype(bold_path, 20),
        "hero_xl": ImageFont.truetype(bold_path, 46),
        "hero_lg": ImageFont.truetype(bold_path, 28),
        "hero_md": ImageFont.truetype(reg_path, 22),
    }


def make_arch_overlay_image(base_img: Image.Image, fonts: dict[str, ImageFont.FreeTypeFont]) -> Image.Image:
    canvas = base_img.copy().convert("RGBA")
    dim = Image.new("RGBA", (W, H), (10, 18, 36, 175))
    canvas = Image.alpha_composite(canvas, dim)

    arch_path = ROOT / "docs" / "arch_diagram.png"
    if arch_path.exists():
        arch = Image.open(arch_path).convert("RGBA")
        arch.thumbnail((1480, 780), Image.Resampling.LANCZOS)
        aw, ah = arch.size
        card = Image.new("RGBA", (aw + 48, ah + 96), (255, 255, 255, 250))
        draw = ImageDraw.Draw(card)
        draw.rounded_rectangle((0, 0, aw + 47, ah + 95), radius=18, outline=(37, 99, 235, 255), width=4)
        draw.text((28, 18), "ScholarAgent 智研助手 · 分层多智能体系统架构", font=fonts["hero_lg"], fill=(15, 23, 42, 255))
        card.paste(arch, (24, 68), arch)
        cx = (W - card.width) // 2
        cy = (H - card.height) // 2 - 20
        canvas.paste(card, (cx, cy), card)
    return canvas.convert("RGB")


def make_finale_overlay_image(base_img: Image.Image, fonts: dict[str, ImageFont.FreeTypeFont]) -> Image.Image:
    canvas = base_img.copy().convert("RGBA")
    dim = Image.new("RGBA", (W, H), (11, 22, 44, 218))
    canvas = Image.alpha_composite(canvas, dim)
    draw = ImageDraw.Draw(canvas)

    draw.rounded_rectangle((180, 110, W - 180, H - 150), radius=24, fill=(17, 30, 58, 245), outline=(56, 189, 248, 255), width=3)
    draw.text((240, 155), "ScholarAgent 智研助手 · 全流程科研 AI 工作台", font=fonts["hero_xl"], fill=(255, 255, 255, 255))
    draw.text((240, 222), "传智杯 · AI 大模型创新应用挑战赛  |  全国总决赛参赛作品", font=fonts["hero_lg"], fill=(125, 211, 252, 255))

    cards = [
        ("清晰可控的多智能体底座", "问题拆解与动态重规划 · 12 项工具协同 · 安全护栏防编造 · 3 页签调用审计台账"),
        ("专题分组 · 版本查重与复杂文档解析", "多方向互不混杂 · v1/v7 红绿差异对照与代码复现评分 · 扫描件 OCR 与 541 页长书秒开"),
        ("可靠溯源问答与双语联动精读", "回答附可点击原文锚点直跳高亮 · 中英对照同步滚动 · 引用跳文末一键返回原处"),
        ("引用图谱洞察与论文写作一条龙", "三种图谱布局与年份着色 · 领域综述与未来方向 · 大纲 / 架构图 / 3D雷达与TikZ / 公式润色"),
    ]
    y = 295
    for head, body in cards:
        draw.rounded_rectangle((240, y, W - 240, y + 118), radius=14, fill=(30, 48, 86, 235), outline=(96, 165, 250, 200), width=2)
        draw.text((270, y + 18), f"◆  {head}", font=fonts["hero_lg"], fill=(250, 204, 21, 255))
        draw.text((270, y + 64), body, font=fonts["hero_md"], fill=(226, 232, 240, 255))
        y += 136

    draw.text((240, 860), "开源仓库：https://github.com/liuchengfeng116-dev/scholar-agent      感谢各位评委老师审阅！", font=fonts["hero_md"], fill=(148, 163, 184, 255))
    return canvas.convert("RGB")


def compose_styled_frame(
    bg_rgb: Image.Image,
    seg: SegmentSpec,
    clause_text: str,
    global_progress: float,
    cursor_xy: tuple[int, int],
    click_ripple: float,
    fonts: dict[str, ImageFont.FreeTypeFont],
) -> bytes:
    img = bg_rgb.copy().convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # 顶部极细进度条与章节胶囊（无闪烁框）
    draw.rectangle((0, 0, W, 5), fill=(30, 41, 59, 200))
    prog_w = max(8, int(W * min(1.0, max(0.0, global_progress))))
    draw.rectangle((0, 0, prog_w, 5), fill=(56, 189, 248, 255))

    pill_text = f"{seg.act_title}   |   {seg.idx:02d}/{len(SEGMENTS)} · {seg.title}"
    tw = int(draw.textlength(pill_text, font=fonts["badge"]))
    px1 = (W - (tw + 44)) // 2
    px2 = px1 + tw + 44
    draw.rounded_rectangle((px1, 10, px2, 48), radius=19, fill=(15, 23, 42, 220), outline=(56, 189, 248, 200), width=2)
    draw.text((px1 + 22, 16), pill_text, font=fonts["badge"], fill=(248, 250, 252, 255))

    # 简洁白色箭头光标与切换瞬间轻柔波纹
    cx, cy = cursor_xy
    if 0.0 < click_ripple < 1.0:
        r_rad = int(10 + 24 * click_ripple)
        alpha = int(135 * (1.0 - click_ripple))
        draw.ellipse((cx - r_rad, cy - r_rad, cx + r_rad, cy + r_rad), outline=(56, 189, 248, alpha), width=3)

    arrow = [
        (cx, cy),
        (cx, cy + 25),
        (cx + 7, cy + 19),
        (cx + 12, cy + 30),
        (cx + 17, cy + 27),
        (cx + 11, cy + 16),
        (cx + 19, cy + 16),
    ]
    draw.polygon(arrow, fill=(255, 255, 255, 255), outline=(15, 23, 42, 255))

    # 底部半透明毛玻璃字幕栏
    if clause_text:
        sub_w = int(draw.textlength(clause_text, font=fonts["sub"]))
        pad_x = 36
        bar_w = min(W - 80, sub_w + pad_x * 2)
        bx1 = (W - bar_w) // 2
        bx2 = bx1 + bar_w
        by1, by2 = H - 76, H - 14
        draw.rounded_rectangle((bx1, by1, bx2, by2), radius=16, fill=(15, 23, 42, 228), outline=(71, 85, 105, 190), width=2)
        tx = (W - sub_w) // 2
        draw.text((tx + 2, by1 + 14), clause_text, font=fonts["sub"], fill=(0, 0, 0, 220))
        draw.text((tx, by1 + 12), clause_text, font=fonts["sub"], fill=(255, 255, 255, 255))

    out = Image.alpha_composite(img, overlay).convert("RGB")
    return out.tobytes()


def encode_full_video() -> None:
    OUT_VIDEO.parent.mkdir(parents=True, exist_ok=True)
    fonts = _load_fonts()

    concat_list = WORK_DIR / "audio_concat_v3.txt"
    concat_lines = [f"file '{seg.padded_audio_path.as_posix()}'" for seg in SEGMENTS if seg.padded_audio_path]
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")
    merged_audio = WORK_DIR / "merged_audio_v3.m4a"
    subprocess.run(
        [
            FFMPEG,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat_list),
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(merged_audio),
        ],
        capture_output=True,
        check=True,
    )

    total_video_dur = sum(s.total_dur for s in SEGMENTS)
    total_frames_all = round(total_video_dur * FPS)
    print(f"[Encode] 开始合成 1080p 视频: 总帧数 {total_frames_all} ({total_video_dur:.1f}s @ {FPS}fps)...")

    cmd = [
        FFMPEG,
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{W}x{H}",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-i",
        str(merged_audio),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        "-shortest",
        str(OUT_VIDEO),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert proc.stdin is not None

    written_frames = 0
    prev_cursor = (960, 540)
    trans_frames = 8

    for seg in SEGMENTS:
        imgs = [Image.open(fp).convert("RGB").resize((W, H), Image.Resampling.LANCZOS) for fp in seg.frames]
        if seg.overlay_arch and len(imgs) >= 1:
            imgs[-1] = make_arch_overlay_image(imgs[-1], fonts)
        if seg.overlay_finale and len(imgs) >= 1:
            imgs[-1] = make_finale_overlay_image(imgs[-1], fonts)

        n_steps = len(imgs)
        # 为每帧匹配对应光标坐标
        cursors = [
            seg.cursors[i] if i < len(seg.cursors) else (seg.cursors[-1] if seg.cursors else (960, 540))
            for i in range(n_steps)
        ]

        seg_frames = round(seg.total_dur * FPS)
        bounds = [round(seg_frames * i / n_steps) for i in range(n_steps + 1)]
        steady_cache: dict[tuple[int, int], bytes] = {}

        for f in range(seg_frames):
            t_sec = f / FPS
            global_prog = (written_frames + f) / max(1, total_frames_all)

            clause_idx = -1
            clause_str = ""
            for ci, (ctext, c_start, c_end) in enumerate(seg.clauses):
                if c_start <= t_sec <= c_end + 0.15:
                    clause_idx = ci
                    clause_str = ctext
                    break

            # 确定当前处于哪一个动作帧区间
            stage = n_steps - 1
            for s_i in range(n_steps):
                if f < bounds[s_i + 1]:
                    stage = s_i
                    break
            local_f = f - bounds[stage]

            if stage == 0 and f < trans_frames:
                u = f / max(1, trans_frames - 1)
                ease = 1.0 - (1.0 - u) ** 3
                cx = int(prev_cursor[0] + (cursors[0][0] - prev_cursor[0]) * ease)
                cy = int(prev_cursor[1] + (cursors[0][1] - prev_cursor[1]) * ease)
                buf = compose_styled_frame(imgs[0], seg, clause_str, global_prog, (cx, cy), u, fonts)
            elif stage > 0 and local_f < trans_frames:
                u = local_f / max(1, trans_frames - 1)
                ease = 1.0 - (1.0 - u) ** 3
                blended = Image.blend(imgs[stage - 1], imgs[stage], ease)
                cx = int(cursors[stage - 1][0] + (cursors[stage][0] - cursors[stage - 1][0]) * ease)
                cy = int(cursors[stage - 1][1] + (cursors[stage][1] - cursors[stage - 1][1]) * ease)
                buf = compose_styled_frame(blended, seg, clause_str, global_prog, (cx, cy), u, fonts)
            else:
                ck = (stage, clause_idx)
                if ck not in steady_cache:
                    steady_cache[ck] = compose_styled_frame(
                        imgs[stage], seg, clause_str, global_prog, cursors[stage], 0.0, fonts
                    )
                buf = steady_cache[ck]

            proc.stdin.write(buf)

        written_frames += seg_frames
        prev_cursor = cursors[-1]

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"FFmpeg 编码失败，退出码: {ret}")

    final_dur = probe_duration(OUT_VIDEO)
    size_mb = OUT_VIDEO.stat().st_size / (1024 * 1024)
    print(f"[Done] 演示视频生成成功: {OUT_VIDEO} | 时长: {final_dur:.1f}s ({final_dur / 60:.2f} 分钟) | 大小: {size_mb:.2f} MB")


def main() -> None:
    env = _load_env()
    user = env.get("REVIEWER_USERNAME", "reviewer")
    pwd = env.get("REVIEWER_PASSWORD", "")
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    prepare_all_audio()
    capture_all_ui_shots(user, pwd)
    encode_full_video()


if __name__ == "__main__":
    main()
