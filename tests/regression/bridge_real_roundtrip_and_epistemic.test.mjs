// tests/regression/bridge_real_roundtrip_and_epistemic.test.mjs — 真文件子进程往返 SHA-256 / 桥接反假绿 / 授权事前事后分离 / 反证改决策闭环 / 烂摊子硬伤
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createExternalBridgeManager } from '../../cage-app/external_bridge_engine.mjs';
import { createAutonomyState, recordCultivationStep, decideActionProposal, commitVerifiedOutcome } from '../../core/growth_and_adaptation.mjs';
import { compilePersonaPolicy, runEpistemicLoop } from '../../core/human_thinking_atlas.mjs';
import { partitionMessIntoSectors, analyzeSingleSector } from '../../cage-app/mess_to_clarity_engine.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// 真文件适配器：只做 JSON-RPC 行协议，快照/执行/回滚都真读写磁盘
const CHILD = `
const fs = require('fs'); const crypto = require('crypto'); const rl = require('readline').createInterface({ input: process.stdin });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const H = {
  discover: () => ({ found: true }), connect: () => ({ handshake: 'ok' }), attach: () => ({ attached: true }), detach: () => ({ released: true }),
  probe: () => ({ healthy: true, target: 'CONNECTED', capabilities: [{ type: 'file_edit', reversible: true }] }),
  snapshot: (p) => { const b = fs.readFileSync(p.path); return { captured: { path: p.path, sha256: sha(b), b64: b.toString('base64') } }; },
  execute: (a) => { fs.writeFileSync(a.path, a.content); return { written: true, pid: process.pid }; },
  verify: () => ({ verified: true }),
  rollback: (s) => { fs.writeFileSync(s.payload.path, Buffer.from(s.payload.b64, 'base64')); return { restored: true }; },
};
rl.on('line', (l) => { const m = JSON.parse(l); try { const f = H[m.method]; if (!f) throw new Error('NO_METHOD'); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: f(m.params) }) + '\\n'); } catch (e) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { message: String(e.message) } }) + '\\n'); } });
`;

test('真文件 + 真子进程闭环：snapshot→execute→独立读盘→verify→rollback→SHA-256 严格还原→detach；重启后快照与幂等键仍有效', async () => {
  const d = mk('rt-'); const script = path.join(d, 'adapter.cjs'); fs.writeFileSync(script, CHILD);
  const target = path.join(d, 'world.txt'); const original = Buffer.from('原始内容 ORIGINAL \u0000\u00ff 末尾\r\n'); fs.writeFileSync(target, original); const sha0 = sha(original);
  const id = 'file_world'; const dataDir = path.join(d, 'data'); let m = createExternalBridgeManager({ dataDir, defaultTimeoutMs: 4000 });
  try {
    assert.equal(m.attachStdioProcessAdapter(id, { command: process.execPath, args: [script] }).ok, true);
    assert.equal((await m.discover(id)).state, 'DISCOVERED'); assert.equal((await m.connect(id)).state, 'HANDSHAKING');
    const p = await m.probe(id); assert.deepEqual([p.state, p.healthy, p.transport, p.target], ['READY', true, 'CONNECTED', 'CONNECTED']);
    assert.equal((await m.attach(id)).state, 'ATTACHED');
    const snap = await m.snapshot(id, { path: target }); assert.equal(snap.ok, true);
    const newBytes = Buffer.from('被改写 MODIFIED'); const ex = await m.execute(id, { type: 'file_edit', path: target, content: newBytes.toString(), idempotencyKey: 'k1', expect: { path: target, sha256: sha(newBytes) } });
    assert.equal(ex.ok, true); assert.notEqual(ex.result.pid, process.pid, '真跨进程');
    assert.equal(sha(fs.readFileSync(target)), sha(newBytes), '独立第三方 fs 读盘：文件真的变了');
    const v = await m.verify(id, ex.receiptId); assert.equal(v.verified, true); assert.equal(v.independent, true); assert.equal(v.evidenceKind, 'INDEPENDENT_READBACK');
    // 反例：期望哈希是错的 → 独立对账必须判不通过，不信适配器自报
    const bad = await m.reconcile(id, ex.receiptId, () => ({ sha256: sha0 })); assert.equal(bad.verified, false);
    // 重启：新管理器读 bridge_state.json，同 id 重新挂适配器，旧快照与幂等键依然有效
    await m.detach(id); m = createExternalBridgeManager({ dataDir, defaultTimeoutMs: 4000 }); m.attachStdioProcessAdapter(id, { command: process.execPath, args: [script] });
    assert.equal((await m.execute(id, { type: 'file_edit', path: target, content: 'SHOULD NOT RUN', idempotencyKey: 'k1' })).replayed, true, '幂等防重放跨重启');
    assert.equal(sha(fs.readFileSync(target)), sha(newBytes), '重放不得再次写盘');
    await m.discover(id); await m.connect(id); await m.probe(id); await m.attach(id);
    const rb = await m.rollback(id, snap.snapshotId); assert.equal(rb.ok, true);
    const after = fs.readFileSync(target); assert.ok(after.equals(original), '字节 100% 还原'); assert.equal(sha(after), sha0, 'SHA-256 严格相等');
    const dt = await m.detach(id); assert.deepEqual([dt.ok, dt.state, dt.externalSoftwareUntouched], [true, 'DISCONNECTED', true]);
  } finally { await m.detach(id); fs.rmSync(d, { recursive: true, force: true }); }
});

