// tests/mediator_governor.test.mjs — 双向统御翻译官核：上行防漏汇报 / 下行承诺对账单 / 上下行闭环 / 真通电（HTTP + MCP）。全部跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { synthesizeUpstreamReport as up, dispatchDownstreamCommand as down } from '../core/mediator_governor.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `gov-${n}-`));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const call = (id, name, args, dir) => handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, { dataDir: dir, rootDir: root });
const payload = (r) => JSON.parse(r.result.content[0].text);
const S = () => [
  { subsystem: 'build', id: 'T1', title: '改 core/x.mjs:12', summary: '已修复 core/x.mjs:12 的崩溃', detail: 'diff 细节', status: 'ok', verbatimRef: 'log#1', rawData: { n: 1 } },
  { subsystem: 'qa', id: 'T2', title: '测试全绿', summary: '声称 183/183', status: 'ok' },
  { subsystem: 'ops', id: 'T3', title: '部署', summary: '部署到一半', risk: '磁盘快满', status: 'risk', verbatimRef: 'log#3' },
  { subsystem: 'ci', id: 'T4', title: '构建', status: 'failed' },
];

test('① 文件 <=175 行、零相对 import；world_facade.mjs 没被碰（不含 mediator_governor）；admin_api / mcp_server 静态 import 它', () => {
  const src = read('core/mediator_governor.mjs');
  assert.ok(src.split('\n').length <= 175, String(src.split('\n').length));
  assert.equal(/from\s+['"]\.{1,2}\//.test(src) || /import\(\s*['"]\.{1,2}\//.test(src), false, '零相对 import');
  assert.equal(read('core/world_facade.mjs').includes('mediator_governor'), false);
  for (const f of ['cage-app/admin_api.mjs', 'tools/mcp_server.mjs']) assert.match(read(f), /^import .* from '\.\.\/core\/mediator_governor\.mjs';$/m, f);
  assert.ok(read('tools/mcp_server.mjs').split('\n').length <= 205);
});

test('② 上行：缺 verbatimRef 进 unverifiedClaims、漏项进 omittedIds、risk/failed 进 unresolvedAlerts 且不被截断', () => {
  const input = S(); const before = JSON.stringify(input);
  const r = up(input, { expectedCommitIds: ['T1', 'T2', 'T3', 'T9'] });
  assert.equal(JSON.stringify(input), before, '不改原对象');
  assert.equal(r.ok, true); assert.equal(r.level, 'L1');
  assert.deepEqual(r.items.map((i) => i.id), ['T1', 'T3'], '没证据的 T2/T4 绝不进已证实条目');
  assert.deepEqual(r.unverifiedClaims.map((c) => [c.id, c.claim, c.status]), [['T2', '测试全绿', 'UNVERIFIED'], ['T4', '构建', 'UNVERIFIED']]);
  assert.deepEqual(r.unresolvedAlerts.map((a) => a.id), ['T3', 'T4']);
  assert.equal(r.unresolvedAlerts[0].risk, '磁盘快满'); assert.equal(r.unresolvedAlerts[1].verbatimRef, null);
  assert.deepEqual(r.completeness, { totalExpected: 4, covered: 1, omittedIds: ['T2', 'T3', 'T9'], reasons: { T2: 'NOT_CLOSED', T3: 'NOT_CLOSED', T9: 'MISSING' } });
  assert.deepEqual(up(S()).completeness, { totalExpected: 0, covered: 0, omittedIds: [], reasons: {} });
  assert.deepEqual(up('不是数组'), { ok: true, level: 'L1', completeness: { totalExpected: 0, covered: 0, omittedIds: [], reasons: {} }, items: [], truncated: 0, unresolvedAlerts: [], unverifiedClaims: [] });
  const t = up(S(), { prefs: { maxItems: 1 } });
  assert.equal(t.items.length, 1); assert.equal(t.truncated, 1); assert.equal(t.unresolvedAlerts.length, 2, '告警不受 maxItems 截断');
  assert.equal(up(S(), { prefs: { maxItems: 0 } }).items.length, 2, 'maxItems 非法回退默认');
  assert.deepEqual(up(S(), { level: 'L9' }), { ok: false, error: 'INVALID_LEVEL' });
});

test('② 上行：L0..L3 保真降解且 sourceRef 永久保留；prefs 排序与去术语生效', () => {
  const at = (level, prefs) => up(S(), { level, prefs }).items[0];
  const l0 = at('L0'); const l1 = at('L1'); const l2 = at('L2'); const l3 = at('L3');
  for (const x of [l0, l1, l2, l3]) assert.deepEqual(x.sourceRef, { subsystem: 'build', verbatimRef: 'log#1' });
  assert.ok(l0.consequence && l0.summary === l0.consequence && !/x\.mjs/.test(JSON.stringify(l0)), JSON.stringify(l0));
  assert.ok(l1.summary.includes('core/x.mjs') && l1.detail === undefined && l1.rawData === undefined);
  assert.equal(l2.detail, 'diff 细节'); assert.equal(l2.rawData, undefined);
  assert.deepEqual(l3.rawData, { n: 1 }); assert.equal(l3.verbatimRef, 'log#1');
  assert.equal(at('L1', { hideJargon: true }).summary.includes('x.mjs'), false);
  assert.ok(at('L3', { hideJargon: true }).title.includes('core/x.mjs'), 'L3 全白盒不隐藏');
  assert.deepEqual(up(S()).items.map((i) => i.id), ['T1', 'T3']);
  assert.deepEqual(up(S(), { prefs: { conclusionsFirst: true } }).items.map((i) => i.id), ['T3', 'T1'], '告警结论优先');
});

test('③ 下行：拆包出稳定 commitmentIds + 自动附带红线；模糊/过短/撞红线触发 needConfirm；空指令拒收', () => {
  const cmd = '1. 修复登录 2. 补测试 3. 部署到 staging';
  const d = down(cmd, { userTaboos: ['rm -rf', ' ', 'rm -rf'], availableSubs: ['health'] });
  assert.equal(d.ok, true); assert.equal(d.commitmentIds.length, 3);
  assert.equal(new Set(d.commitmentIds).size, 3); assert.deepEqual(d.subTasks.map((t) => t.text), ['修复登录', '补测试', '部署到 staging']);
  assert.deepEqual(d.attachedTaboos, ['rm -rf']); assert.ok(d.subTasks.every((t) => t.taboos.length === 1 && /^C\d-[0-9a-f]{6}$/.test(t.commitId)));
  assert.deepEqual([d.needConfirm, d.confirmQuestion], [false, null]);
  assert.match(d.ledgerId, /^LG-[0-9a-f]{12}$/); assert.equal(down(cmd).ledgerId, d.ledgerId, '同一指令同一对账单');
  assert.notEqual(down(`${cmd}!`.replace('staging', 'prod')).ledgerId, d.ledgerId);
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.subTasks) && Object.isFrozen(d.subTasks[0]) && Object.isFrozen(d.commitmentIds));
  assert.equal(down('检查 health 状态').subTasks[0].assignee, null);
  assert.equal(down('检查 health 状态', { availableSubs: ['health'] }).subTasks[0].assignee, 'health');
  assert.deepEqual(down('先备份数据库然后迁移表结构').subTasks.map((t) => t.text), ['先备份数据库', '迁移表结构']);
  assert.equal(down('升级到 v1.5 版本，改 3.5 倍').subTasks.length, 1, '版本号不被当序号拆碎');
  assert.equal(down('修复登录\n补测试').commitmentIds.length, 2);
  const v = down('随便搞一下'); assert.equal(v.needConfirm, true); assert.ok(v.confirmQuestion.includes('反例'));
  assert.equal(down('修复登录吧').needConfirm, true, '5 字过短'); assert.equal(down('修复登录页面').needConfirm, false, '6 字够长');
  const hit = down('清理缓存 rm -rf data', { userTaboos: ['rm -rf'] });
  assert.equal(hit.needConfirm, true); assert.ok(hit.confirmQuestion.includes('rm -rf')); assert.deepEqual(hit.subTasks[0].tabooHit, ['rm -rf']);
  for (const bad of ['', '   ', undefined, null, 42]) assert.deepEqual(down(bad), { ok: false, error: 'EMPTY_COMMAND' });
  assert.deepEqual(down('修复登录页面', { level: 'L7' }), { ok: false, error: 'INVALID_LEVEL' });
});

