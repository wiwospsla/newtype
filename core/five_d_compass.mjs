// core/five_d_compass.mjs — 随身五维定位罗盘（零依赖 · 零相对 import · <=175 行 · 纯函数不写盘）
// 不完整态也能 3 秒定位：确认度 C 由 knownFacts / missingSlots 算出（不靠字数猜），输出非补偿性五维向量 {P,C,O,L,I}，绝不折成一维总分。
// 4 象限：BLIND_SPOT 盲区 → VoI 最高的 1 个低成本认知探针；DEAD_END 断头路 → 红警 + 绕行；
//        HIGH_VALUE_READY → 递最小工具形态；TRADEOFF_CHOICE → 交主体按预算 I 拍板。
// 本模块不写死任何目的：目的只来自调用方传入的 eventText / profile。象限判定顺序：DEAD_END > BLIND_SPOT > HIGH_VALUE_READY > TRADEOFF_CHOICE
// （已知死路优先于补信息，因为沿死路补信息也是白费）。
export const COMPASS_QUADRANTS = Object.freeze(['BLIND_SPOT', 'DEAD_END', 'HIGH_VALUE_READY', 'TRADEOFF_CHOICE']);

const clamp01 = (n, d) => { const x = n === '' || n == null ? NaN : Number(n); return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d; };
const r3 = (n) => Math.round(n * 1000) / 1000;
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const strs = (v) => list(v).map((s) => String(s ?? '').trim()).filter(Boolean);
const hits = (haystack, needles) => { const h = String(haystack).toLowerCase(); return strs(needles).filter((n) => h.includes(n.toLowerCase())); };

/** 缺口槽：字符串（前缀 ! 表示关键盲区）或 { slot, critical, value(0-1 知道后的价值), cost(0-1 查清的代价) } */
function normSlot(s) {
  if (s && typeof s === 'object') {
    const name = String(s.slot ?? s.name ?? s.id ?? '').trim(); const critical = s.critical === true;
    return name ? { name, critical, value: clamp01(s.value, critical ? 0.9 : 0.5), cost: clamp01(s.cost, 0.3) } : null;
  }
  const t = String(s ?? '').trim(); const critical = t.startsWith('!'); const name = t.replace(/^!+/, '').trim();
  return name ? { name, critical, value: critical ? 0.9 : 0.5, cost: 0.3 } : null;
}

/** 信息价值 VoI = 知道后的价值 × (还不确定的程度) ÷ (查清的代价)；取最高的 1 个，并列取先出现的 */
function pickProbe(pool, C) {
  let best = null;
  for (const s of pool) {
    const voi = r3((s.value * (1 - C + 0.1)) / (0.1 + s.cost));
    if (!best || voi > best.voi) best = { slot: s.name, voi, cost: s.cost, critical: s.critical };
  }
  return best && { ...best, epistemicProbe: `只查/只问 1 件事：「${best.slot}」（成本 ${best.cost}，信息价值 ${best.voi}）——这个答案最能改变下一步判断。` };
}

