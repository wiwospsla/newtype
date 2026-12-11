// tests/regression/collector_and_replay_engines.test.mjs — 全节点数据收集器 + 用户数据/读盘复盘引擎 + 新路由真实 HTTP
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { createDataCollector, REQUIRED_NODE_KINDS } from '../../cage-app/data_collector_engine.mjs';
import { analyzeUserDataAndProject, listReplayHistory } from '../../cage-app/user_data_replay_engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD';

test('收集器：多类节点、wrapNode 异常必落盘、getHealth 精准报缺口、getRunTree 建树', async () => {
  const d = mk('col-'); const c = createDataCollector({ dataDir: d });
  assert.deepEqual(c.getHealth().missingKinds, [...REQUIRED_NODE_KINDS]); assert.equal(c.getHealth().completenessOk, false);
  const root = c.record({ traceId: 'T1', nodeId: 'a', kind: 'ingress', name: 'in', input: { q: 1 }, output: { r: 2 } });
  c.record({ traceId: 'T1', nodeId: 'b', parentId: 'a', kind: 'route', name: 'rt', durMs: 7 });
  assert.equal(root.seq, 1); assert.match(root.inputSha256, /^[0-9a-f]{64}$/);
  assert.throws(() => c.wrapNode({ traceId: 'T1', nodeId: 'c', parentId: 'b', kind: 'governor', name: 'boom' }, () => { throw new Error('炸了'); }), /炸了/);
  await assert.rejects(c.wrapNode({ traceId: 'T1', nodeId: 'd', kind: 'tool_limb', name: 'async-boom' }, async () => { throw new Error('异步炸'); }), /异步炸/);
  assert.equal(c.wrapNode({ traceId: 'T1', nodeId: 'e', kind: 'persistence', name: 'okfn' }, () => 42), 42);
  const bad = c.getNodeDetail('c'); assert.equal(bad.node.status, 'bad'); assert.match(bad.node.error, /炸了/);
  assert.equal(c.getNodeDetail('d').node.status, 'bad');
  const lines = fs.readFileSync(path.join(d, 'collector_events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 5); assert.equal(lines.filter((l) => l.status === 'bad').length, 2);
  const h = c.getHealth(); assert.deepEqual(h.coveredKinds.sort(), ['governor', 'ingress', 'persistence', 'route', 'tool_limb']);
  assert.deepEqual(h.missingKinds.sort(), ['bug_engine', 'exoskeleton', 'fault_watch', 'go_player', 'l2_bridge']); assert.equal(h.coverageRatio, 0.5);
  const tree = c.getRunTree('T1'); assert.equal(tree.roots.length, 3); assert.equal(tree.roots[0].nodeId, 'a'); assert.equal(tree.roots[0].children[0].nodeId, 'b'); assert.equal(tree.roots[0].children[0].children[0].nodeId, 'c');
  assert.equal(tree.nodes.length, 5); assert.equal(c.getRunTree('nope').ok, false);
  const run = c.listRuns()[0]; assert.equal(run.nodeCount, 5); assert.equal(run.bad, 2);
  fs.rmSync(d, { recursive: true, force: true });
});

test('收集器：文件超限轮转到 .1，不静默丢数据；环形缓冲溢出如实计 droppedCount', () => {
  const d = mk('col-rot-'); const c = createDataCollector({ dataDir: d, maxFileBytes: 2000, ringSize: 5 });
  for (let i = 0; i < 30; i += 1) c.record({ traceId: 'R', nodeId: `n${i}`, kind: 'route', name: 'x', input: 'y'.repeat(100) });
  assert.ok(fs.existsSync(path.join(d, 'collector_events.jsonl.1')), '必须轮转出 .1');
  assert.ok(fs.statSync(path.join(d, 'collector_events.jsonl')).size <= 2000 + 1200);
  const h = c.getHealth(); assert.equal(h.totalRecorded, 30); assert.equal(h.ringCount, 5); assert.equal(h.droppedCount, 25);
  fs.rmSync(d, { recursive: true, force: true });
});

test('复盘：上传 JSONL / 文本 + 读盘项目，三大全景非空且密钥脱敏', () => {
  const d = mk('rp-'); const dataDir = path.join(d, 'data'); fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'execution_receipts.jsonl'), JSON.stringify({ kind: 'gateway_forward', status: 404, durMs: 900, traceId: 'disk1' }) + '\n');
  const col = createDataCollector({ dataDir }); col.record({ kind: 'ingress', name: 'in' });
  const jsonl = [{ kind: 'route', name: 'GET /x', status: 'bad', error: `key ${SECRET}` }, { kind: 'route', name: 'GET /x', status: 'bad' }, { kind: 'route', name: 'GET /x', status: 'ok', durMs: 800 }].map((o) => JSON.stringify(o)).join('\n');
  const r = analyzeUserDataAndProject({ rootDir: d, dataDir, uploadedText: `${jsonl}\n用户说：我的密钥是 ${SECRET}`, readLocalProject: true, collector: col });
  assert.ok(r.whatHappened.totalEvents >= 6); assert.ok(r.whatHappened.steps.length >= 6); assert.ok(r.whatHappened.errors.length >= 3);
  assert.ok(r.whatHappened.retries.some((x) => x.key === 'route:GET /x'));
  assert.ok(r.whatHappened.steps.some((s) => s.origin === 'disk:collector_events.jsonl') && r.whatHappened.steps.some((s) => s.origin === 'upload_text'));
  assert.equal(r.whatNewtypeDid.collectorCoverage.source, 'live_collector'); assert.ok(r.whatNewtypeDid.collectorCoverage.missingKinds.includes('go_player'));
  const recs = r.whereToOptimize.recommendations; assert.ok(recs.length >= 3);
  for (const x of recs) assert.ok(x.priority && x.title && Array.isArray(x.evidenceNodes) && x.why && x.concreteAction);
  assert.ok(recs.some((x) => /慢节点/.test(x.title))); assert.ok(recs.some((x) => /收集器缺失/.test(x.title)));
  assert.ok(!JSON.stringify(r).includes(SECRET), '密钥必须脱敏，不得出现在复盘结果里');
  assert.equal(listReplayHistory(dataDir)[0].id, r.historyId);
  fs.rmSync(d, { recursive: true, force: true });
});