test('③ 上下行闭环：对账单 commitmentIds 直接进 expectedCommitIds 逐条核销，漏一条就点名', () => {
  const d = down('1. 检查体检 2. 汇报结论 3. 清理旧账'); const ids = d.commitmentIds;
  const srcs = ids.map((id, i) => ({ subsystem: `s${i}`, id, title: 't', summary: '完成', status: 'ok', verbatimRef: `r${i}` }));
  assert.deepEqual(up(srcs, { expectedCommitIds: ids }).completeness, { totalExpected: 3, covered: 3, omittedIds: [], reasons: {} });
  const miss = up(srcs.slice(1), { expectedCommitIds: ids }).completeness;
  assert.deepEqual([miss.omittedIds, miss.covered, miss.reasons[ids[0]]], [[ids[0]], 2, 'MISSING']);
  const viaField = [{ subsystem: 'x', id: 'zzz', commitId: ids[0], summary: 'ok', status: 'ok', verbatimRef: 'r' }];
  assert.deepEqual(up(viaField, { expectedCommitIds: [ids[0]] }).completeness.omittedIds, [], '用 commitId 字段也能核销');
  const noRef = srcs.map((s, i) => (i === 1 ? { ...s, verbatimRef: '' } : s));
  assert.deepEqual(up(noRef, { expectedCommitIds: ids }).completeness.omittedIds, [ids[1]], '没实证不算闭环');
});

