import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const REDUCER_VERSION = 1;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, subject_id TEXT NOT NULL, coord TEXT NOT NULL,
  revision INTEGER NOT NULL, receipt_id TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT 'WORLD_PATCH',
  patch_json TEXT NOT NULL, created_at TEXT NOT NULL, event_seal TEXT NOT NULL DEFAULT '',
  UNIQUE (project_id, revision), UNIQUE (project_id, receipt_id)
);
CREATE INDEX IF NOT EXISTS idx_events_subject ON events (project_id, subject_id, seq);
CREATE TABLE IF NOT EXISTS world_snapshots (
  project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state_json TEXT NOT NULL, event_seal TEXT NOT NULL,
  state_hash TEXT NOT NULL, reducer_version INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS used_confirm_tokens (
  token TEXT PRIMARY KEY, project_id TEXT NOT NULL, receipt_id TEXT NOT NULL, used_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dual_entry_postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, event_receipt_id TEXT NOT NULL,
  entry_kind TEXT NOT NULL, reclassify_id TEXT, residual_units INTEGER NOT NULL, world_units INTEGER NOT NULL,
  self_units INTEGER NOT NULL, suspense_units INTEGER NOT NULL, evidence_ref TEXT NOT NULL DEFAULT '',
  supersedes_id INTEGER, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_de_initial ON dual_entry_postings (project_id, event_receipt_id)
  WHERE entry_kind = 'INITIAL';
CREATE UNIQUE INDEX IF NOT EXISTS idx_de_reclass ON dual_entry_postings (project_id, reclassify_id)
  WHERE reclassify_id IS NOT NULL;
`;

function ensureCol(db, col, ddl) {
  if (!db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === col)) db.exec(ddl);
}
function dropCol(db, col) {
  if (db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE events DROP COLUMN ${col}`);
}
const computeSeal = (prevSeal, projectId, revision, receiptId, eventType, patchJson) =>
  sha([prevSeal, projectId, revision, receiptId, eventType, patchJson].join('|'));
