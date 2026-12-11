// core/niche_restructurer.mjs — 圈 1 挑原石门控 + 圈 2 认知生态位自重构（ECAN 注意力账本持久化 / 冷归档 / 离线反事实信用分配）
// 零相对 import、零 npm 依赖：只用 node:fs / node:path。
// 账本形态 { focusLimit, items: { id: { id, sti, text, kind, cue, verbatimRef } }, archived: { id: item } }：冷条目只搬进 archived，绝不物理删除，可原样恢复。
import fs from 'node:fs';
import path from 'node:path';
const DEFAULT_FOCUS = 7;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fin = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const emptyBank = (focusLimit = DEFAULT_FOCUS) => ({ focusLimit, items: {}, archived: {} });
const limitOf = (v, d = DEFAULT_FOCUS) => Math.max(1, Math.floor(fin(v, d)));
/** 圈 1：挑原石门控。没有逐字证据直接拒收；撞出预测误差 / 带真实干预反馈 / 补核心集盲区才放行，其余是冗余噪音 */
export function filterRawStone(candidate, existingCues = []) {
  const c = isObj(candidate) ? candidate : {};
  if (!String(c.verbatimRef ?? '').trim()) return { keep: false, reason: 'MISSING_VERBATIM_REF' };
  if (fin(c.surprisal, 0) >= 0.5) return { keep: true, reason: 'SURPRISAL' };
  if (c.interventional === true) return { keep: true, reason: 'INTERVENTIONAL' };
  const cue = String(c.cue ?? '').trim();
  const known = new Set((Array.isArray(existingCues) ? existingCues : []).map((x) => String(x).trim()));
  if (cue && !known.has(cue)) return { keep: true, reason: 'NEW_CORE_COVERAGE' };
  return { keep: false, reason: 'REDUNDANT_NOISE' };
}
/** 原子落盘：先写同目录临时文件再 rename，中途崩溃不会留下半截账本 */
export function saveAttentionBank(filePath, bank) {
  const b = isObj(bank) ? bank : emptyBank();
  const out = { focusLimit: limitOf(b.focusLimit), items: isObj(b.items) ? b.items : {}, archived: isObj(b.archived) ? b.archived : {} };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(out, null, 1), 'utf8'); fs.renameSync(tmp, filePath); }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return out;
}
/** 缺文件 = 空账本；文件在但 JSON 坏了/形状不对 = 抛错（不静默吞，免得把坏账当空账覆盖掉） */
export function loadAttentionBank(filePath, opts = {}) {
  const lim = limitOf(opts?.focusLimit);
  if (!fs.existsSync(filePath)) return emptyBank(lim);
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isObj(raw)) throw new Error(`attention bank 格式非法: ${filePath}`);
  return { focusLimit: limitOf(raw.focusLimit, lim), items: isObj(raw.items) ? raw.items : {}, archived: isObj(raw.archived) ? raw.archived : {} };
}
const isBank = (b) => isObj(b) && isObj(b.items) && isObj(b.archived);
const B = (b) => (isBank(b) ? b : emptyBank()); // 非法 bank 当空 bank 读，绝不抛 TypeError
const quarantined = (i) => i?.grade === 'QUARANTINED_REGRESSION';
const ranked = (bank) => Object.entries(B(bank).items).filter(([, i]) => !quarantined(i)).sort(([ia, a], [ib, b]) => fin(b.sti, 0) - fin(a.sti, 0) || (ia < ib ? -1 : 1));
/** 活跃焦点窗：按 sti 降序取前 focusLimit 个 id（同分按 id 字典序，结果稳定） */
export const focusWindow = (bank) => ranked(bank).slice(0, limitOf(B(bank).focusLimit)).map(([id]) => id);
/** 给条目加/减 sti（不低于 0）；冷归档里的条目被再次冒泡会原样复活 */
export function bumpAttention(bank, id, delta, meta = {}) {
  if (!isBank(bank)) return null;
  const cur = bank.items[id] ?? bank.archived[id] ?? { id, sti: 0 };
  delete bank.archived[id];
  bank.items[id] = { ...cur, ...meta, id, sti: Math.max(0, fin(cur.sti, 0) + delta) };
  return bank.items[id];
}

