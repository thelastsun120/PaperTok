// 混合检索的纯函数：RRF 融合与片段重排（便于单独测试，不依赖模型/数据库）。
import { tokenize } from './lexical.js';
import { termJaccard } from './fulltext.js';

// Reciprocal Rank Fusion：只看名次 —— score = Σ weight / (k + rank)
export function rrfFuse(lists, { k = 60, weights = [], limit = Infinity } = {}) {
  const scores = new Map();
  (lists || []).forEach((list, listIndex) => {
    const weight = Number(weights[listIndex] ?? 1);
    const seen = new Set();
    (list || []).forEach((raw, index) => {
      const id = raw && typeof raw === 'object' ? raw.id : raw;
      if (id === undefined || id === null || seen.has(id)) return;
      seen.add(id);
      const rank = index + 1;
      scores.set(id, (scores.get(id) || 0) + weight / (k + rank));
    });
  });
  const out = [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
  return Number.isFinite(limit) ? out.slice(0, limit) : out;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

// 片段混合检索：BM25 与向量各取前 20 名 → RRF → 规则重排（归一化 BM25/向量/RRF 分数加权）→ 去重取前 limit
export function fusePassages({
  chunks,
  bm25Ranked = [],
  denseRanked = [],
  limit = 4,
  k = 60,
  poolSize = 12,
  weights = { dense: 0.55, bm25: 0.30, rrf: 0.15 },
} = {}) {
  const list = (chunks || []).filter((chunk) => chunk && chunk.text);
  if (!list.length || !limit || limit <= 0) return [];
  const byId = new Map(list.map((chunk) => [chunk.id, chunk]));

  // 关键词路：已按 BM25 分数降序，仅保留当前 chunk 集合内的正分片段
  const bm25Top = (bm25Ranked || [])
    .filter((item) => item && item.chunk && byId.has(item.chunk.id) && item.score > 1e-9)
    .slice(0, 20);
  const bm25Score = new Map(bm25Top.map((item) => [item.chunk.id, item.score]));
  const bm25Terms = new Map(bm25Top.map((item) => [item.chunk.id, item.termSet]));

  // 语义路：余弦分数降序，只接受当前 chunk 集合内的块
  const denseTop = (denseRanked || [])
    .map((item) => ({ id: item?.id, score: Number(item?.score) || 0 }))
    .filter((item) => byId.has(item.id))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, 20);
  const denseScore = new Map(denseTop.map((item) => [item.id, item.score]));

  const fused = rrfFuse([bm25Top.map((item) => item.chunk.id), denseTop.map((item) => item.id)], { k });
  if (!fused.length) return [];
  const maxBm25 = Math.max(1e-9, ...bm25Top.map((item) => item.score), 0);
  const maxDense = Math.max(1e-9, ...denseTop.map((item) => item.score), 0);
  const maxRrf = Math.max(1e-9, ...fused.map((item) => item.score));

  const pool = fused.slice(0, Math.max(poolSize, limit)).map((item) => {
    const id = item.id;
    const denseNorm = clamp01((denseScore.get(id) || 0) / maxDense);
    const bm25Norm = clamp01((bm25Score.get(id) || 0) / maxBm25);
    const rrfNorm = clamp01(item.score / maxRrf);
    const score = denseTop.length
      ? weights.dense * denseNorm + weights.bm25 * bm25Norm + weights.rrf * rrfNorm
      : weights.bm25 * bm25Norm + weights.rrf * rrfNorm;
    return { id, score, rrf: item.score, dense: denseScore.get(id) || 0, bm25: bm25Score.get(id) || 0 };
  });
  pool.sort((a, b) => b.score - a.score || b.rrf - a.rrf || b.dense - a.dense || a.id - b.id);

  const termsFor = (id) => bm25Terms.get(id) || new Set(tokenize(byId.get(id)?.text || ''));
  const chosen = [];
  for (const item of pool) {
    if (chosen.length >= limit) break;
    const chunk = byId.get(item.id);
    if (!chunk) continue;
    // 同页相邻块（重叠切块）只留更相关的一块；近重复块也跳过
    if (chosen.some((pick) => pick.chunk.page === chunk.page && Math.abs(pick.chunk.id - chunk.id) <= 1)) continue;
    if (chosen.some((pick) => termJaccard(pick.terms, termsFor(item.id)) >= 0.8)) continue;
    chosen.push({ chunk, terms: termsFor(item.id), score: item.score });
  }
  // 输出与纯 BM25 路径一致：按页码/块号顺序，保证报告引用顺序稳定
  chosen.sort((a, b) => a.chunk.id - b.chunk.id);
  return chosen.map((item) => ({ id: item.chunk.id, page: item.chunk.page, text: item.chunk.text }));
}
