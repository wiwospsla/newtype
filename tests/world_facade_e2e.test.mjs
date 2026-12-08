// tests/world_facade_e2e.test.mjs — world_facade 端到端真实集成（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorldFacade, checkArchitectureHealth } from '../core/world_facade.mjs';
import { addAntiChain, addTaboo } from '../core/negative_space.mjs';
import { createWorldModel } from '../core/world_model_bt.mjs';
import { hydrateStructures } from '../tools/hydrate_structures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `facade-${n}-`));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('world_facade.mjs 不超过 220 行且不 import cage-app/tools', () => {
  const src = fs.readFileSync(path.join(here, '..', 'core', 'world_facade.mjs'), 'utf8');
  assert.ok(src.split('\n').length <= 220, `facade 行数 ${src.split('\n').length}`);
  assert.ok(!/from\s+['"]\.\.\/(cage-app|tools)\//.test(src));
});

test('端到端：导入图谱 → planTurn → verifyAndCommit → runSleep → 架构体检', () => {
  const dir = tmp('e2e');
  const facade = createWorldFacade(dir);

  // ① 立体导入：两条同签名重复规则（供睡眠合并）+ 一条被 hot 阻断的规则
  facade.ingest([
    { id: 'r_fix', domain: 'ops', scenario: 'db', preStates: ['db_up'], action: 'restart', postStates: ['db_ok'], confidence: 0.9 },
    { id: 'r_fix_dup', domain: 'ops', scenario: 'db', preStates: ['db_up'], action: 'restart', postStates: ['db_ok'], confidence: 0.5 },
    { id: 'r_hot', domain: 'ops', scenario: 'db', preStates: ['db_up'], action: 'hot_patch', postStates: ['db_ok'], counters: ['hot'] },
  ]);
  assert.ok(['Domain', 'Scenario', 'CausalRule'].every((l) => [...facade.graph.nodes.values()].some((n) => n.layer === l)), '必须四层里至少三层真实存在');

  // ② planTurn：混乱域掩码 + 负空间剪死路 + UCB 排序 + 多跳因果路径
  addAntiChain(dir, { pre: ['db_up'], action: 'restart_hard', failReason: '上次硬重启拖垮库' });
  addTaboo(dir, { pattern: 'rm -rf', reason: '禁止递归删除' });
  const chains = [
    { id: 'c_restart', tool: 'restart', pre: ['db_up'] },
    { id: 'c_read', tool: 'read_file', pre: ['db_up', 'path_known'], prior: 0.9 },
    { id: 'c_big', tool: 'write_big_code', pre: ['spec'] },
    { id: 'c_drop', tool: 'restart', action: 'restart_hard', pre: ['db_up'] },
  ];
  const plan = facade.planTurn({ userText: '线上崩溃了，紧急止血', preState: ['db_up', 'hot'], chains, goalState: 'db_ok' });
  assert.equal(plan.ok, true); assert.equal(plan.envelopeVer, 1);
  assert.equal(plan.scenario.macro.cynefinDomain, 'chaotic');
  assert.ok(plan.scenario.micro.prunedByMask.some((p) => p.id === 'c_big'), '混乱域挡写大代码');
  assert.ok(plan.scenario.micro.prunedByNegative.some((p) => p.id === 'c_drop'), '负空间砍死路');
  assert.deepEqual(plan.ranked.map((r) => r.id).sort(), ['c_read', 'c_restart']);
  assert.ok(plan.ranked.every((r) => Number.isFinite(r.score)), 'UCB 分数必须是数');
  assert.ok(plan.toolMask.deny.includes('write_big_code'));
  assert.ok(plan.causalPath.blockedDeadEnds.includes('r_hot'), 'hot 状态下 r_hot 是死路');
  assert.ok(plan.causalPath.bestPath.includes('r_fix') || plan.causalPath.bestPath.includes('r_fix_dup'));
  assert.equal(plan.causalPath.bestPath.at(-1), 'db_ok');

  // ③ verifyAndCommit：无反例拒收 / 反例+实测未过 → REFUTED 也落账 / 连续成功 3 次晋升
  const rejected = facade.verifyAndCommit({ hypothesis: '重启能修好', falsifier: '', groundTruth: { passed: true, newEvidence: true } });
  assert.equal(rejected.ok, false); assert.equal(rejected.reason, 'REJECTED_NO_FALSIFIER');
  assert.ok(!fs.existsSync(path.join(dir, 'decisions.jsonl')), '被拒收的绝不落账');

  const noTruth = facade.verifyAndCommit({ hypothesis: '重启能修好', falsifier: '重启后仍 5xx', groundTruth: { newEvidence: true } });
  assert.equal(noTruth.ok, false); assert.equal(noTruth.reason, 'REJECTED_NO_GROUND_TRUTH', 'passed 不是布尔必须拒收');

  const refuted = facade.verifyAndCommit({ hypothesis: '硬重启能修好', falsifier: '重启后仍 5xx', groundTruth: { passed: false, actualOutcome: '仍 5xx', newEvidence: true }, bucket: 'fix', chainId: 'c_drop', expIds: ['exp-9'] });
  assert.equal(refuted.status, 'REFUTED'); assert.equal(refuted.row.success, false);

  const combo = ['read', 'patch'];
  for (let i = 0; i < 3; i++) {
    const ok = facade.verifyAndCommit({
      hypothesis: `先读后补丁能修好 #${i}`, falsifier: '补丁后测试仍红', expectedOutcome: '测试全绿',
      groundTruth: { passed: true, actualOutcome: '全绿', newEvidence: true },
      bucket: 'fix', chainId: 'read', expIds: ['exp-1', 'exp-2'], pre: ['db_up'], action: combo, post: ['db_ok'],
    });
    assert.equal(ok.committed, true); assert.equal(ok.status, 'CONFIRMED');
  }
  const rows = fs.readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[1].expIds, ['exp-1', 'exp-2'], 'decisions.jsonl 必须带实际引用的 expIds');
  assert.deepEqual(rows[1].pre, ['db_up']);

  // ④ runSleep：B 层晋升兼容格式短链 + MDL 合并重复规则 + 退化回滚
  const wm = createWorldModel({ door: 'closed' }).defineRule('open', { pre: { door: 'closed' }, effect: { door: 'open' } });
  const nodesBefore = facade.graph.nodes.size;
  const slept = facade.runSleep({ worldModel: wm });
  assert.equal(slept.promoted, 1);
  assert.equal(slept.consolidated, true); assert.equal(slept.rolledBack, false);
  assert.ok(slept.mdlAfter < slept.mdlBefore, 'MDL 必须下降');
  assert.ok(facade.graph.nodes.size < nodesBefore && !facade.graph.nodes.has('r_fix_dup'), '低置信重复规则被并掉');
  assert.ok(facade.planTurn({ userText: '修库', preState: ['db_up'], chains: [], goalState: 'db_ok' }).causalPath.bestPath, '压缩后因果可达必须保持');

  const sc = readJson(path.join(dir, 'short_chains.json'));
  assert.equal(sc.length, 1);
  for (const k of ['id', 'name', 'pre', 'steps', 'post', 'fallback', 'contentHash']) assert.ok(k in sc[0], `短链缺字段 ${k}`);
  assert.deepEqual(sc[0].steps, combo); assert.deepEqual(sc[0].pre, ['db_up']); assert.deepEqual(sc[0].post, ['db_ok']);
  const snap = readJson(path.join(dir, 'policy_snapshot.json'));
  assert.deepEqual(snap.shortChains, [combo], '快照里的短链必须是步骤数组');

  // 与 hydrate_structures 互不覆盖：灌装后 ab_loop 晋升的短链必须还在
  hydrateStructures(dir);
  const after = readJson(path.join(dir, 'short_chains.json'));
  assert.ok(after.some((c) => c.contentHash === sc[0].contentHash), 'hydrate 重灌不许抹掉 ab_loop 晋升的短链');

  // 退化回滚：注入一个会砍断因果边的坏压缩器
  const g = facade.graph;
  const edgesBefore = g.edges.length;
  const bad = facade.runSleep({ compress: (gr) => { gr.edges = gr.edges.filter((e) => e.relation !== 'causes'); return 1; } });
  assert.equal(bad.rolledBack, true); assert.equal(bad.consolidated, false);
  assert.ok(bad.lostPairs.length > 0);
  assert.equal(g.edges.length, edgesBefore, '回滚后边数必须原样');
  assert.ok(g.edges.some((e) => e.relation === 'causes'));
});

