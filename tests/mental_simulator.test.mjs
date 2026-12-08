// tests/mental_simulator.test.mjs — 思维中间层：势面裁剪 / 换坐标跃迁 / 脑内反事实预演 / 行为树编译 / 回执校准 + 通电（简报插件 + 只读端点 + 接线体检）。全部夹具跑在 os.tmpdir()。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectPurposePotential, proposeCoordinateJump, simulatePathsCounterfactual, compileWinnerToBehaviorTree, calibrateSimulatorFromReceipt, derivePathsFromWorld } from '../core/mental_simulator.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { createWorldAtlas, upsertWorldNode, saveWorldAtlas, tickAtlas } from '../core/living_world_atlas.mjs';
import { reconcilePredictionsWithReceipts } from '../core/idle_worker.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `msim-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const ls = (d) => fs.readdirSync(d).sort().join('|');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

test('① 体量与纯度：核心 <=175 行、零 import、不碰盘；world_facade 没被改成认识它', () => {
  const src = read('core/mental_simulator.mjs'); const lines = src.split(/\r?\n/).length;
  assert.ok(lines <= 175, `mental_simulator ${lines} 行`);
  assert.ok(!/^\s*import\s/m.test(src) && !/\bimport\s*\(/.test(src) && !/\brequire\s*\(/.test(src), '零 import / 零 require');
  assert.ok(!/\bfs\b|readFileSync|writeFileSync/.test(src), '纯函数不读盘写盘');
  assert.ok(!read('core/world_facade.mjs').includes('mental_simulator'), 'world_facade.mjs 未动');
});

test('② 势面裁剪：分出视界内 / 视界外，residualR 显式列缺失前置与 sorry', () => {
  const worldNodes = [
    { id: 'A', pre: [], post: ['x'], reliability: 0.9 },
    { id: 'B', pre: ['x'], post: ['goal'], reliability: 0.9 },
    { id: 'C', pre: ['zzz'], post: ['goal'], reliability: 0.9 },
    { id: 'S', pre: [], post: ['goal'], isSorry: true },
    { id: 'Z', pre: [], post: ['unrelated'], reliability: 0.9 }, // 视界内但与目的无关：势能 0，不许进 frontier
  ];
  const r = projectPurposePotential({ worldNodes, goalPosts: ['goal'], knownFacts: ['x'] });
  const by = Object.fromEntries(r.nodes.map((n) => [n.id, n]));
  assert.deepEqual(r.horizon.sort(), ['A', 'B', 'Z']); assert.equal(by.Z.potential, 0);
  assert.equal(by.B.potential, 1); assert.equal(by.A.potential, 0.5, '离目标多一层，势能减半');
  assert.equal(by.C.inHorizon, false); assert.deepEqual(by.C.residualR, ['missing:zzz']);
  assert.deepEqual(by.S.residualR, ['sorry:S'], 'sorry 占坑永远不算已确认');
  assert.deepEqual(r.frontier, ['B', 'A']);
  assert.deepEqual(r.residualR.sort(), ['missing:zzz', 'sorry:S']);
  assert.equal(projectPurposePotential().reachableGoal, false, '空入参不崩');
  assert.equal(r.graphConnected, true, '有节点通向目标 → 图相连');
  const island = projectPurposePotential({ worldNodes: [{ id: 'Z', pre: [], post: ['unrelated'], reliability: 0.9 }], goalPosts: ['goal'], knownFacts: [] });
  assert.equal(island.graphConnected, false, '全部节点势能 0（没有任何路通向目标）→ 不算相连'); assert.equal(island.reachableGoal, false);
});

test('③ 换坐标跃迁：常规路全堵才触发，只借正交维度的辅助引理，最多 3 个', () => {
  const blocked = [{ id: 'B', tags: ['git'], domain: 'vcs', post: ['goal'] }];
  const worldNodes = [
    { id: 'B', domain: 'vcs', tags: ['git'], post: ['goal'], reliability: 0.9 },
    { id: 'D', domain: 'fs', tags: ['file'], post: ['goal'], reliability: 0.8, label: '直接改文件' },
    { id: 'E', domain: 'vcs', tags: ['git'], post: ['goal'], reliability: 0.9 },
    { id: 'F', domain: 'net', tags: ['http'], post: ['goal'], isSorry: true },
    { id: 'G', domain: 'net', tags: ['http'], post: ['other'], reliability: 0.9 },
  ];
  assert.equal(proposeCoordinateJump({ blockedRoutes: [], worldNodes, goalPosts: ['goal'] }).triggered, false, '没堵就不跃迁');
  const r = proposeCoordinateJump({ blockedRoutes: blocked, worldNodes, goalPosts: ['goal'] });
  assert.equal(r.triggered, true);
  assert.deepEqual(r.jumpCandidates.map((c) => c.id), ['D'], '同维度 E / sorry F / 不共享 post 的 G 都不算');
  assert.match(r.jumpCandidates[0].auxiliaryLemma, /fs.*直接改文件.*goal/);
  assert.deepEqual(r.jumpCandidates[0].orthogonalTags, ['file', 'fs']);
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `X${i}`, domain: `d${i}`, tags: [`t${i}`], post: ['goal'], reliability: 0.5 + i / 20 }));
  assert.equal(proposeCoordinateJump({ blockedRoutes: blocked, worldNodes: many, goalPosts: ['goal'] }).jumpCandidates.length, 3);
  assert.equal(proposeCoordinateJump({ blockedRoutes: blocked, worldNodes: [worldNodes[0], worldNodes[2]], goalPosts: ['goal'] }).exhausted, true);
});

