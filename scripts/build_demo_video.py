"""生成传智杯国赛参赛作品《ScholarAgent 智研助手》原子节拍音画同步实机演示视频（1080p MP4）。

质量门禁（46 拍断句读音精修 + DOM 坐标校准 + 视觉差异门禁版）：
    - 全面消除多音字误读（如重排->重新排序、去重->重复版本/重复预警、调宽窄->调整左右宽度、
      逐行->每一行、被引数->被引次数、A+->A 加、GraphRAG->Graph RAG）；
    - 每个核心模块均遵循「痛点/用途 -> 真实点击演示 -> 核心价值」清晰讲述，断句自然舒展；
    - 编码前自动运行 100% 视觉差异门禁与易错多音字静态门禁；
    - 充分利用 8 分钟上限讲清讲透（目标约 7 分 40 秒 ~ 7 分 54 秒，硬门禁 < 478s 绝不超时）；
    - 全程匿名合规、无闪烁蓝黄框、不提及开发期故障历史。
"""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import edge_tts
import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
WORK_DIR = ROOT / "data" / "video_build"
SHOTS_DIR = WORK_DIR / "shots_v3"
AUDIO_DIR = WORK_DIR / "audio_v7"
OUT_VIDEO = ROOT / "docs" / "ScholarAgent_演示视频.mp4"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H = 1920, 1080
FPS = 20
VOICE = "zh-CN-YunxiNeural"
VOICE_RATE = "+16%"


@dataclass
class BeatSpec:
    idx: int
    act_title: str
    title: str
    narration: str
    img_before: str
    img_after: str
    switch_at: float = 0.35
    cursor_from: tuple[int, int] = (960, 540)
    cursor_to: tuple[int, int] = (960, 540)
    tts_text: str | None = None
    overlay_arch: bool = False
    overlay_finale: bool = False
    audio_path: Path | None = None
    padded_audio_path: Path | None = None
    speech_dur: float = 0.0
    total_dur: float = 0.0
    clauses: list[tuple[str, float, float]] = field(default_factory=list)


