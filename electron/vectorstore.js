// 向量存储：向量与过滤元数据都存在本地 SQLite。
// 装得上 sqlite-vec 时用 vec0 虚表做余弦 kNN；装不上或查询带过滤时自动退回精确余弦扫描，结果语义一致。
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);

function toFloat32(value) {
  if (value instanceof Float32Array) return value;
  if (Array.isArray(value)) return Float32Array.from(value);
  if (value && value.buffer) return new Float32Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  throw new Error('无效的向量数据');
}

function vectorToBlob(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

function blobToVector(blob) {
  const buffer = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return new Float32Array(copy);
}

export function cosineSimilarity(a, b) {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export function createVectorStore({ storage }) {
  if (!storage?.db) throw new Error('向量存储缺少数据库');
  const db = storage.db;
  let vecReady = false;
  let vecError = '';
  try {
    const sqliteVec = require('sqlite-vec');
    const loadable = typeof sqliteVec.getLoadablePath === 'function' ? sqliteVec.getLoadablePath() : '';
    if (!loadable) throw new Error('sqlite-vec 未提供可加载扩展路径');
    db.loadExtension(loadable);
    vecReady = true;
  } catch (error) {
    vecReady = false;
    vecError = String(error?.message || error || 'sqlite-vec 加载失败').slice(0, 200);
  }

  const knownTables = new Set();

  function sanitizeKey(modelId) {
    return createHash('sha1').update(String(modelId)).digest('hex').slice(0, 12);
  }

  function tableName(kind, modelId, dim) {
    return `vec_${kind === 'paper' ? 'paper' : 'chunk'}_${sanitizeKey(modelId)}_${Number(dim)}`;
  }

  function tableExists(name) {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
  }

  function ensureTable(kind, modelId, dim) {
    if (!vecReady) return null;
    const name = tableName(kind, modelId, dim);
    if (knownTables.has(name)) return name;
    if (!tableExists(name)) {
      db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING vec0(embedding float[${Number(dim)}] distance_metric=cosine)`);
    }
    knownTables.add(name);
    return name;
  }

  function removeVectorRow(row) {
    if (!vecReady || !row) return;
    const name = tableName(row.kind, row.model_id, row.dim);
    if (!tableExists(name)) return;
    try { db.prepare(`DELETE FROM ${name} WHERE rowid = ?`).run(row.rowid); } catch { /* 虚表行可能已不存在 */ }
  }

  function upsert(items) {
    const list = (items || []).filter(Boolean);
    if (!list.length) return 0;
    let written = 0;
    storage.transaction(() => {
      const selectExisting = db.prepare('SELECT rowid, kind, model_id, dim FROM embeddings WHERE id = ?');
      const updateStmt = db.prepare(`UPDATE embeddings SET model_id=?, dim=?, kind=?, paper_id=?, chunk_id=?, page=?, content_hash=?, vector=?, created_at=? WHERE id=?`);
      const insertStmt = db.prepare(`INSERT INTO embeddings(id, model_id, dim, kind, paper_id, chunk_id, page, content_hash, vector, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);
      for (const item of list) {
        if (!item?.id || !item.kind || !item.modelId || !item.paperId) throw new Error('向量记录缺少必要字段');
        const vector = toFloat32(item.vector);
        if (!vector.length) throw new Error('向量为空');
        const dim = vector.length;
        const blob = vectorToBlob(vector);
        const now = Date.now();
        const existing = selectExisting.get(item.id);
        if (existing) {
          if (existing.kind !== item.kind || existing.model_id !== item.modelId || Number(existing.dim) !== dim) removeVectorRow(existing);
          updateStmt.run(item.modelId, dim, item.kind, item.paperId, item.chunkId ?? null, item.page ?? null, item.hash || '', blob, now, item.id);
        } else {
          // 复用同一批语句即可；不同论文的 id 唯一
          insertStmt.run(item.id, item.modelId, dim, item.kind, item.paperId, item.chunkId ?? null, item.page ?? null, item.hash || '', blob, now);
        }
        if (vecReady) {
          try {
            const row = db.prepare('SELECT rowid FROM embeddings WHERE id = ?').get(item.id);
            const table = ensureTable(item.kind, item.modelId, dim);
            try { db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(row.rowid); } catch { /* ignore */ }
            // vec0 的主键只接受 SQLite INTEGER：node:sqlite 绑定 number 会被拒，必须显式传 BigInt
db.prepare(`INSERT INTO ${table}(rowid, embedding) VALUES (?, ?)`).run(BigInt(row.rowid), vector);
          } catch (error) {
            // 虚表写入失败不阻塞主数据，后续查询走精确扫描
            vecReady = false;
            vecError = String(error?.message || error || 'sqlite-vec 写入失败').slice(0, 200);
          }
        }
        written++;
      }
    });
    return written;
  }

  function deleteByIds(ids) {
    const list = [...new Set((ids || []).filter(Boolean))];
    if (!list.length) return 0;
    let removed = 0;
    storage.transaction(() => {
      const select = db.prepare('SELECT rowid, kind, model_id, dim FROM embeddings WHERE id = ?');
      const del = db.prepare('DELETE FROM embeddings WHERE id = ?');
      for (const id of list) {
        const row = select.get(id);
        if (!row) continue;
        removeVectorRow(row);
        del.run(id);
        removed++;
      }
    });
    return removed;
  }

  function deleteByPaper(paperId, { kind = null, modelId = null } = {}) {
    if (!paperId) return 0;
    let conditions = 'paper_id = ?';
    const params = [paperId];
    if (kind) { conditions += ' AND kind = ?'; params.push(kind); }
    if (modelId) { conditions += ' AND model_id = ?'; params.push(modelId); }
    let removed = 0;
    storage.transaction(() => {
      const rows = db.prepare(`SELECT rowid, kind, model_id, dim FROM embeddings WHERE ${conditions}`).all(...params);
      for (const row of rows) removeVectorRow(row);
      const result = db.prepare(`DELETE FROM embeddings WHERE ${conditions}`).run(...params);
      removed = Number(result.changes || 0);
    });
    return removed;
  }

  function clear({ kind = null, modelId = null } = {}) {
    let conditions = '1 = 1';
    const params = [];
    if (kind) { conditions += ' AND kind = ?'; params.push(kind); }
    if (modelId) { conditions += ' AND model_id = ?'; params.push(modelId); }
    let removed = 0;
    storage.transaction(() => {
      const rows = db.prepare(`SELECT rowid, kind, model_id, dim FROM embeddings WHERE ${conditions}`).all(...params);
      for (const row of rows) removeVectorRow(row);
      const result = db.prepare(`DELETE FROM embeddings WHERE ${conditions}`).run(...params);
      removed = Number(result.changes || 0);
    });
    return removed;
  }

  function stats(modelId = null) {
    const rows = modelId
      ? db.prepare('SELECT kind, COUNT(*) AS c FROM embeddings WHERE model_id = ? GROUP BY kind').all(modelId)
      : db.prepare('SELECT kind, COUNT(*) AS c FROM embeddings GROUP BY kind').all();
    const out = { papers: 0, chunks: 0 };
    for (const row of rows) {
      if (row.kind === 'paper') out.papers = Number(row.c);
      else if (row.kind === 'chunk') out.chunks = Number(row.c);
    }
    return out;
  }

  function exactScan({ kind, modelId, vector, limit, paperId = null }) {
    let sql = 'SELECT id, paper_id, chunk_id, page, vector FROM embeddings WHERE kind = ? AND model_id = ?';
    const params = [kind, modelId];
    if (paperId) { sql += ' AND paper_id = ?'; params.push(paperId); }
    const rows = db.prepare(sql).all(...params);
    const scored = [];
    for (const row of rows) {
      const stored = blobToVector(row.vector);
      if (stored.length !== vector.length) continue;
      scored.push({
        id: row.id, paperId: row.paper_id, chunkId: row.chunk_id ?? null, page: row.page ?? null,
        score: cosineSimilarity(vector, stored),
      });
    }
    scored.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
    return scored.slice(0, Math.max(1, limit));
  }

  function search({ kind, modelId, vector, limit = 20, paperId = null }) {
    if (!kind || !modelId || !vector) return [];
    const query = toFloat32(vector);
    if (!query.length) return [];
    const topK = Math.max(1, Math.min(Number(limit) || 20, 200));
    // 全局查询且 sqlite-vec 可用：走 vec0 kNN；带论文过滤时在子集内精确扫描（快且不会漏召回）
    if (vecReady && !paperId) {
      try {
        const name = tableName(kind, modelId, query.length);
        if (!tableExists(name)) return [];
        knownTables.add(name);
        const hits = db.prepare(`SELECT rowid, distance FROM ${name} WHERE embedding MATCH ? AND k = ${topK}`).all(query);
        if (!hits.length) return [];
        const byRow = new Map(hits.map((hit) => [Number(hit.rowid), Number(hit.distance)]));
        const marks = [...byRow.keys()].map(() => '?').join(',');
        const rows = db.prepare(`SELECT rowid, id, paper_id, chunk_id, page, kind, model_id FROM embeddings WHERE rowid IN (${marks})`).all(...byRow.keys());
        const out = [];
        for (const row of rows) {
          if (row.kind !== kind || row.model_id !== modelId) continue;
          const distance = byRow.get(Number(row.rowid));
          out.push({
            id: row.id, paperId: row.paper_id, chunkId: row.chunk_id ?? null, page: row.page ?? null,
            score: Math.max(-1, Math.min(1, 1 - distance)),
          });
        }
        out.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
        return out.slice(0, topK);
      } catch (error) {
        vecReady = false;
        vecError = String(error?.message || error || 'sqlite-vec 查询失败').slice(0, 200);
      }
    }
    return exactScan({ kind, modelId, vector: query, limit: topK, paperId });
  }

  return {
    get vecAvailable() { return vecReady; },
    get vecError() { return vecError; },
    upsert,
    deleteByIds,
    deleteByPaper,
    clear,
    stats,
    search,
    exactScan,
    tableName,
  };
}
