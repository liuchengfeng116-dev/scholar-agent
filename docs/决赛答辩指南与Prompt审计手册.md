# ScholarAgent（智研助手）全国总决赛答辩指南与 Prompt 审计手册

> 面向赛制要求：**4.3.c 决赛答辩机制（占决赛总分 30%：含代码架构讲解、Prompt 审计记录与现场 Demo 演示）** 及 **特别说明 3.4（AI 协同贡献与 Prompt 调优策略说明）**。

---

## 一、决赛现场答辩时间分配建议（以 8 分钟陈述 + 5 分钟评委提问为例）

### 1. 开场与痛点破题（0:00 – 0:50）
- **核心话术**：通用大模型在严肃科研场景存在三大硬伤——**版本混乱无法感知修订细节、双栏扫描与百页长书解析失真、跨文献推理编造数值与幻觉参考文献**。
- **架构定位**：ScholarAgent 并非 API 套壳，而是实现了 **Task Planning 自主规划 + 短长期双层 Memory + 11 项受控 Function Calling + 三级混合重排检索（BM25 + Chroma Dense + `gte-rerank-v2` Cross-Encoder）+ Critic 逐句核查 + 全链路 Prompt 审计** 的闭环科研工作台。

### 2. 核心代码架构讲解（0:50 – 2:30，对照代码目录现场展示）
- **统一大模型网关与 Prompt 审计层**（`backend/app/llm/client.py`、`backend/app/api/audit.py`）：
  - 基于 `contextvars` 与调用栈自动推断每次调用的 Agent 角色（`TaskPlanner`、`Orchestrator`、`NeuralReranker`、`CriticAgent`、`CopilotWriter` 等）；
  - 环形缓冲区记录最近 200 次调用的 **System/User Prompt 摘要、模型路由、输入输出 Token 与毫秒级延迟**，前端顶部点击「**Prompt 审计台账**」即可现场查阅并一键导出 JSON 审计单。
- **多智能体协同状态流**（`backend/app/agents/{planner,orchestrator,critic,guardrails}.py`）：
  - `chat_stream_with_tools` 同时兼容 Function Calling 多轮工具拼装与最终答案的 **Token 级 SSE 实时流式推送**；
  - 输出侧强制经历正则数值硬比对与 Critic 逐句可信度审查，无证据覆盖时触发 `unanswerable_guard` 严格拒答。
- **三级抗幻觉混合检索与多模态解析**（`backend/app/parsing/`、`backend/app/rag/retriever.py`）：
  - PyMuPDF 线程安全锁 `MUPDF_LOCK` + 双栏物理坐标聚类恢复阅读流 + 扫描件 Qwen-VL OCR + 541 页长书流式分批回收内存；
  - 检索层先做 **BM25 词法（含希腊字母别名展开）+ Chroma 向量 RRF 融合**，再经 **`gte-rerank-v2` Cross-Encoder 深度语义重排**，配合多文献配额均衡防止长书垄断召回。

### 3. 现场实机 Demo 杀手锏演示路线（2:30 – 6:30）
1. **语义去重与版本修订对比（45s）**：将 `1706.03762v1.pdf` 拖入已含 `v7` 的文献库 → 秒弹对比窗口（语义相似度 97.2%、智能建议保留更新版 `v7`、自动指出英法 BLEU 由 `41.0` 更新为 `41.8`）。
2. **Token 级流式抗幻觉问答 + `[E#]` 像素级跳页高亮（75s）**：在「抗幻觉 Agent 问答」现场提问或切换单篇/跨文对比会话 → 展示右侧实时推理轨迹、Token 流式输出 → 点击 `[E2]` 蓝色胶囊直达 PDF 第 7 页黄色高亮框定位原文 `Optimizer` 段落。
3. **21 篇大规模局域引用拓扑图谱与 Future Work 去伪（60s）**：切到「引用图谱与综述」→ 展示 **21 篇论文**构建的力导向图谱，鼠标悬停节点演示邻接脉络聚焦高亮，点击金色基石节点查看上下游指标，切换右侧「Future Work 前沿去伪」展示已自动排除被后续论文解决的旧设想。
4. **CSV 一键生成三维雷达图 + TikZ (`pgfplots`) / Mermaid 矢量脚本（40s）**：切到「写作与数据 Copilot」→ 展示 AST 沙箱渲染的三维雷达图、中英双语图注，以及一键切换复制 `LaTeX Booktabs`、`TikZ/PGFPlots` 与 `Mermaid xychart-beta` 源码。
5. **点开顶部「Prompt 审计台账」收尾（20s）**：现场打开抽屉展示刚才操作产生的真实 Prompt 调用链、异构模型分流（`qwen-max/plus/flash` + `gte-rerank-v2`）与 Token 成本统计，直接呼应决赛答辩要求。

---

## 二、核心 Prompt 迭代调优审计记录（应对评委 Prompt 审查）