BEATS: list[BeatSpec] = [
    # ==================== 第一幕：项目开场、架构与专题隔离 ====================
    BeatSpec(
        1,
        "第一幕 · 开场与专题管理",
        "登录进入科研工作台",
        "各位评委老师好，欢迎观看 ScholarAgent 智研科研助手实机演示。输入评审账号，点击登录，进入工作台。",
        "seg_01_01.png",
        "seg_01_03.png",
        0.72,
        (1522, 544),
        (1512, 706),
    ),
    BeatSpec(
        2,
        "第一幕 · 开场与专题管理",
        "三阶段十二项科研功能总览",
        "科研工作常分散在多个软件里。左侧按文献发现、研读洞察和学术写作三个阶段，排布了十二项核心功能，把找文献、精读、问答、图谱和写作打通在一个界面内。",
        "seg_01_03.png",
        "seg_01_03.png",
        0.0,
        (1512, 706),
        (126, 360),
    ),
    BeatSpec(
        3,
        "第一幕 · 开场与专题管理",
        "分层多智能体系统架构",
        "底层并非单次调用接口，而是拆分为任务规划、双层记忆、十二项受控工具、混合检索与重新排序，以及安全核验几层协同，并支持 Docker 一键部署。",
        "seg_01_03.png",
        "seg_02_02.png",
        0.16,
        (126, 360),
        (960, 520),
        overlay_arch=True,
    ),
    BeatSpec(
        4,
        "第一幕 · 开场与专题管理",
        "打开研究专题切换器",
        "同时做多个研究方向时，文献很容易混杂。点击左上角『全部文献』，可以看到分好的四个研究专题。",
        "seg_01_03.png",
        "seg_03_01.png",
        0.52,
        (960, 520),
        (126, 82),
    ),
    BeatSpec(
        5,
        "第一幕 · 开场与专题管理",
        "实时切换专题过滤文献",
        "点击切换到『RAG 检索与 Agent 推理』，列表立刻只保留这六篇相关论文，顶栏同步提示当前专题。",
        "seg_03_01.png",
        "seg_03_02.png",
        0.34,
        (126, 82),
        (123, 247),
    ),
    BeatSpec(
        6,
        "第一幕 · 开场与专题管理",
        "一文多组与无损归档",
        "再切回『全部文献』。同一篇论文可归属多个专题，今后删除或归档专题，绝不会删掉原始 PDF 和笔记。",
        "seg_03_02.png",
        "seg_03_04.png",
        0.20,
        (123, 247),
        (163, 167),
    ),
    # ==================== 第二幕：文献库、查重 Diff、多模态解析与学术搜索 ====================
    BeatSpec(
        7,
        "第二幕 · 文献库与多模态解析",
        "多刊物语料与代码复现评分",
        "文献库预置了二十七篇就绪论文和一篇待核对重复样本，覆盖多类顶会与期刊。开源论文旁会自动算出 GitHub 复现评级，如 LoRA 九十一分 A+，一眼就能判断哪些工作好复现。",
        "seg_04_01.png",
        "seg_04_03.png",
        0.65,
        (680, 380),
        (1728, 920),
        tts_text="文献库预置了二十七篇就绪论文和一篇待核对重复样本，覆盖多类顶会与期刊。开源论文旁会自动算出 GitHub 复现评级，如 LoRA 九十一分，A 加评级，一眼就能判断哪些工作好复现。",
    ),
    BeatSpec(
        8,
        "第二幕 · 文献库与多模态解析",
        "筛选重复预警论文样本",
        "平时常不小心重复上传同一论文的旧版与新版，靠文件名查不出来。点击顶部重复预警标签，就能看到系统按正文拦下的疑似重复版本。",
        "seg_04_01.png",
        "seg_05_01.png",
        0.52,
        (1728, 920),
        (721, 247),
    ),
    BeatSpec(
        9,
        "第二幕 · 文献库与多模态解析",
        "打开版本比对与智能建议",
        "点击『立即比对并决策』。系统比对改名上传的 v1 旧版和库里 v7 新版，发现高度相似，建议保留新版并总结主要修订要点。",
        "seg_05_01.png",
        "seg_05_02.png",
        0.16,
        (721, 247),
        (1826, 185),
        tts_text="点击『立即比对并决策』。系统比对改名上传的 V 1 旧版，和库里 V 7 新版，发现高度相似，建议保留新版并总结主要修订要点。",
    ),
    BeatSpec(
        10,
        "第二幕 · 文献库与多模态解析",
        "红旧绿新按行差异对照",
        "弹窗往下滚动，每一行都用红色标出删改、绿色标出新增，声明与 BLEU 分数变化一目了然。",
        "seg_05_02.png",
        "seg_05_03.png",
        0.24,
        (960, 420),
        (960, 740),
    ),
    BeatSpec(
        11,
        "第二幕 · 文献库与多模态解析",
        "打开结构化详情与复现评估",
        "回到全部文献，搜索 Attention Is All You Need，点击『详情』展开抽屉，可查看章节统计、摘要与八十三分 A 级代码复现报告。",
        "fix_paper1_search.png",
        "fix_paper1_overview.png",
        0.38,
        (960, 520),
        (1740, 620),
    ),
    BeatSpec(
        12,
        "第二幕 · 文献库与多模态解析",
        "无损还原论文学术表格",
        "点击切换到『表格』页签，复杂度与 BLEU 对比表都被完整还原，支持一键复制 Markdown 或跳回原页。",
        "fix_paper1_overview.png",
        "fix_paper1_tables.png",
        0.18,
        (1740, 620),
        (1228, 104),
    ),
    BeatSpec(
        13,
        "第二幕 · 文献库与多模态解析",
        "数学公式提取与标准渲染",
        "点击『公式』页签，正文数学表达式全部提取为标准 LaTeX 源码并清晰呈现，写论文可直接复用。",
        "fix_paper1_tables.png",
        "fix_paper1_formulas.png",
        0.16,
        (1228, 104),
        (1302, 104),
    ),
    BeatSpec(
        14,
        "第二幕 · 文献库与多模态解析",
        "参考文献结构化与正文回溯",
        "点开『参考文献』页签，文末四十条引文逐条拆解，下方自带蓝色正文页码标签，随时溯源。",
        "fix_paper1_formulas.png",
        "fix_paper1_refs.png",
        0.16,
        (1302, 104),
        (1463, 104),
    ),
    BeatSpec(
        15,
        "第二幕 · 文献库与多模态解析",
        "纯图片扫描件 OCR 解析",
        "遇到无文字层的纯图片扫描件，系统自动走多模态 OCR。筛选『扫描件』，再打开这篇十五页图像论文，章节、公式与引文同样完整提取。",
        "seg_07_01.png",
        "seg_07_02.png",
        0.46,
        (556, 247),
        (1740, 420),
    ),
    BeatSpec(
        16,
        "第二幕 · 文献库与多模态解析",
        "541 页长篇教材按需加载",
        "再筛选『教材和书籍』，打开五百四十一页的深度学习教材，两百二十四个章节与近千公式按需加载，流畅不卡顿。",
        "seg_07_03.png",
        "seg_07_04.png",
        0.34,
        (470, 247),
        (1740, 420),
    ),
    BeatSpec(
        17,
        "第二幕 · 文献库与多模态解析",
        "在线学术搜索与一键入库",
        "平时找论文，常要先去外部网站下载 PDF 再上传。在『学术搜索』里，可以直接在线查全网论文；比如搜一下 GraphRAG，系统聚合多源结果，标出被引次数与开放 PDF，点『一键导入』直接入库。",
        "seg_08_01.png",
        "live_search_results.png",
        0.52,
        (126, 180),
        (1670, 174),
        tts_text="平时找论文，常要先去外部网站下载 PDF 再上传。在『学术搜索』里，可以直接在线查全网论文；比如搜一下 Graph RAG，系统聚合多源结果，标出被引次数与开放 PDF，点『一键导入』直接入库。",
    ),
    # ==================== 第三幕：抗幻觉溯源问答、安全护栏与审计台账 ====================
    BeatSpec(
        18,
        "第三幕 · 溯源问答与安全审计",
        "单篇论文多细节精准问答",
        "用大模型读论文，最怕编造实验参数。在『溯源问答』里，点开询问优化器、显卡与 BLEU 分数的对话，系统准确答出数值，并附上蓝色页码标签。",
        "seg_09_01.png",
        "seg_09_01.png",
        0.0,
        (126, 344),
        (376, 748),
    ),
    BeatSpec(
        19,
        "第三幕 · 溯源问答与安全审计",
        "展开右侧原文溯源证据",
        "点击右上角『证据与推理』，右侧展开命中的四段原文证据，逐条标明页码与原句，方便核对。",
        "seg_09_01.png",
        "live_chat_evidence.png",
        0.22,
        (376, 748),
        (1821, 96),
    ),
    BeatSpec(
        20,
        "第三幕 · 溯源问答与安全审计",
        "查看多智能体推理轨迹",
        "切换到『推理轨迹』页签，可以看到读取记忆、规划查询、并发检索原文，再到事实核对的完整步骤。",
        "live_chat_evidence.png",
        "live_chat_trace.png",
        0.20,
        (1821, 96),
        (1764, 100),
    ),
    BeatSpec(
        21,
        "第三幕 · 溯源问答与安全审计",
        "点击引用标签直跳原文高亮",
        "想核实原句，直接点击蓝色标签『E2 第 7 页』，画面立刻跳到阅读器第七页，并用橙色框标出优化器原文。",
        "seg_10_02.png",
        "seg_10_03.png",
        0.38,
        (1764, 100),
        (1008, 323),
        tts_text="想核实原句，直接点击蓝色标签，E2，第七页，画面立刻跳到阅读器第七页，并用橙色框标出优化器原文。",
    ),
    BeatSpec(
        22,
        "第三幕 · 溯源问答与安全审计",
        "跨六篇论文综合对比与溯源",
        "回到『溯源问答』，点开 BERT 与 GPT 一到三代对比。系统综合六篇文献生成对比表，展开右侧证据栏可逐篇溯源。",
        "seg_11_01.png",
        "fix_chat_cmp_evidence.png",
        0.58,
        (376, 690),
        (1821, 96),
    ),
    BeatSpec(
        23,
        "第三幕 · 溯源问答与安全审计",
        "遇虚构概念触发护栏拒答",
        "为防止无中生有，我们测试虚构术语『动态稀疏量子路由』。护栏查无依据后直接拒答，绝不胡编。",
        "fix_chat_cmp_evidence.png",
        "seg_12_01.png",
        0.34,
        (1821, 96),
        (376, 632),
    ),
    BeatSpec(
        24,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：Prompt 调用记录",
        "为告别黑盒运行，点击左下角『审计』打开观测抽屉，第一页完整记录每次调用的提示词、Token 用量与耗时。",
        "seg_12_01.png",
        "seg_13_01.png",
        0.32,
        (376, 632),
        (170, 1043),
    ),
    BeatSpec(
        25,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：五层安全护栏",
        "切换到第二页『安全护栏』，列出输入拦截、学术诚信与密钥脱敏、文档防注入、引用清洗和无证据拒答五道防线。",
        "seg_13_01.png",
        "seg_13_02.png",
        0.20,
        (1080, 104),
        (1247, 104),
    ),
    BeatSpec(
        26,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：十二项工具总线",
        "再切换到第三页『工具总线』，十二个专职工具的注册与调用状态透明可查。",
        "seg_13_02.png",
        "seg_13_03.png",
        0.20,
        (1247, 104),
        (1430, 104),
    ),
    # ==================== 第四幕：双语联动精读与无损引用往返 ====================
    BeatSpec(
        27,
        "第四幕 · 双语联动精读",
        "自由拖动中缝调整分栏宽度",
        "读英文长文常要在 PDF 和翻译间来回切窗口。在『论文精读』里左右直接对照；按住中缝分隔线向左拖动，就能平滑调整左右宽度，双击复位。",
        "fix_reader_p1.png",
        "fix_reader_p1_split.png",
        0.58,
        (1202, 598),
        (1077, 598),
    ),
    BeatSpec(
        28,
        "第四幕 · 双语联动精读",
        "点击三级目录精准跳章节",
        "想跳到指定章节，点击左侧目录的『Introduction』，画面立刻定位第二页正文，右侧同步对齐译文。",
        "fix_reader_p1.png",
        "fix_reader_p2_top.png",
        0.32,
        (1077, 598),
        (343, 223),
    ),
    BeatSpec(
        29,
        "第四幕 · 双语联动精读",
        "中英双栏双向同步滚动",
        "开启右上角『联动』开关，滚动左侧 PDF 时，右侧译文同步跟进，公式与代码保留英文原貌。",
        "fix_reader_p2_top.png",
        "fix_reader_p2_scrolled.png",
        0.34,
        (860, 420),
        (860, 620),
    ),
    BeatSpec(
        30,
        "第四幕 · 双语联动精读",
        "一键展开 AI 一分钟速读卡",
        "精读前想先抓主旨，点击顶部『AI 速读卡』，迅速提炼一句话看懂、研究问题、核心方法、结论与局限边界。",
        "fix_reader_p2_scrolled.png",
        "fix_reader_p2_quickcard.png",
        0.30,
        (860, 620),
        (1584, 96),
    ),
    BeatSpec(
        31,
        "第四幕 · 双语联动精读",
        "点击文内引用直跳文末书目",
        "遇到陌生引文不用自己翻文末。切到『引用』页签点击页码标签，立刻跳到第十页参考文献并框出条目，左上角弹出『返回原处』。",
        "fix_reader_p2_refs_tab.png",
        "fix_reader_p10_jumped.png",
        0.40,
        (1298, 154),
        (1273, 284),
    ),
    BeatSpec(
        32,
        "第四幕 · 双语联动精读",
        "一键返回刚才阅读的页码",
        "查完书目后，点击左上角『返回原处』，一秒回到第二页刚才阅读的位置，查引文不再迷路。",
        "fix_reader_p10_jumped.png",
        "fix_reader_p2_returned.png",
        0.28,
        (1273, 284),
        (607, 153),
    ),
    # ==================== 第五幕：前沿追踪、引文深挖与多视角引用图谱 ====================
    BeatSpec(
        33,
        "第五幕 · 前沿追踪与引用图谱",
        "前沿追踪雷达与中文推荐理由",
        "每天人工刷预印本很耗时。进入『前沿追踪』，系统自动拉取最新 arXiv 论文，结合库内方向算出匹配度与中文推荐理由。",
        "fix_scout_all.png",
        "fix_scout_all.png",
        0.0,
        (126, 214),
        (760, 560),
    ),
    BeatSpec(
        34,
        "第五幕 · 前沿追踪与引用图谱",
        "一键筛选含开源代码前沿",
        "想优先看方便复现的新工作，拨动『仅看含源码』开关，无代码文章立刻过滤，只留五篇高匹配开源前沿，点右侧一键入库。",
        "fix_scout_all.png",
        "fix_scout_code_only.png",
        0.30,
        (760, 560),
        (557, 336),
    ),
    BeatSpec(
        35,
        "第五幕 · 前沿追踪与引用图谱",
        "引文深挖筛选核心参考文献",
        "经典论文末尾常有几十条引文，全下看不过来。在『引文深挖』里点击『分析参考文献价值』，按正文语境与被引次数给三十六条引文分级，绿标核心引用、删除线弱化顺带提及，支持批量导入核心文献。",
        "seg_18_01.png",
        "live_scout_refs_all.png",
        0.34,
        (126, 249),
        (689, 210),
    ),
    BeatSpec(
        36,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：星图与演进泳道",
        "文献攒多后难理清谁启发了谁。进入『引用图谱』，二十六篇论文脉络清晰可见；点击底部，从『星图力导』切换到『演进泳道』，按时间轴看清技术路径。",
        "fix_graph_galaxy.png",
        "seg_19_02.png",
        0.58,
        (532, 1024),
        (602, 1024),
    ),
    BeatSpec(
        37,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：核心同心与年份色",
        "再点击底部，切换到『核心同心』配合『年份色』，基石论文汇聚内圈，衍生前沿向外扩散，颜色越深年份越新。",
        "seg_19_02.png",
        "seg_19_03.png",
        0.26,
        (602, 1024),
        (742, 1024),
    ),
    BeatSpec(
        38,
        "第五幕 · 前沿追踪与引用图谱",
        "点击代表论文看上下游脉络",
        "点击右侧核心榜的代表论文，Attention Is All You Need，画布高亮上下游连线并弹出卡片，展示引用与被引关系及精读入口。",
        "seg_19_03.png",
        "seg_19_04.png",
        0.34,
        (742, 1024),
        (1558, 311),
    ),
    BeatSpec(
        39,
        "第五幕 · 前沿追踪与引用图谱",
        "一键生成带出处的领域综述",
        "切换到『领域综述』页签，智能体沿引用主线整理出结构化综述，每句核心结论后都附带可点击的蓝色出处。",
        "seg_19_04.png",
        "seg_20_02.png",
        0.22,
        (1558, 311),
        (1465, 150),
    ),
    BeatSpec(
        40,
        "第五幕 · 前沿追踪与引用图谱",
        "时间线过滤提炼开放未来方向",
        "点开『未来方向』，系统对照后续年份进展筛掉旧问题，提炼出五个开放方向与实验假设，可直接送去写作。",
        "seg_20_02.png",
        "seg_20_03.png",
        0.18,
        (1465, 150),
        (1579, 150),
    ),
    # ==================== 第六幕：科研写作全流程工作坊与闭环总结 ====================
    BeatSpec(
        41,
        "第六幕 · 科研写作工作坊",
        "选题灵感构思与评估入口",
        "进入写作阶段。打开『选题灵感』，输入想法或点选示例方向，系统可从审稿视角做四维诊断、规划实验蓝图并匹配真实文献。",
        "seg_21_01.png",
        "seg_21_02.png",
        0.38,
        (126, 412),
        (403, 308),
    ),
    BeatSpec(
        42,
        "第六幕 · 科研写作工作坊",
        "实名核验生成六节论文大纲",
        "针对大模型爱编假引用的痛点，在『论文大纲』点击推荐卡片的『一键生成』。先查库内证据再外部实名核验，产出六节框架、三条实验主张与七篇真实引用，支持导出 Overleaf 包。",
        "seg_21_03.png",
        "live_outline_result.png",
        0.36,
        (126, 472),
        (745, 586),
    ),
    BeatSpec(
        43,
        "第六幕 · 科研写作工作坊",
        "自然语言一键生成架构图",
        "画方法架构图往往很费时间。来到『架构绘图』点击生成，左侧实时给出可改的 Mermaid 源码，右侧渲染高清矢量框架图，还能对话微调。",
        "seg_22_02.png",
        "seg_22_03.png",
        0.32,
        (126, 507),
        (1741, 134),
    ),
    BeatSpec(
        44,
        "第六幕 · 科研写作工作坊",
        "CSV 一键生成 3D 雷达图与图注",
        "跑完实验数据，进入『数据图表』选择『3D 雷达』并点击『生成图表与图注』，沙箱几秒输出立体雷达图、矢量 SVG、中英文图注与三线表。",
        "seg_23_01.png",
        "seg_23_02.png",
        0.36,
        (487, 135),
        (1814, 99),
    ),
    BeatSpec(
        45,
        "第六幕 · 科研写作工作坊",
        "同步导出 TikZ 与 Mermaid 源码",
        "点击右侧『TikZ』和『Mermaid 图表』页签，同一份数据同步产出 Overleaf 可编译 TikZ 代码与在线可视化图表，大幅节省排版时间。",
        "seg_23_03.png",
        "seg_23_04.png",
        0.42,
        (1290, 675),
        (1425, 675),
    ),
    BeatSpec(
        46,
        "第六幕 · 科研写作工作坊",
        "保公式学术润色与闭环总结",
        "普通翻译常会弄乱公式和引用编号。在『学术润色』点击『一键学术英译』，右边给出地道英文表达的同时，自动核验三个公式和两处引用原样锁定。至此完成全流程演示，感谢各位评委老师审阅！",
        "seg_24_01.png",
        "seg_24_02.png",
        0.34,
        (999, 160),
        (1820, 99),
        overlay_finale=True,
    ),
]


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
        return 6.0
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


