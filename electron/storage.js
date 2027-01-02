// Electron 与预览服务器共用的 SQLite 存储。旧 JSON 仅用于首次事务迁移。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { tokenize } from './lexical.js';

let current = null;

const DB_FILE = 'ariadne.sqlite';
const LEGACY_DB_FILE = 'papertok.sqlite';

// 数据库路径。更名兼容：新库不存在而旧版 papertok.sqlite 存在时，复制旧库（含 WAL/SHM）为 ariadne.sqlite，
// 旧文件保留作为备份；之后统一使用新文件名。
function resolveDatabaseFile(dataDir) {
  const dir = path.resolve(dataDir);
  const target = path.join(dir, DB_FILE);
  const legacy = path.join(dir, LEGACY_DB_FILE);
  if (!fs.existsSync(target) && fs.existsSync(legacy)) {
    for (const suffix of ['', '-wal', '-shm']) {
      const source = legacy + suffix;
      if (fs.existsSync(source)) fs.copyFileSync(source, target + suffix);
    }
  }
  return target;
}

function readLegacy(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`无法迁移旧数据 ${file}，请检查文件内容`, { cause: error });
  }
}

export class SqliteStorage {
  constructor(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = resolveDatabaseFile(dataDir);
    // allowExtension：sqlite-vec 需要在连接上加载本地扩展（加载失败时向量检索自动退回精确扫描）
    this.db = new DatabaseSync(this.file, { allowExtension: true });
    this.snapshots = new Map();
    this.eventIds = new Set();
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > 1) throw new Error('数据库版本高于当前应用支持的版本');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS records (
          namespace TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY (namespace, key)
        );
        CREATE TABLE IF NOT EXISTS papers (
          id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, abstract TEXT NOT NULL,
          tags TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
          title, abstract, tags, content='papers', content_rowid='rowid', tokenize='unicode61'
        );
        CREATE TRIGGER IF NOT EXISTS papers_insert AFTER INSERT ON papers BEGIN
          INSERT INTO papers_fts(rowid, title, abstract, tags) VALUES(new.rowid, new.title, new.abstract, new.tags);
        END;
        CREATE TRIGGER IF NOT EXISTS papers_delete AFTER DELETE ON papers BEGIN
          INSERT INTO papers_fts(papers_fts, rowid, title, abstract, tags)
            VALUES('delete', old.rowid, old.title, old.abstract, old.tags);
        END;
        CREATE TRIGGER IF NOT EXISTS papers_update AFTER UPDATE ON papers BEGIN
          INSERT INTO papers_fts(papers_fts, rowid, title, abstract, tags)
            VALUES('delete', old.rowid, old.title, old.abstract, old.tags);
          INSERT INTO papers_fts(rowid, title, abstract, tags) VALUES(new.rowid, new.title, new.abstract, new.tags);
        END;
        CREATE TABLE IF NOT EXISTS behavior_events (
          seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE,
          paper_id TEXT, type TEXT NOT NULL, occurred_at INTEGER NOT NULL, payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS behavior_paper_time ON behavior_events(paper_id, occurred_at);
        CREATE TABLE IF NOT EXISTS embeddings (
          id TEXT PRIMARY KEY,
          model_id TEXT NOT NULL,
          dim INTEGER NOT NULL,
          kind TEXT NOT NULL,
          paper_id TEXT NOT NULL,
          chunk_id INTEGER,
          page INTEGER,
          content_hash TEXT NOT NULL,
          vector BLOB NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS embeddings_scope ON embeddings(kind, model_id, paper_id);
        CREATE TABLE IF NOT EXISTS agent_threads (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_runs (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          question TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'auto',
          route TEXT NOT NULL DEFAULT '',
          route_reason TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'running',
          current_node TEXT NOT NULL DEFAULT '',
          answer TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          declined INTEGER NOT NULL DEFAULT 0,
          model TEXT NOT NULL DEFAULT '',
          referenced_ids TEXT NOT NULL DEFAULT '[]',
          interrupt TEXT NOT NULL DEFAULT '',
          decision TEXT NOT NULL DEFAULT '',
          citations TEXT NOT NULL DEFAULT '[]',
          citations_check TEXT NOT NULL DEFAULT 'null',
          memory TEXT NOT NULL DEFAULT 'null',
          trace_id TEXT NOT NULL DEFAULT '',
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agent_runs_thread ON agent_runs(thread_id, seq);
        CREATE TABLE IF NOT EXISTS agent_spans (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          node TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          started_at INTEGER NOT NULL DEFAULT 0,
          ended_at INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          detail TEXT NOT NULL DEFAULT '{}',
          prev_hash TEXT NOT NULL DEFAULT '',
          hash TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agent_spans_trace ON agent_spans(trace_id, seq);
        CREATE INDEX IF NOT EXISTS agent_spans_run ON agent_spans(run_id, seq);
        CREATE TABLE IF NOT EXISTS agent_memories (
          id TEXT PRIMARY KEY,
          namespace TEXT NOT NULL,
          key TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          tags TEXT NOT NULL DEFAULT '[]',
          source TEXT NOT NULL DEFAULT 'manual',
          source_run_id TEXT NOT NULL DEFAULT '',
          importance REAL NOT NULL DEFAULT 0.5,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_accessed_at INTEGER NOT NULL DEFAULT 0,
          access_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS agent_memories_ns ON agent_memories(namespace, updated_at);
      `);
      this.putRecord = this.db.prepare('INSERT INTO records VALUES (?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET payload=excluded.payload');
      this.deleteRecord = this.db.prepare('DELETE FROM records WHERE namespace=? AND key=?');
      this.putPaper = this.db.prepare(`INSERT INTO papers(id,title,abstract,tags,payload) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title, abstract=excluded.abstract, tags=excluded.tags, payload=excluded.payload
        WHERE papers.payload <> excluded.payload`);
      this.putEvent = this.db.prepare('INSERT OR IGNORE INTO behavior_events(event_id,paper_id,type,occurred_at,payload) VALUES(?,?,?,?,?)');
      if (version === 0) this.migrate(dataDir);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction(write) {
    if (this.inTransaction) return write();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.snapshots.clear();
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  readRecords(namespace) {
    const rows = this.db.prepare('SELECT key,payload FROM records WHERE namespace=?').all(namespace);
    this.snapshots.set(namespace, new Map(rows.map((row) => [row.key, row.payload])));
    return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.payload)]));
  }

  // 仅更新有变化的记录，快照只在所属事务成功后供下一次写入复用。
  syncRecords(namespace, values) {
    if (!this.snapshots.has(namespace)) this.readRecords(namespace);
    const previous = this.snapshots.get(namespace);
    const next = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
    for (const [key, payload] of next) {
      if (previous.get(key) !== payload) this.putRecord.run(namespace, key, payload);
    }
    for (const key of previous.keys()) if (!next.has(key)) this.deleteRecord.run(namespace, key);
    this.snapshots.set(namespace, next);
  }

  writeStore(store) {
    for (const event of store.recommend?.events || []) event.eventId ||= randomUUID();
    this.transaction(() => {
      for (const key of ['favorites', 'folders', 'downloads', 'settings', 'custom']) {
        this.syncRecords(`store.${key}`, store[key] || {});
      }
      this.syncRecords('store.history', Object.fromEntries((store.history || []).map((item) => [item.id, item])));
      const { events = [], papers = {}, ...preferences } = store.recommend || {};
      this.syncRecords('recommend.preferences', preferences);
      this.syncRecords('recommend.features', papers);
      for (const event of events) {
        if (this.eventIds.has(event.eventId)) continue;
        this.putEvent.run(event.eventId, event.id || null, event.type, event.t || 0, JSON.stringify(event));
      }
    });
    for (const event of store.recommend?.events || []) this.eventIds.add(event.eventId);
  }

  readStore() {
    const store = {};
    for (const key of ['favorites', 'folders', 'downloads', 'settings', 'custom']) {
      store[key] = this.readRecords(`store.${key}`);
    }
    store.history = Object.values(this.readRecords('store.history')).sort((a, b) => a.ts - b.ts);
    store.recommend = {
      ...this.readRecords('recommend.preferences'),
      papers: this.readRecords('recommend.features'),
      events: this.db.prepare('SELECT payload FROM behavior_events ORDER BY seq DESC LIMIT 500').all()
        .reverse().map((row) => JSON.parse(row.payload)),
    };
    for (const event of store.recommend.events) this.eventIds.add(event.eventId);
    return store;
  }

  writeCache(entries, papers) {
    this.transaction(() => {
      if (entries) this.syncRecords('cache.entries', Object.fromEntries(entries));
      if (!papers) return;
      const existing = new Set(this.db.prepare('SELECT id FROM papers').all().map((row) => row.id));
      for (const [id, paper] of papers) {
        this.putPaper.run(id, paper.title || '', paper.abstract || '', (paper.tags || []).join(' '), JSON.stringify(paper));
        existing.delete(id);
      }
      const remove = this.db.prepare('DELETE FROM papers WHERE id=?');
      for (const id of existing) remove.run(id);
    });
  }

  readCache() {
    return {
      entries: Object.values(this.readRecords('cache.entries')),
      papers: this.db.prepare('SELECT id,payload FROM papers').all().map((row) => [row.id, JSON.parse(row.payload)]),
    };
  }

  recall(terms, candidateIds, limit) {
    const query = [...new Set(terms.flatMap((term) => tokenize(term)))].slice(0, 24)
      .map((term) => `"${term}"`).join(' OR ');
    if (!query || !candidateIds.length) return [];
    return this.db.prepare(`SELECT papers.id, bm25(papers_fts, 2.0, 1.0, 1.5) AS rank
      FROM papers_fts JOIN papers ON papers.rowid = papers_fts.rowid
      WHERE papers_fts MATCH ? AND papers.id IN (SELECT value FROM json_each(?))
      ORDER BY rank, papers.id LIMIT ?`).all(query, JSON.stringify(candidateIds), limit);
  }

  readCatalog() {
    return this.readRecords('catalog').snapshot || null;
  }

  writeCatalog(snapshot) {
    this.transaction(() => this.syncRecords('catalog', { snapshot }));
  }

  readResearchTasks() {
    return Object.values(this.readRecords('research.tasks')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  writeResearchTask(task) {
    this.transaction(() => this.putRecord.run('research.tasks', task.id, JSON.stringify(task)));
    this.snapshots.delete('research.tasks');
  }

  readResearchTask(id) {
    const row = this.db.prepare('SELECT payload FROM records WHERE namespace=? AND key=?').get('research.tasks', id);
    return row ? JSON.parse(row.payload) : null;
  }

  readEmbeddingConfig() {
    return this.readRecords('embeddings.config').state || null;
  }

  writeEmbeddingConfig(config) {
    this.transaction(() => this.syncRecords('embeddings.config', { state: config }));
  }

  // 向量化索引用：本地库全部论文的标题与摘要
  listPapersForEmbedding() {
    return this.db.prepare('SELECT id, title, abstract FROM papers').all();
  }

  readPaperPayloads(ids) {
    const list = [...new Set((ids || []).filter(Boolean))];
    if (!list.length) return [];
    const marks = list.map(() => '?').join(',');
    return this.db.prepare(`SELECT payload FROM papers WHERE id IN (${marks})`).all(...list).map((row) => {
      try { return JSON.parse(row.payload); } catch { return null; }
    }).filter(Boolean);
  }

  searchResearchPapers(query, limit = 12) {
    const terms = [...new Set(tokenize(query))].slice(0, 24);
    if (!terms.length) return [];
    const expression = terms.map((term) => `"${term}"`).join(' OR ');
    return this.db.prepare(`SELECT papers.payload FROM papers_fts JOIN papers ON papers.rowid=papers_fts.rowid
      WHERE papers_fts MATCH ? ORDER BY bm25(papers_fts, 2.0, 1.0, 1.5), papers.id LIMIT ?`)
      .all(expression, Math.max(1, Math.min(Number(limit) || 12, 30))).map((row) => JSON.parse(row.payload));
  }

  readResearchProjects() {
    return Object.values(this.readRecords('research.projects')).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  writeResearchProject(project) {
    this.transaction(() => this.putRecord.run('research.projects', project.id, JSON.stringify(project)));
    this.snapshots.delete('research.projects');
  }

  deleteResearchProject(id) {
    this.transaction(() => {
      this.deleteRecord.run('research.projects', id);
      this.assignResearchProject(this.readResearchTasks().filter((task) => task.projectId === id), '');
    });
    this.snapshots.delete('research.projects');
  }

  assignResearchProject(tasks, projectId) {
    this.transaction(() => {
      for (const task of tasks) {
        this.putRecord.run('research.tasks', task.id, JSON.stringify({ ...task, projectId }));
      }
    });
    this.snapshots.delete('research.tasks');
  }

  deleteResearchTasks(ids) {
    const unique = [...new Set((ids || []).filter((id) => typeof id === 'string' && id))];
    if (!unique.length) return;
    this.transaction(() => {
      for (const id of unique) this.deleteRecord.run('research.tasks', id);
    });
    this.snapshots.delete('research.tasks');
  }

  readResearchModels() {
    return this.readRecords('research.models').state || null;
  }

  writeResearchModels(state) {
    this.transaction(() => this.putRecord.run('research.models', 'state', JSON.stringify(state)));
    this.snapshots.delete('research.models');
  }

  readResearchConfig() {
    return this.readRecords('research.settings').default || {};
  }

  writeResearchConfig(config) {
    this.transaction(() => this.syncRecords('research.settings', { default: config }));
  }

  migrate(dataDir) {
    const store = readLegacy(path.join(dataDir, 'store.json'), {});
    const entries = readLegacy(path.join(dataDir, 'cache', 'entries.json'), { entries: [] });
    const papers = readLegacy(path.join(dataDir, 'cache', 'papers.json'), { papers: {} });
    const catalog = readLegacy(path.join(dataDir, 'catalog.json'), null);
    this.transaction(() => {
      this.writeStore(store);
      this.writeCache(new Map((entries.entries || []).map((entry) => [entry.key, entry])), new Map(Object.entries(papers.papers || {})));
      if (catalog) this.writeCatalog(catalog);
      this.db.exec('PRAGMA user_version = 1');
    });
  }

  close() {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}

export function openStorage(dataDir) {
  fs.mkdirSync(path.resolve(dataDir), { recursive: true });
  const file = resolveDatabaseFile(dataDir);
  if (current?.file === file && !current.closed) return current;
  current?.close();
  current = null;
  current = new SqliteStorage(path.resolve(dataDir));
  return current;
}
