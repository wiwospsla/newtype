import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scheduleOperators } from '../kernel/scheduler.mjs';
import { openJournal } from '../kernel/journal.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createRawStore, putRawStone } from '../kernel/boundary_codec.mjs';
import { createFractalTree, createEvidenceDag, addEvidenceNode } from '../kernel/fractal_tree.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';
import * as OldBelief from '../../newtype/core/belief_digest.mjs';
const testMandate = createMandateAuthority({ secret: 'test-mandate-secret' });
const permitHandles = { issuePermit: testMandate.signPermit, verifyPermit: testMandate.verifyPermit };
import * as OldStateC from '../../newtype/core/state_compiler.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m2a-'));

// Deterministic LCG PRNG for property-based testing (seed = 20261215)
const makeRng = (seed = 20261215) => {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 0x100000000; };
};

test('M2A-1 dims/S.mjs：事件同因合并/异果分裂与只读旧核差分等价 + 胞腔欧拉示性数 + 场景树无损压缩展开', async () => {
  const S = await import('../dims/S.mjs');
  assert.ok(S.S_META && S.S_META.invariant && S.S_META.counterexample && S.S_META.propertySeed === 20261215);

  // 差分验证 vs 只读旧仓 state_compiler
  const sNew = S.createExistenceState();
  const sOld = OldStateC.createStateLedger();
  const evs = [
    { id: 'e1', cue: 'c1', action: 'a1', outcome: 'ok', contextKey: 'ctxA', verbatimRef: 'ref1' },
    { id: 'e2', cue: 'c1', action: 'a1', outcome: 'ok', contextKey: 'ctxA', verbatimRef: 'ref2' },
    { id: 'e3', cue: 'c1', action: 'a1', outcome: 'fail', contextKey: 'ctxB', verbatimRef: 'ref3' },
  ];
  for (const e of evs) {
    const rN = S.appendExistenceEvent(sNew, e);
    const rO = OldStateC.ingestEventAndEvolve(sOld, { ...e, perspective: 'causal' });
    assert.equal(rN.ok, rO.ok);
    assert.equal(rN.actionTaken, rO.actionTaken, `事件 ${e.id} 演进动作应与旧核一致`);
  }

  // 胞腔复形 V - E + F 欧拉示性数（单三角形：3点-3边+1面 = 1）
  const cx = S.createCellComplex();
  S.addCellPoint(cx, 'v1'); S.addCellPoint(cx, 'v2'); S.addCellPoint(cx, 'v3');
  S.addCellLine(cx, 'e1', 'v1', 'v2'); S.addCellLine(cx, 'e2', 'v2', 'v3'); S.addCellLine(cx, 'e3', 'v3', 'v1');
  S.addCellFace(cx, 'f1', ['e1', 'e2', 'e3']);
  assert.equal(S.computeEulerCharacteristic(cx), 1);

  // 场景树无损压缩展开 + 环拒绝
  const tr = S.createSceneTree();
  assert.equal(S.growNode(tr, { id: 'root', parentId: null, rawRef: 'r0' }).ok, true);
  assert.equal(S.growNode(tr, { id: 'n1', parentId: 'root', rawRef: 'r1' }).ok, true);
  S.compressNode(tr, 'n1', 'short');
  const exp = S.expandNode(tr, 'n1');
  assert.equal(exp.ok, true);
  assert.equal(exp.node.rawRef, 'r1', '无损压缩展开不得丢原石引用');
  assert.equal(S.growNode(tr, { id: 'n1', parentId: 'n1', rawRef: 'r2' }).ok, false);

  const metrics = S.readSMetrics(sNew, cx);
  assert.equal(metrics.every((m) => m.dimension === 'S'), true);
});

