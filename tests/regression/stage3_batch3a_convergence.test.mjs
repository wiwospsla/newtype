// tests/regression/stage3_batch3a_convergence.test.mjs — 阶段 3 Batch 3A 四条反假绿硬验收（真实核、真实临时目录、无 Mock）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createComputeSpaceHub, createConvergedRuntime } from '../../cage-app/compute_space_hub.mjs';
import { verifyEvidence } from '../../core/verified_seal.mjs';
import { loadClosureLedger } from '../../core/closure_ledger.mjs';
import { loadBeliefStore } from '../../core/belief_digest.mjs';
import { faultSnapshot, resetFaults } from '../../core/safe_io.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stage3-3a-'));
const world = { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 };
const goodClaims = [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }];
const badClaims = [{ kind: 'file', value: 'core/ghost.mjs', stance: 'fact' }];
const probeClaims = [{ kind: 'capability', value: 'deploy', stance: 'fact' }];
const sha = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const receiptFor = (effectId, req, output, over = {}) => ({ effectId, requestDigest: sha(req), verifiedByHost: true, evidenceRef: 'host://receipt/1', output, ...over });
const withDb = (d, fn) => { const db = new DatabaseSync(path.join(d, 'converged_effects.lock.db')); try { db.exec('PRAGMA busy_timeout=5000'); db.exec('CREATE TABLE IF NOT EXISTS lock_lease (slot TEXT PRIMARY KEY, owner_id TEXT NOT NULL, pid INTEGER NOT NULL, at_ms INTEGER NOT NULL)'); return fn(db); } finally { db.close(); } };
const leaseRows = (d) => withDb(d, (db) => db.prepare('SELECT slot, owner_id, pid, at_ms FROM lock_lease').all().map((r) => ({ ...r })));
const seedLease = (d, { owner, pid, at }) => withDb(d, (db) => db.prepare("INSERT INTO lock_lease (slot, owner_id, pid, at_ms) VALUES ('main', ?, ?, ?)").run(owner, pid, at));
const counter = () => { const c = { n: 0, run: () => { c.n += 1; return { wrote: 'file-x', n: 1 }; } }; return c; };

test('A1 唯一消费：同 effectId 提交两次，executor 仅 1 次，且有真实 effect_bus 消费记录', () => {
  const dataDir = tmp(); const hub = createComputeSpaceHub({ dataDir }); const ex = counter();
  const args = { effectId: 'e-a1', action: 'write', payload: {}, claims: goodClaims, world, dataDir, executor: ex.run };
  const r1 = hub.dispatchEffectWithVerdict(args); const r2 = hub.dispatchEffectWithVerdict(args);
  assert.equal(ex.n, 1); assert.equal(r1.ok, true); assert.equal(r2.idempotentReplay, true); assert.equal(r1.idempotentReplay, undefined);
  assert.equal(r1.consumption.kind, 'TELEMETRY'); assert.equal(r1.consumption.key, 'e-a1'); assert.deepEqual(r2.consumption, r1.consumption);
  assert.equal(r1.consumption.value.outputDigest.length, 64);
  const other = hub.dispatchEffectWithVerdict({ ...args, effectId: 'e-a1b' });
  assert.equal(ex.n, 2); assert.equal(other.ok, true); // 不同 effectId 仍真执行（幂等不是吞掉一切）
});

test('A1 跨重启幂等：全新 Hub 实例重放同 effectId，executor 总次数仍为 1', () => {
  const dataDir = tmp(); const ex = counter();
  const args = { effectId: 'e-a1-restart', action: 'write', payload: {}, claims: goodClaims, world, dataDir, executor: ex.run };
  const r1 = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args);
  const r2 = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args);
  assert.equal(r1.ok, true); assert.equal(ex.n, 1); assert.equal(r2.idempotentReplay, true); assert.equal(r2.ok, true);
  assert.ok(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(dataDir, 'converged_effects.json'), 'utf8')), 'e-a1-restart'));
  const bad = tmp(); fs.writeFileSync(path.join(bad, 'converged_effects.json'), '{broken'); const ex2 = counter();
  const rb = createComputeSpaceHub({ dataDir: bad }).dispatchEffectWithVerdict({ ...args, dataDir: bad, executor: ex2.run });
  assert.equal(rb.ok, false); assert.equal(rb.failedStage, 'idempotency_store'); assert.equal(ex2.n, 0); assert.equal(fs.readFileSync(path.join(bad, 'converged_effects.json'), 'utf8'), '{broken');
});

test('A3 执行器业务失败穿透：返回 {ok:false} 判失败，不签章、不记账、不入幂等表', () => {
  for (const ret of [{ ok: false, error: 'DISK_FULL' }, { error: 'DISK_FULL' }]) {
    const dataDir = tmp(); const hub = createComputeSpaceHub({ dataDir }); let n = 0;
    const args = { effectId: 'e-a3-biz', action: 'write', claims: goodClaims, world, dataDir, executor: () => { n += 1; return ret; } };
    const r = hub.dispatchEffectWithVerdict(args);
    assert.equal(r.ok, false); assert.equal(r.failedStage, 'executor'); assert.equal(r.committed, false); assert.equal(r.error, 'DISK_FULL');
    assert.equal(fs.existsSync(path.join(dataDir, 'closure_ledger.json')), false); assert.equal(fs.existsSync(path.join(dataDir, 'seal_keys.json')), false); assert.equal(fs.existsSync(path.join(dataDir, 'converged_effects.json')), false);
    const again = hub.dispatchEffectWithVerdict(args); assert.equal(again.idempotentReplay, undefined); assert.equal(n, 2); // 失败不被缓存，可重试
  }
  const d2 = tmp(); const r = createComputeSpaceHub({ dataDir: d2 }).dispatchEffectWithVerdict({ effectId: 'e-a3-nofalse', action: 'w', claims: goodClaims, world, dataDir: d2, executor: () => ({ ok: false }) });
  assert.equal(r.error, 'EXECUTOR_RETURNED_FALSE');
});

