// 本地嵌入模型提供层：把文本转成向量（纯本机 ONNX 推理，不发起网络请求）。
// 模型在首次启用时下载到 data/models，随后完全离线推理；模型不可用时由上层退回 BM25。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const EMBEDDING_MODELS = [
  {
    id: 'Xenova/bge-small-en-v1.5',
    label: 'BGE Small 英文（推荐）',
    note: '体积小、速度快，适合英文论文；中文问题由规划阶段生成的英文检索词承担',
    dim: 384,
    sizeMB: 35,
    multilingual: false,
    queryPrefix: 'Represent this sentence for searching relevant passages: ',
    passagePrefix: '',
  },
  {
    id: 'Xenova/multilingual-e5-small',
    label: 'multilingual-e5-small 中英',
    note: '支持中文问题直接检索英文论文，速度约慢 2–3 倍',
    dim: 384,
    sizeMB: 120,
    multilingual: true,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
];

export const DEFAULT_EMBEDDING_MODEL = EMBEDDING_MODELS[0].id;

export function getEmbeddingModel(id) {
  return EMBEDDING_MODELS.find((item) => item.id === id) || EMBEDDING_MODELS[0];
}

export function contentHash(text) {
  return createHash('sha1').update(String(text || '')).digest('hex');
}

export function formatEmbeddingInput(text, kind, spec = EMBEDDING_MODELS[0]) {
  const prefix = kind === 'query' ? spec.queryPrefix || '' : spec.passagePrefix || '';
  return `${prefix}${String(text || '')}`;
}

const extractorCache = new Map();
const pendingLoads = new Map();
const failedModels = new Map();

// 判断模型文件是否已缓存（data/models 下存在非空 .onnx 权重）
export function modelCached(dataDir, modelId) {
  const root = path.join(dataDir, 'models');
  if (!fs.existsSync(root)) return false;
  const org = modelId.split('/')[0];
  const name = modelId.split('/')[1] || modelId;
  // transformers.js 的本地缓存布局：models/<org>/<name>/...；兼容旧版 models--org--name 与扁平目录
  const dirs = [`models--${org}--${name}`, name, path.join(org, name)];
  const visit = (dir, depth) => {
    if (depth > 5) return false;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.onnx$/i.test(entry.name)) {
        try { if (fs.statSync(full).size > 1024 * 1024) return true; } catch { /* ignore */ }
      } else if (entry.isDirectory()) {
        if (visit(full, depth + 1)) return true;
      }
    }
    return false;
  };
  return dirs.some((dir) => visit(path.join(root, dir), 0));
}

export function hasLocalExtractor(dataDir, modelId) {
  return extractorCache.has(`${path.resolve(dataDir)}::${modelId}`);
}

async function loadTransformers() {
  try {
    return await import('@huggingface/transformers');
  } catch (error) {
    throw new Error(`本地嵌入引擎不可用（缺少 @huggingface/transformers）：${error?.message || error}`);
  }
}

