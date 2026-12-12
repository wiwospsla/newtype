// tests/regression/mess_to_clarity_engine.test.mjs — 烂摊子整理引擎：真实仓库分格局 / 混乱文本分格局 / 单块深度剖析 / 真实 HTTP 与悬浮统御官接线
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { partitionMessIntoSectors, analyzeSingleSector } from '../../cage-app/mess_to_clarity_engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const MESS = '线上 502 接口超时，网关一直报错。\nUI 白屏黑底，页面打开什么都没有；\n1. JSON 损坏丢数据 cage-app/proxy.mjs 落盘异常 2. 测试挂起不退出';

test('引擎纯度：<=175 行、零外部依赖、无字面量换行切分', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cage-app/mess_to_clarity_engine.mjs'), 'utf8');
  assert.ok(src.split(/\r?\n/).length <= 176, '行数（含末尾空行）');
  assert.equal(src.includes(".split('\\n')"), false);
  for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) assert.ok(m[1].startsWith('.') || m[1].startsWith('node:'), `外部依赖：${m[1]}`);
  for (const bad of [null, undefined, 0, 'x', [], { rootDir: null, messyText: 5, focusFiles: 'a' }, { rootDir: 'Z:/__nope__' }]) { const r = partitionMessIntoSectors(bad); assert.equal(r.ok, true); assert.ok(Array.isArray(r.sectors)); }
  assert.equal(analyzeSingleSector(null).error, 'SECTOR_NOT_FOUND');
});

test('真实仓库 D:\\newtype：分出 >=3 个独立格局，推荐顺序 >=3，humanSummary 非空，格局字段完整', () => {
  const r = partitionMessIntoSectors({ rootDir: ROOT });
  assert.ok(r.sectors.length >= 3, `格局数 ${r.sectors.length}`); assert.ok(r.globalPicture.recommendedOrder.length >= 3); assert.ok(r.globalPicture.humanSummary.length > 10);
  assert.equal(new Set(r.sectors.map((s) => s.id)).size, r.sectors.length, '格局 id 唯一');
  const seen = new Set();
  for (const s of r.sectors) {
    for (const k of ['id', 'name', 'kind', 'nodeCount', 'issueCount', 'healthStatus', 'globalWeight', 'entryAnchor', 'sampleNodes', 'issues', 'crossSectorLinks', 'summary']) assert.ok(k in s, `${s.id} 缺 ${k}`);
    assert.ok(['STABLE', 'TENSE', 'CRITICAL'].includes(s.healthStatus)); assert.equal(s.kind, 'repo_sector');
    for (const n of s.sampleNodes) assert.equal(seen.has(n), false, `${n} 同时出现在两个格局`), seen.add(n);
  }
  assert.equal(r.globalPicture.totalSectors, r.sectors.length); assert.equal(r.globalPicture.totalNodes, r.sectors.reduce((n, s) => n + s.nodeCount, 0));
  assert.deepEqual(r.globalPicture.recommendedOrder.map((o) => o.rank), r.globalPicture.recommendedOrder.map((_, i) => i + 1));
  const ranks = r.globalPicture.recommendedOrder.map((o) => ({ CRITICAL: 3, TENSE: 2, STABLE: 1 })[r.sectors.find((s) => s.id === o.sectorId).healthStatus]); assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a), '告急的排前面');
});

test('混乱文本：4 类问题拆成互不串乱的格局，文件线索挂回仓内格局', () => {
  const r = partitionMessIntoSectors({ messyText: MESS, rootDir: ROOT }); const mess = r.sectors.filter((s) => s.kind === 'mess_sector');
  assert.ok(mess.length >= 3, mess.map((s) => s.id).join()); const byId = Object.fromEntries(mess.map((s) => [s.id, s]));
  assert.match(byId['mess:gateway'].issues.map((i) => i.text).join(), /502/); assert.match(byId['mess:ui'].issues.map((i) => i.text).join(), /白屏/);
  assert.match(byId['mess:data'].issues.map((i) => i.text).join(), /JSON/); assert.match(byId['mess:test'].issues.map((i) => i.text).join(), /挂起/);
  const all = mess.flatMap((s) => s.issues.map((i) => i.text)); assert.equal(new Set(all).size, all.length, '同一碎片不得进两个格局');
  assert.ok(!byId['mess:gateway'].issues.some((i) => /白屏|挂起/.test(i.text)), '网关格局不串 UI/测试问题');
  assert.equal(byId['mess:data'].entryAnchor, 'cage-app/proxy.mjs'); assert.ok(byId['mess:data'].crossSectorLinks.some((l) => l.targetSectorId === 'repo:cage-app'));
  assert.equal(byId['mess:gateway'].healthStatus, 'CRITICAL');
  assert.equal(partitionMessIntoSectors({ messyText: MESS }).sectors.every((s) => s.kind === 'mess_sector'), true, '无 rootDir 只有文本格局');
});

