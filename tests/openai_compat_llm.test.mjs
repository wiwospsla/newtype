import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createOpenAICompatCallFn, stripJsonCodeFence, parseModelJson } from '../src/openai_compat_llm.mjs';
import { createMiniFramework } from '../src/mini_framework.mjs';

/**
 * 起一个本地临时 mock server（监听 127.0.0.1:0，系统自动分配空闲端口），
 * 零外部网络依赖，测完立刻关闭，不留后台进程。
 */
function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyRaw = Buffer.concat(chunks).toString('utf8');
        let parsedBody = null;
        try {
          parsedBody = JSON.parse(bodyRaw);
        } catch {
          parsedBody = null;
        }
        handler(req, res, { bodyRaw, parsedBody });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/v1` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('stripJsonCodeFence: 剥离 ```json 包裹和裸 JSON 两种情况', () => {
  assert.equal(stripJsonCodeFence('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripJsonCodeFence('```\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripJsonCodeFence('{"a":1}'), '{"a":1}');
  assert.equal(stripJsonCodeFence('前面废话 {"a":1} 后面废话'), '{"a":1}');
});

test('parseModelJson: 合法 JSON 正常解析，非 JSON 明确报错不吞异常', () => {
  assert.deepEqual(parseModelJson('```json\n{"x":2}\n```'), { x: 2 });
  assert.throws(() => parseModelJson('这是一段乱码，不是JSON'), /不是合法 JSON/);
});

test('测试1：请求带正确 Authorization/model/messages(含 systemDirective)，正确解析 ```json 包裹返回，配合 createMiniFramework().run() 全程跑通', async (t) => {
  const sb = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-compat-'));
  t.after(() => fs.rmSync(sb, { recursive: true, force: true }));

  const boardPath = path.join(sb, '黑板.md');
  fs.writeFileSync(boardPath, '# 黑板\n## 1. 用户原话\n- 测试锚点原文\n', 'utf8');

  let capturedReq = null;

  const { server, baseUrl } = await startMockServer((req, res, { parsedBody }) => {
    capturedReq = { headers: req.headers, body: parsedBody };
    const replyObj = {
      replyText: '已按你的定制规则核对黑板原文',
      claims: [{ claim: '有锚点', evidenceFile: boardPath, evidenceQuote: '测试锚点原文' }],
    };
    const payload = {
      id: 'mock-1',
      choices: [
        {
          message: {
            role: 'assistant',
            content: '```json\n' + JSON.stringify(replyObj) + '\n```',
          },
        },
      ],
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  t.after(() => closeServer(server));

  const callFn = createOpenAICompatCallFn({
    baseUrl,
    apiKey: 'sk-test-123',
    model: 'deepseek-chat',
  });

  const fw = createMiniFramework({ rootDir: sb });
  // 新手自然语言定制规则，必须原样出现在发给模型的 systemDirective 里
  fw.customize('平时别用表格，除了对比优缺点时可以用表格');

  const result = await fw.run({
    modelId: 'deepseek-chat',
    userMessage: '帮我核对一下黑板',
    callFn,
  });

  // 1. 全程跑通，没被玻璃盒拦截
  assert.equal(result.blocked, false);
  assert.equal(result.llmOutput.replyText, '已按你的定制规则核对黑板原文');
  assert.equal(result.verifiedClaims.length, 1);

  // 2. HTTP 请求头：Authorization: Bearer ...
  assert.ok(capturedReq, '应该真的发出了 HTTP 请求');
  assert.equal(capturedReq.headers.authorization, 'Bearer sk-test-123');

  // 3. 请求体：model 字段
  assert.equal(capturedReq.body.model, 'deepseek-chat');

  // 4. 请求体：messages 数组，system 消息里包含新手定制规则 systemDirective 原文
  assert.ok(Array.isArray(capturedReq.body.messages));
  const systemMsg = capturedReq.body.messages.find((m) => m.role === 'system');
  const userMsg = capturedReq.body.messages.find((m) => m.role === 'user');
  assert.ok(systemMsg, '必须有 system 消息');
  assert.ok(userMsg, '必须有 user 消息');
  assert.match(systemMsg.content, /平时别用表格，除了对比优缺点时可以用表格/);
  assert.equal(userMsg.content, '帮我核对一下黑板');
});

test('测试2：上游返回 500 明确报错不吞异常', async (t) => {
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('internal server error');
  });
  t.after(() => closeServer(server));

  const callFn = createOpenAICompatCallFn({
    baseUrl,
    apiKey: 'sk-test-123',
    model: 'deepseek-chat',
  });

  await assert.rejects(
    () => callFn({ userMessage: '你好', systemDirective: '' }),
    /上游接口返回错误状态 500/
  );
});

test('测试2：上游返回非 JSON 乱码明确报错不吞异常', async (t) => {
  const { server, baseUrl } = await startMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('这不是JSON也不是OpenAI协议格式的乱码###%%%');
  });
  t.after(() => closeServer(server));

  const callFn = createOpenAICompatCallFn({
    baseUrl,
    apiKey: 'sk-test-123',
    model: 'deepseek-chat',
  });

  await assert.rejects(
    () => callFn({ userMessage: '你好', systemDirective: '' }),
    /不是合法 JSON/
  );
});

test('测试2：上游 HTTP 200 但 content 本身是乱码（非 JSON）明确报错不吞异常', async (t) => {
  const { server, baseUrl } = await startMockServer((req, res) => {
    const payload = {
      choices: [{ message: { role: 'assistant', content: '我随便说点人话，不是JSON，哈哈哈' } }],
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  t.after(() => closeServer(server));

  const callFn = createOpenAICompatCallFn({
    baseUrl,
    apiKey: 'sk-test-123',
    model: 'deepseek-chat',
  });

  await assert.rejects(
    () => callFn({ userMessage: '你好', systemDirective: '' }),
    /openai_compat_llm.*不是合法 JSON/
  );
});
