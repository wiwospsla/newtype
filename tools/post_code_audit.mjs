// tools/post_code_audit.mjs — 每次写完代码必跑的自动复盘（零 npm 依赖 · 只读不写 · <=135 行；含 callGraphAudit 调用图告警）
// 用法：node tools/post_code_audit.mjs [--root 仓库] [--data-dir 数据目录] [--task "任务原文"]；有 error 级发现则 exit 1
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { extractExpectedFiles } from '../core/cognitive_hub.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { checkL2RuntimeWiring, scanMethodCalls } from './l2_wiring_audit.mjs'; // L2 方法端口实调核验（拆出去守行数上限）

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replaceAll('\\', '/');
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return noteFault('post_code_audit#1', e, ''); } };
function listMjs(dir, out = []) {
  let es = [];
  try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of es) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listMjs(p, out); else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

/** ② core/*.mjs 的导出：主循环（tools/caged_coder.mjs）用到 = loop；只被只读 API（cage-app/admin_api.mjs）用到 = api_only；都没直接用到 = indirect */
function scanWiring(root) {
  const loop = readText(path.join(root, 'tools/caged_coder.mjs')); const api = readText(path.join(root, 'cage-app/admin_api.mjs'));
  return listMjs(path.join(root, 'core')).map((f) => {
    const names = [...readText(f).matchAll(/^export (?:async )?(?:function\*?|const|class) (\w+)/gm)].map((m) => m[1]);
    const used = (src) => names.filter((n) => new RegExp(`\\b${n}\\b`).test(src));
    const inLoop = used(loop); const inApi = used(api);
    return { file: slash(path.relative(root, f)), exports: names.length, inLoop, inApi, status: inLoop.length ? 'loop' : inApi.length ? 'api_only' : 'indirect' };
  });
}

