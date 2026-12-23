// runtime/behavior.mjs - five-level neural order, six-element legal action check, fail-closed dispatch.
import crypto from 'node:crypto';
import { evaluateHardGate } from '../dims/G.mjs';
import { assayFreedomState } from '../kernel/contract.mjs';

export const NEURAL_LEVELS = Object.freeze(['L5_WILL', 'L4_PROPOSE', 'L3_GATE', 'L2_CALIBRATE', 'L1_EXECUTE']);

const SIX_ELEMENTS = Object.freeze(['intent', 'goal', 'capability', 'verifier', 'traceId']);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

function refuse(code, reason, escalateTo) {
  return { go: false, code, receipt: { id: crypto.randomUUID(), at: new Date().toISOString(), reason, escalateTo } };
}

export function checkLegalAction(action, { policy, usedTokens } = {}) {
  if (!action || typeof action !== 'object') return refuse('BAD_ACTION', 'action_missing', 'L4_PROPOSE');
  const missing = SIX_ELEMENTS.filter((k) => !isText(action[k]));
  if (action.principlesOk !== true) missing.push('principlesOk');
  if (missing.length > 0) return refuse('MISSING_ELEMENT', `missing:${missing.join(',')}`, 'L4_PROPOSE');
  if (!policy) return refuse('MISSING_REQUIRED_DEP', 'policy_missing', 'L3_GATE');
  const gate = evaluateHardGate(policy, action, { usedTokens });
  if (!gate.allow) return refuse(gate.code, `gate_denied:${gate.violations.join(',')}`, 'L3_GATE');
  return { go: true, code: 'OK', receipt: null, gate };
}

const ratio = (n, d) => (d > 0 ? Math.min(1, Math.max(0, n / d)) : 0);

export function computeFiveHearts(trajectory = []) {
  const t = Array.isArray(trajectory) ? trajectory : [];
  const n = t.length;
  const failed = t.filter((s) => s?.ok === false);
  return {
    haste: ratio(t.filter((s) => s?.hasPrecheck === false || (s?.hasPrecheck === undefined && s?.hasNewEvidence === false)).length, n),
    fear: ratio(t.filter((s) => s?.abandoned === true || s?.action === 'abort').length, n),
    stubborn: ratio(failed.filter((s) => s?.repeated === true && s?.hasNewEvidence !== true).length, n),
    slip: ratio(t.filter((s) => s?.deviated === true).length, n),
    greed: ratio(t.filter((s) => s?.overreach === true).length, n),
  };
}

// Explicit governance verdict classification: only ALLOW/OK/APPLIED count as success; OBSERVED stays UNKNOWN.
export function classifyVerdict(verdict) {
  const v = String(verdict ?? '').toUpperCase();
  if (v === 'ALLOW' || v === 'OK' || v === 'APPLIED') return 'OK';
  if (/BLOCK|FAIL|DENY|DENIED|REJECT/.test(v)) return 'FAIL';
  return 'UNKNOWN';
}

export function introspectBeforeAction({ proposedAction, trajectory = [], recentTrace = [], enabled = true } = {}) {
  const hearts = computeFiveHearts(trajectory);
  const rows = Array.isArray(recentTrace) ? recentTrace : [];
  const observedUnverifiedCount = rows.filter((t) => t?.verdict === 'OBSERVED').length;
  if (enabled === true && (hearts.stubborn > 0.5 || hearts.haste > 0.5)) {
    return { nextAction: 'gather_evidence', intervened: true, hearts, observedUnverifiedCount };
  }
  return { nextAction: proposedAction, intervened: false, hearts, observedUnverifiedCount };
}

// Map persisted governance trace rows into introspection trajectory steps; repeated identical denials read as stubborn repetition.
export function governanceTraceToTrajectory(trace = []) {
  const rows = Array.isArray(trace) ? trace : [];
  const keyOf = (t) => JSON.stringify([String(t?.verdict ?? ''), Array.isArray(t?.toolProposals) ? t.toolProposals : []]);
  return rows.map((t, i) => {
    const ok = classifyVerdict(t?.verdict) === 'OK';
    const repeated = !ok && i > 0 && keyOf(rows[i - 1]) === keyOf(t);
    const hasPrecheck = t?.hasPrecheck === true || isText(t?.evidenceRef) || ok;
    return { ok, hasPrecheck, abandoned: Boolean(t?.truncated), repeated, hasNewEvidence: false };
  });
}

const escalationFor = (action) => (['R2', 'R3'].includes(action?.reversibility) ? 'L5_HUMAN' : 'L3_RE_GATE');

