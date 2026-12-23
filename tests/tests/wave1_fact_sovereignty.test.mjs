// Wave 1 Blue-Team Falsification Suite: Reclaim Fact Sovereignty (L1 + L3 Intrinsic Invariants)
// Verifies:
//   W1-1: L3 pure gate (dims/G) never mutates usedTokens on pre-check; token is consumed atomically inside commitProposal tx (rollback preserves token).
//   W1-2: commitProposal rejects caller-supplied gateAllow:true bypass AND rejects proposal-carried verifyPermit callback injection.
//   W1-3: Single SQLite WAL atomic tx unifies event + event_seal + confirmToken consumption (no split-brain on rollback/restart).
//   W1-4: First-batch consolidation shrinks prod file count (67 -> <= 61) by removing empty shells & redundant micro-files (mandate, emergency_stop, co_liability, overreach_accumulator, vitality, crisis_and_vitality).
//   W1-5: Anti-fake-100 vitality: fresh empty dataDir MUST NOT report 100/100/100/100; must report UNKNOWN with sampleCount: 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as G from '../dims/G.mjs';
import { openJournal, currentRevision } from '../kernel/journal.mjs';
import { commitProposal } from '../kernel/commit.mjs';
import { createPermitAuthority } from '../kernel/capability.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-w1-'));

test('W1-1 L3 纯裁决不预扣令牌：evaluateHardGate 两次预检均不污染 usedTokens，仅 commitProposal 事务内原子消费', () => {
  const policy = G.createGatePolicy({ allowedCapabilities: ['read', 'write'], taboos: [], maxReversibility: 'R2' });
  const usedTokens = new Set();
  const act = { capability: 'write', target: 'x', reversibility: 'R2', confirmToken: 'tok-pure-1' };

  // L3 预检必须是纯函数：连续预检两次都应 allow:true 且 usedTokens.size 仍为 0！
  const v1 = G.evaluateHardGate(policy, act, { usedTokens });
  const v2 = G.evaluateHardGate(policy, act, { usedTokens });
  assert.equal(v1.allow, true);
  assert.equal(v2.allow, true, '纯裁决不得在预检阶段提前消耗 confirmToken');
  assert.equal(usedTokens.size, 0, 'dims/G evaluateHardGate 严禁原地修改 usedTokens');
});

