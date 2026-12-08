// tests/bigpack_portability_links_expand.test.mjs
// 扩大后的能力自证：大包《用户层与知识链接 v1》第 4/6 节 + 《Agent 携号转网 v1》第 2/4/6 节
// 目的：证明"新加的不是摆设"——每一项都跑出真实结构，且失败与冲突绝不静默。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  saveUserProfile, upsertUserLink, resolveLinksForContext, confirmUserLink,
  auditAndDecayLinks, estimateRepeatInputRate, computeEff, normalizeContext, LINK_TYPES,
} from '../core/user_links.mjs';
import {
  exportAgentSim, importExternalAgentToSim, roundTripPortabilityCheck, validatePluginDeps,
  satisfiesSemver, parseSemver, normalizePlugins, AGENT_SPEC_VERSION,
} from '../tools/agent_portability.mjs';

const mkDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('⑧ 效率分公式 = 复用次数 × 覆盖情境 / 成本；情境大小写不分裂成两条链；未知链接类型当场拒绝', (t) => {
  const dir = mkDir(t, 'eff-');
  assert.equal(computeEff({ confirmed: 4, cost: 2, context: { a: 1, b: 2 } }), 4); // 4*2/2
  assert.deepEqual(normalizeContext({ Task: 'Debug', Env: null }), { task: 'debug' });
  assert.deepEqual(LINK_TYPES, ['experience', 'context', 'preference']);

  upsertUserLink(dir, { type: 'context', context: { Task: 'Debug' }, chainId: 'c1', confirmed: 1 });
  upsertUserLink(dir, { type: 'context', context: { task: 'debug' }, chainId: 'c1', confirmed: 1 });
  const hits = resolveLinksForContext(dir, { task: 'debug' }, 10);
  assert.equal(hits.length, 1, '同一情境不同大小写必须合并为一条链');
  assert.equal(hits[0].confirmed, 2);

  assert.throws(() => upsertUserLink(dir, { type: '乱写类型', chainId: 'c9' }), /未知链接类型/);
});

test('⑨ 用户点"对/不对"：up 加分复原，连续两次 down 立即降权并沉底（大包第 4/6 节）', (t) => {
  const dir = mkDir(t, 'confirm-');
  upsertUserLink(dir, { type: 'experience', context: { task: 'x' }, chainId: 'good', confirmed: 5, cost: 1 });
  upsertUserLink(dir, { type: 'experience', context: { task: 'x' }, chainId: 'bad', confirmed: 5, cost: 1 });

  const down1 = confirmUserLink(dir, { chainId: 'bad', verdict: 'down' });
  assert.equal(down1.ok, true);
  assert.equal(down1.link.failStreak, 1);
  const down2 = confirmUserLink(dir, { chainId: 'bad', verdict: 'down' });
  assert.equal(down2.link.demoted, true, '连续两次失败必须降权');
  const ranked = resolveLinksForContext(dir, { task: 'x' }, 10);
  assert.equal(ranked[0].chainId, 'good', '降权链绝不许排到好链前面');
  assert.equal(ranked.at(-1).chainId, 'bad');

  const up = confirmUserLink(dir, { chainId: 'bad', verdict: 'up' });
  assert.equal(up.link.demoted, false, '用户点一次"对"必须能复原');
  assert.equal(up.link.failStreak, 0);
  assert.equal(confirmUserLink(dir, { chainId: 'nope' }).ok, false);
});

test('⑩ 体检三件事真跑：久不用衰减、连续失败降权、依赖变了标黄；apply=false 时一个字节都不落盘', (t) => {
  const dir = mkDir(t, 'audit-');
  upsertUserLink(dir, { type: 'context', context: { task: 'a' }, chainId: 'stale', confirmed: 4, cost: 1 });
  upsertUserLink(dir, { type: 'context', context: { task: 'b' }, chainId: 'failing', confirmed: 4, cost: 1, dependsOn: ['model-changed'] });
  // 先砸两次失败，制造连续失败
  confirmUserLink(dir, { chainId: 'failing', verdict: 'down' });
  confirmUserLink(dir, { chainId: 'failing', verdict: 'down' });

  const preview = auditAndDecayLinks(dir, { now: Date.now() + 120 * 86400000, apply: false });
  assert.equal(preview.applied, false);
  assert.ok(preview.decayed.length >= 1, '120 天不用必须衰减');
  assert.ok(preview.yellow.some((y) => y.reasons.includes('dependency_changed')), '依赖变化必须标黄');
  assert.ok(preview.counts.demoted >= 1, '连续失败必须降权');

  const applied = auditAndDecayLinks(dir, { now: Date.now() + 120 * 86400000 });
  assert.equal(applied.applied, true);
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'user_links.json'), 'utf8'));
  const stale = onDisk.find((l) => l.chainId === 'stale');
  assert.ok(stale.eff < 4, `衰减后 eff 必须下降，实际 ${stale.eff}`);
  assert.equal(onDisk.length, 2, '衰减绝不物理删除链（可回滚）');
});

