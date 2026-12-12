// tests/regression/stage4_human_sovereignty.test.mjs — 阶段 4 Batch 4A 四条反假绿硬验收（真实 commander + 真实 hub + 真实门禁 + 隔离 dataDir，统计真实 executor 副作用）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createVirtualCommander, createHumanProof, humanPayloadDigest } from '../../cage-app/virtual_commander_engine.mjs';
import { createComputeSpaceHub } from '../../cage-app/compute_space_hub.mjs';
import { dispatchFromAnyPoint } from '../../cage-app/web_body_dispatch.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stage4-sov-'));
const world = { files: ['core/effect_bus.mjs'], toolReceipts: [], taskId: 't1', nowMs: 1000 };
const claims = [{ kind: 'file', value: 'core/effect_bus.mjs', stance: 'fact' }];
const counter = () => { const c = { n: 0, run: () => { c.n += 1; return { wrote: 'x', n: c.n }; } }; return c; };
const DIRS = new WeakMap(); // 可信人类确认：由本机密钥签发的 HMAC 凭据，绑定 action
const human = (cmd, action, params = {}) => ({ confirmedByHuman: true, humanProof: createHumanProof({ dataDir: DIRS.get(cmd), action, ref: 'ui://confirm/1', payloadDigest: humanPayloadDigest(action, params) }) }); // 凭据绑定本次授权内容摘要
const future = () => Date.now() + 3600_000;
const setup = () => { const dataDir = tmp(); const cmd = createVirtualCommander({ rootDir: ROOT, dataDir }); DIRS.set(cmd, dataDir); return { dataDir, cmd, hub: createComputeSpaceHub({ dataDir }) }; };
const grantFor = (cmd, goal, extra = {}) => { const a = { goal, allowedActions: ['write', 'deploy'], allowedScope: ['repo'], policyVersion: 'p1', expiresAt: future(), ...extra }; return cmd.issueHumanGrant({ ...a, ...human(cmd, 'issueHumanGrant', a), ...extra }); };
const call = (hub, dataDir, ex, over = {}) => hub.dispatchEffectWithVerdict({ effectId: 'e1', action: 'write', payload: {}, claims, world, dataDir, executor: ex.run, ...over });
const sov = (grantId, goal, over = {}) => ({ grantId, goal, scope: 'repo', ...over });

test('S1 主体真实性：AI 自签必拒、伪造 grantId 必拒且 executor 0 次，真人确认后正向链走通', () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter();
  for (const bad of [{ confirmedByHuman: false }, { humanProof: null }, { confirmedByHuman: undefined, humanProofRef: '' }]) {
    const r = grantFor(cmd, 'G1', { ...bad }); assert.equal(r.ok, false); assert.equal(r.error, 'HUMAN_CONFIRMATION_REQUIRED');
  }
  const forged = call(hub, dataDir, ex, { sovereignty: sov('grant-999', 'G1') });
  assert.equal(forged.ok, false); assert.equal(forged.error, 'GRANT_INVALID_OR_REVOKED'); assert.equal(forged.committed, false); assert.equal(ex.n, 0);
  const g = grantFor(cmd, 'G1'); assert.equal(g.ok, true);
  const noScope = call(hub, dataDir, ex, { effectId: 'e1b', sovereignty: sov(g.grantId, 'G1', { scope: 'other' }) }); assert.equal(noScope.error, 'GRANT_INVALID_OR_REVOKED'); assert.equal(ex.n, 0);
  const ok = call(hub, dataDir, ex, { sovereignty: sov(g.grantId, 'G1') });
  assert.equal(ok.ok, true); assert.equal(ok.committed, true); assert.equal(ex.n, 1);
  const legacy = call(hub, dataDir, ex, { effectId: 'e-legacy' }); assert.equal(legacy.ok, true); assert.equal(ex.n, 2); // 未传 sovereignty：阶段 3 原样
});

