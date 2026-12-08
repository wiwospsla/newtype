// tests/field_to_chain_bridge.test.mjs — 场态松弛 ↔ 链态协议 + 立体世界锚定：压缩映射 / 能量守恒 / 失败回执闭环 / 双元互促 / 三能力交叉验证 / 通电（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFieldBridge, evaluateStereoWorldAnchor } from '../core/field_to_chain_bridge.mjs';
import { createConduitNet, connectPipe, relaxContractiveField, projectOrthogonalEnergy } from '../core/morphable_conduit_net.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `f2c-${n}-`));
const near = (a, b, m = '') => assert.ok(Math.abs(a - b) < 1e-9, `${m} ${a} != ${b}`);
const rcpt = (b, id, edge, o = {}) => ({ id, ref: { runId: 't', revision: b.state.revision }, stepId: 's1', site: edge, evidenceRef: `ev-${id}`, severity: 1, attribution: [{ edgeId: edge, share: 1 }], ...o });

test('① 门禁：桥 <=155 行、零 import、纯计算不碰盘/网；connectPipe 纤维束参数向下兼容并钳位', () => {
  const s = src('core/field_to_chain_bridge.mjs');
  assert.ok(s.split(/\r?\n/).length <= 155 && !/^\s*import\s/m.test(s) && !/from\s+['"]\./.test(s) && !/node:(fs|http|net|child_process)/.test(s));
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
});
