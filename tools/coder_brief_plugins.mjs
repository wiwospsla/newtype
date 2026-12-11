// tools/coder_brief_plugins.mjs — 开场简报的“可拆卸认知器官”：每个器官 = 一条声明式插件，统一 emit INJECT_BRIEF 到 effect_bus，再 drainBriefEffects 一处拼出 brief。
// 零 npm 依赖；插件抛错只让自己那段为空；disabledPlugins 拔掉任意一个，其余照常。读不到的盘/账都只是少一段，不拦任务。
import fs from 'node:fs';
import path from 'node:path';
import { createEffectBus, emitEffects, drainBriefEffects, busAuditReport } from '../core/effect_bus.mjs';
import { persistedTaboos } from '../core/negative_space.mjs';
import { loadAttentionBank, topRelevantAvoidItems, tokenOverlap, lexTokens } from '../core/niche_restructurer.mjs';
import { packWeakModelFeed } from '../core/worked_example_distiller.mjs';
import { buildLogicBrief } from './ingest_to_logic.mjs';
import { loadBeliefStore, snapshotBeliefs } from '../core/belief_digest.mjs';
import { locateOnFiveD } from '../core/five_d_compass.mjs';
import { closureLedgerStatus } from '../core/closure_ledger.mjs';
import { entrenchmentStatus } from '../core/epistemic_entrenchment.mjs';
import { buildRepoMap, locateFeatureSubgraph } from '../core/repo_map.mjs';
import { loadWorldAtlas, readUmweltFromAtlas } from '../core/living_world_atlas.mjs';
import { createMetaState, openScope, runMetaPipeline, abduceFromSmallClue } from '../core/lean_meta_state.mjs';
import { planFromAtlas } from '../core/umwelt_planner.mjs';
import { COGNITIVE_FIBERS } from '../core/cognitive_manifold.mjs';
import { loadExtractorStore, localizeSubject } from '../core/lossless_extractor.mjs';
import { loadConduitNet, propagateLiquidPulse } from '../core/morphable_conduit_net.mjs';
import { resonateUserWithExperiences } from '../core/mediator_governor.mjs';
import { loadFlywheelStore } from '../core/cognitive_abstraction_flywheel.mjs';
import { buildStereoscopicSelfModel } from '../core/self_calibration.mjs';
import { diagnoseUserMisalignment } from '../core/user_alignment_diagnostician.mjs';
import { projectPurposePotential, simulatePathsCounterfactual, compileWinnerToBehaviorTree, derivePathsFromWorld } from '../core/mental_simulator.mjs';
import { noteFault } from '../core/safe_io.mjs';

const list = (v) => (Array.isArray(v) ? v : []);
const safe = (fn) => { try { return fn() || ''; } catch { return ''; } };
/** 思维预演·脑内沙盘：活世界节点 → 目的势面 → 候选路径反事实预演（持久禁忌+死路淘汰）→ 胜出路径编译行为树；只读不写盘，缺盘/任务没点到目的态/无候选路径=空 */
function mentalSimBrief(c) {
  const f = path.join(c.dataDir, 'world_atlas.json'); if (!fs.existsSync(f)) return '';
  const nodes = Object.values(loadWorldAtlas(f).worlds).flatMap((w) => Object.values(w.nodes ?? {})); const task = String(c.task ?? '');
  const goalPosts = [...new Set(nodes.filter((n) => tokenOverlap(`${n.label} ${n.action} ${n.id} ${list(n.post).join(' ')}`, task) >= 1).flatMap((n) => list(n.post)))];
  if (!goalPosts.length) return '';
  const { paths } = derivePathsFromWorld({ worldNodes: nodes, goalPosts }); if (!paths.length) return '';
  const pot = projectPurposePotential({ worldNodes: nodes, goalPosts });
  const sim = simulatePathsCounterfactual({ candidatePaths: paths, tabooPatterns: persistedTaboos(c.dataDir) });
  const bt = compileWinnerToBehaviorTree(sim.winner);
  const dead = sim.prunedReasons.slice(0, 3).map((p) => `${p.id}[${p.verdict}]${p.reason}`).join('；') || '无';
  const win = bt.ok ? `胜出:${sim.winner.id}(风险${sim.winner.predictedRisk},期望${sim.winner.expectedValue})｜行为树:Selector[Sequence(${bt.tree.children[0].steps.map((s) => s.action).join('→')})|${bt.tree.children[1].type === 'Sequence' ? 'fallback序列' : `兜底:${bt.tree.children[1].action}`}]` : '无安全路径(NO_SAFE_PATH)';
  return `[思维预演·脑内沙盘] ${win}｜视界内可执行:${pot.frontier.slice(0, 3).join(',') || '无'}｜未照到R:${pot.residualR.slice(0, 3).join(',') || '无'}｜淘汰死路:${dead}`;
}
const BRIEF_MAX_CHARS = 6000;
const MANIFOLD_TASK_RE = /空间|物理|几何|造桥|桥梁|布局|审美|数值|优化|承重|荷载|spatial|geometr|bridge|layout|aesthetic|physics|numeric/i;

