# ScholarAgent · 智研助手

> **智领科研 · 意图驱动：基于大模型与 Multi-Agent 架构的全流程科研助手应用系统**  
> 传智杯全国高校 AI 大模型创新应用挑战赛参赛作品（匿名评审版）

---

## 一、项目简介

**ScholarAgent（智研助手）** 面向前沿学术研究与论文写作全周期，从 0 到 1 构建了一套集 **研究专题多课题隔离、细粒度多模态 PDF 解析、语义查重与 GitHub 复现性评估、抗幻觉溯源问答、双栏拖拽联动精读、前沿追踪与引文深挖、引用拓扑图谱 v3 与无幻觉写作可视化工作坊** 于一体的全栈科研多智能体工作台。

系统彻底摒弃简单的单次 API 黑盒调用，显式设计并实现了 **Task Planning（含空回/缺口动态重规划）、双层 Memory（短期滑动摘要与长期研究画像）、Function Calling（12 项 `@tool` 受控工具并发调度）、Multi-Agent 协同（Planner / Parser / Retriever / Scout / Graph / Writer / Critic）**，以及 **Source Tracing（`(paper_id, page, bbox)` 物理锚点溯源）+ 5 层学术安全 Guardrails + 3 页签全链路 Prompt 审计台账**。

---

## 二、系统架构（黄金 4 · 4 · 4 工作台 + 全局研究专题隔离）

```mermaid
flowchart TB
  subgraph FE["前端 React 18 + Vite + TypeScript + Ant Design 5（水生鹅卵石毛玻璃 4·4·4 架构）"]
    WS["全局研究专题切换器（Collections：一文多组 / 归档与删组不删原论文）"]
    G1["文献发现：文献库 · 学术搜索 · 前沿追踪 · 引文深挖"]
    G2["研读洞察：论文精读（联动滚动/拖拽分栏/返回栈） · 溯源问答 · 引用图谱 v3 · 选题灵感"]
    G3["学术写作：论文大纲 · 架构绘图 · 数据图表（CSV→3D雷达/TikZ/Mermaid） · 学术润色"]
    WS --> G1
    WS --> G2
    WS --> G3
  end

  FE -- "REST + Token级 SSE 流" --> GW["FastAPI 网关（JWT 多用户隔离 + 单端口 SPA 托管）"]
  GW --> ORCH["Multi-Agent Orchestrator"]
  ORCH --> MEM["Memory 层（短期滚动摘要 + 长期研究画像）"]
  ORCH --> PLAN["Task Planner（意图拆解 · 并发调度 · Gap 动态重规划）"]
  PLAN --> TOOLS["12 项受控 @tool 专职工具集（Parser / Retriever / Scout / Graph / Writer）"]
  TOOLS --> CRITIC["Critic Agent + 5 层学术安全 Guardrails + 3 页签审计台账"]
  TOOLS --> SANDBOX["AST 静态审计 + 进程隔离 Python 绘图沙箱"]
  TOOLS --> EXT["外部学术接口：arXiv / Sickle OAI-PMH / Semantic Scholar / OpenAlex / Crossref / GitHub"]
  GW --> DB[("SQLite WAL + Chroma 向量库 + BM25 + gte-rerank-v2 语义重排")]
```

---

## 三、核心功能模块与国赛评分点对齐

