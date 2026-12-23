// dims/C.mjs - C dimension (confirmation and horizon): bitemporal ATMS, horizon split, entropy and Brier score.
// Zero dependencies. Unknown stays explicit: missing inputs yield unmeasurable metrics, never a silent zero.
export const C_META = Object.freeze({
  dimension: 'C',
  invariant: 'bitemporal_atms_and_horizon_conservation',
  counterexample: 'invalid_visible_key_and_missing_bitemporal_coord',
  propertySeed: 20261215,
});

const str = (v) => String(v ?? '').trim();
const isActive = (c) => Boolean(c) && c.validTo === null;
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shaped = (s) => isRec(s) && isRec(s.claims) && isRec(s.active);

export const createConfirmationStore = () => ({ claims: {}, active: {} });

const cleanGroups = (groups) => (Array.isArray(groups)
  ? groups.filter(Array.isArray).map((g) => g.map(str).filter(Boolean)).filter((g) => g.length)
  : []);

function supersede(store, scope, claim, t) {
  const old = store.active[scope];
  if (!isActive(old) || old.claim === claim) return [];
  Object.assign(old, { validTo: t, retractedAt: t });
  delete store.active[scope];
  return [old.id];
}

export function assertClaim(store, input = {}) {
  const { id, claim, scope, validFrom, validTo, verbatimRef, derivedFrom = [], supportGroups, now } = input;
  if (!str(verbatimRef)) return { ok: false, code: 'MISSING_VERBATIM_REF' };
  if (!str(id) || !str(claim) || !str(scope)) return { ok: false, code: 'MISSING_FIELDS' };
  if (validTo != null && validFrom != null && validTo < validFrom) throw new Error('INVALID_TIME_RANGE');
  if (!shaped(store)) return { ok: false, code: 'INVALID_STORE' };
  if (Object.hasOwn(store.claims, id)) return { ok: false, code: 'DUPLICATE_ID' };
  if (isActive(store.active[scope]) && store.active[scope].claim === claim) return { ok: false, code: 'SAME_CLAIM_ACTIVE' };
  const t = now ?? validFrom ?? 0;
  const superseded = supersede(store, scope, claim, t);
  const groups = cleanGroups(supportGroups);
  const entry = {
    id, claim, scope, validFrom: validFrom ?? t, validTo: validTo ?? null, recordedAt: t, verbatimRef: str(verbatimRef),
    derivedFrom: [...derivedFrom], ...(groups.length ? { supportGroups: groups } : {}),
  };
  store.claims[id] = entry;
  store.active[scope] = entry;
  return { ok: true, claim: entry, belief: entry, superseded };
}

const premisesOf = (c) => [...c.derivedFrom, ...(Array.isArray(c.supportGroups) ? c.supportGroups.flat() : [])];

/** Still supported: any derivedFrom premise is active, or at least one whole support group is active. */
function stillSupported(store, c) {
  const on = (pid) => isActive(store.claims[pid]);
  return c.derivedFrom.some(on) || (Array.isArray(c.supportGroups) && c.supportGroups.some((g) => g.every(on)));
}

export function retractClaim(store, premiseId, now) {
  const none = { retractedIds: [], preservedIds: [] };
  if (!shaped(store)) return { ok: false, code: 'INVALID_STORE', ...none };
  const root = store.claims[premiseId];
  if (!isActive(root)) return { ok: false, code: 'NOT_ACTIVE', ...none };
  const kill = (c) => {
    Object.assign(c, { validTo: now, retractedAt: now });
    if (store.active[c.scope] === c) delete store.active[c.scope];
  };
  kill(root);
  const retractedIds = [premiseId];
  const preserved = new Set();
  const queue = [premiseId];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const c of Object.values(store.claims)) {
      if (!isActive(c) || !premisesOf(c).includes(cur)) continue;
      if (stillSupported(store, c)) { preserved.add(c.id); continue; }
      kill(c);
      preserved.delete(c.id);
      retractedIds.push(c.id);
      queue.push(c.id);
    }
  }
  return { ok: true, retractedIds, preservedIds: [...preserved].filter((id) => isActive(store.claims[id])) };
}

/** Bitemporal query. A retraction recorded after recordedAt is treated as not yet known, so history stays clean. */
export function queryClaimsAt(store, { validAt, recordedAt } = {}) {
  if (!Number.isFinite(validAt) || !Number.isFinite(recordedAt)) throw new Error('MISSING_BITEMPORAL_COORD');
  if (!shaped(store)) return [];
  const effTo = (c) => (c.retractedAt != null && c.retractedAt > recordedAt ? null : c.validTo);
  return Object.values(store.claims).filter((c) => c.validFrom <= validAt
    && (effTo(c) === null || validAt < effTo(c)) && c.recordedAt <= recordedAt);
}

// ---- Dung grounded semantics (monotone least fixed point) and Wille FCA closure ----

/** Grounded labelling: accept args whose attackers are all rejected; reject args attacked by an accepted arg. */
export function computeDungGrounded({ args = [], attacks = [] } = {}) {
  const pairs = (Array.isArray(attacks) ? attacks : []).filter((p) => Array.isArray(p) && p.length === 2);
  const all = [...new Set([...(Array.isArray(args) ? args : []), ...pairs.flat()])];
  const attackers = new Map(all.map((a) => [a, []]));
  for (const [from, to] of pairs) attackers.get(to).push(from);
  const accepted = new Set();
  const rejected = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const a of all) {
      if (accepted.has(a) || rejected.has(a)) continue;
      const att = attackers.get(a);
      if (att.every((x) => rejected.has(x))) { accepted.add(a); changed = true; }
      else if (att.some((x) => accepted.has(x))) { rejected.add(a); changed = true; }
    }
  }
  const undecided = all.filter((a) => !accepted.has(a) && !rejected.has(a));
  return { accepted: [...accepted].sort(), rejected: [...rejected].sort(), undecided: undecided.sort(), promotedToFact: false };
}

