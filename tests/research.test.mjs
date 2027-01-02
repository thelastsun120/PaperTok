import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { SqliteStorage, openStorage } from '../electron/storage.js';
import { createResearchRuntime } from '../electron/research.js';
import { readAttachments } from '../electron/attach.js';
import { extractPdfPages, chunkPages, selectPassages, createFullTextLoader } from '../electron/fulltext.js';
import * as core from '../electron/core.js';

const model = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'test-model', apiKey: 'test-secret-key' };
const paper = {
  arxiv_id: '2601.00001', title: 'Retrieval evaluation', authors: ['Example Author'],
  abstract: 'We compare retrieval evaluation methods on open datasets.', tags: ['retrieval'],
  published: '2026-01-01',
};
const paper2 = {
  arxiv_id: '2601.00002', title: 'Neural ranking methods', authors: ['Second Author'],
  abstract: 'Neural ranking models learn ordering functions from click logs.', tags: ['ranking'],
  published: '2026-01-02',
};
const completion = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
  headers: { 'Content-Type': 'application/json' },
});
const selectReply = (body) => {
  const payload = JSON.parse(body.messages[1].content);
  const ids = (payload.candidates || []).slice(0, 2).map((candidate) => candidate.id);
  return completion(JSON.stringify({ selected: ids.map((id) => ({ id, reason: '与问题语义相关' })) }));
};
const noteReply = (body) => {
  const payload = JSON.parse(body.messages[1].content);
  return completion(JSON.stringify({
    main_question: `${payload.title} 的研究问题`, methods: ['方法A'], datasets: ['数据集A'],
    contributions: ['贡献A'], results: ['结果A'], limitations: ['局限A'], summary: `${payload.title} 的概括。`,
  }));
};
const subtopicReply = () => completion(JSON.stringify({
  status: '该子主题研究持续推进。', consensus: ['方法A得到共识'], controversies: ['样本规模存在争议'],
  gaps: ['缺少跨领域验证'], evolution: '由传统方法演进到深度方法。',
}));
const globalReply = () => completion(JSON.stringify({
  overview: '领域整体快速发展。', consensus: ['检索评测方法持续改进'], controversies: ['基准可比性存在争议'],
  gaps: ['缺少真实场景评估'], evolution: '由词法向语义演进', method_trends: '神经方法与词法方法融合',
  subtopic_differences: '各子主题侧重不同', outlook: '未来关注可复现评测',
}));
// 阅读笔记 / 子主题分析 / 全局综合分析阶段的统一模拟回复；非这些阶段返回 null
const analysisReply = (body) => {
  const system = body.messages[0].content;
  if (system.includes('论文阅读助手')) return noteReply(body);
  if (system.includes('同一研究子主题下')) return subtopicReply();
  if (system.includes('进行全局综合分析')) return globalReply();
  return null;
};
const defaultStageReply = (body, reportText = '研究基于所选论文摘要。该论文比较了检索评测方法 [E1]。') => {
  const system = body.messages[0].content;
  if (system.includes('拆为')) return completion('{"queries":["retrieval evaluation"]}');
  if (system.includes('语义相关性筛选')) return selectReply(body);
  const analysis = analysisReply(body);
  if (analysis) return analysis;
  return completion(reportText);
};

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-research-'));
  const db = new SqliteStorage(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.writeCache(null, new Map([[paper.arxiv_id, paper]]));
  const calls = [];
  const dependencies = {
    db,
    search: async (query) => db.searchResearchPapers(query),
    postJson: async (_url, body, headers) => {
      calls.push({ body, headers });
      return defaultStageReply(body);
    },
    ...overrides,
  };
  return { db, dir, calls, dependencies, runtime: createResearchRuntime(dependencies) };
}

async function waitFor(runtime, id, status) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const task = runtime.get(id);
    if (task.status === status) return task;
    await delay(10);
  }
  assert.fail(`任务未进入 ${status}，当前为 ${JSON.stringify(runtime.get(id))}`);
}

test('本地 FTS5 → 模型自动语义选文 → 证据引用报告，持久化不含密钥', async (t) => {
  const { db, runtime, calls } = fixture(t);
  assert.deepEqual(db.searchResearchPapers('" OR * '), []);
  assert.equal(db.searchResearchPapers('retrieval')[0].arxiv_id, paper.arxiv_id);
  const { id } = runtime.start({ question: '比较检索评测方法', model });
  const completed = await waitFor(runtime, id, 'completed');
  assert.equal(completed.papers.length, 1);
  // plan + select + 1 篇阅读笔记 + 1 个子主题分析 + 全局分析 + 报告
  assert.equal(calls.length, 6);
  assert.equal(completed.evidence[0].paperId, paper.arxiv_id);
  assert.equal(completed.evidence[0].text, paper.abstract);
  assert.equal(completed.evidence[0].location, 'abstract');
  assert.equal(completed.evidence[0].reason, '与问题语义相关');
  assert.equal(completed.evidence[0].noteStatus, 'done');
  assert.equal(completed.evidence[0].note.methods[0], '方法A');
  assert.equal(completed.subtopicAnalyses.length, 1);
  assert.equal(completed.subtopicAnalyses[0].paperIds[0], 'E1');
  assert.equal(completed.globalAnalysis.overview, '领域整体快速发展。');
  assert.ok(completed.report.includes('[E1]'));
  assert.equal(calls[0].headers.Authorization, `Bearer ${model.apiKey}`);
  assert.equal(JSON.stringify(db.readResearchTasks()).includes(model.apiKey), false);
  assert.deepEqual(completed.events.map((event) => event.sequence), completed.events.map((_, index) => index + 1));
  db.writeCache(null, new Map());
  assert.equal(db.searchResearchPapers('retrieval').length, 0);
  assert.equal(runtime.get(id).evidence[0].text, paper.abstract);
  assert.equal(createResearchRuntime({ db, search: async () => [], postJson: async () => {} }).get(id).status, 'completed');
});

