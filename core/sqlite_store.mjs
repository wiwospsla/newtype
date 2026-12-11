// core/sqlite_store.mjs — 原生 SQLite(WAL) + FTS5 统一底座（零外部 npm 依赖 · Node 内置 node:sqlite）
// 红线：①经验 JSON 只读不删，迁移一律 INSERT OR IGNORE 做加法；②检索面永不抛错，FTS5 不通平滑退回 LIKE 再退 JSON；
//        ③中文按「单字切片」建索引（unicode61 会把整段汉字当一个词，切片后短语查询才命中），检索时同样切成短语。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const DB_FILE = 'cage_store.sqlite';
export const EXP_FILE = 'experiences_data.json';
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/g;
const h12 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
const seg = (s) => String(s ?? '').replace(CJK, (c) => ` ${c} `).replace(/\s+/g, ' ').trim();
const terms = (s) => seg(s).split(' ').filter(Boolean);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const SCHEMA = `
CREATE TABLE IF NOT EXISTS experiences(id TEXT PRIMARY KEY, scene TEXT, trap TEXT, action TEXT, grade TEXT, source TEXT, ts TEXT, hash TEXT, raw_json TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS experiences_fts USING fts5(scene, trap, action);
CREATE TABLE IF NOT EXISTS policies(fingerprint TEXT PRIMARY KEY, action_mask TEXT, errors INT, trials INT, non_recurrence REAL, status TEXT, updated_at TEXT, raw_json TEXT);
CREATE TABLE IF NOT EXISTS envelopes(id TEXT PRIMARY KEY, parent_hash TEXT, pre TEXT, post TEXT, prediction_hash TEXT, sig TEXT, status TEXT, ts TEXT, raw_json TEXT);`;
/** 经验卡 → 统一行（外部导入/本地长出来的字段名都认） */
const expRow = (c = {}, i = 0) => ({
  id: String(c.id || `EXP-${String(i + 1).padStart(3, '0')}`),
  scene: String(c.scene || c.title || ''),
  trap: String(c.trap || c.pitfall || ''),
  action: String(c.howToSucceed || c.action || c.solution || ''),
  grade: String(c.verificationGrade || c.grade || ''),
  source: String(c.source || ''),
  ts: String(c.ts || c.createdAt || ''),
});

/** 打开（必要时建库建表）并开启 WAL：统一底座入口，调用方用完必须 close */
export function openCageDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, DB_FILE));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}
const countOf = (db, sql) => num(db.prepare(sql).get()?.c, 0);

/** 把 experiences_data.json 全量平滑迁进 SQLite：单事务 INSERT OR IGNORE + 同步 FTS，原 JSON 一个字节都不动 */
export function migrateJsonToSqlite(dataDir) {
  let list = [];
  try { const a = JSON.parse(fs.readFileSync(path.join(String(dataDir), EXP_FILE), 'utf8')); list = Array.isArray(a) ? a : []; } catch { list = []; }
  const db = openCageDb(dataDir);
  let migrated = 0;
  try {
    const ins = db.prepare('INSERT OR IGNORE INTO experiences(id, scene, trap, action, grade, source, ts, hash, raw_json) VALUES(?,?,?,?,?,?,?,?,?)');
    const rid = db.prepare('SELECT rowid AS r FROM experiences WHERE id = ?');
    const delFts = db.prepare('DELETE FROM experiences_fts WHERE rowid = ?');
    const insFts = db.prepare('INSERT INTO experiences_fts(rowid, scene, trap, action) VALUES(?,?,?,?)');
    db.exec('BEGIN');
    try {
      list.forEach((c, i) => {
        const row = expRow(c, i);
        const raw = JSON.stringify(c);
        if (num(ins.run(row.id, row.scene, row.trap, row.action, row.grade, row.source, row.ts, h12(raw), raw).changes, 0) > 0) migrated += 1;
        const r = rid.get(row.id); // 老行也要补齐 FTS，保证条数永远一致
        if (!r) return;
        delFts.run(r.r);
        insFts.run(r.r, seg(row.scene), seg(row.trap), seg(row.action));
      });
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch (_err) { void _err; /* 已经回滚 */ } throw e; }
    const totalInDb = countOf(db, 'SELECT count(*) AS c FROM experiences');
    const ftsRows = countOf(db, 'SELECT count(*) AS c FROM experiences_fts');
    return { ok: true, migrated, totalInDb, ftsRows, sourceCount: list.length, ftsReady: ftsRows === totalInDb, dbFile: DB_FILE, jsonKept: fs.existsSync(path.join(String(dataDir), EXP_FILE)) };
  } finally { db.close(); }
}

const hitOf = (r) => ({ id: r.id, scene: r.scene, trap: r.trap, action: r.action, grade: r.grade, ts: r.ts });
const pack = (query, rows, engine) => ({ ok: true, engine, query, count: rows.length, hits: rows.map(hitOf) });

