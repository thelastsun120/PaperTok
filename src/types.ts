export type ResearchStatus = 'running' | 'awaiting_selection' | 'completed' | 'failed' | 'interrupted' | 'cancelled';

export interface ResearchModel {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface ResearchModelProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  keyConfigured: boolean;
}

export interface ResearchModelList {
  activeId: string;
  profiles: ResearchModelProfile[];
}

export interface ResearchAttachment {
  id: string;
  name: string;
  path: string;
  size: number;
  kind: 'text' | 'pdf';
  chars: number;
  truncated: boolean;
  text: string;
}

export interface ResearchLibraryPaper {
  arxiv_id: string;
  title: string;
  authors: string[];
  published: string;
  abstract: string;
}

export interface ResearchProject {
  id: string;
  name: string;
  createdAt: number;
  count?: number;
}

export interface ResearchSettings extends ResearchModel {
  keyConfigured: boolean;
  dataDir: string;
  dataDirLocked: boolean;
}

export interface ResearchPassage {
  id: number;
  page: number;
  text: string;
}

export interface ResearchNote {
  main_question: string;
  methods: string[];
  datasets: string[];
  contributions: string[];
  results: string[];
  limitations: string[];
  summary: string;
}

export interface SubtopicAnalysis {
  id: string;
  subtopic: string;
  paperIds: string[];
  status: string;
  consensus: string[];
  controversies: string[];
  gaps: string[];
  evolution: string;
}

export interface GlobalAnalysis {
  overview: string;
  consensus: string[];
  controversies: string[];
  gaps: string[];
  evolution: string;
  methodTrends: string;
  subtopicDifferences: string;
  outlook: string;
}

export interface ResearchEvidence {
  id: string;
  paperId: string;
  title: string;
  location: 'abstract' | 'full_text';
  text: string;
  /** 模型语义筛选给出的相关性理由（自动选文时） */
  reason?: string;
  /** 全文片段（自动选文后尝试下载解析 PDF，成功时提供） */
  passages?: ResearchPassage[];
  pageCount?: number;
  /** 已处理的全文状态（用于断点续跑）：done / failed */
  fulltextStatus?: 'done' | 'failed';
  fulltextError?: string;
  /** 结构化阅读笔记 */
  note?: ResearchNote;
  noteStatus?: 'done' | 'failed';
  noteError?: string;
}

export interface ResearchTaskSummary {
  id: string;
  question: string;
  title?: string;
  source: 'local' | 'arxiv';
  projectId: string;
  conversationId?: string;
  status: ResearchStatus;
  phase: 'plan' | 'search' | 'select' | 'fulltext' | 'notes' | 'analyze' | 'report';
  currentNode: string;
  createdAt: number;
  updatedAt: number;
  error?: string;
  queries: string[];
  model: ResearchModel;
  paperCount: number;
  attachmentCount?: number;
  hasReport?: boolean;
}

export interface ResearchPaperRef extends Pick<Paper, 'arxiv_id' | 'title' | 'authors' | 'published' | 'abs_url' | 'abstract'> {
  referenced?: boolean;
}

export interface ResearchTask extends Omit<ResearchTaskSummary, 'paperCount'> {
  papers: ResearchPaperRef[];
  evidence: ResearchEvidence[];
  report: string;
  events: { sequence: number; at: number; node: string; message: string }[];
  attachments?: ResearchAttachment[];
  fulltextSummary?: { total: number; succeeded: number; failed: number };
  subtopicAnalyses?: SubtopicAnalysis[];
  globalAnalysis?: GlobalAnalysis | null;
}

export interface Tldr {
  problem: string;
  approach: string;
  outcome: string;
}

export interface PwcInfo {
  paper_id?: string;
  url?: string;
  conference?: string;
  conference_name?: string;
  citation_count?: number | null;
  tldr?: string;
  repositories?: { name: string; url: string; stars: number; is_official: boolean }[];
  hf_models?: { id: string; url: string }[];
  hf_datasets?: { id: string; url: string }[];
  hf_spaces?: { id: string; url: string }[];
  leaderboard_ranks?: { dataset: string; task: string; rank: number | null; metric: string }[];
  trending_rank?: number | null;
  trending_at?: number;
  enriched_at?: number;
  source_updated_at?: number;
}

