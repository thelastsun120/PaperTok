// 长期记忆服务：偏好（preference）/ 语义事实（semantic）/ 情景摘要（episodic）
// 持久化在 ariadne.sqlite 的 agent_memories 表；写入带来源与来源 run，可审计、可手工删改。
import { randomUUID } from 'node:crypto';
import { tokenize } from '../lexical.js';

export const MEMORY_NAMESPACES = ['preference', 'semantic', 'episodic'];
const MAX_CONTENT_CHARS = 400;
const MAX_PER_NAMESPACE = 200;

function cleanTags(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map((tag) => String(tag ?? '').trim().slice(0, 24)).filter(Boolean))].slice(0, 8);
}

function clampImportance(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

function rowToMemory(row) {
  let tags = [];
  try { tags = JSON.parse(row.tags || '[]'); } catch { tags = []; }
  return {
    id: row.id,
    namespace: row.namespace,
    key: row.key || '',
    content: row.content,
    tags: Array.isArray(tags) ? tags : [],
    source: row.source || 'manual',
    sourceRunId: row.source_run_id || '',
    importance: Number(row.importance) || 0.5,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastNameAccessedAt: row.last_accessed_at || 0,
    accessCount: row.access_count || 0,
  };
}

export function createMemoryService({ storage }) {
  if (!storage?.db) throw new Error('记忆服务缺少存储');
  const db = storage.db;

  function trimNamespace(namespace) {
    const ns = String(namespace || 'semantic');
    if (!MEMORY_NAMESPACES.includes(ns)) throw new Error(`未知的记忆命名空间：${ns}`);
    return ns;
  }

  function cleanupNamespace(namespace) {
    const count = Number(db.prepare('SELECT COUNT(*) AS c FROM agent_memories WHERE namespace=?').get(namespace)?.c || 0);
    if (count <= MAX_PER_NAMESPACE) return;
    const extra = count - MAX_PER_NAMESPACE;
    db.prepare(`DELETE FROM agent_memories WHERE id IN (
      SELECT id FROM agent_memories WHERE namespace=? ORDER BY importance ASC, updated_at ASC LIMIT ?
    )`).run(namespace, extra);
  }

  function remember(input = {}) {
    const namespace = trimNamespace(input.namespace);
    const content = String(input.content || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS);
    if (!content) throw new Error('记忆内容不能为空');
    const key = String(input.key || '').trim().replace(/[^a-zA-Z0-9_.:-]+/g, '_').slice(0, 64);
    const tags = cleanTags(input.tags);
    const importance = clampImportance(input.importance);
    const source = ['manual', 'agent', 'system'].includes(input.source) ? input.source : 'manual';
    const sourceRunId = String(input.sourceRunId || '').slice(0, 80);
    const now = Date.now();

    if (key) {
      const existing = db.prepare('SELECT * FROM agent_memories WHERE namespace=? AND key=? LIMIT 1').get(namespace, key);
      if (existing) {
        db.prepare(`UPDATE agent_memories SET content=?, tags=?, importance=?, source=?, source_run_id=?, updated_at=? WHERE id=?`)
          .run(content, JSON.stringify(tags), importance, source, sourceRunId, now, existing.id);
        return { action: 'updated', memory: rowToMemory(db.prepare('SELECT * FROM agent_memories WHERE id=?').get(existing.id)) };
      }
    }
    const id = `mem_${randomUUID()}`;
    db.prepare(`INSERT INTO agent_memories
      (id, namespace, key, content, tags, source, source_run_id, importance, created_at, updated_at, last_accessed_at, access_count)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, namespace, key, content, JSON.stringify(tags), source, sourceRunId, importance, now, now, 0, 0,
    );
    cleanupNamespace(namespace);
    return { action: 'created', memory: rowToMemory(db.prepare('SELECT * FROM agent_memories WHERE id=?').get(id)) };
  }

  // 关键词召回：词项重叠 + 重要度权重；偏好类记忆始终保留少量名额（对用户长期有效）
  function recall(query, { limit = 5, namespaces = MEMORY_NAMESPACES } = {}) {
    const rows = db.prepare('SELECT * FROM agent_memories').all().filter((row) => namespaces.includes(row.namespace));
    if (!rows.length) return [];
    const tokens = [...new Set(tokenize(String(query || '')))].filter((token) => token.length >= 2).slice(0, 48);
    const now = Date.now();
    const scored = rows.map((row) => {
      const haystack = `${row.content} ${row.tags}`.toLowerCase();
      let overlap = 0;
      for (const token of tokens) if (haystack.includes(token)) overlap += 1;
      let score = overlap * 1;
      if (row.namespace === 'preference') score += 0.35;
      score += clampImportance(row.importance) * 0.5;
      const ageDays = Math.max(0, now - (row.updated_at || now)) / 86400000;
      score += Math.max(0, 0.15 - ageDays * 0.002);
      return { row, score, overlap };
    }).filter((item) => item.overlap > 0 || item.row.namespace === 'preference')
      .sort((a, b) => b.score - a.score || (b.row.updated_at || 0) - (a.row.updated_at || 0));
    const picked = scored.slice(0, Math.max(1, Math.min(Number(limit) || 5, 12)));
    if (picked.length) {
      const touch = db.prepare('UPDATE agent_memories SET last_accessed_at=?, access_count=access_count+1 WHERE id=?');
      for (const item of picked) touch.run(now, item.row.id);
    }
    return picked.map(({ row, score }) => ({ ...rowToMemory(row), score: Math.round(score * 1000) / 1000 }));
  }

  function list({ namespace = '', query = '' } = {}) {
    const rows = db.prepare('SELECT * FROM agent_memories ORDER BY updated_at DESC').all();
    const q = String(query || '').trim().toLowerCase();
    return rows
      .filter((row) => (!namespace || row.namespace === namespace))
      .map(rowToMemory)
      .filter((item) => !q || `${item.content} ${item.tags.join(' ')} ${item.namespace} ${item.key}`.toLowerCase().includes(q));
  }

  function get(id) {
    const row = db.prepare('SELECT * FROM agent_memories WHERE id=?').get(String(id || ''));
    return row ? rowToMemory(row) : null;
  }

  function remove(id) {
    const result = db.prepare('DELETE FROM agent_memories WHERE id=?').run(String(id || ''));
    return { ok: true, deleted: Number(result.changes) || 0 };
  }

  function stats() {
    const counts = { preference: 0, semantic: 0, episodic: 0, total: 0 };
    for (const row of db.prepare('SELECT namespace, COUNT(*) AS c FROM agent_memories GROUP BY namespace').all()) {
      counts[row.namespace] = Number(row.c) || 0;
      counts.total += Number(row.c) || 0;
    }
    return counts;
  }

  return { remember, recall, list, get, remove, stats, namespaces: MEMORY_NAMESPACES };
}
