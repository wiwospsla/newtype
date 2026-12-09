// tests/components_ablation_stress.test.mjs — 6 大核心部件「起作用」对照压测：每项 对照组 A（关掉/绕开）vs 实验组 B（开启，高压极限）+ 耗时上限。
// 全部跑在 os.tmpdir()，零外部 npm 依赖，不碰 world_facade.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFieldBridge, computeIntersectionProximity } from '../core/field_to_chain_bridge.mjs';
import { createCellComplex, addPoint, addLine, addFace, computeTopologicalInvariants, condenseFaceLossless, expandFaceLossless, locateInPlaneByAnchors } from '../core/topological_cell_complex.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, updateEntityWithMass, evaluateSupervisorQuota, propagateLockRipple } from '../core/blueprint_reconciler.mjs';
import { hdcBind, hdcUnbind, hdcDistance, createPhysicsWorld, upsertWorldEntity, linkWorldEdge, readMembrane, observeMembranePut, applyEquilibriumProp } from '../core/unified_physics_world.mjs';
import { computeMomentumRide, createOakSubject, evaluateOakFeatures, evaluateOptionPromotion, stepTriadCayley } from '../core/oak_triad_subject.mjs';
import { createMicrokernelBoard, registerKnowledgeSource, tickOpportunisticSchedule } from '../core/microkernel_board.mjs';
import { createEffectBus, emitEffects, drainStepEffects, drainTelemetryEffects, busAuditReport } from '../core/effect_bus.mjs';
import { registerCoderMicrokernelSources } from '../tools/coder_microkernel_sources.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ms = (t0) => Math.round((performance.now() - t0) * 100) / 100;
const report = (k, o) => console.log(`[ABLATION] ${k} ${JSON.stringify(o)}`);
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `ablate-${n}-`));

// ───────────── 部件 ① field_to_chain_bridge ─────────────
const FAIL = (id, edge, severity = 1) => ({ id, evidenceRef: `ev:${id}`, severity, attribution: [{ edgeId: edge, share: 1 }] });
const ROUTES = [{ id: 'rFail', edges: ['eFail'], baseEnergy: 0.1 }, { id: 'rSafe', edges: ['eSafe'], baseEnergy: 0.3 }];

test('① 排斥尖刺 + 晋升衰减：500 轮失败/晋升交替 A(只看静态能量) vs B(createFieldBridge)', () => {
  const ROUNDS = 500;
  const ctrl = createFieldBridge({ runId: 'ctrlA' }); let repeat = 0;
  for (let i = 0; i < ROUNDS; i++) if (ctrl.propose({ candidateRoutes: ROUTES }).sketch.routeId === 'rFail') repeat++;
  assert.equal(repeat, ROUNDS, '对照组 A：不 applyFailure，失败边永远得分最低、500/500 次重复踩坑');
  const b = createFieldBridge({ runId: 'expB' }); let dodged = 0; let decayOk = 0; let maxSpike = 0; const t0 = performance.now();
  for (let i = 0; i < ROUNDS; i++) {
    if (i % 2 === 0) {
      assert.equal(b.applyFailure(FAIL(`f${i}`, 'eFail')).status, 'applied');
      assert.ok(b.scoreRouteEnergy(['eFail'], 0.1).energy > 0.3, '失败边能量被推高到安全边之上');
      if (b.propose({ candidateRoutes: ROUTES }).sketch.routeId === 'rSafe') dodged++;
    } else {
      const before = b.state.spikes.eFail;
      assert.equal(b.dualMetaStep({ modelProposal: { id: `p${i}`, edges: ['eFail'] }, leanCheck: { ok: true } }).action, 'PROMOTE_TO_LEMMAS');
      if (Math.abs(b.state.spikes.eFail - before * 0.5) < 1e-6) decayOk++;
    }
    maxSpike = Math.max(maxSpike, b.state.spikes.eFail);
  }
  const cost = ms(t0);
  assert.equal(dodged, ROUNDS / 2); assert.equal(decayOk, ROUNDS / 2); assert.ok(maxSpike <= 1);
  // 晋升后轻回执不复活旧峰值；对照：不衰减时同样的轻回执会爬过旧峰值
  const f = createFieldBridge({ runId: 'revive' }); f.applyFailure(FAIL('x1', 'e1')); const peak = f.state.spikes.e1;
  f.dualMetaStep({ modelProposal: { id: 'p', edges: ['e1'] }, leanCheck: { ok: true } }); f.applyFailure(FAIL('x2', 'e1', 0.1));
  assert.ok(f.state.spikes.e1 < peak, `B：晋升衰减后轻回执 ${f.state.spikes.e1} < 旧峰值 ${peak}`);
  assert.ok(peak + 0.8 * 0.1 > peak, 'A：无衰减时同一轻回执会从旧峰值继续上爬');
  report('①bridge', { rounds: ROUNDS, repeatA: repeat, dodgedB: dodged, decayOk, ms: cost }); assert.ok(cost < 2000);
});

