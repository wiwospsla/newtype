// RED test: Externalized Live CoT & Real-Time Steering/Correction Queue (anti-black-box)
// Exposes what the AI is planning/reasoning, lets humans inject live attitude/direction corrections
// that persist in SQLite and are deterministically consumed & reflected in the AI-facing proxy/hook context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-steer', secret: 'steering-live-cot-secret-0123456789', scopes: ['read', 'write'] };

test('STEER-COT externalizes live AI thoughts/plans and injects persisted real-time attitude/direction corrections', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-steer-'));
  const boot = async () => {
    const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
    const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
    const { port } = await srv.start(0);
    return { facade, srv, base: `http://127.0.0.1:${port}` };
  };

  let ctx = await boot();
  try {
    // 1. AI posts an externalized CoT snapshot (plan, assumptions, attitude, nextSteps)
    const pub = await (await fetch(`${ctx.base}/api/steer/thought`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-steer',
        mode: 'EXPLORE',
        summary: '准备重写整个调度模块',
        assumptions: ['旧代码无法复用'],
        nextSteps: ['删除旧模块', '重写新文件'],
        attitude: 'fast_rewrite',
      }),
    })).json();
    assert.equal(pub.ok, true);
    assert.ok(pub.thoughtId);

    // 2. Human injects a real-time steering correction (attitude/taboo/redirect)
    const corr = await (await fetch(`${ctx.base}/api/steer/correct`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-steer',
        thoughtId: pub.thoughtId,
        kind: 'attitude_and_scope',
        directive: '禁止删除旧模块，先读原代码做最小外科手术修改',
        taboo: 'blind_rewrite',
        priority: 'high',
      }),
    })).json();
    assert.equal(corr.ok, true);
    assert.equal(corr.correction.status, 'pending');

    // 3. Cold restart verifies both CoT timeline and pending correction survive restart
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    ctx = await boot();

    const feed = await (await fetch(`${ctx.base}/api/steer/feed?projectId=p-steer`)).json();
    assert.equal(feed.ok, true);
    assert.equal(feed.thoughts.length, 1);
    assert.equal(feed.thoughts[0].summary, '准备重写整个调度模块');
    assert.equal(feed.pendingCorrections.length, 1);
    assert.equal(feed.pendingCorrections[0].taboo, 'blind_rewrite');
    assert.ok(feed.compiledPromptDirective.includes('禁止删除旧模块'));

    // 4. AI explicitly acknowledges/applies the correction (records receipt, moves pending -> applied)
    const ack = await (await fetch(`${ctx.base}/api/steer/ack`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-steer',
        correctionId: corr.correction.id,
        evidence: 'switched to targeted edit on runtime/legitimacy.mjs',
      }),
    })).json();
    assert.equal(ack.ok, true);
    assert.equal(ack.correction.status, 'applied');

    const feed2 = await (await fetch(`${ctx.base}/api/steer/feed?projectId=p-steer`)).json();
    assert.equal(feed2.pendingCorrections.length, 0);
    assert.equal(feed2.appliedCorrections.length, 1);

    // 5. Reject empty directive or duplicate ack (fail closed!)
    const badCorr = await fetch(`${ctx.base}/api/steer/correct`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-steer', directive: '' }),
    });
    assert.equal(badCorr.status, 400);

    const dupAck = await fetch(`${ctx.base}/api/steer/ack`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-steer', correctionId: corr.correction.id, evidence: 'replay' }),
    });
    assert.equal(dupAck.status, 409);
  } finally {
    await ctx.srv.stop({ drainTimeoutMs: 500 });
    ctx.facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('STEER-PROXY extracts reasoning_content from OpenAI-style responses and records steering directive headers', async () => {
  const { extractReasoningFromJson, extractReasoningFromSse } = await import('../runtime/metronome.mjs');
  const rawJson = JSON.stringify({
    choices: [{ message: { role: 'assistant', reasoning_content: '先查原文件再下结论', content: 'ok' } }],
  });
  assert.equal(extractReasoningFromJson(rawJson), '先查原文件再下结论');

  const rawSse = [
    'data: {"choices":[{"delta":{"reasoning_content":"先查"}}]}',
    'data: {"choices":[{"delta":{"reasoning_content":"原文件"}}]}',
    'data: [DONE]',
  ].join('\n');
  assert.equal(extractReasoningFromSse(rawSse), '先查原文件');
});
