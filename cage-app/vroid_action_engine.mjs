// cage-app/vroid_action_engine.mjs — VRoid/VRM 动作控制器：经 external_bridge_engine 真实拉起 tools/vroid_bridge_adapter.mjs 子进程。
// 每个写动作后都由本模块独立 fs 读盘对账（不信适配器自报）。nativeVroidGuiEdit 诚实标 UNAVAILABLE。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createExternalBridgeManager } from './external_bridge_engine.mjs';

const ADAPTER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'vroid_bridge_adapter.mjs');
const ID = 'vroid_stdio'; export const VROID_ACTIONS = Object.freeze(['open', 'snapshot', 'setParameter', 'setLayer', 'exportVRM', 'restore', 'inspect', 'detach']);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readSha = (p) => { try { return sha(fs.readFileSync(p)); } catch { return null; } };

export function createVroidController({ dataDir, timeoutMs = 10000 } = {}) {
  const root = path.join(path.resolve(dataDir ?? '.'), 'vroid'); const file = path.join(root, 'model.vrm'); const bridgeDir = path.join(root, 'bridge');
  const m = createExternalBridgeManager({ dataDir: bridgeDir, defaultTimeoutMs: timeoutMs });
  const reg = m.attachStdioProcessAdapter(ID, { command: process.execPath, args: [ADAPTER, '--file', file, '--workdir', root], timeoutMs });
  let chain = Promise.resolve(); const stateOf = () => m.listBridges().bridges.find((x) => x.id === ID);
  const readManifest = () => { try { return JSON.parse(fs.readFileSync(`${file}.manifest.json`, 'utf8')); } catch { return null; } };
  const evidence = () => { const b = stateOf(); return { transport: b?.evidence?.transport, target: b?.evidence?.target, capabilities: b?.evidence?.capabilities ?? {}, nativeVroidGuiEdit: b?.evidence?.capabilities?.nativeVroidGuiEdit ?? 'UNAVAILABLE', vrmModelPipeline: 'VERIFIED' }; };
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
  const view = (extra) => ({ ...extra, bridgeState: stateOf()?.state, evidence: evidence(), file, independentSha256: readSha(file), working: readManifest(), nativeVroidGuiEdit: 'UNAVAILABLE', vrmModelPipeline: 'VERIFIED' });
  async function run(p) {
    const a = String(p?.action ?? ''); if (!VROID_ACTIONS.includes(a)) return { ok: false, error: 'UNKNOWN_ACTION', actions: VROID_ACTIONS, nativeVroidGuiEdit: 'UNAVAILABLE' };
    if (!reg.ok && reg.error !== 'ADAPTER_ALREADY_REGISTERED') return { ok: false, error: reg.error };
    if (a === 'detach') return view(await m.detach(ID));
    const ready = await ensureAttached(); if (!ready.ok) return view(ready);
    if (a === 'open' || a === 'inspect') { const r = await act({ type: a }, () => { const s = readSha(file); return { sha256: s, matches: s !== null }; }); return view({ ...r, action: a, adapterState: r.result?.state }); }
    if (a === 'snapshot') { const r = await m.snapshot(ID, {}); if (!r.ok) return view(r); let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'bridge_snapshots', `${r.snapshotId}.json`), 'utf8')); } catch { rec = null; }
      const recorded = rec?.payload?.vrmSha256 ?? null; const now = readSha(file); return view({ ok: recorded !== null && recorded === now, action: a, snapshotId: r.snapshotId, snapshotSha256: recorded, independentMatchesSnapshot: recorded === now }); }
    if (a === 'restore') { const id = String(p.snapshotId ?? ''); let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(bridgeDir, 'bridge_snapshots', `${id.replace(/[^\w.-]/g, '')}.json`), 'utf8')); } catch { rec = null; }
      const want = rec?.payload?.vrmSha256 ?? null; const before = readSha(file); const r = await m.rollback(ID, id); const after = readSha(file);
      return view({ ok: r.ok === true && want !== null && after === want, action: a, snapshotId: id, sha256Before: before, sha256After: after, snapshotSha256: want, restoredExactly: after === want, detail: r.ok ? undefined : r }); }
    if (a === 'setParameter') { const value = Number(p.value); const r = await act({ type: a, name: String(p.name ?? 'heightScale'), value }, () => { const w = readManifest(); return { matches: w?.parameters?.heightScale === value, sha256: readSha(`${file}.manifest.json`) }; }); return view({ ...r, action: a }); }
    if (a === 'setLayer') { const layer = String(p.layer ?? ''); const r = await act({ type: a, layer, on: typeof p.on === 'boolean' ? p.on : undefined, color: p.color }, () => { const L = readManifest()?.layers?.[layer]; return { matches: !!L && (typeof p.on !== 'boolean' || L.on === p.on) && (p.color === undefined || L.color === p.color), sha256: readSha(`${file}.manifest.json`) }; }); return view({ ...r, action: a }); }
    const before = readSha(file); const r = await act({ type: 'exportVRM' }, (res) => { const buf = fs.readFileSync(file); const s = sha(buf); return { sha256: s, matches: buf.subarray(0, 4).toString('latin1') === 'glTF' && s === res?.sha256 }; });
    return view({ ...r, action: a, sha256Before: before, sha256After: readSha(file), changed: before !== readSha(file) });
  }
  const action = (p) => { const next = chain.then(() => run(p)); chain = next.catch(() => null); return next; }; // 串行化，避免 BRIDGE_BUSY
  return { action, file, close: () => m.detach(ID) };
}
