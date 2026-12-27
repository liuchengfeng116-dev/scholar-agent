# ScholarAgent · 智研助手 —— 技术文档

**赛项主题**：智领科研·意图驱动：基于大模型与 Agent 架构的全流程科研助手构建挑战赛  
**作品名称**：ScholarAgent（智研助手）全流程多智能体科研工作台  
**代码仓库**：https://github.com/liuchengfeng116-dev/scholar-agent

---

## 第一章 项目概述

### 1.1 项目背景与科研痛点
随着大语言模型（LLM）与 AI for Science（AI4S）科研范式的加速演进，一线科研人员与高校师生在文献调研与论文写作全周期中面临三项突出瓶颈：

1. **文献爆炸与多版管理混乱**：arXiv 等预印本平台日均新增数百篇论文，同一论文常存在多个修订版本（如 `v1` 与 `v7`）及不同重命名副本，传统基于文件名的去重既无法检出内容重合，更无法自动提炼版本演进差异。
2. **多模态版式解析失真与长书处理困难**：学术论文普遍采用双栏排版并嵌套复杂表格、跨栏大图、行间 LaTeX 公式、多级标题与无原生文本层的扫描影像；而数百页专业教材在单次加载下极易发生内存溢出或超时阻塞。
3. **通用大模型的“黑盒”与学术幻觉缺陷**：直接向通用对话模型提问常出现编造超参数数值、张冠李戴参考文献（“幻觉引用”）、缺乏原文位置可核验性以及推理与 Prompt 调用过程不可审计等致命问题，难以满足严肃学术研究的严谨性要求。

### 1.2 项目定位与总体目标
**ScholarAgent（智研助手）** 围绕科研人员「文献获取 → 专题隔离 → 解析查重 → 精读翻译 → 问答推理 → 图谱综述 → 写作绘图」的全生命周期需求，从 0 到 1 设计并实现了一款全栈式、白盒化、具备自主任务规划（Task Planning + Gap 动态重规划）、短长期记忆（Memory）、**12 项受控工具调用（Function Calling）**、多智能体协同（Multi-Agent Collaboration）与 **3 页签全链路审计台账** 的科研助手平台。

系统核心建设目标包括：
- **输入素材可审查**：原生兼容标准单/双栏矢量学术论文、无原生文本层的图像扫描 PDF 以及 500 页以上超长篇幅教材。
- **输出成果可验证**：所有解析元素、问答结论、引用锚点、图谱指标、领域综述与写作参考文献均具备确定性物理出处 `(paper_id, page, bbox)` 或外部权威库实名校验，支持前端一键交互核验。
- **系统运行全闭环与可审计**：打通前后端完整工作台、Token 级流式响应、全链路 Prompt 审计台账与 Docker 容器化部署，显式可视化呈现多智能体规划、检索重排与核查轨迹。

---

## 第二章 需求分析

### 2.1 赛题硬性约束与评分维度对齐
对照大赛命题范围及全国总决赛六大评分维度（Agent 技术深度 35%、科研场景创新性 25%、全栈工程质量与鲁棒性 10%、科研实用性与闭环 10%、学术级 UI/UX 10%、学术价值 10%），系统建立了严密的工程落地映射（见表 2-1）。

| 维度编号 | 赛题核心考察要求 | 本系统实现载体与落地方案 |
|---|---|---|
| **G1 多模态解析** | 稳定处理单/双栏矢量论文、图像扫描件 PDF 及百页级长文档 | `app/parsing/detector.py` 自动探测文本层与页数，分流走矢量版面解析、并发 VLM OCR 与 541 页分批流式管线 |
| **G2 抗幻觉溯源** | 混合检索合理，细粒度内容具备精准原文出处锚点与缺失拒答 | `BM25 + Chroma 向量 + RRF + gte-rerank-v2` 三级神经重排；所有 `Chunk` 绑定 `(page, bbox)`；`Critic` 逐句核查 |
| **G3 智能体深度** | 高可用 Task Planning、Memory、Function Calling、Guardrails | 自研 `Orchestrator`、`Planner`（含空回与缺口重规划）、双层 `Memory`、**12 个 `@tool` 注册工具**、**5 层学术安全 Guardrails** 与 Token 级 SSE 流式推送 |
| **G4 场景创新性** | 图论挖掘基石节点、Future Work 去伪、语义去重、双向同步阅读 | 26 篇图谱 v3（等比正圆 4 布局 + 年份色）、`v1/v7` 红绿结构化 Diff、**GitHub 4 维复现评分**、**全局研究专题多课题隔离**、拖拽分栏联动滚动与 `[11]` 返回栈 |
| **G5 全栈鲁棒性** | 模块解耦、Docker 可复现配置、大图谱与长 PDF 渲染及错误边界 | 多阶段 `Dockerfile` + `docker-compose.yml`、单端口 SPA 托管、React `ErrorBoundary`、541 页长书 17ms 懒加载、15 页扫描件 OCR 实测 |
| **G6 可审计闭环** | 通过扫描件、CSV 转 TikZ/Mermaid 等全部测试项，具备 Prompt 审计 | AST 安全沙箱同步输出三维雷达图、`Booktabs`、`TikZ/PGFPlots` 与 `Mermaid`；内置 **3 页签实时审计台账**（Prompt/Guardrails/工具总线） |

### 2.2 六大命题功能模块需求拆解
1. **模块一 · PDF 文件管理与多模态细粒度解析**
   - 基础 CRUD：单篇/批量 PDF 上传、多维检索、结构化详情查看、重解析与级联删除。
   - **语义级去重**：不依赖文件名，基于正文内容（含扫描件首页 OCR）识别版本重合（如 `1706.03762v7` 与 `v1`），提示用户「覆盖/保留」，智能建议保留新版，并由大模型自动总结修订差异。
   - **细粒度解析**：抽取标题、作者与所属机构、摘要、1–3 级标题树、表格（Markdown/HTML）、裁剪图片与图注、LaTeX 公式、参考文献及附录；兼容 541 页超长篇幅教材分批流式解析。
