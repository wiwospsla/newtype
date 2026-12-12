// tests/regression/stage2_unified_fact_space.test.mjs — 阶段 2「立体计算空间统一」4 条反假绿硬验收（全部使用真实临时仓库，不预填结果）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createComputeSpaceHub } from '../../cage-app/compute_space_hub.mjs';

const P = (f) => `repo:cage-app/${f}`;
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** 真实 import 图：A→B→C→A（环）、D→B；可选 E→GONE（缺失依赖）与无关 Z。 */
function repo({ withGone = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage2-fact-'));
  fs.mkdirSync(path.join(root, 'cage-app'));
  const w = (f, body) => fs.writeFileSync(path.join(root, 'cage-app', f), body);
  w('A.mjs', "import './B.mjs';\nexport const a = 1;\n"); w('B.mjs', "import './C.mjs';\nexport const b = 2;\n"); w('C.mjs', "import './A.mjs';\nexport const c = 3;\n");
  w('D.mjs', "import './B.mjs';\nexport const d = 4;\n"); w('Z.mjs', 'export const z = 5;\n');
  if (withGone) w('E.mjs', "import './GONE.mjs';\nexport const e = 6;\n");
  return { root, w };
}
const dump = (root) => { const out = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out[path.relative(root, f)] = fs.readFileSync(f, 'utf8'); } }; walk(root); return out; };

test('断言① 真实图谱：从 B 进入，有向上下游/路径/环路精确，缺失节点不回退模板图', () => {
  const { root } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root });
  assert.equal(fsp.currentRevision, 1); assert.equal(fsp.current.revision, 1); assert.ok(Object.isFrozen(fsp.current));
  const r = hub.projectNode(fsp, 'B.mjs');
  assert.equal(r.nodeId, P('B.mjs')); assert.equal(r.evidenceState, 'VERIFIED'); assert.equal(r.namespace, 'repo');
  assert.deepEqual(r.upstream, [P('A.mjs'), P('C.mjs'), P('D.mjs')]); assert.deepEqual(r.downstream, [P('A.mjs'), P('C.mjs')]);
  assert.deepEqual(r.impactPaths, [[P('B.mjs'), P('C.mjs'), P('A.mjs')]]); assert.equal(r.hasCycle, true); assert.deepEqual(r.lateral, []);
  for (const list of [r.upstream, r.downstream]) { assert.equal(new Set(list).size, list.length); assert.ok(!list.includes(P('B.mjs'))); }
  assert.deepEqual(Object.keys(r.coordinates).sort(), ['evidenceState', 'layer', 'namespace', 'nodeId', 'observedAt', 'perspective', 'revision', 'role']);
  assert.equal(hub.projectNode(fsp, 'repo:cage-app/B.mjs').nodeId, P('B.mjs'));
  const none = hub.projectNode(fsp, 'NO_SUCH.mjs'); assert.equal(none.evidenceState, 'MISSING'); assert.equal(none.projectionId, null); assert.deepEqual(none.upstream.concat(none.downstream, none.impactPaths), []);
  assert.equal(hub.projectNode(fsp, 'plan:game:combat').evidenceState, 'MISSING');
  const z = hub.projectNode(fsp, 'Z.mjs'); assert.deepEqual(z.upstream.concat(z.downstream), []); assert.equal(z.hasCycle, false);
});

test('断言② 真实证据：回执 SHA-256 与独立读盘一致；篡改/错绑/过期/旧版本回执一律拒用', () => {
  const { root } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root }); const now = Date.now();
  const rc = fsp.current.receipts.find((x) => x.nodeId === P('B.mjs'));
  assert.equal(rc.digest.length, 64); assert.equal(rc.digest, sha256File(path.join(root, 'cage-app', 'B.mjs'))); assert.equal(rc.verifiedByHost, true); assert.equal(rc.revision, 1);
  const ok = hub.projectNode(fsp, 'B.mjs', { nowMs: now, verifyReceipt: rc }); assert.equal(ok.receiptRejected, false); assert.equal(ok.evidenceState, 'VERIFIED');
  const cases = { DIGEST_MISMATCH: { ...rc, digest: '0'.repeat(64) }, NODE_BINDING_MISMATCH: { ...rc, nodeId: P('A.mjs') }, RECEIPT_EXPIRED: { ...rc, observedAt: now - 3600000 }, REVISION_MISMATCH: { ...rc, revision: 0 } };
  for (const [why, bad] of Object.entries(cases)) { const r = hub.projectNode(fsp, 'B.mjs', { nowMs: now, verifyReceipt: bad }); assert.equal(r.receiptRejected, true, why); assert.equal(r.rejectReason, why); assert.ok(['STALE', 'UNKNOWN'].includes(r.evidenceState), why); assert.notEqual(r.evidenceState, 'VERIFIED'); }
  fs.appendFileSync(path.join(root, 'cage-app', 'B.mjs'), '// 磁盘被改\n'); // 磁盘变了，旧摘要不能再冒充
  assert.equal(hub.projectNode(fsp, 'B.mjs', { nowMs: now, verifyReceipt: rc }).rejectReason, 'DIGEST_MISMATCH');
});

