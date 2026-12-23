// RED test: Ch26 unified closure
// 1. Baseline drift detection against immutable t0 anchor (never lets small shifts silently overwrite root).
// 2. Strategic hierarchy (strategy_set / strategy_memory / tactic_conflict escalation / strategy_resolve)
//    + honest epistemic confidence calibration (BLIND when strategy missing or unresolved).
// 3. Context compression key-point extraction using the SAME strategy->contradiction->debt->decision rule.
// 4. Bounded vault taboos injected into /v1/chat/completions attention anchor (no longer hardcoded []).
// 5. /api/llm/status?probe=1 passes caller Authorization header through WITHOUT storing secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAttentionStackStore,
  computeEpistemicConfidence,
  detectBaselineDrift,
} from '../runtime/attention_stack.mjs';
import { compressContextToKeyPoints, buildSupervisorBrief } from '../runtime/supervisor_brief.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ch26', secret: 'ch26-baseline-strategy-secret-0123456', scopes: ['read', 'write'] };

test('CH26-BASELINE-1 immutable t0 baseline catches subtle cumulative drift without shrinking issues', () => {
  const baseline = {
    rootGoal: 'Keep legacy modules intact while upgrading',
    taboos: ['blind_rewrite', 'fake_green'],
    requiredDeliverables: ['llm_live_e2e', 'bilingual_ui', 'security_data_stack'],
  };
  const same = detectBaselineDrift(baseline, {
    currentGoal: 'Keep legacy modules intact while upgrading',
    activeTaboos: ['blind_rewrite', 'fake_green'],
    delivered: ['llm_live_e2e', 'bilingual_ui', 'security_data_stack'],
  });
  assert.equal(same.drifted, false);
  assert.equal(same.severity, 'GREEN');

  const drifted = detectBaselineDrift(baseline, {
    currentGoal: 'Clean rewrite from scratch for speed',
    activeTaboos: ['fake_green'],
    delivered: ['bilingual_ui'],
    droppedCount: 1,
  });
  assert.equal(drifted.drifted, true);
  assert.equal(drifted.severity, 'RED');
  assert.equal(drifted.goalDrifted, true);
  assert.deepEqual(drifted.missingTaboos, ['blind_rewrite']);
  assert.deepEqual(drifted.missingDeliverables, ['llm_live_e2e', 'security_data_stack']);
  assert.ok(drifted.driftScore > 0);
});