/** 世界模型·工作区真实地图：scene_world.json 精简顶层（<=300 字）+ 工作区根目录真实文件名（<=25）+ 顶层子目录；任何一步读不到都只是少一段 */
export function buildWorkspaceMapLine(workspace, dataDir) {
  const parts = [];
  try {
    const sw = JSON.parse(fs.readFileSync(path.join(dataDir, 'scene_world.json'), 'utf8'));
    const nodes = Array.isArray(sw?.nodes) ? sw.nodes : Object.values(sw?.nodes && typeof sw.nodes === 'object' ? sw.nodes : {});
    const brief = nodes.slice(0, 8).map((n) => { const refs = list(n?.rawRefs).slice(0, 2).join('|'); return `${n?.id ?? n?.name ?? n?.label ?? '?'}${refs ? `→${refs}` : ''}`; }).join('；');
    const s = brief || Object.keys(sw || {}).slice(0, 8).join(',');
    if (s) parts.push(`场景图:${s}`.slice(0, 300));
  } catch (e) { noteFault('coder_brief_plugins.1', e, null); /* 没画过图就没有这一段 */ }
  try {
    const ents = fs.readdirSync(workspace, { withFileTypes: true }).filter((e) => e.name !== 'node_modules' && e.name !== '.git');
    const files = ents.filter((e) => e.isFile()).map((e) => e.name).slice(0, 25);
    const dirs = ents.filter((e) => e.isDirectory()).map((e) => `${e.name}/`).slice(0, 15);
    parts.push(`根目录文件(${files.length}):${files.join(',') || '无'}｜顶层子目录:${dirs.join(',') || '无'}（路径以此为准，别猜文件在 tests/ 还是根目录）`);
  } catch (e) { noteFault('coder_brief_plugins.2', e, null); /* 工作区读不了就不给地图 */ }
  return parts.length ? `[世界模型·工作区真实地图] ${parts.join('｜')}` : '';
}
/** 五维定位罗盘：象限 + 五维向量 + 最高价值下一步探针（没有缺口探针就直奔目标）；算不出来返回 null */
export function locateCompass({ task, toolIds = [], missingCaps = [], facts = [] } = {}) {
  try { const r = locateOnFiveD({ eventText: String(task ?? '').slice(0, 400), knownFacts: facts, missingSlots: missingCaps, availableTools: toolIds }); return r?.ok ? r : null; } catch { return null; }
}
const compassLine = (r) => `[五维定位罗盘] 象限=${r.quadrant}｜P=${r.vector.P} C=${r.vector.C} O=${r.vector.O} L=${r.vector.L}｜${r.highestVoIProbe?.epistemicProbe ? `最高价值下一步探针：${r.highestVoIProbe.epistemicProbe}` : '无缺口探针，直奔目标：先 read_file 定位相关文件再改'}${r.warnings?.length ? `｜${r.warnings[0]}` : ''}`;

