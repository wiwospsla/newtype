import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv2-m0-'));

test('M0-1 世界无损叠层（OpenUSD 风格）+ 自由度不拍扁 + 纯函数确定性', async () => {
  const { createWorld, addLayer, removeLayer, composeWorld } = await import('../kernel/world.mjs');
  const w0 = createWorld({ projectId: 'proj-alpha', subjectId: 'user-1' });
  const w1 = addLayer(w0, { layerId: 'L-intent', kind: 'intent', entities: { goal: { text: 'offline ledger' } } });
  const w2 = addLayer(w1, { layerId: 'L-hypo', kind: 'hypothesis', entities: { goal: { text: 'cloud sync' } } });
  const composed = composeWorld(w2);
  assert.equal(composed.layers.length, 2, '两层必须同时保留，不可覆盖原层');
  assert.equal(composed.entitiesByLayer['L-intent'].goal.text, 'offline ledger');
  const wRemoved = removeLayer(w2, 'L-hypo');
  assert.equal(composeWorld(wRemoved).layers.length, 1, '无损摘除假设层后原意图层完好');
  assert.equal(w0.layers.length, 0, '原世界不可变');
});

test('M0-2 双向 Lens（GetPut / PutGet / Frame）+ 写域越权与错域拦截', async () => {
  const { createWorld, addLayer } = await import('../kernel/world.mjs');
  const { lensGet, lensPut } = await import('../kernel/lens.mjs');
  let w = createWorld({ projectId: 'proj-lens', subjectId: 'sub-A' });
  w = addLayer(w, { layerId: 'L1', kind: 'fact', entities: { a: 1, b: 2, secret: 99 } });
  const coord = { projectId: 'proj-lens', subjectId: 'sub-A', layerId: 'L1', expectedRevision: w.revision, allowedKeys: ['a', 'b'] };
  const v = lensGet(w, coord);
  assert.deepEqual(v, { a: 1, b: 2 }, 'lensGet 只能投影授权写域');
  const gp = lensPut(w, coord, v);
  assert.equal(gp.ok, true);
  assert.equal(gp.nextWorld.revision, w.revision, 'GetPut 空写不得递增 revision');
  const p2 = lensPut(w, coord, { a: 10, b: 2 });
  assert.equal(p2.ok, true);
  assert.deepEqual(lensGet(p2.nextWorld, { ...coord, expectedRevision: p2.nextWorld.revision }), { a: 10, b: 2 }, 'PutGet 必须成立');
  assert.equal(p2.nextWorld.layers[0].entities.secret, 99, 'Frame：写域外字段必须逐字节不变');
  const badDomain = lensPut(w, coord, { a: 1, secret: 0 });
  assert.equal(badDomain.ok, false);
  assert.equal(badDomain.code, 'WRITE_DOMAIN_VIOLATION');
  const badSub = lensPut(w, { ...coord, subjectId: 'sub-B' }, { a: 3 });
  assert.equal(badSub.ok, false);
  assert.equal(badSub.code, 'WRONG_SCOPE');
});

test('M0-3 契约驱动 Scheduler：按 {reads, writes, dimension} 自动拓扑 + 环路检测，零硬编码链', async () => {
  const { scheduleOperators } = await import('../kernel/scheduler.mjs');
  const ops = [
    { id: 'op-C', dimension: 'C', reads: ['raw_fact'], writes: ['verified_fact'], run: () => ({ verified_fact: true }) },
    { id: 'op-P', dimension: 'P', reads: ['verified_fact'], writes: ['proposal'], run: () => ({ proposal: 'go' }) },
    { id: 'op-S', dimension: 'S', reads: [], writes: ['raw_fact'], run: () => ({ raw_fact: 1 }) },
  ];
  const plan = scheduleOperators(ops);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.order.map((x) => x.id), ['op-S', 'op-C', 'op-P'], '应按读写契约自动拓扑而非注册顺序');
  const cyc = scheduleOperators([
    { id: 'x', dimension: 'S', reads: ['b'], writes: ['a'], run: () => ({}) },
    { id: 'y', dimension: 'C', reads: ['a'], writes: ['b'], run: () => ({}) },
  ]);
  assert.equal(cyc.ok, false);
  assert.equal(cyc.code, 'CYCLE_DETECTED');
});

