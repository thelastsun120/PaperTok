// 个性化推荐模块（纯函数式内部实现，依赖 core 注入的 store 访问器）
// 组成：Rocchio 反馈画像 → SQLite BM25 召回 → 内容加权打分 → MMR 多样性重排。
import { cosine, rocchioVector, textVector } from './lexical.js';

const DAY = 86400000;
const HOUR = 3600000;
const TAU_LONG = 14 * DAY; // 长期兴趣衰减时间常数 14 天
const TAU_SHORT = 2 * HOUR; // 短期会话意图 2 小时
const FATIGUE_TAU = 18 * HOUR; // 曝光疲劳恢复时间常数 18 小时
const FATIGUE_STRENGTH = 0.45; // 刚曝光过最高降权 45%（最低保留 55% 分数）
const LAST_SHOWN_LIMIT = 3000; // 曝光时间表上限，避免无限增长

// 事件 → 强度（与设计文档一致；view 由停留时长另行计算）
const EVENT_WEIGHTS = {
  save: 5, note: 6, download: 4, open_abs: 3, search_click: 2.5, expand: 1.5, search: 1, area_pick: 2, dislike: -3,
};
const EVENT_TYPES = new Set(['view', 'save', 'note', 'download', 'open_abs', 'expand', 'search', 'search_click', 'area_pick', 'dislike']);

// 受控概念词表（标签 + 中英文同义正则），同义写法合并到同一概念
const CONCEPT_DEFS = [
  ['LLM', /\b(llms?|large[-\s]language[-\s]models?)\b|大语言模型|大型语言模型|大模型/i],
  ['Agent', /\bagents?\b|agentic|multi[-\s]agent|多智能体|智能体|智能代理/i],
  ['RAG', /\brag\b|retrieval[-\s]augmented|检索增强/i],
  ['Retrieval', /\bretriev(?:al|er|e|ing)\b|文本检索|信息检索|密集检索|检索器/i],
  ['Evaluation', /\bevaluat(?:e|ion|ing|ed)\b|评估|评测|评价/i],
  ['Benchmark', /\bbenchmarks?\b|基准测试|评测基准|基准/i],
  ['Diffusion', /\bdiffusion\b|扩散模型|扩散/i],
  ['Multimodal', /\bmulti[-\s]?modal|多模态/i],
  ['Transformer', /\btransformers?\b|变换器/i],
  ['Reinforcement Learning', /\breinforcement learning\b|\brlhf\b|强化学习|人类反馈强化学习/i],
  ['Alignment', /\balign(?:ment|ed)?\b|对齐/i],
  ['Reasoning', /\breasoning\b|推理/i],
  ['Computer Vision', /\bcomputer vision\b|image classification|object detection|image segmentation|计算机视觉|图像分类|目标检测|图像分割/i],
  ['Vision-Language', /\bvision[-\s]language\b|\bvlms?\b|image[-\s]text|视觉语言|视觉-语言|图文匹配|图文对齐/i],
  ['Federated Learning', /\bfederated\b|联邦学习/i],
  ['Graph Neural Networks', /\bgraph neural\b|\bgnns?\b|graph convolution|图神经网络|图卷积/i],
  ['Code Generation', /\bcode generation\b|\bcode llm\b|\bcoding\b|代码生成/i],
  ['Robotics', /\brobot(?:ic|ics|s)?\b|机器人/i],
  ['AI Safety', /\bsafety\b|jailbreak|harmful\b|ai安全|模型安全|安全对齐|越狱/i],
  ['Hallucination', /\bhallucinat|幻觉/i],
  ['Fine-tuning', /\bfine[-\s]?tun(?:e|ing|ed)?\b|instruction tuning|微调|指令微调/i],
  ['Prompting', /\bprompts?\b|\bprompting\b|提示词|提示工程|提示学习/i],
  ['Embedding', /\bembeddings?\b|嵌入向量|向量表示/i],
  ['Medical', /\bmedical\b|\bclinical\b|\bbiomedical\b|\bhealthcare\b|医疗|医学|临床|生物医学/i],
  ['Speech', /\bspeech\b|\baudio\b|语音|音频/i],
  ['Efficiency', /\befficien(?:t|cy)\b|\bprun(?:ing|e)\b|quantiz|模型压缩|剪枝|量化|高效推理|轻量化/i],
  ['3D Vision', /\b3d\b|point cloud|\bnerf\b|三维|点云/i],
  ['Time Series', /\btime[-\s]series\b|时间序列/i],
  ['Quantum', /\bquantum\b|量子/i],
];

