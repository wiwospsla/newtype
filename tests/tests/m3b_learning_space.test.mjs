import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as I from '../dims/I.mjs';

const KEY_PATH = path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key');

test('M3B-1 HMAC 奖励签发与验签：防客户端伪造奖励 + 泄露密钥撤销冻结', async () => {
  const LR = await import('../runtime/learning.mjs');
  const keyCfg = JSON.parse(fs.readFileSync(KEY_PATH, 'utf8'));
  const space = LR.createLearningSpace({ keyConfig: keyCfg });

  const pick = I.chooseAction(space.ucb, { contextBucket: 'repo_scan', actions: ['fast_scan', 'deep_scan'] });
  const env = LR.signJournalReward(keyCfg, { eventId: 'ev-1', decisionId: pick.decisionId, receiptId: 'rcpt-lr-1', reward: 1 });
  assert.equal(LR.verifyJournalReward(keyCfg, env).ok, true);

  // 篡改奖励值 -> 签名验伪拒收
  const tampered = { ...env, reward: 999 };
  assert.equal(LR.settleVerifiedReward(space, tampered).code, 'INVALID_REWARD_SIGNATURE');

  // 合法签名 -> 成功结算一次；重复提交同 receiptId 拒收
  const okSettle = LR.settleVerifiedReward(space, env);
  assert.equal(okSettle.ok, true);
  assert.equal(LR.settleVerifiedReward(space, env).code, 'REPLAYED_REWARD_RECEIPT');

  // 密钥泄露撤销后，该 keyId 签发的未结算奖励必须被冻结拒收
  const revokedCfg = { ...keyCfg, revokedKeyIds: [keyCfg.activeKeyId] };
  const space2 = LR.createLearningSpace({ keyConfig: revokedCfg });
  const pick2 = I.chooseAction(space2.ucb, { contextBucket: 'repo_scan', actions: ['fast_scan'] });
  const env2 = LR.signJournalReward(keyCfg, { eventId: 'ev-2', decisionId: pick2.decisionId, receiptId: 'rcpt-lr-2', reward: 1 });
  assert.equal(LR.settleVerifiedReward(space2, env2).code, 'KEY_REVOKED');
});

test('M3B-2 SOAR Chunking 独立留出集准入门控 + 真实提速复用 + 错误技能精准撤回', async () => {
  const LR = await import('../runtime/learning.mjs');
  const keyCfg = JSON.parse(fs.readFileSync(KEY_PATH, 'utf8'));
  const space = LR.createLearningSpace({ keyConfig: keyCfg });

  const holdout = [
    { input: 'missing_html', baselineSteps: 5, skillSteps: 2, passed: true },
    { input: 'symlink_loop', baselineSteps: 6, skillSteps: 2, passed: true },
  ];
  // 1) 导致旧能力回归的坏技能 -> 留出集门控拒绝准入
  const badSkill = LR.proposeSkillChunk(space, {
    skillId: 'sk-bad', trigger: 'repo_scan', boundary: 'local', action: 'skip_html',
    expected: 'fast', evidenceRef: 'ev-bad',
  }, { holdoutCases: [{ input: 'missing_html', baselineSteps: 5, skillSteps: 1, passed: false }] });
  assert.equal(badSkill.admitted, false);
  assert.equal(badSkill.code, 'HOLDOUT_GATE_REJECTED');

  // 2) 留出集全过且步数净降 -> 正式准入并可召回复用
  const goodSkill = LR.proposeSkillChunk(space, {
    skillId: 'sk-good', trigger: 'repo_scan', boundary: 'local', action: 'realpath_walk_all',
    expected: 'zero_miss', evidenceRef: 'ev-good',
  }, { holdoutCases: holdout });
  assert.equal(goodSkill.admitted, true);
  assert.ok(goodSkill.stepReduction > 0, '留出集必须证实步数净下降');
  assert.equal(LR.recallApplicableSkills(space, 'repo_scan').some((s) => s.skillId === 'sk-good'), true);

  // 3) 发现学偏后精准撤回 -> 召回立刻排除
  const rev = LR.revokeLearnedSkill(space, 'sk-good', { reason: 'edge_case_counterexample' });
  assert.equal(rev.ok, true);
  assert.equal(LR.recallApplicableSkills(space, 'repo_scan').some((s) => s.skillId === 'sk-good'), false);
});

test('M3B-R4 re-admitting a skillId under a new trigger drops the old trigger index', async () => {
  const LR = await import('../runtime/learning.mjs');
  const space = LR.createLearningSpace({ keyConfig: {} });
  const holdout = [{ passed: true, baselineSteps: 5, skillSteps: 2 }];
  const cand = { skillId: 'sk-r4', trigger: 'old_trigger', action: 'a', expected: 'e', evidenceRef: 'ev' };
  assert.equal(LR.proposeSkillChunk(space, cand, { holdoutCases: holdout }).admitted, true);
  assert.equal(LR.recallApplicableSkills(space, 'old_trigger').length, 1);
  assert.equal(LR.proposeSkillChunk(space, { ...cand, trigger: 'new_trigger' }, { holdoutCases: holdout }).version, 2);
  assert.equal(LR.recallApplicableSkills(space, 'old_trigger').length, 0);
  assert.equal(LR.recallApplicableSkills(space, 'new_trigger').length, 1);
});
