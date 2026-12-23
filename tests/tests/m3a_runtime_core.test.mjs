import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openJournal } from '../kernel/journal.mjs';
import * as G from '../dims/G.mjs';
import * as L from '../dims/L.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m3a-'));

test('M3A-1 runtime/behavior.mjs：5级神经秩序（L5禁直调L1）+ 六要素默认NoGo + 缺依赖fail-closed + 异常分级上行', async () => {
  const B = await import('../runtime/behavior.mjs');
  const policy = G.createGatePolicy({ allowedCapabilities: ['read', 'write_local'], taboos: ['rm_rf'], maxReversibility: 'R2' });
  const usedTokens = new Set();

  // 1) 缺失必需依赖 fail-closed
  const noDep = B.dispatchNeuralOrder({ fromLevel: 'L3_GATE', toLevel: 'L1_EXECUTE', action: { capability: 'read' } });
  assert.equal(noDep.ok, false);
  assert.equal(noDep.code, 'MISSING_REQUIRED_DEP');

  // 2) L5 企图直调 L1 必拒（executor 零调用）
  let calls = 0;
  const fullAction = {
    intent: 'audit', goal: 'verify_save', capability: 'read', target: 'a.mjs',
    principlesOk: true, verifier: 'unit_test', traceId: 'tr-1', reversibility: 'R0',
  };
  const l5Bypass = B.dispatchNeuralOrder({
    fromLevel: 'L5_WILL', toLevel: 'L1_EXECUTE', action: fullAction, policy, usedTokens,
    executor: () => { calls++; return { ok: true }; },
  });
  assert.equal(l5Bypass.ok, false);
  assert.equal(l5Bypass.code, 'L5_DIRECT_L1_FORBIDDEN');
  assert.equal(calls, 0);

  // 3) 缺六要素之一（缺 verifier）默认 NoGo 且带拒绝回执
  const noVer = B.checkLegalAction({ ...fullAction, verifier: '' }, { policy, usedTokens });
  assert.equal(noVer.go, false);
  assert.ok(noVer.receipt && noVer.receipt.reason);

  // 4) 合法 L3 -> L1 执行成功；若 L1 抛错则按风险分级上行（R2 -> L5_HUMAN）
  const okRun = B.dispatchNeuralOrder({
    fromLevel: 'L3_GATE', toLevel: 'L1_EXECUTE', action: fullAction, policy, usedTokens,
    executor: () => { calls++; return { ok: true, out: 42 }; },
  });
  assert.equal(okRun.ok, true);
  assert.equal(calls, 1);

  const r2Fail = B.dispatchNeuralOrder({
    fromLevel: 'L3_GATE', toLevel: 'L1_EXECUTE',
    action: { ...fullAction, capability: 'write_local', reversibility: 'R2', confirmToken: 'tok-r2-1' },
    policy, usedTokens,
    executor: () => { throw new Error('disk_io_fail'); },
  });
  assert.equal(r2Fail.ok, false);
  assert.equal(r2Fail.escalateTo, 'L5_HUMAN');
});

test('M3A-2 runtime/breaker.mjs：真实子进程树强杀 + 10态外部软件桥接（幂等重放 + 不可逆拒回滚 + ISOLATED熔断）', async () => {
  const BR = await import('../runtime/breaker.mjs');
  const breaker = BR.createProcessBreaker();
  // 启动真实短命空闲子进程并交由断路器强杀
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  breaker.registerProcess(child.pid);
  const killRes = breaker.tripAndKillAll('user_emergency_stop');
  assert.equal(killRes.tripped, true);
  assert.equal(killRes.residualAlive, 0, '强杀后不得留有存活子进程');
  assert.equal(breaker.canDispatch().ok, false);

  // 10 态桥接状态机
  assert.equal(BR.BRIDGE_STATES.length, 10);
  let s = BR.createBridgeSession('cli_mcp_client');
  assert.equal(s.state, 'DISCONNECTED');
  s = BR.probeBridge(s, { healthy: true }).session;
  assert.equal(s.state, 'READY');
  s = BR.attachBridge(s).session;
  assert.equal(s.state, 'ATTACHED');

  const snapId = BR.takeBridgeSnapshot(s, { param: 1 }).snapshotId;
  // 幂等执行：同 idempotencyKey 第二次返回 replayed: true 且 handler 只调一次
  let hCalls = 0;
  const e1 = BR.executeBridgeAction(s, { type: 'set_param', irreversible: false, idempotencyKey: 'ik-1' }, () => { hCalls++; return { ok: true }; });
  const e2 = BR.executeBridgeAction(s, { type: 'set_param', irreversible: false, idempotencyKey: 'ik-1' }, () => { hCalls++; return { ok: true }; });
  assert.equal(e1.ok && e2.ok, true);
  assert.equal(e2.replayed, true);
  assert.equal(hCalls, 1);

  // 执行不可逆动作后，尝试回滚到之前的快照必报 NOT_REVERSIBLE
  BR.executeBridgeAction(s, { type: 'overwrite_vrm', irreversible: true, idempotencyKey: 'ik-2' }, () => ({ ok: true }));
  const rb = BR.rollbackBridge(s, snapId);
  assert.equal(rb.ok, false);
  assert.equal(rb.code, 'NOT_REVERSIBLE');

  // 适配器抛错自动熔断进 ISOLATED
  const boom = BR.executeBridgeAction(s, { type: 'boom', irreversible: false, idempotencyKey: 'ik-3' }, () => { throw new Error('adapter_crash'); });
  assert.equal(boom.ok, false);
  assert.equal(s.state, 'ISOLATED');
});

