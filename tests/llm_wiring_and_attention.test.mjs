// RED test: Real LLM Upstream Wiring + LLM Attention Corrector (U-shaped anchoring, dedup, Context Rot guard)
// + Live HTTP Evidence-to-Skill Cascade Retraction (/api/self/evidence/retract)
// Preserves M11-1 invariant: when NO directive AND NO attention issues exist, raw request Buffer passes byte-exact!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { optimizeLlmAttention } from '../runtime/supervisor_brief.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-att', secret: 'llm-attention-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('LLM-ATT-1 anchors root goal + live steering at head & tail (U-shaped), deduplicates repeated context, caps bloat honestly', () => {
  const messages = [
    { role: 'system', content: 'Base system prompt' },
    { role: 'user', content: 'Noise turn 1' },
    { role: 'assistant', content: 'Repeated status check ok' },
    { role: 'assistant', content: 'Repeated status check ok' },
    { role: 'assistant', content: 'Repeated status check ok' },
    { role: 'user', content: 'Current concrete ask: fix 401 bug without rewriting' },
  ];
  const res = optimizeLlmAttention(messages, {
    rootGoal: 'Keep old modules intact; zero blind rewrite',
    directive: '【待执行纠偏指令】禁止删旧模块',
    taboos: ['blind_rewrite'],
    maxMessages: 6,
  });
  // Head anchor MUST carry rootGoal + directive + taboos
  assert.equal(res.messages[0].role, 'system');
  assert.ok(res.messages[0].content.includes('Keep old modules intact'));
  assert.ok(res.messages[0].content.includes('禁止删旧模块'));
  // Tail anchor MUST reinforce steering right next to the final user prompt (anti Lost-in-the-Middle!)
  const tailMsg = res.messages[res.messages.length - 1];
  assert.equal(tailMsg.role, 'system');
  assert.ok(tailMsg.content.includes('禁止删旧模块'));
  // Duplicates MUST be removed and reported honestly in report (zero silent drop!)
  assert.equal(res.report.dedupedCount, 2);
  assert.ok(res.report.anchoredHead && res.report.anchoredTail);
  assert.ok(res.report.droppedInfo.every((x) => x.reason === 'DUPLICATE_CONTENT' || x.reason === 'CONTEXT_BUDGET_CAP'));
});

test('LLM-STATUS-1 /api/llm/status reports real upstream readiness honestly (never fakes ready on 127.0.0.1:1)', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-llm-st-'));
  const up = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-model-v1' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'ok', receivedMessages: body.messages?.length || 0, choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const upUrl = `http://127.0.0.1:${up.address().port}`;

  // First test dead upstream -> honest reachable: false!
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const s1 = createV3Server({ facade: f1, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port: p1 } = await s1.start(0);
  try {
    const dead = await (await fetch(`http://127.0.0.1:${p1}/api/llm/status`)).json();
    assert.equal(dead.ok, true);
    assert.equal(dead.upstreamConfigured, false, '127.0.0.1:1 placeholder must NOT claim configured');
  } finally {
    await s1.stop({ drainTimeoutMs: 500 });
    f1.close();
  }

  // Now test real live upstream -> reachable: true & attention corrector live via /v1/chat/completions!
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const s2 = createV3Server({ facade: f2, upstream: upUrl, dataDir: d });
  const { port: p2 } = await s2.start(0);
  try {
    const live = await (await fetch(`http://127.0.0.1:${p2}/api/llm/status?probe=1`)).json();
    assert.equal(live.upstreamConfigured, true);
    assert.equal(live.reachable, true);
    assert.ok(live.models.includes('mock-model-v1'));
    // Add live steering correction -> attention report records U-shaped anchoring
    await fetch(`http://127.0.0.1:${p2}/api/steer/correct`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-att', kind: 'attitude', directive: '首尾锚定不跑偏', priority: 'high' }),
    });
    const chatRes = await (await fetch(`http://127.0.0.1:${p2}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': 'p-att' },
      body: JSON.stringify({
        model: 'mock-model-v1',
        messages: [
          { role: 'user', content: 'step 1' },
          { role: 'assistant', content: 'dup' },
          { role: 'assistant', content: 'dup' },
          { role: 'user', content: 'final ask' },
        ],
      }),
    })).json();
    assert.equal(chatRes.id, 'ok');
    const st2 = await (await fetch(`http://127.0.0.1:${p2}/api/llm/status?projectId=p-att`)).json();
    assert.equal(st2.lastAttentionReport.dedupedCount, 1);
    assert.equal(st2.lastAttentionReport.anchoredTail, true);
  } finally {
    await s2.stop({ drainTimeoutMs: 500 });
    f2.close();
    await new Promise((r) => up.close(r));
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