export interface Paper {
  arxiv_id: string;
  title: string;
  authors: string[];
  abstract: string;
  primary_category: string;
  categories: string[];
  published: string;
  updated: string;
  abs_url: string;
  pdf_url: string;
  tldr?: Tldr;
  tags?: string[];
  /** 卡片「关键词」：标签 + 概念词表抽取，点击可检索相关论文 */
  keywords?: string[];
  /** arXiv 备注与期刊引用原文 */
  comment?: string;
  journal_ref?: string;
  /** 来源 / 会议（如 arXiv、CVPR）与年份（如 2024） */
  venue?: string;
  venue_id?: string;
  venue_kind?: 'conference' | 'journal' | 'preprint' | string;
  venue_year?: string;
  /** 报告类型：Oral / Spotlight / Poster，未标注为空串 */
  report_type?: string;
  /** PwC 关联的任务 / 方法（与本地关键词分开） */
  tasks?: string[];
  methods?: string[];
  /** Papers with Code 增强数据（引用 / 代码仓库 / HF 资源 / 榜单排名） */
  pwc?: PwcInfo;
  score?: number;
  hot?: number;
  match?: number;
  /** 推荐理由（仅「为你推荐」返回） */
  reasons?: string[];
  /** 是否为探索位（仅「为你推荐」返回） */
  explore?: boolean;
}

/** 报告类型专场引用（点击 Oral / Spotlight / Poster 跳转到该专场论文） */
export interface SessionRef {
  venueId: string;
  venue: string;
  venueYear?: string;
  type: string;
}

/** 跨页签检索请求（点击作者 / 关键词时由 App 注入检索页） */
export interface SearchRequest {
  query: string;
  field?: string;
  ts: number;
}

export interface ProfileSummary {
  stage: 'cold' | 'sparse' | 'rich';
  signals: number;
  exploreRatio: number;
  topConcepts: { label: string; share: number }[];
  topCats: { cat: string; share: number }[];
  topAuthors: string[];
  algorithm?: string;
  topKeywords?: string[];
}

export interface CacheMeta {
  status: 'fresh' | 'stale' | 'miss' | 'pool' | string;
  cachedAt?: number;
  ageMs?: number;
  refreshing?: boolean;
  staleReason?: string;
  /** 处于启动免拉取宽限期：stale 直接读盘返回，未发起后台刷新 */
  grace?: boolean;
}

export interface FeedResult {
  label: string;
  items: Paper[];
  profile?: ProfileSummary;
  cache?: CacheMeta;
  /** 本地库中该来源最近一次「更新」的时间戳（ms）；null 表示从未更新 */
  updatedAt?: number | null;
  /** 本地库暂无该来源内容，需要用户点击「更新」从 arXiv 拉取 */
  needsUpdate?: boolean;
  /** 本地论文库（全库）在当前时间范围内的论文数 */
  totalLocal?: number;
  /** 更新完成并持久化后的论文表总数 */
  libraryTotal?: number;
  /** 更新期间新增且仍保留在库中的论文数 */
  addedPapers?: number;
  /** 更新期间由缓存回收移除的论文数 */
  removedPapers?: number;
  /** 当前来源候选总数（本地池 + 本地库补充） */
  sourceTotal?: number;
  /** 排除已加载论文后，本地还有多少条可继续加载 */
  remaining?: number;
  /** 本地该来源/库是否已刷完一轮 */
  exhausted?: boolean;
  /** 本次结果是否为刷完一轮后的循环洗牌 */
  cycled?: boolean;
  /** 本次「更新」的主数据源：探索页方法 / 任务 / PwC 会议为 pwc，其余为 arxiv（或双渠道） */
  primarySource?: 'pwc' | 'arxiv';
  /** Papers with Code 主源失败、已回退 arXiv 时为 true */
  pwcFallback?: boolean;
  /** PwC 实体接口返回的论文总数 */
  pwcTotal?: number | null;
  /** 本次「更新」中 Papers with Code 渠道合并入库的篇数 */
  pwcMerged?: number;
  /** Papers with Code 渠道失败原因（不影响 arXiv 渠道） */
  pwcError?: string;
  /** arXiv 渠道失败原因（Papers with Code 已合并时返回，供提示） */
  arxivError?: string;
}

