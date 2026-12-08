// tests/logic_creative_proposer.test.mjs — 逻辑再描述核 + 创造桥核 + A/B 双模式并行自认知（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calibrateSelfConfidence, detectProposerCollapse, runDualModeCalibration } from '../core/self_calibration.mjs';
import { redescribeChainsToLogic, locateStateByLogic, projectLogicToSubject } from '../core/logic_redescription.mjs';
import { breakFixationCK, recruitByExaptation, updateSteppingStoneGrid, evaluateCreativeBridge, promoteBridgeToNewAxis, buildCoCreativeProposal } from '../core/creative_bridge.mjs';
import { buildCompass } from '../core/five_d_compass.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nlines = (rel) => src(rel).split('\n').length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `lcp-${n}-`));
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const call = (id, name, args, dir) => handleMcpMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, { dataDir: dir, rootDir: root });
const payload = (r) => JSON.parse(r.result.content[0].text);
const NO_IMPORT = /(?:^|\n)\s*import\b|\bimport\s*\(|\brequire\s*\(/;

test('① 两个新核行数达标且零 import；world_facade 未被塞入新核；自认知核/MCP 行数守上限；真实入口静态 import', () => {
  assert.ok(nlines('core/logic_redescription.mjs') <= 170, `${nlines('core/logic_redescription.mjs')} 行`);
  assert.ok(nlines('core/creative_bridge.mjs') <= 175, `${nlines('core/creative_bridge.mjs')} 行`);
  for (const rel of ['core/logic_redescription.mjs', 'core/creative_bridge.mjs']) assert.ok(!NO_IMPORT.test(src(rel)), `${rel} 必须零 import`);
  const f = src('core/world_facade.mjs');
  assert.ok(nlines('core/world_facade.mjs') <= 220 && !/logic_redescription|creative_bridge/.test(f), 'world_facade 不许膨胀、不许塞新核');
  assert.ok(nlines('core/self_calibration.mjs') <= 195 && nlines('tools/mcp_server.mjs') <= 245, `${nlines('core/self_calibration.mjs')}/${nlines('tools/mcp_server.mjs')}`);
  // caged_coder 的微内核源已抽到 coder_microkernel_sources.mjs：logic/creative 的 import 与 id 注册跟着搬家
  for (const rel of ['tools/coder_microkernel_sources.mjs', 'cage-app/admin_api.mjs']) {
    assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/logic_redescription\.mjs';$/m, `${rel} 缺 logic 静态 import`);
    assert.match(src(rel), /^import \{[^}]*\} from '\.\.\/core\/creative_bridge\.mjs';$/m, `${rel} 缺 creative 静态 import`);
  }
  assert.match(src('tools/caged_coder.mjs'), /^import \{ registerCoderMicrokernelSources \} from '\.\/coder_microkernel_sources\.mjs';$/m);
  assert.match(src('tools/coder_microkernel_sources.mjs'), /id: 'logic_redescription'/); assert.match(src('tools/coder_microkernel_sources.mjs'), /id: 'creative_bridge'/);
});

test('② detectProposerCollapse 只测多样度；runDualModeCalibration 同工程 A/B 并行互不干扰', () => {
  assert.deepEqual(detectProposerCollapse([]), { ok: true, collapsed: false, diversity: 0, samples: 0, minDiversity: 0.4, action: 'AWAIT_PROPOSALS' });
  const same = detectProposerCollapse(['a', ' A ', 'a', 'a']);
  assert.deepEqual([same.collapsed, same.diversity, same.action], [true, 0.25, 'RAISE_TEMP_AND_RELAX_ASSUMPTION'], '大小写/空白雷同也算坍缩');
  assert.deepEqual([detectProposerCollapse(['a', 'b', 'c']).collapsed, detectProposerCollapse(['a', 'b', 'c']).action], [false, 'KEEP_EXPLORING']);
  assert.equal(detectProposerCollapse(['a', 'a', 'b', 'b'], { minDiversity: 0.5 }).collapsed, false, '恰好等于下限不算坍缩');
  assert.equal(detectProposerCollapse(['a', 'a', 'a', 'a', 'b'], { minDiversity: 0.5 }).collapsed, true, '2/5=0.4<0.5 才坍缩');
  assert.equal(detectProposerCollapse([{ x: 1, y: 2 }, { y: 2, x: 1 }]).diversity, 0.5, '对象键序不同也归一簇');
  const claimInput = { verbalConfidence: 0.99 };
  const r = runDualModeCalibration({ claimInput, proposerProposals: ['p', 'p', 'p', 'p'] });
  assert.deepEqual([r.ok, r.concurrent], [true, true]);
  assert.deepEqual(r.mainTrunk, calibrateSelfConfidence(claimInput), 'A 主干与单跑完全一致，没被 B 改写');
  assert.deepEqual(r.variantBranch, detectProposerCollapse(['p', 'p', 'p', 'p']), 'B 分支与单跑完全一致，没被 A 掐死');
  assert.deepEqual([r.jointDirective.trunk, r.jointDirective.branch, r.jointDirective.trunkWritable], ['PROBE_FIRST', 'RAISE_TEMP_AND_RELAX_ASSUMPTION', false]);
  const ok = runDualModeCalibration({ claimInput: { verbalConfidence: 0.9, hasVerbatimEvidence: true }, proposerProposals: ['a', 'b', 'c'] });
  assert.deepEqual([ok.jointDirective.trunk, ok.jointDirective.branch, ok.jointDirective.trunkWritable], ['PROCEED', 'KEEP_EXPLORING', true]);
  assert.deepEqual(runDualModeCalibration().jointDirective, { trunk: 'PROBE_FIRST', branch: 'AWAIT_PROPOSALS', trunkWritable: false, isolation: ok.jointDirective.isolation });
  const boom = runDualModeCalibration({ claimInput: { get verbalConfidence() { throw new Error('A 炸了'); } }, proposerProposals: ['z', 'z', 'z'] }); // 1/3<0.4 才坍缩（['z','z'] 是 0.5，不算）
  assert.deepEqual([boom.ok, boom.concurrent, boom.mainTrunk.ok, boom.mainTrunk.error, boom.jointDirective.trunk], [false, true, false, 'A 炸了', 'UNKNOWN']);
  assert.deepEqual([boom.variantBranch.ok, boom.variantBranch.collapsed], [true, true], 'A 炸了，B 分支照常出力');
});
const mkc = (id, port, o = {}) => ({ id, verbatimRef: `ref#${id}`, action: '重启', pre: ['已读日志'], post: ['恢复'], params: { port, mode: 'x' }, ...o });

test('③ logic_redescription：缺 verbatimRef 拒收、样本不足留观察区、达标抽规则、AI/人类双目标投影', () => {
  const red = redescribeChainsToLogic([mkc('a', 1), mkc('b', 5), mkc('c', 9, { failed: true, pre: ['已读日志', '锁未释放'], counterExample: '死锁' }), { id: 'x', action: '重启' }, mkc('s', 1, { action: '孤例' }), 7]);
  assert.deepEqual(red.rejected.map((r) => r.reason), ['NO_VERBATIM_REF', 'NOT_AN_OBJECT'], '缺出处/非对象拒收');
  assert.deepEqual(red.pendingObservation.map((p) => [p.action, p.support, p.need]), [['孤例', 1, 2]], '样本不足不下规则');
  assert.equal(red.rules.length, 1);
  const rule = red.rules[0];
  assert.deepEqual(rule.invariants, ['已读日志']); assert.deepEqual(rule.effects, ['恢复']);
  assert.deepEqual(Object.keys(rule.slots), ['port'], '恒定参数 mode 不是槽位'); assert.deepEqual(rule.constants, { mode: 'x' });
  assert.deepEqual(rule.domainBounds.port, { type: 'range', min: 1, max: 5 });
  assert.deepEqual(rule.counterBounds, ['锁未释放', '死锁'], '失败独有状态 + 反例进禁区');
  assert.equal(redescribeChainsToLogic([mkc('a', 1)], { minSupport: 1 }).rules.length, 1);
  const ready = locateStateByLogic(red.rules, { facts: ['已读日志'], slotValues: { port: 5 } });
  assert.deepEqual(ready.matchedReady, ['重启'], '恰好等于上界 max=5 仍在定义域内');
  assert.equal(locateStateByLogic(red.rules, { facts: ['已读日志', '死锁'], slotValues: { port: 3 } }).blockedByCounter[0].counter[0], '死锁', '反例优先');
  assert.equal(locateStateByLogic(red.rules, { facts: ['已读日志'], slotValues: { port: 99 } }).outOfDomain[0].slot, 'port');
  const need = locateStateByLogic(red.rules, { facts: [], slotValues: {} });
  assert.deepEqual([need.needPreconditions[0].missing, need.needPreconditions[0].missingSlots], [['已读日志'], ['port']]);
  const ai = projectLogicToSubject(need, { target: 'ai' }); const hu = projectLogicToSubject(need, { target: 'human' });
  assert.deepEqual([ai.target, ai.guardrails.length, hu.target, hu.missingSlots], ['ai', 1, 'human', ['已读日志', 'port']]);
  assert.deepEqual(projectLogicToSubject(ready, { target: 'human' }).knownFacts, ['可直接执行：重启']);
  assert.deepEqual(projectLogicToSubject(ready, { target: 'ai' }).allowed, ['重启']);
});

test('④ creative_bridge：硬红线不松弛、跨界优先、MAP-Elites 分格、4 道硬闸（machine/human 考官 + 压缩进展）、升格与拍板卡', () => {
  const ck = breakFixationCK({ assumptions: ['必须轮询', '不许改协议'] }, { goal: '降延迟', blockedBy: ['必须轮询', '不许改协议'] }, { hardRedlines: ['不许改协议'] });
  assert.deepEqual([ck.relaxed, ck.locked, ck.redlinesIntact], [['必须轮询'], ['不许改协议'], true], '硬红线只进 locked');
  assert.ok(!ck.chunks.includes('不许改协议') && ck.conceptPrompts.length === ck.chunks.length);
  assert.equal(breakFixationCK({}, {}).reason, 'NO_IMPASSE');
  const rec = recruitByExaptation([{ id: 'own', domain: '本行', transition: { from: ['积压'], to: ['平滑'] } }, { id: 'ring', domain: '音频', transition: { from: ['积压'], to: ['平滑'] } }, { id: 'half', domain: '电力', transition: { from: ['积压'], to: ['别的'] } }, { id: 'zero', domain: '无关', transition: { from: ['X'], to: ['Y'] } }], { from: ['积压'], to: ['平滑'] }, { excludeDomain: '本行' });
  assert.deepEqual([rec.recruits.map((r) => r.id), rec.excluded, rec.recruits[0].score], [['ring', 'half'], ['own'], 1], '跨界优先，本行被排除，零重合不入选');
  assert.equal(recruitByExaptation([], {}).reason, 'EMPTY_TARGET_DIFF');
  let g = updateSteppingStoneGrid({}, { id: 'g1', niche: 'n1', quality: 0.5 });
  g = updateSteppingStoneGrid(g.grid, { id: 'g2', niche: 'n2', quality: 0.1 });
  assert.deepEqual([updateSteppingStoneGrid(g.grid, { id: 'g3', niche: 'n1', quality: 0.9 }).action, updateSteppingStoneGrid(g.grid, { id: 'g4', niche: 'n1', quality: 0.2 }).action, g.coverage], ['REPLACED', 'KEPT', 2], '每格只留精英，低分不挤掉别的格');
  assert.equal(updateSteppingStoneGrid({}, { id: 'x', niche: 'n', quality: NaN }).reason, 'BAD_CANDIDATE');
  const bridge = { id: 'q', axisName: '缓存即队列', description: '失效事件当队列', satisfies: ['A', 'B'], oldWay: '轮询', gain: '少40%', risk: '顺序' };
  const lim = { constraintsA: ['A'], constraintsB: ['B'], oldCodeLen: 100, newCodeLen: 60 };
  const ver = (source, ref = 'r#1') => ({ passed: true, source, verbatimRef: ref });
  assert.equal(evaluateCreativeBridge(bridge, { ...lim, clicheBanList: ['队列'], externalVerifierResult: ver('machine') }).rejected, 'CLICHE_REJECTED');
  assert.equal(evaluateCreativeBridge(bridge, { ...lim, constraintsB: ['B', 'C'], externalVerifierResult: ver('machine') }).rejected, 'CONSTRAINT_VIOLATED');
  for (const bad of [null, { passed: true, source: 'model', verbatimRef: 'r' }, ver('human', ''), { passed: false, source: 'machine', verbatimRef: 'r' }]) assert.equal(evaluateCreativeBridge(bridge, { ...lim, externalVerifierResult: bad }).rejected, 'UNVERIFIED_CONCEPT', '模型自评/无出处/未通过都不算');
  assert.equal(evaluateCreativeBridge(bridge, { ...lim, newCodeLen: 100, unifiedCasesCount: 1, externalVerifierResult: ver('machine') }).rejected, 'NO_COMPRESSION_PROGRESS');
  assert.equal(evaluateCreativeBridge(bridge, { ...lim, newCodeLen: 100, unifiedCasesCount: 3, externalVerifierResult: ver('machine') }).verdict, 'ACCEPT', '同长但统一更多用例也算进展');
  const m = evaluateCreativeBridge(bridge, { ...lim, externalVerifierResult: ver('machine') }); const h = evaluateCreativeBridge(bridge, { ...lim, externalVerifierResult: ver('human', 'ack#1') });
  assert.deepEqual([m.source, h.source, m.compression.ratio], ['machine', 'human', 0.6]);
  assert.equal(promoteBridgeToNewAxis({ verdict: 'REJECT' }).reason, 'NOT_VERIFIED');
  assert.equal(promoteBridgeToNewAxis(m, { verifiedCount: 1 }).reason, 'INSUFFICIENT_VERIFICATION');
  assert.equal(promoteBridgeToNewAxis(m, { existingAxes: [' 缓存即队列 '], verifiedCount: 5 }).reason, 'AXIS_EXISTS');
  assert.deepEqual(promoteBridgeToNewAxis(m, { existingAxes: ['旧轴'], verifiedCount: 2 }).axes, ['旧轴', '缓存即队列']);
  const yes = buildCoCreativeProposal(h); const no = buildCoCreativeProposal({ bridge });
  assert.deepEqual([yes.defaultChoice, yes.evidence, no.defaultChoice, no.evidence], ['B', 'human:ack#1', 'A', '尚无外部考官实证'], '没过硬闸默认保持 A');
});

test('⑤ GET /api/world/logic、/api/world/creative 与 MCP redescribe_logic / creative_bridge 可调且不写盘；check_real_wiring 全空', async () => {
  const dir = tmp('e2e');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9', port: 0 });
  const before = fs.readdirSync(dir);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  try {
    const port = app.server.address().port;
    const lg = await getJson(port, `/api/world/logic?facts=${encodeURIComponent('已读日志')}&port=18900`);
    assert.deepEqual([lg.status, lg.json.readOnly, lg.json.rules.length, lg.json.location.matchedReady, lg.json.projection.ai.target, lg.json.projection.human.target], [200, true, 1, ['重启服务'], 'ai', 'human']);
    const cr = await getJson(port, '/api/world/creative');
    assert.equal(cr.status, 200);
    assert.deepEqual([cr.json.gates.machine.source, cr.json.gates.human.source, cr.json.gates.unverified.rejected, cr.json.fixation.redlinesIntact, cr.json.exaptation.excluded], ['machine', 'human', 'UNVERIFIED_CONCEPT', true, ['local']]);
  } finally { app.server.closeAllConnections?.(); await new Promise((r) => app.server.close(r)); }
  const names = MCP_TOOLS.map((t) => t.name);
  assert.ok(names.includes('redescribe_logic') && names.includes('creative_bridge'));
  const rl = payload(call(1, 'redescribe_logic', { chains: [mkc('a', 1), mkc('b', 5)], facts: ['已读日志'], slotValues: { port: 3 }, target: 'ai' }, dir));
  assert.deepEqual([rl.rules.length, rl.location.matchedReady, rl.projection.target], [1, ['重启'], 'ai']);
  const cb = payload(call(2, 'creative_bridge', { mode: 'break', knowledgeK: { assumptions: ['红线'] }, impasse: { goal: 'g', blockedBy: ['红线', '旧法'] }, hardRedlines: ['红线'] }, dir));
  assert.deepEqual([cb.relaxed, cb.locked], [['旧法'], ['红线']]);
  assert.equal(JSON.parse(call(3, 'creative_bridge', { mode: 'zzz' }, dir).result.content[0].text).error, 'INVALID_MODE');
  assert.deepEqual(fs.readdirSync(dir), before, '只读端点与 MCP 工具一个字节都不写');
  const h = checkArchitectureHealth(root);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []]);
});