test('⑪ 同情境矛盾必上抛绝不平均：参数打架 → param_conflict(ESCALATE)；证据显著背离 → evidence_divergence', (t) => {
  const dir = mkDir(t, 'conflict-');
  // 同一情境两条链，同样是"口吻"参数却给了两个值
  upsertUserLink(dir, { type: 'preference', context: { task: 'report' }, chainId: 'p-short', params: { tone: '简短' }, confirmed: 6 });
  upsertUserLink(dir, { type: 'preference', context: { task: 'report' }, chainId: 'p-long', params: { tone: '详尽' }, confirmed: 6 });
  const rep = auditAndDecayLinks(dir, { apply: false });
  assert.equal(rep.verdict, 'CONFLICT');
  assert.equal(rep.ok, false);
  const param = rep.conflictReport.find((c) => c.kind === 'param_conflict');
  assert.ok(param, '参数矛盾必须被抓到');
  assert.equal(param.param, 'tone');
  assert.equal(param.resolution, 'ESCALATE', '矛盾只能上抛，绝不许自动平均或投票选一个');
  assert.deepEqual(param.context, { task: 'report' });

  // 证据显著背离：一条老成功、一条老失败
  const dir2 = mkDir(t, 'conflict2-');
  upsertUserLink(dir2, { type: 'context', context: { task: 'sql' }, chainId: 'win', confirmed: 20 });
  upsertUserLink(dir2, { type: 'context', context: { task: 'sql' }, chainId: 'lose', confirmed: 0 });
  for (let i = 0; i < 6; i += 1) confirmUserLink(dir2, { chainId: 'lose', verdict: 'down' });
  const rep2 = auditAndDecayLinks(dir2, { apply: false });
  assert.ok(rep2.conflictReport.some((c) => c.kind === 'evidence_divergence' && c.z >= 1.5), '成败显著背离必须上抛');
});

test('⑫ 重复输入率度量：已知槽位仍去问 = 重复输入；真不知道的槽位合理追问不计入', (t) => {
  const dir = mkDir(t, 'repeat-');
  saveUserProfile(dir, { me: { role: 'owner', device: '手机' }, preferences: { tone: '极简' } });
  upsertUserLink(dir, { type: 'context', context: { task: '报销', time: '月末' }, chainId: 'chain-invoice' });

  const r = estimateRepeatInputRate(dir, ['role', 'tone', 'time', '金额'], { task: '报销' });
  assert.equal(r.repeatInputRate, 0.75, `role/tone/time 三项已知仍去问，重复率应为 0.75，实际 ${r.repeatInputRate}`);
  assert.deepEqual(r.avoidableSlots.sort(), ['role', 'time', 'tone']);
  assert.deepEqual(r.missingSlots, ['金额']);

  const filled = estimateRepeatInputRate(dir, [{ key: 'role', value: 'owner' }, '新字段']);
  assert.equal(filled.repeatInputRate, 0);
  assert.equal(filled.alreadyFilled, 1);
  assert.equal(estimateRepeatInputRate(dir, []).repeatInputRate, 0);
});

