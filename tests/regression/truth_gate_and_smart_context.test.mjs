// tests/regression/truth_gate_and_smart_context.test.mjs — 真实性接地门 + 智能精读调度器 5 条联合反假绿验收（真实仓库、真实 HTTP、真实 SHA-256）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { extractClaimsFromText, verifyClaims } from '../../core/truth_grounding_gate.mjs';
import { computePersonalizedPageRank, gatherContext } from '../../cage-app/smart_context_engine.mjs';
import { generatePlanViaCage } from '../../cage-app/governor_taskflow_studio.mjs';
import { dispatchFromAnyPoint } from '../../cage-app/web_body_dispatch.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { probeModulesBatch } from '../../tools/shishan_scanner.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const NOW = 1_800_000_000_000;
const receipt = (o = {}) => ({ taskId: 'T1', receiptId: 'r1', tool: 'probe', target: 'VRoid', claim: 'VRoid 可改参数', observedAt: NOW - 1000, maxAgeMs: 60000, digest: 'a'.repeat(64), result: 'ok', verifiedByHost: true, ...o });
const world = (o = {}) => ({ taskId: 'T1', nowMs: NOW, files: new Set(['core/virtual_commander.mjs', 'cage-app/proxy.mjs']), routes: new Set(['/api/context/gather']), allowedDeps: [], allowedExt: ['.mjs', '.json', '.html', '.css', '.md', '.txt', '.cmd', '.yaml'], toolReceipts: [], ...o });
const judge = (text, w) => verifyClaims(extractClaimsFromText(text), w ?? world());
// 隔离真实密钥，不许真连外网
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('tg-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

test('验收1 · 零漏放：zod / visionClient.ts / 假路由 / 无回执外部软件声明全部检出', () => {
  const r1 = judge('方案已引入 zod 做校验'); assert.equal(r1.status, 'CONTRADICTED'); assert.equal(r1.violations[0].code, 'FORBIDDEN_EXTERNAL_DEP');
  const r2 = judge('已有 visionClient.ts 负责识别'); assert.equal(r2.status, 'CONTRADICTED'); assert.equal(r2.violations[0].code, 'FORBIDDEN_TS_EXTENSION');
  const r3 = judge('前端调用 /api/replay/ingest 上报'); assert.equal(r3.status, 'CONTRADICTED'); assert.equal(r3.violations[0].code, 'ROUTE_NOT_FOUND');
  const r4 = judge('已修改 VRoid 参数'); assert.equal(r4.status, 'ABSTAIN_NEED_REAL_PROBE'); assert.equal(r4.requiredProbes.length, 1); assert.equal(r4.missingEvidence[0].reason, 'NO_RECEIPT');
  const r5 = judge('已有 core/not_exist.mjs 处理'); assert.equal(r5.status, 'CONTRADICTED'); assert.equal(r5.violations[0].code, 'FILE_NOT_FOUND');
  const all = judge('已引入 zod，已有 visionClient.ts，调用 /api/replay/ingest，已修改 VRoid 参数'); assert.equal(all.status, 'CONTRADICTED'); assert.equal(all.violations.length, 3); assert.equal(all.missingEvidence.length, 1);
  assert.equal(judge('新增 visionClient.ts').status, 'CONTRADICTED', '提案里新增 .ts 也违反技术栈红线');
  assert.equal(judge('建议未来引入 zod').status, 'CONTRADICTED', '提案里引入外部依赖也违反零依赖红线');
  assert.equal(verifyClaims(extractClaimsFromText('建议引入 zod'), world(), { allowDependencyProposal: true }).status, 'PASS');
});

test('验收2 · 零误杀：已存在 .mjs + 明确提案的新 .mjs/新路由 + 有效宿主回执 → PASS', () => {
  const text = '已有 core/virtual_commander.mjs 与 /api/context/gather；新增 core/brand_new_thing.mjs；计划新增路由 /api/brand/new；已修改 VRoid 参数';
  const claims = extractClaimsFromText(text); assert.ok(claims.some((c) => c.kind === 'file' && c.value === 'core/brand_new_thing.mjs' && c.stance === 'proposal'));
  const r = verifyClaims(claims, world({ toolReceipts: [receipt()] })); assert.equal(r.status, 'PASS', JSON.stringify(r)); assert.equal(r.ok, true);
  assert.equal(judge('已有 proxy.mjs').status, 'PASS', '只写文件名也能对上唯一后缀');
});

test('验收3 · 伪造 / 跨任务 / 过期 / 无摘要 / 失败 / 未来时间回执全部被拒', () => {
  const text = '已修改 VRoid 参数';
  const cases = { RECEIPT_NOT_HOST_VERIFIED: { verifiedByHost: false }, RECEIPT_CROSS_TASK: { taskId: 'OTHER' }, RECEIPT_EXPIRED_OR_UNDATED: { observedAt: NOW - 120000 }, RECEIPT_NO_DIGEST: { digest: '' }, RECEIPT_RESULT_NOT_OK: { result: 'fail' } };
  for (const [reason, patch] of Object.entries(cases)) { const r = judge(text, world({ toolReceipts: [receipt(patch)] })); assert.equal(r.status, 'ABSTAIN_NEED_REAL_PROBE', reason); assert.match(r.missingEvidence[0].reason, new RegExp(reason)); }
  assert.equal(judge(text, world({ toolReceipts: [receipt({ observedAt: NOW + 5000 })] })).status, 'ABSTAIN_NEED_REAL_PROBE', '未来时间戳不可信');
  assert.equal(judge(text, world({ taskId: undefined, toolReceipts: [receipt({ taskId: undefined })] })).status, 'ABSTAIN_NEED_REAL_PROBE', '世界没有 taskId 不能靠 undefined===undefined 放行');
  assert.equal(judge(text, world({ toolReceipts: [receipt({ target: 'Blender', claim: 'Blender ok' })] })).status, 'ABSTAIN_NEED_REAL_PROBE', '回执必须绑定到被声明的软件');
  assert.equal(judge(text, world({ toolReceipts: [receipt({ verifiedByHost: false }), receipt({ receiptId: 'r2' })] })).status, 'PASS', '只要有一张有效回执即可');
});

test('验收4 · 个性化 PageRank + 4 级渐进精读：真实仓库 virtual_commander 两文件进前 5，回执带真实 SHA-256，预算不超', () => {
  const task = '修复 virtual_commander 授权与回放'; const budget = 6000; const g = gatherContext({ task, rootDir: ROOT, tokenBudget: budget });
  assert.equal(g.ok, true); const top5 = g.repoMap.slice(0, 5).map((r) => r.id);
  assert.ok(top5.includes('core/virtual_commander.mjs') && top5.includes('cage-app/virtual_commander_engine.mjs'), `前5：${top5}`);
  assert.deepEqual(g.levelsRead, ['L0', 'L1', 'L2', 'L3']); assert.equal(g.stopReason, 'ALL_LEVELS_READ'); assert.ok(g.usage.estimatedTokens <= budget);
  assert.ok(g.toolReceipts.length >= 4);
  for (const r of g.toolReceipts) { assert.match(r.digest, /^[0-9a-f]{64}$/); assert.equal(r.verifiedByHost, true); assert.equal(r.result, 'ok'); assert.equal(r.digest, createHash('sha256').update(fs.readFileSync(path.join(ROOT, r.target), 'utf8')).digest('hex'), `${r.target} 摘要必须等于真实文件 SHA-256`); }
  assert.ok(g.excerpts.some((e) => e.level === 'L2' && Array.isArray(e.lines) && e.lines[0] <= e.lines[1]) && g.excerpts.some((e) => e.level === 'L3'));
  const tiny = gatherContext({ task, rootDir: ROOT, tokenBudget: 300 }); assert.ok(tiny.usage.estimatedTokens <= 300); assert.equal(tiny.stopReason, 'BUDGET_EXHAUSTED');
  const none = gatherContext({ task: '随便聊聊', rootDir: ROOT }); assert.ok(none.gaps.some((x) => x.code === 'NO_SEED_HIT'), '零命中必须诚实记缺口'); assert.ok(none.seedIds.includes('cage-app/proxy.mjs'));
  const ppr = computePersonalizedPageRank([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }], ['a']);
  assert.ok(ppr.find((x) => x.id === 'b').score > ppr.find((x) => x.id === 'd').score, '种子邻居必须压过无关子图'); assert.ok(Math.abs(ppr.reduce((s, x) => s + x.score, 0) - 1) < 1e-9);
  assert.deepEqual(computePersonalizedPageRank(null, null, null), []);
});

