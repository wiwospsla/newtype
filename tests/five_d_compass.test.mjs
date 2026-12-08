// tests/five_d_compass.test.mjs — 五维定位罗盘：核 + HTTP + MCP + UI + 真通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { locateOnFiveD, projectNextStates, buildCompass } from '../core/five_d_compass.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `fived-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const q = (o) => locateOnFiveD(o).quadrant;

test('① 核 <=175 行、零相对 import；world_facade 未被碰', () => {
  const src = read('core/five_d_compass.mjs');
  assert.ok(src.split('\n').length <= 175, `${src.split('\n').length} 行`);
  assert.ok(!/^\s*import\s[^;]*from\s+['"]\./m.test(src) && !/\bimport\(|require\(/.test(src), '零相对 import');
  assert.ok(!read('core/world_facade.mjs').includes('five_d_compass'), 'world_facade 不许引用罗盘');
});

test('② locateOnFiveD：4 象限 + 不完整态 VoI 探针 + 空输入拒收 + 五维不压一维', () => {
  assert.deepEqual(locateOnFiveD({}), { ok: false, error: 'EMPTY_EVENT' });
  assert.deepEqual(locateOnFiveD({ missingSlots: ['x'] }), { ok: false, error: 'EMPTY_EVENT' }, '只有缺口没有事件也拒收');
  const blind = locateOnFiveD({ eventText: '线上挂了', knownFacts: ['a'], missingSlots: ['!db', 'b', { slot: 'cheap', value: 0.9, cost: 0.05 }] });
  assert.equal(blind.quadrant, 'BLIND_SPOT'); assert.equal(blind.vector.C, 0.25);
  assert.equal(blind.highestVoIProbe.slot, 'cheap', '取 VoI 最高的 1 个'); assert.ok(blind.highestVoIProbe.epistemicProbe.includes('cheap'));
  const tie = locateOnFiveD({ eventText: '线上挂了', missingSlots: ['first', 'second'] });
  assert.equal(tie.highestVoIProbe.slot, 'first', 'VoI 并列时取先出现的');
  assert.ok(blind.missingSlots.includes('!db') && blind.warnings.some((w) => w.includes('关键盲区')));
  assert.equal(locateOnFiveD({ eventText: 'x', missingSlots: ['!k'], profile: { C: 1 } }).quadrant, 'BLIND_SPOT', '关键盲区即使 C 高也算盲区');
  assert.equal(q({ eventText: '短', profile: { C: 0.49, P: 0.9, O: 0.1, L: 0.9 } }), 'BLIND_SPOT');
  const dead = locateOnFiveD({ eventText: '打算 rm -rf data', negativeHints: ['rm -rf'] });
  assert.equal(dead.quadrant, 'DEAD_END'); assert.ok(dead.warnings[0].startsWith('🔴') && dead.warnings[0].includes('绕行'));
  assert.equal(q({ eventText: 'x', profile: { C: 1, P: 0.9, O: 0.2, L: 0.29 } }), 'DEAD_END');
  assert.equal(q({ eventText: 'x', profile: { C: 1, P: 0.9, O: 0.2, L: 0.3 } }), 'TRADEOFF_CHOICE', 'L=0.3 恰好不算断头路（但 L<0.5 也不算顺手）');
  const ready = locateOnFiveD({ eventText: '改配置', knownFacts: ['a', 'b', 'c'], availableTools: ['read_file', 'edit_file', 'z'] });
  assert.equal(ready.quadrant, 'HIGH_VALUE_READY'); assert.deepEqual(ready.readyTools, ['read_file', 'edit_file']);
  assert.equal(q({ eventText: 'x', knownFacts: ['a', 'b'], missingSlots: ['c', 'd'], availableTools: ['t'] }), 'HIGH_VALUE_READY', 'C=0.5 恰好不算盲区');
  const edge = { C: 1, P: 0.6, O: 0.5, L: 0.5 };
  assert.equal(q({ eventText: 'x', profile: edge }), 'HIGH_VALUE_READY', '三条边界恰好都算顺手');
  for (const k of ['P', 'O', 'L']) assert.equal(q({ eventText: 'x', profile: { ...edge, [k]: k === 'O' ? 0.51 : k === 'P' ? 0.59 : 0.49 } }), 'TRADEOFF_CHOICE', k);
  const trade = locateOnFiveD({ eventText: 'x', profile: { C: 0.8, P: 0.3, O: 0.9, L: 0.8 }, budgetI: 0.4 });
  assert.equal(trade.quadrant, 'TRADEOFF_CHOICE'); assert.ok(trade.agencyPrompt.includes('决定权在你') && trade.agencyPrompt.includes('I=0.4'));
  assert.deepEqual(Object.keys(trade.vector).sort(), ['C', 'I', 'L', 'O', 'P']); assert.equal(trade.vector.I, 0.4);
  assert.ok(!('score' in trade) && !('total' in trade) && Object.values(trade.vector).every((v) => typeof v === 'number'));
  assert.equal(locateOnFiveD({ eventText: 'x' }).vector.I, 0.6, 'budgetI 默认 0.6');
});

test('③ projectNextStates：撞死路 / 可逆退路 / 成功与风险后态', () => {
  const r = projectNextStates({ currentSummary: '库坏了', negativePatterns: ['rm -rf'], actions: [
    { id: 'wipe', label: 'rm -rf data', costO: 0.9, reversible: false, touches: ['data'] },
    { id: 'edit', label: '改配置', costO: 0.2, touches: ['cfg'] },
    { id: 'mid', label: 'm', costO: 0.5 }, { id: 'hi', label: 'h', costO: 0.61 }, { id: 'b6', label: 'b', costO: 0.6 }] });
  assert.equal(r.ok, true); const [w, e, m, h, b6] = r.branches;
  assert.equal(w.hitsDeadEnd, true); assert.equal(w.rollbackPlan.available, false);
  assert.equal(w.likelySuccess.odds, 'LOW'); assert.equal(w.likelyRisk.level, 'HIGH');
  assert.equal(e.hitsDeadEnd, false); assert.equal(e.rollbackPlan.available, true);
  assert.equal(e.likelySuccess.odds, 'HIGH'); assert.equal(e.likelyRisk.level, 'LOW');
  assert.equal(m.likelySuccess.odds, 'HIGH'); assert.equal(h.likelySuccess.odds, 'MEDIUM');
  assert.equal(h.likelyRisk.level, 'MEDIUM'); assert.equal(b6.likelyRisk.level, 'LOW');
  assert.ok(e.likelySuccess.state.includes('库坏了') && e.likelyRisk.state);
  assert.deepEqual(projectNextStates({}), { ok: true, branches: [] });
  assert.equal(buildCompass({ eventText: '删库 rm -rf' }, ['rm -rf']).whatIf.branches[0].hitsDeadEnd, true);
  assert.deepEqual(buildCompass({}), { ok: false, error: 'EMPTY_EVENT' });
});

test('④ HTTP /api/world/compass 与 MCP five_d_locate：真可调、带入负空间雷区、不写盘；UI 接线', async (t) => {
  const dir = tmp('api');
  fs.writeFileSync(path.join(dir, 'negative_space.json'), JSON.stringify({ taboos: [{ pattern: 'rm -rf' }], antiChains: [] }));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const a = await getJson(port, `/api/world/compass?event=${encodeURIComponent('准备 rm -rf data')}&budgetI=0.7`);
  assert.equal(a.status, 200); assert.equal(a.json.quadrant, 'DEAD_END'); assert.equal(a.json.negativeHintsLoaded, 1); assert.equal(a.json.vector.I, 0.7);
  assert.equal(a.json.whatIf.branches[0].hitsDeadEnd, true);
  const b = await getJson(port, `/api/world/compass?event=x&missing=${encodeURIComponent('!db,b')}&facts=a`);
  assert.equal(b.json.quadrant, 'BLIND_SPOT'); assert.ok(b.json.highestVoIProbe.epistemicProbe);
  assert.equal((await getJson(port, '/api/world/compass')).status, 400);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, 'GET 不写盘');
  const call = (id, args) => handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'five_d_locate', arguments: args } }, { dataDir: dir, rootDir: root });
  const m = call(1, { eventText: '准备 rm -rf data' }); const pl = JSON.parse(m.result.content[0].text);
  assert.equal(pl.quadrant, 'DEAD_END'); assert.equal(pl.whatIf.branches[0].hitsDeadEnd, true);
  assert.equal(call(2, {}).result.isError, true, '空事件标 isError');
  assert.ok(MCP_TOOLS.length >= 9 && MCP_TOOLS.some((x) => x.name === 'five_d_locate'));
  assert.ok(read('tools/mcp_server.mjs').split('\n').length <= 225);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, 'MCP 不写盘');
  const html = read('cage-app/user_ui.html');
  for (const s of ['/api/world/compass', '/api/world/governor-brief', '/api/world/microkernel', '/api/world/vsm', '对，就这么干', '不对，我补充']) assert.ok(html.includes(s), s);
  for (const id of ['advancedDrawer', 'dossierDrawer', 'quotesDrawer', 'pluginsDrawer', 'toggleDrawer', 'viewHard']) assert.ok(html.includes(id), `Hard 面板 ${id} 仍在`);
});

test('⑤ 真通电：core 无反向依赖 / 无孤儿 / 无假接入', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
