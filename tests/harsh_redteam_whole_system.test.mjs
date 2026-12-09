// tests/harsh_redteam_whole_system.test.mjs — 最刻薄全员联合验收：共享活世界 × 灵活监控员 × OaK F/S/O × Lean β1/尖刺 × 18900 网关同频转
// 夹具全在 os.tmpdir()：先真写白模文件到磁盘，再由磁盘实测 actualEntities 对撞白模，绝不搞只读假测试。零 npm 依赖。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registerCoderMicrokernelSources } from '../tools/coder_microkernel_sources.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { getSharedPhysicsWorld, resetSharedPhysicsWorld } from '../core/unified_physics_world.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FACADE = path.join(REPO, 'core', 'world_facade.mjs');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const FACADE_SHA0 = sha(FACADE);
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `redteam-${n}-`));
const list = (x) => (Array.isArray(x) ? x : []);
const TRI = [{ from: 'core', to: 'api' }, { from: 'api', to: 'tests' }, { from: 'tests', to: 'core' }]; // 三角形闭合环路锁链
const BAD = [{ D: 0.3, stateSig: 'a' }, { D: 0.5, stateSig: 'b' }, { D: 0.8, stateSig: 'c' }]; // 剧烈退化：v=-0.3 → REGRESSING
const OKH = [{ D: 0.9, stateSig: 'a' }, { D: 0.4, stateSig: 'b' }]; // 稳步逼近：PROGRESSING

/** 真写白模落地文件（只写 core/api，缺 tests）到 tmp 目录，再从磁盘实测出 actualEntities */
const writeDisk = (dir) => { for (const f of ['core', 'api']) fs.writeFileSync(path.join(dir, `${f}.mjs`), `export const ${f} = 1;\n`); return dir; };
const onDisk = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => ({ id: f.replace(/\.mjs$/, ''), lod: 300 }));
const frame = (dir, history, currentQuota = 8, locks = TRI) => {
  const desired = createDesiredBlueprint({ id: 'rt', goal: '红队', entities: [{ id: 'core' }, { id: 'api' }, { id: 'tests' }], locks });
  const rec = reconcileActualToDesired(desired, { selfLocation: 'rt', actualEntities: onDisk(dir) });
  return { rec, sup: evaluateSupervisorQuota({ history, currentQuota }), desired };
};
/** 真注册微内核（effectBus 记录所有 emitEffects），getB() 每步给当前白模帧 */
const micro = (getB) => {
  const specs = {}; const sent = []; const fn = () => ({});
  registerCoderMicrokernelSources({}, { registerKnowledgeSource: (_b, s) => { specs[s.id] = s; }, emitEffects: (_bus, id, p) => sent.push({ id, p }), effectBus: {}, st: () => ({}), events: [], trace: [], task: '红队', list, miss: () => [], nicheBubble: '', jitFeed: () => ({ count: 0 }), jitFed: new Set(), lastErr: () => '', vsmUnclog: fn, morphNow: fn, closureNow: fn, entrenchNow: fn, bpNow: getB });
  return { specs, sent };
};
const effs = (sent, kind) => sent.filter((s) => s.id === 'blueprint_flow_sensor').flatMap((s) => list(s.p.effects)).filter((e) => e.kind === kind);
const tele = (sent) => effs(sent, 'TELEMETRY').map((e) => e.value);
const injText = (sent) => effs(sent, 'INJECT_STEP').map((e) => e.text);
const findShared = (o) => (o && typeof o === 'object' ? (o.shared?.id === 'default' ? o.shared : Object.values(o).map(findShared).find(Boolean)) : null);
const boot = async (t, tag) => {
  const dd = mk(tag); t.after(() => fs.rmSync(dd, { recursive: true, force: true }));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  return { dd, base: `http://127.0.0.1:${port}` };
};
const hold = (b) => ({ ...b, sup: { ...b.sup, status: 'PROGRESSING', escalateScale: false, v: 0.5 } }); // 热路径：稳步逼近（ok=true）

