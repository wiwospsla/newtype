// tests/thinking_and_3d_graph.test.mjs — 实测验证《真思维内核》与《立体世界经验图谱》（跑在 os.tmpdir()，零外部依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createThinkingSession, verifyThinkingTrajectory, BREAKER, STATUS } from '../core/thinking_engine.mjs';
import { createWorldGraph, ingestToWorldGraph, queryWorldGraph } from '../core/world_experience_graph.mjs';

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-thinking-3d-'));

test('沙箱目录真实存在（跑在 os.tmpdir）', () => {
  assert.equal(fs.existsSync(workDir), true);
});

test('反例先行闸：缺 falsifier 的假设物理拒收', () => {
  const session = createThinkingSession();
  assert.throws(
    () => session.submitHypothesis({ hypothesis: '这个 bug 是因为编码问题', falsifier: '' }),
    /REJECTED_NO_FALSIFIER/
  );
  assert.throws(
    () => session.submitHypothesis({ falsifier: '跑一次就反例' }),
    /REJECTED_NO_HYPOTHESIS/
  );
});

test('反例打脸强制换假设：passed=false 必须 REFUTED 并清空当前假设', () => {
  const session = createThinkingSession();
  const h1 = session.submitHypothesis({
    hypothesis: 'PowerShell ConvertTo-Json 能完整传多行中文',
    falsifier: '后端只收到第1行，丢了剩余145行',
    expectedOutcome: '后端收到全部146行',
  });
  assert.equal(h1.status, STATUS.ACTIVE);

  const step = session.adjudicateWithGroundTruth({
    passed: false,
    actualOutcome: '后端实测只扫到1行',
    newEvidence: true,
  }, '实测失败');
  assert.equal(step.passed, false);
  assert.equal(step.status, STATUS.REFUTED);
  assert.match(step.message, /REFUTED/);

  // 旧假设已失效，裁决前必须先换新假设
  assert.throws(
    () => session.adjudicateWithGroundTruth({ passed: true, newEvidence: true }),
    /NO_ACTIVE_HYPOTHESIS/
  );
  const h2 = session.submitHypothesis({
    hypothesis: '改用 Node fetch + JSON.stringify 发送可以传完整146行',
    falsifier: '后端收到的行数仍少于146行',
    expectedOutcome: '后端收到全部146行',
  });
  assert.equal(h2.id, 'h2');
});

test('连续 maxStallSteps 步无新证据触发 STALL_CIRCUIT_BREAK 熔断', () => {
  const session = createThinkingSession({ maxStallSteps: 2 });
  session.submitHypothesis({
    hypothesis: 'execFileSync 在 data/models/<id> 目录下直接能跑',
    falsifier: '目录不存在时抛 ENOENT',
    expectedOutcome: '子进程正常退出',
  });
  const s1 = session.adjudicateWithGroundTruth({ passed: true, newEvidence: false }, '看起来没问题');
  assert.equal(s1.breaker, BREAKER.NONE);
  const s2 = session.adjudicateWithGroundTruth({ passed: true, newEvidence: false }, '继续观察');
  assert.equal(s2.breaker, BREAKER.STALL_CIRCUIT_BREAK);
  assert.match(s2.message, /STALL_CIRCUIT_BREAK/);

  // 熔断后必须先 resetBreaker 才能继续，不会自动放行
  assert.throws(
    () => session.submitHypothesis({ hypothesis: 'x', falsifier: 'y' }),
    /THINKING_LOCKED_BY_BREAKER/
  );
  session.resetBreaker();
  const h = session.submitHypothesis({ hypothesis: 'mkdirSync 先建目录再跑', falsifier: '仍然 ENOENT' });
  assert.equal(h.status, STATUS.ACTIVE);
});

test('超长顺滑废话触发 FLUENCY_INTERRUPTED 打断，不让"说得顺"代替证据', () => {
  const session = createThinkingSession({ maxWordsPerStep: 20 });
  session.submitHypothesis({ hypothesis: '审计闸门只在最终交卷触发', falsifier: '中间工具调用步也被误杀' });
  const longText = '这是一段非常长的听起来很有道理但实际上没有给出任何实测证据的顺滑解释文本超过二十个字一定会被打断';
  const step = session.adjudicateWithGroundTruth({ passed: true, newEvidence: true }, longText);
  assert.equal(step.breaker, BREAKER.FLUENCY_INTERRUPTED);
  assert.match(step.message, /FLUENCY_INTERRUPTED/);
});