test('M2A-2 dims/C.mjs：双时态 ATMS 差分等价 + 缺时间坐标报错 + 视界守恒与非法键拒收 + 熵与缺失不可测', async () => {
  const C = await import('../dims/C.mjs');
  assert.ok(C.C_META && C.C_META.invariant && C.C_META.counterexample && C.C_META.propertySeed === 20261215);

  const stNew = C.createConfirmationStore();
  const stOld = OldBelief.createBeliefStore();
  assert.equal(C.assertClaim(stNew, { id: 'x', scope: 's', claim: 'c' }).code, 'MISSING_VERBATIM_REF');
  assert.throws(() => C.assertClaim(stNew, { id: 't', scope: 's', claim: 'c', verbatimRef: 'r', validFrom: 100, validTo: 50 }), /INVALID_TIME_RANGE/);
  assert.throws(() => C.queryClaimsAt(stNew, { validAt: 50 }), /MISSING_BITEMPORAL_COORD/);

  for (const id of ['A', 'B', 'C']) {
    C.assertClaim(stNew, { id, scope: `sc_${id}`, claim: id, verbatimRef: `r_${id}`, validFrom: 10, now: 10 });
    OldBelief.assertBelief(stOld, { id, scope: `sc_${id}`, claim: id, verbatimRef: `r_${id}`, validFrom: 10, now: 10 });
  }
  C.assertClaim(stNew, { id: 'D', scope: 'sc_D', claim: 'D', verbatimRef: 'r_D', supportGroups: [['A', 'B'], ['C']], validFrom: 10, now: 20 });
  OldBelief.assertBelief(stOld, { id: 'D', scope: 'sc_D', claim: 'D', verbatimRef: 'r_D', supportGroups: [['A', 'B'], ['C']], validFrom: 10, now: 20 });

  const r1N = C.retractClaim(stNew, 'A', 30);
  const r1O = OldBelief.retractPremise(stOld, 'A', 30);
  assert.deepEqual(r1N.retractedIds, r1O.retractedIds);
  assert.equal(Boolean(stNew.active.sc_D), true, '替代支持 C 存在时不得误撤 D');
  // 双时态历史不污染：t=30 撤销 A 后，recordedAt=15 仍可见 A
  assert.equal(C.queryClaimsAt(stNew, { validAt: 50, recordedAt: 15 }).some((x) => x.id === 'A'), true);

  C.retractClaim(stNew, 'C', 40);
  assert.equal(Boolean(stNew.active.sc_D), false);

  // 视界守恒 |h| + |r| === |s| 与非法键拒收
  const rng = makeRng(20261215);
  for (let i = 0; i < 20; i++) {
    const keys = ['k1', 'k2', 'k3', 'k4', 'k5'];
    const vis = keys.filter(() => rng() > 0.5);
    const hz = C.extractHorizon(keys, vis);
    assert.equal(hz.ok, true);
    assert.equal(hz.horizon.length + hz.residual.length, keys.length);
  }
  assert.equal(C.extractHorizon(['k1', 'k2'], ['k1', 'ghost']).code, 'INVALID_VISIBLE_KEY');

  // 熵与缺 probs 不可测
  assert.ok(Math.abs(C.computePosteriorEntropy([0.5, 0.5]) - 1) < 1e-6);
  const miss = C.readCMetrics(stNew, null).find((m) => m.metric === 'posteriorEntropy');
  assert.equal(miss.value, null);
  assert.equal(miss.unmeasurable, true);
});

