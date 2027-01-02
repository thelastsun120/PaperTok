import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as z from 'zod';
import { StateGraph, StateSchema, START, END, Command, interrupt } from '@langchain/langgraph';
import { SqliteStorage } from '../electron/storage.js';
import { NodeSqliteSaver } from '../electron/agent/sqlite-saver.js';
import { createAgentRuntime } from '../electron/agent/runtime.js';
import { createMemoryService } from '../electron/agent/memory.js';
import { checkAnswerCitations, normalizeMemoryProposals } from '../electron/agent/graph.js';

function temporary() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ariadne-agent-'));
}

async function cleanupDir(dir) {
  await new Promise((resolve) => setTimeout(resolve, 40));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 9000, interval = 30, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    const result = await fn();
    if (result) return result;
    if (Date.now() - started > timeout) throw new Error(`等待超时：${label}`);
    await sleep(interval);
  }
}

const SEED_PAPERS = [
  {
    arxiv_id: '1706.03762', title: 'Attention Is All You Need', authors: ['A. Vaswani'], published: '2017-06-12',
    primary_category: 'cs.CL', abstract: 'We propose the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions.',
  },
  {
    arxiv_id: '2005.11401', title: 'Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks', authors: ['P. Lewis'], published: '2020-05-22',
    primary_category: 'cs.CL', abstract: 'We explore RAG models which combine pre-trained parametric and non-parametric memory for language generation.',
  },
];

function makeFakeModel(options = {}) {
  const calls = [];
  const counters = { search: 0, llm: 0 };
  const apiKey = options.apiKey || 'sk-test-secret-1234567890';
  const reply = (content) => ({
    choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
    usage: { prompt_tokens: 120, completion_tokens: 30 },
  });
  const postJson = async (url, body, headers = {}, signal) => {
    counters.llm += 1;
    calls.push({ url, body, headers });
    if (options.slow && String(body?.messages?.[1]?.content || '').includes('慢请求')) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 600);
        const abort = () => {
          clearTimeout(timer);
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener?.('abort', abort, { once: true });
      });
    }
    if (options.failWithKey) throw new Error(`network error while using ${apiKey}`);
    const system = String(body?.messages?.[0]?.content || '');
    const user = String(body?.messages?.[1]?.content || '');
    if (system.includes('任务路由器')) return new Response(JSON.stringify(reply({ route: options.route || 'qa', reason: options.routeReason || '模型判定' })), { status: 200 });
    if (system.includes('文献筛选助手')) {
      const parsed = JSON.parse(user);
      return new Response(JSON.stringify(reply({ selected: (parsed.candidates || []).slice(0, 2).map((c, i) => ({ id: c.id, reason: `相关理由 ${i + 1}` })) })), { status: 200 });
    }
    if (system.includes('检索规划助手')) return new Response(JSON.stringify(reply({ queries: ['retrieval augmented generation', 'transformer attention'] })), { status: 200 });
    if (system.includes('综述助手')) {
      return new Response(JSON.stringify(reply(`# 调研综述\n\nRAG 将检索与生成结合 [E1]；Transformer 是基础架构 [E2]。`)), { status: 200 });
    }
    if (system.includes('知识库问答助手')) {
      return new Response(JSON.stringify(reply(options.qaAnswer || '结论：RAG 把检索与生成结合，适合知识密集型任务 [E1]。')), { status: 200 });
    }
    if (system.includes('记忆管理助手')) {
      const memories = options.memories !== undefined ? options.memories : [{ namespace: 'semantic', key: 'rag_focus', content: '用户关注 RAG 与知识密集型 NLP', importance: 0.8, tags: ['rag'] }];
      return new Response(JSON.stringify(reply({ memories })), { status: 200 });
    }
    if (system.includes('论文精读助手')) {
      return new Response(JSON.stringify(reply({ claims: [{ text: 'Transformer 仅基于注意力机制，移除循环结构 [E1]', refs: ['E1', 'E1.1'] }] })), { status: 200 });
    }
    if (system.includes('审稿人')) {
      return new Response(JSON.stringify(reply({ strengths: ['结构清晰 [E1]'], weaknesses: ['缺少长序列消融'], reproducibility: ['未公开训练细节'], openQuestions: ['长上下文效率如何？'] })), { status: 200 });
    }
    if (system.includes('文档分析助手')) {
      return new Response(JSON.stringify(reply('研究方法：Transformer 仅用注意力机制 [E1]，全文片段显示其并行训练优势 [E1.1]。\n\n局限：资料未覆盖复现细节。')), { status: 200 });
    }
    return new Response(JSON.stringify(reply('ok')), { status: 200 });
  };
  return { postJson, calls, counters, apiKey };
}

