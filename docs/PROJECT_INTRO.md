# ScholarAgent（智研助手）作品介绍文档

> **传智杯全国高校 AI 大模型创新应用挑战赛 · 全国总决赛参赛作品（匿名评审版）**  
> **主题**：智领科研 · 意图驱动：基于大模型与 Multi-Agent 架构的全流程科研助手应用系统

---

## （一）项目详情及使用方式

### 1.1 项目简介
**ScholarAgent（智研助手）** 面向前沿学术研究与论文写作全周期，从 0 到 1 构建了一套全栈 AI 科研多智能体工作台。系统采用「黄金 **4 · 4 · 4**」模块化界面设计与 **全局研究专题分组（Collections）**，贯通以下三大科研阶段共 12 项核心功能：

- **文献发现（4 项）**：`文献库`（本地 PDF 批量入库、MinHash+向量语义查重与 `v1/v7` 红绿 Diff、GitHub 4 维可复现性评分、多文横向对比矩阵）、`学术搜索`（arXiv / OpenAlex / S2 / Crossref 并发检索一键入库）、`前沿追踪`（4 维透明百分制前沿雷达与赞踩驯化）、`引文深挖`（引用含金量甄别与核心基石文献下钻）。
- **研读洞察（4 项）**：`论文精读`（PDF.js 超采样渲染、中英双向同步联动滚动、无级拖拽分栏、内文 `[11]` 一键跳转参考文献与 `← 返回原处` 历史栈、框选 260 DPI VLM 读图译解、五维 AI 速读卡）、`溯源问答`（三级混合检索 RAG + Gap 动态重规划 + 5 层学术安全护栏 + Token 级 SSE 流式回答与 3 页签审计台账）、`引用图谱 v3`（等比正圆 4 布局 3 着色模式 + 领域综述 + 时间线去伪未来方向）、`选题灵感`（四维审稿评估、实验蓝图与 Reviewer #2 压力测试）。
- **学术写作（4 项）**：`论文大纲`（实名校验参考文献池 + LaTeX/BibTeX 骨架导出）、`架构绘图`（Mermaid / Matplotlib / TikZ / Graphviz 多轮微调）、`数据图表`（CSV 交互直编，AST 安全沙箱产出 7 大顶会图型含 **3D 雷达图** PNG+SVG、Booktabs 三线表、`TikZ/PGFPlots` 与 `Mermaid xychart-beta`）、`学术润色`（LaTeX 公式零破坏护盾 + 中英顶会互译与审稿挑刺）。

### 1.2 在线演示地址、评审测试账号与开源仓库

| 访问入口 | 地址 / 凭据 | 说明 |
|---|---|---|
| **公网在线演示地址** | https://scholar-agent-52420.app.workbuddy.host/?sharecode=J6BW65ES6M | 评审期间保持在线可用（请保留 URL 中的 `sharecode` 参数） |
| **评审专用测试账号** | 用户名：`reviewer` &nbsp;/&nbsp; 密码：`Scholar-Review-2026` | 免注册直接登录，预置 28 篇多排版文献、4 个研究专题与 2 张完整引用图谱 |
| **GitHub 公开仓库** | https://github.com/liuchengfeng116-dev/scholar-agent | Public 仓库，保留完整开发提交历史、Dockerfile 与环境模板 |
| **技术文档（PDF）** | `docs/ScholarAgent_技术文档.pdf` | 21 页（≤30 页），完整阐述系统架构、AI 技术选型与评测指标 |

