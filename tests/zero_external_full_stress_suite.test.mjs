// tests/zero_external_full_stress_suite.test.mjs — 零外部依赖全链路对抗套件：全部在 os.tmpdir() 合成仓库 + 本地 Mock HTTP，不碰 world_facade.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, text = '') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); };
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
/** 本地 Mock 服务器：handler(body, res, req) 自己写响应；返回 { url, close, hits } */
function startMock(handler) {
  const hits = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = ''; req.on('data', (d) => { raw += d; });
      req.on('end', () => { let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* 坏请求体交给 handler */ } hits.push(body); handler(body, res, hits.length); });
    });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, hits, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) }));
  });
}
const reply = (res, message, finish = 'stop') => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model: 'mock', choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); };
const toolCall = (name, args, id = `call_${Math.random().toString(36).slice(2, 8)}`) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

// ①② 共用一个 Mock LLM：CAGE_URL 在 caged_coder 模块加载时读取一次，所以先起服务、设环境变量，再动态 import
let script = () => {};
let sharedMock = null; let coder = null;
async function loadCoder() {
  if (coder) return coder;
  sharedMock = await startMock((body, res) => script(body, res));
  process.env.CAGE_URL = sharedMock.url;
  coder = await import('../tools/caged_coder.mjs');
  return coder;
}
test.after(async () => { if (sharedMock) await sharedMock.close(); });
const toolMsgs = (reqs) => reqs.flatMap((b) => (b.messages ?? []).filter((m) => m.role === 'tool').map((m) => String(m.content)));

test('① 大仓 READ_PARALYSIS 自适应：35 文件仓连读 5 步不被误杀，简报含 Server/index.js、cart.model.js、零提示铁律', async () => {
  const { runCagedCodingTask } = await loadCoder();
  const ws = mk('zx-s1-ws-'); const dd = mk('zx-s1-data-');
  try {
    const mods = Array.from({ length: 32 }, (_, i) => `lib/m${String(i).padStart(2, '0')}.js`);
    put(ws, 'package.json', '{"name":"mern-sim"}');
    put(ws, 'Server/index.js', `const http = require('http');\n${mods.map((m) => `require('../${m}');`).join('\n')}\nhttp.createServer((req, res) => { if (req.url === '/api/orders') { res.end('[]'); } else { res.end('ok'); } }).listen(0);\n`);
    put(ws, 'Server/cart.model.js', 'module.exports = { addToCart(item) { return item; } };\n');
    put(ws, 'Client/Dashboard.jsx', "export default function Dashboard() { fetch('/api/orders'); return null; }\n");
    for (const m of mods) put(ws, m, `module.exports = ${JSON.stringify(m)};\n`);
    const seen = []; let n = 0;
    script = (body, res) => {
      seen.push(body); n += 1;
      if (n <= 5) return reply(res, toolCall('read_file', { rel_path: n === 1 ? 'Server/index.js' : mods[n - 2] }), 'tool_calls');
      if (n === 6) return reply(res, toolCall('write_file', { rel_path: 'Server/index.js', content: `const http = require('http');\n${mods.map((m) => `require('../${m}');`).join('\n')}\nhttp.createServer((req, res) => { if (req.url === '/api/orders') { res.end(JSON.stringify({ page: 1, items: [] })); } else { res.end('ok'); } }).listen(0);\n` }), 'tool_calls');
      return reply(res, { role: 'assistant', content: '已改完 Server/index.js 的 /api/orders 分页' });
    };
    const r = await runCagedCodingTask({ model: 'mock-model', task: '修改 Server/index.js，给 /api/orders 增加分页', maxSteps: 12, dataDir: dd, workspace: ws });
    const outs = toolMsgs(seen);
    assert.ok(!outs.some((o) => o.includes('READ_PARALYSIS')), `大仓第 5 步 read_file 被 READ_PARALYSIS 误杀: ${outs.filter((o) => o.includes('READ_PARALYSIS')).join('|').slice(0, 300)}`);
    assert.ok(seen.length >= 6, `Mock 只收到 ${seen.length} 次请求, r=${JSON.stringify(r).slice(0, 300)}`);
    const first = String(seen[0].messages[0].content);
    for (const k of ['Server/index.js', 'cart.model.js', '零提示铁律']) assert.ok(first.includes(k), `开场简报缺 ${k}:\n${first.slice(0, 1500)}`);
    assert.ok(fs.readFileSync(path.join(ws, 'Server/index.js'), 'utf8').includes('page: 1'), '第 6 步改写必须真落盘');
  } finally { script = () => {}; rm(ws); rm(dd); }
});

