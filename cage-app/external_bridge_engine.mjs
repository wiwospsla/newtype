// cage-app/external_bridge_engine.mjs — 统一外部软件安全桥接引擎（零依赖）
// 10 原语：discover/connect/probe/capabilities/attach/snapshot/execute/verify/rollback/detach。外部软件保留原生窗口，NewType 只做探测、快照、执行、验证、回滚、解除。
// 适配器任何异常/超时 → 该桥进入 ISOLATED 熔断，只影响自己，绝不抛给中枢；detach 随时解除，不碰原软件。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { writeJsonAtomic } from '../core/safe_io.mjs';

export const BRIDGE_STATES = Object.freeze(['DISCONNECTED', 'DISCOVERED', 'HANDSHAKING', 'PROBING', 'READY', 'ATTACHED', 'EXECUTING', 'VERIFYING', 'DEGRADED', 'ISOLATED']);
const DEFAULT_TIMEOUT = 5000; const MAX_TIMEOUT = 60000; const MAX_KEYS = 500;
const short = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const safeId = (s) => /^[\w.-]{1,64}$/.test(String(s ?? ''));
/** 真 child_process.spawn + 按行 stdout JSON-RPC 2.0 适配器；stderr 只收集日志，不进协议。崩溃/超时由管理器熔断并 kill。 */
function createStdioAdapter(id, { command, args = [], timeoutMs = DEFAULT_TIMEOUT, onCrash } = {}) {
  let child = null; let seq = 0; let alive = false; const pending = new Map(); const stderrTail = [];
  const failAll = (err) => { for (const [, p] of pending) p.reject(err); pending.clear(); };
  const start = () => {
    if (alive) return;
    const c = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); child = c; alive = true;
    readline.createInterface({ input: c.stdout }).on('line', (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      const p = pending.get(m?.id); if (!p) return; pending.delete(m.id);
      if (m.error) p.reject(new Error(short(m.error.message ?? JSON.stringify(m.error)))); else p.resolve(m.result ?? {});
    });
    c.stderr.on('data', (d) => { stderrTail.push(short(d, 300)); if (stderrTail.length > 20) stderrTail.shift(); });
    c.stdin.on('error', () => {});
    const dead = (why) => { if (child !== c) return; alive = false; child = null; const e = new Error(`STDIO_CHILD_${why}`); failAll(e); onCrash?.(e); };
    c.on('error', (e) => dead(`ERROR_${short(e?.code ?? e?.message, 40)}`)); c.on('exit', (code, sig) => dead(`EXIT_${code ?? sig}`));
  };
  const rpc = (method, params) => new Promise((resolve, reject) => {
    try { start(); } catch (e) { reject(e); return; }
    const rid = (seq += 1); pending.set(rid, { resolve, reject });
    try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rid, method, params: params ?? {} })}\n`); } catch (e) { pending.delete(rid); reject(e); }
  });
  const kill = () => { const c = child; alive = false; child = null; failAll(new Error('STDIO_CHILD_KILLED')); try { c?.kill(); } catch { /* 已退出 */ } };
  const ad = { id, name: `stdio:${path.basename(String(command))}`, kind: 'stdio_jsonrpc', stdio: true, timeoutMs, capabilities: [], kill, stderrTail: () => [...stderrTail],
    pid: () => child?.pid ?? null };
  const learn = (r) => { if (Array.isArray(r?.capabilities)) ad.capabilities = r.capabilities.map((c) => (typeof c === 'string' ? { type: c, reversible: false } : { type: String(c?.type ?? ''), reversible: c?.reversible === true })); return r; };
  for (const m of ['discover', 'connect', 'attach', 'execute', 'snapshot', 'verify', 'rollback']) ad[m] = async (arg) => learn(await rpc(m, arg));
  ad.probe = async () => { const r = learn(await rpc('probe')); return { ...r, transport: 'CONNECTED', target: r?.target === 'CONNECTED' ? 'CONNECTED' : r?.target === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN' }; };
  ad.detach = async () => { try { return await rpc('detach'); } finally { kill(); } };
  return ad;
}
const withTimeout = (p, ms) => { let t; return Promise.race([Promise.resolve(p), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`TIMEOUT_${ms}ms`)), ms); })]).finally(() => clearTimeout(t)); };

/** 内置 3 个标准适配器：只声明协议与能力边界；真正驱动由 drivers[id] 注入，没有驱动时 execute 明确标 dryRun，绝不假装改了外部软件。 */
function builtinAdapters(drivers) {
  const mk = (id, name, kind, caps, note) => ({
    id, name, kind, builtin: true, capabilities: caps,
    discover: () => ({ found: true, softwareDetected: null, note }),
    connect: () => ({ handshake: 'ok', protocol: kind }),
    probe: async () => (typeof drivers?.[id] === 'function'
      ? await (async () => { const t = typeof drivers[id].probe === 'function' ? await drivers[id].probe() : null; return { healthy: t?.healthy === true, transport: 'CONNECTED', target: t?.target === 'CONNECTED' ? 'CONNECTED' : 'UNKNOWN', version: null, interfaces: caps.map((c) => c.type), driverInjected: true, note: t ? undefined : '驱动未提供 probe：目标软件在线性未验证，不进 READY' }; })()
      : { healthy: false, transport: 'NO_DRIVER', target: 'UNKNOWN', version: null, interfaces: [], driverInjected: false, note: '未挂载真实驱动：绝不假绿 READY' }),
    attach: () => ({ attached: true }),
    snapshot: (payload) => ({ captured: payload ?? null }),
    execute: async (action) => (typeof drivers?.[id] === 'function' ? drivers[id](action) : { dryRun: true, note: '未注入原生驱动：只记录动作，没有改动任何外部软件' }),
    verify: (receipt) => ({ verified: false, dryRun: receipt?.dryRun === true, note: '内置适配器没有独立观测能力：必须经 reconcile/expect 独立对账' }),
    rollback: (snap) => ({ restored: snap?.payload ?? null }),
    detach: () => ({ released: true }),
  });
  return [
    mk('cli_mcp_client', 'Claude Code / Codex / Cursor（原生 CLI/MCP 协议）', 'cli_mcp', [{ type: 'mcp_call', reversible: false }, { type: 'file_edit', reversible: true }], '协议适配器；原软件是否已安装需由驱动或用户确认'),
    mk('vrm_file_workflow', 'VRoid / VRM（文件流）', 'file_workflow', [{ type: 'export_vrm', reversible: true }, { type: 'overwrite_vrm', reversible: false }], '文件流适配器：通过读写 .vrm 文件交互，不嵌入 VRoid 窗口'),
    mk('desktop_plugin_bridge', 'Blender / 通用桌面软件（插件桥）', 'plugin_bridge', [{ type: 'run_script', reversible: false }, { type: 'set_param', reversible: true }], '插件桥适配器：需要在软件里装好 NewType 插件才能真执行'),
  ];
}

export function createExternalBridgeManager({ dataDir = null, drivers = {}, defaultTimeoutMs = DEFAULT_TIMEOUT } = {}) {
  const bridges = new Map(); const snapshots = new Map(); const receipts = new Map(); const idem = new Map(); const lastSnap = new Map(); let seq = 0;
  const stateFile = dataDir ? path.join(dataDir, 'bridge_state.json') : null; let corrupt = false;
  const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
  // 快照/回执/幂等映射落盘 bridge_state.json，重启后原样恢复；文件损坏时 fail-closed（拒写，绝不静默覆盖成空账本）。
  if (stateFile && fs.existsSync(stateFile)) {
    try { const j = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (!j || typeof j !== 'object') throw new Error('bad'); for (const x of j.snapshots ?? []) snapshots.set(x.id, x); for (const x of j.receipts ?? []) receipts.set(x.receiptId, x); for (const [k, v] of j.idem ?? []) idem.set(k, v); for (const [k, v] of Object.entries(j.lastSnap ?? {})) lastSnap.set(k, v); seq = Number(j.seq) || 0; } catch { corrupt = true; }
  }
  const persist = () => {
    if (!stateFile) return null; if (corrupt) return 'BRIDGE_STATE_CORRUPT';
    for (const m of [snapshots, receipts]) while (m.size > MAX_KEYS) m.delete(m.keys().next().value);
    try { fs.mkdirSync(dataDir, { recursive: true }); writeJsonAtomic(stateFile, { v: 1, seq, snapshots: [...snapshots.values()], receipts: [...receipts.values()], idem: [...idem], lastSnap: Object.fromEntries(lastSnap) }); return null; } catch (e) { return short(e?.message ?? e); }
  };
  const nid = (p) => `${p}-${Date.now().toString(36)}-${(seq += 1)}`;
  const registerAdapter = (adapter) => {
    if (!adapter || !safeId(adapter.id)) return { ok: false, error: 'INVALID_ADAPTER_ID' };
    if (bridges.has(adapter.id)) return { ok: false, error: 'ADAPTER_ALREADY_REGISTERED', id: adapter.id };
    bridges.set(adapter.id, { adapter, state: 'DISCONNECTED', health: null, evidence: { transport: 'NO_DRIVER', target: 'UNKNOWN', capabilities: {} }, lastError: null, lastSnapshotId: lastSnap.get(adapter.id) ?? null, gen: 0, events: [] });
    return { ok: true, id: adapter.id, state: 'DISCONNECTED' };
  };
  builtinAdapters(drivers).forEach(registerAdapter);
  const get = (id) => bridges.get(String(id ?? ''));
  const setState = (b, s, why) => { b.events.push({ ts: new Date().toISOString(), from: b.state, to: s, why: short(why, 120) }); if (b.events.length > 50) b.events.shift(); b.state = s; };
  const isolate = (b, e) => { try { b.adapter.kill?.(); } catch { /* 子进程已死 */ } b.evidence.transport = 'ERROR'; b.evidence.target = 'UNAVAILABLE'; b.lastError = short(e?.message ?? e); b.health = 'isolated'; setState(b, 'ISOLATED', b.lastError); return { ok: false, error: 'ADAPTER_FAILED', detail: b.lastError, state: 'ISOLATED' }; };
  const view = (b) => ({ id: b.adapter.id, name: b.adapter.name ?? b.adapter.id, kind: b.adapter.kind ?? 'custom', builtin: b.adapter.builtin === true, state: b.state, health: b.health, capabilities: capsOf(b), lastError: b.lastError, evidence: evOf(b) });
  const evOf = (b) => ({ transport: b.evidence.transport, target: b.evidence.target, capabilities: Object.fromEntries(capsOf(b).map((c) => [c.type, b.evidence.capabilities[c.type] ?? 'UNVERIFIED'])) });
  const capsOf = (b) => (Array.isArray(b.adapter.capabilities) ? b.adapter.capabilities.map((c) => ({ type: String(c?.type ?? ''), reversible: c?.reversible === true })) : []);
  /** 统一调用壳：状态前置检查 → 带超时调用适配器 → 异常/超时熔断。 */
  async function call(id, method, { from = null, to = null, arg, timeoutMs } = {}) {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    if (b.state === 'ISOLATED' && method !== 'detach') return { ok: false, error: 'BRIDGE_ISOLATED', state: 'ISOLATED', detail: b.lastError, hint: '先 detach 解除，再重新 connect' };
    if (from && !from.includes(b.state)) return { ok: false, error: 'INVALID_STATE', state: b.state, expected: from };
    const fn = b.adapter[method]; if (typeof fn !== 'function') return { ok: false, error: 'METHOD_NOT_IMPLEMENTED', method, id: b.adapter.id };
    const ms = Math.min(Math.max(Number(timeoutMs) || b.adapter.timeoutMs || defaultTimeoutMs, 1), MAX_TIMEOUT);
    try { const data = await withTimeout(fn.call(b.adapter, arg), ms); if (data && data.ok === false) return { ok: false, error: 'ADAPTER_REJECTED', method, detail: short(data.error ?? data.note ?? 'ok=false'), id: b.adapter.id, state: b.state }; if (to) setState(b, to, method); return { ok: true, id: b.adapter.id, state: b.state, data: data ?? {} }; } catch (e) { return isolate(b, e); }
  }
  const discover = async (id) => { const r = await call(id, 'discover', { from: ['DISCONNECTED', 'DISCOVERED'] }); if (!r.ok) return r; if (r.data.found === false) return { ...r, ok: false, error: 'NOT_FOUND' }; setState(get(id), 'DISCOVERED', 'discover'); return { ...r, state: 'DISCOVERED' }; };
  const connect = async (id) => call(id, 'connect', { from: ['DISCOVERED', 'DISCONNECTED'], to: 'HANDSHAKING' });
  const probe = async (id) => {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    const r = await call(id, 'probe', { from: ['HANDSHAKING', 'READY', 'DEGRADED', 'ATTACHED'] }); if (!r.ok) return r;
    if (b.state !== 'ATTACHED') setState(b, 'PROBING', 'probe'); 
    const transport = ['NO_DRIVER', 'CONNECTED', 'ERROR'].includes(r.data.transport) ? r.data.transport : (r.data.healthy === true ? 'CONNECTED' : 'ERROR'); const target = ['CONNECTED', 'UNAVAILABLE'].includes(r.data.target) ? r.data.target : 'UNKNOWN';
    // 严格三维全真才算健康：healthy 必须显式 true，传输通且目标软件确认在线；未知绝不当健康
    const healthy = r.data.healthy === true && transport === 'CONNECTED' && target === 'CONNECTED'; b.health = healthy ? 'healthy' : 'unhealthy';
    const down = new Set(Array.isArray(r.data.unavailable) ? r.data.unavailable.map(String) : []); b.evidence.transport = transport; b.evidence.target = target;
    for (const c of capsOf(b)) b.evidence.capabilities[c.type] = transport !== 'CONNECTED' || !healthy || down.has(c.type) ? 'UNAVAILABLE' : (b.evidence.capabilities[c.type] === 'VERIFIED' ? 'VERIFIED' : 'AVAILABLE');
    if (b.state !== 'ATTACHED') setState(b, healthy ? 'READY' : 'DEGRADED', 'probe done'); return { ...r, state: b.state, healthy, ...evOf(b) };
  };
  const capabilities = (id) => { const b = get(id); return b ? { ok: true, id: b.adapter.id, capabilities: capsOf(b), state: b.state } : { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') }; };
  const attach = async (id) => { const b = get(id); if (b && b.state === 'DEGRADED') return { ok: false, error: 'INVALID_STATE', state: 'DEGRADED', hint: '探测不健康，先修复再 probe' }; return call(id, 'attach', { from: ['READY'], to: 'ATTACHED' }); };
  async function snapshot(id, payload) {
    if (corrupt) return { ok: false, error: 'BRIDGE_STATE_CORRUPT', hint: 'bridge_state.json 损坏：拒绝覆盖，请人工检查' };
    const r = await call(id, 'snapshot', { from: ['ATTACHED', 'VERIFYING'], arg: payload }); if (!r.ok) return r; const b = get(id);
    const snap = { id: nid('snap'), bridgeId: b.adapter.id, ts: new Date().toISOString(), payload: r.data?.captured ?? payload ?? null, reversible: true };
    try { if (dataDir) { fs.mkdirSync(path.join(dataDir, 'bridge_snapshots'), { recursive: true }); writeJsonAtomic(path.join(dataDir, 'bridge_snapshots', `${snap.id}.json`), snap); } } catch (e) { return { ok: false, error: 'SNAPSHOT_WRITE_FAILED', detail: short(e?.message ?? e) }; }
    snapshots.set(snap.id, snap); b.lastSnapshotId = snap.id; lastSnap.set(b.adapter.id, snap.id); const pe = persist();
    if (pe) { snapshots.delete(snap.id); return { ok: false, error: 'SNAPSHOT_WRITE_FAILED', detail: pe }; }
    return { ok: true, id: b.adapter.id, snapshotId: snap.id, state: b.state };
  }
  async function execute(id, action = {}) {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    const key = action?.idempotencyKey ? `${b.adapter.id}:${String(action.idempotencyKey).slice(0, 128)}` : null;
    if (key && idem.has(key)) return { ...idem.get(key), replayed: true };
    if (b.state === 'EXECUTING' || b.state === 'VERIFYING') return { ok: false, error: 'BRIDGE_BUSY', state: b.state, hint: '上一个动作尚在执行/未对账：先 verify/reconcile 或 rollback，再写下一个动作' };
    if (b.state !== 'ATTACHED') return call(id, 'execute', { from: ['ATTACHED'] });
    if (corrupt) return { ok: false, error: 'BRIDGE_STATE_CORRUPT', hint: 'bridge_state.json 损坏：拒绝在无法记账时动手' };
    const cap = capsOf(b).find((c) => c.type === action?.type); const reversible = action?.irreversible === true ? false : (cap ? cap.reversible : action?.reversible === true); const gen = b.gen;
    setState(b, 'EXECUTING', action?.type);
    const r = await call(id, 'execute', { arg: action, timeoutMs: action?.timeoutMs });
    if (b.gen !== gen) return { ok: false, error: 'DETACHED_DURING_EXECUTE', id: b.adapter.id, state: b.state, hint: '执行期间已 detach：迟到的回执被丢弃，不改状态' };
    if (!r.ok) { if (b.state === 'EXECUTING') setState(b, 'ATTACHED', 'execute failed'); return r; }
    const receiptId = nid('rcpt'); const snap = snapshots.get(b.lastSnapshotId); if (snap && !reversible) snap.reversible = false;
    const expect = action?.expect && typeof action.expect === 'object' ? JSON.parse(JSON.stringify(action.expect)) : null; const dryRun = r.data?.dryRun === true;
    receipts.set(receiptId, { receiptId, bridgeId: b.adapter.id, type: action?.type, data: r.data, reversible, snapshotId: b.lastSnapshotId, expect, dryRun, ts: new Date().toISOString() });
    setState(b, 'VERIFYING', 'executed'); const out = { ok: true, id: b.adapter.id, state: b.state, receiptId, reversible, snapshotId: b.lastSnapshotId, dryRun, result: r.data };
    if (key) { if (idem.size >= MAX_KEYS) idem.delete(idem.keys().next().value); idem.set(key, out); }
    const pe = persist(); return pe ? { ...out, persistWarning: pe } : out;
  }
  /** 独立观测：优先用调用方传入的第三方 observer；否则按回执 expect.path 由管理器自己读盘算 SHA-256（绝不经过适配器）。 */
  async function observe(rc, observer) {
    if (typeof observer === 'function') return withTimeout(observer(rc), defaultTimeoutMs);
    if (typeof rc.expect?.path === 'string' && rc.expect.path) { const buf = fs.readFileSync(rc.expect.path); return { sha256: sha(buf) }; }
    return null;
  }
  function finishVerify(b, rc, verified, extra) {
    if (b.state === 'VERIFYING' || b.state === 'ATTACHED') setState(b, verified ? 'ATTACHED' : 'DEGRADED', verified ? 'verified' : 'verify failed');
    if (verified && extra.independent && rc.type && !rc.dryRun) b.evidence.capabilities[rc.type] = 'VERIFIED';
    return { ok: true, id: b.adapter.id, state: b.state, verified, dryRun: rc.dryRun === true, receiptId: rc.receiptId, ...extra };
  }
  /** 独立第三方对账：只看真实世界回读，不信适配器自报。 */
  async function reconcile(id, receiptId, observer) {
    const rc = receipts.get(String(receiptId ?? '')); if (!rc || rc.bridgeId !== String(id)) return { ok: false, verified: false, error: 'RECEIPT_NOT_FOUND', receiptId: String(receiptId ?? '') };
    const b = get(id); if (!b) return { ok: false, verified: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    if (rc.failed === true) return { ok: false, verified: false, error: 'RECEIPT_FAILED', receiptId: rc.receiptId };
    if (!['VERIFYING', 'ATTACHED'].includes(b.state)) return { ok: false, verified: false, error: 'INVALID_STATE', state: b.state, expected: ['VERIFYING', 'ATTACHED'] };
    let obs = null; let err = null; try { obs = await observe(rc, observer); } catch (e) { err = short(e?.message ?? e); }
    if (!obs || typeof obs !== 'object') return finishVerify(b, rc, false, { independent: true, evidenceKind: 'NO_OBSERVATION', observerError: err ?? 'NO_OBSERVER_OR_EXPECT' });
    const observed = typeof obs.sha256 === 'string' ? obs.sha256.toLowerCase() : (typeof obs.content === 'string' ? sha(obs.content) : null);
    const ex = rc.expect ?? {}; const expected = typeof ex.sha256 === 'string' ? ex.sha256.toLowerCase() : (typeof ex.content === 'string' ? sha(ex.content) : null);
    const verified = rc.dryRun !== true && (expected ? observed === expected : obs.matches === true);
    return finishVerify(b, rc, verified, { independent: true, evidenceKind: 'INDEPENDENT_READBACK', expectedSha256: expected, observedSha256: observed });
  }
  async function verify(id, receiptId, observer) {
    const rc = receipts.get(String(receiptId ?? '')); if (!rc || rc.bridgeId !== String(id)) return { ok: false, verified: false, error: 'RECEIPT_NOT_FOUND', receiptId: String(receiptId ?? '') };
    if (typeof observer === 'function' || typeof rc.expect?.path === 'string') return reconcile(id, receiptId, observer);
    if (rc.failed === true) return { ok: false, verified: false, error: 'RECEIPT_FAILED', receiptId: rc.receiptId };
    const r = await call(id, 'verify', { from: ['VERIFYING', 'ATTACHED'], arg: rc.data }); if (!r.ok) return { ...r, verified: false };
    // 没有独立观测时只能采信适配器自报，明确标 ADAPTER_SELF_REPORT，不升级为 VERIFIED 能力证据
    return finishVerify(get(id), rc, rc.dryRun !== true && r.data?.verified === true, { independent: false, evidenceKind: 'ADAPTER_SELF_REPORT' });
  }
  async function rollback(id, snapshotId) {
    const snap = snapshots.get(String(snapshotId ?? '')); if (!snap || snap.bridgeId !== String(id)) return { ok: false, error: 'SNAPSHOT_NOT_FOUND', snapshotId: String(snapshotId ?? '') };
    if (snap.reversible === false) return { ok: false, error: 'NOT_REVERSIBLE', reversible: false, snapshotId: snap.id, hint: '该快照之后执行过不可逆动作，无法回滚；请人工恢复' };
    const r = await call(id, 'rollback', { from: ['ATTACHED', 'VERIFYING', 'DEGRADED'], arg: snap }); if (!r.ok) return r; const b = get(id);
    if (b.state !== 'ATTACHED') setState(b, 'ATTACHED', 'rolled back'); return { ok: true, id: b.adapter.id, state: b.state, reversible: true, snapshotId: snap.id, result: r.data };
  }
  async function detach(id) {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    const was = b.state; b.gen += 1; let released = false; let note = null;
    if (was === 'ISOLATED') note = 'ISOLATED：适配器已被熔断强杀，无法确认外部软件被优雅解除';
    else if (typeof b.adapter.detach !== 'function') note = 'METHOD_NOT_IMPLEMENTED:detach';
    else { try { const res = await withTimeout(b.adapter.detach(), defaultTimeoutMs); released = res?.ok !== false && res?.released !== false; if (!released) note = 'ADAPTER_DETACH_REFUSED'; } catch (e) { note = short(e?.message ?? e); } }
    try { b.adapter.kill?.(); } catch { /* 子进程已退出 */ }
    setState(b, 'DISCONNECTED', 'detach'); b.lastError = null; b.health = null;
    return { ok: released, id: b.adapter.id, state: 'DISCONNECTED', externalSoftwareUntouched: released, ...(note ? { detachNote: note } : {}) };
  }
  /** 真子进程适配器：spawn 懒启动（首次 RPC 才拉起）；子进程崩溃立刻把该桥熔断为 ISOLATED。 */
  const attachStdioProcessAdapter = (id, { command, args = [], timeoutMs = defaultTimeoutMs } = {}) => {
    if (!command || typeof command !== 'string') return { ok: false, error: 'INVALID_COMMAND' };
    if (!safeId(id)) return { ok: false, error: 'INVALID_ADAPTER_ID' };
    const ad = createStdioAdapter(id, { command, args: Array.isArray(args) ? args.map(String) : [], timeoutMs, onCrash: (e) => { const b = get(id); if (b && b.state !== 'DISCONNECTED' && b.state !== 'ISOLATED') isolate(b, e); } });
    const r = registerAdapter(ad); return r.ok ? { ...r, kind: 'stdio_jsonrpc', command: path.basename(command) } : r;
  };
  const listBridges = () => ({ ok: true, count: bridges.size, bridges: [...bridges.values()].map(view) });
  return { registerAdapter, attachStdioProcessAdapter, discover, connect, probe, capabilities, attach, snapshot, execute, verify, reconcile, rollback, detach, listBridges };
}
