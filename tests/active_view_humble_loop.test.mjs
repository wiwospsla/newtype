// tests/active_view_humble_loop.test.mjs — 主动谦卑试探 + 非补偿 4 感 + 统御官接入 + 真网关端到端（全部在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { humbleStep, kineticSenses, createActiveViewLoop } from '../cage-app/active_view_loop.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { synthesizeUpstreamReport, sourceFromViewSense } from '../core/mediator_governor.mjs';
import { evaluateViewSense } from '../cage-app/view_sense_engine.mjs';
import { runProbe } from '../tools/probe_cli.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `avl-${n}-`));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });

test('① 谦卑假设：超额改善不算失败；噪声带连停 5 步切换并重置；退化立即切换且置信下降', () => {
  const over = humbleStep({ p0: 0.5, x: 0.2, h: 0.1 });
  assert.equal(over.shouldSwitch, false); assert.ok(over.confidenceAfter > 0.5);
  assert.equal(over.predError, 1); // |0.2-0.1|/0.1 只是单报偏差，不当失败
  let stall = 0; let r = null;
  for (let i = 1; i <= 5; i++) { r = humbleStep({ p0: 0.5, x: 0.01, h: 0.1, prevStall: stall }); if (i < 5) { assert.equal(r.shouldSwitch, false); stall = r.stallCount; } }
  assert.equal(r.shouldSwitch, true); assert.equal(r.stallCount, 0); assert.equal(r.confidenceAfter, 0.5); // 噪声带内置信不更新
  const bad = humbleStep({ p0: 0.6, x: -0.1, h: 0.1 });
  assert.equal(bad.shouldSwitch, true); assert.ok(bad.confidenceAfter < 0.6);
  assert.equal(humbleStep({ p0: 1.5, x: 0.5, h: 0.1 }).confidenceBefore, 0.95); // 先验钳到 0.95
  assert.ok(humbleStep({ p0: 0.95, x: 9, h: 0.1 }).confidenceAfter <= 0.95);
  assert.ok(humbleStep({ p0: -3, x: 0, h: 0.1 }).confidenceBefore === 0.05);
});

test('② 动势能 K < 1 永不发散；并列瓶颈全返回；全 0 缺陷 allClosed', () => {
  for (const wp of [0, 0.5, 1]) for (const n of [0, 1, 10, 1e6]) assert.ok(kineticSenses({ D: 1, m: n, beta1: n, q: n, wp }).K < 1);
  assert.equal(kineticSenses({ D: 0, wp: 1 }).K, 0);
  const tie = kineticSenses({ D: 0, m: 1, beta1: 1, q: 0 });
  assert.deepEqual(tie.bottlenecks, ['coverage', 'topology']);
  const zero = kineticSenses({ D: 0, m: 0, beta1: 0, q: 0 });
  assert.equal(zero.allClosed, true); assert.deepEqual(Object.values(zero.progress), [1, 1, 1, 1]);
  assert.equal(kineticSenses({ D: 0.001, m: 0, beta1: 0, q: 0 }).allClosed, true); // D<=eps
  assert.equal(kineticSenses({ D: 0, m: 0, beta1: 0, q: 1 }).allClosed, false); // 零对齐不抹掉残余
});

