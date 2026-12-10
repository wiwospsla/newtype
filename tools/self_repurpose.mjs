// tools/self_repurpose.mjs — 极薄自我部件清单 + 一键派生新软件（零依赖，复用 safe_io / hierarchical_governor / feature_catalog）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteFault } from '../core/safe_io.mjs';
import { createHierarchicalGovernor } from '../cage-app/hierarchical_governor.mjs';
import { getFullFeatureTree } from '../cage-app/feature_catalog.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN = [['core', 'core'], ['cage-app', 'cageApp'], ['tools', 'tools']];

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return noteFault(`self_repurpose.read:${file}`, e, ''); }
}
function listMjs(dir) {
  try { return fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort(); } catch (e) { return noteFault(`self_repurpose.ls:${dir}`, e, []); }
}
function extractExports(src) {
  const out = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) { const name = part.trim().split(/\s+as\s+/).pop(); if (name) out.add(name); }
  }
  if (/^export\s+default\b/m.test(src)) out.add('default');
  return [...out];
}
function extractImports(src) {
  const out = new Set();
  for (const m of src.matchAll(/^\s*import\s+(?:[^'"\n]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) out.add(m[1]);
  return [...out];
}

export function buildSelfManifest({ rootDir = DEFAULT_ROOT, dataDir = path.join(rootDir, 'data') } = {}) {
  const root = path.resolve(rootDir);
  const components = [];
  const counts = { core: 0, cageApp: 0, tools: 0, endpoints: 0 };
  for (const [dir, key] of SCAN) {
    for (const name of listMjs(path.join(root, dir))) {
      const src = readText(path.join(root, dir, name));
      counts[key] += 1;
      components.push({ id: `${dir}/${name.replace(/\.mjs$/, '')}`, file: `${dir}/${name}`, layer: dir === 'core' ? 'core' : key, lines: src.split(/\r?\n/).length, exports: extractExports(src), imports: extractImports(src), reusableStandalone: dir === 'core' });
    }
  }
  const tree = getFullFeatureTree();
  counts.endpoints = tree.items.length;
  const gov = createHierarchicalGovernor({ rootDir: root, dataDir }).buildProjectTree();
  const layers = gov.layers.map((l) => ({ id: l.id, name: l.name, status: l.status, issueCount: l.issueCount }));
  return { ok: true, generatedAt: new Date().toISOString(), counts, layers, endpoints: tree.items.map((i) => ({ id: i.id, method: i.method, path: i.path })), components };
}

export function repurposeToApp({ rootDir = DEFAULT_ROOT, targetDir, appName = 'derived-app', selectedCores = [], cartridge = null } = {}) {
  if (!targetDir) return { ok: false, error: 'MISSING_TARGET_DIR' };
  const root = path.resolve(rootDir); const target = path.resolve(targetDir);
  if (target === root || target.startsWith(root + path.sep)) return { ok: false, error: 'TARGET_INSIDE_ROOT' };
  if (fs.existsSync(target) && fs.readdirSync(target).length) return { ok: false, error: 'TARGET_NOT_EMPTY' };
  const safeName = String(appName).replace(/[^\w.-]/g, '-');
  const cores = [...new Set(selectedCores.map((c) => String(c).replace(/\.mjs$/, '')))];
  for (const c of cores) {
    if (!/^[\w-]+$/.test(c)) return { ok: false, error: 'BAD_CORE_NAME', core: c };
    const src = readText(path.join(root, 'core', `${c}.mjs`));
    if (!src) return { ok: false, error: 'CORE_NOT_FOUND', core: c };
    if (extractImports(src).some((s) => s.startsWith('.') || s.startsWith('/'))) return { ok: false, error: 'CORE_NOT_STANDALONE', core: c };
  }
  fs.mkdirSync(path.join(target, 'core'), { recursive: true });
  for (const c of cores) fs.copyFileSync(path.join(root, 'core', `${c}.mjs`), path.join(target, 'core', `${c}.mjs`));
  const hasCartridge = !!cartridge;
  if (hasCartridge) fs.writeFileSync(path.join(target, 'cartridge.json'), JSON.stringify(cartridge, null, 2));
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: safeName, version: '0.1.0', type: 'module', license: 'MIT', main: 'index.mjs', dependencies: {} }, null, 2));
  const lines = [`// ${safeName} — 由 NewType tools/self_repurpose.mjs 派生（零依赖）`, "import fs from 'node:fs';", "import path from 'node:path';", "import { fileURLToPath } from 'node:url';"];
  cores.forEach((c, i) => lines.push(`import * as core${i} from './core/${c}.mjs';`));
  lines.push("const here = path.dirname(fileURLToPath(import.meta.url));", "const cartFile = path.join(here, 'cartridge.json');", 'const cartridge = fs.existsSync(cartFile) ? JSON.parse(fs.readFileSync(cartFile, \'utf8\')) : null;',
    `const cores = {${cores.map((c, i) => ` ${JSON.stringify(c)}: Object.keys(core${i})`).join(',')} };`,
    `console.log(JSON.stringify({ app: ${JSON.stringify(safeName)}, cartridge: cartridge?.name ?? null, cores }));`);
  fs.writeFileSync(path.join(target, 'index.mjs'), lines.join('\n') + '\n');
  return { ok: true, targetDir: target, appName: safeName, copiedCores: cores, hasCartridge, entryFile: path.join(target, 'index.mjs') };
}
