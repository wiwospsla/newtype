// Tests for Spatial Concept Field & Self-Using Ego Topology (anti-premature-closure & self-steering loop)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSpatialEgoField,
  createSpatialEgoStore,
  listPerspectives,
} from '../runtime/spatial_ego_field.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ego', secret: 'spatial-ego-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('EGO-FIELD-1 builds spatial coordinates, perspective shifts, and keeps contradictions OPEN_SUPERPOSITION', () => {
  const persps = listPerspectives();
  assert.equal(persps.length, 4);

  const sampleUtterances = [
    '最想完善的是空间铺点化，LLM 总是偷换概念',
    '要让 ego 能被自身使用和用到，避免过早闭合',
    '对普通人要说人话，大白话翻译，别丢黑话',
  ];
  const selfField = buildSpatialEgoField({
    utterances: sampleUtterances,
    rootGoal: '空间铺点与自我闭环',
    taboos: ['禁止删旧功能'],
    openDebts: [{ id: 'd1', contradiction: 'A_VS_B' }],
    contradictions: ['A_VS_B'],
    perspective: 'self',
  });
  const humanField = buildSpatialEgoField({
    utterances: sampleUtterances,
    rootGoal: '空间铺点与自我闭环',
    taboos: ['禁止删旧功能'],
    openDebts: [{ id: 'd1', contradiction: 'A_VS_B' }],
    contradictions: ['A_VS_B'],
    perspective: 'human',
  });

  assert.equal(selfField.ok, true);
  assert.equal(selfField.schema, 'newtype.spatial_ego_field.v1');
  assert.ok(selfField.nodes.some((n) => n.id === 'node_spatial'));
  assert.ok(selfField.nodes.some((n) => n.id === 'node_ego'));
  assert.ok(selfField.nodes.some((n) => n.kind === 'contradiction' && n.state === 'OPEN_SUPERPOSITION'));
  assert.ok(selfField.selfDirective.includes('禁止删旧功能'));
  assert.ok(selfField.selfDirective.includes('OPEN_TENSION'));
  assert.ok(selfField.driftWarnings.length >= 1);

  // Perspective shift MUST move projected coordinates for the same underlying fact
  const sSpa = selfField.nodes.find((n) => n.id === 'node_spatial');
  const hSpa = humanField.nodes.find((n) => n.id === 'node_spatial');
  assert.notEqual(sSpa.x, hSpa.x);
});

test('EGO-FIELD-2 HTTP routes (/api/ego/field, /api/ego/config, /api/ego/note) persist & expose self-use state', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ego-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'https://api.codekey.ai', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const nRes = await (await fetch(`${base}/api/ego/note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '不准把立体空间问题压扁成步骤清单' }),
    })).json();
    assert.equal(nRes.ok, true);

    const cfgRes = await (await fetch(`${base}/api/ego/config`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ perspective: 'critic', selfUseEnabled: true }),
    })).json();
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.config.perspective, 'critic');

    const fieldRes = await (await fetch(`${base}/api/ego/field?projectId=ego-proj`)).json();
    assert.equal(fieldRes.ok, true);
    assert.equal(fieldRes.perspective.id, 'critic');
    assert.ok(fieldRes.utteranceCount >= 1);
    assert.equal(fieldRes.config.selfUseEnabled, true);

    const st = createSpatialEgoStore(d);
    assert.equal(st.markInjected().injectCount, 1);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