test('复盘：多文件 {files} / JSON 数组 / 空输入如实给出建议，不假装有数据', () => {
  const d = mk('rp2-');
  const a = analyzeUserDataAndProject({ rootDir: d, dataDir: d, uploadedData: { files: [{ name: 'a.jsonl', content: '{"kind":"x","status":"bad"}\n{"kind":"y"}' }, { name: 'b.txt', content: '纯文本一行' }] }, readLocalProject: false });
  assert.equal(a.whatHappened.totalEvents, 3); assert.equal(a.whatHappened.errors.length, 1);
  assert.equal(analyzeUserDataAndProject({ rootDir: d, dataDir: d, uploadedData: [{ kind: 'a' }, { kind: 'b' }], readLocalProject: false }).whatHappened.totalEvents, 2);
  const empty = analyzeUserDataAndProject({ rootDir: d, dataDir: d, readLocalProject: false });
  assert.equal(empty.whatHappened.totalEvents, 0); assert.ok(empty.whereToOptimize.recommendations.some((x) => /没有可复盘/.test(x.title)));
  fs.rmSync(d, { recursive: true, force: true });
});

async function withApp(fn) {
  const d = mk('col-http-');
  const up = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
  try { const { port } = await app.start(); return await fn(`http://127.0.0.1:${port}`, d); }
  finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
}
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('真实 HTTP：collector / replay / 静态资产 / 3 个页面全部 200，且路由请求真被收集器记录', async () => {
  await withApp(async (base) => {
    const h0 = await (await fetch(`${base}/api/collector/health`)).json(); assert.equal(h0.ok, true); assert.deepEqual(h0.requiredKinds, [...REQUIRED_NODE_KINDS]);
    const rec = await postJson(`${base}/api/collector/record`, { traceId: 'H1', nodeId: 'h-1', kind: 'fault_watch', name: 'probe', input: { a: 1 } });
    assert.equal(rec.status, 200); assert.equal((await rec.json()).recorded.nodeId, 'h-1');
    assert.equal((await postJson(`${base}/api/collector/record`, { name: 'no kind' })).status, 400);
    const lim = await fetch(`${base}/api/limbs/catalog`); assert.equal(lim.status, 200); await lim.text();
    const h1 = await (await fetch(`${base}/api/collector/health`)).json(); assert.ok(h1.coveredKinds.includes('fault_watch') && h1.coveredKinds.includes('tool_limb'), '既有路由必须真被记入收集器');
    assert.equal((await (await fetch(`${base}/api/collector/node?nodeId=h-1`)).json()).node.kind, 'fault_watch');
    assert.equal((await fetch(`${base}/api/collector/node?nodeId=zzz`)).status, 404);
    assert.equal((await (await fetch(`${base}/api/collector/tree?traceId=H1`)).json()).roots.length, 1);
    assert.ok((await (await fetch(`${base}/api/collector/runs`)).json()).runs.length >= 1);
    const an = await postJson(`${base}/api/replay/analyze`, { uploadedText: `{"kind":"route","status":"bad","error":"${SECRET}"}`, readLocalProject: false }); assert.equal(an.status, 200);
    const aj = await an.json(); assert.ok(aj.whatHappened.totalEvents >= 1); assert.ok(!JSON.stringify(aj).includes(SECRET));
    assert.equal((await postJson(`${base}/api/replay/analyze`, { uploadedText: 'x'.repeat(600 * 1024) })).status, 413);
    assert.equal((await (await fetch(`${base}/api/replay/history`)).json()).history.length >= 1, true);
    const css = await fetch(`${base}/assets/newtype_theme.css`); assert.equal(css.status, 200); assert.match(css.headers.get('content-type'), /^text\/css/);
    const js = await fetch(`${base}/assets/newtype_shell.js`); assert.equal(js.status, 200); assert.match(js.headers.get('content-type'), /^application\/javascript/);
    for (const p of ['/bug-engine', '/governor', '/data-replay']) { const r = await fetch(`${base}${p}`); assert.equal(r.status, 200, p); assert.match(r.headers.get('content-type'), /^text\/html/); assert.match(await r.text(), /newtype_theme\.css/); }
  });
});

