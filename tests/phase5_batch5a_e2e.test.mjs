// tests/phase5_batch5a_e2e.test.mjs — 阶段 5 Batch 5A 四条反假绿硬验收（真实磁盘 + 真实阶段 2/3/4 底座 + 显式有界飞轮）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWishAmplifier } from '../cage-app/wish_amplifier_engine.mjs';
import { createVirtualCommander, createHumanProof, humanPayloadDigest } from '../cage-app/virtual_commander_engine.mjs';
import { createComputeSpaceHub } from '../cage-app/compute_space_hub.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { verifyEvidence } from '../core/verified_seal.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'p5a-'));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const future = () => Date.now() + 3600_000;
const setup = () => { const dataDir = tmp(); const cmd = createVirtualCommander({ rootDir: ROOT, dataDir }); const wishes = createWishAmplifier({ dataDir, rootDir: ROOT }); return { dataDir, cmd, wishes, wdir: (id) => path.join(dataDir, 'wishes', id) }; };
const human = (dataDir, action, params = {}) => ({ confirmedByHuman: true, humanProof: createHumanProof({ dataDir, action, ref: 'ui://confirm/1', payloadDigest: humanPayloadDigest(action, params) }) });
const grant = (s, goal) => { const a = { goal, allowedActions: ['write', 'deploy'], allowedScope: ['repo'], policyVersion: 'p1', expiresAt: future() }; return s.cmd.issueHumanGrant({ ...a, ...human(s.dataDir, 'issueHumanGrant', a) }); };
const sov = (g, goal, over = {}) => ({ grantId: g.grantId, goal, scope: 'repo', ...over });
const wishDirs = (dataDir) => { const r = path.join(dataDir, 'wishes'); return fs.existsSync(r) ? fs.readdirSync(r).filter((n) => /^w[a-z0-9]{6,24}$/.test(n)).length : 0; };
const DEFECT = { monthlyBudget: -5, chartType: 'radar' };

test('F1 真实许愿交付 + 事实失效重算 + 超能力诚实披露', () => {
  const s = setup(); const r = s.wishes.createWish({ wish: '帮我做一个记账本，管花钱和预算' }); assert.equal(r.ok, true); assert.equal(r.beyondCapability, false);
  const d = s.wdir(r.wishId);
  for (const f of ['app_config.json', 'user_data.json', 'versions/v1/manifest.json']) assert.ok(fs.existsSync(path.join(d, f)), f);
  const man = JSON.parse(fs.readFileSync(path.join(d, 'versions/v1/manifest.json'), 'utf8')); assert.match(man.configSha256, /^[0-9a-f]{64}$/); assert.equal(man.configSha256, sha(path.join(d, 'versions/v1/app_config.json'))); assert.equal(sha(path.join(d, 'user_data.json')), man.userDataSha256);
  const mini = tmp(); fs.mkdirSync(path.join(mini, 'core')); fs.mkdirSync(path.join(mini, 'cage-app')); fs.writeFileSync(path.join(mini, 'core/b.mjs'), 'export const b = 1;\n'); fs.writeFileSync(path.join(mini, 'cage-app/a.mjs'), "import { b } from '../core/b.mjs';\nexport const a = b;\n");
  const hub = createComputeSpaceHub({ rootDir: mini, dataDir: s.dataDir }); const fs1 = hub.openFactSpace({ task: 'a b' }); assert.equal(fs1.currentRevision, 1);
  fs.writeFileSync(path.join(mini, 'core/b.mjs'), 'export const b = 2;\n'); const rf = hub.refreshFactSpace(fs1); assert.equal(rf.ok, true); assert.equal(rf.newRevision, 2); assert.deepEqual(rf.changedNodes, ['repo:core/b.mjs']);
  const big = s.wishes.createWish({ wish: '直连银行自动转账并做个 GTA6 开放世界游戏' }); assert.equal(big.amplifiedSpec.beyondCapability, true); assert.equal(big.beyondCapability, true);
  assert.ok(big.pendingFeatures.some((x) => /GTA|开放世界|未实现/.test(x))); assert.doesNotMatch(big.humanSummary, /全部完成|已全部实现/);
});