def verify_all_beats_gates() -> None:
    """双重硬门禁：100% 视觉差异检查 + 易错多音字/匿名敏感词检查。"""
    bad_speech_re = re.compile(r"(重排|去重|调宽窄|着色|逐行|压扁|畸变|李嘉成|重庆科技|cqust)", re.IGNORECASE)
    for b in BEATS:
        spoken = b.tts_text or b.narration
        m = bad_speech_re.findall(spoken)
        assert not m, f"Beat {b.idx} ({b.title}) contains forbidden/polyphone-risk term {m}: {spoken}"

        p1 = SHOTS_DIR / b.img_before
        p2 = SHOTS_DIR / b.img_after
        assert p1.exists(), f"Beat {b.idx}: missing {p1}"
        assert p2.exists(), f"Beat {b.idx}: missing {p2}"
        if b.switch_at > 0 and not b.overlay_arch:
            a1 = np.asarray(Image.open(p1).convert("RGB").resize((320, 180)), dtype=np.int16)
            a2 = np.asarray(Image.open(p2).convert("RGB").resize((320, 180)), dtype=np.int16)
            mad = float(np.abs(a1 - a2).mean())
            assert mad >= 0.8, f"Beat {b.idx} ({b.title}) appears STATIC! diff={mad:.2f}"
    print(f"[Gate] 全部 {len(BEATS)} 个节拍视觉差异 + 多音字读音 + 匿名门禁全部通过！")