const MIGRATIONS = [
  { version: 1, name: 'base_schema', up: (db) => db.exec(SCHEMA), down: () => {} },
  { version: 2, name: 'add_event_type',
    up: (db) => ensureCol(db, 'event_type', "ALTER TABLE events ADD COLUMN event_type TEXT NOT NULL DEFAULT 'WORLD_PATCH'"),
    down: (db) => dropCol(db, 'event_type') },
  { version: 3, name: 'add_event_seal',
    up: (db) => ensureCol(db, 'event_seal', "ALTER TABLE events ADD COLUMN event_seal TEXT NOT NULL DEFAULT ''"),
    down: (db) => dropCol(db, 'event_seal') },
];
function applyMigrations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const ins = db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
  for (const m of MIGRATIONS) if (!done.has(m.version)) { m.up(db); ins.run(m.version, m.name, Date.now()); }
}
export const getSchemaStatus = (journal) => {
  const applied = journal.db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC').all();
  return { ok: true, currentVersion: applied.at(-1)?.version ?? 0, targetVersion: MIGRATIONS.at(-1).version, applied };
};
export const rollbackSchemaTo = (journal, targetVersion, { physical = false } = {}) => {
  const v = Number(targetVersion);
  if (!Number.isInteger(v) || v < 1) return { ok: false, code: 'INVALID_TARGET_VERSION' };
  const rows = journal.db.prepare('SELECT version FROM schema_migrations WHERE version > ? ORDER BY version DESC').all(v);
  if (physical) for (const r of rows) { const m = MIGRATIONS.find((x) => x.version === r.version); if (m?.down) m.down(journal.db); }
  journal.db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(v);
  return { ok: true, targetVersion: v, physical: Boolean(physical), rolledBack: rows.map((r) => r.version) };
};
export function openJournal(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  applyMigrations(db);
  return { db, close: () => db.close(), stmts: {
    head: db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM events WHERE project_id = ?'),
    receipt: db.prepare('SELECT revision FROM events WHERE project_id = ? AND receipt_id = ?'),
    insert: db.prepare('INSERT INTO events (project_id, subject_id, coord, revision, receipt_id, patch_json, '
      + 'created_at, event_type, event_seal) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    prevSeal: db.prepare('SELECT event_seal FROM events WHERE project_id = ? AND revision = ?'),
    tokenUsed: db.prepare('SELECT 1 AS hit FROM used_confirm_tokens WHERE token = ?'),
    tokenInsert: db.prepare('INSERT INTO used_confirm_tokens (token, project_id, receipt_id, used_at) VALUES (?, ?, ?, ?)'),
  } };
}

export function currentRevision(journal, projectId) { return journal.stmts.head.get(projectId).revision; }
export function findReceipt(journal, projectId, receiptId) { return journal.stmts.receipt.get(projectId, receiptId) || null; }
export const isConfirmTokenUsed = (journal, token) => journal.stmts.tokenUsed.get(token) !== undefined;

export function recordConfirmToken(journal, { token, projectId, receiptId }) {
  journal.stmts.tokenInsert.run(token, projectId, receiptId, Date.now());
}

export function appendEvent(journal, ev) {
  const eventType = ev.eventType ?? 'WORLD_PATCH';
  const patchJson = JSON.stringify(ev.patch);
  const prev = ev.revision === 1 ? { event_seal: 'GENESIS' } : journal.stmts.prevSeal.get(ev.projectId, ev.revision - 1);
  const seal = computeSeal(prev?.event_seal ?? '', ev.projectId, ev.revision, ev.receiptId, eventType, patchJson);
  journal.stmts.insert.run(
    ev.projectId, ev.subjectId, ev.coord, ev.revision, ev.receiptId, patchJson, new Date().toISOString(), eventType, seal,
  );
}

export function queryEulerField(journal, projectId) {
  const rows = journal.db.prepare('SELECT coord, COUNT(*) AS n, MAX(revision) AS lastRevision FROM events '
    + 'WHERE project_id = ? GROUP BY coord').all(projectId);
  const field = {};
  let totalEvents = 0;
  for (const r of rows) {
    field[r.coord] = { events: r.n, lastRevision: r.lastRevision };
    totalEvents += r.n;
  }
  return { projectId, field, totalEvents };
}

export function queryLagrangeTrajectory(journal, projectId) {
  const rows = journal.db.prepare('SELECT subject_id, coord, revision, receipt_id, created_at FROM events '
    + 'WHERE project_id = ? ORDER BY seq').all(projectId);
  const trajectories = {};
  for (const r of rows) {
    if (!trajectories[r.subject_id]) trajectories[r.subject_id] = [];
    trajectories[r.subject_id].push({ coord: r.coord, revision: r.revision, receiptId: r.receipt_id, at: r.created_at });
  }
  const totalSteps = Object.values(trajectories).reduce((s, t) => s + t.length, 0);
  return { projectId, trajectories, totalSteps };
}

const uniq = (a, b) => [...new Set([...a, ...b])];

export function reduceEvent(state, row) {
  const patch = row.patch ?? JSON.parse(row.patch_json);
  switch (row.event_type ?? 'WORLD_PATCH') {
    case 'WORLD_PATCH': return { ...state, ...patch };
    case 'SPACE_FOLD':
    case 'SPACE_EXPAND': {
      const space = patch.space ?? patch;
      return { ...state, spaces: { ...state.spaces, [patch.spaceId ?? space.spaceId]: space } };
    }
    case 'LINK_PROPOSE': {
      const link = patch.link ?? patch;
      const links = state.links ?? [];
      return links.some((l) => l.id === link.id) ? { ...state } : { ...state, links: [...links, link] };
    }
    case 'TREE_EXTEND': {
      const node = patch.treeNode;
      const kids = state.treeChildren ?? {};
      const wp = patch.worldPatch && typeof patch.worldPatch === 'object' ? patch.worldPatch : {};
      const we = patch.worldEntities && typeof patch.worldEntities === 'object' ? patch.worldEntities : {};
      const rootGoal = state.rootGoal || node.rootGoal;
      const addIds = Array.isArray(patch.residualAdd) ? patch.residualAdd.filter((x) => typeof x === 'string' && x.length > 0) : [];
      const resolved = new Set((Array.isArray(patch.residualResolve) ? patch.residualResolve : [])
        .filter((r) => r && typeof r.id === 'string' && typeof r.evidenceRef === 'string' && r.evidenceRef.trim().length > 0)
        .map((r) => r.id));
      const openResiduals = uniq(state.openResiduals ?? [], addIds).filter((id) => !resolved.has(id));
      return {
        ...state, openResiduals, ...(rootGoal ? { rootGoal } : {}),
        worldState: { ...(state.worldState || {}), ...we, ...wp },
        treeNodes: { ...state.treeNodes, [node.id]: node },
        treeChildren: { ...kids, [node.parentId]: uniq(kids[node.parentId] ?? [], [node.id]) },
      };
    }
    case 'EVIDENCE_RETRACT':
      return {
        ...state, retractedIds: uniq(state.retractedIds ?? [], patch.retractedIds ?? []),
        retractedEvidence: [...(state.retractedEvidence ?? []), patch],
      };
    default: throw new Error(`UNKNOWN_EVENT_TYPE ${String(row.event_type)}`);
  }
}

export function listProjectEvents(journal, projectId) {
  return journal.db.prepare('SELECT revision, project_id, subject_id, coord, receipt_id, event_type, patch_json '
    + 'FROM events WHERE project_id = ? ORDER BY revision ASC').all(projectId);
}

const EVENT_SELECT = 'SELECT revision, receipt_id, event_type, patch_json, event_seal FROM events WHERE project_id = ?';
const genesis = () => ({ state: {}, revision: 0, prevSeal: 'GENESIS', sealed: false });

function replayRows(projectId, rows, init) {
  let { state, revision, prevSeal, sealed } = init;
  for (const r of rows) {
    if (r.event_seal) {
      const want = computeSeal(prevSeal, projectId, r.revision, r.receipt_id, r.event_type, r.patch_json);
      if (want !== r.event_seal) throw new Error('JOURNAL_SEAL_BROKEN');
      sealed = true;
    } else if (sealed) throw new Error('JOURNAL_SEAL_BROKEN');
    prevSeal = r.event_seal;
    state = reduceEvent(state, r);
    revision = r.revision;
  }
  return { projectId, revision, state };
}

export function loadProjectState(journal, projectId) {
  const snap = journal.db.prepare('SELECT * FROM world_snapshots WHERE project_id = ?').get(projectId);
  const valid = snap && snap.reducer_version === REDUCER_VERSION && snap.state_hash === sha(snap.state_json)
    && ((snap.revision === 0 && snap.event_seal === '')
      || journal.stmts.prevSeal.get(projectId, snap.revision)?.event_seal === snap.event_seal);
  if (valid) {
    const tail = journal.db.prepare(EVENT_SELECT + ' AND revision > ? ORDER BY revision ASC').all(projectId, snap.revision);
    const loaded = replayRows(projectId, tail, {
      state: JSON.parse(snap.state_json), revision: snap.revision,
      prevSeal: snap.event_seal || 'GENESIS', sealed: Boolean(snap.event_seal),
    });
    return { ...loaded, fromSnapshot: true, replayedEvents: tail.length };
  }
  const rows = journal.db.prepare(EVENT_SELECT + ' ORDER BY revision ASC').all(projectId);
  return { ...replayRows(projectId, rows, genesis()), fromSnapshot: false, replayedEvents: rows.length };
}

export function compactProjectSnapshot(journal, projectId) {
  return runImmediate(journal, () => {
    const loaded = loadProjectState(journal, projectId);
    const seal = loaded.revision === 0 ? '' : journal.stmts.prevSeal.get(projectId, loaded.revision).event_seal;
    const stateJson = JSON.stringify(loaded.state);
    const stateHash = sha(stateJson);
    journal.db.prepare(`
      INSERT INTO world_snapshots (project_id, revision, state_json, event_seal, state_hash, reducer_version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET
      revision=excluded.revision, state_json=excluded.state_json, event_seal=excluded.event_seal,
      state_hash=excluded.state_hash, reducer_version=excluded.reducer_version, updated_at=excluded.updated_at
      WHERE excluded.revision >= world_snapshots.revision
    `).run(projectId, loaded.revision, stateJson, seal, stateHash, REDUCER_VERSION, Date.now());
    return { ok: true, projectId, revision: loaded.revision, stateHash };
  });
}

export function verifyFullEventChain(journal, projectId) {
  try {
    const rows = journal.db.prepare(EVENT_SELECT + ' ORDER BY revision ASC').all(projectId);
    const { revision } = replayRows(projectId, rows, genesis());
    return { ok: true, projectId, revision };
  } catch { return { ok: false, code: 'JOURNAL_SEAL_BROKEN', projectId }; }
}

const isUnit = (v) => Number.isSafeInteger(v) && v >= 0;
const hasEvidence = (ref) => typeof ref === 'string' && ref.trim().length > 0;

function runImmediate(journal, fn) {
  journal.db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); journal.db.exec('COMMIT'); return out; }
  catch (err) { journal.db.exec('ROLLBACK'); throw err; }
}

