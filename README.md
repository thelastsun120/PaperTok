# Ariadne · arXiv 论文速览与本地研究工作台

**刷得动最新论文，查得清全文证据，写得出带引用的调研报告**

[![Electron](https://img.shields.io/badge/Desktop-Electron_45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/UI-React_19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/Language-TypeScript_7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Build-Vite_8-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![SQLite](https://img.shields.io/badge/Storage-SQLite_FTS5-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Node.js](https://img.shields.io/badge/Service-Node.js_ESM-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![LangGraph](https://img.shields.io/badge/Agent-LangGraph_JS-1C3C3C)](https://langchain-ai.github.io/langgraphjs/)

---

## 🆕 研究助手工作台升级

近期更新聚焦**仿 Codex 桌面端的研究助手**，把「刷论文」延伸到「查证据、做分析、出报告」：

- **工作台交互**：左侧栏管理分组与任务，支持新建、重命名、删除；右侧「产出」面板汇总报告，可在独立阅读器中查看、复制 Markdown、导出 `.md`；
- **全自动语义检索**：不再人工选文。模型生成 3–4 条英文检索词，从 arXiv 按最新提交时间（或本地库）召回，再由模型按语义相关性自动筛选最多 10 篇证据并给出理由；
- **PDF 全文与片段级引用**：自动下载入选论文 PDF，按页提取文本、分块并做 BM25 片段检索；报告支持 `[E#]` 摘要引用与 `[E#.#]` 片段引用，点击引用可定位并高亮对应片段；
- **结构化阅读笔记与多阶段分析**：逐篇生成研究问题、方法、数据集、贡献、结果、局限与概括；按检索词划分子主题，产出子主题分析与全局分析，再据此撰写报告；
- **本地语义检索（可选）**：设置页可开启「本地向量 + BM25」混合检索——本地嵌入模型在设备内为论文摘要与全文片段生成向量，存入 SQLite 向量库；研究助手取片段时并行召回 → RRF 融合 → 规则重排，不可用时自动退回纯 BM25；
- **多模型与资料引用**：设置页管理多套兼容 Chat Completions 的模型配置，研究页随时切换；支持引用本机文件（文本 / PDF 文本层）与本地论文库论文；
- **可恢复的阶段状态机**：`plan → search → select → fulltext → notes → analyze → report` 逐阶段落盘，失败、取消或重启后可从未完成部分继续，不重复已完成的检索、全文、笔记与分析。

---

## 🧠 知识 Agent（LangGraph 状态图 · HITL · 记忆 · 审计）

「知识 Agent」页签提供一个开放式的文献知识 Agent：不再是固定管线，而是由 **LangGraph `StateGraph`** 自主路由到三条路径，并在关键动作前请你审批、把结论写入可管理的长期记忆、把每一步记录进可校验的审计链。

- **自动路由**：`自动路由` 由模型判断意图（可手动指定 `知识问答 / 文档分析 / 文献调研`）：
  - **知识问答**：只读本地论文库（BM25 + 可选语义混合 + 子串兜底），答案带 `[E#]` / `[E#.#]` 引用，引用胶囊可点击定位证据片段；本地库无命中时给出下一步引导；
  - **文档分析**：对引用的论文（或问题中的 arXiv 编号 / 检索到的论文）获取全文、抽取片段，进入 **两层嵌套子图**（`doc_analysis_subgraph` → 嵌套 `doc_evidence_subgraph`：论断抽取 + 审稿式质量评审）后输出方法、结果、局限与可复现性分析；
  - **文献调研**：先弹出 **人工审批**（可补充检索要求），批准后才规划英文检索词、拉取 arXiv 最新论文、语义筛选、全文取证并撰写带引用的 Markdown 综述；拒绝则不发任何检索与模型调用。
- **Human-in-the-loop**：两道审批门——① 调研执行前 `approve_research`；② 长期记忆写入前 `approve_memory`（逐条展示候选与重要度，可批准 / 拒绝 / 带备注）。挂起状态由 Checkpointer 持久化，可稍后在任何时刻恢复；支持取消运行中或待审批任务。
- **长期记忆持久化**：SQLite `agent_memories` 表，分 `preference / semantic / episodic` 三个命名空间；每次回答前按关键词与重要度召回（偏好类始终参与）；新记忆只有经你批准才会写入并带 `source_run_id` 溯源；右侧「长期记忆库」抽屉可搜索、手动新增、删除（每命名空间上限 200 条）。
- **完整执行追踪与可审计**：每个节点 / 模型 / 工具 / 检索 / 记忆 / 审批事件落为带耗时的 span（含脱敏后的 prompt/输出摘要与 token 用量）；span 按序串成 **SHA-256 哈希链**，追踪面板可一键校验（篡改任一 span 即校验失败并定位）；可导出 `ariadne.agent.audit/v1` JSON 审计报告；API Key 与 Bearer/sk- 形态凭据全程脱敏。
- **持久化与恢复**：自研 `NodeSqliteSaver`（基于 Node 内置 `node:sqlite`，表 `lg_checkpoints` / `lg_writes`，结构与官方 LangGraph SQLite saver 对齐）随 `ariadne.sqlite` 保存；每轮独立 checkpoint 线程，审批恢复时已完成节点不重跑。
- **消息编辑与对话回退**：每条用户消息可「编辑」后保存并重新发送（该轮及其后轮次、回答与追踪被替换，以新问题重跑，沿用原模式与引用论文），或「回退」到该消息之前（删除该轮及之后轮次并清理 span / checkpoint，问题回填输入框再修改发送）；长期记忆不受影响。
- 详细设计与边界见 [`docs/AGENT.md`](./docs/AGENT.md)。

---

## 👀 界面概览

![Ariadne 发现页（浅色）](./docs/preview.png)

*浅色「文献卡片盒」：顶部图标导航 + 信息流工具栏，详细 / 平铺两种浏览模式；新版 frontdesign v2 界面*

![Ariadne 发现页（深色）](./docs/preview-dark.png)

*深色「夜读卡片盒」：跟随系统主题，也可在顶栏一键切换并记忆偏好*

---

## 🎯 为什么是 Ariadne？

做论文阅读与调研时，你可能遇到过这些情况：

| 场景 | 传统方式 | **Ariadne** |
| --- | --- | --- |
| 跟进最新论文 | 反复刷新 arXiv 列表、逐个打开摘要，**费时且容易遗漏** | 本地无限信息流，`↑` / `↓` 连续浏览；热门、为你推荐、随机三种模式 |
| 按方向找论文 | 在搜索页、会议页、方法页之间来回切换 | 探索页按领域、方法、任务、会议、学者进入专属信息流，目录来自 Papers with Code 快照 |
| 积累个人文献库 | 收藏散落在浏览器、笔记分散，**检索依赖网络** | SQLite 本地库 + FTS5 全文检索；收藏夹、笔记、BibTeX / TXT / CSV 导出；离线可浏览 |
| 调研一个主题 | 手动搜索、筛论文、读摘要、记笔记、写报告，流程割裂 | 研究助手自动完成检索、语义筛选、全文片段取证、结构化笔记与多阶段分析，生成带引用的中文报告 |
| 数据与隐私 | 数据上传云端，密钥托管在第三方 | 本地优先：论文、收藏、任务、报告存本机 SQLite；桌面端密钥用系统 `safeStorage` 加密 |
| 控制使用成本 | 全流程绑定单一在线模型，**调用次数不透明** | 支持本地或远程模型配置随时切换；任务每步事件可见，失败可断点续跑 |

> **Ariadne 不只是论文列表工具，而是一个本地优先的论文发现、阅读、收藏与研究工作台。**

---

## ✨ 核心特性

| | 特性 | 一句话说明 |
| --- | --- | --- |
| 🎞️ | **三种无限信息流** | 热门、为你推荐、随机模式，刷到底自动加载；详细 / 平铺视图切换，`↑` `↓` `K` `J` 浏览 |
| 🧭 | **探索与检索** | 领域、方法、任务、会议、研究者入口；关键词 / 作者 / 主题检索，支持字段、排序、数量与时间范围 |
| 🗂️ | **收藏夹与笔记** | 未分类与自定义收藏夹，论文独立笔记自动保存，按当前列表导出 BibTeX / 纯文本 / CSV |
| ⬇️ | **下载队列** | 后台单线程下载 PDF，右下角下载托盘实时显示进度，失败可重试，下载目录可自定义 |
| 🧠 | **无需训练的推荐** | BM25 召回、Rocchio 兴趣反馈、七维打分与 MMR 多样性重排，冷启动跨领域轮流展示 |
| 🖥️ | **研究助手工作台** | 仿 Codex 桌面端：分组 / 任务新建、重命名、删除；产出面板、独立阅读器、Markdown 导出 |
| 🔎 | **自动检索与语义筛选** | 模型扩展检索词，arXiv 最新或本地库召回，模型语义筛选证据并附理由；支持引用论文强制保留 |
| 📄 | **全文片段与页码引用** | 自动下载解析 PDF，按页分块并以 BM25（或可选的混合检索）选取片段；`[E#.#]` 引用可跳转高亮，失败自动回退摘要 |
| 🧲 | **本地语义检索（可选）** | 本地嵌入模型（bge-small / multilingual-e5）+ SQLite 向量库（sqlite-vec）；BM25 + 向量两路召回 → RRF 融合 → 规则重排；本地库摘要与全文片段自动建索引 |
| 📝 | **结构化笔记与多阶段分析** | 逐篇阅读笔记 → 子主题分析 → 全局综合分析 → 带引用报告；分析结果可折叠查看并随导出附带 |
| 🤖 | **知识 Agent（LangGraph）** | 开放式路由：知识库问答 / 文档分析（两层嵌套子图）/ 文献调研；`interrupt` 人工审批、SQLite Checkpointer 恢复、长期记忆库、SHA-256 哈希链执行追踪与审计导出、消息编辑重发与对话回退 |
| 🎛️ | **多模型配置** | 设置页管理多套模型（名称、地址、模型、密钥），研究页下拉切换；引用文件与本地库论文 |
| 🔒 | **本地优先与数据可控** | SQLite 保存全部用户数据，显式「更新」才联网；arXiv 串行限速，代理三线路自动回退 |

---

## 🔧 研究工作流

```mermaid
flowchart LR
    Q[研究问题] --> PLAN[plan 检索规划]
    PLAN --> SEARCH[search 候选召回<br/>arXiv 最新 / 本地 FTS5]
    SEARCH --> SELECT[select 语义筛选<br/>最多 10 篇证据]
    SELECT --> FULLTEXT[fulltext 全文处理<br/>PDF 下载 - 按页分块 - 片段检索]
    FULLTEXT --> NOTES[notes 结构化阅读笔记]
    FULLTEXT -. 全文不可用回退摘要 .-> NOTES
    NOTES --> ANALYZE[analyze 子主题与全局分析]
    ANALYZE --> REPORT[report 综合报告<br/>E# 与 E#.# 引用校验]
```

各阶段职责：

| 阶段 | 输入 | 产出 |
| --- | --- | --- |
| `plan` | 研究问题、最近轮次背景、引用论文标题、附件摘录 | 3–4 条英文检索词（最多保留 4 条） |
| `search` | 检索词、来源（arXiv 最新 / 本地库） | 去重候选论文，最多 40 篇；每条查询最多取 12 篇 |
| `select` | 问题、候选标题与摘要片段 | 最多 10 篇证据及每篇筛选理由；引用论文强制保留 |
| `fulltext` | 入选证据 | 下载并解析 PDF（最多 80 页），按页分块（约 1000 字符、重叠 120），每篇最多保留 4 个片段 |
| `notes` | 问题、标题、摘要、已选片段 | 结构化阅读笔记：研究问题、方法、数据集、贡献、结果、局限、概括 |
| `analyze` | 规划检索词、论文笔记 | 子主题分析（研究现状、一致点、争议点、空白、演化）与全局分析（概况、趋势、差异、展望） |
| `report` | 证据片段、阅读笔记、分析、附件 | 中文报告，校验 `[E#]` / `[E#.#]` 引用合法性；全文证据存在时至少引用一个片段 |

- 单个任务最多调用模型 **18 次**（规划 1 + 语义筛选 1 + 阅读笔记 ≤10 + 子主题 ≤4 + 全局分析 1 + 报告 1），模型请求超时 120 秒、单次最多 4000 tokens；
- 全文下载单文件 ≤40 MB、超时 60 秒、顺序执行且相邻请求间隔 ≥1.2 秒；缓存位于 `data/fulltext/`；
- 语义筛选只接受候选列表中真实存在的编号；全文下载或解析失败时该证据回退摘要，不阻塞任务；
- 引用文件最多 5 个、单文件最多 4 万字符，路径只保存在本地，不发送给模型。

---

## 📦 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 桌面壳 | Electron 45，隐藏系统标题栏与 `titleBarOverlay`，`contextIsolation` + `sandbox` + preload 白名单 + CSP |
| 界面 | React 19、TypeScript 7、Vite 8、纯 CSS 双主题（无 UI 框架） |
| 服务层 | Node.js ESM；`electron/core.js` 统一 `dispatch`，Electron 与浏览器预览共用同一套业务层 |
| 存储 | Node 内置 `node:sqlite`（WAL、FTS5、事务）；`records` 通用 KV、`papers` 全文索引、`behavior_events`、`embeddings` 向量表（`sqlite-vec` 加速，不可用时精确扫描）、`agent_threads / agent_runs / agent_spans / agent_memories`、`lg_checkpoints / lg_writes`（LangGraph Checkpointer） |
| 网络 | `undici`（ProxyAgent），按「系统代理 → 环境变量 → 直连」自动回退；arXiv 串行限速 ≥3 秒 |
| 论文数据 | arXiv Atom API、`arxiv.org/pdf`；Papers with Code 目录快照与实体论文增强 |
| 研究助手 | 显式阶段状态机、兼容 Chat Completions 模型服务、`unpdf`（pdf.js）PDF 文本提取、BM25 片段检索、可选混合检索（RRF + 重排） |
| 知识 Agent | `@langchain/langgraph` 1.8（`StateGraph` / `StateSchema` + Zod）、`@langchain/langgraph-checkpoint` 1.2 的序列化与写冲突规则；自研 `NodeSqliteSaver` 适配 `node:sqlite`；`interrupt` / `Command` 人工审批与恢复；哈希链审计；长期记忆 SQLite 表 |
| 语义检索（可选） | `@huggingface/transformers` + ONNX 本地嵌入（q8，bge-small-en-v1.5 / multilingual-e5-small）、`sqlite-vec` 向量索引、RRF 融合；纯本机推理，无网络请求 |
| 构建分发 | `electron-builder`：Windows NSIS 安装版 / Portable 便携版，另支持 macOS、Linux 目标 |
| 测试与诊断 | `node --test`、`tsc --noEmit`、`electron --smoke`、`scripts/net-diag.mjs` 分层网络诊断 |

---

## 📂 项目目录

```text
arxiv_desktop/
├─ electron/
│  ├─ main.js            # Electron 主进程：窗口、IPC、safeStorage 密钥、代理探测、--smoke
│  ├─ preload.cjs        # contextBridge 白名单（invoke 与研究/数据目录通道）
│  ├─ core.js            # 统一业务入口：HANDLERS、arXiv 抓取、信息流、收藏、下载、数据迁移
│  ├─ research.js        # 研究助手运行时：阶段状态机、任务/分组/模型配置、证据与引用校验
│  ├─ agent/             # 知识 Agent（LangGraph）
│  │  ├─ graph.js        #   主图（路由/审批/校验/记忆）+ 文档分析子图 + 嵌套证据子图 + 调研子图
│  │  ├─ runtime.js      #   运行时：线程/轮次、启动/恢复/取消、追踪、审计导出、记忆接口
│  │  ├─ sqlite-saver.js #   NodeSqliteSaver：基于 node:sqlite 的 LangGraph Checkpointer
│  │  ├─ memory.js       #   长期记忆：命名空间、upsert、召回打分、容量上限
│  │  └─ trace.js        #   span 脱敏落库、SHA-256 哈希链、校验
│  ├─ fulltext.js        # 研究全文：arXiv PDF 缓存、按页解析、分块、BM25 片段检索
│  ├─ embeddings.js      # 本地嵌入模型：模型加载与下载、前缀规则、批量推理
│  ├─ vectorstore.js     # SQLite 向量存储：sqlite-vec kNN + 精确余弦扫描兜底
│  ├─ hybrid.js          # 混合检索纯函数：RRF 融合、片段分数重排
│  ├─ semantic.js        # 语义检索服务：配置、后台索引队列、混合召回与降级
│  ├─ attach.js          # 引用文件读取：文本与 PDF 文本层提取
│  ├─ recommend.js       # 推荐：BM25 召回、Rocchio 画像、七维打分、MMR
│  ├─ lexical.js         # 分词与兴趣向量
│  ├─ storage.js         # SQLite 存储、FTS5、旧 JSON 迁移
│  ├─ cache.js           # 两级缓存（L1 内存 + L2 SQLite）
│  ├─ pwc.js / catalog.js# Papers with Code 增强与目录快照
│  └─ feed-sync.js       # 最新页刷新与历史分页游标合并
├─ src/
│  ├─ App.tsx            # 八页签外壳：发现 / 探索 / 检索 / 收藏 / 下载 / 知识 Agent / 研究助手 / 设置
│  ├─ api.ts / types.ts  # 调用层与类型定义
│  ├─ pages/             # Feed / Explore / Search / Library / Downloads / Agent / Research / Settings
│  ├─ components/        # PaperDetail / FolderPicker / DownloadTray / ReportMarkdown / Icon
│  └─ styles.css         # 双主题样式
├─ server.js             # 浏览器预览服务器（127.0.0.1:8790 + /api/core）
├─ scripts/net-diag.mjs  # 分层网络诊断
├─ tests/                # research / recommendation / feed-sync / hybrid / agent 测试（node --test）
├─ docs/                 # TECHNICAL.md / AGENT.md / RESEARCH_AGENT.md / preview*.png
└─ data/                 # 运行时数据（已 gitignore）：ariadne.sqlite、pdfs/、fulltext/、models/
```

---

## 🚀 快速开始

### 1. 下载安装版

前往 [GitHub Releases](https://github.com/thelastsun120/Ariadne/releases) 下载适合你系统的安装文件：

| 文件 | 适用场景 |
| --- | --- |
| `Ariadne-Setup-x.x.x.exe` | Windows 安装版，支持自定义安装目录，自动创建桌面与开始菜单快捷方式 |
| `Ariadne-Portable-x.x.x.exe` | Windows 便携版，无需安装，直接运行即用，适合 U 盘或不想写入系统的场景 |

双击运行 `.exe`，按向导完成安装，之后从桌面或开始菜单启动。

> Windows 首次运行可能提示「Windows Defender SmartScreen 已阻止不认识的应用」，点击「更多信息」→「仍要运行」即可。这是由于软件暂未进行代码签名，不影响使用。

**首次运行**：默认本地库为空，请在发现页点击「↻ 更新」从 arXiv 拉取首批论文（建议先拉取 50–100 篇）。随后在「设置 → 模型服务」配置模型，即可使用研究助手。

### 2. 从源码运行

需要 Node.js 22+（项目使用内置 `node:sqlite`）与 npm：

```powershell
npm install
npm run build

npm start          # 启动 Electron 桌面端
# 或
npm run preview    # 启动浏览器预览：http://127.0.0.1:8790
```

Electron 与浏览器预览共用同一套 `electron/core.js` 服务层；预览端使用 `data/` 或 `ARIADNE_DATA` 指定的数据目录，密钥仅保存在预览进程内存中。

```powershell
npm test           # 运行全部 node --test 测试
npm run dist       # 打包安装版与便携版
npm run smoke      # Electron 冒烟检查（页面加载与研究助手/设置导航）
```

---

## 🔧 模型配置与研究助手

在「设置 → 模型服务」添加模型配置，需要填写：

1. **配置名称**：用于在研究助手的模型下拉中识别；
2. **API 地址**：兼容 Chat Completions 的服务地址，可填写带 `/v1` 的基础地址，也可填写完整 `/chat/completions` 地址；
3. **模型名称**；
4. **API Key**（可选）：远程地址使用 API Key 时必须启用 HTTPS；本机回环地址不要求。

保存后可「设为当前」。桌面端按配置 id 使用 Electron `safeStorage` 加密密钥并存入应用配置；浏览器预览端只保存在内存。研究助手输入框的「模型」下拉可随时切换，新建任务与继续任务使用当前模型。

本地模型服务示例（如 Ollama）：

```text
API 地址：http://127.0.0.1:11434/v1
模型名称：按本机已安装模型填写
```

### 语义检索（可选，本地向量 + BM25 混合）

在「设置 → 模型服务 → 语义检索」的「检索模式」下拉中选择本地模型即开启：

1. `关闭（仅 BM25 关键词）` 之外提供两个本地模型：`bge-small-en-v1.5`（约 35 MB，英文论文推荐）与 `multilingual-e5-small`（约 120 MB，支持中文问题直接检索英文论文，慢 2–3 倍）；
2. 首次选择会自动下载模型到数据目录 `models/`，随后在后台为本地库全部论文摘要与 `data/fulltext/` 中已解析 PDF 的全文片段建立向量索引（界面上有下载与建索引进度）；之后新增论文、新解析的 PDF 自动增量补齐，重启不重算；更换模型会自动清除旧模型向量并后台重建新模型索引，无需手动操作；
3. 开启后：研究助手全文阶段按「BM25 Top20 + 向量 Top20 → RRF 融合 → 归一化分数重排 → 去重取 Top4」选取证据片段；「本地库」来源的候选论文召回同样使用 RRF 混合；
4. 模型未下载、索引未完成、嵌入失败或手动切回「关闭」时，所有路径自动退回纯 BM25；关闭后不加载模型、不发起网络请求；设置页只保留检索模式与模型下载，不含手动重建或清除索引按钮。

研究助手界面要点：

- **新建任务**默认归入当前选中分组，输入框可切换归属分组与来源（默认 `arXiv（最新）`，可切到本地库）；
- **引用文件**选择本机文本、Markdown、LaTeX、BibTeX、CSV/TSV、JSON/YAML、代码或 PDF；**引用论文**从本地论文库搜索并勾选最多 12 篇；
- 失败、中断或取消的任务点击「从已保存进度继续」，从当前阶段未完成部分续跑；
- 报告中 `[E#]` 与 `[E#.#]` 为可点击引用；证据详情展示筛选理由、页码片段与摘要，全文失败时标注原因；
- 同一任务内事件最多保留最近 200 条，最多同时运行 2 个研究任务。

### 知识 Agent（LangGraph）

在顶部导航进入「知识 Agent」（`#agent`），使用当前激活的模型配置（与「研究助手」共用「设置 → 模型服务」）：

1. **提问方式**：输入问题并选择任务类型（默认「自动路由」，也可指定「知识问答 / 文档分析 / 文献调研」）；按需点「引用论文」从本地库选择最多 6 篇；`Ctrl/⌘ + Enter` 发送；
2. **知识问答**：检索本地库摘要（对已缓存 PDF 的论文自动加上全文片段），回答必须带 `[E#]` / `[E#.#]` 引用；点击引用胶囊可展开并定位到对应证据卡或片段；
3. **文档分析**：引用论文（或在问题中写 arXiv 编号）后提问方法/结果/局限等，Agent 会加载全文、抽取证据片段，并经嵌套子图完成论断抽取与质量评审；
4. **文献调研**：会先弹出「调研执行审批」卡片，可填写补充检索要求后点「批准执行调研」；批准后检索 arXiv 最新文献并撰写带引用综述；拒绝则不会发起检索与模型调用；
5. **记忆写入审批**：当 Agent 认为本轮有值得长期记住的内容（或问题以「记住：…」开头）时会弹出「记忆写入审批」卡片，批准后写入长期记忆库，下次对话自动召回；拒绝则不写入；
6. **执行追踪与审计**：点击回答卡片右上角「追踪」打开右侧抽屉，可查看每个节点 / 模型 / 工具 / 检索 / 审批 span、耗时与 token，校验 SHA-256 哈希链（「哈希链校验通过」），并「导出审计报告」（JSON）；篡改记录会使校验定位到异常 span；
7. **长期记忆库**：左侧栏底部或页头「记忆库」按钮打开右侧抽屉，可按命名空间/关键词搜索、手动新增（偏好/语义/情景）、删除；每条记忆显示来源（Agent 写入及来源轮次 / 手动添加）、重要度、标签与召回次数；
8. **编辑与回退**：每条用户消息气泡右下角有「编辑 / 回退」：编辑可修改问题后保存并重新发送（`Ctrl/⌘+Enter`），该轮及其后轮次会以新问题重跑；回退会删除该轮及之后的对话、回答与执行追踪，并把原问题回填输入框，适合从历史节点重新开始。

---

## 🧭 使用速览

### 发现页

- **热门**：arXiv 近期热门论文；**为你推荐**：本地兴趣画像推荐；**随机**：从本地库随机抽取；
- `↑` / `↓` 或 `K` / `J` 切换论文，`S` 收藏，`D` 下载 PDF，`O` 在系统浏览器打开 arXiv 摘要页，`F5` 刷新界面；
- 「⟳ 刷新」仅从本地库重新挑选，不联网；「↻ 更新」刷新当前来源最新页并按保存的游标续拉一页历史论文（20 / 50 / 100 为每页数量）；
- 支持「详细 / 平铺」两种浏览模式，偏好会被记忆。

### 探索与检索

- 探索页提供 **Top Domain / Trending Domain**、**Method Library / Task Library**、**All Domains**、**会议**、**研究领域**与**研究者**入口；支持自定义领域与研究者；
- 进入方法、任务、会议等实体后，「↻ 更新」优先从 Papers with Code 拉取最新论文，失败时回退 arXiv；
- 检索页支持字段（全部 / 标题 / 摘要 / 作者 / 分类）、排序、返回数量（10–100）与时间范围；零结果时自动退化为 OR 查询兜底；结果写入本地库，相同条件再次检索直接读本地。

### 收藏与下载

- 收藏到「未分类」或自定义收藏夹；在收藏页点收藏夹标签右侧 `⋯` 可重命名或删除（双击标签也能重命名），「＋ 新建收藏夹」按需展开输入框；每篇论文可写独立笔记，失焦自动保存；
- 按当前列表导出 **BibTeX / 纯文本 / CSV**；
- 下载采用后台单线程队列，间隔 1.5 秒；独立「下载」页签显示状态、进度、字节数与失败原因，支持重试；下载目录可在「设置 → 数据存储」修改或恢复默认。

### 双主题

浅色「文献卡片盒」与深色「夜读卡片盒」；顶栏 `◐` 按钮切换并记忆偏好，首次跟随系统。

---

## 🔐 数据、隐私与网络

- **本地存储**：默认使用启动目录下的 `data/`，数据库为 `data/ariadne.sqlite`（含向量表），研究全文缓存为 `data/fulltext/`，本地嵌入模型缓存为 `data/models/`，下载的 PDF 默认在 `data/pdfs/`；项目原名 PaperTok，首次以 Ariadne 启动时会自动把旧 `papertok.sqlite`（含 WAL/SHM）复制为 `ariadne.sqlite` 并保留旧库备份；旧桌面配置 `papertok-desktop.json`、旧环境变量 `PAPERTOK_DATA` 与旧主题键 `pt.theme` 仍兼容读取；
- **数据迁移**：桌面端可在「设置 → 数据存储」将数据目录迁移到空目录，数据库、缓存与下载文件（含 `fulltext/`）整体复制，源目录保留；有研究、下载或其他在途操作时会阻止迁移；`ARIADNE_DATA` 环境变量可固定数据目录；
- **备份**：运行中的 SQLite 使用 WAL 模式，备份时需同时保留同目录的 `-wal` / `-shm` 文件，或退出应用后复制数据库；
- **语义检索与隐私**：嵌入模型下载后在设备内完成推理，论文内容与查询不会离开本机，语义检索全链路不发起网络请求；
- **模型调用与隐私**：论文、收藏、任务记录、报告、Agent 对话、长期记忆与执行追踪都保存在本机 `ariadne.sqlite`。研究助手与知识 Agent 调用模型时，会将研究问题、对话上下文、候选论文标题/摘要片段、入选论文摘要与全文片段、结构化笔记、多阶段分析材料、长期记忆以及引用文件文本发送至当前模型服务；**引用文件路径不写入提示词，PDF 文件本身只在本地处理**；Agent 的追踪 span 仅保存脱敏后的 prompt/输出摘要（API Key 与 `Bearer`/`sk-` 形态凭据会替换为 `***`）并截断，审计报告导出为本地文件；
- **Agent 审批与记忆**：知识 Agent 的文献调研执行与长期记忆写入均需人工批准；长期记忆记录 `source` 与 `source_run_id`，可随时在「长期记忆库」中删除；删除对话会清理该对话的轮次、执行追踪与 Checkpointer 数据，但不会删除长期记忆（删除确认弹窗中已说明）；
- **网络与代理**：所有 arXiv / Papers with Code 请求在服务层完成；自动按「系统代理 → 环境变量代理 → 直连」切换，某条线路失败自动换下一条；若系统代理为 SOCKS5，请改用代理的 HTTP/Mixed 端口，或设置 `HTTPS_PROXY=http://127.0.0.1:<端口>`；
- **arXiv 限速**：API 请求串行且间隔 ≥3 秒，429 / 5xx / 超时自动退避重试（单次总预算 150 秒、最多 3 次尝试）；更新失败时保留本地旧内容并显示真实原因。

---

## 🧪 测试与验证

- `npm test`（即 `node --test tests/*.test.mjs`）：当前 **66 项全部通过**，覆盖推荐（含曝光疲劳、混合相似度、中文概念/分词）、分页刷新与研究助手的检索规划、语义筛选、全文片段提取/分块/BM25（含零命中回退、标题词优先、跨页覆盖与重叠去重）、片段引用校验、失败降级、结构化笔记与多阶段分析、断点续跑、多模型密钥隔离、附件与引用论文、任务/分组管理、旧库更名迁移，以及语义检索的 RRF 融合、sqlite-vec 向量存取、增量索引复用、中文语义召回、嵌入失败降级与更换模型自动清理重建；知识 Agent 专项 12 项覆盖 Checkpointer 跨实例恢复与不重跑、问答/文档分析（两层嵌套子图）/文献调研路由、HITL 批准与拒绝、长期记忆写入/召回/拒绝、取消运行中与待审批任务、哈希链校验与篡改检测、审计导出、密钥脱敏、对话回退（含待审批轮次）与编辑消息重发；
- 类型检查：`node node_modules/typescript/bin/tsc --noEmit`；
- 构建：`npm run build`（Vite，当前保留单块超过 500 kB 的提示）；
- 桌面冒烟：`npm run smoke`（检查页面加载及「研究助手」「知识 Agent」「设置」页签导航）；
- 端到端界面验证使用复制的临时数据目录，不会写入真实数据目录；知识 Agent 另以本机假 OpenAI 兼容服务在 Electron 中做过全链路 CDP 验证（问答审批、追踪、记忆抽屉、引用定位、调研审批与报告、控制台 0 报错）。

**已知边界**：

- 全文仅解析 PDF 文本层，不做 OCR、表格/公式结构化；页码为 PDF 页序而非论文印刷页码；
- 引用校验只保证 `[E#]` / `[E#.#]` 编号与片段存在；结论与摘要、片段之间的语义支持度仍需人工复核；
- 语义检索默认关闭，需在设置中手动选择本地模型并等待首次模型下载与后台建索引；未开启或模型未就绪时仍为 BM25 关键词检索；
- **知识 Agent 边界**：模型输出采用 JSON 约定 + 容错解析（未启用 Function Calling / 工具调用协议）；节点级进度轮询而非逐 token 流式；引用校验只验证 `[E#]` / `[E#.#]` 编号存在性，不验证语义支持度；哈希链可发现本机 SQLite 写入后的篡改，但不防御拥有文件写权限并可整体重写链的攻击者；长期记忆为关键词重叠 + 重要度召回（未接入向量检索）；`@langchain/*` 依赖在 `npm run dist` 打包后的完整性尚未实测；
- arXiv 检索池缓存 `freshTtl` 为无限大，同一查询式不会自动感知之后新发表的论文；需要最新结果时应调整查询词或后续接入缓存刷新策略；
- 尚未实现代码签名，Windows 首次运行会触发 SmartScreen；尚未接入多源检索（OpenAlex / Semantic Scholar）。

---

## ❓ 常见问题

**Q：为什么打开软件是空白的？**  
首次运行本地库为空，请点击发现页的「↻ 更新」按钮从 arXiv 拉取论文。

**Q：下载 PDF 很慢或失败？**  
程序会自动切换代理与直连，失败后自动重试。失败的条目可在「下载」页签点击重试；如长期失败，请检查网络或代理设置。

**Q：数据会上传吗？**  
用户数据仅保存在本机数据目录；只有研究助手调用模型服务时会发送完成该次研究所需的文本，详见「数据、隐私与网络」。

**Q：如何卸载并清除所有数据？**  
Windows 安装版可通过「控制面板 → 卸载程序」卸载；便携版直接删除程序文件夹。如需彻底清除数据，需手动删除上述数据目录。

---

## 📚 文档与后续路线

- [技术文档](./docs/TECHNICAL.md)：架构、数据模型、IPC 白名单、arXiv 抓取、推荐、缓存、下载等实现细节；
- [研究助手实施方案](./docs/RESEARCH_AGENT.md)：阶段状态机、全文片段处理、结构化笔记与多阶段分析、工作台功能、接口与运行边界；
- [知识 Agent（LangGraph）技术文档](./docs/AGENT.md)：图结构（主图 + 两层嵌套子图）、状态 schema、SQLite Checkpointer、HITL、长期记忆、哈希链审计、接口与边界。

后续重点：

1. 在全文片段基础上评估 OCR、表格/公式结构化与跨页片段合并；
2. 知识 Agent 接入 MCP Server / Function Calling 工具循环、流式输出与向量记忆，并建立 20–30 题评测集；
3. 评估向量召回 / 重排、子主题语义聚类与多源检索（OpenAlex、Semantic Scholar）；
4. 优化阅读笔记的并发/批量调用与模型成本，评估引用语义支持度校验。

---

## 🤝 参与贡献

欢迎提交 Issue 和 Pull Request。贡献前建议：

1. 在 `tests/` 中补充或更新对应行为的测试；
2. 运行 `npm test` 确保全部测试通过；
3. 运行 `node node_modules/typescript/bin/tsc --noEmit` 与 `npm run build`；
4. 在 PR 描述中说明改动范围、对数据或模型调用行为的影响以及复现步骤。

项目地址：<https://github.com/thelastsun120/Ariadne>  
版本历史请参阅 [GitHub Releases](https://github.com/thelastsun120/Ariadne/releases)。

---

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=thelastsun120%2FAriadne&type=Date)](https://www.star-history.com/#thelastsun120/Ariadne&Date)

*如果 Ariadne 对你有帮助，欢迎点个 Star ⭐*

---

**让论文刷得更顺，让研究证据更清楚。**
