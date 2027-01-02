// arXiv 论文速览核心服务层（纯 Node 模块：Electron 主进程与本地预览服务器共用）
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import * as recommender from './recommend.js';
import * as cacheMod from './cache.js';
import * as pwcMod from './pwc.js';
import * as catalogMod from './catalog.js';
import { openStorage } from './storage.js';
import * as research from './research.js';
import * as attachMod from './attach.js';
import * as fulltextMod from './fulltext.js';
import { createSemanticService } from './semantic.js';
import { createAgentRuntime } from './agent/runtime.js';
import { fetchFeedPages, mergeFeedPapers } from './feed-sync.js';

const API_URL = 'https://export.arxiv.org/api/query';
const UA = 'Ariadne/0.1 (academic research; contact: you@example.com)';
const MIN_API_INTERVAL = 3000;
const HOT_TERMS = ['large language model', 'llm', 'agent', 'agents', 'diffusion', 'multimodal',
  'reasoning', 'retrieval-augmented', 'rag', 'transformer', 'vision-language', 'alignment',
  'benchmark', 'reinforcement learning', 'world model', 'mixture-of-experts', 'moe', 'robot'];
const TAG_TERMS = [['LLM', /\bllms?\b|large language model/i], ['Agent', /\bagents?\b|agentic/i],
  ['Diffusion', /\bdiffusion\b/i], ['Multimodal', /\bmultimodal|multi-modal/i], ['RAG', /\brag\b|retrieval-augmented/i],
  ['Transformer', /\btransformer/i], ['Alignment', /\balign(ment)?\b|\brlhf\b/i], ['Benchmark', /\bbenchmark/i],
  ['Dataset', /\bdataset/i], ['RL', /\breinforcement learning\b/i], ['Vision-Language', /vision-language/i],
  ['Federated', /federated/i], ['Graph', /\bgraph neural|\bgnns?\b/i], ['Reasoning', /\breasoning\b/i],
  ['Code', /\bcode generation|code llm/i], ['Robotics', /\brobot/i]];
const STOPWORDS = new Set(('the a an and or of to in for on with by from as at is are was were be been we our this that these those their its it can may will using use used based via towards toward into over under between not no more most than then also such which who whom whose what when where while have has had do does did done but if so about across among through per each other others new novel proposed propose present paper work study results approach method model models task tasks data set sets large scale deep neural network networks learning algorithm algorithms framework system systems problem we show demonstrate introduce develop design method methods performance evaluation experiments experimental improve improves improvement achieves achieve outperforms outperform state-of-the-art existing prior recent significant highly effective efficient').split(' '));

// ---------------------------------------------------------------- 目录数据
// 内置研究领域；动态关键词领域与自定义领域见 getTaxonomy / resolveArea
const AREAS = [
  { id: 'llm', name: '大语言模型', query: 'all:"large language model"' },
  { id: 'cv', name: '计算机视觉', query: 'cat:cs.CV' },
  { id: 'diffusion', name: '扩散模型', query: 'abs:diffusion' },
  { id: 'vit', name: '视觉 Transformer', query: 'abs:"vision transformer"' },
  { id: 'multimodal', name: '多模态', query: 'abs:multimodal' },
  { id: 'rl', name: '强化学习', query: 'abs:"reinforcement learning"' },
  { id: 'nas', name: '神经架构搜索', query: 'abs:"neural architecture search"' },
  { id: 'fl', name: '联邦学习', query: 'abs:"federated learning"' },
  { id: 'gnn', name: '图神经网络', query: 'abs:"graph neural network"' },
  { id: 'aisafety', name: 'AI 安全', query: 'abs:"ai safety" OR abs:"ai alignment"' },
  { id: 'robotics', name: '机器人', query: 'cat:cs.RO' },
  { id: 'qml', name: '量子机器学习', query: 'abs:"quantum machine learning"' },
  { id: 'speech', name: '语音与音频', query: 'all:speech OR all:audio' },
  { id: '3d', name: '3D 视觉', query: 'all:"3d" OR all:"point cloud"' },
  { id: 'timeseries', name: '时间序列', query: 'all:"time series"' },
  { id: 'recsys', name: '推荐系统', query: 'all:"recommender system" OR all:"recommendation"' },
  { id: 'ir', name: '信息检索', query: 'all:"information retrieval"' },
  { id: 'agents', name: '智能体', query: 'all:agent OR all:"multi-agent"' },
  { id: 'code', name: '代码智能', query: 'all:"code generation" OR all:programming' },
  { id: 'efficiency', name: '模型效率', query: 'all:quantization OR all:pruning OR all:"knowledge distillation"' },
  { id: 'medical', name: '医学影像', query: 'all:"medical imaging" OR all:clinical' },
  { id: 'a4science', name: 'AI for Science', query: 'all:"ai for science" OR all:"scientific discovery"' },
  { id: 'embodied', name: '具身智能', query: 'abs:"embodied"' },
  { id: 'autonomous', name: '自动驾驶', query: 'all:"autonomous driving"' },
  { id: 'video', name: '视频生成', query: 'all:"video generation"' },
  { id: 'causal', name: '因果推断', query: 'all:causal' },
  { id: 'privacy', name: '隐私与可信', query: 'all:"differential privacy" OR all:privacy' },
];
// 内置已覆盖的概念（关键词动态领域会跳过这些，避免重复）
const BUILTIN_CONCEPTS = new Set(['LLM', 'Computer Vision', 'Diffusion', 'Transformer', 'Multimodal', 'Reinforcement Learning',
  'Federated Learning', 'Graph Neural Networks', 'AI Safety', 'Alignment', 'Robotics', 'Quantum', 'Speech', '3D Vision',
  'Time Series', 'Code Generation', 'Efficiency', 'Medical']);
const CONFERENCES = [
  { id: 'aaai', name: 'AAAI', query: 'co:AAAI' },
  { id: 'neurips', name: 'NeurIPS', query: 'co:NeurIPS OR co:"Neural Information Processing"' },
  { id: 'icml', name: 'ICML', query: 'co:ICML OR co:"International Conference on Machine Learning"' },
  { id: 'iclr', name: 'ICLR', query: 'co:ICLR OR co:"Learning Representations"' },
  { id: 'cvpr', name: 'CVPR', query: 'co:CVPR OR co:"Computer Vision and Pattern Recognition"' },
  { id: 'iccv', name: 'ICCV', query: 'co:ICCV OR co:"International Conference on Computer Vision"' },
  { id: 'eccv', name: 'ECCV', query: 'co:ECCV OR co:"European Conference on Computer Vision"' },
  { id: 'wacv', name: 'WACV', query: 'co:WACV' },
  { id: 'bmvc', name: 'BMVC', query: 'co:BMVC' },
  { id: 'accv', name: 'ACCV', query: 'co:ACCV' },
  { id: 'miccai', name: 'MICCAI', query: 'co:MICCAI' },
  { id: 'acl', name: 'ACL', query: 'co:ACL OR co:"Association for Computational Linguistics"' },
  { id: 'emnlp', name: 'EMNLP', query: 'co:EMNLP' },
  { id: 'naacl', name: 'NAACL', query: 'co:NAACL' },
  { id: 'eacl', name: 'EACL', query: 'co:EACL' },
  { id: 'coling', name: 'COLING', query: 'co:COLING' },
  { id: 'aistats', name: 'AISTATS', query: 'co:AISTATS' },
  { id: 'uai', name: 'UAI', query: 'co:UAI' },
  { id: 'colt', name: 'COLT', query: 'co:COLT' },
  { id: 'alt', name: 'ALT', query: 'co:ALT OR co:"Algorithmic Learning Theory"' },
  { id: 'ijcai', name: 'IJCAI', query: 'co:IJCAI' },
  { id: 'kdd', name: 'KDD', query: 'co:KDD OR co:"Knowledge Discovery and Data Mining"' },
  { id: 'www', name: 'WWW / TheWebConf', query: 'co:WWW OR co:"The Web Conference"' },
  { id: 'sigir', name: 'SIGIR', query: 'co:SIGIR' },
  { id: 'wsdm', name: 'WSDM', query: 'co:WSDM' },
  { id: 'cikm', name: 'CIKM', query: 'co:CIKM' },
  { id: 'recsys', name: 'RecSys', query: 'co:RecSys OR co:"Recommender Systems"' },
  { id: 'icra', name: 'ICRA', query: 'co:ICRA OR co:"Robotics and Automation"' },
  { id: 'iros', name: 'IROS', query: 'co:IROS OR co:"Intelligent Robots and Systems"' },
  { id: 'corl', name: 'CoRL', query: 'co:CoRL OR co:"Conference on Robot Learning"' },
  { id: 'rss', name: 'RSS', query: 'co:"Robotics: Science and Systems"' },
  { id: 'aamas', name: 'AAMAS', query: 'co:AAMAS' },
  { id: 'hri', name: 'HRI', query: 'co:HRI OR co:"Human-Robot Interaction"' },
  { id: 'interspeech', name: 'INTERSPEECH', query: 'co:INTERSPEECH OR co:Interspeech' },
  { id: 'icassp', name: 'ICASSP', query: 'co:ICASSP' },
  { id: 'mlsys', name: 'MLSys', query: 'co:MLSys' },
];
const JOURNALS = [
  { id: 'jmlr', name: 'JMLR', query: 'jr:JMLR OR co:JMLR' },
  { id: 'tpami', name: 'TPAMI', query: 'jr:TPAMI OR co:TPAMI OR co:"Pattern Analysis and Machine Intelligence"' },
  { id: 'ijcv', name: 'IJCV', query: 'jr:IJCV OR co:IJCV OR co:"International Journal of Computer Vision"' },
  { id: 'tmlr', name: 'TMLR', query: 'jr:TMLR OR co:TMLR' },
  { id: 'tacl', name: 'TACL', query: 'jr:TACL OR co:TACL' },
  { id: 'tnnls', name: 'IEEE TNNLS', query: 'jr:TNNLS OR co:TNNLS' },
  { id: 'tip', name: 'IEEE TIP', query: 'jr:TIP OR co:TIP' },
  { id: 'jair', name: 'JAIR', query: 'jr:JAIR OR co:JAIR' },
  { id: 'nmi', name: 'Nature Machine Intelligence', query: 'jr:"Nature Machine Intelligence" OR co:"Nature Machine Intelligence"' },
  { id: 'scirobotics', name: 'Science Robotics', query: 'jr:"Science Robotics" OR co:"Science Robotics"' },
  { id: 'patrec', name: 'Pattern Recognition', query: 'jr:"Pattern Recognition" OR co:"Pattern Recognition"' },
  { id: 'aij', name: 'Artificial Intelligence', query: 'jr:"Artificial Intelligence" OR co:"Artificial Intelligence"' },
];
const AUTHORS = [
  { id: 'hinton', name: 'Geoffrey Hinton', query: 'au:"Hinton, Geoffrey"' },
  { id: 'lecun', name: 'Yann LeCun', query: 'au:"LeCun, Yann"' },
  { id: 'bengio', name: 'Yoshua Bengio', query: 'au:"Bengio, Yoshua"' },
  { id: 'scholkopf', name: 'Bernhard Schölkopf', query: 'au:"Schölkopf, Bernhard"' },
  { id: 'manning', name: 'Christopher Manning', query: 'au:"Manning, Christopher"' },
  { id: 'schulman', name: 'John Schulman', query: 'au:"Schulman, John"' },
  { id: 'feifei', name: 'Fei-Fei Li', query: 'au:"Li, Fei-Fei"' },
  { id: 'ilya', name: 'Ilya Sutskever', query: 'au:"Sutskever, Ilya"' },
  { id: 'jordan', name: 'Michael I. Jordan', query: 'au:"Jordan, Michael"' },
  { id: 'tenenbaum', name: 'Josh Tenenbaum', query: 'au:"Tenenbaum, Joshua"' },
  { id: 'liang', name: 'Percy Liang', query: 'au:"Liang, Percy"' },
  { id: 'finn', name: 'Chelsea Finn', query: 'au:"Finn, Chelsea"' },
];
const BUILTIN_AUTHOR_NAMES = new Set(AUTHORS.map((a) => a.name.toLowerCase()));
const RANDOM_CATS = ['cs.AI', 'cs.CL', 'cs.CV', 'cs.LG', 'cs.RO', 'cs.NE', 'stat.ML', 'cs.MA'];
const FIELD_PREFIX = { all: 'all', title: 'ti', abstract: 'abs', author: 'au' };
const VALID_SORT = new Set(['relevance', 'submittedDate', 'lastUpdatedDate']);

// ---------------------------------------------------------------- 状态
let dataDir = '';
let storage = null;
let semantic = null;
let agent = null;
let store = { favorites: {}, folders: {}, history: [], downloads: {}, settings: {}, custom: { areas: [], authors: [] } };
const state = { lastApi: 0, queue: [], downloading: false, progress: {}, insightCache: null };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- 持久化
function loadStore() {
  const raw = storage.readStore();
  store = {
    favorites: raw.favorites || {},
    folders: raw.folders && typeof raw.folders === 'object' && !Array.isArray(raw.folders) ? raw.folders : {},
    history: Array.isArray(raw.history) ? raw.history : [],
    downloads: raw.downloads || {},
    settings: raw.settings && typeof raw.settings === 'object' ? raw.settings : {},
    recommend: raw.recommend && typeof raw.recommend === 'object' ? raw.recommend : {},
    custom: raw.custom && typeof raw.custom === 'object' ? { areas: Array.isArray(raw.custom.areas) ? raw.custom.areas : [], authors: Array.isArray(raw.custom.authors) ? raw.custom.authors : [] } : { areas: [], authors: [] },
  };
}
function saveStore() {
  try {
    storage.writeStore(store);
  } catch (error) {
    loadStore();
    throw error;
  }
}

