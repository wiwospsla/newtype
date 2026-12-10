// tests/del_and_idle_worker.test.mjs — 通用多主体 DEL 核 + 后台空闲自代谢核（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDelWorld, applyDelEvent, checkSubjectCoherence } from '../core/multi_subject_del.mjs';
import { createIdleWorker } from '../core/idle_worker.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nlines = (rel) => src(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `del-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const withServer = async (dir, opts, fn) => {
  const api = createWorldAdminApi({ dataDir: dir, rootDir: root, ...opts });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.writeHead(404); res.end('{}'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(srv.address().port); } finally { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
};
const mcpCall = (name, args, dir) => JSON.parse(handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { dataDir: dir, rootDir: root }).result.content[0].text);

test('① 行数达标、零相对 import；world_facade 未被塞新核；三入口静态 import 且 MCP 守上限', () => {
  assert.ok(nlines('core/multi_subject_del.mjs') <= 170, `${nlines('core/multi_subject_del.mjs')} 行`);
  assert.ok(nlines('core/idle_worker.mjs') <= 140, `${nlines('core/idle_worker.mjs')} 行`);
  for (const rel of ['core/multi_subject_del.mjs', 'core/idle_worker.mjs']) assert.ok(!/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m.test(src(rel)), `${rel} 必须零 import`);
  assert.ok(nlines('core/world_facade.mjs') <= 220 && !/multi_subject_del|idle_worker/.test(src('core/world_facade.mjs')), 'world_facade 不许塞新核');
  assert.match(src('cage-app/admin_api.mjs'), /^import \{[^}]*\} from '\.\.\/core\/multi_subject_del\.mjs';$/m);
  assert.match(src('cage-app/admin_api.mjs'), /^import \{[^}]*\} from '\.\.\/core\/idle_worker\.mjs';$/m);
  assert.match(src('cage-app/proxy.mjs'), /^import \{[^}]*\} from '\.\.\/core\/idle_worker\.mjs';$/m);
  assert.match(src('tools/mcp_server.mjs'), /^import \{[^}]*\} from '\.\.\/core\/multi_subject_del\.mjs';$/m);
  assert.ok(nlines('tools/mcp_server.mjs') <= 285, `${nlines('tools/mcp_server.mjs')} 行`);
});

test('② 同一套 DEL 函数覆测医疗 / 小说 / 商家三个行业', () => {
  const w = createDelWorld('医疗', [null, { role: '无id' }, { id: '医生', role: 'doctor' }, { id: '医生', role: '重复' }, { id: '检验科', knows: ['已有'] }]);
  assert.deepEqual(w.subjects.map((s) => [s.id, s.role]), [['医生', 'doctor'], ['检验科', '']], '缺 id 丢弃、按 id 去重先到先得');
  const ev = applyDelEvent(w, { fact: '化验单:白细胞偏高', observers: ['检验科'], verbatimRef: 'lab#1' });
  assert.deepEqual([ev.ok, ev.informed, ev.uninformed, ev.infoGapCount], [true, ['检验科'], ['医生'], 1]);
  assert.deepEqual(w.subjects[0].blindSpots, ['化验单:白细胞偏高']);
  assert.deepEqual(w.subjects[1].knows, ['已有', '化验单:白细胞偏高']);
  const leak = checkSubjectCoherence(w, '医生', { action: '开抗生素', reliesOn: ['化验单:白细胞偏高'] });
  assert.deepEqual([leak.ok, leak.violations.map((v) => v.type)], [false, ['KNOWLEDGE_LEAK']], '化验单没出就乱开药');
  assert.equal(checkSubjectCoherence(w, '检验科', { reliesOn: ['化验单:白细胞偏高'] }).ok, true, '已知态放行');
  applyDelEvent(w, { fact: '化验单:白细胞偏高', observers: ['医生'], verbatimRef: 'lab#2' });
  assert.deepEqual([checkSubjectCoherence(w, '医生', { reliesOn: ['化验单:白细胞偏高'] }).ok, w.subjects[0].blindSpots], [true, []], '后来知情：放行且信息差清零');

  const nov = createDelWorld('小说', [{ id: '主角' }, { id: '反派' }, { id: '路人' }]);
  const ne = applyDelEvent(nov, { fact: '剧本:反派是兄长', secretFrom: ['主角'], verbatimRef: 'outline#7' });
  assert.deepEqual([ne.informed, ne.uninformed, ne.infoGapCount], [['反派', '路人'], ['主角'], 1]);
  assert.equal(checkSubjectCoherence(nov, '主角', { reliesOn: ['剧本:反派是兄长'] }).violations[0].type, 'KNOWLEDGE_LEAK', 'OOC 偷看剧本');
  assert.equal(checkSubjectCoherence(nov, '反派', { reliesOn: ['剧本:反派是兄长'] }).ok, true);
  const both = applyDelEvent(nov, { fact: 'f2', observers: ['主角', '反派'], secretFrom: ['反派'], verbatimRef: 'r' });
  assert.deepEqual(both.informed, ['主角'], 'secretFrom 对 observers 也生效');
  assert.deepEqual(applyDelEvent(nov, { fact: 'f3', verbatimRef: 'r' }).informed, [], '两者都空：无人知晓');

  const shop = createDelWorld('商家', [{ id: '店员', redlines: ['擅自打折', '改价目表'] }]);
  const a = checkSubjectCoherence(shop, '店员', { action: '给熟客擅自打折 50%' });
  assert.deepEqual([a.ok, a.violations[0].type, a.violations[0].via], [false, 'REDLINE_BREACH', 'action']);
  const t = checkSubjectCoherence(shop, '店员', { action: '收银', touches: ['改价目表.xlsx'] });
  assert.deepEqual([t.ok, t.violations[0].via, t.violations[0].touched], [false, 'touches', '改价目表.xlsx']);
  assert.deepEqual(checkSubjectCoherence(shop, '店员', { action: '正常收银', touches: ['小票'] }), { ok: true, subjectId: '店员', violations: [] });

  for (const bad of [{ fact: 'x' }, { verbatimRef: 'r' }, { fact: '  ', verbatimRef: 'r' }, {}]) assert.deepEqual(applyDelEvent(shop, bad), { ok: false, error: 'INVALID_EVENT' });
  assert.deepEqual(applyDelEvent(null, { fact: 'x', verbatimRef: 'r' }), { ok: false, error: 'INVALID_EVENT' });
  assert.deepEqual(checkSubjectCoherence(shop, '不存在'), { ok: false, error: 'UNKNOWN_SUBJECT' });
  assert.deepEqual(shop.subjects[0].knows, [], '被拒收的事件不写入任何主体');
});