| 模块 / 能力 | 核心亮点与技术实现 | 对应代码目录 |
|---|---|---|
| **全局研究专题分组（Collections）** | 解决多研究方向混杂痛点：**一文可归多组**，归档或删除专题**绝不删除原 PDF 与笔记**；切换专题自动联动文献库、上传归组、精读、问答检索范围、引用图谱一键建图与前沿追踪语义对齐 | `backend/app/api/collections.py`<br/>`frontend/src/App.tsx` |
| **文献库 · 查重 · 复现性与多模态解析** | 单篇/批量上传、星标与阅读状态管理、多篇横向对比矩阵（导出 LaTeX 三线表 / CSV）；**MinHash + Embedding 语义查重**（红/绿结构化 Diff 对照 `v1 vs v7`）；**GitHub 4 维可复现性评分**（0–100，含 API 限流自动 HTML 回退）；自动分流矢量双栏解析、**15 页纯扫描件 VLM OCR**（含 `\[...\]` 公式块识别）与 **541 页长篇教材**流式分批解析 + 显式 GC | `backend/app/dedup/`<br/>`backend/app/parsing/`<br/>`LibraryView.tsx` |
| **抗幻觉溯源问答（RAG + Guardrails）** | `BM25` + `Chroma` 稠密向量 + `RRF` + **`gte-rerank-v2` 交叉重排**（前端透明展示三路分数条）；**5 层学术安全 Guardrails**（中英注入/越狱拦截、学术造假拦截、密钥脱敏、PDF 间接注入清洗、越界 `[E#]` 清理与空证据拒答）；**Gap 动态重规划**与并发工具调度；Token 级 SSE 流式输出 + 3 页签 **Prompt 审计台账** | `backend/app/rag/`<br/>`backend/app/agents/`<br/>`AgentChatView.tsx`<br/>`PromptAuditDrawer.tsx` |
| **论文精读与双语联动** | **PDF.js 2.25×~3× 超采样渲染** + 1–3 级标题树与全文跨书秒搜；**中英双向同步联动滚动**（防回弹锁 + `bbox` 锚点跟滚）；**无级拖拽分栏条**（双击复位 `51:49`）；PDF 原文/英文/中文内文 `[11]` **一键跳转参考文献 + `← 返回原处` 历史栈**（`Alt+Backspace`）；框选 260 DPI VLM 读图译解；AI 五维速读卡（一键存入笔记 / 带入大纲）；双语 HTML（含 KaTeX）/ MD 导出 | `backend/app/api/reader.py`<br/>`ReaderView.tsx` |
| **学术搜索 · 前沿追踪 · 引文深挖 · 选题灵感** | 并发检索 arXiv / OpenAlex / S2 / Crossref 并一键批量入库（自动归入当前专题）；**4 维透明百分制前沿追踪雷达**（支持按专题隔离对齐、开源代码加权与赞/踩 Rocchio 驯化）；引用含金量甄别剔除背景顺带引用；**选题灵感工作坊**（四维审稿评估、可行实验蓝图、Reviewer #2 压力测试与四层定向真文献） | `backend/app/scout/`<br/>`DiscoverView.tsx`<br/>`ScoutView.tsx`<br/>`IdeaStudio.tsx` |
| **引用图谱 v3（正圆 4 布局）** | **NetworkX PageRank / 介数中心性 / Louvain 社区发现 / SPC 主演进路径**挖掘基石、桥梁与衍生节点；**ECharts 等比正圆渲染**（`scaleX === scaleY === 1.000`），提供星图力导 / 演进泳道 / 流派星云 / 核心同心 4 大布局与「角色色 / 流派色 / 年份色」梯度；悬浮玻璃详情面板、双篇演进路径追踪、一键导出 SVG/PNG/GraphML/MD、带出处综述与 **Future Work 时间线去伪** | `backend/app/graph/`<br/>`GraphView.tsx`<br/>`graphLayout.ts` |
| **四大独立学术写作工作坊** | ① **论文大纲**：实名校验参考文献池 + 分节编辑与 LaTeX/BibTeX 骨架导出；② **架构绘图**：Mermaid / Matplotlib / TikZ / Graphviz 多轮微调；③ **数据图表**：CSV 交互直编（自动识别 `±` 误差棒与越低越优列），AST 安全沙箱生成 **7 大顶会图型（含 3D 雷达图 PNG + SVG）**、Booktabs 三线表、Overleaf 可编译 **`TikZ/PGFPlots`** 与 **`Mermaid xychart-beta`**；④ **学术润色**：LaTeX 公式零破坏护盾 + 中英顶会互译与审稿人挑刺 | `backend/app/copilot/`<br/>`OutlineStudio.tsx`<br/>`DiagramStudio.tsx`<br/>`ChartStudio.tsx`<br/>`PolishStudio.tsx` |

---

## 四、官方测试用例与演示语料全覆盖说明

