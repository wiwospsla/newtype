// Batch 5E 反假绿硬验收：盲扔任意外部目录，只传目录不传 artifacts，真实读盘取证 + 4 块接盘 + 三轴输入易用性
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverProjectFiles, collectProjectEvidence, takeoverScan, runNeuralIntentGovernance } from '../cage-app/compute_space_plan.mjs';
import { diagnoseMessAndContinue, partitionMessIntoSectors } from '../cage-app/mess_to_clarity_engine.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const INTENT = { text: '做一个离线记账工具', goals: ['做一个离线记账工具'] };
const diag = (root, extra = {}) => diagnoseMessAndContinue({ rootDir: root, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [], ...extra });
const lineOf = (file, re) => fs.readFileSync(file, 'utf8').split(/\r?\n/).findIndex((l) => re.test(l)) + 1;

test('5E-01 任意随机多层目录全命中 + 跳过 node_modules/data；空目录诚实 INSUFFICIENT_EVIDENCE', () => {
  const root = tmp('5e_rand_');
  put(root, 'pkg_alpha/nested/deep/ledger.mjs', 'export function add() {}\n'); put(root, 'app/x.py', 'def f(): pass\n');
  put(root, 'node_modules/bad/i.js', 'x'); put(root, 'data/skip.json', '{}'); put(root, 'big.json', 'a'.repeat(600 * 1024));
  const d = discoverProjectFiles(root); const rels = d.files.map((f) => f.rel).sort();
  assert.deepEqual(rels, ['app/x.py', 'pkg_alpha/nested/deep/ledger.mjs']); assert.equal(d.evidenceStatus, 'SUFFICIENT');
  const empty = tmp('5e_empty_'); assert.equal(discoverProjectFiles(empty).evidenceStatus, 'INSUFFICIENT_EVIDENCE');
  const p = partitionMessIntoSectors({ rootDir: empty }); assert.equal(p.evidenceStatus, 'INSUFFICIENT_EVIDENCE'); assert.ok(!/牵连很少|不会引发连锁/.test(p.globalPicture.humanSummary)); assert.match(p.globalPicture.humanSummary, /INSUFFICIENT_EVIDENCE/);
  const r = diag(empty); assert.equal(r.evidenceStatus, 'INSUFFICIENT_EVIDENCE'); assert.equal(r.status, 'NEEDS_WORK'); assert.ok(r.residual.some((x) => x.startsWith('INSUFFICIENT_EVIDENCE')));
  assert.ok(partitionMessIntoSectors({ rootDir: root }).sectors.some((s) => s.id === 'repo:pkg_alpha'));
});