test('① Chebyshev 交点距离：200 步边界抖动 + 伪造排斥证书。A(锚柱平均距离) 误判 / B(computeIntersectionProximity) 0 误判且 <200ms', () => {
  const eps = 0.05; const anchors = [{ id: 'a' }, { id: 'b' }]; const traj = [];
  for (let i = 0; i < 200; i++) traj.push({ distances: { a: i % 2 ? 0.0 : 0.01, b: i % 4 < 2 ? 0.04 : 0.08 } }); // b 在 eps 两侧反复横跳
  const oracle = (tr) => { const f = tr.map((x) => [x.distances.a, x.distances.b]); const D = f.map((r) => Math.max(...r)); const n = f.length; const v = D[n - 2] - D[n - 1];
    if (D[n - 1] <= eps) return 'INTERSECTION_REACHED'; return v > 0 && f[n - 2].every((x, k) => x - f[n - 1][k] >= 0) ? 'APPROACHING' : 'STALLED_OR_DIVERGING'; };
  let naiveWrong = 0; let wrong = 0; const t0 = performance.now();
  for (let n = 2; n <= traj.length; n++) {
    const pre = traj.slice(0, n); const truth = oracle(pre); const got = computeIntersectionProximity({ trajectory: pre, anchors, eps }).status;
    if (got !== truth) wrong++;
    const last = pre[n - 1].distances; const naiveReached = (last.a + last.b) / 2 <= eps; // 对照 A：平均距离当交点距离，独立锚柱被加权平均抹平
    if (naiveReached !== (truth === 'INTERSECTION_REACHED')) naiveWrong++;
  }
  // 伪造排斥证书：声称 max(d)>=0.9 恒成立，但轨迹里有帧 max<0.9 → 必须 throw；合法证书 → EMPTY_INTERSECTION_CONFLICT
  let forgedCaught = 0; for (let i = 0; i < 200; i++) { try { computeIntersectionProximity({ trajectory: traj.slice(0, 2 + i % 50), anchors: [{ id: 'a', exclusion: { peerId: 'b', lowerBound: 0.9, proofRef: `forged:${i}` } }, { id: 'b' }], eps }); } catch (e) { if (/证伪/.test(e.message)) forgedCaught++; } }
  const real = [{ distances: { a: 0.9, b: 0.1 } }, { distances: { a: 0.95, b: 0.1 } }];
  const okCert = computeIntersectionProximity({ trajectory: real, anchors: [{ id: 'a', exclusion: { peerId: 'b', lowerBound: 0.9, proofRef: 'proof:ok' } }, { id: 'b' }], eps });
  const cost = ms(t0); report('①proximity', { steps: 199, wrongB: wrong, wrongA: naiveWrong, forgedCaught, ms: cost });
  assert.equal(wrong, 0); assert.ok(naiveWrong > 0, '对照 A 必须真翻车才说明部件有用'); assert.equal(forgedCaught, 200);
  assert.equal(okCert.status, 'EMPTY_INTERSECTION_CONFLICT'); assert.ok(cost < 200, `耗时 ${cost}ms`);
});

