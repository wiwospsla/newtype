// Axiom one: pluggable codec boundary, inbound forgery rejection, outbound recursive gate, immutable raw store.

import crypto from 'node:crypto';

const FORGED_KEYS = ['verified', 'authority', 'gate', 'gateAllow'];
const isObj = (v) => v !== null && typeof v === 'object';
const fail = (code, message) => ({ ok: false, code, message });
const sha256 = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

function hasKey(value, keys) {
  if (Array.isArray(value)) return value.some((x) => hasKey(x, keys));
  if (!isObj(value)) return false;
  return Object.keys(value).some((k) => keys.includes(k) || hasKey(value[k], keys));
}

export function decodeInbound(raw, codec) {
  let payload;
  try {
    payload = codec.decode(raw);
  } catch (err) {
    return fail('DECODE_FAILED', String(err?.message ?? err));
  }
  if (hasKey(payload, FORGED_KEYS)) return fail('FORGED_GATE_FIELD', 'inbound payload carries gate fields');
  return { ok: true, payload };
}

export function enforceOutboundGate(payload, { forbiddenKeys = [] } = {}) {
  if (Array.isArray(payload)) return payload.map((x) => enforceOutboundGate(x, { forbiddenKeys }));
  if (!isObj(payload)) return payload;
  const out = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!forbiddenKeys.includes(k)) out[k] = enforceOutboundGate(v, { forbiddenKeys });
  }
  return out;
}

// Collect every forbidden key name and every value that was attached to a forbidden key in the source.
function collectForbiddenValues(value, keys, acc = []) {
  if (Array.isArray(value)) {
    for (const x of value) collectForbiddenValues(x, keys, acc);
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (keys.includes(k) && typeof v === 'string' && v.length > 0) acc.push(v);
      collectForbiddenValues(v, keys, acc);
    }
  }
  return acc;
}

function leaksInString(text, keys, values) {
  return keys.some((k) => text.includes(k)) || values.some((v) => text.includes(v));
}

function encodedViolates(encoded, keys, values) {
  if (typeof encoded === 'string') return leaksInString(encoded, keys, values);
  if (Array.isArray(encoded)) return encoded.some((x) => encodedViolates(x, keys, values));
  if (!isObj(encoded)) return false;
  return Object.entries(encoded).some(([k, v]) => keys.includes(k) || encodedViolates(v, keys, values));
}

export function encodeOutbound(payload, codec, policy = {}) {
  const keys = policy.forbiddenKeys ?? [];
  const values = collectForbiddenValues(payload, keys);
  const gated = enforceOutboundGate(payload, { forbiddenKeys: keys });
  const encoded = codec.encode(gated);
  if (encodedViolates(encoded, keys, values)) return fail('OUTBOUND_GATE_VIOLATION', 'codec output leaks forbidden data');
  return { ok: true, encoded };
}

function deepFreeze(v) {
  if (isObj(v)) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

export const createRawStore = () => new Map();

export function putRawStone(store, rawId, payload, version) {
  const frozen = deepFreeze(JSON.parse(JSON.stringify(payload)));
  const digest = sha256(frozen);
  store.set(rawId, { payload: frozen, sha256: digest, version });
  return { rawId, sha256: digest, version };
}

export function foldSpace(space, rawStore) {
  const { children, rawPayload, ...rest } = space;
  const folded = { ...rest };
  if (space.rawRef && !rawStore.has(space.rawRef.rawId)) {
    return { ...folded, folded: true, children: [], danglingRef: true };
  }
  folded.folded = true;
  folded.children = (children ?? []).map((c) => foldSpace(c, rawStore));
  return folded;
}

export function expandSpace(folded, rawStore) {
  const ref = folded.rawRef;
  if (!ref || folded.danglingRef) return fail('DANGLING_OR_CORRUPT_RAW_REF', `bad ref on ${folded.spaceId}`);
  const stone = rawStore.get(ref.rawId);
  if (!stone || sha256(stone.payload) !== ref.sha256) {
    return fail('DANGLING_OR_CORRUPT_RAW_REF', `missing or corrupt raw ${ref.rawId}`);
  }
  const { folded: _f, children, danglingRef: _d, ...rest } = folded;
  const kids = [];
  for (const c of children ?? []) {
    const r = expandSpace(c, rawStore);
    if (!r.ok) return r;
    kids.push(r.space);
  }
  return { ok: true, space: { ...rest, rawPayload: JSON.parse(JSON.stringify(stone.payload)), children: kids } };
}
