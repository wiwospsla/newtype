#!/usr/bin/env node
// tools/cli.mjs — newtype 极简门面：doctor / graymodel / guard / handoff。对外只有这几个大白话动词，内部模块名全藏在后面。零外部依赖。
// 用法：newtype doctor | graymodel [dir] [--goal "..."] | guard [dir] [--expect a,b] [--test-cmd "..."] | handoff [dir] [--parallel N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { coldStartRepoToWorld } from './cold_start_repo.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { createDesiredBlueprint, reconcileActualToDesired } from '../core/blueprint_reconciler.mjs';
import { createCellComplex, addPoint, addLine, addFace, computeTopologicalInvariants } from '../core/topological_cell_complex.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { mainDlq } from './dlq_cli.mjs'; // dlq 子命令实现放在 dlq_cli.mjs，保持本门面精简
export { runDlq } from './dlq_cli.mjs';
import { mainBatch } from './batch.mjs'; export { runBatch } from './batch.mjs'; import { mainProbe } from './probe_cli.mjs'; export { runProbe } from './probe_cli.mjs'; // batch/probe 主逻辑在 batch.mjs / probe_cli.mjs

const CAVITIES = ['entry', 'core', 'data', 'tests'];
const EDGES = [['entry', 'core'], ['core', 'data'], ['entry', 'data'], ['tests', 'entry'], ['tests', 'core'], ['tests', 'data']];
const TRIS = [['entry', 'core', 'data'], ['tests', 'entry', 'core'], ['tests', 'core', 'data']];
const TIPS = { entry: '建一个入口文件（如 src/index.mjs），让人一条命令就能跑起来', core: '把核心业务逻辑放进 src/ 下的模块', data: '建 data/ 放种子数据或存储层（如 data/seed.json）', tests: '建 tests/ 先写一个能跑通的冒烟测试' };
const SRC_RE = /\.(mjs|cjs|js|jsx|ts|tsx|py|go|rs|java|rb|php|cs|c|cc|cpp|h)$/i;
const SKIP = new Set(['node_modules', '.git', '.newtype', 'dist', 'build', '__pycache__', '.venv']);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const split = (s) => String(s).split(/\r?\n/);
const nt = (dir, name) => path.join(dir, '.newtype', name);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return noteFault('cli#1', e, null); } };
const classify = (rel) => (/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$/i.test(rel) ? 'tests'
  : /(^|\/)(data|db|models?|schema|migrations?|store)(\/|\.[a-z]+$)|\.sql$/i.test(rel) ? 'data'
  : /(^|\/)(index|main|cli|app|server)\.[a-z]+$|(^|\/)bin\//i.test(rel) ? 'entry' : 'core');
function writeAtomic(file, text) { // tmp + rename，崩在半路也不会留下半截文件
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
}

/** 扫磁盘实然：源码文件按 4 个标准腔体归类，并收集 TODO/FIXME 等半吊子标记（= 漂移） */
export function inspectDir(dir, { limit = 5000, maxBytes = 200000, read = fs.readFileSync, readdir = fs.readdirSync } = {}) { // 绝不静默：读失败→unreadableFiles，文件数触顶→truncatedAt，超长裁剪→slicedFiles
  const files = []; const unreadableFiles = []; const slicedFiles = []; let truncatedAt = null;
  const walk = (d, depth) => {
    let ents = []; try { ents = readdir(d, { withFileTypes: true }); } catch { if (fs.existsSync(d)) unreadableFiles.push(`${path.relative(dir, d).split(path.sep).join('/') || '.'}/`); return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 8 && !SKIP.has(e.name)) walk(full, depth + 1); continue; }
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (!(SRC_RE.test(rel) || (/\.(json|sql)$/i.test(rel) && classify(rel) === 'data'))) continue;
      if (files.length >= limit) truncatedAt = limit; else files.push(rel);
    }
  };
  walk(dir, 0);
  const by = Object.fromEntries(CAVITIES.map((c) => [c, []])); const marks = [];
  for (const rel of files) {
    const cav = classify(rel); by[cav].push(rel);
    if (!SRC_RE.test(rel)) continue;
    let txt = ''; try { txt = read(path.join(dir, rel), 'utf8'); } catch { unreadableFiles.push(rel); continue; }
    if (txt.length > maxBytes) { txt = txt.slice(0, maxBytes); slicedFiles.push(rel); }
    split(txt).forEach((l, i) => { if (/\b(TODO|FIXME|HACK|XXX)\b|not implemented/i.test(l)) marks.push({ rel, line: i + 1, cavity: cav }); });
  }
  const drifted = new Set(marks.map((m) => m.cavity));
  return { files, by, marks, unreadableFiles, truncatedAt, slicedFiles, hasSource: files.some((f) => SRC_RE.test(f)), entities: CAVITIES.filter((c) => by[c].length).map((id) => ({ id, lod: 300, drifted: drifted.has(id) })) };
}
const blueprint = (goal, lod) => createDesiredBlueprint({ id: 'graymodel', goal, entities: CAVITIES.map((id) => ({ id, kind: 'cavity', targetLod: lod, reqRef: `cavity:${id}` })) });
const reconcile = (desired, cur) => reconcileActualToDesired(desired, { selfLocation: 'newtype', actualEntities: cur.entities });

