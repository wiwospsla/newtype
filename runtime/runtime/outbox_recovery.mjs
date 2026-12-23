// runtime/outbox_recovery.mjs - transactional outbox for file effects: crash recovery, quarantine, one-shot tokens.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkContract } from '../kernel/kexley.mjs';

const NONEXISTENT = '__NONEXISTENT__';
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function ensureTables(journal) {
  if (journal.outboxReady) return;
  journal.db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_effects (
      effect_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, target_path TEXT NOT NULL, content TEXT NOT NULL,
      expected_sha256 TEXT NOT NULL, pre_image_sha256 TEXT NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox_tokens (
      token TEXT PRIMARY KEY, effect_id TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS outbox_audit (
      audit_id TEXT PRIMARY KEY, effect_id TEXT NOT NULL, target_path TEXT NOT NULL, resolution TEXT NOT NULL,
      pre_disk_sha256 TEXT NOT NULL, post_disk_sha256 TEXT NOT NULL, superseded_effect_id TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS failed_actions (
      project_id TEXT NOT NULL, action_key TEXT NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL,
      last_evidence_ref TEXT,
      PRIMARY KEY (project_id, action_key)
    );
  `);
  const failedCols = journal.db.prepare('PRAGMA table_info(failed_actions)').all().map((c) => c.name);
  if (!failedCols.includes('last_evidence_ref')) {
    journal.db.exec('ALTER TABLE failed_actions ADD COLUMN last_evidence_ref TEXT');
  }
  journal.outboxReady = true;
}

const diskHash = (p) => (fs.existsSync(p) ? sha256(fs.readFileSync(p)) : NONEXISTENT);
const getEffect = (j, id) => j.db.prepare('SELECT * FROM outbox_effects WHERE effect_id = ?').get(id);
const setStatus = (j, id, status) => {
  j.db.prepare('UPDATE outbox_effects SET status = ?, updated_at = ? WHERE effect_id = ?').run(status, new Date().toISOString(), id);
};

function atomicWrite(target, content) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, target);
}

function applyAndVerify(journal, row) {
  atomicWrite(row.target_path, row.content);
  if (diskHash(row.target_path) !== row.expected_sha256) {
    setStatus(journal, row.effect_id, 'CONFLICT_QUARANTINED');
    return { ok: false, code: 'POST_WRITE_HASH_MISMATCH' };
  }
  setStatus(journal, row.effect_id, 'APPLIED');
  return { ok: true };
}

export function stageAndApplyFileEffect(journal, args) {
  const { effectId, projectId, targetPath, content, simulateCrashAfterStage = false } = args;
  if (!checkContract({ types: { content: 'string' } }, { content }).ok || typeof content !== 'string') {
    return { ok: false, code: 'MISSING_CONTENT' };
  }
  ensureTables(journal);
  const existing = getEffect(journal, effectId);
  if (existing && existing.status === 'APPLIED') return { ok: true, replayed: true };
  if (existing) return { ok: false, code: 'EFFECT_NOT_APPLIED', status: existing.status };
  const now = new Date().toISOString();
  journal.db.prepare(
    'INSERT INTO outbox_effects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(effectId, projectId, targetPath, content, sha256(Buffer.from(content, 'utf8')), diskHash(targetPath), 'PENDING_EFFECT', now, now);
  if (simulateCrashAfterStage) throw new Error('SIMULATED_CRASH_AFTER_STAGE');
  const res = applyAndVerify(journal, getEffect(journal, effectId));
  return res.ok ? { ok: true, replayed: false } : res;
}

export function recoverPendingEffects(journal) {
  ensureTables(journal);
  const out = { applied: [], quarantined: [] };
  const rows = journal.db.prepare("SELECT * FROM outbox_effects WHERE status = 'PENDING_EFFECT' ORDER BY created_at").all();
  for (const row of rows) {
    const now = diskHash(row.target_path);
    if (now === row.expected_sha256) {
      setStatus(journal, row.effect_id, 'APPLIED');
      out.applied.push(row.effect_id);
    } else if (now === row.pre_image_sha256 && applyAndVerify(journal, row).ok) {
      out.applied.push(row.effect_id);
    } else {
      setStatus(journal, row.effect_id, 'CONFLICT_QUARANTINED');
      out.quarantined.push(row.effect_id);
    }
  }
  return out;
}

export function recordFailedAction(journal, { projectId, actionKey, code, evidenceRef }) {
  ensureTables(journal);
  const at = Date.now();
  const lastRef = String(evidenceRef ?? '').trim();
  journal.db.prepare(
    'INSERT INTO failed_actions (project_id, action_key, code, at, last_evidence_ref) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(project_id, action_key) DO UPDATE SET code = excluded.code, at = excluded.at, ' +
    'last_evidence_ref = excluded.last_evidence_ref',
  ).run(projectId, actionKey, String(code ?? 'UNKNOWN'), at, lastRef);
  return { ok: true, projectId, actionKey, code: String(code ?? 'UNKNOWN'), at };
}

export function isActionBlockedByPriorFailure(journal, { projectId, actionKey, evidenceRef } = {}) {
  ensureTables(journal);
  const row = journal.db.prepare(
    'SELECT code, last_evidence_ref FROM failed_actions WHERE project_id = ? AND action_key = ?',
  ).get(projectId, actionKey);
  if (!row) return false;
  const ref = String(evidenceRef ?? '').trim();
  // No evidence, or reusing the exact evidenceRef from the failed attempt, stays blocked.
  if (!ref) return true;
  return ref === String(row.last_evidence_ref ?? '').trim();
}

export function clearFailedAction(journal, { projectId, actionKey }) {
  ensureTables(journal);
  const res = journal.db.prepare(
    'DELETE FROM failed_actions WHERE project_id = ? AND action_key = ?',
  ).run(projectId, actionKey);
  return { ok: true, cleared: Number(res.changes) > 0 };
}

export function issueResolutionToken(journal, effectId, { ttlMs = 60000 } = {}) {
  ensureTables(journal);
  const token = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + ttlMs;
  journal.db.prepare('INSERT INTO outbox_tokens (token, effect_id, expires_at, used) VALUES (?, ?, ?, 0)').run(token, effectId, expiresAt);
  return { token, expiresAt };
}

export function resolveQuarantinedEffect(journal, effectId, { resolution, confirmToken } = {}) {
  ensureTables(journal);
  const row = getEffect(journal, effectId);
  if (!row || row.status !== 'CONFLICT_QUARANTINED') return { ok: false, code: 'NOT_QUARANTINED' };
  if (resolution !== 'ABORT' && resolution !== 'FORCE_APPLY') return { ok: false, code: 'BAD_RESOLUTION' };
  const tok = typeof confirmToken === 'string' ? journal.db.prepare('SELECT * FROM outbox_tokens WHERE token = ?').get(confirmToken) : null;
  if (!tok || tok.effect_id !== effectId) return { ok: false, code: 'INVALID_TOKEN' };
  if (tok.used) return { ok: false, code: 'TOKEN_ALREADY_USED' };
  if (Date.now() > tok.expires_at) return { ok: false, code: 'TOKEN_EXPIRED' };
  return resolveInTransaction(journal, row, resolution, confirmToken);
}

function writeAudit(journal, row, resolution, preDisk, supersededId, postDisk = diskHash(row.target_path)) {
  journal.db.prepare('INSERT INTO outbox_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    crypto.randomUUID(), row.effect_id, row.target_path, resolution, preDisk, postDisk,
    supersededId, new Date().toISOString(),
  );
}

// Transactional Outbox order: DB first, disk second.
// Transaction: consume token, decide, (FORCE_APPLY: mark PENDING_EFFECT with current pre-image) and audit; COMMIT.
// Only after COMMIT is the disk touched; a crash before/while writing is completed by recoverPendingEffects.
function resolveInTransaction(journal, row, resolution, confirmToken) {
  let forceApply = false;
  let out;
  journal.db.exec('BEGIN IMMEDIATE');
  try {
    const used = journal.db.prepare('UPDATE outbox_tokens SET used = 1 WHERE token = ? AND used = 0 AND expires_at >= ?')
      .run(confirmToken, Date.now());
    if (Number(used.changes) !== 1) {
      journal.db.exec('ROLLBACK');
      return { ok: false, code: 'TOKEN_ALREADY_USED' };
    }
    const preDisk = diskHash(row.target_path);
    const newer = journal.db.prepare(
      "SELECT effect_id FROM outbox_effects WHERE target_path = ? AND status = 'APPLIED' AND rowid > " +
      '(SELECT rowid FROM outbox_effects WHERE effect_id = ?) ORDER BY rowid DESC LIMIT 1',
    ).get(row.target_path, row.effect_id);
    let audited = resolution;
    if (resolution === 'FORCE_APPLY' && newer) {
      audited = 'FORCE_APPLY_BLOCKED_SUPERSEDED';
      out = { ok: false, code: 'SUPERSEDED_BY_NEWER_APPLIED', supersededBy: newer.effect_id };
    } else if (resolution === 'ABORT') {
      setStatus(journal, row.effect_id, 'ABORTED');
      out = { ok: true, status: 'ABORTED' };
    } else {
      journal.db.prepare(
        "UPDATE outbox_effects SET status = 'PENDING_EFFECT', pre_image_sha256 = ?, updated_at = ? WHERE effect_id = ?",
      ).run(preDisk, new Date().toISOString(), row.effect_id);
      forceApply = true;
    }
    writeAudit(journal, row, audited, preDisk, newer?.effect_id ?? null, forceApply ? row.expected_sha256 : undefined);
    journal.db.exec('COMMIT');
  } catch (error) {
    journal.db.exec('ROLLBACK');
    throw error;
  }
  if (!forceApply) return out;
  const res = applyAndVerify(journal, getEffect(journal, row.effect_id));
  return res.ok ? { ok: true, status: 'APPLIED' } : res;
}
