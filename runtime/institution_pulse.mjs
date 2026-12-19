// runtime/institution_pulse.mjs - heartbeat ledger: declared periods, beats and auto-recorded missed runs (append-only JSONL).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openJournal } from '../kernel/journal.mjs';

const readJsonl = (file) => {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  return out;
};

const pct = (num, den) => (den > 0 ? Math.min(100, Math.max(0, Math.round((num / den) * 10000) / 100)) : 'UNKNOWN');

// Counts sealed and total rows of the SQLite events table; a missing database file means zero samples.
function countEvents(dataDir) {
  const dbPath = path.join(dataDir, 'newtype_v3.sqlite');
  if (!fs.existsSync(dbPath)) return { total: 0, sealed: 0 };
  const j = openJournal(dbPath);
  try {
    const r = j.db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN event_seal <> '' THEN 1 ELSE 0 END) AS s FROM events").get();
    return { total: Number(r.n), sealed: Number(r.s ?? 0) };
  } finally {
    j.close();
  }
}

// Authoritative yellow-board rows from SQLite (read-only); null only when the DB or table is absent
// (then JSONL is the fallback); an existing table with 0 rows is authoritative.
function readBoardFromSqlite(dataDir) {
  const dbPath = path.join(dataDir, 'newtype_v3.sqlite');
  if (!fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const has = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'yellow_board_events'").get();
    if (!has) return null;
    const rows = db.prepare('SELECT kind FROM yellow_board_events ORDER BY id').all();
    return rows.map((r) => ({ kind: r.kind }));
  } finally {
    db.close();
  }
}

// Institutional vitality measured only from real runtime facts under dataDir. No samples -> honest UNKNOWN, never a score.
export function computeInstitutionalVitality({ dataDir }) {
  const ev = countEvents(dataDir);
  const card = readJsonl(path.join(dataDir, 'scorecard.jsonl'));
  const board = readBoardFromSqlite(dataDir) ?? readJsonl(path.join(dataDir, 'yellow_board.jsonl'));
  // A bare 'declare' row is configuration, not an operating fact, so it is excluded from the sample count.
  const pulse = readJsonl(path.join(dataDir, 'pulse_ledger.jsonl')).filter((r) => r.type !== 'declare');
  const seals = readJsonl(path.join(dataDir, 'audit.seals.jsonl'));
  const quarantine = readJsonl(path.join(dataDir, 'quarantine.jsonl'));
  const sampleCount = ev.total + card.length + board.length + pulse.length + seals.length + quarantine.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0, closureRate: 'UNKNOWN', independenceRate: 'UNKNOWN', selfHealRate: 'UNKNOWN',
      metabolismRate: 'UNKNOWN', overall: 'UNKNOWN', nonCompensatory: true,
      closureChannels: { sealedEventsRate: 'UNKNOWN', scorecardOkRate: 'UNKNOWN', pulseBeatRate: 'UNKNOWN' },
    };
  }
  const emit = card.filter((r) => r.ledger === 'emit');
  const okEmit = emit.filter((r) => r.metric === 'success').length;
  const badEmit = emit.filter((r) => r.metric === 'failure').length;
  const beats = pulse.filter((r) => r.type === 'beat').length;
  const missed = pulse.filter((r) => r.type === 'missed').length;
  // Heterogeneous facts stay as orthogonal channels; closureRate is the weakest known channel, never a compensating average.
  const closureChannels = {
    sealedEventsRate: pct(ev.sealed, ev.total),
    scorecardOkRate: pct(okEmit, okEmit + badEmit),
    pulseBeatRate: pct(beats, beats + missed),
  };
  const knownChannels = Object.values(closureChannels).filter((v) => typeof v === 'number');
  const closureRate = knownChannels.length ? Math.min(...knownChannels) : 'UNKNOWN';

  const revisions = readJsonl(path.join(dataDir, 'constitution_journal.jsonl'));
  const independent = revisions.filter((r) => r.drafter && r.signer && r.drafter !== r.signer).length;
  const independenceRate = pct(independent, revisions.length);

  const exiles = quarantine.filter((r) => r.action === 'exile').length;
  const returned = quarantine.filter((r) => r.action === 'rehabilitate').length;
  // Denominator is every real fault or exile event; zero events means self-heal was never exercised -> UNKNOWN (pct), never 100.
  const failures = board.filter((r) => r.kind === 'PASS_FAIL' || r.kind === 'OVERREACH_FREEZE').length + missed + exiles;
  const recovered = board.filter((r) => r.kind === 'RECOVERED').length + pulse.filter((r) => r.type === 'repair').length + returned;
  const selfHealRate = pct(recovered, failures);

  const metabolismRate = pct(returned, exiles);

  const known = [closureRate, independenceRate, selfHealRate, metabolismRate].filter((v) => typeof v === 'number');
  const overall = known.length ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 100) / 100 : 'UNKNOWN';
  return { sampleCount, closureRate, independenceRate, selfHealRate, metabolismRate, overall, nonCompensatory: true, closureChannels };
}

