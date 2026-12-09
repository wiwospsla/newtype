// tests/unified_physics_world.test.mjs — 统一物理世界：HDC 256-bit 可逆性 / 见微知著观测器 / 防饱和平衡传播 / 四条热路径真接线（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hdcEncode, hdcBind, hdcUnbind, hdcDistance, hdcBundle, createPhysicsWorld, upsertWorldEntity, linkWorldEdge, observeMembranePut, readMembrane, applyEquilibriumProp, compressWorldSeed, computeGlobalIntegrity } from '../core/unified_physics_world.mjs';
import { registerCoderMicrokernelSources } from '../tools/coder_microkernel_sources.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { coldStartRepoToWorld } from '../tools/cold_start_repo.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `upw-${n}-`));
const banana = (caps = ['peel']) => { const w = createPhysicsWorld({ id: 't', selfLocation: 'kitchen', capabilities: caps }); upsertWorldEntity(w, { id: 'banana', affordances: ['peel', 'eat'], reqRef: 'r', membranes: { vision: [1, 0, 0, 0], taste: [0.5, 0.5, 0, 0], mechanics: [0, 0, 1, 1] } }); return w; };

test('⓪ 门禁：<=195 行、零 import、不碰盘', () => {
  const s = src('core/unified_physics_world.mjs');
  assert.ok(s.split(/\r?\n/).length <= 195, `${s.split(/\r?\n/).length} 行`);
  assert.ok(!/^\s*import\s/m.test(s) && !/\bfs\b|writeFile|require\(/.test(s));
});

test('① HDC：256 位；unbind(bind(a,b),b) 与 a 距离 === 0；无关符号距离 ∈ [0.35,0.65]；偶数平局确定性无偏', () => {
  const a = hdcEncode('banana'); assert.equal(a.length, 8); assert.ok(a instanceof Uint32Array);
  assert.deepEqual(hdcEncode('banana'), a, '编码确定');
  let seed = 12345; const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed.toString(36); };
  for (let i = 0; i < 40; i++) { const x = hdcEncode(rnd() + rnd()); const y = hdcEncode(rnd() + rnd());
    assert.equal(hdcDistance(hdcUnbind(hdcBind(x, y), y), x), 0); assert.deepEqual(hdcUnbind(hdcBind(x, y), y), x);
    const d = hdcDistance(x, y); assert.ok(d >= 0.35 && d <= 0.65, `d=${d}`); }
  assert.equal(hdcDistance(a, a), 0);
  const b = hdcEncode('peel'); const t1 = hdcBundle([a, b], 'tie-1'); const diff = a.map((v, i) => (v ^ b[i]) >>> 0);
  assert.deepEqual(hdcBundle([a, b], 'tie-1'), t1, '纯函数可复现'); assert.deepEqual(hdcBundle([a, b], { tieSeed: 'tie-1' }), t1, '字符串第二参数与 {tieSeed} 等价（兼容旧调用）');
  assert.deepEqual(hdcBundle([b, a], 'tie-1'), t1, '规范化摘要与输入顺序无关');
  for (let i = 0; i < 8; i++) assert.equal(((t1[i] ^ a[i]) & ~diff[i]) >>> 0, 0, '一致位原样保留（平局位只在分歧位上取值）');
  assert.notDeepEqual(hdcBundle([a, b], 'tie-2'), t1);
  assert.notDeepEqual(hdcBundle([a, b], { tieSeed: 'tie-1', round: 1 }), t1, '不同 round 的平局位不同，消除跨轮同键相关');
  const dT = hdcDistance(t1, a); assert.ok(dT > 0.15 && dT < 0.35, `平局不偏向任一侧 d=${dT}`);
  assert.deepEqual(hdcBundle([a, a, b]), a, '奇数多数票');
});

test('① HDC 编码：坐标/数字等非字符串种子也各自正交；字符串按原文哈希，不与其 JSON 引号形式混同', () => {
  const p = hdcEncode([1, 2]); const q = hdcEncode([3, 4]); const n = hdcEncode(42);
  assert.deepEqual(hdcEncode([1, 2]), p); assert.deepEqual(hdcEncode(42), n);
  for (const [x, y] of [[p, q], [p, n], [q, n]]) { const d = hdcDistance(x, y); assert.ok(d > 0.35 && d < 0.65, `d=${d}`); }
  assert.deepEqual(hdcEncode({ x: 1, y: 2 }), hdcEncode({ x: 1, y: 2 })); assert.ok(hdcDistance(hdcEncode({ x: 1 }), hdcEncode({ x: 2 })) > 0.35);
  assert.ok(hdcDistance(hdcEncode('a'), hdcEncode('"a"')) > 0.35, '字符串 a 与 JSON 形式 "a" 是不同符号');
});

