// cage-app/admin_api.mjs — 世界体检与只读视图端点（无需写口令）：把 core/ 里的模块真正接进网关运行期入口
// GET /api/world/health      实时跑 checkArchitectureHealth，返回 { ok, reverseDeps, orphans, fakeWired }
// GET /api/world/engineer    工程师个体只读快照：自我模型 / 工作记忆 / 聚焦指令 / 下一个空闲探索提案
// GET /api/world/stripper    纯算力剥皮核：6 个算子 id + 一条示例分流（有报错+有代码）
// GET /api/world/modes       多 Mode 正交叠加（?ids=builder,qa&ui=1；builder 自动叠 qa+cicd，ui=1 叠 sim_user）
// GET /api/world/beliefs     双时态 ATMS 信念库只读视图（契约 + active/history/隔离计数）
// GET /api/world/scene-self  场景世界模型自我观察报告（悬空毯口 / 无证据节点 / 视点覆盖率）
// GET /api/world/flows       三流闭环（ECAN 注意力冒泡 / OpenUSD 临时层思维 / SOAR chunking）契约 + 内存实跑演示（不写盘）
// GET /api/world/compile-view 读时四元组五维 Pareto 编译（?purpose=fix&perspective=experience&scale=L2&budgetI=0.7；盘上有 state_ledger.json 就读真实账 source:production，否则内存演示账 source:empty；不写盘）
// GET /api/world/translate   认知水位翻译 L0..L3（?level=L0&text=含糊话 → 附 counterfactualConfirm 反例确认问句；不写盘）
// GET /api/world/self-diagnosis  圈 4：读 decisions.jsonl / dead_letters.jsonl / engineer_self.json 跑 diagnoseThorns + evaluateAbstention（?domain=&confirmC=&caps=a,b；不写盘）
// GET /api/world/global-map  圈 3：当前工程 C4 系统上下文坐标 + 依赖完备工具形态发现（?caps=a,b；不写盘）
// GET /api/world/niche       圈 2：data/attention_bank.json 焦点窗活跃避坑项 + 冷归档计数 + 生态位健康度（不写盘）
// GET /api/world/governor-brief 双向统御翻译官：四圈快照防漏汇报（?level=L1&conclusionsFirst=1&hideJargon=1&maxItems=20；带 &cmd=指令&taboos=a,b 同时返回意图拆包 + 承诺对账单；不写盘）
// GET /api/world/compass     五维定位罗盘 + What-If 推演（?event=&missing=a,!b&facts=&tools=&actions=&budgetI=0.6；自动带入 negative_space.json 雷区；不写盘）
// GET /api/world/hub-state   认知调度中枢契约 + 神经电流/偏差Δ/3T 并行仲裁自检快照（不写盘）
// GET /api/world/microkernel 微内核黑板契约 + 机会主义调度演示 + 5 流能力走势快照（不写盘）
// GET /api/world/vsm         VSM 5 通道双向纵流核契约 + 5 通道样例自检快照（不写盘）
// GET /api/world/calibration 自认知外部校准核：校准契约 + 嘴吹/缺环境/有据样例 + engineer_self.json 各领域置信度快照（不写盘）
// GET /api/world/cage-morph  可变形笼子：按信号算当前形态与被堵能力，多形态叠加（?envReady=0&conf=0.3&unobserved=1&collapsed=1&cliche=1&highPriv=1&escape=1&fakeGreen=1&omitted=2&testFailed=1&leak=1；纯内存，不写盘）
// GET /api/world/zoom        5 级标准变焦视图（?level=1..5&focus=）
// GET /api/world/projection  Easy/Hard 声明式投影（?mode=easy|hard），数据来自真实体检结果
// GET /api/user-links        用户层 + 链接表只读视图，附体检预览（apply:false，一个字节都不落盘）
// GET /api/handoff           新接手 1 秒看懂的交接包文本（读禁忌/规则/经验/黑板）
// GET /api/seal/audit        verified 签章伪造样本压力门（30 条样本在临时目录里跑，不碰 dataDir）
// GET /api/sheaf/glue        对已记录的局部截面做胶合检查（?scope=a,b；冲突上抛不平均）
// 全部只读：不往 dataDir 写任何文件（facade 只在首次请求时才懒创建）。由 cage-app/proxy.mjs 静态 import 并挂到 handle()。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorldFacade } from '../core/world_facade.mjs';
import { createDesiredBlueprint, reconcileActualToDesired, evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { readUserLayer, auditAndDecayLinks } from '../core/user_links.mjs';
import { createCellComplex, addPoint, addLine, addFace, computeTopologicalInvariants, condenseFaceLossless } from '../core/topological_cell_complex.mjs';
import { buildHandoff } from '../core/handoff.mjs';
import { auditSealForgery } from '../core/verified_seal.mjs';
import { checkGlue, querySectionsByScope } from '../core/sheaf_glue.mjs';
import { translateForLevel, buildCounterfactualConfirm, payloadFromHealth } from '../core/epistemic_translator.mjs';
import { diagnoseThorns, evaluateAbstention } from '../core/vigil_self_heal.mjs';
import { discoverToolForm, buildC4ContextMap } from '../core/global_discovery.mjs';
import { loadAttentionBank, focusWindow, nicheHealth } from '../core/niche_restructurer.mjs';
import { translateUtteranceToContract } from '../core/cognitive_exoskeleton.mjs';
import { synthesizeUpstreamReport, dispatchDownstreamCommand, sourceFromHealth } from '../core/mediator_governor.mjs';
import { persistedTaboos, readNegativeSpace } from '../core/negative_space.mjs';
import { buildCompass } from '../core/five_d_compass.mjs';
import { HUB_CONTRACT, hubSelfCheck } from '../core/cognitive_hub.mjs';
import { MICROKERNEL_CONTRACT, microkernelSelfCheck } from '../core/microkernel_board.mjs';
import { VSM_CONTRACT, vsmSelfCheck } from '../core/vsm_channels.mjs';
import { CALIBRATION_CONTRACT, calibrateSelfConfidence, snapshotFromSelfModel, runDualModeCalibration, buildStereoscopicSelfModel } from '../core/self_calibration.mjs';
import { packWeakModelFeed } from '../core/worked_example_distiller.mjs';
import { LOGIC_CONTRACT, redescribeChainsToLogic, locateStateByLogic, projectLogicToSubject } from '../core/logic_redescription.mjs';
import { CREATIVE_CONTRACT, breakFixationCK, recruitByExaptation, updateSteppingStoneGrid, evaluateCreativeBridge, promoteBridgeToNewAxis, buildCoCreativeProposal } from '../core/creative_bridge.mjs';
import { SHIFT_CONTRACT, loadShiftBoard, summarizeShiftBoard } from '../core/shift_board.mjs';
import { delSelfCheck } from '../core/multi_subject_del.mjs';
import { idleSelfCheck, reconcilePredictionsWithReceipts } from '../core/idle_worker.mjs';
import { createWorldAtlas, loadWorldAtlas, atlasSnapshot, readUmweltFromAtlas } from '../core/living_world_atlas.mjs';
import { planFromAtlas } from '../core/umwelt_planner.mjs';
import { MORPH_CONTRACT, createMorphPolicy, evaluateCageMorph, signalsFromQuery, morphSelfCheck } from '../core/adaptive_morph_cage.mjs';
import { readExplicitLogic } from '../tools/ingest_to_logic.mjs';
import { getUploadStatus } from '../core/user_data_upload.mjs';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { closureLedgerStatus } from '../core/closure_ledger.mjs';
import { entrenchmentStatus } from '../core/epistemic_entrenchment.mjs';
import { selfLoopStatus } from '../tools/self_evolving_loop.mjs';
import { loadEvolutionArchive, evolutionArchiveSnapshot } from '../core/self_evolution_archive.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { locateFeatureSubgraph } from '../core/repo_map.mjs';
import { computeMomentumRide, evaluateOptionPromotion, stepTriadCayley, createOakSubject, spawnRewardRespectingSubtasks } from '../core/oak_triad_subject.mjs';
import { diagnoseUserMisalignment } from '../core/user_alignment_diagnostician.mjs';
import { projectPurposePotential, proposeCoordinateJump, simulatePathsCounterfactual, compileWinnerToBehaviorTree, derivePathsFromWorld } from '../core/mental_simulator.mjs';
import { EFFECT_KINDS, createEffectBus, emitEffects, drainStepEffects, busAuditReport } from '../core/effect_bus.mjs';
import { COGNITIVE_FIBERS, manifoldSelfCheck } from '../core/cognitive_manifold.mjs';
import { loadRefineryStore, refinerySnapshot } from '../core/epistemic_refinery.mjs';
import { TRANSPARENCY_MODES, normalizeWHNF, abduceFromSmallClue, createMetaState, openScope } from '../core/lean_meta_state.mjs';
import { loadExtractorStore, extractorSnapshot, localizeSubject } from '../core/lossless_extractor.mjs';
import { loadConduitNet, conduitNetSnapshot, renormalizeMultiScaleConduit, createConduitNet, connectPipe, relaxContractiveField, projectOrthogonalEnergy } from '../core/morphable_conduit_net.mjs';
import { createFieldBridge, evaluateStereoWorldAnchor, computeIntersectionProximity } from '../core/field_to_chain_bridge.mjs';
import { loadFlywheelStore, flywheelSnapshot } from '../core/cognitive_abstraction_flywheel.mjs';
import { DEFAULT_MOUTH_STYLE, buildFreeMouthPrompt } from '../tools/rescue_chat_codebase.mjs';
import { findConclusionProvenance } from './ace_playbook.mjs';
import { getSharedPhysicsWorld, createPhysicsWorld, upsertWorldEntity, linkWorldEdge, observeMembranePut, applyEquilibriumProp, hdcEncode, hdcBind, hdcUnbind, hdcDistance, compressWorldSeed } from '../core/unified_physics_world.mjs';
import { noteFault } from '../core/safe_io.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 统一物理世界只读演示（纯内存不写盘）：香蕉/工程双实体多膜观测联动 + HDC 可逆解绑校验 + 平衡传播更新 + 浓缩种子 */
function buildUnifiedPhysicsDemo() {
  const w = createPhysicsWorld({ id: 'api-demo', selfLocation: 'api-demo', humanGoal: 'peel banana', capabilities: ['peel', 'edit'] });
  upsertWorldEntity(w, { id: 'banana', kind: 'fruit', affordances: ['peel', 'eat'], reqRef: 'demo', membranes: { vision: [1, 1, 0, 0], taste: [0, 1, 0, 0], mechanics: [1, 0, 1, 0] } });
  upsertWorldEntity(w, { id: 'engineering', kind: 'project', affordances: ['edit', 'deploy'], reqRef: 'demo' });
  linkWorldEdge(w, { from: 'banana', to: 'engineering', w: 0.5 });
  const observed = observeMembranePut(w, { entityId: 'banana', membrane: 'vision', observed: 0.9, indepEvidenceCount: 2, verifiedLockCount: 1 });
  const a = hdcEncode('banana'); const b = hdcEncode('vision');
  const hdc = { bits: 256, bindUnbindDistance: hdcDistance(hdcUnbind(hdcBind(a, b), b), a), unrelatedDistance: hdcDistance(a, b) };
  const equilibrium = applyEquilibriumProp(w, { freeStates: { banana: 0.5, engineering: 0.5 }, nudgedStates: { banana: 1, engineering: 1 }, eta: 0.2 });
  const sw = getSharedPhysicsWorld('default', { selfLocation: 'api-demo', capabilities: ['peel', 'edit'] }); // 与 coder 微内核 / 网关同一个活世界：只读快照，不在 GET 里改它
  const shared = { id: sw.id, version: sw.version, entityCount: sw.entities.size, edgeCount: sw.edges.length, blindHoleCount: sw.blindHoles.length, entities: [...sw.entities.values()].map((e) => ({ id: e.id, kind: e.kind, mass: e.mass, observed: e.observed })), blueprint: sw.entities.has('blueprint') ? compressWorldSeed(sw, { focusEntityId: 'blueprint' }) : null };
  return { readOnly: true, observed, hdc, equilibrium, seed: compressWorldSeed(w, { focusEntityId: 'banana' }), shared };
}
const JSON_H = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const send = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { ...JSON_H, 'content-length': Buffer.byteLength(s) }); res.end(s); };
const ROUTES = new Set(['/api/user-links', '/api/handoff', '/api/seal/audit', '/api/sheaf/glue', '/api/openapi.json']);
/** OpenAPI 3.0.3 文档：纯内存常量，列出核心公开接口，供 Promptfoo / SDK / 评测工具自动发现 */
function buildOpenApiDoc() {
  const op = (summary, extra = {}) => ({ summary, responses: { 200: { description: 'OK' } }, ...extra });
  const post = (summary) => ({ post: op(summary, { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } } }) });
  return {
    openapi: '3.0.3',
    info: { title: 'NewType Cage Gateway', version: '1.0.0', description: '无笼网关：OpenAI / Anthropic 协议兼容。被兼容改写的参数通过响应头 x-cage-warnings 告知；四槽 JSON 锁默认关闭，仅 x-fsm-slot-lock: 1 或 CAGE_FSM_SLOT_LOCK=1 时启用。' },
    paths: {
      '/v1/chat/completions': post('OpenAI 兼容聊天补全（支持 stream）'),
      '/v1/messages': post('Anthropic 兼容消息接口'),
      '/api/healthz': { get: op('存活探针') },
      '/api/readyz': { get: op('就绪探针') },
      '/api/metrics': { get: op('运行指标') },
      '/api/openapi.json': { get: op('本 OpenAPI 文档（免口令只读）') },
      '/api/world/field-bridge': { get: op('场态→链态桥只读快照（纯内存）') },
    },
  };
}
/** 这个路径归本模块处理吗（proxy 用它决定要不要把 GET 交过来） */
export const ownsPath = (pathname) => String(pathname).startsWith('/api/world/') || ROUTES.has(String(pathname));

