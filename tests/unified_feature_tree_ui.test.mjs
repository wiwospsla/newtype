// tests/unified_feature_tree_ui.test.mjs — 左侧功能树 / Easy-Normal-Hard / 仓库储存浏览器 / panel 互跳（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getFullFeatureTree } from '../cage-app/feature_catalog.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const call = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  }).on('error', reject);
});

test('功能目录 + 页面 + panel 导航', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uft-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const r = await call(port, '/api/workspace/features');
  assert.equal(r.status, 200);
  const tree = JSON.parse(r.text);
  assert.deepEqual(tree.groups.map((g) => g.id), ['g1', 'g2', 'g3', 'g4', 'g5']);
  for (const g of tree.groups) assert.ok(tree.items.some((i) => i.group === g.id), g.id);
  for (const tr of ['easy', 'normal', 'hard']) assert.ok(tree.items.some((i) => i.tier === tr), tr);
  assert.ok(tree.items.filter((i) => i.path.startsWith('/api/world/')).length >= 25);
  assert.equal(new Set(tree.items.map((i) => i.id)).size, tree.items.length, 'id 不得重复');
  for (const i of tree.items) {
    assert.ok(i.id && i.label && i.desc && ['GET', 'POST'].includes(i.method) && i.path.startsWith('/api/'), i.id);
  }
  assert.deepEqual(tree, getFullFeatureTree());

  const ws = await call(port, '/workspace');
  assert.equal(ws.status, 200);
  for (const id of ['tierEasy', 'tierNormal', 'tierHard', 'featureTreeNav', 'featureTreeFilter', 'vaultPanel', 'singleFeaturePanel', 'customizeInput', 'govAskInput', 'govChatPanel', 'waterfallPanel', 'layerTreePanel', 'subGovernorModal', 'savedModal', 'saveBtn', 'savedBtn']) {
    assert.ok(ws.text.includes(`id="${id}"`), id);
  }
  assert.ok(!/https?:\/\//.test(ws.text), '不得引用外部地址/CDN');

  const panel = await call(port, '/warden');
  assert.equal(panel.status, 200);
  for (const href of ['/workspace', '/studio', '/metrics', '/']) assert.ok(panel.text.includes(`href="${href}"`), href);
  assert.ok(panel.text.includes('quickNav') && /body\.embed \.quickNav/.test(panel.text), 'embed 时隐藏导航条');
  for (const bad of ['/api/warden-token', '__WARDEN_TOKEN__', 'wardenToken', 'warden_token.txt']) assert.ok(!panel.text.includes(bad), bad);
});
