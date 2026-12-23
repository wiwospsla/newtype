// Blue-Team Falsification Suite (BT-01..BT-05): Three-Ledger Reconciliation (Receipt x Disk x Independent Reopen)
// Designed strictly for falsification of hidden bugs beneath the 111/111 green suite — NOT for rubber-stamping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createGranary } from '../runtime/granary.mjs';
import { createTreasury } from '../runtime/treasury.mjs';
import { createNodeScorecard } from '../runtime/node_scorecard_engine.mjs';
import { createYellowBoard } from '../runtime/yellow_board.mjs';
import { createLegitimacyChain } from '../runtime/legitimacy.mjs';
import { createSopMachine } from '../runtime/sop_machine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-bt-'));
const shaFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('BT-01 三账核对·常平仓双实例先缓存后交错写入：各自读盘后交叉写入绝不允许静默丢失第一条记录', () => {
  const d = mkDir();
  try {
    const gA = createGranary({ dataDir: d, cap: 8 });
    const gB = createGranary({ dataDir: d, cap: 8 });
    // 先触发两实例各自加载缓存（复现真实并发驻留实例场景）
    assert.equal(gA.size('shared-body'), 0);
    assert.equal(gB.size('shared-body'), 0);

    // 实例 A 写入 v1，实例 B（持旧缓存）写入 v2
    const rA = gA.store({ bodyId: 'shared-body', kind: 'patch', payload: { ver: 1, tag: 'from-A' } });
    const rB = gB.store({ bodyId: 'shared-body', kind: 'patch', payload: { ver: 2, tag: 'from-B' } });
    assert.equal(rA.ok && rB.ok, true);

    // 三账核对：独立第三实例重读磁盘 + 磁盘原文行数，必须同时保留 A 和 B 两条记录（size === 2）！
    const gVerify = createGranary({ dataDir: d, cap: 8 });
    assert.equal(gVerify.size('shared-body'), 2, `双实例各写一条后独立重读应为 2 条，实际 ${gVerify.size('shared-body')}`);
    const diskLines = fs.readFileSync(path.join(d, 'granary', 'shared-body.jsonl'), 'utf8')
      .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
    assert.equal(diskLines.length, 2, '磁盘物理行数必须为 2');
    assert.equal(diskLines.some((x) => x.payload.tag === 'from-A'), true, '实例 A 的已确认写入不得静默消失');
    assert.equal(diskLines.some((x) => x.payload.tag === 'from-B'), true, '实例 B 的已确认写入不得静默消失');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-02 三账核对·写盘失败(ENOSPC)零幽灵账：treasury 与 node_scorecard 写盘抛错后内存不得提前污染', () => {
  const d = mkDir();
  const origAppend = fs.appendFileSync;
  try {
    const tr = createTreasury({ dataDir: d });
    const sc = createNodeScorecard({ dataDir: d });

    // 注入真实写盘失败 ENOSPC
    fs.appendFileSync = () => {
      const err = new Error('ENOSPC: no space left on device');
      err.code = 'ENOSPC';
      throw err;
    };

    assert.throws(() => tr.record({ projectId: 'p-ghost', nodeId: 'commit', calls: 1, durationMs: 10, bytesWritten: 64 }), /ENOSPC/);
    assert.throws(() => sc.emit({ nodeId: 'commit', metric: 'success', value: 1 }), /ENOSPC/);

    // 恢复 fs 后做三账核对：当前内存实例 === 独立重启实例 === 0（严禁出现内存=1、磁盘=0的幽灵账！）
    fs.appendFileSync = origAppend;
    assert.equal(tr.summary('p-ghost').totalCalls, 0, '写盘失败后 treasury 内存不得出现幽灵调用计数');
    assert.equal(sc.board('commit').successes, 0, '写盘失败后 scorecard 内存不得出现幽灵成功计数');

    const trReopen = createTreasury({ dataDir: d });
    const scReopen = createNodeScorecard({ dataDir: d });
    assert.equal(trReopen.summary('p-ghost').totalCalls, 0);
    assert.equal(scReopen.board('commit').successes, 0);
  } finally {
    fs.appendFileSync = origAppend;
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-03 坏盘半写截断 fail-closed：6 个制度持久化模块遇截断 JSON 须抛明确 *_CORRUPT 码且原盘哈希不变', () => {
  const d = mkDir();
  try {
    // 1) sop_machine.json 截断
    const sopFile = path.join(d, 'sop_machine.json');
    fs.writeFileSync(sopFile, '{"current":"S1_DEBT",', 'utf8');
    const hSop = shaFile(sopFile);
    assert.throws(() => createSopMachine({ dataDir: d }), /SOP_STORE_CORRUPT/);
    assert.equal(shaFile(sopFile), hSop);

    // 2) granary/<id>.jsonl 截断
    const gDir = path.join(d, 'granary');
    fs.mkdirSync(gDir, { recursive: true });
    const gFile = path.join(gDir, 'bad-body.jsonl');
    fs.writeFileSync(gFile, '{"sha":"1"}\n{"broken', 'utf8');
    const hG = shaFile(gFile);
    assert.throws(() => createGranary({ dataDir: d }).size('bad-body'), /GRANARY_STORE_CORRUPT/);
    assert.equal(shaFile(gFile), hG);

    // 3) yellow_board.jsonl 截断
    const ybFile = path.join(d, 'yellow_board.jsonl');
    fs.writeFileSync(ybFile, '{"kind":"PASS_FAIL"\n', 'utf8');
    const hYb = shaFile(ybFile);
    assert.throws(() => createYellowBoard({ dataDir: d }).isListed('x'), /YELLOW_BOARD_CORRUPT/);
    assert.equal(shaFile(ybFile), hYb);

    // 4) legitimacy_chain.jsonl 截断
    const legFile = path.join(d, 'legitimacy_chain.jsonl');
    fs.writeFileSync(legFile, '{broken_legitimacy', 'utf8');
    const hLeg = shaFile(legFile);
    assert.throws(() => createLegitimacyChain({ dataDir: d }).validateContinuity(), /LEGITIMACY_STORE_CORRUPT/);
    assert.equal(shaFile(legFile), hLeg);

    // 5) scorecard.jsonl 截断
    const scFile = path.join(d, 'scorecard.jsonl');
    fs.writeFileSync(scFile, '{"ledger":"emit"\n', 'utf8');
    const hSc = shaFile(scFile);
    assert.throws(() => createNodeScorecard({ dataDir: d }), /SCORECARD_STORE_CORRUPT/);
    assert.equal(shaFile(scFile), hSc);

    // 6) treasury.jsonl 截断
    const trFile = path.join(d, 'treasury.jsonl');
    fs.writeFileSync(trFile, '{"projectId":"p"\n', 'utf8');
    const hTr = shaFile(trFile);
    assert.throws(() => createTreasury({ dataDir: d }), /TREASURY_STORE_CORRUPT/);
    assert.equal(shaFile(trFile), hTr);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-04 制度真咬死主链：SOP 冻结后 /api/task/run 必拒且账本零新增 + commit 退役后拒收 + 哨兵随主链实时心跳', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) 触发 SOP 否决冻结
    const vRes = await (await fetch(`${base}/api/sop/veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vetoCode: 'VETO-2-SELF-AUTH', offender: 'commit', upstream: 'pipeline', reason: 'bt04' }),
    })).json();
    assert.equal(vRes.ok && vRes.frozen, true);

    // 冻结期间调用真实业务入口 POST /api/task/run -> 必须被拦死且 SQLite revision 严格为 0！
    const blocked = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-frozen-test', subjectId: 'u1', receiptId: 'r-frz-1', branchId: 'b1',
        goal: 'should_block', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    })).json();
    assert.equal(blocked.ok, false, 'SOP 冻结期间 POST /api/task/run 绝不能继续放行');
    assert.equal(blocked.code, 'DELIVERY_FROZEN_BY_VETO');
    assert.equal(facade.getProjectSnapshot('p-frozen-test').revision, 0, '冻结拦截时账本必须零新增');

    // 解冻后正常提交 -> 必须放行，且哨兵自动收到主链心跳（sentinel.checkHeartbeats().ok === true）
    await fetch(`${base}/api/sop/clear-veto`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locateProof: 'l', fixProof: 'f', regressionProof: 'r', independentVerifyProof: 'v' }),
    });
    const okRun = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-frozen-test', subjectId: 'u1', receiptId: 'r-frz-2', branchId: 'b2',
        goal: 'after_unfreeze', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 2 },
      }),
    })).json();
    assert.equal(okRun.ok, true);

    const hbRes = await (await fetch(`${base}/api/sentinel/status`)).json();
    assert.equal(hbRes.ok, true, '必须暴露 /api/sentinel/status 证明主链哨兵在真实运行');
    assert.equal(hbRes.heartbeats.ok, true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-05 SOP 后半段(S4->S5->S6->S7)逐态强凭证校验：空对象绝不得跳过验收、六否决与修例闭环', () => {
  const d = mkDir();
  try {
    const sm = createSopMachine({ dataDir: d });
    assert.equal(sm.transition('S1_DEBT', { userPrompt: 'u', owner: 'g', scope: 's' }).ok, true);
    assert.equal(sm.transition('S2_RED_PROOF', { debts: ['d1'], mainChain: '/api/task/run' }).ok, true);
    assert.equal(sm.transition('S3_REVIEW', { redExitCode: 1, redLog: 'r.log' }).ok, true);
    assert.equal(sm.transition('S4_BUILD', { reviewVerdict: 'PASS', humanApproved: true }).ok, true);

    // S4 -> S5_VERIFY 缺施工差异与拆旧证据 -> 必须拒绝且状态保持 S4_BUILD 不被污染
    assert.equal(sm.transition('S5_VERIFY', {}).ok, false, 'S4->S5 空凭证不得放行');
    assert.equal(sm.state().current, 'S4_BUILD');
    assert.equal(sm.transition('S5_VERIFY', { changedFiles: ['a.mjs'], oldPathPlan: 'removed' }).ok, true);

    // S5 -> S6_VETO 缺真实外部入口复验证据 -> 必须拒绝且状态保持 S5_VERIFY
    assert.equal(sm.transition('S6_VETO', {}).ok, false, 'S5->S6 空凭证不得放行');
    assert.equal(sm.state().current, 'S5_VERIFY');
    assert.equal(sm.transition('S6_VETO', { callProof: 'ok', consumeProof: 'ok', deleteProof: 'ok' }).ok, true);

    // S6 -> S7_REFORM 缺独立监察签发 -> 必须拒绝且状态保持 S6_VETO
    assert.equal(sm.transition('S7_REFORM', {}).ok, false, 'S6->S7 空凭证不得放行');
    assert.equal(sm.state().current, 'S6_VETO');
    assert.equal(sm.transition('S7_REFORM', { independentVerdict: 'PASS', inspector: 'gpt-6.3-astra' }).ok, true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-06 考成退役硬阻断：commit 节点连败达到 RETIRED(quota=0) 后，真实 /api/task/run 必返 NODE_RETIRED 且三账零新增', async () => {
  const d = mkDir();
  // 先通过持久考成账本把 commit 节点打入 RETIRED (6 次 failure)
  const sc = createNodeScorecard({ dataDir: d });
  for (let i = 0; i < 6; i++) sc.emit({ nodeId: 'commit', metric: 'failure', value: 1 });
  assert.equal(sc.board('commit').status, 'RETIRED');
  assert.equal(sc.board('commit').quotaMultiplier, 0);

  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const res = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-retired-block', subjectId: 'u1', receiptId: 'r-ret-1', branchId: 'b1',
        goal: 'must_reject', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    })).json();
    assert.equal(res.ok, false, 'commit 节点已 RETIRED 时 /api/task/run 必须拒绝执行');
    assert.equal(res.code, 'NODE_RETIRED');
    assert.equal(facade.getProjectSnapshot('p-retired-block').revision, 0, '退役拒绝时 SQLite 账本必须零新增');
    assert.equal(facade.getTreasurySummary('p-retired-block').totalCalls, 0, '退役拒绝时钱粮总账必须零新增');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('BT-07 双实例交错追加 yellow_board 与 legitimacy：独立重读两条都在且序位连续', () => {
  const d = mkDir();
  try {
    const y1 = createYellowBoard({ dataDir: d });
    const y2 = createYellowBoard({ dataDir: d });
    y1.publish({ kind: 'PASS_FAIL', bodyId: 'b-1', reason: 'r1' });
    y2.publish({ kind: 'PASS_FAIL', bodyId: 'b-2', reason: 'r2' });
    const yCheck = createYellowBoard({ dataDir: d });
    assert.equal(yCheck.isListed('b-1') && yCheck.isListed('b-2'), true, '双实例写入黄榜必须全部保留');

    const l1 = createLegitimacyChain({ dataDir: d });
    const l2 = createLegitimacyChain({ dataDir: d });
    assert.equal(l1.abdicate({ fromBodyId: 'v0', toBodyId: 'v1', fromPostSha: 's0', toPreSha: 's0', reason: 'u1' }).ok, true);
    assert.equal(l2.abdicate({ fromBodyId: 'v1', toBodyId: 'v2', fromPostSha: 's1', toPreSha: 's1', reason: 'u2' }).ok, true);
    const lCheck = createLegitimacyChain({ dataDir: d });
    assert.equal(lCheck.validateContinuity().ok, true, '双实例交替禅让后法统序位必须连续无跳位');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