/** 零提示大仓开天眼：真实路由（按文件分组）+ 业务死零件 + 任务定位到的前后端候选文件，最后附硬铁律；全部来自 buildRepoMap/locateFeatureSubgraph 的真实结果，空仓返回空串 */
export function buildZeroHintLines(map, loc) {
  const lines = [];
  const byFile = new Map();
  for (const r of list(map?.routes)) { if (!r?.file || !r?.route) continue; const a = byFile.get(r.file) ?? []; if (!a.includes(r.route)) a.push(r.route); byFile.set(r.file, a); }
  if (byFile.size) lines.push(`[真实路由入口] ${[...byFile.entries()].slice(0, 8).map(([f, rs]) => `${f}: ${rs.slice(0, 6).join(', ')}${rs.length > 6 ? '...' : ''}`).join('；')}`);
  const orphans = list(map?.orphans).slice(0, 6);
  if (orphans.length) lines.push(`[业务死零件·没人 import/require] ${orphans.join(', ')}`);
  const seeds = list(loc?.seeds); const matched = list(loc?.matchedFiles).slice(0, 8);
  if (seeds.length) lines.push(`[任务定位·前后端候选文件] 种子: ${seeds.join(', ')}｜子图: ${matched.join(', ')}`);
  if (!lines.length) return '';
  lines.push('[零提示铁律] 优先直接修改上述真实路由入口与前端页面文件，严禁新建未 import/require 进主入口的平行孤儿路由或服务文件！');
  return lines.join('\n');
}