1. **语义去重与版本差异 (`1706.03762v1.pdf` vs `v7.pdf`)**：预置最新版 `v7`（Paper #1）及改名上传的 `v1` 待决记录（Paper #31），直接呈现结构化红/绿差异对照（删改 219 行 / 新增 181 行 / 8 项指标与声明变动）与智能保留建议。
2. **纯扫描件多模态 OCR (`1706.03762v1_img.pdf`)**：库内预置真实 15 页无文本层扫描件解析成果（Paper #32，`parse_mode=scanned_ocr`，27 章节、169 内容块、4 表、4 图、8 LaTeX 公式、36 参考文献）。
3. **541 页超长篇幅教材 (`UnderstandingDeepLearning_02_09_26_C.pdf`)**：Paper #6，分批流式解析 224 章节 / 10,376 块 / 981 公式，按需懒加载接口响应 **< 20 ms**。
4. **26 篇多排版真实语料 & 4 个预置研究专题**：覆盖 `Transformer 与大模型主干`（15 篇）、`RAG 检索与 Agent 推理`（6 篇）、`计算机视觉与 AI4S`（7 篇，含 IEEE SegNet / ACM XGBoost / Springer U-Net / Nature Pangu-Weather）与 `官方极限评测专项`（3 篇），其中 `Attention Is All You Need` 跨 3 个专题共享关联。

---

## 五、快速安装与运行指南

### 1. 环境要求与环境变量
- Python 3.11 或 3.12、Node.js >= 18
- 复制 `.env.example` 为 `.env` 并填入阿里云百炼 `DASHSCOPE_API_KEY`（`.env` 已加入 `.gitignore`，绝不入库）：
  ```bash
  cp .env.example .env
  ```

### 2. 安装依赖与启动
```bash
# 后端依赖
python -m venv .venv
.\.venv\Scripts\pip install -r backend/requirements.txt   # Linux/macOS 用 .venv/bin/pip

# 前端依赖与构建
cd frontend && npm install && npm run build && cd ..

# 单端口启动（同源托管前端 dist 与 /api）
cd backend
..\.venv\Scripts\python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```
- **Windows 开发模式一键启动**：运行 `scripts\start_dev.bat`。
- **自动化验证与评测**：
  ```bash
  cd backend
  ..\.venv\Scripts\ruff check app tests
  ..\.venv\Scripts\pytest tests/test_stage1.py -v
  ..\.venv\Scripts\pytest tests/test_collections.py tests/test_stage9_national_upgrades.py::test_csv_to_tikz_pgfplots_and_mermaid tests/test_station1_guardrails_and_replan.py tests/test_station3_dedup_and_repro.py tests/test_station4_multimodal_parsing.py -v
  ```

---

## 六、在线演示、Docker 容器化部署与评审测试账号

- **在线演示地址**：https://scholar-agent-52420.app.workbuddy.host/?sharecode=J6BW65ES6M （评审期间保持在线可用，免注册）
- **评审专用测试账号**（首次启动自动初始化，免注册直接登录）：
  - 用户名：`reviewer`
  - 密码：`Scholar-Review-2026`（部署时通过环境变量 `REVIEWER_PASSWORD` 配置）
- **Docker + Docker-Compose 一键可复现部署（推荐）**：
  ```bash
  cp .env.example .env
  # 编辑 .env 填入 DASHSCOPE_API_KEY 与 REVIEWER_PASSWORD
  docker compose up -d --build
  # 访问 http://localhost:8000
  ```
- **Linux 云服务器部署**：`deploy/` 目录提供 `deploy.sh`、`nginx.conf`（已禁用代理缓冲保障 SSE 零延迟）与 `scholar-agent.service`。

---

## 七、参赛信息与开源仓库

| 项目 | 说明 |
|---|---|
| 参赛形式 | 个人赛（**匿名评审版本**，不含个人姓名与院校信息） |
| 在线演示 | https://scholar-agent-52420.app.workbuddy.host/?sharecode=J6BW65ES6M （评审账号：`reviewer` / `Scholar-Review-2026`） |
| 作品介绍文档 | [docs/PROJECT_INTRO.md](docs/PROJECT_INTRO.md)（按国赛提交表单七项要求编写） |
| 开源仓库 | https://github.com/liuchengfeng116-dev/scholar-agent |
| 提交材料 | 源代码（Public 仓库）、技术文档 PDF（≤30 页）、1080p 普通话演示视频（5–8 分钟）、公网在线演示地址 |
