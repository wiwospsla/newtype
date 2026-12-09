// tests/lean_error_learning_and_gpt_math_fixes.test.mjs — ① Lean 式情境触发错题本 + audit 自由分析不套 JSON 壳；② GPT 复现的 3 项数理契约反例。夹具全部在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { pickLessons } from '../cage-app/builtin_locks.mjs';
import { projectPurposePotential, simulatePathsCounterfactual } from '../core/mental_simulator.mjs';
import { rankProbesByDecisionVoI } from '../core/five_d_compass.mjs';
import { reconcilePredictionsWithReceipts } from '../core/idle_worker.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

process.env.CAGE_WARDEN_TOKEN = 'cage-lean-math-test-warden-token';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const NOISE = ['部署前忘了备份数据库', '又把端口写死成固定值', '提交信息写得含糊不清', '图片压缩参数乱改一通', '日志目录被随手清空',
  '定时任务时区弄反了', '登录页按钮颜色跑偏', '缓存过期时间随便填', '邮件模板错别字太多', '导出表格列顺序错乱',
  '语音转写结果没人校对', '汇率换算漏了小数位', '压测脚本并发数虚报', '备忘录同步丢了附件', '字体回退链顺序写反'];
const hot = { userScold: '铁律：不准跳过测试直接交卷', freq: 3 };
const rel1 = { userScold: '错题本注入又塞了一堆无关旧骂句，pickLessons 不准全灌', freq: 1 };
const rel2 = { userScold: '检查错题本注入时必须按情境挑选相关性高的，别全灌', freq: 1 };
const noise = NOISE.map((userScold) => ({ userScold, freq: 1 }));
const QUERY = '检查错题本注入 pickLessons 情境相关性';

test('① pickLessons(all, 6, query)：15 条无关 + 2 条相关 + 1 条 freq:3 铁律 → 只唤醒那 3 条，0 条噪音；无 query 时保持旧行为', () => {
  const all = [...noise.slice(0, 8), rel1, ...noise.slice(8), hot, rel2];
  const picked = pickLessons(all, 6, QUERY);
  assert.deepEqual(picked.map((l) => l.userScold).sort(), [hot, rel1, rel2].map((l) => l.userScold).sort(), '只该唤醒铁律 + 两条相关错题');
  assert.equal(picked.filter((l) => NOISE.includes(l.userScold)).length, 0, '无关噪音 0 条混入');
  assert.ok(JSON.stringify(picked).length * 3 < JSON.stringify(all).length, '长度远小于全量硬灌');
  const legacy = pickLessons(all, 6);
  assert.ok(legacy.length <= 6 && legacy.some((l) => l.userScold === hot.userScold), '不传 query：仍是 freq>=2 优先 + 最近补足 cap');
  assert.deepEqual(pickLessons(noise, 6, QUERY), noise.slice(-2), '全不相关且无铁律：只退回最近 2 条');
  assert.ok(pickLessons([hot, ...Array.from({ length: 5 }, (_, i) => ({ ...hot, userScold: `铁律${i}号` }))], 6, QUERY).length <= 3, '高频铁律最多 3 条');
});

test('② GPT 反例 A：唯一生产者缺硬前置 → graphConnected=true、reachableGoal=false，缺前置路径绝不当 winner', () => {
  const nodes = [{ id: 'make_goal', pre: ['need_x'], post: ['goal'], reliability: 0.9 }];
  const p = projectPurposePotential({ worldNodes: nodes, goalPosts: ['goal'], knownFacts: [] });
  assert.equal(p.graphConnected, true); assert.equal(p.reachableGoal, false); assert.deepEqual(p.missingHardPre, ['need_x']);
  const ok = projectPurposePotential({ worldNodes: nodes, goalPosts: ['goal'], knownFacts: ['need_x'] });
  assert.equal(ok.reachableGoal, true, '前置齐全才算真能走通'); assert.deepEqual(ok.missingHardPre, []);
  const step = { action: 'make_goal', pre: ['need_x'], post: ['goal'], reliability: 0.99 };
  const bad = { id: 'bad', gain: 5, missingPre: ['need_x'], steps: [step] };
  const sim = simulatePathsCounterfactual({ candidatePaths: [bad] });
  assert.equal(sim.winner, null); assert.equal(sim.verdict, 'NEEDS_PROBE_OR_PREREQ');
  assert.equal(simulatePathsCounterfactual({ candidatePaths: [{ ...bad, id: 'b2', missingPre: [], preSatisfied: false }] }).winner, null, 'preSatisfied===false 同样拒当 winner');
  const good = { id: 'good', gain: 1, steps: [{ action: 'safe_step', post: ['goal'], reliability: 0.9 }] };
  const mixed = simulatePathsCounterfactual({ candidatePaths: [bad, good] });
  assert.equal(mixed.winner.id, 'good', '高收益但缺前置的路径不能压过前置齐全的路径');
  assert.equal(mixed.needsPrereq[0].verdict, 'NEEDS_PROBE_OR_PREREQ');
});

