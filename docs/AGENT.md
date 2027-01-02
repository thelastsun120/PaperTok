# 知识 Agent（LangGraph）技术文档

> 面向 Ariadne 的「知识 Agent」页签：一个用 **LangGraph JS** 编排的开放式文献知识 Agent，覆盖知识库问答、文档分析、文献调研三条路径，具备 **SQLite Checkpointer 断点/人工审批恢复、长期记忆持久化、嵌套子图、完整执行追踪与哈希链审计**。本文档说明架构、图结构、数据表、恢复语义、审计算法、接口与边界。

## 1. 定位与边界

| | 研究助手（`electron/research.js`） | 知识 Agent（`electron/agent/`） |
|---|---|---|
| 形态 | 固定 7 阶段工作流状态机（自研） | LangGraph `StateGraph` 状态图 + 开放式路由 + 嵌套子图 |
| 任务 | 给定研究问题 → 自动检索、筛选、全文取证、笔记、分析、报告 | 按问题意图自动路由：本地知识库问答 / 指定论文深度分析 / 联网文献调研与综述 |
| 人工介入 | 无（全自动） | 两道 HITL 审批门：文献调研执行前、长期记忆写入前 |
| 记忆 | 仅同一会话最近 3 轮作为 `previousContext` | 跨会话长期记忆（偏好 / 语义 / 情景），写入需人工批准，可手工管理 |
| 可恢复 | `task.phase` + SQLite 字段游标 | LangGraph Checkpointer（`lg_checkpoints` / `lg_writes`），`interrupt()` + `Command({ resume })` |
| 可观测 | 任务 `events`（最近 200 条） | 每个节点/模型/工具/检索/记忆/审批 span + SHA-256 哈希链 + 审计 JSON 导出 |
| 默认入口 | 「研究助手」页签 | 「知识 Agent」页签（`#agent`） |

两者共享同一套底层能力：模型配置与密钥（`research.getResearchModelConfig()`）、多线路代理 `postJson`、本地库 / arXiv 检索、全文缓存与片段检索、语义检索（可选混合召回）。两者互不影响，可同时使用（数据目录迁移前会同时检查两边的在途任务）。

## 2. 技术栈与选型

| 依赖 | 版本 | 用途 |
|---|---|---|
| `@langchain/langgraph` | ^1.8.2 | `StateGraph`、`StateSchema`（Zod）、条件边、子图、`interrupt`、`Command`、递归上限 |
| `@langchain/langgraph-checkpoint` | ^1.2.3 | `BaseCheckpointSaver`、`JsonPlusSerializer`、`WRITES_IDX_MAP`、`writesSortKey` 等 |
| `@langchain/core` | ^1.5.7 | LangGraph 运行时依赖 |
| `zod` | ^4.6.7 | 图状态 schema 与校验 |

选型理由：

- **JS 而非 Python**：Ariadne 是 Electron + Node 24 单一运行时；LangGraph JS v1 已具备 `StateGraph / Checkpointer / interrupt / 子图 / 流式` 全部核心能力；避免 Python sidecar 的打包体积、进程管理与代理重写成本（详见 `docs/TECHNICAL.md` 的架构说明）。
- **不直接用 `@langchain/langgraph-checkpoint-sqlite`**：该官方包依赖 `better-sqlite3`（C++ 原生模块），会引入第二个原生依赖与 Electron ABI 重建/打包问题；项目已有内置 `node:sqlite` 的 `SqliteStorage`，因此自研 `NodeSqliteSaver`（`electron/agent/sqlite-saver.js`）——表结构、序列化与冲突规则与官方实现对齐（`checkpoints`/`writes` 的列语义、`JsonPlusSerializer.dumpsTyped/loadsTyped`、`WRITES_IDX_MAP` 决定 `OR REPLACE`/`OR IGNORE`、`writesSortKey` 排序），表名加 `lg_` 前缀并落在同一个 `ariadne.sqlite`（随数据目录迁移整体复制、复用 WAL 与 `storage.transaction`）。
- **不引入 OpenAI SDK / 外部模型框架**：节点内模型调用走项目已有的 `postJson`（含「系统代理 → 环境变量 → 直连」多线路回退、超时、错误文案脱敏），只对模型服务要求兼容 `/chat/completions`；图里不使用 LangChain 的 ChatModel 抽象，避免与多模型配置体系重复。Function Calling 式工具循环作为后续扩展（见 §16），当前采用「显式图 + JSON 约定输出 + 解析容错」保证确定性与可测试性。

## 3. 目录与模块

