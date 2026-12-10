// tests/ab_loop.test.mjs — A/B 双环境：决策落盘 → B 层复盘 → A 层选策略；CRLF 账本不残留 \r（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDecisionA, selectPolicyA, runReviewB, DECISIONS_FILE, SNAPSHOT_FILE } from '../core/ab_loop.mjs';

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `abloop-${n}-`));
const ROWS = [
  { bucket: 'b', chainId: 'c1', success: true, reward: 1 },
  { bucket: 'b', chainId: 'c1', success: true, reward: 1 },
  { bucket: 'b', chainId: 'c2', success: false, reward: 0 },
];
const NOW = Date.parse('2030-01-01T00:00:00Z');

test('① 无快照时 selectPolicyA 返回 NO_SNAPSHOT，不抛错', () => {
  const r = selectPolicyA(tmp('empty'), { bucket: 'b' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'NO_SNAPSHOT');
});

test('② 记录决策 → runReviewB(force) 产出快照 → selectPolicyA 按分排序，高均值链在前', () => {
  const dir = tmp('flow');
  for (const r of ROWS) recordDecisionA(dir, r);
  const rev = runReviewB(dir, { now: NOW, force: true });
  assert.equal(rev.ran, true);
  assert.ok(fs.existsSync(path.join(dir, SNAPSHOT_FILE)));
  const sel = selectPolicyA(dir, { bucket: 'b', k: 2 });
  assert.equal(sel.ok, true);
  assert.equal(sel.ranking[0].id, 'c1');
});

test('③ 账本改成 Windows CRLF 行尾后，复盘结果与 LF 逐字段相同（回归：split("\\n") 残留 \\r）', () => {
  const lf = tmp('lf'); const crlf = tmp('crlf');
  for (const r of ROWS) { recordDecisionA(lf, r); recordDecisionA(crlf, r); }
  const f = path.join(crlf, DECISIONS_FILE);
  const txt = fs.readFileSync(f, 'utf8');
  assert.ok(!txt.includes('\r'), '夹具自检：原账本是纯 LF');
  fs.writeFileSync(f, txt.replace(/\n/g, '\r\n'), 'utf8');
  assert.ok(fs.readFileSync(f, 'utf8').includes('\r\n'), '夹具自检：已改成 CRLF');
  const a = runReviewB(lf, { now: NOW, force: true }).snapshot;
  const b = runReviewB(crlf, { now: NOW, force: true }).snapshot;
  assert.equal(b.rowCount, ROWS.length, 'CRLF 账本一行都不能丢');
  assert.deepEqual({ ...b, decisionsBytes: 0 }, { ...a, decisionsBytes: 0 }); // 字节数随行尾合法不同
});

test('④ 账本含坏行与空行：坏行被跳过，好行照常统计', () => {
  const dir = tmp('bad');
  fs.writeFileSync(path.join(dir, DECISIONS_FILE), `${JSON.stringify(ROWS[0])}\r\n{坏行\r\n\r\n${JSON.stringify(ROWS[1])}\r\n`, 'utf8');
  const rev = runReviewB(dir, { now: NOW, force: true });
  assert.equal(rev.snapshot.rowCount, 2);
});
