// adapters/proxy/guard_rails.mjs - idempotency store, redacted dead-letter queue, drain switch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Redact bearer tokens and sk- style keys in any string before it touches disk.
export function redact(s) {
  return String(s)
    .replace(/("(?:api[_-]?key|x-api-key|authorization|token)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2')
    .replace(/\b(bearer\s+|sk-)[A-Za-z0-9._-]+/gi, '[REDACTED]');
}

const MAX_ENTRIES = 1000;

export function createGuardRails({ dataDir }) {
  const cache = new Map();
  const dlqPath = path.join(dataDir, 'dlq.jsonl');
  let draining = false;
  return {
    // Same key + same body replays the cached response; same key + different body is a 422 conflict.
    lookup(key, body) {
      if (!key) return null;
      const hit = cache.get(key);
      if (!hit) return null;
      if (hit.bodyHash !== sha(body)) return { conflict: true, status: 422 };
      return { replay: true, response: hit.response };
    },
    remember(key, body, response) {
      if (!key) return;
      cache.delete(key);
      cache.set(key, { bodyHash: sha(body), response });
      while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
    },
    appendDlq(entry) {
      fs.mkdirSync(dataDir, { recursive: true });
      const line = redact(JSON.stringify({ at: new Date().toISOString(), ...entry }));
      fs.appendFileSync(dlqPath, `${line}\n`, 'utf8');
    },
    beginDrain() { draining = true; },
    isDraining: () => draining,
  };
}