export function locateOnFiveD({ eventText = '', knownFacts = [], missingSlots = [], negativeHints = [], availableTools = [], profile = {}, budgetI = 0.6 } = {}) {
  const text = String(eventText ?? '').trim(); const facts = strs(knownFacts);
  const slots = list(missingSlots).map(normSlot).filter(Boolean);
  if (!text && facts.length === 0) return { ok: false, error: 'EMPTY_EVENT' };
  const prof = profile && typeof profile === 'object' ? profile : {};
  const tools = strs(availableTools); const I = clamp01(budgetI, 0.6);
  const hitHints = hits(`${text}\n${facts.join('\n')}`, negativeHints);
  const C = r3(clamp01(prof.C, facts.length / Math.max(1, facts.length + slots.length)));
  const P = r3(clamp01(prof.P, 0.4 + 0.1 * Math.min(3, facts.length) + (tools.length ? 0.1 : 0)));
  const O = r3(clamp01(prof.O, 0.2 + 0.1 * Math.min(5, slots.length)));
  const L = r3(hitHints.length ? Math.min(0.2, clamp01(prof.L, 0.2)) : clamp01(prof.L, 0.9 - 0.1 * Math.min(4, slots.length)));
  const critical = slots.filter((s) => s.critical);
  const quadrant = hitHints.length || L < 0.3 ? 'DEAD_END'
    : C < 0.5 || critical.length ? 'BLIND_SPOT'
      : P >= 0.6 && O <= 0.5 && L >= 0.5 ? 'HIGH_VALUE_READY' : 'TRADEOFF_CHOICE';
  const pool = slots.length ? slots : quadrant === 'BLIND_SPOT' ? [{ name: '这件事现在最确定的 1 个事实是什么', critical: false, value: 0.7, cost: 0.1 }] : [];
  const highestVoIProbe = pickProbe(pool, C);
  const readyTools = quadrant === 'HIGH_VALUE_READY' ? tools.slice(0, 2) : [];
  const warnings = [];
  if (hitHints.length) warnings.push(`🔴 撞上负空间死路：${hitHints.join('、')}。别沿这条路继续；绕行：换一个不含这些做法的路径，或先弄清当初为什么走不通。`);
  else if (L < 0.3) warnings.push(`🔴 可达性 L=${L} < 0.3，这是断头路：先补一个能走通的前置条件，或换路径，再动手。`);
  if (critical.length) warnings.push(`⚠ 关键盲区未确认：${critical.map((s) => s.name).join('、')}`);
  if (C < 0.5) warnings.push(`⚠ 确认度 C=${C} < 0.5：别把猜测当事实。`);
  if (O > I) warnings.push(`⚠ 代价 O=${O} 超过预算 I=${I}。`);
  const act = {
    BLIND_SPOT: `先做 1 个低成本探针：${highestVoIProbe?.epistemicProbe ?? '先补确认度'}`,
    DEAD_END: '先别动手，按上面的绕行建议换路。',
    HIGH_VALUE_READY: readyTools.length ? `可直接用最小工具：${readyTools.join('、')}。` : '可以直接动手（没登记工具，按最小改动做）。',
    TRADEOFF_CHOICE: O <= I ? `代价 O=${O} 在预算 I=${I} 内，可以做；也可先补信息。` : `代价 O=${O} 超过预算 I=${I}：做不做、要不要缩小范围由你定。`,
  }[quadrant];
  const agencyPrompt = `定位=${quadrant} · 五维 P=${P} C=${C} O=${O} L=${L} I=${I}（五维并列，不折算总分）。${act} 决定权在你（主体，预算 I=${I}）：对就照做，不对告诉我补什么。`;
  return { ok: true, quadrant, vector: { P, C, O, L, I }, knownFacts: facts, missingSlots: slots.map((s) => (s.critical ? `!${s.name}` : s.name)), highestVoIProbe, warnings, readyTools, agencyPrompt };
}

/** What-If 分叉推演：每个候选动作 → 成功后态 / 风险后态 / 是否撞死路 / 退路。纯推演，不执行任何动作。 */
export function projectNextStates({ currentSummary = '', actions = [], negativePatterns = [] } = {}) {
  const sum = String(currentSummary ?? '').trim() || '（现状未描述）';
  const branches = list(actions).map((a, i) => {
    const x = a && typeof a === 'object' ? a : { label: a };
    const id = String(x.id ?? `a${i + 1}`); const label = String(x.label ?? x.id ?? `动作${i + 1}`);
    const touches = strs(x.touches); const costO = clamp01(x.costO, 0.3); const reversible = x.reversible !== false;
    const matched = hits(`${id} ${label} ${touches.join(' ')}`, negativePatterns); const hitsDeadEnd = matched.length > 0;
    const t = touches.length ? touches.join('、') : '无登记触点';
    return {
      id, label, costO, reversible, touches, hitsDeadEnd, matched,
      likelySuccess: { state: `现状「${sum}」→ 做完「${label}」后目标推进一步，触点 ${t} 变成新状态`, odds: hitsDeadEnd ? 'LOW' : costO <= 0.5 ? 'HIGH' : 'MEDIUM' },
      likelyRisk: {
        state: hitsDeadEnd ? `撞负空间死路（${matched.join('、')}）：多半白做并留下残局` : !reversible ? `不可逆：触点 ${t} 改坏后无法原样退回` : costO > 0.6 ? `高代价（O=${costO}）：耗预算，失败时损失大` : '低风险：失败时影响面小',
        level: hitsDeadEnd || !reversible ? 'HIGH' : costO > 0.6 ? 'MEDIUM' : 'LOW',
      },
      rollbackPlan: reversible ? { available: true, how: `改前备份 ${t}，失败就还原` } : { available: false, how: '无退路：先拿到主体确认并备份，再动手' },
    };
  });
  return { ok: true, branches };
}