function seedRuntime(t, options = {}) {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  const fulltextDir = path.join(dir, 'fulltext');
  fs.mkdirSync(fulltextDir, { recursive: true });
  const model = makeFakeModel(options);
  let searchCalls = 0;
  const runtime = createAgentRuntime({
    storage,
    postJson: model.postJson,
    fulltextCacheDir: fulltextDir,
    resolveModel: () => ({ baseUrl: 'http://local.test/v1', model: 'fake-model', apiKey: model.apiKey }),
    search: async (query, source) => {
      searchCalls += 1;
      model.counters.search = searchCalls;
      if (options.searchError) throw new Error('arXiv 不可用');
      return options.searchPapers || SEED_PAPERS;
    },
    getPapers: (ids) => SEED_PAPERS.filter((paper) => ids.includes(paper.arxiv_id)),
    loadFullText: async (paper) => {
      if (options.fulltextError) throw new Error('全文下载失败');
      return {
        version: 'v1', arxivId: paper.arxiv_id, totalPages: 2,
        pages: [
          { page: 1, text: `Abstract. ${paper.title} proposes a method that uses attention mechanisms for retrieval augmented generation. `.repeat(5) },
          { page: 2, text: `Experiments show strong results on knowledge intensive NLP tasks with efficient parallel training. `.repeat(5) },
        ],
      };
    },
    pickPassages: null,
    searchLocal: (query) => options.localResults || SEED_PAPERS,
  });
  t.after(async () => {
    try { runtime.dispose(); } catch { /* ignore */ }
    try { storage.close(); } catch { /* ignore */ }
    await cleanupDir(dir);
  });
  return { dir, storage, runtime, model, searchCalls: () => searchCalls };
}

function runOf(runtime, threadId, runId) {
  return runtime.getThread(threadId).runs.find((run) => run.id === runId);
}

test('NodeSqliteSaver：checkpointer 跨实例恢复、interrupt/resume 不重跑已完成节点、deleteThread 清理', async (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  t.after(async () => { await sleep(30); storage.close(); await cleanupDir(dir); });

  const State = new StateSchema({
    question: z.string(),
    planItems: z.array(z.string()).default([]),
    approved: z.boolean().default(false),
    answer: z.string().default(''),
  });
  let planCalls = 0;
  let answerCalls = 0;
  const build = (checkpointer) => new StateGraph(State)
    .addNode('make_plan', async (state) => { planCalls += 1; return { planItems: [`q:${state.question}`] }; })
    .addNode('approve', async (state) => { const decision = interrupt({ ask: '确认？', plan: state.planItems }); return { approved: !!decision?.approved }; })
    .addNode('make_answer', async (state) => { answerCalls += 1; return { answer: `done:${state.approved}:${state.planItems.join(',')}` }; })
    .addEdge(START, 'make_plan').addEdge('make_plan', 'approve')
    .addConditionalEdges('approve', (state) => (state.approved ? 'make_answer' : END))
    .addEdge('make_answer', END)
    .compile({ checkpointer });

  const saver1 = new NodeSqliteSaver(storage);
  const graph1 = build(saver1);
  const config = { configurable: { thread_id: 'thread-1' } };
  const first = await graph1.invoke({ question: 'hello' }, config);
  assert.equal(planCalls, 1);
  assert.equal(answerCalls, 0);
  assert.equal(first.__interrupt__[0].value.ask, '确认？');
  assert.ok(Number(storage.db.prepare('SELECT COUNT(*) AS c FROM lg_checkpoints').get().c) >= 2);

  // 模拟重启：同一 SQLite 上的新 saver + 新图实例恢复
  const saver2 = new NodeSqliteSaver(storage);
  const graph2 = build(saver2);
  const snapshot = await graph2.getState(config);
  assert.deepEqual(snapshot.next, ['approve']);
  const resumed = await graph2.invoke(new Command({ resume: { approved: true } }), config);
  assert.equal(resumed.answer, 'done:true:q:hello');
  assert.equal(planCalls, 1, '恢复时不应重跑已完成节点');
  assert.equal(answerCalls, 1);

  const history = [];
  for await (const item of graph2.getStateHistory(config)) history.push(item);
  assert.ok(history.length >= 3);

  await saver2.deleteThread('thread-1');
  assert.equal(Number(storage.db.prepare("SELECT COUNT(*) AS c FROM lg_checkpoints WHERE thread_id='thread-1'").get().c), 0);
  assert.equal(Number(storage.db.prepare("SELECT COUNT(*) AS c FROM lg_writes WHERE thread_id='thread-1'").get().c), 0);
});