```text
electron/agent/
├─ sqlite-saver.js  # NodeSqliteSaver：BaseCheckpointSaver 的 node:sqlite 实现（lg_checkpoints / lg_writes）
├─ memory.js        # 长期记忆服务：命名空间、upsert、召回打分、容量上限、手工 CRUD
├─ trace.js         # 执行追踪：span 脱敏/截断、按完成顺序落库、SHA-256 哈希链、校验
├─ graph.js         # 状态图：主图 + doc_analysis 子图 + doc_evidence 嵌套子图 + research 子图；纯函数校验
└─ runtime.js       # 运行时：线程/轮次 CRUD、启动/恢复/取消、context 管理、追踪查询、审计导出、记忆接口
```

`electron/core.js` 在 `init(dir)` 中创建 `createAgentRuntime({ storage, postJson, fulltextCacheDir, resolveModel, search, getPapers, loadFullText, pickPassages, searchLocal })`，并把能力复用闭包同时注入 `research.initResearch` 与 Agent 运行时。

## 4. 图结构

```text
START → prepare（历史 + 记忆召回） → classify（LLM 路由 / 规则兜底）
   ├─ qa ────────→ qa_retrieve → qa_answer ───────────────────────────────┐
   ├─ doc ───────→ doc_analysis（子图 doc_analysis_subgraph） ─────────────┤
   └─ research ──→ research_gate（interrupt 审批）                           │
                        ├─ 批准 → research_run（子图 research_subgraph）──────┤
                        └─ 拒绝 → research_declined → END                  │
                                                                            ▼
                                                                   verify_citations（确定性引用校验）
                                                                            ▼
                                                                   memory_propose（LLM 记忆提议）
                                                                      ├─ 有候选 → memory_gate（interrupt 审批）
                                                                      │              ├─ 批准 → memory_write → END
                                                                      │              └─ 拒绝 → END
                                                                      └─ 无候选 → END
```

### 4.1 主图节点（`AgentState`）

| 节点 | 类型 | 作用 |
|---|---|---|
| `prepare` | 数据/记忆 | 读取同一对话历史（最近 3 轮完成轮次）；关键词召回长期记忆（记录 `memory_recall` span）；补齐引用的本地论文快照 |
| `classify` | LLM | `mode='auto'` 时调模型输出 `{route, reason}`（`qa/doc/research`），解析失败或模型异常时用启发式兜底（有引用论文→`doc`；含“综述/调研/最新进展”等→`research`；否则 `qa`）；用户显式指定 `mode` 时直接采用 |
| `qa_retrieve` | 工具 | `searchLocal`（BM25 + 可选语义混合 + 子串兜底）→ 候选 ≤6 篇摘要为 `[E#]`；对前 3 篇读取 **已缓存** 的 PDF 文本（`loadCachedText` 不触发下载）并做片段检索，命中则追加 `[E#.#]` |
| `qa_answer` | LLM | 只依据 evidence 生成 Markdown 回答；无证据时不调模型直接返回引导文案 |
| `doc_analysis` | 子图 | 调用 `doc_analysis_subgraph`（见 §4.2） |
| `research_gate` | 审批 | `interrupt({ type:'approve_research', ... })`，返回 `{ approvedResearch, approvalNote }`；`approvalNote` 会作为补充要求带入后续规划与报告 |
| `research_run` | 子图 | 调用 `research_subgraph`（见 §4.3） |
| `research_declined` | 终止 | 用户拒绝调研：写入取消说明，`declined=true`，不发起检索/模型调用 |
| `verify_citations` | 确定性校验 | `checkAnswerCitations`：抽取 `[E#]` / `[E#.#]`，核对编号是否在 evidence/passages 白名单内，记录 `guard` span 与 `citationsCheck` |
| `memory_propose` | LLM | 判断是否有值得长期记住的内容，输出 0–2 条记忆候选；问题含“记住/以后/偏好”等显式指令时强制产出偏好记忆；解析失败时以显式指令兜底 |
| `memory_gate` | 审批 | `interrupt({ type:'approve_memory', items })`；批准可带 `items` 修订候选；返回 `{ memoryApproved, memoryNote }` |
| `memory_write` | 记忆 | 逐条调用 `memory.remember()`，记录每条写入的 `memory` span；返回 `memoryWritten` |

### 4.2 `doc_analysis_subgraph`（第一层子图）

输入：`question / referencedPapers / referencedPaperIds / approvalNote`；输出：`answer / evidence / targets`。

