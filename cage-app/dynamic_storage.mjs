// cage-app/dynamic_storage.mjs — 动态代谢存储：SQLite WAL + FTS5 BM25 + JSONL 尾部字节窗 + 热/温/冷分层
// 只用 Node 原生 node:sqlite / node:fs / node:path / node:crypto；异常统一走 noteFault。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { noteFault } from '../core/safe_io.mjs';

const DAY_MS = 86400000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** 热/温/冷代谢分层：按命中数 hits 与距今天数分层。无时间戳视为“很久以前”。 */
export function classifyMemoryTier(item, nowMs = Date.now()) {
  const hits = Math.max(0, Number(item?.hits) || 0);
  const t = Date.parse(str(item?.ts || item?.createdAt));
  const days = Number.isFinite(t) ? Math.max(0, (nowMs - t) / DAY_MS) : Infinity;
  if (hits >= 5 || days <= 7) return 'hot';
  if (days > 90 && hits < 2) return 'cold';
  if (!Number.isFinite(days) && hits < 2) return 'cold';
  return 'warm';
}

/**
 * 只从文件末尾读有界字节窗，绝不整文件读入内存。
 * 窗口起点若落在行中间，则丢弃那条残缺首行（不算坏行）；窗口内无法 JSON.parse 的完整行计入 badLines。
 */
export function tailJsonl(filePath, { limit = 50, maxBytes = 262144 } = {}) {
  const lim = Math.max(1, Math.floor(Number(limit)) || 50);
  const cap = Math.max(1, Math.floor(Number(maxBytes)) || 262144);
  const out = { exists: false, rows: [], badLines: 0, size: 0, bytesRead: 0, truncatedHead: false };
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    out.exists = true; out.size = size;
    const start = Math.max(0, size - cap - (size > cap ? 1 : 0)); // 多读 1 字节，用来判断窗口起点是否恰在行首
    const len = size - start;
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) { const n = fs.readSync(fd, buf, got, len - got, start + got); if (n <= 0) break; got += n; }
    out.bytesRead = got;
    let from = 0;
    if (start > 0) {
      out.truncatedHead = true;
      const nl = buf.subarray(0, got).indexOf(0x0a); // 0x0A 不会出现在 UTF-8 多字节序列里
      if (buf[0] === 0x0a) from = 1; else from = nl < 0 ? got : nl + 1; // 首字节恰是换行 -> 之后整行完整；否则丢残缺首行
    }
    const lines = buf.subarray(from, got).toString('utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines.slice(-lim)) {
      try { out.rows.push(JSON.parse(line)); } catch (e) { out.badLines += 1; noteFault('dynamic_storage.tailJsonl.line', e, null); }
    }
  } catch (e) {
    noteFault(`dynamic_storage.tailJsonl:${filePath}`, e, null);
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e) { noteFault('dynamic_storage.tailJsonl.close', e, null); } }
  }
  return out;
}

const ftsQuery = (q) => str(q).split(/\s+/).map((t) => t.replace(/"/g, '')).filter(Boolean).map((t) => `"${t}"`).join(' ');

/** 打开存储：WAL + synchronous=NORMAL + FTS5 BM25；syncItems 按内容哈希增量同步 */
export function openDynamicStore(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(`CREATE TABLE IF NOT EXISTS mem (rowid INTEGER PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, hash TEXT NOT NULL, title TEXT, hits INTEGER DEFAULT 0, ts TEXT, UNIQUE(kind, id));
CREATE VIRTUAL TABLE IF NOT EXISTS mem_fts USING fts5(text);`);
  const sel = db.prepare('SELECT rowid, hash FROM mem WHERE kind = ? AND id = ?');
  const ins = db.prepare('INSERT INTO mem (kind, id, hash, title, hits, ts) VALUES (?, ?, ?, ?, ?, ?)');
  const upd = db.prepare('UPDATE mem SET hash = ?, title = ?, hits = ?, ts = ? WHERE rowid = ?');
  const ftsIns = db.prepare('INSERT INTO mem_fts (rowid, text) VALUES (?, ?)');
  const ftsDel = db.prepare('DELETE FROM mem_fts WHERE rowid = ?');

  function syncItems(kind, items) {
    const stat = { ok: true, added: 0, updated: 0, unchanged: 0 };
    db.exec('BEGIN');
    try {
      for (const it of Array.isArray(items) ? items : []) {
        if (!it || typeof it !== 'object') continue;
        const id = str(it.id); const text = str(it.text || it.title);
        if (!id || !text) continue;
        const hash = sha(text + '\u0000' + str(it.title)); const hits = Math.max(0, Number(it.hits) || 0);
        const cur = sel.get(str(kind), id);
        if (!cur) { const r = ins.run(str(kind), id, hash, str(it.title || text).slice(0, 200), hits, str(it.ts)); ftsIns.run(r.lastInsertRowid, text); stat.added += 1; }
        else if (cur.hash !== hash) { upd.run(hash, str(it.title || text).slice(0, 200), hits, str(it.ts), cur.rowid); ftsDel.run(cur.rowid); ftsIns.run(cur.rowid, text); stat.updated += 1; }
        else stat.unchanged += 1;
      }
      db.exec('COMMIT');
    } catch (e) {
      noteFault('dynamic_storage.syncItems', e, null);
      try { db.exec('ROLLBACK'); } catch (e2) { noteFault('dynamic_storage.rollback', e2, null); }
      return { ok: false, added: 0, updated: 0, unchanged: 0, error: String(e?.message || e).slice(0, 200) };
    }
    return stat;
  }

  /** BM25 检索（分数越小越相关，已转成正数 score 越大越好）；每条附 memoryTier */
  function search(q, { limit = 20, kind = '' } = {}) {
    const match = ftsQuery(q);
    if (!match) return [];
    const lim = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 20));
    let rows = [];
    try {
      const sql = `SELECT m.kind, m.id, m.title, m.hits, m.ts, bm25(mem_fts) AS bm25 FROM mem_fts JOIN mem m ON m.rowid = mem_fts.rowid WHERE mem_fts MATCH ?${kind ? ' AND m.kind = ?' : ''} ORDER BY bm25 LIMIT ?`;
      rows = kind ? db.prepare(sql).all(match, str(kind), lim) : db.prepare(sql).all(match, lim);
    } catch (e) { return noteFault('dynamic_storage.search', e, []); }
    const now = Date.now();
    return rows.map((r) => ({ kind: r.kind, id: r.id, title: r.title, hits: r.hits, ts: r.ts, score: -Number(r.bm25), memoryTier: classifyMemoryTier(r, now) }));
  }

  const journalMode = () => String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '');
  return { syncItems, search, journalMode, close: () => db.close() };
}