| 模块 / Agent 角色 | 早期版本痛点（V1） | 调优后核心策略（V2/V3 现行版） | 量化改进效果 |
|---|---|---|---|
| **TaskPlanner**<br/>(`agents/planner.py`) | 复合问题（同时问作者 + $\beta_1/\beta_2$ + GPU + BLEU）只生成单一宽泛 query，导致部分实验细节漏检 | 引入**多子面拆解指令（Multi-Facet Sub-Query Splitting）**与英文学术关键词强制转换规则，将复合问题拆分为独立检索步骤 | 11 题官方基准评测集准确率提升至 **11/11 (100%)** |
| **Orchestrator**<br/>(`agents/orchestrator.py`) | 模型有时合并输出 `[E1, E2]` 或对首轮未命中的子问题草率断言“原文未提及” | 1) 强制规范独立引用格式 `[E1][E2]` 并配合前端正则归一化展开；<br/>2) 增加**“先分主题换词补检再下未提及结论”**的硬性约束；<br/>3) 若 `strict_grounding=True` 且首轮零工具调用，自动触发 `replan` 重规划拦截 | 彻底消除漏检误判与引用角标无法点击的问题 |
| **CriticAgent & Guardrails**<br/>(`agents/critic.py`, `guardrails.py`) | 面对论文不存在的诱导概念（如 *Dynamic Sparse Quantum Routing*）偶有顺着提问猜测 | 双层防护：输出侧正则剔除越界伪造编号 `[E99]` + 数值原文存在性核对 + Critic 逐句比对证据池，无支撑直接替换为**抗幻觉拒答声明** | 诱导幻觉陷阱题拒答准确率 **100%**，零参数编造 |
| **Graph Future-Work 去伪**<br/>(`graph/service.py`) | LLM 返回的 JSON 中 `supporting_papers` 偶现单字符串而非数组，导致前端列表渲染异常 | Prompt 严格定义 JSON Schema 示例，并在后端增加 `normalize_future_work` 类型幂等归一与前端 `Array.isArray` + `ErrorBoundary` 双重兜底 | 图谱探索零崩溃，旧想法排除链路清晰可查 |
| **Copilot 无幻觉写作**<br/>(`copilot/service.py`) | 直接让大模型写 Related Work 极易虚构年份、作者或不存在的 arXiv 论文 | 改为**“先检索校验建池、后受限编号写作、末置正则过滤”**：先从本地库 + Semantic Scholar + OpenAlex + Crossref 构建实名候选池 `[R1]..[R15]`，严禁引用池外文献，生成后二次校验剔除未授权键 | 导出论文框架中全部 References **100% 实名可查** |

---

## 三、AI 辅助编程（Vibe Coding）协同边界声明（对应特别说明 3.4）

1. **人类主导的核心架构与算法决策**：
   - 系统总体分层架构、数据库实体关系（`Paper / Section / Block / Reference / Chunk / CitationGraph / DuplicateRecord`）、双栏物理坐标排序规则、三模式参考文献正则解析器、`5-gram MinHash + Embedding` 双层查重阈值、引用含金量启发式评分公式、图谱时序防倒流匹配约束以及 AST 绘图安全沙箱白名单均由参赛者自主设计与验证定型。
2. **AI 工具协同提效环节**：
   - 借助 AI 编码助手加速 React + Ant Design 表单与抽屉样板代码编写、标准化类型定义生成、边界异常单测用例补齐及多轮 Prompt 措辞打磨；所有生成代码均经过参赛者逐行走读、`eslint` + `tsc` + `ruff` 静态检查与 `pytest` 实机集成验证。

---

## 四、评委高频提问应答锦囊（Q&A）

1. **问：你们是如何保证长文档（如 541 页教材）解析时不爆内存、检索时不淹没短论文的？**
   - **答**：解析侧采用按页流式分批解析 + `MUPDF_LOCK` 并发安全锁 + 每批显式 `gc.collect()` 释放位图内存，且长书跳过逐页 VLM 重度渲染；检索侧在 `retriever.py` 实现了 `per_paper_balance` 多文献配额保底机制，多篇对比时每篇目标论文保底入选最优片段，防止 541 页教材靠块数优势垄断 Top-K。
2. **问：为什么在 BM25 + Chroma 向量之上还要加 `gte-rerank-v2`？如果重排接口超时怎么办？**
   - **答**：双塔 Embedding 向量将 Query 与 Chunk 独立编码，对细粒度数值/否定词交互不够敏感；引入 Cross-Encoder（`gte-rerank-v2`）对 RRF 召回的候选集做 Query-Document 深度交叉注意力重排，能将目标超参数段落相关性拉开数十倍差距。同时代码实现了无感降级：若外部重排超时或限流，自动回退至结构加权后的 RRF 分数，保证服务 100% 可用。
3. **问：Python 绘图沙箱如何防止大模型生成恶意系统命令？**
   - **答**：`backend/app/copilot/sandbox.py` 在执行前先用 Python 标准库 `ast.parse` 静态扫描抽象语法树，严禁导入 `os / sys / subprocess / socket / requests / pathlib / open / eval / exec` 等危险节点，仅放行 `matplotlib / numpy / pandas / math`，并在独立子进程中设置硬超时与受限工作目录隔离运行。
4. **问：异构模型是如何做成本与延迟优化的？**
   - **答**：通过环境变量配置分级路由——高频批量翻译与摘要提炼走低延迟低成本的 `qwen-flash`；日常对话规划与工具调用走均衡型 `qwen-plus`；高难度领域综述、Future Work 交叉核验与顶会英文润色走旗舰 `qwen-max`；扫描件与复杂公式按需触发 `qwen3-vl-plus`；全量消耗均可在顶部「Prompt 审计台账」实时监控。