### 1.3 五步快速体验路线（评审推荐）
1. **登录与专题切换**：打开公网链接并使用 `reviewer` / `Scholar-Review-2026` 登录，点击左上角「全部文献」切换器，可按「Transformer 与大模型主干」「RAG 检索与 Agent 推理」「计算机视觉与 AI4S」「官方极限评测专项」独立筛选全站视图（一文可归多组，删组不删原 PDF）。
2. **查重 Diff、扫描 OCR 与 541 页长书**：在「文献库」点击顶部 `待去重` 的「比对并决策」体验 `Attention Is All You Need v1 vs v7` 的 LLM 修订总结与结构化红绿 Diff；筛选 `扫描件` 查看 15 页纯扫描件 OCR 解析结构（Paper #32）；查看 541 页《Understanding Deep Learning》教材的章节懒加载（Paper #6）。
3. **双语联动精读**：在「文献库」点击 Paper #1 的「精读」，体验左栏 PDF 与右栏中英译文双向同步滚动、中间无级拖拽分栏条（双击复位）、内文 `[11]` 一键无损跳参考文献及 `← 返回原处` 返回栈，并点击「AI 速读卡」一键存入笔记或带入大纲。
4. **抗幻觉溯源问答与审计台账**：进入「溯源问答」打开预置会话（如《对比 BERT、GPT-1/2/3 与原始 Transformer 架构演进》与《抗幻觉护栏拒答》），查看 `[文档·p.X]` 原文出处锚点与三路检索评分；点击左下角「审计」查看 3 页签 **Prompt / Guardrails / 12 工具全链路审计台账**。
5. **引用图谱 v3 与写作工作坊**：进入「引用图谱」切换「核心同心 + 年份色」查看 26 篇文献正圆拓扑与「领域综述 / 未来方向（5）」；进入「数据图表」选择「3D 雷达」点击「生成图表与图注」一键生成 PNG+SVG、双语图注、LaTeX 三线表、`TikZ/PGFPlots` 与 `Mermaid` 源码。

