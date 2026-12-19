// runtime/legitimacy.mjs - abdication chain with paired seal hashes, continuity check and three-tier arbitration.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// C1 physical emergency stop: an ESB.LOCK file in the data dir refuses all writes.
export const isEsbLocked = (dataDir) => fs.existsSync(path.join(dataDir, 'ESB.LOCK'));

export const assertNotEsbLocked = (dataDir) => (isEsbLocked(dataDir) ? { ok: false, code: 'ESB_LOCKED' } : { ok: true });

export function createLegitimacyChain({ dataDir, yellowBoard = null, scorecard = null, now = () => Date.now() }) {
  const file = path.join(dataDir, 'legitimacy_chain.jsonl');
  const read = () => {
    if (!fs.existsSync(file)) return [];
    try {
      return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('LEGITIMACY_STORE_CORRUPT: ' + err.message);
      throw err;
    }
  };

  function abdicate({ fromBodyId, toBodyId, fromPostSha, toPreSha, reason = 'upgrade' }) {
    if (fromPostSha !== toPreSha) {
      yellowBoard?.publish({ kind: 'seal_mismatch', bodyId: toBodyId, reason: `from=${fromBodyId}` });
      return { ok: false, code: 'SEAL_MISMATCH' };
    }
    const seq = read().length + 1;
    const seal = crypto.createHash('sha256').update(JSON.stringify([seq, fromBodyId, toBodyId, fromPostSha])).digest('hex');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ seq, fromBodyId, toBodyId, seal, reason, at: Date.now() })}\n`);
    yellowBoard?.publish({ kind: 'abdicated', bodyId: fromBodyId, reason });
    return { ok: true, seq, seal };
  }

  const isAbdicated = (bodyId) => read().some((r) => r.fromBodyId === bodyId);

  function validateContinuity() {
    const gaps = [];
    read().forEach((r, i) => {
      if (r.seq !== i + 1) gaps.push({ expected: i + 1, found: r.seq });
    });
    return { ok: gaps.length === 0, gaps };
  }

  function arbitrate(a, b, opts = {}) {
    const tiers = [['seal', 'sealValid', (x) => (x.sealValid ? 1 : 0)], ['tour', 'tourGreen', (x) => (x.tourGreen ? 1 : 0)],
      ['granary', 'granarySize', (x) => x.granarySize ?? 0]];
    for (const [basis, , score] of tiers) {
      if (score(a) !== score(b)) return { winner: score(a) > score(b) ? a.bodyId : b.bodyId, basis, status: 'decided' };
    }
    const sc = opts?.scorecard ?? scorecard;
    if (sc && typeof sc.compareNodes === 'function') {
      const cmp = sc.compareNodes(a.bodyId, b.bodyId);
      if (cmp?.winner) return { winner: cmp.winner, basis: 'scorecard', status: 'decided',
        authority: cmp.authority ?? 'node_scorecard_engine' };
    }
    return { winner: null, basis: 'status_quo', status: 'undecided' };
  }
  // Regency restrictions and 72h legacy-task reverification, persisted in a separate append-only file.
  const rfile = path.join(dataDir, 'regency.jsonl');
  const FORBIDDEN = ['AMEND_LAW', 'CHANGE_ROOT_GOAL', 'CHANGE_BUDGET_TOTAL', 'LIFT_ESB', 'LIFT_QUARANTINE', 'APPROVE_OVERTURN'];
  const readR = () => (fs.existsSync(rfile)
    ? fs.readFileSync(rfile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []);
  const appendR = (row) => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(rfile, `${JSON.stringify(row)}\n`);
    return { ok: true };
  };

  const enterRegency = ({ regentId, failedSubject, appointedBy }) => (!regentId || !failedSubject || !appointedBy
    ? { ok: false, code: 'INVALID_REGENCY' }
    : appendR({ type: 'regency_enter', regentId, failedSubject, appointedBy, at: now() }));
  const exitRegency = ({ formalSubject }) => (formalSubject
    ? appendR({ type: 'regency_exit', formalSubject, at: now() }) : { ok: false, code: 'INVALID_REGENCY' });
  const isRegencyActive = () => readR().filter((r) => r.type.startsWith('regency_')).pop()?.type === 'regency_enter';
  const checkRegencyAction = (actionType) => (isRegencyActive() && FORBIDDEN.includes(actionType)
    ? { ok: false, code: 'REGENCY_ACTION_FORBIDDEN' } : { ok: true });

  const legacyLatest = (taskId) => readR().filter((r) => r.type === 'legacy' && r.taskId === taskId).pop();
  const registerLegacyTask = ({ taskId, servesCurrentGoal, hasJournalProof }) => appendR({
    type: 'legacy', taskId, servesCurrentGoal: !!servesCurrentGoal, hasJournalProof: !!hasJournalProof, status: 'PENDING', at: now(),
  });

  function reverifyLegacyTask(taskId) {
    const t = legacyLatest(taskId);
    if (!t) return { ok: false, code: 'UNKNOWN_TASK' };
    const disposition = !t.hasJournalProof ? 'SUSPECT_FREEZE' : !t.servesCurrentGoal ? 'STOP_AND_SETTLE' : 'CARRY_OVER';
    appendR({ ...t, status: 'REVERIFIED', disposition, at: now(), registeredAt: t.registeredAt ?? t.at });
    return { ok: true, disposition };
  }

  function checkOverdueLegacyTasks() {
    const ids = [...new Set(readR().filter((r) => r.type === 'legacy').map((r) => r.taskId))];
    const out = [];
    for (const id of ids) {
      const t = legacyLatest(id);
      if (t.status !== 'PENDING' || now() <= t.at + 72 * 3600 * 1000) continue;
      appendR({ ...t, status: 'FROZEN', at: now() });
      out.push({ taskId: id, status: 'FROZEN' });
    }
    return out;
  }

  return {
    abdicate, isAbdicated, validateContinuity, arbitrate, enterRegency, exitRegency, isRegencyActive, checkRegencyAction,
    registerLegacyTask, reverifyLegacyTask, checkOverdueLegacyTasks,
  };
}
