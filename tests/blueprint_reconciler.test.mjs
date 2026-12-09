// tests/blueprint_reconciler.test.mjs — 白模对撞 + 结合能质量 + 监控员配额：互斥穷尽 / 严格单调不饱和 / 4 态区分 / 三热路径真接线（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesiredBlueprint, reconcileActualToDesired, updateEntityWithMass, evaluateSupervisorQuota, propagateLockRipple, formatFlowDashboard } from '../core/blueprint_reconciler.mjs';
import { coldStartRepoToWorld } from '../tools/cold_start_repo.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `bp-${n}-`));
const ids = (n, p = 'e') => Array.from({ length: n }, (_, i) => `${p}${i}`);
const bpOf = (n) => createDesiredBlueprint({ entities: ids(n).map((id) => ({ id })) });

test('⓪ 门禁与白模规范化：<=175 行、零 import、不碰盘；去重；空白模报错', () => {
  const s = src('core/blueprint_reconciler.mjs');
  assert.ok(s.split(/\r?\n/).length <= 175 && !/^\s*import\s/m.test(s) && !/from\s+['"]\./.test(s) && !/node:(fs|http|net|child_process)/.test(s));
  assert.deepEqual(createDesiredBlueprint({}), { ok: false, error: 'EMPTY_BLUEPRINT' });
  assert.deepEqual(createDesiredBlueprint({ entities: [{ id: '' }, null] }), { ok: false, error: 'EMPTY_BLUEPRINT' });
  const bp = createDesiredBlueprint({ id: 'x', entities: [{ id: 'a' }, { id: 'a', kind: 'dup' }, { id: 'b', targetLod: 100 }], locks: [{ from: 'a', to: 'b', kind: 'k' }, { from: 'a', to: 'b', kind: 'k' }, { from: '', to: 'b' }] });
  assert.equal(bp.ok, true); assert.equal(bp.entities.length, 2); assert.equal(bp.entities[0].targetLod, 300); assert.equal(bp.entities[0].kind, 'file'); assert.equal(bp.entities[1].targetLod, 100); assert.equal(bp.locks.length, 1);
});

test('① 互斥穷尽 c+d+m=N + 严格单调不饱和 D<1', () => {
  const bp = createDesiredBlueprint({ entities: [{ id: 'ok', targetLod: 300 }, { id: 'low', targetLod: 300 }, { id: 'dr', targetLod: 300 }, { id: 'gone', targetLod: 300 }] });
  const r = reconcileActualToDesired(bp, { selfLocation: 'here', actualEntities: [{ id: 'ok', lod: 300 }, { id: 'low', lod: 299 }, { id: 'dr', lod: 500, drifted: true }, { id: 'extra', lod: 1 }] });
  assert.equal(r.ok, true); assert.equal(r.N, 4);
  assert.deepEqual(r.counts, { converged: 1, drift: 2, missing: 1, orphan: 1 });
  assert.equal(r.counts.converged + r.counts.drift + r.counts.missing, r.N);
  assert.deepEqual([r.convergedIds, r.driftIds, r.missingIds, r.orphanIds], [['ok'], ['low', 'dr'], ['gone'], ['extra']]);
  assert.equal(r.D, (1 + 0.5 * 2 + 1) / (4 + 1 + 1)); assert.deepEqual(r.nextWorkSlot, { id: 'gone', status: 'MISSING' });
  assert.equal(reconcileActualToDesired(bp, { selfLocation: 'x', actualEntities: [{ id: 'ok' }, { id: 'low' }, { id: 'dr', drifted: true }, { id: 'gone' }] }).nextWorkSlot.status, 'DRIFT');
  const all = reconcileActualToDesired(bp, { selfLocation: 'x', actualEntities: ids(0).concat(['ok', 'low', 'dr', 'gone']) });
  assert.equal(all.D, 0); assert.equal(all.nextWorkSlot, null); assert.equal(all.stage, 'ALIGNED');
  // 定位闸
  for (const bad of [null, '', '   ', {}, undefined]) { const g = reconcileActualToDesired(bp, { selfLocation: bad }); assert.equal(g.located, false); assert.equal(g.stage, 'NEED_LOCALIZATION'); assert.equal(g.counts.missing, 4); }
  assert.equal(reconcileActualToDesired(bp, { selfLocation: { file: 'a' } }).located, true);
  // 不饱和：o = N 时 m 从 0 → 1，D 仍严格增大；o = 100N 仍 < 1
  const N = 4; const orph = ids(N, 'o'); const names = ids(N);
  const d0 = reconcileActualToDesired(bpOf(N), { selfLocation: 'x', actualEntities: [...names, ...orph] }).D;
  const d1 = reconcileActualToDesired(bpOf(N), { selfLocation: 'x', actualEntities: [...names.slice(1), ...orph] }).D;
  assert.ok(d1 > d0 && d1 < 1, `${d0} -> ${d1}`);
  const huge = reconcileActualToDesired(bpOf(N), { selfLocation: 'x', actualEntities: ids(100 * N, 'z') });
  assert.equal(huge.counts.missing, N); assert.equal(huge.counts.orphan, 400); assert.ok(huge.D < 1 && huge.D > 0.99);
  const huge2 = reconcileActualToDesired(bpOf(N), { selfLocation: 'x', actualEntities: [...names.slice(1), ...ids(400, 'z')] });
  assert.ok(huge2.D < huge.D && huge2.D < 1, '少一个 missing 仍严格减小');
  assert.equal(reconcileActualToDesired({ ok: false }, {}).ok, false);
});

test('② 有界结合能质量：M∈[1,2.5)，高实证更稳，固定目标严格单调收敛且每步误差收缩 <= 3/5', () => {
  assert.equal(updateEntityWithMass({}).mass, 1);
  const big = updateEntityWithMass({ indepEvidenceCount: 1e9, verifiedLockCount: 1e9 }); assert.ok(big.mass >= 1 && big.mass < 2.5 && big.mass > 2.49);
  assert.equal(updateEntityWithMass({ indepEvidenceCount: -5, verifiedLockCount: 2.9 }).mass, 1 + 2 / 6, '负数夹 0、小数取整（l=2.9→2，l/(2(1+l))=1/3）');
  const zero = updateEntityWithMass({ current: 0, observed: 1 }); const rich = updateEntityWithMass({ current: 0, observed: 1, indepEvidenceCount: 5, verifiedLockCount: 5 });
  assert.ok(rich.next < zero.next && rich.next > 0, '高实证步长更小更稳');
  const cl = updateEntityWithMass({ current: -3, observed: 9 }); assert.ok(cl.next >= 0 && cl.next <= 1);
  let x = 0; const y = 1; let err = y - x;
  for (let k = 0; k < 12; k++) {
    const r = updateEntityWithMass({ current: x, observed: y, indepEvidenceCount: 1e9, verifiedLockCount: 1e9 });
    assert.ok(r.next > x && r.next <= 1, `第 ${k} 步严格上升`);
    const e2 = y - r.next; assert.ok(e2 <= 0.6 * err + 1e-12, `第 ${k} 步误差收缩 ${e2 / err}`); x = r.next; err = e2;
  }
  let z = 1; for (let k = 0; k < 8; k++) { const r = updateEntityWithMass({ current: z, observed: 0.2, indepEvidenceCount: 2, verifiedLockCount: 1 }); assert.ok(r.next < z && r.next >= 0.2); z = r.next; }
});

test('③ 监控员：4 态精准区分 + STALL 跃迁 + 配额不跌破 qMin>=1', () => {
  const S = (...pairs) => evaluateSupervisorQuota({ history: pairs.map(([D, stateSig]) => ({ D, stateSig })) });
  assert.equal(evaluateSupervisorQuota({}).status, 'INIT');
  assert.equal(S([0.5, 'a'], [0, 'b']).status, 'CONVERGED'); assert.equal(S([0, 'a'], [0, 'a']).status, 'CONVERGED', 'D=0 优先于重复');
  assert.equal(S([0.5, 'a'], [0.4, 'a']).status, 'FIXED_POINT');
  assert.equal(S([0.5, 'A'], [0.4, 'B'], [0.5, 'A']).status, 'OSCILLATION_CYCLE');
  const st = S([0.5, 's0'], [0.499, 's1'], [0.498, 's2']); assert.equal(st.status, 'STALL_LOW_PROGRESS'); assert.equal(st.escalateScale, true);
  const ok = S([0.9, 's0'], [0.5, 's1']); assert.equal(ok.status, 'PROGRESSING'); assert.equal(ok.escalateScale, false); assert.equal(ok.nextQuota, 5);
  assert.equal(S([0.5, 's0'], [0.495, 's1']).status, 'SLOW_STEP'); assert.equal(S([0.5, 's0'], [0.495, 's1']).nextQuota, 2);
  assert.equal(S([0.9, 'a'], [0.8, 'b'], [0.5, 'c']).status, 'PROGRESSING', '隔步降幅够大不误判');
  assert.equal(evaluateSupervisorQuota({ history: [{ D: 0.9, stateSig: 'a' }, { D: 0.1, stateSig: 'b' }], currentQuota: 12, qMax: 12 }).nextQuota, 12, 'qMax 封顶');
  let q = 12; for (let i = 0; i < 30; i++) q = evaluateSupervisorQuota({ history: [{ D: 0.5, stateSig: 'a' }, { D: 0.5, stateSig: `b${i}` }], currentQuota: q, qMin: 0 }).nextQuota;
  assert.equal(q, 1, '配额收缩到 1 为止，qMin=0 也被抬到 1');
  assert.equal(evaluateSupervisorQuota({ currentQuota: 1, qMin: -9 }).nextQuota, 1);
});

test('④ 真接线：coldStart 返回 blueprintStatus；field-bridge 200 含 blueprintReconcile；caged_coder 静态真调用；体检全空；world_facade 未动', async (t) => {
  const repo = mk('repo'); const out = mk('out'); t.after(() => { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(repo, 'src')); fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const a = 1;\n'); fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(repo, 'logo.png'), 'x'); fs.writeFileSync(path.join(repo, 'cfg.json'), '{}\n');
  const cs = coldStartRepoToWorld({ repoDir: repo, outDataDir: out }); assert.equal(cs.ok, true);
  const b = cs.blueprintStatus; assert.equal(b.ok, true); assert.equal(b.located, true); assert.equal(b.N, 4);
  assert.equal(b.counts.converged + b.counts.drift + b.counts.missing, 4);
  for (const k of ['code', 'docs', 'config']) assert.ok(b.convergedIds.includes(k), `${k} 已对齐`);
  assert.ok(b.orphanIds.includes('media'), '白模外的媒体资产 = 孤儿'); assert.ok(b.missingIds.includes('tests'), '无测试 = 空腔'); assert.deepEqual(b.nextWorkSlot, { id: 'tests', status: 'MISSING' });
  const dd = mk('http'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const before = fs.readdirSync(dd).sort().join('|');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/field-bridge`); assert.equal(res.status, 200); const j = await res.json();
  const bp = j.blueprintReconcile; assert.equal(bp.ok, true); assert.deepEqual(bp.counts, { converged: 1, drift: 1, missing: 1, orphan: 1 }); assert.equal(bp.D, 0.5);
  assert.equal(bp.supervisor.status, 'PROGRESSING'); assert.equal(fs.readdirSync(dd).sort().join('|'), before, '只读端点不许新建文件');
  const cc = src('tools/caged_coder.mjs');
  assert.match(cc, /import \{[^}]*createDesiredBlueprint[^}]*reconcileActualToDesired[^}]*evaluateSupervisorQuota[^}]*\} from '\.\.\/core\/blueprint_reconciler\.mjs'/);
  assert.match(cc, /createDesiredBlueprint\(\{/); assert.match(cc, /reconcileActualToDesired\(desiredBp/); assert.match(cc, /evaluateSupervisorQuota\(\{ history: bpHistory/);
  assert.match(cc, /finalizeResult = \(patch\) => \(\{ \.\.\.patch, blueprintReconcile: blueprintNow\(\)/); assert.match(cc, /bpTick\(\);/);
  assert.match(src('tools/cold_start_repo.mjs'), /blueprintStatus: coldBlueprintStatus/); assert.match(src('cage-app/admin_api.mjs'), /blueprintReconcile/);
  assert.ok(!/blueprint_reconciler|reconcileActualToDesired/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired].map((a) => a.length), [0, 0, 0], JSON.stringify({ r: h.reverseDeps, o: h.orphans, f: h.fakeWired }).slice(0, 600));
});

const SQ = (ds, extra = {}) => evaluateSupervisorQuota({ history: ds.map((D, i) => ({ D, stateSig: `s${i}` })), ...extra });
const chain = () => createDesiredBlueprint({ entities: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'Z' }], locks: [{ from: 'A', to: 'B', kind: 'k' }, { from: 'B', to: 'C', kind: 'k' }] });

test('⑤ 流动传感与退化检测：远离目标判 REGRESSING（不再误报 STALL）；v / accel / tau 精确', () => {
  const rg = SQ([0.1, 0.05, 0.4]);
  assert.equal(rg.status, 'REGRESSING'); assert.ok(rg.v < -rg.eps, `v=${rg.v}`); assert.equal(rg.escalateScale, true); assert.equal(rg.tau, null);
  assert.equal(SQ([0.1, 0.4]).status, 'REGRESSING', '仅 2 帧也能判远离（不依赖隔步窗口）');
  assert.equal(SQ([0.5, 0.505]).status, 'SLOW_STEP', '小幅回退 <= eps 不算 REGRESSING');
  assert.equal(SQ([0.5, 0.49]).status, 'SLOW_STEP', 'v 恰好 = eps 不算 PROGRESSING');
  const ok = SQ([0.6, 0.4, 0.2]);
  assert.equal(ok.status, 'PROGRESSING'); assert.equal(ok.v, 0.2); assert.equal(ok.vPrev, 0.2); assert.equal(ok.accel, 0); assert.equal(ok.tau, 1); assert.equal(ok.D, 0.2); assert.equal(ok.escalateScale, false);
  const acc = SQ([0.9, 0.8, 0.5]); assert.equal(acc.v, 0.3); assert.equal(acc.vPrev, 0.1); assert.equal(acc.accel, 0.2, '加速度 = v - vPrev'); assert.equal(acc.tau, 1.667);
  const dec = SQ([0.9, 0.5, 0.4]); assert.equal(dec.accel, -0.3);
  const first = SQ([0.7]); assert.equal(first.v, 0); assert.equal(first.accel, 0); assert.equal(first.tau, null); assert.equal(first.vPrev, 0);
  const two = SQ([0.8, 0.6]); assert.equal(two.v, 0.2); assert.equal(two.accel, 0, '不足 3 帧加速度为 0'); assert.equal(two.tau, 3);
  assert.equal(SQ([0.5, 0.5, 0.5]).tau, null, 'v=0 无接触时间');
  assert.equal(evaluateSupervisorQuota({}).D, null); assert.equal(SQ([0]).D, 0);
  assert.equal(evaluateSupervisorQuota({ history: [{ D: 0.5, stateSig: 'a' }, { D: 0.9, stateSig: 'a' }] }).status, 'FIXED_POINT', '状态重现优先于 REGRESSING');
  assert.equal(evaluateSupervisorQuota({ history: [{ D: 0.5, stateSig: 'a' }, { D: 0.4, stateSig: 'b' }, { D: 0.9, stateSig: 'a' }] }).status, 'OSCILLATION_CYCLE');
  const stall = SQ([0.5, 0.505, 0.495]); assert.equal(stall.status, 'STALL_LOW_PROGRESS', '隔步降幅 0.005 <= 2eps 且 v=0.01 未越过 -eps'); assert.equal(stall.escalateScale, true);
  assert.equal(SQ([0.9, 0.8, 0.795]).status, 'SLOW_STEP', '隔步降幅 0.105 > 2eps，本步 v=0.005 <= eps：慢步但不是停滞'); assert.equal(SQ([0.9, 0.8, 0.795]).escalateScale, false);
  assert.equal(rg.nextQuota, 2, '退化时配额按 0.7 收缩：floor(4*0.7)');
  assert.equal(evaluateSupervisorQuota({ history: [{ D: 0.1, stateSig: 'a' }, { D: 0.4, stateSig: 'b' }], eps: 0.5 }).status, 'SLOW_STEP', 'eps 抬高后 -0.3 不算 REGRESSING');
});

test('⑥ 锁链波及（见微知著）+ 一行 4D 仪表盘', () => {
  const bp = chain();
  const r = propagateLockRipple(bp, ['A'], { maxHops: 2 });
  assert.deepEqual(r, { ok: true, seeds: ['A'], impactedIds: ['B', 'C'], hops: 2 }); assert.ok(!r.impactedIds.includes('A'));
  assert.deepEqual(propagateLockRipple(bp, ['A'], { maxHops: 1 }), { ok: true, seeds: ['A'], impactedIds: ['B'], hops: 1 });
  assert.deepEqual(propagateLockRipple(bp, ['A'], { maxHops: 0 }), { ok: true, seeds: ['A'], impactedIds: [], hops: 0 });
  assert.deepEqual(propagateLockRipple(bp, ['A']).impactedIds, ['B', 'C'], '默认 maxHops=2');
  assert.deepEqual(propagateLockRipple(bp, ['C'], { maxHops: 1 }).impactedIds, ['B'], '反向依赖也波及');
  assert.deepEqual(propagateLockRipple(bp, ['B'], { maxHops: 1 }).impactedIds.sort(), ['A', 'C']);
  assert.deepEqual(propagateLockRipple(bp, ['A', 'B'], { maxHops: 2 }).impactedIds, ['C'], '种子互相不算波及');
  assert.deepEqual(propagateLockRipple(bp, ['Z'], { maxHops: 3 }), { ok: true, seeds: ['Z'], impactedIds: [], hops: 0 }, '无锁的孤点波及为空');
  assert.deepEqual(propagateLockRipple(bp, ['A', 'A', '', null, 'nope']).seeds, ['A', 'nope']);
  assert.deepEqual(propagateLockRipple(bp, 'A'), { ok: true, seeds: [], impactedIds: [], hops: 0 });
  assert.deepEqual(propagateLockRipple(bp, ['A'], { maxHops: 9 }).hops, 2, 'hops 取实际走到的最深跳');
  assert.equal(propagateLockRipple(null, ['A']).ok, false); assert.equal(propagateLockRipple({ ok: false }, ['A']).error, 'INVALID_DESIRED'); assert.equal(propagateLockRipple({ ok: true }, ['A']).ok, false);
  const cyc = createDesiredBlueprint({ entities: [{ id: 'A' }, { id: 'B' }], locks: [{ from: 'A', to: 'B' }, { from: 'B', to: 'A' }] });
  assert.deepEqual(propagateLockRipple(cyc, ['A'], { maxHops: 5 }), { ok: true, seeds: ['A'], impactedIds: ['B'], hops: 1 }, '环不重复不死循环');
  const rec = { D: 0.2, nextWorkSlot: { id: 'A', status: 'MISSING' } };
  const line = formatFlowDashboard(rec, SQ([0.6, 0.4, 0.2]), r);
  assert.equal(line, '[4D流动仪表盘] D=0.2 v=0.2 accel=0 τ=1 空腔=A(MISSING) 波及=B,C 状态=PROGRESSING 配额=5');
  assert.ok(line.includes('D=') && line.includes('v=') && line.includes('τ=') && line.includes('B,C') && !line.includes('\n'));
  const rgLine = formatFlowDashboard({ D: 0.4, nextWorkSlot: null }, SQ([0.1, 0.05, 0.4]), null);
  assert.equal(rgLine, '[4D流动仪表盘] D=0.4 v=-0.35 accel=-0.4 τ=∞ 空腔=无 波及=无 状态=REGRESSING 配额=2');
  assert.equal(formatFlowDashboard(null, null), '[4D流动仪表盘] D=NA v=NA accel=NA τ=∞ 空腔=无 波及=无 状态=NA 配额=NA');
  assert.ok(formatFlowDashboard(rec, SQ([0.6, 0.4, 0.2]), { ok: true, impactedIds: [] }).includes('波及=无'));
});

test('⑦ 真接线：caged_coder <= 755 行；bpNow 闭包传入；微内核新源 blueprint_flow_sensor 经 TELEMETRY + INJECT_STEP 实时注入', () => {
  const cc = src('tools/caged_coder.mjs'); assert.ok(cc.split(/\r?\n/).length <= 755, `caged_coder ${cc.split(/\r?\n/).length} 行`);
  assert.match(cc, /bpNow: \(\) => bpLast/); assert.match(cc, /bpLast = \{ rec, sup, desired: desiredBp \}/);
  const mk2 = src('tools/coder_microkernel_sources.mjs');
  assert.match(mk2, /import \{ propagateLockRipple, formatFlowDashboard \} from '\.\.\/core\/blueprint_reconciler\.mjs'/);
  assert.match(mk2, /id: 'blueprint_flow_sensor'/); assert.match(mk2, /kind: 'INJECT_STEP', section: 'blueprint_flow_sensor'/); assert.match(mk2, /formatFlowDashboard\(b\.rec, b\.sup, ripple\)/);
  for (const s of ['REGRESSING', 'STALL_LOW_PROGRESS', 'OSCILLATION_CYCLE', 'CONVERGED']) assert.ok(mk2.includes(s), s);
  assert.ok(!/blueprint_reconciler|propagateLockRipple/.test(src('core/world_facade.mjs')), 'world_facade 未动');
});
