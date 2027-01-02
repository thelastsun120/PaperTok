// 执行追踪与审计：每个 span 完成后按序写入 agent_spans，并串成 SHA-256 哈希链。
// 任何字段（含 detail）被改动都会导致链校验失败；detail 落库前统一脱敏与截断。
import { createHash } from 'node:crypto';

const MAX_STRING = 4000;
const MAX_ARRAY = 60;
const MAX_DEPTH = 6;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function maskSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && String(secret).length >= 6) out = out.split(String(secret)).join('***');
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***');
}

function redactDeep(value, secrets, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskSecrets(value, secrets).slice(0, MAX_STRING);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  if (value instanceof Error) return { name: value.name, message: maskSecrets(value.message, secrets).slice(0, 1000) };
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((item) => redactDeep(item, secrets, depth + 1, seen));
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (['apiKey', 'authorization', 'Authorization', 'api_key', 'secret', 'token'].includes(key)) {
        out[key] = val ? '***' : '';
        continue;
      }
      const next = redactDeep(val, secrets, depth + 1, seen);
      if (next !== undefined) out[key] = next;
    }
    return out;
  }
  return String(value).slice(0, MAX_STRING);
}

function digestOf(value) {
  try {
    return sha256(JSON.stringify(value)).slice(0, 16);
  } catch {
    return '';
  }
}

// 校验/计算哈希使用同一份规范化字段，字段顺序固定
function canonical(entry) {
  return JSON.stringify({
    v: 1,
    runId: entry.runId,
    threadId: entry.threadId,
    traceId: entry.traceId,
    node: entry.node,
    kind: entry.kind,
    name: entry.name,
    status: entry.status,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    durationMs: entry.durationMs,
    tokensIn: entry.tokensIn,
    tokensOut: entry.tokensOut,
    detail: entry.detailJson,
  });
}

export function createTraceService({ storage }) {
  if (!storage?.db) throw new Error('追踪服务缺少存储');
  const db = storage.db;

  function lastHash(traceId) {
    const row = db.prepare('SELECT hash FROM agent_spans WHERE trace_id=? ORDER BY seq DESC LIMIT 1').get(traceId);
    return row?.hash || 'genesis';
  }

  function createTracer({ runId, threadId, traceId, secrets = [], onTokens = null }) {
    return {
      runId,
      threadId,
      traceId,
      // 开始一个 span（仅记录开始时间与上下文，完成时才落库，保证哈希链按完成顺序追加）
      start({ node = '', kind = 'node', name = '', detail = null } = {}) {
        return { node, kind, name, detail, startedAt: Date.now() };
      },
      finish(token, { status = 'ok', detail = null, tokensIn = 0, tokensOut = 0, error = null } = {}) {
        if (!token) return null;
        const endedAt = Date.now();
        const durationMs = Math.max(0, endedAt - token.startedAt);
        const mergedDetail = {};
        if (token.detail && typeof token.detail === 'object') Object.assign(mergedDetail, redactDeep(token.detail, secrets));
        if (detail && typeof detail === 'object') Object.assign(mergedDetail, redactDeep(detail, secrets));
        if (error) mergedDetail.error = maskSecrets(String(error?.message || error), secrets).slice(0, 1000);
        const detailJson = JSON.stringify(mergedDetail);
        const entry = {
          runId, threadId, traceId,
          node: String(token.node || '').slice(0, 80),
          kind: String(token.kind || 'node').slice(0, 24),
          name: String(token.name || token.kind || '').slice(0, 80),
          status: String(status || 'ok').slice(0, 24),
          startedAt: token.startedAt,
          endedAt,
          durationMs,
          tokensIn: Number(tokensIn) || 0,
          tokensOut: Number(tokensOut) || 0,
          detailJson,
        };
        const prevHash = lastHash(traceId);
        const hash = sha256(canonical(entry));
        const info = db.prepare(`INSERT INTO agent_spans
          (run_id, thread_id, trace_id, node, kind, name, status, started_at, ended_at, duration_ms, tokens_in, tokens_out, detail, prev_hash, hash, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          runId, threadId, traceId, entry.node, entry.kind, entry.name, entry.status,
          entry.startedAt, endedAt, durationMs, entry.tokensIn, entry.tokensOut, detailJson, prevHash, hash, endedAt,
        );
        if ((entry.tokensIn || entry.tokensOut) && typeof onTokens === 'function') {
          try { onTokens(entry.tokensIn, entry.tokensOut); } catch { /* ignore */ }
        }
        return { seq: Number(info.lastInsertRowid), ...entry, prevHash, hash };
      },
      // 一条不需要配对的即时事件（如审批决定、工具结果摘要）
      event({ node = '', kind = 'event', name = '', status = 'ok', detail = null, tokensIn = 0, tokensOut = 0 } = {}) {
        return this.finish({ node, kind, name, detail: null, startedAt: Date.now() }, { status, detail, tokensIn, tokensOut });
      },
    };
  }

  function list(traceId) {
    return db.prepare('SELECT * FROM agent_spans WHERE trace_id=? ORDER BY seq ASC').all(String(traceId || '')).map((row) => {
      let detail = {};
      try { detail = JSON.parse(row.detail || '{}'); } catch { detail = {}; }
      return {
        seq: row.seq, runId: row.run_id, threadId: row.thread_id, traceId: row.trace_id,
        node: row.node, kind: row.kind, name: row.name, status: row.status,
        startedAt: row.started_at, endedAt: row.ended_at, durationMs: row.duration_ms,
        tokensIn: row.tokens_in, tokensOut: row.tokens_out, detail,
        prevHash: row.prev_hash, hash: row.hash,
      };
    });
  }

  // 重新计算整条哈希链：tx_hash tamper-evident audit
  function verify(traceId) {
    const rows = db.prepare('SELECT * FROM agent_spans WHERE trace_id=? ORDER BY seq ASC').all(String(traceId || ''));
    let previous = 'genesis';
    for (const row of rows) {
      const expected = sha256(canonical({
        runId: row.run_id, threadId: row.thread_id, traceId: row.trace_id,
        node: row.node, kind: row.kind, name: row.name, status: row.status,
        startedAt: row.started_at, endedAt: row.ended_at, durationMs: row.duration_ms,
        tokensIn: row.tokens_in, tokensOut: row.tokens_out, detailJson: row.detail || '{}',
      }));
      if (row.prev_hash !== previous || row.hash !== expected) {
        return { valid: false, count: rows.length, brokenAt: row.seq, algorithm: 'sha256-chain' };
      }
      previous = row.hash;
    }
    return { valid: true, count: rows.length, brokenAt: null, algorithm: 'sha256-chain' };
  }

  return { createTracer, list, verify };
}

export { digestOf };
