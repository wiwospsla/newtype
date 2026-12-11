// core/shift_board.mjs — 多节点并行班次核（只用 node:fs / node:path · 零相对 import · <=170 行）
// 长链任务按「节点」推进：每个节点有依赖、目标产物路径、租约；完成一个节点先做微复盘（要物证 + 抽检通过），
// 每完成 K 个节点做一次阶段全景复盘；多个 AI 靠「过期租约 + 路径冲突检查」无锁分班，断点后别人能无缝接班。
// 只给下游喂上游已完成节点的折叠摘要（<=240 字，原文留在 rawRefs），防止长链 Context Rot。
import fs from 'node:fs';
import path from 'node:path';

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const posInt = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 1 ? Math.floor(Number(v)) : d);
const normPath = (p) => str(p).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
const clash = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const FOLD_MAX = 240;
const fold = (s) => { const t = str(s); return t.length <= FOLD_MAX ? t : `${t.slice(0, FOLD_MAX - 1)}…`; };

export const SHIFT_CONTRACT = Object.freeze({
  node: Object.freeze(['id', 'title', 'dependsOn[]', 'targetOutputs[]', 'status(open|leased|done)', 'lease{agentId,claimedAt,expiresAt}', 'foldedSummary(<=240)', 'rawRefs[]']),
  rules: Object.freeze(['依赖全 done 才可领', '目标产物路径与在跑节点冲突不可领', '租约过期自动回 open', '完成必须带 rawRefs 且抽检 ok:true', '每 K 个完成节点触发阶段复盘']),
});

const mkNode = (n) => ({
  id: str(n.id), title: str(n.title) || str(n.id), dependsOn: arr(n.dependsOn).map(str).filter(Boolean),
  targetOutputs: arr(n.targetOutputs).map(str).filter(Boolean), status: 'open', lease: null, foldedSummary: '', rawRefs: [],
});

/** 建班次板：同 id 只留第一个，无 id 的丢弃 */
export function createShiftBoard(goal, nodes = [], { retroInterval = 3 } = {}) {
  const seen = new Set(); const list = [];
  for (const n of arr(nodes)) {
    if (!isRec(n) || !str(n.id) || seen.has(str(n.id))) continue;
    seen.add(str(n.id)); list.push(mkNode(n));
  }
  return { goal: str(goal), retroInterval: posInt(retroInterval, 3), doneSinceLastRetro: 0, retros: [], nodes: list };
}

/** 领一个就绪节点：先回收过期租约，再挑「依赖全 done 且产物路径不撞在跑节点」的第一个 open 节点 */
export function claimReadyNode(board, { agentId, ttlMs = 300000, now = Date.now() } = {}) {
  if (!isRec(board) || !Array.isArray(board.nodes)) return { ok: false, error: 'BAD_BOARD' };
  const who = str(agentId);
  if (!who) return { ok: false, error: 'NO_AGENT_ID' };
  for (const n of board.nodes) if (n.status === 'leased' && !(Number(n.lease?.expiresAt) > now)) { n.status = 'open'; n.lease = null; }
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const busy = board.nodes.filter((n) => n.status === 'leased').flatMap((n) => arr(n.targetOutputs).map(normPath));
  const node = board.nodes.find((n) => n.status === 'open'
    && arr(n.dependsOn).every((d) => byId.get(d)?.status === 'done')
    && !arr(n.targetOutputs).map(normPath).some((p) => busy.some((b) => clash(p, b))));
  if (!node) return { ok: false, reason: 'NO_READY_NODE' };
  node.status = 'leased'; node.lease = { agentId: who, claimedAt: now, expiresAt: now + posInt(ttlMs, 300000) };
  return { ok: true, node, upstreamSummaries: node.dependsOn.map((d) => ({ id: d, summary: byId.get(d).foldedSummary, rawRefs: byId.get(d).rawRefs })) };
}

/** 完成节点 + 微复盘：只有租约持有人、带物证 rawRefs、抽检 probeResult.ok===true 才算 done，否则放回 open */
export function completeNodeWithMicroRetro(board, nodeId, { agentId, summary = '', rawRefs = [], probeResult = null, now = Date.now() } = {}) {
  const node = arr(board?.nodes).find((n) => n.id === str(nodeId));
  if (!node) return { ok: false, error: 'UNKNOWN_NODE' };
  if (node.status !== 'leased' || node.lease?.agentId !== str(agentId)) return { ok: false, error: 'NOT_LEASE_HOLDER' };
  const refs = arr(rawRefs).map(str).filter(Boolean);
  if (!refs.length || probeResult?.ok !== true) {
    node.status = 'open'; node.lease = null;
    return { ok: false, error: 'MICRO_RETRO_REJECTED', nodeId: node.id, reason: !refs.length ? 'NO_RAW_REFS' : 'PROBE_NOT_OK' };
  }
  node.status = 'done'; node.lease = null; node.foldedSummary = fold(summary); node.rawRefs = refs; node.doneAt = now;
  board.doneSinceLastRetro = (Number(board.doneSinceLastRetro) || 0) + 1;
  return { ok: true, nodeId: node.id, needMilestoneRetro: board.doneSinceLastRetro >= board.retroInterval };
}

/** 阶段全景复盘：清零计数；体检不健康或截面有冲突就自动插入一个 repair:retro_N 修复节点 */
export function runMilestoneRetro(board, { healthOk = true, sheafConflicts = [] } = {}) {
  const n = arr(board?.retros).length + 1;
  const conflicts = arr(sheafConflicts);
  const repair = healthOk !== true || conflicts.length > 0;
  const action = repair ? 'REPAIR_NODE_INSERTED' : 'CONTINUE';
  const repairId = `repair:retro_${n}`;
  board.doneSinceLastRetro = 0;
  board.retros.push({ n, doneCount: board.nodes.filter((x) => x.status === 'done').length, healthOk: healthOk === true, conflicts: conflicts.length, action });
  if (repair) board.nodes.push({ ...mkNode({ id: repairId, title: `修复：阶段复盘 ${n} 发现 ${healthOk === true ? '' : '体检不健康 '}${conflicts.length ? `${conflicts.length} 处截面冲突` : ''}`.trim() }) });
  return { ok: true, n, action, ...(repair ? { insertedNodeId: repairId } : {}) };
}

/** 只读摘要（给 HTTP / MCP 用） */
export function summarizeShiftBoard(board) {
  const nodes = arr(board?.nodes); const count = (s) => nodes.filter((x) => x.status === s).length;
  return { goal: str(board?.goal), total: nodes.length, open: count('open'), leased: count('leased'), done: count('done'), doneSinceLastRetro: Number(board?.doneSinceLastRetro) || 0, retroInterval: posInt(board?.retroInterval, 3), retros: arr(board?.retros).length, leases: nodes.filter((x) => x.status === 'leased').map((x) => ({ id: x.id, agentId: x.lease?.agentId, expiresAt: x.lease?.expiresAt })) };
}

/** 原子写盘：先写同目录临时文件再 rename，中途崩溃不会留下半截 JSON */
export function saveShiftBoard(filePath, board) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(board, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
  return { ok: true, filePath };
}

/** 安全读取：缺文件 / 坏 JSON / 结构不对 一律返回空板 */
export function loadShiftBoard(filePath) {
  try {
    const b = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (isRec(b) && Array.isArray(b.nodes)) return { ...createShiftBoard(b.goal, [], { retroInterval: b.retroInterval }), ...b, retros: arr(b.retros) };
  } catch (_err) { void _err; /* 缺文件或坏文件：当作空板 */ }
  return createShiftBoard('');
}
