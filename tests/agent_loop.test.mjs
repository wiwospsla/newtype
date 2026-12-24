// Tests for runtime/agent_loop.mjs (real tool exec, patch safety, failure feed, HTTP routes)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop, listAgentRuns, applyStagedPatchWithRollback } from '../runtime/agent_loop.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-al', secret: 'agent-loop-test-secret-012345678', scopes: ['read', 'write'] };

test('AGENT-LOOP-1 executes search -> read -> run_check -> propose_patch (staged) -> finish', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-al-1-'));
  const replies = [
    '{"action":"search_code","query":"probeLiveGates","dir":"runtime","thought":"locate probe"}',
    '{"action":"read_file","path":"runtime/live_gate_probe.mjs","startLine":1,"maxLines":20,"thought":"inspect"}',
    '{"action":"run_check","check":"institution_gate","thought":"verify real gate"}',
    '{"action":"propose_patch","path":"runtime/live_gate_probe.mjs",'
      + '"oldText":"// runtime/live_gate_probe.mjs","newText":"// runtime/live_gate_probe_v2.mjs","thought":"stage"}',
    '{"action":"finish","summary":"gate PASS exit=0 and patch staged","residuals":["patch not applied"],"thought":"done"}',
  ];
  let idx = 0;
  try {
    const out = await runAgentLoop({
      goal: '定位并验证 live_gate_probe.mjs',
      repoRoot: ROOT,
      dataDir: d,
      maxSteps: 6,
      applyPatch: false,
      callLlmFn: async () => ({ content: replies[idx++] }),
    });
    assert.equal(out.ok, true);
    assert.equal(out.status, 'finished');
    assert.equal(out.stepsUsed, 5);
    assert.equal(out.trace[2].exitCode, 0);
    assert.equal(out.stagedPatches.length, 1);
    assert.equal(out.stagedPatches[0].applied, false);
    assert.equal(listAgentRuns(d).length, 1);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('AGENT-LOOP-2 feeds failing run_check into metabolic_intake and respects ask_human / missing config', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-al-2-'));
  const replies = [
    '{"action":"run_check","check":"node_test","testPath":"tests/nonexistent_xyz.test.mjs","thought":"bad test"}',
    '{"action":"ask_human","question":"找不到测试文件，请确认路径","residuals":["test missing"]}',
  ];
  let idx = 0;
  try {
    const missing = await runAgentLoop({ goal: 'test', repoRoot: ROOT, llm: { baseUrl: '', model: '', apiKey: '' } });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'MISSING_LLM_CONFIG');

    const res = await runAgentLoop({
      goal: '检查不存在的测试',
      repoRoot: ROOT,
      dataDir: d,
      maxSteps: 4,
      callLlmFn: async () => ({ content: replies[idx++] }),
    });
    assert.equal(res.status, 'needs_human');
    assert.ok(res.question.includes('测试文件'));
    assert.equal(res.fedFailures, 0, 'invalid/missing test returns before exec');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('AGENT-LOOP-3 HTTP /api/agent/runs & /api/agent/run validation', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-al-3-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const empty = await fetch(`${base}/api/agent/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: '' }),
    });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).code, 'EMPTY_GOAL');
    const runs = await (await fetch(`${base}/api/agent/runs`)).json();
    assert.equal(runs.ok, true);
    assert.equal(runs.count, 0);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('AGENT-LOOP-4 applyStagedPatchWithRollback applies valid patch and rolls back failing check', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-al-rb-'));
  try {
    fs.mkdirSync(path.join(repo, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    const target = path.join(repo, 'runtime', 'sample.mjs');
    fs.writeFileSync(target, 'export const val = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(repo, 'tests', 'sample.test.mjs'),
      "import test from 'node:test'; import assert from 'node:assert/strict'; "
      + "import { val } from '../runtime/sample.mjs'; test('ok', () => assert.equal(val, 2));\n",
      'utf8',
    );

    const bad = await applyStagedPatchWithRollback(
      repo,
      { path: 'runtime/sample.mjs', oldText: 'val = 1', newText: 'val = 999' },
      { checkName: 'node_test', testPath: 'tests/sample.test.mjs' },
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'PATCH_ROLLED_BACK');
    assert.equal(bad.rolledBack, true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'export const val = 1;\n', 'must restore original on failure');

    const good = await applyStagedPatchWithRollback(
      repo,
      { path: 'runtime/sample.mjs', oldText: 'val = 1', newText: 'val = 2' },
      { checkName: 'node_test', testPath: 'tests/sample.test.mjs' },
    );
    assert.equal(good.ok, true);
    assert.equal(good.applied, true);
    assert.equal(good.rolledBack, false);
    assert.equal(fs.readFileSync(target, 'utf8'), 'export const val = 2;\n');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
