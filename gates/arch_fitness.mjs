import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LAYERS = { kernel: 0, dims: 1, runtime: 2, adapters: 3 };
const violations = [];

const walk = (dir) => {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full));
    else if (ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
};

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (Object.keys(pkg.dependencies || {}).length > 0) violations.push('package.json: external dependencies forbidden');

const prodDirs = ['kernel', 'dims', 'runtime', 'adapters'];
const files = prodDirs.flatMap((d) => walk(path.join(ROOT, d)));
const graph = new Map();

for (const f of files) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  const layer = rel.split('/')[0];
  const src = fs.readFileSync(f, 'utf8');
  const lines = src.split(/\r?\n/);
  const maxLines = rel === 'runtime/facade.mjs' ? 220 : layer === 'adapters' ? 500 : 300;
  if (lines.length > maxLines) violations.push(`${rel}: ${lines.length}L > ${maxLines}L`);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > 140) violations.push(`${rel}:${i + 1}: line width ${lines[i].length} > 140`);
  }
  if (src.includes(".split('\\n')") || src.includes('.split("\\n")')) violations.push(`${rel}: forbidden .split('\\n')`);
  if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src)) violations.push(`${rel}: empty catch block`);
  if (layer === 'adapters' && /from\s+['"]node:sqlite['"]/.test(src)) {
    violations.push(`${rel}: adapters forbidden from direct node:sqlite`);
  }
  if ((layer === 'kernel' || layer === 'dims') && /\/[^/\r\n]*[\u4e00-\u9fff][^/\r\n]*\//.test(src)) {
    violations.push(`${rel}: Chinese keyword regex forbidden in ${layer}/`);
  }
  if (rel !== 'runtime/registry.mjs' && /\bimport\s*\(/.test(src)) {
    violations.push(`${rel}: dynamic import() only allowed in runtime/registry.mjs`);
  }
  const deps = [];
  for (const m of src.matchAll(/import\s+[^;]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec.startsWith('node:') && !spec.startsWith('.')) {
      violations.push(`${rel}: external package import ${spec}`);
      continue;
    }
    if (spec.startsWith('.')) {
      const target = path.relative(ROOT, path.resolve(path.dirname(f), spec)).replace(/\\/g, '/');
      deps.push(target);
      const tLayer = target.split('/')[0];
      if (tLayer in LAYERS && LAYERS[tLayer] > LAYERS[layer]) {
        violations.push(`${rel}: reverse layer import -> ${target}`);
      }
      if (layer === 'adapters' && tLayer === 'kernel') {
        violations.push(`${rel}: adapters must not bypass runtime to import kernel (${target})`);
      }
    }
  }
  graph.set(rel, deps);
}

// Cycle detection via DFS
const color = new Map();
const dfs = (u) => {
  color.set(u, 1);
  for (const v of graph.get(u) || []) {
    if (color.get(v) === 1) violations.push(`cycle detected: ${u} -> ${v}`);
    else if (!color.get(v) && graph.has(v)) dfs(v);
  }
  color.set(u, 2);
};
for (const u of graph.keys()) if (!color.get(u)) dfs(u);

// Cold-boot smoke check: instantiate the runtime facade against a throwaway data dir
let bootDir = null;
try {
  bootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-boot-'));
  const keyConfig = { keyId: 'k-boot', secret: 'boot-secret-0123456789abcdef', scopes: ['read', 'write'] };
  const facade = createRuntimeFacade({ dataDir: bootDir, keyConfig, repoRoot: ROOT });
  try { facade.close(); } catch (err) { violations.push(`cold boot close: ${err.message}`); }
} catch (err) {
  violations.push(`cold boot: ${err.message}`);
} finally {
  if (bootDir) fs.rmSync(bootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

if (violations.length) {
  console.error('ARCH_FITNESS_FAIL:\n' + violations.join('\n'));
  process.exit(1);
}
console.log(`ARCH_FITNESS_PASS files=${files.length} coldBoot=ok`);
