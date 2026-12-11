// core/effect_bus.mjs —— 统一类型效应总线：器官只“发射类型化效应”，主循环只在一处“按类型排空”。
// 目的：消灭散装全局 pending 变量与“算完没人接”的死输出（DEAD_OUTPUT）。零相对 import、零 npm 依赖、纯内存不写盘。
export const EFFECT_KINDS = Object.freeze(['INJECT_BRIEF', 'INJECT_STEP', 'BLOCK_TOOL', 'PERSIST', 'TELEMETRY']);

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

/** 新建一条空总线：pending 按类型分队列；consumed 是已排空的；unrouted 是被拒收的死输出；bySource 是各来源账。 */
export function createEffectBus() {
  const pending = {};
  for (const k of EFFECT_KINDS) pending[k] = [];
  return { pending, consumed: [], unrouted: [], bySource: {} };
}

const okBus = (b) => b && typeof b === 'object' && b.pending && typeof b.pending === 'object' && b.bySource && typeof b.bySource === 'object' && Array.isArray(b.consumed) && Array.isArray(b.unrouted);
const safeBus = (b) => (okBus(b) ? b : createEffectBus()); // null/残缺 bus 不崩：退化为一条空总线

const ledger = (bus, id) => (bus.bySource[id] ??= { emitted: 0, consumed: 0, rejected: 0, noOp: 0 });

/** 返回 null 表示合法；否则返回拒收原因。每种 kind 的必填字段不同，缺了就是死输出。 */
function whyInvalid(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'effect_not_object';
  if (!EFFECT_KINDS.includes(e.kind)) return `unknown_kind:${String(e.kind)}`;
  if (e.kind === 'INJECT_BRIEF' || e.kind === 'INJECT_STEP') return nonEmpty(e.section) && nonEmpty(e.text) ? null : 'missing_section_or_text';
  if (e.kind === 'BLOCK_TOOL') return Array.isArray(e.toolNames) && e.toolNames.length > 0 && e.toolNames.every(nonEmpty) ? null : 'missing_toolNames';
  return nonEmpty(e.key) ? null : 'missing_key'; // PERSIST / TELEMETRY
}

const sampleOf = (x) => { try { return JSON.stringify(x)?.slice(0, 160) ?? String(x); } catch { return String(x).slice(0, 160); } };

/** 器官输出入口：只认 { effects:[...] } 或 { noOp:true }。其余非空输出一律记入 unrouted（当场曝光）。 */
export function emitEffects(bus, sourceId, output) { bus = safeBus(bus);
  const id = nonEmpty(sourceId) ? sourceId : 'unknown_source';
  const led = ledger(bus, id);
  const isEmpty = output === undefined || output === null || (typeof output === 'object' && !Array.isArray(output) && Object.keys(output).length === 0);
  if (isEmpty) return { accepted: 0, rejected: 0 };
  const reject = (reason, sample) => { led.rejected++; bus.unrouted.push({ sourceId: id, reason, sample: sampleOf(sample) }); };
  if (typeof output !== 'object' || Array.isArray(output)) { reject('output_not_object', output); return { accepted: 0, rejected: 1 }; }
  if (output.noOp === true && !('effects' in output)) { led.noOp++; return { accepted: 0, rejected: 0 }; }
  if (!Array.isArray(output.effects)) { reject('no_effects_field', output); return { accepted: 0, rejected: 1 }; }
  let accepted = 0; let rejected = 0;
  for (const e of output.effects) {
    const why = whyInvalid(e);
    if (why) { reject(why, e); rejected++; continue; }
    bus.pending[e.kind].push({ ...e, sourceId: id, priority: Number(e.priority) || 0 });
    led.emitted++; accepted++;
  }
  return { accepted, rejected };
}

const byPriorityDesc = (a, b) => b.priority - a.priority;
function takeAll(bus, kind) {
  const q = bus.pending[kind].slice().sort(byPriorityDesc); // slice 后排序：Array.sort 稳定，同优先级保持发射先后
  bus.pending[kind].length = 0;
  return q;
}
function markConsumed(bus, items) {
  for (const it of items) { bus.consumed.push(it); ledger(bus, it.sourceId).consumed++; }
}

/** 取出全部 INJECT_BRIEF：按 priority 降序、同 section 只留最高优先级、总字数不超 maxChars；队列清空不重发。 */
export function drainBriefEffects(bus, { maxChars = 3600 } = {}) { bus = safeBus(bus);
  const all = takeAll(bus, 'INJECT_BRIEF');
  const seen = new Set(); const picked = []; let used = 0; let droppedCount = 0;
  for (const e of all) {
    if (seen.has(e.section)) { droppedCount++; continue; }
    const cost = e.text.length + (picked.length ? 1 : 0); // +1 = 段间换行
    if (used + cost > maxChars) { droppedCount++; continue; }
    seen.add(e.section); picked.push(e); used += cost;
  }
  markConsumed(bus, picked);
  return { text: picked.map((e) => e.text).join('\n'), sections: picked.map((e) => e.section), droppedCount };
}

/** 取出全部 INJECT_STEP（按 priority 降序），清空队列并记入 consumed；主循环每步末尾调用一次。 */
export function drainStepEffects(bus) { bus = safeBus(bus);
  const all = takeAll(bus, 'INJECT_STEP');
  markConsumed(bus, all);
  return { messages: all.map((e) => e.text), sections: all.map((e) => e.section) };
}

/** 把 TELEMETRY 汇总成 { [key]: value }；同 key 后发射者覆盖先发射者。 */
export function drainTelemetryEffects(bus) { bus = safeBus(bus);
  const all = takeAll(bus, 'TELEMETRY').reverse(); // 先把低优先级放前面，高优先级最后写入
  markConsumed(bus, all);
  const out = {};
  for (const e of all) out[e.key] = e.value;
  return out;
}

/** 取出全部 BLOCK_TOOL：返回去重后的被挡工具名与理由；队列清空只生效一轮，主循环在执行工具前调用。 */
export function drainBlockEffects(bus) { bus = safeBus(bus);
  const all = takeAll(bus, 'BLOCK_TOOL');
  markConsumed(bus, all);
  return { toolNames: [...new Set(all.flatMap((e) => e.toolNames))], reasons: all.map((e) => e.reason).filter(nonEmpty) };
}

/** 纯只读审计：unrouted 非空 = 有器官输出没人接。 */
export function busAuditReport(bus) { bus = safeBus(bus);
  const sum = (f) => Object.values(bus.bySource).reduce((n, s) => n + (s[f] || 0), 0);
  const pendingCount = Object.values(bus.pending).reduce((n, q) => n + q.length, 0);
  const totalEmitted = sum('emitted');
  const unconsumedWarning = totalEmitted > 0 && bus.consumed.length === 0 && pendingCount > 0;
  return { ok: bus.unrouted.length === 0, totalEmitted, totalConsumed: bus.consumed.length, pendingCount, ...(unconsumedWarning ? { unconsumedWarning: true } : {}), unroutedCount: bus.unrouted.length, unrouted: bus.unrouted, bySource: bus.bySource };
}