test('checkArchitectureHealth 抓得出人造反向耦合与孤儿，干净树放行', () => {
  const root = tmp('health');
  const w = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  w('core/a.mjs', "import { b } from './b.mjs';\nexport const a = b;\n");
  w('core/b.mjs', 'export const b = 1;\n');
  w('core/bad.mjs', "import { x } from '../cage-app/x.mjs';\nexport const bad = x;\n");
  w('core/lonely.mjs', 'export const lonely = 1;\n');
  w('cage-app/x.mjs', "import { a } from '../core/a.mjs';\nimport { bad } from '../core/bad.mjs';\nexport const x = a + bad;\n");
  w('cage-app/proxy.mjs', "import { x } from './x.mjs';\nexport const p = x;\n"); // 真实入口：a/b/bad 经它可达，lonely 不可达
  const r = checkArchitectureHealth(root);
  assert.equal(r.ok, false);
  assert.deepEqual(r.reverseDeps.map((d) => [d.file, d.forbidden]), [['core/bad.mjs', 'cage-app']]);
  assert.deepEqual(r.orphans, ['core/lonely.mjs']);

  fs.rmSync(path.join(root, 'core', 'lonely.mjs'));
  fs.writeFileSync(path.join(root, 'core', 'bad.mjs'), 'export const bad = 1;\n');
  const clean = checkArchitectureHealth(root);
  assert.deepEqual(clean, { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});

test('真实仓库体检（只报告，不当场判死）', () => {
  const r = checkArchitectureHealth(path.join(here, '..'));
  console.log(`REAL_HEALTH ok=${r.ok} reverseDeps=${JSON.stringify(r.reverseDeps)} orphans=${JSON.stringify(r.orphans)}`);
  assert.ok(Array.isArray(r.reverseDeps) && Array.isArray(r.orphans));
});
