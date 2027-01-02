// 研究助手全文处理：arXiv PDF 下载缓存 → 按页解析文本 → 分块 → 片段相关性检索（BM25）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';
import { tokenize } from './lexical.js';

export const FULLTEXT_CACHE_VERSION = 'v1';
export const FULLTEXT_CHUNK_CHARS = 1000;
export const FULLTEXT_CHUNK_OVERLAP = 120;
export const FULLTEXT_MAX_PAGES = 80;
export const FULLTEXT_MAX_CHUNKS = 1200;
export const FULLTEXT_QUERY_TERMS = 64;
export const FULLTEXT_PASSAGE_LIMIT = 4;

export function normalizePageText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    // PDF 行尾连字符断词还原：retrie-\nval → retrieval
    .replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

// 用 pdf.js（unpdf 封装）按页提取文本；扫描件/加密/损坏 PDF 抛出可读错误
export async function extractPdfPages(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 5) throw new Error('PDF 内容为空');
  if (buffer.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) throw new Error('下载内容不是有效的 PDF');
  let document;
  try {
    document = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  } catch {
    throw new Error('PDF 无法解析（可能已加密或文件损坏）');
  }
  try {
    const totalPages = Number(document.numPages) || 0;
    const pageNumbers = Array.from({ length: Math.min(totalPages, FULLTEXT_MAX_PAGES) }, (_, index) => index + 1);
    const extracted = await extractText(document, { mergePages: false, pages: pageNumbers });
    const rawPages = Array.isArray(extracted.text) ? extracted.text : [extracted.text];
    const pages = [];
    let chars = 0;
    rawPages.forEach((raw, index) => {
      const text = normalizePageText(raw);
      if (!text) return;
      pages.push({ page: index + 1, text });
      chars += text.length;
    });
    if (chars < 200) throw new Error('PDF 未提取到有效文本（可能是扫描件或字体编码不支持）');
    return { pages, totalPages };
  } catch (error) {
    if (/扫描件|有效文本/.test(String(error?.message || ''))) throw error;
    throw new Error('PDF 文本提取失败');
  } finally {
    try { await document.destroy?.(); } catch { /* ignore */ }
  }
}

// 按页切分片段：保证每个片段只属于一页，便于页码引用；带重叠避免截断语义
export function chunkPages(pages, { maxChars = FULLTEXT_CHUNK_CHARS, overlap = FULLTEXT_CHUNK_OVERLAP } = {}) {
  const chunks = [];
  const separators = ['. ', '? ', '! ', '。', '； ', '; '];
  for (const entry of pages || []) {
    const page = Number(entry?.page) || 0;
    const text = String(entry?.text || '').trim();
    if (!text) continue;
    if (text.length <= maxChars) {
      if (text.length >= 40) chunks.push({ id: chunks.length + 1, page, text });
      continue;
    }
    let start = 0;
    while (start < text.length && chunks.length < FULLTEXT_MAX_CHUNKS) {
      let end = Math.min(start + maxChars, text.length);
      if (end < text.length) {
        const windowText = text.slice(start, end);
        let cut = -1;
        for (const separator of separators) {
          const index = windowText.lastIndexOf(separator);
          if (index >= 0 && index + separator.length > cut) cut = index + separator.length;
        }
        if (cut < maxChars * 0.5) {
          const space = windowText.lastIndexOf(' ');
          if (space > maxChars * 0.5) cut = space + 1;
        }
        if (cut > maxChars * 0.5) end = start + cut;
      }
      const piece = text.slice(start, end).trim();
      if (piece.length >= 40) chunks.push({ id: chunks.length + 1, page, text: piece });
      if (end >= text.length) break;
      start = Math.max(end - overlap, start + 1);
    }
  }
  return chunks;
}

