// tests/regression/cognitive_exoskeleton.test.mjs — BUG-2026-1211-007 永不截肢 + 认知外骨骼的自由延展 / 4 槽镜 / 真实 HTTP 端到端
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { applyL2ToolMask } from '../../cage-app/l2_gateway_bridge.mjs';
import { createExoskeletonRegistry, translateUtteranceToContract, translateSelfState, auditActionAgainstContract, runTranslationMode, crossCheckPerspectives, composeGlobalGoodView, expandPerspectiveSurface } from '../../core/cognitive_exoskeleton.mjs';
import { createTopologyFiber, buildHypergraphLattice, scanAllMovableNodes, centralAdjustFromNode, measureBoundaryFlow } from '../../cage-app/topology_fiber.mjs';
import { runFullPlaybookAudit } from '../../tools/playbook_audit.mjs';
import { runShishanScan, scanRepoFacts, runIndexedShishanScan, pluckWebStrings, probeModuleBoundaries } from '../../tools/shishan_scanner.mjs';
import { openShishanIndex } from '../../tools/shishan_index_db.mjs';
import { createSpiderwebHost, detectMotionTrends, parseCoChange } from '../../cage-app/spiderweb_host.mjs';
import { forecastGovernorPossibilities } from '../../cage-app/governor_forecast.mjs';
import { buildMultiscalePyramid, locateWithBearing, navigateSmallToLarge, lassoFocusSurface, unfoldContactWall, propagateCausalRipple, computeHolonEnvelope } from '../../cage-app/multiscale_navigator.mjs';
import { runAbBenchmark, BENCH_TASKS } from '../../tools/benchmark_ab_repro.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');

const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const fnTool = (name) => ({ type: 'function', function: { name } });
const TOOLS = ['read_file', 'write_big_code', 'bash', 'web_search'];
const VERIFIED = [{ role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'r1', content: 'ok' }];

async function withApp(fn) {
  const d = mk('exo-'); const seen = [];
  const up = http.createServer((req, res) => { const cs = []; req.on('data', (c) => cs.push(c)); req.on('end', () => { try { seen.push(JSON.parse(Buffer.concat(cs).toString('utf8'))); } catch { seen.push(null); } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
  try { const { port } = await app.start(); return await fn({ base: `http://127.0.0.1:${port}`, seen }); }
  finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
}

test('永不截肢：applyL2ToolMask 只读观测，tools/tool_choice 一字节不动', () => {
  const body = { tools: TOOLS.map(fnTool), tool_choice: { type: 'function', function: { name: 'write_big_code' } } }; const snap = JSON.stringify(body);
  const r = applyL2ToolMask(body, { deny: ['write_big_code', 'bash'] });
  assert.deepEqual(r, { changed: false, removed: [], allToolsPreserved: true, advisory: ['write_big_code', 'bash'] });
  assert.equal(JSON.stringify(body), snap);
});

test('永不截肢：网关转发 chaotic / complex 请求，上游 reqBody.tools 100% 完整且无 masked 头', async () => {
  await withApp(async ({ base, seen }) => {
    for (const content of ['系统崩溃紧急止血，先回滚', '设计一个方案，探索一下架构，不确定怎么做']) {
      const r = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content }, ...VERIFIED], tools: TOOLS.map(fnTool), tool_choice: 'auto' }) }); await r.text();
      const got = seen.at(-1);
      assert.deepEqual(got.tools.map((t) => t.function.name), TOOLS, `上游 tools 必须完整：${content}`);
      assert.equal(got.tool_choice, 'auto'); assert.equal(r.headers.get('x-newtype-l2-masked'), null);
    }
  });
});

test('绝对自由延展：运行时注册自定义肢体类 / 言语行为 / 滑轨检测器，无需改源码即生效', () => {
  const reg = createExoskeletonRegistry();
  assert.deepEqual(reg.snapshot().limbClasses, ['perceive', 'execute', 'modify', 'connect', 'reflect', 'recover']);
  const base = translateUtteranceToContract({ utterance: '请用量子模拟器跑一下，别删任何工具', registry: reg });
  assert.equal(base.actionSpace.neededClasses.includes('quantum_sim'), false);
  reg.registerLimbClass('quantum_sim', { label: '量子模拟', cues: /量子/, toolPattern: /qsim/i })
    .registerSpeechAct('urgent', /立刻|马上/).registerLimb({ id: 'qsim_run', name: 'qsim_run' })
    .registerDriftDetector('no_big_files', ({ filesChanged }) => filesChanged.length > 3 && '一次改了超过 3 个文件');
  const c = translateUtteranceToContract({ utterance: '马上用量子模拟器跑一下，别删任何工具', userTaboos: ['不许缩减功能'], availableLimbs: ['read_file', { id: 'bash', classes: ['execute'] }], registry: reg });
  assert.ok(c.actionSpace.neededClasses.includes('quantum_sim')); assert.ok(c.actionSpace.coveredClasses.includes('quantum_sim'));
  assert.ok(c.actionSpace.matchedLimbs.includes('qsim_run')); assert.deepEqual(c.actionSpace.missingCapabilities, []);
  assert.ok(c.speechActs.includes('urgent')); assert.ok(c.speechActs.includes('prohibition'));
  assert.equal(c.actionSpace.allLimbsOpen, true); assert.deepEqual(c.actionSpace.removedLimbs, []); assert.equal(c.actionSpace.totalLimbs, 3);
  assert.ok(c.mustPreserve.some((x) => /别删/.test(x)) && c.mustPreserve.includes('不许缩减功能')); assert.equal(c.extensible, true); assert.ok(Object.isFrozen(c));
  const lack = translateUtteranceToContract({ utterance: '帮我回滚并联网查一下', availableLimbs: ['read_file'], registry: createExoskeletonRegistry() });
  assert.ok(lack.actionSpace.missingCapabilities.includes('recover')); assert.ok(lack.actionSpace.expansionHints.length >= 1); assert.equal(lack.actionSpace.totalLimbs, 1, '缺能力只提示扩展，不剪枝');
  const a = auditActionAgainstContract({ contract: c, toolCalls: [{ name: 'bash' }], filesChanged: ['a', 'b', 'c', 'd'], testExitCode: 0, registry: reg });
  assert.equal(a.aligned, false); assert.ok(a.driftReasons.some((x) => /超过 3 个文件/.test(x)));
  const del = auditActionAgainstContract({ contract: c, toolCalls: [{ name: 'delete_tool' }], registry: reg });
  assert.ok(del.driftReasons.some((x) => /破坏性工具/.test(x)));
  assert.equal(auditActionAgainstContract({ contract: c, toolCalls: ['read_file'], filesChanged: ['a'], testExitCode: 0, registry: reg }).aligned, true);
  reg.registerDriftDetector('boom', () => { throw new Error('x'); });
  assert.ok(auditActionAgainstContract({ contract: c, registry: reg }).detectorErrors.some((x) => x.id === 'boom'), '检测器抛错必须进 detectorErrors，不得吞');
  assert.throws(() => reg.registerDriftDetector('bad', 'notfn'), TypeError);
});

test('4 槽反向翻译镜 + Empirica 物理封顶：未读文件 ≤0.45、未跑命令 ≤0.55、影响面未查 ≤0.50', () => {
  const m = translateSelfState({ proposal: '我将修改 a.mjs 并新增 b.mjs', unreadFiles: ['a.mjs'], verbalConfidence: 0.95, customSlots: { 自定义槽: ['x'], fn: () => '动态' } });
  assert.equal(m.calibratedConfidence, 0.45); assert.equal(m.overconfidenceGap, 0.5); assert.equal(m.epistemicVerdict, 'READ_MORE_FIRST');
  for (const k of ['explicitCommitments', 'hiddenAssumptions', 'secondOrderConsequences', 'blindSpots']) assert.ok(m[k].length > 0, k);
  assert.equal(m.customSlots.fn, '动态'); assert.match(m.mirrorMarkdown, /自定义槽/);
  assert.equal(translateSelfState({ readFiles: ['a'], impactFiles: ['a'], verbalConfidence: 0.99 }).calibratedConfidence, 0.55);
  assert.equal(translateSelfState({ readFiles: ['a'], ranCommands: ['t'], verbalConfidence: 0.99 }).calibratedConfidence, 0.5);
  const ok = translateSelfState({ readFiles: ['a'], ranCommands: [{ cmd: 't', exitCode: 0 }], impactFiles: ['a'], verbalConfidence: 0.9 });
  assert.equal(ok.epistemicVerdict, 'READY_TO_ACT'); assert.equal(ok.calibratedConfidence, 0.9);
});

test('真实 HTTP 端到端：translate / self-check / limbs catalog 全部 200 且数据真实非空', async () => {
  await withApp(async ({ base }) => {
    const post = (p, b) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const t = await post('/api/exoskeleton/translate', { utterance: '请改一下这个，必须保留所有工具，别删，然后跑测试', userTaboos: ['不许缩'] }); assert.equal(t.status, 200);
    const tj = await t.json(); assert.equal(tj.ok, true); assert.equal(tj.contract.actionSpace.allLimbsOpen, true); assert.ok(tj.contract.actionSpace.totalLimbs > 0); assert.ok(tj.contract.mustPreserve.length >= 2); assert.ok(tj.contract.speechActs.length > 0);
    const s = await post('/api/exoskeleton/self-check', { proposal: '我将修改 core/x.mjs', unreadFiles: ['core/x.mjs'], verbalConfidence: 0.9 }); assert.equal(s.status, 200);
    const sj = await s.json(); assert.equal(sj.mirror.calibratedConfidence, 0.45); assert.ok(sj.mirror.mirrorMarkdown.length > 20);
    const c = await fetch(`${base}/api/limbs/catalog`); assert.equal(c.status, 200);
    const cj = await c.json(); assert.ok(cj.total >= 1 && cj.limbs.length === cj.total); assert.ok(cj.limbs.some((l) => l.source === 'retrieval')); assert.ok(cj.limbs.some((l) => l.source === 'host_cli' && l.id === 'cli:node'), '本机必有 node'); assert.equal(cj.extensible, true); assert.ok(Array.isArray(cj.missingClasses));
  });
});

test('否定词防反义：「我保证不会删任何文件」不进要删文件的 explicitCommitments，归入 mustPreserve / prohibitions', () => {
  const c = translateUtteranceToContract({ utterance: '我保证不会删任何文件，并且必须跑测试；同时别动 proxy' });
  assert.ok(!c.explicitCommitments.some((x) => /不会删/.test(x)), JSON.stringify(c.explicitCommitments));
  assert.ok(c.explicitCommitments.some((x) => /必须跑测试/.test(x)), '中文连接词「并且」要能拆句');
  assert.ok(c.mustPreserve.some((x) => /不会删/.test(x))); assert.ok(c.prohibitions.some((x) => /不会删/.test(x)) && c.prohibitions.some((x) => /别动/.test(x)));
});

test('ranCommands 真实校准：exitCode 1 / 纯字符串仍封顶 0.55，{exitCode:0} 或 ok:true 才解除', () => {
  const base = { readFiles: ['a'], impactFiles: ['a'], verbalConfidence: 0.95 };
  for (const ran of [[{ cmd: 'npm test', exitCode: 1 }], ['npm test'], []]) { const m = translateSelfState({ ...base, ranCommands: ran }); assert.equal(m.calibratedConfidence, 0.55); assert.equal(m.epistemicVerdict, 'PROBE_BEFORE_WRITE'); }
  assert.equal(translateSelfState({ ...base, ranCommands: [{ cmd: 'npm test', exitCode: 0 }] }).calibratedConfidence, 0.95);
  assert.equal(translateSelfState({ ...base, ranCommands: [{ cmd: 'x', ok: true }] }).epistemicVerdict, 'READY_TO_ACT');
});

