// tests/three_pillars.test.mjs — 三大承重引擎实测（全部跑在 os.tmpdir()，零外部 npm 依赖）
// ① core/sqlite_store.mjs：原生 SQLite WAL + FTS5，经验迁移零丢失、可重复迁移、中文全文检索、FTS 不可用退回 LIKE
// ② cage-app/prediction_gate.mjs：受限枚举预测封存 → 下一句打回即 PREDICTION_ERROR → 自动编译 Standing Policy 物理剥写
//    → 同线索 5 次不复发（≥80%）晋升 LEARNED → 纯发泄骂词不误记 → 过严可回滚 → Envelope 12 位验签
// ③ tools/planner_dag.mjs：post O(1) 索引 + pre 递归展开（循环检测）拼出带 fallback 的 DAG、缺口三分法、五维 Pareto 剪枝、
//    三层学习 ΔW = η_d·r·s 与 η_d 自调
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { openCageDb, migrateJsonToSqlite, searchExperiencesFts, sqliteStoreStats } from '../core/sqlite_store.mjs';
import {
  PREDICT_INTENTS, cueFingerprint, createEnvelope, verifyEnvelope, commitPreActionPrediction,
  evaluateNextTurnError, rollbackPolicy, matchStandingPolicies, readStandingPolicies, PREDICT_FILE,
} from '../cage-app/prediction_gate.mjs';
import { behaviorLockPlugin } from '../cage-app/builtin_locks.mjs';
import { buildPostIndex, stitchDagPlan, paretoPrune, updateThreeLayerLearning, LEARNING_EPS, ETA_MIN, ETA_MAX } from '../tools/planner_dag.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

process.env.CAGE_WARDEN_TOKEN = 'three-pillars-warden-token';
const NEW_DIR = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `three-pillars-${tag}-`));

/* ============================ ① 原生 SQLite WAL + FTS5 统一底座 ============================ */
test('引擎 1：SQLite(WAL)+FTS5 —— 迁移零丢失、可重复迁移、中文全文检索、FTS 不可用退回 LIKE', (t) => {
  const dir = NEW_DIR('sqlite');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const exps = Array.from({ length: 60 }, (_, i) => ({
    id: `EXP-${String(i + 1).padStart(3, '0')}`,
    scene: i % 2 ? `服务挂了报错排查 第${i}例` : `在 Windows 解压带中文文件名的压缩包 第${i}例`,
    trap: i % 3 ? '直接用系统自带 tar 会静默丢文件' : '重启了当没事发生',
    howToSucceed: '先核文件数再看日志，最后才改配置',
    verificationGrade: 'GREEN', source: '单元测试', createdAt: '2026-12-03T00:00:00.000Z',
  }));
  const jsonFile = path.join(dir, 'experiences_data.json');
  fs.writeFileSync(jsonFile, JSON.stringify(exps), 'utf8');
  const before = fs.readFileSync(jsonFile, 'utf8');

  // ① 首次迁移：条数一条不差，FTS 与主表条数一致，原 JSON 一个字节没动
  const m1 = migrateJsonToSqlite(dir);
  assert.equal(m1.migrated, 60, '首次必须 60 条全部搬进库');
  assert.equal(m1.totalInDb, 60);
  assert.equal(m1.ftsRows, 60, 'FTS 必须与主表条数一致');
  assert.equal(m1.ftsReady, true);
  assert.equal(fs.readFileSync(jsonFile, 'utf8'), before, '原 experiences_data.json 必须一个字节都不动');

  // ② 再迁一次：INSERT OR IGNORE 幂等，不重复、不丢、不涨
  const m2 = migrateJsonToSqlite(dir);
  assert.equal(m2.migrated, 0, '第二次迁移不许再插重复行');
  assert.equal(m2.totalInDb, 60);
  assert.equal(m2.ftsReady, true);

  // ③ WAL 真的开了 + 三张表都在（experiences / policies / envelopes）
  const stats = sqliteStoreStats(dir);
  assert.equal(stats.exists, true);
  assert.equal(stats.journalMode.toLowerCase(), 'wal', '必须开 WAL 模式');
  assert.equal(stats.wal, true, 'WAL 边车文件必须存在');
  assert.deepEqual({ e: stats.experiences, f: stats.ftsRows, p: stats.policies, v: stats.envelopes }, { e: 60, f: 60, p: 0, v: 0 });
  const db = openCageDb(dir);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all().map((r) => r.name);
  db.close();
  for (const tb of ['experiences', 'experiences_fts', 'policies', 'envelopes']) assert.ok(tables.includes(tb), `必须建出 ${tb}`);

  // ④ 中文全文检索（FTS5）：连续汉字串也能命中（单字切片 + 短语查询）
  const hit = searchExperiencesFts(dir, '中文', 5);
  assert.equal(hit.ok, true);
  assert.equal(hit.engine, 'fts5', '中文检索必须走 FTS5');
  assert.ok(hit.count > 0 && hit.count <= 5);
  assert.match(hit.hits[0].scene, /中文/);
  assert.ok(searchExperiencesFts(dir, '丢文件', 3).hits.every((h) => /丢文件/.test(h.trap)), '跨字段短语也要命中');
  assert.equal(searchExperiencesFts(dir, '完全不存在的东西xyz', 3).count, 0);
  assert.equal(searchExperiencesFts(dir, '', 3).ok, false, '空查询直接说空，不瞎召回');

  // ⑤ FTS 表被打掉时平滑退回 LIKE（检索面永不瘫）
  const db2 = new DatabaseSync(path.join(dir, 'cage_store.sqlite'));
  db2.exec('DROP TABLE experiences_fts');
  db2.close();
  const like = searchExperiencesFts(dir, '报错排查', 4);
  assert.equal(like.engine, 'like', 'FTS 不可用时必须退回 LIKE');
  assert.ok(like.count > 0 && /报错排查/.test(like.hits[0].scene));
});