test('单块深度剖析：仓内格局与文本格局都给全 4 段；未知 sectorId 诚实返回 SECTOR_NOT_FOUND', () => {
  const r = analyzeSingleSector({ rootDir: ROOT, sectorId: 'repo:cage-app' });
  assert.equal(r.ok, true); assert.equal(r.readOnly, true); assert.equal(r.sector.id, 'repo:cage-app');
  assert.ok(r.localSituation.thinkingVerdict && typeof r.localSituation.narrowedProblem === 'boolean' && Array.isArray(r.localSituation.diagnostics));
  assert.ok(r.vitalMove.target && r.vitalMove.whyVital && r.vitalMove.firstStep);
  for (const k of ['linkedSectors', 'futureRippleCount', 'unshieldedLeaks', 'cleanlyDetachable', 'isolationAdvice']) assert.ok(k in r.spilloverToGlobal, k);
  assert.ok(r.spilloverToGlobal.futureRippleCount > 0, '真实入口应有未来光锥'); assert.ok(r.actionChecklist.length >= 3 && r.actionChecklist.length <= 6); assert.ok(r.actionChecklist.every((a) => a.action && a.verify));
  const m = analyzeSingleSector({ rootDir: ROOT, messyText: MESS, sectorId: 'mess:gateway' }); assert.equal(m.ok, true); assert.ok(m.actionChecklist.length >= 3); assert.match(m.localSituation.rootCause, /502/);
  const bad = analyzeSingleSector({ rootDir: ROOT, sectorId: 'repo:__nope__' }); assert.equal(bad.ok, false); assert.equal(bad.error, 'SECTOR_NOT_FOUND'); assert.ok(bad.availableSectors.length >= 3 && bad.availableSectors.every((s) => s.id));
});

test('真实 HTTP：partition / sector 200，未知格局 404，超长 413，收集器记账；newtype_shell.js 接入且零外链零 innerHTML', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mtc-')); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const res = await postJson(`${base}/api/situation/partition`, { messyText: MESS }); assert.equal(res.status, 200); const j = await res.json();
    assert.equal(j.ok, true); assert.ok(j.sectors.length >= 3); assert.ok(j.sectors.some((s) => s.id === 'mess:gateway')); assert.ok(j.globalPicture.recommendedOrder.length >= 3);
    const sr = await postJson(`${base}/api/situation/sector`, { sectorId: 'mess:gateway', messyText: MESS }); assert.equal(sr.status, 200); const s = await sr.json();
    assert.equal(s.ok, true); assert.ok(s.localSituation && s.vitalMove && s.spilloverToGlobal && s.actionChecklist.length >= 3);
    const nf = await postJson(`${base}/api/situation/sector`, { sectorId: 'nope' }); assert.equal(nf.status, 404); assert.equal((await nf.json()).error, 'SECTOR_NOT_FOUND');
    assert.equal((await postJson(`${base}/api/situation/partition`, { messyText: 'x'.repeat(20000) })).status, 413);
    assert.equal((await postJson(`${base}/api/situation/sector`, { sectorId: 'a', messyText: 'x'.repeat(20000) })).status, 413);
    const h = await (await fetch(`${base}/api/collector/health`)).json(); assert.ok(h.totalRecorded >= 1, '请求被收集器记账');
    const shell = await (await fetch(`${base}/assets/newtype_shell.js`)).text();
    assert.ok(shell.includes('/api/situation/partition') && shell.includes('/api/situation/sector') && shell.includes('理烂摊子'));
    assert.doesNotMatch(shell, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/); assert.doesNotMatch(shell, /(?:src|href)\s*=\s*['"]https?:\/\//); assert.doesNotMatch(shell, /fetch\(\s*['"]https?:/);
  } finally { await app.stop?.(); up.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('打包必带清单含 mess_to_clarity_engine.mjs', () => {
  assert.ok(fs.readFileSync(path.join(ROOT, 'tools/pack_release.mjs'), 'utf8').includes("'cage-app/mess_to_clarity_engine.mjs'"));
});
