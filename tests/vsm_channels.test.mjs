// tests/vsm_channels.test.mjs — VSM 5 通道双向纵流核 / 真通电 / post_code_audit 历史归档不误报（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { amplifyDownward, unclogSystem2, probeSystem3Star, attenuateUpward, evaluateAlgedonic, vsmSelfCheck, VSM_CONTRACT } from '../core/vsm_channels.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runPostCodeAudit } from '../tools/post_code_audit.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `vsm-${n}-`));
const mk = (dir, files) => { for (const [rel, c] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } return dir; };
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const HEALTHY = {
  'core/world_facade.mjs': "import { a } from './a.mjs';\nexport const f = a;\n",
  'core/a.mjs': 'export const a = 1;\n',
  'cage-app/proxy.mjs': "import { f } from '../core/world_facade.mjs';\nexport const p = f;\n",
  'cage-app/admin_api.mjs': "import { a } from '../core/a.mjs';\nexport const x = a;\n",
  'tools/caged_coder.mjs': "import { f } from '../core/world_facade.mjs';\nexport const c = f;\n",
};

test('① vsm_channels <= 175 行、零 import（无相对/绝对依赖）；world_facade 未被塞入 vsm；两个真实入口静态 import', () => {
  const s = src('core/vsm_channels.mjs');
  assert.ok(s.split('\n').length <= 175, `${s.split('\n').length} 行`);
  assert.ok(!/(?:^|\n)\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(s), '零 import');
  const f = src('core/world_facade.mjs');
  assert.ok(f.split('\n').length <= 220 && !/vsm/i.test(f), 'world_facade 不许膨胀、不许塞 vsm');
  for (const rel of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/vsm_channels\.mjs';$/m, `${rel} 缺 vsm 静态 import`);
  assert.deepEqual(VSM_CONTRACT.channels.map((c) => c.api), ['amplifyDownward', 'unclogSystem2', 'probeSystem3Star', 'attenuateUpward', 'evaluateAlgedonic']);
});

test('② 通道 1 amplifyDownward：空 goal 拒收；信封确定性、去重禁忌、背压上限与非法值回落默认', () => {
  for (const g of ['', '   ', null, undefined]) assert.deepEqual(amplifyDownward(g), { ok: false, error: 'EMPTY_GOAL' });
  const a = amplifyDownward(' 交付 x ', { targetOutputs: ['core\\x.mjs', 'core/x.mjs', ''], capabilityScope: ['read_file', 'read_file'], taboos: ['rm -rf', 'rm -rf', ' ', '碰 facade'], maxParallel: 2, maxSteps: 7 });
  assert.deepEqual([a.ok, a.goal, a.targetOutputs, a.capabilityScope, a.taboos, a.backpressure], [true, '交付 x', ['core/x.mjs'], ['read_file'], ['rm -rf', '碰 facade'], { maxParallel: 2, maxSteps: 7 }]);
  assert.match(a.commitId, /^commit:[0-9a-f]{8}$/);
  const again = amplifyDownward('交付 x', { targetOutputs: ['core/x.mjs'], capabilityScope: ['read_file'] });
  assert.equal(again.commitId, a.commitId, '同目标同交付物同能力 = 同 commitId');
  assert.notEqual(amplifyDownward('交付 y', { targetOutputs: ['core/x.mjs'], capabilityScope: ['read_file'] }).commitId, a.commitId);
  assert.notEqual(amplifyDownward('交付 x', { targetOutputs: ['core/z.mjs'], capabilityScope: ['read_file'] }).commitId, a.commitId);
  assert.notEqual(amplifyDownward('交付 x', { targetOutputs: ['core/x.mjs'], capabilityScope: ['edit_file'] }).commitId, a.commitId);
  assert.deepEqual(amplifyDownward('g').backpressure, { maxParallel: 4, maxSteps: 12 });
  assert.deepEqual(amplifyDownward('g', { maxParallel: 0, maxSteps: -3 }).backpressure, { maxParallel: 4, maxSteps: 12 });
  assert.deepEqual(amplifyDownward('g', { maxParallel: 1, maxSteps: 1 }).backpressure, { maxParallel: 1, maxSteps: 1 }, '边界 1 合法');
  assert.deepEqual(amplifyDownward('g', { maxParallel: 'abc' }).backpressure.maxParallel, 4);
  assert.deepEqual(amplifyDownward('g', { maxParallel: 2.9 }).backpressure.maxParallel, 2);
});

test('③ 通道 2 unclogSystem2：A↔B 震荡 / 偏差停滞 / 背压降并发到 1；正常收敛不误报', () => {
  const osc = unclogSystem2({ stateHashes: ['x', 'a', 'b', 'a'] });
  assert.deepEqual([osc.clogged, osc.reasons, osc.allowedParallel], [true, ['OSCILLATION_AB'], 4]);
  assert.equal(osc.dampingActions.length, 1); assert.match(osc.dampingActions[0], /FREEZE_STATE/);
  assert.deepEqual(unclogSystem2({ stateHashes: ['a', 'a', 'a'] }).reasons, [], 'A-A-A 不是震荡');
  assert.deepEqual(unclogSystem2({ stateHashes: ['a', 'b', 'c'] }).reasons, [], 'A-B-C 不是震荡');
  assert.deepEqual(unclogSystem2({ stateHashes: ['b', 'a'] }).reasons, [], '不足 3 项不判');
  const stall = unclogSystem2({ magnitudes: [3, 2, 2] });
  assert.deepEqual([stall.clogged, stall.reasons], [true, ['DEVIATION_STALL']]); assert.match(stall.dampingActions[0], /SWITCH_PATH/);
  assert.deepEqual(unclogSystem2({ magnitudes: [1, 2, 3] }).reasons, ['DEVIATION_STALL'], '越做越偏也是停滞');
  assert.deepEqual(unclogSystem2({ magnitudes: [3, 2, 1] }).reasons, [], '严格递减 = 在收敛');
  assert.deepEqual(unclogSystem2({ magnitudes: [0, 0, 0] }).reasons, [], '偏差已为 0 不算停滞');
  assert.deepEqual(unclogSystem2({ magnitudes: [1, 5, 3, 2] }).reasons, [], '只看末 3 项：5,3,2 严格递减，前面的 1 不影响');
  assert.deepEqual(unclogSystem2({ magnitudes: [9, 3, 3, 2] }).reasons, ['DEVIATION_STALL'], '末 3 项 3,3,2 非严格递减');
  assert.deepEqual(unclogSystem2({ magnitudes: [3, 2] }).reasons, [], '不足 3 项不判');
  const bp = unclogSystem2({ errorRate: 0.5, maxParallel: 8 });
  assert.deepEqual([bp.clogged, bp.reasons, bp.allowedParallel], [true, ['BACKPRESSURE_THROTTLE'], 1], '边界 0.5 即触发');
  assert.deepEqual(unclogSystem2({ errorRate: 0.49, maxParallel: 8 }), { clogged: false, reasons: [], dampingActions: [], allowedParallel: 8 });
  const all = unclogSystem2({ stateHashes: ['a', 'b', 'a'], magnitudes: [1, 1, 1], errorRate: 1 });
  assert.deepEqual([all.reasons, all.allowedParallel, all.dampingActions.length], [['OSCILLATION_AB', 'DEVIATION_STALL', 'BACKPRESSURE_THROTTLE'], 1, 3]);
  assert.deepEqual(unclogSystem2(), { clogged: false, reasons: [], dampingActions: [], allowedParallel: 4 });
});

test('④ 通道 3 probeSystem3Star：不信自述，缺文件 / 测试红 / FAKE_GREEN / 接线断全部列出', () => {
  const pass = probeSystem3Star({ expectedFiles: ['core/x.mjs'], presentFiles: ['core\\x.mjs'], testPassed: true, mutationVerdict: 'ALL_KILLED', requireMutation: true });
  assert.deepEqual(pass, { ok: true, verdict: 'PASS', failures: [], algedonicTrigger: false });
  assert.deepEqual(probeSystem3Star(), { ok: true, verdict: 'PASS', failures: [], algedonicTrigger: false }, '什么都没要求就通过');
  const miss = probeSystem3Star({ expectedFiles: ['a.mjs', 'b.mjs'], presentFiles: ['a.mjs'] });
  assert.deepEqual([miss.ok, miss.verdict, miss.failures, miss.algedonicTrigger], [false, 'FAIL', ['MISSING_OUTPUT:b.mjs'], true]);
  assert.deepEqual(probeSystem3Star({ testPassed: false }).failures, ['TEST_FAILED']);
  assert.deepEqual(probeSystem3Star({ testPassed: 'yes' }).failures, ['TEST_FAILED'], '只认严格 true，不信自述');
  assert.deepEqual(probeSystem3Star({ mutationVerdict: 'FAKE_GREEN' }).failures, ['FAKE_GREEN']);
  assert.deepEqual(probeSystem3Star({ requireMutation: true }).failures, ['FAKE_GREEN'], '要求变异却没验 = 不算真绿');
  assert.deepEqual(probeSystem3Star({ requireMutation: true, mutationVerdict: 'ALL_KILLED' }).failures, []);
  assert.deepEqual(probeSystem3Star({ mutationVerdict: 'SKIPPED' }).failures, [], '没要求变异就不强求');
  assert.deepEqual(probeSystem3Star({ wiringOk: false }).failures, ['WIRING_BROKEN']);
  const every = probeSystem3Star({ expectedFiles: ['m.mjs'], testPassed: false, mutationVerdict: 'FAKE_GREEN', wiringOk: false });
  assert.deepEqual(every.failures, ['MISSING_OUTPUT:m.mjs', 'TEST_FAILED', 'FAKE_GREEN', 'WIRING_BROKEN']);
});

test('⑤ 通道 4 attenuateUpward：滤噪音；缺 verbatimRef 进 unverified；核销 omittedIds', () => {
  const r = attenuateUpward([
    { surprisal: 0.1, verbatimRef: 'n#1' }, { surprisal: 0.5, verbatimRef: 'edge#1', text: '边界' }, { surprisal: 0.49, verbatimRef: 'n#2' },
    { interventional: true, verbatimRef: 'i#1' }, { failed: true, verbatimRef: 'f#1' }, { commitId: 'c1', verbatimRef: 'c#1' },
    { commitId: 'c2' }, { failed: true }, null, 'junk',
  ], ['c1', 'c2', 'c3']);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.verbatimRef), ['edge#1', 'i#1', 'f#1', 'c#1']);
  assert.deepEqual(r.unverified.map((i) => i.commitId), ['c2', ''], '缺 verbatimRef 绝不冒充已证实');
  assert.deepEqual([r.keptCount, r.droppedCount], [6, 4]);
  assert.deepEqual(r.omittedIds, ['c2', 'c3'], 'c2 只在 unverified 不算核销；c3 没证据');
  assert.equal(r.items[0].text, '边界');
  assert.deepEqual(attenuateUpward(), { ok: true, keptCount: 0, droppedCount: 0, items: [], unverified: [], omittedIds: [] });
  assert.deepEqual(attenuateUpward([], ['x', 'x', ' ']).omittedIds, ['x'], '去重去空');
});