export function init(dir) {
  if (agent) { try { agent.dispose(); } catch { /* ignore */ } agent = null; }
  if (semantic) { semantic.dispose(); semantic = null; }
  if (storage) cacheMod.flushNow();
  dataDir = dir;
  fs.mkdirSync(dataDir, { recursive: true });
  storage = openStorage(dataDir);
  // 语义检索：本地嵌入 + SQLite 向量库 + 混合检索（默认关闭；不可用时自动退回 BM25）
  semantic = createSemanticService({ storage, dataDir, fulltextCacheDir: path.join(dataDir, 'fulltext') });
  // 研究全文：arXiv PDF 下载 → 缓存到 data/fulltext → 按页解析文本；失败由研究任务回退摘要证据
  const fullTextLoader = fulltextMod.createFullTextLoader({
    cacheDir: path.join(dataDir, 'fulltext'),
    fetchPdf: async (paper) => {
      const url = paper.pdf_url || `https://arxiv.org/pdf/${encodeURIComponent(paper.arxiv_id)}`;
      let res;
      try { res = await httpGet(url, 60000); }
      catch (error) { throw new Error(`下载 PDF 失败：${error?.message || '网络异常'}`); }
      if (!res.ok) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        throw new Error(`下载 PDF 失败：HTTP ${res.status}`);
      }
      if (Number(res.headers.get('content-length')) > 40 * 1024 * 1024) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        throw new Error('PDF 超过 40MB 限制');
      }
      let bytes;
      try { bytes = new Uint8Array(await res.arrayBuffer()); }
      catch (error) { throw new Error(`下载 PDF 失败：${error?.message || '读取响应中断'}`); }
      if (bytes.length > 40 * 1024 * 1024) throw new Error('PDF 超过 40MB 限制');
      if (bytes.length < 5 || new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) {
        throw new Error('下载内容不是有效的 PDF');
      }
      return Buffer.from(bytes);
    },
  });
  // 研究助手与知识 Agent 共用的检索/取证能力（arXiv 检索、本地混合召回、全文加载、片段取证）
  const searchForResearch = async (query, source) => {
    // arXiv 渠道按提交时间倒序拉取最新匹配论文，再由大模型做语义筛选；关闭本地模糊重排以保留时间顺序
    if (source === 'arxiv') return (await search({ query, field: 'all', max: 12, sortBy: 'submittedDate', fuzzy: false, priority: 'normal' })).items;
    cacheMod.flushNow();
    const base = storage.searchResearchPapers(query, 20);
    // 本地库候选：BM25 与摘要向量 Top20 做 RRF 融合；语义检索关闭时退回纯 BM25
    return semantic ? semantic.hybridPaperSearch(query, base, 12) : base.slice(0, 12);
  };
  const getPapersForResearch = (ids) => {
    cacheMod.flushNow();
    return (Array.isArray(ids) ? ids : []).map((id) => cacheMod.getPaper(id)).filter(Boolean);
  };
  const loadFullTextForResearch = (paper) => (fullTextOverride ? fullTextOverride(paper) : fullTextLoader(paper));
  const pickPassagesForResearch = (ctx) => (semantic ? semantic.pickPassages(ctx) : null);
  research.initResearch({ db: storage, postJson, search: searchForResearch, getPapers: getPapersForResearch,
    loadFullText: loadFullTextForResearch, pickPassages: pickPassagesForResearch });
  // 知识 Agent（LangGraph）：开放式路由 + 嵌套子图 + HITL + 长期记忆 + 哈希链审计
  agent = createAgentRuntime({
    storage,
    postJson,
    fulltextCacheDir: path.join(dataDir, 'fulltext'),
    resolveModel: () => research.getResearchModelConfig(),
    search: searchForResearch,
    getPapers: getPapersForResearch,
    loadFullText: loadFullTextForResearch,
    pickPassages: pickPassagesForResearch,
    searchLocal: async (query, limit = 8) => {
      cacheMod.flushNow();
      const max = Math.max(1, Math.min(Number(limit) || 8, 20));
      const base = storage.searchResearchPapers(query, 20);
      const list = semantic ? await semantic.hybridPaperSearch(query, base, 12) : base.slice(0, 12);
      const byId = new Map(list.map((paper) => [paper.arxiv_id || paper.id, paper]));
      // FTS/向量覆盖不足时，用标题-作者-摘要子串匹配兜底（中文问题、长问句更稳）
      if (byId.size < max) {
        const terms = String(query || '').toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean).slice(0, 8);
        if (terms.length) {
          for (const paper of cacheMod.listPapers()) {
            const id = paper.arxiv_id || paper.id;
            if (!id || byId.has(id)) continue;
            const haystack = `${paper.title || ''} ${(paper.authors || []).join(' ')} ${paper.abstract || ''}`.toLowerCase();
            if (terms.every((term) => haystack.includes(term))) {
              byId.set(id, paper);
              if (byId.size >= max) break;
            }
          }
        }
      }
      return [...byId.values()].slice(0, max);
    },
  });
  loadStore();
  // 推荐模块：初始化共现图（从已保存的论文特征重建）
  recommender.initRecommend({
    getStore: () => store,
    save: () => saveStore(),
    recall: (terms, ids, limit) => {
      cacheMod.flushNow();
      return storage.recall(terms, ids, limit);
    },
  });
  // 两级缓存/本地库：L1 内存 + L2 SQLite；只有显式更新才联网。
  cacheMod.initCache({ dataDir, getSettings: () => store.settings || {} });
  // Papers with Code 数据源：复用核心多线路 httpGet（系统/环境代理/直连）
  pwcMod.initPwc({ httpGet: (url, timeoutMs) => httpGet(url, timeoutMs), getSettings: () => store.settings || {} });
  // Papers with Code 目录快照（方法库 / 任务库 / 会议 / Trending）：只读本地文件，显式同步才联网
  catalogMod.initCatalog({ dataDir, getSettings: () => store.settings || {} });
  // 从持久化状态恢复未完成队列。
  for (const rec of Object.values(store.downloads)) {
    if (rec && (rec.status === 'downloading' || rec.status === 'queued')) {
      rec.status = 'queued';
      if (!state.queue.some((job) => job.id === rec.id)) state.queue.push(rec);
    }
  }
  processDownloads();
  // 已开启语义检索时：后台预热已缓存模型并增量补齐索引（不阻塞启动）
  semantic?.init();
}

// ---------------------------------------------------------------- 网络（系统代理 / 环境代理 / 直连 多线路自动回退）
// 1) Electron 主进程用 session.resolveProxy 探测系统代理（Clash/v2ray 等）→ setNetworkProxy(url)
// 2) 未探测到系统代理时回退环境变量 HTTPS_PROXY / HTTP_PROXY
// 3) 请求按「系统代理 → 环境代理 → 直连」顺序尝试，某线路建连失败自动切换下一条（同一次请求内）
// 4) Agent / ProxyAgent / undici.fetch 复用单例（长连接复用）；必须用 undici 版本的 fetch 配套 ProxyAgent
let configuredProxy = '';
export function setNetworkProxy(proxy) {
  configuredProxy = String(proxy || '').trim();
}
function envProxy() {
  return process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';
}
function maskProxy(p) {
  try {
    const u = new URL(p);
    if (u.username || u.password) { u.username = '***'; u.password = ''; }
    return u.toString().replace(/\/$/, '');
  } catch {
    return p;
  }
}
function routeList() {
  const routes = [];
  if (configuredProxy) routes.push(configuredProxy);
  const ep = envProxy();
  if (ep && ep !== configuredProxy) routes.push(ep);
  routes.push(''); // 直连兜底
  return routes;
}
function routeLabel(route) {
  if (!route) return '直连';
  try {
    const u = new URL(route);
    return `代理 ${u.host}`;
  } catch {
    return '代理';
  }
}
export function getNetworkInfo() {
  return {
    configuredProxy: configuredProxy ? maskProxy(configuredProxy) : '',
    envProxy: envProxy() ? maskProxy(envProxy()) : '',
    routes: routeList().map(routeLabel),
    connectTimeoutMs: CONNECT_TIMEOUT,
  };
}

const CONNECT_TIMEOUT = 15000; // TCP/TLS 建连超时（undici 默认 10s 偏短，国内直连/代理握手易误杀）
const undiciState = { mod: null, directAgent: null, directFetch: null, agents: new Map() };
async function getUndici() {
  if (!undiciState.mod) undiciState.mod = await import('undici');
  return undiciState.mod;
}

// 网络异常归一成可读中文原因（保留底层 code 便于排查）
function netError(err) {
  const code = String(err?.code || err?.cause?.code || '');
  const msg = String(err?.message || err || '');
  let text = msg || '网络异常';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') text = '域名解析失败（请检查网络或代理）';
  else if (code === 'ECONNREFUSED') text = '连接被拒绝（检查代理是否启动）';
  else if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') text = '连接超时（请检查网络或代理/VPN）';
  else if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || /other side closed|socket/i.test(msg)) text = '连接被重置';
  else if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT' || /aborted|timeout/i.test(msg)) text = '请求超时（arXiv 响应过慢）';
  const e = new Error(text);
  e.cause = err;
  return e;
}

async function fetchOnRoute(url, route, timeoutMs, request = {}) {
  const u = await getUndici();
  const init = { ...request, headers: { 'User-Agent': UA, Accept: '*/*', ...(request.headers || {}) }, signal: request.signal || AbortSignal.timeout(timeoutMs) };
  if (route) {
    let agent = undiciState.agents.get(route);
    if (!agent) {
      agent = new u.ProxyAgent({ uri: route, connect: { timeout: CONNECT_TIMEOUT } });
      undiciState.agents.set(route, agent);
    }
    return u.fetch(url, { ...init, dispatcher: agent });
  }
  if (!undiciState.directAgent) {
    undiciState.directAgent = new u.Agent({ connect: { timeout: CONNECT_TIMEOUT } });
    undiciState.directFetch = u.fetch;
  }
  return undiciState.directFetch(url, { ...init, dispatcher: undiciState.directAgent });
}

export async function postJson(url, body, headers = {}, signal) {
  const host = new URL(url).hostname;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  // 模型 POST 可能已产生费用，失败由用户重试，避免自动重发。
  return fetchOnRoute(url, local ? '' : routeList()[0], 120000, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal,
  });
}

// 测试用：替换统一网络出口（离线测试 mock arXiv / 代理失败）
let httpGetOverride = null;
export function setFetcherForTest(fn) {
  httpGetOverride = typeof fn === 'function' ? fn : null;
}

// 测试用：替换研究全文加载（避免测试访问 arXiv 下载 PDF）
let fullTextOverride = null;
export function setFullTextForTest(fn) {
  fullTextOverride = typeof fn === 'function' ? fn : null;
}

// 统一网络出口：按线路顺序尝试，建连失败自动切换下一条；全部失败时把尝试过的线路附在错误上
// deadline：本次请求的截止时间（跨线路/重试共享），避免代理卡住时长时间等待
async function httpGet(url, timeoutMs = 120000, deadline = Date.now() + timeoutMs) {
  if (httpGetOverride) return httpGetOverride(url, timeoutMs);
  const routes = routeList();
  const tried = [];
  let lastErr = null;
  for (let i = 0; i < routes.length; i++) {
    const remaining = deadline - Date.now();
    if (remaining <= 3000) break;
    const route = routes[i];
    tried.push(routeLabel(route));
    try {
      return await fetchOnRoute(url, route, Math.min(timeoutMs, remaining));
    } catch (err) {
      lastErr = netError(err);
      lastErr.tried = tried.slice();
      if (i < routes.length - 1 && deadline - Date.now() > 5000) continue; // 当前线路不可用 → 换下一条
      break;
    }
  }
  const e = lastErr || netError(new Error('连接超时（请检查网络或代理/VPN）'));
  e.tried = tried;
  throw e;
}

// ---------------------------------------------------------------- Atom 解析
const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, trimValues: true, parseTagValue: false });

export function parseAtom(xml) {
  let doc;
  try { doc = xmlParser.parse(xml); } catch { throw new Error('arXiv 返回内容无法解析'); }
  const feed = doc.feed || {};
  const total = Number(feed.totalResults) || 0;
  let entries = feed.entry || [];
  if (!Array.isArray(entries)) entries = [entries];
  const items = [];
  for (const e of entries) {
    const rawId = String(e.id || '');
    const m = rawId.match(/\/abs\/(.+?)(?:v\d+)?$/);
    if (!m) continue;
    const base = m[1];
    let links = e.link || [];
    if (!Array.isArray(links)) links = [links];
    const absUrl = links.find((l) => l && l['@_rel'] === 'alternate')?.['@_href'] || `https://arxiv.org/abs/${base}`;
    const pdfUrl = links.find((l) => l && l['@_title'] === 'pdf')?.['@_href'] || `https://arxiv.org/pdf/${base}`;
    let authors = e.author || [];
    if (!Array.isArray(authors)) authors = [authors];
    let cats = e.category || [];
    if (!Array.isArray(cats)) cats = [cats];
    const prim = (e.primary_category && e.primary_category['@_term']) || (cats[0] && cats[0]['@_term']) || '';
    const paper = {
      arxiv_id: base,
      title: clean(e.title),
      authors: authors.map((a) => clean(a && a.name)).filter(Boolean),
      abstract: clean(e.summary),
      primary_category: prim,
      categories: cats.map((c) => c && c['@_term']).filter(Boolean),
      published: String(e.published || ''), updated: String(e.updated || ''),
      abs_url: absUrl, pdf_url: pdfUrl,
      comment: clean(e.comment),
      journal_ref: clean(e.journal_ref || e['arxiv:journal_ref']),
    };
    // 来源/会议、年份、报告类型（Oral / Spotlight / Poster）从 remark / journal-ref 中解析
    const vi = extractVenueInfo(paper);
    paper.venue = vi.venue;
    paper.venue_id = vi.venue_id;
    paper.venue_kind = vi.venue_kind;
    paper.venue_year = vi.venue_year;
    paper.report_type = vi.report_type;
    paper.tldr = makeTldr(paper.abstract);
    paper.tags = makeTags(paper);
    paper.keywords = makeKeywords(paper);
    items.push(paper);
  }
  return { total, items };
}

