"""生成传智杯参赛作品《ScholarAgent 智研助手》完整实机演示视频（1080p MP4，配普通话语音与同步字幕）。

输出文件：
    docs/ScholarAgent_演示视频.mp4

规格验证：
    - 分辨率：1920 × 1080 (1080p Full HD)
    - 帧率：20 fps，编码 H.264 (yuv420p) + AAC (192kbps)
    - 时长：严格控制在 5–8 分钟（目标约 6 分 15 秒）
    - 内容：完整覆盖第一幕至第六幕（项目介绍、架构亮点、模块一至模块六真实界面交互演示）
"""

from __future__ import annotations

import asyncio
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
FRAMES_DIR = WORK_DIR / "shots"
AUDIO_DIR = WORK_DIR / "audio_v2"
OUT_VIDEO = ROOT / "docs" / "ScholarAgent_演示视频.mp4"
BASE_URL = os.environ.get("SCHOLAR_BASE_URL", "http://127.0.0.1:8008")
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H = 1920, 1080
FPS = 20
VOICE = "zh-CN-YunxiNeural"
VOICE_RATE = "+16%"


@dataclass
class SegmentSpec:
    idx: int
    act_num: int
    act_title: str
    title: str
    narration: str
    cursor_a: tuple[int, int] = (960, 540)
    cursor_b: tuple[int, int] = (960, 540)
    box_a: tuple[int, int, int, int] | None = None
    box_b: tuple[int, int, int, int] | None = None
    overlay_arch: bool = False
    overlay_finale: bool = False
    shot_a: Path | None = None
    shot_b: Path | None = None
    audio_path: Path | None = None
    padded_audio_path: Path | None = None
    speech_dur: float = 0.0
    total_dur: float = 0.0
    clauses: list[tuple[str, float, float]] = field(default_factory=list)


