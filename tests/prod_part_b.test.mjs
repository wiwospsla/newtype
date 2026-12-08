// tests/prod_part_b.test.mjs — 生产级排雷 Part B：双时态 ATMS 知识消化核 + A2UI Easy/Hard 真接线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBeliefStore, assertBelief, retractPremise, quarantineAndDigest, snapshotBeliefs } from '../core/belief_digest.mjs';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const lines = (rel) => read(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `partb-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const B = (id, claim, scope, extra = {}) => ({ id, claim, scope, validFrom: 1, verbatimRef: `quote#${id}`, now: 10, ...extra });

test('① belief_digest <= 175 行且零相对 import；world_facade <= 220', () => {
  assert.ok(lines('core/belief_digest.mjs') <= 175, `belief_digest ${lines('core/belief_digest.mjs')}`);
  assert.ok(lines('core/world_facade.mjs') <= 220, `world_facade ${lines('core/world_facade.mjs')}`);
  const specs = [...read('core/belief_digest.mjs').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(specs.filter((s) => s.startsWith('.')), [], '零相对 import');
  assert.deepEqual(specs.filter((s) => !s.startsWith('node:')), [], '只许 node: 内置模块');
});

test('② 缺 verbatimRef 拒收；同 scope 冲突确定性失效旧信念；同 claim 重复不重写；不同 scope 互不影响', () => {
  const s = createBeliefStore();
  assert.deepEqual(assertBelief(s, { id: 'x', claim: 'c', scope: 'sc', validFrom: 1, now: 2 }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(assertBelief(s, { ...B('x', 'c', 'sc'), verbatimRef: '   ' }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.equal(Object.keys(s.beliefs).length, 0, '被拒的不入库');
  assert.equal(assertBelief(s, B('old', '端口是 18900', 'port')).ok, true);
  assert.equal(assertBelief(s, B('other', '用 SQLite', 'db')).ok, true);
  assert.equal(assertBelief(s, B('dup', '端口是 18900', 'port')).error, 'SAME_CLAIM_ACTIVE');
  const r = assertBelief(s, B('new', '端口是 18901', 'port', { validFrom: 20, now: 30 }));
  assert.equal(r.ok, true); assert.deepEqual(r.superseded, ['old']);
  assert.equal(s.beliefs.old.validTo, 30, '旧信念 validTo = now');
  assert.equal(s.beliefs.new.validTo, null);
  assert.equal(s.active.port.id, 'new'); assert.equal(s.active.db.id, 'other', '别的 scope 不受影响');
  assert.equal(s.beliefs.old.verbatimRef, 'quote#old', '历史信念原文指针仍在（双时态保留历史）');
  assert.equal(assertBelief(s, B('new', 'z', 'zz')).error, 'DUPLICATE_ID');
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, '可序列化');
});

test('③ ATMS 级联：撤销 A => 只靠 A 的 B（及其下游 E）失效；靠 A 和有效 C 的 D 保留', () => {
  const s = createBeliefStore();
  for (const [id, sc, from] of [['A', 'a', []], ['C', 'c', []], ['B', 'b', ['A']], ['D', 'd', ['A', 'C']], ['E', 'e', ['B']]]) {
    assert.equal(assertBelief(s, B(id, `claim-${id}`, sc, { derivedFrom: from })).ok, true);
  }
  const r = retractPremise(s, 'A', 50);
  assert.deepEqual([...r.retractedIds].sort(), ['A', 'B', 'E']);
  assert.deepEqual(r.preservedIds, ['D']);
  for (const id of ['A', 'B', 'E']) assert.equal(s.beliefs[id].validTo, 50, id);
  assert.equal(s.beliefs.D.validTo, null, 'D 还有有效前提 C，不能误伤');
  assert.equal(s.beliefs.C.validTo, null);
  assert.equal(s.active.d.id, 'D'); assert.equal(s.active.b, undefined, '失效的撤出 active');
  const r2 = retractPremise(s, 'C', 60); // C 也撤 => D 再无支撑，必须跟着失效
  assert.deepEqual([...r2.retractedIds].sort(), ['C', 'D']); assert.equal(s.beliefs.D.validTo, 60);
  assert.equal(retractPremise(s, 'A', 70).ok, false, '已失效的前提不能重复撤');
  assert.equal(retractPremise(s, 'nope', 70).ok, false);
});

test('④ 隔离区：缺物证 / 反事实不过 / 考官抛错 => 进 rejected 不污染 active；通过才转正并移出隔离区', () => {
  const s = createBeliefStore();
  const pass = () => ({ passed: true });
  const bad = quarantineAndDigest(s, B('q1', '网上说 X 永远成立', 'web'), () => ({ passed: false, reason: '反例存在' }), 5);
  assert.deepEqual(bad, { ok: false, stage: 'counterfactual' });
  assert.equal(s.rejected.length, 1); assert.equal(s.rejected[0].stage, 'counterfactual');
  assert.deepEqual(s.active, {}); assert.equal(s.quarantine.length, 0, '处理完不滞留隔离区');
  assert.equal(quarantineAndDigest(s, B('q2', 'c', 'web'), () => { throw new Error('boom'); }, 5).stage, 'counterfactual');
  assert.equal(quarantineAndDigest(s, B('q3', 'c', 'web'), () => ({ passed: 'yes' }), 5).ok, false, '只认严格 passed:true');
  assert.equal(quarantineAndDigest(s, B('q4', 'c', 'web'), null, 5).ok, false, '没有考官 = 不放行');
  let called = false;
  const noRef = quarantineAndDigest(s, { id: 'q5', claim: 'c', scope: 'web', validFrom: 1 }, () => { called = true; return { passed: true }; }, 5);
  assert.equal(noRef.ok, false); assert.equal(noRef.stage, 'verbatim'); assert.equal(called, false, '没物证连考官都不用叫');
  assert.deepEqual(s.active, {}); assert.equal(Object.keys(s.beliefs).length, 0);
  const ok = quarantineAndDigest(s, B('q6', '实测 Y 成立', 'web'), pass, 7);
  assert.equal(ok.ok, true); assert.equal(ok.stage, 'digested');
  assert.equal(s.active.web.id, 'q6'); assert.equal(s.quarantine.length, 0);
  const snap = snapshotBeliefs(s);
  assert.equal(snap.active.length, 1); assert.equal(snap.rejected, 5);
});

test('⑤ GET /api/world/beliefs 免口令只读；facade 同一份实现；user_ui 含 Easy/Hard 与 projection/modes 接线；体检全空', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = fs.readdirSync(dir).sort().join(',');
  const r = await getJson(port, '/api/world/beliefs');
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.contract.required, ['id', 'claim', 'scope', 'validFrom', 'verbatimRef']);
  assert.deepEqual(r.json.active, []); assert.equal(r.json.rejected, 0);
  assert.equal(fs.readdirSync(dir).sort().join(','), before, '只读：不新增任何文件');
  const f = createWorldFacade(tmp('facade'));
  assert.equal(f.beliefs.assertBelief(f.beliefs.store, B('f1', 'c', 's')).ok, true);
  assert.equal(f.beliefs.snapshot().active[0].id, 'f1');
  assert.equal(createWorldFacade(tmp('facade2')).beliefs.snapshot().active.length, 0, '各 facade 信念库互相独立');
  const html = read('cage-app/user_ui.html');
  assert.match(html, /id="viewEasy"[^>]*setView\('easy'\)/); assert.match(html, /id="viewHard"[^>]*setView\('hard'\)/);
  assert.match(html, /\/api\/world\/projection\?mode=easy/); assert.match(html, /\/api\/world\/modes\?ids=builder&ui=1/);
  assert.match(html, /<body class="easy">/, '默认 Easy');
  for (const keep of ['id="glass"', 'id="dossierDrawer"', 'id="omniDrawer"', 'id="chatBox"', 'id="rulesDrawer"', 'onclick="send()"']) assert.ok(html.includes(keep), `Hard 面板不许丢：${keep}`);
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