test('失败后按检索游标继续，已完成规划及查询不会重跑', async (t) => {
  const searched = [];
  let fail = true;
  let plans = 0;
  const { runtime } = fixture(t, {
    search: async (query) => {
      searched.push(query);
      if (query === 'second' && fail) throw new Error('临时检索失败');
      return [paper];
    },
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) { plans++; return completion('{"queries":["first","second"]}'); }
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      return completion('比较了检索评测方法 [E1]。');
    },
  });
  const { id } = runtime.start({ question: '检索比较的研究问题', model });
  await waitFor(runtime, id, 'failed');
  assert.equal(runtime.get(id).nextQuery, 1);
  fail = false;
  runtime.resume({ id, model });
  await waitFor(runtime, id, 'completed');
  assert.equal(plans, 1);
  assert.deepEqual(searched, ['first', 'second', 'second']);
});

test('取消后返回的检索结果不会覆盖取消状态，随后可恢复', async (t) => {
  let release;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const pending = new Promise((resolve) => { release = resolve; });
  const { runtime } = fixture(t, { search: async () => { entered(); return pending; } });
  const { id } = runtime.start({ question: '取消中的检索研究任务', model });
  await started;
  runtime.cancel(id);
  release([paper]);
  await delay(30);
  assert.equal(runtime.get(id).status, 'cancelled');
  assert.equal(runtime.get(id).papers.length, 0);
  runtime.resume({ id, model });
  await waitFor(runtime, id, 'completed');
});

test('模型调用支持中止，任务取消前后都可正确释放并发槽', async (t) => {
  const { runtime } = fixture(t, {
    postJson: async (_url, _body, _headers, signal) => {
      await delay(10000, null, { signal });
      return completion('{}');
    },
  });
  const first = runtime.start({ question: '第一个待取消研究', model });
  runtime.cancel(first.id);
  await delay(20);
  const second = runtime.start({ question: '第二个待取消研究', model });
  await delay(20);
  runtime.cancel(second.id);
  await delay(20);
  assert.equal(runtime.get(second.id).status, 'cancelled');
  const third = runtime.start({ question: '第三个待取消研究', model });
  runtime.cancel(third.id);
  await delay(20);
});

test('未知证据编号阻止完成，重试报告复用已选证据', async (t) => {
  let correct = false;
  let reportCalls = 0;
  const { runtime } = fixture(t, {
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["retrieval"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      reportCalls++;
      return completion(correct ? '比较了检索评测方法 [E1]。' : '未知来源 [E999]。');
    },
  });
  const { id } = runtime.start({ question: '核对研究报告证据引用', model });
  const failed = await waitFor(runtime, id, 'failed');
  assert.equal(failed.phase, 'report');
  assert.equal(failed.report, '');
  assert.equal(failed.evidence.length, 1);
  assert.equal(reportCalls, 1);
  correct = true;
  runtime.resume({ id, model });
  await waitFor(runtime, id, 'completed');
  assert.equal(reportCalls, 2);
});

test('语义筛选结果无效时停在 select 阶段，恢复后不重复检索与规划', async (t) => {
  let invalid = true;
  let plans = 0;
  let selects = 0;
  const searched = [];
  const { runtime } = fixture(t, {
    search: async (query) => { searched.push(query); return [paper]; },
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) { plans++; return completion('{"queries":["retrieval evaluation"]}'); }
      if (system.includes('语义相关性筛选')) {
        selects++;
        return invalid
          ? completion('{"selected":[{"id":"2601.99999","reason":"不存在的编号"}]}')
          : selectReply(body);
      }
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      return completion('比较了检索评测方法 [E1]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const { id } = runtime.start({ question: '比较检索评测方法' });
  const failed = await waitFor(runtime, id, 'failed');
  assert.equal(failed.phase, 'select');
  assert.match(failed.error, /未筛选出相关论文/);
  invalid = false;
  runtime.resume({ id });
  const done = await waitFor(runtime, id, 'completed');
  assert.equal(done.evidence[0].paperId, paper.arxiv_id);
  assert.deepEqual(searched, ['retrieval evaluation']);
  assert.equal(plans, 1);
  assert.equal(selects, 2);
});

test('重启将执行中任务标记中断，复用已保存的报告阶段', async (t) => {
  const { db, dependencies } = fixture(t);
  db.writeResearchTask({
    id: 'interrupted', question: '重启后的研究问题', source: 'local', status: 'running', phase: 'report',
    papers: [paper], queries: ['retrieval'], events: [], report: '', createdAt: 1, updatedAt: 1,
    evidence: [{ id: 'E1', paperId: paper.arxiv_id, location: 'abstract', text: paper.abstract }],
  });
  const runtime = createResearchRuntime(dependencies);
  assert.equal(runtime.get('interrupted').status, 'interrupted');
  runtime.resume({ id: 'interrupted', model });
  await waitFor(runtime, 'interrupted', 'completed');
});

test('输入与并发限制先校验，错误日志不落模型密钥', async (t) => {
  const { db, runtime } = fixture(t, { postJson: async () => { throw new Error(`bad ${model.apiKey}`); } });
  assert.throws(() => runtime.start({ question: '有效研究问题', model: { ...model, baseUrl: 'file:///tmp/model' } }), /HTTP/);
  assert.equal(db.readResearchTasks().length, 0);
  const first = runtime.start({ question: '第一个研究问题', model });
  assert.throws(() => runtime.resume({ id: first.id, model }), /正在执行/);
  runtime.start({ question: '第二个研究问题', model });
  assert.throws(() => runtime.start({ question: '第三个研究问题', model }), /最多/);
  await waitFor(runtime, first.id, 'failed');
  assert.equal(JSON.stringify(db.readResearchTasks()).includes(model.apiKey), false);
});

test('Core 正常入口通过本地兼容模型服务完成研究及持久化', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-research-core-'));
  const db = new SqliteStorage(dir);
  db.writeCache(new Map([['pool:v1:test', {
    key: 'pool:v1:test', items: [{ id: paper.arxiv_id }], fetchedAt: Date.now(), lastAccessAt: Date.now(), freshTtl: Number.MAX_SAFE_INTEGER,
  }]]), new Map([[paper.arxiv_id, paper]]));
  db.close();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    res.setHeader('Content-Type', 'application/json');
    const system = body.messages[0].content;
    let content = '全文片段比较检索评测方法 [E1.1]。';
    if (system.includes('拆为')) content = '{"queries":["retrieval evaluation"]}';
    else if (system.includes('语义相关性筛选')) {
      const payload = JSON.parse(body.messages[1].content);
      content = JSON.stringify({ selected: payload.candidates.map((candidate) => ({ id: candidate.id, reason: '相关' })) });
    } else if (system.includes('论文阅读助手')) {
      content = JSON.stringify({ main_question: '检索评测问题', methods: ['方法'], datasets: ['数据集'], contributions: ['贡献'], results: ['结果'], limitations: ['局限'], summary: '概括' });
    } else if (system.includes('同一研究子主题下')) {
      content = JSON.stringify({ status: '现状', consensus: ['共识'], controversies: ['争议'], gaps: ['空白'], evolution: '演化' });
    } else if (system.includes('进行全局综合分析')) {
      content = JSON.stringify({ overview: '概况', consensus: ['共识'], controversies: ['争议'], gaps: ['空白'], evolution: '演化', method_trends: '方法', subtopic_differences: '差异', outlook: '展望' });
    }
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    core.setFullTextForTest(null);
    core.flushCacheNow();
    openStorage(dir).close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  core.setFullTextForTest(async () => ({
    totalPages: 2,
    pages: [
      { page: 1, text: 'Retrieval evaluation methods and experiments on open datasets. '.repeat(8) },
      { page: 2, text: 'Dense retrieval evaluation with recall metrics and analysis. '.repeat(8) },
    ],
  }));
  core.init(dir);
  const localModel = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'test' };
  const { id } = await core.dispatch('researchStart', [{ question: '检索评测方法比较', model: localModel }]);
  async function waitCore(status) {
    for (let index = 0; index < 200; index++) {
      const task = await core.dispatch('researchGet', [id]);
      if (task.status === status) return task;
      await delay(10);
    }
    assert.fail(`Core 任务未进入 ${status}：${JSON.stringify(await core.dispatch('researchGet', [id]))}`);
  }
  const task = await waitCore('completed');
  assert.equal(task.evidence[0].text, paper.abstract);
  assert.equal(task.evidence[0].location, 'full_text');
  assert.equal(task.evidence[0].passages.length, 2);
  assert.equal(task.evidence[0].pageCount, 2);
  assert.equal(task.evidence[0].note.methods[0], '方法');
  assert.equal(task.subtopicAnalyses.length, 1);
  assert.equal(task.globalAnalysis.overview, '概况');
  assert.ok(task.report.includes('[E1.1]'));
  assert.equal(requests.length, 6);
  assert.equal((await core.dispatch('researchList'))[0].paperCount, 1);
  core.init(dir);
  assert.equal((await core.dispatch('researchGet', [id])).status, 'completed');
});