// 「探索」页的领域 → 画像种子（分类 + 概念）
const AREA_SEEDS = {
  llm: { cats: ['cs.CL', 'cs.AI'], concepts: ['LLM'] },
  cv: { cats: ['cs.CV'], concepts: ['Computer Vision'] },
  diffusion: { cats: ['cs.CV', 'cs.LG'], concepts: ['Diffusion'] },
  vit: { cats: ['cs.CV'], concepts: ['Transformer', 'Computer Vision'] },
  multimodal: { cats: ['cs.CV', 'cs.CL'], concepts: ['Multimodal'] },
  rl: { cats: ['cs.LG', 'cs.AI'], concepts: ['Reinforcement Learning'] },
  nas: { cats: ['cs.LG'], concepts: ['Efficiency'] },
  fl: { cats: ['cs.LG'], concepts: ['Federated Learning'] },
  gnn: { cats: ['cs.LG'], concepts: ['Graph Neural Networks'] },
  aisafety: { cats: ['cs.CL', 'cs.AI'], concepts: ['AI Safety', 'Alignment'] },
  robotics: { cats: ['cs.RO'], concepts: ['Robotics'] },
  qml: { cats: ['quant-ph', 'cs.LG'], concepts: ['Quantum'] },
};

// 关键词概念 → arXiv 检索式（供「从论文关键词提取」的动态研究领域使用）
export const CONCEPT_QUERIES = {
  LLM: 'all:"large language model"', Agent: 'all:agent', RAG: 'all:"retrieval augmented generation"',
  Retrieval: 'all:retrieval', Evaluation: 'all:evaluation', Benchmark: 'all:benchmark',
  Diffusion: 'all:diffusion', Multimodal: 'all:multimodal', Transformer: 'all:transformer',
  'Reinforcement Learning': 'all:"reinforcement learning"', Alignment: 'all:alignment', Reasoning: 'all:reasoning',
  'Computer Vision': 'all:"computer vision"', 'Vision-Language': 'all:"vision language"',
  'Federated Learning': 'all:"federated learning"', 'Graph Neural Networks': 'all:"graph neural network"',
  'Code Generation': 'all:"code generation"', Robotics: 'all:robotics', 'AI Safety': 'all:"ai safety"',
  Hallucination: 'all:hallucination', 'Fine-tuning': 'all:"fine-tuning"', Prompting: 'all:prompting',
  Embedding: 'all:embedding', Medical: 'all:medical', Speech: 'all:speech', Efficiency: 'all:efficiency',
  '3D Vision': 'all:"3d"', 'Time Series': 'all:"time series"', Quantum: 'all:quantum',
};

const HOT_WORDS = ['agent', 'llm', 'large language model', 'diffusion', 'reasoning', 'multimodal', 'rag', 'retrieval-augmented', 'transformer', 'reinforcement learning', 'benchmark', 'alignment', 'vision-language', 'world model'];

// 七维权重（合计 1.0）
const WEIGHTS = { rel: 0.65, graph: 0.05, fresh: 0.1, hot: 0.03, quality: 0.02, novelty: 0.05, explore: 0.1 };

let getStoreFn = null;
let saveFn = () => {};
let recallFn = () => [];
let graph = { df: new Map(), pairs: new Map(), total: 0 };
const ingestedIds = new Set(); // 已计入共现图的论文（同一篇重复打分不重复计入）

// ---------------------------------------------------------------- 基础工具
function store() {
  return getStoreFn ? getStoreFn() : { favorites: {}, history: [], downloads: {}, recommend: {} };
}

function ensureRec() {
  const s = store();
  if (!s.recommend || typeof s.recommend !== 'object') s.recommend = {};
  const r = s.recommend;
  if (!Array.isArray(r.events)) r.events = [];
  if (!r.disliked || typeof r.disliked !== 'object') r.disliked = {};
  if (!r.muted || typeof r.muted !== 'object') r.muted = {};
  if (!r.papers || typeof r.papers !== 'object') r.papers = {};
  if (!r.exposures || typeof r.exposures !== 'object') r.exposures = { total: 0, cats: {}, papers: {} };
  r.exposures.cats = r.exposures.cats || {};
  r.exposures.papers = r.exposures.papers || {};
  r.exposures.lastShown = r.exposures.lastShown && typeof r.exposures.lastShown === 'object' ? r.exposures.lastShown : {};
  r.exposures.total = r.exposures.total || 0;
  return r;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

// ---------------------------------------------------------------- 概念抽取
export function extractConcepts({ title = '', abstract = '', tags = [] } = {}) {
  const t = String(title || '');
  const a = String(abstract || '');
  const tg = (tags || []).join(' ');
  const hits = [];
  for (const [label, re] of CONCEPT_DEFS) {
    const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    const count = (s) => (s ? (s.match(globalRe) || []).length : 0);
    const score = count(t) * 2 + count(a) * 1 + (tg && re.test(tg) ? 1.5 : 0);
    if (score > 0) hits.push([label, score]);
  }
  if (!hits.length) return [];
  const top = hits.sort((x, y) => y[1] - x[1]).slice(0, 8);
  const sum = top.reduce((s, x) => s + x[1], 0);
  return top.map(([label, w]) => [label, Math.round((w / sum) * 1000) / 1000]);
}

// 论文 → 紧凑特征（事件与特征库共用）
export function paperFeatures(paper = {}) {
  const authors = (paper.authors || []).map((x) => String(x).trim()).filter(Boolean);
  return {
    t: String(paper.title || '').slice(0, 140),
    c: extractConcepts({ title: paper.title, abstract: paper.abstract, tags: paper.tags || [] }),
    cats: (paper.categories || []).slice(0, 4),
    primary: paper.primary_category || (paper.categories || [])[0] || '',
    au: authors.slice(0, 2),
    pub: paper.published || '',
    terms: textVector(paper),
  };
}

// ---------------------------------------------------------------- 共现图（PMI）
function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function ingestPaperFeature(feat) {
  const pairs = feat.c || [];
  if (!pairs.length) return;
  graph.total += 1;
  for (const [label] of pairs) graph.df.set(label, (graph.df.get(label) || 0) + 1);
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const k = pairKey(pairs[i][0], pairs[j][0]);
      graph.pairs.set(k, (graph.pairs.get(k) || 0) + 1);
    }
  }
}

