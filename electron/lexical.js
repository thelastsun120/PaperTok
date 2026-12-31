// 与 SQLite unicode61 分词保持相近的规范化规则，用于免训练兴趣向量。
// 英文按空白/标点分词；中文等无空格 CJK 文本使用相邻二字组（bigram），避免整段长句被当成一个词丢弃。
const STOPWORDS = new Set(('a an and are as at be been being by can could did do does for from had has have how i if in into is it its may more most not of on or our ours should than that the their them these they this those through to under using via was we were what when where which while who will with would you your paper papers propose proposed present study results show method methods approach based').split(' '));
const CJK_CLASS = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const SEGMENT_RE = new RegExp(`[${CJK_CLASS}]+|[^${CJK_CLASS}]+`, 'gu');

export function tokenize(text = '') {
  const normalized = String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const words = [];
  for (const segment of normalized.match(SEGMENT_RE) || []) {
    const chars = [...segment];
    if (chars.length && new RegExp(`^[${CJK_CLASS}]+$`, 'u').test(segment)) {
      if (chars.length === 1) continue;
      for (let index = 0; index + 1 < chars.length; index++) words.push(chars[index] + chars[index + 1]);
    } else {
      for (const term of segment.match(/[\p{L}\p{N}]+/gu) || []) words.push(term);
    }
  }
  return words.filter((term) => term.length > 1 && term.length <= 48 && !STOPWORDS.has(term) && !/^\d+$/.test(term));
}

export function normalizeVector(entries, limit = 96) {
  const top = [...entries].filter(([, weight]) => Number.isFinite(weight) && weight > 0)
    .sort((a, b) => b[1] - a[1]).slice(0, limit);
  const norm = Math.hypot(...top.map(([, weight]) => weight)) || 1;
  return top.map(([term, weight]) => [term, weight / norm]);
}

export function textVector({ title = '', abstract = '', tags = [] } = {}) {
  const counts = new Map();
  for (const [text, weight] of [[title, 2], [abstract, 1], [tags.join(' '), 1.5]]) {
    for (const term of tokenize(text)) counts.set(term, (counts.get(term) || 0) + weight);
  }
  return normalizeVector([...counts].map(([term, count]) => [term, 1 + Math.log(count)]));
}

export function cosine(pairs, vector) {
  let score = 0;
  for (const [term, weight] of pairs) score += weight * (vector.get(term) || 0);
  return Math.max(0, Math.min(1, score));
}

// q = alpha * 显式意图 + beta * 正反馈质心 - gamma * 负反馈质心。
export function rocchioVector(seeds, positive, negative) {
  const result = new Map();
  for (const [samples, coefficient] of [[seeds, 1], [positive, 0.75], [negative, -0.15]]) {
    const total = samples.reduce((sum, sample) => sum + sample.weight, 0) || 1;
    for (const sample of samples) {
      for (const [term, value] of sample.terms) {
        result.set(term, (result.get(term) || 0) + coefficient * sample.weight * value / total);
      }
    }
  }
  return new Map(normalizeVector(result, 64));
}
