// Tests for Universal Ego Bubble ("depression/voids"), Multi-Path Generalization & Repo Topology Spread
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeEgoBubble, scanRepoTopologySpread } from '../runtime/ego_bubble_and_generalize.mjs';
import { buildSpatialEgoField } from '../runtime/spatial_ego_field.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-bub', secret: 'ego-bubble-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('EGO-BUBBLE-1 detects domain shell, depression depth, topological voids & 4 divergent paths', () => {
  const field = buildSpatialEgoField({ utterances: ['空间铺点与国家制度和代码架构'], rootGoal: '自我闭环' });
  const bState = probeEgoBubble('国家靠制度和叙事维持自己，因为没有纠偏回路就会僵化', { activeField: field });
  assert.equal(bState.ok, true);
  assert.equal(bState.domain.id, 'state_inst');
  assert.ok(bState.depressionDepth > 0.3 && bState.depressionDepth <= 1);
  assert.ok(bState.voids.some((v) => v.id === 'void_hidden_premise'));
  assert.equal(bState.generalizationPaths.length, 4);
  assert.ok(bState.selfUseRule.includes('国家/制度的泡'));

  const empty = probeEgoBubble('   ');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_TEXT');

  const repo = scanRepoTopologySpread(ROOT);
  assert.equal(repo.ok, true);
  assert.ok(repo.totalFiles >= 60);
  assert.ok(repo.totalInternalEdges >= 20);
  assert.ok(repo.hubsByFanIn.length >= 1);
});

test('EGO-BUBBLE-2 HTTP routes /api/ego/bubble & /api/ego/repo-topology + /v1 proxy self-use increment', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-bub-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const bRes = await (await fetch(`${base}/api/ego/bubble`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'bub-p', text: '这段代码接口必须立刻优化闭环' }),
    })).json();
    assert.equal(bRes.ok, true);
    assert.equal(bRes.domain.id, 'code_repo');
    assert.ok(bRes.voids.some((v) => v.id === 'void_missing_feedback'));
    assert.ok(bRes.voids.some((v) => v.id === 'void_surface_jump'));

    const rRes = await (await fetch(`${base}/api/ego/repo-topology`)).json();
    assert.equal(rRes.ok, true);
    assert.ok(rRes.totalFiles >= 60);

    // Send a /v1 request for non-default project -> getDirective MUST invoke Ego self-use and increment injectCount!
    await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nt-project': 'bub-live-proj', 'x-nt-ego': '1' },
      body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }),
    }).catch(() => {});
    const fAfter = await (await fetch(`${base}/api/ego/field?projectId=bub-live-proj`)).json();
    assert.ok((fAfter.config?.injectCount || 0) >= 1, 'proxy must actually read & inject Ego field into itself');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
