import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, loadProjectState, listProjectEvents, currentRevision } from '../kernel/journal.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createRawStore, putRawStone } from '../kernel/boundary_codec.mjs';
import { createFractalTree, createEvidenceDag, addEvidenceNode } from '../kernel/fractal_tree.mjs';
import { scheduleOperators } from '../kernel/scheduler.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';
import * as S from '../dims/S.mjs';
import * as C from '../dims/C.mjs';
import * as G from '../dims/G.mjs';
import * as P from '../dims/P.mjs';
import * as O from '../dims/O.mjs';
import * as L from '../dims/L.mjs';
import * as I from '../dims/I.mjs';
import * as E from '../dims/E.mjs';
const testMandate = createMandateAuthority({ secret: 'test-mandate-secret' });
const permitHandles = { issuePermit: testMandate.signPermit, verifyPermit: testMandate.verifyPermit };
import * as T from '../dims/T.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m25-'));
const jsonCodec = { id: 'json', decode: (s) => JSON.parse(s), encode: (o) => JSON.stringify(o) };

test('M25-1 scheduler strictReads 缺上游写入者必拒 + 9/9 维算子全真消费真产出（零空壳）', () => {
  const broken = scheduleOperators([{ id: 'orphan', dimension: 'C', reads: ['ghost_key'], writes: ['out'], run: () => ({ out: 1 }) }], { strictReads: true });
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'MISSING_UPSTREAM_WRITER');

  const all9 = [
    T.asTOperator(), E.asEOperator(), I.asIOperator(), O.asOOperator(),
    P.asPOperator(), L.asLOperator(), G.asGOperator(), C.asCOperator(), S.asSOperator(),
  ];
  const plan = scheduleOperators(all9, { strictReads: true });
  assert.equal(plan.ok, true);
  const ctx = {
    raw_input: { cue: 'save_corrupt', action: 'reject', outcome: 'ok', verbatimRef: 'ref#1', coord: 'zone:save', subjectId: 'u1' },
  };
  for (const op of plan.order) {
    const res = op.run(ctx);
    assert.ok(res && typeof res === 'object', `${op.id} 返回非对象`);
    for (const w of op.writes) {
      assert.ok(res[w] !== undefined && res[w] !== null, `${op.id} 未产出声明的 writes 键 ${w}`);
      assert.ok(Array.isArray(res[w].metrics) && res[w].metrics.length > 0, `${op.id} 缺少真实物理量纲读数 metrics`);
      assert.equal(res[w].metrics.every((m) => m.dimension === op.dimension), true, `${op.id} 读数量纲不匹配`);
    }
    Object.assign(ctx, res);
  }
});

