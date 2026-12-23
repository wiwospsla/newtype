// Live integration test: verifies 4-kind scoped feedback routing (scold / word_fix / reject_plan / praise)
// hits real downstream structures (vault.lessons, steer.corrections, vault.taboos, state_space holdout candidates)
// AND never inflates weight on duplicate eventId.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-fb4', secret: 'feedback-four-kind-secret-0123456789', scopes: ['read', 'write'] };

test('FB4-REAL-ROUTING routes scold/word_fix/reject_plan/praise into real stores with dedup and no blind global taboo', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-fb4-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const post = (p, b) => fetch(`${base}${p}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
    }).then((r) => r.json());

    // 1. scold -> vault.lesson (NO global taboo promoted)
    const s1 = await post('/api/supervisor/feedback', {
      projectId: 'p-fb4', eventId: 'ev_scold_1', kind: 'scold', context: 'ui_review', text: '别只报绿灯不看截图',
    });
    assert.equal(s1.counted, true);
    assert.equal(s1.promotedGlobalTaboo, false);
    assert.ok(s1.routedActions.includes('vault.lesson'));

    // Duplicate scold on same eventId -> NOT counted, NO duplicate actions
    const s2 = await post('/api/supervisor/feedback', {
      projectId: 'p-fb4', eventId: 'ev_scold_1', kind: 'scold', context: 'ui_review', text: '别只报绿灯不看截图!',
    });
    assert.equal(s2.counted, false);
    assert.deepEqual(s2.routedActions, []);

    // 2. word_fix -> steer.correct
    const wf = await post('/api/supervisor/feedback', {
      projectId: 'p-fb4', eventId: 'ev_wf_1', kind: 'word_fix', text: '保留旧模块再扩展，禁删除',
    });
    assert.ok(wf.routedActions.includes('steer.correct'));
    const feed = await (await fetch(`${base}/api/steer/feed?projectId=p-fb4`)).json();
    assert.equal(feed.pendingCorrections.length, 1);
    assert.ok(feed.pendingCorrections[0].directive.includes('保留旧模块再扩展'));

    // 3. reject_plan -> scoped taboo (prefixed with context!)
    const rp = await post('/api/supervisor/feedback', {
      projectId: 'p-fb4', eventId: 'ev_rp_1', kind: 'reject_plan', context: 'auth_fix', taboo: 'blind_rewrite',
    });
    assert.ok(rp.routedActions.includes('legitimacy.scoped_taboo'));
    const vault = await (await fetch(`${base}/api/memory/vault?projectId=p-fb4`)).json();
    assert.ok(vault.persona.taboos.includes('auth_fix:blind_rewrite'), 'taboo must stay scoped to context');
    assert.equal(vault.lessons.length, 1);

    // 4. praise -> holdout candidate state (NOT auto-admitted skill)
    const pr = await post('/api/supervisor/feedback', {
      projectId: 'p-fb4', eventId: 'ev_pr_1', kind: 'praise', taskFamily: 'ui', text: '动态viewBox修复不错',
    });
    assert.ok(pr.routedActions.includes('learning.holdout_candidate'));
    const cand = await (await fetch(`${base}/api/self/state-space/inspect?projectId=p-fb4&stateId=holdout_cand_ui`)).json();
    assert.equal(cand.ok, true);
    assert.equal(cand.learned[0].status, 'pending_holdout');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