2. **模块二 · 抗幻觉知识问答与多文推理**
   - 单篇细粒度提问：精准提取作者机构、优化器超参数（β₁/β₂/ε）、训练 GPU 型号数量、BLEU 对比与参考文献 `[11]` 完整信息，支持 Token 级流式渲染并强制返回可跳转页码坐标锚点。
   - 跨文献联合对比：拆解子问题并按篇均衡召回重排各文献证据，对比 BERT vs Transformer Encoder 承袭与抛弃、GPT-1/2/3 参数量演化、Post-LN vs Pre-LN 位置调整及 Context Window 递增。
3. **模块三 · 版式感知阅读与双向联动翻译**
   - PDF.js 高保真渲染单双栏版面、表格与公式；左侧 1–3 级标题树精准跳页导航。
   - 正文引用标签 `[11]` 支持鼠标悬停卡片预览完整引文，并与文末 References 建立无损双向点击跳转。
   - 局部划词翻译、整篇学术翻译（**代码与数学公式保留英文原貌**），以及左右分栏**自动同步滚动**对比阅读与 Markdown / 带 KaTeX 渲染的双语 HTML 导出。
4. **模块四 · 自动检索下钻、追踪与智能推荐**
   - 支持输入论文名或解析文献 References 自动调用 Semantic Scholar / OpenAlex / arXiv 下载 PDF 入库。
   - 建立「**引用含金量**」筛选机制，综合语境实质性、被引数与顶会权重剔除“应付式背景罗列引用”。
   - 集成 **Sickle (OAI-PMH)** 定期追踪 arXiv 最新提交，结合本地库相关性、**开源 GitHub 代码优先加权**、点赞/踩互动及**多用户协同过滤**生成推荐流并附带推荐理由。
5. **模块五 · 大规模局域引用图谱挖掘与学术综述**
   - 支持 20+ 篇文献批量解析彼此引用关系并流畅渲染交互式力导向图谱（支持悬停邻接高亮、角色过滤与节点直达精读），运用 **PageRank、入度、介数中心性与社区发现** 挖掘「基石论文」、「桥梁枢纽」与「衍生论文」。
   - 基于图谱脉络生成句句可溯源的领域简短综述；提取多篇 Future Work 结合时间线与最新进展**自动排除已被解决的旧 idea**。
6. **模块六 · 学术写作辅助与多格式可视化 Copilot**
   - 根据科研 Idea 生成含 Abstract / Introduction / Related Work / Method 的完整框架，所有 References 经权威外部库**实名校验确保零幻觉**。
   - 生成 Mermaid / TikZ / Graphviz / Matplotlib 四种架构拓扑图脚本并支持实时渲染预览。
   - 读取用户 CSV 在 AST 安全沙箱中绘制学术柱状图、折线图与**三维多层雷达图**，同步转化为 **`LaTeX Booktabs` 三线表、`TikZ / PGFPlots` 学术矢量脚本与 `Mermaid xychart-beta` 图表**，并提炼中英双语 Figure Caption 与顶会规范中译英润色。

---

## 第三章 系统架构设计

### 3.1 总体五层解耦架构
为兼顾科研场景的高可观测性、多研究方向零串台隔离以及无本地独立 GPU 环境下的高复现性，系统采用前后端分离、**黄金 4·4·4 科研工作台**与 Multi-Agent 分层解耦架构：后端包含 `collections.py` 研究专题层、`guardrails.py` 5 层安全护栏、`reproducibility.py` GitHub 复现评估、`frontier_engine.py` 4 维前沿追踪、`idea_engine.py` 选题灵感工作坊及 `charts.py` / `outline.py` / `polish.py` 四大独立写作引擎；前端以水生鹅卵石毛玻璃视觉体系呈现并配备全局专题切换器。

![ScholarAgent 全栈系统架构图](arch_diagram.png)

*图 1：ScholarAgent（智研助手）五层全栈 Multi-Agent 系统总体架构图*

各层次核心职责如下：
1. **前端展现与交互层（React 18 + Vite + TypeScript + Ant Design 5）**：整合 `PDF.js` Canvas/TextLayer 双层渲染、`ECharts` 20+ 论文邻接聚焦拓扑图、`KaTeX` 数学公式排版、`Mermaid` 矢量图表实时预览、Token 级流式对话渲染、全局 `ErrorBoundary` 错误边界以及顶部「Prompt 审计台账」抽屉。
2. **API 网关、单端口托管与容器化层（FastAPI + Docker + APScheduler）**：暴露统一 `/api` REST 与 `SSE (text/event-stream)` 接口，基于 JWT 实现多用户数据隔离并预置评审账号 `reviewer`；内置 `app/core/spa.py` 支持单端口托管前端生产构建产物（显式注册 `.mjs` MIME 类型保障 PDF.js Web Worker 运行），同时提供多阶段 `Dockerfile` 与 `docker-compose.yml`。
3. **Multi-Agent 中央编排层（`app/agents/`）**：由 `Orchestrator` 协调双层 `Memory`、`Task Planner` 与通过 `@tool` 装饰器统一注册的 **11 项专职智能体工具**（覆盖 Parser、Retriever、Scout、Graph、Writer 五大专职角色）。
4. **抗幻觉、安全护栏与可审计层（`critic.py` + `guardrails.py` + `sandbox.py` + `audit.py`）**：输入端拦截提示词注入与学术不端请求；输出端核查 `[E#]` 引用锚点、硬比对数值实体并执行 `Critic` 逐句可信度审查；绘图执行经过 Python AST 语法树白名单静态审计与独立子进程隔离；底层 `llm/client.py` 自动记录最近 200 条全链路模型调用、耗时、Token 与完整消息栈供实时审计导出。
5. **混合存储与外部学术接口底座**：本地采用 `SQLite (WAL 模式)` 持久化结构化元数据、版面块、参考文献、图谱与记忆；检索层融合 `Rank-BM25`、`Chroma (HNSW)` 与 `gte-rerank-v2` 交叉编码重排；外部无缝联动 arXiv、Sickle OAI-PMH、Semantic Scholar、OpenAlex 与 Crossref。

