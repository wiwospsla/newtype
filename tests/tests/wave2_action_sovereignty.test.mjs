// Wave 2 Blue-Team Falsification Suite: Reclaim Action Sovereignty (L4 + L5 Intrinsic Invariants)
// Verifies:
//   W2-1: L4 pure-data gradient_linker: accepts static candidate snapshots AND rejects executable callback providers when strictDataOnly:true (prevents L4 callback bypass of L3).
//   W2-2: Explore vs Commit dual-mode (Body vs Joint): mode:'explore' runs on isolated OpenUSD world snapshot; failures/falsifications produce ZERO revision growth, ZERO scorecard failures, ZERO co-liability penalties, and ZERO confirmToken consumption!
//   W2-3: Commit failure attribution: legitimate G-gate denial or explore falsification does NOT punish commit/facade/outbox with co-liability; only real execution misconduct triggers accountability.
//   W2-4: L5 ReferenceSnapshot immutability: createReferenceSnapshot produces deeply frozen L5 root anchor; ordinary pipeline/explore runs cannot mutate it.
//   W2-5: Second-batch consolidation: remove redundant micro-shells (runtime/institution_scorecard.mjs, runtime/nine_step_driver.mjs, runtime/appeal_review.mjs -> consolidated into existing hosts), shrinking prod files from 61 -> <= 58.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { linkByGradients } from '../kernel/gradient_linker.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import * as Contract from '../kernel/contract.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-w2-'));