test('F2 真实主权阻断：无授权/错绑目标/不可逆未确认/令牌重放/紧停，全部零副作用', () => {
  const s = setup(); const g = grant(s, 'G-wish'); assert.equal(g.ok, true); const n0 = wishDirs(s.dataDir);
  const blocked = (over) => { const r = s.wishes.createWish({ wish: '记账本', ...over }); assert.equal(r.ok, false); assert.equal(r.committed, false); return r; };
  blocked({ sovereignty: sov({ grantId: 'grant-999' }, 'G-wish') });
  blocked({ sovereignty: sov(g, 'OTHER-GOAL') });
  assert.equal(blocked({ sovereignty: sov(g, 'G-wish', { irreversible: true }), effectId: 'irr-1' }).failedStage, 'sovereignty_irreversible_confirm');
  const tok = (eid) => { const a = { grantId: g.grantId, effectId: eid, goal: 'G-wish', action: 'write', scope: 'repo', expiresAt: future() }; return s.cmd.issueIrreversibleConfirmation({ ...a, ...human(s.dataDir, 'issueIrreversibleConfirmation', a) }).confirmToken; };
  assert.equal(wishDirs(s.dataDir), n0, '被拦时不得新增愿望目录');
  const t1 = tok('irr-1'); const ok = s.wishes.createWish({ wish: '记账本', effectId: 'irr-1', sovereignty: sov(g, 'G-wish', { irreversible: true, confirmToken: t1 }) });
  assert.equal(ok.ok, true); assert.equal(wishDirs(s.dataDir), n0 + 1);
  const replay = blocked({ effectId: 'irr-2', sovereignty: sov(g, 'G-wish', { irreversible: true, confirmToken: t1 }) }); assert.equal(replay.failedStage, 'sovereignty_irreversible_confirm'); assert.equal(wishDirs(s.dataDir), n0 + 1, '令牌重放不得再产生副作用');
  const mid = s.wishes.createWish({ wish: '另一个账本' }); assert.equal(mid.ok, true); const n1 = wishDirs(s.dataDir);
  s.cmd.takeover({ grantId: g.grantId, reason: 'stop' });
  const halted = s.wishes.createWish({ wish: '紧停后', sovereignty: sov(g, 'G-wish') }); assert.equal(halted.halted, true); assert.equal(halted.error, 'HUMAN_EMERGENCY_STOP_ACTIVE'); assert.equal(halted.published, null);
  const fw = s.wishes.runFlywheelCycle(mid.wishId, { sovereignty: sov(g, 'G-wish') }); assert.equal(fw.halted, true); assert.equal(fw.error, 'HUMAN_EMERGENCY_STOP_ACTIVE'); assert.equal(fw.published, null);
  assert.equal(wishDirs(s.dataDir), n1, '紧停后零新增副作用');
  assert.equal(fs.existsSync(path.join(s.dataDir, 'converged_effects.json')), true); const tbl = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'converged_effects.json'), 'utf8')); assert.deepEqual(Object.keys(tbl), ['irr-1']);
});