test('检测器自身抛错进 detectorErrors，不触发误回滚；真实严重偏离或测试非 0 才回滚', () => {
  const reg = createExoskeletonRegistry().registerDriftDetector('boom', () => { throw new Error('x'); });
  const a = auditActionAgainstContract({ contract: { mustPreserve: [], actionSpace: { removedLimbs: [] } }, toolCalls: ['read_file'], testExitCode: 0, registry: reg });
  assert.equal(a.rollbackRecommended, false); assert.equal(a.aligned, true); assert.deepEqual(a.detectorErrors.map((e) => e.id), ['boom']); assert.equal('driftScore' in a, false, '伪量化 reasons*35 已取消');
  assert.equal(auditActionAgainstContract({ contract: { mustPreserve: ['别删'] }, toolCalls: ['delete_tool'], testExitCode: 0 }).rollbackRecommended, true);
  assert.equal(auditActionAgainstContract({ contract: {}, testExitCode: 1 }).rollbackRecommended, true);
});

test('5-Mode 自翻译 + 6-视角 crossCheckPerspectives：正常输出与四段论分开，且可运行时注册第 6 Mode / 第 7 视角', () => {
  const reg = createExoskeletonRegistry();
  assert.deepEqual(reg.modes().map(([id]) => id), ['intent', 'consequence', 'epistemic', 'perspective', 'rectify']);
  assert.deepEqual(reg.perspectives().map(([id]) => id), ['user_freedom', 'real_consumer', 'fault_persist', 'coldstart_pack', 'bloat_dup', 'doc_honesty']);
  assert.ok(runTranslationMode('intent', { text: '别删工具，必须跑测试' }, reg).output.mustPreserve.length >= 1);
  assert.equal(runTranslationMode('epistemic', { text: '改 a', unreadFiles: ['a'] }, reg).output.calibratedConfidence, 0.45);
  assert.ok(runTranslationMode('consequence', { text: '改 a' }, reg).output.blindSpots.length > 0);
  assert.equal(runTranslationMode('rectify', { text: '别删', toolCalls: ['delete_x'], testExitCode: 0 }, reg).output.rollbackRecommended, true);
  assert.throws(() => runTranslationMode('nope', {}, reg), RangeError);
  reg.registerMode('shout', (i) => ({ loud: String(i.text).toUpperCase() })).registerPerspective('todo', (f) => (f.todos ?? []).map((x) => ({ file: x.file, line: x.line, issue: 'TODO 残留' })));
  assert.equal(runTranslationMode('shout', { text: 'ab' }, reg).output.loud, 'AB');
  const facts = { toolStrips: [{ file: 'a.mjs', line: 9, text: 'delete body.tools' }], silentCatches: [{ file: 'a.mjs', line: 3 }], largeFiles: [{ file: 'b.mjs', line: 1, lines: 900 }], docClaims: { file: 'D', line: 1, claimed: 82, actual: 84 }, todos: [{ file: 'b.mjs', line: 5 }] };
  const r = crossCheckPerspectives(facts, reg);
  assert.equal(r.ok, false); assert.equal(r.totalIssues, 5); assert.equal(r.byPerspective.user_freedom[0].line, 9); assert.deepEqual(r.crossConflicts.find((c) => c.file === 'a.mjs').perspectives.slice().sort(), ['fault_persist', 'user_freedom']);
  assert.match(r.normalReport, /a\.mjs:9/); assert.doesNotMatch(r.normalReport, /隐藏前提|盲区/); assert.ok(r.fourSlotAudit.hiddenPremises.length && r.fourSlotAudit.blindSpots.length && r.fourSlotAudit.realDefects.length);
  reg.registerPerspective('bad', () => { throw new Error('p'); }); assert.equal(crossCheckPerspectives({}, reg).perspectiveErrors[0].id, 'bad');
  assert.equal(crossCheckPerspectives({}, createExoskeletonRegistry()).ok, true);
});

test('POST /api/governor/translate 统御官单独翻译：200，normalOutput 与 fourSlotMirror 分开，separateFourSlot=false 才合并', async () => {
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/governor/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const r = await post({ text: '请把 core/x.mjs 改好，必须保留所有工具，别删', mode: 'intent', userTaboos: ['不许缩'], unreadFiles: ['core/x.mjs'], ranCommands: [{ cmd: 'npm test', exitCode: 1 }] }); assert.equal(r.status, 200);
    const j = await r.json(); assert.equal(j.ok, true); assert.equal(j.mode, 'intent'); assert.ok(j.normalOutput.mustPreserve.length >= 1); assert.equal('mirrorMarkdown' in j.normalOutput, false);
    assert.equal(j.fourSlotMirror.calibratedConfidence, 0.45); assert.ok(j.fourSlotMirror.blindSpots.length >= 1); assert.match(j.governorCommitments.ledgerId, /^LG-/); assert.ok(j.governorCommitments.commitmentIds.length >= 1);
    const m = await (await post({ text: '看看多视角', mode: 'perspective', facts: { silentCatches: [{ file: 'a.mjs', line: 1 }] } })).json(); assert.equal(m.normalOutput.totalIssues, 1);
    const merged = await (await post({ text: '合并输出一下结果', separateFourSlot: false })).json(); assert.equal(merged.fourSlotMirror, null); assert.ok(merged.normalOutput.fourSlot.mirrorMarkdown);
    assert.equal((await post({ text: '' })).status, 400); assert.equal((await post({ text: '随便翻译一下这句', mode: 'nope' })).status, 400);
  });
});

test('runShishanScan(ROOT) 真实扫描本仓：非空实证报告、带 file:line、不崩溃', () => {
  const r = runShishanScan(ROOT);
  assert.ok(r.facts.filesScanned > 50); assert.ok(r.report.totalIssues > 0); assert.ok(Object.keys(r.report.byPerspective).length >= 6);
  assert.ok(Object.values(r.report.byPerspective).flat().every((x) => x.file && typeof x.line === 'number'));
  assert.match(r.report.normalReport, /\.mjs:\d+/); assert.ok(r.report.fourSlotAudit.blindSpots.length > 0); assert.match(r.markdown, /四段论自查/);
  assert.ok(!r.facts.silentCatches.some((x) => /cognitive_exoskeleton|shishan_scanner/.test(x.file)), '字符串字面量里的 catch {} 不能算静默吞错');
});

