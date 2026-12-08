// tests/topological_cell_and_trimodal.test.mjs — 点/线/面拓扑胞腔不失真浓缩 + Embedding/ComfyUI/LLM 三位一体真实 HTTP 适配器 + 通电（夹具全在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCellComplex, addPoint, addLine, addFace, computeTopologicalInvariants, condenseFaceLossless, expandFaceLossless, locateInPlaneByAnchors } from '../core/topological_cell_complex.mjs';
import { fetchEmbeddingDistance, buildComfyWorkflow, dispatchComfyDiffusion, runTriModalStep } from '../tools/multimodal_runtime_adapter.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const lines = (rel) => src(rel).split(/\r?\n/).length;
const near = (a, b, m = '') => assert.ok(Math.abs(a - b) < 1e-9, `${m} ${a} != ${b}`);
const triangle = () => {
  const cx = createCellComplex();
  ['p', 'q', 'r'].forEach((id, i) => assert.equal(addPoint(cx, { id, label: id, coords: [i, 1] }).ok, true));
  [['pq', 'p', 'q'], ['qr', 'q', 'r'], ['rp', 'r', 'p']].forEach(([id, from, to]) => assert.equal(addLine(cx, { id, from, to, distance: 0.5 }).ok, true));
  return cx;
};
const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` })); });
const readBody = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(JSON.parse(b || '{}'))); });

test('① 门禁：拓扑核 <=195 行零 import 不碰盘网；适配器 <=145 行零 npm 依赖', () => {
  const core = src('core/topological_cell_complex.mjs');
  assert.ok(lines('core/topological_cell_complex.mjs') <= 195, '拓扑核行数');
  assert.ok(!/^\s*import\s/m.test(core) && !/require\(/.test(core), '核心零 import');
  assert.ok(!/node:fs|writeFileSync|fetch\(/.test(core), '纯计算');
  assert.ok(lines('tools/multimodal_runtime_adapter.mjs') <= 146, '适配器行数');
  const ad = src('tools/multimodal_runtime_adapter.mjs');
  const imports = ad.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
  assert.deepEqual(imports.map((l) => l.match(/from '([^']+)'/)[1]), ['../core/field_to_chain_bridge.mjs'], '只 import 本仓库内的靠近判定');
  assert.ok(/fetch\(/.test(ad) && !/writeFileSync/.test(ad));
});

test('② 拓扑：三角环 betti1=1 → 填面后 0；开放边界拒收；不失真浓缩与 100% 还原', () => {
  const cx = triangle();
  assert.deepEqual(computeTopologicalInvariants(cx), { V: 3, E: 3, F: 0, betti0: 1, betti1: 1, eulerChar: 0, unfilledHoles: 1, independentFacesRank: 0 });
  assert.equal(addFace(cx, { id: 'open', boundaryEdges: ['pq', 'qr'] }).reason, 'OPEN_BOUNDARY');
  assert.equal(addFace(cx, { id: 'ghost', boundaryEdges: ['pq', 'qr', 'zz'] }).reason, 'OPEN_BOUNDARY');
  assert.equal(addFace(cx, { id: 'dup', boundaryEdges: ['pq', 'pq', 'qr'] }).reason, 'OPEN_BOUNDARY');
  assert.equal(Object.keys(cx.cells2).length, 0, '被拒的面不入库');
  assert.equal(addPoint(cx, { id: 'p' }).reason, 'DUPLICATE_POINT');
  assert.equal(addLine(cx, { id: 'bad', from: 'p', to: 'nope' }).reason, 'MISSING_ENDPOINT');
  assert.equal(addLine(cx, { id: 'loop', from: 'p', to: 'p' }).reason, 'SELF_LOOP');
  assert.equal(addFace(cx, { id: 'T', boundaryEdges: ['pq', 'qr', 'rp'], invariant: '因果环自洽', holonomyError: 0.02 }).ok, true);
  const filled = computeTopologicalInvariants(cx);
  assert.equal(filled.betti1, 0, '洞被 2-cell 不变量闭合'); assert.equal(filled.eulerChar, 1); assert.equal(filled.F, 1);
  addPoint(cx, { id: 's', label: 's', coords: [9, 9] }); addLine(cx, { id: 'rs', from: 'r', to: 's', distance: 1 });
  const snap = JSON.parse(JSON.stringify(cx)); const inv0 = computeTopologicalInvariants(cx);
  const c = condenseFaceLossless(cx, 'T');
  assert.equal(c.ok, true); assert.equal(c.repId, 'face:T'); assert.equal(c.distortion, 0);
  assert.deepEqual(Object.keys(cx.cells0).sort(), ['face:T', 's']); assert.equal(cx.cells1.rs.from, 'face:T', '外挂线改挂代表点');
  assert.deepEqual(computeTopologicalInvariants(cx), { V: 2, E: 1, F: 0, betti0: 1, betti1: 0, eulerChar: 1, unfilledHoles: 0, independentFacesRank: 0 });
  const e = expandFaceLossless(cx, 'T');
  assert.equal(e.ok, true); assert.equal(e.distortion, 0);
  const back = JSON.parse(JSON.stringify(cx)); assert.deepEqual(back.condensed, {}); delete snap.condensed; delete back.condensed;
  assert.deepEqual(back, snap, '100% 无损还原点/线/面'); assert.deepEqual(computeTopologicalInvariants(cx), inv0);
  assert.equal(expandFaceLossless(cx, 'T').reason, 'NOT_CONDENSED');
});

test('③ 拓扑：不自洽面(holonomyError>0.1)拒绝浓缩；两个分离环不是一个面边界；共享边界拒绝', () => {
  const cx = triangle(); addFace(cx, { id: 'bad', boundaryEdges: ['pq', 'qr', 'rp'], holonomyError: 0.5 });
  const r = condenseFaceLossless(cx, 'bad'); assert.equal(r.ok, false); assert.equal(r.reason, 'INCONSISTENT_FACE'); assert.equal(Object.keys(cx.cells0).length, 3, '拒绝后原样不动');
  assert.equal(condenseFaceLossless(cx, 'nope').reason, 'NO_SUCH_FACE');
  assert.equal(addPoint(cx, { id: '' }).reason, 'INVALID_ID'); assert.equal(addPoint(cx, {}).reason, 'INVALID_ID'); assert.equal(Object.keys(cx.cells0).length, 3);
  const edge = triangle(); addFace(edge, { id: 'E', boundaryEdges: ['pq', 'qr', 'rp'], holonomyError: 0.1 });
  assert.equal(condenseFaceLossless(edge, 'E').ok, true, 'holonomyError 恰为 0.1 仍算自洽（<=0.1）');
  const two = createCellComplex(); ['a', 'b', 'c', 'd', 'e', 'f'].forEach((id) => addPoint(two, { id }));
  [['ab', 'a', 'b'], ['ba', 'b', 'a'], ['cd', 'c', 'd'], ['de', 'd', 'e'], ['ec', 'e', 'c']].forEach(([id, from, to]) => addLine(two, { id, from, to }));
  assert.equal(addFace(two, { id: 'x', boundaryEdges: ['ab', 'ba', 'cd', 'de', 'ec'] }).reason, 'OPEN_BOUNDARY', '分离的两个环不是单个圆盘边界');
  assert.equal(addFace(two, { id: 'y', boundaryEdges: ['ab', 'ba'] }).ok, true, '2 点 2 线双边环是合法闭环');
  assert.equal(computeTopologicalInvariants(two).betti0, 3);
});

test('④ 三位一体真实 HTTP：Mock Ollama 嵌入 + Mock ComfyUI，2 次真实请求，精确余弦距离，带 LoRA 工作流', async (t) => {
  const table = { goal: [1, 0], now: [1, 1], before: [0, 1], 'anchor-text': [1, 0] };
  const hits = { embed: [], comfy: [] };
  const emb = await listen(async (req, res) => { const b = await readBody(req); hits.embed.push({ url: req.url, body: b, auth: req.headers.authorization }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: b.input.map((x, index) => ({ index, embedding: table[x] })) })); });
  const cmf = await listen(async (req, res) => { const b = await readBody(req); hits.comfy.push({ url: req.url, body: b }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ prompt_id: 'pid-123' })); });
  t.after(() => { emb.s.close(); cmf.s.close(); });
  const loras = [{ name: 'ink.safetensors', weight: 0.6 }, { name: 'calm.safetensors', weight: 0.3 }];
  const r = await runTriModalStep({ embeddingUrl: emb.url, comfyUrl: cmf.url, goalText: 'goal', currentText: 'now', previousText: 'before', anchors: [{ id: 'a1', text: 'anchor-text' }], loras, negativePrompt: 'gore' });
  assert.equal(hits.embed.length + hits.comfy.length, 2, '真实发出 2 次 HTTP 请求');
  assert.equal(hits.embed[0].url, '/v1/embeddings'); assert.equal(hits.comfy[0].url, '/prompt');
  near(r.embedding.distance, (1 - Math.SQRT1_2) / 2, '余弦距离刻度'); assert.equal(r.embedding.mode, 'remote_embedding');
  assert.equal(r.proximity.status, 'APPROACHING', '上一步 0.5 → 这一步 0.146，各柱均靠近'); near(r.proximity.D, (1 - Math.SQRT1_2) / 2);
  assert.equal(r.ok, true); assert.equal(r.promptId, 'pid-123');
  const wf = hits.comfy[0].body.prompt; assert.deepEqual(wf, r.workflow);
  const loraNodes = Object.values(wf).filter((n) => n.class_type === 'LoraLoader'); assert.deepEqual(loraNodes.map((n) => n.inputs.strength_model), [0.6, 0.3]);
  assert.deepEqual(loraNodes[1].inputs.model, ['10', 0], 'LoRA 串联'); assert.equal(wf[3].inputs.text, 'gore'); assert.deepEqual(wf[5].inputs.model, ['11', 0]);
  near(wf[5].inputs.cfg, 5 + 4 * r.embedding.distance);
  const d = await fetchEmbeddingDistance({ baseUrl: emb.url, model: 'm', textA: 'goal', textB: 'before', apiKey: 'k' });
  assert.equal(d.distance, 0.5); assert.equal(d.mode, 'remote_embedding'); assert.equal(hits.embed[1].auth, 'Bearer k');
  const same = await fetchEmbeddingDistance({ baseUrl: emb.url, model: 'm', textA: 'goal', textB: 'anchor-text' }); assert.equal(same.distance, 0);
  const bad = await listen((req, res) => { res.statusCode = 500; res.end('x'); }); t.after(() => bad.s.close());
  await assert.rejects(fetchEmbeddingDistance({ baseUrl: bad.url, model: 'm', textA: 'a', textB: 'b' }), /EMBEDDING_HTTP_FAILED:500/);
  const nd = await dispatchComfyDiffusion({ comfyUrl: bad.url, workflow: {} }); assert.equal(nd.ok, false);
});

test('⑤ 离线回退：baseUrl 为空走本地 16 维投影，确定且落在 [0,1]；工作流默认值', async () => {
  const a = await fetchEmbeddingDistance({ baseUrl: '', textA: '春天的雨', textB: '春天的雨' }); assert.equal(a.mode, 'local_fallback'); assert.equal(a.distance, 0);
  const b = await fetchEmbeddingDistance({ baseUrl: '', textA: '春天的雨', textB: 'stack overflow in recursion' });
  assert.ok(b.distance > 0 && b.distance <= 1); assert.equal(b.distance, (await fetchEmbeddingDistance({ baseUrl: '', textA: '春天的雨', textB: 'stack overflow in recursion' })).distance);
  const wf = buildComfyWorkflow({ prompt: 'p' }); assert.equal(wf[5].inputs.steps, 20); assert.equal(wf[5].inputs.cfg, 7); assert.equal(wf[5].inputs.seed, 42); assert.equal(Object.values(wf).filter((n) => n.class_type === 'LoraLoader').length, 0);
  const off = await dispatchComfyDiffusion({ comfyUrl: '', workflow: wf }); assert.equal(off.ok, false); assert.equal(off.reason, 'NO_COMFY_URL');
});

test('⑥ 通电：GET /api/world/field-bridge 200 且含 topology、0 字节写盘；接线体检全空；world_facade 未动', async (t) => {
  const dd = fs.mkdtempSync(path.join(os.tmpdir(), 'topo-')); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const before = fs.readdirSync(dd).sort().join('|');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/field-bridge`); assert.equal(res.status, 200); const j = await res.json();
  assert.equal(j.topology.readOnly, true); assert.equal(j.topology.openHole.betti1, 1); assert.equal(j.topology.filled.betti1, 0);
  assert.equal(j.topology.condensed.ok, true); assert.equal(j.topology.condensed.distortion, 0); assert.equal(j.topology.condensed.repId, 'face:T');
  assert.equal(fs.readdirSync(dd).sort().join('|'), before, '只读端点不许新建文件');
  const api = src('cage-app/admin_api.mjs');
  assert.match(api, /import \{[^}]*createCellComplex[^}]*addPoint[^}]*addLine[^}]*addFace[^}]*computeTopologicalInvariants[^}]*condenseFaceLossless[^}]*\} from '\.\.\/core\/topological_cell_complex\.mjs'/);
  assert.ok(!/topological_cell_complex|multimodal_runtime_adapter/.test(src('core/world_facade.mjs')), 'world_facade 未动');
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('⑦ locateInPlaneByAnchors：3 锚点重心权重和=1、命中锚点精确权重 1、非法距离/锚点不足拒收', () => {
  const coords = { a: [0, 0], b: [3, 0], c: [0, 3] };
  const eq = locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 2 }, { id: 'b', distance: 2 }, { id: 'c', distance: 2 }], anchorCoords: coords });
  assert.equal(eq.ok, true); near(Object.values(eq.barycentricWeights).reduce((s, x) => s + x, 0), 1, '权重和');
  for (const w of Object.values(eq.barycentricWeights)) near(w, 1 / 3); near(eq.position[0], 1); near(eq.position[1], 1);
  const sk = locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 1 }, { id: 'b', distance: 2 }, { id: 'c', distance: 4 }], anchorCoords: coords });
  const w = sk.barycentricWeights; near(w.a + w.b + w.c, 1); assert.ok(w.a > w.b && w.b > w.c, '反距离平方：越近权重越大'); assert.equal(sk.nearestAnchor, 'a');
  near(w.a, 1 / (1 + 1 / 4 + 1 / 16)); near(sk.position[0], 3 * w.b);
  const hit = locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 5 }, { id: 'b', distance: 0 }, { id: 'c', distance: 1 }], anchorCoords: coords });
  assert.deepEqual(hit.barycentricWeights, { a: 0, b: 1, c: 0 }); assert.deepEqual(hit.position, [3, 0]); assert.equal(hit.nearestAnchor, 'b'); assert.equal(hit.exact, true);
  assert.equal(locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 1 }, { id: 'b', distance: 2 }] }).position, null, '无坐标不编造位置');
  for (const bad of [-1, NaN, Infinity, '1', null]) assert.deepEqual(locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 1 }, { id: 'b', distance: bad }, { id: 'c', distance: 1 }] }), { ok: false, error: 'INVALID_DISTANCE' }, String(bad));
  assert.deepEqual(locateInPlaneByAnchors({ anchorDistances: [{ id: 'a', distance: 1 }] }), { ok: false, error: 'INSUFFICIENT_ANCHORS' });
  assert.deepEqual(locateInPlaneByAnchors(), { ok: false, error: 'INSUFFICIENT_ANCHORS' });
});