async def _synth_all() -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(6)

    async def _one(b: BeatSpec) -> None:
        spoken = b.tts_text or b.narration
        digest = hashlib.sha1(spoken.encode("utf-8")).hexdigest()[:8]
        mp3 = AUDIO_DIR / f"beat_{b.idx:02d}_{digest}.mp3"
        b.audio_path = mp3
        if not mp3.exists() or mp3.stat().st_size < 1000:
            async with sem:
                for attempt in range(3):
                    try:
                        comm = edge_tts.Communicate(spoken, VOICE, rate=VOICE_RATE)
                        await comm.save(str(mp3))
                        if mp3.exists() and mp3.stat().st_size >= 1000:
                            break
                    except Exception:
                        if attempt == 2:
                            raise
                        await asyncio.sleep(1.0)
        b.speech_dur = probe_duration(mp3)

    await asyncio.gather(*[_one(b) for b in BEATS])


def prepare_all_audio() -> None:
    asyncio.run(_synth_all())

    raw_speech_total = sum(b.speech_dur for b in BEATS)
    pause_each = 0.28
    # 充分利用 8 分钟空间讲透所有亮点，同时严格控制在 <= 474s（7 分 54 秒）且 atempo 自然不失真
    max_speech_budget = 472.0 - pause_each * (len(BEATS) - 1) - 2.0
    min_speech_budget = 440.0 - pause_each * (len(BEATS) - 1) - 2.0
    if raw_speech_total > max_speech_budget:
        atempo = min(1.16, raw_speech_total / max_speech_budget)
    elif raw_speech_total < min_speech_budget:
        atempo = max(0.95, raw_speech_total / min_speech_budget)
    else:
        atempo = 1.0

    for b in BEATS:
        adj_speech = b.speech_dur / atempo
        b.speech_dur = adj_speech
        extra_tail = 2.0 if b.overlay_finale else pause_each
        raw_dur = adj_speech + extra_tail
        frames = max(round(raw_dur * FPS), math.ceil(adj_speech * FPS) + 4)
        b.total_dur = frames / FPS
        b.clauses = split_clauses(b.narration, b.speech_dur)

        padded = AUDIO_DIR / f"beat_{b.idx:02d}_pad.wav"
        b.padded_audio_path = padded
        subprocess.run(
            [
                FFMPEG,
                "-y",
                "-i",
                str(b.audio_path),
                "-af",
                f"atempo={atempo:.4f},apad=whole_dur={b.total_dur:.3f}",
                "-t",
                f"{b.total_dur:.3f}",
                "-ar",
                "44100",
                "-ac",
                "2",
                str(padded),
            ],
            capture_output=True,
            check=True,
        )

    final_total = sum(b.total_dur for b in BEATS)
    assert final_total < 478.0, f"Video duration {final_total:.1f}s exceeds safe 7:58 ceiling!"
    print(
        f"[TTS] {len(BEATS)} 个原子节拍配音就绪: 原始 {raw_speech_total:.1f}s "
        f"(atempo={atempo:.2f}) -> 总时长 {final_total:.1f}s ({final_total / 60:.2f} 分钟)"
    )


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
        ("透明可控的多智能体底座", "任务规划与动态重规划 · 12 项工具协同 · 五层安全护栏防编造 · 三页签全链路审计"),
        ("专题隔离 · 重复比对与多模态解析", "一文多组删组不删文 · v1/v7 红绿差异与代码复现评分 · 扫描件 OCR 与 541 页长书秒开"),
        ("精准溯源问答与双语联动精读", "展开原文证据与推理轨迹 · 点击锚点直跳 PDF 高亮 · 拖拽分栏同步跟滚与引用一键往返"),
        ("图谱洞察与科研写作一条龙", "三布局年份色图谱与开放未来方向 · 实名校验论文大纲 / 架构图 / 3D雷达与TikZ / 保公式润色"),
    ]
    y = 295
    for head, body in cards:
        draw.rounded_rectangle((240, y, W - 240, y + 118), radius=14, fill=(30, 48, 86, 235), outline=(96, 165, 250, 200), width=2)
        draw.text((270, y + 18), f"◆  {head}", font=fonts["hero_lg"], fill=(250, 204, 21, 255))
        draw.text((270, y + 64), body, font=fonts["hero_md"], fill=(226, 232, 240, 255))
        y += 136

    draw.text((240, 860), "开源仓库：https://github.com/liuchengfeng116-dev/scholar-agent      感谢各位评委老师审阅！", font=fonts["hero_md"], fill=(148, 163, 184, 255))
    return canvas.convert("RGB")


