// tests/self_calibration_and_oss_fixes.test.mjs — 自认知校准核 + 真跑 expressjs/express 暴露的 3 个 Bug 的修复（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureAgreement, calibrateSelfConfidence, recordCalibrationOutcome, CALIBRATION_CONTRACT } from '../core/self_calibration.mjs';
import { probeUnknownRepo } from '../core/portable_sync.mjs';
import { onboardLegacyRepo } from '../tools/onboard_legacy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `scal-${n}-`));
const mk = (dir, files) => { for (const [rel, c] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } return dir; };
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const EXPRESS_LIKE = { 'package.json': JSON.stringify({ name: 'express-like', main: 'index.js', dependencies: { accepts: '^1.0.0' }, devDependencies: { mocha: '^10.0.0' } }), 'index.js': 'module.exports = {};\n', 'test/app.js': 'it("x", () => {});\n', 'test/support/utils.js': 'exports.a = 1;\n' };

test('① self_calibration <= 195 行且零 import；world_facade 未被塞入校准核且未膨胀；三处真实入口静态 import', () => {
  const s = src('core/self_calibration.mjs');
  assert.ok(s.split('\n').length <= 195, `${s.split('\n').length} 行`);
  assert.ok(!/(?:^|\n)\s*import\b|\bimport\s*\(|\brequire\s*\(/.test(s), '零 import');
  const f = src('core/world_facade.mjs');
  assert.ok(f.split('\n').length <= 220 && !/self_calibration/.test(f), 'world_facade 不许膨胀、不许塞校准核');
  for (const rel of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/self_calibration\.mjs';$/m, `${rel} 缺静态 import`);
});

test('② measureAgreement：主簇一致率 / 分歧熵；空数组 = 零共识；对象键序与大小写空白不影响归簇', () => {
  assert.deepEqual(measureAgreement(), { agreement: 0, dispersion: 1, samples: 0 });
  assert.deepEqual(measureAgreement([]), { agreement: 0, dispersion: 1, samples: 0 });
  assert.deepEqual(measureAgreement(['a', 'a', 'a', 'a']), { agreement: 1, dispersion: 0, samples: 4 });
  assert.deepEqual(measureAgreement(['a', 'a', 'a', 'b']), { agreement: 0.75, dispersion: 0.25, samples: 4 });
  assert.deepEqual(measureAgreement(['a', 'b', 'c', 'd']), { agreement: 0.25, dispersion: 0.75, samples: 4 });
  assert.equal(measureAgreement([' Yes  ok', 'yes ok']).agreement, 1, '大小写/空白归一');
  assert.equal(measureAgreement([{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 9 }]).agreement, 0.6667, '对象按键排序后归簇');
});

test('③ calibrateSelfConfidence：无证据封 0.45 / 缺环境封 0.35 / 历史与分歧压低 / 有据放行；Brier 记账抓出惯性吹牛', () => {
  const boast = calibrateSelfConfidence({ verbalConfidence: 0.99 });
  assert.ok(boast.calibrated <= 0.45 && boast.controlAction === 'PROBE_FIRST', JSON.stringify(boast));
  assert.deepEqual([boast.ok, boast.verbalConfidence, boast.calibrated, boast.overconfidenceGap, boast.capsApplied], [true, 0.99, 0.45, 0.54, ['NO_VERBATIM_EVIDENCE_CAP']]);
  const env = calibrateSelfConfidence({ verbalConfidence: 0.99, envReady: false, hasVerbatimEvidence: true });
  assert.deepEqual([env.calibrated, env.controlAction, env.capsApplied], [0.35, 'ABSTAIN_DEFER', ['ENV_NOT_READY_CAP']]);
  assert.equal(calibrateSelfConfidence({ envReady: false }).calibrated, 0.35, '两个封顶同时命中取更严的 0.35');
  const ok = calibrateSelfConfidence({ verbalConfidence: 0.9, agreement: 1, envReady: true, hasVerbatimEvidence: true });
  assert.deepEqual([ok.calibrated, ok.overconfidenceGap, ok.controlAction, ok.capsApplied], [0.9, 0, 'PROCEED', []]);
  const hist = calibrateSelfConfidence({ verbalConfidence: 0.95, domainHistory: { n: 4, wins: 1 }, agreement: 1, hasVerbatimEvidence: true });
  assert.deepEqual([hist.calibrated, hist.controlAction, hist.capsApplied], [0.55, 'PROCEED', ['HISTORY_WEIGHTED']], '0.6*0.25+0.4*1=0.55');
  const few = calibrateSelfConfidence({ verbalConfidence: 0.95, domainHistory: { n: 2, wins: 0 }, hasVerbatimEvidence: true });
  assert.equal(few.calibrated, 0.95, 'n<3 不采信历史');
  const split = calibrateSelfConfidence({ verbalConfidence: 0.9, agreement: 0.5, hasVerbatimEvidence: true });
  assert.deepEqual([split.calibrated, split.controlAction, split.capsApplied], [0.45, 'PROBE_FIRST', ['AGREEMENT_DISCOUNT']]);
  assert.equal(calibrateSelfConfidence({ verbalConfidence: 0.5, hasVerbatimEvidence: true }).controlAction, 'PROCEED', '边界 0.5 放行');
  assert.equal(calibrateSelfConfidence({ verbalConfidence: 0.2 }).calibrated, 0.2, '本来就低的不被抬高');
  const atCap = calibrateSelfConfidence({ verbalConfidence: 0.45 });
  assert.deepEqual([atCap.calibrated, atCap.overconfidenceGap, atCap.capsApplied], [0.45, 0, []], '恰好等于无证据封顶值：没被压低就不记 CAP 标签');
  const atEnvCap = calibrateSelfConfidence({ verbalConfidence: 0.35, envReady: false });
  assert.deepEqual([atEnvCap.calibrated, atEnvCap.controlAction, atEnvCap.capsApplied], [0.35, 'ABSTAIN_DEFER', []], '恰好等于环境封顶值：不记 CAP 标签，但仍须停手');
  assert.deepEqual(calibrateSelfConfidence({ verbalConfidence: 0.46 }).capsApplied, ['NO_VERBATIM_EVIDENCE_CAP'], '只高 0.01 也要封');
  assert.deepEqual(calibrateSelfConfidence({ verbalConfidence: 0.36, envReady: false, hasVerbatimEvidence: true }).capsApplied, ['ENV_NOT_READY_CAP']);
  assert.deepEqual(Object.keys(CALIBRATION_CONTRACT.controlActions), ['ABSTAIN_DEFER', 'PROBE_FIRST', 'PROCEED']);
  const ledger = { records: [] };
  recordCalibrationOutcome(ledger, { predicted: 0.9, actual: false, domain: 'core' });
  const bad = recordCalibrationOutcome(ledger, { predicted: 0.8, actual: false });
  assert.deepEqual(bad, { brierScore: 0.725, overconfidentRate: 1, count: 2, verdict: 'MISCALIBRATED' });
  const good = recordCalibrationOutcome({ records: [] }, { predicted: 0.9, actual: true });
  assert.deepEqual(good, { brierScore: 0.01, overconfidentRate: 0, count: 1, verdict: 'CALIBRATED' });
  assert.equal(recordCalibrationOutcome({ records: [] }, { predicted: 0.5, actual: true }).brierScore, 0.25);
  assert.equal(recordCalibrationOutcome({ records: [] }, { predicted: 0.5, actual: true }).verdict, 'CALIBRATED', '恰好 0.25 不算失准');
  assert.equal(ledger.records[0].domain, 'core');
});

test('④ Bug①：probeUnknownRepo 识别 test/*.js（express 布局不再误报 0 测试）并标出 missingNodeModules；onboardLegacyRepo 写进 pitfalls', () => {
  const dir = mk(tmp('express'), EXPRESS_LIKE);
  const p = probeUnknownRepo(dir);
  assert.deepEqual(p.testFiles, ['test/app.js'], `support 辅助目录不算测试：${p.testFiles}`);
  assert.deepEqual([p.hasNodeModules, p.missingNodeModules, p.dependencies], [false, true, ['accepts', 'mocha']]);
  const r = onboardLegacyRepo(dir);
  assert.equal(r.ok, true);
  assert.ok(r.briefing.pitfalls.some((x) => /存在依赖但未安装 node_modules，直接运行可能报 MODULE_NOT_FOUND/.test(x)), JSON.stringify(r.briefing.pitfalls));
  assert.ok(!r.briefing.pitfalls.some((x) => /没有任何测试/.test(x)), '不再误报 0 测试');
  assert.ok(r.sceneSummary.nodeIds.some((id) => id.startsWith('test:')) && r.sceneSummary.nodeIds.includes('risk:missing_node_modules'));
  const ready = mk(tmp('ready'), { ...EXPRESS_LIKE, 'node_modules/accepts/index.js': '' });
  const q = probeUnknownRepo(ready);
  assert.deepEqual([q.hasNodeModules, q.missingNodeModules], [true, false], '装了就不报');
  assert.ok(!onboardLegacyRepo(ready).briefing.pitfalls.some((x) => /node_modules/.test(x)));
  assert.equal(probeUnknownRepo(mk(tmp('nodeps'), { 'package.json': '{"name":"a"}' })).missingNodeModules, false, '没有依赖不算缺');
  const legacy = probeUnknownRepo(mk(tmp('legacy'), { 'tests/a.test.mjs': '', 'tests/b.js': '', 'test/c.mjs': '', 'spec/d.spec.js': '', 'tests/fixtures/e.js': '', 'node_modules/x/test/f.js': '' }));
  assert.deepEqual(legacy.testFiles, ['spec/d.spec.js', 'test/c.mjs', 'tests/a.test.mjs', 'tests/b.js']);
});

test('④b dayjs 反例：dependencies 为空、仅 devDependencies 且无 node_modules，不算 missingNodeModules，也不触发 ABSTAIN_DEFER 剥写', () => {
  const dir = mk(tmp('dayjs'), { 'package.json': JSON.stringify({ name: 'dayjs-like', main: 'index.js', dependencies: {}, devDependencies: { jest: '^29' } }), 'index.js': 'module.exports = {};\n', 'test/a.test.js': 'it("x", () => {});\n' });
  const p = probeUnknownRepo(dir);
  assert.deepEqual([p.hasNodeModules, p.missingNodeModules, p.missingDevNodeModules], [false, false, true]);
  assert.deepEqual([p.runtimeDependencies, p.devDependencies, p.dependencies], [[], ['jest'], ['jest']], 'dependencies 仍是两者合并');
  const c = calibrateSelfConfidence({ verbalConfidence: 0.9, agreement: 1, hasVerbatimEvidence: true, envReady: !p.missingNodeModules });
  assert.notEqual(c.controlAction, 'ABSTAIN_DEFER');
  assert.ok(!c.capsApplied.includes('ENV_NOT_READY_CAP'));
  const real = probeUnknownRepo(mk(tmp('rt'), { 'package.json': JSON.stringify({ name: 'r', dependencies: { accepts: '^1' } }) }));
  assert.deepEqual([real.missingNodeModules, real.missingDevNodeModules], [true, false], '有运行时依赖缺 node_modules 仍报');
});

test('⑤ GET /api/world/calibration 免口令只读可调、读 engineer_self.json 真实快照、不写 dataDir', async (t) => {
  const dir = tmp('api');
  fs.writeFileSync(path.join(dir, 'engineer_self.json'), JSON.stringify({ domains: { core: { n: 4, wins: 1 }, tools: { n: 5, wins: 5 } } }));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const j = await getJson(port, '/api/world/calibration');
  assert.equal(j.status, 200, JSON.stringify(j.json).slice(0, 300));
  assert.deepEqual([j.json.ok, j.json.readOnly], [true, true]);
  assert.deepEqual(j.json.contract, JSON.parse(JSON.stringify(CALIBRATION_CONTRACT)));
  assert.deepEqual([j.json.samples.boasting.calibrated, j.json.samples.boasting.controlAction, j.json.samples.envMissing.controlAction, j.json.samples.grounded.controlAction], [0.45, 'PROBE_FIRST', 'ABSTAIN_DEFER', 'PROCEED']);
  const by = Object.fromEntries(j.json.snapshot.domains.map((d) => [d.domain, d]));
  assert.deepEqual([j.json.snapshot.domainCount, by.core.winRate, by.core.calibrated, by.core.controlAction, by.tools.calibrated], [2, 0.25, 0.55, 'PROCEED', 0.9]);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：dataDir 一个字节都没多');
});

/** 假上游：按脚本逐轮返回 tool_calls / 终稿，并记下每次发给笼子的 messages */
const scripted = (plan) => { const bodies = []; let i = 0;
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); const p = plan(i++);
    const message = p.tool ? { role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: p.tool, arguments: JSON.stringify(p.args) } }] } : { role: 'assistant', content: p.text ?? '好了' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) }; };
  return { fetchImpl, bodies }; };