test('M0-4 SQLite WAL 唯一 Commit + 双并发 CAS + 幂等防重放 + E/T 共源双账守恒', async () => {
  const { openJournal, queryEulerField, queryLagrangeTrajectory } = await import('../kernel/journal.mjs');
  const { commitProposal } = await import('../kernel/commit.mjs');
  const { digestAction, createPermitAuthority } = await import('../kernel/capability.mjs');
  const auth = createPermitAuthority({ secret: 'm0-4-secret' });
  const opts = { verifyPermit: auth.verifyPermit };
  const signed = (p) => ({
    ...p, gatePermit: auth.signPermit({ projectId: p.projectId, receiptId: p.receiptId, actionDigest: digestAction(p) }),
  });
  const d = mkDir();
  const dbPath = path.join(d, 'world.sqlite');
  const journal = openJournal(dbPath);
  try {
    const c1 = commitProposal(journal, signed({
      projectId: 'proj-1', subjectId: 'sub-1', coord: 'zone:save',
      expectedRevision: 0, receiptId: 'rcpt-001', patch: { k: 'v1' },
    }), opts);
    assert.equal(c1.ok, true);
    assert.equal(c1.revision, 1);

    // 重复提交同一 receiptId：幂等且世界只变一次
    const replay = commitProposal(journal, signed({
      projectId: 'proj-1', subjectId: 'sub-1', coord: 'zone:save',
      expectedRevision: 1, receiptId: 'rcpt-001', patch: { k: 'v1' },
    }), opts);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'REPLAYED_RECEIPT');

    // 双并发 CAS：同一 expectedRevision=1 的两个不同提交，仅第一个成功，第二个 STALE_REVISION_CAS
    const a = commitProposal(journal, signed({
      projectId: 'proj-1', subjectId: 'sub-1', coord: 'zone:save',
      expectedRevision: 1, receiptId: 'rcpt-002a', patch: { k: 'v2a' },
    }), opts);
    const b = commitProposal(journal, signed({
      projectId: 'proj-1', subjectId: 'sub-1', coord: 'zone:save',
      expectedRevision: 1, receiptId: 'rcpt-002b', patch: { k: 'v2b' },
    }), opts);
    assert.equal(a.ok, true);
    assert.equal(b.ok, false);
    assert.equal(b.code, 'STALE_REVISION_CAS');

    // 无签名许可（含旧 gateAllow 后门）时零提交：GATE_PERMIT_REQUIRED
    const denied = commitProposal(journal, {
      projectId: 'proj-1', subjectId: 'sub-1', coord: 'zone:save',
      expectedRevision: 2, receiptId: 'rcpt-003',
      gateAllow: true, patch: { k: 'bad' },
    }, opts);
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'GATE_PERMIT_REQUIRED');

    // E/T 共源双账守恒：∑E(x) === ∑T(a) === 已提交事件数 N(2)
    const euler = queryEulerField(journal, 'proj-1');
    const lagrange = queryLagrangeTrajectory(journal, 'proj-1');
    assert.equal(euler.totalEvents, 2);
    assert.equal(lagrange.totalSteps, 2);
    assert.equal(euler.totalEvents, lagrange.totalSteps, 'E/T 双账必须严格同源守恒');
  } finally {
    journal.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M0-5 真实跨进程重启持久恢复（绝不 mkdtempSync->rmSync 销毁世界！）', () => {
  const d = mkDir();
  const dbPath = path.join(d, 'persist.sqlite');
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { openJournal } from 'file:///${ROOT.replace(/\\/g, '/')}/kernel/journal.mjs';
      import { commitProposal, permitFor } from 'file:///${ROOT.replace(/\\/g, '/')}/kernel/commit.mjs';
      const j = openJournal(${JSON.stringify(dbPath)});
      const base = {
        projectId: 'p-restart', subjectId: 'u1', coord: 'c1',
        expectedRevision: 0, receiptId: 'r-restart-1', patch: { step: 'done' },
      };
      const r = commitProposal(j, { ...base, gatePermit: permitFor(base, 'm0-5-secret') }, { permitSecret: 'm0-5-secret' });
      if (!r.ok) process.exit(2);
      j.close();
    `], { stdio: 'inherit' });

    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { openJournal, loadProjectState } from 'file:///${ROOT.replace(/\\/g, '/')}/kernel/journal.mjs';
      const j = openJournal(${JSON.stringify(dbPath)});
      const st = loadProjectState(j, 'p-restart');
      console.log(JSON.stringify(st));
      j.close();
    `], { encoding: 'utf8' });
    const state = JSON.parse(out.trim());
    assert.equal(state.revision, 1);
    assert.equal(state.state.step, 'done');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('M0-R1 Lens 部分视图写入严格满足 PutGet，写域外 secret 不变', async () => {
  const { createWorld, addLayer } = await import('../kernel/world.mjs');
  const { lensGet, lensPut } = await import('../kernel/lens.mjs');
  let w = createWorld({ projectId: 'p-put', subjectId: 's' });
  w = addLayer(w, { layerId: 'L1', kind: 'fact', entities: { a: 1, b: 2, secret: 99 } });
  const coord = { projectId: 'p-put', subjectId: 's', layerId: 'L1', expectedRevision: w.revision, allowedKeys: ['a', 'b'] };
  for (const V of [{ a: 10 }, { b: { x: 1 } }, {}, { a: 5, b: 6 }]) {
    const r = lensPut(w, coord, V);
    assert.equal(r.ok, true);
    assert.deepEqual(lensGet(r.nextWorld, { ...coord, expectedRevision: r.nextWorld.revision }), V);
    assert.equal(JSON.stringify(r.nextWorld.layers[0].entities.secret), '99');
  }
});