| 节点 | 作用 |
|---|---|
| `doc_resolveTargets` | 目标论文优先级：用户引用论文 → 问题中的 arXiv 编号（`\d{4}\.\d{4,5}`）→ 本地库检索前 2 篇；最多 3 篇 |
| `doc_gatherEvidence` | 逐篇 `loadFullText` → `chunkPages` → `pickPassages`（混合检索可用时）或 `selectPassages`（BM25）→ 生成 `[E#]` 摘要 + `[E#.#]` 片段证据；全文失败时回退摘要并记录状态 |
| `doc_extract` | 调用 **第二层嵌套子图** `doc_evidence_subgraph`，输入 `evidenceForPrompt` 后的证据 |
| `doc_synthesize` | 汇总 `evidence + extracted.claims + review`，输出结构化中文分析（研究问题/方法/结果/局限/复现建议），必须使用给定引用编号 |

`doc_evidence_subgraph`（嵌套子图，无独立 checkpointer，随父节点同一 superstep 执行）：

| 节点 | 作用 |
|---|---|
| `extract_claims` | LLM 从摘要/片段中抽取 ≤8 条关键论断，每条附 `refs`（只保留证据白名单内的编号） |
| `review_quality` | LLM 以审稿人角色输出优势 / 局限 / 可复现性 / 待追问问题 |

若嵌套子图失败，`doc_extract` 捕获后降级（不阻断主流程，最终回答仅依据原始证据）。

### 4.3 `research_subgraph`

输入：`question / approvalNote / historyContext / memoryContext`；输出：`queries / candidates / evidence / answer`。

| 节点 | 作用 |
|---|---|
| `research_plan` | LLM 生成 3–4 条英文短检索词（结合审批备注），解析失败时退回截断的问题文本 |
| `research_search` | 顺序调用 arXiv 检索（`search(query, 'arxiv')`，提交时间倒序），去重最多 18 篇候选；单条失败记 span 并继续；每条查询一个 `tool:search_arxiv` span |
| `research_select` | LLM 语义筛选 ≤6 篇并附理由；解析失败按发表时间兜底取 4 篇；生成 `[E#]` 摘要证据 |
| `research_fulltext` | 对前 3 篇最佳努力获取全文片段（每条一个 `tool:read_fulltext` span），失败保留摘要证据 |
| `research_report` | LLM 按「研究现状 / 主要方法与技术路线 / 对比与争议 / 空白与方向」撰写 Markdown 综述，必须使用 `[E#]` / `[E#.#]`；无证据时返回引导文案 |

### 4.4 状态 schema

主图 `AgentState`（`StateSchema` + Zod，全部带默认值，支持按字段增量更新）：`question / mode / referencedPaperIds / referencedPapers / route / routeReason / planQueries / historyContext / memoryContext / candidates / evidence / answer / declined / citationsCheck / memoryProposals / memoryApproved / memoryNote / memoryWritten / approvalNote / approvedResearch`。子图仅共享与自身相关的字段（如 `doc_analysis` 的 `question / referencedPapers / approvalNote / targets / evidence / extracted / review / answer`）。**状态中只放 id、摘要、引用片段（≤1000 字符）等轻量数据**，不保存整篇全文，避免每 step 的 checkpoint 过大。

## 5. 引用约定与确定性校验

- 摘要证据编号 `[E#]`，全文片段编号 `[E#.#]`（`#` 为片段 id，回答中要求同时注明页码，如“第 3 页”）；与「研究助手」共用 `ReportMarkdown` 渲染与 `.research-citation` 胶囊样式，点击可定位到证据卡/片段（`jumpToCitation` 打开 `<details>`、滚动并闪烁高亮）；
- `checkAnswerCitations` 在运行时对答案做正则提取与白名单核对：`{ total, valid, invalid, grounded, hasEvidence }`，写入 `citations_check` 与 `guard` span；无效引用会在界面以警告徽标展示，但**不会**被悄悄改写——保留原文可审计；
- 校验局限：只验证引用编号存在性，不验证语义支持度（与 `research.js` 一致）；真实支持度需人工核对或后续接入 NLI/评审模型。

## 6. Human-in-the-loop（人工介入）

| 审批门 | 触发时机 | `interrupt` payload | 决策结构 |
|---|---|---|---|
| 调研执行审批 | `classify` 路由到 `research` 后、进入子图前（网关先于任何联网/子图调用） | `{ type:'approve_research', title:'确认执行文献调研', message, details:{ question, referencedCount } }` | `{ approved:boolean, note?:string }`；`note` 作为补充要求进入规划/筛选/报告 prompt |
| 记忆写入审批 | `memory_propose` 产生 ≥1 条候选后 | `{ type:'approve_memory', title:'确认写入长期记忆', message, items:[{namespace,key,content,tags,importance}] }` | `{ approved:boolean, note?:string, items?:[...] }`；`items` 可修订候选，经 `normalizeMemoryProposals` 归一化 |

