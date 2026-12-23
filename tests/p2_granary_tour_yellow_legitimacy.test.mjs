// P2 Living-Institution Tests: Granary (常平仓), Topology Tour Inspector (拓扑巡按三检),
// Yellow Board & Village Covenant (乡约黄榜), Legitimacy Succession & Arbitration (继统仲裁), + Real Failure Recovery
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-p2-'));

test('P2-1 常平仓(granary)：丰年积贮(cap=8淘汰最旧) + 空仓预警 + 荒年出粜可复用恢复 + 跨重启持久', async () => {
  const { createGranary } = await import('../runtime/granary.mjs');
  const d = mkDir();
  try {
    const g1 = createGranary({ dataDir: d, cap: 8 });
    assert.equal(g1.emptyCheck('body-A').empty, true);

    for (let i = 1; i <= 10; i++) {
      const r = g1.store({ bodyId: 'body-A', kind: 'patch', payload: { ver: i } });
      assert.equal(r.ok, true);
    }
    assert.equal(g1.size('body-A'), 8, '常平仓上限 cap=8 应丢弃最旧 2 份');
    const drawn1 = g1.draw('body-A', 'patch');
    assert.equal(drawn1.ok, true);
    assert.equal(drawn1.entry.payload.ver, 10);
    // 出粜后不删除，可重复复用
    const drawn2 = g1.draw('body-A', 'patch');
    assert.equal(drawn2.entry.sha, drawn1.entry.sha);

    // 跨重启恢复验证
    const g2 = createGranary({ dataDir: d, cap: 8 });
    assert.equal(g2.size('body-A'), 8);
    assert.equal(g2.draw('body-A', 'patch').entry.payload.ver, 10);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P2-2 拓扑巡按三检(topology_tour_inspector)：往返一致 / 关节确定性 / 体内自由度(>=2正常, 1体瘦YELLOW, 0体死RED)', async () => {
  const { inspectTopology } = await import('../runtime/topology_tour_inspector.mjs');
  const symSpace = { spaceId: 'sp-ok', version: 1, gate: ['read'], summary: 's', rawRef: null, topology: { edges: [['a', 'b']] }, residual: [], children: [] };
  const okRes = inspectTopology({
    spaces: [symSpace],
    operators: [{ id: 's1', dimension: 'S', reads: [], writes: ['a'], run: () => ({ a: 1 }) }],
    sections: [{ id: 'u', values: { k: 1 } }, { id: 'v', values: { k: 1 } }],
    candidatesByNode: { n1: [{ id: 'c1', P: 0.9, C: 0.9, O: 0.2, L: 0.8, I: 0.2 }, { id: 'c2', P: 0.7, C: 0.9, O: 0.1, L: 0.8, I: 0.1 }] },
  });
  assert.equal(okRes.passA && okRes.passB && okRes.passC && !okRes.red, true);

  // 体瘦(1候选)标 degenerate YELLOW，体死(0候选)标 dead RED 弃考
  const badRes = inspectTopology({
    spaces: [symSpace],
    operators: [{ id: 's1', dimension: 'S', reads: [], writes: ['a'], run: () => ({ a: 1 }) }],
    sections: [{ id: 'u', values: { k: 1 } }],
    candidatesByNode: { thinNode: [{ id: 'only1', P: 0.8, C: 0.9, O: 0.2, L: 0.8, I: 0.2 }], deadNode: [] },
  });
  assert.deepEqual(badRes.degenerate, ['thinNode']);
  assert.deepEqual(badRes.dead, ['deadNode']);
  assert.equal(badRes.passC, false);
  assert.equal(badRes.red, true);
});

test('P2-3 礼部乡约与黄榜(yellow_board)：乡约只加严不放宽(I1) + 上榜弃考者拒接patch(I2)', async () => {
  const { createYellowBoard, checkCovenant } = await import('../runtime/yellow_board.mjs');
  const d = mkDir();
  try {
    // I1: 全局禁 import_dynamic，乡约试图 admit:['import_dynamic'] 仍必须被拒！
    const cov = checkCovenant({
      globalForbid: ['import_dynamic', 'rm_rf'],
      covenant: { admit: ['import_dynamic', 'read_file'], forbid: ['apply_patch'], declare: ['write_local'] },
      action: { type: 'import_dynamic', nodeKind: 'import_dynamic' },
    });
    assert.equal(cov.allowed, false, '乡约绝不得放宽全局禁令');

    const covForbid = checkCovenant({
      globalForbid: ['rm_rf'],
      covenant: { admit: ['apply_patch'], forbid: ['apply_patch'], declare: [] },
      action: { type: 'apply_patch', nodeKind: 'apply_patch' },
    });
    assert.equal(covForbid.allowed, false, '乡约本域加严 forbid 必须生效');

    // I2: 黄榜公示弃考 -> isListed 为 true -> 跨重启仍生效
    const yb = createYellowBoard({ dataDir: d });
    assert.equal(yb.isListed('body-bad'), false);
    yb.publish({ kind: 'PASS_FAIL', bodyId: 'body-bad', reason: 'tour_dead' });
    assert.equal(yb.isListed('body-bad'), true);
    const yb2 = createYellowBoard({ dataDir: d });
    assert.equal(yb2.isListed('body-bad'), true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P2-4 禅让法统与继统仲裁(legitimacy)：配对哈希禅让 + 退位者不可再领藩镇 + 连续序位检测 + 三级优先仲裁', async () => {
  const { createLegitimacyChain } = await import('../runtime/legitimacy.mjs');
  const { createYellowBoard } = await import('../runtime/yellow_board.mjs');
  const d = mkDir();
  try {
    const yb = createYellowBoard({ dataDir: d });
    const leg = createLegitimacyChain({ dataDir: d, yellowBoard: yb });

    // 配对哈希不符 -> 拒收并上黄榜 seal_mismatch
    const badAbd = leg.abdicate({ fromBodyId: 'v1', toBodyId: 'v2', fromPostSha: 'aaa', toPreSha: 'bbb', reason: 'upgrade' });
    assert.equal(badAbd.ok, false);
    assert.equal(badAbd.code, 'SEAL_MISMATCH');

    // 合法禅让 v1 -> v2 -> v1 退位且上黄榜 abdicated
    const okAbd = leg.abdicate({ fromBodyId: 'v1', toBodyId: 'v2', fromPostSha: 'sha1', toPreSha: 'sha1', reason: 'upgrade' });
    assert.equal(okAbd.ok, true);
    assert.equal(leg.isAbdicated('v1'), true);
    assert.equal(yb.isListed('v1'), true);
    assert.equal(leg.validateContinuity().ok, true);

    // 争议仲裁：凭据优先 -> 巡按三绿优先 -> 常平仓大小优先 -> status_quo
    const wSeal = leg.arbitrate(
      { bodyId: 'A', sealValid: true, tourGreen: false, granarySize: 1 },
      { bodyId: 'B', sealValid: false, tourGreen: true, granarySize: 8 },
    );
    assert.equal(wSeal.winner, 'A');
    assert.equal(wSeal.basis, 'seal');

    const wGran = leg.arbitrate(
      { bodyId: 'A', sealValid: true, tourGreen: true, granarySize: 2 },
      { bodyId: 'B', sealValid: true, tourGreen: true, granarySize: 6 },
    );
    assert.equal(wGran.winner, 'B');
    assert.equal(wGran.basis, 'granary');

    const tie = leg.arbitrate(
      { bodyId: 'A', sealValid: true, tourGreen: true, granarySize: 3 },
      { bodyId: 'B', sealValid: true, tourGreen: true, granarySize: 3 },
    );
    assert.equal(tie.basis, 'status_quo');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P2-5 真实 HTTP 主链闭环：故障巡按 RED -> 自动上黄榜 + 常平仓出粜降级恢复 + 人类准奏继统变更', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 丰年任务成功 -> 自动向常平仓积贮 1 份
    const t1 = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-p2-live', subjectId: 'u1', receiptId: 'r-p2-1', branchId: 'b1',
        goal: 'goal_v1', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { ok: 1 },
      }),
    })).json();
    assert.equal(t1.ok, true);

    // 2) 模拟荒年触发体死巡按 -> 写黄榜并从常平仓出粜最近合格快照恢复
    const tour = await (await fetch(`${base}/api/institution/tour`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bodyId: 'p-p2-live', candidatesByNode: { brokenNode: [] } }),
    })).json();
    assert.equal(tour.ok, true);
    assert.equal(tour.tour.red, true);
    assert.equal(tour.yellowListed, true);
    assert.equal(tour.recovery.ok, true, '荒年巡按红灯后必须能从常平仓出粜恢复');
    assert.equal(tour.recovery.appliedToWorld, true, '出粜必须真正恢复到运行态世界');
    assert.equal(tour.recovery.restoredPayload.lensPatch.ok, 1);

    const post = async (url, body) => (await fetch(`${base}${url}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json();
    const snap = (projectId) => post('/api/world/snapshot', { projectId });
    const taskOf = (projectId, goal, n) => ({
      projectId, subjectId: 'u1', receiptId: `r-${projectId}-${n}`, branchId: `b${n}`, goal,
      action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { ok: 1 },
    });

    // 2b) 恢复成功后解除隔离：同项目可继续提交
    const rev0 = (await snap('p-p2-live')).revision;
    assert.equal((await post('/api/task/run', taskOf('p-p2-live', 'goal_v1', 2))).ok, true, '常平仓恢复成功后黄榜隔离应解除');
    assert.equal((await snap('p-p2-live')).revision, rev0 + 1);

    // 2c) 黄榜真有牙齿：空仓项目红灯上榜且无法恢复 -> 新任务被拒收，账本零新增
    const emptyTour = await post('/api/institution/tour', { bodyId: 'p-p2-empty', candidatesByNode: { brokenNode: [] } });
    assert.equal(emptyTour.yellowListed, true);
    assert.equal(emptyTour.recovery.ok, false);
    const revE = (await snap('p-p2-empty')).revision;
    const blocked = await post('/api/task/run', taskOf('p-p2-empty', 'goal_e', 1));
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'BLOCKED_BY_YELLOW_BOARD');
    assert.equal((await snap('p-p2-empty')).revision, revE, '被拦截的任务不得新增账本');

    // 3) 人类准奏继统合法变更 rootGoal（无准奏拒收，带显式 humanApproved + rationale 才准奏）
    const noApp = await (await fetch(`${base}/api/institution/arbitrate-goal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-p2-live', newGoal: 'goal_v2', deltaRationale: 'expand scope' }),
    })).json();
    assert.equal(noApp.ok, false);
    assert.equal(noApp.code, 'HUMAN_APPROVAL_REQUIRED');

    const wrongSha = await post('/api/institution/arbitrate-goal', {
      projectId: 'p-p2-live', newGoal: 'goal_v2', deltaRationale: 'expand scope', humanApproved: true, expectedFromSha: 'wrong-sha',
    });
    assert.equal(wrongSha.ok, false);
    assert.equal(wrongSha.code, 'SEAL_MISMATCH');
    assert.equal((await post('/api/task/run', taskOf('p-p2-live', 'goal_v2', 3))).ok, false, '仲裁被拒后 rootGoal 不得变更');

    const { revision, state } = await snap('p-p2-live');
    const goodSha = crypto.createHash('sha256').update(JSON.stringify(['p-p2-live', 'goal_v1', revision, state])).digest('hex');
    const okApp = await post('/api/institution/arbitrate-goal', {
      projectId: 'p-p2-live', oldGoal: 'goal_v1', newGoal: 'goal_v2', deltaRationale: 'expand scope', evidenceRefs: ['ev:1'],
      humanApproved: true, expectedFromSha: goodSha,
    });
    assert.equal(okApp.ok, true);
    assert.equal((await post('/api/task/run', taskOf('p-p2-live', 'goal_v2', 4))).ok, true, '准奏后应以 newGoal 合法提交');
    assert.equal((await post('/api/task/run', taskOf('p-p2-live', 'goal_v1', 5))).ok, false, '旧 rootGoal 不再合法');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
