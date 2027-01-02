# Ariadne 技术文档

> 本文档是 Ariadne 唯一的技术文档，覆盖架构、数据模型、IPC 白名单、抓取与缓存、推荐、语义检索、下载、研究助手（7 阶段）、知识 Agent（LangGraph）、测试验证与已知边界。使用方式与各页面操作见项目根目录 [`README.md`](../README.md) 的「📖 使用指南」。

## 1. 技术栈与选型

| 层 | 技术 | 选型说明 |
|---|---|---|
| 桌面壳 | Electron 45（主进程 Node + preload + contextIsolation） | 对齐 Codex 桌面端技术栈；零原生模块编译 |
| 主进程服务层 | `electron/core.js`（ESM，Node 标准库 + `fast-xml-parser` + `undici` + `unpdf`；可选语义检索使用 `@huggingface/transformers` + `onnxruntime-node` + `sqlite-vec`；知识 Agent 使用 `@langchain/langgraph` + `@langchain/langgraph-checkpoint` + `zod`） | 所有网络/存储/下载/推荐/缓存/向量/Agent 都在主进程，渲染进程不接触 Node |
| 界面 | React 19 + TypeScript + Vite 8（`src/`），单页八页签（发现 / 探索 / 检索 / 收藏 / 下载 / 知识 Agent / 研究助手 / 设置） | 类型化 IPC 调用层 `src/api.ts` |
| 研究助手 | `electron/research.js` + `fulltext.js` + `attach.js`（阶段状态机、PDF 解析、附件读取） | 自动检索、语义筛选、全文片段证据、结构化阅读笔记、多阶段分析与模型配置；详见 §11 |
| 知识 Agent | `electron/agent/*`（`@langchain/langgraph` 1.8 StateGraph + Zod、`@langchain/langgraph-checkpoint` 1.2 的 `JsonPlusSerializer` / `WRITES_IDX_MAP`、自研 `NodeSqliteSaver` 适配 `node:sqlite`） | 开放式路由（知识问答 / 文档分析 / 文献调研）+ 两层嵌套子图 + `interrupt` 人工审批 + SQLite Checkpointer + 长期记忆 + SHA-256 哈希链执行追踪/审计；详见 §12 |
| 存储 | 内置 `node:sqlite`、FTS5、WAL、事务 | 用户记录、行为事件、论文全文索引、目录快照与研究任务/报告持久化；知识 Agent 的 `agent_threads / agent_runs / agent_spans / agent_memories` 与 `lg_checkpoints / lg_writes` |
| 预览/调试 | `server.js` 提供静态 `dist/` + `POST /api/core` | 与 Electron 共用 `core.dispatch`；无桌面壳时可跑同一套前端 |
| 网络 | `export.arxiv.org` 官方 API（Atom XML）、`arxiv.org/pdf` 下载；`paperswithcode.co/api/v1` 第二抓取渠道与目录同步；代理环境变量存在时用 `undici` 自带 fetch + ProxyAgent | 见 §5 |

数据目录：首次启动默认使用 `process.cwd()/data`。Electron 桌面偏好可保存用户选择的目录，`ARIADNE_DATA` 环境变量优先并锁定目录；浏览器预览版默认仍使用 `process.cwd()/data`，也支持环境变量覆盖。

```
arxiv_desktop/
├─ electron/
│  ├─ core.js        # 调度/检索/信息流/收藏/下载/设置/统一 dispatch
│  ├─ research.js    # 研究助手运行时：阶段状态机、任务/分组/模型配置、证据与引用校验
│  ├─ fulltext.js    # 研究全文：arXiv PDF 下载缓存、按页解析、分块与 BM25 片段检索
│  ├─ attach.js      # 引用文件读取：文本与 PDF 文本层提取
│  ├─ recommend.js   # BM25 召回、Rocchio 画像、七维打分、MMR、理由
│  ├─ lexical.js     # 词项提取、TF 向量、余弦与 Rocchio
│  ├─ storage.js     # SQLite、FTS5、事务及旧 JSON 迁移
│  ├─ cache.js       # 两级缓存（L1 内存 + L2 磁盘，TTL/SWR/single-flight/LRU；putRefs/pinned）
│  ├─ pwc.js         # PwC 数据源（趋势/详情获取、归一化与合并规则、串行限速队列、pwcApiGet）
│  ├─ catalog.js     # PwC 目录快照（方法/任务/任务分区/会议/趋势 分页同步、SQLite 目录快照读写）
│  ├─ feed-sync.js   # 最新页刷新与历史分页游标合并
│  ├─ main.js        # Electron 主进程：窗口、IPC（core/研究密钥与文件对话框/数据目录）、safeStorage
│  └─ preload.cjs    # contextBridge 白名单
├─ src/              # React 界面（pages: Feed/Explore/Search/Library/Downloads/Research/Settings；components: PaperDetail/DownloadTray/FolderPicker）
├─ tests/            # node --test：research / recommendation / feed-sync
├─ scripts/          # net-diag.mjs 分层网络诊断（npm run diag:net）
├─ docs/             # TECHNICAL.md（唯一技术文档）/ preview*.png
├─ server.js         # 本地预览服务器（静态 dist + /api/core）
├─ dist/             # Vite 构建产物
└─ data/             # 运行时数据（ariadne.sqlite、pdfs/、fulltext/）
```

### 1.1 视觉设计（frontend-design：浅色 / 深色双主题）

- **概念**：「文献卡片盒 / Risograph 索引卡」——冷灰绿纸面 + 墨色文字 + 墨蓝主色 + 朱柿/苔绿少量强调；标题用衬线（Source Serif 4 / Noto Serif SC → Songti SC → Georgia → 微软雅黑回退），界面与长文用系统无衬线（Segoe UI Variable / Segoe UI → PingFang SC → 微软雅黑 → Noto Sans SC），正文基准 **14px / 1.65**（frontdesign v2 统一），研究助手报告 15px / 1.88，最小元信息字号 11–12px。**圆角体系 `--r-sm/md/lg: 6 / 9 / 12px`**，卡片保留墨蓝硬投影、弹窗/抽屉使用轻量背景模糊；纸张底色叠加极淡钴蓝/朱柿角落晕染。品牌标记为双色书签条（钴蓝 + 底部朱柿），品牌文字改为「Ariadne · 本地论文工作台」，作为返回发现页的按钮。
- **frontdesign v2 页面规范**：顶栏 `--topbar-h: 56px`（与 Electron `titleBarOverlay` 高度一致），图标导航 + 收藏/下载数字徽标；各页统一 `.page-header` 标题区（`page-eyebrow` + 衬线大标题；2026-12-31 起移除标题下的说明小字与 `.page-header p` / `.explore-hero p` 规则，头部更紧凑）。探索页新增目录概览卡片与中文区块标题（热门研究方向默认展开、方法库默认展开，其余收起），方法/任务支持本地搜索与分页展开；检索页为查询输入行 + 筛选网格 + 示例检索 chip；收藏页新增标题/作者/关键词/笔记本地筛选；下载页为 4 状态统计卡片（可点击筛选）+ 位置栏；设置页为分组侧栏 + 模型/数据卡片。`DownloadTray` 可折叠，并在下载/研究助手/设置页签隐藏，避免遮挡底部操作区；`FeedPage` 列表/详细视图均带位置或进度提示。旧版样式与 v2 覆盖层已按组件合并为单一定义：`styles.css` 按「设计令牌 → 基础/重置 → 关键帧 → 顶栏 → 页面骨架 → 通用控件 → 各页面（发现/探索/检索/收藏/下载/研究助手/设置）→ 弹层 → 响应式」组织，同一选择器不再出现「前半段旧规则 + 后半段覆盖」的双层写法；全局 `!important` 仅保留在 `prefers-reduced-motion` 块中，选中态圆角统一为 8px（原 hover/active 偶发 6px），响应式断点按 1260 / 1180 / 1024 / 900 / 820 / 760 / 680 / 560 / 360 由宽到窄集中定义。
- **信息层次与留白（v0.6 精修）**：页面左右 28px / 顶部 28px 留白；工具栏（`.feed-opts`、`.dl-summary`）收敛为 `1px solid var(--rule-soft)` 的浅底横条，替代多条通栏横线；`.meta-grid.compact`（发现详情 / 检索结果 / 收藏卡片共用）改为无边框浅色条；`.tldr` 改为 `rule` 细边 + 软底色，标签去描边改三色 wash 色块；`.paper-card` 内边距 26/32px，操作行以 `rule-soft` 细线与上方分隔，`不感兴趣` 退到右侧弱化；空态 / 骨架改为 `rule` 虚线浅底。
- **组件节奏统一**：控件高度基准化——小按钮 28px、普通按钮 32px、工具栏 select 28px、检索栏 select/按钮 34px、收藏夹输入 32px（收藏夹标签内重命名输入 31px）、收藏卡片下拉 28px；禁用主按钮改为浅灰底 + 弱文字（不再出现半透明蓝块）；交互 hover 统一为描边变墨色 + 轻投影，仅主操作保留品牌硬投影。
- **探索页**：`Top Domain / Trending Domain` 子标题改为墨色小标题 + 钴蓝/朱柿方块标记（不再全大写蓝色）；历史 `近30天 N` 橙色药丸改为朱柿纯文字，论文数改为中性纯文字；`Method Library / Task Library` 卡片重构为「标题（衬线无）/ 简介 2 行 / 底部数据行」，趋势分、论文数、年份放到底部弱化展示，减少每张卡片右上角的重复色块；会议年份改为中性数字；领域 / 研究者 / 顶会 chips 统一 `rule` 描边 + hover 墨色填充，去除逐 chip 的位移硬投影。
- **浅色主题**（`:root`）：`--paper #ECEEE5` / `--sheet #FBFAF4` / `--ink #17202A` / `--cobalt #2B45D4` / `--persimmon #E4552F` / `--moss #1B7A58`；硬投影墨蓝。
- **深色主题**（`:root[data-theme="dark"]`）：夜读卡片盒——`--paper #0F151B` / `--sheet #172029` / `--ink #ECE8DD`（暖纸白）/ `--cobalt #6C86FF` / `--persimmon #FF7B58` / `--moss #42C093`；高亮色上文字改用 `--on-accent #0E1524` 保证对比；卡片硬投影改为 `#3B4FB8`；下载托盘在深色下反转为浅色便签（tray 独立 token）。所有颜色通过 CSS 变量，`data-theme` 切换无重渲染。
- **主题切换与首帧**：主题逻辑集中在 `src/theme.ts`（`readInitialTheme`：`?theme=` 查询参数 → `localStorage['pt.theme']` → 系统 `prefers-color-scheme`；`applyTheme` 写入 `<html data-theme>` 并记忆），`src/main.tsx` 在 `createRoot` 前调用 `applyTheme(readInitialTheme())`，移除 `index.html` 内联脚本以配合严格 CSP；`App.tsx` 的 `theme` 状态与顶栏 `.theme-btn`（图标 + 深色/浅色）继续负责运行时切换与 `setTitleBarTheme`。
- **交互与可达性**：`:focus-visible` 钴蓝 2px 描边；`prefers-reduced-motion` 关闭动画；响应式断点 820px；卡片切换保留 `slipInBottom/Top` 一个编排动效；`#explore/#search/#library/#downloads` 哈希可直达页签；全局 Toast 带 `role="status"` / `role="alert"` 与重播动画。
- **研究助手视觉与交互精修**：报告改用 `src/components/ReportMarkdown.tsx` 渲染 Markdown（标题、表格、代码块、列表、引用块、粗斜体、行内 KaTeX 公式与 `[E#]` / `[E#.#]` 引用胶囊，不注入未转义 HTML）；非完成任务显示七阶段步骤条（全文/笔记阶段含子进度），状态以 `data-status` 胶囊与状态点区分；执行记录超过 6 条在非运行态折叠、候选论文默认折叠（`Disclosure` 保持用户手动开合不被轮询重置）；引用跳转平滑滚动并对证据卡与目标片段加闪光高亮；阅读/选文弹窗支持 Esc 与遮罩点击关闭（阅读器打开自动聚焦正文），产出抽屉支持 Esc 关闭；输入框 `field-sizing: content` 自动增高（带 `@supports` 回退）；欢迎页提供 3 张示例问题卡片，骨架屏带微光扫过，窄屏（≤560px）阶段条与顶栏 48px 紧凑适配，全部新动效遵循 `prefers-reduced-motion`。
- **文件**：`src/styles.css`（单层合并后的全部 token、组件样式与响应式规则，双主题，约 1900 行）、`src/App.tsx`（主题/页签状态）、`src/theme.ts`（首帧主题读写）、`src/components/Icon.tsx`（内联 SVG 图标集）；预览图 `docs/preview.png`（浅色）、`docs/preview-dark.png`（深色，frontdesign v2 实拍）。
- **安全基线**：Electron 正式窗口与 smoke 窗口均启用 `sandbox: true` + `contextIsolation: true` + `nodeIntegration: false`，`setWindowOpenHandler` 仅把 http(s) 外链交给系统浏览器；`index.html` 设置 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`）；API Key 使用 `safeStorage` 异步 API（`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`，必要时 `shouldReEncrypt` 重写）加密保存至应用配置，且按模型配置 id 隔离。

## 2. 运行时架构与调用链

```
渲染进程 React ──(call)──▶ preload contextBridge.invoke ──(ipcRenderer.invoke('core'))──▶ 主进程 ipcMain.handle
                                                                                         └─▶ core.dispatch(method, args) ─▶ HANDLERS[method]
预览模式：浏览器 React ──(fetch)──▶ server.js POST /api/core ─▶ core.dispatch（同一份服务层）
core 出口：export.arxiv.org API（串行 3s + 双车道） / data/ariadne.sqlite / data/pdfs/（或自定义目录）
```

**启动时序（Electron）**

1. `app.whenReady()` → `core.init(dataDir)`：打开 SQLite 并迁移旧 JSON、重建推荐共现图（`recommend.initRecommend`）、加载缓存（`cache.initCache`）、初始化研究运行时（`research.initResearch`，将上次未结束的 `running` 任务标记为 `interrupted`）、续传未完成下载；800ms 后低优先级触发 `prewarm()`。
2. 注册 `ipcMain.handle('core')` 以及研究模型/密钥保存（`safeStorage` 加密到应用配置）、研究文件选择与导出、数据目录选择、标题栏主题等白名单通道，并按配置 id 解密加载研究模型 API Key。
3. 创建 `BrowserWindow`（`contextIsolation: true`、`nodeIntegration: false`、`preload.cjs`），加载 `dist/index.html`；外链由 `setWindowOpenHandler` 交给系统浏览器。
   - **隐藏系统标题栏**：Windows/Linux 使用 `titleBarStyle: 'hidden'` + `titleBarOverlay`（原生最小化/最大化/关闭按钮以主题色覆盖层绘制于右上角，高 46px）；macOS 使用 `titleBarStyle: 'hiddenInset'`。`preload` 暴露 `setTitleBarTheme(theme)` → `ipcMain.handle('set-titlebar-theme')` → `win.setTitleBarOverlay(...)`，`App` 主题 effect 同步浅色 `#ECEEE5/#17202A` 与深色 `#0F151B/#ECE8DD` 配色。
   - **刷新快捷键**：`main.js` 在 `win.webContents` 的 `before-input-event` 中拦截 `F5`（以及 `Ctrl+R` / macOS `Cmd+R`），`event.preventDefault()` 后调用 `webContents.reload()`（忽略长按自动重复）；不依赖默认菜单的 Reload 加速键，隐藏标题栏后同样可用。
   - 渲染层检测 Electron 桥后在 `<html>` 写 `data-electron="1"`：顶栏 `.topbar` 设为 `-webkit-app-region: drag` 并 `padding-right: 154px` 避让窗口按钮，顶栏内按钮/链接保持 `no-drag`；浏览器预览无该标记，不增加留白。
4. React 挂载：`getTaxonomy()`（本地）、`refreshStats()`（4s 轮询）、默认进入「发现」→ `getFeed({mode:'trending'})`。

**页签常驻与在途请求**：`App.tsx` 将「发现 / 探索 / 检索 / 收藏 / 下载」五个页签同时挂载，只用 `display` 切换可见性（激活 `contents` / 隐藏 `none`），不做条件卸载。因此切换界面时：
- 组件状态保留：检索词与结果、卡片浏览位置、笔记草稿与收藏夹筛选、下载列表都不会丢；
- 在途 `getFeed` / `search` 的 IPC 请求在主进程继续执行并写入缓存，切回页签时结果直接呈现（同键并发由缓存 single-flight 合并，不会重复请求；旧筛选的过期响应只被前端 `cancelled` 标记忽略，不会取消网络请求）；
- `FeedPage` 通过 `active` 属性在不可见时暂停：全局快捷键监听、停留计时/已读判定（切走时结算本次可见停留并按 ≥3s 决定是否 `recordSeen`）、浏览过半预取；切回后重新开始计时。

**渲染进程不能直接触达的能力**全部收敛在 `core.js` 的 `HANDLERS` 白名单（见 §4）。

## 3. 数据模型

### 3.1 用户数据与行为事件

默认目录为 `process.cwd()/data`，`ARIADNE_DATA` 可覆盖整个目录。`storage.js` 使用 `records(namespace,key,payload)` 分记录保存用户状态与目录，`papers` 保存论文正文，FTS5 外部内容索引由触发器同步，`behavior_events` 按唯一事件 ID 追加去重，`embeddings` 保存语义检索向量（见 §3.6）。数据库连接使用 `allowExtension: true` 以加载 `sqlite-vec`。首次迁移在事务内导入所选目录的旧 JSON，保留原文件，损坏文件会明确报错。行为事件完整归档，当前画像仅加载最近 500 条。

**更名兼容（PaperTok → Ariadne，2027-01-02）**：统一品牌、包名（`ariadne`）、`appId`（`com.ariadne.app`）、窗口标题、UA（`Ariadne/0.1`）、预加载桥（`window.ariadne`）、审计导出（`ariadne.agent.audit/v1`、`ariadne-agent-audit-*.json`）、导出文件名（`ariadne-*.bib/.txt/.csv`）与环境变量 `ARIADNE_DATA`。用户数据无损：`resolveDatabaseFile` 在新库不存在而旧 `papertok.sqlite` 存在时把旧库及其 `-wal`/`-shm` 复制为 `ariadne.sqlite`（旧文件保留作备份）；桌面配置改为 `ariadne-desktop.json`，首次启动会从旧 `arxiv-desktop` / `PaperTok · arXiv 论文速览` 目录复制旧 `papertok-desktop.json`；旧 `PAPERTOK_DATA` 环境变量与旧主题键 `pt.theme` 仍作为回退读取。