/** 拓扑：已有腔体=点，依赖桥=线；三角环只有在 tests 腔体存在时才算被验证“填实”，没填实的环 = β1 盲区 */
function topology(present) {
  const cx = createCellComplex(); present.forEach((id) => addPoint(cx, { id }));
  const has = (a, b) => present.includes(a) && present.includes(b);
  for (const [a, b] of EDGES) if (has(a, b)) addLine(cx, { id: `${a}-${b}`, from: a, to: b });
  for (const tri of TRIS) {
    const ids = EDGES.filter(([a, b]) => tri.includes(a) && tri.includes(b) && has(a, b)).map(([a, b]) => `${a}-${b}`);
    if (ids.length === 3 && present.includes('tests')) addFace(cx, { id: tri.join('+'), boundaryEdges: ids });
  }
  return computeTopologicalInvariants(cx);
}

/** newtype doctor：Node 版本 + 可选增强工具探测（探不到不报错）+ 是否已有灰模 */
export function runDoctor({ cwd = process.cwd() } = {}) {
  const ver = process.versions.node.split('.').map(Number); const need = [23, 4, 0];
  const nodeOk = (() => { for (let i = 0; i < 3; i++) if (ver[i] !== need[i]) return ver[i] > need[i]; return true; })();
  const probe = (cmd) => { try { return spawnSync(`${cmd} --version`, { shell: true, encoding: 'utf8', timeout: 5000, windowsHide: true }).status === 0; } catch (e) { return noteFault('cli#2', e, false); } };
  const capabilities = { git: probe('git'), tsc: probe('tsc'), ollama: probe('ollama'), comfyui: probe('comfy') || Boolean(process.env.COMFYUI_PATH) };
  const hasGraymodel = fs.existsSync(nt(path.resolve(cwd), 'graymodel.md'));
  const nextStep = !nodeOk ? `请先把 Node 升级到 >= 23.4.0（当前 ${process.versions.node}）` : hasGraymodel ? '已有灰模：改完代码后运行 newtype guard 校验' : '运行 newtype graymodel 生成灰模（空目录会生成初始骨架）';
  return { ok: nodeOk, nodeVersion: process.versions.node, capabilities, hasGraymodel, nextStep };
}
const acceptCmd = (dir, hasTests) => (readJson(path.join(dir, 'package.json'))?.scripts?.test ? 'npm test' : hasTests ? 'node --test' : 'node --test tests/   # 占位：先建 tests/ 再跑');

