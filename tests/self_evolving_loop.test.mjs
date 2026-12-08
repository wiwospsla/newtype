// tests/self_evolving_loop.test.mjs — 测试员<->执行者 双角色自转引擎 + caged_coder 两颗真 Bug（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { diagnoseRunForNextRound, runSelfEvolvingLoop } from '../tools/self_evolving_loop.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `sel-${n}-`));
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const say = (toolCalls, content = null) => ({ role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) });
function scripted(script) {
  const seen = []; let i = 0;
  const fetchImpl = async (_u, init) => { seen.push(JSON.parse(init.body).messages.map((m) => ({ ...m }))); const message = script[Math.min(i++, script.length - 1)]; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) }; };
  return { fetchImpl, seen };
}
const snap = (d) => fs.readdirSync(d).sort().map((f) => `${f}:${fs.statSync(path.join(d, f)).size}`).join('|');

test('① self_evolving_loop.mjs <=165 行、零 npm 依赖；world_facade.mjs 未被塞新核也未被改动', () => {
  const src = read('tools/self_evolving_loop.mjs');
  assert.ok(src.split('\n').length <= 165, `行数 ${src.split('\n').length}`);
  const specs = [...src.matchAll(/^import\s.*from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.ok(specs.length >= 5);
  for (const s of specs) assert.ok(s.startsWith('node:') || s.startsWith('./') || s.startsWith('../'), `出现 npm 依赖 ${s}`);
  assert.ok(!/self_evolving_loop|self-loop/.test(read('core/world_facade.mjs')));
  assert.match(read('cage-app/admin_api.mjs'), /^import \{[^}]*selfLoopStatus[^}]*\} from '\.\.\/tools\/self_evolving_loop\.mjs';$/m);
  try { assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim(), '', 'world_facade.mjs 有未提交改动'); }
  catch (e) { if (e.code !== 'ENOENT' && e.status === undefined) throw e; /* 没有 git 就只靠上面的内容断言 */ }
});

test('② diagnoseRunForNextRound：检出 READ_PARALYSIS + TEST_FAILED + EDIT_MATCH_FAILED，nextPromptPatch 非空；全绿则不继续', () => {
  const trace = ['read_file', 'grep_code', 'inspect_exports', 'lookup_experience', 'read_file'].map((n, i) => ({ step: i + 1, toolCalls: [n] }));
  const d = diagnoseRunForNextRound({ runResult: { ok: false, trace, deviation: { magnitude: 2 } }, verifyResult: { ok: false, output: 'AssertionError: expected 4 got 5' }, round: 1 });
  assert.equal(d.passed, false); assert.equal(d.shouldContinue, true); assert.equal(d.readOnlySteps, 5);
  for (const c of ['READ_PARALYSIS', 'TEST_FAILED', 'DEV_NOT_CONVERGED']) assert.ok(d.rootCauses.includes(c), `缺 ${c}：${d.rootCauses}`);
  assert.ok(d.nextPromptPatch.length > 20 && d.nextPromptPatch.includes('expected 4 got 5'));
  const e = diagnoseRunForNextRound({ runResult: { ok: false, trace: [{ toolCalls: ['edit_file'] }], error: 'edit_file Error: old_string 未找到' }, verifyResult: { ok: false, output: 'x' } });
  assert.ok(e.rootCauses.includes('EDIT_MATCH_FAILED')); assert.ok(!e.rootCauses.includes('READ_PARALYSIS'));
  const g = diagnoseRunForNextRound({ runResult: { trace }, verifyResult: { ok: true } });
  assert.deepEqual([g.passed, g.shouldContinue, g.nextPromptPatch], [true, false, '']);
  assert.deepEqual(diagnoseRunForNextRound().rootCauses, ['TEST_FAILED'], '无参数不抛错');
});