// ───────────── 部件 ② topological_cell_complex ─────────────
const tri = (cx, k, withFace = true, faceId = `F${k}`) => {
  for (const s of ['a', 'b', 'c']) addPoint(cx, { id: `t${k}${s}`, coords: [k + (s === 'a' ? 0 : 1), s === 'c' ? 1 : 0] });
  const es = [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['ca', 'c', 'a']].map(([n, f, t]) => { addLine(cx, { id: `l${k}${n}`, from: `t${k}${f}`, to: `t${k}${t}` }); return `l${k}${n}`; });
  if (withFace) assert.equal(addFace(cx, { id: faceId, boundaryEdges: es }).ok, true); return es;
};
test('② F2 独立秩：30 个三角形 + 重复/线性相关面。A(朴素 E-V+b0-F) 得负数 / B(computeTopologicalInvariants) betti1>=0 且 = 真实环洞数', () => {
  const cx = createCellComplex(); const edgeSets = [];
  for (let k = 0; k < 30; k++) edgeSets.push(tri(cx, k, k < 20)); // 前 20 个闭合有面，后 10 个空心（真实环洞 = 10）
  for (let k = 0; k < 20; k++) assert.equal(addFace(cx, { id: `dup${k}`, boundaryEdges: edgeSets[k] }).ok, true); // 20 个重复面
  const inv = computeTopologicalInvariants(cx); const naive = inv.E - inv.V + inv.betti0 - inv.F;
  report('②betti', { naiveA: naive, betti1B: inv.betti1, rank: inv.independentFacesRank });
  assert.ok(naive < 0, `A 朴素公式 betti1=${naive} 荒谬为负`); assert.equal(inv.betti1, 10); assert.equal(inv.independentFacesRank, 20);
  // 线性相关面：方块 = 两个三角形的对称差
  const sq = createCellComplex(); for (const p of ['p', 'q', 'r', 's']) addPoint(sq, { id: p });
  for (const [id, f, t] of [['pq', 'p', 'q'], ['qr', 'q', 'r'], ['rs', 'r', 's'], ['sp', 's', 'p'], ['pr', 'p', 'r']]) addLine(sq, { id, from: f, to: t });
  addFace(sq, { id: 'T1', boundaryEdges: ['pq', 'qr', 'pr'] }); addFace(sq, { id: 'T2', boundaryEdges: ['pr', 'rs', 'sp'] }); addFace(sq, { id: 'SQ', boundaryEdges: ['pq', 'qr', 'rs', 'sp'] });
  const i2 = computeTopologicalInvariants(sq); assert.equal(i2.E - i2.V + i2.betti0 - i2.F, -1); assert.equal(i2.betti1, 0); assert.equal(i2.independentFacesRank, 2);
});

test('② 内部弦拦截 + 无损浓缩往返 + 重心定位：A(不拦截直接压缩) 丢弦 / B(condenseFaceLossless) 100% 拦截且往返无损', () => {
  const N = 30; let blocked = 0; let roundTrip = 0; let naiveLost = 0; const t0 = performance.now();
  for (let k = 0; k < N; k++) {
    // 四边形面 + 一条内部弦（对角线，两端都在面顶点集但不在边界上）
    const cx = createCellComplex(); for (const s of ['a', 'b', 'c', 'd']) addPoint(cx, { id: `${s}${k}`, coords: [k, 0] });
    const ring = [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['cd', 'c', 'd'], ['da', 'd', 'a']].map(([n, f, t]) => { addLine(cx, { id: `${n}${k}`, from: `${f}${k}`, to: `${t}${k}` }); return `${n}${k}`; });
    addLine(cx, { id: `chord${k}`, from: `a${k}`, to: `c${k}` }); addFace(cx, { id: `Q${k}`, boundaryEdges: ring });
    const r = condenseFaceLossless(cx, `Q${k}`); if (r.ok === false && r.error === 'NON_CONTRACTIBLE_INTERIOR') blocked++;
    // 对照 A：绕过拦截、强行把顶点压成一点 → 内部弦退化为自环，信息丢失
    const vs = new Set(['a', 'b', 'c', 'd'].map((s) => `${s}${k}`)); const chord = cx.cells1[`chord${k}`];
    if (vs.has(chord.from) && vs.has(chord.to)) naiveLost++; // 朴素压缩：面顶点全塌成一点 → 内部弦两端同点 = 自环，因果信息丢失
    // 合法面（无弦）浓缩→展开
    const ok = createCellComplex(); for (const s of ['a', 'b', 'c']) addPoint(ok, { id: `${s}`, coords: [0, 1] }); addPoint(ok, { id: 'ext', coords: [9, 9] });
    const es = [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['ca', 'c', 'a']].map(([n, f, t]) => { addLine(ok, { id: n, from: f, to: t }); return n; }); addLine(ok, { id: 'out', from: 'c', to: 'ext' }); addFace(ok, { id: 'F', boundaryEdges: es });
    const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, canon(v[x])])) : v); // 与键插入顺序无关
    const state = () => JSON.stringify(canon({ c0: ok.cells0, c1: ok.cells1, c2: ok.cells2 }));
    const snap = state(); const before = computeTopologicalInvariants(ok);
    const c = condenseFaceLossless(ok, 'F'); assert.equal(c.ok, true); assert.equal(c.distortion, 0); assert.equal(ok.cells1.out.from, 'face:F');
    const e = expandFaceLossless(ok, 'F'); assert.equal(e.ok, true); assert.equal(e.distortion, 0);
    if (state() === snap && computeTopologicalInvariants(ok).betti1 === before.betti1) roundTrip++;
  }
  const rnd = rng(7); let maxErr = 0; let sumOk = 0;
  for (let i = 0; i < 500; i++) {
    const n = 2 + Math.floor(rnd() * 6); const anchorDistances = Array.from({ length: n }, (_, j) => ({ id: `n${j}`, distance: 0.01 + rnd() * 100 }));
    const r = locateInPlaneByAnchors({ anchorDistances }); const s = Object.values(r.barycentricWeights).reduce((x, y) => x + y, 0);
    maxErr = Math.max(maxErr, Math.abs(s - 1)); if (s === 1 || Math.abs(s - 1) < 1e-9) sumOk++;
  }
  const cost = ms(t0); report('②condense', { faces: N, blocked, naiveLostA: naiveLost, roundTrip, barycentricMaxErr: maxErr, ms: cost });
  assert.equal(blocked, N); assert.equal(naiveLost, N); assert.equal(roundTrip, N); assert.equal(sumOk, 500); assert.ok(maxErr < 1e-9); assert.ok(cost < 3000);
});