/** ③ adaptive_cage.json：任何路径含 pressure/压力 的数值 >= 4，或任何字符串含 LOCKED，都算锁定风险 */
function lockRisk(dataDir) {
  const txt = dataDir ? readText(path.join(String(dataDir), 'adaptive_cage.json')) : '';
  if (!txt) return { found: false, risks: [] };
  let j; try { j = JSON.parse(txt); } catch { return { found: true, risks: ['JSON_BROKEN'] }; }
  const risks = [];
  const walk = (v, p) => {
    if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`); return; }
    if (typeof v === 'number' && /pressure|压力/i.test(p) && v >= 4) risks.push(`${p}=${v}`);
    else if (typeof v === 'string' && /LOCKED/.test(v)) risks.push(`${p}=${v}`);
  };
  const { events: _archive, ...active } = (j && typeof j === 'object' ? j : {}); // events 是已复位的历史归档，只查当前活跃压力，免得复位后还误报
  walk(active, '$');
  return { found: true, risks };
}

const ABS_RE = /['"`](?:[A-Za-z]:[\\/]|\/(?:home|Users|root)\/)[^'"`\n]*['"`]/;
const DEAD_RE = /\/\(\?!\)\/|\/\[\^\\s\\S\]\/|\/\$\^\//;
const GUARD_RE = /^\s*if \(!(\w+)\) return false;\s*$/;
// 空 catch / 只 return 兜底值 / 只写注释（`catch { /* ... */ }`、`catch (e) { /* x */ return null; }`）都算静默吞错
const SWALLOW_RE = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*.*?\*\/\s*)*(?:return\s+(?:null|false|undefined|''|""|\[\]|\{\})\s*;?\s*(?:\/\*.*?\*\/\s*)*)?\}/;
/** 潜伏底层 Bug 扫雷：读盘后直接 .split('\n')（Windows CRLF 会残留 \r）/ 直接 fs.writeFileSync 写 .json 状态文件（崩溃会写半截；含 tmp/staging 的行豁免） */
const CRLF_RE = /(?:readFileSync|readText)\(.*\)(?:\.slice\([^)]*\))?\.split\('\\n'\)|\b(?:txt|raw|text|md|content)\.split\('\\n'\)/;
const NONATOMIC_RE = /fs\.writeFileSync\([^\n]*\.json\b/;
/** ④ 全仓（core/cage-app/tools，不含 tests）焊死点与静默吞错：硬编码绝对路径 / 死正则 / 等价守卫 / 裸 catch 吞错 / CRLF 脆点 / 非原子写 JSON */
function scanWeld(root) {
  const hits = []; const swallowedCatches = [];
  for (const d of ['core', 'cage-app', 'tools']) {
    for (const f of listMjs(path.join(root, d))) {
      const lines = readText(f).split(/\r?\n/); const rel = slash(path.relative(root, f));
      lines.forEach((ln, i) => {
        if (/^\s*(?:\/\/|\*|\/\*)/.test(ln)) return;
        if (ABS_RE.test(ln)) hits.push({ file: rel, line: i + 1, kind: 'HARDCODED_ABS_PATH' });
        if (DEAD_RE.test(ln)) hits.push({ file: rel, line: i + 1, kind: 'DEAD_REGEX' });
        const g = GUARD_RE.exec(ln);
        if (g && lines.slice(i + 1, i + 5).some((x) => x.includes(`.test(${g[1]})`))) hits.push({ file: rel, line: i + 1, kind: 'EQUIVALENT_GUARD' });
        if (SWALLOW_RE.test(ln)) swallowedCatches.push({ file: rel, line: i + 1, kind: 'SWALLOWED_CATCH' });
        if (CRLF_RE.test(ln)) hits.push({ file: rel, line: i + 1, kind: 'CRLF_SPLIT_FRAGILE' });
        if (NONATOMIC_RE.test(ln) && !/tmp|stag/i.test(ln)) hits.push({ file: rel, line: i + 1, kind: 'NON_ATOMIC_JSON_WRITE' });
      });
    }
  }
  return { hits, swallowedCatches };
}

/** ⑤ 真函数调用图（只读透明告警，不进 findings、不影响 exit 码）：core/*.mjs 导出的函数，在 cage-app/ 与 tools/ 生产代码里到底有没有出现 `名字(` 真调用点
 *  （剥注释 + 剥 `function 名字(` 定义头，只看调用形态，import 图看不出来的「导出了却没人调」的盲区由它补上） */
const FN_EXPORT_RE = /^export (?:async )?function\*? (\w+)|^export const (\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>/gm;
function scanCallGraph(root) {
  const called = new Set();
  for (const d of ['cage-app', 'tools']) {
    for (const f of listMjs(path.join(root, d))) {
      const src = readText(f).split(/\r?\n/).filter((ln) => !/^\s*(?:\/\/|\*|\/\*)/.test(ln)).join('\n').replace(/\bfunction\*?\s+[\w$]+\s*\(/g, '(');
      for (const m of src.matchAll(/(?<![\w$.])(?:[\w$]+\.)*([A-Za-z_$][\w$]*)\s*\(/g)) called.add(m[1]);
    }
  }
  const uncalled = []; let total = 0;
  for (const f of listMjs(path.join(root, 'core'))) {
    const rel = slash(path.relative(root, f));
    for (const m of readText(f).matchAll(FN_EXPORT_RE)) {
      const name = m[1] || m[2]; total += 1;
      if (!called.has(name)) uncalled.push(`${rel}#${name}`);
    }
  }
  return { totalExports: total, methodCalls: scanMethodCalls(root), calledInProdCount: total - uncalled.length, uncalledInProdCount: uncalled.length, uncalledInProdSample: uncalled.slice(0, 20) };
}

export function runPostCodeAudit({ rootDir = HERE, dataDir = '', expectedTask = '' } = {}) {
  const root = path.resolve(String(rootDir));
  const health = checkArchitectureHealth(root);
  const wiring = scanWiring(root); const locks = lockRisk(dataDir); const { hits: weld, swallowedCatches } = scanWeld(root);
  const expected = expectedTask ? extractExpectedFiles(expectedTask) : null;
  const missing = (expected ?? []).filter((f) => !fs.existsSync(path.join(root, f)));
  const findings = [];
  if (!health.ok) findings.push({ severity: 'error', kind: 'ARCH_HEALTH', detail: { reverseDeps: health.reverseDeps, orphans: health.orphans, fakeWired: health.fakeWired } });
  if (locks.risks.length) findings.push({ severity: 'error', kind: 'LOCK_RISK', detail: locks.risks });
  if (missing.length) findings.push({ severity: 'error', kind: 'MISSING_EXPECTED', detail: missing });
  for (const w of wiring.filter((r) => r.status === 'api_only')) findings.push({ severity: 'warn', kind: 'API_ONLY_NOT_IN_LOOP', detail: w.file });
  for (const h of weld) findings.push({ severity: 'warn', kind: h.kind, detail: `${h.file}:${h.line}` });
  for (const s of swallowedCatches) findings.push({ severity: 'warn', kind: 'SWALLOWED_CATCH', detail: `${s.file}:${s.line}` });
  const callGraphAudit = scanCallGraph(root);
  const l2RuntimeWiring = checkL2RuntimeWiring(root);
  const facadeSrc = readText(path.join(root, 'core/world_facade.mjs'));
  if (/\bplanTurn\s*\(/.test(facadeSrc) && !l2RuntimeWiring.ok) findings.push({ severity: 'error', kind: 'L2_RUNTIME_WIRING_MISSING', detail: l2RuntimeWiring.missing });
  return { ok: !findings.some((f) => f.severity === 'error'), health, wiring, locks, weld, swallowedCatches, expected, missing, findings, callGraphAudit, l2RuntimeWiring };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const a = process.argv.slice(2);
  const get = (k) => { const i = a.indexOf(k); return i >= 0 && a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : ''; };
  const r = runPostCodeAudit({ rootDir: get('--root') || HERE, dataDir: get('--data-dir'), expectedTask: get('--task') });
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
}