/** 声明式插件表：id（拔插用）/ section（注入段名）/ priority（降序=简报里的先后）/ build(ctx)→字符串（空串=本次没话说）。ctx.s 是插件间共享的小黑板。 */
/** 磁盘上真实存在的测试文件（tests/test/spec/__tests__ 下最多 3 层）：repoMap 被 maxFiles 截断或不含测试目录时，给统御官查证用，只读 */
const diskTestFiles = (ws) => {
  const out = []; if (!ws) return out;
  const walk = (abs, rel, depth) => { for (const e of fs.readdirSync(abs, { withFileTypes: true })) { const r = `${rel}/${e.name}`; if (e.isDirectory() && depth < 3) walk(path.join(abs, e.name), r, depth + 1); else if (e.isFile()) out.push(r); } };
  for (const d of ['tests', 'test', 'spec', '__tests__']) { const abs = path.join(ws, d); if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) walk(abs, d, 0); }
  return out;
};
export const BRIEF_PLUGINS = Object.freeze([
  { id: 'focus_window', section: '工程师聚焦窗', priority: 100, build: (c) => c.brief0 },
  { id: 'workspace_map', section: '世界模型·地图', priority: 95, build: (c) => (c.s.mapLine = buildWorkspaceMapLine(c.workspace, c.dataDir)) },
  // 结构依赖图：工作区 .mjs/.js 文件数在 [2,60] 才注入精简版（<=900 字）；太少没必要、太多会撑爆开场
  { id: 'repo_map', section: '结构依赖图·RepoMap', priority: 90, build: (c) => { const m = buildRepoMap(c.workspace, { maxFiles: 60, maxChars: 900 }); const l = locateFeatureSubgraph(m, c.task); c.s.repoMap = m; c.s.located = l; if (!(m.totalFound >= 2)) return ''; const zero = buildZeroHintLines(m, l); const ext = l.seeds.length ? `\n[外部立体定位] 命中: ${l.matchedFiles.join(',')} | 爆炸半径(importedBy): ${l.blastRadius.join(',') || '无'} | 隐性共改: ${l.coChangeWarnings.map((p) => p.pair).join(';') || '无'}` : ''; return `[结构依赖图·RepoMap]\n${m.promptText}${ext}${zero ? `\n${zero}` : ''}`; } },
  { id: 'five_d_compass', section: '五维定位罗盘', priority: 85, build: (c) => { c.s.compass = locateCompass({ task: c.task, toolIds: list(c.toolForm?.toolIds), missingCaps: list(c.toolForm?.missingCaps), facts: c.s.mapLine ? ['工作区地图已列出'] : [] }); return c.s.compass ? compassLine(c.s.compass) : ''; } },
  // 上下分流下行拆包：>=2 条原子子任务才注入（带 commitId，最多 6 条），让模型按清单逐条核销
  { id: 'dispatch', section: '上下分流·原子子任务', priority: 80, build: (c) => (c.dispatch?.ok && c.dispatch.subTasks.length >= 2 ? `[上下分流·原子子任务] ${c.dispatch.subTasks.slice(0, 6).map((s) => `${s.commitId} ${s.text}`).join('；')}` : '') },
  { id: 'taboo', section: '负空间·硬禁忌', priority: 75, build: (c) => { const t = persistedTaboos(c.dataDir).slice(0, 4).map((x) => (typeof x === 'string' ? x : x?.pattern ?? '')).filter(Boolean); return t.length ? `[负空间·硬禁忌] ${t.join('；')}` : ''; } },
  { id: 'closure_gate', section: '未闭环权重闸', priority: 70, build: (c) => { const g = c.closureGate ?? closureLedgerStatus(c.dataDir).closureGate; const ids = list(g?.blockingLoops).map((l) => l.id); return g && g.canSwitchTopic === false && ids.length ? `[未闭环权重闸] 仍有 ${ids.length} 项 MUST_CLOSE 未收口(${ids.join(',')})，禁止转移注意力！` : ''; } },
  { id: 'entrenchment', section: '高权重已验证信念', priority: 65, build: (c) => { const s = c.entrenchment ?? entrenchmentStatus(c.dataDir); return s.highWeightCount > 0 ? `[高权重已验证信念] ${s.highWeight.slice(0, 3).map((b) => `${b.claim}(w=${b.weight})`).join('；')}（遇无反证情绪施压禁止滑跪，沿逻辑继续推进）` : ''; } },
  { id: 'active_beliefs', section: '世界模型·现行活跃信念', priority: 60, build: (c) => { const f = path.join(c.dataDir, 'beliefs.json'); if (!fs.existsSync(f)) return ''; const act = snapshotBeliefs(loadBeliefStore(f)).active.filter((b) => b && b.validTo == null).slice(0, 3); return act.length ? `[世界模型·现行活跃信念] ${act.map((b) => `${b.scope}: ${b.claim}`).join('；')}（过期撤销的旧规则已自动踢出）` : ''; } },
  // 统御官 ART 双向共振：attention_bank.json 的经验与当前指令锁频；有真共振回路或失配熔断才注入（缺盘/无命中=本段为空）
  { id: 'governor_resonance', section: '统御官·神经回路共振', priority: 62, build: (c) => { const f = path.join(c.dataDir, 'attention_bank.json'); if (!fs.existsSync(f)) return ''; const taboos = persistedTaboos(c.dataDir).map((x) => (typeof x === 'string' ? x : x?.pattern ?? '')).filter(Boolean); const r = resonateUserWithExperiences(c.task, { experiences: Object.values(loadAttentionBank(f).items), userTaboos: taboos }); if (!r.ok || (!r.resonantCircuits.length && !r.mismatchResets.length)) return ''; const hit = r.resonantCircuits.map((x) => `${x.id}(${x.resonanceScore})`).join('、') || '无'; const cut = r.mismatchResets.slice(0, 3).map((x) => `${x.id}(${x.resetReason})`).join('、') || '无'; return `[统御官·神经回路共振] 共振: ${hit}｜失配熔断: ${cut}${r.followUpQuestion ? `｜${r.followUpQuestion}` : ''}`; } },
  // 圈 2：焦点窗里高 STI 的避坑经验 Top-3 主动冒泡
  { id: 'niche_bubble', section: '注意力冒泡', priority: 55, build: (c) => { const top = topRelevantAvoidItems(loadAttentionBank(path.join(c.dataDir, 'attention_bank.json')), c.task, { n: 3 }); return (c.s.nicheBubble = top.length ? `[注意力冒泡·避坑 Top${top.length}] ${top.map((i) => `${i.id}(sti=${i.sti}) ${i.text || ''}`.trim()).join('；')}` : ''); } },
  // 活世界联邦：按当前任务态从 world_atlas.json 读出专属使用世界（只读；缺盘/无命中=本段为空）
  { id: 'living_world_umwelt', section: '活世界联邦·使用世界', priority: 52, build: (c) => { const f = path.join(c.dataDir, 'world_atlas.json'); if (!fs.existsSync(f)) return ''; const r = readUmweltFromAtlas(loadWorldAtlas(f), { intent: c.task, maxItems: 3 }); const seg = [...r.affordances.map((a) => `可用:${a.label}→${a.action || a.post.join('/')}(可靠${a.reliability})`), ...r.emergentHints.map((h) => `待验证跨界:${h.label}`), ...r.epistemicGaps.map((g) => `盲区先验证:${g.label}`)]; return seg.length ? `[活世界联邦·当前态使用世界] ${seg.join('；')}` : ''; } },
  // 思维中间层：活世界节点 → 目的势面裁剪 → 脑内反事实预演（持久禁忌淘汰死路）→ 胜出路径编译行为树，经 effect_bus 注入（缺盘/任务没点到目的态/无候选路径=本段为空；只读不写盘）
  { id: 'mental_simulator', section: '思维预演·脑内沙盘', priority: 52, build: (c) => mentalSimBrief(c) },
  // Lean 元状态：任务文本逐行当 chat_turn 精化 + WHNF/E-graph 归并，措辞不同的等价要求合成一条再注入（无重复=本段为空；纯内存不写盘）
  { id: 'lean_meta_equiv', section: 'Lean元·等价要求归并', priority: 49, build: (c) => { const lines = String(c.task ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 60); if (lines.length < 2) return ''; const st = createMetaState(); const r = runMetaPipeline(st, lines.map((text, i) => ({ kind: 'chat_turn', text, turnId: `task:${i + 1}` })), { scope: 'task' }); if (!r.ok || r.mergedDuplicates < 1) return ''; const dup = Object.values(st.egraph.classes).filter((k) => k.count > 1).slice(0, 3); return `[Lean元·等价要求归并] 任务里有 ${r.mergedDuplicates} 条重复表述已合并：${dup.map((k) => `「${k.canonical.text.slice(0, 40)}」×${k.count}`).join('；')}`; } },
  // Lean 元·态认知：dataDir/specialist_profile.json 存在才注入已激活作用域 + sorry 待求证洞，并用任务文本跑一次见微知著溯因（只读不写盘；缺盘/坏盘/无内容=本段为空）
  { id: 'lean_meta_state', section: 'Lean元·态认知', priority: 59, build: (c) => { const f = path.join(c.dataDir, 'specialist_profile.json'); if (!fs.existsSync(f)) return ''; let p; try { p = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e instanceof SyntaxError) return ''; throw e; } const st = createMetaState(); for (const s of list(p?.activeScopes)) openScope(st, s); st.sorryHoles = list(p?.sorryHoles).filter((h) => h && typeof h === 'object'); const ab = abduceFromSmallClue(st, { clue: String(c.task ?? '').split(/\r?\n/)[0].slice(0, 200), domain: p?.domain || 'general' }); const holes = st.sorryHoles.slice(0, 3).map((h) => `sorry:${String(h.label || h.text || h.key).slice(0, 40)}`); return st.openScopes.length || holes.length ? `[Lean元·态认知] 领域=${p?.domain || 'general'}｜已激活作用域:${st.openScopes.join(',') || '无'}｜待求证洞:${holes.join('；') || '无'}${ab.ok ? `｜溯因猜想(未证实):${ab.conjectures[0].hypothesis.slice(0, 50)}｜探针:${ab.conjectures[0].lowCostProbe.slice(0, 40)}` : ''}` : ''; } },
  // 规划层·找办法：world_atlas.json 有节点且任务里点到了某个目的态，才逆向拼链并经 effect_bus 注入（缺盘/无目标=本段为空）
  { id: 'umwelt_planner', section: '规划层·找办法', priority: 51, build: (c) => { const f = path.join(c.dataDir, 'world_atlas.json'); if (!fs.existsSync(f)) return ''; const p = planFromAtlas(loadWorldAtlas(f), { intent: c.task }); return p.ok && !p.idle && p.humanSummary ? `[规划层·找办法] ${p.humanSummary}` : ''; } },
  // 无损自定位：dataDir/lossless_lessons.json 里有与当前任务重合的真实失败教训，或主体正站在 KNOWN_TRAP 上才注入（缺盘/无命中=本段为空）
  { id: 'lossless_self_localize', section: '无损自定位', priority: 56, build: (c) => { const f = path.join(c.dataDir, 'lossless_lessons.json'); if (!fs.existsSync(f)) return ''; const r = localizeSubject(loadExtractorStore(f), { goal: String(c.task ?? '').slice(0, 600) }); return r.matchedLessons.length || r.zone === 'KNOWN_TRAP' ? `[无损自定位] ${r.zone}｜${r.selfPositionPlain}｜${r.matchedLessons.slice(0, 2).map((m) => `${m.id} 死因:${m.rootCause || m.lesson}`.slice(0, 180)).join('；')}${r.nextExpandSpans.length ? `｜可展开原文 span:${r.nextExpandSpans.slice(0, 3).join(',')}` : ''}` : ''; } },
  // 神经传导网：dataDir/conduit_net.json 有管道才用任务词命中的节点做种子跑一次只读脉冲，高激活节点与卷曲警示经 effect_bus 注入（缺盘/无管道/无命中=本段为空）
  { id: 'conduit_net_pulse', section: '神经传导网', priority: 54, build: (c) => { const f = path.join(c.dataDir, 'conduit_net.json'); if (!fs.existsSync(f)) return ''; const net = loadConduitNet(f); if (!Object.keys(net.pipes).length) return ''; const task = String(c.task ?? ''); const seeds = {}; for (const id of [...Object.keys(net.nodes), ...Object.values(net.folded).flatMap((g) => Object.keys(g.nodes))]) { if (id.length > 1) { const ov = tokenOverlap(id, task); if (ov >= 1) seeds[id] = 0.5 + 0.5 * Math.min(1, ov / lexTokens(id).size); } } const r = propagateLiquidPulse(net, { seeds }); const top = r.topActivated.filter((t) => !(t.id in seeds)).slice(0, 4); return top.length || r.curledAlerts.length ? `[神经传导网] 高激活:${top.map((t) => `${t.id}(${t.activation > 0 ? '兴奋' : '抑制'}${t.activation.toFixed(2)})`).join('、') || '无'}${r.curledAlerts.length ? `｜卷曲警示:${r.curledAlerts.slice(0, 2).map((a) => `${a.pipeId}${a.bridgeHint ? `→${a.bridgeHint}` : ''}`).join('；')}` : ''}` : ''; } },
  // 认知升维飞轮：dataDir/abstraction_flywheel.json 里有与任务词重合的 L2 原语 / L3 分叉原理才注入（缺盘/坏盘/无命中=本段为空）
  { id: 'cognitive_flywheel', section: '认知升维飞轮', priority: 57, build: (c) => { const f = path.join(c.dataDir, 'abstraction_flywheel.json'); if (!fs.existsSync(f)) return ''; const s = loadFlywheelStore(f); const task = String(c.task ?? ''); const l2 = Object.values(s.l2Primitives).filter((p) => tokenOverlap(`${p.domain} ${p.actionPattern}`, task) >= 1).sort((a, b) => b.efficiency - a.efficiency).slice(0, 2); const l3 = Object.values(s.l3Principles).filter((p) => tokenOverlap(`${p.domain} ${p.situation}`, task) >= 1).slice(0, 2); return l2.length || l3.length ? `[认知升维飞轮] ${[...l2.map((p) => `L2套路:${p.actionPattern}(效率${p.efficiency},变参:${p.paramsSchema.join('/') || '无'})`), ...l3.map((p) => `L3原理:${p.rule}`)].join('；').slice(0, 500)}` : ''; } },
  // 6 维认知纤维丛：任务涉及空间/物理/几何/造桥/布局/审美/数值优化时提醒“不能只用一维逻辑嘴猜”
  { id: 'cognitive_manifold', section: '多维认知纤维', priority: 53, build: (c) => (MANIFOLD_TASK_RE.test(String(c.task ?? '')) ? `[多维认知纤维] 本任务涉空间/物理/数值/审美，不能只靠逻辑一维嘴猜：必须同步校验 ${COGNITIVE_FIBERS.filter((f) => f !== 'logic' && f !== 'subjective').join(' / ')} 四条独立纤维（各自给证据，不折总分）；任一维冲突须上抛，禁止平均掩盖（可调 MCP cognitive_manifold_check）` : '') },
  { id: 'worked_example', section: '3行可抄例', priority: 50, build: (c) => { const f = packWeakModelFeed(c.bankAvoid, { contextKey: 'caged_coder', maxItems: 3 }); return f.count ? `[3行可抄例]\n${f.promptText}` : ''; } },
  { id: 'logic_brief', section: '显性逻辑护栏·导入', priority: 45, build: (c) => { const b = buildLogicBrief(c.dataDir, c.task, { max: 3 }); return b.lines.length ? `[显性逻辑护栏·导入] ${b.lines.join('；')}` : ''; } },
  // 自认知：原有校准行 + 立体自认知（能获什么/盲什么/怎么补盲）；工具清单取自最小工具形态，hasTests 看工作区真实有无 tests/test/spec 目录
  { id: 'calibration', section: '自认知校准', priority: 40, build: (c) => { const k = c.calibration; const base = k?.capsApplied?.length ? `[自认知校准] 嘴上 ${k.verbalConfidence} → 实际 ${k.calibrated}｜${k.controlAction}｜${k.capsApplied.join(',')}` : c.calibLine; const hasTests = c.workspace ? ['tests', 'test', 'spec'].some((d) => fs.existsSync(path.join(c.workspace, d))) : true; const m = buildStereoscopicSelfModel({ availableTools: list(c.availableTools).length ? list(c.availableTools) : list(c.toolForm?.toolIds), hasTests, verbalConfidence: k?.verbalConfidence ?? 0.85 }); c.s.selfModel = m; return [base, m.briefLine].filter(Boolean).join('\n'); } },
  // 统御官反向诊断：复用 repo_map 的图谱/子图 + calibration 的立体自认知 + 持久红线/高权重信念，反查用户这句指令哪里错位；对齐=本段为空（须排在 repo_map 与 calibration 之后）
  { id: 'user_alignment_diag', section: '统御官·反向诊断', priority: 64, build: (c) => { const r = diagnoseUserMisalignment({ rawCommand: c.task, repoMap: c.s.repoMap ? { ...c.s.repoMap, testFiles: [...list(c.s.repoMap.testFiles), ...diskTestFiles(c.workspace)] } : c.s.repoMap, locatedSubgraph: c.s.located, selfModel: c.s.selfModel, userTaboos: persistedTaboos(c.dataDir), entrenchedBeliefs: (c.entrenchment ?? entrenchmentStatus(c.dataDir)).highWeight }); return r.ok && !r.aligned ? `[统御官·反向诊断] ${r.verdict}｜${r.findings.map((f) => `${f.kind}:${f.claim}（${f.evidence[0]}）`).join('；')}｜请拍板：${r.highVoIQuestion}` : ''; } },
  { id: 'boundary', section: '边界自检', priority: 35, build: (c) => `[边界自检] ${c.boundaryCheck.action}/${c.boundaryCheck.reason}${c.boundaryCheck.missingCapabilities ? ` 缺:${c.boundaryCheck.missingCapabilities.join(',')}` : ''}` },
  { id: 'tool_form', section: '最小工具形态', priority: 30, build: (c) => { const t = c.toolForm; return `[最小工具形态] ${t.toolIds.join(',') || '无'}｜Mode:${t.modes.join(',') || '无'}｜裁剪 ${t.pruned.selected}/${t.pruned.registry}${t.missingCaps.length ? `｜缺能力:${t.missingCaps.join(',')}` : ''}`; } },
]);