const DE_INSERT = 'INSERT INTO dual_entry_postings (project_id, event_receipt_id, entry_kind, reclassify_id, residual_units, '
  + 'world_units, self_units, suspense_units, evidence_ref, supersedes_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

export function recordDualEntryPosting(journal, opts = {}) {
  const { projectId, receiptId, residualUnits, worldUnits, selfUnits, suspenseUnits } = opts;
  const evidenceRef = typeof opts.evidenceRef === 'string' ? opts.evidenceRef.trim() : '';
  if (!projectId || !receiptId || ![residualUnits, worldUnits, selfUnits, suspenseUnits].every(isUnit))
    return { ok: false, code: 'UNBALANCED_DUAL_ENTRY' };
  if (residualUnits !== worldUnits + selfUnits + suspenseUnits) return { ok: false, code: 'UNBALANCED_DUAL_ENTRY' };
  if (worldUnits > 0 && !hasEvidence(evidenceRef)) return { ok: false, code: 'WORLD_EVIDENCE_REQUIRED' };
  return runImmediate(journal, () => {
    const dupSql = "SELECT 1 AS hit FROM dual_entry_postings WHERE project_id = ? AND event_receipt_id = ? AND entry_kind = 'INITIAL'";
    if (journal.db.prepare(dupSql).get(projectId, receiptId)) return { ok: false, code: 'DUPLICATE_INITIAL_POSTING' };
    const res = journal.db.prepare(DE_INSERT).run(
      projectId, receiptId, 'INITIAL', null, residualUnits, worldUnits, selfUnits, suspenseUnits, evidenceRef, null, Date.now(),
    );
    return { ok: true, postingId: Number(res.lastInsertRowid) };
  });
}