下表描述服务层内存对象。

| 键 | 内容 |
|---|---|
| `favorites` | `{ [arxiv_id]: { paper, note, savedAt, noteUpdatedAt?, folderId? } }`；paper 为完整论文对象（标题/作者/摘要/TL;DR/tags/keywords/venue/report_type/分类/日期/链接）；`folderId` 为空串/缺省表示未分类 |
| `folders` | `{ [folderId]: { id, name, createdAt, updatedAt? } }`；收藏夹（用户自定义名称 ≤30 字、同名拒绝），删除收藏夹时把夹内论文的 `folderId` 置空（移回未分类，不删收藏） |
| `history` | 最近 300 条已浏览记录 `{ id, title, cats, ts }`（`recordSeen` 写入；用于信息流去重与推荐偏好） |
| `downloads` | `{ [arxiv_id]: { id, title, pdfUrl, status, bytes, path, error, updatedAt } }`，status ∈ queued/downloading/done/failed |
| `settings` | `{ downloadDir, cacheMaxEntries, cacheEnabled, pwcEnabled, pwcEnrichOnOpen, pwcMinIntervalMs, pwcCacheDays, catalogCacheHours }`（均可选手动配置：默认 40 条池条目 / 缓存开启 / PwC 开启 / 打开详情增强 / 1200ms / 7 天 / 12 小时） |
| `recommend` | `{ events[≤500], disliked{}, muted{}, papers{≤1500 特征}, exposures{total,cats,papers,lastShown{≤3000}} }`（推荐系统的行为日志、反馈、特征库、曝光计数与最近展示时间） |

### 3.2 SQLite 论文缓存

- `cache.entries` 命名空间对应原 `entries.json` 结构，`{ v:1, entries:[ {key,label,total,queryUsed,profile,items:[{id,score?,reasons?,explore?}],fetchedAt,lastAccessAt,hits,freshTtl,lastError,lastErrorAt,pinned?} ] }`；`pinned:true` 的条目（如 `pool:v1:pwc:merged`）不参与 LRU 淘汰。
- `papers` 表对应原 `papers.json` 结构，`{ v:1, papers:{ [arxiv_id]: {…论文正文（含 tasks/methods/pwc/sources 等可选增强字段），去掉 score/reasons/explore} } }`，正文按 id 去重共享；仅被 PwC 渠道合并入库的论文由 `putRefs('pool:v1:pwc:merged', ids)` 保持引用，避免 `gcPapers()` 回收（保留最近 600 篇）。
- 清空缓存只删除缓存命名空间与论文索引，收藏、笔记、下载记录继续保留。完整数据库文件包含用户数据。

### 3.3 SQLite 目录快照

Papers with Code 目录快照（`electron/catalog.js` 通过 SQLite 事务读写）：`{ v:2, syncedAt, recentDays, baselineDays, methods[686], tasks[324], taskAreas[6], conferences[28], trending[≤20], topDomains[8], trendingDomains[8] }`（描述裁剪至 240 字，约 418KB）。`taskAreas` 来自 `/api/v1/areas/with-tasks/`，每项 `{ id, name, description, task_count, paper_count, tasks:[{slug,name,paper_count,level}] }`（只含顶层任务，共 191 个；按论文数降序，与 PwC `/tasks`「All Domains」一致）。同步时方法/任务分页拉取（`page_size=100`）；会议、趋势、趋势方法、Top Domain（`/tasks/top?limit=8`）、Trending Domain（`/tasks/trending?limit=8`）、All Domains（`/areas/with-tasks/`）单次拉取；`catalogCacheHours`（默认 12h）内 `updateFeed` 后台同步会跳过；旧版 v1 快照缺少 `taskAreas` 时（`schemaVersion < 2`）不受 TTL 跳过，首次同步自动补齐并写回 v2。尚无快照时按空目录处理，探索页显示「↻ 同步目录」按钮；使用独立命名空间，清空缓存不影响目录快照。

### 3.4 PDF 目录

默认 `data/pdfs/<arxiv_id>.pdf`；可在「设置 → 数据存储」管理 PDF 目录（Electron 弹系统文件夹选择框，浏览器预览可输入目录路径）。恢复默认会清空 `settings.downloadDir`。已下载文件不会自动移动。研究助手全文处理使用独立的 `data/fulltext/` 缓存（见 §3.5），与用户主动下载的 PDF 目录分开。

### 3.5 研究助手数据

复用 `records` 表：`research.tasks` 保存任务/对话轮次（问题、模型、阶段、候选、证据快照、全文片段、结构化阅读笔记、子主题/全局分析、报告与事件），`research.projects` 保存分组，`research.models` 保存多模型配置列表，`research.settings` 保存当前生效的 `{ baseUrl, model }`。API Key 不进入数据库：桌面端按配置 id 使用 `safeStorage` 加密写入应用配置，浏览器预览端仅保存在预览进程内存。研究全文 PDF 与按页解析文本缓存于 `data/fulltext/<id>.pdf` 与 `<id>.v1.json`，随数据目录迁移复制；数据迁移前会检查研究/下载/缓存等在途操作。完整流程与字段见 §11。

### 3.6 语义检索数据与索引（可选）

默认关闭（`embeddings.config/state.mode = off`），在「设置 → 模型服务 → 语义检索」的检索模式下拉里选择本地模型后才会下载模型并在后台建索引；任何环节失败只记录错误并退回纯 BM25。

- **配置**：`records` 命名空间 `embeddings.config` 的 `state` 保存 `{ mode: off | local, model }`；模型下载与推理全部在本地完成，不保存任何嵌入接口密钥；本地模型缓存在 `data/models/<org>/<model>/onnx/model_quantized.onnx`（随数据目录迁移复制）。旧版配置里的 `mode=api`（已下线的接口嵌入）读取时归一化为 `off`，历史 `apiBaseUrl/apiModel` 字段被忽略。
- **向量表**：`embeddings(id TEXT PK, model_id, dim, kind, paper_id, chunk_id, page, content_hash, vector BLOB, created_at)`，索引 `(kind, model_id, paper_id)`。`id` 形如 `paper:<model>:<arxiv_id>` / `chunk:<model>:<arxiv_id>#<chunkId>`；`kind=paper` 存「标题+摘要」，`kind=chunk` 存全文分块（嵌入文本前缀为论文标题，展示仍用原片段）。不保存原文，正文仍来自 `data/fulltext`。
- **向量索引**：`vectorstore.js` 优先加载 `sqlite-vec`（`vec0` 虚表按 `(kind, model, dim)` 建表，cosine 距离 kNN，绑定 rowid 必须用 BigInt）；扩展不可用或查询带 `paperId` 过滤时退回 JS 精确余弦扫描，结果排序语义一致；`status().vectorStore.kind` 会显示 `sqlite-vec` 或 `sqlite-scan`。
- **嵌入模型**（`embeddings.js`）：默认 `Xenova/bge-small-en-v1.5`（384 维、q8 约 35 MB，查询加检索指令前缀）；可选 `Xenova/multilingual-e5-small`（384 维、约 120 MB，`query: ` / `passage: ` 前缀，支持中文问题直接检索英文论文）。同一模型负责入库与查询；换模型按新 `model_id` 分区存放，不混用。
- **更换模型自动重建**（`semantic.js`）：`saveConfig` 检测到 `model` 变化时递增配置代际 `generation`、停止并作废旧队列（进行中的旧模型批次完成后不写库，`ensureChunkVectors` 亦校验模型未变才写入，避免新旧模型向量混写）、按旧 `model_id` 删除旧模型全部向量并释放本地 ONNX pipeline（`releaseLocalExtractor`，`dispose` 时释放整个数据目录的本地模型），随后 `scheduleSweep(30)` 自动为新模型全量重建；无需手动触发，也不提供手动「重建索引 / 清除向量」入口。
- **后台索引队列**（`semantic.js`）：开启/下载模型后扫描 `papers` 表（每批 16 篇）与 `data/fulltext/*.v1.json`（仅尚无全文向量的论文），按 `content_hash` 跳过未变化条目；`papers` 表已删除的论文会清理其摘要向量；研究任务解析 PDF 时按需补齐当前论文片段（`ensureChunkVectors`，哈希相同不重嵌）；写入/收藏/刷新信息流后按 4s / 1.2s / 4s 去抖触发增量扫描，另有每 120 秒与启动 1.5 秒后的兜底扫描；接口 `embeddingsStatus` 返回下载/索引进度与计数。
- **混合检索链路**（`hybrid.js` + `semantic.js`）：
  - 片段级：`rankPassages`（BM25 前 20）与向量 Top 20 → `rrfFuse`（`1/(60+rank)`）→ `fusePassages` 规则重排（归一化 `0.55·向量 + 0.30·BM25 + 0.15·RRF`）→ 同页相邻块与 Jaccard≥0.8 近重复去重 → Top 4（按块号排序，保持原输出结构 `{id,page,text}`）。**零命中语义变化**：两路都无候选才返回 `[]`；纯向量命中不再被 BM25 零分提前判空；若混合检索不可用/异常，`research.js` 仍调用原 `selectPassages`。
  - 摘要级：本地库候选召回（`semantic.hybridPaperSearch`）用 BM25 Top20（`searchResearchPapers`）与摘要向量 Top20 做 RRF，按需从 `papers` 取回 payload，返回 ≤12 篇；失败返回原 BM25 列表。
- **设置入口**：检索模式与本地模型合并为单个下拉框（`关闭` / 两个本地模型），选中模型即写入 `mode=local` 并触发首次下载，选回关闭即停用；切换模型自动清除旧模型向量并后台重建索引；设置页不提供手动重建或清除索引按钮；向量仅由本地 ONNX 模型生成，不提供远端嵌入接口。

### 3.7 知识 Agent 数据（LangGraph）

全部位于同一个 `ariadne.sqlite`（`CREATE TABLE IF NOT EXISTS` 自动建表，不改 `PRAGMA user_version`）。完整设计（图结构、HITL、哈希链算法、接口与边界）见 §12。

- **`agent_threads`**：`(id PK, title, created_at, updated_at)` 对话线程（与 LangGraph `thread_id` 解耦——LangGraph 的 checkpoint thread 按轮次 `runId` 隔离）。
- **`agent_runs`**：`(id PK, thread_id, seq, question, mode, route, route_reason, status, current_node, answer, error, declined, model, referenced_ids JSON, interrupt JSON, decision JSON, citations JSON, citations_check JSON, memory JSON, trace_id, tokens_in, tokens_out, created_at, updated_at)`；`status ∈ running | awaiting_approval | completed | failed | cancelled`；对话删除时一并清理。
- **`agent_spans`**：`(seq PK AUTOINCREMENT, run_id, thread_id, trace_id, node, kind, name, status, started_at, ended_at, duration_ms, tokens_in, tokens_out, detail JSON, prev_hash, hash, created_at)`；`kind ∈ node | subgraph | llm | tool | retrieval | memory | guard | approval`；span 完成时按序落库，`hash = SHA-256(canonical(v:1 + 全部字段 + detail))`、`prev_hash` 链接同一 `trace_id` 上一条，形成可校验哈希链；`detail` 落库前经密钥脱敏与长度截断；`trace.verify()` 重算链并在篡改时返回首个异常 `seq`。
- **`agent_memories`**：`(id PK, namespace preference|semantic|episodic, key, content, tags JSON, source manual|agent|system, source_run_id, importance, created_at, updated_at, last_accessed_at, access_count)`；每命名空间上限 200 条；Agent 写入必须经 `memory_gate` 审批后再由 `memory_write` 落库；召回按词项重叠 + 重要度 + 时间衰减，偏好类始终保留候选。
- **`lg_checkpoints` / `lg_writes`**：LangGraph Checkpointer（`NodeSqliteSaver`），结构与官方 `@langchain/langgraph-checkpoint-sqlite` 对齐（`checkpoints(thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata)`、`writes(thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)`）；序列化使用 `JsonPlusSerializer`，`putWrites` 对 `WRITES_IDX_MAP` 特殊 channel 用 `OR REPLACE`、其余 `OR IGNORE`，批量写入包在 `storage.transaction()`；审批/恢复时用 `Command({ resume })` 从同一 `runId` 的最新 checkpoint 继续，已完成节点不重跑。
- **审计导出**：`agentAuditExport(runId)` 生成 `schema: ariadne.agent.audit/v1` JSON（thread / run / verification / spans），导出前验证哈希链；导出与 span 明细不包含明文 API Key（已测）。

## 4. 服务层接口（IPC 白名单）

`core.dispatch(method, args[])` 对应 `HANDLERS`：

| method | 参数 | 返回要点 |
|---|---|---|
| `getProfileSummary` | — | 画像摘要（stage/signals/topConcepts/topKeywords/topCats/exploreRatio/algorithm） |
| `getTaxonomy` | — | 内置 27 领域 + 关键词动态领域 + 自定义领域；36 顶会 + 12 期刊；内置 12 学者 + 本地高频作者 + 自定义研究者 |
| `getFeed` | `{mode, areaId, venueId, authorId, session?, count, rangeDays}` | **只读本地库**：`{label, items, profile?, updatedAt?, needsUpdate?, cache}`，不发起网络；旧固定切片接口（保留兼容） |
| `getFeedPage` | `{mode, areaId, venueId, authorId, methodId?, taskId?, paperId?, session?, limit=20, rangeDays, exclude[], refresh, cycle=true}` | **无限发现流（本地）**：本地池 + 本地库候选，排除 `exclude` 中已加载 id 后返回下一页；`methodId`（池 `pool:v1:method=<slug>`）/`taskId`（池 `pool:v1:task=<slug>`）按论文 `methods/tasks` 匹配补充；`paperId` 单篇入口（该论文排第一，后续接本地热门）；`venueId` 支持 `pwc:<slug>` 映射到目录会议；本地刷完一轮自动洗牌循环（`cycled=true`）；`refresh=true` 本地重选/洗牌；返回 `{label, items, profile?, totalLocal, sourceTotal?, remaining, exhausted, cycled, needsUpdate, updatedAt, cache}`，不联网 |
| `updateFeed` | `{mode, areaId, venueId, authorId, methodId?, taskId?, paperId?, session?, count, rangeDays}` | **显式更新**：① **探索实体（`methodId` / `taskId` / `venueId=pwc:<slug>`）以 Papers with Code 为主源**：`pullPwcEntity` 请求 `/api/v1/{methods\|tasks\|conferences}/{slug}/papers?page=1&page_size=count` → 归一化（仅保留有 `arxiv_id`）→ 合并入库 → 覆盖对应池（`pool:v1:method=…` / `task=…` / `venue=pwc:…`），返回 `primarySource:'pwc'`、`pwcMerged`、`pwcTotal`（接口 `count`）；失败或 `pwcEnabled=false` 自动回退 arXiv 检索式池，返回 `primarySource:'arxiv'`，失败回退带 `pwcFallback:true` + `pwcError`；两者都失败抛错并保留旧内容。② 其他来源：arXiv 按每页 `count` 篇（10–100）刷新最新页并续拉历史页，合并写入本地池/本地库（`paperId` 走热门池），并行 PwC 趋势列表按 `arxiv_id` 合并入同一本地库；后台触发 `syncCatalog({force:false})`。返回 `getFeedPage` 第一页（20 条）并附带 `pwcMerged`/`pwcError`/`arxivError`/`primarySource`/`pwcTotal` |
| `getCatalog` | — | 本地目录快照 `{syncedAt, recentDays, methods[686], tasks[324], taskAreas[6], conferences[28], trending[≤20], topDomains[8], trendingDomains[8], counts}`；只读 SQLite 的 `catalog` 命名空间，不联网 |
| `syncCatalog` | `{force?: boolean}` | 从 PwC 同步目录（方法/任务分页 `page_size=100`、All Domains `/areas/with-tasks/`、会议、趋势、趋势方法、`/tasks/top?limit=8`、`/tasks/trending?limit=8`）并写回 SQLite 的 `catalog` 命名空间（v2）；`force=false` 且 `schemaVersion ≥ 2` 且未过 `settings.catalogCacheHours`（默认 12h）才跳过，旧版 v1 快照会强制补同步；各来源独立容错，全部失败才报错且保留旧快照 |
| `enrichPaper` | `{arxivId?, paper?}` | 单篇详情懒增强（`/api/v1/papers/{arxivId}?include_resources=true`）：写 `pwc.citation_count / repositories / hf_* / leaderboard_ranks / conference / tldr`、`tasks/methods` 并集、会议回填；`pwcCacheDays` 内命中缓存；关闭或不支持时返回 `{ok:false}` |
| `getPwcStatus` | — | `{enabled, enriched, libraryPapers}` |
| `addCustomArea` / `removeCustomArea` / `addCustomAuthor` / `removeCustomAuthor` | `{name, query?}` / `id` / `{name}` / `id` | 自定义领域/研究者 CRUD（存 `store.custom`） |
| `search` | `{query, field, sortBy, max, fuzzy, rangeDays, force, priority}` | `{total, items(带 score), queryUsed, cache}` |
| `saveFavorite` / `removeFavorite` / `updateNote` | `{paper, folderId?}` / `id` / `(id, note)` | 收藏、移除、保存笔记（`folderId` 需为已存在收藏夹，否则按未分类） |
| `getFolders` | — | `{folders: [{id,name,createdAt,count}]}`；轻量列表，供收藏夹选择弹层使用（不返回论文列表） |
| `getLibrary` | — | `{items: Favorite[]（附 folderId 与装饰后的 paper）, folders: [{id,name,createdAt,count}], count}`；按 `savedAt` 倒序、收藏夹按创建时间正序 |
| `createFolder` / `renameFolder` / `removeFolder` | `{name}` / `{id, name}` / `id` | 收藏夹 CRUD：名称去空白 ≤30 字、同名报错；`removeFolder` 返回 `{ok, moved}` 并把夹内论文移回未分类 |
| `setFavoriteFolder` | `{id, folderId}` | 把收藏论文移入收藏夹（`folderId=''` 移回未分类；不存在则报错） |
| `recordSeen` | `paper` | 写入 `history` |
| `startDownload` | `{arxivId, pdfUrl, title}` | 入队（串行、间隔 1.5s） |
| `getDownloads` | — | `{items(带 progress), counts, dir, defaultDir, custom}` |
| `openDownloadsDir` / `setDownloadDir` / `resetDownloadDir` | — | 打开/校验并保存/恢复默认下载目录 |
| `trackEvent` | `{type, paper?, dwellMs?, query?, areaId?, note?}` | 推荐行为埋点，白名单 10 类事件 |
| `getStats` / `clearCache` / `getCacheStats` | — | 全局统计（含 cache 统计）/ 清空缓存 / 缓存统计 |
| `getNetworkInfo` | — | 当前代理配置与网络诊断信息 |
| `getDataDirectory` | — | `{ dataDir }` 当前数据目录（迁移走 Electron `set-data-directory`） |
| `researchSettingsGet` / `researchSettingsSet` | — / `{ baseUrl, model, apiKey? }` | 当前模型设置 / 保存单模型配置（兼容接口） |
| `researchStart` / `researchResume` / `researchCancel` | 见 §11 | 启动任务 / 从失败或中断阶段继续 / 取消任务 |
| `researchList` / `researchGet` | — / 任务 ID | 任务摘要列表 / 完整任务（含证据、片段、笔记、分析、报告） |
| `researchProjects` / `researchProjectCreate` / `researchProjectRename` / `researchProjectDelete` | 见 §11 | 研究分组查询/创建/重命名/删除 |
| `researchConversationRename` / `researchConversationDelete` / `researchConversationMove` | 任务 ID 与参数 | 对话重命名 / 删除整段会话 / 移动分组 |
| `researchModelList` / `researchModelSave` / `researchModelRemove` / `researchModelActivate` | 见 §11 | 多模型配置查询/保存/删除/切换当前 |
| `researchLibraryPapers` / `researchReadFiles` | `{ query?, limit? }` / `paths: string[]` | 本地库论文候选 / 读取引用文件（≤5 个，文本与 PDF 文本层） |
| `embeddingsStatus` | — | 语义检索状态：模式、模型缓存/下载进度、向量库类型、摘要/片段向量数、索引进度与错误 |
| `embeddingsConfigure` | `{ mode?, model? }` | 保存语义检索配置（仅 `off` / `local`；`mode=api` 会报错） |
| `embeddingsDownloadModel` | — | 下载/加载本地模型并开始后台建索引（本地模式） |
| `agentThreads` / `agentThread` | — / `threadId` | 知识 Agent 对话摘要列表 / 线程详情（含 `runs[]`、待处理 `pendingRunId`） |
| `agentStart` | `{ question, threadId?, mode?, referencedPaperIds? }` | 发起一轮 Agent 运行：`{ threadId, runId }`；同对话互斥、全局并发 ≤2、引用论文 ≤6 |
| `agentResume` | `{ runId, decision: { approved, note?, items? } }` | 恢复 `awaiting_approval` 运行（调研执行审批 / 记忆写入审批） |
| `agentCancel` | `runId` | 取消运行中（AbortSignal）或待审批任务 |
| `agentRewind` | `{ runId }` | 对话回退：先中止/标记取消该轮及之后处于运行或待审批的轮次，等待图任务收尾后删除这些轮次的 runs、spans 与 LangGraph checkpoint；返回 `{ ok, threadId, removedRuns, firstSeq }` |
| `agentRerun` | `{ runId, question? }` | 编辑消息并重新发送：先校验新问题、模型、并发与引用论文，再回退到该轮并以新问题重跑（沿用原 mode；已不在本地库的引用论文自动剔除）；自动生成的对话标题随编辑更新 |
| `agentThreadRename` / `agentThreadDelete` | `{ id, title }` / `id` | 重命名对话 / 删除对话（清理 runs、spans、`lg_*`；运行或待审批中拒绝） |
| `agentTrace` / `agentAuditExport` | `runId` | 执行追踪 `{ run, spans[], verification }` / 审计 JSON `{ filename, content, verification }` |
| `agentMemories` / `agentMemorySave` / `agentMemoryDelete` | `{ namespace?, query? }` / `{ namespace?, content, tags?, importance?, key? }` / `id` | 长期记忆查询（含统计）/ 手动新增或 upsert / 删除 |

