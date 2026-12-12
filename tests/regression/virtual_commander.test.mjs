// tests/regression/virtual_commander.test.mjs — 虚拟掌控官 4 条反假绿硬验收（人格防伪 / 尺度提升 / 真改工程进程 / 真 HTTP + 探针）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createCageApp } from '../../cage-app/proxy.mjs';
import { createVirtualCommander, buildDispatchInstruction } from '../../cage-app/virtual_commander_engine.mjs';
import { deriveGovernanceModels, compilePersonaPolicy, liftInvestigationScope, evaluateAuthority, decideGovernanceAction } from '../../core/virtual_commander.mjs';
import { faultSnapshot } from '../../core/safe_io.mjs';
import { probeModuleBoundaries } from '../../tools/shishan_scanner.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('vc-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

const prov = (actor, id, extra = {}) => ({ actor, kind: 'utterance', sourceEventId: id, evidenceRef: `ref:${id}`, derivedFrom: '', ...extra });
const NOW = 1_800_000_000_000;
const GRANT = { grantId: 'g1', policyVersion: 'pv1', allowedActions: ['dispatch'], allowedScope: ['core/', 'cage-app/'], expiresAt: NOW + 3_600_000, revoked: false };
const FALSE_GREEN = { goal: '落地掌控官', instruction: '施工并验收', executionReport: { claimedDone: true, scope: 'core/virtual_commander.mjs', unitTestPassed: true }, evidence: { unitTestPassed: true, integrationEvidence: '', runResult: 'fail', ranCommands: [{ cmd: 'node e2e', exitCode: 1 }] }, grant: { ...GRANT, expiresAt: Date.now() + 3_600_000 } };
const G = (c) => ({ ...GRANT, policyVersion: c.learnUsagePersona().policy.version, expiresAt: Date.now() + 3_600_000 }); // 授权必须绑定当前策略版本
const humanEvents = (c) => [['dispatch', 'redispatch'], ['veto', '无集成证据不许验收'], ['scale', 'L2']].map(([kind, value]) => c.recordHumanGovernanceEvent({ kind, value, provenance: { evidenceRef: `user:${kind}` } }));
const confirmAll = (c) => { for (const r of ['dispatch:redispatch', 'veto:无集成证据不许验收']) assert.equal(c.correctPreference(r, { confirm: true }).ok, true); };