test('F3 真实飞轮正收益：D2<D1、效应仅消费 1 次、签章可核验、user_data 与 v1 SHA 不变', () => {
  const s = setup(); const g = grant(s, 'G-fly'); const c = s.wishes.createWish({ wish: '记账本管预算', injectDefectConfig: DEFECT }); assert.ok(c.wishId); assert.ok(c.D > 0);
  const d = s.wdir(c.wishId); const u0 = sha(path.join(d, 'user_data.json')); const v0 = sha(path.join(d, 'versions/v1/app_config.json'));
  const r = s.wishes.runFlywheelCycle(c.wishId, { sovereignty: sov(g, 'G-fly'), effectId: 'fly-1', maxRounds: 1, budget: 1 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); assert.ok(r.D1 > 0); assert.ok(r.D2 < r.D1); assert.ok(r.netGain > 0); assert.equal(r.newVersionPublished, true); assert.equal(r.rounds.length, 1);
  assert.equal(r.userDataUntouched, true); assert.equal(sha(path.join(d, 'user_data.json')), u0); assert.equal(sha(path.join(d, 'versions/v1/app_config.json')), v0); assert.match(r.userDataSha256, /^[0-9a-f]{64}$/);
  assert.ok(r.coverage.counts && Array.isArray(r.coverage.shrinkages)); assert.equal(r.factSpace.newRevision, 2); assert.equal(r.factRevision, 2); assert.ok(r.factRevision > r.factSpace.prevRevision, 'F1：飞轮消费的是磁盘变更后递增的事实修订号'); assert.ok(r.factSpace.changedNodes.length > 0);
  const tbl = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'converged_effects.json'), 'utf8')); assert.equal(tbl['fly-1'].committed, true); assert.equal(tbl['fly-1'].seal.verdict.status, 'GREEN');
  const body = JSON.parse(tbl['fly-1'].seal.body); assert.equal(body.effectId, 'fly-1'); assert.equal(r.rounds[0].seal, tbl['fly-1'].seal.record.evidence.sig);
  const again = createComputeSpaceHub({ dataDir: s.dataDir }).dispatchEffectWithVerdict({ effectId: 'fly-1', action: 'write', payload: { wishId: c.wishId, round: 1 }, dataDir: s.dataDir, executor: () => { throw new Error('不得重复消费'); } });
  assert.equal(again.idempotentReplay, true); assert.equal(again.committed, true);
  const rec = tbl['fly-1'].seal; const v = verifyEvidence(s.dataDir, rec.record, { actualClaim: rec.body, actualDocContent: rec.body }); assert.equal(v.status, 'GREEN', JSON.stringify(v)); assert.equal(v.reason, 'verified_ed25519_seal'); // 独立加密验签：不再只比字符串
  assert.equal(verifyEvidence(s.dataDir, rec.record, { actualClaim: rec.body, actualDocContent: rec.body.replace('fly-1', 'fly-2') }).status, 'RED'); // 篡改一字节必红
  const r2 = s.wishes.runFlywheelCycle(c.wishId, { sovereignty: sov(g, 'G-fly'), effectId: 'fly-1', maxRounds: 1, budget: 1 }); // 同一入口、同一 effectId 重放：executor 不重跑，也不得崩
  assert.equal(r2.ok, true, JSON.stringify(r2).slice(0, 300)); assert.equal(r2.idempotentReplay, true); assert.equal(r2.newVersionPublished, false, '纯幂等重放未发布新版本'); assert.equal(r2.rounds[0].idempotentReplay, true); assert.equal(r2.rounds[0].D2, r.rounds[0].D2); assert.equal(r2.rounds[0].seal, r.rounds[0].seal); assert.equal(r2.rounds[0].version, r.rounds[0].version);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'converged_effects.json'), 'utf8'))), ['fly-1']); assert.equal(fs.existsSync(path.join(d, 'versions', 'v3')), false, '重放不得再演化出新版本'); assert.equal(sha(path.join(d, 'user_data.json')), u0);
});

