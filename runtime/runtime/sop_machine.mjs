// runtime/sop_machine.mjs - mandatory SOP state machine S0..S7 with persisted veto freeze (survives restarts).
import fs from 'node:fs';
import path from 'node:path';

export const SOP_STATES = Object.freeze([
  'S0_LEDGER', 'S1_DEBT', 'S2_RED_PROOF', 'S3_REVIEW', 'S4_BUILD', 'S5_VERIFY', 'S6_VETO', 'S7_REFORM',
]);

const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const has = (e, ...keys) => keys.every((k) => e[k] !== undefined && e[k] !== null && e[k] !== '');

// Required evidence per target state; states without an entry only need a legal forward step.
const EVIDENCE_RULES = {
  S1_DEBT: (e) => has(e, 'userPrompt', 'owner', 'scope'),
  S2_RED_PROOF: (e) => has(e, 'debts', 'mainChain'),
  S3_REVIEW: (e) => e.redExitCode === 1 && isText(e.redLog),
  S4_BUILD: (e) => e.reviewVerdict === 'PASS' && e.humanApproved === true,
  S5_VERIFY: (e) => Array.isArray(e.changedFiles) && e.changedFiles.length > 0 && Boolean(e.oldPathPlan),
  S6_VETO: (e) => Boolean(e.callProof && e.consumeProof && e.deleteProof),
  S7_REFORM: (e) => e.independentVerdict === 'PASS' && Boolean(e.inspector),
};

export function createSopMachine({ dataDir } = {}) {
  const file = path.join(dataDir, 'sop_machine.json');
  let data = { current: SOP_STATES[0], frozen: false, activeVeto: null, history: [] };
  if (fs.existsSync(file)) {
    try {
      data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('SOP_STORE_CORRUPT: ' + err.message);
      throw err;
    }
  }

  // Atomic persist: write a temp file then rename over the target.
  const persist = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  };

  const state = () => ({
    current: data.current, frozen: data.frozen, activeVeto: data.activeVeto, history: [...data.history],
  });

  function transition(nextState, evidence = {}) {
    if (data.frozen === true) return { ok: false, code: 'DELIVERY_FROZEN_BY_VETO' };
    const idx = SOP_STATES.indexOf(data.current);
    if (SOP_STATES.indexOf(nextState) !== idx + 1) return { ok: false, code: 'INVALID_SOP_TRANSITION' };
    const rule = EVIDENCE_RULES[nextState];
    if (rule && !rule(evidence ?? {})) return { ok: false, code: 'MISSING_SOP_EVIDENCE' };
    data.history.push({ from: data.current, to: nextState, at: Date.now() });
    data.current = nextState;
    persist();
    return { ok: true, current: data.current };
  }

  function triggerVeto({ vetoCode, offender, upstream, reason } = {}) {
    data.frozen = true;
    data.activeVeto = { vetoCode, offender, upstream, reason, at: Date.now() };
    persist();
    return { ok: true, frozen: true, activeVeto: data.activeVeto };
  }

  function clearVeto({ locateProof, fixProof, regressionProof, independentVerifyProof } = {}) {
    if (![locateProof, fixProof, regressionProof, independentVerifyProof].every(isText)) {
      return { ok: false, code: 'INCOMPLETE_CLEARANCE_PROOFS' };
    }
    data.frozen = false;
    data.activeVeto = null;
    persist();
    return { ok: true, frozen: false };
  }

  return { state, transition, triggerVeto, clearVeto };
}

// Nine-step progress ledger: three proofs, signer and independent verifier per step.
export function createNineStepDriver({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'nine_step_ledger.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`NINE_STEP_LEDGER_CORRUPT: ${err.message}`);
      }
    }
  }

  function advance({
    roundId, stepNo, dependsOn = [], existenceProof, lawProof, momentumProof, signedBy, independentVerifiedBy,
  }) {
    if (!roundId || !Number.isInteger(stepNo)) return { ok: false, code: 'INVALID_STEP' };
    if (![existenceProof, lawProof, momentumProof, signedBy, independentVerifiedBy].every(Boolean)) {
      return { ok: false, code: 'MISSING_STEP_PROOFS' };
    }
    const done = new Set(rows.filter((r) => r.roundId === roundId).map((r) => r.stepNo));
    if (dependsOn.some((d) => !done.has(d))) return { ok: false, code: 'STEP_DEPENDENCY_UNMET' };
    const entry = {
      roundId, stepNo, dependsOn, existenceProof, lawProof, momentumProof, signedBy, independentVerifiedBy, at: Date.now(),
    };
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
    rows.push(entry);
    return { ok: true, entry };
  }

  return { advance, listSteps: () => rows.map((r) => ({ ...r })) };
}

// Cognitive 6-mode machine with an optional correction step and an external frozen Intent Frame.
export const SUSPEND = 'SUSPEND';
export const EXPLORE = 'EXPLORE';
export const CORRECT = 'CORRECT';
export const COMMIT = 'COMMIT';
export const AUDIT = 'AUDIT';
export const REFLECT = 'REFLECT';
export const COGNITIVE_MODES = Object.freeze([SUSPEND, EXPLORE, CORRECT, COMMIT, AUDIT, REFLECT]);

