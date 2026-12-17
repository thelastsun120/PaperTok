// 两级缓存（L1 内存热条目 + L2 磁盘）：entries.json + papers.json
// 语义对应 HTTP 缓存：freshTtl ≈ max-age、stale 区间 ≈ stale-while-revalidate、hardTtl ≈ stale-if-error 上限
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  maxEntries: 40,
  maxPapers: 5000,
  maxBytes: 32 * 1024 * 1024,
  l1Max: 8,
  freshFeed: 10 * 60 * 1000,
  freshSearch: 15 * 60 * 1000,
  freshPool: 30 * 60 * 1000,
  freshEmpty: 5 * 60 * 1000,
  // 本地库模式：显式“更新”才联网，条目不再按时间自动过期（只按容量 LRU 淘汰/手动清空）
  hardTtl: Number.MAX_SAFE_INTEGER,
  revalidateCooldown: 60 * 1000,
  flushDelay: 400,
};

export const CACHE_TTLS = { feed: DEFAULTS.freshFeed, search: DEFAULTS.freshSearch, pool: DEFAULTS.freshPool, empty: DEFAULTS.freshEmpty };

let dir = '';
let loaded = false;
let disabled = false;
let getSettingsFn = () => ({});
const entries = new Map();
const papers = new Map();
const l1 = [];
const inflight = new Map();
let paperBytes = 0;
let entriesDirty = false;
let papersDirty = false;
let flushTimer = null;
let graceUntil = 0; // 启动宽限期：期内 stale 只返回旧值、不做后台刷新；pool 预热只读不联网
let stats = { hits: 0, staleHits: 0, misses: 0, revalidations: 0, evictions: 0 };

function settings() {
  try {
    return getSettingsFn() || {};
  } catch {
    return {};
  }
}
function maxEntries() {
  const v = Number(settings().cacheMaxEntries);
  return Number.isFinite(v) && v >= 5 ? Math.min(100, Math.round(v)) : DEFAULTS.maxEntries;
}
function cacheEnabled() {
  return !disabled && settings().cacheEnabled !== false;
}
function entriesPath() {
  return path.join(dir, 'entries.json');
}
function papersPath() {
  return path.join(dir, 'papers.json');
}

export function initCache({ dataDir, getSettings }) {
  dir = path.join(dataDir, 'cache');
  getSettingsFn = getSettings || (() => ({}));
  entries.clear();
  papers.clear();
  l1.length = 0;
  inflight.clear();
  paperBytes = 0;
  entriesDirty = false;
  papersDirty = false;
  stats = { hits: 0, staleHits: 0, misses: 0, revalidations: 0, evictions: 0 };
  // 启动免拉取宽限：默认 30s（settings.startupNoFetch=false 可关闭，startupGraceSeconds 可调）
  const st = settings();
  const graceSec = st.startupNoFetch === false ? 0 : Number.isFinite(Number(st.startupGraceSeconds)) && Number(st.startupGraceSeconds) >= 0 ? Number(st.startupGraceSeconds) : 30;
  graceUntil = Date.now() + graceSec * 1000;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const eRaw = JSON.parse(fs.readFileSync(entriesPath(), 'utf8'));
    const pRaw = JSON.parse(fs.readFileSync(papersPath(), 'utf8'));
    if (eRaw && Array.isArray(eRaw.entries)) {
      for (const it of eRaw.entries) {
        if (!it || typeof it.key !== 'string' || !Array.isArray(it.items)) continue;
        // 清理旧版本遗留键（feed:v1:/search:v1: 已被池化键替代），回收容量
        if (!it.key.startsWith('pool:v1:')) {
          entriesDirty = true;
          continue;
        }
        entries.set(it.key, it);
      }
    }
    if (pRaw && pRaw.papers && typeof pRaw.papers === 'object') {
      for (const [id, blob] of Object.entries(pRaw.papers)) {
        papers.set(id, blob);
        paperBytes += JSON.stringify(blob).length;
      }
    }
    // 回收无引用论文并清理超限
    gcPapers();
    for (const [key, en] of [...entries]) if (Date.now() - (en.fetchedAt || 0) > DEFAULTS.hardTtl) deleteEntry(key);
    evictIfNeeded();
  } catch {
    // 文件缺失或损坏：按空缓存重建（缓存是可丢弃数据）
    entries.clear();
    papers.clear();
    l1.length = 0;
    paperBytes = 0;
  }
  loaded = true;
  if (entriesDirty || papersDirty) scheduleFlush();
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushNow();
  }, DEFAULTS.flushDelay);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

