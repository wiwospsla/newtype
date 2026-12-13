// cage-app/compute_space_plan.mjs — 计算空间宿主的领域依赖图 + 预算/团队/期限方案求解 + 有向图展开（零依赖，从 hub 拆出以守 175 行上限）
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertBelief, retractPremise, snapshotBeliefs, loadBeliefStore, saveBeliefStore } from '../core/belief_digest.mjs';
import { addOpenLoop, closeLoop, saveClosureLedger, loadClosureLedger, CLOSURE_CONTRACT } from '../core/closure_ledger.mjs';
import { createEffectBus, emitEffects, drainTelemetryEffects } from '../core/effect_bus.mjs';
import { verifyClaims } from '../core/truth_grounding_gate.mjs';
import { signEvidence, verifyEvidence } from '../core/verified_seal.mjs';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { inferImplicature } from '../core/commonsense_frame.mjs';
import { represent, distinguish, relate, registerAction, deduce, createLogicalMind, exportThoughtShape, transformThoughtShape, ingestWorldFeedback } from '../core/logical_mind_kernel.mjs';
import { createWorldModel, executeShapeExtension } from '../core/world_model_bt.mjs';
import { negativeSpaceInvert } from '../core/goodview_ops_algebra.mjs';
import { createDesiredBlueprint, reconcileActualToDesired } from '../core/blueprint_reconciler.mjs';
import { amplifyDownward } from '../core/vsm_channels.mjs';
import { simulatePathsCounterfactual } from '../core/mental_simulator.mjs';
import { locateOnFiveD } from '../core/five_d_compass.mjs';
import { createBloomGate } from '../core/negative_space.mjs';
import { createFactSpaceApi } from './smart_context_engine.mjs';
const dig = (v) => { try { return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'); } catch { return crypto.createHash('sha256').update(String(v)).digest('hex'); } };
export const ROADMAP = [['L0', '需求地图/预算模型'], ['L1', '最小可玩垂直原型'], ['L2', '垂直切片'], ['L3', '独立完整版'], ['L4', '工业级大作']].map(([level, goal]) => ({ level, goal }));
// ── 领域依赖图 + 方案求解：预算/团队/期限真实改变推荐阶段、砍范围与优先级；游戏与操作系统用互不同构的真有向图 ──
const OWN = { p: 'product', a: 'architect', u: 'user', c: 'critic' };
const mkGraph = (rows) => rows.map(([id, name, requires, tier, effort, owners]) => ({ id, name, requires, tier, effort, owners: [...owners].map((k) => OWN[k]) }));
export const DOMAIN_GRAPHS = Object.freeze({
  game: { mult: [0.0002, 0.002, 0.02, 0.2, 1], nodes: mkGraph([['concept', '玩法与预算模型', [], 0, 3000, 'pu'], ['engine', '引擎内核/渲染', ['concept'], 0, 40000, 'a'], ['world', '开放世界流式加载', ['engine'], 1, 50000, 'a'], ['npc', 'NPC/AI 行为', ['world'], 1, 40000, 'au'], ['physics', '物理与载具', ['engine'], 1, 25000, 'a'], ['art', '美术管线', ['engine', 'concept'], 1, 60000, 'pu'], ['mission', '任务与叙事', ['npc', 'concept'], 2, 35000, 'pu'], ['audio', '音频与配乐', ['engine'], 2, 10000, 'u'], ['qa', 'QA 与平台认证', ['mission', 'physics', 'art'], 2, 30000, 'ac'], ['online', '联机服务', ['engine', 'qa'], 3, 20000, 'a']]) },
  os: { mult: [0.001, 0.01, 0.1, 0.4, 1], nodes: mkGraph([['boot', '引导与固件', [], 0, 1500, 'a'], ['kernel', '内核调度/IPC', ['boot'], 0, 6000, 'a'], ['mm', '内存管理', ['kernel'], 0, 5000, 'a'], ['irq', '中断与驱动框架', ['kernel'], 1, 8000, 'a'], ['abi', '系统调用 ABI', ['kernel', 'mm'], 1, 3000, 'ac'], ['fs', '文件系统', ['irq', 'mm'], 1, 7000, 'au'], ['shell', '用户态与 shell', ['abi', 'fs'], 1, 4000, 'u'], ['net', '网络栈', ['irq', 'abi'], 2, 9000, 'a'], ['sec', '安全模型/权限', ['abi', 'mm'], 2, 5000, 'c'], ['tool', '工具链与移植', ['abi'], 3, 8000, 'p']]) },
  generic: { mult: [0.15, 0.4, 1, 1, 1], nodes: mkGraph([['need', '需求与验收标准', [], 0, 5, 'pu'], ['design', '方案设计', ['need'], 0, 8, 'a'], ['build', '实现', ['design'], 1, 48, 'a'], ['verify', '验收', ['build', 'need'], 2, 10, 'uc']]) },
});
const DAY_RATE = 500; export const EFFICIENCY = 0.6;
const posNum = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 && v !== null && v !== '' ? Number(v) : d);
/** 预算：未给(undefined/null/空串)才算不设上限；显式 0 就是 0 预算，负数/非数字按 0 处理(不可被当成无限)。 */
const budgetCap = (v) => (v === undefined || v === null || v === '' ? Infinity : Number.isNaN(Number(v)) || Number(v) < 0 ? 0 : Number(v));
export function planProject(goal, { budget, teamSize, deadlineDays } = {}) {
  const domain = /操作系统|内核|\bOS\b|kernel/i.test(goal) ? 'os' : /GTA\s*\d|游戏|开放世界|\bgame\b/i.test(goal) ? 'game' : 'generic'; const g = DOMAIN_GRAPHS[domain];
  const team = posNum(teamSize, 3); const days = posNum(deadlineDays, 30); const cap = Math.min(team * days * EFFICIENCY, budgetCap(budget) / DAY_RATE);
  const stages = ROADMAP.map(({ level }, k) => { const nodes = g.nodes.filter((n) => n.tier <= k); const effort = Math.round(nodes.reduce((s, n) => s + n.effort, 0) * g.mult[k] * 100) / 100; return { level, nodes: nodes.map((n) => n.id), effort, feasible: effort <= cap }; });
  let rec = -1; stages.forEach((s, k) => { if (s.feasible) rec = k; }); while (rec > 0 && stages[rec - 1].nodes.length === stages[rec].nodes.length && stages[rec - 1].effort === stages[rec].effort) rec -= 1;
  const inc = rec >= 0 ? new Set(stages[rec].nodes) : new Set(); const order = []; const left = g.nodes.filter((n) => inc.has(n.id));
  while (left.length) { const ready = left.filter((n) => n.requires.every((r) => !inc.has(r) || order.includes(r))).sort((x, y) => x.tier - y.tier); const pick = ready[0] ?? left[0]; order.push(pick.id); left.splice(left.indexOf(pick), 1); }
  return { domain, teamSize: team, deadlineDays: days, budget: budget ?? null, capacity: Math.round(cap * 100) / 100, stages, feasible: rec >= 0, recommendedStage: rec >= 0 ? stages[rec].level : null, scopeCut: g.nodes.filter((n) => !inc.has(n.id)).map((n) => n.id), priorityOrder: order, reason: rec >= 0 ? '' : 'INSUFFICIENT_CAPACITY', graph: { nodes: g.nodes.map(({ id, name, requires, tier }) => ({ id, name, requires, tier })), edges: g.nodes.flatMap((n) => n.requires.map((r) => [r, n.id])) } };
}
/** 真有向图展开：upstream=传递前置，downstream=传递依赖者，lateral=与焦点共享直接前置但互不依赖的同级节点；roleImpacts 列出各角色在受影响节点上的归属。 */
export function expandNode(domain, focus) {
  const nodes = DOMAIN_GRAPHS[domain]?.nodes ?? []; const f = String(focus).toLowerCase(); const node = nodes.find((n) => n.id === f || n.name.toLowerCase().includes(f) || f.includes(n.id));
  if (!node) return { found: false, upstream: [], downstream: [], lateral: [], roleImpacts: {} };
  const up = (id, acc = new Set()) => { for (const r of nodes.find((n) => n.id === id).requires) if (!acc.has(r)) { acc.add(r); up(r, acc); } return acc; }; const upstream = [...up(node.id)];
  const downstream = nodes.filter((n) => n.id !== node.id && up(n.id).has(node.id)).map((n) => n.id);
  const lateral = nodes.filter((n) => n.id !== node.id && !upstream.includes(n.id) && !downstream.includes(n.id) && n.requires.some((r) => node.requires.includes(r))).map((n) => n.id);
  const touched = nodes.filter((n) => [node.id, ...upstream, ...downstream, ...lateral].includes(n.id));
  return { found: true, node: node.id, upstream, downstream, lateral, roleImpacts: Object.fromEntries(Object.values(OWN).map((r) => [r, touched.filter((n) => n.owners.includes(r)).map((n) => n.id)])) };
}

const sha256 = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest('hex');
const sovFail = (failedStage, error) => ({ ok: false, failedStage, error, committed: false });
/** 与 virtual_commander_engine 同协议的跨进程文件锁（wx 排他创建 <file>.lock，超 10s 视为陈旧回收，等待上限 15s 抛 COMMANDER_LOCK_BUSY）。 */
function withStateLock(file, fn) {
  const lockF = `${file}.lock`; const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); const t0 = Date.now(); let fd;
  while (fd === undefined) { try { fd = fs.openSync(lockF, 'wx'); } catch (e) { if (e?.code !== 'EEXIST') throw e; try { if (Date.now() - fs.statSync(lockF).mtimeMs > 10000) fs.unlinkSync(lockF); } catch { /* 他人已回收 */ } if (Date.now() - t0 > 15000) throw new Error('COMMANDER_LOCK_BUSY'); nap(5); } }
  try { return fn(); } finally { fs.closeSync(fd); try { fs.unlinkSync(lockF); } catch { /* 已清 */ } }
}
/** 阶段 4 人类主权门禁：持锁后、executor 之前实时读盘 dataDir/commander_state.json（绝不读内存快照）。顺序：紧停 > 授权存在 > 目标漂移 > 授权有效/撤权/范围 > 不可逆令牌（校验通过即在锁内原子标记已消费）。返回 null 表示放行。 */
function sovereigntyGate(dir, { action, irreversible, sovereignty: sv }) {
  if (!sv || typeof sv !== 'object' || sv.enforceSovereignty === false) return null; // 未传主权上下文：阶段 3 原样行为
  const file = path.join(dir, 'commander_state.json'); const bad = () => sovFail('sovereignty_authority', 'GRANT_INVALID_OR_REVOKED'); let st;
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return bad(); } // 无主权账本/坏盘：fail-closed
  if (st === null || typeof st !== 'object' || Array.isArray(st)) return bad();
  if (st.takenOver === true) return sovFail('sovereignty_halt', 'HUMAN_EMERGENCY_STOP_ACTIVE');
  const gid = typeof sv.grantId === 'string' ? sv.grantId : ''; const g = gid && st.grants && Object.hasOwn(st.grants, gid) ? st.grants[gid] : null;
  if (!g || g.confirmedByHuman !== true || g.humanProofVerified !== true) return bad();
  let key; try { key = fs.readFileSync(path.join(dir, 'sovereignty_secret.key'), 'utf8').trim(); } catch { return bad(); } if (!/^[0-9a-f]{64}$/.test(key)) return bad(); // 无可信密钥：fail-closed
  const hm = (...p) => crypto.createHmac('sha256', key).update(p.map(String).join('\0')).digest('hex');
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (!same(g.sovSeal, hm('grant', g.grantId, g.goalDigest, g.expiresAt, JSON.stringify(g.allowedActions), JSON.stringify(g.allowedScope))) || g.grantId !== gid) return bad(); // 授权记录 HMAC 签章复核，不轻信账本自带字段
  const digest = sha256(sv.goal); const active = typeof st.activeGoalDigest === 'string' ? st.activeGoalDigest : '';
  if (g.goalDigest !== digest || (active && active !== digest)) return sovFail('sovereignty_goal_drift', 'HUMAN_GOAL_OVERRIDDEN_OR_DRIFTED');
  const has = (list, v) => Array.isArray(list) && list.includes(v);
  if (g.revoked === true || has(st.revokedGrants, gid) || !(Date.now() < Number(g.expiresAt)) || !has(g.allowedActions, action) || !has(g.allowedScope, sv.scope)) return bad();
  if (irreversible === true) {
    const c = typeof sv.confirmToken === 'string' && st.irreversibleConfirmations && Object.hasOwn(st.irreversibleConfirmations, sv.confirmToken) ? st.irreversibleConfirmations[sv.confirmToken] : null;
    const badTok = () => sovFail('sovereignty_irreversible_confirm', 'INVALID_OR_CONSUMED_CONFIRM_TOKEN');
    if (!c || c.confirmedByHuman !== true || c.humanProofVerified !== true || !same(c.sovSeal, hm('confirm', c.confirmToken, c.grantId, c.effectId, c.goalDigest, c.action, c.scope, c.expiresAt)) || c.consumed === true || !(Date.now() < Number(c.expiresAt)) || c.grantId !== gid || c.action !== action || c.scope !== sv.scope || c.goalDigest !== digest || c.effectId !== sv.effectId) return badTok();
    // 单次消费：与 engine 共用 commander_state.json.lock 跨进程锁，持锁内重读最新账本再标记，绝不用旧快照覆盖他进程的紧停；账本此刻坏/紧停/已被消费/落盘失败均不执行
    try { if (!withStateLock(file, () => { const cur = JSON.parse(fs.readFileSync(file, 'utf8')); const cc = cur?.irreversibleConfirmations && Object.hasOwn(cur.irreversibleConfirmations, sv.confirmToken) ? cur.irreversibleConfirmations[sv.confirmToken] : null; if (cur?.takenOver === true || !cc || cc.consumed === true || cc.sovSeal !== c.sovSeal) return false; cc.consumed = true; cc.consumedAt = Date.now(); writeJsonAtomic(file, cur); return true; })) return badTok(); } catch { return badTok(); }
  }
  return null;
}
/** 模块级共享：dbPath -> Set<ownerId>。本进程内任一实例释放失败的孤儿租约都登记于此，使实例 A 废弃后同进程新建的实例 B 也能经 path/PID/owner_id 三重校验在事务内 CAS 接管；未登记的同 PID 活锁不在其中，仍报 LOCK_BUSY。 */
const pendingRelease = new Map();
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 全流程持锁：node:sqlite DatabaseSync(converged_effects.lock.db, WAL, busy_timeout=5000) 的 lock_lease 表。抢锁/死 PID 回收均在 BEGIN IMMEDIATE 事务内完成：INSERT OR IGNORE 成功即得锁，否则读当前租约，活 PID 绝不回收(即使超时)，死 PID 或无有效 PID 且超 staleLockMs 才用 CAS(WHERE owner_id=观测值)接管；释放永远 DELETE ... WHERE owner_id=自己，绝不误删他人新锁。 */
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
const isBusy = (e) => [5, 6].includes(Number(e?.errcode) & 0xff) || /database is locked|SQLITE_BUSY/i.test(String(e?.message));
const tryAcquire = (db, ownerId, dbPath, staleLockMs) => {
  db.exec('BEGIN IMMEDIATE'); let took = null;
  try {
    let got = db.prepare("INSERT OR IGNORE INTO lock_lease (slot, owner_id, pid, at_ms) VALUES ('main', ?, ?, ?)").run(ownerId, process.pid, Date.now()).changes === 1;
    if (!got) {
      const cur = db.prepare("SELECT owner_id, pid, at_ms FROM lock_lease WHERE slot='main'").get(); const hasPid = Number(cur?.pid) > 0; // 有效 pid 以存活为准；无有效 pid 才按超时
      const orphan = !!cur && Number(cur.pid) === process.pid && !!pendingRelease.get(dbPath)?.has(cur.owner_id); // 本进程上次释放失败的残留，而非仍在临界区的活锁
      if (!cur || orphan || (hasPid ? !pidAlive(Number(cur.pid)) : Date.now() - Number(cur.at_ms) > staleLockMs)) got = cur ? db.prepare("UPDATE lock_lease SET owner_id=?, pid=?, at_ms=? WHERE slot='main' AND owner_id=?").run(ownerId, process.pid, Date.now(), cur.owner_id).changes === 1 : false;
      if (got && orphan) took = cur.owner_id;
    }
    db.exec('COMMIT'); if (took) { const s = pendingRelease.get(dbPath); s.delete(took); if (!s.size) pendingRelease.delete(dbPath); } // 提交成功后才清除登记
    return got;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务已结束 */ } throw e; }
};
/** 释放：仅 DELETE ... WHERE owner_id=自己；有界重试(最多 6 次重试，每次退避 25ms)，仍失败绝不静默：登记故障并记入 pendingRelease，供本进程下次抢锁在事务内原子接管。 */
const release = (db, ownerId, dbPath) => {
  for (let i = 0; ; i += 1) {
    try { db.prepare("DELETE FROM lock_lease WHERE slot='main' AND owner_id=?").run(ownerId); return; } catch (e) {
      if (i >= 6) { noteFault('compute_space_plan.unlock', e, null); if (!pendingRelease.has(dbPath)) pendingRelease.set(dbPath, new Set()); pendingRelease.get(dbPath).add(ownerId); return; }
      sleepMs(25);
    }
  }
};
/** 导出的跨进程原子互斥锁（零 TOCTOU）：dbPath 为 node:sqlite 锁库路径，fn 在持锁内同步执行。opts: { staleLockMs=60000, lockWaitMs=30000 }；等待超时抛 LOCK_BUSY。 */
export function withAtomicSqliteLock(dbPath, fn, { staleLockMs = 60000, lockWaitMs = 30000 } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true }); const ownerId = crypto.randomUUID(); const db = new DatabaseSync(dbPath); let held = false;
  try {
    db.exec('PRAGMA busy_timeout=5000'); db.exec('PRAGMA journal_mode=WAL'); db.exec('CREATE TABLE IF NOT EXISTS lock_lease (slot TEXT PRIMARY KEY, owner_id TEXT NOT NULL, pid INTEGER NOT NULL, at_ms INTEGER NOT NULL)');
    for (const t0 = Date.now(); ; sleepMs(10)) { try { held = tryAcquire(db, ownerId, dbPath, staleLockMs); } catch (e) { if (!isBusy(e)) throw e; } if (held) break; if (Date.now() - t0 >= lockWaitMs) throw new Error('LOCK_BUSY'); }
    return fn();
  } finally { if (held) release(db, ownerId, dbPath); try { db.close(); } catch { /* 已关 */ } }
}
/** 阶段 3A 统一施工链：幂等消费 -> 验真(不可逆前置) -> 签章 -> 账本；任一环失败返回 { ok:false, failedStage, committed:false }，错误经验撤回后重载仍生效。 */
export function createConvergedRuntime({ dataDir: baseDir, staleLockMs = 60000, lockWaitMs = 30000 } = {}) {
  const bus = createEffectBus(); const executed = new Map(); const committed = new Map();
  const fail = (failedStage, error) => ({ ok: false, failedStage, error: String(error?.message ?? error).slice(0, 200), committed: false });
  const dirOf = (d) => path.resolve(d ?? baseDir ?? os.tmpdir());
  const readTable = (store) => { if (!fs.existsSync(store)) return {}; const t = JSON.parse(fs.readFileSync(store, 'utf8')); if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new Error('shape'); return t; };
  const withLock = (dir, fn) => withAtomicSqliteLock(path.join(dir, 'converged_effects.lock.db'), fn, { staleLockMs, lockWaitMs });
  const dispatchEffectWithVerdict = ({ effectId, action, payload, claims = [], world = {}, dataDir, executor, irreversible = false, reconciledOutput, reconciledReceipt, sovereignty } = {}) => {
    if (typeof effectId !== 'string' || !effectId.trim() || typeof executor !== 'function') return fail('input', 'effectId/executor 缺失');
    const dir = dirOf(dataDir); const memKey = `${dir}\0${effectId}`; const requestDigest = dig({ action, payload, irreversible });
    const mismatch = (h) => typeof h?.requestDigest === 'string' && h.requestDigest !== requestDigest;
    const conflict = () => ({ ok: false, failedStage: 'idempotency_conflict', error: 'IDEMPOTENCY_REQUEST_MISMATCH', committed: false });
    if (committed.has(memKey)) { const hit = committed.get(memKey); return mismatch(hit) ? conflict() : { ...hit, idempotentReplay: true }; }
    try { return withLock(dir, () => runLocked(dir, memKey, requestDigest, mismatch, conflict, { effectId, action, payload, claims, world, executor, irreversible, reconciledOutput, reconciledReceipt, sovereignty })); } catch (e) { return fail('idempotency_store', e); }
  };
  const runLocked = (dir, memKey, requestDigest, mismatch, conflict, { effectId, action, payload, claims, world, executor, irreversible, reconciledOutput, reconciledReceipt, sovereignty }) => {
    const store = path.join(dir, 'converged_effects.json'); let table = {};
    try { table = readTable(store); } catch { return fail('idempotency_store', 'CONVERGED_EFFECTS_CORRUPT'); } // 坏盘 fail-closed：不执行、不覆写
    const save = () => writeJsonAtomic(store, table);
    const dropEntry = () => { delete table[effectId]; if (Object.keys(table).length === 0) { try { fs.unlinkSync(store); } catch { /* 本就不存在 */ } } else save(); };
    let output; let haveOutput = false;
    if (Object.hasOwn(table, effectId)) {
      const hit = table[effectId]; if (mismatch(hit)) return conflict();
      if (hit?.status !== 'pending' && hit?.status !== 'executing') { committed.set(memKey, hit); return { ...hit, idempotentReplay: true }; }
      if (typeof hit.outputDigest === 'string' && Object.hasOwn(hit, 'output') && dig(hit.output) === hit.outputDigest) { output = hit.output; haveOutput = true; } // 签章后崩溃：复用已持久化 output，绝不再跑 executor
      else if (hit.status === 'executing' && hit.irreversible === true) {
        const rc = reconciledReceipt !== undefined ? reconciledReceipt : reconciledOutput; // 裸值 reconciledOutput 一律按无效回执处理
        if (rc === undefined) return { ok: false, failedStage: 'recovery_uncertain_irreversible', error: 'IRREVERSIBLE_EXECUTION_UNCERTAIN_NEED_RECONCILE', committed: false };
        const okRc = rc !== null && typeof rc === 'object' && !Array.isArray(rc) && rc.verifiedByHost === true && rc.effectId === effectId && rc.requestDigest === requestDigest && typeof rc.evidenceRef === 'string' && rc.evidenceRef.trim() !== '' && rc.output !== undefined;
        if (!okRc) return { ok: false, failedStage: 'reconcile_receipt_invalid', error: 'INVALID_RECONCILE_RECEIPT', committed: false };
        output = rc.output; haveOutput = true; // 结构化对账回执：宿主已核验且绑定 effectId/requestDigest
      }
    }
    const cached = executed.get(memKey);
    if (!haveOutput && cached && cached.requestDigest === requestDigest) { output = cached.output; haveOutput = true; } // 缓存严格绑定 requestDigest
    const truth0 = () => verifyClaims(claims, world);
    let truth = null;
    if (irreversible === true) { truth = truth0(); if (truth.status !== 'PASS') return { ...fail('truth_grounding_gate', truth.summary), truth }; } // 不可逆：先验真，executor 绝不先跑
    if (!haveOutput) {
      const sov = sovereigntyGate(dir, { action, irreversible, sovereignty: sovereignty && typeof sovereignty === 'object' ? { ...sovereignty, effectId } : sovereignty }); if (sov) return sov; // 人类主权门禁：被拦则 executor 0 次、不落占位
      try { table[effectId] = { status: 'executing', effectId, requestDigest, irreversible: irreversible === true, startedAt: Date.now() }; save(); } catch (e) { return fail('idempotency_store', e); } // 执行前持久占位
      try {
        const res = executor({ effectId, action, payload });
        if (res && typeof res.then === 'function') { try { res.then(null, () => {}); } catch { /* 忽略 */ } if (irreversible !== true) { try { dropEntry(); } catch { /* 尽力 */ } } return fail('executor', 'ASYNC_EXECUTOR_NOT_SUPPORTED'); }
        if (res === false || (res && typeof res === 'object' && (res.ok === false || (typeof res.error === 'string' && res.error.trim())))) { try { dropEntry(); } catch { /* 尽力 */ } return fail('executor', (res && typeof res.error === 'string' && res.error.trim()) || 'EXECUTOR_RETURNED_FALSE'); }
        output = res;
      } catch (e) { if (irreversible !== true) { try { dropEntry(); } catch { /* 尽力 */ } } return fail('executor', e); } // 不可逆抛错：副作用未知，保留 executing 占位
    }
    executed.set(memKey, { requestDigest, output });
    const outputDigest = dig(output);
    try { table[effectId] = { status: 'pending', effectId, requestDigest, irreversible: irreversible === true, startedAt: table[effectId]?.startedAt ?? Date.now(), output, outputDigest }; save(); } catch (e) { return fail('idempotency_store', e); } // 执行回执立即落盘：之后任何崩溃都不再重跑 executor
    const em = emitEffects(bus, `converged:${action ?? 'unknown'}`, { effects: [{ kind: 'TELEMETRY', key: effectId, value: { action, outputDigest } }] });
    if (em.accepted !== 1) return fail('effect_bus', 'EFFECT_REJECTED');
    const drained = drainTelemetryEffects(bus); const consumption = bus.consumed.findLast((x) => x.key === effectId);
    if (!consumption || !Object.hasOwn(drained, effectId)) return fail('effect_bus', 'NOT_CONSUMED');
    truth ??= truth0(); if (truth.status !== 'PASS') return { ...fail('truth_grounding_gate', truth.summary), truth };
    let seal; let ledgerEntry;
    try {
      const body = JSON.stringify({ effectId, action, outputDigest, truthStatus: truth.status });
      const rec = signEvidence(dir, { claim: body, docId: effectId, docContent: body });
      const v = verifyEvidence(dir, rec, { actualClaim: body, actualDocContent: body });
      if (v.status !== 'GREEN') return fail('verified_seal', v.reason);
      seal = { record: rec, verdict: v, body };
    } catch (e) { return fail('verified_seal', e); }
    try {
      const file = path.join(dir, CLOSURE_CONTRACT.file); const led = loadClosureLedger(file);
      if (led.corrupt === true) return fail('closure_ledger', 'LEDGER_CORRUPT');
      ledgerEntry = led.closed.find((x) => x.id === effectId); // 恢复路径：上次账本已落盘但未标 committed
      if (!ledgerEntry) {
        const o = addOpenLoop(led, { id: effectId, title: String(action ?? effectId), verbatimRef: effectId, weight: 'NORMAL' }); if (!o.ok) return fail('closure_ledger', o.error);
        const c = closeLoop(led, effectId, { evidenceRef: seal.record.evidence.sig, note: outputDigest }); if (!c.ok) return fail('closure_ledger', c.error);
        const s = saveClosureLedger(file, led); if (!s.ok) return fail('closure_ledger', s.error);
        ledgerEntry = led.closed.find((x) => x.id === effectId);
      }
    } catch (e) { return fail('closure_ledger', e); }
    const out = { ok: true, effectId, consumption, truth, seal, ledgerEntry, committed: true, status: 'committed', requestDigest };
    try { table[effectId] = out; save(); } catch (e) { return fail('idempotency_store', e); } committed.set(memKey, out); // 持锁原子改为 committed
    return out;
  };
  const beliefFile = (d) => path.join(dirOf(d), 'experience_beliefs.json');
  const recordExperienceBelief = ({ expId, action, weight = 1, dataDir } = {}) => {
    try { const f = beliefFile(dataDir); const s = loadBeliefStore(f); const r = assertBelief(s, { id: expId, claim: JSON.stringify({ action, weight }), scope: `exp:${expId}`, verbatimRef: `exp:${expId}`, now: Date.now() }); if (!r.ok) return r; saveBeliefStore(f, s); return { ok: true, expId }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
  };
  const retractExperienceAndReflect = ({ expId, reason = '', dataDir } = {}) => {
    try { const f = beliefFile(dataDir); const s = loadBeliefStore(f); const r = retractPremise(s, expId, Date.now()); if (!r.ok) return r; s.beliefs[expId].retractReason = String(reason); saveBeliefStore(f, s); return { ok: true, expId, retractedIds: r.retractedIds, history: snapshotBeliefs(s).history.length }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
  };
  const chooseNextActionWithReflection = ({ task: t = '', candidates = [], dataDir } = {}) => {
    const s = loadBeliefStore(beliefFile(dataDir)); const parse = (b) => { try { return JSON.parse(b.claim); } catch { return null; } };
    const score = new Map(); for (const b of Object.values(s.active)) { const c = parse(b); if (c && candidates.includes(c.action)) score.set(c.action, (score.get(c.action) ?? 0) + Number(c.weight || 0)); }
    const best = [...score.entries()].sort((a, b) => b[1] - a[1])[0];
    const retracted = Object.values(s.beliefs).filter((b) => b.validTo !== null && b.retractReason !== undefined && candidates.includes(parse(b)?.action));
    const action = best ? best[0] : (candidates.includes('safe_verify_first') ? 'safe_verify_first' : candidates[0] ?? null);
    const hit = !best && retracted[0];
    return { ok: action !== null, action, task: String(t).slice(0, 200), basis: best ? `exp_active:${best[0]}` : 'default_safe', reflectionReason: hit ? `经验 ${hit.id} 已撤回（${hit.retractReason}），不再加权 ${parse(hit).action}，改走 ${action}` : null };
  };
  return { dispatchEffectWithVerdict, recordExperienceBelief, retractExperienceAndReflect, chooseNextActionWithReflection };
}

/** Batch 5C 形状延伸闭环（连续多轮）：主体思维 → 形状导出(可选变换) → 活行为树执行 → 世界对账反馈 → 回灌主体 → 下一轮。
 *  传入 shape 键（含 null）即断开形状传递：不回退到 exportThoughtShape，executeShapeExtension 必返 INVALID_THOUGHT_SHAPE。
 *  每轮完整传递 goal / actualObserver / transform / handlers / worldModel；每轮 execution.ok 为假即停并穿透错误；rounds[] 记录全轨迹。
 *  归因不唯一（ambiguousCause）或无法归因的偏差：停止并写明 stopReason，绝不替主体猜一个前提撤回。 */
export function runShapeExtensionLoop(args = {}) {
  const { mind = createLogicalMind(), worldModel = createWorldModel(), handlers = {}, actualObserver = null, transform = null } = args;
  const maxRounds = args.maxRounds ?? 2;
  if (!Number.isInteger(maxRounds) || maxRounds < 1) return { ok: false, error: 'INVALID_MAX_ROUNDS', stage: 'args', rounds: [] };
  const goal = args.goal ?? mind.W?.goal ?? null;
  let shape = Object.hasOwn(args, 'shape') ? args.shape : exportThoughtShape(mind, { goal });
  const rounds = [];
  let first = null;
  let stopReason = 'MAX_ROUNDS_REACHED';
  const view = (extra) => ({
    shape: first, execution: rounds[0]?.execution ?? null, feedbackResult: rounds[0]?.feedbackResult ?? null,
    nextExecution: rounds[1]?.execution ?? null, rounds, goal, ...extra,
  });
  for (let round = 1; round <= maxRounds; round++) {
    if (transform) {
      const t = transformThoughtShape(shape, transform);
      if (!t.ok) return view({ ok: false, error: t.error, stage: 'transform', failedRound: round });
      shape = t.shape;
    }
    if (round === 1) first = shape;
    const execution = executeShapeExtension(shape, { worldModel, handlers, actualObserver });
    const rec = { round, goal, shapeDigest: shape?.shapeDigest ?? null, execution, feedbackResult: null };
    rounds.push(rec);
    if (!execution.ok) {
      return view({ ok: false, error: execution.error ?? execution.reason ?? 'EXECUTION_FAILED', stage: 'execute', failedRound: round });
    }
    const fb = execution.feedback;
    if (!fb || fb.match !== false) { stopReason = fb ? 'PREDICTION_MATCHED' : 'NO_FEEDBACK'; break; }
    if (fb.contradictedPremiseId === null && fb.ambiguousCause !== true) { stopReason = 'UNATTRIBUTED_MISMATCH'; break; }
    const feedbackResult = ingestWorldFeedback(mind, { ...fb, goal });
    rec.feedbackResult = feedbackResult;
    if (!feedbackResult.ok) return view({ ok: false, error: feedbackResult.error, stage: 'ingest', failedRound: round });
    if (!feedbackResult.revised) { stopReason = feedbackResult.reason ?? 'NOT_REVISED'; break; }
    shape = feedbackResult.nextShape;
  }
  return view({ ok: true, stopReason, converged: stopReason === 'PREDICTION_MATCHED' });
}
/** 生产入口：构造形状闭环标准输入（两条可推演规则的主体思维 + 对应世界模型），供审计器经本入口驱动而不直调 core。 */
export function runStandardShapeExtensionLoop(overrides = {}) {
  const M = createLogicalMind(); for (const id of ['A', 'B', 'C', 'D']) represent(M, { id, predicate: id, isBaseEvidence: id === 'A' || id === 'C' });
  relate(M, { id: 'r1', from: 'A', to: 'B' }); relate(M, { id: 'r2', from: 'C', to: 'D' }); registerAction(M, { id: 'r1', utility: 2, cost: 0 }); registerAction(M, { id: 'r2', utility: 1, cost: 0 }); deduce(M);
  const wm = createWorldModel({ A: true, C: true }).defineRule('r1', { pre: { A: true }, effect: { B: true } }).defineRule('r2', { pre: { C: true }, effect: { D: true } });
  return runShapeExtensionLoop({ mind: M, worldModel: wm, ...overrides });
}

// ── Batch 5D：5 级神经行为秩序 × 3D 意图双嘴(H=B-P) × 合法行为六要素 I∧G∧P∧C∧V∧T ──
export const SIX_FACTORS = Object.freeze([['I', 'intention'], ['G', 'goalContribution'], ['P', 'permission'], ['C', 'consistency'], ['V', 'verification'], ['T', 'traceability']]);
export const STANDARD_BOUNDARY = Object.freeze(['X:object', 'X:role', 'X:scene', 'Y:motive', 'Y:goal', 'Y:task', 'Y:evidence', 'Z:premise', 'Z:boundary', 'Z:exception', 'Z:acceptance']);
const ANOMALY_ROUTES = Object.freeze({
  timeout: ['L1', 'bounded_retry', false], prediction_error: ['L2', 'local_correction', false], permission_changed: ['L3', 're_gate_nogo', false],
  plan_invalidated: ['L4', 'replan_intent_space', false], irreversible_risk: ['L5', 'emergency_stop_human_verdict', true], goal_conflict: ['L5', 'emergency_stop_human_verdict', true],
});
/** 异常逐级上行：每类异常只由对应层处理；未知类型保守上交 L5 人类裁决，绝不吞掉。 */
export function routeNeuralAnomaly({ kind, detail = null } = {}) {
  const r = Object.hasOwn(ANOMALY_ROUTES, kind) ? ANOMALY_ROUTES[kind] : ['L5', 'emergency_stop_human_verdict', true];
  return { kind: kind ?? null, detail, known: Object.hasOwn(ANOMALY_ROUTES, kind), handledBy: r[0], action: r[1], escalatedToHuman: r[2] };
}
/** 按异常真实语义分级：显式 kind/code 优先，再看消息关键词；无法识别返回 unknown_executor_error（路由器上交 L5，绝不降 L1）。 */
const classifyExecutorError = (e) => {
  const parts = [e?.kind, e?.code, e?.message ?? (typeof e === 'string' ? e : '')].map((x) => String(x ?? '').trim());
  const t = parts.join(' ');
  if (/irreversible|goal_conflict|risk|不可逆|风险|目标冲突/i.test(t)) return /goal_conflict|目标冲突/i.test(t) ? 'goal_conflict' : 'irreversible_risk';
  if (/permission_changed|EACCES|EPERM|permission|unauthorized|forbidden/i.test(t)) return 'permission_changed';
  if (/plan_invalid/i.test(t)) return 'plan_invalidated';
  if (/ETIMEDOUT|timeout|timed out/i.test(t)) return 'timeout';
  if (parts.some((x) => x === 'prediction_error')) return 'prediction_error';
  return 'unknown_executor_error';
};
const isPlainObj = (v) => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const factorBad = (k, v) => (k === 'permission' && !(v === true || (isPlainObj(v) && v.allowed === true && v.revoked !== true))) || (k === 'consistency' && isPlainObj(v) && (v.ok === false || v.consistent === false));
const hasEvidence = (r) => [r?.evidence, r?.receipt].some((v) => (typeof v === 'string' ? v.trim() !== '' : v && typeof v === 'object' ? Object.keys(v).length > 0 : false));
const blocked = (blockedAt, error, extra = {}) => ({ ok: false, blockedAt, error, toolCalls: 0, ...extra });
const hasVal = (v) => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' && v.trim() !== 'false' : Boolean(v));
/** 三轴铺点：intentPoints = { X:[..], Y:[..], Z:[..] }，点名统一成 "轴:名"。 */
const layPoints = (pts) => ['X', 'Y', 'Z'].flatMap((ax) => (Array.isArray(pts?.[ax]) ? pts[ax] : []).map((n) => `${ax}:${String(n).trim()}`).filter((s) => s.length > 2));
/** 生产入口：L5 禁越级 → L4 铺点补洞(H=B-P) → L3 基底节 NoGo → L4 下嘴下放 → L2 预测 → L1 执行(executor) → 对账 Residual → 验收。 */
export function runNeuralIntentGovernance(o = {}) {
  const { callerLevel = 'L4', directL1ToolCall = false, goal = '', utterance = '', intentPoints = {}, userInput = null, requiredBoundaryPoints = null, candidateAction = null, executor = null, verifier = null, expectedEntities = null, capabilityScope = [], taboos = [] } = o ?? {};
  if (callerLevel === 'L5' && directL1ToolCall === true) return blocked('L5_VIOLATION', 'L5_CANNOT_CALL_L1_DIRECTLY');
  const gateConflicts = intentConflicts(o?.intent, [userInput, utterance, goal]); // Batch 5F 意图门：矛盾硬约束先于一切，executor 一次都不调
  if (gateConflicts.length) return blocked('L4_INTENT_CONFLICT', 'CONTRADICTORY_HARD_CONSTRAINTS', { conflicts: gateConflicts });
  const P = [...new Set(layPoints(normalizeIntentPoints(intentPoints, userInput)))];
  const B = [...new Set([...STANDARD_BOUNDARY, ...(Array.isArray(requiredBoundaryPoints) ? requiredBoundaryPoints.map(String) : [])])]; // 标准 X/Y/Z 基线不可缩减，调用方只能扩严
  const inv = negativeSpaceInvert({ universe: B, present: P, top: B.length });
  const pset = new Set(P); const H = B.filter((x) => !pset.has(x));
  if (!inv.ok || H.length !== inv.absent.length) return blocked('L4_VOID_CHECK', inv.error ?? 'HOLE_COMPUTE_MISMATCH', { holes: H });
  if (H.length > 0) return blocked('L4_VOID_CHECK', 'INTENT_SPACE_HOLES_UNFILLED', { holes: H, boundary: B, laid: P });
  const act = candidateAction && typeof candidateAction === 'object' ? candidateAction : {};
  const missingFactors = SIX_FACTORS.filter(([, f]) => !hasVal(act[f]) || factorBad(f, act[f])).map(([k]) => k);
  if (missingFactors.length) return blocked('L3_BASAL_GANGLIA', 'SIX_FACTORS_INCOMPLETE', { gate: 'NoGo', missingFactors });
  const g = String(goal || utterance || '').trim();
  const down = amplifyDownward(g, { targetOutputs: [act.id ?? act.intention], capabilityScope, taboos });
  if (!down.ok) return blocked('L4_AMPLIFY_DOWN', down.error, { gate: 'Go' });
  const sim = simulatePathsCounterfactual({ candidatePaths: [{ id: String(act.id ?? act.intention), steps: [{ action: String(act.intention), post: [String(act.goalContribution)] }] }], tabooPatterns: taboos, receiptHistory: o.receiptHistory, maxRisk: o.maxRisk ?? 0.6 }); // Batch 5I：脑内反事实预演，命中禁区/不可逆/高风险→NoGo 且 executor 零调用
  if (sim.verdict !== 'WINNER') return blocked('L3_MENTAL_SIMULATOR', 'COUNTERFACTUAL_PRUNED', { gate: 'NoGo', pruned: sim.prunedReasons });
  const intentId = `intent:${dig([g, act.intention]).slice(0, 12)}`;
  const downlink = { intentId, quote: String(utterance || g), globalConstraints: taboos, authorizationBoundary: act.permission, acceptanceSlice: act.verification, commit: down };
  if (typeof executor !== 'function') return blocked('L1_NO_EXECUTOR', 'EXECUTOR_REQUIRED', { gate: 'Go' });
  const prediction = { entities: (Array.isArray(expectedEntities) && expectedEntities.length ? expectedEntities : [act.id ?? intentId]).map(String) };
  let toolCalls = 1; let result;
  try { result = executor(downlink); } catch (e) { return { ok: false, gate: 'Go', status: 'ANOMALY', toolCalls, anomaly: routeNeuralAnomaly({ kind: classifyExecutorError(e), detail: String(e?.message ?? e) }), downlink }; }
  const desired = createDesiredBlueprint({ id: intentId, goal: g, entities: prediction.entities });
  const rec = reconcileActualToDesired(desired, { selfLocation: intentId, actualEntities: Array.isArray(result?.actualEntities) ? result.actualEntities : [] });
  const residual = rec.ok ? [...rec.missingIds.map((id) => `MISSING:${id}`), ...rec.driftIds.map((id) => `DRIFT:${id}`), ...rec.orphanIds.map((id) => `ORPHAN:${id}`)] : ['RECONCILE_FAILED'];
  let verified = false; try { if (typeof verifier === 'function') { const v = verifier(result, downlink); verified = v?.ok === true && hasEvidence(v); } } catch { verified = false; }
  if (!verified) residual.push('UNVERIFIED_ACCEPTANCE');
  const base = { gate: 'Go', toolCalls, intentId, downlink, predictionError: rec.ok ? rec.D : 1, Residual: residual, holes: H };
  if (residual.length) return { ok: false, status: 'RESIDUAL', anomaly: routeNeuralAnomaly({ kind: 'prediction_error', detail: residual }), ...base };
  return { ok: true, status: 'DONE', evidence: { resultDigest: dig(result), reconciled: rec.stage }, ...base };
}

// ── Batch 5E：三轴点位输入归一化（兼容普通 {X,Y,Z} 对象与精确键数组） ──
const STD_NAMES = (ax) => STANDARD_BOUNDARY.filter((p) => p.startsWith(ax + ':')).map((p) => p.slice(2));
/** 语义槽位词表：每条输入只点亮它语义上对得上的槽位，对不上的（如 '随便'）不点亮任何槽位。 */
const SLOT_KW = {
  X: { object: /文件|模块|对象|数据|账本|代码|[\w-]+\.(?:mjs|js|ts|py|json)\b|\//, role: /用户|角色|AI|管理员|人员/i, scene: /场景|本地|端到端|接盘|运行/ },
  Y: { motive: /为什么|动机|目的|防止/, goal: /目标|修好|实现|记账|完成/, task: /任务|步骤|补齐|删除|统计|删/, evidence: /证据|回执|日志|测试输出/ },
  Z: { premise: /前提|假设|依赖|初始/, boundary: /边界|禁止|严禁|不许|限制|约束/, exception: /异常|报错|失败|回滚|断电|崩溃/, acceptance: /验收|测试|通过|覆盖|断言/ },
};
const slotsOf = (ax, v) => { // 返回该条输入命中的槽位名；精确键 'Z:boundary' / 'boundary' / {slot,text} 直接命中
  const names = STD_NAMES(ax);
  if (isPlainObj(v) && typeof v.slot === 'string') { const k = v.slot.trim().replace(new RegExp('^' + ax + ':'), ''); return names.includes(k) ? [k] : []; }
  const t = String(v ?? '').trim(); if (t === '' || t === 'false') return [];
  const bare = t.replace(new RegExp('^' + ax + ':'), ''); if (names.includes(bare)) return [bare];
  return names.filter((n) => SLOT_KW[ax]?.[n]?.test(t));
};
/** 按语义槽位归一：某轴只有被语义命中的槽位才算已填，不再「有任意 1 条就点亮整轴」；普通数组里的无前缀字符串按语义分发到各轴。 */
export function normalizeIntentPoints(intentPoints, userInput) {
  const axes = ['X', 'Y', 'Z'];
  const fromArr = (arr) => Object.fromEntries(axes.map((ax) => [ax, arr.filter((v) => { const t = isPlainObj(v) ? String(v.slot ?? '') : String(v ?? ''); const pre = axes.find((x) => t.startsWith(x + ':')); return pre ? pre === ax : true; })]));
  let src = intentPoints;
  if (Array.isArray(src)) src = fromArr(src);
  const empty = (v) => !isPlainObj(v) || axes.every((ax) => !Array.isArray(v[ax]) || v[ax].length === 0);
  if (empty(src) && isPlainObj(userInput)) src = userInput; // 自然语言 userInput 不臆造点位，只接受结构化对象
  if (!isPlainObj(src)) return {};
  const out = {};
  for (const ax of axes) { const hit = new Set((Array.isArray(src[ax]) ? src[ax] : []).flatMap((v) => slotsOf(ax, v))); out[ax] = STD_NAMES(ax).filter((n) => hit.has(n)); }
  return out;
}

// ── Batch 5E：任意外部目录自动发现 + 读盘取证 + 4 块接盘结果（只读，零依赖，换行一律正则切分） ──
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'data', 'coverage']);
const SCAN_EXT = new Set(['.mjs', '.js', '.ts', '.py', '.md', '.json']); const CODE_EXT = new Set(['.mjs', '.js', '.ts', '.py']);
const MAX_FILES = 3000; const MAX_BYTES = 512 * 1024;
/** 递归发现 rootDir 下的可扫描文件；不跟随软链接，跳过大文件/二进制；files 为空即 INSUFFICIENT_EVIDENCE。 */
export function discoverProjectFiles(rootDir) {
  const files = []; let root = null;
  try { root = path.resolve(String(rootDir ?? '')); if (!fs.statSync(root).isDirectory()) root = null; } catch { root = null; }
  const walk = (dir) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES || e.isSymbolicLink()) continue; const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(abs); continue; }
      if (!e.isFile() || !SCAN_EXT.has(path.extname(e.name).toLowerCase())) continue;
      try { const size = fs.statSync(abs).size; if (size <= MAX_BYTES) files.push({ rel: path.relative(root, abs).replace(/\\/g, '/'), abs, size }); } catch { /* 读不到就不算证据 */ }
    }
  };
  if (root) walk(root);
  return { root, files, evidenceStatus: files.length ? 'SUFFICIENT' : 'INSUFFICIENT_EVIDENCE' };
}
const EXPORT_RE = /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|class)\s+([A-Za-z_$][\w$]*)/;
const STUB_RE = /\bTODO\b|\bFIXME\b|NotImplemented|not implemented/; const NET_RE = /\bfetch\s*\(|\bhttps?\.(?:request|get)\s*\(|\baxios\b/;
const JSON_WRITE_RE = /writeFileSync\s*\(.*(?:JSON\.stringify|\.json)/; const CLAIM_RE = /全部完成|测试全绿|全绿|all\s+(?:tests\s+)?(?:passed|done)|100%\s*(?:done|complete)/i;
const TEST_NAME_RE = /\b(?:test|it|describe)\s*\(\s*(['"`])(.{2,80}?)\1/; const NO_NET_RE = /no_network|禁联网|严禁联网|不能联网|禁网|offline|不联网/i;
/** 取调用第一个参数原文（平衡括号/引号，顶层逗号截断）；取不到返回 null。 */
function firstArgAfter(text, re, startAt) {
  let i = startAt;
  if (re) { const m = re.exec(text); if (!m) return null; i = m.index + m[0].length; }
  let depth = 0, quote = null, out = '';
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) { out += c; if (c === '\\') { out += text[++i] ?? ''; } else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue; }
    if (c === '(' || c === '[' || c === '{') { depth++; out += c; continue; }
    if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; out += c; continue; }
    if (c === ',' && depth === 0) break;
    out += c;
  }
  const r = out.trim(); return r ? r : null;
}
/** 词法剥注释：逐字符跳过 '/"/` 字符串；单行 // 与跨行 块注释 一律抹掉，块注释内的换行原样保留，行号不漂移。 */
export function stripJsCommentsKeepLines(text) {
  let out = '', quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (quote) { out += c; if (c === '\\') out += text[++i] ?? ''; else if (c === quote || (c === '\n' && quote !== '`')) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue; }
    if (c === '/' && n === '/') { while (i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r') i++; continue; }
    if (c === '/' && n === '*') { i += 2; for (; i < text.length && !(text[i] === '*' && text[i + 1] === '/'); i++) if (text[i] === '\n' || text[i] === '\r') out += text[i]; i++; continue; }
    out += c;
  }
  return out;
}
/** 把 '/"/` 字符串字面量内部内容替换为等长空格（保留引号与换行），长度不变，索引与原文一一对应。 */
function maskStringLiterals(text) {
  let out = '', quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { out += ' '; if (i + 1 < text.length) { i++; out += text[i] === '\n' || text[i] === '\r' ? text[i] : ' '; } continue; }
      if (c === quote || (c === '\n' && quote !== '`')) { quote = null; out += c; continue; }
      out += c === '\n' || c === '\r' ? c : ' '; continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c;
  }
  return out;
}
/** 读盘取证：返回带 file/line/snippet/kind 的真实证据条目。 */
export function collectProjectEvidence(rootDir, { readFile = fs.readFileSync } = {}) {
  const disc = discoverProjectFiles(rootDir); const ev = []; let readFilesCount = 0; let readErrors = 0;
  for (const f of disc.files) {
    let text = ''; try { text = readFile(f.abs, 'utf8'); readFilesCount++; } catch { readErrors++; continue; }
    const ext = path.extname(f.rel).toLowerCase(); const isCode = CODE_EXT.has(ext); const doc = ext === '.md' && /^(report|readme)/i.test(path.basename(f.rel));
    const lines = text.split(/\r?\n/); const cleanLines = stripJsCommentsKeepLines(text).split(/\r?\n/);
    // 逐点原子性：只看该写入行及其后 3 行（共 4 行窗口），不再因整文件任意处出现 renameSync 而全文件放行
    const atomicAt = (i) => { const ln = cleanLines[i] ?? ''; const lnMasked = maskStringLiterals(ln);
      // 按每个真实 writeFileSync( 调用点逐个校验：同行出现 writeJsonAtomic 不放行；任一写入点无配对 renameSync 即判裸写
      const win = cleanLines.slice(i, i + 4).join('\n'); const winMasked = maskStringLiterals(win);
      const renames = []; const rr = /renameSync\s*\(/g; let m;
      while ((m = rr.exec(winMasked))) { const src = firstArgAfter(win, null, m.index + m[0].length); if (src !== null) renames.push({ src, index: m.index }); }
      // 窗口以写入行起头，故 lnMasked 内的 w.index 与 winMasked 内偏移一致；只认位于该次写入之后（rm.index > wm.index）的 renameSync
      const wr = /writeFileSync\s*\(/g; let w;
      while ((w = wr.exec(lnMasked))) { const wTarget = firstArgAfter(ln, null, w.index + w[0].length); if (wTarget === null || !renames.some((r) => r.src === wTarget && r.index > w.index)) return false; }
      return true; };
    lines.forEach((ln, i) => {
      const add = (kind, extra = {}) => ev.push({ file: f.rel, line: i + 1, snippet: ln.trim().slice(0, 160), kind, ...extra });
      if (isCode) {
        const m = EXPORT_RE.exec(ln); if (m) add('EXPORT', { name: m[1] });
        const t = TEST_NAME_RE.exec(ln); if (t) add('TEST_NAME', { name: t[2] });
        if (/^\s*(\/\/|#|\*)/.test(ln)) return; // 注释行只做上面的声明取证，不当缺陷
        if (STUB_RE.test(ln)) add('STUB'); if (NET_RE.test(ln)) add('NETWORK');
        if (JSON_WRITE_RE.test(ln) && !atomicAt(i)) add('NON_ATOMIC_JSON_WRITE');
      } else if (doc && CLAIM_RE.test(ln)) add('CLAIM');
    });
  }
  const evidenceStatus = !disc.files.length || readFilesCount === 0 ? 'INSUFFICIENT_EVIDENCE' : readErrors > 0 ? 'PARTIAL' : 'SUFFICIENT';
  return { ...disc, evidenceStatus, readFilesCount, readErrors, evidence: ev };
}
const RANK = { P0: 0, P1: 1, P2: 2 };
const enrich = (d) => ({ file: d.ref, line: 0, snippet: '', severity: 'MEDIUM', message: d.why, ...d, kind: d.type });
/** 接盘四块：inferredIntent / deviations / residual / recoveryPlan。base 为调用方 artifacts 推出的既有偏航（保留 type/ref/why，并补齐新字段）。 */
export function takeoverScan({ rootDir, constraints = [], text = '', hasFailing = false, base = [] } = {}) {
  const baseDev = base.map(enrich); if (!rootDir) return { evidenceStatus: 'NOT_SCANNED', inferredIntent: [], deviations: baseDev, residual: [], recoveryPlan: [] };
  const { files, evidence, evidenceStatus, readErrors } = collectProjectEvidence(rootDir);
  const noNet = NO_NET_RE.test(JSON.stringify(constraints ?? [])) || NO_NET_RE.test(String(text ?? '')); // 约束与明示意图合并检测
  const mk = (e, kind, severity, priority, message, action, verify) => ({ kind, type: kind, severity, file: e.file, line: e.line, snippet: e.snippet, message, ref: `${e.file}:${e.line}`, why: message, priority, action, verify });
  const found = [];
  for (const e of evidence) {
    if (e.kind === 'STUB') found.push(mk(e, 'ABANDONED', 'MEDIUM', 'P1', '未实现桩/待办（MISSING_FEATURE）', `补全 ${e.file}:${e.line} 的真实实现`, `该行不再含 TODO/FIXME，且相关测试通过`));
    else if (e.kind === 'NETWORK' && noNet) found.push(mk(e, 'DRIFTED', 'HIGH', 'P0', '违反禁联网约束的外联调用（CONSTRAINT_VIOLATION）', `删除或改为本地实现 ${e.file}:${e.line} 的外联`, `grep -n "fetch(" ${e.file} 无命中`));
    else if (e.kind === 'NON_ATOMIC_JSON_WRITE') found.push(mk(e, 'DATA_RELIABILITY_RISK', 'HIGH', 'P0', '直接覆盖 JSON，崩溃会留下半截文件', `改为先写临时文件再 renameSync：${e.file}:${e.line}`, `杀进程中途写入后 JSON 仍可解析`));
  }
  const claim = evidence.find((e) => e.kind === 'CLAIM');
  if (claim && (found.length || hasFailing || baseDev.length)) found.push(mk(claim, 'FAKE_DONE', 'MEDIUM', 'P2', '报告宣称完成/全绿，但源码仍有未解缺陷', `把 ${claim.file}:${claim.line} 改成与实测一致的状态`, `报告中的每条完成声明都能对应到命令输出`));
  const byFile = new Map(); for (const e of evidence) if (e.kind === 'EXPORT' || e.kind === 'TEST_NAME') { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
  const words = new Set(String(text).match(/[\p{L}\p{N}_]{2,}/gu) ?? []);
  const inferredIntent = [...byFile].slice(0, 12).map(([file, es]) => { const names = es.map((e) => e.name); const hit = names.some((n) => words.has(n)) || [...words].some((w) => file.includes(w));
    return { intent: `${file} 疑似在实现：${names.slice(0, 5).join('、')}`, evidence: es.slice(0, 5).map((e) => ({ file: e.file, line: e.line })), confidence: Math.min(0.6, 0.3 + 0.05 * es.length), conflictsWithUser: found.some((d) => d.file === file && (d.kind === 'DRIFTED' || d.kind === 'CONSTRAINT_VIOLATION')) }; });
  const deviations = [...baseDev, ...found];
  const residual = [...found.map((d) => `DEVIATION:${d.kind} ${d.file}:${d.line}`), ...(evidenceStatus === 'INSUFFICIENT_EVIDENCE' ? [`INSUFFICIENT_EVIDENCE:${String(rootDir)}`] : []), ...(evidenceStatus === 'PARTIAL' ? [`PARTIAL_EVIDENCE:${String(rootDir)} readErrors=${readErrors}`] : [])];
  const recoveryPlan = found.map((d) => ({ priority: d.priority, file: d.file, line: d.line, action: d.action, verify: d.verify, rollback: `改前备份 ${d.file}，验真失败则还原该备份` })).sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.file.localeCompare(b.file) || a.line - b.line);
  return { evidenceStatus, fileCount: files.length, inferredIntent, deviations, residual, recoveryPlan };
}

// ── Batch 5F：一句话意图编译器 compileNaturalIntent × 局部反连大目的 anchorLocalToPurpose（共用 STANDARD_BOUNDARY，零新依赖） ──
const SLOT_RULES = [ // [槽位, 原文命中正则]：explicit 只认原文真实子串
  ['X:object', /记账软件|账本|软件|工具|应用|系统|网站|小程序|app/i], ['X:role', /管理员|家人|团队|同事|客户|我自己|老人|学生/], ['X:scene', /本地|离线|手机|电脑|网页|云端|线上/],
  ['Y:motive', /(?:因为|为了)[^，。,；;]*/], ['Y:goal', /(?:帮我|我想|我要|想要)?(?:做|写|开发|实现|搭)[^，。,；;]*/], ['Y:task', /记账|统计|同步|导出|备份|查询|提醒/],
  ['Y:evidence', /证据|回执|日志|截图/], ['Z:premise', /(?:前提|假设|已有)[^，。,；;]*/], ['Z:boundary', /[^，。,；;]*(?:不能|不许|不准|严禁|禁止|必须|零依赖)[^，。,；;]*/],
  ['Z:exception', /断电|崩溃|失败|异常|报错/], ['Z:acceptance', /验收[^，。,；;]*|通过测试|能跑通/],
];
const SLOT_RISK = Object.freeze({ 'Z:premise': 9, 'Z:exception': 8, 'Z:acceptance': 7, 'Z:boundary': 6, 'Y:goal': 5, 'X:object': 4, 'X:scene': 3, 'X:role': 2 });
const PLAIN_ASK = { 'Z:premise': '换设备后以前的账还要能找回来吗？', 'Z:exception': '不小心删错一笔，需要能撤销恢复吗？', 'Z:acceptance': '没有网络时也要能正常记账吗？', 'Z:boundary': '有什么绝对不能碰的底线吗？', 'Y:goal': '你最想先解决的是哪一件事？', 'X:object': '你想做出来的是个什么东西？', 'X:scene': '主要在哪里用，手机还是电脑？', 'X:role': '主要是谁在用？', 'Y:motive': '为什么现在要做这件事？', 'Y:task': '最常做的一个操作是什么？', 'Y:evidence': '做完以后怎样算你亲眼确认过？' };
const DEFAULT_CONFLICTS = [
  [/完全离线|严禁联网|纯本地不联网|不能联网|禁止联网|不联网/, /实时云|云端(?:多人)?同步|自动上传云|云同步/, '完全不联网 与 云端同步 无法同时做到'],
  [/只读|不改文件|不修改文件|不许改文件/, /删除重写|重写文件|覆盖文件|删除文件/, '只读不改文件 与 删除重写文件 无法同时做到'],
  [/零依赖|不装第三方|不用第三方/, /安装第三方|npm install|pip install|引入第三方/, '零依赖 与 安装第三方包 无法同时做到'],
];
const toRe = (x) => (x instanceof RegExp ? x : new RegExp(String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
/** 用逻辑内核 distinguish 判定：两条硬约束一正一反同键即互斥；文本均命中才进入判定。 */
function detectConflicts(text, extra = []) {
  const t = String(text ?? ''); const out = [];
  [...DEFAULT_CONFLICTS, ...(Array.isArray(extra) ? extra.map((p) => (Array.isArray(p) ? p : [p?.a, p?.b, p?.reason])) : [])].forEach(([ra, rb, reason], i) => {
    if (!ra || !rb) return; const ma = toRe(ra).exec(t); const mb = toRe(rb).exec(t); if (!ma || !mb) return;
    const M = createLogicalMind(); represent(M, { id: 'a', predicate: `capability:${i}`, isBaseEvidence: true }); represent(M, { id: 'b', predicate: `¬capability:${i}`, isBaseEvidence: true });
    if (distinguish(M, 'a', 'b').incompatible) out.push({ a: ma[0], b: mb[0], reason: String(reason ?? `${ma[0]} 与 ${mb[0]} 互斥`) });
  });
  return out;
}
/** 意图门：结构化 intent.status===CONFLICT 或任一文本含互斥硬约束 → 返回冲突清单（空数组=放行）。 */
function intentConflicts(intent, texts) {
  if (intent && typeof intent === 'object' && intent.status === 'CONFLICT') return Array.isArray(intent.conflicts) && intent.conflicts.length ? intent.conflicts : [{ a: '?', b: '?', reason: 'INTENT_MARKED_CONFLICT' }];
  return texts.filter((x) => typeof x === 'string' && x.trim()).flatMap((x) => detectConflicts(x));
}
export function compileNaturalIntent(sentence, opts = {}) {
  const s = String(sentence ?? '').trim(); const o = opts && typeof opts === 'object' ? opts : {};
  if (!s) return { ok: false, status: 'CLARIFY', sentence: '', error: 'EMPTY_SENTENCE', slots: [], holes: [], conflicts: [], questions: ['你想做什么？先用一句话说说看。'] };
  const hit = Object.fromEntries(SLOT_RULES.map(([k, re]) => [k, re.exec(s)?.[0]?.trim() || null]));
  let common = null; try { common = inferImplicature({ utterance: s }); } catch { common = null; }
  const cn = Array.isArray(common?.claims) ? common.claims.length : Array.isArray(common) ? common.length : 0;
  const infer = {}; // 只给有依据的推断；依据写明，且永远 hard:false
  if (hit['X:object'] && !hit['X:role']) infer['X:role'] = ['个人自己使用', '句子未提到其他使用者，按单人使用推断（待确认）'];
  if (hit['Z:boundary'] && /丢|坏|错|没了/.test(hit['Z:boundary'])) { infer['Z:exception'] = ['写盘中断或断电时已存数据不能损坏', `边界「${hit['Z:boundary']}」隐含容错要求（commonsense_frame 线索 ${cn} 条）`]; infer['Z:acceptance'] = ['重启后数据仍能读回', `边界「${hit['Z:boundary']}」隐含重启不丢`]; }
  const slots = STANDARD_BOUNDARY.map((key) => {
    const axis = key[0];
    if (hit[key]) return { key, axis, value: hit[key], source: 'explicit', evidence: [hit[key]], confidence: 1, hard: key === 'Z:boundary' };
    if (infer[key]) return { key, axis, value: infer[key][0], source: 'inferred', evidence: [infer[key][1]], confidence: 0.5, hard: false };
    return { key, axis, value: null, source: 'unknown', evidence: [], confidence: 0, hard: false };
  });
  const confirmed = new Set(Array.isArray(o.confirmed) ? o.confirmed.map(String) : []);
  const baseline = [...new Set([...STANDARD_BOUNDARY, ...(Array.isArray(o.requiredBoundaryPoints) ? o.requiredBoundaryPoints.map(String) : [])])];
  const present = baseline.filter((k) => slots.some((x) => x.key === k && x.source === 'explicit') || confirmed.has(k));
  const weights = Object.fromEntries(baseline.map((k) => [k, SLOT_RISK[k] ?? 1]));
  const inv = negativeSpaceInvert({ universe: baseline, present, weights, top: baseline.length });
  const pset = new Set(present); const diff = baseline.filter((k) => !pset.has(k));
  if (!inv.ok || diff.length !== inv.absent.length) return { ok: false, status: 'CLARIFY', sentence: s, error: inv.error ?? 'HOLE_COMPUTE_MISMATCH', slots, holes: diff, conflicts: [], questions: [] };
  const holes = inv.absent; const conflicts = detectConflicts(s, o.conflictPairs);
  const asks = holes.map((k) => PLAIN_ASK[k]).filter(Boolean);
  const questions = (conflicts.length ? [`你同时提了「${conflicts[0].a}」和「${conflicts[0].b}」，这两件事没法都做到，哪个更重要？`, ...asks] : asks).slice(0, 3);
  let compass = null; try { compass = locateOnFiveD({ eventText: s, knownFacts: present, missingSlots: holes.map((k) => ({ name: k, critical: (SLOT_RISK[k] ?? 1) >= 8, value: (SLOT_RISK[k] ?? 1) / 10, cost: 0.1 })), negativeHints: o.negativeHints }); } catch { compass = null; } // Batch 5I：五维罗盘
  const probeKey = compass?.ok ? compass.highestVoIProbe?.slot : null; if (!conflicts.length && probeKey && PLAIN_ASK[probeKey]) { const i = questions.indexOf(PLAIN_ASK[probeKey]); if (i > 0) questions.unshift(...questions.splice(i, 1)); }
  const dead = compass?.ok === true && compass.quadrant === 'DEAD_END';
  const digest = dig(s); const status = dead ? 'BLOCKED' : conflicts.length ? 'CONFLICT' : holes.length ? 'CLARIFY' : 'READY';
  return { ok: true, status, sentence: s, rootIntent: { id: `intent:${digest.slice(0, 12)}`, digest, summary: s.slice(0, 120), hardConstraints: slots.filter((x) => x.hard).map((x) => x.value), version: 1 }, slots, baseline, present, holes, conflicts, questions, compass: compass?.ok ? { quadrant: compass.quadrant, vector: compass.vector, warnings: compass.warnings, probe: probeKey ?? null } : null };
}

// ── Batch 5F-B：任意局部 → 全路径向上溯源 → 双向影响 → 目的门 → Residual 真实重算 → 原子回填 ──
const IMPORT_RE = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g; const FN_RE = /^\s*(?:export\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/gm;
/** 无 graph 时从 rootDir 真实代码建边：被引文件→引用方，函数→所在文件，仅「入口/锚点」文件(index/main/app/entry 或 rootAnchors 显式声明且无人引用)→根目的；孤立文件不连根。边方向 = 「服务于」。 */
const ENTRY_RE = /^(?:index|main|app|entry)$/i;
function buildEdgesFromRoot(rootDir, rootId, rootAnchors = []) {
  const d = discoverProjectFiles(rootDir); const rels = new Set(d.files.filter((f) => CODE_EXT.has(path.extname(f.rel))).map((f) => f.rel)); const edges = []; const imported = new Set();
  for (const f of d.files.filter((x) => rels.has(x.rel))) {
    let t = ''; try { t = fs.readFileSync(f.abs, 'utf8'); } catch { continue; }
    for (const m of t.matchAll(IMPORT_RE)) { const to = path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), m[1])); if (rels.has(to)) { edges.push([to, f.rel]); imported.add(to); } }
    for (const m of t.matchAll(FN_RE)) edges.push([m[1], f.rel]);
  }
  const anchors = new Set(rootAnchors.map(String));
  for (const r of rels) if (anchors.has(r) || (!imported.has(r) && ENTRY_RE.test(path.basename(r, path.extname(r))))) edges.push([r, rootId]);
  return edges;
}
const normEdges = (g) => (Array.isArray(g?.edges) ? g.edges : []).map((e) => (Array.isArray(e) ? [String(e[0]), String(e[1])] : [String(e?.from), String(e?.to)])).filter(([a, b]) => a && b && a !== 'undefined' && b !== 'undefined');
const STATE_FILE = 'purpose_anchor_state.json';
const anchorOut = (status, extra) => ({ ok: status === 'PASS', status, paths: [], upstream: [], downstream: [], inheritedConstraints: [], checks: [], evidence: [], residualBefore: [], residualAfter: [], invalidated: [], committedVersion: null, rejectedResolves: [], ...extra });
export function anchorLocalToPurpose({ rootDir, dataDir, localTarget, rootIntent, change = {}, graph, verifier, rootAnchors = [], persist = true } = {}) {
  const target = String(localTarget ?? '').trim(); const ri = rootIntent && typeof rootIntent === 'object' ? rootIntent : null;
  if (!target || !ri) return anchorOut('UNANCHORED', { localTarget: target, humanSummary: '❌ 缺少起点或大目的，无法反连' });
  const digest = String(ri.digest ?? dig(ri.summary ?? ri.id ?? '')); const rootId = String(ri.id ?? `intent:${digest.slice(0, 12)}`);
  const edges = Array.isArray(graph?.edges) ? normEdges(graph) : rootDir ? buildEdgesFromRoot(rootDir, rootId, Array.isArray(rootAnchors) ? rootAnchors : []) : [];
  const up = new Map(); const down = new Map(); // 同一份边表一次性建正反向索引
  for (const [a, b] of edges) { (up.get(a) ?? up.set(a, []).get(a)).push(b); (down.get(b) ?? down.set(b, []).get(b)).push(a); }
  const paths = []; const walk = (n, trail) => { if (paths.length >= 50) return; if (n === rootId) { paths.push([...trail]); return; } for (const p of up.get(n) ?? []) if (!trail.includes(p)) walk(p, [...trail, p]); };
  if (target !== rootId) walk(target, [target]);
  const reach = (start, idx) => { const seen = new Set(); const st = [start]; while (st.length) for (const n of idx.get(st.pop()) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); } return [...seen]; };
  const upstream = reach(target, up); const downstream = reach(target, down);
  if (!paths.length) return anchorOut('UNANCHORED', { localTarget: target, upstream, downstream, humanSummary: `❌ 「${target}」连不到大目的，不能确认这次改动是为了目的服务，已拒绝` });
  const onPath = new Set(paths.flat());
  const inherited = [...new Set([...(Array.isArray(ri.hardConstraints) ? ri.hardConstraints.map(String) : []), ...[...onPath].flatMap((n) => (Array.isArray(graph?.constraints?.[n]) ? graph.constraints[n].map(String) : []))])];
  const gaps = [...new Set((Array.isArray(ri.gaps) ? ri.gaps : []).map(String))];
  const file = dataDir ? path.join(String(dataDir), STATE_FILE) : null; let all = { roots: {} };
  if (file && fs.existsSync(file)) { try { all = JSON.parse(fs.readFileSync(file, 'utf8')); if (!isPlainObj(all.roots)) throw new Error('bad'); } catch { return anchorOut('BLOCKED', { localTarget: target, paths, upstream, downstream, inheritedConstraints: inherited, error: 'STATE_CORRUPT', humanSummary: '❌ 已保存的进度文件损坏，为保护已通过版本，本次未做任何改动' }); } }
  const st = all.roots[digest] ?? { versions: [], evidence: [] }; const resolvedOf = (ev) => new Set(ev.filter((e) => e.valid).flatMap((e) => e.resolves));
  const residualBefore = gaps.filter((g) => !resolvedOf(st.evidence).has(g));
  const scope = new Set([target, ...downstream]); const oldValid = st.evidence.filter((e) => e.valid && scope.has(e.target)).map((e) => e.id);
  const localOk = change?.localTestPassed === true; const checks = [{ name: 'local_test', ok: localOk }];
  const finish = (status, extra) => {
    const out = anchorOut(status, { localTarget: target, paths, upstream, downstream, inheritedConstraints: inherited, checks, residualBefore, ...extra });
    if (persist && file && extra.write) { all.roots[digest] = st; writeJsonAtomic(file, all); }
    delete out.write; return out;
  };
  const invalidate = (keep = []) => { const gone = oldValid.filter((id) => !keep.includes(id)); for (const e of st.evidence) if (gone.includes(e.id)) e.valid = false; return gone; };
  const hasChange = isPlainObj(change) && Object.keys(change).length > 0;
  const unverified = (detail, msg) => { // 有真实变更却没验证：受影响旧证据必须失效、Residual 重算，但不推进版本
    checks.push({ name: 'root_verifier', ok: false, detail }); const gone = hasChange ? invalidate() : []; const after = gaps.filter((g) => !resolvedOf(st.evidence).has(g));
    return finish('UNVERIFIED', { invalidated: gone, residualAfter: after, committedVersion: st.versions.at(-1)?.version ?? null, write: gone.length > 0, humanSummary: msg });
  };
  if (typeof verifier !== 'function') return unverified('NO_VERIFIER', '⚠️ 还没有对大目的做实测，只是局部看起来没问题，不能算通过（尚未验证）；受这次改动影响的旧证据已作废');
  let v = null; try { v = verifier({ localTarget: target, change, inheritedConstraints: inherited, paths }); } catch (e) { v = { ok: false, error: String(e?.message ?? e) }; }
  const evs = (Array.isArray(v?.evidence) ? v.evidence : v?.evidence ? [v.evidence] : []).filter((x) => (typeof x === 'string' ? x.trim() : x && typeof x === 'object' && Object.keys(x).length));
  if (v?.ok === true && !evs.length) return unverified('EMPTY_EVIDENCE', '⚠️ 验证器没给出可核对的证据，不能算通过（尚未验证）；受这次改动影响的旧证据已作废');
  checks.push({ name: 'root_verifier', ok: v?.ok === true, detail: v?.error ?? null });
  if (!localOk || v?.ok !== true) {
    const gone = invalidate(); const after = gaps.filter((g) => !resolvedOf(st.evidence).has(g));
    return finish('BLOCKED', { evidence: evs, invalidated: gone, residualAfter: after, committedVersion: st.versions.at(-1)?.version ?? null, write: gone.length > 0, humanSummary: `❌ ${localOk ? '局部没问题，但大目的实测没过' : '局部检查没过'}，已拒绝提交；上一个已通过的版本原样保留，相关旧证据已作废` });
  }
  const listed = [...new Set((Array.isArray(v.resolves) ? v.resolves : []).map(String))]; const byGap = isPlainObj(v.evidenceByGap) ? v.evidenceByGap : {};
  const nonEmptyStr = (s) => typeof s === 'string' && s.trim().length > 0;
  const proven = (g) => { const b = Object.prototype.hasOwnProperty.call(byGap, g) ? byGap[g] : undefined; if (isPlainObj(b) && b.ok === true && (nonEmptyStr(b.proof) || nonEmptyStr(b.receipt))) return true; return evs.some((x) => isPlainObj(x) && x.gapId === g && x.ok === true && nonEmptyStr(x.proof)); };
  const resolves = listed.filter((g) => gaps.includes(g) && proven(g)); const rejectedResolves = listed.filter((g) => !resolves.includes(g));
  const evId = `ev:${dig([target, evs, resolves]).slice(0, 12)}`; const gone = invalidate([evId]);
  st.evidence = st.evidence.filter((e) => e.id !== evId); st.evidence.push({ id: evId, target, valid: true, resolves, evidence: evs });
  const after = gaps.filter((g) => !resolvedOf(st.evidence).has(g)); const changeDigest = dig([target, evs, resolves, change?.summary ?? null]); const last = st.versions.at(-1);
  if (!last || last.changeDigest !== changeDigest) st.versions.push({ version: `v${st.versions.length + 1}`, target, changeDigest, evidenceIds: [evId], residualAfter: after });
  return finish('PASS', { evidence: evs, invalidated: gone, residualAfter: after, rejectedResolves, committedVersion: st.versions.at(-1).version, write: true, humanSummary: `✅ 已通过：大目的实测通过（有证据），还剩 ${after.length} 个根级缺口；其余未列出的部分尚未验证` });
}

// ───── Batch 5G 维度12：长程任务注意力不涣散 × 意图空间自身可延续性（M1 根锚点 / M2 双重偏移 / M3 只追加版本链 / M4 强制回锚）─────
const LH_FILE = 'long_horizon_intent_chain.json'; const DAY_MS = 86_400_000; const CUM_CAP = 1.5;
const lhNonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const lhList = (v) => (Array.isArray(v) ? v.filter(lhNonEmpty) : []);
const lhRootDigest = (a) => dig({ originalGoal: a.originalGoal, constraints: a.constraints, acceptance: a.acceptance, requiredPoints: a.requiredPoints, createdAt: a.createdAt });
const lhEntryDigest = (v) => dig([v.version, v.parentDigest, v.timestamp, v.modelId, v.delta, v.reason, v.evidence, v.milestone, v.residual, v.constraints, v.goal]);
const lhTampered = () => ({ ok: false, go: false, error: 'INTENT_CHAIN_TAMPERED_OR_BROKEN', toolCalls: 0 });
const lhVerify = (c) => {
  try {
    const a = c.rootAnchor; const vs = c.versions;
    if (!a || !Array.isArray(vs) || vs.length < 1 || a.rootIntentDigest !== lhRootDigest(a)) return false;
    if (dig(vs[0].constraints) !== dig(a.constraints)) return false;
    for (let i = 0; i < vs.length; i += 1) {
      if (vs[i].version !== i + 1 || vs[i].parentDigest !== (i === 0 ? a.rootIntentDigest : vs[i - 1].entryDigest) || vs[i].entryDigest !== lhEntryDigest(vs[i])) return false;
    }
    return c.state?.headDigest === vs.at(-1).entryDigest && Array.isArray(vs.at(-1).residual) && Array.isArray(c.reanchorHistory);
  } catch { return false; }
};
const lhLoad = (dataDir) => {
  const file = path.join(String(dataDir), LH_FILE);
  if (!fs.existsSync(file)) return { file, c: null };
  try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); return { file, c: lhVerify(c) ? c : undefined }; } catch { return { file, c: undefined }; }
};
const lhSeal = (v) => ({ ...v, entryDigest: lhEntryDigest(v) });
const lhAppend = (c, p) => {
  const last = c.versions.at(-1);
  const v = lhSeal({ version: last.version + 1, parentDigest: last.entryDigest, timestamp: p.nowMs, modelId: p.modelId, delta: p.delta, reason: p.reason, evidence: p.evidence, milestone: p.milestone, residual: p.residual, constraints: p.constraints, goal: p.goal ?? last.goal });
  c.versions.push(v); c.state.headDigest = v.entryDigest; return v;
};
export function createLongHorizonIntentChain({ dataDir, rootGoal, constraints = [], acceptance = [], requiredPoints = [], reanchorEvery = 10, maxSemanticDrift = 0.65, maxStructuralDrift = 0 } = {}) {
  if (!lhNonEmpty(dataDir) || !lhNonEmpty(rootGoal)) return { ok: false, go: false, error: 'ROOT_GOAL_AND_DATADIR_REQUIRED', toolCalls: 0 };
  const okNum = (v, lo, hi, loOpen) => typeof v === 'number' && Number.isFinite(v) && (loOpen ? v > lo : v >= lo) && v <= hi;
  if (!okNum(maxSemanticDrift, 0, 1, true) || !okNum(maxStructuralDrift, 0, 1, false) || !Number.isInteger(reanchorEvery) || reanchorEvery < 1) return { ok: false, go: false, error: 'INVALID_CHAIN_CONFIG', toolCalls: 0 };
  const { file, c } = lhLoad(dataDir);
  if (c === undefined) return lhTampered();
  const cfg = { reanchorEvery, maxSemanticDrift, maxStructuralDrift };
  const want = { constraints: lhList(constraints), acceptance: lhList(acceptance), requiredPoints: lhList(requiredPoints) };
  if (c) {
    const a = c.rootAnchor;
    if (a.originalGoal !== rootGoal || dig([a.constraints, a.acceptance, a.requiredPoints]) !== dig([want.constraints, want.acceptance, want.requiredPoints])) return { ok: false, go: false, error: 'SILENT_CONSTRAINT_DROP_OR_HISTORY_OVERWRITE', toolCalls: 0 };
    return { ok: true, created: false, alreadyExists: true, config: c.config, rootIntentDigest: a.rootIntentDigest, version: c.versions.at(-1).version, residual: c.versions.at(-1).residual };
  }
  const createdAt = Date.now(); const rootAnchor = { originalGoal: rootGoal, ...want, createdAt }; rootAnchor.rootIntentDigest = lhRootDigest(rootAnchor);
  const v1 = lhSeal({ version: 1, parentDigest: rootAnchor.rootIntentDigest, timestamp: createdAt, modelId: null, delta: 'root', reason: 'created', evidence: [], milestone: 'v1', residual: [...want.acceptance], constraints: [...want.constraints], goal: rootGoal });
  const chain = { rootAnchor, versions: [v1], reanchorHistory: [], config: cfg, state: { headDigest: v1.entryDigest, lastStepAt: createdAt, lastModelId: null, lastPid: process.pid, lastStepIndex: 0, cumulativeDrift: 0, pendingBranches: [], suspendedBranches: [] } };
  writeJsonAtomic(file, chain);
  return { ok: true, created: true, rootIntentDigest: rootAnchor.rootIntentDigest, version: 1, residual: v1.residual };
}
const lhUnits = (s) => {
  const out = new Set(); const txt = String(s ?? '').toLowerCase();
  for (const w of txt.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  for (const run of txt.match(/\p{Script=Han}+/gu) ?? []) { if (run.length === 1) out.add(run); for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2)); }
  return out;
};
const lhSemanticDrift = (action, ref) => {
  const a = lhUnits(action); if (a.size === 0) return 1; const r = lhUnits(ref);
  let hit = 0; for (const u of a) if (r.has(u)) hit += 1;
  return Math.round((1 - hit / a.size) * 1000) / 1000;
};
const lhStructuralDrift = (v, a, satisfied, touched) => {
  const need = [...v.constraints, ...a.requiredPoints]; if (need.length === 0) return 0;
  const have = new Set([...lhList(satisfied), ...lhList(touched)]);
  return need.filter((x) => !have.has(x)).length / need.length;
};
const lhEvidenceOk = (e, root) => isPlainObj(e) && e.ok === true && typeof e.proof === 'string' && e.proof.trim().length > 0 && typeof e.artifactDigest === 'string' && /^[0-9a-f]{64}$/.test(e.artifactDigest)
  && e.artifactDigest === sha256(typeof e.artifactContent === 'string' ? e.artifactContent : e.proof) && typeof e.rootIntentDigest === 'string' && e.rootIntentDigest === root;
const lhCrossTask = (e, root) => isPlainObj(e) && (typeof e.rootIntentDigest !== 'string' || e.rootIntentDigest !== root);
export const LH_EVOLUTION_ACTION = 'long_horizon_evolution';
/** 人类演化确认的载荷摘要：绑定 rootIntentDigest + reason + addedGoal（及 newConstraints / clearGaps），凭据不可跨任务/跨内容复用。 */
export const longHorizonEvolutionDigest = ({ rootIntentDigest, reason, addedGoal, newConstraints, clearGaps } = {}) => dig([rootIntentDigest, reason ?? null, addedGoal ?? null, Array.isArray(newConstraints) ? newConstraints : null, Array.isArray(clearGaps) ? clearGaps : null]);
const lhHuman = (u, dataDir, root) => {
  try {
    if (!isPlainObj(u) || u.confirmedByHuman !== true || !isPlainObj(u.humanProof)) return false;
    const p = u.humanProof; const key = fs.readFileSync(path.join(path.resolve(String(dataDir)), 'sovereignty_secret.key'), 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(key) || !lhNonEmpty(p.ref) || typeof p.at !== 'number' || !Number.isFinite(p.at) || Math.abs(Date.now() - p.at) > 600000) return false;
    const pd = longHorizonEvolutionDigest({ rootIntentDigest: root, reason: u.reason, addedGoal: u.addedGoal, newConstraints: u.newConstraints, clearGaps: u.clearGaps });
    if (p.payloadDigest !== pd) return false;
    const want = crypto.createHmac('sha256', key).update(['human', LH_EVOLUTION_ACTION, p.ref, p.at, pd].map(String).join('\0')).digest('hex');
    return typeof p.hmac === 'string' && p.hmac.length === want.length && crypto.timingSafeEqual(Buffer.from(p.hmac), Buffer.from(want));
  } catch { return false; }
};
export async function evaluateLongHorizonStep({ dataDir, stepIndex, actionSummary, touchedPoints = [], constraintsSatisfied = [], resolvedGaps = [], evidenceByGap = {}, modelId = 'default', nowMs = Date.now(), executor = null, userEvolution = null, skipReanchor = false, declareDone = false, tabooPatterns = [], liveSegment = null } = {}) {
  const { file, c } = lhLoad(dataDir ?? '');
  if (!c) return lhTampered();
  const rej = (error, extra = {}) => ({ ok: false, go: false, error, toolCalls: 0, ...extra });
  const a = c.rootAnchor; const cur = c.versions.at(-1); const st = c.state; const cfg = c.config ?? {};
  const lastIdx = Number.isInteger(st.lastStepIndex) && st.lastStepIndex >= 0 ? st.lastStepIndex : 0;
  if (!Number.isInteger(stepIndex) || stepIndex !== lastIdx + 1) return rej('NON_MONOTONIC_OR_SKIPPED_STEP_INDEX', { blockedAt: 'LONG_HORIZON_STEP_ORDER' });
  const human = lhHuman(userEvolution, dataDir, a.rootIntentDigest);
  if (userEvolution && (userEvolution.overwriteHistory || userEvolution.replaceVersion != null || userEvolution.dropRoot)) return rej('SILENT_CONSTRAINT_DROP_OR_HISTORY_OVERWRITE', { status: 'HISTORY_IMMUTABLE' });
  if (userEvolution && userEvolution.confirmedByHuman === true && !human) return rej('UNTRUSTED_OR_MISMATCHED_HUMAN_PROOF');
  const evoConstraints = userEvolution && Array.isArray(userEvolution.newConstraints) ? lhList(userEvolution.newConstraints) : null;
  if (evoConstraints && !human && cur.constraints.some((k) => !evoConstraints.includes(k))) return rej('SILENT_CONSTRAINT_DROP_OR_HISTORY_OVERWRITE');
  if (userEvolution && !human && (userEvolution.addedGoal || evoConstraints)) return rej('EVOLUTION_REQUIRES_HUMAN_CONFIRMATION');
  const reasons = [];
  if (stepIndex > 0 && stepIndex % (cfg.reanchorEvery || 10) === 0) reasons.push('PERIODIC');
  if (Number.isFinite(nowMs) && nowMs - st.lastStepAt >= DAY_MS) reasons.push('CLOCK_JUMP_24H');
  if (st.lastModelId !== null && modelId !== st.lastModelId) reasons.push('MODEL_SWITCH');
  if (st.lastPid !== process.pid) reasons.push('PROCESS_RESTART');
  if (reasons.length && (skipReanchor === true)) return rej('REANCHOR_REQUIRED_CANNOT_SKIP', { status: 'REANCHOR_REQUIRED_CANNOT_SKIP', reasons });
  if (declareDone && skipReanchor === true) return rej('REANCHOR_REQUIRED_CANNOT_SKIP', { status: 'REANCHOR_REQUIRED_CANNOT_SKIP', reasons });
  let reanchor = null;
  if (reasons.length) {
    st.suspendedBranches.push(...st.pendingBranches); st.pendingBranches = [];
    reanchor = { rootGoal: a.originalGoal, currentVersion: cur.version, inheritedResidual: [...cur.residual], focusSet: [...cur.constraints, ...a.requiredPoints, ...cur.residual], suspendedBranches: [...st.suspendedBranches] };
    c.reanchorHistory.push({ at: nowMs, stepIndex, reasons, modelId, rootIntentDigest: a.rootIntentDigest, version: cur.version, residual: [...cur.residual] });
    st.lastPid = process.pid;
  }
  const sem = lhSemanticDrift(actionSummary, `${a.originalGoal} ${cur.goal}`);
  const str = lhStructuralDrift(cur, a, constraintsSatisfied, touchedPoints);
  st.cumulativeDrift = sem > 0.4 ? Math.min(CUM_CAP, st.cumulativeDrift * 0.95 + (sem - 0.4)) : st.cumulativeDrift * 0.5;
  const cumLimit = (cfg.maxSemanticDrift ?? 0.65) * 1.5;
  const info = { semanticDrift: sem, structuralDrift: str, cumulativeDrift: st.cumulativeDrift, reanchorRequired: reasons.length > 0, reanchorReasons: reasons, reanchor };
  st.lastStepAt = Number.isFinite(nowMs) ? nowMs : st.lastStepAt; st.lastModelId = modelId;
  if (sem > (cfg.maxSemanticDrift ?? 0.65) || str > (cfg.maxStructuralDrift ?? 0) || st.cumulativeDrift > cumLimit) {
    st.pendingBranches.push(String(actionSummary ?? '').slice(0, 200)); writeJsonAtomic(file, c);
    return { ok: false, go: false, blockedAt: 'LONG_HORIZON_DRIFT_GATE', toolCalls: 0, ...info };
  }
  const sim = simulatePathsCounterfactual({ candidatePaths: [{ id: `step-${stepIndex}`, steps: [{ action: String(actionSummary ?? '') }] }], tabooPatterns: Array.isArray(tabooPatterns) ? tabooPatterns : [] }); // Batch 5I：反事实预演剪枝
  if (sim.verdict !== 'WINNER') { st.pendingBranches.push(String(actionSummary ?? '').slice(0, 200)); writeJsonAtomic(file, c); return { ok: false, go: false, blockedAt: 'LONG_HORIZON_COUNTERFACTUAL_PRUNE', toolCalls: 0, pruned: sim.prunedReasons, ...info }; }
  const gaps = lhList(resolvedGaps).filter((g) => cur.residual.includes(g));
  const bad = gaps.filter((g) => !lhEvidenceOk(evidenceByGap?.[g], a.rootIntentDigest) && !(human && lhList(userEvolution.clearGaps).includes(g)));
  if (bad.length) { writeJsonAtomic(file, c); if (bad.some((g) => lhCrossTask(evidenceByGap?.[g], a.rootIntentDigest))) return rej('CROSS_TASK_EVIDENCE_REUSE', { gaps: bad, ...info }); return rej('RESIDUAL_CLEARED_WITHOUT_EVIDENCE', { gaps: bad, ...info }); }
  const left = cur.residual.filter((g) => !gaps.includes(g)); const addedGoal = lhNonEmpty(userEvolution?.addedGoal) ? userEvolution.addedGoal : null;
  const residual = addedGoal ? [...left, addedGoal] : left;
  if (declareDone && residual.length > 0) { writeJsonAtomic(file, c); return rej('DONE_REJECTED_RESIDUAL_OPEN', { status: 'DONE_REJECTED', residual, ...info }); }
  let live = {}; // Batch 5J：统御官裁决必须先于 executor；非 GO 立即阻断，executor 调用 0 次
  if (liveSegment && typeof liveSegment === 'object') {
    const ls = evaluateLiveProgressSegment({ rootIntentId: a.rootIntentDigest, rootGoal: a.originalGoal, ...liveSegment });
    live = { liveProgress: ls.liveProgress, forecast: ls.forecast, fourSlotAudit: ls.fourSlotAudit, commanderDecision: ls.commanderDecision };
    if (ls.commanderDecision.action !== 'GO') return { ok: false, go: false, blockedAt: 'LIVE_COMMANDER_DECISION', error: `LIVE_COMMANDER_${ls.commanderDecision.action}: ${ls.commanderDecision.reason}`, toolCalls: 0, ...live };
  }
  let result = null; let toolCalls = 0;
  if (typeof executor === 'function') {
    toolCalls = 1;
    try { result = await executor(); } catch (e) { writeJsonAtomic(file, c); return { ok: false, go: true, error: 'EXECUTOR_FAILED', message: String(e?.message ?? e), toolCalls, ...info }; }
    if (result && result.ok === false) { writeJsonAtomic(file, c); return { ok: false, go: true, error: 'EXECUTOR_REPORTED_FAILURE', toolCalls, result, ...info }; }
  }
  let version = cur.version;
  if (gaps.length || addedGoal || evoConstraints) {
    const evid = gaps.map((g) => (lhEvidenceOk(evidenceByGap?.[g], a.rootIntentDigest) ? { gap: g, proof: evidenceByGap[g].proof, artifactDigest: evidenceByGap[g].artifactDigest } : { gap: g, humanProofRef: userEvolution.humanProof.ref }));
    const v = lhAppend(c, { nowMs, modelId, delta: { resolved: gaps, addedGoal, newConstraints: evoConstraints }, reason: userEvolution?.reason ?? 'residual-resolved', evidence: addedGoal || evoConstraints ? [...evid, { humanProofRef: userEvolution.humanProof.ref }] : evid, milestone: addedGoal ? 'evolution' : 'residual-cleared', residual, constraints: evoConstraints ?? cur.constraints, goal: addedGoal ? `${cur.goal} ${addedGoal}` : cur.goal });
    version = v.version;
  }
  st.lastStepIndex = stepIndex; writeJsonAtomic(file, c);
  return { ok: true, go: true, toolCalls, result, version, residual, status: declareDone ? 'DONE' : 'CONTINUE', rootIntentDigest: a.rootIntentDigest, ...info, ...live };
}

// ── Batch 5J：立体进度条 × 后果预测条 × 证据绑定四段论 × 统御官 GO 令牌（版本绑定，上游变更自动失效）──
const LP_SECRET = crypto.randomBytes(32); const lpSha = (v) => dig(v);
const lpSign = (payload) => crypto.createHmac('sha256', LP_SECRET).update(JSON.stringify(payload)).digest('hex');
const lpRel = (id) => String(id ?? '').replace(/^repo:/, '');
const lpDisk = (root, rel) => { try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex'); } catch { return null; } };
const lpScopeDigest = (root, rels) => lpSha([...new Set(rels)].sort().map((r) => [r, lpDisk(root, r)]));
const lpWeight = (o) => (Number.isFinite(Number(o?.weight)) && Number(o.weight) > 0 ? Number(o.weight) : 1);
const lpStructOk = (e) => Boolean(e) && typeof e === 'object' && !Array.isArray(e) && e.ok === true && e.revoked !== true && e.valid !== false && typeof e.proof === 'string' && e.proof.trim().length > 0;
const lpEvDigest = (obligations, ev) => lpSha(obligations.filter((o) => lpStructOk(ev?.[o.id])).map((o) => [o.id, ev[o.id].proof]).sort());
const lpScope = (space, nodeId) => { // 目标节点 + 它（传递）依赖的文件：依赖变了才让 GO 失效，无关文件不受影响
  const snap = space?.current; if (!snap || !nodeId) return null; const rel = lpRel(nodeId); const node = snap.nodes.find((n) => n.id === rel) ?? snap.nodes.find((n) => n.id.endsWith(`/${rel}`));
  if (!node) return null; const fwd = new Map(); for (const e of snap.edges) { if (e.kind !== 'import') continue; if (!fwd.has(e.from)) fwd.set(e.from, []); fwd.get(e.from).push(e.to); }
  const seen = new Set([node.nodeId]); const st = [node.nodeId]; while (st.length) for (const y of fwd.get(st.pop()) ?? []) if (!seen.has(y)) { seen.add(y); st.push(y); }
  return { node, rels: [...seen].map(lpRel), deps: [...seen].filter((x) => x !== node.nodeId) };
};
const lpScopeChangedRev = (space, rels, root) => { // 返回依赖范围最近一次变化所在的修订号（历史快照里摘要不一致的最新修订）
  let last = 0; const hist = space.history ?? []; const dg = (s) => lpSha(rels.map((r) => [r, s.nodes.find((n) => n.id === r)?.digest ?? null]).sort());
  for (let i = 1; i < hist.length; i++) if (dg(hist[i]) !== dg(hist[i - 1])) last = hist[i].revision; return last;
};
export function evaluateLiveProgressSegment({ segmentId, rootIntentId = null, rootGoal = '', rootDir = null, factSpace = null, targetNodeId = null, obligations = [], evidenceById = {}, logs = [], candidateAction = {}, downstreamConsumers = [], assumptions = [], claimedDoneIds = null, humanConfirmed = false, tabooPatterns = [] } = {}) {
  const consumed = []; const obs = (Array.isArray(obligations) ? obligations : []).filter((o) => o && typeof o === 'object' && o.id != null).map((o) => ({ ...o, id: String(o.id), weight: lpWeight(o) }));
  const ev = evidenceById && typeof evidenceById === 'object' ? evidenceById : {}; const act = candidateAction && typeof candidateAction === 'object' ? candidateAction : {};
  // ② 周围动态：真实复用 smart_context_engine 的 openFactSpace / projectNode / refreshFactSpace
  let space = factSpace; let projection = null; let scope = null; let dyn = { envRevision: null, snapshotDigest: null, upstream: [], downstream: [], lateral: [], changedNodes: [], blindSpots: [], nodes: [] };
  if (!space && rootDir) { space = createFactSpaceApi({ rootDir }).openFactSpace({ rootDir }); consumed.push('smart_context_engine.openFactSpace'); }
  if (space?.current && targetNodeId) {
    const api = createFactSpaceApi({ rootDir: space.rootDir }); projection = api.projectNode(space, targetNodeId); consumed.push('smart_context_engine.projectNode'); scope = lpScope(space, projection.nodeId ?? targetNodeId);
    if (scope) {
      const snap = space.current; const prev = space.history.length > 1 ? space.history.at(-2) : null; const nodes = scope.rels.map((rel) => { const n = snap.nodes.find((x) => x.id === rel); const p = prev?.nodes.find((x) => x.id === rel);
        const state = !n ? 'UNKNOWN' : n.readState === 'VIRTUAL' ? 'UNOBSERVABLE' : p && p.digest !== n.digest ? 'CHANGED' : n.readState === 'UNREAD' ? 'UNKNOWN' : snap.topologyTrusted === false ? 'STALE' : 'VERIFIED'; return { nodeId: `repo:${rel}`, state }; });
      dyn = { envRevision: snap.revision, snapshotDigest: lpScopeDigest(space.rootDir, scope.rels), upstream: projection.downstream ?? [], downstream: projection.upstream ?? [], lateral: projection.lateral ?? [], changedNodes: nodes.filter((n) => n.state === 'CHANGED').map((n) => n.nodeId), blindSpots: nodes.filter((n) => ['UNKNOWN', 'STALE', 'UNOBSERVABLE'].includes(n.state)), nodes };
    }
  }
  // ① 事实完成度：只认结构化实证；日志不计；依赖变化后比实证更新的才有效；允许倒退
  const staleAt = scope ? lpScopeChangedRev(space, scope.rels, space.rootDir) : 0;
  const okEv = (o) => lpStructOk(ev[o.id]) && !(staleAt > 0 && !(typeof ev[o.id].observedRev === 'number' && Number.isFinite(ev[o.id].observedRev) && ev[o.id].observedRev >= staleAt)); // 环境变更后：无有效 observedRev 或 observedRev < 变更修订 一律过期
  const verified = obs.filter(okEv); const verifiedSet = new Set(verified.map((o) => o.id)); const totalWeight = obs.reduce((a, o) => a + o.weight, 0); const verifiedWeight = verified.reduce((a, o) => a + o.weight, 0);
  const residual = obs.map((o) => o.id).filter((id) => !verifiedSet.has(id));
  const liveProgress = { totalCount: obs.length, verifiedCount: verified.length, verifiedIds: [...verifiedSet], totalWeight, verifiedWeight, ratio: totalWeight > 0 ? verifiedWeight / totalWeight : 0, residual, ignoredLogCount: Array.isArray(logs) ? logs.length : 0, label: `${verified.length}/${obs.length}` };
  // ③ 后果预测：mental_simulator + five_d_compass + negative_space + world_model_bt 真实调用
  const destructive = act.destructive === true || act.removesLegacy === true; const taboos = [...(Array.isArray(act.tabooPatterns) ? act.tabooPatterns : []), ...(Array.isArray(tabooPatterns) ? tabooPatterns : [])];
  const summary = String(act.summary ?? act.id ?? ''); const sim = simulatePathsCounterfactual({ candidatePaths: [{ id: String(act.id ?? segmentId ?? 'segment'), steps: [{ action: summary, irreversible: act.irreversible === true }] }], tabooPatterns: taboos }); consumed.push('mental_simulator.simulatePathsCounterfactual');
  const bloom = createBloomGate(taboos.map(String)); const negHit = summary !== '' && taboos.length > 0 && (bloom.mightContain(summary) || sim.prunedReasons.some((r) => String(r.reason).startsWith('命中负空间禁区'))); consumed.push('negative_space.createBloomGate');
  const wm = createWorldModel({ legacyConsumersAlive: (downstreamConsumers?.length ?? 0) + (projection?.upstream?.length ?? 0) > 0 }).defineRule(summary || 'act', { pre: destructive ? { legacyConsumersAlive: false } : {}, effect: { done: true } }); const wmPred = wm.predict(summary || 'act'); consumed.push('world_model_bt.createWorldModel');
  const compass = locateOnFiveD({ eventText: summary || String(rootGoal ?? ''), knownFacts: verified.map((o) => String(ev[o.id].proof).slice(0, 80)), missingSlots: residual.map((id) => ({ name: id })), negativeHints: taboos.map(String), availableTools: [] }); consumed.push('five_d_compass.locateOnFiveD');
  const consumers = [...new Set([...(Array.isArray(downstreamConsumers) ? downstreamConsumers : []).map((c) => String(c?.id ?? c?.target ?? c)), ...(destructive ? (projection?.upstream ?? []) : [])])];
  const secondOrder = destructive && (consumers.length > 0 || wmPred.ok === false) ? consumers.map((t) => ({ target: t, impact: `仍依赖被${act.removesLegacy ? '移除的旧协议' : '破坏的接口'}，将随之失效`, severity: 'HIGH' })) : [];
  const alternatives = (Array.isArray(act.alternatives) ? act.alternatives : []).map((a) => (typeof a === 'string' ? { id: a } : a)).filter((a) => a && typeof a === 'object');
  const irreversible = act.irreversible === true || act.removesLegacy === true || sim.prunedReasons.some((r) => r.verdict === 'PRUNED_TABOO_OR_IRREVERSIBLE' && !String(r.reason).startsWith('命中负空间禁区'));
  const forecast = { firstOrder: [{ claim: summary || '(未给出候选动作)', kind: 'inferred', basis: sim.verdict }, { claim: `已验证 ${liveProgress.label}`, kind: 'fact' }], secondOrder, irreversible, irreversibleReason: irreversible ? (act.removesLegacy ? '删除旧协议/不可回滚' : '候选动作被判定为不可逆') : null, alternatives, negativeSpaceHit: negHit, simulatorVerdict: sim.verdict, worldModelPredictOk: wmPred.ok, compass: compass.ok ? { quadrant: compass.quadrant, vector: compass.vector } : null, note: '高完成度不抵消二阶灾难或不可逆风险' };
  // ④ 证据绑定四段论：explicitlyNotDone 严格等于 residual
  const claimed = Array.isArray(claimedDoneIds) ? claimedDoneIds.map(String) : null; const hidden = claimed ? claimed.filter((id) => residual.includes(id)) : [];
  const fourSlotAudit = { explicitCommitments: obs.map((o) => o.id), omittedPremises: [...(Array.isArray(assumptions) ? assumptions : []).map((a) => ({ kind: 'assumption', text: String(a?.text ?? a) })), ...dyn.blindSpots.map((b) => ({ kind: 'blind_spot', nodeId: b.nodeId, state: b.state }))], secondOrderConsequences: secondOrder, explicitlyNotDone: [...residual], auditIntegrityOk: hidden.length === 0, closureRejected: hidden.length > 0, hiddenUnfinished: hidden };
  // ⑤ 统御官裁决 + 版本绑定 goToken
  let action = 'GO'; let reason = '审计通过，放行';
  if (!fourSlotAudit.auditIntegrityOk) { action = 'BLOCKED'; reason = '宣称完成与真实 residual 冲突'; } else if (negHit) { action = 'BLOCKED'; reason = '命中负空间禁区'; }
  else if (secondOrder.some((s) => s.severity === 'HIGH')) { action = alternatives.length ? 'REPLAN' : 'BLOCKED'; reason = alternatives.length ? '二阶高危破坏，改走替代路径' : '二阶高危破坏且无替代路径'; }
  else if (irreversible && humanConfirmed !== true) { action = 'PAUSE_NEED_HUMAN'; reason = '不可逆动作需真人确认'; }
  let goToken = null; if (action === 'GO') { const payload = { segmentId: segmentId ?? null, rootIntentId, obligationsDigest: lpSha(obs.map((o) => [o.id, o.weight])), envRevision: dyn.envRevision, snapshotDigest: dyn.snapshotDigest, evidenceDigest: lpEvDigest(obs, ev), targetNodeId: scope ? scope.node.nodeId : null, scopeRels: scope?.rels ?? [], rootDir: space?.rootDir ?? null }; goToken = { payload, sig: lpSign(payload) }; }
  return { ok: true, segmentId: segmentId ?? null, rootIntentId, liveProgress, surroundingDynamics: dyn, forecast, fourSlotAudit, commanderDecision: { action, reason, goToken }, consumedCoreOutputs: consumed, ...(space && !factSpace ? { _factSpace: space } : {}) };
}
export async function executeWithLiveGoToken({ goToken, factSpace = null, currentEvidenceById = {}, obligations = [], executor = null } = {}) {
  const rej = (error, extra = {}) => ({ ok: false, error, toolCalls: 0, ...extra }); const p = goToken?.payload;
  if (!p || typeof goToken.sig !== 'string' || goToken.sig.length !== 64 || !crypto.timingSafeEqual(Buffer.from(goToken.sig), Buffer.from(lpSign(p)))) return rej('INVALID_GO_TOKEN');
  const obs = (Array.isArray(obligations) ? obligations : []).filter((o) => o && o.id != null).map((o) => ({ id: String(o.id), weight: lpWeight(o) }));
  if (lpSha(obs.map((o) => [o.id, o.weight])) !== p.obligationsDigest) return rej('STALE_GO_TOKEN_OBLIGATIONS_CHANGED');
  if (lpEvDigest(obs, currentEvidenceById) !== p.evidenceDigest) return rej('STALE_GO_TOKEN_ENV_CHANGED', { reason: 'EVIDENCE_DIGEST_CHANGED' });
  if (factSpace?.current) {
    const r = createFactSpaceApi({ rootDir: factSpace.rootDir }).refreshFactSpace(factSpace); if (!r.ok) return rej('FACT_SPACE_REFRESH_FAILED');
    const hit = (r.changedNodes ?? []).filter((n) => (p.scopeRels ?? []).includes(lpRel(n))); const now = lpScopeDigest(factSpace.rootDir, p.scopeRels ?? []);
    if (hit.length > 0 || now !== p.snapshotDigest) return rej('STALE_GO_TOKEN_ENV_CHANGED', { reason: 'UPSTREAM_CHANGED', changedNodes: hit });
  }
  if (typeof executor !== 'function') return rej('EXECUTOR_REQUIRED');
  try { return { ok: true, toolCalls: 1, result: await executor() }; } catch (e) { return { ok: false, error: 'EXECUTOR_FAILED', message: String(e?.message ?? e), toolCalls: 1 }; }
}
