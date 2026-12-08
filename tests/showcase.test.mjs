// tests/showcase.test.mjs —— 验证 showcase.mjs 三幕真实执行结果，零外部依赖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runShowcase } from '../showcase.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const showcasePath = path.join(__dirname, '..', 'showcase.mjs');

test('runShowcase(): 三幕全部真实执行成功', async () => {
  const result = await runShowcase({ quiet: true });

  assert.equal(result.ok, true);
  assert.equal(typeof result.totalMs, 'number');
  assert.ok(result.totalMs >= 0);

  // ---- 第一幕：真实抓出 upload_file_id，安全重导出损耗为 0% ----
  const { act1 } = result;
  assert.ok(
    act1.detectedHighRiskFields.includes('upload_file_id'),
    'act1 必须从样例 Dify DSL 中真实抓出 upload_file_id 高危字段'
  );
  assert.ok(
    act1.detectedHighRiskFields.includes('dataset_ids'),
    'act1 必须真实抓出 dataset_ids 高危字段'
  );
  assert.equal(
    act1.cleanedUploadFileIdLossCount,
    0,
    '清洗后重新导出的安全 Dify DSL 二次体检必须 upload_file_id 残留为 0'
  );
  assert.ok(act1.exports.gpts && act1.exports.gpts.platform === 'gpts');
  assert.ok(act1.exports.coze && act1.exports.coze.platform === 'coze');
  assert.ok(act1.exports.cleanDify && act1.exports.cleanDify.platform === 'dify');
  assert.ok(
    act1.originalReport.retentionRate < 100,
    '原始搬家诚实保留率必须诚实低于 100%（真实存在损耗）'
  );

  // ---- 第二幕：model-liar 真实进入 QUARANTINED，辩论 2 轮 APPROVE，诚实模型 GREEN 通过 ----
  const { act2 } = result;
  assert.equal(act2.liar.modelId, 'model-liar');
  assert.equal(act2.liar.finalTrustScore, 0, 'model-liar 的 trustScore 必须真实跌到 0');
  assert.equal(act2.liar.finalRing, 'QUARANTINED');
  assert.equal(act2.liar.quarantined, true);
  assert.equal(act2.liar.entryAllowed, false, 'QUARANTINED 后入口门禁必须拒绝该模型继续执行');
  assert.ok(act2.liar.strikes.length === 4, '应记录 4 次真实处罚（屁话/谎言/剥权/谎言）');

  assert.equal(act2.debate.roundsUsed, 2, '辩论应在第 2 轮真实达成 APPROVE');
  assert.equal(act2.debate.agreed, true);
  assert.equal(act2.debate.rejectedAttempts.length, 1, '第 1 轮应被真实打回 1 次');

  assert.equal(act2.honest.modelId, 'model-honest');
  assert.equal(act2.honest.ok, true, '诚实模型最终方案必须真实通过 guardOutput 核验');
  assert.equal(act2.honest.evidenceStatus, 'GREEN', '诚实模型的原文证据核验必须是 GREEN');

  // ---- 第三幕：新 Agent 交接包包含用户禁忌与刚沉淀的避雷经验 ----
  const { act3 } = result;
  assert.ok(act3.handoffStats.taboosCount >= 2, '交接包必须包含写入的用户禁忌');
  assert.ok(act3.handoffStats.enabledRulesCount >= 2, '交接包必须包含写入的定制规则');
  assert.ok(act3.handoffStats.experiencesCount >= 1, '交接包必须包含沉淀的避雷经验');
  assert.equal(act3.newAgentSeesTaboos, true);
  assert.equal(
    act3.newAgentSeesTrapExperience,
    true,
    '新 Agent 的交接包文本必须包含第二幕说谎模型 model-liar 的雷区记录'
  );
  assert.ok(
    act3.handoffText.includes('model-liar'),
    '交接包原文必须真实出现 model-liar 这个说谎模型 ID'
  );
  assert.ok(act3.handoffMs >= 0);
});

test('node showcase.mjs --json: 返回合法 JSON 且退出码为 0', () => {
  const stdout = execFileSync('node', [showcasePath, '--json'], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
  });

  let parsed;
  assert.doesNotThrow(() => {
    parsed = JSON.parse(stdout);
  }, 'showcase.mjs --json 的标准输出必须是合法 JSON');

  assert.equal(parsed.ok, true);
  assert.equal(parsed.act1.cleanedUploadFileIdLossCount, 0);
  assert.ok(parsed.act1.detectedHighRiskFields.includes('upload_file_id'));
  assert.equal(parsed.act2.liarFinalRing, 'QUARANTINED');
  assert.equal(parsed.act2.liarFinalTrustScore, 0);
  assert.equal(parsed.act2.debateAgreed, true);
  assert.equal(parsed.act2.honestEvidenceStatus, 'GREEN');
  assert.ok(parsed.act3.handoffStats.taboosCount >= 2);
  // execFileSync 在非 0 退出码时会直接抛异常，走到这里说明退出码必为 0。
});