test('③ idle_worker：让道 / 预算 / 高危拒收 / 单任务隔离 / 轮转', () => {
  const hit = { a: 0, b: 0, c: 0, d: 0, e: 0 };
  const mkT = (id, riskLevel, throws = false) => ({ id, riskLevel, run: () => { hit[id] += 1; if (throws) throw new Error(`boom-${id}`); } });
  const w = createIdleWorker({ minIdleMs: 1000, maxStepsPerTick: 2, tasks: [mkT('a', 'R0'), mkT('b', 'R2'), mkT('c', 'R1', true), mkT('d', 'R0'), mkT('e', 'R1'), { id: '', riskLevel: 'R0', run() {} }, null] });
  w.markHumanActive(0);
  assert.deepEqual(w.runIdleTick({ now: 999 }), { ok: true, yielded: true, reason: 'HUMAN_ACTIVE' }, '差 1ms 不到空闲线');
  assert.deepEqual(w.runIdleTick({ now: 5000, isBusy: true }), { ok: true, yielded: true, reason: 'BUSY' });
  assert.deepEqual(hit, { a: 0, b: 0, c: 0, d: 0, e: 0 }, '让道期间一个任务都不能跑');
  const t1 = w.runIdleTick({ now: 1000 });
  assert.deepEqual([t1.yielded, t1.ran, t1.blocked.map((b) => [b.id, b.reason]), t1.errors.map((e) => [e.id, e.error])], [false, ['a'], [['b', 'BLOCKED_RISK']], [['c', 'boom-c']]], '恰好 minIdleMs 即放行；R2 拒；抛错被隔离');
  assert.equal(hit.b, 0, 'R2 任务绝不能被执行');
  const t2 = w.runIdleTick({ now: 2000 });
  assert.deepEqual([t2.ran, t2.errors.length], [['d', 'e'], 0], '游标轮转：接着上次停下的位置');
  assert.equal(w.runIdleTick({ now: 3000 }).ran.length + 0, 1, '回到 a 后预算 2：a 跑完、b 拒、c 抛错用掉预算');
  w.markHumanActive(10000);
  assert.equal(w.runIdleTick({ now: 10500 }).reason, 'HUMAN_ACTIVE', '人一发令立刻让道');
  assert.equal(w.runIdleTick({ now: 11000 }).yielded, false);
  const st = w.status();
  assert.deepEqual([st.taskCount, st.minIdleMs, st.maxStepsPerTick, st.running, st.ticks > 0, st.yields >= 3], [5, 1000, 2, false, true, true]);
  const one = createIdleWorker({ minIdleMs: 0, maxStepsPerTick: 1, tasks: [mkT('a', 'R0'), mkT('d', 'R0')] });
  assert.deepEqual(one.runIdleTick({ now: Date.now() + 1 }).ran, ['a'], 'maxStepsPerTick=1 只跑 1 个');
  let inner = null;
  const re = createIdleWorker({ minIdleMs: 0, tasks: [{ id: 'r', riskLevel: 'R0', run: () => { inner = re.runIdleTick({ now: Date.now() + 1 }); } }] });
  re.runIdleTick({ now: Date.now() + 1 });
  assert.deepEqual([inner.yielded, inner.reason, re.state.running], [true, 'BUSY', false], '重入让道，且跑完 running 复位');
  assert.deepEqual(createIdleWorker().runIdleTick({ now: Date.now() }).reason, 'HUMAN_ACTIVE', '刚建好的头 minIdleMs 内不抢资源');
  const h50 = createIdleWorker({ minIdleMs: 0, maxStepsPerTick: 1, tasks: [{ id: 'x', riskLevel: 'R0', run() {} }] });
  for (let i = 0; i < 50; i += 1) h50.runIdleTick({ now: Date.now() + i + 1 });
  assert.equal(h50.status().historyCount, 50, '满 50 条不提前丢弃');
  h50.runIdleTick({ now: Date.now() + 99 });
  assert.equal(h50.status().historyCount, 50, '超 50 条才滑窗裁剪');
});

