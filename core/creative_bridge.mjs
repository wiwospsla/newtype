// core/creative_bridge.mjs — 创造桥核（零 import · 纯函数 · <=175 行）
// 创造 = 破固着(C-K) + 跨界借用(Gould 功能借用) + 质量-多样性踏脚石(MAP-Elites) + 4 道硬闸 + 压缩进展(Schmidhuber)。
// LLM 只是便宜的变异产生器：真正的“认可”只来自外部硬考官（machine 或 human 且必须带 verbatimRef），模型自评一文不值。
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const strs = (v) => arr(v).map(str).filter(Boolean);
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const uniq = (a) => [...new Set(a)];
const norm = (s) => str(s).toLowerCase();
const r4 = (v) => Math.round(v * 1e4) / 1e4;

export const CREATIVE_CONTRACT = Object.freeze({
  gates: Object.freeze(['CLICHE_REJECTED', 'CONSTRAINT_VIOLATED', 'UNVERIFIED_CONCEPT', 'NO_COMPRESSION_PROGRESS']),
  verifierSources: Object.freeze(['machine', 'human']),
  verifierShape: Object.freeze(['passed:true', 'source:machine|human', 'verbatimRef(必填)']),
  hardRedlines: '硬红线永远不松弛：命中红线的假设只进 locked，不进 relaxed / chunks',
});

/** ① C-K 破固着：僵局里挡路的假设逐条松弛（Ohlsson），硬红线物理锁死，松弛后的假设拆成块（chunk decomposition）再生成 K→C 概念提问 */
export function breakFixationCK(knowledgeK = {}, impasse = {}, { hardRedlines = [] } = {}) {
  const K = isRec(knowledgeK) ? knowledgeK : {};
  const assumptions = strs(K.assumptions); const blocked = strs(impasse?.blockedBy); const goal = str(impasse?.goal) || '当前目标';
  if (!blocked.length) return { ok: false, reason: 'NO_IMPASSE' };
  const reds = strs(hardRedlines).map(norm);
  const isRed = (a) => reds.some((r) => norm(a).includes(r) || r.includes(norm(a)));
  const relaxed = blocked.filter((a) => !isRed(a));
  const locked = uniq([...blocked, ...assumptions].filter(isRed));
  const chunks = uniq(relaxed.flatMap((a) => a.split(/[+、,，;；/]|\s和\s|\s及\s|\band\b/i)).map(str).filter((c) => c && !isRed(c)));
  return {
    ok: true, relaxed, locked, chunks,
    kept: assumptions.filter((a) => !relaxed.includes(a)),
    conceptPrompts: chunks.map((c) => `若去掉假设「${c}」，目标「${goal}」还能怎么达成？`),
    redlinesIntact: assumptions.filter(isRed).every((a) => !relaxed.includes(a)),
  };
}

const sig = (from, to) => new Set([...strs(from).map((s) => `-${norm(s)}`), ...strs(to).map((s) => `+${norm(s)}`)]);
const jaccard = (a, b) => { const hit = [...a].filter((x) => b.has(x)).length; const all = new Set([...a, ...b]).size; return all ? hit / all : 0; };

/** ② Gould 功能借用：剥掉原行业标签，只按「状态转换签名」(-前态 / +后态) 与目标差的重合度招募；excludeDomain 的本行业部件直接排除 */
export function recruitByExaptation(artifactPool = [], targetStateDiff = {}, { excludeDomain = '' } = {}) {
  const target = sig(targetStateDiff?.from, targetStateDiff?.to);
  if (!target.size) return { ok: false, reason: 'EMPTY_TARGET_DIFF' };
  const ex = norm(excludeDomain); const excluded = []; const recruits = [];
  for (const a of arr(artifactPool)) {
    if (!isRec(a) || !str(a.id)) continue;
    if (ex && norm(a.domain) === ex) { excluded.push(str(a.id)); continue; }
    const s = sig(a.transition?.from, a.transition?.to);
    const score = r4(jaccard(s, target));
    if (score > 0) recruits.push({ id: str(a.id), score, signature: [...s].sort() });
  }
  recruits.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  return { ok: true, recruits, excluded };
}

/** ③ MAP-Elites 踏脚石网格：每个生态位（niche）只留质量最高的精英，保多样性不被单一高分吞掉；纯函数，不改入参 */
export function updateSteppingStoneGrid(grid = {}, candidate = {}) {
  const cells = isRec(grid?.cells) ? { ...grid.cells } : {};
  const niche = str(candidate?.niche); const id = str(candidate?.id); const q = candidate?.quality;
  if (!niche || !id || typeof q !== 'number' || !Number.isFinite(q)) return { ok: false, reason: 'BAD_CANDIDATE', grid: { cells } };
  const cur = cells[niche];
  const action = !cur ? 'ADDED' : q > cur.quality ? 'REPLACED' : 'KEPT';
  if (action !== 'KEPT') cells[niche] = { id, quality: q };
  return { ok: true, action, grid: { cells }, coverage: Object.keys(cells).length };
}

