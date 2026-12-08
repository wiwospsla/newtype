// tools/forge_specialist.mjs — 一键把外部杂乱经验铸造成“勤恳领域专才”档案（CLI + ESM 导出 forgeSpecialist）。
// 每个 sorry 洞出生即编译 3 路反 AI 垃圾觅食查询（profile.foragingPlan）；战报 atlasSummary 透出 missingWorldTypes。
// 只串联已有核心：epistemic_refinery(血统防火墙) → lean_meta_state(Coercion/WHNF/E-graph/sorry) → living_world_atlas(精化+自转落盘)
// → cognitive_abstraction_flywheel(L1→L2/L3) → self_calibration(盲区) + Lean 低维战术纪律；零 npm 依赖，不吞错，原子写盘。
// CLI: node tools/forge_specialist.mjs --domain <名> --in items.json --out <dataDir> [--repo <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRefineryStore, refineExternalItem, compileForagingQueries } from '../core/epistemic_refinery.mjs';
import { createMetaState, runMetaPipeline } from '../core/lean_meta_state.mjs';
import { createWorldAtlas, elaborateExternalIntoAtlas, tickAtlas, saveWorldAtlas, atlasSnapshot } from '../core/living_world_atlas.mjs';
import { createFlywheelStore, EXPERIENCE_META_TYPES, mountL1Case, runSleepCycle, saveFlywheelStore, flywheelSnapshot, routeModelForExperienceType } from '../core/cognitive_abstraction_flywheel.mjs';
import { buildStereoscopicSelfModel } from '../core/self_calibration.mjs';

/** Lean 低维勤恳工程师战术纪律：照这 5 步干活，未绿绝不交卷 */
export const TACTICAL_DISCIPLINE = Object.freeze([
  'exact? 先查库：动手前先查已有引理/轮子，能复用绝不重造',
  'have/sorry 拆洞：大目标拆成小命题，没证据的先标 sorry，绝不冒充已证实',
  '<;> 改完即测：每改一处立刻跑测试，不攒到最后',
  'calc 步步打点：每一步推理都落一个可核对的证据点（文件原文/实测输出）',
  '未绿绝不交卷：测试没全绿、变异没全杀，就不报“完成”',
]);
const KINDS = new Set(['raw_text', 'error_log', 'repo_artifact', 'chat_turn']);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

