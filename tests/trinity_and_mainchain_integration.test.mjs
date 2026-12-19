// Trinity (Understand + Abductive Distill 见微知著 + Living Solidify) & Real runTask Main-Chain Integration Suite
// Breaks the 0/12 runTask disconnect AND implements:
//   TM-1: First-person SelfState + Orthogonal 4-Channel Mirror (Root Anchor / Good / Bad / Freedom) in runtime/behavior.mjs:
//         rejects passive third-person blame-shifting without naming own choice; never nets Good-Bad or infers Freedom from no-Bad!
//   TM-2: Flexible Trinity (Understand -> Abductive Distill 见微知著 -> Living Solidify & Prune) in runtime/learning.mjs:
//         rejects surface-only patches (SURFACE_PATCH_REJECTED); promotes recurring CEGAR-bounded rules; protects rootProtected anchors
//         from TTL pruning; prunes stale low-utility items; preserves contradictions in conflictPool instead of dropping them.
//   TM-3: REAL runTask() Main-Chain Execution (ending 0/12 Method-Bag disconnect!):
//         runTask() itself evaluates 4-channel mirror, updates cross-step SelfState, enforces commitmentSlip + RED couplingGate
//         (routing to CALIBRATION_ZONE), and records dualEntry inside the real runTask() execution flow!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSelfState, recordFirstPersonStep, evaluateFourChannels, createCommitmentSlip } from '../runtime/behavior.mjs';
import { createLearningSpace, distillCandidateRule, consolidateAndPrune } from '../runtime/learning.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-tm-'));

test('TM-1 第一人称主语 SelfState(禁甩锅) + 四口正交并照(根锚/好/坏/自由互不换算)', () => {
  const ss = createSelfState('agent-I');
  // 1) 失败时用第三人称甩锅（如“系统出现了偏差”）且未写出我本可做的选择 -> 硬拒 PASSIVE_BLAME_SHIFT_FORBIDDEN
  const blame = recordFirstPersonStep(ss, {
    stepName: '我认砸', action: 'edit_file', ok: false, statement: '系统出现了偏差导致失败', myChoice: '',
  });
  assert.equal(blame.ok, false);
  assert.equal(blame.code, 'PASSIVE_BLAME_SHIFT_FORBIDDEN');

  // 2) 第一人称担责 -> 写入跨步 SelfState
  const owned = recordFirstPersonStep(ss, {
    stepName: '我认砸', action: 'edit_file', ok: false, statement: '我未先读磁盘就凭记忆写了字段名',
    myChoice: '我应先执行 read 核验真实行号', lesson: '动令前必读真实磁盘',
  });
  assert.equal(owned.ok, true);
  assert.equal(ss.lessons.length, 1);

  // 3) 四口正交并照：即使好口=3、坏口=0，只要自由口未独立实证(availableOptions=0 / canRefuse=false)，自由口仍必须判 false！
  const mirror = evaluateFourChannels({
    rootGoal: 'build_v3', currentGoal: 'build_v3',
    goodFacts: ['g1', 'g2', 'g3'], badFacts: [],
    freedomProof: { selfHolding: true, availableOptions: 0, canRefuse: false },
  });
  assert.equal(mirror.rootAnchorOk, true);
  assert.equal(mirror.good.count, 3);
  assert.equal(mirror.bad.count, 0);
  assert.equal(mirror.freedom.ok, false, '绝不允许用无坏(bad=0)或高好(good=3)推出自由');
  assert.equal('netScore' in mirror, false, '严禁把好口与坏口相减成 netScore');
});