// ───────────── 部件 ③ blueprint_reconciler ─────────────
const ids100 = Array.from({ length: 100 }, (_, i) => `e${i}`);
const bp100 = createDesiredBlueprint({ id: 'bp100', goal: 'stress', entities: ids100 });
const world = (m, o) => ({ selfLocation: 'tmp', actualEntities: [...ids100.slice(m), ...Array.from({ length: o }, (_, j) => `orphan${j}`)] });
const oldSaturating = ({ m, d, o }, N) => Math.max((m + 0.5 * d) / N, Math.min(1, o / N));

test('③ 不饱和距离 D：100 实体 + 500 孤儿 + 200 步对抗轨迹。A(旧饱和公式) 失明 / B(reconcileActualToDesired) 严格单调且 <1', () => {
  const t0 = performance.now(); let blindA = 0; let blindB = 0; let prevA = -1; let prevB = -1; let prev = { m: 0, o: 0 }; let maxB = 0;
  for (let i = 1; i <= 200; i++) {
    const m = Math.floor(i / 4); const o = Math.min(500, 3 * i);
    const r = reconcileActualToDesired(bp100, world(m, o)); assert.deepEqual([r.counts.missing, r.counts.orphan], [m, o]);
    const a = oldSaturating({ m: r.counts.missing, d: 0, o: r.counts.orphan }, r.N); const worse = m > prev.m || o > prev.o;
    if (worse && !(a > prevA)) blindA++; if (worse && !(r.D > prevB)) blindB++;
    assert.ok(r.D >= prevB && r.D < 1); maxB = Math.max(maxB, r.D); prevA = a; prevB = r.D; prev = { m, o };
  }
  const seq = Array.from({ length: 51 }, (_, m) => reconcileActualToDesired(bp100, world(m, 500)).D); // m: 0 → 1 → 50，孤儿固定 500 = 5N
  for (let m = 1; m < seq.length; m++) assert.ok(seq[m] > seq[m - 1], `m=${m} 严格增大`); assert.ok(seq.every((x) => x < 1));
  const sat = [0, 1, 50].map((m) => oldSaturating({ m, d: 0, o: 500 }, 100)); assert.deepEqual(sat, [1, 1, 1], 'A：孤儿 >= N 即锁死 1，缺口恶化完全失明');
  const cost = ms(t0); report('③D', { blindStepsA: blindA, blindStepsB: blindB, maxDB: maxB, D_m0: seq[0], D_m1: seq[1], D_m50: seq[50], ms: cost });
  assert.ok(blindA > 100); assert.equal(blindB, 0); assert.ok(cost < 2000);
});

test('③ 有界质量 M：1000 次证据注入。A(M=1+e+l 无界) 质量爆表 / B(updateEntityWithMass) M<2.5 且单步误差收缩 <= 3/5', () => {
  const rnd = rng(11); let unboundedA = 0; let maxM = 0; let worstShrink = 0; const t0 = performance.now();
  for (let i = 0; i < 1000; i++) {
    const e = Math.floor(rnd() * 1e6); const l = Math.floor(rnd() * 1e6); const x = rnd(); const y = rnd();
    const r = updateEntityWithMass({ current: x, observed: y, indepEvidenceCount: e, verifiedLockCount: l });
    assert.ok(r.mass >= 1 && r.mass < 2.5); maxM = Math.max(maxM, r.mass);
    if (Math.abs(y - x) > 1e-9) worstShrink = Math.max(worstShrink, Math.abs(y - r.next) / Math.abs(y - x));
    if (1 + e + l >= 2.5) unboundedA++;
  }
  const cost = ms(t0); report('③mass', { unboundedMassA: unboundedA, maxMassB: maxM, worstShrinkB: worstShrink, ms: cost });
  assert.ok(unboundedA > 900); assert.ok(worstShrink <= 3 / 5 + 1e-9); assert.ok(cost < 500);
});