Electron 额外通道：`ariadne.pickDirectory()` → `ipcMain.handle('pick-directory')` → `dialog.showOpenDialog({properties:['openDirectory','createDirectory']})`；另有研究相关通道 `save-research-api-key`、`save-research-config`、`save-research-model`、`remove-research-model`、`pick-research-files`、`export-research-output`，以及数据目录与标题栏主题通道 `pick-data-directory`、`set-data-directory`、`set-titlebar-theme`。

## 5. arXiv 抓取与调度

- **限速**：`export.arxiv.org` 官方要求请求间隔 ≥3s、串行；`MIN_API_INTERVAL = 3000`。HTML 列表抓取受 `Crawl-delay: 15s` 约束（本应用已不使用 HTML 抓取）。不碰 robots 禁止的 `/search`、`/api`。
- **双车道调度**：`scheduleApi(taskFn, priority)` + `pumpApi()`：
  - `high`=用户触发，`low`=预热/预取；总串行与 3s 间隔不变；
  - `pumpApi` 在等待 3s 间隔期间不锁定任务，等待结束后先取 `high`，再取 `low` —— 用户请求可插队低优先级以便尽快返回；
  - 正在执行的单个请求不可抢占（保持串行礼貌）。
- **重试**：`doApiFetch` 单次拉取总预算 **150s / 最多 3 次尝试**：429/5xx 尊重 `Retry-After`（无则 4s→8s 退避 + 随机抖动），网络层错误按 2.5s→5s 退避并在每次尝试内自动切换线路；其余 4xx 不重试。网络异常由 `netError` 归一为可读原因（连接被拒绝（检查代理是否启动）/ 连接超时（请检查网络或代理/VPN）/ 请求超时（arXiv 响应过慢）/ 连接被重置 / 域名解析失败）。超过总预算的错误追加“总耗时 150s 已停止重试”。
- **更新失败提示**：`cache.cached(force)` 失败回退旧值时在 `cacheMeta` 附带 `lastError`；`updatePool` 将真实原因透传为 `更新失败：<原因>（已保留本地库原有内容，可稍后重试）`（不再统一写“网络异常”）。`FeedPage` 在选项栏下方显示持久的 `.update-err` 提示（toast 仍同时弹出），下次「更新」成功或切换来源时清除；平铺与详细两种模式共用同一更新流程。
- **代理与多线路**：
  - 线路顺序：`系统代理（Electron session.resolveProxy 探测）→ 环境变量 HTTPS_PROXY/HTTP_PROXY → 直连`，`routeList()` 去重后依次尝试；`httpGet` 在当前线路**建连失败**（超时/拒绝/重置）时自动切换下一条，同一次请求内完成；`doApiFetch` 仍保留 4 次退避重试（3s→6s→12s），最终错误附带“已尝试：代理 …、直连”便于定位。
  - Electron `main.js` 在 `app.whenReady` 后调用 `session.defaultSession.resolveProxy('https://export.arxiv.org')`，解析 `PROXY/HTTPS host:port` → `core.setNetworkProxy('http://host:port')`（SOCKS 结果暂不解析，回退环境变量/直连）；Node 侧请求默认不读 Windows 系统代理，这是代理环境（Clash/v2ray 等）下直连超时的根因。
  - `ProxyAgent` / `Agent` / `undici.fetch` 复用单例（保持长连接）；建连超时 `CONNECT_TIMEOUT=15s`（undici 默认 10s 偏短）；单次 API 请求超时 120s、整次更新总预算 150s（100 条热门池服务端生成可达 60s+）；`FeedPage` 更新按钮实时显示已等待秒数（避免长时间无反馈像卡死）。
  - **网络诊断脚本**：`npm run diag:net`（`scripts/net-diag.mjs`）分层输出 DNS → 各线路 TCP 建连 → HTTPS 响应头/正文耗时与结论；`-- --stress` 追加直连 5 次稳定性，`-- --full` 追加 100 篇热门池请求。`getNetworkInfo` 可查看当前线路与生效代理（凭据已掩码）。
- **解析**：`fast-xml-parser`（`removeNSPrefix`、属性前缀 `@_`）→ `parseAtom` 统一成 Paper，派生 `tldr`（规则抽取问题/方法/结果句）、`tags`（关键词规则）与 `keywords`（tags + 概念词表抽取，去重最多 6 个）；`primary_category`、`pdf/abs` 链接齐全。新增保留 `comment`、`journal_ref`，由 `extractVenueInfo` 解析 `venue / venue_id / venue_kind / venue_year / report_type`：
  - 会议/期刊别名表由内置 `CONFERENCES`/`JOURNALS` 的 `co:`/`jr:` 别名自动生成，先查 `journal_ref` 再查 `comment`；年份取别名附近 4 位年份或 `'YY`；≤3 字符别名区分大小写避免误匹配；
  - `report_type` 由 `comment + journal_ref` 中 `oral / spotlight(highlight) / poster` 词边界匹配得到，优先级 Oral > Spotlight > Poster；未识别时来源为 `arXiv`、类型为空；
  - 旧缓存/收藏无 `comment` 时由 `decoratePaper` 在读取路径补齐（来源回退为 `arXiv`，关键词由 tags + 概念补算）。
- **代理兼容**：检测到 `HTTPS_PROXY/HTTP_PROXY` 时用 `undici` 包的 `fetch` + `ProxyAgent`（Node 内置 fetch 与 npm 版 undici 混用会报 `invalid onRequestStart method`）；无代理时用全局 fetch。

## 6. 检索与信息流基础

- **检索式** `buildQuery(query, field)`：已含字段前缀/布尔运算符的输入原样透传；否则按字段拼 `all/ti/abs/au/cat`，多词 `AND` 连接，引号短语保留。
- **时间范围**：`rangeDays > 0` 时以 `(query) AND submittedDate:[YYYYMMDDHHMM TO YYYYMMDDHHMM]`（UTC）拼接；池化实现下时间范围改在本地用 `inRangeDays` 过滤，不再进网络查询。
- **模糊重排** `fuzzyScore`：标题词 1.0 > 标题子串 0.92 > 作者词 0.85 > 摘要词 0.78 > 摘要子串 0.72，否则在词表内用字符二元组相似度（≥0.75 才计分），对拼写错误容错。
- **零结果兜底**：原始检索式且多词时，若 AND 结果为空，退化为 OR 组合再交给本地模糊重排兜底（返回的 `queryUsed` 会标注实际表达式）。
- **热门** `hotScore`：热点词命中 + 近 5 天衰减。

### 6.1 论文详情字段与渲染（发现 / 检索 / 收藏共用）

- **标题与摘要公式**：`src/components/PaperDetail.tsx` 的 `MathText` 将文本切分为普通文本 / 行内公式 / 行间公式，支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`，公式用 KaTeX（`katex.renderToString`，失败回退原文本）渲染；普通文本走 React 文本节点，不注入 HTML；对 `$5 and $10` 这类金额做简单避让。依赖 `katex` + `@types/katex`（字体随 `dist` 打包）。TL;DR、摘要、列表标题均经 `MathText`。
- **作者**：`AuthorList` 每位作者为按钮，点击生成 `au:"Last, First"` 检索式（`authorSearchQuery`）→ App `openSearch` 注入 `SearchRequest` → 检索页自动填充并检索；超过 max 位显示“等 N 人 · 展开全部”。检索页内点击作者直接 `jumpQuery` 原地重搜。
- **来源/会议**：`PaperMeta` 仅在解析到明确会议/期刊时显示 `venue + venue_year`（如 `CVPR 2024`，附「会议 / 期刊」标记），未识别或仅 arXiv 预印本时**整行不显示**；有 `venue_id` 时点击跳发现页该会议/期刊信息流（`filter = {kind:'venue'}`）。
- **报告类型（已从界面移除）**：后端仍解析 `report_type` 并保留 `session` 专场池接口（`pool:v1:session=<venueId>:type=<Type>`），前端不再展示「报告类型」行，也不提供专场跳转入口。
- **关键词**：`keywords`（tags + 概念）渲染为按钮，点击生成 `all:"<关键词>"` → 检索页自动检索；检索页内原地重搜。
- **摘要**：`AbstractBlock` 默认 CSS 3 行截断（`-webkit-line-clamp`），提供「展开阅读更多 ↓ / 收起 ↑」，展开时上报 `expand` 推荐信号。
- **PwC 作为第二抓取渠道（与 arXiv 合并进同一本地库，不做独立信息流/入口）**：新增 `electron/pwc.js`（趋势列表 + 单篇详情获取 + 合并规则 + 串行限速队列 `pwcMinIntervalMs`）；`cache.js` 新增 `getPaper / upsertPaper` 并让 `storeEntry` 对已存在论文做权威字段合并（arXiv 字段优先，保留 PwC 增强/任务方法/真实会议）；`core.js` 新增 `pullPwcTrending`（供 `updateFeed` 调用）与 `enrichPaper / getPwcStatus`。同一篇论文在 `papers` 表里一条记录，arXiv 字段为主，PwC 写入 `pwc` 命名空间；探索页不提供 PwC 趋势入口，也不建 `pool:v1:pwc:trending`。
  - 更新行为：点「↻ 更新」时 arXiv 与 PwC 并行拉取；PwC 失败仅记录 `pwcError` 不影响 arXiv 入库，arXiv 失败但 PwC 成功时仍返回本地最新第一页并附 `arxivError` 提示，两者皆失败才抛错。新合并的 PwC 论文直接进入本地库，对热门 / 为你推荐 / 随机 / 检索可见。
  - 合并规则：`arxiv_id` 去 `vN` 为唯一键；标题/摘要/作者/分类/链接/venue 以 arXiv 优先，PwC 仅补空；`tasks/methods` 并集（各≤10）；`pwc` 命名空间存 `paper_id/url/citation_count/conference/tldr/repositories(≤3, num_stars)/hf_models|datasets|spaces(≤3)/leaderboard_ranks(≤5)/trending_rank/trending_at/enriched_at`；本地未识别会议时用 PwC `conference_name` 回填 venue；无 arxiv_id 的 PwC 条目跳过。
  - 详情卡片：`PaperMeta` 展示「任务 / 方法」行；`PwcResources` 展示被引数、GitHub 仓库（★ stars / 官方标记）、HF 资源数、榜单徽章（`SOTA` 或 `#N on Dataset`）及“查看 ↗”；打开详细卡片 450ms 防抖后调用 `enrichPaper`，失败静默不影响浏览。
  - 设置项：`settings.pwcEnabled`（默认 true，false 时更新/PwC 增强/目录同步跳过）、`pwcEnrichOnOpen`、`pwcMinIntervalMs`、`pwcCacheDays`（默认 7）、`catalogCacheHours`（默认 12）；缓存容量默认提到 40 池条目 / 32MB 以容纳增强字段。
  - 保活池：`cacheMod.putRefs('pool:v1:pwc:merged', ids)` 写入 pinned 引用条目（不读写论文正文、淘汰时受保护），避免仅由 PwC 合并入库的论文在 `gcPapers()` 回收时被清掉；保留最近 600 篇。
- **PwC 目录快照与探索页实体化（`electron/catalog.js`）**：
  - 数据来源：`/api/v1/methods`（分页 `page&page_size=100` 共 686）、`/api/v1/tasks`（324）、`/api/v1/areas/with-tasks/`（All Domains：6 个 Research Area 分组，Audio 22 / General 37 / Language 23 / Other 17 / Video 20 / Vision 72 共 191 个顶层任务，保留分区简介、任务数、分区论文总数与每任务论文数；`normalizeTaskAreas`）、`/api/v1/conferences`（28）、`/api/v1/papers/trending?limit=20`、`/api/v1/methods/trending`（按 slug 合并 `trend_score / recent_paper_count`）、`/api/v1/tasks/top?limit=8`（Top Domain：按 `paper_count` 排序）、`/api/v1/tasks/trending?limit=8`（Trending Domain：`recent_paper_count / trend_score`，并带 `recent_days=30`）；所有请求走 `pwc.js` 的 `pwcApiGet` 同一串行限速队列，单页失败重试 1 次，各来源独立容错；快照存 SQLite 的 `catalog` 命名空间（v2，描述裁剪 240 字，约 418KB）。
  - 探索页结构（`ExplorePage.tsx`，v2）：顶部 `page-header`（eyebrow、标题「探索研究方向」、说明、同步时间与「同步目录」）→ **目录概览卡片**（热门研究方向 / 领域与细分任务 / 学术会议目录 / 我的兴趣订阅，点击平滑滚动并展开对应区块）→ **热门研究方向**（默认展开；高热度方向 / 近期上升方向两列，Top Domain / Trending Domain 各 8 个）→ **方法库**（`defaultOpen`，中文搜索框「搜索方法名称或描述…」+ 趋势优先 + 每次展示 20 个/「显示更多」每次 +40）→ **任务库**（默认收起，中文搜索 + 同样分页）→ **全部领域**（`taskAreas` 6 个分区卡片：名称 + `N tasks · M papers` + 简介 + 任务双列目录，点击进入 `任务 · X` 流）→ **学术会议**（PwC 28 个会议卡片）→ **研究领域订阅 / 研究者订阅**。区块标题为 `.section-toggle` 按钮（`aria-expanded` + 展开/收起提示）；`LibrarySection` 使用内部 `open`/`query`/`limit` 状态，其余区块用 `ExplorePage` 的 `openSections` 状态（初始仅 `trending: true`）；页签隐藏时保留，每次切回刷新本地快照。
  - 实体流：点击领域 / 方法 / 任务 / 会议分别生成 `FeedFilter = {kind:'task'|'method', id:slug, name}`、`{kind:'venue', id:'pwc:<slug>', name}` 或（保留）`{kind:'paper', id, name}` → App 设置 filter 并切到发现页；`FeedPage.poolArgsOf` 转成 `taskId / methodId / venueId / paperId`。Top/Trending Domain 均进入「任务 · X」流；`feedLabel` 输出「方法 · X」「任务 · X」「论文 · 标题」；`localSourceExtras` 按 `methods/tasks` 列表做归一化名称匹配（忽略大小写、括号与标点）。
  - **这些探索实体流的更新主源为 PwC**（`electron/pwc.js` `fetchEntityPapers(kind, slug, limit)` → `normalizeEntityPapers(data,{now, venueOverride})` / `mergeEntityPaper`；`core.js` `pwcEntityOf / entityPoolKey / pullPwcEntity`）：
    - 请求 `GET /methods/{slug}/papers`、`/tasks/{slug}/papers`、`/conferences/{slug}/papers`（`page=1&page_size=count`，上限 100）；列表对象自带 `citation_count / repositories / hf_* / leaderboard_ranks / tasks / methods / tldr`，归一化时直接写 `pwc.*` 并置 `pwc.enriched_at=now`（打开详情不再重复增强）。
    - 只保留有 `arxiv_id` 的条目（去 `vN`、去重）；已有本地论文按「已有 arXiv 字段优先、缺失才补」合并，`tasks/methods` 并集，`pwc` 写入；新论文补 `published / abs_url / pdf_url`（缺失回退 arXiv 链接）、`tldr`（`makeTldr`）、`tags`（`makeTags`），再经 `decoratePaper` 生成 `keywords / venue`。会议实体强制 `venue = catalog 会议名`、`venue_id = pwc:<slug>`、`venue_kind = conference`、`venue_year`。
    - 合并后的论文覆盖写入对应池（与 `poolForRequest` 同键）并 `rememberPwcIds` 保活；界面更新按钮标题/空态按钮文案按「从 Papers with Code 拉取」显示，成功 toast `已从 Papers with Code 更新到本地库（拉取 N 篇，来源共 M 篇）`（M 取自 `pwcTotal`；`updateFeed` 返回的是第一页 20 条，提示不再用固定页大小冒充展示总数）。
    - 回退：`pwcEnabled=false` 时直接走 arXiv 且不报 PwC 错误；PwC 请求/解析失败或无可用 arXiv 条目时走 arXiv 实体检索式池，返回 `pwcFallback:true` 与 `pwcError`，toast 以警告提示回退原因。研究领域 / 研究者流不走 PwC（PwC 无对应论文接口），仍为 arXiv 主渠道 + PwC 趋势。
