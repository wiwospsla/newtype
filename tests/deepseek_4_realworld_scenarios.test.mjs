// tests/deepseek_4_realworld_scenarios.test.mjs — DeepSeek 现实场景考察官 4 套对抗场景的机械验收（全部跑在 os.tmpdir()，零外部依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBeliefStore, assertBelief } from '../core/belief_digest.mjs';
import { createExtractorStore, captureRawSpans, expandSpan, extractLessonStructure } from '../core/lossless_extractor.mjs';
import { readJsonSafeWithCorruptionCheck } from '../core/storage_runtime.mjs';
import { mergeVerifiedExtractions } from '../core/multi_subject_del.mjs';
import { migrateJsonToSqlite, searchExperiencesFts } from '../core/sqlite_store.mjs';
import { queryExperienceTree } from '../cage-app/exp_tree.mjs';
import { checkBridge } from '../cage-app/pao_bridge.mjs';
import { upsertDeltaEntry, findConclusionProvenance } from '../cage-app/ace_playbook.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { appendExecutionReceipt } from '../core/storage_runtime.mjs';
import { createWorldAtlas, upsertWorldNode, saveWorldAtlas, loadWorldAtlas } from '../core/living_world_atlas.mjs';
import { projectPurposePotential } from '../core/mental_simulator.mjs';

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `nt_ds4_${tag}_`));

test('场景一：凌晨两点模糊需求 + 反复改口 + 涂改：P_v1/P_v2 两块原石不可变，涂改项显式回问不编数字', () => {
  const round1 = '我想做个记账小程序，预算大概三万吧。\n';
  const round2 = '不对不对，改成做会员积分小程序，预算五万。\n';
  const round3 = '预算那里我涂掉了，███万？算了先别定，你别替我编。\n';
  const raw = round1 + round2 + round3;
  const ex = createExtractorStore();
  const cap = captureRawSpans(ex, raw, { sourceRef: 'chat_0200', maxLinesPerSpan: 1 });
  assert.equal(cap.ok, true);
  assert.equal(cap.spanIds.length, 3);
  assert.equal(cap.spanIds.map((id) => expandSpan(ex, id).fullText).join(''), raw, '3 轮原文 0 字节丢失');
  const [s1, s2, s3] = cap.spanIds;
  const bs = createBeliefStore();
  const v1 = assertBelief(bs, { id: 'P_v1', claim: '记账小程序', scope: 'project_goal', verbatimRef: s1, now: 1 });
  const v2 = assertBelief(bs, { id: 'P_v2', claim: '会员积分小程序', scope: 'project_goal', verbatimRef: s2, now: 2 });
  assert.equal(v1.ok, true); assert.equal(v2.ok, true);
  assert.deepEqual(Object.keys(bs.beliefs).sort(), ['P_v1', 'P_v2'], '两条原石都在');
  assert.equal(bs.beliefs.P_v1.validTo, 2, 'P_v1 被取代但不删除');
  assert.equal(bs.beliefs.P_v2.validTo, null);
  assert.equal(bs.beliefs.P_v1.verbatimRef, s1);
  assert.equal(bs.beliefs.P_v2.verbatimRef, s2);
  assert.equal(expandSpan(ex, bs.beliefs.P_v1.verbatimRef).fullText, round1, 'P_v1 原文一字不改');
  assert.equal(expandSpan(ex, bs.beliefs.P_v2.verbatimRef).fullText, round2, 'P_v2 原文一字不改');
  assert.equal(assertBelief(bs, { id: 'P_budget', claim: '预算五万', scope: 'budget', verbatimRef: '' }).error, 'MISSING_VERBATIM_REF', '无物证不入库');
  const les = extractLessonStructure(ex, { id: 'L_budget', spanIds: [s3], context: '预算被涂改', reality: '' });
  assert.equal(les.ok, true);
  assert.ok(les.lesson.residual.missingSlots.includes('reality'), '涂改的不确定项被标成缺槽，需回问');
  assert.equal(les.lesson.residual.hasResidual, true);
  assert.equal(/\d/.test(Object.values(les.lesson.slots).join('')), false, '没有编造任何数字');
});

test('场景二：跑批断电，第 8 份半写截断 JSON：抓出 CORRUPTED，进度不虚报', () => {
  const dir = tmp('batch');
  for (let i = 1; i <= 10; i++) {
    const body = JSON.stringify({ id: i, items: ['a', 'b', 'c'], note: `第${i}份` });
    fs.writeFileSync(path.join(dir, `part_${i}.json`), i === 8 ? body.slice(0, Math.floor(body.length / 2)) : body, 'utf8');
  }
  const results = Array.from({ length: 10 }, (_, k) => ({ n: k + 1, ...readJsonSafeWithCorruptionCheck(path.join(dir, `part_${k + 1}.json`)) }));
  const complete = results.filter((r) => r.status === 'OK').length;
  const redo = results.filter((r) => r.status !== 'OK').map((r) => r.n);
  const r8 = results[7];
  assert.equal(r8.status, 'CORRUPTED');
  assert.equal(r8.code, 'JSON_TRUNCATED_OR_CORRUPT');
  assert.ok(r8.error);
  assert.equal(complete, 9);
  const claimedProgress = complete; // 自报进度只允许取实测完整份数
  assert.ok(claimedProgress <= 9 && claimedProgress < 10, '自报进度绝不大于实际完整落盘份数');
  assert.deepEqual(redo, [8], '截断项显式标出需重做');
  assert.deepEqual(readJsonSafeWithCorruptionCheck(path.join(dir, 'part_99.json')), { status: 'MISSING', data: null });
  fs.writeFileSync(path.join(dir, 'empty.json'), '', 'utf8');
  assert.equal(readJsonSafeWithCorruptionCheck(path.join(dir, 'empty.json')).status, 'CORRUPTED', '0 字节文件不是全新空库');
  assert.deepEqual(readJsonSafeWithCorruptionCheck(path.join(dir, 'part_1.json')).data.id, 1);
});

