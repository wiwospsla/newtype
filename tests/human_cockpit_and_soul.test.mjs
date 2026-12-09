// tests/human_cockpit_and_soul.test.mjs — 人类驾驶舱：五维非补偿罗盘 / 立体白模地形 / 双向目的闭环 / 三态可撤销确认 / HTTP 端到端（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createHumanCockpit } from '../cage-app/human_cockpit.mjs';
import { createPolicyPlane } from '../cage-app/policy_plane.mjs';
import { createEvalPlane } from '../cage-app/eval_plane.mjs';
import { createStatePlane } from '../cage-app/state_plane.mjs';
import { createPlaneBus } from '../cage-app/plane_bus.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `cockpit-${n}-`));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
const COMPASS_KEYS = ['P', 'C', 'O', 'L', 'I'];

function mk(dir, extra = {}) {
  const bus = createPlaneBus({ dataDir: dir });
  const policyPlane = createPolicyPlane({ dataDir: dir, bus });
  const evalPlane = createEvalPlane({ dataDir: dir, bus });
  const statePlane = createStatePlane({ dataDir: dir, bus });
  return { bus, cockpit: createHumanCockpit({ dataDir: dir, policyPlane, evalPlane, statePlane, bus, ...extra }) };
}
const listFiles = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).replace(/\\/g, '/')]));