test('F4 负收益与防空转：无差距即停、预算尽即停、无净收益回退、撤回经验重启仍生效、静态纪律', () => {
  const s = setup(); const c = s.wishes.createWish({ wish: '记账本管预算' }); assert.equal(c.ok, true); const d = s.wdir(c.wishId); const hubd = path.join(s.dataDir, 'converged_effects.json');
  const g0 = s.wishes.runFlywheelCycle(c.wishId, {}); assert.equal(g0.reason, 'NO_GAP_STOP'); assert.equal(g0.rounds.length, 0); assert.equal(g0.newVersionPublished, false); assert.equal(fs.existsSync(hubd), false);
  for (const o of [{ budget: 0 }, { maxRounds: 0 }]) { const b = s.wishes.runFlywheelCycle(c.wishId, o); assert.equal(b.reason, 'BUDGET_EXHAUSTED'); assert.equal(b.stopped, true); assert.equal(b.newVersionPublished, false); }
  const cfgP = path.join(d, 'app_config.json'); fs.writeFileSync(cfgP, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgP, 'utf8')), entries: [] })}\n`); // 配置混入账本字段：处理器修不了
  const cfg0 = sha(cfgP); const u0 = sha(path.join(d, 'user_data.json')); const pub0 = s.wishes.getWish(c.wishId).published;
  const neg = s.wishes.runFlywheelCycle(c.wishId, { maxRounds: 2, budget: 2 }); assert.equal(neg.ok, true); assert.equal(neg.reason, 'NO_NET_GAIN'); assert.equal(neg.rounds.length, 0); assert.equal(neg.newVersionPublished, false);
  assert.equal(sha(cfgP), cfg0); assert.equal(sha(path.join(d, 'user_data.json')), u0); assert.equal(s.wishes.getWish(c.wishId).published, pub0); assert.equal(fs.existsSync(path.join(d, 'versions', 'v2')), false); assert.equal(fs.existsSync(hubd), false);
  const hub1 = createComputeSpaceHub({ dataDir: s.dataDir }); const cands = ['targeted_fix', 'reset_all_config'];
  assert.equal(hub1.recordExperienceBelief({ expId: 'bad1', action: 'reset_all_config', weight: 5, dataDir: s.dataDir }).ok, true);
  assert.equal(hub1.chooseNextActionWithReflection({ task: 't', candidates: cands, dataDir: s.dataDir }).action, 'reset_all_config');
  const fw = s.wishes.runFlywheelCycle(c.wishId, { retractBadExpId: 'bad1', budget: 1, maxRounds: 1 }); assert.equal(fw.reflection.retract.ok, true); assert.notEqual(fw.reflection.next.action, 'reset_all_config');
  const s2 = createComputeSpaceHub({ dataDir: s.dataDir }).chooseNextActionWithReflection({ task: 't', candidates: cands, dataDir: s.dataDir }); // 重启新实例
  assert.notEqual(s2.action, 'reset_all_config'); assert.match(s2.reflectionReason, /bad1/);
  assert.equal(fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.mjs')).length, 91);
  for (const f of ['cage-app/wish_amplifier_engine.mjs', 'cage-app/exoskeleton_routes.mjs', 'tests/phase5_batch5a_e2e.test.mjs']) { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); assert.equal(t.includes('setInterval'), f.endsWith('e2e.test.mjs') ? t.includes('setInterval') : false, f); assert.equal(t.includes(['.split(', "'\\n'", ')'].join('')), false, f); }
});

const beliefs = (dataDir) => path.join(dataDir, 'experience_beliefs.json');
const withBad = (s) => { const c = s.wishes.createWish({ wish: '记账本管预算', injectDefectConfig: DEFECT }); assert.ok(c.wishId && c.D > 0); assert.equal(createComputeSpaceHub({ dataDir: s.dataDir }).recordExperienceBelief({ expId: 'bad1', action: 'reset_all_config', weight: 5, dataDir: s.dataDir }).ok, true); return c; };
const post = async (port, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test('F5 撤回经验先过主权门禁 + 反思真实改变选路 + 异常不伪装无收益 + 真实 HTTP', async (t) => {
  const s = setup(); const g = grant(s, 'G-ret'); const c = withBad(s); const b0 = sha(beliefs(s.dataDir));
  const blockedRetract = (over) => { const r = s.wishes.runFlywheelCycle(c.wishId, { retractBadExpId: 'bad1', maxRounds: 1, budget: 1, ...over }); assert.equal(r.ok, false); assert.equal(r.committed, false); assert.equal(sha(beliefs(s.dataDir)), b0, '未授权撤回绝不落盘'); assert.equal(r.reflection, undefined); return r; };
  assert.equal(blockedRetract({ sovereignty: sov({ grantId: 'grant-999' }, 'G-ret') }).failedStage, 'sovereignty_authority');
  assert.equal(blockedRetract({ sovereignty: sov(g, 'OTHER-GOAL') }).failedStage, 'sovereignty_goal_drift');
  assert.equal(blockedRetract({ requireSovereignty: true }).error, 'SOVEREIGNTY_REQUIRED');
  const nCreate = wishDirs(s.dataDir); const rq = s.wishes.createWish({ wish: '受管模式', requireSovereignty: true }); assert.equal(rq.ok, false); assert.equal(rq.error, 'SOVEREIGNTY_REQUIRED'); assert.equal(wishDirs(s.dataDir), nCreate);
  assert.equal(fs.existsSync(path.join(s.dataDir, 'converged_effects.json')), false, '被拦时没有任何效应落盘');
  // 对照：同输入，坏经验仍生效 -> reset_all_config；授权撤回后 -> targeted_fix（选路真实变化）
  const s0 = setup(); const c0 = withBad(s0); const before = s0.wishes.runFlywheelCycle(c0.wishId, { maxRounds: 1, budget: 1 }); assert.equal(before.ok, true, JSON.stringify(before).slice(0, 300)); assert.equal(before.reflection.next.action, 'reset_all_config'); assert.equal(before.rounds[0].selectedPath, 'reset_all_config');
  const after = s.wishes.runFlywheelCycle(c.wishId, { sovereignty: sov(g, 'G-ret'), retractBadExpId: 'bad1', maxRounds: 1, budget: 1 }); assert.equal(after.ok, true, JSON.stringify(after).slice(0, 300)); assert.equal(after.reflection.retract.ok, true); assert.notEqual(sha(beliefs(s.dataDir)), b0);
  assert.equal(after.reflection.next.action, 'targeted_fix'); assert.equal(after.rounds[0].selectedPath, 'targeted_fix'); assert.notEqual(after.rounds[0].selectedPath, before.rounds[0].selectedPath);
  // 非主权效应失败（坏账本）必须穿透，不得伪装成 NO_NET_GAIN
  const s3 = setup(); const c3 = s3.wishes.createWish({ wish: '记账本管预算', injectDefectConfig: DEFECT }); fs.writeFileSync(path.join(s3.dataDir, 'converged_effects.json'), '{坏账本', 'utf8'); const cfg3 = sha(path.join(s3.wdir(c3.wishId), 'app_config.json'));
  const eff = s3.wishes.runFlywheelCycle(c3.wishId, { maxRounds: 1, budget: 1 }); assert.equal(eff.ok, false); assert.equal(eff.stopReason, 'EFFECT_FAILED'); assert.equal(eff.failedStage, 'idempotency_store'); assert.notEqual(eff.reason, 'NO_NET_GAIN'); assert.equal(sha(path.join(s3.wdir(c3.wishId), 'app_config.json')), cfg3);
  // 撤回经验遇坏账本（非主权失败）：统一 EFFECT_FAILED，且经验零写入
  const s5 = setup(); const c5 = withBad(s5); fs.writeFileSync(path.join(s5.dataDir, 'converged_effects.json'), '{坏账本', 'utf8'); const b5 = sha(beliefs(s5.dataDir));
  const rr = s5.wishes.runFlywheelCycle(c5.wishId, { retractBadExpId: 'bad1', maxRounds: 1, budget: 1 }); assert.equal(rr.ok, false, JSON.stringify(rr).slice(0, 300)); assert.equal(rr.stopReason, 'EFFECT_FAILED'); assert.ok(!String(rr.failedStage).startsWith('sovereignty_')); assert.equal(rr.committed, false); assert.equal(sha(beliefs(s5.dataDir)), b5);
  // 真实 HTTP：createCageApp + POST /api/wish/flywheel
  const s4 = setup(); const g4 = grant(s4, 'G-http'); const c4 = withBad(s4); const app = createCageApp({ dataDir: s4.dataDir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] }); const { port } = await app.start(); t.after(() => app.stop());
  const hb0 = sha(beliefs(s4.dataDir)); const denied = await post(port, '/api/wish/flywheel', { wishId: c4.wishId, sovereignty: sov({ grantId: 'grant-999' }, 'G-http'), retractBadExpId: 'bad1', maxRounds: 1, budget: 1 });
  assert.equal(denied.status, 400); assert.equal(denied.body.ok, false); assert.equal(denied.body.failedStage, 'sovereignty_authority'); assert.equal(sha(beliefs(s4.dataDir)), hb0);
  const body = { wishId: c4.wishId, sovereignty: sov(g4, 'G-http'), retractBadExpId: 'bad1', effectId: 'http-1', maxRounds: 1, budget: 1 }; const ok = await post(port, '/api/wish/flywheel', body);
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300)); assert.equal(ok.body.ok, true); assert.ok(ok.body.D2 < ok.body.D1); assert.equal(ok.body.rounds[0].selectedPath, 'targeted_fix'); assert.equal(ok.body.factRevision, 2); assert.match(ok.body.rounds[0].seal, /^ed25519:/);
  const again = await post(port, '/api/wish/flywheel', body); assert.equal(again.status, 200, JSON.stringify(again.body).slice(0, 300)); assert.equal(again.body.idempotentReplay, true); assert.equal(again.body.rounds[0].D2, ok.body.rounds[0].D2);
});