test('W1-2 彻底消灭 gateAllow:true 后门与提案自携 verifyPermit 回调注入', () => {
  const d = mkDir();
  const j = openJournal(path.join(d, 'j.sqlite'));
  const auth = createPermitAuthority({ secret: 'w1-secret' });
  try {
    // 1) 仅传 gateAllow: true 不传 gatePermit -> 必须被硬拒 GATE_PERMIT_REQUIRED，账本零新增
    const legacyBypass = commitProposal(j, {
      projectId: 'p-w1', subjectId: 'u1', coord: 'c1', receiptId: 'r-legacy',
      expectedRevision: 0, patch: { x: 1 }, gateAllow: true,
    });
    assert.equal(legacyBypass.ok, false, 'commitProposal 严禁再放行自传 gateAllow:true');
    assert.equal(legacyBypass.code, 'GATE_PERMIT_REQUIRED');
    assert.equal(currentRevision(j, 'p-w1'), 0);

    // 2) 提案对象自携伪造 verifyPermit 回调 -> 必须硬拒 CALLBACK_INJECTION_FORBIDDEN
    const forgedCallback = commitProposal(j, {
      projectId: 'p-w1', subjectId: 'u1', coord: 'c1', receiptId: 'r-cb',
      expectedRevision: 0, patch: { x: 1 },
      gatePermit: { permitId: 'fake', sig: '00' },
      verifyPermit: () => ({ ok: true }),
    });
    assert.equal(forgedCallback.ok, false, '严禁采信提案对象自带的 verifyPermit 回调');
    assert.equal(forgedCallback.code, 'CALLBACK_INJECTION_FORBIDDEN');
    assert.equal(currentRevision(j, 'p-w1'), 0);

    // 3) 合法经 opts.verifyPermit 注入验签 -> 成功提交
    const baseProp = {
      projectId: 'p-w1', subjectId: 'u1', coord: 'c1', receiptId: 'r-ok', expectedRevision: 0, patch: { x: 1 },
    };
    const permit = auth.signPermit({ projectId: 'p-w1', receiptId: 'r-ok', actionDigest: 'dig-ok' });
    const okRes = commitProposal(j, { ...baseProp, actionDigest: 'dig-ok', gatePermit: permit }, { verifyPermit: auth.verifyPermit });
    assert.equal(okRes.ok, true);
  } finally {
    j.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W1-3 L1 唯一事务原子消费 confirmToken：CAS 冲突回滚时令牌不被白耗，成功提交后跨重启防重放', () => {
  const d = mkDir();
  const dbPath = path.join(d, 'w1.sqlite');
  const auth = createPermitAuthority({ secret: 'w1-tx' });
  const j1 = openJournal(dbPath);
  try {
    // 1) 故意传错 expectedRevision=99 触发 CAS 冲突回滚 -> confirmToken 'tok-atomic-1' 必须未被消耗！
    const pFail = auth.signPermit({ projectId: 'p-tx', receiptId: 'r-1', actionDigest: 'd1' });
    const rFail = commitProposal(j1, {
      projectId: 'p-tx', subjectId: 'u1', coord: 'c1', receiptId: 'r-1', expectedRevision: 99,
      patch: { a: 1 }, actionDigest: 'd1', gatePermit: pFail, confirmToken: 'tok-atomic-1',
    }, { verifyPermit: auth.verifyPermit });
    assert.equal(rFail.ok, false);
    assert.equal(rFail.code, 'STALE_REVISION_CAS');

    // 2) 用同一个 confirmToken 以正确 expectedRevision=0 再次提交 -> 必须成功（证明回滚没白耗令牌）
    const pOk = auth.signPermit({ projectId: 'p-tx', receiptId: 'r-2', actionDigest: 'd2' });
    const rOk = commitProposal(j1, {
      projectId: 'p-tx', subjectId: 'u1', coord: 'c1', receiptId: 'r-2', expectedRevision: 0,
      patch: { a: 2 }, actionDigest: 'd2', gatePermit: pOk, confirmToken: 'tok-atomic-1',
    }, { verifyPermit: auth.verifyPermit });
    assert.equal(rOk.ok, true, `回滚后令牌应仍可用: ${JSON.stringify(rOk)}`);
  } finally {
    j1.close();
  }

  // 3) 重启打开同一 SQLite -> 重放同一个 confirmToken 必须被原子拦截 REPLAYED_CONFIRM_TOKEN
  const j2 = openJournal(dbPath);
  try {
    const pReplay = auth.signPermit({ projectId: 'p-tx', receiptId: 'r-3', actionDigest: 'd3' });
    const rReplay = commitProposal(j2, {
      projectId: 'p-tx', subjectId: 'u1', coord: 'c1', receiptId: 'r-3', expectedRevision: 1,
      patch: { a: 3 }, actionDigest: 'd3', gatePermit: pReplay, confirmToken: 'tok-atomic-1',
    }, { verifyPermit: auth.verifyPermit });
    assert.equal(rReplay.ok, false);
    assert.equal(rReplay.code, 'REPLAYED_CONFIRM_TOKEN');
  } finally {
    j2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('W1-4 首批收编净减文件：6 个空壳/微碎文件已被真正收编删除，生产文件总数 <= 61', () => {
  const removed = [
    'runtime/mandate.mjs',
    'runtime/emergency_stop.mjs',
    'runtime/co_liability.mjs',
    'runtime/overreach_accumulator.mjs',
    'runtime/vitality.mjs',
    'runtime/crisis_and_vitality.mjs',
  ];
  for (const rel of removed) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `空壳/微碎文件应已收编删除: ${rel}`);
  }
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : (e.name.endsWith('.mjs') ? [full] : []);
  });
  const totalProd = ['kernel', 'dims', 'runtime', 'adapters'].flatMap((d) => walk(path.join(ROOT, d))).length;
  assert.ok(totalProd <= 61, `Wave 1 收编后生产文件总数应 <= 61，实际 ${totalProd}`);
});

test('W1-5 彻底废除数文件假满分：全新空数据目录查 /api/institution/vitality 严禁返回 100，必返 UNKNOWN + sampleCount:0', async () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const res = await (await fetch(`http://127.0.0.1:${port}/api/institution/vitality`)).json();
    assert.equal(res.ok, true);
    assert.equal(res.vitality.sampleCount, 0, '全新空数据目录样本数必须为 0');
    assert.equal(res.vitality.overall, 'UNKNOWN', `无样本时严禁数文件造假满分，实际 ${res.vitality.overall}`);
    assert.notEqual(res.vitality.closureRate, 100);

    // 仅跑 1 笔成功任务（0 故障、0 流放）：样本数 > 0，但自愈率分母为 0，必须诚实返回 UNKNOWN，绝不能送 100！
    const base = `http://127.0.0.1:${port}`;
    const run = await (await fetch(`${base}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-w1-5', subjectId: 'u1', receiptId: 'r-w1-5', branchId: 'b1',
        goal: 'w1_5_single_success', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    })).json();
    assert.equal(run.ok, true, `成功任务必须放行: ${JSON.stringify(run)}`);
    const after = await (await fetch(`${base}/api/institution/vitality`)).json();
    assert.equal(after.ok, true);
    assert.ok(after.vitality.sampleCount > 0, `跑过 1 笔任务后样本数必须 > 0，实际 ${after.vitality.sampleCount}`);
    assert.equal(after.vitality.selfHealRate, 'UNKNOWN', `0 故障 0 流放时自愈率必须 UNKNOWN，实际 ${after.vitality.selfHealRate}`);
    assert.notEqual(after.vitality.selfHealRate, 100);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
