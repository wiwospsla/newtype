// tests/regression/compute_space_hub.test.mjs — 计算空间宿主 4 条反假绿验收 + wish_amplifier 6 处缺陷回归 + 真 HTTP
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createComputeSpaceHub, independentRefs, planProject, expandNode, DOMAIN_GRAPHS } from '../../cage-app/compute_space_hub.mjs';
import { createWishAmplifier } from '../../cage-app/wish_amplifier_engine.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const DEFECT = { monthlyBudget: -1, chartType: 'donut' };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('cs-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });
const hubOf = () => createComputeSpaceHub({ rootDir: ROOT, dataDir: mk('cs-data-') });

test('验收①真动态拼链：不同 gap.kind 实际调用的老核清单与顺序不同', () => {
  const h = hubOf(); const a = h.expandScratch({ kind: 'ambiguity' }, h.openWorkspace({ task: '做个记账本', budget: { steps: 24 } })); const b = h.expandScratch({ kind: 'bridge_missing' }, h.openWorkspace({ task: '做个记账本', budget: { steps: 24 } }));
  assert.equal(a.status, 'CANDIDATE'); assert.equal(b.status, 'CANDIDATE'); assert.notDeepEqual(a.called, b.called); assert.deepEqual(a.candidate.caps, ['commonsense_frame', 'five_d_compass', 'belief_digest']);
  assert.equal(a.committed, false, '自由空间只出候选，不宣布成功'); assert.match(a.candidate.evidenceHash, /^[0-9a-f]{64}$/);
  const cat = h.catalog(); assert.equal(cat.chains.length, 4); for (const id of ['commonsense_frame', 'belief_digest', 'verify_gate', 'closure_ledger', 'effect_bus']) assert.ok(cat.capabilities.some((c) => c.id === id), id);
});

test('验收②真自由计算：首选失败自动切备选并复验；全部无解诚实 ABSTAIN_NO_SOLUTION；验收预算不可被挪用', () => {
  const h = hubOf(); const s = h.openWorkspace({ task: '修缺陷', budget: { steps: 24 } }); const r = h.expandScratch({ kind: 'defect' }, s, { failPrimary: true });
  assert.equal(r.branches[0].status, 'FAILED_INJECTED'); assert.equal(r.branches[0].role, 'primary'); assert.equal(r.status, 'CANDIDATE'); assert.equal(r.branches[1].role, 'fallback'); assert.equal(r.branches[1].status, 'VERIFIED_CANDIDATE'); assert.deepEqual(r.candidate.caps, ['microkernel_board', 'self_evolution_archive', 'verify_gate']);
  const none = h.expandScratch({ kind: 'no_such_kind' }, h.openWorkspace({ task: 'x' })); assert.equal(none.status, 'ABSTAIN_NO_SOLUTION'); assert.equal(none.ok, false);
  const bad = createComputeSpaceHub({ dataDir: mk('cs-bad-') }); bad.registerCapability({ id: 'always_fail', run: () => ({ ok: false, detail: 'x' }) }); assert.equal(bad.registerCapability({ id: 'always_fail', run: () => ({}) }).error, 'DUPLICATE_CAPABILITY');
  const tiny = h.openWorkspace({ task: 't', budget: { steps: 4, verifyReserveRatio: 0.5 } }); assert.equal(tiny.budget.verifyReserve, 2); assert.equal(tiny.budget.exploreCap, 2);
  const starved = h.expandScratch({ kind: 'defect' }, tiny); assert.ok(tiny.budget.used <= 2, '探索不得挪用验收预留'); assert.equal(starved.status, 'ABSTAIN_NO_SOLUTION');
  const sp = h.openWorkspace({ task: 'c' }); const cand = r.candidate; assert.equal(h.verifyAndCommit(sp, cand, () => ({ ok: false })).ok, false); assert.equal(sp.state, 'OPEN'); assert.equal(sp.committed, null);
  assert.equal(h.verifyAndCommit(sp, cand, () => ({ ok: true })).ok, false, '缺 evidenceHash 拒收'); assert.equal(h.verifyAndCommit(sp, cand, () => { throw new Error('boom'); }).ok, false);
  const done = h.verifyAndCommit(sp, cand, () => ({ ok: true, evidenceHash: 'e'.repeat(64) })); assert.equal(done.ok, true); assert.equal(sp.state, 'COMMITTED'); assert.equal(h.verifyAndCommit(sp, cand, () => ({ ok: true, evidenceHash: 'f' })).ok, false, '已提交不可二次覆盖');
});