test('A2 裁决闭环：签章可独立验签，账本落盘，三者 effectId/摘要一致', () => {
  const dataDir = tmp(); const hub = createComputeSpaceHub({ dataDir }); const ex = counter();
  const r = hub.dispatchEffectWithVerdict({ effectId: 'e-a2', action: 'write', claims: goodClaims, world, dataDir, executor: ex.run, irreversible: true });
  assert.equal(r.ok, true); assert.equal(r.committed, true); assert.equal(r.truth.status, 'PASS');
  const v = verifyEvidence(dataDir, r.seal.record, { actualClaim: r.seal.body, actualDocContent: r.seal.body });
  assert.equal(v.status, 'GREEN');
  const body = JSON.parse(r.seal.body); assert.equal(body.effectId, 'e-a2'); assert.equal(body.outputDigest, r.consumption.value.outputDigest); assert.equal(body.truthStatus, 'PASS');
  assert.equal(r.seal.record.evidence.doc_id, 'e-a2');
  const led = loadClosureLedger(path.join(dataDir, 'closure_ledger.json')); const entry = led.closed.find((x) => x.id === 'e-a2');
  assert.ok(entry); assert.equal(entry.evidenceRef, r.seal.record.evidence.sig); assert.equal(entry.note, body.outputDigest); assert.deepEqual(r.ledgerEntry, entry);
  const forged = { ...r.seal.record, claim_hash: 'sha256:' + '0'.repeat(64) };
  assert.notEqual(verifyEvidence(dataDir, forged, { actualClaim: r.seal.body, actualDocContent: r.seal.body }).status, 'GREEN'); // 伪造必挂
});

test('A3 失败穿透：证据无效(不可逆 executor 0 次)/签章失败/账本失败', () => {
  for (const [claims, status] of [[badClaims, 'CONTRADICTED'], [probeClaims, 'ABSTAIN_NEED_REAL_PROBE']]) {
    const dataDir = tmp(); const hub = createComputeSpaceHub({ dataDir }); const ex = counter();
    const r = hub.dispatchEffectWithVerdict({ effectId: `e-a3-${status}`, action: 'deploy', claims, world, dataDir, executor: ex.run, irreversible: true });
    assert.equal(r.ok, false); assert.equal(r.committed, false); assert.equal(r.failedStage, 'truth_grounding_gate'); assert.equal(r.truth.status, status);
    assert.equal(ex.n, 0); assert.equal(fs.existsSync(path.join(dataDir, 'closure_ledger.json')), false); assert.equal(fs.existsSync(path.join(dataDir, 'seal_keys.json')), false);
  }
  { // 签章失败：密钥库损坏（真实 fail-closed）
    const dataDir = tmp(); fs.writeFileSync(path.join(dataDir, 'seal_keys.json'), '{broken'); const hub = createComputeSpaceHub({ dataDir });
    const r = hub.dispatchEffectWithVerdict({ effectId: 'e-a3-seal', action: 'w', claims: goodClaims, world, dataDir, executor: counter().run });
    assert.equal(r.ok, false); assert.equal(r.committed, false); assert.equal(r.failedStage, 'verified_seal'); assert.equal(fs.existsSync(path.join(dataDir, 'closure_ledger.json')), false);
  }
  { // 账本失败：账本文件损坏，拒绝覆写
    const dataDir = tmp(); const f = path.join(dataDir, 'closure_ledger.json'); fs.writeFileSync(f, '{broken'); const hub = createComputeSpaceHub({ dataDir });
    const r = hub.dispatchEffectWithVerdict({ effectId: 'e-a3-ledger', action: 'w', claims: goodClaims, world, dataDir, executor: counter().run });
    assert.equal(r.ok, false); assert.equal(r.committed, false); assert.equal(r.failedStage, 'closure_ledger'); assert.equal(fs.readFileSync(f, 'utf8'), '{broken');
    const again = hub.dispatchEffectWithVerdict({ effectId: 'e-a3-ledger', action: 'w', claims: goodClaims, world, dataDir, executor: counter().run });
    assert.equal(again.ok, false); assert.equal(again.idempotentReplay, undefined); // 失败不被缓存成已提交
  }
});

