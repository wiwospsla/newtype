// core/flow_bus.mjs — 生产三流事件扇出总线（零外部依赖 · 零相对 import（只用 node: 内置）· 全靠 ports 联动 · <=145 行）
// 一条真实运行事件 -> 同时扇出到三条流各自的持久化节点：
//   经验流 / 状态账本 state_ledger.json（互模拟合并/分裂） · 学习流 / 双时态信念 beliefs.json（隔离区反事实考官） · 世界场景核 scene_world.json
// 每个分支独立 try/catch：端口没注入就跳过，某个端口抛错只记在自己那一支，绝不拖死另外两支。
import path from 'node:path';
const txt = (x) => (typeof x === 'string' ? x.trim() : '');
export const FLOW_FILES = Object.freeze({ ledger: 'state_ledger.json', belief: 'beliefs.json', scene: 'scene_world.json' });

/** ports: ingestAndSaveLedger(evt) / digestBelief(item, counterfactualFn, now) / growAndSaveScene(args)，各自负责读盘-改-原子落盘。 */
export function createFlowBus({ dataDir = '', ports = {} } = {}) {
  const files = Object.fromEntries(Object.entries(FLOW_FILES).map(([k, f]) => [k, path.join(String(dataDir), f)]));
  const call = (fn, ...args) => {
    if (typeof fn !== 'function') return { skipped: true, reason: 'PORT_NOT_INJECTED' };
    try { return fn(...args) ?? { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
  };

  /** 缺 verbatimRef 拒收；否则三支各自尝试，返回 { ok: true, fannedOut: { ledger, belief, scene } }。 */
  function emitProductionEvent(evt) {
    if (!evt || typeof evt !== 'object' || !txt(evt.verbatimRef)) return { ok: false, error: 'MISSING_VERBATIM_REF' };
    const { id, cue, action, outcome, contextKey, perspective = 'experience', verbatimRef, scope, claim, nodeId, label, profile, passed } = evt;
    const now = Date.now();
    const ledger = call(ports.ingestAndSaveLedger, { id, cue, action, outcome, contextKey, perspective, verbatimRef, profile });
    const belief = txt(scope) && txt(claim) && passed === true
      ? call(ports.digestBelief, { id: txt(id) || `belief:${verbatimRef}`, claim, scope, verbatimRef, validFrom: now }, (item) => ({ passed: Boolean(txt(item.verbatimRef)), reason: 'production_run_passed' }), now)
      : { skipped: true, reason: 'NO_CLAIM_OR_NOT_PASSED' };
    const scene = txt(nodeId) && txt(label)
      ? call(ports.growAndSaveScene, { id: nodeId, scale: 1, label, rawRefs: [verbatimRef] })
      : { skipped: true, reason: 'NO_NODE' };
    return { ok: true, fannedOut: { ledger, belief, scene } };
  }

  return { emitProductionEvent, files };
}
