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
import { evaluateOptionPromotion, stepTriadCayley } from '../core/oak_triad_subject.mjs';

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
  // 补强5：coder（微内核写 blueprint）↔ proxy（/api/metrics）↔ admin_api（HTTP GET /api/world/field-bridge）三方读同一个 default 世界，version 同步递增
  assert.ok(getSharedPhysicsWorld('default') === world && world.id === 'default', '三方共用 getSharedPhysicsWorld(default) 同一实例');
  const trio = micro(() => b); let prevV = world.version;
  for (let i = 0; i < 3; i++) {
    trio.specs.blueprint_flow_sensor.run({}); const vc = world.version; assert.ok(vc > prevV, `coder 第${i}步写世界 version 必须递增 ${prevV}->${vc}`); prevV = vc;
    const mx = (await (await fetch(`${base}/api/metrics`)).json()).physicsSubstrate.sharedWorld;
    const resF = await fetch(`${base}/api/world/field-bridge`); assert.equal(resF.status, 200); const fb = findShared(await resF.json());
    assert.ok(fb, 'admin_api HTTP 必须暴露共享世界'); assert.equal(fb.id, 'default');
    assert.equal(mx.version, vc, `proxy 读到 coder 刚写的 version ${mx.version} vs ${vc}`); assert.equal(fb.version, vc, `admin_api HTTP 读到同一 version ${fb.version} vs ${vc}`);
    assert.equal(mx.entityCount, world.entities.size); assert.equal(fb.entityCount, world.entities.size);
    assert.ok(fb.entities.some((e) => e.id === 'blueprint'), 'admin_api 经 HTTP 读到 coder 写入的 blueprint 实体'); assert.equal(world.version, vc, '读取接口不得偷偷推进 version');
  }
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

const STALL = [{ D: 0.6, stateSig: 'a' }, { D: 0.62, stateSig: 'b' }, { D: 0.6, stateSig: 'c' }]; // 隔步低进展：STALL_LOW_PROGRESS（也触发 escalateScale）
const zero = (f) => ({ ...f, rec: { ...f.rec, D: 0 } }); // 只把残差 D 压 0；sup 仍是真实监控员产物，绝不经 hold() 摁平

test('补强1 监控员 escalateScale 真跃迁（真 REGRESSING/STALL 帧，不经 hold）：INJECT_STEP 含 [跨刻度跃迁]，advisedQuota 严格 < nextQuota 且随退化缩小 >= 1', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('r1'));
  for (const [name, hist] of [['REGRESSING', BAD], ['STALL_LOW_PROGRESS', STALL]]) {
    const b = frame(dir, hist, 12); assert.equal(b.sup.status, name); assert.strictEqual(b.sup.escalateScale, true);
    const { specs, sent } = micro(() => b); const out = specs.blueprint_flow_sensor.run({}); const inj = effs(sent, 'INJECT_STEP');
    assert.strictEqual(out.escalateScale, true); assert.equal(inj.length, 1); assert.match(inj[0].text, /\[跨刻度跃迁\]/);
    assert.equal(out.quota, b.sup.nextQuota); assert.ok(out.advisedQuota < b.sup.nextQuota, `${name}: advised ${out.advisedQuota} 必须严格小于满额 ${b.sup.nextQuota}`); assert.ok(Number.isInteger(out.advisedQuota) && out.advisedQuota >= 1);
  }
  let q = 12; const advs = []; const nexts = [];
  for (let i = 0; i < 4; i++) { // 连续退化：配额随之严格缩小，永不为 0
    const b = frame(dir, BAD, q); const { specs } = micro(() => b); const out = specs.blueprint_flow_sensor.run({});
    assert.ok(out.advisedQuota < b.sup.nextQuota, `step${i}: ${out.advisedQuota} < ${b.sup.nextQuota}`); assert.ok(out.advisedQuota >= 1); advs.push(out.advisedQuota); nexts.push(b.sup.nextQuota); q = b.sup.nextQuota;
  }
  assert.ok(nexts.every((x, i) => i === 0 || x < nexts[i - 1]), `满额 nextQuota 严格缩小 ${nexts}`); assert.ok(advs.every((x, i) => i === 0 || x <= advs[i - 1]) && advs[0] > advs[advs.length - 1], `建议配额随退化缩小 ${advs}`);
  const calm = frame(dir, OKH, 8); const c = micro(() => calm); const co = c.specs.blueprint_flow_sensor.run({}); // 对照：顺利帧不跃迁、不减半
  assert.strictEqual(co.escalateScale, false); assert.ok(!/跨刻度跃迁/.test(injText(c.sent)[0])); assert.equal(co.advisedQuota, co.quota);
});

