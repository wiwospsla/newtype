// core/vigil_self_heal.mjs — 圈 4（全局 → 主体）：VIGIL 收刺反推根因 / PandaProbe 规则自修订提案 / Switchcraft 主动弃权门禁
// 零依赖 · 零相对 import · 纯函数（不读盘不写盘，事件由调用方传入）· <=160 行。
// 铁律：没有证据（verbatimRef）的规则绝不提修订；归不进 4 类根因的失败只计入 thornCount，不硬凑根因。
export const ROOT_CAUSES = Object.freeze(['MISSING_TOOL', 'LOW_CONFIRMATION', 'STALE_RULE', 'CAPABILITY_OVERFLOW']);
const CONFIRM_MIN = 0.5; // 前置确认度 C 低于它 = 没问清就动手
const STREAK_MIN = 2; // 同来源连续失败 >= 2 次才提规则修订
const WINRATE_MIN_N = 3; const WINRATE_MIN = 0.4; // 领域样本 n>=3 且胜率 <0.4 = 超出当前能力边界
const DOWN_FACTOR = 0.5;
/** 先中先判：确认度 > 缺工具 > 能力溢出 > 旧规矩 */
const PATTERNS = [
  ['LOW_CONFIRMATION', /LOW_CONFIRMATION|未确认|前置.{0,4}确认/i],
  ['MISSING_TOOL', /ENOENT|MODULE_NOT_FOUND|unknown tool|command not found|缺(?:少)?工具|MISSING_TOOL/i],
  ['CAPABILITY_OVERFLOW', /max_steps|CAPABILITY_OVERFLOW|超出.{0,6}能力|context.{0,12}(?:exceed|length)|token limit|ETIMEDOUT|超时/i],
  ['STALE_RULE', /STALE_RULE|\bstale\b|过期|旧规矩|老经验|deprecated|obsolete/i],
];
const str = (v) => String(v ?? '').trim();
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const r3 = (x) => Math.round(x * 1000) / 1000;

/** 把一条原始事件（哈希链行的 payload / 死信 / 决策 / 报错）压成 { fail, source, text, cause, ref }；非对象直接丢。 */
function normalize(e, i) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const b = e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload) ? e.payload : e;
  const flag = [b.success, b.passed, b.ok].find((v) => typeof v === 'boolean');
  const text = [b.error, b.reason, b.raw, b.text, b.message].map(str).filter(Boolean).join(' ');
  const fail = flag === false || (flag === undefined && text !== '');
  const c = b.confirmationC ?? b.confirmC;
  const lowC = c !== undefined && c !== null && num(c, 1) < CONFIRM_MIN;
  const hit = lowC ? 'LOW_CONFIRMATION' : (PATTERNS.find(([, re]) => re.test(text)) || [])[0] || null;
  const source = str(b.ruleId || b.rule || b.source || b.tool || b.domain) || 'unknown';
  const base = str(b.verbatimRef) || (Number.isInteger(e.seq) ? `seq#${e.seq}` : `event#${i}`);
  return { fail, ok: flag === true, source, cause: hit, ref: text ? `${base}:${text.slice(0, 80)}` : base };
}

/**
 * VIGIL：收刺（失败事件）→ 归 4 类根因。PandaProbe：同来源连续失败 >=2 → 带证据的降权提案。
 * 返回 { ok:true, thornCount, unclassified, rootCauses:[{cause,count,verbatimRefs}], ruleRevisions:[{ruleId,action,streak,weightFactor,cause,verbatimRef}] }
 */
export function diagnoseThorns(events) {
  const rows = (Array.isArray(events) ? events : []).map(normalize).filter(Boolean);
  const run = new Map(); const best = new Map(); const lastRef = new Map(); const thorns = [];
  for (const r of rows) {
    if (r.fail) {
      const s = (run.get(r.source) || 0) + 1;
      run.set(r.source, s); best.set(r.source, Math.max(best.get(r.source) || 0, s)); lastRef.set(r.source, r.ref);
      thorns.push(r);
    } else if (r.ok) run.set(r.source, 0); // 同来源成功一次就断开连败
  }
  for (const t of thorns) if (!t.cause && (best.get(t.source) || 0) >= STREAK_MIN && t.source !== 'unknown') t.cause = 'STALE_RULE'; // 同一规矩反复栽、又查不出别的原因 = 旧规矩带偏
  const rootCauses = ROOT_CAUSES.map((cause) => {
    const hit = thorns.filter((t) => t.cause === cause);
    return { cause, count: hit.length, verbatimRefs: hit.slice(0, 5).map((t) => t.ref) };
  }).filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
  const ruleRevisions = [...best.entries()].filter(([src, n]) => n >= STREAK_MIN && src !== 'unknown').map(([ruleId, streak]) => {
    const tally = {};
    for (const t of thorns) if (t.source === ruleId && t.cause) tally[t.cause] = (tally[t.cause] || 0) + 1;
    const cause = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || 'STALE_RULE';
    return { ruleId, action: 'DOWNGRADE', streak, weightFactor: DOWN_FACTOR, cause, verbatimRef: lastRef.get(ruleId) };
  });
  return { ok: true, thornCount: thorns.length, unclassified: thorns.filter((t) => !t.cause).length, rootCauses, ruleRevisions };
}

/** 本机能力集：字符串直接收；对象收 id 与 caps。 */
const haveSet = (tools) => {
  const s = new Set();
  for (const t of Array.isArray(tools) ? tools : []) {
    if (t && typeof t === 'object') { if (t.id) s.add(str(t.id)); for (const c of Array.isArray(t.caps) ? t.caps : []) s.add(str(c)); } else s.add(str(t));
  }
  return s;
};

/** Switchcraft：动手前的边界门禁。判定顺序固定：确认度 → 缺工具 → 领域胜率 → 放行。 */
export function evaluateAbstention({ domain, confirmationC = 1, selfModel, availableTools = [], requiredCapabilities = [] } = {}) {
  if (num(confirmationC, 1) < CONFIRM_MIN) return { action: 'ASK_HUMAN', reason: 'LOW_CONFIRMATION', needConfirm: true };
  const have = haveSet(availableTools);
  const missingCapabilities = [...new Set((Array.isArray(requiredCapabilities) ? requiredCapabilities : []).map(str).filter(Boolean))].filter((c) => !have.has(c));
  if (missingCapabilities.length > 0) return { action: 'DELEGATE_EXTERNAL', missingCapabilities, reason: 'MISSING_TOOL' };
  const key = str(domain);
  const d = selfModel?.domains && Object.hasOwn(selfModel.domains, key) ? selfModel.domains[key] : null;
  const n = num(d?.n);
  const rate = Number.isFinite(Number(d?.rate)) && d?.rate !== null && d?.rate !== undefined ? Number(d.rate) : (n > 0 ? num(d?.wins) / n : 1);
  if (n >= WINRATE_MIN_N && rate < WINRATE_MIN) return { action: 'ABSTAIN_OR_ESCALATE', domain: key, rate: r3(rate), reason: 'LOW_DOMAIN_WINRATE' };
  return { action: 'PROCEED', reason: 'WITHIN_BOUNDARY' };
}
