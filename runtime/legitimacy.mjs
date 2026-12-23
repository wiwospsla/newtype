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

export function createStateSpace() {
  return { activeId: null, epoch: 0, packages: new Map() };
}

export function switchStateSpace(space, stateId) {
  if (!space.packages.has(stateId)) {
    space.packages.set(stateId, { id: stateId, rev: 0, facts: {}, learned: [], loops: [], traces: [] });
  }
  const pkg = space.packages.get(stateId);
  space.epoch += 1;
  space.activeId = stateId;
  return { stateId, epoch: space.epoch, rev: pkg.rev };
}

export function updateStateSpace(space, handle, {
  factPatch = null, learnedEntry = null, loopEntry = null, traceEntry = null,
} = {}) {
  if (!handle || handle.epoch !== space.epoch || handle.stateId !== space.activeId) {
    return { ok: false, code: 'STALE_STATE_EPOCH' };
  }
  const pkg = space.packages.get(handle.stateId);
  const facts = structuredClone(factPatch);
  const learned = structuredClone(learnedEntry);
  const loop = structuredClone(loopEntry);
  const trace = structuredClone(traceEntry);
  if (facts !== null) pkg.facts = { ...pkg.facts, ...facts };
  if (learned !== null) pkg.learned.push(learned);
  if (loop !== null) pkg.loops.push(loop);
  if (trace !== null) pkg.traces.push(trace);
  pkg.rev += 1;
  return { ok: true, stateId: pkg.id, epoch: space.epoch, rev: pkg.rev };
}

export function inspectStateSpace(space, stateId) {
  const pkg = space.packages.get(stateId);
  if (!pkg) return { ok: false, code: 'UNKNOWN_STATE' };
  return {
    ok: true, id: pkg.id, rev: pkg.rev, active: space.activeId === pkg.id,
    facts: structuredClone(pkg.facts),
    learned: structuredClone(pkg.learned),
    loops: structuredClone(pkg.loops),
    traces: structuredClone(pkg.traces),
  };
}

// Actions describe directed edges with from, to and cost. Steps identify actions by id, name or destination.
export function planOptimalSteps({ start, goal, actions = [], budget = Infinity } = {}) {
  const edges = new Map();
  for (const action of actions) {
    if (action.taboo === true || action.cost < 0 || !Number.isFinite(action.cost)) continue;
    if (!edges.has(action.from)) edges.set(action.from, []);
    edges.get(action.from).push(action);
  }

  const best = new Map([[start, 0]]);
  const frontier = [{ cur: start, cost: 0, prev: null }];
  let expanded = 0;
  let budgetClipped = false;

  while (frontier.length) {
    let min = 0;
    for (let i = 1; i < frontier.length; i += 1) {
      if (frontier[i].cost < frontier[min].cost) min = i;
    }
    const [node] = frontier.splice(min, 1);
    const { cur, cost } = node;
    if (cost !== best.get(cur)) continue;
    if (cost > budget) {
      budgetClipped = true;
      break;
    }
    if (cur === goal) {
      const steps = [];
      for (let p = node; p.prev; p = p.prev) steps.push(p.step);
      steps.reverse();
      return { status: 'OPTIMAL', steps, totalCost: cost, expanded };
    }

    expanded += 1;
    for (const action of edges.get(cur) ?? []) {
      const next = action.to;
      const nextCost = cost + action.cost;
      if (nextCost >= (best.get(next) ?? Infinity)) continue;
      best.set(next, nextCost);
      frontier.push({ cur: next, cost: nextCost, prev: node, step: action.id ?? action.name ?? next });
    }
  }

  return { status: budgetClipped ? 'UNKNOWN' : 'UNREACHABLE', steps: [], totalCost: null, expanded };
}

export function projectStateAxis(space, stateId, axes = []) {
  const pkg = space?.packages?.get(stateId);
  if (!pkg) return { ok: false, code: 'UNKNOWN_STATE' };
  const axisSet = new Set(Array.isArray(axes) ? axes : []);
  const allKeys = Object.keys(pkg.facts);
  const horizon = {};
  const residualKeys = [];
  for (const key of allKeys) {
    if (axisSet.has(key)) Object.defineProperty(horizon, key, { value: structuredClone(pkg.facts[key]), enumerable: true });
    else residualKeys.push(key);
  }
  const coverageRatio = allKeys.length === 0 ? 1 : (allKeys.length - residualKeys.length) / allKeys.length;
  return {
    ok: true,
    stateId: pkg.id,
    rev: pkg.rev,
    axes: [...axisSet],
    horizon,
    residualKeys,
    coverageRatio,
    collapsedWarning: residualKeys.length > 0,
    switchable: true,
  };
}

export function createStateSpaceStore(db) {
  db.exec('CREATE TABLE IF NOT EXISTS inst_kv (bucket TEXT, project_id TEXT, payload TEXT NOT NULL, '
    + 'PRIMARY KEY(bucket, project_id))');
  const cols = db.prepare('PRAGMA table_info(inst_kv)').all().map((c) => c.name);
  const keyCol = ['k', 'key', 'pid', 'project_id'].find((n) => cols.includes(n));
  const valCol = ['v', 'value', 'payload', 'value_json', 'json', 'v_json'].find((n) => cols.includes(n));
  if (!keyCol || !valCol) throw new Error('Unsupported inst_kv schema');
  const sel = db.prepare(`SELECT "${valCol}" AS data FROM inst_kv WHERE bucket = 'state_space' AND "${keyCol}" = ?`);
  const put = db.prepare(`INSERT INTO inst_kv (bucket, "${keyCol}", "${valCol}") VALUES ('state_space', ?, ?) `
    + `ON CONFLICT(bucket, "${keyCol}") DO UPDATE SET "${valCol}" = excluded."${valCol}"`);
  const hydrate = (pid) => {
    const row = sel.get(String(pid ?? 'default'));
    if (!row) return createStateSpace();
    const raw = JSON.parse(row.data);
    return { activeId: raw.activeId ?? null, epoch: Number(raw.epoch) || 0, packages: new Map(raw.packages || []) };
  };
  const persist = (pid, space) => {
    const raw = { activeId: space.activeId, epoch: space.epoch, packages: [...space.packages.entries()] };
    put.run(String(pid ?? 'default'), JSON.stringify(raw));
  };
  return {
    switchState(pid, input = {}) {
      const id = String(input.stateId ?? '').trim();
      if (!id) return { ok: false, code: 'EMPTY_STATE_ID' };
      const space = hydrate(pid);
      const handle = switchStateSpace(space, id);
      persist(pid, space);
      return { ok: true, ...handle, stateIds: [...space.packages.keys()] };
    },
    updateState(pid, input = {}) {
      const space = hydrate(pid);
      const res = updateStateSpace(space, input.handle, input);
      if (res.ok) persist(pid, space);
      return res;
    },
    inspectState(pid, stateId = '') {
      const space = hydrate(pid);
      const ids = [...space.packages.keys()];
      if (!stateId) return { ok: true, activeId: space.activeId, epoch: space.epoch, stateIds: ids };
      return inspectStateSpace(space, String(stateId));
    },
    projectState(pid, input = {}) {
      const space = hydrate(pid);
      return projectStateAxis(space, String(input.stateId ?? ''), input.axes);
    },
    planSteps(input = {}) {
      return { ok: true, ...planOptimalSteps(input) };
    },
  };
}
