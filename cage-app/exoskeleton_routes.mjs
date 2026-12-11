// cage-app/exoskeleton_routes.mjs — 认知外骨骼 3 个生产端点（从 workbench_routes.mjs 抽出，不撑爆老文件；零外部依赖）
// POST /api/exoskeleton/translate  言语行为翻译 + 动作空间完整性体检（只读，绝不剪枝肢体）
// POST /api/exoskeleton/self-check 4 槽反向翻译镜 + Empirica 置信度封顶（只读）
// POST /api/governor/translate    统御官单独翻译：dispatchDownstreamCommand + 任一 Mode + 4 槽镜，正常输出与四段论分开返回（只读，不绑下游执行）
// GET  /api/exoskeleton/global-view 全仓扫描 + 全局复合好视图（罗生门张力 + globalGoodViewZone，30s 缓存，只读）
// POST /api/topology/point   拓扑纤维：任意点×过程 → 4 向触觉 + 5-Mode 认知 + 全量肢体（只读）
// GET  /api/topology/hypergraph 立体超图拓扑晶格实时快照（5 层 + N 元超边 + 真孤岛，只读）
// POST /api/topology/adjust  防越想越傻中心调节器：任意可动节点 → 1 跳/2 跳牵连 + 验真命令 + ≤3 条调节动作（只读）
// GET  /api/topology/all-nodes 全仓 8 类异构可动节点分布与边总数（只读）
// GET  /api/topology/pyramid HNSW×Multigrid 三层立体铺点摘要：L0/L1/L2 计数 + L2 全局地标 + 跨层高速边数（只读，15s 缓存）
// POST /api/topology/navigate 小→大→远 V-Cycle 立体直达：{ from, to? } → vCyclePath / vCycleHops / flatBfsHops / 方位确认（只读）
// POST /api/topology/ripple 维纪律因果光锥涟漪：{ node, maxHops?, decay? } → 0D→1D→2D→3D 报告（只读，节点不存在 400）
// POST /api/topology/holon 全子自治多步边界包络：{ node, horizon?, executedNodes? } → 独立意志 + 可拆闭包 + 未走走廊/咽喉点（只读，缺/未知节点 400）
// POST /api/governor/lasso 局部/放大连点圈面：{ points, zoom, radius, verifiedNodes } → 圈内节点 + 标红 + 暂停卡点 + 进度（只读）
// POST /api/correspondence/align 多维分层语义×形状对照：{ query, targetShape, zoom: out|bucket|in, bucketBy: kind|layer|directory, topK } → 语言/形状/拓扑三维对照 + 分桶放大缩小（只读，16384 字符 413）
// GET  /api/topology/flow  泡内/泡壁切分 + 外侧变更/运行时流速 + 外置世界定位（只读）
// GET  /api/topology/trends 动的趋势：已在动的节点 + 尚未动但将被波及的潜在延伸对象 + 趋势向量（只读）
// GET|POST /api/governor/forecast 统御官可能性与预测：3–5 条概率分支 + 热点/故障模式预测 + 5 层混合搜 Bug 蓝图（只读，POST 可带 utterance/windowMs）
// GET  /api/topology/web    100% 铺满的观察哨蛛网摘要（只读）
// POST /api/go/board   { traceEvents, universe, candidateMoves } → 事件溯源重建唯一盘面（子与空 + 气 + 厚薄先后）
// POST /api/go/step    { traceEvents, targetFiles, allowedScope, proposedAction, introspectionEnabled, eyes } → selfState(五心) + 真实 nextMove
// POST /api/go/iterate { issueKey, priorIssueHistory, currentEyes, candidateEyeKey, newValue, pruneTarget, traceBefore, proposedAction } → 改眼不改词 + actionDiff
// GET  /api/limbs/catalog         本机 CLI + 项目空间 + MCP 注册表 + 检索能力 聚合的开放肢体清单与覆盖缺口（只读）
import { createExoskeletonRegistry, translateUtteranceToContract, translateSelfState, runTranslationMode, auditActionAgainstContract, composeGlobalGoodView, CONTRACT } from '../core/cognitive_exoskeleton.mjs';
import { dispatchDownstreamCommand } from '../core/mediator_governor.mjs';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { loadMcpServers } from './mcp_bridge.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { createTopologyFiber, buildHypergraphLattice, scanAllMovableNodes, centralAdjustFromNode, measureBoundaryFlow } from './topology_fiber.mjs';
import { buildMultiscalePyramid, navigateSmallToLarge, lassoFocusSurface, propagateCausalRipple, computeHolonEnvelope } from './multiscale_navigator.mjs';
import { computeSelfState, decideNextMove, reconstructBoardFromTrace, proposeEyeMutation, auditOwnThinking } from '../core/go_player_loop.mjs';
import { alignMultiDimCorrespondence } from './multidim_correspondence.mjs';
import { detectMotionTrends } from './spiderweb_host.mjs';
import { forecastGovernorPossibilities } from './governor_forecast.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CAPABILITY_CLASS = { runtime: 'execute', test: 'execute', shell: 'execute', vcs: 'recover', search: 'perceive', grep: 'perceive', http: 'connect', github: 'connect', sandbox: 'execute', archive: 'modify' };

