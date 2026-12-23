// runtime/treasury.mjs - cost ledger: calls, duration and bytes per project and node, persisted as JSONL.
// Budget ledger (publish/commit/pay/settle) is stored in node:sqlite (WAL) with BEGIN IMMEDIATE so that
// concurrent Worker threads / instances sharing a dataDir are strictly serialized by the SQLite write lock.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BUDGET_SCHEMA = `
CREATE TABLE IF NOT EXISTS treasury_budget_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  budget_id TEXT,
  commitment_id TEXT,
  executor TEXT,
  amount REAL,
  at INTEGER,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tbe_budget ON treasury_budget_events (type, budget_id);
CREATE INDEX IF NOT EXISTS idx_tbe_commitment ON treasury_budget_events (type, commitment_id);
`;

export function createTreasury({ dataDir, now = () => Date.now() }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'treasury.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        if (err instanceof SyntaxError) throw new Error('TREASURY_STORE_CORRUPT: ' + err.message);
        throw err;
      }
    }
  }

  function parseJsonl(target) {
    const out = [];
    if (!fs.existsSync(target)) return out;
    for (const line of fs.readFileSync(target, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch (err) {
        if (err instanceof SyntaxError) throw new Error('TREASURY_STORE_CORRUPT: ' + err.message);
        throw err;
      }
    }
    return out;
  }

  // Legacy JSONL budget ledger is still validated (corruption -> TREASURY_STORE_CORRUPT) and migrated once.
  const bfile = path.join(dataDir, 'treasury_budget.jsonl');
  const legacyBudgetRows = parseJsonl(bfile);

  const dbPath = path.join(dataDir, 'newtype_v3.sqlite');

  // Short-lived SQLite handle: open -> PRAGMAs -> BEGIN IMMEDIATE ... fn(db) ... COMMIT -> ALWAYS close.
  // Closing in finally means zero SQLite handles stay open after any call (no Windows EPERM on rmSync),
  // while concurrent Worker threads / instances are still strictly serialized by SQLite's write lock.
  function withBudgetDb(fn) {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec('PRAGMA journal_mode = WAL');
      db.exec(BUDGET_SCHEMA);
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn(db);
        db.exec(res && res.ok ? 'COMMIT' : 'ROLLBACK');
        return res;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch (rbErr) {
          if (!/no transaction/i.test(String(rbErr && rbErr.message))) throw rbErr;
        }
        throw err;
      }
    } finally {
      try {
        db.close();
      } catch {
        // best-effort close: never mask the original result/error
      }
    }
  }

  function insertRow(db, row) {
    db.prepare(
      'INSERT INTO treasury_budget_events (type, budget_id, commitment_id, executor, amount, at, payload_json) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      row.type,
      row.budgetId ?? null,
      row.commitmentId ?? null,
      row.executor ?? null,
      typeof row.amount === 'number' ? row.amount : null,
      typeof row.at === 'number' ? row.at : null,
      JSON.stringify(row),
    );
  }

  function loadEvents(db) {
    return db.prepare('SELECT payload_json FROM treasury_budget_events ORDER BY seq').all()
      .map((r) => JSON.parse(r.payload_json));
  }

  // One-time migration from legacy treasury_budget.jsonl into SQLite.
  withBudgetDb((db) => {
    if (legacyBudgetRows.length && db.prepare('SELECT COUNT(*) AS c FROM treasury_budget_events').get().c === 0) {
      for (const row of legacyBudgetRows) insertRow(db, row);
      return { ok: true };
    }
    return { ok: false };
  });

  function record({ projectId, nodeId, calls = 1, durationMs = 0, bytesWritten = 0 }) {
    const row = { projectId, nodeId, calls, durationMs, bytesWritten };
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    rows.push(row);
    return row;
  }

  function summary(projectId) {
    const out = { projectId, totalCalls: 0, totalDurationMs: 0, totalBytes: 0, byNode: {} };
    for (const r of rows) {
      if (r.projectId !== projectId) continue;
      out.totalCalls += r.calls;
      out.totalDurationMs += r.durationMs;
      out.totalBytes += r.bytesWritten;
      const n = out.byNode[r.nodeId] ?? { calls: 0, durationMs: 0, bytes: 0 };
      n.calls += r.calls;
      n.durationMs += r.durationMs;
      n.bytes += r.bytesWritten;
      out.byNode[r.nodeId] = n;
    }
    return out;
  }

  function verifyAccounting(projectId) {
    if (summary(projectId).totalCalls < 1) return { ok: false, code: 'TREASURY_UNACCOUNTED' };
    return { ok: true };
  }

  // Four-stage budget (publish -> commit -> pay -> settle); every stage hits disk before memory.
  // Re-read persisted JSONL ledger so multiple instances sharing a dataDir see each other's call records.
  function syncFromDisk() {
    const freshRows = parseJsonl(file);
    rows.length = 0;
    rows.push(...freshRows);
  }

  syncFromDisk();
  const DAY = 24 * 3600 * 1000;
  const ofType = (evs, type) => evs.filter((r) => r.type === type);
  const budgetOf = (evs, id) => ofType(evs, 'budget').find((b) => b.budgetId === id);
  const commitOf = (evs, id) => ofType(evs, 'commitment').find((c) => c.commitmentId === id);
  const isClosed = (evs, id) => ofType(evs, 'settle').some((r) => r.commitmentId === id);
  const paidOf = (evs, id) => ofType(evs, 'payment')
    .filter((r) => r.commitmentId === id).reduce((a, r) => a + r.amount, 0);

  function unsettledOf(evs) {
    const out = [];
    for (const c of ofType(evs, 'commitment')) {
      const b = budgetOf(evs, c.budgetId);
      if (b && !isClosed(evs, c.commitmentId) && now() > b.expiresAt + DAY) {
        out.push({ commitmentId: c.commitmentId, executor: c.executor, overdue: true });
      }
    }
    return out;
  }

  function publishBudget({ budgetId, subject, total, expiresAt, owner } = {}) {
    return withBudgetDb((db) => {
      if (!budgetId || !subject || !owner || !(total > 0) || !(expiresAt > 0)) {
        return { ok: false, code: 'INVALID_BUDGET' };
      }
      const evs = loadEvents(db);
      if (budgetOf(evs, budgetId)) return { ok: false, code: 'DUPLICATE_BUDGET' };
      insertRow(db, { type: 'budget', budgetId, subject, total, expiresAt, owner, at: now() });
      return { ok: true };
    });
  }

  function checkUnsettled() {
    return withBudgetDb((db) => unsettledOf(loadEvents(db)));
  }

  function commitBudget({ budgetId, commitmentId, amount, executor, gateSealed } = {}) {
    return withBudgetDb((db) => {
      if (!gateSealed) return { ok: false, code: 'GATE_SEAL_REQUIRED' };
      const evs = loadEvents(db);
      const b = budgetOf(evs, budgetId);
      if (!b || !commitmentId || !executor || !(amount > 0) || commitOf(evs, commitmentId)) {
        return { ok: false, code: 'INVALID_COMMITMENT' };
      }
      if (unsettledOf(evs).some((x) => x.executor === executor)) {
        return { ok: false, code: 'EXECUTOR_FROZEN_UNSETTLED' };
      }
      const used = ofType(evs, 'commitment')
        .filter((c) => c.budgetId === budgetId).reduce((a, c) => a + c.amount, 0);
      if (used + amount > b.total) return { ok: false, code: 'BUDGET_EXCEEDED' };
      insertRow(db, { type: 'commitment', budgetId, commitmentId, amount, executor, at: now() });
      return { ok: true };
    });
  }

  function payBudget({ commitmentId, amount, executor } = {}) {
    return withBudgetDb((db) => {
      const evs = loadEvents(db);
      const c = commitOf(evs, commitmentId);
      if (!c || isClosed(evs, commitmentId)) return { ok: false, code: 'NO_COMMITMENT' };
      if (!(amount > 0) || paidOf(evs, commitmentId) + amount > c.amount) {
        return { ok: false, code: 'COMMITMENT_EXCEEDED' };
      }
      insertRow(db, { type: 'payment', commitmentId, amount, executor, at: now() });
      return { ok: true };
    });
  }

  function settleBudget({ commitmentId, actualPaid, unusedDisposition, verifier } = {}) {
    return withBudgetDb((db) => {
      const evs = loadEvents(db);
      if (!commitOf(evs, commitmentId) || isClosed(evs, commitmentId)) return { ok: false, code: 'NO_COMMITMENT' };
      if (!verifier || actualPaid !== paidOf(evs, commitmentId)) return { ok: false, code: 'SETTLEMENT_MISMATCH' };
      insertRow(db, { type: 'settle', commitmentId, actualPaid, unusedDisposition, verifier, at: now() });
      return { ok: true };
    });
  }

  return { record, summary, verifyAccounting, publishBudget, commitBudget, payBudget, checkUnsettled, settleBudget };
}