/** ④ 4 道硬闸（顺序固定）：反套路 → 双边硬约束 → 外部硬考官 → 压缩进展。任一道不过即拒收，不看模型自评 */
export function evaluateCreativeBridge(bridge = {}, { constraintsA = [], constraintsB = [], clicheBanList = [], oldCodeLen = 100, newCodeLen = 100, unifiedCasesCount = 1, externalVerifierResult = null } = {}) {
  const b = isRec(bridge) ? bridge : {};
  const reject = (code, extra = {}) => ({ ok: false, verdict: 'REJECT', rejected: code, ...extra });
  const text = norm(`${b.id ?? ''} ${b.description ?? ''}`);
  const hit = strs(clicheBanList).filter((c) => text.includes(norm(c)));
  if (hit.length) return reject('CLICHE_REJECTED', { hit });
  const sat = new Set(strs(b.satisfies));
  const violatedA = strs(constraintsA).filter((c) => !sat.has(c)); const violatedB = strs(constraintsB).filter((c) => !sat.has(c));
  if (violatedA.length || violatedB.length) return reject('CONSTRAINT_VIOLATED', { violatedA, violatedB });
  const v = externalVerifierResult;
  const verified = isRec(v) && v.passed === true && CREATIVE_CONTRACT.verifierSources.includes(v.source) && Boolean(str(v.verbatimRef));
  if (!verified) return reject('UNVERIFIED_CONCEPT', { need: CREATIVE_CONTRACT.verifierShape });
  const o = Number(oldCodeLen); const n = Number(newCodeLen); const u = Number(unifiedCasesCount);
  const progress = Number.isFinite(o) && Number.isFinite(n) && o > 0 && (n < o || (n <= o && u > 1));
  if (!progress) return reject('NO_COMPRESSION_PROGRESS', { oldCodeLen: o, newCodeLen: n, unifiedCasesCount: u });
  return {
    ok: true, verdict: 'ACCEPT', source: v.source, verbatimRef: str(v.verbatimRef),
    bridge: { id: str(b.id), axisName: str(b.axisName) || str(b.id), description: str(b.description), oldWay: str(b.oldWay), gain: str(b.gain), risk: str(b.risk) },
    compression: { oldCodeLen: o, newCodeLen: n, unifiedCasesCount: u, ratio: r4(n / o) },
  };
}

/** ⑤ 升格新轴：只有通过硬闸的桥、累计验证次数够、且轴名不重复，才升成一根新的认知轴 */
export function promoteBridgeToNewAxis(verifiedBridge = {}, { existingAxes = [], verifiedCount = 0, minVerified = 2 } = {}) {
  const v = isRec(verifiedBridge) ? verifiedBridge : {};
  if (v.verdict !== 'ACCEPT' || !str(v.verbatimRef)) return { ok: false, reason: 'NOT_VERIFIED' };
  const name = str(v.bridge?.axisName);
  if (!name) return { ok: false, reason: 'NO_AXIS_NAME' };
  const axes = strs(existingAxes);
  if (axes.map(norm).includes(norm(name))) return { ok: false, reason: 'AXIS_EXISTS', name };
  const need = Number(minVerified);
  if (!(Number(verifiedCount) >= need)) return { ok: false, reason: 'INSUFFICIENT_VERIFICATION', verifiedCount: Number(verifiedCount), need };
  return { ok: true, axis: { name, fromBridge: str(v.bridge?.id), source: v.source, verbatimRef: str(v.verbatimRef) }, axes: [...axes, name] };
}

/** ⑥ 协同拍板卡：给人看的极简对照（沿用旧法 vs 采用新桥）；没过硬闸默认选 A，人只需否决，不必做选择题 */
export function buildCoCreativeProposal(bridge = {}) {
  const raw = isRec(bridge) ? bridge : {};
  const b = isRec(raw.bridge) ? raw.bridge : raw;
  const accepted = raw.verdict === 'ACCEPT';
  return {
    ok: true,
    title: `要不要采用「${str(b.axisName) || str(b.id) || '未命名新桥'}」？`,
    compare: [{ option: 'A 沿用旧法', detail: str(b.oldWay) || '保持现状' }, { option: 'B 采用新桥', detail: str(b.gain) || str(b.description) || '（未写收益）', risk: str(b.risk) || '（未写风险）' }],
    evidence: accepted ? `${raw.source}:${raw.verbatimRef}` : '尚无外部考官实证',
    defaultChoice: accepted ? 'B' : 'A',
    hint: accepted ? '已过 4 道硬闸；不反对就按 B 落地，反对回「否」' : '未过硬闸，仅供参考，默认保持 A',
  };
}