export interface Favorite {
  paper: Paper;
  note: string;
  savedAt: string;
  tags?: string[];
  /** 所属收藏夹 id；空串/缺省表示未分类 */
  folderId?: string;
}

export interface FolderInfo {
  id: string;
  name: string;
  createdAt?: number;
  count?: number;
}

export interface TaxonomyOption {
  id: string;
  name: string;
  dynamic?: boolean;
  custom?: boolean;
  count?: number;
}

export interface Taxonomy {
  areas: TaxonomyOption[];
  conferences: { id: string; name: string }[];
  journals?: { id: string; name: string }[];
  authors: TaxonomyOption[];
  venueNote: string;
  insightNote?: string;
}

export interface SearchResult {
  total: number;
  items: Paper[];
  queryUsed: string;
  cache?: CacheMeta;
}

export interface DownloadRec {
  id: string;
  title: string;
  pdfUrl?: string;
  status: string;
  bytes: number;
  path: string;
  error: string;
  updatedAt: string;
  /** 仅 downloading 时有值：已下载字节、总字节、百分比 0-100 */
  progress?: { got: number; total: number; pct: number } | null;
}

export interface Downloads {
  items: DownloadRec[];
  counts: Record<string, number>;
  /** 当前生效的下载目录（用户自定义优先，否则默认目录） */
  dir: string;
  defaultDir?: string;
  custom?: boolean;
}

export interface CatalogMethod {
  slug: string;
  name: string;
  full_name?: string;
  description?: string;
  year?: number | null;
  trend_score?: number;
  recent_paper_count?: number;
}

export interface CatalogTask {
  slug: string;
  name: string;
  description?: string;
  paper_count?: number;
  recent_paper_count?: number;
  trend_score?: number;
}

/** PwC /tasks 页面按 Research Area 分组的任务目录（/api/v1/areas/with-tasks/） */
export interface CatalogTaskArea {
  id: string;
  name: string;
  description?: string;
  task_count: number;
  paper_count: number;
  tasks: { slug: string; name: string; paper_count?: number; level?: number }[];
}

export interface CatalogConference {
  slug: string;
  name: string;
  short_name?: string;
  year?: number | null;
  start_date?: string;
  end_date?: string;
  location?: string;
  description?: string;
}

export interface CatalogTrendingPaper {
  arxiv_id: string;
  paper_id?: string;
  title: string;
  authors?: string[];
  published?: string;
  tasks?: string[];
  methods?: string[];
  code_repository_count?: number;
  has_official?: boolean;
}

export interface CatalogData {
  syncedAt: number | null;
  recentDays?: number;
  methods: CatalogMethod[];
  tasks: CatalogTask[];
  /** All Domains：按 Research Area 分组的任务目录（PwC /tasks 页） */
  taskAreas: CatalogTaskArea[];
  conferences: CatalogConference[];
  trending: CatalogTrendingPaper[];
  /** Top Domain：按论文量排序的任务（PwC /tasks/top?limit=8） */
  topDomains: CatalogTask[];
  /** Trending Domain：近 30 天增长最快的任务（PwC /tasks/trending?limit=8） */
  trendingDomains: CatalogTask[];
  counts: {
    methods: number;
    tasks: number;
    taskAreas: number;
    conferences: number;
    trending: number;
    topDomains: number;
    trendingDomains: number;
  };
}

export type FeedMode = 'trending' | 'random' | 'foryou';

export type FeedFilter =
  | { kind: 'mode'; mode: FeedMode }
  | { kind: 'area' | 'venue' | 'author' | 'method' | 'task' | 'paper'; id: string; name: string }
  | { kind: 'session'; venueId: string; venue: string; venueYear?: string; type: string };

export type ToastKind = 'ok' | 'warn' | 'err';
export type ToastFn = (msg: string, kind?: ToastKind) => void;

