// RED test: Transparent /v1/chat/completions proxy live steering injection & CoT reasoning capture.
// 1. When NO pending corrections exist -> request bytes pass through BYTE-EXACT (preserves M11-1 invariant!).
// 2. When pending corrections exist -> prepends system directive message while preserving tools & tool_choice verbatim.
// 3. Extracts reasoning_content from JSON and SSE responses into /api/steer/feed thoughts list automatically.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-ps', secret: 'proxy-steer-secret-0123456789abcdef', scopes: ['read', 'write'] };

test('PROXY-STEER-1 passthrough stays byte-exact without corrections; injects system directive & captures CoT when active', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-psteer-'));
  const seenUp = [];
  const up = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seenUp.push(raw);
      const parsed = JSON.parse(raw || '{}');
      if (parsed.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"reasoning_content":"先检查"}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"reasoning_content":"旧代码","tool_calls":[{"function":{"name":"read_file"}}]}}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'c-steer',
        choices: [{ message: { role: 'assistant', reasoning_content: '已收到纠偏，保留旧模块', content: 'ok' } }],
      }));
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const pid = 'p-live-steer';

    // 1. No pending corrections -> byte-exact passthrough
    const raw1 = JSON.stringify({
      model: 'm1',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [{ type: 'function', function: { name: 'read_file' } }],
      tool_choice: 'auto',
    });
    const r1 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': pid }, body: raw1,
    });
    assert.equal(r1.status, 200);
    assert.equal(seenUp[0], raw1, 'zero pending corrections must remain byte-exact');

    // 2. Add a live steering correction
    const corr = await (await fetch(`${base}/api/steer/correct`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: pid, kind: 'attitude', directive: '严禁盲目重写，先读源码', taboo: 'blind_rewrite', priority: 'high',
      }),
    })).json();
    assert.equal(corr.ok, true);

    // 3. Next JSON request gets system directive prepended while preserving tools/tool_choice verbatim
    const r2 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': pid }, body: raw1,
    });
    assert.equal(r2.status, 200);
    const sent2 = JSON.parse(seenUp[1]);
    assert.equal(sent2.messages[0].role, 'system');
    assert.ok(sent2.messages[0].content.includes('严禁盲目重写，先读源码'));
    assert.ok(sent2.messages[0].content.includes('blind_rewrite'));
    assert.deepEqual(sent2.tools, [{ type: 'function', function: { name: 'read_file' } }]);
    assert.equal(sent2.tool_choice, 'auto');

    // 4. Next SSE request also gets injected directive & reasoning_content captured into /api/steer/feed
    const rawSse = JSON.stringify({ model: 'm1', stream: true, messages: [{ role: 'user', content: 'stream check' }] });
    const r3 = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nt-project': pid }, body: rawSse,
    });
    assert.equal(r3.status, 200);
    await r3.text();
    const sent3 = JSON.parse(seenUp[2]);
    assert.equal(sent3.messages[0].role, 'system');
    assert.ok(sent3.messages[0].content.includes('严禁盲目重写，先读源码'));

    const feed = await (await fetch(`${base}/api/steer/feed?projectId=${pid}`)).json();
    assert.ok(feed.thoughts.some((t) => t.reasoningText.includes('已收到纠偏，保留旧模块')),
      'JSON reasoning_content must auto-capture into steer feed');
    assert.ok(feed.thoughts.some((t) => t.reasoningText.includes('先检查旧代码')),
      'SSE reasoning_content must auto-capture into steer feed');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    await new Promise((r) => up.close(r));
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
