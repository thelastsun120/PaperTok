import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStorage } from '../electron/storage.js';
import { createVectorStore, cosineSimilarity } from '../electron/vectorstore.js';
import { rrfFuse, fusePassages } from '../electron/hybrid.js';
import { chunkPages, rankPassages, FULLTEXT_CACHE_VERSION } from '../electron/fulltext.js';
import { createSemanticService } from '../electron/semantic.js';
import { EMBEDDING_MODELS, formatEmbeddingInput, getEmbeddingModel, modelCached } from '../electron/embeddings.js';

function temporary() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-hybrid-'));
}

async function cleanupDir(dir) {
  await new Promise((resolve) => setTimeout(resolve, 30));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
}

function fakeVector(text) {
  const value = String(text || '').toLowerCase();
  const vector = new Float32Array(4);
  if (value.includes('quantum') || value.includes('量子')) vector[0] = 1;
  else if (value.includes('retrieval') || value.includes('检索')) vector[1] = 1;
  else if (value.includes('protein') || value.includes('蛋白')) vector[2] = 1;
  else vector[3] = 1;
  return vector;
}

const paperQuantum = {
  arxiv_id: '2601.20001', title: 'Photonic quantum error correction', authors: ['A. Author'],
  abstract: 'We demonstrate quantum error correction with photonic qubits and logical gates.', tags: [],
};
const paperRetrieval = {
  arxiv_id: '2601.20002', title: 'Retrieval evaluation benchmarks', authors: ['B. Author'],
  abstract: 'We compare retrieval evaluation methods and ranking metrics on open datasets.', tags: [],
};

test('RRF 融合：只看名次，两路都靠前优先，支持权重与截断', () => {
  const fused = rrfFuse([['a', 'b', 'c'], ['c', 'd']], { k: 60 });
  const rank = Object.fromEntries(fused.map((item, index) => [item.id, index]));
  assert.equal(fused[0].id, 'c');
  assert.ok(rank.a < rank.b && rank.b <= rank.d);
  assert.ok(fused[0].score > fused[1].score);

  const weighted = rrfFuse([['a'], ['b']], { weights: [2, 1] });
  assert.equal(weighted[0].id, 'a');
  assert.ok(Math.abs(weighted[0].score - 2 / 61) < 1e-12);
  assert.equal(rrfFuse([['a', 'b'], ['c']], { limit: 2 }).length, 2);
  assert.deepEqual(rrfFuse([[], []]), []);
});

test('向量存储：sqlite-vec 可用时走 kNN，带过滤时精确扫描，增删与计数正确', (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  t.after(async () => { storage.close(); await cleanupDir(dir); });
  const store = createVectorStore({ storage });
  assert.equal(store.vecAvailable, true, `sqlite-vec 未加载：${store.vecError}`);
  assert.ok(cosineSimilarity(Float32Array.from([1, 0, 0, 0]), Float32Array.from([1, 0, 0, 0])) > 0.999);

  const written = store.upsert([
    { id: 'paper:m:1', kind: 'paper', modelId: 'm', paperId: 'p1', hash: 'h1', vector: Float32Array.from([1, 0, 0, 0]) },
    { id: 'paper:m:2', kind: 'paper', modelId: 'm', paperId: 'p2', hash: 'h2', vector: Float32Array.from([0, 1, 0, 0]) },
    { id: 'chunk:m:p1#1', kind: 'chunk', modelId: 'm', paperId: 'p1', chunkId: 1, page: 2, hash: 'h3', vector: Float32Array.from([0.8, 0.6, 0, 0]) },
    { id: 'chunk:m:p2#2', kind: 'chunk', modelId: 'm', paperId: 'p2', chunkId: 2, page: 5, hash: 'h4', vector: Float32Array.from([0, 0, 1, 0]) },
  ]);
  assert.equal(written, 4);
  assert.deepEqual(store.stats('m'), { papers: 2, chunks: 2 });

  // 全局 kNN（vec0）
  const papers = store.search({ kind: 'paper', modelId: 'm', vector: Float32Array.from([0.2, 0.9, 0, 0]), limit: 2 });
  assert.equal(papers[0].paperId, 'p2');
  assert.ok(papers[0].score > 0.8);

  // 带 paperId 的过滤检索：只在指定论文的片段内精确扫描
  const chunks = store.search({ kind: 'chunk', modelId: 'm', vector: Float32Array.from([1, 0, 0, 0]), limit: 5, paperId: 'p2' });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].paperId, 'p2');
  assert.equal(chunks[0].chunkId, 2);
  assert.equal(chunks[0].page, 5);

  // 同 id 覆盖更新后仍能搜到新向量
  store.upsert([{ id: 'paper:m:2', kind: 'paper', modelId: 'm', paperId: 'p2', hash: 'h2b', vector: Float32Array.from([0, 0, 0, 1]) }]);
  const updated = store.search({ kind: 'paper', modelId: 'm', vector: Float32Array.from([0.1, 0, 0, 0.9]), limit: 1 });
  assert.equal(updated[0].paperId, 'p2');
  assert.ok(updated[0].score > 0.9);

  assert.equal(store.deleteByPaper('p1'), 2);
  assert.deepEqual(store.stats('m'), { papers: 1, chunks: 1 });
  assert.equal(store.clear({ modelId: 'm' }), 2);
  assert.deepEqual(store.stats('m'), { papers: 0, chunks: 0 });
});

