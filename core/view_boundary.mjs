// core/view_boundary.mjs — 好视图适用边界定位器（零 import · 纯确定性函数 · <=160 行）
// 一张好视图只在一个有限域里有效：把「当前状态」定位到四区之一，并给出可直接注入 AI 的动作信号。
// CORE_INSIDE 域内放心用 / NEAR_BOUNDARY 贴边先加验证 / OUT_OF_DOMAIN 越界换视图 / STALE_EXPIRED 观测过期先重测。
export const BOUNDARY_ZONES = Object.freeze(['CORE_INSIDE', 'NEAR_BOUNDARY', 'OUT_OF_DOMAIN', 'STALE_EXPIRED']);
const NEAR_MARGIN = 0.2; // 边距比例低于它判贴边
const str = (v) => String(v ?? '').trim();
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const strList = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

const DEFAULT_SIGNAL = Object.freeze({
  CORE_INSIDE: { whatToDo: '视图在适用域内，按它给的结论直接推进', whichTool: 'run_node_test', expectedBehavior: '正常推进，每步仍用真实输出验证' },
  NEAR_BOUNDARY: { whatToDo: '状态贴近适用边界，先做一次独立验证再继续依赖这张视图', whichTool: 'run_node_test', expectedBehavior: '先跑一次真实测试或读一次原文，确认视图结论仍成立' },
  OUT_OF_DOMAIN: { whatToDo: '状态已越出视图适用域，停止套用这张视图，换一张覆盖该状态的视图', whichTool: 'search_shape', expectedBehavior: '不再按旧视图下结论，先重新选视图或向用户说明越界' },
  STALE_EXPIRED: { whatToDo: '观测已过期，重新取一次最新状态再判断', whichTool: 'read_file', expectedBehavior: '先重新读取/重测拿到新观测，再决定是否沿用视图' },
});

/** 定义一张视图的适用边界。validRanges 形如 { 键: [下限, 上限] }；onExit[zone] 可覆盖该区的动作信号 */
export function defineViewBoundary(o) { const { id, validRanges = {}, requiredTags = [], forbiddenTags = [], freshnessTtlMs = 300000, onExit = {} } = o && typeof o === 'object' ? o : {};
  const ranges = {};
  for (const [k, r] of Object.entries(validRanges && typeof validRanges === 'object' ? validRanges : {})) {
    if (k === '__proto__' || !Array.isArray(r)) continue;
    const lo = Number(r[0]); const hi = Number(r[1]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) ranges[k] = Object.freeze([lo, hi]);
  }
  const ttl = Number(freshnessTtlMs);
  const exits = {};
  for (const z of BOUNDARY_ZONES) {
    const e = onExit?.[z];
    if (e && typeof e === 'object') exits[z] = Object.freeze({ whatToDo: str(e.whatToDo), whichTool: str(e.whichTool), expectedBehavior: str(e.expectedBehavior) });
  }
  return Object.freeze({ id: str(id) || 'unnamed_view', validRanges: Object.freeze(ranges), requiredTags: strList(requiredTags), forbiddenTags: strList(forbiddenTags), freshnessTtlMs: Number.isFinite(ttl) && ttl > 0 ? ttl : 300000, onExit: Object.freeze(exits) });
}

function buildSignal(boundary, zone, marginToEdge, violated) {
  const base = DEFAULT_SIGNAL[zone]; const o = boundary.onExit?.[zone] ?? {};
  const whatToDo = o.whatToDo || base.whatToDo; const whichTool = o.whichTool || base.whichTool; const expectedBehavior = o.expectedBehavior || base.expectedBehavior;
  const why = violated.length ? `违反条件=${violated.join(',')}；` : '';
  const injectPrompt = `[视图边界·${boundary.id}] 区位=${zone} 边距=${marginToEdge.toFixed(2)}；${why}${whatToDo}（建议工具：${whichTool}；期望行为：${expectedBehavior}）`;
  return { whatToDo, whichTool, expectedBehavior, injectPrompt };
}

/**
 * 把状态定位到四区之一。优先级：过期 > 越界 > 贴边 > 域内。
 * marginToEdge ∈ [0,1]：各数值键到最近边界的距离 / 半宽，与新鲜度余量 (1 - 年龄/ttl) 取最小；越界与过期恒为 0。
 */
export function locateInBoundary(boundary, state, o) { state = state && typeof state === 'object' ? state : {}; const { nowMs = Date.now(), observedAtMs = nowMs } = o && typeof o === 'object' ? o : {};
  const b = boundary && typeof boundary === 'object' && boundary.validRanges ? boundary : defineViewBoundary(boundary ?? {});
  const s = state && typeof state === 'object' ? state : {};
  const now = Number(nowMs); const seen = Number(observedAtMs);
  const age = Number.isFinite(now) && Number.isFinite(seen) && now >= seen ? (now - seen) : Infinity; // 时间非法或来自未来均按过期，绝不假装新鲜
  const violatedConditions = [];
  if (age > b.freshnessTtlMs) violatedConditions.push(`stale:age=${Number.isFinite(age) ? age : 'NaN'}ms>ttl=${b.freshnessTtlMs}ms`);
  let margin = 1 - clamp01(age / b.freshnessTtlMs);
  const stale = violatedConditions.length > 0;
  for (const [k, [lo, hi]] of Object.entries(b.validRanges)) {
    const raw = s[k]; const v = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(v)) { violatedConditions.push(`missing:${k}`); continue; }
    if (v < lo || v > hi) { violatedConditions.push(`range:${k}=${v}∉[${lo},${hi}]`); continue; }
    const half = (hi - lo) / 2;
    margin = Math.min(margin, half === 0 ? 0 : Math.min(v - lo, hi - v) / half);
  }
  const tags = new Set(strList(s.tags));
  for (const t of b.requiredTags) if (!tags.has(t)) violatedConditions.push(`missingTag:${t}`);
  for (const t of b.forbiddenTags) if (tags.has(t)) violatedConditions.push(`forbiddenTag:${t}`);
  const outOfDomain = violatedConditions.some((c) => !c.startsWith('stale:'));
  let zone = 'CORE_INSIDE';
  if (stale) zone = 'STALE_EXPIRED';
  else if (outOfDomain) zone = 'OUT_OF_DOMAIN';
  else if (margin < NEAR_MARGIN) zone = 'NEAR_BOUNDARY';
  const marginToEdge = zone === 'STALE_EXPIRED' || zone === 'OUT_OF_DOMAIN' ? 0 : clamp01(margin);
  const actionSignal = buildSignal(b, zone, marginToEdge, violatedConditions);
  return { ok: true, boundaryId: b.id, zone, marginToEdge, violatedConditions, ageMs: Number.isFinite(age) ? age : null, actionSignal, injectPrompt: actionSignal.injectPrompt };
}