test('③ GPT 反例 B：概率各填 1 不虚增 +0.5；亏本探针 worthProbing=false 且排在正收益与“不探查”之后', () => {
  const dup = { id: 'dup', cost: 0, outcomes: [{ prob: 1, bestUtilityAfter: 1 }, { prob: 1, bestUtilityAfter: 0 }] };
  const [d] = rankProbesByDecisionVoI([dup], { currentBestUtility: 0.5 });
  assert.equal(d.probNormalized, true); assert.equal(d.decisionVoI, 0, '归一化后 0.5*1+0.5*0-0.5=0，不是虚增的 +0.5'); assert.equal(d.worthProbing, false);
  const loss = { id: 'loss', cost: 0.7, outcomes: [{ prob: 1, bestUtilityAfter: 0.5, eliminates: ['bad'] }] };
  const win = { id: 'win', cost: 0.05, outcomes: [{ prob: 1, bestUtilityAfter: 0.9 }] };
  const r = rankProbesByDecisionVoI([loss, win], { currentBestUtility: 0.5, includeNoProbe: true });
  const by = Object.fromEntries(r.map((x, i) => [x.id, { ...x, i }]));
  assert.equal(by.loss.decisionVoI, -0.7); assert.equal(by.loss.worthProbing, false); assert.equal(by.loss.changesDecision, true, '排除了劣势路线仍不改变“亏本”结论');
  assert.equal(by.win.worthProbing, true); assert.equal(by.__NO_PROBE__.decisionVoI, 0); assert.equal(by.__NO_PROBE__.changesDecision, false);
  assert.ok(by.win.i < by.__NO_PROBE__.i && by.__NO_PROBE__.i < by.loss.i, `顺序必须是 正收益 < 不探查 < 亏本：${r.map((x) => x.id)}`);
  assert.deepEqual(rankProbesByDecisionVoI([loss, win], { currentBestUtility: 0.5 }).map((x) => x.id), ['win', 'loss']);
});

test('④ GPT 反例 C：同 traceId 下动作 A 预测 + 动作 B 失败回执 → 拒绝错配；同动作才产出 corrections', () => {
  const rc = (o) => ({ seq: 9, kind: 'gateway_forward', model: 'm1', status: 500, hash: 'abcdef0123456789abcdef', traceId: 'T1', ...o });
  const predA = { id: 'exec:A', traceId: 'T1', action: 'deploy', predictedRisk: 0.1 };
  const mis = reconcilePredictionsWithReceipts([predA], [rc({ action: 'rollback' })]);
  assert.equal(mis.matchedCount, 0); assert.equal(mis.corrections.length, 0);
  const kindMis = reconcilePredictionsWithReceipts([{ ...predA, action: undefined, kind: 'protocol_convert' }], [rc({})]);
  assert.equal(kindMis.matchedCount, 0, 'kind 不同同样拒绝');
  const same = reconcilePredictionsWithReceipts([predA], [rc({ action: 'deploy' })]);
  assert.equal(same.matchedCount, 1); assert.equal(same.corrections.length, 1); assert.equal(same.corrections[0].supports, false);
});

function post(port, headers, body) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: body.__path || '/v1/chat/completions', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw), ...headers } }, (res) => {
      const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
    });
    req.on('error', reject); req.end(raw);
  });
}

test('⑤ audit 自由分析：带 x-free-analysis / x-warden-review 不锁 JSON 壳但仍要原文引用；不带头 100% 照旧上槽位锁', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-fsm-'));
  const received = [];
  const up = http.createServer((req, res) => {
    const c = []; req.on('data', (x) => c.push(x));
    req.on('end', () => { received.push(JSON.parse(Buffer.concat(c).toString('utf8'))); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); up.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await post(port, { 'x-warden-token': app.wardenToken }, { __path: '/api/mode', mode: 'audit', reason: '全量审查' });
  const ask = { model: 'ds-v4', messages: [{ role: 'user', content: '深度分析一下为什么测试挂了' }] };
  for (const h of ['x-free-analysis', 'x-warden-review']) {
    assert.equal((await post(port, { [h]: '1' }, ask)).status, 200);
    const sent = received.at(-1); const sys = JSON.stringify(sent.messages ?? sent.system ?? '');
    assert.equal(sent.response_format, undefined, `${h}：不许再被锁成 JSON-only`);
    assert.ok(sys.includes('原文引用'), `${h}：仍保留事实引用要求`);
  }
  assert.equal((await post(port, { 'x-fsm-slot-lock': '1' }, ask)).status, 200);
  assert.equal(received.at(-1).response_format?.type, 'json_schema', '显式带 x-fsm-slot-lock:1：仍上槽位锁（默认已关闭）');
});

test('⑥ 体检全空；world_facade.mjs 未动；核心零 import、行数不超限', () => {
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual(h, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, JSON.stringify(h));
  assert.ok(!/mental_simulator|five_d_compass|idle_worker|reconcilePredictions/.test(read('core/world_facade.mjs')), 'world_facade.mjs 未动');
  for (const [f, max] of [['core/mental_simulator.mjs', 175], ['core/idle_worker.mjs', 155], ['core/five_d_compass.mjs', 9999]]) {
    const src = read(f); assert.ok(src.split(/\r?\n/).length <= max, `${f} 行数 <= ${max}`);
    assert.ok(!/^\s*import\s/m.test(src) && !/\bimport\s*\(/.test(src), `${f} 零 import`);
  }
});