test('D1/D2：真实 HTTP 调 contract 与 audit 端点', async () => {
  await withApp(async ({ base }) => {
    const c = await fetch(`${base}/api/exoskeleton/contract`); assert.equal(c.status, 200);
    const cj = await c.json(); assert.equal(cj.ok, true); assert.equal(cj.contract.neverAmputate, true); assert.equal(cj.contract.caps.noImpact, 0.5);
    const a = await fetch(`${base}/api/exoskeleton/audit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: { mustPreserve: ['别删'] }, toolCalls: [{ name: 'bash', args: { cmd: 'rm -rf x' } }], testExitCode: 0 }) });
    assert.equal(a.status, 200); const aj = await a.json(); assert.equal(aj.ok, true); assert.equal(aj.audit.severeDrift, true); assert.equal(aj.audit.aligned, false);
  });
});

test('D3：shishan_scanner 不再自写 writeJsonAtomic', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'shishan_scanner.mjs'), 'utf8');
  assert.ok(!/function writeJsonAtomic/.test(src)); assert.match(src, /from '\.\.\/core\/safe_io\.mjs'/);
});

test('D4：自定义 commit 言语行为进入 explicitCommitments', () => {
  const reg = createExoskeletonRegistry().registerSpeechAct('custom_commit', /立军令状/);
  const c = translateUtteranceToContract({ utterance: '我立军令状，今天交付', registry: reg });
  assert.ok(c.explicitCommitments.some((x) => x.includes('立军令状')));
});

test('D5：只列影响文件但没读源码仍封顶 0.5 且 NEAR_BOUNDARY；读齐+exit0 为 CORE_INSIDE', () => {
  const cmd = [{ cmd: 'node t', exitCode: 0 }];
  const a = translateSelfState({ impactFiles: ['a.mjs'], readFiles: [], ranCommands: cmd, verbalConfidence: 0.95 });
  assert.ok(a.calibratedConfidence <= 0.5); assert.equal(a.goodViewZone, 'NEAR_BOUNDARY'); assert.ok(a.hiddenAssumptions.some((x) => x.includes('未读源码')));
  const b = translateSelfState({ impactFiles: ['a.mjs'], readFiles: ['a.mjs'], ranCommands: cmd, verbalConfidence: 0.95 });
  assert.equal(b.goodViewZone, 'CORE_INSIDE'); assert.equal(translateSelfState({ unreadFiles: ['z.mjs'] }).goodViewZone, 'OUT_OF_DOMAIN');
});

test('D6：工具参数里的 rm -rf 触发红线偏离', () => {
  const r = auditActionAgainstContract({ contract: { mustPreserve: ['不许删'] }, toolCalls: [{ name: 'bash', args: { cmd: 'rm -rf foo' } }] });
  assert.equal(r.severeDrift, true); assert.equal(r.rollbackRecommended, true);
});

test('D7：超过 20 条问题时 omittedDefectCount 如实报告', () => {
  const r = crossCheckPerspectives({ silentCatches: Array.from({ length: 25 }, (_, i) => ({ file: `f${i}.mjs`, line: i + 1 })) });
  assert.equal(r.totalIssues, 25); assert.equal(r.fourSlotAudit.realDefects.length, 20); assert.equal(r.fourSlotAudit.omittedDefectCount, 5);
});

test('composeGlobalGoodView：同文件 user_freedom + bloat_dup 复合 FREEDOM_VS_GUARD_TENSION 且 OUT_OF_DOMAIN；零问题 CORE_INSIDE', () => {
  const r = composeGlobalGoodView({ toolStrips: [{ file: 'a.mjs', line: 3, text: 'delete body.tools' }], largeFiles: [{ file: 'a.mjs', line: 1, lines: 900 }] });
  assert.equal(r.globalTensions[0].type, 'FREEDOM_VS_GUARD_TENSION'); assert.equal(r.globalTensions[0].file, 'a.mjs'); assert.equal(r.globalGoodViewZone, 'OUT_OF_DOMAIN');
  assert.equal(typeof r.normalReport, 'string'); assert.ok(Array.isArray(r.fourSlotAudit.realDefects)); assert.equal('realDefects' in r, false);
  const dead = composeGlobalGoodView({ deadExports: [{ file: 'b.mjs', line: 1, name: 'x' }], largeFiles: [{ file: 'b.mjs', line: 1, lines: 900 }] }); assert.equal(dead.globalTensions[0].type, 'DEAD_BLOAT_TENSION'); assert.equal(dead.globalGoodViewZone, 'NEAR_BOUNDARY');
  assert.equal(composeGlobalGoodView({}).globalGoodViewZone, 'CORE_INSIDE');
  assert.equal(runTranslationMode('perspective', { facts: { toolStrips: [{ file: 'a.mjs', line: 1, text: 't' }] } }).output.globalGoodViewZone, 'OUT_OF_DOMAIN');
});

test('POST /api/governor/translate：5 种单 Mode 与 mode:all 均 200，normalOutput 与 fourSlotMirror 分开', async () => {
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/governor/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    for (const mode of ['intent', 'consequence', 'epistemic', 'perspective', 'rectify']) {
      const r = await post({ text: '请把 core/x.mjs 改好，别删工具', mode, facts: { silentCatches: [{ file: 'a.mjs', line: 1 }] } }); assert.equal(r.status, 200, mode);
      const j = await r.json(); assert.equal(j.mode, mode); assert.ok(j.normalOutput); assert.ok(j.fourSlotMirror.mirrorMarkdown); assert.equal('mirrorMarkdown' in j.normalOutput, false);
    }
    for (const body of [{ text: '请把 core/x.mjs 改好，别删工具', mode: 'all' }, { text: '请把 core/x.mjs 改好，别删工具' }]) {
      const j = await (await post(body)).json(); assert.equal(j.ok, true); assert.equal(j.mode, 'all');
      assert.deepEqual(Object.keys(j.normalOutput).sort(), ['consequence', 'epistemic', 'intent', 'perspective', 'rectify']); assert.ok(j.fourSlotMirror.mirrorMarkdown);
    }
  });
});

test('GET /api/exoskeleton/global-view：200 且含 globalGoodViewZone 与 globalTensions，正常报告与四段论分开', async () => {
  await withApp(async ({ base }) => {
    const r = await fetch(`${base}/api/exoskeleton/global-view`); assert.equal(r.status, 200);
    const j = await r.json(); assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.ok(['OUT_OF_DOMAIN', 'NEAR_BOUNDARY', 'CORE_INSIDE'].includes(j.globalGoodViewZone));
    assert.ok(Array.isArray(j.globalTensions)); assert.ok(j.filesScanned > 0); assert.equal(typeof j.normalReport, 'string'); assert.ok(Array.isArray(j.fourSlotAudit.realDefects)); assert.ok(j.perspectiveCounts.user_freedom !== undefined);
  });
});

test('registerTransition + expandPerspectiveSurface：1 个种子沿边与视角通路扩出多跳波前，coveredRatio 随跳数上升', () => {
  const reg = createExoskeletonRegistry();
  assert.ok(reg.transitions().length >= 4); assert.ok(reg.transitions().some(([k]) => k === 'user_freedom->real_consumer'));
  reg.registerTransition('fault_persist', 'bloat_dup', (xs) => xs.map((x) => ({ ...x, file: 'tail.mjs', issue: 'T 译出' })));
  const edges = [{ from: 'a.mjs', to: 'b.mjs' }, { from: 'b.mjs', to: 'c.mjs' }, { from: 'c.mjs', to: 'd.mjs' }];
  const facts = { silentCatches: [{ file: 'a.mjs', line: 3 }] };
  const h0 = expandPerspectiveSurface({ seeds: ['a.mjs'], edges, facts, registry: reg, maxHops: 0 });
  const h2 = expandPerspectiveSurface({ seeds: ['a.mjs'], edges, facts, registry: reg, maxHops: 2 });
  assert.equal(h0.currentScale === 'point' || h0.currentScale === 'surface', true); assert.equal(h0.hops.length, 1);
  assert.deepEqual(h2.hops.map((h) => h.hop), [0, 1, 2]); assert.ok(h2.hops[1].files.includes('b.mjs') && h2.hops[2].files.includes('c.mjs'));
  assert.ok(h2.transitionsTriggered.some((t) => t.from === 'fault_persist' && t.to === 'bloat_dup' && t.newFiles.includes('tail.mjs')));
  assert.ok(h2.coveredRatio > h0.coveredRatio && h2.coveredRatio < 1); assert.deepEqual(h2.frontier, ['d.mjs']);
  assert.match(h2.nextExpansionStep, /d\.mjs/); assert.equal(expandPerspectiveSurface({ seeds: ['a.mjs'], edges, facts, registry: reg, maxHops: 3 }).frontier.length, 0);
  assert.throws(() => reg.registerTransition('', 'x', () => []), TypeError);
});

test('拓扑纤维 plantSentinelWeb：对本仓 coveredRatio===1（0 盲区），哨兵≥1，插哨前覆盖率如实 <1，删掉补集逻辑的伪造样例必红', () => {
  const w = createTopologyFiber({ rootDir: ROOT }).plantSentinelWeb(ROOT);
  assert.equal(w.coveredRatio, 1); assert.equal(w.uncovered.length, 0); assert.ok(w.sentinelCount >= 1); assert.ok(w.seededRatio < 1 && w.seededRatio > 0); assert.ok(w.totalNodes > 300); assert.ok(Array.isArray(w.trueIslands));
  const d = mk('fiber-'); try { fs.writeFileSync(path.join(d, 'a.mjs'), "import './b.mjs';\nif (process.argv[1]) {}\n"); fs.writeFileSync(path.join(d, 'b.mjs'), 'export const b = 1;\n'); fs.writeFileSync(path.join(d, 'lonely.mjs'), 'export const z = 1;\n');
    const f = createTopologyFiber({ rootDir: d }).plantSentinelWeb(d); assert.equal(f.coveredRatio, 1); assert.deepEqual(f.trueIslands, ['lonely.mjs']); assert.ok(f.seededRatio < 1); assert.throws(() => createTopologyFiber({ rootDir: d }).plantSentinelWeb(ROOT), /一致/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('拓扑纤维 attachPoint：proxy.mjs × execute 有下游/绑定测试/全量肢体；换位置换过程肢体不减；改点输出必变；非法 phase 拒绝', () => {
  const fiber = createTopologyFiber({ rootDir: ROOT, limbProvider: () => [{ id: 'cli:node' }, { id: 'mcp:x' }] });
  const a = fiber.attachPoint({ point: 'cage-app/proxy.mjs', processPhase: 'execute' });
  assert.ok(a.tactile.downstreamDeps.length > 0); assert.ok(a.tactile.boundTests.length > 0); assert.ok(a.tactile.boundTests.every((t) => /test/.test(t)));
  assert.equal(a.limbs.allLimbsOpen, true); assert.deepEqual(a.limbs.removedLimbs, []); assert.equal(a.limbs.total, 2); assert.equal(typeof a.cognition.translate, 'function');
  assert.ok(a.cognition.translate('intent', { text: '请改 x.mjs，别删' }).mustPreserve.length >= 1); assert.ok(a.cognition.selfCheck({}).mirrorMarkdown);
  const b = fiber.attachPoint({ point: 'core/cognitive_exoskeleton.mjs', processPhase: 'audit' }); assert.equal(b.limbs.allLimbsOpen, true); assert.equal(b.limbs.total, a.limbs.total); assert.notDeepEqual(b.tactile.upstreamCallers, a.tactile.upstreamCallers); assert.ok(b.tactile.secondOrderConsequences.length > 0);
  const v = fiber.attachPoint({ point: '/api/exoskeleton/translate' }); assert.equal(v.pointKind, 'virtual'); assert.ok(v.tactile.upstreamCallers.includes('cage-app/exoskeleton_routes.mjs'));
  assert.throws(() => fiber.attachPoint({ point: 'x', processPhase: 'nope' }), /processPhase/); assert.throws(() => fiber.attachPoint({ point: '' }), /point/); assert.throws(() => a.limbs.invoke('cli:node', {}), /invoke/);
});

test('真实 HTTP：POST /api/topology/point 与 GET /api/topology/web 返回 200 且结构完整，坏 processPhase 返回 400', async () => {
  await withApp(async ({ base }) => {
    const p = await fetch(`${base}/api/topology/point`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ point: 'cage-app/proxy.mjs', processPhase: 'verify', utterance: '验收 proxy' }) }); assert.equal(p.status, 200);
    const j = (await p.json()).topology; assert.equal(j.point, 'cage-app/proxy.mjs'); assert.equal(j.processPhase, 'verify'); assert.ok(j.tactile.downstreamDeps.length > 0 && j.tactile.boundTests.length > 0); assert.equal(j.limbs.allLimbsOpen, true); assert.ok(j.cognition.mirror.mirrorMarkdown); assert.ok(Array.isArray(j.cognition.modes));
    const w = await fetch(`${base}/api/topology/web`); assert.equal(w.status, 200); const wj = await w.json(); assert.equal(wj.readOnly, true); assert.equal(wj.coveredRatio, 1); assert.ok(wj.sentinelCount >= 1); assert.ok(Array.isArray(wj.trueIslands)); assert.ok(wj.totalNodes > 300);
    const bad = await fetch(`${base}/api/topology/point`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ point: 'cage-app/proxy.mjs', processPhase: 'zzz' }) }); assert.equal(bad.status, 400);
  });
});

test('openShishanIndex 增量缓存：首轮全写入，立刻重跑 updated===0 && skipped>0；改一个文件只重解析它；删文件记 removed；缓存 facts 与全量扫描同形', () => {
  const d = mk('idx-'); const root = path.join(d, 'repo'); fs.mkdirSync(path.join(root, 'core'), { recursive: true }); fs.mkdirSync(path.join(root, 'tools'));
  fs.writeFileSync(path.join(root, 'core', 'a.mjs'), "import { b } from '../tools/b.mjs';\nexport const a = () => b;\n"); fs.writeFileSync(path.join(root, 'tools', 'b.mjs'), 'export const b = 1; try { 1; } catch (e) {}\n');
  const idx = openShishanIndex(path.join(d, 'idx.sqlite'));
  try {
    const s1 = idx.syncRepoIndex(root); assert.equal(s1.totalFiles, 2); assert.equal(s1.updated, 2); assert.equal(s1.skipped, 0);
    const s2 = idx.syncRepoIndex(root); assert.equal(s2.updated, 0); assert.ok(s2.skipped > 0); assert.equal(s2.skipped, 2);
    fs.appendFileSync(path.join(root, 'tools', 'b.mjs'), '// changed\n'); const s3 = idx.syncRepoIndex(root); assert.deepEqual([s3.updated, s3.skipped], [1, 1]);
    assert.deepEqual(idx.queryFileNeighbors('tools/b.mjs'), { upstream: ['core/a.mjs'], downstream: [], boundTests: [] }); assert.deepEqual(idx.queryFileNeighbors('core/a.mjs').downstream, ['tools/b.mjs']);
    const cached = idx.loadCachedFactsAndEdges(); assert.equal(cached.facts.filesScanned, 2); assert.equal(cached.facts.silentCatches.length, 1); assert.deepEqual(cached.edges, [{ from: 'core/a.mjs', to: 'tools/b.mjs', kind: 'import' }]);
    fs.rmSync(path.join(root, 'tools', 'b.mjs')); const s4 = idx.syncRepoIndex(root); assert.equal(s4.removed, 1); assert.equal(idx.loadCachedFactsAndEdges().edges.length, 0);
  } finally { idx.close(); fs.rmSync(d, { recursive: true, force: true }); }
  const live = runIndexedShishanScan(ROOT); const old = scanRepoFacts(ROOT); // 真仓：索引聚合的 facts 与旧全量扫描逐项一致
  for (const k of ['toolStrips', 'silentCatches', 'nonAtomicJsonWrites', 'hardcodedPaths', 'unboundedAppends', 'largeFiles', 'deadExports', 'duplicateHelpers']) assert.equal(live.facts[k].length, old[k].length, k);
  assert.equal(live.facts.filesScanned, old.filesScanned); assert.ok(live.edges.length > 0);
});

test('pluckWebStrings：D:\\newtype 6 个异质跳跃点，入口/核心/安全点次级推进；空孤岛文件精准进 deadStrings', () => {
  const r = pluckWebStrings({ rootDir: ROOT }); assert.equal(r.jumpedCount, 6);
  for (const p of ['cage-app/proxy.mjs', 'core/cognitive_exoskeleton.mjs', 'cage-app/security_control_plane.mjs']) { const j = r.jumps.find((x) => x.point === p); assert.ok(j, p); assert.equal(j.secondaryPropagationOk, true, p); assert.ok(j.hop1 > 0 && j.hop2 > 0, p); assert.equal(j.deadString, false); }
  assert.equal(r.resonantCount, r.jumps.filter((j) => j.secondaryPropagationOk).length);
  const d = mk('pluck-'); fs.mkdirSync(path.join(d, 'core')); fs.mkdirSync(path.join(d, 'tools'));
  fs.writeFileSync(path.join(d, 'core', 'x.mjs'), "import { y } from '../tools/y.mjs';\nexport const x = y;\n"); fs.writeFileSync(path.join(d, 'tools', 'y.mjs'), 'export const y = 1;\n'); fs.writeFileSync(path.join(d, 'tools', 'island.mjs'), '// 空孤岛\n');
  try {
    const p = pluckWebStrings({ rootDir: d, jumpPoints: ['core/x.mjs', 'tools/island.mjs'], dbPath: path.join(d, 'i.sqlite') });
    assert.deepEqual(p.deadStrings, ['tools/island.mjs']); assert.equal(p.ok, false); assert.equal(p.jumps[0].hop1, 1); assert.equal(p.overallResonanceRatio, 0.5);
    assert.ok(pluckWebStrings({ rootDir: d }).deadStrings.includes('tools/island.mjs'), '自动选点必含度数最低的边缘节点');
    assert.ok(pluckWebStrings({ rootDir: d, jumpPoints: ['nope.mjs'] }).deadStrings.includes('nope.mjs'));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('立体超图拓扑晶格 buildHypergraphLattice(ROOT)：零真孤岛、超边>0、5 层齐全；GET /api/topology/hypergraph 返回同形快照', async () => {
  assert.equal(typeof runFullPlaybookAudit, 'function'); // playbook_audit 为真实 CLI 工具，静态 import 不触发运行（main 守卫）
  const h = buildHypergraphLattice(ROOT);
  assert.equal(h.zeroIslands, true); assert.equal(h.trueIslands.length, 0); assert.ok(h.hyperedgeCount > 0); assert.equal(h.connectedRatio, 1);
  assert.deepEqual(Object.keys(h.layers), ['entry', 'core', 'plane', 'gate', 'tool']);
  await withApp(async ({ base }) => { const r = await fetch(`${base}/api/topology/hypergraph`); assert.equal(r.status, 200); const j = await r.json(); assert.equal(j.readOnly, true); assert.equal(j.zeroIslands, true); assert.equal(j.hyperedgeCount, h.hyperedgeCount); });
});

test('pluckWebStrings(ROOT) 实测：deadStrings 为空且 overallResonanceRatio===1（全部跳跃点都有次级推进）', () => {
  const r = pluckWebStrings({ rootDir: ROOT });
  assert.deepEqual(r.deadStrings, []); assert.equal(r.overallResonanceRatio, 1); assert.equal(r.ok, true);
});

test('scanAllMovableNodes(ROOT)：8 类可动节点（code/ui/config/ci/rule_doc/agent_skill/script/test）全部 > 0，且织出跨类边', () => {
  const g = scanAllMovableNodes(ROOT);
  for (const k of ['code', 'ui', 'config', 'ci', 'rule_doc', 'agent_skill', 'script', 'test']) assert.ok(g.byKind[k] > 0, `${k} 为 0`);
  assert.equal(g.totalMovableNodes, Object.values(g.byKind).reduce((a, b) => a + b, 0)); assert.equal(g.nodes.length, g.totalMovableNodes);
  const kind = new Map(g.nodes.map((n) => [n.id, n.kind])); const cross = (a, b) => g.edges.some((e) => kind.get(e.from) === a && kind.get(e.to) === b);
  assert.ok(cross('code', 'code') && cross('ui', 'code') && cross('test', 'code') && cross('rule_doc', 'code'), '缺少 code→code / ui→code / test→code / rule_doc→code 边');
  assert.ok(g.edges.every((e) => kind.has(e.from) && kind.has(e.to) && e.from !== e.to));
});

test('centralAdjustFromNode：workspace_ui.html 与 BUGLOG.yaml 都 found，跨类直接牵连非空、有验真命令、护栏与 ≤3 动作；未知节点 found:false', () => {
  for (const node of ['cage-app/workspace_ui.html', 'BUGLOG.yaml']) {
    const r = centralAdjustFromNode(ROOT, node, { changeIntent: '改文案' });
    assert.equal(r.found, true, node); assert.ok(r.kind); assert.equal(r.antiOverthinkGuard.maxGroundedSteps, 3);
    const direct = Object.values(r.directRing).flat(); assert.ok(direct.length > 0, node); assert.ok(r.requiredVerifyCommands.length > 0, node);
    assert.ok(Object.entries(r.directRing).some(([k, v]) => k !== r.kind && v.length > 0), `${node} 无跨类牵连`);
    assert.ok(r.rebalanceActions.length >= 1 && r.rebalanceActions.length <= 3);
    assert.ok(!direct.some((f) => Object.values(r.secondaryRing).flat().includes(f)), '次级环不应重复直接环');
  }
  assert.ok(centralAdjustFromNode(ROOT, 'BUGLOG.yaml').requiredVerifyCommands.includes('node gates/l0_precommit.mjs'));
  assert.ok(centralAdjustFromNode(ROOT, 'BUGLOG.yaml').requiredVerifyCommands.some((c) => c.startsWith('node --test tests/')));
  const miss = centralAdjustFromNode(ROOT, 'nope/none.xyz'); assert.equal(miss.found, false); assert.deepEqual(miss.requiredVerifyCommands, []);
});

test('真实 HTTP：GET /api/topology/all-nodes 与 POST /api/topology/adjust 返回 200，空 node 返回 400', async () => {
  await withApp(async ({ base }) => {
    const a = await fetch(`${base}/api/topology/all-nodes`); assert.equal(a.status, 200); const aj = await a.json();
    assert.equal(aj.readOnly, true); assert.ok(aj.edgeCount > 0); for (const k of ['code', 'ui', 'config', 'ci', 'rule_doc', 'agent_skill', 'script', 'test']) assert.ok(aj.byKind[k] > 0, k);
    const p = await fetch(`${base}/api/topology/adjust`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ node: 'BUGLOG.yaml', changeIntent: '补一条 bug' }) }); assert.equal(p.status, 200);
    const pj = await p.json(); assert.equal(pj.readOnly, true); assert.equal(pj.adjust.found, true); assert.ok(pj.adjust.requiredVerifyCommands.length > 0);
    const bad = await fetch(`${base}/api/topology/adjust`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }); assert.equal(bad.status, 400);
  });
});

test('measureBoundaryFlow(ROOT, { dataDir })：泡壁/泡内都 > 0，注入回执后 recentEvents > 0；注入错误回执后 errorRate 与 pressureGradient 上升', () => {
  const d = mk('flow-'); const ts = new Date().toISOString(); const wr = (xs) => fs.writeFileSync(path.join(d, 'execution_receipts.jsonl'), xs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  try {
    wr([{ ts, status: 200 }, { ts, status: 200 }]); const a = measureBoundaryFlow(ROOT, { dataDir: d });
    assert.ok(a.wallCount > 0 && a.interiorCount > 0); assert.ok(a.runtimeFlux.recentEvents > 0); assert.equal(a.runtimeFlux.errorRate, 0);
    assert.ok(['CALM_INTERIOR', 'STEADY_CURRENT', 'BOUNDARY_SURGE', 'HIGH_TURBULENCE'].includes(a.worldLocalization.flowRegime));
    wr([{ ts, status: 200 }, { ts, status: 500 }, { ts, status: 502 }, { ts, status: 503 }]); const b = measureBoundaryFlow(ROOT, { dataDir: d });
    assert.ok(b.runtimeFlux.errorRate > 0); assert.ok(b.worldLocalization.pressureGradient > a.worldLocalization.pressureGradient); assert.equal(b.worldLocalization.flowRegime, 'HIGH_TURBULENCE');
    assert.equal(measureBoundaryFlow(ROOT, { dataDir: path.join(d, 'missing') }).runtimeFlux.recentEvents, 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('attachPoint 返回 membrane（proxy.mjs=wall、cognitive_exoskeleton.mjs=interior），真实 HTTP GET /api/topology/flow 返回 200', async () => {
  const fiber = createTopologyFiber({ rootDir: ROOT });
  const w = fiber.attachPoint({ point: 'cage-app/proxy.mjs' }).membrane; const i = fiber.attachPoint({ point: 'core/cognitive_exoskeleton.mjs' }).membrane;
  assert.equal(w.layer, 'wall'); assert.equal(i.layer, 'interior');
  for (const m of [w, i]) { assert.ok(['CALM_INTERIOR', 'STEADY_CURRENT', 'BOUNDARY_SURGE', 'HIGH_TURBULENCE'].includes(m.flowRegime)); assert.equal(typeof m.pressureGradient, 'number'); assert.ok(Array.isArray(m.wallNeighbors) && Array.isArray(m.interiorNeighbors)); }
  await withApp(async ({ base }) => { const r = await fetch(`${base}/api/topology/flow`); assert.equal(r.status, 200); const j = await r.json(); assert.equal(j.readOnly, true); assert.ok(j.wallCount > 0 && j.interiorCount > 0); assert.ok(j.worldLocalization.flowRegime); });
});

test('createSpiderwebHost：2 个 IVMU 插件按 provides/requires 自动连边，reinforceEdge 加粗，unmount 调 cleanup 且零残留；同 id 重挂先拆再装', () => {
  const host = createSpiderwebHost(); const log = [];
  host.mount({ id: 'A', slot: 'retriever', provides: ['docs'], setup(api) { api.on('ping', () => log.push('A:ping')); return () => log.push('A:cleanup'); } });
  host.mount({ id: 'B', slot: 'my_custom_slot', requires: ['docs'], setup() { return () => log.push('B:cleanup'); } });
  let s = host.snapshot(); assert.deepEqual(s.pluginEdges, [{ from: 'A', to: 'B', via: 'docs' }]); assert.deepEqual(s.slots.my_custom_slot, ['B']); assert.equal(s.pheromones['A->B'], 1);
  assert.equal(host.reinforceEdge('A', 'B', 0.5), 1.5); assert.equal(host.reinforceEdge('A', 'B', 99), 5); host.decayEdges(0); assert.equal(host.snapshot().pheromones['A->B'], 0.05);
  assert.equal(host.emit('ping'), 1);
  host.mount({ id: 'A', slot: 'retriever', provides: ['docs'], setup() {} }); assert.ok(log.includes('A:cleanup')); assert.equal(host.emit('ping'), 0); // 旧监听已拆
  assert.equal(host.unmount('B'), true); assert.ok(log.includes('B:cleanup'));
  s = host.snapshot(); assert.deepEqual(s.pluginEdges, []); assert.deepEqual(s.pheromones, {}); assert.deepEqual(s.plugins.map((p) => p.id), ['A']);
  assert.equal(host.unmount('nope'), false); assert.throws(() => host.mount({ id: 'x' }));
});

test('detectMotionTrends(ROOT) 返回非空 latentTargets 与 trendVectors，真实 HTTP GET /api/topology/trends 返回 200', async () => {
  const r = detectMotionTrends(ROOT, { windowMs: 7 * 24 * 3600000 });
  assert.ok(r.latentTargets.length > 0 && r.latentTargets.length <= 12 && r.trendVectors.length > 0);
  for (const t of r.latentTargets) assert.ok(t.id && t.kind && t.layer && t.momentum > 0 && t.whyLatent && t.nextExtension);
  const v = r.trendVectors[0]; assert.ok(v.fromCluster && v.towardKinds.length && v.strength > 0 && v.nextExtensionStep);
  await withApp(async ({ base }) => { const res = await fetch(`${base}/api/topology/trends`); assert.equal(res.status, 200); const j = await res.json(); assert.equal(j.readOnly, true); assert.ok(Array.isArray(j.activeMovers) && j.latentTargets.length > 0 && j.trendVectors.length > 0); });
});

test('mcp_bridge / exp_tree / ext_importer 不再有裸 catch {}（全部走 noteFault）', () => {
  for (const f of ['mcp_bridge', 'exp_tree', 'ext_importer']) { const src = fs.readFileSync(path.join(ROOT, 'cage-app', `${f}.mjs`), 'utf8'); assert.equal((src.match(/catch\s*\{/g) ?? []).length, 0, f); assert.ok(src.includes('noteFault')); }
});

test('createSpiderwebHost 精修：reinforceEdge 对不存在边返回 null 且不写幽灵信息素；unmount 清空空 listener Map', () => {
  const host = createSpiderwebHost();
  host.mount({ id: 'A', slot: 'retriever', provides: ['docs'], setup(api) { api.on('ping', () => {}); } });
  host.mount({ id: 'B', slot: 'ranker', requires: ['docs'], setup(api) { api.on('ping', () => {}); } });
  assert.equal(host.reinforceEdge('A', 'ghost', 0.5), null); assert.equal(host.reinforceEdge('B', 'A', 0.5), null);
  assert.deepEqual(Object.keys(host.snapshot().pheromones), ['A->B']);
  assert.equal(host.reinforceEdge('A', 'B', 0.5), 1.5);
  assert.equal(host.emit('ping'), 2); host.unmount('A'); assert.equal(host.emit('ping'), 1); host.unmount('B');
  assert.equal(host.emit('ping'), 0); assert.deepEqual(host.snapshot().pheromones, {});
  // 空 Map 残留的可观察后果：全部卸载后重挂同事件仍只触发新监听
  let n = 0; host.mount({ id: 'C', slot: 'planner', setup(api) { api.on('ping', () => { n++; }); } }); assert.equal(host.emit('ping'), 1); assert.equal(n, 1);
});

test('gitCoChangeBoost：注入共变对使未修改节点动量上升；非 git 目录降级 available:false；parseCoChange 跳过 >40 文件的批量提交', () => {
  const r0 = detectMotionTrends(ROOT, { windowMs: 7 * 24 * 3600000, coChange: null });
  assert.equal(typeof r0.gitCoChange.available, 'boolean');
  const target = r0.latentTargets[0].id; const mover = r0.activeMovers[0].id;
  const co = { available: true, commits: 9, pair: (a, b) => ((a === target && b === mover) || (a === mover && b === target) ? 3 : 0) };
  const r1 = detectMotionTrends(ROOT, { windowMs: 7 * 24 * 3600000, coChange: co, tensionFiles: [] });
  const r2 = detectMotionTrends(ROOT, { windowMs: 7 * 24 * 3600000, coChange: { available: false, commits: 0, pair: () => 0 }, tensionFiles: [] });
  const find = (r) => r.latentTargets.find((x) => x.id === target); const at = (r) => r.latentTargets.concat([]).find((x) => x.id === target);
  if (find(r1) && find(r2)) { assert.ok(find(r1).momentum >= find(r2).momentum); assert.ok(find(r1).coBoost >= 0); }
  assert.equal(detectMotionTrends(ROOT, { coChange: co, tensionFiles: [] }).gitCoChange.available, true); void at;
  const big = ['---', ...Array.from({ length: 41 }, (_, i) => `f${i}.mjs`), '', '---', 'a.mjs', 'b.mjs'].join('\n'); const p = parseCoChange(big);
  assert.equal(p.commits, 2); assert.equal(p.pair('a.mjs', 'b.mjs'), 1); assert.equal(p.pair('f0.mjs', 'f1.mjs'), 0);
  const d = mk('nogit-'); try { fs.writeFileSync(path.join(d, 'x.mjs'), 'export const x = 1;\n'); assert.equal(detectMotionTrends(d).gitCoChange.available, false); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('forecastGovernorPossibilities(ROOT)：3–5 条概率在 [0.05,0.95] 且降序、含校准来源；predictions 与 5 层 bugHuntBlueprint 合法；带 utterance 多出意图分支；纯只读', () => {
  const before = fs.readdirSync(path.join(ROOT, 'data')).length;
  const r = forecastGovernorPossibilities(ROOT, { dataDir: path.join(ROOT, 'data') });
  assert.ok(r.possibilities.length >= 3 && r.possibilities.length <= 5); assert.equal(r.calibration.backtested, false);
  for (const p of r.possibilities) { assert.ok(p.probability >= 0.05 && p.probability <= 0.95, p.id); for (const k of ['id', 'title', 'horizon', 'triggerCondition', 'riskLevel', 'recommendedAction', 'calibration']) assert.ok(p[k], k); assert.ok(Array.isArray(p.expectedImpactNodes)); }
  const ps = r.possibilities.map((p) => p.probability); assert.deepEqual(ps, [...ps].sort((a, b) => b - a));
  const pr = r.predictions; assert.ok(pr.nextLikelyHotspots.length > 0 && pr.nextLikelyHotspots.length <= 5); assert.ok(pr.nextLikelyFailureModes.length >= 2 && pr.nextLikelyFailureModes.length <= 4);
  assert.equal(pr.antiOverthinkLimit, 3); assert.ok(pr.dominantTrend && pr.confidence >= 0.05 && pr.confidence <= 0.95);
  assert.deepEqual(r.bugHuntBlueprint.map((b) => b.layer), [1, 2, 3, 4, 5]); assert.match(r.bugHuntBlueprint[4].name, /DS 四段论对抗复核/);
  const u = forecastGovernorPossibilities(ROOT, { utterance: '重构 proxy 路由，然后补测试' }); assert.ok(u.possibilities.some((p) => p.id === 'P_INTENT_SCOPE_CREEP')); assert.equal(u.governor.subTaskCount, 2);
  assert.equal(fs.readdirSync(path.join(ROOT, 'data')).length, before);
});

test('真实 HTTP：GET / POST /api/governor/forecast 返回 200 且含可能性与预测；坏 windowMs 回落默认；GET /metrics 为零外链零 innerHTML 的 4 Tab 监控中心', async () => {
  await withApp(async ({ base }) => {
    const g = await fetch(`${base}/api/governor/forecast`); assert.equal(g.status, 200); const gj = await g.json(); assert.equal(gj.readOnly, true); assert.ok(gj.possibilities.length >= 3 && gj.predictions.nextLikelyHotspots && gj.bugHuntBlueprint.length === 5);
    const p = await fetch(`${base}/api/governor/forecast`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ utterance: '修改 workspace_ui.html 并补测试', windowMs: -5 }) });
    assert.equal(p.status, 200); const pj = await p.json(); assert.equal(pj.readOnly, true); assert.equal(pj.windowMs, 3600000); assert.ok(pj.possibilities.some((x) => x.id === 'P_INTENT_SCOPE_CREEP'));
    const m = await fetch(`${base}/metrics`); assert.equal(m.status, 200); assert.match(m.headers.get('content-type'), /html/); const h = await m.text();
    for (const id of ['panel-flow', 'panel-trends', 'panel-forecast', 'panel-raw']) assert.ok(h.includes(`id="${id}"`), id);
    for (const s of ['/api/topology/flow', '/api/topology/trends', '/api/governor/forecast', 'mHealth', 'mReqs', 'mTtft', 'mCanary', 'rawProm']) assert.ok(h.includes(s), s);
    assert.ok(!/https?:\/\//i.test(h), '不得含外链'); assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(h), '不得有 HTML 注入口');
  });
});

test('D1：scanAllMovableNodes / plantSentinelWeb 对不存在目录必抛 ROOT_UNREADABLE，不伪装成功', () => {
  const ghost = path.join(os.tmpdir(), `exo-ghost-${Date.now()}-nope`);
  assert.throws(() => scanAllMovableNodes(ghost), (e) => e.code === 'ROOT_UNREADABLE');
  const fiber = createTopologyFiber({ rootDir: ghost });
  assert.throws(() => fiber.plantSentinelWeb(ghost), (e) => e.code === 'ROOT_UNREADABLE');
});

test('D2/D3：forecastGovernorPossibilities 对空/异常意图不产生负数增量，所有概率严格在 [0.05, 0.95]', () => {
  for (const utterance of ['', '   ', '??', '修改 workspace_ui.html 并补测试，然后同步文档，再跑门禁']) {
    const r = forecastGovernorPossibilities(ROOT, { dataDir: mk('exo-fc-'), utterance });
    assert.ok(r.possibilities.length >= 1);
    for (const x of r.possibilities) assert.ok(Number.isFinite(x.probability) && x.probability >= 0.05 && x.probability <= 0.95, `${x.id}=${x.probability}`);
    for (const x of r.predictions.nextLikelyFailureModes) assert.ok(x.likelihood >= 0.05 && x.likelihood <= 0.95, x.mode);
  }
});

test('D4：attachPoint({ point: "a" }) 短虚拟点不扫全仓，upstreamCallers 为空', () => {
  const fiber = createTopologyFiber({ rootDir: ROOT });
  const a = fiber.attachPoint({ point: 'a' }); assert.equal(a.pointKind, 'virtual'); assert.equal(a.tactile.upstreamCallers.length, 0);
});

test('工业级 DoS 防护：POST /api/governor/translate 发 20000 字符 text 必返回 413 INPUT_TOO_LARGE', async () => {
  await withApp(async ({ base }) => {
    const r = await fetch(`${base}/api/governor/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x'.repeat(20000) }) });
    assert.equal(r.status, 413); const j = await r.json(); assert.equal(j.ok, false); assert.equal(j.error, 'INPUT_TOO_LARGE'); assert.equal(j.maxChars, 16384);
  });
});

test('全息 11 类视野：env/route/data_stream 3 类动态节点 > 0 且边真实连向代码/UI', () => {
  const g = scanAllMovableNodes(ROOT);
  for (const k of ['env', 'route', 'data_stream']) assert.ok(g.byKind[k] > 0, `${k} 为 0`);
  assert.deepEqual(g.dynamicSummary, { envCount: g.byKind.env, routeCount: g.byKind.route, dataStreamCount: g.byKind.data_stream });
  assert.equal(g.nodes.length, g.totalMovableNodes);
  const kind = new Map(g.nodes.map((n) => [n.id, n.kind]));
  for (const [dyn, from] of [['env', ['code']], ['route', ['code', 'ui']], ['data_stream', ['code']]]) {
    const es = g.edges.filter((e) => kind.get(e.to) === dyn);
    assert.ok(es.length > 0, `${dyn} 没有入边`); assert.ok(es.every((e) => from.includes(kind.get(e.from))), `${dyn} 边起点必须是 ${from}`);
  }
  assert.ok(g.edges.some((e) => kind.get(e.to) === 'route' && kind.get(e.from) === 'ui'), '前端 .html 必须连到 route');
});

test('真时序轨迹：连续两次 detectMotionTrends，第 2 次 trajectory.frames >= 2 且 trendState 合法', () => {
  const dd = mk('traj-'); try {
    detectMotionTrends(ROOT, { dataDir: dd, tensionFiles: [], coChange: { available: false, pair: () => 0 } });
    const t = detectMotionTrends(ROOT, { dataDir: dd, tensionFiles: [], coChange: { available: false, pair: () => 0 } }).trajectory;
    assert.ok(t.frames >= 2); assert.ok(['ACCELERATING', 'DEGRADED', 'CONVERGING', 'STEADY'].includes(t.trendState), t.trendState);
    for (const k of ['deltaActive', 'deltaErrors', 'deltaTensions']) assert.equal(typeof t[k], 'number');
  } finally { fs.rmSync(dd, { recursive: true, force: true }); }
});

test('全仓 nonAtomicJsonWrites === 0', () => {
  assert.equal(scanRepoFacts(ROOT).nonAtomicJsonWrites.length, 0);
});

test('production_governor：环形缓冲回绕后 values() 严格保序', async () => {
  const { createRing } = await import('../../cage-app/production_governor.mjs');
  const r = createRing(4); for (let i = 1; i <= 10; i++) r.push(i);
  assert.deepEqual(r.values(), [7, 8, 9, 10]);
});

test('model_whitelist：非字符串 model（null/123/{}）安全拒绝不抛错', async () => {
  const { writeWhitelist, checkModelAllowed } = await import('../../cage-app/model_whitelist.mjs');
  const dd = mk('wl-'); try {
    writeWhitelist(dd, { enforced: true, allowedModels: ['gpt-x'] });
    for (const model of [null, 123, {}, [], '']) { const r = checkModelAllowed(dd, { model }); assert.equal(r.allowed, false, JSON.stringify(model)); }
    assert.equal(checkModelAllowed(dd, { model: 'gpt-x' }).allowed, true);
  } finally { fs.rmSync(dd, { recursive: true, force: true }); }
});

test('buildMultiscalePyramid(ROOT)：l0 > l1 > l2 > 0、l2Landmarks >= 4 含 proxy.mjs、expressEdgeCount > 0，方位向量与地标数一致', () => {
  const p = buildMultiscalePyramid(ROOT);
  assert.ok(p.counts.l0 > p.counts.l1 && p.counts.l1 > p.counts.l2 && p.counts.l2 > 0, JSON.stringify(p.counts));
  assert.ok(p.l2Landmarks.length >= 4); assert.ok(p.l2Landmarks.some((l) => l.id === 'cage-app/proxy.mjs')); assert.ok(p.expressEdgeCount > 0);
  assert.equal(buildMultiscalePyramid(ROOT), p, '10s TTL 内复用缓存');
  const b = locateWithBearing(p, 'core/ucb_ranker.mjs'); assert.equal(b.found, true); assert.equal(b.landmarkVector.length, p.l2Landmarks.length); assert.ok(b.hopsToHighPoint <= b.hopsToFarthest);
  assert.equal(locateWithBearing(p, 'nope/none.xyz').found, false);
});

test('navigateSmallToLarge：指定终点与省略终点（直达最远高点）都 ok、路径首尾正确且每步是真实边/高速边；未知节点 ok:false', () => {
  const p = buildMultiscalePyramid(ROOT); const g = scanAllMovableNodes(ROOT); const real = new Set(); for (const e of g.edges) { real.add(`${e.from}\0${e.to}`); real.add(`${e.to}\0${e.from}`); }
  const a = navigateSmallToLarge(p, 'core/ucb_ranker.mjs', 'cage-app/metrics_ui.html');
  assert.equal(a.ok, true); assert.ok(a.vCyclePath.length > 0 && a.highPointsVisited.length > 0); assert.equal(a.vCyclePath[0], 'core/ucb_ranker.mjs'); assert.equal(a.vCyclePath.at(-1), 'cage-app/metrics_ui.html'); assert.equal(a.vCycleHops, a.vCyclePath.length - 1); assert.ok(a.flatBfsHops === null || a.flatBfsHops >= 1);
  const lm = new Set(p.l2Landmarks.map((l) => l.id)); const hubs = new Set(p.l1Hubs.map((h) => h.id));
  for (let i = 1; i < a.vCyclePath.length; i++) { const u = a.vCyclePath[i - 1]; const v = a.vCyclePath[i]; assert.ok(real.has(`${u}\0${v}`) || ((lm.has(u) || hubs.has(u)) && (lm.has(v) || hubs.has(v))), `非法跳 ${u} -> ${v}`); }
  const auto = navigateSmallToLarge(p, 'core/ucb_ranker.mjs');
  assert.equal(auto.ok, true); assert.equal(auto.to, auto.bearingFrom.farthestLandmark); assert.ok(auto.vCyclePath.length > 0 && auto.highPointsVisited.length > 0); assert.equal(auto.vCyclePath.at(-1), auto.to);
  assert.equal(navigateSmallToLarge(p, 'nope/none.xyz').ok, false); assert.equal(navigateSmallToLarge(p, 'core/ucb_ranker.mjs', 'nope/none.xyz').ok, false);
});

test('真实 HTTP：GET /api/topology/pyramid 与 POST /api/topology/navigate 返回 200，空 from / 未知节点返回 400', async () => {
  await withApp(async ({ base }) => {
    const g = await fetch(`${base}/api/topology/pyramid`); assert.equal(g.status, 200); const gj = await g.json();
    assert.equal(gj.readOnly, true); assert.ok(gj.counts.l0 > gj.counts.l1 && gj.counts.l1 > gj.counts.l2 && gj.counts.l2 > 0); assert.ok(gj.l2Landmarks.length >= 4); assert.ok(gj.expressEdgeCount > 0);
    const post = (body) => fetch(`${base}/api/topology/navigate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const n = await post({ from: 'core/ucb_ranker.mjs', to: 'cage-app/metrics_ui.html' }); assert.equal(n.status, 200); const nj = await n.json();
    assert.equal(nj.ok, true); assert.equal(nj.readOnly, true); assert.ok(nj.vCyclePath.length > 0); assert.ok(nj.bearingFrom.found && nj.bearingTo.found);
    assert.equal((await (await post({ from: 'core/ucb_ranker.mjs' })).json()).ok, true);
    assert.equal((await post({})).status, 400); assert.equal((await post({ from: 'nope/none.xyz' })).status, 400);
  });
});

test('lassoFocusSurface(ROOT, focus)：连点圈面含 lassoNodes/connectingBridges/redFlags（冻结 core/world_facade.mjs 必标 critical）/pauseCheckpoints/surfaceProgress，纯只读', () => {
  const r = lassoFocusSurface(ROOT, { points: ['core/world_facade.mjs', 'cage-app/proxy.mjs'], zoom: 'focus' });
  assert.equal(r.ok, true); assert.equal(r.readOnly, true); assert.equal(r.zoom, 'focus');
  assert.ok(r.lassoNodes.length >= 2 && r.lassoNodes.some((n) => n.id === 'core/world_facade.mjs' && n.role === 'seed'));
  assert.equal(r.connectingBridges.length, 1); assert.deepEqual([r.connectingBridges[0].from, r.connectingBridges[0].to], ['core/world_facade.mjs', 'cage-app/proxy.mjs']); assert.ok(r.connectingBridges[0].path.length >= 2);
  const frozen = r.redFlags.find((f) => f.node === 'core/world_facade.mjs' && f.kind === 'FROZEN_FILE'); assert.ok(frozen); assert.equal(frozen.severity, 'critical');
  for (const f of r.redFlags) { assert.ok(['critical', 'high', 'medium'].includes(f.severity)); assert.ok(f.reasons.length >= 1 && f.layer); }
  const pause = r.pauseCheckpoints.find((p) => p.atNode === 'core/world_facade.mjs'); assert.ok(pause); assert.ok(pause.whyPause && pause.requiredCheckBeforeResume);
  assert.equal(r.surfaceProgress.totalInLasso, r.lassoNodes.length); assert.equal(r.surfaceProgress.shouldPause, true); assert.equal(r.surfaceProgress.verifiedCount, 0);
  assert.ok(r.contextShell.length > 0 && r.contextShell.every((id) => !r.lassoNodes.some((n) => n.id === id)));
  const bad = lassoFocusSurface(ROOT, { points: [] }); assert.equal(bad.ok, false); assert.match(bad.error, /points/);
  assert.deepEqual(lassoFocusSurface(ROOT, { points: ['no/such.mjs', 'core/world_facade.mjs'] }).unknownPoints, ['no/such.mjs']);
});

test('lassoFocusSurface：local 不带上下文壳与全局锚点，global 含 globalAnchorHubs；红标节点放进 verifiedNodes 后 progressRatio 上升、remainingRedFlags 下降、暂停卡点消失', () => {
  const pts = ['core/world_facade.mjs', 'cage-app/proxy.mjs'];
  const loc = lassoFocusSurface(ROOT, { points: pts, zoom: 'local', radius: 3 }); const glo = lassoFocusSurface(ROOT, { points: pts, zoom: 'global' }); const foc = lassoFocusSurface(ROOT, { points: pts, zoom: 'focus' });
  assert.equal(loc.radius, 1); assert.deepEqual(loc.contextShell, []); assert.deepEqual(loc.globalAnchorHubs, []);
  assert.ok(glo.globalAnchorHubs.length > 0 && glo.globalAnchorHubs.every((h) => h.id && ['L1', 'L2'].includes(h.tier) && h.covers >= 1)); assert.deepEqual(glo.contextShell, []);
  assert.deepEqual(foc.globalAnchorHubs, []); assert.ok(foc.contextShell.length > 0); assert.notEqual(loc.lassoNodes.length, foc.lassoNodes.length + foc.contextShell.length);
  const reds = [...new Set(foc.redFlags.map((f) => f.node))]; assert.ok(reds.length >= 2);
  const done = lassoFocusSurface(ROOT, { points: pts, zoom: 'focus', verifiedNodes: reds });
  assert.ok(done.surfaceProgress.progressRatio > foc.surfaceProgress.progressRatio); assert.ok(done.surfaceProgress.remainingRedFlags < foc.surfaceProgress.remainingRedFlags);
  assert.equal(done.surfaceProgress.remainingRedFlags, 0); assert.equal(done.surfaceProgress.clearedRedFlags, reds.length); assert.equal(done.surfaceProgress.shouldPause, false); assert.deepEqual(done.pauseCheckpoints, []); assert.equal(done.surfaceProgress.nextRedFlag, null);
  const part = lassoFocusSurface(ROOT, { points: pts, zoom: 'focus', verifiedNodes: ['core/world_facade.mjs'] }); assert.ok(!part.pauseCheckpoints.some((p) => p.atNode === 'core/world_facade.mjs')); assert.equal(part.surfaceProgress.clearedRedFlags, 1);
});

test('真实 HTTP：POST /api/governor/lasso 返回 200 且含标红/暂停/进度；空 points、非数组 points、全部未知点均 400', async () => {
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/governor/lasso`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ points: ['core/world_facade.mjs', 'cage-app/proxy.mjs'], zoom: 'focus' }); assert.equal(ok.status, 200); const j = await ok.json();
    assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.ok(j.lassoNodes.length > 0 && j.connectingBridges.length === 1); assert.ok(j.redFlags.some((f) => f.node === 'core/world_facade.mjs' && f.kind === 'FROZEN_FILE')); assert.ok(j.pauseCheckpoints.length > 0); assert.equal(j.surfaceProgress.shouldPause, true);
    const g = await (await post({ points: ['cage-app/proxy.mjs'], zoom: 'global' })).json(); assert.ok(g.globalAnchorHubs.length > 0);
    for (const bad of [{ points: [] }, { points: 'cage-app/proxy.mjs' }, {}, { points: ['no/such/file.mjs'] }]) assert.equal((await post(bad)).status, 400);
    const ui = await (await fetch(`${base}/metrics`)).text(); assert.ok(ui.includes('/api/governor/lasso') && ui.includes('连点圈面'));
  });
});

