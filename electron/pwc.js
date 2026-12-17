// Papers with Code（paperswithcode.co）数据源（作为 arXiv 之外的第二抓取渠道，与 arXiv 合并进同一本地库）：
// 1) 更新时拉趋势列表 GET /api/v1/papers/trending?limit=N → 按 arxiv_id 合并入库（不建独立信息流）
// 2) 单篇详情 GET /api/v1/papers/{arxivId}?include_resources=true → 合并引用/代码/HF/榜单/任务方法
// 只做「数据获取 + 归一化 + 合并规则」，纯合并函数可离线单测；不直接读写磁盘。
const BASE = 'https://paperswithcode.co/api/v1';
let httpGetFn = null;
let settingsFn = () => ({});
let lastRequestAt = 0;
let queue = Promise.resolve();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanStr = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function initPwc({ httpGet, getSettings } = {}) {
  if (httpGet) httpGetFn = httpGet;
  if (getSettings) settingsFn = getSettings;
}

// 测试用：替换底层 HTTP 实现
export function setFetcherForTest(fn) {
  httpGetFn = fn;
}

function minInterval() {
  const v = Number(settingsFn()?.pwcMinIntervalMs);
  return Number.isFinite(v) && v >= 0 ? v : 1200;
}

// 串行限速队列：PwC 是第三方站点，增强请求统一排队，间隔 ≥ pwcMinIntervalMs
async function pacedGet(url, timeoutMs = 20000) {
  const task = queue.then(async () => {
    const wait = lastRequestAt + minInterval() - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    if (!httpGetFn) throw new Error('PwC 数据源未初始化');
    const res = await httpGetFn(url, timeoutMs);
    if (!res || typeof res.text !== 'function') throw new Error('PwC 响应异常');
    if (res.status === 404) throw new Error('PwC 未收录该论文');
    if (res.status === 429) throw new Error('PwC 接口限流（HTTP 429），请稍后重试');
    if (res.status !== 200) throw new Error(`PwC API HTTP ${res.status}`);
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('PwC 返回内容无法解析');
    }
  });
  queue = task.catch(() => {});
  return task;
}

// 供目录模块（catalog.js）复用同一个限速队列与网络出口
export async function pwcApiGet(url, timeoutMs = 20000) {
  const full = String(url || '').startsWith('http') ? url : `${BASE}${url}`;
  return pacedGet(full, timeoutMs);
}

export function normalizeArxivId(id) {
  return String(id || '').trim().toLowerCase().replace(/v\d+$/, '');
}

function uniqStrings(list) {
  const out = [];
  for (const x of list || []) {
    const s = cleanStr(x);
    if (!s) continue;
    if (out.some((y) => y.toLowerCase() === s.toLowerCase())) continue;
    out.push(s);
  }
  return out;
}

function names(list) {
  const arr = Array.isArray(list) ? list : [];
  return uniqStrings(
    arr.map((x) => {
      if (!x) return '';
      if (typeof x === 'string') return x;
      return x.name || x.full_name || x.title || x.slug || '';
    }),
  );
}

function trimRepos(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr
    .slice(0, 3)
    .map((r) => {
      const name = r.full_name || (r.owner && r.name ? `${r.owner}/${r.name}` : r.name || r.repo_name || '');
      return {
        name,
        url: r.url || r.html_url || (r.full_name ? `https://github.com/${r.full_name}` : ''),
        stars: Number(r.num_stars ?? r.stars ?? r.stargazers_count ?? r.stars_count ?? 0) || 0,
        is_official: !!(r.is_official ?? r.official),
      };
    })
    .filter((r) => r.url || r.name);
}

function trimArtifacts(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr
    .slice(0, 3)
    .map((h) => {
      const id = h.id || h.name || h.repo_id || h.slug || '';
      return { id, url: h.url || h.hf_url || (id ? `https://huggingface.co/${id}` : '') };
    })
    .filter((h) => h.id || h.url);
}

function trimRanks(list) {
  const arr = Array.isArray(list) ? list : [];
  return arr
    .slice(0, 5)
    .map((r) => ({
      dataset: r.dataset_name || r.dataset || r.dataset_slug || '',
      task: r.task_slug || r.task || '',
      rank: r.best_rank ?? r.rank ?? null,
      metric: r.best_metric || r.metric || '',
    }))
    .filter((r) => r.dataset && r.rank !== null && r.rank !== undefined);
}