test('② 见微知著：只喂视觉膜 0.9，共享潜态与味觉/力学膜预测联动；版本单调', () => {
  const w = banana(); const v0 = w.version; const tasteBefore = readMembrane(w, 'banana', 'taste');
  const r = observeMembranePut(w, { entityId: 'banana', membrane: 'vision', observed: 0.9 });
  assert.ok(Math.abs(r.linkedPredictions.vision - 0.9) < 1e-6); assert.ok(Math.abs(r.linkedPredictions.taste - 0.7) < 1e-6);
  assert.ok(r.linkedPredictions.taste > tasteBefore); assert.equal(r.linkedPredictions.mechanics, 0.5, '无关潜态不动');
  assert.deepEqual(w.entities.get('banana').latent, [0.9, 0.5, 0.5, 0.5]); assert.ok(w.version > v0);
  assert.equal(observeMembranePut(w, { entityId: 'ghost' }).error, 'UNKNOWN_ENTITY'); assert.ok(w.blindHoles.some((h) => h.sorry === 'UNKNOWN_ENTITY'));
});

test('② 结合能质量：高实证质量更大、单步扰动更小、误差仍下降；M ∈ [1,2.5)', () => {
  const lo = observeMembranePut(banana(), { entityId: 'banana', membrane: 'vision', observed: 0.9, indepEvidenceCount: 0, verifiedLockCount: 0 });
  const hi = observeMembranePut(banana(), { entityId: 'banana', membrane: 'vision', observed: 0.9, indepEvidenceCount: 10, verifiedLockCount: 5 });
  assert.equal(lo.mass, 1); assert.ok(hi.mass > lo.mass && hi.mass < 2.5);
  const step = (r) => Math.abs(r.latent[0] - r.latentBefore[0]); assert.ok(step(hi) < step(lo));
  assert.ok(lo.errAfter < lo.errBefore && hi.errAfter < hi.errBefore);
  const huge = observeMembranePut(banana(), { entityId: 'banana', membrane: 'vision', observed: 0.9, indepEvidenceCount: 1e9, verifiedLockCount: 1e9 }); assert.ok(huge.mass < 2.5);
});

test('② exactPutGet：写 0.85 / 0.1 后再 get 精确读回；未归一化权重自动归一化不反转残差', () => {
  for (const y of [0.85, 0.1, 1, 0]) for (const m of ['vision', 'taste']) {
    const w = banana(); observeMembranePut(w, { entityId: 'banana', membrane: m, observed: y, exactPutGet: true });
    assert.ok(Math.abs(readMembrane(w, 'banana', m) - y) < 1e-6, `${m} y=${y}`); }
  const w = banana(); const r = observeMembranePut(w, { entityId: 'banana', membraneWeights: [1, 1, 1], observed: 0.9 });
  assert.ok(r.yAfter > r.yHat && r.yAfter <= 0.9 + 1e-12, '朝实测方向走、不越过'); assert.ok(r.errAfter < r.errBefore);
  const r2 = observeMembranePut(banana(), { entityId: 'banana', membraneWeights: [5, 5, 5, 5], observed: 0.1 }); assert.ok(r2.yAfter < r2.yHat && r2.errAfter < r2.errBefore);
});

