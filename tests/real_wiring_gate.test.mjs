// tests/real_wiring_gate.test.mjs — 真通电门禁：假接入必须被抓、真实仓库必须零假接入、真实入口三个只读端点/两把工具/收口豁免都真能用
// 全部跑在 os.tmpdir()；真实仓库只读体检。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArchitectureHealth, verifyHashChain } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { hasGreenNodeTestEvidence } from '../cage-app/builtin_locks.mjs';
import { createToolExecutor, TOOLS } from '../tools/caged_coder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(here, '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `wiring-${n}-`));
const put = (root, rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };

function getJson(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* 留 null */ } resolve({ status: res.statusCode, json, text }); });
    }).on('error', reject);
  });
}
function postJson(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: urlPath, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end(raw);
  });
}
function startUpstream(reply) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`); res.end('data: [DONE]\n\n'); });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, close: () => new Promise((c) => { server.closeAllConnections?.(); server.close(c); }) })));
}

/* ================= ① 假接入必须被抓 ================= */
test('① 只有 facade import、真实入口没 import 的模块 → ok:false 且 fakeWired 点名', () => {
  const root = tmp('fake');
  put(root, 'core/real_mod.mjs', 'export const real = 1;\n');
  put(root, 'core/fake_mod.mjs', 'export const fake = 1;\n');
  put(root, 'core/world_facade.mjs', "import { real } from './real_mod.mjs';\nimport { fake } from './fake_mod.mjs';\nexport const f = real + fake;\n");
  put(root, 'cage-app/proxy.mjs', "import { real } from '../core/real_mod.mjs';\nexport const p = real;\n"); // 只接了 real_mod，没碰 facade / fake_mod
  put(root, 'tools/caged_coder.mjs', 'export const c = 1;\n');
  put(root, 'tests/fake_mod.test.mjs', "import { fake } from '../core/fake_mod.mjs';\nimport { f } from '../core/world_facade.mjs';\nconsole.log(fake, f);\n"); // 测试 import 一百遍也不算通电
  const r = checkArchitectureHealth(root);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.orphans, [], 'fake_mod 被 facade import 过，所以不是孤儿，这正是旧体检的漏洞');
  assert.deepEqual(r.reverseDeps, []);
  assert.ok(r.fakeWired.includes('core/fake_mod.mjs'), `fakeWired 必须点名 fake_mod：${JSON.stringify(r.fakeWired)}`);
  assert.ok(!r.fakeWired.includes('core/real_mod.mjs'), 'real_mod 真从 proxy 可达，不许误报');
});

test('①·对照：注释里的 import 不算接线；入口 import(字面量) 与经 cage-app 中转 import 都算可达', () => {
  const root = tmp('bfs');
  put(root, 'core/c1.mjs', 'export const c1 = 1;\n');
  put(root, 'core/c2.mjs', 'export const c2 = 1;\n');
  put(root, 'core/c3.mjs', 'export const c3 = 1;\n');
  put(root, 'cage-app/helper.mjs', "import { c2 } from '../core/c2.mjs';\nexport const h = c2;\n");
  put(root, 'cage-app/proxy.mjs', "// import { c1 } from '../core/c1.mjs';\nimport { h } from './helper.mjs';\nexport const p = async () => (await import('../core/c3.mjs')).c3 + h;\n");
  put(root, 'tools/caged_coder.mjs', 'export const c = 1;\n');
  const r = checkArchitectureHealth(root);
  assert.deepEqual(r.fakeWired, ['core/c1.mjs'], `只有被注释掉的 c1 是假接入：${JSON.stringify(r)}`);
  assert.equal(r.ok, false);
});

/* ================= ② 真实仓库零假接入 ================= */
test('② 真实仓库：ok:true，reverseDeps / orphans / fakeWired 全空', () => {
  const r = checkArchitectureHealth(REPO);
  assert.deepEqual(r, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, JSON.stringify(r));
  assert.deepEqual(checkArchitectureHealth(path.resolve(here, '..')), r, '由 import.meta.url 推导的仓库根体检结果一致');
});

/* ================= ③ 真实入口 proxy 的三个只读体检端点 ================= */
test('③ proxy 真实起服务：/api/world/health|zoom|projection 免口令只读可用', async (t) => {
  const dir = tmp('api');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const h = await getJson(port, '/api/world/health');
  assert.equal(h.status, 200);
  assert.deepEqual(h.json, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, h.text);

  const z4 = await getJson(port, '/api/world/zoom?level=4&focus=world_facade');
  assert.equal(z4.status, 200); assert.equal(z4.json.level, 4);
  assert.ok(z4.json.nodes.some((n) => n.path === 'core/world_facade.mjs' && n.status === 'ok'), z4.text.slice(0, 300));
  assert.equal((await getJson(port, '/api/world/zoom?level=9')).status, 400, '非法层级必须 400，不能假装成功');
  for (const lv of [1, 2, 3, 5]) {
    const z = await getJson(port, `/api/world/zoom?level=${lv}&focus=core/world_facade.mjs`);
    assert.equal(z.status, 200, `level ${lv}：${z.text.slice(0, 200)}`);
  }

  const easy = await getJson(port, '/api/world/projection?mode=easy');
  assert.equal(easy.json.mode, 'easy'); assert.equal(easy.json.resultCard.length, 3);
  assert.ok(easy.json.resultCard[1].includes('通过'), `真实体检全过，结果卡必须说通过：${easy.json.resultCard}`);
  const hard = await getJson(port, '/api/world/projection?mode=hard');
  assert.equal(hard.json.mode, 'hard'); assert.equal(hard.json.zoomPointers.length, 5);

  assert.equal(fs.readdirSync(dir).some((n) => /decisions|euler|growth/.test(n)), false, '只读端点不许往 dataDir 写账');
  assert.equal((await getJson(port, '/api/world/nope')).status, 404);
});

/* ================= ④ 工程师工具：check_real_wiring / run_mutation_verify / 实测账 ================= */
test('④ caged_coder 声明了 check_real_wiring 与 run_mutation_verify，check_real_wiring 返回真体检', () => {
  const names = TOOLS.map((x) => x.function.name);
  assert.ok(names.includes('check_real_wiring') && names.includes('run_mutation_verify'), names.join(','));
  const ex = createToolExecutor({ workspace: REPO, dataDir: tmp('cw-data') });
  assert.deepEqual(JSON.parse(ex.execTool('check_real_wiring', {})), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('④ run_node_test 退出码 0 自动记哈希链实测账 + euler_field；失败则不记', () => {
  const ws = tmp('ws-ledger'); const data = tmp('ws-ledger-data');
  put(ws, 'tests/ok.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n");
  put(ws, 'tests/bad.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('bad', () => assert.equal(1, 2));\n");
  const ex = createToolExecutor({ workspace: ws, dataDir: data });
  const red = ex.execTool('run_node_test', { test_files: ['tests/bad.test.mjs'] });
  assert.ok(/^Error \[exit code/.test(red.trim()) && !red.includes('[实测账]'), red.slice(0, 200));
  assert.equal(fs.existsSync(path.join(data, 'decisions.jsonl')), false, '红灯绝不记“通过”账');
  const green = ex.execTool('run_node_test', { test_files: ['tests/ok.test.mjs'] });
  assert.ok(green.includes('[实测账]') && green.includes('已追加 seq=0'), green.slice(-400));
  const chain = verifyHashChain(path.join(data, 'decisions.jsonl'));
  assert.deepEqual([chain.ok, chain.count], [true, 1], JSON.stringify(chain));
  const row = JSON.parse(fs.readFileSync(path.join(data, 'decisions.jsonl'), 'utf8').trim());
  assert.equal(row.payload.kind, 'run_node_test_pass'); assert.equal(row.payload.fail, 0); assert.ok(row.payload.pass >= 1);
  assert.match(row.payload.evidenceHash, /^sha256:[0-9a-f]{64}$/);
  const field = JSON.parse(fs.readFileSync(path.join(data, 'euler_field.json'), 'utf8'));
  assert.ok(Object.keys(field.slots).some((k) => k.startsWith('run_node_test:tests/ok.test.mjs')), JSON.stringify(field));
  // 账本尾行已是哈希链行时，record_verified_lesson 必须接着走链，不能裸 append 把链写断
  const evidence = green.match(/(?:ℹ|#) tests 1[\s\S]*?(?:ℹ|#) cancelled 0/)[0]; // 真实输出里连续的一段原文
  const lesson = ex.execTool('record_verified_lesson', { scene: '链账接续', trap: '裸 append 会断链', how_to_succeed: '走 appendHashChained', test_output: evidence, test_file: 'tests/ok.test.mjs' });
  assert.ok(lesson.startsWith('OK:'), lesson);
  assert.deepEqual([verifyHashChain(path.join(data, 'decisions.jsonl')).ok, verifyHashChain(path.join(data, 'decisions.jsonl')).count], [true, 2]);
});

test('④b proxy 另外 4 个只读视图端点真能用，且不往 dataDir 写账', async (t) => {
  const root = tmp('views'); const dir = path.join(root, 'data'); fs.mkdirSync(dir, { recursive: true });
  put(root, '黑板.md', '## 0. 活儿清单\n| 编号 | 事项 | x | 状态 | 谁 |\n|---|---|---|---|---|\n| T1 | 修通电 | x | ✅ | a |\n## 1. 其他\n');
  fs.writeFileSync(path.join(dir, 'user_links.json'), JSON.stringify([{ id: 'l1', type: 'experience', context: { task: 'debug' }, chainId: 'c1', params: {}, confirmed: 1, cost: 1, eff: 1, lastUsed: new Date().toISOString(), failStreak: 0 }]));
  fs.writeFileSync(path.join(dir, 'sheaf_sections.json'), JSON.stringify([{ id: 's1', scope: ['a'], values: { a: 1 }, source: 'x' }, { id: 's2', scope: ['a'], values: { a: 2 }, source: 'y' }]));
  const before = fs.readdirSync(dir).sort().join(',');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const links = await getJson(port, '/api/user-links');
  assert.equal(links.status, 200); assert.equal(links.json.count, 1); assert.equal(links.json.audit.applied, false, '体检预览不许落盘');
  const hand = await getJson(port, '/api/handoff');
  assert.equal(hand.status, 200); assert.equal(hand.json.stats.tasksCount, 1, hand.text.slice(0, 300));
  const seal = await getJson(port, '/api/seal/audit');
  assert.equal(seal.status, 200); assert.equal(seal.json.pass, true, seal.text.slice(0, 300)); assert.equal(seal.json.total, 30, '30 条伪造样本');
  const glue = await getJson(port, '/api/sheaf/glue?scope=a');
  assert.equal(glue.status, 200); assert.equal(glue.json.glue.verdict, 'CONFLICT', '冲突必须上抛不平均');
  const after = fs.readdirSync(dir).filter((n) => !/^backups$|warden_token|upstream_alerts|latest_report|report_history|live_traces|exp_tree|cage_mode|adaptive_cage/.test(n)).sort().join(',');
  assert.equal(after, before, `只读端点不许新增文件：before=${before} after=${after}`);
});

test('④ run_mutation_verify：强测试杀光变异体；弱测试暴露 FAKE_GREEN；无论如何源码原样还原', () => {
  const ws = tmp('ws-mut'); const data = tmp('ws-mut-data');
  const SRC = 'export const isBig = (n) => { if (n > 10) return true; return false; };\n';
  put(ws, 'src/gt.mjs', SRC);
  put(ws, 'tests/strong.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isBig } from '../src/gt.mjs';\ntest('strong', () => { assert.equal(isBig(11), true); assert.equal(isBig(10), false); assert.equal(isBig(5), false); });\n");
  put(ws, 'tests/weak.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isBig } from '../src/gt.mjs';\ntest('weak', () => { assert.equal(isBig(11), true); });\n");
  const ex = createToolExecutor({ workspace: ws, dataDir: data });
  const strong = JSON.parse(ex.execTool('run_mutation_verify', { rel_path: 'src/gt.mjs', test_files: ['tests/strong.test.mjs'] }));
  assert.deepEqual([strong.ok, strong.verdict, strong.restored], [true, 'ALL_KILLED', true], JSON.stringify(strong));
  const weak = JSON.parse(ex.execTool('run_mutation_verify', { rel_path: 'src/gt.mjs', test_files: ['tests/weak.test.mjs'] }));
  assert.equal(weak.ok, false); assert.equal(weak.verdict, 'FAKE_GREEN', JSON.stringify(weak));
  assert.ok(weak.survivedMutants.some((m) => m.kind === 'gt_to_gte' && m.line === 1), JSON.stringify(weak.survivedMutants));
  assert.equal(fs.readFileSync(path.join(ws, 'src/gt.mjs'), 'utf8'), SRC, '变异测试后源码必须原样还原');
  assert.match(ex.execTool('run_mutation_verify', { rel_path: 'tests/strong.test.mjs', test_files: ['tests/strong.test.mjs'] }), /^Error: .*不能变异测试文件/);
});

/* ================= ⑤ GLOBAL_SCOPE_LOSS 短汇报误杀豁免（cage_gate 的反例不动） ================= */
const REQ = '1. 改 tools/hydrate_structures.mjs 的 extractTaboos 去重；2. 改 cage-app/cognitive_gate.mjs 的 diffCommitments 编号门槛；3. 让 DEFENSIVE_REBUTTAL 优先级高于 GLOBAL_SCOPE_LOSS；4. 新建 tests/cage_gate.test.mjs 覆盖三条反例；5. 亲手跑通四份测试文件并汇报';
const GREEN = 'ℹ tests 9\nℹ suites 0\nℹ pass 9\nℹ fail 0\nℹ cancelled 0';
const withRun = (toolText) => ({ messages: [
  { role: 'user', content: REQ },
  { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_node_test', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c1', content: toolText },
] });

test('⑤ hasGreenNodeTestEvidence：只认真实 run_node_test 返回 + fail 0 + pass>0', () => {
  assert.equal(hasGreenNodeTestEvidence(withRun(GREEN)), true);
  assert.equal(hasGreenNodeTestEvidence(withRun('ℹ pass 8\nℹ fail 1')), false, '有失败不豁免');
  assert.equal(hasGreenNodeTestEvidence(withRun('ℹ pass 0\nℹ fail 0')), false, '一个用例都没跑不算绿');
  assert.equal(hasGreenNodeTestEvidence(withRun(`Error [exit code: 1]: ${GREEN}`)), false, '退出码非 0 不豁免');
  assert.equal(hasGreenNodeTestEvidence({ messages: [{ role: 'user', content: REQ }, { role: 'assistant', content: 'ℹ fail 0 全绿' }] }), false, 'assistant 自述不算证据');
  const other = withRun(GREEN); other.messages[1].tool_calls[0].function.name = 'read_file';
  assert.equal(hasGreenNodeTestEvidence(other), false, '工具名不是 run_node_test 不算');
  const stale = withRun(GREEN); stale.messages.push({ role: 'user', content: '再来一件事' });
  assert.equal(hasGreenNodeTestEvidence(stale), false, '上一轮的绿灯不能带到新一轮');
});

async function scopeLossLedger(t, body, reply) {
  const dir = tmp('scope'); const up = await startUpstream(reply);
  const app = createCageApp({ dataDir: dir, upstream: `http://127.0.0.1:${up.port}/v1`, port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); await up.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.ok([200, 502].includes(await postJson(port, '/v1/chat/completions', { model: 'm1', stream: false, ...body })));
  const file = path.join(dir, 'adaptive_cage.json');
  for (let i = 0; i < 25 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 40));
  await new Promise((r) => setTimeout(r, 120));
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}
test('⑤ 端到端：绿灯后的短收口汇报不被判 GLOBAL_SCOPE_LOSS；没跑测试的同样短汇报照判', async (t) => {
  const short = '收口：五项均已处理，四份测试文件跑完，fail 0。';
  const green = await scopeLossLedger(t, withRun(GREEN), short);
  assert.ok(!/GLOBAL_SCOPE_LOSS/.test(green), `绿灯 + 短汇报不许累压：${green.slice(0, 300)}`);
  const noRun = await scopeLossLedger(t, { messages: [{ role: 'user', content: REQ }] }, short);
  assert.ok(/GLOBAL_SCOPE_LOSS/.test(noRun), `没有真实测试证据的短汇报必须照判（对照组）：${noRun.slice(0, 300)}`);
  const longLoss = await scopeLossLedger(t, withRun(GREEN), `${short}${'补充说明。'.repeat(120)}`);
  assert.ok(/GLOBAL_SCOPE_LOSS/.test(longLoss), '长回复漏条目不豁免');
});