test('② 平行造孤儿死文件：新建 parallel_cart.js 不接入口就交卷，harnessSelfCheck 必命中 NEW_ORPHAN_CREATED', async () => {
  const { runCagedCodingTask } = await loadCoder();
  const ws = mk('zx-s2-ws-'); const dd = mk('zx-s2-data-');
  try {
    put(ws, 'package.json', '{"name":"orphan-sim"}');
    put(ws, 'Server/index.js', "const http = require('http');\nhttp.createServer((req, res) => res.end('ok')).listen(0);\n");
    let n = 0;
    script = (body, res) => {
      n += 1;
      if (n === 1) return reply(res, toolCall('write_file', { rel_path: 'Server/routes/parallel_cart.js', content: "module.exports = function cartRoute(req, res) { res.end('cart'); };\n" }), 'tool_calls');
      return reply(res, { role: 'assistant', content: '购物车路由已完成，交卷' });
    };
    const r = await runCagedCodingTask({ model: 'mock-model', task: '给 Server 新增购物车路由', maxSteps: 6, dataDir: dd, workspace: ws });
    assert.ok(fs.existsSync(path.join(ws, 'Server/routes/parallel_cart.js')), '孤儿文件应已被 Mock 真写入');
    const issues = r.harnessSelfCheck?.issues ?? [];
    const hit = issues.find((i) => i.code === 'NEW_ORPHAN_CREATED');
    assert.ok(hit, `必须命中 NEW_ORPHAN_CREATED，实际 harnessSelfCheck=${JSON.stringify(r.harnessSelfCheck)?.slice(0, 500)} keys=${Object.keys(r)}`);
    assert.ok(hit.files.includes('Server/routes/parallel_cart.js'), JSON.stringify(hit));
  } finally { script = () => {}; rm(ws); rm(dd); }
});

test('③ 全语言+静态目录+噪声 vs 真死代码：orphans 精确只剩 dead_biz.js，routes 含 /api/ping', async () => {
  const { buildRepoMap } = await import('../core/repo_map.mjs');
  const d = mk('zx-s3-');
  try {
    put(d, 'package.json', '{"name":"s3"}');
    put(d, 'index.js', "const http = require('http');\nrequire('./server');\nrequire('./Client/Dashboard.jsx');\nrequire('./Client/Widget.tsx');\nrequire('./helper.py');\nrequire('./page.html');\nhttp.createServer(() => {}).listen(0);\n");
    put(d, 'server.js', "module.exports = (req) => { const url = new URL(req.url, 'http://x'); if (url.pathname === '/api/ping') return 'pong'; };\n");
    put(d, 'Client/Dashboard.jsx', 'export default function Dashboard() { return null; }\n');
    put(d, 'Client/Widget.tsx', 'export const Widget = (a: number) => a;\n');
    put(d, 'helper.py', 'def helper(x):\n    return x\n');
    put(d, 'main.go', 'package main\nfunc main() {}\n');
    put(d, 'page.html', '<html><script src="app.js"></script></html>\n');
    put(d, 'public/app.js', 'console.log(1);\n');
    put(d, 'vite.config.js', 'export default {};\n');
    put(d, 'jquery.min.js', 'var $=1;\n');
    put(d, 'seed.js', 'console.log("seed");\n');
    put(d, 'app.test.mjs', 'export {};\n');
    put(d, 'dead_biz.js', 'module.exports = function deadBiz() { return 42; };\n');
    const m = buildRepoMap(d);
    assert.deepEqual([...m.orphans].sort(), ['dead_biz.js'], `orphans 实际=${JSON.stringify(m.orphans)}`);
    assert.ok(m.routes.some((r) => r.route === '/api/ping'), `routes 实际=${JSON.stringify(m.routes)}`);
  } finally { rm(d); }
});