test('验收③真复合隔离：撤销前提后下游结论 invalidated，独立前提不受影响，失败分支不污染主产物', () => {
  const h = hubOf(); const a = h.openWorkspace({ task: 'A' }); const b = h.openWorkspace({ task: 'B' });
  a.facts.push({ id: 'f_budget', claim: '月预算 3000' }, { id: 'f_theme', claim: '亮色主题' }); b.facts.push({ id: 'f_csv', claim: '用 CSV 导入' });
  a.conclusions.push({ id: 'c_alert', claim: '超 3000 变红', dependsOn: ['f_budget'] }); b.conclusions.push({ id: 'c_chain', claim: '导入后重算预警', dependsOn: ['c_alert', 'f_csv'] }, { id: 'c_theme', claim: '界面亮色', dependsOn: ['f_theme'] });
  h.expandScratch({ kind: 'defect' }, a, { failPrimary: true }); const mainBefore = JSON.stringify(a.conclusions);
  const base = h.composeSpaces([a, b]); assert.ok(base.conclusions.every((c) => c.invalidated === false));
  const r = h.composeSpaces([a, b], { revokeFactId: 'f_budget' }); const by = Object.fromEntries(r.conclusions.map((c) => [c.id, c.invalidated]));
  assert.equal(by.c_alert, true); assert.equal(by.c_chain, true, '跨链二级依赖也失效'); assert.equal(by.c_theme, false); assert.equal(r.mainProductUntouched, true); assert.equal(JSON.stringify(a.conclusions), mainBefore, '失败分支与撤销都不改主产物');
  assert.ok(a.branches.some((x) => x.status === 'FAILED_INJECTED'));
});