def compose_frame(
    bg_rgb: Image.Image,
    beat: BeatSpec,
    clause_text: str,
    global_progress: float,
    cursor_xy: tuple[int, int],
    click_ripple: float,
    fonts: dict[str, ImageFont.FreeTypeFont],
) -> bytes:
    img = bg_rgb.copy().convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    draw.rectangle((0, 0, W, 5), fill=(30, 41, 59, 200))
    prog_w = max(8, int(W * min(1.0, max(0.0, global_progress))))
    draw.rectangle((0, 0, prog_w, 5), fill=(56, 189, 248, 255))

    pill_text = f"{beat.act_title}   |   {beat.title}"
    tw = int(draw.textlength(pill_text, font=fonts["badge"]))
    px1 = (W - (tw + 44)) // 2
    px2 = px1 + tw + 44
    draw.rounded_rectangle((px1, 10, px2, 48), radius=19, fill=(15, 23, 42, 220), outline=(56, 189, 248, 200), width=2)
    draw.text((px1 + 22, 16), pill_text, font=fonts["badge"], fill=(248, 250, 252, 255))

    cx, cy = cursor_xy
    if 0.0 < click_ripple < 1.0:
        r_rad = int(10 + 24 * click_ripple)
        alpha = int(145 * (1.0 - click_ripple))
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

    return Image.alpha_composite(img, overlay).convert("RGB").tobytes()