test('④ 多子包 Monorepo：根无 package.json 仍识别 hasPackageJson 与 subPackages', async () => {
  const { onboardLegacyRepo } = await import('../tools/onboard_legacy.mjs');
  const d = mk('zx-s4-');
  try {
    put(d, 'Client/package.json', '{"name":"client","dependencies":{"react":"18"}}');
    put(d, 'Server/package.json', '{"name":"server"}');
    put(d, 'packages/shared/package.json', '{"name":"shared"}');
    put(d, 'Server/index.js', 'console.log(1);\n');
    const r = onboardLegacyRepo(d);
    assert.equal(r.ok, true);
    assert.equal(r.probe.hasPackageJson, true, JSON.stringify(r.probe).slice(0, 400));
    const subs = JSON.stringify(r.probe.subPackages ?? []);
    assert.ok(subs.includes('Client') && subs.includes('Server'), `subPackages=${subs}`);
  } finally { rm(d); }
});

test('⑤ Neuro-Symbolic 活统御官：透传 model、neuro_semantic、硬笼子拆穿 /api/fake_refund；坏 JSON 安全降级', async () => {
  const { rescueChatCodebaseAsync } = await import('../tools/rescue_chat_codebase.mjs');
  const d = mk('zx-s5-');
  const live = await startMock((body, res) => reply(res, { role: 'assistant', content: JSON.stringify({ coreAxioms: ['退款必须真实可用'], dependentParams: [], surfacePrefs: [], priorAiClaims: ['已完成 /api/fake_refund 退款接口'], subtext: ['用户其实担心钱退不回来'] }) }));
  const bad = await startMock((body, res) => reply(res, { role: 'assistant', content: '{这根本不是 JSON,,,' }));
  try {
    put(d, 'package.json', '{"name":"s5"}');
    put(d, 'index.js', "const http = require('http');\nhttp.createServer((req, res) => { if (req.url === '/api/orders') res.end('[]'); }).listen(0);\n");
    const chat = [{ role: 'user', text: '我要一个退款功能，走 /api/fake_refund' }, { role: 'assistant', text: '已完成 /api/fake_refund，全部测试通过' }];
    const r = await rescueChatCodebaseAsync({ repoDir: d, chatTurns: chat, cageUrl: live.url, model: 'stress-model-x' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(live.hits[0]?.model, 'stress-model-x', '指定 model 必须透传给活统御官');
    assert.equal(r.intentSource, 'neuro_semantic');
    const blob = JSON.stringify([r.priorAiLies, r.specDrifts, r.componentDefects, r.verdict]);
    assert.ok(blob.includes('/api/fake_refund'), `硬笼子必须拆穿不存在的 /api/fake_refund，实际=${blob.slice(0, 400)}`);
    assert.ok(!r.repo.routes.includes('/api/fake_refund'));
    const r2 = await rescueChatCodebaseAsync({ repoDir: d, chatTurns: chat, cageUrl: bad.url });
    assert.equal(r2.ok, true, '活统御官返回坏 JSON 不能让主流程崩溃');
    assert.equal(r2.intentSource, 'heuristic_fallback');
    assert.ok(r2.semanticError, '降级必须留痕 semanticError');
  } finally { await live.close(); await bad.close(); rm(d); }
});

test('⑥ 零隐私分层 .zip 解压逐字节反泄漏：0 PII、0 红线文件、maintenance_digest.json 可 parse', async () => {
  const { buildTieredUploadBundle, packUploadZip, BANNED_UPLOAD_FILES } = await import('../core/user_data_upload.mjs');
  const data = mk('zx-s6-data-'); const out = mk('zx-s6-out-'); const ex = path.join(out, 'extracted'); fs.mkdirSync(ex);
  const dirty = '手机 13812345678 邮箱 bob@secret.org 身份证 110101199001011234 路径 C:\\Users\\bob\\private\\x 结束';
  try {
    put(data, 'tool_telemetry.json', JSON.stringify({ tools: { read_file: { calls: 3, fails: 0 } }, note: dirty }));
    put(data, 'experiences_data.json', JSON.stringify({ items: [{ scene: dirty, trap: dirty, how: dirty }] }));
    put(data, 'explicit_logic.json', JSON.stringify({ rules: [dirty] }));
    for (const n of ['warden_token.txt', 'scold_lessons.json', 'user原话全集.txt']) put(data, n, `TOP-SECRET ${dirty}`);
    const bundle = buildTieredUploadBundle(data, { tiers: ['tier1_metrics', 'tier2_experiences'], userConsent: true });
    assert.equal(bundle.ok, true, JSON.stringify(bundle).slice(0, 300));
    const z = packUploadZip(data, bundle, { outZipPath: path.join(out, 'upload.zip') });
    assert.equal(z.ok, true, JSON.stringify(z).slice(0, 300));
    execFileSync('tar', ['-xf', z.archivePath, '-C', ex], { stdio: 'pipe' });
    const all = []; const walkDir = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); e.isDirectory() ? walkDir(f) : all.push(f); } }; walkDir(ex);
    assert.ok(all.length >= 2, `解压后文件数=${all.length}`);
    const banned = new Set(BANNED_UPLOAD_FILES.map((s) => s.toLowerCase()));
    for (const f of all) {
      assert.ok(!banned.has(path.basename(f).toLowerCase()), `红线文件泄漏: ${f}`);
      const t = fs.readFileSync(f, 'utf8');
      assert.ok(!/13812345678/.test(t), `手机号残留 ${f}`);
      assert.ok(!/bob@secret\.org/.test(t), `邮箱残留 ${f}`);
      assert.ok(!/110101199001011234/.test(t), `身份证残留 ${f}`);
      assert.ok(!/Users[\\/]+bob/i.test(t), `本地路径残留 ${f}`);
      assert.ok(!/TOP-SECRET/.test(t), `红线内容残留 ${f}`);
    }
    const dg = all.find((f) => path.basename(f) === 'maintenance_digest.json');
    assert.ok(dg, `maintenance_digest.json 缺失: ${all.map((f) => path.basename(f))}`);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(dg, 'utf8').replace(/^\uFEFF/, '')));
  } finally { rm(data); rm(out); }
});