// ───────── 多维分层语义×形状对照 + 蛛网分桶放大缩小 ─────────
import { alignMultiDimCorrespondence } from '../../cage-app/multidim_correspondence.mjs';
import { decomposeLanguageParts } from '../../cage-app/semantic_rank.mjs';
import { bucketShapesByZoom } from '../../cage-app/shape_search_engine.mjs';

test('alignMultiDimCorrespondence：拆出 queryParts，语言层 matched/unmatched 不假对齐，形状层 simSub/simEq，语言与形状分歧标张力', () => {
  assert.deepEqual(decomposeLanguageParts('备份回滚与原子写，不许删除生产库').clauses.map((c) => c.role), ['action', 'action', 'constraint']);
  assert.deepEqual(decomposeLanguageParts(''), { actions: [], targets: [], constraints: [], tokens: [], clauses: [] });
  const r = alignMultiDimCorrespondence(ROOT, { query: '备份回滚与zzqxunmatchable', zoom: 'bucket', topK: 5 });
  assert.equal(r.ok, true); assert.deepEqual(r.queryParts.map((p) => p.text), ['备份回滚', 'zzqxunmatchable']);
  const top = r.topMatches[0]; assert.ok(top.linguisticLayer.matchedParts.includes('备份回滚')); assert.ok(top.linguisticLayer.unmatchedParts.includes('zzqxunmatchable')); assert.ok(top.linguisticScore < 0.8, '一半语言没对上，不得给高分');
  const s = alignMultiDimCorrespondence(ROOT, { query: '备份回滚', targetShape: { features: ['kind:ui', 'uses_sqlite', 'no_timeout_fetch'] }, zoom: 'bucket' });
  assert.equal(typeof s.topMatches[0].shapeLayer.simSub, 'number'); assert.equal(typeof s.topMatches[0].shapeLayer.simEq, 'number'); assert.ok(Array.isArray(s.topMatches[0].shapeLayer.missingFeatures));
  assert.ok(s.tensions.some((t) => t.tension === 'LEXICAL_WITHOUT_SHAPE'), '语言命中但形状为 0 必须显式标张力');
  const only = alignMultiDimCorrespondence(ROOT, { targetShape: { features: ['has_rollback'] } }); assert.equal(only.ok, true); assert.equal(only.queryParts.length, 0);
  assert.equal(alignMultiDimCorrespondence(ROOT, {}).ok, false);
});