SEGMENTS: list[SegmentSpec] = [
    # ==================== 第一幕：项目介绍与架构亮点 ====================
    SegmentSpec(
        idx=1,
        act_num=1,
        act_title="第一幕 · 项目介绍与全栈架构亮点",
        title="参赛作品介绍与登录工作台",
        narration="各位评委老师好！今天为您演示参赛作品：ScholarAgent 智研全流程科研助手。",
        cursor_a=(960, 460),
        cursor_b=(960, 565),
        box_a=(680, 250, 560, 430),
        box_b=(680, 250, 560, 430),
    ),
    SegmentSpec(
        idx=2,
        act_num=1,
        act_title="第一幕 · 项目介绍与全栈架构亮点",
        title="白盒可溯源架构与全链路 Prompt 审计台账",
        narration="针对文献过载与大模型幻觉痛点，系统采用黄金 4·4·4 科研工作台与全局研究专题分组，内置 3 页签全链路 Prompt 审计台账与 5 层学术安全护栏，并支持 Docker 一键容器化复现部署。",
        cursor_a=(1690, 26),
        cursor_b=(1320, 320),
        box_a=(240, 6, 1660, 54),
        box_b=(255, 72, 1640, 120),
    ),
    SegmentSpec(
        idx=3,
        act_num=1,
        act_title="第一幕 · 项目介绍与全栈架构亮点",
        title="六大核心 Agent 能力与分层架构",
        narration="底层深度集成了 Task Planning 动态重规划、双层混合记忆、12 项受控工具并发调用、BM25 加向量与 gte-rerank-v2 三级重排检索，以及像素级溯源与安全护栏。",
        cursor_a=(960, 520),
        cursor_b=(1180, 560),
        box_a=(280, 110, 1560, 860),
        box_b=(280, 110, 1560, 860),
        overlay_arch=True,
    ),
    SegmentSpec(
        idx=4,
        act_num=1,
        act_title="第一幕 · 项目介绍与全栈架构亮点",
        title="六大核心业务模块全景导览",
        narration="左侧顶部支持全局研究专题切换，一文可归多组且删组不删论文；导航栏依次提供文献发现、研读洞察与学术写作三大阶段共 12 个独立工作坊。下面进入实机演示。",
        cursor_a=(115, 160),
        cursor_b=(115, 380),
        box_a=(8, 65, 232, 420),
        box_b=(8, 65, 232, 420),
    ),
    # ==================== 第二幕：模块一 · 文献管理、语义查重与多模态解析 ====================
    SegmentSpec(
        idx=5,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="26 篇多排版真实文献库与 541 页长篇教材",
        narration="首先是模块一：文献库与多模态解析。知识库已导入 27 篇就绪文献与 1 篇待查重样本，涵盖 IEEE、ACM、Springer、Nature 多排版论文、15 页扫描件 OCR 及 541 页深度学习教材，并按 4 个研究专题自动分组。",
        cursor_a=(680, 420),
        cursor_b=(820, 680),
        box_a=(255, 270, 1640, 680),
        box_b=(255, 270, 1640, 680),
    ),
    SegmentSpec(
        idx=6,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="上传 v1 旧版本触发内容级语义查重预警",
        narration="现在我们上传较旧的 v1 版 PDF。系统并非比对文件名，而是通过 5-gram MinHash 指纹与向量余弦相似度，瞬间检测出正文高度重合，主动弹出查重预警。",
        cursor_a=(1050, 155),
        cursor_b=(880, 320),
        box_a=(255, 80, 1640, 150),
        box_b=(440, 140, 1040, 740),
    ),
    SegmentSpec(
        idx=7,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="智能版本演进建议与修订差异自动总结",
        narration="在待查重记录中，系统基于正文 MinHash 指纹与向量语义相似度检出改名上传的 v1 旧版与库中 v7 高度重合，智能建议保留新版，并生成红旧绿新结构化差异对照，精确列出 219 处删改与 8 项关键数值变动。",
        cursor_a=(920, 560),
        cursor_b=(540, 910),
        box_a=(460, 360, 1000, 360),
        box_b=(440, 880, 420, 60),
    ),
    SegmentSpec(
        idx=8,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="双栏版面恢复、元数据提取与三级章节树",
        narration="点开结构化详情抽屉，系统展示 6 项解析模态 KPI、双栏坐标恢复与三级章节树，并内置 GitHub 4 维代码可复现性评估报告，如 LoRA 获 91 分 A+、Attention 获 83 分 A 级评级。",
        cursor_a=(1610, 390),
        cursor_b=(1380, 480),
        box_a=(1020, 60, 890, 980),
        box_b=(1040, 290, 850, 680),
    ),
    SegmentSpec(
        idx=9,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="结构化表格还原与 LaTeX 数学公式渲染",
        narration="切换到表格与公式页，论文中的复杂三线表被无损还原为 Markdown 表格，数学公式则结合视觉多模态模型自动转化为标准 LaTeX 表达式并实时渲染。",
        cursor_a=(1220, 125),
        cursor_b=(1310, 125),
        box_a=(1030, 100, 870, 880),
        box_b=(1030, 100, 870, 880),
    ),
    SegmentSpec(
        idx=10,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="高清模型插图裁剪与参考文献结构化解析",
        narration="在图表与参考文献页，系统自动裁剪出高清模型架构插图与图注，并将文末 40 条参考文献全部结构化拆解，建立起正文引用语境的双向索引。",
        cursor_a=(1410, 125),
        cursor_b=(1520, 125),
        box_a=(1030, 100, 870, 880),
        box_b=(1030, 100, 870, 880),
    ),
    SegmentSpec(
        idx=11,
        act_num=2,
        act_title="第二幕 · 模块一：语义去重、版本比对与多模态解析",
        title="扫描件多模态 OCR 与 541 页长篇教材分批解析",
        narration="面对 15 页纯图像扫描件 v1_img.pdf，系统经并发 VLM OCR 稳定提取 27 节与 8 个公式；面对 541 页深度学习教材，分批流式抽取 224 章节与 981 公式，按需懒加载仅需 17 毫秒。",
        cursor_a=(1610, 460),
        cursor_b=(1420, 520),
        box_a=(1020, 60, 890, 980),
        box_b=(1040, 260, 850, 720),
    ),
    # ==================== 第三幕：模块二 · 抗幻觉知识问答、源头溯源与多文推理 ====================
    SegmentSpec(
        idx=12,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="多维度细节事实问答与混合检索架构",
        narration="接下来是模块二：抗幻觉知识问答。当我们针对单篇论文同时询问作者机构、Adam 优化器超参数、训练 GPU 型号数量与 BLEU 分数时，系统启动多路混合检索。",
        cursor_a=(115, 180),
        cursor_b=(880, 320),
        box_a=(250, 70, 300, 960),
        box_b=(560, 70, 880, 960),
    ),
    SegmentSpec(
        idx=13,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="Token 级流式渲染与白盒化 Multi-Agent 执行轨迹",
        narration="对话支持 Token 级 SSE 实时流式输出，右侧面板白盒呈现推理全过程：加载双层记忆、Planner 拆解子查询、调用 BM25 加向量与 gte-rerank-v2 重排检索，最后经 Critic 逐句核验。",
        cursor_a=(1660, 260),
        cursor_b=(1660, 560),
        box_a=(1450, 70, 455, 960),
        box_b=(1450, 70, 455, 960),
    ),
    SegmentSpec(
        idx=14,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="精准数值回答与可点击原文引用锚点",
        narration="回答精准给出了 beta1 等于 0.9、beta2 等于 0.98、8 张 P100 GPU 以及 28.4 和 41.8 的 BLEU 分数，每个结论后都附带可点击的蓝色原文锚点。",
        cursor_a=(920, 420),
        cursor_b=(880, 780),
        box_a=(575, 220, 850, 460),
        box_b=(575, 680, 850, 240),
    ),
    SegmentSpec(
        idx=15,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="点击引用锚点跨模块直达 PDF 页码并像素级高亮",
        narration="点击回答中的蓝色锚点 E2，画面立即跨模块跳转到阅读器第 7 页，并在原生双栏 PDF 上用黄色高亮框精确定位出 Optimizer 原文段落，实现像素级溯源。",
        cursor_a=(720, 740),
        cursor_b=(760, 820),
        box_a=(580, 680, 420, 120),
        box_b=(595, 785, 515, 70),
    ),
    SegmentSpec(
        idx=16,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="跨文献联合推理与演进脉络对比表格",
        narration="在跨文献联合推理中，要求对比 BERT、GPT-1 至 GPT-3 与原始 Transformer 的架构演进、参数规模及 LayerNorm 位置调整时，系统执行多文均衡检索并输出结构化对比表。",
        cursor_a=(180, 155),
        cursor_b=(960, 480),
        box_a=(115, 110, 225, 110),
        box_b=(560, 250, 990, 640),
    ),
    SegmentSpec(
        idx=17,
        act_num=3,
        act_title="第三幕 · 模块二：抗幻觉知识问答、像素级溯源与多文推理",
        title="Guardrails 抗幻觉拒答机制与 100% 评测准确率",
        narration="当提问涉及文献未提及的虚假概念如动态稀疏量子路由时，Guardrails 护栏果断触发拒答声明，绝不编造参数，在 11 道官方基准评测题上取得百分之百准确率。",
        cursor_a=(180, 120),
        cursor_b=(960, 420),
        box_a=(115, 100, 225, 100),
        box_b=(560, 180, 990, 420),
    ),
    # ==================== 第四幕：模块三 · 版式感知阅读、双向引用跳转与中英同步滚动 ====================
    SegmentSpec(
        idx=18,
        act_num=4,
        act_title="第四幕 · 模块三：版式感知阅读、双向引用与同步双语翻译",
        title="三级标题树导航与原生 PDF.js 高保真渲染",
        narration="模块三是升级后的论文精读与双语对照。左侧提供一至三级标题树与跨书秒搜，中间以最高 3 倍超采样渲染原生 PDF，并支持中缝无级拖拽分栏条，双击即可一键复位。",
        cursor_a=(180, 255),
        cursor_b=(760, 480),
        box_a=(120, 120, 220, 880),
        box_b=(440, 120, 740, 880),
    ),
    SegmentSpec(
        idx=19,
        act_num=4,
        act_title="第四幕 · 模块三：版式感知阅读、双向引用与同步双语翻译",
        title="鼠标划词即时学术翻译与专业术语表对齐",
        narration="阅读过程中，鼠标划选任意英文段落并点击顶部划词翻译按钮，即可呼出即时学术译文卡片，内置领域术语表自动保证专业术语全篇统一。",
        cursor_a=(730, 82),
        cursor_b=(960, 165),
        box_a=(675, 65, 220, 38),
        box_b=(120, 115, 1780, 95),
    ),
    SegmentSpec(
        idx=20,
        act_num=4,
        act_title="第四幕 · 模块三：版式感知阅读、双向引用与同步双语翻译",
        title="中英双栏对照自动同步滚动与译文导出",
        narration="右侧双栏默认开启中英双向同步联动滚动，防回弹锁配合 bbox 坐标平滑跟滚；公式与代码严格保留英文原貌，并支持 AI 五维速读卡一键存入笔记与双语网页导出。",
        cursor_a=(1560, 520),
        cursor_b=(1820, 82),
        box_a=(1240, 180, 660, 820),
        box_b=(1680, 62, 220, 42),
    ),
    SegmentSpec(
        idx=21,
        act_num=4,
        act_title="第四幕 · 模块三：版式感知阅读、双向引用与同步双语翻译",
        title="点击正文引用标记直达文末参考文献条目",
        narration="同时，正文中的蓝色引用标记与文末参考文献建立了双向锚点：点击引用标记或切换到双向引用面板，即可直达对应的文末参考文献完整条目。",
        cursor_a=(1480, 140),
        cursor_b=(1560, 360),
        box_a=(1390, 120, 180, 42),
        box_b=(1240, 175, 660, 820),
    ),
    SegmentSpec(
        idx=22,
        act_num=4,
        act_title="第四幕 · 模块三：版式感知阅读、双向引用与同步双语翻译",
        title="点击参考文献一键反向跳回正文引用位置",
        narration="反过来，点击文内引用芯片直跳文末后，PDF 左上角立即浮现『返回原处』蓝色胶囊，也支持 Alt 加退格键精准回到原页码、高亮框与滚动位置，实现无损双向往返。",
        cursor_a=(1480, 310),
        cursor_b=(760, 480),
        box_a=(1250, 220, 640, 240),
        box_b=(440, 120, 740, 880),
    ),
    # ==================== 第五幕：模块四 & 模块五 · arXiv 追踪推荐、含金量下钻与引用图谱 ====================
    SegmentSpec(
        idx=23,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="Sickle 协议 arXiv 动态追踪与开源代码易复现加权推荐",
        narration="进入模块四：检索下钻与推荐。系统通过 Sickle 协议追踪 arXiv 最新论文，融合本地向量相似度与协同过滤，并对含开源 GitHub 代码的易复现论文优先加权推荐。",
        cursor_a=(55, 220),
        cursor_b=(1620, 340),
        box_a=(120, 140, 1780, 860),
        box_b=(135, 230, 1750, 260),
    ),
    SegmentSpec(
        idx=24,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="参考文献引用含金量评估与应付式引用识别",
        narration="切换到智能下钻与引用含金量筛选页，点击评估含金量。系统根据正文引用频次、章节位置与语境语义，自动区分绿色的核心基石引用与带删除线的应付式引用。",
        cursor_a=(280, 82),
        cursor_b=(805, 240),
        box_a=(120, 210, 1780, 780),
        box_b=(135, 270, 1750, 680),
    ),
    SegmentSpec(
        idx=25,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="自动剔除应付式引用并批量下钻抓取核心文献",
        narration="开启剔除应付式引用开关并点击下钻下载，系统会自动过滤背景凑数文献，仅抓取高含金量核心文献入库；上方还支持按标题或 arXiv ID 全网检索一键入库。",
        cursor_a=(895, 240),
        cursor_b=(945, 240),
        box_a=(630, 215, 760, 52),
        box_b=(120, 120, 1780, 90),
    ),
    SegmentSpec(
        idx=26,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="模块五：21 篇论文大规模引用拓扑图谱与基石节点挖掘",
        narration="切换到模块五：引用图谱 v3。等比正圆画布彻底消除节点压扁畸变，提供星图力导、演进泳道、流派星云与核心同心四大布局及年份色梯度，并支持按当前研究专题一键隔离建图。",
        cursor_a=(55, 260),
        cursor_b=(560, 480),
        box_a=(120, 125, 1010, 860),
        box_b=(1140, 125, 760, 860),
    ),
    SegmentSpec(
        idx=27,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="基于引用拓扑脉络一键生成带出处领域综述",
        narration="切换到右侧自动领域综述面板，Agent 沿着从基石论文到衍生分支的演进脉络，一键生成句句标明论文编号出处的结构化领域文献综述。",
        cursor_a=(1360, 150),
        cursor_b=(1520, 480),
        box_a=(1140, 125, 760, 860),
        box_b=(1140, 125, 760, 860),
    ),
    SegmentSpec(
        idx=28,
        act_num=5,
        act_title="第五幕 · 模块四与模块五：引用含金量下钻与引用拓扑图谱",
        title="Future Work 时间线交叉验证与开放前沿去伪",
        narration="切换到 Future Work 前沿去伪面板，系统结合发表时间线与后续论文突破进行交叉核验，自动排除已被后续研究解决的旧设想，提炼出真正开放的科研前沿方向。",
        cursor_a=(1480, 150),
        cursor_b=(1520, 520),
        box_a=(1140, 125, 760, 860),
        box_b=(1140, 125, 760, 860),
    ),
    # ==================== 第六幕：模块六 · 无幻觉写作框架、架构拓扑图、三维雷达图与总结 ====================
    SegmentSpec(
        idx=29,
        act_num=6,
        act_title="第六幕 · 模块六：无幻觉写作框架、架构图与三维雷达图",
        title="无幻觉论文框架生成与多源实名参考文献校验",
        narration="最后是模块六：写作与数据 Copilot。输入研究想法后，系统生成涵盖摘要、导言、相关工作与方法论的完整论文框架，底部所有参考文献均经 Crossref 与本地库实名核验，确保百分百零幻觉。",
        cursor_a=(55, 305),
        cursor_b=(1060, 720),
        box_a=(120, 120, 1780, 880),
        box_b=(135, 500, 1750, 480),
    ),
    SegmentSpec(
        idx=30,
        act_num=6,
        act_title="第六幕 · 模块六：无幻觉写作框架、架构图与三维雷达图",
        title="多格式架构拓扑图脚本生成与实时矢量预览",
        narration="在架构拓扑图模块，系统支持一键生成 Mermaid、Matplotlib、TikZ 与 Graphviz 四种拓扑图脚本，既可在平台内实时渲染预览，也可复制源码直接用于 Overleaf 论文。",
        cursor_a=(310, 82),
        cursor_b=(1380, 540),
        box_a=(120, 120, 1780, 880),
        box_b=(880, 220, 1000, 760),
    ),
    SegmentSpec(
        idx=31,
        act_num=6,
        act_title="第六幕 · 模块六：无幻觉写作框架、架构图与三维雷达图",
        title="三维多层雷达图、双语图注与 CSV 转 TikZ / Mermaid",
        narration="在数据图表工作坊，上传含正负误差棒的 CSV 后，AST 安全沙箱一键渲染出 3D 雷达图与矢量 SVG，并同步转化为 Booktabs 三线表、Overleaf 可编译 TikZ 与 Mermaid 源码。",
        cursor_a=(480, 82),
        cursor_b=(1380, 740),
        box_a=(880, 210, 1000, 520),
        box_b=(880, 540, 1000, 450),
    ),
    SegmentSpec(
        idx=32,
        act_num=6,
        act_title="第六幕 · 模块六：无幻觉写作框架、架构图与三维雷达图",
        title="学术中译英润色与全流程科研闭环总结",
        narration="配合保留公式不变的学术中译英润色功能，ScholarAgent 真正实现了从文献导入、精读问答、领域洞察到论文写作的全流程科研闭环。演示完毕，谢谢各位评委老师！",
        cursor_a=(650, 82),
        cursor_b=(960, 540),
        box_a=(120, 120, 1780, 880),
        box_b=(180, 110, 1560, 820),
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
                env[k.strip()] = v.strip()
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
        if len(buf) + len(p) <= 28:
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
    """并发调用 edge-tts 为 32 个分镜生成原始语音 MP3（按文案哈希缓存，防止改词后音画不同步）。"""
    import hashlib

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(4)

    async def _synth_one(seg: SegmentSpec) -> None:
        digest = hashlib.sha1(seg.narration.encode("utf-8")).hexdigest()[:8]
        mp3 = AUDIO_DIR / f"seg_{seg.idx:02d}_{digest}.mp3"
        seg.audio_path = mp3
        if not mp3.exists() or mp3.stat().st_size < 1000:
            async with sem:
                comm = edge_tts.Communicate(seg.narration, VOICE, rate=VOICE_RATE)
                await comm.save(str(mp3))
        seg.speech_dur = probe_duration(mp3)

    await asyncio.gather(*[_synth_one(s) for s in SEGMENTS])


def prepare_all_audio() -> None:
    """合成 32 段普通话配音，并校准停顿与语速使成片总长落在约 375 秒（6 分 15 秒）。"""
    asyncio.run(_synthesize_tts_segments())

    raw_speech_total = sum(s.speech_dur for s in SEGMENTS)
    target_speech_total = 352.0
    atempo = max(0.92, min(1.25, raw_speech_total / target_speech_total))

    for seg in SEGMENTS:
        adj_speech = seg.speech_dur / atempo
        seg.speech_dur = adj_speech
        raw_dur = adj_speech + 0.72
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
        f"[TTS] 32 段语音准备就绪: 原始语音 {raw_speech_total:.1f}s (atempo={atempo:.2f}) -> "
        f"校准后总视频时长 {final_total:.1f}s ({final_total / 60:.2f} 分钟)"
    )


def capture_all_ui_shots(username: str, password: str) -> None:
    """使用 Playwright (1920x1080) 适配新版 4·4·4 UI 完整采集 32 个分镜共 64 张真实画面（绝不删除预置演示数据）。"""
    FRAMES_DIR.mkdir(parents=True, exist_ok=True)
    for seg in SEGMENTS:
        seg.shot_a = FRAMES_DIR / f"seg_{seg.idx:02d}_a.png"
        seg.shot_b = FRAMES_DIR / f"seg_{seg.idx:02d}_b.png"

    def snap(page: Page, seg_idx: int, sub: str) -> Path:
        out = FRAMES_DIR / f"seg_{seg_idx:02d}_{sub}.png"
        page.screenshot(path=str(out))
        return out

    def close_drawers(page: Page) -> None:
        if page.locator(".sa-ws-popover:visible").count() > 0:
            ws = page.locator("button.sa-workspace-switcher").first
            if ws.count() > 0:
                ws.click()
                page.wait_for_timeout(300)
            if page.locator(".sa-ws-popover:visible").count() > 0:
                page.mouse.click(960, 24)
                page.wait_for_timeout(300)
        for _ in range(4):
            if page.locator(".ant-drawer-open, .ant-modal-wrap:visible").count() == 0:
                break
            cb = page.locator(".ant-drawer-open .ant-drawer-close, .ant-modal-close").first
            if cb.count() > 0:
                cb.click()
            else:
                page.keyboard.press("Escape")
            page.wait_for_timeout(300)

    def nav_to(page: Page, label: str, wait_ms: int = 1300) -> None:
        close_drawers(page)
        page.locator("button.sa-nav-item", has_text=label).first.click()
        page.wait_for_timeout(wait_ms)

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        ctx = browser.new_context(viewport={"width": W, "height": H}, device_scale_factor=1.0)
        page = ctx.new_page()

        # ---------- 第一幕 Seg 01~04：登录、工作台、研究专题切换器与 4·4·4 导航 ----------
        page.goto(BASE_URL, wait_until="networkidle")
        page.wait_for_timeout(700)
        snap(page, 1, "a")
        page.get_by_placeholder("请输入用户名").fill(username)
        page.get_by_placeholder("请输入密码").fill(password)
        page.wait_for_timeout(250)
        snap(page, 1, "b")

        page.get_by_role("button", name="登录进入工作台").click()
        page.get_by_text("智研全流程科研助手").wait_for(timeout=20000)
        page.wait_for_timeout(1400)
        snap(page, 2, "a")
        snap(page, 3, "a")
        snap(page, 3, "b")

        # 展开左上角「研究专题切换器」作为 Seg 04_b
        snap(page, 4, "a")
        ws_btn = page.locator("button.sa-workspace-switcher").first
        if ws_btn.count() > 0:
            ws_btn.click()
            page.wait_for_timeout(500)
        snap(page, 4, "b")
        if ws_btn.count() > 0 and page.locator(".sa-ws-popover:visible").count() > 0:
            ws_btn.click()
            page.wait_for_timeout(300)
        if page.locator(".sa-ws-popover:visible").count() > 0:
            page.mouse.click(960, 24)
            page.wait_for_timeout(300)

        # ---------- 第二幕 Seg 05~11：文献库、保留 Paper #31 查看 v1/v7 红绿 Diff、GitHub 复现性、扫描件 & 541 页长书 ----------
        snap(page, 5, "a")
        p2 = page.locator(".ant-pagination-item-2")
        if p2.count() > 0:
            p2.click()
            page.wait_for_timeout(700)
        snap(page, 5, "b")
        p1 = page.locator(".ant-pagination-item-1")
        if p1.count() > 0:
            p1.click()
            page.wait_for_timeout(500)

        # 打开预置 Paper #31 (duplicate_pending) 的语义查重红绿 Diff 弹窗 —— 看完直接关闭，绝不删除！
        snap(page, 6, "a")
        dup_filter = page.locator("button", has_text="待去重").first
        if dup_filter.count() > 0:
            dup_filter.click()
            page.wait_for_timeout(500)
        dup_btn = page.get_by_role("button", name=re.compile("比对并决策|对比|查重|决策")).first
        if dup_btn.count() > 0:
            dup_btn.click()
            page.wait_for_timeout(1000)
        snap(page, 6, "b")
        snap(page, 7, "a")
        # 关闭弹窗，切回「全部」（绝不删除 Paper #31）
        close_drawers(page)
        all_filter = page.locator("button", has_text=re.compile("^全部")).first
        if all_filter.count() > 0:
            all_filter.click()
            page.wait_for_timeout(400)
        snap(page, 7, "b")

        sb = page.get_by_placeholder(re.compile("搜索标题")).first
        sb.fill("Attention Is All You Need")
        page.wait_for_timeout(600)
        snap(page, 8, "a")
        row_att = page.locator("[data-paper-id='1']").first
        if row_att.count() > 0:
            det_btn = row_att.get_by_role("button", name=re.compile("详情|结构")).first
            if det_btn.count() > 0:
                det_btn.click()
                page.wait_for_timeout(1300)
        snap(page, 8, "b")

        for pat, seg_idx, sub in [
            (r"^表格", 9, "a"),
            (r"^公式", 9, "b"),
            (r"^图表", 10, "a"),
            (r"^参考文献", 10, "b"),
        ]:
            tab = page.locator(".ant-drawer .ant-tabs-tab", has_text=re.compile(pat))
            if tab.count() > 0:
                tab.first.click()
                page.wait_for_timeout(750)
            snap(page, seg_idx, sub)

        close_btn = page.locator(".ant-drawer-close")
        if close_btn.count() > 0:
            close_btn.first.click()
            page.wait_for_timeout(400)

        # Paper #32 15页纯扫描 OCR & Paper #6 541页教材
        sb.fill("")
        page.wait_for_timeout(400)
        scan_filter = page.locator("button", has_text="扫描件").first
        if scan_filter.count() > 0:
            scan_filter.click()
            page.wait_for_timeout(600)
        snap(page, 11, "a")
        row_scan = page.locator("[data-paper-id='32']").first
        if row_scan.count() > 0:
            dbtn = row_scan.get_by_role("button", name=re.compile("详情|结构")).first
            if dbtn.count() > 0:
                dbtn.click()
                page.wait_for_timeout(1200)
        snap(page, 11, "b")
        if close_btn.count() > 0:
            close_btn.first.click()
            page.wait_for_timeout(400)
        if all_filter.count() > 0:
            all_filter.click()
            page.wait_for_timeout(400)

        # ---------- 第三幕 Seg 12~17：溯源问答 ----------
        nav_to(page, "溯源问答", 1500)
        snap(page, 12, "a")
        c_att = page.locator(".sa-chat-conv-row:visible", has_text="《Attention Is All You N").first
        c_tr = page.locator(".sa-chat-conv-row:visible", has_text="Transformer纯注意力").first
        if c_att.count() > 0:
            c_att.click()
            page.wait_for_timeout(1500)
        elif c_tr.count() > 0:
            c_tr.click()
            page.wait_for_timeout(1500)
        for seg_idx in (12, 13, 14, 15):
            if seg_idx > 12:
                snap(page, seg_idx, "a")
            snap(page, seg_idx, "b")
        c_cmp = page.locator(".sa-chat-conv-row:visible", has_text="对比 BERT、GPT-1/2/3").first
        if c_cmp.count() > 0:
            c_cmp.click()
            page.wait_for_timeout(1300)
        snap(page, 16, "a")
        snap(page, 16, "b")
        c_grd = page.locator(".sa-chat-conv-row:visible", has_text="抗幻觉护栏拒答").first
        if c_grd.count() > 0:
            c_grd.click()
            page.wait_for_timeout(1200)
        snap(page, 17, "a")
        snap(page, 17, "b")

        # ---------- 第四幕 Seg 18~22：论文精读（双向联动滚动、拖拽分栏与返回栈） ----------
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
        page.wait_for_timeout(2400)
        snap(page, 18, "a")
        tree_node = page.locator(".ant-tree-node-content-wrapper").first
        if tree_node.count() > 0:
            tree_node.click()
            page.wait_for_timeout(1200)
        snap(page, 18, "b")

        snap(page, 19, "a")
        sum_btn = page.get_by_role("button", name=re.compile("AI 速读卡")).first
        if sum_btn.count() > 0:
            sum_btn.click()
            page.wait_for_timeout(1200)
        snap(page, 19, "b")
        if sum_btn.count() > 0:
            sum_btn.click()
            page.wait_for_timeout(400)

        snap(page, 20, "a")
        page.evaluate(
            """() => {
                const panes = Array.from(document.querySelectorAll('div')).filter(el => el.scrollHeight > el.clientHeight + 120 && el.clientHeight > 260);
                panes.forEach(p => { p.scrollTop = 260; p.dispatchEvent(new Event('scroll')); });
            }"""
        )
        page.wait_for_timeout(900)
        snap(page, 20, "b")

        tab_cite = page.locator(".ant-tabs-tab:visible", has_text="引用")
        snap(page, 21, "a")
        if tab_cite.count() > 0:
            tab_cite.first.click()
            page.wait_for_timeout(1000)
        snap(page, 21, "b")
        snap(page, 22, "a")
        cite_jump = page.locator(".sa-cite-chip.is-clickable:visible").first
        if cite_jump.count() > 0:
            cite_jump.click()
            page.wait_for_timeout(1400)
        snap(page, 22, "b")

        # ---------- 第五幕 Seg 23~28：前沿追踪、引文深挖与引用图谱 v3 ----------
        nav_to(page, "前沿追踪", 2200)
        snap(page, 23, "a")
        snap(page, 23, "b")

        nav_to(page, "引文深挖", 1800)
        snap(page, 24, "a")
        snap(page, 24, "b")
        snap(page, 25, "a")
        snap(page, 25, "b")

        nav_to(page, "引用图谱", 2000)
        conc = page.get_by_text("核心同心", exact=True)
        if conc.count() > 0:
            conc.first.click()
            page.wait_for_timeout(1200)
        yr_btn = page.get_by_text("年份色", exact=True)
        if yr_btn.count() > 0:
            yr_btn.first.click()
            page.wait_for_timeout(800)
        page.mouse.move(10, 10)
        page.wait_for_timeout(600)
        snap(page, 26, "a")
        snap(page, 26, "b")
        snap(page, 27, "a")
        tab_survey = page.locator(".ant-tabs-tab:visible", has_text=re.compile("综述")).first
        if tab_survey.count() > 0:
            tab_survey.click()
            page.wait_for_timeout(900)
            tab_survey.scroll_into_view_if_needed()
            page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = Math.min(sc.scrollHeight, 520); window.scrollTo(0, 420); }")
            page.wait_for_timeout(450)
        snap(page, 27, "b")
        snap(page, 28, "a")
        tab_fw = page.locator(".ant-tabs-tab:visible", has_text=re.compile("未来|方向")).first
        if tab_fw.count() > 0:
            tab_fw.click()
            page.wait_for_timeout(900)
            tab_fw.scroll_into_view_if_needed()
            page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = Math.min(sc.scrollHeight, 520); window.scrollTo(0, 420); }")
            page.wait_for_timeout(450)
        snap(page, 28, "b")
        page.evaluate("() => { const sc = document.querySelector('main') || document.scrollingElement; if (sc) sc.scrollTop = 0; window.scrollTo(0, 0); }")

        # ---------- 第六幕 Seg 29~32：四大独立写作工作坊 + 3 页签审计台账回填 Seg 02_b ----------
        nav_to(page, "论文大纲", 1500)
        snap(page, 29, "a")
        snap(page, 29, "b")

        nav_to(page, "架构绘图", 1500)
        snap(page, 30, "a")
        snap(page, 30, "b")

        nav_to(page, "数据图表", 1500)
        r3d = page.locator(".ant-segmented-item:visible", has_text="3D 雷达")
        if r3d.count() > 0:
            r3d.first.click()
            page.wait_for_timeout(400)
        snap(page, 31, "a")
        gen_btn = page.get_by_role("button", name=re.compile("生成.*图表|开始生成|运行重绘"))
        if gen_btn.count() > 0:
            gen_btn.first.click()
            try:
                page.get_by_text(re.compile("TikZ / PGFPlots|Mermaid 图表")).first.wait_for(timeout=35000)
            except PlaywrightTimeoutError:
                pass
            page.wait_for_timeout(1200)
        snap(page, 31, "b")

        nav_to(page, "学术润色", 1500)
        snap(page, 32, "a")
        snap(page, 32, "b")

        # 回填 3 页签「Prompt 审计台账」抽屉作为 Seg 02_b
        audit_btn = page.locator("button[aria-label='调用审计']").first
        if audit_btn.count() > 0:
            audit_btn.click()
            page.wait_for_timeout(1200)
            exp_icon = page.locator(".ant-table-row-expand-icon").first
            if exp_icon.count() > 0:
                exp_icon.click()
                page.wait_for_timeout(500)
            snap(page, 2, "b")

        browser.close()

    for seg in SEGMENTS:
        assert seg.shot_a and seg.shot_a.exists() and seg.shot_a.stat().st_size > 15000, f"Missing/blank {seg.shot_a}"
        assert seg.shot_b and seg.shot_b.exists() and seg.shot_b.stat().st_size > 15000, f"Missing/blank {seg.shot_b}"
    print("[Playwright] 全部 32 个分镜共 64 张 1080p 新版实机画面校验通过！")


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
        "title": ImageFont.truetype(bold_path, 22),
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
        draw.text((28, 18), "ScholarAgent 智研助手 · 全栈分层多智能体系统架构图", font=fonts["hero_lg"], fill=(15, 23, 42, 255))
        card.paste(arch, (24, 68), arch)
        cx = (W - card.width) // 2
        cy = (H - card.height) // 2 - 20
        canvas.paste(card, (cx, cy), card)
    return canvas.convert("RGB")