test('A4 自省改行：撤回错误经验后改选 safe_verify_first，审计保留，新 Hub 重载仍成立', () => {
  const dataDir = tmp(); const cands = ['fast_patch', 'safe_verify_first']; const input = { task: 'fix bug', candidates: cands, dataDir };
  const hub = createComputeSpaceHub({ dataDir });
  assert.equal(hub.recordExperienceBelief({ expId: 'exp_prefer_fast_path', action: 'fast_patch', weight: 3, dataDir }).ok, true);
  const first = hub.chooseNextActionWithReflection(input); assert.equal(first.action, 'fast_patch'); assert.equal(first.reflectionReason, null);
  const rt = hub.retractExperienceAndReflect({ expId: 'exp_prefer_fast_path', reason: 'fast_patch 引发回归', dataDir }); assert.equal(rt.ok, true);
  const s = loadBeliefStore(path.join(dataDir, 'experience_beliefs.json'));
  assert.ok(s.beliefs.exp_prefer_fast_path); assert.notEqual(s.beliefs.exp_prefer_fast_path.validTo, null); assert.equal(s.beliefs.exp_prefer_fast_path.retractReason, 'fast_patch 引发回归'); assert.equal(Object.keys(s.active).length, 0);
  const second = hub.chooseNextActionWithReflection(input); assert.equal(second.action, 'safe_verify_first'); assert.match(second.reflectionReason, /exp_prefer_fast_path/);
  const hub2 = createComputeSpaceHub({ dataDir }); const third = hub2.chooseNextActionWithReflection(input);
  assert.equal(third.action, 'safe_verify_first'); assert.match(third.reflectionReason, /exp_prefer_fast_path/);
  assert.equal(hub2.retractExperienceAndReflect({ expId: 'exp_prefer_fast_path', dataDir }).ok, false); // 不能重复撤回
  const ctrl = tmp(); createComputeSpaceHub({ dataDir: ctrl }).recordExperienceBelief({ expId: 'exp_x', action: 'fast_patch', weight: 3, dataDir: ctrl });
  assert.equal(createComputeSpaceHub({ dataDir: ctrl }).chooseNextActionWithReflection({ candidates: cands, dataDir: ctrl }).action, 'fast_patch'); // 对照：未撤回时重载仍选 fast_patch
});

test('A5 目录+ID联合键与请求摘要：不同 dataDir 互不串单；同目录同 effectId 不同 payload 拒绝复用', () => {
  const d1 = tmp(); const d2 = tmp(); const ex = counter(); const hub = createComputeSpaceHub({ dataDir: d1 });
  const mk = (dataDir, payload) => ({ effectId: 'e-a5', action: 'write', payload, claims: goodClaims, world, dataDir, executor: ex.run });
  const r1 = hub.dispatchEffectWithVerdict(mk(d1, { v: 1 })); const r2 = hub.dispatchEffectWithVerdict(mk(d2, { v: 1 }));
  assert.equal(r1.ok, true); assert.equal(r2.ok, true); assert.equal(r2.idempotentReplay, undefined); assert.equal(ex.n, 2); // 同 hub、同 effectId、不同目录：各自真执行
  const bad = hub.dispatchEffectWithVerdict(mk(d1, { v: 2 }));
  assert.equal(bad.ok, false); assert.equal(bad.failedStage, 'idempotency_conflict'); assert.equal(bad.error, 'IDEMPOTENCY_REQUEST_MISMATCH'); assert.equal(bad.committed, false); assert.equal(ex.n, 2);
  const fresh = createComputeSpaceHub({ dataDir: d1 }).dispatchEffectWithVerdict(mk(d1, { v: 2 })); // 跨重启(读盘路径)同样拒绝
  assert.equal(fresh.failedStage, 'idempotency_conflict'); assert.equal(fresh.error, 'IDEMPOTENCY_REQUEST_MISMATCH');
  assert.equal(hub.dispatchEffectWithVerdict(mk(d1, { v: 1 })).idempotentReplay, true); // 同请求仍幂等重放
});

test('A6 拒绝裸 false 与 Promise：不签章、不记账、不入幂等表', () => {
  for (const [ret, err] of [[false, 'EXECUTOR_RETURNED_FALSE'], [Promise.resolve({ ok: true }), 'ASYNC_EXECUTOR_NOT_SUPPORTED']]) {
    const dataDir = tmp(); const r = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict({ effectId: 'e-a6', action: 'w', claims: goodClaims, world, dataDir, executor: () => ret });
    assert.equal(r.ok, false); assert.equal(r.failedStage, 'executor'); assert.equal(r.committed, false); assert.equal(r.error, err);
    for (const f of ['closure_ledger.json', 'seal_keys.json', 'converged_effects.json']) assert.equal(fs.existsSync(path.join(dataDir, f)), false);
  }
});

test('A7 两阶段提交：成功后为 committed 且锁已释放；残留 pending 重载后不当作已提交并可安全恢复', () => {
  const dataDir = tmp(); const store = path.join(dataDir, 'converged_effects.json'); const ex = counter();
  const args = { effectId: 'e-a7', action: 'write', payload: { k: 1 }, claims: goodClaims, world, dataDir, executor: ex.run };
  assert.equal(createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args).ok, true);
  const rec = JSON.parse(fs.readFileSync(store, 'utf8'))['e-a7']; assert.equal(rec.status, 'committed'); assert.equal(rec.requestDigest.length, 64);
  assert.equal(leaseRows(dataDir).length, 0);
  const crashed = tmp(); fs.writeFileSync(path.join(crashed, 'converged_effects.json'), JSON.stringify({ 'e-a7': { status: 'pending', effectId: 'e-a7', requestDigest: rec.requestDigest } }));
  const r = createComputeSpaceHub({ dataDir: crashed }).dispatchEffectWithVerdict({ ...args, dataDir: crashed });
  assert.equal(r.ok, true); assert.equal(r.committed, true); assert.equal(r.idempotentReplay, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(crashed, 'converged_effects.json'), 'utf8'))['e-a7'].status, 'committed');
  assert.equal(loadClosureLedger(path.join(crashed, 'closure_ledger.json')).closed.filter((x) => x.id === 'e-a7').length, 1);
});

