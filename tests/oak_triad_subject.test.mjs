// tests/oak_triad_subject.test.mjs — OaK 元主体 × 接势顺流 × 三元反对称凯莱嵌合：公式对抗 + 真接线端到端（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeMomentumRide, createOakSubject, evaluateOakFeatures, spawnRewardRespectingSubtasks, evaluateOptionPromotion, stepTriadCayley } from '../core/oak_triad_subject.mjs';
import { registerCoderMicrokernelSources } from '../tools/coder_microkernel_sources.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { resetSharedPhysicsWorld } from '../core/unified_physics_world.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `oak-${n}-`));
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);
const nrm = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

test('① 接势顺流：顺势零出力；侧漂被精确抵消且 ||u||<=uMax；预算耗尽不除零；阻抗匹配', () => {
  const free = computeMomentumRide({ envSlope: [2, 0], targetDir: [3, 0], uMax: 1 });
  assert.equal(free.a, 0); assert.equal(free.uNorm, 0); assert.deepEqual(free.u, [0, 0]); assert.equal(free.ridesFree, true);
  const d = computeMomentumRide({ envSlope: [0.2, 0.5], targetDir: [1, 0], uMax: 1 });
  near(d.a, 0.8); near(d.u[0], 0.8); near(d.u[1], -0.5); near(d.gPerp[1] + d.u[1], 0); assert.ok(d.uNorm <= 1 + 1e-9);
  const big = computeMomentumRide({ envSlope: [0, 5], targetDir: [1, 0], uMax: 1 });
  assert.ok(big.u.every(Number.isFinite)); assert.ok(big.uNorm <= 1 + 1e-9);
  assert.throws(() => computeMomentumRide({ targetDir: [0, 0] }), /INVALID_TARGET/);
  let s = 12345; const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 * 6 - 3; };
  for (let i = 0; i < 500; i++) { const U = Math.abs(rnd()); const r = computeMomentumRide({ envSlope: [rnd(), rnd(), rnd()], targetDir: [rnd(), rnd(), 1], uMax: U }); assert.ok(r.uNorm <= U + 1e-9, `||u||=${r.uNorm} U=${U}`); }
  assert.equal(computeMomentumRide({ zIn: 1, zExt: 1 }).zMatch, 1); assert.equal(computeMomentumRide({ zIn: 7, zExt: 7 }).zMatch, 1);
  assert.ok(computeMomentumRide({ zIn: 1, zExt: 9 }).zMatch < 1); assert.equal(computeMomentumRide({ zIn: 0, zExt: 1 }).zMatch, 0);
  near(computeMomentumRide({ zIn: 1, zExt: 1, incidentEnergy: 5 }).absorbedEnergy, 5); assert.equal(computeMomentumRide({ zIn: 1, zExt: 1, incidentEnergy: -5 }).absorbedEnergy, 0);
});

