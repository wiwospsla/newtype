// tests/human_workspace_ui.test.mjs — 人感定制工作台：一句话解析 / 页面 / 统御官 L0–L3 / 红线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { compileWorkspaceSpec } from '../cage-app/workspace_engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});

test('compileWorkspaceSpec：三种典型一句话定制', () => {
  const a = compileWorkspaceSpec('大字号暖色极简，去掉参数');
  assert.equal(a.ok, true);
  assert.deepEqual([a.spec.theme, a.spec.mode, a.spec.defaultLevel, a.spec.fontSize], ['warm', 'calm', 'L0', 18]);
  assert.ok(!a.spec.widgets.includes('param_knobs') && a.spec.widgets.includes('governor_chat'));
  assert.match(a.humanSummary, /18/);

  const b = compileWorkspaceSpec('护眼暗色工程师 Hard 瀑布流，看监控和细节');
  assert.deepEqual([b.spec.theme, b.spec.mode, b.spec.defaultLevel, b.spec.fontSize], ['dark', 'hard', 'L2', 16]);
  assert.equal(b.spec.widgets[0], 'live_monitor');
  assert.ok(b.spec.widgets.includes('waterfall_trace'));
  assert.equal(b.spec.layout, 'split');

  const c = compileWorkspaceSpec('清爽白');
  assert.deepEqual([c.spec.theme, c.spec.mode, c.spec.defaultLevel, c.spec.fontSize], ['light', 'calm', 'L0', 16]);
  assert.equal(c.spec.widgets.length, 5);

  const d = compileWorkspaceSpec('紧凑一点', b.spec);
  assert.equal(d.spec.fontSize, 14);
  assert.equal(d.spec.theme, 'dark'); // 沿用上一版
  assert.equal(compileWorkspaceSpec('').ok, true);
});

test('工作台页面 + 统御官 L0–L3 + 定制接口 + 红线', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human-workspace-'));
  const facadePath = path.join(root, 'core', 'world_facade.mjs');
  const facadeHash = () => crypto.createHash('sha256').update(fs.readFileSync(facadePath)).digest('hex');
  const before = facadeHash();
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const page = await call(port, 'GET', '/workspace');
  assert.equal(page.status, 200);
  assert.ok(page.type.includes('text/html'));
  for (const id of ['customizeInput', 'customizeBtn', 'govAskInput', 'govAskBtn', 'govChatPanel', 'waterfallPanel']) assert.ok(page.text.includes(`id="${id}"`), id);
  assert.ok(!/https?:\/\//.test(page.text), '不得引用外部地址/CDN');

  const rep = await call(port, 'POST', '/api/governor/reply', { text: '帮我看看现在进度正常吗', level: 'L0' });
  assert.equal(rep.status, 200, rep.text.slice(0, 300));
  const j = JSON.parse(rep.text);
  assert.equal(j.ok, true);
  assert.ok(j.traceId && j.durationMs >= 0 && j.headline);
  for (const lv of ['L0', 'L1', 'L2', 'L3']) { assert.equal(j.levels[lv].ok, true, lv); assert.equal(j.levels[lv].level, lv); assert.ok(j.levels[lv].items.length > 0, lv); }
  assert.ok(Array.isArray(j.waterfall) && j.waterfall.length >= 4);
  for (const s of j.waterfall) assert.ok(s.name && Number.isFinite(s.durationMs) && s.durationMs >= 0 && s.status && 'raw' in s, s.name);

  const bad = await call(port, 'POST', '/api/governor/reply', { text: 'x', level: 'L9' });
  assert.equal(bad.status, 400);

  const cus = await call(port, 'POST', '/api/workspace/customize', { prompt: '护眼暗色，大字' });
  assert.equal(cus.status, 200);
  const cj = JSON.parse(cus.text);
  assert.equal(cj.ok, true); assert.equal(cj.spec.theme, 'dark'); assert.equal(cj.spec.fontSize, 18); assert.ok(cj.humanSummary);

  // 红线
  assert.equal(facadeHash(), before, 'world_facade.mjs 不得被改动');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, {});
  for (const f of ['cage-app/workspace_engine.mjs']) assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s+(?:null|false|undefined|''|""|\[\]|\{\})\s*;?)?\s*\}/.test(fs.readFileSync(path.join(root, f), 'utf8')), `${f} 无吞异常`);
  for (const [f, ids] of [['user_ui.html', ['dossierBtn', 'quotesBtn', 'omniBtn']], ['studio_ui.html', ['studioLocateInput', 'panelInput', 'runNodeBtn']]]) {
    const h = fs.readFileSync(path.join(root, 'cage-app', f), 'utf8');
    assert.ok(h.includes('href="/workspace"'), f);
    for (const id of ids) assert.ok(h.includes(`id="${id}"`), `${f}#${id}`);
  }
});
