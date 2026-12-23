// Tests for Iceberg Subconscious Wavefront & Cross-Layer Signpost Navigator + Cognitive Spine integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandIcebergWavefront } from '../runtime/iceberg_navigator.mjs';
import { buildSpatialEgoField } from '../runtime/spatial_ego_field.mjs';
import { buildUnifiedEgoDirective } from '../runtime/cognitive_spine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ice', secret: 'iceberg-navigator-secret-0123456789', scopes: ['read', 'write'] };

test('ICEBERG-1 expands 4 concentric rings, detects sheaf gluing obstructions & emits signpost line', () => {
  const field = buildSpatialEgoField({
    utterances: ['空间铺点与反过早闭合'],
    rootGoal: '潜意识冰山导航',
    contradictions: ['TIP_VS_ICEBERG'],
  });
  const out = expandIcebergWavefront('为什么页面总挤乱且迟迟不闭合，怎么发散找根因和路标', {
    activeField: field,
    repoTopology: { bottlenecks: [{ rel: 'runtime/facade.mjs', fanOut: 28 }] },
  });
  assert.equal(out.ok, true);
  assert.equal(out.schema, 'newtype.iceberg_wavefront.v1');
  assert.equal(out.rings.length, 4);
  assert.ok(out.matchedBridgeIds.length >= 2);
  assert.ok(out.obstructions.some((o) => o.code === 'SHEAF_GLUE_OPEN_CONTRADICTION'));
  assert.ok(out.obstructions.some((o) => o.code === 'MULTI_LAYER_COUPLING'));
  assert.ok(out.signpostLine.includes('冰山导航'));
  assert.ok(out.rings[3].items.some((it) => it.detail.includes('runtime/facade.mjs')));
  assert.equal(expandIcebergWavefront('   ').ok, false);

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ice-u-'));
  try {
    const dir = buildUnifiedEgoDirective({
      dataDir: d,
      repoRoot: ROOT,
      pid: 'ice-p',
      latestUtterance: '怎么见微知著发散找路标，解决过早闭合',
    });
    assert.ok(dir.includes('冰山导航'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('ICEBERG-2 HTTP POST /api/ego/iceberg returns rings, obstructions & intent', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ice-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const res = await (await fetch(`${base}/api/ego/iceberg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'ice-p', text: '底下有冰山迟迟不闭合，跨层拓扑怎么找路标' }),
    })).json();
    assert.equal(res.ok, true);
    assert.equal(res.rings.length, 4);
    assert.ok(res.intent && res.intent.primaryAct);
    assert.ok(res.signpostLine.includes('冰山导航'));

    const bub = await (await fetch(`${base}/api/ego/bubble`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'ice-p', text: '制度没有纠偏就会僵化' }),
    })).json();
    assert.equal(bub.ok, true);
    assert.ok(bub.iceberg && bub.iceberg.rings.length === 4);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
