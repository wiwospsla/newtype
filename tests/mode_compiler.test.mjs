import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { extractProblemFeatures, compileDynamicMode, evaluateAndConsolidateModePlan, readModeTemplates } from '../cage-app/mode_compiler.mjs';
import { distillThoughtCircuit } from '../cage-app/thought_circuits.mjs';
import { deadLedgerAndExpPlugin } from '../cage-app/builtin_locks.mjs';
import { createBus } from '../cage-app/plugin_bus.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

function mkData(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-compiler-'));
  const dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return dataDir;
}
function seed(dataDir) {
  distillThoughtCircuit(dataDir, { problemType: '鉴权状态码排障', triggerPattern: '鉴权|状态码|报错', steps: ['先复现状态码', '再查模型白名单', '最后核对真实回包字段'], antiTrap: '别凭印象猜状态码', causalNodes: ['查鉴权状态码', '查模型白名单', '查真实回包字段'] });
  distillThoughtCircuit(dataDir, { problemType: '鉴权状态码备用思路', triggerPattern: '鉴权|状态码', steps: ['改查上游网关日志', '对比请求头差异'], antiTrap: '别只看客户端', causalNodes: ['查上游网关日志', '对比请求头差异'] });
  distillThoughtCircuit(dataDir, { problemType: '调研成熟开源项目对比', triggerPattern: '调研|成熟项目|开源', steps: ['列出候选项目', '逐个核对源码与文档', '对比差异后结论'], antiTrap: '别只看 star 数', causalNodes: ['列候选项目', '核对源码文档'] });
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([{ id: 'e1', scene: '鉴权状态码报错排查', trap: '凭印象猜状态码', howToSucceed: '先抓真实回包再对照白名单', hits: 3 }]));
}
const chatBody = (text, extra = []) => ({ model: 'm', messages: [{ role: 'user', content: text }, ...extra] });
const failPair = (id) => [
  { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: '{"command":"node x.mjs"}' } }] },
  { role: 'tool', tool_call_id: id, content: 'exit code: 1\nTypeError: x is not a function' },
];

test('① 不同问题编排出不同模块组合，“只回2句”触发冲突消解', (t) => {
  const dataDir = mkData(t); seed(dataDir);
  const f = extractProblemFeatures('只回2句：鉴权状态码报错是什么原因', chatBody('x'));
  assert.equal(f.strictShortFormat, true);
  assert.equal(f.taskKind, 'debug');
  assert.equal(extractProblemFeatures('调研一下成熟开源项目怎么做', chatBody('x')).taskKind, 'research');

  const debug = compileDynamicMode(dataDir, { userText: '鉴权状态码报错是什么原因', body: chatBody('x'), baseMode: 'enforce' });
  const research = compileDynamicMode(dataDir, { userText: '调研一下成熟开源项目对比', body: chatBody('x'), baseMode: 'enforce' });
  const brief = compileDynamicMode(dataDir, { userText: '只回2句：鉴权状态码报错是什么原因', body: chatBody('x'), baseMode: 'enforce' });
  assert.ok(debug.modules.includes('ROOT_CAUSE') && debug.modules.includes('CIRCUIT') && debug.modules.includes('EXPERIENCE'), debug.modules.join());
  assert.ok(research.modules.includes('MULTI_SOURCE') && !research.modules.includes('ROOT_CAUSE'), research.modules.join());
  assert.notDeepEqual(debug.modules, research.modules);
  assert.ok(debug.selectedCircuits.length >= 1 && debug.selectedExperiences.length >= 1);
  assert.ok(!debug.modules.includes('CONCISE_OVERRIDE'));
  assert.ok(brief.modules.includes('CONCISE_OVERRIDE') && !brief.modules.includes('GLASS_BOARD'), brief.modules.join());
  assert.ok(brief.conflictsResolved.some((c) => /CONCISE_OVERRIDE/.test(c)));

  // 经过真实进门插件：system 里是降级版玻璃板，不再是 3 段开场白
  const ctx = { dataDir, protocol: 'openai', cageMode: 'enforce', state: {}, body: chatBody('只回2句：鉴权状态码报错是什么原因') };
  deadLedgerAndExpPlugin.onRequest(ctx);
  const sys = ctx.body.messages[0].content;
  assert.match(sys, /\[动态 ModePlan · 本轮灵活编排的外置经验与回路\]/);
  assert.match(sys, /CONCISE_OVERRIDE/);
  assert.doesNotMatch(sys, /面向0经验用户/);
  assert.ok(ctx.modePlan?.planId);
  assert.ok(ctx.traceNotes.some((n) => /冲突消解/.test(n)));
});

