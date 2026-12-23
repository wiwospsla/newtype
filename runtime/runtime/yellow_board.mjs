// runtime/yellow_board.mjs - village covenant (tighten-only) and the persistent yellow board of failed bodies.
import fs from 'node:fs';
import path from 'node:path';

export function checkCovenant({ globalForbid = [], covenant = {}, action = {} } = {}) {
  const effectiveForbid = new Set([...globalForbid, ...(covenant.forbid || [])]);
  const keys = [action.type, action.nodeKind].filter(Boolean);
  if (keys.some((k) => effectiveForbid.has(k))) return { allowed: false, mustDeclare: false, code: 'COVENANT_FORBIDDEN' };
  if (covenant.admit?.length && !keys.some((k) => covenant.admit.includes(k))) {
    return { allowed: false, mustDeclare: false, code: 'COVENANT_NOT_ADMITTED' };
  }
  const mustDeclare = keys.some((k) => (covenant.declare || []).includes(k));
  return { allowed: true, mustDeclare };
}

// When a db handle is injected (the facade's single SQLite connection), it is the read authority; JSONL stays a dual-written mirror.
export function createYellowBoard({ dataDir, db = null }) {
  const file = path.join(dataDir, 'yellow_board.jsonl');
  if (db) {
    db.exec(`CREATE TABLE IF NOT EXISTS yellow_board_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, body_id TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)`);
  }
  const readDb = ({ bodyId, kind }) => {
    const where = [];
    const params = [];
    if (bodyId) { where.push('body_id = ?'); params.push(bodyId); }
    if (kind) { where.push('kind = ?'); params.push(kind); }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const sql = `SELECT kind, body_id AS bodyId, reason, at FROM yellow_board_events${clause} ORDER BY id`;
    return db.prepare(sql).all(...params).map((r) => ({ ...r }));
  };
  const read = () => {
    if (!fs.existsSync(file)) return [];
    try {
      return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('YELLOW_BOARD_CORRUPT: ' + err.message);
      throw err;
    }
  };

  function publish({ kind, bodyId, reason }) {
    const rec = { kind, bodyId, reason, at: Date.now() };
    fs.mkdirSync(dataDir, { recursive: true });
    if (db) {
      db.prepare('INSERT INTO yellow_board_events (kind, body_id, reason, at) VALUES (?, ?, ?, ?)')
        .run(String(kind), String(bodyId), String(reason ?? ''), rec.at);
    }
    fs.appendFileSync(file, `${JSON.stringify(rec)}\n`);
    return { ok: true, rec };
  }

  const query = ({ bodyId, kind } = {}) => (db ? readDb({ bodyId, kind }) : read())
    .filter((r) => (!bodyId || r.bodyId === bodyId) && (!kind || r.kind === kind));
  const isListed = (bodyId) => query({ bodyId }).length > 0;
  return { publish, query, isListed };
}
