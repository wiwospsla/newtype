// tests/examiner_blanks_coldstart_and_rollback.test.mjs — 考官两块全盘空白：① 跨会话经验退化自动回滚 ② 单入口陌生仓冷启动闭环（全部在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpAttention, focusWindow, evaluateExperienceRegressionGate, topRelevantAvoidItems, saveAttentionBank, loadAttentionBank } from '../core/niche_restructurer.mjs';
import { coldStartRepoToWorld } from '../tools/cold_start_repo.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createBeliefStore, assertBelief, retractPremise } from '../core/belief_digest.mjs';
import { rankProbesByDecisionVoI } from '../core/five_d_compass.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `blank-${n}-`));
const put = (root, rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const mkBank = () => {
  const bank = { focusLimit: 7, items: {}, archived: {} };
  bumpAttention(bank, 'exp_a', 5, { kind: 'avoid', text: 'alpha 必须先加鉴权' });
  bumpAttention(bank, 'exp_b', 4, { kind: 'avoid', text: 'beta 禁止直接覆盖写' });
  bumpAttention(bank, 'exp_c', 3, { kind: 'avoid', text: 'gamma 与本轮无关' });
  return bank;
};

test('① 得分 0.85→0.60：本轮注入的经验被隔离并移出焦点窗，未触及的经验照常保留', () => {
  const bank = mkBank();
  assert.deepEqual(focusWindow(bank), ['exp_a', 'exp_b', 'exp_c']);
  const r = evaluateExperienceRegressionGate(bank, { baselineScore: 0.85, currentScore: 0.60, touchedIds: ['exp_a', 'exp_b'] });
  assert.equal(r.ok, true); assert.equal(r.regressed, true); assert.equal(r.action, 'ROLLBACK_QUARANTINED');
  assert.ok(Math.abs(r.delta - -0.25) < 1e-9);
  assert.deepEqual(r.quarantinedIds.sort(), ['exp_a', 'exp_b']);
  assert.equal(bank.items.exp_a.grade, 'QUARANTINED_REGRESSION');
  assert.equal(bank.items.exp_a.rollbackCount, 1);
  assert.deepEqual(focusWindow(bank), ['exp_c'], '被回滚的经验必须物理移出焦点窗');
  assert.equal(topRelevantAvoidItems(bank, 'alpha 鉴权 beta 覆盖写', { minSti: 1 }).length, 0, '回滚经验不得再被相关性检索放行');
  const again = evaluateExperienceRegressionGate(bank, { baselineScore: 0.85, currentScore: 0.60, touchedIds: ['exp_a'] });
  assert.deepEqual(again.quarantinedIds, [], '已隔离的不重复计数');
  assert.equal(bank.items.exp_a.rollbackCount, 1);
});

test('① 未退化 / 容差内 / 非法输入：不动账本', () => {
  const bank = mkBank();
  const up = evaluateExperienceRegressionGate(bank, { baselineScore: 0.85, currentScore: 0.86, touchedIds: ['exp_a'] });
  assert.equal(up.regressed, false); assert.equal(up.action, 'KEEP_ACTIVE'); assert.deepEqual(up.quarantinedIds, []);
  const within = evaluateExperienceRegressionGate(bank, { baselineScore: 0.85, currentScore: 0.84, touchedIds: ['exp_a'] });
  assert.equal(within.action, 'KEEP_ACTIVE', '跌幅 0.01 在容差 0.02 内');
  assert.equal(bank.items.exp_a.grade, undefined);
  assert.equal(evaluateExperienceRegressionGate(bank, { baselineScore: NaN, currentScore: 0.5 }).ok, false);
  assert.equal(evaluateExperienceRegressionGate(null, { baselineScore: 1, currentScore: 0 }).ok, false);
  const ghost = evaluateExperienceRegressionGate(bank, { baselineScore: 0.9, currentScore: 0.1, touchedIds: ['不存在'] });
  assert.equal(ghost.regressed, true); assert.deepEqual(ghost.quarantinedIds, []);
});

test('① 相关性排序：同重合度同 sti 时，只有净增益 meanLift>0 的经验加分排前（meanLift=0 不加分）', () => {
  const bank = { focusLimit: 7, items: {}, archived: {} };
  bumpAttention(bank, 'a_plain', 5, { kind: 'avoid', text: 'zeta 规则', causalStats: { meanLift: 0 } });
  bumpAttention(bank, 'z_proven', 5, { kind: 'avoid', text: 'zeta 规则', causalStats: { meanLift: 0.5 } });
  assert.deepEqual(topRelevantAvoidItems(bank, 'zeta 规则', { minSti: 1 }).map((i) => i.id), ['z_proven', 'a_plain']);
});

test('① 隔离标记经原子落盘/重载后仍然有效（跨会话不复活）', () => {
  const dir = tmp('bank'); const file = path.join(dir, 'attention_bank.json');
  const bank = mkBank();
  evaluateExperienceRegressionGate(bank, { baselineScore: 0.9, currentScore: 0.5, touchedIds: ['exp_b'] });
  saveAttentionBank(file, bank);
  const back = loadAttentionBank(file);
  assert.equal(back.items.exp_b.grade, 'QUARANTINED_REGRESSION');
  assert.ok(!focusWindow(back).includes('exp_b'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('② 单入口冷启动：陌生散架仓一键进世界模型，两份落盘文件真实存在', () => {
  const repo = tmp('repo'); const out = path.join(tmp('out'), 'data');
  put(repo, 'Server/index.js', "const http = require('http');\nconst app = require('./app');\n// FIXME: 缺鉴权\nconst s = http.createServer(app);\napp.get('/api/orders', (req, res) => res.end('[]'));\ns.listen(3000);\n");
  put(repo, 'Server/app.js', "module.exports = { get() {} };\n");
  put(repo, 'dead.js', "module.exports = function unused() { return 1; };\n");
  put(repo, 'package.json', JSON.stringify({ name: 'legacy-shop', main: 'Server/index.js' }));
  const r = coldStartRepoToWorld({ repoDir: repo, outDataDir: out });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.totalFiles >= 3); assert.ok(r.routesCount >= 1); assert.ok(r.orphansCount >= 1);
  assert.ok(r.atlasNodes >= 1); assert.ok(r.sorryHolesCount >= 1, '0 测试仓必须自动生成缺测试盲区洞');
  assert.ok(typeof r.plainSummary === 'string' && r.plainSummary.length > 20 && /测试/.test(r.plainSummary));
  const atlas = JSON.parse(fs.readFileSync(path.join(out, 'world_atlas.json'), 'utf8'));
  assert.ok(atlas.foragingQueue.some((q) => q.isSorry === true && q.id === 'blind:no_tests'));
  assert.ok(Object.values(atlas.worlds).some((w) => Object.keys(w.nodes).some((id) => id.startsWith('route:'))), '真实路由进了世界模型');
  const loss = JSON.parse(fs.readFileSync(path.join(out, 'lossless_lessons.json'), 'utf8'));
  const spans = Object.values(loss.spans);
  assert.ok(spans.length >= 1);
  assert.ok(spans.every((s) => s.sha256 && typeof s.fullText === 'string'));
  assert.ok(spans.map((s) => s.fullText).join('').includes('/api/orders'), '原石 0 字节封存了真实路由事实');
  assert.deepEqual(fs.readdirSync(out).filter((n) => n.endsWith('.tmp')), [], '不留半截临时文件');
  const r2 = coldStartRepoToWorld({ repoDir: repo, outDataDir: out });
  assert.equal(r2.ok, true); assert.equal(r2.atlasNodes, r.atlasNodes, '重复冷启动幂等，不无限膨胀');
  fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(path.dirname(out), { recursive: true, force: true });
});

test('② 仓库不存在 / 参数缺失：显式失败不崩溃', () => {
  assert.equal(coldStartRepoToWorld({}).ok, false);
  const r = coldStartRepoToWorld({ repoDir: path.join(os.tmpdir(), 'no-such-repo-xyz-123'), outDataDir: tmp('x') });
  assert.equal(r.ok, false); assert.equal(r.error, 'REPO_NOT_FOUND');
});

test('③ 真实仓库架构体检全空；world_facade.mjs 未膨胀；niche_restructurer <= 195 行且零相对 import', () => {
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual({ reverseDeps: h.reverseDeps, orphans: h.orphans, fakeWired: h.fakeWired }, { reverseDeps: [], orphans: [], fakeWired: [] });
  const lines = (f) => fs.readFileSync(path.join(REPO, f), 'utf8').split(/\r?\n/).filter((l, i, a) => i < a.length - 1 || l !== '');
  assert.ok(lines('core/world_facade.mjs').length <= 220);
  const nr = lines('core/niche_restructurer.mjs');
  assert.ok(nr.length <= 195, `niche_restructurer ${nr.length} 行`);
  assert.ok(!nr.some((l) => /^\s*import .*from ['"]\./.test(l)), '核心零相对 import');
  assert.ok(lines('tools/cold_start_repo.mjs').length <= 125);
});

test('③ belief_digest 成组推导 (A∧B)∨(C∧D)：撤 A 后 C、D 组仍撑住；再撤 C 两组都缺一项，必须级联撤销（B、D 还活着也不行）', () => {
  const s = createBeliefStore();
  for (const id of ['A', 'B', 'C', 'D']) assert.equal(assertBelief(s, { id, claim: `c${id}`, scope: `s${id}`, verbatimRef: `v${id}`, now: 1 }).ok, true);
  assert.equal(assertBelief(s, { id: 'X', claim: 'cX', scope: 'sX', verbatimRef: 'vX', supportGroups: [['A', 'B'], ['C', 'D']], now: 2 }).ok, true);
  const r1 = retractPremise(s, 'A', 3);
  assert.deepEqual(r1.retractedIds, ['A']); assert.deepEqual(r1.preservedIds, ['X']);
  assert.equal(s.beliefs.X.validTo, null, 'C∧D 整组仍有效，X 必须存活');
  const r2 = retractPremise(s, 'C', 4);
  assert.deepEqual(r2.retractedIds, ['C', 'X']);
  assert.equal(s.beliefs.B.validTo, null); assert.equal(s.beliefs.D.validTo, null);
  assert.equal(s.beliefs.X.validTo, 4, '扁平 .some() 会误留 X；成组 every 必须撤销');
  const old = createBeliefStore();
  assertBelief(old, { id: 'P', claim: 'p', scope: 'p', verbatimRef: 'v', now: 1 }); assertBelief(old, { id: 'Q', claim: 'q', scope: 'q', verbatimRef: 'v', now: 1 });
  assertBelief(old, { id: 'Y', claim: 'y', scope: 'y', verbatimRef: 'v', derivedFrom: ['P', 'Q'], now: 2 });
  assert.deepEqual(retractPremise(old, 'P', 3).preservedIds, ['Y'], '旧 derivedFrom 语义不变');
});

test('④ five_d_compass.rankProbesByDecisionVoI：能排除死路并抬高期望效用的便宜探针排第一，查了不改决定的沉底', () => {
  const A = { id: 'A', question: '先查死路', cost: 0.05, outcomes: [{ prob: 0.5, bestUtilityAfter: 0.9, eliminates: ['dead1'] }, { prob: 0.5, bestUtilityAfter: 0.9 }] };
  const B = { id: 'B', question: '查了也没用', cost: 0.1, outcomes: [{ prob: 1, bestUtilityAfter: 0.5 }] };
  const r = rankProbesByDecisionVoI([B, A], { currentBestUtility: 0.5 });
  assert.deepEqual(r.map((x) => x.id), ['A', 'B']);
  assert.ok(r[0].decisionVoI > 0 && r[0].changesDecision === true && r[0].eliminatesCount === 1);
  assert.ok(r[1].decisionVoI <= 0 && r[1].changesDecision === false);
  assert.deepEqual(rankProbesByDecisionVoI(), []);
});

test('② 多模态烂摊子冷启动：代码/文档/媒体/配置四类分拣 + world_atlas.json 落盘 + 无清单/缺测试显式 isSorry 洞 + 立体首诊 + world_facade 未动', () => {
  const repo = tmp('mm-repo'); const out = path.join(tmp('mm-out'), 'data');
  put(repo, 'Server/index.js', "const http = require('http');\n// FIXME: 缺鉴权\nhttp.createServer((req, res) => res.end('ok')).listen(3000);\n");
  put(repo, 'docs/chat_dump.md', '# 聊天记录\n用户：这个英雄图是谁画的？\n');
  put(repo, 'assets/hero.png', 'not-a-real-png');
  put(repo, 'config/app.yaml', 'port: 3000\n');
  const r = coldStartRepoToWorld({ repoDir: repo, outDataDir: out });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.multimodalCounts, { code: 1, docsAndChats: 1, mediaAssets: 1, configsAndData: 1 });
  assert.ok(fs.existsSync(path.join(out, 'world_atlas.json')), 'world_atlas.json 必须落盘');
  const atlas = JSON.parse(fs.readFileSync(path.join(out, 'world_atlas.json'), 'utf8'));
  const holes = (atlas.sorryHoles ?? []).map((h) => h.id);
  assert.ok(holes.includes('blind:media_no_manifest'), '有媒体资产无引用清单 => isSorry 洞');
  assert.ok(holes.includes('blind:config_code_no_tests'), '有配置/代码缺测试 => isSorry 洞');
  const types = new Set(Object.values(atlas.worlds).flatMap((w) => Object.values(w.nodes).map((n) => n.worldType)));
  for (const t of ['structural_topo', 'social_epistemic', 'physical_causal', 'normative_boundary']) assert.ok(types.has(t), `世界模型分类缺 ${t}`);
  assert.ok(r.stereoSummary.correspondences.length >= 2, '一场景多重对应：至少两根锚柱');
  assert.ok(typeof r.stereoSummary.verdict === 'string' && /多模态分拣/.test(r.plainSummary));
  const h = checkArchitectureHealth(REPO);
  assert.deepEqual({ reverseDeps: h.reverseDeps, orphans: h.orphans, fakeWired: h.fakeWired }, { reverseDeps: [], orphans: [], fakeWired: [] });
  const wf = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.ok(!/scanMultimodalWorkspace|cold_start_repo|evaluateStereoWorldAnchor/.test(wf), 'world_facade.mjs 未动');
  assert.ok(fs.readFileSync(path.join(REPO, 'tools/cold_start_repo.mjs'), 'utf8').split(/\r?\n/).length <= 156);
  fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(path.dirname(out), { recursive: true, force: true });
});
