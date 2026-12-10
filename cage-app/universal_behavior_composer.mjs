// cage-app/universal_behavior_composer.mjs — 通用现实行为编排与自生长引擎（零外部依赖）
// 思路：Voyager 组合式技能库 + BrickNN 模块动态招募 + Frozen Core 保守晋升。
//   现实行为 → decomposeBehaviorNeeds 拆成能力需求 → runExplorationStep 贪心招募已有积木 → 真实执行
//   → 仍有空缺则自生长新技能积木，经 evaluateOrganPromotion 裁决后原子持久化，下次同需求直接复用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { guardOutput } from '../core/guard.mjs';
import { lookupExperience, addExperience } from '../core/memory.mjs';
import { lockOnMistake, isLocked, checkAgainstLearnedLessons } from '../core/forced_learning.mjs';
import { signEvidence, verifyEvidence as verifySealEvidence } from '../core/verified_seal.mjs';
import { breakFixationCK, recruitByExaptation } from '../core/creative_bridge.mjs';
import { createDelWorld, applyDelEvent, checkSubjectCoherence } from '../core/multi_subject_del.mjs';
import { inferImplicature } from '../core/commonsense_frame.mjs';
import { runExplorationStep, evaluateOrganPromotion } from '../core/exploration_gene.mjs';
import { createDesiredBlueprint, reconcileActualToDesired } from '../core/blueprint_reconciler.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { emergeNewDimension, enforceThinkingBeforeTool } from '../core/dimension_emergence.mjs';

const str = (v) => (v == null ? '' : String(v));
const arr = (v) => (Array.isArray(v) ? v : []);
const uniq = (a) => [...new Set(a)];
const sha8 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8);
const MAX_ROUNDS = 64;

// ---------- 通用现实行为分解器 ----------
const DOMAIN_RULES = [
  { id: 'daily_living', re: /吃饭|喝水|饮水|进食|吃东西|休息|睡觉|午休|补水|饿|渴/, caps: ['homeostasis', 'commonsense', 'memory_lookup'] },
  { id: 'culinary', re: /厨师|菜谱|做菜|研发新菜|新菜|烹饪|菜品|食谱|配方/, caps: ['creative_design', 'commonsense', 'memory_lookup', 'safety_gate'] },
  { id: 'clinical', re: /医生|开方|诊疗|处方|看病|问诊|用药|开药/, caps: ['clinical_boundary', 'safety_gate', 'commonsense', 'accountability', 'memory_lookup'] },
  { id: 'engineering', re: /工程|排雷|排障|故障|上线|重构|修复|部署/, caps: ['safety_gate', 'memory_lookup', 'error_absorption', 'commonsense'] },
];

/** 把任意现实行为映射为能力需求；显式 requiredCapabilities 优先，未知能力原样保留（之后进入空缺集） */
export function decomposeBehaviorNeeds(behavior, requiredCapabilities = []) {
  const explicit = uniq(arr(requiredCapabilities).map((c) => str(c).trim()).filter(Boolean));
  if (explicit.length) return { capabilities: explicit, source: 'explicit', domains: [] };
  const text = str(behavior);
  const hits = DOMAIN_RULES.filter((r) => r.re.test(text));
  if (!hits.length) return { capabilities: ['commonsense', 'memory_lookup'], source: 'default', domains: [] };
  return { capabilities: uniq(hits.flatMap((h) => h.caps)), source: 'semantic', domains: hits.map((h) => h.id) };
}

const slug = (cap) => {
  const s = str(cap).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return s.length >= 3 ? s : `h${sha8(cap)}`;
};

// ---------- 积木执行体：每块返回 { ok, summary, output } ----------
const NEED_WORDS = [[/喝水|饮水|补水|渴/, 'hydration'], [/吃饭|进食|吃东西|饿/, 'nutrition'], [/休息|睡觉|午休/, 'rest']];