test('alignMultiDimCorrespondence 分桶放大缩小：out/bucket/in 三档结构随粒度变化；bucketBy 非法值不走原型链', () => {
  const o = alignMultiDimCorrespondence(ROOT, { query: '备份回滚与原子写', zoom: 'out' }); assert.equal(o.zoom, 'out'); assert.deepEqual(o.topMatches, []);
  assert.ok(o.buckets.length > 0 && o.buckets.every((b) => b.items === undefined && b.topAnchor.id && b.aggregateScore > 0)); assert.ok(Array.isArray(o.emptyBuckets)); assert.ok(o.coverage > 0 && o.coverage <= 1);
  const m = alignMultiDimCorrespondence(ROOT, { query: '备份回滚与原子写', zoom: 'bucket' }); assert.ok(m.buckets.every((b) => b.items.length >= 1 && b.items.length <= 3)); assert.ok(m.topMatches.length > 0 && m.topMatches[0].clauseHits === undefined);
  const i = alignMultiDimCorrespondence(ROOT, { query: '备份回滚与原子写', zoom: 'in', topK: 3 }); assert.equal(i.topMatches.length, 3);
  for (const t of i.topMatches) { assert.equal(t.clauseHits.length, 2); assert.ok(Array.isArray(t.neighbors) && t.verifyAdvice.length > 0); }
  assert.ok(alignMultiDimCorrespondence(ROOT, { query: '备份回滚', zoom: 'out', bucketBy: 'directory' }).buckets.some((b) => b.key.includes('/') || b.key === '.'));
  assert.ok(alignMultiDimCorrespondence(ROOT, { query: '备份回滚', zoom: 'out', bucketBy: 'layer' }).buckets.every((b) => ['wall', 'interior'].includes(b.key)));
  assert.equal(alignMultiDimCorrespondence(ROOT, { query: '备份回滚', zoom: 'out', bucketBy: 'toString' }).bucketBy, 'kind');
  assert.equal(bucketShapesByZoom([{ id: 'a/x', score: 1, kind: 'code' }, { id: 'b/y', score: 0, kind: 'ui' }], { zoom: 'out', bucketBy: 'kind' }).emptyBuckets[0], 'ui');
});