test('断言③ 真实盲区：缺失依赖 / 预算未读 / 越界 / 过期 都不会被报成正常', () => {
  const { root } = repo({ withGone: true }); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root }); const now = Date.now();
  assert.ok(fsp.current.gaps.some((g) => g.code === 'MISSING_DEPENDENCY' && g.nodeId === P('E.mjs')));
  const gone = hub.projectNode(fsp, 'GONE.mjs'); assert.equal(gone.evidenceState, 'MISSING'); assert.equal(gone.reason, 'MISSING_DEPENDENCY'); assert.deepEqual(gone.upstream, [P('E.mjs')]);
  const tiny = hub.openFactSpace({ rootDir: root, tokenBudget: 1 }); assert.equal(tiny.current.budgetExhausted, true); assert.equal(tiny.current.receipts.length, 0);
  assert.ok(tiny.current.gaps.some((g) => g.code === 'UNREAD' && g.nodeId === P('B.mjs')));
  const unread = hub.projectNode(tiny, 'B.mjs'); assert.equal(unread.evidenceState, 'UNREAD'); assert.equal(unread.coordinates.evidenceState, 'UNREAD');
  const oob = hub.projectNode(fsp, 'B.mjs', { nowMs: now, boundary: { id: 'only_docs', requiredTags: ['kind:rule_doc'] } }); assert.equal(oob.evidenceState, 'OUT_OF_BOUNDARY'); assert.equal(oob.boundary.zone, 'OUT_OF_DOMAIN');
  const stale = hub.projectNode(fsp, 'B.mjs', { nowMs: now + 3600000 }); assert.equal(stale.evidenceState, 'STALE');
  const ok = hub.projectNode(fsp, 'B.mjs', { nowMs: now }); assert.equal(ok.evidenceState, 'VERIFIED');
  for (const r of [gone, unread, oob, stale]) assert.notEqual(r.evidenceState, 'VERIFIED');
  assert.deepEqual([gone, unread, oob, stale].map((r) => r.evidenceState), ['MISSING', 'UNREAD', 'OUT_OF_BOUNDARY', 'STALE']);
});

test('断言④ 真实联动：改 C 并增删边后，只有依赖它的投影失效重算，无关 Z 保持稳定，仓库零额外写入', async () => {
  const { root, w } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root });
  const pb = hub.projectNode(fsp, 'B.mjs'); const pz = hub.projectNode(fsp, 'Z.mjs'); const oldRc = fsp.current.receipts.find((x) => x.nodeId === P('B.mjs'));
  w('C.mjs', "import './D.mjs';\nexport const c = 'changed';\n"); // 删 C→A，增 C→D，内容变化
  await new Promise((r) => setTimeout(r, 10200)); // topology_fiber 的扫描缓存 TTL 为 10s，等过期才会重扫真实磁盘
  const before = dump(root); const rf = hub.refreshFactSpace(fsp);
  assert.equal(rf.ok, true); assert.equal(rf.newRevision, rf.prevRevision + 1); assert.equal(fsp.currentRevision, 2); assert.equal(fsp.history.length, 2); assert.equal(rf.scanStale, false);
  assert.deepEqual(rf.changedNodes, [P('C.mjs')]); assert.deepEqual(rf.addedNodes, []); assert.deepEqual(rf.removedNodes, []);
  assert.deepEqual(rf.changedEdges.map((e) => `${e.change}:${e.from}>${e.to}`).sort(), [`added:${P('C.mjs')}>${P('D.mjs')}`, `removed:${P('C.mjs')}>${P('A.mjs')}`]);
  assert.ok(rf.invalidatedIds.includes(pb.projectionId)); assert.ok(rf.recomputedIds.includes(pb.projectionId)); assert.ok(!rf.recomputedIds.includes(pz.projectionId)); assert.deepEqual(rf.stableIds, [pz.projectionId]);
  const rb = fsp.projections.find((p) => p.id === pb.projectionId); assert.equal(rb.revision, 2); assert.deepEqual([...rb.result.downstream].sort(), [P('C.mjs'), P('D.mjs')].sort()); assert.ok(!rb.result.downstream.includes(P('A.mjs')));
  assert.equal(fsp.projections.find((p) => p.id === pz.projectionId).revision, 1);
  assert.equal(hub.projectNode(fsp, 'B.mjs', { verifyReceipt: oldRc }).rejectReason, 'REVISION_MISMATCH');
  const rcC = fsp.current.receipts.find((x) => x.nodeId === P('C.mjs')); assert.equal(rcC.digest, sha256File(path.join(root, 'cage-app', 'C.mjs')));
  assert.deepEqual(dump(root), before, '刷新全过程不得写入仓库任何文件');
});

