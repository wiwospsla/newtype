// core/idle_worker.mjs — 后台空闲自代谢（人一发令立刻让道 · 只跑 R0/R1 · 零 import · <=140 行）
// 纯同步、无定时器：谁调用 runIdleTick 谁负责节奏（网关里用 unref 的 setInterval 调它）。
// 预算：每 tick 最多 maxStepsPerTick 个任务；R2/R3 高危写入任务一律不跑，记 BLOCKED_RISK；单任务抛错不拖垮其余。
export const IDLE_CONTRACT = Object.freeze({
  version: 1,
  defaults: { minIdleMs: 30000, maxStepsPerTick: 2 },
  allowedRisk: ['R0', 'R1'],
  blockedReason: 'BLOCKED_RISK',
  yieldReasons: ['BUSY', 'HUMAN_ACTIVE'],
  task: { id: 'string', riskLevel: 'R0|R1 才会被执行', run: 'function({ now })' },
  rule: '人一发令（markHumanActive）立刻让道；距上次人类活动不足 minIdleMs 或正忙则本 tick 什么都不跑',
});

const ALLOWED = new Set(['R0', 'R1']);
const HISTORY_MAX = 50;

export function createIdleWorker({ minIdleMs = 30000, maxStepsPerTick = 2, tasks = [] } = {}) {
  const minIdle = Math.max(0, Number(minIdleMs) || 0);
  const steps = Math.max(1, Math.floor(Number(maxStepsPerTick) || 2));
  const list = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t.id === 'string' && t.id);
  // 建好就当"人刚来过"：网关刚启动的头 minIdleMs 内绝不抢资源
  const state = { lastHumanActivityAt: Date.now(), running: false, history: [], ticks: 0, yields: 0, cursor: 0 };

  /** 人类一动就调：更新活跃时间戳，后面的 tick 自动让道 */
  function markHumanActive(now = Date.now()) {
    state.lastHumanActivityAt = Number(now);
    return { ok: true, lastHumanActivityAt: state.lastHumanActivityAt };
  }

  function runIdleTick({ now = Date.now(), isBusy = false } = {}) {
    if (isBusy === true || state.running) { state.yields += 1; return { ok: true, yielded: true, reason: 'BUSY' }; }
    if (now - state.lastHumanActivityAt < minIdle) { state.yields += 1; return { ok: true, yielded: true, reason: 'HUMAN_ACTIVE' }; }
    state.running = true;
    const ran = [];
    const blocked = [];
    const errors = [];
    try {
      const n = list.length;
      let attempted = 0;
      let i = 0;
      for (; i < n && attempted < steps; i += 1) { // 游标轮转：每次从上次停下的位置接着跑，后面的任务不会被饿死
        const t = list[(state.cursor + i) % n];
        if (!ALLOWED.has(t.riskLevel)) { blocked.push({ id: t.id, reason: 'BLOCKED_RISK', riskLevel: String(t.riskLevel ?? '') }); continue; }
        attempted += 1;
        try { t.run({ now }); ran.push(t.id); } catch (e) { errors.push({ id: t.id, error: String(e?.message ?? e) }); }
      }
      state.cursor = n ? (state.cursor + i) % n : 0;
    } finally { state.running = false; }
    state.ticks += 1;
    state.history.push({ at: now, ran, blocked: blocked.map((b) => b.id), errors: errors.length });
    if (state.history.length > HISTORY_MAX) state.history.shift();
    return { ok: true, yielded: false, ran, blocked, errors };
  }

  const status = () => ({
    lastHumanActivityAt: state.lastHumanActivityAt, running: state.running, ticks: state.ticks, yields: state.yields,
    minIdleMs: minIdle, maxStepsPerTick: steps, taskCount: list.length, tasks: list.map((t) => ({ id: t.id, riskLevel: String(t.riskLevel ?? '') })),
    historyCount: state.history.length, recent: state.history.slice(-5),
  });
  return { state, markHumanActive, runIdleTick, status };
}

/** 内存演示（不写盘、不起定时器）：人刚活跃 → 让道；空闲后 → 只跑 R0/R1，R2 被拒，抛错任务被隔离 */
export function idleSelfCheck() {
  const w = createIdleWorker({ minIdleMs: 1000, maxStepsPerTick: 2, tasks: [
    { id: 'scan_readonly', riskLevel: 'R0', run() {} },
    { id: 'writes_disk', riskLevel: 'R2', run() { throw new Error('不该被执行'); } },
    { id: 'flaky_probe', riskLevel: 'R1', run() { throw new Error('探针炸了'); } },
    { id: 'digest_notes', riskLevel: 'R0', run() {} },
  ] });
  w.markHumanActive(0);
  return { contract: IDLE_CONTRACT, humanActive: w.runIdleTick({ now: 500 }), busy: w.runIdleTick({ now: 5000, isBusy: true }), idle: w.runIdleTick({ now: 5000 }), status: w.status() };
}