/** 圈 2 手术：焦点窗外的条目每轮扣租金；任何跌破 coldThreshold 的条目搬进 archived（不删除）。就地修改 bank。
 *  includeFocus=true（默认 false）：焦点窗内条目同样扣租，跌破阈值的冷条目也归档（时间衰减覆盖焦点窗）。 */
export function restructureStorageNiche(bank, { rent = 1, coldThreshold = 1, includeFocus = false } = {}) {
  bank = B(bank);
  const focus = new Set(focusWindow(bank));
  const archivedNow = [];
  for (const [id, it] of Object.entries(bank.items)) {
    if (includeFocus === true || !focus.has(id)) it.sti = fin(it.sti, 0) - Math.max(0, fin(rent, 1));
    if (fin(it.sti, 0) < coldThreshold) { bank.archived[id] = it; delete bank.items[id]; archivedNow.push(id); }
  }
  return { kept: Object.keys(bank.items).length, archivedNow, focusIds: focusWindow(bank) };
}
/** 焦点窗里 sti 够高的避坑条目 Top-n（开场主动冒泡用） */
export const topAvoidItems = (bank, n = 3, minSti = 2) => focusWindow(bank).map((id) => bank.items[id]).filter((i) => i.kind === 'avoid' && fin(i.sti, 0) >= minSti).slice(0, n);