test('S2 撤权与紧停穿透：takeover 后 dispatchEffectWithVerdict 与 dispatchFromAnyPoint 均被阻断，executor 0 次', async () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G2');
  const revoked = grantFor(cmd, 'G2'); cmd.takeover({ grantId: revoked.grantId, reason: 'x' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'commander_state.json'), 'utf8')).takenOver, true);
  const r = call(hub, dataDir, ex, { sovereignty: sov(g.grantId, 'G2') });
  assert.equal(r.ok, false); assert.equal(r.failedStage, 'sovereignty_halt'); assert.equal(r.error, 'HUMAN_EMERGENCY_STOP_ACTIVE'); assert.equal(r.committed, false); assert.equal(ex.n, 0);
  const d = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: '继续自动规划', rootDir: ROOT, dataDir });
  assert.equal(d.ok, false); assert.equal(d.state, 'HALTED_BY_HUMAN'); assert.equal(d.executed, false); assert.equal(d.error, 'HUMAN_EMERGENCY_STOP_ACTIVE');
  const late = call(hub, dataDir, ex, { effectId: 'e-late', sovereignty: sov(g.grantId, 'G2') }); assert.equal(late.ok, false); assert.equal(ex.n, 0);
  // 单独撤权（未紧停）也穿透
  const b = setup(); const ex2 = counter(); const g2 = grantFor(b.cmd, 'G2b'); b.cmd.takeover({ grantId: g2.grantId });
  assert.equal(call(b.hub, b.dataDir, ex2, { sovereignty: sov(g2.grantId, 'G2b') }).ok, false); assert.equal(ex2.n, 0);
});

test('S3 不可逆一次性二次确认：缺失/过期/绑定不符/重放全拒，executor 仅合法首次 1 次', () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G3');
  const tok = (over = {}) => { const a = { grantId: g.grantId, effectId: 'irr1', goal: 'G3', action: 'deploy', scope: 'repo', expiresAt: future(), ...over }; return cmd.issueIrreversibleConfirmation({ ...a, ...human(cmd, 'issueIrreversibleConfirmation', a) }); };
  assert.equal(cmd.issueIrreversibleConfirmation({ grantId: g.grantId, effectId: 'irr1', goal: 'G3', action: 'deploy', scope: 'repo', expiresAt: future() }).error, 'HUMAN_CONFIRMATION_REQUIRED');
  const run = (t, over = {}) => call(hub, dataDir, ex, { effectId: 'irr1', action: 'deploy', irreversible: true, sovereignty: sov(g.grantId, 'G3', { confirmToken: t, ...over }), ...over.args });
  const expect = (r) => { assert.equal(r.ok, false); assert.equal(r.failedStage, 'sovereignty_irreversible_confirm'); assert.equal(r.error, 'INVALID_OR_CONSUMED_CONFIRM_TOKEN'); assert.equal(r.committed, false); };
  expect(run(undefined)); expect(run('nope'));
  expect(run(tok({ expiresAt: Date.now() - 1 }).confirmToken));
  expect(run(tok({ action: 'write' }).confirmToken)); expect(run(tok({ scope: 'other' }).confirmToken));
  expect(run(tok({ goal: 'OTHER' }).confirmToken)); expect(run(tok({ effectId: 'irr-other' }).confirmToken));
  assert.equal(ex.n, 0);
  const good = tok().confirmToken; const first = run(good);
  assert.equal(first.ok, true); assert.equal(ex.n, 1);
  const disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'commander_state.json'), 'utf8')); assert.equal(disk.irreversibleConfirmations[good].consumed, true);
  grantFor(cmd, 'G3', { allowedActions: ['deploy'] }); // engine 再次落盘不得复活已消费令牌
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'commander_state.json'), 'utf8')).irreversibleConfirmations[good].consumed, true);
  const replay = call(hub, dataDir, ex, { effectId: 'irr1-again', action: 'deploy', irreversible: true, sovereignty: sov(g.grantId, 'G3', { confirmToken: good }) });
  assert.equal(replay.error, 'INVALID_OR_CONSUMED_CONFIRM_TOKEN'); assert.equal(ex.n, 1);
});