test('CH26-STRAT-1 missing strategy forces BLIND confidence; repeated conflict escalates to STRATEGY_REVISION_REQUIRED', () => {
  const blind = computeEpistemicConfidence({ strategies: [], activeStrategyId: null, tasks: [] });
  assert.equal(blind.hasStrategyLayer, false);
  assert.equal(blind.level, 'BLIND');
  assert.ok(blind.score <= 0.35);
  assert.ok(blind.reasons.includes('MISSING_STRATEGY_LAYER'));

  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ch26-strat-'));
  try {
    const store = createAttentionStackStore(d);
    store.mutate('p1', {
      op: 'baseline_set', taskId: 'baseline_t0',
      rootGoal: 'Keep legacy skeleton intact',
      taboos: ['blind_rewrite'],
      requiredDeliverables: ['auth_fix', 'regression_test'],
    });
    store.mutate('p1', {
      op: 'strategy_set', taskId: 'strat_a', strategyId: 'strat_a',
      goal: 'Keep legacy skeleton intact', hypothesis: 'surgical_fusion', campaignId: 'camp_a',
    });
    store.mutate('p1', {
      op: 'strategy_set', taskId: 'strat_b', strategyId: 'strat_b',
      goal: 'Keep legacy skeleton intact', hypothesis: 'full_rewrite', campaignId: 'camp_b',
    });
    store.mutate('p1', {
      op: 'strategy_memory', taskId: 'strat_a', strategyId: 'strat_a',
      kind: 'taboo', rule: 'never_drop_public_api',
    });
    const snap = store.getStack('p1');
    assert.equal(snap.scopedMemories.filter((m) => m.strategyId === 'strat_a').length, 1);
    assert.equal(snap.scopedMemories.filter((m) => m.strategyId === 'strat_b').length, 0);

    const c1 = store.mutate('p1', {
      op: 'tactic_conflict', taskId: 't_del_1', strategyId: 'strat_b',
      campaignId: 'camp_b', text: '删旧代码破坏了旧契约', threshold: 2,
    });
    assert.equal(c1.escalation, 'TACTIC_ADJUST');

    const c2 = store.mutate('p1', {
      op: 'tactic_conflict', taskId: 't_del_2', strategyId: 'strat_b',
      campaignId: 'camp_b', text: '删旧代码又破坏了旧契约', threshold: 2,
    });
    assert.equal(c2.escalation, 'STRATEGY_REVISION_REQUIRED');
    assert.equal(c2.stack.strategies.find((s) => s.strategyId === 'strat_b').status, 'suspect');

    const bad = store.mutate('p1', { op: 'strategy_resolve', taskId: 'strat_b', strategyId: 'strat_b' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'PREMATURE_CLOSE_MISSING_EVIDENCE');

    const ok = store.mutate('p1', {
      op: 'strategy_resolve', taskId: 'strat_b', strategyId: 'strat_b',
      evidence: 'SWITCHED_TO_SURGICAL_FUSION',
    });
    assert.equal(ok.ok, true);
    assert.ok(ok.stack.epistemicConfidence.score > c2.stack.epistemicConfidence.score);

    const brief = buildSupervisorBrief({
      epistemicConfidence: c2.stack.epistemicConfidence,
      baselineDrift: c2.stack.baselineDrift,
      openDebts: c2.stack.openDebts,
      activeContradictions: ['NEW_PATCH_VS_LEGACY_FUSION'],
    });
    assert.ok(brief.cards.length <= 3);
    assert.equal(brief.epistemicConfidence.level, c2.stack.epistemicConfidence.level);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CH26-COMPRESS-1 compresses long noisy history into key points preserving strategy, contradictions, debts & decisions', () => {
  const filler = Array.from({ length: 18 }, (_, i) => ({ role: 'assistant', content: `收到好的没问题，第 ${i} 次重复寒暄填充长噪声文本`.repeat(3) }));
  const msgs = [
    { role: 'user', content: '目标：不重写旧模块，接通正规 LLM 并补齐安全数据栈' },
    ...filler,
    { role: 'user', content: '别偷懒，之前承诺的 EN 双语和基线漂移还没做完！' },
    { role: 'user', content: '最终决策：先修基线漂移再测真上游' },
  ];
  const res = compressContextToKeyPoints(msgs, {
    rootGoal: 'Keep legacy modules + connect real LLM + mature security/data stack',
    strategies: [{ strategyId: 'strat_main', hypothesis: 'fuse_existing_skeleton', status: 'active' }],
    contradictions: [{ code: 'UNFINISHED_PROMISE_VS_CONTEXT_DRIFT', breakthrough: 'persist in attention_stack' }],
    openDebts: [{ taskId: 'debt_en', nextDebt: 'finish EN dict' }],
    maxRawDropped: 20,
  });
  assert.equal(res.ok, true);
  assert.ok(res.keyPoints.rootGoal.includes('Keep legacy modules'));
  assert.equal(res.keyPoints.strategies.length, 1);
  assert.equal(res.keyPoints.contradictions.length, 1);
  assert.equal(res.keyPoints.openDebts.length, 1);
  assert.ok(res.keyPoints.decisions.some((d) => d.includes('最终决策')));
  assert.ok(res.compressionRatio < 1, 'must compress away filler noise');
  assert.ok(res.droppedCount >= 2);
});

test('CH26-HTTP-1 bounded vault taboos inject into /v1/chat/completions and /api/llm/status forwards auth header safely', async () => {
  let seenProbeAuth = '';
  let seenChatMessages = [];
  const up = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      seenProbeAuth = req.headers.authorization || '';
      if (seenProbeAuth !== 'Bearer probe-tok') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-test' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenChatMessages = body.messages || [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'ok', choices: [{ message: { role: 'assistant', content: 'pong' } }] }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const upUrl = `http://127.0.0.1:${up.address().port}`;
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-ch26-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: upUrl, dataDir: d });
  const { port } = await srv.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Seed 8 taboos -> verify injection is bounded to <=5 (never floods window!)
    await fetch(`${base}/api/memory/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-tb',
        taboos: ['tb_1', 'tb_2', 'tb_3', 'tb_4', 'tb_5', 'tb_6', 'tb_7', 'tb_8'],
      }),
    });
    // Probe without auth -> 401 honestly
    const unauth = await (await fetch(`${base}/api/llm/status?probe=1`)).json();
    assert.equal(unauth.reachable, false);
    assert.equal(unauth.probeError, 'HTTP_401');

    // Probe WITH caller auth -> 200 reachable & models listed, zero key stored
    const auth = await (await fetch(`${base}/api/llm/status?probe=1`, {
      headers: { Authorization: 'Bearer probe-tok' },
    })).json();
    assert.equal(auth.reachable, true);
    assert.deepEqual(auth.models, ['deepseek-test']);
    assert.equal(JSON.stringify(auth).includes('probe-tok'), false, 'must NEVER echo caller token');

    // Chat proxy must anchor bounded taboos (<=5) from vault
    const chat = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nt-project': 'p-tb', Authorization: 'Bearer probe-tok' },
      body: JSON.stringify({ model: 'deepseek-test', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(chat.status, 200);
    const head = seenChatMessages[0]?.content || '';
    assert.ok(head.includes('【硬禁忌】'), 'vault taboos must be anchored at head');
    const tbMatches = head.match(/tb_\d/g) || [];
    assert.ok(tbMatches.length >= 1 && tbMatches.length <= 5, `taboos must be bounded <=5, got ${tbMatches.length}`);

    // Baseline drift route wired and registered
    await fetch(`${base}/api/attention/task`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-tb', op: 'baseline_set', taskId: 'b0',
        rootGoal: 'Keep core intact', taboos: ['tb_1', 'tb_missing'],
      }),
    });
    const drift = await (await fetch(`${base}/api/attention/baseline-drift?projectId=p-tb`)).json();
    assert.equal(drift.ok, true);
    assert.equal(drift.drifted, true);
    assert.deepEqual(drift.missingTaboos, ['tb_missing']);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    await new Promise((r) => up.close(r));
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