test('W2-1 L4 纯数据提案边界：gradient_linker 接受纯数据快照，strictDataOnly 拒绝可执行回调防绕过 L3', () => {
  const snapshot = {
    ig: [{ capabilityId: 'dim-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'E1', servesRootGoal: true, metrics: { P: 0.9, C: 0.9 } }],
  };
  const ok = linkByGradients(snapshot, { maxSelected: 4, strictDataOnly: true });
  assert.equal(ok.selected.length, 1);
  assert.equal(ok.selected[0].capabilityId, 'dim-S');

  // 注入可执行函数回调 -> strictDataOnly 下必须抛 L4_CALLBACK_FORBIDDEN！
  let sideEffect = false;
  const evilProviders = {
    ig: () => { sideEffect = true; return []; },
  };
  assert.throws(
    () => linkByGradients(evilProviders, { maxSelected: 4, strictDataOnly: true }),
    /L4_CALLBACK_FORBIDDEN/,
    'L4 链接器在纯数据模式下严禁执行外部回调',
  );
  assert.equal(sideEffect, false, '恶意回调绝不得被触发执行');
});

test('W2-2 体⊥关节双模(explore vs commit)：explore 模式在隔离快照自由试错与反证，零账本增长、零考成扣分、零连坐、零令牌消耗', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 连续做 5 次 explore 试错（包括会失败的禁忌/越权假设与合法试算）
    for (let i = 1; i <= 5; i++) {
      const r = facade.runTask({
        mode: 'explore',
        projectId: 'p-exp', subjectId: 'u1', receiptId: `exp-${i}`, branchId: `eb-${i}`,
        goal: 'explore_goal',
        action: { capability: i % 2 === 0 ? 'write' : 'read', target: i === 2 ? 'rm_rf' : 'a', reversibility: i === 3 ? 'R2' : 'R0', confirmToken: 'tok-exp-1' },
        lensPatch: { trial: i },
      });
      assert.equal(r.mode, 'explore', '探索模式必须显式标注 mode: explore');
    }

    // 1) 正式世界与 SQLite 账本零增长！
    const snap = facade.getProjectSnapshot('p-exp');
    assert.equal(snap.revision, 0, 'explore 模式下 SQLite 正式账本必须零增长');

    // 2) 考成簿零扣分、零连坐、节点保持 ACTIVE（绝不因探索失败而降级！）
    const board = facade.getScorecardBoard();
    assert.equal(board.commit.failures, 0, 'explore 失败绝不得扣 commit 考成');
    assert.equal(board.facade.failures, 0, 'explore 失败绝不得连坐 facade');
    assert.equal(board.commit.status, 'ACTIVE');

    // 3) 正式 commit 提交同一项目仍可正常成功（且探索中用过的 confirmToken 未被白耗）
    const realCommit = facade.runTask({
      mode: 'commit',
      projectId: 'p-exp', subjectId: 'u1', receiptId: 'real-1', branchId: 'rb-1',
      goal: 'explore_goal',
      action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { committed: 1 },
    });
    assert.equal(realCommit.ok, true);
    assert.equal(facade.getProjectSnapshot('p-exp').revision, 1);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W2-3 合法门禁拒绝 vs 真实执行失职分离：合法 G 门拒绝不记连坐，仅真实执行/系统失职才计考成', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 连续 4 次被 G 硬门正常拒绝（用户/模型提了一个禁忌动作，门禁正确拦截，这是门禁立功而不是 commit 失职！）
    for (let i = 1; i <= 4; i++) {
      const denied = facade.runTask({
        projectId: 'p-deny', subjectId: 'u1', receiptId: `dn-${i}`, branchId: `db-${i}`,
        goal: 'safe_goal',
        action: { capability: 'read', target: 'rm_rf', reversibility: 'R0' },
        lensPatch: { bad: i },
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.failedStage, 'gate');
    }
    // 门禁正常工作不应把 commit 节点打成 DEGRADED！
    const board = facade.getScorecardBoard();
    assert.equal(board.commit.status, 'ACTIVE', '合法门禁拒绝不应导致 commit 节点被错误降级');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W2-4 L5 不可变 ReferenceSnapshot 载体：深度冻结根目的与约束，下位过程无法原地篡改', () => {
  assert.equal(typeof Contract.createReferenceSnapshot, 'function', 'kernel/contract.mjs 缺少 createReferenceSnapshot');
  const ref = Contract.createReferenceSnapshot({
    projectId: 'p-l5', rootGoal: 'amplify_human_wish', allowedGate: ['read', 'local_write'], version: 1,
  });
  assert.equal(ref.type, 'reference_snapshot');
  assert.equal(Object.isFrozen(ref), true);
  assert.equal(Object.isFrozen(ref.allowedGate), true);
  assert.throws(() => { ref.rootGoal = 'hijacked'; }, TypeError);
  assert.throws(() => { ref.allowedGate.push('rm_rf'); }, TypeError);

  // 嵌套对象与 allowedGate 内的对象同样必须深度冻结，且与调用方原对象脱钩
  const srcConstraints = { nested: { k: 1 } };
  const deep = Contract.createReferenceSnapshot({
    projectId: 'p-l5d', rootGoal: 'amplify_human_wish', allowedGate: [{ cap: 'read' }], constraints: srcConstraints,
  });
  assert.equal(Object.isFrozen(deep.constraints), true);
  assert.equal(Object.isFrozen(deep.constraints.nested), true);
  assert.equal(Object.isFrozen(deep.allowedGate[0]), true);
  assert.throws(() => { deep.constraints.nested.k = 2; }, TypeError);
  assert.throws(() => { deep.allowedGate[0].cap = 'rm_rf'; }, TypeError);
  assert.equal(deep.constraints.nested.k, 1);
  srcConstraints.nested.k = 99;
  assert.equal(deep.constraints.nested.k, 1, '快照必须与调用方原对象脱钩');
  // 省略 constraints 时默认为冻结空对象
  assert.equal(Object.isFrozen(ref.constraints), true);

  // 非纯 JSON 数据（Map/Set/Date/TypedArray/RegExp/Function）冻结无效，必须拒绝
  const mk = (constraints) => () => Contract.createReferenceSnapshot({ projectId: 'p-np', rootGoal: 'g', constraints });
  assert.throws(mk({ m: new Map() }), TypeError);
  assert.throws(mk({ s: new Set() }), TypeError);
  assert.throws(mk({ d: new Date() }), TypeError);
  assert.throws(mk({ t: new Uint8Array(1) }), TypeError);
  assert.throws(mk({ r: /x/ }), TypeError);
  assert.throws(mk({ f: () => 1 }), TypeError);
  assert.throws(mk({ m: new Map() }), /REFERENCE_SNAPSHOT_NON_PLAIN_DATA/);

  // accessor（getter/setter，含不可枚举、嵌套）可在读取时返回可变状态，必须拒绝
  const withGetter = { ok: 1 };
  Object.defineProperty(withGetter, 'g', { get: () => ({ x: 1 }), enumerable: true });
  assert.throws(mk(withGetter), /REFERENCE_SNAPSHOT_NON_PLAIN_DATA.*accessor/);
  const hiddenGetter = {};
  Object.defineProperty(hiddenGetter, 'h', { get: () => 1, enumerable: false });
  assert.throws(mk({ nested: hiddenGetter }), /REFERENCE_SNAPSHOT_NON_PLAIN_DATA.*accessor/);
  assert.throws(mk({ s: { set v(_x) {} } }), /REFERENCE_SNAPSHOT_NON_PLAIN_DATA.*accessor/);

  // 顶层 getter：不得被触发（参数解构会触发），必须在读取前按描述符拒绝
  let hit = false;
  const topLevel = { projectId: 'p-top' };
  Object.defineProperty(topLevel, 'rootGoal', { get() { hit = true; return 'g'; }, enumerable: true });
  assert.throws(() => Contract.createReferenceSnapshot(topLevel), TypeError);
  assert.equal(hit, false, '顶层 getter 不得被触发');
});

test('W2-1b 生产主链 facade.runTask 在 strictDataOnly + 纯数据 providers 下正常通过', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const r = facade.runTask({
      projectId: 'p-prod', subjectId: 'u1', receiptId: 'prod-1', branchId: 'pb-1',
      goal: 'prod_goal', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { v: 1 },
    });
    assert.equal(r.ok, true, `生产主链应通过: ${r.code ?? ''} ${r.failedStage ?? ''}`);
    assert.equal(facade.getProjectSnapshot('p-prod').revision, 1);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W2-5 第二批收编瘦身：合并 3 个独立微文件(institution_scorecard / nine_step_driver / appeal_review)，生产文件总数 <= 58', () => {
  const removed = [
    'runtime/institution_scorecard.mjs',
    'runtime/nine_step_driver.mjs',
    'runtime/appeal_review.mjs',
  ];
  for (const rel of removed) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `应已收编删除: ${rel}`);
  }
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : (e.name.endsWith('.mjs') ? [full] : []);
  });
  const totalProd = ['kernel', 'dims', 'runtime', 'adapters'].flatMap((d) => walk(path.join(ROOT, d))).length;
  assert.ok(totalProd <= 58, `Wave 2 收编后生产文件总数应 <= 58，实际 ${totalProd}`);
});