export interface EmbeddingModelOption {
  id: string;
  label: string;
  note: string;
  sizeMB: number;
  dim: number;
  multilingual: boolean;
}

export interface EmbeddingConfigView {
  mode: 'off' | 'local';
  model: string;
}

export interface EmbeddingStatus {
  config: EmbeddingConfigView;
  models: EmbeddingModelOption[];
  available: boolean;
  modelCached: boolean;
  modelLoaded: boolean;
  downloading: { active: boolean; file: string; percent: number };
  vectorStore: { kind: string; error: string };
  counts: { papers: number; chunks: number; libraryPapers: number };
  index: { running: boolean; processed: number; failed: number; queued: number; total: number; lastError: string; updatedAt: number };
  error: string;
}

// ---------------------------------------------------------------- 知识 Agent（LangGraph）
export type AgentMode = 'auto' | 'qa' | 'doc' | 'research';
export type AgentRoute = 'qa' | 'doc' | 'research';
export type AgentRunStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';

export interface AgentCitationPassage {
  id: number;
  page: number;
  text: string;
}

export interface AgentCitation {
  id: string;
  paperId: string;
  title: string;
  published?: string;
  location: 'abstract' | 'full_text' | string;
  text: string;
  reason?: string;
  passages?: AgentCitationPassage[];
  pageCount?: number;
  fulltextStatus?: string;
  fulltextError?: string;
}

export interface AgentCitationsCheck {
  total: number;
  valid: number;
  invalid: string[];
  grounded: boolean;
  hasEvidence: boolean;
}

export interface AgentMemoryProposal {
  namespace: 'preference' | 'semantic' | 'episodic';
  key: string;
  content: string;
  tags?: string[];
  importance?: number;
}

export interface AgentWrittenMemory {
  id: string;
  namespace: string;
  key: string;
  content: string;
  action: string;
}

export interface AgentRunMemory {
  proposals: AgentMemoryProposal[];
  approved: boolean;
  note: string;
  written: AgentWrittenMemory[];
}

export interface AgentInterruptPayload {
  type: 'approve_research' | 'approve_memory' | string;
  title: string;
  message: string;
  details?: Record<string, unknown>;
  items?: AgentMemoryProposal[];
}

export interface AgentDecision {
  approved: boolean;
  note?: string;
  items?: AgentMemoryProposal[];
}

export interface AgentRun {
  id: string;
  threadId: string;
  seq: number;
  question: string;
  mode: AgentMode;
  route: AgentRoute | '' | string;
  routeReason: string;
  status: AgentRunStatus;
  currentNode: string;
  answer: string;
  error: string;
  declined: boolean;
  model: string;
  referencedPaperIds: string[];
  interrupt: AgentInterruptPayload | null;
  decision: AgentDecision | null;
  citations: AgentCitation[];
  citationsCheck: AgentCitationsCheck | null;
  memory: AgentRunMemory | null;
  traceId: string;
  tokensIn: number;
  tokensOut: number;
  createdAt: number;
  updatedAt: number;
}

export interface AgentThreadSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  runCount: number;
  lastQuestion: string;
  lastStatus: string;
}

export interface AgentThreadDetail {
  thread: { id: string; title: string; createdAt: number; updatedAt: number };
  runs: AgentRun[];
  pendingRunId: string | null;
}

export interface AgentSpan {
  seq: number;
  runId: string;
  node: string;
  kind: string;
  name: string;
  status: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface AgentTraceResult {
  run: AgentRun;
  spans: AgentSpan[];
  verification: { valid: boolean; count: number; brokenAt: number | null; algorithm: string };
}

export interface AgentMemoryItem {
  id: string;
  namespace: string;
  key: string;
  content: string;
  tags: string[];
  source: string;
  sourceRunId: string;
  importance: number;
  createdAt: number;
  updatedAt: number;
  lastNameAccessedAt?: number;
  accessCount: number;
}

export interface AgentMemoryList {
  items: AgentMemoryItem[];
  stats: Record<string, number>;
  namespaces: string[];
}