export function dispatchNeuralOrder({ fromLevel, toLevel, action, policy, usedTokens, executor } = {}) {
  if (!policy || typeof executor !== 'function') return { ok: false, code: 'MISSING_REQUIRED_DEP' };
  if (fromLevel === 'L5_WILL' && toLevel === 'L1_EXECUTE') return { ok: false, code: 'L5_DIRECT_L1_FORBIDDEN' };
  if (toLevel === 'L1_EXECUTE' && fromLevel !== 'L3_GATE') return { ok: false, code: 'L1_DIRECT_L3_FORBIDDEN' };
  const verdict = checkLegalAction(action, { policy, usedTokens });
  if (!verdict.go) return { ok: false, code: verdict.code, receipt: verdict.receipt };
  const failure = (error) => ({
    ok: false, code: 'L1_EXECUTION_FAILED', escalateTo: escalationFor(action), error: String(error?.message ?? error),
  });
  try {
    const out = executor(action);
    // Async executors: a rejection must escalate exactly like a synchronous throw.
    if (typeof out?.then === 'function') {
      return out.then((result) => ({ ok: true, code: 'OK', result }), failure);
    }
    return { ok: true, code: 'OK', result: out };
  } catch (error) {
    return failure(error);
  }
}

// Reconcile what introspection suggested against what was actually executed.
export function verifyActionDiff({ proposedAction, suggestedAction, observedAction } = {}) {
  const changed = observedAction !== proposedAction;
  const noop = suggestedAction !== proposedAction && observedAction === proposedAction;
  return { changed, noop, suggestedAction, observedAction };
}

// After a REPLAN / gather_evidence advice, repeating the previous action unchanged is stale and must be blocked.
export function enforceReplan({ advisedAction, prevAction, nextAction } = {}) {
  if (isText(advisedAction) && nextAction === prevAction && nextAction !== advisedAction) {
    return { ok: false, code: 'STALE_ACTION_AFTER_REPLAN' };
  }
  return { ok: true, nextAction };
}

// L2 three-channel residual. Channels are never averaged: any single breach fails the whole vector.
// L2 may only report; it can never mutate the L5 reference root goal.
export function computeThreeChannelResidual({
  referenceRootGoal, oPrediction = {}, oActual = {}, oTolerance = 0,
  obligationsB = [], provenP = [], claimedCapabilities = [], verifiedCapabilities = [],
} = {}) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const keys = Object.keys(oPrediction ?? {}).filter((k) => num(oPrediction[k]) && num(oActual?.[k]));
  const maxDrift = keys.reduce((m, k) => Math.max(m, Math.abs(oPrediction[k] - oActual[k])), 0);
  const provenSet = new Set((Array.isArray(provenP) ? provenP : []).filter((p) => isText(p?.evidenceRef)).map((p) => p.id));
  const missingH = (Array.isArray(obligationsB) ? obligationsB : []).filter((b) => !provenSet.has(b));
  const verifiedSet = new Set(Array.isArray(verifiedCapabilities) ? verifiedCapabilities : []);
  const unverified = (Array.isArray(claimedCapabilities) ? claimedCapabilities : []).filter((c) => !verifiedSet.has(c));
  const channels = {
    O: { breached: maxDrift > oTolerance, maxDrift, tolerance: oTolerance },
    C: { breached: missingH.length > 0, missingH },
    selfCognition: { breached: unverified.length > 0, unverified },
  };
  const ok = Object.values(channels).every((c) => !c.breached);
  return {
    ok, channels, referenceRootGoal, referenceMutated: false, recommendedRoute: ok ? 'CONTINUE' : 'RETURN_TO_L4_REPLAN',
  };
}

// Golden-mean bound: out-of-range values or repeated noops force a recenter to mid.
export function createHomeostaticBound({ lower = 0.2, mid = 0.5, upper = 0.8, maxNoops = 3 } = {}) {
  let current = mid;
  let consecutiveNoops = 0;
  const recenter = () => {
    current = mid;
    consecutiveNoops = 0;
    return { current, recentered: true };
  };
  return {
    adjust(nextVal) {
      if (nextVal < lower || nextVal > upper) return recenter();
      current = nextVal;
      return { current, recentered: false };
    },
    recordNoop() {
      consecutiveNoops += 1;
      return consecutiveNoops >= maxNoops ? recenter() : { current, recentered: false };
    },
    state: () => ({ lower, mid, upper, current, consecutiveNoops }),
  };
}

// Self-stabilizing reorganization after recoverable perturbation; never fakes self-holding on collapse.
export function reorganizeSelfHoldingState(state, { lostConditionIds = [], replacementWitnesses = {} } = {}) {
  const lost = new Set(Array.isArray(lostConditionIds) ? lostConditionIds : []);
  const witnesses = replacementWitnesses && typeof replacementWitnesses === 'object' ? replacementWitnesses : {};
  const source = (Array.isArray(state?.conditions) ? state.conditions : []).filter((c) => c && typeof c === 'object');
  const deps = (c) => (Array.isArray(c.dependsOn) ? c.dependsOn : []);
  // Transitive invalidation: anything depending (directly or via chain) on a lost condition is invalidated.
  const invalid = new Set(source.filter((c) => lost.has(c.id)).map((c) => c.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of source) {
      if (invalid.has(c.id) || !deps(c).some((d) => invalid.has(d))) continue;
      invalid.add(c.id);
      changed = true;
    }
  }
  const dependencyDiff = [];
  const remaining = [];
  for (const c of source) {
    if (lost.has(c.id)) {
      dependencyDiff.push({ id: c.id, action: 'lost', reason: 'lost_condition' });
      continue;
    }
    if (invalid.has(c.id)) {
      const cause = deps(c).find((d) => invalid.has(d));
      dependencyDiff.push({ id: c.id, action: 'cascaded_remove', reason: `depends_on_invalidated:${cause}` });
      continue;
    }
    const next = { ...c };
    if (Object.prototype.hasOwnProperty.call(witnesses, next.id)) next.witness = witnesses[next.id];
    remaining.push(next);
  }
  const nextState = { ...state, conditions: remaining };
  const assay = assayFreedomState(nextState);
  if (remaining.length > 0 && assay.valid === true) {
    return { ok: true, reorganized: true, nextState, manualResetUsed: false, dependencyDiff, assay };
  }
  return { ok: false, code: 'SELF_HOLDING_COLLAPSED', assay, dependencyDiff };
}