test('项目归档和连续追问复用上下文，设置与密钥独立持久化', async (t) => {
  const { db, runtime, calls } = fixture(t);
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const project = runtime.createProject({ name: '检索评测' });
  const first = runtime.start({ question: '比较检索评测方法', projectId: project.id });
  await waitFor(runtime, first.id, 'completed');

  const followup = runtime.start({ question: '这些方法在开放数据集上有何局限？', conversationId: first.id });
  assert.equal(runtime.get(followup.id).conversationId, first.id);
  assert.equal(runtime.get(followup.id).projectId, project.id);
  await waitFor(runtime, followup.id, 'completed');
  // 第一轮 6 次调用（规划、筛选、笔记、子主题、全局、报告），第二轮规划排在第 7 次
  const plannerInput = JSON.parse(calls[6].body.messages[1].content);
  assert.match(plannerInput.previousContext, /比较检索评测方法/);
  assert.match(plannerInput.previousContext, /\[E1\]/);
  assert.equal(runtime.projects()[0].count, 1);

  const staleRoot = db.readResearchTask(first.id);
  staleRoot.status = 'failed';
  db.writeResearchTask(staleRoot);
  assert.throws(() => runtime.resume({ id: first.id, selectedIds: [paper.arxiv_id] }), /最新一轮/);
  const settings = runtime.settingsGet();
  assert.equal(settings.keyConfigured, true);
  assert.deepEqual(db.readResearchConfig(), { baseUrl: model.baseUrl, model: model.model });
  assert.equal(JSON.stringify(db.readResearchTasks()).includes(model.apiKey), false);
  const archive = runtime.createProject({ name: '归档' });
  runtime.moveConversation({ id: followup.id, projectId: archive.id });
  assert.equal(runtime.get(first.id).projectId, archive.id);
  assert.equal(runtime.get(followup.id).projectId, archive.id);
  runtime.deleteProject(archive.id);
  runtime.deleteProject(project.id);
  assert.equal(runtime.get(followup.id).projectId, '');
});

test('单次 API 配置保存同时更新模型与密钥，并接受带斜杠及完整端点', async (t) => {
  const { db, runtime } = fixture(t);
  const savedKeys = [];
  const config = runtime.settingsSet({
    baseUrl: 'https://api.example.com/custom/v1/chat/completions/',
    model: 'compatible-model',
    apiKey: ' bEaReR new-secret ',
  }, (key) => savedKeys.push(key));
  assert.deepEqual(config, {
    baseUrl: 'https://api.example.com/custom/v1',
    model: 'compatible-model',
    keyConfigured: true,
  });
  assert.deepEqual(db.readResearchConfig(), { baseUrl: config.baseUrl, model: config.model });
  assert.deepEqual(savedKeys, ['new-secret']);
  assert.equal(JSON.stringify(db.readResearchTasks()).includes('new-secret'), false);

  assert.throws(() => runtime.settingsSet({
    baseUrl: 'https://api.example.com/v1?token=unsafe',
    model: 'another-model',
    apiKey: 'other-secret',
  }, (key) => savedKeys.push(key)), /API 地址需使用 HTTP 或 HTTPS/);
  assert.deepEqual(db.readResearchConfig(), { baseUrl: config.baseUrl, model: config.model });
  assert.deepEqual(savedKeys, ['new-secret']);
});

