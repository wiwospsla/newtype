// tests/goodview_8ops_persona_cartridge_skeptic.test.mjs — 边界定位 + 8 算子 + 画像 + 卡带 + 质疑器 + 真网关/热路径接入（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BOUNDARY_ZONES, defineViewBoundary, locateInBoundary } from '../core/view_boundary.mjs';
import { laplacianScaleLift, nonAbelianCommutator, counterfactualQuotient, spectralCycleDetect } from '../core/goodview_ops_geometry.mjs';
import { functorialBridgeMigrate, negativeSpaceInvert, bisociateBlend, couplePossibleWorlds } from '../core/goodview_ops_algebra.mjs';
import { createGoodViewOperatorsHub } from '../cage-app/goodview_operators_hub.mjs';
import { createUserPersonaStore } from '../cage-app/user_persona_store.mjs';
import { createCartridgeCrystallizer } from '../cage-app/cartridge_crystallizer.mjs';
import { createExperienceSkeptic } from '../cage-app/experience_skeptic.mjs';
import { createArtifactStore } from '../cage-app/artifact_store.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createMicrokernelBoard, registerKnowledgeSource, tickOpportunisticSchedule } from '../core/microkernel_board.mjs';
import { createEffectBus, emitEffects, drainStepEffects } from '../core/effect_bus.mjs';
import { registerCoderMicrokernelSources } from '../tools/coder_microkernel_sources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, p))).digest('hex');
const tmp = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const call = (port, method, p, body) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
const fullSignal = (s, label) => { for (const k of ['whatToDo', 'whichTool', 'expectedBehavior', 'injectPrompt']) assert.ok(typeof s?.[k] === 'string' && s[k].trim().length > 0, `${label}.actionSignal.${k} 不得为空`); };