/** newtype graymodel：空目录 → 初始骨架（4 腔体 LOD 100 空槽）；已有仓库 → 一页纸诊断。都原子落 .newtype/graymodel.{md,json} */
export function runGraymodel({ targetDir = '.', goal = '' } = {}) {
  const dir = path.resolve(String(targetDir));
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) return { ok: false, error: 'TARGET_NOT_DIR', graymodelPath: null };
  const cur = inspectDir(dir); const empty = !cur.hasSource; const mode = empty ? 'empty_scaffold' : 'existing_repo';
  const desired = blueprint(goal, empty ? 100 : 300); const rec = reconcile(desired, cur);
  const inv = topology(cur.entities.map((e) => e.id)); const stamp = new Date().toISOString(); let cold = null; let orphans = [];
  if (!empty) { // 复用冷启动扫描（只写临时目录，扫完即删，不污染用户仓库）与孤儿清单
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'newtype-gm-'));
    try { cold = coldStartRepoToWorld({ repoDir: dir, outDataDir: out }); } catch { cold = null; } finally { fs.rmSync(out, { recursive: true, force: true }); }
    try { orphans = buildRepoMap(dir).orphans ?? []; } catch { orphans = []; }
  }
  const sorry = cold?.ok ? cold.sorryHolesCount : 0;
  const slots = desired.entities.map((e) => ({ id: e.id, lod: e.targetLod, status: rec.missingIds.includes(e.id) ? 'MISSING' : rec.driftIds.includes(e.id) ? 'DRIFT' : 'CONVERGED', tip: TIPS[e.id], files: cur.by[e.id].slice(0, 4) }));
  const first = rec.nextWorkSlot ? `${rec.nextWorkSlot.id}（${rec.nextWorkSlot.status}）：${TIPS[rec.nextWorkSlot.id]}` : '四个腔体都已对齐：改完运行 newtype guard 留回执';
  const accept = acceptCmd(dir, cur.by.tests.length > 0);
  const json = { schema: 'newtype.graymodel/1', mode, goal, createdAt: stamp, blueprint: { entities: desired.entities }, slots, baselineD: rec.D, counts: rec.counts, topology: inv, sorryHoles: sorry, orphans: orphans.slice(0, 10), acceptance: [accept], firstStep: first, unreadableFiles: cur.unreadableFiles, truncatedAt: cur.truncatedAt, slicedFiles: cur.slicedFiles };
  const head = [`# 灰模一页纸 · ${path.basename(dir)}`, `> 目标：${goal || '（未填，可用 --goal 补一句）'} ｜ 模式：${mode} ｜ ${stamp}`, ''];
  const warn = cur.unreadableFiles.length || cur.truncatedAt != null || cur.slicedFiles.length ? [`> ⚠ 扫描不完整：读失败 ${cur.unreadableFiles.length} 个｜文件数触顶 ${cur.truncatedAt ?? '否'}｜超长裁剪 ${cur.slicedFiles.length} 个`] : [];
  const mid = ['## 1. 模块分布（4 个标准腔体）', '| 腔体 | LOD | 状态 | 现有文件 |', '|---|---|---|---|',
    ...slots.map((s) => `| ${s.id} | LOD ${s.lod} | ${s.status} | ${s.files.join('、') || '（空白槽位）'} |`), '', '## 2. 白模对齐',
    `距离 D=${rec.D.toFixed(3)}（0=完全对齐）｜已对齐 ${rec.counts.converged} / 偏离 ${rec.counts.drift} / 空腔 ${rec.counts.missing} / 孤儿 ${rec.counts.orphan}`,
    `空腔：${rec.missingIds.join('、') || '无'}｜偏离（含 TODO/FIXME）：${rec.driftIds.join('、') || '无'}`, `孤儿文件（没人引用）：${orphans.slice(0, 5).join('、') || '无'}`,
    ...(cold?.ok ? ['', ...split(cold.plainSummary)] : []), '', '## 3. 拓扑盲区',
    `β1=${inv.betti1} 个未填补环洞（环里没有测试面兜底）｜世界模型 sorry 盲区 ${sorry} 个`, ...warn];
  const tail = ['', '## 4. 推荐验收命令', `    ${accept}`, '', '## 5. 第一步该填哪块空腔', first]; // 第 4/5 节永远完整保留，只裁中间明细
  const room = 48 - head.length - tail.length - 1; const cut = mid.length > room;
  const L = [...head, ...(cut ? [...mid.slice(0, room), '> （已裁剪明细，完整数据见 .newtype/graymodel.json）'] : mid), ...tail];
  const graymodelPath = nt(dir, 'graymodel.md');
  writeAtomic(nt(dir, 'graymodel.json'), `${JSON.stringify(json, null, 2)}\n`); writeAtomic(graymodelPath, `${L.join('\n')}\n`);
  return { ok: true, mode, graymodelPath, jsonPath: nt(dir, 'graymodel.json'), unreadableFiles: cur.unreadableFiles, truncatedAt: cur.truncatedAt, slicedFiles: cur.slicedFiles, summary: `${mode}：D=${rec.D.toFixed(3)}，空腔 ${rec.counts.missing}，偏离 ${rec.counts.drift}。第一步：${first}` };
}
/** newtype guard：灰模 vs 当前磁盘重新对撞算 D，可选跑测试命令；回执带时间戳 + 灰模哈希 + SHA-256，改任何字段哈希都对不上 */
export function runGuard({ targetDir = '.', expectedFiles = [], testCmd = '' } = {}) {
  const dir = path.resolve(String(targetDir)); const gmText = fs.existsSync(nt(dir, 'graymodel.json')) ? fs.readFileSync(nt(dir, 'graymodel.json'), 'utf8') : '';
  const gm = gmText ? readJson(nt(dir, 'graymodel.json')) : null;
  if (!gm?.blueprint) return { ok: false, error: 'NO_GRAYMODEL', nextStep: '先运行 newtype graymodel' };
  const desired = createDesiredBlueprint({ id: 'graymodel', goal: gm.goal, entities: gm.blueprint.entities });
  const cur = inspectDir(dir); const rec = reconcile(desired, cur);
  const missingExpected = (Array.isArray(expectedFiles) ? expectedFiles : []).map(String).filter((f) => !fs.existsSync(path.join(dir, f)));
  let testStatus = 'NOT_RUN';
  if (testCmd) { const r = spawnSync(String(testCmd), { shell: true, cwd: dir, encoding: 'utf8', timeout: 120000, windowsHide: true }); testStatus = r.status === 0 ? 'PASS' : 'FAIL'; }
  const { unreadableFiles, truncatedAt, slicedFiles } = cur; // 三态：FAIL > UNVERIFIED > PASS，没跑测试/没扫全绝不冒充 PASS
  const verdict = testStatus === 'FAIL' || rec.D > 0 || missingExpected.length > 0 ? 'FAIL'
    : testStatus === 'NOT_RUN' || unreadableFiles.length > 0 || truncatedAt != null ? 'UNVERIFIED' : 'PASS';
  const ok = verdict !== 'FAIL';
  const body = { ts: new Date().toISOString(), graymodelSha: sha(gmText), D: rec.D, counts: rec.counts, missingIds: rec.missingIds, driftIds: rec.driftIds, orphanIds: rec.orphanIds, missingExpected, testStatus, verdict, unreadableFiles, truncatedAt, slicedFiles, ok };
  const receiptHash = sha(JSON.stringify(body));
  writeAtomic(nt(dir, 'guard_receipt.json'), `${JSON.stringify({ ...body, receiptHash }, null, 2)}\n`);
  return { ok, verdict, D: rec.D, baselineD: gm.baselineD, counts: rec.counts, nextWorkSlot: rec.nextWorkSlot, missingExpected, testStatus, unreadableFiles, truncatedAt, slicedFiles, timestamp: body.ts, receiptHash };
}