test('断言⑤ P0-1 缓存有效期内改文件：不等 10s 立刻感知，旧拓扑不得标 VERIFIED；对照：未改则可信', () => {
  const { root, w } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root });
  assert.equal(fsp.current.topologyTrusted, true); const pb = hub.projectNode(fsp, 'B.mjs'); assert.equal(pb.evidenceState, 'VERIFIED'); assert.equal(pb.topologyStale, false);
  const calm = hub.refreshFactSpace(fsp); assert.equal(calm.scanStale, false); assert.equal(fsp.current.topologyTrusted, true); // 对照：没改文件
  w('C.mjs', "import './D.mjs';\nexport const c = 'changed';\n"); // 立刻改，扫描缓存（10s）仍是旧图
  const rf = hub.refreshFactSpace(fsp);
  assert.equal(rf.scanStale, true); assert.equal(fsp.current.topologyTrusted, false); assert.deepEqual(rf.changedNodes, [P('C.mjs')]);
  assert.deepEqual(rf.changedEdges.map((e) => `${e.change}:${e.from}>${e.to}`).sort(), [`added:${P('C.mjs')}>${P('D.mjs')}`, `removed:${P('C.mjs')}>${P('A.mjs')}`]);
  const rb = fsp.projections.find((p) => p.id === pb.projectionId); assert.deepEqual([...rb.result.downstream].sort(), [P('C.mjs'), P('D.mjs')].sort());
  assert.equal(rb.result.topologyStale, true); assert.equal(rb.result.evidenceState, 'STALE'); assert.notEqual(hub.projectNode(fsp, 'B.mjs').evidenceState, 'VERIFIED');
});

test('断言⑥ P0-2 预算缩减 READ→UNREAD 与恢复 UNREAD→READ：已有投影同步失效重算', () => {
  const { root } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root });
  const pb = hub.projectNode(fsp, 'B.mjs'); assert.equal(pb.evidenceState, 'VERIFIED');
  const shrink = hub.refreshFactSpace(fsp, { tokenBudget: 1 });
  assert.ok(shrink.changedNodes.includes(P('B.mjs'))); assert.ok(shrink.invalidatedIds.includes(pb.projectionId));
  assert.equal(fsp.projections.find((p) => p.id === pb.projectionId).result.evidenceState, 'UNREAD');
  const back = hub.refreshFactSpace(fsp, { tokenBudget: 6000 });
  assert.ok(back.changedNodes.includes(P('B.mjs'))); assert.ok(back.invalidatedIds.includes(pb.projectionId));
  assert.equal(fsp.projections.find((p) => p.id === pb.projectionId).result.evidenceState, 'VERIFIED');
  const same = hub.refreshFactSpace(fsp, { tokenBudget: 6000 }); assert.deepEqual(same.changedNodes, []); assert.deepEqual(same.invalidatedIds, []); // 对照：状态没变则不失效
});

test('断言⑦ P0-3 连续多次刷新累计超过 TTL：文件未改，投影自身证据过期也必须重算；TTL 内保持稳定', () => {
  const { root } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const T = Date.now(); const fsp = hub.openFactSpace({ rootDir: root, nowMs: T });
  const pz = hub.projectNode(fsp, 'Z.mjs', { nowMs: T }); assert.equal(pz.evidenceState, 'VERIFIED');
  const r1 = hub.refreshFactSpace(fsp, { nowMs: T + 200000 }); assert.deepEqual(r1.invalidatedIds, []); assert.deepEqual(r1.stableIds, [pz.projectionId]); assert.equal(fsp.projections[0].revision, 1);
  const r2 = hub.refreshFactSpace(fsp, { nowMs: T + 400000 }); // 单次间隔 <TTL，但累计 400s > 300s
  assert.deepEqual(r2.changedNodes, []); assert.deepEqual(r2.expiredProjectionIds, [pz.projectionId]); assert.deepEqual(r2.invalidatedIds, [pz.projectionId]);
  const rz = fsp.projections.find((p) => p.id === pz.projectionId); assert.equal(rz.revision, 3); assert.equal(rz.observedAt, T + 400000); assert.equal(rz.result.evidenceState, 'VERIFIED');
});