test('片段混合检索：两路都没有才为空；纯向量命中可救回零词面片段；同页相邻块去重', () => {
  const chunks = [
    { id: 1, page: 1, text: 'Unrelated introduction about robotic control systems.' },
    { id: 2, page: 2, text: 'We propose quantum error correction for photonic qubits and evaluate logical error rates.' },
    { id: 3, page: 2, text: 'We propose quantum error correction for photonic qubits and evaluate logical error rates in more detail.' },
    { id: 4, page: 3, text: 'Protein folding models are evaluated on structural benchmarks.' },
  ];
  const bm25 = rankPassages(chunks, 'protein folding');
  assert.ok(bm25.length >= 1);
  assert.equal(bm25[0].chunk.id, 4);

  // 查询词只命中 protein，但向量认为第 2 块最相关：RRF + 重排后两者都进入候选，且没有词面命中的量子块也能被选中
  const fused = fusePassages({
    chunks, bm25Ranked: bm25,
    denseRanked: [{ id: 2, score: 0.92 }, { id: 3, score: 0.90 }, { id: 4, score: 0.31 }],
    limit: 4,
  });
  const ids = fused.map((item) => item.id);
  assert.ok(ids.includes(2), '纯向量命中的片段应被保留');
  assert.ok(!(ids.includes(2) && ids.includes(3)), '同页相邻重叠块只保留一个');
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), '输出按页码/块号顺序');

  // 纯向量救回：BM25 完全零命中时不再直接判空
  const denseOnly = fusePassages({ chunks, bm25Ranked: [], denseRanked: [{ id: 2, score: 0.95 }, { id: 1, score: 0.2 }], limit: 1 });
  assert.deepEqual(denseOnly.map((item) => item.id), [2]);

  assert.deepEqual(fusePassages({ chunks, bm25Ranked: [], denseRanked: [], limit: 4 }), []);
});

test('嵌入模型配置：前缀规则与缓存路径判断', (t) => {
  const dir = temporary();
  t.after(() => cleanupDir(dir));
  const bge = getEmbeddingModel(EMBEDDING_MODELS[0].id);
  const e5 = getEmbeddingModel(EMBEDDING_MODELS.find((item) => item.id.includes('e5')).id);
  assert.match(formatEmbeddingInput('query text', 'query', bge), /^Represent this sentence/);
  assert.equal(formatEmbeddingInput('passage text', 'passage', bge), 'passage text');
  assert.equal(formatEmbeddingInput('query text', 'query', e5), 'query: query text');
  assert.equal(formatEmbeddingInput('passage text', 'passage', e5), 'passage: passage text');
  assert.equal(modelCached(dir, bge.id), false);
  const onnxDir = path.join(dir, 'models', 'models--Xenova--bge-small-en-v1.5', 'onnx');
  fs.mkdirSync(onnxDir, { recursive: true });
  fs.writeFileSync(path.join(onnxDir, 'model_quantized.onnx'), Buffer.alloc(1024 * 1024 + 10));
  assert.equal(modelCached(dir, bge.id), true);
});

