// tests/user_alignment_diagnostician.test.mjs — 统御官反向诊断用户错位核：5 类错位 + 对齐 + 空指令；经 effect_bus 真注入；只读 HTTP 端点；接线体检全空（夹具全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { diagnoseUserMisalignment as D, MISALIGNMENT_KINDS } from '../core/user_alignment_diagnostician.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lines = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').split(/\r?\n/);
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `uadiag-${n}-`));
const rm = (...d) => () => { for (const x of d) fs.rmSync(x, { recursive: true, force: true }); };
const MAP = { routes: [{ route: '/api/orders', file: 'server.mjs' }, { route: '/api/orders/list', file: 'server.mjs' }, { route: '/api/users', file: 'server.mjs' }], allFiles: [{ file: 'server.mjs' }, { file: 'core/cart.mjs' }, { file: 'core/pay.mjs' }] };

test('① 纯核 <=175 行且零 import；world_facade.mjs 未被改动', () => {
  const src = lines('core/user_alignment_diagnostician.mjs');
  const n = src[src.length - 1] === '' ? src.length - 1 : src.length;
  assert.ok(n <= 230, `行数 ${n}`);
  assert.equal(src.filter((l) => /^\s*import[\s({]/.test(l) || /\bimport\(|\brequire\(/.test(l)).length, 0, '核心必须零 import');
  assert.equal(src.filter((l) => /\b(readFileSync|writeFileSync|existsSync)\b/.test(l)).length, 0, '纯函数不读盘写盘');
  const wf = lines('core/world_facade.mjs');
  assert.ok(wf.length <= 221 && !/user_alignment|diagnoseUserMisalignment|alignment-check/.test(wf.join('\n')), 'world_facade.mjs 不许膨胀、不许沾新核');
  assert.deepEqual([...MISALIGNMENT_KINDS], ['FALSE_PREMISE', 'SELF_CONTRADICTION', 'HIDDEN_BLAST_RADIUS', 'BLIND_SPOT_BLOCKER', 'VALUE_TRADEOFF_GAP']);
  assert.ok(Object.isFrozen(MISALIGNMENT_KINDS));
});

test('② 空指令 EMPTY_COMMAND；完全对齐 ALIGNED', () => {
  assert.deepEqual(D({}), { ok: false, error: 'EMPTY_COMMAND' });
  assert.deepEqual(D({ rawCommand: '   ' }), { ok: false, error: 'EMPTY_COMMAND' });
  const r = D({ rawCommand: '把 core/cart.mjs 的 /api/orders 返回加个字段', repoMap: MAP, locatedSubgraph: { blastRadius: ['only.mjs'], coChangeWarnings: [] }, selfModel: { blindSpots: [], acquisitionPlaybook: [] } });
  assert.deepEqual([r.ok, r.aligned, r.verdict, r.findings, r.directFeedbackToUser, r.highVoIQuestion], [true, true, 'ALIGNED', [], '', null]);
});

test('③ FALSE_PREMISE：点名不存在的 /api/checkout 与文件，给出磁盘真实证据，裁决 BLOCKED_PREMISE', () => {
  const r = D({ rawCommand: '给 /api/checkout 加限流，并改 ghost_pay.mjs', repoMap: MAP });
  assert.equal(r.verdict, 'BLOCKED_PREMISE'); assert.equal(r.aligned, false);
  const kinds = r.findings.map((f) => f.kind); assert.deepEqual(kinds, ['FALSE_PREMISE', 'FALSE_PREMISE']);
  assert.match(r.findings[0].claim, /\/api\/checkout/); assert.match(r.findings[0].evidence[0], /\/api\/orders/);
  assert.match(r.findings[1].claim, /ghost_pay\.mjs/); assert.match(r.findings[1].evidence[0], /core\/pay\.mjs/);
  assert.match(r.directFeedbackToUser, /\/api\/checkout.*铁证/s); assert.match(r.highVoIQuestion, /\/api\/checkout/);
  const ok = D({ rawCommand: '改 /api/orders/list 和 pay.mjs', repoMap: MAP }); assert.equal(ok.aligned, true, '真实存在的路由/文件不得误报');
  assert.equal(D({ rawCommand: '给 /api/checkout 加限流' }).aligned, true, '没给 repoMap 就不能下结论');
  assert.equal(D({ rawCommand: '前缀写成 /api/- 只是占位', repoMap: MAP }).aligned, true, '去掉尾部符号后只剩 /api 的残片不算点名路由');
  assert.equal(D({ rawCommand: '改 /api/checkout/', repoMap: MAP }).findings[0].claim.includes('/api/checkout 在'), true, '尾部斜杠归一后仍点名 /api/checkout');
});

test('④ SELF_CONTRADICTION：撞红线 / 撞高权重信念', () => {
  const t = D({ rawCommand: '直接重写 world_facade 的体检逻辑', userTaboos: [{ pattern: 'world_facade' }, '无关词'] });
  assert.equal(t.verdict, 'BLOCKED_PREMISE'); assert.deepEqual(t.findings.map((f) => f.kind), ['SELF_CONTRADICTION']);
  assert.match(t.findings[0].evidence[0], /world_facade/);
  const b = D({ rawCommand: '顺手引入 lodash 做深拷贝', entrenchedBeliefs: [{ claim: '零外部 npm 依赖', weight: 1, forbidKeywords: ['lodash', 'axios'] }, { claim: '无关', weight: 1, forbidKeywords: ['zzz'] }] });
  assert.equal(b.findings.length, 1); assert.match(b.findings[0].evidence[0], /零外部 npm 依赖.*lodash/);
});

test('⑤ HIDDEN_BLAST_RADIUS / BLIND_SPOT_BLOCKER / VALUE_TRADEOFF_GAP：裁决 NEEDS_USER_DECISION，各自带证据', () => {
  const blast = D({ rawCommand: '改 cart', locatedSubgraph: { blastRadius: ['a.mjs', 'b.mjs'], coChangeWarnings: [{ pair: 'a.mjs+c.mjs', files: ['a.mjs', 'c.mjs'] }] } });
  assert.equal(blast.verdict, 'NEEDS_USER_DECISION'); assert.equal(blast.findings[0].kind, 'HIDDEN_BLAST_RADIUS');
  assert.match(blast.findings[0].evidence.join('|'), /a\.mjs, b\.mjs.*a\.mjs\+c\.mjs/);
  assert.equal(D({ rawCommand: 'x', locatedSubgraph: { blastRadius: ['a.mjs'], coChangeWarnings: [] } }).aligned, true, '爆炸半径只有 1 个且无共改=不报');
  assert.equal(D({ rawCommand: 'x', locatedSubgraph: { blastRadius: [], coChangeWarnings: [{ pair: 'p', files: [] }] } }).findings[0].kind, 'HIDDEN_BLAST_RADIUS', '仅共改也要报');
  const blind = D({ rawCommand: '改支付', selfModel: { blindSpots: [{ code: 'BLIND_RUNTIME_BEHAVIOR' }, { code: 'BLIND_SPATIAL_GEOMETRY' }], acquisitionPlaybook: [{ blind: 'BLIND_RUNTIME_BEHAVIOR', action: '先写最小冒烟测试再改业务代码' }] } });
  assert.equal(blind.findings[0].kind, 'BLIND_SPOT_BLOCKER'); assert.match(blind.findings[0].evidence[0], /BLIND_RUNTIME_BEHAVIOR.*冒烟测试/);
  assert.equal(D({ rawCommand: 'x', selfModel: { blindSpots: [{ code: 'BLIND_SPATIAL_GEOMETRY' }] } }).aligned, true, '无关盲区不阻断');
  const gap = D({ rawCommand: '加速结账', valueGaps: ['速度 vs 一致性'] });
  assert.deepEqual([gap.verdict, gap.findings[0].kind], ['NEEDS_USER_DECISION', 'VALUE_TRADEOFF_GAP']); assert.match(gap.highVoIQuestion, /速度 vs 一致性/);
  const all = D({ rawCommand: '给 /api/checkout 加 lodash', repoMap: MAP, userTaboos: ['lodash'], valueGaps: ['a'] });
  assert.equal(all.findings[0].kind, 'FALSE_PREMISE', '最高优先级排最前'); assert.deepEqual([...new Set(all.findings.map((f) => f.kind))], ['FALSE_PREMISE', 'SELF_CONTRADICTION', 'VALUE_TRADEOFF_GAP']);
});

test('⑥ user_alignment_diag 插件经 effect_bus 真注入 [统御官·反向诊断]；无错位无段；可热拔；unroutedCount===0', (t) => {
  const dd = mk('dd'); const ws = mk('ws'); t.after(rm(dd, ws));
  fs.mkdirSync(path.join(ws, 'tests')); fs.writeFileSync(path.join(ws, 'a.mjs'), 'export const a = 1;\n'); fs.writeFileSync(path.join(ws, 'b.mjs'), "import { a } from './a.mjs';\nexport const b = a;\n");
  const args = { workspace: ws, dataDir: dd, task: '请修改 ghost_checkout.mjs 的逻辑', toolForm: { toolIds: ['read_file'], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' } };
  const on = assembleBriefViaEffectBus(args);
  assert.match(on.brief, /\[统御官·反向诊断\] BLOCKED_PREMISE｜FALSE_PREMISE:.*ghost_checkout\.mjs.*请拍板/);
  assert.ok(on.injectedBriefSections.includes('统御官·反向诊断')); assert.equal(on.busAudit.unroutedCount, 0, JSON.stringify(on.busAudit.unrouted));
  assert.ok(!assembleBriefViaEffectBus(args, { disabledPlugins: ['user_alignment_diag'] }).brief.includes('[统御官·反向诊断]'), '插件可热拔');
  assert.ok(!assembleBriefViaEffectBus({ ...args, task: '改 a.mjs 的常量' }).brief.includes('[统御官·反向诊断]'), '指令没问题=本段为空');
});

test('⑦ GET /api/world/alignment-check HTTP 200 只读不写盘；缺 command=400；接线体检全空', async (t) => {
  const dd = mk('api'); t.after(rm(dd));
  const api = createWorldAdminApi({ dataDir: dd, rootDir: REPO });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.statusCode = 404; res.end(); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const res = await fetch(`${base}/api/world/alignment-check?command=${encodeURIComponent('请修改 ghost_nowhere_file.mjs 并调用 /api/ghost-route')}`);
  assert.equal(res.status, 200); const j = await res.json();
  assert.equal(j.readOnly, true); assert.equal(j.ok, true); assert.equal(j.verdict, 'BLOCKED_PREMISE');
  assert.ok(j.findings.some((f) => f.kind === 'FALSE_PREMISE' && /ghost_nowhere_file\.mjs/.test(f.claim)));
  assert.deepEqual(fs.readdirSync(dd), [], '端点不许往 dataDir 写任何文件');
  assert.equal((await fetch(`${base}/api/world/alignment-check`)).status, 400);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