test('⑦ Bug②：confirmationC 由校准核动态算出——缺 node_modules 的工作区被压到 ABSTAIN_DEFER，写在开场简报里；环境就绪的正常任务不受影响', async () => {
  const ws = mk(tmp('ws-missing'), EXPRESS_LIKE); const dd = tmp('dd1');
  const a = scripted(() => ({ text: '只读回答' }));
  await runCagedCodingTask({ task: '只回答一句话，不用改任何文件', workspace: ws, dataDir: dd, fetchImpl: a.fetchImpl });
  const brief = a.bodies[0].messages[0].content;
  assert.match(brief, /\[自认知校准\] 嘴上 1 → 实际 0\.35｜ABSTAIN_DEFER｜ENV_NOT_READY_CAP/, brief);
  assert.match(brief, /\[边界自检\] ASK_HUMAN\/LOW_CONFIRMATION/, '校准值 0.35 < 0.5 必须喂给弃权门禁');
  const ws2 = tmp('ws-ok'); const b = scripted(() => ({ text: '只读回答' }));
  await runCagedCodingTask({ task: '只回答一句话，不用改任何文件', workspace: ws2, dataDir: dd, fetchImpl: b.fetchImpl });
  assert.match(b.bodies[0].messages[0].content, /\[边界自检\] PROCEED\/WITHIN_BOUNDARY/);
  assert.ok(!/自认知校准/.test(b.bodies[0].messages[0].content), '没有任何封顶就不啰嗦');
  const c = scripted(() => ({ text: '短' }));
  await runCagedCodingTask({ task: '嗯', workspace: ws2, dataDir: dd, fetchImpl: c.fetchImpl });
  assert.match(c.bodies[0].messages[0].content, /\[边界自检\] ASK_HUMAN\/LOW_CONFIRMATION/, '任务太短 = 无原文证据 = 0.45 < 0.5');
  for (const d of [ws, ws2, dd]) fs.rmSync(d, { recursive: true, force: true });
});

