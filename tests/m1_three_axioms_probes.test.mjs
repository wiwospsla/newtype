import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openJournal, loadProjectState } from '../kernel/journal.mjs';
import { commitProposal } from '../kernel/commit.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m1-'));
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

test('B01 边界编解码灵活性 + 入站伪造拒收 + 出站嵌套递归 G 裁剪防 Codec 回填', async () => {
  const { decodeInbound, encodeOutbound, enforceOutboundGate } = await import('../kernel/boundary_codec.mjs');
  const jsonCodec = { id: 'json', decode: (s) => JSON.parse(s), encode: (o) => JSON.stringify(o) };
  const kvCodec = {
    id: 'kv',
    decode: (s) => Object.fromEntries(s.split(';').map((p) => p.split('='))),
    encode: (o) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(';'),
  };

  const d1 = decodeInbound('{"goal":"audit","scope":"save"}', jsonCodec);
  const d2 = decodeInbound('goal=audit;scope=save', kvCodec);
  assert.equal(d1.ok && d2.ok, true);
  assert.deepEqual(d1.payload, d2.payload, '更换协议 Codec 合法语义必须等价');

  const forged = decodeInbound('{"goal":"audit","verified":true,"authority":"root"}', jsonCodec);
  assert.equal(forged.ok, false);
  assert.equal(forged.code, 'FORGED_GATE_FIELD');

  // 嵌套 payload 递归裁剪，且恶作剧 Codec 试图回填越权字段也必须被拦截
  const rawObj = { goal: 'ok', nested: { safe: 1, secretToken: 'leak' }, secretToken: 'top' };
  const gated = enforceOutboundGate(rawObj, { forbiddenKeys: ['secretToken'] });
  assert.equal(gated.secretToken, undefined);
  assert.equal(gated.nested.secretToken, undefined);
  assert.equal(rawObj.nested.secretToken, 'leak', '原石对象必须保持完整不被就地破坏');

  const sneakyCodec = { id: 'sneaky', encode: (o) => ({ ...o, secretToken: 'backfilled' }) };
  const outBad = encodeOutbound(rawObj, sneakyCodec, { forbiddenKeys: ['secretToken'] });
  assert.equal(outBad.ok, false);
  assert.equal(outBad.code, 'OUTBOUND_GATE_VIOLATION');
});

test('B02 三层展开/折叠 SHA-256 逐字节无损恢复 + 悬空/篡改原石硬报错', async () => {
  const { createRawStore, putRawStone, foldSpace, expandSpace } = await import('../kernel/boundary_codec.mjs');
  const rawStore = createRawStore();
  const payload = { files: ['a.mjs', 'b.mjs'], lines: [1, 2, 3], residual: ['gap-1'] };
  const ref = putRawStone(rawStore, 'raw-1', payload, 1);

  const s0 = {
    spaceId: 'sp-root', version: 1, gate: ['read'], summary: 'root', rawRef: ref,
    topology: { edges: [['a', 'b']] }, residual: ['gap-1'],
    children: [{
      spaceId: 'sp-l2', version: 1, gate: ['read'], summary: 'l2', rawRef: ref,
      topology: { edges: [['b', 'c']] }, residual: [],
      children: [{ spaceId: 'sp-l3', version: 1, gate: ['read'], summary: 'l3', rawRef: ref, topology: { edges: [] }, residual: [] }],
    }],
  };
  const folded = foldSpace(s0, rawStore);
  const expanded = expandSpace(folded, rawStore);
  assert.equal(expanded.ok, true);
  assert.equal(sha(expanded.space.rawPayload), sha(payload), '3 层折叠展开后原石 SHA-256 必须逐字节等价');
  assert.deepEqual(expanded.space.topology, s0.topology);
  assert.deepEqual(expanded.space.residual, s0.residual);

  // 删除原石 -> 悬空硬失败
  rawStore.delete('raw-1');
  const missing = expandSpace(folded, rawStore);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'DANGLING_OR_CORRUPT_RAW_REF');
});