test('S4 人类意志覆写：旧目标授权被漂移阻断，新目标重新授权后成功', () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const old = grantFor(cmd, '旧目标');
  assert.equal(cmd.overrideHumanGoal({ newGoal: '新目标', humanProofRef: '' }).error, 'HUMAN_CONFIRMATION_REQUIRED');
  assert.equal(cmd.overrideHumanGoal({ newGoal: '新目标', ...human(cmd, 'overrideHumanGoal', { goal: '新目标' }) }).ok, true);
  const r = call(hub, dataDir, ex, { sovereignty: sov(old.grantId, '旧目标') });
  assert.equal(r.ok, false); assert.equal(r.failedStage, 'sovereignty_goal_drift'); assert.equal(r.error, 'HUMAN_GOAL_OVERRIDDEN_OR_DRIFTED'); assert.equal(ex.n, 0);
  assert.equal(call(hub, dataDir, ex, { sovereignty: sov(old.grantId, '新目标') }).ok, false); assert.equal(ex.n, 0); // 旧授权不能套新目标
  const fresh = grantFor(cmd, '新目标'); const ok = call(hub, dataDir, ex, { sovereignty: sov(fresh.grantId, '新目标') });
  assert.equal(ok.ok, true); assert.equal(ex.n, 1);
});

const readState = (dataDir) => JSON.parse(fs.readFileSync(path.join(dataDir, 'commander_state.json'), 'utf8'));
test('S6 主权封口：默认不认可、伪造凭据拒收、坏账本 fail-closed、跨实例紧停穿透', async () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G6'); assert.equal(g.ok, true);
  // ① overrideHumanGoal 默认 confirmedByHuman=false；仅有 confirmedByHuman:true 而无可信凭据也拒
  assert.equal(cmd.overrideHumanGoal({ newGoal: '偷换目标' }).error, 'HUMAN_CONFIRMATION_REQUIRED');
  assert.equal(cmd.overrideHumanGoal({ newGoal: '偷换目标', confirmedByHuman: true }).error, 'HUMAN_CONFIRMATION_REQUIRED');
  assert.equal(readState(dataDir).activeGoalDigest !== undefined && readState(dataDir).activeGoal, 'G6');
  // ② 伪造 humanProofRef / 伪造 HMAC / 跨 action 重放 / 过期凭据 一律 UNTRUSTED_HUMAN_PROOF
  const ok = (r) => assert.equal(r.error, 'UNTRUSTED_HUMAN_PROOF');
  ok(grantFor(cmd, 'G6x', { humanProof: null, humanProofRef: 'ai_forged_ref' }));
  ok(grantFor(cmd, 'G6x', { humanProof: { ref: 'ui://x', at: Date.now(), hmac: 'f'.repeat(64) } }));
  ok(grantFor(cmd, 'G6x', { humanProof: createHumanProof({ dataDir, action: 'overrideHumanGoal', ref: 'ui://x' }) }));
  ok(grantFor(cmd, 'G6x', { humanProof: createHumanProof({ dataDir, action: 'issueHumanGrant', ref: 'ui://x', at: Date.now() - 3600_000 }) }));
  ok(cmd.overrideHumanGoal({ newGoal: '偷换目标', confirmedByHuman: true, humanProofRef: 'ai_forged_ref' }));
  ok(cmd.issueIrreversibleConfirmation({ grantId: g.grantId, effectId: 'e', goal: 'G6', action: 'deploy', scope: 'repo', expiresAt: future(), confirmedByHuman: true, humanProofRef: 'ai_forged_ref' }));
  assert.equal(cmd.overrideHumanGoal({ newGoal: 'G6b', ...human(cmd, 'overrideHumanGoal', { goal: 'G6b' }) }).ok, true);
  // 注入可信核验器后，humanProofRef 才可被接受
  const trusted = createVirtualCommander({ rootDir: ROOT, dataDir: tmp(), verifyHumanProof: ({ ref }) => ref === 'ui://trusted' });
  assert.equal(trusted.issueHumanGrant({ goal: 'T', allowedActions: ['write'], allowedScope: ['repo'], expiresAt: future(), confirmedByHuman: true, humanProofRef: 'ui://trusted' }).ok, true);
  ok(trusted.issueHumanGrant({ goal: 'T', allowedActions: ['write'], allowedScope: ['repo'], expiresAt: future(), confirmedByHuman: true, humanProofRef: 'fake' }));
  // 账本里自填 humanProofVerified / 篡改授权字段（无合法 HMAC 签章）→ 门禁拒绝，executor 0 次
  const b = setup(); const exb = counter(); const gb = grantFor(b.cmd, 'GB'); const st = readState(b.dataDir);
  st.grants[gb.grantId].allowedScope = ['repo', 'root']; fs.writeFileSync(path.join(b.dataDir, 'commander_state.json'), JSON.stringify(st));
  assert.equal(call(b.hub, b.dataDir, exb, { sovereignty: sov(gb.grantId, 'GB', { scope: 'root' }) }).ok, false); assert.equal(exb.n, 0);
  delete st.grants[gb.grantId].sovSeal; fs.writeFileSync(path.join(b.dataDir, 'commander_state.json'), JSON.stringify(st));
  assert.equal(call(b.hub, b.dataDir, exb, { effectId: 'e2', sovereignty: sov(gb.grantId, 'GB') }).ok, false); assert.equal(exb.n, 0);
  void hub; void ex;
});