// 归一化趋势列表：只保留有 arxiv_id 的条目，返回 [{arxivId, rank, item, pwc}]
export function normalizeTrending(items, now = Date.now()) {
  const arr = Array.isArray(items) ? items : [];
  const out = [];
  arr.forEach((it, idx) => {
    const arxivId = normalizeArxivId(it && it.arxiv_id);
    if (!arxivId) return;
    const pid = String(it.paper_id ?? it.id ?? '');
    const rank = Number.isFinite(Number(it.trending_rank)) ? Number(it.trending_rank) : idx + 1;
    out.push({
      arxivId,
      rank,
      item: it,
      pwc: {
        paper_id: pid,
        url: pid ? `https://paperswithcode.co/paper/${pid}` : '',
        trending_rank: rank,
        trending_at: now,
        source_updated_at: now,
      },
    });
  });
  return out;
}

// 把 PwC 条目合并进已有论文（arXiv）或新论文：arXiv 已有字段一律保留，仅补空 + 写 pwc/tasks/methods
export function mergeTrendingPaper(oldPaper, norm, now = Date.now()) {
  const it = norm.item || {};
  const base = oldPaper
    ? { ...oldPaper }
    : {
        arxiv_id: norm.arxivId,
        title: cleanStr(it.title),
        authors: Array.isArray(it.authors) ? it.authors.filter(Boolean).map(String) : [],
        abstract: cleanStr(it.abstract),
        primary_category: it.primary_category || '',
        categories: Array.isArray(it.all_categories) ? it.all_categories : Array.isArray(it.categories) ? it.categories : [],
        published: it.published || '',
        updated: it.updated || it.published || '',
        abs_url: it.url_abs || `https://arxiv.org/abs/${norm.arxivId}`,
        pdf_url: it.url_pdf || `https://arxiv.org/pdf/${norm.arxivId}`,
        comment: '',
        journal_ref: '',
      };
  const merged = { ...base };
  if (!merged.title && it.title) merged.title = cleanStr(it.title);
  if (!merged.abstract && it.abstract) merged.abstract = cleanStr(it.abstract);
  if ((!merged.authors || !merged.authors.length) && Array.isArray(it.authors)) merged.authors = it.authors.filter(Boolean).map(String);
  if (!merged.published && it.published) merged.published = it.published;
  if (!merged.updated) merged.updated = merged.published || '';
  if (!merged.primary_category && it.primary_category) merged.primary_category = it.primary_category;
  if (!merged.abs_url) merged.abs_url = it.url_abs || `https://arxiv.org/abs/${norm.arxivId}`;
  if (!merged.pdf_url) merged.pdf_url = it.url_pdf || `https://arxiv.org/pdf/${norm.arxivId}`;
  merged.tasks = uniqStrings([...(base.tasks || []), ...names(it.tasks)]).slice(0, 10);
  merged.methods = uniqStrings([...(base.methods || []), ...names(it.methods)]).slice(0, 10);
  merged.pwc = { ...(base.pwc || {}), ...norm.pwc };
  merged.sources = { ...(base.sources || {}), pwc: { ...(base.sources?.pwc || {}), trending_at: now } };
  return merged;
}