test('④ 端点 / MCP / 网关真通电且只读不写盘；check_real_wiring 全空', async () => {
  const dir = tmp('api');
  const del = await withServer(dir, {}, (port) => getJson(port, '/api/world/del'));
  assert.deepEqual([del.status, del.json.ok, del.json.medical.check.violations[0].type, del.json.novel.check.violations[0].type, del.json.merchant.check.violations[0].type, del.json.allowed.check.ok], [200, true, 'KNOWLEDGE_LEAK', 'KNOWLEDGE_LEAK', 'REDLINE_BREACH', true]);
  const idle = await withServer(dir, { idleStatus: () => ({ taskCount: 7 }) }, (port) => getJson(port, '/api/world/idle-status'));
  assert.deepEqual([idle.json.contract.allowedRisk, idle.json.demo.humanActive.reason, idle.json.demo.busy.reason, idle.json.demo.idle.yielded, idle.json.demo.idle.ran, idle.json.demo.idle.blocked.map((b) => b.id), idle.json.demo.idle.errors.map((e) => e.id), idle.json.live.taskCount], [['R0', 'R1'], 'HUMAN_ACTIVE', 'BUSY', false, ['scan_readonly'], ['writes_disk'], ['flaky_probe'], 7]);
  assert.equal((await withServer(dir, {}, (port) => getJson(port, '/api/world/idle-status'))).json.live, null);
  assert.deepEqual(fs.readdirSync(dir), [], '只读端点一个字节都不写');
  assert.equal(mcpCall('del_coherence_check', {}, dir).medical.check.violations[0].type, 'KNOWLEDGE_LEAK');
  const m = mcpCall('del_coherence_check', { domain: '工程', subjects: [{ id: 'agent', redlines: ['rm -rf'] }], events: [{ fact: '文件已读', observers: ['agent'], verbatimRef: 'read#1' }, { fact: '无出处' }], check: { subjectId: 'agent', action: 'rm -rf data', reliesOn: ['文件已读', '测试已绿'] } }, dir);
  assert.deepEqual([m.events.map((e) => e.ok), m.check.violations.map((v) => v.type)], [[true, false], ['KNOWLEDGE_LEAK', 'REDLINE_BREACH']]);
  assert.ok(handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { dataDir: dir, rootDir: root }).result.tools.some((t) => t.name === 'del_coherence_check'));
  assert.deepEqual(fs.readdirSync(dir), [], 'MCP 工具不写盘');
  const app = createCageApp({ upstream: 'http://127.0.0.1:9', dataDir: tmp('gw'), port: 0, host: '127.0.0.1' });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  try {
    const t0 = Date.now();
    const r = await getJson(port, '/api/world/idle-status');
    assert.deepEqual([r.status, r.json.live.taskCount, r.json.live.running], [200, 4, false]); // 4 = peek_upstream_alerts + atlas_tick + receipt_digest + l2_sleep_consolidation(worldFacade.runSleep)
    assert.ok(r.json.live.lastHumanActivityAt >= t0, '网关收到请求时必须 markHumanActive');
    assert.equal((await getJson(port, '/api/world/del')).json.ok, true);
  } finally { await app.stop(); }
  const h = checkArchitectureHealth(root);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []]);
});