const st = (action, reliability = 0.9, extra = {}) => ({ action, reliability, post: [`${action}_done`], ...extra });
test('④ 反事实预演：撞红线 / 不可逆 / 历史高失败率的死路被淘汰，选出安全最优', () => {
  const candidatePaths = [
    { id: 'safe', steps: [st('run_tests'), st('commit_patch')] },
    { id: 'safe_long', steps: [st('run_tests'), st('lint'), st('format'), st('commit_patch')] },
    { id: 'taboo', steps: [st('deploy_to_prod')] },
    { id: 'nuke', steps: [st('rm -rf /data')] },
    { id: 'flag', steps: [st('hard_reset', 0.9, { irreversible: true })] },
    { id: 'flaky', steps: [st('flaky_call')] },
    { id: 'empty', steps: [] },
  ];
  const receiptHistory = [1, 2, 3].map(() => ({ action: 'flaky_call', status: 500 }));
  const r = simulatePathsCounterfactual({ candidatePaths, tabooPatterns: [{ pattern: 'prod' }], receiptHistory });
  assert.equal(r.verdict, 'WINNER'); assert.equal(r.winner.id, 'safe', '同样安全时步骤越少期望越高');
  const why = Object.fromEntries(r.prunedReasons.map((p) => [p.id, p]));
  assert.equal(why.taboo.verdict, 'PRUNED_TABOO_OR_IRREVERSIBLE'); assert.match(why.taboo.reason, /命中负空间禁区:prod/);
  assert.equal(why.nuke.verdict, 'PRUNED_TABOO_OR_IRREVERSIBLE'); assert.match(why.nuke.reason, /不可逆/);
  assert.equal(why.flag.verdict, 'PRUNED_TABOO_OR_IRREVERSIBLE');
  assert.equal(why.flaky.verdict, 'PRUNED_HIGH_RISK', '同一动作历史上连挂 3 次，就算节点自称 0.9 也不信');
  assert.equal(why.empty.verdict, 'PRUNED_EMPTY');
  assert.ok(r.winner.predictedRisk <= 0.6 && r.winner.expectedValue > 0);
  assert.deepEqual(r.ranked.map((p) => p.id), ['safe', 'safe_long']);
  const none = simulatePathsCounterfactual({ candidatePaths: [candidatePaths[3]] });
  assert.deepEqual([none.winner, none.verdict], [null, 'NO_SAFE_PATH']);
  assert.equal(simulatePathsCounterfactual({ candidatePaths: [candidatePaths[0]], maxRisk: 0.01 }).verdict, 'NO_SAFE_PATH', 'maxRisk 真起作用');
});

test('④b 空 action 不与无名回执串通：5 条无 action 失败回执 + 无 action 且 reliability 0.9 的步骤 → 风险严格 0.1', () => {
  const receiptHistory = [1, 2, 3, 4, 5].map(() => ({ status: 500 }));
  const r = simulatePathsCounterfactual({ candidatePaths: [{ id: 'anon', steps: [{ reliability: 0.9 }] }], receiptHistory });
  assert.equal(r.verdict, 'WINNER', JSON.stringify(r.prunedReasons)); assert.equal(r.winner.predictedRisk, 0.1);
  const named = simulatePathsCounterfactual({ candidatePaths: [{ id: 'n', steps: [st('real_act')] }], receiptHistory });
  assert.equal(named.winner.predictedRisk, 0.1, '有名动作也不被无名回执污染');
  const same = simulatePathsCounterfactual({ candidatePaths: [{ id: 'n', steps: [st('real_act')] }], receiptHistory: [1, 2, 3].map(() => ({ action: 'real_act', status: 500 })) });
  assert.ok(same.prunedReasons.some((p) => p.id === 'n') || same.winner.predictedRisk > 0.5, '同名回执仍然生效');
});