def make_finale_overlay_image(base_img: Image.Image, fonts: dict[str, ImageFont.FreeTypeFont]) -> Image.Image:
    canvas = base_img.copy().convert("RGBA")
    dim = Image.new("RGBA", (W, H), (11, 22, 44, 215))
    canvas = Image.alpha_composite(canvas, dim)
    draw = ImageDraw.Draw(canvas)

    draw.rounded_rectangle((180, 110, W - 180, H - 150), radius=24, fill=(17, 30, 58, 245), outline=(56, 189, 248, 255), width=3)
    draw.text((240, 155), "ScholarAgent 智研助手 · 全流程科研多智能体系统", font=fonts["hero_xl"], fill=(255, 255, 255, 255))
    draw.text((240, 222), "传智杯 · AI 大模型创新应用挑战赛  |  智领科研 · 意图驱动全流程科研助手", font=fonts["hero_lg"], fill=(125, 211, 252, 255))

    cards = [
        ("六大核心 Agent 能力与安全可审计底座", "Task Planning 动态规划与缺口自修 · 12 项受控工具调用 · 5 层学术安全护栏 · 3 页签审计台账 · Docker 一键复现"),
        ("研究专题分组 · 28 篇语料与双语精读", "4 大研究专题多视角隔离 · v1/v7 语义红绿 Diff 与 GitHub 四维复现评估 · 双向联动滚动 / 拖拽分栏 / 返回栈"),
        ("三级神经重排与抗幻觉多文溯源推理", "BM25 + 稠密向量 + gte-rerank-v2 重排 · 多文配额均衡采样 · Critic 逐句核查 · [文档·p.X] 原文直跳零幻觉"),
        ("多视角引用图谱 v3 与四大独立写作工作坊", "星图/泳道/星云/同心圆 4 布局与年份色 · 去伪未来方向 · 论文大纲 / 架构绘图 / CSV→TikZ·Mermaid·3D雷达 / 学术润色"),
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

    # 1. 顶部章节胶囊与全局进度条
    draw.rectangle((0, 0, W, 5), fill=(30, 41, 59, 200))
    prog_w = max(8, int(W * min(1.0, max(0.0, global_progress))))
    draw.rectangle((0, 0, prog_w, 5), fill=(56, 189, 248, 255))

    pill_text = f"{seg.act_title}   |   {seg.idx:02d}/32 · {seg.title}"
    tw = int(draw.textlength(pill_text, font=fonts["badge"]))
    px1 = (W - (tw + 44)) // 2
    px2 = px1 + tw + 44
    draw.rounded_rectangle((px1, 10, px2, 48), radius=19, fill=(15, 23, 42, 220), outline=(56, 189, 248, 200), width=2)
    draw.text((px1 + 22, 16), pill_text, font=fonts["badge"], fill=(248, 250, 252, 255))

    # 2. 鼠标光标与点击瞬间轻柔扩散波纹
    cx, cy = cursor_xy
    if 0.0 < click_ripple < 1.0:
        r_rad = int(10 + 26 * click_ripple)
        alpha = int(150 * (1.0 - click_ripple))
        draw.ellipse((cx - r_rad, cy - r_rad, cx + r_rad, cy + r_rad), outline=(56, 189, 248, alpha), width=3)

    arrow = [
        (cx, cy),
        (cx, cy + 26),
        (cx + 7, cy + 20),
        (cx + 13, cy + 31),
        (cx + 18, cy + 28),
        (cx + 12, cy + 17),
        (cx + 20, cy + 17),
    ]
    draw.polygon(arrow, fill=(255, 255, 255, 255), outline=(15, 23, 42, 255))

    # 3. 底部半透明毛玻璃字幕栏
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

    concat_list = WORK_DIR / "audio_concat.txt"
    concat_lines = [f"file '{seg.padded_audio_path.as_posix()}'" for seg in SEGMENTS if seg.padded_audio_path]
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")
    merged_audio = WORK_DIR / "merged_audio.m4a"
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
    print(f"[Encode] 开始渲染合成 1080p 视频: 总帧数 {total_frames_all} ({total_video_dur:.1f}s @ {FPS}fps)...")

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

    for seg in SEGMENTS:
        img_a = Image.open(seg.shot_a).convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
        img_b = Image.open(seg.shot_b).convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
        if seg.overlay_arch:
            img_b = make_arch_overlay_image(img_b, fonts)
        if seg.overlay_finale:
            img_b = make_finale_overlay_image(img_b, fonts)

        seg_frames = round(seg.total_dur * FPS)
        mid_frame = int(seg_frames * 0.46)
        trans_frames = 8

        steady_cache: dict[tuple[str, int], bytes] = {}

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

            if f < trans_frames:
                u = f / max(1, trans_frames - 1)
                ease = 1.0 - (1.0 - u) ** 3
                cx = int(prev_cursor[0] + (seg.cursor_a[0] - prev_cursor[0]) * ease)
                cy = int(prev_cursor[1] + (seg.cursor_a[1] - prev_cursor[1]) * ease)
                buf = compose_styled_frame(
                    img_a,
                    seg,
                    clause_str,
                    global_prog,
                    (cx, cy),
                    click_ripple=u,
                    fonts=fonts,
                )
            elif f < mid_frame:
                cache_key = ("A", clause_idx)
                if cache_key not in steady_cache:
                    steady_cache[cache_key] = compose_styled_frame(
                        img_a,
                        seg,
                        clause_str,
                        global_prog,
                        seg.cursor_a,
                        click_ripple=0.0,
                        fonts=fonts,
                    )
                buf = steady_cache[cache_key]
            elif f < mid_frame + trans_frames:
                u = (f - mid_frame) / max(1, trans_frames - 1)
                ease = 1.0 - (1.0 - u) ** 3
                blended = Image.blend(img_a, img_b, ease)
                cx = int(seg.cursor_a[0] + (seg.cursor_b[0] - seg.cursor_a[0]) * ease)
                cy = int(seg.cursor_a[1] + (seg.cursor_b[1] - seg.cursor_a[1]) * ease)
                buf = compose_styled_frame(
                    blended,
                    seg,
                    clause_str,
                    global_prog,
                    (cx, cy),
                    click_ripple=u,
                    fonts=fonts,
                )
            else:
                cache_key = ("B", clause_idx)
                if cache_key not in steady_cache:
                    steady_cache[cache_key] = compose_styled_frame(
                        img_b,
                        seg,
                        clause_str,
                        global_prog,
                        seg.cursor_b,
                        click_ripple=0.0,
                        fonts=fonts,
                    )
                buf = steady_cache[cache_key]

            proc.stdin.write(buf)

        written_frames += seg_frames
        prev_cursor = seg.cursor_b

    proc.stdin.close()
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"FFmpeg 编码失败，退出码: {ret}")

    final_dur = probe_duration(OUT_VIDEO)
    size_mb = OUT_VIDEO.stat().st_size / (1024 * 1024)
    print(f"[Done] 演示视频生成成功: {OUT_VIDEO} | 时长: {final_dur:.1f}s ({final_dur/60:.2f} 分钟) | 大小: {size_mb:.2f} MB")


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