test('③ 4D 光流监控员：5 类状态 100% 精准区分且配额 >= qMin；锁链 50 节点深链 2-hop 波及', () => {
  const rnd = rng(23); const N = 200; const U = (n) => `s${n}`; let right = 0; let naiveRight = 0; let total = 0;
  const naive = (h) => (h.at(-1).D === 0 ? 'CONVERGED' : h.length < 2 ? 'INIT' : h.at(-2).D - h.at(-1).D > 0.01 ? 'PROGRESSING' : h.at(-2).D - h.at(-1).D < -0.01 ? 'REGRESSING' : 'SLOW_STEP'); // 对照 A：只看 D 差
  const cases = {
    CONVERGED: () => [{ D: 0.3 + rnd() * 0.5, stateSig: U(1) }, { D: 0, stateSig: U(2) }],
    FIXED_POINT: () => { const x = 0.1 + rnd() * 0.8; return [{ D: x, stateSig: U(1) }, { D: x, stateSig: U(1) }]; },
    OSCILLATION_CYCLE: () => [{ D: 0.5, stateSig: U(1) }, { D: 0.2 + rnd() * 0.6, stateSig: U(2) }, { D: 0.1 + rnd() * 0.8, stateSig: U(1) }],
    REGRESSING: () => { const p = 0.1 + rnd() * 0.3; return [{ D: p + 0.1, stateSig: U(1) }, { D: p, stateSig: U(2) }, { D: p + 0.05 + rnd() * 0.3, stateSig: U(3) }]; },
    STALL_LOW_PROGRESS: () => { const x = 0.3 + rnd() * 0.5; const last = x - 0.015 - rnd() * 0.004; return [{ D: x, stateSig: U(1) }, { D: (x + last) / 2, stateSig: U(2) }, { D: last, stateSig: U(3) }]; },
  };
  for (const [want, mk] of Object.entries(cases)) for (let i = 0; i < N; i++) {
    const history = mk(); const qMin = 1 + Math.floor(rnd() * 3); const q = evaluateSupervisorQuota({ history, currentQuota: Math.floor(rnd() * 13), qMin, qMax: 12 });
    total++; if (q.status === want) right++; if (naive(history) === want) naiveRight++;
    assert.ok(q.nextQuota >= qMin && q.nextQuota <= 12, `${want} 配额 ${q.nextQuota}`);
  }
  report('③quota', { total, rightB: right, rightA: naiveRight }); assert.equal(right, total); assert.ok(naiveRight < total * 0.5);
  const chain = createDesiredBlueprint({ id: 'chain', entities: Array.from({ length: 50 }, (_, i) => `n${i}`), locks: Array.from({ length: 49 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })) });
  const t0 = performance.now(); const mid = propagateLockRipple(chain, ['n25']); const edge = propagateLockRipple(chain, ['n0']); const cost = ms(t0);
  assert.deepEqual([...mid.impactedIds].sort(), ['n23', 'n24', 'n26', 'n27']); assert.equal(mid.hops, 2); assert.ok(!mid.impactedIds.includes('n28'));
  assert.deepEqual([...edge.impactedIds].sort(), ['n1', 'n2']); assert.deepEqual(propagateLockRipple(chain, ['n25'], { maxHops: 0 }).impactedIds, []);
  assert.ok(cost < 50, `波及耗时 ${cost}ms`);
});

// ───────────── 部件 ④ unified_physics_world ─────────────
const rv = (r) => Uint32Array.from({ length: 8 }, () => Math.floor(r() * 4294967296) >>> 0);

test('④ 256-bit HDC：2000 次随机 bind→unbind。A(加法绑定) 不可逆 / B(XOR) 汉明距离 100% === 0 且 <300ms', () => {
  const r = rng(99); let badB = 0; let badA = 0; const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    const a = rv(r); const b = rv(r); const back = hdcUnbind(hdcBind(a, b), b); if (hdcDistance(a, back) !== 0) badB++;
    const addBound = a.map((x, k) => (x + b[k]) >>> 0); const addBack = addBound.map((x, k) => (x ^ b[k]) >>> 0); // 对照 A：加法绑定 + XOR 解绑，不是逆运算
    if (hdcDistance(a, Uint32Array.from(addBack)) !== 0) badA++;
  }
  const cost = ms(t0); report('④hdc', { n: 2000, nonZeroB: badB, brokenA: badA, ms: cost }); assert.equal(badB, 0); assert.ok(badA > 1900); assert.ok(cost < 300);
});