test('⑧ Bug③：偏差停滞时 dampingActions 真注入 messages；连续只改不测注入换路提示；停滞不解提前 haltedByAlgedonic 停机', async () => {
  const ws = tmp('ws-stall'); const dd = tmp('dd2'); fs.writeFileSync(path.join(ws, 'a.txt'), 'hello\n');
  const s = scripted(() => ({ tool: 'read_file', args: { rel_path: 'a.txt' } }));
  const r = await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, maxSteps: 8, fetchImpl: s.fetchImpl });
  assert.deepEqual([r.ok, r.haltedByAlgedonic, r.error, r.action], [false, true, 'ALGEDONIC_HALT', 'HALT_AND_NOTIFY_HUMAN']);
  assert.ok(r.signals.includes('OSCILLATION_UNRESOLVED'));
  assert.equal(r.steps, 5, '第 2 步起判停滞，连续 4 步后提前停机');
  assert.equal(s.bodies.length, 5, '没有白烧到 maxSteps=8');
  const texts = (k) => JSON.stringify(s.bodies[k].messages);
  assert.ok(!/VSM 阻尼/.test(texts(1)), '第 2 次请求时还没到 3 个点，不应有阻尼');
  assert.match(texts(2), /\[VSM 阻尼\] SWITCH_PATH: 偏差连续 3 步未严格缩小/, '第 3 次请求必须带着阻尼动作');
  assert.ok(r.trace.some((x) => x.damping?.reasons.includes('DEVIATION_STALL')));
  const e = scripted((i) => (i < 3 ? { tool: 'write_file', args: { rel_path: 'out/a.txt', content: `v${i}` } } : { text: '收工' }));
  await runCagedCodingTask({ task: '随便整理一下 out 目录里的内容', workspace: ws, dataDir: dd, maxSteps: 8, fetchImpl: e.fetchImpl });
  assert.ok(!/只改文件没跑测试/.test(JSON.stringify(e.bodies[2].messages)), '连续 2 步不触发');
  assert.match(JSON.stringify(e.bodies[3].messages), /已连续 3 步只改文件没跑测试，先 run_node_test/, '连续 3 步盲改必须被注入换路提示');
  for (const d of [ws, dd]) fs.rmSync(d, { recursive: true, force: true });
});

