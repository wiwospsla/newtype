// Tests for Metabolic Friction Intake & Multi-Scale Mirror Projector (runtime/metabolic_intake.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ingestMetabolicEvents, projectMirrorScale } from '../runtime/metabolic_intake.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-met', secret: 'metabolic-intake-secret-012345678', scopes: ['read', 'write'] };

test('METABOLIC-1 ingests multi-source friction with evidenceRef & rejects missing evidence', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-met-1-'));
  try {
    const empty = ingestMetabolicEvents({ dataDir: d, events: [] });
    assert.equal(empty.ok, false);
    assert.equal(empty.code, 'EMPTY_EVENTS');

    const res = ingestMetabolicEvents({
      dataDir: d,
      events: [
        { source: 'test_fail', symptom: 'W1-4 旧计数断言失败', evidenceRef: 'cmd:node --test' },
        { source: 'visual_audit', symptom: '没有证据的抱怨' },
        { source: 'user_correction', symptom: '修复 P1 背景胶囊遮挡并已验证', evidenceRef: 'commit:9b5a57c' },
      ],
    });
    assert.equal(res.ok, true);
    assert.equal(res.schema, 'newtype.metabolic_intake.v1');
    assert.equal(res.acceptedCount, 2);
    assert.equal(res.rejectedCount, 1);
    assert.equal(res.rejected[0].code, 'MISSING_EVIDENCE_REF');
    assert.equal(res.accepted[0].polarity, 'lesson');
    assert.equal(res.accepted[1].polarity, 'experience');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('MIRROR-1 projects micro/meso/macro scales with explicit blind spots via HTTP', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-met-2-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const postRes = await (await fetch(`${base}/api/ego/metabolic-intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [{ source: 'gate_violation', symptom: '检测到示例违规', evidenceRef: 'gate:demo' }],
      }),
    })).json();
    assert.equal(postRes.ok, true);
    assert.equal(postRes.acceptedCount, 1);

    for (const scale of ['micro', 'meso', 'macro']) {
      const m = await (await fetch(`${base}/api/ego/mirror?scale=${scale}&target=learning_spine.mjs`)).json();
      assert.equal(m.ok, true);
      assert.equal(m.schema, 'newtype.mirror_scale.v1');
      assert.equal(m.scale, scale);
      assert.ok(m.blindSpot && m.blindSpot.length > 6);
    }

    const directMicro = projectMirrorScale({ scale: 'micro', dataDir: d, repoRoot: ROOT, target: 'learning_spine.mjs' });
    assert.ok(directMicro.recentObservations.length >= 1);
    assert.ok(Array.isArray(directMicro.residualKeys));
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
