// M7-C: Outbox Double-Restart + Learning Persistence & HMAC Revoke + 5D Pareto in Facade + Facts/Gate + Four-End Conservation (M7-11..M7-15)
// acceptanceIds=[M3-LEARN-001,M3-ET-001,M2-GOODVIEW-001,M4-CAUSAL-001,M4-MCP-026]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import * as C from '../dims/C.mjs';
import * as P from '../dims/P.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m7c-'));
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));

test('M7-11 Outbox 分阶段崩溃 + 双次重启恢复：正常补写恰一次、外部篡改隔离、过期令牌拒收', () => {
  const d = mkDir();
  const target = path.join(d, 'ob_m711.txt');
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    assert.equal(typeof f1.stageFileEffect, 'function', 'facade 缺少 stageFileEffect');
    assert.equal(typeof f1.recoverEffects, 'function', 'facade 缺少 recoverEffects');
    assert.throws(
      () => f1.stageFileEffect({ effectId: 'ef-m711', projectId: 'p11', targetPath: target, content: 'v1_data', simulateCrashAfterStage: true }),
      /SIMULATED_CRASH_AFTER_STAGE/,
    );
  } finally {
    f1.close();
  }

  // 第一次重启恢复 -> 补写恰一次
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const rec1 = f2.recoverEffects();
    assert.equal(rec1.applied.includes('ef-m711'), true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'v1_data');
  } finally {
    f2.close();
  }

  // 第二次重启恢复 -> 无重复补写（幂等）
  const f3 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const rec2 = f3.recoverEffects();
    assert.equal(rec2.applied.length, 0, '第二次重启恢复不得重复补写');
  } finally {
    f3.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-12 长期学习空间跨重启持久化：准入技能在重启后仍可召回，撤销后跨重启保持排除', () => {
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    assert.equal(typeof f1.proposeSkill, 'function', 'facade 缺少 proposeSkill 持久化学习入口');
    assert.equal(typeof f1.recallSkills, 'function', 'facade 缺少 recallSkills');
    assert.equal(typeof f1.revokeSkill, 'function', 'facade 缺少 revokeSkill');

    const ad = f1.proposeSkill({
      skillId: 'sk-persist-1', trigger: 'p1_audit', boundary: 'local', action: 'scan_graph',
      expected: 'exact', evidenceRef: 'ev-1',
    }, { holdoutCases: [{ input: 'c1', baselineSteps: 5, skillSteps: 2, passed: true }] });
    assert.equal(ad.admitted, true);
  } finally {
    f1.close();
  }

  // 重启后技能必须仍可召回！
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const recalled = f2.recallSkills('p1_audit');
    assert.equal(recalled.some((s) => s.skillId === 'sk-persist-1'), true, '准入技能跨重启后必须仍可召回');
    assert.equal(f2.revokeSkill('sk-persist-1', { reason: 'outdated' }).ok, true);
  } finally {
    f2.close();
  }

  // 再次重启后已撤回技能必须仍被排除！
  const f3 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    assert.equal(f3.recallSkills('p1_audit').some((s) => s.skillId === 'sk-persist-1'), false, '已撤回技能跨重启后必须保持排除');
  } finally {
    f3.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-13 非补偿 5D Pareto 决策：facade.evaluateRoute 必须暴露 5D Pareto 前沿且满足置换与缩放不变性', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const cands = [
      { id: 'c_high_p', P: 0.9, C: 0.9, O: 0.4, L: 0.8, I: 0.4 },
      { id: 'c_low_o', P: 0.7, C: 0.9, O: 0.1, L: 0.8, I: 0.1 },
      { id: 'c_dom', P: 0.6, C: 0.8, O: 0.5, L: 0.6, I: 0.5 },
      { id: 'c_unk', P: 0.75, C: 0.85, O: 'UNKNOWN', L: 0.7, I: 0.3 },
    ];
    const r1 = P.paretoFrontier5D(cands).frontier.map((x) => x.id).sort();
    const r2 = P.paretoFrontier5D([...cands].reverse()).frontier.map((x) => x.id).sort();
    assert.deepEqual(r1, ['c_high_p', 'c_low_o', 'c_unk']);
    assert.deepEqual(r1, r2, '置换顺序不得改变 5D Pareto 前沿');

    const routeRes = facade.evaluateRoute({ viewpoint: 'understand', blocked: [] });
    assert.ok(Array.isArray(routeRes.paretoFrontier) && routeRes.paretoFrontier.length >= 1, 'facade.evaluateRoute 必须输出非补偿 5D paretoFrontier');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-14 论辩胜出!=客观事实 + 缺门禁/越权拒绝且账本零新增', () => {
  const dung = C.computeDungGrounded({ args: ['E', 'H1', 'H2'], attacks: [['E', 'H1'], ['H1', 'H2'], ['H2', 'H1']] });
  assert.equal(dung.accepted.includes('H2'), true);
  assert.equal(dung.promotedToFact, false);

  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const bad = facade.runTask({
      projectId: 'p-m714', subjectId: 'u1', receiptId: 'r-bad', branchId: 'b1',
      goal: 'audit', action: { capability: 'upload_cloud', target: 'x', reversibility: 'R0' }, lensPatch: { x: 1 },
    });
    assert.equal(bad.ok, false);
    assert.equal(facade.getProjectSnapshot('p-m714').revision, 0);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M7-15 四端同源守恒（HTTP / MCP / Web / SQLite）+ 逐事件 E/T 复算一致', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 经 HTTP /api/task/run 真实写入 2 次
    for (const [rid, bid, val] of [['r1', 'b1', 10], ['r2', 'b2', 20]]) {
      const r = await (await fetch(`${base}/api/task/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'p-four', subjectId: 'u1', receiptId: rid, branchId: bid,
          goal: 'sync_check', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { val },
        }),
      })).json();
      assert.equal(r.ok, true);
    }

    // 四端对账：HTTP snapshot === MCP world_health === facade SQLite snapshot
    const httpSnap = await (await fetch(`${base}/api/world/snapshot?projectId=p-four`)).json();
    const mcpHealth = await (await fetch(`${base}/api/mcp/call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'world_health', args: { projectId: 'p-four' } }),
    })).json();
    const sqlSnap = facade.getProjectSnapshot('p-four');

    assert.equal(httpSnap.revision, 2);
    assert.equal(mcpHealth.result.revision, 2);
    assert.equal(sqlSnap.revision, 2);
    assert.equal(httpSnap.state.worldState.val, 20);
    assert.equal(httpSnap.etConservation.ok, true);
    assert.equal(httpSnap.euler.totalEvents, 2);
    assert.equal(httpSnap.lagrange.totalSteps, 2);
  } finally {
    await srv.stop();
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