test('A8 真实多进程并发竞争：2 个子进程抢同一 dataDir/effectId，真实副作用严格 1 次，另一个命中幂等重放', async () => {
  const dataDir = tmp(); const count = path.join(dataDir, 'side_effect_count.txt'); const hubUrl = new URL('../../cage-app/compute_space_hub.mjs', import.meta.url).href;
  const code = `import fs from 'node:fs'; const { createComputeSpaceHub } = await import(process.env.HUB_URL); const world = { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 };
const r = createComputeSpaceHub({ dataDir: process.env.DATA_DIR }).dispatchEffectWithVerdict({ effectId: 'e-a8', action: 'write', payload: { k: 1 }, claims: [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }], world, dataDir: process.env.DATA_DIR, executor: () => { fs.appendFileSync(process.env.COUNT_FILE, 'x'); return { wrote: 1 }; } });
process.stdout.write(JSON.stringify({ ok: r.ok, replay: r.idempotentReplay === true, error: r.error ?? null }));`;
  const run = () => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HUB_URL: hubUrl, DATA_DIR: dataDir, COUNT_FILE: count }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('error', reject); c.on('close', (codeN) => (codeN === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exit ${codeN}: ${err}`))));
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.ok, true); assert.equal(b.ok, true); assert.equal(fs.readFileSync(count, 'utf8').length, 1); // 真实副作用恰好 1 次
  assert.equal([a, b].filter((x) => x.replay).length, 1); // 另一个命中幂等重放
  assert.equal(leaseRows(dataDir).length, 0);
  assert.equal(loadClosureLedger(path.join(dataDir, 'closure_ledger.json')).closed.filter((x) => x.id === 'e-a8').length, 1);
});

test('A9 不可逆崩溃恢复：残留 executing+irreversible 绝不重跑 executor；带对账回执才可续完', () => {
  const dataDir = tmp(); const store = path.join(dataDir, 'converged_effects.json'); const ex = counter();
  fs.writeFileSync(store, JSON.stringify({ 'e-a9': { status: 'executing', effectId: 'e-a9', irreversible: true, startedAt: 1 } }));
  const args = { effectId: 'e-a9', action: 'deploy', payload: {}, claims: goodClaims, world, dataDir, executor: ex.run, irreversible: true };
  const r = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args);
  assert.equal(r.ok, false); assert.equal(r.failedStage, 'recovery_uncertain_irreversible'); assert.equal(r.error, 'IRREVERSIBLE_EXECUTION_UNCERTAIN_NEED_RECONCILE'); assert.equal(r.committed, false); assert.equal(ex.n, 0);
  assert.equal(JSON.parse(fs.readFileSync(store, 'utf8'))['e-a9'].status, 'executing'); assert.equal(leaseRows(dataDir).length, 0);
  const again = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args); assert.equal(again.error, 'IRREVERSIBLE_EXECUTION_UNCERTAIN_NEED_RECONCILE'); assert.equal(ex.n, 0);
  const rec = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict({ ...args, reconciledReceipt: receiptFor('e-a9', { action: 'deploy', payload: {}, irreversible: true }, { wrote: 'file-x', reconciled: true }) }); // 结构化外部对账回执
  assert.equal(rec.ok, true); assert.equal(rec.committed, true); assert.equal(ex.n, 0);
  assert.equal(JSON.parse(fs.readFileSync(store, 'utf8'))['e-a9'].status, 'committed');
  const saved = tmp(); const out = { wrote: 'saved' }; // 签章后崩溃：已持久化 output 直接复用，不论是否不可逆
  fs.writeFileSync(path.join(saved, 'converged_effects.json'), JSON.stringify({ 'e-a9s': { status: 'executing', effectId: 'e-a9s', irreversible: true, output: out, outputDigest: createHash('sha256').update(JSON.stringify(out)).digest('hex') } }));
  const ex2 = counter(); const rs = createComputeSpaceHub({ dataDir: saved }).dispatchEffectWithVerdict({ ...args, effectId: 'e-a9s', dataDir: saved, executor: ex2.run });
  assert.equal(ex2.n, 0); assert.ok(rs.ok === true || rs.failedStage !== 'recovery_uncertain_irreversible');
});

test('A10 失败后异参重试不串单：首次执行成功但账本提交失败，换 payload 重试不复用旧 output；修复后同参重试不重跑', () => {
  const dataDir = tmp(); const ledger = path.join(dataDir, 'closure_ledger.json'); fs.writeFileSync(ledger, '{broken'); const ex = counter(); const hub = createComputeSpaceHub({ dataDir });
  const mk = (payload) => ({ effectId: 'e-a10', action: 'write', payload, claims: goodClaims, world, dataDir, executor: ex.run });
  const r1 = hub.dispatchEffectWithVerdict(mk({ v: 1 })); assert.equal(r1.ok, false); assert.equal(r1.failedStage, 'closure_ledger'); assert.equal(ex.n, 1);
  for (const h of [hub, createComputeSpaceHub({ dataDir })]) { // 同进程缓存与跨重启读盘两条路径
    const r2 = h.dispatchEffectWithVerdict(mk({ v: 2 })); assert.equal(r2.ok, false); assert.equal(r2.failedStage, 'idempotency_conflict'); assert.equal(r2.committed, false); assert.equal(ex.n, 1);
  }
  fs.unlinkSync(ledger);
  const r3 = hub.dispatchEffectWithVerdict(mk({ v: 1 })); assert.equal(r3.ok, true); assert.equal(r3.committed, true); assert.equal(ex.n, 1); // 同参恢复复用已持久化 output，不重复副作用
  assert.equal(loadClosureLedger(ledger).closed.filter((x) => x.id === 'e-a10').length, 1);
});

test('A11 崩溃遗留死锁安全回收：死 PID 租约、无 PID 超时租约、真实强杀子进程留下的租约都在 BEGIN IMMEDIATE 内原子接管，绝不永久 LOCK_BUSY', async () => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid; // 已退出子进程的 PID：必然已死
  const mk = (dataDir, id, ex) => ({ effectId: id, action: 'write', payload: {}, claims: goodClaims, world, dataDir, executor: ex.run });
  { const d = tmp(); seedLease(d, { owner: 'dead-owner', pid: dead, at: Date.now() }); const ex = counter();
    const r = createComputeSpaceHub({ dataDir: d }).dispatchEffectWithVerdict(mk(d, 'e-a11-dead', ex)); assert.equal(r.ok, true); assert.equal(ex.n, 1); assert.equal(leaseRows(d).length, 0); }
  { const d = tmp(); seedLease(d, { owner: 'old-owner', pid: 0, at: Date.now() - 120000 }); const ex = counter(); // 无有效 PID 且超过默认 60000ms：才按超时接管（活 PID 超时不回收见 A14）
    const r = createComputeSpaceHub({ dataDir: d }).dispatchEffectWithVerdict(mk(d, 'e-a11-old', ex)); assert.equal(r.ok, true); assert.equal(ex.n, 1); assert.equal(leaseRows(d).length, 0); }
  { const d = tmp(); seedLease(d, { owner: 'fresh-nopid', pid: 0, at: Date.now() }); const ex = counter(); // 无有效 PID 但未超时：不得接管
    const r = createConvergedRuntime({ dataDir: d, lockWaitMs: 100 }).dispatchEffectWithVerdict(mk(d, 'e-a11-fresh', ex)); assert.equal(r.error, 'LOCK_BUSY'); assert.equal(ex.n, 0); assert.equal(leaseRows(d)[0].owner_id, 'fresh-nopid'); }
  { const d = tmp(); const mark = path.join(d, 'mark.txt'); const hubUrl = new URL('../../cage-app/compute_space_hub.mjs', import.meta.url).href;
    const code = `import fs from 'node:fs'; const { createComputeSpaceHub } = await import(process.env.HUB_URL); const world = { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 };
createComputeSpaceHub({ dataDir: process.env.DATA_DIR }).dispatchEffectWithVerdict({ effectId: 'e-a11-kill', action: 'write', payload: {}, claims: [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }], world, dataDir: process.env.DATA_DIR, executor: () => { fs.writeFileSync(process.env.MARK, 'in'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); return {}; } });`;
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HUB_URL: hubUrl, DATA_DIR: d, MARK: mark }, stdio: 'ignore' });
    for (let i = 0; i < 500 && !fs.existsSync(mark); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fs.existsSync(mark)); assert.equal(leaseRows(d)[0].pid, c.pid); // 租约内真实写入子进程 pid
    const closed = new Promise((r) => c.on('close', r)); c.kill('SIGKILL'); await closed; assert.equal(leaseRows(d).length, 1); // 强杀后残留死租约
    const ex = counter(); const r = createComputeSpaceHub({ dataDir: d }).dispatchEffectWithVerdict(mk(d, 'e-a11-kill', ex));
    assert.equal(r.ok, true); assert.equal(r.committed, true); assert.equal(leaseRows(d).length, 0); }
});

test('A12 不可逆 executor 抛异常或返回 Promise：保留 executing 占位，重试进入对账保护且绝不重跑；可逆路径仍清理占位', () => {
  const req = { action: 'deploy', payload: {}, irreversible: true };
  for (const [name, run] of [['throw', () => { throw new Error('NET_DOWN'); }], ['promise', () => Promise.resolve({ ok: true })]]) {
    const dataDir = tmp(); const store = path.join(dataDir, 'converged_effects.json'); const id = `e-a12-${name}`;
    const args = { effectId: id, action: 'deploy', payload: {}, claims: goodClaims, world, dataDir, executor: run, irreversible: true };
    const r = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict(args); assert.equal(r.ok, false); assert.equal(r.failedStage, 'executor'); assert.equal(r.committed, false);
    const rec = JSON.parse(fs.readFileSync(store, 'utf8'))[id]; assert.equal(rec.status, 'executing'); assert.equal(rec.irreversible, true); assert.equal(rec.requestDigest, sha(req));
    const ex = counter(); const again = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict({ ...args, executor: ex.run });
    assert.equal(again.ok, false); assert.equal(again.failedStage, 'recovery_uncertain_irreversible'); assert.equal(again.error, 'IRREVERSIBLE_EXECUTION_UNCERTAIN_NEED_RECONCILE'); assert.equal(ex.n, 0);
    assert.equal(JSON.parse(fs.readFileSync(store, 'utf8'))[id].status, 'executing'); assert.equal(fs.existsSync(path.join(dataDir, 'closure_ledger.json')), false);
  }
  const d2 = tmp(); const r2 = createComputeSpaceHub({ dataDir: d2 }).dispatchEffectWithVerdict({ effectId: 'e-a12-rev', action: 'w', claims: goodClaims, world, dataDir: d2, executor: () => { throw new Error('x'); } });
  assert.equal(r2.ok, false); assert.equal(fs.existsSync(path.join(d2, 'converged_effects.json')), false); // 可逆：占位已清理
  const d3 = tmp(); const r3 = createComputeSpaceHub({ dataDir: d3 }).dispatchEffectWithVerdict({ effectId: 'e-a12-false', action: 'deploy', claims: goodClaims, world, dataDir: d3, executor: () => ({ ok: false, error: 'NOPE' }), irreversible: true });
  assert.equal(r3.error, 'NOPE'); assert.equal(fs.existsSync(path.join(d3, 'converged_effects.json')), false); // 明确同步 ok:false：未产生副作用，清理占位
});

test('A13 reconciledReceipt 严格验真：裸值/缺 verifiedByHost/错 effectId/错 requestDigest/空 evidenceRef 一律拒收，合法回执才续完', () => {
  const dataDir = tmp(); const store = path.join(dataDir, 'converged_effects.json'); const ex = counter(); const req = { action: 'deploy', payload: {}, irreversible: true };
  fs.writeFileSync(store, JSON.stringify({ 'e-a13': { status: 'executing', effectId: 'e-a13', irreversible: true, requestDigest: sha(req), startedAt: 1 } }));
  const args = { effectId: 'e-a13', action: 'deploy', payload: {}, claims: goodClaims, world, dataDir, executor: ex.run, irreversible: true };
  const good = receiptFor('e-a13', req, { wrote: 'ok' });
  const bads = [{ reconciledOutput: { wrote: 'ok' } }, { reconciledOutput: 'done' }, { reconciledReceipt: { wrote: 'ok' } }, { reconciledReceipt: 'ok' }, { reconciledReceipt: null },
    { reconciledReceipt: { ...good, verifiedByHost: undefined } }, { reconciledReceipt: { ...good, verifiedByHost: 'true' } }, { reconciledReceipt: { ...good, verifiedByHost: false } },
    { reconciledReceipt: { ...good, effectId: 'e-other' } }, { reconciledReceipt: { ...good, requestDigest: sha({ ...req, payload: { v: 2 } }) } }, { reconciledReceipt: { ...good, requestDigest: undefined } },
    { reconciledReceipt: { ...good, evidenceRef: '' } }, { reconciledReceipt: { ...good, evidenceRef: '  ' } }, { reconciledReceipt: { ...good, evidenceRef: undefined } }, { reconciledReceipt: { ...good, output: undefined } }];
  for (const extra of bads) {
    const r = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict({ ...args, ...extra });
    assert.equal(r.ok, false, JSON.stringify(extra)); assert.equal(r.failedStage, 'reconcile_receipt_invalid'); assert.equal(r.error, 'INVALID_RECONCILE_RECEIPT'); assert.equal(r.committed, false);
    assert.equal(JSON.parse(fs.readFileSync(store, 'utf8'))['e-a13'].status, 'executing');
  }
  assert.equal(ex.n, 0); assert.equal(fs.existsSync(path.join(dataDir, 'closure_ledger.json')), false);
  const ok = createComputeSpaceHub({ dataDir }).dispatchEffectWithVerdict({ ...args, reconciledReceipt: good });
  assert.equal(ok.ok, true); assert.equal(ok.committed, true); assert.equal(ex.n, 0); assert.equal(JSON.parse(fs.readFileSync(store, 'utf8'))['e-a13'].status, 'committed');
});

test('A14 活进程长耗时不误抢：活 PID + 极旧 at 的租约即使远超 staleLockMs 也绝不回收，短超时后 LOCK_BUSY 且原租约毫发无损', () => {
  const d = tmp(); seedLease(d, { owner: 'live-owner-uuid', pid: process.pid, at: Date.now() - 3600000 }); const before = leaseRows(d); const ex = counter();
  const rt = createConvergedRuntime({ dataDir: d, staleLockMs: 50, lockWaitMs: 150 });
  const r = rt.dispatchEffectWithVerdict({ effectId: 'e-a14', action: 'write', payload: {}, claims: goodClaims, world, dataDir: d, executor: ex.run });
  assert.equal(r.ok, false); assert.equal(r.failedStage, 'idempotency_store'); assert.equal(r.error, 'LOCK_BUSY'); assert.equal(r.committed, false); assert.equal(ex.n, 0);
  assert.deepEqual(leaseRows(d), before); assert.equal(leaseRows(d)[0].owner_id, 'live-owner-uuid'); // 活租约原样保留
  assert.equal(fs.existsSync(path.join(d, 'converged_effects.json')), false);
});

test('A15 锁所有权防误删：持锁期间租约被他人替换为新 owner_id，退出 finally 的 DELETE ... WHERE owner_id=? 绝不删除别人的新租约；正常路径租约写入 owner_id 并被释放', () => {
  const d = tmp(); let mine = null;
  const rt = createConvergedRuntime({ dataDir: d });
  const r = rt.dispatchEffectWithVerdict({ effectId: 'e-a15', action: 'write', payload: {}, claims: goodClaims, world, dataDir: d, executor: () => { mine = leaseRows(d)[0]; withDb(d, (db) => db.prepare("UPDATE lock_lease SET owner_id='other-owner-uuid' WHERE slot='main'").run()); return { wrote: 'x' }; } });
  assert.equal(r.ok, true); assert.equal(typeof mine.owner_id, 'string'); assert.ok(mine.owner_id.length >= 32); assert.equal(mine.pid, process.pid); assert.notEqual(mine.owner_id, 'other-owner-uuid');
  assert.equal(leaseRows(d).length, 1); assert.equal(leaseRows(d)[0].owner_id, 'other-owner-uuid'); // 他人新租约毫发无损
  const d2 = tmp(); const r2 = createConvergedRuntime({ dataDir: d2 }).dispatchEffectWithVerdict({ effectId: 'e-a15b', action: 'write', payload: {}, claims: goodClaims, world, dataDir: d2, executor: counter().run });
  assert.equal(r2.ok, true); assert.equal(leaseRows(d2).length, 0); // 自己的租约仍正常释放
});

test('A16 多进程并发所有权交替：4 个子进程各 6 轮抢同一 lock_lease，临界区内无任何重叠、计数不丢、释放后租约为空', async () => {
  const d = tmp(); const log = path.join(d, 'cs.log'); const planUrl = new URL('../../cage-app/compute_space_plan.mjs', import.meta.url).href; const N = 4; const ROUNDS = 6;
  const code = `import fs from 'node:fs'; const { createConvergedRuntime } = await import(process.env.PLAN_URL); const world = { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 };
const rt = createConvergedRuntime({ dataDir: process.env.DATA_DIR, lockWaitMs: 60000 }); let ok = 0;
for (let i = 0; i < ${ROUNDS}; i += 1) { const id = process.env.WID + '-' + i; const r = rt.dispatchEffectWithVerdict({ effectId: id, action: 'write', payload: { i }, claims: [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }], world, dataDir: process.env.DATA_DIR, executor: () => { fs.appendFileSync(process.env.LOG, 'S ' + id + '\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15); fs.appendFileSync(process.env.LOG, 'E ' + id + '\\n'); return { id }; } }); if (r.ok === true) ok += 1; }
process.stdout.write(JSON.stringify({ ok }));`;
  const run = (wid) => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, PLAN_URL: planUrl, DATA_DIR: d, LOG: log, WID: `w${wid}` }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; let err = '';
    c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { err += x; });
    c.on('error', reject); c.on('close', (n) => (n === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exit ${n}: ${err}`))));
  });
  const res = await Promise.all(Array.from({ length: N }, (_, i) => run(i)));
  assert.deepEqual(res.map((x) => x.ok), Array(N).fill(ROUNDS)); // 无一 LOCK_BUSY / 失败
  const lines = fs.readFileSync(log, 'utf8').match(/^[SE] \S+/gm); assert.equal(lines.length, N * ROUNDS * 2);
  let open = null; const owners = []; for (const ln of lines) { const tag = ln.slice(0, 1); const id = ln.slice(2); if (tag === 'S') { assert.equal(open, null, `临界区重叠: ${id} 进入时 ${open} 仍在内`); open = id; owners.push(id.slice(0, 2)); } else { assert.equal(open, id); open = null; } }
  assert.equal(open, null); assert.ok(new Set(owners).size > 1); assert.ok(owners.some((w, i) => i > 0 && w !== owners[i - 1])); // 所有权在不同进程间真实交替
  const table = JSON.parse(fs.readFileSync(path.join(d, 'converged_effects.json'), 'utf8')); assert.equal(Object.keys(table).length, N * ROUNDS); // 无丢写
  assert.equal(leaseRows(d).length, 0);
});