export function flushNow() {
  if (!dir || !loaded) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (entriesDirty) {
      const tmp = entriesPath() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: [...entries.values()] }));
      fs.renameSync(tmp, entriesPath());
      entriesDirty = false;
    }
    if (papersDirty) {
      const pObj = {};
      for (const [id, blob] of papers) pObj[id] = blob;
      const tmp = papersPath() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, papers: pObj }));
      fs.renameSync(tmp, papersPath());
      papersDirty = false;
    }
  } catch {
    /* 写失败降级为仅内存缓存 */
  }
}

function gcPapers() {
  const ref = new Set();
  for (const en of entries.values()) for (const it of en.items || []) ref.add(it.id);
  let removed = false;
  for (const id of [...papers.keys()]) {
    if (!ref.has(id)) {
      paperBytes -= JSON.stringify(papers.get(id)).length;
      papers.delete(id);
      removed = true;
    }
  }
  if (removed) papersDirty = true;
  if (paperBytes < 0) paperBytes = 0;
}

function deleteEntry(key) {
  const old = entries.get(key);
  if (!old) return;
  entries.delete(key);
  const i = l1.indexOf(key);
  if (i >= 0) l1.splice(i, 1);
  entriesDirty = true;
  gcPapers();
  scheduleFlush();
}

function overCaps() {
  return entries.size > maxEntries() || papers.size > DEFAULTS.maxPapers || paperBytes > DEFAULTS.maxBytes;
}

// 超限时淘汰到 80% 水位（避免每次写入都抖动），同步回收无引用论文
function evictIfNeeded() {
  if (!overCaps()) return;
  const target = Math.max(1, Math.floor(maxEntries() * 0.8));
  // 置顶条目（如 PwC 合并保留池）不参与淘汰，避免其引用的论文被 gc 清掉
  const sorted = [...entries.values()].filter((e) => !e.pinned).sort((a, b) => (a.lastAccessAt || 0) - (b.lastAccessAt || 0));
  while (sorted.length) {
    const victim = sorted.shift();
    entries.delete(victim.key);
    stats.evictions += 1;
    const li = l1.indexOf(victim.key);
    if (li >= 0) l1.splice(li, 1);
    gcPapers();
    if (entries.size <= target && papers.size <= DEFAULTS.maxPapers && paperBytes <= DEFAULTS.maxBytes) break;
  }
  entriesDirty = true;
  scheduleFlush();
}

function touch(entry) {
  entry.lastAccessAt = Date.now();
  entry.hits = (entry.hits || 0) + 1;
  const i = l1.indexOf(entry.key);
  if (i >= 0) l1.splice(i, 1);
  l1.unshift(entry.key);
  while (l1.length > DEFAULTS.l1Max) l1.pop();
  entriesDirty = true;
  scheduleFlush();
}

export function resolvePayload(entry) {
  const items = [];
  for (const it of entry.items || []) {
    const blob = papers.get(it.id);
    if (!blob) continue;
    const p = { ...blob };
    if (it.score !== undefined) p.score = it.score;
    if (it.reasons) p.reasons = it.reasons;
    if (it.explore) p.explore = true;
    items.push(p);
  }
  const payload = { label: entry.label || '', items };
  if (entry.total !== undefined && entry.total !== null) payload.total = entry.total;
  if (entry.queryUsed) payload.queryUsed = entry.queryUsed;
  if (entry.profile) payload.profile = entry.profile;
  return payload;
}