test('proxy.mjs 行数红线：新路由不得撑爆 proxy.mjs（< 1730）', () => {
  assert.ok(fs.readFileSync(path.join(ROOT, 'cage-app', 'proxy.mjs'), 'utf8').split('\n').length < 1730);
});

const SITE_PAGES = ['user_ui', 'workspace_ui', 'studio_ui', 'metrics_ui', 'panel', 'bug_engine_ui', 'governor_ui', 'data_replay_ui'];
const readPage = (n) => fs.readFileSync(path.join(ROOT, 'cage-app', `${n}.html`), 'utf8');

test('零割裂：全站 8 个页面都引入 theme / shell / nt-shell，且 theme 在 <head>、nt-shell 紧跟 <body>', () => {
  assert.equal(SITE_PAGES.length, 8);
  for (const n of SITE_PAGES) {
    const s = readPage(n), head = s.slice(0, s.search(/<\/head>/i)), body = s.slice(s.search(/<body[^>]*>/i));
    assert.match(head, /<link[^>]+rel=["']stylesheet["'][^>]+href=["']\/assets\/newtype_theme\.css["']/, `${n} head 缺 theme`);
    assert.match(head, /<script[^>]+defer[^>]+src=["']\/assets\/newtype_shell\.js["']/, `${n} head 缺 shell`);
    assert.match(body.replace(/^<body[^>]*>\s*/i, ''), /^<div id=["']nt-shell["']><\/div>/, `${n} body 顶部缺 nt-shell`);
    assert.equal((s.match(/id=["']nt-shell["']/g) || []).length, 1, `${n} nt-shell 必须唯一`);
  }
});

test('零割裂：3 新页 + metrics_ui 零外链、零 .innerHTML 注入；metrics_ui 保留波形图 / 收集器覆盖条 / 兼容 ID', () => {
  for (const n of ['bug_engine_ui', 'governor_ui', 'data_replay_ui', 'metrics_ui']) {
    const s = readPage(n);
    assert.ok(!/https?:\/\//i.test(s), `${n} 含外链`);
    assert.ok(!/\.innerHTML\s*=/.test(s) && !/insertAdjacentHTML|document\.write/.test(s), `${n} 含 HTML 注入`);
  }
  const m = readPage('metrics_ui');
  for (const id of ['mHealth', 'mReqs', 'mTtft', 'mCanary', 'rawProm', 'waveSvg', 'colBar']) assert.match(m, new RegExp(`id=["']${id}["']`), `metrics_ui 缺 #${id}`);
  assert.match(m, /\/api\/collector\/health/);
  assert.match(m, /createElementNS/);
});

test('悬浮统御官对话框：shell 内置 #nt-gov-fab/#nt-gov-float、6 Mode、7 中枢 API，零 innerHTML、零外链；theme 有对应样式', async () => {
  const { default: vm } = await import('node:vm');
  const js = fs.readFileSync(path.join(ROOT, 'cage-app', 'assets', 'newtype_shell.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'cage-app', 'assets', 'newtype_theme.css'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(js), 'shell.js 必须能通过语法编译');
  for (const k of ['nt-gov-fab', 'nt-gov-float', 'nt-gov-messages']) assert.ok(js.includes(k), `shell 缺 ${k}`);
  for (const m of ['all', 'intent', 'consequence', 'epistemic', 'perspective', 'rectify']) assert.match(js, new RegExp(`'${m}'`), `shell 缺 Mode ${m}`);
  for (const ep of ['/api/governor/translate', '/api/governor/forecast', '/api/governor/lasso', '/api/go/step', '/api/go/iterate', '/api/exoskeleton/self-check', '/api/limbs/catalog']) assert.ok(js.includes(ep), `shell 缺 API ${ep}`);
  assert.ok(!/\.innerHTML\s*=/.test(js) && !/insertAdjacentHTML|document\.write|outerHTML\s*=/.test(js), 'shell 含 HTML 注入');
  assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(js), 'shell 含外链');
  assert.match(js, /altKey/); assert.match(js, /Escape/); assert.match(js, /pointerdown/); assert.match(js, /localStorage|lsSet/);
  assert.ok(!/type:\s*'range'|type="range"/.test(js), 'shell 不得使用 range 滑栏');
  for (const sel of ['#nt-gov-fab', '#nt-gov-float', '.nt-gov-msgs', '.nt-gov-bub']) assert.ok(css.includes(sel), `theme 缺 ${sel}`);
  assert.match(css, /#nt-gov-float\{[^}]*z-index:950/); assert.match(css, /#nt-gov-float\{[^}]*width:460px/); assert.match(css, /max-height:78vh/);
});

test('governor_ui：彻底消灭 <input type="range"> 滑栏，改为数字步进框 + 预设档位按钮', () => {
  const s = readPage('governor_ui');
  assert.ok(!/<input[^>]*type=["']range["']/i.test(s), '/governor 仍含 range 滑栏');
  for (const id of ['gvConf', 'gvRadius', 'gvWin']) assert.match(s, new RegExp(`<input type="number" id="${id}"`), `${id} 应为数字框`);
  assert.match(s, /data-presets/);
});
