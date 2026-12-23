// Tests for bounded runtime plugin hook runner & L4 extension_seams swap/rollback verification
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPluginRunner } from '../runtime/plugin_runner.mjs';
import { createPluginRegistryStore } from '../runtime/profile_and_plugins.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-plg', secret: 'plugin-runner-seam-secret-012345678', scopes: ['read', 'write'] };

test('PLUGIN-RUNNER-1 supports swap, rollback, disabled guard, and throw isolation', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-plg-'));
  try {
    const reg = createPluginRegistryStore(d);
    reg.register({ id: 'p_v1', hooks: ['onBrief'], enabled: true });
    reg.register({ id: 'p_v2', hooks: ['onBrief'], enabled: true });
    const runner = createPluginRunner({ registry: reg });

    assert.equal(runner.registerImpl('p_v1', { onBrief: (x) => ({ ...x, tag: 'v1' }) }).ok, true);
    assert.equal(runner.registerImpl('p_v2', { onBrief: (x) => ({ ...x, tag: 'v2' }) }).ok, true);
    assert.equal(runner.runHook('onBrief', {}).output.tag, 'v1');

    assert.equal(runner.swapActiveImpl('onBrief', 'p_v2').ok, true);
    assert.equal(runner.runHook('onBrief', {}).output.tag, 'v2');

    // Disabled plugin is safely bypassed without breaking payload
    reg.toggle('p_v2', false);
    const bypass = runner.runHook('onBrief', { intact: true });
    assert.equal(bypass.ok, true);
    assert.equal(bypass.executed, false);
    assert.equal(bypass.reason, 'PLUGIN_DISABLED');
    reg.toggle('p_v2', true);

    assert.equal(runner.rollbackHook('onBrief').ok, true);
    assert.equal(runner.runHook('onBrief', {}).output.tag, 'v1');

    // Throwing plugin is contained and fails closed with PLUGIN_THROW
    runner.registerImpl('p_bad', { onBrief: () => { throw new Error('boom'); } });
    runner.swapActiveImpl('onBrief', 'p_bad');
    const bad = runner.runHook('onBrief', { safe: true });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'PLUGIN_THROW');
    assert.equal(bad.output.safe, true);

    const selfCheck = runner.runSwapSelfTest('onBrief');
    assert.equal(selfCheck.ok, true);
    assert.equal(selfCheck.seamVerified, true);
    assert.equal(selfCheck.rollbackVerified, true);
    assert.deepEqual(selfCheck.trace, ['impl_v1', 'impl_v2', 'impl_v1']);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('PLUGIN-RUNNER-2 HTTP GET /api/plugins/seam-check returns verified swap+rollback trace', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-plg-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const res = await (await fetch(`http://127.0.0.1:${port}/api/plugins/seam-check?hook=onBrief`)).json();
    assert.equal(res.ok, true);
    assert.equal(res.seamVerified, true);
    assert.equal(res.rollbackVerified, true);
    assert.deepEqual(res.trace, ['impl_v1', 'impl_v2', 'impl_v1']);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