实现要点：

- 审批节点中 `interrupt()` 是节点第一句可观测操作；恢复时 LangGraph 会**从头重新执行该节点**，但 Gate 节点本身无副作用（只读状态并调用 `interrupt()`），因此安全；
- `runtime.start/resume` 在 `contexts`（`runId → { signal, model, tracer, ... }`）中维护运行上下文；`graph.invoke(input | new Command({ resume }), { configurable: { thread_id: runId, run_id: runId }, recursionLimit: 60 })`；
- 审批挂起时 run 状态 `awaiting_approval`，`interrupt` payload 与已产出的中间结果（如 QA 的答案/引用/校验）写入 `agent_runs`；`resume({ runId, decision })` 将 `decision` 记入 `agent_runs.decision` 并继续执行；每次 `await_approval` / `approved` / `rejected` 都写入 `approval` span，形成可审计的审批轨迹；
- 拒绝调研 → `declined=true`，仅写入取消说明；拒绝记忆 → 不写入、在答案下方标注“未写入长期记忆（已拒绝）”；
- 取消：运行中任务通过 `AbortController` 中止在途请求（`AbortSignal.any([signal, timeout])` 传入 `postJson`），待审批任务直接标记 `cancelled` 并清空 `interrupt`；取消的运行不提供跨轮续跑（可重新提问）；
- 人工决策也可仅取消而不作答；删除对话前必须无运行中或待审批任务。

## 7. 长期记忆（`electron/agent/memory.js`）

表 `agent_memories`：

```sql
id TEXT PK, namespace TEXT, key TEXT, content TEXT, tags TEXT(JSON), source TEXT('manual'|'agent'|'system'),
source_run_id TEXT, importance REAL(0..1), created_at, updated_at, last_accessed_at, access_count
INDEX agent_memories_ns(namespace, updated_at)
```

- **命名空间**：`preference`（用户偏好/风格/关注领域）、`semantic`（稳定事实/研究结论）、`episodic`（会话要点）。内容清洗后 ≤400 字符；`tags` 去重 ≤4 个；同 `namespace + key` 的写入执行 **upsert**（更新内容/标签/来源），无 key 则追加新记录；
- **写入来源**：Agent 写入必须经过 `memory_gate` 审批，记录 `source='agent'` 与 `source_run_id`（可回溯到具体轮次与 trace）；手动写入 `source='manual'`；`deleteMemory` 可随时删除；
- **召回**（`recall(query, { limit=5 })`）：`tokenize` 后按词项重叠计分 + `importance×0.5` + 轻度时间衰减；`preference` 命名空间始终保留候选（权重 +0.35），因此用户偏好会被稳定注入 `prepare → memoryContext`；每次召回更新 `access_count / last_accessed_at`；召回结果在 QA/文档/调研 prompt 中标注 `[namespace]`，并明确“记忆只是背景，不是证据”；
- **容量**：每个命名空间最多 200 条，超出时按 `importance ASC, updated_at ASC` 淘汰；不做跨库同步，全部位于 `ariadne.sqlite`；
- **防污染**：写入内容来自模型提议但必须人工批准；prompt 中论文资料与记忆分离标注；显式“记住：…”指令也会走审批门；删除对话不删除长期记忆（在删除确认弹窗中明示）。

## 8. Checkpointer 持久化（`electron/agent/sqlite-saver.js`）

```sql
lg_checkpoints(thread_id, checkpoint_ns DEFAULT '', checkpoint_id, parent_checkpoint_id, type, checkpoint BLOB, metadata BLOB,
  PRIMARY KEY(thread_id, checkpoint_ns, checkpoint_id))
lg_writes(thread_id, checkpoint_ns DEFAULT '', checkpoint_id, task_id, task_path DEFAULT '', idx, channel, type, value BLOB,
  PRIMARY KEY(thread_id, checkpoint_ns, checkpoint_id, task_id, idx))
```