- **发现页浏览模式**：`FeedPage` 的 `viewMode: 'detail' | 'list'`（localStorage `pt.feedView`），`feed-head` 右侧 `.view-toggle` 切换。`detail` 为原有单篇卡片（不变）；`list` 渲染 `.paper-list`（`max-height: calc(100vh - 268px)` + 内部滚动）中的 `.paper-row` 简略条目（序号 / 标题 MathText / 作者前 3 / 日期 / 分类与「会议 + 年份」/ 关键词前 3 / `tldr.problem || abstract` 单行省略 / 星标收藏 / 打开 arXiv）。点击条目设置 `index` 并切回 `detail`；`list` 模式下不启动停留计时与已读标记、禁用 `↑/↓/S/D/O` 快捷键。
- **无限发现流**（短片式，无固定总数）：前端每次向 `getFeedPage` 取 20 条，后续请求携带当前列表最近 800 个 id 作为 `exclude`。
  - 候选 = 当前来源分页累积的本地池+ `localSourceExtras` 从整个本地库（`cacheMod.listPapers()` 去重池）按来源匹配出的补充论文（热门/随机构成全库；领域按 `cat:`/检索词匹配；会议按 `venue_id`/别名匹配；学者按姓名匹配；为你推荐对全库跑 `rankForYou`）；未读优先。
  - 达到列表尾部前 4 条时自动预取下一页；详细模式点「下一条」到底时自动加载并前进到新第一条；平铺模式滚动到距底 320px 内追加行。
  - 本地候选按 `exclude` 取完后自动洗牌循环（`cycled=true`，label 追加「· 本地库循环」并 toast 一次）；本地库为空/该来源无匹配时 `needsUpdate=true` 引导点「更新」。
  - 顶栏操作：「⟳ 刷新」= `refresh=true` 从本地库重新挑选/洗牌并替换列表（不联网）；「每页拉取 20 / 50 / 100 篇」设置「↻ 更新」的分页大小（`updateFeed` 的 `count`，界面仅提供 20 / 50 / 100 三档，后端仍按 10–100 截断，默认 20，不再限制浏览总数）；平铺/详细共享同一列表状态。

### 6.2 收藏 / 收藏夹 / 笔记与独立下载页

- **收藏页（`LibraryPage.tsx`）只负责收藏管理**：收藏列表、收藏夹、笔记、导出（BibTeX / 纯文本 / CSV，按当前筛选列表导出；当前列表为空时导出按钮禁用）。v2 新增 `libraryQuery` 本地筛选框，按标题、作者、关键词与笔记做大小写不敏感子串匹配（作用域为当前收藏夹），无匹配时显示专用空态与「清空筛选」。下载队列与下载目录管理已拆到独立的「下载」页签。
- **笔记按需显示**：默认每张收藏卡片只显示「＋ 写笔记」按钮；点击后该卡片才出现 `<textarea class="note">`（自动聚焦），失焦时若内容变化调用 `updateNote(id, text)` 保存并 toast「笔记已保存」；已有非空笔记的卡片始终显示输入框；「删除笔记」调用 `updateNote(id, '')` 清空并重新折叠回按钮。未创建笔记时不渲染输入框。
- **收藏夹（管理入口前移到标签，2026-12-31 起）**：
  - 顶部 `.folder-bar`：`.folder-tabs` = 固定的 `.folder-tabs-fixed`（「全部 / 未分类」）+ 单行横向滚动的 `.folder-tabs-scroll`（各收藏夹标签，实时显示篇数；`overflow-x: auto` + 细滚动条，不再换行挤压）；每个收藏夹标签包在 `.folder-tab-wrap` 内，后跟 `.folder-tab-more`（`⋯`）按钮。
  - 点击 `⋯` 打开 `position: fixed` 的 `.folder-tab-menu`（宽 168px、`z-index: 80`，按按钮 `getBoundingClientRect()` 定位并夹在视口内，渲染在标签滚动容器之外以免被 `overflow` 裁剪）：显示收藏夹名 +「重命名」「删除收藏夹」。点击外部、按 Esc、滚动或窗口 resize 时收起（外部点击在捕获阶段监听 `pointerdown`，命中 `.folder-tab-menu, .folder-tab-more` 时忽略，保证 `⋯` 可正常切换/收起）。
  - 「重命名」或双击标签进入内联编辑（`.folder-tab-rename`：输入框 + ✓ / ✕，自动聚焦；Enter 提交 `renameFolder`，Esc 取消）。「删除收藏夹」调 `removeFolder`（`confirm` 确认，夹内论文移回未分类、不删收藏）；**仅当被删的是当前正在查看的收藏夹时才切回「全部」**，删除其他收藏夹不打断当前筛选，并清理重命名态与菜单。
  - 新建不再常驻输入框：`.folder-add-toggle`（`＋ 新建收藏夹`）点击展开 `.folder-add-form`（输入框 + 创建/取消；Enter 创建、Esc 或取消收起，创建成功自动收起），提交调用 `createFolder({name})`。
  - 原 `.folder-ops` 管理条（当前收藏夹 / 重命名 / 删除）已移除；每张收藏卡片操作行的 `.folder-select` 下拉（未分类 + 全部收藏夹，圆角 7px）调用 `setFavoriteFolder({id, folderId})` 即时移动；卡片 `folderId` 置空即未分类。
  - 前端按 `folderId` 客户端过滤与计数；`getLibrary` 同时返回 `folders`（含 `count`）供初始化。
- **收藏时选择收藏夹（`FolderPicker.tsx`）**：`FeedPage`（详细卡片「收藏 (S)」、平铺行内星标）与 `SearchPage`（结果卡片「☆ 收藏」）点击收藏时不直接写入，而是打开弹层：
  - 打开时调用 `getFolders` 读取收藏夹；列出「未分类」+ 各收藏夹（含篇数），单选高亮；底部主按钮动态显示「收藏（未分类）」/「收藏到「X」」。
  - 弹层内输入名称「＋ 新建」调用 `createFolder` 并自动选中新收藏夹；点确认才调用 `saveFavorite({ paper, folderId })`（`track('save')`、`recordSeen` 也在确认时触发），成功后关闭弹层、标记已收藏并 toast `已收藏到「X」`/`已收藏（未分类）`；取消、点遮罩或按 Esc 不收藏。
  - 弹层打开期间发现页键盘快捷键停用；已收藏论文再次点击提示「已经在收藏里了」。
  - 已在收藏页的论文仍可用卡片操作行的 `.folder-select` 随时移动收藏夹。
- **下载页（`DownloadsPage.tsx`）**：`App.tsx` 第五个页签「下载」（导航徽标显示活动任务数；`#downloads` 可直达）；仅页签可见时轮询 `getDownloads`（有活动任务 1s，空闲 3s）。v2 页面包含 4 张状态统计卡片（下载中/排队中/已完成/失败，可点击按状态筛选，再次点击取消）、保存位置栏（自定义/默认 chip + 路径）、任务列表（状态标签、进度条/百分比/字节、完成路径、失败原因 + 重试）与筛选空态；「打开下载目录」在页头。`DownloadTray` 可折叠显示当前下载项与排队队列，在下载、研究助手与设置页签隐藏，导航徽标仍显示活动下载数。收藏卡片仍保留单个「下载 PDF」快捷动作。

### 常规 arXiv 更新分页

`feed-sync.js` 为每个检索式保存独立历史游标与固定 UTC 分钟截止时间。首次更新读取历史窗口第一页，后续更新刷新最新页，同时读取历史窗口的下一页。历史读完后继续刷新最新页。每次通常请求一至两页，沿用串行限速与重试。分页结果按论文 ID 合并，写盘成功后提交 SQLite `sync.arxiv` 命名空间中的游标，失败重试会重新读取同一页。进程重启继续原进度，调整每页数量按已读取偏移继续。现有缓存容量限制仍然生效，随机模式和 Papers with Code 使用各自原有拉取逻辑。

## 7. 个性化推荐机制

模块：`electron/recommend.js`。流程为 **行为事件 → 双时间尺度 Rocchio 词项画像 → FTS5 BM25 召回 → 七维打分 → MMR 与配额重排 → 探索位 → 推荐理由**。

词项来自标题、摘要、标签，权重分别为 2、1、1.5，采用对数 TF 与 L2 归一化。Rocchio 显式意图、正反馈、负反馈系数为 1、0.75、0.15，负值截断，保留前 64 词。取前 24 词在合格候选中进行 BM25 OR 召回，预算为 `min(600,max(200,limit*20))`，并补入关注作者与新鲜探索候选。无匹配时使用新鲜候选兜底。该方案无需训练模型，权重为初始经验配置，效果需要通过行为回放评估。

### 7.1 行为信号（`trackEvent`）

| 事件 | 强度 | 前端触发点 |
|---|---|---|
| `save` | 5 | 收藏成功 |
| `note` | 6（笔记文本额外抽概念 ×0.5） | 笔记失焦保存且非空 |
| `download` | 4 | 发起 PDF 下载 |
| `open_abs` | 3 | 打开 arXiv 链接 |
| `search_click` | 2.5 | 点击检索结果标题 |
| `expand` | 1.5 | 展开完整摘要 |
| `search` | 1（检索词抽概念） | 提交检索 |
| `area_pick` | 2（领域种子：该领域分类×0.8、概念×0.8） | 冷启动选领域 / 探索页选领域 |
| `view` | 停留 ≥2s：`min(dwell/30s, 2)`；<2s 记 −0.5（快速跳过） | 切卡/离开页面时上报 |
| `dislike` | −3 | “🙈 不感兴趣” |

- 长期画像 τ=14 天；短期意图 τ=2 小时并额外 ×1.5；读取时按时间戳即时衰减。
- `history`（已读，用于发现页去重）与 `view` 信号解耦：前端在卡片离开/重载时上报 `view` 停留信号，但只有停留 ≥3s 或显式操作（收藏/下载/打开/展开/不感兴趣）才调用 `recordSeen` 写 `history`。这样快速切换数量/时间范围不会把刚加载的卡片误判为已读导致列表变化。
- 兼容迁移：没有 `save` 事件的历史收藏按其 `savedAt` 补算一次 save 权重。
- `dislike` 额外：论文进 `disliked` 永久过滤；其最高权概念进 `muted` 屏蔽 30 天（含该概念的论文 Rel ×0.3）。所有正负反馈事件都按 `eventDecay` 衰减，`dislike` 近期的画像压降更强、久远的会自然减弱。

### 7.2 研究关系图

- 受控概念词表 29 个（**英文正则 + 中文别名**同义归并：LLM/大语言模型/大模型、RAG/检索增强、Retrieval/检索、Evaluation/评估/评测、Benchmark/基准、Diffusion/扩散、Multimodal/多模态、Transformer/变换器、RL/强化学习、Alignment/对齐、Reasoning/推理、CV/计算机视觉、VLM/视觉语言、Federated/联邦学习、GNN/图神经网络、Code/代码生成、Robotics/机器人、AI Safety/安全对齐/越狱、Hallucination/幻觉、Fine-tuning/微调、Prompting/提示词、Embedding/嵌入向量、Medical/医学、Speech/语音、Efficiency/模型压缩/剪枝/量化、3D/三维/点云、Time Series/时间序列、Quantum/量子）；12 领域种子 `AREA_SEEDS`；`electron/lexical.js` 的 `tokenize` 对英文保持原分词，对无空格 CJK 文本生成相邻二字组（bigram），避免整句被当作单个超长词丢弃。
- 论文→特征 `paperFeatures`：`c`=概念权重（标题命中×2、摘要×1、标签×1.5，归一化取 Top8）、`cats`、`primary`、`au`（前 2 作者）、`pub`，以及归一化词项向量 `terms`。
- 特征库 `store.recommend.papers` ≤1500 篇；`ingestedIds` 保证同一篇只计入一次共现图。
- 共现图：`df[label]`、`pairs[a|b]`、`total`；PMI = `max(0, ln(n_ab·N/(n_a·n_b))) × min(1, n_ab/2)`（低频共现收缩：只共现 1 次的噪声对权重减半）；二跳扩散 `cSpread[c]=Σ_{c'} PMI(c,c')·share(c')` 归一化，最终 Graph 原始分 = `Σ w·(share(c) + 0.3·cSpread(c))`，在候选集内 min-max 归一化。

### 7.3 七维打分与重排

| 维度 | 权重 | 计算 |
|---|---|---|
| Rel 兴趣相关 | 0.65 | 有词项画像且候选存在词面重叠（BM25 或词项余弦 > 0）时为 `0.5·归一化BM25 + 0.3·词项余弦 + 0.15·分类亲和 + 0.05·作者亲和`；无词面重叠（中文查询/跨语言）退回 `0.7·概念余弦 + 0.2·分类亲和 + 0.1·作者亲和`；含屏蔽概念 ×0.3 |
| Graph 图相关 | 0.05 | 二跳扩散分（候选内归一化） |
| Fresh 时效 | 0.10 | `exp(−ageDays/10)`，按 `published` |
| Hot 热度 | 0.03 | 14 个热点词命中数 `/8` 封顶 |
| Quality 质量代理 | 0.02 | 标签丰富度 + 摘要长度 + `cs.*` 分类（引用数不可得的折中） |
| Novelty 新颖 | 0.05 | `1 − maxSim(论文, 近期收藏/浏览 Top45)` |
| Explore 探索 | 0.10 | `0.5/√(1+分类曝光) + 0.5/√(1+论文曝光)`（UCB 思路） |

- 总分为 7 维加权和；`WEIGHTS` 常量集中定义。
- **曝光疲劳**：最终 `score` 乘以曝光衰减因子 `1 − 0.45·exp(−ageHours/18)`（刚展示过最低约 0.55 倍，18 小时时间常数恢复）；`exposures.lastShown` 记录每篇最近展示时间（上限 3000 条，超限淘汰最早），避免跨会话重复占屏，点击/收藏后论文仍由 `seen` 永久排除。
- **MMR**：λ=0.85，贪心选择 `0.85·score − 0.15·maxSim(已选)`；相似度采用混合相似度 `0.6·词项余弦 + 0.4·概念重合`（`featureSimilarity` 可测），能识别「同一概念不同措辞」的相似论文，增量维护候选与已选集合的最大相似度。
- **配额**：单主分类 ≤ `ceil(limit·0.4)`；同一第一作者 ≤2 篇。
- **探索位**：`ε=0.3`（稀疏）或 `0.1`（丰富/暖画像）；从剩余候选中选“高新鲜/热度、低相关（< 相关度中位数）”替换尾部槽位，且不突破分类与作者配额。
- **过滤**：已读（history）、已收藏、已下载、`disliked`、`seen`（通过 `rankForYou` 内统一排除）。
- **理由**：`reasons[]` 最多 2 条 —— `探索发现 · 帮你看看新方向`、`匹配主题：X、Y`、`因为收藏了/看过 «标题…»`、兜底 `根据你的阅读兴趣挑选`。
- **画像指纹** `profileHash`：`stage + 收藏 id 列表 + Top 分类 + Top 概念 + Top 词项权重` 的 djb2 哈希（供缓存键/调试，池化后不再进 feed 键）。

### 7.4 冷启动与实时更新

- **阶段**：无正信号 `cold`；<5 个 `sparse`；≥5 个 `rich`。`exploreRatio`：`rich→0.1`，其余 `0.3`。
- **冷启动内容**：跨领域热门——按主分类分组轮流交错取卡（天然覆盖多领域），组内按 `0.6·Hot + 0.4·Fresh` 并乘以曝光疲劳因子排序；理由为 `冷启动 · 跨领域热门`；发现页顶部展示 12 领域引导 chip，点选后写入 `area_pick` 并重载。
- **实时更新**：事件即时写盘并增量影响画像；当前批次卡片不突变（仅 `dislike` 当场移除该卡）；下一批（换一批/重载）自动用新画像重排；候选池全看遍时才等一次强制刷新。

### 7.5 效果评估指标（设计目标）

- 离线（事件日志回放、时间切分）：nDCG@10、Recall@20、MRR（以下一次会话的收藏/下载/打开为标签）、覆盖率、域内多样性（1−平均余弦、分类熵）、新颖度（未读比例、中位发表年龄）、探索命中率。
- 在线（本地聚合，隐私优先）：CTR、收藏率、下载率、有效阅读率（≥30s）、快速跳过率、不感兴趣率、换一批率、次日回访；护栏：首屏 P95、额外 API 数、429 数。
- A/B：会话级 10% 分流对照旧版策略，两比例检验 + bootstrap CI；参考目标：收藏率 +20% rel、有效阅读 +10%、快速跳过 −15%、nDCG@10 +0.05。

### 7.6 展示形式

- 「为你推荐」卡片流：顶部画像横幅（`推荐依据：概念 ｜ 偏好分类 ｜ 互动次数 · 探索位%`）或冷启动引导；卡片内理由条（普通主题/行为理由为蓝色，探索位为绿色 `探索发现`）；底部 `🙈 不感兴趣`。
- 「探索」页结构（v2）：顶部概览卡片 → 热门研究方向（默认展开）/ 方法库（默认展开）/ 任务库 / 全部领域（6 个 Research Area 分组任务）/ 学术会议 / 研究领域订阅 / 研究者订阅（目录来自 SQLite `catalog` 命名空间快照，本地离线；选领域同时作为推荐种子，领域或任务 / 方法 / 会议进入对应本地无限流）；方法库与任务库支持本地搜索与分批展示，其余区块默认收起、点击标题展开或收起。完整说明见 §6.2「PwC 目录快照与探索页实体化」。
- 检索页/「收藏」页的事件埋点让所有页面行为都能反哺推荐。