test('知识问答：本地检索 → 引用校验 → 记忆审批写入 → 多轮上下文与记忆召回；拒绝则不写记忆', async (t) => {
  const { runtime, storage, model } = seedRuntime(t);
  const started = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  let run = await waitFor(() => {
    const current = runOf(runtime, started.threadId, started.runId);
    return current && ['awaiting_approval', 'failed', 'completed'].includes(current.status) ? current : null;
  }, { label: '进入记忆审批' });
  assert.equal(run.status, 'awaiting_approval', run.error);
  assert.equal(run.interrupt.type, 'approve_memory');
  assert.equal(run.interrupt.items[0].namespace, 'semantic');
  assert.match(run.answer, /\[E1\]/, '审批挂起时应已持久化答案');
  assert.ok(run.citations.length >= 1);
  assert.equal(run.citationsCheck.grounded, true);

  runtime.resume({ runId: started.runId, decision: { approved: true, note: '保留' } });
  run = await waitFor(() => {
    const current = runOf(runtime, started.threadId, started.runId);
    return current && ['completed', 'failed'].includes(current.status) ? current : null;
  }, { label: '记忆审批后完成' });
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.route, 'qa');
  assert.equal(run.memory.written.length, 1);
  assert.match(run.answer, /RAG/);
  assert.ok(run.tokensIn > 0 && run.tokensOut > 0);

  const memories = runtime.listMemories();
  assert.equal(memories.stats.total, 1);
  assert.equal(memories.items[0].content, '用户关注 RAG 与知识密集型 NLP');
  assert.equal(memories.items[0].source, 'agent');
  assert.equal(memories.items[0].sourceRunId, started.runId);

  // 同一对话第二轮：带历史上下文，且召回上轮写入的记忆
  const second = runtime.start({ question: 'RAG 评测怎么做？', mode: 'qa', threadId: started.threadId });
  await waitFor(() => {
    const current = runOf(runtime, second.threadId, second.runId);
    return current && current.status === 'awaiting_approval' ? current : null;
  }, { label: '第二轮进入审批' });
  // 拒绝写入记忆
  runtime.resume({ runId: second.runId, decision: { approved: false } });
  const secondDone = await waitFor(() => {
    const current = runOf(runtime, second.threadId, second.runId);
    return current && ['completed', 'failed'].includes(current.status) ? current : null;
  }, { label: '第二轮完成' });
  assert.equal(secondDone.status, 'completed', secondDone.error);
  assert.equal(secondDone.memory.approved, false);
  assert.equal(runtime.listMemories().stats.total, 1, '拒绝后不应新增记忆');

  // 第二轮 qa_answer 请求中应带上对话历史与召回的长期记忆
  const qaCall = [...model.calls].reverse().find((call) => String(call.body?.messages?.[0]?.content || '').includes('知识库问答助手'));
  assert.ok(qaCall, '应发出第二轮问答请求');
  const qaPayload = JSON.parse(String(qaCall.body.messages[1].content));
  assert.match(qaPayload.historyContext, /RAG 是什么/, '同一对话的第二轮应携带历史上下文');
  assert.ok(qaPayload.memoryContext.some((line) => String(line).includes('用户关注 RAG')), '第二轮应召回上一轮写入的长期记忆');

  const spans = storage.db.prepare("SELECT detail FROM agent_spans WHERE run_id=? AND kind='llm' ORDER BY seq").all(second.runId).map((row) => JSON.parse(row.detail));
  assert.ok(spans.some((span) => span.outputPreview || span.promptPreview), 'LLM span 应记录脱敏后的提示/输出摘要');

  const trace = runtime.getTrace(second.runId);
  assert.equal(trace.verification.valid, true);
  const kinds = new Set(trace.spans.map((span) => span.kind));
  for (const kind of ['node', 'llm', 'tool', 'memory', 'guard', 'approval']) assert.ok(kinds.has(kind), `缺少 ${kind} span`);
});