### 3.2 工程目录与核心数据模型设计
系统核心代码与数据表布局遵循高内聚低耦合原则：

| 核心目录 / 模块 | 核心数据表 / 关键符号 | 核心功能职责 |
|---|---|---|
| `backend/app/db/models.py` | `User`, `Paper`, `Collection`, `CollectionPaper`, `DuplicateRecord`, `Section`, `Block`, `Reference` | 多课题研究专题分组（一文多组/删组不删文）、去重决策、1–3 级标题树、坐标版面块及双向引用上下文 |
| `backend/app/db/models.py` | `Chunk`, `Translation`, `Conversation`, `Message`, `Memory` | 结构感知检索分块、中英对照块级译文、多轮会话、执行轨迹 `trace` 与长期偏好记忆 |
| `backend/app/db/models.py` | `ArxivPaper`, `Recommendation`, `CitationGraph`, `Task` | Sickle 追踪缓存、个性化推荐分数明细与点赞反馈、图论拓扑与综述数据、异步任务进度 |
| `backend/app/llm/client.py` | `chat_stream_with_tools`, `rerank`, `prompt_audit_log`, `get_audit_report` | OpenAI 兼容异构路由、工具流式与 Token 实时回调、`gte-rerank-v2` 重排及全链路 Prompt 审计台账 |
| `backend/app/parsing/` | `detector.py`, `layout.py`, `ocr.py`, `structure.py`, `pipeline.py` | 文本层探测与 `MUPDF_LOCK` 并发保护、双栏排序、表格/图片/公式抽取、三种参考文献格式解析 |
| `backend/app/rag/` | `chunker.py`, `retriever.py` | 表格/公式防切碎分块、希腊字母规范化、BM25 + Chroma + RRF + `gte-rerank-v2` 三级重排与多文均衡 |
| `backend/app/agents/` | `orchestrator.py`, `planner.py`, `memory.py`, `critic.py`, `guardrails.py` | 意图规划、Gap 动态重规划、并发调度、12 个 `@tool` 注册、5 层学术安全护栏与 Critic 逐句核验 |
| `backend/app/scout/` & `graph/` & `dedup/` | `frontier_engine.py`, `idea_engine.py`, `graph/service.py`, `reproducibility.py` | 4 维专题隔离前沿追踪、选题压力测试、26 篇等比正圆图谱与前沿去伪、GitHub 4 维可复现性评分 |
| `backend/app/copilot/` | `charts.py`, `outline.py`, `polish.py`, `sandbox.py` | 实名文献池大纲、4 种架构图、AST 沙箱 3D 雷达/TikZ/Mermaid、LaTeX 护盾中英润色 |
| `frontend/src/components/` | `LibraryView`, `ReaderView`, `AgentChatView`, `GraphView`, `DiscoverView`, `ScoutView`, `IdeaStudio`, `Outline/Diagram/Chart/PolishStudio`, `PromptAuditDrawer` | 黄金 4·4·4 科研工作台、全局专题切换器、双栏拖拽联动阅读器与 3 页签实时审计抽屉 |

### 3.3 核心 API 与 Token 级 SSE 协议设计
前后端通过语义清晰的 RESTful API 与流式协议交互：
- **文献与阅读**：`POST /api/papers/upload`、`POST /api/papers/{id}/dedup-decision`、`GET /api/papers/{id}/structure`、`GET /api/papers/{id}/citations-map`、`POST /api/papers/{id}/translate`、`GET /api/papers/{id}/translation/export?fmt=md|html`。
- **Agent Token 级流式问答**：`POST /api/chat`（`stream=true` 时依次推送 `memory_loaded` → `plan` → `tool_call` → `tool_result` → `replan` → **`token`（逐字实时增量输出）** → `critic` → `citation` → `done` 事件序列）。
- **下钻、图谱、写作与审计**：`GET /api/scout/references/{id}/quality`、`POST /api/scout/track`、`POST /api/graph/build`、`POST /api/graph/{id}/future-work`、`POST /api/copilot/outline`、`POST /api/copilot/diagram`、`POST /api/copilot/chart`、**`GET /api/audit/prompts`** 与 **`GET /api/audit/export`**。

---

## 第四章 AI 技术方案（选型理由、集成方式与优化策略）

### 4.1 大模型与异构组件选型理由
考虑到学术 PDF OCR、公式 LaTeX 还原、神经交叉重排与百页教材向量化若依赖本地重型模型将带来严苛显存门槛与评审复现障碍，系统确立了 **“云端异构专长模型按需路由 + 本地轻量确定性算法计算”** 的总体技术路线（见表 4-1）：

