# PaperTok · arXiv 论文速览（Electron + React + TypeScript）

模仿 [ArTok](https://go.artok.app/#/)（“论文版 TikTok”）的功能，按照 OpenAI Codex 桌面端的技术栈组织：
**Electron 主进程（Node） + preload/IPC 安全桥 + React 19 + TypeScript + Vite 前端 + 本地存储 + 后台下载队列**。

> 本文档是**使用说明**；架构、数据模型、接口清单、个性化推荐、缓存、池化切片与后台预取等设计与实现细节见 **[docs/TECHNICAL.md](docs/TECHNICAL.md)**。

## 功能对照 ArTok

| ArTok | 本应用实现 |
|---|---|
| Trending / Random / For You 三种信息流 | **发现**页：热门 / 为你推荐 / 随机 均为**本地库无限流**（像刷视频一样没有固定总数，翻到底/滚到底自动从本地库续加载；本地库刷完一轮自动洗牌循环）；**「⟳ 刷新」**从本地库重新挑选推荐（不联网），**「↻ 更新」**按「更新拉取 20 / 50 / 100 篇」从 arXiv 拉取论文写入本地库；时间范围（不限/近 7/30/90 天/近 1 年）本地过滤 |
| 卡片式滑动浏览 | 论文卡片 + 上一条/下一条，键盘 `↑/↓`、`K/J` 翻页（到底自动从本地库加载更多）；`S` 收藏、`D` 下载、`O` 打开 arXiv |
| 论文详情 | 卡片展示标题（KaTeX 渲染 `$...$` 数学公式）、可点击作者（→ 检索该作者更多论文）、来源/会议（识别到时才显示，如 CVPR 2024，可点击进会议信息流；未识别/预印本不显示该行）、可点击关键词（→ 检索相关论文）、摘要「展开阅读更多 / 收起」；发现 / 检索 / 收藏共用同一套详情组件 |
| AI 摘要（问题 / 方法 / 结果） | 规则提取的“要点速览”：从摘要中抽取问题句、方法句（we propose…）、结果句（experiments show…），非大模型生成 |
| Smart Tags | 依据标题与摘要关键词自动打标签（LLM / Agent / Diffusion / RAG / RL …） |
| Trending Research（Top Domain / Trending Domain） | **探索**页顶部两列：**Top Domain** = 按论文量排序的 8 个领域（`/tasks/top?limit=8`，显示论文数）；**Trending Domain** = 近 30 天增长最快的 8 个领域（`/tasks/trending?limit=8`，显示 `近30天 N` 徽标）；点击进入「任务 · X」本地无限流 |
| Method Library（686 个方法） | **探索**页：方法库支持搜索与「显示更多」；按趋势分优先（近期论文数徽标），展示简介与提出年份；点击进入「方法 · X」本地无限流（按论文 `methods` 匹配，「↻ 更新」主源为 Papers with Code 实体论文接口，失败回退 arXiv） |
| Task Library（324 个任务） | **探索**页：任务库同样是可搜索实体列表（简介 / 论文数徽标）；点击进入「任务 · X」本地无限流（按论文 `tasks` 匹配） |
| All Domains（6 个 Research Area / 191 个顶层任务） | **探索**页：同步自 Papers with Code `/tasks` 的按领域分组目录（`/api/v1/areas/with-tasks/`）；每个分区显示名称、简介、`任务数 · 论文总数`，列出该分区任务及论文数；点击任务进入「任务 · X」本地无限流 |
| Conferences（28 个会议） | **探索**页：会议卡片展示简称、年份、日期与地点，点击进入该会议本地无限流（映射到 arXiv `co:` 检索与本地 `venue` 匹配）；原内置顶会 / 期刊列表已移除 |
| Research Areas（27 个方向） | **探索**页：大语言模型、计算机视觉、扩散模型、视觉 Transformer、多模态、强化学习、NAS、联邦学习、GNN、AI 安全、机器人、量子机器学习等 |
| Notable Authors | **探索**页：Hinton、LeCun、Bengio 等 12 位学者的最新论文 |
| 检索（关键词 / 作者 / 主题） | **检索**页：字段可选（全部/标题/摘要/作者/分类）、排序、**最多返回条数（10–100）与时间范围可调**、本地模糊相关度重排；零结果时自动退化为 OR 查询兜底拼写错误 |
| 保存 + 笔记（本地优先） | **发现 / 检索**点「收藏（S）」先弹出 **收藏到收藏夹** 弹层：选择「未分类」或已有收藏夹，可当场输入名称「＋ 新建」收藏夹；确认后才写入收藏并提示 `已收藏到「X」`（Esc/取消不收藏）。**收藏**页每条论文独立笔记（默认折叠为「＋ 写笔记」按钮，点击创建后出现输入框、失焦自动保存，可「删除笔记」恢复折叠），全部存本机 |
| 收藏夹（自定义名称） | **收藏**页：新建收藏夹（自定义名称）、重命名、删除收藏夹（夹内论文移回未分类）；顶部 tab 为「全部 / 未分类 / 各收藏夹」并显示篇数；每张收藏卡片的「收藏夹」下拉可把论文移入/移出收藏夹；导出 BibTeX / 纯文本 / CSV 按当前列表导出 |
| 导出（BibTeX / 引用） | **收藏**页：导出 BibTeX、纯文本、CSV |
| PDF 下载 | 任意页面点“下载 PDF”，后台单线程队列下载（间隔 1.5s）；**实时进度**：右下角下载托盘 + 独立的 **「下载」页签**（状态标签、完成/排队/下载中/失败计数、百分比与字节、失败重试）；**下载目录由用户选择**：「更改目录…」在 Electron 下弹系统文件夹选择框（预览模式输入绝对路径），写入 `store.json` 的 `settings.downloadDir`，可“恢复默认”。收藏管理与下载管理分属「收藏」「下载」两个独立页签 |

## 运行

```powershell
cd D:\intime\数据传输\arxiv_desktop

# 1) 预览模式（无需 Electron 窗口，用本地服务器跑同一套前端与 core.js）
npm run preview          # http://127.0.0.1:8790

# 2) 桌面模式（首次需要先把 Electron 二进制下载完）
#    若 npm install 时 Electron 二进制没下下来（国内网络常见），用镜像补装：
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; node node_modules\electron\install.js
npm start
```

- 构建：`npm run build`（Vite 输出到 `dist/`）；类型检查：`npx tsc --noEmit`
- 数据目录：**Electron 版与预览版统一**使用项目下的 `arxiv_desktop\data\`（`store.json` + 默认 `pdfs\`；Electron 可用环境变量 `PAPERTOK_DATA` 覆盖）。**默认下载目录为 `arxiv_desktop\data\pdfs\`**（即 `D:\intime\数据传输\arxiv_desktop\data\pdfs\`），可在 **「下载」页签** 点 **更改目录…** 改为任意可写目录（自定义后显示“（自定义）”并提供“恢复默认”，恢复即回到 `arxiv_desktop\data\pdfs\`；“打开下载目录”始终打开当前生效目录）

## 目录结构

```
arxiv_desktop/
├─ electron/
│  ├─ core.js        # 纯 Node 服务层：arXiv API（3s 串行限速+重试）、Atom 解析、TL;DR、标签、
│  │                 #   模糊检索、三大信息流、收藏/笔记/历史、PDF 下载队列、统一 dispatch
│  ├─ recommend.js   # 个性化推荐：概念词表、行为事件/画像、PMI 共现图、七维打分、MMR 重排、推荐理由
│  ├─ cache.js       # 两级缓存：L1 内存 + L2 磁盘（fresh/stale/SWR、single-flight、LRU、stale-if-error）
│  ├─ pwc.js         # Papers with Code 数据源：趋势列表 + 单篇详情获取 + 字段合并规则 + 串行限速队列
│  ├─ catalog.js     # PwC 目录快照：方法库/任务库/All Domains 分区/会议/趋势 的分页同步与 data/catalog.json 读写
│  ├─ main.js        # Electron 主进程：BrowserWindow、contextIsolation、ipcMain.handle('core')
│  └─ preload.cjs    # contextBridge 只暴露 papertok.invoke(method, args)
├─ src/
│  ├─ App.tsx        # 顶栏 + 五个页签（发现/探索/检索/收藏/下载）
│  ├─ pages/         # FeedPage（卡片信息流）、ExplorePage、SearchPage、LibraryPage（收藏夹/笔记）、DownloadsPage（下载队列）
│  ├─ api.ts         # 调用层：Electron 走 IPC，浏览器预览走 /api/core
│  ├─ types.ts / styles.css / main.tsx
├─ server.js         # 预览服务器：静态 dist + POST /api/core → core.dispatch
├─ scripts/net-diag.mjs # 分层网络诊断（npm run diag:net）
├─ docs/TECHNICAL.md # 技术文档：架构/数据模型/接口/推荐机制/缓存设计/测试记录/后续路线
├─ index.html / vite.config.ts / tsconfig.json / package.json
├─ preview.png       # 无头 Chrome 实测截图（浅色主题，真实本地库数据）
├─ preview-dark.png  # 深色主题截图（夜读卡片盒）
```

## 技术说明

- 依赖：`electron`、`react`、`react-dom`、`fast-xml-parser`、`undici`（仅检测到系统代理时使用），构建用 `vite`、`@vitejs/plugin-react`、`typescript`
- 存储用本地 JSON（`store.json`）而非 `better-sqlite3`，避免 Electron ABI 原生模块编译，保持“装完即跑”
- 网络全部在主进程/Node 侧完成，渲染进程只通过白名单 `dispatch` 调用；`setWindowOpenHandler` 把外链交给系统浏览器
- 代理与多线路：Electron 自动探测 Windows 系统代理（`session.resolveProxy`，适用于 Clash/v2ray 等 HTTP 代理），请求按「系统代理 → 环境变量代理 → 直连」自动切换，某条线路建连失败自动换下一条再重试；建连超时 15s、单请求 120s、单次更新总预算 150s。网络诊断：`npm run diag:net`（追加 `-- --stress` / `-- --full` 可测直连稳定性与 100 篇慢请求）。若系统代理为 SOCKS5（undici 不支持），请改用代理的 HTTP/Mixed 端口，或在启动终端设置 `HTTPS_PROXY=http://127.0.0.1:<端口>`（预览版仅读取环境变量）
- arXiv 限速：所有 API 请求串行且间隔 ≥3 秒，429/5xx/超时退避重试（单次更新总预算 150s、最多 3 次尝试，尊重 Retry-After；按钮实时显示已等待秒数）；更新失败时保留本地库旧内容并显示真实原因与已尝试线路（超时 / 429 限流 / 代理连接被拒绝等，选项栏下方持久提示 + toast），平铺与详细模式都可直接点「↻ 更新」重试
- 论文详情与公式渲染：标题 / 摘要 / TL;DR 中的 LaTeX 数学符号用 KaTeX 渲染（`katex`）；`parseAtom` 保留 `comment`/`journal_ref` 并解析 `venue / venue_year / report_type`（会议别名来自内置目录，`journal_ref` 优先）；旧本地库论文读取时由 `decoratePaper` 补齐（无 comment 则来源为 arXiv）；新增专场信息流 `filter={kind:'session'}`（`pool:v1:session=<venueId>:type=<Type>`，更新查询 `co:<Type> AND (<会议/期刊检索式>)`，本地无池时先扫描本地库匹配论文）
- 页签常驻：五个页签同时挂载、隐藏不卸载——切换界面时在途的检索/加载不会中断，切回后结果、搜索词与卡片位置仍在；发现页不可见时暂停快捷键与停留计时；「收藏」「下载」为两个独立页签（`#library` / `#downloads` 可直达），右下角下载托盘点击跳转「下载」页
- 发现页浏览模式（右上角 `详细 / 平铺`，记忆在 `pt.feedView`）：「详细」保持原有单篇卡片浏览不变；「平铺」为简略滚动列表——序号、标题（KaTeX）、作者（前 3 位）、日期、分类/会议、关键词、要点一行，右侧星标收藏与打开 arXiv；点击条目切回详细模式并定位到该篇。平铺模式下不触发停留计时/已读、快捷键仅在详细模式生效
- **探索入口的论文流以 Papers with Code 为主源**：从探索页进入的 Top Domain / Trending Domain（任务）、Method Library（方法）、Task Library（任务）与会议（`pwc:<slug>`）流，点「↻ 更新」时**优先请求 PwC 实体论文接口** `GET /api/v1/methods|tasks|conferences/{slug}/papers?page=1&page_size=count`（返回列表自带引用数/仓库/HF/榜单/任务方法，直接归一化合并入本地库并覆盖对应池）；PwC 失败或 `settings.pwcEnabled=false` 时**自动回退 arXiv** 检索式拉取（toast 会提示回退原因）。更新中的轻提示与按钮文案显示 Papers with Code；其他来源（热门/领域/学者/随机/为你推荐/专场）仍走 arXiv 主渠道 + PwC 趋势渠道并行
- PwC 其他抓取渠道（与 arXiv 合并进同一本地库）：非探索实体的「↻ 更新」并行从 arXiv（当前来源）与 Papers with Code（趋势列表 `paperswithcode.co/api/v1/papers/trending`）拉取，按 `arxiv_id` 合并写入本地同一论文记录（arXiv 字段优先、PwC 写入 `pwc` 命名空间并补充任务/方法）；同时后台刷新 PwC 目录快照（默认 12 小时 TTL，失败保留旧目录）。任一渠道失败不阻塞另一渠道，toast 显示两渠道数量与失败原因。打开论文详情时另按需请求 PwC 详情增强（引用数、GitHub 仓库 stars/官方标记、HF 模型数据集 Spaces、榜单徽章），7 天缓存与 1.2s 串行限速。不新增独立信息流或 PwC 趋势入口。可配置 `settings.pwcEnabled / pwcEnrichOnOpen / pwcMinIntervalMs / pwcCacheDays / catalogCacheHours`
- PwC 目录快照（探索页）：`electron/catalog.js` 同步方法库（686）、任务库（324）、All Domains 分区（6 个 Research Area / 191 个任务，各自论文总数）、会议（28）、Top Domain / Trending Domain（各 8）与趋势论文（≤15）到 `data/catalog.json`（约 418KB，分页拉取 + 单页重试 + 共享限速队列）；浏览与搜索全部读本地。探索页「↻ 同步目录」显式刷新；失败或未同步时显示同步按钮。目录结构从 v1 升至 v2 时首次同步不受 TTL 跳过（自动补 `taskAreas`）
- 探索页实体化与本地流：Trending Research 的 Top Domain / Trending Domain、Method Library、Task Library、会议卡片点击后进入发现页对应无限流（`taskId / methodId / venueId=pwc:<slug>`，本地池 + 按论文 `tasks / methods / venue` 匹配的本地库补充）；「↻ 更新」按上面的 PwC 实体主源拉取入库（`paperId` 单篇入口接口保留）
- 探索页折叠：七个区块（Trending Research / Method Library / Task Library / All Domains / 会议 / 研究领域 / 研究者）标题可点击切换展开/收起，默认收起；标题左侧三角指示展开状态，数量徽标在收起时仍可见
- 本地库无限推荐流：`getFeedPage` 每次 20 条，候选 = 当前来源本地池 + 整个本地库按来源补充匹配（热门/随机构成全库，领域按 cat/检索词，会议按 venue，学者按姓名，为你推荐对全库跑七维打分）；接近尾部自动预取，翻到底/滚到底续加载；本地刷完自动洗牌循环（toast 提示一次）；「⟳ 刷新」= 本地重选（`refresh:true`）；「更新拉取」= `updateFeed` 的 `count`（实际从 arXiv 拉入本地库的数量，不再限制浏览总数）
- 双主题（浅色「文献卡片盒」/ 深色「夜读卡片盒」）：纸张底色叠加极淡的钴蓝 / 朱柿角落晕染；墨蓝主色 + 朱柿/苔绿强调，论文标题衬线、界面无衬线；主卡片墨色描边 + 硬投影只用于主卡片与「下一条」，工具条改为轻量描边条、详情元信息按紧凑浅色条分组、TL;DR 标签去描边改柔和色块、探索卡片信息拆为「标题 / 简介 / 底部数据行」以降低重复色块与视觉疲劳；顶栏右上 `◐ 深色/浅色` 按钮切换并记忆（首次跟随系统，可用 `?theme=dark|light` 覆盖）；预览图见 `preview.png` / `preview-dark.png`
- 隐藏系统标题栏（Electron）：窗口采用 `titleBarStyle: hidden` + 原生窗口按钮主题色覆盖层，`PaperTok` 顶栏即拖拽区；顶栏按钮可点、空白处可拖动窗口，右上角仍保留最小化/最大化/关闭；浅/深色切换时窗口按钮配色同步。桌面版 `F5`（以及 `Ctrl+R` / macOS `Cmd+R`）刷新界面。浏览器预览版无标题栏变化。**需完全退出并重启桌面版生效（主进程代码变更，刷新页面不会加载）**

## 个性化推荐（「为你推荐」机制）

- **行为信号**：`trackEvent` 白名单 —— `view`（停留时长：≥2s 计正分 `min(dwell/30s, 2)`，<2s 记 −0.5 快速跳过）、`expand`、`save`、`note`、`download`、`open_abs`、`search`、`search_click`、`area_pick`、`dislike`；长期画像 τ=14 天 + 短期会话意图 τ=2 小时
- **研究关系图**：29 个受控概念（同义词归并）从标题×2/摘要/标签抽取 → 论文-概念权重；概念共现 PMI（特征库 `store.recommend.papers` ≤1500 篇，持久化重建）；二跳扩散 α=0.3
- **七维打分**：兴趣相关性 .35（概念余弦 0.7 + 分类亲和 0.2 + 作者亲和 0.1）、图相关度 .15、时效 .12（τ=10 天）、热度 .10、质量代理 .08、新颖/反冗余 .10、探索(UCB 曝光) .10
- **重排**：MMR λ=.85；单分类 ≤40%、同一作者 ≤2 篇；探索位 ε=0.3（稀疏）/ 0.1（丰富）替换尾部；过滤已读/已收藏/已下载/不感兴趣；`dislike` 额外屏蔽最高权概念 30 天并对含该概念论文降权 ×0.3
- **冷启动**：无信号 → 跨领域热门轮流交错（最多 40% 单分类）；「为你推荐」顶部展示冷启动引导，可点选 12 个领域（`area_pick`）；信息流顶部显示推荐依据（主题 / 偏好分类 / 互动次数 / 探索位比例）
- **可解释**：每条结果带 `reasons[]`（`匹配主题：…`、`因为收藏了/看过 «…»`、`探索发现 · 帮你看看新方向`），卡片上显示理由条；卡片新增「🙈 不感兴趣」按钮，当前批立即移除

## 缓存（最近 N 次拉取）

- **两级**：L1 内存热条目（≤8）+ L2 磁盘 `data/cache/entries.json` + `data/cache/papers.json`（论文正文按 `arxiv_id` 去重存一份；条目只存有序 id + score/reasons/explore）；PwC 目录快照独立存 `data/catalog.json`
- **池化切片**（v0.3）：缓存单位改为底层「候选池」，**键不含条数/时间范围**：`pool:v1:trending`、`pool:v1:area=…`、`pool:v1:venue=…`、`pool:v1:venue=pwc:<slug>`、`pool:v1:author=…`、`pool:v1:method=<slug>`、`pool:v1:task=<slug>`、`pool:v1:foryou:cats=cs.CL|cs.AI`（均为 100 条）、`pool:v1:search:q=<规范化哈希>:field=…:sort=…:range=…:fuzzy=…`、`pool:v1:cat=…:range=…`（随机池，30 分钟）、`pool:v1:pwc:merged`（pinned 引用保活池，仅存 PwC 合并入库的论文字号，不参与淘汰）。改条数、改时间范围、改模糊/排序、翻页「换一批」全部本地切片过滤，0 网络
- **过期**：fresh —— 信息流 10 分钟 / 检索 15 分钟 / 随机池 30 分钟 / 0 结果 5 分钟；stale 至 24 小时硬过期；stale 立即返回旧值并后台刷新（失败后 60 秒冷却不再自动打接口）；`force` 失败回退旧值（`staleReason:'network-error'`）
- **容量与淘汰**：条目数默认 40（`settings.cacheMaxEntries` 5–100）、论文池 ≤5000 篇 / ≤32MB；超限 LRU 淘汰到 80% 水位并回收无引用论文（`pinned` 引用池不参与淘汰）；磁盘损坏按空缓存重建；`settings.cacheEnabled=false` 可整体关闭
- **重复请求**：同键并发（含 force + 普通访问）由 single-flight 合并为一次加载
- **响应与界面**：返回 `cache: {status: fresh|stale|miss|pool, cachedAt, ageMs, refreshing, staleReason?, grace?}`；发现页/检索页显示徽标（`⚡ 缓存命中 · 2 分钟前` / `⚡ 磁盘缓存 · x 分钟前（启动宽限，未联网）` / `⏳ 后台更新中…` / `⚠ 网络异常 · 显示缓存`）；**返回数量恒为 `min(每次拉取, 池内该时间范围条数)`**：未读优先，未读不足时用已读按原顺序补齐（前缀稳定，改数量/时间范围不会时多时少）；「已读」仅在卡片**停留 ≥3s** 或 收藏/下载/打开/展开/不感兴趣 时写入（快速调参不会误伤列表）；「换一批」= 从当前池切下一批未读（不联网）
- **本地库与显式「更新」（v0.4）**：`getFeed` 只读本地库（`data/cache` 的候选池），**不发起任何网络请求**——启动、浏览、切参数、「换一批」都不联网。发现页提供 **「↻ 更新」** 按钮（`updateFeed`）：点击后才从 arXiv 拉取当前来源最新 100 条覆盖该来源池并刷新展示，旁边显示 `本地库 · 更新于 …`；某来源本地为空时显示空态并引导点更新；更新失败保留本地旧内容并 toast 提示。检索页：首次「检索」联网入本地库，相同条件再检索读本地；「↻ 更新」强制拉最新。Electron `before-quit` 同步刷盘；旧 `feed:v1:` 遗留键启动时清理
- **领域/研究者可扩展 + 顶会/期刊补全**：内置研究领域扩到 27 个；本地库论文自动提取高频概念为「关键词」领域、高频作者为「高频」研究者；支持**自定义领域**（名称 + 可选 arXiv 检索式）与**自定义研究者**（英文姓名）并可移除（`addCustomArea/removeCustomArea/addCustomAuthor/removeCustomAuthor`，存 `store.custom`）；顶会 36 个 + 期刊 12 个分开展示。动态/自定义来源首次进入需点「更新」拉取
- **白名单方法（`HANDLERS`）**：发现/探索流相关 `getFeedPage`、`updateFeed`、`getTaxonomy`、`getCatalog`、`syncCatalog`、`enrichPaper`、`getPwcStatus`；目录自定义 `addCustomArea`、`removeCustomArea`、`addCustomAuthor`、`removeCustomAuthor`；收藏/收藏夹 `saveFavorite`、`removeFavorite`、`updateNote`、`getLibrary`、`getFolders`、`createFolder`、`renameFolder`、`removeFolder`、`setFavoriteFolder`；推荐 `trackEvent`、`getProfileSummary`；缓存/网络/统计 `clearCache`、`getCacheStats`、`getNetworkInfo`、`getStats`（附带 `cache` 统计）；下载 `startDownload`、`getDownloads`、`openDownloadsDir`、`setDownloadDir`、`resetDownloadDir`；检索/历史见 `docs/TECHNICAL.md` §4
