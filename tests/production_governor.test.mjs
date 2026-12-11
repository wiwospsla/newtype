// tests/production_governor.test.mjs — 环形缓冲回绕保序 + 舱壁 active 永不为负
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRing, createProductionGovernor } from '../cage-app/production_governor.mjs';

test('createRing 回绕后 values() 按写入时间顺序返回', () => {
  const r = createRing(3);
  for (let i = 1; i <= 5; i++) r.push(i);
  assert.deepEqual(r.values(), [3, 4, 5]);
  r.push(6); assert.deepEqual(r.values(), [4, 5, 6]);
  const r2 = createRing(4); r2.push(1); r2.push(2); assert.deepEqual(r2.values(), [1, 2]);
});

test('舱壁：过期扫除与 release 之后 active 永不为负', async () => {
  const g = createProductionGovernor();
  const a = g.acquireBulkhead('b', 2, { ttlMs: 1 });
  await new Promise((r) => setTimeout(r, 5));
  g.acquireBulkhead('b', 2); // 触发 sweep，过期槽位被扣减
  assert.equal(a.release(), false); // 槽位已被过期扫除，release 不得再扣一次
  const s = g.snapshot().bulkhead.buckets.b;
  assert.ok(s.active >= 0, `active=${s.active}`);
  assert.equal(s.active, 1);
});
