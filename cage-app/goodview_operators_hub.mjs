// cage-app/goodview_operators_hub.mjs — 好视图算子枢纽（零外部依赖）
// 8 个算子 + 边界定位器注册成微内核知识源：谁举手谁上（机会主义），绝不强制全跑；也支持点名单个算子。
// 汇总所有触发算子的 actionSignal 与统一可注入文本 injectPrompt，供网关/AI 热路径直接注入。
import { defineViewBoundary, locateInBoundary } from '../core/view_boundary.mjs';
import { laplacianScaleLift, nonAbelianCommutator, counterfactualQuotient, spectralCycleDetect } from '../core/goodview_ops_geometry.mjs';
import { functorialBridgeMigrate, negativeSpaceInvert, bisociateBlend, couplePossibleWorlds } from '../core/goodview_ops_algebra.mjs';
import { createMicrokernelBoard, registerKnowledgeSource, tickOpportunisticSchedule } from '../core/microkernel_board.mjs';
import { noteFault } from '../core/safe_io.mjs';

/** 算子名 → { fn, key: situation 里存放入参的键, wants: 入参是否齐备, call } */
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

const plain = (o) => JSON.parse(JSON.stringify(o ?? null));
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

export function createGoodViewOperatorsHub() {
  let cur = { situation: {}, opArgs: null };
  const board = createMicrokernelBoard('goodview_operators_hub');
  const argsFor = (name) => { const o = OPS[name]; const s = cur.situation?.[o.key]; return s === undefined ? null : s; };
  // 机会主义注册：只有 situation 带了该算子的入参才举手；没入参的算子 0 执行
  for (const [name, o] of Object.entries(OPS)) {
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

  /**
   * evaluateSituation({ boundary, state, situation, opName, opArgs, mode, nowMs, observedAtMs })
   * 不给 opName = 机会主义按需唤醒（auto）；给了 opName 则点名单个算子（入参取 opArgs，缺省取 situation 对应键）；boundary 存在时总是先定位。
   */
  function evaluateSituation({ boundary = null, state = {}, situation = {}, opName = '', opArgs = undefined, nowMs, observedAtMs } = {}) {
    const name = String(opName || '');
    if (name && !OPS[name] && name !== 'locateInBoundary') return { ok: false, error: 'UNKNOWN_OP', known: [...GOODVIEW_OP_NAMES, 'locateInBoundary'], actionSignals: [], injectPrompt: '' };
    const sit = isObj(situation) ? { ...situation } : {};
    if (name && OPS[name] && opArgs !== undefined) sit[OPS[name].key] = opArgs;
    const timing = {}; if (nowMs !== undefined) timing.nowMs = Number(nowMs); if (observedAtMs !== undefined) timing.observedAtMs = Number(observedAtMs);
    cur = { situation: sit, boundary: isObj(boundary) ? boundary : null, state: isObj(state) ? state : {}, timing, opArgs };
    const results = [];
    if (name) {
      const want = name === 'locateInBoundary' ? ['locateInBoundary'] : [name];
      if (cur.boundary && name !== 'locateInBoundary') want.unshift('locateInBoundary'); // 带边界时始终先定位
      for (const id of want) {
        const src = board.sources.find((s) => s.id === id);
        try {
          if (id !== 'locateInBoundary' && argsFor(id) === null) { results.push({ id, ok: false, error: 'MISSING_ARGS' }); continue; }
          if (id === 'locateInBoundary' && !cur.boundary) { results.push({ id, ok: false, error: 'MISSING_BOUNDARY' }); continue; }
          results.push({ id, ok: true, value: src.run(board) });
        } catch (e) { noteFault(`goodview_hub.${id}`, e, null); results.push({ id, ok: false, error: String(e?.message || e).slice(0, 160) }); }
      }
    } else {
      const tick = tickOpportunisticSchedule(board, { maxSelect: GOODVIEW_OP_NAMES.length + 1 });
      for (const r of tick.results) {
        if (!r.ok) noteFault(`goodview_hub.${r.id}`, new Error(r.error), null);
        results.push(r.ok ? { id: r.id, ok: true, value: r.value } : { id: r.id, ok: false, error: r.error });
      }
    }
    const actionSignals = results.filter((r) => r.ok && r.value?.actionSignal).map((r) => ({ op: r.id, ...r.value.actionSignal }));
    const injectPrompt = actionSignals.map((s) => s.injectPrompt).join('\n');
    const triggered = results.map((r) => r.id);
    return { ok: name ? results.some((r) => r.ok) : true, mode: name ? 'named' : 'auto', triggered, skipped: [...GOODVIEW_OP_NAMES, 'locateInBoundary'].filter((id) => !triggered.includes(id)), results, actionSignals, injectPrompt };
  }

  return { evaluateSituation, opNames: GOODVIEW_OP_NAMES };
}