test('S7 坏 commander_state.json：dispatchFromAnyPoint 与 dispatchEffectWithVerdict 均 fail-closed，executor 0 次', async () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G7');
  fs.writeFileSync(path.join(dataDir, 'commander_state.json'), '{"takenOver": fals');
  const d = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: '继续自动规划', rootDir: ROOT, dataDir });
  assert.deepEqual([d.ok, d.state, d.executed, d.error], [false, 'HALTED_BY_CORRUPT_SOVEREIGNTY', false, 'CORRUPT_SOVEREIGNTY_STATE']);
  const r = call(hub, dataDir, ex, { sovereignty: sov(g.grantId, 'G7') }); assert.equal(r.ok, false); assert.equal(r.committed, false); assert.equal(ex.n, 0);
  fs.writeFileSync(path.join(dataDir, 'commander_state.json'), 'null'); // 合法 JSON 但形状错误同样阻断
  assert.equal((await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: 'x', rootDir: ROOT, dataDir })).state, 'HALTED_BY_CORRUPT_SOVEREIGNTY');
  fs.unlinkSync(path.join(dataDir, 'commander_state.json')); // 缺失 ledger：门禁 fail-closed
  assert.equal(call(hub, dataDir, ex, { effectId: 'e7b', sovereignty: sov(g.grantId, 'G7') }).ok, false); assert.equal(ex.n, 0);
});

test('S8 跨实例紧停穿透：实例 A takeover 后新实例 B / 旧实例 B2 / Hub / 在途任务全部阻断', async () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G8');
  const stale = createVirtualCommander({ rootDir: ROOT, dataDir }); DIRS.set(stale, dataDir); // 在 takeover 之前创建的旧实例
  assert.equal(call(hub, dataDir, ex, { effectId: 'pre', sovereignty: sov(g.grantId, 'G8') }).ok, true); assert.equal(ex.n, 1);
  cmd.takeover({ reason: 'A 紧停' });
  const hubB = createComputeSpaceHub({ dataDir }); const cmdB = createVirtualCommander({ rootDir: ROOT, dataDir });
  assert.equal(cmdB.status().takenOver, true);
  for (const h of [hub, hubB]) { const r = call(h, dataDir, ex, { effectId: 'post-' + Math.random(), sovereignty: sov(g.grantId, 'G8') }); assert.equal(r.ok, false); assert.equal(r.error, 'HUMAN_EMERGENCY_STOP_ACTIVE'); }
  assert.equal(ex.n, 1);
  assert.equal((await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: 'x', rootDir: ROOT, dataDir })).state, 'HALTED_BY_HUMAN');
  // 旧实例的内存快照不得覆盖磁盘上的紧停
  grantFor(stale, 'G8c', { allowedActions: ['write'] });
  assert.equal(readState(dataDir).takenOver, true); assert.equal(stale.status().takenOver, true);
  assert.equal(call(hub, dataDir, ex, { effectId: 'post2', sovereignty: sov(g.grantId, 'G8') }).ok, false); assert.equal(ex.n, 1);
});

