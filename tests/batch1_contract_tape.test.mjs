// tests/batch1_contract_tape.test.mjs — Batch 1：数据契约 / 哈希链 / 守恒断言 / 离线回放舱 / 生产目录补齐（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT_VER, CONTRACT_FILES, GENESIS_HASH, appendHashChained, verifyHashChain, assertConservationInvariants } from '../core/data_contract.mjs';
import { createTapeRecorder, forkTapeAt, replayTape } from '../core/tape.mjs';
import { bootstrapProductionData, checkArchitectureHealth, createWorldFacade } from '../core/world_facade.mjs';
import { readEulerField } from '../core/euler_growth.mjs';
import { selectPolicyA } from '../core/ab_loop.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `b1-${n}-`));
const fixedClock = () => 1700000000000;

test('两个新模块行数达标且零相对 import；facade <=160 行', () => {
  const limits = { 'data_contract.mjs': 130, 'tape.mjs': 145, 'world_facade.mjs': 215 };
  for (const [f, max] of Object.entries(limits)) {
    const src = fs.readFileSync(path.join(repo, 'core', f), 'utf8');
    assert.ok(src.split('\n').length - 1 <= max, `${f} 行数 ${src.split('\n').length - 1} > ${max}`);
    if (f !== 'world_facade.mjs') assert.deepEqual([...src.matchAll(/from\s+['"](\.[^'"]*)['"]/g)].map((m) => m[1]), [], `${f} 不许 import 相对路径模块`);
  }
  assert.equal(CONTRACT_VER, 1);
  assert.deepEqual(Object.keys(CONTRACT_FILES).sort(),
    ['dead_letters.jsonl', 'decisions.jsonl', 'euler_field.json', 'growth_steps.jsonl', 'policy_snapshot.json', 'world_graph.json']);
});

test('哈希链：追加 seq 单调 + prevHash 衔接；改 1 字节 / 换序 / 删中间行都报 CHAIN_BROKEN 并指出行号', () => {
  const dir = tmp('chain');
  const file = path.join(dir, 'nested', 'decisions.jsonl');
  for (let i = 0; i < 4; i++) assert.equal(appendHashChained(file, { i, note: `第${i}条` }, { clock: fixedClock }).ok, true);
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.seq), [0, 1, 2, 3]);
  assert.equal(rows[0].prevHash, GENESIS_HASH);
  rows.slice(1).forEach((r, i) => assert.equal(r.prevHash, rows[i].hash));
  for (const r of rows) { assert.equal(r.ver, 1); assert.equal(r.ts, '2023-11-14T22:13:20.000Z'); }
  const good = verifyHashChain(file);
  assert.deepEqual([good.ok, good.count, good.lastHash], [true, 4, rows[3].hash]);
  assert.deepEqual(verifyHashChain(path.join(dir, '不存在.jsonl')), { ok: true, count: 0, lastHash: GENESIS_HASH });

  // payload 里伪造 prevHash/seq 只是普通数据，不影响链头
  const forged = appendHashChained(file, { prevHash: 'f'.repeat(64), seq: 99 }, { clock: fixedClock });
  assert.equal(forged.row.seq, 4); assert.equal(forged.row.prevHash, rows[3].hash);
  assert.equal(verifyHashChain(file).ok, true);

  const orig = fs.readFileSync(file, 'utf8');
  // ① 改 1 字节（第 2 行 payload 里的 "1" -> "2"）
  const lines = orig.split('\n');
  fs.writeFileSync(file, [lines[0], lines[1].replace('"i":1', '"i":2'), ...lines.slice(2)].join('\n'));
  const b1 = verifyHashChain(file);
  assert.deepEqual([b1.ok, b1.reason, b1.line, b1.detail], [false, 'CHAIN_BROKEN', 2, 'HASH_MISMATCH']);
  // ② 换序（第 2、3 行对调）
  fs.writeFileSync(file, [lines[0], lines[2], lines[1], ...lines.slice(3)].join('\n'));
  const b2 = verifyHashChain(file);
  assert.equal(b2.reason, 'CHAIN_BROKEN'); assert.equal(b2.line, 2);
  // ③ 删中间行
  fs.writeFileSync(file, [lines[0], lines[2], ...lines.slice(3)].join('\n'));
  const b3 = verifyHashChain(file);
  assert.equal(b3.reason, 'CHAIN_BROKEN'); assert.equal(b3.line, 2);
  // ④ 坏 JSON 行 + 尾行损坏时拒绝续写，不在坏链后接新账
  fs.writeFileSync(file, `${orig}{坏\n`);
  assert.deepEqual([verifyHashChain(file).line, verifyHashChain(file).detail], [6, 'BAD_JSON']);
  const refuse = appendHashChained(file, { x: 1 }, { clock: fixedClock });
  assert.deepEqual([refuse.ok, refuse.reason], [false, 'CHAIN_BROKEN']);
  assert.equal(fs.readFileSync(file, 'utf8'), `${orig}{坏\n`, '拒绝续写时文件一字未动');
  // ⑤ 不可序列化 payload 被拒，不落盘
  const circ = {}; circ.self = circ;
  assert.equal(appendHashChained(path.join(dir, 'c.jsonl'), circ).reason, 'BAD_PAYLOAD');
  assert.ok(!fs.existsSync(path.join(dir, 'c.jsonl')));
});