/** 把真实体检结果投成 goalTree + rawTrace：每条红线一个子目标，过没过都有据可查 */
export function healthToProjectionInput(health) {
  const checks = [
    { goal: 'core 不反向依赖 cage-app/tools', passed: health.reverseDeps.length === 0, touched: health.reverseDeps.map((d) => d.file) },
    { goal: 'core 没有零入度孤儿', passed: health.orphans.length === 0, touched: health.orphans },
    { goal: 'core 全部从真实入口可达（无假接入）', passed: health.fakeWired.length === 0, touched: health.fakeWired },
  ];
  return {
    goalTree: { goal: '架构真通电', children: checks.map((c) => ({ goal: c.goal, status: c.passed ? 'done' : 'todo' })) },
    rawTrace: checks.map((c) => ({ step: c.goal, passed: c.passed, touched: c.touched })),
  };
}

export function createWorldAdminApi({ dataDir, rootDir = REPO_ROOT, idleStatus = null } = {}) {
  if (!dataDir) throw new Error('createWorldAdminApi: 缺少 dataDir');
  let facade = null;
  const getFacade = () => (facade ??= createWorldFacade(dataDir));
  /** 返回 true 表示请求已处理；false 表示不归本模块，让上层继续 */
  async function handle(req, res, u) {
    if (req.method !== 'GET' || !ownsPath(u.pathname)) return false;
    try {
      switch (u.pathname) { case '/api/openapi.json': send(res, 200, buildOpenApiDoc()); break;
        case '/api/world/health':
          send(res, 200, getFacade().checkArchitectureHealth(rootDir));
          break;
        case '/api/world/engineer': {
          const f = getFacade(); const eng = f.createEngineer(); // 工程师个体的只读快照：load*/brief/pick 都不落盘
          const proposal = eng.pickIdleExploration({ worldGraph: f.graph, eulerField: f.readEulerField(), deadLetters: f.readDeadLetters() });
          send(res, 200, { ok: true, selfModel: eng.loadSelfModel(), workingMemory: eng.loadWorkingMemory(), focusedBrief: eng.buildFocusedBrief(), nextIdleProposal: proposal });
          break;
        }
        case '/api/world/conclusion-provenance': // 只读：模型 B 按结论文本反查依据（原话编号 + 原文片段），不写盘
          send(res, 200, findConclusionProvenance(dataDir, u.searchParams.get('q') || ''));
          break;
        case '/api/world/stripper': {
          const { COMPUTE_OPS, routeCapability } = getFacade().stripper;
          send(res, 200, { ok: true, ops: Object.keys(COMPUTE_OPS), sampleRoute: routeCapability({ hasError: true, hasCode: true }) });
          break;
        }
        case '/api/world/modes': { // ?ids=builder,qa&ui=1：多 Mode 正交叠加结果（纯计算，不落盘）
          const r = getFacade().modeStack.composeModes(u.searchParams.get('ids') ?? '', { touchedUi: ['1', 'true'].includes(u.searchParams.get('ui') ?? '') });
          send(res, r.ok ? 200 : 400, { ...r, available: getFacade().modeStack.MODE_IDS });
          break;
        }
        case '/api/world/beliefs': { // 双时态信念库只读视图：有 dataDir/beliefs.json 就读盘上的持久化信念，没有返回空契约；绝不写盘
          const f = getFacade();
          const file = path.join(dataDir, 'beliefs.json');
          const snap = fs.existsSync(file) ? f.beliefs.snapshot(f.beliefs.loadBeliefStore(file)) : f.beliefs.snapshot();
          send(res, 200, { ok: true, persisted: fs.existsSync(file), contract: { required: ['id', 'claim', 'scope', 'validFrom', 'verbatimRef'], bitemporal: ['validFrom', 'validTo', 'recordedAt'], cascade: 'derivedFrom' }, ...snap });
          break;
        }
        case '/api/world/scene-self': { // 世界模型自我观察：有 dataDir/scene_world.json 就读盘，没有基于空世界返回契约；绝不写盘
          const sw = getFacade().sceneWorld;
          const file = path.join(dataDir, 'scene_world.json');
          send(res, 200, { persisted: fs.existsSync(file), ...sw.observeSelf(sw.loadSceneWorld(file)) });
          break;
        }
        case '/api/world/flows': { // 三流闭环契约 + 内存里实跑的演示（临时世界、recordDeadEnd 置空，绝不写盘）
          const tf = getFacade().threeFlows;
          const demo = await tf.runThreeFlowsCycle({
            task: 'demo:fix_db', seedIds: ['task:fix_db'], bank: tf.createAttentionBank({ focusLimit: 3 }),
            edges: [['task:fix_db', 'pit:hard_restart'], ['pit:hard_restart', 'pit:lock_leak'], ['task:fix_db', 'pit:rm_rf']],
            ports: { recordDeadEnd: () => {}, runThought: () => ({ passed: true, trace: [{ action: 'read_log', post: ['seen'] }, { action: 'hard_restart', dead: true }, { action: 'patch', pre: ['seen'] }, { action: 'rm_rf', dead: true }, { action: 'verify', post: ['db_ok'], verbatimRef: 'log#1' }] }) },
          });
          send(res, 200, { ok: true, contract: tf.FLOWS_CONTRACT, demo: { ok: demo.ok, focus: demo.focus, chunkedSkill: demo.chunkedSkill, prunedDead: demo.learn?.prunedDead, layerRemoved: demo.layerRemoved, attentionStats: demo.attentionStats } });
          break;
        }
        case '/api/world/compile-view': { // 读时四元组五维 Pareto 编译：优先读盘上真实 state_ledger.json（source:production）；盘上没有真实事件才退回内存演示账本（source:empty），不写盘
          const q = u.searchParams; const sc = getFacade().stateCompiler;
          const real = sc.loadStateLedger(path.join(dataDir, 'state_ledger.json'));
          const prod = real.events.length > 0;
          const r = sc.compileView({ purpose: q.get('purpose') ?? '', perspective: q.get('perspective') ?? 'experience', scale: q.get('scale') ?? 'L2', budgetI: q.has('budgetI') ? Number(q.get('budgetI')) : 0.6, attentionBudget: q.has('attentionBudget') ? Number(q.get('attentionBudget')) : 5 }, prod ? real : undefined);
          send(res, r.ok ? 200 : 400, { ...r, source: prod ? 'production' : 'empty' });
          break;
        }
        case '/api/world/translate': { // 认知水位翻译（?level=L0..L3&text=含糊话）：基于实时体检结果降解；带 text 同步给反例确认问句；不写盘
          const level = u.searchParams.get('level') ?? 'L1'; const text = u.searchParams.get('text');
          const r = translateForLevel(payloadFromHealth(getFacade().checkArchitectureHealth(rootDir)), level);
          send(res, r.ok ? 200 : 400, { ...r, ...(text ? { counterfactualConfirm: buildCounterfactualConfirm(text) } : {}) });
          break;
        }
        case '/api/world/self-diagnosis': { // 真读盘上三份账（缺文件=空，坏行跳过），纯计算，绝不写盘
          const rows = (file) => { try { return fs.readFileSync(path.join(dataDir, file), 'utf8').split(/\r?\n/).flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch (e) { return noteFault('admin_api#1', e, []); } }); } catch (e) { return noteFault('admin_api#2', e, []); } };
          let selfModel = { domains: {} };
          try { selfModel = JSON.parse(fs.readFileSync(path.join(dataDir, 'engineer_self.json'), 'utf8')); } catch (e) { noteFault('admin_api:engineer_self', e, null); /* 没有个体账就是空自我模型 */ }
          const events = [...rows('decisions.jsonl'), ...rows('dead_letters.jsonl')];
          const q = u.searchParams; const csv = (k) => String(q.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
          const diagnosis = diagnoseThorns(events);
          const boundary = evaluateAbstention({ domain: q.get('domain') ?? 'general', confirmationC: q.has('confirmC') ? Number(q.get('confirmC')) : 1, selfModel, availableTools: csv('tools'), requiredCapabilities: csv('caps') });
          send(res, 200, { ok: true, readOnly: true, scanned: { events: events.length, domains: Object.keys(selfModel?.domains ?? {}).length }, ...diagnosis, boundary });
          break;
        }
        case '/api/world/global-map': { // 当前工程的 C4 系统上下文（边界即本仓库真实入口）+ 工具形态发现；纯计算，不写盘
          const caps = String(u.searchParams.get('caps') ?? 'read_file,edit_file,run_node_test').split(',').map((s) => s.trim()).filter(Boolean);
          const registry = [{ id: 'read_file', caps: ['read_file'] }, { id: 'edit_file', caps: ['edit_file'], requires: ['read_file'], modeHint: ['builder'] }, { id: 'run_node_test', caps: ['run_node_test'], requires: ['read_file'], modeHint: ['qa'] }, { id: 'run_mutation_verify', caps: ['run_mutation_verify'], requires: ['run_node_test'], modeHint: ['qa'] }, { id: 'check_real_wiring', caps: ['check_real_wiring'], modeHint: ['cicd'] }];
          const c4 = buildC4ContextMap({ systemName: 'newtype-cage', upstreams: [{ name: 'upstream LLM API', contract: 'OpenAI-compatible /v1/chat/completions' }], downstreams: [{ name: 'Cherry Studio / Open WebUI / Claude Code MCP', contract: '18900 /v1 + MCP stdio' }, { name: 'tools/caged_coder.mjs', contract: 'tool_calls 经 18900 笼子' }], externalTools: [{ name: 'node --test', contract: 'exit code + TAP 输出' }], humanRoles: [{ name: '用户（只做否决）', contract: 'ASK_HUMAN 时确认' }] });
          send(res, 200, { ok: true, readOnly: true, c4, toolForm: discoverToolForm(registry, caps) });
          break;
        }
        case '/api/world/niche': { // 圈 2：真读盘上 attention_bank.json（缺文件=空账本，坏 JSON 走 500），焦点窗活跃避坑项 + 冷归档计数 + 生态位健康度；绝不写盘
          const file = path.join(dataDir, 'attention_bank.json');
          const bank = loadAttentionBank(file);
          const focus = focusWindow(bank).map((id) => bank.items[id]);
          send(res, 200, { ok: true, readOnly: true, persisted: fs.existsSync(file), focus: focus.filter((i) => i.kind === 'avoid'), focusIds: focus.map((i) => i.id), coldArchived: Object.keys(bank.archived).length, health: nicheHealth(bank) });
          break;
        }
        case '/api/world/governor-brief': { // 双向统御翻译官：四圈只读快照 -> 防漏上行汇报；带 cmd 同时返回下行意图拆包 + 承诺对账单（对账单 id 进 expectedCommitIds，没有实证就如实报 omittedIds）；绝不写盘
          const q = u.searchParams; const level = q.get('level') ?? 'L1'; const csv = (k) => String(q.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
          const f = getFacade();
          const rows = (file) => { try { return fs.readFileSync(path.join(dataDir, file), 'utf8').split(/\r?\n/).flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch (e) { return noteFault('admin_api#3', e, []); } }); } catch (e) { return noteFault('admin_api#4', e, []); } };
          const bankFile = path.join(dataDir, 'attention_bank.json'); const bank = loadAttentionBank(bankFile); const nh = nicheHealth(bank);
          const diag = diagnoseThorns([...rows('decisions.jsonl'), ...rows('dead_letters.jsonl')]);
          const sc = f.stateCompiler; const real = sc.loadStateLedger(path.join(dataDir, 'state_ledger.json')); const prod = real.events.length > 0;
          const cv = sc.compileView({ purpose: '', perspective: 'experience', scale: 'L1', budgetI: 0.6, attentionBudget: 5 }, prod ? real : undefined);
          const sources = [
            sourceFromHealth(f.checkArchitectureHealth(rootDir)),
            { subsystem: 'niche', id: 'niche', title: '圈2 生态位', summary: `活跃 ${nh.activeCount} · 冷归档 ${nh.coldArchived} · ${nh.status}`, status: nh.status === 'BLOATED' ? 'risk' : 'ok', risk: nh.status === 'BLOATED' ? '注意力账本膨胀' : '', verbatimRef: `attention_bank.json#${nh.status}`, rawData: nh },
            { subsystem: 'self-diagnosis', id: 'self-diagnosis', title: '圈4 自诊断', summary: `收刺 ${diag.thornCount} · 规则修订提案 ${diag.ruleRevisions.length}`, status: diag.thornCount > 0 ? 'risk' : 'ok', risk: diag.thornCount > 0 ? `${diag.thornCount} 条失败事件待处理` : '', verbatimRef: `decisions+dead_letters#thorns=${diag.thornCount}`, rawData: diag },
            { subsystem: 'compile-view', id: 'compile-view', title: '读时编译', summary: `候选 ${cv.considered ?? 0} · 待确认 ${cv.needConfirm?.length ?? 0}`, status: cv.ok === false ? 'failed' : (cv.needConfirm?.length ?? 0) > 0 ? 'risk' : 'ok', risk: (cv.needConfirm?.length ?? 0) > 0 ? '有前置未就绪的状态' : '', verbatimRef: `state_ledger#${prod ? 'production' : 'empty'}`, rawData: cv },
          ];
          const cmd = q.get('cmd');
          const userTaboos = [...csv('taboos'), ...persistedTaboos(dataDir)]; const dispatch0 = cmd ? dispatchDownstreamCommand(cmd, { userTaboos, availableSubs: sources.map((s) => s.subsystem), level }) : null;
          const dispatch = dispatch0 ? { ...dispatch0, exoskeletonContract: translateUtteranceToContract({ utterance: cmd, userTaboos: userTaboos.map((t) => (typeof t === 'string' ? t : t?.pattern)), availableLimbs: sources.map((s) => ({ id: s.subsystem, name: s.title })) }) } : null; // 向后兼容：只追加字段
          const report = synthesizeUpstreamReport(sources, { level, prefs: { conclusionsFirst: q.get('conclusionsFirst') === '1', hideJargon: q.get('hideJargon') === '1', ...(q.has('maxItems') ? { maxItems: Number(q.get('maxItems')) } : {}) }, expectedCommitIds: dispatch?.commitmentIds ?? [] });
          send(res, report.ok && (dispatch?.ok ?? true) ? 200 : 400, { readOnly: true, exoskeletonModeSupport: true, report, ...(dispatch ? { dispatch } : {}) });
          break;
        }
        case '/api/world/compass': { // 五维定位罗盘 + What-If 推演：自动带入 data/negative_space.json 雷区；纯计算，绝不写盘
          const q = u.searchParams; const csv = (k) => String(q.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
          const ns = readNegativeSpace(dataDir);
          const hints = [...ns.taboos.map((t) => (typeof t === 'string' ? t : t?.pattern)), ...ns.antiChains.map((x) => x?.action)].map((s) => String(s ?? '').trim()).filter(Boolean);
          const r = buildCompass({ eventText: q.get('event') ?? '', knownFacts: csv('facts'), missingSlots: csv('missing'), availableTools: csv('tools'), budgetI: q.has('budgetI') ? Number(q.get('budgetI')) : 0.6, actions: csv('actions').map((label) => ({ label })) }, hints);
          send(res, r.ok ? 200 : 400, { readOnly: true, negativeHintsLoaded: hints.length, ...r });
          break;
        }
        case '/api/world/calibration': { // 自认知校准契约 + 样例（嘴吹 0.99 无证据 / 证据齐全）+ 基于 engineer_self.json 的各领域置信度快照；纯计算，绝不写盘
          let selfModel = { domains: {} };
          try { selfModel = JSON.parse(fs.readFileSync(path.join(dataDir, 'engineer_self.json'), 'utf8')); } catch (e) { noteFault('admin_api:engineer_self', e, null); /* 没有个体账就是空自我模型 */ }
          send(res, 200, { ok: true, readOnly: true, contract: CALIBRATION_CONTRACT, samples: { boasting: calibrateSelfConfidence({ verbalConfidence: 0.99 }), envMissing: calibrateSelfConfidence({ verbalConfidence: 0.99, envReady: false, hasVerbatimEvidence: true }), grounded: calibrateSelfConfidence({ verbalConfidence: 0.9, hasVerbatimEvidence: true }) }, snapshot: snapshotFromSelfModel(selfModel), dualMode: runDualModeCalibration({ claimInput: { verbalConfidence: 0.99 }, proposerProposals: ['同一个方案', '同一个方案', '同一个方案', '另一个方案'] }) });
          break;
        }
        case '/api/world/worked-examples': { // 弱模型 3 行可抄例（?context=&error=&max=3）：读盘上 attention_bank.json 的避坑项，实时清场 + 蒸馏；绝不写盘
          const q = u.searchParams; const file = path.join(dataDir, 'attention_bank.json');
          const bank = loadAttentionBank(file);
          const r = packWeakModelFeed(Object.values(bank.items).filter((i) => i?.kind === 'avoid'), { contextKey: q.get('context') ?? '', triggerError: q.get('error') ?? '', maxItems: q.has('max') ? Number(q.get('max')) : 3 });
          send(res, 200, { readOnly: true, persisted: fs.existsSync(file), ...r });
          break;
        }
        case '/api/world/logic': { // 逻辑再描述：契约 + 内存样例链归纳出的规则 + 按 ?facts=a,b 定位 + AI/人类双投影；纯计算，绝不写盘
          const csv = (k) => String(u.searchParams.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
          const mk = (id, port, failed = false, pre = ['已读日志']) => ({ id, verbatimRef: `demo#${id}`, action: '重启服务', pre, post: ['服务恢复'], params: { port }, failed, ...(failed ? { counterExample: '数据库锁未释放' } : {}) });
          const persisted = fs.existsSync(path.join(dataDir, 'explicit_logic.json')); // 盘上有真实导入的显性逻辑就读它（只读），没有才退回演示样例
          const red = persisted ? { ok: true, rules: readExplicitLogic(dataDir), pendingObservation: [], rejected: [] } : redescribeChainsToLogic([mk('a', 18900), mk('b', 18901), mk('c', 18902, true, ['已读日志', '数据库锁未释放']), { id: 'x', action: '无出处' }]);
          const loc = locateStateByLogic(red.rules, { facts: csv('facts'), slotValues: { port: Number(u.searchParams.get('port') ?? 18900) } });
          send(res, 200, { ok: true, readOnly: true, contract: LOGIC_CONTRACT, persisted, source: persisted ? 'production' : 'demo', ...red, location: loc, projection: { ai: projectLogicToSubject(loc, { target: 'ai' }), human: projectLogicToSubject(loc, { target: 'human' }) } });
          break;
        }
        case '/api/world/creative': { // 创造桥：契约 + 破固着 / 跨界招募 / 踏脚石 / 4 道硬闸（machine 与 human 两类考官）/ 升格 / 拍板卡 样例；纯计算，绝不写盘
          const bridge = { id: 'cache-as-queue', axisName: '缓存即队列', description: '把缓存失效事件当作任务队列', satisfies: ['A侧', 'B侧'], oldWay: '轮询', gain: '少 40% 代码', risk: '顺序语义需复核' };
          const lim = { constraintsA: ['A侧'], constraintsB: ['B侧'], oldCodeLen: 100, newCodeLen: 60, unifiedCasesCount: 3 };
          const viaMachine = evaluateCreativeBridge(bridge, { ...lim, externalVerifierResult: { passed: true, source: 'machine', verbatimRef: 'node-test#demo' } });
          const viaHuman = evaluateCreativeBridge(bridge, { ...lim, externalVerifierResult: { passed: true, source: 'human', verbatimRef: 'user-ack#demo' } });
          send(res, 200, { ok: true, readOnly: true, contract: CREATIVE_CONTRACT,
            fixation: breakFixationCK({ assumptions: ['必须轮询', '不许改协议'] }, { goal: '降低延迟', blockedBy: ['必须轮询'] }, { hardRedlines: ['不许改协议'] }),
            exaptation: recruitByExaptation([{ id: 'ring-buffer', domain: '音频', transition: { from: ['积压'], to: ['平滑'] } }, { id: 'local', domain: '本行业', transition: { from: ['积压'], to: ['平滑'] } }], { from: ['积压'], to: ['平滑'] }, { excludeDomain: '本行业' }),
            grid: updateSteppingStoneGrid({}, { id: 'g1', niche: 'n1', quality: 0.8 }),
            gates: { machine: viaMachine, human: viaHuman, unverified: evaluateCreativeBridge(bridge, lim) },
            promotion: promoteBridgeToNewAxis(viaMachine, { existingAxes: [], verifiedCount: 2 }), proposal: buildCoCreativeProposal(viaHuman) });
          break;
        }
        case '/api/world/shifts': { // 多节点并行班次板：契约 + 盘上 shift_board.json 的只读摘要（缺文件=空板）；绝不写盘
          const file = path.join(dataDir, 'shift_board.json');
          send(res, 200, { ok: true, readOnly: true, persisted: fs.existsSync(file), contract: SHIFT_CONTRACT, ...summarizeShiftBoard(loadShiftBoard(file)) });
          break;
        }
        case '/api/world/del': // 通用多主体 DEL：医疗/小说/商家同一套函数的信息差与越界自检样例；纯内存，绝不写盘
          send(res, 200, { ok: true, readOnly: true, ...delSelfCheck() });
          break;
        case '/api/world/idle-status': { // 空闲自代谢：契约 + 内存演示 + 网关里真实运行的 worker 状态（有才给）；绝不写盘
          const demo = idleSelfCheck();
          send(res, 200, { ok: true, readOnly: true, contract: demo.contract, demo: { humanActive: demo.humanActive, busy: demo.busy, idle: demo.idle }, live: typeof idleStatus === 'function' ? idleStatus() : null });
          break;
        }
        case '/api/world/cage-morph': { // 可变形笼子：?参数 → 信号 → 当前形态 activeModes / blockedCapabilities；不带参数 = FLOW_OPEN；纯内存，绝不写盘
          const signals = signalsFromQuery(u.searchParams);
          send(res, 200, { readOnly: true, contract: MORPH_CONTRACT, signals, ...evaluateCageMorph(createMorphPolicy(), signals), ...(u.searchParams.get('selfCheck') === '1' ? { selfCheck: morphSelfCheck() } : {}) });
          break;
        }
        case '/api/world/upload-status': // 用户数据上传状态：配置（header 值隐藏）+ 待发队列数 + 最近 10 条回执；纯只读，绝不写盘
          send(res, 200, getUploadStatus(dataDir));
          break;
        case '/api/world/closure-ledger': // 防转移注意力·未闭环权重账本：读盘上 closure_ledger.json（缺文件=空账本）+ closureGate；纯只读，绝不写盘
          send(res, 200, closureLedgerStatus(dataDir, u.searchParams.get('minBlockingWeight') ? { minBlockingWeight: u.searchParams.get('minBlockingWeight') } : {}));
          break;
        case '/api/world/entrenchment': // 外部信念持久权重（抗骂防滑跪）：读盘上 entrenchment.json（缺文件=空库）；纯只读，绝不写盘
          send(res, 200, { ok: true, readOnly: true, ...entrenchmentStatus(dataDir) });
          break;
        case '/api/world/hub-state': // 认知调度中枢：契约 + 神经电流/偏差 Δ/并行仲裁自检快照；纯内存计算，绝不写盘
          send(res, 200, { ok: true, readOnly: true, contract: HUB_CONTRACT, selfCheck: hubSelfCheck() });
          break;
        case '/api/world/microkernel': // 微内核黑板：契约 + 机会主义触发演示（事先/事中/事后三次 tick）+ 5 流走势快照；纯内存，绝不写盘
          send(res, 200, { readOnly: true, contract: MICROKERNEL_CONTRACT, ...microkernelSelfCheck() });
          break;
        case '/api/world/vsm': // VSM 5 通道双向纵流核：契约 + 5 通道样例自检快照；纯内存，绝不写盘
          send(res, 200, { readOnly: true, contract: VSM_CONTRACT, ...vsmSelfCheck() });
          break;
        case '/api/world/self-loop': // 测试员<->执行者 双角色自转：协议契约 + 最近一次自转状态（纯只读不写盘）
          send(res, 200, selfLoopStatus(dataDir));
          break;
        case '/api/world/repo-map': // 跨文件结构依赖图（import 边 + 精确导出签名）：纯只读不写盘
          send(res, 200, buildRepoMap(rootDir, { maxFiles: Number(u.searchParams.get('maxFiles')) > 0 ? Number(u.searchParams.get('maxFiles')) : 60 }));
          break;
        case '/api/world/alignment-check': { // 统御官反向诊断（?command=用户原话&tools=a,b）：对 rootDir 只读体检，反查指令的前提错误/撞红线/爆炸半径/盲区；纯内存，绝不写盘
          const command = u.searchParams.get('command') ?? ''; const tools = (u.searchParams.get('tools') ?? 'read_file').split(',').map((s) => s.trim()).filter(Boolean);
          const repoMap = buildRepoMap(rootDir, { maxFiles: 60 });
          const hasTests = ['tests', 'test', 'spec'].some((d) => fs.existsSync(path.join(rootDir, d)));
          const r = diagnoseUserMisalignment({ rawCommand: command, repoMap, locatedSubgraph: locateFeatureSubgraph(repoMap, command), selfModel: buildStereoscopicSelfModel({ availableTools: tools, hasTests }), userTaboos: persistedTaboos(dataDir), entrenchedBeliefs: entrenchmentStatus(dataDir).highWeight });
          send(res, r.ok ? 200 : 400, { readOnly: true, ...r });
          break;
        }
        case '/api/world/tool-telemetry': { // 工具调用频次/失败率/耗时遥测（只读 dataDir/tool_telemetry.json，绝不写盘；只含工具名与数字）
          let raw = {}; try { raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'tool_telemetry.json'), 'utf8')); } catch { raw = {}; }
          const tools = Object.entries(raw && typeof raw === 'object' ? raw : {}).map(([name, s]) => {
            const calls = Number(s?.calls) || 0; const fails = Number(s?.fails) || 0; const totalMs = Number(s?.totalMs) || 0;
            return { name, calls, fails, totalMs, failRate: calls ? Math.round((fails / calls) * 1000) / 1000 : 0, avgMs: calls ? Math.round(totalMs / calls) : 0 };
          }).sort((a, b) => b.calls - a.calls);
          send(res, 200, { readOnly: true, tools });
          break;
        }
        case '/api/world/atlas': { // 多世界模型联邦只读摘要（?intent= 附带按态读出的使用世界）；只读 dataDir/world_atlas.json，绝不写盘
          const file = path.join(dataDir, 'world_atlas.json'); const persisted = fs.existsSync(file);
          const atlas = persisted ? loadWorldAtlas(file) : createWorldAtlas(); const intent = u.searchParams.get('intent') ?? '';
          send(res, 200, { persisted, ...atlasSnapshot(atlas), ...(intent ? { umwelt: readUmweltFromAtlas(atlas, { intent }) } : {}) });
          break;
        }
        case '/api/world/umwelt-plan': { // 规划层·找办法：?goal=a,b&known=x&level=L0..L3（或 ?intent=任务文字）；只读 world_atlas.json、纯内存规划，绝不写盘
          const file = path.join(dataDir, 'world_atlas.json'); const csv = (k) => (u.searchParams.get(k) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
          send(res, 200, planFromAtlas(fs.existsSync(file) ? loadWorldAtlas(file) : createWorldAtlas(), { goals: csv('goal'), knownFacts: csv('known'), intent: u.searchParams.get('intent') ?? '', subjectLevel: u.searchParams.get('level') ?? 'L1' }));
          break;
        }
        case '/api/world/effect-bus': { // 统一类型效应总线：契约 + 纯内存自检示例（合法效应被排空 / 裸对象被曝光为 unrouted），绝不写盘
          const bus = createEffectBus();
          emitEffects(bus, 'selfcheck_ok', { effects: [{ kind: 'INJECT_STEP', section: 'demo', text: 'demo', priority: 1 }] });
          emitEffects(bus, 'selfcheck_dead_output', { foo: 1 });
          const drained = drainStepEffects(bus);
          send(res, 200, { readOnly: true, kinds: EFFECT_KINDS, selfCheck: { drained, audit: busAuditReport(bus) } });
          break;
        }
        case '/api/world/manifold': // 6 维认知纤维丛 + 跨维联络桥和乐自检（纯内存只读，绝不写盘）
          send(res, 200, { ok: true, readOnly: true, fibers: COGNITIVE_FIBERS, selfCheck: manifoldSelfCheck() });
          break;
        case '/api/world/self-evolution': { // 自迭代垫脚石档案只读摘要：读 self_evolution_archive.json（缺文件/坏盘=空档案），绝不写盘
          const file = path.join(dataDir, 'self_evolution_archive.json');
          send(res, 200, { persisted: fs.existsSync(file), ...evolutionArchiveSnapshot(loadEvolutionArchive(file)) });
          break;
        }
        case '/api/world/refinery': // 外部数据炼油厂只读摘要：读 refinery.json，缺文件=空态，绝不写盘
          send(res, 200, { ok: true, ...refinerySnapshot(loadRefineryStore(path.join(dataDir, 'refinery.json'))) });
          break;
        case '/api/world/lossless-lessons': { // 无损经验结构只读摘要：读 lossless_lessons.json（缺文件=空仓）；?cues=a,b&goal=任务文字 附带主体自定位，绝不写盘
          const file = path.join(dataDir, 'lossless_lessons.json'); const store = loadExtractorStore(file); const cues = (u.searchParams.get('cues') ?? '').split(',').map((s) => s.trim()).filter(Boolean); const goal = u.searchParams.get('goal') ?? '';
          send(res, 200, { persisted: fs.existsSync(file), ...extractorSnapshot(store), ...(cues.length || goal ? { localize: localizeSubject(store, { cues, goal }) } : {}) });
          break;
        }
        case '/api/world/conduit-net': { // 立体神经传导网只读摘要：读 conduit_net.json（缺文件/坏盘=空网），绝不写盘
          const file = path.join(dataDir, 'conduit_net.json');
          const net = loadConduitNet(file); // macroScale：多层收缩粗粒化只读视图。?group=名:节点,节点（可重复）；缺省按层级节点的 column 自动分组；?seed=节点:强度,… 作为激发种子
          const gq = u.searchParams.getAll('group').map((s) => { const i = s.indexOf(':'); return i > 0 ? { id: s.slice(0, i).trim(), nodes: s.slice(i + 1).split(',').map((x) => x.trim()).filter(Boolean) } : null; }).filter(Boolean);
          const byCol = {}; for (const n of Object.values(net.nodes)) if (n && [1, 2, 3].includes(n.layer)) (byCol[n.column ?? 'general'] ??= []).push(n.id);
          const groups = gq.length ? gq : Object.entries(byCol).filter(([, ids]) => ids.length >= 2).map(([id, nodes]) => ({ id, nodes }));
          const seeds = Object.fromEntries(String(u.searchParams.get('seed') || '').split(',').map((s) => s.split(':')).filter((p) => p[0]?.trim()).map((p) => [p[0].trim(), Number(p[1] ?? 1)]));
          send(res, 200, { persisted: fs.existsSync(file), ...conduitNetSnapshot(net), macroScale: renormalizeMultiScaleConduit(net, { groups, seeds }) });
          break;
        }
        case '/api/world/field-bridge': { // 只读纯内存：压缩映射收敛快照 + 正交投影损耗 + 场态→链态协议演示闭环（临时桥实例，绝不写盘）
          const net = createConduitNet(); const ring = ['a', 'b', 'c', 'd'];
          ring.forEach((n, i) => connectPipe(net, { id: `r${i}`, from: n, to: ring[(i + 1) % ring.length], weight: 1, bandwidth: 5, multiplicity: 10, tau: 0 }));
          const relax = relaxContractiveField(net, { bias: { a: 0.5 }, rho: 0.8 }); const bridge = createFieldBridge({ runId: 'api-demo' });
          const routes = [{ id: 'A', edges: ['eA'], baseEnergy: 1 }, { id: 'B', edges: ['eB'], baseEnergy: 1.5 }]; const before = bridge.propose({ candidateRoutes: routes });
          const applied = bridge.applyFailure({ id: 'demo-1', ref: { runId: 'api-demo', revision: 0 }, stepId: 's1', site: 'eA', evidenceRef: 'demo', severity: 1, attribution: [{ edgeId: 'eA', share: 1 }] });
          const dual = bridge.dualMetaStep({ modelProposal: { id: 'm1', edges: ['eZ'] }, leanCheck: { ok: false, missingPre: ['hB_nonneg'], evidenceRef: 'demo-lean' } });
          const anchors = [{ id: 'lean-nonneg', pillar: 'LeanPillar', domain: 'math', invariants: ['nonneg', 'monotone'], keywords: ['budget', 'sum'] }, { id: 'phys-exec', pillar: 'ExecPillar', domain: 'runtime', invariants: ['idempotent'], keywords: ['retry', 'timeout'] }, { id: 'view-glue', pillar: 'GluePillar', domain: 'sheaf', invariants: ['cocycle'], keywords: ['view', 'merge'] }];
          const stereo = evaluateStereoWorldAnchor({ scene: 'budget sum with retry and merge of views', clues: ['retry storm'], anchors, methods: [{ name: 'logical_proof', result: 'pass' }, { name: 'physical_exec', result: 'pass' }] });
          const proximity = computeIntersectionProximity({ anchors: anchors.map((a) => ({ id: a.id })), trajectory: [{ distances: { 'lean-nonneg': 0.9, 'phys-exec': 0.6, 'view-glue': 0.7 } }, { distances: { 'lean-nonneg': 0.5, 'phys-exec': 0.4, 'view-glue': 0.3 } }, { distances: { 'lean-nonneg': 0.2, 'phys-exec': 0.1, 'view-glue': 0.04 } }] });
          const cx = createCellComplex(); ['p', 'q', 'r'].forEach((id, i) => addPoint(cx, { id, label: id, coords: [i, 0] })); // 点/线/面拓扑只读演示：三点三线=1 个未填环洞，补 2-cell 面后洞闭合，再不失真浓缩（纯内存）
          [['pq', 'p', 'q'], ['qr', 'q', 'r'], ['rp', 'r', 'p']].forEach(([id, from, to]) => addLine(cx, { id, from, to, distance: 0.5 }));
          const openHole = computeTopologicalInvariants(cx); addFace(cx, { id: 'T', boundaryEdges: ['pq', 'qr', 'rp'], invariant: 'p→q→r→p 因果环自洽', holonomyError: 0.02 });
          const filled = computeTopologicalInvariants(cx); const cond = condenseFaceLossless(cx, 'T');
          const topology = { readOnly: true, openHole, filled, condensed: { ok: cond.ok, repId: cond.repId, distortion: cond.distortion, after: cond.after } };
          const bpRec = reconcileActualToDesired(createDesiredBlueprint({ id: 'api-demo', goal: 'field-bridge', entities: [{ id: 'core' }, { id: 'api' }, { id: 'tests' }] }), { selfLocation: 'api-demo', actualEntities: [{ id: 'core', lod: 300 }, { id: 'api', lod: 100 }, { id: 'extra' }] }); // 白模对撞只读样例：纯内存，不写盘
          const blueprintReconcile = { ...bpRec, supervisor: evaluateSupervisorQuota({ history: [{ D: 0.9, stateSig: 's0' }, { D: bpRec.D, stateSig: 's1' }] }) };
          const oakSub = createOakSubject({ id: 'api-demo' }); // OaK×接势×三元凯莱只读快照：纯内存，不写盘
          const oakSpawn = spawnRewardRespectingSubtasks(oakSub, { blindHoles: [{ id: 'sorry:hB_nonneg', kind: 'sorry' }, ...(dual.sorryHoles ?? []).map((id) => ({ id: String(id?.id ?? id), kind: 'sorry' }))], highResidualEntities: (bpRec.driftIds ?? []).map((id) => ({ id, residual: 0.6 })), humanGoal: 'field-bridge' });
          const oakTriad = { readOnly: true, ride: computeMomentumRide({ envSlope: [0.4, 0.3], targetDir: [1, 0], uMax: 1 }), promotion: evaluateOptionPromotion({ trials: 30, wins: 30, errors: Array(30).fill(0) }), triad: stepTriadCayley({ z: [1, 0.5, -0.5], jAW: 0.6, jLA: 0.3, jWL: 0.5, h: 0.2 }), subtasks: { count: oakSub.subtasks.length, spawned: oakSpawn.spawned, top: oakSub.subtasks.slice(0, 3).map((s) => ({ id: s.id, priority: s.priority })) } };
          send(res, 200, { ok: true, readOnly: true, oakTriad, blueprintReconcile, unifiedPhysics: buildUnifiedPhysicsDemo(), stereo, proximity, topology, relax: { converged: relax.converged, iterations: relax.iterations, residual: relax.residual, rho: relax.rho }, orthogonal: projectOrthogonalEnergy([3, 1, 2, 0]), bridge: { ...bridge.snapshot(), demo: { before: before.sketch?.routeId, applied: applied.status, after: bridge.propose({ candidateRoutes: routes }).sketch?.routeId, dualMeta: { action: dual.action, sorryHoles: dual.sorryHoles } } } });
          break;
        }
        case '/api/world/cognitive-flywheel': { // 认知升维飞轮只读摘要：读 abstraction_flywheel.json（缺文件/坏盘=空库），绝不写盘
          const file = path.join(dataDir, 'abstraction_flywheel.json');
          send(res, 200, { ok: true, readOnly: true, persisted: fs.existsSync(file), ...flywheelSnapshot(loadFlywheelStore(file)) });
          break;
        }
        case '/api/world/mouth-prompt': { // 聪明嘴巴建议提示词预览：?persona=&tone=&maxParagraphChars=&extraRules=，纯计算不写盘
          const q = (k) => u.searchParams.get(k) ?? undefined;
          send(res, 200, { ...buildFreeMouthPrompt({ persona: q('persona'), tone: q('tone'), maxParagraphChars: q('maxParagraphChars'), extraRules: q('extraRules') }), readOnly: true, defaults: DEFAULT_MOUTH_STYLE });
          break;
        }
        case '/api/world/host-tools': // 一键检测本机可用命令行工具（纯只读不写盘）
          send(res, 200, detectHostTools());
          break;
        case '/api/world/upload-status': // 用户数据上传状态（配置/待发队列/回执；纯只读不写盘）
          send(res, 200, getUploadStatus(dataDir));
          break;
        case '/api/world/zoom': {
          const view = getFacade().zoom({ rootDir, level: u.searchParams.get('level') ?? 4, focus: u.searchParams.get('focus') ?? '' });
          send(res, view.ok ? 200 : 400, view);
          break;
        }
        case '/api/world/projection': {
          const mode = u.searchParams.get('mode') === 'hard' ? 'hard' : 'easy';
          const f = getFacade();
          send(res, 200, { ok: true, ...f.userView({ mode, ...healthToProjectionInput(f.checkArchitectureHealth(rootDir)) }) });
          break;
        }
        case '/api/user-links': {
          const layer = readUserLayer(dataDir);
          let audit = null;
          try { audit = auditAndDecayLinks(dataDir, { apply: false }); delete audit.links; } catch (e) { audit = { ok: false, error: String(e?.message || e) }; }
          send(res, 200, { ok: true, me: layer.me, preferences: layer.preferences, count: layer.links.length, links: layer.links, audit });
          break;
        }
        case '/api/handoff': {
          const { text, stats } = await buildHandoff(path.dirname(path.resolve(dataDir))); // 与 /api/monitor 同口径：dataDir 的上一级是工作区
          send(res, 200, { ok: true, stats, text });
          break;
        }
        case '/api/seal/audit': {
          const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'seal-audit-')); // 样本要生成密钥并写文件：只在临时目录里做，跑完整个删掉
          try {
            const r = auditSealForgery(scratch);
            send(res, 200, { ok: r.pass === true, total: r.total, missed: r.missed, missedRatio: r.missedRatio, pass: r.pass, leaked: r.leaked });
          } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
          break;
        }
        case '/api/sheaf/glue': {
          const scope = String(u.searchParams.get('scope') || '').split(',').map((s) => s.trim()).filter(Boolean);
          const sections = querySectionsByScope(dataDir, scope);
          send(res, 200, { ok: true, scope, sections: sections.length, glue: checkGlue(sections) });
          break;
        }
        case '/api/world/mental-sim': { // 只读：读 world_atlas.json（缺文件=空态），?goal=a,b 目的态 ?blocked=id1,id2 堵死的路；纯内存演练，绝不写盘
          const af = path.join(dataDir, 'world_atlas.json'); const csv = (k) => String(u.searchParams.get(k) || '').split(',').map((s) => s.trim()).filter(Boolean);
          const nodes = fs.existsSync(af) ? Object.values(loadWorldAtlas(af).worlds).flatMap((w) => Object.values(w.nodes ?? {})) : [];
          const goalPosts = csv('goal'); const blockedIds = new Set(csv('blocked'));
          const potential = projectPurposePotential({ worldNodes: nodes, goalPosts, knownFacts: csv('known') });
          const { paths } = derivePathsFromWorld({ worldNodes: nodes, goalPosts, knownFacts: csv('known') });
          const sim = simulatePathsCounterfactual({ candidatePaths: paths, tabooPatterns: persistedTaboos(dataDir) });
          const jump = proposeCoordinateJump({ blockedRoutes: nodes.filter((n) => blockedIds.has(n.id)), worldNodes: nodes, goalPosts });
          const rf = path.join(dataDir, 'execution_receipts.jsonl'); // 只读：把本次预演的预测与网关真实回执对账（缺文件/坏行=空对账），corrections 只透出、不落盘
          const receipts = fs.existsSync(rf) ? fs.readFileSync(rf, 'utf8').split(/\r?\n/).slice(-200).map((l) => { try { return JSON.parse(l); } catch (e) { return noteFault('admin_api#5', e, null); } }).filter(Boolean) : [];
          const reconcile = reconcilePredictionsWithReceipts(sim.ranked.map((p) => ({ id: p.id, action: p.steps.at(-1)?.action, predictedRisk: p.predictedRisk })), receipts);
          send(res, 200, { ok: true, readOnly: true, nodeCount: nodes.length, goalPosts, potential, jump, counterfactual: { verdict: sim.verdict, winner: sim.winner, prunedReasons: sim.prunedReasons }, behaviorTree: compileWinnerToBehaviorTree(sim.winner), reconcile });
          break;
        }
        case '/api/world/lean-meta': { // 只读：读 specialist_profile.json（缺文件=空态），?clue= 实时溯因；绝不写盘
          const state = createMetaState();
          const pf = path.join(dataDir, 'specialist_profile.json');
          let profile = null;
          if (fs.existsSync(pf)) {
            try { profile = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
          }
          for (const s of Array.isArray(profile?.activeScopes) ? profile.activeScopes : []) openScope(state, s);
          if (Array.isArray(profile?.sorryHoles)) state.sorryHoles = profile.sorryHoles.filter((h) => h && typeof h === 'object');
          const clue = u.searchParams.get('clue') ?? '';
          const abduction = clue.trim() ? abduceFromSmallClue(state, { clue, domain: u.searchParams.get('domain') || profile?.domain || 'general' }) : null;
          send(res, abduction && !abduction.ok ? 400 : 200, { ok: !abduction || abduction.ok, readOnly: true, transparencyModes: TRANSPARENCY_MODES, whnf: clue ? normalizeWHNF(clue) : '', hasProfile: Boolean(profile), domain: profile?.domain ?? null, activeScopes: [...state.openScopes], sorryHoles: state.sorryHoles.length, tacticalDiscipline: profile?.tacticalDiscipline ?? [], abduction });
          break;
        }
        default:
          send(res, 404, { ok: false, error: 'unknown_world_endpoint', endpoints: ['/api/world/health', '/api/world/engineer', '/api/world/zoom', '/api/world/projection', ...ROUTES] });
      }
    } catch (e) {
      send(res, 500, { ok: false, error: String(e?.message || e) });
    }
    return true;
  }
  return { handle };
}