/** 一次性出罗盘 + What-If（HTTP / MCP 共用）：没给 actions 时把事件本身当作唯一候选动作；extraHints 是调用方从负空间读到的雷区。 */
export function buildCompass(input = {}, extraHints = []) {
  const inp = input && typeof input === 'object' ? input : {};
  const hints = [...strs(inp.negativeHints), ...strs(extraHints)];
  const locate = locateOnFiveD({ ...inp, negativeHints: hints });
  if (!locate.ok) return locate;
  const actions = list(inp.actions).length ? inp.actions : [{ id: 'proceed', label: String(inp.eventText ?? '').trim() || '按现有事实继续' }];
  return { ...locate, whatIf: projectNextStates({ currentSummary: inp.eventText, actions, negativePatterns: hints }) };
}

/** 决策信息价值：decisionVoI = Σ(prob × bestUtilityAfter) − currentBestUtility − cost。
 *  changesDecision = 期望效用高于现状 或 能排除至少一条路；会改变决定的探针排前，同组按 decisionVoI 降序，“查了也不改决定”的沉底。纯函数。 */
export function rankProbesByDecisionVoI(probes = [], { currentBestUtility = 0, includeNoProbe = false } = {}) {
  const num = (v, d) => { const x = v === '' || v == null ? NaN : Number(v); return Number.isFinite(x) ? x : d; };
  const base = num(currentBestUtility, 0);
  const rows = list(probes).filter((p) => p && typeof p === 'object').map((p, i) => {
    const outs = list(p.outcomes).filter((o) => o && typeof o === 'object');
    // 概率校验：结果概率之和 > 1 说明填错（例如两个结果各填 1），自动按 p/sumProb 归一化，杜绝虚增期望效用
    const sumProb = outs.reduce((s, o) => s + Math.max(0, num(o.prob, 0)), 0); const probNormalized = sumProb > 1 + 1e-9;
    const eu = outs.reduce((s, o) => s + (Math.max(0, num(o.prob, 0)) / (probNormalized ? sumProb : 1)) * num(o.bestUtilityAfter, 0), 0);
    const eliminatesCount = new Set(outs.flatMap((o) => strs(o.eliminates))).size; const cost = Math.max(0, num(p.cost, 0.1));
    const decisionVoI = r3(eu - base - cost);
    return { id: String(p.id ?? `p${i + 1}`), question: String(p.question ?? ''), cost, expectedUtility: r3(eu), eliminatesCount, decisionVoI, changesDecision: eu > base || eliminatesCount > 0, worthProbing: decisionVoI > 0, probNormalized, order: i };
  });
  // 基准对比：「不探查」VoI=0。净 VoI<=0 的亏本探针（即使能排除一条劣势路线）不许排在净收益>0 或“跳过”之前
  if (includeNoProbe) rows.push({ id: '__NO_PROBE__', question: '不探查，直接按现状决定', cost: 0, expectedUtility: r3(base), eliminatesCount: 0, decisionVoI: 0, changesDecision: false, worthProbing: false, probNormalized: false, order: -1 });
  return rows.sort((a, b) => Number(b.worthProbing) - Number(a.worthProbing)
    || (a.worthProbing ? Number(b.changesDecision) - Number(a.changesDecision) || b.decisionVoI - a.decisionVoI : b.decisionVoI - a.decisionVoI || Number(b.changesDecision) - Number(a.changesDecision))
    || a.order - b.order).map(({ order, ...r }) => r);
}
