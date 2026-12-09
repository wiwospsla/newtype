// tools/mcp_server.mjs — 标准 MCP Server 出口（JSON-RPC 2.0 · 协议 2024-11-05 · 零外部依赖 · <=245 行）
// 把 world_facade 与逻辑再描述/创造桥的只读能力挂成 10 把标准工具（工具数只许增不许减），任何 MCP 客户端一行配置即可挂载：
//   { "command": "node", "args": ["D:/newtype/tools/mcp_server.mjs"] }   （Cherry Studio / LobeChat / Open WebUI / Claude Code）
// 可选参数：node tools/mcp_server.mjs [dataDir]   默认 <repo>/data。stdio 行协议：一行一个 JSON-RPC 消息。
// 全部只读：不写 beliefs.json / 账本；只有 createWorldFacade 会确保 dataDir 目录存在。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createWorldFacade } from '../core/world_facade.mjs';
import { translateForLevel, buildCounterfactualConfirm, payloadFromHealth } from '../core/epistemic_translator.mjs';
import { synthesizeUpstreamReport, dispatchDownstreamCommand, sourceFromHealth } from '../core/mediator_governor.mjs';
import { persistedTaboos, readNegativeSpace } from '../core/negative_space.mjs';
import { buildCompass } from '../core/five_d_compass.mjs';
import { redescribeChainsToLogic, locateStateByLogic, projectLogicToSubject } from '../core/logic_redescription.mjs';
import { breakFixationCK, recruitByExaptation, updateSteppingStoneGrid, evaluateCreativeBridge, promoteBridgeToNewAxis, buildCoCreativeProposal } from '../core/creative_bridge.mjs';
import { SHIFT_CONTRACT, loadShiftBoard, summarizeShiftBoard } from '../core/shift_board.mjs';
import { createDelWorld, applyDelEvent, checkSubjectCoherence, delSelfCheck } from '../core/multi_subject_del.mjs';
import { ingestAndDistillLogic } from './ingest_to_logic.mjs';
import { MORPH_CONTRACT, createMorphPolicy, evaluateCageMorph, morphSelfCheck } from '../core/adaptive_morph_cage.mjs';
import { detectHostTools } from './detect_host_tools.mjs';
import { closureLedgerStatus } from '../core/closure_ledger.mjs';
import { entrenchmentStatus } from '../core/epistemic_entrenchment.mjs';
import { createWorldAtlas, loadWorldAtlas, atlasSnapshot, readUmweltFromAtlas } from '../core/living_world_atlas.mjs';
import { loadRefineryStore, refinerySnapshot } from '../core/epistemic_refinery.mjs';
import { loadExtractorStore, extractorSnapshot, localizeSubject } from '../core/lossless_extractor.mjs'; import { loadConduitNet, conduitNetSnapshot } from '../core/morphable_conduit_net.mjs';
import { planFromAtlas } from '../core/umwelt_planner.mjs';
import { COGNITIVE_FIBERS, createManifoldState, recordFiberEvaluation, registerStandardBridges, evaluateHolonomy, manifoldSelfCheck } from '../core/cognitive_manifold.mjs';
import { runGraymodel, runGuard, runHandoff } from './cli.mjs';

const HERE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(HERE), '..');
export const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'newtype-cage', version: '1.0.0' };