test('桥接反假绿：缺方法→METHOD_NOT_IMPLEMENTED；healthy 非显式 true 不进 READY；detach 失败不宣称未触碰', async () => {
  const m = createExternalBridgeManager({ defaultTimeoutMs: 1000 });
  m.registerAdapter({ id: 'bare', discover: () => ({ found: true }), connect: () => ({}), probe: () => ({ healthy: 'yes', transport: 'CONNECTED', target: 'CONNECTED' }), detach: () => ({ ok: false, error: 'busy' }) });
  await m.discover('bare'); await m.connect('bare'); const p = await m.probe('bare');
  assert.notEqual(p.state, 'READY'); assert.equal(p.healthy, false); assert.equal((await m.attach('bare')).ok, false);
  m.registerAdapter({ id: 'noattach', discover: () => ({ found: true }), connect: () => ({}), probe: () => ({ healthy: true, transport: 'CONNECTED', target: 'CONNECTED' }) });
  await m.discover('noattach'); await m.connect('noattach'); assert.equal((await m.probe('noattach')).state, 'READY');
  const at = await m.attach('noattach'); assert.deepEqual([at.ok, at.error, at.method], [false, 'METHOD_NOT_IMPLEMENTED', 'attach']);
  const dt = await m.detach('bare'); assert.equal(dt.ok, false); assert.equal(dt.externalSoftwareUntouched, false);
  assert.equal((await m.verify('bare', 'rcpt-none')).verified, false);
});

test('授权事前/事后分离：自报不晋升；PAUSE_HIGH_RISK 未执行动作不污染成功率', () => {
  let s = createAutonomyState('code'); for (let i = 0; i < 5; i += 1) s = recordCultivationStep(s, { action: `a${i}`, approvedByHuman: true, ok: true }).state;
  assert.equal(s.stage, 'SCOPED_AUTONOMY'); const before = JSON.stringify(s.recentResults);
  const paused = recordCultivationStep(s, { action: 'rm -rf', highRisk: true }); assert.equal(paused.autonomyDecision, 'PAUSE_HIGH_RISK'); assert.equal(JSON.stringify(paused.state.recentResults), before, '被拦未执行的动作不进 recentResults');
  assert.equal(decideActionProposal(createAutonomyState('x'), { action: 'write file', hasSnapshot: false }).decision, 'REQUIRE_SNAPSHOT_FIRST');
  let t = createAutonomyState('y'); const pr = decideActionProposal(t, { action: 'read', hasSnapshot: true });
  for (const o of [{}, { independentVerified: true }, { evidenceHash: 'abc' }, { independentVerified: false, evidenceHash: 'abc' }]) { const r = commitVerifiedOutcome(t, { proposalId: pr.proposalId, approvedByHuman: true, ...o }); assert.equal(r.counted, false); assert.equal(r.state.cultivations, 0); }
  for (let i = 0; i < 5; i += 1) { const q = decideActionProposal(t, { action: `read${i}`, hasSnapshot: true }); const r = commitVerifiedOutcome(t, { proposalId: q.proposalId, approvedByHuman: true, independentVerified: true, evidenceHash: sha(`e${i}`) }); assert.equal(r.counted, true); t = r.state; }
  assert.equal(t.stage, 'SCOPED_AUTONOMY');
});