export function createInstitutionPulse({ dataDir, now = Date.now }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'pulse_ledger.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`PULSE_LEDGER_CORRUPT: ${err.message}`);
      }
    }
  }
  const put = (row) => {
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    rows.push(row);
    return row;
  };
  const orgs = new Map();
  const applyRow = (r) => {
    if (r.type === 'declare') {
      const prev = orgs.get(r.orgId);
      // Re-declaring an org must NEVER wipe active arrhythmia block, missed count, or heightened oversight.
      orgs.set(r.orgId, {
        cadence: r.cadence || 'DAILY', expectedPeriodMs: r.expectedPeriodMs, lastRunAt: prev?.lastRunAt ?? 0,
        consecutiveMissed: prev?.consecutiveMissed ?? 0,
        blocked: prev?.blocked ?? false,
        heightenedOversight: prev?.heightenedOversight ?? false,
      });
    } else if (r.type === 'beat' && orgs.has(r.orgId)) {
      // Catch-up beat updates timestamp but does not clear arrhythmia block or liability (Article 30.4).
      orgs.get(r.orgId).lastRunAt = r.at;
    } else if (r.type === 'missed' && orgs.has(r.orgId)) {
      const o = orgs.get(r.orgId);
      o.lastRunAt = r.at;
      o.consecutiveMissed += 1;
      o.blocked = true;
      if (o.consecutiveMissed >= 2) o.heightenedOversight = true;
    } else if (r.type === 'repair' && orgs.has(r.orgId)) {
      const o = orgs.get(r.orgId);
      o.blocked = false;
      o.consecutiveMissed = 0;
    }
  };
  for (const r of rows) applyRow(r);

  function declare({ orgId, cadence = 'DAILY', expectedPeriodMs }) {
    if (!orgId || !(expectedPeriodMs > 0)) return { ok: false, code: 'INVALID_PULSE_DECLARATION' };
    applyRow(put({ type: 'declare', orgId, cadence, expectedPeriodMs, at: now() }));
    return { ok: true };
  }

  function beat(orgId) {
    if (!orgs.has(orgId)) return { ok: false, code: 'PULSE_NOT_DECLARED' };
    applyRow(put({ type: 'beat', orgId, at: now() }));
    return { ok: true };
  }

  function checkMissed() {
    const at = now();
    const missed = [];
    for (const [orgId, o] of orgs) {
      if (at - o.lastRunAt <= o.expectedPeriodMs) continue;
      const row = put({ type: 'missed', orgId, cadence: o.cadence, at });
      applyRow(row);
      missed.push(row);
    }
    return missed;
  }

  function canCloseDelivery(orgId) {
    const o = orgs.get(orgId);
    if (!o) return { ok: false, code: 'PULSE_NOT_DECLARED' };
    return o.blocked ? { ok: false, code: 'PULSE_ARRHYTHMIA_BLOCKED' } : { ok: true };
  }

  function repair({ orgId, missingBeat, cause, owner, fixAction, verifyProof } = {}) {
    if (!orgs.has(orgId)) return { ok: false, code: 'PULSE_NOT_DECLARED' };
    const complete = [missingBeat, cause, owner, fixAction, verifyProof].every((v) => typeof v === 'string' && v.trim());
    if (!complete) return { ok: false, code: 'INCOMPLETE_PULSE_REPAIR' };
    applyRow(put({ type: 'repair', orgId, missingBeat, cause, owner, fixAction, verifyProof, at: now() }));
    return { ok: true };
  }

  const orgStatus = (orgId) => (orgs.has(orgId) ? { ...orgs.get(orgId) } : null);

  return { declare, beat, checkMissed, canCloseDelivery, repair, orgStatus, list: () => rows.map((r) => ({ ...r })) };
}