test('M0-R2 双独立连接并发竞争同一 expectedRevision：1 成功、1 STALE_REVISION_CAS、零 locked', async () => {
  const { openJournal } = await import('../kernel/journal.mjs');
  const { commitProposal } = await import('../kernel/commit.mjs');
  const db = path.join(mkDir(), 'race.db');
  openJournal(db).close();
  const worker = `
    const { openJournal } = await import(${JSON.stringify(new URL('../kernel/journal.mjs', import.meta.url).href)});
    const { commitProposal, permitFor } = await import(${JSON.stringify(new URL('../kernel/commit.mjs', import.meta.url).href)});
    const j = openJournal(process.argv[1]);
    const id = process.argv[2];
    let out;
    try {
      const base = { projectId: 'p', subjectId: id, coord: 'c', receiptId: 'r-' + id, expectedRevision: 0, patch: { k: id } };
      out = commitProposal(j, { ...base, gatePermit: permitFor(base, 'm0-r2-secret') }, { permitSecret: 'm0-r2-secret' });
    }
    catch (e) { out = { threw: String(e.message) }; }
    j.close();
    console.log(JSON.stringify(out));`;
  const { spawn } = await import('node:child_process');
  const run = (id) => new Promise((res) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', worker, db, id], { stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', () => res(JSON.parse(o.trim().split('\n').pop())));
  });
  const results = await Promise.all([run('A'), run('B')]);
  assert.ok(!results.some((r) => r.threw), JSON.stringify(results));
  assert.equal(results.filter((r) => r.ok && r.revision === 1).length, 1);
  assert.equal(results.filter((r) => !r.ok && r.code === 'STALE_REVISION_CAS').length, 1);
  void commitProposal;
});
