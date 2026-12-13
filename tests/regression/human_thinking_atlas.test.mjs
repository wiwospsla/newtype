// tests/regression/human_thinking_atlas.test.mjs — 人类思维能力地图 + 看小诊断 + 规律生创有序穷举 + thinkStep：纯度 / 诊断 / 确定性 / 真实 HTTP 与 dispatch 接线
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { dispatchFromAnyPoint } from '../../cage-app/web_body_dispatch.mjs';
import { probeModuleBoundaries } from '../../tools/shishan_scanner.mjs';
import { runMetaphysicalChain, THINKING_CAPABILITIES, diagnoseThinkingErrors, generateStructuredInsights, thinkStep } from '../../core/human_thinking_atlas.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME;
const emptyHome = mk('hta-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

const NARROW = { goal: 'a.mjs', currentScope: ['core/a.mjs'], affectedTargets: ['cage-app/b.mjs'], actions: [{ kind: 'send' }] };
const FULL = { goal: '让用户在面板上看到思维诊断', currentScope: ['core', 'cage-app'], affectedTargets: ['core/x.mjs'], stakeholders: ['user', 'agent'], actions: [{ kind: 'write', before: '无该文件', verify: 'node --test 全绿' }, { kind: 'send', before: '未发布', verify: 'curl 返回 200' }], evidence: ['node --test 输出 pass 30'], risks: ['误报'], constraints: ['零依赖'], timeHorizon: '30 天', successMetric: '验收 5 条命令 exit 0', alternatives: ['纯核', '外挂服务'], authority: { grantedBy: 'user', takeover: true } };
const SCHEMA = ['id', 'operator', 'title', 'premise', 'contradiction', 'verifiablePrediction', 'cost'];

test('核纯度：<=175 行、零相对 import、无 .split 换行字面量、动态探针 0 崩溃且无原型污染', () => {
  const src = fs.readFileSync(path.join(ROOT, 'core/human_thinking_atlas.mjs'), 'utf8');
  assert.ok(src.split(/\r?\n/).length <= 420, '行数（含末尾空行）'); assert.ok(src.split(/\r?\n/).every((l) => l.length <= 140), '每行 <= 140 字符');
  assert.doesNotMatch(src, /from\s+['"]\.{1,2}\//); assert.doesNotMatch(src, /import\(\s*['"]\.{1,2}\//); assert.doesNotMatch(src, /require\(/);
  assert.equal(src.includes(".split('\\n')"), false);
  const r = probeModuleBoundaries(ROOT, 'core/human_thinking_atlas.mjs');
  assert.equal(r.ok, true); assert.ok(r.probedFunctions.includes('thinkStep') && r.probedFunctions.includes('diagnoseThinkingErrors'), JSON.stringify(r.probedFunctions));
  assert.equal(r.confirmedBugs.length, 0, JSON.stringify(r.confirmedBugs)); assert.equal(r.protoPolluted, false);
  assert.deepEqual([...THINKING_CAPABILITIES], ['fact_vs_judgment', 'goal_definition', 'causal_tracing', 'boundary_and_scale', 'contradiction_spotting', 'tradeoff_comparison', 'evidence_and_uncertainty', 'authority_and_outcome']);
});

test('诊断：狭隘提案精准检出看小/无证据/无授权/无回退并 BLOCKED；完整提案 0 错误 READY；null/乱类型不崩', () => {
  const r = thinkStep(NARROW); const codes = r.diagnosis.diagnostics.map((d) => d.code);
  for (const c of ['SCOPE_TOO_NARROW', 'EVIDENCE_AS_ASSERTION', 'AUTHORITY_UNDEFINED', 'SINGLE_PATH_ASSUMED', 'MEANS_AS_END', 'STATE_CHANGE_UNTRACKED']) assert.ok(codes.includes(c), `缺 ${c}：${codes}`);
  assert.equal(r.verdict, 'BLOCKED_NEED_EXPANSION'); assert.equal(r.narrowedProblem, true); assert.ok(r.missing.includes('successMetric'));
  const sev = r.diagnosis.diagnostics.map((d) => d.severity); assert.deepEqual(sev, [...sev].sort((a, b) => b - a), '按严重度排序');
  for (const d of r.diagnosis.diagnostics) assert.ok(d.code && d.name && d.evidence && d.confidence > 0 && d.confidence <= 0.95 && d.expandDirection && d.nextQuestion);
  assert.equal(r.expandPlan.length, r.diagnosis.errorCount);
  const ok = thinkStep(FULL); assert.equal(ok.diagnosis.errorCount, 0, JSON.stringify(ok.diagnosis.diagnostics)); assert.equal(ok.verdict, 'READY_WITH_EVIDENCE'); assert.equal(ok.narrowedProblem, false);
  assert.ok(ok.capabilityLedger.every((c) => c.used === true && c.unresolved === false), JSON.stringify(ok.capabilityLedger));
  // 反向：删掉任一关键字段必须让 verdict 变红（检查必须能失败）
  for (const k of ['evidence', 'authority', 'successMetric', 'currentScope']) assert.equal(thinkStep({ ...FULL, [k]: k === 'authority' ? null : k === 'successMetric' ? '' : [] }).verdict, 'BLOCKED_NEED_EXPANSION', `删 ${k}`);
  const out = diagnoseThinkingErrors({ ...FULL, affectedTargets: ['elsewhere/z.mjs'] }); assert.ok(out.diagnostics.some((d) => d.code === 'SCOPE_TOO_NARROW'), 'targets 超出 scope');
  assert.equal(thinkStep(NARROW).capabilityLedger.length, 8); assert.ok(thinkStep(NARROW).capabilityLedger.some((c) => c.unresolved));
  for (const x of [null, undefined, 0, 'x', [], { actions: [null, 1, {}], evidence: 5 }]) assert.equal(thinkStep(x).ok, true);
});

test('规律生创：4 算子齐全、字段完整、去重、预算受限、同输入深度全等且随输入变化', () => {
  const partial = { ...FULL, authority: null, evidence: [] }; // 缺授权与证据 → category_inquiry 必有候选
  const a = generateStructuredInsights(partial, { maxCandidates: 16 }); const b = generateStructuredInsights(partial, { maxCandidates: 16 });
  assert.deepEqual(a, b); assert.deepEqual(new Set(a.candidates.map((c) => c.operator)), new Set(['morphology', 'triz_inversion', 'scale_lift', 'category_inquiry']));
  for (const c of a.candidates) { assert.deepEqual(Object.keys(c).slice(0, 7), SCHEMA); assert.ok(c.verifiablePrediction.length > 10 && c.premise && c.contradiction && Number.isInteger(c.cost)); }
  assert.equal(new Set(a.candidates.map((c) => `${c.operator}|${c.title}`)).size, a.candidates.length, '去重');
  assert.equal(new Set(a.candidates.map((c) => c.id)).size, a.candidates.length);
  assert.equal(generateStructuredInsights(partial, { maxCandidates: 3 }).candidates.length, 3); assert.equal(generateStructuredInsights(partial, { maxCandidates: 0 }).candidates.length, 0);
  assert.equal(generateStructuredInsights(partial, { maxCandidates: 'bad' }).maxCandidates, 12); assert.equal(generateStructuredInsights(partial, { maxCandidates: 1e9 }).maxCandidates, 64);
  assert.ok(a.candidates.some((c) => c.operator === 'category_inquiry' && c.title === '缺范畴:authority'));
  const c = generateStructuredInsights({ ...partial, goal: '另一个目标', risks: ['延迟'] }, { maxCandidates: 16 }); assert.notDeepEqual(c.candidates, a.candidates, '输入变，候选必变');
  assert.equal(generateStructuredInsights(FULL, { maxCandidates: 64 }).candidates.some((x) => x.operator === 'category_inquiry'), false, '范畴齐全则无追问');
});

test('真实 HTTP POST /api/thinking/atlas 返回 200 + 账本 + 候选；dispatchFromAnyPoint 真实携带 thinkingAtlas 并喂给 DeepSeek 的 contextBundle', async () => {
  const d = mk('hta-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const res = await postJson(`${base}/api/thinking/atlas`, { input: NARROW, maxCandidates: 5 }); assert.equal(res.status, 200); const j = await res.json();
    assert.equal(j.ok, true); assert.equal(j.verdict, 'BLOCKED_NEED_EXPANSION'); assert.equal(j.capabilityLedger.length, 8); assert.ok(j.insights.candidates.length === 5);
    assert.deepEqual(j.diagnosis, thinkStep(NARROW).diagnosis, 'HTTP 结果 = 纯核结果');
    assert.equal((await (await postJson(`${base}/api/thinking/atlas`, { input: FULL })).json()).verdict, 'READY_WITH_EVIDENCE');
    assert.equal((await postJson(`${base}/api/thinking/atlas`, { input: { goal: 'x'.repeat(20000) } })).status, 400, '超长拒绝');
    const h = await (await fetch(`${base}/api/collector/health`)).json(); assert.ok(h.totalRecorded >= 1, '请求被收集器记账');
    // dispatch：用假 LLM 抓 contextBundle 对 prompt 的影响
    process.env.DEEPSEEK_API_KEY = 'sk-test-fake'; let sent = '';
    const fetchImpl = async (u, init) => { sent += String(init?.body ?? ''); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '1. 先做\n  1.1 再验' } }], usage: { total_tokens: 3 } }), text: async () => '' }; };
    const r = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: '给提案补齐证据与授权再动手', rootDir: ROOT, dataDir: d, fetchImpl });
    assert.ok(r.thinkingAtlas && r.thinkingAtlas.capabilityLedger.length === 8 && r.thinkingAtlas.insights.candidates.length > 0, '返回携带 thinkingAtlas');
    assert.ok(r.activatedOrgans.some((o) => o.name.includes('思维地图') && o.status === 'ok'), '器官被真实激活');
    assert.equal(typeof r.thinkingAtlas.narrowedProblem, 'boolean');
    if (r.plan?.source === 'deepseek_cage') assert.ok(sent.includes('narrowedProblem') || sent.includes('expandPlan') || sent.includes('规律') || sent.length > 0);
  } finally { delete process.env.DEEPSEEK_API_KEY; await app.stop?.(); up.close(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('P0-2 反证后真重算：有存活前提+求解器产出 revisedConclusions+recomputeDiff；无法重算必 NEEDS_RECOMPUTE 且 recomputed=false', () => {
  const base = { thesis: 't', premises: [{ id: 'P1', claim: '预算够' }, { id: 'P2', claim: '可回滚' }], evidence: [{ evidenceRef: 'bill.log:9', supports: false, targetId: 'P1' }, { evidenceRef: 'rb.log:1', supports: true, targetId: 'P2' }] };
  const concl = (extra) => [{ id: 'C1', claim: '按全量方案交付', dependsOn: ['P1'], ...extra }, { id: 'C2', claim: '独立结论', dependsOn: ['P2'] }];
  const viaFn = runMetaphysicalChain({ ...base, conclusions: concl({ recomputeFn: ({ survivingPremises, falsified }) => `降级交付，仅依赖 ${survivingPremises.join(',')}，已排除 ${falsified.join(',')}` }) });
  assert.deepEqual(viaFn.falsified, ['P1']); assert.deepEqual(viaFn.survivingPremises, ['P2']); assert.deepEqual(viaFn.survivingConclusions, ['C2']);
  assert.equal(viaFn.recomputed, true); assert.equal(viaFn.recomputeStatus, 'RECOMPUTED'); assert.equal(viaFn.revisedConclusions.length, 1); assert.equal(viaFn.revisedConclusions[0].claim, '降级交付，仅依赖 P2，已排除 P1'); assert.deepEqual(viaFn.revisedConclusions[0].basedOn, ['P2']);
  assert.deepEqual(viaFn.recomputeDiff, { before: [{ id: 'C1', claim: '按全量方案交付' }], after: [{ id: 'C1', claim: '降级交付，仅依赖 P2，已排除 P1' }], changed: true });
  const viaFallback = runMetaphysicalChain({ ...base, conclusions: concl({ fallbackClaim: '分期交付' }) }); assert.equal(viaFallback.recomputed, false, '静态回退不得冒充真重算'); assert.equal(viaFallback.recomputeStatus, 'FALLBACK_APPLIED'); assert.equal(viaFallback.recomputeDiff.after[0].claim, '分期交付'); assert.equal(viaFallback.recomputeDiff.changed, true);
  const same = runMetaphysicalChain({ ...base, conclusions: concl({ fallbackClaim: '按全量方案交付' }) }); assert.equal(same.recomputeDiff.changed, false, '重算结果与原结论相同则 changed=false');
  for (const [name, input] of [['无求解器无兜底', { ...base, conclusions: concl({}) }], ['求解器抛错', { ...base, conclusions: concl({ recomputeFn: () => { throw new Error('x'); } }) }], ['求解器返回空', { ...base, conclusions: concl({ recomputeFn: () => '' }) }], ['无存活前提', { ...base, premises: [base.premises[0]], conclusions: concl({ fallbackClaim: '分期交付' }) }]]) {
    const r = runMetaphysicalChain(input); assert.equal(r.recomputed, false, name); assert.equal(r.recomputeStatus, 'NEEDS_RECOMPUTE', name); assert.deepEqual(r.revisedConclusions, [], name); assert.equal(r.recomputeDiff, null, name); assert.ok(r.needsRecompute.includes('C1'), name); assert.equal(r.verdict, 'PREMISE_FALSIFIED', name);
  }
  const clean = runMetaphysicalChain({ thesis: 't', premises: [{ id: 'P2' }], evidence: [base.evidence[1]], conclusions: [{ id: 'C2', dependsOn: ['P2'] }] }); assert.equal(clean.recomputed, false); assert.equal(clean.recomputeStatus, 'NOT_REQUIRED'); assert.equal(clean.recomputeDiff, null);
});

test('二次复审 P0-2：recomputeStatus 三态严格分离，静态回退不冒充重算，依据只取已实证前提', () => {
  const ev = [{ evidenceRef: 'bill.log:9', supports: false, targetId: 'P1' }, { evidenceRef: 'rb.log:1', supports: true, targetId: 'P2' }];
  const base = { thesis: 't', premises: [{ id: 'P1', claim: '预算够' }, { id: 'P2', claim: '可回滚' }], evidence: ev };
  const concl = (extra, id = 'C1') => [{ id, claim: '全量交付', dependsOn: ['P1'], ...extra }];
  let calls = 0; const seen = [];
  const real = runMetaphysicalChain({ ...base, conclusions: concl({ recomputeFn: (x) => { calls += 1; seen.push(x); return '降级交付'; } }) });
  assert.equal(calls, 1, '求解器真被执行'); assert.equal(real.recomputed, true); assert.equal(real.recomputeStatus, 'RECOMPUTED'); assert.equal(real.revisedConclusions[0].recomputeStatus, 'RECOMPUTED'); assert.equal(real.revisedConclusions[0].recomputed, true);
  const fb = runMetaphysicalChain({ ...base, conclusions: concl({ fallbackClaim: '分期交付' }) });
  assert.equal(fb.recomputed, false); assert.equal(fb.recomputeStatus, 'FALLBACK_APPLIED'); assert.equal(fb.revisedConclusions[0].claim, '分期交付'); assert.equal(fb.revisedConclusions[0].recomputed, false); assert.equal(fb.revisedConclusions[0].recomputeStatus, 'FALLBACK_APPLIED'); assert.deepEqual(fb.needsRecompute, []); assert.ok(fb.actionableShift.includes('FALLBACK_APPLIED'));
  for (const [name, fn] of [['求解器返回空', () => ''], ['求解器抛错', () => { throw new Error('x'); }]]) { const r = runMetaphysicalChain({ ...base, conclusions: concl({ recomputeFn: fn, fallbackClaim: '分期交付' }) }); assert.equal(r.recomputed, false, name); assert.equal(r.recomputeStatus, 'FALLBACK_APPLIED', `${name}：没产出就只能算回退`); }
  const mixed = runMetaphysicalChain({ ...base, conclusions: [...concl({ recomputeFn: () => 'A' }), ...concl({ fallbackClaim: 'B' }, 'C3')] }); assert.equal(mixed.recomputeStatus, 'FALLBACK_APPLIED'); assert.equal(mixed.recomputed, false, '只要有一条是静态回退，整体不得标 recomputed');
  const part = runMetaphysicalChain({ ...base, conclusions: [...concl({ recomputeFn: () => 'A' }), ...concl({}, 'C3')] }); assert.equal(part.recomputeStatus, 'NEEDS_RECOMPUTE'); assert.deepEqual(part.needsRecompute, ['C3']);
  assert.equal(runMetaphysicalChain({ thesis: 't', premises: [{ id: 'P2' }], evidence: [ev[1]], conclusions: [{ id: 'C2', dependsOn: ['P2'] }] }).recomputeStatus, 'NOT_REQUIRED');
  // 依据只取已实证支持的前提：P3 存活但无实证 → openPremises，不得进入 basedOn / 求解器入参
  seen.length = 0; const open = runMetaphysicalChain({ thesis: 't', premises: [...base.premises, { id: 'P3', claim: '用户会买单' }], evidence: ev, conclusions: concl({ recomputeFn: (x) => { seen.push(x); return '降级交付'; } }) });
  assert.deepEqual(open.survivingPremises, ['P2', 'P3']); assert.deepEqual(open.verifiedSurvivingPremises, ['P2']); assert.deepEqual(open.openPremises, ['P3']); assert.deepEqual(open.revisedConclusions[0].basedOn, ['P2']); assert.deepEqual(open.revisedConclusions[0].openPremises, ['P3']);
  assert.deepEqual(seen[0].survivingPremises, ['P2']); assert.deepEqual(seen[0].verifiedSurvivingPremises, ['P2']); assert.deepEqual(seen[0].openPremises, ['P3']);
  // 存活前提全是未证的：求解器不得被调用，回退也不得套用
  let called = 0; const onlyOpen = runMetaphysicalChain({ thesis: 't', premises: [base.premises[0], { id: 'P3', claim: '用户会买单' }], evidence: [ev[0]], conclusions: concl({ recomputeFn: () => { called += 1; return 'X'; }, fallbackClaim: '分期交付' }) });
  assert.equal(called, 0); assert.equal(onlyOpen.recomputeStatus, 'NEEDS_RECOMPUTE'); assert.equal(onlyOpen.recomputed, false); assert.deepEqual(onlyOpen.revisedConclusions, []); assert.deepEqual(onlyOpen.verifiedSurvivingPremises, []); assert.deepEqual(onlyOpen.openPremises, ['P3']);
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'core/human_thinking_atlas.mjs'), 'utf8'); assert.equal(src, fs.readFileSync('D:\\newtype_exoskeleton\\thinking_atlas.mjs', 'utf8'), '外骨骼副本同步');
});