test('显式“记住”指令在模型未提议时也会生成偏好记忆候选', async (t) => {
  const { runtime } = seedRuntime(t, { memories: [] });
  const started = runtime.start({ question: '请记住：以后回答先给结论，再展开要点', mode: 'qa' });
  const run = await waitFor(() => {
    const current = runOf(runtime, started.threadId, started.runId);
    return current && ['awaiting_approval', 'completed', 'failed'].includes(current.status) ? current : null;
  }, { label: '偏好记忆审批' });
  assert.equal(run.status, 'awaiting_approval', run.error);
  assert.equal(run.interrupt.type, 'approve_memory');
  assert.equal(run.interrupt.items[0].namespace, 'preference');
  assert.match(run.interrupt.items[0].content, /先给结论/);
});

test('文献调研：审批门拦截后不检索不生成；批准后执行子图并校验引用；拒绝则 declined', async (t) => {
  const { runtime, model, searchCalls } = seedRuntime(t, { memories: [] });
  const first = runtime.start({ question: '调研知识密集型 NLP 的最新进展', mode: 'research' });
  let run = await waitFor(() => {
    const current = runOf(runtime, first.threadId, first.runId);
    return current && ['awaiting_approval', 'failed', 'completed'].includes(current.status) ? current : null;
  }, { label: '调研审批门' });
  assert.equal(run.status, 'awaiting_approval', run.error);
  assert.equal(run.interrupt.type, 'approve_research');
  assert.equal(searchCalls(), 0, '审批前不应发起 arXiv 检索');

  runtime.resume({ runId: first.runId, decision: { approved: true, note: '侧重近三年工作' } });
  run = await waitFor(() => {
    const current = runOf(runtime, first.threadId, first.runId);
    return current && ['completed', 'failed', 'awaiting_approval'].includes(current.status) && current.status !== 'awaiting_approval' ? current : null;
  }, { label: '调研完成' });
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.route, 'research');
  assert.equal(run.declined, false);
  assert.match(run.answer, /\[E1\]/);
  assert.ok(run.citations.length >= 2);
  assert.equal(run.citationsCheck.invalid.length, 0);
  assert.ok(searchCalls() >= 1, '批准后应调用 arXiv 检索');
  const trace = runtime.getTrace(first.runId);
  const names = trace.spans.map((span) => `${span.kind}:${span.name}`);
  assert.ok(names.includes('subgraph:research_subgraph'));
  assert.ok(names.includes('tool:search_arxiv'));
  assert.ok(names.includes('tool:read_fulltext'));
  assert.ok(trace.spans.some((span) => span.kind === 'approval' && span.name === 'approved'));
  assert.ok(trace.verification.valid);

  // 拒绝路径：不产生新的检索调用，状态为 completed + declined
  const before = searchCalls();
  const second = runtime.start({ question: '综述一下 RAG 进展', mode: 'research' });
  const gated = await waitFor(() => {
    const current = runOf(runtime, second.threadId, second.runId);
    return current && current.status === 'awaiting_approval' ? current : null;
  }, { label: '第二次调研审批门' });
  runtime.resume({ runId: second.runId, decision: { approved: false } });
  const declined = await waitFor(() => {
    const current = runOf(runtime, second.threadId, second.runId);
    return current && current.status === 'completed' ? current : null;
  }, { label: '拒绝后结束' });
  assert.equal(declined.declined, true);
  assert.match(declined.answer, /已取消/);
  assert.equal(searchCalls(), before, '拒绝后不应发起检索');
  assert.ok(model.calls.length > 0);
});