function makeTldr(abstract) {
  const sents = String(abstract || '').split(/(?<=[.!?])\s+(?=[A-Z(])/).map((s) => s.trim()).filter((s) => s.length > 15);
  if (!sents.length) return { problem: '', approach: '', outcome: '' };
  const cut = (s) => (s.length > 200 ? s.slice(0, 197).trimEnd() + '…' : s);
  const problem = sents[0];
  const approach = sents.find((s, i) => i > 0 && /(we\s+(propose|present|introduce|develop|design|describe|formulate)|this (paper|work|study)|we\s+(show|investigate|explore))/i.test(s)) || '';
  const outcome = sents.find((s) => s !== problem && s !== approach && /(experiments?|results?|outperform|achiev|improv|reveal|demonstrat|evaluation)/i.test(s)) || '';
  return { problem: cut(problem), approach: cut(approach), outcome: cut(outcome) };
}

function makeTags(p) {
  const text = `${p.title} ${p.abstract}`;
  const tags = [];
  for (const [label, re] of TAG_TERMS) if (re.test(text) && !tags.includes(label)) tags.push(label);
  return tags.slice(0, 4);
}

// ---------------------------------------------------------------- 来源 / 会议 / 报告类型解析
// 从内置会议/期刊目录的检索式（co:/jr: 别名）生成别名匹配表，用于从 comment / journal_ref 识别来源
const VENUE_ALIASES = (() => {
  const list = [];
  const add = (item, kind, extra = []) => {
    const names = new Set([item.name, ...extra]);
    const re = /(?:co|jr):(?:"([^"]+)"|([A-Za-z0-9.+-]+))/g;
    let m;
    while ((m = re.exec(item.query || ''))) {
      const alias = (m[1] || m[2] || '').trim();
      if (alias) names.add(alias);
    }
    list.push({ id: item.id, name: item.name, kind, aliases: [...names].filter((a) => a && a.length >= 2) });
  };
  for (const c of CONFERENCES) add(c, 'conference');
  for (const j of JOURNALS) add(j, 'journal');
  return list;
})();

function detectReportType(text) {
  const s = String(text || '');
  if (/\boral\b/i.test(s)) return 'Oral';
  if (/\bspotlight\b/i.test(s) || /\bhighlight\b/i.test(s)) return 'Spotlight';
  if (/\bposter\b/i.test(s)) return 'Poster';
  return '';
}

function matchVenueAlias(text, alias) {
  if (!text || !alias) return null;
  const esc = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 短别名（≤3 个字符，如 ACL / KDD / HRI）区分大小写，避免误匹配普通英文词
  const flags = alias.length <= 3 ? '' : 'i';
  const re = new RegExp(`(?:^|[^A-Za-z0-9])(${esc})(?![A-Za-z0-9])`, flags);
  const m = re.exec(text);
  if (!m) return null;
  const tail = text.slice(m.index, m.index + m[0].length + 18);
  const ym = tail.match(/\b(20\d{2}|19\d{2})\b|['’](\d{2})\b/);
  const year = ym ? (ym[1] || `20${ym[2]}`) : '';
  return { year };
}

// 输入论文对象（含 comment / journal_ref），返回 { venue, venue_id, venue_kind, venue_year, report_type }
export function extractVenueInfo(p = {}) {
  const comment = clean(p.comment || '');
  const journalRef = clean(p.journal_ref || p.journalRef || '');
  let hit = null;
  for (const src of [journalRef, comment]) {
    if (!src || hit) continue;
    for (const v of VENUE_ALIASES) {
      for (const alias of v.aliases) {
        const m = matchVenueAlias(src, alias);
        if (m) { hit = { ...v, year: m.year }; break; }
      }
      if (hit) break;
    }
  }
  const hay = `${journalRef} ${comment}`.trim();
  const reportType = detectReportType(hay);
  if (!hit) {
    return { venue: 'arXiv', venue_id: '', venue_kind: 'preprint', venue_year: '', report_type: reportType, comment, journal_ref: journalRef };
  }
  const year = hit.year || (hay.match(/\b(20\d{2})\b/)?.[1] || '');
  return { venue: hit.name, venue_id: hit.id, venue_kind: hit.kind, venue_year: year, report_type: reportType, comment, journal_ref: journalRef };
}

// 关键词：现有标签 + 概念词表抽取结果（去重、最多 6 个），供卡片「关键词」点击检索
function makeKeywords(p) {
  const list = [];
  const push = (x) => {
    const s = clean(x);
    if (!s || s.length > 40) return;
    if (list.some((y) => y.toLowerCase() === s.toLowerCase())) return;
    list.push(s);
  };
  for (const t of p.tags || []) push(t);
  try {
    for (const [label] of recommender.extractConcepts({ title: p.title, abstract: p.abstract, tags: p.tags || [] })) push(label);
  } catch { /* ignore */ }
  return list.slice(0, 6);
}

// 兼容旧本地库：缺来源/关键词字段的论文在读取时补齐（旧数据没有 comment，来源记为 arXiv）
export function decoratePaper(p) {
  if (!p || typeof p !== 'object') return p;
  if (p.venue && p.venue_id !== undefined && p.report_type !== undefined && Array.isArray(p.keywords)) return p;
  const vi = extractVenueInfo(p);
  const keywords = Array.isArray(p.keywords) && p.keywords.length ? p.keywords : makeKeywords(p);
  return {
    ...p,
    comment: p.comment || vi.comment,
    journal_ref: p.journal_ref || vi.journal_ref,
    venue: p.venue || vi.venue,
    venue_id: p.venue_id !== undefined ? p.venue_id : vi.venue_id,
    venue_kind: p.venue_kind || vi.venue_kind,
    venue_year: p.venue_year !== undefined ? p.venue_year : vi.venue_year,
    report_type: p.report_type !== undefined ? p.report_type : vi.report_type,
    keywords,
  };
}
function decorateItems(items) {
  return (items || []).map(decoratePaper);
}

// ---------------------------------------------------------------- arXiv API（3 秒串行限速 + 重试 + 高低优先级队列）
// 高优先级=用户触发；低优先级=后台预取/刷新。串行与 3s 间隔保持不变，只在排队顺序上让用户请求插队。
const apiLanes = { high: [], low: [], running: false };

function scheduleApi(taskFn, priority = 'high') {
  return new Promise((resolve, reject) => {
    (priority === 'low' ? apiLanes.low : apiLanes.high).push({ taskFn, resolve, reject });
    pumpApi();
  });
}

async function pumpApi() {
  if (apiLanes.running) return;
  apiLanes.running = true;
  try {
    while (apiLanes.high.length || apiLanes.low.length) {
      const wait = state.lastApi + MIN_API_INTERVAL - Date.now();
      if (wait > 0) await sleep(wait); // 等待间隔期间用户请求可进入 high 并优先执行
      const item = apiLanes.high.shift() || apiLanes.low.shift();
      try {
        item.resolve(await item.taskFn());
      } catch (err) {
        item.reject(err);
      }
      state.lastApi = Date.now();
    }
  } finally {
    apiLanes.running = false;
  }
}

function apiFetch(query, max = 30, sortBy = 'submittedDate', sortOrder = 'descending', priority = 'high', start = 0) {
  if (!VALID_SORT.has(sortBy)) sortBy = 'submittedDate';
  return scheduleApi(() => doApiFetch(query, max, sortBy, sortOrder, start), priority);
}

async function doApiFetch(query, max, sortBy, sortOrder, start = 0) {
  const qs = new URLSearchParams({ search_query: query, start: String(start), max_results: String(Math.max(1, Math.min(Number(max) || 30, 100))), sortBy, sortOrder });
  const url = `${API_URL}?${qs.toString()}`;
  // 单次「更新」总预算：最多 3 次尝试 / 150s 内必须给出结果或失败原因，不再无上限等待
  const ATTEMPTS = 3;
  const DEADLINE_MS = 150000;
  const PER_REQUEST_TIMEOUT = 120000;
  const deadline = Date.now() + DEADLINE_MS;
  const triedRoutes = new Set();
  let lastErr = null;
  let stoppedByDeadline = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 5000) { stoppedByDeadline = true; break; }
    let res;
    try {
      res = await httpGet(url, Math.min(PER_REQUEST_TIMEOUT, remaining), deadline);
    } catch (err) {
      // 网络层错误（建连超时/连接重置/DNS/代理不可达）：记录尝试线路，退避后重试
      lastErr = err;
      for (const r of err?.tried || []) triedRoutes.add(r);
      const wait = 2500 * 2 ** attempt + Math.random() * 600;
      if (attempt < ATTEMPTS - 1 && Date.now() + wait + 8000 < deadline) await sleep(wait);
      continue;
    }
    if (res.status === 200) {
      try {
        return parseAtom(await res.text());
      } catch (err) {
        lastErr = netError(err);
        const wait = 2500 * 2 ** attempt + Math.random() * 600;
        if (attempt < ATTEMPTS - 1 && Date.now() + wait + 8000 < deadline) await sleep(wait);
        continue;
      }
    }
    if ([429, 500, 502, 503, 504].includes(res.status)) {
      const ra = Number(res.headers.get('retry-after'));
      lastErr = new Error(res.status === 429 ? 'arXiv API 限流（HTTP 429）' : `arXiv API 暂时不可用（HTTP ${res.status}）`);
      const wait = ra > 0 ? ra * 1000 : 4000 * 2 ** attempt + Math.random() * 800;
      if (attempt < ATTEMPTS - 1 && Date.now() + wait + 8000 < deadline) await sleep(wait);
      continue;
    }
    // 其余 4xx 为请求本身问题，重试无意义
    throw new Error(`arXiv API HTTP ${res.status}`);
  }
  const final = lastErr || new Error('arXiv API 请求失败');
  // 只在网络类错误上附加已尝试线路，便于判断是直连还是代理的问题
  if (!/^arXiv API/.test(final.message)) {
    const suffix = [];
    if (triedRoutes.size && !/已尝试/.test(final.message)) suffix.push(`已尝试：${[...triedRoutes].join('、')}`);
    if (stoppedByDeadline) suffix.push(`总耗时 ${Math.round(DEADLINE_MS / 1000)}s 已停止重试`);
    if (suffix.length) final.message = `${final.message}（${suffix.join('；')}）`;
  }
  throw final;
}

// ---------------------------------------------------------------- 模糊检索
function splitTerms(q) {
  return [...String(q || '').matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] || m[2] || '').trim()).filter(Boolean);
}
export function buildQuery(query, field = 'all') {
  const q = String(query || '').trim();
  if (/\b(cat|all|ti|au|abs|co|jr|rn|id)\s*:/i.test(q) || /\s+(AND|OR|ANDNOT)\s+/.test(q)) return q;
  if (field === 'category') {
    const cats = q.split(/[,\s]+/).filter(Boolean);
    return cats.map((c) => `cat:${c}`).join(' OR ') || 'cat:cs.AI';
  }
  const prefix = FIELD_PREFIX[field] || 'all';
  const terms = splitTerms(q);
  const qq = (t) => (t.includes(' ') ? `"${t}"` : t);
  if (terms.length === 1) return `${prefix}:${qq(terms[0])}`;
  return terms.map((t) => `${prefix}:${qq(t)}`).join(' AND ');
}