// 把 PwC 详情（include_resources=true）合并进论文：写 pwc 资源字段、任务方法并集、会议回填
export function mergeDetailPaper(oldPaper, d, now = Date.now()) {
  const arxivId = normalizeArxivId(d.arxiv_id || d.id || oldPaper?.arxiv_id || '');
  const base = oldPaper
    ? { ...oldPaper }
    : {
        arxiv_id: arxivId,
        title: cleanStr(d.title),
        authors: Array.isArray(d.authors) ? d.authors.filter(Boolean).map(String) : [],
        abstract: cleanStr(d.abstract),
        primary_category: d.primary_category || '',
        categories: Array.isArray(d.all_categories) ? d.all_categories : [],
        published: d.published || '',
        updated: d.published || '',
        abs_url: d.url_abs || (arxivId ? `https://arxiv.org/abs/${arxivId}` : ''),
        pdf_url: d.url_pdf || (arxivId ? `https://arxiv.org/pdf/${arxivId}` : ''),
        comment: '',
        journal_ref: '',
      };
  const merged = { ...base };
  const oldPwc = base.pwc || {};
  const pid = String(d.id ?? oldPwc.paper_id ?? '');
  const detailPwc = {
    paper_id: pid,
    url: pid ? `https://paperswithcode.co/paper/${pid}` : oldPwc.url || '',
    citation_count: Number.isFinite(Number(d.citation_count)) ? Number(d.citation_count) : (oldPwc.citation_count ?? null),
    conference: d.conference || oldPwc.conference || '',
    conference_name: d.conference_name || oldPwc.conference_name || '',
    tldr: cleanStr(d.tldr || '') || oldPwc.tldr || '',
    repositories: trimRepos(d.repositories),
    hf_models: trimArtifacts(d.hf_models),
    hf_datasets: trimArtifacts(d.hf_datasets),
    hf_spaces: trimArtifacts(d.hf_spaces),
    leaderboard_ranks: trimRanks(d.leaderboard_ranks),
    enriched_at: now,
    source_updated_at: now,
  };
  merged.tasks = uniqStrings([...(base.tasks || []), ...names(d.tasks)]).slice(0, 10);
  merged.methods = uniqStrings([...(base.methods || []), ...names(d.methods)]).slice(0, 10);
  merged.pwc = { ...oldPwc, ...detailPwc };
  // 会议回填：仅在本地未识别到真实会议（arXiv/空）时采用 PwC 会议名，不改动已有 venue_id
  const curVenue = String(base.venue || '').toLowerCase();
  const confName = detailPwc.conference_name || detailPwc.conference || '';
  if ((!curVenue || curVenue === 'arxiv') && confName) {
    merged.venue = confName;
    merged.venue_kind = 'conference';
    merged.venue_year = merged.venue_year || String(confName).match(/\b(20\d{2})\b/)?.[1] || '';
  }
  if ((!merged.tldr || !merged.tldr.problem) && detailPwc.tldr) {
    merged.tldr = { problem: detailPwc.tldr.slice(0, 240), approach: '', outcome: '' };
  }
  merged.sources = { ...(base.sources || {}), pwc: { ...(base.sources?.pwc || {}), enriched_at: now } };
  return merged;
}

// ---------------------------------------------------------------- 实体论文列表（探索页方法 / 任务 / 会议 → PwC 主源）
function entityPath(kind) {
  if (kind === 'method') return 'methods';
  if (kind === 'task') return 'tasks';
  if (kind === 'conference') return 'conferences';
  return '';
}

// 拉取某方法/任务/会议下的论文（PwC 排序，page_size 上限 100）
export async function fetchEntityPapers(kind, slug, limit = 30) {
  const seg = entityPath(kind);
  if (!seg) throw new Error('不支持的 Papers with Code 实体类型');
  const s = String(slug || '').trim();
  if (!s) throw new Error('缺少实体标识');
  const n = Math.max(1, Math.min(Number(limit) || 30, 100));
  const data = await pacedGet(`${BASE}/${seg}/${encodeURIComponent(s)}/papers?page=1&page_size=${n}`, 30000);
  const list = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
  return { items: list, totalCount: Number.isFinite(Number(data?.count)) ? Number(data.count) : list.length };
}