test('文档分析：引用论文 → 全文取证 → 嵌套子图（doc_analysis → doc_evidence）→ 引用校验通过', async (t) => {
  const { runtime } = seedRuntime(t, { memories: [] });
  const started = runtime.start({ question: '这篇论文的方法和局限是什么？', mode: 'doc', referencedPaperIds: ['1706.03762'] });
  const run = await waitFor(() => {
    const current = runOf(runtime, started.threadId, started.runId);
    return current && ['completed', 'failed', 'awaiting_approval'].includes(current.status) ? current : null;
  }, { label: '文档分析完成' });
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.route, 'doc');
  assert.match(run.answer, /\[E1/);
  assert.equal(run.citations.length, 1);
  assert.equal(run.citations[0].location, 'full_text');
  assert.ok(run.citations[0].passages.length >= 1);
  assert.equal(run.citationsCheck.invalid.length, 0);
  assert.equal(run.citationsCheck.grounded, true);

  const trace = runtime.getTrace(started.runId);
  const names = trace.spans.map((span) => `${span.kind}:${span.name}`);
  assert.ok(names.includes('subgraph:doc_analysis_subgraph'));
  assert.ok(names.includes('subgraph:doc_evidence_subgraph'));
  assert.ok(names.includes('node:extract_claims'));
  assert.ok(names.includes('node:review_quality'));
  assert.ok(names.includes('node:doc_synthesize'));
  assert.ok(trace.verification.valid);
});

test('取消运行中的任务、取消待确认任务，以及删除对话清理 checkpoint 与追踪', async (t) => {
  const { runtime, storage } = seedRuntime(t, { slow: true, memories: [] });
  // 运行中取消：模型请求被 AbortSignal 中断 → cancelled
  const slow = runtime.start({ question: '慢请求：RAG 是什么？', mode: 'qa' });
  await sleep(60);
  runtime.cancel(slow.runId);
  const cancelled = await waitFor(() => {
    const current = runOf(runtime, slow.threadId, slow.runId);
    return current && current.status === 'cancelled' ? current : null;
  }, { label: '运行中任务取消' });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error, '已取消');

  // 待确认取消
  const research = runtime.start({ question: '调研 RAG 最新进展', mode: 'research' });
  await waitFor(() => {
    const current = runOf(runtime, research.threadId, research.runId);
    return current && current.status === 'awaiting_approval' ? current : null;
  }, { label: '待确认状态' });
  runtime.cancel(research.runId);
  const cancelled2 = runOf(runtime, research.threadId, research.runId);
  assert.equal(cancelled2.status, 'cancelled');
  assert.equal(cancelled2.interrupt, null);

  // 删除对话：清理 runs / spans / checkpoints，记忆不受影响
  const doneQa = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  const qaRun = await waitFor(() => {
    const current = runOf(runtime, doneQa.threadId, doneQa.runId);
    return current && current.status === 'completed' ? current : null;
  }, { label: 'QA 完成' });
  assert.equal(qaRun.status, 'completed');
  const threadId = doneQa.threadId;
  const runId = doneQa.runId;
  const checkpointsBefore = Number(storage.db.prepare('SELECT COUNT(*) AS c FROM lg_checkpoints WHERE thread_id=?').get(runId).c);
  assert.ok(checkpointsBefore > 0);
  assert.ok(runtime.getTrace(runId).spans.length > 0);

  runtime.deleteThread(threadId);
  assert.equal(runtime.listThreads().some((item) => item.id === threadId), false);
  assert.equal(Number(storage.db.prepare('SELECT COUNT(*) AS c FROM lg_checkpoints WHERE thread_id=?').get(runId).c), 0);
  assert.equal(Number(storage.db.prepare('SELECT COUNT(*) AS c FROM agent_spans WHERE run_id=?').get(runId).c), 0);
  assert.equal(runtime.listMemories().stats.total, 0);
});

