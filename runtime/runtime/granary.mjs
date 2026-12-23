// runtime/granary.mjs - ever-normal granary: bounded, persistent, reusable good-patch reserve per body.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256 = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const SAFE_NAME = /^[\w.-]+$/;

export function createGranary({ dataDir, cap = 8 }) {
  const dir = path.join(dataDir, 'granary');
  // Collision-free file name: plain name only when the bodyId is already filename-safe (identity mapping),
  // otherwise append a short content hash of the raw bodyId so distinct ids never share a file.
  const fileOf = (bodyId) => {
    const raw = String(bodyId);
    if (SAFE_NAME.test(raw)) return path.join(dir, `${raw}.jsonl`);
    const slug = raw.replace(/[^\w.-]/g, '_');
    const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
    return path.join(dir, `${slug}_${digest}.jsonl`);
  };

  // Always re-read the disk so concurrent instances never overwrite each other with a stale cache.
  const load = (bodyId) => {
    const file = fileOf(bodyId);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
    let parsed;
    try {
      parsed = lines.map((l) => JSON.parse(l));
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('GRANARY_STORE_CORRUPT: ' + err.message);
      throw err;
    }
    return parsed.filter((e) => e && e.bodyId === bodyId).slice(-cap);
  };

  function store({ bodyId, kind = 'patch', payload }) {
    const entries = load(bodyId);
    const entry = { bodyId, kind, sha: sha256(payload), payload, at: Date.now() };
    entries.push(entry);
    while (entries.length > cap) entries.shift();
    fs.mkdirSync(dir, { recursive: true });
    const file = fileOf(bodyId);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(tmp, file);
    return { ok: true, sha: entry.sha, size: entries.length };
  }

  function draw(bodyId, kind = null) {
    const hits = load(bodyId).filter((e) => e.bodyId === bodyId && (kind === null || e.kind === kind));
    if (hits.length === 0) return { ok: false, code: 'GRANARY_EMPTY' };
    return { ok: true, entry: hits[hits.length - 1] };
  }

  const size = (bodyId) => load(bodyId).length;
  const emptyCheck = (bodyId) => {
    const n = size(bodyId);
    return { empty: n < 1, size: n };
  };
  return { store, draw, size, emptyCheck };
}