/* ============================ ② 预测误差 → Standing Policy + Envelope ============================ */
test('引擎 2：受限枚举预测封存 + 打回即 PREDICTION_ERROR + 自动编译 Standing Policy 物理剥写 + 5 次不复发晋升 LEARNED', (t) => {
  const dir = NEW_DIR('gate');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cue = '帮我把这份报表写成代码跑一遍';
  const fp = cueFingerprint(cue);
  assert.equal(fp.length, 12, '线索指纹必须是 12 位');
  assert.equal(cueFingerprint('帮我把这份报表，写成代码跑一遍！'), fp, '换个标点必须落到同一条线索');

  // ① 受限枚举：只准四个意图，别的直接拒
  assert.deepEqual(PREDICT_INTENTS, ['search_only', 'audit_only', 'execute_code', 'stop_hold']);
  assert.throws(() => commitPreActionPrediction(dir, { cueFingerprint: fp, predictIntent: 'write_everything' }), /invalid_predict_intent/);
  const c1 = commitPreActionPrediction(dir, { cueFingerprint: fp, predictIntent: 'execute_code', predictUserReaction: '满意', predictExit: 0 });
  assert.equal(c1.ok, true);
  assert.equal(c1.commit.predictionHash.length, 12, '预测封存哈希必须 12 位');
  assert.equal(c1.commit.status, 'PENDING');
  assert.ok(c1.pending >= 1);

  // ② 下一句就是硬信号：质问越权 → PREDICTION_ERROR，并立刻编译成生效策略
  const bad = evaluateNextTurnError(dir, { nextUserText: '谁允许你写代码？我只要搜索结果' });
  assert.equal(bad.error, true);
  assert.equal(bad.code, 'PREDICTION_ERROR');
  assert.equal(bad.mask, 'STRIP_WRITE_TOOLS', '预测意图是 execute_code，被打回就该剥写工具');
  assert.equal(bad.policy.status, 'ACTIVE');
  assert.equal(bad.trials, 1);
  assert.equal(bad.nonRecurrenceRate, 0, '进一次门就错一次，不复发率必须是 0');
  assert.match(bad.notes[0], /PREDICTION_ERROR=1/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, PREDICT_FILE), 'utf8'))[0].status, 'ERROR', '这一笔封存必须结案成 ERROR');

  // ③ 策略真的同步进了 SQLite policies 表
  assert.equal(sqliteStoreStats(dir).policies, 1, '策略必须同步进 SQLite policies 表');

  // ④ 物理执法：behaviorLockPlugin 进门命中策略 → 写工具从 tools 列表物理剥离 + traceNotes 曝光不复发率
  const mkBody = () => ({
    model: 'test-model', messages: [{ role: 'user', content: cue }],
    tools: [{ type: 'function', function: { name: 'write_file' } }, { type: 'function', function: { name: 'edit_file' } }, { type: 'function', function: { name: 'run_bash' } }, { type: 'function', function: { name: 'web_search' } }],
  });
  const body = mkBody();
  const ctx = { body, protocol: 'openai', dataDir: dir, state: {}, upstream: 'test-upstream', req: { headers: {} }, cageMode: 'enforce' };
  behaviorLockPlugin.onRequest(ctx);
  assert.deepEqual(body.tools.map((x) => x.function.name), ['web_search'], '命中 STRIP_WRITE_TOOLS 必须物理剥掉全部写/执行工具');
  assert.equal(ctx.standingStripped, 'STRIP_WRITE_TOOLS');
  assert.ok(Array.isArray(ctx.traceNotes) && ctx.traceNotes.some((n) => /Standing Policy 命中/.test(n) && /不复发率/.test(n)), '白盒 traceNotes 必须曝光命中策略与不复发率');

  // ⑤ 同线索再次进门且无误差：trials 累加，只有 trials>=5 且不复发率>=0.8 才晋升 LEARNED
  const rounds = [];
  for (let i = 0; i < 4; i++) {
    commitPreActionPrediction(dir, { cueFingerprint: fp, predictIntent: 'execute_code' });
    rounds.push(evaluateNextTurnError(dir, { nextUserText: '好，继续按这个来' }));
  }
  assert.deepEqual(rounds.map((r) => r.trials), [2, 3, 4, 5]);
  assert.equal(rounds[0].policy.status, 'ACTIVE', '只进门 2 次还不许晋升');
  assert.equal(rounds[3].code, 'POLICY_PROMOTED');
  assert.equal(rounds[3].policy.status, 'LEARNED');
  assert.equal(rounds[3].nonRecurrenceRate, 0.8, '5 次进门 1 次错 → 0.8');
  assert.ok(readStandingPolicies(dir).some((p) => p.status === 'LEARNED'));

  // ⑥ 纯发泄骂词（没否定断言）不误记；带否定的骂词才算打回
  const cleanDir = NEW_DIR('gate-vent');
  t.after(() => fs.rmSync(cleanDir, { recursive: true, force: true }));
  const cue2 = '先只帮我搜一下资料';
  commitPreActionPrediction(cleanDir, { cueFingerprint: cueFingerprint(cue2), predictIntent: 'search_only' });
  const vent = evaluateNextTurnError(cleanDir, { nextUserText: '你他妈真是个蠢货' });
  assert.equal(vent.error, false, '纯发泄骂词没有否定断言，不许误记成预测误差');
  assert.equal(vent.code, 'NO_POLICY');
  assert.equal(readStandingPolicies(cleanDir).length, 0, '误记了就会凭空长出策略，必须一条都没有');
  // 换个线索：只有输出没有查证 → 打回 → FORCE_SEARCH_FIRST
  const cue3 = '这个报错到底怎么修';
  commitPreActionPrediction(cleanDir, { cueFingerprint: cueFingerprint(cue3), predictIntent: 'search_only' });
  const ventNeg = evaluateNextTurnError(cleanDir, { nextUserText: '真蠢，又漏了，根本没查' });
  assert.equal(ventNeg.error, true, '骂词 + 否定断言必须算打回');
  assert.equal(ventNeg.mask, 'FORCE_SEARCH_FIRST');
  // 强制锁搜索：tools 里挑一个查证工具锁成 tool_choice
  const body2 = { model: 'test-model', messages: [{ role: 'user', content: cue3 }], tools: [{ type: 'function', function: { name: 'write_file' } }, { type: 'function', function: { name: 'web_search' } }] };
  const ctx2 = { body: body2, protocol: 'openai', dataDir: cleanDir, state: {}, upstream: 'test-upstream', req: { headers: {} }, cageMode: 'enforce' };
  behaviorLockPlugin.onRequest(ctx2);
  assert.ok(body2.tools.some((x) => x.function.name === 'web_search'), 'FORCE_SEARCH_FIRST 必须留着查证工具可用');
  assert.equal(ctx2.standingStripped, undefined, 'FORCE_SEARCH_FIRST 这条策略本身不剥写工具（此时若少了写工具，是步级门禁在管，不是这条策略）');
  assert.equal(body2.tool_choice?.function?.name, 'web_search', '命中 FORCE_SEARCH_FIRST 必须把 tool_choice 锁成查证工具');
  assert.equal(ctx2.standingForcedTool, 'web_search');
  assert.match(body2.messages[0].content, /STANDING_POLICY/);

  // ⑦ 退出码与预测不符同样是 PREDICTION_ERROR
  const exitDir = NEW_DIR('gate-exit');
  t.after(() => fs.rmSync(exitDir, { recursive: true, force: true }));
  commitPreActionPrediction(exitDir, { cueFingerprint: cueFingerprint('跑一下测试'), predictIntent: 'audit_only', predictExit: 0 });
  const exitBad = evaluateNextTurnError(exitDir, { nextUserText: '好', exitCode: 1, expectedExit: 0 });
  assert.equal(exitBad.error, true, '真实退出码 ≠ 预测退出码必须报预测误差');
  assert.match(exitBad.policy.lastError.reason, /exit 1/);

  // ⑧ 过严回滚：状态转 ROLLED_BACK，进门不再命中
  const rb = rollbackPolicy(dir, fp);
  assert.equal(rb.ok, true);
  assert.equal(rb.status, 'ROLLED_BACK');
  assert.equal(matchStandingPolicies(dir, fp).hits.length, 0, '回滚后进门不许再命中剥写');
  assert.equal(rollbackPolicy(dir, 'nope-not-exist').ok, false);

  // ⑨ Envelope 契约：12 位签名 + 被动手就验不过
  const env = createEnvelope({ id: 'step-1', parentHash: 'abc', pre: ['有原始数据'], post: ['有报表'], fallback: ['c-alt'], predictionCommit: { predictionHash: c1.commit.predictionHash }, evidence: [{ kind: 'chain_post', value: ['有报表'] }] });
  assert.equal(env.sig.length, 12, 'Envelope 签名必须 12 位');
  assert.equal(env.ver, 1);
  assert.equal(verifyEnvelope(env).ok, true);
  assert.equal(verifyEnvelope({ ...env, post: ['被偷改的产物'] }).code, 'SIGNATURE_MISMATCH', '改任何字段都必须验签失败');
  assert.equal(verifyEnvelope(null).code, 'BAD_ENVELOPE');
});