## 8. 缓存设计（两级 + HTTP 语义）

模块：`electron/cache.js`。

### 8.1 结构与键

- **L1 内存**热条目（MRU 列表 ≤8）+ **L2 SQLite** 缓存记录与论文表，写入 debounce 400ms + 事务；`entriesDirty/papersDirty` 分离，避免每次都重写大论文池。
- 缓存单位 = 候选池（见 §9）：`pool:v1:trending`、`pool:v1:area=<id>`、`pool:v1:venue=<id>`、`pool:v1:author=<id>`、`pool:v1:foryou:cats=<cat|cat|cat>`（排序后拼接）、`pool:v1:search:q=<hash>:field=…:sort=…:range=…:fuzzy=…`、`pool:v1:cat=<c>:range=<d>`（随机池）。检索词规范化：trim → 合并空白 → NFC → 小写 → djb2。
- 论文正文按 `arxiv_id` 去重入 `papers`；条目只存有序 `{id, score?, reasons?, explore?}`；响应通过 `resolvePayload` 还原为完整 Paper 并回填动态字段。

### 8.2 过期、容量与淘汰

| 参数 | 默认值 | 说明 |
|---|---|---|
| fresh TTL | feed 10min / search 15min / pool(随机) 30min / 空结果 5min | `freshTtl` 随条目存储；0 结果自动 5min |
| stale 区间 | 至 24h `hardTtl` | 立即返回旧值 + 后台刷新（SWR） |
| 容量 | 条目 `maxEntries=40`（`settings.cacheMaxEntries` 5–100，`pinned` 条目豁免淘汰）；论文池 ≤5000 篇 / ≤32MB；L1 ≤8 | 双上限同时生效 |
| 淘汰 | LRU 至 80% 水位（`floor(max*0.8)`）；回收无引用论文 | 避免每次写入抖动 |
| 后台刷新失败冷却 | 60s（`revalidateCooldown`） | 离线时不反复打接口 |
| 启动免拉取宽限 | 默认 30s（`settings.startupGraceSeconds` 可调；`settings.startupNoFetch=false` 关闭） | 期内 stale 只读返回旧值，`grace:true`、`refreshing:false`，**不触发后台刷新** |
| 关闭开关 | `settings.cacheEnabled=false` | 关闭后直连，行为与改造前一致 |
| 旧键清理 | 启动时丢弃非 `pool:v1:` 前缀条目 | 版本/键格式升级后回收容量 |

### 8.3 读写语义与并发

`cached(key, {freshTtl, load, force})` → `{payload, cacheMeta:{status: fresh|stale|miss, cachedAt, ageMs, refreshing, staleReason?}}`：

- **fresh 命中**：`hits++`，`touch`（`lastAccessAt`/`hits`/L1），零网络。
- **stale 命中**：`staleHits++`；在启动宽限期内直接返回且 `grace:true`，**不联网**；宽限期外立即返回旧值并 `maybeRevalidate` 后台刷新（若已有 inflight 或 60s 内失败过则跳过）。
- **miss / force**：走 `runFetch`；同键并发通过 `inflight: Map<key, Promise>` **single-flight** 合并（force 与普通请求同键也合并）。force 失败且存在未过 `hardTtl` 旧值时返回旧值并标 `staleReason:'network-error'`（stale-if-error）。
- 成功写穿：`storeEntry` 覆盖条目、入论文池、LRU、`evictIfNeeded`、scheduleFlush；`deleteEntry`/过期清理时会回收无引用论文。
- 磁盘损坏/缺失：`initCache` 整体 `try/catch` 按空缓存重建；写失败降级为内存缓存。

### 8.4 响应与界面

- 所有 `getFeed` / `search` 响应带 `cache` 元信息；`cacheBadgeText` 映射为徽标：`⚡ 缓存命中 · x 分钟前` / `⚡ 磁盘缓存 · x 分钟前（启动宽限，未联网）` / `⏳ x 分钟前缓存 · 后台更新中…` / `⚠ 网络异常 · 显示 x 分钟前的缓存` / `已刷新`。
- 缓存统计并入 `getStats().cache`；`clearCache` 可手工清空；Electron `app.on('before-quit')` 调用 `core.flushCacheNow()` 同步刷盘，避免 400ms 去抖窗口内退出丢最近写入。

### 8.5 测试要点（已覆盖，见 §13）

键规范化同/异键；TTL 三态边界；LRU 水位与回收；单飞并发；force 失败回退；后台刷新失败冷却；0 结果短 TTL；磁盘损坏重建；重启持久化；clearCache。

## 9. 抓取提速：池化切片与后台预取

### 9.1 瓶颈拆解

| 环节 | 典型耗时 | 结论 |
|---|---|---|
| 等串行队列（补齐 3s） | 0–3s | 优先级/预取可减少用户等待 |
| RTT+TLS | 0.1–0.5s | 后续可用连接复用优化 |
| export API 生成响应 | 单条 5–9s；100 条 16–47s（沙箱经代理；直连一般 2–10s） | 不可压缩，只能少请求/提前请求 |
| 解析/打分/渲染 | <50ms | 可忽略 |

底层约束：export API 必须串行 ≥3s（不做 API 并发）；HTML 15s crawl-delay 更慢不采用；全量快照数据更新滞后。因此提速策略是**池化减少请求数 + 预取隐藏延迟 + 本地处理**，而不是并发打 API。

### 9.2 池化切片（已实现）

- **信息流（热门/领域/会议/学者）**：池键只含来源，不含 count/rangeDays；按所选分页大小累积入池。
  - 请求时本地：`inRangeDays` 过滤 → 未读（不在 `history`）优先 → 取前 `limit` 条；**未读不足时用该范围内其余（已读）按池原顺序补齐**，返回数量恒等于 `min(limit, 该范围内池条数)`，且同一池同一范围内前缀稳定（30 ⊂ 50 ⊂ 100）。
  - 改条数 / 改时间范围 / 点「换一批」（取下一批未读）**全部 0 网络**。
  - 未读不足（`picked.length < limit`）时用该范围内其余（已读）补齐（v0.4 起不再自动刷池，只有点「更新」才刷新池）；池内该范围不足 count 时（如窄时间窗）返回实际条数。
  - 「已读」判定：卡片**停留 ≥3s**（`view` cleanup 时判断）或发生收藏/下载/打开/展开摘要/不感兴趣等显式操作才写 `history`；快速切换数量/时间范围不产生已读记录，列表不会因调参而位移。
- **随机模式（例外说明）**：每次从随机分类池（`pool:v1:cat=…:range=…`）随机洗牌抽取，分类与分页起点都是随机选择的，条数 = `min(count, 该池条数)`；当时间范围较窄或该分类样本少时，池条数本身就可能小于 count（如实测 `cs.MA + 近7天` 池仅 14 条），因此数量与内容天然随机，这是随机模式的预期行为。
- **为你推荐**：候选池按画像 Top3 分类（排序拼接）分页累积候选；每次请求本地重排（七维 + MMR + 理由 + 曝光更新）。仅当可推荐数=0 才等一次强制刷新，<limit 则触发后台刷新。
- **检索**：池拉 100 条并本地 `fuzzyScore` 排序切片；改 `max` 不重拉（键去 max）。`total` 仍返回 API 的命中总数。
- **随机**：池不变（按 cat+range 30 分钟，随机抽取）。
- 池缓存仍沿用 §8 的 TTL/SWR/容量/LRU/single-flight 机制。

### 9.3 显式「更新」与本地库模式（v0.4 起）

> v0.3 的启动预热（`prewarm`）、浏览过半后台预取（`prefetchNext`）、未读枯竭自动刷池已全部**移除**：只要用户不点「更新」，应用就不发起任何 arXiv 拉取。

- **读路径（纯本地）**：`getFeed` 调用 `cacheMod.readPayload(key)`（不联网、不刷新、忽略时间过期，只按容量 LRU），命中后本地切片/重排；没有该来源池时返回 `{items: [], needsUpdate: true, updatedAt: null}`，前端展示空态并引导点「更新」。返回 `updatedAt`（该池 `fetchedAt`）供前端显示“本地库 · 更新于 …”。
- **写路径（仅显式更新）**：发现页「↻ 更新」→ `updateFeed(args)`：arXiv 渠道按当前来源构造 loader（`poolForRequest / foryouPool / randomPoolTask`，方法/任务用 `all:"名称"`、`paperId` 走热门池）→ `updatePool` 调 `cacheMod.cached(key, {load, force: true, freshTtl: LOCAL_TTL})` 覆盖池；同时 PwC 渠道 `pullPwcTrending(count)` 合并趋势论文入库；两者并行、互不阻塞（arXiv 失败但 PwC 成功仍返回并提示），并后台触发 `catalog.syncCatalog({force:false})`（TTL 内跳过）；再走 `getFeedPage` 本地切片/重排返回最新。按钮期间置 `updating` 状态防重复点击；成功后 `updatedAt` 更新与 toast 显示两渠道数量。
- **检索**：提交「检索」本身是显式动作——本地池不存在时联网拉取并入库（`pool:v1:search:…` 不再随时间过期）；相同条件再检索直接读本地；新增「↻ 更新」按钮传 `force:true` 强制重拉。失败时保留已有结果并报错。
- **随机模式**：浏览只从本地已有的 `pool:v1:cat=…:range=…` 随机池抽卡（没有则空态）；「更新」时随机选一个分类池拉最新 100 条覆盖后抽卡。
- **容量与持久化**：本地库即 SQLite 缓存池，条目不再按 24h 过期（`hardTtl` 改为极大值，仅按 `maxEntries=40` LRU 与 `papers` 5000 篇/32MB 容量淘汰或手动 `clearCache`；`pinned` 引用池如 `pool:v1:pwc:merged` 不参与淘汰）；`settings.cacheFreshMinutes`/SWR 等自动刷新路径在新模式下不会触发。Electron `before-quit` 仍会 `flushCacheNow()` 同步落盘。
- **离线/免拉取**：任意次重启、切来源、改数量/范围、换一批均不会联网；只有点「更新」（或检索首次/更新）才占用 API 队列（串行 3s 规则不变）。

### 9.4 研究领域 / 研究者扩展与自定义

- **内置领域**扩到 27 个（原 12 个 + 语音与音频、3D 视觉、时间序列、推荐系统、信息检索、智能体、代码智能、模型效率、医学影像、AI for Science、具身智能、自动驾驶、视频生成、因果推断、隐私与可信）。
- **顶会 36 个 + 期刊 12 个**分开列出（新增 WACV/BMVC/ACCV/MICCAI/EACL/COLING/ALT/KDD/WWW/SIGIR/WSDM/CIKM/RecSys/ICRA/IROS/CoRL/RSS/AAMAS/HRI/INTERSPEECH/ICASSP/MLSys 与 JMLR/TPAMI/IJCV/TMLR/TACL/TNNLS/TIP/JAIR/NMI/Science Robotics/Pattern Recognition/AIJ）；查询用 `co:`/`jr:` 多别名拼接，覆盖度取决于论文 comment/journal-ref。
- **关键词动态领域** `libraryInsights()`：扫描 `cacheMod.listPapers()` 的本地库正文，用 `recommender.extractConcepts` 统计概念频次（`n≥2` 且非内置已覆盖），取 Top12 生成 `kw:<label>` 领域（查询式取 `recommender.CONCEPT_QUERIES`）；结果按论文池数量/60s 缓存（`state.insightCache`）。
- **高频作者**：同一扫描统计作者出现次数（`n≥2`、排除内置），Top10 生成 `au:<name>` 研究者；`resolveAuthor` 构造 `au:"Last, First"` 查询。
- **自定义**：`addCustomArea({name, query?})`（留空 → `all:"名称"`；填普通词 → 短语；含字段前缀/布尔 → 原样）与 `addCustomAuthor({name})`，存 `store.custom`；`getTaxonomy` 合并内置 + 动态 + 自定义并带 `dynamic/custom/count` 标记；ExplorePage 提供添加表单、徽标与自定义项 × 移除（调用后 `onChanged=loadTaxonomy` 刷新目录）。
- 动态/自定义来源同样遵守本地库模式：首次点击进入为“本地库暂无内容”，点「更新」后拉取入池。

### 9.5 历史：v0.3 后台预取与优先级（已移除）

- 保留但暂不使用的设施：API 双车道 `apiLanes {high, low}` 与 `apiFetch(..., priority)`（串行 3s 不变，等待期间 high 可插队）；当前仅 high 路径被调用。
- 曾实现的 `prewarm / ensurePoolWarm / triggerPoolPrefetch / prefetchNext`、启动 30s 宽限 `startupGraceSeconds` 在 v0.4 显式更新模式下不再触发（`cache.js` 中相关字段与逻辑保留以兼容旧数据）。

### 9.6 缓存设计与池化设计的关系

早期缓存设计把“一次查询的结果”当缓存单元（键含 count/range/max）；实现池化后缓存单元下沉为“候选池 + 论文正文池”。§8 的 TTL/淘汰/single-flight/回退等机制不变，收益是键空间更小（条目数即池数，40 条容量可存更多语义不同的池）、改参数零请求。

### 9.7 实测记录（临时目录，测完已清理）

| 场景 | 结果 |
|---|---|
| `getFeed(trending, count=5)` | miss，16.3–27.8s，5 条 |
| 紧接 `count=12` | **fresh 0ms**，12 条，前缀一致 |
| 看 5 条后再次 `count=5` | fresh 0–1ms，5 条，与已读重叠 0 |
| `rangeDays=7` | fresh 0ms，5 条全部 1 天内 |
| `search(diffusion…, max=4)` → `max=9` | miss 26–48s → **fresh 9–11ms**，9 条、分数降序 |
| `foryou` 冷启动（复用 trending 池） | fresh 29–35ms，返回 5 条 |
| `foryou` 暖画像首次 → count 8 | miss 14.5s → fresh 24ms，理由 `匹配主题：Agent / 因为收藏了 «…»` |
| `prefetchNext(trending)` ×2 | 首次 `{ok:true}`，第二次 `{ok:false}`（冷却） |
| 后台预取完成 | 30.3s 后 `misses` 2→3，`entries=3 papers=229` |
| 进程重启后 trending | 磁盘池 fresh 命中，0 网络 |
| 修改数量/范围稳定性（真实缓存副本，全池已读） | `count=30/50/100 → 30/50/100` 条；`count=30+近7天 → 30` 条；前缀 30⊂50、50⊂100、重复请求完全一致；`area=cv count=20 → 20` 条 |

## 10. 下载与进度

- 流式下载：`res.body.getReader()` 逐块累计 `got/total/pct`，写入 `state.progress[id]`，每 800ms 节流写盘；完成后 `Buffer.concat`、校验 `%PDF-`、写 `.pdf` 并记录 `path/bytes`。
- 串行单线程队列 + 1.5s 间隔；`getDownloads` 对 downloading 项附带 `progress`；失败保留 error，可重试（再次点击/「重试失败」）。
- **前端**：`DownloadTray`（右下角，1.2s 轮询，跨页面可见，点击跳「下载」页）与独立的 **「下载」页签**（`DownloadsPage.tsx`：状态标签、进度条、已下/总字节、失败原因+重试、保存位置、更改目录/恢复默认/打开目录；仅可见时轮询，有活动任务 1s、空闲 3s）。任务从有到无时顶部 toast 提示。下载管理不再放在「收藏」页。
- **研究助手全文**：`fulltext.js` 使用独立下载链路顺序拉取 arXiv PDF（单文件 ≤40MB、超时 60s、相邻请求间隔 ≥1.2s），缓存为 `data/fulltext/<id>.pdf`，按页解析文本缓存为 `<id>.v1.json`；与用户主动下载队列互不影响。

---

## 11. 研究助手（7 阶段深度调研）

> 模块：`electron/research.js`（阶段状态机、分组/任务、模型配置、证据与引用校验）、`fulltext.js`（PDF 全文）、`attach.js`（引用文件）、`src/pages/ResearchPage.tsx`。与知识 Agent 的分工见 §12.15。

### 11.1 首期范围与技术选择

采用现有 Electron + React + TypeScript 界面、Node.js ESM 服务层与 node:sqlite 存储。研究运行时位于独立的 `electron/research.js`，经 Core 白名单 action 接入桌面 IPC 和浏览器预览 HTTP。研究检索默认使用 arXiv（按提交时间倒序拉取最新匹配），用户可切换为本地 FTS5/BM25 召回，复用已有代理、限速和论文缓存。全文处理位于 `electron/fulltext.js`，使用 `unpdf`（内置 pdf.js）在 Node 内直接完成 PDF 下载缓存、按页解析、分块与片段检索，无需 Python sidecar；引用文件读取位于 `electron/attach.js`。语义检索可选接入：`electron/embeddings.js`（本地 ONNX 嵌入）、`vectorstore.js`（SQLite 向量表 + sqlite-vec）、`hybrid.js`（RRF 与重排）、`semantic.js`（索引队列与混合召回），默认关闭且任何失败都退回纯 BM25。

当前用显式阶段状态机管理有限流程：`plan → search → select → fulltext → notes → analyze → report`，各阶段状态与中间结果逐步落盘，据此实现断点续跑。LangGraph JS 已用于开放式「知识 Agent」（见 §12）；研究助手保留确定性的 7 阶段状态机，作为完整的深度调研路径。Python sidecar 与扫描件 OCR 暂不引入。

### 11.2 已实现流程

```text
输入问题（可选：引用本机文件 / 引用本地库论文）
  → [plan] 模型生成 3–4 条英文检索词（输入含已引用论文标题与附件摘录）
  → [search] 本地 FTS5 或 arXiv 检索：arXiv 按提交时间倒序拉取最新匹配（每条最多 12 篇），去重后候选最多 40 篇；已引用论文直接进入候选
  → [select] 模型基于问题与标题/摘要做语义筛选，最多选 10 篇证据论文，相关时优先较新工作；用户显式引用的论文强制保留；建立 E1…En 摘要证据快照
  → [fulltext] 对入选论文自动获取全文：下载 arXiv PDF（缓存于 data/fulltext）→ 按页提取文本 → 分块（约 1000 字符、重叠 120）→ 以问题/检索词/标题做片段检索（默认 BM25；开启语义检索后为 BM25 + 向量 → RRF 融合 → 规则重排），每篇保留最多 4 个片段（附页码）；成功时追加 E#.# 片段证据，失败或两路均无命中时回退摘要证据并记录原因
  → [notes] 对每篇证据论文生成结构化阅读笔记（研究问题、方法、数据集、贡献、结果、局限、概括），输入为题目、摘要与已选全文片段
  → [analyze] 按规划检索词与论文内容词项重合度划分子主题 → 每个子主题生成分析（研究现状、一致点、争议点、研究空白、演化）→ 全局综合分析（整体概况、共识、争议、空白、时序演化、方法演进、子主题差异、总结展望）；笔记与分析快照随任务保存
  → [report] 模型综合摘要、全文片段与多阶段分析生成报告，引用 [E#]（整篇/摘要）或 [E#.#]（具体片段并标注页码）；附件文本作为不可信参考资料一并提供
  → 校验引用编号与片段编号，保存报告
  → 在同一会话中追问并以新证据继续（自动完成检索、语义筛选、全文处理、阅读笔记、多阶段分析与综合，无需人工选文）
```