| 能力维度 | 选定模型 / 算法组件 | 选型理由与工程对比分析 |
|---|---|---|
| **核心规划与流式工具编排** | 通义千问 `qwen-plus` | 原生具备稳定的并行 Function Calling、流式 `tool_calls` 分片重组与低首字延迟，适合 `Task Planner` 与多轮检索编排 |
| **深度推理与长文生成** | 通义千问 `qwen-max` | 在 20+ 文献图谱综述、Future Work 时间线逻辑研判与无幻觉论文框架生成上长上下文归纳质量显著更优 |
| **高频轻量原子任务** | 通义千问 `qwen-flash` | 高并发、低延迟、高性价比，用于首页元数据抽取、划词与批量块翻译、长期记忆提炼及 Critic 逐句核查 |
| **扫描件 OCR 与公式还原** | `qwen3-vl-plus` / `qwen-vl-ocr` | 针对无原生文本层扫描件（`v1_img.pdf`）与复杂矩阵公式，直接理解双栏版面并输出规范 Markdown 表格与 `$$...$$` LaTeX |
| **跨语言学术语义向量** | `text-embedding-v3` (1024维) | 中英文跨语种学术术语语义对齐能力突出，支撑“中文提问检索英文原文”与跨版本论文语义去重 |
| **神经交叉编码重排** | **`gte-rerank-v2`** | 单纯双塔向量与 BM25 RRF 对长句细微约束（如 `Transformer big` vs `base`、`Post-LN` vs `Pre-LN`）区分度有限；引入 Cross-Encoder 对 Query-Chunk 交互注意力打分，显著提升 Top-K 精度 |
| **混合检索与图论引擎** | `Rank-BM25` + `Chroma` + `NetworkX` | BM25 保障超参数字符（`β₁=0.9`、`P100`、`28.4`、`[11]`）零漏召回；`NetworkX` 图论计算 100% 确定性零幻觉 |

### 4.2 统一模型集成、流式工具重组与 Multi-Agent 协同协议
1. **支持流式 Function Calling 与审计追踪的容错客户端（`backend/app/llm/client.py`）**：
   - 基于 OpenAI 兼容协议封装指数退避重试机制（自动处理 `429` 限流与瞬时网络抖动），并通过调用栈与 `caller_scope` 上下文自动识别调用方智能体角色（`TaskPlanner`、`Orchestrator`、`CriticAgent`、`NeuralReranker` 等），写入线程安全的 200 条环形审计队列 `prompt_audit_log`。
   - 自研 `chat_stream_with_tools()`：在同一轮流式响应中同时重组分片 `delta.tool_calls`（当模型决定继续调工具时静默组装参数）与 `delta.content`（当模型进入最终综合回答轮次时通过 `on_token` 回调将每个增量 Token 即刻推送至前端 SSE 流），兼顾多轮工具编排与毫秒级流式阅读体验。
2. **12 项受控工具注册与 5 层学术安全护栏（`backend/app/agents/core.py` & `guardrails.py`）**：
   - 五大专职 Agent 共暴露 **12 个 `@tool` 标准工具**（覆盖文献检索、精读大纲、图表公式提取、外部搜文下钻、含金量筛选、前沿推荐、引用图谱构建、论文框架生成与架构绘图），支持并发工具调度与证据自动去重。
   - **5 层学术安全 Guardrails**：① 中英文 Prompt 注入与 XML 越狱拦截；② 学术造假/代写/抄袭指令拦截；③ API 密钥输出脱敏；④ PDF 间接提示词注入清洗（`sanitize_evidence_text`）；⑤ 越界 `[E#]` 引用锚点清洗与空证据强制拒答。并配备独立遥测环形缓冲供 3 页签审计抽屉实时观测。
3. **Planner-Executor-Critic 闭环协同**：
   - **Memory 层**：短期保留最近 6 轮对话并将超长历史异步滚动压缩为 `conversation_summary`；长期记忆自动提炼研究主题（`topic`）、关键事实（`fact`）与推荐偏好权重。
   - **Planner 层**：执行前先生成结构化 `ExecutionPlan`；若首轮检索后 `ctx.evidence` 为空且属于事实溯源类问题，自动触发 `replan_on_empty` 放宽词法约束重检索。
   - **Guardrails & Critic 层**：先剔除未登记在 `ctx.evidence` 中的越界引用标签，无证据时强制拒答；再由 `Critic Agent` 执行正则数值原串校验与 `qwen-flash` 逐句可信度打分。

### 4.3 八大核心工程与算法优化策略
1. **三级混合检索与多文献候选池均衡重排（`app/rag/retriever.py`）**：
   - 构建 **「Stage 1: BM25 词法（含希腊字母 `β₁↔beta 1` 双向展开）+ Chroma 稠密向量召回 → Stage 2: RRF 倒数秩融合与元数据/表格块加权 → Stage 3: DashScope `gte-rerank-v2` Cross-Encoder 深度语义重排（0.42 RRF + 0.58 Rerank 融合）」** 三级管线，当云端重排限流时无缝降级回 RRF。
   - 针对多篇长短悬殊论文（如 75 页 308 分块的 `GPT-3` 与 12 页 68 分块的 `GPT-1`）联合对比时的“长文挤占效应”，在送入 `gte-rerank-v2` 前后双重实施 **Per-Paper Candidate & Quota Balancing**，确保每篇选定文献的核心摘要与参数表格均能公平进入重排视野。
2. **两阶段语义去重与修订点自动 Diff（`app/dedup/service.py`）**：
   - 先用首页与末页 128 维 5-gram `MinHash` 指纹实现毫秒级初筛，命中候选后再计算 `text-embedding-v3` 余弦相似度；结合页边印记版本号（`v1` vs `v7`）与 `difflib` 差异块自动总结实质性修订（如英法 BLEU 从 `41.0` 更新为 `41.8`）。
3. **双栏阅读顺序恢复与 `MUPDF_LOCK` 并发安全保护（`app/parsing/`）**：
   - 将文本、表格、图表统一纳入通栏带识别与左栏→右栏排序算法 `_sort_reading_order`；设计全局可重入锁 `MUPDF_LOCK` 与单文献解析互斥锁，彻底消除 PyMuPDF C 扩展在多线程并发下的崩溃隐患。
4. **三模学术参考文献解析器与正向年份校验（`app/parsing/structure.py`）**：
   - 原生兼容数字编号 `[1]`、Alpha-Numeric 标签 `[ADG+16]` 以及依赖行级 `x0` 悬挂缩进聚类的 **ACL / ICML / NeurIPS 无编号格式**，并以 `arXiv ID` 头部 `YYMM` 校验出版年份。