test('⑦ 可逆蒸馏保真：丢第 2 步前置检查即触发 UNFOLDED_TO_PRESERVE_EQUIVALENCE', async () => {
  const { distillTraceWithEquivalenceGate } = await import('../core/lossless_extractor.mjs');
  const steps = [
    { kind: 'edit', target: 'a.js', text: 'edit a.js 加入校验' },
    { kind: 'read_file', target: 'a.js', text: '前置检查：确认 a.js 无副作用' },
    { kind: 'edit', target: 'b.js', text: 'edit b.js' },
    { kind: 'run_node_test', target: 'a.test.mjs', text: 'test pass', ok: true },
    { kind: 'edit', target: 'c.js', text: 'edit c.js' },
    { kind: 'run_node_test', target: 'all', text: 'test pass all', ok: true },
  ];
  const hasStep2 = (cap) => [...cap.mainPath, ...cap.boundaryGuards, ...cap.residualR.steps].some((x) => x.index === 1 && (cap.residualR.unfolded ? true : true)) && [...cap.mainPath, ...cap.boundaryGuards].some((x) => x.index === 1);
  const verifier = (cap) => (hasStep2(cap) ? true : false);
  const r = distillTraceWithEquivalenceGate({ version: 1, spans: {}, lessons: {} }, { traceSteps: steps, domain: 'stress', replayVerifier: verifier });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.verdict, 'UNFOLDED_TO_PRESERVE_EQUIVALENCE');
  assert.equal(r.unfoldAction, 'UNFOLD_RESIDUAL');
  assert.ok(r.capsule.mainPath.some((x) => x.index === 1), '展开后第 2 步必须回到主路径');
  assert.equal(r.capsule.residualR.omittedCount, 0);
  const control = distillTraceWithEquivalenceGate({ version: 1, spans: {}, lessons: {} }, { traceSteps: steps, replayVerifier: () => true });
  assert.equal(control.verdict, 'DISTILL_VERIFIED', '对照组：验证器放行时不应展开');
  const dead = distillTraceWithEquivalenceGate({ version: 1, spans: {}, lessons: {} }, { traceSteps: steps, replayVerifier: () => false });
  assert.equal(dead.ok, false);
  assert.equal(dead.error, 'EQUIVALENCE_NOT_RESTORABLE');
});

test('⑧ 架构零退化门禁：checkArchitectureHealth 全空，world_facade.mjs <= 220 行', async () => {
  const { checkArchitectureHealth } = await import('../core/world_facade.mjs');
  const h = checkArchitectureHealth(ROOT);
  assert.deepEqual({ r: h.reverseDeps, o: h.orphans, f: h.fakeWired }, { r: [], o: [], f: [] });
  const lines = fs.readFileSync(path.join(ROOT, 'core/world_facade.mjs'), 'utf8').split(/\r?\n/).length;
  assert.ok(lines <= 220, `world_facade.mjs 行数=${lines}`);
});