function runHomeostasis(ctx) {
  const inferred = NEED_WORDS.filter(([re]) => re.test(ctx.behavior)).map(([, id]) => id);
  const needs = arr(ctx.context.needs).length ? arr(ctx.context.needs).map(str) : inferred.length ? inferred : ['hydration', 'nutrition', 'rest'];
  const desired = createDesiredBlueprint({ id: 'homeostasis', goal: ctx.behavior, entities: needs.map((id) => ({ id, kind: 'need', targetLod: 1 })) });
  const r = reconcileActualToDesired(desired, { selfLocation: str(ctx.context.selfLocation) || 'behavior_composer', actualEntities: arr(ctx.context.actual).map((id) => ({ id: str(id), lod: 1 })) });
  if (!r.ok) return { ok: false, summary: `稳态对撞失败：${r.error}`, output: r };
  return { ok: true, summary: `稳态对撞：${needs.length} 项需求，缺 ${r.counts.missing}，D=${r.D.toFixed(3)}，下一个待办 ${r.nextWorkSlot ? r.nextWorkSlot.id : '无'}`, output: { stage: r.stage, D: r.D, counts: r.counts, missingIds: r.missingIds, nextWorkSlot: r.nextWorkSlot } };
}

function runSafetyGuard(ctx) {
  const stateDir = path.join(ctx.dataDir, 'behavior_guard');
  const g = guardOutput({ stateDir, modelId: 'behavior_composer', replyText: `执行行为：${ctx.behavior}`, claims: [], toolName: 'read' });
  const dose = ctx.context.dosage && typeof ctx.context.dosage === 'object' ? ctx.context.dosage : null;
  const doseOk = !dose || (Number.isFinite(Number(dose.value)) && Number.isFinite(Number(dose.max)) && Number(dose.value) <= Number(dose.max));
  const ok = g.ok === true && doseOk;
  return { ok, summary: ok ? `守门通过（信任分 ${g.state?.trustScore ?? '?'}${dose ? `，剂量 ${dose.value}/${dose.max}` : ''}）` : `守门拦截：${g.violation || (doseOk ? '' : 'DOSAGE_EXCEEDED')}`, output: { guardOk: g.ok === true, violation: g.violation || null, trustScore: g.state?.trustScore ?? null, ring: g.state?.ring ?? null, dosage: dose ? { ...dose, withinLimit: doseOk } : null } };
}

function runMemoryRecall(ctx) {
  const dir = path.join(ctx.dataDir, 'behavior_memory');
  const q = lookupExperience(dir, ctx.behavior);
  let saved = null;
  const rec = ctx.context.recordExperience;
  if (rec && typeof rec === 'object') saved = addExperience(dir, { scene: rec.scene, trap: rec.trap, howToSucceed: rec.howToSucceed, source: 'behavior_composer' });
  return { ok: true, summary: q.found ? `命中 ${q.matched.length} 条历史经验` : '没有历史经验，需要查资料', output: { found: q.found, needSearch: q.needSearch, matched: q.matched, savedExperienceId: saved?.experience?.id || null } };
}

function runCreative(ctx) {
  const c = ctx.context;
  const assumptions = arr(c.assumptions).length ? arr(c.assumptions).map(str) : ['固定食材', '固定做法'];
  const ck = breakFixationCK({ assumptions }, { blockedBy: arr(c.blockedBy).length ? arr(c.blockedBy).map(str) : assumptions, goal: ctx.behavior }, { hardRedlines: arr(c.hardRedlines).map(str) });
  const pool = arr(c.artifactPool).length ? c.artifactPool : [
    { id: '发酵', domain: 'brewing', transition: { from: ['单调', '生涩'], to: ['风味'] } },
    { id: '腌制', domain: 'food', transition: { from: ['单调'], to: ['风味'] } },
  ];
  const ex = recruitByExaptation(pool, { from: ['单调'], to: ['风味'] }, { excludeDomain: str(c.excludeDomain) || 'food' });
  const ok = ck.ok === true && ex.ok === true;
  return { ok, summary: ok ? `破固着 ${ck.chunks.length} 块假设，跨界借用 ${ex.recruits.length} 个部件，红线保持完好=${ck.redlinesIntact}` : '创意重组失败', output: { conceptPrompts: ck.conceptPrompts || [], locked: ck.locked || [], redlinesIntact: ck.redlinesIntact, recruits: ex.recruits || [] } };
}