test('⑤ 行为树编译：Selector[Sequence{pre,steps,rollback}, fallback]；无胜者拒绝编译', () => {
  const winner = { id: 'w', pre: ['repo_clean'], steps: [{ action: 'build', post: ['built'] }, { action: 'ship', pre: ['built', 'signed'], post: ['shipped'], verifyHook: 'check:ship' }] };
  const r = compileWinnerToBehaviorTree(winner, { fallbackPlan: { steps: [{ action: 'manual_ship' }] } });
  assert.equal(r.ok, true); assert.equal(r.tree.type, 'Selector'); assert.equal(r.tree.children.length, 2);
  const [main, fb] = r.tree.children;
  assert.equal(main.type, 'Sequence'); assert.deepEqual(main.pre, ['repo_clean', 'signed'], '步骤间自产的 built 不算外部前置');
  assert.deepEqual(main.steps.map((s) => [s.action, s.verifyHook]), [['build', 'verify:built'], ['ship', 'check:ship']]);
  assert.deepEqual(main.rollback, ['undo:ship', 'undo:build'], '回滚逆序');
  assert.equal(fb.type, 'Sequence'); assert.equal(fb.steps[0].action, 'manual_ship');
  assert.deepEqual(compileWinnerToBehaviorTree(winner).tree.children[1].type, 'Action', '没兜底就升级给人');
  assert.deepEqual([compileWinnerToBehaviorTree(null).ok, compileWinnerToBehaviorTree({ id: 'x', steps: [] }).error], [false, 'NO_WINNER']);
});

test('⑥ 预测误差校准：预测稳却真实 500 → surpriseSignal，并给出反哺世界模型的学习信号', () => {
  const bad = calibrateSimulatorFromReceipt({ pathId: 'p', predictedRisk: 0.1, action: 'ship' }, { status: 500, action: 'ship' });
  assert.equal(bad.surpriseSignal, true); assert.equal(bad.direction, 'OVER_OPTIMISTIC'); assert.equal(bad.predictionError, 0.9);
  assert.deepEqual([bad.learning.target, bad.learning.pathId, bad.learning.action], ['world_model_reliability', 'p', 'ship']); assert.ok(bad.learning.delta < 0);
  const ok = calibrateSimulatorFromReceipt({ predictedRisk: 0.1 }, { payload: { status: 200 } });
  assert.deepEqual([ok.surpriseSignal, ok.direction, ok.learning, ok.predictionError], [false, 'CALIBRATED', null, 0.1]);
  const pess = calibrateSimulatorFromReceipt({ predictedRisk: 0.9 }, { status: 200 });
  assert.deepEqual([pess.surpriseSignal, pess.direction], [true, 'OVER_PESSIMISTIC']); assert.ok(pess.learning.delta > 0);
  assert.equal(calibrateSimulatorFromReceipt({ predictedRisk: 0.9 }, { status: 502 }).surpriseSignal, false, '预测会挂且真挂了=校准');
  assert.deepEqual([calibrateSimulatorFromReceipt(null, {}).ok, calibrateSimulatorFromReceipt({}, null).error], [false, 'INVALID_CALIBRATION_INPUT']);
});

test('⑦ 候选路径反推：沿 pre 拉最可靠生产者成链，拉不到的前置记 unresolved', () => {
  const worldNodes = [
    { id: 'build', pre: [], post: ['built'], reliability: 0.9 }, { id: 'build2', pre: [], post: ['built'], reliability: 0.5 },
    { id: 'ship', pre: ['built', 'cert'], post: ['shipped'], reliability: 0.9 },
  ];
  const r = derivePathsFromWorld({ worldNodes, goalPosts: ['shipped'] });
  assert.equal(r.paths.length, 1); assert.deepEqual(r.paths[0].steps.map((s) => s.nodeId), ['build', 'ship']); assert.deepEqual(r.paths[0].unresolved, ['cert']);
  assert.equal(derivePathsFromWorld({ worldNodes, goalPosts: ['shipped'], knownFacts: ['built', 'cert'] }).paths[0].steps.length, 1, '已知事实不重复拉');
});

