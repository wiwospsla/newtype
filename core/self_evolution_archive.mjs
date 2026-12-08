// core/self_evolution_archive.mjs — 最简真自迭代纯核：DGM 垫脚石档案(arXiv:2505.22954) + LoongFlow 自认知改造自身策略(2512.24077) + Anytime-Valid 防退化门禁(2607.00871)。
// 只用 node:fs / node:path；写盘 tmp+renameSync 原子替换；除"坏盘降级为空档案"这一条契约外不吞任何错。
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_STRATEGY = Object.freeze({ maxReadStreak: 4, requireCheckpoint: false, preferScriptedGen: false, exploreMode: 'balanced' });
const MODES = ['balanced', 'divergent', 'conservative'];
const fresh = () => ({ version: 1, entries: [], activeStrategy: { ...DEFAULT_STRATEGY }, strategyHistory: [] });
const fin = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d));
const clampScore = (v) => Math.max(-1e6, Math.min(1e6, fin(v, 0)));
const rank = (e) => (e.passed ? 1e9 : 0) + e.score; // 通过优先，其次得分

export function createEvolutionArchive() { return fresh(); }

/** 读档案；文件缺失/坏 JSON/结构不对 = 降级为空档案（契约行为，不崩溃） */
export function loadEvolutionArchive(file) {
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fresh(); /* 缺文件或坏盘：按契约降级 */ }
  if (!j || j.version !== 1 || !Array.isArray(j.entries) || !Array.isArray(j.strategyHistory) || !j.activeStrategy || typeof j.activeStrategy !== 'object') return fresh();
  return { ...j, activeStrategy: { ...DEFAULT_STRATEGY, ...j.activeStrategy } };
}

/** 原子写：先写 tmp 再 renameSync 覆盖；失败清掉 tmp 后原样抛出 */
export function saveEvolutionArchive(file, arch) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(arch, null, 1), 'utf8'); fs.renameSync(tmp, file); }
  catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return file;
}

/** 把一轮结果作为垫脚石入档；isNewBest = 是否刷新历史最优（passed 优先，再比分）。
 *  探索维度不压成单标量：epistemicValue(0..1，揭示新规律/新报错签名/降不确定度) + niche(拓扑盆地标签)；efeScore = 预期自由能联合分(arXiv:2607.16981) */
export function recordSteppingStone(arch, { round, score = 0, passed = false, rootCauses = [], strategy = {}, artifactRef = '', note = '', epistemicValue = 0, niche = 'default' } = {}) {
  const sc = clampScore(score); const ev = Math.max(0, Math.min(1, fin(epistemicValue, 0)));
  const entry = {
    id: `ss${arch.entries.length + 1}`, round: fin(round, arch.entries.length + 1), score: sc, passed: passed === true,
    epistemicValue: ev, niche: String(niche ?? '').trim() || 'default', efeScore: Math.round((sc + ev * 40) * 100) / 100,
    rootCauses: Array.isArray(rootCauses) ? rootCauses.map(String) : [], strategy: { ...(strategy && typeof strategy === 'object' ? strategy : {}) },
    artifactRef: String(artifactRef ?? ''), note: String(note ?? '').slice(0, 300), at: Date.now(),
  };
  const top = arch.entries.reduce((m, e) => Math.max(m, rank(e)), -Infinity);
  entry.isNewBest = rank(entry) > top;
  arch.entries.push(entry);
  return entry;
}

/** 选最优父代：passed 优先 → 得分降序 → 探索潜力(同策略谱系越少越高，<=1 分仅作平局裁决)。最新一轮比最优差 = 建议先回滚到最优父代再分叉 */
export function selectParentSteppingStone(arch) {
  const es = arch.entries;
  if (!es.length) return { ok: true, parent: null, best: null, latest: null, shouldRollbackToBest: false, reason: 'EMPTY_ARCHIVE' };
  const sig = (e) => JSON.stringify(e.strategy);
  const potential = (e) => 1 / (1 + es.filter((x) => sig(x) === sig(e)).length);
  let best = es[0]; let bestKey = -Infinity;
  for (const e of es) { const k = rank(e) + potential(e); if (k > bestKey) { best = e; bestKey = k; } }
  const latest = es[es.length - 1];
  const shouldRollbackToBest = latest !== best && rank(latest) < rank(best);
  return { ok: true, parent: best, best, latest, shouldRollbackToBest, reason: shouldRollbackToBest ? `LATEST_REGRESSED:${latest.score}<${best.score}` : 'LATEST_IS_BEST_OR_EQUAL' };
}