test('⑬ 插件独立 semver 版本校验：缺插件/版本越界必须点名，绝不放行；三种声明形态都收敛成 {name,version}', () => {
  assert.deepEqual(parseSemver('v1.2.3-beta'), { major: 1, minor: 2, patch: 3, prerelease: 'beta' });
  assert.equal(parseSemver('abc'), null);
  assert.equal(satisfiesSemver('1.2.3', '^1.0.0'), true);
  assert.equal(satisfiesSemver('2.0.0', '^1.0.0'), false);
  assert.equal(satisfiesSemver('0.2.9', '^0.2.0'), true);
  assert.equal(satisfiesSemver('0.3.0', '^0.2.0'), false);
  assert.equal(satisfiesSemver('1.2.9', '~1.2.0'), true);
  assert.equal(satisfiesSemver('1.3.0', '~1.2.0'), false);
  assert.equal(satisfiesSemver('1.5.0', '>=1.2.0 <2.0.0'), true);
  assert.equal(satisfiesSemver('2.1.0', '>=1.2.0 <2.0.0'), false);
  assert.equal(satisfiesSemver('1.0.0', '^2.0.0 || ^1.0.0'), true);

  assert.deepEqual(normalizePlugins(['pdf@^1.2.0', { name: 'ocr', version: '~0.9.0' }, 'pdf@^1.2.0']),
    [{ name: 'pdf', version: '^1.2.0' }, { name: 'ocr', version: '~0.9.0' }]);

  const v = validatePluginDeps(
    [{ name: 'pdf', version: '^1.2.0' }, { name: 'ocr', version: '~0.9.0' }, { name: 'asr', version: '*' }],
    [{ name: 'pdf', version: '1.4.2' }, { name: 'ocr', version: '0.9.5' }, { name: 'extra', version: '3.0.0' }],
  );
  assert.equal(v.ok, false, '缺 asr 必须判不通过');
  assert.deepEqual(v.missing.map((m) => m.name), ['asr']);
  assert.equal(v.satisfied.length, 2);
  assert.deepEqual(v.extraPlugins.map((p) => p.name), ['extra']);

  const bad = validatePluginDeps([{ name: 'pdf', version: '^2.0.0' }], [{ name: 'pdf', version: '1.4.2' }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.incompatible[0].reason, 'version_out_of_range');
});

test('⑭ 导出→导入→再导出双向无损：插件/链接/偏好/链全部原样回来，且在目标目录真落地', (t) => {
  const src = mkDir(t, 'rt-src-');
  const dst = mkDir(t, 'rt-dst-');
  saveUserProfile(src, { me: { role: 'owner', device: '手机' }, preferences: { tone: '极简' } });
  upsertUserLink(src, { type: 'context', context: { task: 'debug', env: 'windows' }, chainId: 'chain-win-utf8', params: { tool: 'node' }, confirmed: 3 });

  const sim = exportAgentSim(src, {
    name: 'my-agent', persona: '不许滑跪', model: 'deepseek-chat',
    chainIds: ['chain-win-utf8'], plugins: [{ name: 'pdf', version: '^1.2.0' }],
  });
  assert.equal(sim.specVersion, AGENT_SPEC_VERSION);
  assert.deepEqual(sim.plugins, [{ name: 'pdf', version: '^1.2.0' }]);

  const rt = roundTripPortabilityCheck(sim, { targetDir: dst });
  assert.equal(rt.ok, true, `回环必须无损，lost=${JSON.stringify(rt.lost)} changed=${JSON.stringify(rt.changed)}`);
  assert.equal(rt.losslessRate, 1);
  assert.deepEqual(rt.brokenFields, []);
  assert.match(rt.verifyHash, /^[0-9a-f]{12}$/);

  // 真落地：目标目录必须真的拿到了用户层与链接
  assert.equal(JSON.parse(fs.readFileSync(path.join(dst, 'preferences.json'), 'utf8')).tone, '极简');
  const landedLinks = JSON.parse(fs.readFileSync(path.join(dst, 'user_links.json'), 'utf8'));
  assert.ok(landedLinks.some((l) => l.chainId === 'chain-win-utf8'), '链接必须跟着搬家落地');

  // 纯内存回环（不落地）也必须无损
  const mem = roundTripPortabilityCheck(sim);
  assert.equal(mem.ok, true);
});

test('⑮ 回环校验能抓到真实丢件：把链参数偷掉一个 → 必须报出来，不许假装无损', (t) => {
  const src = mkDir(t, 'rt-bad-');
  saveUserProfile(src, { me: { role: 'owner' }, preferences: { tone: '极简' } });
  const sim = exportAgentSim(src, { name: 'a', chainIds: ['c1'] });
  const tampered = JSON.parse(JSON.stringify(sim));
  delete tampered.userLayer.preferences; // 故意偷掉偏好层
  const rt = roundTripPortabilityCheck(tampered);
  assert.equal(rt.ok, false);
  assert.ok(rt.lost.includes('userLayer.preferences'), `必须点名丢失字段，实际 ${JSON.stringify(rt.lost)}`);
  assert.ok(rt.losslessRate < 1);
});

test('⑯ 搬家报告 + 插件依赖校验一起进 lossReport：缺插件必须体现在 pluginsResolved', (t) => {
  const dir = mkDir(t, 'dify-plugin-');
  const imported = importExternalAgentToSim({
    app: { name: 'Dify客服' },
    model_config: { pre_prompt: '查账', model: { name: 'deepseek-chat' }, agent_mode: { tools: ['query_db', { name: 'send_mail' }] } },
    plugins: ['pdf@^1.2.0', 'asr@^2.0.0'],
    pluginResolved: [{ name: 'pdf', version: '1.4.0' }],
  }, dir);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.sim.chainIds, ['query_db', 'send_mail'], '裸字符串工具名不许丢');
  assert.equal(imported.pluginReport.ok, false);
  assert.deepEqual(imported.pluginReport.missing.map((m) => m.name), ['asr']);
  assert.equal(imported.lossReport.pluginsResolved, false);
  assert.equal(JSON.stringify(imported).includes('sk-'), false);
});