// 片段级 BM25 打分：返回正分片段（按分数降序，含词项集合，供混合检索的 RRF 融合与去重使用）
export function rankPassages(chunks, queryText) {
  const list = (chunks || []).filter((chunk) => chunk && chunk.text);
  if (!list.length) return [];
  const queryTerms = [...new Set(tokenize(queryText || ''))].slice(0, FULLTEXT_QUERY_TERMS);
  if (!queryTerms.length) return [];
  const docs = list.map((chunk) => {
    const tokens = tokenize(chunk.text);
    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);
    return { chunk, length: tokens.length || 1, tf, termSet: new Set(tf.keys()) };
  });
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const documentFrequency = new Map();
  for (const term of queryTerms) {
    let count = 0;
    for (const doc of docs) if (doc.tf.has(term)) count++;
    documentFrequency.set(term, count);
  }
  const k1 = 1.2;
  const b = 0.75;
  const scored = docs.map((doc) => {
    let score = 0;
    for (const term of queryTerms) {
      const frequency = doc.tf.get(term) || 0;
      if (!frequency) continue;
      const df = documentFrequency.get(term) || 0;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      score += idf * (frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * (doc.length / averageLength)));
    }
    return { chunk: doc.chunk, score, termSet: doc.termSet };
  });
  // 零分（没有任何查询词命中）不入选：全部无匹配时返回空，让调用方回退摘要证据
  const positive = scored.filter((item) => item.score > 1e-9);
  positive.sort((a, b2) => b2.score - a.score || a.chunk.id - b2.chunk.id);
  return positive;
}

function termJaccard(setA, setB) {
  if (!setA || !setB || !setA.size || !setB.size) return 0;
  let inter = 0;
  for (const term of setA) if (setB.has(term)) inter += 1;
  return inter / (setA.size + setB.size - inter);
}

// 片段级检索：以论文标题、规划检索词与研究问题为查询，用 BM25 排序选出最相关片段
export function selectPassages(chunks, queryText, { limit = FULLTEXT_PASSAGE_LIMIT } = {}) {
  if (!limit || limit <= 0) return [];
  const positive = rankPassages(chunks, queryText);
  if (!positive.length) return [];
  // 选取：同页相邻块共享重叠文本，只保留得分更高者；与已选片段词项 Jaccard >= 0.8 的近重复块跳过
  const chosen = [];
  for (const item of positive) {
    if (chosen.length >= limit) break;
    if (chosen.some((pick) => pick.chunk.page === item.chunk.page && Math.abs(pick.chunk.id - item.chunk.id) <= 1)) continue;
    if (chosen.some((pick) => termJaccard(pick.termSet, item.termSet) >= 0.8)) continue;
    chosen.push(item);
  }
  chosen.sort((a, b2) => a.chunk.id - b2.chunk.id);
  return chosen.map((item) => ({ id: item.chunk.id, page: item.chunk.page, text: item.chunk.text }));
}

export { termJaccard };

// 全文加载器：优先读本地 JSON 文本缓存与 PDF 缓存，缺失时按最小间隔下载并解析
export function createFullTextLoader({ cacheDir, fetchPdf, minIntervalMs = 1200, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (typeof fetchPdf !== 'function') throw new Error('缺少 PDF 下载器');
  let lastFetchAt = 0;
  return async function loadFullText(paper = {}) {
    const id = String(paper.arxiv_id || '').trim();
    if (!id) throw new Error('论文缺少 arXiv 编号，无法获取全文');
    const safe = id.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || 'paper';
    const dir = path.resolve(cacheDir);
    const jsonPath = path.join(dir, `${safe}.${FULLTEXT_CACHE_VERSION}.json`);
    const pdfPath = path.join(dir, `${safe}.pdf`);
    try {
      const cached = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
      if (cached?.version === FULLTEXT_CACHE_VERSION && Array.isArray(cached.pages) && cached.pages.length) return cached;
    } catch { /* 缓存缺失或损坏，继续 */ }
    let buffer = null;
    try { buffer = await fs.readFile(pdfPath); } catch { /* 需要下载 */ }
    if (!buffer || !buffer.length || buffer.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) {
      const wait = lastFetchAt + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastFetchAt = now();
      const fetched = await fetchPdf({ ...paper, arxiv_id: id });
      if (!fetched || !fetched.length) throw new Error('下载的 PDF 为空');
      buffer = Buffer.isBuffer(fetched) ? fetched : Buffer.from(fetched);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(pdfPath, buffer);
    }
    const parsed = await extractPdfPages(buffer);
    const record = {
      version: FULLTEXT_CACHE_VERSION, arxivId: id, totalPages: parsed.totalPages,
      extractedAt: new Date().toISOString(), pages: parsed.pages,
    };
    try { await fs.writeFile(jsonPath, JSON.stringify(record), 'utf8'); } catch { /* 缓存写失败不影响本次结果 */ }
    return record;
  };
}