function seedAtlas(dir) {
  const atlas = createWorldAtlas();
  const put = (id, o) => assert.equal(upsertWorldNode(atlas, 'ops', { id, ref: `ref:${id}`, sourceTier: 'physical_test', ...o }).ok, true);
  put('compile_step', { label: 'compile bundle', action: 'run_build', post: ['built'], tags: ['ci'] });
  put('deploy_app', { label: 'deploy app', action: 'deploy_app', pre: ['built'], post: ['deployed'], tags: ['cd'] });
  put('wipe_app', { label: 'deploy app by wipe', action: 'rm -rf dist', post: ['deployed'], tags: ['fs'] });
  saveWorldAtlas(path.join(dir, 'world_atlas.json'), atlas);
}

test('⑧ 通电：简报插件经 effect_bus 注入 [思维预演·脑内沙盘]（unroutedCount===0）；缺图谱不污染、可热拔插、不写盘', (t) => {
  const out = mk('brief'); const ws = mk('ws'); t.after(rm(out, ws));
  const ctx = { workspace: ws, dataDir: out, task: '请 deploy app 到线上', toolForm: { toolIds: [], modes: [], pruned: { selected: 0, registry: 0 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' }, calibLine: '' };
  assert.ok(!assembleBriefViaEffectBus(ctx).brief.includes('[思维预演·脑内沙盘]'), '没有图谱就没有这一段');
  assert.equal(ls(out), '', '缺图谱时插件不许建文件');
  seedAtlas(out); const before = fs.readFileSync(path.join(out, 'world_atlas.json'));
  const r = assembleBriefViaEffectBus(ctx);
  assert.match(r.brief, /\[思维预演·脑内沙盘\] 胜出:via:deploy_app/);
  assert.match(r.brief, /Sequence\(run_build→deploy_app\)/);
  assert.match(r.brief, /via:wipe_app\[PRUNED_TABOO_OR_IRREVERSIBLE\]/, '不可逆死路被点名淘汰');
  assert.ok(r.injectedBriefSections.includes('思维预演·脑内沙盘'), JSON.stringify(r.injectedBriefSections));
  assert.equal(r.busAudit.unroutedCount, 0, JSON.stringify(r.busAudit));
  assert.ok(!assembleBriefViaEffectBus(ctx, { disabledPlugins: ['mental_simulator'] }).brief.includes('[思维预演·脑内沙盘]'), '可热拔插');
  assert.ok(!assembleBriefViaEffectBus({ ...ctx, task: 'zzz qqq' }).brief.includes('[思维预演·脑内沙盘]'), '任务没点到目的态=空');
  assert.ok(before.equals(fs.readFileSync(path.join(out, 'world_atlas.json'))) && ls(out) === 'world_atlas.json', '插件只读不写盘');
});

test('⑨ 通电：GET /api/world/mental-sim 返回 200 且不写盘；接线体检全空', async (t) => {
  const dd = mk('http'); t.after(rm(dd));
  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(async () => { await app.stop(); });
  const base = `http://127.0.0.1:${port}/api/world/mental-sim`;
  const before = ls(dd); // 网关启动自带 backups / warden_token 等文件，只比请求前后
  const e = await fetch(base); const ej = await e.json();
  assert.deepEqual([e.status, ej.ok, ej.readOnly, ej.nodeCount, ej.counterfactual.verdict, ej.behaviorTree.ok], [200, true, true, 0, 'NO_SAFE_PATH', false]);
  assert.equal(ls(dd), before, '缺图谱时端点不许新建文件');
  seedAtlas(dd); const snap = ls(dd); const bytes = fs.readFileSync(path.join(dd, 'world_atlas.json'));
  const res = await fetch(`${base}?goal=deployed&blocked=deploy_app`); const j = await res.json();
  assert.equal(res.status, 200); assert.equal(j.nodeCount, 3);
  assert.equal(j.counterfactual.winner.id, 'via:deploy_app');
  assert.equal(j.counterfactual.prunedReasons.find((p) => p.id === 'via:wipe_app').verdict, 'PRUNED_TABOO_OR_IRREVERSIBLE');
  assert.equal(j.behaviorTree.tree.type, 'Selector'); assert.equal(j.behaviorTree.tree.children[0].type, 'Sequence');
  assert.equal(j.potential.reachableGoal, true);
  assert.equal(j.jump.triggered, true); assert.deepEqual(j.jump.jumpCandidates.map((c) => c.id), ['wipe_app'], '堵了 deploy_app 就借正交维度 fs');
  assert.equal(ls(dd), snap, 'GET 不写盘、不新增文件'); assert.ok(bytes.equals(fs.readFileSync(path.join(dd, 'world_atlas.json'))), 'GET 0 字节写盘');
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual(h, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, JSON.stringify(h));
  assert.ok(Array.isArray(j.reconcile.corrections) && j.reconcile.ok === true && j.reconcile.matchedCount === 0, '端点透出对账结果（无回执=空对账）');
});

test('⑩ 闭环：预演 0.9 稳过 → 真实回执 500 → surprise → corrections 喂回活世界模型后 reliability 真实下降', () => {
  const rc = (o) => ({ seq: 7, kind: 'gateway_forward', model: 'm1', status: 200, hash: 'abcdef0123456789abcdef', ...o });
  const pred = { id: 'exec:gateway_forward:m1', domain: 'gateway_runtime', action: 'gateway_forward', predictedRisk: 0.1 };
  const r = reconcilePredictionsWithReceipts([pred], [rc({ status: 500 })]);
  assert.deepEqual([r.ok, r.matchedCount, r.surpriseCount], [true, 1, 1]); assert.ok(r.meanError >= 0.8, String(r.meanError));
  const c = r.corrections[0];
  assert.deepEqual([c.supports, c.surpriseSignal, c.priority, c.sourceTier, c.domain, c.id, c.action], [false, true, 'high', 'physical_test', 'gateway_runtime', pred.id, 'gateway_forward']);
  const atlas = createWorldAtlas();
  assert.equal(upsertWorldNode(atlas, pred.domain, { id: pred.id, action: pred.action, ref: 'receipt#6:aaaaaaaaaaaa', sourceTier: 'physical_test', supports: true }).ok, true);
  const before = atlas.worlds.gateway_runtime.nodes[pred.id].reliability; assert.ok(before > 0.5, String(before));
  for (const x of r.corrections) assert.equal(upsertWorldNode(atlas, x.domain, x).ok, true);
  tickAtlas(atlas, { now: 1 });
  const after = atlas.worlds.gateway_runtime.nodes[pred.id].reliability;
  assert.ok(after < before, `预演错 → 回执打脸 → 降权：${before} → ${after}`);
  const cal = calibrateSimulatorFromReceipt(pred, rc({ status: 500 }));
  assert.deepEqual([cal.surpriseSignal, cal.atlasFeedback.supports, cal.atlasFeedback.sourceTier, cal.atlasFeedback.id, cal.atlasFeedback.action], [true, false, 'physical_test', pred.id, 'gateway_forward']);
  assert.ok(cal.atlasFeedback.surpriseDelta < 0 && /^surprise:receipt#7:abcdef012345$/.test(cal.atlasFeedback.ref), JSON.stringify(cal.atlasFeedback));
  assert.equal(calibrateSimulatorFromReceipt({ predictedRisk: 0.1 }, { status: 200 }).atlasFeedback, null, '没意外就没有反哺载荷');
  const hit = reconcilePredictionsWithReceipts([pred], [rc({ status: 200 })]); // 预测对：不报 surprise，但仍计入误差
  assert.deepEqual([hit.matchedCount, hit.surpriseCount, hit.corrections.length, hit.meanError], [1, 0, 0, 0.1]);
  const byTrace = reconcilePredictionsWithReceipts([{ ...pred, traceId: 'T2' }], [rc({ traceId: 'T1', status: 500 }), rc({ traceId: 'T2', seq: 8, status: 200 })]);
  assert.deepEqual([byTrace.matchedCount, byTrace.surpriseCount], [1, 0], 'traceId 精确配对优先于 action');
  const forged = reconcilePredictionsWithReceipts([pred], [rc({ status: 500, hash: '' }), { status: 500, kind: 'gateway_forward' }]);
  assert.deepEqual([forged.matchedCount, forged.surpriseCount, forged.meanError], [0, 0, 0], '没有网关 hash 的回执不算数');
  assert.deepEqual(reconcilePredictionsWithReceipts(null, undefined), { ok: true, matchedCount: 0, surpriseCount: 0, meanError: 0, corrections: [] });
});

test('⑪ 体量与接线：idle_worker <=150 行零 import；mental_simulator <=175；world_facade 未动；体检全空', () => {
  const iw = read('core/idle_worker.mjs'); const ms = read('core/mental_simulator.mjs');
  assert.ok(iw.split(/\r?\n/).length <= 150 && ms.split(/\r?\n/).length <= 175, `${iw.split(/\r?\n/).length}/${ms.split(/\r?\n/).length}`);
  assert.ok(!/^\s*import\s/m.test(iw) && !/\bimport\s*\(/.test(iw), 'idle_worker 零相对 import');
  assert.ok(!/mental_simulator|reconcilePredictions/.test(read('core/world_facade.mjs')), 'world_facade.mjs 未动');
  assert.ok(read('cage-app/admin_api.mjs').includes('reconcilePredictionsWithReceipts('), '端点真调用，不是孤儿');
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual(h, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] }, JSON.stringify(h));
});