test('③ runSelfEvolvingLoop：第 1 轮红、第 2 轮绿 → ok:true roundsRun:2，经验沉淀进 attention_bank / closure_ledger；已绿零轮收工', async () => {
  const ws = tmp('ws'); const dd = tmp('dd'); const tasks = []; let calls = 0;
  const verifyFn = () => { const f = path.join(ws, 'fixed.txt'); return fs.existsSync(f) && fs.readFileSync(f, 'utf8') === 'ok' ? { ok: true, output: 'green' } : { ok: false, output: 'fixed.txt 缺失或内容不是 ok' }; };
  const coderFn = async ({ task, workspace }) => {
    tasks.push(task); calls++;
    if (calls === 2) fs.writeFileSync(path.join(workspace, 'fixed.txt'), 'ok');
    return { ok: calls === 2, steps: 2, trace: calls === 1 ? [1, 2, 3, 4].map((i) => ({ step: i, toolCalls: ['read_file'] })) : [{ step: 1, toolCalls: ['write_file'] }] };
  };
  const r = await runSelfEvolvingLoop({ workspace: ws, dataDir: dd, goal: '让 fixed.txt 内容为 ok', verifyFn, coderFn, maxRounds: 3 });
  assert.equal(r.ok, true); assert.equal(r.roundsRun, 2); assert.equal(r.handoffRoleProtocol, 'tester<->coder'); assert.equal(r.finalVerify.ok, true);
  assert.deepEqual(r.history.map((h) => h.passed), [false, true]);
  assert.match(tasks[0], /fixed\.txt 缺失/); assert.match(tasks[1], /READ_PARALYSIS/, '第 2 轮交接单带上轮阅读瘫痪根因');
  const bank = JSON.parse(fs.readFileSync(path.join(dd, 'attention_bank.json'), 'utf8'));
  assert.ok(bank.items['selfloop:READ_PARALYSIS'] && bank.items['selfloop:TEST_FAILED'] && bank.items['selfloop:fixed'], Object.keys(bank.items).join());
  const led = JSON.parse(fs.readFileSync(path.join(dd, 'closure_ledger.json'), 'utf8'));
  assert.equal(led.loops.length, 0); assert.equal(led.closed.length, 1);
  assert.ok(fs.existsSync(path.join(dd, 'self_loop_last.json')));
  const before = calls; const z = await runSelfEvolvingLoop({ workspace: ws, dataDir: tmp('dd2'), goal: 'g', verifyFn, coderFn });
  assert.deepEqual([z.ok, z.roundsRun, calls], [true, 0, before], '已绿不许白烧 coder');
  const bad = await runSelfEvolvingLoop({ workspace: ws, dataDir: tmp('dd3'), goal: 'g', verifyFn: () => ({ ok: false, output: 'red' }), coderFn: async () => { throw new Error('boom'); }, maxRounds: 2 });
  assert.deepEqual([bad.ok, bad.roundsRun], [false, 2], 'coder 抛错也如实 ok:false，不死循环');
});