// 模块级缓存：detectHostTools 是同步 spawn，60s 内跨请求/跨 buildExoskeletonRoutes 调用复用（原先放在函数里，每次重建路由就失效）
const hostCache = { at: 0, tools: [] };
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viewCaches = new WeakMap(); // registry 实例 -> { at, value }：全局好视图 30s 缓存，不同 registry 互不串（全仓同步扫描不阻塞每个请求）
const viewCacheOf = (reg) => { let c = viewCaches.get(reg); if (!c) { c = { at: 0, value: null }; viewCaches.set(reg, c); } return c; };
const limbsOr = (v, fallback) => (Array.isArray(v) && v.length > 0 ? v : fallback()); // 显式传空数组 = 未提供，仍采集默认肢体，不让空数组悄悄抹掉全部肢体
const winOf = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 60000 && n <= 30 * 86400000 ? n : 3600000; };
// 轻量 TTL 缓存：同一 key 在 ttlMs 内复用结果，最多 maxKeys 个键（FIFO 淘汰），防高并发下重复全仓同步扫描与内存增长
const TTL_MS = 15000; const MAX_KEYS = 64; const MAX_INPUT_CHARS = 16384;
export function ttlCached(map, key, ttlMs, compute) {
  const hit = map.get(key); const now = Date.now(); if (hit && now - hit.at <= ttlMs) return hit.value;
  const value = compute(); map.delete(key); map.set(key, { at: now, value });
  while (map.size > MAX_KEYS) map.delete(map.keys().next().value);
  return value;
}
const tooLarge = (v, keys) => keys.some((k) => typeof v?.[k] === 'string' && v[k].length > MAX_INPUT_CHARS);
const MODE_IDS = ['intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
export function buildExoskeletonRoutes({ dataDir, readJsonBody, projectRegistry, registry = createExoskeletonRegistry() }) {
  const cache = new Map(); const cached = (name, compute) => ttlCached(cache, `${name}:${dataDir ?? ''}`, TTL_MS, compute);
  const post = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    if (tooLarge(b.value, ['text', 'utterance', 'proposal', 'query'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
    try { return { body: { ok: true, readOnly: true, ...fn(b.value || {}) } }; } catch (e) { return { status: 400, body: { ok: false, error: String(e?.message ?? e) } }; }
  } });
  const arrOf = (v) => (Array.isArray(v) ? v.slice(0, 5000) : []);
  const strs = (v) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []);
  const cmds = (v) => (Array.isArray(v) ? v : []); // ranCommands 保留 { cmd, exitCode } 对象，不能 strs() 压成字符串
  const hostTools = () => { if (Date.now() - hostCache.at > 60000) { const tools = detectHostTools().tools ?? []; hostCache.tools = tools; hostCache.at = Date.now(); } return hostCache.tools; };
  /** 聚合真实肢体：每个来源都带 classes，让覆盖缺口可算；任一来源失败只记 sourceErrors，不影响其他来源。 */
  const collectLimbs = () => {
    const limbs = []; const sourceErrors = [];
    try { for (const t of hostTools()) { if (t?.available === false) continue; limbs.push({ id: `cli:${t.id}`, name: t.id, source: 'host_cli', version: t.version ?? '', classes: [...new Set((t.capabilities ?? []).map((c) => CAPABILITY_CLASS[c]).filter(Boolean))] }); } } catch (e) { sourceErrors.push(`host_cli:${e?.message ?? e}`); }
    try { for (const p of projectRegistry?.listProjects?.() ?? []) limbs.push({ id: `project:${p.projectId}`, name: p.name ?? p.projectId, source: 'project', classes: ['perceive', 'modify'] }); } catch (e) { sourceErrors.push(`project:${e?.message ?? e}`); }
    try { for (const s of loadMcpServers(dataDir)) limbs.push({ id: `mcp:${s.id}`, name: s.id, source: 'mcp_servers', classes: ['connect'] }); } catch (e) { sourceErrors.push(`mcp:${e?.message ?? e}`); }
    limbs.push({ id: 'retrieval:cockpit_search', name: 'cockpit_search', source: 'retrieval', classes: ['perceive', 'reflect'] });
    for (const l of registry.limbs()) limbs.push({ ...l, source: 'registry' }); // source 恒为 registry，不让 limb 自带字段覆盖来源
    return { limbs, sourceErrors };
  };
  const fiber = createTopologyFiber({ rootDir: REPO_ROOT, dataDir, registry, limbProvider: () => collectLimbs().limbs });
  return [
    post('/api/topology/point', (v) => ({ topology: fiber.attachPoint({ point: v.point, processPhase: v.processPhase ?? 'observe', utterance: String(v.utterance ?? ''), readFiles: strs(v.readFiles), ranCommands: cmds(v.ranCommands) }) })),
    { method: 'GET', path: '/api/topology/hypergraph', auth: 'public', handler: () => ({ body: cached('hypergraph', () => { const { hyperedges, ...rest } = buildHypergraphLattice(REPO_ROOT); return { readOnly: true, ...rest, hyperedgeSample: hyperedges.slice(0, 20) }; }) }) },
    { method: 'GET', path: '/api/topology/web', auth: 'public', handler: () => cached('web', () => { const w = fiber.plantSentinelWeb(REPO_ROOT); return { body: { ok: true, readOnly: true, coveredRatio: w.coveredRatio, seededRatio: w.seededRatio, sentinelCount: w.sentinelCount, trueIslands: w.trueIslands, legitEntries: w.legitEntries, totalNodes: w.totalNodes, edgeCount: w.edgeCount, uncovered: w.uncovered } }; }) },
    post('/api/topology/adjust', (v) => { const node = String(v.node ?? '').trim(); if (!node) throw new Error('node 不能为空'); return { adjust: centralAdjustFromNode(REPO_ROOT, node, { changeIntent: String(v.changeIntent ?? '') }) }; }),
    { method: 'GET', path: '/api/topology/pyramid', auth: 'public', handler: () => ({ body: cached('pyramid', () => { const { counts, l2Landmarks, expressEdgeCount, summary } = buildMultiscalePyramid(REPO_ROOT); return { ok: true, readOnly: true, counts, l2Landmarks, expressEdgeCount, summary }; }) }) },
    post('/api/topology/navigate', (v) => {
      const from = String(v.from ?? '').trim(); if (!from) throw new Error('from 不能为空');
      const r = navigateSmallToLarge(buildMultiscalePyramid(REPO_ROOT), from, v.to == null ? null : String(v.to)); if (!r.ok) throw new Error(r.error); return r;
    }),
    post('/api/topology/ripple', (v) => {
      const node = String(v.node ?? '').trim(); if (!node) throw new Error('node 不能为空');
      const opts = { maxHops: Number(v.maxHops) || 3 }; if (v.decay != null) opts.decay = Number(v.decay); const r = propagateCausalRipple(REPO_ROOT, node, opts); if (!r.ok) throw new Error(`${r.error}: ${r.node}`); return r;
    }),
    post('/api/topology/holon', (v) => {
      const node = String(v.node ?? '').trim(); if (!node) throw new Error('node 不能为空');
      const r = computeHolonEnvelope(REPO_ROOT, node, { horizon: Number(v.horizon) || 3, executedNodes: strs(v.executedNodes).slice(0, 500) }); if (!r.ok) throw new Error(`${r.error}: ${r.node}`); return r;
    }),
    post('/api/go/board', (v) => ({ board: reconstructBoardFromTrace(arrOf(v.traceEvents), { universe: strs(v.universe), candidateMoves: arrOf(v.candidateMoves) }) })),
    post('/api/go/step', (v) => {
      const traceEvents = arrOf(v.traceEvents); const selfState = computeSelfState(traceEvents, { targetFiles: strs(v.targetFiles), allowedScope: strs(v.allowedScope), eyes: v.eyes });
      const board = v.candidateMoves ? reconstructBoardFromTrace(traceEvents, { universe: strs(v.universe), candidateMoves: arrOf(v.candidateMoves) }) : null;
      const thinkingAudit = v.reasoning || v.userGoal ? auditOwnThinking({ reasoning: String(v.reasoning ?? '').slice(0, MAX_INPUT_CHARS), userGoal: String(v.userGoal ?? '').slice(0, MAX_INPUT_CHARS), proposedAction: v.proposedAction ?? null, traceEvents, priorActions: arrOf(v.priorActions) }) : null;
      return { selfState, ...(thinkingAudit ? { thinkingAudit } : {}), nextMove: decideNextMove({ board, selfState, proposedAction: v.proposedAction ?? {}, introspectionEnabled: v.introspectionEnabled !== false, thinkingAudit }) };
    }),
    post('/api/go/iterate', (v) => { const r = proposeEyeMutation({ ...v, priorIssueHistory: arrOf(v.priorIssueHistory), traceBefore: arrOf(v.traceBefore), targetFiles: strs(v.targetFiles), allowedScope: strs(v.allowedScope) }); if (!r.ok) throw new Error(r.error); return r; }),
    post('/api/governor/lasso', (v) => {
      if (!Array.isArray(v.points) || !strs(v.points).length) throw new Error('points 必须是非空数组');
      const r = lassoFocusSurface(REPO_ROOT, { points: strs(v.points).slice(0, 12), zoom: String(v.zoom ?? 'focus'), radius: Number(v.radius) || 1, verifiedNodes: strs(v.verifiedNodes).slice(0, 500), dataDir }); if (!r.ok) throw new Error(r.error); return r;
    }),
    post('/api/correspondence/align', (v) => { const r = alignMultiDimCorrespondence(REPO_ROOT, { query: String(v.query ?? ''), targetShape: v.targetShape, zoom: String(v.zoom ?? 'bucket'), bucketBy: String(v.bucketBy ?? 'kind'), topK: Number(v.topK) || 10 }); if (!r.ok) throw new Error(r.error); return r; }),
    { method: 'GET', path: '/api/topology/flow', auth: 'public', handler: () => ({ body: cached('flow', () => ({ ...measureBoundaryFlow(REPO_ROOT, { dataDir }), readOnly: true })) }) },
    { method: 'GET', path: '/api/topology/trends', auth: 'public', handler: () => ({ body: cached('trends', () => ({ ...detectMotionTrends(REPO_ROOT, { dataDir }), readOnly: true })) }) },
    { method: 'GET', path: '/api/governor/forecast', auth: 'public', handler: () => ({ body: cached('forecast', () => ({ ...forecastGovernorPossibilities(REPO_ROOT, { dataDir }), readOnly: true })) }) },
    post('/api/governor/forecast', (v) => { const utterance = String(v.utterance ?? '').slice(0, 2000); const hasWin = v.windowMs !== undefined && v.windowMs !== null; if (!utterance.trim() && !hasWin) return cached('forecast', () => ({ ...forecastGovernorPossibilities(REPO_ROOT, { dataDir }), readOnly: true })); return forecastGovernorPossibilities(REPO_ROOT, { dataDir, utterance, windowMs: winOf(v.windowMs) }); }),
    { method: 'GET', path: '/api/topology/all-nodes', auth: 'public', handler: () => ({ body: cached('all-nodes', () => { const { nodes, edges, ...rest } = scanAllMovableNodes(REPO_ROOT); return { ok: true, readOnly: true, ...rest, edgeCount: edges.length }; }) }) },
    post('/api/exoskeleton/translate', (v) => {
      const contract = translateUtteranceToContract({ utterance: v.utterance, userTaboos: strs(v.userTaboos), availableLimbs: limbsOr(v.availableLimbs, () => collectLimbs().limbs), registry });
      return { contract };
    }),
    { method: 'GET', path: '/api/exoskeleton/contract', auth: 'public', handler: () => ({ body: { ok: true, readOnly: true, contract: CONTRACT } }) },
    post('/api/exoskeleton/audit', (v) => ({ audit: auditActionAgainstContract({ contract: v.contract, toolCalls: Array.isArray(v.toolCalls) ? v.toolCalls : [], filesChanged: strs(v.filesChanged), testExitCode: v.testExitCode ?? null, registry }) })),
    post('/api/exoskeleton/self-check', (v) => ({ mirror: translateSelfState({ proposal: v.proposal, readFiles: strs(v.readFiles), unreadFiles: strs(v.unreadFiles), ranCommands: cmds(v.ranCommands), impactFiles: strs(v.impactFiles), verbalConfidence: v.verbalConfidence ?? 0.85 }) })),
    post('/api/governor/translate', (v) => {
      const text = String(v.text ?? '').trim(); const mode = String(v.mode ?? 'all').trim() || 'all'; const userTaboos = strs(v.userTaboos);
      const gov = dispatchDownstreamCommand(text, { userTaboos }); if (!gov.ok) throw new Error(gov.error);
      const availableLimbs = limbsOr(v.availableLimbs, () => collectLimbs().limbs); const self = { readFiles: strs(v.readFiles), unreadFiles: strs(v.unreadFiles), ranCommands: cmds(v.ranCommands), impactFiles: strs(v.impactFiles) };
      const input = { ...v, ...self, text, userTaboos, availableLimbs };
      const output = mode === 'all' ? Object.fromEntries(MODE_IDS.map((id) => [id, runTranslationMode(id, input, registry).output])) : runTranslationMode(mode, input, registry).output; // all = 一次跑完 5 Mode，按 Mode 名分键
      const mirror = translateSelfState({ proposal: text, ...self, verbalConfidence: v.verbalConfidence ?? 0.85 });
      const separate = v.separateFourSlot !== false;
      return { mode, normalOutput: separate ? output : { ...output, fourSlot: mirror }, fourSlotMirror: separate ? mirror : null, governorCommitments: { ledgerId: gov.ledgerId, commitmentIds: gov.commitmentIds, subTasks: gov.subTasks, attachedTaboos: gov.attachedTaboos, needConfirm: gov.needConfirm, confirmQuestion: gov.confirmQuestion } };
    }),
    { method: 'GET', path: '/api/exoskeleton/global-view', auth: 'public', handler: () => {
      const viewCache = viewCacheOf(registry);
      if (!viewCache.value || Date.now() - viewCache.at > 30000) { const facts = scanRepoFacts(REPO_ROOT); viewCache.value = { filesScanned: facts.filesScanned, view: composeGlobalGoodView(facts, registry) }; viewCache.at = Date.now(); }
      const { filesScanned, view } = viewCache.value;
      return { body: { ok: true, readOnly: true, filesScanned, totalIssues: view.totalIssues, perspectiveCounts: view.perspectiveCounts, globalTensions: view.globalTensions, globalGoodViewZone: view.globalGoodViewZone, normalReport: view.normalReport, fourSlotAudit: view.fourSlotAudit, perspectiveErrors: view.perspectiveErrors } };
    } },
    { method: 'GET', path: '/api/limbs/catalog', auth: 'public', handler: () => {
      const { limbs, sourceErrors } = collectLimbs(); const covered = [...new Set(limbs.flatMap((l) => l.classes ?? []))];
      const missingClasses = registry.classes().map((c) => c.id).filter((c) => !covered.includes(c));
      return { body: { ok: true, readOnly: true, extensible: true, allLimbsOpen: true, total: limbs.length, limbs, coveredClasses: covered, missingClasses, expansionHints: missingClasses.map((c) => `可 registerLimb 挂载 ${c} 类肢体`), registry: registry.snapshot(), sourceErrors } };
    } },
  ];
}