test('语义检索服务：摘要/全文索引增量复用，本地库与片段混合召回，关闭与异常降级', async (t) => {
  const dir = temporary();
  const fulltextDir = path.join(dir, 'fulltext');
  fs.mkdirSync(fulltextDir, { recursive: true });
  const storage = new SqliteStorage(dir);
  storage.writeCache(null, new Map([
    [paperQuantum.arxiv_id, { ...paperQuantum, id: paperQuantum.arxiv_id }],
    [paperRetrieval.arxiv_id, { ...paperRetrieval, id: paperRetrieval.arxiv_id }],
  ]));
  // 已解析的全文缓存（供后台全文片段索引扫描）
  fs.writeFileSync(path.join(fulltextDir, `${paperQuantum.arxiv_id}.${FULLTEXT_CACHE_VERSION}.json`), JSON.stringify({
    version: FULLTEXT_CACHE_VERSION, arxivId: paperQuantum.arxiv_id, totalPages: 1,
    pages: [{ page: 1, text: 'Quantum error correction with photonic qubits enables fault tolerant logical gates in optical hardware. '.repeat(3) }],
  }));

  // 旧版配置里的接口嵌入（mode=api）已下线：读取时归一化为关闭
  storage.writeEmbeddingConfig({ mode: 'api', model: EMBEDDING_MODELS[0].id, apiBaseUrl: 'https://api.example.com/v1', apiModel: 'legacy' });

  let embedCalls = 0;
  let embeddedDocs = 0;
  let embeddedQueries = 0;
  const service = createSemanticService({
    storage, dataDir: dir, fulltextCacheDir: fulltextDir,
    embedOverride: async (texts, { kind } = {}) => {
      embedCalls += 1;
      if (kind === 'query') embeddedQueries += texts.length; else embeddedDocs += texts.length;
      return texts.map(fakeVector);
    },
  });
  t.after(async () => { service.dispose(); storage.close(); await cleanupDir(dir); });

  assert.deepEqual(service.status().config, { mode: 'off', model: EMBEDDING_MODELS[0].id });
  assert.equal(await service.pickPassages({ paperId: 'x', title: 't', chunks: [{ id: 1, page: 1, text: 'quantum' }] }), null);
  assert.throws(() => service.saveConfig({ mode: 'bogus' }), /无效的语义检索模式/);
  // 接口嵌入已下线：任何入口都不能再切回 api 模式
  assert.throws(() => service.saveConfig({ mode: 'api' }), /无效的语义检索模式/);
  assert.throws(() => service.saveConfig({ model: 'not-a-model' }), /不支持的嵌入模型/);

  service.saveConfig({ mode: 'local' });
  await service.sweepLibrary();
  let status = service.status();
  assert.equal(status.available, true);
  assert.equal(status.counts.papers, 2);
  assert.ok(status.counts.chunks >= 1, '缓存的 PDF 全文应建立片段向量');
  assert.equal(status.index.running, false);
  const callsAfterFirst = embedCalls;
  const docsAfterFirst = embeddedDocs;

  // 内容未变化时再次扫描不会重复嵌入
  await service.sweepLibrary();
  assert.equal(embeddedDocs, docsAfterFirst);
  assert.equal(embedCalls, callsAfterFirst);

  // 中文查询无词面命中（BM25 为空），摘要向量仍能召回量子论文
  const bm25 = storage.searchResearchPapers('量子纠错', 20);
  assert.equal(bm25.length, 0);
  const recalled = await service.hybridPaperSearch('量子纠错', bm25, 12);
  assert.equal(recalled[0]?.arxiv_id, paperQuantum.arxiv_id);

  // 片段级：BM25 零命中 + 向量命中，仍选出片段（不再直接回退摘要）
  const chunks = chunkPages([{ page: 1, text: 'Quantum error correction with photonic qubits provides fault tolerance for logical gates. '.repeat(3) }]);
  const picked = await service.pickPassages({
    paperId: paperQuantum.arxiv_id, title: '光子量子纠错', question: '量子纠错', queries: [], chunks,
  });
  assert.ok(Array.isArray(picked));
  assert.equal(picked.length, 1);
  assert.equal(picked[0].id, chunks[0].id);
  assert.equal(picked[0].page, 1);

  // 片段内容未变化时复用已有向量（只新增一次查询向量，不再重嵌片段）
  const docsBeforePick = embeddedDocs;
  const queriesBeforePick = embeddedQueries;
  await service.pickPassages({ paperId: paperQuantum.arxiv_id, title: '光子量子纠错', question: '量子纠错', queries: [], chunks });
  assert.equal(embeddedDocs, docsBeforePick);
  assert.equal(embeddedQueries, queriesBeforePick + 1);

  // 关闭语义检索后 pickPassages 返回 null（调用方退回 BM25）
  service.saveConfig({ mode: 'off' });
  assert.equal(await service.pickPassages({ paperId: paperQuantum.arxiv_id, title: 'x', chunks }), null);
});