test('追踪审计：哈希链校验、篡改检测、审计导出、错误与 span 中密钥脱敏', async (t) => {
  const { runtime, storage, model } = seedRuntime(t, { memories: [], qaAnswer: '结论：RAG 是检索增强生成 [E1]。' });
  const started = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  const run = await waitFor(() => {
    const current = runOf(runtime, started.threadId, started.runId);
    return current && current.status === 'completed' ? current : null;
  }, { label: 'QA 完成' });
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.citationsCheck.grounded, true);

  const trace = runtime.getTrace(started.runId);
  assert.equal(trace.verification.valid, true);
  assert.equal(trace.verification.algorithm, 'sha256-chain');
  assert.ok(trace.spans.every((span) => span.prevHash && span.hash));

  // 导出的审计报告可解析、包含哈希链验证结论，且不含明文密钥
  const audit = runtime.auditExport(started.runId);
  assert.match(audit.filename, /^ariadne-agent-audit-.*\.json$/);
  assert.equal(audit.verification.valid, true);
  assert.equal(audit.content.includes(model.apiKey), false, '审计导出不得包含 API Key');
  const bundle = JSON.parse(audit.content);
  assert.equal(bundle.schema, 'ariadne.agent.audit/v1');
  assert.equal(bundle.run.id, started.runId);
  assert.ok(bundle.spans.length >= 5);
  assert.equal(bundle.verification.valid, true);

  // 篡改任一条 span 的 detail → 链校验失败并定位到首个被改动的 span
  const firstSpan = trace.spans[2];
  storage.db.prepare('UPDATE agent_spans SET detail=? WHERE seq=?').run(JSON.stringify({ tampered: true }), firstSpan.seq);
  const tampered = runtime.getTrace(started.runId);
  assert.equal(tampered.verification.valid, false);
  assert.equal(tampered.verification.brokenAt, firstSpan.seq);

  // 错误信息里的密钥应被脱敏（运行错误与 span 明细均不得出现明文 Key）
  const failing = seedRuntime(t, { failWithKey: true });
  const bad = failing.runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  const failed = await waitFor(() => {
    const current = runOf(failing.runtime, bad.threadId, bad.runId);
    return current && current.status === 'failed' ? current : null;
  }, { label: '模型错误' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.includes(failing.model.apiKey), false, '失败原因不得包含 API Key');
  assert.ok(failed.error.length > 0);
  const badTrace = failing.runtime.getTrace(bad.runId);
  for (const span of badTrace.spans) {
    assert.equal(JSON.stringify(span.detail).includes(failing.model.apiKey), false, 'span 明细不得包含 API Key');
  }
});

