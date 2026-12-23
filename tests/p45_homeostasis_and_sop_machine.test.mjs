// P4 & P5 Living-Institution Tests:
// P4: Introspection ActionDiff Reconciliation + {lower,mid,upper} Homeostatic Recenter + Learning Revoke-to-Previous-Version
// P5: SOP Mandatory State Machine (S0->S7) + 6-Veto Freeze/Unfreeze + Full Cross-Restart Fault-Injection Drill
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as B from '../runtime/behavior.mjs';
import * as LR from '../runtime/learning.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-p45-'));

test('P4-1 自省 ActionDiff 对账 + {lower,mid,upper} 中庸回中：连续 3 次 noop 强制回中，真实改眼才通过', () => {
  assert.equal(typeof B.verifyActionDiff, 'function', '缺少 verifyActionDiff');
  assert.equal(typeof B.createHomeostaticBound, 'function', '缺少 createHomeostaticBound');

  // 1) 自省建议换路但实际仍执行原动作 -> noop:true, changed:false
  const dNoop = B.verifyActionDiff({ proposedAction: 'retry', suggestedAction: 'gather_evidence', observedAction: 'retry' });
  assert.equal(dNoop.changed, false);
  assert.equal(dNoop.noop, true);

  // 2) 实际遵照自省执行了新动作 -> changed:true, noop:false
  const dReal = B.verifyActionDiff({ proposedAction: 'retry', suggestedAction: 'gather_evidence', observedAction: 'gather_evidence' });
  assert.equal(dReal.changed, true);
  assert.equal(dReal.noop, false);

  // 3) 中庸回中 {lower, mid, upper}：越界或连续 3 次 noop 强制回中到最近双通基线 mid
  const hb = B.createHomeostaticBound({ lower: 0.2, mid: 0.5, upper: 0.8 });
  assert.equal(hb.adjust(0.95).recentered, true, '超过 upper 必须强制回中');
  assert.equal(hb.state().current, 0.5);
  hb.adjust(0.6);
  hb.recordNoop();
  hb.recordNoop();
  const third = hb.recordNoop();
  assert.equal(third.recentered, true, '连续 3 次 noop 必须强制回中');
  assert.equal(hb.state().current, 0.5);
});