function pmi(a, b) {
  if (!graph.total) return 0;
  const na = graph.df.get(a) || 0;
  const nb = graph.df.get(b) || 0;
  const nab = graph.pairs.get(pairKey(a, b)) || 0;
  if (!na || !nb || !nab) return 0;
  const raw = Math.log((nab * graph.total) / (na * nb));
  if (raw <= 0) return 0;
  // 低频共现收缩：只共现 1 次的噪声对权重减半，2 次及以上全额，避免稀有概念对放大 Graph 维
  return raw * Math.min(1, nab / 2);
}

// 把候选论文特征写入特征库（带容量上限，同时更新共现图），返回本次是否为新入库
function rememberFeature(paperId, feat) {
  const rec = ensureRec();
  rec.papers[paperId] = { ...feat, ts: Date.now() };
  if (!ingestedIds.has(paperId)) {
    ingestedIds.add(paperId);
    ingestPaperFeature(feat);
  }
  const ids = Object.keys(rec.papers);
  if (ids.length > 1500) {
    ids.sort((a, b) => (rec.papers[a].ts || 0) - (rec.papers[b].ts || 0));
    for (const id of ids.slice(0, ids.length - 1500)) delete rec.papers[id];
  }
}

export function initRecommend({ getStore, save, recall }) {
  getStoreFn = getStore;
  saveFn = save || (() => {});
  recallFn = recall || (() => []);
  graph = { df: new Map(), pairs: new Map(), total: 0 };
  ingestedIds.clear();
  const rec = ensureRec();
  for (const [id, feat] of Object.entries(rec.papers)) {
    ingestedIds.add(id);
    ingestPaperFeature(feat);
  }
}

// ---------------------------------------------------------------- 行为事件
export function trackEvent(evt = {}) {
  const type = String(evt.type || '');
  if (!EVENT_TYPES.has(type)) return { ok: false };
  const rec = ensureRec();
  const now = Date.now();
  const e = { t: now, type };
  const paper = evt.paper;
  if (type !== 'search' && type !== 'area_pick' && paper && paper.arxiv_id) {
    const feat = paperFeatures(paper);
    e.id = paper.arxiv_id;
    e.c = feat.c;
    e.cats = feat.cats;
    e.primary = feat.primary;
    e.au = feat.au;
    e.title = feat.t;
    e.terms = feat.terms;
    rememberFeature(paper.arxiv_id, feat);
  }
  if (type === 'view') e.dwellMs = Math.max(0, Math.round(Number(evt.dwellMs) || 0));
  if (type === 'search') e.q = String(evt.query || '').slice(0, 120);
  if (type === 'area_pick') e.areaId = String(evt.areaId || '');
  if (type === 'note') e.note = String(evt.note || '').slice(0, 300);
  if (type === 'dislike' && e.id) {
    rec.disliked[e.id] = now;
    const top = (e.c || [])[0];
    if (top) rec.muted[top[0]] = now + 30 * DAY; // 最高权概念屏蔽 30 天
  }
  rec.events.push(e);
  if (rec.events.length > 500) rec.events.splice(0, rec.events.length - 500);
  saveFn();
  return { ok: true };
}

// ---------------------------------------------------------------- 画像构建
function eventStrength(event) {
  if (event.type !== 'view') return EVENT_WEIGHTS[event.type] ?? 0;
  const dwell = Number(event.dwellMs) || 0;
  return dwell >= 2000 ? Math.min(dwell / 30000, 2) : -0.5;
}

function eventDecay(event, now) {
  const age = Math.max(0, now - (Number(event.t) || now));
  return Math.exp(-age / TAU_LONG) + 1.5 * Math.exp(-age / TAU_SHORT);
}

