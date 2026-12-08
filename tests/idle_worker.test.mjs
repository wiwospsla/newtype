// tests/idle_worker.test.mjs — 后台空闲自转 world_atlas：真推进 ticks / 缺文件不新建 / 坏盘不覆盖 / 人活动立刻让道（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIdleWorker } from '../core/idle_worker.mjs';
import { createWorldAtlas, loadWorldAtlas, saveWorldAtlas, upsertWorldNode, atlasIdleTask } from '../core/living_world_atlas.mjs';

const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `idle-atlas-${n}-`));
const seed = (file) => {
  const a = createWorldAtlas();
  upsertWorldNode(a, 'retail_shop', { id: 'markdown_sale', label: '临期折扣', tags: ['stock_expiry'], sourceTier: 'physical_test', ref: 'r1' });
  upsertWorldNode(a, 'cold_chain', { id: 'cold_hold', label: '冷链延寿', tags: ['stock_expiry'], sourceTier: 'wiki_doc', ref: 'r2' });
  saveWorldAtlas(file, a);
};

test('① atlas_tick 是 R1 任务：空闲时真推进 ticks 并原子写回，涌现新领域落盘', (t) => {
  const dd = mk('adv'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const file = path.join(dd, 'world_atlas.json'); seed(file);
  const task = atlasIdleTask(dd);
  assert.deepEqual([task.id, task.riskLevel], ['atlas_tick', 'R1']);
  const w = createIdleWorker({ minIdleMs: 0, maxStepsPerTick: 1, tasks: [task] });
  const r1 = w.runIdleTick({ now: Date.now() + 1 });
  assert.deepEqual([r1.yielded, r1.ran, r1.errors], [false, ['atlas_tick'], []]);
  assert.equal(loadWorldAtlas(file).ticks, 1);
  w.runIdleTick({ now: Date.now() + 2 });
  const after = loadWorldAtlas(file);
  assert.equal(after.ticks, 2);
  assert.ok(Object.keys(after.worlds).includes('emergent:cold_chain+retail_shop'));
  assert.deepEqual(fs.readdirSync(dd), ['world_atlas.json'], '不留 tmp 残片');
});

test('② 缺文件不新建垃圾；坏盘/空联邦原样保留不被覆盖', (t) => {
  const dd = mk('safe'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const task = atlasIdleTask(dd);
  assert.deepEqual(task.run({ now: 1 }), { skipped: 'NO_FILE' });
  assert.deepEqual(fs.readdirSync(dd), [], '缺文件不许新建');
  const file = path.join(dd, 'world_atlas.json');
  fs.writeFileSync(file, '{坏盘');
  assert.deepEqual(task.run({ now: 2 }), { skipped: 'EMPTY_OR_BAD' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{坏盘', '坏盘留给人处理，不覆盖');
});

test('③ 人一发令立刻让道：不跑、ticks 不动；让道后恢复', (t) => {
  const dd = mk('yield'); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const file = path.join(dd, 'world_atlas.json'); seed(file);
  const w = createIdleWorker({ minIdleMs: 1000, maxStepsPerTick: 1, tasks: [atlasIdleTask(dd)] });
  w.markHumanActive(10_000);
  assert.deepEqual(w.runIdleTick({ now: 10_500 }), { ok: true, yielded: true, reason: 'HUMAN_ACTIVE' });
  assert.equal(loadWorldAtlas(file).ticks, 0);
  assert.deepEqual(w.runIdleTick({ now: 11_000 }).ran, ['atlas_tick']);
  assert.equal(loadWorldAtlas(file).ticks, 1);
});

test('④ 网关真挂接：proxy.mjs 的空闲任务表里有 atlasIdleTask', () => {
  const src = fs.readFileSync(new URL('../cage-app/proxy.mjs', import.meta.url), 'utf8');
  assert.match(src, /^import \{ atlasIdleTask \} from '\.\.\/core\/living_world_atlas\.mjs';$/m);
  assert.match(src, /tasks: \[[^\]]*atlasIdleTask\(dataDir\)/);
});
