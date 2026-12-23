// Contract check: required keys present and non-empty, declared types matched, schema version matched.
const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.length === 0);

export function checkContract(schema, payload) {
  const { required = [], types = {}, version = 1 } = schema ?? {};
  const body = payload !== null && typeof payload === 'object' ? payload : {};
  const missing = required.filter((k) => isEmpty(body[k]));
  const invalid = Object.entries(types)
    .filter(([k, t]) => body[k] !== undefined && typeOf(body[k]) !== t)
    .map(([k]) => k);
  if (body.version !== undefined && body.version !== version) invalid.push('version');
  if (missing.length > 0 || invalid.length > 0) return { ok: false, code: 'CONTRACT_VIOLATION', missing, invalid };
  return { ok: true };
}
