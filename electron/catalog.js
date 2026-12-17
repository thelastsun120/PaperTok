// Papers with Code 目录快照（方法库 / 任务库 / 会议 / Trending Research）：
// 数据量很小（方法 686 + 任务 324 + 会议 28 + 趋势 20，总计约 200KB），
// 同步后存到 data/catalog.json 作为本地快照，浏览与检索不联网；
// 只有显式「同步目录」或「↻ 更新」才刷新（带 TTL，默认 12 小时）。请求经 pwc.js 的串行限速队列。
import fs from 'node:fs';
import path from 'node:path';
import { pwcApiGet, normalizeArxivId } from './pwc.js';

const BASE = 'https://paperswithcode.co/api/v1';
let dataDir = '';
let getSettingsFn = () => ({});
const CATALOG_SCHEMA = 2; // v2 新增 taskAreas（All Domains 按 Research Area 分组）
let loaded = false;
let schemaVersion = 0;
let state = { syncedAt: 0, recentDays: 0, baselineDays: 0, methods: [], tasks: [], taskAreas: [], conferences: [], trending: [], topDomains: [], trendingDomains: [] };

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function trimDesc(s, max = 240) {
  const text = clean(
    String(s || '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\*\*?([^*]+)\*\*?/g, '$1')
      .replace(/`([^`]+)`/g, '$1'),
  );
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function unwrapList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.results)) return data.results;
  if (data && Array.isArray(data.items)) return data.items;
  return [];
}

export function normalizeMethods(data) {
  const out = [];
  const seen = new Set();
  for (const m of unwrapList(data)) {
    if (!m) continue;
    const name = clean(m.name || m.full_name);
    const slug = clean(m.slug) || slugify(name);
    if (!name || !slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      slug,
      name,
      full_name: clean(m.full_name || name),
      description: trimDesc(m.description),
      year: Number.isFinite(Number(m.introduced_year)) ? Number(m.introduced_year) : null,
      trend_score: Number.isFinite(Number(m.trend_score)) ? Number(m.trend_score) : 0,
      recent_paper_count: Number.isFinite(Number(m.recent_paper_count)) ? Number(m.recent_paper_count) : 0,
    });
  }
  return out;
}

export function normalizeTasks(data) {
  const out = [];
  const seen = new Set();
  for (const t of unwrapList(data)) {
    if (!t) continue;
    const name = clean(t.name);
    const slug = clean(t.slug) || slugify(name);
    if (!name || !slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      slug,
      name,
      description: trimDesc(t.description),
      paper_count: Number.isFinite(Number(t.paper_count)) ? Number(t.paper_count) : 0,
      recent_paper_count: Number.isFinite(Number(t.recent_paper_count)) ? Number(t.recent_paper_count) : 0,
      trend_score: Number.isFinite(Number(t.trend_score)) ? Number(t.trend_score) : 0,
    });
  }
  return out;
}

// PwC /tasks 页面：按 Research Area 分组的任务目录（/areas/with-tasks/，只含顶层任务）
export function normalizeTaskAreas(data) {
  const out = [];
  const seenAreas = new Set();
  for (const a of unwrapList(data)) {
    if (!a) continue;
    const name = clean(a.name);
    const id = clean(a.id) || slugify(name);
    if (!name || !id || seenAreas.has(id)) continue;
    seenAreas.add(id);
    const tasks = [];
    const seenTasks = new Set();
    for (const t of Array.isArray(a.tasks) ? a.tasks : []) {
      if (!t) continue;
      const tName = clean(t.name);
      const slug = clean(t.slug) || slugify(tName);
      if (!tName || !slug || seenTasks.has(slug)) continue;
      seenTasks.add(slug);
      tasks.push({
        slug,
        name: tName,
        paper_count: Number.isFinite(Number(t.paper_count)) ? Number(t.paper_count) : 0,
        level: Number.isFinite(Number(t.level)) ? Number(t.level) : 0,
      });
    }
    tasks.sort((x, y) => y.paper_count - x.paper_count || x.name.localeCompare(y.name));
    out.push({
      id,
      name,
      description: trimDesc(a.description, 220),
      task_count: tasks.length,
      paper_count: tasks.reduce((sum, t) => sum + (t.paper_count || 0), 0),
      tasks,
    });
  }
  return out;
}

export function normalizeConferences(data) {
  const out = [];
  const seen = new Set();
  for (const c of unwrapList(data)) {
    if (!c) continue;
    const name = clean(c.name || c.short_name);
    const slug = clean(c.slug) || slugify(name);
    if (!name || !slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      slug,
      name,
      short_name: clean(c.short_name || name),
      year: Number.isFinite(Number(c.year)) ? Number(c.year) : null,
      start_date: clean(c.start_date || ''),
      end_date: clean(c.end_date || ''),
      location: clean(c.location || c.venue || ''),
      description: trimDesc(c.description, 200),
    });
  }
  return out.sort((a, b) => (b.year || 0) - (a.year || 0) || a.name.localeCompare(b.name));
}

export function normalizeTrendingPapers(data, limit = 20) {
  const out = [];
  const seen = new Set();
  for (const p of unwrapList(data)) {
    if (!p) continue;
    const arxivId = normalizeArxivId(p.arxiv_id);
    if (!arxivId || seen.has(arxivId)) continue;
    seen.add(arxivId);
    const names = (list) =>
      (Array.isArray(list) ? list : [])
        .map((x) => (typeof x === 'string' ? x : x && (x.name || x.full_name || x.slug)))
        .map(clean)
        .filter(Boolean)
        .slice(0, 4);
    out.push({
      arxiv_id: arxivId,
      paper_id: String(p.paper_id ?? p.id ?? ''),
      title: clean(p.title),
      authors: (Array.isArray(p.authors) ? p.authors : []).map((a) => clean(typeof a === 'string' ? a : a?.name)).filter(Boolean).slice(0, 6),
      published: clean(p.published || p.date_published || ''),
      tasks: names(p.tasks),
      methods: names(p.methods),
      code_repository_count: Number.isFinite(Number(p.code_repository_count)) ? Number(p.code_repository_count) : 0,
      has_official: !!(p.has_official_implementation ?? p.has_official),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function filePath() {
  return path.join(dataDir, 'catalog.json');
}

function load() {
  if (loaded && !dataDir) return;
  try {
    if (dataDir && fs.existsSync(filePath())) {
      const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
      if (raw && typeof raw === 'object') {
        schemaVersion = Number(raw.v) || 1;
        state = {
          syncedAt: Number(raw.syncedAt) || 0,
          recentDays: Number(raw.recentDays) || 0,
          baselineDays: Number(raw.baselineDays) || 0,
          methods: Array.isArray(raw.methods) ? raw.methods : [],
          tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
          taskAreas: Array.isArray(raw.taskAreas) ? raw.taskAreas : [],
          conferences: Array.isArray(raw.conferences) ? raw.conferences : [],
          trending: Array.isArray(raw.trending) ? raw.trending : [],
          topDomains: Array.isArray(raw.topDomains) ? raw.topDomains : [],
          trendingDomains: Array.isArray(raw.trendingDomains) ? raw.trendingDomains : [],
        };
      }
    }
  } catch {
    /* 目录损坏：按空目录重建 */
  }
  loaded = true;
}

function save() {
  if (!dataDir) return;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: CATALOG_SCHEMA, ...state }));
    fs.renameSync(tmp, filePath());
    schemaVersion = CATALOG_SCHEMA;
  } catch {
    /* 写失败仅保留内存快照 */
  }
}

export function initCatalog({ dataDir: dir, getSettings } = {}) {
  if (dir) dataDir = dir;
  if (getSettings) getSettingsFn = getSettings;
  loaded = false;
  load();
}

function counts() {
  return {
    methods: state.methods.length,
    tasks: state.tasks.length,
    taskAreas: state.taskAreas.length,
    conferences: state.conferences.length,
    trending: state.trending.length,
    topDomains: state.topDomains.length,
    trendingDomains: state.trendingDomains.length,
  };
}

export function getCatalog() {
  return {
    syncedAt: state.syncedAt || null,
    recentDays: state.recentDays || 0,
    methods: state.methods,
    tasks: state.tasks,
    taskAreas: state.taskAreas,
    conferences: state.conferences,
    trending: state.trending,
    topDomains: state.topDomains,
    trendingDomains: state.trendingDomains,
    counts: counts(),
  };
}

async function getJson(url, timeoutMs = 25000, tries = 2) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      return await pwcApiGet(url, timeoutMs);
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 600));
    }
  }
  throw lastErr;
}

// 分页拉取全量目录（PwC 单页上限 100 条，响应 next_page 为下一页页码）
async function fetchPaged(pathname, norm, { pageSize = 100, maxPages = 12 } = {}) {
  const all = [];
  let page = 1;
  let lastData = null;
  for (let i = 0; i < maxPages; i++) {
    const data = await getJson(`${BASE}${pathname}?page=${page}&page_size=${pageSize}`);
    lastData = data;
    const list = unwrapList(data);
    if (list.length) all.push(...list);
    const next = data && data.next_page;
    if (!next || Number(next) <= page || !list.length) break;
    page = Number(next);
  }
  return { data: lastData, list: norm(all) };
}

// 同步目录：五个来源各自容错；全部失败才报错（已有旧快照时保留旧目录）
export async function syncCatalog({ force = false } = {}) {
  const st = getSettingsFn() || {};
  if (st.pwcEnabled === false) throw new Error('PwC 数据源已关闭（settings.pwcEnabled=false）');
  const hours = Number(st.catalogCacheHours);
  const ttlH = Number.isFinite(hours) && hours >= 0 ? hours : 12;
  if (!force && state.syncedAt && schemaVersion >= CATALOG_SCHEMA && Date.now() - state.syncedAt < ttlH * 3600000) {
    return { ok: true, skipped: true, syncedAt: state.syncedAt, counts: counts() };
  }
  const jobs = [
    ['methods', () => fetchPaged('/methods', normalizeMethods)],
    ['tasks', () => fetchPaged('/tasks', normalizeTasks)],
    ['taskAreas', async () => { const data = await getJson(`${BASE}/areas/with-tasks/`); return { data, list: normalizeTaskAreas(data) }; }],
    ['conferences', async () => { const data = await getJson(`${BASE}/conferences`); return { data, list: normalizeConferences(data) }; }],
    ['trending', async () => { const data = await getJson(`${BASE}/papers/trending?limit=20`); return { data, list: normalizeTrendingPapers(data) }; }],
    ['methodsTrending', async () => { const data = await getJson(`${BASE}/methods/trending`); return { data, list: normalizeMethods(data) }; }],
    // Top Domains：按论文量排序的任务（PwC 首页导航即这 8 个）；Trending Domains：近 30 天增长最快的任务
    ['topDomains', async () => { const data = await getJson(`${BASE}/tasks/top?limit=8`); return { data, list: normalizeTasks(data) }; }],
    ['trendingDomains', async () => { const data = await getJson(`${BASE}/tasks/trending?limit=8`); return { data, list: normalizeTasks(data) }; }],
  ];
  const errors = [];
  let any = false;
  const results = await Promise.all(
    jobs.map(async ([key, run]) => {
      try {
        const r = await run();
        return { key, list: r.list, data: r.data };
      } catch (e) {
        errors.push(`${key}: ${String(e?.message || e)}`);
        return { key, list: null };
      }
    }),
  );
  for (const r of results) {
    if (!r.list) continue;
    any = true;
    if (r.key === 'methodsTrending') {
      // 趋势方法：把 trend_score / recent_paper_count 合并进方法库（按 slug），并记录窗口天数
      state.recentDays = Number(r.data?.recent_days) || state.recentDays;
      state.baselineDays = Number(r.data?.baseline_days) || state.baselineDays;
      const trendMap = new Map(r.list.map((m) => [m.slug, m]));
      state.methods = (state.methods || []).map((m) => {
        const t = trendMap.get(m.slug);
        if (!t) return m;
        trendMap.delete(m.slug);
        return { ...m, trend_score: t.trend_score || 0, recent_paper_count: t.recent_paper_count || 0 };
      });
      // 趋势里有但方法全量里缺失的也并入（极少见）
      if (trendMap.size) state.methods = [...state.methods, ...trendMap.values()];
      continue;
    }
    if (r.key === 'trendingDomains') {
      state.recentDays = Number(r.data?.recent_days) || state.recentDays;
      state.baselineDays = Number(r.data?.baseline_days) || state.baselineDays;
    }
    state[r.key] = r.list;
  }
  if (!any) {
    if (state.syncedAt) throw new Error(`目录同步失败：${errors[0] || '网络异常'}（已保留旧目录）`);
    throw new Error(`目录同步失败：${errors[0] || '网络异常'}`);
  }
  state.syncedAt = Date.now();
  save();
  const out = { ok: true, skipped: false, syncedAt: state.syncedAt, counts: counts() };
  if (errors.length) out.warnings = errors;
  return out;
}

export function findMethod(idOrName) {
  const key = String(idOrName || '').trim().toLowerCase();
  if (!key) return null;
  const bySlug = state.methods.find((m) => m.slug.toLowerCase() === key);
  if (bySlug) return bySlug;
  const byName = state.methods.find((m) => m.name.toLowerCase() === key || m.full_name.toLowerCase() === key);
  if (byName) return byName;
  const slug = slugify(idOrName);
  return state.methods.find((m) => m.slug === slug) || null;
}

export function findTask(idOrName) {
  const key = String(idOrName || '').trim().toLowerCase();
  if (!key) return null;
  const bySlug = state.tasks.find((t) => t.slug.toLowerCase() === key);
  if (bySlug) return bySlug;
  const byName = state.tasks.find((t) => t.name.toLowerCase() === key);
  if (byName) return byName;
  const slug = slugify(idOrName);
  return state.tasks.find((t) => t.slug === slug) || null;
}

export function findConference(slug) {
  const key = String(slug || '').trim().toLowerCase();
  return state.conferences.find((c) => c.slug.toLowerCase() === key) || null;
}