test('5E-02 纯盲测：artifacts:[] 自动检出 4 类问题且给真实 file:line', () => {
  const root = tmp('5e_mess_'); const f1 = path.join(root, 'src/ledger.mjs'); const f2 = path.join(root, 'src/sync.mjs'); const f3 = path.join(root, 'src/store.mjs');
  put(root, 'src/ledger.mjs', "import fs from 'node:fs';\nexport function addEntry(e) {\n  // TODO 真正实现记账\n  throw new Error('TODO');\n}\n");
  put(root, 'src/sync.mjs', "export async function sync() {\n  const r = await fetch('https://example.com/api');\n  return r.json();\n}\n");
  put(root, 'src/store.mjs', "import fs from 'node:fs';\nexport function save(d) {\n  fs.writeFileSync('ledger.json', JSON.stringify(d));\n}\n");
  put(root, 'REPORT.md', '# 报告\n\n全部完成，测试全绿。\n');
  const r = diag(root, { constraints: ['no_network'] }); const at = (kind) => r.deviations.filter((d) => d.kind === kind);
  assert.equal(r.status, 'NEEDS_WORK');
  const net = at('DRIFTED')[0]; assert.equal(net.file, 'src/sync.mjs'); assert.equal(net.line, lineOf(f2, /fetch\(/)); assert.match(net.snippet, /fetch\(/); assert.equal(net.severity, 'HIGH');
  const dat = at('DATA_RELIABILITY_RISK')[0]; assert.equal(dat.file, 'src/store.mjs'); assert.equal(dat.line, lineOf(f3, /writeFileSync/));
  const stub = at('ABANDONED'); assert.ok(stub.some((d) => d.file === 'src/ledger.mjs' && d.line === lineOf(f1, /throw new Error/)), JSON.stringify(stub));
  const fake = at('FAKE_DONE')[0]; assert.equal(fake.file, 'REPORT.md'); assert.equal(fake.line, 3);
  assert.equal(diag(root).deviations.some((d) => d.kind === 'DRIFTED'), false, '无禁联网约束时外联不当违规');
});

test('5E-03 四块接盘输出：P0 先于 P1 先于 P2；干净项目零误报', () => {
  const root = tmp('5e_four_');
  put(root, 'src/ledger.mjs', "export function addEntry(e) {\n  return e;\n}\nexport const total = (xs) => xs.length;\n"); put(root, 'src/ledger.test.mjs', "test('记账 addEntry 返回条目', () => {});\n");
  put(root, 'src/sync.mjs', "export const s = () => fetch('https://x.io');\n"); put(root, 'src/todo.mjs', "export function g() { /* x */ }\n// FIXME later\nexport function h() { throw new Error('TODO'); }\n"); put(root, 'REPORT.md', 'all tests passed\n');
  const r = diag(root, { constraints: [{ id: 'no_network' }] });
  assert.ok(r.inferredIntent.length >= 1); for (const i of r.inferredIntent) { assert.ok(i.intent && i.evidence.length && i.evidence[0].file && i.evidence[0].line > 0); assert.equal(typeof i.confidence, 'number'); assert.equal(typeof i.conflictsWithUser, 'boolean'); }
  assert.ok(r.inferredIntent.some((i) => i.evidence.some((e) => e.file === 'src/ledger.mjs')));
  assert.deepEqual(r.adoptedIntent.goals, INTENT.goals); assert.ok(r.residual[0].startsWith('GOAL:')); assert.ok(r.residual.some((x) => x.startsWith('DEVIATION:DRIFTED src/sync.mjs:1')));
  const pr = r.recoveryPlan.map((p) => p.priority); assert.ok(pr.length >= 3); assert.deepEqual(pr, [...pr].sort()); assert.equal(pr[0], 'P0'); assert.equal(pr.at(-1), 'P2');
  for (const p of r.recoveryPlan) assert.ok(p.file && p.line > 0 && p.action && p.verify && p.rollback);
  const clean = tmp('5e_clean_'); put(clean, 'lib/ledger.mjs', "import fs from 'node:fs';\nexport function save(f, d) {\n  const t = f + '.tmp';\n  fs.writeFileSync(t, JSON.stringify(d));\n  fs.renameSync(t, f);\n}\n"); put(clean, 'README.md', '记账工具，说明文档。\n');
  const c = diag(clean, { constraints: ['no_network'] }); assert.equal(c.deviations.length, 0, JSON.stringify(c.deviations)); assert.equal(c.recoveryPlan.length, 0); assert.equal(c.evidenceStatus, 'SUFFICIENT');
});

test('5E-04 三轴输入易用性：缺 Z 只报 Z 缺口且 toolCalls===0；补齐放行；精确键兼容', () => {
  let n = 0; const ACTION = { id: 'a1', intention: '修', goalContribution: '通', permission: { allowed: true }, consistency: '一致', verification: 'node --test', traceability: 'q#1' };
  const run = (intentPoints) => runNeuralIntentGovernance({ goal: '记账', utterance: '记账', intentPoints, candidateAction: ACTION, executor: () => { n++; return { actualEntities: ['a1'] }; }, verifier: () => ({ ok: true, evidence: 'exit 0' }), expectedEntities: ['a1'] });
  const XF = ['src/ledger.mjs', '个人用户', '本地运行']; const YF = ['为什么要记账', '目标记账', '删除步骤', '日志证据']; const ZF = ['前提假设', '严禁联网', '异常回滚', '跑通测试验收'];
  const r = run({ X: XF, Y: YF });
  assert.equal(r.ok, false); assert.equal(r.blockedAt, 'L4_VOID_CHECK'); assert.equal(r.toolCalls, 0); assert.equal(n, 0);
  assert.deepEqual([...r.holes].sort(), ['Z:acceptance', 'Z:boundary', 'Z:exception', 'Z:premise']); assert.ok(r.holes.every((h) => h.startsWith('Z:')));
  const ok = run({ X: XF, Y: YF, Z: ZF }); assert.equal(ok.ok, true); assert.equal(ok.status, 'DONE'); assert.equal(n, 1);
  assert.equal(run(['X:object', 'X:role', 'X:scene', 'Y:motive', 'Y:goal', 'Y:task', 'Y:evidence', 'Z:premise', 'Z:boundary', 'Z:exception', 'Z:acceptance']).ok, true);
  assert.deepEqual(run({ X: ['object'], Y: ['motive', 'goal', 'task', 'evidence'], Z: ['premise', 'boundary', 'exception', 'acceptance'] }).holes, ['X:role', 'X:scene']);
  assert.equal(run({}).holes.length, 11);
});

test('5E-05 四处漏洞反例：Z:[随便] 不绕过 / 明示意图禁联网 / conflictsWithUser 不误杀 / writeFileSync+JSON.stringify 必报 P0', () => {
  let n = 0; const ACTION = { id: 'a1', intention: '修', goalContribution: '通', permission: { allowed: true }, consistency: '一致', verification: 'node --test', traceability: 'q#1' };
  const XF = ['src/ledger.mjs', '个人用户', '本地运行']; const YF = ['为什么要记账', '目标记账', '删除步骤', '日志证据'];
  const r = runNeuralIntentGovernance({ goal: '记账', utterance: '记账', intentPoints: { X: XF, Y: YF, Z: ['随便'] }, candidateAction: ACTION, executor: () => { n++; return { actualEntities: ['a1'] }; }, verifier: () => ({ ok: true, evidence: 'x' }), expectedEntities: ['a1'] });
  assert.equal(r.ok, false); assert.equal(r.blockedAt, 'L4_VOID_CHECK'); assert.equal(r.toolCalls, 0); assert.equal(n, 0);
  assert.deepEqual([...r.holes].sort(), ['Z:acceptance', 'Z:boundary', 'Z:exception', 'Z:premise']);
  const sx = runNeuralIntentGovernance({ goal: '记账', utterance: '记账', intentPoints: { X: XF, Y: YF, Z: [{ slot: 'Z:boundary', text: 'x' }, 'Z:premise', 'exception', '验收'] }, candidateAction: ACTION, executor: () => ({ actualEntities: ['a1'] }), verifier: () => ({ ok: true, evidence: 'x' }), expectedEntities: ['a1'] });
  assert.equal(sx.ok, true, '精确键/结构化对象仍可命中');

  const root = tmp('5e_fix4_');
  put(root, 'src/ledger.mjs', "export function addEntry(e) {\n  throw new Error('TODO');\n}\n");
  put(root, 'src/sync.mjs', "export const s = () => fetch('https://x.io');\n");
  put(root, 'src/store.mjs', "import fs from 'node:fs';\nexport function save(file, list) {\n  fs.writeFileSync(file, JSON.stringify(list));\n}\n");
  const d = diagnoseMessAndContinue({ rootDir: root, dataDir: tmp('5e_data_'), explicitUserIntent: { text: '做记账工具，严禁联网', goals: ['做记账工具，严禁联网'] }, artifacts: [], constraints: [] });
  const net = d.deviations.find((x) => x.kind === 'DRIFTED'); assert.ok(net && net.file === 'src/sync.mjs' && net.line === 1, JSON.stringify(d.deviations));
  const of = (file) => d.inferredIntent.find((i) => i.evidence.some((e) => e.file === file));
  assert.equal(of('src/ledger.mjs').conflictsWithUser, false); assert.equal(of('src/sync.mjs').conflictsWithUser, true);
  const dat = d.deviations.find((x) => x.kind === 'DATA_RELIABILITY_RISK'); assert.ok(dat && dat.priority === 'P0' && dat.file === 'src/store.mjs' && dat.line === 3, JSON.stringify(d.deviations));
  for (const k of ['DRIFTED', 'DATA_RELIABILITY_RISK', 'ABANDONED']) assert.ok(d.deviations.some((x) => x.kind === k), k);
});

test('5E-06 逐点原子性：同文件上段合法 .tmp+renameSync、下段裸 writeFileSync 必报 P0 且只报下段', () => {
  const root = tmp('5e_atomic_');
  put(root, 'src/store.mjs', "import fs from 'node:fs';\nexport function good(f, d) {\n  const t = f + '.tmp';\n  fs.writeFileSync(t, JSON.stringify(d));\n  fs.renameSync(t, f);\n}\nexport function bad(f, x) {\n  fs.writeFileSync(f, JSON.stringify(x));\n}\n");
  const f = path.join(root, 'src/store.mjs');
  const d = diagnoseMessAndContinue({ rootDir: root, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const hits = d.deviations.filter((x) => x.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(hits.length, 1, JSON.stringify(hits)); assert.equal(hits[0].priority, 'P0'); assert.equal(hits[0].file, 'src/store.mjs'); assert.equal(hits[0].line, lineOf(f, /writeFileSync\(f,/));
  assert.equal(d.status, 'NEEDS_WORK');
  // 反例：.tmp 字样只在无关 rename 里、或 JSON 内容里含 'tmp'，不得放行
  const root2 = tmp('5e_decoy_');
  put(root2, 'src/decoy.mjs', "import fs from 'node:fs';\nexport function decoy() {\n  fs.writeFileSync('a.json', JSON.stringify({ note: 'tmp' }));\n  fs.renameSync('other.tmp', 'other.json');\n}\n");
  const d2 = diagnoseMessAndContinue({ rootDir: root2, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h2 = d2.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h2.length, 1, JSON.stringify(h2)); assert.equal(h2[0].priority, 'P0'); assert.equal(h2[0].file, 'src/decoy.mjs');
  // 反例：注释里的 renameSync（单行 // 与块级 /* */）不得把裸写伪装成原子写
  const root3 = tmp('5e_comment_');
  put(root3, 'src/line.mjs', "import fs from 'node:fs';\nexport function a(f, dest, x) {\n  fs.writeFileSync(f, JSON.stringify(x)); // fs.renameSync(f, dest)\n}\n");
  put(root3, 'src/block.mjs', "import fs from 'node:fs';\nexport function b(f, dest, x) {\n  fs.writeFileSync(f, JSON.stringify(x));\n  /* fs.renameSync(f, dest) */\n}\n");
  const d3 = diagnoseMessAndContinue({ rootDir: root3, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h3 = d3.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h3.length, 2, JSON.stringify(h3)); assert.ok(h3.every((y) => y.priority === 'P0'), JSON.stringify(h3));
  assert.deepEqual(h3.map((y) => y.file).sort(), ['src/block.mjs', 'src/line.mjs']);
  // 反例：6 行跨窗口块注释，闭合 */ 落在 4 行窗口之外，中间夹着 renameSync 仍不得放行；行号必须精确
  const root4 = tmp('5e_span_');
  put(root4, 'src/after.mjs', "import fs from 'node:fs';\nexport function c(f, dest, x) {\n  fs.writeFileSync(f, JSON.stringify(x));\n  /* 注释开始\n     fs.renameSync(f, dest)\n     说明1\n     说明2\n     说明3 */\n}\n");
  put(root4, 'src/before.mjs', "import fs from 'node:fs';\n/* 头部长注释\n   说明1\n   说明2\n   说明3 */ export function e(f, dest, x) {\n  fs.writeFileSync(f, JSON.stringify(x)); /* 尾部\n     fs.renameSync(f, dest)\n     说明1\n     说明2\n     说明3 */\n}\n");
  put(root4, 'src/str.mjs', "import fs from 'node:fs';\nexport function s(f, x) {\n  const u = 'http://x.io/*'; fs.writeFileSync(f, JSON.stringify(x));\n}\n");
  const d4 = diagnoseMessAndContinue({ rootDir: root4, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h4 = d4.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.deepEqual(h4.map((y) => y.file).sort(), ['src/after.mjs', 'src/before.mjs', 'src/str.mjs'], JSON.stringify(h4));
  assert.ok(h4.every((y) => y.priority === 'P0'), JSON.stringify(h4));
  assert.equal(h4.find((y) => y.file === 'src/after.mjs').line, 3); assert.equal(h4.find((y) => y.file === 'src/before.mjs').line, 6); assert.equal(h4.find((y) => y.file === 'src/str.mjs').line, 3);
  // 反例：字符串字面量里的伪 renameSync 不得把裸写伪装成原子写；真实 .tmp+renameSync 仍放行
  const root5 = tmp('5e_strlit_');
  put(root5, 'src/fake.mjs', "import fs from 'node:fs';\nexport function f(f, dest, x) {\n  fs.writeFileSync(f, JSON.stringify(x)); const log = 'fs.renameSync(f, dest)';\n}\n");
  put(root5, 'src/real.mjs', "import fs from 'node:fs';\nexport function r(x) {\n  fs.writeFileSync('a.tmp', JSON.stringify(x)); fs.renameSync('a.tmp', 'a.json');\n}\n");
  const d5 = diagnoseMessAndContinue({ rootDir: root5, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h5 = d5.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h5.length, 1, JSON.stringify(h5)); assert.equal(h5[0].file, 'src/fake.mjs'); assert.equal(h5[0].priority, 'P0'); assert.equal(h5[0].line, 3);
  // 反例：字符串里的 'writeJsonAtomic(' 伪调用不得放行同一行的裸写
  const root6 = tmp('5e_wja_');
  put(root6, 'src/tip.mjs', "import fs from 'node:fs';\nexport function t(f) {\n  fs.writeFileSync(f, JSON.stringify({ tip: 'use writeJsonAtomic(f, x)' }));\n}\n");
  const d6 = diagnoseMessAndContinue({ rootDir: root6, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h6 = d6.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h6.length, 1, JSON.stringify(h6)); assert.equal(h6[0].file, 'src/tip.mjs'); assert.equal(h6[0].priority, 'P0'); assert.equal(h6[0].line, 3);
  // 反例：同一行 writeJsonAtomic(a, x) 不得放行同行的裸 fs.writeFileSync(b, ...)
  const root7 = tmp('5e_mixed_');
  put(root7, 'src/mixed.mjs', "import fs from 'node:fs';\nimport { writeJsonAtomic } from './safe_io.mjs';\nexport function m(a, b, x, y) {\n  writeJsonAtomic(a, x); fs.writeFileSync(b, JSON.stringify(y));\n}\n");
  const d7 = diagnoseMessAndContinue({ rootDir: root7, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h7 = d7.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h7.length, 1, JSON.stringify(h7)); assert.equal(h7[0].file, 'src/mixed.mjs'); assert.equal(h7[0].priority, 'P0'); assert.equal(h7[0].line, 4);
  // 反例：同一行先 renameSync(b, c) 再 writeFileSync(b, ...)，rename 先于写入，不得放行
  const root8 = tmp('5e_order_');
  put(root8, 'src/order.mjs', "import fs from 'node:fs';\nexport function o(b, c, y) {\n  fs.renameSync(b, c); fs.writeFileSync(b, JSON.stringify(y));\n}\n");
  const d8 = diagnoseMessAndContinue({ rootDir: root8, dataDir: tmp('5e_data_'), explicitUserIntent: INTENT, artifacts: [] });
  const h8 = d8.deviations.filter((y) => y.kind === 'DATA_RELIABILITY_RISK');
  assert.equal(h8.length, 1, JSON.stringify(h8)); assert.equal(h8[0].file, 'src/order.mjs'); assert.equal(h8[0].priority, 'P0'); assert.equal(h8[0].line, 3);
});

test('5E-07 证据状态：全读失败/超大跳过 INSUFFICIENT_EVIDENCE；部分读失败 PARTIAL 且记入 residual', () => {
  const big = tmp('5e_big_'); put(big, 'huge.json', 'a'.repeat(600 * 1024));
  assert.equal(collectProjectEvidence(big).evidenceStatus, 'INSUFFICIENT_EVIDENCE');
  const root = tmp('5e_partial_'); put(root, 'a.mjs', 'export const a = 1;\n'); put(root, 'b.mjs', 'export const b = 2;\n');
  const failAll = () => { throw new Error('EACCES'); };
  const all = collectProjectEvidence(root, { readFile: failAll });
  assert.equal(all.evidenceStatus, 'INSUFFICIENT_EVIDENCE'); assert.equal(all.readFilesCount, 0); assert.equal(all.readErrors, 2);
  const failB = (p, e) => { if (String(p).endsWith('b.mjs')) throw new Error('EACCES'); return fs.readFileSync(p, e); };
  const part = collectProjectEvidence(root, { readFile: failB });
  assert.equal(part.evidenceStatus, 'PARTIAL'); assert.equal(part.readFilesCount, 1); assert.equal(part.readErrors, 1);
  assert.equal(collectProjectEvidence(root).evidenceStatus, 'SUFFICIENT');
  assert.ok(takeoverScan({ rootDir: big }).residual.some((x) => x.startsWith('INSUFFICIENT_EVIDENCE')));
});