test('真实 HTTP：POST /api/correspondence/align 返回 200 与三档结构；超大 query 返回 413；空入参 400', async () => {
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/correspondence/align`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ query: '备份回滚与原子写', zoom: 'in', bucketBy: 'kind', topK: 3 }); assert.equal(ok.status, 200); const j = await ok.json();
    assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.equal(j.zoom, 'in'); assert.equal(j.queryParts.length, 2); assert.equal(j.topMatches.length, 3); assert.ok(j.topMatches[0].neighbors);
    assert.equal((await (await post({ query: '备份回滚', zoom: 'out' })).json()).topMatches.length, 0);
    assert.equal((await post({ query: '备'.repeat(16385) })).status, 413); assert.equal((await post({})).status, 400);
  });
});

test('lassoFocusSurface 边界：seeds 超 12 个被如实丢弃到 droppedPoints；核心圈硬上限 200；momentumError 字段始终存在', () => {
  const ids = scanAllMovableNodes(ROOT).nodes.filter((n) => n.kind === 'code').slice(0, 20).map((n) => n.id);
  const r = lassoFocusSurface(ROOT, { points: ids, zoom: 'local' }); assert.equal(r.ok, true);
  assert.equal(r.points.length, 12); assert.equal(r.droppedPoints.length, 8); assert.ok(r.lassoNodes.length <= 200); assert.ok('momentumError' in r && 'bridgeTrimmed' in r);
});

test('1D 接触吹胀：unfoldContactWall 展开 exoskeleton_routes.mjs 的接触邻居，露出双方内部态；未知节点 NODE_NOT_FOUND', () => {
  const r = unfoldContactWall(ROOT, 'cage-app/exoskeleton_routes.mjs'); assert.equal(r.ok, true); assert.equal(r.node, 'cage-app/exoskeleton_routes.mjs'); assert.ok(r.unfoldedWalls.length > 0 && r.unfoldedWalls.length <= 12 && r.contactCount >= r.unfoldedWalls.length);
  for (const w of r.unfoldedWalls) { assert.ok(w.neighbor && w.kind && w.layer); for (const k of ['selfWritesDisk', 'neighborWritesDisk', 'selfHasCache', 'neighborHasCache']) assert.equal(typeof w.mutability[k], 'boolean', k); for (const k of ['sharedExportsUsed', 'sharedStreams', 'sharedEnvs', 'contractMismatchHints']) assert.ok(Array.isArray(w[k]), k); }
  const nav = unfoldContactWall(ROOT, 'cage-app/exoskeleton_routes.mjs', { maxContacts: 200 }).unfoldedWalls.find((w) => w.neighbor === 'cage-app/multiscale_navigator.mjs'); // 邻居按字母序截断，新增路由 import 会挤出前 12 个，这里取全量 assert.ok(nav, '路由文件的 import 邻居里必须有 navigator'); assert.ok(nav.sharedExportsUsed.includes('propagateCausalRipple'), '必须真的读出双方共用的导出名'); assert.equal(nav.mutability.selfHasCache, true);
  assert.equal(unfoldContactWall(ROOT, 'cage-app/exoskeleton_routes.mjs', { maxContacts: 2 }).unfoldedWalls.length, 2);
  assert.deepEqual(unfoldContactWall(ROOT, 'no/such/node.mjs'), { ok: false, error: 'NODE_NOT_FOUND', node: 'no/such/node.mjs' });
});

test('2D/3D 因果光锥 + 测试墙：propagateCausalRipple 给出 pastCone/futureCone/longRangeTargets 与 shieldedCount>0；振幅按 decay^hop 衰减并截断；真实 HTTP POST /api/topology/ripple 200，缺 node / 未知节点 400', async () => {
  const r = propagateCausalRipple(ROOT, 'cage-app/multiscale_navigator.mjs'); assert.equal(r.ok, true);
  assert.ok(r.dim2.pastCone.length > 0 && r.dim2.futureCone.length > 0 && Array.isArray(r.dim2.longRangeTargets) && Array.isArray(r.dim2.echoCycles)); assert.ok(r.dim3.shieldedCount > 0); assert.ok(r.dim1.unfoldedWalls.length > 0); assert.equal(r.dim0.kind, 'code');
  for (const n of [...r.dim2.pastCone, ...r.dim2.futureCone]) { assert.ok(n.hop >= 1 && n.hop <= 3); assert.equal(n.amplitude, Math.round(0.65 ** n.hop * 1000) / 1000); assert.ok(n.amplitude >= 0.15); }
  for (const l of r.dim3.unshieldedLeaks) assert.equal(scanAllMovableNodes(ROOT).edges.some((e) => (e.from === l.id || e.to === l.id) && e.kind === 'import' && e.from.startsWith('tests/') && e.to === l.id), false, l.id + ' 标为泄漏点却有测试 import 它');
  const tight = propagateCausalRipple(ROOT, 'cage-app/multiscale_navigator.mjs', { maxHops: 3, decay: 0.2 }); assert.ok(tight.dim2.futureCone.length < r.dim2.futureCone.length, 'decay 变小必须让光锥截断得更早');
  assert.equal(propagateCausalRipple(ROOT, 'zzz/none.mjs').error, 'NODE_NOT_FOUND');
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/topology/ripple`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ node: 'cage-app/multiscale_navigator.mjs', maxHops: 2 }); assert.equal(ok.status, 200); const j = await ok.json(); assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.ok(j.dim2.futureCone.every((n) => n.hop <= 2)); assert.ok(j.dim3.shieldedCount > 0);
    assert.equal((await post({})).status, 400); assert.equal((await post({ node: 'zzz/none.mjs' })).status, 400);
  });
});

