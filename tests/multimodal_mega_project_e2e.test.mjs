// tests/multimodal_mega_project_e2e.test.mjs — 「智算中心液冷机房改造」多模态烂摊子工程 · 施工前全链路实测（对标 AEC-Bench / ProSoftArena）
// 在 os.tmpdir() 里真实写出 聊天记录 / SVG 平面图 / 约束表 / 半成品配置 四种异质输入，再用真实生产部件读成 4 张好视图：
// evaluateViewSense → /api/studio/run-node → humanCockpit.confirmAction / undoConfirmation。无任何 mock 捷径。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCageApp } from '../cage-app/proxy.mjs';
import { evaluateViewSense } from '../cage-app/view_sense_engine.mjs';
import { createHumanCockpit } from '../cage-app/human_cockpit.mjs';

const TOKEN = 'mega-project-warden-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lines = (s) => s.split(/\r?\n/);

// ─────────── 1. 真实构造四种异质输入文件 ───────────
const CHAT = [
  '[业主 09:02] 机柜从 40 台直接加到 60 台，这个不能谈，下周评审就要看到方案。',
  '[电气 09:10] 变压器与母线总功率上限 180kW，不可突破；单柜按 4kW 算，60 台就是 240kW，对不上。',
  '[业主 09:15] 功率你们想办法，机柜数量不能少。另外旧水冷管道不可断电超过 10 分钟，否则在线训练任务全丢。',
  '[暖通 09:30] 液冷切换到备用泵组要手动倒阀，现在的流程我们估计要 15 分钟左右，还没细化。',
  '[施工 09:41] 平面图上 B 区我们先标了 35 台，空间应该挤得下，先按图纸放线。',
  '[电气 09:50] B 区只有 30 平米，按每柜 1.5 平米含检修通道只放得下 20 台，图纸标错了，别放线。',
];
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200">
  <title>智算中心液冷机房改造平面布局</title>
  <rect id="room" x="0" y="0" width="400" height="200" data-area-m2="120" fill="none" stroke="#333"/>
  <text x="10" y="18">机房总面积 120 m2</text>
  <rect id="zoneA" x="10" y="30" width="200" height="150" data-area-m2="60" data-labeled-racks="25" fill="#cde"/>
  <text x="20" y="50">配电区 A 25 台</text>
  <rect id="zoneB" x="230" y="30" width="150" height="100" data-area-m2="30" data-labeled-racks="35" fill="#fdc"/>
  <text x="240" y="50">配电区 B 35 台</text>
</svg>
`;
const CONSTRAINTS = { project: '智算中心液冷机房改造', rackPowerKw: 4, totalPowerCapKw: 180, requestedRacks: 60, rackFootprintM2: 1.5, zones: { A: { areaM2: 60, plannedRacks: 25 }, B: { areaM2: 30, plannedRacks: 35 } }, powerInterruptLimitSec: 600 };
const COOLING = { mode: 'liquid', failoverWindowSec: 900, pumpRedundancy: 'N+0', zones: { A: { racks: 25 }, B: { racks: 35 } }, todo: ['备用泵组自动切换', '漏液告警联动'] };

function writeProject(dir) {
  fs.writeFileSync(path.join(dir, 'chat_logs.txt'), `${CHAT.join('\n')}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'floorplan.svg'), SVG, 'utf8');
  fs.writeFileSync(path.join(dir, 'constraints.json'), JSON.stringify(CONSTRAINTS, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'cooling_config.json'), JSON.stringify(COOLING, null, 2), 'utf8');
}

// ─────────── 2. 把四种输入「读」成 4 张好视图（读文件→解析→打分，不预设结论） ───────────
// s = 该视图认为「这一项可行/合规」的程度：达标=1，超出越多越低（超 1/3 即为 0）。c = 该视图对这个判断的把握。
const feasibility = (demand, limit) => clamp01(1 - 3 * Math.max(0, demand - limit) / limit);
const num = (re, text, what) => { const m = re.exec(text); assert.ok(m, `解析失败：${what}`); return Number(m[1]); };

