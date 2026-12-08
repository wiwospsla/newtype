import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '..', 'migrate_cli.mjs');

const SAMPLE_DIFY_YML = `
version: "0.1.5"
kind: app
app:
  name: "客服助手"
  mode: agent-chat
  description: "处理客户咨询的 Agent"
model_config:
  pre_prompt: |
    你是一个专业的客服助手，请礼貌回答用户问题。
  model:
    provider: openai
    name: gpt-4o
dependencies:
  - type: plugin
    name: some-dify-plugin
workflow:
  graph:
    nodes:
      - id: start
        data:
          upload_file_id: "abc-123-def"
dataset_ids:
  - "ds-001"
  - "ds-002"
`;

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('migrate_cli: --to gpts 打印损耗率+告警，并写出 agent.json / migration_report.json / export_gpts.json', () => {
  const tmpDir = makeTmpDir('migrate-cli-test-');
  const yamlPath = path.join(tmpDir, 'dify.yml');
  const outDir = path.join(tmpDir, 'out');
  fs.writeFileSync(yamlPath, SAMPLE_DIFY_YML, 'utf8');

  const stdout = execFileSync(
    process.execPath,
    [CLI_PATH, yamlPath, '--to', 'gpts', '--out', outDir],
    { encoding: 'utf8' }
  );

  // 验证控制台输出包含损耗率与保留率的数字，以及踩坑告警明细
  assert.match(stdout, /保留率\s*:\s*\d+%/);
  assert.match(stdout, /损耗率\s*:\s*\d+%/);
  assert.match(stdout, /upload_file_id/);
  assert.match(stdout, /dataset_ids/);
  assert.match(stdout, /踩坑告警/);

  // 验证输出目录文件都生成了
  const agentJsonPath = path.join(outDir, 'agent.json');
  const reportJsonPath = path.join(outDir, 'migration_report.json');
  const exportGptsPath = path.join(outDir, 'export_gpts.json');

  assert.ok(fs.existsSync(agentJsonPath), 'agent.json 应该被生成');
  assert.ok(fs.existsSync(reportJsonPath), 'migration_report.json 应该被生成');
  assert.ok(fs.existsSync(exportGptsPath), 'export_gpts.json 应该被生成');

  const agentSpec = JSON.parse(fs.readFileSync(agentJsonPath, 'utf8'));
  assert.equal(agentSpec.name, '客服助手');
  assert.equal(agentSpec.sanitized.strippedUploadFileIds, true);
  assert.equal(agentSpec.sanitized.needsDatasetRebind, true);

  const report = JSON.parse(fs.readFileSync(reportJsonPath, 'utf8'));
  assert.ok(typeof report.retentionRate === 'number');
  assert.ok(typeof report.lossRate === 'number');
  assert.ok(report.losses.some((l) => l.field === 'upload_file_id'));
  assert.ok(report.losses.some((l) => l.field === 'dataset_ids'));

  const exportGpts = JSON.parse(fs.readFileSync(exportGptsPath, 'utf8'));
  assert.equal(exportGpts.name, '客服助手');
  assert.ok('instructions' in exportGpts);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('migrate_cli: --to dify 生成的 export_dify_safe.yml 剥离了 upload_file_id', () => {
  const tmpDir = makeTmpDir('migrate-cli-test-dify-');
  const yamlPath = path.join(tmpDir, 'dify.yml');
  const outDir = path.join(tmpDir, 'out');
  fs.writeFileSync(yamlPath, SAMPLE_DIFY_YML, 'utf8');

  execFileSync(
    process.execPath,
    [CLI_PATH, yamlPath, '--to', 'dify', '--out', outDir],
    { encoding: 'utf8' }
  );

  const exportDifyPath = path.join(outDir, 'export_dify_safe.yml');
  assert.ok(fs.existsSync(exportDifyPath), 'export_dify_safe.yml 应该被生成');

  const safeYaml = fs.readFileSync(exportDifyPath, 'utf8');
  assert.doesNotMatch(safeYaml, /upload_file_id/, '安全导出的 Dify YAML 不应再包含 upload_file_id');
  assert.doesNotMatch(safeYaml, /dataset_ids/, '安全导出的 Dify YAML 不应再包含 dataset_ids');
  assert.match(safeYaml, /name:\s*"客服助手"/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('migrate_cli: 不传 --out 时只打印报告，不写文件', () => {
  const tmpDir = makeTmpDir('migrate-cli-test-noout-');
  const yamlPath = path.join(tmpDir, 'dify.yml');
  fs.writeFileSync(yamlPath, SAMPLE_DIFY_YML, 'utf8');

  const stdout = execFileSync(
    process.execPath,
    [CLI_PATH, yamlPath, '--to', 'gpts'],
    { encoding: 'utf8' }
  );

  assert.match(stdout, /未传 --out/);
  const entries = fs.readdirSync(tmpDir);
  assert.deepEqual(entries.sort(), ['dify.yml']);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