test('② OaK：n=30 全胜不死锁晋升；n=10 胜 8 不晋升；误差门；单轮最多剪 1 个重复特征；盲区自动立子任务', () => {
  const ok = evaluateOptionPromotion({ trials: 30, wins: 30, errors: Array(30).fill(0) });
  assert.equal(ok.status, 'PROMOTED_TO_OPTION'); assert.equal(ok.promote, true); near(ok.pBinom, Math.pow(0.8, 30), 1e-12); assert.ok(ok.pBinom <= 0.05 / 3);
  const small = evaluateOptionPromotion({ trials: 10, wins: 8, errors: Array(10).fill(0) });
  assert.equal(small.promote, false); assert.equal(small.successGateOk, false); assert.equal(small.status, 'HOLD_SUCCESS_GATE');
  const bad = evaluateOptionPromotion({ trials: 30, wins: 30, errors: Array(30).fill(0.5) });
  assert.equal(bad.successGateOk, true); assert.equal(bad.errorGateOk, false); assert.equal(bad.promote, false);
  assert.equal(evaluateOptionPromotion({ trials: 30, wins: 30, errors: [0, 0] }).promote, false, 'errors 长度必须等于 n');
  assert.equal(evaluateOptionPromotion().promote, false);
  const sub = createOakSubject({ features: ['dup1', 'dup2', 'good'] });
  const none = evaluateOakFeatures(sub, { marginals: { dup1: 0, dup2: 0, good: 0.6 }, n: 10 }); assert.deepEqual(none.prunedIds, [], '小样本置信半径大，不乱剪');
  const r1 = evaluateOakFeatures(sub, { marginals: { dup1: 0, dup2: 0, good: 0.6 }, n: 1e6 });
  assert.equal(r1.prunedIds.length, 1); assert.equal(sub.pruned.length, 1); assert.deepEqual(sub.features.map((f) => f.id).sort(), ['dup2', 'good']); assert.deepEqual(r1.deferredIds, ['dup2']);
  const r2 = evaluateOakFeatures(sub, { marginals: { dup2: 0, good: 0.6 }, n: 1e6 }); assert.equal(r2.prunedIds.length, 1); assert.deepEqual(sub.features.map((f) => f.id), ['good']);
  assert.ok(sub.features[0].age >= 2);
  const sp = spawnRewardRespectingSubtasks(sub, { blindHoles: [{ id: 'hB_nonneg', kind: 'sorry' }, { id: 'loop1', kind: 'beta1' }], highResidualEntities: [{ id: 'core', residual: 0.5 }], humanGoal: '修好登录' });
  assert.equal(sp.spawned, 3); assert.equal(sub.subtasks[0].kind, 'sorry'); assert.equal(sub.subtasks[0].humanGoal, '修好登录'); assert.ok(sub.subtasks.every((t) => t.priority >= 0 && t.priority <= 1));
  assert.ok(sub.subtasks.some((t) => t.kind === 'beta1')); assert.equal(spawnRewardRespectingSubtasks(sub, { blindHoles: [{ id: 'hB_nonneg', kind: 'sorry' }] }).spawned, 0, '重复盲区不重复立项');
});

test('③ 三元凯莱：无阻尼 50 步精确守恒；r>0 逐步严格收缩；恒定外力 100 步有界收敛', () => {
  const J = { jAW: 0.7, jLA: 0.4, jWL: 0.9, h: 0.3 }; let z = [1, 2, 3]; const e0 = 0.5 * nrm(z) ** 2;
  for (let i = 0; i < 50; i++) { const s = stepTriadCayley({ z, ...J }); assert.equal(s.mode, 'CONSERVATIVE'); assert.equal(s.ok, true); z = s.zNext; }
  assert.ok(Math.abs(0.5 * nrm(z) ** 2 - e0) < 1e-10, '凯莱变换正交，不像显式欧拉虚增能量');
  z = [1, 2, 3]; for (let i = 0; i < 60; i++) { const s = stepTriadCayley({ z, ...J, r: 0.2 }); assert.equal(s.mode, 'DISSIPATIVE'); assert.ok(s.normAfter < s.normBefore); z = s.zNext; }
  const b = [1, -1, 0.5]; const r = 0.5; z = [5, -4, 3]; let prev = z; let maxN = 0;
  for (let i = 0; i < 100; i++) { prev = z; z = stepTriadCayley({ z, ...J, h: 0.2, r, b }).zNext; maxN = Math.max(maxN, nrm(z)); assert.ok(z.every(Number.isFinite)); }
  assert.ok(maxN <= nrm([5, -4, 3]) + 2 * nrm(b) / r + 1e-9, `有界 ${maxN}`); assert.ok(nrm(z.map((x, i) => x - prev[i])) < 5e-3, '收敛到不动点');
  assert.equal(stepTriadCayley({ z: [1, 2, 3], ...J, h: 0 }).zNext.join(), '1,2,3');
  const asym = stepTriadCayley({ z: [1, 0, 0], jAW: 1, h: 0.5, rA: 0.2, rW: 0.1, rL: 0 }); assert.ok(asym.energyAfter < asym.energyBefore);
});

