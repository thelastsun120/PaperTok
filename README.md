# Ariadne

**本地优先的 arXiv 论文发现、深度调研与文献知识 Agent 桌面工作台**

[![Electron](https://img.shields.io/badge/Desktop-Electron_45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/UI-React_19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/Language-TypeScript_7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Build-Vite_8-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![SQLite](https://img.shields.io/badge/Storage-SQLite_FTS5_%2B_sqlite--vec-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![LangGraph](https://img.shields.io/badge/Agent-LangGraph_JS-1C3C3C)](https://langchain-ai.github.io/langgraphjs/)
[![ONNX](https://img.shields.io/badge/Embedding-ONNX_本地推理-005CED?logo=onnx&logoColor=white)](https://onnx.ai/)
[![Tests](https://img.shields.io/badge/Tests-66_passing-2E7D5B)](#-测试与验证)

> 项目原名 PaperTok，2027-01 正式更名为 **Ariadne**。名字取自希腊神话中引导人走出迷宫的线团——在爆炸增长的论文里，帮你把「发现—阅读—收藏—取证—调研—成文」这条线始终握在手里。

Ariadne 是一个 **本地优先（local-first）** 的桌面应用：论文、收藏、笔记、向量、研究任务、Agent 记忆与审计记录全部保存在本机 SQLite；不点「更新」就不会联网；本地嵌入模型下载后完全离线推理。

在「刷论文」之外，它提供两种互补的研究方式：

- **知识 Agent**：基于 LangGraph `StateGraph` 的开放式文献知识 Agent——自动路由到知识问答 / 文档分析 / 文献调研，带人工审批（HITL）、长期记忆、嵌套子图、SHA-256 哈希链审计、消息编辑与对话回退；
- **研究助手**：显式 7 阶段状态机（规划 → 检索 → 语义筛选 → 全文取证 → 阅读笔记 → 多阶段分析 → 报告），逐阶段落盘、断点续跑，产出带 `[E#]` / `[E#.#]` 引用的中文综述。

---

## 🖼️ 界面

![Ariadne 发现页（浅色）](./docs/preview.png)

*浅色「文献卡片盒」：顶部图标导航（发现 / 探索 / 检索 / 收藏 / 下载 / 知识 Agent / 研究助手 / 设置）+ 信息流工具栏*

![Ariadne 发现页（深色）](./docs/preview-dark.png)

*深色「夜读卡片盒」：跟随系统主题，也可在顶栏一键切换并记忆偏好*

---

## ✨ 能力总览

| 模块 | 能力 |
| --- | --- |
| **发现** | 热门 / 为你推荐 / 随机三种无限信息流；详细 / 平铺视图；`↑` `↓` / `K` `J` 浏览，`S` 收藏，`D` 下载，`O` 打开 arXiv；「刷新」只重排本地，「更新」才拉取最新页并续拉历史页 |
| **探索** | 按 Top Domain / Trending Domain、方法、任务、会议、研究领域、研究者进入专属信息流；目录来自 Papers with Code 快照，方法/任务/会议更新优先走 PwC，失败回退 arXiv |
| **检索** | 字段（全部 / 标题 / 摘要 / 作者 / 分类）、排序、数量、时间范围；结果写入本地库，相同条件再次检索直接读本地缓存；零结果自动退化 OR 兜底 |
| **收藏** | 未分类 + 自定义收藏夹；标签 `⋯` 菜单或双击重命名、删除；论文独立笔记自动保存；标题/作者/关键词/笔记本地筛选；导出 BibTeX / TXT / CSV |
| **下载** | 后台单线程 PDF 队列（间隔 1.5 秒）、托盘实时进度、失败重试、自定义下载目录 |
| **知识 Agent** | LangGraph 状态图：自动路由、两层嵌套子图、两道 `interrupt()` 审批门、长期记忆、Checkpointer 恢复、哈希链执行追踪与审计导出、消息编辑与回退 |
| **研究助手** | 7 阶段工作台：分组 / 任务管理、引用文件与引用论文、PDF 全文片段、结构化阅读笔记、子主题 / 全局分析、引用校验报告、产出面板与 Markdown 导出、断点续跑 |
| **语义检索（可选）** | 本地 ONNX 嵌入（bge-small-en-v1.5 / multilingual-e5-small）→ SQLite 向量表 + `sqlite-vec`；BM25 + 向量 → RRF 融合 → 规则重排；新增论文 / PDF 自动增量索引，换模型自动清理旧向量并后台重建，失败自动退回 BM25 |
| **推荐** | BM25 召回 + Rocchio 兴趣画像（双时间尺度衰减）+ 七维打分（相关 / 图谱 / 新鲜 / 热度 / 质量 / 新颖 / 探索）+ MMR 多样性 + 曝光疲劳与不感兴趣衰减，无需训练 |
| **工程基线** | Electron `contextIsolation` + `sandbox` + preload 白名单 + CSP；密钥经系统 `safeStorage` 加密并按模型配置隔离；多线路代理自动回退；`node --test` 自动化测试 |

---

## 🚀 快速开始

### 从安装包安装

前往 [GitHub Releases](https://github.com/thelastsun120/Ariadne/releases) 下载：

| 文件 | 适用场景 |
| --- | --- |
| `Ariadne-Setup-x.x.x.exe` | Windows 安装版，可自定义目录，自动创建桌面与开始菜单快捷方式 |
| `Ariadne-Portable-x.x.x.exe` | Windows 便携版，无需安装，适合 U 盘或不想写入系统 |

> 暂未进行代码签名；Windows 首次运行如提示 SmartScreen，点「更多信息」→「仍要运行」。首次打开本地库为空，在发现页点「↻ 更新」拉取首批论文，再到「设置 → 模型服务」配置模型即可使用两种研究模式。

### 从源码运行

需要 Node.js 22+（使用内置 `node:sqlite`）与 npm：

```powershell
npm install
npm run build

npm start            # 启动 Electron 桌面端
npm run preview      # 浏览器预览：http://127.0.0.1:8790
```

其他脚本：

```powershell
npm test             # node --test，全量 66 项
npm run smoke        # Electron 冒烟（页面加载 + 知识 Agent / 研究助手 / 设置导航）
npm run diag:net     # 分层网络诊断（代理 / 环境变量 / 直连）
npm run dist         # 打包 NSIS 安装版与 Portable 便携版
```

Electron 与浏览器预览共用同一套 `electron/core.js` 服务层；数据目录默认是启动目录下的 `data/`，可用 `ARIADNE_DATA` 指定。预览端密钥只保存在进程内存中。

---

## 📖 使用指南

> 以下按「首次启动 → 界面与快捷键 → 各页面操作 → 知识 Agent → 研究助手 → 数据管理 → 排查」组织。实现细节见 [`docs/TECHNICAL.md`](./docs/TECHNICAL.md)。

### 1. 首次启动的三步

1. **拉取论文**：首次打开本地库为空。进入「发现」页点工具栏「↻ 更新」，从 arXiv 拉取当前来源的最新论文（建议先把「每页拉取」调到 50 或 100）。
2. **配置模型**：进入「设置 → 模型服务」，添加一套兼容 OpenAI Chat Completions 的模型配置（本地 Ollama 或远程服务均可），保存后「设为当前」。
3. **（可选）开启语义检索**：在「设置 → 模型服务 → 语义检索」选择本地嵌入模型，等待模型下载并后台建立向量索引。

完成第 1、2 步即可使用全部浏览、收藏、研究助手与知识 Agent 功能；第 3 步只影响混合检索质量，不开启时全部功能退回 BM25 关键词检索。

### 2. 界面总览与快捷键

顶部导航共 8 个页签：**发现、探索、检索、收藏、下载、知识 Agent、研究助手、设置**。左侧品牌文字点击回到发现页；右上角主题按钮切换浅色 / 深色；存在下载任务时，除「下载」「研究助手」「知识 Agent」「设置」外的页面右下角会显示下载托盘。

| 位置 | 快捷键 | 作用 |
| --- | --- | --- |
| 发现页（详细视图） | `↑` / `↓`、`K` / `J`、空格 | 上一条 / 下一条论文（空格为下一条） |
| 发现页（详细视图） | `S` | 收藏当前论文 |
| 发现页（详细视图） | `D` | 下载当前论文 PDF |
| 发现页（详细视图） | `O` | 在系统浏览器打开 arXiv 摘要页 |
| 全局 | `F5` / `Ctrl+R`（macOS `⌘R`） | 刷新界面 |
| 收藏页 | `Esc` | 关闭收藏夹 `⋯` 菜单 / 取消内联重命名 / 收起新建输入框 |
| 知识 Agent 输入框 | `Ctrl+Enter`（macOS `⌘+Enter`） | 发送消息 |
| 知识 Agent 编辑消息 | `Ctrl+Enter` 保存并重发；`Esc` 取消 | 编辑态快捷操作 |
| 研究助手输入框 | `Enter` 发送；`Shift+Enter` 换行 | 开始任务 / 继续追问 |

### 3. 发现页

- **来源**：`热门`（本地池 + 本地热门）、`为你推荐`（本地兴趣画像）、`随机`（本地库随机）。
- **「⟳ 刷新」**：只从本地库重新挑选 / 洗牌，不联网。
- **「↻ 更新」**：唯一联网入口。按「每页拉取」（20 / 50 / 100 篇）从 arXiv 拉取当前来源最新一页并合并入本地库，同时合并 Papers with Code 数据；再次更新会按分页游标继续拉取历史页。
- **时间范围**：不限时间 / 近 7 天 / 近 30 天，仅影响本地筛选。
- **视图**：`详细`（单篇大卡片逐条翻看）与 `平铺`（列表扫描）；偏好会记忆。
- 列表支持无限加载：本地刷完一轮会洗牌循环；`↑` `↓` 或 `K` `J`（或空格）连续翻看，也可点击卡片 / 「上一条 / 下一条」按钮。
- 详细卡片展示标题、作者、摘要、分类、arXiv 链接、TL;DR / 代码 / 会议等增强字段（来自本地缓存或按需补全的 Papers with Code 数据）。
- 卡片操作：**收藏**（默认到「未分类」，或选择收藏夹）、**下载 PDF**（进入下载队列）、**打开 arXiv**、**不感兴趣**（用于推荐降权，仅影响推荐流）。
- 打开详情时会按需补全该论文的 PwC 增强数据；失败静默不影响浏览。更新失败会保留本地旧内容并显示真实原因，稍后重试即可。

### 4. 探索页

- 顶部为目录概览卡片；区块包括：**热门研究方向（Trending）**、**方法库**、**任务库**、**会议 / 期刊**、**研究领域**、**研究者**。方法、任务支持本地搜索与分页展开。
- 首次使用如目录为空，点「↻ 同步目录」从 Papers with Code 拉取目录快照（约 12 小时缓存，之后自动复用；也可手动强制同步）。
- 点击任意方法 / 任务 / 会议 / 领域 / 研究者进入专属信息流；这类实体的「↻ 更新」优先从 Papers with Code 拉取，失败自动回退 arXiv。
- **自定义**：在对应区块添加自定义领域或研究者，添加后作为独立入口出现在探索页，可随时移除。
- 探索页的所有浏览和更新结果都会写入本地库，后续可在检索或发现页离线使用。

### 5. 检索页

1. 在输入框输入关键词、论文标题或作者，支持 `au:`（作者）、`cat:`（分类）等检索式；例如 `au:lecun`、`cat:cs.CL`。
2. 选择**检索范围**（全部 / 标题 / 摘要 / 作者 / 分类）、**排序方式**（相关性 / 提交时间等）、**返回数量**（10–100）与**时间范围**。
3. 点「检索」：优先读取本地检索缓存；本地未命中时向 arXiv 请求并写入本地库。相同条件再次检索直接读本地，不会重复联网。
4. 需要强制获取新结果时点「在线更新」（`⟳`）。
5. 结果卡片支持收藏、下载、打开 arXiv；列表支持方向键 / `K` `J` 浏览。

> 输入较宽泛导致零结果时，后台会自动退化为 OR 查询兜底；修改筛选条件后需要再次点击「检索」才会生效。

### 6. 收藏页

- **收藏夹**：顶部固定「全部」「未分类」，后面是自定义收藏夹（单行横向滚动，溢出可横向滑动）。
  - 每个收藏夹标签右侧有 `⋯` 菜单，可**重命名**或**删除收藏夹**；也可**双击标签**直接重命名（`Enter` 保存，`Esc` 取消）。
  - 点「＋ 新建收藏夹」展开输入框，输入名称后创建；删除收藏夹只把夹内论文移回「未分类」，不会删除收藏。
  - 删除当前正在查看的收藏夹会回到「全部」；删除其他收藏夹不影响当前筛选范围。
  - 卡片操作行的收藏夹下拉可原地把论文移动到「未分类」或其他收藏夹。
- **筛选**：顶部搜索框按**标题、作者、关键词、笔记**在当前范围内筛选；支持多词匹配；切到空范围会提示可清空筛选。
- **阅读笔记**：点「＋ 写笔记」进入编辑，失去焦点自动保存（保存时最多保留 3000 字）；可随时「删除笔记」；卡片内直接展示 / 编辑。
- **导出**：右上角 `BibTeX` / `纯文本` / `CSV` 导出**当前筛选结果**（无收藏时禁用），文件名形如 `ariadne-<篇数>.bib/.txt/.csv`。

### 7. 下载页与下载托盘

- 在发现、检索、收藏卡片点下载，或知识问答需要全文时，会自动进入后台下载队列（单线程、相邻请求间隔约 1.5 秒）。
- **下载托盘**：仅在有活动下载时出现（下载 / 研究助手 / 知识 Agent / 设置页隐藏），显示当前进度，可点击进入下载页。
- **下载页**：顶部 4 张统计卡片（排队 / 下载中 / 已完成 / 失败）可点击筛选；每条记录显示标题、进度条、字节数、状态；失败项显示原因并可「重试」；「打开下载目录」直接打开系统文件夹；下载目录可在「设置 → 数据存储」修改或恢复默认。
- 已完成的 PDF 可在系统文件管理器中打开，或在论文详情中离线阅读。

### 8. 设置页

设置页左侧为分组（常规 / 外观 / 模型服务 / 数据存储等），右侧为对应设置。

- **常规与外观**：外观提供「浅色纸面」与「深色夜读」两个主题卡片，选择后立即生效并记忆；首次启动跟随系统。顶栏右上角主题按钮同样可一键切换。
- **模型服务**：可保存**多套**模型配置（配置名称、API 地址、模型名称、可选 API Key），支持「设为当前」「编辑」「删除」与「清除当前模型密钥」。
  - 远程地址带 API Key 时必须使用 `https`；`localhost / 127.0.0.1` 等回环地址允许 `http`；地址可填基础地址（如 `http://127.0.0.1:11434/v1`）或完整 `/chat/completions` 地址。
  - 桌面端密钥通过系统 `safeStorage` 按配置 id 加密保存，界面只显示「已配置密钥」；浏览器预览端仅存进程内存。
  - 研究助手与知识 Agent 共用当前激活的模型配置；研究助手输入框的「模型」下拉可随时切换。
- **语义检索**：在「检索模式」单个下拉框中选择 `关闭（仅 BM25 关键词）` 或两个本地模型之一即开启；选择后自动下载并在后台建立索引，界面显示下载 / 索引进度与计数统计。**新增内容自动增量索引，切换模型会自动清除旧模型向量并后台重建**，设置页不提供手动重建 / 清除按钮。详细机制见上文「语义检索与混合召回」。
- **数据存储**：显示当前数据目录与默认 PDF 目录。
  - 「更改数据目录」：选择一个**空目录**，应用会把数据库、缓存、全文与配置整体复制过去（源目录保留）；有下载 / 研究 / Agent 任务在途时会阻止迁移；由 `ARIADNE_DATA` 固定时按钮禁用。
  - 「更改下载目录」/「恢复默认」：只影响之后下载的 PDF 保存位置。
  - 浏览器预览端没有 Electron 桌面桥，部分目录按钮不可用。

### 9. 知识 Agent 操作步骤

1. **新建对话与提问**：左侧「新建对话」创建空白对话；对话列表支持标题重命名、删除（删除前确认；长期记忆不受影响）。输入问题（≥3 个字符）；点「引用论文」可从本地库搜索并选择最多 6 篇；任务类型默认「自动路由」，也可手动指定「知识问答 / 文档分析 / 文献调研」；按 `Ctrl/⌘+Enter` 发送。
2. **三类任务**：
   - **知识问答**：检索本地库摘要（对已缓存 PDF 自动加上全文片段），回答必须带 `[E#]` / `[E#.#]` 引用；本地库无命中时给出下一步引导；
   - **文档分析**：对引用论文（或问题里的 arXiv 编号）加载全文、抽取证据片段，经两层嵌套子图（论断抽取 + 审稿式质量评审）后输出方法 / 结果 / 局限 / 可复现性分析；
   - **文献调研**：先弹出「调研执行审批」卡片，可填写补充检索要求；批准后检索 arXiv 最新文献并撰写带引用综述；拒绝则不发生检索与模型调用。
3. **审批与恢复**：调研执行审批与记忆写入审批都显示在回答卡片中的审批卡上；记忆审批会列出候选（命名空间 + 内容 + 重要度），可逐条批准或整体拒绝，也可填写备注。审批状态持久化在本地数据库，重启后仍可恢复；已完成节点不会重复执行。运行中或待审批任务可点「取消」。
4. **引用证据**：回答中的 `[E#]` 为摘要引用，`[E#.#]` 为全文片段引用；点击引用胶囊自动滚动并定位到「引用证据」折叠面板中的证据卡或片段。徽标显示引用校验的有效 / 无效数量。
5. **执行追踪与审计**：回答卡片右上角「追踪」打开右侧追踪抽屉，可查看每个节点 / 子图 / 模型 / 工具 / 检索 / 记忆 / 校验 / 审批 span、耗时与 token；一键校验 SHA-256 哈希链，篡改记录会定位到异常 span；「导出审计报告」生成 `ariadne-agent-audit-<run前8位>.json`（schema `ariadne.agent.audit/v1`）。span 中的 API Key、`Bearer`、`sk-` 形态凭据会替换为 `***` 并截断长文本。
6. **长期记忆库**：左侧栏底部「长期记忆库」或页头「记忆库」打开抽屉；可按命名空间（偏好 / 语义 / 情景）筛选、按关键词搜索、手动新增与删除；每条记忆显示来源（Agent 写入及来源轮次 / 手动添加）、重要度、标签与召回次数。每次提问前召回相关记忆（偏好类始终参与）；每个命名空间最多 200 条，超出按重要度与更新时间淘汰。
7. **编辑与回退**：每条用户消息气泡右下角有「编辑」「回退」：
   - **编辑**：气泡内变为文本框，改完点「保存并重新发送」（或 `Ctrl/⌘+Enter`）；该轮及之后轮次被删除并以新问题、原任务类型与原引用论文重新运行；若对话标题由首条问题自动生成会同步更新；
   - **回退**：确认后删除该轮及其后的所有轮次、回答与执行追踪（含 Checkpointer 数据），把该轮问题回填输入框并聚焦，可修改后重新发送或直接发送；
   - 长期记忆不受影响；被删除轮次的追踪记录无法恢复。
8. **使用边界**：知识 Agent 的「文献调研」是 5 段轻量流程，不含逐篇阅读笔记与子主题分析（完整 7 阶段请用研究助手）；模型输出采用提示词 JSON 约定与容错解析（非 Function Calling 协议），进度为节点级轮询而非逐 token 流式；引用校验只保证编号存在性；单轮存在模型调用预算与递归上限，全局最多同时运行 2 个 Agent 任务，同一对话不能并行。

### 10. 研究助手操作步骤

1. **分组与任务**：左侧「新建分组」创建分组，分组可重命名 / 删除（删除后任务移入未分类）；「新建任务」或直接在底部输入框提问，默认归入当前分组；任务支持重命名、删除、移动到其他分组；左侧任务列表支持按名称筛选。
2. **发起研究**：在输入框描述问题（`Enter` 发送、`Shift+Enter` 换行），并确认底部选项：
   - **引用文件**：本机文本、Markdown、LaTeX、BibTeX、CSV / TSV、JSON / YAML、代码或 PDF（只提取文本层）；最多 5 个，单文件 ≤4 万字符；
   - **引用论文**：从本地库搜索并勾选，最多 12 篇，强制保留为证据；
   - **模型**：切换当前模型（与设置页共享）；
   - **来源**：`arXiv 最新` 或 `本地论文库`。
3. **进度、失败与续跑**：任务依次执行 `plan → search → select → fulltext → notes → analyze → report`，界面步骤条显示当前 / 已完成阶段，运行中可取消。失败、取消或应用中断后，任务卡片出现「从已保存进度继续」，只续跑未完成阶段（已完成的检索、全文、笔记或分析不会重做）；停在「待选文」状态时按钮显示「自动语义选文并继续」。全文下载 / 解析失败的证据自动回退摘要，并在证据详情中标注原因。
4. **阅读产出与追问**：报告中的 `[E#]`、`[E#.#]` 可点击定位证据 / 片段；报告卡片支持「复制」（含证据清单的 Markdown）与「导出」（`.md`）；「产出」面板可打开独立阅读器查看、复制与导出。同一对话继续追问时携带最近轮次背景。
5. **使用边界**：单任务最多约 18 次模型调用（规划 1 + 筛选 1 + 逐篇笔记 ≤10 + 子主题分析 ≤4 + 全局分析 1 + 报告 1），单次 ≤4000 tokens、超时 120 秒；全文仅解析 PDF 文本层（最多 80 页、每篇最多 1200 块），不做 OCR、表格 / 公式结构化；页码为 PDF 页序；引用校验只验证编号合法与片段存在。

---

## 🧠 知识 Agent（LangGraph）

「知识 Agent」页签用 LangGraph `StateGraph` 实现一个开放式的文献知识 Agent：**主图 12 个节点 + 3 个子图**，关键动作前人工审批，回答带可点击引用，过程可追踪、可校验、可导出。

### 图结构

```mermaid
flowchart TD
    START([START]) --> PREPARE[prepare<br/>加载历史 · 长期记忆 · 引用论文]
    PREPARE --> CLASSIFY{classify<br/>自动路由 / 手动指定}

    CLASSIFY -->|qa| RETRIEVE[qa_retrieve<br/>本地库混合检索]
    RETRIEVE --> QA[qa_answer<br/>带引用回答]
    QA --> VERIFY[verify_citations<br/>引用编号校验]

    CLASSIFY -->|doc| DOC[doc_analysis 子图<br/>取证 → 嵌套证据子图]
    DOC --> VERIFY

    CLASSIFY -->|research| RGATE{research_gate<br/>调研执行审批}
    RGATE -->|批准| RUN[research_run 子图<br/>plan → search → select → fulltext → report]
    RGATE -->|拒绝| DECLINED[research_declined]
    RUN --> VERIFY
    DECLINED --> END1([END])

    VERIFY --> PROPOSE[memory_propose<br/>整理记忆候选]
    PROPOSE -->|无候选| END2([END])
    PROPOSE -->|有候选| MGATE{memory_gate<br/>记忆写入审批}
    MGATE -->|批准| WRITE[memory_write]
    MGATE -->|拒绝| END3([END])
    WRITE --> END4([END])
```

- **嵌套子图**：`doc_analysis_subgraph`（定位目标论文 → 收集全文片段 → 内嵌调用 `doc_evidence_subgraph` 抽取论断并做审稿式质量评审 → 综合分析）；`doc_evidence_subgraph` 是第二层；`research_subgraph` 独立负责 arXiv 调研。
- **人工介入**：调研执行前（可填写补充检索要求）与长期记忆写入前（逐条候选 + 重要度，可批准 / 拒绝 / 备注）各有一道 `interrupt()`；审批状态由 Checkpointer 持久化，可跨重启恢复，已完成节点不会重跑。
- **长期记忆**：`agent_memories` 表，分 `preference / semantic / episodic`；每次回答前按关键词与重要度召回（偏好类始终参与）；写入须经审批并带 `source_run_id`；右侧「长期记忆库」支持搜索、手动新增、删除，每命名空间上限 200 条。
- **审计追踪**：节点 / 子图 / 模型 / 工具 / 检索 / 记忆 / 校验 / 审批全部落为带耗时的 span（脱敏后的 prompt / 输出摘要、token）；span 按完成顺序串成 SHA-256 哈希链，面板一键校验、篡改可定位，可导出 `ariadne.agent.audit/v1` JSON。
- **Checkpointer**：自研 `NodeSqliteSaver`，基于 Node 内置 `node:sqlite` 实现 LangGraph `BaseCheckpointSaver`（表结构、`JsonPlusSerializer` 与 `WRITES_IDX_MAP` 规则对齐官方 SQLite saver），不引入 `better-sqlite3` 原生模块；每轮独立 checkpoint 线程。
- **编辑与回退**：每条用户消息可「编辑」后保存重发（该轮及之后轮次以新问题重跑），或「回退」到该消息之前（删除该轮及之后轮次并清理 span / checkpoint，问题回填输入框）；长期记忆不受影响。
- **护栏**：单轮模型调用上限、递归上限 60、全局并发 ≤2、同对话互斥、取消信号传播到模型请求；API Key 与 `Bearer` / `sk-` 形态凭据在日志、span 与错误中全程脱敏。

实现细节（图结构、状态 schema、Checkpointer、哈希链审计、接口与边界）见 [`docs/TECHNICAL.md` §12](./docs/TECHNICAL.md#12-知识-agentlanggraph)。

---

## 🔬 研究助手：可恢复的 7 阶段深度调研

研究助手采用显式阶段状态机，每个阶段完成后落盘；失败、取消或重启后可从当前阶段未完成部分继续。

```mermaid
flowchart LR
    Q[研究问题] --> PLAN[plan<br/>检索规划]
    PLAN --> SEARCH[search<br/>arXiv 最新 / 本地 FTS5]
    SEARCH --> SELECT[select<br/>语义筛选 ≤10 篇]
    SELECT --> FULLTEXT[fulltext<br/>PDF 下载 · 按页分块 · 片段检索]
    FULLTEXT --> NOTES[notes<br/>结构化阅读笔记]
    FULLTEXT -. 全文不可用回退摘要 .-> NOTES
    NOTES --> ANALYZE[analyze<br/>子主题 + 全局分析]
    ANALYZE --> REPORT[report<br/>带引用中文综述]
```

| 阶段 | 产出 |
| --- | --- |
| `plan` | 3–4 条英文检索词（覆盖核心概念、同义表达、方法名 / 任务名） |
| `search` | 候选论文（arXiv 按提交时间倒序；或本地库 BM25 + 摘要向量混合），每条查询最多 12 篇、去重后 ≤40 篇 |
| `select` | 最多 10 篇证据及每篇筛选理由；引用论文强制保留 |
| `fulltext` | 下载并解析 PDF（≤80 页），按页切块（约 1000 字符、重叠 120），BM25 或可选混合检索取最多 4 个片段；缓存 `data/fulltext/` |
| `notes` | 逐篇结构化笔记：研究问题、方法、数据集、贡献、结果、局限、概括 |
| `analyze` | 子主题分析（研究现状、一致点、争议点、空白、演化）与全局分析（概况、趋势、差异、展望） |
| `report` | 中文综述；`[E#]` 引摘要、`[E#.#]` 引全文片段并注页码；校验引用编号合法性 |

- 单任务最多 **18 次**模型调用、单次 ≤4000 tokens、请求超时 120 秒；事件最多保留最近 200 条；最多同时运行 2 个任务。
- 引用文件最多 5 个（文本 / Markdown / LaTeX / BibTeX / CSV / TSV / JSON / YAML / 代码 / PDF 文本层，单文件 ≤4 万字符），文件路径不写入提示词。
- 工作台：左侧分组 / 任务（新建、重命名、删除、移动），右侧产出面板，独立报告阅读器与 Markdown 导出；引用胶囊可点击定位到证据与片段。
- 完整流程、接口与边界见 [`docs/TECHNICAL.md` §11](./docs/TECHNICAL.md#11-研究助手7-阶段深度调研)。

> 两种研究模式互补：知识 Agent 支持单轮快速问答、文档分析与带审批的快速调研；研究助手提供逐篇笔记与多阶段分析的完整 7 阶段深度调研。

---

## 🔎 语义检索与混合召回（可选）

默认关闭。在「设置 → 模型服务 → 语义检索」的单个下拉框中选择本地模型即开启：

1. **本地模型**：`Xenova/bge-small-en-v1.5`（384 维，q8 约 35 MB，英文论文推荐）或 `Xenova/multilingual-e5-small`（约 120 MB，支持中文问题直接检索英文论文，慢 2–3 倍）；首次选择自动下载至 `data/models/`，之后全离线推理，无任何网络请求；
2. **索引内容**：`papers` 表论文的「标题 + 摘要」向量，以及 `data/fulltext/*.v1.json` 中已解析 PDF 的全文片段向量（嵌入文本为「标题 + 片段」，展示仍用原片段）；存于 `embeddings` 表，`sqlite-vec` 虚表加速 kNN，扩展不可用或带论文过滤时退回 JS 精确余弦扫描；
3. **增量维护**：只对缺失或内容哈希变化的条目入队；写入收藏 / 检索 / 刷新信息流后去抖触发，另有定时兜底扫描；删除论文会清理对应摘要向量；研究或 Agent 取证时按需补齐当前论文片段。**无需手动重建**；更换模型会自动作废旧队列、清理旧模型向量、释放旧 ONNX 会话并后台重建新模型索引；
4. **混合检索**：片段级为 BM25 Top20 + 向量 Top20 → RRF（`1/(60+rank)`）→ 归一化分数重排（`0.55·向量 + 0.30·BM25 + 0.15·RRF`）→ 同页相邻 / 近重复去重 → Top4；摘要级为 BM25 Top20 + 摘要向量 Top20 RRF 融合返回 ≤12 篇；
5. **降级**：未开启、模型未就绪、嵌入失败或切换模型重建期间，所有路径自动退回纯 BM25；关闭后不加载模型、不发起网络请求。

开发机隔离数据实测：bge-small q8 下载约 6 秒；2,317 篇摘要 + 10 篇 PDF 的 977 个片段首次建索引约 103 秒、失败 0；查询向量 3–5 ms，论文混合召回约 24 ms。

---

## 🧭 本地推荐与发现

- **召回**：本地库 BM25 候选；冷启动跨领域轮流展示；
- **画像**：Rocchio 词项兴趣 + 29 个受控概念（支持中文别名）；行为事件（收藏、下载、停留、搜索、不感兴趣等）带时间衰减；
- **排序**：七维加权打分（相关 0.65 / 图谱 0.05 / 新鲜 0.10 / 热度 0.03 / 质量 0.02 / 新颖 0.05 / 探索 0.10），MMR（λ=0.85，词项余弦 0.6 + 概念重合 0.4）做多样性重排；
- **反馈控制**：曝光疲劳（18 小时半衰期、最大衰减 45%）、不感兴趣衰减、低频共现 PMI 收缩、中文 CJK 二元组分词。

---

## 🏗️ 架构与技术栈

```mermaid
flowchart LR
    UI["渲染进程<br/>React 19 + TypeScript 7 + Vite 8"] --> API["src/api.ts"]
    API -->|"contextBridge / IPC 白名单"| PRE[preload.cjs]
    PRE --> CORE["主进程 core.js<br/>统一 dispatch"]
    CORE --> STORE[("SQLite ariadne.sqlite<br/>WAL · FTS5 · 向量表")]
    CORE --> RESEARCH["research.js<br/>7 阶段研究状态机"]
    CORE --> AGENT["agent/<br/>LangGraph 主图 + 子图"]
    CORE --> SEMANTIC["semantic.js<br/>BM25 + 向量混合检索"]
    CORE --> RECOMMEND["recommend.js<br/>召回 · 打分 · MMR"]
    AGENT --> CHECKPOINT["NodeSqliteSaver<br/>lg_checkpoints / lg_writes"]
    SEMANTIC --> VEC["embeddings + sqlite-vec<br/>本地 ONNX 嵌入"]
    CORE --> NET["undici ProxyAgent<br/>系统代理 → 环境变量 → 直连"]
    NET --> ARXIV["arXiv Atom API / PDF<br/>Papers with Code 目录"]
```

| 层 | 选型与要点 |
| --- | --- |
| 桌面壳 | Electron 45，隐藏标题栏 + `titleBarOverlay`，`contextIsolation` + `sandbox` + preload 白名单 + CSP；`safeStorage` 异步加密多模型 API Key |
| 界面 | React 19、TypeScript 7、Vite 8、纯 CSS 双主题（无 UI 框架），8 个页签 |
| 服务层 | Node.js ESM；`electron/core.js` 的 `HANDLERS` + `dispatch` 同时服务 Electron IPC 与浏览器预览（`POST /api/core`） |
| 存储 | 内置 `node:sqlite`（WAL、FTS5、事务）：`records` 通用 KV、`papers` / `papers_fts`、`behavior_events`、`embeddings`、`agent_threads / agent_runs / agent_spans / agent_memories`、`lg_checkpoints / lg_writes` |
| 知识 Agent | `@langchain/langgraph` 1.8（`StateGraph` / `StateSchema` + Zod）、`@langchain/langgraph-checkpoint` 1.2 序列化与写冲突规则；自研 `NodeSqliteSaver`；无新增原生模块 |
| 语义检索 | `@huggingface/transformers` + `onnxruntime-node`（本地 q8 推理）、`sqlite-vec` 向量索引 |
| 全文处理 | `unpdf`（pdf.js）按页提取文本；BM25 片段检索；`fast-xml-parser` 解析 arXiv Atom |
| 网络 | `undici` + `ProxyAgent`，多线路自动回退；arXiv 串行限速 ≥3 秒，429 / 5xx / 超时退避重试 |
| 构建与验证 | `electron-builder`（Windows NSIS + Portable，macOS / Linux 目标）、`node --test`、`tsc --noEmit`、`electron --smoke`、`scripts/net-diag.mjs` |

---

## 📂 项目结构

```text
arxiv_desktop/
├─ electron/
│  ├─ main.js            # Electron 主进程：窗口、IPC、safeStorage 密钥、偏好迁移、--smoke
│  ├─ preload.cjs        # contextBridge 白名单（window.ariadne）
│  ├─ core.js            # 统一业务入口：HANDLERS、arXiv 抓取、信息流、收藏、下载、数据迁移
│  ├─ research.js        # 研究助手运行时：7 阶段状态机、任务/分组/模型配置、引用校验
│  ├─ agent/
│  │  ├─ graph.js        #   主图 12 节点 + doc_analysis / doc_evidence / research 子图
│  │  ├─ runtime.js      #   线程/轮次、启动/恢复/取消/回退/重发、追踪、审计、记忆接口
│  │  ├─ sqlite-saver.js #   NodeSqliteSaver：基于 node:sqlite 的 LangGraph Checkpointer
│  │  ├─ memory.js       #   长期记忆：命名空间、upsert、召回打分、容量上限
│  │  └─ trace.js        #   span 脱敏落库、SHA-256 哈希链、校验
│  ├─ fulltext.js        # PDF 缓存、按页解析、分块、BM25 片段检索
│  ├─ embeddings.js      # 本地嵌入模型：下载/加载/释放、前缀规则、批量推理
│  ├─ vectorstore.js     # 向量存储：sqlite-vec kNN + 精确余弦扫描兜底
│  ├─ hybrid.js          # 混合检索纯函数：RRF 融合、片段重排
│  ├─ semantic.js        # 语义检索服务：配置、增量索引队列、换模型自动重建、降级
│  ├─ attach.js          # 引用文件读取（文本 / PDF 文本层）
│  ├─ recommend.js       # 推荐：BM25 召回、Rocchio 画像、七维打分、MMR
│  ├─ lexical.js         # 分词（含 CJK 二元组）与兴趣向量
│  ├─ storage.js         # SQLite 存储、FTS5、旧 JSON 迁移、旧库更名兼容
│  ├─ cache.js           # 两级缓存（内存 + SQLite）与 LRU
│  ├─ pwc.js / catalog.js# Papers with Code 增强与目录快照
│  └─ feed-sync.js       # 最新页刷新与历史分页游标合并
├─ src/
│  ├─ App.tsx            # 八页签外壳：发现 / 探索 / 检索 / 收藏 / 下载 / 知识 Agent / 研究助手 / 设置
│  ├─ api.ts / types.ts  # 类型化调用层与类型定义
│  ├─ pages/             # Feed / Explore / Search / Library / Downloads / Agent / Research / Settings
│  ├─ components/        # PaperDetail / FolderPicker / DownloadTray / ReportMarkdown / Icon
│  └─ styles.css         # 双主题样式（折叠为单层定义）
├─ server.js             # 浏览器预览服务器（127.0.0.1:8790 + /api/core）
├─ scripts/net-diag.mjs  # 分层网络诊断
├─ tests/                # agent 12 · research 29 · recommendation 15 · hybrid 8 · feed-sync 2
├─ docs/                 # TECHNICAL.md（唯一技术文档）/ preview*.png
└─ data/                 # 运行时数据（gitignore）：ariadne.sqlite、pdfs/、fulltext/、models/
```

---

## 🔐 数据、隐私与网络

### 数据目录

默认数据目录为启动目录下的 `data/`，桌面端也可在「设置 → 数据存储 → 更改数据目录」切换，或用 `ARIADNE_DATA` 环境变量固定：

```text
data/
├─ ariadne.sqlite        # 论文、收藏、笔记、配置、向量、研究记录、Agent 对话/记忆/追踪、Checkpointer
├─ ariadne.sqlite-wal    # WAL 日志（运行中）
├─ ariadne.sqlite-shm    # WAL 共享内存（运行中）
├─ pdfs/                 # 下载的 PDF（默认）
├─ fulltext/             # 研究全文解析缓存（<arxiv_id>.v1.json + 原 PDF 缓存）
└─ models/               # 本地嵌入模型缓存
```

桌面端偏好文件位于系统用户数据目录的 `ariadne-desktop.json`（保存数据目录覆盖、加密的模型 API Key 等）。

- **更名兼容（PaperTok → Ariadne）**：首次以 Ariadne 启动时，若数据目录有旧 `papertok.sqlite` 而还没有 `ariadne.sqlite`，会自动把旧库及其 `-wal` / `-shm` 复制为 `ariadne.sqlite`（旧文件保留作备份）；旧桌面配置 `papertok-desktop.json` 会在首次启动时复制为 `ariadne-desktop.json`；旧环境变量 `PAPERTOK_DATA`、旧主题键 `pt.theme` 仍兼容读取。
- **备份与恢复**：退出应用后直接复制整个 `data/` 目录即可完整备份；应用运行中备份 SQLite 时需同时保留 `ariadne.sqlite`、`-wal`、`-shm` 三个文件。恢复时放回目标数据目录后启动即可。
- **迁移**：「设置 → 数据存储 → 更改数据目录」选择空目录，自动复制数据库、缓存与已解析全文，源目录保留；有下载 / 研究 / Agent 在途任务时会被阻止。
- **卸载**：Windows 安装版通过系统「卸载程序」卸载，便携版删除程序文件；如需彻底清除数据，再手动删除数据目录与用户数据目录中的 `ariadne-desktop.json`。

### 隐私与网络

- **本地优先**：论文、收藏、任务记录、报告、Agent 对话、长期记忆与执行追踪全部保存在本机 `ariadne.sqlite`；不点「更新 / 检索 / 下载 / 调用模型」时不会联网。
- **语义检索**：嵌入模型下载后在设备内完成推理，论文内容与查询不会离开本机，语义检索全链路不发起网络请求。
- **模型调用**：研究助手与知识 Agent 调用模型时，会把研究问题、对话上下文、候选论文标题 / 摘要片段、入选证据片段、阅读笔记 / 多阶段分析材料、长期记忆以及引用文件文本发送至当前模型服务；**引用文件路径不写入提示词，PDF 文件仅在本地解析**。Agent span 仅保存截断且脱敏的 prompt / 输出摘要（API Key、`Bearer`、`sk-` 形态替换为 `***`），审计报告导出到本地文件。
- **Agent 审批与记忆**：知识 Agent 的文献调研执行与长期记忆写入均需人工批准；长期记忆记录 `source` 与 `source_run_id`，可随时在「长期记忆库」中删除；删除对话会清理该对话的轮次、执行追踪与 Checkpointer 数据，但不会删除长期记忆。
- **网络与代理**：所有 arXiv / Papers with Code 请求在服务层完成；自动按「系统代理 → 环境变量代理 → 直连」切换，某条线路失败自动换下一条；系统代理为 SOCKS5 时请改用其 HTTP / Mixed 端口，或设置 `HTTPS_PROXY=http://127.0.0.1:<端口>`。
- **arXiv 限速**：API 请求串行且间隔 ≥3 秒，429 / 5xx / 超时自动退避重试（单次总预算 150 秒、最多 3 次尝试）；更新失败时保留本地旧内容并显示真实原因。

---

## 🧪 测试与验证

```powershell
npm test                                              # node --test tests/*.test.mjs
node node_modules/typescript/bin/tsc --noEmit         # 类型检查
npm run build                                         # Vite 构建（有单块 >500 kB 提示）
npm run smoke                                         # Electron 冒烟
```

当前 **66 项测试全部通过**：

| 文件 | 数量 | 覆盖重点 |
| --- | --- | --- |
| `tests/research.test.mjs` | 29 | 检索规划、语义筛选、全文片段提取 / 分块 / BM25、零命中回退、标题词优先、重叠去重、引用校验、失败降级、阅读笔记与多阶段分析、断点续跑、模型密钥隔离、附件与引用论文、任务 / 分组管理、旧库更名迁移 |
| `tests/agent.test.mjs` | 12 | Checkpointer 跨实例恢复、自动路由与三类任务、HITL 批准 / 拒绝、长期记忆写入 / 召回 / 拒绝、两层嵌套子图、取消与删除清理、哈希链与审计导出、密钥脱敏、对话回退、编辑消息重发 |
| `tests/recommendation.test.mjs` | 15 | 冷启动排序、Rocchio 画像、曝光疲劳、混合相似度、中文分词 / 概念、旧库回滚与更名复制 |
| `tests/hybrid.test.mjs` | 8 | RRF 融合、向量存取、增量索引复用、中文语义召回、嵌入失败降级、换模型自动清理与重建 |
| `tests/feed-sync.test.mjs` | 2 | 最新页刷新与历史栈合并 |

此外做了两类实机验证（均使用隔离的临时数据目录）：

- **Electron + CDP 界面**：八页签加载与主题 / 响应式；知识 Agent 的知识问答 → 审批 → 追踪 / 记忆抽屉 → 引用定位，文献调研审批 → 嵌套子图报告，以及消息编辑 → 重发、回退 → 回填重发；研究助手任务工作流；控制台 0 报错；
- **真实本地模型**：`bge-small-en-v1.5` q8 下载、2,317 篇摘要 + 10 篇 PDF（977 片段）建索引约 103 秒、`sqlite-vec` 生效，查询向量 3–5 ms、论文混合召回约 24 ms。

---

## ⚠️ 已知边界与后续路线

**边界**

- PDF 仅解析文本层（`unpdf`），不做 OCR、版面 / 表格 / 公式结构化；页码为 PDF 页序而非印刷页码；
- 引用校验只验证 `[E#]` / `[E#.#]` 编号与片段存在，不验证语义支持度，结论仍需对照原文复核；
- 语义检索默认关闭；`bge-small-en-v1.5` 侧重英文，中文问题依赖规划阶段生成的英文检索词，中文直检请选 `multilingual-e5-small`；重建期间退回 BM25；
- 知识 Agent 的模型调用采用提示词 JSON 约定 + 容错解析（未启用 Function Calling / 工具调用）；进度为节点级轮询而非逐 token 流式；长期记忆为关键词 + 重要度召回，尚未接入向量；哈希链可发现 SQLite 写入后的篡改，但不防御可整体重写链的本地攻击者；
- 知识 Agent 的 `research_subgraph` 为 5 段轻量调研（规划 → 检索 → 筛选 → 全文 → 综述），不含研究助手的逐篇笔记与子主题分析；完整 7 阶段深度调研仍在研究助手；
- arXiv 检索池缓存 `freshTtl` 为无限大，同一查询式不会自动感知之后新发表的论文；需要最新结果时调整查询词；
- `npm run dist` 打包产物中 `@langchain/*`、`sqlite-vec` 与 `onnxruntime-node` 的加载尚未重新实测；未做代码签名；暂未接入 OpenAlex / Semantic Scholar 等多源检索。

**后续路线**

1. 统一两个入口的调研执行器（共享 7 阶段引擎与提示词），减少流程分叉；
2. 为知识 Agent 接入 Function Calling / MCP 工具循环与流式输出，引入向量化长期记忆；
3. 建立 20–30 题检索与引用评测集（Recall@20、引用支持率、延迟 / 成本），用数据决定默认开关与重排权重；
4. 评估 OCR / 表格与公式结构化、跨页片段合并，以及中文更强的本地嵌入与轻量 reranker。

---

## ❓ 常见问题与排查

| 现象 | 原因与处理 |
| --- | --- |
| 首次打开没有任何论文 | 本地库为空。在发现页点「↻ 更新」拉取首批论文（可先把每页拉取调到 100）。 |
| 点「更新」失败 | 检查网络或代理；应用会依次尝试系统代理、环境变量代理与直连。系统代理由 SOCKS5 提供时请改填 HTTP / Mixed 端口，或设置 `HTTPS_PROXY=http://127.0.0.1:<端口>` 后重启。 |
| 知识 Agent / 研究助手报「尚未配置模型服务」 | 到「设置 → 模型服务」添加配置并「设为当前」；检查 API 地址、模型名、密钥；远程地址带 Key 必须使用 `https`。 |
| 模型调用报 401 / 403 | 密钥无效或无权限。重新编辑该模型配置并输入正确 Key，或「清除当前模型密钥」后重填。 |
| 请求超时 / 连接失败 | 检查模型服务是否可访问、地址是否带 `/v1`、代理是否生效；研究助手单次请求超时 120 秒。 |
| 语义检索没有开启或没有向量 | 检查设置中检索模式是否选择了本地模型；首次需等待模型下载与后台建索引；索引期间所有功能会退回 BM25。切换模型后会自动重建，不需要手动操作。 |
| 知识 Agent 回答「本地库中没有找到相关论文」 | 问题涉及的主题尚未进入本地库。先到「发现 / 检索」拉取或检索相关论文，再回到对话提问。 |
| 知识 Agent 弹出审批卡一直不动 | 这是有意设计：调研执行与长期记忆写入需人工批准（或拒绝）；也可点「取消」结束本轮。 |
| 研究助手任务失败后想继续 | 点任务上的「从已保存进度继续」，只续跑未完成阶段；停在待选文时点「自动语义选文并继续」。 |
| PDF 下载很慢或失败 | 应用会在代理与直连间自动切换并重试；在「下载」页点击失败条目的「重试」；检查网络代理与磁盘空间；单文件超过 40 MB 或超时 60 秒会中止。 |
| 想换数据存放位置 | 「设置 → 数据存储 → 更改数据目录」选择空目录；或设置 `ARIADNE_DATA` 环境变量固定目录（固定后按钮禁用）。 |
| 旧 PaperTok 数据不见了 | 确认数据目录下是否生成了 `ariadne.sqlite`；旧 `papertok.sqlite` 会自动复制为 `ariadne.sqlite`。若曾手动改过数据目录，请在设置里重新指向旧目录，或把旧库复制进去。 |
| 界面字体或主题异常 | 顶栏主题按钮切换浅色 / 深色；`Ctrl+R` / `F5` 刷新界面；仍异常可删除主题键 `ariadne.theme`（或旧 `pt.theme`）后重启。 |
| 数据会上传到云端吗？ | 不会。除你主动配置并调用的模型服务，以及点击「更新 / 检索 / 下载」触发的 arXiv 与 Papers with Code 请求外，所有数据都在本机；详见上文「数据、隐私与网络」。 |
| 如何卸载并清除所有数据？ | 卸载程序后，删除数据目录（默认 `data/` 或设置中迁移的位置）与用户数据目录中的 `ariadne-desktop.json`；备份时注意 WAL 文件。 |

---

## 📚 文档

- [技术文档 `docs/TECHNICAL.md`](./docs/TECHNICAL.md)：唯一技术文档，包含架构、数据模型、IPC 白名单、arXiv 抓取、推荐、缓存、语义检索、研究助手（§11）、知识 Agent（§12）、测试验证记录（§13）与已知限制 / 路线（§14）；
- 用户使用说明已合并到本文上方「📖 使用指南」章节；
- 界面预览图位于 `docs/preview.png`（浅色）与 `docs/preview-dark.png`（深色）。

---

## 🤝 参与贡献

欢迎提交 Issue 与 Pull Request。贡献前请：

1. 在 `tests/` 补充或更新对应行为的测试；
2. 运行 `npm test` 确保全部 66 项通过；
3. 运行 `node node_modules/typescript/bin/tsc --noEmit` 与 `npm run build`；
4. 在 PR 中说明改动范围、对数据或模型调用行为的影响以及复现步骤。

项目地址：<https://github.com/thelastsun120/Ariadne>  
版本历史：[GitHub Releases](https://github.com/thelastsun120/Ariadne/releases)

---

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=thelastsun120%2FAriadne&type=Date)](https://www.star-history.com/#thelastsun120/Ariadne&Date)

*如果 Ariadne 对你有帮助，欢迎点个 Star ⭐*

**让论文刷得更顺，让研究证据更清楚。**