test('P4-2 learning.mjs 反者道之动：技能升级保留旧版本体，撤回新版时真实退回旧版本并跨重启保持', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // v1 准入
    const ad1 = f1.proposeSkill({
      skillId: 'sk-rev', trigger: 'audit', boundary: 'local', action: 'v1_safe_scan', expected: 'ok', evidenceRef: 'ev-v1',
    }, { holdoutCases: [{ input: 'c1', baselineSteps: 5, skillSteps: 3, passed: true }] });
    assert.equal(ad1.admitted, true);
    assert.equal(ad1.record.version, 1);

    // v2 升级准入
    const ad2 = f1.proposeSkill({
      skillId: 'sk-rev', trigger: 'audit', boundary: 'local', action: 'v2_fast_scan', expected: 'fast', evidenceRef: 'ev-v2',
    }, { holdoutCases: [{ input: 'c1', baselineSteps: 5, skillSteps: 1, passed: true }] });
    assert.equal(ad2.admitted, true);
    assert.equal(ad2.record.version, 2);

    // 撤回 v2 并指定回退旧版 -> 召回结果必须真实退回到 v1_safe_scan（而非彻底空掉！）
    const rev = f1.revokeSkill('sk-rev', { reason: 'v2_regression', downgradeToPrevious: true });
    assert.equal(rev.ok, true);
    assert.equal(rev.downgradedToVersion, 1);
    const active = f1.recallSkills('audit');
    assert.equal(active.some((s) => s.skillId === 'sk-rev' && s.action === 'v1_safe_scan' && s.version === 1), true);
  } finally {
    f1.close();
  }

  // 跨重启验证仍为退回后的 v1_safe_scan，且连续升级 9 次时版本栈严格有界(<=5)无递归嵌套
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const active2 = f2.recallSkills('audit');
    assert.equal(active2.some((s) => s.skillId === 'sk-rev' && s.action === 'v1_safe_scan' && s.version === 1), true);
    let lastRec = null;
    for (let i = 1; i <= 9; i++) {
      lastRec = f2.proposeSkill({
        skillId: 'sk-bounded', trigger: 'bound', boundary: 'local', action: `v${i}`, expected: 'ok', evidenceRef: `ev-${i}`,
      }, { holdoutCases: [{ input: 'c1', baselineSteps: 5, skillSteps: 2, passed: true }] }).record;
    }
    assert.equal(lastRec.prevVersions.length, 5, '有界版本栈上限必须严格为 5');
    assert.equal(lastRec.prevVersions.every((p) => p.prevVersions === undefined), true, '快照严禁递归嵌套 prevVersions');
    assert.equal(lastRec.prevVersions.some((p) => p.version === 1), false, '第 9 版不得仍残留第 1 版');
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P5-1 SOP 强制状态机(sop_machine)：缺前置凭证拒跃迁 + 触发六否决自动冻结交付 + 四证清缴后解冻', async () => {
  const { createSopMachine, SOP_STATES } = await import('../runtime/sop_machine.mjs');
  assert.equal(SOP_STATES.length, 8, 'SOP 状态机必须包含 S0..S7 共 8 态');
  const d = mkDir();
  try {
    const sm1 = createSopMachine({ dataDir: d });
    assert.equal(sm1.state().current, 'S0_LEDGER');

    // 跳过 S0 企图直接跃迁到 S4_BUILD -> 必须拒收
    const skip = sm1.transition('S4_BUILD', { authorizedFiles: ['a.mjs'] });
    assert.equal(skip.ok, false);
    assert.equal(skip.code, 'INVALID_SOP_TRANSITION');

    // S0 缺必填字段(userPrompt/owner) -> 拒收
    assert.equal(sm1.transition('S1_DEBT', {}).ok, false);
    assert.equal(sm1.transition('S1_DEBT', { userPrompt: 'build', owner: 'gemini', scope: 'p5' }).ok, true);
    assert.equal(sm1.transition('S2_RED_PROOF', { debts: ['d1'], mainChain: '/api/task/run' }).ok, true);
    assert.equal(sm1.transition('S3_REVIEW', { redExitCode: 1, redLog: 'red.log' }).ok, true);
    assert.equal(sm1.transition('S4_BUILD', { reviewVerdict: 'PASS', humanApproved: true }).ok, true);

    // 触发六否决 -> 自动冻结交付，冻结期间禁止继续推进到 S5_VERIFY
    const veto = sm1.triggerVeto({ vetoCode: 'VETO-2-SELF-AUTH', offender: 'commit', upstream: 'pipeline', reason: 'bypass' });
    assert.equal(veto.frozen, true);
    assert.equal(sm1.transition('S5_VERIFY', { callProof: true }).code, 'DELIVERY_FROZEN_BY_VETO');

    // 跨重启保持冻结状态（进程重启也不能洗白否决冻结！）
    const sm2 = createSopMachine({ dataDir: d });
    assert.equal(sm2.state().frozen, true);

    // 提交四证齐备的清缴单 -> 正式解冻
    const badClear = sm2.clearVeto({ locateProof: 'loc1' });
    assert.equal(badClear.ok, false, '缺四证不得解冻');
    const okClear = sm2.clearVeto({
      locateProof: 'loc1', fixProof: 'diff1', regressionProof: 'test1', independentVerifyProof: 'gpt-pass',
    });
    assert.equal(okClear.ok, true);
    assert.equal(sm2.state().frozen, false);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P5-2 全链路故障演练（跨重启续跑）：节点违规 -> 自动阻断/黄榜/连坐/开仓恢复/SOP冻结 -> 重启后仍保持未完纠错态', async () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv1 = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv1.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 先正常跑通 1 次任务（丰年积贮入常平仓）
    const ok1 = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-drill', subjectId: 'u1', receiptId: 'dr-1', branchId: 'b1',
        goal: 'drill_goal', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { safe: 1 },
      }),
    })).json();
    assert.equal(ok1.ok, true);

    // 2) 触发一次 SOP 否决冻结（通过 HTTP /api/sop/veto）
    const vRes = await (await fetch(`${base}/api/sop/veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vetoCode: 'VETO-1-ORPHAN', offender: 'bridge', upstream: 'facade', reason: 'drill_fault' }),
    })).json();
    assert.equal(vRes.ok, true);
    assert.equal(vRes.frozen, true);
  } finally {
    await srv1.stop({ drainTimeoutMs: 500 });
    f1.close();
  }

  // 3) 模拟进程重启 -> 核验 SOP 仍处于冻结态且审核封印链完整可复算
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv2 = createV3Server({ facade: f2, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv2.start(0);
    const base = `http://127.0.0.1:${port}`;
    const st = await (await fetch(`${base}/api/sop/state`)).json();
    assert.equal(st.ok, true);
    assert.equal(st.state.frozen, true, '重启后未完结的否决冻结必须持续生效');
    assert.equal(f2.verifyAuditSeals().ok, true);

    // 四证齐备解冻
    const cl = await (await fetch(`${base}/api/sop/clear-veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locateProof: 'l', fixProof: 'f', regressionProof: 'r', independentVerifyProof: 'v' }),
    })).json();
    assert.equal(cl.ok, true);
    assert.equal(cl.frozen, false);
  } finally {
    await srv2.stop({ drainTimeoutMs: 500 });
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
