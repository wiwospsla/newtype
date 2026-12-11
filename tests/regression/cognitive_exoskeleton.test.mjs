// tests/regression/cognitive_exoskeleton.test.mjs — BUG-2026-1211-007 永不截肢 + 认知外骨骼的自由延展 / 4 槽镜 / 真实 HTTP 端到端
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { applyL2ToolMask } from '../../cage-app/l2_gateway_bridge.mjs';
import { createExoskeletonRegistry, translateUtteranceToContract, translateSelfState, auditActionAgainstContract } from '../../core/cognitive_exoskeleton.mjs';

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
  assert.ok(auditActionAgainstContract({ contract: c, registry: reg }).driftReasons.some((x) => /boom 抛错/.test(x)), '检测器抛错必须算偏离，不得吞');
  assert.throws(() => reg.registerDriftDetector('bad', 'notfn'), TypeError);
});

test('4 槽反向翻译镜 + Empirica 物理封顶：未读文件 ≤0.45、未跑命令 ≤0.55、影响面未查 ≤0.50', () => {
  const m = translateSelfState({ proposal: '我将修改 a.mjs 并新增 b.mjs', unreadFiles: ['a.mjs'], verbalConfidence: 0.95, customSlots: { 自定义槽: ['x'], fn: () => '动态' } });
  assert.equal(m.calibratedConfidence, 0.45); assert.equal(m.overconfidenceGap, 0.5); assert.equal(m.epistemicVerdict, 'READ_MORE_FIRST');
  for (const k of ['explicitCommitments', 'hiddenAssumptions', 'secondOrderConsequences', 'blindSpots']) assert.ok(m[k].length > 0, k);
  assert.equal(m.customSlots.fn, '动态'); assert.match(m.mirrorMarkdown, /自定义槽/);
  assert.equal(translateSelfState({ readFiles: ['a'], impactFiles: ['b'], verbalConfidence: 0.99 }).calibratedConfidence, 0.55);
  assert.equal(translateSelfState({ readFiles: ['a'], ranCommands: ['t'], verbalConfidence: 0.99 }).calibratedConfidence, 0.5);
  const ok = translateSelfState({ readFiles: ['a'], ranCommands: ['t'], impactFiles: ['b'], verbalConfidence: 0.9 });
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
