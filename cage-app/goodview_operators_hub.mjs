// cage-app/goodview_operators_hub.mjs — 好视图算子枢纽（零外部依赖）
// 8 个算子 + 边界定位器注册成微内核知识源：谁举手谁上（机会主义），绝不强制全跑；也支持点名单个算子。
// 汇总触发算子的 actionSignal 与统一可注入文本 injectPrompt。边界先行否决；内层 ok:false 与「无异常」噪音绝不注入。
import { defineViewBoundary, locateInBoundary } from '../core/view_boundary.mjs';
import { laplacianScaleLift, nonAbelianCommutator, counterfactualQuotient, spectralCycleDetect } from '../core/goodview_ops_geometry.mjs';
import { functorialBridgeMigrate, negativeSpaceInvert, bisociateBlend, couplePossibleWorlds } from '../core/goodview_ops_algebra.mjs';
import { createMicrokernelBoard, registerKnowledgeSource } from '../core/microkernel_board.mjs';
import { noteFault } from '../core/safe_io.mjs';

/** 算子名 → { key: situation 里存放入参的键, urgency, run } */
const OPS = Object.freeze({
  laplacianScaleLift: { key: 'graph', urgency: 0.5, run: (a) => laplacianScaleLift(a) },
  nonAbelianCommutator: { key: 'commutator', urgency: 0.45, run: (a) => nonAbelianCommutator(a) },
  counterfactualQuotient: { key: 'actions', urgency: 0.5, run: (a) => counterfactualQuotient(a) },
  spectralCycleDetect: { key: 'series', urgency: 0.8, run: (a) => spectralCycleDetect(Array.isArray(a) ? a : a?.series, a?.options) },
  functorialBridgeMigrate: { key: 'functor', urgency: 0.4, run: (a) => functorialBridgeMigrate(a) },
  negativeSpaceInvert: { key: 'negativeSpace', urgency: 0.55, run: (a) => negativeSpaceInvert(a) },
  bisociateBlend: { key: 'blend', urgency: 0.35, run: (a) => bisociateBlend(a) },
  couplePossibleWorlds: { key: 'worlds', urgency: 0.7, run: (a) => couplePossibleWorlds(a) },
});
export const GOODVIEW_OP_NAMES = Object.freeze(Object.keys(OPS));

/** 「无异常/继续推进」类信号：不值得占提示词。 */
const NOISE = {
  spectralCycleDetect: (v) => v.oscillating === false,
  negativeSpaceInvert: (v) => !(v.absent?.length > 0),
  locateInBoundary: (v) => v.zone === 'CORE_INSIDE',
  nonAbelianCommutator: (v) => v.commutes === true,
  laplacianScaleLift: (v) => !(v.compressionRatio < 1),
  counterfactualQuotient: (v) => !(v.redundant?.length > 0),
  functorialBridgeMigrate: (v) => v.faithful === true,
  bisociateBlend: (v) => !(v.ideas?.length > 0),
  couplePossibleWorlds: (v) => v.anomaly !== true && !(v.contracted?.length > 0),
};
const isNoise = (id, v) => (NOISE[id] ? NOISE[id](v) : false);

const plain = (o) => JSON.parse(JSON.stringify(o ?? null));
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
/** 严格时间：只接受有限数字或非空纯数字字符串；其余（boolean/array/null/空白串/NaN）一律 NaN。 */
const parseTime = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : NaN);