function fuzzyScore(query, p) {
  const words = (s) => (String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) || []);
  const title = String(p.title || '').toLowerCase(), abs = String(p.abstract || '').toLowerCase();
  const au = (p.authors || []).join(' ').toLowerCase();
  const tset = new Set(words(title)), aset = new Set(words(abs)), uset = new Set(words(au));
  const vocab = new Set([...tset, ...aset, ...uset, ...words((p.categories || []).join(' '))]);
  const per = [];
  for (const term of splitTerms(query)) {
    const ws = words(term);
    for (const t of (ws.length ? ws : [term.toLowerCase()])) {
      if (tset.has(t)) per.push(1);
      else if (title.includes(t)) per.push(0.92);
      else if (uset.has(t)) per.push(0.85);
      else if (aset.has(t)) per.push(0.78);
      else if (abs.includes(t)) per.push(0.72);
      else if (au.includes(t)) per.push(0.7);
      else {
        let best = 0;
        for (const w of vocab) {
          if (Math.abs(w.length - t.length) > Math.max(2, Math.floor(t.length / 3))) continue;
          const r = bigramSim(t, w);
          if (r > best) best = r;
        }
        per.push(best >= 0.75 ? 0.62 * best : 0);
      }
    }
  }
  return per.length ? Math.round((per.reduce((a, b) => a + b, 0) / per.length) * 1000) / 1000 : 0;
}
function bigramSim(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const ga = grams(a), gb = grams(b);
  let inter = 0;
  for (const [g, c] of ga) inter += Math.min(c, gb.get(g) || 0);
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

export async function search({ query, field = 'all', sortBy = 'relevance', max = 30, fuzzy = true, rangeDays = 0, force = false, priority = 'high' } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('请输入检索词');
  const limit = Math.max(1, Math.min(Number(max) || 30, 100));
  const days = Math.max(0, Number(rangeDays) || 0);
  const sort = VALID_SORT.has(sortBy) ? sortBy : 'relevance';
  // 池化：缓存键不含 max —— 一次拉 100 条入池，条数与模糊打分排序在本地切片（改条数不再重新请求）
  const qNorm = q.toLowerCase().replace(/\s+/g, ' ').normalize('NFC');
  const key = `pool:v1:search:q=${hashStr(qNorm)}:field=${field}:sort=${sort}:range=${days}:fuzzy=${fuzzy ? 1 : 0}`;
  const load = async (prio) => {
    const qExpr = withRange(buildQuery(q, field), days);
    let res = await apiFetch(qExpr, 100, sort, 'descending', prio);
    let usedExpr = qExpr;
    // 零结果兜底：非原始检索式且多词时，退化为 OR 组合，让本地模糊重排兜住拼写错误
    const terms = splitTerms(q);
    const rawSyntax = /\b(cat|all|ti|au|abs|co|jr|rn|id)\s*:/i.test(q) || /\s+(AND|OR|ANDNOT)\s+/.test(q);
    if (!res.items.length && fuzzy && !rawSyntax && terms.length > 1) {
      const prefix = field === 'category' ? 'cat' : FIELD_PREFIX[field] || 'all';
      const orExpr = withRange(terms.map((t) => `${prefix}:${t.includes(' ') ? `"${t}"` : t}`).join(' OR '), days);
      const relaxed = await apiFetch(orExpr, 100, 'relevance', 'descending', prio);
      if (relaxed.items.length) {
        res = relaxed;
        usedExpr = orExpr;
      }
    }
    return { total: res.total, items: res.items.slice(0, 100), queryUsed: usedExpr };
  };
  // 检索本身是显式动作：首次检索（本地池缺失）或点「更新」(force) 才联网，其余命中本地池
  let res;
  try {
    res = await cacheMod.cached(key, { freshTtl: LOCAL_TTL, load: () => load(priority), force: !!force });
  } catch (e) {
    throw new Error(`检索失败：${e?.message || '网络异常'}`);
  }
  const { payload, cacheMeta } = res;
  if (cacheMeta && cacheMeta.staleReason === 'network-error') throw new Error('更新失败：网络异常，已保留本地已有结果');
  // 模糊打分与排序在本地完成（≤100 条，毫秒级）
  const items = (payload.items || []).map((p) => decoratePaper({ ...p, score: fuzzyScore(q, p) }));
  if (fuzzy) items.sort((a, b) => b.score - a.score);
  return { total: payload.total, items: items.slice(0, limit), queryUsed: payload.queryUsed, cache: cacheMeta };
}

// ---------------------------------------------------------------- 三大信息流
function hotScore(p) {
  const text = `${p.title} ${p.abstract}`.toLowerCase();
  let s = 0;
  for (const term of HOT_TERMS) if (text.includes(term)) s += term.includes(' ') ? 2 : 1;
  const ts = Date.parse(p.published || '');
  if (!Number.isNaN(ts)) {
    const ageDays = Math.max(0, (Date.now() - ts) / 86400000);
    s += Math.max(0, 6 - ageDays / 5); // 越新加分越多
  }
  return s;
}

async function fetchUpdate(query, size, priority) {
  const progress = storage.readRecords('sync.arxiv')[query];
  return fetchFeedPages({
    query, size, progress,
    fetchPage: (expression, count, start) => apiFetch(expression, count, 'submittedDate', 'descending', priority, start),
  });
}

async function fetchTrending(priority = 'high', size = 100) {
  const n = Math.max(1, Math.min(Number(size) || 100, 100));
  const res = await fetchUpdate('cat:cs.AI OR cat:cs.CL OR cat:cs.CV OR cat:cs.LG OR cat:cs.RO', n, priority);
  return { ...res, items: res.items.map((p) => ({ ...p, hot: Math.round(hotScore(p) * 100) / 100 })).sort((a, b) => b.hot - a.hot) };
}

// 仅「更新」时调用：随机分类 + 随机时间偏移拉取指定数量
async function randomPoolTask(rangeDays = 0, priority = 'high', size = 100) {
  const cat = RANDOM_CATS[Math.floor(Math.random() * RANDOM_CATS.length)];
  const poolKey = `pool:v1:cat=${cat}:range=${rangeDays}`;
  const n = Math.max(1, Math.min(Number(size) || 100, 100));
  const load = async () => {
    const start = Math.floor(Math.random() * (rangeDays > 0 ? 60 : 300));
    const qs = new URLSearchParams({ search_query: withRange(`cat:${cat}`, rangeDays), start: String(start), max_results: String(n), sortBy: 'submittedDate', sortOrder: 'descending' });
    const res = await scheduleApi(async () => {
      const r = await httpGet(`${API_URL}?${qs.toString()}`, 120000);
      if (r.status !== 200) throw new Error(`arXiv API HTTP ${r.status}`);
      return parseAtom(await r.text());
    }, priority);
    return { label: `随机池 · ${cat}`, items: res.items };
  };
  return { key: poolKey, load };
}

function shuffleTake(items, limit) {
  const arr = (items || []).slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, clampCount(limit));
}

// 随机模式（本地）：从本地已有的随机分类池里随机挑一个池抽卡；没更新过返回 null
function randomLocal(limit, days) {
  const keys = cacheMod.listKeys('pool:v1:cat=').filter((k) => k.endsWith(`:range=${days}`));
  if (!keys.length) return null;
  const key = keys[Math.floor(Math.random() * keys.length)];
  const hit = cacheMod.readPayload(key);
  if (!hit) return null;
  return { key, items: shuffleTake(hit.payload.items, limit), fetchedAt: hit.fetchedAt };
}

// ---------------------------------------------------------------- 池化（本地库）
// 把「热门 / 领域 / 会议·期刊 / 学者」请求归一到同一个底层候选池（分页累积，不含每页条数与时间范围）
function poolForRequest({ areaId, venueId, authorId, methodId, taskId } = {}, size = 100) {
  const n = Math.max(1, Math.min(Number(size) || 100, 100));
  if (methodId) {
    const method = resolveMethod(methodId);
    return {
      key: `pool:v1:method=${method.slug}`,
      load: (prio) => fetchUpdate(method.query, n, prio).then((r) => ({ ...r, label: '', items: r.items })),
    };
  }
  if (taskId) {
    const task = resolveTask(taskId);
    return {
      key: `pool:v1:task=${task.slug}`,
      load: (prio) => fetchUpdate(task.query, n, prio).then((r) => ({ ...r, label: '', items: r.items })),
    };
  }
  const area = areaId ? resolveArea(areaId) : null;
  if (area) {
    return {
      key: `pool:v1:area=${area.id}`,
      load: (prio) => fetchUpdate(area.query, n, prio).then((r) => ({ ...r, label: '', items: r.items })),
    };
  }
  const venue = venueId ? resolveVenue(venueId) : null;
  if (venue) {
    return {
      key: `pool:v1:venue=${venue.id}`,
      load: (prio) => fetchUpdate(venue.query, n, prio).then((r) => ({ ...r, label: '', items: r.items })),
    };
  }
  const author = authorId ? resolveAuthor(authorId) : null;
  if (author) {
    return {
      key: `pool:v1:author=${author.id}`,
      load: async (prio) => {
        const r = await fetchUpdate(author.query, n, prio);
        return { ...r, label: '', items: r.items.slice().sort((a, b) => hotScore(b) - hotScore(a)) };
      },
    };
  }
  return {
    key: 'pool:v1:trending',
    load: (prio) => fetchTrending(prio, n).then((result) => ({ ...result, label: '' })),
  };
}

function foryouCats(profile) {
  return profile.topCats.map(([c]) => c).filter(Boolean).slice(0, 3).sort();
}

function foryouPool(cats, size = 100) {
  const n = Math.max(1, Math.min(Number(size) || 100, 100));
  const key = `pool:v1:foryou:cats=${cats.length ? cats.join('|') : 'cs.AI'}`;
  const q = cats.length ? cats.map((c) => `cat:${c}`).join(' OR ') : 'cat:cs.AI';
  return {
    key,
    load: (prio) => fetchUpdate(q, n, prio).then((r) => ({ ...r, label: '', items: r.items })),
  };
}

// 报告类型专场（如 CVPR 2024 · Oral）：按 会议/期刊检索式 AND 备注中的类型词 拉取
function sessionQuery(session = {}) {
  const venueId = String(session.venueId || '').trim();
  const venueName = String(session.venue || '').trim();
  const type = String(session.type || '').trim();
  const v = venueId ? resolveVenue(venueId) : null;
  const base = v ? v.query : (venueName ? `co:"${venueName.replace(/"/g, '')}"` : 'cat:cs.AI');
  if (!type) return base;
  return `co:${type} AND (${base})`;
}

function sessionPool(session = {}, size = 100) {
  const venueId = String(session.venueId || '').trim();
  const venueName = String(session.venue || '').trim();
  const type = String(session.type || '').trim();
  const n = Math.max(1, Math.min(Number(size) || 100, 100));
  const key = `pool:v1:session=${venueId || encodeURIComponent(venueName)}:type=${encodeURIComponent(type || 'all')}`;
  const q = sessionQuery(session);
  return {
    key,
    load: async (prio) => {
      const r = await fetchUpdate(q, n, prio);
      if (type) {
        // 本地再按解析出的报告类型严格过滤；若一条都没识别出来则退回原始结果，避免空白
        const typed = r.items.filter((p) => p.report_type === type);
        if (typed.length) return { ...r, label: '', items: typed };
      }
      return { ...r, label: '', items: r.items };
    },
  };
}

// 本地库模式：getFeed / search 只读本地已拉取内容，不发起网络；只有用户点「更新」（updateFeed）或检索「更新」（force）才联网
const LOCAL_TTL = Number.MAX_SAFE_INTEGER;

// PwC 只作为「论文详情增强」数据源（把引用/代码/HF/任务方法等合并进本地论文记录），不单独做信息流
function pwcEnabled() {
  return (store.settings || {}).pwcEnabled !== false;
}

// PwC 合并入库的论文用 pinned 引用条目保活（否则本地库 gcPapers 会清理未被池引用的论文）
const PWC_KEEP_KEY = 'pool:v1:pwc:merged';
const PWC_KEEP_MAX = 600;
let pwcKeepIds = null;
function rememberPwcIds(ids) {
  if (!ids || !ids.length) return;
  if (!pwcKeepIds) {
    const hit = cacheMod.readPayload(PWC_KEEP_KEY);
    pwcKeepIds = new Set((hit?.payload?.items || []).map((x) => x.arxiv_id).filter(Boolean));
  }
  for (const id of ids) if (id) pwcKeepIds.add(id);
  let arr = [...pwcKeepIds];
  if (arr.length > PWC_KEEP_MAX) {
    arr = arr.slice(-PWC_KEEP_MAX);
    pwcKeepIds = new Set(arr);
  }
  cacheMod.putRefs(PWC_KEEP_KEY, arr, { label: 'PwC 合并入库', freshTtl: LOCAL_TTL });
}

// PwC 作为 arXiv 之外的第二抓取渠道：更新时拉趋势列表，按 arxiv_id 合并进本地论文库（不建独立信息流/池）
async function pullPwcTrending(limit) {
  if (!pwcEnabled()) return { merged: 0, skipped: 'disabled' };
  const now = Date.now();
  const norms = await pwcMod.fetchTrending(limit);
  let merged = 0;
  const mergedIds = [];
  for (const norm of norms) {
    const old = cacheMod.getPaper(norm.arxivId);
    const paper = decoratePaper(pwcMod.mergeTrendingPaper(old, norm, now));
    cacheMod.upsertPaper(paper);
    merged += 1;
    mergedIds.push(paper.arxiv_id);
  }
  rememberPwcIds(mergedIds);
  return { merged, fetchedAt: now };
}

// 探索页进入的实体流（方法 / 任务 / PwC 会议）：更新以 Papers with Code 为主源
function pwcEntityOf({ methodId, taskId, venueId } = {}) {
  if (methodId) return { kind: 'method', slug: String(methodId), poolArg: { methodId } };
  if (taskId) return { kind: 'task', slug: String(taskId), poolArg: { taskId } };
  if (venueId && String(venueId).startsWith('pwc:')) {
    const slug = String(venueId).slice(4);
    if (slug) return { kind: 'conference', slug, poolArg: { venueId } };
  }
  return null;
}

function entityPoolKey(entity) {
  if (entity.kind === 'method') return `pool:v1:method=${resolveMethod(entity.slug).slug}`;
  if (entity.kind === 'task') return `pool:v1:task=${resolveTask(entity.slug).slug}`;
  return `pool:v1:venue=pwc:${entity.slug}`;
}

// PwC 实体更新：拉取方法/任务/会议论文 → 按 arxiv_id 合并入库 → 覆盖对应本地池
async function pullPwcEntity(entity, limit) {
  if (!pwcEnabled()) throw new Error('Papers with Code 数据源已关闭（settings.pwcEnabled=false）');
  const now = Date.now();
  const n = Math.max(1, Math.min(Number(limit) || 30, 100));
  const conf = entity.kind === 'conference' ? catalogMod.findConference(entity.slug) : null;
  const venueOverride =
    entity.kind === 'conference'
      ? {
          venue: conf?.name || conf?.short_name || entity.slug,
          venue_id: `pwc:${conf?.slug || entity.slug}`,
          venue_kind: 'conference',
          venue_year: conf?.year ? String(conf.year) : '',
        }
      : null;
  const data = await pwcMod.fetchEntityPapers(entity.kind, entity.slug, n);
  const norms = pwcMod.normalizeEntityPapers(data, { now, venueOverride });
  if (!norms.length) throw new Error('Papers with Code 未返回可入库的 arXiv 论文');
  const mergedPapers = [];
  for (const norm of norms) {
    const old = cacheMod.getPaper(norm.arxiv_id);
    let merged = pwcMod.mergeEntityPaper(old, norm, now);
    if (!old) {
      merged.tldr = makeTldr(merged.abstract);
      merged.tags = makeTags(merged);
    } else {
      if (!merged.tldr || !merged.tldr.problem) merged.tldr = makeTldr(merged.abstract);
      if (!Array.isArray(merged.tags) || !merged.tags.length) merged.tags = makeTags(merged);
    }
    merged = decoratePaper(merged);
    cacheMod.upsertPaper(merged);
    mergedPapers.push(merged);
  }
  await cacheMod.cached(entityPoolKey(entity), {
    freshTtl: LOCAL_TTL,
    force: true,
    load: async () => ({ label: '', items: mergedPapers }),
  });
  rememberPwcIds(mergedPapers.map((p) => p.arxiv_id));
  return { ok: true, merged: mergedPapers.length, totalCount: data.totalCount || null };
}

