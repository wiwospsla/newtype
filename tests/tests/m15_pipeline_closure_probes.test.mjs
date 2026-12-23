import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, loadProjectState, queryEulerField, queryLagrangeTrajectory, currentRevision } from '../kernel/journal.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createRawStore, putRawStone } from '../kernel/boundary_codec.mjs';
import { createFractalTree, createEvidenceDag, addEvidenceNode, retractEvidence } from '../kernel/fractal_tree.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';
const testMandate = createMandateAuthority({ secret: 'test-mandate-secret' });
const permitHandles = { issuePermit: testMandate.signPermit, verifyPermit: testMandate.verifyPermit };
import { verifyProofBundle, computeEnvelopeDigest } from '../kernel/contract.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m15-'));
const jsonCodec = { id: 'json', decode: (s) => JSON.parse(s), encode: (o) => JSON.stringify(o) };

const makeBaseDeps = (d, extra = {}) => {
  const dbPath = path.join(d, 'm15.sqlite');
  const journal = openJournal(dbPath);
  const rawStore = createRawStore();
  const stoneRef = putRawStone(rawStore, 'raw-main', { doc: 'offline save audit', secretToken: 'DO_NOT_LEAK' }, 1);
  let world = createWorld({ projectId: 'proj-m15', subjectId: 'sub-A' });
  world = addLayer(world, { layerId: 'L1', kind: 'fact', entities: { summary: 'init', secret: 'keep' } });
  const tree = createFractalTree({ rootGoal: 'offline_audit', gate: ['read', 'local_write'] });
  const dag = createEvidenceDag();
  addEvidenceNode(dag, { id: 'P1', version: 1, supportGroups: [] });
  addEvidenceNode(dag, { id: 'C1', version: 1, supportGroups: [[{ premiseId: 'P1', version: 1 }]] });
  return {
    dbPath, journal, rawStore, stoneRef, world, tree, dag,
    codec: jsonCodec, ...permitHandles,
    serverAllowedGate: ['read', 'local_write'],
    authorizedWriteKeys: ['summary'],
    outboundPolicy: { forbiddenKeys: ['secretToken'] },
    providers: {
      ig: () => [{ capabilityId: 'op-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9, C: 0.8 } }],
      delta: () => [{ capabilityId: 'op-C', metricKind: 'DELTA', rawValue: 0.7, unit: 'err', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.6, C: 0.9 } }],
    },
    operators: [
      { id: 'op-C', dimension: 'C', reads: ['raw_ok'], writes: ['checked'], run: () => ({ checked: true }) },
      { id: 'op-S', dimension: 'S', reads: [], writes: ['raw_ok'], run: () => ({ raw_ok: true }) },
    ],
    ...extra,
  };
};

test('P1 多维空间往返 + 证明自表达：全 8 模块贯穿、原石哈希一致、域外字段不变、输出独立可复核', () => {
  const d = mkDir();
  const deps = makeBaseDeps(d);
  try {
    const res = runPipeline(JSON.stringify({
      receiptId: 'rcpt-p1', branchId: 'b1', goal: 'offline_audit',
      space: {
        spaceId: 'sp-1', version: 1, gate: ['read'], summary: 's1', rawRef: deps.stoneRef,
        topology: { edges: [['a', 'b']] }, residual: [], children: [],
      },
      lensPatch: { summary: 'verified_ok' },
    }), deps);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(res.envelope && res.envelope.proof && res.envelope.proof.digest);
    // 嵌套键重排不影响规范化摘要
    const reordered = { ...res.envelope, scope: { layerId: res.envelope.scope.layerId, projectId: res.envelope.scope.projectId, subjectId: res.envelope.scope.subjectId, spaceId: res.envelope.scope.spaceId, allowedKeys: res.envelope.scope.allowedKeys } };
    assert.equal(computeEnvelopeDigest(reordered), res.envelope.proof.digest, '嵌套对象键顺序重排必须产出同一规范摘要');
    const verified = verifyProofBundle(res.envelope, { rawStore: deps.rawStore, allowedGate: deps.serverAllowedGate });
    assert.equal(verified.ok, true);
    assert.equal(res.nextWorld.layers[0].entities.secret, 'keep', 'Lens Frame 域外字段不变');
    assert.equal(res.outbound.includes('DO_NOT_LEAK'), false, '出站裁剪不得泄露越权原石字段');
  } finally {
    deps.journal.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('P2 自由空间缩放：改变容量预算，候选/停泊/Pareto/执行顺序一致联动', () => {
  const d = mkDir();
  const deps = makeBaseDeps(d, {
    providers: {
      ig: () => [
        { capabilityId: 'op-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9, C: 0.7 } },
        { capabilityId: 'op-extra', metricKind: 'IG', rawValue: 0.5, unit: 'bit', evidenceRef: 'P1', servesRootGoal: false, metrics: { P: 0.5, C: 0.5 } },
      ],
      delta: () => [
        { capabilityId: 'op-C', metricKind: 'DELTA', rawValue: 0.8, unit: 'err', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.6, C: 0.9 } },
      ],
    },
    zoomBudget: { maxCandidatesPerProvider: 2, maxTotalCandidates: 1 },
  });
  try {
    const r = runPipeline(JSON.stringify({ receiptId: 'rcpt-p2', branchId: 'b1', goal: 'offline_audit', lensPatch: { summary: 'tight' } }), deps);
    assert.equal(r.ok, true);
    assert.equal(r.trace.selectedCount, 1, '缩放预算 maxTotalCandidates=1 必须真实限制入选候选数');
    assert.equal(r.trace.parkedCount, 1, '无根锚定候选必须显式进入 parked');
  } finally {
    deps.journal.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('P3 证据与门禁互证：原石篡改、前提撤销、门禁扩大均在提交前拒绝，账本 journalRev 零新增', () => {
  const d = mkDir();
  const deps = makeBaseDeps(d);
  try {
    // 1) 门禁扩大 -> 拒绝，零提交
    const rEsc = runPipeline(JSON.stringify({
      receiptId: 'rcpt-esc', branchId: 'b-esc', goal: 'offline_audit',
      requestedGate: ['read', 'network_upload'], lensPatch: { summary: 'bad' },
    }), deps);
    assert.equal(rEsc.ok, false);
    assert.equal(currentRevision(deps.journal, 'proj-m15'), 0, '门禁扩大失败不得写入账本');

    // 2) 撤销前提 P1 使支撑证据 C1 失效 -> 拒绝，零提交
    retractEvidence(deps.dag, 'P1');
    const rRet = runPipeline(JSON.stringify({
      receiptId: 'rcpt-ret', branchId: 'b-ret', goal: 'offline_audit',
      requiredEvidenceId: 'C1', lensPatch: { summary: 'stale' },
    }), deps);
    assert.equal(rRet.ok, false);
    assert.equal(rRet.code, 'EVIDENCE_PREMISE_INACTIVE');
    assert.equal(currentRevision(deps.journal, 'proj-m15'), 0, '前提失效不得写入账本');

    // 3) 篡改原石存储 -> 拒绝，零提交
    deps.rawStore.delete('raw-main');
    const rRaw = runPipeline(JSON.stringify({
      receiptId: 'rcpt-raw', branchId: 'b-raw', goal: 'offline_audit',
      space: { spaceId: 'sp-1', version: 1, gate: ['read'], summary: 's1', rawRef: deps.stoneRef, topology: {}, residual: [], children: [] },
      lensPatch: { summary: 'tampered' },
    }), deps);
    assert.equal(rRaw.ok, false);
    assert.equal(rRaw.code, 'DANGLING_OR_CORRUPT_RAW_REF');
    assert.equal(currentRevision(deps.journal, 'proj-m15'), 0);

    // 4) space.gate 越权 -> GATE_ESCALATION_FORBIDDEN，零提交
    const rSpaceGate = runPipeline(JSON.stringify({
      receiptId: 'rcpt-sg', branchId: 'b-sg', goal: 'offline_audit',
      space: { spaceId: 'sp-sg', version: 1, gate: ['read', 'network_upload'], summary: 's', topology: {}, residual: [], children: [] },
      lensPatch: { summary: 'bad' },
    }), deps);
    assert.equal(rSpaceGate.ok, false);
    assert.equal(rSpaceGate.failedStage, 'gate');
    assert.equal(rSpaceGate.code, 'GATE_ESCALATION_FORBIDDEN');
    assert.equal(currentRevision(deps.journal, 'proj-m15'), 0, 'space.gate 越权不得写入账本');

    // 5) space.children[0].gate 越权 -> GATE_ESCALATION_FORBIDDEN，零提交
    const rChildGate = runPipeline(JSON.stringify({
      receiptId: 'rcpt-cg', branchId: 'b-cg', goal: 'offline_audit',
      space: {
        spaceId: 'sp-cg', version: 1, gate: ['read'], summary: 's', topology: {}, residual: [],
        children: [{ spaceId: 'sp-cg-1', version: 1, gate: ['read', 'admin'], summary: 'c', topology: {}, residual: [], children: [] }],
      },
      lensPatch: { summary: 'bad' },
    }), deps);
    assert.equal(rChildGate.ok, false);
    assert.equal(rChildGate.failedStage, 'gate');
    assert.equal(rChildGate.code, 'GATE_ESCALATION_FORBIDDEN');
    assert.equal(currentRevision(deps.journal, 'proj-m15'), 0, 'children[0].gate 越权不得写入账本');
  } finally {
    deps.journal.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('P4 提交与确定性归约回放：连续两分支绝不互相覆盖、重启完整恢复、E/T 对账一致、重复回执零副作用', () => {
  const d = mkDir();
  const deps = makeBaseDeps(d);
  try {
    const r1 = runPipeline(JSON.stringify({ receiptId: 'rcpt-b1', branchId: 'branch-1', goal: 'offline_audit', lensPatch: { summary: 'v1' } }), deps);
    assert.equal(r1.ok, true);
    const deps2 = { ...deps, world: r1.nextWorld, tree: r1.nextTree };
    const r2 = runPipeline(JSON.stringify({ receiptId: 'rcpt-b2', branchId: 'branch-2', goal: 'offline_audit', lensPatch: { summary: 'v2' } }), deps2);
    assert.equal(r2.ok, true);

    // 重复回执零副作用
    const dup = runPipeline(JSON.stringify({ receiptId: 'rcpt-b2', branchId: 'branch-2', goal: 'offline_audit', lensPatch: { summary: 'v2' } }), deps2);
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'REPLAYED_RECEIPT');

    deps.journal.close();

    // 重启重新打开 SQLite 确定性归约回放
    const jReopen = openJournal(deps.dbPath);
    try {
      const restored = loadProjectState(jReopen, 'proj-m15');
      assert.equal(restored.revision, 2);
      assert.ok(restored.state.treeNodes['branch-1'] && restored.state.treeNodes['branch-2'], '两分支必须完整保留不互相覆盖');
      const e = queryEulerField(jReopen, 'proj-m15');
      const t = queryLagrangeTrajectory(jReopen, 'proj-m15');
      assert.equal(e.totalEvents, 2);
      assert.equal(t.totalSteps, 2);
      assert.equal(e.totalEvents, currentRevision(jReopen, 'proj-m15'));
    } finally {
      jReopen.close();
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