/** Wille closure Y'': common attributes of all objects holding every attribute in attrSet (empty extent gives all attributes). */
export function computeFcaClosure(context, attrSet = []) {
  const attributes = Array.isArray(context?.attributes) ? context.attributes : [];
  const objects = Array.isArray(context?.objects) ? context.objects : [];
  const inc = isRec(context?.incidence) ? context.incidence : {};
  const has = (o) => (Array.isArray(inc[o]) ? inc[o] : []);
  const extent = objects.filter((o) => attrSet.every((a) => has(o).includes(a)));
  if (extent.length === 0) return [...attributes];
  return attributes.filter((a) => extent.every((o) => has(o).includes(a)));
}

// ---- Horizon: h (visible) and r = s \ h (residual), with |h| + |r| === |s| ----

export function extractHorizon(fullSet, visibleKeys) {
  if (!Array.isArray(fullSet) || !Array.isArray(visibleKeys)) return { ok: false, code: 'BAD_ARGS' };
  const all = new Set(fullSet);
  const invalidKeys = [...new Set(visibleKeys.filter((k) => !all.has(k)))];
  if (invalidKeys.length > 0) return { ok: false, code: 'INVALID_VISIBLE_KEY', invalidKeys };
  const vis = new Set(visibleKeys);
  const horizon = [...all].filter((k) => vis.has(k));
  const residual = [...all].filter((k) => !vis.has(k));
  return { ok: true, horizon, residual };
}

// ---- Entropy (bit) and Brier score ----

const validProbs = (p) => Array.isArray(p) && p.length > 0 && p.every((x) => Number.isFinite(x) && x >= 0)
  && p.reduce((a, b) => a + b, 0) > 0;

/** Shannon entropy -sum p log2 p in bits; probs are normalized. Returns null when input is invalid. */
export function computePosteriorEntropy(probs) {
  if (!validProbs(probs)) return null;
  const total = probs.reduce((a, b) => a + b, 0);
  let h = 0;
  for (const x of probs) if (x > 0) h -= (x / total) * Math.log2(x / total);
  return Math.abs(h) < 1e-12 ? 0 : h;
}

/** Mean squared error between forecast p in [0,1] and outcome o in {0,1}. Pairs are [p, o] or { p, o }. */
export function computeBrierScore(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) return null;
  let sum = 0;
  for (const pr of pairs) {
    const [p, o] = Array.isArray(pr) ? pr : [pr?.p, pr?.o];
    if (!Number.isFinite(p) || p < 0 || p > 1 || (o !== 0 && o !== 1)) return null;
    sum += (p - o) ** 2;
  }
  return sum / pairs.length;
}

export function readCMetrics(store, probs) {
  const ok = shaped(store);
  const act = ok ? Object.values(store.active) : [];
  const derived = act.filter((c) => premisesOf(c).length > 0);
  const h = computePosteriorEntropy(probs);
  const m = (metric, value, unit, extra = {}) => ({ dimension: 'C', metric, value, unit, ...extra });
  return [
    m('activeClaims', act.length, 'belief'),
    m('historicalClaims', ok ? Object.keys(store.claims).length - act.length : 0, 'item'),
    derived.length === 0
      ? m('confirmationRatio', null, 'ratio', { unmeasurable: true })
      : m('confirmationRatio', derived.filter((c) => stillSupported(store, c)).length / derived.length, 'ratio'),
    h === null ? m('posteriorEntropy', null, 'bit', { unmeasurable: true }) : m('posteriorEntropy', h, 'bit'),
  ];
}

export function computeObligationGap(obligationsB = [], provenP = []) {
  const b = Array.isArray(obligationsB) ? obligationsB : [];
  const provenIds = (Array.isArray(provenP) ? provenP : [])
    .filter((p) => p && typeof p.id === 'string' && typeof p.evidenceRef === 'string' && p.evidenceRef.trim().length > 0)
    .map((p) => p.id);
  const provenSet = new Set(provenIds);
  const missingH = b.filter((id) => !provenSet.has(id));
  return { ok: true, obligationsB: b, provenIds, missingH, done: missingH.length === 0 };
}

export function asCOperator() {
  return {
    id: 'dim-C', dimension: 'C', reads: ['existence_state'], writes: ['confirmation_state'],
    run: (ctx = {}) => {
      const store = shaped(ctx.confirmation_state?.store) ? ctx.confirmation_state.store : createConfirmationStore();
      const es = ctx.existence_state?.state;
      const events = Array.isArray(es?.events) ? es.events : [];
      for (const ev of events) {
        assertClaim(store, {
          id: `c-${ev.id}`, scope: ev.contextKey, claim: `${ev.cue}->${ev.action}->${ev.outcome}`,
          verbatimRef: ev.verbatimRef, derivedFrom: Array.isArray(ev.derivedFrom) ? ev.derivedFrom : [],
          now: Number.isFinite(ev.now) ? ev.now : 0,
        });
      }
      const retractedIds = Array.isArray(es?.retractedIds) ? es.retractedIds : [];
      for (const id of retractedIds) retractClaim(store, id, 1);
      const probs = Array.isArray(ctx.posteriorProbs) ? ctx.posteriorProbs : [0.5, 0.5];
      return { confirmation_state: { store, metrics: readCMetrics(store, probs) } };
    },
  };
}