test('补强2 OaK F 剪枝 + O 二项/乘积误差门：热窗口混入 ok:false 毒样本与重复特征，毒样本绝不晋升，高胜率低误差真晋升', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('r2')); const W = zero(frame(dir, OKH)); const F = zero(frame(dir, BAD));
  assert.ok(W.sup.v > W.sup.eps && F.sup.v < -F.sup.eps, '胜样本 v>eps；败样本 v<-eps（ok=false）');
  const run = (isWin, n, Wf = W) => { let cur = Wf; const m = micro(() => cur); const T = []; for (let i = 0; i < n; i++) { cur = isWin(i) ? Wf : F; m.specs.blueprint_flow_sensor.run({}); T.push(tele(m.sent).at(-1)); } return T; };
  const mixed = run((i) => i % 20 !== 19, 40); const L = mixed.at(-1).oakLoop; // 38 胜 2 败（末步为失败）
  assert.equal(L.trials, 40); assert.equal(L.wins, 38, '两个 ok:false 样本真混进窗口'); assert.equal(L.oakPromotion, 'PROMOTED_TO_OPTION'); assert.ok(L.pBinom <= 0.05 / 3, `pBinom=${L.pBinom}`);
  assert.ok(mixed.slice(0, 5).every((x) => x.oakLoop.oakPromotion !== 'PROMOTED_TO_OPTION'), '小样本不晋升');
  const ids = mixed.flatMap((x) => x.oakLoop.prunedIds); assert.equal(ids.length, L.prunedCount, '逐步 prunedIds 之和 == 累计 prunedCount'); assert.equal(new Set(ids).size, ids.length, '同一特征绝不重复剪');
  assert.ok(ids.includes('f_regress'), `顺风时 f_regress 被剪 ${ids}`); assert.ok(ids.some((x) => /^f_progress/.test(x)), `失败样本拉低 f_progress/f_progress_dup 其一被剪 ${ids}`);
  assert.equal(evaluateOptionPromotion({ trials: L.trials, wins: L.wins, errors: Array(L.trials).fill(0) }).promote, true);
  const allFail = run(() => false, 40); const A = allFail.at(-1).oakLoop; // 毒 A：全 ok:false
  assert.equal(A.wins, 0); assert.ok(allFail.every((x) => x.oakLoop.oakPromotion === 'HOLD_SUCCESS_GATE')); assert.equal(evaluateOptionPromotion({ trials: 40, wins: 0, errors: Array(40).fill(0) }).promote, false);
  const aIds = allFail.flatMap((x) => x.oakLoop.prunedIds); assert.ok(aIds.includes('f_progress') && aIds.includes('f_progress_dup'), `重复特征被依次剪 ${aIds}`); assert.ok(A.prunedCount >= 2);
  const third = run((i) => i % 3 !== 2, 40).at(-1).oakLoop; // 毒 B：三分之一失败 → 27/40 胜
  assert.equal(third.wins, 27); assert.equal(third.oakPromotion, 'HOLD_SUCCESS_GATE'); assert.ok(third.pBinom > 0.05 / 3);
  const hiErr = run((i) => i % 20 !== 19, 40, { ...W, rec: { ...W.rec, D: 0.9 } }); // 毒 C：38 胜但胜样本残差 0.9 → 成功门过、误差门必拒
  assert.ok(hiErr.every((x) => x.oakLoop.oakPromotion !== 'PROMOTED_TO_OPTION')); assert.equal(hiErr.at(-1).oakLoop.oakPromotion, 'HOLD_ERROR_GATE'); assert.ok(hiErr.at(-1).oakLoop.pBinom <= 0.05 / 3);
});