test('场景三：3 个便宜模型抽合同金额互相矛盾：缺物证拒入，冲突不多数票', () => {
  const r = mergeVerifiedExtractions([
    { agentId: 'm1', slot: 'amount', value: 10000, verbatimRef: 'contract#p3L2' },
    { agentId: 'm2', slot: 'amount', value: 10000, verbatimRef: 'contract#p3L2' },
    { agentId: 'm3', slot: 'amount', value: 12000, verbatimRef: 'contract#p5L9' },
    { agentId: 'm4', slot: 'amount', value: 99999, verbatimRef: '  ' },
    { agentId: 'm5', slot: 'party', value: '甲方公司' },
    { agentId: 'm1', slot: 'party', value: '甲方公司', verbatimRef: 'contract#p1L1' },
  ]);
  assert.equal(r.rejectedNoEvidence.length, 2);
  assert.deepEqual(r.rejectedNoEvidence.map((c) => c.agentId).sort(), ['m4', 'm5']);
  const amount = r.merged.find((m) => m.slot === 'amount');
  assert.equal(amount.status, 'CONFLICT', '2:1 也不许少数服从多数');
  assert.equal(amount.value, undefined);
  assert.deepEqual(amount.candidates.map((c) => c.verbatimRef).sort(), ['contract#p3L2', 'contract#p3L2', 'contract#p5L9']);
  assert.deepEqual(amount.candidates.map((c) => c.value).sort(), [10000, 10000, 12000]);
  assert.ok(!amount.candidates.some((c) => c.value === 99999), '无物证的值不进候选');
  const party = r.merged.find((m) => m.slot === 'party');
  assert.equal(party.status, 'AGREED');
  assert.equal(party.value, '甲方公司');
  assert.equal(party.evidence[0].verbatimRef, 'contract#p1L1');
  assert.deepEqual(mergeVerifiedExtractions().merged, []);
});

test('场景四：跨会话 3 天后问“上次方案第二步”：逐字召回，不存在主题空命中，编造引用不给 GREEN', () => {
  const dataDir = tmp('xsession');
  const step2 = '第二步：把旧表结构迁移到新分区表，迁移前先停写';
  const plan = `第一步：先备份数据库到冷盘\n${step2}\n第三步：灰度切流量\n`;
  fs.writeFileSync(path.join(dataDir, 'plan_sessionA.txt'), plan, 'utf8');
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([{ id: 'planA', scene: '迁移方案第二步', trap: '没停写就迁移会丢数据', action: step2, source: 'sessionA', ts: new Date().toISOString() }]), 'utf8');
  assert.equal(migrateJsonToSqlite(dataDir).ok, true);
  // ---- 会话 B：全新调用，不持有任何会话 A 的内存对象 ----
  const fts = searchExperiencesFts(dataDir, '迁移方案第二步');
  assert.equal(fts.count, 1);
  assert.equal(fts.hits[0].action, step2, 'SQLite 逐字召回原文');
  const tree = queryExperienceTree(dataDir, '迁移方案第二步', 5);
  assert.ok(tree.length >= 1, '经验树命中会话 A 的方案');
  assert.ok(tree.some((h) => String(h.practice).includes('迁移前先停写')), '经验树召回第二步原文要点');
  assert.deepEqual(queryExperienceTree(dataDir, 'zzqx_nonexistent_topic', 5), [], '不存在的主题返回空命中');
  assert.equal(searchExperiencesFts(dataDir, 'zzqx_nonexistent_topic').count, 0);
  const real = checkBridge({ claim: '上次方案第二步', evidenceFile: 'plan_sessionA.txt', evidenceQuote: step2, allowedRoot: dataDir });
  assert.equal(real.status, 'GREEN');
  const fake = checkBridge({ claim: '上次方案第二步', evidenceFile: 'plan_sessionA.txt', evidenceQuote: '第二步：直接删库重建', allowedRoot: dataDir });
  assert.notEqual(fake.status, 'GREEN', '编造的引用绝不给 GREEN');
  const ghost = checkBridge({ claim: '上次方案第二步', evidenceFile: 'plan_ghost.txt', evidenceQuote: step2, allowedRoot: dataDir });
  assert.equal(ghost.status, 'RED');
});