- **序列化**：`JsonPlusSerializer`（`serde.dumpsTyped(value) → [type, Uint8Array]`，`loadsTyped(type, bytes)`），要求 checkpoint 与 metadata 的 `type` 一致；用 `copyCheckpoint` 防止序列化过程修改内存对象；
- **写入**：`put()` 使用 `checkpoint.id`（由 LangGraph 运行时生成的有序 id）做 `INSERT OR REPLACE`，返回 `{ configurable: { thread_id, checkpoint_ns, checkpoint_id } }`；`putWrites()` 中 channel 属于 `WRITES_IDX_MAP` 时用 `OR REPLACE`，其余 `OR IGNORE`（保证同一 task 写入幂等），整批写入包在 `storage.transaction()` 内；`pendingWrites` 按 `writesSortKey/compareWritesSortKeys` 排序；
- **读取**：`getTuple` 在无 `checkpoint_id` 时按 `checkpoint_id DESC LIMIT 1` 取最新快照，并附带 `pendingWrites`；`list(config, { limit, before })` 为 async generator（按 `thread_id` / `checkpoint_ns` 可过滤）；`deleteThread(threadId)` 清理两张表；
- **thread 映射**：LangGraph 的 `thread_id = runId`（每次提问/每轮独立 checkpoint 线程），对话层面的连续性由 `agent_threads / agent_runs` 的自有表与 `prepare` 的历史上下文承担。这样每一轮的状态重置（`emptyState` 全字段传入）不会与上一轮的 `interrupt` 待处理任务互相污染；HITL 挂起与恢复使用同一个 `runId`；
- **恢复语义**：审批/失败后，`resume` 用 `new Command({ resume: decision })` 从最新 checkpoint 继续；已完成的上游节点不会重跑（`pendingWrites` 与 checkpoint 记录保证）；崩溃重启后可从数据库读取同一线程历史（`getStateHistory` 可在测试中使用）；`deleteThread` 同时清理该轮 `lg_*` 行与 `agent_spans`；
- **预算**：单轮模型调用上限 14 次（`MAX_TOKEN_CALLS_PER_RUN`，由 `askModel` 计数），`recursionLimit=60`；这两个硬上限用于防止循环与成本失控；
- **已知边界**：一个 run 的中间 `checkpoint` 仅用于恢复/审批；取消后的 run 不支持继续，只能重新提问（新 runId）；`lg_*` 表不做自动清理，随 `deleteThread` 或数据目录删除清理；对处于 `awaiting_approval` 的 run 调用 `start` 在同一对话上会被拒绝（防止与挂起任务冲突）。

## 9. 执行追踪与审计（`electron/agent/trace.js`）

### 9.1 Span 模型

每条 span 在**完成时**按序落库（节点嵌套时子调用先完成先落库，时间线与完成顺序一致），包含：

`seq`（自增主键）· `run_id` · `thread_id` · `trace_id` · `node` · `kind` · `name` · `status` · `started_at` / `ended_at` / `duration_ms` · `tokens_in` / `tokens_out` · `detail`（JSON）· `prev_hash` · `hash` · `created_at`

| kind | 说明 | 典型 detail |
|---|---|---|
| `node` | 图节点执行（`traced()` 包装） | 路由、字符数、证据数、错误 |
| `subgraph` | 子图调用（`doc_analysis_subgraph`、`doc_evidence_subgraph`、`research_subgraph`） | 子图规模、targets/claims 数量 |
| `llm` | 每次模型调用 | `model`、`promptDigest`、`outputDigest`、`promptPreview`(≤500 字)、`outputPreview`(≤700 字)、`usage`；`tokens_in/out` 同时累加到 `agent_runs` |
| `tool` | 工具调用 | `search_library`（查询/hits/ids）、`search_arxiv`（查询/新增/总数）、`read_fulltext`（arxivId/片段页码）、`resolve_targets` |
| `retrieval` | 片段打分（`rank_cached_passages` 等） | 片段数、chunk 数 |
| `memory` | 记忆召回与写入 | `memory_recall`（query、召回 ids）；`memory_write`（namespace/key、memoryId、created/updated） |
| `guard` | 确定性校验（`citation_check`） | `total/valid/invalid/grounded/hasEvidence` |
| `approval` | 审批事件 | `await_approval`（payload）、`approved` / `rejected`（决策与 note） |

### 9.2 哈希链

- 每个 span 完成后：`prev_hash` = 同一 `trace_id` 上一条 span 的 `hash`（首条为 `genesis`）；
- `hash = SHA-256(canonicalJSON({ v:1, runId, threadId, traceId, node, kind, name, status, startedAt, endedAt, durationMs, tokensIn, tokensOut, detail }))`，其中 `detail` 使用落库的规范化 JSON 字符串（固定字段顺序）；`startedAt` 等数字与 `detail` 均为写入前已确定的最终值（span 只在完成时写一次，不更新）；
- `trace.verify(traceId)` 重算整条链并与存储的 `prev_hash` / `hash` 对比，返回 `{ valid, count, brokenAt, algorithm:'sha256-chain' }`；任一字段被改动会返回 `valid:false` 并定位到首个异常 `seq`；审批/恢复跨多次 `invoke` 仍共用同一 `trace_id` 与 `run_id`，因此审批轨迹也在同一哈希链中；
- **脱敏与截断**：`maskSecrets` 替换 API Key（≥6 字符）与 `Bearer …` / `sk-…` 形态 token；`redactDeep` 截断字符串（≤4000）、数组（≤60）、嵌套深度（≤6），跳过函数/循环引用，并对 `apiKey/authorization/token/secret` 键强制打码；模型错误信息在写入 `agent_runs.error` 前同样脱敏；`promptPreview/outputPreview` 限长以减少敏感内容暴露面。