/* ============================ ③ 大包规划层 DAG 拼贴 + 三层学习 ============================ */
test('引擎 3：post O(1) 索引 + pre 递归展开拼 DAG + 缺口三分法 + 五维 Pareto 剪枝 + 三层学习 ΔW=η·r·s', (t) => {
  const chains = [
    { id: 'c-fetch', pre: [], post: ['有原始数据'], actions: ['拉数据'], successRate: 0.9, risk: 0.2, load: 0.3, info: 0.85 },
    { id: 'c-sum', pre: ['有原始数据'], post: ['有汇总表'], actions: ['清洗', '汇总'], successRate: 0.85 },
    { id: 'c-report-a', pre: ['有汇总表'], post: ['有报表'], actions: ['生成报表A'], successRate: 0.9, risk: 0.25, load: 0.3, info: 0.8 },
    { id: 'c-report-b', pre: ['有汇总表'], post: ['有报表'], actions: ['生成报表B'], successRate: 0.95, risk: 0.75, load: 0.8, info: 0.92 },
    { id: 'c-report-c', pre: ['有汇总表'], post: ['有报表'], actions: ['生成报表C'], successRate: 0.4, risk: 0.8, load: 0.8, info: 0.3 },
  ];
  // ① post O(1) 倒排索引：一条产物一查就到，多产物链进多条
  const index = buildPostIndex(chains);
  assert.equal(index.get('有报表').length, 3, 'post 索引必须把产出同一种产物的链都收到一起');
  assert.equal(index.get('有汇总表')[0].id, 'c-sum');
  assert.equal(buildPostIndex([{ id: 'm', post: ['x', 'y'] }]).get('y')[0].id, 'm', '多产物链必须每个产物都能查到');

  // ② 从目的态递归展开 pre 子目标，按执行顺序拼出 DAG，末节点带 fallback
  const plan = stitchDagPlan({ goalPost: '有报表', currentState: [], chains });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.primary.nodes.map((n) => n.id), ['c-fetch', 'c-sum', 'c-report-a'], 'pre 不满足就递归当子目标展开，顺序必须是先补前置再产出');
  assert.ok(plan.primary.nodes[2].fallback.includes('c-report-b'), '同产物候选必须记成 fallback（走不通就换）');
  assert.ok(plan.primary.nodes.every((n) => verifyEnvelope(n.envelope).ok), '每个规划节点必须打包成能验签的标准 Envelope');

  // ③ 五维 Pareto：被支配的路径剪掉并记清被谁支配，主路径 + 互不支配备选集
  assert.ok(plan.pareto.pruned.length >= 1, '被支配路径必须剪掉');
  assert.ok(plan.pareto.pruned.every((p) => p.dominatedBy.length > 0), '剪掉的原因必须写清被谁支配');
  assert.ok(plan.alternatives.length >= 1, '高成功率但高代价的备选互不支配，必须留在备选集里');
  assert.ok(plan.alternatives.every((a) => a.total > 0 && a.nodes.length > 0));
  // 主路径与备选路径都不许是「被支配」的那条
  const prunedIds = new Set(plan.pareto.pruned.map((p) => p.id));
  assert.ok(!prunedIds.has(plan.primary.id));

  // ④ 缺口三分法：缺链=能力（自己合成）、缺数据=信息（自己去查），都绝不问用户
  const cap = stitchDagPlan({ goalPost: '有报表', chains: [chains[2]] });
  assert.equal(cap.gaps.capability.length, 1);
  assert.equal(cap.gaps.capability[0].handledBy, 'agent_synthesize');
  assert.equal(cap.gaps.capability[0].type, 'capability');
  assert.equal(cap.gaps.information.length, 0);
  assert.equal(cap.questions.length, 0, '能力缺口绝不问用户');
  const info = stitchDagPlan({ goalPost: '有报表', chains: [{ id: 'c-r', pre: ['有销量数据'], post: ['有报表'] }] });
  assert.equal(info.gaps.information.length, 1);
  assert.equal(info.gaps.information[0].handledBy, 'agent_query');
  assert.equal(info.gaps.capability.length, 0);
  assert.equal(info.questions.length, 0, '信息缺口也自己去查，不问用户');

  // ⑤ 只有「多条等价价值冲突」才问用户一次
  const tie = buildPostIndex([]) && stitchDagPlan({
    goalPost: '有报表',
    chains: [{ id: 'x1', pre: [], post: ['有报表'], successRate: 0.7, risk: 0.3, load: 0.3, info: 0.6 }, { id: 'x2', pre: [], post: ['有报表'], successRate: 0.7, risk: 0.3, load: 0.3, info: 0.6 }],
  });
  assert.equal(tie.gaps.value.length, 1, '两条价值完全等价、互不支配才构成价值缺口');
  assert.equal(tie.questions.length, 1, '价值缺口只问这一次');
  assert.equal(tie.questions[0].handledBy, 'user_choose_once');
  assert.equal(tie.questions[0].type, 'value');
  assert.deepEqual(tie.questions[0].options.slice().sort(), ['path-1', 'path-2']);

  // ⑥ 循环检测：A 要 B 且 B 要 A，绝不死循环，缺口照实上报
  const cyc = stitchDagPlan({ goalPost: '有甲', chains: [{ id: 'a', pre: ['有乙'], post: ['有甲'] }, { id: 'b', pre: ['有甲'], post: ['有乙'] }] });
  assert.equal(cyc.ok, true);
  assert.ok(cyc.gaps.capability.length >= 1, '循环挡住的缺口必须如实报成能力缺口');
  assert.equal(cyc.questions.length, 0);

  // ⑦ 空目标诚实拒绝，绝不编一条计划
  assert.equal(stitchDagPlan({ goalPost: '' }).ok, false);
  // ⑧ userPrefs 指定回避的链不参与拼贴
  const avoid = stitchDagPlan({ goalPost: '有报表', chains, userPrefs: { avoidIds: ['c-report-a'] } });
  assert.ok(!avoid.primary.nodes.some((n) => n.id === 'c-report-a'), 'userPrefs 说别用的链不许再选');

  // ⑨ Pareto 剪枝函数本身：互不支配都留、被支配剪掉
  const p1 = { id: 'p1', score: { P: 0.9, C: 0.9, O: 0.1, L: 0.1, I: 0.9 } };
  const p2 = { id: 'p2', score: { P: 0.8, C: 0.8, O: 0.2, L: 0.2, I: 0.8 } };
  const p3 = { id: 'p3', score: { P: 0.95, C: 0.5, O: 0.6, L: 0.6, I: 0.5 } };
  const pr = paretoPrune([p1, p2, p3]);
  assert.deepEqual(pr.frontierIds.sort(), ['p1', 'p3'], '互不支配的两条都留');
  assert.deepEqual(pr.pruned, [{ id: 'p2', dominatedBy: ['p1'] }]);

  // ⑩ 三层学习：ΔW = η_d × r × s；低重复度标 learnable:false；η 按收敛快慢自调并夹在 [0.02, 0.8]
  const state = {};
  const u1 = updateThreeLayerLearning(state, { domain: '写小说', chainId: 'k1', repeatCount: 1, signal: 1 });
  assert.equal(u1.deltaW, Number((u1.etaBefore * 1 * 1).toFixed(6)), 'ΔW 必须严格等于 η_d × r × s');
  assert.equal(u1.learnable, false, '重复度 1 的情境学不动，必须明确标 learnable:false');
  assert.equal(u1.weight, 0, '学不动就不许假装学到（权重不许涨）');
  assert.ok(u1.etaNext < u1.etaBefore, '这次没变快 → 学习率往下调');
  const u2 = updateThreeLayerLearning(state, { domain: '报销', chainId: 'k2', repeatCount: 10, signal: 1, convergedFaster: true });
  assert.equal(u2.learnable, true);
  assert.equal(u2.weight, Number((u2.etaBefore * 10 * 1).toFixed(6)), '重复度够高时权重按 η·r·s 累加');
  assert.ok(u2.etaNext > u2.etaBefore, '这次收敛变快 → 学习率往上调');
  const u3 = updateThreeLayerLearning(state, { domain: '报销', chainId: 'k2', repeatCount: 10, signal: -1 });
  assert.ok(u3.deltaW < 0, '被拒绝时信号为 −1，ΔW 必须为负（往回收）');
  assert.ok(u3.deltaW === Number((u3.etaBefore * 10 * -1).toFixed(6)));
  const deepState = {};
  let deep = null;
  for (let i = 0; i < 80; i++) deep = updateThreeLayerLearning(deepState, { domain: 'd', chainId: 'k', repeatCount: 5, signal: 1, convergedFaster: true });
  assert.ok(deep.etaNext <= ETA_MAX && deep.etaNext >= ETA_MIN, 'η 必须夹在 [0.02, 0.8] 里，不许爆掉');
  assert.equal(deepState.domains.d.eta, ETA_MAX, '一路变快就该顶到上限');
  assert.ok(LEARNING_EPS > 0);
});