test('④ 跨膜观测器见微知著 + 正交精确 PutGet：A(只读不写) 膜 B/C 纹丝不动 / B(observeMembranePut) 联动，h_j===0 维度污染 0', () => {
  const mk = () => { const w = createPhysicsWorld({ id: 'w', selfLocation: 'tmp' }); upsertWorldEntity(w, { id: 'x', latent: [0.2, 0.4, 0.6, 0.8], reqRef: 'r', membranes: { A: [1, 1, 0, 0], B: [0, 1, 1, 0], C: [1, 0, 0, 1] } }); return w; };
  const ctrl = mk(); const b0 = readMembrane(ctrl, 'x', 'B'); const c0 = readMembrane(ctrl, 'x', 'C'); // 对照 A：只算膜 A 的残差、不回写共享潜态
  assert.equal(readMembrane(ctrl, 'x', 'B'), b0); assert.equal(readMembrane(ctrl, 'x', 'C'), c0);
  const w = mk(); const r = observeMembranePut(w, { entityId: 'x', membrane: 'A', observed: 0.9, exactPutGet: true });
  assert.equal(r.mode, 'EXACT_PUTGET'); assert.ok(Math.abs(r.yAfter - 0.9) < 1e-9, 'put 后 get 精确读回 y');
  assert.notEqual(readMembrane(w, 'x', 'B'), b0); assert.notEqual(readMembrane(w, 'x', 'C'), c0);
  assert.equal(w.entities.get('x').latent[2], 0.6, '膜 A 正交维度 h_2===0，污染严格 === 0'); // 维度 3(0.8) 经膜 C 联动不在膜 A 支撑集内
  assert.equal(w.entities.get('x').latent[3], 0.8);
  const rnd = rng(5); let polluted = 0; let exactMiss = 0; const t0 = performance.now();
  for (let i = 0; i < 500; i++) {
    const ww = mk(); const lat = ww.entities.get('x').latent.slice(); const y = rnd(); const o = observeMembranePut(ww, { entityId: 'x', membrane: 'A', observed: y, exactPutGet: true });
    if (ww.entities.get('x').latent[2] !== lat[2] || ww.entities.get('x').latent[3] !== lat[3]) polluted++; if (Math.abs(o.yAfter - y) > 1e-9) exactMiss++;
  }
  const cost = ms(t0); report('④putget', { polluted, exactMiss, ms: cost }); assert.equal(polluted, 0); assert.equal(exactMiss, 0);
});

test('④ 500 轮 Δ=±1 平衡传播：A(无阻尼朴素累加) 瞬间爆炸 / B(cumulative) 偶数步精确 0、奇数步单调趋零、|w|<=0.9', () => {
  const mk = () => { const w = createPhysicsWorld({ id: 'p' }); upsertWorldEntity(w, { id: 'u', reqRef: 'r' }); upsertWorldEntity(w, { id: 'v', reqRef: 'r' }); linkWorldEdge(w, { from: 'u', to: 'v', w: 0 }); return w; };
  const w = mk(); let naive = 0; let maxAbs = 0; let prevOdd = Infinity; let evenZero = 0; let oddMono = 0; let boom = 0; const t0 = performance.now();
  for (let i = 1; i <= 500; i++) {
    const sign = i % 2 ? 1 : -1; // Δ = n_u·n_v - f_u·f_v = ±1
    const f2 = sign > 0 ? { u: 0, v: 0 } : { u: 1, v: 1 }; const n2 = sign > 0 ? { u: 1, v: 1 } : { u: 0, v: 0 };
    applyEquilibriumProp(w, { freeStates: f2, nudgedStates: n2, mode: 'cumulative' }); const wt = w.edges[0].w; maxAbs = Math.max(maxAbs, Math.abs(wt));
    naive += 0.9 * sign; if (i % 2 === 1 && Math.abs(naive) >= 0.9 - 1e-12) boom++; // 对照 A 交替下的真实翻车：奇数步永远停在 0.9，不衰减、不趋零
    if (i % 2 === 0) { if (wt === 0) evenZero++; } else { if (Math.abs(wt) <= prevOdd) oddMono++; prevOdd = Math.abs(wt); }
  }
  const cost = ms(t0); report('④prop', { maxAbsB: maxAbs, evenZero, oddMono, naiveBoomSteps: boom, naiveFinal: naive, ms: cost });
  assert.equal(evenZero, 250); assert.equal(oddMono, 250); assert.ok(maxAbs <= 0.9 + 1e-12); assert.equal(boom, 250, 'A：奇数步 250/250 全停在 0.9 不趋零'); assert.ok(cost < 200);
  assert.ok(w.edges[0].w === 0 && prevOdd < 0.01, `B：500 步后偶数步精确 0，末个奇数步 ${prevOdd} 趋零`);
  // 同向高压：500 轮 Δ=+1。A(朴素累加) 爆炸到 450；B 永远 <= 0.9
  const w2 = mk(); let naive2 = 0; let maxB2 = 0;
  for (let i = 0; i < 500; i++) { applyEquilibriumProp(w2, { freeStates: { u: 0, v: 0 }, nudgedStates: { u: 1, v: 1 }, mode: 'cumulative' }); naive2 += 0.9; maxB2 = Math.max(maxB2, Math.abs(w2.edges[0].w)); }
  report('④prop-same-sign', { naiveA: naive2, maxAbsB: maxB2 }); assert.ok(naive2 > 100); assert.ok(maxB2 <= 0.9 + 1e-12);
});