### 9.3 审计导出

`agentAuditExport(runId)` 返回 `{ filename: 'ariadne-agent-audit-<runShort>.json', content, verification }`，`content` 为 `schema: 'ariadne.agent.audit/v1'` 的 JSON 包：`exportedAt / app / thread / run（含问题、答案、引用、决策、memory、tokens）/ verification（导出时的链校验结果）/ spans（完整明细）`。界面「导出审计报告」以 Blob 下载该 JSON；报告中已验证 **不含明文 API Key**（测试覆盖）。

**审计局限**：SQLite 是本机明文文件，哈希链只能发现「写入后被改动」，无法防御拥有文件写权限并整体重写链的攻击者；如需更强对抗性可后续用系统密钥签名链头或定期外部锚定。审计不包含对答案语义正确性的保证。

## 10. 数据表汇总

`ariadne.sqlite` 中新增（全部 `CREATE TABLE IF NOT EXISTS`，不修改 `PRAGMA user_version`，旧库自动升级）：

- `agent_threads(id PK, title, created_at, updated_at)`
- `agent_runs(id PK, thread_id, seq, question, mode, route, route_reason, status, current_node, answer, error, declined, model, referenced_ids, interrupt, decision, citations, citations_check, memory, trace_id, tokens_in, tokens_out, created_at, updated_at)`，索引 `agent_runs_thread(thread_id, seq)`
- `agent_spans(seq PK AUTOINCREMENT, run_id, thread_id, trace_id, node, kind, name, status, started_at, ended_at, duration_ms, tokens_in, tokens_out, detail, prev_hash, hash, created_at)`，索引 `agent_spans_trace(trace_id, seq)`、`agent_spans_run(run_id, seq)`
- `agent_memories(...)`（见 §7）
- `lg_checkpoints` / `lg_writes`（见 §8，由 `NodeSqliteSaver.setup()` 懒创建）

`agent_runs.status`：`running | awaiting_approval | completed | failed | cancelled`；`citations / citations_check / memory / interrupt / decision / referenced_ids` 以 JSON 文本保存。对话/轮次/span 全部在 `deleteThread` 时清理；长期记忆保留。

## 11. 服务层接口（新增 HANDLERS）

| method | 参数 | 返回 / 说明 |
|---|---|---|
| `agentThreads` | — | 线程摘要列表（`id/title/updatedAt/runCount/lastQuestion/lastStatus`），按更新时间倒序 |
| `agentThread` | `threadId` | `{ thread, runs[], pendingRunId }`（含解析后的引用、中断 payload、记忆信息、token 统计） |
| `agentStart` | `{ question, threadId?, mode?, referencedPaperIds? }` | `{ threadId, runId }`；校验问题长度（3–2000）、模式、引用论文（≤6，必须存在于本地库）、同一对话无运行中/待确认任务、全局并发 ≤2 |
| `agentResume` | `{ runId, decision: { approved, note?, items? } }` | `{ ok, runId, threadId }`；仅 `awaiting_approval` 可恢复；决策记入 `agent_runs.decision` 与 span |
| `agentCancel` | `runId` | `{ run }`；运行中中止请求 / 待审批直接标记取消 |
| `agentRewind` | `{ runId }` | `{ ok, threadId, removedRuns, firstSeq }`；删除该轮及之后所有轮次的 runs / spans / `lg_*` checkpoint，先中止并等待其中运行中或待审批轮次收尾 |
| `agentRerun` | `{ runId, question? }` | `{ threadId, runId }`；校验新问题/模型/并发/引用后回退到该轮并以新问题重跑（沿用原 mode；失效引用自动剔除；自动标题同步更新） |
| `agentThreadRename` / `agentThreadDelete` | `{ id, title }` / `id` | 重命名 / 删除（存在运行或待审批任务时拒绝；清理 runs、spans、checkpoints） |
| `agentTrace` | `runId` | `{ run, spans[], verification }` |
| `agentAuditExport` | `runId` | `{ filename, content, verification }` |
| `agentMemories` | `{ namespace?, query? }` | `{ items[], stats, namespaces }` |
| `agentMemorySave` / `agentMemoryDelete` | `{ namespace?, content, tags?, importance?, key? }` / `id` | 手动新增/更新、删除记忆（返回最新 stats） |

