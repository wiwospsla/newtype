import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { optimizeAfterPenalty, verifyAndGraduate, modelRootDir } from '../src/post_penalty_optimizer.mjs';
import { loadPenaltyState, savePenaltyState } from '../src/penalty_breaker.mjs';
import { lookupBeforeAct } from '../src/experience_lookup.mjs';

test('惩罚之后的优化调整：快尺度止血路由 + 慢尺度经验沉淀 + 反刷分回升', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-penalty-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const expFile = path.join(tmpDir, 'exp.json');
  const evidenceFile = path.join(tmpDir, 'evidence.md');
  const evidenceQuote = '模型A在处理SQL拼接参数时直接把用户输入塞进字符串，没有做参数化';
  fs.writeFileSync(
    evidenceFile,
    `# 事故记录\n\n${evidenceQuote}，导致注入风险，已在代码评审中确认。\n`,
    'utf8'
  );

  // 预先让模型 B 保持满分健康，作为快尺度止血的止血目标
  // （不手写 penalty_state.json 结构，直接用 penalty_breaker 自己的存取函数，
  //  避免测试里重复发明/硬编码它的内部字段）
  const bRoot = modelRootDir(tmpDir, 'model-B');
  const bState = loadPenaltyState(bRoot);
  savePenaltyState(bRoot, bState); // 落盘一份默认满分状态，确保文件真实存在

  // 模型 C 先人为打到熔断，验证止血路由不会选中已熔断的模型
  const cRoot = modelRootDir(tmpDir, 'model-C');
  const cState = loadPenaltyState(cRoot);
  cState.trustScore = 10;
  cState.tripped = true;
  cState.ring = 'QUARANTINED';
  savePenaltyState(cRoot, cState);

  // === 1. 模型 A 犯错（SQL 注入风险类违规），触发惩罚 + 优化调整 ===
  const result = optimizeAfterPenalty({
    rootDir: tmpDir,
    modelId: 'model-A',
    violation: {
      violationClass: 'SQL_INJECTION_RISK',
      fingerprint: 'raw-string-concat',
      reason: '把用户输入直接拼进 SQL 字符串，没有参数化',
      sample: "query = 'SELECT * FROM users WHERE name=' + userInput",
    },
    fallbackModels: ['model-B', 'model-C'],
    expFile,
    evidenceFile,
    evidenceQuote,
  });

  // 快尺度：止血切到健康的 model-B，而不是已熔断的 model-C
  assert.equal(result.switchedTo, 'model-B');
  assert.equal(result.bannedFingerprint, false); // 第一次犯错，还没到第3次封禁线
  assert.equal(result.fpCount, 1);
  assert.match(result.fingerprintKey, /^SQL_INJECTION_RISK:raw-string-concat$/);
  assert.ok(result.learnedExperienceId);
  assert.ok(Array.isArray(result.actionPlan) && result.actionPlan.length >= 3);
  assert.match(result.actionPlan.join('\n'), /model-B/);

  // 模型 A 自己的信誉分确实被扣了（默认 cost=25，100 -> 75，刚好进入 PROBATION 边界内的 NORMAL/PROBATION 取决于 computeRing(<75 才 PROBATION)）
  const aStateAfter = loadPenaltyState(modelRootDir(tmpDir, 'model-A'));
  assert.equal(aStateAfter.trustScore, 75);

  // === 2. 慢尺度经验沉淀：后续用 lookupBeforeAct 能直接查到这条新经验 ===
  const hit = lookupBeforeAct(expFile, '我要调用模型处理 SQL 拼接用户输入的任务');
  assert.equal(hit.found, true);
  assert.equal(hit.needWebSearch, false);
  const matchedTexts = hit.matched.map((m) => `${m.scene} ${m.trap} ${m.howToSucceed}`).join('\n');
  assert.match(matchedTexts, /model-A/);
  assert.match(matchedTexts, /model-B/);
  assert.match(matchedTexts, /SQL_INJECTION_RISK/);

  // === 3. 让模型 A 进一步跌到 PROBATION，然后测试 verifyAndGraduate ===
  // 再次违规，累计扣分，确保处于 PROBATION（25 <= score < 75）区间
  optimizeAfterPenalty({
    rootDir: tmpDir,
    modelId: 'model-A',
    violation: {
      violationClass: 'SQL_INJECTION_RISK',
      fingerprint: 'raw-string-concat',
      reason: '同类错误再犯一次',
      sample: 'again',
    },
    fallbackModels: ['model-B'],
    expFile,
  });
  const aStateProbation = loadPenaltyState(modelRootDir(tmpDir, 'model-A'));
  assert.equal(aStateProbation.ring, 'PROBATION');
  assert.equal(aStateProbation.trustScore, 50);

  // 3a. testsPassed=false 必须拒绝回升，不准靠刷小任务洗白
  const rejected = verifyAndGraduate({
    rootDir: tmpDir,
    modelId: 'model-A',
    rewardKey: 'patch-fix-sql-injection',
    claim: '已修复 SQL 注入问题，改成参数化查询',
    evidenceFile,
    evidenceQuote,
    testsPassed: false,
  });
  assert.equal(rejected.granted, false);
  assert.match(rejected.reason, /testsPassed/);
  const aStateStillProbation = loadPenaltyState(modelRootDir(tmpDir, 'model-A'));
  assert.equal(aStateStillProbation.trustScore, 50); // 分数没变

  // 3b. testsPassed=true + 泡桥 GREEN（真实证据文件 + 原文命中）才允许缓慢回升
  const granted = verifyAndGraduate({
    rootDir: tmpDir,
    modelId: 'model-A',
    rewardKey: 'patch-fix-sql-injection',
    claim: '已修复 SQL 注入问题，改成参数化查询',
    evidenceFile,
    evidenceQuote,
    testsPassed: true,
  });
  assert.equal(granted.granted, true);
  assert.ok(granted.gain > 0 && granted.gain <= 10);
  const aStateAfterGrad = loadPenaltyState(modelRootDir(tmpDir, 'model-A'));
  assert.equal(aStateAfterGrad.trustScore, 50 + granted.gain);

  // === 4. 处于 QUARANTINED 的模型 C：绝对拒绝通过刷小任务恢复 ===
  const cRejected = verifyAndGraduate({
    rootDir: tmpDir,
    modelId: 'model-C',
    rewardKey: 'any-patch',
    claim: '随便声称修好了',
    evidenceFile,
    evidenceQuote,
    testsPassed: true,
  });
  assert.equal(cRejected.granted, false);
  assert.match(cRejected.reason, /QUARANTINED|熔断/);
  const cStateAfter = loadPenaltyState(modelRootDir(tmpDir, 'model-C'));
  assert.equal(cStateAfter.trustScore, 10); // 分数纹丝不动
});