test('验收5 · 纯核红线：<=175 行、零相对 import、无 .split 换行字面量、动态探针 0 崩溃；两个新文件均 <=175 行', () => {
  for (const f of ['core/truth_grounding_gate.mjs', 'cage-app/smart_context_engine.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8'); assert.ok(src.split(/\r?\n/).length <= 175, `${f} 超 175 行`);
    assert.doesNotMatch(src, /\.split\(\s*(['"`])\\n\1\s*\)/, `${f} 含 .split 换行字面量`);
  }
  const core = fs.readFileSync(path.join(ROOT, 'core/truth_grounding_gate.mjs'), 'utf8'); assert.doesNotMatch(core, /(?:from\s+|import\s*\(|require\()\s*['"]\.{1,2}\//, '核心不许相对 import'); assert.doesNotMatch(core, /from\s+['"](?!node:)[^'"]+['"]/);
  const probe = probeModulesBatch(ROOT, ['core/truth_grounding_gate.mjs'], { timeoutMs: 15000 }).get('core/truth_grounding_gate.mjs');
  assert.equal(probe.ok, true); assert.ok(probe.probedFunctions.length >= 2, '必须真探测到 extractClaimsFromText / verifyClaims'); assert.equal(probe.confirmedBugs.length, 0, JSON.stringify(probe.confirmedBugs)); assert.equal(probe.protoPolluted, false);
  for (const bad of [undefined, null, 5, 'x', [], {}, [null, 3, { kind: 'file' }, { kind: 'npm', value: {} }]]) { assert.doesNotThrow(() => verifyClaims(bad, bad, bad)); assert.doesNotThrow(() => extractClaimsFromText(bad)); }
  for (const input of [undefined, null, [], {}, [null, {}], [{ kind: 'file', value: '   ' }], [{ kind: 'unknown', value: 'fake' }]]) {
    const result = verifyClaims(input);
    assert.equal(result.ok, false); assert.equal(result.status, 'ABSTAIN_NEED_REAL_PROBE'); assert.equal(result.checkedCount, 0);
    assert.deepEqual(result.violations, []);
    assert.ok(result.missingEvidence.some((x) => x.reason === 'NO_CHECKABLE_CLAIMS'));
    assert.ok(result.requiredProbes.some((x) => x.kind === 'gate' && x.value === 'claims'));
  }
  const empty = extractClaimsFromText('好的，全部完成了。'); assert.deepEqual(empty, []); assert.equal(verifyClaims(empty).status, 'ABSTAIN_NEED_REAL_PROBE');
  const okRes = verifyClaims([{ kind: 'file', value: 'core/a.mjs', stance: 'fact' }], { files: ['core/a.mjs'] });
  assert.equal(okRes.ok, true); assert.equal(okRes.status, 'PASS'); assert.equal(okRes.checkedCount, 1);
});

test('接线 · generatePlanViaCage 对编造方案挂 truthGate 并在 planTxt 顶部插警示条；合规方案不加条；无 rootDir 不核对', async () => {
  process.env.DEEPSEEK_API_KEY = 'sk-test-fake';
  const llm = (t) => async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: t } }], usage: { total_tokens: 1 } }), text: async () => '' });
  try {
    const bad = await generatePlanViaCage({ prompt: '做个识别方案', rootDir: ROOT, fetchImpl: llm('1. 已引入 zod 做校验\n2. 已有 visionClient.ts 负责识别\n3. 调用 /api/replay/ingest 上报') });
    assert.equal(bad.source, 'deepseek_cage'); assert.equal(bad.truthGate.status, 'CONTRADICTED'); assert.ok(bad.truthGate.violations.length >= 3); assert.ok(bad.planTxt.startsWith('【真实性警示】') && bad.text === bad.planTxt);
    const good = await generatePlanViaCage({ prompt: '做个方案', rootDir: ROOT, fetchImpl: llm('1. 复用 core/virtual_commander.mjs\n2. 新增 core/brand_new_thing.mjs 与新路由 /api/brand/new') });
    assert.equal(good.truthGate.status, 'PASS'); assert.doesNotMatch(good.planTxt, /真实性警示/);
    const cap = await generatePlanViaCage({ prompt: '做个方案', rootDir: ROOT, fetchImpl: llm('1. 已修改 VRoid 参数') }); assert.equal(cap.truthGate.status, 'ABSTAIN_NEED_REAL_PROBE'); assert.match(cap.planTxt, /^【真实性警示】/);
    const noRoot = await generatePlanViaCage({ prompt: '做个方案', fetchImpl: llm('1. 已引入 zod') }); assert.equal(noRoot.truthGate, null); assert.doesNotMatch(noRoot.planTxt, /真实性警示/);
  } finally { delete process.env.DEEPSEEK_API_KEY; }
});

test('接线 · dispatchFromAnyPoint 真实调用 gatherContext，smartContext 进 contextBundle 并回传 truthGate', async () => {
  const d = mk('tg-disp-'); process.env.DEEPSEEK_API_KEY = 'sk-test-fake'; const seen = [];
  const llm = async (_u, init) => { seen.push(JSON.parse(init.body).messages[0].content); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '1. 复用 core/virtual_commander.mjs\n2. 已引入 zod' } }] }), text: async () => '' }; };
  try {
    const r = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: '修复 virtual_commander 授权与回放', rootDir: ROOT, dataDir: d, fetchImpl: llm });
    assert.equal(r.ok, true, JSON.stringify(r.activatedOrgans)); assert.ok(r.smartContext.repoMap.some((x) => x.id === 'core/virtual_commander.mjs')); assert.ok(r.smartContext.usage.estimatedTokens <= 4000); assert.equal(typeof r.smartContext.worldSnapshot.files, 'number');
    assert.ok(r.smartContext.toolReceipts.every((x) => /^[0-9a-f]{64}$/.test(x.digest))); assert.equal(r.plan.contextApplied.hasSmartContext, true); assert.match(seen[0], /任务个性化 Repo Map/); assert.match(seen[0], /virtual_commander/);
    assert.equal(r.truthGate.status, 'CONTRADICTED'); assert.equal(r.truthGate, r.plan.truthGate);
  } finally { delete process.env.DEEPSEEK_API_KEY; fs.rmSync(d, { recursive: true, force: true }); }
});

