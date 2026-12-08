// tests/closure_ledger.test.mjs — 防转移注意力·未闭环权重账本（全程跑在 os.tmpdir()，不碰仓库 data/）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  WEIGHT_ORDER, createClosureLedger, addOpenLoop, closeLoop, checkClosureGate,
  saveClosureLedger, loadClosureLedger, closureLedgerStatus,
} from '../core/closure_ledger.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const nlines = (p) => read(p).split('\n').length;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'closure-'));
const snapshot = (dir) => fs.readdirSync(dir).sort().map((f) => `${f}:${fs.statSync(path.join(dir, f)).size}`).join('|');
const L = (o = {}) => ({ id: 'L1', title: '落地账本', weight: 'MUST_CLOSE', verbatimRef: '#435 原话', ...o });

test('① 行数达标、零相对 import；world_facade 未被塞新核；三入口静态 import', () => {
  assert.ok(nlines('core/closure_ledger.mjs') <= 160, `${nlines('core/closure_ledger.mjs')} 行`);
  const src = read('core/closure_ledger.mjs');
  assert.deepEqual(src.match(/^\s*import\s.*from\s+['"]\.{1,2}\//gm) ?? [], []);
  assert.ok(!/closure_ledger/.test(read('core/world_facade.mjs')));
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs', 'tools/mcp_server.mjs']) {
    assert.match(read(f), /^import .*closure_ledger\.mjs['"];?$/m, f);
  }
  assert.match(read('tools/coder_microkernel_sources.mjs'), /id: 'closure_ledger'/);
  assert.ok(nlines('tools/mcp_server.mjs') <= 370, `${nlines('tools/mcp_server.mjs')} 行`);
  assert.deepEqual(WEIGHT_ORDER, { MUST_CLOSE: 3, HIGH: 2, NORMAL: 1 });
  assert.deepEqual(createClosureLedger(), { version: 1, loops: [], closed: [] });
});

test('② addOpenLoop：缺参数/缺 verbatimRef/非法权重拒收；同 id 只升不降', () => {
  const led = createClosureLedger();
  assert.deepEqual(addOpenLoop(led, L({ id: '' })), { ok: false, error: 'INVALID_OPEN_LOOP' });
  assert.deepEqual(addOpenLoop(led, L({ title: '' })), { ok: false, error: 'INVALID_OPEN_LOOP' });
  assert.deepEqual(addOpenLoop(led, L({ verbatimRef: '' })), { ok: false, error: 'INVALID_OPEN_LOOP' });
  assert.deepEqual(addOpenLoop(led, L({ weight: 'URGENT' })), { ok: false, error: 'INVALID_WEIGHT' });
  assert.deepEqual(addOpenLoop(led, L({ weight: 'toString' })), { ok: false, error: 'INVALID_WEIGHT' });
  assert.equal(led.loops.length, 0);
  assert.equal(addOpenLoop(led, L({ weight: 'NORMAL' })).loop.weight, 'NORMAL');
  assert.equal(addOpenLoop(led, L({ weight: 'HIGH' })).loop.weight, 'HIGH'); // 升
  assert.equal(addOpenLoop(led, L({ weight: 'NORMAL' })).loop.weight, 'HIGH'); // 降无效
  assert.equal(addOpenLoop(led, L({ weight: 'MUST_CLOSE' })).loop.weight, 'MUST_CLOSE');
  assert.equal(led.loops.length, 1);
  assert.equal(addOpenLoop(led).ok, false); // 无参数不抛错
  // 升权才记 upgradedAt；同权重重复登记不改动（杀 > 改 >= 的变异体）
  const l2 = createClosureLedger();
  addOpenLoop(l2, L({ weight: 'HIGH', now: 1 }));
  addOpenLoop(l2, L({ weight: 'HIGH', now: 2 }));
  assert.equal(l2.loops[0].upgradedAt, undefined);
  assert.equal(l2.loops[0].openedAt, 1);
  addOpenLoop(l2, L({ weight: 'MUST_CLOSE', now: 3 }));
  assert.equal(l2.loops[0].upgradedAt, 3);
  // 非法账本：三个函数都不抛错，返回 INVALID_LEDGER / 放行空闸（杀首个 if 守卫失效的变异体）
  for (const bad of [null, undefined, {}, { loops: [] }, { loops: 'x', closed: [] }]) {
    assert.deepEqual(addOpenLoop(bad, L()), { ok: false, error: 'INVALID_LEDGER' });
    assert.deepEqual(closeLoop(bad, 'L1', { evidenceRef: 'x' }), { ok: false, error: 'INVALID_LEDGER' });
    assert.equal(checkClosureGate(bad).canSwitchTopic, true);
  }
});

test('③ closeLoop：缺 evidenceRef 拒收；带证据勾销并移入 closed', () => {
  const led = createClosureLedger();
  addOpenLoop(led, L()); addOpenLoop(led, L({ id: 'L2', weight: 'HIGH' }));
  assert.deepEqual(closeLoop(led, 'L1'), { ok: false, error: 'MISSING_EVIDENCE_REF' });
  assert.deepEqual(closeLoop(led, 'L1', { evidenceRef: '   ' }), { ok: false, error: 'MISSING_EVIDENCE_REF' });
  assert.equal(led.loops.length, 2);
  assert.deepEqual(closeLoop(led, 'NOPE', { evidenceRef: 'x' }), { ok: false, error: 'LOOP_NOT_FOUND' });
  assert.deepEqual(closeLoop(led, 'L1', { evidenceRef: 'tests/closure_ledger.test.mjs 全绿', now: 42 }), { ok: true, id: 'L1', remainingOpen: 1 });
  assert.equal(led.closed.length, 1);
  assert.equal(led.closed[0].evidenceRef, 'tests/closure_ledger.test.mjs 全绿');
  assert.equal(led.closed[0].closedAt, 42);
  assert.deepEqual(led.loops.map((l) => l.id), ['L2']);
  assert.equal(closeLoop(led, 'L1', { evidenceRef: 'x' }).error, 'LOOP_NOT_FOUND'); // 已闭环不可重复勾销
});

test('④ checkClosureGate：MUST_CLOSE 挡切题；收口后放行；磁盘原子往返一致', () => {
  const led = createClosureLedger();
  assert.deepEqual(checkClosureGate(led), { ok: true, canSwitchTopic: true, tension: 0, blockingLoops: [], directive: 'ALL_REQUIRED_CLOSED' });
  addOpenLoop(led, L({ id: 'A', weight: 'MUST_CLOSE' })); addOpenLoop(led, L({ id: 'B', weight: 'HIGH' })); addOpenLoop(led, L({ id: 'C', weight: 'NORMAL' }));
  const g = checkClosureGate(led);
  assert.equal(g.canSwitchTopic, false); assert.equal(g.tension, 3); assert.deepEqual(g.blockingLoops.map((l) => l.id), ['A']);
  assert.match(g.directive, /禁止转移注意力/);
  const g2 = checkClosureGate(led, { minBlockingWeight: 'HIGH' });
  assert.equal(g2.tension, 5); assert.equal(g2.blockingLoops.length, 2);
  const dir = tmp(); const file = path.join(dir, 'sub', 'closure_ledger.json');
  assert.deepEqual(loadClosureLedger(file), createClosureLedger()); // 缺文件=空账本
  assert.equal(saveClosureLedger(file, led).ok, true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['closure_ledger.json']); // 无 .tmp 残留
  assert.deepEqual(loadClosureLedger(file), led);
  fs.writeFileSync(file, '{坏json'); assert.deepEqual(loadClosureLedger(file), createClosureLedger());
  assert.equal(saveClosureLedger(file, { nope: 1 }).ok, false);
  for (const id of ['A', 'B', 'C']) closeLoop(led, id, { evidenceRef: `ev-${id}` });
  assert.deepEqual(checkClosureGate(led), { ok: true, canSwitchTopic: true, tension: 0, blockingLoops: [], directive: 'ALL_REQUIRED_CLOSED' });
});

async function withApi(dir, fn) {
  const api = createWorldAdminApi({ dataDir: dir, rootDir: ROOT });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.statusCode = 404; res.end(); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { await new Promise((r) => srv.close(r)); }
}
const mcpCall = (dir, args = {}) => {
  const r = handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'closure_ledger_status', arguments: args } }, { dataDir: dir, rootDir: ROOT });
  const c = r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
  return c;
};

test('⑤ HTTP 端点与 MCP 工具真实可调、不写盘；真通电体检', async () => {
  const dir = tmp();
  await withApi(dir, async (base) => {
    const empty = await (await fetch(`${base}/api/world/closure-ledger`)).json();
    assert.equal(empty.readOnly, true); assert.equal(empty.persisted, false); assert.equal(empty.closureGate.canSwitchTopic, true);
    assert.deepEqual(fs.readdirSync(dir), []); // 空目录请求后仍是空的
    const led = createClosureLedger(); addOpenLoop(led, L());
    saveClosureLedger(path.join(dir, 'closure_ledger.json'), led);
    const before = snapshot(dir);
    const got = await (await fetch(`${base}/api/world/closure-ledger`)).json();
    assert.equal(got.persisted, true); assert.equal(got.closureGate.canSwitchTopic, false); assert.equal(got.closureGate.tension, 3);
    assert.equal(snapshot(dir), before);
  });
  assert.ok(MCP_TOOLS.some((t) => t.name === 'closure_ledger_status'));
  const before = snapshot(dir);
  const m = mcpCall(dir);
  assert.equal(m.closureGate.canSwitchTopic, false); assert.equal(m.open[0].id, 'L1');
  assert.equal(mcpCall(dir, { minBlockingWeight: 'NORMAL' }).closureGate.tension, 3);
  assert.equal(snapshot(dir), before);
  const emptyDir = tmp(); assert.equal(mcpCall(emptyDir).closureGate.canSwitchTopic, true); assert.deepEqual(fs.readdirSync(emptyDir), []);
  assert.equal(closureLedgerStatus(dir).open.length, 1);
  const h = checkArchitectureHealth(ROOT);
  assert.ok(!JSON.stringify(h.orphans ?? []).includes('closure_ledger'), 'closure_ledger 不能是孤儿');
  assert.deepEqual(h.fakeWired ?? [], []);
});

test('⑥ caged_coder 的 ALGEDONIC_HALT / max_steps_reached 出口都带 closureGate（防再漏）', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'tools', 'caged_coder.mjs'), 'utf8').split('\n');
  // 出口已收束到 finalizeResult：各出口必须走它，且它的公共尾巴里带 closureGate（一处保证，不再逐出口手抄）
  const fin = lines.filter((l) => l.includes('const finalizeResult ='));
  assert.equal(fin.length, 1, 'finalizeResult 应恰好定义 1 处');
  assert.match(fin[0], /closureGate:\s*closureNow\(\)/, 'finalizeResult 必须带 closureGate: closureNow()');
  const halt = lines.filter((l) => l.includes("error: 'ALGEDONIC_HALT'") && /\breturn\b/.test(l));
  assert.equal(halt.length, 1, 'ALGEDONIC_HALT 返回处应恰好 1 处');
  assert.match(halt[0], /return finalizeResult\(/, 'ALGEDONIC_HALT 必须经 finalizeResult 出口');
  // events.push({ ..., error: 'max_steps_reached' }) 只是事件记录不是出口，只统计 return 行
  const maxSteps = lines.filter((l) => l.includes("error: 'max_steps_reached'") && /\breturn\b/.test(l));
  assert.equal(maxSteps.length, 1, 'max_steps_reached 返回处应恰好 1 处');
  assert.match(maxSteps[0], /return finalizeResult\(/);
});