test('① view_boundary 四区定位且全部带非空 actionSignal', () => {
  assert.deepEqual([...BOUNDARY_ZONES], ['CORE_INSIDE', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN', 'STALE_EXPIRED']);
  const b = defineViewBoundary({ id: 'v', validRanges: { D: [0, 1] }, requiredTags: ['js'], forbiddenTags: ['legacy'], freshnessTtlMs: 1000 });
  const now = 1_000_000; const seen = {};
  seen.CORE_INSIDE = locateInBoundary(b, { D: 0.5, tags: ['js'] }, { nowMs: now, observedAtMs: now });
  seen.NEAR_BOUNDARY = locateInBoundary(b, { D: 0.95, tags: ['js'] }, { nowMs: now, observedAtMs: now });
  seen.OUT_OF_DOMAIN = locateInBoundary(b, { D: 2, tags: ['js', 'legacy'] }, { nowMs: now, observedAtMs: now });
  seen.STALE_EXPIRED = locateInBoundary(b, { D: 0.5, tags: ['js'] }, { nowMs: now, observedAtMs: now - 5000 });
  for (const z of BOUNDARY_ZONES) {
    assert.equal(seen[z].zone, z); fullSignal(seen[z].actionSignal, z);
    assert.ok(seen[z].marginToEdge >= 0 && seen[z].marginToEdge <= 1);
  }
  assert.ok(seen.CORE_INSIDE.marginToEdge > 0.9); assert.equal(seen.OUT_OF_DOMAIN.marginToEdge, 0);
  assert.ok(seen.OUT_OF_DOMAIN.violatedConditions.length >= 2);
  const custom = defineViewBoundary({ id: 'c', validRanges: { x: [0, 1] }, onExit: { OUT_OF_DOMAIN: { whatToDo: '换视图X', whichTool: 'T', expectedBehavior: 'E' } } });
  assert.equal(locateInBoundary(custom, { x: 5 }).actionSignal.whatToDo, '换视图X');
  assert.equal(locateInBoundary(b, { D: 0.5, tags: ['js'] }, { nowMs: NaN }).zone, 'STALE_EXPIRED', '时间非法不得假装新鲜');
});

test('② 8 大算子数学严格 + 每个都有完整 actionSignal', () => {
  // 拉普拉斯：路径图 0-1-2，s0=0,0.75,1.5，阈值 1 → 并列合并取最小节点编号：{0,1},{2}
  const lap = laplacianScaleLift({ edges: [[0, 1, 1], [1, 2, 1]], n: 3, s0: [0, 0.75, 1.5], tau: 0.01, threshold: 1 });
  assert.deepEqual(lap.clusters, [[0, 1], [2]]); assert.ok(Math.abs(lap.compressionRatio - 2 / 3) < 1e-5); assert.equal(lap.macroSignals.length, 2); fullSignal(lap.actionSignal, 'lap');
  assert.deepEqual(laplacianScaleLift({ edges: [[0, 1, 1], [1, 2, 1]], n: 3, s0: [0, 0.75, 1.5], tau: 0.01, threshold: 1 }).clusters, lap.clusters, '确定性');
  const iso = laplacianScaleLift({ n: 3, s0: [0, 0.75, 1.5], threshold: 1 }); // 孤点各自成连通分量，不跨分量合并
  assert.deepEqual(iso.clusters, [[0], [1], [2]]); assert.deepEqual(iso.z, [0, 0.75, 1.5]);
  const heat = laplacianScaleLift({ edges: [[0, 1, 5]], n: 2, s0: [0, 10], tau: 50, threshold: 0.1 }); // 大 τ 大权重不发散
  assert.ok(heat.z.every((x) => x >= -1e-9 && x <= 10 + 1e-9)); assert.ok(Math.abs(heat.z[0] - 5) < 1e-6 && Math.abs(heat.z[1] - 5) < 1e-6);
  // 周期检测
  const lin = spectralCycleDetect([1, 2, 3, 4, 5, 6]); assert.equal(lin.oscillating, false); fullSignal(lin.actionSignal, 'lin');
  assert.equal(spectralCycleDetect([3, 3, 3, 3, 3, 3]).oscillating, false);
  const osc = spectralCycleDetect([0.01, 0.99, 0.02, 1.01, 0, 0.98]); assert.equal(osc.oscillating, true); assert.equal(osc.dominantPeriod, 2); fullSignal(osc.actionSignal, 'osc');
  assert.equal(spectralCycleDetect([1, 2]).ok, false);
  // AGM
  const U = [{ id: 'a', h: 0.9, x: 1 }, { id: 'b', h: 0.4, x: 1 }, { id: 'c', h: 0.2, x: 2 }];
  const clash = couplePossibleWorlds({ universe: U, current: ['a', 'b'], evidence: { x: 9 } });
  assert.equal(clash.anomaly, true); assert.deepEqual(clash.revised, []); assert.equal(clash.auditTopEntrenched, 'a'); fullSignal(clash.actionSignal, 'agm');
  const ok = couplePossibleWorlds({ universe: U, current: ['a', 'b'], evidence: { x: 1 } });
  assert.equal(ok.anomaly, false); assert.deepEqual(ok.revised, ['a', 'b']); assert.deepEqual(ok.contracted, ['a', 'b', 'c']);
  const move = couplePossibleWorlds({ universe: U, current: ['a'], evidence: ['c'] });
  assert.deepEqual(move.revised, ['c']); assert.ok(move.contracted.includes('a'));
  // 其余 5 算子
  const comm = nonAbelianCommutator({ opA: [[0, 1], [0, 0]], opB: [[0, 0], [1, 0]] });
  assert.equal(comm.commutes, false); assert.ok(comm.commutatorNorm > 1); fullSignal(comm.actionSignal, 'comm');
  assert.equal(nonAbelianCommutator({ opA: [[2, 0], [0, 3]], opB: [[5, 0], [0, 7]] }).commutes, true);
  const cf = counterfactualQuotient({ baseline: 0, actions: [{ id: 'noop', outcome: 0 }, { id: 'a1', outcome: 1 }, { id: 'a2', outcome: 1 }, { id: 'a3', outcome: 2 }] });
  assert.deepEqual(cf.redundant, ['noop']); assert.equal(cf.effectiveCount, 2); fullSignal(cf.actionSignal, 'cf');
  const fb = functorialBridgeMigrate({ source: { objects: ['a', 'b', 'c'], morphisms: [{ from: 'a', to: 'b', label: 'f' }, { from: 'b', to: 'c', label: 'g' }, { from: 'a', to: 'c', label: 'gf' }] }, target: { objects: ['A', 'B', 'C'], morphisms: [{ from: 'A', to: 'B', label: 'f' }, { from: 'B', to: 'C', label: 'g' }, { from: 'A', to: 'C', label: 'gf' }] }, mapping: { a: 'A', b: 'B', c: 'C' } });
  assert.equal(fb.faithful, true); fullSignal(fb.actionSignal, 'fb');
  const fbBad = functorialBridgeMigrate({ source: { objects: ['a', 'b'], morphisms: [{ from: 'a', to: 'b', label: 'f' }] }, target: { objects: ['A', 'B'], morphisms: [] }, mapping: { a: 'A', b: 'B' } });
  assert.equal(fbBad.faithful, false); assert.equal(fbBad.broken.length, 1);
  const ns = negativeSpaceInvert({ universe: ['测试', '日志', '回滚'], present: ['测试'], weights: { 回滚: 5 } });
  assert.deepEqual(ns.salient, ['回滚', '日志']); fullSignal(ns.actionSignal, 'ns');
  const bl = bisociateBlend({ frameA: { name: '厨房', features: ['火候', '配方', '计时'] }, frameB: { name: '部署', features: ['计时', '回滚'] } });
  assert.deepEqual(bl.shared, ['计时']); assert.ok(bl.ideas.length > 0); fullSignal(bl.actionSignal, 'bl');
  for (const r of [lap, lin, osc, clash, comm, cf, fb, ns, bl, laplacianScaleLift({}), spectralCycleDetect(null), couplePossibleWorlds({}), functorialBridgeMigrate({}), negativeSpaceInvert({}), bisociateBlend({}), counterfactualQuotient({}), nonAbelianCommutator({})]) fullSignal(r.actionSignal, 'any');
});

test('②b hub：机会主义按需唤醒 + 点名 + 汇总 injectPrompt', () => {
  const hub = createGoodViewOperatorsHub();
  const none = hub.evaluateSituation({ situation: {} });
  assert.deepEqual(none.triggered, []); assert.equal(none.injectPrompt, '');
  const auto = hub.evaluateSituation({ boundary: { id: 'b', validRanges: { D: [0, 1] } }, state: { D: 0.05 }, maxSignals: 3, observedAtMs: Date.now(), situation: { series: [0.01, 0.99, 0.02, 1.01, 0, 0.98], negativeSpace: { universe: ['a', 'b'], present: ['a'] } } });
  assert.deepEqual([...auto.triggered].sort(), ['locateInBoundary', 'negativeSpaceInvert', 'spectralCycleDetect']);
  assert.equal(auto.actionSignals.length, 3); assert.ok(auto.skipped.includes('bisociateBlend')); assert.ok(auto.injectPrompt.includes('spectralCycleDetect'));
  const named = hub.evaluateSituation({ opName: 'couplePossibleWorlds', opArgs: { universe: [{ id: 'a', h: 1 }], current: ['a'], evidence: { z: 1 } } });
  assert.deepEqual(named.triggered, ['couplePossibleWorlds']); assert.equal(named.results[0].value.anomaly, true);
  assert.equal(hub.evaluateSituation({ opName: 'nope' }).error, 'UNKNOWN_OP');
  assert.equal(hub.evaluateSituation({ opName: 'bisociateBlend' }).ok, false);
});

test('③ 用户画像：口癖/爱好/衰减 + 情绪隔离 + 永久禁打包红线', (t) => {
  const dir = tmp(t, 'persona'); const store = createUserPersonaStore(dir); const t0 = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(store.getPersona().familiarity.overall, 0);
  const r = store.observeUtterance('说白了我喜欢打篮球，其实就是想放松，对吧', { nowMs: t0 });
  assert.equal(r.learned, true); assert.ok(r.catchphrases.includes('说白了') && r.catchphrases.includes('其实') && r.catchphrases.includes('对吧'));
  store.observeUtterance('其实今天也去打篮球了', { nowMs: t0 });
  const p0 = store.getPersona({ nowMs: t0 });
  assert.ok(p0.hobbies.some((h) => h.item.includes('篮球'))); assert.ok(p0.catchphrases.find((c) => c.item === '其实').count >= 2);
  assert.ok(p0.familiarity.surface > 0 && p0.familiarity.deep > 0);
  const p90 = store.getPersona({ nowMs: t0 + 90 * 86400000 });
  const rec0 = p0.catchphrases.find((c) => c.item === '其实').recollection; const rec90 = p90.catchphrases.find((c) => c.item === '其实').recollection;
  assert.ok(Math.abs(rec90 - rec0 / 8) < 0.01, `90 天=3 个半衰期应衰减到 1/8：${rec0} -> ${rec90}`);
  const before = store.getPersona({ nowMs: t0 }).catchphrases.length;
  assert.equal(store.observeUtterance('你他妈垃圾', { nowMs: t0 }).learned, false); assert.equal(store.getPersona({ nowMs: t0 }).catchphrases.length, before);
  store.updatePersona({ hobbies: { 钓鱼: 3 } }); assert.ok(store.getPersona().hobbies.some((h) => h.item === '钓鱼'));
  assert.ok(fs.existsSync(path.join(dir, 'user_persona.json')));
  assert.equal(store.clearPersona().ok, true); assert.equal(store.getPersona().hobbies.length, 0);
  const pack = fs.readFileSync(path.join(root, 'tools/pack_release.mjs'), 'utf8');
  const banned = pack.match(/const BANNED = \[([^\]]*)\]/)[1];
  assert.ok(!banned.includes("'user_persona.json'") && banned.includes("'experience_challenges.json'"), '用户明确允许 user_persona.json 打包');
});

test('④ 卡带结晶 + 低智开智包 + 经验 3 刀质疑降级', (t) => {
  const dir = tmp(t, 'cart'); const store = createArtifactStore(dir); const cz = createCartridgeCrystallizer({ artifactStore: store });
  const out = '修复流程：\n1. 先读日志文件取证\n2. 必须先写失败测试再改代码，否则无法验证\n3. 跑测试看真实输出\n失败的时候不要重复同样的修补，因为那会导致震荡。';
  const c = cz.crystallize({ title: '修复前先复现', output: out }); assert.equal(c.ok, true);
  assert.ok(c.cartridge.rules.length >= 2 && c.cartridge.steps.length === 3); assert.ok(c.cartridge.elevationLinks.some((l) => l.principle === '验证先于结论')); fullSignal(c.actionSignal, 'crystal');
  assert.equal(cz.crystallize({ output: '短' }).ok, false);
  assert.equal(cz.listCartridges().total, 1);
  const boost = cz.buildWeakAiBoostPrompt({ goal: '修复测试失败' }); assert.deepEqual(boost.cartridgeIds, [c.id]); assert.ok(boost.prompt.includes('必须先写失败测试')); fullSignal(boost.actionSignal, 'boost');
  assert.ok(cz.buildWeakAiBoostPrompt({ goal: '完全无关的量子烹饪' }).prompt.includes('通用三步'));
  const sk = createExperienceSkeptic({ dataDir: dir }); const day = 86400000; const now = Date.now();
  const mk = (extra) => ({ id: 'e1', claim: '先备份再部署', context: { env: 'prod', os: 'linux' }, confirmations: 3, failures: 0, createdAt: new Date(now - day).toISOString(), ...extra });
  const v = sk.challengeExperience({ experience: mk(), currentContext: { env: 'prod', os: 'linux' }, nowMs: now }); assert.equal(v.verdict, 'VALID'); assert.equal(v.knives.length, 3); fullSignal(v.actionSignal, 'valid');
  assert.equal(sk.challengeExperience({ experience: mk(), currentContext: { env: 'dev', os: 'win' }, nowMs: now }).verdict, 'STALE_CONTEXT_SUSPECT');
  assert.equal(sk.challengeExperience({ experience: mk({ shape: { features: ['deploy', 'backup'] } }), currentContext: { env: 'prod', os: 'linux' }, counterexamples: [{ id: 'cx', features: ['deploy'] }], nowMs: now }).verdict, 'DISPUTED');
  const dep = sk.challengeExperience({ experience: mk({ confirmations: 1, failures: 4 }), currentContext: { env: 'prod', os: 'linux' }, nowMs: now }); assert.equal(dep.verdict, 'DEPRECATED'); fullSignal(dep.actionSignal, 'dep');
  assert.equal(sk.challengeExperience({ experience: {} }).ok, false);
  const st = sk.getStatus(); assert.equal(st.total, 4); assert.deepEqual(st.deprecatedIds, ['e1']); assert.equal(sk.listChallenges({ verdict: 'DEPRECATED' }).total, 1);
  assert.ok(fs.existsSync(path.join(dir, 'experience_challenges.json')));
});

test('⑤ 真网关全部新端点 200 + 热路径真注入 goodview_boundary_ops + world_facade 哈希未变', async (t) => {
  const facade = sha('core/world_facade.mjs');
  const dir = tmp(t, 'gv-gw');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {}; const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); });
  const ok = async (method, p, body) => { const r = await call(port, method, p, body); assert.equal(r.status, 200, `${method} ${p} -> ${r.status} ${r.text.slice(0, 200)}`); return JSON.parse(r.text); };
  const ops = await ok('POST', '/api/world/goodview-ops', { boundary: { id: 'x', validRanges: { D: [0, 1] } }, state: { D: 0.05 }, observedAtMs: Date.now(), situation: { series: [0.01, 0.99, 0.02, 1.01, 0, 0.98] } });
  assert.ok(ops.actionSignals.length >= 2 && ops.injectPrompt.includes('震荡'));
  assert.equal((await ok('POST', '/api/user/persona', { utterance: '其实我喜欢跑步，说白了就是想快点' })).learned, true);
  assert.ok((await ok('GET', '/api/user/persona')).hobbies.length >= 1);
  assert.equal((await ok('DELETE', '/api/user/persona')).cleared, true);
  const cr = await ok('POST', '/api/cartridge/crystallize', { title: '部署经验', output: '1. 先备份\n2. 必须先验证再上线，否则无法回滚\n3. 看真实输出确认' });
  assert.equal(cr.ok, true); assert.equal((await ok('GET', '/api/cartridge/list')).total, 1);
  assert.ok((await ok('GET', '/api/cartridge/boost-prompt?goal=' + encodeURIComponent('部署'))).prompt.includes('部署经验'));
  assert.equal((await ok('POST', '/api/experience/challenge', { experience: { id: 'g1', claim: 'x先y', confirmations: 2 } })).verdict, 'VALID');
  assert.equal((await ok('GET', '/api/experience/challenges')).total, 1);
  const gov = await ok('POST', '/api/governor/reply', { text: '其实我喜欢打球', level: 'L0' }); assert.ok(gov.personaFamiliarity && typeof gov.personaFamiliarity.overall === 'number');
  const feat = await ok('GET', '/api/workspace/features'); for (const id of ['goodview-ops', 'user-persona', 'cartridge-crystallize', 'cartridge-list', 'cartridge-boost', 'experience-challenge', 'experience-challenges']) assert.ok(feat.items.some((i) => i.id === id), id);

  // 热路径：用真实 registerCoderMicrokernelSources，白模 D 来回震荡 → INJECT_STEP 真出现在效应总线
  const board = createMicrokernelBoard('t'); const effectBus = createEffectBus();
  const history = [0.8, 0.2, 0.8, 0.2, 0.8, 0.2].map((D) => ({ D }));
  const bp = { rec: { D: 0.2, N: 3, counts: { converged: 1, missing: 1 }, missingIds: [], driftIds: [], nextWorkSlot: null }, sup: { status: 'OSCILLATION_CYCLE', v: 0, accel: 0, nextQuota: 2, qMin: 1 }, desired: { entities: [], locks: [] }, history };
  registerCoderMicrokernelSources(board, { registerKnowledgeSource, emitEffects, effectBus, st: () => ({ stallStreak: 0, greenAfterEdit: false, sawFail: false, vsmRedline: false, lastProbe: null }), events: [], trace: [], task: 't', list: (x) => x ?? [], miss: () => [], nicheBubble: '', jitFeed: () => ({ count: 0, examples: [] }), jitFed: new Set(), lastErr: () => '', vsmUnclog: () => ({ clogged: false }), morphNow: () => null, closureNow: () => null, entrenchNow: () => null, bpNow: () => bp });
  assert.ok(board.sources.some((s) => s.id === 'goodview_boundary_ops'));
  const tick = tickOpportunisticSchedule(board, { maxSelect: 20 }); assert.ok(tick.triggeredIds.includes('goodview_boundary_ops'), JSON.stringify(tick.triggeredIds));
  const drained = drainStepEffects(effectBus); const at = drained.sections.indexOf('goodview_boundary_ops');
  assert.ok(at >= 0, JSON.stringify(drained.sections)); assert.ok(drained.messages[at].includes('震荡') && drained.messages[at].includes('spectralCycleDetect'));
  const quiet = createMicrokernelBoard('q'); const q2 = createEffectBus();
  registerCoderMicrokernelSources(quiet, { registerKnowledgeSource, emitEffects, effectBus: q2, st: () => ({ stallStreak: 0 }), events: [], trace: [], task: 't', list: (x) => x ?? [], miss: () => [], nicheBubble: '', jitFeed: () => ({ count: 0, examples: [] }), jitFed: new Set(), lastErr: () => '', vsmUnclog: () => ({ clogged: false }), morphNow: () => null, closureNow: () => null, entrenchNow: () => null, bpNow: () => ({ ...bp, sup: { ...bp.sup, status: 'PROGRESSING' }, history: history.slice(0, 3) }) });
  assert.ok(!tickOpportunisticSchedule(quiet, { maxSelect: 20 }).triggeredIds.includes('goodview_boundary_ops'), '历史不足且无停滞时不得瞎跑');
  assert.equal(sha('core/world_facade.mjs'), facade);
});

test('⑥ 红线：零依赖、零相对 import、行数、切行、无吞异常、禁 mtimeMs', () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies, {});
  const lines = (f) => fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/).length;
  for (const [f, max] of [['core/view_boundary.mjs', 160], ['core/goodview_ops_geometry.mjs', 195], ['core/goodview_ops_algebra.mjs', 195]]) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(lines(f) <= max, `${f} ${lines(f)} > ${max}`);
    assert.ok(!/from\s+['"]\.{1,2}\//.test(src) && !/import\s*\(\s*['"]\./.test(src), `${f} 不得有相对 import`);
  }
  for (const f of ['core/view_boundary.mjs', 'core/goodview_ops_geometry.mjs', 'core/goodview_ops_algebra.mjs', 'cage-app/goodview_operators_hub.mjs', 'cage-app/user_persona_store.mjs', 'cage-app/cartridge_crystallizer.mjs', 'cage-app/experience_skeptic.mjs', 'tools/coder_microkernel_sources.mjs']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/split\(['"]\\n['"]\)/.test(src), `${f} 切行必须 .split(/\\r?\\n/)`);
    assert.ok(!new RegExp('mtime' + 'Ms').test(src)); assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), `${f} 不得吞异常`);
  }
});