/* ============================ 三件套：后端薄接口（真实 HTTP） ============================ */
function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), 'x-warden-token': process.env.CAGE_WARDEN_TOKEN, ...headers } },
      (res) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') })); });
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}

test('三件套后端：GET /api/prediction-policies 只读免口令 + POST /api/sqlite/migrate 要口令 + rollback 要口令 + POST /api/plan-dag 免写口令只算不写', async (t) => {
  const dataDir = NEW_DIR('http');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([
    { id: 'EXP-001', scene: '在 Windows 解压带中文文件名的压缩包', trap: '系统自带 tar 丢文件', howToSucceed: '换 MSYS tar 再核对', verificationGrade: 'GREEN' },
  ]), 'utf8');
  const app = createCageApp({ upstream: 'http://127.0.0.1:1/v1', dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  // ① 只读策略视图：免口令（显式清空 x-warden-token）就拿到策略表 + SQLite 底座统计
  const view = await reqJson(port, 'GET', '/api/prediction-policies', null, { 'x-warden-token': '' });
  assert.equal(view.status, 200);
  const vd = JSON.parse(view.text);
  assert.equal(vd.ok, true);
  assert.ok(Array.isArray(vd.policies));
  assert.equal(vd.stats.exists, false, '还没迁移时如实说库不存在，绝不偷偷建库');
  assert.ok(!view.text.includes(process.env.CAGE_WARDEN_TOKEN), '只读视图里一个字节口令都不许有');

  // ② 迁移：没口令 403，带口令 200，条数一致，且原 JSON 仍在
  assert.equal((await reqJson(port, 'POST', '/api/sqlite/migrate', {}, { 'x-warden-token': '' })).status, 403, '迁移必须过管理口令');
  const mig = await reqJson(port, 'POST', '/api/sqlite/migrate', {});
  assert.equal(mig.status, 200);
  const md = JSON.parse(mig.text);
  assert.equal(md.migrated, 1);
  assert.equal(md.totalInDb, 1);
  assert.equal(md.ftsReady, true);
  assert.equal(md.stats.journalMode.toLowerCase(), 'wal');
  assert.ok(fs.existsSync(path.join(dataDir, 'experiences_data.json')));

  // ③ 回滚：没口令 403；不存在的指纹 404；真实指纹 200 且状态转 ROLLED_BACK
  const fp = cueFingerprint('把这个写成代码');
  commitPreActionPrediction(dataDir, { cueFingerprint: fp, predictIntent: 'execute_code' });
  evaluateNextTurnError(dataDir, { nextUserText: '谁允许你写代码' });
  assert.equal((await reqJson(port, 'POST', '/api/prediction-policies/rollback', { fingerprint: fp }, { 'x-warden-token': '' })).status, 403);
  assert.equal((await reqJson(port, 'POST', '/api/prediction-policies/rollback', { fingerprint: 'nope' })).status, 404);
  const rb = await reqJson(port, 'POST', '/api/prediction-policies/rollback', { fingerprint: fp });
  assert.equal(rb.status, 200);
  assert.equal(JSON.parse(rb.text).status, 'ROLLED_BACK');
  const after = JSON.parse((await reqJson(port, 'GET', '/api/prediction-policies', null, { 'x-warden-token': '' })).text);
  assert.equal(after.policies[0].status, 'ROLLED_BACK');
  assert.equal(after.policies[0].mask, 'STRIP_WRITE_TOOLS');
  assert.equal(after.stats.policies, 1, '策略回滚也要同步进 SQLite');

  // ④ /api/plan-dag：免写口令，只读只算，返回主路径 + 备选 + Pareto + 缺口三分法，且绝不落任何文件
  const filesBefore = fs.readdirSync(dataDir).sort().join(',');
  const dag = await reqJson(port, 'POST', '/api/plan-dag', {
    goalPost: '有报表',
    chains: [{ id: 'a1', pre: [], post: ['有报表'], actions: ['直接出报表'], successRate: 0.6 },
      { id: 'a2', pre: ['有数据'], post: ['有报表'], actions: ['先补数据'], successRate: 0.9 },
      { id: 'a3', pre: [], post: ['有数据'], actions: ['拉数据'] }],
  }, { 'x-warden-token': '' });
  assert.equal(dag.status, 200, 'plan-dag 刻意免写口令：0 经验用户点一下就能看');
  const dd = JSON.parse(dag.text);
  assert.equal(dd.ok, true);
  assert.ok(dd.primary && Array.isArray(dd.primary.nodes));
  assert.ok(Array.isArray(dd.pareto.frontier) && dd.pareto.frontier.length >= 1);
  assert.ok(dd.gaps && Array.isArray(dd.gaps.capability) && Array.isArray(dd.gaps.information) && Array.isArray(dd.gaps.value));
  assert.ok(Array.isArray(dd.questions));
  assert.ok(dd.primary.nodes.every((n) => verifyEnvelope(n.envelope).ok), 'HTTP 出来也必须是能验签的 Envelope');
  assert.equal(fs.readdirSync(dataDir).sort().join(','), filesBefore, '只读预览绝不许写任何文件');
  // ⑤ /api/dossier 能力清单里必须能看见这三大引擎
  const dossier = JSON.parse((await reqJson(port, 'GET', '/api/dossier')).text);
  const capText = dossier.capabilities.join('\n');
  for (const kw of ['Standing Policy', 'SQLite(WAL) + FTS5', 'planner_dag.mjs']) assert.ok(capText.includes(kw), `/api/dossier 能力清单必须写明 ${kw}`);
  assert.equal(typeof dossier.stats.predictionPolicies, 'number');
  assert.equal(typeof dossier.sqlite.experiences, 'number');
});