test('⑧b 停滞误杀修复：每步真编辑 + 报错内容不断变化 = 在进步，8 步不得 ALGEDONIC_HALT；原样重跑同一报错且零编辑仍照停', async () => {
  const ws = tmp('ws-prog'); const dd = tmp('dd3');
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'a.txt'), 'v0');
  fs.writeFileSync(path.join(ws, 'tests', 't.test.mjs'), "import test from 'node:test'; import fs from 'node:fs'; test('bridge', () => { throw new Error('load=' + fs.readFileSync(new URL('../a.txt', import.meta.url), 'utf8')); });\n");
  const env = { ...process.env }; const saved = process.env.NODE_TEST_CONTEXT; delete process.env.NODE_TEST_CONTEXT; // 嵌套 node --test 不能继承父测试上下文
  try {
    const p = scripted((i) => (i % 2 === 0 ? { tool: 'write_file', args: { rel_path: 'a.txt', content: `v${i + 1}` } } : { tool: 'run_node_test', args: { test_files: ['tests/t.test.mjs'] } }));
    const r = await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, maxSteps: 8, fetchImpl: p.fetchImpl });
    assert.notEqual(r.haltedByAlgedonic, true, `进步中的迭代被误杀：${r.error}`);
    assert.notEqual(r.error, 'ALGEDONIC_HALT'); assert.equal(r.steps, 8, '应跑满 maxSteps 而不是被提前强停');
    assert.ok(r.trace.every((x) => !(x.damping && x.damping.stallStreak >= 4)), 'stallStreak 在有进展时必须被清零');
    const q = scripted(() => ({ tool: 'run_node_test', args: { test_files: ['tests/t.test.mjs'] } }));
    const r2 = await runCagedCodingTask({ task: '新建 core/never.mjs 并交付', workspace: ws, dataDir: dd, maxSteps: 10, fetchImpl: q.fetchImpl });
    assert.equal(r2.haltedByAlgedonic, true, '零编辑 + 原样同一报错必须仍被痛觉直通停机'); assert.ok(r2.steps < 10);
  } finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; void env; for (const d of [ws, dd]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('⑨ check_real_wiring：真实仓库 ok:true 且 reverseDeps/orphans/fakeWired 全空（self_calibration 从真实入口可达）', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