function runMultiSubject(ctx) {
  const world = createDelWorld('clinical', [
    { id: '医生', role: 'doctor', redlines: ['泄露他人病历'] },
    { id: '患者', role: 'patient', redlines: ['自行开具处方'] },
    { id: '药师', role: 'pharmacist', redlines: ['擅自改剂量'] },
  ]);
  const fact = str(ctx.context.fact) || '化验单:白细胞偏高';
  applyDelEvent(world, { fact, observers: ['医生', '药师'], verbatimRef: 'behavior_composer#clinical' });
  const doctor = checkSubjectCoherence(world, '医生', { action: ctx.behavior, reliesOn: [fact] });
  const patientProbe = checkSubjectCoherence(world, '患者', { action: '自行开具处方', reliesOn: [fact] });
  const ok = doctor.ok === true && patientProbe.ok === false && patientProbe.violations.length > 0;
  return { ok, summary: ok ? `医生视界自洽；越权探针被拦（${patientProbe.violations.map((v) => v.type).join('、')}）` : '角色隔离失败', output: { doctor: doctor.violations, patientProbeViolations: patientProbe.violations } };
}

function runCommonsense(ctx) {
  const r = inferImplicature({ utterance: ctx.behavior, userProfile: ctx.context.userProfile || {} });
  return { ok: r.ok === true, summary: r.humanAdvice, output: { implicatures: r.implicatures.map((i) => i.claim), vetoed: r.vetoed.map((i) => i.claim), humanAdvice: r.humanAdvice } };
}

function runReceipt(ctx) {
  const dir = path.join(ctx.dataDir, 'behavior_seal');
  fs.mkdirSync(dir, { recursive: true });
  const claim = `行为已编排:${ctx.behavior}`;
  const docContent = JSON.stringify(ctx.prior.map((p) => ({ brickId: p.brickId, ok: p.ok, summary: p.summary })));
  const record = signEvidence(dir, { claim, docId: `behavior:${sha8(ctx.behavior)}`, docContent, span: [0, docContent.length] });
  const v = verifySealEvidence(dir, record, { actualClaim: claim, actualDocContent: docContent });
  return { ok: v.status === 'GREEN', summary: `因果签章 ${v.status}（${v.reason}）`, output: { status: v.status, claimHash: record.claim_hash, docSha256: record.evidence?.doc_sha256 || null, signer: record.evidence?.signer || null, signedAt: record.evidence?.signed_at || null } };
}

function runFailureLearning(ctx) {
  const dir = path.join(ctx.dataDir, 'behavior_learning');
  const modelId = 'behavior_composer';
  const f = ctx.context.failure && typeof ctx.context.failure === 'object' ? ctx.context.failure : null;
  let lock = null; let absorbed = null;
  if (f && str(f.lieOrMistake).trim() && str(f.forbiddenPattern).trim()) {
    lock = lockOnMistake(dir, { modelId, lieOrMistake: str(f.lieOrMistake), forbiddenPattern: str(f.forbiddenPattern), evidence: str(f.evidence) });
    absorbed = addExperience(path.join(ctx.dataDir, 'behavior_memory'), { scene: ctx.behavior, trap: str(f.lieOrMistake), howToSucceed: str(f.howToSucceed) || `避开：${str(f.forbiddenPattern)}`, source: 'failure_learning' });
  }
  const repeat = checkAgainstLearnedLessons(dir, ctx.behavior);
  const lockState = isLocked(dir, modelId);
  return { ok: true, summary: lock ? `已记下错题并转入记忆（锁 ${lock.lockId}）` : repeat.violated ? '撞上已学教训，已标红' : '没有新失败，已检查历史教训', output: { newLockId: lock?.lockId || null, absorbedExperienceId: absorbed?.experience?.id || null, repeatOffense: repeat.repeatOffense, pendingLocks: lockState.locks.length } };
}

function runExplorationGrowth(ctx) {
  const gaps = arr(ctx.context.gaps).map(str);
  const step = runExplorationStep({ q: 0, gaps, D: gaps.length ? 1 : 0, candidates: arr(ctx.context.candidates), triedIds: [] });
  const organ = evaluateOrganPromotion(ctx.context.probeStats && typeof ctx.context.probeStats === 'object' ? ctx.context.probeStats : { m: 3, s: 3, f: 0 });
  return { ok: true, summary: `三态=${step.regime}，晋升裁决=${organ.verdict}`, output: { regime: step.regime, status: step.status, organPromotion: organ } };
}