test('verifyThinkingTrajectory 对健康/不健康会话给出不同裁决', () => {
  const healthy = createThinkingSession();
  healthy.submitHypothesis({ hypothesis: 'A', falsifier: 'A错了' });
  healthy.adjudicateWithGroundTruth({ passed: true, newEvidence: true }, '短');
  const report = verifyThinkingTrajectory(healthy);
  assert.equal(report.healthy, true);
  assert.match(report.verdict, /LIVE_REASONING/);

  const stuck = createThinkingSession({ maxStallSteps: 1 });
  stuck.submitHypothesis({ hypothesis: 'B', falsifier: 'B错了' });
  stuck.adjudicateWithGroundTruth({ passed: true, newEvidence: false }, '短');
  const report2 = verifyThinkingTrajectory(stuck);
  assert.equal(report2.healthy, false);
  assert.match(report2.verdict, /NEEDS_ATTENTION/);
});

// ---------------- 立体三维世界经验图谱 ----------------

test('扁平经验导入后自动长出 Domain/Scenario/CausalRule 三层立体节点', () => {
  const graph = createWorldGraph();
  ingestToWorldGraph(graph, [
    {
      id: 'rule:mkdir-before-exec',
      domain: 'cage-runtime', scenario: 'execFileSync-cwd',
      preStates: ['need-model-dir'],
      action: 'fs.mkdirSync(dir, { recursive: true }) 再 execFileSync',
      postStates: ['dir-ready'],
      failureModes: ['ENOENT'],
    },
    {
      id: 'rule:dir-not-exist-blocks-exec',
      domain: 'cage-runtime', scenario: 'execFileSync-cwd',
      preStates: [],
      postStates: ['need-model-dir'],
      counters: ['dir-missing'],
    },
  ]);

  assert.equal(graph.nodes.get('Domain:cage-runtime').layer, 'Domain');
  assert.equal(graph.nodes.get('Scenario:cage-runtime:execFileSync-cwd').layer, 'Scenario');
  assert.equal(graph.nodes.get('rule:mkdir-before-exec').layer, 'CausalRule');

  const hasBelongsTo = graph.edges.some(
    (e) => e.from === 'rule:mkdir-before-exec' && e.relation === 'belongs_to' &&
      e.to === 'Scenario:cage-runtime:execFileSync-cwd'
  );
  assert.equal(hasBelongsTo, true);
  const hasRequires = graph.edges.some((e) => e.relation === 'requires' && e.to === 'rule:mkdir-before-exec');
  assert.equal(hasRequires, true);
  const hasCauses = graph.edges.some((e) => e.relation === 'causes' && e.from === 'rule:mkdir-before-exec');
  assert.equal(hasCauses, true);
  const hasRefutes = graph.edges.some((e) => e.relation === 'refutes' && e.from === 'rule:mkdir-before-exec');
  assert.equal(hasRefutes, true);
});

test('立体查询自动避开 blocks 死路，拼出多跳因果链到 goalState', () => {
  const graph = createWorldGraph();
  ingestToWorldGraph(graph, [
    { id: 'r1', domain: 'd', scenario: 's', preStates: ['start'], postStates: ['mid'] },
    { id: 'r2', domain: 'd', scenario: 's', preStates: ['mid'], postStates: ['goal'] },
    // r3 是死路：被 danger 阻断，不该出现在从 start 出发（未激活 danger）的路径里，但图谱仍要记录这条阻断边
    { id: 'r3', domain: 'd', scenario: 's', preStates: ['mid'], postStates: ['trap'], counters: ['danger'] },
  ]);

  const result = queryWorldGraph(graph, { domain: 'd', currentStates: ['start'], goalState: 'goal' });
  assert.ok(result.bestPath, '应当找到从 start 到 goal 的因果链');
  assert.deepEqual(result.bestPath, ['start', 'r1', 'mid', 'r2', 'goal']);
  assert.equal(result.bestPath.includes('trap'), false);

  // 激活 danger 后，r3 变为真正死路，必须出现在 blockedDeadEnds 里
  const result2 = queryWorldGraph(graph, { domain: 'd', currentStates: ['start', 'danger'], goalState: 'goal' });
  assert.ok(result2.blockedDeadEnds.includes('r3'));
});
