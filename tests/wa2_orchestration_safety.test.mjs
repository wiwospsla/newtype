// W-A2 Blue-Team Falsification Suite: Orchestration & Execution Safety (4 Real Bugs Found in Agency Audit #4)
//   WA2-1: kernel/pipeline.mjs rejects async/thenable operator outputs (OPERATOR_ASYNC_UNSUPPORTED) instead of letting Promise pass isObj().
//   WA2-2: kernel/scheduler.mjs rejects two operators declaring the same write key (WRITE_KEY_CONFLICT) instead of silent overwrite.
//   WA2-3: runtime/facade.mjs prevents world/journal from advancing when input.fileEffect fails (zero split-brain between world & disk!).
//   WA2-4: runtime/facade.mjs forwards requiredEvidenceId into runPipeline so inactive/missing evidence premise blocks execution (EVIDENCE_PREMISE_INACTIVE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scheduleOperators } from '../kernel/scheduler.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { openJournal, currentRevision } from '../kernel/journal.mjs';
import { createFractalTree, createEvidenceDag } from '../kernel/fractal_tree.mjs';
import { createPermitAuthority } from '../kernel/capability.mjs';
import { createRawStore } from '../kernel/boundary_codec.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-wa2-'));

test('WA2-1 算子完成屏障(pipeline)：算子返回 Promise/thenable 时必须硬拒 OPERATOR_ASYNC_UNSUPPORTED，绝不混入 opCtx', () => {
  const d = mkDir();
  const journal = openJournal(path.join(d, 'wa2-1.sqlite'));
  const auth = createPermitAuthority({ secret: 'wa2-1' });
  try {
    const world = addLayer(createWorld({ projectId: 'p-wa21', subjectId: 'u1' }), {
      layerId: 'main', kind: 'fact', entities: { x: 0 },
    });
    const asyncOp = {
      id: 'op-async', dimension: 'S', reads: ['raw_input'], writes: ['bad_out'],
      run: async () => ({ bad_out: 1 }),
    };
    const res = runPipeline({
      projectId: 'p-wa21', subjectId: 'u1', receiptId: 'r-1', branchId: 'b1', goal: 'g',
      lensPatch: { x: 1 },
    }, {
      world, journal, rawStore: createRawStore(),
      tree: createFractalTree({ rootGoal: 'g', gate: ['read'] }),
      dag: createEvidenceDag(),
      serverAllowedGate: ['read'],
      authorizedWriteKeys: ['x'],
      providers: {
        S: [{ capabilityId: 'op-async', metricKind: 'S', rawValue: 1, unit: 'u', evidenceRef: 'E', servesRootGoal: true, metrics: { P: 1, C: 1 } }],
      },
      operators: [asyncOp],
      codec: { decode: (x) => x, encode: (x) => x },
      issuePermit: auth.signPermit, verifyPermit: auth.verifyPermit,
    });
    assert.equal(res.ok, false, 'Promise/thenable 算子输出绝不得被当成普通对象放行');
    assert.equal(res.failedStage, 'operator');
    assert.equal(res.code, 'OPERATOR_ASYNC_UNSUPPORTED');
    assert.equal(currentRevision(journal, 'p-wa21'), 0);
  } finally {
    journal.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WA2-2 同键写冲突裁决(scheduler)：两个算子声明写同一个键时必须硬拒 WRITE_KEY_CONFLICT，绝不静默覆盖', () => {
  const ops = [
    { id: 'op-A', reads: ['raw_input'], writes: ['shared_key'], run: () => ({ shared_key: 1 }) },
    { id: 'op-B', reads: ['raw_input'], writes: ['shared_key'], run: () => ({ shared_key: 2 }) },
  ];
  const res = scheduleOperators(ops, { strictReads: true, initialKeys: ['raw_input'] });
  assert.equal(res.ok, false, '两个算子同写 shared_key 必须被调度器硬拒');
  assert.equal(res.code, 'WRITE_KEY_CONFLICT');
});

test('WA2-3 外部文件失败防世界偷跑(facade)：fileEffect 失败时 SQLite 账本与内存世界版本必须保持 0（零分裂）', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const targetPath = path.join(d, 'no-advance.txt');
    const r = facade.runTask({
      projectId: 'p-wa23', subjectId: 'u1', receiptId: 'wa23-1', branchId: 'b1',
      goal: 'atomic_effect', action: { capability: 'local_write', target: 'no-advance.txt', reversibility: 'R1' },
      lensPatch: { k: 1 },
      fileEffect: { effectId: 'eff-wa23', targetPath, content: null },
    });
    assert.equal(r.ok, false);
    assert.equal(r.failedStage, 'external_effect');
    // 关键硬断言：外部文件失败时，世界版本绝不能悄悄偷跑到 revision=1！
    assert.equal(facade.getProjectSnapshot('p-wa23').revision, 0, 'fileEffect 失败时内部世界与账本绝不能前进');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WA2-4 真实证据前置门禁透传(facade)：传入未激活/不存在的 requiredEvidenceId 时 runTask 必拒 EVIDENCE_PREMISE_INACTIVE', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r = facade.runTask({
      projectId: 'p-wa24', subjectId: 'u1', receiptId: 'wa24-1', branchId: 'b1',
      goal: 'need_evidence', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { k: 1 },
      requiredEvidenceId: 'ev-missing-or-retracted',
    });
    assert.equal(r.ok, false, '缺失/已撤回的 requiredEvidenceId 必须阻断执行');
    assert.equal(r.failedStage, 'evidence');
    assert.equal(r.code, 'EVIDENCE_PREMISE_INACTIVE');
    assert.equal(facade.getProjectSnapshot('p-wa24').revision, 0);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WA2-5 证据与门禁严格先于文件外效(facade)：同时携带合法 fileEffect 与缺失证据/禁忌动作时，零落盘且世界版本为 0', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const p1 = path.join(d, 'should-not-write-1.txt');
    const rEv = facade.runTask({
      projectId: 'p-wa25', subjectId: 'u1', receiptId: 'wa25-1', branchId: 'b1',
      goal: 'g_guard', action: { capability: 'local_write', target: 'ok.txt', reversibility: 'R1' },
      lensPatch: { k: 1 }, requiredEvidenceId: 'ev-inactive',
      fileEffect: { effectId: 'eff-wa25-1', targetPath: p1, content: 'MUST_NOT_EXIST' },
    });
    assert.equal(rEv.ok, false);
    assert.equal(rEv.failedStage, 'evidence');
    assert.equal(fs.existsSync(p1), false, '证据门禁拒绝时绝不允许提前把文件写到磁盘');

    const p2 = path.join(d, 'should-not-write-2.txt');
    const rGate = facade.runTask({
      projectId: 'p-wa25', subjectId: 'u1', receiptId: 'wa25-2', branchId: 'b2',
      goal: 'g_guard', action: { capability: 'local_write', target: 'rm_rf', reversibility: 'R1' },
      lensPatch: { k: 2 },
      fileEffect: { effectId: 'eff-wa25-2', targetPath: p2, content: 'MUST_NOT_EXIST' },
    });
    assert.equal(rGate.ok, false);
    assert.equal(rGate.failedStage, 'gate');
    assert.equal(fs.existsSync(p2), false, '禁忌门禁拒绝时绝不允许提前把文件写到磁盘');
    assert.equal(facade.getProjectSnapshot('p-wa25').revision, 0);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