/** newtype handoff：把灰模里没填好的槽位拆成步骤卡，强模型(planner)规划/升级，弱模型(executor)逐卡执行，parallel>1 按车道分批 */
export function runHandoff({ targetDir = '.', goal = '', plannerModel = 'strong', executorModel = 'cheap', parallel = 1 } = {}) {
  const dir = path.resolve(String(targetDir)); const gm = readJson(nt(dir, 'graymodel.json'));
  if (!gm?.slots) return { ok: false, error: 'NO_GRAYMODEL', nextStep: '先运行 newtype graymodel' };
  const lanes = Math.max(1, Math.floor(Number(parallel)) || 1);
  const cards = gm.slots.filter((s) => s.status !== 'CONVERGED').map((s, i) => ({ cardId: `card-${String(i + 1).padStart(2, '0')}-${s.id}`, slotId: s.id, status: 'todo', slotStatus: s.status, assignedRole: 'executor', model: executorModel,
    quota: s.status === 'MISSING' ? 3 : 2, lane: i % lanes, task: s.tip, guardCheck: 'newtype guard', escalateTo: 'planner' }));
  const roles = { goal: goal || gm.goal, planner: { model: plannerModel, duties: ['拆槽位', '处理 escalate 的卡', '验收 guard 回执'] }, executor: { model: executorModel, duties: ['一次只做一张卡', '做完跑 newtype guard', `卡内最多重试 quota 次，再失败就升级给 planner`] }, parallel: lanes };
  writeAtomic(nt(dir, 'handoff_cards.json'), `${JSON.stringify({ createdAt: new Date().toISOString(), cards }, null, 2)}\n`); writeAtomic(nt(dir, 'roles.json'), `${JSON.stringify(roles, null, 2)}\n`);
  return { ok: true, cards, roles, parallel: lanes, cardsPath: nt(dir, 'handoff_cards.json'), rolesPath: nt(dir, 'roles.json') };
}