test('④ 真接线：微内核 blueprint_flow_sensor 带 OaK 遥测；GET /api/world/field-bridge 带 oakTriad 且不写盘；体检全空；world_facade 未动', async (t) => {
  const core = src('core/oak_triad_subject.mjs'); assert.ok(core.split(/\r?\n/).length <= 195); assert.ok(!/^\s*import\s|require\(|node:fs|writeFile/m.test(core), '零 import、不写盘');
  assert.match(src('tools/coder_microkernel_sources.mjs'), /import \{[^}]*computeMomentumRide[^}]*spawnRewardRespectingSubtasks[^}]*stepTriadCayley[^}]*\} from '\.\.\/core\/oak_triad_subject\.mjs'/);
  assert.match(src('cage-app/admin_api.mjs'), /import \{[^}]*computeMomentumRide[^}]*evaluateOptionPromotion[^}]*stepTriadCayley[^}]*createOakSubject[^}]*spawnRewardRespectingSubtasks[^}]*\} from '\.\.\/core\/oak_triad_subject\.mjs'/);
  assert.ok(!/oak_triad/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  const specs = {}; const sent = []; const desired = createDesiredBlueprint({ id: 't', goal: 'g', entities: [{ id: 'core' }, { id: 'api' }, { id: 'tests' }] });
  const rec = reconcileActualToDesired(desired, { selfLocation: 't', actualEntities: [{ id: 'core', lod: 300 }, { id: 'api', lod: 100 }, { id: 'extra' }] });
  const sup = evaluateSupervisorQuota({ history: [{ D: 0.9, stateSig: 's0' }, { D: rec.D, stateSig: 's1' }] });
  const fn = () => ({}); const list = (x) => (Array.isArray(x) ? x : []);
  registerCoderMicrokernelSources({}, { registerKnowledgeSource: (_b, s) => { specs[s.id] = s; }, emitEffects: (_bus, id, p) => sent.push({ id, p }), effectBus: {}, st: () => ({}), events: [], trace: [], task: '修好登录', list, miss: () => [], nicheBubble: '', jitFeed: () => ({ count: 0 }), jitFed: new Set(), lastErr: () => '', vsmUnclog: fn, morphNow: fn, closureNow: fn, entrenchNow: fn, bpNow: () => ({ rec, sup, desired }) });
  const out = specs.blueprint_flow_sensor.run({}); assert.ok(out.oakTriad.subtasks >= 1, '缺失实体被自动立成子任务'); assert.ok(Number.isFinite(out.oakTriad.energy)); assert.ok(out.oakTriad.rideU <= 1 + 1e-9);
  const inj = sent.flatMap((s) => s.p.effects ?? []).find((e) => e.kind === 'INJECT_STEP' && e.section === 'blueprint_flow_sensor'); assert.match(inj.text, /OaK三元E=.*接势a=.*自生子任务=\d+/);
  const dd = mk('http'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const before = fs.readdirSync(dd).sort().join('|');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/field-bridge`); assert.equal(res.status, 200); const j = await res.json();
  assert.equal(j.oakTriad.readOnly, true); assert.equal(j.oakTriad.promotion.status, 'PROMOTED_TO_OPTION'); assert.equal(j.oakTriad.triad.mode, 'CONSERVATIVE'); assert.ok(j.oakTriad.ride.uNorm <= 1 + 1e-9); assert.ok(j.oakTriad.subtasks.count >= 1);
  assert.equal(fs.readdirSync(dd).sort().join('|'), before, '只读端点不许新建文件');
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

const mkSources = (bpNow) => {
  const specs = {}; const fn = () => ({}); const list = (x) => (Array.isArray(x) ? x : []);
  registerCoderMicrokernelSources({}, { registerKnowledgeSource: (_b, s) => { specs[s.id] = s; }, emitEffects: () => {}, effectBus: {}, st: () => ({}), events: [], trace: [], task: 't', list, miss: () => [], nicheBubble: '', jitFeed: () => ({ count: 0 }), jitFed: new Set(), lastErr: () => '', vsmUnclog: fn, morphNow: fn, closureNow: fn, entrenchNow: fn, bpNow });
  return specs;
};

test('⑤ 空指针与缺失 D 语义：bpNow 返回 undefined 不抛；D 缺失按最大未收敛 1，绝不当 0', () => {
  resetSharedPhysicsWorld('default'); // 共享活世界跨测试/跨探测保留 blueprint 潜态；每次探测必须从干净世界起步才可比
  const specs = mkSources(() => undefined);
  assert.doesNotThrow(() => specs.blueprint_flow_sensor.canTrigger({ cognition: { risk: {} } }));
  assert.doesNotThrow(() => specs.blueprint_flow_sensor.urgency({}));
  assert.equal(specs.blueprint_flow_sensor.canTrigger({ cognition: { risk: {} } }), false);
  assert.equal(specs.blueprint_flow_sensor.run({}), null, 'b 缺失时安全返回 null');
  assert.ok(specs.belief_retract_dryrun && specs.scene_overlay_dryrun, '微内核挂出 retractPremise / applyOverlayLayer 只读知识源');
  assert.equal(specs.belief_retract_dryrun.canTrigger({ cognition: { risk: { failed: true } } }), false, '没有信念库不举手');
  const desired = createDesiredBlueprint({ id: 't', goal: 'g', entities: [{ id: 'core' }, { id: 'api' }] });
  const rec = reconcileActualToDesired(desired, { selfLocation: 't', actualEntities: [{ id: 'core', lod: 300 }] });
  const sup = evaluateSupervisorQuota({ history: [{ D: 0.9, stateSig: 's0' }, { D: rec.D, stateSig: 's1' }] });
  const spatialOf = (D) => { resetSharedPhysicsWorld('default'); const s = mkSources(() => ({ rec: { ...rec, D }, sup, desired })); return s.blueprint_flow_sensor.run({}).physics.linked.spatial; };
  const missing = spatialOf(undefined); const nan = spatialOf(Number.NaN); const one = spatialOf(1); const zero = spatialOf(0);
  assert.equal(String(missing), String(one), 'D 缺失 == D=1');
  assert.equal(String(nan), String(one), 'D=NaN == D=1');
  assert.notEqual(String(missing), String(zero), '缺失绝不等同完美收敛 0');
});

test('⑥ 端到端：主网关真实请求驱动 physicsSubstrate 流动（steps>=2，triadEnergy 有限非负）', async (t) => {
  assert.match(src('cage-app/proxy.mjs'), /import \{[^}]*stepTriadCayley[^}]*\} from '\.\.\/core\/oak_triad_subject\.mjs'/);
  const dd = mk('flow'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const m0 = await (await fetch(`http://127.0.0.1:${port}/api/metrics`)).json(); assert.equal(m0.physicsSubstrate.steps, 0);
  for (const p of ['/v1/models', '/v1/models?x=2']) { const r = await fetch(`http://127.0.0.1:${port}${p}`); await r.text(); }
  const j = await (await fetch(`http://127.0.0.1:${port}/api/metrics`)).json();
  assert.equal(j.physicsSubstrate.active, true); assert.equal(j.physicsSubstrate.hdcBits, 256);
  assert.ok(j.physicsSubstrate.steps >= 2, `steps=${j.physicsSubstrate.steps}`);
  assert.ok(Number.isFinite(j.physicsSubstrate.triadEnergy) && j.physicsSubstrate.triadEnergy >= 0);
  assert.ok(Number.isFinite(j.physicsSubstrate.lastDistance) && j.physicsSubstrate.lastDistance > 0, '两次不同请求的 HDC 位移应 >0');
});