test('④ caged_coder：连续 4 步纯只读 → 注入 [认知纠偏·停止空读]；测试失败后 deviation.magnitude >= 1', async () => {
  const ws = tmp('rp-ws'); for (let i = 1; i <= 4; i++) fs.writeFileSync(path.join(ws, `a${i}.mjs`), `export const a${i} = ${i};\n`);
  const reads = [1, 2, 3, 4].map((i) => say([call(`r${i}`, 'read_file', { rel_path: `a${i}.mjs` })]));
  const s = scripted([...reads, say(null, '看完了')]);
  await runCagedCodingTask({ task: '修复 a1.mjs 里的 bug', workspace: ws, dataDir: tmp('rp-dd'), fetchImpl: s.fetchImpl, maxSteps: 6 });
  const MARK = '[认知纠偏·停止空读] 你已连续 4 步只读未改动';
  const hits = s.seen.map((m) => JSON.stringify(m).includes(MARK));
  assert.deepEqual(hits.slice(0, 4), [false, false, false, false], '前 4 次请求还不该有提示');
  assert.ok(hits[4], '第 5 次请求必须带上空读纠偏提示');
  const ws2 = tmp('red-ws'); const dd2 = tmp('red-dd');
  fs.writeFileSync(path.join(ws2, 't.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('red', () => assert.equal(1, 2));\n");
  const s2 = scripted([say([call('t1', 'run_node_test', { test_files: ['t.test.mjs'] })]), say(null, '修好了')]);
  const r = await runCagedCodingTask({ task: '修一下 t.test.mjs 为什么红', workspace: ws2, dataDir: dd2, fetchImpl: s2.fetchImpl, maxSteps: 4 });
  assert.ok(r.deviation && r.deviation.magnitude >= 1, `测试已红 Δ 不许为 0：${JSON.stringify(r.deviation)}`);
  assert.equal(r.ok, false);
});

test('⑤ GET /api/world/self-loop 200 只读不写盘；check_real_wiring 的 reverseDeps/orphans/fakeWired 全空', async () => {
  const dd = tmp('api'); const api = createWorldAdminApi({ dataDir: dd, rootDir: ROOT });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.writeHead(404); res.end('{}'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const before = snap(dd);
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/world/self-loop`);
    const j = await res.json();
    assert.equal(res.status, 200); assert.equal(j.readOnly, true); assert.equal(j.contract.protocol, 'tester<->coder'); assert.equal(j.last, null);
    assert.equal(snap(dd), before, '只读端点不许写盘');
  } finally { await new Promise((r) => srv.close(r)); }
  const roots = [ROOT, ...(fs.existsSync('D:/newtype') ? ['D:/newtype'] : [])];
  for (const root of roots) { const h = checkArchitectureHealth(root); assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []], `${root}：${JSON.stringify(h).slice(0, 300)}`); }
});

test('⑥ 内外测试官失配：内层 ok:true 但外层验收未过 → INNER_OUTER_JUDGE_MISMATCH 且交接单点名外层未达标与 5238；外层通过则不误报', () => {
  const d = diagnoseRunForNextRound({ runResult: { ok: true, trace: [] }, verifyResult: { ok: false, score: 135.81, output: '造价 9800 未压到 < 5238' }, round: 1 });
  assert.ok(d.rootCauses.includes('INNER_OUTER_JUDGE_MISMATCH'), `缺失配根因：${d.rootCauses}`);
  assert.ok(d.nextPromptPatch.startsWith('「内外测试官失配！」'), '纠偏指令必须是 fixes 首条');
  assert.match(d.nextPromptPatch, /外层.*未达标/); assert.ok(d.nextPromptPatch.includes('5238'));
  assert.equal(d.shouldContinue, true);
  assert.ok(!diagnoseRunForNextRound({ runResult: { ok: true, trace: [] }, verifyResult: { ok: true } }).rootCauses.includes('INNER_OUTER_JUDGE_MISMATCH'));
  assert.ok(!diagnoseRunForNextRound({ runResult: { ok: false, trace: [] }, verifyResult: { ok: false, output: 'x' } }).rootCauses.includes('INNER_OUTER_JUDGE_MISMATCH'));
});

test('⑦ 致命基础设施故障（HTTP 402）→ 第 1 轮就熔断，不空转；透出 fatalError / haltedByInfra 并在 history 记 coderError', async () => {
  let calls = 0;
  const r = await runSelfEvolvingLoop({ workspace: tmp('fx-ws'), dataDir: tmp('fx-dd'), goal: 'g', verifyFn: () => ({ ok: false, output: 'red' }), maxRounds: 4,
    coderFn: async () => { calls++; throw new Error('18900 笼子返回 HTTP 402: Insufficient Balance'); } });
  assert.equal(r.roundsRun, 1); assert.equal(calls, 1); assert.equal(r.ok, false); assert.equal(r.haltedByInfra, true);
  assert.match(r.fatalError, /402/); assert.match(r.history[0].coderError, /402/);
  const plain = await runSelfEvolvingLoop({ workspace: tmp('fx2-ws'), dataDir: tmp('fx2-dd'), goal: 'g', verifyFn: () => ({ ok: false, output: 'red' }), maxRounds: 2, coderFn: async () => ({ ok: false, error: 'tests red', trace: [] }) });
  assert.deepEqual([plain.roundsRun, plain.haltedByInfra], [2, undefined], '普通失败不熔断');
});

test('⑧ 失败摘要超长时头尾都留：开头的造价/sample1 不被砍；短输出原样；caged_coder 瘦身到 <=755 行且真调用抽出的微内核模块', () => {
  const out = `造价 9800 sample1 expected 5238\n${'x'.repeat(3000)}\n汇总 fail 3 END_TAIL`;
  const p = diagnoseRunForNextRound({ runResult: { ok: false, trace: [] }, verifyResult: { ok: false, output: out }, round: 2 }).nextPromptPatch;
  assert.ok(p.includes('造价 9800 sample1 expected 5238'), '失败输出开头被砍');
  assert.ok(p.includes('汇总 fail 3 END_TAIL'), '失败输出结尾被砍');
  assert.match(p, /中间省略 \d+ 字/);
  assert.ok(diagnoseRunForNextRound({ runResult: { ok: false, trace: [] }, verifyResult: { ok: false, output: 'short red' } }).nextPromptPatch.includes('失败摘要：short red'));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cc = fs.readFileSync(path.join(root, 'tools', 'caged_coder.mjs'), 'utf8');
  assert.ok(cc.split('\n').length <= 755, `caged_coder ${cc.split('\n').length} 行`);
  assert.match(cc, /^import \{ registerCoderMicrokernelSources \} from '\.\/coder_microkernel_sources\.mjs';$/m);
  assert.match(cc, /registerCoderMicrokernelSources\(board, \{/);
  assert.equal((cc.match(/registerKnowledgeSource\(board, \{ id:/g) || []).length, 0, '主文件不许再留重复的内联知识源注册');
});
