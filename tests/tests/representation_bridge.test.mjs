// Tests for Representation-Consciousness Bridge (Ch.0-15) + Real Live Gate Probe (replaces hardcoded gatesPassed=true)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeLiveGates } from '../runtime/live_gate_probe.mjs';
import {
  projectWithResidual,
  detectRepresentationCollapse,
  inspectRepresentationConsciousness,
} from '../runtime/representation_bridge.mjs';
import { seedDefaultExperiencesIfEmpty } from '../runtime/experience_ingest.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-rep', secret: 'representation-bridge-secret-0123456', scopes: ['read', 'write'] };

test('REP-BRIDGE-1 probes real static gates, preserves residual r across lenses & detects Z0 collapse', () => {
  const realGate = probeLiveGates(ROOT, { maxAgeMs: 0 });
  assert.equal(realGate.ok, true, `live gate probe failed: ${JSON.stringify(realGate.violations)}`);
  assert.ok(realGate.fileCount >= 70);

  // Temp dirty repo -> live gate probe MUST catch violation instead of returning fake true!
  const dirty = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-dirty-gate-'));
  try {
    fs.mkdirSync(path.join(dirty, 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(dirty, 'runtime', 'bad.mjs'), 'try { x(); } catch {}\n', 'utf8');
    const badGate = probeLiveGates(dirty, { maxAgeMs: 0 });
    assert.equal(badGate.ok, false);
    assert.ok(badGate.violations.some((v) => v.includes('EMPTY_CATCH')));
    assert.ok(badGate.violations.some((v) => v.includes('MISSING_CONTRACT')));
  } finally {
    fs.rmSync(dirty, { recursive: true, force: true });
  }

  // Projection MUST explicitly preserve subconscious residual `r = s \ h`
  const proj = projectWithResidual({
    lens: 'human',
    stateMap: { attentionLevel: 'RED', cards: 3, liveGates: 'PASS', overlaps: 0 },
  });
  assert.ok(proj.horizonKeys.includes('attentionLevel'));
  assert.ok(proj.residualKeys.includes('liveGates'));
  assert.ok(proj.residualSummary.includes('liveGates'));

  // Semantic Z0 collapse: rules exist but zero recall/block impact
  const z0 = detectRepresentationCollapse({
    liveGates: { ok: true, violationCount: 0 },
    activeRuleCount: 26,
    recallCount: 0,
    blockedCount: 0,
  });
  assert.equal(z0.collapseRisk, 'GUARDED');
  assert.ok(z0.alerts.some((a) => a.code === 'SEMANTIC_Z0_DORMANT_RULES'));

  // Gate proxy failure MUST be HIGH risk
  const gFail = detectRepresentationCollapse({ liveGates: { ok: false, violationCount: 2 } });
  assert.equal(gFail.ok, false);
  assert.equal(gFail.collapseRisk, 'HIGH');
  assert.ok(gFail.alerts.some((a) => a.code === 'GATE_PROXY_COLLAPSE'));
});

test('REP-BRIDGE-2 HTTP /api/ego/representation & enriched /api/ego/context-pack expose liveGates & willLoop', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rep-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });
    const base = `http://127.0.0.1:${port}`;
    const rep = await (await fetch(`${base}/api/ego/representation?projectId=rep-p`)).json();
    assert.equal(rep.ok, true);
    assert.equal(rep.schema, 'newtype.representation_consciousness.v1');
    assert.equal(rep.willLoop.length, 6);
    assert.equal(rep.liveGates.ok, true);
    assert.ok(rep.views.human.residualKeys.length >= 1);
    assert.ok(rep.views.ai.residualKeys.length >= 1);

    const ctx = await (await fetch(`${base}/api/ego/context-pack?projectId=rep-p&q=UI`)).json();
    assert.equal(ctx.ok, true);
    assert.equal(ctx.liveGates.ok, true);
    assert.ok(ctx.representation && Array.isArray(ctx.representation.residualKeys));

    const local = inspectRepresentationConsciousness({ dataDir: d, repoRoot: ROOT, pid: 'rep-p' });
    assert.equal(local.ok, true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
