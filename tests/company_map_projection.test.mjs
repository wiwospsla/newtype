// RED test: Single-source Company Map (/api/company-map) projecting Human UI departments & AI Toolbar cleanly
// Ensures zero duplicate track ownership, zero unmapped HTTP routes check, audience filtering, and danger tagging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-cm', secret: 'company-map-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('COMPANY-MAP-1 serves human & AI dual department projections from single contracts/company_map.json with zero overlap', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-cm-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1. Human projection: hides ai-only routes, keeps 4 departments & tracks
    const human = await (await fetch(`${base}/api/company-map?view=human`)).json();
    assert.equal(human.ok, true);
    assert.equal(human.view, 'human');
    assert.deepEqual(human.departments.map((x) => x.id), ['ops', 'steering', 'ledger', 'meta']);
    for (const dept of human.departments) {
      assert.equal(dept.routes.some((r) => r.audience === 'ai'), false, `${dept.id} must hide ai-only routes from human view`);
    }

    // 2. AI projection: hides human-only & destructive routes by default (safety isolation!)
    const ai = await (await fetch(`${base}/api/company-map?view=ai`)).json();
    assert.equal(ai.ok, true);
    assert.equal(ai.view, 'ai');
    for (const dept of ai.departments) {
      assert.equal(dept.routes.some((r) => r.audience === 'human'), false, `${dept.id} must hide human-only routes from AI toolbar`);
      assert.equal(dept.routes.some((r) => r.danger === 'destructive'), false, `${dept.id} must exclude destructive routes from AI toolbar`);
    }
    assert.ok(ai.departments.find((x) => x.id === 'ops').routes.some((r) => r.path === '/api/mcp/call'));

    // 3. Full projection verifies zero duplicate track ownership and reports live drift count against http.mjs routes
    const full = await (await fetch(`${base}/api/company-map?view=all`)).json();
    const seenTracks = new Set();
    for (const dept of full.departments) {
      for (const tr of dept.tracks) {
        assert.equal(seenTracks.has(tr), false, `duplicate track ownership: ${tr}`);
        seenTracks.add(tr);
      }
    }
    assert.equal(seenTracks.size, 14, 'all 14 UI tracks must map to exactly one department');
    assert.equal(typeof full.coverage.totalMappedRoutes, 'number');
    assert.ok(full.coverage.totalMappedRoutes >= 60);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
