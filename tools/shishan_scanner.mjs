// tools/shishan_scanner.mjs — 全仓实战屎山排查器（零外部依赖 · 纯 Node 内置）
// 读真实 core/cage-app/tools/gates/*.mjs 与 PROJECT_INTRO.txt，提取带精确 file:line 的 facts，灌进外骨骼 crossCheckPerspectives 出报告。
// 用法：node tools/shishan_scanner.mjs [--root .] [--json] [--out data/shishan_report.json]（只报告，扫描完成 exit 0；崩溃 exit 1）
// 局限（已写进四段论 hiddenPremises）：纯静态正则，单行/单文件启发式，动态拼接的路径与间接 import 看不到。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { composeGlobalGoodView, expandPerspectiveSurface } from '../core/cognitive_exoskeleton.mjs';
import { openShishanIndex, readIntro } from './shishan_index_db.mjs';
import { writeJsonAtomic } from '../core/safe_io.mjs';

const SELF = new Set(['tools/shishan_scanner.mjs', 'tools/shishan_index_db.mjs']); // 两者的正则字面量都会自我命中
const DIRS = ['core', 'cage-app', 'tools', 'gates'];
const BIG = 800;
const TOOL_STRIP = /stripWriteTools|delete\s+[\w.]*\btools\b|\.tools\s*=\s*(?:\[\]|undefined|null)\b/;
const SILENT_CATCH = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*\}/g;
const HARD_PATH = /['"`][A-Za-z]:[\\/]/;
const ROTATE = /rotate|maxBytes|MAX_[A-Z_]*(?:BYTES|LINES|SIZE)|\.size\s*>/;
const SKIP_HELPERS = new Set(['main', 'parseArgs']);

const rel = (p) => p.split(path.sep).join('/');
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const isComment = (l) => /^\s*(?:\/\/|\*|\/\*)/.test(l);
const listMjs = (root, dir) => { try { return fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.mjs')).sort().map((f) => `${dir}/${f}`); } catch { return []; } };
const exportsOf = (text) => {
  const out = []; const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    const m = l.match(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/); if (m) out.push({ name: m[1], line: i + 1 });
    const b = l.match(/^export\s*\{([^}]*)\}/); if (b) for (const part of b[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) out.push({ name: n, line: i + 1 }); }
  });
  return out;
};

