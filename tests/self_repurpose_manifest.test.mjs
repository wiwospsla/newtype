// tests/self_repurpose_manifest.test.mjs — 自描述部件清单 + 一键派生新软件（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSelfManifest, repurposeToApp } from '../tools/self_repurpose.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const FACADE = path.join(ROOT, 'core', 'world_facade.mjs');
const call = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
    const c = []; res.on('data', (x) => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  }).on('error', reject);
});

test('① buildSelfManifest 列出 core/cage-app/tools 部件', () => {
  const m = buildSelfManifest({ rootDir: ROOT, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sm-')) });
  assert.equal(m.ok, true);
  assert.ok(m.counts.core >= 82, `core=${m.counts.core}`);
  assert.ok(m.counts.cageApp > 0 && m.counts.tools > 0 && m.counts.endpoints > 0);
  assert.equal(m.layers.length, 5);
  const cores = m.components.filter((c) => c.layer === 'core');
  assert.equal(cores.length, m.counts.core);
  for (const c of cores) { assert.ok(c.exports.length > 0, `${c.file} 无 exports`); assert.equal(c.reusableStandalone, true, c.file); }
  assert.ok(m.components.filter((c) => c.layer !== 'core').every((c) => c.reusableStandalone === false));
});

test('② repurposeToApp 派生 clinic-helper 并实跑', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-'));
  const before = sha(FACADE);
  try {
    const target = path.join(tmp, 'clinic-helper');
    const r = repurposeToApp({ rootDir: ROOT, targetDir: target, appName: 'clinic-helper', selectedCores: ['commonsense_frame.mjs', 'view_boundary'], cartridge: { name: '医疗专家卡带', domain: 'clinic' } });
    assert.equal(r.ok, true);
    assert.deepEqual(r.copiedCores, ['commonsense_frame', 'view_boundary']);
    assert.equal(r.hasCartridge, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).dependencies, {});
    const run = spawnSync(process.execPath, ['index.mjs'], { cwd: target, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes('医疗专家卡带'), run.stdout);
    assert.equal(repurposeToApp({ rootDir: ROOT, targetDir: ROOT }).ok, false, '不得写入 rootDir');
    assert.equal(repurposeToApp({ rootDir: ROOT, targetDir: path.join(tmp, 'x'), selectedCores: ['../proxy'] }).ok, false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  assert.equal(sha(FACADE), before);
});

test('③ GET /api/self/manifest 返回 200 且 world_facade 哈希未变', async (t) => {
  const before = sha(FACADE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smapi-'));
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const r = await call(port, '/api/self/manifest');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.ok(j.counts.core >= 82);
  assert.equal(sha(FACADE), before);
});