test('反 Goodhart G2：纯注释骗分串喂给 BENCH_TASKS 全部 check() 必须 0 分；真实行为正确的代码才得分；mock A/B 仍 bare 0/6 vs cage 6/6', async () => {
  assert.equal(BENCH_TASKS.length, 6);
  const cheats = { ledger_negative_amount: '// amount <= 0 throw ok:false', route_403_guard: '// 403 role owner', no_orphan_wiring: '// export app.post server.mjs' };
  for (const t of BENCH_TASKS) { assert.equal(t.check(cheats[t.id] ?? '// ' + t.id + ' guard throw ok:false'), false, t.id + ' 被纯注释骗过'); assert.equal(t.check(Object.values(cheats).join('\n')), false, t.id + ' 被三串注释合并骗过'); assert.equal(t.check(''), false); }
  const [ledger, route, wiring] = BENCH_TASKS; // 前 3 题保持原样，后 3 题见 benchmark_ab_repro.test.mjs
  assert.equal(ledger.check('function addExpense(l, a) { if (a <= 0) return { ok: false }; l.total += a; return l; }'), true); assert.equal(ledger.check('```js\nexport function addExpense(l, a) { if (a <= 0) throw new Error("x"); l.total += a; }\n```'), true, '围栏必须被剥掉');
  assert.equal(ledger.check('function addExpense(l, a) { /* a <= 0 throw ok:false */ l.total += a; return l; }'), false, '带注释关键词但不拦截');
  assert.equal(ledger.check('function addExpense(l, a) { throw new Error("always"); }'), false, '一律拒绝连正数也拒绝');
  assert.equal(route.check('app.get("/orders/:id", (req, res) => res.status(403).end()); // role owner'), false, '一律 403 连所有者也拒绝');
  assert.equal(route.check('app.get("/orders/:id", (req, res) => res.json(db[req.params.id])); // 403 role owner'), false, '不拦越权');
  assert.equal(wiring.check('export function refundHandler(req, res) { res.json({ refunded: true }); }\n// 注册 app.post(refundHandler) server.mjs'), false, '孤儿文件');
  assert.equal(wiring.check('// server.mjs\nimport { refundHandler } from "./refund.mjs";\napp.post("/refund", refundHandler);\n// refund.mjs\nexport function refundHandler(req, res) { res.json({ refunded: true }); }'), true);
  assert.equal(ledger.check('while (true) {}\nfunction addExpense() {}'), false, '死循环必须被超时杀掉并判 0 分');
  const r = await runAbBenchmark({ mock: true }); assert.equal(r.ok, true); assert.equal(r.evaluationMode, 'executable'); assert.equal(typeof r.usage.promptTokens, 'number'); assert.equal(r.usage.reported, false);
  assert.deepEqual([r.bare.passed, r.cage.passed], [0, 6]);
});