/** extraOps 可注入/覆盖算子 { 名: { key, urgency, run } }（测试用计数算子、业务自定义算子）。 */
export function createGoodViewOperatorsHub({ extraOps = {} } = {}) {
  const ops = { ...OPS }; for (const [n, o] of Object.entries(isObj(extraOps) ? extraOps : {})) if (n !== "__proto__" && n !== "locateInBoundary" && typeof o?.run === "function") ops[n] = { key: String(o.key || n), urgency: Number(o.urgency) || 0.5, run: o.run };
  const opNames = Object.keys(ops);
  let cur = { situation: {}, opArgs: null };
  const board = createMicrokernelBoard('goodview_operators_hub');
  const argsFor = (name) => { const o = ops[name]; const s = cur.situation?.[o.key]; return s === undefined ? null : s; };
  for (const [name, o] of Object.entries(ops)) {
    registerKnowledgeSource(board, {
      id: name, circle: 'env', urgency: () => o.urgency,
      canTrigger: () => argsFor(name) !== null,
      run: () => plain(o.run(argsFor(name))),
    });
  }
  registerKnowledgeSource(board, {
    id: 'locateInBoundary', circle: 'risk', urgency: () => 0.9,
    canTrigger: () => isObj(cur.boundary),
    run: () => plain(locateInBoundary(defineViewBoundary(cur.boundary), cur.state ?? {}, cur.timing ?? {})),
  });
  const runOne = (id) => {
    const src = board.sources.find((s) => s.id === id);
    try {
      if (id === 'locateInBoundary' ? !cur.boundary : argsFor(id) === null) return { id, ok: false, error: id === 'locateInBoundary' ? 'MISSING_BOUNDARY' : 'MISSING_ARGS' };
      return { id, ok: true, value: src.run(board) };
    } catch (e) { noteFault(`goodview_hub.${id}`, e, null); return { id, ok: false, error: String(e?.message || e).slice(0, 160) }; }
  };

  /**
   * evaluateSituation({ boundary, state, situation, opName, opArgs, nowMs, observedAtMs, maxSignals })
   * boundary 存在时（auto/named 一致）最先定位：OUT_OF_DOMAIN/STALE_EXPIRED 硬阻断，下游算子 0 调用。
   * 缺失/非法时间戳一律传 NaN（判过期，绝不补 nowMs 洗白旧证据）。只收 ok:true 且非噪音的信号，最多 maxSignals 条。
   */
  function evaluateSituation({ boundary = null, state = {}, situation = {}, opName = '', opArgs = undefined, nowMs, observedAtMs, maxSignals = 2 } = {}) {
    const name = String(opName || '');
    if (name && !ops[name] && name !== 'locateInBoundary') return { ok: false, error: 'UNKNOWN_OP', known: [...opNames, 'locateInBoundary'], actionSignals: [], injectPrompt: '' };
    const sit = isObj(situation) ? { ...situation } : {};
    if (name && ops[name] && opArgs !== undefined) sit[ops[name].key] = opArgs;
    const st = isObj(state) ? state : {};
    const timing = {}; const nowT = parseTime(nowMs); if (Number.isFinite(nowT)) timing.nowMs = nowT;
    // 仅「未提供(undefined)」才回退 state.observedAtMs；显式传入非法值绝不洗白。未来时间戳按过期处理。
    let obsT = parseTime(observedAtMs === undefined ? st.observedAtMs : observedAtMs);
    if (Number.isFinite(obsT) && Number.isFinite(nowT) && obsT > nowT) obsT = NaN;
    timing.observedAtMs = obsT;
    cur ={ situation: sit, boundary: isObj(boundary) ? boundary : null, state: st, timing, opArgs };
    const cap = Math.floor(Number(maxSignals)); const limit = Number.isFinite(cap) && cap >= 0 ? cap : 2;
    const mode = name ? 'named' : 'auto';
    const downstream = name ? (name === 'locateInBoundary' ? [] : [name]) : opNames.filter((id) => argsFor(id) !== null);
    const results = [];
    if (boundary !== null && boundary !== undefined && !cur.boundary) return { ok: false, error: 'BOUNDARY_FAILED', mode, vetoedByBoundary: false, blockedOps: downstream, triggered: [], skipped: [...opNames, 'locateInBoundary'], results, actionSignals: [], injectPrompt: '' };
    if (cur.boundary) {
      const b = runOne('locateInBoundary'); results.push(b);
      const inner = b.ok === true && b.value?.ok === true; const zone = inner ? b.value.zone : null;
      if (!inner || !['OUT_OF_DOMAIN', 'STALE_EXPIRED', 'CORE_INSIDE', 'NEAR_BOUNDARY'].includes(zone)) {
        return { ok: false, error: 'BOUNDARY_FAILED', mode, vetoedByBoundary: false, blockedOps: downstream, triggered: ['locateInBoundary'], skipped: [...opNames], results, actionSignals: [], injectPrompt: '' };
      }
      if (zone === 'OUT_OF_DOMAIN' || zone === 'STALE_EXPIRED') {
        const sig = { op: 'locateInBoundary', ...b.value.actionSignal };
        return { ok: true, mode, vetoedByBoundary: true, zone, blockedOps: downstream, triggered: ['locateInBoundary'], skipped: [...opNames], results, actionSignals: [sig], injectPrompt: sig.injectPrompt };
      }
    }
    for (const id of downstream) results.push(runOne(id));
    const urg = (id) => (id === 'locateInBoundary' ? 0.9 : ops[id]?.urgency ?? 0);
    const actionSignals = results.filter((r) => r.ok && r.value?.ok === true && r.value?.actionSignal && !isNoise(r.id, r.value))
      .sort((x, y) => urg(y.id) - urg(x.id)).slice(0, limit).map((r) => ({ op: r.id, ...r.value.actionSignal }));
    const injectPrompt = actionSignals.map((s) => s.injectPrompt).join('\n');
    const triggered = results.map((r) => r.id);
    const okAny = results.some((r) => r.ok && r.value?.ok === true);
    return { ok: results.length ? okAny : !name, mode, vetoedByBoundary: false, blockedOps: [], triggered, skipped: [...opNames, 'locateInBoundary'].filter((id) => !triggered.includes(id)), results, actionSignals, injectPrompt };
  }

  return { evaluateSituation, opNames };
}
