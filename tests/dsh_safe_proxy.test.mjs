import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createSafeProxy } from '../dsh_safe_proxy.mjs';

/* 假上游：同时支持 SSE 流式（stream:true）与普通 JSON，并记录收到的每个请求 */
function startUpstream() {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      received.push({ method: req.method, url: req.url, headers: req.headers, body, raw });

      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model' }] }));
        return;
      }
      if (body && body.model === 'boom') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7', 'x-upstream': 'fake' });
        res.end(JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit_error' } }));
        return;
      }
      if (body && body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-upstream': 'fake' });
        const events = [
          { id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '你' }, finish_reason: null }] },
          { id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '好' }, finish_reason: null }] },
          { id: 'chatcmpl-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ];
        let i = 0;
        const tick = () => {
          if (i < events.length) {
            res.write(`data: ${JSON.stringify(events[i])}\n\n`);
            i++;
            setTimeout(tick, 10); // 刻意分块，验证代理没有缓冲合并
          } else {
            res.write('data: [DONE]\n\n');
            res.end();
          }
        };
        tick();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'chatcmpl-json', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '收到' }, finish_reason: 'stop' }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, received }));
  });
}

function request(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (payload) headers['content-length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, chunks, text: Buffer.concat(chunks).toString('utf8') })
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(payload || undefined);
  });
}

async function boot(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-safe-proxy-'));
  const up = await startUpstream();
  const proxy = createSafeProxy({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await proxy.start();
  t.after(async () => {
    await proxy.stop();
    await new Promise((r) => up.server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { dataDir, up, proxy, port, lessonPath: path.join(dataDir, 'scold_lessons.json') };
}

test('测试1：SSE 流式原样透传不崩 —— 逐块收到完整 data: 块 + data: [DONE]，无截断无格式损坏', async (t) => {
  const { up, port } = await boot(t);
  const res = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: true,
    messages: [{ role: 'user', content: '你好' }],
  });

  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  assert.equal(res.headers['x-upstream'], 'fake'); // 上游自定义 header 也透传
  assert.ok(res.chunks.length >= 2, `应逐块到达，实际块数 ${res.chunks.length}`); // 没有被缓冲成大块

  const events = res.text.split('\n\n').filter((s) => s.trim());
  assert.equal(events.at(-1), 'data: [DONE]');
  const datas = events.slice(0, -1).map((e) => {
    assert.ok(e.startsWith('data: '), `SSE 格式损坏: ${JSON.stringify(e)}`);
    return JSON.parse(e.slice(6)); // 每个块都是完整合法 JSON
  });
  assert.equal(datas.length, 3);
  assert.equal(datas[2].choices[0].finish_reason, 'stop');
  const streamed = datas.map((d) => d.choices[0].delta.content || '').join('');
  assert.equal(streamed, '你好'); // 内容零丢失

  // 上游收到的请求体 stream: true 未被代理改动
  assert.equal(up.received.length, 1);
  assert.equal(up.received[0].body.stream, true);
  assert.equal(up.received[0].url, '/v1/chat/completions'); // /v1 前缀没被拼成 /v1/v1
});

test('测试2：骂一句立刻长记性 —— 第1轮写入错题本，第2轮普通问题被强制注入 system 顶在最前面', async (t) => {
  const { up, port, proxy, lessonPath } = await boot(t);

  // 第 1 轮：DSH 真实数组块格式
  const scold = '别再跳过搜索直接瞎写代码了，记不住吗！';
  const r1 = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: false,
    messages: [
      { role: 'system', content: '你是助手' },
      { role: 'user', content: [{ type: 'text', text: scold }] },
    ],
  });
  assert.equal(r1.status, 200);
  assert.equal(JSON.parse(r1.text).choices[0].message.content, '收到');

  // a) 代理立刻写入 scold_lessons.json
  assert.ok(fs.existsSync(lessonPath), '错题本文件应立即生成');
  const lessons = JSON.parse(fs.readFileSync(lessonPath, 'utf8'));
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].userScold, scold);
  assert.equal(lessons[0].triggeredRule, '别再');
  assert.ok(lessons[0].id && lessons[0].ts);
  assert.equal(proxy.getLessons().length, 1);

  // 第 2 轮：普通问题
  const r2 = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: false,
    messages: [
      { role: 'system', content: '你是助手' },
      { role: 'user', content: '帮我查一下配置' },
    ],
  });
  assert.equal(r2.status, 200);

  // b) 上游收到的 system 里确实带着被骂的那条教训
  const sent = up.received.at(-1).body;
  const sys = sent.messages[0];
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /外置错题本/);
  assert.match(sys.content, /用户曾为此骂过你，严禁重犯/);
  assert.match(sys.content, /别再跳过搜索直接瞎写代码了，记不住吗！/);
  assert.match(sys.content, /没缺口不动/);
  assert.ok(sys.content.indexOf('你是助手') === 0, '应追加在原 system 末尾，不覆盖原提示词');
  // 用户消息原样不动
  assert.deepEqual(sent.messages.at(-1), { role: 'user', content: '帮我查一下配置' });
  // 注入了错题本但用户没说骂句，第二轮不该新增条目
  assert.equal(JSON.parse(fs.readFileSync(lessonPath, 'utf8')).length, 1);
});

