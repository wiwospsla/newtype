// E2E Stigmergic Closed-Loop Flow Test:
// Verifies that existing modules move together automatically as ONE continuous line (NOT isolated manual blocks):
//   1. /v1 proxy error -> auto-logged into engineer_brain observations (no manual POST /observe)
//   2. POST /api/supervisor/feedback (scold/correct) -> auto-observes + triggers rumination + optional gated distill
//   3. /v1 chat request -> auto-recalls scoped Experience Schema v1 rules & increments recall/inject counters
//   4. GET /api/supervisor/brief -> reflects liveFlow (ladder + attentionBudget + observations + pending drafts + recall)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-flow', secret: 'stigmergic-flow-secret-0123456789ab', scopes: ['read', 'write'] };

test('STIGMERGY-FLOW-1 proxy error -> feedback -> rumination -> scoped recall -> supervisor brief liveFlow', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-flow-'));
  // upstream 127.0.0.1:1 triggers deterministic UPSTREAM_UNREACHABLE proxy error -> tests real auto-observation!
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;

    // Step 1: Initial brief starts cold (still has liveFlow attached and auto-seeds? -> active rules >= 0)
    const b0 = await (await fetch(`${base}/api/supervisor/brief?projectId=flow-p`)).json();
    assert.equal(b0.ok, true);
    assert.ok(b0.liveFlow && b0.liveFlow.ladder && b0.liveFlow.attentionBudget);
    assert.equal(b0.liveFlow.observationCount, 0);

    // Step 2: Ordinary /v1 proxy call on non-default project:
    //   - getDirective auto-seeds 26 rules, injects selfDirective, triggers scoped recall on "UI 首屏遮挡"
    //   - unreachable upstream auto-records a proxy_error observation into engineer_brain!
    await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nt-project': 'flow-p', 'x-nt-ego': '1' },
      body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'UI 首屏太密而且右边缘遮挡了弹窗' }] }),
    }).catch(() => {});

    // Step 3: Ordinary supervisor feedback (scold with verified fix) auto-observes + distills + ruminates!
    const fb = await (await fetch(`${base}/api/supervisor/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'flow-p',
        kind: 'scold',
        text: 'UI 改完不准跳过截图验真',
        evidenceId: 'ev_flow_shot',
        fixRule: '每次 UI 改动必须附真实视口截图与零报错记录',
      }),
    })).json();
    assert.equal(fb.ok, true);
    assert.equal(fb.liveFlowLinked.observed, true);
    assert.equal(fb.liveFlowLinked.distilled, true);
    assert.equal(fb.liveFlowLinked.ruminated, true);

    // Step 4: Brief automatically reflects ALL upstream movements with ZERO manual brain/ruminate clicks!
    const b1 = await (await fetch(`${base}/api/supervisor/brief?projectId=flow-p`)).json();
    assert.equal(b1.ok, true);
    assert.ok(b1.liveFlow.observationCount >= 2, `expected proxy_error + feedback obs >=2, got ${b1.liveFlow.observationCount}`);
    assert.ok(b1.liveFlow.activeRuleCount >= 27, `expected 26 seeded + 1 distilled >=27, got ${b1.liveFlow.activeRuleCount}`);
    assert.ok(b1.liveFlow.recallCount >= 1, `expected auto-recall >=1, got ${b1.liveFlow.recallCount}`);
    assert.ok(b1.liveFlow.pendingDraftCount >= 1, `expected auto-rumination drafts >=1, got ${b1.liveFlow.pendingDraftCount}`);
    assert.equal(b1.liveFlow.attentionBudget.totalPct, 100);
    assert.equal(b1.liveFlow.ladder.schema, 'newtype.subsumption_ladder.v1');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