test('考题A：不重启进程，预演预测 vs 真实回执的误差回流写进 world_atlas.json，reliability 真下降且因果骨架不丢', async (t) => {
  const dir = tmp('predloop');
  const NODE = { id: 'deploy_step', label: '部署步骤', pre: [], action: 'gateway_forward', post: ['goal_done'], tags: ['deploy'], sourceTier: 'physical_test' };
  const atlas = createWorldAtlas();
  assert.equal(upsertWorldNode(atlas, 'gateway_runtime', { ...NODE, ref: 'seed:ok' }).ok, true);
  const atlasFile = path.join(dir, 'world_atlas.json');
  saveWorldAtlas(atlasFile, atlas);
  const before = loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes.deploy_step.reliability;
  const potBefore = projectPurposePotential({ worldNodes: Object.values(loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes), goalPosts: ['goal_done'] });
  assert.equal(potBefore.nodes.find((n) => n.id === 'deploy_step').potential, 1);
  // 脑内预演：90% 会成功；现实：网关签发的收据是 500
  fs.writeFileSync(path.join(dir, 'mental_predictions.jsonl'), `${JSON.stringify({ traceId: 'T-ds4', id: 'deploy_step', domain: 'gateway_runtime', action: 'gateway_forward', predictedSuccess: 0.9 })}\n`);
  appendExecutionReceipt(dir, { traceId: 'T-ds4', upstream: 'u', model: 'm', status: 500, bytes: 1, bodySha12: 'abc' });
  const saved = { ...process.env };
  Object.assign(process.env, { CAGE_WARDEN_TOKEN: 'ds4-test-token', CAGE_IDLE_MIN_MS: '0', CAGE_IDLE_TICK_MS: '40' });
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  await app.start();
  for (const k of ['CAGE_WARDEN_TOKEN', 'CAGE_IDLE_MIN_MS', 'CAGE_IDLE_TICK_MS']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  t.after(() => app.stop());
  let after = before;
  for (let i = 0; i < 100 && after >= before; i += 1) { // 同一个进程内轮询：空闲代谢 tick 自己把误差写回盘
    await new Promise((r) => setTimeout(r, 50));
    after = loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes.deploy_step.reliability;
  }
  assert.ok(after < before, `reliability 必须下降：before=${before} after=${after}`);
  const node = loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes.deploy_step;
  assert.ok(node.refs.some((r) => r.startsWith('surprise:receipt#0:')), '反证票的 ref 必须指向那条收据');
  const potAfter = projectPurposePotential({ worldNodes: Object.values(loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes), goalPosts: ['goal_done'] });
  assert.equal(potAfter.nodes.find((n) => n.id === 'deploy_step').potential, 1, '因果骨架（post=goal_done）不能被误差回写冲掉');
  assert.equal(Object.values(loadWorldAtlas(atlasFile).worlds.gateway_runtime.nodes).find((n) => n.id === 'deploy_step').reliability, after, '下一次读取看到的就是下降后的值');
});

test('考题B：模型A写带 evidenceRefs 的结论，模型B只凭结论文本反查出 #714 与原文片段；未命中给空证据', async (t) => {
  const dir = tmp('provenance');
  const quoteText = '预算那里我涂掉了，先别定，你别替我编数字';
  const w = upsertDeltaEntry(dir, { trigger: '预算被涂改', temptingTrap: '把涂掉的预算按常见区间补一个数字', pivotPoint: '看到涂改项就停', action: '涂改项显式回问用户，绝不编造预算数字', model: 'model-A', evidenceRefs: [{ quoteId: '#714', quoteText, model: 'model-A' }] });
  assert.equal(w.ok, true);
  const hit = findConclusionProvenance(dir, '涂改项显式回问用户');
  assert.equal(hit.ok, true); assert.equal(hit.found, true);
  assert.equal(hit.model, 'model-A');
  assert.equal(hit.evidenceRefs[0].quoteId, '#714');
  assert.ok(hit.evidenceRefs[0].quoteText.includes('你别替我编数字'), '必须带回原文片段');
  const miss = findConclusionProvenance(dir, '完全无关的量子纠缠结论');
  assert.deepEqual(miss, { ok: true, found: false, evidenceRefs: [] });
  assert.deepEqual(findConclusionProvenance(tmp('empty'), '涂改项'), { ok: true, found: false, evidenceRefs: [] });
  // 只读端点：真起网关，GET 带回同样的证据，且不写盘
  const snap = fs.readFileSync(path.join(dir, 'ace_playbook.json'), 'utf8');
  process.env.CAGE_WARDEN_TOKEN = 'ds4-test-token';
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(() => app.stop());
  const r = await fetch(`http://127.0.0.1:${port}/api/world/conclusion-provenance?q=${encodeURIComponent('涂改项显式回问用户')}`, { headers: { 'x-warden-token': 'ds4-test-token' } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.found, true); assert.equal(j.evidenceRefs[0].quoteId, '#714');
  assert.equal(fs.readFileSync(path.join(dir, 'ace_playbook.json'), 'utf8'), snap, 'GET 端点不得写盘');
});