/** 词元集合：英文/数字词（>=2 位）+ 中文连续段的 2-gram，用来算任务与经验的重合度（不依赖外部分词库） */
export const lexTokens = (s) => {
  const t = String(s ?? '').toLowerCase(); const out = new Set(t.match(/[a-z0-9]{2,}/g) ?? []);
  for (const run of t.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  return out;
};
export const tokenOverlap = (a, b) => { const B = lexTokens(b); let n = 0; for (const w of lexTokens(a)) if (B.has(w)) n++; return n; };

/** 精准定向电流：只返回与 queryText 真有词元重合（overlap>=1）的高 STI 避坑条目；POLLUTANT 永远隔离；完全无关返回 []。
 *  排序分 = overlap*3 + sti + (meanLift>0 ? 2 : 0) */
export function topRelevantAvoidItems(bank, queryText, { n = 3, minSti = 2 } = {}) {
  return Object.values(B(bank).items).filter((i) => isObj(i) && i.kind === 'avoid' && i.causalGrade !== 'POLLUTANT' && !quarantined(i) && fin(i.sti, 0) >= minSti)
    .map((i) => ({ i, ov: tokenOverlap(`${i.id} ${i.text ?? ''} ${i.cue ?? ''}`, queryText) })).filter((x) => x.ov >= 1)
    .map((x) => ({ ...x, score: x.ov * 3 + fin(x.i.sti, 0) + (fin(x.i.causalStats?.meanLift, 0) > 0 ? 2 : 0) }))
    .sort((a, b) => b.score - a.score || (a.i.id < b.i.id ? -1 : 1)).slice(0, Math.max(0, fin(n, 3))).map((x) => x.i);
}

/** 反事实净增益账本：只有「真注入」才记功过。lift>0 温和奖励 PROVEN_LIFT；lift<0 扣 sti 并 harms++，均值<0 且 uses>=2 判 POLLUTANT；lift===0 记 NEUTRAL 不加分。
 *  条目不存在返回 null；分数不是有限数抛 TypeError；冷归档条目就地更新，不复活。 */
export function recordExperienceLift(bank, id, { scoreBefore, scoreAfter, injected = true, ref = '' } = {}) {
  if (!Number.isFinite(scoreBefore) || !Number.isFinite(scoreAfter)) throw new TypeError('recordExperienceLift: scoreBefore/scoreAfter 必须是有限数字');
  const box = bank.items[id] ? bank.items : bank.archived[id] ? bank.archived : null;
  if (!box) return null;
  const it = box[id]; if (injected !== true) return it;
  const p = isObj(it.causalStats) ? it.causalStats : {}; const lift = scoreAfter - scoreBefore;
  const uses = fin(p.uses, 0) + 1; const totalLift = fin(p.totalLift, 0) + lift; const meanLift = totalLift / uses;
  const polluted = meanLift < 0 && uses >= 2;
  const causalGrade = polluted ? 'POLLUTANT' : lift > 0 ? 'PROVEN_LIFT' : lift < 0 ? 'SUSPECT' : 'NEUTRAL';
  box[id] = { ...it, sti: Math.max(0, fin(it.sti, 0) + (lift > 0 ? 1 : lift < 0 ? -2 : 0)), causalGrade, causalStats: { uses, totalLift, meanLift, harms: fin(p.harms, 0) + (lift < 0 ? 1 : 0), lastRef: String(ref || p.lastRef || '') } };
  return box[id];
}

/** 生态位健康度（只读）：活跃数 / 冷归档数 / 焦点窗容量；活跃数超过窗口 3 倍算 BLOATED */
export function nicheHealth(bank) {
  bank = B(bank);
  const active = Object.keys(bank.items).length;
  return { activeCount: active, coldArchived: Object.keys(bank.archived).length, focusLimit: bank.focusLimit, status: active === 0 ? 'EMPTY' : active > bank.focusLimit * 3 ? 'BLOATED' : 'HEALTHY' };
}

const won = (o) => o === true || o === 'pass' || (isObj(o) && (o.passed === true || o.ok === true || o.outcome === 'pass'));
/** 离线反事实信用分配：「注入经验」vs「屏蔽该经验的离线重放」，只有结果真的不同才记功/记过 */
export function assignCounterfactualCredit(baselineOutcome, withoutExpOutcome) {
  const withExp = won(baselineOutcome); const without = won(withoutExpOutcome);
  if (withExp && !without) return { delta: 1, verdict: 'CAUSAL_HELP' };
  if (!withExp && without) return { delta: -1, verdict: 'CAUSAL_HARM' };
  return { delta: 0, verdict: 'NO_CAUSAL_EFFECT' };
}

/** 跨会话退化门禁：第 N 轮 baselineScore vs 第 N+K 轮 currentScore。净退化（delta < -tolerance）= 本轮注入过的活跃经验全部打 grade=QUARANTINED_REGRESSION，
 *  focusWindow / topRelevantAvoidItems 不再放行它们（仍留在 items 里可审计，不物理删除）。未退化 = KEEP_ACTIVE，不动账本。就地修改 bank。 */
export function evaluateExperienceRegressionGate(bank, { baselineScore, currentScore, tolerance = 0.02, touchedIds = [] } = {}) {
  if (!isObj(bank) || !isObj(bank.items)) return { ok: false, error: 'INVALID_BANK' };
  if (!Number.isFinite(baselineScore) || !Number.isFinite(currentScore)) return { ok: false, error: 'INVALID_SCORE' };
  const tol = Math.max(0, fin(tolerance, 0.02)); const delta = Math.round((currentScore - baselineScore) * 1e6) / 1e6;
  if (!(delta < -tol)) return { ok: true, regressed: false, action: 'KEEP_ACTIVE', delta, quarantinedIds: [] };
  const quarantinedIds = [];
  for (const id of new Set(Array.isArray(touchedIds) ? touchedIds.map(String) : [])) {
    const it = Object.hasOwn(bank.items, id) ? bank.items[id] : (isObj(bank.archived) && Object.hasOwn(bank.archived, id) ? bank.archived[id] : undefined);
    if (!isObj(it) || quarantined(it)) continue;
    Object.assign(it, { grade: 'QUARANTINED_REGRESSION', rollbackCount: fin(it.rollbackCount, 0) + 1, regressionDelta: delta });
    quarantinedIds.push(id);
  }
  bank.rollbackCount = fin(bank.rollbackCount, 0) + quarantinedIds.length;
  return { ok: true, regressed: true, action: 'ROLLBACK_QUARANTINED', delta, quarantinedIds, rollbackCount: bank.rollbackCount };
}