test('关卡1 共享活世界真一致：微内核写入的 blueprint 被网关读到同一实例，version 同步；20 次重复注册不翻倍', async (t) => {
  resetSharedPhysicsWorld('default');
  const { base } = await boot(t, 'g1'); const dir = writeDisk(mk('g1d')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = getSharedPhysicsWorld('default'); const v0 = world.version;
  const b = frame(dir, BAD); const { specs, sent } = micro(() => b);
  assert.ok(specs.blueprint_flow_sensor.run({}), '微内核真跑出遥测'); assert.ok(tele(sent).length >= 1);
  const vRun = world.version; assert.ok(vRun > v0, `微内核写世界 version 必须递增 ${v0}->${vRun}`); assert.ok(world.entities.has('blueprint'));
  const res = await fetch(`${base}/api/world/field-bridge`); assert.equal(res.status, 200);
  const shared = findShared(await res.json()); assert.ok(shared, '/api/world/field-bridge 必须暴露共享活世界快照');
  assert.ok(shared.entities.some((e) => e.id === 'blueprint'), '网关读到微内核刚写入的 blueprint 实体');
  assert.ok(shared.version >= vRun && shared.version === world.version, `同一实例 version ${shared.version} vs ${world.version}`);
  assert.equal(shared.entityCount, world.entities.size); assert.ok(getSharedPhysicsWorld('default') === world, '同 key 永远同一实例');
  const n0 = world.entities.size; const e0 = world.edges.length; const ver0 = world.version;
  await Promise.all(Array.from({ length: 20 }, async () => { micro(() => b); }));
  assert.equal(world.entities.size, n0, '重复注册 20 次实体数绝不翻倍'); assert.equal(world.edges.length, e0); assert.equal(world.version, ver0, '重复注册不覆盖 version');
  assert.equal([...world.entities.keys()].filter((k) => k === 'blueprint').length, 1);
});

test('关卡2 灵活监控员：[跨刻度跃迁] + 配额动态缩小的整数且 >= qMin', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('g2')); const adv = []; let q = 12;
  for (let i = 0; i < 6; i++) {
    const b = frame(dir, BAD, q); assert.equal(b.sup.escalateScale, true); const { specs, sent } = micro(() => b); const out = specs.blueprint_flow_sensor.run({});
    const inj = effs(sent, 'INJECT_STEP'); assert.equal(inj.length, 1, 'effectBus 真收到 INJECT_STEP'); assert.equal(inj[0].section, 'blueprint_flow_sensor');
    assert.match(inj[0].text, /\[跨刻度跃迁\]/); const m = /建议动作配额=(\d+)\(监控员=(\d+)，跃迁减半\)/.exec(inj[0].text); assert.ok(m, inj[0].text);
    const a = Number(m[1]); assert.ok(Number.isInteger(a) && a >= b.sup.qMin && a >= 1, `配额=${a}`); assert.equal(out.advisedQuota, a); assert.ok(a <= Number(m[2])); adv.push(a); q = b.sup.nextQuota;
  }
  assert.ok(new Set(adv).size > 1 && adv[0] > adv[adv.length - 1], `配额必须动态缩小 ${adv}`); assert.ok(adv.every((x) => x >= 1));
  const strict = evaluateSupervisorQuota({ history: BAD, currentQuota: 3, qMin: 2 }); const { specs, sent } = micro(() => ({ ...frame(dir, BAD), sup: strict }));
  specs.blueprint_flow_sensor.run({}); assert.ok(Number(/建议动作配额=(\d+)/.exec(injText(sent)[0])[1]) >= 2, 'qMin=2 时绝不跌破 2');
});

test('关卡3 OaK F 剪枝 + S 子任务 + O 二项/乘积误差门：毒 Option 0 误晋升，30 胜零误差真晋升', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('g3')); const base = frame(dir, OKH);
  let cur = hold({ ...base, rec: { ...base.rec, D: 0 } }); const good = micro(() => cur); let last;
  for (let i = 0; i < 30; i++) { good.specs.blueprint_flow_sensor.run({}); last = tele(good.sent).at(-1); if (i < 5) assert.notEqual(last.oakLoop.oakPromotion, 'PROMOTED_TO_OPTION', '小样本不晋升'); }
  assert.equal(last.oakLoop.oakPromotion, 'PROMOTED_TO_OPTION'); assert.ok(last.oakLoop.pBinom <= 0.05 / 3); assert.ok(last.oakLoop.prunedCount >= 1, `重复特征被剪 ${last.oakLoop.prunedCount}`);
  assert.ok(last.oakTriad.subtasks >= 1, '缺失实体 tests 被自动立成子任务');
  const poison = micro(() => cur); const seen = new Set(); // 毒洞 A：全胜但误差大（D=0.9）→ 误差门必拒
  cur = hold({ ...base, rec: { ...base.rec, D: 0.9 } }); for (let i = 0; i < 40; i++) { poison.specs.blueprint_flow_sensor.run({}); seen.add(tele(poison.sent).at(-1).oakLoop.oakPromotion); }
  const flip = micro(() => cur); // 毒洞 B：零误差但成败交替 → 成功门必拒
  for (let i = 0; i < 40; i++) { cur = hold({ ...base, rec: { ...base.rec, D: 0 } }); if (i % 2) cur.sup.v = -0.5; flip.specs.blueprint_flow_sensor.run({}); seen.add(tele(flip.sent).at(-1).oakLoop.oakPromotion); }
  const edge = micro(() => cur); // 毒洞 C：v 恰好 == eps（严格 v>eps 才算前进）且零误差 → 全程不算成功，成功门必拒；>= 变异会在此误晋升
  cur = { ...base, rec: { ...base.rec, D: 0 }, sup: { ...base.sup, status: 'SLOW_STEP', escalateScale: false, v: 0.01, eps: 0.01 } };
  for (let i = 0; i < 40; i++) { edge.specs.blueprint_flow_sensor.run({}); seen.add(tele(edge.sent).at(-1).oakLoop.oakPromotion); }
  assert.ok(!seen.has('PROMOTED_TO_OPTION'), `毒 Option 误晋升 ${[...seen]}`); assert.ok(tele(poison.sent).every((x) => Number.isFinite(x.oakLoop.prunedCount)));
});

