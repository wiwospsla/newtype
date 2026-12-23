// NewType v3 Imperial Censorate Gate (都察院总监察门禁)
// Programmatically enforces all 6 Vetoes (六否决) & Anti-Spaghetti Inspectors from NewType_动态制度总纲_完整重写版.txt
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const prodDirs = ['kernel', 'dims', 'runtime', 'adapters'];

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

const files = prodDirs.flatMap((d) => walk(path.join(ROOT, d)));
const rels = files.map((f) => path.relative(ROOT, f).replace(/\\/g, '/'));
const srcByRel = new Map(rels.map((r, i) => [r, fs.readFileSync(files[i], 'utf8')]));
const graph = new Map();

for (let i = 0; i < files.length; i++) {
  const rel = rels[i];
  const src = srcByRel.get(rel);
  const deps = [];
  for (const m of src.matchAll(/(?:import|export)\s+[^;]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (spec.startsWith('.')) {
      deps.push(path.relative(ROOT, path.resolve(path.dirname(files[i]), spec)).replace(/\\/g, '/'));
    }
  }
  graph.set(rel, deps);
}

const findings = [];
const fail = (veto, file, detail) => findings.push({ veto, file, detail });

// VETO 1 (冒名勘合 / 实权可达性): Every prod file must be reachable from real external entrypoints
// Real boot entrypoints: adapters/http.mjs (receives facade by DI), runtime/facade.mjs, adapters/mcp/registry.mjs
const ENTRYPOINTS = ['adapters/http.mjs', 'runtime/facade.mjs', 'adapters/mcp/registry.mjs'];
const reachable = new Set();
const visit = (u) => {
  if (reachable.has(u)) return;
  reachable.add(u);
  for (const v of graph.get(u) || []) visit(v);
};
for (const ep of ENTRYPOINTS) if (graph.has(ep)) visit(ep);
for (const rel of rels) {
  if (!reachable.has(rel)) {
    fail('VETO-1-ORPHAN', rel, 'unreachable from real entrypoints (adapters/http.mjs, adapters/mcp/registry.mjs)');
  }
}

// VETO 2 (自证循环): Forbidden caller-supplied gateAllow:true bypass in production code
for (const [rel, src] of srcByRel.entries()) {
  if (/\bgateAllow\s*:\s*true\b/.test(src)) {
    fail('VETO-2-SELF-AUTH', rel, 'caller-supplied gateAllow:true bypasses independent gate verification');
  }
}

// VETO 3 (静默兜底): Forbidden silent fallbacks ('unknown' default action type, || 200 budget override, unguarded Buffer.from(content))
for (const [rel, src] of srcByRel.entries()) {
  if (/\?\?\s*['"]unknown['"]/.test(src) || /\|\|\s*['"]unknown['"]/.test(src)) {
    fail('VETO-3-SILENT-FALLBACK', rel, 'silent fallback to "unknown" hides missing required field');
  }
  if (/maxFiles[^;\n]*\|\|\s*\d+/.test(src)) {
    fail('VETO-3-SILENT-FALLBACK', rel, 'logical OR on numeric maxFiles silently overrides 0');
  }
}

// VETO 4 (账本断链): journal.mjs must implement chained event_seal on write & verification on read
const journalSrc = srcByRel.get('kernel/journal.mjs') || '';
if (!journalSrc.includes('event_seal')) {
  fail('VETO-4-UNSEALED-LEDGER', 'kernel/journal.mjs', 'missing chained event_seal persistence and read-back verification');
}

// VETO 5 (新旧并存 / 假常量陪跑): Catch hardcoded empty residual:[] in pipeline or constant fake metrics in facade providers
const pipeSrc = srcByRel.get('kernel/pipeline.mjs') || '';
if (/residual\s*:\s*\[\s*\]/.test(pipeSrc)) {
  fail('VETO-5-HARDCODED-BYPASS', 'kernel/pipeline.mjs', 'hardcoded residual:[] drops inherited history');
}
const facadeSrc = srcByRel.get('runtime/facade.mjs') || '';
if (/rawValue\s*:\s*1\b[^}]*P\s*:\s*0\.8\b/.test(facadeSrc)) {
  fail('VETO-5-FAKE-CONSTANTS', 'runtime/facade.mjs', 'hardcoded constant provider metrics (rawValue:1, P:0.8) bypass real dimension sensing');
}

// VETO 6 (治理真空 / 防上帝文件): Max fan-out guard + mandatory delivery ledger + charter existence
for (const [rel, deps] of graph.entries()) {
  if (rel !== 'runtime/facade.mjs' && rel !== 'adapters/mcp/registry.mjs' && deps.length > 8) {
    fail('VETO-6-GOD-FANOUT', rel, `excessive dependency fan-out (${deps.length} > 8) risks spaghetti hub`);
  }
}
if (!fs.existsSync(path.join(ROOT, 'NewType_动态制度总纲_完整重写版.txt'))) {
  fail('VETO-6-NO-CHARTER', 'NewType_动态制度总纲_完整重写版.txt', 'missing active constitutional charter');
}
if (!fs.existsSync(path.join(ROOT, 'DELIVERY_LEDGER.md'))) {
  fail('VETO-6-NO-DELIVERY-LEDGER', 'DELIVERY_LEDGER.md', 'missing active delivery & debt clearance ledger (交付簿与清缴单)');
}

// VETO 7 (生命周期与教训守卫): Check lifecycle_contract.json (6 modes, theories wired) & public/index.html [hidden] CSS guard
const lcPath = path.join(ROOT, 'contracts', 'lifecycle_contract.json');
if (!fs.existsSync(lcPath)) {
  fail('VETO-6-NO-LIFECYCLE', 'contracts/lifecycle_contract.json', 'missing lifecycle contract');
} else {
  const lc = JSON.parse(fs.readFileSync(lcPath, 'utf8'));
  const hasCorrect = Array.isArray(lc.modes) && lc.modes.length === 6 && lc.modes.includes('CORRECT');
  if (!hasCorrect) fail('VETO-6-MODES-DRIFT', 'contracts/lifecycle_contract.json', 'modes must contain all 6 modes incl CORRECT');
  for (const t of Array.isArray(lc.theories) ? lc.theories : []) {
    if (!t?.handler || !t?.test || t?.status !== 'wired'
      || !fs.existsSync(path.join(ROOT, t.handler)) || !fs.existsSync(path.join(ROOT, t.test))) {
      fail('VETO-6-THEORY-UNWIRED', String(t?.id || 'theory'), 'theory missing wired handler or test file');
    }
  }
}
const htmlPath = path.join(ROOT, 'public', 'index.html');
if (fs.existsSync(htmlPath)) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (/\bhidden\b/.test(html) && !/\[hidden\]\s*\{[^}]*display\s*:\s*none/i.test(html)) {
    fail('VETO-6-HIDDEN-CSS', 'public/index.html', 'uses hidden attribute without [hidden]{display:none !important}');
  }
}
// VETO 8 (映射即公司 · 路由覆盖硬闸): every literal HTTP route in adapters/http.mjs must be registered in company_map.json
const cmPath = path.join(ROOT, 'contracts', 'company_map.json');
if (fs.existsSync(cmPath)) {
  const cm = JSON.parse(fs.readFileSync(cmPath, 'utf8'));
  const mapped = new Set((cm.departments || []).flatMap((d) => [
    ...(d.routes || []).map((r) => r.path), ...(d.pages || []),
  ]));
  const httpText = (srcByRel.get('adapters/http.mjs') || '') + '\n' + (srcByRel.get('runtime/http_ext_routes.mjs') || '');
  for (const r of [...new Set([...httpText.matchAll(/p === '([^']+)'/g)].map((m) => m[1]))]) {
    if (r !== '/favicon.ico' && !mapped.has(r)) {
      fail('VETO-6-UNMAPPED-ROUTE', 'contracts/company_map.json', `route ${r} missing from company map`);
    }
  }
}

if (findings.length > 0) {
  console.error(`INSTITUTION_GATE_FAIL violations=${findings.length}`);
  for (const x of findings) {
    console.error(`  [${x.veto}] ${x.file} -> ${x.detail}`);
  }
  process.exit(1);
}
console.log(`INSTITUTION_GATE_PASS files=${rels.length} reachable=${reachable.size}/${rels.length} vetoes=6/6`);