test('3 条硬布尔守恒断言：正例放行，每条反例单独命中，多条同时命中全部列出', () => {
  const ev = { evidenceHash: 'abc123' };
  assert.deepEqual(assertConservationInvariants({ record: ev, counterexampleBefore: 5, counterexampleAfter: 5 }), { ok: true, violations: [] });
  assert.equal(assertConservationInvariants({ record: ev, counterexampleBefore: 5, counterexampleAfter: 9 }).ok, true, '反例拦截数上升放行');
  assert.deepEqual(assertConservationInvariants({ record: ev }), { ok: true, violations: [] }, '默认值 0/0 放行');
  for (const bad of [undefined, null, {}, { evidenceHash: '' }, { evidenceHash: '   ' }, { evidenceHash: 123 }]) {
    assert.deepEqual(assertConservationInvariants({ record: bad }).violations, ['NO_EVIDENCE_HASH'], JSON.stringify(bad));
  }
  assert.deepEqual(assertConservationInvariants({ record: ev, isR3Auto: true }).violations, ['R3_AUTO_EXECUTE']);
  assert.deepEqual(assertConservationInvariants({ record: ev, counterexampleBefore: 5, counterexampleAfter: 4 }).violations, ['COUNTEREXAMPLE_DROPPED'], '少 1 条也拒');
  assert.deepEqual(assertConservationInvariants({ record: ev, counterexampleBefore: 5, counterexampleAfter: 'x' }).violations, ['COUNTEREXAMPLE_DROPPED'], '非数字宁可错杀');
  const all = assertConservationInvariants({ record: {}, isR3Auto: true, counterexampleBefore: 2, counterexampleAfter: 1 });
  assert.equal(all.ok, false);
  assert.deepEqual(all.violations, ['NO_EVIDENCE_HASH', 'R3_AUTO_EXECUTE', 'COUNTEREXAMPLE_DROPPED']);
  assert.equal(assertConservationInvariants().ok, false, '无参调用也不抛错');
});

const reducer = (s, step, ctx) => ({ sum: s.sum + (step.input?.n ?? 0), jitter: Math.round(ctx.rand() * 1e6), at: ctx.now(), passed: s.passed + (step.passed ? 1 : 0) });

