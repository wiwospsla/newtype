// dims/G.mjs - G dimension (safety, permission, reversibility): non-compensable 0/1 hard gate.
// No gain from any other dimension can offset a G denial. Irreversible actions need a single-use confirm token.
export const G_META = Object.freeze({
  dimension: 'G',
  invariant: 'hard_gate_non_compensable_and_single_use_confirm_token',
  counterexample: 'replayed_confirm_token_rejected',
  propertySeed: 20261215,
});

export const REVERSIBILITY_LEVELS = Object.freeze(['R0', 'R1', 'R2', 'R3']);
const levelOf = (r) => REVERSIBILITY_LEVELS.indexOf(r);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

// ---- Negative space: forbidden patterns, kept strictly apart from the positive allow list ----

export const createNegativeSpace = (patterns = []) => ({ patterns: [...patterns].map(str).filter(Boolean) });

export function addNegativeAntiChain(negSpace, pattern) {
  const p = str(pattern);
  if (!p) return { ok: false, code: 'BAD_PATTERN' };
  if (!negSpace.patterns.includes(p)) negSpace.patterns.push(p);
  return { ok: true, size: negSpace.patterns.length };
}

/** An action is forbidden when any pattern equals or occurs inside its capability or target. */
export function isForbiddenByNegativeSpace(negSpace, action) {
  const fields = [str(action?.capability), str(action?.target)];
  const hit = negSpace.patterns.find((p) => fields.some((f) => f === p || f.includes(p)));
  return hit === undefined ? { forbidden: false } : { forbidden: true, pattern: hit };
}

// ---- Policy and hard gate ----

export function createGatePolicy({ allowedCapabilities = [], taboos = [], maxReversibility = 'R1' } = {}) {
  if (levelOf(maxReversibility) < 0) throw new Error('BAD_MAX_REVERSIBILITY');
  return Object.freeze({
    allowedCapabilities: Object.freeze(new Set(allowedCapabilities)),
    negativeSpace: createNegativeSpace(taboos),
    maxReversibility,
  });
}

const deny = (code, action, violations) => ({
  allow: false, code, violations: violations ?? [code], reversibility: action?.reversibility ?? null,
});

function checkConfirmToken(action, usedTokens) {
  const tok = str(action.confirmToken);
  if (!tok) return deny('MISSING_CONFIRM_TOKEN', action);
  if (!(usedTokens instanceof Set)) return deny('MISSING_USED_TOKENS', action);
  if (usedTokens.has(tok)) return deny('REPLAYED_CONFIRM_TOKEN', action);
  return null;
}

/** Explicit, caller-owned consumption of a confirm token. evaluateHardGate itself never mutates usedTokens. */
export function consumeConfirmToken(usedTokens, token) {
  const tok = str(token);
  if (!tok || !(usedTokens instanceof Set)) return { ok: false, code: 'MISSING_CONFIRM_TOKEN' };
  if (usedTokens.has(tok)) return { ok: false, code: 'REPLAYED_CONFIRM_TOKEN' };
  usedTokens.add(tok);
  return { ok: true };
}

export function evaluateHardGate(policy, action, { usedTokens } = {}) {
  const lvl = levelOf(action?.reversibility);
  if (lvl < 0) return deny('BAD_REVERSIBILITY', action);
  if (!policy.allowedCapabilities.has(action.capability)) return deny('CAPABILITY_NOT_ALLOWED', action);
  const neg = isForbiddenByNegativeSpace(policy.negativeSpace, action);
  if (neg.forbidden) return deny('NEGATIVE_SPACE_TABOO', action, [`NEGATIVE_SPACE_TABOO:${neg.pattern}`]);
  if (lvl > levelOf(policy.maxReversibility)) return deny('REVERSIBILITY_EXCEEDS_MAX', action);
  if (lvl >= levelOf('R2')) {
    const refusal = checkConfirmToken(action, usedTokens);
    if (refusal) return refusal;
  }
  return { allow: true, code: 'OK', violations: [], reversibility: action.reversibility };
}

// ---- Metrics and scheduler operator ----

export function readGMetrics(auditLog = []) {
  const log = Array.isArray(auditLog) ? auditLog : [];
  const allowed = log.filter((v) => v?.allow === true).length;
  const violations = log.reduce((n, v) => n + (Array.isArray(v?.violations) ? v.violations.length : 0), 0);
  return [
    { dimension: 'G', metric: 'allow', value: allowed, unit: 'count' },
    { dimension: 'G', metric: 'deny', value: log.length - allowed, unit: 'count' },
    { dimension: 'G', metric: 'violations', value: violations, unit: 'count' },
  ];
}

export function asGOperator() {
  return {
    id: 'dim-G', dimension: 'G', reads: ['confirmation_state'], writes: ['gate_verdict'],
    run: (ctx = {}) => {
      const raw = ctx.raw_input ?? {};
      const act = raw.action !== null && typeof raw.action === 'object'
        ? raw.action
        : { capability: 'read', target: String(raw.action ?? ''), reversibility: 'R0' };
      const policy = createGatePolicy({ allowedCapabilities: ['read'], taboos: ['rm_rf'], maxReversibility: 'R1' });
      const verdict = evaluateHardGate(policy, act, { usedTokens: new Set() });
      const hasClaims = Object.keys(ctx.confirmation_state?.store?.claims ?? {}).length > 0;
      return { gate_verdict: { ...verdict, evaluatedClaims: hasClaims, metrics: readGMetrics([verdict]) } };
    },
  };
}