export function resolveSuspensePosting(journal, opts = {}) {
  const { projectId, postingId, reclassifyId } = opts;
  const worldDelta = opts.worldDelta ?? 0;
  const selfDelta = opts.selfDelta ?? 0;
  const evidenceRef = typeof opts.evidenceRef === 'string' ? opts.evidenceRef.trim() : '';
  if (!projectId || !postingId || !reclassifyId || !isUnit(worldDelta) || !isUnit(selfDelta))
    return { ok: false, code: 'UNBALANCED_DUAL_ENTRY' };
  if (worldDelta + selfDelta <= 0) return { ok: false, code: 'UNBALANCED_DUAL_ENTRY' };
  if (worldDelta > 0 && !hasEvidence(evidenceRef)) return { ok: false, code: 'WORLD_EVIDENCE_REQUIRED' };
  return runImmediate(journal, () => {
    const row = journal.db.prepare('SELECT * FROM dual_entry_postings WHERE id = ?').get(postingId);
    if (!row) return { ok: false, code: 'POSTING_NOT_FOUND' };
    if (row.project_id !== projectId) return { ok: false, code: 'CROSS_PROJECT_POSTING_FORBIDDEN' };
    const dup = journal.db.prepare('SELECT 1 AS hit FROM dual_entry_postings WHERE project_id = ? AND reclassify_id = ?')
      .get(projectId, reclassifyId);
    if (dup) return { ok: false, code: 'DUPLICATE_RECLASSIFY_POSTING' };
    const used = journal.db.prepare("SELECT COALESCE(SUM(world_units + self_units), 0) AS used FROM dual_entry_postings "
      + "WHERE project_id = ? AND entry_kind = 'RECLASSIFY' AND supersedes_id = ?").get(projectId, row.id).used;
    if (worldDelta + selfDelta > row.suspense_units - used) return { ok: false, code: 'SUSPENSE_OVER_ALLOCATION' };
    const res = journal.db.prepare(DE_INSERT).run(
      projectId, row.event_receipt_id, 'RECLASSIFY', reclassifyId, 0, worldDelta, selfDelta, 0, evidenceRef, row.id, Date.now(),
    );
    return { ok: true, postingId: Number(res.lastInsertRowid) };
  });
}

export function queryDualEntrySummary(journal, projectId) {
  const row = journal.db.prepare(
    'SELECT COUNT(*) AS postingCount, COALESCE(SUM(world_units), 0) AS worldTotal, COALESCE(SUM(self_units), 0) AS selfTotal, '
    + "COALESCE(SUM(CASE WHEN entry_kind = 'INITIAL' THEN suspense_units ELSE 0 END), 0) AS initialSuspense, "
    + "COALESCE(SUM(CASE WHEN entry_kind = 'RECLASSIFY' THEN world_units + self_units ELSE 0 END), 0) AS resolvedUnits "
    + 'FROM dual_entry_postings WHERE project_id = ?').get(projectId);
  return {
    projectId, postingCount: row.postingCount, worldTotal: row.worldTotal, selfTotal: row.selfTotal,
    openSuspense: row.initialSuspense - row.resolvedUnits,
  };
}