test('可计算哲学闭环：反证推翻 H1 → decisionChanged 且 nextDecision 转向竞争假设；无 evidenceRef 的自报不算', () => {
  const first = runEpistemicLoop({ symptom: '页面白屏', currentDecision: { action: '修 CSS', dependsOn: 'H1' }, observations: [{ hypothesisId: 'H1', supports: true, evidenceRef: 'dom.txt#3' }] });
  assert.ok(first.hypotheses.length >= 3); assert.equal(first.decisionChanged, false); assert.deepEqual(first.supported, ['H1']); assert.ok(first.discriminatingProbe);
  const second = runEpistemicLoop({ symptom: '页面白屏', currentDecision: { action: '修 CSS', dependsOn: 'H1' }, observations: [{ hypothesisId: 'H1', supports: true, evidenceRef: 'dom.txt#3' }, { hypothesisId: 'H1', supports: false, evidenceRef: 'net.har#9' }, { hypothesisId: 'H2', supports: true, evidenceRef: 'db.log#1' }] });
  assert.ok(second.falsified.includes('H1')); assert.equal(second.decisionChanged, true); assert.equal(second.nextDecision.dependsOn, 'H2'); assert.ok(second.revisionReason.includes('net.har#9')); assert.notEqual(second.nextDecision.action, '修 CSS');
  const fake = runEpistemicLoop({ symptom: 'x', currentDecision: { action: 'a', dependsOn: 'H1' }, observations: [{ hypothesisId: 'H1', supports: false }] });
  assert.equal(fake.decisionChanged, false); assert.equal(fake.ignoredObservations.length, 1);
  const pol = compilePersonaPolicy({ priorities: ['诚实'], unacceptableConsequences: ['丢数据'], takeoverTriggers: ['生产库'] }); assert.equal(pol.directCommandOverridesAll, true); assert.equal(pol.version, compilePersonaPolicy({ priorities: ['诚实'], unacceptableConsequences: ['丢数据'], takeoverTriggers: ['生产库'] }).version);
  assert.equal(runEpistemicLoop({ symptom: '生产库 异常', personaPolicy: pol }).nextDecision.requiresHumanTakeover, true);
  const atlas = fs.readFileSync(path.join(ROOT, 'core/human_thinking_atlas.mjs'), 'utf8'); assert.ok(atlas.split(/\r?\n/).length <= 420); assert.ok(atlas.split(/\r?\n/).every((l) => l.length <= 140)); assert.ok(!/^\s*import\s/m.test(atlas));
  const exo = path.join('D:\\newtype_exoskeleton', 'thinking_atlas.mjs'); if (fs.existsSync(exo)) assert.equal(fs.readFileSync(exo, 'utf8'), atlas, '外骨骼副本必须同步');
});

test('烂摊子硬伤：globalWeight∈[0,1]；思维阻塞标 blockedByThinking；扫描失败标 UNKNOWN 不标 STABLE', () => {
  const r = partitionMessIntoSectors({ rootDir: ROOT, messyText: '502 超时。UI 白屏。JSON 损坏', focusFiles: ['cage-app/proxy.mjs', 'core/safe_io.mjs'] });
  for (const s of r.sectors) assert.ok(s.globalWeight >= 0 && s.globalWeight <= 1, `${s.id} ${s.globalWeight}`);
  const a = analyzeSingleSector({ rootDir: ROOT, sectorId: r.sectors[0].id }); assert.equal(a.ok, true);
  if (a.localSituation.thinkingVerdict === 'BLOCKED_NEED_EXPANSION') { assert.equal(a.blockedByThinking, true); assert.ok(a.actionChecklist.slice(0, 2).every((x) => x.blockedByThinking === true && /证据|范围/.test(x.action))); assert.ok(a.actionChecklist.slice(2).every((x) => x.deferredUntilThinkingResolved === true)); }
  else assert.equal(a.blockedByThinking, false);
  const bad = partitionMessIntoSectors({ rootDir: path.join(os.tmpdir(), '__no_such_root_xyz__') });
  assert.ok(bad.sectors.every((s) => s.healthStatus !== 'STABLE'), '扫描失败不得标 STABLE');
  const src = fs.readFileSync(path.join(ROOT, 'cage-app/mess_to_clarity_engine.mjs'), 'utf8'); assert.equal(src.includes(".split('\\n')"), false);
});
