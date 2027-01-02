// 文献知识 Agent 运行时：线程/轮次持久化、LangGraph 调用与恢复、HITL、追踪审计与记忆管理
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Command } from '@langchain/langgraph';
import { NodeSqliteSaver } from './sqlite-saver.js';
import { createTraceService, maskSecrets } from './trace.js';
import { createMemoryService } from './memory.js';
import { createAgentGraph, parseJsonObject } from './graph.js';
import { FULLTEXT_CACHE_VERSION } from '../fulltext.js';

const ALLOWED_MODES = ['auto', 'qa', 'doc', 'research'];
const MAX_QUESTION_CHARS = 2000;
const MAX_REFERENCED = 6;
const MAX_CONCURRENT = 2;

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function cleanText(value, max = 4000) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function snapshotPaper(paper = {}) {
  return {
    arxiv_id: String(paper.arxiv_id || '').trim(),
    title: String(paper.title || '').trim(),
    authors: (Array.isArray(paper.authors) ? paper.authors : []).slice(0, 6).map((a) => String(a)),
    published: String(paper.published || '').slice(0, 10),
    primary_category: String(paper.primary_category || '').slice(0, 24),
    abstract: String(paper.abstract || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
  };
}

function emptyState(question, mode, referencedPaperIds, referencedPapers) {
  return {
    question, mode,
    referencedPaperIds, referencedPapers,
    route: 'none', routeReason: '', planQueries: [],
    historyContext: '', memoryContext: [], candidates: [], evidence: [],
    answer: '', declined: false, citationsCheck: null,
    memoryProposals: [], memoryApproved: false, memoryNote: '', memoryWritten: [],
    approvalNote: '', approvedResearch: false,
  };
}

export function createAgentRuntime(deps = {}) {
  const { storage } = deps;
  if (!storage?.db) throw new Error('Agent 运行时缺少存储');
  if (typeof deps.postJson !== 'function') throw new Error('Agent 运行时缺少网络请求实现');
  const db = storage.db;

  const checkpointer = new NodeSqliteSaver(storage);
  const trace = createTraceService({ storage });
  const memory = deps.memory || createMemoryService({ storage });
  const contexts = new Map(); // runId -> ctx（仅运行中的任务）

  const cachedTextLoader = typeof deps.loadCachedText === 'function'
    ? deps.loadCachedText
    : (deps.fulltextCacheDir ? createCachedTextLoader(deps.fulltextCacheDir) : null);

  function searchLocalFallback(query, limit = 8) {
    try {
      return storage.searchResearchPapers(String(query || ''), Math.max(1, Math.min(Number(limit) || 8, 20)));
    } catch {
      return [];
    }
  }

  const services = {
    checkpointer,
    postJson: deps.postJson,
    memory,
    trace,
    search: deps.search || (async () => []),
    getPapers: deps.getPapers || (() => []),
    loadFullText: deps.loadFullText || (async () => { throw new Error('全文加载不可用'); }),
    pickPassages: deps.pickPassages || null,
    searchLocal: deps.searchLocal || searchLocalFallback,
    loadCachedText: cachedTextLoader,
    getRunContext: (runId) => contexts.get(runId) || null,
    getThreadHistory: (threadId, excludeRunId) => getThreadHistory(threadId, excludeRunId),
  };

  const graph = createAgentGraph(services);

  // ------------------------------------------------------------ 数据库映射
  function mapRun(row) {
    if (!row) return null;
    return {
      id: row.id,
      threadId: row.thread_id,
      seq: row.seq,
      question: row.question,
      mode: row.mode,
      route: row.route || '',
      routeReason: row.route_reason || '',
      status: row.status,
      currentNode: row.current_node || '',
      answer: row.answer || '',
      error: row.error || '',
      declined: !!row.declined,
      model: row.model || '',
      referencedPaperIds: parseJson(row.referenced_ids, []),
      interrupt: parseJson(row.interrupt, null),
      decision: parseJson(row.decision, null),
      citations: parseJson(row.citations, []),
      citationsCheck: parseJson(row.citations_check, null),
      memory: parseJson(row.memory, null),
      traceId: row.trace_id || '',
      tokensIn: Number(row.tokens_in) || 0,
      tokensOut: Number(row.tokens_out) || 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function getRunRow(id) {
    return db.prepare('SELECT * FROM agent_runs WHERE id=?').get(String(id || ''));
  }

  function getThreadRow(id) {
    return db.prepare('SELECT * FROM agent_threads WHERE id=?').get(String(id || ''));
  }

  function updateRun(id, patch) {
    const row = getRunRow(id);
    if (!row) return null;
    const next = { ...row, ...patch };
    db.prepare(`UPDATE agent_runs SET status=?, current_node=?, answer=?, error=?, declined=?, route=?, route_reason=?, model=?,
      interrupt=?, decision=?, citations=?, citations_check=?, memory=?, tokens_in=?, tokens_out=?, updated_at=? WHERE id=?`).run(
      next.status, next.current_node ?? '', next.answer ?? '', next.error ?? '', next.declined ? 1 : 0,
      next.route ?? '', next.route_reason ?? '', next.model ?? '', next.interrupt ?? '', next.decision ?? '',
      next.citations ?? '[]', next.citations_check ?? 'null', next.memory ?? 'null',
      Number(next.tokens_in) || 0, Number(next.tokens_out) || 0, Date.now(), id,
    );
    return getRunRow(id);
  }

  function getThreadHistory(threadId, excludeRunId) {
    return db.prepare(`SELECT id, question, answer, created_at FROM agent_runs
      WHERE thread_id=? AND id<>? AND status='completed' AND answer<>'' ORDER BY seq DESC LIMIT 4`)
      .all(String(threadId || ''), String(excludeRunId || ''))
      .reverse()
      .map((row) => ({ id: row.id, question: row.question, answer: row.answer, createdAt: row.created_at }));
  }

  function resolveModel() {
    const model = typeof deps.resolveModel === 'function' ? deps.resolveModel() : null;
    if (!model?.baseUrl || !model?.model) throw new Error('尚未配置模型服务，请先在「设置 → 模型服务」添加并启用一个模型');
    return { baseUrl: model.baseUrl, model: model.model, apiKey: model.apiKey || '' };
  }

  // ------------------------------------------------------------ 线程与轮次
  function createThreadRow(title) {
    const now = Date.now();
    const id = randomUUID();
    db.prepare('INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?,?,?,?)')
      .run(id, cleanText(title, 60) || '新对话', now, now);
    return getThreadRow(id);
  }

  function listThreads() {
    return db.prepare(`SELECT t.id, t.title, t.created_at, t.updated_at,
        (SELECT COUNT(*) FROM agent_runs r WHERE r.thread_id=t.id) AS run_count,
        (SELECT question FROM agent_runs r WHERE r.thread_id=t.id ORDER BY r.seq DESC LIMIT 1) AS last_question,
        (SELECT status FROM agent_runs r WHERE r.thread_id=t.id ORDER BY r.seq DESC LIMIT 1) AS last_status
      FROM agent_threads t ORDER BY t.updated_at DESC`).all().map((row) => ({
      id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at,
      runCount: Number(row.run_count) || 0,
      lastQuestion: row.last_question || '', lastStatus: row.last_status || '',
    }));
  }

  function getThread(threadId) {
    const thread = getThreadRow(threadId);
    if (!thread) throw new Error('对话不存在');
    const runs = db.prepare('SELECT * FROM agent_runs WHERE thread_id=? ORDER BY seq ASC').all(thread.id).map(mapRun);
    const pending = runs.find((run) => run.status === 'running' || run.status === 'awaiting_approval') || null;
    return {
      thread: { id: thread.id, title: thread.title, createdAt: thread.created_at, updatedAt: thread.updated_at },
      runs,
      pendingRunId: pending?.id || null,
    };
  }

  function renameThread({ id, title } = {}) {
    const thread = getThreadRow(id);
    if (!thread) throw new Error('对话不存在');
    const label = cleanText(title, 80);
    if (!label) throw new Error('对话名称不能为空');
    db.prepare('UPDATE agent_threads SET title=?, updated_at=? WHERE id=?').run(label, Date.now(), id);
    return { id, title: label, updatedAt: Date.now() };
  }

  function deleteThread(id) {
    const thread = getThreadRow(id);
    if (!thread) throw new Error('对话不存在');
    const rows = db.prepare('SELECT id, status FROM agent_runs WHERE thread_id=?').all(id);
    if (rows.some((row) => row.status === 'running' || row.status === 'awaiting_approval')) {
      throw new Error('对话中仍有运行中或待确认的任务，请先取消后再删除');
    }
    for (const row of rows) {
      try { checkpointer.deleteThread(row.id); } catch { /* ignore */ }
      db.prepare('DELETE FROM agent_spans WHERE run_id=?').run(row.id);
    }
    db.prepare('DELETE FROM agent_runs WHERE thread_id=?').run(id);
    db.prepare('DELETE FROM agent_threads WHERE id=?').run(id);
    return { ok: true, deletedRuns: rows.length };
  }

  // ------------------------------------------------------------ 运行与恢复
  function launch(runId, threadId, traceId, model, { input = null, resume = null } = {}) {
    const controller = new AbortController();
    const secrets = [model.apiKey].filter(Boolean);
    const tracer = trace.createTracer({
      runId, threadId, traceId, secrets,
      onTokens: (tokensIn, tokensOut) => {
        try {
          db.prepare('UPDATE agent_runs SET tokens_in=tokens_in+?, tokens_out=tokens_out+?, updated_at=? WHERE id=?')
            .run(tokensIn, tokensOut, Date.now(), runId);
        } catch { /* ignore */ }
      },
    });
    const ctx = { runId, threadId, traceId, model, signal: controller.signal, tracer, secrets, modelCalls: 0 };
    contexts.set(runId, ctx);
    // LangGraph 的 checkpoint thread 使用 runId（每个轮次独立），对话线程由 agent_threads / agent_runs 维护
    const config = { configurable: { thread_id: runId, run_id: runId }, recursionLimit: 60 };
    setImmediate(async () => {
      try {
        const result = resume
          ? await graph.invoke(new Command({ resume }), config)
          : await graph.invoke(input, config);
        if (result?.__interrupt__?.length) {
          const payload = result.__interrupt__[0]?.value ?? result.__interrupt__[0] ?? null;
          // 中断时把已完成的中间结果（答案、引用等）一并落库，便于界面在审批卡片上方展示
          const patch = {
            status: 'awaiting_approval',
            interrupt: JSON.stringify(payload),
            current_node: payload?.type === 'approve_memory' ? 'awaiting_memory_approval' : 'awaiting_research_approval',
          };
          if (result.route && result.route !== 'none') {
            patch.route = result.route;
            patch.route_reason = result.routeReason || '';
          }
          if (typeof result.answer === 'string') patch.answer = result.answer;
          if (Array.isArray(result.evidence)) patch.citations = JSON.stringify(result.evidence);
          if (result.citationsCheck !== undefined) patch.citations_check = JSON.stringify(result.citationsCheck ?? null);
          patch.memory = JSON.stringify({
            proposals: Array.isArray(result.memoryProposals) ? result.memoryProposals : [],
            approved: false, note: '', written: [],
          });
          updateRun(runId, patch);
        } else {
          try { finalizeRun(runId, result || {}); } catch { /* 存储已关闭时忽略 */ }
        }
      } catch (error) {
        try {
          if (ctx.signal.aborted) {
            updateRun(runId, { status: 'cancelled', error: '已取消', current_node: '', interrupt: '' });
          } else {
            const message = maskSecrets(String(error?.message || error || '运行失败'), secrets).slice(0, 500);
            updateRun(runId, { status: 'failed', error: message, current_node: '', interrupt: '' });
          }
        } catch { /* 存储已关闭（应用退出/测试清理）时忽略 */ }
      } finally {
        contexts.delete(runId);
      }
    });
  }

  function finalizeRun(runId, state) {
    const row = getRunRow(runId);
    if (!row) return;
    const memoryInfo = {
      proposals: Array.isArray(state.memoryProposals) ? state.memoryProposals : [],
      approved: !!state.memoryApproved,
      note: state.memoryNote || '',
      written: Array.isArray(state.memoryWritten) ? state.memoryWritten : [],
    };
    updateRun(runId, {
      status: 'completed',
      current_node: 'done',
      route: state.route && state.route !== 'none' ? state.route : (row.route || ''),
      route_reason: state.routeReason || row.route_reason || '',
      answer: String(state.answer || ''),
      error: '',
      declined: state.declined ? 1 : 0,
      interrupt: '',
      citations: JSON.stringify(Array.isArray(state.evidence) ? state.evidence : []),
      citations_check: JSON.stringify(state.citationsCheck ?? null),
      memory: JSON.stringify(memoryInfo),
    });
    const now = Date.now();
    db.prepare('UPDATE agent_threads SET updated_at=? WHERE id=?').run(now, row.thread_id);
    const thread = getThreadRow(row.thread_id);
    if (thread && (!thread.title || thread.title === '新对话')) {
      db.prepare('UPDATE agent_threads SET title=? WHERE id=?').run(cleanText(row.question, 40) || '新对话', thread.id);
    }
  }

  function start({ question, threadId = '', mode = 'auto', referencedPaperIds = [] } = {}) {
    const text = cleanText(question, MAX_QUESTION_CHARS);
    if (text.length < 3) throw new Error('请输入至少 3 个字符的问题');
    if (!ALLOWED_MODES.includes(mode)) throw new Error('未知的任务类型');
    if (contexts.size >= MAX_CONCURRENT) throw new Error('最多同时运行两个 Agent 任务，请稍候');
    let thread = null;
    if (threadId) {
      thread = getThreadRow(threadId);
      if (!thread) throw new Error('对话不存在');
      const pending = db.prepare(`SELECT id, status FROM agent_runs WHERE thread_id=? AND status IN ('running','awaiting_approval') LIMIT 1`).get(thread.id);
      if (pending) throw new Error(pending.status === 'awaiting_approval' ? '当前对话有待确认的操作，请先批准或拒绝' : '当前对话仍有任务在运行，请等待完成或取消');
    }
    const model = resolveModel();
    const refIds = [...new Set((Array.isArray(referencedPaperIds) ? referencedPaperIds : [])
      .map((id) => String(id ?? '').trim()).filter(Boolean))].slice(0, MAX_REFERENCED);
    let referencedPapers = [];
    if (refIds.length) {
      const found = deps.getPapers ? deps.getPapers(refIds) : [];
      const byId = new Map((found || []).filter((p) => p?.arxiv_id).map((p) => [String(p.arxiv_id), p]));
      const missing = refIds.filter((id) => !byId.has(id));
      if (missing.length) throw new Error(`引用的论文不在本地论文库：${missing.slice(0, 3).join('、')}`);
      referencedPapers = refIds.map((id) => snapshotPaper(byId.get(id)));
    }
    if (!thread) thread = createThreadRow(text.slice(0, 40));
    const seq = Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM agent_runs WHERE thread_id=?').get(thread.id)?.m || 0) + 1;
    const runId = randomUUID();
    const traceId = randomUUID();
    const now = Date.now();
    db.prepare(`INSERT INTO agent_runs
      (id, thread_id, seq, question, mode, route, route_reason, status, current_node, answer, error, declined, model, referenced_ids, interrupt, decision, citations, citations_check, memory, trace_id, tokens_in, tokens_out, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      runId, thread.id, seq, text, mode, '', '', 'running', 'prepare', '', '', 0, model.model,
      JSON.stringify(refIds), '', '', '[]', 'null', 'null', traceId, 0, 0, now, now,
    );
    db.prepare('UPDATE agent_threads SET updated_at=? WHERE id=?').run(now, thread.id);
    launch(runId, thread.id, traceId, model, { input: emptyState(text, mode, refIds, referencedPapers) });
    return { threadId: thread.id, runId };
  }

  // 对话回退：删除指定轮次及其后的所有轮次（含 span 与 LangGraph checkpoint），回到该消息之前
  async function rewind({ runId } = {}) {
    const row = getRunRow(runId);
    if (!row) throw new Error('消息不存在');
    const thread = getThreadRow(row.thread_id);
    if (!thread) throw new Error('对话不存在');
    const victims = db.prepare('SELECT id, status FROM agent_runs WHERE thread_id=? AND seq>=? ORDER BY seq ASC')
      .all(row.thread_id, row.seq);
    // 先中止被回退范围内的运行中 / 待审批轮次，等图任务收尾后再删除，避免收尾写入已删除记录
    const activeIds = [];
    for (const victim of victims) {
      if (victim.status !== 'running' && victim.status !== 'awaiting_approval') continue;
      const ctx = contexts.get(victim.id);
      if (ctx) {
        try { ctx.signal.abort?.(); } catch { /* ignore */ }
        activeIds.push(victim.id);
      }
      try { updateRun(victim.id, { status: 'cancelled', error: '已取消（对话回退）', current_node: '', interrupt: '' }); } catch { /* ignore */ }
    }
    const deadline = Date.now() + 3000;
    while (activeIds.some((id) => contexts.has(id)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    if (activeIds.some((id) => contexts.has(id))) throw new Error('有任务正在收尾，请稍后重试回退');
    for (const victim of victims) {
      try { checkpointer.deleteThread(victim.id); } catch { /* ignore */ }
      db.prepare('DELETE FROM agent_spans WHERE run_id=?').run(victim.id);
    }
    db.prepare('DELETE FROM agent_runs WHERE thread_id=? AND seq>=?').run(row.thread_id, row.seq);
    db.prepare('UPDATE agent_threads SET updated_at=? WHERE id=?').run(Date.now(), thread.id);
    return { ok: true, threadId: thread.id, removedRuns: victims.length, firstSeq: row.seq };
  }

  // 编辑消息并重新开始：先校验新问题、模型与引用，再回退到该轮并以新问题重跑（沿用原模式与引用论文）
  async function rerun({ runId, question } = {}) {
    const row = getRunRow(runId);
    if (!row) throw new Error('消息不存在');
    const text = cleanText(question === undefined ? row.question : question, MAX_QUESTION_CHARS);
    if (text.length < 3) throw new Error('请输入至少 3 个字符的问题');
    const mode = ALLOWED_MODES.includes(row.mode) ? row.mode : 'auto';
    const victimIds = db.prepare('SELECT id FROM agent_runs WHERE thread_id=? AND seq>=?')
      .all(row.thread_id, row.seq).map((item) => item.id);
    const victims = new Set(victimIds);
    const externalActive = [...contexts.keys()].filter((id) => !victims.has(id)).length;
    if (externalActive >= MAX_CONCURRENT) throw new Error('最多同时运行两个 Agent 任务，请稍候');
    resolveModel();
    const savedRefs = parseJson(row.referenced_ids, []);
    let refIds = Array.isArray(savedRefs) ? savedRefs : [];
    if (refIds.length) {
      const found = deps.getPapers ? deps.getPapers(refIds) : [];
      const have = new Set((found || []).filter((paper) => paper?.arxiv_id).map((paper) => String(paper.arxiv_id)));
      refIds = refIds.filter((id) => have.has(String(id)));
    }
    const threadBefore = getThreadRow(row.thread_id);
    await rewind({ runId });
    const started = start({ question: text, threadId: row.thread_id, mode, referencedPaperIds: refIds });
    // 线程标题若仍是由原问题自动生成的，编辑首条消息后一并更新标题
    if (threadBefore && threadBefore.title === cleanText(row.question, 40)) {
      db.prepare('UPDATE agent_threads SET title=? WHERE id=?').run(cleanText(text, 40) || threadBefore.title, row.thread_id);
    }
    return started;
  }

  function resume({ runId, decision } = {}) {
    const row = getRunRow(runId);
    if (!row) throw new Error('任务不存在');
    if (row.status !== 'awaiting_approval') throw new Error('当前任务没有待确认的操作');
    if (contexts.size >= MAX_CONCURRENT) throw new Error('最多同时运行两个 Agent 任务，请稍候');
    const model = resolveModel();
    const approved = !!decision?.approved;
    const cleanDecision = {
      approved,
      note: cleanText(decision?.note, 500),
    };
    if (Array.isArray(decision?.items)) {
      cleanDecision.items = decision.items.slice(0, 5).map((item) => ({
        namespace: ['preference', 'semantic', 'episodic'].includes(item?.namespace) ? item.namespace : 'semantic',
        key: cleanText(item?.key, 64),
        content: cleanText(item?.content, 200),
        tags: Array.isArray(item?.tags) ? item.tags.map((t) => cleanText(t, 24)).filter(Boolean).slice(0, 4) : [],
        importance: Number(item?.importance) || 0.6,
      })).filter((item) => item.content);
    }
    updateRun(runId, {
      status: 'running',
      current_node: 'resuming',
      interrupt: '',
      decision: JSON.stringify(cleanDecision),
      error: '',
    });
    launch(runId, row.thread_id, row.trace_id, model, { resume: cleanDecision });
    return { ok: true, runId, threadId: row.thread_id };
  }

  function cancel(runId) {
    const row = getRunRow(runId);
    if (!row) throw new Error('任务不存在');
    const ctx = contexts.get(runId);
    if (ctx) {
      ctx.signal.abort?.();
      updateRun(runId, { status: 'cancelled', error: '已取消', current_node: '', interrupt: '' });
      return { run: mapRun(getRunRow(runId)) };
    }
    if (row.status === 'awaiting_approval') {
      updateRun(runId, { status: 'cancelled', error: '已取消（未确认）', current_node: '', interrupt: '' });
      return { run: mapRun(getRunRow(runId)) };
    }
    throw new Error('该任务当前无法取消');
  }

  // ------------------------------------------------------------ 查询 / 追踪 / 审计
  function getTrace(runId) {
    const row = getRunRow(runId);
    if (!row) throw new Error('任务不存在');
    const spans = trace.list(row.trace_id);
    const verification = trace.verify(row.trace_id);
    return { run: mapRun(row), spans, verification };
  }

  function auditExport(runId) {
    const row = getRunRow(runId);
    if (!row) throw new Error('任务不存在');
    const traceData = getTrace(runId);
    const thread = getThreadRow(row.thread_id);
    const bundle = {
      schema: 'ariadne.agent.audit/v1',
      exportedAt: new Date().toISOString(),
      app: 'Ariadne Agent',
      thread: thread ? { id: thread.id, title: thread.title, createdAt: thread.created_at } : null,
      run: traceData.run,
      verification: traceData.verification,
      spans: traceData.spans,
    };
    return {
      filename: `ariadne-agent-audit-${String(runId).slice(0, 8)}.json`,
      content: JSON.stringify(bundle, null, 2),
      verification: traceData.verification,
    };
  }

  function listMemories(args = {}) {
    return {
      items: memory.list({ namespace: args.namespace || '', query: args.query || '' }),
      stats: memory.stats(),
      namespaces: memory.namespaces,
    };
  }

  function saveMemory(input = {}) {
    const result = memory.remember({
      namespace: input.namespace || 'semantic',
      key: input.key || '',
      content: input.content,
      tags: input.tags || [],
      importance: input.importance ?? 0.6,
      source: 'manual',
    });
    return { ...result, stats: memory.stats() };
  }

  function deleteMemory(id) {
    return { ...memory.remove(id), stats: memory.stats() };
  }

  function isBusy() {
    return contexts.size > 0;
  }

  function dispose() {
    for (const ctx of contexts.values()) {
      try { ctx.signal.abort?.(); } catch { /* ignore */ }
    }
    contexts.clear();
  }

  return {
    start, resume, cancel, rewind, rerun, getThread, listThreads, renameThread, deleteThread,
    getTrace, auditExport, listMemories, saveMemory, deleteMemory,
    isBusy, dispose, memory, trace, checkpointer, graph,
  };
}

function createCachedTextLoader(dir) {
  return async (paperId) => {
    const safe = String(paperId || '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || 'paper';
    const file = path.join(dir, `${safe}.${FULLTEXT_CACHE_VERSION}.json`);
    try {
      const record = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      return record && Array.isArray(record.pages) && record.pages.length ? record : null;
    } catch {
      return null;
    }
  };
}