test('③ sourceFromViewSense 可喂 synthesizeUpstreamReport 分层 L0-L3；统御官 <=175 行且零相对 import', () => {
  const vs = evaluateViewSense({ views: [{ id: 'intent', observations: { e: { c: 0.9, s: 0.9 } } }, { id: 'struct', observations: { e: { c: 0.9, s: 0.1 } } }] });
  const src = sourceFromViewSense(vs, { K: 0.6, allClosed: false, shouldSwitch: false, bottlenecks: ['consistency'] });
  assert.equal(src.status, 'risk'); assert.ok(src.verbatimRef);
  for (const level of ['L0', 'L1', 'L2', 'L3']) {
    const rep = synthesizeUpstreamReport([src], { level, expectedCommitIds: ['view_sense'] });
    assert.equal(rep.ok, true); assert.equal(rep.items.length, 1); assert.equal(rep.unresolvedAlerts.length, 1); assert.equal(rep.unverifiedClaims.length, 0);
    assert.equal(rep.items[0].sourceRef.verbatimRef, src.verbatimRef);
  }
  assert.equal(sourceFromViewSense({ alerts: [], K: 4 }, { allClosed: true, shouldSwitch: false, K: 0 }).status, 'ok');
  assert.equal(sourceFromViewSense({ alerts: [] }, { allClosed: true, shouldSwitch: true }).status, 'risk');
  const text = read('core/mediator_governor.mjs');
  assert.ok(text.split(/\r?\n/).length <= 175); assert.ok(!/^import .* from '\.\.?\//m.test(text));
  assert.ok(read('tools/cli.mjs').split(/\r?\n/).length <= 170); assert.ok(read('tools/mcp_server.mjs').split(/\r?\n/).length <= 205);
});

test('④ 真网关：POST /api/cockpit/active-probe 真调 detectHostTools + 远端 embedding；CLI runProbe ok；红线未破', async () => {
  const dir = tmp('gw'); let embedCalls = 0;
  const emb = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { embedCalls++; const n = JSON.parse(b).input.length; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: Array.from({ length: n }, (_, i) => ({ index: i, embedding: [1, i * 0.1, 0.5] })) })); });
  });
  await new Promise((r) => emb.listen(0, '127.0.0.1', r));
  const prev = process.env.CAGE_EMBEDDING_URL; process.env.CAGE_EMBEDDING_URL = `http://127.0.0.1:${emb.address().port}`;
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  try {
    assert.ok(app.activeViewLoop);
    const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
    const g0 = await (await fetch(`${base}/api/cockpit/active-probe`)).json();
    assert.equal(g0.fourSenses, null);
    const res = await fetch(`${base}/api/cockpit/active-probe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ purpose: '对齐目标', desiredEntities: ['a', 'b'], actualEntities: ['a'] }) });
    assert.equal(res.status, 200); const j = await res.json();
    for (const k of ['distance', 'scale', 'progress', 'velocity', 'K', 'allClosed', 'bottlenecks']) assert.ok(k in j.fourSenses, k);
    for (const k of ['x', 'predError', 'stallCount', 'shouldSwitch', 'confidenceBefore', 'confidenceAfter', 'verdict']) assert.ok(k in j.humbleUpdate, k);
    assert.ok(j.governorSource.verbatimRef); assert.ok(j.hypothesis.priorConfidence <= 0.95); assert.ok(j.host.availableIds.includes('node'));
    assert.equal(j.hypothesis.selectedGenerator === 'multimodal_semantic_probe' ? embedCalls >= 1 : true, true);
    // 强制走多模态：指定瓶颈在语义距离时远端 embedding 必被真实调用
    const loop = createActiveViewLoop({ dataDir: dir, embeddingUrl: process.env.CAGE_EMBEDDING_URL });
    const r2 = await loop.runProbeRound({ purpose: '语义', desiredEntities: ['a'], actualEntities: ['a'] });
    assert.equal(r2.hypothesis.selectedGenerator, 'multimodal_semantic_probe'); assert.ok(embedCalls >= 1);
    const g1 = await (await fetch(`${base}/api/cockpit/active-probe`)).json();
    assert.ok(g1.fourSenses && g1.historyLength >= 2);
    const ov = await (await fetch(`${base}/api/cockpit/overview`)).json(); assert.ok(ov.fourSenses && typeof ov.fourSenses.K === 'number');
    const sm = await (await fetch(`${base}/api/cockpit/summon`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '给我看进度' }) })).json();
    assert.ok(sm.fourSenses && /K=/.test(sm.lines[1]));
  } finally { await app.stop(); await new Promise((r) => emb.close(r)); if (prev === undefined) delete process.env.CAGE_EMBEDDING_URL; else process.env.CAGE_EMBEDDING_URL = prev; rm(dir); }
  const t = tmp('cli'); fs.mkdirSync(path.join(t, 'tests'));
  try {
    const r = await runProbe({ targetDir: t, purpose: '冒烟', rounds: 2 });
    assert.equal(r.ok, true); assert.ok(r.fourSenses.K < 1); assert.equal(r.report.ok, true);
    assert.equal((await runProbe({ targetDir: path.join(t, 'nope') })).ok, false);
  } finally { rm(t); }
  const pkg = JSON.parse(read('package.json')); assert.deepEqual(pkg.dependencies, {});
  assert.ok(/blueprint_flow_sensor/.test(read('tools/coder_microkernel_sources.mjs')) && /governorViewSource/.test(read('tools/coder_microkernel_sources.mjs')));
});
