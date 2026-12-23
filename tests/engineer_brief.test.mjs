// Tests for unified Frontline Engineer Pre-Flight Brief (runtime/engineer_brief.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildEngineerBrief } from '../runtime/engineer_brief.mjs';
import { seedDefaultExperiencesIfEmpty } from '../runtime/experience_ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-eb', secret: 'engineer-brief-test-secret-0123456', scopes: ['read', 'write'] };

test('ENG-BRIEF-1 combines impact, dual-channel memory, reframes, and live gates in one call', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-eb-1-'));
  try {
    seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });
    const bad = buildEngineerBrief({ repoRoot: ROOT, dataDir: d, target: '' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'EMPTY_TARGET');

    const res = buildEngineerBrief({
      repoRoot: ROOT,
      dataDir: d,
      target: 'learning_spine.mjs',
      openDebts: [{ contradiction: 'DEMO_YELLOW_DEBT_HONEST_OPEN' }],
    });
    assert.equal(res.ok, true);
    assert.equal(res.schema, 'newtype.engineer_brief.v1');
    assert.equal(res.targetBoundary, 'arch_gates');
    assert.ok(res.impact.directMatches.length >= 1);
    assert.ok(res.impact.upstreamCallers.length >= 1);
    assert.ok(res.impact.linkedTests.length >= 1);
    assert.ok(Array.isArray(res.dualMemory.lessons));
    assert.ok(Array.isArray(res.dualMemory.experiences));
    assert.equal(res.liveGates.ok, true);
    assert.ok(res.reframes.total >= 1);
    assert.equal(res.reframes.items[0].code, 'DEMO_YELLOW_DEBT_HONEST_OPEN');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('ENG-BRIEF-2 HTTP GET/POST /api/ego/engineer-brief returns unified brief cleanly', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-eb-2-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });

    const r1 = await (await fetch(`${base}/api/ego/engineer-brief?projectId=eb-p&target=forwarder.mjs`)).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.targetBoundary, 'proxy_llm');
    assert.ok(r1.impact.directMatches.some((m) => m.rel.includes('forwarder.mjs')));

    const r2 = await (await fetch(`${base}/api/ego/engineer-brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'eb-p', target: 'contradiction_reframer.mjs', role: 'human_engineer' }),
    })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.dualMemory.roleFilter, 'human_engineer');
    assert.ok(r2.impact.linkedTests.some((t) => t.includes('contradiction_reframer')));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
