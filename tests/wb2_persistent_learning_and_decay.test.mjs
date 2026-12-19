// W-B2 Blue-Team Falsification Suite: Persistent Decaying Route Feedback & Boundary-Aware Skill/Counterexample Recall
//   WB2-1: Cross-restart SQLite route_outcomes persistence + read-time exponential decay (prevents permanent route starvation!).
//   WB2-2: Boundary-aware skill recall (boundary-scoped skills do not leak across capabilities; legacy unbounded skills remain compatible)
//          + decoupled counterexample recall (revoked skills still surface advisory counterexamples without hard-blacklisting explore!).
//   WB2-3: Live facade explore integration: mode:'explore' surfaces boundary-matched recalledSkills AND counterexamples while staying zero-side-effect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateRoute, createRouteFeedback } from '../runtime/facade_helpers.mjs';
import { createLearningSpace, proposeSkillChunk, revokeLearnedSkill, recallApplicableSkills, recallCounterexamples } from '../runtime/learning.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-wb2-'));

test('WB2-1 路由历史跨重启持久化 + 读时时间衰减防饿死：早期连败被压低、重启后仍记住、过衰减窗口后路线可自然翻身', () => {
  const d = mkDir();
  const t0 = 1_000_000;
  // 第 1 次启动：记录 A1_FRAME 连败 3 次 -> 当前应切到 A2_COMPILE
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    f1.recordRouteOutcome({ routeId: 'A1_FRAME', ok: false, at: t0 });
    f1.recordRouteOutcome({ routeId: 'A1_FRAME', ok: false, at: t0 + 10 });
    f1.recordRouteOutcome({ routeId: 'A1_FRAME', ok: false, at: t0 + 20 });
    assert.equal(f1.evaluateRoute({ viewpoint: 'understand', now: t0 + 100 }).chosen, 'A2_COMPILE');
  } finally {
    f1.close();
  }

  // 第 2 次重启：必须从 SQLite 恢复路由历史，不失忆！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    assert.equal(f2.evaluateRoute({ viewpoint: 'understand', now: t0 + 500 }).chosen, 'A2_COMPILE',
      '重启后必须从 SQLite 恢复路由历史，绝不失忆');

    // 读时衰减（半衰期外，如 10 天后）：早期失败权重衰减归近零，A1_FRAME 可自然翻身，绝不永久饿死！
    const tenDaysLater = t0 + 10 * 24 * 3600 * 1000;
    assert.equal(f2.evaluateRoute({ viewpoint: 'understand', now: tenDaysLater }).chosen, 'A1_FRAME',
      '超过衰减窗口后早期失败不得永久饿死原路线');
  } finally {
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('WB2-2 边界匹配技能召回 + 撤销技能反例示警(不封墙)：按 boundary 隔离召回，已撤销技能的反例仍可供探索态避坑参考', () => {
  const space = createLearningSpace({ keyConfig: KEY_CFG });
  // 1) 写入 read 边界技能与 local_write 边界技能
  assert.equal(proposeSkillChunk(space, {
    skillId: 'sk-read', trigger: 't1', boundary: 'read', action: 'a1', expected: 'e1', evidenceRef: 'ev1',
  }, { holdoutCases: [{ passed: true, baselineSteps: 4, skillSteps: 2 }] }).admitted, true);

  assert.equal(proposeSkillChunk(space, {
    skillId: 'sk-write', trigger: 't1', boundary: 'local_write', action: 'a2', expected: 'e2', evidenceRef: 'ev2',
  }, { holdoutCases: [{ passed: true, baselineSteps: 4, skillSteps: 2 }] }).admitted, true);

  // 按 boundary='read' 召回 -> 只能命中 sk-read，绝不越界召回 sk-write
  const readHits = recallApplicableSkills(space, 't1', { boundary: 'read' });
  assert.deepEqual(readHits.map((s) => s.skillId), ['sk-read']);

  // 撤销 sk-read 并附反例理由 -> 技能不再被当作可执行技能召回，但反例仍可经 recallCounterexamples 示警给探索态！
  assert.equal(revokeLearnedSkill(space, 'sk-read', { reason: 'timeout_on_large_dir' }).ok, true);
  assert.equal(recallApplicableSkills(space, 't1', { boundary: 'read' }).length, 0);

  assert.equal(typeof recallCounterexamples, 'function', 'learning.mjs 缺少 recallCounterexamples');
  const cex = recallCounterexamples(space, 't1', { boundary: 'read' });
  assert.equal(cex.length, 1);
  assert.equal(cex[0].skillId, 'sk-read');
  assert.ok(cex[0].counterexamples.includes('timeout_on_large_dir'));
  assert.equal(cex[0].advisoryOnly, true, '反例必须显式标为示警(advisoryOnly:true)而非硬黑名单');
});

test('WB2-3 生产 explore 主链融合：探索态按 action.capability 边界精准召回技能并附带避坑反例，同时保持零副作用', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    facade.proposeSkill(
      { skillId: 'sk-bad', trigger: 'g_exp', boundary: 'read', action: 'old_way', expected: 'fast', evidenceRef: 'ev-b' },
      { holdoutCases: [{ passed: true, baselineSteps: 5, skillSteps: 2 }] },
    );
    facade.revokeSkill('sk-bad', { reason: 'failed_on_symlink' });

    const exp = facade.runTask({
      projectId: 'p-wb2', subjectId: 'u1', receiptId: 'wb2-1', branchId: 'b1',
      goal: 'g_exp', mode: 'explore',
      action: { capability: 'read', target: 'dir', reversibility: 'R0' },
      lensPatch: { v: 1 },
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.exploreProof.provedZeroSideEffects, true);
    assert.equal(exp.recalledSkills.length, 0, '已撤销技能不得作为可执行技能召回');
    assert.ok(Array.isArray(exp.counterexamples) && exp.counterexamples.length === 1, '探索态必须看到该边界下的历史避坑反例');
    assert.ok(exp.counterexamples[0].counterexamples.includes('failed_on_symlink'));
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