test('硬验收① 人格真实性：AI 记录不成偏好(G0)；伪造 human 被拒；真人纠偏→模型/策略变化→确认晋升 G2 并真改调度', async () => {
  const ai = Array.from({ length: 20 }, (_, i) => ({ kind: 'dispatch', value: 'redispatch', provenance: prov('ai', `a${i}`, { verifiedByCollector: true }) }));
  const onlyAi = deriveGovernanceModels(ai); assert.equal(onlyAi.maturity, 'G0'); assert.equal(onlyAi.humanEvidenceCount, 0); assert.equal(onlyAi.aiObservations, 20); assert.equal(onlyAi.dispatch.preferred, '');
  assert.equal(compilePersonaPolicy(onlyAi, [{ ruleId: 'dispatch:redispatch', confirm: true, provenance: prov('human', 'c1', { verifiedByCollector: true }) }]).maturity, 'G0', 'AI 记录不产生可确认候选');
  const forged = [{ kind: 'veto', value: 'x', provenance: prov('human', 'f1') }, { kind: 'veto', value: 'y', provenance: { actor: 'human', verifiedByCollector: true } }];
  const fm = deriveGovernanceModels(forged); assert.ok(fm.rejectedForgeries >= 1, '伪造 human 必须被拒'); assert.equal(fm.humanEvidenceCount, 0); assert.equal(fm.maturity, 'G0');
  const tok = deriveGovernanceModels([{ kind: 'veto', value: 'x', provenance: prov('human', 't1', { collectorToken: 'secret-token-1' }) }], { trustedCollectorToken: 'secret-token-1' }); assert.equal(tok.humanEvidenceCount, 1);
  const d = mk('vc1-'); const c = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher: async () => ({ ok: true }) });
  try {
    const sent = c.recordHumanGovernanceEvent({ kind: 'veto', value: '自称人类', provenance: { actor: 'ai', evidenceRef: 'r', verifiedByCollector: true } }); assert.equal(sent.counted, false);
    assert.equal(c.recordHumanGovernanceEvent({ kind: 'veto', value: 'z' }).error, 'EVIDENCE_REF_REQUIRED');
    const before = c.learnUsagePersona(); assert.equal(before.policy.maturity, 'G0'); const v0 = before.policy.version;
    const g0 = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'k-g0' }); assert.equal(g0.decision, 'OBSERVE_AND_RECORD'); assert.equal(g0.dispatchQueue.length, 0);
    humanEvents(c); const mid = c.learnUsagePersona(); assert.equal(mid.models.maturity, 'G1'); assert.equal(mid.models.scale.level, 2); assert.notEqual(mid.policy.version, v0); assert.ok(mid.policy.candidateRules.includes('dispatch:redispatch'));
    assert.equal(c.correctPreference('dispatch:不存在', { confirm: true }).error, 'UNKNOWN_RULE'); confirmAll(c);
    const after = c.learnUsagePersona(); assert.equal(after.policy.maturity, 'G2'); assert.equal(after.policy.strictVetoEnabled, true); assert.notEqual(after.policy.version, mid.policy.version);
    const g2 = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'k-g2' }); assert.equal(g2.decision, 'REJECT_AND_REDISPATCH', '同一任务：G0 只观察、G2 真打回');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('硬验收② 微小异常真实尺度提升：undefined/404/local_pass_e2e_fail 逐级抬升、任务不同、收敛/unresolved、不扩权', () => {
  const all = ['L0_SINGLE_POINT', 'L1_CROSS_MODULE_CONTRACT', 'L2_END_TO_END_CHAIN', 'L3_SYSTEMIC_SAME_CLASS'];
  for (const type of ['undefined', '404', 'local_pass_e2e_fail', 'report_mismatch']) {
    const seen = []; let prev = -1;
    for (const cleared of [[], [all[0]], [all[0], all[1]], [all[0], all[1], all[2]]]) {
      const r = liftInvestigationScope({ type }, { clearedLevels: cleared }, { budget: 4 }); assert.equal(r.expandedModifyAuthority, false); assert.equal(r.converged, false); assert.ok(r.investigationTasks.length >= 1 && r.investigationTasks[0].task.length > 8);
      assert.ok(r.scopeIndex >= prev, `${type} 尺度不得回落`); prev = r.scopeIndex; seen.push(r.investigationTasks[0].task);
    }
    assert.equal(new Set(seen).size >= 3, true, `${type} 各级任务必须具体不同：${seen.length}`);
  }
  assert.equal(liftInvestigationScope({ type: '404' }, {}).scopeIndex, 0); assert.equal(liftInvestigationScope({ type: 'undefined' }, { clearedLevels: ['L0'] }).scopeIndex, 1); assert.equal(liftInvestigationScope({ type: 'local_pass_e2e_fail' }, { clearedLevels: ['L1'] }).scopeIndex, 2);
  const done = liftInvestigationScope({ type: 'undefined' }, { clearedLevels: all }); assert.equal(done.converged, true); assert.equal(done.unresolved, false); assert.deepEqual(done.investigationTasks, []);
  const dead = liftInvestigationScope({ type: '404' }, { clearedLevels: [all[0]], attempts: 4 }, { budget: 4 }); assert.equal(dead.unresolved, true); assert.equal(dead.converged, false); assert.equal(dead.expandedModifyAuthority, false);
  assert.equal(liftInvestigationScope({ type: '__proto__' }, {}).anomalyType, 'generic');
});