test('断言⑧ P0-1B topologyTrusted 双向翻转：可信↔不可信时无关 Z 同步失效重算，不残留旧 VERIFIED/STALE；可信度不变则保持稳定', () => {
  const { root, w } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const fsp = hub.openFactSpace({ rootDir: root });
  assert.equal(fsp.current.topologyTrusted, true); const pz = hub.projectNode(fsp, 'Z.mjs'); assert.equal(pz.evidenceState, 'VERIFIED');
  const zRec = () => fsp.projections.find((p) => p.id === pz.projectionId); const origC = fs.readFileSync(path.join(root, 'cage-app', 'C.mjs'), 'utf8');
  // c) 可信度不变且无依赖变更：Z 稳定
  const calm = hub.refreshFactSpace(fsp); assert.equal(calm.trustFlipped, false); assert.deepEqual(calm.recomputedIds, []); assert.deepEqual(calm.stableIds, [pz.projectionId]); assert.equal(zRec().revision, 1);
  // a) 可信 -> 不可信：改 C（Z 与 C 无关），Z 必须重算且不得残留 VERIFIED
  w('C.mjs', "import './D.mjs';\nexport const c = 'changed';\n");
  const down = hub.refreshFactSpace(fsp); assert.equal(down.scanStale, true); assert.equal(fsp.current.topologyTrusted, false); assert.equal(down.trustFlipped, true);
  assert.ok(!down.changedNodes.includes(P('Z.mjs'))); assert.ok(down.recomputedIds.includes(pz.projectionId)); assert.ok(!down.stableIds.includes(pz.projectionId));
  assert.equal(zRec().revision, down.newRevision); assert.notEqual(zRec().result.evidenceState, 'VERIFIED'); assert.equal(zRec().result.evidenceState, 'STALE'); assert.equal(zRec().result.topologyStale, true);
  // c') 不可信持续不变：Z 不再重复重算
  const still = hub.refreshFactSpace(fsp); assert.equal(still.trustFlipped, false); assert.ok(!still.recomputedIds.includes(pz.projectionId)); assert.ok(still.stableIds.includes(pz.projectionId)); assert.equal(zRec().revision, down.newRevision);
  // b) 不可信 -> 可信：还原 C 使磁盘与扫描缓存一致，Z 自动恢复 VERIFIED
  fs.writeFileSync(path.join(root, 'cage-app', 'C.mjs'), origC);
  const up = hub.refreshFactSpace(fsp); assert.equal(up.scanStale, false); assert.equal(fsp.current.topologyTrusted, true); assert.equal(up.trustFlipped, true);
  assert.ok(up.recomputedIds.includes(pz.projectionId)); assert.equal(zRec().revision, up.newRevision); assert.equal(zRec().result.evidenceState, 'VERIFIED'); assert.equal(zRec().result.topologyStale, false);
});

test('断言⑨ P0-1C 自定义短边界 TTL(30s)：回执 TTL=300s 也必须按更严的 30s 到期重算；未到期稳定；无自定义 TTL 的无关投影不受影响', () => {
  const { root } = repo(); const hub = createComputeSpaceHub({ rootDir: root }); const T = Date.now(); const fsp = hub.openFactSpace({ rootDir: root, nowMs: T });
  const short = { id: 'short_ttl', freshnessTtlMs: 30000 };
  const pz = hub.projectNode(fsp, 'Z.mjs', { nowMs: T, boundary: short }); const pb = hub.projectNode(fsp, 'B.mjs', { nowMs: T });
  assert.equal(pz.evidenceState, 'VERIFIED'); assert.equal(pb.evidenceState, 'VERIFIED'); assert.equal(fsp.current.receipts.find((r) => r.nodeId === P('Z.mjs')).maxAgeMs, 300000);
  const rec = (p) => fsp.projections.find((x) => x.id === p.projectionId);
  // 第 10s：未到期，两者都稳定，且无 expiredProjectionIds
  const r10 = hub.refreshFactSpace(fsp, { nowMs: T + 10000 }); assert.deepEqual(r10.expiredProjectionIds, []); assert.deepEqual(r10.recomputedIds, []); assert.deepEqual([...r10.stableIds].sort(), [pz.projectionId, pb.projectionId].sort()); assert.equal(rec(pz).revision, 1);
  // 第 31s：文件与拓扑均未变，短 TTL 投影必须到期重算；无自定义 TTL 的 B 保持稳定
  const r31 = hub.refreshFactSpace(fsp, { nowMs: T + 31000 }); assert.deepEqual(r31.changedNodes, []); assert.equal(r31.trustFlipped, false);
  assert.deepEqual(r31.expiredProjectionIds, [pz.projectionId]); assert.deepEqual(r31.recomputedIds, [pz.projectionId]); assert.deepEqual(r31.stableIds, [pb.projectionId]);
  assert.equal(rec(pz).revision, r31.newRevision); assert.equal(rec(pb).revision, 1); assert.equal(rec(pb).result.evidenceState, 'VERIFIED');
});