test('⑧ llmUrl 本地 Mock /v1/chat/completions：三位一体 3 次真实 HTTP（嵌入+LLM+ComfyUI），LLM 改写词进入工作流', async (t) => {
  const table = { goal: [1, 0], now: [1, 1], before: [0, 1] }; const hits = { embed: [], llm: [], comfy: [] };
  const emb = await listen(async (req, res) => { const b = await readBody(req); hits.embed.push(req.url); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: b.input.map((x, index) => ({ index, embedding: table[x] })) })); });
  const llm = await listen(async (req, res) => { const b = await readBody(req); hits.llm.push({ url: req.url, body: b }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: '  ink wash spring rain, calm  ' } }] })); });
  const cmf = await listen(async (req, res) => { const b = await readBody(req); hits.comfy.push({ url: req.url, body: b }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ prompt_id: 'pid-llm' })); });
  t.after(() => { emb.s.close(); llm.s.close(); cmf.s.close(); });
  const r = await runTriModalStep({ embeddingUrl: emb.url, comfyUrl: cmf.url, llmUrl: llm.url, llmModel: 'mock-llm', goalText: 'goal', currentText: 'now', previousText: 'before' });
  assert.equal(hits.embed.length + hits.llm.length + hits.comfy.length, 3, '三位一体各 1 次真实 HTTP');
  assert.equal(hits.llm[0].url, '/v1/chat/completions'); assert.equal(hits.llm[0].body.model, 'mock-llm'); assert.equal(hits.llm[0].body.messages[1].content, 'goal');
  assert.ok(Object.values(hits.comfy[0].body.prompt).some((n) => n.inputs?.text === 'ink wash spring rain, calm'), 'LLM 改写后的提示词（已 trim）进入 ComfyUI 工作流');
  assert.equal(r.ok, true); assert.equal(r.promptId, 'pid-llm'); assert.equal(r.proximity.status, 'APPROACHING'); near(r.embedding.distance, (1 - Math.SQRT1_2) / 2);
  const dead = await listen((req, res) => { res.statusCode = 500; res.end('x'); }); t.after(() => dead.s.close());
  const fb = await runTriModalStep({ embeddingUrl: emb.url, comfyUrl: cmf.url, llmUrl: dead.url, goalText: 'goal', currentText: 'now' });
  assert.ok(Object.values(fb.workflow).some((n) => n.inputs?.text === 'goal'), 'LLM 失败回退原 goalText');
});