test('语义检索服务：嵌入失败时退回 BM25（pickPassages 返回 null 且记录错误）', async (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  const service = createSemanticService({
    storage, dataDir: dir, fulltextCacheDir: path.join(dir, 'fulltext'),
    embedOverride: async () => { throw new Error('模型挂了'); },
  });
  t.after(async () => { service.dispose(); storage.close(); await cleanupDir(dir); });
  service.saveConfig({ mode: 'local' });
  const chunks = chunkPages([{ page: 1, text: 'Quantum error correction with photonic qubits provides fault tolerance. '.repeat(3) }]);
  const picked = await service.pickPassages({ paperId: 'p1', title: 'Quantum error correction', question: 'quantum', queries: [], chunks });
  assert.equal(picked, null);
  const status = service.status();
  assert.match(status.error, /模型挂了/);
});

test('更换嵌入模型：自动清理旧模型向量并后台重建新模型索引', async (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  storage.writeCache(null, new Map([
    [paperQuantum.arxiv_id, { ...paperQuantum, id: paperQuantum.arxiv_id }],
    [paperRetrieval.arxiv_id, { ...paperRetrieval, id: paperRetrieval.arxiv_id }],
  ]));
  const [bge, e5] = [EMBEDDING_MODELS[0].id, EMBEDDING_MODELS[1].id];
  const seenModels = [];
  const service = createSemanticService({
    storage, dataDir: dir, fulltextCacheDir: path.join(dir, 'fulltext'),
    embedOverride: async (texts, { modelId } = {}) => {
      seenModels.push(modelId);
      return texts.map(fakeVector);
    },
  });
  const waitFor = async (check, timeout = 3000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  };
  t.after(async () => { service.dispose(); storage.close(); await cleanupDir(dir); });
  const rowsFor = (modelId) => Number(storage.db.prepare('SELECT COUNT(*) AS c FROM embeddings WHERE model_id=?').get(modelId)?.c || 0);

  service.saveConfig({ mode: 'local', model: bge });
  await service.sweepLibrary();
  assert.equal(service.status().counts.papers, 2);
  assert.equal(rowsFor(bge), 2);
  assert.equal(rowsFor(e5), 0);

  // 切换模型后无需手动重建：旧模型向量立即清除，延迟扫描自动为新模型全量建索引
  service.saveConfig({ model: e5 });
  assert.equal(service.status().config.model, e5);
  assert.equal(rowsFor(bge), 0, '切换后旧模型向量应被清除');
  assert.ok(await waitFor(() => service.status().counts.papers === 2), '应在后台自动为新模型重建索引');
  assert.equal(rowsFor(e5), 2);
  assert.equal(rowsFor(bge), 0);
  assert.ok(seenModels.includes(e5));
});

test('更换嵌入模型：进行中的旧模型索引任务被作废，不混写、不残留', async (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  storage.writeCache(null, new Map([
    [paperQuantum.arxiv_id, { ...paperQuantum, id: paperQuantum.arxiv_id }],
    [paperRetrieval.arxiv_id, { ...paperRetrieval, id: paperRetrieval.arxiv_id }],
  ]));
  const [bge, e5] = [EMBEDDING_MODELS[0].id, EMBEDDING_MODELS[1].id];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let blocked = false;
  const seenModels = [];
  const service = createSemanticService({
    storage, dataDir: dir, fulltextCacheDir: path.join(dir, 'fulltext'),
    embedOverride: async (texts, { modelId } = {}) => {
      seenModels.push(modelId);
      if (modelId === bge && !blocked) { blocked = true; await gate; }
      return texts.map(fakeVector);
    },
  });
  const waitFor = async (check, timeout = 3000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  };
  t.after(async () => { service.dispose(); storage.close(); await cleanupDir(dir); });
  const rowsFor = (modelId) => Number(storage.db.prepare('SELECT COUNT(*) AS c FROM embeddings WHERE model_id=?').get(modelId)?.c || 0);

  service.saveConfig({ mode: 'local', model: bge });
  const first = service.sweepLibrary();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // 旧模型批次仍在嵌入时切换模型
  service.saveConfig({ model: e5 });
  release();
  await first;
  assert.ok(await waitFor(() => service.status().counts.papers === 2), '旧批次作废后应自动为新模型重建');
  assert.equal(rowsFor(bge), 0, '旧模型向量不应残留');
  assert.equal(rowsFor(e5), 2, '新模型向量应完整');
  assert.ok(seenModels.includes(e5));
});