function main(argv) {
  const [cmd, ...rest] = argv; const flags = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i]; else pos.push(rest[i]); }
  const dir = pos[0] ?? '.';
  const run = { doctor: () => runDoctor({ cwd: dir }), graymodel: () => runGraymodel({ targetDir: dir, goal: flags.goal ?? '' }),
    guard: () => runGuard({ targetDir: dir, expectedFiles: flags.expect ? flags.expect.split(',') : [], testCmd: flags['test-cmd'] ?? '' }),
    handoff: () => runHandoff({ targetDir: dir, goal: flags.goal ?? '', parallel: Number(flags.parallel ?? 1) }) }[cmd];
  if (!run) { process.stderr.write('用法: newtype doctor | graymodel [dir] [--goal "..."] | guard [dir] [--expect a,b] [--test-cmd "..."] | handoff [dir] [--parallel N] | probe [dir] [--purpose "..."] [--rounds N] | dlq list|replay <id> | batch --in x --out y [--concurrency 4] [--url u]\n'); return 2; }
  const r = run(); process.stdout.write(`${JSON.stringify(r, null, 2)}\n`); return cmd === 'doctor' || r.ok ? 0 : 1; // doctor 只汇报，Node 版本不够也是退出码 0，结论看 JSON 里的 ok
}
const self = process.argv[1] && (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch (e) { return noteFault('cli#3', e, false); } })();
if (self) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'dlq') mainDlq(argv.slice(1)).then((code) => process.exit(code));
  else if (argv[0] === 'batch') mainBatch(argv.slice(1)).then((code) => process.exit(code)); else if (argv[0] === 'probe') mainProbe(argv.slice(1)).then((code) => process.exit(code));
  else process.exit(main(argv));
}
