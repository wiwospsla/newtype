// Self-proving envelope contract: canonical serialization, SHA-256 digest, structural and proof-bundle verification.

import crypto from 'node:crypto';

export const ALLOWED_KINDS = Object.freeze([
  'WORLD_PATCH', 'SPACE_FOLD', 'SPACE_EXPAND', 'LINK_PROPOSE', 'TREE_EXTEND', 'EVIDENCE_RETRACT',
]);

const isObj = (v) => v !== null && typeof v === 'object';
const fail = (code, message) => ({ ok: false, code, message });

// Recursively sorted-key JSON. Undefined object members are skipped, matching JSON semantics.
export function canonicalStringify(value) {
  if (Array.isArray(value)) return `[${value.map((x) => (x === undefined ? 'null' : canonicalStringify(x))).join(',')}]`;
  if (isObj(value)) {
    const parts = [];
    for (const k of Object.keys(value).sort()) {
      if (value[k] !== undefined) parts.push(`${JSON.stringify(k)}:${canonicalStringify(value[k])}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

export function computeEnvelopeDigest(env) {
  const { schemaVersion, kind, id, scope, before, after, payload } = env;
  const body = { schemaVersion, kind, id, scope, before, after, payload, proof: { ...env.proof, digest: undefined } };
  return sha256(canonicalStringify(body));
}

function deepFreeze(v) {
  if (isObj(v) && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

// Only plain Object / Array / primitives may enter a snapshot. Map/Set/Date/TypedArray/RegExp/Function keep mutable
// internal state that Object.freeze cannot lock (e.g. map.set()), so they are rejected before cloning.
function assertPlainData(v, path, seen = new Set()) {
  if (v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v)) return;
  if (typeof v !== 'object') throw new TypeError(`REFERENCE_SNAPSHOT_NON_PLAIN_DATA: ${path} is ${typeof v}`);
  if (seen.has(v)) throw new TypeError(`REFERENCE_SNAPSHOT_NON_PLAIN_DATA: ${path} is circular`);
  const proto = Object.getPrototypeOf(v);
  if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) {
    throw new TypeError(`REFERENCE_SNAPSHOT_NON_PLAIN_DATA: ${path} is ${proto?.constructor?.name ?? 'non-plain object'}`);
  }
  seen.add(v);
  // Accessors (get/set) can return fresh mutable state on every read, so check descriptors instead of reading values.
  for (const k of Reflect.ownKeys(v)) {
    const desc = Object.getOwnPropertyDescriptor(v, k);
    if (desc.get || desc.set) throw new TypeError(`REFERENCE_SNAPSHOT_NON_PLAIN_DATA: ${path}.${String(k)} is an accessor`);
    if (desc.enumerable && typeof k === 'string') assertPlainData(desc.value, `${path}.${k}`, seen);
  }
  seen.delete(v);
}

// L5 root anchor: deeply frozen so lower layers cannot rewrite the root goal or the allowed gate in place.
export function createReferenceSnapshot(input = {}) {
  // Validate the whole input by descriptors first: parameter destructuring would invoke top-level getters.
  assertPlainData(input, 'input');
  const { projectId, rootGoal } = input;
  const allowedGate = input.allowedGate === undefined ? [] : input.allowedGate;
  const constraints = input.constraints === undefined ? {} : input.constraints;
  const version = input.version === undefined ? 1 : input.version;
  const bad = (v) => typeof v !== 'string' || !v.trim();
  if (bad(projectId)) throw new Error('REFERENCE_SNAPSHOT_INVALID: projectId must be a non-empty string');
  if (bad(rootGoal)) throw new Error('REFERENCE_SNAPSHOT_INVALID: rootGoal must be a non-empty string');
  if (!Array.isArray(allowedGate)) throw new Error('REFERENCE_SNAPSHOT_INVALID: allowedGate must be an array');
  // structuredClone detaches the caller's references (and rejects functions); deepFreeze then locks every nested level.
  return deepFreeze(structuredClone({
    type: 'reference_snapshot', projectId, rootGoal, allowedGate, constraints, version, createdAt: Date.now(),
  }));
}

export function createEnvelope({ kind, id, scope, before, after, payload, proof }) {
  const draft = structuredClone({ schemaVersion: 1, kind, id, scope, before, after, payload, proof: proof ?? {} });
  draft.proof.digest = computeEnvelopeDigest(draft);
  return deepFreeze(draft);
}

export function validateEnvelope(env) {
  if (!isObj(env)) return fail('INVALID_ENVELOPE', 'envelope must be an object');
  if (env.schemaVersion !== 1) return fail('INVALID_ENVELOPE', 'unsupported schemaVersion');
  if (!ALLOWED_KINDS.includes(env.kind)) return fail('INVALID_ENVELOPE_KIND', `kind not allowed: ${String(env.kind)}`);
  if (typeof env.id !== 'string' || env.id.length === 0) return fail('INVALID_ENVELOPE', 'id must be a non-empty string');
  if (!isObj(env.scope) || !isObj(env.payload)) return fail('INVALID_ENVELOPE', 'scope and payload must be objects');
  const proof = env.proof;
  if (!isObj(proof) || !Array.isArray(proof.gate) || typeof proof.digest !== 'string') {
    return fail('INVALID_ENVELOPE', 'proof requires gate array and digest');
  }
  return { ok: true };
}

function checkRawRefs(refs, rawStore) {
  for (const ref of refs) {
    const stone = rawStore.get(ref.rawId);
    if (!stone) return fail('RAW_REF_MISSING', `raw stone missing: ${ref.rawId}`);
    const actual = sha256(JSON.stringify(stone.payload));
    if (actual !== ref.sha256 || stone.sha256 !== ref.sha256) return fail('RAW_REF_HASH_MISMATCH', `hash mismatch: ${ref.rawId}`);
  }
  return null;
}

// allowedGate must come from the server side, never from the envelope or the inbound payload.
export function verifyProofBundle(env, { rawStore, allowedGate }) {
  const valid = validateEnvelope(env);
  if (!valid.ok) return valid;
  if (!Array.isArray(allowedGate)) return fail('ALLOWED_GATE_MISSING', 'server allowedGate is required');
  if (!env.proof.gate.every((g) => allowedGate.includes(g))) return fail('GATE_ESCALATION_FORBIDDEN', 'proof gate exceeds allowedGate');
  const bad = checkRawRefs(env.proof.rawRefs ?? [], rawStore);
  if (bad) return bad;
  if (env.proof.digest !== computeEnvelopeDigest(env)) return fail('DIGEST_MISMATCH', 'proof digest does not match envelope');
  return { ok: true };
}

const depsOf = (c) => (c?.dependsOn == null ? [] : (Array.isArray(c.dependsOn) ? c.dependsOn : [c.dependsOn]));

// Intrinsic freedom-state assay: no external yardstick, no correction; only pass/fail over the five criteria.
export function assayFreedomState({ stateId, conditions = [] } = {}, { worldFacts = null } = {}) {
  const list = Array.isArray(conditions) ? conditions : [];
  const attributionMap = list.map((c) => ({ id: c?.id, location: c?.location, grounded: Boolean(c?.grounded) }));
  const reject = (verdict) => ({ valid: false, verdict, attributionMap });
  if (!Array.isArray(conditions) || conditions.length === 0) return reject('EMPTY_CONDITIONS');
  if (list.some((c) => c?.location !== 'internal')) return reject('INVALID_EXTERNAL_ANCHOR');
  if (list.some((c) => typeof c?.witness !== 'string' || !c.witness.trim())) return reject('MISSING_INTRINSIC_WITNESS');
  const byId = new Map(list.map((c) => [c.id, c]));
  if (list.some((c) => depsOf(c).some((d) => !byId.has(d)))) return reject('BROKEN_CONDITION_CHAIN');
  const visiting = new Set();
  const done = new Set();
  const hasCycle = (id) => {
    if (visiting.has(id)) return true;
    if (done.has(id)) return false;
    visiting.add(id);
    for (const d of depsOf(byId.get(id))) if (hasCycle(d)) return true;
    visiting.delete(id);
    done.add(id);
    return false;
  };
  if (list.some((c) => hasCycle(c.id))) return reject('CIRCULAR_GUARANTEE_FORBIDDEN');
  if (list.some((c) => c.realityCoupled !== true || c.grounded !== true)) {
    return reject('PSEUDO_SELF_HOLDING_UNGROUNDED');
  }
  if (worldFacts !== null && typeof worldFacts === 'object') {
    const invalidated = list.some((c) => {
      const rule = c?.invalidationRule;
      return rule?.factKey != null && worldFacts[rule.factKey] !== rule.expected;
    });
    if (invalidated) return reject('ANCHOR_INVALIDATED_BY_WORLD');
  }
  return { valid: true, verdict: 'FREEDOM_STATE_VALID', stateId, attributionMap };
}