// 归一化实体论文列表（PwC 列表对象已带 citation/repos/hf/ranks，视为已增强）：
// 只保留有 arxiv_id 的条目；venueOverride 用于会议实体（确保来源显示为该会议）
export function normalizeEntityPapers(data, { now = Date.now(), venueOverride = null } = {}) {
  const arr = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.results) ? data.results : [];
  const out = [];
  const seen = new Set();
  for (const it of arr) {
    if (!it) continue;
    const arxivId = normalizeArxivId(it.arxiv_id);
    if (!arxivId || seen.has(arxivId)) continue;
    seen.add(arxivId);
    const pid = String(it.id ?? it.paper_id ?? '');
    const tldrRaw = it.tldr;
    const tldrText =
      typeof tldrRaw === 'string' ? tldrRaw : tldrRaw && typeof tldrRaw === 'object' ? String(tldrRaw.text || tldrRaw.tldr || tldrRaw.summary || '') : '';
    const confName = cleanStr(it.conference_name || '');
    const cats = Array.isArray(it.all_categories) ? it.all_categories.map((x) => cleanStr(x)).filter(Boolean) : [];
    const primary = cleanStr(it.primary_category || cats[0] || '');
    const pub = cleanStr(it.published || it.date_published || '');
    const pwc = {
      paper_id: pid,
      url: pid ? `https://paperswithcode.co/paper/${pid}` : '',
      citation_count: Number.isFinite(Number(it.citation_count)) ? Number(it.citation_count) : null,
      conference: cleanStr(it.conference || (venueOverride ? venueOverride.venue : '')),
      conference_name: confName || (venueOverride ? venueOverride.venue : ''),
      tldr: cleanStr(tldrText).slice(0, 600),
      repositories: trimRepos(it.repositories),
      hf_models: trimArtifacts(it.hf_models),
      hf_datasets: trimArtifacts(it.hf_datasets),
      hf_spaces: trimArtifacts(it.hf_spaces),
      leaderboard_ranks: trimRanks(it.leaderboard_ranks),
      enriched_at: now,
      source_updated_at: now,
    };
    const norm = {
      arxiv_id: arxivId,
      title: cleanStr(it.title),
      authors: (Array.isArray(it.authors) ? it.authors : []).map((a) => cleanStr(typeof a === 'string' ? a : a?.name)).filter(Boolean),
      abstract: cleanStr(it.abstract),
      primary_category: primary,
      categories: cats.length ? cats : primary ? [primary] : [],
      published: pub,
      updated: cleanStr(it.updated || pub),
      abs_url: cleanStr(it.url_abs) || `https://arxiv.org/abs/${arxivId}`,
      pdf_url: cleanStr(it.url_pdf) || `https://arxiv.org/pdf/${arxivId}`,
      comment: confName,
      journal_ref: '',
      tasks: names(it.tasks).slice(0, 10),
      methods: names(it.methods).slice(0, 10),
      pwc,
      sources: { pwc: { first_seen_at: now, last_updated_at: now, enriched_at: now } },
    };
    if (venueOverride) {
      norm.venue = venueOverride.venue || '';
      norm.venue_id = venueOverride.venue_id || '';
      norm.venue_kind = venueOverride.venue_kind || 'conference';
      norm.venue_year = venueOverride.venue_year || '';
    }
    out.push(norm);
  }
  return out;
}

// 把实体论文合并进已有本地论文：已有字段（arXiv 元数据 / 会议）保留，仅补空 + 并集任务方法 + 写 pwc
export function mergeEntityPaper(oldPaper, norm, now = Date.now()) {
  const base = oldPaper
    ? { ...oldPaper }
    : {
        arxiv_id: norm.arxiv_id,
        title: norm.title,
        authors: norm.authors || [],
        abstract: norm.abstract,
        primary_category: norm.primary_category || '',
        categories: norm.categories || [],
        published: norm.published || '',
        updated: norm.updated || norm.published || '',
        abs_url: norm.abs_url || '',
        pdf_url: norm.pdf_url || '',
        comment: norm.comment || '',
        journal_ref: '',
      };
  const merged = { ...base };
  for (const k of ['title', 'abstract', 'primary_category', 'published', 'updated', 'abs_url', 'pdf_url', 'comment', 'journal_ref']) {
    if (!merged[k] && norm[k]) merged[k] = norm[k];
  }
  if ((!Array.isArray(merged.authors) || !merged.authors.length) && norm.authors?.length) merged.authors = norm.authors;
  if ((!Array.isArray(merged.categories) || !merged.categories.length) && norm.categories?.length) merged.categories = norm.categories;
  if (norm.venue && (!merged.venue || String(merged.venue).toLowerCase() === 'arxiv')) {
    merged.venue = norm.venue;
    merged.venue_id = norm.venue_id || '';
    merged.venue_kind = norm.venue_kind || 'conference';
    merged.venue_year = norm.venue_year || '';
  }
  merged.tasks = uniqStrings([...(base.tasks || []), ...(norm.tasks || [])]).slice(0, 10);
  merged.methods = uniqStrings([...(base.methods || []), ...(norm.methods || [])]).slice(0, 10);
  merged.pwc = { ...(base.pwc || {}), ...(norm.pwc || {}) };
  merged.sources = { ...(base.sources || {}), pwc: { ...(base.sources?.pwc || {}), last_updated_at: now } };
  return merged;
}

export async function fetchTrending(limit = 30) {
  const n = Math.max(1, Math.min(Number(limit) || 30, 100));
  const data = await pacedGet(`${BASE}/papers/trending?limit=${n}`, 20000);
  const arr = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
  return normalizeTrending(arr, Date.now());
}

export async function fetchPaperDetail(arxivId) {
  const id = normalizeArxivId(arxivId);
  if (!id) throw new Error('无效的 arXiv id');
  const data = await pacedGet(`${BASE}/papers/${encodeURIComponent(id)}?include_resources=true`, 20000);
  if (!data || typeof data !== 'object') throw new Error('PwC 论文详情为空');
  return data;
}