test('补强3 Lean 元：真 REGRESSING 帧 + 三角形闭合环白模 → fieldBridge status===applied（非 skip）、失败边能量严格升高、betti1===1', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('r3'));
  for (const [name, hist] of [['REGRESSING', BAD], ['STALL_LOW_PROGRESS', STALL]]) { // 两种“坏”状态都必须真打尖刺
    const b = frame(dir, hist); assert.equal(b.sup.status, name); assert.equal(b.desired.locks.length, 3, '白模锁链是三角形');
    const { specs, sent } = micro(() => b); specs.blueprint_flow_sensor.run({}); const lean = tele(sent).at(-1).lean;
    assert.strictEqual(lean.betti1, 1, `${name}: 三角形环路 β1 必须恰为 1，实得 ${lean.betti1}`); assert.equal(lean.V, 3); assert.equal(lean.E, 3);
    assert.equal(lean.spikeStatus, 'applied', `${name}: fieldBridge 必须 applied，绝不是 skip`); assert.notEqual(lean.spikeStatus, 'skip');
    assert.deepEqual([...lean.blame].sort(), ['api->tests', 'core->api', 'tests->core'], '失败边 = 三角形三条锁链边');
    assert.ok(lean.energyAfter > lean.energyBefore, `${name}: 失败边能量必须严格升高 ${lean.energyBefore}->${lean.energyAfter}`); assert.ok(lean.blame.every((e) => lean.spikes[e] > 0), '每条失败边都有正尖刺');
    assert.match(injText(sent)[0], /Lean:β1盲区洞=1 排斥尖刺=3边/);
  }
  const b2 = frame(dir, BAD); const rep = micro(() => b2); let prev = -Infinity; // 同一桥连续吃 3 次真退化：每步都 applied 且能量每步严格升高于该步之前
  for (let i = 0; i < 3; i++) { rep.specs.blueprint_flow_sensor.run({}); const l = tele(rep.sent).at(-1).lean; assert.equal(l.spikeStatus, 'applied'); assert.ok(l.energyAfter > l.energyBefore); assert.ok(l.energyAfter >= prev, '尖刺累积不倒退'); assert.strictEqual(l.betti1, 1); prev = l.energyAfter; }
  const calm = micro(() => frame(dir, OKH)); calm.specs.blueprint_flow_sensor.run({}); const lc = tele(calm.sent).at(-1).lean; assert.equal(lc.spikeStatus, 'skip', '对照：顺利帧才 skip'); assert.strictEqual(lc.betti1, 1);
});

test('补强4 凯莱三元多步有界：连续 >= 15 步（退化/靠近交替），triadEnergy 与 z 全程有限、范数严格有界', () => {
  resetSharedPhysicsWorld('default'); const dir = writeDisk(mk('r4')); const BADF = frame(dir, BAD); const OKF = frame(dir, OKH); let cur = BADF;
  const { specs, sent } = micro(() => cur); let z = [0, 0, 0]; const energies = []; const norms = []; const STEPS = 20;
  for (let i = 0; i < STEPS; i++) {
    cur = i % 2 === 0 ? BADF : OKF; const out = specs.blueprint_flow_sensor.run({});
    const N = Math.max(1, Number(cur.rec.N) || 1); const c = cur.rec.counts ?? {}; const D = Number.isFinite(Number(cur.rec.D)) ? Number(cur.rec.D) : 1;
    const mirror = stepTriadCayley({ z, jAW: 0.6, jLA: 0.3, jWL: 0.5, rA: 0.1, rW: 0.1, rL: 0.1, r: 0.05, b: [(c.converged ?? 0) / N, D, (c.missing ?? 0) / N], h: 0.2 }); z = mirror.zNext; // 独立复算 z（与微内核同参）
    const e = out.oakTriad.energy; assert.ok(Number.isFinite(e) && !Number.isNaN(e) && e >= 0, `step${i} triadEnergy=${e}`); assert.ok(z.every((x) => Number.isFinite(x)), `step${i} z=${z}`);
    assert.ok(Math.abs(e - mirror.energyAfter) < 1e-9, `step${i} 微内核 triadEnergy ${e} 必须等于独立复算 ${mirror.energyAfter}`); energies.push(e); norms.push(Math.hypot(...z));
  }
  assert.ok(energies.length >= 15 && norms.length >= 15); assert.equal(tele(sent).length, STEPS, '每步都真出遥测');
  const BOUND = 20; // 稳态 |z| <= |b|/最小阻尼 = √3/0.15 ≈ 11.5，取 20 作严格上界
  assert.ok(Math.max(...norms) < BOUND, `z 范数发散 ${Math.max(...norms)}`); assert.ok(Math.max(...energies) < 0.5 * BOUND * BOUND);
  assert.ok(norms.slice(-5).every((x) => x < BOUND) && Math.max(...norms.slice(-5)) <= Math.max(...norms.slice(0, 15)) * 1.5 + 1e-9, '尾段不比前段暴涨（不发散）');
  assert.ok(new Set(energies.map((x) => x.toFixed(6))).size > 3, '三元态真在演化，不是常数');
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
