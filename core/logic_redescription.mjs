// core/logic_redescription.mjs — 逻辑再描述核（零 import · 纯函数 · <=170 行）
// 把「成败链」按动作聚类，抽成可检验的规则（不变量 / 槽位 / 定义域 / 反例禁区），再投影给 AI（护栏）或人（五维罗盘）。
// 依据：归纳逻辑里 Mill 求同法（成功样本共有的前提才是不变量）+ 求异法（只出现在失败里的状态才是反例禁区）。
// 铁律：缺 verbatimRef 的链一律拒收；成功样本不足 minSupport 的动作只进 pendingObservation，不下规则。
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const strs = (v) => arr(v).map(str).filter(Boolean);
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const uniq = (a) => [...new Set(a)];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toNum = (v) => (isNum(v) ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN));
const inter = (lists) => (lists.length ? lists.reduce((a, b) => a.filter((x) => b.includes(x))) : []);

export const LOGIC_CONTRACT = Object.freeze({
  chain: Object.freeze(['id', 'verbatimRef(必填)', 'action', 'pre[]', 'post[]', 'params{}', 'failed?', 'counterExample?']),
  rule: Object.freeze(['action', 'invariants', 'effects', 'slots', 'domainBounds', 'counterBounds', 'rulePlain', 'rawRefs', 'support']),
  locate: Object.freeze(['matchedReady', 'needPreconditions', 'blockedByCounter', 'outOfDomain']),
  targets: Object.freeze(['ai', 'human']),
});

/** ① 成败链 → 逻辑规则。成功链求同得不变量/效果，参数求异得槽位与定义域，失败链独有状态得反例禁区 */
export function redescribeChainsToLogic(chains = [], { minSupport = 2 } = {}) {
  const need = Number.isFinite(Number(minSupport)) ? Math.max(1, Math.floor(Number(minSupport))) : 2;
  const rejected = []; const groups = new Map();
  for (const c of arr(chains)) {
    if (!isRec(c)) { rejected.push({ id: '', reason: 'NOT_AN_OBJECT' }); continue; }
    const ref = str(c.verbatimRef); const action = str(c.action);
    if (!ref) { rejected.push({ id: str(c.id), reason: 'NO_VERBATIM_REF' }); continue; }
    if (!action) { rejected.push({ id: str(c.id), reason: 'NO_ACTION' }); continue; }
    if (!groups.has(action)) groups.set(action, { ok: [], bad: [] });
    groups.get(action)[c.failed === true ? 'bad' : 'ok'].push({ ref, pre: strs(c.pre), post: strs(c.post), params: isRec(c.params) ? c.params : {}, counter: str(c.counterExample) });
  }
  const rules = []; const pendingObservation = [];
  for (const [action, g] of groups) {
    const rawRefs = uniq([...g.ok, ...g.bad].map((x) => x.ref));
    if (g.ok.length < need) { pendingObservation.push({ action, support: g.ok.length, need, rawRefs }); continue; }
    const invariants = inter(g.ok.map((c) => c.pre));
    const effects = inter(g.ok.map((c) => c.post));
    const okPre = uniq(g.ok.flatMap((c) => c.pre));
    const counterBounds = uniq(g.bad.flatMap((c) => [...c.pre.filter((x) => !okPre.includes(x)), ...(c.counter ? [c.counter] : [])]));
    const slots = {}; const domainBounds = {}; const constants = {};
    for (const k of uniq(g.ok.flatMap((c) => Object.keys(c.params)))) {
      const vals = g.ok.filter((c) => Object.hasOwn(c.params, k)).map((c) => c.params[k]);
      if (uniq(vals.map((v) => JSON.stringify(v))).length < 2) { constants[k] = vals[0]; continue; } // 恒定参数不是槽位
      const numeric = vals.every(isNum);
      slots[k] = { type: numeric ? 'number' : 'enum', samples: vals.length };
      domainBounds[k] = numeric ? { type: 'range', min: Math.min(...vals), max: Math.max(...vals) } : { type: 'enum', values: uniq(vals.map(String)) };
    }
    const slotText = Object.keys(slots).length ? `；可变槽位 ${Object.keys(slots).join('、')}` : '';
    const counterText = counterBounds.length ? `；反例禁区 ${counterBounds.join('、')}` : '';
    rules.push({
      id: `rule:${action}`, action, invariants, effects, slots, domainBounds, constants, counterBounds, support: g.ok.length, rawRefs,
      rulePlain: `做「${action}」前必须具备【${invariants.join('、') || '无固定前提'}】，做完得到【${effects.join('、') || '无固定产物'}】${slotText}${counterText}（${g.ok.length} 条成功链归纳）`,
    });
  }
  return { ok: true, minSupport: need, rules, pendingObservation, rejected };
}