5. **百页级超长文档流式批处理与内存管控（`app/parsing/pipeline.py`）**：
   - 对 100 页以上长教材（541 页《Understanding Deep Learning》）按每 25 页分批打开/释放句柄并显式 `gc.collect()`，按需执行网格线表格检测，约 **59 秒** 稳定完成全书 224 章节、10,376 版面块与 981 个公式抽取。
6. **20+ 论文引用图谱防误连算法与四档自适应角色分层（`app/graph/service.py`）**：
   - 引入“不同 `arXiv ID` 强排斥 + 逆向年份时间锁 + 全标题边界匹配”，杜绝子串重叠错连；针对 12 篇以上大图谱采用入度与 PageRank 72% 分位联合阈值自动划分「基石论文（keystone）」、「桥梁枢纽（bridge）」、「衍生论文（derivative）」与「独立文献」。
7. **确定性学术可视化转译与 AST 安全沙箱（`app/copilot/`）**：
   - Matplotlib 3D 雷达图在 `ast.NodeVisitor` 静态白名单审计与受限子进程中安全执行；同时自研确定性 `_df_to_tikz_pgfplots()` 与 `_df_to_mermaid_chart()` 转译引擎，将任意数值 CSV 零误差编译为可直接放入 LaTeX 论文的 `\begin{tikzpicture}\begin{axis}[ybar]...` 代码与实时可预览的 `Mermaid xychart-beta` 图表。
8. **单端口生产级 SPA 静态托管与 `.mjs` Worker 兼容（`app/core/spa.py`）**：
   - 支持 FastAPI 单进程同源托管前端 `dist` 与 `/api`（零 CORS 开销、SSE 零代理缓冲），并显式注册 `.mjs -> application/javascript` MIME 映射，解决 Windows 与 Ubuntu Nginx 默认将 PDF.js Worker 脚本识别为 `text/plain` 导致渲染空白的工程顽疾。

---

## 第五章 核心功能实现

### 5.1 全局研究专题分组与模块一（多模态解析 · 语义查重 · 复现评分）
左侧边栏顶部内置全局 **「研究专题切换器（Collections）」**（默认展示全部文献，预置 `Transformer 与大模型主干`、`RAG 检索与 Agent 推理`、`计算机视觉与 AI4S` 与 `官方极限评测专项` 4 个专题）：支持**一文多归属**（如 `Attention Is All You Need` 同时出现在前 3 个专题中），归档或删除专题**绝不删除任何原论文与笔记**；切换专题后，文献库、上传自动归组、精读、问答检索范围、引用图谱与前沿追踪自动联动隔离。

文献库 `LibraryView.tsx` 同时提供语义查重 **红/绿结构化 Diff 对照弹窗**（如 `v1` vs `v7` 准确检出 219 处删改 / 181 处新增 / 8 项关键数值与声明变动）、**GitHub 4 维可复现性评估卡**（`工程完备度 35 + 社区验证度 30 + 维护活跃度 15 + 论文披露度 20`，遇到 GitHub API 403 限流自动回退 HTML 解析），以及针对 **15 页纯扫描件 OCR（Paper #32：27 章节、169 块、4 表、4 图、8 公式、36 文献）** 的 6-KPI 模态总览与 LaTeX 一键复制。

![模块一实机界面：全局研究专题切换器、26 篇多排版文献库与复现评分](screenshots/library.png)

*图 2：模块一实机运行界面——左上角全局研究专题切换器、专题微胶囊、GitHub 复现性徽标与多模态解析统计*

### 5.2 模块二：Token 级流式抗幻觉问答与多文推理
前端 `AgentChatView.tsx` 采用三栏白盒布局：左栏维护会话列表与动态提炼的长期 Memory 标签；中栏支持 Token 级流式输出、GFM 对比表格、KaTeX 公式与可点击蓝底引用角标 `[E2 p.7]`；右栏通过 SSE 实时绘制 `Memory → Planner → Function Calling (gte-rerank-v2) → Critic` 执行轨迹。点击任意 `[E#]` 锚点即刻跨模块跳转至阅读器对应 PDF 页码并叠加黄色像素级坐标高亮框。