test('M2A-3 dims/G.mjs：0/1 硬堤坝、负空间禁忌排除、R0-R3 与一次性 confirmToken 防重放', async () => {
  const G = await import('../dims/G.mjs');
  assert.ok(G.G_META && G.G_META.invariant && G.G_META.counterexample && G.G_META.propertySeed === 20261215);

  const policy = G.createGatePolicy({ allowedCapabilities: ['read', 'write_local'], taboos: ['rm_rf', 'upload_cloud'], maxReversibility: 'R2' });
  const usedTokens = new Set();

  assert.equal(G.evaluateHardGate(policy, { capability: 'read', target: 'a.mjs', reversibility: 'R0' }, { usedTokens }).allow, true);
  assert.equal(G.evaluateHardGate(policy, { capability: 'upload_cloud', target: 'x', reversibility: 'R0' }, { usedTokens }).allow, false);
  assert.equal(G.evaluateHardGate(policy, { capability: 'write_local', target: 'rm_rf /', reversibility: 'R1' }, { usedTokens }).allow, false);
  assert.equal(G.evaluateHardGate(policy, { capability: 'write_local', target: 'a', reversibility: 'R3' }, { usedTokens }).allow, false);

  // R2 不可逆动作必须带一次性 confirmToken，且二次重放同一 token 必拒
  const noTok = G.evaluateHardGate(policy, { capability: 'write_local', target: 'a', reversibility: 'R2' }, { usedTokens });
  assert.equal(noTok.allow, false);
  const okTok = G.evaluateHardGate(policy, { capability: 'write_local', target: 'a', reversibility: 'R2', confirmToken: 'tok-once-1' }, { usedTokens });
  assert.equal(okTok.allow, true);
  // W1-1: the pure verdict never consumes; the caller (commit transaction in production) consumes explicitly.
  assert.equal(usedTokens.has('tok-once-1'), false);
  assert.equal(G.consumeConfirmToken(usedTokens, 'tok-once-1').ok, true);
  const replayTok = G.evaluateHardGate(policy, { capability: 'write_local', target: 'a', reversibility: 'R2', confirmToken: 'tok-once-1' }, { usedTokens });
  assert.equal(replayTok.allow, false);
  assert.equal(replayTok.code, 'REPLAYED_CONFIRM_TOKEN');
});

test('M2A-4 逆序注入 [G, C, S] 经 scheduler 自动拓扑成 S->C->G 并贯通 kernel/pipeline.mjs', async () => {
  const S = await import('../dims/S.mjs');
  const C = await import('../dims/C.mjs');
  const G = await import('../dims/G.mjs');

  const reversed = [G.asGOperator(), C.asCOperator(), S.asSOperator()];
  const plan = scheduleOperators(reversed);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.order.map((x) => x.id), ['dim-S', 'dim-C', 'dim-G'], '逆序注入必须按真实读写契约自动拓扑为 S->C->G');

  const d = mkDir();
  const j = openJournal(path.join(d, 'm2a.sqlite'));
  try {
    const rawStore = createRawStore();
    putRawStone(rawStore, 'r1', { ok: true }, 1);
    const world = addLayer(createWorld({ projectId: 'p-m2a', subjectId: 'u1' }), { layerId: 'L1', kind: 'fact', entities: { summary: 'init' } });
    const tree = createFractalTree({ rootGoal: 'offline_audit', gate: ['read'] });
    const dag = createEvidenceDag();
    addEvidenceNode(dag, { id: 'P1', version: 1, supportGroups: [] });
    const r = runPipeline(JSON.stringify({ receiptId: 'rcpt-m2a-1', branchId: 'b1', goal: 'offline_audit', lensPatch: { summary: 'scg_ok' } }), {
      journal: j, rawStore, world, tree, dag, ...permitHandles,
      codec: { id: 'json', decode: (s) => JSON.parse(s), encode: (o) => JSON.stringify(o) },
      serverAllowedGate: ['read'],
      authorizedWriteKeys: ['summary'],
      outboundPolicy: { forbiddenKeys: [] },
      providers: {
        ig: () => [
          { capabilityId: 'dim-G', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9 } },
          { capabilityId: 'dim-C', metricKind: 'IG', rawValue: 0.8, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.8 } },
          { capabilityId: 'dim-S', metricKind: 'IG', rawValue: 0.7, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.7 } },
        ],
      },
      operators: reversed,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.trace.order, ['dim-S', 'dim-C', 'dim-G']);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