const outside = (b, v) => {
  if (b.type === 'range') { const n = toNum(v); return !Number.isFinite(n) || n < b.min || n > b.max; }
  return !arr(b.values).includes(String(v));
};

/** ② 用规则给局部状态定位：就绪 / 缺前提 / 撞反例 / 槽位越界（反例优先，越界次之，最后才看前提） */
export function locateStateByLogic(logicRules = [], partialState = {}) {
  const st = isRec(partialState) ? partialState : {};
  const facts = strs(st.facts); const sv = isRec(st.slotValues) ? st.slotValues : {};
  const out = { matchedReady: [], needPreconditions: [], blockedByCounter: [], outOfDomain: [] };
  for (const r of arr(logicRules)) {
    if (!isRec(r) || !str(r.action)) continue;
    const counter = arr(r.counterBounds).filter((c) => facts.includes(c));
    if (counter.length) { out.blockedByCounter.push({ action: r.action, counter }); continue; }
    const bad = Object.entries(isRec(r.domainBounds) ? r.domainBounds : {}).filter(([k, b]) => Object.hasOwn(sv, k) && outside(b, sv[k]));
    if (bad.length) { for (const [slot, bound] of bad) out.outOfDomain.push({ action: r.action, slot, value: sv[slot], bound }); continue; }
    const missing = arr(r.invariants).filter((x) => !facts.includes(x));
    const missingSlots = Object.keys(isRec(r.slots) ? r.slots : {}).filter((k) => !Object.hasOwn(sv, k));
    if (missing.length || missingSlots.length) out.needPreconditions.push({ action: r.action, missing, missingSlots });
    else out.matchedReady.push(r.action);
  }
  return out;
}

/** ③ 同一份定位结果投给不同主体：ai 吐护栏 + 反例禁区；human 吐已知/缺口/警告，直接喂五维罗盘 */
export function projectLogicToSubject(locationResult = {}, { target = 'human' } = {}) {
  const loc = isRec(locationResult) ? locationResult : {};
  const ready = arr(loc.matchedReady); const need = arr(loc.needPreconditions);
  const forbidden = [
    ...arr(loc.blockedByCounter).map((b) => `禁区「${b.action}」：已出现反例状态 ${arr(b.counter).join('、')}`),
    ...arr(loc.outOfDomain).map((o) => `「${o.action}」的槽位 ${o.slot}=${String(o.value)} 超出已验证范围`),
  ];
  if (target === 'ai') {
    return { ok: true, target: 'ai', allowed: ready, guardrails: need.map((n) => `执行「${n.action}」前必须先补：${[...arr(n.missing), ...arr(n.missingSlots)].join('、')}`), forbiddenZones: forbidden };
  }
  return {
    ok: true, target: 'human',
    knownFacts: ready.map((a) => `可直接执行：${a}`),
    missingSlots: uniq(need.flatMap((n) => [...arr(n.missing), ...arr(n.missingSlots)])),
    warnings: forbidden,
  };
}