test('长期记忆服务：按 key upsert、偏好优先召回、访问计数与删除', async (t) => {
  const dir = temporary();
  const storage = new SqliteStorage(dir);
  t.after(async () => { await sleep(30); storage.close(); await cleanupDir(dir); });
  const memory = createMemoryService({ storage });
  const pref = memory.remember({ namespace: 'preference', key: 'style', content: '回答请先给结论，再用要点展开', tags: ['风格'], importance: 0.9, source: 'manual' });
  assert.equal(pref.action, 'created');
  const updated = memory.remember({ namespace: 'preference', key: 'style', content: '回答请先给结论，再分点展开，尽量引用证据', importance: 0.95, source: 'manual' });
  assert.equal(updated.action, 'updated');
  assert.equal(updated.memory.id, pref.memory.id);
  memory.remember({ namespace: 'semantic', key: 'rag-note', content: 'RAG 将检索与生成结合以缓解幻觉', tags: ['RAG'], importance: 0.7, source: 'agent', sourceRunId: 'run-x' });
  memory.remember({ namespace: 'episodic', content: '上次讨论了 RAG 评测指标', importance: 0.4 });

  const recalled = memory.recall('RAG 评测有哪些指标', { limit: 5 });
  assert.ok(recalled.length >= 2);
  assert.ok(recalled.some((item) => item.namespace === 'preference'), '偏好记忆始终参与召回');
  assert.ok(recalled.some((item) => item.namespace === 'semantic'), '关键词命中的语义记忆应召回');
  assert.ok(recalled[0].score >= recalled[recalled.length - 1].score);
  assert.ok(recalled.every((item) => typeof item.content === 'string' && item.content.length <= 400));

  const stats = memory.stats();
  assert.equal(stats.total, 3);
  assert.equal(stats.preference, 1);
  assert.equal(stats.semantic, 1);
  assert.equal(stats.episodic, 1);

  const filtered = memory.list({ namespace: 'preference', query: '结论' });
  assert.equal(filtered.length, 1);
  assert.equal(memory.remove(pref.memory.id).deleted, 1);
  assert.equal(memory.stats().total, 2);
});

test('纯函数：引用校验与记忆提案归一化', () => {
  const evidence = [
    { id: 'E1', passages: [{ id: 2, page: 3, text: 'p' }] },
    { id: 'E2' },
  ];
  const ok = checkAnswerCitations('A [E1] B [E1.2] C [E2]', evidence);
  assert.deepEqual(ok, { total: 3, valid: 3, invalid: [], grounded: true, hasEvidence: true });
  const bad = checkAnswerCitations('A [E1] 无依据 [E9] 虚构 [E2.5]', evidence);
  assert.deepEqual(bad.invalid, ['E9', 'E2.5']);
  assert.equal(bad.grounded, false);
  const empty = checkAnswerCitations('没有引用', evidence);
  assert.equal(empty.total, 0);
  assert.equal(empty.grounded, false);

  const proposals = normalizeMemoryProposals([
    { namespace: 'preference', key: 'a b', content: '  喜欢简短回答  ', importance: 2, tags: ['x', 'x'] },
    { namespace: 'bad', content: '' },
    { namespace: 'semantic', content: 'RAG 相关', importance: -1 },
  ], { question: '记住：以后回答简短', explicit: true });
  const explicit = proposals[0];
  assert.equal(explicit.namespace, 'preference');
  assert.equal(explicit.importance, 0.85);
  assert.match(explicit.key, /^pref_/);
  assert.equal(explicit.content, '以后回答简短');
  const provided = proposals.find((item) => item.content === '喜欢简短回答');
  assert.equal(provided.namespace, 'preference');
  assert.equal(provided.key, 'a_b');
  assert.equal(provided.importance, 1);
  assert.deepEqual(provided.tags, ['x']);
  assert.equal(proposals.find((item) => item.content === 'RAG 相关').importance, 0);
  assert.ok(proposals.length <= 3);
});