function buildKeywordProfile(s, events, now) {
  const seeds = [];
  const positive = [];
  const negative = [];
  for (const event of events) {
    const base = eventStrength(event);
    if (!base) continue;
    const weight = Math.abs(base) * eventDecay(event, now);
    if (event.type === 'search' || event.type === 'area_pick') {
      const title = event.type === 'search' ? event.q : (AREA_SEEDS[event.areaId]?.concepts || []).join(' ');
      const terms = textVector({ title });
      if (terms.length) seeds.push({ terms, weight });
      continue;
    }
    // 历史事件缺少词向量时，从已有特征、标题与概念恢复。
    const terms = event.terms || s.recommend?.papers?.[event.id]?.terms
      || textVector({ title: event.title || '', tags: (event.c || []).map(([label]) => label) });
    if (terms.length) (base > 0 ? positive : negative).push({ terms, weight });
    if (event.type === 'note' && event.note) {
      positive.push({ terms: textVector({ title: event.note }), weight: weight * 0.5 });
    }
  }
  const recordedSaves = new Set(events.filter((event) => event.type === 'save').map((event) => event.id));
  for (const favorite of Object.values(s.favorites || {})) {
    if (!favorite?.paper || recordedSaves.has(favorite.paper.arxiv_id)) continue;
    const age = Math.max(0, now - (Date.parse(favorite.savedAt || '') || now));
    positive.push({ terms: textVector(favorite.paper), weight: EVENT_WEIGHTS.save * Math.exp(-age / TAU_LONG) });
  }
  return rocchioVector(seeds, positive, negative);
}

export function buildProfile() {
  const s = store();
  const rec = ensureRec();
  const now = Date.now();
  const cMap = new Map();
  const catMap = new Map();
  const auMap = new Map();
  const add = (m, k, v) => {
    if (k && Number.isFinite(v) && v !== 0) m.set(k, (m.get(k) || 0) + v);
  };
  let signals = 0;
  const events = rec.events || [];

  const applyFeature = (feat, w) => {
    for (const [label, cw] of feat.c || []) add(cMap, label, w * cw);
    if (feat.primary) add(catMap, feat.primary, w * 0.6);
    for (const c of feat.cats || []) if (c !== feat.primary) add(catMap, c, w * 0.15);
    const au = feat.au || [];
    if (au[0]) add(auMap, au[0], w * 0.25);
    if (au[1]) add(auMap, au[1], w * 0.08);
  };

  const savedEventIds = new Set(events.filter((e) => e.type === 'save' && e.id).map((e) => e.id));

  for (const e of events) {
    const base = eventStrength(e);
    if (!base) continue;
    if (base > 0) signals += 1;
    const w = base * eventDecay(e, now);
    if (e.type === 'search') {
      for (const [label] of extractConcepts({ title: e.q || '' })) add(cMap, label, w);
    } else if (e.type === 'area_pick') {
      const seed = AREA_SEEDS[e.areaId];
      if (!seed) continue;
      for (const c of seed.cats) add(catMap, c, w * 0.8);
      for (const c of seed.concepts) add(cMap, c, w * 0.8);
    } else if (e.type === 'dislike') {
      // 负反馈与正反馈使用同一时间衰减权重，避免很久以前的不感兴趣永久压低兴趣画像
      applyFeature({ c: e.c || [], cats: e.cats || [], primary: e.primary || '', au: e.au || [] }, w);
    } else {
      applyFeature({ c: e.c || [], cats: e.cats || [], primary: e.primary || '', au: e.au || [] }, w);
      if (e.type === 'note' && e.note) {
        for (const [label] of extractConcepts({ title: e.note })) add(cMap, label, w * 0.5);
      }
    }
  }

  // 兼容旧数据：没有 save 事件的历史收藏按一次 save 计入（按其 savedAt 衰减）
  for (const f of Object.values(s.favorites || {})) {
    if (!f || !f.paper || savedEventIds.has(f.paper.arxiv_id)) continue;
    signals += 1;
    const age = Math.max(0, now - (Date.parse(f.savedAt || '') || now));
    const w = EVENT_WEIGHTS.save * Math.exp(-age / TAU_LONG);
    applyFeature(paperFeatures(f.paper), w);
    savedEventIds.add(f.paper.arxiv_id);
  }

  // 屏蔽概念（30 天）
  const muted = new Set();
  for (const [label, until] of Object.entries(rec.muted || {})) {
    if (until > now) muted.add(label);
    else delete rec.muted[label];
  }
  for (const label of muted) cMap.delete(label);
  for (const m of [cMap, catMap, auMap]) for (const [k, v] of [...m]) if (v <= 0) m.delete(k);

  // 概念向量单位化（用于余弦）
  const sumC = [...cMap.values()].reduce((a, b) => a + b, 0) || 1;
  const cShare = new Map([...cMap].map(([k, v]) => [k, v / sumC]));
  const norm = Math.sqrt([...cMap.values()].reduce((a, b) => a + b * b, 0)) || 1;
  const cUnit = new Map([...cMap].map(([k, v]) => [k, v / norm]));

  // 图扩散（二跳）：对词表每个概念预计算 Σ PMI(c,c')·share(c')
  const spreadRaw = new Map();
  let maxSpread = 0;
  if (graph.total >= 5) {
    for (const [label] of CONCEPT_DEFS) {
      let sum = 0;
      for (const [c2, share] of cShare) {
        if (c2 === label) continue;
        sum += pmi(label, c2) * share;
      }
      if (sum > 0) {
        spreadRaw.set(label, sum);
        if (sum > maxSpread) maxSpread = sum;
      }
    }
  }
  const cSpread = new Map([...spreadRaw].map(([k, v]) => [k, v / (maxSpread || 1)]));

  const topEntries = (m, n) => {
    const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, v / total]);
  };
  const topConcepts = topEntries(cMap, 5);
  const topCats = topEntries(catMap, 3);
  const topAuthors = [...auMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  const maxCat = Math.max(1e-9, ...catMap.values());
  const maxAu = Math.max(1e-9, ...auMap.values());

  // 近期等价行为（收藏 + 最近浏览）用于「因为收藏了/看过 X」与新颖性
  const recent = [];
  for (const f of Object.values(s.favorites || {})) {
    if (!f || !f.paper) continue;
    const feat = paperFeatures(f.paper);
    recent.push({ id: f.paper.arxiv_id, title: f.paper.title || '', fav: true, map: new Map(feat.c), ts: Date.parse(f.savedAt || '') || 0 });
  }
  const seenView = new Set();
  for (const e of [...events].reverse()) {
    if ((e.type !== 'view' && e.type !== 'save') || !e.id || seenView.has(e.id)) continue;
    if ((e.dwellMs || 0) < 2000 && e.type === 'view') continue;
    seenView.add(e.id);
    recent.push({ id: e.id, title: e.title || '', fav: false, map: new Map(e.c || []), ts: e.t || 0 });
    if (recent.length >= 45) break;
  }
  recent.sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || b.ts - a.ts);

  const stage = signals <= 0 ? 'cold' : signals < 5 ? 'sparse' : 'rich';
  const exploreRatio = stage === 'rich' ? 0.1 : 0.3;
  const lexical = buildKeywordProfile(s, events, now);
  return {
    stage, signals, exploreRatio, muted, cUnit, cShare, cSpread, cMap, catMap, auMap,
    maxCat, maxAu, topConcepts, topCats, topAuthors, recent, lexical,
  };
}