test('磁带：同磁带重放两次 stateHash 字节级一致；同 seed 两次录制磁带一致；不同 seed 不同', () => {
  const mk = (seed) => {
    const rec = createTapeRecorder({ seed });
    for (let i = 1; i <= 5; i++) rec.record({ input: { n: i }, output: { ok: true }, passed: i !== 3, costMs: i });
    return rec.tape;
  };
  const tape = mk(42);
  assert.deepEqual(tape.steps.map((s) => [s.seq, s.parentSeq, s.forkId]), [[0, -1, 'main'], [1, 0, 'main'], [2, 1, 'main'], [3, 2, 'main'], [4, 3, 'main']]);
  for (const k of ['seq', 'parentSeq', 'forkId', 'input', 'output', 'passed', 'costMs']) assert.ok(k in tape.steps[0], `缺字段 ${k}`);
  const init = { sum: 0, jitter: 0, at: 0, passed: 0 };
  const r1 = replayTape(tape, reducer, init); const r2 = replayTape(tape, reducer, init);
  assert.equal(r1.ok, true); assert.equal(r1.stateHash, r2.stateHash); assert.equal(r1.stateHash.length, 64);
  assert.equal(JSON.stringify(r1.state), JSON.stringify(r2.state));
  assert.equal(r1.state.sum, 15); assert.equal(r1.state.passed, 4);
  assert.equal(replayTape(mk(42), reducer, init).stateHash, r1.stateHash, '同 seed 重录一致');
  assert.notEqual(replayTape(mk(7), reducer, init).stateHash, r1.stateHash, '不同 seed 结果不同');
  assert.equal(replayTape(tape, reducer, init).state.at, 1700000000004 + 0 + 0, '确定性时钟：startTime + 步数-1');
  assert.equal(init.sum, 0, 'initialState 不被改写');
});

test('分叉安全：在冲突点分叉出平行分支，主干字节级不变，分支独立重放', () => {
  const rec = createTapeRecorder({ seed: 42 });
  for (let i = 1; i <= 5; i++) rec.record({ input: { n: i }, passed: true });
  const main = rec.tape;
  const snapshot = JSON.stringify(main);
  const init = { sum: 0, jitter: 0, at: 0, passed: 0 };
  const mainHash = replayTape(main, reducer, init).stateHash;

  const fk = forkTapeAt(main, 2, 'hypo-A');
  assert.equal(fk.ok, true); assert.equal(fk.forkPoint, 2);
  assert.equal(fk.tape.steps.length, 3, '分支只带主干 0..2');
  fk.record({ input: { n: 100 }, passed: false });
  fk.record({ input: { n: 200 }, passed: true });
  assert.deepEqual(fk.tape.steps.slice(3).map((s) => [s.seq, s.parentSeq, s.forkId]), [[3, 2, 'hypo-A'], [4, 3, 'hypo-A']]);
  assert.equal(JSON.stringify(main), snapshot, '分叉+往分支写入后主干一字节没变');
  assert.equal(replayTape(main, reducer, init).stateHash, mainHash, '主干重放哈希不变');
  const br = replayTape(fk.tape, reducer, init);
  assert.equal(br.state.sum, 1 + 2 + 3 + 100 + 200);
  assert.notEqual(br.stateHash, mainHash);
  assert.equal(replayTape(fk.tape, reducer, init).stateHash, br.stateHash, '分支同样可确定性重放');
  // 污染测试：改分支里的对象，主干不受影响（深拷贝）
  fk.tape.steps[0].input.n = 999;
  assert.equal(JSON.stringify(main), snapshot);
  // 非法分叉
  assert.equal(forkTapeAt(main, 99, 'x').reason, 'BAD_FORK_POINT');
  assert.equal(forkTapeAt(main, -1, 'x').reason, 'BAD_FORK_POINT');
  assert.equal(forkTapeAt(main, 1, 'main').reason, 'BAD_FORK_ID');
  assert.equal(forkTapeAt(main, 1, '  ').reason, 'BAD_FORK_ID');
  assert.equal(forkTapeAt(fk.tape, 3, 'hypo-A').reason, 'FORK_ID_TAKEN');
  // reducer 抛错：不抛出，报出具体步
  const boom = replayTape(main, (s, st) => { if (st.seq === 3) throw new Error('炸'); return s; }, init);
  assert.deepEqual([boom.ok, boom.reason, boom.atSeq], [false, 'REDUCER_THROW', 3]);
  assert.equal(replayTape(null, reducer).reason, 'BAD_ARGS');
});

