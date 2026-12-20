import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchFeedPages, mergeFeedPapers } from '../electron/feed-sync.js';
import * as core from '../electron/core.js';
import { openStorage } from '../electron/storage.js';

test('固定历史窗口续页，刷新最新论文，换页大小仍从已读取位置继续', async () => {
  const requests = [];
  const fetchPage = async (query, size, start) => {
    requests.push({ query, size, start });
    return { total: 7, items: Array.from({ length: Math.min(size, 7 - start) }, (_, i) => ({ arxiv_id: String(start + i) })) };
  };
  const first = await fetchFeedPages({ query: 'cat:cs.AI', size: 2, fetchPage, now: Date.UTC(2026, 0, 1) });
  assert.equal(first.syncProgress.nextOffset, 2);
  const second = await fetchFeedPages({ query: 'cat:cs.AI', size: 3, progress: first.syncProgress, fetchPage });
  assert.deepEqual(requests.map((request) => request.start), [0, 0, 2]);
  assert.equal(requests[0].query, requests[2].query);
  assert.equal(second.syncProgress.nextOffset, 5);
  assert.equal(new Set(second.items.map((paper) => paper.arxiv_id)).size, 5);
  const third = await fetchFeedPages({ query: 'cat:cs.AI', size: 3, progress: second.syncProgress, fetchPage });
  assert.equal(third.syncProgress.exhausted, true);
  const before = requests.length;
  await fetchFeedPages({ query: 'cat:cs.AI', size: 3, progress: third.syncProgress, fetchPage });
  assert.equal(requests.length, before + 1);
  assert.equal(requests.at(-1).query, 'cat:cs.AI');
  assert.deepEqual(mergeFeedPapers([{ arxiv_id: 'a', title: 'old' }], [{ arxiv_id: 'a', title: 'new' }, { arxiv_id: 'b' }]), [{ arxiv_id: 'a', title: 'new' }, { arxiv_id: 'b' }]);
});

test('正常更新入口分页增长、重启续拉、失败保留游标和已存论文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'papertok-sync-'));
  const storage = openStorage(dir);
  storage.writeStore({ settings: { pwcEnabled: false } });
  storage.writeCatalog({ v: 2, syncedAt: Date.now(), methods: [], tasks: [], taskAreas: [], conferences: [] });
  const starts = [];
  let fail = false;
  core.setFetcherForTest(async (url) => {
    const request = new URL(url);
    if (request.hostname !== 'export.arxiv.org') return { status: 200, text: async () => '{}' };
    if (fail) return { status: 400, text: async () => 'test failure' };
    const start = Number(request.searchParams.get('start'));
    const count = Number(request.searchParams.get('max_results'));
    starts.push(start);
    const entries = Array.from({ length: Math.min(count, 35 - start) }, (_, i) => {
      const id = `2601.${String(start + i).padStart(5, '0')}`;
      return `<entry><id>http://arxiv.org/abs/${id}</id><title>Diffusion ${id}</title><summary>Sampling experiments</summary><published>2026-01-01T00:00:00Z</published><author><name>Author ${i}</name></author><category term="cs.AI"/></entry>`;
    }).join('');
    return { status: 200, text: async () => `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>35</opensearch:totalResults>${entries}</feed>` };
  });
  try {
    core.init(dir);
    const first = await core.updateFeed({ count: 10 });
    assert.equal(first.libraryTotal, 10);
    core.init(dir);
    const second = await core.updateFeed({ count: 20 });
    assert.equal(second.libraryTotal, 30);
    assert.equal(second.addedPapers, 20);
    assert.deepEqual(starts, [0, 0, 10]);
    const progress = storage.readRecords('sync.arxiv');
    assert.equal(Object.values(progress)[0].nextOffset, 30);
    fail = true;
    await assert.rejects(core.updateFeed({ count: 10 }), /更新失败/);
    assert.deepEqual(storage.readRecords('sync.arxiv'), progress);
    assert.equal(storage.readCache().papers.length, 30);
  } finally {
    core.setFetcherForTest(null);
    core.flushCacheNow();
    storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
