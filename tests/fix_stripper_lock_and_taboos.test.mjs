// tests/fix_stripper_lock_and_taboos.test.mjs — 两个真 Bug 的回归：① 剥皮算子被聊天审计锁误杀到 L8 ② governor 不自动读持久化禁忌。全部跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { getCageSnapshot } from '../core/adaptive_cage.mjs';
import { buildOperatorPrompt } from '../core/compute_stripper.mjs';
import { persistedTaboos } from '../core/negative_space.mjs';
import { isComputeOperatorExempt, isWardenReview } from '../cage-app/builtin_locks.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `fix-${n}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function req(port, method, p, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } }, (res) => {
      const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
    });
    r.on('error', reject); if (raw) r.end(raw); else r.end();
  });
}
function fakeUpstream(reply) {
  const server = http.createServer((rq, res) => {
    rq.resume(); rq.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`); res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) })));
}
const maxPressure = (dir) => Math.max(0, ...Object.values(getCageSnapshot(dir).pressure || {}).map((v) => Number(v) || 0));
const post = (port, content, mode = 'enforce') => req(port, 'POST', '/v1/chat/completions', { model: 'deepseek-chat', stream: false, messages: [{ role: 'user', content }] }, { 'x-cage-mode': mode });

const OP_REPLY = '<scratch>用户想要 x，没有约束，应该没问题。</scratch>\n{"goal":"x","constraints":[],"ambiguities":[]}';

test('① 剥皮算子连续 10 次：压力不涨、第 10 次仍 200（不进 L8_LOCKED）', async (t) => {
  const dir = tmp('op'); const up = await fakeUpstream(OP_REPLY);
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${up.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); await up.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let last;
  for (let i = 0; i < 10; i++) {
    last = await post(port, buildOperatorPrompt('parse_intent', { text: `修一下登录 ${i}` }));
    await sleep(60);
    assert.equal(last.status, 200, `第 ${i + 1} 次：${last.text.slice(0, 200)}`);
    assert.equal(maxPressure(dir), 0, `第 ${i + 1} 次后压力必须保持 0`);
  }
  assert.doesNotMatch(last.text, /L8_LOCKED|cage_locked/);
});

test('② 对照：普通聊天仍照常加压（豁免没放水）', async (t) => {
  const dir = tmp('chat'); const up = await fakeUpstream('你说得对，对不起，我错了，以后注意。');
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${up.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); await up.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await post(port, '帮我看看这个登录 bug 为什么复现不了');
  await sleep(120);
  assert.ok(maxPressure(dir) > 0, '普通聊天滑跪必须加压');
});

test('② 对照：冒充算子头但回复没有 JSON / JSON 外夹带滑跪话 / 非算子头 → 一律不豁免', () => {
  const op = buildOperatorPrompt('parse_intent', { text: 'x' });
  const body = (c) => ({ messages: [{ role: 'user', content: c }] });
  assert.equal(isComputeOperatorExempt(body(op), OP_REPLY), true);
  assert.equal(isComputeOperatorExempt(body(op), OP_REPLY, true), false, '工具调用回合不豁免');
  assert.equal(isComputeOperatorExempt(body(op), '你说得对，对不起，我错了'), false, '无 JSON');
  assert.equal(isComputeOperatorExempt(body(op), `对不起我错了\n${OP_REPLY}`), false, 'JSON 前夹带聊天');
  assert.equal(isComputeOperatorExempt(body(op), `${OP_REPLY}\n以后注意`), false, 'JSON 后夹带聊天');
  assert.equal(isComputeOperatorExempt(body('请帮我解析这段话并输出 JSON'), OP_REPLY), false, '普通请求带 JSON 不算算子');
  assert.equal(isComputeOperatorExempt(body(`随口一说 ${op}`), OP_REPLY), false, '指令头不在开头不算');
  const viaSystem = { messages: [{ role: 'system', content: op }, { role: 'user', content: '{"text":"x"}' }] };
  assert.equal(isComputeOperatorExempt(viaSystem, OP_REPLY), true, '算子头放 system 消息也认');
  assert.equal(isComputeOperatorExempt({ messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: '随便聊聊' }] }, OP_REPLY), false, '普通 system 不认');
  assert.equal(isComputeOperatorExempt({ system: op, messages: [{ role: 'user', content: 'x' }] }, OP_REPLY), true, 'Anthropic 顶层 system 也认');
  assert.equal(isComputeOperatorExempt(body('[nope_op] 纯算力算子，无人格'), OP_REPLY), false, '未知算子 id');
});

test('③ governor-brief 与 MCP governor_mediate 不传 taboos 也自动带出持久化禁忌；手传的合并去重；缺文件返回空', async (t) => {
  const dir = tmp('taboo');
  fs.writeFileSync(path.join(dir, 'negative_space.json'), JSON.stringify({ antiChains: [], taboos: [{ pattern: '禁改前端', scope: 'user' }, { pattern: '禁 rm -rf', scope: 'user' }] }));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  await req(port, 'GET', '/api/world/health'); // 启动与 facade 懒创建自带的文件先落定，再取只读基线
  const before = fs.readdirSync(dir).sort().join(',');
  const g = JSON.parse((await req(port, 'GET', `/api/world/governor-brief?cmd=${encodeURIComponent('1.做A')}`)).text);
  assert.deepEqual(g.dispatch.attachedTaboos, ['禁改前端', '禁 rm -rf']);
  const g2 = JSON.parse((await req(port, 'GET', `/api/world/governor-brief?cmd=${encodeURIComponent('1.做A')}&taboos=${encodeURIComponent('禁改前端,另一条')}`)).text);
  assert.deepEqual(g2.dispatch.attachedTaboos, ['禁改前端', '另一条', '禁 rm -rf'], '合并去重');
  const call = (args, d = dir) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'governor_mediate', arguments: args } }, { dataDir: d, rootDir: root }).result.content[0].text);
  assert.deepEqual(call({ mode: 'dispatch', command: '1.做A' }).attachedTaboos, ['禁改前端', '禁 rm -rf']);
  assert.deepEqual(call({ mode: 'dispatch', command: '1.做A', userTaboos: ['禁 rm -rf', '手传'] }).attachedTaboos, ['禁 rm -rf', '手传', '禁改前端']);
  const empty = tmp('empty');
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  assert.deepEqual(persistedTaboos(empty), [], '文件不存在优雅返回空');
  assert.deepEqual(persistedTaboos(path.join(empty, 'nope')), []);
  fs.writeFileSync(path.join(empty, 'negative_space.json'), '{坏 json');
  assert.deepEqual(persistedTaboos(empty), [], '损坏文件不抛错');
  assert.deepEqual(call({ mode: 'dispatch', command: '1.做A' }, path.join(empty, 'nope')).attachedTaboos, []);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不往 dataDir 写文件');
});

test('⑤ isWardenReview 空输入 / 缺一半条件 → false；齐全 → true', () => {
  for (const empty of ['', null, undefined]) assert.equal(isWardenReview(empty), false, `空输入 ${String(empty)}`);
  assert.equal(isWardenReview('冷酷监工：REJECT'), true);
  assert.equal(isWardenReview('冷酷监工 只有角色没有判词'), false);
  assert.equal(isWardenReview('PASS'), false, '只有 verdict 没有角色');
});

test('④ 真通电：架构体检仍全空', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