// 加载本地模型（首次会下载，进度通过 onProgress 回调）。失败会记录错误并在下次调用时重试。
export async function ensureLocalExtractor({ dataDir, modelId, onProgress }) {
  const cacheKey = `${path.resolve(dataDir)}::${modelId}`;
  const existing = extractorCache.get(cacheKey);
  if (existing) return existing;
  if (pendingLoads.has(cacheKey)) return pendingLoads.get(cacheKey);
  const task = (async () => {
    const { env, pipeline } = await loadTransformers();
    env.cacheDir = path.join(dataDir, 'models');
    env.allowLocalModels = true;
    env.allowRemoteModels = true;
    const files = new Map();
    let lastEmit = 0;
    const emit = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;
      const list = [...files.values()];
      const percent = list.length ? Math.round(list.reduce((sum, item) => sum + (item.progress || 0), 0) / list.length) : 0;
      const current = list.find((item) => item.progress < 100 && item.total) || list[list.length - 1];
      try { onProgress?.({ percent, file: current?.file || '', loaded: current?.loaded || 0, total: current?.total || 0 }); } catch { /* ignore */ }
    };
    try {
      const extractor = await pipeline('feature-extraction', modelId, {
        dtype: 'q8',
        progress_callback: (event) => {
          if (!event || !event.file) return;
          if (event.status === 'progress') {
            files.set(event.file, { file: event.file, progress: Number(event.progress) || 0, loaded: Number(event.loaded) || 0, total: Number(event.total) || 0 });
            emit();
          } else if (event.status === 'done') {
            files.set(event.file, { ...(files.get(event.file) || { file: event.file }), progress: 100 });
            emit(true);
          } else if (event.status === 'initiate') {
            files.set(event.file, { file: event.file, progress: 0, loaded: 0, total: 0 });
            emit(true);
          }
        },
      });
      extractorCache.set(cacheKey, extractor);
      failedModels.delete(cacheKey);
      return extractor;
    } catch (error) {
      const message = String(error?.message || error || '模型加载失败').slice(0, 300);
      failedModels.set(cacheKey, message);
      throw new Error(`本地嵌入模型加载失败：${message}`);
    }
  })();
  pendingLoads.set(cacheKey, task);
  try {
    return await task;
  } finally {
    pendingLoads.delete(cacheKey);
  }
}

export function localModelError(dataDir, modelId) {
  return failedModels.get(`${path.resolve(dataDir)}::${modelId}`) || '';
}

// 释放指定模型占用的原生内存（切换嵌入模型或服务销毁时调用）
export async function releaseLocalExtractor(dataDir, modelId) {
  const cacheKey = `${path.resolve(dataDir)}::${modelId}`;
  if (pendingLoads.has(cacheKey)) {
    try { await pendingLoads.get(cacheKey); } catch { /* 加载失败无需释放 */ }
  }
  const extractor = extractorCache.get(cacheKey);
  if (!extractor) return false;
  extractorCache.delete(cacheKey);
  try { await extractor.dispose?.(); } catch { /* 释放失败不影响切换 */ }
  return true;
}

// 释放某个数据目录下所有已加载的本地模型（数据目录切换或服务销毁）
export async function releaseLocalExtractors(dataDir) {
  const prefix = `${path.resolve(dataDir)}::`;
  const keys = [...extractorCache.keys()].filter((key) => key.startsWith(prefix));
  for (const key of keys) {
    const modelId = key.slice(prefix.length);
    try { await releaseLocalExtractor(dataDir, modelId); } catch { /* ignore */ }
  }
}

// 本地批量推理：返回 Float32Array[]（已 L2 归一化，可直接点积算余弦）
export async function embedLocal({ dataDir, modelId, texts, kind = 'passage', onProgress, signal, batchSize = 16 }) {
  const list = Array.isArray(texts) ? texts.map((text) => String(text ?? '')) : [];
  if (!list.length) return [];
  const spec = getEmbeddingModel(modelId);
  const extractor = await ensureLocalExtractor({ dataDir, modelId, onProgress });
  const vectors = [];
  for (let start = 0; start < list.length; start += batchSize) {
    if (signal?.aborted) throw abortError();
    const batch = list.slice(start, start + batchSize).map((text) => formatEmbeddingInput(text, kind, spec));
    const output = await extractor(batch, { pooling: 'mean', normalize: true });
    const rows = typeof output?.tolist === 'function' ? output.tolist() : output;
    if (!Array.isArray(rows) || rows.length !== batch.length) throw new Error('本地嵌入模型返回格式异常');
    for (const row of rows) {
      if (!Array.isArray(row) || !row.length) throw new Error('本地嵌入模型返回空向量');
      vectors.push(Float32Array.from(row));
    }
    if (onProgress) {
      try { onProgress({ stage: 'embed', done: Math.min(start + batchSize, list.length), total: list.length }); } catch { /* ignore */ }
    }
  }
  return vectors;
}

function abortError() {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}