test('M3A-3 runtime/outbox_recovery.mjs：Transactional Outbox 崩溃恢复（新建/已写盘/外部篡改隔离 + 一次性过期令牌人工处置）', async () => {
  const OB = await import('../runtime/outbox_recovery.mjs');
  const d = mkDir();
  const dbPath = path.join(d, 'ob.sqlite');
  const j = openJournal(dbPath);
  const f1 = path.join(d, 'file1.txt');
  const f2 = path.join(d, 'file2.txt');
  try {
    // 1) 阶段一后模拟崩溃 -> 留 PENDING_EFFECT，重启恢复后自动完成原子写并置 APPLIED
    assert.throws(
      () => OB.stageAndApplyFileEffect(j, { effectId: 'ef-1', projectId: 'p1', targetPath: f1, content: 'hello_v3', simulateCrashAfterStage: true }),
      /SIMULATED_CRASH_AFTER_STAGE/,
    );
    assert.equal(fs.existsSync(f1), false);
    const rec1 = OB.recoverPendingEffects(j);
    assert.equal(rec1.applied.includes('ef-1'), true);
    assert.equal(fs.readFileSync(f1, 'utf8'), 'hello_v3');

    // 同 effectId 幂等重放
    const rep = OB.stageAndApplyFileEffect(j, { effectId: 'ef-1', projectId: 'p1', targetPath: f1, content: 'hello_v3' });
    assert.equal(rep.ok && rep.replayed, true);

    // 2) 外部篡改冲突 -> 恢复标记 CONFLICT_QUARANTINED 绝不静默覆盖，需现场一次性令牌处置
    fs.writeFileSync(f2, 'orig', 'utf8');
    assert.throws(
      () => OB.stageAndApplyFileEffect(j, { effectId: 'ef-2', projectId: 'p1', targetPath: f2, content: 'wanted', simulateCrashAfterStage: true }),
      /SIMULATED_CRASH_AFTER_STAGE/,
    );
    fs.writeFileSync(f2, 'external_tamper', 'utf8');
    const rec2 = OB.recoverPendingEffects(j);
    assert.equal(rec2.quarantined.includes('ef-2'), true);
    assert.equal(fs.readFileSync(f2, 'utf8'), 'external_tamper', '冲突时绝不能静默覆盖磁盘');

    const badTok = OB.resolveQuarantinedEffect(j, 'ef-2', { resolution: 'ABORT', confirmToken: 'fake-const-token' });
    assert.equal(badTok.ok, false);
    const tok = OB.issueResolutionToken(j, 'ef-2', { ttlMs: 60000 });
    const okRes = OB.resolveQuarantinedEffect(j, 'ef-2', { resolution: 'ABORT', confirmToken: tok.token });
    assert.equal(okRes.ok, true);
    // 令牌一次性：重放必拒
    const reuse = OB.resolveQuarantinedEffect(j, 'ef-2', { resolution: 'ABORT', confirmToken: tok.token });
    assert.equal(reuse.ok, false);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M3A-4 runtime/ingest.mjs：零漏读本机接盘（含 .html）+ 截断强制 PARTIAL + 邻接表直喂 dims/L.mjs', async () => {
  const IG = await import('../runtime/ingest.mjs');
  const d = mkDir();
  try {
    fs.writeFileSync(path.join(d, 'index.html'), '<html></html>', 'utf8');
    fs.writeFileSync(path.join(d, 'a.mjs'), "import { b } from './b.mjs';\nexport const a = b;\n", 'utf8');
    fs.writeFileSync(path.join(d, 'b.mjs'), 'export const b = 1;\n', 'utf8');

    const full = IG.ingestLocalRepo(d, { maxFiles: 10 });
    assert.equal(full.completeness, 'COMPLETE');
    assert.equal(full.files.some((f) => f.rel === 'index.html'), true, '绝不能漏掉 index.html');
    const reach = L.analyzeReachability(full.adjacency, 'a.mjs', 'b.mjs');
    assert.equal(reach.reachable, true, 'ingest 提取的依赖邻接表必须直接可喂给 dims/L.mjs');

    // maxFiles=2 截断 -> unreadFiles 非空且 completeness 必须为 PARTIAL（绝不伪装 COMPLETE！）
    const partial = IG.ingestLocalRepo(d, { maxFiles: 2 });
    assert.equal(partial.completeness, 'PARTIAL');
    assert.equal(partial.unreadFiles.length, 1);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M3A-R1 behavior: async executor rejection escalates like a sync throw', async () => {
  const B = await import('../runtime/behavior.mjs');
  const policy = G.createGatePolicy({ allowedCapabilities: ['read', 'write_local'], taboos: ['rm_rf'], maxReversibility: 'R2' });
  const action = {
    intent: 'audit', goal: 'verify_save', capability: 'read', target: 'a.mjs',
    principlesOk: true, verifier: 'unit_test', traceId: 'tr-async', reversibility: 'R0',
  };
  const base = { fromLevel: 'L3_GATE', toLevel: 'L1_EXECUTE', action, policy, usedTokens: new Set() };
  const bad = B.dispatchNeuralOrder({ ...base, executor: async () => { throw new Error('async_boom'); } });
  assert.equal(typeof bad.then, 'function');
  const badRes = await bad;
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'L1_EXECUTION_FAILED');
  assert.equal(badRes.escalateTo, 'L3_RE_GATE');
  const r2 = { ...action, reversibility: 'R2', confirmToken: 'tok-r2-once' };
  const humanRes = await B.dispatchNeuralOrder({ ...base, action: r2, executor: async () => { throw new Error('r2_boom'); } });
  assert.equal(humanRes.escalateTo, 'L5_HUMAN');
  assert.match(badRes.error, /async_boom/);
  const good = await B.dispatchNeuralOrder({ ...base, usedTokens: new Set(), executor: async () => 42 });
  assert.deepEqual([good.ok, good.result], [true, 42]);
  const sync = B.dispatchNeuralOrder({ ...base, usedTokens: new Set(), executor: () => 7 });
  assert.deepEqual([sync.ok, sync.result], [true, 7]);
});

test('M3A-R2 breaker: rollback clears idempotency keys; async reject isolates session', async () => {
  const BR = await import('../runtime/breaker.mjs');
  const s = BR.createBridgeSession('s-r2');
  BR.probeBridge(s, { healthy: true });
  BR.attachBridge(s);
  const snap = BR.takeBridgeSnapshot(s, { v: 0 });
  let runs = 0;
  const handler = () => { runs += 1; return runs; };
  assert.equal(BR.executeBridgeAction(s, { type: 't', idempotencyKey: 'k1' }, handler).replayed, false);
  assert.equal(BR.executeBridgeAction(s, { type: 't', idempotencyKey: 'k1' }, handler).replayed, true);
  assert.equal(BR.rollbackBridge(s, snap.snapshotId).ok, true);
  const again = BR.executeBridgeAction(s, { type: 't', idempotencyKey: 'k1' }, handler);
  assert.equal(again.replayed, false);
  assert.equal(runs, 2);

  const pending = BR.executeBridgeAction(s, { type: 'a', idempotencyKey: 'k2' }, async () => 'ok');
  assert.equal(s.applied.has('k2'), false, 'cache must wait for async resolve');
  assert.equal((await pending).ok, true);
  assert.equal(s.applied.has('k2'), true);

  const failed = await BR.executeBridgeAction(s, { type: 'b', idempotencyKey: 'k3' }, async () => { throw new Error('dead'); });
  assert.equal(failed.code, 'ADAPTER_ISOLATED');
  assert.equal(s.state, 'ISOLATED');
  assert.equal(s.applied.has('k3'), false);
});

test('M3A-R3 outbox: forced resolve audited, token atomic, stale quarantine cannot overwrite newer APPLIED', async () => {
  const OB = await import('../runtime/outbox_recovery.mjs');
  const d = mkDir();
  const j = openJournal(path.join(d, 'ob3.sqlite'));
  const f = path.join(d, 'target.txt');
  try {
    fs.writeFileSync(f, 'orig', 'utf8');
    assert.throws(
      () => OB.stageAndApplyFileEffect(j, { effectId: 'old', projectId: 'p', targetPath: f, content: 'old_v', simulateCrashAfterStage: true }),
      /SIMULATED_CRASH_AFTER_STAGE/,
    );
    fs.writeFileSync(f, 'tamper', 'utf8');
    assert.equal(OB.recoverPendingEffects(j).quarantined.includes('old'), true);
    assert.equal(OB.stageAndApplyFileEffect(j, { effectId: 'new', projectId: 'p', targetPath: f, content: 'new_v' }).ok, true);

    const tok = OB.issueResolutionToken(j, 'old');
    const blocked = OB.resolveQuarantinedEffect(j, 'old', { resolution: 'FORCE_APPLY', confirmToken: tok.token });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SUPERSEDED_BY_NEWER_APPLIED');
    assert.equal(fs.readFileSync(f, 'utf8'), 'new_v', 'stale force-apply must not overwrite newer APPLIED');
    const audit = j.db.prepare('SELECT * FROM outbox_audit WHERE effect_id = ?').all('old');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].superseded_effect_id, 'new');
    assert.equal(audit[0].pre_disk_sha256, audit[0].post_disk_sha256);
    assert.equal(OB.resolveQuarantinedEffect(j, 'old', { resolution: 'ABORT', confirmToken: tok.token }).ok, false);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M3A-R4 outbox: FORCE_APPLY audit-write failure rolls back before touching disk (DB first, disk second)', async () => {
  const OB = await import('../runtime/outbox_recovery.mjs');
  const d = mkDir();
  const j = openJournal(path.join(d, 'ob4.sqlite'));
  const f = path.join(d, 'target.txt');
  try {
    fs.writeFileSync(f, 'orig', 'utf8');
    assert.throws(
      () => OB.stageAndApplyFileEffect(j, { effectId: 'e1', projectId: 'p', targetPath: f, content: 'e1_v', simulateCrashAfterStage: true }),
      /SIMULATED_CRASH_AFTER_STAGE/,
    );
    fs.writeFileSync(f, 'tamper', 'utf8');
    assert.equal(OB.recoverPendingEffects(j).quarantined.includes('e1'), true);
    const before = fs.readFileSync(f);
    const tok = OB.issueResolutionToken(j, 'e1');

    j.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON outbox_audit BEGIN SELECT RAISE(ABORT, 'INJECTED_AUDIT_FAILURE'); END;");
    assert.throws(
      () => OB.resolveQuarantinedEffect(j, 'e1', { resolution: 'FORCE_APPLY', confirmToken: tok.token }),
      /INJECTED_AUDIT_FAILURE/,
    );
    assert.deepEqual(fs.readFileSync(f), before, 'disk file must be byte-identical after DB failure');
    assert.equal(j.db.prepare('SELECT used FROM outbox_tokens WHERE token = ?').get(tok.token).used, 0, 'token not consumed');
    assert.equal(j.db.prepare('SELECT COUNT(*) AS n FROM outbox_audit').get().n, 0, 'audit empty');
    assert.equal(j.db.prepare('SELECT status FROM outbox_effects WHERE effect_id = ?').get('e1').status, 'CONFLICT_QUARANTINED');

    j.db.exec('DROP TRIGGER fail_audit');
    const ok = OB.resolveQuarantinedEffect(j, 'e1', { resolution: 'FORCE_APPLY', confirmToken: tok.token });
    assert.equal(ok.ok, true);
    assert.equal(fs.readFileSync(f, 'utf8'), 'e1_v');
    const audit = j.db.prepare('SELECT * FROM outbox_audit WHERE effect_id = ?').all('e1');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].post_disk_sha256, j.db.prepare('SELECT expected_sha256 FROM outbox_effects WHERE effect_id = ?').get('e1').expected_sha256);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