export const MODE_CONTRACTS = Object.freeze({
  SUSPEND: Object.freeze({ entry: 'blocked', exit: 'unblocked' }),
  EXPLORE: Object.freeze({ entry: 'unknown', exit: 'evidence' }),
  CORRECT: Object.freeze({ entry: 'failed_or_broken_promise', exit: 'verifiedFix' }),
  COMMIT: Object.freeze({ entry: 'ready', exit: 'actionReceipt' }),
  AUDIT: Object.freeze({ entry: 'executed', exit: 'auditResult' }),
  REFLECT: Object.freeze({ entry: 'passed', exit: 'regressionTest' }),
});

export function detectModeTransition(prev = {}, cur = {}) {
  if (cur.failed || cur.brokenPromise) return CORRECT;
  if (prev.mode === CORRECT) return cur.verifiedFix ? AUDIT : CORRECT;
  if (cur.blocked) return SUSPEND;
  if (cur.passed && prev.mode === AUDIT) return REFLECT;
  if (cur.actionReceipt) return AUDIT;
  if (cur.ready) return COMMIT;
  return EXPLORE;
}

export function assertTurnPromiseFulfilled({ text = '', toolReceipts = [] } = {}) {
  const promise = /(接下来.*?(立刻|马上|开跑|开始|执行)|现在直接.*?开跑|马上.*?(修改|修复|启动))/;
  if (promise.test(text) && (!Array.isArray(toolReceipts) || toolReceipts.length === 0)) {
    return { ok: false, code: 'BROKEN_PROMISE', nextMode: CORRECT };
  }
  return { ok: true };
}

export function checkLifecycleContract(contract, { baseline = null } = {}) {
  if (!contract || !Array.isArray(contract.modes) || !Array.isArray(contract.levels)) {
    return { ok: false, code: 'CONTRACT_DRIFT', reason: 'INVALID_SHAPE' };
  }

  if (baseline) {
    if (contract.version !== baseline.version) {
      return { ok: false, code: 'CONTRACT_DRIFT', reason: 'VERSION_MISMATCH' };
    }
    const matches = (actual, expected) =>
      Array.isArray(expected) && actual.length === expected.length && expected.every((item) => actual.includes(item));
    if (!matches(contract.modes, baseline.modes)) {
      return { ok: false, code: 'CONTRACT_DRIFT', reason: 'MODES_MISMATCH' };
    }
    if (!matches(contract.levels, baseline.levels)) {
      return { ok: false, code: 'CONTRACT_DRIFT', reason: 'LEVELS_MISMATCH' };
    }
  }

  for (const t of (Array.isArray(contract.theories) ? contract.theories : [])) {
    if (!t?.id || !t?.doc || !t?.handler || !t?.test || t?.status !== 'wired') {
      return { ok: false, code: 'THEORY_UNWIRED', theoryId: t?.id || 'UNKNOWN_THEORY' };
    }
  }

  return {
    ok: true,
    version: contract.version,
    modes: contract.modes.length,
    theories: (contract.theories || []).length,
  };
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

export function createCognitiveModeMachine() {
  let mode = SUSPEND;
  let frame = null;
  const history = [];

  const state = () => ({ mode, frame, history: history.map((h) => ({ ...h })) });

  function freezeIntentFrame({ goal, invariants = [], freedomDegrees = [], falsifiers = [] } = {}) {
    if (mode !== SUSPEND) return { ok: false, code: 'CONSTRAINT_MUTATION_FORBIDDEN' };
    frame = deepFreeze({
      goal,
      invariants: [...invariants],
      freedomDegrees: [...freedomDegrees],
      falsifiers: [...falsifiers],
    });
    history.push({ type: 'INTENT_FRAME_FROZEN', goal: frame.goal, at: Date.now() });
    return { ok: true, frame };
  }

  function transition(nextMode) {
    if (nextMode === COMMIT && !frame) return { ok: false, code: 'INTENT_FRAME_REQUIRED' };
    const nextIdx = COGNITIVE_MODES.indexOf(nextMode);
    const curIdx = COGNITIVE_MODES.indexOf(mode);
    if (nextIdx !== curIdx + 1 && !(mode === EXPLORE && nextMode === COMMIT)) {
      return { ok: false, code: 'INVALID_MODE_TRANSITION' };
    }
    const from = mode;
    mode = nextMode;
    history.push({ type: 'TRANSITION', from, to: nextMode, at: Date.now() });
    return { ok: true, mode };
  }

  function escalateToSuspend(reason) {
    const from = mode;
    mode = SUSPEND;
    history.push({ type: 'ESCALATE_TO_SUSPEND', from, reason, at: Date.now() });
    return { ok: true, mode };
  }

  function enterCorrect(reason = '') {
    const from = mode;
    mode = CORRECT;
    history.push({ type: 'ENTER_CORRECT', from, reason, at: Date.now() });
    return { ok: true, mode };
  }

  return { state, freezeIntentFrame, transition, escalateToSuspend, enterCorrect };
}
