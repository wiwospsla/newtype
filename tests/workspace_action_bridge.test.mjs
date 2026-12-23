// Tests for Global Workspace Broadcast -> Grounded Action Topology (anti-Ada integration guard)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWorkspaceActionTopology } from '../runtime/workspace_action_bridge.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

test('GWT-ACTION-1 broken gate becomes P0 blocker and fails anti-Ada check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-gwt-'));
  try {
    const topo = buildWorkspaceActionTopology({
      dataDir: tmp,
      repoRoot: REPO_ROOT,
      pid: 'demo',
      contradictions: ['EDGE_SHORTCUT_VS_VOLUMETRIC_CLOSURE'],
      baselineDrift: { drifted: true, driftScore: 0.3, missingDeliverables: ['demo_gap'], missingTaboos: [] },
      liveGatesOverride: { ok: false, violationCount: 2, fileCount: 80, violations: ['EMPTY_CATCH'] },
      observationCountOverride: 0,
      recallCountOverride: 0,
    });
    assert.equal(topo.ok, true);
    assert.equal(topo.nodes[0].id, 'gate_integrity');
    assert.equal(topo.nodes[0].priority, 'P0');
    assert.equal(topo.antiAda.passed, false);
    assert.equal(topo.antiAda.verdict, 'PARTIAL_NOT_ADA_FAKE_DONE');
    assert.ok(topo.nodes.every((n) => n.endpoint && n.verifyCheck));
    assert.ok(topo.edges.some((e) => e.from === 'gate_integrity'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('GWT-ACTION-2 GET /api/ego/action-topology works end-to-end on real server', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-gwt-http-'));
  const facade = createRuntimeFacade({ dataDir: tmp, repoRoot: REPO_ROOT });
  const srv = createV3Server({ facade, repoRoot: REPO_ROOT, dataDir: tmp, port: 0 });
  try {
    const { port } = await srv.start();
    const res = await fetch(`http://127.0.0.1:${port}/api/ego/action-topology?projectId=demo`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.schema, 'newtype.workspace_action_topology.v1');
    assert.ok(Array.isArray(body.nodes) && body.nodes.length >= 1);
    assert.ok(Array.isArray(body.antiAda?.checks) && body.antiAda.checks.length === 4);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