/** 开场简报总装：每个插件 emit 一条 INJECT_BRIEF（没话说就 noOp），drainBriefEffects 统一拼出 brief。disabledPlugins 可放在第一参或第二参里。 */
export function assembleBriefViaEffectBus({ workspace, dataDir, task, brief0 = '', toolForm, boundaryCheck, calibration, calibLine = '', dispatch, closureGate, entrenchment, availableTools, disabledPlugins } = {}, opts = {}) {
  const off = new Set([...list(disabledPlugins), ...list(opts?.disabledPlugins)]);
  const bankAvoid = safe(() => Object.values(loadAttentionBank(path.join(dataDir, 'attention_bank.json')).items).filter((i) => i?.kind === 'avoid')) || [];
  const ctx = { workspace, dataDir, task, brief0, toolForm, boundaryCheck, calibration, calibLine, dispatch, closureGate, entrenchment, availableTools, bankAvoid, s: {} };
  const bus = createEffectBus();
  for (const p of BRIEF_PLUGINS) {
    if (off.has(p.id)) continue;
    const raw = String(safe(() => p.build(ctx)));
    emitEffects(bus, p.id, raw.trim() ? { effects: [{ kind: 'INJECT_BRIEF', section: p.section, text: raw, priority: p.priority }] } : { noOp: true });
  }
  const d = drainBriefEffects(bus, { maxChars: BRIEF_MAX_CHARS });
  const c = ctx.s.compass;
  return { brief: d.text, injectedBriefSections: d.sections, bankAvoid, nicheBubble: ctx.s.nicheBubble || '', compassInfo: c ? { quadrant: c.quadrant, vector: c.vector } : null, busAudit: { ...busAuditReport(bus), droppedCount: d.droppedCount } };
}