test('TM-2 理解+见微知著提炼+活固化三位一体(learning)：拒表面补丁、跨情境晋升、保根锚、修剪过期、保留冲突池', () => {
  const space = createLearningSpace({ keyConfig: KEY_CFG });

  // 1) 表面实例补丁（无机制假设或无结构规律）-> 硬拒 SURFACE_PATCH_REJECTED
  const surface = distillCandidateRule(space, {
    ruleId: 'r-surface', phenomenon: 'wrote .allowed', mechanismHypothesis: '', structuralRule: 'fix typo',
    boundary: 'code_edit', counterexamples: [],
  });
  assert.equal(surface.ok, false);
  assert.equal(surface.code, 'SURFACE_PATCH_REJECTED');

  // 2) 合法见微知著提炼（溯因假设 + EBL结构规律 + CEGAR边界与反例）重复 2 次 -> 睡眠巩固时晋升为活固化项
  const t0 = 1_000_000;
  for (let i = 0; i < 2; i++) {
    const r = distillCandidateRule(space, {
      ruleId: 'r-read-first', phenomenon: 'wrote .allowed instead of .allow',
      mechanismHypothesis: 'memory_substituted_for_disk_truth',
      structuralRule: 'read_target_file_before_issuing_edit_command',
      boundary: 'file_mutation', counterexamples: ['pure_in_memory_math'],
      ablationDelta: 0.4, ttlMs: 10_000, now: t0 + i * 10,
    });
    assert.equal(r.ok, true);
  }
  // 写入一条带 rootProtected:true 的根锚规则（即使超 TTL 也绝不修剪！）与一条低效用过期项
  distillCandidateRule(space, {
    ruleId: 'r-root-anchor', phenomenon: 'root_rule', mechanismHypothesis: 'constitutional_anchor',
    structuralRule: 'never_bypass_real_main_chain', boundary: 'global', counterexamples: ['none'],
    ablationDelta: 0.9, rootProtected: true, ttlMs: 100, now: t0,
  });
  distillCandidateRule(space, {
    ruleId: 'r-stale-noise', phenomenon: 'one_off', mechanismHypothesis: 'transient_glitch',
    structuralRule: 'wait_once', boundary: 'temp', counterexamples: ['normal'],
    ablationDelta: 0, ttlMs: 100, now: t0,
  });

  // 3) 写入一条与 r-read-first 矛盾的冲突候选 -> 必须保留在 conflictPool 而非静默丢弃
  const conf = distillCandidateRule(space, {
    ruleId: 'r-read-first', phenomenon: 'read_slow_on_huge_binary',
    mechanismHypothesis: 'binary_head_only', structuralRule: 'skip_full_read_for_binary',
    boundary: 'file_mutation', counterexamples: ['text_source'], ablationDelta: 0.2, now: t0 + 50,
  });
  assert.equal(conf.ok, true);
  assert.equal(conf.conflictRecorded, true);

  // 4) 跑周期性睡眠巩固与修剪（t0 + 5000：r-read-first 在 TTL 内晋升，r-root-anchor 受保护留存，r-stale-noise 被修剪）
  const report = consolidateAndPrune(space, { now: t0 + 5000, minRecurrences: 2, capacity: 16 });
  assert.ok(report.promoted.includes('r-read-first'), '跨情境复现且有消融增益的规律必须晋升固化');
  assert.ok(report.pruned.includes('r-stale-noise'), '过期低效用一次性噪声必须被自动修剪');
  assert.equal(report.pruned.includes('r-root-anchor'), false, 'rootProtected 根锚绝不得被 TTL 修剪');
  assert.ok(report.conflictCount >= 1, '矛盾经验必须保留在冲突池供仲裁');
});

test('TM-3 真实 runTask() 主链贯通（彻底终结 0/12 断链）：主链自动跑四口并照 + SelfState + 承诺单红灯转校准 + 双分录入账', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const slip = createCommitmentSlip({
      bet: 'deliver_v3', basisX: 'read:facade.mjs', excludedY: 'no_orphan', falsifierZ: 'loss>1', maxLoss: 1,
    }).slip;

    // 1) 真实 runTask 携带承诺单但 loss=2 > maxLoss=1 -> 主链自动触发红灯闸门转 CALIBRATION_ZONE（零提交！）
    const redRun = facade.runTask({
      projectId: 'p-tm3', subjectId: 'u1', receiptId: 'tm3-red', branchId: 'b-red',
      goal: 'deliver_v3', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 1 },
      commitmentSlip: slip, observedLoss: 2,
    });
    assert.equal(redRun.ok, false, 'runTask 主链内红灯超损必须阻断提交并转校准区');
    assert.equal(redRun.failedStage, 'coupling_gate');
    assert.equal(redRun.gateSignal.color, 'RED');
    assert.equal(facade.getProjectSnapshot('p-tm3').revision, 0);

    // 2) 真实 runTask 正常执行并附带 dualEntry -> 主链自动产出 fourChannels、更新 SelfState、并原子写入双分录！
    const okRun = facade.runTask({
      projectId: 'p-tm3', subjectId: 'u1', receiptId: 'tm3-ok', branchId: 'b-ok',
      goal: 'deliver_v3', action: { capability: 'read', target: 'a', reversibility: 'R0' },
      lensPatch: { v: 2 },
      commitmentSlip: slip, observedLoss: 0,
      dualEntry: { residualUnits: 10, worldUnits: 4, selfUnits: 2, suspenseUnits: 4, evidenceRef: 'probe:real_io' },
    });
    assert.equal(okRun.ok, true, `正常主链执行应成功: ${JSON.stringify(okRun)}`);
    assert.ok(okRun.fourChannels && okRun.fourChannels.rootAnchorOk === true, 'runTask 必须自动输出四口并照');
    assert.ok(okRun.selfState && okRun.selfState.steps >= 1, 'runTask 必须自动更新第一人称 SelfState');
    const sum = facade.getDualEntrySummary('p-tm3');
    assert.equal(sum.worldTotal, 4);
    assert.equal(sum.openSuspense, 4);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