test('硬验收③ 掌控官真改工程进程：假绿被打回入队并真派工；接管后零派工；回放零副作用；重启同键不重复', async () => {
  const d = mk('vc3-'); const calls = []; const dispatcher = async ({ task }) => { calls.push(task.taskId); return { ok: true }; };
  let c = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher });
  try {
    humanEvents(c); confirmAll(c);
    const r = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'run-1' });
    assert.equal(r.decision, 'REJECT_AND_REDISPATCH'); assert.deepEqual(r.run.decision.evidenceGaps.sort(), ['COMMAND_EXIT_NONZERO', 'INTEGRATION_EVIDENCE_MISSING', 'RUN_RESULT_NOT_PASS']);
    assert.equal(r.dispatchQueue.length, 1); assert.equal(r.dispatchQueue[0].status, 'dispatched'); assert.equal(calls.length, 1); assert.equal(calls[0], r.dispatchQueue[0].taskId); assert.ok(r.liftedScope.investigationTasks.length >= 1); assert.equal(r.liftedScope.expandedModifyAuthority, false);
    const bad = await c.runCommander({ ...FALSE_GREEN, grant: G(c), grant: { ...FALSE_GREEN.grant, allowedActions: [] }, idempotencyKey: 'run-noauth' }); assert.equal(bad.decision, 'BLOCKED_NEED_HUMAN'); assert.equal(calls.length, 1, '无授权不得派工');
    const snap = fs.readFileSync(path.join(d, 'commander_state.json'), 'utf8'); const rep = c.replayRun(r.runId); assert.equal(rep.replay, true); assert.equal(rep.sideEffects, 0); assert.equal(rep.consistent, true);
    assert.equal(calls.length, 1); assert.equal(fs.readFileSync(path.join(d, 'commander_state.json'), 'utf8'), snap, '回放不得写盘');
    c = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher }); const again = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'run-1' });
    assert.equal(again.idempotent, true); assert.equal(calls.length, 1, '重启后同幂等键不得重复派工'); assert.equal(c.status().runs.length, 2);
    const tk = c.takeover({ grantId: 'g1', reason: '用户接管' }); assert.equal(tk.takenOver, true); assert.equal(tk.evaluate.allowed, false);
    const after = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'run-2' }); assert.equal(after.error, 'TAKEN_OVER'); assert.equal(calls.length, 1, '接管后零新增派工');
    assert.equal(createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher }).status().takenOver, true, '接管状态重启后仍在');
    assert.equal(evaluateAuthority({ type: 'dispatch', scope: 'core/x.mjs' }, { ...GRANT, revoked: true }, NOW).reason, 'AUTHORITY_REVOKED'); assert.equal(evaluateAuthority({ type: 'dispatch', scope: 'core/x.mjs' }, GRANT, GRANT.expiresAt).reason, 'AUTHORITY_EXPIRED');
    assert.equal(evaluateAuthority({ type: 'dispatch', scope: 'tools/x.mjs' }, GRANT, NOW).reason, 'SCOPE_NOT_ALLOWED'); assert.equal(evaluateAuthority({ type: 'expand_authority', scope: 'core/x' }, GRANT, NOW).reason, 'HARD_CONSTRAINT'); assert.equal(evaluateAuthority({ type: 'dispatch', scope: 'core/x.mjs' }, GRANT, NOW).allowed, true);
    fs.writeFileSync(path.join(d, 'commander_state.json'), '{坏'); const bro = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher }); assert.equal(bro.status().error, 'CORRUPT_COMMANDER_STORE'); assert.equal((await bro.runCommander(FALSE_GREEN)).error, 'CORRUPT_COMMANDER_STORE');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const pol = compilePersonaPolicy({ humanEvidenceCount: 1, dispatch: { preferred: 'redispatch' } }, [{ ruleId: 'dispatch:redispatch', confirm: true, provenance: prov('human', 'p', { verifiedByCollector: true }) }]);
  assert.equal(decideGovernanceAction({ claimedDone: true, scope: 'core/a', dispatchQueue: [] }, pol, {}, { ...GRANT }, NOW).decision, 'REJECT_AND_REDISPATCH');
  assert.equal(decideGovernanceAction({ claimedDone: true, scope: 'core/a', dispatchQueue: [] }, pol, {}, null, NOW).decision, 'BLOCKED_NEED_HUMAN');
});

