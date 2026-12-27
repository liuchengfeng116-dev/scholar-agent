"""生成传智杯国赛参赛作品《ScholarAgent 智研助手》原子节拍音画同步实机演示视频（1080p MP4）。

核心同步机制（解决音画错位）：
    - 采用 45 个「原子节拍 BeatSpec」：每个短句（约 6~10 秒）独立生成一段普通话配音；
    - 每个节拍精确声明 `img_before -> img_after` 与 `switch_at`（精确落在口播动词时刻，
      如说出「点击」「切换」「展开」的瞬间滑动鼠标、触发轻柔点击波纹并切换真实界面），
      从数学上杜绝多动作混在一段长文案里产生的累计漂移；
    - 总时长控制在约 7 分 05 秒（严格落在 5–8 分钟赛题要求内），完整呈现全部 12 项核心与特色功能；
    - 全程匿名合规、无闪烁蓝黄框、口语自然流畅、不提及开发期故障修复历史。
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
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
WORK_DIR = ROOT / "data" / "video_build"
SHOTS_DIR = WORK_DIR / "shots_v3"
AUDIO_DIR = WORK_DIR / "audio_v4"
OUT_VIDEO = ROOT / "docs" / "ScholarAgent_演示视频.mp4"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H = 1920, 1080
FPS = 20
VOICE = "zh-CN-YunxiNeural"
VOICE_RATE = "+10%"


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
        "各位评委老师好，欢迎观看 ScholarAgent 智研科研助手的实机演示。我们输入评审体验账号，直接登录进入工作台。",
        "seg_01_01.png",
        "seg_01_02.png",
        0.52,
        (960, 420),
        (960, 565),
    ),
    BeatSpec(
        2,
        "第一幕 · 开场与专题管理",
        "全流程科研界面总览",
        "登录进来后，左侧按文献发现、研读洞察和学术写作三个阶段清晰排布了十二项核心功能，把找文献、读论文、问问题、看脉络和写初稿打通在一个工作台里。",
        "seg_01_02.png",
        "seg_01_03.png",
        0.10,
        (960, 565),
        (115, 360),
    ),
    BeatSpec(
        3,
        "第一幕 · 开场与专题管理",
        "分层多智能体系统架构",
        "底层采用清晰的多智能体协作架构，把任务规划、双层记忆、十二个工具调用、混合检索重排与安全核验解耦组合，同时提供 Docker 一键部署，方便在任意环境复现运行。",
        "seg_01_03.png",
        "seg_02_02.png",
        0.12,
        (115, 360),
        (960, 520),
        overlay_arch=True,
    ),
    BeatSpec(
        4,
        "第一幕 · 开场与专题管理",
        "打开研究专题切换器",
        "平时同时推进好几个研究方向，文献很容易混在一起。我们点击左上角的『全部文献』，可以看到已经分好的四个研究专题。",
        "seg_01_03.png",
        "seg_03_01.png",
        0.48,
        (960, 520),
        (115, 82),
    ),
    BeatSpec(
        5,
        "第一幕 · 开场与专题管理",
        "实时切换专题过滤文献",
        "现在点击切换到『RAG 检索与 Agent 推理』，页面立刻只保留这六篇相关论文，顶栏也会同步提示当前专题。",
        "seg_03_01.png",
        "seg_03_02.png",
        0.34,
        (115, 82),
        (115, 228),
    ),
    BeatSpec(
        6,
        "第一幕 · 开场与专题管理",
        "一文多组与无损归档",
        "我们再切回『全部文献』。同一篇经典论文可以同时归属多个专题，今后研究结束删除或归档专题时，绝不会删掉原始 PDF 和笔记。",
        "seg_03_02.png",
        "seg_03_04.png",
        0.22,
        (115, 228),
        (115, 160),
    ),
    # ==================== 第二幕：文献库、语义查重、多模态解析与学术搜索 ====================
    BeatSpec(
        7,
        "第二幕 · 文献库与多模态解析",
        "多刊物语料与开源复现评级",
        "来看全部文献列表，库内已有二十七篇就绪论文和一篇待比对样本，涵盖多种期刊和会议排版。带开源代码的论文旁会自动算出 GitHub 复现性评分，比如 LoRA 九十一分 A+，一眼就能判断哪些工作容易复现。",
        "seg_04_01.png",
        "seg_04_03.png",
        0.65,
        (680, 380),
        (1520, 885),
    ),
    BeatSpec(
        8,
        "第二幕 · 文献库与多模态解析",
        "筛选待去重论文样本",
        "写论文时经常不小心把同一篇论文的旧版和新版都传进库里。我们点击顶部的『待去重』标签，就能看到系统主动拦下来的疑似重复条目。",
        "seg_04_01.png",
        "seg_05_01.png",
        0.46,
        (1520, 885),
        (515, 232),
    ),
    BeatSpec(
        9,
        "第二幕 · 文献库与多模态解析",
        "打开版本比对与智能建议",
        "点击右侧的『比对并决策』。系统通过比对正文内容和语义相似度，发现改名上传的 v1 旧版和库里 v7 新版高度重合，直接给出保留新版的建议，并总结出关键修订要点。",
        "seg_05_01.png",
        "seg_05_02.png",
        0.16,
        (515, 232),
        (1715, 392),
    ),
    BeatSpec(
        10,
        "第二幕 · 文献库与多模态解析",
        "红旧绿新逐行差异对照",
        "在弹窗里往下滚动，下方还会以红旧绿新的方式逐行标出删改和新增内容，比如声明条款和 BLEU 分数的变化都清清楚楚，用户再决定保留哪一版。",
        "seg_05_02.png",
        "seg_05_03.png",
        0.22,
        (960, 420),
        (960, 740),
    ),
    BeatSpec(
        11,
        "第二幕 · 文献库与多模态解析",
        "结构化详情与三级目录",
        "关闭弹窗后，我们点开经典论文 Attention Is All You Need 的『详情』抽屉，系统已经自动还原出双栏排版和完整章节结构。",
        "seg_04_01.png",
        "seg_06_01.png",
        0.34,
        (960, 740),
        (1610, 390),
    ),
    BeatSpec(
        12,
        "第二幕 · 文献库与多模态解析",
        "无损还原学术表格",
        "点击切换到『表格』页签，论文里的复杂实验对比表已经完整提取并排版还原，方便直接核对指标或复制使用。",
        "seg_06_01.png",
        "seg_06_02.png",
        0.20,
        (1610, 390),
        (1240, 125),
    ),
    BeatSpec(
        13,
        "第二幕 · 文献库与多模态解析",
        "数学公式提取与渲染",
        "再点到『公式』页签，论文里的数学表达式都被转成了标准 LaTeX 格式并清晰渲染出来，不再是一团乱码。",
        "seg_06_02.png",
        "seg_06_03.png",
        0.18,
        (1240, 125),
        (1330, 125),
    ),
    BeatSpec(
        14,
        "第二幕 · 文献库与多模态解析",
        "参考文献结构化拆解",
        "点开『参考文献』页签，文末四十条引文已经全部结构化拆解，并且和正文里的引用位置建立了关联。",
        "seg_06_03.png",
        "seg_06_04.png",
        0.18,
        (1330, 125),
        (1530, 125),
    ),
    BeatSpec(
        15,
        "第二幕 · 文献库与多模态解析",
        "纯图片扫描件 OCR 解析",
        "面对没有文字层的扫描版 PDF，系统会自动走多模态 OCR 识别。筛选『扫描件』并打开这篇十五页的纯图像论文，章节、公式和参考文献同样完整提取出来。",
        "seg_07_01.png",
        "seg_07_02.png",
        0.44,
        (380, 232),
        (1460, 420),
    ),
    BeatSpec(
        16,
        "第二幕 · 文献库与多模态解析",
        "541 页长篇教材按需加载",
        "再筛选『教材和书籍』，打开这本五百四十一页的深度学习教材，两百二十四个章节和近千个公式按需加载，点开瞬间就能流畅浏览。",
        "seg_07_03.png",
        "seg_07_04.png",
        0.34,
        (310, 232),
        (1460, 460),
    ),
    BeatSpec(
        17,
        "第二幕 · 文献库与多模态解析",
        "全网学术搜索一键入库",
        "除了上传本地 PDF，还可以点左侧进入『学术搜索』。我们搜索关键词 GraphRAG，系统并发检索多个学术源并返回带被引数与开放 PDF 标记的结果，点右边『一键导入』就能直接收进文献库。",
        "seg_08_01.png",
        "live_search_results.png",
        0.38,
        (115, 195),
        (860, 185),
    ),
    # ==================== 第三幕：抗幻觉溯源问答、安全护栏与审计台账 ====================
    BeatSpec(
        18,
        "第三幕 · 溯源问答与安全审计",
        "单篇论文多细节精准问答",
        "接下来演示『溯源问答』。点开这条询问优化器超参数、训练显卡型号和 BLEU 分数的对话，系统准确给出所有数值，并在每个结论后附上蓝色页码标签。",
        "seg_09_01.png",
        "seg_09_01.png",
        0.0,
        (115, 385),
        (860, 440),
    ),
    BeatSpec(
        19,
        "第三幕 · 溯源问答与安全审计",
        "展开右侧原文溯源证据",
        "点击右上角的『证据与推理』按钮，右侧栏展开显示本次命中的四段原文证据，每一条都标注了对应页码和原句内容，方便直接核对。",
        "seg_09_01.png",
        "live_chat_evidence.png",
        0.22,
        (860, 440),
        (1780, 108),
    ),
    BeatSpec(
        20,
        "第三幕 · 溯源问答与安全审计",
        "查看多智能体推理轨迹",
        "在右侧切换到『推理轨迹』页签，可以看到智能体读取记忆、拆分检索任务、并发查原文、再到事实核对的完整思考步骤，全过程透明可见。",
        "live_chat_evidence.png",
        "live_chat_trace.png",
        0.22,
        (1780, 108),
        (1760, 118),
    ),
    BeatSpec(
        21,
        "第三幕 · 溯源问答与安全审计",
        "点击引用锚点直跳原文高亮",
        "想亲眼确认答案靠不靠谱，直接点击回答里的蓝色标签『E2 第 7 页』。画面立刻自动跳到阅读器第七页，并用橙色框精准标出 Adam 优化器那一行原文。",
        "seg_10_02.png",
        "seg_10_03.png",
        0.38,
        (820, 440),
        (740, 620),
    ),
    BeatSpec(
        22,
        "第三幕 · 溯源问答与安全审计",
        "跨多篇论文综合对比",
        "回到『溯源问答』，再看跨多篇论文的联合推理。点开『对比 BERT、GPT 一到三代与原始 Transformer』的会话，往下滑动可以看到系统综合六篇论文整理出的清晰对比表格。",
        "seg_11_01.png",
        "seg_11_03.png",
        0.48,
        (360, 300),
        (960, 620),
    ),
    BeatSpec(
        23,
        "第三幕 · 溯源问答与安全审计",
        "遇虚构概念触发护栏拒答",
        "为了防止大模型一本正经胡说八道，我们测试提问一个论文里根本不存在的术语『动态稀疏量子路由』。系统核查后直接给出拒答声明，并只列出论文里真正存在的注意力机制。",
        "seg_11_03.png",
        "seg_12_01.png",
        0.32,
        (960, 620),
        (360, 360),
    ),
    BeatSpec(
        24,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：Prompt 调用记录",
        "点击左下角的『审计』打开全链路观测抽屉。第一页『Prompt 调用台账』完整记录了每一次模型调用的提示词、消耗的 Token 数量和响应耗时。",
        "seg_12_01.png",
        "seg_13_01.png",
        0.24,
        (112, 955),
        (1240, 260),
    ),
    BeatSpec(
        25,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：五层安全护栏",
        "切换到第二页『安全护栏』，展示输入拦截、学术诚信与密钥脱敏、文档防注入、虚构引用清洗以及无证据拒答五道安全防线。",
        "seg_13_01.png",
        "seg_13_02.png",
        0.20,
        (1240, 260),
        (1460, 118),
    ),
    BeatSpec(
        26,
        "第三幕 · 溯源问答与安全审计",
        "审计台账：十二项工具总线",
        "再切到第三页『工具总线』，全部十二个专职工具的注册状态和调用明细一目了然，确保每一次工具执行都可追溯。",
        "seg_13_02.png",
        "seg_13_03.png",
        0.20,
        (1460, 118),
        (1680, 118),
    ),
    # ==================== 第四幕：双语联动精读与无损引用往返 ====================
    BeatSpec(
        27,
        "第四幕 · 双语联动精读",
        "三级目录定位与原生高清 PDF",
        "接着进入『论文精读』工作台。左侧是自动提取的三级章节目录，中间是高清晰度原版 PDF，右侧直接呈现逐段对齐的中文译文，点击左侧目录就能快速跳到任意小节。",
        "seg_14_01.png",
        "seg_14_02.png",
        0.58,
        (115, 330),
        (210, 275),
    ),
    BeatSpec(
        28,
        "第四幕 · 双语联动精读",
        "拖动中缝分栏自由调宽窄",
        "阅读时如果想让右侧译文区更宽，直接按住中间的分隔线往左一拖，左右比例可以平滑自由调节，双击分隔线就能一键恢复默认。",
        "seg_14_01.png",
        "live_reader_split.png",
        0.34,
        (960, 480),
        (840, 480),
    ),
    BeatSpec(
        29,
        "第四幕 · 双语联动精读",
        "中英双栏双向同步滚动",
        "右上角的『联动』开关默认开启，上下滚动左侧英文 PDF 时，右侧中文译文会自动跟着平滑对齐，公式和代码块则保留英文原貌，对照阅读非常省心。",
        "seg_14_02.png",
        "seg_14_03.png",
        0.30,
        (840, 480),
        (1500, 520),
    ),
    BeatSpec(
        30,
        "第四幕 · 双语联动精读",
        "一键展开 AI 一分钟速读卡",
        "想在精读前先抓重点，点击顶部的『AI 速读卡』，马上提炼出一句话看懂、研究问题、核心方法、主要结论和局限边界，还能顺着局限直接发散新选题。",
        "seg_14_03.png",
        "seg_15_02.png",
        0.28,
        (1500, 520),
        (1510, 110),
    ),
    BeatSpec(
        31,
        "第四幕 · 双语联动精读",
        "点击文内引用直跳文末书目",
        "读到不熟悉的引用文献时，切到右侧『引用』页签，点击引用卡片上的页码芯片，画面立刻跳到第十页参考文献并框出对应条目，同时左上角浮现蓝色的『返回原处』按钮。",
        "seg_16_01.png",
        "seg_16_03.png",
        0.38,
        (1490, 122),
        (1470, 310),
    ),
    BeatSpec(
        32,
        "第四幕 · 双语联动精读",
        "一键返回刚才的阅读位置",
        "查完参考文献，点击左上角『返回原处』，画面一秒钟精准回到第二页刚才正在看的位置，来回查引文再也不会翻丢进度。",
        "seg_16_03.png",
        "seg_16_04.png",
        0.26,
        (1470, 310),
        (490, 148),
    ),
    # ==================== 第五幕：前沿追踪、引文深挖与多视角引用图谱 ====================
    BeatSpec(
        33,
        "第五幕 · 前沿追踪与引用图谱",
        "前沿追踪雷达与中文推荐理由",
        "再看『前沿追踪』模块，系统定期拉取最新 arXiv 论文，结合你库里已读的文章自动算出匹配度、对齐论文和中文推荐理由，省去每天人工刷预印本的精力。",
        "seg_17_01.png",
        "seg_17_01.png",
        0.0,
        (115, 240),
        (780, 420),
    ),
    BeatSpec(
        34,
        "第五幕 · 前沿追踪与引用图谱",
        "一键筛选含开源代码的新论文",
        "如果只想看方便跑通实验的新工作，拨动『仅看含源码』开关，页面立刻筛出五篇附带 GitHub 开源代码的高匹配前沿论文，点右侧按钮就能一键入库。",
        "seg_17_01.png",
        "seg_17_02.png",
        0.28,
        (780, 420),
        (510, 295),
    ),
    BeatSpec(
        35,
        "第五幕 · 前沿追踪与引用图谱",
        "引文深挖筛选高价值参考文献",
        "进入『引文深挖』，选择一篇论文点击『分析参考文献价值』。系统结合正文引用语境和外部被引次数给三十六条引文逐一打分，绿色标出真正重要的核心引用，并用删除线弱化背景顺带提及的文献，支持一键批量导入前五篇核心引文。",
        "seg_18_01.png",
        "live_scout_refs_all.png",
        0.24,
        (115, 290),
        (690, 200),
    ),
    BeatSpec(
        36,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：星图与演进泳道",
        "接下来进入『引用图谱』，系统把二十六篇论文的真实引用关系织成一张清晰的关系网。从默认的『星图力导』点击底部切到『演进泳道』，可以按时间从早到晚直观看到技术发展轨迹。",
        "seg_19_01.png",
        "seg_19_02.png",
        0.48,
        (115, 420),
        (660, 915),
    ),
    BeatSpec(
        37,
        "第五幕 · 前沿追踪与引用图谱",
        "引用图谱：核心同心与年份色",
        "再点击底部切到『核心同心』并配合『年份色』，最核心的基石论文汇聚在内圈，衍生和前沿论文逐层向外展开，颜色越深代表年份越新，领域全局一目了然。",
        "seg_19_02.png",
        "seg_19_03.png",
        0.22,
        (660, 915),
        (860, 915),
    ),
    BeatSpec(
        38,
        "第五幕 · 前沿追踪与引用图谱",
        "点击核心论文展开上下游脉络",
        "点击右侧核心榜里的代表论文 Attention Is All You Need，画布立刻高亮它的引用网络，并弹出详情卡片，清楚列出它引用了哪四篇、又被哪十五篇后续工作引用，还能一键跳转精读或联问。",
        "seg_19_03.png",
        "seg_19_04.png",
        0.22,
        (860, 915),
        (1320, 300),
    ),
    BeatSpec(
        39,
        "第五幕 · 前沿追踪与引用图谱",
        "一键生成带出处的领域综述",
        "切到右侧『领域综述』页签，智能体会沿着引用主线自动整理出结构化综述，每一句核心总结后都带有可点击定位的蓝色论文编号出处。",
        "seg_19_04.png",
        "seg_20_02.png",
        0.20,
        (1320, 300),
        (1510, 148),
    ),
    BeatSpec(
        40,
        "第五幕 · 前沿追踪与引用图谱",
        "时间线过滤提炼开放未来方向",
        "再切到『未来方向』页签，系统结合论文局限和后续年份的新进展交叉比对，把已被解决的旧方向筛掉，提炼出五个真正值得继续攻关的新方向，并附带实验切入假设，可直接送去写大纲。",
        "seg_20_02.png",
        "seg_20_03.png",
        0.18,
        (1510, 148),
        (1660, 148),
    ),
    # ==================== 第六幕：写作全流程工作坊与总结 ====================
    BeatSpec(
        41,
        "第六幕 · 科研写作工作坊",
        "选题灵感与论文大纲构建",
        "最后进入学术写作阶段。在『选题灵感』里构思方向后，来到『论文大纲』，点击基于你文献库推荐的起草卡片『一键生成』，系统依次完成库内证据召回、外部实名文献核验与六节结构撰写，彻底杜绝编造假参考文献。",
        "seg_21_03.png",
        "live_outline_result.png",
        0.48,
        (115, 620),
        (580, 540),
    ),
    BeatSpec(
        42,
        "第六幕 · 科研写作工作坊",
        "自然语言一键生成架构图",
        "来到『架构绘图』工作坊，点选一个多智能体科研模板并点击生成，左边实时给出可修改的 Mermaid 源码，右边同步渲染出顶会风格的矢量框架图，还支持下方用自然语言继续微调。",
        "seg_22_02.png",
        "seg_22_03.png",
        0.34,
        (115, 670),
        (1680, 160),
    ),
    BeatSpec(
        43,
        "第六幕 · 科研写作工作坊",
        "CSV 一键生成 3D 雷达图与图注",
        "进入『数据图表』工作坊，选择『3D 雷达』并点击『生成图表与图注』，安全沙箱几秒钟就输出高清三维雷达图、矢量 SVG、中英文双语图注以及标准三线表。",
        "seg_23_01.png",
        "seg_23_02.png",
        0.30,
        (515, 220),
        (1670, 165),
    ),
    BeatSpec(
        44,
        "第六幕 · 科研写作工作坊",
        "一键导出 TikZ 与 Mermaid 源码",
        "点击切换到『TikZ』和『Mermaid 图表』页签，同一份实验数据同步转出了可以直接贴进 Overleaf 编译的 TikZ 源码和可在线预览的 Mermaid 图表，大幅节省排版画图时间。",
        "seg_23_03.png",
        "seg_23_04.png",
        0.46,
        (1375, 625),
        (1535, 625),
    ),
    BeatSpec(
        45,
        "第六幕 · 科研写作工作坊",
        "保公式学术润色与闭环总结",
        "最后来到『学术润色』，填入一段带 LaTeX 公式和引用的中文草稿，点击『一键学术英译』，右侧生成地道英文译稿的同时，自动核验三个公式和两处引用原样锁定。至此，ScholarAgent 完整打通了全流程科研闭环，感谢各位评委老师审阅！",
        "seg_24_01.png",
        "seg_24_02.png",
        0.32,
        (420, 260),
        (1690, 165),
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
    # 保证最终总片长严格落在 400s~455s（约 6 分 40 秒 ~ 7 分 35 秒，绝不超 8 分钟，也不仓促）
    pause_each = 0.42
    max_speech_budget = 450.0 - pause_each * len(BEATS)
    min_speech_budget = 385.0 - pause_each * len(BEATS)
    if raw_speech_total > max_speech_budget:
        atempo = min(1.22, raw_speech_total / max_speech_budget)
    elif raw_speech_total < min_speech_budget:
        atempo = max(0.92, raw_speech_total / min_speech_budget)
    else:
        atempo = 1.0

    for b in BEATS:
        adj_speech = b.speech_dur / atempo
        b.speech_dur = adj_speech
        extra_tail = 2.6 if b.overlay_finale else pause_each
        raw_dur = adj_speech + extra_tail
        frames = max(round(raw_dur * FPS), math.ceil(adj_speech * FPS) + 5)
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

    # 顶部细进度条与章节胶囊（无闪烁高亮框）
    draw.rectangle((0, 0, W, 5), fill=(30, 41, 59, 200))
    prog_w = max(8, int(W * min(1.0, max(0.0, global_progress))))
    draw.rectangle((0, 0, prog_w, 5), fill=(56, 189, 248, 255))

    pill_text = f"{beat.act_title}   |   {beat.title}"
    tw = int(draw.textlength(pill_text, font=fonts["badge"]))
    px1 = (W - (tw + 44)) // 2
    px2 = px1 + tw + 44
    draw.rounded_rectangle((px1, 10, px2, 48), radius=19, fill=(15, 23, 42, 220), outline=(56, 189, 248, 200), width=2)
    draw.text((px1 + 22, 16), pill_text, font=fonts["badge"], fill=(248, 250, 252, 255))

    # 自然鼠标箭头与点击瞬间轻柔扩散波纹
    cx, cy = cursor_xy
    if 0.0 < click_ripple < 1.0:
        r_rad = int(10 + 24 * click_ripple)
        alpha = int(140 * (1.0 - click_ripple))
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

    # 底部毛玻璃同步字幕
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


def _resolve_img(name: str) -> Path:
    p = SHOTS_DIR / name
    if not p.exists():
        # 回退检查（如 live_outline_result.png 未生成则回退 live_outline_done.png）
        if name == "live_outline_result.png" and (SHOTS_DIR / "live_outline_done.png").exists():
            return SHOTS_DIR / "live_outline_done.png"
        raise FileNotFoundError(f"Missing screenshot: {p}")
    return p


def encode_full_video() -> None:
    OUT_VIDEO.parent.mkdir(parents=True, exist_ok=True)
    fonts = _load_fonts()

    concat_list = WORK_DIR / "audio_concat_v4.txt"
    concat_lines = [f"file '{b.padded_audio_path.as_posix()}'" for b in BEATS if b.padded_audio_path]
    concat_list.write_text("\n".join(concat_lines), encoding="utf-8")
    merged_audio = WORK_DIR / "merged_audio_v4.m4a"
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
    print(f"[Encode] 开始合成 1080p 原子同步视频: 总帧数 {total_frames_all} ({total_video_dur:.1f}s @ {FPS}fps)...")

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

    img_cache: dict[Path, Image.Image] = {}

    def load_rgb(name: str) -> Image.Image:
        p = _resolve_img(name)
        if p not in img_cache:
            img_cache[p] = Image.open(p).convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
        return img_cache[p]

    written_frames = 0
    glide_frames = 10  # 点击前 0.5s 平滑滑向按钮
    fade_frames = 6    # 点击后 0.3s 丝滑切换界面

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

            # 片尾总结卡片淡入（仅最后一拍末尾）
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
                # 静态展示拍：光标前 0.5s 轻滑到位后静止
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
    prepare_all_audio()
    encode_full_video()


if __name__ == "__main__":
    main()