test('对话回退：删除该轮及其后轮次，并清理 span 与 checkpoint', async (t) => {
  const { runtime, storage } = seedRuntime(t, { memories: [] });
  const statusDone = (threadId, runId) => ['completed', 'failed'].includes(runOf(runtime, threadId, runId)?.status || '');
  const first = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  await waitFor(() => statusDone(first.threadId, first.runId), { label: '第一轮完成' });
  const second = runtime.start({ question: 'Transformer 是什么？', mode: 'qa', threadId: first.threadId });
  await waitFor(() => statusDone(first.threadId, second.runId), { label: '第二轮完成' });
  const threadId = first.threadId;
  assert.equal(runtime.getThread(threadId).runs.length, 2);
  const spanCount = (runId) => Number(storage.db.prepare('SELECT COUNT(*) AS c FROM agent_spans WHERE run_id=?').get(runId)?.c || 0);
  const cpCount = (runId) => Number(storage.db.prepare('SELECT COUNT(*) AS c FROM lg_checkpoints WHERE thread_id=?').get(runId)?.c || 0);
  assert.ok(spanCount(second.runId) > 0);
  assert.ok(cpCount(second.runId) > 0);

  const result = await runtime.rewind({ runId: second.runId });
  assert.equal(result.ok, true);
  assert.equal(result.removedRuns, 1);
  assert.equal(runtime.getThread(threadId).runs.length, 1);
  assert.equal(runOf(runtime, threadId, second.runId), undefined);
  assert.equal(spanCount(second.runId), 0);
  assert.equal(cpCount(second.runId), 0);

  // 回退到第一轮之前：对话保留但轮次清空
  await runtime.rewind({ runId: first.runId });
  assert.equal(runtime.getThread(threadId).runs.length, 0);
});

test('编辑消息并重新发送：替换原轮次及其后轮次并以新问题重跑', async (t) => {
  const { runtime, storage } = seedRuntime(t, { memories: [] });
  const statusDone = (threadId, runId) => ['completed', 'failed'].includes(runOf(runtime, threadId, runId)?.status || '');
  const first = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  await waitFor(() => statusDone(first.threadId, first.runId), { label: '第一轮完成' });
  const second = runtime.start({ question: 'Transformer 是什么？', mode: 'qa', threadId: first.threadId });
  await waitFor(() => statusDone(first.threadId, second.runId), { label: '第二轮完成' });
  const threadId = first.threadId;

  const edited = await runtime.rerun({ runId: first.runId, question: '什么是检索增强生成？' });
  assert.equal(edited.threadId, threadId);
  await waitFor(() => statusDone(threadId, edited.runId), { label: '编辑后重跑完成' });
  const runs = runtime.getThread(threadId).runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].question, '什么是检索增强生成？');
  assert.equal(runs[0].seq, 1);
  assert.equal(runOf(runtime, threadId, first.runId), undefined);
  assert.equal(runOf(runtime, threadId, second.runId), undefined);
  assert.equal(runtime.listThreads().find((thread) => thread.id === threadId)?.title, '什么是检索增强生成？', '自动标题应随编辑更新');
  assert.equal(Number(storage.db.prepare('SELECT COUNT(*) AS c FROM agent_spans WHERE run_id=?').get(second.runId)?.c || 0), 0);
  assert.equal(Number(storage.db.prepare('SELECT COUNT(*) AS c FROM lg_checkpoints WHERE thread_id=?').get(second.runId)?.c || 0), 0);

  // 无效问题在删除历史前就被拒绝，原对话保持不变
  await assert.rejects(() => runtime.rerun({ runId: edited.runId, question: ' ' }), /至少 3 个字符/);
  assert.equal(runtime.getThread(threadId).runs.length, 1);
});

test('对话回退：待审批轮次可直接回退并重新开始', async (t) => {
  const { runtime } = seedRuntime(t);
  const started = runtime.start({ question: 'RAG 是什么？', mode: 'qa' });
  await waitFor(() => runOf(runtime, started.threadId, started.runId)?.status === 'awaiting_approval', { label: '进入记忆审批' });
  const result = await runtime.rewind({ runId: started.runId });
  assert.equal(result.removedRuns, 1);
  assert.equal(runtime.getThread(started.threadId).runs.length, 0);
  const again = runtime.start({ question: 'RAG 是什么？', threadId: started.threadId, mode: 'qa' });
  await waitFor(() => ['awaiting_approval', 'completed', 'failed'].includes(runOf(runtime, again.threadId, again.runId)?.status || ''), { label: '重新开始' });
  assert.equal(runtime.getThread(started.threadId).runs.length, 1);
});
