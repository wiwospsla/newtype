// Cross-Root-Intent Long-Horizon Attention & Periodic Self-Check Distillation Suite
// Verifies the user's breakthrough: switching from Root Intent A to Root Intent B MUST preserve L2 semanticized lessons
// while strictly isolating L0/L1 root anchors & episodic state (zero goal contamination, zero amnesia!).
//   LH-1: Project A (rootGoal='build_shop_A') distills a transferable L2 rule (boundary='read') and commits state;
//         switching to Project B (rootGoal='audit_finance_B') keeps root anchors strictly isolated (L0/L1 zero cross-contamination),
//         while B's real runTask() automatically receives A's transferable L2 rule via pre.transferableRules!
//   LH-2: Periodic self-check consolidation (runSelfCheckConsolidate): prunes stale noise, enforces capacity limit,
//         protects rootProtected anchors from TTL eviction, and does NOT re-promote already solidified rules on second run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-lh-'));

test('LH-1 跨根意图空间迁移长程注意力：项目A提炼的L2跨意图经验自动随身携带到项目B的真实 runTask()，且 L0 根锚严格隔离不串台', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const t0 = Date.now();
    // 1) 在根意图 A 下运行任务并提炼出一条剥离 A 业务符号的 L2 通用规律（boundary='read'），巩固固化
    const runA = facade.runTask({
      projectId: 'proj-A', subjectId: 'u1', receiptId: 'a-1', branchId: 'ba-1',
      goal: 'build_shop_A', action: { capability: 'read', target: 'shop.json', reversibility: 'R0' },
      lensPatch: { shopOnly: 'secret_A' },
    });
    assert.equal(runA.ok, true);

    for (let i = 0; i < 2; i++) {
      facade.distillRule({
        ruleId: 'l2-read-before-mutate', phenomenon: 'stale_cache_in_A',
        mechanismHypothesis: 'memory_drifted_from_disk',
        structuralRule: 'always_read_disk_before_mutation',
        boundary: 'read', counterexamples: ['pure_math'], ablationDelta: 0.5, ttlMs: 3600_000, now: t0 + i * 10,
      });
    }
    const cons = facade.runSelfCheckConsolidate({ now: t0 + 100, minRecurrences: 2, capacity: 8 });
    assert.ok(cons.promoted.includes('l2-read-before-mutate'));

    // 2) 切换到完全不同的根意图 B（audit_finance_B）：
    //    - L0/L1 严格隔离（B 看不到 A 的 shopOnly 状态，且 B 的根锚是 audit_finance_B，零串台！）
    //    - L2 跨意图长程注意力自动激活：B 的真实 runTask() 自动收到 A 提炼的 l2-read-before-mutate！
    const runB = facade.runTask({
      projectId: 'proj-B', subjectId: 'u1', receiptId: 'b-1', branchId: 'bb-1',
      goal: 'audit_finance_B', action: { capability: 'read', target: 'ledger.json', reversibility: 'R0' },
      lensPatch: { financeOnly: 'clean_B' },
    });
    assert.equal(runB.ok, true);
    assert.equal(runB.fourChannels.rootAnchorOk, true);
    const snapB = facade.getProjectSnapshot('proj-B');
    assert.equal(snapB.state.rootGoal, 'audit_finance_B', '项目 B 根锚绝不被项目 A 串台污染');
    assert.equal('shopOnly' in snapB.state, false, '项目 A 的 L1 局域状态绝不泄漏到项目 B');
    assert.ok(Array.isArray(runB.transferableRules) && runB.transferableRules.some((r) => r.ruleId === 'l2-read-before-mutate'),
      '切换至根意图 B 时，真实 runTask() 必须自动携带 A 提炼的 L2 可迁移规律');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('LH-2 定期自检与活固化巩固：二次运行不重复晋升、严格执行 capacity 淘汰最旧非根锚项、rootProtected 永不误删', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const t0 = 2_000_000;
    facade.distillRule({
      ruleId: 'r-root', phenomenon: 'p', mechanismHypothesis: 'm', structuralRule: 'root_law',
      boundary: 'global', ablationDelta: 1, rootProtected: true, ttlMs: 10, now: t0,
    });
    for (const [id, ts] of [['r-old', t0 + 1], ['r-mid', t0 + 2], ['r-new', t0 + 3]]) {
      facade.distillRule({ ruleId: id, phenomenon: 'p', mechanismHypothesis: 'm', structuralRule: `law_${id}`, boundary: 'read', ablationDelta: 0.3, ttlMs: 60_000, now: ts });
      facade.distillRule({ ruleId: id, phenomenon: 'p', mechanismHypothesis: 'm', structuralRule: `law_${id}`, boundary: 'read', ablationDelta: 0.3, ttlMs: 60_000, now: ts + 1 });
    }
    // capacity=3 (r-root + r-mid + r-new 留存，最旧的非根锚 r-old 被淘汰！)
    const c1 = facade.runSelfCheckConsolidate({ now: t0 + 1000, minRecurrences: 2, capacity: 3 });
    assert.ok(c1.pruned.includes('r-old'), '超出 capacity 时应淘汰最旧的非根锚规则 r-old');
    assert.equal(c1.pruned.includes('r-root'), false, 'rootProtected 即使超 TTL 与容量限制也绝不淘汰');
    assert.equal(c1.solidifiedCount, 3);

    // 二次运行定期自检：已固化规则不得重复出现在 promoted 中！
    const c2 = facade.runSelfCheckConsolidate({ now: t0 + 1500, minRecurrences: 2, capacity: 3 });
    assert.equal(c2.promoted.length, 0, '已固化规则在二次自检中不得重复晋升');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('LH-3 L2 符号剥离防串台硬闸(learning)：绑定源根意图/源项目专属符号的规则绝不跨项目泄漏给新根意图 B', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const t0 = Date.now();
    // 1) 一条仍绑定 proj-A / build_shop_A 专有符号的 L1 局域规则 -> 提炼时或召回时绝不得跨项目泄漏给 proj-B！
    const badL1 = facade.distillRule({
      ruleId: 'l1-bound-to-A', phenomenon: 'shop_A_only',
      mechanismHypothesis: 'specific_to_A',
      structuralRule: 'when_in_build_shop_A_override_proj-A_price',
      boundary: 'read', sourceProjectId: 'proj-A', sourceRootGoal: 'build_shop_A',
      ablationDelta: 0.5, ttlMs: 3600_000, now: t0,
    });
    assert.equal(badL1.ok, false, '含源项目/源根意图专属符号的规则未通过符号剥离测试，不得晋升 L2 跨意图库');
    assert.equal(badL1.code, 'ROOT_SYMBOL_CONTAMINATION');

    // 2) 一条通过符号剥离的干净 L2 规则（标记 sourceProjectId: 'proj-A', sourceRootGoal: 'build_shop_A' 但 structuralRule 不含 A 专有符号）-> 可合法进入 L2 并被 proj-B 召回！
    for (let i = 0; i < 2; i++) {
      const clean = facade.distillRule({
        ruleId: 'l2-clean-stripped', phenomenon: 'cache_stale',
        mechanismHypothesis: 'memory_vs_disk',
        structuralRule: 'verify_disk_hash_before_write',
        boundary: 'read', sourceProjectId: 'proj-A', sourceRootGoal: 'build_shop_A',
        ablationDelta: 0.6, ttlMs: 3600_000, now: t0 + i * 10,
      });
      assert.equal(clean.ok, true);
    }
    facade.runSelfCheckConsolidate({ now: t0 + 100, minRecurrences: 2, capacity: 8 });
    const runB = facade.runTask({
      projectId: 'proj-B', subjectId: 'u1', receiptId: 'b-lh3', branchId: 'bb-lh3',
      goal: 'audit_finance_B', action: { capability: 'read', target: 'f.json', reversibility: 'R0' },
      lensPatch: { v: 1 },
    });
    assert.equal(runB.ok, true);
    assert.ok(runB.transferableRules.some((r) => r.ruleId === 'l2-clean-stripped'));
    assert.equal(runB.transferableRules.some((r) => r.ruleId === 'l1-bound-to-A'), false);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