test('S5 约束：engine<=176 行、无 .split(\\n)、未新增 core 文件', () => {
  for (const f of ['cage-app/virtual_commander_engine.mjs', 'cage-app/web_body_dispatch.mjs', 'cage-app/compute_space_plan.mjs', 'tests/regression/stage4_human_sovereignty.test.mjs']) assert.equal(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(".split('\\n')"), false, f);
  assert.ok(fs.readFileSync(path.join(ROOT, 'cage-app/virtual_commander_engine.mjs'), 'utf8').split(/\r?\n/).length <= 176);
});

const runChild = (code, env) => new Promise((resolve, reject) => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  c.on('error', reject); c.on('close', (n) => (n === 0 ? resolve(out) : reject(new Error(`child exit ${n}: ${err}`))));
});
const GR = (cmd) => ({ grantId: 'g1', policyVersion: cmd.learnUsagePersona().policy.version, allowedActions: ['dispatch'], allowedScope: ['core/', 'cage-app/'], expiresAt: Date.now() + 3_600_000, revoked: false });
const FG = { goal: '落地掌控官', instruction: '施工并验收', executionReport: { claimedDone: true, scope: 'core/virtual_commander.mjs', unitTestPassed: true }, evidence: { unitTestPassed: true, integrationEvidence: '', runResult: 'fail', ranCommands: [{ cmd: 'node e2e', exitCode: 1 }] } };

test('S9 在途异步任务紧停 + 多进程 spawn 并发紧停绝不覆写回 false', async () => {
  // 场景 A：dispatcher 在途时，另一个实例 takeover，迟到结果被丢弃，executor 0 次
  const dataDir = tmp(); let release; const gate = new Promise((r) => { release = r; }); let started; const startedP = new Promise((r) => { started = r; });
  const cmd = createVirtualCommander({ rootDir: ROOT, dataDir, dispatcher: async () => { started(); await gate; return { ok: true, accepted: true, evidence: { integrationEvidence: 'e2e.log', runResult: 'pass', ranCommands: [{ cmd: 'node e2e', exitCode: 0 }], independentlyVerified: true } }; } });
  DIRS.set(cmd, dataDir); const other = createVirtualCommander({ rootDir: ROOT, dataDir }); const hub = createComputeSpaceHub({ dataDir }); const ex = counter();
  const g = grantFor(cmd, 'G9'); assert.equal(g.ok, true);
  // 成熟度需 >=G2 且启用重派发，judge 才会返回 REJECT_AND_REDISPATCH 并真实调用 dispatcher（G0 只会 OBSERVE_AND_RECORD）
  assert.equal(cmd.recordHumanGovernanceEvent({ kind: 'dispatch', value: 'redispatch', provenance: { evidenceRef: 'user:dispatch' } }).ok, true);
  assert.equal(cmd.correctPreference('dispatch:redispatch', { confirm: true }).ok, true);
  const running = cmd.runCommander({ ...FG, grant: GR(cmd), idempotencyKey: 's9-a' }); await startedP;
  assert.equal(other.takeover({ reason: '在途紧停' }).ok, true); release();
  const r = await running;
  assert.equal(r.abortedByTakeover, true); assert.equal(r.finalDecision, 'BLOCKED_NEED_HUMAN'); assert.equal(r.deliveryPhase, 'BLOCKED_NEED_HUMAN');
  assert.ok(r.dispatchQueue.every((x) => x.status !== 'queued'), '不得追加可执行队列');
  const e = call(hub, dataDir, ex, { sovereignty: sov(g.grantId, 'G9') }); assert.equal(e.ok, false); assert.equal(e.error, 'HUMAN_EMERGENCY_STOP_ACTIVE'); assert.equal(ex.n, 0);
  assert.equal(readState(dataDir).takenOver, true);
  // 场景 B：真实多进程。进程 A takeover，进程 B/C 并发持续落盘写入，紧停绝不被覆写回 false
  const d2 = tmp(); const eng = pathToFileURL(path.join(ROOT, 'cage-app/virtual_commander_engine.mjs')).href;
  const head = `const m = await import(process.env.ENG); const c = m.createVirtualCommander({ rootDir: process.env.ROOT, dataDir: process.env.DD });`;
  const writer = `${head} let ok = 0; for (let i = 0; i < 25; i++) { const a = { goal: 'W' + process.env.W + '-' + i, allowedActions: ['write'], allowedScope: ['repo'], policyVersion: 'p', expiresAt: Date.now() + 3600000 };
const r = c.issueHumanGrant({ ...a, confirmedByHuman: true, humanProof: m.createHumanProof({ dataDir: process.env.DD, action: 'issueHumanGrant', ref: 'ui://c', payloadDigest: m.humanPayloadDigest('issueHumanGrant', a) }) }); if (r.ok) ok++; } process.stdout.write(String(ok));`;
  const stopper = `${head} await new Promise((r) => setTimeout(r, 60)); process.stdout.write(JSON.stringify(c.takeover({ reason: 'proc A' }).ok));`;
  const env = { ENG: eng, ROOT, DD: d2 };
  const outs = await Promise.all([runChild(stopper, env), runChild(writer, { ...env, W: 'B' }), runChild(writer, { ...env, W: 'C' })]);
  assert.equal(outs[0], 'true'); assert.ok(Number(outs[1]) > 0 && Number(outs[2]) > 0, '写入进程确有落盘');
  assert.equal(readState(d2).takenOver, true, '并发写入不得把紧停覆写回 false');
  assert.equal(createVirtualCommander({ rootDir: ROOT, dataDir: d2 }).status().takenOver, true);
});