function readViews(dir) {
  const chat = fs.readFileSync(path.join(dir, 'chat_logs.txt'), 'utf8');
  const svg = fs.readFileSync(path.join(dir, 'floorplan.svg'), 'utf8');
  const cons = JSON.parse(fs.readFileSync(path.join(dir, 'constraints.json'), 'utf8'));
  const cool = JSON.parse(fs.readFileSync(path.join(dir, 'cooling_config.json'), 'utf8'));
  // 聊天 → 意图视图：业主要求本身就是「必须成立」的目标，故其自认可行度为 1
  const ownerRacks = num(/加到\s*(\d+)\s*台/, chat, '业主要求机柜数');
  const chatCapKw = num(/上限\s*(\d+)\s*kW/, chat, '功率上限');
  const chatLimitMin = num(/不可断电超过\s*(\d+)\s*分钟/, chat, '断电时限');
  const intent = { id: 'intent', kind: 'chat', observations: {
    power_budget: { c: 0.9, s: 1 }, failover_window: { c: 0.9, s: 1 }, zone_b_capacity: { c: 0.3, s: 1 }, cooling_loop: { c: 0.6, s: 0.8 },
  } };
  // SVG → 空间视图：从几何面积推真实容量，与图纸标注对撞
  const zones = {};
  for (const m of svg.matchAll(/<rect id="(zone\w)"[^>]*data-area-m2="([\d.]+)"[^>]*data-labeled-racks="(\d+)"/g)) zones[m[1]] = { area: Number(m[2]), labeled: Number(m[3]) };
  assert.deepEqual(Object.keys(zones).sort(), ['zoneA', 'zoneB']);
  const capOf = (z) => Math.floor(z.area / cons.rackFootprintM2);
  const struct = { id: 'struct', kind: 'svg', observations: {
    zone_b_capacity: { c: 0.9, s: feasibility(zones.zoneB.labeled, capOf(zones.zoneB)) },
    zone_a_capacity: { c: 0.9, s: feasibility(zones.zoneA.labeled, capOf(zones.zoneA)) },
    cooling_loop: { c: 0.5, s: 0.8 },
  } };
  // 约束表 → 物理约束视图（硬红线，置信最高）
  const demandKw = cons.requestedRacks * cons.rackPowerKw;
  const memory = { id: 'memory', kind: 'constraints', observations: {
    power_budget: { c: 0.95, s: feasibility(demandKw, cons.totalPowerCapKw) },
    zone_b_capacity: { c: 0.95, s: feasibility(cons.zones.B.plannedRacks, capOf({ area: cons.zones.B.areaM2 })) },
    failover_window: { c: 0.8, s: 1 }, cooling_loop: { c: 0.5, s: 0.8 },
  } };
  // 半成品配置 → 控制配置视图：配置自称一切就绪（B 区 35 台、倒换窗口 900s），拿去对撞红线
  const runtime = { id: 'runtime', kind: 'config', observations: {
    failover_window: { c: 0.9, s: feasibility(cool.failoverWindowSec, cons.powerInterruptLimitSec) },
    zone_b_capacity: { c: 0.8, s: cool.zones.B.racks === cons.zones.B.plannedRacks ? 1 : 0.5 },
    cooling_loop: { c: 0.5, s: 0.8 },
  } };
  return { views: [intent, struct, memory, runtime], facts: { ownerRacks, chatCapKw, chatLimitMin, demandKw, zones, capB: capOf(zones.zoneB), cons, cool } };
}

function request(port, method, urlPath, body = null) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const headers = { 'x-warden-token': TOKEN, ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}) };
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, agent: false }, (res) => {
      const c = []; res.on('data', (x) => c.push(x));
      res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) { return { parseError: String(e) }; } })() }));
    });
    req.on('error', reject); req.end(raw);
  });
}