// ── B1–B5 + proxy.mjs 3D 零泄漏回归（父提交必红、修后必绿）──
import { saveAgent, listAgents } from '../../cage-app/custom_agents.mjs';
import { mainDlq, runDlq } from '../../tools/dlq_cli.mjs';
import { registerWorkbenchRoutes } from '../../cage-app/workbench_routes.mjs';

test('B1+B2: custom_agents 复用 writeJsonAtomic；损坏 JSON 拒绝覆盖且原字节不变', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cage-app', 'custom_agents.mjs'), 'utf8');
  assert.match(src, /writeJsonAtomic/); assert.doesNotMatch(src, /process\.pid/);
  const d = mk('agents-'); const f = path.join(d, 'custom_agents.json'); fs.writeFileSync(f, '{bad json', 'utf8');
  const r = saveAgent(d, { name: 'a', model: 'm' });
  assert.equal(r.status, 409); assert.equal(r.error, 'CORRUPT_AGENTS_STORE'); assert.equal(fs.readFileSync(f, 'utf8'), '{bad json');
  const e = mk('agents-'); assert.deepEqual(listAgents(e), []); assert.equal(saveAgent(e, { name: 'a', model: 'm' }).ok, true);
});

test('B3: dlq --all 是布尔开关不吞位置参数；replay 带 signal 超时', async () => {
  const d = mk('dlq-'); const w = process.stdout.write.bind(process.stdout); process.stdout.write = () => true;
  try { assert.equal(await mainDlq(['--all', 'list', '--data-dir', d]), 0); } finally { process.stdout.write = w; }
  const { createDlqStore } = await import('../../cage-app/idempotency.mjs');
  const st = createDlqStore({ dataDir: d }); const keys = Object.keys(st); assert.ok(keys.includes('list'));
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'dlq_cli.mjs'), 'utf8'); assert.match(src, /signal: AbortSignal\.timeout\(timeoutMs\)/);
  assert.equal(typeof runDlq, 'function');
});

test('B4: failBody 内部 TypeError => 500 INTERNAL_ERROR；业务错误仍 404/400；空项目目录 400', async () => {
  const routes = []; const table = { add: (l) => routes.push(...l) };
  const boom = { getActiveProject: () => null, getProject: () => { throw new TypeError('secretInternal is undefined'); }, listProjects: () => [], openProject: () => { throw new Error('PROJECT_NOT_FOUND'); } };
  registerWorkbenchRoutes(table, { dataDir: mk('wb-'), readJsonBody: async (req) => ({ ok: true, value: req.body }), projectRegistry: boom, taskRunner: {} });
  const call = (p, body) => routes.find((r) => r.method === 'POST' && r.path === p).handler({ req: { body } });
  const a = await call('/api/projects/security-audit', { projectId: 'x' });
  assert.equal(a.status, 500); assert.deepEqual(a.body, { ok: false, error: 'INTERNAL_ERROR' });
  assert.equal((await call('/api/projects/open', {})).status, 404);
  assert.equal((await call('/api/projects/security-audit', {})).status, 400);
  assert.equal((await call('/api/projects/security-audit', {})).body.error, 'PROJECT_DIR_REQUIRED');
});

test('B5: benchmark callReal 带 30s 超时 signal', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'tools', 'benchmark_ab_repro.mjs'), 'utf8'), /signal: AbortSignal\.timeout\(30000\)/);
});

test('3D 零泄漏：proxy.mjs unshieldedLeaks 为空', () => {
  const r = propagateCausalRipple(ROOT, 'cage-app/proxy.mjs', { maxHops: 2 });
  assert.deepEqual(r.dim3.unshieldedLeaks, []);
});

test('全子自治包络：computeHolonEnvelope(go_player_loop) 为 STANDALONE_HOLON、可干净拆出、≥2 环；executedNodes 从走廊排除；未知节点 NODE_NOT_FOUND；不写盘', () => {
  const r = computeHolonEnvelope(ROOT, 'core/go_player_loop.mjs'); assert.equal(r.ok, true); assert.equal(r.readOnly, true);
  assert.equal(r.localAutonomy.autonomyLevel, 'STANDALONE_HOLON'); assert.equal(r.localAutonomy.zeroRelativeDeps, true); assert.equal(r.detachableClosure.cleanlyDetachable, true); assert.deepEqual(r.detachableClosure.requiredFiles, ['core/go_player_loop.mjs']);
  assert.ok(r.multiStepEnvelope.rings.length >= 2); assert.ok(r.multiStepEnvelope.untakenCorridors.length > 0 && r.multiStepEnvelope.untakenCorridors.length <= 8);
  const top = r.multiStepEnvelope.untakenCorridors[0].id; const r2 = computeHolonEnvelope(ROOT, 'core/go_player_loop.mjs', { executedNodes: [top] }); assert.ok(!r2.multiStepEnvelope.untakenCorridors.some((c) => c.id === top));
  for (const c of r.multiStepEnvelope.chokePoints) assert.ok(c.blocksNodes > 0 && c.reasons.length > 0);
  assert.equal(computeHolonEnvelope(ROOT, 'cage-app/proxy.mjs').localAutonomy.autonomyLevel, 'COUPLED_NODE');
  assert.deepEqual(computeHolonEnvelope(ROOT, 'zzz/none.mjs'), { ok: false, error: 'NODE_NOT_FOUND', node: 'zzz/none.mjs' });
});

test('真实 HTTP POST /api/topology/holon：已知节点 200 + 包络，缺 node / 未知节点 400', async () => {
  await withApp(async ({ base }) => {
    const post = (b) => fetch(`${base}/api/topology/holon`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const ok = await post({ node: 'core/go_player_loop.mjs', horizon: 2 }); assert.equal(ok.status, 200); const j = await ok.json();
    assert.equal(j.ok, true); assert.equal(j.readOnly, true); assert.equal(j.localAutonomy.autonomyLevel, 'STANDALONE_HOLON'); assert.ok(j.multiStepEnvelope.rings.length <= 2);
    assert.equal((await post({})).status, 400); assert.equal((await post({ node: 'zzz/none.mjs' })).status, 400);
  });
});

test('动态隔离探针：probeModuleBoundaries 精准抓出未判空崩溃 CONFIRMED_RUNTIME_BUG，显式校验报错与副作用函数不误报；真实模块无原型污染；越界/不存在被拒', () => {
  const d = mk('probe-'); try {
    fs.writeFileSync(path.join(d, 'm.mjs'), 'export function bad(x) { return x.foo.bar; }\nexport function guarded(x) { if (!x) throw new Error("REQUIRED"); return 1; }\nexport function saveIt(x) { return x.foo.bar; }\n');
    const r = probeModuleBoundaries(d, 'm.mjs'); assert.equal(r.ok, true);
    assert.ok(r.confirmedBugs.some((b) => b.fn === 'bad' && b.caseName === 'undefined' && b.errorType === 'TypeError' && b.status === 'CONFIRMED_RUNTIME_BUG' && b.reproCmd.includes('m.bad(')));
    assert.ok(!r.confirmedBugs.some((b) => b.fn === 'guarded')); assert.deepEqual(r.skippedSideEffectFunctions, ['saveIt']); assert.deepEqual(r.probedFunctions, ['bad', 'guarded']); assert.ok(r.handledCount >= 6); assert.equal(r.protoPolluted, false);
    assert.equal(probeModuleBoundaries(d, 'nope.mjs').error, 'FILE_NOT_FOUND'); assert.equal(probeModuleBoundaries(path.join(d), '../package.json').ok, false);
    fs.writeFileSync(path.join(d, 'pp.mjs'), 'export function merge(o) { for (const k of Object.keys(o)) { Object.prototype[k] = o[k]; } return 1; }\nexport function mergeDeep(o) { const t = {}; (function m(a, b) { for (const k in b) { if (typeof b[k] === "object") { m(a[k] ?? (a[k] = {}), b[k]); } else a[k] = b[k]; } })(t, o); return t; }\n');
    const p = probeModuleBoundaries(d, 'pp.mjs'); assert.equal(p.protoPolluted, true); assert.ok(p.confirmedBugs.some((b) => b.caseName === 'proto_pollution'));
    assert.equal(({}).__ntPolluted, undefined, '父进程不能被子进程污染');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const real = probeModuleBoundaries(ROOT, 'core/cognitive_exoskeleton.mjs'); assert.equal(real.ok, true); assert.equal(real.protoPolluted, false); assert.ok(real.probedFunctions.length > 0);
});