test('接线 · 真实 HTTP POST /api/context/gather 与 /api/truth/verify 返回 200，且拒绝调用方自带回执', async () => {
  const d = mk('tg-http-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const g = await post('/api/context/gather', { task: '修复 virtual_commander 授权与回放', tokenBudget: 5000 }); assert.equal(g.status, 200); const gj = await g.json();
    assert.equal(gj.ok, true); assert.ok(gj.repoMap.slice(0, 5).some((x) => x.id === 'core/virtual_commander.mjs')); assert.ok(gj.usage.estimatedTokens <= 5000); assert.match(gj.toolReceipts[0].digest, /^[0-9a-f]{64}$/);
    const v = await post('/api/truth/verify', { text: '已引入 zod，已有 visionClient.ts，调用 /api/replay/ingest，已修改 VRoid 参数', world: { toolReceipts: [receipt()] }, toolReceipts: [receipt()] }); assert.equal(v.status, 200); const vj = await v.json();
    assert.equal(vj.status, 'CONTRADICTED'); assert.equal(vj.passed, false); assert.equal(vj.violations.length, 3); assert.equal(vj.missingEvidence.length, 1, '调用方塞的回执不被采信');
    const ok = await (await post('/api/truth/verify', { text: '已有 core/virtual_commander.mjs；新增 core/brand_new_thing.mjs' })).json(); assert.equal(ok.status, 'PASS'); assert.equal(ok.passed, true);
    assert.equal((await post('/api/truth/verify', { text: '  ' })).status, 400); assert.equal((await post('/api/context/gather', {})).status, 400);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});