/** 扫真实源码，返回带 file:line 的 facts（形状对齐 core/cognitive_exoskeleton.mjs 的 6 个视角插件） */
export function scanRepoFacts(rootDir) {
  const root = path.resolve(rootDir); const files = DIRS.flatMap((d) => listMjs(root, d));
  const src = new Map(files.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8').replace(/^﻿/, '')]));
  const facts = { toolStrips: [], silentCatches: [], nonAtomicJsonWrites: [], hardcodedPaths: [], duplicateHelpers: [], largeFiles: [], deadExports: [], unboundedAppends: [], docClaims: null, filesScanned: files.length };
  const helpers = new Map();
  for (const [file, text] of src) {
    const lines = text.split(/\r?\n/);
    if (lines.length > BIG) facts.largeFiles.push({ file, line: 1, lines: lines.length });
    for (const m of text.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([\w$]{6,})/gm)) if (!SKIP_HELPERS.has(m[1])) { const a = helpers.get(m[1]) ?? []; a.push({ file, line: lineOf(text, m.index) }); helpers.set(m[1], a); }
    if (SELF.has(file)) continue; // 扫描器自己的正则字面量会自我命中
    const hasRename = /renameSync|rename\(/.test(text); const capped = ROTATE.test(text);
    lines.forEach((l, i) => {
      if (isComment(l)) return; const at = { file, line: i + 1 };
      if (TOOL_STRIP.test(l)) facts.toolStrips.push({ ...at, text: l.trim().slice(0, 120) });
      if (HARD_PATH.test(l)) facts.hardcodedPaths.push({ ...at, text: l.trim().slice(0, 120) });
      if (/writeFileSync\(/.test(l) && /\.json\b/.test(l) && !hasRename) facts.nonAtomicJsonWrites.push(at);
      if (/appendFileSync\(/.test(l) && !capped) facts.unboundedAppends.push(at);
    });
    for (const m of text.matchAll(SILENT_CATCH)) { // 排除字符串字面量/行注释里的 `catch {}` 文字
      const pre = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
      if ((pre.match(/['"`]/g) ?? []).length % 2 === 1 || /\/\/|^\s*\*/.test(pre)) continue;
      facts.silentCatches.push({ file, line: lineOf(text, m.index) });
    }
  }
  for (const [name, locations] of helpers) if (new Set(locations.map((x) => x.file)).size > 1) facts.duplicateHelpers.push({ name, locations });
  // 零调用导出：core 导出名在 cage-app/ 与 tools/ 的标识符集合里一次都没出现
  const consumers = new Set(); for (const [file, text] of src) if (/^(?:cage-app|tools)\//.test(file)) for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) consumers.add(m[0]);
  for (const [file, text] of src) if (file.startsWith('core/')) for (const e of exportsOf(text)) if (!consumers.has(e.name)) facts.deadExports.push({ file, line: e.line, name: e.name });
  try {
    const intro = fs.readFileSync(path.join(root, 'PROJECT_INTRO.txt'), 'utf8').split(/\r?\n/);
    const i = intro.findIndex((l) => /core\/\s*目录[：:]\s*\d+\s*个/.test(l));
    if (i >= 0) facts.docClaims = { file: 'PROJECT_INTRO.txt', line: i + 1, claimed: Number(intro[i].match(/[：:]\s*(\d+)\s*个/)[1]), actual: src.size ? [...src.keys()].filter((f) => f.startsWith('core/')).length : 0 };
  } catch { facts.docClaims = null; } // 没有 PROJECT_INTRO.txt 就不报文档视角（不臆造）
  return facts;
}

const md = (r, facts) => {
  const head = `# 屎山排查报告\n\n扫描 ${facts.filesScanned} 个 .mjs · 问题 ${r.totalIssues} 条 · 跨视角冲突文件 ${r.crossConflicts.length} 个 · 好视图区 ${r.globalGoodViewZone}\n\n## 全局张力（罗生门复合）\n${r.globalTensions.slice(0, 30).map((t) => `- [${t.type}] ${t.file} ← ${t.perspectives.join('+')}`).join('\n') || '- （无）'}\n`;
  const body = Object.entries(r.byPerspective).map(([p, xs]) => `\n## ${p}（${xs.length}）\n${xs.slice(0, 30).map((x) => `- ${x.file}${x.line ? `:${x.line}` : ''} ${x.issue}`).join('\n') || '- （无）'}${xs.length > 30 ? `\n- …另 ${xs.length - 30} 条见 JSON` : ''}`).join('\n');
  const f = r.fourSlotAudit; const sec = (t, l) => `\n### ${t}\n${l.length ? l.map((x) => `- ${x}`).join('\n') : '- （无）'}`;
  return `${head}${body}\n\n## 四段论自查（与上面的正常报告分开）${sec('1.真实缺陷（前 20）', f.realDefects)}${sec('2.隐藏前提', f.hiddenPremises)}${sec('3.二阶后果', f.secondOrderConsequences)}${sec('4.盲区', f.blindSpots)}\n`;
};

/** 扫描 + 多视角对撞。返回 { facts, report, markdown }；report 即 composeGlobalGoodView 的结果（含 globalGoodViewZone / globalTensions） */
export function runShishanScan(rootDir) {
  const facts = scanRepoFacts(rootDir); const report = composeGlobalGoodView(facts);
  return { facts, report, markdown: md(report, facts) };
}

/** 增量索引版扫描：sha256 没变的文件不重解析（见 tools/shishan_index_db.mjs）。返回 { syncStats, facts, report, edges, markdown } */
export function runIndexedShishanScan(rootDir, { dbPath = ':memory:' } = {}) {
  const root = path.resolve(rootDir); const idx = openShishanIndex(dbPath ?? ':memory:');
  try {
    const syncStats = idx.syncRepoIndex(root); const { facts, edges } = idx.loadCachedFactsAndEdges(readIntro(root));
    const report = composeGlobalGoodView(facts);
    return { syncStats, facts, report, edges, markdown: md(report, facts) };
  } finally { idx.close(); }
}

const PLUCK_POINTS = ['cage-app/proxy.mjs', 'core/cognitive_exoskeleton.mjs', 'cage-app/security_control_plane.mjs', 'gates/l2_release.mjs', 'tools/release_gate.mjs'];
/** 蛛网琴弦多点跳跃震荡：每个跳跃点沿依赖边+视角通路外扩，量 hop0..hop3 与次级推进；hop1 无人且无通路触发 = 断弦。 */
export function pluckWebStrings({ rootDir, jumpPoints = [], maxHops = 3, dbPath = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const hops = Math.max(1, Number(maxHops) || 3);
  const { facts, edges, files } = (() => { const idx = openShishanIndex(dbPath ?? ':memory:'); try { idx.syncRepoIndex(root); return idx.loadCachedFactsAndEdges(readIntro(root)); } finally { idx.close(); } })();
  const fileSet = new Set(files); const deg = new Map(files.map((f) => [f, 0]));
  for (const e of edges) { deg.set(e.from, (deg.get(e.from) ?? 0) + 1); deg.set(e.to, (deg.get(e.to) ?? 0) + 1); }
  let points = [...new Set((jumpPoints ?? []).map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean))];
  if (!points.length) {
    const fixed = PLUCK_POINTS.filter((p) => fileSet.has(p));
    const edge = files.filter((f) => !f.startsWith('tests/') && !fixed.includes(f)).sort((a, b) => deg.get(a) - deg.get(b) || a.localeCompare(b))[0];
    points = [...fixed, ...(edge ? [edge] : [])];
  }
  const jumps = points.map((point) => {
    if (!fileSet.has(point)) return { point, known: false, degree: 0, hop0: 0, hop1: 0, hop2: 0, hop3: 0, transitionsTriggered: 0, secondaryPropagationOk: false, resonanceScore: 0, deadString: true, note: '跳跃点不在索引内' };
    const s = expandPerspectiveSurface({ seeds: [point], edges, facts, maxHops: hops }); const n = (h) => s.hops[h]?.files.length ?? 0; const t = s.transitionsTriggered.length;
    const reached = Array.from({ length: hops }, (_, i) => n(i + 1) > 0).filter(Boolean).length;
    return { point, known: true, degree: deg.get(point) ?? 0, hop0: n(0), hop1: n(1), hop2: n(2), hop3: n(3), transitionsTriggered: t, coveredRatio: s.coveredRatio, currentScale: s.currentScale,
      secondaryPropagationOk: n(2) > 0 || t > 0, resonanceScore: Math.round((0.6 * (reached / hops) + 0.4 * Math.min(1, t / 2)) * 100) / 100, deadString: n(1) === 0 && t === 0 };
  });
  const resonantCount = jumps.filter((j) => j.secondaryPropagationOk).length; const deadStrings = jumps.filter((j) => j.deadString).map((j) => j.point);
  const ok = jumps.length > 0 && deadStrings.length === 0; const overallResonanceRatio = jumps.length ? Math.round((resonantCount / jumps.length) * 100) / 100 : 0;
  const verdict = !jumps.length ? '无跳跃点（索引为空）' : ok ? `全部 ${jumps.length} 个跳跃点都有震荡，无断弦` : `${deadStrings.length} 根断弦：${deadStrings.join(', ')}`;
  return { ok, jumpedCount: jumps.length, resonantCount, deadStrings, overallResonanceRatio, jumps, verdict };
}

// ───────── 动态隔离探针：真 import 模块导出函数，投喂 6 类对抗载荷，区分「显式校验报错」与「未判空崩溃真 Bug」─────────
const PROBE_SKIP_TOKENS = ['write', 'save', 'delete', 'remove', 'rm', 'start', 'serve', 'listen', 'stop', 'push', 'exec', 'spawn', 'runloop', 'main', 'kill', 'unlink', 'append', 'mkdir', 'send', 'exit', 'close', 'install', 'deploy'];
const PROBE_SIDE_SRC = '\\b(?:writeFileSync|appendFileSync|unlinkSync|rmSync|renameSync|mkdirSync|copyFileSync|createWriteStream|spawnSync|spawn|execSync|execFileSync|exec|fork|process\\.exit|process\\.kill)\\s*\\(';
const PROBE_CASES = { undefined: '', null: 'null', empty_string: '``', NaN: 'NaN', proto_pollution: 'JSON.parse(`{"__proto__":{"__ntPolluted":true}}`)', long_string: '`x`.repeat(20000)' };
const PROBE_CHILD = String.raw`
const cfg = JSON.parse(process.env.NT_PROBE_CFG); let cur = 0; const emit = (o) => process.stdout.write('\n@@NT@@' + JSON.stringify({ i: cur, ...o }) + '\n');
process.on('unhandledRejection', () => {}); process.on('uncaughtException', () => {});
for (cur = 0; cur < cfg.urls.length; cur++) {
let mod; try { mod = await import(cfg.urls[cur]); } catch (e) { emit({ t: 'import_error', message: String(e?.message ?? e).slice(0, 300) }); continue; }
const side = new RegExp(cfg.sideSrc); const skip = new Set(cfg.skipTokens); const tokens = (n) => n.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
const probe = []; const skipped = [];
for (const [name, fn] of Object.entries(mod)) { if (typeof fn !== 'function') continue; let src = ''; try { src = Function.prototype.toString.call(fn); } catch {} if (/^class\b/.test(src)) continue; if (tokens(name).some((t) => skip.has(t)) || name.toLowerCase().includes('runloop') || side.test(src)) skipped.push(name); else probe.push([name, fn]); }
emit({ t: 'plan', probe: probe.map(([n]) => n), skipped });
const mk = { undefined: () => [], null: () => [null], empty_string: () => [''], NaN: () => [NaN], proto_pollution: () => [JSON.parse('{"__proto__":{"__ntPolluted":true}}')], long_string: () => ['x'.repeat(20000)] };
const BAD = /Cannot read propert|Cannot destructure|is not iterable|is not a function/;
for (const [name, fn] of probe) for (const [caseName, build] of Object.entries(mk)) {
  emit({ t: 'start', fn: name, caseName }); let err = null;
  try { const r = fn(...build()); if (r && typeof r.then === 'function') { r.catch(() => {}); await Promise.race([r, new Promise((res) => setTimeout(res, 300))]); } } catch (e) { err = e; }
  const polluted = Object.prototype.__ntPolluted !== undefined; if (polluted) delete Object.prototype.__ntPolluted;
  const errorType = err ? String(err?.name ?? typeof err) : null; const message = err ? String(err?.message ?? err).slice(0, 200) : null;
  const bug = polluted || (errorType === 'TypeError' && BAD.test(message)) || (errorType === 'RangeError' && /Maximum call stack|Invalid (array|string|typed array) length|Array buffer allocation|out of memory/i.test(message));
  emit({ t: 'res', fn: name, caseName, errorType: polluted && !err ? 'ProtoPollution' : errorType, message: polluted && !err ? 'Object.prototype.__ntPolluted 被污染' : message, bug, polluted });
}
}
`;
/** 校验相对路径：返回 { relIn, abs } 或 { ok:false, error } */
function resolveProbeTarget(realRoot, relFile) {
  const relIn = String(relFile ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!relIn || !/\.(?:mjs|js|cjs)$/.test(relIn)) return { ok: false, error: 'BAD_FILE', file: relIn };
  let abs; try { abs = fs.realpathSync(path.resolve(realRoot, relIn)); } catch { return { ok: false, error: 'FILE_NOT_FOUND', file: relIn }; }
  const inside = path.relative(realRoot, abs); if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return { ok: false, error: 'PATH_OUTSIDE_ROOT', file: relIn };
  return { relIn, abs };
}
/** 把子进程消息（已按文件拆好）整理成单文件探针结果 */
function summarizeProbe(msgs, relIn, run, sandbox, ownsTimeout) {
  const imp = msgs.find((m) => m.t === 'import_error'); if (imp) return { ok: false, error: 'IMPORT_FAILED', file: relIn, message: imp.message };
  const plan = msgs.find((m) => m.t === 'plan'); if (!plan) return { ok: false, error: 'PROBE_CRASHED', file: relIn, message: String(run.error?.message ?? run.stderr ?? '').slice(0, 300) };
  const res = msgs.filter((m) => m.t === 'res'); const done = new Set(res.map((m) => `${m.fn}\0${m.caseName}`));
  const lastStart = [...msgs].reverse().find((m) => m.t === 'start'); const timedOut = ownsTimeout && (run.error?.code === 'ETIMEDOUT' || run.signal === 'SIGKILL');
  const timeout = timedOut && lastStart && !done.has(`${lastStart.fn}\0${lastStart.caseName}`) ? { fn: lastStart.fn, caseName: lastStart.caseName } : null;
  const repro = (fn, c) => { const call = `m.${fn}(${PROBE_CASES[c] ?? ''})`; return `node --input-type=module -e 'import(\`./${relIn}\`).then((m)=>{${call}})'`; };
  const confirmedBugs = res.filter((m) => m.bug).map((m) => ({ fn: m.fn, caseName: m.caseName, errorType: m.errorType, message: m.message, status: 'CONFIRMED_RUNTIME_BUG', reproCmd: repro(m.fn, m.caseName) }));
  return { ok: true, file: relIn, sandbox, probedFunctions: plan.probe, skippedSideEffectFunctions: plan.skipped, confirmedBugs, handledCount: res.filter((m) => !m.bug).length, protoPolluted: res.some((m) => m.polluted), timeout };
}
/** 批量隔离探针：单个只读子进程依次 import 并探查全部模块（一次冷启动），每个文件结果与 probeModuleBoundaries 同口径。返回 Map<相对路径, 结果>。
 *  超时 = timeoutMs × 有效文件数；卡死只会让卡住的文件及其后的文件得到 PROBE_CRASHED/timeout，已完成文件的结果保留。 */
export function probeModulesBatch(rootDir, relFiles, { timeoutMs = 4000 } = {}) {
  const root = path.resolve(rootDir ?? '.'); const out = new Map(); let realRoot;
  try { realRoot = fs.realpathSync(root); } catch { realRoot = null; }
  const targets = [];
  for (const rel of relFiles ?? []) {
    const t = realRoot ? resolveProbeTarget(realRoot, rel) : { ok: false, error: 'FILE_NOT_FOUND', file: String(rel ?? '') };
    if (t.error) out.set(t.file, t); else if (!out.has(t.relIn)) { out.set(t.relIn, null); targets.push(t); }
  }
  if (!targets.length) return out;
  const flags = process.allowedNodeEnvironmentFlags; const permFlag = flags.has('--permission') ? '--permission' : flags.has('--experimental-permission') ? '--experimental-permission' : null;
  const sandbox = permFlag ? `${permFlag} (read-only: ${realRoot})` : 'none (node 不支持 --permission，仅靠副作用函数跳过)';
  const cfg = { urls: targets.map((t) => pathToFileURL(t.abs).href), sideSrc: PROBE_SIDE_SRC, skipTokens: PROBE_SKIP_TOKENS };
  const args = [...(permFlag ? [permFlag, `--allow-fs-read=${realRoot}`] : []), '--input-type=module', '-e', PROBE_CHILD];
  const ms = Math.max(500, Number(timeoutMs) || 4000) * targets.length;
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 * targets.length, env: { SystemRoot: process.env.SystemRoot ?? '', NT_PROBE_CFG: JSON.stringify(cfg) }, cwd: realRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  const msgs = (run.stdout ?? '').split('\n').filter((l) => l.startsWith('@@NT@@')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).filter(Boolean);
  const lastI = msgs.at(-1)?.i;
  targets.forEach((t, i) => out.set(t.relIn, summarizeProbe(msgs.filter((m) => m.i === i), t.relIn, run, sandbox, i === lastI)));
  return out;
}
/** 隔离子进程动态证伪：只读权限（支持 --permission 时零写盘/零子进程），超时强杀。返回确认的运行时 Bug 与 reproCmd。 */
export function probeModuleBoundaries(rootDir, relFile, { timeoutMs = 4000 } = {}) {
  const r = probeModulesBatch(rootDir, [relFile], { timeoutMs }); return [...r.values()][0];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const a = process.argv.slice(2); const opt = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  try {
    const root = path.resolve(opt('--root') ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    if (a.includes('--ripple')) { // 维纪律 0D→1D→2D→3D 涟漪报告：只读；节点不存在 exit 1。用 promise 链而非顶层 await：navigator 反向 import 本文件，顶层 await 会循环死锁
      const node = opt('--ripple'); if (!node || node.startsWith('--')) throw new Error('--ripple 需要 <节点>');
      import('../cage-app/multiscale_navigator.mjs').then(({ propagateCausalRipple }) => {
        const r = propagateCausalRipple(root, node, { maxHops: Number(opt('--hops') ?? 3) }); if (!r.ok) throw new Error(`${r.error}: ${r.node}`);
        console.log(a.includes('--json') ? JSON.stringify(r, null, 2) : [r.summary, `0D ${r.dim0.kind}/${r.dim0.layer} 度 ${r.dim0.degree} 冻结 ${r.dim0.isFrozen} 红标 ${r.dim0.redFlags.length}`, `1D 接触邻居 ${r.dim1.contactCount}`, ...r.dim1.unfoldedWalls.flatMap((w) => w.contractMismatchHints.map((h) => `  ⚠ ${h}`)), `2D 过去 ${r.dim2.pastCone.length} / 未来 ${r.dim2.futureCone.length} / 回声环 ${r.dim2.echoCycles.length} / 远程跃迁 ${r.dim2.longRangeTargets.length}`, `3D 测试墙内 ${r.dim3.shieldedCount} / 泄漏点 ${r.dim3.unshieldedLeaks.length}：${r.dim3.unshieldedLeaks.map((n) => n.id).join(', ') || '无'} · readyToEdit=${r.dim3.readyToEdit}`].join('\n'));
      }).catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
    } else {
    if (a.includes('--probe')) { // 动态隔离探针：只报告，有真 Bug 也 exit 0；文件不存在/越界/导入失败 exit 1
      const file = opt('--probe'); if (!file || file.startsWith('--')) throw new Error('--probe 需要 <相对文件>');
      const r = probeModuleBoundaries(root, file, { timeoutMs: Number(opt('--timeout') ?? 4000) }); if (!r.ok) throw new Error(`${r.error}${r.message ? `: ${r.message}` : ''}: ${r.file}`);
      console.log(a.includes('--json') ? JSON.stringify(r, null, 2) : `探针 ${r.file}：探测 ${r.probedFunctions.length} 个函数 · 跳过副作用 ${r.skippedSideEffectFunctions.length} · 已处理 ${r.handledCount} · 实锤 Bug ${r.confirmedBugs.length} · 原型污染 ${r.protoPolluted}\n${r.confirmedBugs.map((b) => `- ${b.fn}[${b.caseName}] ${b.errorType}: ${b.message}\n  复现: ${b.reproCmd}`).join('\n')}`);
      process.exit(0);
    }
    if (a.includes('--pluck')) { // 只报告：有断弦也 exit 0，崩溃才 exit 1
      const dbOpt = opt('--db'); const r = pluckWebStrings({ rootDir: root, maxHops: Number(opt('--hops') ?? 3), dbPath: dbOpt ? path.resolve(root, dbOpt) : null });
      console.log(a.includes('--json') ? JSON.stringify(r, null, 2) : `${r.verdict}\n${r.jumps.map((j) => `- ${j.point} hop0-3=${j.hop0}/${j.hop1}/${j.hop2}/${j.hop3} 通路 ${j.transitionsTriggered} 共振 ${j.resonanceScore}${j.deadString ? ' ⚠断弦' : ''}`).join('\n')}`);
      process.exit(0);
    }
    const r = runShishanScan(root); const out = opt('--out');
    if (out) { writeJsonAtomic(path.resolve(root, out), { facts: r.facts, report: r.report }); console.error(`报告已落盘: ${path.resolve(root, out)}`); }
    console.log(a.includes('--json') ? JSON.stringify({ facts: r.facts, report: r.report }, null, 2) : r.markdown);
    }
  } catch (e) { console.error(`❌ ${e.stack ?? e.message}`); process.exit(1); }
}
