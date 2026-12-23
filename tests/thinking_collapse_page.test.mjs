// RED test: Flexible State-Step Collapse Engine & Dedicated /thinking Page
// Implements "先有态 → 按约束/轴坍缩生成步骤 → 可分叉/剪枝/重坍缩/纠偏锁定"
// plus standalone GET /thinking page serving the dedicated Thinking & Collapse Workbench.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-tc', secret: 'thinking-collapse-secret-0123456789', scopes: ['read', 'write'] };

test('THINK-COLLAPSE-1 collapses flexible state+constraints into step chains, supports fork/prune/re-collapse & serves /thinking', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-tc-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1. Dedicated /thinking page returns 200 HTML with Chinese+English workbench controls
    const pageRes = await fetch(`${base}/thinking`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.ok(html.includes('思维与步骤坍缩') && html.includes('collapse-btn'), '/thinking HTML must expose collapse workbench');

    // 2. Seed a state with facts, learned rules, and a loop
    const sw = await (await fetch(`${base}/api/self/state-space/switch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-tc', stateId: 'fix_auth' }),
    })).json();
    assert.equal(sw.ok, true);
    await fetch(`${base}/api/self/state-space/update`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-tc',
        handle: { stateId: sw.stateId, epoch: sw.epoch },
        factPatch: { goal: 'fix_401', scope: 'middleware', risk: 'session_loss', legacyKeep: true },
        learnedEntry: { rule: '先读源码再改' },
      }),
    });

    // 3. First collapse with taboo 'blind_rewrite' and axis ['goal','scope'] -> derives steps AND exposes residual r!
    const c1 = await (await fetch(`${base}/api/thinking/collapse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-tc',
        stateId: 'fix_auth',
        axes: ['goal', 'scope'],
        taboos: ['blind_rewrite'],
        candidates: [
          { id: 's_rewrite', title: '删掉中间件重写', from: 'fix_auth', to: 'done', cost: 1, tags: ['blind_rewrite'] },
          { id: 's_read', title: '先读现有鉴权源码', from: 'fix_auth', to: 'located', cost: 2, tags: ['read_first'] },
          { id: 's_patch', title: '最小外科补丁+先红测试', from: 'located', to: 'verified', cost: 2, tags: ['minimal'] },
          { id: 's_cua', title: '真机/Edge 验收闭环', from: 'verified', to: 'done', cost: 2, tags: ['verify'] },
        ],
        targetNode: 'done',
        budget: 10,
      }),
    })).json();

    assert.equal(c1.ok, true);
    assert.equal(c1.collapse.status, 'OPTIMAL');
    assert.deepEqual(c1.collapse.steps.map((s) => s.id), ['s_read', 's_patch', 's_cua']);
    assert.ok(c1.collapse.pruned.some((p) => p.id === 's_rewrite' && p.reason === 'TABOO_MATCH'));
    assert.deepEqual(c1.collapse.residualKeys.sort(), ['legacyKeep', 'risk']);
    assert.equal(c1.collapse.collapsedWarning, true);
    assert.ok(c1.collapse.branchId);

    // 4. Re-collapse with a new live user override (prune 's_cua' or add stricter taboo 'skip_read')
    const c2 = await (await fetch(`${base}/api/thinking/collapse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-tc',
        stateId: 'fix_auth',
        parentBranchId: c1.collapse.branchId,
        axes: ['goal', 'scope', 'risk', 'legacyKeep'],
        taboos: ['blind_rewrite'],
        overrideDirective: '先锁死风险再走最小补丁',
        candidates: [
          { id: 's_read', title: '先读现有鉴权源码', from: 'fix_auth', to: 'located', cost: 2 },
          { id: 's_patch', title: '最小外科补丁', from: 'located', to: 'done', cost: 3 },
        ],
        targetNode: 'done',
        budget: 10,
      }),
    })).json();
    assert.equal(c2.ok, true);
    assert.equal(c2.collapse.parentBranchId, c1.collapse.branchId);
    assert.equal(c2.collapse.residualKeys.length, 0);
    assert.equal(c2.collapse.collapsedWarning, false);

    // 5. History keeps BOTH collapse branches so backtracking never loses earlier reasoning!
    const hist = await (await fetch(`${base}/api/thinking/history?projectId=p-tc&stateId=fix_auth`)).json();
    assert.equal(hist.ok, true);
    assert.equal(hist.branches.length, 2);

    // 6. Verify adapter contract-test endpoint rejects drifted contract & passes clean contract
    const badCt = await (await fetch(`${base}/api/adapters/verify-contract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'demo_bad',
        protocol: 'openapi',
        cases: [{ actual: { ok: true, v: 2 }, expect: { ok: true, v: 1 } }],
      }),
    })).json();
    assert.equal(badCt.status, 'DRIFTED');
    assert.equal(badCt.drifts.length, 1);

    const okCt = await (await fetch(`${base}/api/adapters/verify-contract`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'demo_ok',
        protocol: 'mcp',
        cases: [{ actual: { ok: true, n: 3 }, expect: { n: 3, ok: true } }],
      }),
    })).json();
    assert.equal(okCt.status, 'GREEN');
    assert.equal(okCt.drifts.length, 0);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