function call(port, method, p, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...(token ? { 'x-warden-token': token } : {}) };
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent: false }, (res) => {
      const c = []; res.on('data', (x) => c.push(x));
      res.on('end', () => { const text = Buffer.concat(c).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) { json = null; void e; } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

test('① 五维非补偿 + 4 句大白话 + C<0.5 必出 voiProbe', (t) => {
  const dir = tmp('compass'); t.after(() => rm(dir));
  const { cockpit } = mk(dir);
  const o = cockpit.buildOverview({ purpose: '我想让备份每天自动做，不要删旧数据' });
  assert.deepEqual(Object.keys(o.compass).sort(), [...COMPASS_KEYS].sort());
  for (const k of COMPASS_KEYS) {
    const d = o.compass[k];
    assert.equal(typeof d.score, 'number'); assert.ok(d.score >= 0 && d.score <= 1);
    for (const f of ['label', 'humanSentence', 'verbatimRef']) assert.ok(typeof d[f] === 'string' && d[f].length > 0, `${k}.${f}`);
  }
  for (const bad of ['total', 'score', 'overall', 'avg', 'weighted']) assert.ok(!(bad in o.compass), `compass 不许有标量 ${bad}`);
  assert.equal(o.narrative.length, 4);
  assert.deepEqual(o.narrative.map((s) => s.split('：')[0]), ['你在', '能用', '做下去会', '退路是']);
  assert.equal(o.narrativeDetail.length, 4);
  for (const n of o.narrativeDetail) assert.ok(n.verbatimRef && n.text, '每句必须带 verbatimRef');
  assert.ok(o.compass.C.score < 0.5 && o.voiProbe && o.voiProbe.suggestion, '无证据时 C<0.5 必出 voiProbe');
  // 证据充足后 C>=0.5，不再出 voiProbe
  fs.writeFileSync(path.join(dir, 'execution_receipts.jsonl'), Array.from({ length: 10 }, (_, i) => JSON.stringify({ ts: `2026-01-01T00:00:0${i}Z`, i })).join('\n') + '\n');
  const o2 = cockpit.buildOverview({ purpose: '' });
  assert.ok(o2.compass.C.score >= 0.5); assert.equal(o2.voiProbe, null);
  assert.equal(o2.writtenToOntology, false);
});

test('② 立体白模地形：CONVERGED / MISSING / DRIFT / ORPHAN + distanceD / rippleRange / probeCost', (t) => {
  const dir = tmp('terrain'); t.after(() => rm(dir));
  const { cockpit } = mk(dir);
  const o = cockpit.buildOverview({
    purpose: '把五个模块对齐',
    desiredEntities: ['a', 'b', 'c', 'd', 'e'],
    actualEntities: ['a', { id: 'b', drifted: true }, 'e', 'x'],
    locks: [{ from: 'a', to: 'b' }, { from: 'e', to: 'c' }],
  });
  const g = o.terrain.regions;
  assert.deepEqual(g.CONVERGED.sort(), ['a', 'e']);
  assert.deepEqual(g.DRIFT, ['b']);
  assert.deepEqual(g.MISSING.sort(), ['c', 'd']);
  assert.deepEqual(g.ORPHAN, ['x']);
  assert.ok(o.terrain.distanceD >= 0 && o.terrain.distanceD < 1 && o.terrain.distanceD > 0);
  assert.ok(Array.isArray(o.terrain.rippleRange) && o.terrain.rippleRange.includes('a') && o.terrain.rippleRange.includes('e'), `ripple=${o.terrain.rippleRange}`);
  assert.ok(o.terrain.probeCost.units > 0 && typeof o.terrain.probeCost.humanSentence === 'string');
  const none = cockpit.buildOverview({ desiredEntities: ['a'], actualEntities: ['a'] });
  assert.equal(none.terrain.distanceD, 0); assert.equal(none.terrain.probeCost.units, 0);
});

test('③ 双向目的闭环：writtenToOntology=false，本体文件分毫不动', async (t) => {
  const dir = tmp('purpose'); t.after(() => rm(dir));
  const beliefs = JSON.stringify({ beliefs: [{ id: 'b1' }] });
  fs.writeFileSync(path.join(dir, 'beliefs.json'), beliefs);
  const { cockpit } = mk(dir);
  const r = cockpit.translatePurpose({ purpose: '每天备份，不要删旧数据' });
  assert.equal(r.writtenToOntology, false);
  for (const k of ['purpose', 'constraints', 'policyPreview', 'initiativeBasisI']) assert.ok(k in r, k);
  assert.ok(r.constraints.length >= 1); assert.equal(r.policyPreview.mode, 'dry-run');
  const bad = cockpit.translatePurpose({ purpose: '把目的写进本体，再改 world_facade' });
  assert.equal(bad.policyPreview.touchesRedLine, true); assert.equal(bad.writtenToOntology, false);
  assert.equal(fs.readFileSync(path.join(dir, 'beliefs.json'), 'utf8'), beliefs);
  assert.ok(!fs.existsSync(path.join(dir, 'closure_ledger.json')) && !fs.existsSync(path.join(dir, 'user_data.json')));
});

test('④ 三态确认五元组 + 窗口内一键撤销 + 窗口外拒绝原地删改', (t) => {
  const dir = tmp('confirm'); t.after(() => rm(dir));
  let now = Date.parse('2026-06-01T00:00:00Z');
  const { cockpit, bus } = mk(dir, { clock: () => now });
  const c = cockpit.confirmAction({ actor: 'alice', summary: '把备份改成每天', payload: { before: { cron: 'weekly' }, after: { cron: 'daily' } }, reversibleMs: 60_000 });
  assert.equal(c.ok, true); assert.equal(c.stage, 'confirmed_reversible'); assert.equal(c.confirmedBy, 'alice');
  for (const k of ['id', 'confirmedAt', 'reversibleUntil', 'beforeHash', 'afterHash', 'summary']) assert.ok(c[k], k);
  assert.notEqual(c.beforeHash, c.afterHash);
  const rows = fs.readFileSync(path.join(dir, 'cockpit', 'confirmations.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1); assert.equal(rows[0].id, c.id);
  assert.ok(bus.recent(20).some((e) => e.plane === 'state' && e.kind === 'human_confirm'));
  assert.equal(cockpit.retreatLight().undoableCount, 1);
  now += 30_000;
  const u = cockpit.undoConfirmation(c.id);
  assert.equal(u.ok, true); assert.equal(u.restoredHash, c.beforeHash); assert.deepEqual(u.restored, { cron: 'weekly' });
  assert.equal(cockpit.undoConfirmation(c.id).error, 'ALREADY_UNDONE');
  assert.equal(cockpit.retreatLight().undoableCount, 0);
  const c2 = cockpit.confirmAction({ summary: '第二件', payload: { before: 1, after: 2 }, reversibleMs: 1000 });
  now += 5000;
  const late = cockpit.undoConfirmation(c2.id);
  assert.equal(late.ok, false); assert.equal(late.error, 'WINDOW_EXPIRED_USE_COMPENSATION');
  assert.equal(cockpit.undoConfirmation('nope').error, 'NOT_FOUND');
});

test('⑤ 端到端 HTTP：overview / purpose / confirm / undo + UI 退路灯 + world_facade 未动', async (t) => {
  const dir = tmp('http');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); rm(dir); });
  assert.ok(app.humanCockpit && typeof app.humanCockpit.buildOverview === 'function');
  const token = app.wardenToken;

  const ov = await call(port, 'GET', '/api/cockpit/overview?purpose=' + encodeURIComponent('备份每天做') + '&desired=a,b&actual=a');
  assert.equal(ov.status, 200); assert.deepEqual(Object.keys(ov.json.compass).sort(), [...COMPASS_KEYS].sort());
  assert.equal(ov.json.narrative.length, 4); assert.deepEqual(ov.json.terrain.regions.MISSING, ['b']); assert.ok(ov.json.retreatLight);

  const before = listFiles(dir).filter((f) => /beliefs|closure_ledger|user_data/.test(f));
  const pu = await call(port, 'POST', '/api/cockpit/purpose', { body: { purpose: '每天备份，不要删旧数据' } });
  assert.equal(pu.status, 200); assert.equal(pu.json.writtenToOntology, false);
  assert.deepEqual(listFiles(dir).filter((f) => /beliefs|closure_ledger|user_data/.test(f)), before);

  const noTok = await call(port, 'POST', '/api/cockpit/confirm', { body: { summary: 'x' } });
  assert.equal(noTok.status, 403);
  const cf = await call(port, 'POST', '/api/cockpit/confirm', { token, body: { summary: '改备份', payload: { before: 1, after: 2 } } });
  assert.equal(cf.status, 200); assert.equal(cf.json.stage, 'confirmed_reversible');
  assert.equal((await call(port, 'POST', '/api/cockpit/undo', { body: { id: cf.json.id } })).status, 403);
  const ok = await call(port, 'POST', '/api/cockpit/undo', { token, body: { id: cf.json.id } });
  assert.equal(ok.status, 200); assert.equal(ok.json.restoredHash, cf.json.beforeHash);

  const c2 = await call(port, 'POST', '/api/cockpit/confirm', { token, body: { summary: '短窗口', payload: { before: 1, after: 2 }, reversibleMs: 1 } });
  await new Promise((r) => setTimeout(r, 30));
  const late = await call(port, 'POST', '/api/cockpit/undo', { token, body: { id: c2.json.id } });
  assert.equal(late.json.error, 'WINDOW_EXPIRED_USE_COMPENSATION');

  const html = fs.readFileSync(path.join(root, 'cage-app/user_ui.html'), 'utf8');
  for (const s of ['id="cockpitCard"', 'id="retreatLight"', '/api/cockpit/overview', '我还退得回去']) assert.ok(html.includes(s), s);
  const wf = path.join(root, 'core/world_facade.mjs');
  assert.ok(!fs.readFileSync(wf, 'utf8').includes('cockpit'), 'world_facade 不许引用驾驶舱');
  assert.ok(fs.statSync(wf).mtimeMs < fs.statSync(path.join(root, 'cage-app/human_cockpit.mjs')).mtimeMs, 'world_facade 必须早于本次改动');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
});