function storeEntry(key, payload, freshTtl) {
  const now = Date.now();
  const items = Array.isArray(payload.items) ? payload.items : [];
  const entryItems = items.map((p) => {
    const it = { id: p.arxiv_id };
    if (typeof p.score === 'number') it.score = p.score;
    if (Array.isArray(p.reasons)) it.reasons = p.reasons;
    if (p.explore) it.explore = true;
    return it;
  });
  for (const p of items) {
    if (!p || !p.arxiv_id) continue;
    const old = papers.get(p.arxiv_id);
    // 论文正文入池，去掉随请求变化的字段
    const blob = { ...p };
    delete blob.score;
    delete blob.reasons;
    delete blob.explore;
    if (!old) {
      papers.set(p.arxiv_id, blob);
      papersDirty = true;
      paperBytes += JSON.stringify(blob).length;
      continue;
    }
    // 已存在（可能先由 PwC 等其他渠道写入）：以本次 arXiv 内容字段为准，保留 pwc 增强、任务方法并集与来源记录
    const union = (a, b) => {
      const out = [];
      for (const x of [...(a || []), ...(b || [])]) {
        if (x && !out.some((y) => String(y).toLowerCase() === String(x).toLowerCase())) out.push(x);
      }
      return out.slice(0, 10);
    };
    const merged = {
      ...blob,
      pwc: old.pwc ? (blob.pwc ? { ...blob.pwc, ...old.pwc } : old.pwc) : blob.pwc,
      tasks: union(old.tasks, blob.tasks),
      methods: union(old.methods, blob.methods),
      sources: { ...(old.sources || {}), ...(blob.sources || {}) },
    };
    // 保留已有的真实会议/期刊信息（arXiv 侧若只解析到预印本，不要覆盖）
    const oldVenueReal = old.venue && old.venue.toLowerCase() !== 'arxiv';
    const newVenueReal = blob.venue && blob.venue.toLowerCase() !== 'arxiv';
    if (oldVenueReal && !newVenueReal) {
      merged.venue = old.venue;
      merged.venue_id = old.venue_id;
      merged.venue_kind = old.venue_kind;
      merged.venue_year = old.venue_year;
      merged.report_type = old.report_type || blob.report_type;
    }
    try { paperBytes -= JSON.stringify(old).length; } catch { /* ignore */ }
    papers.set(p.arxiv_id, merged);
    papersDirty = true;
    try { paperBytes += JSON.stringify(merged).length; } catch { /* ignore */ }
    if (paperBytes < 0) paperBytes = 0;
  }
  const entry = {
    key,
    label: payload.label || '',
    total: payload.total,
    queryUsed: payload.queryUsed || '',
    profile: payload.profile || null,
    items: entryItems,
    fetchedAt: now,
    lastAccessAt: now,
    hits: 0,
    // 0 结果用更短 TTL；本地库模式传入超长 TTL 时保持不过期
    freshTtl: freshTtl >= Number.MAX_SAFE_INTEGER ? freshTtl : items.length ? freshTtl : DEFAULTS.freshEmpty,
    lastError: null,
    lastErrorAt: null,
  };
  entries.set(key, entry);
  const i = l1.indexOf(key);
  if (i >= 0) l1.splice(i, 1);
  l1.unshift(key);
  while (l1.length > DEFAULTS.l1Max) l1.pop();
  entriesDirty = true;
  evictIfNeeded();
  scheduleFlush();
}

function getEntryIfValid(key) {
  const entry = entries.get(key);
  if (!entry) return null;
  const age = Date.now() - (entry.fetchedAt || 0);
  if (age > DEFAULTS.hardTtl) {
    deleteEntry(key);
    return null;
  }
  return { entry, ageMs: Math.max(0, age) };
}

