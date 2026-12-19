import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const OLD_ROOT = 'D:/newtype';
const OUT_DIR = 'D:/newtype_v2/contracts/inventory';
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const listFiles = (dir, ext) => fs.readdirSync(dir)
  .filter((f) => f.endsWith(ext))
  .sort()
  .map((f) => {
    const full = path.join(dir, f);
    return {
      id: `${path.basename(dir)}/${f}`,
      sourcePath: full.replace(/\\/g, '/'),
      sha256: sha256File(full),
    };
  });

const core91 = listFiles(path.join(OLD_ROOT, 'core'), '.mjs');
const app99 = listFiles(path.join(OLD_ROOT, 'cage-app'), '.mjs');
const pages10 = listFiles(path.join(OLD_ROOT, 'cage-app'), '.html');

const mcpSrc = fs.readFileSync(path.join(OLD_ROOT, 'tools/mcp_server.mjs'), 'utf8');
const mcpSha = sha256File(path.join(OLD_ROOT, 'tools/mcp_server.mjs'));
const mcpNames = [...mcpSrc.matchAll(/name:\s*['"]([a-zA-Z0-9_-]+)['"]\s*,\s*description:/g)].map((m) => m[1]);
const mcp26 = [...new Set(mcpNames)].sort().map((name) => ({
  id: `mcp/${name}`,
  sourcePath: `${OLD_ROOT}/tools/mcp_server.mjs#${name}`,
  sha256: mcpSha,
}));

const frozen = {
  schema: 'NT-V2-INVENTORY-BASELINE-1.0',
  generatedAt: new Date().toISOString(),
  oldRoot: OLD_ROOT,
  counts: { core: core91.length, app: app99.length, mcp: mcp26.length, pages: pages10.length },
  core91,
  app99,
  mcp26,
  pages10,
};
fs.writeFileSync(path.join(OUT_DIR, 'old_baseline_frozen.json'), JSON.stringify(frozen, null, 2), 'utf8');

// Build initial 100% mapped/deferred inventory ledgers (zero dropped without signature)
const toLedger = (items, targetFn, milestone, accPrefix) => items.map((it, i) => ({
  id: it.id,
  sourcePath: it.sourcePath,
  sha256: it.sha256,
  status: 'deferred',
  owner: 'newtype-v2-core',
  target: targetFn(it.id),
  acceptanceId: `${accPrefix}-${String(i + 1).padStart(3, '0')}`,
  milestone,
}));

fs.writeFileSync(path.join(OUT_DIR, 'core91.json'), JSON.stringify(toLedger(core91, () => 'dims/*', 'M1', 'M1-CORE'), null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'app99.json'), JSON.stringify(toLedger(app99, () => 'runtime/*|adapters/*', 'M4', 'M4-APP'), null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'mcp26.json'), JSON.stringify(toLedger(mcp26, () => 'adapters/mcp/*', 'M4', 'M4-MCP'), null, 2), 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'pages10.json'), JSON.stringify(toLedger(pages10, () => 'public/index.html', 'M4', 'M4-PAGE'), null, 2), 'utf8');

console.log('FROZEN_INVENTORY_WRITTEN', JSON.stringify(frozen.counts));