test('A17 释放失败自愈：写锁竞争使首次释放失败 -> 记可观测故障；同进程不重启再次请求经 pendingReleaseOwners 在 BEGIN IMMEDIATE 内原子接管；期间被他人持有绝不误删', () => {
  const run = (rt, d, id) => rt.dispatchEffectWithVerdict({ effectId: id, action: 'write', payload: { id }, claims: goodClaims, world, dataDir: d, executor: counter().run });
  const blockDelete = (d) => withDb(d, (db) => db.exec("CREATE TRIGGER IF NOT EXISTS t_block BEFORE DELETE ON lock_lease BEGIN SELECT RAISE(ABORT, 'database is locked (simulated write contention)'); END"));
  const unblock = (d) => withDb(d, (db) => db.exec('DROP TRIGGER IF EXISTS t_block'));
  // a) 释放失败 -> 可观测故障，租约残留
  const d = tmp(); const rt = createConvergedRuntime({ dataDir: d, lockWaitMs: 400 }); resetFaults(); blockDelete(d);
  assert.equal(run(rt, d, 'e-a17-1').ok, true); // 业务本身成功
  const f = faultSnapshot().bySite['compute_space_plan.unlock']; assert.ok(f && f.count >= 1); assert.match(f.lastMessage, /database is locked/);
  const orphan = leaseRows(d); assert.equal(orphan.length, 1); assert.equal(orphan[0].pid, process.pid);
  // b) 活进程不重启：写锁竞争消失后再次请求，原子接管孤儿租约并正常释放
  unblock(d); const r2 = run(rt, d, 'e-a17-2'); assert.equal(r2.ok, true, JSON.stringify(r2)); assert.equal(leaseRows(d).length, 0);
  assert.equal(run(rt, d, 'e-a17-3').ok, true); // 登记已清除，后续正常
  // c) 孤儿已被他人(同 pid 的另一 owner)替换：绝不误删、绝不接管
  const d3 = tmp(); const rt3 = createConvergedRuntime({ dataDir: d3, lockWaitMs: 300 }); blockDelete(d3); assert.equal(run(rt3, d3, 'e-a17-4').ok, true); unblock(d3);
  withDb(d3, (db) => db.prepare("UPDATE lock_lease SET owner_id='live-other-owner' WHERE slot='main'").run());
  const r5 = run(rt3, d3, 'e-a17-5'); assert.equal(r5.ok, false); assert.match(r5.error, /LOCK_BUSY/);
  assert.equal(leaseRows(d3).length, 1); assert.equal(leaseRows(d3)[0].owner_id, 'live-other-owner');
  // 另一个全新 runtime/dbPath 的残留不在本进程登记中：同样不接管
  const d4 = tmp(); seedLease(d4, { owner: 'foreign', pid: process.pid, at: Date.now() });
  const r6 = createConvergedRuntime({ dataDir: d4, lockWaitMs: 300 }); assert.equal(run(r6, d4, 'e-a17-6').ok, false); assert.equal(leaseRows(d4)[0].owner_id, 'foreign');
});