const nicheOf = (e) => e.niche || 'default'; const epiOf = (e) => e.epistemicValue || 0;

/** EFE 信念驱动探索 × Gated QD 双 Pareto 支点(pragmaticBest/epistemicBest 互不抹杀) × 强制注意力转移(破 Mirror Loop 镜面锁定)。纯函数，不改 arch。
 *  顺序：同盆地持平停滞 → ATTENTION_SHIFT_NEW_BASIN(不回滚)；落后且 epistemicValue>=0.35 → EXPLORE_EPISTEMIC_FRONTIER(不回滚)；落后且低认知价值 → EXPLOIT_BEST_PARENT(回滚)；否则 EXPLOIT 不回滚 */
export function selectNextFocusWithEFE(arch, { stallWindow = 2 } = {}) {
  const es = arch.entries; const win = Math.max(2, Math.floor(fin(stallWindow, 2)));
  const out = { ok: true, mode: 'EXPLOIT_BEST_PARENT', selectedParent: null, pragmaticBest: null, epistemicBest: null, shouldRollbackToBest: false, attentionShiftDirective: '' };
  if (!es.length) return out;
  let pb = es[0]; for (const e of es) if (rank(e) > rank(pb)) pb = e;
  let eb = null;
  for (const e of es) {
    if (e === pb || !(nicheOf(e) !== nicheOf(pb) || epiOf(e) > epiOf(pb))) continue;
    if (!eb || epiOf(e) > epiOf(eb) || (epiOf(e) === epiOf(eb) && rank(e) > rank(eb))) eb = e;
  }
  const latest = es[es.length - 1]; const w = es.slice(-win); const gain = latest.score - w[0].score;
  const stalled = w.length >= win && !latest.passed && w.every((e) => nicheOf(e) === nicheOf(w[0])) && gain >= 0 && gain < 1; // 同盆地持平：无实质增长且没退化
  const behind = rank(latest) < rank(pb);
  Object.assign(out, { pragmaticBest: pb, epistemicBest: eb, selectedParent: pb });
  if (stalled) {
    const seen = [...new Set(es.map(nicheOf))].join(',');
    Object.assign(out, { mode: 'ATTENTION_SHIFT_NEW_BASIN', selectedParent: null, attentionShiftDirective: `[强制注意力转移·破镜面锁定] 最近 ${win} 轮在盆地「${nicheOf(latest)}」得分停滞在 ${latest.score}：严禁回滚拉回旧结构，严禁在旧残骸上继续微调。净空旧残骸，跳出现有结构，仅依外部已验证信念重造，开辟与已探索盆地（${seen}）都不同的新拓扑盆地。` });
  } else if (behind && epiOf(latest) >= 0.35) Object.assign(out, { mode: 'EXPLORE_EPISTEMIC_FRONTIER', selectedParent: latest });
  else if (behind) out.shouldRollbackToBest = true;
  return out;
}