### 1.4 本地与 Docker 一键复现部署
```bash
# 方式一：Docker Compose 一键启动（推荐）
git clone https://github.com/liuchengfeng116-dev/scholar-agent.git
cd scholar-agent
cp .env.example .env   # 填入 DASHSCOPE_API_KEY 与 REVIEWER_PASSWORD
docker compose up -d --build
# 浏览器访问 http://localhost:8000

# 方式二：本地单端口启动（Python 3.11+ / Node.js 18+）
python -m venv .venv
.\.venv\Scripts\pip install -r backend/requirements.txt
cd frontend && npm install && npm run build && cd ..
cd backend && ..\.venv\Scripts\python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

---

## （二）项目亮点

### 2.1 技术创新点
1. **白盒 Multi-Agent 动态重规划与 12 项受控工具协同**：显式实现 Task Planning（意图拆解、并发 `@tool` 调度、检索空回/证据缺口触发动态重规划）与双层 Memory（短期 6 轮滑窗滚动摘要 + 长期科研画像），彻底摒弃单次 API 黑盒套壳。
2. **三级神经重排 RAG + 5 层学术安全 Guardrails + 3 页签全链路审计台账**：采用 `BM25 + Chroma 稠密向量 + RRF 融合 + gte-rerank-v2 交叉重排`，每条输出强制绑定 `(paper_id, page, bbox)` 物理锚点；配套 5 层安全护栏（中英 Prompt 注入/越狱拦截、学术造假拦截、密钥脱敏、PDF 间接注入清洗、越界引用 `[E#]` 清理与空证据拒答），并将每次调用的 Prompt、Token、工具与拦截记录沉淀至前端可检视审计台账。
3. **语义查重红绿 Diff 与 GitHub 4 维可复现性评估**：结合 MinHash 文本指纹与摘要向量余弦相似度识别跨版本论文（如 arXiv `v1` vs `v7`），同时输出 LLM 差异摘要与结构化红/绿行级 Diff，并对关联 GitHub 开源仓库自动执行 0–100 四维可复现性评分（含 API 限流 HTML 自动回退）。
4. **多视角等比正圆引用图谱 v3 与时间线 Future Work 去伪**：利用 NetworkX 的 PageRank、HITS 权威/枢纽度、介数中心性、Louvain 社区发现与 SPC 主演进路径挖掘领域基石；ECharts 等比正圆渲染（`scaleX === scaleY === 1.000`），提供星图力导 / 演进泳道 / 流派星云 / 核心同心 4 布局与角色色 / 流派色 / 年份色梯度；结合时间线与已发表论文自动标记已被攻克的旧方向（去伪台账）。
5. **AST 静态审计 + 进程隔离 Python 绘图沙箱**：将科研 CSV 数据安全转化为 7 大顶会图型（含去噪立体 3D 雷达图 PNG + 矢量 SVG）、Booktabs 三线表、Overleaf 可编译 `TikZ/PGFPlots` 与 `Mermaid xychart-beta` 图表，全程禁止危险系统调用。

### 2.2 应用创新点
1. **研究专题（Collections）全局隔离范式**：解决多方向科研文献混杂难题，支持一文多组共享关联、归档/删组不删原论文，一键联动全站筛选、问答检索范围、引用图谱建图与前沿追踪语义对齐。
2. **颠覆式双语双向联动精读体验**：融合 PDF.js 超采样渲染、防回弹双向同步滚动、无级拖拽分栏、内文引用 `[11]` 无损跳转与 `← 返回原处` 历史栈、框选高清 VLM 读图译解与五维速读卡，显著降低外文长论文阅读门槛。

---

## （三）AI 测试技术落地使用情况概述

本项目建立了一套覆盖「**代码规范 → 单元/集成回归 → 安全对抗 → 官方极限语料评测 → 无头浏览器端到端验证**」的立体化 AI 质量保障体系：

| 测试层级 | 工具 / 测试集 | 验证范围与量化结果 |
|---|---|---|
| **后端自动化回归（pytest）** | `test_stage1.py` 及 5 组核心回归用例 | **17 / 17 全部通过（100%）**：覆盖 JWT 与评审账号鉴权（3 项）、研究专题多组隔离（`test_collections.py`）、5 层 Guardrails 与 Gap 重规划（`test_station1`）、`v1/v7` 语义查重与 GitHub 四维复现评分（`test_station3`）、扫描件 OCR 与 541 页长书流式解析（`test_station4`）、CSV→TikZ/Mermaid/Booktabs 转化（`test_stage9`） |
| **5 层安全护栏对抗测试** | 中英 Prompt 注入 / 越狱 / 造假 / 密钥脱敏用例 | 自动拦截伪造实验数据请求与越狱指令；敏感 API Key（`sk-...`）入参自动脱敏；清洗 PDF 文本中的间接注入指令；证据不足时 100% 触发保守拒答 |
| **抗幻觉 RAG 问答基准评测** | 11 题多文档与跨域泛化评测集（涵盖 Transformer / RAG / IEEE SegNet / ACM XGBoost / Springer U-Net / Nature 盘古气象） | **11 / 11 通过（100%）**，每题输出完整 `[文档·p.X]` 物理页码锚点，支持一键点击高亮原文段落 |
| **官方 `pdf/` 极限用例实测** | `1706.03762v1` vs `v7`、`1706.03762v1_img.pdf`、541 页教材 | `v1 vs v7` 语义查重准确检出删改 219 行 / 新增 181 行；15 页纯扫描件 VLM OCR 提取 27 章节 / 169 块 / 4 表 / 4 图 / 8 公式 / 36 参考文献；541 页教材（224 章节 / 10,376 块 / 981 公式）`/structure` 懒加载响应 **`17.4 ms`** |
| **静态代码质量与构建门禁** | Ruff / TypeScript (`tsc -b`) / ESLint / Vite | 后端 `ruff check app tests` → **0 Error**；前端 `npm run lint` 与 `npm run build` → **0 Error / 0 Warning** |
| **UI 端到端与可视化核验** | Playwright（无头 Edge）+ 审计台账 | 自动登录并逐页巡检 12 大功能视图与交互状态（图谱等比正圆 `scaleX === scaleY === 1.000`、表格/公式/图注切换、3D 雷达与 TikZ/Mermaid 实时生成）；全仓 129 个文本文件安全与匿名扫描 **0 泄露、0 个人信息残留** |

此外，在研发与调优过程中采用 **AI 协同研发（Vibe Coding）+ 多视角对抗式 UX 审校工作流**：由开发者主导系统架构、安全护栏、算法设计与最终验收，结合 Prompt 迭代版本台账与真实测试数据闭环优化（详见 `docs/ScholarAgent_技术文档.pdf`）。

---

## （四）项目中涉及的关键技术

| 架构层次 | 核心技术 / 框架 | 作用与工程考量 |
|---|---|---|
| **前端交互与可视化** | React 18 + Vite + TypeScript + Ant Design 5 | 黄金 4·4·4 响应式科研工作台，类型安全且构建产物轻量 |
| **文档与图表渲染** | PDF.js（2.25×~3× 超采样）、KaTeX、ECharts、Mermaid.js | 双栏排版高保真渲染、数学公式实时排版、等比正圆多布局引用图谱、流程图与 `xychart-beta` 图表渲染 |
| **后端与实时通信** | FastAPI + Python 3.12 Async + SSE + APScheduler | 异步高性能 API 网关，Token 级 SSE 零缓冲流式输出，定时任务自动追踪 arXiv 前沿 |
| **Agent 编排与安全** | 自研 Multi-Agent Orchestrator + 12 `@tool` + Guardrails + Critic | 轻量化可控状态机：Task Planning 动态重规划、双层 Memory、AST 静态审计沙箱、3 页签全链路 Prompt 审计 |
| **异构大模型接入** | 通义千问模型簇（`qwen-plus` / `max` / `flash` / `vl-plus`、`text-embedding-v3`、`gte-rerank-v2`） | 按任务复杂度分级路由降低成本：规划/深度推理用强模型，快译/摘要用轻量模型，扫描 OCR 与读图用 VLM |
| **混合检索与图论引擎** | SQLite WAL + ChromaDB (HNSW) + Rank-BM25 + RRF + NetworkX | 稠密语义 + 稀疏关键词双路召回并神经重排；PageRank / HITS / 介数中心性 / Louvain 社区 / SPC 主干挖掘 |
| **文档解析与外部学术生态** | PyMuPDF + VLM OCR + MinHash + arXiv / Sickle OAI-PMH / OpenAlex / Semantic Scholar / Crossref / GitHub API | 矢量双栏 / 纯扫描 OCR / 541 页长书分批解析；真实元数据与参考文献实名校验，杜绝编造引用 |
| **部署与可复现性** | Docker（多阶段构建）+ docker-compose + Nginx + 单端口 SPA 托管 | 兼容云平台单端口直跑与 Linux 服务器生产级部署，数据卷持久化挂载 |

---

## （五）项目相关的图片/照片

![ScholarAgent 全栈 Multi-Agent 系统总体架构图](arch_diagram.png)
*图 1：ScholarAgent（智研助手）全栈五层 Multi-Agent 系统总体架构图*

![文献库与全局研究专题切换界面](screenshots/library.png)
*图 2：黄金 4·4·4 工作台与文献库视图——左上角研究专题切换器（4 大专题多视角隔离）、GitHub 复现性徽标、语义查重待审提示与多文横向对比矩阵入口*

![论文精读与双语同步联动分栏视图](screenshots/reader.png)
*图 3：论文精读双语对照工作台——左栏 1–3 级目录树与 PDF.js 超采样渲染，中间无级拖拽分栏条，右栏中英双向同步联动译文、内文引用 `[11]` 无损跳转与五维 AI 速读卡*

![抗幻觉溯源问答与透明证据面板](screenshots/chat.png)
*图 4：Multi-Agent 溯源问答界面——Token 级 SSE 流式回答、内联 `[文档·p.X]` 物理页码锚点及右侧透明展示的三路混合检索重排证据链*

![前沿追踪雷达界面](screenshots/scout.png)
*图 5：arXiv 前沿追踪雷达——基于研究专题对齐、开源代码可复现加权与赞踩反馈驯化的 4 维透明百分制推荐*

![多视角引用图谱 v3（核心同心与年份色）](screenshots/graph.png)
*图 6：引用拓扑图谱 v3——26 篇真实文献等比正圆渲染（「核心同心 + 年份色」模式），支持演进主干、路径追踪、带出处领域综述与去伪未来方向*

![数据图表工作坊与 3D 雷达图导出](screenshots/copilot.png)
*图 7：数据图表独立工作坊——CSV 交互直编经 AST 安全沙箱输出出版级 3D 雷达图（PNG+SVG）、中英双语 Figure Caption 及 Booktabs / TikZ / Mermaid 三格式源码*

![Prompt 与 Guardrails 三页签审计台账](screenshots/audit.png)
*图 8：3 页签全链路审计台账抽屉——完整记录 LLM Prompt 输入输出、Token 用量与耗时、5 层 Guardrails 拦截日志及 12 项受控工具调用明细*

---

## （六）项目之前是否发表过或获奖情况说明

- **获奖情况**：本项目为「**传智杯全国高校 AI 大模型创新应用挑战赛**」参赛作品，初版已在**复赛（省赛）阶段获奖并成功晋级全国总决赛**。
- **发表情况**：截至本次提交，本项目**未在任何学术期刊或会议公开发表论文，也未曾进行商业化发布或向其他赛事重复投递**。

---

## （七）项目原创性与优化升级说明

### 7.1 原创开发声明
本项目基于 **React 18、Ant Design 5、FastAPI、SQLite、ChromaDB、NetworkX、PDF.js、ECharts、PyMuPDF** 等主流开源基础框架构建；上层**全部业务代码、Multi-Agent 动态重规划与工具链、5 层学术安全护栏、三级神经重排 RAG、语义查重红绿 Diff、GitHub 4 维可复现性评分引擎、引用图谱 v3 布局算法、双栏双向联动精读器以及四大独立写作工作坊**均由参赛者独立设计、实现与联调测试，不存在抄袭或照搬现有开源成品项目的行为。

### 7.2 相对省赛初版的国赛决赛升级清单
为响应国赛总决赛更高标准的工程深度、场景创新性与用户体验要求，本版本在省赛初版基础上完成了以下系统性升级：

1. **信息架构与视觉升级**：全面重构为水生鹅卵石毛玻璃 **4·4·4 科研工作台**，拆分独立四大写作工作坊（论文大纲 / 架构绘图 / 数据图表 / 学术润色），显著降低认知负荷。
2. **新增全局研究专题分组（Collections）**：新增独立后端数据表与 CRUD 接口，实现多课题一文多组隔离、归档/删组不删原论文，全站 7 大核心页面联动筛选。
3. **Agent 安全与可审计底座强化**：升级 **5 层学术安全 Guardrails**、**Gap 动态重规划**与 **12 项受控 `@tool` 工具**；审计台账由单表升级为 **3 页签（Prompt / Guardrails / 工具）** 全链路可审计抽屉。
4. **语义查重 Diff 与 GitHub 复现性闭环**：从相似度数值提示升级为 **`v1 vs v7` LLM 差异摘要 + 结构化红绿行级 Diff 对照**，新增 **GitHub 4 维开源代码可复现性自动评分**（0–100，含限流自动回退）。
5. **双语联动精读体验跃迁**：新增防回弹双向同步滚动锁、无级拖拽分栏条（双击复位）、PDF/英文/中文跨视图 `[11]` 无损引用跳转与 `← 返回原处` 历史栈、以及五维 AI 速读卡一键联动笔记与大纲。
6. **引用图谱 v3 重构**：修复椭圆畸变实现严格等比正圆节点（`scaleX === scaleY === 1.000`），新增星图力导 / 演进泳道 / 流派星云 / 核心同心 4 布局与「年份色」梯度，优化领域综述与时间线去伪未来方向卡片。