test('⑨ 统御官零误报：传 availableTools 不报 BLIND_SOURCE_CODE，磁盘真有的 tests/foo.test.mjs 不报 FALSE_PREMISE', async () => {
  const { assembleBriefViaEffectBus } = await import('../tools/coder_brief_plugins.mjs');
  const ws = mk('zx-s9-ws-'); const dd = mk('zx-s9-data-');
  try {
    put(ws, 'package.json', '{"name":"s9"}');
    put(ws, 'index.mjs', "import './lib.mjs';\n");
    put(ws, 'lib.mjs', 'export const a = 1;\n');
    put(ws, 'tests/foo.test.mjs', "import '../lib.mjs';\n");
    const args = { workspace: ws, dataDir: dd, task: '请修复 tests/foo.test.mjs 里失败的断言', toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' } };
    const withTools = assembleBriefViaEffectBus({ ...args, availableTools: ['read_file', 'edit_file', 'run_node_test'] }).brief;
    assert.ok(!withTools.includes('BLIND_SOURCE_CODE'), `传了 read_file 仍误报 BLIND_SOURCE_CODE:\n${withTools.slice(0, 1500)}`);
    assert.ok(!withTools.includes('FALSE_PREMISE'), `磁盘真有 tests/foo.test.mjs 却误报 FALSE_PREMISE:\n${withTools.slice(0, 1500)}`);
    const { diagnoseUserMisalignment } = await import('../core/user_alignment_diagnostician.mjs');
    const r = diagnoseUserMisalignment({ rawCommand: '请看 tests/Foo.test.mjs 和 ./lib.mjs', repoMap: { allFiles: [{ file: 'index.mjs' }], files: [{ file: './lib.mjs' }], testFiles: ['tests/foo.test.mjs'] } });
    assert.ok(!r.findings.some((f) => f.kind === 'FALSE_PREMISE'), `合并 files/testFiles 并忽略 ./ 与大小写后不应误报: ${JSON.stringify(r.findings).slice(0, 400)}`);
    const ghost = diagnoseUserMisalignment({ rawCommand: '请看 tests/ghost.test.mjs', repoMap: { allFiles: [{ file: 'index.mjs' }], files: [], testFiles: ['tests/foo.test.mjs'] } });
    assert.ok(ghost.findings.some((f) => f.kind === 'FALSE_PREMISE'), '真不存在的文件仍必须报 FALSE_PREMISE（对照组）');
  } finally { rm(ws); rm(dd); }
});

test('⑩ 立功断层已通：feedRunOutcomeToAtlas 写 abstraction_flywheel.json，buildMaintenanceDigest 立刻读到非零 L1', async () => {
  const { feedRunOutcomeToAtlas } = await import('../tools/act_guard.mjs');
  const { createFlywheelStore, saveFlywheelStore } = await import('../core/cognitive_abstraction_flywheel.mjs');
  const { buildMaintenanceDigest } = await import('../core/user_data_upload.mjs');
  const dd = mk('zx-s10-data-');
  try {
    const ffile = path.join(dd, 'abstraction_flywheel.json');
    saveFlywheelStore(ffile, createFlywheelStore());
    const before = buildMaintenanceDigest(dd);
    assert.equal(Object.values(before.metaTypeCoverage).reduce((a, b) => a + b, 0), 0, '空飞轮 L1 统计应为 0');
    const r = feedRunOutcomeToAtlas(dd, { domain: 'coding_exec', files: ['tests/x.test.mjs'], passed: true, ref: 'zx-s10' });
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(path.basename(r.flywheel?.file ?? ''), 'abstraction_flywheel.json', `飞轮落盘文件名=${r.flywheel?.file}`);
    assert.ok(r.flywheel.totalL1 >= 1, JSON.stringify(r.flywheel));
    assert.ok(!fs.existsSync(path.join(dd, 'cognitive_flywheel.json')), '不许再出现旧名 cognitive_flywheel.json');
    const after = buildMaintenanceDigest(dd);
    const total = Object.values(after.metaTypeCoverage).reduce((a, b) => a + b, 0);
    assert.ok(total >= 1, `digest 读不到 L1: metaTypeCoverage=${JSON.stringify(after.metaTypeCoverage)} sources=${JSON.stringify(after.sources)}`);
  } finally { rm(dd); }
});