/** FTS5 全文检索：中文切片成短语 AND 查询；FTS 不通就退回 LIKE，SQLite 都打不开再退回原 JSON —— 检索面永远有答案 */
export function searchExperiencesFts(dataDir, query, limit = 8) {
  const q = String(query ?? '').trim();
  const lim = Math.max(1, Math.min(50, num(limit, 8) || 8));
  if (!q) return { ok: false, engine: 'none', query: q, count: 0, hits: [], error: 'empty_query' };
  const cols = 'id, scene, trap, action, grade, ts';
  try {
    const db = openCageDb(dataDir);
    try {
      const expr = terms(q).map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
      if (expr) {
        const rows = db.prepare(`SELECT e.id, e.scene, e.trap, e.action, e.grade, e.ts FROM experiences_fts JOIN experiences e ON e.rowid = experiences_fts.rowid WHERE experiences_fts MATCH ? ORDER BY rank LIMIT ?`).all(expr, lim);
        if (rows.length) return pack(q, rows, 'fts5');
      }
      const like = `%${q}%`;
      return pack(q, db.prepare(`SELECT ${cols} FROM experiences WHERE scene LIKE ? OR trap LIKE ? OR action LIKE ? LIMIT ?`).all(like, like, like, lim), 'like');
    } finally { db.close(); }
  } catch (_err) { void _err; /* 落到 JSON 兜底 */ }
  let list = [];
  try { const a = JSON.parse(fs.readFileSync(path.join(String(dataDir), EXP_FILE), 'utf8')); list = Array.isArray(a) ? a : []; } catch { list = []; }
  const k = q.toLowerCase();
  return pack(q, list.map((c, i) => expRow(c, i)).filter((r) => `${r.scene}${r.trap}${r.action}`.toLowerCase().includes(k)).slice(0, lim), 'json');
}

/** 底座体检：条数、FTS 就绪、WAL 是否已开、策略/封存条数（库不存在只报 exists:false，绝不偷偷建库） */
export function sqliteStoreStats(dataDir) {
  const file = path.join(String(dataDir), DB_FILE);
  const exists = fs.existsSync(file);
  const base = { file: DB_FILE, exists, sizeBytes: exists ? fs.statSync(file).size : 0, wal: exists && fs.existsSync(`${file}-wal`), journalMode: '', experiences: 0, ftsRows: 0, ftsReady: false, policies: 0, envelopes: 0 };
  if (!exists) return base;
  try {
    const db = openCageDb(dataDir);
    try {
      const experiences = countOf(db, 'SELECT count(*) AS c FROM experiences');
      const ftsRows = countOf(db, 'SELECT count(*) AS c FROM experiences_fts');
      return { ...base, sizeBytes: fs.statSync(file).size, wal: fs.existsSync(`${file}-wal`), journalMode: String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || ''), experiences, ftsRows, ftsReady: ftsRows === experiences, policies: countOf(db, 'SELECT count(*) AS c FROM policies'), envelopes: countOf(db, 'SELECT count(*) AS c FROM envelopes') };
    } finally { db.close(); }
  } catch (e) { return { ...base, error: String(e?.message || e) }; }
}

/** Standing Policy 同步进 SQLite（键 = 指纹，全量覆盖式 upsert；写库失败绝不影响策略本身已落 JSON） */
export function upsertPolicies(dataDir, rows = []) {
  try {
    const db = openCageDb(dataDir);
    try {
      const st = db.prepare('INSERT OR REPLACE INTO policies(fingerprint, action_mask, errors, trials, non_recurrence, status, updated_at, raw_json) VALUES(?,?,?,?,?,?,?,?)');
      db.exec('BEGIN');
      for (const p of Array.isArray(rows) ? rows : []) {
        if (!p || !p.fingerprint) continue;
        st.run(String(p.fingerprint), String(p.action_mask ?? p.mask ?? ''), num(p.errors), num(p.trials), num(p.nonRecurrenceRate ?? p.non_recurrence), String(p.status || ''), String(p.updated_at ?? p.updatedAt ?? ''), JSON.stringify(p));
      }
      db.exec('COMMIT');
    } finally { db.close(); }
    return { ok: true, rows: (Array.isArray(rows) ? rows : []).length };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

/** 封存一条通过验签的 Envelope（执行留痕：pre/post/预测哈希/签名原文一律进库，可回溯是谁被授权动的手） */
export function storeEnvelope(dataDir, env = {}) {
  try {
    const db = openCageDb(dataDir);
    try {
      db.prepare('INSERT OR REPLACE INTO envelopes(id, parent_hash, pre, post, prediction_hash, sig, status, ts, raw_json) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(String(env.id || `env-${h12(JSON.stringify(env))}`), String(env.parentHash || ''), JSON.stringify(env.pre ?? []), JSON.stringify(env.post ?? []), String(env.predictionCommit?.predictionHash || env.predictionHash || ''), String(env.sig || ''), String(env.status || 'SEALED'), String(env.ts || new Date().toISOString()), JSON.stringify(env));
    } finally { db.close(); }
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}
