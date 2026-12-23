// runtime/live_gate_probe.mjs - Real, lightweight, zero-subprocess static invariant check for live NewType v3.
// Replaces hardcoded gatesPassed=true in ladder & brief snapshots with honest on-disk verification:
//   - Scans kernel/, dims/, runtime/, adapters/ for line-width <= 140, module length caps, empty catch blocks,
//     and checks core files (contracts/experience_schema.json, contracts/seeded_experiences.json, contracts/company_map.json).
// Zero external dependencies; strict <= 120L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';

const SCAN_DIRS = ['kernel', 'dims', 'runtime', 'adapters'];
const REQUIRED_CONTRACTS = [
  'contracts/product_baseline.json',
  'contracts/company_map.json',
  'contracts/experience_schema.json',
  'contracts/seeded_experiences.json',
];

function walkMjs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMjs(full, out);
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const cache = new Map();

// Cached briefly (default 5s) so frequent HTTP polls stay instant while edits invalidate quickly.
export function probeLiveGates(repoRoot, { maxAgeMs = 5000 } = {}) {
  const key = path.resolve(String(repoRoot || ''));
  const now = Date.now();
  const prev = cache.get(key);
  if (prev && now - prev.checkedAt < maxAgeMs) return prev.result;

  const violations = [];
  for (const rel of REQUIRED_CONTRACTS) {
    if (!fs.existsSync(path.join(key, rel))) violations.push(`MISSING_CONTRACT:${rel}`);
  }

  let fileCount = 0;
  for (const d of SCAN_DIRS) {
    const absDir = path.join(key, d);
    for (const file of walkMjs(absDir)) {
      fileCount += 1;
      const rel = path.relative(key, file).replace(/\\/g, '/');
      let raw = '';
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch (err) {
        violations.push(`READ_FAIL:${rel}:${String(err?.code ?? err?.message ?? err)}`);
        continue;
      }
      const lines = raw.split(/\r?\n/);
      const isFacade = rel === 'runtime/facade.mjs';
      const isAdapter = d === 'adapters';
      const cap = isFacade ? 220 : (isAdapter ? 500 : 300);
      if (lines.length > cap) violations.push(`LINE_CAP:${rel}:${lines.length}>${cap}`);
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].length > 140) {
          violations.push(`COL_CAP:${rel}:${i + 1}:${lines[i].length}>140`);
          break;
        }
      }
      if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(raw)) violations.push(`EMPTY_CATCH:${rel}`);
    }
  }

  const result = {
    ok: violations.length === 0 && fileCount >= 10,
    schema: 'newtype.live_gate_probe.v1',
    checkedAt: now,
    fileCount,
    violationCount: violations.length,
    violations: violations.slice(0, 12),
    note: '轻量实时磁盘静态扫描（行数/列宽/空catch/关键契约），替代原先硬编码 gatesPassed=true；完整三门禁仍需运行 gates/*.mjs。',
  };
  cache.set(key, { checkedAt: now, result });
  return result;
}