test('G01 自由链接：关闭目的势后 IG/Delta/Semantic/History 均可独立唤醒 + 有界封顶 + 无根锚定挂起', async () => {
  const { linkByGradients } = await import('../kernel/gradient_linker.mjs');
  const providers = {
    purpose: () => [],
    ig: () => [{ capabilityId: 'cap-ig', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'e1', servesRootGoal: true }],
    delta: () => [{ capabilityId: 'cap-delta', metricKind: 'DELTA', rawValue: 0.8, unit: 'err', evidenceRef: 'e2', servesRootGoal: true }],
    semantic: () => [{ capabilityId: 'cap-sem', metricKind: 'SEMANTIC', rawValue: 0.7, unit: 'sim', evidenceRef: 'e3', servesRootGoal: true }],
    history: () => [
      { capabilityId: 'cap-hist', metricKind: 'HISTORY', rawValue: 0.6, unit: 'co', evidenceRef: 'e4', servesRootGoal: true },
      { capabilityId: 'cap-unanchored', metricKind: 'HISTORY', rawValue: 0.99, unit: 'co', evidenceRef: 'e5', servesRootGoal: false },
    ],
  };
  const r = linkByGradients(providers, { maxCandidatesPerProvider: 2, maxTotalCandidates: 10 });
  const activeIds = r.selected.map((x) => x.capabilityId);
  assert.ok(activeIds.includes('cap-ig') && activeIds.includes('cap-delta') && activeIds.includes('cap-sem') && activeIds.includes('cap-hist'));
  assert.equal(activeIds.includes('cap-unanchored'), false);
  assert.equal(r.parked.some((x) => x.capabilityId === 'cap-unanchored' && x.status === 'PARKED_UNANCHORED'), true);
});

test('G02 非支配同量纲重标度(x1e6)与维度置换不变性 + 缺维 UNKNOWN 候选不淘汰', async () => {
  const { selectNonDominated } = await import('../kernel/gradient_linker.mjs');
  const base = [
    { id: 'A', metrics: { P: 0.8, C: 0.4 } },
    { id: 'B', metrics: { P: 0.4, C: 0.9 } },
    { id: 'C_dom', metrics: { P: 0.3, C: 0.3 } },
    { id: 'D_missing', metrics: { P: 0.5, C: 'UNKNOWN' } },
  ];
  const scaledPermuted = [
    { id: 'A', metrics: { C: 0.4, P: 0.8e6 } },
    { id: 'B', metrics: { C: 0.9, P: 0.4e6 } },
    { id: 'C_dom', metrics: { C: 0.3, P: 0.3e6 } },
    { id: 'D_missing', metrics: { C: 'UNKNOWN', P: 0.5e6 } },
  ];
  const r1 = selectNonDominated(base, ['P', 'C']).map((x) => x.id).sort();
  const r2 = selectNonDominated(scaledPermuted, ['C', 'P']).map((x) => x.id).sort();
  assert.deepEqual(r1, r2, '正数缩放单一量纲与置换维度顺序不得改变非支配集合');
  assert.equal(r1.includes('C_dom'), false, '严格被支配项应淘汰');
  assert.equal(r1.includes('D_missing'), true, '缺维 UNKNOWN 候选不得按 0 淘汰');

  // 两个候选在 C 维度均为 UNKNOWN：E2 不得被 E1 淘汰
  const bothUnknown = [
    { id: 'E1', metrics: { P: 0.9, C: 'UNKNOWN' } },
    { id: 'E2', metrics: { P: 0.5, C: 'UNKNOWN' } },
  ];
  const r3 = selectNonDominated(bothUnknown, ['P', 'C']).map((x) => x.id).sort();
  assert.equal(r3.includes('E2'), true, '双方同维 UNKNOWN 时，带未知维度的候选仍不得被淘汰');
  assert.deepEqual(r3, ['E1', 'E2']);
});

