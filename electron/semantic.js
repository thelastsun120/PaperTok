// 语义检索服务：配置管理、本地嵌入、摘要与全文片段索引、混合检索（BM25 + 向量 + RRF + 重排）。
// 任何一步失败都只记录错误并退回 BM25，不阻塞研究任务；关闭时零外部依赖、零网络请求。
import fs from 'node:fs';
import path from 'node:path';
import {
  EMBEDDING_MODELS, DEFAULT_EMBEDDING_MODEL, getEmbeddingModel, contentHash,
  ensureLocalExtractor, embedLocal, hasLocalExtractor, modelCached, localModelError,
  releaseLocalExtractor, releaseLocalExtractors,
} from './embeddings.js';
import { createVectorStore } from './vectorstore.js';
import { rrfFuse, fusePassages } from './hybrid.js';
import { rankPassages, chunkPages, FULLTEXT_PASSAGE_LIMIT, FULLTEXT_CACHE_VERSION } from './fulltext.js';

const PAPER_BATCH = 16;
const FULLTEXT_FILE_LIMIT = 500;

function abortError() {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

// 旧版配置里的 mode=api 已下线，归一化时一律回退为关闭
function normalizeConfig(raw = {}) {
  return {
    mode: raw.mode === 'local' ? 'local' : 'off',
    model: EMBEDDING_MODELS.some((item) => item.id === raw.model) ? raw.model : DEFAULT_EMBEDDING_MODEL,
  };
}

function paperEmbeddingText(paper) {
  return `${paper?.title || ''}\n\n${paper?.abstract || ''}`;
}

function chunkEmbeddingText(title, text) {
  return title ? `${title}\n${text}` : String(text || '');
}

export function createSemanticService({
  storage, dataDir, fulltextCacheDir = path.join(dataDir, 'fulltext'), embedOverride = null,
}) {
  if (!storage?.db) throw new Error('语义检索服务缺少存储');
  const db = storage.db;
  const vectorStore = createVectorStore({ storage });
  const cacheDir = fulltextCacheDir;
  let config = normalizeConfig(storage.readEmbeddingConfig() || {});
  let disposed = false;

  const runtime = {
    extractorLoaded: hasLocalExtractor(dataDir, config.model) ? config.model : '',
    download: { active: false, file: '', percent: 0 },
    modelError: '',
    lastError: '',
  };
  const indexState = { running: false, processed: 0, failed: 0, queued: 0, lastError: '', updatedAt: 0 };
  const queue = [];
  const queuedKeys = new Set();
  let workerPromise = null;
  // 配置代际：切换模型或关闭语义检索时递增，作废进行中的旧模型索引任务，避免新旧模型向量混写
  let generation = 0;
  let sweepTimer = null;
  let periodicTimer = null;

  function persistConfig() {
    try { storage.writeEmbeddingConfig(config); } catch { /* 配置落盘失败不阻塞本次使用 */ }
  }

  function effectiveModelId() {
    return config.mode === 'local' ? config.model : '';
  }

  function canUseSemantic() {
    if (config.mode !== 'local') return false;
    return Boolean(embedOverride) || hasLocalExtractor(dataDir, config.model) || modelCached(dataDir, config.model);
  }

  function getConfigView() {
    return { mode: config.mode, model: config.model };
  }

  const PROGRESS_FILE = '计算向量';

  async function loadLocalModel(modelId = config.model) {
    runtime.modelError = '';
    runtime.download = { active: true, file: '准备模型…', percent: 0 };
    try {
      await ensureLocalExtractor({
        dataDir, modelId,
        onProgress: (p) => {
          runtime.download = { active: true, file: p?.file || '模型文件', percent: Number(p?.percent) || 0 };
        },
      });
      if (config.model === modelId) runtime.extractorLoaded = modelId;
      runtime.download = { active: false, file: '', percent: 100 };
    } catch (error) {
      runtime.download = { active: false, file: '', percent: 0 };
      runtime.modelError = String(error?.message || error || '模型加载失败').slice(0, 240);
      throw error;
    }
  }

  async function embedTexts(texts, kind = 'passage', { signal, modelId = '' } = {}) {
    const targetModel = modelId || config.model;
    if (embedOverride) return embedOverride(texts, { kind, signal, modelId: targetModel });
    if (config.mode !== 'local') throw new Error('语义检索未开启');
    const cached = hasLocalExtractor(dataDir, targetModel) || modelCached(dataDir, targetModel);
    if (!cached) throw new Error('本地嵌入模型尚未下载，请先在设置中下载模型');
    if (!hasLocalExtractor(dataDir, targetModel)) await loadLocalModel(targetModel);
    try {
      return await embedLocal({
        dataDir, modelId: targetModel, texts, kind, signal,
        onProgress: (p) => {
          if (p?.stage === 'embed') runtime.download = { active: true, file: PROGRESS_FILE, percent: p.total ? Math.round((p.done / p.total) * 100) : 0 };
        },
      });
    } finally {
      if (runtime.download.active && runtime.download.file === PROGRESS_FILE) runtime.download = { active: false, file: '', percent: 100 };
    }
  }

  async function embedQuery(text, signal) {
    const modelId = effectiveModelId();
    const [vector] = await embedTexts([String(text || '')], 'query', { signal, modelId });
    if (!vector || !vector.length) throw new Error('查询向量为空');
    if (modelId !== effectiveModelId()) throw new Error('嵌入模型已切换，请重试');
    return vector;
  }

  // 确保某篇论文当前切块都有对应当前模型的向量：按内容哈希跳过未变化块，清理旧切块，缺的批量嵌入后写入向量库
  async function ensureChunkVectors({ paperId, title = '', chunks = [], signal }) {
    if (!paperId || !Array.isArray(chunks) || !chunks.length) return { modelId: '', written: 0 };
    const modelId = effectiveModelId();
    if (!modelId) throw new Error('语义检索未开启');
    const rows = db.prepare("SELECT chunk_id, content_hash FROM embeddings WHERE kind='chunk' AND model_id=? AND paper_id=?").all(modelId, paperId);
    const existing = new Map(rows.map((row) => [Number(row.chunk_id), row.content_hash]));
    const wanted = new Set();
    const missing = [];
    for (const chunk of chunks) {
      if (!chunk || !chunk.text) continue;
      wanted.add(chunk.id);
      const text = chunkEmbeddingText(title, chunk.text);
      const hash = contentHash(text);
      if (existing.get(chunk.id) === hash) continue;
      missing.push({ chunk, text, hash });
    }
    const staleIds = [...existing.keys()].filter((id) => !wanted.has(id));
    if (staleIds.length) {
      vectorStore.deleteByIds(staleIds.map((id) => `chunk:${modelId}:${paperId}#${id}`));
    }
    if (!missing.length) return { modelId, written: 0 };
    const vectors = await embedTexts(missing.map((item) => item.text), 'passage', { signal, modelId });
    if (vectors.length !== missing.length) throw new Error('向量数量与片段数量不一致');
    // 嵌入期间切换了模型：结果属于旧模型，直接丢弃，避免错写到新模型分区
    if (effectiveModelId() !== modelId) return { modelId, written: 0, discarded: true };
    vectorStore.upsert(missing.map((item, i) => ({
      id: `chunk:${modelId}:${paperId}#${item.chunk.id}`,
      kind: 'chunk', modelId, dim: vectors[i].length, paperId,
      chunkId: item.chunk.id, page: item.chunk.page ?? null, hash: item.hash, vector: vectors[i],
    })));
    return { modelId, written: missing.length };
  }

  // 研究助手全文阶段的混合取片段：返回 null 表示未启用/不可用（上层退回纯 BM25），返回 [] 表示两路都没命中
  async function pickPassages(ctx = {}) {
    const chunks = ctx.chunks || [];
    if (!chunks.length) return null;
    if (!canUseSemantic()) return null;
    const signal = ctx.signal;
    try {
      const lexicalText = [ctx.title, ...(ctx.queries || []), ctx.question].filter(Boolean).join(' ');
      const bm25 = rankPassages(chunks, lexicalText);
      await ensureChunkVectors({ paperId: ctx.paperId, title: ctx.title, chunks, signal });
      if (signal?.aborted) throw abortError();
      const parts = [ctx.title, ...(ctx.queries || [])];
      // 多语言模型（e5）支持中文问题直接检索，其余模型只拼标题与规划阶段生成的英文检索词
      if (getEmbeddingModel(config.model).multilingual) parts.push(ctx.question);
      const queryText = parts.filter(Boolean).join('\n') || ctx.question || '';
      const queryVector = await embedQuery(queryText, signal);
      if (signal?.aborted) throw abortError();
      const modelId = effectiveModelId();
      const denseHits = vectorStore.search({ kind: 'chunk', modelId, vector: queryVector, paperId: ctx.paperId, limit: 24 });
      const denseRanked = denseHits
        .filter((hit) => hit.chunkId !== null && hit.chunkId !== undefined)
        .map((hit) => ({ id: Number(hit.chunkId), score: hit.score }));
      const picked = fusePassages({ chunks, bm25Ranked: bm25, denseRanked, limit: FULLTEXT_PASSAGE_LIMIT });
      runtime.lastError = '';
      return picked;
    } catch (error) {
      if (signal?.aborted) throw error;
      runtime.lastError = String(error?.message || error || '混合检索失败').slice(0, 240);
      return null;
    }
  }

  // 本地库候选论文召回：BM25 结果与摘要向量 Top20 做 RRF 融合，失败时原样返回 BM25 结果
  async function hybridPaperSearch(queryText, bm25Rows, limit = 12) {
    const base = Array.isArray(bm25Rows) ? bm25Rows : [];
    if (!canUseSemantic()) return base.slice(0, limit);
    try {
      const queryVector = await embedQuery(queryText);
      const modelId = effectiveModelId();
      const denseHits = vectorStore.search({ kind: 'paper', modelId, vector: queryVector, limit: 20 });
      if (!denseHits.length) return base.slice(0, limit);
      const bm25Ids = base.map((paper) => paper.arxiv_id || paper.id).filter(Boolean);
      const denseIds = denseHits.map((hit) => hit.paperId).filter(Boolean);
      const fused = rrfFuse([bm25Ids, denseIds], { k: 60, limit: limit + 5 });
      const byId = new Map(base.map((paper) => [paper.arxiv_id || paper.id, paper]));
      const missing = fused.map((item) => item.id).filter((id) => !byId.has(id));
      if (missing.length) {
        for (const payload of storage.readPaperPayloads(missing)) {
          const id = payload.arxiv_id || payload.id;
          if (id && !byId.has(id)) byId.set(id, payload);
        }
      }
      return fused.map((item) => byId.get(item.id)).filter(Boolean).slice(0, limit);
    } catch (error) {
      runtime.lastError = String(error?.message || error || '论文向量检索失败').slice(0, 240);
      return base.slice(0, limit);
    }
  }

  function listFulltextFiles() {
    let names = [];
    try { names = fs.readdirSync(cacheDir).filter((name) => name.endsWith(`.${FULLTEXT_CACHE_VERSION}.json`)); } catch { return []; }
    const out = [];
    for (const file of names.slice(0, FULLTEXT_FILE_LIMIT)) {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(cacheDir, file), 'utf8'));
        const arxivId = String(record?.arxivId || '').trim();
        if (!arxivId || !Array.isArray(record?.pages) || !record.pages.length) continue;
        out.push({ file: path.join(cacheDir, file), arxivId });
      } catch { /* 损坏的缓存跳过 */ }
    }
    return out;
  }

  function isCancelled() {
    return disposed || config.mode === 'off';
  }

  function queueJob(job) {
    if (queuedKeys.has(job.key)) return false;
    queuedKeys.add(job.key);
    queue.push(job);
    return true;
  }

  function stopQueue() {
    queue.length = 0;
    queuedKeys.clear();
    indexState.running = false;
    indexState.queued = 0;
  }

  function refreshCounters() {
    indexState.queued = queue.length;
    indexState.updatedAt = Date.now();
  }

  async function runWorker(gen) {
    while (queue.length && !isCancelled() && canUseSemantic() && gen === generation) {
      const head = queue[0];
      try {
        if (head.type === 'paper') {
          const batch = [];
          while (queue.length && queue[0].type === 'paper' && batch.length < PAPER_BATCH) batch.push(queue.shift());
          refreshCounters();
          const modelId = effectiveModelId();
          if (!modelId) throw new Error('语义检索未开启');
          const vectors = await embedTexts(batch.map((job) => job.text), 'passage', { modelId });
          if (vectors.length !== batch.length) throw new Error('向量数量与论文数量不一致');
          // 嵌入期间切换了模型或关闭语义检索：丢弃旧模型结果，由换模型后的自动重扫补齐
          if (gen !== generation || modelId !== effectiveModelId()) break;
          vectorStore.upsert(batch.map((job, i) => ({
            id: `paper:${modelId}:${job.paperId}`, kind: 'paper', modelId, dim: vectors[i].length,
            paperId: job.paperId, chunkId: null, page: null, hash: job.hash, vector: vectors[i],
          })));
          for (const job of batch) queuedKeys.delete(job.key);
          indexState.processed += batch.length;
        } else if (head.type === 'chunks') {
          const job = queue.shift();
          refreshCounters();
          let record = null;
          try { record = JSON.parse(await fs.promises.readFile(job.file, 'utf8')); } catch { record = null; }
          let discarded = false;
          if (record?.pages?.length) {
            const chunks = chunkPages(record.pages);
            const result = await ensureChunkVectors({ paperId: job.paperId, title: job.title, chunks });
            discarded = Boolean(result?.discarded);
          }
          queuedKeys.delete(job.key);
          if (discarded || gen !== generation) break;
          indexState.processed += 1;
        } else {
          queue.shift();
        }
        indexState.lastError = '';
        refreshCounters();
      } catch (error) {
        indexState.failed += 1;
        indexState.lastError = String(error?.message || error || '索引失败').slice(0, 240);
        runtime.lastError = indexState.lastError;
        if (head?.key) queuedKeys.delete(head.key);
        if (queue[0] === head) queue.shift();
        refreshCounters();
        break;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // 扫描本地库与已缓存的全文，只把缺失或内容变化的条目排进队列；返回队列跑完的 Promise（便于测试等待）
  async function sweepLibrary() {
    if (isCancelled() || !canUseSemantic()) return;
    if (workerPromise) return workerPromise;
    const modelId = effectiveModelId();
    if (!modelId) return;

    let papers = [];
    try { papers = storage.listPapersForEmbedding(); } catch { papers = []; }
    const existing = new Map(
      db.prepare("SELECT paper_id, content_hash FROM embeddings WHERE kind='paper' AND model_id=?").all(modelId)
        .map((row) => [row.paper_id, row.content_hash]),
    );
    const present = new Set(papers.map((paper) => paper.id));
    for (const paper of papers) {
      const text = paperEmbeddingText(paper);
      const hash = contentHash(text);
      if (existing.get(paper.id) === hash) continue;
      queueJob({ type: 'paper', key: `paper:${paper.id}`, paperId: paper.id, text, hash });
    }
    // 清理已从本地库移除论文的摘要向量
    for (const paperId of existing.keys()) {
      if (!present.has(paperId)) vectorStore.deleteByPaper(paperId, { kind: 'paper', modelId });
    }
    // 已缓存但还没建全文向量的论文（每篇只做一次，变更由研究任务按需重建）
    const titles = new Map(papers.map((paper) => [paper.id, paper.title]));
    for (const entry of listFulltextFiles()) {
      const count = Number(db.prepare("SELECT COUNT(*) AS c FROM embeddings WHERE kind='chunk' AND model_id=? AND paper_id=?").get(modelId, entry.arxivId)?.c || 0);
      if (count > 0) continue;
      queueJob({ type: 'chunks', key: `chunks:${entry.arxivId}`, paperId: entry.arxivId, title: titles.get(entry.arxivId) || '', file: entry.file });
    }
    refreshCounters();
    if (!queue.length) return;
    indexState.running = true;
    const gen = generation;
    workerPromise = runWorker(gen).finally(() => {
      indexState.running = false;
      refreshCounters();
      workerPromise = null;
      // 旧代任务因切换模型被作废后，自动为新模型重新扫描并重建
      if (gen !== generation && canUseSemantic()) scheduleSweep(30);
    });
    return workerPromise;
  }

  function scheduleSweep(delay = 1200) {
    if (disposed) return;
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      if (!isCancelled()) sweepLibrary().catch(() => {});
    }, Math.max(0, delay));
    sweepTimer.unref?.();
  }

  function saveConfig(patch = {}) {
    const next = { ...config };
    if (patch.mode !== undefined) {
      if (!['off', 'local'].includes(patch.mode)) throw new Error('无效的语义检索模式');
      next.mode = patch.mode;
    }
    if (patch.model !== undefined) {
      if (!EMBEDDING_MODELS.some((item) => item.id === patch.model)) throw new Error('不支持的嵌入模型');
      next.model = patch.model;
    }
    const previous = config;
    config = normalizeConfig(next);
    const modelChanged = config.model !== previous.model;
    if (modelChanged) {
      // 更换嵌入模型：向量按模型分区存储，旧模型向量不再可用。作废旧队列/进行中任务，
      // 清理旧模型向量并释放其内存；随后的 scheduleSweep 会自动为新模型全量重建，无需手动触发。
      generation += 1;
      stopQueue();
      try { vectorStore.clear({ modelId: previous.model }); } catch { /* 清理失败不阻塞切换 */ }
      indexState.processed = 0;
      indexState.failed = 0;
      indexState.lastError = '';
      indexState.updatedAt = Date.now();
      runtime.download = { active: false, file: '', percent: 0 };
      if (previous.model) releaseLocalExtractor(dataDir, previous.model).catch(() => {});
    }
    if (runtime.extractorLoaded && runtime.extractorLoaded !== config.model) runtime.extractorLoaded = hasLocalExtractor(dataDir, config.model) ? config.model : '';
    persistConfig();
    runtime.lastError = '';
    runtime.modelError = '';
    if (config.mode === 'off') {
      generation += 1;
      stopQueue();
    } else {
      scheduleSweep(modelChanged ? 30 : 300);
    }
    return getConfigView();
  }

  async function downloadModel() {
    if (config.mode !== 'local') {
      config = { ...config, mode: 'local' };
      persistConfig();
    }
    await loadLocalModel();
    runtime.lastError = '';
    scheduleSweep(30);
    return status();
  }

  function status() {
    const modelId = effectiveModelId() || (config.mode === 'off' ? config.model : '');
    let counts = { papers: 0, chunks: 0 };
    try { counts = modelId ? vectorStore.stats(modelId) : { papers: 0, chunks: 0 }; } catch { /* ignore */ }
    let libraryPapers = 0;
    try { libraryPapers = Number(db.prepare('SELECT COUNT(*) AS c FROM papers').get()?.c || 0); } catch { /* ignore */ }
    const localCached = config.mode === 'local' && (hasLocalExtractor(dataDir, config.model) || modelCached(dataDir, config.model));
    return {
      config: getConfigView(),
      models: EMBEDDING_MODELS.map(({ id, label, note, sizeMB, dim, multilingual }) => ({ id, label, note, sizeMB, dim, multilingual })),
      available: canUseSemantic(),
      modelCached: config.mode === 'local' ? localCached : false,
      modelLoaded: config.mode === 'local' ? runtime.extractorLoaded === config.model : false,
      downloading: { ...runtime.download },
      vectorStore: { kind: vectorStore.vecAvailable ? 'sqlite-vec' : 'sqlite-scan', error: vectorStore.vecError || '' },
      counts: { papers: counts.papers, chunks: counts.chunks, libraryPapers },
      index: {
        running: indexState.running, processed: indexState.processed, failed: indexState.failed,
        queued: indexState.queued, total: indexState.processed + indexState.failed + indexState.queued,
        lastError: indexState.lastError, updatedAt: indexState.updatedAt,
      },
      error: runtime.lastError || runtime.modelError || (config.mode === 'local' ? localModelError(dataDir, config.model) : ''),
    };
  }

  function init() {
    // 启动不急着把模型常驻内存：有缺失索引时由后台队列按需加载；没有待办就直接空闲
    if (canUseSemantic()) scheduleSweep(1500);
    periodicTimer = setInterval(() => {
      if (disposed || isCancelled() || workerPromise) return;
      if (canUseSemantic()) sweepLibrary().catch(() => {});
    }, 120000);
    periodicTimer.unref?.();
  }

  function dispose() {
    disposed = true;
    generation += 1;
    stopQueue();
    if (sweepTimer) { clearTimeout(sweepTimer); sweepTimer = null; }
    if (periodicTimer) { clearInterval(periodicTimer); periodicTimer = null; }
    // 释放本数据目录下常驻的本地嵌入模型，避免切换数据目录后旧模型继续占用内存
    releaseLocalExtractors(dataDir).catch(() => {});
  }

  function isBusy() {
    return Boolean(workerPromise) || indexState.running || runtime.download.active;
  }

  return {
    init, dispose, getConfig: getConfigView, saveConfig, status,
    downloadModel, sweepLibrary, scheduleSweep,
    pickPassages, hybridPaperSearch, ensureChunkVectors, embedQuery,
    vectorStore, isBusy,
  };
}
