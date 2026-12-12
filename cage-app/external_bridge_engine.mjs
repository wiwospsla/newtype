// cage-app/external_bridge_engine.mjs — 统一外部软件安全桥接引擎（零依赖）
// 10 原语：discover/connect/probe/capabilities/attach/snapshot/execute/verify/rollback/detach。外部软件保留原生窗口，NewType 只做探测、快照、执行、验证、回滚、解除。
// 适配器任何异常/超时 → 该桥进入 ISOLATED 熔断，只影响自己，绝不抛给中枢；detach 随时解除，不碰原软件。
import fs from 'node:fs';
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
  for (const m of ['discover', 'connect', 'execute', 'snapshot', 'verify', 'rollback']) ad[m] = async (arg) => learn(await rpc(m, arg));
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
    probe: () => (typeof drivers?.[id] === 'function'
      ? { healthy: true, transport: 'CONNECTED', target: 'UNKNOWN', version: null, interfaces: caps.map((c) => c.type), driverInjected: true }
      : { healthy: false, transport: 'NO_DRIVER', target: 'UNKNOWN', version: null, interfaces: [], driverInjected: false, note: '未挂载真实驱动：绝不假绿 READY' }),
    snapshot: (payload) => ({ captured: payload ?? null }),
    execute: async (action) => (typeof drivers?.[id] === 'function' ? drivers[id](action) : { dryRun: true, note: '未注入原生驱动：只记录动作，没有改动任何外部软件' }),
    verify: (receipt) => ({ verified: receipt?.dryRun !== true, dryRun: receipt?.dryRun === true }),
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
  const bridges = new Map(); const snapshots = new Map(); const receipts = new Map(); const idem = new Map(); let seq = 0;
  const nid = (p) => `${p}-${Date.now().toString(36)}-${(seq += 1)}`;
  const registerAdapter = (adapter) => {
    if (!adapter || !safeId(adapter.id)) return { ok: false, error: 'INVALID_ADAPTER_ID' };
    if (bridges.has(adapter.id)) return { ok: false, error: 'ADAPTER_ALREADY_REGISTERED', id: adapter.id };
    bridges.set(adapter.id, { adapter, state: 'DISCONNECTED', health: null, evidence: { transport: 'NO_DRIVER', target: 'UNKNOWN', capabilities: {} }, lastError: null, lastSnapshotId: null, events: [] });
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
    const fn = b.adapter[method]; const ms = Math.min(Math.max(Number(timeoutMs) || b.adapter.timeoutMs || defaultTimeoutMs, 1), MAX_TIMEOUT);
    try { const data = typeof fn === 'function' ? await withTimeout(fn.call(b.adapter, arg), ms) : {}; if (to) setState(b, to, method); return { ok: true, id: b.adapter.id, state: b.state, data: data ?? {} }; } catch (e) { return isolate(b, e); }
  }
  const discover = async (id) => { const r = await call(id, 'discover', { from: ['DISCONNECTED', 'DISCOVERED'] }); if (!r.ok) return r; if (r.data.found === false) return { ...r, ok: false, error: 'NOT_FOUND' }; setState(get(id), 'DISCOVERED', 'discover'); return { ...r, state: 'DISCOVERED' }; };
  const connect = async (id) => call(id, 'connect', { from: ['DISCOVERED', 'DISCONNECTED'], to: 'HANDSHAKING' });
  const probe = async (id) => {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    const r = await call(id, 'probe', { from: ['HANDSHAKING', 'READY', 'DEGRADED', 'ATTACHED'] }); if (!r.ok) return r;
    if (b.state !== 'ATTACHED') setState(b, 'PROBING', 'probe'); const healthy = r.data.healthy !== false; b.health = healthy ? 'healthy' : 'unhealthy';
    const transport = ['NO_DRIVER', 'CONNECTED', 'ERROR'].includes(r.data.transport) ? r.data.transport : (healthy ? 'CONNECTED' : 'ERROR'); const target = ['CONNECTED', 'UNAVAILABLE'].includes(r.data.target) ? r.data.target : 'UNKNOWN';
    const down = new Set(Array.isArray(r.data.unavailable) ? r.data.unavailable.map(String) : []); b.evidence.transport = transport; b.evidence.target = target;
    for (const c of capsOf(b)) b.evidence.capabilities[c.type] = transport !== 'CONNECTED' || !healthy || down.has(c.type) ? 'UNAVAILABLE' : (b.evidence.capabilities[c.type] === 'VERIFIED' ? 'VERIFIED' : 'AVAILABLE');
    if (b.state !== 'ATTACHED') setState(b, healthy ? 'READY' : 'DEGRADED', 'probe done'); return { ...r, state: b.state, healthy, ...evOf(b) };
  };
  const capabilities = (id) => { const b = get(id); return b ? { ok: true, id: b.adapter.id, capabilities: capsOf(b), state: b.state } : { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') }; };
  const attach = async (id) => { const b = get(id); if (b && b.state === 'DEGRADED') return { ok: false, error: 'INVALID_STATE', state: 'DEGRADED', hint: '探测不健康，先修复再 probe' }; return call(id, 'attach', { from: ['READY'], to: 'ATTACHED' }); };
  async function snapshot(id, payload) {
    const r = await call(id, 'snapshot', { from: ['ATTACHED', 'VERIFYING'], arg: payload }); if (!r.ok) return r; const b = get(id);
    const snap = { id: nid('snap'), bridgeId: b.adapter.id, ts: new Date().toISOString(), payload: r.data?.captured ?? payload ?? null, reversible: true };
    try { if (dataDir) { fs.mkdirSync(path.join(dataDir, 'bridge_snapshots'), { recursive: true }); writeJsonAtomic(path.join(dataDir, 'bridge_snapshots', `${snap.id}.json`), snap); } } catch (e) { return { ok: false, error: 'SNAPSHOT_WRITE_FAILED', detail: short(e?.message ?? e) }; }
    snapshots.set(snap.id, snap); b.lastSnapshotId = snap.id; return { ok: true, id: b.adapter.id, snapshotId: snap.id, state: b.state };
  }
  async function execute(id, action = {}) {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    const key = action?.idempotencyKey ? `${b.adapter.id}:${String(action.idempotencyKey).slice(0, 128)}` : null;
    if (key && idem.has(key)) return { ...idem.get(key), replayed: true };
    if (b.state !== 'ATTACHED' && b.state !== 'VERIFYING') { const r = await call(id, 'execute', { from: ['ATTACHED', 'VERIFYING'] }); return r; }
    const cap = capsOf(b).find((c) => c.type === action?.type); const reversible = action?.irreversible === true ? false : (cap ? cap.reversible : action?.reversible === true);
    setState(b, 'EXECUTING', action?.type);
    const r = await call(id, 'execute', { arg: action, timeoutMs: action?.timeoutMs }); if (!r.ok) return key ? (idem.set(key, r), r) : r;
    const receiptId = nid('rcpt'); const snap = snapshots.get(b.lastSnapshotId);
    if (snap && !reversible) snap.reversible = false;
    receipts.set(receiptId, { receiptId, bridgeId: b.adapter.id, type: action?.type, data: r.data, reversible, snapshotId: b.lastSnapshotId });
    setState(b, 'VERIFYING', 'executed'); const out = { ok: true, id: b.adapter.id, state: b.state, receiptId, reversible, snapshotId: b.lastSnapshotId, dryRun: r.data?.dryRun === true, result: r.data };
    if (key) { if (idem.size >= MAX_KEYS) idem.delete(idem.keys().next().value); idem.set(key, out); } return out;
  }
  async function verify(id, receiptId) {
    const rc = receipts.get(String(receiptId ?? '')); if (!rc || rc.bridgeId !== String(id)) return { ok: false, error: 'RECEIPT_NOT_FOUND', receiptId: String(receiptId ?? '') };
    const r = await call(id, 'verify', { from: ['VERIFYING', 'ATTACHED'], arg: rc.data }); if (!r.ok) return r; const b = get(id); const verified = r.data?.verified === true;
    setState(b, verified ? 'ATTACHED' : 'DEGRADED', verified ? 'verified' : 'verify failed'); if (verified && rc.type && r.data?.dryRun !== true) b.evidence.capabilities[rc.type] = 'VERIFIED'; return { ok: true, id: b.adapter.id, state: b.state, verified, dryRun: r.data?.dryRun === true, receiptId: rc.receiptId };
  }
  async function rollback(id, snapshotId) {
    const snap = snapshots.get(String(snapshotId ?? '')); if (!snap || snap.bridgeId !== String(id)) return { ok: false, error: 'SNAPSHOT_NOT_FOUND', snapshotId: String(snapshotId ?? '') };
    if (snap.reversible === false) return { ok: false, error: 'NOT_REVERSIBLE', reversible: false, snapshotId: snap.id, hint: '该快照之后执行过不可逆动作，无法回滚；请人工恢复' };
    const r = await call(id, 'rollback', { from: ['ATTACHED', 'VERIFYING', 'DEGRADED'], arg: snap }); if (!r.ok) return r; const b = get(id);
    if (b.state !== 'ATTACHED') setState(b, 'ATTACHED', 'rolled back'); return { ok: true, id: b.adapter.id, state: b.state, reversible: true, snapshotId: snap.id, result: r.data };
  }
  async function detach(id) {
    const b = get(id); if (!b) return { ok: false, error: 'BRIDGE_NOT_FOUND', id: String(id ?? '') };
    let note = null; try { if (b.state !== 'ISOLATED' && typeof b.adapter.detach === 'function') await withTimeout(b.adapter.detach(), defaultTimeoutMs); } catch (e) { note = short(e?.message ?? e); }
    setState(b, 'DISCONNECTED', 'detach'); b.lastError = null; b.health = null; return { ok: true, id: b.adapter.id, state: 'DISCONNECTED', externalSoftwareUntouched: true, ...(note ? { detachNote: note } : {}) };
  }
  /** 真子进程适配器：spawn 懒启动（首次 RPC 才拉起）；子进程崩溃立刻把该桥熔断为 ISOLATED。 */
  const attachStdioProcessAdapter = (id, { command, args = [], timeoutMs = defaultTimeoutMs } = {}) => {
    if (!command || typeof command !== 'string') return { ok: false, error: 'INVALID_COMMAND' };
    if (!safeId(id)) return { ok: false, error: 'INVALID_ADAPTER_ID' };
    const ad = createStdioAdapter(id, { command, args: Array.isArray(args) ? args.map(String) : [], timeoutMs, onCrash: (e) => { const b = get(id); if (b && b.state !== 'DISCONNECTED' && b.state !== 'ISOLATED') isolate(b, e); } });
    const r = registerAdapter(ad); return r.ok ? { ...r, kind: 'stdio_jsonrpc', command: path.basename(command) } : r;
  };
  const listBridges = () => ({ ok: true, count: bridges.size, bridges: [...bridges.values()].map(view) });
  return { registerAdapter, attachStdioProcessAdapter, discover, connect, probe, capabilities, attach, snapshot, execute, verify, rollback, detach, listBridges };
}
