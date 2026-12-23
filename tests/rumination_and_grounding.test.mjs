// Tests for Sleep-time Rumination, Mixed-Initiative Draft Decisions, Attention Budget, & Single-Call AI Context-Pack
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  COMMONSENSE_ANCHORS,
  buildAttentionBudget,
  createRuminationStore,
  buildAiContextPack,
} from '../runtime/rumination_and_grounding.mjs';
import { seedDefaultExperiencesIfEmpty } from '../runtime/experience_ingest.mjs';
import { createScopedLearningStore } from '../runtime/scoped_learning_loop.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-rum', secret: 'rumination-grounding-secret-0123456', scopes: ['read', 'write'] };

test('RUM-1 attention budget splits 4 lanes summing to 100 & rebalances on drift/contradictions', () => {
  assert.ok(COMMONSENSE_ANCHORS.length >= 6);
  const calm = buildAttentionBudget({ openDebts: [], contradictions: [], pendingCards: [] });
  assert.equal(calm.ok, true);
  assert.equal(calm.totalPct, 100);
  assert.equal(calm.mode, 'CALM_BALANCED');
  assert.equal(calm.lanes.length, 4);

  const alert = buildAttentionBudget({
    openDebts: [{ id: 'd1' }, { id: 'd2' }],
    contradictions: ['A_VS_B', 'C_VS_D'],
    baselineDrift: { drifted: true, driftScore: 0.5 },
    pendingCards: [{ ruleId: 'draft_1' }],
    activeQuery: 'UI 布局卡顿',
    scopedBoundary: 'ui_layout',
  });
  assert.equal(alert.totalPct, 100);
  assert.equal(alert.mode, 'DRIFT_ALERT_REBALANCED');
  assert.ok(alert.lanes.find((l) => l.id === 'guard_commonsense').sharePct > 20);
  assert.ok(alert.lanes.find((l) => l.id === 'open_horizon').sharePct > calm.lanes.find((l) => l.id === 'open_horizon').sharePct);
});

test('RUM-2 sleep-time rumination stages <=3 draft cards, approve promotes via Schema v1, dismiss archives', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rum-'));
  try {
    seedDefaultExperiencesIfEmpty({ dataDir: d, repoRoot: ROOT });
    const store = createRuminationStore(d);
    const r1 = store.ruminate({ repoRoot: ROOT, maxCards: 3 });
    assert.equal(r1.ok, true);
    assert.equal(r1.pendingCards.length, 3);
    assert.ok(r1.coverageRatio > 0 && r1.coverageRatio < 1);
    assert.equal(createScopedLearningStore(d).getState().rules.length, 26, 'ruminate must NOT auto-promote');

    const [first, second] = r1.pendingCards;
    const okApp = store.decide({ ruleId: first.ruleId, action: 'approve' });
    assert.equal(okApp.ok, true);
    assert.equal(okApp.action, 'approve');
    assert.equal(createScopedLearningStore(d).getState().rules.length, 27);

    const okDis = store.decide({ ruleId: second.ruleId, action: 'dismiss' });
    assert.equal(okDis.ok, true);
    assert.equal(okDis.action, 'dismiss');
    assert.equal(createScopedLearningStore(d).getState().rules.length, 27);

    const bad = store.decide({ ruleId: 'nonexistent', action: 'approve' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'CARD_NOT_FOUND');

    const pack = buildAiContextPack({
      query: 'UI 首屏太密而且右边缘遮挡弹窗',
      pid: 'rum-p',
      dataDir: d,
      repoRoot: ROOT,
      rootGoal: '平静可用主屏',
      taboos: ['不准砍旧功能'],
      contradictions: ['A_VS_B'],
    });
    assert.equal(pack.ok, true);
    assert.equal(pack.schema, 'newtype.ai_context_pack.v1');
    assert.equal(pack.attentionBudget.totalPct, 100);
    assert.ok(pack.commonsenseAnchors.length >= 6);
    assert.ok(pack.applicableLessons.length >= 1);
    assert.ok(pack.icebergSignpost);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('RUM-3 HTTP /api/ego/ruminate, /api/ego/draft/decide, /api/ego/attention-budget & /api/ego/context-pack', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-rum-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    await fetch(`${base}/api/ego/learning-seed`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const rum = await (await fetch(`${base}/api/ego/ruminate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxCards: 3 }),
    })).json();
    assert.equal(rum.ok, true);
    assert.equal(rum.pendingCards.length, 3);

    const dec = await (await fetch(`${base}/api/ego/draft/decide`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ruleId: rum.pendingCards[0].ruleId, action: 'dismiss' }),
    })).json();
    assert.equal(dec.ok, true);

    const bud = await (await fetch(`${base}/api/ego/attention-budget?projectId=rum-p&q=UI`)).json();
    assert.equal(bud.ok, true);
    assert.equal(bud.totalPct, 100);

    const ctx = await (await fetch(`${base}/api/ego/context-pack?projectId=rum-p&q=UI`)).json();
    assert.equal(ctx.ok, true);
    assert.equal(ctx.schema, 'newtype.ai_context_pack.v1');
    assert.ok(ctx.attentionBudget.totalPct === 100);
    assert.ok(ctx.commonsenseAnchors.length >= 6);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