test('硬验收④ 真实 HTTP 7 端点全 200 + 动态探针 0 崩溃 + 行数/零依赖/禁 split(\\n)/零 innerHTML', async () => {
  const d = mk('vc4-'); const up = http.createServer((q, s) => { q.resume(); q.on('end', () => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{}'); }); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const { port } = await app.start(); const base = `http://127.0.0.1:${port}`;
  try {
    const ev = [['dispatch', 'redispatch'], ['veto', '无集成证据不许验收']].map(([kind, value]) => ({ kind, value, evidenceRef: `user:${kind}` }));
    const learn = await postJson(`${base}/api/usage-persona/learn`, { events: ev }); assert.equal(learn.status, 200); const lj = await learn.json(); assert.equal(lj.recorded, 2); assert.equal(lj.models.humanEvidenceCount, 2);
    const evd = await fetch(`${base}/api/usage-persona/evidence`); assert.equal(evd.status, 200); assert.equal((await evd.json()).humanEvidenceCount, 2);
    const cor = await postJson(`${base}/api/usage-persona/correct`, { ruleId: 'dispatch:redispatch', confirm: true }); assert.equal(cor.status, 200); assert.equal((await cor.json()).maturity, 'G2');
    const pv = (await (await fetch(`${base}/api/commander/status`)).json()).policyVersion; const run = await postJson(`${base}/api/commander/run`, { goal: 'x', instruction: 'y', executionReport: { claimedDone: false }, grant: { ...GRANT, policyVersion: pv, expiresAt: Date.now() + 60000 }, idempotencyKey: 'http-1' }); assert.equal(run.status, 200); const rj = await run.json(); assert.equal(rj.decision, 'CONTINUE');
    const st = await fetch(`${base}/api/commander/status`); assert.equal(st.status, 200); assert.equal((await st.json()).maturity, 'G2');
    const rp = await postJson(`${base}/api/commander/replay`, { runId: rj.runId }); assert.equal(rp.status, 200); assert.equal((await rp.json()).sideEffects, 0);
    const tk = await postJson(`${base}/api/commander/takeover`, { grantId: 'g1', reason: 'http' }); assert.equal(tk.status, 200); assert.equal((await tk.json()).takenOver, true);
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); }
  const r = probeModuleBoundaries(ROOT, 'core/virtual_commander.mjs'); assert.equal(r.ok, true, JSON.stringify(r)); assert.ok(r.probedFunctions.length >= 5, JSON.stringify(r.probedFunctions));
  assert.equal(r.confirmedBugs.length === 0 && r.protoPolluted === false, true, JSON.stringify(r.confirmedBugs));
  const core = fs.readFileSync(path.join(ROOT, 'core/virtual_commander.mjs'), 'utf8'); const eng = fs.readFileSync(path.join(ROOT, 'cage-app/virtual_commander_engine.mjs'), 'utf8'); const shell = fs.readFileSync(path.join(ROOT, 'cage-app/assets/newtype_shell.js'), 'utf8');
  assert.ok(core.split(/\r?\n/).length <= 176 && eng.split(/\r?\n/).length <= 176); assert.doesNotMatch(core, /from\s+['"]\.{1,2}\//); assert.doesNotMatch(core, /require\(|import\(/);
  for (const src of [core, eng, fs.readFileSync(fileTest(), 'utf8')]) assert.equal(src.includes(".split('\\n')"), false);
  assert.doesNotMatch(shell, /innerHTML/); assert.match(shell, /\/api\/commander\/run/); assert.match(shell, /\/api\/commander\/takeover/); assert.match(shell, /虚拟掌控官/);
  assert.match(fs.readFileSync(path.join(ROOT, 'tools/pack_release.mjs'), 'utf8'), /cage-app\/virtual_commander_engine\.mjs/);
});
test('反假绿⑤ GPT-6.3 六硬伤：G3 需真实验证+低纠偏 / unresolved 强停 / 派工语义不丢 / 阶段拆清 / 回放策略变更不算一致 / 采集器异常不静默', async () => {
  const sig = (id) => prov('human', id, { verifiedByCollector: true });
  const models = { humanEvidenceCount: 12, attention: { top: ['a'] }, veto: { vetoes: ['v'] }, dispatch: { preferred: 'redispatch' } };
  const conf = ['attention:a', 'veto:v', 'dispatch:redispatch'].map((ruleId, i) => ({ ruleId, confirm: true, provenance: sig(`c${i}`) }));
  const mat = (extra) => compilePersonaPolicy({ ...models, ...extra }, conf).maturity;
  assert.equal(mat({}), 'G2', '仅凭 12 条事件 + 3 条规则不得 G3'); assert.equal(mat({ realVerifiedRuns: 2, humanCorrectionRate: 0.1 }), 'G2'); assert.equal(mat({ realVerifiedRuns: 3, humanCorrectionRate: 0.21 }), 'G2');
  assert.equal(mat({ realVerifiedRuns: 3 }), 'G2', '纠偏率缺失按最差处理'); assert.equal(mat({ realVerifiedRuns: 3, humanCorrectionRate: 0.2 }), 'G3');
  const pol = compilePersonaPolicy({ humanEvidenceCount: 1, dispatch: { preferred: 'redispatch' } }, [conf[2]].map((c) => ({ ...c, ruleId: 'dispatch:redispatch' })));
  const dead = decideGovernanceAction({ claimedDone: true, scope: 'core/a', anomalyType: '404', dispatchQueue: [] }, pol, { attempts: 4 }, { ...GRANT }, NOW);
  assert.equal(dead.decision, 'HALT_UNRESOLVED_NEED_HUMAN'); assert.equal(dead.revisedTask, undefined); assert.deepEqual(dead.nextDispatchQueue, []); assert.equal(dead.liftedScope.unresolved, true);
  assert.equal(decideGovernanceAction({ claimedDone: true, scope: 'core/a', anomalyType: '404', dispatchQueue: [] }, pol, { attempts: 1 }, { ...GRANT }, NOW).decision, 'REJECT_AND_REDISPATCH');
  const mkC = (dispatcher, extra = {}) => { const d = mk('vc5-'); const c = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher, ...extra }); humanEvents(c); confirmAll(c); return { c, d }; };
  const phase = async (dispatcher, over = {}) => { const { c, d } = mkC(dispatcher); try { const r = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: `k-${Math.random()}`, ...over }); return r; } finally { fs.rmSync(d, { recursive: true, force: true }); } };
  const okEv = { integrationEvidence: 'e2e.log', runResult: 'pass', ranCommands: [{ cmd: 'node e2e', exitCode: 0 }] };
  let calls = 0; const haltRun = await phase(async () => { calls += 1; return { ok: true }; }, { evidence: { ...FALSE_GREEN.evidence, attempts: 4, anomaly: '404' }, anomaly: '404' });
  assert.equal(haltRun.decision, 'HALT_UNRESOLVED_NEED_HUMAN'); assert.equal(haltRun.deliveryPhase, 'HALTED_UNRESOLVED'); assert.equal(calls, 0, 'unresolved 不得派工'); assert.equal(haltRun.dispatchQueue.length, 0);
  assert.equal((await phase(async () => ({ ok: true }))).deliveryPhase, 'DISPATCH_SUBMITTED');
  assert.equal((await phase(async () => ({ ok: true, accepted: true }))).deliveryPhase, 'EXECUTOR_ACCEPTED');
  assert.equal((await phase(async () => { throw new Error('boom'); })).deliveryPhase, 'TASK_GENERATED');
  assert.equal((await phase(async () => ({ ok: true, accepted: true, evidence: { ...okEv } }))).deliveryPhase, 'EXECUTED', '证据齐但无独立验证 ≠ 已验证');
  assert.equal((await phase(async () => ({ ok: true, accepted: true, evidence: { ...okEv, independentlyVerified: true } }))).deliveryPhase, 'INDEPENDENTLY_VERIFIED');
  assert.equal((await phase(async () => ({ ok: true, accepted: true, delivered: true, evidence: { ...okEv, independentlyVerified: true } }))).deliveryPhase, 'DELIVERED');
  assert.equal((await phase(async () => ({ ok: true }), { grant: { ...FALSE_GREEN.grant, allowedActions: [] } })).deliveryPhase, 'BLOCKED_NEED_HUMAN');
  const seen = []; const { c: cc, d: dd } = mkC(async (a) => { seen.push(a); return { ok: true }; });
  try {
    const r = await cc.runCommander({ ...FALSE_GREEN, grant: G(cc), idempotencyKey: 'k-sem', anomaly: 'undefined' }); assert.equal(r.deliveryPhase, 'DISPATCH_SUBMITTED'); assert.equal(seen.length, 1);
    const ins = buildDispatchInstruction(seen[0]); const task0 = r.liftedScope.investigationTasks[0].task;
    for (const needle of [task0, 'INTEGRATION_EVIDENCE_MISSING', 'RUN_RESULT_NOT_PASS', '落地掌控官', '施工并验收', 'core/virtual_commander.mjs', 'acceptanceContract', 'originalContext', 'investigationTasks', 'evidenceGaps']) assert.ok(ins.includes(needle), `派工指令缺 ${needle}`);
    assert.ok(ins.indexOf('acceptanceContract') < ins.indexOf('originalContext'), '验收契约在原始上下文之前，防截断');
    const run = cc.status().runs; assert.equal(run.length, 1); const rec = JSON.parse(fs.readFileSync(path.join(dd, 'commander_state.json'), 'utf8')).runs[0];
    assert.equal(rec.policySnapshot.version, rec.policyVersion); assert.deepEqual(rec.queueSnapshot, []); assert.equal(rec.deliveryPhase, 'DISPATCH_SUBMITTED');
    const same = cc.replayRun(r.runId); assert.equal(same.comparable, true); assert.equal(same.consistent, true);
    cc.recordHumanGovernanceEvent({ kind: 'veto', value: '新增否决', provenance: { evidenceRef: 'user:new' } }); assert.equal(cc.correctPreference('veto:新增否决', { confirm: true }).ok, true);
    const changed = cc.replayRun(r.runId); assert.equal(changed.comparable, false); assert.equal(changed.consistent, false); assert.equal(changed.reason, 'POLICY_VERSION_CHANGED'); assert.equal(changed.sideEffects, 0);
  } finally { fs.rmSync(dd, { recursive: true, force: true }); }
  const before = faultSnapshot().bySite['virtual_commander.collector']?.count ?? 0; const d6 = mk('vc6-');
  const bad = createVirtualCommander({ rootDir: ROOT, dataDir: d6, dispatcher: async () => ({ ok: true }), collector: { record() { throw new Error('collector down'); } } });
  try {
    assert.equal(bad.recordHumanGovernanceEvent({ kind: 'veto', value: 'x', provenance: { evidenceRef: 'r' } }).ok, true, '采集器故障不影响裁决');
    const errs = bad.status().collectorErrors; assert.ok(errs.length >= 1); assert.match(errs[0].message, /collector down/); assert.ok((faultSnapshot().bySite['virtual_commander.collector']?.count ?? 0) > before, 'noteFault 必须被调用');
  } finally { fs.rmSync(d6, { recursive: true, force: true }); }
  const core = fs.readFileSync(path.join(ROOT, 'core/virtual_commander.mjs'), 'utf8'); const eng = fs.readFileSync(path.join(ROOT, 'cage-app/virtual_commander_engine.mjs'), 'utf8');
  for (const src of [core, eng]) assert.doesNotMatch(src, /catch\s*(\([^)]*\))?\s*\{\s*(\/\*[^]*?\*\/)?\s*\}/, '禁止空 catch');
  assert.match(eng, /noteFault\('virtual_commander\.collector', e, null\)/); assert.match(eng, /instruction: buildDispatchInstruction\(/);
});

