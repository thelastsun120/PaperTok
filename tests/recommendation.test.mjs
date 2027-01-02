import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStorage, openStorage } from '../electron/storage.js';
import { cosine, rocchioVector, textVector } from '../electron/lexical.js';
import * as cache from '../electron/cache.js';
import * as core from '../electron/core.js';
import { initRecommend, trackEvent, buildProfile, rankForYou, featureSimilarity, paperFeatures, extractConcepts } from '../electron/recommend.js';
import { tokenize } from '../electron/lexical.js';

const cleanups = new Map();

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-test-'));
  cleanups.set(dir, []);
  t.after(() => {
    for (const cleanup of cleanups.get(dir).reverse()) cleanup();
    cleanups.delete(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function database(t, dir = temporaryDirectory(t)) {
  const storage = new SqliteStorage(dir);
  cleanups.get(dir).push(() => storage.close());
  return storage;
}

function paper(id, title, category = 'cs.CL', author = `Author ${id}`) {
  return {
    arxiv_id: id, title, abstract: `${title}. We investigate reproducible experiments.`,
    categories: [category], primary_category: category, authors: [author], tags: [],
    published: new Date().toISOString(), abs_url: `https://arxiv.org/abs/${id}`,
  };
}

test('首次迁移原子导入用户、缓存和目录，重启后以 SQLite 为准', (t) => {
  const dir = temporaryDirectory(t);
  fs.mkdirSync(path.join(dir, 'cache'));
  const saved = paper('saved', 'Diffusion sampling');
  const legacy = {
    favorites: { saved: { paper: saved, note: '保留笔记', folderId: 'f1', savedAt: '2026-01-01' } },
    folders: { f1: { id: 'f1', name: '研究' } },
    history: [{ id: 'old', ts: 1 }, { id: 'new', ts: 2 }],
    downloads: { saved: { id: 'saved', status: 'done', path: 'saved.pdf' } },
    settings: { theme: 'dark' }, custom: { areas: [], authors: [] },
    recommend: { events: [{ type: 'save', id: 'saved', t: 1 }], papers: {}, disliked: { blocked: 1 } },
  };
  const contents = JSON.stringify(legacy);
  fs.writeFileSync(path.join(dir, 'store.json'), contents);
  fs.writeFileSync(path.join(dir, 'cache', 'papers.json'), JSON.stringify({ v: 1, papers: { saved } }));
  fs.writeFileSync(path.join(dir, 'cache', 'entries.json'), JSON.stringify({ v: 1, entries: [{ key: 'pool:v1:test', items: [{ id: 'saved' }] }] }));
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify({ v: 2, methods: [{ id: 'method' }] }));
  const storage = database(t, dir);
  const store = storage.readStore();
  assert.equal(store.favorites.saved.note, '保留笔记');
  assert.deepEqual(store.history, legacy.history);
  assert.deepEqual(store.downloads, legacy.downloads);
  assert.deepEqual(store.settings, legacy.settings);
  assert.deepEqual(store.custom, legacy.custom);
  assert.deepEqual(store.recommend.disliked, { blocked: 1 });
  assert.equal(storage.readCache().entries.length, 1);
  assert.equal(storage.readCatalog().methods[0].id, 'method');
  assert.equal(storage.recall(['diffusion'], ['saved'], 10)[0].id, 'saved');
  assert.equal(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'), contents);
  store.favorites.saved.note = '数据库笔记';
  storage.writeStore(store);
  storage.writeStore(store);
  assert.equal(storage.db.prepare('SELECT count(*) AS n FROM behavior_events').get().n, 1);
  storage.close();
  const reopened = database(t, dir);
  assert.equal(reopened.readStore().favorites.saved.note, '数据库笔记');
  assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 1);
});

test('损坏的旧文件会中止迁移，修复后可重新导入', (t) => {
  const dir = temporaryDirectory(t);
  fs.writeFileSync(path.join(dir, 'store.json'), '{invalid');
  assert.throws(() => new SqliteStorage(dir), /无法迁移旧数据/);
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ settings: { migrated: true } }));
  assert.equal(database(t, dir).readStore().settings.migrated, true);
});