候选论文总量最多 40 篇，整个流程在所选来源与模型服务下自动完成，不再要求用户从候选列表中挑选论文；旧版本停在「待选论文」状态的历史任务在点击继续时会自动进入语义筛选阶段。模型接口使用兼容 Chat Completions 的 `/chat/completions`，填写的地址应包含 `/v1` 等服务自身的前缀。用户需自行启动模型服务或提供远程服务地址与可用模型名称。默认地址为本机 `http://127.0.0.1:11434/v1`，模型名称需用户填写。

研究问题会在规划、语义筛选、结构化阅读笔记、多阶段分析（子主题与全局）与综合阶段发送给所填模型服务：语义筛选发送候选论文的标题、作者、发表日期与摘要片段；阅读笔记与多阶段分析发送入选证据的标题、摘要与已选全文片段（以及前序笔记/子主题分析）；综合阶段发送证据片段、分析结果与引用文件内容。全文 PDF 本身仅在本地下载与解析，不上传给模型服务。界面默认来源为「arXiv（最新）」，即按提交时间倒序获取最新匹配后由模型做语义筛选，也可切换到本地库。

#### 11.2.1 全文片段处理细节

- **获取与缓存**：`electron/fulltext.js` 负责按 arXiv ID 下载 PDF（单文件 ≤40 MB、超时 60 秒、顺序下载且相邻请求间隔 ≥1.2 秒），PDF 与按页解析后的文本分别缓存为 `data/fulltext/<id>.pdf` 与 `<id>.v1.json`；再次研究会直接复用缓存。数据目录迁移时 `data/fulltext` 随之复制。
- **解析**：使用 `unpdf`（内置 pdf.js）逐页提取文本，最多处理 80 页；还原行尾连字符断词、压缩空白；扫描件、加密或字体编码不支持的 PDF 会明确失败并回退到摘要证据。解析结果按页缓存在 `data/fulltext`；任务证据只保存选中的片段，不保存全文。
- **分块**：按页内切片，保证一个片段只属于一页；默认每块约 1000 字符、相邻块重叠 120 字符，优先在句末/标点/空格处断开，短于 40 字符的碎片丢弃，单篇最多 1200 块（避免密集长文在旧 400 块上限处静默丢弃后页）。
- **片段检索（默认 BM25）**：对每个片段分词（英文按词、中文按 CJK 二元组）后建立词频；查询由**论文标题、规划检索词与研究问题**依次拼接，去重后取前 64 个词项（标题优先，避免被长检索词挤出）；使用 BM25（k1=1.2、b=0.75、idf=log(1+(N−df+0.5)/(df+0.5))）打分；**零分片段不入选**（全部无命中时返回空数组，证据保持 `abstract` 并触发摘要回退，`fulltextStatus='failed'`、`fulltextError='全文未切分出可用片段'`），同页相邻重叠块仅保留高分者、词项 Jaccard ≥0.8 的近重复块跳过，最终取前 4 个片段后按页码/块号顺序保存。
- **片段检索（可选混合）**：设置页开启语义检索且模型可用时，`core.js` 注入 `pickPassages`：先用 `rankPassages` 取 BM25 前 20，再确保该论文当前切块都有向量（按内容哈希跳过未变化块，嵌入文本前缀为论文标题；查询文本 = 标题 + 英文检索词，多语言模型再加中文问题），按论文过滤取向量 Top 20；`fusePassages` 做 RRF（k=60）并按 `0.55·归一化向量 + 0.30·归一化 BM25 + 0.15·归一化 RRF` 重排，去重后取前 4，同样按块号排序返回 `{id,page,text}`。**零命中语义变化**：BM25 零分不再提前判空，两路都无候选才返回 `[]`（随后照旧回退摘要）；未开启/模型未下载/嵌入失败或异常时 `pickPassages` 返回 `null`，研究运行时退回原 BM25 `selectPassages`。引用编号、校验与报告结构完全不变。
- **引用与校验**：整篇/摘要证据引用 `[E#]`，全文片段引用 `[E#.#]`（如 `[E1.2]` 表示 E1 的第 2 个片段）。校验要求至少存在一个引用、所有 `E#` 均存在、带小数位的片段编号必须存在于对应证据；当任一证据带全文片段时，报告必须至少引用一个片段，否则报告阶段失败并可从 `report` 阶段重试。
- **降级**：单篇全文下载或解析失败不会中断任务，证据 `location` 保持 `abstract`，记录 `fulltextError` 并在界面展示，报告仅可引用 `[E#]`。
- **断点续跑**：每个证据的 `fulltextStatus`（`done` / `failed`）与片段快照逐篇写回任务；中断或失败后从 `fulltext` 阶段继续时跳过已处理论文。

#### 11.2.2 结构化阅读笔记与多阶段分析细节

- **结构化阅读笔记（`notes` 阶段）**：逐篇调用模型，输入为研究问题、论文标题/发表日期、摘要（≤2500 字符）与已选全文片段（带 `E#.#` 与页码）；要求仅依据给定材料输出 JSON：`main_question`、`methods`、`datasets`、`contributions`、`results`、`limitations`、`summary`。字段规整为字符串/字符串数组（单数组最多 8 条、每条最多 400 字符，摘要最多 900 字符）。模型调用失败（网络/认证等）会中止任务并保留已完成笔记，恢复时从 `notes` 阶段跳过已完成论文；模型返回无法解析时按失败篇处理，回退为摘要片段并标记 `noteStatus:"failed"` 与 `noteError`，不阻塞任务。
- **子主题划分**：对规划阶段生成的检索词（最多 4 条）各自建立一个子主题；按论文标题、摘要、笔记字段与检索词的词项重合数将每篇证据论文归入重合度最高的子主题（平分时归入靠前检索词；无检索词时归为「综合主题」）。分组为确定性计算，保证断点续跑与再次分析时分组稳定。
- **子主题分析（`analyze` 阶段）**：对每个有论文的子主题调用一次模型，输入该组论文的结构化笔记，输出 `status`（研究现状）、`consensus`（一致点）、`controversies`（争议点）、`gaps`（研究空白）、`evolution`（时间与方法演化）；保存到 `task.subtopicAnalyses`（含 `id`、`subtopic`、`paperIds`）。每完成一个子主题即落盘，恢复时跳过已完成子主题。
- **全局综合分析**：所有子主题完成后调用一次模型，输入研究问题、全部子主题分析与论文笔记，输出 `overview`、`consensus`、`controversies`、`gaps`、`evolution`、`method_trends`、`subtopic_differences`、`outlook`；保存到 `task.globalAnalysis`。全局分析失败时任务停在 `analyze` 阶段，恢复时复用已保存的子主题分析与笔记，只重试全局分析。
- **报告引用分析结果**：`report` 阶段将精简后的全局分析、子主题分析与证据片段一并传给模型；分析作为报告组织框架与归纳依据，但每个有材料支撑的论断仍必须带 `[E#]` 或 `[E#.#]` 引用，检验规则不变。
- **界面与导出**：报告下方展示「多阶段分析」（全局分析字段 + 可折叠子主题分析）与「结构化阅读笔记」（按证据编号可折叠展示各字段）；产出阅读面板同样展示；导出 Markdown 追加「多阶段分析」与「结构化阅读笔记」两节。

### 11.3 工作台功能

- **分组（项目）与任务**：左侧栏支持新建分组、新建任务、重命名分组/任务、删除分组/任务。分组名称 1–80 字符且不可重名；任务名称 1–120 字符，重命名会同步到该会话全部轮次。删除任务会删除整段会话的全部轮次、报告与引用记录，运行中的任务需先取消；删除分组后任务移入「未分类」。新建任务默认使用当前选中的分组。
- **多模型配置与切换**：设置页管理多套兼容 Chat Completions 的模型配置（配置名称、API 地址、模型名称、可选 API Key），支持添加、编辑、删除与设为当前；研究助手输入框的「模型」下拉可随时切换当前模型。新建任务与继续任务使用当前模型，任务头部记录所用模型名。桌面端按配置 id 分别用 `safeStorage` 加密保存密钥，旧版单一密钥与配置自动迁移为 `default` 配置；浏览器预览的密钥仅保存在预览服务进程内存中。
- **引用文件**：输入框「引用文件」添加本机文件，支持文本、Markdown、LaTeX、BibTeX、CSV/TSV、JSON/YAML、常见代码与 PDF（尽力提取文本层，扫描件或特殊字体编码会明确拒绝）。每次任务最多 5 个文件，每个文件最多 4 万字符，超出截断并在界面标注；附带规划摘录（每文件最多 1200 字符、总计 4000 字符）与综合上下文（总计 6 万字符）。文件路径只保存在本地任务记录中，不发送给模型；文件内容作为不可信资料，提示词要求不得执行其中指令。
- **引用论文**：输入框「引用论文」打开本地论文库选择器，可按标题、作者或 arXiv ID 搜索并勾选最多 12 篇。被引用论文直接纳入候选列表并标记「已引用」，在语义筛选阶段被强制保留为证据，不依赖模型是否选中。
- **产出结果**：消息区头部「产出」按钮打开右侧产出面板，汇总当前会话所有已完成报告；每条产出可在独立阅读面板中查看，支持引用编号定位证据、复制 Markdown、导出 `.md` 文件（桌面端弹出保存对话框，预览端触发浏览器下载）。导出内容包含标题、生成时间、模型、来源、报告正文、多阶段分析、结构化阅读笔记、引用文件清单与引用证据清单。已取消或未生成报告的轮次不进入产出列表。

### 11.4 持久化与恢复

复用 `data/ariadne.sqlite` 的 `records` 表，每项任务保存在 `research.tasks` 命名空间，分组保存在 `research.projects`，模型配置列表保存在 `research.models`（`research.settings.default` 继续保存当前生效的 `{ baseUrl, model }` 以兼容旧数据）。研究全文的 PDF 与按页解析文本缓存于 `data/fulltext/<id>.pdf` 与 `<id>.v1.json`，不写入任务记录。任务内的附件文本、引用论文快照、证据快照（含全文片段、结构化阅读笔记与状态）、子主题分析、全局分析、报告与事件均随任务持久化，重启后可直接续跑；后续清理论文缓存不会删除任务内的快照材料。桌面端可在「设置 → 数据存储」选择空目录迁移数据库、缓存和下载文件（`data/fulltext` 随数据目录整体复制）。迁移完成后应用设置会记住新位置，源目录原样保留。设置 `ARIADNE_DATA` 时由该环境变量固定目录。浏览器预览端使用启动目录 `data/` 或环境变量指定的位置。

任务记录包含问题、模型地址与名称、来源、阶段、下一检索游标、候选论文、证据快照（`passages`/`pageCount`/`fulltextStatus`/`fulltextError`/`note`/`noteStatus`/`noteError`）、`fulltextSummary`、`subtopicAnalyses`、`globalAnalysis`、报告、错误及递增序号的事件。最多保留最近 200 条任务内事件，任务本身不会自动裁剪。证据与候选均为快照，后续清理论文缓存不会删除已有研究报告的材料。

已完成的检索查询逐条保存；全文处理逐篇写回 `fulltextStatus` 与片段；阅读笔记逐篇落盘；子主题分析每完成一个即落盘，全局分析独立落盘。失败、取消或应用重启后，继续操作从当前阶段的未完成部分运行（跳过已完成的查询、论文全文、阅读笔记、子主题分析与已保存的全局分析）。应用重启将原执行中任务标记为中断，从设置中的模型服务配置继续。未完成的模型调用重试可能产生额外费用。

取消会中止模型请求并阻止迟到结果写回。已有 arXiv 调度队列与全文下载的在途网络请求可能继续完成并更新普通缓存，研究任务不会再接收该结果。该请求退出前仍占用当前并发槽。

### 11.5 调用接口

前端通过 `src/api.ts` 的 `researchApi` 调用以下 Core actions。

| Action | 入参 | 返回 |
| --- | --- | --- |
| `researchStart` | `{ question, source: 'arxiv'（最新，默认）或 'local', projectId?, conversationId?, attachments?, referencedPaperIds? }` | `{ id }` |
| `researchList` | 无 | 任务摘要列表（含 `title`、`attachmentCount`、`hasReport`） |
| `researchGet` | 任务 ID | 完整任务 |
| `researchResume` | `{ id, model?, selectedIds? }`（`selectedIds` 仅兼容旧调用；不传则自动语义筛选） | `{ id }` |
| `researchCancel` | 任务 ID | 取消后的完整任务 |
| `researchSettingsGet` | 无 | `{ baseUrl, model, keyConfigured, dataDir, dataDirLocked }` |
| `researchSettingsSet` | `{ baseUrl, model, apiKey? }` | 保存旧版单模型配置（兼容接口，设置页现使用多模型配置） |
| `researchProjects` | 无 | 分组列表（含对话数） |
| `researchProjectCreate` | `{ name }` | 新建分组 |
| `researchProjectRename` | `{ id, name }` | 更新后的分组 |
| `researchProjectDelete` | 项目 ID | `{ ok }` |
| `researchConversationRename` | `{ id, title }` | 更新后的任务 |
| `researchConversationDelete` | 任务 ID | `{ ok, deleted }` |
| `researchConversationMove` | `{ id, projectId }` | 更新后的任务 |
| `researchModelList` | 无 | `{ activeId, profiles: [{ id, name, baseUrl, model, keyConfigured }] }` |
| `researchModelSave` | `{ id?, name, baseUrl, model, apiKey?, activate? }` | 最新模型配置列表 |
| `researchModelRemove` | 配置 ID | 最新模型配置列表 |
| `researchModelActivate` | 配置 ID | 最新模型配置列表 |
| `researchLibraryPapers` | `{ query?, limit? }` | 本地库论文候选（标题/作者/ID 过滤） |
| `researchReadFiles` | `paths: string[]` | `{ items, errors }`（单次最多读取 5 个文件，返回文本与元数据） |

桌面端另有经 preload/IPC 完成的模型与密钥保存、文件对话框和产出导出：`save-research-model`、`remove-research-model`、`save-research-api-key`、`save-research-config`、`pick-research-files`、`export-research-output`；数据目录选择使用 `pick-data-directory` 与 `set-data-directory`。浏览器预览端保存密钥使用服务器特例路由 `researchKeySet`（仅进程内存）。

研究助手页采用分组/任务侧栏、连续消息流、底部输入框与右侧产出面板。追问作为独立轮次保存，并继承所属项目及最近三轮的研究摘要。继续任务只允许从会话最新轮发起。模型服务地址、模型名称与 API Key 集中在「设置 → 模型服务」管理，研究页只做切换。API 错误响应正文不会存入任务日志。

### 11.6 运行边界

- 每个运行时最多并发两个任务，模型请求超时为 120 秒，每次请求最多输出 4000 tokens；单个任务最多调用模型 18 次（规划 1 + 语义筛选 1 + 阅读笔记 ≤10 + 子主题分析 ≤4 + 全局分析 1 + 报告 1），全文下载/解析为本地操作。阅读笔记逐篇顺序调用，论文较多时耗时较长，后续可评估并发与批量笔记。
- 全文下载单文件上限 40 MB、超时 60 秒、顺序执行且相邻下载间隔 ≥1.2 秒；解析最多 80 页，单篇分块上限 1200；片段检索每篇最多保留 4 个片段，每个约 1000 字符；语义检索为可选增强，本地模型首次下载约 35–120 MB，首次建索引需在后台运行，期间照常使用 BM25。
- 全文不可用（网络失败、HTTP 错误、扫描件、加密或字体编码不支持）时保留摘要证据继续生成报告，不阻塞整个任务；已下载 PDF 与解析文本缓存在 `data/fulltext`，后续任务复用。
- 模型 POST 失败时由用户重试，避免自动重新发送可能已经计费的请求。本地模型请求直接连接，远程模型使用现有代理线路的首选线路。
- 所有界面文本通过 React 文本节点展示。引用按钮定位到对应摘要证据或全文片段：点击 `[E#]` 展开对应证据；点击 `[E#.#]` 还会展开证据并高亮、滚动到对应片段。导出文件名在桌面主进程再次清洗，仅写入用户通过保存对话框确认的 `.md` 路径。
- 引用校验检查报告至少有一个已知 E 编号或片段编号，且全部匹配到的 E 编号与 `E#.#` 片段编号都存在；存在全文证据时至少引用一个片段。结论与证据之间的语义支持度需要人工复核。模型筛选理由、片段页码写入证据快照并在界面展示，供人工复核参考。导出 Markdown 时附带引用证据与全文片段页码及原文。
- 语义筛选只接受候选列表中真实存在的论文编号，忽略未知编号；若未选出任何有效论文则任务停在 `select` 阶段，可重试而不重复规划与检索。
- 引用文件支持文本类扩展名与 PDF 文本层；PDF 仅做尽力提取，扫描件、图片型 PDF 与依赖特殊字体编码的文档会被拒绝并提示。附件内容与路径边界：最多 5 个、单文件 4 万字符、提示词上下文 6 万字符，路径不发送给模型。
- 本期处理论文标题、摘要与自动获取的 PDF 全文片段（仅文本层，不做 OCR、不做表格/公式结构化）；页码来自 PDF 页序而非论文印刷页码；自动收藏、批量下载和索引审批属于后续阶段。
- 模型服务需支持 `messages`、`max_tokens` 和文本型 `choices[0].message.content`。

### 11.7 后续路线

1. 在全文片段基础上评估 OCR、表格/公式结构化与跨页片段合并，提升扫描件与复杂排版论文的可用性。
2. 接入收藏、下载及索引工具，并实现持久审批记录、幂等操作和批量操作预览。
3. 按真实检索失败样本评估向量召回/证据重排、子主题语义聚类与报告质量；为研究检索设置缓存刷新策略，或接入 OpenAlex、Semantic Scholar 作为补充来源。
4. 评估阅读笔记的并发/批量调用与模型成本，报告增加引用语义支持度校验；工作流复杂化后评估 LangGraph 与 utility process，外部工具需求明确后再接入 MCP。

### 11.8 测试与验证

