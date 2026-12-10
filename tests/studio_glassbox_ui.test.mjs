// tests/studio_glassbox_ui.test.mjs — Glass-Box Studio 三栏透明工作台：页面 / 目录 / 7 模块真跑 / 红线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_IDS = ['active_probe', 'view_sense', 'cockpit_search', 'purpose_loop', 'policy_plane', 'state_plane', 'host_tools'];
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const json = (r) => JSON.parse(r.text);

test('Glass-Box Studio 端到端：页面 / 目录 / 7 模块真跑 / 红线', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-glassbox-'));
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), JSON.stringify([{ id: 'E1', scene: '运行 node --test 测试验证', trap: '只看退出码', howToSucceed: '核对全绿', hits: 1, createdAt: '2026-12-01T00:00:00Z' }]));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  // ① 页面
  const page = await call(port, 'GET', '/studio');
  assert.equal(page.status, 200);
  assert.ok(page.type.includes('text/html'));
  for (const id of ['panelInput', 'panelParams', 'panelOutput', 'studioLocateInput', 'moduleFilter', 'studioSidebar', 'runNodeBtn']) assert.ok(page.text.includes(`id="${id}"`), id);
  assert.ok(!/https?:\/\//.test(page.text), '页面不得引用任何外部地址/CDN');

  // ② 目录
  const cat = await call(port, 'GET', '/api/studio/catalog');
  assert.equal(cat.status, 200);
  const catalog = json(cat);
  assert.equal(catalog.ok, true);
  assert.deepEqual(catalog.nodes.map((n) => n.id).sort(), [...NODE_IDS].sort());
  for (const n of catalog.nodes) {
    assert.ok(n.group && n.name && n.desc, `${n.id} 元信息`);
    assert.ok(catalog.groups.includes(n.group), `${n.id} 分组`);
    assert.ok(n.input && typeof n.input === 'object', `${n.id} 默认 input 模板`);
    assert.ok(Array.isArray(n.params) && n.params.length > 0, `${n.id} params`);
    for (const p of n.params) assert.ok(p.key && p.label && ['range', 'number', 'switch', 'select'].includes(p.type) && 'default' in p, `${n.id}.${p.key}`);
  }
  const keys = (id) => catalog.nodes.find((n) => n.id === id).params.map((p) => p.key);
  assert.ok(keys('view_sense').includes('tau') && keys('active_probe').includes('expectedDrop'));
  assert.ok(['cleanOnly', 'severity', 'sort'].every((k) => keys('cockpit_search').includes(k)));

  // ③ 逐一真跑 7 个模块
  for (const n of catalog.nodes) {
    const params = Object.fromEntries(n.params.map((p) => [p.key, p.default]));
    const r = await call(port, 'POST', '/api/studio/run-node', { nodeId: n.id, input: n.input, params });
    assert.equal(r.status, 200, `${n.id}: ${r.text.slice(0, 200)}`);
    const j = json(r);
    assert.equal(j.ok, true, n.id);
    assert.equal(j.nodeId, n.id);
    assert.ok(j.durationMs >= 0, n.id);
    assert.deepEqual(j.inputEcho, n.input);
    assert.ok(j.paramsEcho && typeof j.paramsEcho === 'object');
    assert.ok(j.output && Object.keys(j.output).length > 0, `${n.id} output 非空`);
  }
  // 参数真生效：tau 被夹到 [0.1,1]；非法值回落默认
  const tauRun = json(await call(port, 'POST', '/api/studio/run-node', { nodeId: 'view_sense', input: catalog.nodes.find((n) => n.id === 'view_sense').input, params: { tau: 99, c0: 'x' } }));
  assert.equal(tauRun.paramsEcho.tau, 1);
  assert.equal(tauRun.paramsEcho.c0, 0.5);
  // 未知节点 404；坏 JSON 400
  assert.equal((await call(port, 'POST', '/api/studio/run-node', { nodeId: 'nope' })).status, 404);
  const bad = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/studio/run-node', method: 'POST', agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end('{bad');
  });
  assert.equal(bad, 400);

  // ④ 红线
  const ui = fs.readFileSync(path.join(root, 'cage-app', 'user_ui.html'), 'utf8');
  assert.ok(ui.includes('id="studioLink"') && ui.includes('href="/studio"'));
  for (const id of ['summonBar', 'summonQuick', 'summonInput', 'summonBtn', 'globalSearchInput', 'expertToggle']) assert.ok(ui.includes(`id="${id}"`), `既有 DOM ID ${id} 仍在`);
  assert.ok(fs.existsSync(path.join(root, 'DESIGN.md')));
  const pack = fs.readFileSync(path.join(root, 'tools', 'pack_release.mjs'), 'utf8');
  assert.ok(pack.includes("'DESIGN.md'"));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  const facade = path.join(root, 'core', 'world_facade.mjs');
  if (fs.existsSync(facade)) {
    const fSrc = fs.readFileSync(facade, 'utf8');
    assert.ok(!fSrc.includes('studio') && fSrc.split(/\r?\n/).length <= 220, 'world_facade.mjs 未被改动或膨胀');
  }
  for (const f of ['studio_catalog.mjs']) {
    const src = fs.readFileSync(path.join(root, 'cage-app', f), 'utf8');
    assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), `${f} 不得有空 catch`);
    assert.ok(!/split\('\\n'\)/.test(src));
  }
});