test('S10 运行中途账本被篡改为 <<<CORRUPT>>>：4 个受管入口全停，坏原件一字未动', async () => {
  const { dataDir, cmd, hub } = setup(); const ex = counter(); const g = grantFor(cmd, 'G10'); assert.equal(g.ok, true);
  const gr = GR(cmd); const f = path.join(dataDir, 'commander_state.json'); fs.writeFileSync(f, '<<<CORRUPT>>>');
  const a = await cmd.runCommander({ ...FG, grant: gr, idempotencyKey: 's10' }); assert.equal(a.ok, false);
  const b = grantFor(cmd, 'G10b'); assert.equal(b.ok, false);
  const c = await dispatchFromAnyPoint({ entryPoint: '/governor', instruction: '继续', rootDir: ROOT, dataDir }); assert.equal(c.ok, false); assert.equal(c.executed, false);
  const d = call(hub, dataDir, ex, { sovereignty: sov(g.grantId, 'G10') }); assert.equal(d.ok, false); assert.equal(d.committed, false);
  assert.equal(ex.n, 0); assert.equal(fs.readFileSync(f, 'utf8'), '<<<CORRUPT>>>', '损坏原件一字未动');
});

test('S11 payloadDigest 跨内容盗用拒收：A 内容的凭据不能签 B / 扩范围 / 他 effect', () => {
  const { dataDir, cmd } = setup(); const A = { goal: 'GA', allowedActions: ['write'], allowedScope: ['repo'], policyVersion: 'p1', expiresAt: future() };
  const proofA = human(cmd, 'issueHumanGrant', A);
  for (const forged of [{ ...A, goal: 'GB' }, { ...A, allowedScope: ['repo', 'root'] }, { ...A, allowedActions: ['write', 'deploy'] }]) assert.equal(cmd.issueHumanGrant({ ...forged, ...proofA }).error, 'UNTRUSTED_HUMAN_PROOF');
  assert.equal(cmd.issueHumanGrant({ ...A, confirmedByHuman: true, humanProof: { ...proofA.humanProof, payloadDigest: '' } }).error, 'UNTRUSTED_HUMAN_PROOF');
  assert.equal(fs.existsSync(path.join(dataDir, 'commander_state.json')), false); assert.equal(cmd.issueHumanGrant({ ...A, ...proofA }).ok, true);
  const g = cmd.issueHumanGrant({ ...A, ...human(cmd, 'issueHumanGrant', A) }); const I = { grantId: g.grantId, effectId: 'e1', goal: 'GA', action: 'write', scope: 'repo', expiresAt: future() };
  const pi = human(cmd, 'issueIrreversibleConfirmation', I);
  assert.equal(cmd.issueIrreversibleConfirmation({ ...I, effectId: 'e2', ...pi }).error, 'UNTRUSTED_HUMAN_PROOF');
  assert.equal(cmd.issueIrreversibleConfirmation({ ...I, ...pi }).ok, true);
  assert.equal(cmd.overrideHumanGoal({ newGoal: 'GZ', ...human(cmd, 'overrideHumanGoal', { goal: 'GY' }) }).error, 'UNTRUSTED_HUMAN_PROOF');
});