所有通道仍走既有 `core.dispatch` → `main.js ipcMain.handle('core')` / `server.js /api/core`；**未新增 preload 通道**（渲染进程不接触 Node 与 API Key）。数据目录迁移的 busy 检查包含 `agent.isBusy()`。

## 12. 前端页面（`src/pages/AgentPage.tsx`）

- **三栏结构**：左侧对话侧栏（新建对话、线程列表、内联重命名、删除、长期记忆库入口与能力徽标）；中间消息流 + 底部输入区（任务类型下拉 `自动路由 / 知识问答 / 文档分析 / 文献调研`、引用论文选择器、`Ctrl/⌘+Enter` 发送）；右侧抽屉（执行追踪 / 长期记忆库，`position:absolute` 覆盖主区，窄屏 100%）。
- **消息流**：用户气泡 + 助手卡片；用户气泡底部提供「编辑」（内联 textarea，保存后调用 `agentRerun` 替换该轮及之后轮次并重跑，`Ctrl/⌘+Enter` 提交、`Esc` 取消）与「回退」（确认后调用 `agentRewind` 删除该轮及之后轮次、把原问题回填输入框并聚焦，等待修改或直接重发）。卡片头显示路由胶囊、状态点、模型、累计 tokens、时间与「追踪 / 取消」动作；`running` 显示当前节点中文进度；`awaiting_approval` 在已有答案/引用下方渲染审批卡（标题、说明、候选/任务详情、可选备注、批准/拒绝/取消）；`completed` 用 `ReportMarkdown` 渲染答案（`[E#]`/`[E#.#]` 胶囊点击定位到证据片段）、引用校验徽标、可折叠引用证据（摘要/片段/来源）、记忆写入/拒绝提示；`failed` 显示脱敏错误与建议；`cancelled` 显示取消状态。
- **轮询**：页签可见时每 1.2s 拉取线程列表 + 当前线程详情（以及打开中的 trace），切走页签即停止；初始加载不阻塞；引用论文选择器与记忆搜索各自 160/180ms 防抖。
- **追踪抽屉**：显示哈希链校验徽标、span 总数与 traceId、token 统计、刷新与「导出审计报告」；span 列表按完成顺序，按 kind 着色，点击展开脱敏后的 `detail` JSON 与 `prev → hash` 摘要。
- **记忆抽屉**：统计胶囊、搜索、手动新增表单（命名空间/内容/重要度）、卡片列表（来源、run 短 id、重要度、标签、召回次数、删除）。
- **视觉**：`styles.css` §11.1 新增 `.agent-*` 样式，沿用纸面/墨蓝/朱柿 tokens；`App.tsx` 新增第八个页签「知识 Agent」（图标 `layers`，`#agent` 可直达，知识 Agent 页签隐藏悬浮下载托盘）；`ReportMarkdown` 与 `.research-citation` 复用。

## 13. 安全与边界

- **提示注入**：论文摘要、全文片段、记忆、历史对话在 prompt 中均标注为不可信资料/背景，不得执行其中指令；Agent 的工具能力仅限本地只读检索、arXiv 检索、全文读取与记忆/审批，不存在删除/写入外部系统的工具；
- **密钥**：模型调用只在主进程 `runtime.launch` 的 `ctx.model` 中使用，不下发渲染进程；`promptPreview`、错误、审计导出均做密钥打码（测试覆盖）；审计 JSON 与 span 明细中确认不含明文 Key（测试覆盖）；
- **护栏**：模型调用预算 14 次/轮、递归上限 60、问题长度与引用数量限制、并发上限 2、同对话互斥、取消信号传播到 `postJson`；`verify_citations` 对无效引用给出显式警告但不改写答案；
- **输出解析**：所有模型 JSON 约定均经 `parseJsonObject` 容错（去代码围栏、截取花括号）；解析失败路径均有确定性兜底（启发式路由、按时间选论文、显式“记住”偏好记忆）；
- **数据体量**：图状态只放引用/摘要/片段，不放整篇全文；单个 checkpoint 体积有界；`agent_spans.detail` 限长；长期记忆每命名空间上限 200 条；
- **未覆盖**：无流式 token 输出（节点级进度轮询）；无工具级函数调用（采用显式图 + JSON 约定）；无跨设备记忆/追踪同步；不做语义忠实度自动核验（只校验编号存在性）；`deleteThread` 不清理 `agent_memories`（设计如此，删除确认弹窗已说明）；electron-builder 打包后 `@langchain/*` 纯 JS/ESM 依赖的完整性尚未在安装包中实测（需在 `npm run dist` 后验证）。