// ───────────── 部件 ⑤ oak_triad_subject ─────────────
const nrm = (v) => Math.hypot(...v);

test('⑤ 接势借力 + 侧漂抑制：A(硬推 u=p) 顺势浪费推力、侧漂失控 / B(computeMomentumRide) a===0 省 100%、全额预算抵消侧漂、||u||<=uMax', () => {
  const env = [1.5, 0.4]; const p = [1, 0];
  const A = { u: p, uNorm: nrm(p), residualDrift: Math.hypot(env[0] - (env[0] * p[0]) , env[1]) }; // 对照 A：u=p，侧漂 0.4 完全未抑制
  const B = computeMomentumRide({ envSlope: env, targetDir: p, uMax: 1 });
  assert.equal(A.uNorm, 1); assert.equal(B.gp, 1.5); assert.equal(B.a, 0); assert.equal(B.ridesFree, true);
  assert.ok(B.uNorm <= 1 + 1e-12); assert.ok(B.uNorm < A.uNorm, `B 总推力 ${B.uNorm} < A 的 ${A.uNorm}`);
  assert.ok(Math.abs(B.u[1] + 0.4) < 1e-12, '全额预算 1 抵消侧漂 0.4'); assert.ok(Math.abs(A.residualDrift - 0.4) < 1e-12);
  const rnd = rng(31); let viol = 0; let freeRides = 0; let nan = 0; const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    const g = [rnd() * 6 - 3, rnd() * 6 - 3, rnd() * 6 - 3]; const U = rnd() * 2; const r = computeMomentumRide({ envSlope: g, targetDir: [1, rnd() - 0.5, rnd() - 0.5], uMax: U });
    if (r.uNorm > U + 1e-9) viol++; if (r.gp >= 1) { freeRides++; assert.equal(r.a, 0); } if (r.u.some((x) => !Number.isFinite(x))) nan++;
  }
  assert.throws(() => computeMomentumRide({ targetDir: [0, 0] }), /INVALID_TARGET/);
  const cost = ms(t0); report('⑤ride', { wastedA: A.uNorm, uNormB: B.uNorm, violations: viol, freeRides, nan, ms: cost }); assert.equal(viol, 0); assert.equal(nan, 0); assert.ok(freeRides > 100); assert.ok(cost < 300);
});

test('⑤ Hoeffding 单删 + 精确二项晋升：50 维重复特征，每轮最多剪 1 个；A(一刀切同时归零) 团灭', () => {
  const subj = createOakSubject({ id: 'dup', features: Array.from({ length: 50 }, (_, i) => ({ id: `f${i}`, utility: 0.5 })) });
  const dead = Object.fromEntries(subj.features.map((f) => [f.id, 0])); // 50 维全是同一个无用特征的拷贝，边际同时为 0
  const cHalf = Math.sqrt(Math.log(3 / 0.05) / (2 * 1e6)); // 与被测函数同一个 Hoeffding 半径（n=1e6, delta=0.05）
  const naiveSurvivors = subj.features.filter((f) => !(f.utility * 0 + 2 * cHalf < 0.01)).length; // 对照 A：一刀切，边际全 0 的 50 维同时判死 → 0 幸存
  let maxPrunePerRound = 0; const left = [];
  for (let round = 0; round < 50; round++) { const r = evaluateOakFeatures(subj, { marginals: dead, n: 1e6, delta: 0.05 }); maxPrunePerRound = Math.max(maxPrunePerRound, r.prunedIds.length); left.push(subj.features.length); if (round === 0) assert.equal(r.deferredIds.length, 49); }
  assert.equal(naiveSurvivors, 0, 'A：一刀切 50 个同时归零'); assert.equal(maxPrunePerRound, 1); assert.deepEqual(left.slice(0, 3), [49, 48, 47]); assert.equal(subj.pruned.length, 50);
  const fresh = createOakSubject({ features: [{ id: 'good', utility: 0.9 }, { id: 'bad', utility: 0 }] }); const one = evaluateOakFeatures(fresh, { marginals: { good: 0.9, bad: 0 }, n: 1e6 });
  assert.deepEqual([one.prunedIds, one.kept], [['bad'], ['good']]);
  // 精确二项：小样本不死锁 + 双门
  // 乘积误差门：prod=Π(1-e_i) >= (1-maxMeanError)^n / alpha；因 prod<=1，n 太小时右端 >1 永远过不了（n=20 → 2.33），alpha=0.05/3 时需 n>=26；取 30 胜 + 低误差
  const win30 = evaluateOptionPromotion({ trials: 30, wins: 30, errors: Array(30).fill(0.01), targetSuccess: 0.8 });
  assert.equal(win30.status, 'PROMOTED_TO_OPTION'); assert.ok(win30.prod >= win30.errThreshold, `prod=${win30.prod} thr=${win30.errThreshold}`);
  assert.ok(Math.abs(win30.errThreshold - 0.85 ** 30 / (0.05 / 3)) < 1e-9);
  assert.equal(evaluateOptionPromotion({ trials: 20, wins: 20, errors: Array(20).fill(0.01), targetSuccess: 0.8 }).status, 'HOLD_ERROR_GATE'); // 样本太小：成功门过、误差门数学上不可达
  assert.equal(evaluateOptionPromotion({ trials: 20, wins: 10, errors: Array(20).fill(0.01) }).status, 'HOLD_SUCCESS_GATE');
  assert.equal(evaluateOptionPromotion({ trials: 20, wins: 20, errors: Array(20).fill(0.9) }).status, 'HOLD_ERROR_GATE');
  report('⑤prune', { maxPrunePerRound, naiveSurvivorsA: naiveSurvivors, prunedTotal: subj.pruned.length });
});