test('验收④：wish_amplifier 6 处缺陷回归 + core 总数保持 91 + 源码纪律', () => {
  const d = mk('cs-wish-'); try {
    const w = createWishAmplifier({ dataDir: d }); const bad = w.createWish({ wish: '做个记账本', injectDefectConfig: DEFECT }); const dir = path.join(d, 'wishes', bad.wishId); const m0 = readJson(path.join(dir, 'meta.json'));
    assert.equal(bad.ok, false); assert.equal(m0.published, null, '验收失败不标 v1'); assert.equal(m0.status, 'FAILED_VERIFY'); assert.deepEqual(m0.dHistory, [bad.D], '真实首轮 D 入历史');
    const e = w.evolveWish(bad.wishId); assert.equal(e.evolved, true); assert.equal(e.version, 'v2'); const m1 = readJson(path.join(dir, 'meta.json')); assert.deepEqual(m1.dHistory, [bad.D, 0]); assert.ok(!m1.dHistory.includes(bad.D + 0.01));
    const src = fs.readFileSync(path.join(ROOT, 'cage-app/wish_amplifier_engine.mjs'), 'utf8'); assert.equal(src.includes('before.D + 0.01'), false);
    const noop = w.evolveWish(bad.wishId); assert.equal(noop.noDefectFound, true); assert.equal(noop.action, 'NOOP_ALREADY_CONVERGED'); assert.equal(noop.selectedPath, undefined, '无缺陷不归因 fix_schema');
    // 连续版本：v1 -> v2 -> v3 不删旧版
    const v2Manifest = fs.readFileSync(path.join(dir, 'versions/v2/manifest.json'), 'utf8'); const e3 = w.evolveWish(bad.wishId, { injectDefectConfig: { chartType: 'donut' } });
    assert.equal(e3.evolved, true, JSON.stringify(e3).slice(0, 300)); assert.equal(e3.version, 'v3'); for (const v of ['v1', 'v2', 'v3']) assert.ok(fs.existsSync(path.join(dir, 'versions', v, 'manifest.json')), v); assert.equal(fs.readFileSync(path.join(dir, 'versions/v2/manifest.json'), 'utf8'), v2Manifest, 'v2 不可变'); assert.equal(readJson(path.join(dir, 'versions/v3/manifest.json')).parent, 'v2');
    // 被拒演化恢复基线：损坏配置修不好，原样保留且不留候选目录
    const ok = w.createWish({ wish: '做个记账本' }); const odir = path.join(d, 'wishes', ok.wishId); fs.writeFileSync(path.join(odir, 'app_config.json'), '{坏掉了'); const broken = fs.readFileSync(path.join(odir, 'app_config.json'), 'utf8');
    const rej = w.evolveWish(ok.wishId, { injectDefectConfig: { fontSize: 99 } }); assert.equal(rej.ok, false); assert.equal(fs.readFileSync(path.join(odir, 'app_config.json'), 'utf8'), broken, '注入缺陷已恢复基线'); assert.equal(fs.existsSync(path.join(odir, 'versions/v2')), false); assert.equal(readJson(path.join(odir, 'meta.json')).published, 'v1');
    // proof 绑定当前哈希：revise 后旧 proof 标 stale，undo 回原哈希则不再 stale
    const good = w.createWish({ wish: '做个记账本' }); assert.equal(good.ok, true); assert.match(good.proof.artifactSha256, /^[0-9a-f]{64}$/); assert.equal(w.getWish(good.wishId).proofStale, false);
    const rv = w.reviseWish(good.wishId, { instruction: '换成饼图' }); assert.equal(rv.ok, true); assert.equal(rv.proofStale, true); assert.equal(readJson(path.join(d, 'wishes', good.wishId, 'meta.json')).proofStale, true); assert.equal(w.getWish(good.wishId).proofStale, true);
    assert.equal(w.undoWish(good.wishId).proofStale, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  assert.equal(fs.readdirSync(path.join(ROOT, 'core')).filter((n) => n.endsWith('.mjs')).length, 91, 'core/*.mjs 总数不变');
  const hubSrc = fs.readFileSync(path.join(ROOT, 'cage-app/compute_space_hub.mjs'), 'utf8'); assert.ok(hubSrc.split(/\r?\n/).length - 1 <= 175); assert.equal(hubSrc.includes(".split('\\n')"), false);
  assert.ok(fs.readFileSync(path.join(ROOT, 'tools/pack_release.mjs'), 'utf8').includes('cage-app/compute_space_hub.mjs'));
  assert.equal([...hubSrc.matchAll(/^import .* from '([^']+)'/gm)].every((m) => m[1].startsWith('node:') || m[1].startsWith('../core/') || ['./compute_space_plan.mjs', './smart_context_engine.mjs', './goodview_operators_hub.mjs'].includes(m[1])), true, '零外部依赖（仅允许同目录仓内模块：plan / smart_context_engine / goodview_operators_hub）');
});

test('真 HTTP：GET /api/compute-space/catalog 与 POST /api/compute-space/run 返回 200，run 带真实调用核清单与分支轨迹', async () => {
  const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const d = mk('cs-http-'); const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const c = await fetch(`${base}/api/compute-space/catalog`); const cj = await c.json(); assert.equal(c.status, 200); assert.equal(cj.chains.length, 4); assert.ok(cj.capabilities.length >= 15);
    const r = await fetch(`${base}/api/compute-space/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: '做个记账本', chainId: 'B_BUILD_VERIFY', gap: { kind: 'defect' }, failPrimary: true }) }); const rj = await r.json();
    assert.equal(r.status, 200, JSON.stringify(rj).slice(0, 200)); assert.ok(rj.calledCores.length > 5); assert.equal(rj.scratch.status, 'CANDIDATE'); assert.equal(rj.branchTrace[0].status, 'FAILED_INJECTED'); assert.ok(rj.receipts.length > 0); assert.equal(rj.committed, null);
    assert.equal((await fetch(`${base}/api/compute-space/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
});

// ── 立体角色空间真 Mode + 微积分级形而上链：5 条硬验收 ──
import { runMetaphysicalChain } from '../../core/human_thinking_atlas.mjs';
const ROLES4 = ['product', 'architect', 'user', 'critic'];
const EXT = { items: ROLES4.map((r) => ({ ref: `ext:interview.log:${r}`, supports: true, targetId: `role:${r}` })) };
const FULL_ART = { targetUser: '记账新手', valueBasis: '访谈', constraintsHold: true, scopeBounded: true, coreFlowCompletable: true };

test('角色验收①：product/architect/user/critic 的 framework、focus、painPoints 互不相同', () => {
  const h = hubOf(); const ev = ['product', 'architect', 'user', 'critic'].map((r) => h.evaluateRole(r, { goal: '做个记账本', ...FULL_ART }, EXT));
  for (const k of ['framework']) assert.equal(new Set(ev.map((e) => e[k])).size, 4);
  assert.equal(new Set(ev.map((e) => JSON.stringify(e.focus))).size, 4); assert.equal(new Set(ev.map((e) => JSON.stringify(e.painPoints))).size, 4); assert.equal(new Set(ev.map((e) => JSON.stringify(e.dependencies))).size, 4);
  assert.ok(ev.every((e) => e.status === 'PASS' && e.veto === null && e.timedOut === false));
});

test('角色验收②：GTA6 试金石 collide → MEGA_PROJECT + 禁空壳 + L0..L4 + CALCULUS_GRADE；NPC expand 多角色立体追问', () => {
  const h = hubOf(); const r = h.runRoleSpace({ goal: '我想要 GTA6', op: 'collide', evidence: EXT });
  assert.equal(r.space.scaleTier, 'MEGA_PROJECT'); assert.equal(r.space.forbidHollowTemplate, true); assert.deepEqual(r.space.roadmap.map((x) => x.level), ['L0', 'L1', 'L2', 'L3', 'L4']);
  assert.ok(r.conflicts.length >= 3); assert.equal(r.metaphysicalSynthesis.computedDepth.level, 4); assert.equal(r.metaphysicalSynthesis.verdict, 'SYNTHESIZED'); assert.equal(r.metaphysicalSynthesis.stages.length, 5); assert.ok(r.evaluations.every((e) => e.painPoints.some((p) => p.includes('分级'))));
  assert.equal(h.resolveRoleSpace({ goal: '做个记账本' }).scaleTier, 'NORMAL');
  const x = h.runRoleSpace({ goal: '我想要 GTA6', op: 'expand', focusPoint: 'NPC' }); const dims = x.expansion.map((e) => e.dimension);
  for (const d of ['product', 'architect', 'user', 'critic', 'cost', 'test']) assert.ok(dims.includes(d), d); assert.ok(x.expansion.every((e) => e.question.includes('NPC')));
  assert.equal(h.runRoleSpace({ goal: 'g', op: 'expand' }).finalStatus, 'BLOCKED'); assert.equal(h.runRoleSpace({ goal: 'g', op: 'bogus' }).finalStatus, 'BLOCKED');
  const sw = h.runRoleSpace({ goal: 'g', op: 'switch', roles: ['critic', 'user'] }); assert.deepEqual(sw.activeRoles, ['critic']);
});

test('角色验收③：缺证据 / 超时 / 硬否决必 BLOCKED 或 REJECTED，绝不 PASS；全员齐全才 PASS', () => {
  const h = hubOf(); const run = (extra) => h.runRoleSpace({ goal: '做个记账本', op: 'overlay', artifact: FULL_ART, evidence: EXT, ...extra });
  assert.equal(run({ evidence: EXT }).finalStatus, 'PASS');
  assert.equal(run({ evidence: { missingRequiredEvidence: true } }).finalStatus, 'BLOCKED');
  const t = run({ evidence: { simulateTimeoutRole: 'architect' } }); assert.equal(t.finalStatus, 'BLOCKED'); assert.equal(t.evaluations.find((e) => e.roleId === 'architect').timedOut, true);
  for (const [role, art] of [['product', { targetUser: false }], ['architect', { scopeBounded: false }], ['user', { coreFlowCompletable: false }], ['critic', { unresolvedCounterexamples: ['x'] }]]) {
    const r = run({ artifact: { ...FULL_ART, ...art } }); assert.equal(r.finalStatus, 'REJECTED', role); assert.equal(r.evaluations.find((e) => e.roleId === role).veto.triggered, true);
  }
  assert.equal(run({ artifact: { ...FULL_ART, scopeBounded: false }, evidence: { ...EXT, missingRequiredEvidence: true } }).finalStatus, 'BLOCKED', '证据缺失先于否决判定为 BLOCKED 但仍非 PASS');
  const seen = []; h.runRoleSpace({ goal: 'g', op: 'collide', artifact: FULL_ART }, { onEvent: (e) => seen.push(e.type) }); for (const k of ['role_switch', 'role_evaluated', 'conflict_detected', 'final_verdict']) assert.ok(seen.includes(k), k);
  assert.doesNotThrow(() => h.runRoleSpace({ goal: 'g' }, { onEvent: () => { throw new Error('x'); } }));
});

test('P0-1 负向：空 artifact / 空 evidence / 仅有执行回执 均不得 PASS，默认 BLOCKED(NO_INDEPENDENT_EVIDENCE)', () => {
  const h = hubOf(); const roles = ['product', 'architect', 'user', 'critic'];
  for (const [name, art, ev] of [['空 artifact+空 evidence', {}, {}], ['完整 artifact+空 evidence', FULL_ART, {}], ['空 ref 证据', FULL_ART, { items: [{ ref: '  ' }, { ref: '' }, {}], verifiedRefs: ['', null] }], ['证据指向别的角色', FULL_ART, { items: [{ ref: 'x:1', roleId: 'nobody' }] }]]) {
    const r = h.runRoleSpace({ goal: '做个记账本', op: 'overlay', artifact: art, evidence: ev }); assert.notEqual(r.finalStatus, 'PASS', name);
    assert.equal(r.finalStatus, 'BLOCKED', name); assert.ok(r.evaluations.every((e) => e.status === 'BLOCKED' && e.veto.reason === 'NO_INDEPENDENT_EVIDENCE'), name);
  }
  for (const r of roles) assert.equal(h.evaluateRole(r, FULL_ART, {}).status, 'BLOCKED', r);
  // 仅有执行回执：把角色自己的 outputDigest/inputDigest 当 evidence 回灌，collide 不得 SYNTHESIZED/PASS
  const first = h.runRoleSpace({ goal: '做个记账本', op: 'collide', artifact: FULL_ART, evidence: EXT }); assert.equal(first.finalStatus, 'PASS'); assert.equal(first.metaphysicalSynthesis.verdict, 'SYNTHESIZED');
  const receipts = first.evaluations.flatMap((e) => [e.executionReceipt.outputDigest, e.executionReceipt.inputDigest]);
  const self = h.runRoleSpace({ goal: '做个记账本', op: 'collide', artifact: FULL_ART, evidence: { items: receipts.map((ref) => ({ ref })) } });
  assert.notEqual(self.finalStatus, 'PASS', '回执自证不得 PASS'); assert.notEqual(self.metaphysicalSynthesis.verdict, 'SYNTHESIZED', '回执自证不得被当成支持自身结论的 observations');
  const none = h.runRoleSpace({ goal: '做个记账本', op: 'collide', artifact: FULL_ART }); assert.equal(none.finalStatus, 'BLOCKED'); assert.notEqual(none.metaphysicalSynthesis.verdict, 'SYNTHESIZED');
  assert.equal(none.metaphysicalSynthesis.falsified.length, 0);
});

test('角色验收④：runMetaphysicalChain 真计算 + 垃圾入参 0 崩溃 + 无实证必 NEEDS_GROUNDING + 字符串不算实证', () => {
  const bare = runMetaphysicalChain({ thesis: '先上线再说' }); assert.equal(bare.verdict, 'NEEDS_GROUNDING'); assert.ok(bare.ungroundedAssumptions.length > 0); assert.equal(bare.computedDepth.level, 0); assert.equal(bare.calculus.computed, false);
  const strOnly = runMetaphysicalChain({ thesis: 't', premises: [{ id: 'P1', claim: '可回滚' }], evidence: ['P1 可回滚 已证实'] }); assert.equal(strOnly.verdict, 'NEEDS_GROUNDING', '字符串 includes 不算实证');
  const real = runMetaphysicalChain({ thesis: 't', premises: [{ id: 'P1' }], evidence: [{ evidenceRef: 'rollback.log:3', supports: true, targetId: 'P1' }], thesisRange: [1, 5], antithesisRange: [3, 9], constraints: [{ id: 'a' }], goalHolds: () => true });
  assert.equal(real.verdict, 'SYNTHESIZED'); assert.deepEqual(real.feasibleSolution.range, [3, 5]);
  for (const bad of [undefined, null, 0, 'x', [], [null], () => 1, { stakes: null, evidence: 5, horizon: {}, premises: 7, constraints: 3 }, { thesis: { toString() { throw new Error('t'); } } }]) { let r; assert.doesNotThrow(() => { r = runMetaphysicalChain(bad); }); assert.equal(r.stages.length, 5); assert.notEqual(r.verdict, 'SYNTHESIZED'); }
  assert.equal(Object.prototype.polluted, undefined); runMetaphysicalChain({ '__proto__': { polluted: 1 } }); assert.equal(Object.prototype.polluted, undefined);
});

test('角色验收⑤：真 HTTP POST /api/compute-space/role-space 200 + core 总数严格 91 + 源码纪律', async () => {
  const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const d = mk('cs-role-'); const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const r = await fetch(`${base}/api/compute-space/role-space`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: '我想要 GTA6', op: 'collide', evidence: EXT }) }); const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j).slice(0, 300)); assert.equal(j.space.scaleTier, 'MEGA_PROJECT'); assert.equal(j.metaphysicalSynthesis.computedDepth.level, 4); assert.equal(j.evaluations.length, 4);
    const rej = await (await fetch(`${base}/api/compute-space/role-space`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: 'x', artifact: { targetUser: false } }) })).json(); assert.equal(rej.finalStatus, 'REJECTED');
    assert.equal((await fetch(`${base}/api/compute-space/role-space`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
  assert.equal(fs.readdirSync(path.join(ROOT, 'core')).filter((n) => n.endsWith('.mjs')).length, 91, 'core/*.mjs 总数不变');
  const atlas = fs.readFileSync(path.join(ROOT, 'core/human_thinking_atlas.mjs'), 'utf8'); assert.ok(atlas.split(/\r?\n/).length - 1 <= 420); assert.ok(atlas.split(/\r?\n/).every((l) => l.length <= 140)); assert.equal(atlas.includes(".split('\\n')"), false);
  assert.equal(fs.readFileSync(path.join(ROOT, 'core/human_thinking_atlas.mjs'), 'utf8'), fs.readFileSync('D:\\newtype_exoskeleton\\thinking_atlas.mjs', 'utf8'), '外骨骼副本同步');
});

test('二次复审 P0-1a：证据必须显式绑定目标角色，孤儿证据不能同时支撑全部角色', () => {
  const h = hubOf(); const orphan = { items: [{ ref: 'ext:orphan:1', supports: true }], verifiedRefs: ['ext:bare:2', { ref: 'ext:bare:3' }] };
  for (const r of ROLES4) { assert.equal(independentRefs(orphan, r).length, 0, r); const e = h.evaluateRole(r, FULL_ART, orphan); assert.equal(e.status, 'BLOCKED', r); assert.equal(e.veto.reason, 'NO_INDEPENDENT_EVIDENCE', r); }
  assert.equal(h.runRoleSpace({ goal: '做个记账本', op: 'overlay', artifact: FULL_ART, evidence: orphan }).finalStatus, 'BLOCKED');
  const one = { items: [{ ref: 'a:1', supports: true, roleId: 'product' }, { ref: 'a:2', supports: true, targetId: 'architect' }, { ref: 'a:3', supports: true, targetId: 'role:user' }] };
  assert.deepEqual(ROLES4.map((r) => h.evaluateRole(r, FULL_ART, one).status), ['PASS', 'PASS', 'PASS', 'BLOCKED'], '只有被显式绑定的角色拿到证据，critic 仍 BLOCKED');
  assert.equal(h.runRoleSpace({ goal: '做个记账本', op: 'overlay', artifact: FULL_ART, evidence: one }).finalStatus, 'BLOCKED');
  assert.equal(independentRefs({ items: [{ ref: 'z:1', supports: true, roleId: 'product', targetId: 'role:architect' }] }, 'architect').length, 1, 'targetId 命中也算绑定');
});

test('二次复审 P0-1b：正证/反证区分，PASS 须 ≥1 正向支持且无未解决反证', () => {
  const h = hubOf(); const pos = (r) => ({ ref: `p:${r}`, supports: true, targetId: `role:${r}` }); const con = (r, extra = {}) => ({ ref: `c:${r}`, supports: false, targetId: `role:${r}`, ...extra });
  assert.equal(h.evaluateRole('product', FULL_ART, { items: [pos('product')] }).status, 'PASS');
  const rej = h.evaluateRole('product', FULL_ART, { items: [pos('product'), con('product')] }); assert.equal(rej.status, 'REJECTED'); assert.equal(rej.veto.reason, 'UNRESOLVED_COUNTER_EVIDENCE');
  assert.equal(h.evaluateRole('product', FULL_ART, { items: [con('product')] }).status, 'REJECTED', '只有反证也是 REJECTED');
  assert.equal(h.evaluateRole('product', FULL_ART, { items: [pos('product'), con('product', { resolved: true })] }).status, 'PASS', '已解决的反证不再否决');
  for (const [name, ev] of [['无 supports 字段', { ref: 'n:1', targetId: 'role:product' }], ['supports 非布尔', { ref: 'n:2', supports: 'yes', targetId: 'role:product' }]]) assert.equal(h.evaluateRole('product', FULL_ART, { items: [ev] }).status, 'BLOCKED', name);
  assert.equal(h.evaluateRole('product', FULL_ART, { items: [con('architect')] }).status, 'BLOCKED', '别的角色的反证不影响本角色');
  const all = { items: ROLES4.map(pos).concat(con('critic')) }; const r = h.runRoleSpace({ goal: '做个记账本', op: 'overlay', artifact: FULL_ART, evidence: all }); assert.equal(r.finalStatus, 'REJECTED'); assert.equal(r.evaluations.find((e) => e.roleId === 'critic').status, 'REJECTED');
  const c = h.runRoleSpace({ goal: '做个记账本', op: 'collide', artifact: FULL_ART, evidence: all }); assert.notEqual(c.finalStatus, 'PASS'); assert.notEqual(c.metaphysicalSynthesis.verdict, 'SYNTHESIZED');
});

test('极性保真：正向证据 + 角色超时 → BLOCKED（非 REJECTED），collide 综合链绝不凭空产生 falsified 反证', () => {
  const h = hubOf(); const r = h.runRoleSpace({ goal: '做个记账本', op: 'collide', artifact: FULL_ART, evidence: { ...EXT, simulateTimeoutRole: 'architect' } });
  assert.equal(r.evaluations.find((e) => e.roleId === 'architect').timedOut, true); assert.equal(r.finalStatus, 'BLOCKED'); assert.notEqual(r.finalStatus, 'REJECTED');
  assert.equal(r.metaphysicalSynthesis.falsified.length, 0, '超时不得把原正证翻成反证'); assert.notEqual(r.metaphysicalSynthesis.verdict, 'REJECTED');
});

test('二次复审 P1：budget===0 是 0 预算而非无限；lateral 严格 = 共享直接前置且互不依赖', () => {
  const zero = planProject('做个记账本', { budget: 0 }); assert.equal(zero.capacity, 0); assert.equal(zero.feasible, false); assert.equal(zero.recommendedStage, null); assert.equal(zero.reason, 'INSUFFICIENT_CAPACITY'); assert.ok(zero.stages.every((s) => !s.feasible));
  for (const b of ['0', -5, 'abc']) assert.equal(planProject('做个记账本', { budget: b }).feasible, false, `budget=${JSON.stringify(b)} 不得当无限`);
  for (const b of [undefined, null, '']) assert.equal(planProject('做个记账本', { budget: b }).feasible, true, `未给预算=${JSON.stringify(b)} 才是不设上限`);
  const some = planProject('做个记账本', { budget: 1000 }); assert.equal(some.capacity, 2); assert.ok(some.capacity < planProject('做个记账本', {}).capacity);
  assert.equal(planProject('做个记账本', { budget: 0, teamSize: 100, deadlineDays: 365 }).feasible, false, '0 预算压过人力与期限');
  assert.deepEqual(expandNode('game', 'physics').lateral, ['world', 'art', 'audio'], '共享直接前置 engine 的同级；online/qa 是下游不算');
  assert.deepEqual(expandNode('game', 'npc').lateral, [], '同 tier 但无共享直接前置的不是 lateral');
  assert.deepEqual(expandNode('os', 'boot').lateral, [], '无前置的根节点没有 lateral');
  for (const [dom, g] of Object.entries(DOMAIN_GRAPHS)) for (const n of g.nodes) { const x = expandNode(dom, n.id); for (const l of x.lateral) { const ln = g.nodes.find((m) => m.id === l); assert.ok(ln.requires.some((r) => n.requires.includes(r)), `${dom}:${n.id}~${l} 须共享直接前置`); assert.ok(!x.upstream.includes(l) && !x.downstream.includes(l), `${dom}:${n.id}~${l} 须互不依赖`); } }
});