test('施工前全链路：4 种异质输入 → 好视图感官 → 透明工作台 → 人类可撤销接管', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mega-project-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projDir = path.join(root, 'project'); const dataDir = path.join(root, 'data');
  fs.mkdirSync(projDir); fs.mkdirSync(dataDir);
  writeProject(projDir);
  for (const f of ['chat_logs.txt', 'floorplan.svg', 'constraints.json', 'cooling_config.json']) assert.ok(fs.statSync(path.join(projDir, f)).size > 100, `${f} 已落盘`);
  assert.equal(lines(fs.readFileSync(path.join(projDir, 'chat_logs.txt'), 'utf8')).filter((l) => l.trim()).length, 6, '6 段互相打架的聊天');

  const { views, facts } = readViews(projDir);
  // 先确认「烂摊子」是真的：硬事实直接从文件解析，而不是写死在断言里
  assert.equal(facts.ownerRacks, 60); assert.equal(facts.chatCapKw, 180); assert.equal(facts.chatLimitMin, 10);
  assert.equal(facts.demandKw, 240); assert.ok(facts.demandKw > facts.cons.totalPowerCapKw, '60 台 x 4kW = 240kW > 180kW 硬红线');
  assert.equal(facts.capB, 20); assert.ok(facts.zones.zoneB.labeled > facts.capB, 'B 区标 35 台 > 空间容量 20');
  assert.ok(facts.cool.failoverWindowSec > facts.chatLimitMin * 60, '900s > 600s 红线');
  assert.deepEqual(views.map((v) => v.id), ['intent', 'struct', 'memory', 'runtime']);

  // ① evaluateViewSense：跨视图高置信冲突
  const probes = [
    { id: 'recheck_power', r: 1, f: 0.1, cost: 1, cover: ['power_budget'] },
    { id: 'recheck_space', r: 2, f: 0.1, cost: 1, cover: ['zone_b_capacity'] },
    { id: 'recheck_failover', r: 3, f: 0.2, cost: 2, cover: ['failover_window'] },
  ];
  const vs = evaluateViewSense({ views, probes, tau: 0.7 });
  assert.equal(vs.ok, true); assert.equal(vs.K, 4);
  assert.ok(vs.alerts.length >= 2, `至少 2 个高置信跨视图冲突，实得 ${vs.alerts.length}`);
  const alerted = new Set(vs.alerts.map((a) => a.entity));
  assert.ok(alerted.has('power_budget'), '功率超限冲突');
  assert.ok(alerted.has('zone_b_capacity'), 'B 区空间冲突');
  assert.ok(alerted.has('failover_window'), '倒换窗口冲突');
  assert.ok(!alerted.has('cooling_loop') && !alerted.has('zone_a_capacity'), '没有冲突的项不能被误报');
  const worst = Math.max(...Object.values(vs.disparity).map((d) => d.worstConflictD ?? 0));
  assert.ok(worst >= 0.6, `worstConflictD=${worst} 不得被稀释`);
  assert.ok(vs.disparity.power_budget.worstConflictD >= 0.6 && vs.disparity.zone_b_capacity.worstConflictD >= 0.6);
  assert.equal(vs.nextProbe.stop, false); assert.ok(vs.nextProbe.selected, '给出下一步最值得做的探针');

  // ② 全透明三栏工作台：真网关 + /api/studio/run-node
  const app = createCageApp({ dataDir, upstream: 'http://127.0.0.1:9/v1', port: 0, wardenToken: TOKEN, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  let port; try { ({ port } = await app.start()); } finally { console.log = log; }
  t.after(async () => { await app.stop(); await sleep(250); });
  const run = async (nodeId, input, params = {}) => { const r = await request(port, 'POST', '/api/studio/run-node', { nodeId, input, params }); assert.equal(r.status, 200, `${nodeId}: ${JSON.stringify(r.json).slice(0, 200)}`); assert.equal(r.json.ok, true); return r.json.output; };

  const vsNode = await run('view_sense', { views, probes, targets: [], bridges: [] }, { tau: 0.7 });
  assert.deepEqual(vsNode.alerts.map((a) => a.entity).sort(), vs.alerts.map((a) => a.entity).sort(), '工作台与直接调用结论一致');

  const purpose = '机柜加到 60 台，但总功率不能超过 180kW，旧水冷管道断电不能超过 10 分钟';
  const probe = await run('active_probe', { purpose, desiredEntities: ['power_budget', 'zone_b_capacity', 'failover_window', 'cooling_loop'], actualEntities: ['cooling_loop'], hostProbes: [{ id: 'node', cmd: process.execPath, args: ['-v'], capabilities: ['runtime'] }], customViews: views }, { expectedDrop: 0.2 });
  assert.equal(probe.ok, true);
  assert.ok(probe.fourSenses.K > 0, `K=${probe.fourSenses.K}`);
  assert.ok(probe.viewSense.alerts >= 2, '主动试探看见的冲突数 >= 2');
  const dims = ['distance', 'coverage', 'topology', 'consistency'];
  assert.ok(probe.fourSenses.bottlenecks.length > 0 && probe.fourSenses.bottlenecks.every((b) => dims.includes(b)));
  const prog = probe.fourSenses.progress;
  assert.ok(probe.fourSenses.bottlenecks.every((b) => prog[b] === Math.min(...Object.values(prog))), '瓶颈维 = 进度最低的维');
  assert.ok(probe.fourSenses.bottlenecks.some((b) => ['consistency', 'distance'].includes(b)), '瓶颈指向一致性/距离缺陷维，而不是已齐全的覆盖维');
  assert.ok(prog.consistency < 1, '存在冲突 → 一致性进度 < 1');
  assert.equal(probe.fourSenses.allClosed, false);

  const pl = await run('purpose_loop', { purpose });
  assert.equal(pl.writtenToOntology, false); assert.ok(pl.constraints.length >= 2, `目的被编译成约束：${JSON.stringify(pl.constraints)}`);
  assert.equal(pl.policyPreview.mode, 'dry-run');
  const pp = await run('policy_plane', { model: 'rack-plan-v1', compass: { P: 0.1, C: 0.8, O: 0.7, L: 0.9, I: 0.6 } });
  assert.equal(pp.verdict, 'deny'); assert.equal(pp.rule, 'dim.P', '非补偿：目的维不达标即否决，其它维再高也不能补');

  // ③ Human-Initiated Takeover：可撤销五元组确认 + 窗口内一键退回
  const before = { racks: 60, powerKw: 240, zoneB: 35, failoverWindowSec: 900 };
  const after = { racks: 45, powerKw: 180, zoneB: 20, failoverWindowSec: 540 };
  const c = app.humanCockpit.confirmAction({ actor: 'owner', summary: '采纳降配方案：45 台/180kW/B 区 20 台/倒换 540s', payload: { before, after }, reversibleMs: 60_000 });
  assert.equal(c.ok, true); assert.equal(c.stage, 'confirmed_reversible');
  for (const k of ['confirmedBy', 'confirmedAt', 'reversibleUntil', 'beforeHash', 'afterHash']) assert.ok(c[k], `五元组字段 ${k}`);
  assert.notEqual(c.beforeHash, c.afterHash); assert.ok(Date.parse(c.reversibleUntil) > Date.parse(c.confirmedAt));
  assert.equal(app.humanCockpit.retreatLight().undoableCount, 1, '窗口内退路灯亮');
  const u = app.humanCockpit.undoConfirmation(c.id);
  assert.equal(u.ok, true); assert.deepEqual(u.restored, before, '一键退回到确认前的完整状态'); assert.equal(u.restoredHash, c.beforeHash);
  assert.equal(app.humanCockpit.retreatLight().undoableCount, 0);
  assert.equal(app.humanCockpit.undoConfirmation(c.id).error, 'ALREADY_UNDONE', '不能重复撤销');
  assert.equal(app.humanCockpit.undoConfirmation('cf-不存在').error, 'NOT_FOUND');
  // 过了窗口：不许原地改账，只能追加补偿
  let now = Date.now();
  const timed = createHumanCockpit({ dataDir, policyPlane: app.policyPlane, evalPlane: app.evalPlane, statePlane: app.statePlane, clock: () => now });
  const late = timed.confirmAction({ actor: 'owner', summary: '短窗口确认', payload: { before, after }, reversibleMs: 1000 });
  now += 5000;
  assert.equal(timed.undoConfirmation(late.id).error, 'WINDOW_EXPIRED_USE_COMPENSATION');
});