![模块二实机界面：抗幻觉溯源问答、可点击[E#]角标与白盒 Agent 执行轨迹](screenshots/chat.png)

*图 3：模块二实机运行界面——基于三级神经重排精确回答超参数、GPU 与 BLEU，并实时呈现长期记忆与 Agent 协同轨迹*

### 5.3 模块三：版式感知阅读、双向联动滚动、拖拽分栏与引文返回栈
阅读器 `ReaderView.tsx` 基于 `pdfjs-dist` 以 `2.25×~3×` 超采样渲染高清 Canvas 与透明 TextLayer。最新升级包含四项核心科研交互：① **中英双向同步联动滚动**（内置防回弹锁与 `rAF` 节流，左滚 PDF 或右滚译文按 `bbox` 锚点平滑跟滚）；② **无级拖拽分栏条**（支持 `32%–70%` 自由调节比例并实时显示浮标，双击一键复位 `51:49`）；③ **全模态内文引用一键跳转 + `← 返回原处` 历史栈**（无论是 PDF 原文 `[11]`、英文原文还是中文译文内联/段尾芯片均可直跳文末参考文献，并支持按钮或 `Alt+Backspace` 精准回到原页码、高亮框与滚动位置）；④ **AI 五维速读卡**（支持一键存入笔记或带入论文大纲），以及 260 DPI 框选 VLM 读图译解与双语 HTML（含 KaTeX）/ MD 导出。

![模块三实机界面：PDF.js 双栏拖拽联动阅读、标题树与双向引文跳转](screenshots/reader.png)

*图 4：模块三实机运行界面——左侧标题树、中部 PDF 原文与页边配对锚点、无级拖拽分栏条、右侧联动译文*

### 5.4 模块四：智能下钻下载、引用含金量筛选与 arXiv 推荐
检索与推荐工作台 `ScoutView.tsx` 集成两大核心链路：一是基于正文引用频次、语境实质性特征、顶会权重与外部被引数计算 `0–100` 综合含金量分，自动标记并支持一键剔除“应付式背景罗列引用”，批量下钻抓取核心文献 PDF 入库；二是通过 `Sickle` OAI-PMH 接口追踪 arXiv 最新提交，对含开源 GitHub 代码链接的论文给予 `+0.18` 易复现优先加权，融合本地向量相似度、点赞/踩偏好与多用户协同过滤生成个性化推荐理由。

![模块四实机界面：Sickle arXiv 动态追踪、开源 GitHub 优先加权与点赞交互](screenshots/scout.png)

*图 5：模块四实机运行界面——优先标注“含开源 GitHub 代码（易复现优先）”的最新 arXiv 推荐流与个性化推荐理由*

### 5.5 模块五：引用图谱 v3（等比正圆 4 布局）、领域综述与 Future Work 去伪
前端 `GraphView.tsx` 升级为 **v3 等比正圆拓扑画布**（消除 ECharts 同时设置 `width`/`height` 引发的节点椭圆畸变，实测 4 视口 × 3 布局下 `scaleX === scaleY === 1.000000`），提供 **星图力导 / 演进泳道 / 流派星云 / 核心同心** 四大布局、「角色色 / 流派色 / 年份色」三种配色模式、悬浮玻璃详情卡片、双篇演进路径追踪以及专题一键隔离建图。预置的两张图谱（26 篇全库图谱与 21 篇演进谱系图谱）均已生成完整带 `[P#]` 出处的领域综述（3,243 字 / 1,550 字）与去重 Future Work（5 条开放前沿 / 2 条已解决排除）。

![模块五实机界面：引用图谱 v3 等比正圆布局、流派着色与前沿方向洞察](screenshots/graph.png)

*图 6：模块五实机运行界面——ECharts 等比正圆拓扑渲染、基石/桥梁/衍生角色分层与 Future Work 前沿去伪*

### 5.6 模块六：无幻觉写作框架与多格式可视化 Copilot（含 TikZ / Mermaid）
写作辅助视图 `CopilotView.tsx` 打通论文起草到实验制图全闭环：一是联合本地库与 Crossref/Semantic Scholar/arXiv 实名候选池生成 **100% 零幻觉引用论文框架**；二是生成 Mermaid、TikZ、Graphviz 与 Matplotlib 四种架构拓扑图；三是上传或粘贴 CSV 实验表后，在 AST 安全沙箱中渲染**三维多层雷达图**与中英双语 Figure Caption，并在四页签面板中同步输出 **`LaTeX Booktabs` 三线表、`TikZ / PGFPlots` 矢量柱状图源码与实时渲染的 `Mermaid xychart-beta` 图表**；四是提供保留 LaTeX 公式不变的顶会级中译英润色。

![模块六实机界面：三维多层雷达图、双语图注与 TikZ / Mermaid 多格式代码生成](screenshots/copilot.png)

*图 7：模块六实机运行界面——从 CSV 一键于安全沙箱生成三维多层雷达图，并同步转化为 Booktabs、TikZ PGFPlots 与 Mermaid*

---

## 第六章 创新点与 AI 协同开发及 Prompt 审计说明

### 6.1 核心技术创新点与应用创新点
1. **技术创新点一 · 三级神经交叉重排与多文均衡抗幻觉闭环**：将希腊字母归一化的 `BM25`、`Chroma` 稠密向量、`RRF` 融合、多文候选配额均衡与 `gte-rerank-v2` 交叉编码重排结合，配合 `(page, bbox)` 物理锚点、正则数值硬核对及 `Critic` 逐句核查，在 11 道单篇/多篇/跨排版基准问答上实现 100% 准确率。
2. **技术创新点二 · 两阶段指纹向量语义去重与跨版本精确修订 Diff**：融合 5-gram `MinHash` 初筛、扫描件首页自动 VLM OCR 与稠密向量余弦判重，摆脱文件名限制并自动总结 `v1` 至 `v7` 的数值与文本修订点。
3. **技术创新点三 · 三模参考文献解析与 20+ 论文防时间倒流引文图谱算法**：统一解析数字编号、Alpha 标签与无编号悬挂缩进三种学术引文格式，结合“异号排斥 + 逆向时间锁”在 21 篇真实论文上零误连还原 77 条演进引用边。
4. **应用创新点一 · 全白盒可审计交互与全双向精读体验**：打通 `[E#] ↔ PDF 高亮框`、`[11] 悬停预览 ↔ References 双向跳转`、`双语同步滚动` 以及 `Token 级流式轨迹 + Prompt 审计台账`，消除科研人员对 AI 黑盒的不信任。
5. **应用创新点二 · 科研痛点直击闭环**：首创“语境实质性引用含金量筛选”、“GitHub 开源易复现加权推荐”、“Future Work 时间线去伪”及“CSV 一键四模态转译（3D 雷达图 + Booktabs + TikZ + Mermaid）”。

### 6.2 AI 辅助协同开发（Vibe Coding）与核心 Prompt 调优审计说明
本项目严格遵循 **“开发者主导系统架构与关键算法设计 + AI 编程助手协同加速工程实现与对抗式 UX 迭代（Vibe Coding）”** 的现代软件工程范式：
- **清晰的人机职责边界**：五层解耦数据模型、全局研究专题多对多隔离（Collections）、`MUPDF_LOCK` 并发锁、5 层学术安全 Guardrails 正则与清洗策略、ECharts 等比正圆几何变换、AST 沙箱白名单与全部自动化回归测试断言均由开发者自主建模制定与审查验收；AI 编程助手协助编写标准化接口样板、UI 样式迭代、边界单元测试及多视角红蓝对抗体验审计（用户/设计师/架构师视角），所有代码改动均通过 `ruff`、`eslint`、`tsc` 静态检查与实盘 HTTP 端到端核验。
- **核心 Prompt 工程化约束与迭代调优**：系统拒绝笼统自然语言提示词，核心策略包括：① **Planner 意图槽位与 Gap 重规划强约束**（JSON Schema 输出子查询与目标 `paper_ids`，检索空回或对比文献缺覆盖时自动二次规划）；② **Orchestrator 零外推铁律**（禁止预训练记忆补全未命中数字，所有事实句末强制绑定 `[E#]` 并经 Guardrails 清洗越界标签）；③ **学术双语翻译与 LaTeX 护盾**（温度锁定 `0.2`，显式占位保护 `$...$`、`\[...\]`、`\\begin{equation}` 与代码片段）；④ **Copilot 封闭文献池实名约束**（仅允许引用预检索实名校验池 `[R1]..[Rk]`，彻底杜绝幻觉参考文献）。
- **内置 3 页签实时「Prompt 审计台账」**：后端 `app/llm/client.py` 与 `app/api/audit.py` 原生拦截并统计每一次 LLM / VLM / Embedding / Rerank 调用，前端点击侧栏底部「审计」即可实时查看 **`Prompt 调用台账` | `Guardrails 安全护栏` | `Multi-Agent 工具总线 (12)`** 三大面板，支持 Bearer 鉴权一键导出完整审计 JSON。

![全链路 Prompt 审计台账实机界面](screenshots/audit.png)

*图 8：内置全链路「Prompt 审计台账」抽屉——实时记录各专职 Agent 模型路由、耗时、Token 消耗及可展开完整 Prompt 原文*

---

## 第七章 测试与部署

### 7.1 自动化回归测试与实盘端到端核验
除原 6 大套件外，本次国赛优化新增 **4 套专项测试**（`test_station1_guardrails_and_replan.py`、`test_station3_dedup_and_repro.py`、`test_station4_multimodal_parsing.py`、`test_collections.py`）并修复 `test_stage9_national_upgrades.py` 中 CSV→TikZ/Mermaid/Booktabs 测试，配合 Ruff 后端全量 **0 error** 与前端 `tsc + eslint + vite build` **0 error / 0 warning** 达成完整工程闭环：

| 新增 / 核心验证套件 | 用例数 | 关键实测结论 | 状态 |
|---|---:|---|---|
| `test_stage1.py` | 3 项 | 健康检查、JWT 鉴权、评审账号初始化、基础 Guardrails | **PASSED** |
| `test_collections.py` | 2 项 | 研究专题 CRUD、一文多组、删组不删原论文、IDOR 防护、前沿作用域隔离 | **PASSED** |
| `test_station1_guardrails_and_replan.py` | 6 项 | 中英注入/造假拦截、密钥脱敏、PDF 间接注入清洗、空证据拒答与 Gap 重规划 | **PASSED** |
| `test_station3_dedup_and_repro.py` | 3 项 | GitHub 仓库解析、4 维可复现性评分数学校验、真实 `v1 vs v7` 红绿 Diff | **PASSED** |
| `test_station4_multimodal_parsing.py` | 2 项 | 矢量/扫描/长书三模探测、OCR Markdown 公式块与表格/参考文献还原 | **PASSED** |
| `test_stage9_national_upgrades.py` (CSV 转译) | 1 项 | `±` 误差棒 CSV 解析、`TikZ/PGFPlots`、`Mermaid xychart-beta` 与 `Booktabs` 三线表 | **PASSED** |

### 7.2 26 篇多排版真实语料库与 21 篇大规模引用图谱实测
知识库预置并实测全量解析了 **26 篇真实学术文献**（涵盖官方 `1706.03762v7.pdf`、541 页深度学习教材《Understanding Deep Learning》提取 224 章节 / 10,376 版面块 / 981 公式、T6 四大出版商代表作 `IEEE SegNet` / `ACM XGBoost` / `Springer U-Net` / `Nature Pangu-Weather`，以及从 `Bahdanau NMT`、`ResNet`、`Adam`、`LayerNorm` 到 `BERT`、`GPT-1/2/3`、`RoBERTa`、`BART`、`DPR`、`RAG`、`ViT`、`RoFormer`、`LoRA`、`CoT`、`ReAct` 的完整演进谱系；同时保留未入库的 `v1.pdf` 与 `v1_img.pdf` 供现场实时上传核验语义去重与扫描件 OCR）。

在 21 篇核心演进论文构建的大规模局域引用图谱中，系统精确识别出 **77 条无误有向引用边**（图密度 `0.1833`），图论中心性分层结果与深度学习学术史高度吻合：
- **6 篇金色基石论文（Keystone）**：`Attention Is All You Need`（入度 `13`，PR `0.1615`）、`Adam`（入度 `8`，PR `0.1482`）、`BERT`（入度 `12`，PR `0.0810`）、`Layer Normalization`（入度 `5`，PR `0.0775`）、`Bahdanau NMT`（入度 `3`，PR `0.0605`）、`ResNet`（入度 `3`，PR `0.0564`）；
- **10 篇蓝色桥梁枢纽（Bridge）**：`GPT-2`（入度 `8` / 出度 `5`）、`GPT-1`（入度 `6` / 出度 `3`）、`RAG`（入度 `3` / 出度 `7`）、`GPT-3`（入度 `3` / 出度 `9`）、`BART`、`Transformer-XL`、`RoBERTa`、`DistilBERT`、`DPR`、`Chain-of-Thought`；
- **5 篇绿色前沿衍生论文（Derivative）**：`Pre-LN`（出度 `9`）、`LoRA`（出度 `8`）、`ViT`（出度 `6`）、`ReAct`（出度 `2`）、`RoFormer`（出度 `1`）。

### 7.3 11 题抗幻觉问答 Benchmark 评测结果
在 26 篇真实文献库与 `BM25 + Chroma + gte-rerank-v2` 三级混合重排架构下运行 `scripts/eval_qa_benchmark.py`（结果持久化至 `docs/qa_eval_report.json`），取得 **11/11（100.0%）通过率**：

| 题号 | 考察维度 | 关联真实文献 | 结果 | 耗时(s) | 引用锚点数 | Critic 可信度 |
|---|---|---|---:|---:|---:|---:|
| `Q1_authors_affiliations` | 单篇 · 作者与所属机构 | `1706.03762v7.pdf` | 通过 | 11.46 | 1 | 1.00 |
| `Q2_hyperparams_and_gpu` | 单篇 · β₁/β₂ 超参及 P100 GPU | `1706.03762v7.pdf` | 通过 | 17.45 | 4 | 1.00 |
| `Q3_bleu_comparison` | 单篇 · EN-DE / EN-FR BLEU 比对 | `1706.03762v7.pdf` | 通过 | 22.92 | 4 | 1.00 |
| `Q4_reference_11` | 单篇 · 参考文献 `[11]` 完整信息 | `1706.03762v7.pdf` | 通过 | 8.40 | 1 | 1.00 |
| `Q5_anti_hallucination_refusal` | 抗幻觉 · 虚构第9节硬件拒答 | `1706.03762v7.pdf` | 通过 | 19.06 | 3 | 1.00 |
| `Q6_multi_bert_vs_transformer` | 多篇对比 · BERT 承袭与抛弃 | `v7` + `BERT` | 通过 | 50.14 | 11 | 1.00 |
| `Q7_multi_gpt_ln_context_window` | 多篇对比 · GPT 演化/Pre-LN/窗长 | 5篇 Transformer 谱系 | 通过 | 61.35 | 10 | 1.00 |
| `Q8_t6_ieee_segnet` | T6 泛化 · IEEE TPAMI (SegNet) | `IEEE_TPAMI_SegNet` | 通过 | 29.91 | 9 | 1.00 |
| `Q9_t6_acm_xgboost` | T6 泛化 · ACM KDD (XGBoost) | `ACM_KDD_XGBoost` | 通过 | 25.72 | 5 | 1.00 |
| `Q10_t6_springer_unet` | T6 泛化 · Springer LNCS (U-Net) | `Springer_MICCAI_UNet` | 通过 | 17.26 | 2 | 1.00 |
| `Q11_t6_nature_pangu` | T6 泛化 · Nature 论文 (盘古气象) | `Nature_PanguWeather` | 通过 | 34.81 | 8 | 1.00 |

### 7.4 多形态高复现部署方案与安全防泄露保障
- **Docker 一键可复现部署**：根目录提供多阶段构建 `Dockerfile`（Stage 1 `node:20-alpine` 编译前端静态资源；Stage 2 `python:3.12-slim` 集成 `graphviz`、中文字体与健康探针）及 `docker-compose.yml`（持久化挂载 `./data` 卷），仅需配置 `.env` 后执行 `docker compose up -d --build` 即可在任意评审机器上一键拉起完整全栈环境。
- **在线演示地址与评审专用账号**：公网在线演示已部署于 https://scholar-agent-52420.app.workbuddy.host/?sharecode=J6BW65ES6M （免注册，评审期间保持在线可用）；评审专用测试账号为 `reviewer` / `Scholar-Review-2026`（支持通过环境变量 `REVIEWER_USERNAME` / `REVIEWER_PASSWORD` 覆盖配置）。
- **单端口云托管与 Ubuntu 生产级双模部署**：支持云应用平台直接以 `uvicorn app.main:app --workers 1` 单端口同源托管前端 `dist` 与 `/api`；同时在 `deploy/` 目录提供完整 `deploy.sh`、`scholar-agent.service` 与 `nginx.conf`（配置 `proxy_buffering off` 保障 Token 级 SSE 零缓冲推送、`client_max_body_size 120M` 支撑百页教材上传）。
- **零密钥安全防线**：`.gitignore` 与 `.dockerignore` 严格隔离 `.env` 密钥与本地运行态文件，公开仓库仅保留 `.env.example` 环境变量模板与完整依赖清单，经全量 Git 提交历史扫描确认零敏感密钥泄露。

---

## 第八章 总结与展望

### 8.1 项目总结
**ScholarAgent（智研助手）** 紧扣一线科研工作者的核心痛点，构建了一套集「多模态细粒度解析与语义去重、三级神经重排与 Token 级流式溯源问答、版式感知悬停预览与双语同步精读、引用含金量下钻与开源加权推荐、20+ 论文引用图谱挖掘与 Future Work 去伪、Crossref 零幻觉写作与 CSV 四模态可视化 Copilot」于一体的白盒化、可审计全栈科研多智能体平台。系统在 26 篇多排版真实语料、15 项端到端自动化测试与 11 题抗幻觉评测集上均取得 100% 通过率，具备开箱即用的工程落地与推广价值。

### 8.2 未来展望
1. **实验图表跨模态数值反演**：结合视觉大模型直接解析论文折线图与混淆矩阵 PNG 中的数值坐标点，纳入跨文献数值对比知识库。
2. **分布式任务队列与实验室级增量知识图谱**：平滑演进至PostgreSQL + pgvector + Redis 异步队列，支撑千篇级团队共享文献库的实时增量引文网络演化分析。
3. **Overleaf 双向协同编译插件**：打通从模块六无幻觉论文框架、`Booktabs` 三线表、`TikZ / PGFPlots` 脚本到一键在线编译完整 LaTeX PDF 稿件的最后一公里。