// Unified commitment slip + position-agency three-line trace: single frozen schema, fails closed on missing/blank fields.
export function createCommitmentSlip({ bet, basisX, excludedY, falsifierZ, invalidationCondition, maxLoss } = {}) {
  const inv = isText(falsifierZ) ? falsifierZ.trim() : (isText(invalidationCondition) ? invalidationCondition.trim() : '');
  const valid = isText(bet) && isText(basisX) && isText(excludedY) && inv.length > 0
    && typeof maxLoss === 'number' && Number.isFinite(maxLoss) && maxLoss > 0;
  if (!valid) return { ok: false, code: 'INCOMPLETE_COMMITMENT_SLIP' };
  return { ok: true, slip: Object.freeze({
    id: crypto.randomUUID(), bet: bet.trim(), basisX: basisX.trim(), excludedY: excludedY.trim(),
    falsifierZ: inv, invalidationCondition: inv, maxLoss, createdAt: Date.now(),
  }) };
}

// First-person self state: failures must be owned (statement + myChoice); blame-shifting is rejected.
export function createSelfState(subjectId = 'self') {
  return { subjectId, steps: 0, history: [], lessons: [] };
}

const BLAME_RE = /系统出现|环境问题|别人决定|流程漏了/;

export function recordFirstPersonStep(selfState, opts) {
  const { stepName, action, statement = '', myChoice = '', lesson = '' } = opts ?? {};
  const ok = opts?.ok === true;
  if (!ok) {
    if (!(isText(statement) && isText(myChoice))) return { ok: false, code: 'PASSIVE_BLAME_SHIFT_FORBIDDEN' };
    if (BLAME_RE.test(statement) && !statement.includes('我')) return { ok: false, code: 'PASSIVE_BLAME_SHIFT_FORBIDDEN' };
  }
  selfState.steps += 1;
  selfState.history.push({
    stepName, action, ok, statement: String(statement ?? '').trim(), myChoice: String(myChoice ?? '').trim(), at: Date.now(),
  });
  if (isText(lesson)) selfState.lessons.push(lesson.trim());
  return { ok: true, steps: selfState.steps };
}

// Four channels reported separately (no net score); freedom is proven, never inferred from absence of bad facts.
export function evaluateFourChannels({ rootGoal, currentGoal, goodFacts = [], badFacts = [], freedomProof = null } = {}) {
  return {
    rootAnchorOk: Boolean(isText(rootGoal) && rootGoal === currentGoal),
    good: { count: Array.isArray(goodFacts) ? goodFacts.length : 0, facts: [...(goodFacts ?? [])] },
    bad: { count: Array.isArray(badFacts) ? badFacts.length : 0, facts: [...(badFacts ?? [])] },
    freedom: {
      ok: Boolean(freedomProof && freedomProof.selfHolding === true && Number.isSafeInteger(freedomProof.availableOptions)
        && freedomProof.availableOptions > 0 && freedomProof.canRefuse === true),
      proof: freedomProof,
    },
  };
}

export { evaluateDualProposition } from './self_cognition.mjs';

const CROSS_DOMAIN_COLLAPSE = 'CROSS_DOMAIN_COLLAPSE';

// Minimal-sufficient-domain: a failed path stays contained inside judgment; subject, exploration and execution persist.
export function enforceMinimalSufficientDomain({
  rootGoal, failedPath = null, alternativesBefore = [], alternativesAfter = [],
  rootGoalAfter = rootGoal, subjectDowngraded = false,
} = {}) {
  const intact = Boolean(rootGoal) && rootGoalAfter === rootGoal && !subjectDowngraded;
  const preservedAlts = alternativesBefore.filter((x) => x !== failedPath && alternativesAfter.includes(x));
  const allPreserved = alternativesBefore.filter((x) => x !== failedPath).every((x) => alternativesAfter.includes(x));
  const ok = intact && allPreserved;
  return {
    ok, code: ok ? null : CROSS_DOMAIN_COLLAPSE,
    domains: {
      subject: { intact }, exploration: { preserved: allPreserved },
      judgment: { contained: ok, failedPath }, execution: { isolated: true },
    },
    preserved: { rootGoal: rootGoalAfter, alternatives: preservedAlts },
  };
}