test('② 回归 A：exactPutGet 下 h[j]===0 的正交维度字节级不动，支撑集维度仍精确读回', () => {
  for (const [mw, y] of [[[1, 0, 0, 0], 0.9], [[1, 0, 0, 0], 0.05], [[0.5, 0.5, 0, 0], 0.1], [[0, 1, 0, 3], 0.95]]) {
    const w = createPhysicsWorld({ id: 'o' }); upsertWorldEntity(w, { id: 'e', latent: [0.2, 0.3, 0.4, 0.6], reqRef: 'r' });
    const before = w.entities.get('e').latent.slice(); const r = observeMembranePut(w, { entityId: 'e', membraneWeights: mw, observed: y, exactPutGet: true });
    const x = w.entities.get('e').latent; const sum = mw.reduce((p, c) => p + c, 0);
    mw.forEach((hj, j) => { if (hj === 0) assert.ok(Object.is(x[j], before[j]), `正交维 ${j} 被污染 ${before[j]} → ${x[j]}`); else assert.notEqual(x[j], before[j], `支撑维 ${j} 应更新`); });
    assert.ok(Math.abs(mw.reduce((p, c, j) => p + (c / sum) * x[j], 0) - y) < 1e-9, `精确读回 y=${y}`); assert.equal(r.mode, 'EXACT_PUTGET');
  }
  const w = createPhysicsWorld(); upsertWorldEntity(w, { id: 'e', latent: [0.5, 0.5, 0.5, 0.5], reqRef: 'r' }); const v = w.version;
  observeMembranePut(w, { entityId: 'e', membraneWeights: [1, 0, 0, 0], observed: 0.5, exactPutGet: true }); assert.deepEqual(w.entities.get('e').latent, [0.5, 0.5, 0.5, 0.5], 'y===yHat 不动'); assert.ok(w.version > v);
});

test('③ 回归 B：mode=cumulative 正负交替 Δ=±1 严格趋零不振荡；闭式 w_t=(w0+0.9ΣΔ)/(1+Σ|Δ|)；Δ=0 精确零更新', () => {
  const w = createPhysicsWorld(); linkWorldEdge(w, { from: 'a', to: 'b', w: 0 }); const on = { a: 1, b: 1 }; const off = { a: 0, b: 0 };
  let sumD = 0; let sumA = 0; const abs = [];
  for (let t = 1; t <= 40; t++) {
    const plus = t % 2 === 1; const r = applyEquilibriumProp(w, plus ? { freeStates: off, nudgedStates: on, mode: 'cumulative' } : { freeStates: on, nudgedStates: off, mode: 'cumulative' });
    sumD += plus ? 1 : -1; sumA += 1; const u = r.updated[0];
    assert.equal(u.delta, plus ? 1 : -1); assert.equal(u.sumDelta, sumD); assert.equal(u.sumAbsDelta, sumA);
    assert.ok(Math.abs(w.edges[0].w - (0.9 * sumD) / (1 + sumA)) < 1e-12, `闭式 t=${t}`); assert.ok(Math.abs(w.edges[0].w) <= 0.9 / (1 + t) * Math.abs(sumD) + 1e-12 && Math.abs(w.edges[0].w) <= 0.9);
    abs.push(Math.abs(w.edges[0].w));
  }
  assert.deepEqual(abs.filter((_, i) => i % 2 === 1), new Array(20).fill(0), '偶数步精确回 0');
  const odd = abs.filter((_, i) => i % 2 === 0); for (let i = 1; i < odd.length; i++) assert.ok(odd[i] < odd[i - 1], `奇数步包络严格递减 ${i}`);
  assert.ok(abs[abs.length - 1] === 0 && odd[odd.length - 1] < 0.03, '趋零');
  const v = w.version; const keep = w.edges[0].w; const z = applyEquilibriumProp(w, { freeStates: { a: 0.3, b: 0.4 }, nudgedStates: { a: 0.3, b: 0.4 }, mode: 'cumulative' });
  assert.equal(z.updated[0].step, 0); assert.equal(w.edges[0].w, keep); assert.equal(w.version, v);
  const w2 = createPhysicsWorld(); linkWorldEdge(w2, { from: 'a', to: 'b', w: -0.95 }); for (let i = 0; i < 6; i++) applyEquilibriumProp(w2, { freeStates: off, nudgedStates: on }); assert.ok(Math.abs(w2.edges[0].w) <= 0.95, '默认=cumulative，|w|<=max(|w0|,0.9)');
  linkWorldEdge(w2, { from: 'a', to: 'b', w: 0 }); applyEquilibriumProp(w2, { freeStates: off, nudgedStates: on }); assert.ok(Math.abs(w2.edges[0].w - 0.45) < 1e-12, '外部改写边权后以新 w0 重开累计');
});