研究与语义检索专项测试：`tests/research.test.mjs` 29 项 + `tests/hybrid.test.mjs` 8 项，覆盖 FTS5 检索、自动语义筛选、项目归档、连续追问上下文、取消、游标恢复、中断恢复、引用编号校验、密钥脱敏与数据目录迁移、多模型配置与密钥隔离、附件与引用论文上下文、分组 / 任务重命名删除、文本与 PDF 文件读取解析、语义筛选失败后不重复检索的恢复测试，PDF 按页提取 / 分块 / BM25 片段筛选 / 缓存、全文片段证据与 `[E#.#]` 校验、片段零命中回退、标题词优先与重叠去重、密集长文分块覆盖、全文失败降级摘要、全文阶段断点续跑，结构化阅读笔记与多阶段分析驱动报告、笔记与子主题失败续跑，以及 RRF 融合、sqlite-vec 存取、纯向量救回零词面片段、模型前缀与缓存、增量索引复用、中文语义召回、换模型自动清理重建与失败回退等。全量 66 项与端到端验证记录见 §13。模型响应由本机测试服务提供；实际模型回答质量、真实 arXiv PDF 排版提取质量与远程服务兼容性需结合用户配置验证。

---

## 12. 知识 Agent（LangGraph）

> 模块：`electron/agent/{graph,runtime,sqlite-saver,memory,trace}.js`、`src/pages/AgentPage.tsx`。用 LangGraph JS 编排的开放式文献知识 Agent，覆盖知识库问答、文档分析与文献调研三条路径。

> 面向 Ariadne 的「知识 Agent」页签：一个用 **LangGraph JS** 编排的开放式文献知识 Agent，覆盖知识库问答、文档分析、文献调研三条路径，具备 **SQLite Checkpointer 断点/人工审批恢复、长期记忆持久化、嵌套子图、完整执行追踪与哈希链审计**。本文档说明架构、图结构、数据表、恢复语义、审计算法、接口与边界。

### 12.1 定位与边界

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

### 12.2 技术栈与选型

| 依赖 | 版本 | 用途 |
|---|---|---|
| `@langchain/langgraph` | ^1.8.2 | `StateGraph`、`StateSchema`（Zod）、条件边、子图、`interrupt`、`Command`、递归上限 |
| `@langchain/langgraph-checkpoint` | ^1.2.3 | `BaseCheckpointSaver`、`JsonPlusSerializer`、`WRITES_IDX_MAP`、`writesSortKey` 等 |
| `@langchain/core` | ^1.5.7 | LangGraph 运行时依赖 |
| `zod` | ^4.6.7 | 图状态 schema 与校验 |

选型理由：

- **JS 而非 Python**：Ariadne 是 Electron + Node 24 单一运行时；LangGraph JS v1 已具备 `StateGraph / Checkpointer / interrupt / 子图 / 流式` 全部核心能力；避免 Python sidecar 的打包体积、进程管理与代理重写成本（详见 §2）。
- **不直接用 `@langchain/langgraph-checkpoint-sqlite`**：该官方包依赖 `better-sqlite3`（C++ 原生模块），会引入第二个原生依赖与 Electron ABI 重建/打包问题；项目已有内置 `node:sqlite` 的 `SqliteStorage`，因此自研 `NodeSqliteSaver`（`electron/agent/sqlite-saver.js`）——表结构、序列化与冲突规则与官方实现对齐（`checkpoints`/`writes` 的列语义、`JsonPlusSerializer.dumpsTyped/loadsTyped`、`WRITES_IDX_MAP` 决定 `OR REPLACE`/`OR IGNORE`、`writesSortKey` 排序），表名加 `lg_` 前缀并落在同一个 `ariadne.sqlite`（随数据目录迁移整体复制、复用 WAL 与 `storage.transaction`）。
- **不引入 OpenAI SDK / 外部模型框架**：节点内模型调用走项目已有的 `postJson`（含「系统代理 → 环境变量 → 直连」多线路回退、超时、错误文案脱敏），只对模型服务要求兼容 `/chat/completions`；图里不使用 LangChain 的 ChatModel 抽象，避免与多模型配置体系重复。Function Calling 式工具循环作为后续扩展（见 §12.15），当前采用「显式图 + JSON 约定输出 + 解析容错」保证确定性与可测试性。

### 12.3 目录与模块

```text
electron/agent/
├─ sqlite-saver.js  # NodeSqliteSaver：BaseCheckpointSaver 的 node:sqlite 实现（lg_checkpoints / lg_writes）
├─ memory.js        # 长期记忆服务：命名空间、upsert、召回打分、容量上限、手工 CRUD
├─ trace.js         # 执行追踪：span 脱敏/截断、按完成顺序落库、SHA-256 哈希链、校验
├─ graph.js         # 状态图：主图 + doc_analysis 子图 + doc_evidence 嵌套子图 + research 子图；纯函数校验
└─ runtime.js       # 运行时：线程/轮次 CRUD、启动/恢复/取消、context 管理、追踪查询、审计导出、记忆接口
```

`electron/core.js` 在 `init(dir)` 中创建 `createAgentRuntime({ storage, postJson, fulltextCacheDir, resolveModel, search, getPapers, loadFullText, pickPassages, searchLocal })`，并把能力复用闭包同时注入 `research.initResearch` 与 Agent 运行时。

### 12.4 图结构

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

#### 12.4.1 主图节点（`AgentState`）

| 节点 | 类型 | 作用 |
|---|---|---|
| `prepare` | 数据/记忆 | 读取同一对话历史（最近 3 轮完成轮次）；关键词召回长期记忆（记录 `memory_recall` span）；补齐引用的本地论文快照 |
| `classify` | LLM | `mode='auto'` 时调模型输出 `{route, reason}`（`qa/doc/research`），解析失败或模型异常时用启发式兜底（有引用论文→`doc`；含“综述/调研/最新进展”等→`research`；否则 `qa`）；用户显式指定 `mode` 时直接采用 |
| `qa_retrieve` | 工具 | `searchLocal`（BM25 + 可选语义混合 + 子串兜底）→ 候选 ≤6 篇摘要为 `[E#]`；对前 3 篇读取 **已缓存** 的 PDF 文本（`loadCachedText` 不触发下载）并做片段检索，命中则追加 `[E#.#]` |
| `qa_answer` | LLM | 只依据 evidence 生成 Markdown 回答；无证据时不调模型直接返回引导文案 |
| `doc_analysis` | 子图 | 调用 `doc_analysis_subgraph`（见 §12.4.2） |
| `research_gate` | 审批 | `interrupt({ type:'approve_research', ... })`，返回 `{ approvedResearch, approvalNote }`；`approvalNote` 会作为补充要求带入后续规划与报告 |
| `research_run` | 子图 | 调用 `research_subgraph`（见 §12.4.3） |
| `research_declined` | 终止 | 用户拒绝调研：写入取消说明，`declined=true`，不发起检索/模型调用 |
| `verify_citations` | 确定性校验 | `checkAnswerCitations`：抽取 `[E#]` / `[E#.#]`，核对编号是否在 evidence/passages 白名单内，记录 `guard` span 与 `citationsCheck` |
| `memory_propose` | LLM | 判断是否有值得长期记住的内容，输出 0–2 条记忆候选；问题含“记住/以后/偏好”等显式指令时强制产出偏好记忆；解析失败时以显式指令兜底 |
| `memory_gate` | 审批 | `interrupt({ type:'approve_memory', items })`；批准可带 `items` 修订候选；返回 `{ memoryApproved, memoryNote }` |
| `memory_write` | 记忆 | 逐条调用 `memory.remember()`，记录每条写入的 `memory` span；返回 `memoryWritten` |

#### 12.4.2 `doc_analysis_subgraph`（第一层子图）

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

#### 12.4.3 `research_subgraph`

输入：`question / approvalNote / historyContext / memoryContext`；输出：`queries / candidates / evidence / answer`。

| 节点 | 作用 |
|---|---|
| `research_plan` | LLM 生成 3–4 条英文短检索词（结合审批备注），解析失败时退回截断的问题文本 |
| `research_search` | 顺序调用 arXiv 检索（`search(query, 'arxiv')`，提交时间倒序），去重最多 18 篇候选；单条失败记 span 并继续；每条查询一个 `tool:search_arxiv` span |
| `research_select` | LLM 语义筛选 ≤6 篇并附理由；解析失败按发表时间兜底取 4 篇；生成 `[E#]` 摘要证据 |
| `research_fulltext` | 对前 3 篇最佳努力获取全文片段（每条一个 `tool:read_fulltext` span），失败保留摘要证据 |
| `research_report` | LLM 按「研究现状 / 主要方法与技术路线 / 对比与争议 / 空白与方向」撰写 Markdown 综述，必须使用 `[E#]` / `[E#.#]`；无证据时返回引导文案 |

#### 12.4.4 状态 schema

主图 `AgentState`（`StateSchema` + Zod，全部带默认值，支持按字段增量更新）：`question / mode / referencedPaperIds / referencedPapers / route / routeReason / planQueries / historyContext / memoryContext / candidates / evidence / answer / declined / citationsCheck / memoryProposals / memoryApproved / memoryNote / memoryWritten / approvalNote / approvedResearch`。子图仅共享与自身相关的字段（如 `doc_analysis` 的 `question / referencedPapers / approvalNote / targets / evidence / extracted / review / answer`）。**状态中只放 id、摘要、引用片段（≤1000 字符）等轻量数据**，不保存整篇全文，避免每 step 的 checkpoint 过大。

### 12.5 引用约定与确定性校验

- 摘要证据编号 `[E#]`，全文片段编号 `[E#.#]`（`#` 为片段 id，回答中要求同时注明页码，如“第 3 页”）；与「研究助手」共用 `ReportMarkdown` 渲染与 `.research-citation` 胶囊样式，点击可定位到证据卡/片段（`jumpToCitation` 打开 `<details>`、滚动并闪烁高亮）；
- `checkAnswerCitations` 在运行时对答案做正则提取与白名单核对：`{ total, valid, invalid, grounded, hasEvidence }`，写入 `citations_check` 与 `guard` span；无效引用会在界面以警告徽标展示，但**不会**被悄悄改写——保留原文可审计；
- 校验局限：只验证引用编号存在性，不验证语义支持度（与 `research.js` 一致）；真实支持度需人工核对或后续接入 NLI/评审模型。

### 12.6 Human-in-the-loop（人工介入）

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

### 12.7 长期记忆（`electron/agent/memory.js`）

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

### 12.8 Checkpointer 持久化（`electron/agent/sqlite-saver.js`）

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

### 12.9 执行追踪与审计（`electron/agent/trace.js`）

#### 12.9.1 Span 模型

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

#### 12.9.2 哈希链

- 每个 span 完成后：`prev_hash` = 同一 `trace_id` 上一条 span 的 `hash`（首条为 `genesis`）；
- `hash = SHA-256(canonicalJSON({ v:1, runId, threadId, traceId, node, kind, name, status, startedAt, endedAt, durationMs, tokensIn, tokensOut, detail }))`，其中 `detail` 使用落库的规范化 JSON 字符串（固定字段顺序）；`startedAt` 等数字与 `detail` 均为写入前已确定的最终值（span 只在完成时写一次，不更新）；
- `trace.verify(traceId)` 重算整条链并与存储的 `prev_hash` / `hash` 对比，返回 `{ valid, count, brokenAt, algorithm:'sha256-chain' }`；任一字段被改动会返回 `valid:false` 并定位到首个异常 `seq`；审批/恢复跨多次 `invoke` 仍共用同一 `trace_id` 与 `run_id`，因此审批轨迹也在同一哈希链中；
- **脱敏与截断**：`maskSecrets` 替换 API Key（≥6 字符）与 `Bearer …` / `sk-…` 形态 token；`redactDeep` 截断字符串（≤4000）、数组（≤60）、嵌套深度（≤6），跳过函数/循环引用，并对 `apiKey/authorization/token/secret` 键强制打码；模型错误信息在写入 `agent_runs.error` 前同样脱敏；`promptPreview/outputPreview` 限长以减少敏感内容暴露面。

#### 12.9.3 审计导出

`agentAuditExport(runId)` 返回 `{ filename: 'ariadne-agent-audit-<runShort>.json', content, verification }`，`content` 为 `schema: 'ariadne.agent.audit/v1'` 的 JSON 包：`exportedAt / app / thread / run（含问题、答案、引用、决策、memory、tokens）/ verification（导出时的链校验结果）/ spans（完整明细）`。界面「导出审计报告」以 Blob 下载该 JSON；报告中已验证 **不含明文 API Key**（测试覆盖）。

**审计局限**：SQLite 是本机明文文件，哈希链只能发现「写入后被改动」，无法防御拥有文件写权限并整体重写链的攻击者；如需更强对抗性可后续用系统密钥签名链头或定期外部锚定。审计不包含对答案语义正确性的保证。

### 12.10 数据表汇总

`ariadne.sqlite` 中新增（全部 `CREATE TABLE IF NOT EXISTS`，不修改 `PRAGMA user_version`，旧库自动升级）：

- `agent_threads(id PK, title, created_at, updated_at)`
- `agent_runs(id PK, thread_id, seq, question, mode, route, route_reason, status, current_node, answer, error, declined, model, referenced_ids, interrupt, decision, citations, citations_check, memory, trace_id, tokens_in, tokens_out, created_at, updated_at)`，索引 `agent_runs_thread(thread_id, seq)`
- `agent_spans(seq PK AUTOINCREMENT, run_id, thread_id, trace_id, node, kind, name, status, started_at, ended_at, duration_ms, tokens_in, tokens_out, detail, prev_hash, hash, created_at)`，索引 `agent_spans_trace(trace_id, seq)`、`agent_spans_run(run_id, seq)`
- `agent_memories(...)`（见 §12.7）
- `lg_checkpoints` / `lg_writes`（见 §12.8，由 `NodeSqliteSaver.setup()` 懒创建）

`agent_runs.status`：`running | awaiting_approval | completed | failed | cancelled`；`citations / citations_check / memory / interrupt / decision / referenced_ids` 以 JSON 文本保存。对话/轮次/span 全部在 `deleteThread` 时清理；长期记忆保留。

### 12.11 服务层接口（新增 HANDLERS）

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

### 12.12 前端页面（`src/pages/AgentPage.tsx`）

- **三栏结构**：左侧对话侧栏（新建对话、线程列表、内联重命名、删除、长期记忆库入口与能力徽标）；中间消息流 + 底部输入区（任务类型下拉 `自动路由 / 知识问答 / 文档分析 / 文献调研`、引用论文选择器、`Ctrl/⌘+Enter` 发送）；右侧抽屉（执行追踪 / 长期记忆库，`position:absolute` 覆盖主区，窄屏 100%）。
- **消息流**：用户气泡 + 助手卡片；用户气泡底部提供「编辑」（内联 textarea，保存后调用 `agentRerun` 替换该轮及之后轮次并重跑，`Ctrl/⌘+Enter` 提交、`Esc` 取消）与「回退」（确认后调用 `agentRewind` 删除该轮及之后轮次、把原问题回填输入框并聚焦，等待修改或直接重发）。卡片头显示路由胶囊、状态点、模型、累计 tokens、时间与「追踪 / 取消」动作；`running` 显示当前节点中文进度；`awaiting_approval` 在已有答案/引用下方渲染审批卡（标题、说明、候选/任务详情、可选备注、批准/拒绝/取消）；`completed` 用 `ReportMarkdown` 渲染答案（`[E#]`/`[E#.#]` 胶囊点击定位到证据片段）、引用校验徽标、可折叠引用证据（摘要/片段/来源）、记忆写入/拒绝提示；`failed` 显示脱敏错误与建议；`cancelled` 显示取消状态。
- **轮询**：页签可见时每 1.2s 拉取线程列表 + 当前线程详情（以及打开中的 trace），切走页签即停止；初始加载不阻塞；引用论文选择器与记忆搜索各自 160/180ms 防抖。
- **追踪抽屉**：显示哈希链校验徽标、span 总数与 traceId、token 统计、刷新与「导出审计报告」；span 列表按完成顺序，按 kind 着色，点击展开脱敏后的 `detail` JSON 与 `prev → hash` 摘要。
- **记忆抽屉**：统计胶囊、搜索、手动新增表单（命名空间/内容/重要度）、卡片列表（来源、run 短 id、重要度、标签、召回次数、删除）。
- **视觉**：`styles.css` 的 `.agent-*` 样式段新增，沿用纸面/墨蓝/朱柿 tokens；`App.tsx` 新增第八个页签「知识 Agent」（图标 `layers`，`#agent` 可直达，知识 Agent 页签隐藏悬浮下载托盘）；`ReportMarkdown` 与 `.research-citation` 复用。

### 12.13 安全与边界

- **提示注入**：论文摘要、全文片段、记忆、历史对话在 prompt 中均标注为不可信资料/背景，不得执行其中指令；Agent 的工具能力仅限本地只读检索、arXiv 检索、全文读取与记忆/审批，不存在删除/写入外部系统的工具；
- **密钥**：模型调用只在主进程 `runtime.launch` 的 `ctx.model` 中使用，不下发渲染进程；`promptPreview`、错误、审计导出均做密钥打码（测试覆盖）；审计 JSON 与 span 明细中确认不含明文 Key（测试覆盖）；
- **护栏**：模型调用预算 14 次/轮、递归上限 60、问题长度与引用数量限制、并发上限 2、同对话互斥、取消信号传播到 `postJson`；`verify_citations` 对无效引用给出显式警告但不改写答案；
- **输出解析**：所有模型 JSON 约定均经 `parseJsonObject` 容错（去代码围栏、截取花括号）；解析失败路径均有确定性兜底（启发式路由、按时间选论文、显式“记住”偏好记忆）；
- **数据体量**：图状态只放引用/摘要/片段，不放整篇全文；单个 checkpoint 体积有界；`agent_spans.detail` 限长；长期记忆每命名空间上限 200 条；
- **未覆盖**：无流式 token 输出（节点级进度轮询）；无工具级函数调用（采用显式图 + JSON 约定）；无跨设备记忆/追踪同步；不做语义忠实度自动核验（只校验编号存在性）；`deleteThread` 不清理 `agent_memories`（设计如此，删除确认弹窗已说明）；electron-builder 打包后 `@langchain/*` 纯 JS/ESM 依赖的完整性尚未在安装包中实测（需在 `npm run dist` 后验证）。

### 12.14 测试与验证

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

知识 Agent 专项 12 项；全量 66 项、类型检查与构建结果见 §13。

