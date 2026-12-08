import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateDifyDsl, exportAgentSpec } from '../src/dify_migrate.mjs';

test('Dify 携号转网：完整解析真实 DSL，并精准抓出 GitHub 实测跨区坑 (upload_file_id / dataset_ids)', () => {
  const sampleDsl = `
version: "0.1.5"
kind: app
app:
  name: 客服退款助手
  mode: agent-chat
  description: 处理淘宝退换货的客服
dependencies:
  - type: marketplace
    value:
      marketplace_plugin_unique_identifier: langgenius/openai:0.0.1
model_config:
  pre_prompt: |
    你是退换货客服，先核对订单号再回复。
    绝对不许直接承诺全额退款。
  model:
    provider: deepseek
    name: deepseek-chat
  dataset_configs:
    datasets:
      dataset_ids:
        - ds-123456
  agent_mode:
    tools:
      - upload_file_id: "file-uuid-999"
`;

  const { agentSpec, report } = migrateDifyDsl(sampleDsl);

  // 1. 核心人格与提示词完整搬出
  assert.equal(agentSpec.name, '客服退款助手');
  assert.equal(agentSpec.mode, 'agent-chat');
  assert.match(agentSpec.systemPrompt, /绝对不许直接承诺全额退款/);
  assert.equal(agentSpec.model.name, 'deepseek-chat');
  assert.equal(agentSpec.dependencies.length, 1);

  // 2. 诚实报出搬家损耗，不虚报 100%
  assert.equal(report.verdict, 'PARTIAL_WITH_KNOWN_LOSSES');
  assert.ok(report.lossRate > 0);
  const lossFields = report.losses.map((l) => l.field);
  assert.ok(lossFields.includes('upload_file_id'), '必须抓出跨区卡死坑 upload_file_id');
  assert.ok(lossFields.includes('dataset_ids'), '必须抓出知识库不随 DSL 搬走的损耗');
});

test('Dify 携号转网：干净的纯提示词 Agent 搬家损耗为 0%', () => {
  const cleanDsl = `
version: "0.1.5"
kind: app
app:
  name: 翻译官
  mode: completion
  description: 中英互译
model_config:
  pre_prompt: 把输入翻译成地道中文
  model:
    provider: openai
    name: gpt-4o
`;

  const { agentSpec, report } = migrateDifyDsl(cleanDsl);
  assert.equal(agentSpec.name, '翻译官');
  assert.equal(report.verdict, 'CLEAN_MIGRATION');
  assert.equal(report.lossRate, 0);
  assert.equal(report.retentionRate, 100);
});

test('Dify 携号转网：完整闭环导出成 GPTs / Coze / 清洗后安全 Dify DSL', () => {
  const dirtyDsl = `
version: "0.1.5"
kind: app
app:
  name: 售后参谋
  mode: agent-chat
  description: 售后处理
model_config:
  pre_prompt: |
    第一行规矩
    第二行规矩
  model:
    provider: deepseek
    name: deepseek-chat
  dataset_configs:
    datasets:
      dataset_ids:
        - ds-1
  agent_mode:
    tools:
      - upload_file_id: "bad-old-id"
`;

  const { agentSpec } = migrateDifyDsl(dirtyDsl);

  const gpts = exportAgentSpec(agentSpec, 'gpts');
  assert.equal(gpts.platform, 'gpts');
  assert.equal(gpts.payload.name, '售后参谋');
  assert.match(gpts.payload.instructions, /第一行规矩/);
  assert.match(gpts.payload.migration_notes, /重新上传/);

  const coze = exportAgentSpec(agentSpec, 'coze');
  assert.equal(coze.platform, 'coze');
  assert.equal(coze.payload.bot_info.name, '售后参谋');
  assert.equal(coze.payload.model_info.model_name, 'deepseek-chat');

  const safeDify = exportAgentSpec(agentSpec, 'dify');
  assert.equal(safeDify.platform, 'dify');
  assert.equal(safeDify.payload.includes('upload_file_id'), false, '安全 Dify 导出必须已剥离 upload_file_id');
  const reimported = migrateDifyDsl(safeDify.payload);
  assert.equal(reimported.agentSpec.name, '售后参谋');
  assert.equal(reimported.report.lossRate, 0);
});