test('② Gibson 可供性：人手含 peel 通过，纯文本 LLM 被拦截；未授权/生命周期不可用也拦截', () => {
  assert.deepEqual(banana(['peel']).entities.get('banana').gibson, ['peel']);
  assert.deepEqual(banana(['text']).entities.get('banana').gibson, []);
  const w = createPhysicsWorld({ capabilities: ['peel'] });
  assert.deepEqual(upsertWorldEntity(w, { id: 'x', affordances: ['peel'], permitted: false, reqRef: 'r' }).entity.gibson, []);
  assert.deepEqual(upsertWorldEntity(w, { id: 'y', affordances: ['peel'], lifecycle: 'retired', reqRef: 'r' }).entity.gibson, []);
  assert.equal(upsertWorldEntity(w, { id: '' }).ok, false);
});

test('③ 平衡传播：连续 20 轮 Δ=1 边权 <= 0.9；起点 1 不上涨；free===nudged 精确零更新；负向对称', () => {
  const w = createPhysicsWorld(); linkWorldEdge(w, { from: 'a', to: 'b', w: 0 }); linkWorldEdge(w, { from: 'c', to: 'd', w: 1 }); linkWorldEdge(w, { from: 'e', to: 'f', w: 0 });
  const free = { a: 0, b: 0, c: 0, d: 0, e: 1, f: 1 }; const nud = { a: 1, b: 1, c: 1, d: 1, e: 0, f: 0 };
  let prev = 0; for (let i = 0; i < 20; i++) { applyEquilibriumProp(w, { freeStates: free, nudgedStates: nud, eta: 0.2 }); const wab = w.edges[0].w; assert.ok(wab <= 0.9 && wab >= prev, `w=${wab}`); prev = wab; }
  assert.ok(prev > 0.85); assert.ok(w.edges[1].w <= 1 && w.edges[1].w < 1); assert.ok(w.edges[2].w >= -0.9);
  const v = w.version; const same = { a: 0.3, b: 0.7, c: 0.2, d: 0.5, e: 0.4, f: 0.1 }; const before = w.edges.map((e) => e.w);
  const r = applyEquilibriumProp(w, { freeStates: same, nudgedStates: { ...same }, eta: 0.2 });
  assert.ok(r.updated.every((u) => u.delta === 0 && u.step === 0)); assert.deepEqual(w.edges.map((e) => e.w), before); assert.equal(w.version, v);
  const big = applyEquilibriumProp(w, { freeStates: free, nudgedStates: nud, eta: 99 }); assert.ok(big.maxAbsW <= 1, 'eta 被夹到 [0,1]');
});

test('④ 浓缩种子 + 全局体检：盲区洞显式暴露，焦点联动预测与可供性随种子输出，只读不改世界', () => {
  const w = banana(); upsertWorldEntity(w, { id: 'orphan' }); linkWorldEdge(w, { from: 'banana', to: 'nowhere', w: 0.3 });
  observeMembranePut(w, { entityId: 'banana', membrane: 'vision', observed: 0.9, indepEvidenceCount: 3 });
  const v = w.version; const s = compressWorldSeed(w, { focusEntityId: 'banana' });
  assert.equal(w.version, v); assert.equal(s.entityCount, 2); assert.equal(s.located, true); assert.deepEqual(s.blindHoles, ['orphan:NO_REQ_REF']);
  assert.deepEqual(s.focus.affordances, ['peel']); assert.deepEqual(s.focus.blocked, ['eat']); assert.equal(s.focus.predictions.vision, 0.728571, 'e=3 → M=1.75：0.5 + 0.4/1.75'); assert.match(s.signature, /^[0-9a-f]{64}$/);
  assert.equal(compressWorldSeed(w).focus, null); assert.deepEqual(compressWorldSeed(w), compressWorldSeed(w));
  const g = computeGlobalIntegrity(w); assert.equal(g.ok, false); assert.equal(g.danglingEdges, 1); assert.equal(computeGlobalIntegrity(createPhysicsWorld()).ok, false);
});