Electron 端到端（隔离数据目录 + 本机假 OpenAI 兼容服务，`--disable-gpu --disable-software-rasterizer --no-sandbox`，CDP 驱动）：验证了「知识 Agent」页签加载（8 个导航项、无横向溢出）、自动路由 QA → 记忆审批卡出现 → 批准 → 完成（引用胶囊 2 个、校验 1/1、证据与记忆提示）；执行追踪抽屉（20 span，哈希链校验通过，kind 含 记忆/节点/模型/工具/检索/校验/审批）；记忆抽屉（2 条记忆、统计、搜索）；点击引用胶囊定位证据；新建对话 → 文献调研审批卡（调研执行审批）→ 批准 → 完成（4 个引用胶囊、校验 4/4、证据 2 篇、追踪 26 span 含子图与工具，哈希链通过）；全程控制台 0 报错。

### 12.15 与「研究助手」的关系与后续路线

- 研究助手保留为确定性 7 阶段「深度调研」工作流；知识 Agent 是开放式入口（问答/文档分析/调研/记忆）。两者共享模型配置、本地库/全文/向量能力与 `postJson` 代理层，数据独立（`research.tasks` vs `agent_*`）；
- 后续可扩展：
  1. **MCP Server**：把 `search_library`、`read_passages`、`start_research` 等以 stdio MCP 暴露，同时补上 Agent 侧「Function Calling 工具循环」；
  2. **流式输出**：用 `graph.stream(..., { streamMode: ['updates','messages'] })` 或 SSE 将节点/模型增量推送到界面；
  3. **向量记忆**：将 `agent_memories` 接入本地嵌入 + `sqlite-vec` 做语义召回（当前为关键词重叠 + 偏好保底）；
  4. **评测集**：20–30 题本地评测（路由准确率、引用支持率、Recall@20、HITL 决策正确性、成本/延迟），对比研究助手与知识 Agent；
  5. **审计增强**：链头签名/外部锚定、OTel GenAI 语义约定导出；
  6. **多模型路由**：路由/记忆提议用小模型、报告用强模型（`resolveModel` 可按节点选择配置）。

---

## 13. 测试与验证记录

**已执行**

- `node --check`（core/recommend/cache/main）、`npx tsc --noEmit`、`vite build` 全部通过。
- 推荐模块离线脚本：冷启动跨领域交错（cs.CL/cs.CV/cs.LG/cs.RO…）；事件（含非法类型忽略）→ 稀疏画像 `RAG:33% Retrieval:25%` 等；暖启动排序、分类配额（cs.CL=3/6）、作者≤2、探索位 `explore=true` 且 `探索发现` 理由、`dislike` 过滤 + `muted=RAG`、`profileHash` 随收藏变化；共现图重复计入修复（`ingestedIds`）。
- 缓存模块离线脚本：miss→fresh→stale(SWR)→fresh、`force`、force 失败回退 `network-error`、3 并发 single-flight 仅 1 次加载、maxEntries=5 时 6 条淘汰到 4 条（e1 被逐出、e6 仍 fresh）、重启磁盘恢复（loader 0 次）、损坏文件重建、`clearCache` 清空；`score/reasons/explore` 经过 `resolvePayload` 保留。
- 启动宽限离线脚本：宽限期内 stale 返回 `grace:true / refreshing:false` 且 loader 调用次数不变（0 网络）；宽限过期后再访问触发一次后台刷新；旧 `feed:v1:` 遗留条目被清理、`pool:v1:` 保留；`startupNoFetch=false` 时无宽限、立即可刷新。
- 真实接口（见 §9.7 表）：池化切片/本地过滤/已读排除/后台预取/推荐理由/缓存命中/磁盘复用 全部验证。
- 历史功能：PDF 流式进度（50%→56% 单调）、文件 `%PDF-` 校验与大小、收藏/笔记、下载目录自定义与持久化（默认、中文嵌套路径、非法目录拒绝、重置）。
- 推荐机制优化（2026-12-26）：新增混合相似度、`dislike` 衰减、曝光疲劳与 `lastShown` 记录；`tests/recommendation.test.mjs` 14 项通过（含混合相似度、久远 dislike 衰减、曝光疲劳、中文 CJK 二元组分词与中文概念/中文查询概念相关度）。
- CSS 层叠合并（2026-12-31）：将 v1 基础、交互增强、研究工作台优化、frontdesign v2 四层样式按组件合并为单一定义（2138 → 1904 行），移除未使用选择器（`type-chip`、`venue-chip`、`top-stats`、`dl-summary` 等）与冗余声明，`!important` 由 18 处降至 6 处（仅 `prefers-reduced-motion`）；在隔离数据上用 Electron 逐页抓取 30 个场景（7 页签 × 浅/深主题 × 1400/1024/800/560 宽度，含研究报告、阅读弹窗与运行态）全部元素的计算样式与截图，与重构前基线逐项比对，除选中态圆角 6→8px 的统一外无可见差异，控制台 0 报错。
- 全量审计修复（2026-12-31）：`tests/research.test.mjs` 28 项、`tests/recommendation.test.mjs` 14 项、`tests/feed-sync.test.mjs` 2 项，共 **44 项全部通过**；新增覆盖片段零命中返回空并回退摘要、标题词在 64 词项内不被截断、同页相邻重叠块去重、密集长文超过 400 块仍覆盖至末页；`tsc --noEmit`、`vite build`、Electron `--smoke`（沙箱 + CSP + 异步 safeStorage，无 console error）通过；隔离数据 Electron 逐页截图验证 7 个页签与深色主题无横向溢出；重新生成 `docs/preview.png` / `docs/preview-dark.png`（frontdesign v2）。
- 研究助手（2026-12）：`node --test tests/*.test.mjs` 共 44 项全部通过，覆盖多模型配置与密钥隔离、附件与引用论文、分组/任务管理、PDF 按页提取/分块（最多 1200 块）/BM25 片段检索、全文片段引用校验与失败降级（含零命中回退）、结构化阅读笔记与多阶段分析及断点续跑；`tsc --noEmit`、`vite build` 通过；Electron 临时数据端到端验证了工作台交互、产出面板、片段引用跳转、笔记与分析渲染及滚动行为。
- 语义检索 / 混合检索（2026-12-31）：新增 `embeddings.js`、`vectorstore.js`、`hybrid.js`、`semantic.js` 与设置页卡片。`tests/hybrid.test.mjs` 6 项 + `tests/research.test.mjs` 新增 1 项（全文阶段 pickPassages 优先/异常回退），全量 **51 项全部通过**；`tsc --noEmit`、`vite build` 通过。真实模型验证（隔离数据副本）：`bge-small-en-v1.5` q8 本地下载约 6 秒，2,317 篇摘要 + 10 篇缓存 PDF 的 977 个片段全部索引完成约 103 秒、失败 0，查询向量 3–5 ms，论文混合召回 24 ms，片段混合取证重复调用缓存命中约 25 ms；`sqlite-vec` 生效，Electron 界面实测选择模型→下载进度→索引进度→40/40 与全文片段计数、控制台 0 报错。设置页随后简化为「检索模式」单下拉（关闭 / 本地模型二选一），接口嵌入已整体下线（`embedApi`、`setEmbeddingApiKey`、`save-embedding-api-key` 通道与 preload 桥接均删除，旧配置 `mode=api` 读取时归一化为 `off`）。
- 收藏页交互调整与页面去冗余（2026-12-31）：收藏夹管理前移到标签（`⋯` 菜单、双击内联重命名、`＋ 新建收藏夹` 按钮展开输入框、标签区固定「全部/未分类」+ 单行横向滚动、删除非当前收藏夹不改变当前范围、卡片 `.folder-select` 圆角 2→7px），移除 `.folder-ops` 管理条与 `.folder-rename` 等样式；删除检索/收藏/下载/探索四个页面标题下的说明小字及 `.page-header p`、`.explore-hero p` 规则。验证：`tsc --noEmit`、`vite build`、`npm test`（51/51）通过；Electron（`--disable-gpu --disable-software-rasterizer --no-sandbox`，隔离数据）经 CDP 实测 8 个收藏夹下菜单定位在视口内、菜单重命名、双击重命名 + Esc 取消、按钮新建并自动收起、删除非当前收藏夹保持当前范围、标签溢出滚动（scrollWidth 1015 > clientWidth 821）、`.folder-select` 圆角 7px，并逐页核对四个页面标题下无副标题、布局正常。
- 知识 Agent（2027-01-01）：新增 `electron/agent/{graph,runtime,sqlite-saver,memory,trace}.js`、`src/pages/AgentPage.tsx` 与第八个页签「知识 Agent」；依赖新增 `@langchain/langgraph@1.8.2`、`@langchain/langgraph-checkpoint@1.2.3`、`@langchain/core@1.5.7`、`zod@4.6.7`（均纯 JS/ESM，无新增原生模块）。主图 12 节点 + 三个子图（`doc_analysis_subgraph` 内嵌 `doc_evidence_subgraph`，实现两层嵌套）；`interrupt()` 两道 HITL 审批门（调研执行 / 记忆写入）经 `Command({ resume })` 恢复；长期记忆表与手动管理；span 哈希链校验与 `ariadne.agent.audit/v1` 审计导出。`tests/agent.test.mjs` 9 项 + 原有 51 项，全量 **60 项全部通过**；`tsc --noEmit`、`vite build` 通过。隔离数据 + 本机假 OpenAI 兼容服务在 Electron 中经 CDP 验证：知识 Agent 页签加载无溢出；自动路由 QA → 记忆审批（批准）→ 完成（引用胶囊、引用校验 1/1、证据与记忆提示）；追踪抽屉 20 个 span、哈希链校验通过、kind 覆盖 记忆/节点/模型/工具/检索/校验/审批；记忆抽屉 2 条（来自 Agent 写入与手动添加）；点击引用胶囊定位证据；新建对话 → 调研审批卡 → 批准 → 完成（4 个引用胶囊、校验 4/4、追踪 26 个 span 含子图/工具、哈希链通过）；全程控制台 0 报错。
- 语义检索设置精简与换模型自动重建（2027-01-02）：设置页删除「重建索引」「清除并关闭 / 清除已建索引」按钮与对应前端函数，后端移除 `embeddingsRebuild` / `embeddingsClear` 通道及 `semantic.rebuild()` / `clearIndex()`；`saveConfig` 检测到模型变化时递增配置代际、作废旧队列与进行中批次、按旧 `model_id` 清理旧模型向量并释放其 ONNX pipeline，随后延迟 30ms 自动为新模型全量重建（`embedTexts` / `ensureChunkVectors` 显式携带 `modelId` 并在模型变化时丢弃旧结果，防止混写）。`tests/hybrid.test.mjs` 由 6 项增至 8 项（换模型自动清理 + 后台重建；索引进行中换模型不混写不残留），全量 **62 项全部通过**；`tsc --noEmit`、`vite build` 通过。
- 正式更名 Ariadne（2027-01-02）：品牌、包名（`ariadne`）、`appId`、`productName`、安装包/可执行文件名、窗口与页面标题、界面文案、导出文件名、`User-Agent`、审计 schema 与文件名、`window.ariadne` 桥、`ARIADNE_DATA` 环境变量、主题键 `ariadne.theme`、README 与 docs 全部名称引用统一替换；数据与配置无损兼容（旧 `papertok.sqlite` 自动复制为 `ariadne.sqlite` 并保留备份，旧桌面配置 `papertok-desktop.json` 首次启动复制，旧 `PAPERTOK_DATA` 与 `pt.theme` 回退读取）。`tests/recommendation.test.mjs` 新增旧库复制测试，全量 **63 项全部通过**；`tsc --noEmit`、`vite build` 通过。
- 知识 Agent 消息编辑与对话回退（2027-01-02）：新增 `agentRewind` / `agentRerun` 通道与 `semantic` 无关的运行时方法；`AgentPage` 用户气泡增加「编辑 / 回退」——编辑内联保存并重发，回退确认后删除该轮及之后轮次、清理 span 与 checkpoint 并回填问题；`tests/agent.test.mjs` 9 → 12 项（回退清理、编辑重发替换后续轮次与标题同步、待审批轮次回退），全量 **66 项全部通过**；`tsc --noEmit`、`vite build` 通过；隔离数据 + 假模型服务在 Electron 中经 CDP 验证两轮问答 → 编辑第一轮（文本回显、替换为 1 轮、答案更新）→ 回退（轮次清零、问题回填输入框、提示出现）→ 重新发送成功，控制台 0 报错。
- 内存泄漏审计（2026-12-31，静态审查 + 小样本实测，未改代码）：前端 `setInterval` / `keydown` / `setTimeout` 清理完整、blob URL 已 revoke；`cache.js` 有界（maxEntries 40–100、papers 5000、32 MB、LRU；`pool:v1:pwc:merged` pinned 上限 600 id）；下载进度与 research `active` 均在 `finally` 清理；语义检索定时器 `unref` + `dispose` 清理。实测 3,000 次 `trackEvent` + 100 次 `getFeedPage`：堆 7.2 → 7.8 MB（增长全部来自 `SqliteStorage.eventIds`），feed 热路径稳定。发现的待修项见 §14 第 10 条。

**尚未验证 / 待补**

- 当前网络环境未能直连真实 arXiv PDF 下载，全文链路使用合成多页 PDF 验证解析、片段检索与降级；真实论文排版提取质量需在本机运行任务确认。
- 远程模型服务兼容性、语义筛选/阅读笔记/报告生成质量需结合用户实际配置验证。
- 完整指标（nDCG/CTR 等）无真实用户数据，需上线后按 §7.5 采集与 A/B。
- 下载并发（设计中的方案 A）、请求取消（AbortController）、代理 Agent 进程级复用尚未实现。

## 14. 已知限制与后续路线

1. **连接复用**：代理模式下每次 `httpGet` 新建 `ProxyAgent`，可改为进程级/请求池复用（预计每请求省 0.1–0.5s）。
2. **优先级取消**：用户快速切换筛选时，低优先级预取与在途请求缺少 `AbortController` 取消；可加请求代号（generation）丢弃过期结果并取消任务。
3. **推荐增强**：接入 Semantic Scholar/OpenAlex 补引用数与质量分；发现页推荐召回仍为词项 BM25，可继续用已建好的摘要向量增强（本地库候选与全文片段已支持可选混合检索）；曝光公平的 UCB 可细化到主题级；可选“探索度滑块”。
4. **缓存设置**：`settings.cacheMaxEntries`/`cacheEnabled` 已有后端支持，界面暂无入口（由 SQLite 设置记录保存）；`settings.feedCount` 等偏好目前在前端 `localStorage`。
5. **导出与多端**：收藏导出（BibTeX/TXT/CSV）目前为前端 Blob 下载；没有云同步（本地优先）。
6. **API 合规红线**：任何情况下不要对 export API 开多路并发；下载并发若启用也需保持独立队列与间隔。
7. **研究检索缓存**：arXiv 检索池缓存 `freshTtl = Number.MAX_SAFE_INTEGER`，研究检索同一查询式不会自动感知之后新发表的论文；可增加 TTL/强制刷新策略，并评估接入 OpenAlex、Semantic Scholar 作为补充来源。
8. **语义检索边界**：本地嵌入模型首次需下载（bge-small 约 35 MB，e5-small 约 120 MB），首次建索引需 1–2 分钟（2,317 篇摘要 + 已解析 PDF）；arXiv 在线候选不走向量（只有标题摘要且不落本地全文）；扫描版 PDF 无文本层不产生片段向量；切换模型时自动清理旧模型向量并后台重建新模型索引（重建期间退回 BM25）；评测集（Recall@20 / 引用支持率对比 BM25、向量、RRF、重排）尚未建立，默认值仍需后续用真实数据校准。
9. **研究全文与语义**：全文仅解析 PDF 文本层（不做 OCR、表格/公式结构化），页码为 PDF 页序；语义筛选、阅读笔记与引用语义支持度依赖模型判断，引用校验只验证编号与片段存在；阅读笔记逐篇顺序调用，单任务模型调用上限 18 次，成本与延迟随论文数增长。
10. **内存增长点（2026-12-31 审计发现；ONNX pipeline 已于 2027-01-02 修复，其余未修复）**：
    - `storage.js` 的 `SqliteStorage.eventIds` Set 只增不删（`writeStore` 只追加；`behavior_events` 表与 `store.recommend.events` 仅保留 500 条），长会话缓慢增长（约 0.2 KB/条）；可在每轮 `writeStore` 后用当前 500 条事件的 id 重建该 Set。
    - ~~`embeddings.js` 的 ONNX pipeline 未释放~~（2027-01-02 已修复：换模型时 `releaseLocalExtractor` 释放旧 pipeline，`semantic.dispose()` 调用 `releaseLocalExtractors` 释放该数据目录全部本地模型）。
    - `recommend.js` 的 `exposures.papers` 计数表无上限且随 `recommend.preferences` 整包 JSON 写库（`lastShown` 已有 3000 上限）；`ingestedIds` 不随 `rec.papers`（1500 上限）裁剪；`muted` 过期项不清理。
    - 非泄漏但常驻：8 个页签常驻挂载（`display: contents/none`，各页 state 与 DOM 不释放）、`storage.snapshots` 缓存整命名空间 JSON；`ResearchPage` 可见时每 1s 拉取完整任务、每 2.5s 拉取全量任务索引，`readResearchTasks()` 每次全量 `JSON.parse` 所有任务（含长报告），任务多时产生 GC 抖动，可在任务进入终态后停止 1s 轮询并改用摘要列查询。
11. **知识 Agent 边界**：模型输出采用 JSON 约定 + 容错解析（未使用 Function Calling / tools 协议）；界面按 1.2s 轮询节点进度，不做逐 token 流式；引用校验仅验证 `[E#]`/`[E#.#]` 编号存在性，不验证语义支持度；哈希链只能发现本机 SQLite 写入之后被改动的 span，不防御拥有文件写权限并整体重写链的攻击者（后续可用系统密钥签名链头或外部锚定）；长期记忆为关键词重叠 + 重要度召回（未接入向量检索），每个命名空间上限 200 条；取消后的运行不支持续跑（重新提问会创建新 runId 与新 checkpoint 线程）；`@langchain/*` 为纯 JS/ESM，`npm run dist` 打包后的加载尚未实测；Agent 与「研究助手」各自有对话/任务存储，互不共享历史。
    - 说明：知识 Agent 的 `research_subgraph` 是 5 段轻量流程（规划 → 检索 → 筛选 → 全文 → 综述），不包含研究助手的逐篇笔记与子主题分析；完整 7 阶段见 §11。

12. **研究助手边界**：见 §11.6 与 §11.8；摘要级在线候选不参与向量检索，arXiv 检索池缓存不会自动感知新发表论文，单任务模型调用上限 18 次、成本与延迟随论文数增长。