/** 自认知改造自身：看自身运行体检 + 得分轨迹，产出结构化策略补丁（只列与当前 activeStrategy 不同的字段） */
export function proposeSelfModification(arch, { harnessSelfCheck = null, rootCauses = [], scoreHistory = [] } = {}) {
  const blob = JSON.stringify([harnessSelfCheck, rootCauses]);
  const cur = arch.activeStrategy; const patch = {}; const reasons = [];
  const set = (o, why) => { const d = Object.entries(o).filter(([k, v]) => cur[k] !== v); if (d.length) { Object.assign(patch, Object.fromEntries(d)); reasons.push(why); } };
  if (/READ_PARALYSIS/.test(blob)) set({ maxReadStreak: 2 }, 'READ_PARALYSIS：更早强制动手(maxReadStreak=2)');
  if (/EDIT_MATCH_FAILED|TOOL_HIGH_FAIL_RATE/.test(blob)) set({ requireCheckpoint: true }, 'EDIT_MATCH_FAILED/TOOL_HIGH_FAIL_RATE：先打事务检查点再改(requireCheckpoint=true)');
  const hist = (Array.isArray(scoreHistory) ? scoreHistory : []).map((v) => fin(v, NaN)).filter(Number.isFinite);
  if (hist.length >= 2 && hist[hist.length - 1] <= hist[hist.length - 2]) set({ preferScriptedGen: true, exploreMode: 'divergent' }, `得分停滞或下降(${hist[hist.length - 2]}→${hist[hist.length - 1]})：切发散探索+脚本化生成，打破局部死胡同`);
  return { ok: true, shouldModify: Object.keys(patch).length > 0, patch, reasons };
}

function cleanPatch(p) {
  const o = {}; if (!p || typeof p !== 'object') return o;
  if (Number.isInteger(p.maxReadStreak) && p.maxReadStreak >= 1 && p.maxReadStreak <= 12) o.maxReadStreak = p.maxReadStreak;
  for (const k of ['requireCheckpoint', 'preferScriptedGen']) if (typeof p[k] === 'boolean') o[k] = p[k];
  if (MODES.includes(p.exploreMode)) o.exploreMode = p.exploreMode;
  return o;
}

/** Anytime-Valid 防误演化门禁：改造后得分不低于改造前 且 有证据引用，才并入 activeStrategy；退化 = 拒收（activeStrategy 原样不动） */
export function applySelfModificationWithGate(arch, { patch, beforeScore, afterScore, evidenceRef = '' } = {}) {
  const clean = cleanPatch(patch); const before = fin(beforeScore, NaN); const after = fin(afterScore, NaN);
  if (!Object.keys(clean).length || !Number.isFinite(before) || !Number.isFinite(after)) return { ok: false, verdict: 'INVALID_INPUT', committed: false, activeStrategy: { ...arch.activeStrategy } };
  const ref = String(evidenceRef ?? '').trim();
  const verdict = after < before ? 'REJECTED_REGRESSION' : (!ref ? 'REJECTED_NO_EVIDENCE' : 'COMMITTED');
  const record = { verdict, patch: clean, beforeScore: before, afterScore: after, evidenceRef: ref, at: Date.now() };
  if (verdict === 'COMMITTED') arch.activeStrategy = { ...arch.activeStrategy, ...clean };
  arch.strategyHistory.push(record);
  return { ok: true, verdict, committed: verdict === 'COMMITTED', activeStrategy: { ...arch.activeStrategy }, record };
}

/** 纯只读摘要（API / UI 用，不改 arch、不写盘） */
export function evolutionArchiveSnapshot(arch) {
  const sel = selectParentSteppingStone(arch); const h = arch.strategyHistory;
  return {
    ok: true, readOnly: true, version: arch.version, papers: ['arXiv:2505.22954 DGM', 'arXiv:2512.24077 LoongFlow', 'arXiv:2607.00871 Anytime-Valid'],
    niches: [...new Set(arch.entries.map(nicheOf))], latestFocusMode: selectNextFocusWithEFE(arch).mode,
    entryCount: arch.entries.length, passedCount: arch.entries.filter((e) => e.passed).length,
    bestRound: sel.best?.round ?? null, bestScore: sel.best?.score ?? null, latestScore: sel.latest?.score ?? null, shouldRollbackToBest: sel.shouldRollbackToBest,
    activeStrategy: { ...arch.activeStrategy }, committed: h.filter((x) => x.verdict === 'COMMITTED').length, rejected: h.filter((x) => x.verdict !== 'COMMITTED').length,
    recentEntries: arch.entries.slice(-10), strategyHistory: h.slice(-10),
  };
}