function cacheLookup(key) {
  const hit = getEntryIfValid(key);
  if (!hit) return null;
  touch(hit.entry);
  return { entry: hit.entry, status: hit.ageMs <= (hit.entry.freshTtl || DEFAULTS.freshFeed) ? 'fresh' : 'stale', ageMs: hit.ageMs };
}

function runFetch(key, freshTtl, load, fallbackEntry) {
  const p = (async () => {
    try {
      const payload = await load();
      stats.misses += 1;
      storeEntry(key, payload, freshTtl);
      return { payload, cacheMeta: { status: 'miss', cachedAt: Date.now(), ageMs: 0, refreshing: false } };
    } catch (err) {
      // stale-if-error：有旧值（未超 hardTtl）时返回旧值并告知网络异常
      if (fallbackEntry) {
        fallbackEntry.lastError = String(err?.message || err).slice(0, 200);
        fallbackEntry.lastErrorAt = Date.now();
        entriesDirty = true;
        scheduleFlush();
        stats.staleHits += 1;
        return {
          payload: resolvePayload(fallbackEntry),
          cacheMeta: {
            status: 'stale',
            cachedAt: fallbackEntry.fetchedAt,
            ageMs: Math.max(0, Date.now() - fallbackEntry.fetchedAt),
            refreshing: false,
            staleReason: 'network-error',
            lastError: String(err?.message || err || '').slice(0, 200),
          },
        };
      }
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

function maybeRevalidate(key, freshTtl, load) {
  if (inflight.has(key)) return; // 已有进行中的刷新：合并，不重复请求
  const entry = entries.get(key);
  if (!entry) return;
  const now = Date.now();
  if (entry.lastErrorAt && now - entry.lastErrorAt < DEFAULTS.revalidateCooldown) return; // 失败冷却 60s
  stats.revalidations += 1;
  const p = (async () => {
    try {
      const payload = await load();
      storeEntry(key, payload, freshTtl);
    } catch (err) {
      const cur = entries.get(key);
      if (cur) {
        cur.lastError = String(err?.message || err).slice(0, 200);
        cur.lastErrorAt = Date.now();
        entriesDirty = true;
        scheduleFlush();
      }
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
}

// 统一读取入口：fresh 命中 / stale 立即返回+后台刷新 / miss 走 loader（同键合并 single-flight）
// 返回 { payload, cacheMeta: { status: 'fresh'|'stale'|'miss', cachedAt, ageMs, refreshing, staleReason? } }
export async function cached(key, { freshTtl = DEFAULTS.freshFeed, load, force = false } = {}) {
  if (!cacheEnabled()) {
    const payload = await load();
    return { payload, cacheMeta: { status: 'miss', cachedAt: Date.now(), ageMs: 0, refreshing: false } };
  }
  if (!force) {
    const hit = cacheLookup(key);
    if (hit && hit.status === 'fresh') {
      stats.hits += 1;
      return { payload: resolvePayload(hit.entry), cacheMeta: { status: 'fresh', cachedAt: hit.entry.fetchedAt, ageMs: hit.ageMs, refreshing: false } };
    }
    if (hit && hit.status === 'stale') {
      stats.staleHits += 1;
      const inGrace = Date.now() < graceUntil;
      // 启动宽限期内只读磁盘，不做后台刷新（保证重复启动不发起拉取）
      if (!inGrace) maybeRevalidate(key, freshTtl, load);
      return {
        payload: resolvePayload(hit.entry),
        cacheMeta: { status: 'stale', cachedAt: hit.entry.fetchedAt, ageMs: hit.ageMs, refreshing: !inGrace, grace: inGrace },
      };
    }
    const pending = inflight.get(key);
    if (pending) return pending; // 同键并发：复用进行中的请求
    return runFetch(key, freshTtl, load, null);
  }
  // 强制刷新：同键已有请求则复用；失败时回退到未过期旧值
  const pending = inflight.get(key);
  if (pending) return pending;
  const old = getEntryIfValid(key);
  return runFetch(key, freshTtl, load, old ? old.entry : null);
}

// 某键是否存在未过 hardTtl 的条目（供启动预热做只读判断）
export function hasEntry(key) {
  return !!getEntryIfValid(key);
}

// 只读本地库（不联网、不刷新）：返回 { payload, fetchedAt, ageMs } 或 null；命中会更新 LRU/hits
export function readPayload(key) {
  const entry = entries.get(key);
  if (!entry) return null;
  touch(entry);
  stats.hits += 1;
  return { payload: resolvePayload(entry), fetchedAt: entry.fetchedAt, ageMs: Math.max(0, Date.now() - (entry.fetchedAt || 0)) };
}

// 列出本地库中某前缀的键（随机模式挑选池 / 动态领域统计）
export function listKeys(prefix = '') {
  return [...entries.keys()].filter((k) => !prefix || k.startsWith(prefix));
}

// 读取单篇论文正文（供 PwC 合并等按需更新使用）
export function getPaper(arxivId) {
  const blob = papers.get(String(arxivId || ''));
  return blob ? { ...blob } : null;
}

// 写入/合并更新单篇论文正文（PwC 详情增强写入用；不依赖池条目是否存在）
export function upsertPaper(paper) {
  if (!paper || !paper.arxiv_id) return false;
  const id = String(paper.arxiv_id);
  const old = papers.get(id);
  if (old) {
    try { paperBytes -= JSON.stringify(old).length; } catch { /* ignore */ }
  }
  const blob = { ...paper };
  delete blob.score;
  delete blob.reasons;
  delete blob.explore;
  papers.set(id, blob);
  try { paperBytes += JSON.stringify(blob).length; } catch { /* ignore */ }
  if (paperBytes < 0) paperBytes = 0;
  papersDirty = true;
  scheduleFlush();
  evictIfNeeded();
  return true;
}

// 只写引用条目（不读取/不改动论文正文）：用于让 PwC 等渠道合并入库的论文保持“被池引用”，
// 避免本地库回收（gcPapers）时被清掉；pinned 条目在淘汰时受保护
export function putRefs(key, ids, { label = '', freshTtl = Number.MAX_SAFE_INTEGER } = {}) {
  const now = Date.now();
  const seen = new Set();
  const items = [];
  for (const raw of ids || []) {
    const id = String(raw || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({ id });
  }
  const entry = {
    key,
    label: label || '',
    total: undefined,
    queryUsed: '',
    profile: null,
    items,
    fetchedAt: now,
    lastAccessAt: now,
    hits: 0,
    freshTtl: freshTtl >= Number.MAX_SAFE_INTEGER ? freshTtl : freshTtl,
    lastError: null,
    lastErrorAt: null,
    pinned: true,
  };
  entries.set(key, entry);
  const i = l1.indexOf(key);
  if (i >= 0) l1.splice(i, 1);
  l1.unshift(key);
  while (l1.length > DEFAULTS.l1Max) l1.pop();
  entriesDirty = true;
  scheduleFlush();
  return { ok: true, count: items.length };
}

// 本地库全部论文正文（去重后的论文池），用于关键词领域/高频作者提取
export function listPapers() {
  return [...papers.values()];
}

export function clearCache() {
  entries.clear();
  papers.clear();
  l1.length = 0;
  inflight.clear();
  paperBytes = 0;
  entriesDirty = true;
  papersDirty = true;
  flushNow();
  return { ok: true };
}

export function getCacheStats() {
  return {
    entries: entries.size,
    papers: papers.size,
    bytes: paperBytes,
    hits: stats.hits,
    staleHits: stats.staleHits,
    misses: stats.misses,
    revalidations: stats.revalidations,
    evictions: stats.evictions,
    enabled: cacheEnabled(),
    dir,
  };
}