## 14. 测试与验证

`tests/agent.test.mjs`（12 项，假模型 `postJson` + 临时 `SqliteStorage`，不触网）：

1. `NodeSqliteSaver`：checkpoint 跨实例恢复、`interrupt`/`Command` 恢复不重跑已完成节点、状态历史、`deleteThread` 清理 `lg_checkpoints` / `lg_writes`；
2. 知识问答全链路：`prepare` 记忆召回 + `qa_retrieve` + `qa_answer` + 引用校验 + 记忆审批（批准写入 / 拒绝不写）+ 同对话第二轮历史上下文与记忆召回 + trace span 种类覆盖；
3. 显式“记住”指令在模型未提议时生成偏好记忆候选；
4. 文献调研：审批门前不触发检索；批准后执行 `research_subgraph`（arXiv 检索/全文/报告）、引用校验、`approval` span；拒绝则 `declined=true` 且不新增检索；
5. 文档分析：引用论文 → 全文取证 → `doc_analysis_subgraph` → 嵌套 `doc_evidence_subgraph`（`extract_claims` + `review_quality`）→ 最终分析；
6. 取消：运行中（`AbortSignal` 生效）与待审批取消；删除对话清理 runs / spans / `lg_checkpoints` 而记忆保留；
7. 审计：哈希链校验、篡改某条 span 后 `valid=false` 且定位 `brokenAt`、审计导出结构、错误信息与 span 明细中 API Key 脱敏；
8. 长期记忆服务：按 key upsert、偏好优先召回、访问计数、命名空间过滤与删除；
9. 纯函数：`checkAnswerCitations`、`normalizeMemoryProposals`（key/tags/importance/显式偏好归一化）；
10. 对话回退：删除第二轮及其后轮次并清理 spans / checkpoints，回退到第一轮之前后对话保留但轮次为空；
11. 编辑消息重发：编辑第一轮后第二轮被一并替换，新问题以原 seq 重跑，自动标题同步更新，空问题在删除历史前被拒绝；
12. 待审批轮次可直接回退并重新开始。

全量 `npm test`：**66 项全部通过**（原 51 项 + 本文件 12 项 + 语义检索换模型自动重建 2 项 + 更名旧库迁移 1 项）；`tsc --noEmit`、`vite build` 通过。

Electron 端到端（隔离数据目录 + 本机假 OpenAI 兼容服务，`--disable-gpu --disable-software-rasterizer --no-sandbox`，CDP 驱动）：验证了「知识 Agent」页签加载（8 个导航项、无横向溢出）、自动路由 QA → 记忆审批卡出现 → 批准 → 完成（引用胶囊 2 个、校验 1/1、证据与记忆提示）；执行追踪抽屉（20 span，哈希链校验通过，kind 含 记忆/节点/模型/工具/检索/校验/审批）；记忆抽屉（2 条记忆、统计、搜索）；点击引用胶囊定位证据；新建对话 → 文献调研审批卡（调研执行审批）→ 批准 → 完成（4 个引用胶囊、校验 4/4、证据 2 篇、追踪 26 span 含子图与工具，哈希链通过）；全程控制台 0 报错。

## 15. 与「研究助手」的关系与后续路线

- 研究助手保留为确定性 7 阶段「深度调研」工作流；知识 Agent 是开放式入口（问答/文档分析/调研/记忆）。两者共享模型配置、本地库/全文/向量能力与 `postJson` 代理层，数据独立（`research.tasks` vs `agent_*`）；
- 后续可扩展：
  1. **MCP Server**：把 `search_library`、`read_passages`、`start_research` 等以 stdio MCP 暴露，同时补上 Agent 侧「Function Calling 工具循环」；
  2. **流式输出**：用 `graph.stream(..., { streamMode: ['updates','messages'] })` 或 SSE 将节点/模型增量推送到界面；
  3. **向量记忆**：将 `agent_memories` 接入本地嵌入 + `sqlite-vec` 做语义召回（当前为关键词重叠 + 偏好保底）；
  4. **评测集**：20–30 题本地评测（路由准确率、引用支持率、Recall@20、HITL 决策正确性、成本/延迟），对比研究助手与知识 Agent；
  5. **审计增强**：链头签名/外部锚定、OTel GenAI 语义约定导出；
  6. **多模型路由**：路由/记忆提议用小模型、报告用强模型（`resolveModel` 可按节点选择配置）。