def encode_full_video() -> None:
    OUT_VIDEO.parent.mkdir(parents=True, exist_ok=True)
    fonts = _load_fonts()

    concat_list = WORK_DIR / "audio_concat_v7.txt"
    concat_lines = [f"file '{b.padded_audio_path.as_posix()}'" for b in BEATS if b.padded_audio_path]
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")
    merged_audio = WORK_DIR / "merged_audio_v7.m4a"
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

    total_video_dur = sum(b.total_dur for b in BEATS)
    total_frames_all = round(total_video_dur * FPS)
    print(f"[Encode] 开始合成 1080p 精修视频: 总帧数 {total_frames_all} ({total_video_dur:.1f}s @ {FPS}fps)...")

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

    img_cache: dict[str, Image.Image] = {}

    def load_rgb(name: str) -> Image.Image:
        if name not in img_cache:
            img_cache[name] = Image.open(SHOTS_DIR / name).convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
        return img_cache[name]

    written_frames = 0
    glide_frames = 10
    fade_frames = 6

    for b in BEATS:
        im_before = load_rgb(b.img_before)
        im_after = load_rgb(b.img_after)
        if b.overlay_arch:
            im_after = make_arch_overlay_image(im_after, fonts)
        im_finale = make_finale_overlay_image(im_after, fonts) if b.overlay_finale else None

        beat_frames = round(b.total_dur * FPS)
        speech_frames = round(b.speech_dur * FPS)
        switch_f = max(0, min(speech_frames - fade_frames - 2, round(speech_frames * b.switch_at)))
        glide_start = max(0, switch_f - glide_frames)
        finale_start = max(switch_f + fade_frames + 10, speech_frames - round(2.2 * FPS)) if b.overlay_finale else beat_frames + 10

        steady_cache: dict[tuple[str, int], bytes] = {}
        same_img = (b.img_before == b.img_after) and (not b.overlay_arch)

        for f in range(beat_frames):
            t_sec = f / FPS
            global_prog = (written_frames + f) / max(1, total_frames_all)

            clause_idx = -1
            clause_str = ""
            for ci, (ctext, c_start, c_end) in enumerate(b.clauses):
                if c_start <= t_sec <= c_end + 0.12:
                    clause_idx = ci
                    clause_str = ctext
                    break

            if im_finale is not None and f >= finale_start:
                if f < finale_start + fade_frames:
                    u = (f - finale_start) / max(1, fade_frames - 1)
                    ease = 1.0 - (1.0 - u) ** 3
                    blended = Image.blend(im_after, im_finale, ease)
                    buf = compose_frame(blended, b, clause_str, global_prog, (960, 540), 0.0, fonts)
                else:
                    ck = ("FINALE", clause_idx)
                    if ck not in steady_cache:
                        steady_cache[ck] = compose_frame(im_finale, b, clause_str, global_prog, (960, 540), 0.0, fonts)
                    buf = steady_cache[ck]
            elif same_img or b.switch_at <= 0.0:
                if f < glide_frames:
                    u = f / max(1, glide_frames - 1)
                    ease = 1.0 - (1.0 - u) ** 3
                    cx = int(b.cursor_from[0] + (b.cursor_to[0] - b.cursor_from[0]) * ease)
                    cy = int(b.cursor_from[1] + (b.cursor_to[1] - b.cursor_from[1]) * ease)
                    buf = compose_frame(im_after, b, clause_str, global_prog, (cx, cy), 0.0, fonts)
                else:
                    ck = ("AFTER", clause_idx)
                    if ck not in steady_cache:
                        steady_cache[ck] = compose_frame(im_after, b, clause_str, global_prog, b.cursor_to, 0.0, fonts)
                    buf = steady_cache[ck]
            elif f < glide_start:
                ck = ("BEFORE", clause_idx)
                if ck not in steady_cache:
                    steady_cache[ck] = compose_frame(im_before, b, clause_str, global_prog, b.cursor_from, 0.0, fonts)
                buf = steady_cache[ck]
            elif f < switch_f:
                u = (f - glide_start) / max(1, switch_f - glide_start)
                ease = 1.0 - (1.0 - u) ** 3
                cx = int(b.cursor_from[0] + (b.cursor_to[0] - b.cursor_from[0]) * ease)
                cy = int(b.cursor_from[1] + (b.cursor_to[1] - b.cursor_from[1]) * ease)
                buf = compose_frame(im_before, b, clause_str, global_prog, (cx, cy), 0.0, fonts)
            elif f < switch_f + fade_frames:
                u = (f - switch_f) / max(1, fade_frames - 1)
                ease = 1.0 - (1.0 - u) ** 3
                blended = Image.blend(im_before, im_after, ease)
                buf = compose_frame(blended, b, clause_str, global_prog, b.cursor_to, u, fonts)
            else:
                ck = ("AFTER", clause_idx)
                if ck not in steady_cache:
                    steady_cache[ck] = compose_frame(im_after, b, clause_str, global_prog, b.cursor_to, 0.0, fonts)
                buf = steady_cache[ck]

            proc.stdin.write(buf)

        written_frames += beat_frames

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"FFmpeg 编码失败，退出码: {ret}")

    final_dur = probe_duration(OUT_VIDEO)
    size_mb = OUT_VIDEO.stat().st_size / (1024 * 1024)
    print(f"[Done] 演示视频生成成功: {OUT_VIDEO} | 时长: {final_dur:.1f}s ({final_dur / 60:.2f} 分钟) | 大小: {size_mb:.2f} MB")


def main() -> None:
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    verify_all_beats_gates()
    prepare_all_audio()
    encode_full_video()


if __name__ == "__main__":
    main()
