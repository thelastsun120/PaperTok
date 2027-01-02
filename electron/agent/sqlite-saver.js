// LangGraph SQLite Checkpointer（适配 Node 内置 node:sqlite）
// 表结构、序列化与冲突规则对齐官方 @langchain/langgraph-checkpoint-sqlite，
// 区别是底层使用 DatabaseSync（不再引入 better-sqlite3 原生模块），可直接复用 ariadne.sqlite。
import {
  BaseCheckpointSaver, WRITES_IDX_MAP, copyCheckpoint,
  writesSortKey, compareWritesSortKeys,
} from '@langchain/langgraph-checkpoint';

export class NodeSqliteSaver extends BaseCheckpointSaver {
  constructor(storage) {
    if (!storage?.db) throw new Error('NodeSqliteSaver 需要 SqliteStorage');
    super();
    this.storage = storage;
    this.db = storage.db;
    this.ready = false;
  }

  setup() {
    if (this.ready) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS lg_checkpoints (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL DEFAULT '',
        checkpoint_id TEXT NOT NULL,
        parent_checkpoint_id TEXT,
        type TEXT,
        checkpoint BLOB,
        metadata BLOB,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
      );
      CREATE TABLE IF NOT EXISTS lg_writes (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL DEFAULT '',
        checkpoint_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        task_path TEXT NOT NULL DEFAULT '',
        idx INTEGER NOT NULL,
        channel TEXT NOT NULL,
        type TEXT,
        value BLOB,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
      );
    `);
    this.ready = true;
  }

  configOf(config = {}, needCheckpointId = false) {
    const c = config.configurable || {};
    if (!c.thread_id) throw new Error('config.configurable.thread_id 缺失');
    if (needCheckpointId && !c.checkpoint_id) throw new Error('config.configurable.checkpoint_id 缺失');
    return { threadId: String(c.thread_id), ns: c.checkpoint_ns ?? '', id: c.checkpoint_id };
  }

  async pendingWrites(threadId, ns, checkpointId) {
    const rows = this.db.prepare(`SELECT task_id, task_path, idx, channel, type, value FROM lg_writes
      WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=?`).all(threadId, ns, checkpointId);
    rows.sort((a, b) => compareWritesSortKeys(
      writesSortKey(a.task_path ?? '', a.task_id, a.idx),
      writesSortKey(b.task_path ?? '', b.task_id, b.idx),
    ));
    return Promise.all(rows.map(async (write) => [
      write.task_id,
      write.channel,
      await this.serde.loadsTyped(write.type ?? 'json', write.value),
    ]));
  }

  async getTuple(config) {
    this.setup();
    const { threadId, ns, id } = this.configOf(config);
    const row = id
      ? this.db.prepare(`SELECT * FROM lg_checkpoints WHERE thread_id=? AND checkpoint_ns=? AND checkpoint_id=?`).get(threadId, ns, id)
      : this.db.prepare(`SELECT * FROM lg_checkpoints WHERE thread_id=? AND checkpoint_ns=? ORDER BY checkpoint_id DESC LIMIT 1`).get(threadId, ns);
    if (!row) return undefined;
    return {
      checkpoint: await this.serde.loadsTyped(row.type ?? 'json', row.checkpoint),
      metadata: await this.serde.loadsTyped(row.type ?? 'json', row.metadata),
      config: { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: row.checkpoint_id } },
      parentConfig: row.parent_checkpoint_id
        ? { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: row.parent_checkpoint_id } }
        : undefined,
      pendingWrites: await this.pendingWrites(threadId, ns, row.checkpoint_id),
    };
  }

  async *list(config = {}, options = {}) {
    this.setup();
    const c = config.configurable || {};
    const where = [];
    const args = [];
    if (c.thread_id) { where.push('thread_id=?'); args.push(String(c.thread_id)); }
    if (c.checkpoint_ns !== undefined && c.checkpoint_ns !== null) { where.push('checkpoint_ns=?'); args.push(c.checkpoint_ns); }
    if (options.before?.configurable?.checkpoint_id) {
      where.push('checkpoint_id < ?');
      args.push(options.before.configurable.checkpoint_id);
    }
    let sql = `SELECT * FROM lg_checkpoints ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY checkpoint_id DESC`;
    if (options.limit) sql += ` LIMIT ${Number(options.limit)}`;
    for (const row of this.db.prepare(sql).all(...args)) {
      yield {
        checkpoint: await this.serde.loadsTyped(row.type ?? 'json', row.checkpoint),
        metadata: await this.serde.loadsTyped(row.type ?? 'json', row.metadata),
        config: { configurable: { thread_id: row.thread_id, checkpoint_ns: row.checkpoint_ns, checkpoint_id: row.checkpoint_id } },
        parentConfig: row.parent_checkpoint_id
          ? { configurable: { thread_id: row.thread_id, checkpoint_ns: row.checkpoint_ns, checkpoint_id: row.parent_checkpoint_id } }
          : undefined,
        pendingWrites: await this.pendingWrites(row.thread_id, row.checkpoint_ns, row.checkpoint_id),
      };
    }
  }

  async put(config, checkpoint, metadata) {
    this.setup();
    const { threadId, ns, id: parentId } = this.configOf(config);
    const [[type1, cpBytes], [type2, metaBytes]] = await Promise.all([
      this.serde.dumpsTyped(copyCheckpoint(checkpoint)),
      this.serde.dumpsTyped(metadata),
    ]);
    if (type1 !== type2) throw new Error('checkpoint 与 metadata 序列化类型不一致');
    this.db.prepare(`INSERT OR REPLACE INTO lg_checkpoints
      (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata)
      VALUES (?,?,?,?,?,?,?)`).run(
      threadId, ns, checkpoint.id, parentId ?? null, type1, cpBytes, metaBytes,
    );
    return { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config, writes, taskId, taskPath = '') {
    this.setup();
    const { threadId, ns, id } = this.configOf(config, true);
    const conflict = writes.every(([channel]) => channel in WRITES_IDX_MAP) ? 'OR REPLACE' : 'OR IGNORE';
    const stmt = this.db.prepare(`INSERT ${conflict} INTO lg_writes
      (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const rows = await Promise.all(writes.map(async ([channel, value], idx) => {
      const [type, bytes] = await this.serde.dumpsTyped(value);
      return [threadId, ns, id, taskId, taskPath ?? '', WRITES_IDX_MAP[channel] ?? idx, channel, type, bytes];
    }));
    this.storage.transaction(() => {
      for (const row of rows) stmt.run(...row);
    });
  }

  async deleteThread(threadId) {
    this.setup();
    const tx = () => {
      this.db.prepare('DELETE FROM lg_writes WHERE thread_id=?').run(String(threadId));
      this.db.prepare('DELETE FROM lg_checkpoints WHERE thread_id=?').run(String(threadId));
    };
    // 可能处于调用方事务内：复用 storage.transaction 的嵌套保护
    this.storage.transaction(tx);
  }
}