test('A18 跨实例自愈：实例 A 释放失败后废弃，同进程新建实例 B 经模块级 pendingRelease 原子接管；未登记的同 PID 真实活锁仍报 LOCK_BUSY 不误抢', () => {
  const run = (rt, d, id) => rt.dispatchEffectWithVerdict({ effectId: id, action: 'write', payload: { id }, claims: goodClaims, world, dataDir: d, executor: counter().run });
  const blockDelete = (d) => withDb(d, (db) => db.exec("CREATE TRIGGER IF NOT EXISTS t_block BEFORE DELETE ON lock_lease BEGIN SELECT RAISE(ABORT, 'database is locked (simulated write contention)'); END"));
  const unblock = (d) => withDb(d, (db) => db.exec('DROP TRIGGER IF EXISTS t_block'));
  // a) 实例 A 释放失败后被废弃(不再引用)；同进程新建实例 B 接管孤儿租约
  const d = tmp(); let a = createConvergedRuntime({ dataDir: d, lockWaitMs: 400 }); blockDelete(d);
  assert.equal(run(a, d, 'e-a18-1').ok, true); a = null;
  const orphan = leaseRows(d); assert.equal(orphan.length, 1); assert.equal(orphan[0].pid, process.pid);
  unblock(d); const b = createConvergedRuntime({ dataDir: d, lockWaitMs: 400 });
  const rb = run(b, d, 'e-a18-2'); assert.equal(rb.ok, true, JSON.stringify(rb)); assert.equal(leaseRows(d).length, 0);
  assert.equal(run(b, d, 'e-a18-3').ok, true);
  // b) 未登记的同 PID 真实活锁：实例 B 不误抢，仍 LOCK_BUSY，租约原样保留
  const d2 = tmp(); seedLease(d2, { owner: 'live-unregistered', pid: process.pid, at: Date.now() });
  const rc = run(createConvergedRuntime({ dataDir: d2, lockWaitMs: 300 }), d2, 'e-a18-4'); assert.equal(rc.ok, false); assert.match(rc.error, /LOCK_BUSY/);
  assert.equal(leaseRows(d2).length, 1); assert.equal(leaseRows(d2)[0].owner_id, 'live-unregistered');
  // c) 登记过的孤儿被他人(同 PID 另一 owner)替换：实例 B 不接管、不误删
  const d3 = tmp(); const a3 = createConvergedRuntime({ dataDir: d3, lockWaitMs: 300 }); blockDelete(d3); assert.equal(run(a3, d3, 'e-a18-5').ok, true); unblock(d3);
  withDb(d3, (db) => db.prepare("UPDATE lock_lease SET owner_id='live-other-owner' WHERE slot='main'").run());
  const rd = run(createConvergedRuntime({ dataDir: d3, lockWaitMs: 300 }), d3, 'e-a18-6'); assert.equal(rd.ok, false); assert.match(rd.error, /LOCK_BUSY/);
  assert.equal(leaseRows(d3)[0].owner_id, 'live-other-owner');
});