const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
/** 5 把标准工具：name / description / inputSchema（JSON Schema）。 */
export const MCP_TOOLS = Object.freeze([
  { name: 'world_health', description: '架构体检：core 反向依赖 / 零入度孤儿 / 假接入（fakeWired），全空即 ok:true。', inputSchema: obj() },
  { name: 'world_zoom', description: '5 级标准变焦视图（1 目的 … 5 文件行号与报错）。', inputSchema: obj({ level: { type: 'integer', minimum: 1, maximum: 5 }, focus: { type: 'string' } }) },
  { name: 'route_compute_op', description: '按任务特征分流纯算力算子，并给出序列首个算子的极简指令。', inputSchema: obj({ frame: { type: 'object' }, stats: { type: 'object' }, payload: { type: 'object' } }, ['frame']) },
  { name: 'compose_modes', description: '多 Mode 正交叠加：工具取并集、门禁取并集、严格度取最大。', inputSchema: obj({ ids: { type: 'string', description: '逗号分隔，如 builder,qa' }, touchedUi: { type: 'boolean' } }, ['ids']) },
  { name: 'belief_digest_status', description: '双时态信念库只读状态：有 data/beliefs.json 就读盘，没有返回空库。', inputSchema: obj() },
  { name: 'compile_state_view', description: '读时四元组五维(P,C,O,L,I)非补偿性 Pareto 编译：C<0.5 进 needConfirm，被支配项淘汰，按 budgetI 排序；L1 摘要/L2 含五维/L3 展 rawRefs。', inputSchema: obj({ purpose: { type: 'string' }, perspective: { type: 'string', enum: ['experience', 'causal', 'structure', 'user'] }, scale: { type: 'string', enum: ['L1', 'L2', 'L3'] }, budgetI: { type: 'number' }, attentionBudget: { type: 'integer' } }) },
  { name: 'epistemic_translate', description: '认知水位翻译 L0 小白类比 / L1 大白话因果 / L2 工程权衡 / L3 全白盒；可传 payload，缺省翻译实时体检；带 text 同步给 1 句反例确认问句。', inputSchema: obj({ level: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3'] }, payload: { type: 'object' }, text: { type: 'string' } }) },
  { name: 'governor_mediate', description: '双向统御翻译官。mode=dispatch：指令拆成带 commitId 的原子子任务 + 用户红线 + 承诺对账单，含糊则给反例确认问句；mode=report：各子系统回报防漏汇报（缺 verbatimRef 进 unverifiedClaims，risk/failed 进 unresolvedAlerts，expectedCommitIds 逐条核销出 omittedIds）；缺省 sources 时汇报实时体检。纯计算不写盘。', inputSchema: obj({ mode: { type: 'string', enum: ['dispatch', 'report'] }, command: { type: 'string' }, sources: { type: 'array', items: { type: 'object' } }, level: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3'] }, prefs: { type: 'object' }, expectedCommitIds: { type: 'array', items: { type: 'string' } }, userTaboos: { type: 'array', items: { type: 'string' } }, availableSubs: { type: 'array', items: { type: 'string' } } }, ['mode']) },
  { name: 'five_d_locate', description: '五维定位罗盘：不完整态也能定位（BLIND_SPOT 盲区 / DEAD_END 断头路 / HIGH_VALUE_READY 顺手高价值 / TRADEOFF_CHOICE 高代价权衡），给最高信息价值的 1 个探针 + What-If 分叉推演；五维 {P,C,O,L,I} 不折总分；自动带入负空间雷区；纯计算不写盘。', inputSchema: obj({ eventText: { type: 'string' }, knownFacts: { type: 'array', items: { type: 'string' } }, missingSlots: { type: 'array', items: {} }, negativeHints: { type: 'array', items: { type: 'string' } }, availableTools: { type: 'array', items: { type: 'string' } }, profile: { type: 'object' }, budgetI: { type: 'number' }, actions: { type: 'array', items: {} } }) },
  { name: 'redescribe_logic', description: '逻辑再描述：把带 verbatimRef 的成败链归纳成规则（不变量/槽位/定义域/反例禁区；样本不足进 pendingObservation），可选按 facts+slotValues 定位当前态并投影给 ai（护栏+禁区）或 human（已知/缺口/警告）；纯计算不写盘。', inputSchema: obj({ chains: { type: 'array', items: { type: 'object' } }, minSupport: { type: 'integer' }, facts: { type: 'array', items: { type: 'string' } }, slotValues: { type: 'object' }, target: { type: 'string', enum: ['ai', 'human'] } }, ['chains']) },
  { name: 'creative_bridge', description: '创造桥：mode=break(C-K 破固着，hardRedlines 绝不松弛) / recruit(跨界功能借用) / grid(MAP-Elites 踏脚石) / evaluate(4 道硬闸：套路/双边约束/外部考官 machine|human 需 verbatimRef/压缩进展) / promote(升格新轴) / proposal(协同拍板卡)；纯计算不写盘。', inputSchema: obj({ mode: { type: 'string', enum: ['break', 'recruit', 'grid', 'evaluate', 'promote', 'proposal'] }, bridge: { type: 'object' }, knowledgeK: { type: 'object' }, impasse: { type: 'object' }, hardRedlines: { type: 'array', items: { type: 'string' } }, artifactPool: { type: 'array', items: { type: 'object' } }, targetStateDiff: { type: 'object' }, excludeDomain: { type: 'string' }, grid: { type: 'object' }, candidate: { type: 'object' }, options: { type: 'object' } }, ['mode']) },
  { name: 'shift_board_status', description: '多节点并行班次板只读状态：读 data/shift_board.json（缺文件=空板），返回 open/leased/done 计数、在跑租约、距下次阶段复盘还差几个节点；纯计算不写盘。', inputSchema: obj() },
  { name: 'del_coherence_check', description: '通用多主体 DEL 自检（医疗/小说/工程/商家同一套）：传 subjects+events 建世界并广播事实（缺 verbatimRef 拒收），再对 check.subjectId 校验 reliesOn 是否越过已知态(KNOWLEDGE_LEAK)、action/touches 是否撞红线(REDLINE_BREACH)；缺省 subjects 返回跨行业内置样例；纯计算不写盘。', inputSchema: obj({ domain: { type: 'string' }, subjects: { type: 'array', items: { type: 'object' } }, events: { type: 'array', items: { type: 'object' } }, check: { type: 'object' } }) },
  { name: 'cage_morph_eval', description: '可变形笼子评估：传 signals（envReady/confirmationC/unobservedClaim/proposerCollapsed/clicheHit/highPrivilegeHit/pathEscapeHit/mutationFakeGreen/omittedCommitCount/testFailed/knowledgeLeakHit），返回 activeModes（多形态叠加：PROBE_ONLY/ANTI_COLLAPSE/SANDBOX_LOCK/VERIFY_GATE/DEL_ISOLATE，全没命中=FLOW_OPEN）、blockedCapabilities、directives、escalate；selfCheck=true 附带内置自检；纯内存不写盘。', inputSchema: obj({ signals: { type: 'object' }, selfCheck: { type: 'boolean' } }) },
  { name: 'ingest_to_logic', description: '任意格式经验导入：传 text（自然语言/Markdown SOP/JSON/JSONL 文本）或 records（JSON 数组），自动拆成带行号 verbatimRef 的成败链并归纳成显性逻辑规则（不变量/效果/反例禁区/人话说明）；纯噪音行记进 skippedNoise；persist=true 才与盘上 explicit_logic.json 无损合并落盘并把反例禁区冒泡进 attention_bank.json，缺省不写盘；不读任意路径。', inputSchema: obj({ text: { type: 'string' }, records: { type: 'array', items: {} }, sourceRef: { type: 'string' }, persist: { type: 'boolean' }, minSupport: { type: 'integer' } }) },
  { name: 'detect_host_tools', description: '一键探测本机可用命令行工具（node/git/python/rg/tar/gh/docker/pwsh/curl），返回可用/不可用清单与版本；纯只读不写盘。', inputSchema: obj({ timeoutMs: { type: 'integer' } }) },
  { name: 'epistemic_entrenchment_status', description: '外部信念持久权重状态（抗骂防滑跪）：读盘上 entrenchment.json，返回各固化等级计数与高权重信念（IMMUTABLE_CORE/ENTRENCHED/WORKING/TENTATIVE）；纯只读不写盘，缺文件返回空库。', inputSchema: obj() },
  { name: 'world_atlas_status', description: '多世界模型联邦只读状态：读盘上 world_atlas.json，返回各领域节点数、重叠涌现的新领域、胶合冲突与盲区觅食队列；传 intent 附带按态读出的使用世界（可行规律 / 待验证跨界规律 / 认知盲区）；纯只读不写盘，缺文件返回空联邦。', inputSchema: obj({ intent: { type: 'string' }, cues: { type: 'array', items: { type: 'string' } } }) },
  { name: 'umwelt_plan', description: '规划层·找办法：给目的态 goalPosts（或任务文字 intent）从世界模型联邦(world_atlas.json，或自带 nodes)逆向拼出可执行步骤链并按缺口三分：能力缺口/信息缺口 owner=agent 自办(SYNTHESIZE_OR_BORROW_CHAIN/EXTERNAL_PROBE_FIRST)，只有多条互不支配好路径才 owner=human ONE_CLICK_CHOICE；subjectLevel L0-L3 出人话摘要；纯内存只读不写盘。', inputSchema: obj({ goalPosts: { type: 'array', items: { type: 'string' } }, intent: { type: 'string' }, knownFacts: { type: 'array', items: { type: 'string' } }, nodes: { type: 'array', items: { type: 'object' } }, subjectLevel: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3'] } }) },
  { name: 'cognitive_manifold_check', description: '6 维认知纤维丛和乐自检（logic/math/spatial_physical/pragmatic/aesthetic/subjective 各自独立，不折总分）：传 fibers={纤维名:{status:pass|warn|fail,metrics,evidenceRef}}，返回缺维 DIMENSIONAL_COLLAPSE / 跨维曲率冲突 NONZERO_CURVATURE_CONFLICT / FIBER_FAILURE / HOLONOMY_TRIVIAL_COHERENT 与完整多维向量；selfCheck=true 附内置自检；纯内存只读不写盘。', inputSchema: obj({ fibers: { type: 'object' }, requiredFibers: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, selfCheck: { type: 'boolean' } }) },
  { name: 'epistemic_refinery_status', description: '外部数据炼油厂只读状态：读盘上 refinery.json，返回已提炼条目（UNREPRODUCED/TRIANGULATED_VERIFIED/DISPUTED）、隔离区、AI 二次转述拦截计数与各外部源信誉；纯只读不写盘，缺文件返回空仓。', inputSchema: obj() },
  { name: 'lossless_localize', description: '无损经验结构·主体双向自定位：读盘上 lossless_lessons.json（真实失败原文 0 字节封存 + 6 槽位教训 + 显式剩余 r），按 cues/currentFacts/goal 用英文词+中文 2-gram 重合度定位教训，返回 zone（KNOWN_TRAP/REUSABLE_PATTERN/RESIDUAL_FRONTIER）、命中教训、视界 h、剩余 r、下一步该展开的原文 spanId；纯只读不写盘，缺文件返回空仓。', inputSchema: obj({ cues: { type: 'array', items: { type: 'string' } }, currentFacts: { type: 'array', items: { type: 'string' } }, goal: { type: 'string' }, domain: { type: 'string' }, maxMatches: { type: 'integer' } }) },
  { name: 'closure_ledger_status', description: '防转移注意力·未闭环权重账本状态：读盘上 closure_ledger.json，返回未闭环项、已收口数与 closureGate（canSwitchTopic/tension/blockingLoops/directive）；minBlockingWeight 可选 MUST_CLOSE/HIGH/NORMAL；纯只读不写盘，缺文件返回空账本。', inputSchema: obj({ minBlockingWeight: { type: 'string' } }) }, { name: 'conduit_net_status', description: '立体神经传导网只读状态：读盘上 conduit_net.json，返回节点/管道数、抑制管数、高曲率卷曲管数、已收缩泡与塑性 ticks；纯只读不写盘，缺文件/坏盘返回空网。', inputSchema: obj() },
  { name: 'graymodel', description: '一键灰模：空目录生成 4 腔体(entry/core/data/tests) LOD 100 初始骨架；已有仓库生成一页纸 .newtype/graymodel.md（模块分布/空腔/孤儿/β1 盲区/验收命令/第一步）并写 graymodel.json。', inputSchema: obj({ targetDir: { type: 'string' }, goal: { type: 'string' } }, ['targetDir']) },
  { name: 'guard', description: '一键校验：对撞 .newtype/graymodel.json 与磁盘现状，返回距离 D、空腔/孤儿清单与带 SHA-256 的校验回执；可选 expectedFiles / testCmd。', inputSchema: obj({ targetDir: { type: 'string' }, expectedFiles: { type: 'array', items: { type: 'string' } }, testCmd: { type: 'string' } }, ['targetDir']) },
  { name: 'handoff', description: '一键交接：把灰模空腔/偏离槽位拆成强弱协作步骤卡（executor 执行、planner 兜底），写 handoff_cards.json 与 roles.json；parallel>1 分车道并行。', inputSchema: obj({ targetDir: { type: 'string' }, goal: { type: 'string' }, plannerModel: { type: 'string' }, executorModel: { type: 'string' }, parallel: { type: 'integer', minimum: 1 } }, ['targetDir']) },
]);

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });
const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result });
const textResult = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const facades = new Map();
const facadeOf = (dataDir) => { const k = path.resolve(String(dataDir)); if (!facades.has(k)) facades.set(k, createWorldFacade(k)); return facades.get(k); };

/** 5 把工具的真实实现：全部经 createWorldFacade 转接，不在这里重写业务逻辑。 */
const IMPL = {
  world_health: (f, _a, { rootDir }) => f.checkArchitectureHealth(rootDir),
  world_zoom: (f, a, { rootDir }) => f.zoom({ rootDir, level: a.level ?? 4, focus: a.focus ?? '' }),
  route_compute_op: (f, a) => {
    const { routeCapability, buildOperatorPrompt } = f.stripper;
    const route = routeCapability(isRec(a.frame) ? a.frame : {}, isRec(a.stats) ? a.stats : {});
    return { ok: true, ...route, firstOp: route.ops[0], prompt: buildOperatorPrompt(route.ops[0], isRec(a.payload) ? a.payload : {}) };
  },
  graymodel: (_f, a) => runGraymodel({ targetDir: a.targetDir, goal: a.goal ?? '' }),
  guard: (_f, a) => runGuard({ targetDir: a.targetDir, expectedFiles: a.expectedFiles ?? [], testCmd: a.testCmd ?? '' }),
  handoff: (_f, a) => runHandoff({ targetDir: a.targetDir, goal: a.goal ?? '', plannerModel: a.plannerModel ?? 'strong', executorModel: a.executorModel ?? 'cheap', parallel: a.parallel ?? 1 }),
  compose_modes: (f, a) => ({ ...f.modeStack.composeModes(a.ids ?? '', { touchedUi: a.touchedUi === true }), available: f.modeStack.MODE_IDS }),
  compile_state_view: (f, a) => f.stateCompiler.compileView({ purpose: a.purpose ?? '', perspective: a.perspective ?? 'experience', scale: a.scale ?? 'L2', budgetI: a.budgetI ?? 0.6, attentionBudget: a.attentionBudget ?? 5 }),
  epistemic_translate: (f, a, { rootDir }) => {
    const r = translateForLevel(isRec(a.payload) ? a.payload : payloadFromHealth(f.checkArchitectureHealth(rootDir)), a.level ?? 'L1');
    return r.ok && a.text ? { ...r, counterfactualConfirm: buildCounterfactualConfirm(a.text) } : r;
  },
  governor_mediate: (f, a, { rootDir, dataDir }) => {
    if (a.mode === 'dispatch') return dispatchDownstreamCommand(a.command, { userTaboos: [...(Array.isArray(a.userTaboos) ? a.userTaboos : []), ...persistedTaboos(dataDir)], availableSubs: a.availableSubs, level: a.level ?? 'L1' });
    if (a.mode !== 'report') return { ok: false, error: 'INVALID_MODE' };
    const sources = Array.isArray(a.sources) ? a.sources : [sourceFromHealth(f.checkArchitectureHealth(rootDir))];
    return synthesizeUpstreamReport(sources, { level: a.level ?? 'L1', prefs: isRec(a.prefs) ? a.prefs : {}, expectedCommitIds: a.expectedCommitIds });
  },
  five_d_locate: (_f, a, { dataDir }) => {
    const ns = readNegativeSpace(dataDir);
    const hints = [...ns.taboos.map((t) => (typeof t === 'string' ? t : t?.pattern)), ...ns.antiChains.map((x) => x?.action)].map((s) => String(s ?? '').trim()).filter(Boolean);
    return buildCompass(a, hints);
  },
  redescribe_logic: (_f, a) => {
    const red = redescribeChainsToLogic(Array.isArray(a.chains) ? a.chains : [], { minSupport: a.minSupport ?? 2 });
    if (!Array.isArray(a.facts) && !isRec(a.slotValues)) return red;
    const location = locateStateByLogic(red.rules, { facts: a.facts, slotValues: a.slotValues });
    return { ...red, location, projection: projectLogicToSubject(location, { target: a.target === 'ai' ? 'ai' : 'human' }) };
  },
  creative_bridge: (_f, a) => {
    const o = isRec(a.options) ? a.options : {};
    switch (a.mode) {
      case 'break': return breakFixationCK(a.knowledgeK, a.impasse, { hardRedlines: a.hardRedlines });
      case 'recruit': return recruitByExaptation(a.artifactPool, a.targetStateDiff, { excludeDomain: a.excludeDomain });
      case 'grid': return updateSteppingStoneGrid(a.grid, a.candidate);
      case 'evaluate': return evaluateCreativeBridge(a.bridge, o);
      case 'promote': return promoteBridgeToNewAxis(a.bridge, o);
      case 'proposal': return buildCoCreativeProposal(a.bridge);
      default: return { ok: false, error: 'INVALID_MODE' };
    }
  },
  del_coherence_check: (_f, a) => {
    if (!Array.isArray(a.subjects)) return { ok: true, readOnly: true, ...delSelfCheck() };
    const world = createDelWorld(a.domain, a.subjects);
    const events = (Array.isArray(a.events) ? a.events : []).map((e) => applyDelEvent(world, isRec(e) ? e : {}));
    const c = isRec(a.check) ? a.check : {};
    return { ok: true, readOnly: true, events, check: checkSubjectCoherence(world, c.subjectId, c), world };
  },
  shift_board_status: (_f, _a, { dataDir }) => {
    const file = path.join(dataDir, 'shift_board.json');
    return { ok: true, readOnly: true, persisted: fs.existsSync(file), contract: SHIFT_CONTRACT, ...summarizeShiftBoard(loadShiftBoard(file)) };
  },
  ingest_to_logic: (_f, a, { dataDir }) => ingestAndDistillLogic({ input: a.text ?? a.records, sourceRef: a.sourceRef ?? 'mcp', dataDir: a.persist === true ? dataDir : undefined, minSupport: a.minSupport ?? 1 }),
  cage_morph_eval: (_f, a) => ({ ok: true, readOnly: true, contract: MORPH_CONTRACT, ...evaluateCageMorph(createMorphPolicy(), isRec(a.signals) ? a.signals : {}), ...(a.selfCheck === true ? { selfCheck: morphSelfCheck() } : {}) }),
  detect_host_tools: (_f, a) => detectHostTools({ timeoutMs: a.timeoutMs }),
  world_atlas_status: (_f, a, { dataDir }) => {
    const file = path.join(dataDir, 'world_atlas.json'); const persisted = fs.existsSync(file);
    const atlas = persisted ? loadWorldAtlas(file) : createWorldAtlas();
    const hasCue = typeof a.intent === 'string' || Array.isArray(a.cues);
    return { persisted, ...atlasSnapshot(atlas), ...(hasCue ? { umwelt: readUmweltFromAtlas(atlas, { intent: a.intent ?? '', cues: Array.isArray(a.cues) ? a.cues : [] }) } : {}) };
  },
  umwelt_plan: (_f, a, { dataDir }) => { const file = path.join(dataDir, 'world_atlas.json'); return planFromAtlas(fs.existsSync(file) ? loadWorldAtlas(file) : createWorldAtlas(), { goals: a.goalPosts, intent: typeof a.intent === 'string' ? a.intent : '', knownFacts: a.knownFacts, nodes: a.nodes, subjectLevel: a.subjectLevel ?? 'L1' }); },
  cognitive_manifold_check: (_f, a) => { const m = createManifoldState(a.subject); registerStandardBridges(m); const rejected = Object.entries(isRec(a.fibers) ? a.fibers : {}).filter(([k, v]) => !recordFiberEvaluation(m, k, isRec(v) ? v : {}).ok).map(([k]) => k); return { readOnly: true, allFibers: COGNITIVE_FIBERS, rejected, ...evaluateHolonomy(m, { requiredFibers: a.requiredFibers }), ...(a.selfCheck === true ? { selfCheck: manifoldSelfCheck() } : {}) }; },
  epistemic_refinery_status: (_f, _a, { dataDir }) => { const file = path.join(dataDir, 'refinery.json'); return { ok: true, persisted: fs.existsSync(file), ...refinerySnapshot(loadRefineryStore(file)) }; },
  closure_ledger_status: (_f, a, { dataDir }) => closureLedgerStatus(dataDir, typeof a.minBlockingWeight === 'string' ? { minBlockingWeight: a.minBlockingWeight } : {}),
  epistemic_entrenchment_status: (_f, _a, { dataDir }) => ({ ok: true, readOnly: true, ...entrenchmentStatus(dataDir) }), conduit_net_status: (_f, _a, { dataDir }) => { const file = path.join(dataDir, 'conduit_net.json'); return { persisted: fs.existsSync(file), ...conduitNetSnapshot(loadConduitNet(file)) }; },
  lossless_localize: (_f, a, { dataDir }) => { const file = path.join(dataDir, 'lossless_lessons.json'); const store = loadExtractorStore(file); return { persisted: fs.existsSync(file), snapshot: extractorSnapshot(store), ...localizeSubject(store, { cues: a.cues, currentFacts: a.currentFacts, goal: typeof a.goal === 'string' ? a.goal : '', domain: typeof a.domain === 'string' ? a.domain : '', maxMatches: a.maxMatches }) }; },
  belief_digest_status: (f, _a, { dataDir }) => {
    const file = path.join(dataDir, 'beliefs.json');
    const persisted = fs.existsSync(file);
    return { ok: true, persisted, ...f.beliefs.snapshot(persisted ? f.beliefs.loadBeliefStore(file) : undefined) };
  },
};

function callTool(name, args, ctx) {
  const f = facadeOf(ctx.dataDir);
  try {
    const out = IMPL[name](f, isRec(args) ? args : {}, ctx);
    return textResult(out, out?.ok === false);
  } catch (e) {
    return textResult({ ok: false, error: String(e?.message ?? e) }, true);
  }
}

/**
 * MCP JSON-RPC 2.0 核心处理器（纯函数式：入一条消息，出一条响应；通知返回 null）。
 * 未知方法与未知工具都返回标准 error -32601；结构非法 -32600。
 */
export function handleMcpMessage(msg, { dataDir, rootDir = REPO_ROOT } = {}) {
  if (!isRec(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(isRec(msg) ? msg.id : null, -32600, 'Invalid Request');
  const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
  if (!hasId) return null; // notifications/initialized 等通知：按协议不回包
  const { id, method } = msg;
  const ctx = { dataDir: path.resolve(String(dataDir ?? path.join(rootDir, 'data'))), rootDir: path.resolve(String(rootDir)) };
  switch (method) {
    case 'initialize': return rpcOk(id, { protocolVersion: PROTOCOL_VERSION, serverInfo: SERVER_INFO, capabilities: { tools: {} } });
    case 'ping': return rpcOk(id, {});
    case 'tools/list': return rpcOk(id, { tools: MCP_TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      if (typeof name !== 'string' || !Object.hasOwn(IMPL, name)) return rpcError(id, -32601, `Unknown tool: ${String(name)}`);
      return rpcOk(id, callTool(name, msg.params?.arguments, ctx));
    }
    default: return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** stdio 行协议：每行一个 JSON-RPC 消息；解析失败回 -32700；stdout 只放协议消息，日志走 stderr。 */
export function serveStdio({ dataDir, rootDir = REPO_ROOT, input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    line = line.replace(/^\uFEFF/, ''); // Windows PowerShell 管道会在首行前塞 UTF-8 BOM，不剥会误报 -32700
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(`${JSON.stringify(rpcError(null, -32700, 'Parse error'))}\n`); return; }
    const reply = handleMcpMessage(msg, { dataDir, rootDir });
    if (reply) output.write(`${JSON.stringify(reply)}\n`);
  });
  return rl;
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) serveStdio({ dataDir: process.argv[2] ? path.resolve(process.argv[2]) : path.join(REPO_ROOT, 'data') });