const RECEIPT_KINDS = new Set(['gateway_forward', 'protocol_convert', 'mcp_tool_exec']);
const c01 = (x) => Math.min(1, Math.max(0, x));
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const numOr = (v, d) => (v == null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
// 对账配对优先级：traceId（精确）> action（含 receipt.tool/kind）> kind；预测带 traceId 时，只与同 traceId 或没标 traceId 的回执配
const PAIRERS = [
  (p, r) => p.traceId != null && r.traceId != null && String(r.traceId) === String(p.traceId),
  (p, r) => p.action && (p.traceId == null || r.traceId == null) && [r.action, r.tool, r.kind].includes(p.action),
  (p, r) => p.kind && (p.traceId == null || r.traceId == null) && r.kind === p.kind,
];

// 动作/步骤严格绑定：即使 traceId 相同，预测与回执都指明了动作/kind 且不一致 = 验证的不是同一命题，一律拒绝错配
const compat = (p, r) => {
  const ra = r.action || r.tool ? [r.action, r.tool].filter(Boolean).map(String) : r.kind ? [String(r.kind)] : [];
  const pa = p.action || p.kind;
  if (pa && ra.length && !ra.includes(String(pa))) return false;
  return !(p.kind && r.kind && String(p.kind) !== String(r.kind));
};

/** 脑内预演预测 vs 网关签发回执（必须带 hash）对账：预测成功率与现实相反 = surpriseSignal，并产出高优先级 corrections
 *  （字段即 living_world_atlas.upsertWorldNode 的入参；ref 加 surprise: 前缀，避免与 digest 已计票的同一条回执撞 ref 被当重复证据吞掉）。纯函数，不读盘写盘。 */
export function reconcilePredictionsWithReceipts(predictions = [], receipts = []) {
  const rs = (Array.isArray(receipts) ? receipts : []).filter((r) => r && typeof r === 'object' && typeof r.hash === 'string' && r.hash);
  const used = new Set(); const corrections = []; let matchedCount = 0; let errSum = 0;
  for (const p of Array.isArray(predictions) ? predictions : []) {
    if (!p || typeof p !== 'object') continue;
    let idx = -1;
    for (const pair of PAIRERS) { idx = rs.findIndex((r, i) => !used.has(i) && compat(p, r) && pair(p, r)); if (idx >= 0) break; }
    if (idx < 0) continue;
    used.add(idx); matchedCount += 1;
    const r = rs[idx]; const st = r.status ?? r.httpStatus;
    const ok = st != null && st !== '' && Number.isFinite(Number(st)) ? Number(st) < 400 : typeof r.ok === 'boolean' ? r.ok : !r.error;
    const pSucc = c01(numOr(p.predictedSuccess ?? p.successProb, 1 - c01(numOr(p.predictedRisk, 0.5))));
    const predictedOk = typeof p.predictedOk === 'boolean' ? p.predictedOk : pSucc >= 0.5;
    const predictionError = r6(Math.abs(pSucc - (ok ? 1 : 0))); errSum += predictionError;
    if (predictedOk === ok) continue;
    const action = String(p.action || r.action || r.kind || '');
    corrections.push({ domain: String(p.domain || 'gateway_runtime'), id: String(p.id || `exec:${r.kind}:${r.model}`), action, supports: ok, sourceTier: 'physical_test',
      ref: `surprise:receipt#${r.seq}:${r.hash.slice(0, 12)}`, surpriseSignal: true, priority: 'high', predictionError, surpriseDelta: r6((ok ? 1 - pSucc : -pSucc) * 0.5) });
  }
  return { ok: true, matchedCount, surpriseCount: corrections.length, meanError: matchedCount ? r6(errSum / matchedCount) : 0, corrections };
}

/** 只读消化网关签发的执行收据：seq > sinceSeq 的前 maxLines 条 → 活世界节点观测（不改原文件；文件缺失/损坏行安全跳过）。
 *  从最旧未消化的一条开始分批，lastSeq 只推进到真正看过的最后一条，下个 tick 接着消化，不会漏。 */
export function digestReceiptsIntoObservations(receiptsFile, { maxLines = 50, sinceSeq = -1 } = {}) {
  const since = Number.isInteger(sinceSeq) ? sinceSeq : -1;
  const cap = Math.max(1, Math.floor(Number(maxLines) || 50));
  const out = { ok: true, lastSeq: since, observations: [] };
  let text;
  try { text = process.getBuiltinModule('node:fs').readFileSync(String(receiptsFile), 'utf8'); } catch { return out; }
  let seen = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line || seen >= cap) continue;
    let r = null; try { r = JSON.parse(line); } catch { continue; }
    if (!r || !Number.isInteger(r.seq) || r.seq <= since) continue;
    seen += 1; out.lastSeq = Math.max(out.lastSeq, r.seq);
    if (!RECEIPT_KINDS.has(r.kind) || typeof r.hash !== 'string' || !r.hash) continue;
    const status = Number(r.status) || 0;
    out.observations.push({ domain: 'gateway_runtime', id: `exec:${r.kind}:${r.model}`, action: r.kind, supports: status >= 200 && status < 400, sourceTier: 'physical_test', ref: `receipt#${r.seq}:${r.hash.slice(0, 12)}` });
  }
  return out;
}
