// RED test: Spatial Thinking Graph (Space-Grounded Points -> Source/Tool Evidence Binding -> Controlled Collapse)
// + Hard Gate: company_map.json route coverage parity with adapters/http.mjs (zero unmapped routes!)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-sg', secret: 'spatial-graph-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('SPATIAL-MAP-1 grounds user directive into spatial graph nodes (tension/source/tool/step/risk) before collapsing', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-sg-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // Build a grounded spatial thinking map from a real user directive + repo scan context
    const res = await (await fetch(`${base}/api/thinking/spatial-map`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-sg',
        stateId: 'auth_refactor',
        directive: '先读现有源码和契约，不准删旧模块重写，用真机验证后再汇报',
        taboos: ['blind_rewrite'],
        axes: ['goal', 'scope'],
        sources: ['adapters/http.mjs', 'adapters/bridge.mjs'],
        tools: ['read', 'node --test', 'cua-driver'],
        residualKeys: ['risk', 'legacyKeep'],
      }),
    })).json();

    assert.equal(res.ok, true);
    assert.equal(res.graph.stateId, 'auth_refactor');
    // Must contain all 5 orthogonal node kinds laid out in 2D space (x,y coordinates!)
    const kinds = new Set(res.graph.nodes.map((n) => n.kind));
    for (const reqKind of ['directive', 'source', 'tool', 'step', 'residual']) {
      assert.equal(kinds.has(reqKind), true, `missing spatial node kind: ${reqKind}`);
    }
    assert.ok(res.graph.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)), 'every node must have 2D spatial coords');
    // Blind shortcut step must be explicitly flagged blocked/pruned, NOT silently dropped
    assert.ok(res.graph.edges.some((e) => e.kind === 'grounds'), 'sources must ground steps');
    assert.ok(res.graph.edges.some((e) => e.kind === 'tensions'), 'residual r must create tension edges');
    assert.ok(res.graph.collapseTrace.includes('SOURCE_GROUND'), 'must record grounding phase before collapse');
    assert.ok(res.graph.antiEasyWarnings.length >= 1, 'must warn against easy shortcut when residualKeys remain');
    // Every node with kind 'source' must carry verified exists boolean from real disk!
    const srcNodes = res.graph.nodes.filter((n) => n.kind === 'source');
    assert.equal(srcNodes.length, 2);
    assert.equal(srcNodes.every((n) => n.verified === true), true, 'existing repo files must verify true');

    // Non-existent source path must report verified: false (anti-hallucination!)
    const fakeRes = await (await fetch(`${base}/api/thinking/spatial-map`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-sg',
        stateId: 'fake_check',
        directive: 'check missing file',
        sources: ['does/not/exist.mjs'],
      }),
    })).json();
    const fakeNode = fakeRes.graph.nodes.find((n) => n.kind === 'source');
    assert.equal(fakeNode.verified, false, 'hallucinated file path MUST mark verified=false');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('COMPANY-MAP-PARITY every literal route in adapters/http.mjs is mapped in contracts/company_map.json', () => {
  const httpSrc = fs.readFileSync(path.join(ROOT, 'adapters', 'http.mjs'), 'utf8');
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'company_map.json'), 'utf8'));
  const mapped = new Set(map.departments.flatMap((d) => [
    ...(d.routes || []).map((r) => r.path),
    ...(d.pages || []),
  ]));
  const literalRoutes = [...new Set([...httpSrc.matchAll(/p === '([^']+)'/g)].map((m) => m[1]))]
    .filter((p) => p !== '/favicon.ico');
  const missing = literalRoutes.filter((r) => !mapped.has(r));
  assert.deepEqual(missing, [], `unmapped HTTP routes in company_map.json: ${missing.join(', ')}`);
});
