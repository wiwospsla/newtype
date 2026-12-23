// Tests for Flexible Hypothesis Explorer (runtime/hypothesis_explorer.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exploreHypotheses } from '../runtime/hypothesis_explorer.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-exp', secret: 'hypothesis-explorer-secret-01234', scopes: ['read', 'write'] };

test('EXPLORE-1 selects posture adaptively, preserves 3 distinct reversible options, and keeps floor minimal', () => {
  const empty = exploreHypotheses({ problem: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_PROBLEM');

  const diag = exploreHypotheses({
    problem: 'runtime/learning_spine.mjs 接口 500 报错卡死',
    repoRoot: ROOT,
  });
  assert.equal(diag.ok, true);
  assert.equal(diag.posture.id, 'DIAGNOSE');
  assert.equal(diag.options.length, 3);
  assert.equal(diag.options[0].archetype, 'pragmatic_minimal');
  assert.equal(diag.hardFloor.length, 3);
  assert.ok(diag.openFreedoms.length >= 3);
  assert.ok(diag.options.every((o) => o.reversible === true && o.falsifyBy));

  const open = exploreHypotheses({
    problem: '怎么让 AI 真正学会像人类工程师一样灵活思考',
    contradictions: ['EDGE_SHORTCUT_VS_VOLUMETRIC_CLOSURE'],
    repoRoot: ROOT,
  });
  assert.equal(open.ok, true);
  assert.equal(open.posture.id, 'EXPLORE');
  assert.equal(open.options[0].archetype, 'out_of_frame_shift');
  assert.ok(open.remainingUnknowns.some((u) => u.includes('OPEN_SUPERPOSITION')));

  const ref = exploreHypotheses({ problem: '重构 facade.mjs 降低扇出耦合', repoRoot: ROOT });
  assert.equal(ref.posture.id, 'REFACTOR');
  assert.equal(ref.options[0].archetype, 'structural_root_fix');
});

test('EXPLORE-2 HTTP GET/POST /api/ego/explore works end-to-end on real server', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-exp-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const bad = await fetch(`${base}/api/ego/explore`);
    assert.equal(bad.status, 400);

    const g = await (await fetch(`${base}/api/ego/explore?q=${encodeURIComponent('验证截图和退出码是不是真的')}`)).json();
    assert.equal(g.ok, true);
    assert.equal(g.schema, 'newtype.hypothesis_explorer.v1');
    assert.equal(g.posture.id, 'VERIFY');
    assert.equal(g.options.length, 3);

    const p = await (await fetch(`${base}/api/ego/explore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ problem: '新功能思路发散', target: 'runtime/metabolic_intake.mjs' }),
    })).json();
    assert.equal(p.ok, true);
    assert.equal(p.anchor, 'runtime/metabolic_intake.mjs');
    assert.ok(p.impactSummary && p.impactSummary.includes('metabolic_intake.mjs'));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
