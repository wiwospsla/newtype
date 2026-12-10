// cage-app/experience_skeptic.mjs — 经验质疑器（零外部依赖 · 记录落 ${dataDir}/experience_challenges.json，永久禁打包）
// 经验不是真理：每条经验用 3 刀好视图质疑，给出 VALID / STALE_CONTEXT_SUSPECT / DISPUTED / DEPRECATED 与可执行 actionSignal。
// 刀1 语境刀：经验成立时的语境与现在漂了多少、过了多久；刀2 反例刀：已知反例的形状与经验适用形状有多像（复用 computeShapeSimilarity）；刀3 证据刀：确认/失败次数。
import path from 'node:path';
import { computeShapeSimilarity } from './shape_search_engine.mjs';
import { readJsonOr, writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

export const CHALLENGE_FILE = 'experience_challenges.json';
export const VERDICTS = Object.freeze(['VALID', 'STALE_CONTEXT_SUSPECT', 'DISPUTED', 'DEPRECATED']);
const MAX_KEEP = 500;
const DAY = 86400000;
const STALE_DAYS = 90;
const arr = (v) => (Array.isArray(v) ? v : []);
const r3 = (x) => Math.round(x * 1000) / 1000;
const SIGNALS = {
  VALID: ['经验经 3 刀质疑仍成立，可继续使用', 'run_node_test', '照经验做，但仍用真实输出验证结果'],
  STALE_CONTEXT_SUSPECT: ['经验的成立语境已漂移或过久，先在当前语境复验一次再用', 'read_file', '先核对当前环境与经验语境的差异，复验通过才沿用'],
  DISPUTED: ['存在相似反例或失败记录，不要直接套用，先对照反例确认差异', 'search_shape', '先查反例与本次任务的差异，不能确定时换另一条经验或自己取证'],
  DEPRECATED: ['证据显示该经验已失效，停止使用并标记废弃', 'write_file', '不再引用这条经验，改按实测证据重新建立做法'],
};

export function createExperienceSkeptic({ dataDir } = {}) {
  if (!dataDir) throw new Error('createExperienceSkeptic: 缺少 dataDir');
  const file = path.join(String(dataDir), CHALLENGE_FILE);
  const load = () => { const d = readJsonOr(file, [], 'experience_skeptic.load'); return Array.isArray(d) ? d : []; };

  function challengeExperience({ experience = {}, currentContext = {}, counterexamples = [], nowMs = Date.now() } = {}) {
    const e = experience && typeof experience === 'object' ? experience : {};
    const id = String(e.id ?? '').trim(); const claim = String(e.claim ?? e.text ?? '').trim();
    if (!id || !claim) return { ok: false, error: 'NEED_EXPERIENCE_ID_AND_CLAIM' };
    // 刀1 语境刀
    const ctx = e.context && typeof e.context === 'object' ? e.context : {}; const cur = currentContext && typeof currentContext === 'object' ? currentContext : {};
    const keys = Object.keys(ctx).filter((k) => k !== '__proto__');
    const drifted = keys.filter((k) => JSON.stringify(ctx[k]) !== JSON.stringify(cur[k]));
    const contextDrift = keys.length ? drifted.length / keys.length : 0;
    const at = Date.parse(e.createdAt ?? e.at ?? ''); const ageDays = Number.isFinite(at) ? Math.max(0, (nowMs - at) / DAY) : null;
    const knife1 = { name: 'context', contextDrift: r3(contextDrift), drifted, ageDays: ageDays === null ? null : r3(ageDays), stale: contextDrift >= 0.5 || (ageDays !== null && ageDays > STALE_DAYS) };
    // 刀2 反例刀：反例形状 vs 经验适用形状（sub：反例特征被经验适用形状包含得越多越像）
    const shape = { features: arr(e.shape?.features ?? e.features), vector: e.shape?.vector ?? {} };
    const hits = arr(counterexamples).filter((c) => arr(c?.features).length > 0).map((c, i) => ({ id: String(c?.id ?? `cx${i}`), score: r3(computeShapeSimilarity({ features: arr(c?.features), vector: c?.vector ?? {} }, shape, 'sub')) })).filter((h) => h.score >= 0.6).sort((a, b) => b.score - a.score);
    const knife2 = { name: 'counterexample', hits, strong: hits.filter((h) => h.score >= 0.8).length };
    // 刀3 证据刀
    const ok = Math.max(0, Math.floor(Number(e.confirmations ?? e.successes) || 0)); const fail = Math.max(0, Math.floor(Number(e.failures) || 0)); const trials = ok + fail;
    const failureRate = trials ? fail / trials : 0;
    const knife3 = { name: 'evidence', confirmations: ok, failures: fail, failureRate: r3(failureRate), thin: trials < 2 };
    let verdict = 'VALID';
    if ((trials >= 3 && failureRate >= 0.5) || knife2.strong >= 2) verdict = 'DEPRECATED';
    else if (hits.length > 0 || failureRate >= 0.3) verdict = 'DISPUTED';
    else if (knife1.stale) verdict = 'STALE_CONTEXT_SUSPECT';
    const [whatToDo, whichTool, expectedBehavior] = SIGNALS[verdict];
    const actionSignal = { whatToDo, whichTool, expectedBehavior, injectPrompt: `[经验质疑·${id}] 结论=${verdict}；${whatToDo}（建议工具：${whichTool}；期望行为：${expectedBehavior}）` };
    const record = { experienceId: id, claim: claim.slice(0, 200), verdict, knives: [knife1, knife2, knife3], at: new Date(nowMs).toISOString(), actionSignal };
    let saved = true;
    try { writeJsonAtomic(file, [...load(), record].slice(-MAX_KEEP)); } catch (err) { saved = noteFault('experience_skeptic.save', err, false); }
    return { ok: true, saved, ...record };
  }

  function listChallenges({ experienceId = '', verdict = '', limit = 50 } = {}) {
    const items = load().filter((r) => (!experienceId || r.experienceId === experienceId) && (!verdict || r.verdict === verdict));
    const lim = Math.max(1, Math.floor(Number(limit)) || 50);
    return { ok: true, total: items.length, items: items.slice(-lim).reverse() };
  }

  function getStatus() {
    const all = load(); const byVerdict = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
    const latest = new Map(); for (const r of all) { if (byVerdict[r.verdict] !== undefined) byVerdict[r.verdict] += 1; latest.set(r.experienceId, r.verdict); }
    return { ok: true, total: all.length, byVerdict, latestByExperience: Object.fromEntries(latest), deprecatedIds: [...latest].filter(([, v]) => v === 'DEPRECATED').map(([k]) => k) };
  }

  return { challengeExperience, getStatus, listChallenges, file };
}