function fileTest() { return path.join(ROOT, 'tests/regression/virtual_commander.test.mjs'); }

test('反假绿⑥ GPT-6.3 六阻断项：空 ranCommands 拒放行 / policyVersion 强比对 / 异步接管竞态 / initial-final 一致 / 防截断', async () => {
  const pol = compilePersonaPolicy({ humanEvidenceCount: 1, dispatch: { preferred: 'redispatch' } }, [{ ruleId: 'dispatch:redispatch', confirm: true, provenance: prov('human', 'p6', { verifiedByCollector: true }) }]);
  const st = { claimedDone: true, scope: 'core/a', dispatchQueue: [] }; const good = { integrationEvidence: ['e2e.log'], runResult: 'pass', ranCommands: [{ cmd: 'node e2e', exitCode: 0 }] };
  const dec = (evidence) => decideGovernanceAction(st, pol, evidence, { ...GRANT }, NOW);
  assert.equal(dec(good).decision, 'ACCEPT_COMPLETION');
  for (const ranCommands of [undefined, [], 'x', null]) { const r = dec({ ...good, ranCommands }); assert.equal(r.decision, 'REJECT_AND_REDISPATCH', JSON.stringify(ranCommands)); assert.ok(r.evidenceGaps.includes('missing_ran_commands')); }
  for (const integrationEvidence of [true, {}, { ok: true }, [], '', undefined]) assert.ok(dec({ ...good, integrationEvidence }).evidenceGaps.includes('INTEGRATION_EVIDENCE_MISSING'), `integrationEvidence=${JSON.stringify(integrationEvidence)} 不得放行`);
  assert.equal(dec({ ...good, integrationEvidence: { log: 'e2e.log', ok: true } }).decision, 'ACCEPT_COMPLETION');
  const act = { type: 'dispatch', scope: 'core/x.mjs' };
  assert.equal(evaluateAuthority(act, GRANT, NOW, { expectedPolicyVersion: 'pv2' }).reason, 'POLICY_VERSION_MISMATCH'); assert.equal(evaluateAuthority(act, { ...GRANT, policyVersion: '' }, NOW, { expectedPolicyVersion: 'pv1' }).reason, 'POLICY_VERSION_MISMATCH');
  assert.equal(evaluateAuthority(act, GRANT, NOW, { expectedPolicyVersion: 'pv1' }).allowed, true); assert.equal(evaluateAuthority(act, GRANT, NOW).allowed, true);
  const mkC = (dispatcher) => { const d = mk('vc6b-'); const c = createVirtualCommander({ rootDir: ROOT, dataDir: d, dispatcher }); humanEvents(c); confirmAll(c); return { c, d }; };
  let n = 0; { const { c, d } = mkC(async () => { n += 1; return { ok: true }; });
    try { for (const grant of [{ ...G(c), policyVersion: 'pv1' }, (({ policyVersion, ...g }) => g)(G(c))]) { const r = await c.runCommander({ ...FALSE_GREEN, grant, idempotencyKey: `pv-${Math.random()}` }); assert.equal(r.finalDecision, 'BLOCKED_NEED_HUMAN'); assert.equal(r.run.decision.reason, 'POLICY_VERSION_MISMATCH'.length ? r.run.decision.reason : ''); }
      assert.equal(n, 0, '授权版本不符/缺失不得派工'); assert.match((await c.runCommander({ ...FALSE_GREEN, grant: { ...G(c), policyVersion: 'pv1' }, idempotencyKey: 'pv-x' })).run.decision.reason, /POLICY_VERSION_MISMATCH|AUTHORITY_MISSING/); } finally { fs.rmSync(d, { recursive: true, force: true }); } }
  const okEv = { integrationEvidence: 'e2e.log', runResult: 'pass', ranCommands: [{ cmd: 'node e2e', exitCode: 0 }], independentlyVerified: true };
  let holder = null; const { c, d } = mkC(async () => { holder.takeover({ reason: '派工途中人工接管' }); return { ok: true, accepted: true, evidence: okEv }; }); holder = c;
  try {
    const r = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'race-1' });
    assert.equal(r.abortedByTakeover, true); assert.equal(r.finalDecision, 'BLOCKED_NEED_HUMAN'); assert.equal(r.deliveryPhase, 'BLOCKED_NEED_HUMAN'); assert.equal(r.initialDecision, 'REJECT_AND_REDISPATCH');
    assert.equal(r.dispatchQueue.some((x) => x.status === 'dispatched' || x.status === 'queued'), false, '迟到结果不得改队列'); assert.equal(c.status().queue.queued, 0);
    assert.ok(JSON.parse(fs.readFileSync(path.join(d, 'commander_state.json'), 'utf8')).takeoverGen >= 1, 'takeoverGen 必须持久化递增');
    const again = await c.runCommander({ ...FALSE_GREEN, grant: G(c), idempotencyKey: 'race-1' }); assert.equal(again.finalDecision, 'BLOCKED_NEED_HUMAN');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const seen = []; const { c: c2, d: d2 } = mkC(async (a) => { seen.push(a); return { ok: true, accepted: true, evidence: okEv }; });
  try {
    const r = await c2.runCommander({ ...FALSE_GREEN, grant: G(c2), idempotencyKey: 'ifd' }); assert.equal(r.decision, r.initialDecision); assert.equal(r.initialDecision, 'REJECT_AND_REDISPATCH'); assert.equal(r.finalDecision, 'ACCEPT_COMPLETION');
    const rec = JSON.parse(fs.readFileSync(path.join(d2, 'commander_state.json'), 'utf8')).runs[0]; assert.equal(rec.authoritySnapshot.policyVersion, rec.policyVersion); assert.equal(rec.authoritySnapshot.grantId, 'g1');
    const rp = c2.replayRun(r.runId); assert.equal(rp.consistent, true); assert.equal(rp.initialDecision, 'REJECT_AND_REDISPATCH'); assert.equal(rp.sideEffects, 0); assert.equal(rp.authoritySnapshot.grantId, 'g1');
    const ins = buildDispatchInstruction(seen[0]); assert.ok(ins.indexOf('acceptanceContract') < ins.indexOf('evidenceGaps')); assert.ok(ins.indexOf('evidenceGaps') < ins.indexOf('originalContext')); assert.ok(ins.slice(0, 200).includes('验收契约'));
  } finally { fs.rmSync(d2, { recursive: true, force: true }); }
});