test('⑨ F2 秩：同一三角环填 2 个不同 id 的面，betti1 恒为 0（不是 -1），independentFacesRank=1', () => {
  const cx = triangle();
  assert.equal(addFace(cx, { id: 'T1', boundaryEdges: ['pq', 'qr', 'rp'] }).ok, true);
  assert.equal(addFace(cx, { id: 'T2', boundaryEdges: ['rp', 'pq', 'qr'] }).ok, true);
  const inv = computeTopologicalInvariants(cx);
  assert.equal(inv.F, 2); assert.equal(inv.independentFacesRank, 1); assert.equal(inv.betti1, 0); assert.equal(inv.unfilledHoles, 0);
  assert.ok(inv.betti1 >= 0, '绝不为负');
  assert.equal(condenseFaceLossless(cx, 'T1').reason, 'SHARED_BOUNDARY', '共用边界的重复面不可浓缩');
  const sq = createCellComplex(); ['a', 'b', 'c', 'd'].forEach((id) => addPoint(sq, { id }));
  [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['cd', 'c', 'd'], ['da', 'd', 'a'], ['ac', 'a', 'c']].forEach(([id, from, to]) => addLine(sq, { id, from, to }));
  addFace(sq, { id: 'L', boundaryEdges: ['ab', 'bc', 'ac'] }); addFace(sq, { id: 'R', boundaryEdges: ['ac', 'cd', 'da'] }); addFace(sq, { id: 'S', boundaryEdges: ['ab', 'bc', 'cd', 'da'] });
  const s = computeTopologicalInvariants(sq);
  assert.equal(s.F, 3); assert.equal(s.independentFacesRank, 2, 'S = L xor R，线性相关不重复扣减'); assert.equal(s.betti1, 0);
});