test('模型请求使用单个 Bearer 前缀，401 区分缺少密钥和认证被拒绝', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ path: req.url, authorization: req.headers.authorization });
    req.resume();
    res.writeHead(401).end(model.apiKey);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { db, runtime } = fixture(t, { postJson: core.postJson });
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  runtime.settingsSet({ baseUrl: `${baseUrl}/chat/completions`, model: model.model });

  const { id } = runtime.start({ question: '比较检索评测方法' });
  assert.match((await waitFor(runtime, id, 'failed')).error, /HTTP 401.*未携带 API Key/);

  runtime.keySet(`Bearer ${model.apiKey}`);
  runtime.resume({ id });
  assert.match((await waitFor(runtime, id, 'failed')).error, /HTTP 401.*已携带 API Key/);
  assert.deepEqual(requests, [
    { path: '/v1/chat/completions', authorization: undefined },
    { path: '/v1/chat/completions', authorization: `Bearer ${model.apiKey}` },
  ]);
  assert.equal(JSON.stringify(db.readResearchTask(id)).includes(model.apiKey), false);
});

test('数据目录迁移保留数据库、缓存和研究证据，目标有数据时拒绝覆盖', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-data-move-'));
  const source = path.join(dir, 'source');
  const destination = path.join(dir, 'destination');
  const occupied = path.join(dir, 'occupied');
  fs.mkdirSync(source);
  fs.mkdirSync(path.join(source, 'pdfs'), { recursive: true });
  fs.writeFileSync(path.join(source, 'pdfs', 'saved.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46]));
  const storage = new SqliteStorage(source);
  storage.writeResearchTask({ id: 'retained', question: '迁移后保留的研究', status: 'completed', updatedAt: Date.now(), papers: [], evidence: [{ text: '原始摘要证据' }] });
  storage.writeCache(new Map([['pool:v1:moved', { key: 'pool:v1:moved', items: [] }]]), new Map());
  storage.close();
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, 'user-file.txt'), 'keep');
  core.init(source);
  t.after(() => { openStorage(path.join(dir, 'destination')).close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await core.dispatch('researchSettingsSet', [{ baseUrl: model.baseUrl, model: model.model }]);
  core.setResearchApiKey(model.apiKey);
  const customPdfs = path.join(source, 'custom-pdfs');
  await core.dispatch('setDownloadDir', [customPdfs]);
  assert.throws(() => core.changeDataDirectory(occupied), /必须是空的/);
  assert.equal(core.getDataDirectory(), source);
  const result = core.changeDataDirectory(destination);
  assert.equal(result.changed, true);
  assert.equal(core.getDataDirectory(), destination);
  assert.deepEqual(fs.readFileSync(path.join(destination, 'pdfs', 'saved.pdf')), Buffer.from([0x25, 0x50, 0x44, 0x46]));
  assert.equal((await core.dispatch('getDownloads')).dir, path.join(destination, 'custom-pdfs'));
  assert.equal((await core.dispatch('researchSettingsGet')).keyConfigured, true);
  assert.equal((await core.dispatch('researchGet', ['retained'])).evidence[0].text, '原始摘要证据');
  assert.deepEqual(fs.readFileSync(path.join(occupied, 'user-file.txt'), 'utf8'), 'keep');
  core.init(source);
  assert.equal(core.getDataDirectory(), source);
});

test('活动研究期间拒绝切换数据目录', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-data-busy-'));
  const source = path.join(dir, 'source');
  fs.mkdirSync(source);
  core.init(source);
  let entered;
  const requestStarted = new Promise((resolve) => { entered = resolve; });
  const server = http.createServer((req) => { req.resume(); entered(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await core.dispatch('researchSettingsSet', [{ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: model.model }]);
  core.setResearchApiKey(model.apiKey);
  t.after(() => {
    server.closeAllConnections();
    server.close();
    core.flushCacheNow();
    openStorage(source).close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const task = await core.dispatch('researchStart', [{ question: '活动中的研究任务' }]);
  await requestStarted;
  assert.throws(() => core.changeDataDirectory(path.join(dir, 'target')), /等待研究/);
  await core.dispatch('researchCancel', [task.id]);
  await delay(20);
});

test('多模型配置：独立密钥、对话内切换与删除回退', async (t) => {
  const { db, runtime, calls } = fixture(t);
  const saved = [];
  const persist = (key, profileId) => saved.push([key, profileId]);
  const first = runtime.saveModel({ name: '本地模型', baseUrl: 'http://127.0.0.1:11434/v1', model: 'model-a', apiKey: 'key-a' }, persist);
  assert.equal(first.profiles.length, 1);
  const idA = first.activeId;
  assert.equal(first.profiles[0].keyConfigured, true);
  assert.deepEqual(saved.at(-1), ['key-a', idA]);
  assert.deepEqual(db.readResearchConfig(), { baseUrl: 'http://127.0.0.1:11434/v1', model: 'model-a' });

  const second = runtime.saveModel({ name: '远程模型', baseUrl: 'https://api.example.com/v1', model: 'model-b', apiKey: 'key-b' }, persist);
  const idB = second.activeId;
  assert.notEqual(idA, idB);
  assert.equal(second.profiles.length, 2);
  assert.deepEqual(saved.at(-1), ['key-b', idB]);
  assert.deepEqual(db.readResearchConfig(), { baseUrl: 'https://api.example.com/v1', model: 'model-b' });

  const { id } = runtime.start({ question: '比较检索评测方法' });
  await waitFor(runtime, id, 'completed');
  assert.equal(calls[0].headers.Authorization, 'Bearer key-b');
  assert.equal(calls[1].headers.Authorization, 'Bearer key-b');
  const switched = runtime.activateModel(idA);
  assert.equal(switched.activeId, idA);
  assert.deepEqual(db.readResearchConfig(), { baseUrl: 'http://127.0.0.1:11434/v1', model: 'model-a' });
  const next = runtime.start({ question: '检索评测有哪些指标' });
  await waitFor(runtime, next.id, 'completed');
  assert.equal(calls[6].headers.Authorization, 'Bearer key-a');
  assert.equal(JSON.stringify(db.readResearchTasks()).includes('key-a'), false);
  assert.equal(JSON.stringify(db.readResearchTasks()).includes('key-b'), false);

  // 编辑配置未填写密钥时保留原密钥；重名被拒绝
  const edited = runtime.saveModel({ id: idA, name: '本地模型-改', baseUrl: 'http://127.0.0.1:11434/v1', model: 'model-a2' }, persist);
  assert.equal(edited.profiles.find((item) => item.id === idA).keyConfigured, true);
  assert.equal(edited.profiles.find((item) => item.id === idA).model, 'model-a2');
  assert.throws(() => runtime.saveModel({ name: '远程模型', baseUrl: 'https://api.example.com/v1', model: 'x' }, persist), /同名/);

  const removed = runtime.removeModel(idB, persist);
  assert.equal(removed.profiles.length, 1);
  assert.deepEqual(saved.at(-1), ['', idB]);
  assert.equal(removed.activeId, idA);
  assert.throws(() => runtime.removeModel(idA, persist), /至少保留一个/);
});

test('引用本地文件与论文库论文进入任务上下文，路径不发送给模型', async (t) => {
  const { db, runtime, calls } = fixture(t, {
    search: async () => [],
    getPapers: (ids) => ids.map(() => paper),
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const attachment = { id: 'f1', name: 'notes.md', path: 'C:/tmp/notes.md', size: 20, kind: 'text', chars: 14, truncated: false, text: '用户笔记：关注检索评测的召回率' };
  const { id } = runtime.start({ question: '比较检索评测方法', attachments: [attachment], referencedPaperIds: [paper.arxiv_id] });
  const done = await waitFor(runtime, id, 'completed');
  assert.equal(done.papers.length, 1);
  assert.equal(done.papers[0].referenced, true);
  assert.equal(done.attachments[0].text, attachment.text);
  assert.equal(done.evidence[0].paperId, paper.arxiv_id);
  const plannerInput = JSON.parse(calls[0].body.messages[1].content);
  assert.match(plannerInput.attachments[0].excerpt, /用户笔记/);
  assert.equal(plannerInput.attachments[0].path, undefined);
  assert.equal(plannerInput.referencedPapers[0].title, paper.title);
  const selectionInput = JSON.parse(calls[1].body.messages[1].content);
  assert.equal(selectionInput.candidates[0].referenced, true);
  assert.equal(selectionInput.attachments[0].name, 'notes.md');

  const reportInput = JSON.parse(calls[5].body.messages[1].content);
  assert.equal(reportInput.attachments[0].name, 'notes.md');
  assert.match(reportInput.attachments[0].text, /召回率/);
  assert.equal(reportInput.attachments[0].path, undefined);
  assert.equal(done.title, '');
  assert.equal(runtime.list()[0].attachmentCount, 1);
  assert.equal(runtime.list()[0].hasReport, true);

  assert.throws(() => runtime.start({ question: '第二个研究问题', attachments: Array.from({ length: 6 }, (_, index) => ({ ...attachment, id: `f${index}` })) }), /最多引用 5 个文件/);
  assert.throws(() => runtime.start({ question: '第二个研究问题', referencedPaperIds: ['missing'] }), /不在本地论文库/);
  assert.equal(db.readResearchTasks().length, 1);
});

test('分组与任务支持重命名和删除，运行中的任务不可删除', async (t) => {
  const { runtime } = fixture(t);
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const project = runtime.createProject({ name: '旧分组' });
  const renamedProject = runtime.renameProject({ id: project.id, name: '新分组' });
  assert.equal(renamedProject.name, '新分组');
  const other = runtime.createProject({ name: '另一个分组' });
  assert.throws(() => runtime.renameProject({ id: project.id, name: other.name }), /同名/);
  assert.throws(() => runtime.renameProject({ id: project.id, name: '  ' }), /1 至 80/);

  const first = runtime.start({ question: '比较检索评测方法', projectId: project.id });
  await waitFor(runtime, first.id, 'completed');
  const followup = runtime.start({ question: '这些方法在开放数据集上有何局限', conversationId: first.id });
  await waitFor(runtime, followup.id, 'completed');
  runtime.renameConversation({ id: followup.id, title: '检索评测综述' });
  assert.equal(runtime.get(first.id).title, '检索评测综述');
  assert.equal(runtime.get(followup.id).title, '检索评测综述');
  assert.equal(runtime.list().find((item) => item.id === first.id).title, '检索评测综述');
  assert.throws(() => runtime.renameConversation({ id: first.id, title: '' }), /1 至 120/);

  const removed = runtime.deleteConversation(first.id);
  assert.equal(removed.deleted, 2);
  assert.equal(runtime.list().length, 0);
  assert.throws(() => runtime.get(first.id), /不存在/);

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  const { runtime: slow } = fixture(t, {
    postJson: async () => { await pending; return completion('{}'); },
  });
  slow.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  slow.keySet(model.apiKey);
  const running = slow.start({ question: '运行中的任务不可删除' });
  assert.throws(() => slow.deleteConversation(running.id), /正在运行/);
  slow.cancel(running.id);
  release();
  await delay(20);
});

test('本地文件读取支持文本与可解析 PDF，拒绝不支持的类型', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'notes.md'), '# 笔记\n关注 RAG 评测\n');
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
  const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Length 78 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello Ariadne PDF extraction test) Tj ET\nendstream\nendobj\n%%EOF`, 'latin1');
  fs.writeFileSync(path.join(dir, 'paper.pdf'), pdf);
  const result = await readAttachments([path.join(dir, 'notes.md'), path.join(dir, 'paper.pdf'), path.join(dir, 'blob.bin'), path.join(dir, 'missing.txt')]);
  assert.equal(result.items.length, 2);
  const note = result.items.find((item) => item.name === 'notes.md');
  assert.equal(note.kind, 'text');
  assert.match(note.text, /RAG 评测/);
  const pdfItem = result.items.find((item) => item.name === 'paper.pdf');
  assert.equal(pdfItem.kind, 'pdf');
  assert.match(pdfItem.text, /Hello Ariadne PDF extraction test/);
  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.some((message) => message.includes('blob.bin')));
  assert.ok(result.errors.some((message) => message.includes('missing.txt')));
  await assert.rejects(() => readAttachments([]), /未选择文件/);
});

function buildPdf(pageTexts) {
  const objects = [];
  const count = pageTexts.length;
  const kids = pageTexts.map((_, index) => `${3 + index * 2} 0 R`).join(' ');
  const fontId = 3 + count * 2;
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  pageTexts.forEach((text, index) => {
    const safe = String(text).replace(/[()\\]/g, ' ').replace(/\s+/g, ' ').trim();
    const content = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index++) out += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('PDF 按页提取、分块与 BM25 片段筛选，全文缓存避免重复下载', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-fulltext-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const page1 = 'Retrieval evaluation introduction ' + 'background text about benchmarks and datasets '.repeat(8);
  const page2 = 'Method section dense retrieval evaluation uses recall and normalized discounted gain ' + 'method details '.repeat(20);
  const pdf = buildPdf([page1, page2]);
  const parsed = await extractPdfPages(pdf);
  assert.equal(parsed.pages.length, 2);
  assert.equal(parsed.pages[0].page, 1);
  assert.match(parsed.pages[0].text, /Retrieval evaluation/);
  assert.match(parsed.pages[1].text, /normalized discounted gain/);

  let fetchCount = 0;
  const loader = createFullTextLoader({
    cacheDir: path.join(dir, 'fulltext'), minIntervalMs: 0,
    fetchPdf: async () => { fetchCount++; return pdf; },
  });
  const first = await loader({ arxiv_id: '2601.00001' });
  const second = await loader({ arxiv_id: '2601.00001' });
  assert.equal(fetchCount, 1);
  assert.equal(first.pages.length, 2);
  assert.equal(second.pages[1].page, 2);

  const chunks = chunkPages(first.pages, { maxChars: 220, overlap: 30 });
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((chunk) => chunk.page === 1 || chunk.page === 2));
  assert.deepEqual(chunks.map((chunk) => chunk.id), chunks.map((_, index) => index + 1));
  const picked = selectPassages(chunks, 'recall normalized discounted gain dense retrieval', { limit: 2 });
  assert.equal(picked.length, 2);
  assert.ok(picked.some((passage) => passage.page === 2 && /recall/.test(passage.text)));
  assert.ok(picked.every((passage, index) => index === 0 || picked[index - 1].id < passage.id));
  await assert.rejects(() => extractPdfPages(Buffer.from('not a pdf file')), /不是有效的 PDF/);
});

test('全文阶段生成片段证据并校验 [E#.#] 片段引用', async (t) => {
  const pages = [
    { page: 1, text: 'Introduction. Retrieval evaluation benchmarks compare lexical and dense retrievers with recall and ndcg metrics. '.repeat(6) },
    { page: 2, text: 'Method. Our dense retrieval evaluation pipeline uses a bi-encoder and hard negatives for training. '.repeat(6) },
    { page: 3, text: 'Experiments show strong gains on open datasets over baseline lexical retrieval systems. '.repeat(6) },
  ];
  let reportText = '该文报告了检索评测方法（第 1 页）[E1.1]。';
  let reportInput = null;
  const { runtime } = fixture(t, {
    loadFullText: async () => ({ pages, totalPages: 3 }),
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["retrieval evaluation"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      reportInput = JSON.parse(body.messages[1].content);
      return completion(reportText);
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);

  const { id } = runtime.start({ question: '比较检索评测方法' });
  const done = await waitFor(runtime, id, 'completed');
  const evidence = done.evidence[0];
  assert.equal(evidence.location, 'full_text');
  assert.equal(evidence.pageCount, 3);
  assert.equal(evidence.passages.length, 3);
  assert.deepEqual(evidence.passages.map((passage) => passage.page), [1, 2, 3]);
  assert.equal(evidence.fulltextStatus, 'done');
  assert.deepEqual(done.fulltextSummary, { total: 1, succeeded: 1, failed: 0 });
  const sent = reportInput.evidence[0];
  assert.equal(sent.location, 'full_text');
  assert.equal(sent.passages[0].ref, 'E1.1');
  assert.equal(sent.passages[0].page, 1);
  assert.match(sent.passages[1].text, /bi-encoder/);
  assert.match(done.events.map((event) => event.message).join('\n'), /全文处理完成：1\/1/);

  reportText = '引用不存在的片段 [E1.9]。';
  const second = runtime.start({ question: '检索评测有哪些指标' });
  const badPassage = await waitFor(runtime, second.id, 'failed');
  assert.equal(badPassage.phase, 'report');
  assert.match(badPassage.error, /不存在的全文片段/);

  reportText = '只引用整篇论文 [E1]。';
  runtime.resume({ id: second.id });
  const noPassage = await waitFor(runtime, second.id, 'failed');
  assert.match(noPassage.error, /未引用任何全文片段/);

  reportText = '方法细节见第 2 页 [E1.2]。';
  runtime.resume({ id: second.id });
  const completed = await waitFor(runtime, second.id, 'completed');
  assert.ok(completed.report.includes('[E1.2]'));
  assert.equal(completed.evidence[0].passages.length, 3);
});

test('全文获取失败时回退摘要证据并记录原因', async (t) => {
  const { runtime } = fixture(t, {
    loadFullText: async () => { throw new Error('下载 PDF 失败：HTTP 404'); },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const { id } = runtime.start({ question: '比较检索评测方法' });
  const done = await waitFor(runtime, id, 'completed');
  assert.equal(done.evidence[0].location, 'abstract');
  assert.equal(done.evidence[0].passages, undefined);
  assert.match(done.evidence[0].fulltextError, /HTTP 404/);
  assert.deepEqual(done.fulltextSummary, { total: 1, succeeded: 0, failed: 1 });
});

test('全文阶段断点续跑只处理未完成论文', async (t) => {
  const loaded = [];
  const { db, runtime } = fixture(t, {
    loadFullText: async (paper) => {
      loaded.push(paper.arxiv_id);
      return { pages: [{ page: 1, text: `Full text for ${paper.arxiv_id} retrieval evaluation methods and experiments. `.repeat(8) }], totalPages: 1 };
    },
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["retrieval evaluation"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      return completion('已有片段与新增全文片段对照后结论一致 [E1.1]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  db.writeResearchTask({
    id: 'ft-resume', question: '比较检索评测方法', title: '', source: 'local', status: 'failed', phase: 'fulltext',
    papers: [paper], queries: ['retrieval evaluation'], events: [], report: '', createdAt: 1, updatedAt: 1, nextQuery: 1,
    evidence: [
      { id: 'E1', paperId: '2601.00001', title: 'Retrieval evaluation', location: 'full_text', text: 'abstract', fulltextStatus: 'done', pageCount: 1, passages: [{ id: 1, page: 1, text: 'existing passage' }] },
      { id: 'E2', paperId: '2601.00002', title: 'Second paper', location: 'abstract', text: 'second abstract' },
    ],
    model: { baseUrl: model.baseUrl, model: model.model },
  });
  runtime.resume({ id: 'ft-resume' });
  const done = await waitFor(runtime, 'ft-resume', 'completed');
  assert.deepEqual(loaded, ['2601.00002']);
  assert.equal(done.evidence[0].passages[0].text, 'existing passage');
  assert.equal(done.evidence[1].location, 'full_text');
  assert.equal(done.evidence[1].passages.length, 1);
  assert.deepEqual(done.fulltextSummary, { total: 2, succeeded: 2, failed: 0 });
});

test('结构化阅读笔记与多阶段分析驱动报告生成', async (t) => {
  let reportInput = null;
  const { runtime } = fixture(t, {
    search: async () => [paper, paper2],
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["retrieval evaluation","neural ranking"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      reportInput = JSON.parse(body.messages[1].content);
      return completion('检索评测与神经排序方法各有侧重 [E1]，神经排序提供互补视角 [E2]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const { id } = runtime.start({ question: '检索评测与神经排序方法比较' });
  const done = await waitFor(runtime, id, 'completed');
  assert.equal(done.evidence.length, 2);
  for (const item of done.evidence) {
    assert.equal(item.noteStatus, 'done');
    assert.ok(item.note.main_question.includes('研究问题'));
    assert.equal(item.note.methods[0], '方法A');
  }
  assert.equal(done.subtopicAnalyses.length, 2);
  assert.deepEqual(done.subtopicAnalyses.map((item) => item.subtopic).sort(), ['neural ranking', 'retrieval evaluation']);
  assert.deepEqual(done.subtopicAnalyses.find((item) => item.subtopic === 'retrieval evaluation').paperIds, ['E1']);
  assert.deepEqual(done.subtopicAnalyses.find((item) => item.subtopic === 'neural ranking').paperIds, ['E2']);
  assert.equal(done.globalAnalysis.overview, '领域整体快速发展。');
  assert.equal(done.globalAnalysis.methodTrends, '神经方法与词法方法融合');
  assert.equal(reportInput.analysis.global.overview, '领域整体快速发展。');
  assert.equal(reportInput.analysis.subtopics.length, 2);
  assert.equal(reportInput.analysis.subtopics[0].status, '该子主题研究持续推进。');
  const messages = done.events.map((event) => event.message).join('\n');
  assert.match(messages, /结构化阅读笔记完成：2\/2 篇/);
  assert.match(messages, /多阶段分析完成，进入报告综合/);
});

test('阅读笔记调用失败后从 notes 阶段续跑，不重复已完成论文', async (t) => {
  const noteCalls = [];
  let failSecond = true;
  const { runtime } = fixture(t, {
    search: async () => [paper, paper2],
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["retrieval evaluation","neural ranking"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      if (system.includes('论文阅读助手')) {
        const payload = JSON.parse(body.messages[1].content);
        noteCalls.push(payload.evidenceId);
        if (payload.evidenceId === 'E2' && failSecond) throw new Error('模型临时不可用');
        return noteReply(body);
      }
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      return completion('比较了检索评测方法 [E1]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const { id } = runtime.start({ question: '检索评测与神经排序方法比较' });
  const failed = await waitFor(runtime, id, 'failed');
  assert.equal(failed.phase, 'notes');
  assert.equal(failed.evidence[0].noteStatus, 'done');
  assert.equal(failed.evidence[1].noteStatus, undefined);
  assert.match(failed.error, /模型临时不可用/);
  failSecond = false;
  runtime.resume({ id });
  const done = await waitFor(runtime, id, 'completed');
  assert.deepEqual(noteCalls, ['E1', 'E2', 'E2']);
  assert.equal(done.evidence[1].noteStatus, 'done');
  assert.equal(done.subtopicAnalyses.length, 2);
  assert.ok(done.globalAnalysis.overview);
});

test('子主题分析失败后恢复只补未完成子主题，全局分析与笔记不重跑', async (t) => {
  let failFirst = true;
  const subtopicCalls = [];
  let globalCalls = 0;
  const { db, runtime } = fixture(t, {
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('同一研究子主题下')) {
        const payload = JSON.parse(body.messages[1].content);
        subtopicCalls.push(payload.subtopic);
        if (failFirst) throw new Error('子主题模型临时失败');
        return subtopicReply();
      }
      if (system.includes('进行全局综合分析')) { globalCalls++; return globalReply(); }
      return completion('综合结论 [E1]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const note = { main_question: '问题', methods: ['方法'], datasets: [], contributions: [], results: [], limitations: [], summary: '概括' };
  db.writeResearchTask({
    id: 'an-resume', question: '比较检索与排序方法', title: '', source: 'local', status: 'failed', phase: 'analyze', createdAt: 1, updatedAt: 1,
    papers: [], queries: ['retrieval evaluation', 'neural ranking'], events: [], report: '',
    evidence: [
      { id: 'E1', paperId: '2601.00001', title: 'Retrieval evaluation', location: 'abstract', text: paper.abstract, note, noteStatus: 'done' },
      { id: 'E2', paperId: '2601.00002', title: 'Neural ranking', location: 'abstract', text: 'Neural ranking learns ordering.', note, noteStatus: 'done' },
    ],
    subtopicAnalyses: [{ id: 'g1', subtopic: 'retrieval evaluation', paperIds: ['E1'], status: '已有分析', consensus: ['已有共识'], controversies: [], gaps: [], evolution: '' }],
    globalAnalysis: null,
    model: { baseUrl: model.baseUrl, model: model.model },
  });
  runtime.resume({ id: 'an-resume' });
  const failed = await waitFor(runtime, 'an-resume', 'failed');
  assert.equal(failed.phase, 'analyze');
  assert.equal(failed.subtopicAnalyses.length, 1);
  assert.equal(globalCalls, 0);
  assert.match(failed.error, /子主题模型临时失败/);
  failFirst = false;
  runtime.resume({ id: 'an-resume' });
  const done = await waitFor(runtime, 'an-resume', 'completed');
  assert.deepEqual(subtopicCalls, ['neural ranking', 'neural ranking']);
  assert.equal(globalCalls, 1);
  assert.equal(done.subtopicAnalyses.length, 2);
  assert.ok(done.globalAnalysis.outlook);
  assert.equal(done.evidence[0].note.summary, '概括');
});

test('片段检索：零命中返回空，同页相邻重叠块与近重复块去重，标题词不被长查询截断', () => {
  const unrelated = [
    { id: 1, page: 1, text: 'This paper introduces a benchmark for code generation evaluation.' },
    { id: 2, page: 2, text: 'Experiments show accuracy improvements over prior baselines.' },
    { id: 3, page: 3, text: 'Ablations confirm each training component contributes.' },
  ];
  assert.deepEqual(selectPassages(unrelated, 'quantum entanglement photonic lattice', { limit: 4 }), []);

  // 60 个无命中填充词之后才出现标题唯一关键词：旧实现 48 词截断会丢掉它并返回空
  const longQuery = Array.from({ length: 60 }, (_, i) => `filler${i}`).join(' ') + ' calibration';
  const titleChunks = [
    { id: 1, page: 1, text: 'Unrelated introduction about robotic control systems.' },
    { id: 2, page: 2, text: 'We propose retrieval calibration for sparse attention layers.' },
  ];
  const titlePicked = selectPassages(titleChunks, longQuery, { limit: 4 });
  assert.deepEqual(titlePicked.map((item) => item.id), [2]);

  // 同页相邻块（重叠分块）都命中时只保留得分更高的一块
  const overlapA = 'recunk retrieval passage alpha ' + 'common filler words '.repeat(40);
  const overlapB = 'common filler words '.repeat(40) + ' recunk retrieval passage beta';
  const overlapPick = selectPassages([
    { id: 10, page: 5, text: overlapA },
    { id: 11, page: 5, text: overlapB },
  ], 'recunk retrieval passage', { limit: 4 });
  assert.equal(overlapPick.length, 1);

  // 跨页不视为相邻重叠：不同页的两块都可入选
  const crossPage = selectPassages([
    { id: 20, page: 1, text: 'retrieval evaluation methods on open datasets' },
    { id: 21, page: 2, text: 'retrieval evaluation metrics and benchmark results' },
  ], 'retrieval evaluation', { limit: 4 });
  assert.equal(crossPage.length, 2);
});

test('PDF 分块：密集长文超过 400 块时不再静默丢弃后页', () => {
  const pages = Array.from({ length: 60 }, (_, index) => ({
    page: index + 1,
    text: `Section ${index + 1}. ` + 'result method analysis evaluation experiment conclusion '.repeat(150),
  }));
  const chunks = chunkPages(pages);
  assert.ok(chunks.length > 400);
  assert.equal(Math.max(...chunks.map((chunk) => chunk.page)), 60);
  assert.ok(chunks.some((chunk) => chunk.page === 60));
});

test('全文与查询无词面交集时不误标为全文证据，回退摘要并继续生成报告', async (t) => {
  const { runtime } = fixture(t, {
    loadFullText: async () => ({
      pages: [{ page: 1, text: 'A quantum photonic lattice experiment with entangled states and optical cavities. '.repeat(5) }],
      totalPages: 1,
    }),
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);
  const { id } = runtime.start({ question: '比较检索评测方法' });
  const done = await waitFor(runtime, id, 'completed');
  const evidence = done.evidence[0];
  assert.equal(evidence.location, 'abstract');
  assert.equal(evidence.passages, undefined);
  assert.equal(evidence.fulltextStatus, 'failed');
  assert.match(evidence.fulltextError, /全文未切分出可用片段/);
  assert.deepEqual(done.fulltextSummary, { total: 1, succeeded: 0, failed: 1 });
});

test('全文阶段接入混合检索：pickPassages 结果优先，异常或不可用时回退 BM25', async (t) => {
  const pages = [{ page: 2, text: 'Quantum error correction with photonic qubits and fault tolerant logical gates. '.repeat(4) }];
  let mode = 'hybrid';
  let seen = null;
  const { runtime } = fixture(t, {
    search: async () => [paper],
    loadFullText: async () => ({ pages, totalPages: 1 }),
    pickPassages: async (ctx) => {
      seen = { paperId: ctx.paperId, chunkCount: ctx.chunks.length, hasSignal: !!ctx.signal, queries: ctx.queries };
      if (mode === 'throw') throw new Error('向量服务异常');
      if (mode === 'null') return null;
      const last = ctx.chunks[ctx.chunks.length - 1];
      return [{ id: last.id, page: last.page, text: last.text.slice(0, 90) }];
    },
    postJson: async (_url, body) => {
      const system = body.messages[0].content;
      if (system.includes('拆为')) return completion('{"queries":["quantum error correction"]}');
      if (system.includes('语义相关性筛选')) return selectReply(body);
      const analysis = analysisReply(body);
      if (analysis) return analysis;
      return completion('该方法见原文片段 [E1.1]。');
    },
  });
  runtime.settingsSet({ baseUrl: model.baseUrl, model: model.model });
  runtime.keySet(model.apiKey);

  const first = runtime.start({ question: '量子纠错的方法是什么' });
  const done = await waitFor(runtime, first.id, 'completed');
  assert.equal(seen.paperId, paper.arxiv_id);
  assert.ok(seen.chunkCount >= 1);
  assert.equal(seen.hasSignal, true);
  const ev = done.evidence[0];
  assert.equal(ev.location, 'full_text');
  assert.equal(ev.fulltextStatus, 'done');
  assert.equal(ev.passages.length, 1);
  assert.equal(ev.passages[0].page, 2);
  assert.ok(ev.passages[0].text.length <= 90);

  mode = 'throw';
  const second = runtime.start({ question: '量子纠错有哪些指标' });
  const fallback1 = await waitFor(runtime, second.id, 'completed');
  assert.equal(fallback1.evidence[0].fulltextStatus, 'done');
  assert.ok(fallback1.evidence[0].passages.length >= 1, '混合检索异常时应回退 BM25 选片段');
  assert.equal(fallback1.evidence[0].passages[0].page, 2);

  mode = 'null';
  const third = runtime.start({ question: '量子纠错还有什么局限' });
  const fallback2 = await waitFor(runtime, third.id, 'completed');
  assert.equal(fallback2.evidence[0].fulltextStatus, 'done');
  assert.ok(fallback2.evidence[0].passages.length >= 1);
});