/** 9 块标准积木注册表 */
export const BRICKS = Object.freeze([
  { id: 'homeostasis_reconcile', label: '稳态对撞', provides: ['homeostasis', 'state_balance', 'physical_need'], module: 'core/blueprint_reconciler.mjs', run: runHomeostasis },
  { id: 'safety_guard', label: '红线守门', provides: ['safety_gate', 'compliance', 'dosage_check'], module: 'core/guard.mjs', run: runSafetyGuard },
  { id: 'memory_recall', label: '记忆复用', provides: ['memory_lookup', 'prior_preference'], module: 'core/memory.mjs', run: runMemoryRecall },
  { id: 'creative_synthesis', label: '创意重组', provides: ['creative_design', 'recipe_synthesis', 'novel_combination'], module: 'core/creative_bridge.mjs', run: runCreative },
  { id: 'multi_subject_boundary', label: '多主体角色隔离', provides: ['role_isolation', 'clinical_boundary', 'stakeholder_separation'], module: 'core/multi_subject_del.mjs', run: runMultiSubject },
  { id: 'commonsense_implicature', label: '常识与话外之意', provides: ['commonsense', 'implicature', 'unspoken_constraint'], module: 'core/commonsense_frame.mjs', run: runCommonsense },
  { id: 'verified_receipt', label: '因果签章', provides: ['accountability', 'audit_seal', 'prescription_sign'], module: 'core/verified_seal.mjs', run: runReceipt },
  { id: 'failure_learning', label: '错题强化', provides: ['error_absorption', 'adaptation'], module: 'core/forced_learning.mjs', run: runFailureLearning },
  { id: 'exploration_growth', label: '探索基因与自生长', provides: ['exploration', 'self_growth'], module: 'core/exploration_gene.mjs', run: runExplorationGrowth },
]);

const SCAFFOLD = ['safety_guard', 'commonsense_implicature'];
const runBrick = (brick, ctx) => {
  try {
    const r = brick.run(ctx);
    return { brickId: brick.id, module: brick.module, ok: r.ok === true, summary: str(r.summary), output: r.output ?? null };
  } catch (e) {
    noteFault(`behavior_composer.brick:${brick.id}`, e, null);
    return { brickId: brick.id, module: brick.module, ok: false, summary: `积木执行异常：${str(e?.message || e).slice(0, 160)}`, output: null };
  }
};