test('④ 微内核真接线：blueprint_flow_sensor 把白模 D 喂观测器，4D 仪表盘注入文本含 M 与联动', () => {
  const board = []; const bus = []; const desired = createDesiredBlueprint({ entities: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], locks: [{ from: 'a', to: 'b' }] });
  const rec = reconcileActualToDesired(desired, { selfLocation: 'x', actualEntities: [{ id: 'a', lod: 300 }] }); const sup = evaluateSupervisorQuota({ history: [{ D: 0.9, stateSig: 's0' }, { D: rec.D, stateSig: 's1' }] });
  registerCoderMicrokernelSources(board, { registerKnowledgeSource: (b, spec) => b.push(spec), emitEffects: (_bus, id, p) => bus.push({ id, p }), effectBus: bus, st: () => ({}), events: [], trace: [], list: (x) => x ?? [], miss: () => [], bpNow: () => ({ rec, sup, desired }) });
  const spec = board.find((s) => s.id === 'blueprint_flow_sensor'); const out = spec.run({});
  assert.ok(out.physics.mass >= 1 && out.physics.mass < 2.5); assert.ok(Math.abs(out.physics.linked.spatial - rec.D) < 1e-5); assert.equal(out.physics.entityCount, 1);
  const inj = bus.flatMap((e) => e.p.effects ?? []).find((e) => e.kind === 'INJECT_STEP'); assert.match(inj.text, /\[4D流动仪表盘\].*物理膜M=1\.\d+ 联动=spatial:/);
  assert.ok(bus.flatMap((e) => e.p.effects ?? []).some((e) => e.kind === 'TELEMETRY' && e.value.physics));
});

test('④ 全链路：coldStart 带 physicsSeed；field-bridge 200 含 unifiedPhysics 且不写盘；/api/metrics 透出 physicsSubstrate；体检全空；world_facade 未动', async (t) => {
  const repo = mk('repo'); const out = mk('out'); const dd = mk('http'); t.after(() => [repo, out, dd].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  fs.mkdirSync(path.join(repo, 'src')); fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const a = 1;\n'); fs.writeFileSync(path.join(repo, 'README.md'), '# demo\n');
  const cs = coldStartRepoToWorld({ repoDir: repo, outDataDir: out }); assert.equal(cs.ok, true);
  assert.equal(cs.physicsSeed.entityCount, 1); { const c = cs.blueprintStatus.counts.converged; const M = 1 + c / (1 + c); assert.ok(Math.abs(cs.physicsSeed.focus.predictions.spatial - (0.5 + (cs.blueprintStatus.D - 0.5) / M)) < 1e-5, '白模 D 作为空间膜实测被观测器吸收（惯性步长 /M）'); }
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const before = fs.readdirSync(dd).sort().join('|');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/field-bridge`); assert.equal(res.status, 200); const j = await res.json(); const u = j.unifiedPhysics;
  assert.equal(u.readOnly, true); assert.equal(u.hdc.bits, 256); assert.equal(u.hdc.bindUnbindDistance, 0); assert.ok(u.hdc.unrelatedDistance > 0.35 && u.hdc.unrelatedDistance < 0.65);
  assert.ok(u.observed.linkedPredictions.taste > 0.5 && u.observed.mass > 1); assert.ok(u.equilibrium.maxAbsW <= 0.9 && u.equilibrium.updated[0].step > 0);
  assert.deepEqual(u.seed.focus.affordances, ['peel']); assert.equal(fs.readdirSync(dd).sort().join('|'), before, '只读端点不许新建文件');
  const m = await (await fetch(`http://127.0.0.1:${port}/api/metrics`)).json(); assert.equal(m.physicsSubstrate.active, true); assert.equal(m.physicsSubstrate.hdcBits, 256); for (const k of ['steps', 'lastDistance', 'triadEnergy']) assert.ok(Number.isFinite(m.physicsSubstrate[k]) && m.physicsSubstrate[k] >= 0, `physicsSubstrate.${k} 必须是有限非负数`);
  for (const [f, re] of [['tools/coder_microkernel_sources.mjs', /observeMembranePut/], ['tools/cold_start_repo.mjs', /compressWorldSeed/], ['cage-app/admin_api.mjs', /applyEquilibriumProp[\s\S]*unifiedPhysics/], ['cage-app/proxy.mjs', /hdcEncode, hdcDistance \} from '\.\.\/core\/unified_physics_world\.mjs'/]]) assert.match(src(f), re, f);
  assert.ok(!/unified_physics_world/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired].map((a) => a.length), [0, 0, 0], JSON.stringify({ r: h.reverseDeps, o: h.orphans, f: h.fakeWired }).slice(0, 600));
});