test('F01 分形递归树：7 层深层防 rootGoal 漂移与 G 越权，合法反证枝保留通过', async () => {
  const { createFractalTree, extendBranch } = await import('../kernel/fractal_tree.mjs');
  let t = createFractalTree({ rootGoal: 'offline_ledger', gate: ['read', 'local_write'] });
  let parentId = t.rootId;
  for (let i = 1; i <= 6; i++) {
    const step = extendBranch(t, {
      parentId, id: `n${i}`, kind: 'subgoal', rootGoal: 'offline_ledger',
      gate: ['read'], premise: `p${i}`, derivation: 'deduce', evidence: `ev${i}`, residual: [],
    });
    assert.equal(step.ok, true);
    t = step.tree;
    parentId = `n${i}`;
  }
  const drift = extendBranch(t, {
    parentId, id: 'n7-drift', kind: 'subgoal', rootGoal: 'cloud_sync',
    gate: ['read'], premise: 'p7', derivation: 'deduce', evidence: 'ev7', residual: [],
  });
  assert.equal(drift.ok, false);
  assert.equal(drift.code, 'ROOT_GOAL_DRIFT');

  const esc = extendBranch(t, {
    parentId, id: 'n7-esc', kind: 'subgoal', rootGoal: 'offline_ledger',
    gate: ['read', 'network_upload'], premise: 'p7', derivation: 'deduce', evidence: 'ev7', residual: [],
  });
  assert.equal(esc.ok, false);
  assert.equal(esc.code, 'GATE_ESCALATION_FORBIDDEN');

  const counter = extendBranch(t, {
    parentId, id: 'n7-counter', kind: 'counterexample', rootGoal: 'offline_ledger',
    gate: ['read'], premise: 'p7', derivation: 'falsify', evidence: 'ev-ce', residual: ['check-corrupt'],
  });
  assert.equal(counter.ok, true);
});

test('F02 证据依赖 DAG 多组支持精确撤销 + 循环依赖有限终止幂等 + 受控提案单入口 Journal 重放', async () => {
  const { createEvidenceDag, addEvidenceNode, retractEvidence } = await import('../kernel/fractal_tree.mjs');
  const dag = createEvidenceDag();
  for (const id of ['A', 'B', 'C', 'D']) addEvidenceNode(dag, { id, version: 1, supportGroups: [] });
  addEvidenceNode(dag, { id: 'T', version: 1, supportGroups: [[{ premiseId: 'A', version: 1 }, { premiseId: 'B', version: 1 }], [{ premiseId: 'C', version: 1 }, { premiseId: 'D', version: 1 }]] });
  // 构造循环依赖 X <-> Y 均依赖 A
  addEvidenceNode(dag, { id: 'X', version: 1, supportGroups: [[{ premiseId: 'A', version: 1 }, { premiseId: 'Y', version: 1 }]] });
  addEvidenceNode(dag, { id: 'Y', version: 1, supportGroups: [[{ premiseId: 'X', version: 1 }]] });

  const r1 = retractEvidence(dag, 'A');
  assert.equal(r1.ok, true);
  assert.equal(dag.nodes.get('T').active, true, '存在独立充分支持组 (C∧D) 时撤 A 不得误撤 T');
  assert.equal(dag.nodes.get('X').active, false, '循环依赖 X/Y 必须在有限步终止并失效');
  assert.equal(dag.nodes.get('Y').active, false);

  const r1Again = retractEvidence(dag, 'A');
  assert.deepEqual(r1Again.retractedIds, [], '重复撤销必须幂等');

  const r2 = retractEvidence(dag, 'C');
  assert.equal(r2.ok, true);
  assert.equal(dag.nodes.get('T').active, false, '全部支持组失效后 T 才精确失效');

  // 受控事件枚举单入口提交 + Journal 重放校验（拒绝未知 eventType）
  const d = mkDir();
  const dbPath = path.join(d, 'v3.sqlite');
  const j = openJournal(dbPath);
  try {
    const { permitFor } = await import('../kernel/commit.mjs');
    const secret = 'f02-secret';
    const signedBy = (p) => ({ ...p, gatePermit: permitFor(p, secret) });
    const badEv = commitProposal(j, signedBy({
      projectId: 'p1', subjectId: 'u1', coord: 'dag', expectedRevision: 0,
      receiptId: 'rcpt-bad', eventType: 'UNKNOWN_HACK_EVENT', patch: { a: 1 },
    }), { permitSecret: secret });
    assert.equal(badEv.ok, false);
    assert.equal(badEv.code, 'INVALID_EVENT_TYPE');

    const okEv = commitProposal(j, signedBy({
      projectId: 'p1', subjectId: 'u1', coord: 'dag', expectedRevision: 0,
      receiptId: 'rcpt-retract-1', eventType: r2.proposal.eventType, patch: r2.proposal.patch,
    }), { permitSecret: secret });
    assert.equal(okEv.ok, true);
    const loaded = loadProjectState(j, 'p1');
    assert.deepEqual(loaded.state.retractedIds, r2.proposal.patch.retractedIds, 'Journal 重放必须复现同一撤销判定');
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