test('关卡4 Lean 元 β1 环洞 + fieldBridge 排斥尖刺抬高失败边能量', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('g4')); const b = frame(dir, BAD); assert.equal(b.sup.status, 'REGRESSING');
  const { specs, sent } = micro(() => b); specs.blueprint_flow_sensor.run({}); const lean = tele(sent).at(-1).lean;
  assert.ok(lean.betti1 >= 1, `三角形环路 β1=${lean.betti1}`); assert.equal(lean.spikeStatus, 'applied'); assert.equal(lean.blame.length, TRI.length);
  assert.ok(lean.energyAfter > lean.energyBefore, `排斥尖刺必须抬高失败边能量 ${lean.energyBefore}->${lean.energyAfter}`); assert.ok(lean.blame.every((e) => lean.spikes[e] > 0));
  assert.match(injText(sent)[0], /Lean:β1盲区洞=[1-9]\d* 排斥尖刺=3边/);
  const calm = micro(() => frame(dir, OKH)); calm.specs.blueprint_flow_sensor.run({}); const l2 = tele(calm.sent).at(-1).lean; // 对照：顺利帧不打尖刺
  assert.equal(l2.spikeStatus, 'skip'); assert.equal(l2.energyAfter, l2.energyBefore); assert.ok(l2.betti1 >= 1, '环洞是白模结构属性，与是否退化无关');
  const open = micro(() => frame(dir, BAD, 8, TRI.slice(0, 2))); open.specs.blueprint_flow_sensor.run({}); assert.equal(tele(open.sent).at(-1).lean.betti1, 0, '开链无环洞');
});

test('关卡5 18900 网关 × 微内核 × 共享物理世界全员同频转', async (t) => {
  resetSharedPhysicsWorld('default'); const { base } = await boot(t, 'g5'); const dir = writeDisk(mk('g5d')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = getSharedPhysicsWorld('default'); const m0 = await (await fetch(`${base}/api/metrics`)).json(); assert.equal(m0.physicsSubstrate.steps, 0);
  const v0 = world.version; assert.equal(m0.physicsSubstrate.sharedWorld.version, v0);
  for (let i = 0; i < 5; i++) { const r = await fetch(`${base}/v1/models?rt=${i}`); await r.text(); }
  const vGw = world.version; assert.ok(vGw > v0, '网关每次转发都推进共享世界 version');
  const b = frame(dir, BAD); const { specs } = micro(() => b); for (let i = 0; i < 3; i++) specs.blueprint_flow_sensor.run({}); // 微内核步进同一个世界
  assert.ok(world.version > vGw, '微内核步进继续推进同一世界'); assert.ok(world.entities.has('gateway') && world.entities.has('blueprint'), '网关与微内核实体共居一个世界');
  const j = await (await fetch(`${base}/api/metrics`)).json(); const p = j.physicsSubstrate;
  assert.ok(p.steps >= 5, `steps=${p.steps}`); assert.ok(Number.isFinite(p.triadEnergy) && p.triadEnergy >= 0); assert.equal(p.sharedWorld.version, world.version); assert.equal(p.sharedWorld.entityCount, world.entities.size);
  assert.deepEqual(checkArchitectureHealth(REPO), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.equal(sha(FACADE), FACADE_SHA0, 'world_facade.mjs 未动'); assert.ok(!/oak_triad|harsh_redteam/.test(fs.readFileSync(FACADE, 'utf8')));
  const core = fs.readFileSync(path.join(REPO, 'core', 'oak_triad_subject.mjs'), 'utf8').split(/\r?\n/); assert.ok(!core.some((l) => /^\s*import\s/.test(l)), '核心零相对 import');
});