test('测试3：Fail-Open 绝不搞崩对话 —— 错题本被写坏成非法乱码，请求依然 200 拿到上游回复', async (t) => {
  const { port, lessonPath } = await boot(t);
  fs.writeFileSync(lessonPath, '{{{ 这不是 JSON ::: [乱码] \u0000 <<< 坏掉了', 'utf8');

  const res = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: false,
    messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '别乱改我的代码，帮我跑测试' }], // 同时踩中写入路径
  });

  assert.equal(res.status, 200, '代理自身故障不得影响对话');
  const reply = JSON.parse(res.text);
  assert.equal(reply.object, 'chat.completion');
  assert.equal(reply.choices[0].message.content, '收到');

  // 流式同样不能崩
  const streamRes = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: true,
    messages: [{ role: 'user', content: '继续说' }],
  });
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.text.split('\n\n').filter(Boolean).at(-1), 'data: [DONE]');
});

test('测试5：上游非 200（429 + retry-after）状态码与 headers 原样透传，代理不改不吞', async (t) => {
  const { port } = await boot(t);
  const res = await request(port, 'POST', '/v1/chat/completions', {
    model: 'boom',
    stream: false,
    messages: [{ role: 'user', content: '再试一次' }],
  });
  assert.equal(res.status, 429); // 状态码原样
  assert.equal(res.headers['retry-after'], '7'); // 上游 header 原样
  assert.equal(res.headers['x-upstream'], 'fake');
  assert.equal(JSON.parse(res.text).error.type, 'rate_limit_error'); // 错误体一字不改
});

test('测试4：GET /health 返回 { ok, upstream, lessonsCount }；GET /v1/models 原样透明转发', async (t) => {
  const { up, port, lessonPath } = await boot(t);

  const health = await request(port, 'GET', '/health');
  assert.equal(health.status, 200);
  const h = JSON.parse(health.text);
  assert.equal(h.ok, true);
  assert.match(h.upstream, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.equal(h.lessonsCount, 0);

  const models = await request(port, 'GET', '/v1/models');
  assert.equal(models.status, 200);
  assert.equal(JSON.parse(models.text).data[0].id, 'fake-model');
  assert.equal(up.received.at(-1).method, 'GET');
  assert.equal(up.received.at(-1).url, '/v1/models');

  // 有错题本时 health 的 lessonsCount 跟着涨
  fs.writeFileSync(lessonPath, JSON.stringify([{ id: 'x', ts: 't', userScold: 'a', triggeredRule: '别' }]), 'utf8');
  const health2 = await request(port, 'GET', '/health');
  assert.equal(JSON.parse(health2.text).lessonsCount, 1);
});

test('测试6：协议级物理锁死不跳过搜索 —— 首轮强设 tool_choice 指向 web_search，工具返回后自动放行正常回答', async (t) => {
  const { up, port } = await boot(t);
  const tools = [{ type: 'function', function: { name: 'web_search', parameters: { type: 'object' } } }];

  // 1) 用户问“搜索一下类似开源项目”，且尚未调用工具 -> 代理强行把 tool_choice 锁死到 web_search
  const r1 = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: false,
    tools,
    messages: [{ role: 'user', content: '帮我搜索成熟开源项目' }],
  });
  assert.equal(r1.status, 200);
  const sent1 = up.received.at(-1).body;
  assert.deepEqual(sent1.tool_choice, { type: 'function', function: { name: 'web_search' } });

  // 2) 工具已经返回 role: 'tool' 结果 -> 代理自动松开 tool_choice，允许模型正常回答（不死循环）
  const r2 = await request(port, 'POST', '/v1/chat/completions', {
    model: 'fake-model',
    stream: false,
    tools,
    messages: [
      { role: 'user', content: '帮我搜索成熟开源项目' },
      { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '搜到 LiteLLM 和 Portkey' },
    ],
  });
  assert.equal(r2.status, 200);
  const sent2 = up.received.at(-1).body;
  assert.equal(sent2.tool_choice, undefined);
});