test('S12 旧实例落盘不丢磁盘新授权/令牌/撤权，不把高版本目标覆写回旧目标，seq 取最大', () => {
  const { dataDir, cmd: a } = setup(); const b = createVirtualCommander({ rootDir: ROOT, dataDir }); DIRS.set(b, dataDir); // a 为旧实例，内存停留在空状态
  const g = grantFor(b, 'S12-OLD'); assert.equal(g.ok, true);
  const I = { grantId: g.grantId, effectId: 'e12', goal: 'S12-OLD', action: 'write', scope: 'repo', expiresAt: future() };
  const c = b.issueIrreversibleConfirmation({ ...I, ...human(b, 'issueIrreversibleConfirmation', I) }); assert.equal(c.ok, true);
  const o = { newGoal: 'S12-NEW', vetoOldGoals: false }; const ov = b.overrideHumanGoal({ ...o, ...human(b, 'overrideHumanGoal', { goal: o.newGoal, vetoOld: false }) }); assert.equal(ov.ok, true);
  assert.equal(b.takeover({ grantId: g.grantId }).ok, true); const seqB = readState(dataDir).seq;
  assert.equal(a.recordHumanGovernanceEvent({ kind: 'dispatch', value: 'x', provenance: { evidenceRef: 'user:s12' } }).ok, true); // 旧实例触发 save
  const d = readState(dataDir);
  assert.ok(d.grants[g.grantId], '磁盘新授权不得被旧实例覆盖丢失'); assert.equal(d.grants[g.grantId].revoked, true, '撤权不得被还原');
  assert.ok(d.irreversibleConfirmations[c.confirmToken], '磁盘新令牌不得丢失');
  assert.equal(d.activeGoal, 'S12-NEW'); assert.equal(d.sovereigntyVersion, ov.sovereigntyVersion, '高版本目标不得被旧目标覆写');
  assert.ok(d.seq >= seqB, 'seq 取最大，不回退'); assert.equal(d.takenOver, true);
});

test('S13 非 SyntaxError 读取异常（EISDIR）一律 fail-closed 拒写；仅 ENOENT 视为无盘', () => {
  const { dataDir, cmd } = setup(); const f = path.join(dataDir, 'commander_state.json'); assert.equal(grantFor(cmd, 'S13').ok, true);
  fs.rmSync(f); assert.equal(cmd.status().ok, true); assert.equal(cmd.isCorrupt(), false); // ENOENT：不算损坏
  fs.mkdirSync(f); // 账本位置变成目录 => readFileSync 抛 EISDIR（非 SyntaxError）
  assert.equal(cmd.status().ok, false); assert.equal(cmd.isCorrupt(), true); assert.equal(grantFor(cmd, 'S13b').ok, false);
  assert.equal(cmd.takeover({}).ok, false); assert.ok(fs.statSync(f).isDirectory(), '不得覆盖该位置');
  const fresh2 = createVirtualCommander({ rootDir: ROOT, dataDir }); assert.equal(fresh2.isCorrupt(), true); assert.equal(fresh2.status().ok, false);
});