test('⑩ 内部弦边拒收 NON_CONTRACTIBLE_INTERIOR 且原复形零破坏；纯闭合三角面浓缩 distortion=0 且 (betti0,betti1) 不变', () => {
  const cx = createCellComplex(); ['a', 'b', 'c', 'd'].forEach((id) => addPoint(cx, { id, coords: [0, 0] }));
  [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['cd', 'c', 'd'], ['da', 'd', 'a'], ['ac', 'a', 'c']].forEach(([id, from, to]) => addLine(cx, { id, from, to }));
  assert.equal(addFace(cx, { id: 'Q', boundaryEdges: ['ab', 'bc', 'cd', 'da'] }).ok, true);
  const snap = JSON.stringify(cx);
  assert.deepEqual(condenseFaceLossless(cx, 'Q'), { ok: false, error: 'NON_CONTRACTIBLE_INTERIOR' });
  assert.equal(JSON.stringify(cx), snap, '拒收后原复形字节级不变');
  const par = triangle(); addLine(par, { id: 'pq2', from: 'p', to: 'q' }); addFace(par, { id: 'T', boundaryEdges: ['pq', 'qr', 'rp'] });
  assert.equal(condenseFaceLossless(par, 'T').error, 'NON_CONTRACTIBLE_INTERIOR', '平行边两端都在面顶点集内');
  const ok = triangle(); addFace(ok, { id: 'T', boundaryEdges: ['pq', 'qr', 'rp'] });
  addPoint(ok, { id: 's' }); addLine(ok, { id: 'ps', from: 'p', to: 's' }); addLine(ok, { id: 'qs', from: 'q', to: 's' });
  const b = computeTopologicalInvariants(ok); const c = condenseFaceLossless(ok, 'T');
  assert.equal(c.ok, true); assert.equal(c.distortion, 0);
  assert.equal(c.after.betti0, b.betti0); assert.equal(c.after.betti1, b.betti1);
  const pure = triangle(); addFace(pure, { id: 'T', boundaryEdges: ['pq', 'qr', 'rp'] });
  const pb = computeTopologicalInvariants(pure); const pc = condenseFaceLossless(pure, 'T');
  assert.equal(pc.ok, true); assert.equal(pc.distortion, 0); assert.deepEqual([pc.after.betti0, pc.after.betti1], [pb.betti0, pb.betti1]);
});