test('M25-2 G 硬门禁注入生效（禁忌/不可逆拒收）+ 出站编码前置防脏提交 + 在线 nextWorld 与重启重放 100% 一致', () => {
  const d = mkDir();
  const dbPath = path.join(d, 'm25.sqlite');
  const j = openJournal(dbPath);
  const rawStore = createRawStore();
  putRawStone(rawStore, 'r1', { ok: true }, 1);
  const world = addLayer(createWorld({ projectId: 'p-m25', subjectId: 'u1' }), { layerId: 'L1', kind: 'fact', entities: { x: 0, keep: 'ok' } });
  const tree = createFractalTree({ rootGoal: 'offline_audit', gate: ['read'] });
  const dag = createEvidenceDag();
  addEvidenceNode(dag, { id: 'P1', version: 1, supportGroups: [] });

  const policy = G.createGatePolicy({ allowedCapabilities: ['read'], taboos: ['rm_rf'], maxReversibility: 'R1' });
  const usedTokens = new Set();
  const baseDeps = {
    journal: j, rawStore, world, tree, dag,
    codec: jsonCodec, ...permitHandles,
    serverAllowedGate: ['read'],
    authorizedWriteKeys: ['x'],
    outboundPolicy: { forbiddenKeys: ['secretToken'] },
    hardGateEvaluator: (act) => G.evaluateHardGate(policy, act, { usedTokens }),
    providers: {
      ig: () => [{ capabilityId: 'dim-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9, C: 0.9 } }],
    },
    operators: [S.asSOperator()],
  };

  try {
    // 1) G 禁忌命中 -> 拒绝且零提交
    const rTaboo = runPipeline(JSON.stringify({
      receiptId: 'r-taboo', branchId: 'b-taboo', goal: 'offline_audit',
      action: { capability: 'read', target: 'rm_rf /', reversibility: 'R0' },
      lensPatch: { x: 99 },
    }), baseDeps);
    assert.equal(rTaboo.ok, false);
    assert.equal(rTaboo.failedStage, 'gate');
    assert.equal(currentRevision(j, 'p-m25'), 0, 'G 禁忌拒绝时账本不得递增');

    // 2) 出站 Codec 回填越权字段 -> 出站前置拦死，账本零新增（绝不留脏提交！）
    const rBadOut = runPipeline(JSON.stringify({
      receiptId: 'r-out', branchId: 'b-out', goal: 'offline_audit',
      action: { capability: 'read', target: 'a.mjs', reversibility: 'R0' },
      lensPatch: { x: 77 },
    }), { ...baseDeps, codec: { id: 'bad', decode: (s) => JSON.parse(s), encode: (o) => ({ ...o, secretToken: 'leak' }) } });
    assert.equal(rBadOut.ok, false);
    assert.equal(rBadOut.code, 'OUTBOUND_GATE_VIOLATION');
    assert.equal(currentRevision(j, 'p-m25'), 0, '出站失败必须在提交前拦住，账本零新增');

    // 3) 合法贯穿提交 -> 在线 nextWorld.x === 1 且重启重放 state.worldState.x === 1，且真实 SQLite 落账行可直接喂 dims/E,T！
    const rOk = runPipeline(JSON.stringify({
      receiptId: 'r-ok', branchId: 'b-ok', goal: 'offline_audit',
      action: { capability: 'read', target: 'a.mjs', reversibility: 'R0' },
      lensPatch: { x: 1 },
    }), baseDeps);
    assert.equal(rOk.ok, true, JSON.stringify(rOk));
    assert.equal(rOk.nextWorld.layers[0].entities.x, 1);

    const sqlRows = listProjectEvents(j, 'p-m25');
    assert.equal(sqlRows.length, 1);
    const eu = E.projectEulerFromEvents(sqlRows);
    const la = T.projectLagrangeFromEvents(sqlRows);
    assert.equal(eu.ok && la.ok, true, '真实 SQLite 落账行必须直接被 dims/E 和 dims/T 识别');
    assert.equal(T.verifyETConservation(eu, la, sqlRows).ok, true);

    j.close();
    const j2 = openJournal(dbPath);
    try {
      const replayed = loadProjectState(j2, 'p-m25');
      assert.equal(replayed.state.worldState.x, 1, '重启重放后的 worldState.x 必须与在线 nextWorld 一致');
    } finally {
      j2.close();
    }
  } finally {
    try { j.close(); } catch (_e) { void _e; }
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M25-3 dims/C.mjs 保留有限 validTo 不再写死为 null + dims/E,T verifyETConservation 拦截等量错配', () => {
  const st = C.createConfirmationStore();
  const r = C.assertClaim(st, { id: 'k1', scope: 's1', claim: 'c1', verbatimRef: 'ref', validFrom: 10, validTo: 100, now: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.belief.validTo, 100, '有限 validTo 不得被静默写死为 null');

  const mismatch = T.verifyETConservation(
    { ok: true, totalEvents: 1, eventIds: ['e1'] },
    { ok: true, totalSteps: 1, eventIds: ['e2'] },
    [{ eventId: 'e1', coord: 'z', subjectId: 'u' }],
  );
  assert.equal(mismatch.ok, false, '等量但 eventId 集合错配必须被守恒校验拦截');
});

function mkPipelineDeps(d, extra = {}) {
  const j = openJournal(path.join(d, 'x.sqlite'));
  const rawStore = createRawStore();
  const world = addLayer(createWorld({ projectId: 'p-x', subjectId: 'u1' }), { layerId: 'L1', kind: 'fact', entities: { x: 0, keep: 'ok' } });
  const dag = createEvidenceDag();
  addEvidenceNode(dag, { id: 'P1', version: 1, supportGroups: [] });
  const providers = {
    ig: () => [{ capabilityId: 'dim-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9, C: 0.9 } }],
  };
  return {
    j, deps: {
      journal: j, rawStore, world, dag, tree: createFractalTree({ rootGoal: 'g', gate: ['read'] }), codec: jsonCodec, ...permitHandles,
      serverAllowedGate: ['read'], authorizedWriteKeys: ['x'], outboundPolicy: { forbiddenKeys: [] }, providers, operators: [S.asSOperator()], ...extra,
    },
  };
}

test('M25-4 P0-A action without hardGateEvaluator fails closed with zero ledger growth', () => {
  const d = mkDir();
  const { j, deps } = mkPipelineDeps(d);
  try {
    const r = runPipeline(JSON.stringify({
      receiptId: 'r1', branchId: 'b1', goal: 'g', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
    }), deps);
    assert.equal(r.ok, false);
    assert.equal(r.failedStage, 'gate');
    assert.equal(r.code, 'HARD_GATE_EVALUATOR_MISSING');
    assert.equal(currentRevision(j, 'p-x'), 0);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M25-5 P0-B replay preserves untouched entity fields (keep:ok,x:1)', () => {
  const d = mkDir();
  const { j, deps } = mkPipelineDeps(d);
  try {
    const r = runPipeline(JSON.stringify({ receiptId: 'r1', branchId: 'b1', goal: 'g', lensPatch: { x: 1 } }), deps);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.nextWorld.layers[0].entities, { x: 1, keep: 'ok' });
    assert.deepEqual(loadProjectState(j, 'p-x').state.worldState, { x: 1, keep: 'ok' });
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M25-6 P0-C operation_flux perturbation changes attention_allocation; pipeline schedules strictly', () => {
  const run = (flux) => I.asIOperator().run({ operation_flux: flux, topology_connectivity: {} }).attention_allocation.bank.sti;
  const low = run({ reynolds: { re: 0.1 } });
  const high = run({ reynolds: { re: 50 } });
  assert.notDeepEqual(low, high);
  assert.notDeepEqual(run({ metrics: [{ metric: 'predictionErrorRate', value: 0.9 }] }), run({ metrics: [{ metric: 'predictionErrorRate', value: 0 }] }));

  const d = mkDir();
  const orphan = { id: 'dim-S', dimension: 'S', reads: ['ghost_key'], writes: ['o'], run: () => ({ o: 1 }) };
  const { j, deps } = mkPipelineDeps(d, { operators: [orphan] });
  try {
    const r = runPipeline(JSON.stringify({ receiptId: 'r1', branchId: 'b1', goal: 'g' }), deps);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'MISSING_UPSTREAM_WRITER');
    assert.equal(currentRevision(j, 'p-x'), 0);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M25-7 P1 common mismatch of E and T against source ids is rejected', () => {
  const events = [{ eventId: 'a', coord: 'z', subjectId: 'u' }];
  const res = E.verifyETConservation({ ok: true, totalEvents: 1, eventIds: ['b'] }, { ok: true, totalSteps: 1, eventIds: ['b'] }, events);
  assert.equal(res.ok, false);
  const good = E.verifyETConservation({ ok: true, totalEvents: 1, eventIds: ['a'] }, { ok: true, totalSteps: 1, eventIds: ['a'] }, events);
  assert.equal(good.ok, true);
});