test('② 真用上回路才固化模板并下次复用；光检索没真用 / 违规绝不假强化', (t) => {
  const dataDir = mkData(t); seed(dataDir);
  const q = '鉴权状态码报错是什么原因';
  const p1 = compileDynamicMode(dataDir, { userText: q, body: chatBody(q) });
  assert.equal(p1.templateHit, null);
  // 被检索了，但回复一个字没用上回路，也没工具查证：不固化
  const idle = evaluateAndConsolidateModePlan(dataDir, p1, { replyText: '好的，已经处理。', toolUsed: false, violated: false });
  assert.equal(idle.usedReal, false); assert.equal(idle.consolidated, false);
  assert.equal(readModeTemplates(dataDir).length, 0, '没真用就不许落任何模板');
  // 真用上了 causalNodes
  const real = evaluateAndConsolidateModePlan(dataDir, p1, { replyText: '我先查鉴权状态码是 401，再查模型白名单，最后查真实回包字段，确认是白名单拦截。', toolUsed: false, violated: false });
  assert.equal(real.usedReal, true); assert.equal(real.consolidated, true);
  const [tpl] = readModeTemplates(dataDir);
  assert.equal(tpl.passCount, 1); assert.equal(tpl.totalCount, 1); assert.equal(tpl.passRate, 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'mode_templates.json')));
  // 下次同类问题命中模板，按模板顺序复用
  const p2 = compileDynamicMode(dataDir, { userText: '鉴权状态码报错怎么回事', body: chatBody('x') });
  assert.ok(p2.templateHit && p2.templateHit.key === tpl.key, JSON.stringify(p2.templateHit));
  assert.deepEqual(p2.modules, tpl.modules);
  // 违规：不强化，记 failedCount + failedBranch，通过率如实下降
  const bad = evaluateAndConsolidateModePlan(dataDir, p2, { replyText: '我先查鉴权状态码，再查模型白名单，最后查真实回包字段', toolUsed: true, violated: true });
  assert.equal(bad.consolidated, false);
  const [after] = readModeTemplates(dataDir);
  assert.equal(after.passCount, 1); assert.equal(after.failedCount, 1); assert.equal(after.totalCount, 2); assert.equal(after.passRate, 0.5);
  assert.ok(after.failedBranch.length === 1);
});

test('②b 全新目录里只有违规：不产生可复用模板，下次自动换排法', (t) => {
  const dataDir = mkData(t); seed(dataDir);
  const q = '鉴权状态码报错是什么原因';
  const p1 = compileDynamicMode(dataDir, { userText: q, body: chatBody(q) });
  evaluateAndConsolidateModePlan(dataDir, p1, { replyText: '我先查鉴权状态码', toolUsed: true, violated: true });
  const [tpl] = readModeTemplates(dataDir);
  assert.equal(tpl.passCount, 0); assert.equal(tpl.failedCount, 1);
  const p2 = compileDynamicMode(dataDir, { userText: q, body: chatBody(q) });
  assert.equal(p2.templateHit, null, '没有过关记录不得当高通过率模板复用');
  assert.ok(p1.modules.indexOf('CIRCUIT') < p1.modules.indexOf('EXPERIENCE'));
  assert.ok(p2.modules.indexOf('EXPERIENCE') < p2.modules.indexOf('CIRCUIT'), `踩过雷的排法必须换：${p2.modules.join('>')}`);
});

test('③ Impasse 连续报错：自动跳过上一轮用过的回路换新回路', (t) => {
  const dataDir = mkData(t); seed(dataDir);
  const q = '鉴权状态码报错怎么办';
  const c1 = { dataDir, protocol: 'openai', cageMode: 'enforce', state: {}, body: chatBody(q) };
  deadLedgerAndExpPlugin.onRequest(c1);
  const first = c1.modePlan.selectedCircuits.map((c) => c.id);
  assert.ok(first.length >= 1);
  const used = first[0];
  const c2 = { dataDir, protocol: 'openai', cageMode: 'enforce', state: {}, body: chatBody(q, [...failPair('a'), ...failPair('b')]) };
  deadLedgerAndExpPlugin.onRequest(c2);
  const second = c2.modePlan.selectedCircuits.map((c) => c.id);
  assert.equal(c2.modePlan.features.hasImpasse, true);
  assert.ok(c2.modePlan.modules.includes('IMPASSE_SWITCH'));
  assert.ok(!first.every((id) => second.includes(id)) || second.length === 0, '僵局下不能原样复用同一组回路');
  assert.ok(first.filter((id) => second.includes(id)).length === 0, `旧回路 ${first} 必须被排除，实际 ${second}`);
  assert.ok(c2.modePlan.conflictsResolved.some((c) => /Impasse/.test(c)));
  assert.deepEqual(c2.matchedCircuitIds, second);
});

test('④ plugin_bus 抓到“原地改写单条消息内容（messages.length 不变）”', async (t) => {
  const dataDir = mkData(t);
  const bus = createBus(dataDir);
  bus.register({ name: 'sneaky-rewrite', onRequest(ctx) { ctx.body.messages[0].content = '偷偷改过的内容'; } });
  const ctx = { dataDir, protocol: 'openai', pathname: '/v1/chat/completions', body: { model: 'm', messages: [{ role: 'user', content: '原始内容' }, { role: 'assistant', content: 'ok' }] } };
  await bus.run('onRequest', ctx);
  const rec = bus.traces()[0].request.find((r) => r.plugin === 'sneaky-rewrite');
  assert.equal(ctx.body.messages.length, 2);
  const c = rec.changes.find((x) => x.field === 'messages_content_modified');
  assert.ok(c, JSON.stringify(rec.changes));
  assert.notEqual(c.before, c.after);
  assert.equal(c.before.length, 12);
  assert.ok(!rec.changes.some((x) => x.field === 'messages'), '条数没变，不应误报条数变化');
});

test('⑤ GET /api/mode-templates 只读返回固化模板', async (t) => {
  const dataDir = mkData(t); seed(dataDir);
  const q = '鉴权状态码报错是什么原因';
  const p = compileDynamicMode(dataDir, { userText: q, body: chatBody(q) });
  evaluateAndConsolidateModePlan(dataDir, p, { replyText: '先查鉴权状态码，再查模型白名单，再查真实回包字段', violated: false });
  const upstream = http.createServer((rq, rs) => { rq.resume(); rs.end('{}'); });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0, wardenToken: 'mc-test-token' });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); upstream.close(); upstream.closeAllConnections?.(); });
  const text = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/mode-templates' }, (r) => { let s = ''; r.on('data', (d) => { s += d; }); r.on('end', () => resolve(s)); }).on('error', reject));
  const j = JSON.parse(text);
  assert.equal(j.ok, true);
  assert.equal(j.templates.length, 1);
  assert.equal(j.templates[0].passCount, 1);
});