test('⑥ 通道 5 evaluateAlgedonic：任一硬信号直通人；全无才继续；确认度 0.5 边界', () => {
  assert.deepEqual(evaluateAlgedonic(), { escalate: false, signals: [], action: 'CONTINUE' });
  assert.deepEqual(evaluateAlgedonic({ confirmationC: 0.5 }), { escalate: false, signals: [], action: 'CONTINUE' }, '0.5 不算低');
  assert.deepEqual(evaluateAlgedonic({ confirmationC: 0.49 }).signals, ['LOW_CONFIRMATION']);
  assert.deepEqual(evaluateAlgedonic({ redlineHit: true }), { escalate: true, signals: ['REDLINE_HIT'], action: 'HALT_AND_NOTIFY_HUMAN' });
  assert.deepEqual(evaluateAlgedonic({ oscillationUnresolved: true }).signals, ['OSCILLATION_UNRESOLVED']);
  assert.deepEqual(evaluateAlgedonic({ auditFailed: true }).signals, ['AUDIT_FAILED']);
  assert.deepEqual(evaluateAlgedonic({ redlineHit: true, oscillationUnresolved: true, auditFailed: true, confirmationC: 0 }).signals, ['REDLINE_HIT', 'OSCILLATION_UNRESOLVED', 'AUDIT_FAILED', 'LOW_CONFIRMATION']);
  assert.equal(vsmSelfCheck().ok, true, JSON.stringify(vsmSelfCheck()).slice(0, 300));
});