test('旧缓存导入中途失败会回滚用户数据与迁移版本', (t) => {
  const dir = temporaryDirectory(t);
  fs.mkdirSync(path.join(dir, 'cache'));
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ settings: { migrated: true } }));
  const file = path.join(dir, 'cache', 'papers.json');
  fs.writeFileSync(file, JSON.stringify({ papers: { bad: { title: 'Invalid tags', tags: 'invalid' } } }));
  assert.throws(() => new SqliteStorage(dir), /join/);
  const failed = new DatabaseSync(path.join(dir, 'ariadne.sqlite'));
  try {
    assert.equal(failed.prepare('SELECT count(*) AS n FROM records').get().n, 0);
    assert.equal(failed.prepare('PRAGMA user_version').get().user_version, 0);
  } finally {
    failed.close();
  }
  fs.writeFileSync(file, JSON.stringify({ papers: {} }));
  assert.equal(database(t, dir).readStore().settings.migrated, true);
});

test('事务失败回滚全部数据，随后可以重试', (t) => {
  const storage = database(t);
  storage.writeStore({ favorites: { p: { note: 'old' } }, folders: {} });
  storage.db.exec("CREATE TRIGGER reject_folder BEFORE INSERT ON records WHEN new.namespace='store.folders' BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
  const next = { favorites: { p: { note: 'new' } }, folders: { f: { name: 'folder' } } };
  assert.throws(() => storage.writeStore(next), /test failure/);
  assert.equal(storage.readStore().favorites.p.note, 'old');
  storage.db.exec('DROP TRIGGER reject_folder');
  storage.writeStore(next);
  assert.equal(storage.readStore().favorites.p.note, 'new');
});

test('行为事件幂等保存，超过画像窗口的历史仍然持久化', (t) => {
  const storage = database(t);
  const events = Array.from({ length: 620 }, (_, i) => ({ eventId: `event-${i}`, type: 'view', id: 'p', t: i, dwellMs: 3000 }));
  storage.writeStore({ recommend: { events } });
  storage.writeStore({ recommend: { events: events.slice(-500) } });
  assert.equal(storage.db.prepare('SELECT count(*) AS n FROM behavior_events').get().n, 620);
  const restored = storage.readStore().recommend.events;
  assert.equal(restored.length, 500);
  assert.equal(restored[0].eventId, 'event-120');
});

test('BM25 过滤候选集合，索引随论文修改与清理同步', (t) => {
  const storage = database(t);
  const papers = new Map([
    ['a', paper('a', 'Diffusion image sampling')],
    ['b', paper('b', 'Robotic navigation control')],
  ]);
  storage.writeCache(new Map(), papers);
  assert.deepEqual(storage.recall(['diffusion'], ['b'], 10), []);
  assert.equal(storage.recall(['diffusion OR " sampling'], ['a', 'b'], 10)[0].id, 'a');
  papers.set('a', paper('a', 'Protein folding discovery'));
  storage.writeCache(null, papers);
  assert.equal(storage.recall(['diffusion'], ['a'], 10).length, 0);
  assert.equal(storage.recall(['protein'], ['a'], 10).length, 1);
  storage.writeCache(new Map(), new Map());
  assert.equal(storage.recall(['protein'], ['a'], 10).length, 0);
  assert.equal(storage.readCache().papers.length, 0);
});

test('Rocchio 正反馈提升相关方向，负反馈抑制对应词项', () => {
  const positive = [{ terms: textVector({ title: 'diffusion sampling robotics' }), weight: 5 }];
  const negative = [{ terms: textVector({ title: 'robotics control navigation' }), weight: 3 }];
  const baseline = rocchioVector([], positive, []);
  const profile = rocchioVector([], positive, negative);
  assert.ok(profile.get('diffusion') > profile.get('robotics'));
  assert.ok((profile.get('robotics') || 0) < baseline.get('robotics'));
  assert.ok(cosine(textVector({ title: 'diffusion sampling' }), profile) > cosine(textVector({ title: 'robotics navigation' }), profile));
  assert.deepEqual([...rocchioVector([], [], [])], []);
});

test('通过正常 core 入口完成反馈、推荐、收藏与重启恢复', async (t) => {
  const dir = temporaryDirectory(t);
  core.init(dir);
  const storage = openStorage(dir);
  cleanups.get(dir).push(() => { core.flushCacheNow(); storage.close(); });
  const candidates = Array.from({ length: 36 }, (_, i) => paper(
    `p${i}`, i < 12 ? `Diffusion sampling generation ${i}` : `Robotics navigation control ${i}`,
    ['cs.CL', 'cs.CV', 'cs.LG'][i % 3], i < 8 ? 'Shared author' : `Author ${i}`,
  ));
  for (const candidate of candidates) cache.upsertPaper(candidate);
  cache.putRefs('pool:v1:test', candidates.map((candidate) => candidate.arxiv_id));
  await core.dispatch('trackEvent', [{ type: 'search', query: 'diffusion sampling generation' }]);
  const summary = await core.dispatch('getProfileSummary');
  assert.ok(summary.topKeywords.includes('diffusion'));
  const result = await core.dispatch('getFeedPage', [{ mode: 'foryou', limit: 8, cycle: false }]);
  assert.equal(result.profile.algorithm, 'bm25-rocchio-mmr');
  assert.ok(result.items[0].title.includes('Diffusion'));
  assert.ok(result.items[0].reasons.some((reason) => reason.includes('关键词')));
  assert.equal(new Set(result.items.map((item) => item.arxiv_id)).size, result.items.length);
  const counts = new Map();
  for (const item of result.items) {
    const author = item.authors[0];
    counts.set(author, (counts.get(author) || 0) + 1);
  }
  assert.ok([...counts.values()].every((count) => count <= 2));
  const folder = core.createFolder({ name: '收藏夹' }).folder;
  core.saveFavorite({ paper: result.items[0], folderId: folder.id });
  core.updateNote(result.items[0].arxiv_id, '迁移后笔记');
  core.recordSeen(result.items[0]);
  core.flushCacheNow();
  core.init(dir);
  assert.equal(core.getLibrary().items[0].note, '迁移后笔记');
  assert.equal(core.getLibrary().items[0].folderId, folder.id);
  const next = await core.getFeedPage({ mode: 'foryou', limit: 8, cycle: false });
  assert.ok(next.items.every((item) => item.arxiv_id !== result.items[0].arxiv_id));
  cache.clearCache();
  assert.equal(storage.recall(['diffusion'], candidates.map((item) => item.arxiv_id), 10).length, 0);
  assert.equal(core.getLibrary().items[0].note, '迁移后笔记');
});

test('推荐入口支持空库、冷启动和 BM25 无匹配回退', async (t) => {
  const dir = temporaryDirectory(t);
  core.init(dir);
  const storage = openStorage(dir);
  cleanups.get(dir).push(() => { core.flushCacheNow(); storage.close(); });
  const empty = await core.getFeedPage({ mode: 'foryou', limit: 6, cycle: false });
  assert.deepEqual(empty.items, []);
  const candidates = Array.from({ length: 18 }, (_, i) => paper(
    `fallback${i}`, `Robotics navigation control ${i}`, ['cs.CL', 'cs.CV', 'cs.LG'][i % 3],
  ));
  for (const candidate of candidates) cache.upsertPaper(candidate);
  cache.putRefs('pool:v1:test', candidates.map((candidate) => candidate.arxiv_id));
  const cold = await core.getFeedPage({ mode: 'foryou', limit: 6, cycle: false });
  assert.equal(cold.profile.stage, 'cold');
  assert.equal(cold.items.length, 6);
  assert.equal(new Set(cold.items.map((item) => item.primary_category)).size, 3);
  await core.dispatch('trackEvent', [{ type: 'search', query: 'unmatchedlexicalquery' }]);
  const fallback = await core.getFeedPage({ mode: 'foryou', limit: 6, cycle: false });
  assert.equal(fallback.items.length, 6);
  assert.equal(new Set(fallback.items.map((item) => item.arxiv_id)).size, 6);
});


test('混合相似度融合概念重合，能识别同概念不同措辞的论文', () => {
  const a = paperFeatures({ title: 'Vision language pretraining', abstract: 'We align image and text representations.' });
  const b = paperFeatures({ title: 'VLM instruction following', abstract: 'We train multimodal assistants for image text tasks.' });
  assert.ok(a.c.some(([label]) => label === 'Vision-Language'));
  assert.ok(b.c.some(([label]) => label === 'Vision-Language'));
  const termOnly = cosine(a.terms, new Map(b.terms));
  const blended = featureSimilarity(a, b);
  assert.ok(blended > termOnly);
  assert.ok(blended <= 1 && blended >= 0);
});

test('久远的 dislike 负反馈随时间衰减，不永久压低兴趣画像', () => {
  const now = Date.now();
  const DAY = 86400000;
  const store = {
    favorites: {}, history: [], downloads: {},
    recommend: {
      events: [
        { type: 'search', q: 'quantum', t: now },
        { type: 'dislike', id: 'old-dislike', title: 'Quantum computing', c: [['Quantum', 1]], cats: ['quant-ph'], primary: 'quant-ph', au: ['Old Author'], t: now - 120 * DAY },
      ],
    },
  };
  initRecommend({ getStore: () => store, save: () => {}, recall: () => [] });
  const profile = buildProfile();
  assert.ok((profile.cMap.get('Quantum') || 0) > 0, 'decayed dislike should no longer cancel the quantum interest');
});

test('曝光疲劳：刚展示过的论文下一批被降权，且记录最近展示时间', () => {
  const store = { favorites: {}, history: [], downloads: {}, recommend: {} };
  let saves = 0;
  initRecommend({ getStore: () => store, save: () => { saves += 1; }, recall: () => [] });
  trackEvent({ type: 'search', query: 'diffusion sampling generation' });
  const published = new Date().toISOString();
  const candidates = ['p1', 'p2', 'p3', 'p4'].map((id) => ({
    arxiv_id: id, title: `Diffusion sampling generation ${id}`,
    abstract: 'We propose a diffusion sampling generation model.',
    categories: ['cs.CV'], primary_category: 'cs.CV', authors: [`Author ${id}`], tags: [], published,
  }));
  const first = rankForYou(candidates, 4, buildProfile()).items.map((x) => x.arxiv_id);
  assert.equal(first.length, 2);
  assert.ok(saves > 0);
  for (const id of first) assert.ok(Number(store.recommend.exposures.lastShown[id]) > 0);
  const second = rankForYou(candidates, 4, buildProfile()).items.map((x) => x.arxiv_id);
  assert.equal(second.length, 2);
  assert.ok(second.every((id) => !first.includes(id)), `second batch should prefer unexposed papers, got ${second.join(',')}`);
});

test('中文分词使用 CJK 二元组，中文概念别名可被识别', () => {
  const tokens = tokenize('多模态大模型视频理解的最新进展');
  assert.ok(tokens.includes('多模') && tokens.includes('模态') && tokens.includes('模型') && tokens.includes('理解'));
  assert.ok(tokens.every((token) => token.length >= 2));
  const concepts = extractConcepts({ title: '多模态大模型在视频理解中的推理与幻觉评估' });
  const labels = concepts.map(([label]) => label);
  assert.ok(labels.includes('Multimodal'));
  assert.ok(labels.includes('LLM'));
  assert.ok(labels.includes('Reasoning'));
  assert.ok(labels.includes('Hallucination'));
  assert.ok(labels.includes('Evaluation'));
});

test('中文检索兴趣在无词面重叠时按概念相关度排序', () => {
  const store = { favorites: {}, history: [], downloads: {}, recommend: {} };
  initRecommend({ getStore: () => store, save: () => {}, recall: () => [] });
  trackEvent({ type: 'search', query: '多模态大模型视频理解' });
  const published = new Date().toISOString();
  const candidates = [
    { arxiv_id: 'mm1', title: 'Multimodal large language models for video understanding', abstract: 'We study multimodal video reasoning.', categories: ['cs.CV'], primary_category: 'cs.CV', authors: ['Author A'], tags: [], published },
    { arxiv_id: 'rb1', title: 'Robotic navigation control in unknown environments', abstract: 'We control robots with classic planners.', categories: ['cs.RO'], primary_category: 'cs.RO', authors: ['Author B'], tags: [], published },
  ];
  const result = rankForYou(candidates, 4, buildProfile());
  assert.equal(result.items[0].arxiv_id, 'mm1');
  assert.ok(result.items[0].reasons.some((reason) => reason.includes('主题')));
});

test('更名兼容：旧 papertok.sqlite 自动复制为 ariadne.sqlite 并保留原库备份', (t) => {
  const dir = temporaryDirectory(t);
  const legacyFile = path.join(dir, 'papertok.sqlite');
  const raw = new DatabaseSync(legacyFile);
  raw.exec("CREATE TABLE records (namespace TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(namespace, key)); INSERT INTO records VALUES ('settings', 'marker', '{\"ok\":true}');");
  raw.close();

  const storage = database(t, dir);
  assert.ok(fs.existsSync(path.join(dir, 'ariadne.sqlite')), '应生成新的 ariadne.sqlite');
  assert.ok(fs.existsSync(legacyFile), '旧库应保留为备份');
  const row = storage.db.prepare("SELECT payload FROM records WHERE namespace='settings' AND key='marker'").get();
  assert.equal(row?.payload, '{"ok":true}');
});