// Three-color coupling gate (W-C②): strict priority RED > YELLOW > GREEN > STEADY; fail-closed on bad input.
const GATE_COLOR = Object.freeze({ RED: 'RED', YELLOW: 'YELLOW', GREEN: 'GREEN', STEADY: 'STEADY' });
const GATE_ROUTE = Object.freeze({
  CALIBRATION_ZONE: 'CALIBRATION_ZONE',
  RECALIBRATE_BEFORE_NEXT: 'RECALIBRATE_BEFORE_NEXT',
  PROMOTE_REUSE_CONDITION: 'PROMOTE_REUSE_CONDITION',
  CONTINUE: 'CONTINUE',
});
const GATE_CODE = Object.freeze({
  INVALID_GATE_INPUT: 'INVALID_GATE_INPUT',
  CALIBRATION_MUST_NOT_ACT: 'CALIBRATION_MUST_NOT_ACT',
  INVALID_CALIBRATION_ATTRIBUTION: 'INVALID_CALIBRATION_ATTRIBUTION',
});

export function evaluateCouplingGate({
  slip, loss = 0, repeatErrors = 0, consecutiveClean = 0, cleanThreshold = 3,
  reuseTtlMs = 3600000, invalidatedBy = [], now = Date.now(),
} = {}) {
  const validSlip = Boolean(slip) && typeof slip.maxLoss === 'number' && Number.isFinite(slip.maxLoss) && slip.maxLoss > 0;
  const validLoss = typeof loss === 'number' && Number.isFinite(loss) && loss >= 0;
  const validCounts = Number.isSafeInteger(repeatErrors) && repeatErrors >= 0 && Number.isSafeInteger(consecutiveClean)
    && consecutiveClean >= 0 && Number.isSafeInteger(cleanThreshold) && cleanThreshold > 0;
  if (!validSlip || !validLoss || !validCounts) return { ok: false, code: GATE_CODE.INVALID_GATE_INPUT };
  if (loss > slip.maxLoss) {
    return {
      ok: true, color: GATE_COLOR.RED, route: GATE_ROUTE.CALIBRATION_ZONE, punitive: false, hardStop: false,
      slipId: slip.id,
    };
  }
  if (loss >= 0.8 * slip.maxLoss || repeatErrors >= 2) {
    return {
      ok: true, color: GATE_COLOR.YELLOW, route: GATE_ROUTE.RECALIBRATE_BEFORE_NEXT, punitive: false, hardStop: false,
      slipId: slip.id,
    };
  }
  if (consecutiveClean >= cleanThreshold) {
    const reuseCondition = Object.freeze({
      condition: slip.invalidationCondition,
      expiresAt: now + reuseTtlMs,
      invalidatedBy: Object.freeze([...(Array.isArray(invalidatedBy) ? invalidatedBy : [])]),
      lastVerifiedAt: now,
    });
    return {
      ok: true, color: GATE_COLOR.GREEN, route: GATE_ROUTE.PROMOTE_REUSE_CONDITION, punitive: false, hardStop: false,
      slipId: slip.id, reuseCondition,
    };
  }
  return {
    ok: true, color: GATE_COLOR.STEADY, route: GATE_ROUTE.CONTINUE, punitive: false, hardStop: false, slipId: slip.id,
  };
}

// Calibration attribution is record-only: any attempted action is rejected, never silently stripped.
export function recordCalibrationAttribution({ source, signal, rootCause, modelUpdate, constraintUpdate, action } = {}) {
  if (action !== undefined) return { ok: false, code: GATE_CODE.CALIBRATION_MUST_NOT_ACT };
  const allText = [source, signal, rootCause, modelUpdate, constraintUpdate].every((v) => typeof v === 'string' && v.trim());
  if (!allText) return { ok: false, code: GATE_CODE.INVALID_CALIBRATION_ATTRIBUTION };
  return {
    ok: true,
    entry: Object.freeze({
      source: source.trim(), signal: signal.trim(), rootCause: rootCause.trim(), modelUpdate: modelUpdate.trim(),
      constraintUpdate: constraintUpdate.trim(), at: Date.now(),
    }),
  };
}
