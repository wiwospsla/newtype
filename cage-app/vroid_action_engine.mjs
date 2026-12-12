// cage-app/vroid_action_engine.mjs — VRoid/VRM 动作控制器：经 external_bridge_engine 真实拉起 tools/vroid_bridge_adapter.mjs 子进程。
// 每个写动作后都由本模块独立 fs 读盘对账（不信适配器自报）。nativeVroidGuiEdit 诚实标 UNAVAILABLE。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomic } from '../core/safe_io.mjs';
import { createExternalBridgeManager } from './external_bridge_engine.mjs';

const ADAPTER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'vroid_bridge_adapter.mjs');
const ID = 'vroid_stdio'; export const VROID_ACTIONS = Object.freeze(['open', 'snapshot', 'setParameter', 'setLayer', 'exportVRM', 'restore', 'inspect', 'detach', 'undo', 'applyNaturalCommand', 'importVRM']);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readSha = (p) => { try { return sha(fs.readFileSync(p)); } catch { return null; } };

export function createVroidController({ dataDir, timeoutMs = 10000 } = {}) {
  const root = path.join(path.resolve(dataDir ?? '.'), 'vroid'); const file = path.join(root, 'model.vrm'); const bridgeDir = path.join(root, 'bridge');
  const m = createExternalBridgeManager({ dataDir: bridgeDir, defaultTimeoutMs: timeoutMs });
  const reg = m.attachStdioProcessAdapter(ID, { command: process.execPath, args: [ADAPTER, '--file', file, '--workdir', root], timeoutMs });
  let chain = Promise.resolve(); const stateOf = () => m.listBridges().bridges.find((x) => x.id === ID);
  const readManifest = () => { try { return JSON.parse(fs.readFileSync(`${file}.manifest.json`, 'utf8')); } catch { return null; } };
  const pipeline = () => { const e = stateOf()?.evidence; return e?.transport === 'CONNECTED' && e?.target === 'CONNECTED' && readSha(file) !== null ? 'VERIFIED' : 'UNVERIFIED'; };
  const evidence = () => { const b = stateOf(); return { transport: b?.evidence?.transport, target: b?.evidence?.target, capabilities: b?.evidence?.capabilities ?? {}, nativeVroidGuiEdit: b?.evidence?.capabilities?.nativeVroidGuiEdit ?? 'UNAVAILABLE', vrmModelPipeline: pipeline() }; };
  async function ensureAttached() {
    let st = stateOf()?.state;
    if (st === 'ISOLATED') await m.detach(ID), st = stateOf()?.state;
    if (st === 'DISCONNECTED') { const r = await m.discover(ID); if (!r.ok) return r; st = 'DISCOVERED'; }
    if (st === 'DISCOVERED') { const r = await m.connect(ID); if (!r.ok) return r; st = 'HANDSHAKING'; }
    if (['HANDSHAKING', 'READY', 'DEGRADED'].includes(st)) { const r = await m.probe(ID); if (!r.ok || !r.healthy) return { ok: false, error: 'PROBE_UNHEALTHY', detail: r }; st = 'READY'; }
    if (st === 'READY') { const r = await m.attach(ID); if (!r.ok) return r; }
    return { ok: true };
  }
  /** 执行 + 独立读盘对账。observer 只用本模块的 fs 读盘，不经过适配器。 */
  async function act(action, check) {
    const r = await m.execute(ID, action); if (!r.ok) return r;
    const v = await m.reconcile(ID, r.receiptId, () => check(r.result)); const res = r.result ?? {};
    return { ok: v.verified === true, error: v.verified ? undefined : 'INDEPENDENT_VERIFY_FAILED', receiptId: r.receiptId, verified: v.verified, evidenceKind: v.evidenceKind, result: res };
  }
  const view = (extra) => ({ ...extra, bridgeState: stateOf()?.state, evidence: evidence(), file, independentSha256: readSha(file), working: readManifest(), nativeVroidGuiEdit: 'UNAVAILABLE', vrmModelPipeline: pipeline() });
  const undoFile = path.join(root, 'undo_history.json'); const UNDO_MAX = 50;
  const readUndo = () => { if (!fs.existsSync(undoFile)) return { stack: [] }; try { const j = JSON.parse(fs.readFileSync(undoFile, 'utf8')); return Array.isArray(j?.stack) ? j : null; } catch { return null; } }; // null = 损坏：绝不静默覆写
  const WRITES = ['setParameter', 'setLayer', 'exportVRM', 'importVRM', 'applyNaturalCommand'];
  const COLORS = { 蓝: '#2f6fd6', 红: '#c0392b', 绿: '#2e8b57', 黑: '#222222', 白: '#f2f2f2', 黄: '#e0b814', 金: '#d4a017' };
  /** 人话 → 事务步骤。只认明确支持的说法；认不出返回空数组，由调用方诚实拒绝。 */
  function parseNatural(text) {
    const t = String(text ?? ''); const steps = []; const up = /高一点|变高|高些|再高|长高/.test(t); const down = /矮一点|变矮|矮些|再矮/.test(t); if (up && down) return { conflict: true, steps };
    if (up || down) steps.push({ action: 'setParameter', delta: up ? 0.1 : -0.1 });
    const coat = /([蓝红绿黑白黄])色?外套/.exec(t); if (coat) steps.push({ action: 'setLayer', layer: 'base_coat', on: true, color: COLORS[coat[1]] });
    const trim = /([蓝红绿黑白黄金])色?点缀/.exec(t); if (trim) steps.push({ action: 'setLayer', layer: 'accent_trim', on: true, color: COLORS[trim[1]] });
    if (/导出/.test(t)) steps.push({ action: 'exportVRM' }); return { conflict: false, steps };
  }
  const SUPPORTED = ['高一点 / 矮一点', '蓝色外套（蓝/红/绿/黑/白/黄）', '红色点缀（蓝/红/绿/黑/白/黄/金）', '导出角色'];
  async function snapOnce() { const r = await m.snapshot(ID, {}); if (!r.ok) return { ok: false, error: 'AUTO_SNAPSHOT_FAILED', detail: r }; let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'bridge_snapshots', `${r.snapshotId}.json`), 'utf8')); } catch { rec = null; }
    const sha0 = rec?.payload?.vrmSha256 ?? null; return sha0 !== null && sha0 === readSha(file) ? { ok: true, snapshotId: r.snapshotId, sha256: sha0 } : { ok: false, error: 'AUTO_SNAPSHOT_UNVERIFIED' }; }
  async function restoreTo(id, action) { let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'bridge_snapshots', `${String(id).replace(/[^\w.-]/g, '')}.json`), 'utf8')); } catch { rec = null; }
    const want = rec?.payload?.vrmSha256 ?? null; const wantManifest = rec?.payload?.manifestSha256 ?? null; const before = readSha(file); const att = await ensureAttached(); const r = att.ok ? await m.rollback(ID, id) : att; const after = readSha(file); const manifestOk = wantManifest === null || readSha(`${file}.manifest.json`) === wantManifest;
    return { ok: r.ok === true && want !== null && after === want && manifestOk, action, snapshotId: id, sha256Before: before, sha256After: after, snapshotSha256: want, restoredExactly: want !== null && after === want && manifestOk, detail: r.ok ? undefined : r }; }
  async function writeOp(a, p) {
    if (a === 'importVRM') { const r = await act({ type: a, sourcePath: String(p.sourcePath ?? '') }, (res) => { const s = readSha(file); return { sha256: s, matches: s !== null && s === res?.sha256 }; }); return { ...r, action: a }; }
    if (a === 'setParameter') { const value = Number(p.value); const r = await act({ type: a, name: String(p.name ?? 'heightScale'), value }, () => { const w = readManifest(); return { matches: w?.parameters?.heightScale === value, sha256: readSha(`${file}.manifest.json`) }; }); return { ...r, action: a }; }
    if (a === 'setLayer') { const layer = String(p.layer ?? ''); const r = await act({ type: a, layer, on: typeof p.on === 'boolean' ? p.on : undefined, color: p.color }, () => { const L = readManifest()?.layers?.[layer]; return { matches: !!L && (typeof p.on !== 'boolean' || L.on === p.on) && (p.color === undefined || L.color === p.color), sha256: readSha(`${file}.manifest.json`) }; }); return { ...r, action: a }; }
    const before = readSha(file); const r = await act({ type: 'exportVRM' }, (res) => { const buf = fs.readFileSync(file); const s = sha(buf); return { sha256: s, matches: buf.subarray(0, 4).toString('latin1') === 'glTF' && s === res?.sha256 }; });
    return { ...r, action: 'exportVRM', sha256Before: before, sha256After: readSha(file), changed: before !== readSha(file) };
  }
  /** 写操作统一入口：先自动快照并把 snapshotId 持久化进撤销栈，再执行；失败则弹出该条（没改动就不占撤销位）。 */
  async function withAutoSnapshot(a, p) {
    const h = readUndo(); if (!h) return { ok: false, error: 'UNDO_HISTORY_CORRUPT', action: a };
    let steps = null; if (a === 'applyNaturalCommand') { const n = parseNatural(p.text ?? p.command ?? p.utterance); if (n.conflict) return { ok: false, action: a, error: 'CONFLICTING_INSTRUCTION', supported: SUPPORTED }; if (!n.steps.length) return { ok: false, action: a, error: 'UNRECOGNIZED_COMMAND', supported: SUPPORTED }; steps = n.steps; }
    const s = await snapOnce(); if (!s.ok) return { ...s, action: a };
    h.stack.push({ snapshotId: s.snapshotId, action: a, at: Date.now(), sha256: s.sha256 }); while (h.stack.length > UNDO_MAX) h.stack.shift(); writeJsonAtomic(undoFile, h);
    const drop = () => { const c = readUndo(); if (c) { c.stack = c.stack.filter((x) => x.snapshotId !== s.snapshotId); writeJsonAtomic(undoFile, c); } };
    if (!steps) { const r = await writeOp(a, p); if (!r.ok) drop(); return { ...r, autoSnapshotId: s.snapshotId, undoDepth: (readUndo()?.stack ?? []).length }; }
    const done = []; for (const st of steps) { let q = st;
      if (st.delta !== undefined) { const cur = Number(readManifest()?.parameters?.heightScale ?? 1); q = { action: 'setParameter', name: 'heightScale', value: Math.min(1.4, Math.max(0.7, Math.round((cur + st.delta) * 100) / 100)) }; }
      const r = await writeOp(q.action, q); if (!r.ok) { const back = await restoreTo(s.snapshotId, 'rollback'); drop(); return { ok: false, action: a, error: 'TRANSACTION_ROLLED_BACK', failedStep: q.action, stepError: r.error, rolledBack: back.restoredExactly, sha256After: back.sha256After, snapshotSha256: back.snapshotSha256, steps: done }; }
      done.push({ action: q.action, ok: true, value: q.value, layer: q.layer, color: q.color }); }
    return { ok: true, action: a, steps: done, autoSnapshotId: s.snapshotId, undoDepth: (readUndo()?.stack ?? []).length, sha256After: readSha(file) };
  }
  async function run(p) {
    const a = String(p?.action ?? ''); if (!VROID_ACTIONS.includes(a)) return { ok: false, error: 'UNKNOWN_ACTION', actions: VROID_ACTIONS, nativeVroidGuiEdit: 'UNAVAILABLE' };
    const top = p.snapshotId; const inner = p.params && typeof p.params === 'object' ? p.params.snapshotId : undefined; // 顶层与 params 内的 snapshotId 都认；两处都给且不同 → 400，绝不静默挑一个
    if (top !== undefined && inner !== undefined && String(top) !== String(inner)) return { ok: false, error: 'CONFLICTING_SNAPSHOT_ID', action: a };
    const sid = top ?? inner; const q = { ...(p.params && typeof p.params === 'object' ? p.params : {}), ...p, snapshotId: sid };
    if (!reg.ok && reg.error !== 'ADAPTER_ALREADY_REGISTERED') return { ok: false, error: reg.error };
    if (a === 'detach') return view(await m.detach(ID));
    const ready = await ensureAttached(); if (!ready.ok) return view(ready);
    if (a === 'open' || a === 'inspect') { const r = await act({ type: a }, () => { const s = readSha(file); return { sha256: s, matches: s !== null }; }); return view({ ...r, action: a, adapterState: r.result?.state }); }
    if (a === 'snapshot') { const r = await m.snapshot(ID, {}); if (!r.ok) return view(r); let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'bridge_snapshots', `${r.snapshotId}.json`), 'utf8')); } catch { rec = null; }
      const recorded = rec?.payload?.vrmSha256 ?? null; const now = readSha(file); return view({ ok: recorded !== null && recorded === now, action: a, snapshotId: r.snapshotId, snapshotSha256: recorded, independentMatchesSnapshot: recorded === now }); }
    if (a === 'restore') { if (!String(sid ?? '')) return view({ ok: false, error: 'SNAPSHOT_ID_REQUIRED', action: a }); return view(await restoreTo(String(sid), a)); }
    if (a === 'undo') { const h = readUndo(); if (!h) return view({ ok: false, error: 'UNDO_HISTORY_CORRUPT', action: a }); const t = h.stack[h.stack.length - 1]; if (!t) return view({ ok: false, error: 'NOTHING_TO_UNDO', action: a, undoDepth: 0 });
      const r = await restoreTo(t.snapshotId, a); if (r.ok) { h.stack.pop(); writeJsonAtomic(undoFile, h); } return view({ ...r, undoneSnapshotId: t.snapshotId, undoDepth: h.stack.length }); }
    const r = await withAutoSnapshot(a, q); return view(r);
  }
  /** 只读窥视：不拉起子进程，供汇报/首屏读状态。 */
  const peek = () => { const w = readManifest(); const h = readUndo(); return { file, exists: fs.existsSync(file), independentSha256: readSha(file), working: w, undoDepth: h ? h.stack.length : null, undoCorrupt: h === null, imported: !!w?.imported, nativeVroidGuiEdit: 'UNAVAILABLE' }; };
  const action = (p) => { const next = chain.then(() => run(p)); chain = next.catch(() => null); return next; }; // 串行化，避免 BRIDGE_BUSY
  return { action, peek, file, close: () => m.detach(ID) };
}