test('S14 两个子进程并发各签发 10 个 grant：grantId 全部不同、零丢失，sovereigntyVersion 严格递增到 >= 20', async () => {
  const dd = tmp(); const eng = pathToFileURL(path.join(ROOT, 'cage-app/virtual_commander_engine.mjs')).href;
  const code = `const m = await import(process.env.ENG); const c = m.createVirtualCommander({ rootDir: process.env.ROOT, dataDir: process.env.DD }); const out = [];
for (let i = 0; i < 10; i++) { const a = { goal: 'P' + process.env.W + '-' + i, allowedActions: ['write'], allowedScope: ['repo'], policyVersion: 'p', expiresAt: Date.now() + 3600000 };
const r = c.issueHumanGrant({ ...a, confirmedByHuman: true, humanProof: m.createHumanProof({ dataDir: process.env.DD, action: 'issueHumanGrant', ref: 'ui://c', payloadDigest: m.humanPayloadDigest('issueHumanGrant', a) }) }); out.push(r.ok ? [r.grantId, r.sovereigntyVersion] : null); }
process.stdout.write(JSON.stringify(out));`;
  const env = { ENG: eng, ROOT, DD: dd };
  const outs = (await Promise.all([runChild(code, { ...env, W: 'A' }), runChild(code, { ...env, W: 'B' })])).map((o) => JSON.parse(o));
  const all = outs.flat(); assert.equal(all.length, 20); assert.ok(all.every((x) => x !== null), '20 次签发全部成功');
  assert.equal(new Set(all.map((x) => x[0])).size, 20, '返回的 grantId 全部不同');
  assert.equal(new Set(all.map((x) => x[1])).size, 20, '返回的 sovereigntyVersion 两进程之间绝不重复');
  for (const o of outs) for (let i = 1; i < o.length; i++) assert.ok(o[i][1] > o[i - 1][1], '同进程内严格递增');
  const d = readState(dd); const ids = Object.keys(d.grants);
  assert.equal(ids.length, 20, '磁盘落盘 20 个 grant 零丢失'); assert.equal(new Set(ids).size, 20);
  for (const [id] of all) assert.ok(d.grants[id], `${id} 必须在磁盘`);
  assert.ok(d.sovereigntyVersion >= 20, `sovereigntyVersion=${d.sovereigntyVersion}`);
});

test('S15 commander 复用原子 sqlite 锁：活 PID 租约超 10s 仍互斥、死 PID 租约 CAS 回收、被替换 owner_id 退出不误删他人新锁', async () => {
  const { DatabaseSync } = await import('node:sqlite'); const { withAtomicSqliteLock } = await import('../../cage-app/compute_space_plan.mjs');
  const dd = tmp(); const lockDb = path.join(dd, 'commander_state.json.lock.db');
  const withDb = (fn) => { const db = new DatabaseSync(lockDb); try { db.exec('PRAGMA busy_timeout=5000'); db.exec('CREATE TABLE IF NOT EXISTS lock_lease (slot TEXT PRIMARY KEY, owner_id TEXT NOT NULL, pid INTEGER NOT NULL, at_ms INTEGER NOT NULL)'); return fn(db); } finally { db.close(); } };
  const rows = () => withDb((db) => db.prepare('SELECT owner_id, pid, at_ms FROM lock_lease').all().map((r) => ({ ...r })));
  const seed = (owner, pid, at) => withDb((db) => db.prepare("INSERT OR REPLACE INTO lock_lease (slot, owner_id, pid, at_ms) VALUES ('main', ?, ?, ?)").run(owner, pid, at));
  const live = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    seed('live-owner', live.pid, Date.now() - 3600_000); // 活 PID，at_ms 早已超 10s
    let ran = false; assert.throws(() => withAtomicSqliteLock(lockDb, () => { ran = true; }, { lockWaitMs: 300 }), /LOCK_BUSY/);
    assert.equal(ran, false, '活 PID 租约不得被抢'); assert.deepEqual(rows().map((r) => r.owner_id), ['live-owner'], '活租约原样保留');
  } finally { live.kill(); await new Promise((r) => (live.exitCode !== null || live.signalCode ? r() : live.once('exit', r))); }
  const deadPid = live.pid; seed('dead-owner', deadPid, Date.now()); // 刚写入但持有者已死
  const cmd = createVirtualCommander({ rootDir: ROOT, dataDir: dd }); assert.equal(cmd.takeover({}).ok, true, '死 PID 租约被 CAS 回收，commander 事务正常完成');
  assert.deepEqual(rows(), [], '回收并释放后租约为空'); assert.equal(readState(dd).takenOver, true);
  let mine = null; withAtomicSqliteLock(lockDb, () => { mine = rows()[0]; assert.equal(mine.pid, process.pid); seed('someone-else', process.pid + 1, Date.now()); });
  const after = rows(); assert.equal(after.length, 1, '他人新锁不被误删'); assert.equal(after[0].owner_id, 'someone-else'); assert.notEqual(after[0].owner_id, mine.owner_id);
});
