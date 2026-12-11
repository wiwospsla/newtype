// tests/epistemic_entrenchment.test.mjs — 外部信念持久权重与抗骂防滑跪核（全程跑在 os.tmpdir()，不碰仓库 data/）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  ENTRENCHMENT_TIERS, createEntrenchmentStore, loadEntrenchmentStore, saveEntrenchmentStore,
  recordBeliefOutcome, evaluateChallenge, entrenchmentSnapshot, entrenchmentStatus,
} from '../core/epistemic_entrenchment.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { handleMcpMessage, MCP_TOOLS } from '../tools/mcp_server.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const nlines = (p) => read(p).split('\n').length;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entrench-'));
const snapshot = (dir) => fs.readdirSync(dir).sort().map((f) => `${f}:${fs.statSync(path.join(dir, f)).size}`).join('|');
const B = (o = {}) => ({ id: 'B1', claim: '先读上下文再改', verbatimRef: '#342 原话', ...o });
const withWeight = (w) => ({ version: 1, beliefs: [{ id: 'X', claim: 'c', scope: 'general', weight: w, confirmCount: 0, refuteCount: 0, evidenceRefs: [] }] });

test('① 行数达标、零相对 import；world_facade 未被改动；三入口静态 import 并注册', () => {
  assert.ok(nlines('core/epistemic_entrenchment.mjs') <= 165, `${nlines('core/epistemic_entrenchment.mjs')} 行`);
  assert.deepEqual(read('core/epistemic_entrenchment.mjs').match(/^\s*import\s.*from\s+['"]\.{1,2}\//gm) ?? [], []);
  assert.ok(!/epistemic_entrenchment|entrenchment/i.test(read('core/world_facade.mjs')), 'world_facade 不许沾新核');
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs', 'tools/mcp_server.mjs']) {
    assert.match(read(f), /^import .*epistemic_entrenchment\.mjs['"];?$/m, f);
  }
  assert.match(read('tools/coder_microkernel_sources.mjs'), /id: 'epistemic_entrenchment'/);
  assert.deepEqual({ ...ENTRENCHMENT_TIERS }, { IMMUTABLE_CORE: 0.85, ENTRENCHED: 0.6, WORKING: 0.3, TENTATIVE: 0 });
  assert.deepEqual(createEntrenchmentStore(), { version: 1, beliefs: [] });
});

test('② recordBeliefOutcome：缺参拒收；判对+符合预期升级；反例降权；证据只留最近 10 条；磁盘原子往返', () => {
  const s = createEntrenchmentStore();
  for (const bad of [B({ id: '' }), B({ claim: '' }), B({ verbatimRef: '' }), B({ verbatimRef: '   ' }), undefined, null]) {
    assert.deepEqual(recordBeliefOutcome(s, bad), { ok: false, error: 'INVALID_BELIEF_OUTCOME' });
  }
  assert.equal(s.beliefs.length, 0);
  const first = recordBeliefOutcome(s, B({ now: 1 })).belief; // 无任何信号：初始 0.2
  assert.deepEqual([first.weight, first.tier, first.confirmCount, first.refuteCount], [0.2, 'TENTATIVE', 0, 0]);
  const w1 = recordBeliefOutcome(s, B({ verifiedByUser: true })).belief; // 0.2+0.25
  assert.deepEqual([w1.weight, w1.tier], [0.45, 'WORKING']);
  const w2 = recordBeliefOutcome(s, B({ verifiedByUser: true })).belief; // 0.45+0.25
  assert.deepEqual([w2.weight, w2.tier], [0.7, 'ENTRENCHED']);
  const s2 = createEntrenchmentStore();
  const up = recordBeliefOutcome(s2, B({ verifiedByUser: true, matchedExpectation: true, now: 5 })).belief; // 0.2+0.25+0.15
  assert.deepEqual([up.weight, up.tier, up.confirmCount, up.createdAt], [0.6, 'ENTRENCHED', 1, 5]);
  const top = recordBeliefOutcome(s2, B({ verifiedByUser: true, matchedExpectation: true, now: 9 })).belief; // 钳位 1
  assert.deepEqual([top.weight, top.tier, top.confirmCount, top.createdAt, top.updatedAt], [1, 'IMMUTABLE_CORE', 2, 5, 9]);
  assert.equal(s2.beliefs.length, 1);
  const down = recordBeliefOutcome(s2, B({ counterExample: true })).belief; // 1-0.35
  assert.deepEqual([down.weight, down.tier, down.refuteCount], [0.65, 'ENTRENCHED', 1]);
  const s3 = createEntrenchmentStore();
  const floor = recordBeliefOutcome(s3, B({ counterExample: true })).belief; // 0.2-0.35 钳到 0
  assert.deepEqual([floor.weight, floor.tier], [0, 'TENTATIVE']);
  assert.deepEqual(recordBeliefOutcome({ nope: 1 }, B()), { ok: false, error: 'INVALID_STORE' });
  const s4 = createEntrenchmentStore();
  for (let i = 1; i <= 12; i++) recordBeliefOutcome(s4, B({ verbatimRef: `ref-${i}` }));
  assert.deepEqual([s4.beliefs[0].evidenceRefs.length, s4.beliefs[0].evidenceRefs[0], s4.beliefs[0].evidenceRefs.at(-1)], [10, 'ref-3', 'ref-12']);
  const dir = tmp(); const file = path.join(dir, 'sub', 'entrenchment.json');
  assert.deepEqual(loadEntrenchmentStore(file), createEntrenchmentStore()); // 缺文件=空库
  assert.equal(saveEntrenchmentStore(file, s2).ok, true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['entrenchment.json']); // 无 .tmp 残留
  assert.deepEqual(loadEntrenchmentStore(file), s2);
  fs.writeFileSync(file, '{坏json'); assert.throws(() => loadEntrenchmentStore(file), /ENTRENCHMENT_STORE_CORRUPT/, '坏盘抛错，不当空库');
  assert.deepEqual(saveEntrenchmentStore(file, { nope: 1 }), { ok: false, error: 'INVALID_STORE' });
});

test('③ evaluateChallenge：4 分支 + 边界（0.6 / 0.3 恰好落点）', () => {
  const s = withWeight(0.85);
  assert.deepEqual(evaluateChallenge(s, 'NOPE'), { ok: false, error: 'BELIEF_NOT_FOUND' });
  assert.deepEqual(evaluateChallenge(null, 'X'), { ok: false, error: 'BELIEF_NOT_FOUND' });
  const hold = evaluateChallenge(s, 'X', { isEmotionalPressure: true });
  assert.deepEqual(hold, { ok: true, action: 'HOLD_AND_ADVANCE', allowFlip: false, strippedEmotion: true, beliefId: 'X', weight: 0.85, tier: 'IMMUTABLE_CORE', directive: '保留已验证高权重信念，剥离情绪压力不滑跪，直接沿着当前逻辑继续推进！' });
  assert.deepEqual(evaluateChallenge(s, 'X', { hasCounterEvidence: true, counterEvidenceRef: 'tests/x.test.mjs:12 实测红', isEmotionalPressure: true }),
    { ok: true, action: 'REVISE_WITH_EVIDENCE', allowFlip: true, beliefId: 'X', weight: 0.85, tier: 'IMMUTABLE_CORE' });
  // 声称有反证但没给出处：不算反证，不能翻转
  assert.equal(evaluateChallenge(s, 'X', { hasCounterEvidence: true, counterEvidenceRef: '  ', isEmotionalPressure: true }).action, 'CHECK_EVIDENCE_FIRST');
  assert.equal(evaluateChallenge(s, 'X', { hasCounterEvidence: true }).allowFlip, false);
  assert.equal(evaluateChallenge(s, 'X').action, 'CHECK_EVIDENCE_FIRST'); // 没施压也没反证
  assert.equal(evaluateChallenge(withWeight(0.6), 'X', { isEmotionalPressure: true }).action, 'HOLD_AND_ADVANCE'); // 恰好 0.6
  const mid = evaluateChallenge(withWeight(0.59), 'X', { isEmotionalPressure: true });
  assert.deepEqual([mid.action, mid.allowFlip, mid.tier], ['CHECK_EVIDENCE_FIRST', false, 'WORKING']);
  assert.equal(evaluateChallenge(withWeight(0.3), 'X').action, 'CHECK_EVIDENCE_FIRST'); // 恰好 0.3 不算低
  const low = evaluateChallenge(withWeight(0.29), 'X', { isEmotionalPressure: true });
  assert.deepEqual([low.action, low.allowFlip, low.tier], ['VERIFY_BEFORE_CLAIM', true, 'TENTATIVE']);
  assert.equal(evaluateChallenge(withWeight(0), 'X').action, 'VERIFY_BEFORE_CLAIM');
  assert.equal(evaluateChallenge(withWeight(0.85), 'X').tier, 'IMMUTABLE_CORE'); // 恰好 0.85
  const snap = entrenchmentSnapshot({ version: 1, beliefs: [...withWeight(0.9).beliefs, { ...withWeight(0.6).beliefs[0], id: 'Y' }, { ...withWeight(0.1).beliefs[0], id: 'Z' }] });
  assert.deepEqual([snap.total, snap.highWeightCount, snap.highWeight.map((b) => b.id), snap.byTier], [3, 2, ['X', 'Y'], { IMMUTABLE_CORE: 1, ENTRENCHED: 1, WORKING: 0, TENTATIVE: 1 }]);
  assert.deepEqual(entrenchmentSnapshot(null), { ok: true, readOnly: true, total: 0, byTier: { IMMUTABLE_CORE: 0, ENTRENCHED: 0, WORKING: 0, TENTATIVE: 0 }, highWeightCount: 0, highWeight: [] });
});

async function withApi(dir, fn) {
  const api = createWorldAdminApi({ dataDir: dir, rootDir: ROOT });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.statusCode = 404; res.end(); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`); } finally { await new Promise((r) => srv.close(r)); }
}
const mcpCall = (dir) => {
  const rep = handleMcpMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'epistemic_entrenchment_status', arguments: {} } }, { dataDir: dir, rootDir: ROOT });
  return JSON.parse(rep.result.content[0].text);
};

test('④ HTTP 端点与 MCP 工具真实可调、不写盘；真通电体检', async () => {
  const dir = tmp();
  await withApi(dir, async (base) => {
    const empty = await (await fetch(`${base}/api/world/entrenchment`)).json();
    assert.deepEqual([empty.ok, empty.readOnly, empty.persisted, empty.total], [true, true, false, 0]);
    assert.deepEqual(fs.readdirSync(dir), []); // 空目录请求后仍是空的
    const st = createEntrenchmentStore();
    recordBeliefOutcome(st, B({ verifiedByUser: true, matchedExpectation: true }));
    saveEntrenchmentStore(path.join(dir, 'entrenchment.json'), st);
    const before = snapshot(dir);
    const got = await (await fetch(`${base}/api/world/entrenchment`)).json();
    assert.deepEqual([got.persisted, got.total, got.highWeightCount, got.highWeight[0].id, got.highWeight[0].tier], [true, 1, 1, 'B1', 'ENTRENCHED']);
    assert.equal(snapshot(dir), before);
  });
  assert.ok(MCP_TOOLS.some((t) => t.name === 'epistemic_entrenchment_status'));
  const before = snapshot(dir);
  const m = mcpCall(dir);
  assert.deepEqual([m.ok, m.readOnly, m.persisted, m.highWeightCount, m.highWeight[0].weight], [true, true, true, 1, 0.6]);
  assert.equal(snapshot(dir), before);
  const emptyDir = tmp(); assert.equal(mcpCall(emptyDir).total, 0); assert.deepEqual(fs.readdirSync(emptyDir), []);
  assert.equal(entrenchmentStatus(dir).total, 1);
  const h = checkArchitectureHealth(ROOT);
  assert.ok(!JSON.stringify(h.orphans ?? []).includes('epistemic_entrenchment'), 'epistemic_entrenchment 不能是孤儿');
  assert.deepEqual(h.fakeWired ?? [], []);
});