export function profileSummary(profile) {
  return {
    stage: profile.stage,
    signals: profile.signals,
    exploreRatio: profile.exploreRatio,
    topConcepts: profile.topConcepts.map(([label, share]) => ({ label, share: Math.round(share * 100) })),
    topCats: profile.topCats.map(([cat, share]) => ({ cat, share: Math.round(share * 100) })),
    topAuthors: profile.topAuthors,
    algorithm: 'bm25-rocchio-mmr',
    topKeywords: [...profile.lexical.keys()].slice(0, 8),
  };
}

export function getProfileSummary() {
  return profileSummary(buildProfile());
}

// 画像指纹：用于「为你推荐」缓存键（收藏变化 / 偏好分类或主题变化时刻度会变）
export function profileHash(profile) {
  const s = store();
  const favIds = Object.keys(s.favorites || {}).sort().join(',');
  const payload = [
    profile.stage,
    favIds,
    profile.topCats.map(([c]) => c).join(','),
    profile.topConcepts.map(([c]) => c).join(','),
    [...profile.lexical].slice(0, 24).map(([term, weight]) => `${term}:${weight.toFixed(3)}`).join(','),
  ].join('|');
  let h = 5381;
  for (let i = 0; i < payload.length; i++) h = ((h << 5) + h + payload.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// ---------------------------------------------------------------- 打分与重排
function dotUnit(unitMap, pairs) {
  let s = 0;
  for (const [label, w] of pairs) {
    const p = unitMap.get(label);
    if (p) s += p * w;
  }
  return s;
}

function pairSim(pairsA, mapB) {
  let s = 0;
  for (const [label, w] of pairsA) {
    const w2 = mapB.get(label);
    if (w2) s += w * w2;
  }
  return s;
}

// MMR 使用的混合相似度：词项余弦（0.6）+ 概念重合（0.4）
// 解决「同一概念、不同措辞」的论文在纯词项余弦下显得不相似、导致多样性不足的问题
function mixedSimilarity(termsA, termsBMap, conceptsA, conceptsBMap) {
  return clamp01(0.6 * cosine(termsA, termsBMap) + 0.4 * pairSim(conceptsA || [], conceptsBMap || new Map()));
}

// 供测试与外部诊断：计算两篇论文特征（paperFeatures 产物）的混合相似度
export function featureSimilarity(a = {}, b = {}) {
  return mixedSimilarity(a.terms || [], new Map(b.terms || []), a.c || [], new Map(b.c || []));
}

// 曝光疲劳：最近刚展示过的论文按时间指数恢复降权，减少跨会话/换一批时的重复推荐
function exposureFactor(rec, paperId, now) {
  const last = rec.exposures.lastShown?.[paperId];
  if (!last) return 1;
  const age = Math.max(0, now - Number(last));
  if (!Number.isFinite(age)) return 1;
  return 1 - FATIGUE_STRENGTH * Math.exp(-age / FATIGUE_TAU);
}

function computeFresh(p, now) {
  const ts = Date.parse(p.published || '');
  if (Number.isNaN(ts)) return 0.5;
  const ageDays = Math.max(0, (now - ts) / DAY);
  return Math.exp(-ageDays / 10);
}

function computeHot(p) {
  const text = `${p.title || ''} ${p.abstract || ''}`.toLowerCase();
  let hits = 0;
  for (const w of HOT_WORDS) if (text.includes(w)) hits += 1;
  return clamp01(hits / 8);
}

function computeQuality(p) {
  const tags = p.tags || [];
  const absLen = (p.abstract || '').length;
  const primary = p.primary_category || '';
  const raw = 0.35 + 0.25 * Math.min(1, tags.length / 3) + 0.2 * Math.min(1, absLen / 1400) + 0.2 * (primary.startsWith('cs.') ? 1 : 0.5);
  return clamp01((raw - 0.35) / 0.65);
}

// 打分并重排：返回 { items(带 reasons/explore), profile }
export function rankForYou(candidates, limit, profile) {
  const s = store();
  const rec = ensureRec();
  const now = Date.now();

  // 过滤已读/已收藏/已下载/不感兴趣
  const seen = new Set([
    ...Object.keys(s.favorites || {}),
    ...(s.history || []).map((h) => h.id),
    ...Object.keys(s.downloads || {}),
    ...Object.keys(rec.disliked || {}),
  ]);
  const uniq = new Map();
  for (const p of candidates || []) {
    if (p && p.arxiv_id && !uniq.has(p.arxiv_id)) uniq.set(p.arxiv_id, p);
  }
  let pool = [...uniq.values()].filter((p) => !seen.has(p.arxiv_id));
  const lexical = profile.lexical || new Map();
  const budget = Math.min(600, Math.max(200, limit * 20));
  const matches = lexical.size ? recallFn([...lexical.keys()].slice(0, 24), pool.map((paper) => paper.arxiv_id), budget) : [];
  const bestBm25 = Math.max(0, ...matches.map((match) => -match.rank));
  const bm25Scores = new Map(matches.map((match) => [match.id, bestBm25 ? -match.rank / bestBm25 : 0]));
  if (profile.stage !== 'cold') {
    const byId = new Map(pool.map((paper) => [paper.arxiv_id, paper]));
    // BM25 主召回与新论文/关注作者候选合并，保留探索空间。
    const fresh = pool.slice().sort((a, b) => computeFresh(b, now) - computeFresh(a, now));
    const authors = fresh.filter((paper) => (paper.authors || []).some((author) => profile.auMap.has(author))).slice(0, limit * 2);
    const relevant = matches.map((match) => byId.get(match.id)).filter(Boolean);
    const extras = matches.length ? fresh.slice(0, Math.max(40, limit * 4)) : fresh.slice(0, budget);
    pool = [...new Map([...relevant, ...authors, ...extras].map((paper) => [paper.arxiv_id, paper])).values()];
  }
  const feats = new Map();
  for (const p of pool) feats.set(p.arxiv_id, paperFeatures(p));

  // 把当前候选写入特征库（喂给共现图 / 后续会话复用）
  for (const p of pool) rememberFeature(p.arxiv_id, feats.get(p.arxiv_id));

  const finalize = (picked) => {
    rec.exposures.total += picked.length;
    for (const it of picked) {
      const pid = it.paper.arxiv_id;
      const cat = it.feat.primary || '-';
      rec.exposures.papers[pid] = (rec.exposures.papers[pid] || 0) + 1;
      rec.exposures.cats[cat] = (rec.exposures.cats[cat] || 0) + 1;
      rec.exposures.lastShown[pid] = now;
    }
    // 曝光时间表有界：超过上限时淘汰最早记录，避免长期使用后存储膨胀
    const shownIds = Object.keys(rec.exposures.lastShown);
    if (shownIds.length > LAST_SHOWN_LIMIT) {
      shownIds.sort((a, b) => (rec.exposures.lastShown[a] || 0) - (rec.exposures.lastShown[b] || 0));
      for (const id of shownIds.slice(0, shownIds.length - Math.floor(LAST_SHOWN_LIMIT * 0.8))) delete rec.exposures.lastShown[id];
    }
    saveFn();
    return { items: picked.map((x) => x.item), profile: profileSummary(profile) };
  };

  // ---- 冷启动：跨领域热门（按主分类轮流交错；组内按热度+新鲜度并叠加曝光疲劳） ----
  if (profile.stage === 'cold') {
    const groups = new Map();
    for (const p of pool) {
      const c = p.primary_category || 'other';
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push({ p, feat: feats.get(p.arxiv_id) });
    }
    const coldScore = (p) => (computeHot(p) * 0.6 + computeFresh(p, now) * 0.4) * exposureFactor(rec, p.arxiv_id, now);
    for (const arr of groups.values()) arr.sort((a, b) => coldScore(b.p) - coldScore(a.p));
    const order = [...groups.values()];
    const picked = [];
    let active = true;
    while (active && picked.length < limit) {
      active = false;
      for (const arr of order) {
        if (!arr.length) continue;
        const it = arr.shift();
        picked.push({ paper: it.p, feat: it.feat, item: { ...it.p, reasons: ['冷启动 · 跨领域热门'], explore: false } });
        active = true;
        if (picked.length >= limit) break;
      }
    }
    return finalize(picked);
  }

  // ---- 暖启动：七维打分 ----
  const raw = [];
  for (const p of pool) {
    const feat = feats.get(p.arxiv_id);
    const pairs = feat.c || [];
    const relConcept = dotUnit(profile.cUnit, pairs);
    let catAff = 0;
    if (feat.primary) catAff = Math.min(1, (profile.catMap.get(feat.primary) || 0) / profile.maxCat);
    for (const c of feat.cats) if (c !== feat.primary) catAff = Math.max(catAff, Math.min(1, (profile.catMap.get(c) || 0) / profile.maxCat) * 0.6);
    let auAff = 0;
    for (const a of feat.au || []) auAff = Math.max(auAff, Math.min(1, (profile.auMap.get(a) || 0) / profile.maxAu));
    let rel = 0.7 * relConcept + 0.2 * catAff + 0.1 * auAff;
    if (lexical.size) {
      const bm25 = bm25Scores.get(p.arxiv_id) || 0;
      const termCosine = cosine(feat.terms, lexical);
      // 中文查询或跨语言场景可能只有画像概念命中、没有词面重叠（lexical 无可匹配词项），此时退回概念相关度
      if (bm25 > 0 || termCosine > 0) {
        rel = 0.5 * bm25 + 0.3 * termCosine + 0.15 * catAff + 0.05 * auAff;
      }
    }
    if (profile.muted.size && pairs.some(([label]) => profile.muted.has(label))) rel *= 0.3; // 屏蔽概念降权

    let graphRaw = 0;
    for (const [label, w] of pairs) {
      graphRaw += w * ((profile.cShare.get(label) || 0) + 0.3 * (profile.cSpread.get(label) || 0));
    }

    let maxSim = 0;
    for (const rp of profile.recent) maxSim = Math.max(maxSim, pairSim(pairs, rp.map));
    const novelty = clamp01(1 - maxSim);

    const expCat = rec.exposures.cats[feat.primary] || 0;
    const expPaper = rec.exposures.papers[p.arxiv_id] || 0;
    const explore = clamp01(0.5 / Math.sqrt(1 + expCat) + 0.5 / Math.sqrt(1 + expPaper));

    raw.push({
      p, feat, termMap: new Map(feat.terms), conceptMap: new Map(feat.c || []), maxSimilarity: 0, dims: {
        rel: clamp01(rel),
        graphRaw,
        fresh: computeFresh(p, now),
        hot: computeHot(p),
        quality: computeQuality(p),
        novelty,
        explore,
      },
    });
  }

  // 图相关度在候选集内 min-max 归一化
  const gvals = raw.map((x) => x.dims.graphRaw);
  const gmin = Math.min(...gvals);
  const gmax = Math.max(...gvals);
  for (const x of raw) {
    const g = gmax > gmin ? (x.dims.graphRaw - gmin) / (gmax - gmin) : 0;
    const d = x.dims;
    const baseScore = clamp01(
      WEIGHTS.rel * d.rel + WEIGHTS.graph * g + WEIGHTS.fresh * d.fresh + WEIGHTS.hot * d.hot +
      WEIGHTS.quality * d.quality + WEIGHTS.novelty * d.novelty + WEIGHTS.explore * d.explore,
    );
    // 曝光疲劳：同一论文刚展示过会短期降权，分数不会因未点击而永久沉底，随 18 小时时间常数恢复
    x.score = clamp01(baseScore * exposureFactor(rec, x.p.arxiv_id, now));
  }

  // ---- MMR 多样性重排 + 配额约束（单分类 ≤40%，同一作者 ≤2 篇） ----
  const remaining = raw.slice().sort((a, b) => b.score - a.score);
  const selected = [];
  const catCount = new Map();
  const auCount = new Map();
  const maxPerCat = Math.max(1, Math.ceil(limit * 0.4));
  while (selected.length < limit && remaining.length) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i];
      const cat = c.feat.primary || 'other';
      if ((catCount.get(cat) || 0) >= maxPerCat) continue;
      const au = (c.feat.au || [])[0];
      if (au && (auCount.get(au) || 0) >= 2) continue;
      const val = 0.85 * c.score - 0.15 * c.maxSimilarity;
      if (val > bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const pick = remaining.splice(bestIdx, 1)[0];
    selected.push(pick);
    for (const candidate of remaining) {
      const similarity = mixedSimilarity(candidate.feat.terms, pick.termMap, candidate.feat.c || [], pick.conceptMap);
      candidate.maxSimilarity = Math.max(candidate.maxSimilarity, similarity);
    }
    const cat = pick.feat.primary || 'other';
    catCount.set(cat, (catCount.get(cat) || 0) + 1);
    const au = (pick.feat.au || [])[0];
    if (au) auCount.set(au, (auCount.get(au) || 0) + 1);
  }

  // ---- 探索位：用「高新鲜度、低相关度」的剩余候选替换尾部 ε 比例（不突破分类配额） ----
  const exploreCount = Math.min(Math.floor(limit * profile.exploreRatio), remaining.length, Math.floor(selected.length / 3));
  if (exploreCount > 0 && selected.length) {
    const sortedRel = selected.map((x) => x.dims.rel).sort((a, b) => a - b);
    const medianRel = sortedRel[Math.floor(sortedRel.length / 2)] ?? 0;
    const explorePool = remaining
      .filter((x) => x.dims.rel < medianRel)
      .sort((a, b) => (b.dims.fresh * 0.6 + b.dims.hot * 0.4) - (a.dims.fresh * 0.6 + a.dims.hot * 0.4));
    const catNow = new Map(catCount);
    const auNow = new Map(auCount);
    let replaced = 0;
    for (const cand of explorePool) {
      if (replaced >= exploreCount) break;
      const idx = selected.length - 1 - replaced;
      if (idx < 0) break;
      const oldCat = selected[idx].feat.primary || 'other';
      const newCat = cand.feat.primary || 'other';
      const oldAuthor = selected[idx].feat.au[0];
      const newAuthor = cand.feat.au[0];
      if (newAuthor && newAuthor !== oldAuthor && (auNow.get(newAuthor) || 0) >= 2) continue;
      const afterNew = (catNow.get(newCat) || 0) + (newCat === oldCat ? 0 : 1);
      if (newCat !== oldCat && afterNew > maxPerCat) continue; // 保持单分类 ≤40% 配额
      if (newCat !== oldCat) {
        catNow.set(oldCat, Math.max(0, (catNow.get(oldCat) || 0) - 1));
        catNow.set(newCat, afterNew);
      }
      if (newAuthor !== oldAuthor) {
        if (oldAuthor) auNow.set(oldAuthor, Math.max(0, (auNow.get(oldAuthor) || 0) - 1));
        if (newAuthor) auNow.set(newAuthor, (auNow.get(newAuthor) || 0) + 1);
      }
      selected[idx] = { ...cand, isExplore: true };
      replaced += 1;
    }
  }

  // ---- 推荐理由 ----
  const picked = selected.map((s) => ({ paper: s.p, feat: s.feat, item: decorate(s, profile) }));
  return finalize(picked);
}

function decorate(s, profile) {
  const p = s.p;
  const feat = s.feat;
  const reasons = [];
  if (s.isExplore) reasons.push('探索发现 · 帮你看看新方向');
  const keywords = (feat.terms || []).filter(([term]) => profile.lexical?.has(term))
    .sort((a, b) => profile.lexical.get(b[0]) - profile.lexical.get(a[0])).slice(0, 2).map(([term]) => term);
  if (keywords.length) reasons.push('匹配关键词：' + keywords.join('、'));
  const matched = (feat.c || [])
    .filter(([label]) => (profile.cShare.get(label) || 0) > 0)
    .sort((a, b) => (profile.cShare.get(b[0]) || 0) - (profile.cShare.get(a[0]) || 0))
    .slice(0, 2)
    .map(([label]) => label);
  if (matched.length) reasons.push('匹配主题：' + matched.join('、'));
  let best = null;
  let bestSim = 0.32;
  for (const rp of profile.recent || []) {
    const sim = pairSim(feat.c || [], rp.map);
    if (sim > bestSim) {
      bestSim = sim;
      best = rp;
    }
  }
  if (best && reasons.length < 2) {
    reasons.push((best.fav ? '因为收藏了 «' : '因为看过 «') + String(best.title || '').slice(0, 22) + '…»');
  }
  if (!reasons.length) reasons.push('根据你的阅读兴趣挑选');
  return { ...p, reasons: reasons.slice(0, 2), explore: !!s.isExplore };
}