// 单篇详情懒增强：命中缓存直接返回；否则请求 PwC 详情并合并写回本地论文库
export async function enrichPaper({ paper, arxivId } = {}) {
  if (!pwcEnabled() || (store.settings || {}).pwcEnrichOnOpen === false) return { ok: false, skipped: 'disabled' };
  const id = pwcMod.normalizeArxivId(arxivId || paper?.arxiv_id || '');
  if (!id) return { ok: false, skipped: 'invalid' };
  const old = cacheMod.getPaper(id) || (paper && paper.arxiv_id ? paper : null);
  const st = store.settings || {};
  const days = Number(st.pwcCacheDays);
  const ttl = Number.isFinite(days) && days >= 0 ? days : 7;
  const now = Date.now();
  if (old?.pwc?.enriched_at && now - old.pwc.enriched_at < ttl * 86400000) {
    return { ok: true, cached: true, paper: decoratePaper(old) };
  }
  try {
    const detail = await pwcMod.fetchPaperDetail(id);
    const merged = decoratePaper(pwcMod.mergeDetailPaper(old, detail, now));
    cacheMod.upsertPaper(merged);
    return { ok: true, cached: false, paper: merged };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

export function getPwcStatus() {
  const papers = cacheMod.listPapers();
  let enriched = 0;
  for (const p of papers) if (p.pwc && p.pwc.enriched_at) enriched += 1;
  return {
    enabled: pwcEnabled(),
    enriched,
    libraryPapers: papers.length,
  };
}

// 显式更新合并最新页和历史分页，成功落盘后提交同步游标。
// 失败时把底层原因（超时 / 429 限流 / 连接被重置 / 代理不可达）透传给界面，不再笼统显示“网络异常”
async function updatePool(key, loader) {
  let res;
  let syncProgress;
  try {
    res = await cacheMod.cached(key, {
      freshTtl: LOCAL_TTL, force: true,
      load: async () => {
        const incoming = await loader();
        syncProgress = incoming.syncProgress;
        const previous = cacheMod.readPayload(key)?.payload.items || [];
        return { ...incoming, items: mergeFeedPapers(previous, incoming.items) };
      },
    });
  } catch (e) {
    throw new Error(`更新失败：${e?.message || '网络异常'}（已保留本地库原有内容，可稍后重试）`);
  }
  if (res.cacheMeta && res.cacheMeta.staleReason === 'network-error') {
    const raw = res.cacheMeta.lastError || '';
    const reason = raw ? raw.replace(/^Error:\s*/i, '') : '网络异常';
    throw new Error(`更新失败：${reason}（已保留本地库原有内容，可稍后重试）`);
  }
  cacheMod.flushNow();
  if (syncProgress && cacheMod.getCacheStats().enabled) {
    storage.transaction(() => {
      const progress = storage.readRecords('sync.arxiv');
      progress[syncProgress.query] = syncProgress;
      storage.syncRecords('sync.arxiv', progress);
    });
  }
}

// 列表页标题（领域/会议·期刊/学者/方法/任务/热门/推荐/随机/报告类型专场）
function feedLabel({ mode, areaId, venueId, authorId, methodId, taskId, session, days }) {
  const tag = days > 0 ? ` · 近 ${days} 天` : '';
  if (methodId) return `方法 · ${resolveMethod(methodId).name}${tag}`;
  if (taskId) return `任务 · ${resolveTask(taskId).name}${tag}`;
  if (session && session.venue) {
    const yr = session.venueYear ? ` ${session.venueYear}` : '';
    return `专场 · ${session.venue}${yr} · ${session.type}${tag}`;
  }
  if (areaId) {
    const a = resolveArea(areaId);
    return `领域 · ${a ? a.name : areaId}${tag}`;
  }
  if (venueId) {
    const v = resolveVenue(venueId);
    return `会议 / 期刊 · ${v ? v.name : venueId}${tag}`;
  }
  if (authorId) {
    const a = resolveAuthor(authorId);
    return `学者 · ${a ? a.name : authorId}${tag}`;
  }
  if (mode === 'foryou') return `本地库综合排序${tag}`;
  if (mode === 'random') return `随机分类 · 时间切片${tag}`;
  return `热点方向加权${tag}`;
}

// 本地库切片：未读优先，未读不足时用同范围内其余论文按原顺序补齐到 min(count, 范围内总数)
function sliceLocal(items, limit, days) {
  const seenIds = new Set((store.history || []).map((h) => h.id));
  const inRange = items.filter((x) => inRangeDays(x, days));
  const unseen = inRange.filter((x) => !seenIds.has(x.arxiv_id));
  const picked = unseen.slice(0, limit);
  if (picked.length < limit && picked.length < inRange.length) {
    const pickedIds = new Set(picked.map((x) => x.arxiv_id));
    for (const x of inRange) {
      if (picked.length >= limit) break;
      if (!pickedIds.has(x.arxiv_id)) {
        picked.push(x);
        pickedIds.add(x.arxiv_id);
      }
    }
  }
  return picked;
}

// ---------------------------------------------------------------- 数量 / 时间范围
function hashStr(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function clampCount(n, min = 5, max = 100) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, Math.round(v)));
}

// 生成 arXiv 的 submittedDate 范围表达式（UTC，格式 YYYYMMDDHHMM）；days <= 0 表示不限
function rangeExpr(days) {
  const d = Number(days) || 0;
  if (d <= 0) return '';
  const fmt = (x) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${x.getUTCFullYear()}${p(x.getUTCMonth() + 1)}${p(x.getUTCDate())}${p(x.getUTCHours())}${p(x.getUTCMinutes())}`;
  };
  const to = new Date();
  const from = new Date(to.getTime() - d * 86400000);
  return `submittedDate:[${fmt(from)} TO ${fmt(to)}]`;
}

function withRange(query, days) {
  const r = rangeExpr(days);
  return r ? `(${query}) AND ${r}` : query;
}

function inRangeDays(p, days) {
  const d = Number(days) || 0;
  if (d <= 0) return true;
  const ts = Date.parse(p.published || '');
  if (Number.isNaN(ts)) return true;
  return Date.now() - ts <= d * 86400000;
}

// ---------------------------------------------------------------- 目录解析：内置 + 关键词动态 + 自定义
function ensureCustom() {
  if (!store.custom || typeof store.custom !== 'object') store.custom = { areas: [], authors: [] };
  if (!Array.isArray(store.custom.areas)) store.custom.areas = [];
  if (!Array.isArray(store.custom.authors)) store.custom.authors = [];
  return store.custom;
}

function authorQuery(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `au:"${parts.slice(-1)[0]}, ${parts.slice(0, -1).join(' ')}"`;
  return `au:"${parts.join(' ')}"`;
}

function resolveVenue(id) {
  const builtin = CONFERENCES.find((v) => v.id === id) || JOURNALS.find((j) => j.id === id);
  if (builtin) return builtin;
  // Papers with Code 目录会议（id 形如 pwc:cvpr-2025）：映射到内置会议检索式；不在内置表则按 co:简称 查询
  if (typeof id === 'string' && id.startsWith('pwc:')) {
    const c = catalogMod.findConference(id.slice(4));
    if (c) {
      const short = String(c.short_name || '').trim();
      const base = CONFERENCES.find((v) => v.name.toLowerCase() === short.toLowerCase() || v.id === short.toLowerCase());
      const query = base ? base.query : `co:${short || c.name} OR all:"${c.name}"`;
      return { id, name: c.name || `${short} ${c.year || ''}`.trim(), query };
    }
  }
  return null;
}

// 方法 / 任务（PwC 目录实体）：id 为 slug；目录未同步时用 slug 还原名称兜底
function resolveMethod(id) {
  const key = String(id || '');
  const hit = catalogMod.findMethod(key);
  const fallback = key.replace(/-/g, ' ').trim();
  const name = hit?.name || fallback || key;
  return { id: key, slug: hit?.slug || key, name, query: `all:"${name.replace(/"/g, '')}"` };
}
function resolveTask(id) {
  const key = String(id || '');
  const hit = catalogMod.findTask(key);
  const fallback = key.replace(/-/g, ' ').trim();
  const name = hit?.name || fallback || key;
  return { id: key, slug: hit?.slug || key, name, query: `all:"${name.replace(/"/g, '')}"` };
}

function resolveArea(id) {
  const builtin = AREAS.find((a) => a.id === id);
  if (builtin) return builtin;
  if (typeof id === 'string' && id.startsWith('kw:')) {
    const label = decodeURIComponent(id.slice(3));
    return { id, name: `${label}（关键词）`, query: recommender.CONCEPT_QUERIES[label] || `all:"${label}"` };
  }
  if (typeof id === 'string' && id.startsWith('custom:')) {
    const hit = ensureCustom().areas.find((a) => a.id === id);
    if (hit) return hit;
  }
  return null;
}

function resolveAuthor(id) {
  const builtin = AUTHORS.find((a) => a.id === id);
  if (builtin) return builtin;
  if (typeof id === 'string' && id.startsWith('au:')) {
    const name = decodeURIComponent(id.slice(3));
    return { id, name, query: authorQuery(name) };
  }
  return null;
}

// 从本地库论文中提取：高频关键词（概念）→ 动态研究领域；高频作者 → 动态研究者
// 60s 或论文池数量变化时重算（每次「更新」拉回新论文后会自动刷新）
function libraryInsights() {
  const now = Date.now();
  const papers = cacheMod.listPapers();
  if (state.insightCache && state.insightCache.n === papers.length && now - state.insightCache.ts < 60000) return state.insightCache;
  const conceptCount = new Map();
  const authorCount = new Map();
  for (const p of papers) {
    const feats = recommender.extractConcepts({ title: p.title, abstract: p.abstract, tags: p.tags || [] });
    for (const [label] of feats) conceptCount.set(label, (conceptCount.get(label) || 0) + 1);
    for (const au of p.authors || []) {
      const name = String(au).trim();
      if (name) authorCount.set(name, (authorCount.get(name) || 0) + 1);
    }
  }
  const areas = [...conceptCount.entries()]
    .filter(([label, n]) => n >= 2 && !BUILTIN_CONCEPTS.has(label))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([label, n]) => ({ id: `kw:${encodeURIComponent(label)}`, name: label, dynamic: true, count: n }));
  const authors = [...authorCount.entries()]
    .filter(([name, n]) => n >= 2 && !BUILTIN_AUTHOR_NAMES.has(name.toLowerCase()))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, n]) => ({ id: `au:${encodeURIComponent(name)}`, name, dynamic: true, count: n }));
  state.insightCache = { n: papers.length, ts: now, areas, authors };
  return state.insightCache;
}

export function getTaxonomy() {
  const custom = ensureCustom();
  const dyn = libraryInsights();
  const customAuthorIds = new Set(custom.authors.map((a) => a.id));
  return {
    areas: [
      ...AREAS.map(({ id, name }) => ({ id, name })),
      ...dyn.areas,
      ...custom.areas.map((a) => ({ id: a.id, name: a.name, custom: true })),
    ],
    conferences: CONFERENCES.map(({ id, name }) => ({ id, name })),
    journals: JOURNALS.map(({ id, name }) => ({ id, name })),
    authors: [
      ...AUTHORS.map(({ id, name }) => ({ id, name })),
      ...dyn.authors.filter((a) => !customAuthorIds.has(a.id)),
      ...custom.authors.map((a) => ({ id: a.id, name: a.name, custom: true })),
    ],
    insightNote:
      dyn.areas.length || dyn.authors.length
        ? '带「关键词 / 高频」标记的领域与研究者由本地库论文自动提取，会随每次「更新」积累而变化'
        : '点「更新」积累本地论文后，会自动从论文关键词与作者中提取更多领域/研究者；也可以自定义添加',
    venueNote: '会议/期刊按 arXiv 备注字段（comment）与期刊引用（journal-ref）匹配，覆盖度因论文而异',
  };
}