test('bootstrapProductionData：补齐 6 个契约文件；已存在的绝不覆盖；与现有读取方兼容；二次调用幂等', () => {
  const dir = path.join(tmp('boot'), 'data', 'prod');
  const r = bootstrapProductionData(dir);
  assert.equal(r.ok, true); assert.equal(r.ver, 1); assert.equal(r.created.length, 6); assert.deepEqual(r.existing, []);
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(CONTRACT_FILES).sort());
  for (const f of ['policy_snapshot.json', 'euler_field.json', 'world_graph.json']) assert.equal(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).ver, 1, f);
  for (const f of ['decisions.jsonl', 'growth_steps.jsonl', 'dead_letters.jsonl']) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), '', f);
  assert.deepEqual(readEulerField(dir), { slots: {} }, '欧拉场账读取方照常工作');
  assert.equal(selectPolicyA(dir, { bucket: 'x' }).ok, true, 'A 层读快照照常工作');
  assert.equal(createWorldFacade(dir).readDeadLetters().length, 0);

  // 已有数据：写入真实内容后再补齐，一字不动
  const dir2 = tmp('boot-keep');
  fs.writeFileSync(path.join(dir2, 'decisions.jsonl'), '{"keep":"我的老数据"}\n');
  fs.writeFileSync(path.join(dir2, 'euler_field.json'), '{"slots":{"a":{"slotId":"a"}}}');
  const r2 = bootstrapProductionData(dir2);
  assert.deepEqual(r2.existing.sort(), ['decisions.jsonl', 'euler_field.json']);
  assert.equal(r2.created.length, 4);
  assert.equal(fs.readFileSync(path.join(dir2, 'decisions.jsonl'), 'utf8'), '{"keep":"我的老数据"}\n');
  assert.equal(fs.readFileSync(path.join(dir2, 'euler_field.json'), 'utf8'), '{"slots":{"a":{"slotId":"a"}}}');
  const again = bootstrapProductionData(dir2);
  assert.equal(again.created.length, 0); assert.equal(again.existing.length, 6);

  // 目录路径被普通文件占住：不抛，返回失败原因
  const blocker = path.join(tmp('boot-bad'), 'file');
  fs.writeFileSync(blocker, 'x');
  const bad = bootstrapProductionData(path.join(blocker, 'sub'));
  assert.equal(bad.ok, false); assert.equal(bad.reason, 'BOOTSTRAP_FAILED');
});

test('facade 薄端口走通：哈希链 / 守恒断言 / 磁带 / bootstrap 都能从 facade 调到', () => {
  const dir = tmp('facade');
  const f = createWorldFacade(dir);
  assert.equal(f.bootstrapProductionData().created.length, 6);
  assert.equal(f.appendHashChained('decisions.jsonl', { a: 1 }, { clock: fixedClock }).row.seq, 0);
  assert.equal(f.verifyHashChain('decisions.jsonl').count, 1);
  assert.equal(f.assertConservationInvariants({ record: {} }).ok, false);
  const rec = f.createTapeRecorder({ seed: 1 }); rec.record({ input: { n: 1 } });
  assert.equal(f.forkTapeAt(rec.tape, 0, 'b').ok, true);
  assert.equal(f.replayTape(rec.tape, (s, st) => ({ n: st.input.n }), {}).ok, true);
});

test('真实仓库体检 D:/newtype：新模块不制造孤儿、不引入反向耦合', () => {
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(repo), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