test('④ GET /api/world/governor-brief 真通电且不写盘；带 cmd 返回意图拆包 + 承诺对账单；非法 level 400', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  await getJson(port, '/api/world/health');
  const before = fs.readdirSync(dir).sort().join(',');
  const r = await getJson(port, '/api/world/governor-brief?level=L1');
  assert.equal(r.status, 200); assert.equal(r.json.readOnly, true); assert.equal(r.json.dispatch, undefined);
  assert.deepEqual(r.json.report.items.map((i) => i.subsystem).sort(), ['compile-view', 'health', 'niche', 'self-diagnosis']);
  const health = r.json.report.items.find((i) => i.subsystem === 'health');
  assert.match(health.sourceRef.verbatimRef, /ok=true,reverseDeps=0,orphans=0,fakeWired=0/);
  assert.deepEqual(r.json.report.unverifiedClaims, []);
  const c = await getJson(port, `/api/world/governor-brief?level=L2&cmd=${encodeURIComponent('1. 检查体检 2. 汇报结论')}&taboos=${encodeURIComponent('rm -rf')}&conclusionsFirst=1&maxItems=2`);
  assert.equal(c.status, 200); assert.equal(c.json.dispatch.commitmentIds.length, 2); assert.deepEqual(c.json.dispatch.attachedTaboos, ['rm -rf']);
  assert.equal(c.json.report.completeness.totalExpected, 2); assert.deepEqual(c.json.report.completeness.omittedIds, c.json.dispatch.commitmentIds, '四圈子系统没认领这两条承诺，必须如实报漏');
  assert.equal(c.json.report.items.length, 2); assert.ok(c.json.report.truncated >= 2);
  assert.equal((await getJson(port, '/api/world/governor-brief?level=L9')).status, 400);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不往 dataDir 写任何文件');
});

test('④ MCP governor_mediate 真可调（dispatch / report / 非法 mode）且不写盘；tools/list 含第 8 把', () => {
  const dir = tmp('mcp'); call(0, 'world_health', {}, dir);
  const before = fs.readdirSync(dir).sort().join(',');
  const names = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { dataDir: dir }).result.tools.map((x) => x.name);
  assert.equal(names[7], 'governor_mediate'); assert.ok(MCP_TOOLS.length >= 8);
  const d = payload(call(2, 'governor_mediate', { mode: 'dispatch', command: '1. 修复登录 2. 补测试', userTaboos: ['rm -rf'] }, dir));
  assert.equal(d.commitmentIds.length, 2); assert.deepEqual(d.attachedTaboos, ['rm -rf']);
  const r = payload(call(3, 'governor_mediate', { mode: 'report', level: 'L0', expectedCommitIds: [...d.commitmentIds] }, dir));
  assert.equal(r.ok, true); assert.equal(r.items[0].subsystem, 'health'); assert.deepEqual(r.completeness.omittedIds, d.commitmentIds);
  const own = payload(call(4, 'governor_mediate', { mode: 'report', sources: S(), expectedCommitIds: ['T1', 'T9'] }, dir));
  assert.deepEqual([own.completeness.omittedIds, own.unresolvedAlerts.length], [['T9'], 2]);
  const bad = call(5, 'governor_mediate', { mode: 'nope' }, dir); assert.equal(bad.result.isError, true); assert.equal(payload(bad).error, 'INVALID_MODE');
  assert.equal(call(6, 'governor_mediate', { mode: 'dispatch', command: '' }, dir).result.isError, true, '空指令要标 isError');
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读不写盘');
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, '新模块真通电：零孤儿零假接入');
});