// 自定义研究领域 / 研究者
export function addCustomArea({ name, query } = {}) {
  const nm = String(name || '').trim().slice(0, 40);
  if (!nm) throw new Error('请输入领域名称');
  const custom = ensureCustom();
  if (custom.areas.some((a) => a.name === nm)) throw new Error('已存在同名自定义领域');
  const raw = String(query || '').trim();
  const looksRaw = /\b(cat|all|ti|au|abs|co|jr|rn|id)\s*:/i.test(raw) || /\s+(AND|OR|ANDNOT)\s+/.test(raw);
  const q = raw ? (looksRaw ? raw : `all:"${raw.replace(/"/g, '')}"`) : `all:"${nm.replace(/"/g, '')}"`;
  const item = { id: `custom:${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, name: nm, query: q, createdAt: Date.now() };
  custom.areas.push(item);
  saveStore();
  return { ok: true, area: item };
}
export function removeCustomArea(id) {
  const custom = ensureCustom();
  const i = custom.areas.findIndex((a) => a.id === id);
  if (i >= 0) {
    custom.areas.splice(i, 1);
    saveStore();
  }
  return { ok: true };
}
export function addCustomAuthor({ name } = {}) {
  const nm = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!nm) throw new Error('请输入研究者英文姓名（如 Yann LeCun）');
  const id = `au:${encodeURIComponent(nm)}`;
  const custom = ensureCustom();
  if (custom.authors.some((a) => a.id === id)) throw new Error('已添加过该研究者');
  custom.authors.push({ id, name: nm, createdAt: Date.now() });
  saveStore();
  return { ok: true, author: { id, name: nm } };
}
export function removeCustomAuthor(id) {
  const custom = ensureCustom();
  const i = custom.authors.findIndex((a) => a.id === id);
  if (i >= 0) {
    custom.authors.splice(i, 1);
    saveStore();
  }
  return { ok: true };
}

// ---------------------------------------------------------------- 无限发现流（本地库推荐）
// 发现页不再有固定批次上限：前端按 exclude（当前列表已出现的论文 id）不断请求下一页。
// 候选来源 = 该来源的本地池 + 本地论文库（全部已拉取的论文）；本地库刷完一轮后自动洗牌循环（cycled=true）。
function shuffleArr(arr) {
  const a = (arr || []).slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function localCorpus() {
  return cacheMod.listPapers().map(decoratePaper).filter((p) => p && p.arxiv_id);
}

function queryTerms(q) {
  const terms = [];
  for (const m of String(q || '').matchAll(/"([^"]+)"|([A-Za-z0-9][A-Za-z0-9.+-]*)/g)) {
    const raw = (m[1] || m[2] || '').trim().toLowerCase();
    if (!raw) continue;
    if (/^(and|or|andnot|cat|all|ti|au|abs|co|jr|rn|id)$/.test(raw)) continue;
    terms.push(raw);
  }
  return [...new Set(terms)];
}

function queryCats(q) {
  return [...String(q || '').matchAll(/cat:([A-Za-z0-9.-]+)/g)].map((m) => m[1].toLowerCase());
}

function localText(p) {
  return `${p.title || ''} ${p.abstract || ''} ${(p.keywords || p.tags || []).join(' ')} ${(p.categories || []).join(' ')}`.toLowerCase();
}

function localMatchArea(p, area) {
  const q = area.query || '';
  const cats = queryCats(q);
  if (cats.length && (p.categories || []).some((c) => cats.includes(String(c).toLowerCase()))) return 3;
  const terms = queryTerms(q);
  if (!terms.length) return 0;
  const text = localText(p);
  let hit = 0;
  for (const t of terms) if (t.length >= 2 && text.includes(t)) hit += 1;
  return hit ? hit / terms.length : 0;
}

function localMatchVenue(p, venue) {
  if (p.venue_id && p.venue_id === venue.id) return 2;
  const hay = `${p.venue || ''} ${p.comment || ''} ${p.journal_ref || ''}`.toLowerCase();
  if (venue.name && hay.includes(String(venue.name).toLowerCase())) return 1.5;
  const aliases = String(venue.query || '').match(/(?:co|jr):(?:"[^"]+"|[A-Za-z0-9.+-]+)/g) || [];
  for (const a of aliases) {
    const val = a.replace(/^(co|jr):"?/i, '').replace(/"$/, '').toLowerCase();
    if (val.length >= 3 && hay.includes(val)) return 1;
  }
  return 0;
}

function localMatchAuthor(p, name) {
  const parts = String(name || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return 0;
  const last = parts[parts.length - 1];
  const first = parts.length > 1 ? parts[0] : '';
  for (const au of p.authors || []) {
    const s = String(au).toLowerCase();
    if (s.includes(last) && (!first || s.includes(first))) return 1;
  }
  return 0;
}

function localMatchSession(p, session) {
  const sameVenue = session.venueId
    ? p.venue_id === session.venueId
    : String(p.venue || '').toLowerCase() === String(session.venue || '').toLowerCase();
  return sameVenue && (!session.type || p.report_type === session.type) ? 1 : 0;
}

// 方法 / 任务名匹配：忽略大小写、括号缩写与标点（PwC 方法名 vs 论文 methods/tasks 字段）
function normTerm(s) {
  return String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function slugTerm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function listMatchesTerm(list, name) {
  const want = normTerm(name);
  const wantSlug = slugTerm(name);
  if (!want && !wantSlug) return false;
  for (const x of list || []) {
    const s = String(x || '');
    if (normTerm(s) === want || slugTerm(s) === wantSlug) return true;
    if (normTerm(s.replace(/\([^)]*\)/g, '')) === want) return true;
  }
  return false;
}

// 从本地库中按来源筛出“可补充推荐”的论文（不限于该来源的 100 条池）
function localSourceExtras({ areaId, venueId, authorId, session, methodId, taskId, corpus }) {
  if (methodId) {
    const m = resolveMethod(methodId);
    return corpus
      .filter((p) => listMatchesTerm(p.methods, m.name))
      .sort((a, b) => hotScore(b) - hotScore(a) || String(b.published || '').localeCompare(String(a.published || '')));
  }
  if (taskId) {
    const t = resolveTask(taskId);
    return corpus
      .filter((p) => listMatchesTerm(p.tasks, t.name))
      .sort((a, b) => hotScore(b) - hotScore(a) || String(b.published || '').localeCompare(String(a.published || '')));
  }
  if (session && session.venue) {
    return corpus.filter((p) => localMatchSession(p, session) > 0).sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')));
  }
  if (areaId) {
    const a = resolveArea(areaId);
    if (!a) return [];
    return corpus
      .map((p) => ({ p, s: localMatchArea(p, a) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s || hotScore(y.p) - hotScore(x.p) || String(y.p.published || '').localeCompare(String(x.p.published || '')))
      .map((x) => x.p);
  }
  if (venueId) {
    const v = resolveVenue(venueId);
    if (!v) return [];
    return corpus
      .map((p) => ({ p, s: localMatchVenue(p, v) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s || String(y.p.published || '').localeCompare(String(x.p.published || '')))
      .map((x) => x.p);
  }
  if (authorId) {
    const a = resolveAuthor(authorId);
    if (!a) return [];
    return corpus
      .filter((p) => localMatchAuthor(p, a.name) > 0)
      .sort((a2, b2) => String(b2.published || '').localeCompare(String(a2.published || '')));
  }
  // 热门 / 随机 / 为你推荐：整个本地库都可作为候选
  return corpus
    .slice()
    .sort((a, b) => hotScore(b) - hotScore(a) || String(b.published || '').localeCompare(String(a.published || '')));
}

function foryouStreamLabel(profile, days) {
  const tag = days > 0 ? ` · 近 ${days} 天` : '';
  if (profile.stage === 'cold') return `冷启动 · 跨领域热门${tag}`;
  const cats = foryouCats(profile);
  const subj = profile.topConcepts.slice(0, 3).map(([c]) => c).join(' · ');
  return `基于阅读与收藏${cats.length || subj ? `（${[cats.join(' / '), subj].filter(Boolean).join(' · ')}）` : ''}${tag}`;
}

function streamPoolUpdatedAt({ mode, areaId, venueId, authorId, session, methodId, taskId, paperId }) {
  try {
    if (paperId) return cacheMod.readPayload('pool:v1:trending')?.fetchedAt ?? null;
    if (session && session.venue) {
      const hit = cacheMod.readPayload(sessionPool(session).key);
      return hit?.fetchedAt ?? null;
    }
    if (mode === 'random' && !areaId && !venueId && !authorId) {
      let max = null;
      for (const k of cacheMod.listKeys('pool:v1:cat=')) {
        const hit = cacheMod.readPayload(k);
        if (hit && (!max || hit.fetchedAt > max)) max = hit.fetchedAt;
      }
      return max;
    }
    if (mode === 'foryou' && !areaId && !venueId && !authorId) {
      const profile = recommender.buildProfile();
      const k = profile.stage === 'cold' ? 'pool:v1:trending' : foryouPool(foryouCats(profile)).key;
      const hit = cacheMod.readPayload(k);
      return hit?.fetchedAt ?? null;
    }
    const hit = cacheMod.readPayload(poolForRequest({ areaId, venueId, authorId, methodId, taskId }).key);
    return hit?.fetchedAt ?? null;
  } catch {
    return null;
  }
}

// 无限发现流：每次返回下一页（limit 默认 20）；不联网，只从本地库选；refresh=true 表示本地重选/洗牌
export async function getFeedPage({
  mode = 'trending',
  areaId = null,
  venueId = null,
  authorId = null,
  methodId = null,
  taskId = null,
  paperId = null,
  session = null,
  limit = 20,
  rangeDays = 0,
  exclude = [],
  refresh = false,
  cycle = true,
} = {}) {
  const lim = Math.max(1, Math.min(Number(limit) || 20, 50));
  const days = Math.max(0, Number(rangeDays) || 0);
  const tag = days > 0 ? ` · 近 ${days} 天` : '';
  const excludeSet = new Set((Array.isArray(exclude) ? exclude : []).map(String));
  const corpusAll = localCorpus();
  const allLocal = corpusAll.filter((p) => inRangeDays(p, days));
  const updatedAt = streamPoolUpdatedAt({ mode, areaId, venueId, authorId, session, methodId, taskId, paperId });
  const base = { totalLocal: allLocal.length, updatedAt, cache: { status: allLocal.length ? 'local' : 'none' } };

  // 单篇入口（探索页 Trending Research 点开）：该论文排第一，后续接着浏览本地库热门论文
  if (paperId) {
    const pid = String(paperId).trim();
    const paper = corpusAll.find((p) => p.arxiv_id === pid) || null;
    const label = `论文 · ${String(paper?.title || pid).slice(0, 48)}${tag}`;
    if (!paper) {
      return { ...base, label, items: [], sourceTotal: 0, remaining: 0, exhausted: true, cycled: false, needsUpdate: true };
    }
    const extras = corpusAll
      .filter((p) => p.arxiv_id !== pid && inRangeDays(p, days))
      .sort((a, b) => hotScore(b) - hotScore(a) || String(b.published || '').localeCompare(String(a.published || '')));
    let merged = [paper, ...extras];
    if (refresh && merged.length > 1) merged = [merged[0], ...shuffleArr(merged.slice(1))];
    const avail = merged.filter((p) => !excludeSet.has(p.arxiv_id));
    let items = avail.slice(0, lim);
    let cycled = false;
    if (!items.length && merged.length && cycle) {
      items = shuffleArr(merged).slice(0, lim);
      cycled = true;
    }
    return {
      ...base,
      label: cycled ? `${label} · 本地库循环` : label,
      items,
      sourceTotal: merged.length,
      remaining: Math.max(0, avail.length - items.length),
      exhausted: avail.length <= items.length,
      cycled,
      needsUpdate: false,
    };
  }

  // 「为你推荐」：本地全库按画像打分（排除已加载/已读），刷完后循环洗牌本地库
  if (mode === 'foryou' && !areaId && !venueId && !authorId && !methodId && !taskId) {
    const profile = recommender.buildProfile();
    const summary = recommender.profileSummary(profile);
    const labelBase = foryouStreamLabel(profile, days);
    if (!allLocal.length) return { ...base, label: labelBase, items: [], profile: summary, needsUpdate: true, remaining: 0, exhausted: true, cycled: false };
    let pool = allLocal;
    if (refresh) pool = shuffleArr(pool);
    const remainingCands = pool.filter((p) => !excludeSet.has(p.arxiv_id));
    if (remainingCands.length) {
      const want = refresh ? Math.min(remainingCands.length, lim * 3) : lim;
      const res = recommender.rankForYou(remainingCands, want, profile);
      let items = decorateItems(res.items || []);
      if (refresh && items.length > lim) items = shuffleArr(items).slice(0, lim);
      else items = items.slice(0, lim);
      if (items.length) {
        return {
          ...base,
          label: labelBase,
          items,
          profile: res.profile || summary,
          remaining: Math.max(0, remainingCands.length - items.length),
          exhausted: remainingCands.length <= items.length,
          cycled: false,
          needsUpdate: false,
        };
      }
    }
    // 本地库未读刷完：循环推荐（含已读，随机洗牌），保证列表无限
    if (cycle) {
      const shuffled = shuffleArr(allLocal);
      const items = decorateItems(shuffled.slice(0, lim));
      return {
        ...base,
        label: `${labelBase} · 本地库循环`,
        items,
        profile: summary,
        remaining: Math.max(0, allLocal.length - lim),
        exhausted: true,
        cycled: true,
        needsUpdate: false,
      };
    }
    return { ...base, label: labelBase, items: [], profile: summary, remaining: 0, exhausted: true, cycled: false, needsUpdate: true };
  }

  // 随机：每次从本地全库洗牌抽取
  if (mode === 'random' && !areaId && !venueId && !authorId) {
    const label = `随机分类 · 时间切片${tag}`;
    if (!allLocal.length) return { ...base, label, items: [], needsUpdate: true, remaining: 0, exhausted: true, cycled: false };
    const rest = shuffleArr(allLocal).filter((p) => !excludeSet.has(p.arxiv_id));
    let items = decorateItems(rest.slice(0, lim));
    let cycled = false;
    if (!items.length && cycle) {
      items = decorateItems(shuffleArr(allLocal).slice(0, lim));
      cycled = true;
    }
    return {
      ...base,
      label,
      items,
      remaining: Math.max(0, rest.length - items.length),
      exhausted: rest.length <= items.length,
      cycled,
      needsUpdate: false,
    };
  }

  // 热门 / 领域 / 会议·期刊 / 学者 / 方法 / 任务 / 专场：本地池 + 本地库补充
  const label = feedLabel({ mode, areaId, venueId, authorId, methodId, taskId, session, days });
  const pool = session && session.venue ? sessionPool(session) : poolForRequest({ areaId, venueId, authorId, methodId, taskId });
  const hit = cacheMod.readPayload(pool.key);
  const poolItems = decorateItems(hit ? hit.payload.items : []).filter((p) => p && inRangeDays(p, days));
  const extras = localSourceExtras({ areaId, venueId, authorId, session, methodId, taskId, corpus: allLocal });
  const seenIds = new Set();
  let merged = [];
  for (const p of [...poolItems, ...extras]) {
    if (p && p.arxiv_id && !seenIds.has(p.arxiv_id)) {
      seenIds.add(p.arxiv_id);
      merged.push(p);
    }
  }
  if (refresh) merged = shuffleArr(merged);
  const histIds = new Set((store.history || []).map((h) => h.id));
  const avail = merged.filter((p) => !excludeSet.has(p.arxiv_id));
  const unseen = avail.filter((p) => !histIds.has(p.arxiv_id));
  const seenRest = avail.filter((p) => histIds.has(p.arxiv_id));
  const ordered = [...unseen, ...seenRest];
  let items = ordered.slice(0, lim);
  let cycled = false;
  if (!items.length && merged.length && cycle) {
    // 本地库/该来源已刷完一轮：洗牌循环（短循环）并标记 cycled
    items = shuffleArr(merged).slice(0, lim);
    cycled = true;
  }
  return {
    ...base,
    label: cycled ? `${label} · 本地库循环` : label,
    items,
    sourceTotal: merged.length,
    remaining: Math.max(0, ordered.length - items.length),
    exhausted: ordered.length <= items.length,
    cycled,
    needsUpdate: !hit && merged.length === 0,
  };
}

// 浏览（本地库）：只读本地已拉取的池，不发起任何网络请求
export async function getFeed({ mode = 'trending', areaId = null, venueId = null, authorId = null, session = null, count = 30, rangeDays = 0 } = {}) {
  const limit = clampCount(count);
  const days = Math.max(0, Number(rangeDays) || 0);
  const tag = days > 0 ? ` · 近 ${days} 天` : '';
  const label = feedLabel({ mode, areaId, venueId, authorId, session, days });
  const empty = (extra = {}) => ({ label, items: [], needsUpdate: true, updatedAt: null, cache: { status: 'none' }, ...extra });

  // 报告类型专场（Oral / Spotlight / Poster）：本地专场池 → 本地库扫描（已有论文中 venue+type 匹配的）
  if (session && session.venue && session.type) {
    const sp = sessionPool(session);
    const hit = cacheMod.readPayload(sp.key);
    if (hit) return { label, items: decorateItems(sliceLocal(hit.payload.items, limit, days)), needsUpdate: false, updatedAt: hit.fetchedAt, cache: { status: 'local' } };
    const local = cacheMod.listPapers().filter((p) => {
      const d = decoratePaper(p);
      const sameVenue = session.venueId
        ? d.venue_id === session.venueId
        : String(d.venue || '').toLowerCase() === String(session.venue || '').toLowerCase();
      return sameVenue && d.report_type === session.type;
    });
    if (local.length) {
      local.sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')));
      return { label, items: decorateItems(sliceLocal(local, limit, days)), needsUpdate: false, updatedAt: null, cache: { status: 'local' } };
    }
    return empty();
  }

  // 随机：从本地已有随机分类池中抽卡
  if (mode === 'random' && !areaId && !venueId && !authorId) {
    const r = randomLocal(limit, days);
    if (!r) return empty();
    return { label, items: decorateItems(r.items), needsUpdate: false, updatedAt: r.fetchedAt, cache: { status: 'local' } };
  }

  // 为你推荐：本地候选池打分重排（不打网络）
  if (mode === 'foryou' && !areaId && !venueId && !authorId) {
    const profile = recommender.buildProfile();
    const summary = recommender.profileSummary(profile);
    if (profile.stage === 'cold') {
      const hit = cacheMod.readPayload('pool:v1:trending');
      if (!hit) return empty({ profile: summary });
      const cands = hit.payload.items.filter((p) => inRangeDays(p, days));
      const res = recommender.rankForYou(cands, limit, profile);
      return {
        label: `冷启动 · 跨领域热门${tag}`,
        items: decorateItems(res.items.slice(0, limit)), profile: res.profile, needsUpdate: false, updatedAt: hit.fetchedAt, cache: { status: 'local' },
      };
    }
    const cats = foryouCats(profile);
    const fp = foryouPool(cats);
    const hit = cacheMod.readPayload(fp.key);
    const subj = profile.topConcepts.slice(0, 3).map(([c]) => c).join(' · ');
    const label2 = `基于阅读与收藏${cats.length || subj ? `（${[cats.join(' / '), subj].filter(Boolean).join(' · ')}）` : ''}${tag}`;
    if (!hit) return { label: label2, items: [], needsUpdate: true, updatedAt: null, profile: summary, cache: { status: 'none' } };
    const cands = hit.payload.items.filter((p) => inRangeDays(p, days));
    const res = recommender.rankForYou(cands, limit, profile);
    return { label: label2, items: decorateItems(res.items.slice(0, limit)), profile: res.profile, needsUpdate: false, updatedAt: hit.fetchedAt, cache: { status: 'local' } };
  }

  // 热门 / 领域 / 会议·期刊 / 学者：只读本地池 + 本地切片（数量/范围/已读补齐）
  const p = poolForRequest({ areaId, venueId, authorId });
  const hit = cacheMod.readPayload(p.key);
  if (!hit) return empty();
  return { label, items: decorateItems(sliceLocal(hit.payload.items, limit, days)), needsUpdate: false, updatedAt: hit.fetchedAt, cache: { status: 'local' } };
}

// 显式「更新」：用户点击按钮才调用——并行从 arXiv（当前来源）与 Papers with Code（趋势列表）拉取
// 两个渠道都按 arxiv_id 合并写入同一本地库，再返回第一页本地推荐流；任一渠道失败不影响另一渠道入库
// 同时后台刷新 PwC 目录快照（方法/任务/会议/趋势，带 TTL；失败保留旧目录，不影响更新结果）
export async function updateFeed(args = {}) {
  const before = new Set(cacheMod.listPapers().map((paper) => paper.arxiv_id));
  const result = await performFeedUpdate(args);
  cacheMod.flushNow();
  const after = new Set(cacheMod.listPapers().map((paper) => paper.arxiv_id));
  return {
    ...result,
    libraryTotal: after.size,
    addedPapers: [...after].filter((id) => !before.has(id)).length,
    removedPapers: [...before].filter((id) => !after.has(id)).length,
  };
}

async function performFeedUpdate({ mode = 'trending', areaId = null, venueId = null, authorId = null, methodId = null, taskId = null, paperId = null, session = null, count = 30, rangeDays = 0 } = {}) {
  const pullSize = Math.max(10, Math.min(Number(count) || 100, 100));
  const days = Math.max(0, Number(rangeDays) || 0);
  // 目录快照后台同步（不阻塞更新返回）
  activeCatalogRefreshes++;
  catalogMod.syncCatalog({ force: false }).catch(() => {}).finally(() => { activeCatalogRefreshes--; });
  // —— 探索页实体流（方法 / 任务 / PwC 会议）：主源 = Papers with Code 实体论文接口；失败回退 arXiv ——
  const entity = pwcEntityOf({ methodId, taskId, venueId });
  if (entity) {
    let pwcErr = null;
    if (pwcEnabled()) {
      try {
        const r = await pullPwcEntity(entity, pullSize);
        const base = await getFeedPage({ ...entity.poolArg, limit: 20, rangeDays: days });
        return { ...base, pwcMerged: r.merged, primarySource: 'pwc', pwcTotal: r.totalCount };
      } catch (e) {
        pwcErr = e;
      }
    }
    // 回退 arXiv（PwC 失败或 pwcEnabled=false 时）：仍按实体检索式拉取
    try {
      const p = poolForRequest({ methodId, taskId, venueId }, pullSize);
      await updatePool(p.key, () => p.load('high'));
      const base = await getFeedPage({ ...entity.poolArg, mode, limit: 20, rangeDays: days });
      const out = { ...base, pwcMerged: 0, primarySource: 'arxiv' };
      if (pwcErr) {
        out.pwcFallback = true;
        out.pwcError = String(pwcErr?.message || pwcErr);
      }
      return out;
    } catch (e2) {
      if (pwcErr) throw new Error(`更新失败：Papers with Code：${pwcErr?.message || pwcErr}；arXiv 备用源：${e2?.message || e2}`);
      throw e2;
    }
  }
  // 其他来源（热门 / 领域 / 学者 / 随机 / 为你推荐 / 专场）：arXiv 主渠道 + PwC 趋势渠道并行
  const pwcTask = pullPwcTrending(pullSize).then(
    (r) => ({ ok: true, merged: r.merged || 0 }),
    (e) => ({ ok: false, merged: 0, error: String(e?.message || e) }),
  );
  // 渠道一（arXiv）：按当前来源拉取 pullSize 篇到本地池/本地库
  let arxivRes = null;
  let arxivErr = null;
  try {
    if (paperId) {
      const t = poolForRequest({}, pullSize);
      await updatePool(t.key, () => t.load('high'));
      arxivRes = await getFeedPage({ paperId, limit: 20, rangeDays: days });
    } else if (session && session.venue && session.type) {
      const sp = sessionPool(session, pullSize);
      await updatePool(sp.key, () => sp.load('high'));
      arxivRes = await getFeedPage({ session, limit: 20, rangeDays: days });
    } else if (mode === 'random' && !areaId && !venueId && !authorId && !methodId && !taskId) {
      const r = await randomPoolTask(days, 'high', pullSize);
      await updatePool(r.key, r.load);
      arxivRes = await getFeedPage({ mode: 'random', limit: 20, rangeDays: days });
    } else if (mode === 'foryou' && !areaId && !venueId && !authorId && !methodId && !taskId) {
      const profile = recommender.buildProfile();
      if (profile.stage === 'cold') {
        const t = poolForRequest({}, pullSize);
        await updatePool(t.key, () => t.load('high'));
      } else {
        const fp = foryouPool(foryouCats(profile), pullSize);
        await updatePool(fp.key, () => fp.load('high'));
      }
      arxivRes = await getFeedPage({ mode: 'foryou', limit: 20, rangeDays: days });
    } else {
      const p = poolForRequest({ areaId, venueId, authorId, methodId, taskId }, pullSize);
      await updatePool(p.key, () => p.load('high'));
      arxivRes = await getFeedPage({ areaId, venueId, authorId, methodId, taskId, mode, limit: 20, rangeDays: days });
    }
  } catch (e) {
    arxivErr = e;
  }
  const pwc = await pwcTask;
  if (arxivErr && (!pwc.ok || !pwc.merged)) throw arxivErr;
  if (arxivErr) {
    // arXiv 失败但 PwC 已合并入库：返回本地最新第一页并携带 arxivError 供界面提示
    const base = await getFeedPage({ mode, areaId, venueId, authorId, methodId, taskId, paperId, session, limit: 20, rangeDays: days });
    return { ...base, pwcMerged: pwc.merged, arxivError: String(arxivErr?.message || arxivErr) };
  }
  const out = { ...arxivRes, pwcMerged: pwc.merged };
  if (!pwc.ok) out.pwcError = pwc.error;
  return out;
}

// ---------------------------------------------------------------- 收藏 / 收藏夹 / 笔记 / 历史
function cleanFolderName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 30);
}
function ensureFolderMap() {
  if (!store.folders || typeof store.folders !== 'object' || Array.isArray(store.folders)) store.folders = {};
  return store.folders;
}
function folderExists(id) {
  return !!(id && ensureFolderMap()[id]);
}
export function saveFavorite({ paper, folderId = '' } = {}) {
  if (!paper || !paper.arxiv_id) throw new Error('无效的论文');
  const fid = folderExists(folderId) ? folderId : '';
  if (!store.favorites[paper.arxiv_id]) {
    store.favorites[paper.arxiv_id] = { paper, note: '', savedAt: nowIso(), folderId: fid };
    saveStore();
  }
  return { saved: true, count: Object.keys(store.favorites).length };
}
export function removeFavorite(id) {
  if (store.favorites[id]) { delete store.favorites[id]; saveStore(); }
  return { count: Object.keys(store.favorites).length };
}
export function updateNote(id, note = '') {
  const f = store.favorites[id];
  if (f) { f.note = String(note).slice(0, 3000); f.noteUpdatedAt = nowIso(); saveStore(); }
  return { ok: !!f };
}
// —— 收藏夹（用户自定义名称；收藏论文可归入一个收藏夹，folderId 为空表示未分类）
export function createFolder({ name } = {}) {
  const nm = cleanFolderName(name);
  if (!nm) throw new Error('请输入收藏夹名称');
  const folders = ensureFolderMap();
  if (Object.values(folders).some((f) => f && f.name === nm)) throw new Error('已存在同名收藏夹');
  const id = `fld_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const folder = { id, name: nm, createdAt: Date.now() };
  folders[id] = folder;
  saveStore();
  return { ok: true, folder };
}
export function renameFolder({ id, name } = {}) {
  const nm = cleanFolderName(name);
  if (!nm) throw new Error('请输入收藏夹名称');
  const folders = ensureFolderMap();
  const target = folders[id];
  if (!target) throw new Error('收藏夹不存在');
  if (Object.values(folders).some((f) => f && f.id !== id && f.name === nm)) throw new Error('已存在同名收藏夹');
  target.name = nm;
  target.updatedAt = Date.now();
  saveStore();
  return { ok: true, folder: target };
}
export function removeFolder(id) {
  const folders = ensureFolderMap();
  if (!folders[id]) throw new Error('收藏夹不存在');
  delete folders[id];
  let moved = 0;
  for (const f of Object.values(store.favorites)) {
    if (f && f.folderId === id) { f.folderId = ''; moved += 1; }
  }
  saveStore();
  return { ok: true, moved };
}
export function setFavoriteFolder({ id, folderId = '' } = {}) {
  const fav = store.favorites[id];
  if (!fav) throw new Error('收藏不存在');
  if (folderId && !folderExists(folderId)) throw new Error('收藏夹不存在');
  fav.folderId = folderId || '';
  saveStore();
  return { ok: true };
}
export function getFolders() {
  ensureFolderMap();
  const items = Object.values(store.favorites);
  const folders = Object.values(store.folders)
    .filter((f) => f && f.id && f.name)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map((f) => ({ id: f.id, name: f.name, createdAt: f.createdAt || 0, count: items.filter((it) => it && it.folderId === f.id).length }));
  return { folders };
}
export function getLibrary() {
  ensureFolderMap();
  const items = Object.values(store.favorites)
    .map((f) => ({ ...f, folderId: folderExists(f.folderId) ? f.folderId : '', paper: decoratePaper(f.paper), tags: f.paper.tags || [] }))
    .sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  const folders = Object.values(store.folders)
    .filter((f) => f && f.id && f.name)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map((f) => ({ id: f.id, name: f.name, createdAt: f.createdAt || 0, count: items.filter((it) => it.folderId === f.id).length }));
  return { items, folders, count: items.length };
}
export function recordSeen(paper = {}) {
  if (!paper.arxiv_id) return { ok: false };
  const hist = store.history;
  const idx = hist.findIndex((h) => h.id === paper.arxiv_id);
  if (idx >= 0) hist.splice(idx, 1);
  hist.push({ id: paper.arxiv_id, title: paper.title || '', cats: paper.categories || [], ts: Date.now() });
  if (hist.length > 300) hist.splice(0, hist.length - 300);
  saveStore();
  return { ok: true };
}

// ---------------------------------------------------------------- 下载目录（用户可选）
function defaultDownloadDir() {
  return path.join(dataDir, 'pdfs');
}
function resolveDownloadDir() {
  const custom = store.settings && typeof store.settings.downloadDir === 'string' ? store.settings.downloadDir.trim() : '';
  return custom || defaultDownloadDir();
}
// 校验并保存用户选择的下载目录（绝对路径、自动创建、写权限探测）
export function setDownloadDir(dir) {
  const raw = String(dir || '').trim();
  if (!raw) throw new Error('目录不能为空');
  const abs = path.resolve(raw);
  try {
    fs.mkdirSync(abs, { recursive: true });
    const probe = path.join(abs, `.ariadne-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
  } catch (err) {
    throw new Error(`目录不可写：${abs}（${err?.code || err?.message || err}）`);
  }
  store.settings.downloadDir = abs;
  saveStore();
  return { ok: true, dir: abs, custom: true };
}
export function resetDownloadDir() {
  store.settings.downloadDir = '';
  saveStore();
  return { ok: true, dir: defaultDownloadDir(), custom: false };
}

// ---------------------------------------------------------------- 下载队列（串行 + 间隔）
export function startDownload({ arxivId, pdfUrl, title } = {}) {
  if (!arxivId) throw new Error('缺少论文编号');
  const exist = store.downloads[arxivId];
  if (exist && (exist.status === 'done' || exist.status === 'downloading' || exist.status === 'queued')) {
    return { queued: false, status: exist.status };
  }
  store.downloads[arxivId] = {
    id: arxivId, title: title || '', pdfUrl: pdfUrl || `https://arxiv.org/pdf/${arxivId}`,
    status: 'queued', bytes: 0, path: '', error: '', updatedAt: nowIso(),
  };
  saveStore();
  state.queue.push(store.downloads[arxivId]);
  processDownloads();
  return { queued: true, status: 'queued' };
}

async function processDownloads() {
  if (state.downloading) return;
  state.downloading = true;
  try {
    while (state.queue.length) {
      const job = state.queue.shift();
      const rec = store.downloads[job.id];
      if (!rec || rec.status === 'done') continue;
      rec.status = 'downloading'; rec.error = ''; rec.bytes = 0; rec.updatedAt = nowIso();
      state.progress[rec.id] = { got: 0, total: 0, pct: 0 };
      saveStore();
      try {
        const res = await httpGet(rec.pdfUrl, 180000);
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length')) || 0;
        const chunks = [];
        let got = 0;
        let lastSave = Date.now();
        const reader = res.body.getReader(); // 流式读取，边下边更新进度
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          chunks.push(value);
          got += value.length;
          state.progress[rec.id] = { got, total, pct: total ? Math.min(100, Math.round((got / total) * 100)) : 0 };
          rec.bytes = got;
          if (Date.now() - lastSave > 800) { rec.updatedAt = nowIso(); saveStore(); lastSave = Date.now(); }
        }
        state.progress[rec.id] = { got, total: total || got, pct: 100 };
        const buf = Buffer.concat(chunks);
        if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('返回内容不是 PDF');
        const dir = resolveDownloadDir();
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${rec.id.replace(/[\\/:*?"<>|\s]+/g, '_')}.pdf`);
        fs.writeFileSync(file, buf);
        Object.assign(rec, { status: 'done', bytes: buf.length, path: file, error: '', updatedAt: nowIso() });
      } catch (err) {
        Object.assign(rec, { status: 'failed', error: String(err?.message || err).slice(0, 200), updatedAt: nowIso() });
      } finally {
        delete state.progress[rec.id];
      }
      saveStore();
      await sleep(1500);
    }
  } finally { state.downloading = false; }
}

export function getDownloads() {
  const dir = resolveDownloadDir();
  const raw = Object.values(store.downloads).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const counts = { queued: 0, downloading: 0, done: 0, failed: 0 };
  const items = raw.map((d) => {
    counts[d.status] = (counts[d.status] || 0) + 1;
    if (d.status === 'downloading') {
      const p = state.progress[d.id] || { got: d.bytes || 0, total: 0, pct: 0 };
      return { ...d, bytes: p.got || d.bytes || 0, progress: p };
    }
    return { ...d, progress: d.status === 'done' ? { got: d.bytes || 0, total: d.bytes || 0, pct: 100 } : null };
  });
  return { items, counts, dir, defaultDir: defaultDownloadDir(), custom: dir !== defaultDownloadDir() };
}

// 在系统文件管理器中打开 PDF 保存目录（Electron 与预览服务器都跑在本机）
export function openDownloadsDir() {
  const dir = resolveDownloadDir();
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.resolve(dir);
  try {
    const [cmd, args] = process.platform === 'win32' ? ['explorer', [abs]]
      : process.platform === 'darwin' ? ['open', [abs]] : ['xdg-open', [abs]];
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, dir: abs };
  } catch (err) {
    return { ok: false, dir: abs, error: String(err?.message || err) };
  }
}

export function getStats() {
  const dl = getDownloads().counts;
  return { favorites: Object.keys(store.favorites).length, history: store.history.length, downloads: dl, cache: cacheMod.getCacheStats() };
}

// 退出前同步刷盘（Electron before-quit 调用），避免 400ms 去抖窗口内丢失最近缓存写入
export function flushCacheNow() {
  cacheMod.flushNow();
}

export function changeDataDirectory(target, saveLocation = () => {}) {
  if (process.env.ARIADNE_DATA || process.env.PAPERTOK_DATA) throw new Error('当前数据目录由 ARIADNE_DATA 环境变量固定');
  if (research.isResearchBusy() || cacheMod.isCacheBusy() || state.downloading || state.queue.length || activeCatalogRefreshes || activeDispatches || semantic?.isBusy() || agent?.isBusy()) {
    throw new Error('请等待研究、下载及语义索引等后台操作结束后再迁移数据目录');
  }
  const requested = String(target || '').trim();
  if (!requested) throw new Error('请选择有效的数据目录');
  const resolved = path.resolve(requested);
  if (resolved === path.parse(resolved).root) throw new Error('请选择有效的数据目录');
  let parent = path.dirname(resolved);
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
  const next = path.join(fs.realpathSync(parent), path.relative(parent, resolved));
  const source = fs.realpathSync(dataDir);
  const samePath = process.platform === 'win32'
    ? source.toLocaleLowerCase() === next.toLocaleLowerCase()
    : source === next;
  if (samePath) return { dataDir: source, changed: false };
  const isWithin = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  };
  if (isWithin(source, next) || isWithin(next, source)) {
    throw new Error('新目录不能位于当前数据目录内部，也不能包含当前数据目录');
  }
  if (fs.existsSync(next)) {
    const targetStat = fs.lstatSync(next);
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory() || fs.readdirSync(next).length) throw new Error('目标目录必须是空的普通文件夹，避免覆盖现有数据');
  }
  fs.mkdirSync(path.dirname(next), { recursive: true });
  cacheMod.flushNow();
  storage.close();
  storage = null;
  let stage = '';
  try {
    stage = `${next}.ariadne-move-${randomUUID()}`;
    fs.cpSync(source, stage, { recursive: true, errorOnExist: true, force: false });
    if (fs.existsSync(next)) fs.rmdirSync(next);
    fs.renameSync(stage, next);
    init(next);
    for (const record of Object.values(store.downloads)) {
      if (record.path && isWithin(source, record.path)) record.path = path.join(next, path.relative(source, record.path));
    }
    if (store.settings.downloadDir && isWithin(source, store.settings.downloadDir)) {
      store.settings.downloadDir = path.join(next, path.relative(source, store.settings.downloadDir));
    }
    saveStore();
    saveLocation(next);
    return { dataDir: next, changed: true };
  } catch (error) {
    if (stage && fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
    if (storage) {
      storage.close();
      storage = null;
    }
    init(source);
    throw new Error(`迁移数据目录失败：${error?.message || error}`);
  }
}

export function getDataDirectory() {
  return path.resolve(dataDir);
}

export function setResearchApiKey(value, persist) {
  return research.setResearchApiKey(value, persist);
}

export function setResearchApiKeys(keys, legacyKey) {
  return research.loadResearchApiKeys(keys, legacyKey);
}

export function saveResearchModel(value, persistKey) {
  return research.saveResearchModel(value, persistKey);
}

export function removeResearchModel(id, persistKey) {
  return research.removeResearchModel(id, persistKey);
}

export function setResearchSettings(value, persistKey) {
  return research.setResearchSettings(value, persistKey);
}

// 本地论文库检索（引用论文选择器）：只在已缓存的论文中按标题/作者/ID 过滤
export function searchLibraryPapers({ query = '', limit = 30 } = {}) {
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const max = Math.max(1, Math.min(Number(limit) || 30, 60));
  return cacheMod.listPapers()
    .filter((paper) => !terms.length || terms.every((term) => `${paper.title || ''} ${(paper.authors || []).join(' ')} ${paper.arxiv_id || ''}`.toLowerCase().includes(term)))
    .sort((a, b) => String(b.published || '').localeCompare(String(a.published || '')))
    .slice(0, max)
    .map((paper) => ({
      arxiv_id: paper.arxiv_id, title: paper.title,
      authors: (paper.authors || []).slice(0, 8), published: paper.published || '',
      abstract: String(paper.abstract || '').slice(0, 300),
    }));
}

export async function readResearchFiles(paths) {
  return attachMod.readAttachments(paths);
}

// ---------------------------------------------------------------- 统一分发（IPC 与 HTTP 共用）
let activeDispatches = 0;
let activeCatalogRefreshes = 0;
const HANDLERS = {
  getTaxonomy: () => getTaxonomy(),
  getFeed: (args) => getFeed(args || {}),
  getFeedPage: (args) => getFeedPage(args || {}),
  enrichPaper: (args) => enrichPaper(args || {}),
  getPwcStatus: () => getPwcStatus(),
  getCatalog: () => catalogMod.getCatalog(),
  syncCatalog: (args) => catalogMod.syncCatalog(args || {}),
  search: (args) => { const result = search(args || {}); semantic?.scheduleSweep(4000); return result; },
  saveFavorite: (args) => { const result = saveFavorite(args || {}); semantic?.scheduleSweep(); return result; },
  removeFavorite: (id) => removeFavorite(id),
  updateNote: (id, note) => updateNote(id, note),
  createFolder: (args) => createFolder(args || {}),
  renameFolder: (args) => renameFolder(args || {}),
  removeFolder: (id) => removeFolder(id),
  setFavoriteFolder: (args) => setFavoriteFolder(args || {}),
  getFolders: () => getFolders(),
  getLibrary: () => getLibrary(),
  recordSeen: (p) => recordSeen(p || {}),
  startDownload: (args) => startDownload(args || {}),
  getDownloads: () => getDownloads(),
  openDownloadsDir: () => openDownloadsDir(),
  setDownloadDir: (dir) => setDownloadDir(dir),
  resetDownloadDir: () => resetDownloadDir(),
  trackEvent: (evt) => recommender.trackEvent(evt || {}),
  getProfileSummary: () => recommender.getProfileSummary(),
  updateFeed: (args) => { const result = updateFeed(args || {}); semantic?.scheduleSweep(4000); return result; },
  addCustomArea: (args) => addCustomArea(args || {}),
  removeCustomArea: (id) => removeCustomArea(id),
  addCustomAuthor: (args) => addCustomAuthor(args || {}),
  removeCustomAuthor: (id) => removeCustomAuthor(id),
  clearCache: () => cacheMod.clearCache(),
  getCacheStats: () => cacheMod.getCacheStats(),
  getNetworkInfo: () => getNetworkInfo(),
  getStats: () => getStats(),
  researchStart: (args) => research.startResearch(args || {}),
  researchList: () => research.listResearchTasks(),
  researchGet: (id) => research.getResearchTask(id),
  researchResume: (args) => research.resumeResearch(args || {}),
  researchCancel: (id) => research.cancelResearch(id),
  researchSettingsGet: () => research.getResearchSettings(),
  researchSettingsSet: (args) => research.setResearchSettings(args || {}),
  researchProjects: () => research.listResearchProjects(),
  researchProjectCreate: (args) => research.createResearchProject(args || {}),
  researchProjectRename: (args) => research.renameResearchProject(args || {}),
  researchProjectDelete: (id) => research.deleteResearchProject(id),
  researchConversationRename: (args) => research.renameResearchConversation(args || {}),
  researchConversationDelete: (id) => research.deleteResearchConversation(id),
  researchConversationMove: (args) => research.moveResearchConversation(args),
  researchModelList: () => research.listResearchModels(),
  researchModelSave: (args) => research.saveResearchModel(args || {}),
  researchModelRemove: (id) => research.removeResearchModel(id),
  researchModelActivate: (id) => research.activateResearchModel(id),
  researchLibraryPapers: (args) => searchLibraryPapers(args || {}),
  researchReadFiles: (paths) => readResearchFiles(paths),
  embeddingsStatus: () => requireSemantic().status(),
  embeddingsConfigure: (args) => requireSemantic().saveConfig(args || {}),
  embeddingsDownloadModel: () => requireSemantic().downloadModel(),
  agentThreads: () => requireAgent().listThreads(),
  agentThread: (id) => requireAgent().getThread(id),
  agentStart: (args) => requireAgent().start(args || {}),
  agentResume: (args) => requireAgent().resume(args || {}),
  agentRewind: (args) => requireAgent().rewind(args || {}),
  agentRerun: (args) => requireAgent().rerun(args || {}),
  agentCancel: (id) => requireAgent().cancel(id),
  agentThreadRename: (args) => requireAgent().renameThread(args || {}),
  agentThreadDelete: (id) => requireAgent().deleteThread(id),
  agentTrace: (runId) => requireAgent().getTrace(runId),
  agentAuditExport: (runId) => requireAgent().auditExport(runId),
  agentMemories: (args) => requireAgent().listMemories(args || {}),
  agentMemorySave: (args) => requireAgent().saveMemory(args || {}),
  agentMemoryDelete: (id) => requireAgent().deleteMemory(id),
  getDataDirectory: () => ({ dataDir: getDataDirectory() }),
};

function requireSemantic() {
  if (!semantic) throw new Error('语义检索服务尚未初始化');
  return semantic;
}

function requireAgent() {
  if (!agent) throw new Error('知识 Agent 尚未初始化');
  return agent;
}

export async function dispatch(method, args = []) {
  const fn = HANDLERS[method];
  if (!fn) throw new Error(`未知方法：${method}`);
  activeDispatches++;
  try { return await fn(...(Array.isArray(args) ? args : [args])); }
  finally { activeDispatches--; }
}
