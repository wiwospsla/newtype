// P3 Living-Institution Tests: 11-Node Scorecard with Joint Liability & Quota Demotion,
// Treasury Cost Ledger, and "Taken-for-Granted" Self-Evident Invariant Sentinel (with Heartbeat)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-p3-'));

test('P3-1 11 节点考成簿(node_scorecard_engine)：立限/发记/复考三账 + 逾期追责 + 上官连坐 + 状态机降权配额', async () => {
  const { createNodeScorecard, ORGAN_NODES } = await import('../runtime/node_scorecard_engine.mjs');
  assert.equal(ORGAN_NODES.length, 11, '必须覆盖全部 11 个器官节点');
  const d = mkDir();
  try {
    let nowMs = 1000;
    const sc = createNodeScorecard({ dataDir: d, now: () => nowMs });
    sc.issueLimit({ nodeId: 'forwarder', metric: 'success_rate', limit: 0.9, deadlineMs: 2000 });
    sc.emit({ nodeId: 'forwarder', metric: 'failure', value: 1, upstreamNodeId: 'guard_rails', upstreamBlocked: false });
    sc.emit({ nodeId: 'forwarder', metric: 'failure', value: 1, upstreamNodeId: 'guard_rails', upstreamBlocked: false });
    sc.emit({ nodeId: 'forwarder', metric: 'failure', value: 1, upstreamNodeId: 'guard_rails', upstreamBlocked: false });

    // 连坐核验：下游连续失败且上游 guard_rails 未拦截 -> 上游被记 missed_block 连坐扣分
    const upBoard = sc.board('guard_rails');
    assert.ok(upBoard.missedBlocks >= 3, '上游应拦未拦必须被记连坐');

    // 黜陟降权：forwarder 连续失败进入 DEGRADED，配额 multiplier < 1
    const fwBoard = sc.board('forwarder');
    assert.equal(fwBoard.status, 'DEGRADED');
    assert.ok(fwBoard.quotaMultiplier < 1, '降级节点必须真实收缩配额');

    // 逾期复考：超过 deadlineMs 未复考 -> overdue === true
    nowMs = 3000;
    const overdueList = sc.checkOverdue();
    assert.equal(overdueList.some((x) => x.nodeId === 'forwarder' && x.overdue === true), true);

    // 历史复考不得掩盖同节点同指标的新立限逾期！
    sc.recheck({ nodeId: 'forwarder', metric: 'success_rate', pass: true });
    assert.equal(sc.checkOverdue().length, 0);
    nowMs = 3500;
    sc.issueLimit({ nodeId: 'forwarder', metric: 'success_rate', limit: 0.95, deadlineMs: 4000 });
    nowMs = 4500;
    assert.equal(sc.checkOverdue().some((x) => x.nodeId === 'forwarder' && x.deadlineMs === 4000), true, '历史复考不得掩盖新立限逾期');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P3-2 钱粮总账(treasury)：按节点/项目自动计次/计时/计字节 + 跨重启持久 + 缺账即未验', async () => {
  const { createTreasury } = await import('../runtime/treasury.mjs');
  const d = mkDir();
  try {
    const t1 = createTreasury({ dataDir: d });
    assert.equal(t1.verifyAccounting('p-empty').ok, false, '无钱粮账记录不得判已验');
    t1.record({ projectId: 'p-cost', nodeId: 'commit', calls: 1, durationMs: 12, bytesWritten: 512 });
    t1.record({ projectId: 'p-cost', nodeId: 'forwarder', calls: 2, durationMs: 45, bytesWritten: 1024 });
    const sum1 = t1.summary('p-cost');
    assert.equal(sum1.totalCalls, 3);
    assert.equal(sum1.totalDurationMs, 57);
    assert.equal(sum1.totalBytes, 1536);
    assert.equal(t1.verifyAccounting('p-cost').ok, true);

    // 跨重启持久对账
    const t2 = createTreasury({ dataDir: d });
    assert.equal(t2.summary('p-cost').totalBytes, 1536);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P3-3 凡有应然必有探针(invariant_sentinel)：正常无感 + 异常自显上黄榜 + 探针自身心跳失联告警', async () => {
  const { createInvariantSentinel } = await import('../runtime/invariant_sentinel.mjs');
  const { createYellowBoard } = await import('../runtime/yellow_board.mjs');
  const d = mkDir();
  try {
    let nowMs = 1000;
    const yb = createYellowBoard({ dataDir: d });
    const sentinel = createInvariantSentinel({ yellowBoard: yb, now: () => nowMs, heartbeatTimeoutMs: 500 });

    sentinel.registerProbe({ nodeId: 'commit', name: 'max_latency', maxMs: 100, expectOk: true });
    // 1) 正常无感：不触发告警不上黄榜
    const okEv = sentinel.observe({ nodeId: 'commit', bodyId: 'p-sent', ok: true, durationMs: 20 });
    assert.equal(okEv.anomaly, false);
    assert.equal(yb.isListed('p-sent'), false);

    // 2) 异常自显：超时违背应然基准 -> 立刻外化报告并上黄榜
    const badEv = sentinel.observe({ nodeId: 'commit', bodyId: 'p-sent', ok: true, durationMs: 250 });
    assert.equal(badEv.anomaly, true);
    assert.equal(badEv.code, 'LATENCY_EXCEEDED');
    assert.equal(yb.isListed('p-sent'), true);

    // 3) 监察自检：探针心跳超时失联 -> 立刻告警 SENTINEL_HEARTBEAT_LOST
    sentinel.heartbeat('commit');
    assert.equal(sentinel.checkHeartbeats().ok, true);
    nowMs = 2000;
    const hbFail = sentinel.checkHeartbeats();
    assert.equal(hbFail.ok, false);
    assert.equal(hbFail.lostNodes.includes('commit'), true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P3-4 真实 HTTP 主链闭环：runTask 自动落钱粮总账与考成簿 + GET /api/scorecard/board 与 /api/treasury/summary', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    const r = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-p3-live', subjectId: 'u1', receiptId: 'r-p3-1', branchId: 'b1',
        goal: 'p3_audit', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { k: 1 },
      }),
    })).json();
    assert.equal(r.ok, true);

    const scBoard = await (await fetch(`${base}/api/scorecard/board`)).json();
    assert.equal(scBoard.ok, true);
    assert.ok(scBoard.nodes.commit && scBoard.nodes.commit.successes >= 1, '真实任务执行必须自动记入考成簿');

    const treas = await (await fetch(`${base}/api/treasury/summary?projectId=p-p3-live`)).json();
    assert.equal(treas.ok, true);
    assert.ok(treas.summary.totalCalls >= 1 && treas.summary.totalBytes > 0, '真实任务执行必须自动记入钱粮总账');
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
