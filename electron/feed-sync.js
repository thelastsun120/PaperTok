// 最新页刷新与固定时间窗口中的历史分页，共用原有请求限速器。
export async function fetchFeedPages({ query, size, progress, fetchPage, now = Date.now() }) {
  const cutoff = progress?.cutoff || new Date(now).toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const start = progress?.nextOffset || 0;
  const historyQuery = `(${query}) AND submittedDate:[199101010000 TO ${cutoff}]`;
  const items = new Map();
  let total = 0;
  if (progress) {
    const latest = await fetchPage(query, size, 0);
    total = latest.total;
    for (const paper of latest.items) items.set(paper.arxiv_id, paper);
  }
  let next = progress;
  if (!progress?.exhausted) {
    const history = await fetchPage(historyQuery, size, start);
    total = Math.max(total || 0, history.total || 0);
    for (const paper of history.items) {
      if (!items.has(paper.arxiv_id)) items.set(paper.arxiv_id, paper);
    }
    const nextOffset = start + history.items.length;
    next = {
      cutoff, nextOffset,
      exhausted: history.items.length < size || (history.total > 0 && nextOffset >= history.total),
    };
  }
  return { items: [...items.values()], total, syncProgress: { query, ...next } };
}

export function mergeFeedPapers(current, incoming) {
  return [...new Map([...current, ...incoming].map((paper) => [paper.arxiv_id, paper])).values()];
}