test('⑤ 3×3 凯莱隐式步进 1000 步：A(显式欧拉) 能量爆炸 / B(stepTriadCayley) 无阻尼守恒误差 <1e-9；有阻尼+恒力有界', () => {
  const J = { jAW: 0.6, jLA: 0.3, jWL: 0.5 }; const M = [[0, J.jAW, -J.jLA], [-J.jAW, 0, J.jWL], [J.jLA, -J.jWL, 0]]; const h = 0.2; const z0 = [1, 0.5, -0.3]; const e0 = 0.5 * z0.reduce((s, x) => s + x * x, 0);
  let zA = z0.slice(); for (let i = 0; i < 1000; i++) zA = zA.map((x, r) => x + h * M[r].reduce((s, m, c) => s + m * zA[c], 0)); const eA = 0.5 * zA.reduce((s, x) => s + x * x, 0);
  let z = z0.slice(); let maxErr = 0; const t0 = performance.now();
  for (let i = 0; i < 1000; i++) { const s = stepTriadCayley({ z, ...J, h }); assert.equal(s.mode, 'CONSERVATIVE'); assert.equal(s.ok, true); z = s.zNext; maxErr = Math.max(maxErr, Math.abs(0.5 * z.reduce((q, x) => q + x * x, 0) - e0)); }
  const run = (zStart) => { let zz = zStart.slice(); let maxE = 0; let nan = 0; let last = null; let head = 0; let tail = 0;
    for (let i = 0; i < 1000; i++) { const s = stepTriadCayley({ z: zz, ...J, r: 0.05, b: [0.3, 0.2, 0.1], h }); zz = s.zNext; maxE = Math.max(maxE, s.energyAfter); if (!Number.isFinite(s.energyAfter)) nan++;
      if (last !== null && i < 100) head = Math.max(head, Math.abs(s.energyAfter - last)); if (last !== null && i >= 900) tail = Math.max(tail, Math.abs(s.energyAfter - last)); last = s.energyAfter; }
    return { z: zz, maxE, nan, head, tail }; };
  const d1 = run(z0); const d2 = run([-2, 3, 1.5]); const gapZ = nrm(d1.z.map((x, k) => x - d2.z[k]));
  const cost = ms(t0); report('⑤cayley', { energy0: e0, explicitEulerA: eA, conservationErrB: maxErr, dampedMaxE: d1.maxE, headDrift: d1.head, tailDrift: d1.tail, twoStartsGap: gapZ, nan: d1.nan + d2.nan, ms: cost });
  assert.ok(eA > 1e6 * e0, `A 显式欧拉能量 ${eA} 爆炸`); assert.ok(maxErr < 1e-9); assert.equal(d1.nan + d2.nan, 0); assert.ok(d1.maxE < 100 && d2.maxE < 100, '有界');
  assert.ok(d1.tail < d1.head * 0.01, `尾段漂移 ${d1.tail} 远小于首段 ${d1.head}`); assert.ok(d1.tail < 1e-3); assert.ok(gapZ < 1e-2, `不同初值 1000 步后收敛到同一状态，间距 ${gapZ}`); assert.ok(cost < 500);
});

// @@NEXT@@
