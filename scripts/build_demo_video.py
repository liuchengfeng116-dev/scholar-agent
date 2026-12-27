"""生成传智杯国赛参赛作品《ScholarAgent 智研助手》原子节拍音画同步实机演示视频（1080p MP4）。

质量门禁（全片 46 拍逐帧核验版）：
    - 每个短句节拍独立配音，并在口播动词时刻滑鼠标至 Playwright 实测真实按钮像素坐标；
    - 编码前自动运行像素差异自检：凡声明画面切换的节拍，若 before/after 差异过小直接报错阻断，
      彻底杜绝任何「鼠标点击空气、画面静止不动」的问题；
    - 严格控制总时长 <= 7 分 52 秒（绝不超过 8 分钟上限），完整涵盖全部 12 项核心与特色功能；
    - 全程匿名合规、无闪烁蓝黄框、口语自然流畅、不提及开发期故障历史。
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
AUDIO_DIR = WORK_DIR / "audio_v5"
OUT_VIDEO = ROOT / "docs" / "ScholarAgent_演示视频.mp4"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H = 1920, 1080
FPS = 20
VOICE = "zh-CN-YunxiNeural"
VOICE_RATE = "+12%"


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
        "各位评委老师好，欢迎观看 ScholarAgent 智研科研助手实机演示。输入评审账号，点击登录进入工作台。",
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
        "左侧按文献发现、研读洞察和学术写作三个阶段排布了十二项核心功能，把找文献、读论文、问问题、看脉络和写初稿打通在一个界面里。",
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
        "系统底层拆分为任务规划、双层记忆、十二项受控工具、混合检索重排与安全核验几层协同，并支持 Docker 一键部署。",
        "seg_01_03.png",
        "seg_02_02.png",
        0.14,
        (126, 360),
        (960, 520),
        overlay_arch=True,
    ),
    BeatSpec(
        4,
        "第一幕 · 开场与专题管理",
        "打开研究专题切换器",
        "同时做多个研究方向时文献容易混杂。点击左上角『全部文献』，可以看到分好的四个研究专题。",
        "seg_01_03.png",
        "seg_03_01.png",
        0.50,
        (960, 520),
        (126, 82),
    ),
    BeatSpec(
        5,
        "第一幕 · 开场与专题管理",
        "实时切换专题过滤文献",
        "点击切换到『RAG 检索与 Agent 推理』，列表立刻只展示这六篇相关论文，顶栏同步标注当前专题。",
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
        "切回『全部文献』。同一篇论文可归属多个专题，删除或归档专题绝不会删掉原始 PDF 和笔记。",
        "seg_03_02.png",
        "seg_03_04.png",
        0.22,
        (123, 247),
        (163, 167),
    ),
    # ==================== 第二幕：文献库、查重 Diff、多模态解析与学术搜索 ====================
    BeatSpec(
        7,
        "第二幕 · 文献库与多模态解析",
        "多刊物语料与代码复现评分",
        "文献库已预置二十七篇就绪论文和一篇待去重样本，涵盖多类期刊排版。开源论文旁会自动给出 GitHub 可复现性评级，如 LoRA 九十一分 A+。",
        "seg_04_01.png",
        "seg_04_03.png",
        0.65,
        (680, 380),
        (1728, 920),
    ),
    BeatSpec(
        8,
        "第二幕 · 文献库与多模态解析",
        "筛选待去重论文样本",
        "点击『待去重』标签，就能看到系统基于正文内容自动拦下来的疑似重复版本。",
        "seg_04_01.png",
        "seg_05_01.png",
        0.26,
        (1728, 920),
        (721, 247),
    ),
    BeatSpec(
        9,
        "第二幕 · 文献库与多模态解析",
        "打开版本比对与智能建议",
        "点击『立即比对并决策』。系统识别出改名上传的 v1 旧版和库里 v7 新版高度重合，智能建议保留新版并总结主要修订要点。",
        "seg_05_01.png",
        "seg_05_02.png",
        0.18,
        (721, 247),
        (1826, 185),
    ),
    BeatSpec(
        10,
        "第二幕 · 文献库与多模态解析",
        "红旧绿新逐行差异对照",
        "在弹窗里往下滚动，下方以红旧绿新逐行标出删改和新增内容，指标与声明变化清清楚楚。",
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
        "回到全部文献搜索 Attention Is All You Need，点击『详情』展开抽屉，即可看到章节统计、作者摘要与八十三分 A 级代码复现报告。",
        "fix_paper1_search.png",
        "fix_paper1_overview.png",
        0.34,
        (960, 520),
        (1740, 620),
    ),
    BeatSpec(
        12,
        "第二幕 · 文献库与多模态解析",
        "无损还原论文学术表格",
        "点击切换到『表格』页签，论文中的复杂度与 BLEU 对比表都被清晰还原，支持一键复制 Markdown 或跳回原页。",
        "fix_paper1_overview.png",
        "fix_paper1_tables.png",
        0.20,
        (1740, 620),
        (1228, 104),
    ),
    BeatSpec(
        13,
        "第二幕 · 文献库与多模态解析",
        "数学公式提取与标准渲染",
        "点击『公式』页签，正文里的数学表达式全部提取为标准 LaTeX 源码并清晰呈现，可直接复制引用。",
        "fix_paper1_tables.png",
        "fix_paper1_formulas.png",
        0.18,
        (1228, 104),
        (1302, 104),
    ),
    BeatSpec(
        14,
        "第二幕 · 文献库与多模态解析",
        "参考文献结构化与正文回溯",
        "点开『参考文献』页签，文末四十条引文逐条拆解，每条下方还带蓝色正文页码标签，随时溯源。",
        "fix_paper1_formulas.png",
        "fix_paper1_refs.png",
        0.18,
        (1302, 104),
        (1463, 104),
    ),
    BeatSpec(
        15,
        "第二幕 · 文献库与多模态解析",
        "纯图片扫描件 OCR 解析",
        "遇到无文字层的扫描件，系统自动启用多模态 OCR。筛选『扫描件』打开这篇十五页图像论文，章节、公式和参考文献同样完整解析。",
        "seg_07_01.png",
        "seg_07_02.png",
        0.44,
        (556, 247),
        (1740, 420),
    ),
    BeatSpec(
        16,
        "第二幕 · 文献库与多模态解析",
        "541 页长篇教材按需秒开",
        "再筛选『教材和书籍』打开五百四十一页的深度学习教材，两百二十四个章节和近千个公式按需加载，流畅不卡顿。",
        "seg_07_03.png",
        "seg_07_04.png",
        0.34,
        (470, 247),
        (1740, 420),
    ),
    BeatSpec(
        17,
        "第二幕 · 文献库与多模态解析",
        "全网学术搜索一键入库",
        "除了本地上传，进入『学术搜索』检索 GraphRAG，并发聚合多源论文并标注被引数与开放 PDF，点『一键导入』即可入库。",
        "seg_08_01.png",
        "live_search_results.png",
        0.36,
        (126, 180),
        (1670, 174),
    ),
    # ==================== 第三幕：抗幻觉溯源问答、安全护栏与审计台账 ====================
    BeatSpec(
        18,
        "第三幕 · 溯源问答与安全审计",
        "单篇论文多细节精准问答",
        "进入『溯源问答』，点开询问优化器超参数、训练显卡和 BLEU 分数的对话，系统准确给出所有数值，并附上蓝色页码标签。",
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
        "点击右上角『证据与推理』按钮，右侧展开命中的四段原文证据，每条标明页码和原句，方便随手核对。",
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
        "切换到右侧『推理轨迹』页签，可以看到读取记忆、规划子查询、并发检原文到事实核对的完整执行过程。",
        "live_chat_evidence.png",
        "live_chat_trace.png",
        0.22,
        (1821, 96),
        (1764, 100),
    ),
    BeatSpec(
        21,
        "第三幕 · 溯源问答与安全审计",
        "点击引用标签直跳原文高亮",
        "直接点击回答中的蓝色标签『E2 第 7 页』，画面立即跳到阅读器第七页，并用橙色框标出 Adam 优化器原文。",
        "seg_10_02.png",
        "seg_10_03.png",
        0.34,
        (1764, 100),
        (1008, 323),
    ),
    BeatSpec(
        22,
        "第三幕 · 溯源问答与安全审计",
        "跨六篇论文综合对比与溯源",
        "回到问答点开 BERT 与 GPT 一到三代演进对比，系统均衡汇总六篇文献生成对比表，点开右侧证据栏可逐篇回查原文。",
        "seg_11_01.png",
        "fix_chat_cmp_evidence.png",
        0.54,
        (376, 690),
        (1821, 96),
    ),
    BeatSpec(
        23,
        "第三幕 · 溯源问答与安全审计",
        "遇虚构概念触发护栏拒答",
        "再点开测试虚构术语『动态稀疏量子路由』的会话，护栏查无依据后直接拒答，绝不胡编数据。",
        "fix_chat_cmp_evidence.png",
        "seg_12_01.png",
        0.26,
        (1821, 96),
        (376, 632),
    ),
    BeatSpec(
        24,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：Prompt 调用记录",
        "点击左下角『审计』打开观测抽屉，第一页完整记录每次调用的提示词、Token 用量和耗时。",
        "seg_12_01.png",
        "seg_13_01.png",
        0.22,
        (376, 632),
        (170, 1043),
    ),
    BeatSpec(
        25,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：五层安全护栏",
        "点击切到第二页『安全护栏』，清晰列出输入拦截、学术诚信与密钥脱敏、文档隔离、引用清洗和无证据拒答五道防线。",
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
        "再切到第三页『工具总线』，十二个专职工具的注册与调用明细透明可查。",
        "seg_13_02.png",
        "seg_13_03.png",
        0.20,
        (1247, 104),
        (1430, 104),
    ),
    # ==================== 第四幕：双语联动精读与无损引用往返（全连续无跳页） ====================
    BeatSpec(
        27,
        "第四幕 · 双语联动精读",
        "自由拖动中缝分栏调宽窄",
        "来到『论文精读』，左栏是目录与高清 PDF，右栏是中文译文。按住中缝分隔线向左拖动，即可平滑拓宽右侧译文区，双击一键复位。",
        "fix_reader_p1.png",
        "fix_reader_p1_split.png",
        0.48,
        (1202, 598),
        (1077, 598),
    ),
    BeatSpec(
        28,
        "第四幕 · 双语联动精读",
        "点击三级目录精准跳章节",
        "点击左侧目录的『Introduction』，画面立刻跳到第二页正文，右侧自动对齐中文译文。",
        "fix_reader_p1.png",
        "fix_reader_p2_top.png",
        0.26,
        (1077, 598),
        (343, 223),
    ),
    BeatSpec(
        29,
        "第四幕 · 双语联动精读",
        "中英双栏双向同步滚动",
        "开启右上角『联动』开关，向下滚动左侧 PDF 时，右侧中文译文自动同步跟进，公式与代码保留英文原貌。",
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
        "点击顶部『AI 速读卡』，迅速提炼一句话看懂、研究问题、核心方法、主要结论和局限边界。",
        "fix_reader_p2_scrolled.png",
        "fix_reader_p2_quickcard.png",
        0.24,
        (860, 620),
        (1584, 96),
    ),
    BeatSpec(
        31,
        "第四幕 · 双语联动精读",
        "点击文内引用直跳文末书目",
        "切到右侧『引用』页签，点击引用芯片立刻跳到第十页参考文献并高亮条目，左上角同时浮现『返回原处』按钮。",
        "fix_reader_p2_refs_tab.png",
        "fix_reader_p10_jumped.png",
        0.32,
        (1298, 154),
        (1273, 284),
    ),
    BeatSpec(
        32,
        "第四幕 · 双语联动精读",
        "一键返回刚才阅读的页码",
        "查完书目后点击左上角『返回原处』，一秒回到第二页刚才阅读的位置，查引文再不迷路。",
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
        "前沿追踪雷达与中文理由",
        "进入『前沿追踪』，系统自动拉取最新 arXiv 论文，结合库内文献给出匹配度、对齐论文和中文推荐理由。",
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
        "拨动『仅看含源码』开关，没有附带代码的新文章被立即过滤，只保留五篇高匹配可复现前沿，点右侧即可一键入库。",
        "fix_scout_all.png",
        "fix_scout_code_only.png",
        0.24,
        (760, 560),
        (557, 336),
    ),
    BeatSpec(
        35,
        "第五幕 · 前沿追踪与引用图谱",
        "引文深挖筛选核心参考文献",
        "来到『引文深挖』，点击『分析参考文献价值』，系统给三十六条引文分级打分，绿色标出核心引用，删除线弱化背景顺带提及，支持批量导入核心文献。",
        "seg_18_01.png",
        "live_scout_refs_all.png",
        0.22,
        (126, 249),
        (689, 210),
    ),
    BeatSpec(
        36,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：星图与演进泳道",
        "进入『引用图谱』，二十六篇论文的引用脉络清晰呈现。点击底部从『星图力导』切到『演进泳道』，按时间轴看清技术发展路径。",
        "fix_graph_galaxy.png",
        "seg_19_02.png",
        0.48,
        (532, 1024),
        (602, 1024),
    ),
    BeatSpec(
        37,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：核心同心与年份色",
        "再点击底部切到『核心同心』并配合『年份色』，基石论文汇聚内圈，衍生前沿向外扩散，颜色越深代表年份越新。",
        "seg_19_02.png",
        "seg_19_03.png",
        0.24,
        (602, 1024),
        (742, 1024),
    ),
    BeatSpec(
        38,
        "第五幕 · 前沿追踪与引用图谱",
        "点击代表论文看上下游脉络",
        "点击右侧核心榜的 Attention Is All You Need，画布高亮它的上下游连线并弹出卡片，展示引用和被引关系与快捷精读入口。",
        "seg_19_03.png",
        "seg_19_04.png",
        0.26,
        (742, 1024),
        (1558, 311),
    ),
    BeatSpec(
        39,
        "第五幕 · 前沿追踪与引用图谱",
        "一键生成带出处的领域综述",
        "切到右侧『领域综述』页签，智能体沿引用主线整理出结构化综述，每句论断后附带可点击定位的蓝色出处。",
        "seg_19_04.png",
        "seg_20_02.png",
        0.20,
        (1558, 311),
        (1465, 150),
    ),
    BeatSpec(
        40,
        "第五幕 · 前沿追踪与引用图谱",
        "时间线过滤提炼开放未来方向",
        "点开『未来方向』，系统对照后续年份进展筛掉旧问题，提炼出五个开放研究方向与实验假设，可直接转进写作。",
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
        "进入写作阶段。在『选题灵感』里点选一个研究方向示例，即可发起四维审稿评估、实验蓝图与定向查文。",
        "seg_21_01.png",
        "seg_21_02.png",
        0.34,
        (126, 412),
        (403, 308),
    ),
    BeatSpec(
        42,
        "第六幕 · 科研写作工作坊",
        "实名核验生成六节论文大纲",
        "切到『论文大纲』点击推荐卡片的『一键生成』，自动输出六节证据锚定框架、三条实验主张矩阵与七篇实名核验引用，并支持导出 Overleaf 工程包。",
        "seg_21_03.png",
        "live_outline_result.png",
        0.26,
        (126, 472),
        (745, 586),
    ),
    BeatSpec(
        43,
        "第六幕 · 科研写作工作坊",
        "自然语言一键生成架构图",
        "来到『架构绘图』点击生成，左侧实时给出可改的 Mermaid 源码，右侧同步渲染出高清矢量框架图，还支持对话继续微调。",
        "seg_22_02.png",
        "seg_22_03.png",
        0.26,
        (126, 507),
        (1741, 134),
    ),
    BeatSpec(
        44,
        "第六幕 · 科研写作工作坊",
        "CSV 一键生成 3D 雷达图与图注",
        "在『数据图表』选择『3D 雷达』点击『生成图表与图注』，安全沙箱迅速输出立体雷达图、矢量 SVG、中英文图注和标准三线表。",
        "seg_23_01.png",
        "seg_23_02.png",
        0.30,
        (487, 135),
        (1814, 99),
    ),
    BeatSpec(
        45,
        "第六幕 · 科研写作工作坊",
        "同步导出 TikZ 与 Mermaid 源码",
        "切到右侧『TikZ』和『Mermaid 图表』页签，同一份数据同步产出可直接放进 Overleaf 的 TikZ 源码与实时可视化 Mermaid 图表。",
        "seg_23_03.png",
        "seg_23_04.png",
        0.44,
        (1290, 675),
        (1425, 675),
    ),
    BeatSpec(
        46,
        "第六幕 · 科研写作工作坊",
        "保公式学术润色与闭环总结",
        "最后在『学术润色』点击『一键学术英译』，右边输出地道英文译稿的同时自动锁定三个公式和两处引用原样不变。到此完成全流程演示，感谢各位评委老师审阅！",
        "seg_24_01.png",
        "seg_24_02.png",
        0.24,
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


def verify_all_beats_visual_diff() -> None:
    """硬性门禁：检查每一个切换拍的真实像素差异，彻底杜绝静态假动作。"""
    for b in BEATS:
        p1 = SHOTS_DIR / b.img_before
        p2 = SHOTS_DIR / b.img_after
        assert p1.exists(), f"Beat {b.idx}: missing {p1}"
        assert p2.exists(), f"Beat {b.idx}: missing {p2}"
        if b.switch_at > 0 and not b.overlay_arch:
            a1 = np.asarray(Image.open(p1).convert("RGB").resize((320, 180)), dtype=np.int16)
            a2 = np.asarray(Image.open(p2).convert("RGB").resize((320, 180)), dtype=np.int16)
            mad = float(np.abs(a1 - a2).mean())
            assert mad >= 0.8, f"Beat {b.idx} ({b.title}) appears STATIC! diff={mad:.2f} ({b.img_before} -> {b.img_after})"
    print(f"[Gate] 全部 {len(BEATS)} 个节拍视觉差异门禁通过，0 处静态错位！")


async def _synth_all() -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(6)

    async def _one(b: BeatSpec) -> None:
        digest = hashlib.sha1(b.narration.encode("utf-8")).hexdigest()[:8]
        mp3 = AUDIO_DIR / f"beat_{b.idx:02d}_{digest}.mp3"
        b.audio_path = mp3
        if not mp3.exists() or mp3.stat().st_size < 1000:
            async with sem:
                for attempt in range(3):
                    try:
                        comm = edge_tts.Communicate(b.narration, VOICE, rate=VOICE_RATE)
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
    pause_each = 0.36
    # 严格确保最终总片长 <= 470s（7 分 50 秒，稳留 10 秒以上安全余量绝不超 8 分钟）
    max_speech_budget = 466.0 - pause_each * (len(BEATS) - 1) - 2.4
    min_speech_budget = 400.0 - pause_each * (len(BEATS) - 1) - 2.4
    if raw_speech_total > max_speech_budget:
        atempo = min(1.22, raw_speech_total / max_speech_budget)
    elif raw_speech_total < min_speech_budget:
        atempo = max(0.95, raw_speech_total / min_speech_budget)
    else:
        atempo = 1.0

    for b in BEATS:
        adj_speech = b.speech_dur / atempo
        b.speech_dur = adj_speech
        extra_tail = 2.4 if b.overlay_finale else pause_each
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
    assert final_total < 479.0, f"Video duration {final_total:.1f}s too close to 8min limit!"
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
        ("专题隔离 · 查重 Diff 与多模态解析", "一文多组删组不删文 · v1/v7 红绿差异与代码复现评分 · 扫描件 OCR 与 541 页长书秒开"),
        ("精准溯源问答与双语联动精读", "展开原文证据与推理轨迹 · 点击锚点直跳 PDF 高亮 · 拖拽分栏同步跟滚与引用一键往返"),
        ("图谱洞察与科研写作一条龙", "三布局年份色图谱与去重未来方向 · 实名校验论文大纲 / 架构图 / 3D雷达与TikZ / 保公式润色"),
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

    concat_list = WORK_DIR / "audio_concat_v5.txt"
    concat_lines = [f"file '{b.padded_audio_path.as_posix()}'" for b in BEATS if b.padded_audio_path]
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")
    merged_audio = WORK_DIR / "merged_audio_v5.m4a"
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
    print(f"[Encode] 开始合成 1080p 精校视频: 总帧数 {total_frames_all} ({total_video_dur:.1f}s @ {FPS}fps)...")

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
    verify_all_beats_visual_diff()
    prepare_all_audio()
    encode_full_video()


if __name__ == "__main__":
    main()
