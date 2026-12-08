// tests/field_to_chain_bridge.test.mjs — 场态松弛 ↔ 链态协议 + 立体世界锚定：压缩映射 / 能量守恒 / 失败回执闭环 / 双元互促 / 三能力交叉验证 / 通电（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFieldBridge, evaluateStereoWorldAnchor, computeIntersectionProximity } from '../core/field_to_chain_bridge.mjs';
import { createConduitNet, connectPipe, relaxContractiveField, projectOrthogonalEnergy } from '../core/morphable_conduit_net.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `f2c-${n}-`));
const near = (a, b, m = '') => assert.ok(Math.abs(a - b) < 1e-9, `${m} ${a} != ${b}`);
const rcpt = (b, id, edge, o = {}) => ({ id, ref: { runId: 't', revision: b.state.revision }, stepId: 's1', site: edge, evidenceRef: `ev-${id}`, severity: 1, attribution: [{ edgeId: edge, share: 1 }], ...o });

test('① 门禁：桥 <=175 行、零 import、纯计算不碰盘/网；connectPipe 纤维束参数向下兼容并钳位', () => {
  const s = src('core/field_to_chain_bridge.mjs');
  assert.ok(s.split(/\r?\n/).length <= 175 && !/^\s*import\s/m.test(s) && !/from\s+['"]\./.test(s) && !/node:(fs|http|net|child_process)/.test(s));
  assert.ok(!/field_to_chain_bridge|evaluateStereoWorldAnchor|createFieldBridge/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  const n = createConduitNet(); const d = connectPipe(n, { id: 'd', from: 'a', to: 'b' }).pipe;
  assert.deepEqual([d.bandwidth, d.multiplicity, d.spike], [1, 1, 0]);
  const w = connectPipe(n, { id: 'w', from: 'a', to: 'c', bandwidth: -3, multiplicity: 0.2, spike: 5 }).pipe;
  assert.deepEqual([w.bandwidth, w.multiplicity, w.spike], [0, 1, 1]);
  assert.equal(connectPipe(n, { id: 'x', from: 'a', to: 'a' }).ok, false);
});

test('② relaxContractiveField：高权重高重数环网（含弦与抑制边）单调收敛、不发散、不改原网', () => {
  const n = createConduitNet(); const ring = ['a', 'b', 'c', 'd'];
  ring.forEach((x, i) => connectPipe(n, { id: `r${i}`, from: x, to: ring[(i + 1) % 4], weight: 1, bandwidth: 8, multiplicity: 12, tau: 0, polarity: i === 2 ? -1 : 1 }));
  connectPipe(n, { id: 'chord', from: 'a', to: 'c', weight: 1, bandwidth: 20, multiplicity: 5 });
  const before = JSON.stringify(n); const rho = 0.8;
  const r = relaxContractiveField(n, { bias: { a: 5, c: -5 }, rho, maxIter: 400 });
  assert.equal(r.converged, true); assert.ok(r.residual <= (1 - rho) * 1e-4);
  for (const v of Object.values(r.activations)) assert.ok(Number.isFinite(v) && Math.abs(v) < 1);
  for (let i = 1; i < r.residuals.length; i++) assert.ok(r.residuals[i] <= rho * r.residuals[i - 1] + 1e-12, `第 ${i} 步残差必须按 rho 压缩`);
  assert.notEqual(r.activations.a, 0); assert.equal(JSON.stringify(n), before, '纯只读');
  assert.deepEqual(relaxContractiveField(n, { bias: { a: 5, c: -5 }, rho, maxIter: 400 }), r, '确定性');
  assert.equal(relaxContractiveField(createConduitNet()).converged, true);
});

test('③ projectOrthogonalEnergy：normSq === macroEnergy + discardedEnergy', () => {
  const p = projectOrthogonalEnergy([3, 1, 2, 0]);
  assert.deepEqual([p.normSq, p.macroEnergy, p.discardedEnergy, p.conserved], [14, 9, 5, true]);
  for (const v of [[], [7], [0.1, -0.3, 2.5, 9, -4], ['x', null, 2]]) { const q = projectOrthogonalEnergy(v); near(q.normSq, q.macroEnergy + q.discardedEnergy, JSON.stringify(v)); assert.equal(q.conserved, true); }
  assert.equal(projectOrthogonalEnergy([5, 5, 5]).discardedEnergy, 0);
});

test('④ createFieldBridge：applied/duplicate/stale/invalid + 绕开尖刺与死路 + 热插拔提议器', () => {
  const b = createFieldBridge({ runId: 't' });
  for (const bad of [null, {}, { id: 'x' }, rcpt(b, 'x', 'eA', { evidenceRef: '' }), rcpt(b, 'x', 'eA', { attribution: [] })]) assert.equal(b.applyFailure(bad).status, 'invalid');
  assert.equal(b.state.revision, 0, 'invalid 不动修订号');
  const ok = b.applyFailure(rcpt(b, 'f1', 'eA', { severity: 0.5, attribution: [{ edgeId: 'eA', share: 1, baseCurvature: 0.1 }] }));
  assert.equal(ok.status, 'applied'); near(b.state.spikes.eA, 0.4); near(b.state.curvatures.eA, 0.26); assert.equal(b.state.revision, 1);
  assert.equal(b.applyFailure(rcpt(b, 'f1', 'eA')).status, 'duplicate'); assert.equal(b.state.revision, 1);
  assert.equal(b.applyFailure({ ...rcpt(b, 'f2', 'eA'), ref: { runId: 't', revision: 0 } }).status, 'stale'); near(b.state.spikes.eA, 0.4, 'stale 不改尖刺');
  assert.equal(b.applyFailure(rcpt(b, 'f3', 'eB', { hard: true })).status, 'applied'); assert.deepEqual(b.state.forbidden, ['eB']);
  b.applyFailure(rcpt(b, 'f3b', 'eB', { hard: true, attribution: [{ edgeId: 'eZero', share: 0 }, { edgeId: 'eB', share: 1 }] }));
  assert.deepEqual(b.state.forbidden, ['eB'], 'share=0 的无辜边不许被封禁'); assert.equal(b.scoreRouteEnergy(['eZero']).forbidden, false);
  for (let i = 0; i < 3; i++) b.applyFailure(rcpt(b, `h${i}`, 'eH', { severity: 0.9 })); near(b.state.spikes.eH, 1, '尖刺封顶 1'); assert.ok(b.state.curvatures.eH <= 1);
  const e = b.scoreRouteEnergy(['eA', 'eC'], 1); near(e.energy, 1.4); assert.equal(e.forbidden, false);
  assert.deepEqual([b.scoreRouteEnergy(['eB']).forbidden, b.scoreRouteEnergy(['eB']).hits], [true, ['eB']]);
  const routes = [{ id: 'A', edges: ['eA'], baseEnergy: 1 }, { id: 'B', edges: ['eB'], baseEnergy: 0 }, { id: 'D', edges: ['eD'], baseEnergy: 1.2 }, { id: 'H', edges: ['eH'], baseEnergy: 0.5 }];
  let d = b.propose({ candidateRoutes: routes, holes: ['h0'] });
  assert.equal(d.sketch.routeId, 'D'); assert.equal(d.sketch.source, 'local'); assert.deepEqual(d.forbidden, ['eB']); assert.deepEqual(d.holes, ['h0']); assert.equal(d.ref.revision, b.state.revision);
  b.applyFailure(rcpt(b, 'f4', 'eD')); assert.equal(b.propose({ candidateRoutes: routes }).sketch.routeId, 'A', '新尖刺后自动绕开 D');
  assert.deepEqual(b.propose({ candidateRoutes: [{ id: 'B', edges: ['eB'] }] }).holes, ['NO_SAFE_ROUTE']); assert.equal(b.propose().sketch, null);
  const ext = createFieldBridge({ runId: 't', externalProposer: ({ candidateRoutes }) => ({ id: 'jepa', edges: ['eX'], baseEnergy: 0.1, seen: candidateRoutes.length }) });
  const x = ext.propose({ candidateRoutes: routes }); assert.equal(x.sketch.source, 'external'); assert.equal(x.sketch.routeId, 'jepa');
  ext.applyFailure(rcpt(ext, 'g1', 'eX', { hard: true })); const y = ext.propose({ candidateRoutes: routes });
  assert.equal(y.sketch.source, 'local'); assert.ok(y.holes.includes('EXTERNAL_PROPOSAL_FORBIDDEN:jepa'), '外部提议也必须过 forbidden 门禁');
  const boom = createFieldBridge({ externalProposer: () => { throw new Error('model down'); } }).propose({ candidateRoutes: routes });
  assert.equal(boom.sketch.source, 'local'); assert.ok(boom.holes.some((h) => h.startsWith('EXTERNAL_PROPOSER_ERROR:model down')));
});

test('⑤ dualMetaStep：Lean 锚柱通过→PROMOTE_TO_LEMMAS；反例/缺前置→尖刺 + sorry 洞 + REFINE_FIELD_WITH_SORRY', () => {
  const b = createFieldBridge({ runId: 't' });
  assert.equal(b.dualMetaStep({}).action, 'INVALID'); assert.equal(b.dualMetaStep({ modelProposal: { id: 'm', edges: ['e'] }, leanCheck: {} }).action, 'INVALID');
  const p = b.dualMetaStep({ modelProposal: { id: 'm1', edges: ['eP'] }, leanCheck: { ok: true } });
  assert.equal(p.action, 'PROMOTE_TO_LEMMAS'); assert.deepEqual(b.snapshot().promoted, ['m1']);
  const bad = { modelProposal: { id: 'm2', edges: ['eQ'] }, leanCheck: { ok: false, counterexample: 'x=-1', missingPre: ['h_nonneg'], evidenceRef: 'lean-1' } };
  const r = b.dualMetaStep(bad);
  assert.equal(r.action, 'REFINE_FIELD_WITH_SORRY'); assert.equal(r.failure, 'applied'); assert.deepEqual(r.sorryHoles, ['sorry:h_nonneg']); assert.equal(r.counterexample, 'x=-1');
  near(b.state.spikes.eQ, 0.8); assert.deepEqual(r.forbidden, ['eQ']); assert.equal(b.dualMetaStep(bad).failure, 'duplicate', '同一证据重放不重复打尖刺');
  const soft = b.dualMetaStep({ modelProposal: { id: 'm3', edges: ['eR', 'eS'] }, leanCheck: { ok: false, missingPre: ['hR'], evidenceRef: 'lean-2', severity: 0.5 } });
  assert.deepEqual(soft.forbidden, ['eQ']); near(b.state.spikes.eR, 0.2); assert.ok(soft.sorryHoles.includes('sorry:hR'));
  assert.equal(b.propose({ candidateRoutes: [{ id: 'Q', edges: ['eQ'] }, { id: 'R', edges: ['eR'], baseEnergy: 0 }] }).sketch.routeId, 'R');
});

const ANCHORS = [
  { id: 'lean', pillar: 'LeanPillar', domain: 'math', invariants: ['nonneg', 'monotone'], keywords: ['budget', 'sum'] },
  { id: 'exec', pillar: 'ExecPillar', domain: 'runtime', invariants: ['idempotent'], keywords: ['retry', 'timeout'] },
  { id: 'glue', pillar: 'GluePillar', domain: 'sheaf', invariants: ['cocycle'], keywords: ['view', 'merge'] },
];
const M = (name, result) => ({ name, result });

test('⑥ evaluateStereoWorldAnchor：一场景多重对应 + 见微知著 + 多方法交叉验证', () => {
  const scene = 'Budget sum with retry and merge of views';
  const r = evaluateStereoWorldAnchor({ scene, clues: ['retry storm'], anchors: ANCHORS, methods: [M('logical_proof', 'pass')] });
  assert.deepEqual(r.correspondences.map((c) => c.anchorId).sort(), ['exec', 'glue', 'lean']); assert.ok(r.correspondences.every((c) => c.score > 0 && c.invariants.length > 0));
  assert.deepEqual(Object.fromEntries(r.correspondences.map((c) => [c.anchorId, c.score])), { lean: 1, exec: 0.5, glue: 1 }, '逐柱独立视角，不压成单分数');
  assert.equal(r.abductiveInferences.length, 1, '只有被线索点亮的柱子才推断'); const a = r.abductiveInferences[0];
  assert.equal(a.anchorId, 'exec'); assert.deepEqual(a.hiddenRisks, ['ExecPillar:idempotent']); assert.deepEqual(a.inferredStructure.hiddenInvariants, ['idempotent']);
  const exposed = evaluateStereoWorldAnchor({ scene, clues: ['retry idempotent'], anchors: ANCHORS }).abductiveInferences[0];
  assert.deepEqual([exposed.hiddenRisks, exposed.inferredStructure.exposedInvariants], [[], ['idempotent']]);
  const v = (methods) => evaluateStereoWorldAnchor({ scene, anchors: ANCHORS, methods }).triangulation;
  assert.equal(r.triangulation.verdict, 'SINGLE_METHOD_UNCONFIRMED');
  assert.equal(v([M('logical_proof', 'pass'), M('logical_proof', 'pass')]).verdict, 'SINGLE_METHOD_UNCONFIRMED', '同一方法重复不算独立');
  assert.equal(v([M('a', 'pass'), M('b', 'maybe')]).verdict, 'SINGLE_METHOD_UNCONFIRMED'); assert.equal(v([]).verdict, 'SINGLE_METHOD_UNCONFIRMED');
  const c = v([M('logical_proof', 'pass'), M('physical_exec', 'fail')]); assert.equal(c.verdict, 'CONFLICT_DETECTED'); assert.deepEqual(c.conflictPairs, [{ pass: 'logical_proof', fail: 'physical_exec' }]);
  const ok = v([M('logical_proof', 'pass'), M('physical_exec', 'pass'), { method: 'cross_view_glue', result: 'pass' }]); assert.equal(ok.verdict, 'TRIANGULATED_CONFIRMED'); assert.equal(ok.independentMethods, 3);
  assert.equal(v([M('a', 'fail'), M('b', 'fail')]).verdict, 'ALL_METHODS_REFUTED');
  assert.equal(evaluateStereoWorldAnchor().triangulation.verdict, 'SINGLE_METHOD_UNCONFIRMED');
});

test('⑦ 通电：GET /api/world/field-bridge 200 且 0 字节写盘；接线体检全空；world_facade 未动', async (t) => {
  const dd = mk('http'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const before = fs.readdirSync(dd).sort().join('|');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/field-bridge`); assert.equal(res.status, 200); const j = await res.json();
  assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.equal(j.relax.rho, 0.8); assert.equal(typeof j.relax.converged, 'boolean'); assert.equal(j.orthogonal.conserved, true);
  assert.equal(j.bridge.demo.before, 'A'); assert.equal(j.bridge.demo.applied, 'applied'); assert.equal(j.bridge.demo.after, 'B', '失败回执后端点演示已绕开 A');
  assert.equal(j.bridge.demo.dualMeta.action, 'REFINE_FIELD_WITH_SORRY');
  assert.equal(j.stereo.correspondences.length, 3); assert.equal(j.stereo.triangulation.verdict, 'TRIANGULATED_CONFIRMED');
  assert.equal(fs.readdirSync(dd).sort().join('|'), before, '只读端点不许新建文件');
  const api = src('cage-app/admin_api.mjs');
  assert.match(api, /import \{[^}]*createFieldBridge[^}]*evaluateStereoWorldAnchor[^}]*\} from '\.\.\/core\/field_to_chain_bridge\.mjs'/);
  assert.match(api, /import \{[^}]*relaxContractiveField[^}]*projectOrthogonalEnergy[^}]*\} from '\.\.\/core\/morphable_conduit_net\.mjs'/);
  assert.ok(!/field_to_chain_bridge|relaxContractiveField/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.match(api, /import \{[^}]*computeIntersectionProximity[^}]*\} from '\.\.\/core\/field_to_chain_bridge\.mjs'/);
  assert.equal(j.proximity.status, 'APPROACHING'); assert.equal(j.proximity.readOnly, true); near(j.proximity.D, 0.2); assert.deepEqual(j.proximity.violations, ['lean-nonneg', 'phys-exec'], 'view-glue 距离 0.04<=eps 不算违反柱');
});

const A3 = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const T = (...rows) => rows.map(([a, b, c]) => ({ distances: { a, b, c } }));
const prox = (trajectory, extra = {}) => computeIntersectionProximity({ anchors: A3, trajectory, ...extra });

test('⑧ computeIntersectionProximity：四态顺序 + L∞ 联合距离 + 逐柱动量，不加权平均', () => {
  const reached = prox(T([0.9, 0.6, 0.7], [0.04, 0.05, 0.0]));
  assert.equal(reached.status, 'INTERSECTION_REACHED'); near(reached.D, 0.05, 'D<=eps 含等号'); assert.deepEqual(reached.violations, []);
  const ap = prox(T([0.9, 0.6, 0.7], [0.5, 0.4, 0.3]));
  assert.equal(ap.status, 'APPROACHING'); near(ap.D, 0.5); near(ap.v, 0.4); assert.deepEqual(ap.violations, ['a', 'b', 'c']);
  assert.deepEqual(ap.pillars.map((p) => [p.id, p.d]), [['a', 0.5], ['b', 0.4], ['c', 0.3]]); near(ap.pillars[0].v, 0.4); near(ap.pillars[2].v, 0.4); assert.equal(ap.tradeoff, false);
  assert.equal(prox(T([0.5, 0.4, 0.3], [0.5, 0.4, 0.3])).status, 'STALLED_OR_DIVERGING', 'v=0 不算靠近');
  const div = prox(T([0.3, 0.3, 0.3], [0.6, 0.3, 0.3])); assert.equal(div.status, 'STALLED_OR_DIVERGING'); assert.ok(div.v < 0); assert.equal(div.reason, 'D_INCREASED');
  const two = prox(T([0.9, 0.9, 0.9], [0.8, 0.9, 0.9], [0.8, 0.9, 0.9]));
  assert.equal(two.status, 'STALLED_OR_DIVERGING'); assert.equal(two.stalledSteps, 2, '连续两步未靠近');
  const maxOnly = prox(T([0.9, 0.9, 0.9], [0.8, 0.9, 0.9]));
  near(maxOnly.v, 0, 'D 由最大柱决定：单柱变小但 D 不降则 v=0，绝不取平均'); assert.equal(maxOnly.status, 'STALLED_OR_DIVERGING');
  assert.equal(prox([{ distances: { a: 0.9, b: 0.5, c: 0.5 } }, { distances: { a: 0.04, b: 0.04, c: 0.04 } }], { eps: 0.04 }).status, 'INTERSECTION_REACHED');
});

test('⑨ 拉锯 tradeoff:true 只是信号，不误判空集；有效全域证书才判 EMPTY_INTERSECTION_CONFLICT', () => {
  const tug = prox(T([0.9, 0.2, 0.5], [0.6, 0.4, 0.5]));
  assert.equal(tug.tradeoff, true); assert.notEqual(tug.status, 'EMPTY_INTERSECTION_CONFLICT'); assert.equal(tug.certificate, null);
  assert.ok(tug.v > 0 && tug.pillars[1].v < 0, '总距离降了但 b 柱在退'); assert.equal(tug.status, 'STALLED_OR_DIVERGING'); assert.equal(tug.reason, 'TRADEOFF_PILLAR_REGRESSING');
  const ex = { peerId: 'b', lowerBound: 0.3, proofRef: 'lean:thm-1' };
  const withCert = computeIntersectionProximity({ anchors: [{ id: 'a', exclusion: ex }, { id: 'b' }], trajectory: [{ distances: { a: 0.9, b: 0.4 } }, { distances: { a: 0.5, b: 0.35 } }] });
  assert.equal(withCert.status, 'EMPTY_INTERSECTION_CONFLICT'); assert.equal(withCert.tradeoff, false); assert.equal(withCert.certificate.proofRef, 'lean:thm-1');
  const tugCert = computeIntersectionProximity({ anchors: [{ id: 'a', exclusion: ex }, { id: 'b' }], trajectory: [{ distances: { a: 0.9, b: 0.4 } }, { distances: { a: 0.5, b: 0.6 } }] });
  assert.equal(tugCert.status, 'EMPTY_INTERSECTION_CONFLICT'); assert.equal(tugCert.tradeoff, true, '证书 + 拉锯：交人拍板');
  const weak = computeIntersectionProximity({ anchors: [{ id: 'a', exclusion: { ...ex, lowerBound: 0.05 } }, { id: 'b' }], trajectory: [{ distances: { a: 0.9, b: 0.4 } }, { distances: { a: 0.5, b: 0.3 } }] });
  assert.equal(weak.status, 'APPROACHING', 'lowerBound<=eps 的证书无效，不触发空集判定'); assert.equal(weak.certificate, null);
});

test('⑩ 坏输入显式拒收 + 假证书被轨迹证伪 + 证据不足 status:null', () => {
  const ex = { peerId: 'b', lowerBound: 0.3, proofRef: 'lean:thm-1' };
  const withEx = (e, traj) => computeIntersectionProximity({ anchors: [{ id: 'a', exclusion: e }, { id: 'b' }], trajectory: traj });
  const good = [{ distances: { a: 0.9, b: 0.4 } }, { distances: { a: 0.5, b: 0.35 } }];
  assert.throws(() => withEx(ex, [{ distances: { a: 0.9, b: 0.4 } }, { distances: { a: 0.01, b: 0.01 } }]), /证伪/, '轨迹到达 max(d)<lowerBound = 假证书');
  assert.throws(() => withEx(ex, [{ distances: { a: 0.2, b: 0.1 } }, { distances: { a: 0.9, b: 0.4 } }]), /证伪/, '任一历史帧反证也拒收');
  for (const e of [{ ...ex, peerId: 'a' }, { ...ex, peerId: 'zz' }, { ...ex, proofRef: '' }, { ...ex, lowerBound: NaN }, { ...ex, lowerBound: '0.3' }, null, 'x']) assert.throws(() => withEx(e, good), /证书格式非法/, JSON.stringify(e));
  for (const bad of [NaN, Infinity, -0.1, '0.5', null, undefined]) assert.throws(() => prox(T([0.5, 0.4, 0.3], [bad, 0.4, 0.3])), /距离非法/, String(bad));
  assert.throws(() => prox([{ distances: { a: 0.5, b: 0.4 } }]), /距离非法/, '缺柱');
  assert.throws(() => prox([{ distances: { a: 1, b: 1, c: 1, z: 1 } }]), /未知锚柱/);
  for (const f of [null, {}, { distances: [] }, 3]) assert.throws(() => prox([f]), /缺 distances/);
  assert.throws(() => computeIntersectionProximity({ anchors: [{ id: 'a' }, { id: 'a' }] }), /重复锚柱/);
  assert.throws(() => computeIntersectionProximity({ anchors: [{ id: '' }] }), /缺 id/);
  assert.throws(() => computeIntersectionProximity({ anchors: 'x' }), /必须是数组/); assert.throws(() => computeIntersectionProximity({ trajectory: {} }), /必须是数组/);
  for (const eps of [NaN, -1, '0.05', Infinity]) assert.throws(() => prox(T([1, 1, 1]), { eps }), /eps/, String(eps));
  const one = prox(T([0.9, 0.6, 0.7])); assert.equal(one.status, null); assert.equal(one.reason, 'SINGLE_POINT_NO_MOMENTUM'); assert.equal(one.v, null);
  assert.deepEqual([prox([]).status, prox([]).reason], [null, 'EMPTY_TRAJECTORY']);
  assert.deepEqual([computeIntersectionProximity().status, computeIntersectionProximity().reason], [null, 'NO_ANCHORS']);
  const single = prox(T([0.01, 0.02, 0.03])); assert.equal(single.status, null, '单点即便 D<=eps 也无动量，证据不足不放行');
});

test('⑪ normAttribution：数字字符串 share 不再静默归零，硬冲突不丢失', () => {
  const b = createFieldBridge({ runId: 't' });
  const r = b.applyFailure(rcpt(b, 's1', 'eS', { hard: true, attribution: [{ edgeId: 'eS', share: '0.5' }] }));
  assert.equal(r.status, 'applied'); near(b.state.spikes.eS, 0.4); assert.deepEqual(b.state.forbidden, ['eS'], '字符串 share 的硬冲突必须进 forbidden');
  b.applyFailure(rcpt(b, 's2', 'eT', { hard: true, attribution: { eT: ' 1 ', eU: '0.25' } }));
  near(b.state.spikes.eT, 0.8); near(b.state.spikes.eU, 0.2); assert.deepEqual(b.state.forbidden, ['eS', 'eT', 'eU']);
  b.applyFailure(rcpt(b, 's3', 'eV', { hard: true, attribution: [{ edgeId: 'eV', share: 'abc' }, { edgeId: 'eW', share: '' }, { edgeId: 'eX', share: '   ' }, { edgeId: 'eY', share: '7' }] }));
  assert.deepEqual([b.state.spikes.eV, b.state.spikes.eW, b.state.spikes.eX], [0, 0, 0], '非数字串仍为 0'); assert.ok(!b.state.forbidden.includes('eV') && !b.state.forbidden.includes('eW'));
  near(b.state.spikes.eY, 0.8, '字符串 7 钳位到 1'); assert.ok(b.state.forbidden.includes('eY'));
});

test('⑫ DeepSeek Bug ②：PROMOTE_TO_LEMMAS 同步衰减 spikes，后续轻微回执不能一键复活旧曲率峰值', () => {
  const b = createFieldBridge({ runId: 't' });
  b.applyFailure(rcpt(b, 'p1', 'eHi', { severity: 1 }));
  const peak = b.state.curvatures.eHi; const spike0 = b.state.spikes.eHi; near(spike0, 0.8); near(peak, 0.32);
  const r = b.dualMetaStep({ modelProposal: { id: 'ok1', edges: ['eHi'] }, leanCheck: { ok: true } });
  assert.equal(r.action, 'PROMOTE_TO_LEMMAS'); near(b.state.spikes.eHi, 0.4, 'spike 真实减半'); assert.ok(b.state.curvatures.eHi < peak);
  near(b.state.curvatures.eHi, b.state.baseCurvatures.eHi + 0.4 * b.state.spikes.eHi, '曲率 = base + beta*spike 保持一致'); const promoted = b.state.curvatures.eHi;
  b.applyFailure(rcpt(b, 'p2', 'eHi', { severity: 0.1 }));
  near(b.state.spikes.eHi, 0.48); assert.ok(b.state.spikes.eHi < spike0, '旧尖刺不复活');
  assert.ok(b.state.curvatures.eHi < peak, '轻微失败后曲率仍低于旧峰值'); assert.ok(b.state.curvatures.eHi - promoted < 0.05, '只按轻微回执小幅上涨');
  const fresh = createFieldBridge({ runId: 't' }); fresh.dualMetaStep({ modelProposal: { id: 'ok2', edges: ['eN'] }, leanCheck: { ok: true } });
  assert.deepEqual([fresh.state.spikes.eN, fresh.state.curvatures.eN], [0, 0], '无尖刺边晋升不出现负数/NaN');
});