export function forgeSpecialist({ domain, rawItems = [], repoDir = null, outDataDir, availableModels = [], now = Date.now() } = {}) {
  const dom = str(domain);
  if (!dom || !str(outDataDir) || !Array.isArray(rawItems)) return { ok: false, error: 'INVALID_FORGE_INPUT' };
  // ① 血统防火墙 + 五查 + 三角验证：ai_generated 无一手背书 => 物理拦截，不进后续任何一层
  const refinery = createRefineryStore(); const passed = []; let blockedDirtyCount = 0;
  for (const it of rawItems.filter(isRec)) {
    const text = str(it.text) || str(it.claim) || str(it.error) || str(it.message);
    const r = refineExternalItem(refinery, { sourceId: str(it.sourceId) || str(it.evidenceRef), sourceRef: str(it.evidenceRef), claim: text, boundary: str(it.boundary), origin: str(it.origin), topicKey: str(it.topicKey), endorsedBy: it.endorsedBy, now });
    if (r.verdict === 'BLOCKED_AI_COLLAPSE') { blockedDirtyCount += 1; continue; }
    passed.push({ kind: KINDS.has(it.kind) ? it.kind : 'raw_text', text, evidenceRef: str(it.evidenceRef), origin: str(it.origin), domain: dom, action: str(it.action), situation: str(it.situation), metaType: it.metaType });
  }
  // ② Lean 元：Coercion 精化 → WHNF/E-graph 等价去重 → 有证据进 scopedExtensions，无证据成 sorry 洞
  const state = createMetaState();
  const meta = runMetaPipeline(state, passed, { scope: dom });
  if (!meta.ok) return { ok: false, error: meta.error };
  const facts = state.scopedExtensions[dom] ?? [];
  // ③ 活世界联邦：有证据的进节点，无证据的占坑 isSorry；tickAtlas 自主运转后原子落盘
  const atlas = createWorldAtlas();
  const claims = [...facts.map((f) => ({ id: f.id, label: f.label, ref: f.evidenceRefs[0], action: f.action, pre: f.pre, post: f.post, constraints: f.constraints, tags: [dom, f.kind] })), ...state.sorryHoles.map((h) => ({ id: h.id, label: h.label }))];
  const el = elaborateExternalIntoAtlas(atlas, dom, claims, { scope: dom });
  if (!el.ok) return { ok: false, error: el.error };
  tickAtlas(atlas, { now });
  saveWorldAtlas(path.join(outDataDir, 'world_atlas.json'), atlas);
  // ④ 升维飞轮：通过核验的案例挂 L1（重复经验按合并次数复现），睡一觉长出 L2/L3，原子落盘
  const fly = createFlywheelStore(); const byId = new Map(passed.map((p) => [p.text, p]));
  for (const f of facts) {
    const src = byId.get(f.text) ?? {};
    const metaType = Object.hasOwn(EXPERIENCE_META_TYPES, src.metaType) ? src.metaType : f.kind === 'error_log' ? 'FormalProof' : undefined;
    for (let i = 0; i < f.count; i += 1) mountL1Case(fly, { domain: dom, situation: src.situation || dom, actionPattern: f.action || `apply:${f.whnf.slice(0, 40)}`, outcome: f.kind === 'error_log' ? 'fail' : 'pass', evidenceRef: f.evidenceRefs[0], metaType });
  }
  runSleepCycle(fly);
  saveFlywheelStore(path.join(outDataDir, 'abstraction_flywheel.json'), fly);
  const flywheelSummary = flywheelSnapshot(fly);
  // ⑤ 自认知盲区 + 补盲动作 + 5 大元类型的模型路由
  const hasTests = repoDir ? ['tests', 'test', 'spec'].some((d) => fs.existsSync(path.join(repoDir, d))) : false;
  const self = buildStereoscopicSelfModel({ availableTools: ['read_file', 'grep_code', 'run_node_test'], hasTests });
  const modelRouting = Object.keys(EXPERIENCE_META_TYPES).map((t) => routeModelForExperienceType(t, { availableModels }));
  // ⑥ 专才档案原子落盘（coder_brief_plugins 与 GET /api/world/lean-meta 只读它）
  const sorryHoles = state.sorryHoles.map((h) => ({ id: h.id, key: h.key, label: h.label, text: h.text, scope: h.scope, isSorry: true }));
  const profile = { version: 1, domain: dom, forgedAt: now, activeScopes: [...state.openScopes], sorryHoles, foragingPlan: sorryHoles.map((h) => ({ holeId: h.id, ...compileForagingQueries(h, { domain: dom }) })).filter((p) => p.ok), tacticalDiscipline: [...TACTICAL_DISCIPLINE], selfModel: { blindSpots: self.blindSpots, acquisitionPlaybook: self.acquisitionPlaybook, briefLine: self.briefLine }, modelRouting, counts: { facts: facts.length, blockedDirtyCount, mergedDuplicates: meta.mergedDuplicates, quarantined: refinery.stats.quarantined } };
  const profilePath = writeJsonAtomic(path.join(outDataDir, 'specialist_profile.json'), profile);
  return { ok: true, domain: dom, blockedDirtyCount, mergedDuplicates: meta.mergedDuplicates, atlasSummary: atlasSnapshot(atlas), flywheelSummary, sorryHoles, tacticalDiscipline: [...TACTICAL_DISCIPLINE], modelRouting, selfModel: profile.selfModel, foragingPlan: profile.foragingPlan, profilePath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
  const inFile = arg('in');
  const rawItems = inFile ? JSON.parse(fs.readFileSync(inFile, 'utf8').replace(/^\uFEFF/, '')) : [];
  const r = forgeSpecialist({ domain: arg('domain'), rawItems, repoDir: arg('repo') ?? null, outDataDir: arg('out') });
  process.stdout.write(`${JSON.stringify(r, null, 1)}\n`);
  if (!r.ok) process.exitCode = 1;
}