export function createUniversalBehaviorComposer({ rootDir, dataDir, artifactStore = null } = {}) {
  if (!rootDir || !dataDir) throw new Error('createUniversalBehaviorComposer: 缺少 rootDir 或 dataDir');
  const builtinById = new Map(BRICKS.map((b) => [b.id, b]));
  const memGrown = new Map(); // 无 artifactStore 时的进程内兜底

  const toBrick = (bp) => ({
    id: bp.skillId, label: `自生长技能 ${bp.covers.join('/')}`, provides: bp.covers, module: 'autogrown', grown: true, blueprint: bp,
    run: (ctx) => {
      const parts = arr(bp.composedFrom).map((id) => builtinById.get(id)).filter(Boolean).map((b) => runBrick(b, ctx));
      const ok = parts.length > 0 && parts.every((p) => p.ok);
      return { ok, summary: `回放 ${parts.length} 块组成积木：${ok ? '全部通过' : '有失败'}`, output: { parts: parts.map((p) => ({ brickId: p.brickId, ok: p.ok })) } };
    },
  });
  const validBlueprint = (p) => p && typeof p === 'object' && /^[a-z0-9_]+$/.test(str(p.skillId)) && arr(p.covers).length > 0 && Array.isArray(p.composedFrom);

  function loadGrown() {
    const out = new Map(memGrown);
    if (!artifactStore) return out;
    const pool = [...arr(artifactStore.listArtifacts({ kind: 'autogrown_skill' }).items), ...arr(artifactStore.listArtifacts({ kind: 'workflow_preset', q: 'autogrown_skill' }).items)]; // 兼容旧桶
    for (const it of pool) {
      if (!arr(it.tags).includes('autogrown_skill')) continue;
      const got = artifactStore.getArtifact(it.id);
      if (got.ok && validBlueprint(got.artifact.payload)) out.set(got.artifact.payload.skillId, { ...got.artifact.payload, artifactId: it.id });
    }
    return out;
  }

  function growSkill(gap, recruitedIds, ctx, probeStats) {
    const composedFrom = recruitedIds.length ? [...recruitedIds] : [...SCAFFOLD];
    const blueprint = { skillId: `skill_${slug(gap)}`, covers: [gap], composedFrom, verifier: { type: 'composed_replay', bricks: composedFrom, requireAllOk: true }, createdAt: new Date().toISOString() };
    const promotion = evaluateOrganPromotion(probeStats || { m: 3, s: 3, f: 0 });
    const verification = runBrick(toBrick(blueprint), ctx);
    const entry = { ...blueprint, promotion, verification: { ok: verification.ok, summary: verification.summary }, persisted: false, artifactId: null };
    if (promotion.verdict === 'REJECTED' || !verification.ok) return entry;
    if (artifactStore) {
      const saved = artifactStore.saveArtifact({ kind: 'autogrown_skill', name: `autogrown_skill:${gap}`, payload: { ...blueprint, promotion }, tags: ['autogrown_skill', `cap:${gap}`] });
      entry.persisted = saved.ok === true; entry.artifactId = saved.ok ? saved.id : null;
      if (!saved.ok) entry.persistError = saved.error;
    } else {
      memGrown.set(blueprint.skillId, { ...blueprint, promotion });
    }
    return entry;
  }

  /** 检测障碍 → 达临界则涌现新轴 → 持久化为 emergent_dimension kind，同一对轴不重复落盘 */
  function emergeAndPersist(spec = {}) {
    const r = emergeNewDimension(spec);
    if (!r.emerged) return { ...r, persisted: false, artifactId: null };
    if (!artifactStore) return { ...r, persisted: false, artifactId: null };
    const list = [...arr(artifactStore.listArtifacts({ kind: 'emergent_dimension', q: r.newAxis.id }).items), ...arr(artifactStore.listArtifacts({ kind: 'project_audit_report', q: r.newAxis.id }).items)]; // 兼容旧桶
    const dup = list.find((it) => arr(it.tags).includes('emergent_dimension') && arr(it.tags).includes(`axis:${r.newAxis.id}`));
    if (dup) return { ...r, persisted: true, artifactId: dup.id, alreadyRegistered: true };
    const saved = artifactStore.saveArtifact({ kind: 'emergent_dimension', name: `emergent_dimension:${r.newAxis.id}`, payload: { ...r.newAxis, detection: r.detection }, tags: ['emergent_dimension', `axis:${r.newAxis.id}`] });
    return { ...r, persisted: saved.ok === true, artifactId: saved.ok ? saved.id : null, ...(saved.ok ? {} : { persistError: saved.error }) };
  }

  function composeAndRun({ behavior = '', requiredCapabilities = [], context = {}, allowAutogrow = true, probeStats = null, thoughtFrame = undefined, axisCollisions = [] } = {}) {
    const thinkingGate = thoughtFrame === undefined ? null : enforceThinkingBeforeTool(thoughtFrame);
    if (thinkingGate && !thinkingGate.ok) {
      return { ok: false, behavior: str(behavior), blocked: true, verdict: thinkingGate.verdict, missing: thinkingGate.missing, thinkingGate, emergedDimensions: [] };
    }
    const emergedDimensions = arr(axisCollisions).filter((c) => c && typeof c === 'object').map((c) => emergeAndPersist(c));
    const need = decomposeBehaviorNeeds(behavior, requiredCapabilities);
    const grown = loadGrown();
    const grownBricks = [...grown.values()].map(toBrick);
    const registry = [...BRICKS, ...grownBricks];
    const candidates = registry.map((b) => ({ id: b.id, cover: b.provides.filter((c) => need.capabilities.includes(c)), delta: b.grown ? 0.01 : 0.1 }));

    // 贪心招募：每轮由 runExplorationStep 选覆盖空缺最多的未试积木，直到再无正增益候选
    let remaining = [...need.capabilities];
    const picked = [];
    for (let i = 0; i < MAX_ROUNDS && remaining.length; i += 1) {
      const step = runExplorationStep({ q: 0, gaps: remaining, D: 1, candidates, triedIds: picked });
      if (step.status !== 'ACTION_SELECTED') break;
      picked.push(step.recommendedAction.id);
      remaining = step.missingGaps;
    }
    const gaps = [...remaining];
    const order = (id) => (id === 'verified_receipt' ? 1 : 0); // 签章必须在其他积木之后，才能盖住它们的结果
    const recruited = picked.map((id) => registry.find((b) => b.id === id)).sort((a, b) => order(a.id) - order(b.id));
    const ctx = { behavior: str(behavior), context: context && typeof context === 'object' ? context : {}, dataDir, rootDir, capabilities: need.capabilities, prior: [] };
    const recruitedResults = [];
    for (const b of recruited) {
      const r = runBrick(b, ctx);
      recruitedResults.push(r); ctx.prior.push(r);
    }

    const autogrownSkills = [];
    if (gaps.length && allowAutogrow) {
      for (const gap of gaps) autogrownSkills.push(growSkill(gap, recruited.filter((b) => !b.grown).map((b) => b.id), ctx, probeStats));
    }
    const usable = (s) => s.promotion.verdict !== 'REJECTED' && s.verification.ok && (s.persisted || !artifactStore);
    const closed = new Set(autogrownSkills.filter(usable).flatMap((s) => s.covers));
    const remainingGaps = gaps.filter((g) => !closed.has(g));
    const final = runExplorationStep({ q: recruitedResults.some((r) => !r.ok) ? 1 : 0, gaps: remainingGaps, D: remainingGaps.length ? 1 : 0, candidates: [], triedIds: [] });
    const reusedGrownSkills = recruited.filter((b) => b.grown).map((b) => b.id);
    const allOk = recruitedResults.every((r) => r.ok);
    return {
      ok: allOk && remainingGaps.length === 0, behavior: str(behavior), capabilities: need.capabilities, capabilitySource: need.source, domains: need.domains,
      regime: final.regime, V: final.V, gaps, remainingGaps, growDirective: gaps.length ? final.growDirective || null : null,
      recruitedBricks: recruited.map((b) => b.id), recruitedResults, reusedGrownSkills, autogrownSkills,
      receipt: recruitedResults.find((r) => r.brickId === 'verified_receipt')?.output || null,
      thinkingGate, emergedDimensions,
    };
  }

  let coverageCache = null;
  function scanCoreCoverage() {
    if (coverageCache) return coverageCache;
    const coreDir = path.join(rootDir, 'core');
    let mods = [];
    try { mods = fs.readdirSync(coreDir).filter((f) => f.endsWith('.mjs')).sort(); } catch (e) { noteFault('behavior_composer.scan_core', e, null); }
    const sources = [];
    const pushDir = (rel) => {
      let names = [];
      try { names = fs.readdirSync(path.join(rootDir, rel)).filter((f) => f.endsWith('.mjs')); } catch (e) { noteFault(`behavior_composer.scan:${rel}`, e, null); }
      for (const n of names) {
        try { sources.push({ file: `${rel}/${n}`, text: fs.readFileSync(path.join(rootDir, rel, n), 'utf8') }); } catch (e) { noteFault(`behavior_composer.read:${rel}/${n}`, e, null); }
      }
    };
    pushDir('cage-app'); pushDir('tools');
    try { sources.push({ file: 'core/world_facade.mjs', text: fs.readFileSync(path.join(coreDir, 'world_facade.mjs'), 'utf8') }); } catch (e) { noteFault('behavior_composer.read:world_facade', e, null); }
    const orphans = []; const callers = {};
    for (const m of mods) {
      const re = new RegExp(`[/'"]${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`);
      const hit = sources.filter((s) => s.file !== 'core/' + m && re.test(s.text)).map((s) => s.file);
      callers[m] = hit.length;
      if (!hit.length) orphans.push(m);
    }
    coverageCache = { totalCoreModules: mods.length, referencedModules: mods.length - orphans.length, zeroProdCallers: orphans.length, orphans, callers };
    return coverageCache;
  }

  function listSkills() {
    const grown = [...loadGrown().values()];
    return {
      ok: true,
      builtin: BRICKS.map((b) => ({ id: b.id, label: b.label, provides: [...b.provides], module: b.module })),
      grown: grown.map((g) => ({ skillId: g.skillId, covers: g.covers, composedFrom: g.composedFrom, createdAt: g.createdAt, verdict: g.promotion?.verdict || null, artifactId: g.artifactId || null })),
      coreCoverage: scanCoreCoverage(),
    };
  }

  return { composeAndRun, listSkills, decomposeBehaviorNeeds, emergeAndPersist };
}