test('⑦ GET /api/world/vsm 免口令只读可调且不写 dataDir', async (t) => {
  const dir = tmp('api'); const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await getJson(port, '/api/world/vsm');
  assert.equal(j.status, 200, JSON.stringify(j.json).slice(0, 300));
  assert.deepEqual([j.json.ok, j.json.readOnly], [true, true]);
  assert.deepEqual(j.json.contract, JSON.parse(JSON.stringify(VSM_CONTRACT)));
  assert.deepEqual(Object.keys(j.json.samples), ['rejected', 'envelope', 'unclog', 'probe', 'upward', 'algedonic']);
  assert.equal(j.json.samples.unclog.allowedParallel, 1);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：dataDir 一个字节都没多');
});

test('⑧ 真通电：caged_coder 交卷返回 JSON 带 vsm 摘要；post_code_audit 对已复位压力不再误报 LOCK_RISK，活跃压力照报', async () => {
  const ws = tmp('ws'); const dd = tmp('dd');
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: '一句话回答' } }] }) });
  const res = await runCagedCodingTask({ task: '只回答一句话：你好吗，不用改任何文件', workspace: ws, dataDir: dd, fetchImpl });
  assert.equal(res.ok, true, JSON.stringify(res).slice(0, 400));
  assert.deepEqual([res.vsm.probe.verdict, res.vsm.algedonic.escalate, res.vsm.unclog.allowedParallel], ['PASS', false, 4]);
  assert.ok(!res.microkernel.sourceIds.length || res.microkernel.sourceIds.includes('vsm_unclog') && res.microkernel.sourceIds.includes('vsm_algedonic'), `微内核池缺 vsm 知识源：${res.microkernel.sourceIds}`);
  assert.ok(res.microkernel.sourceIds.includes('vsm_unclog') && res.microkernel.sourceIds.includes('vsm_algedonic'));
  const dir = mk(tmp('audit'), HEALTHY);
  const reset = mk(tmp('d1'), { 'adaptive_cage.json': JSON.stringify({ pressure: { 'LOCK@a': 1, 'LOCK@b': 0 }, chains: [], events: [{ type: 'LOCK@a', pressure: 8, level: 'L8_LOCKED', detail: '历史归档' }] }) });
  const calm = runPostCodeAudit({ rootDir: dir, dataDir: reset });
  assert.deepEqual(calm.locks, { found: true, risks: [] }, '历史 events 里的 8 / L8_LOCKED 不再误报');
  assert.ok(!calm.findings.some((f) => f.kind === 'LOCK_RISK'));
  const hot = mk(tmp('d2'), { 'adaptive_cage.json': JSON.stringify({ pressure: { 'LOCK@a': 4 }, events: [] }) });
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: hot }).locks.risks, ['$.pressure.LOCK@a=4'], '当前活跃压力 >=4 仍报');
  const lockedNow = mk(tmp('d3'), { 'adaptive_cage.json': JSON.stringify({ state: 'L8_LOCKED', events: [] }) });
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: lockedNow }).locks.risks, ['$.state=L8_LOCKED'], '活跃字段里的 LOCKED 仍报');
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: mk(tmp('d4'), { 'adaptive_cage.json': '{bad' }) }).locks.risks, ['JSON_BROKEN']);
  for (const d of [ws, dd]) fs.rmSync(d, { recursive: true, force: true });
});

test('⑨ check_real_wiring：真实仓库 ok:true 且 reverseDeps/orphans/fakeWired 全空（vsm_channels 从真实入口可达）', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
