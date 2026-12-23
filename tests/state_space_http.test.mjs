// RED test: live HTTP & persistence wiring for StatePackage, Horizon/Residual projection, and Dijkstra planner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-sp', secret: 'state-space-http-secret-0123456789', scopes: ['read', 'write'] };

test('STATE-SPACE-HTTP /api/self/state-space/* persists across restart, rejects stale epoch, projects horizon+residual r, plans optimal steps', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-sp-http-'));
  const boot = async () => {
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
    const { port } = await srv.start(0);
    return { facade, srv, base: `http://127.0.0.1:${port}` };
  };

  let ctx = await boot();
  try {
    // 1. Switch to alpha, update facts + learned + loop
    const hA = await (await fetch(`${ctx.base}/api/self/state-space/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stateId: 'alpha' }),
    })).json();
    assert.equal(hA.ok, true);
    assert.equal(hA.stateId, 'alpha');

    const uA = await (await fetch(`${ctx.base}/api/self/state-space/update`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        handle: { stateId: hA.stateId, epoch: hA.epoch },
        factPatch: { goal: 'ship', cost: 4, emotion: 'tense', latentRisk: 'migration' },
        learnedEntry: { rule: 'keep_r', evidence: 'ev-1' },
        loopEntry: { steps: ['scan', 'project'], outcome: 'ok' },
      }),
    })).json();
    assert.equal(uA.ok, true);
    assert.equal(uA.rev, 1);

    // 2. Switch to beta -> alpha handle becomes stale (409 STALE_STATE_EPOCH)
    const hB = await (await fetch(`${ctx.base}/api/self/state-space/switch`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stateId: 'beta' }),
    })).json();
    assert.equal(hB.ok, true);
    assert.ok(hB.epoch > hA.epoch);

    const stale = await fetch(`${ctx.base}/api/self/state-space/update`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        handle: { stateId: hA.stateId, epoch: hA.epoch },
        factPatch: { cost: 999 },
      }),
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'STALE_STATE_EPOCH');

    // 3. Project alpha onto ['goal','cost'] -> preserves residual r=['emotion','latentRisk']
    const proj = await (await fetch(`${ctx.base}/api/self/state-space/project`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stateId: 'alpha', axes: ['goal', 'cost'] }),
    })).json();
    assert.equal(proj.ok, true);
    assert.deepEqual(proj.horizon, { goal: 'ship', cost: 4 });
    assert.deepEqual(proj.residualKeys.sort(), ['emotion', 'latentRisk']);
    assert.equal(proj.collapsedWarning, true);

    // 4. Plan optimal steps respecting taboos
    const plan = await (await fetch(`${ctx.base}/api/self/state-space/plan`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        start: 'S', goal: 'G', budget: 10,
        actions: [
          { id: 'bad', from: 'S', to: 'G', cost: 1, taboo: true },
          { id: 'via1', from: 'S', to: 'M', cost: 2 },
          { id: 'via2', from: 'M', to: 'G', cost: 2 },
          { id: 'direct', from: 'S', to: 'G', cost: 9 },
        ],
      }),
    })).json();
    assert.equal(plan.status, 'OPTIMAL');
    assert.deepEqual(plan.steps, ['via1', 'via2']);
    assert.equal(plan.totalCost, 4);

    // 5. Cold restart verifies persistence of alpha & beta in inst_kv
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    ctx = await boot();

    const insp = await (await fetch(`${ctx.base}/api/self/state-space/inspect?stateId=alpha`)).json();
    assert.equal(insp.ok, true);
    assert.equal(insp.facts.goal, 'ship');
    assert.equal(insp.learned.length, 1);
    assert.equal(insp.loops.length, 1);

    const list = await (await fetch(`${ctx.base}/api/self/state-space/inspect`)).json();
    assert.equal(list.ok, true);
    assert.deepEqual(list.stateIds.sort(), ['alpha', 'beta']);
  } finally {
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
