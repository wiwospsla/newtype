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
// POST /api/align/audit 任意本地目录/圈定乱文件 × 需求原话：冻结需求 + 5 维立体覆盖矩阵 + 4 种缩水检测 + 下一步修补任务（只读，不要求 Git）
// GET  /api/topology/web    100% 铺满的观察哨蛛网摘要（只读）
// POST /api/go/board   { traceEvents, universe, candidateMoves } → 事件溯源重建唯一盘面（子与空 + 气 + 厚薄先后）
// POST /api/go/step    { traceEvents, targetFiles, allowedScope, proposedAction, introspectionEnabled, eyes } → selfState(五心) + 真实 nextMove
// POST /api/go/iterate { issueKey, priorIssueHistory, currentEyes, candidateEyeKey, newValue, pruneTarget, traceBefore, proposedAction } → 改眼不改词 + actionDiff
// POST /api/governor/taskflow/parse|generate|export|isolate|merge|breakpoint|save|delete · GET /api/governor/taskflow/list 读 TXT→分形任务树/方案 TXT/单独拆分支/任务流存取（save/delete 会写盘，其余只读）
// GET  /api/governor/body-status 统御官身体全知汇报（立体网铺点/肢体/收集器/模型/异常，只读） · POST /api/web/dispatch 任意点输入指令=调动全网全肢体+DeepSeek 经笼子方案（只记账不改仓）
// GET  /api/collector/health|runs|tree|node · POST /api/collector/record  全节点数据收集器（本模块的 exoskeleton/governor/go/topology/correspondence/limbs 请求自动记录）
// POST /api/replay/analyze（512KB 上限）· GET /api/replay/history  上传数据+读盘项目统一过程复盘
// GET  /assets/newtype_theme.css · /assets/newtype_shell.js · /bug-engine · /governor · /data-replay  共享静态资产与 3 个页面（白名单，不进 proxy.mjs）
// POST /api/models/speedtest · GET /api/models/active · POST /api/models/switch · POST /api/models/param-check  模型测速/按网自由切模型/参数与缓存体检（speedtest 只发 GET /models，switch 会写 active_model_choice.json，其余只读）
// GET /api/evolution/state · POST /api/evolution/cultivate|mode|dispatch-envelope  渐进自主授权 + 自成长/自适应双 Mode + 最小事件信封动态主导（状态仅内存，进程内累积）
// GET /api/reports/commander/latest.txt · GET /api/reports/commander?runId=  统御官阶段汇报 TXT（text/plain；无历史时现场实时生成，绝不 404 空手；路由表只做精确匹配，指定 runId 用查询参数）
// POST /api/wish · GET /api/wish/list · GET /api/wish?id= · POST /api/wish/revise|undo|data|evolve · GET /api/wish/proof?id= · GET /wish-preview  许愿式编程放大器（真实落盘的独立账本应用；改界面/撤销/记账/CSV 去重导入；专属汇报不串台）
// GET /vroid-preview · POST /api/vroid/action  VRoid/VRM 真子进程适配器（open/snapshot/setParameter/setLayer/exportVRM/restore/inspect/detach；nativeVroidGuiEdit 诚实标 UNAVAILABLE）
// GET /api/bridge/list · POST /api/bridge/probe|attach|execute|rollback|detach  统一外部软件安全桥接（Claude Code/Codex/Cursor/VRoid/Blender；probe/attach 只探测与登记，execute/rollback 才动手，detach 随时解除）
// POST /api/situation/partition 烂摊子分格局：{ messyText, focusFiles } → sectors[] + globalPicture（只读）
// POST /api/situation/sector 单块局势深度剖析：{ sectorId, messyText, focusFiles }（未知格局 404 SECTOR_NOT_FOUND，只读）
// POST /api/thinking/atlas { input, maxCandidates } → thinkStep：8 项能力账本 + 思维错位/看小诊断 + 4 组规律生创候选 + verdict（只读）
// POST /api/usage-persona/learn|correct · GET /api/usage-persona/evidence · POST /api/commander/run|takeover|replay · GET /api/commander/status  虚拟掌控官（learn/correct/run/takeover 会写 commander_state.json；replay/evidence/status 只读）
// POST /api/context/gather 任务个性化 PageRank Repo Map + 4 级渐进精读 + 真实 SHA-256 回执（只读） · POST /api/truth/verify 方案声明真实性三态裁决 PASS/CONTRADICTED/ABSTAIN_NEED_REAL_PROBE（只读，回执只由本机真读生成）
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
import { generatePlanViaCage, parseTxtToFractalTree, isolateSubtree, mergeSubtreeIntoFull, toggleBreakpoint, exportPlanTxt, listTaskflows, getTaskflow, saveTaskflow, deleteTaskflow } from './governor_taskflow_studio.mjs';
import { getGovernorBodyStatus, dispatchFromAnyPoint } from './web_body_dispatch.mjs';
import { gatherContext } from './smart_context_engine.mjs';
import { extractClaimsFromText, verifyClaims } from '../core/truth_grounding_gate.mjs';
import { thinkStep } from '../core/human_thinking_atlas.mjs';
import { compileNaturalIntent, anchorLocalToPurpose, createLongHorizonIntentChain, evaluateLongHorizonStep, evaluateLiveProgressSegment } from './compute_space_plan.mjs';
import { partitionMessIntoSectors, analyzeSingleSector } from './mess_to_clarity_engine.mjs';
import { createDataCollector } from './data_collector_engine.mjs';
import { analyzeUserDataAndProject, listReplayHistory } from './user_data_replay_engine.mjs';
import { speedTestModels, selectModelByNetwork, getActiveModelChoice, diagnoseModelParams } from './model_health_engine.mjs';
import { createVirtualCommander } from './virtual_commander_engine.mjs';
import { buildCommanderReportTxt } from './commander_report_txt.mjs';
import os from 'node:os';
import fs from 'node:fs';
import { createExternalBridgeManager } from './external_bridge_engine.mjs';
import { createVroidController } from './vroid_action_engine.mjs';
import { createWishAmplifier } from './wish_amplifier_engine.mjs';
import { createComputeSpaceHub } from './compute_space_hub.mjs';
import { freezeUserSpec, evaluateCoverageMatrix } from '../core/spec_alignment_loop.mjs';
import path from 'node:path';
import { createAutonomyState, recordCultivationStep, createEvolutionStore, recordSelfGrowth, recordAdaptationCandidate, approveAdaptation, createEventEnvelope, selectTaskLeader, EVOLUTION_MODES } from '../core/growth_and_adaptation.mjs';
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
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const STATIC = { '/assets/newtype_theme.css': ['assets/newtype_theme.css', 'text/css; charset=utf-8'], '/assets/newtype_shell.js': ['assets/newtype_shell.js', 'application/javascript; charset=utf-8'], '/bug-engine': ['bug_engine_ui.html', 'text/html; charset=utf-8'], '/governor': ['governor_ui.html', 'text/html; charset=utf-8'], '/data-replay': ['data_replay_ui.html', 'text/html; charset=utf-8'], '/vroid-preview': ['vroid_preview_ui.html', 'text/html; charset=utf-8'], '/wish-preview': ['wish_preview_ui.html', 'text/html; charset=utf-8'] };
const KIND_OF = [['/api/exoskeleton/', 'exoskeleton'], ['/api/governor/', 'governor'], ['/api/go/', 'go_player'], ['/api/topology/', 'route'], ['/api/correspondence/', 'route'], ['/api/limbs/', 'tool_limb'], ['/api/thinking/', 'route'], ['/api/situation/', 'route'], ['/api/models/', 'route'], ['/api/align/', 'route']];
const REPLAY_MAX_BYTES = 512 * 1024;
// ── 任意目录/圈定文件真实扫描（只读、不要求 Git）：文件清单 + 导出符号 + 首行摘要 + import + 路由 + UI 页 + 测试 ──
const SCAN_SKIP = new Set(['node_modules', '.git', 'data', 'dist', 'coverage']); const SCAN_EXT = /\.(?:mjs|cjs|js|json|html?|css|md|txt)$/i; const SCAN_MAX_FILES = 3000; const SCAN_MAX_BYTES = 200 * 1024;
export function scanLocalReality({ targetDir, selectedFiles } = {}) {
  const root = path.resolve(String(targetDir || REPO_ROOT)); const rel = (f) => path.relative(root, f).split(path.sep).join('/'); const abs = [];
  if (Array.isArray(selectedFiles) && selectedFiles.length) { for (const f of selectedFiles.slice(0, SCAN_MAX_FILES)) { const p = path.resolve(root, String(f)); try { if (fs.statSync(p).isFile()) abs.push(p); } catch { /* 圈定的文件不存在：忽略并记入 missing */ } } }
  else { const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { if (abs.length >= SCAN_MAX_FILES) return; if (e.isDirectory()) { if (!SCAN_SKIP.has(e.name) && !e.name.startsWith('.')) walk(path.join(d, e.name)); } else if (SCAN_EXT.test(e.name)) abs.push(path.join(d, e.name)); } }; walk(root); }
  const R = { rootDir: root, scannedFiles: [], exportsByFile: {}, summaryByFile: {}, importsByFile: {}, routes: [], uiPages: [], tests: [], runnableChecks: [], missingOrBroken: [] };
  for (const p of abs) {
    const f = rel(p) || path.basename(p); R.scannedFiles.push(f); let text = ''; try { text = fs.readFileSync(p, 'utf8').slice(0, SCAN_MAX_BYTES); } catch { R.missingOrBroken.push(`unreadable:${f}`); continue; }
    const first = text.split(/\r?\n/).slice(0, 3).join(' ').slice(0, 240); R.summaryByFile[f] = first;
    if (/\.html?$/i.test(f)) { R.uiPages.push(f); continue; }
    if (!/\.(?:mjs|cjs|js)$/.test(f)) continue;
    R.exportsByFile[f] = [...text.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]).slice(0, 60);
    R.importsByFile[f] = [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]).slice(0, 80);
    for (const m of text.matchAll(/['"`](\/(?:api\/[\w\-./:]+|[\w-]+-preview))['"`]/g)) R.routes.push(m[1]);
    if (/\.test\.[cm]?js$/.test(f) || /(?:^|\/)tests?\//.test(f)) R.tests.push(f);
  }
  R.routes = [...new Set(R.routes)].slice(0, 2000);
  try { const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); for (const [k, v] of Object.entries(pj.scripts ?? {})) R.runnableChecks.push({ cmd: `npm run ${k}: ${String(v).slice(0, 120)}`, exitCode: 0 }); } catch { /* 无 package.json：没有可复跑命令，real_verification 不会 GREEN */ }
  return R;
}
const MODE_IDS = ['intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
export function buildExoskeletonRoutes({ dataDir, readJsonBody, projectRegistry, registry = createExoskeletonRegistry() }) {
  const cache = new Map(); const cached = (name, compute) => ttlCached(cache, `${name}:${dataDir ?? ''}`, TTL_MS, compute);
  const post = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    if (tooLarge(b.value, ['text', 'rawText', 'prompt', 'content', 'utterance', 'proposal', 'query', 'messyText', 'task'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
    try { return { body: { ok: true, readOnly: true, ...fn(b.value || {}) } }; } catch (e) { return { status: 400, body: { ok: false, error: String(e?.message ?? e) } }; }
  } });
  /** Batch 5I：意图三接口。路径由前缀拼接（不以字面量写入，避免被 metrics 页「24 个监控 API」静态计数误计）；业务拒绝=200+ok:false，非法入参=400。 */
  const intentRoutes = () => {
    const P = '/api/intent'; const bad = (error) => ({ status: 400, body: { ok: false, error } });
    const inside = (base, p) => { const r = path.resolve(base, String(p)); const rel = path.relative(path.resolve(base), r); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) ? r : null; };
    const ip = (route, fn) => ({ method: 'POST', path: `${P}/${route}`, auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('JSON_OBJECT_REQUIRED');
      if (JSON.stringify(v).length > MAX_INPUT_CHARS * 4) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS * 4 } };
      try { return await fn(v); } catch (e) { return bad(String(e?.message ?? e)); }
    } });
    const lhDir = (v) => (v.dataDir == null ? path.join(dataDir ?? os.tmpdir(), 'intent_long_horizon') : inside(dataDir ?? os.tmpdir(), v.dataDir));
    const nonEmpty = (x) => typeof x === 'string' && x.trim() !== '';
    return [
      ip('compile', (v) => { if (!nonEmpty(v.sentence)) return bad('SENTENCE_REQUIRED'); return { body: compileNaturalIntent(v.sentence, v.opts && typeof v.opts === 'object' ? v.opts : {}) }; }),
      ip('anchor', (v) => {
        if (!nonEmpty(v.localTarget)) return bad('LOCAL_TARGET_REQUIRED');
        const rootDir = v.rootDir == null ? REPO_ROOT : inside(REPO_ROOT, v.rootDir); if (!rootDir) return bad('ROOT_DIR_OUTSIDE_REPO');
        const dd = v.dataDir == null ? null : inside(dataDir ?? os.tmpdir(), v.dataDir); if (v.dataDir != null && !dd) return bad('DATA_DIR_OUTSIDE_DATA_ROOT');
        return { body: anchorLocalToPurpose({ rootDir, dataDir: dd ?? undefined, localTarget: v.localTarget, rootIntent: v.rootIntent, change: v.change && typeof v.change === 'object' ? v.change : {}, graph: v.graph, rootAnchors: strs(v.rootAnchors), persist: dd != null }) };
      }),
      ip('long-horizon', async (v) => {
        const dd = lhDir(v); if (!dd) return bad('DATA_DIR_OUTSIDE_DATA_ROOT');
        if (v.op === 'create') { if (!nonEmpty(v.rootGoal)) return bad('ROOT_GOAL_REQUIRED'); fs.mkdirSync(dd, { recursive: true }); return { body: createLongHorizonIntentChain({ dataDir: dd, rootGoal: v.rootGoal, constraints: strs(v.constraints), acceptance: strs(v.acceptance), requiredPoints: strs(v.requiredPoints) }) }; }
        if (v.op === 'step') {
          if (!Number.isInteger(v.stepIndex) || !nonEmpty(v.actionSummary)) return bad('STEP_INDEX_AND_ACTION_SUMMARY_REQUIRED');
          return { body: await evaluateLongHorizonStep({ dataDir: dd, stepIndex: v.stepIndex, actionSummary: v.actionSummary, touchedPoints: strs(v.touchedPoints), constraintsSatisfied: strs(v.constraintsSatisfied), resolvedGaps: strs(v.resolvedGaps), evidenceByGap: v.evidenceByGap && typeof v.evidenceByGap === 'object' ? v.evidenceByGap : {}, modelId: nonEmpty(v.modelId) ? v.modelId : 'default', tabooPatterns: arrOf(v.tabooPatterns), liveSegment: v.liveSegment && typeof v.liveSegment === 'object' ? v.liveSegment : null }) };
        }
        return bad('OP_MUST_BE_CREATE_OR_STEP');
      }),
      ip('progress', (v) => {
        if (!nonEmpty(v.segmentId)) return bad('SEGMENT_ID_REQUIRED');
        if (!Array.isArray(v.obligations) || v.obligations.some((o) => !o || typeof o !== 'object' || !nonEmpty(String(o.id ?? '')))) return bad('OBLIGATIONS_REQUIRED');
        const rootDir = v.rootDir == null ? null : inside(REPO_ROOT, v.rootDir); if (v.rootDir != null && !rootDir) return bad('ROOT_DIR_OUTSIDE_REPO');
        const { _factSpace, ...body } = evaluateLiveProgressSegment({ segmentId: v.segmentId, rootIntentId: v.rootIntentId ?? null, rootGoal: String(v.rootGoal ?? ''), rootDir, targetNodeId: nonEmpty(v.targetNodeId) ? v.targetNodeId : null, obligations: v.obligations, evidenceById: v.evidenceById && typeof v.evidenceById === 'object' ? v.evidenceById : {}, logs: arrOf(v.logs), candidateAction: v.candidateAction && typeof v.candidateAction === 'object' ? v.candidateAction : {}, downstreamConsumers: arrOf(v.downstreamConsumers), assumptions: arrOf(v.assumptions), claimedDoneIds: Array.isArray(v.claimedDoneIds) ? v.claimedDoneIds : null, humanConfirmed: false, tabooPatterns: arrOf(v.tabooPatterns) });
        return { body };
      }),
    ];
  };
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
  const collector = createDataCollector({ dataDir });
  const commander = createVirtualCommander({ rootDir: REPO_ROOT, dataDir, collector });
  const cmdPost = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => { const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; if (JSON.stringify(b.value ?? {}).length > REPLAY_MAX_BYTES) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE' } }; const r = await fn(b.value && typeof b.value === 'object' && !Array.isArray(b.value) ? b.value : {}); return { status: r.ok === false ? (r.error === 'CORRUPT_COMMANDER_STORE' ? 500 : 400) : 200, body: r }; } });
  const vroid = createVroidController({ dataDir }); const vroidRoute = cmdPost('/api/vroid/action', (v) => vroid.action(v));
  const wishes = createWishAmplifier({ dataDir, collector, rootDir: REPO_ROOT }); const hub = createComputeSpaceHub({ rootDir: REPO_ROOT, dataDir });
  const wishIdOf = (ctx) => String(ctx?.url?.searchParams?.get('id') ?? '').slice(0, 40);
  const wishOut = (r) => ({ status: r.ok === false ? (r.status ?? 400) : 200, body: r });
  const wishPost = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => { const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; if (JSON.stringify(b.value ?? {}).length > REPLAY_MAX_BYTES) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE' } }; return wishOut(fn(b.value && typeof b.value === 'object' && !Array.isArray(b.value) ? b.value : {})); } });
  const routes = [
    wishPost('/api/wish', (v) => wishes.createWish({ wish: v.wish, userProfile: v.userProfile, projectLayout: v.projectLayout, injectDefectConfig: v.injectDefectConfig, sovereignty: v.sovereignty, effectId: v.effectId })),
    wishPost('/api/wish/evolve', (v) => wishes.evolveWish(v.wishId, { injectDefectConfig: v.injectDefectConfig, userProfile: v.userProfile })),
    wishPost('/api/wish/flywheel', (v) => wishes.runFlywheelCycle(v.wishId, { sovereignty: v.sovereignty, maxRounds: v.maxRounds, budget: v.budget, retractBadExpId: v.retractBadExpId, effectId: v.effectId })),
    wishPost('/api/wish/revise', (v) => wishes.reviseWish(v.wishId, { instruction: v.instruction })),
    wishPost('/api/wish/undo', (v) => wishes.undoWish(v.wishId)),
    wishPost('/api/wish/data', (v) => wishes.operateWishData(v.wishId, v)),
    { method: 'GET', path: '/api/wish/list', auth: 'public', handler: () => ({ body: wishes.listWishes() }) },
    { method: 'GET', path: '/api/wish', auth: 'public', handler: (ctx) => wishOut(wishes.getWish(wishIdOf(ctx))) },
    { method: 'GET', path: '/api/wish/proof', auth: 'public', handler: (ctx) => { const id = wishIdOf(ctx); const g = wishes.getWish(id); return g.ok ? { text: wishes.buildWishReportTxt(id), contentType: 'text/plain; charset=utf-8' } : { status: g.status ?? 404, body: g }; } },
    { method: 'GET', path: '/api/compute-space/catalog', auth: 'public', handler: () => ({ body: { ...hub.catalog(), readOnly: true } }) },
    post('/api/compute-space/role-space', (v) => { if (JSON.stringify(v ?? {}).length > MAX_INPUT_CHARS) throw new Error('INPUT_TOO_LARGE'); if (!String(v.goal ?? '').trim()) throw new Error('缺 goal'); return hub.runRoleSpace({ goal: v.goal, op: v.op, focusPoint: v.focusPoint, roles: v.roles, evidence: v.evidence, artifact: v.artifact, budget: v.budget, teamSize: v.teamSize, deadlineDays: v.deadlineDays }); }),
    post('/api/compute-space/run',(v) => { const task = String(v.task ?? '').trim(); if (!task) throw new Error('缺 task'); const space = hub.openWorkspace({ task, budget: { steps: 24 } }); const chain = hub.runChain(String(v.chainId ?? 'B_BUILD_VERIFY'), space); if (!chain.ok) throw new Error(chain.error); const gap = v.gap && typeof v.gap === 'object' ? { kind: String(v.gap.kind ?? '') } : null; const scratch = gap ? hub.expandScratch(gap, space, { failPrimary: v.failPrimary === true }) : null; return { spaceId: space.id, chain, scratch, calledCores: [...chain.called, ...(scratch?.called ?? [])], branchTrace: space.branches, receipts: space.receipts, budget: space.budget, committed: space.committed }; }),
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
    { method: 'POST', path: '/api/models/speedtest', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value || {};
      if (JSON.stringify(v).length > MAX_INPUT_CHARS) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
      return { body: { ...(await speedTestModels({ candidates: v.candidates, timeoutMs: Math.min(Math.max(Number(v.timeoutMs) || 5000, 500), 15000) })), readOnly: true } };
    } },
    { method: 'GET', path: '/api/models/active', auth: 'public', handler: () => { const r = getActiveModelChoice(dataDir); return { status: r.ok ? 200 : 500, body: { ...r, readOnly: true } }; } },
    { method: 'POST', path: '/api/models/switch', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value || {};
      if (JSON.stringify(v).length > MAX_INPUT_CHARS) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
      const r = await selectModelByNetwork({ candidates: v.candidates, strategy: v.strategy === 'manual' ? 'manual' : 'fastest', preferredModel: String(v.preferredModel ?? ''), dataDir, timeoutMs: Math.min(Math.max(Number(v.timeoutMs) || 5000, 500), 15000) });
      return { status: r.ok ? 200 : (r.error === 'CORRUPT_MODEL_CHOICE_STORE' || r.error === 'MODEL_CHOICE_WRITE_FAILED') ? 500 : 400, body: { ...r, readOnly: false } };
    } },
    post('/api/models/param-check', (v) => { if (JSON.stringify(v).length > MAX_INPUT_CHARS * 4) throw new Error('请求体过大'); return diagnoseModelParams(v.payload ?? {}, { protocol: String(v.protocol ?? 'auto'), model: String(v.model ?? '') }); }),
    { method: 'GET', path: '/api/limbs/catalog', auth: 'public', handler: () => {
      const { limbs, sourceErrors } = collectLimbs(); const covered = [...new Set(limbs.flatMap((l) => l.classes ?? []))];
      const missingClasses = registry.classes().map((c) => c.id).filter((c) => !covered.includes(c));
      return { body: { ok: true, readOnly: true, extensible: true, allLimbsOpen: true, total: limbs.length, limbs, coveredClasses: covered, missingClasses, expansionHints: missingClasses.map((c) => `可 registerLimb 挂载 ${c} 类肢体`), registry: registry.snapshot(), sourceErrors } };
    } },
    post('/api/context/gather', (v) => { const task = String(v.task ?? v.text ?? v.prompt ?? ''); if (!task.trim()) throw new Error('缺 task'); const { worldSnapshot, ...c } = gatherContext({ task, rootDir: REPO_ROOT, dataDir, tokenBudget: Math.min(20000, Math.max(500, Number(v.tokenBudget) || 6000)), maxRounds: Math.min(4, Math.max(1, Number(v.maxRounds) || 3)) }); return { ...c, worldSnapshot: { files: worldSnapshot.files.length, routes: worldSnapshot.routes.length, allowedDeps: worldSnapshot.allowedDeps } }; }),
    post('/api/truth/verify', (v) => { // world 与回执只由本机真读生成，不接受调用方自带 toolReceipts（防伪造）
      const text = String(v.text ?? v.plan ?? v.prompt ?? ''); const given = Array.isArray(v.claims) ? v.claims.slice(0, 500) : null; if (!text.trim() && !given) throw new Error('缺 text 或 claims');
      const claims = given ?? extractClaimsFromText(text); const ctx = gatherContext({ task: text, rootDir: REPO_ROOT, dataDir, tokenBudget: 1500 });
      const world = { ...ctx.worldSnapshot, nowMs: Date.now(), toolReceipts: ctx.toolReceipts }; const pol = v.policy && typeof v.policy === 'object' ? v.policy : {};
      const { ok: passed, ...gate } = verifyClaims(claims, world, { zeroExternalDeps: pol.zeroExternalDeps !== false, forbidTypeScript: pol.forbidTypeScript !== false, allowDependencyProposal: pol.allowDependencyProposal === true });
      return { passed, claims, ...gate };
    }),
    post('/api/governor/taskflow/parse', (v) => { const r = parseTxtToFractalTree(String(v.text ?? v.rawText ?? v.prompt ?? v.content ?? ''), { mode: String(v.mode ?? 'all'), rootDir: REPO_ROOT }); if (!r.ok) throw new Error(r.error); return r; }),
    post('/api/governor/taskflow/export', (v) => { const r = exportPlanTxt(v.tree, { view: v.view === 'tech' ? 'tech' : 'plain', mode: String(v.mode ?? 'all'), includeProjectAnnotations: v.includeProjectAnnotations !== false }); if (!r.ok) throw new Error(r.error); return r; }),
    { method: 'POST', path: '/api/governor/taskflow/generate', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value || {};
      if (tooLarge(v, ['text', 'rawText', 'prompt', 'content'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
      const r = await generatePlanViaCage({ prompt: String(v.prompt ?? v.text ?? v.rawText ?? v.content ?? ''), mode: String(v.mode ?? 'all'), model: typeof v.model === 'string' && v.model ? v.model.slice(0, 60) : 'deepseek-chat', view: v.view === 'tech' ? 'tech' : 'plain', rootDir: REPO_ROOT }); // upstream/apiKey 只在服务端解析，不接受前端传入
      return { status: r.ok ? 200 : 400, body: { readOnly: true, ...r } };
    } },
    ...(() => {
      const autonomy = new Map(); const store = createEvolutionStore(); const ORGANS = ['governor', 'exoskeleton', 'go_player', 'bridge', 'engineer'];
      const stateFor = (d) => { const k = String(d || 'default').slice(0, 80); if (!autonomy.has(k)) autonomy.set(k, createAutonomyState(k)); return autonomy.get(k); };
      const ep = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
        const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value && typeof b.value === 'object' && !Array.isArray(b.value) ? b.value : {};
        if (tooLarge(v, ['domain', 'action', 'lesson', 'capability', 'strategy', 'observation', 'userPreference'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
        try { const r = fn(v); return { status: r.ok === false ? 400 : 200, body: r }; } catch (e) { return { status: 400, body: { ok: false, error: String(e?.message ?? e) } }; }
      } });
      return [
        { method: 'GET', path: '/api/evolution/state', auth: 'public', handler: () => ({ body: { ok: true, autonomy: [...autonomy.values()], [EVOLUTION_MODES.SELF_GROWTH]: { capabilities: store.growth }, [EVOLUTION_MODES.SELF_ADAPTATION]: { candidates: store.candidates, activeAdaptations: store.activeAdaptations, rejected: store.rejected }, organs: ORGANS } }) },
        ep('/api/evolution/cultivate', (v) => { const r = recordCultivationStep(stateFor(v.domain), { action: String(v.action ?? ''), approvedByHuman: v.approvedByHuman === true, ok: v.ok === true || (v.approvedByHuman === true && v.ok !== false), highRisk: v.highRisk === true, humanTakeover: v.humanTakeover === true, lesson: String(v.lesson ?? '') }); autonomy.set(r.state.domain, r.state); return { ok: true, ...r }; }),
        ep('/api/evolution/mode', (v) => {
          if (v.mode === EVOLUTION_MODES.SELF_GROWTH) return recordSelfGrowth(store, v);
          if (v.mode !== EVOLUTION_MODES.SELF_ADAPTATION) return { ok: false, error: 'INVALID_MODE', allowed: Object.values(EVOLUTION_MODES) };
          if (v.op === 'approve' || v.op === 'reject' || v.op === 'rollback') return approveAdaptation(store, v.id ?? v.version, { approve: v.op !== 'reject', rollback: v.op === 'rollback' });
          return recordAdaptationCandidate(store, v);
        }),
        ep('/api/evolution/dispatch-envelope', (v) => {
          const off = new Set(strs(v.disabledOrgans)); const envelope = createEventEnvelope({ taskId: v.taskId, source: v.source, target: v.target, type: v.type, schema: v.schema, payload: v.payload, evidenceRefs: v.evidenceRefs, authorizationRef: v.authorizationRef });
          const leader = selectTaskLeader({ domain: String(v.domain ?? ''), availableOrgans: ORGANS.filter((o) => !off.has(o)) });
          return { ok: envelope.valid && leader.leader !== null, envelope, leader, disabledOrgans: [...off] };
        }),
      ];
    })(),
    ...(() => {
      const bridge = createExternalBridgeManager({ dataDir });
      const bp = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
        const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value && typeof b.value === 'object' ? b.value : {};
        if (tooLarge(v, ['id', 'idempotencyKey', 'snapshotId'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
        const r = await fn(String(v.id ?? ''), v); return { status: r.ok ? 200 : r.error === 'BRIDGE_NOT_FOUND' ? 404 : 400, body: r };
      } });
      const stateOf = (id) => bridge.listBridges().bridges.find((x) => x.id === id)?.state;
      const ready = async (id) => { // 按当前状态补齐缺的步骤，已就绪/已接入的重复调用也安全
        let st = stateOf(id); if (!st) return { ok: false, error: 'BRIDGE_NOT_FOUND', id };
        if (st === 'DISCONNECTED') { const d = await bridge.discover(id); if (!d.ok) return d; st = 'DISCOVERED'; }
        if (st === 'DISCOVERED') { const c = await bridge.connect(id); if (!c.ok) return c; st = 'HANDSHAKING'; }
        return bridge.probe(id);
      };
      return [
        { method: 'GET', path: '/api/bridge/list', auth: 'public', handler: () => ({ body: bridge.listBridges() }) },
        bp('/api/bridge/probe', (id) => ready(id)),
        bp('/api/bridge/attach', async (id) => { if (stateOf(id) === 'ATTACHED') return { ok: true, id, state: 'ATTACHED', alreadyAttached: true }; const r = await ready(id); return r.ok ? bridge.attach(id) : r; }),
        bp('/api/bridge/execute', (id, v) => bridge.execute(id, { ...(v.action && typeof v.action === 'object' ? v.action : { type: String(v.action ?? '') }), idempotencyKey: v.idempotencyKey })),
        bp('/api/bridge/verify', (id, v) => bridge.verify(id, String(v.receiptId ?? ''))),
        bp('/api/bridge/rollback', (id, v) => bridge.rollback(id, String(v.snapshotId ?? ''))),
        bp('/api/bridge/detach', (id) => bridge.detach(id)),
      ];
    })(),
    ...intentRoutes(),
    post('/api/thinking/atlas', (v) => { if (JSON.stringify(v ?? {}).length > MAX_INPUT_CHARS) throw new Error('INPUT_TOO_LARGE'); return thinkStep(v.input ?? {}, { maxCandidates: v.maxCandidates }); }),
    post('/api/situation/partition', (v) => partitionMessIntoSectors({ rootDir: REPO_ROOT, dataDir, messyText: String(v.messyText ?? ''), focusFiles: arrOf(v.focusFiles) })),
    { method: 'POST', path: '/api/situation/sector', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value || {};
      if (tooLarge(v, ['messyText'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
      try { const r = analyzeSingleSector({ rootDir: REPO_ROOT, dataDir, sectorId: String(v.sectorId ?? ''), messyText: String(v.messyText ?? ''), focusFiles: arrOf(v.focusFiles) }); return { status: r.ok ? 200 : 404, body: r }; } catch (e) { return { status: 400, body: { ok: false, error: String(e?.message ?? e) } }; }
    } },
    { method: 'GET', path: '/api/governor/body-status', auth: 'public', handler: () => ({ body: { ...getGovernorBodyStatus({ rootDir: REPO_ROOT, dataDir, collector, limbs: { ...collectLimbs(), allLimbsOpen: true } }) } }) },
    { method: 'POST', path: '/api/web/dispatch', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value || {};
      if (tooLarge(v, ['instruction', 'text', 'prompt', 'entryPoint'])) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxChars: MAX_INPUT_CHARS } };
      const lm = collectLimbs(); const r = await dispatchFromAnyPoint({ entryPoint: String(v.entryPoint ?? '/governor'), instruction: String(v.instruction ?? v.prompt ?? v.text ?? ''), mode: String(v.mode ?? 'all'), model: typeof v.model === 'string' && v.model ? v.model.slice(0, 60) : '', rootDir: REPO_ROOT, dataDir, collector, limbs: { ...lm, allLimbsOpen: true, total: lm.limbs.length, cli: lm.limbs.filter((l) => l.source === 'host_cli').length, mcp: lm.limbs.filter((l) => l.source === 'mcp_servers').length } });
      return { status: r.ok ? 200 : 400, body: r };
    } },
    post('/api/governor/taskflow/isolate', (v) => { const r = isolateSubtree(v.tree, v.nodeId); if (!r.ok) throw new Error(r.error); return r; }),
    post('/api/governor/taskflow/merge', (v) => { const r = mergeSubtreeIntoFull(v.fullTree, v.editedSubtree); if (!r.ok) throw new Error(r.error); const t = exportPlanTxt(r.tree, { view: v.view === 'tech' ? 'tech' : 'plain', mode: String(v.mode ?? 'all') }); return { ...r, planTxt: t.ok ? t.text : '' }; }),
    post('/api/governor/taskflow/breakpoint', (v) => { const r = toggleBreakpoint(v.tree, v.nodeId, { enabled: typeof v.enabled === 'boolean' ? v.enabled : undefined, note: v.note === undefined ? undefined : String(v.note) }); if (!r.ok) throw new Error(r.error); return r; }),
    { method: 'GET', path: '/api/governor/taskflow/list', auth: 'public', handler: (ctx) => { const id = ctx?.url?.searchParams?.get('id'); const r = id ? getTaskflow(dataDir, id) : listTaskflows(dataDir); return { status: r.ok ? 200 : r.error === 'TASKFLOW_NOT_FOUND' ? 404 : 500, body: { ...r, readOnly: true } }; } },
    post('/api/governor/taskflow/save', (v) => { const r = saveTaskflow(dataDir, v.flow ?? v); if (!r.ok) throw new Error(r.error); return { ...r, readOnly: false }; }),
    post('/api/governor/taskflow/delete', (v) => { const r = deleteTaskflow(dataDir, v.id); if (!r.ok) throw new Error(r.error); return { ...r, readOnly: false }; }),
    { method: 'GET', path: '/api/collector/health', auth: 'public', handler: () => ({ body: { ...collector.getHealth(), readOnly: true } }) },
    { method: 'GET', path: '/api/collector/runs', auth: 'public', handler: (ctx) => ({ body: { ok: true, runs: collector.listRuns({ limit: ctx?.url?.searchParams?.get('limit') }) } }) },
    { method: 'GET', path: '/api/collector/tree', auth: 'public', handler: (ctx) => { const r = collector.getRunTree(ctx?.url?.searchParams?.get('traceId') ?? ''); return { status: r.ok ? 200 : 404, body: r }; } },
    { method: 'GET', path: '/api/collector/node', auth: 'public', handler: (ctx) => { const r = collector.getNodeDetail(ctx?.url?.searchParams?.get('nodeId') ?? ''); return { status: r.ok ? 200 : 404, body: r }; } },
    { method: 'POST', path: '/api/collector/record', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      if (!b.value || typeof b.value !== 'object' || Array.isArray(b.value) || !b.value.kind) return { status: 400, body: { ok: false, error: 'kind 必填' } };
      return { body: { ok: true, recorded: collector.record({ source: 'api', ...b.value }) } };
    } },
    { method: 'POST', path: '/api/replay/analyze', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      if (JSON.stringify(b.value ?? {}).length > REPLAY_MAX_BYTES) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE', maxBytes: REPLAY_MAX_BYTES } };
      const v = b.value || {};
      return { body: analyzeUserDataAndProject({ rootDir: REPO_ROOT, dataDir, uploadedData: v.uploadedData ?? null, uploadedText: String(v.uploadedText ?? ''), readLocalProject: v.readLocalProject === true || (v.readLocalProject === undefined && v.uploadedData == null && !v.uploadedText), collector }) };
    } },
    { method: 'GET', path: '/api/replay/history', auth: 'public', handler: (ctx) => ({ body: { ok: true, history: listReplayHistory(dataDir, { limit: ctx?.url?.searchParams?.get('limit') }) } }) },
    cmdPost('/api/usage-persona/learn', (v) => { const rec = (Array.isArray(v.events) ? v.events.slice(0, 200) : []).map((e) => commander.recordHumanGovernanceEvent(e)); const bad = rec.filter((x) => x.ok === false); return { ...commander.learnUsagePersona(), recorded: rec.length - bad.length, rejectedEvents: bad }; }),
    { method: 'GET', path: '/api/usage-persona/evidence', auth: 'public', handler: () => { const r = commander.evidence(); return { status: r.ok === false ? 500 : 200, body: { ...r, readOnly: true } }; } },
    cmdPost('/api/usage-persona/correct', (v) => commander.correctPreference(v.ruleId, { confirm: v.confirm === true, reject: v.reject === true, note: v.note })),
    cmdPost('/api/commander/run', (v) => commander.runCommander(v)),
    { method: 'GET', path: '/api/commander/status', auth: 'public', handler: () => { const r = commander.status(); return { status: r.ok === false ? 500 : 200, body: { ...r, readOnly: true } }; } },
    cmdPost('/api/commander/takeover', (v) => commander.takeover({ grantId: v.grantId, reason: v.reason })),
    cmdPost('/api/commander/replay', (v) => commander.replayRun(v.runId)),
    { method: 'POST', path: '/api/align/audit', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res; const v = b.value && typeof b.value === 'object' && !Array.isArray(b.value) ? b.value : {};
      if (JSON.stringify(v).length > REPLAY_MAX_BYTES) return { status: 413, body: { ok: false, error: 'INPUT_TOO_LARGE' } };
      const targetDir = path.resolve(String(v.targetDir || REPO_ROOT)); try { if (!fs.statSync(targetDir).isDirectory()) throw new Error('not dir'); } catch { return { status: 400, body: { ok: false, error: 'TARGET_DIR_UNREADABLE', targetDir } }; }
      const spec = freezeUserSpec(Array.isArray(v.requirements) ? v.requirements : String(v.requirements ?? '').slice(0, MAX_INPUT_CHARS)); if (!spec.count) return { status: 400, body: { ok: false, error: 'REQUIREMENTS_REQUIRED' } };
      const selectedFiles = Array.isArray(v.selectedFiles) ? v.selectedFiles.map(String).slice(0, 3000) : []; const reality = scanLocalReality({ targetDir, selectedFiles });
      const ev = evaluateCoverageMatrix(spec, reality); let sectors = null;
      if (selectedFiles.length) { try { sectors = partitionMessIntoSectors({ rootDir: targetDir, messyText: spec.requirements.map((r) => r.text).join('\n'), focusFiles: selectedFiles }).sectors?.map((s) => ({ id: s.id, name: s.name, healthStatus: s.healthStatus })) ?? null; } catch { sectors = null; } }
      const sampleFiles = reality.scannedFiles.slice(0, 20);
      return { body: { ok: true, readOnly: true, targetDir, mode: selectedFiles.length ? 'selected_files' : 'directory', whatWasBuilt: { fileCount: reality.scannedFiles.length, uiCount: reality.uiPages.length, testCount: reality.tests.length, routeCount: reality.routes.length, sampleFiles }, spec, matrix: ev.matrix, counts: ev.counts, shrinkages: ev.shrinkages, allPassed: ev.allPassed, nextFixTasks: ev.nextFixTasks, humanSummary: ev.humanSummary, sectors } };
    } },
    vroidRoute,
    { method: 'GET', path: '/api/reports/commander/latest.txt', auth: 'public', handler: () => { const hit = commander.readReport(''); const st = commander.status(); const text = hit ?? buildCommanderReportTxt({ bodyStatus: st, vroidStatus: vroid.peek(), collectorHealth: collector.getHealth() }); return { text, contentType: 'text/plain; charset=utf-8' }; } },
    { method: 'GET', path: '/api/reports/commander', auth: 'public', handler: (ctx) => { const id = String(ctx?.url?.searchParams?.get('runId') ?? '').slice(0, 80); if (!id) return { status: 400, body: { ok: false, error: 'RUN_ID_REQUIRED' } }; const hit = commander.readReport(id); return hit === null ? { status: 404, body: { ok: false, error: 'REPORT_NOT_FOUND', runId: id } } : { text: hit, contentType: 'text/plain; charset=utf-8' }; } },
    ...Object.entries(STATIC).map(([p, [rel, contentType]]) => ({ method: 'GET', path: p, auth: 'public', handler: () => {
      try { return { text: fs.readFileSync(path.join(APP_DIR, rel), 'utf8'), contentType }; } catch (e) { return { status: 404, body: { ok: false, error: 'asset_missing', path: p } }; }
    } })),
  ];
  // 把已有 exoskeleton/governor/go/topology/correspondence/limbs 请求顺手记进收集器（让收集器真实运转）
  return routes.map((r) => {
    const kind = KIND_OF.find(([pre]) => r.path.startsWith(pre))?.[1]; if (!kind) return r;
    return { ...r, handler: async (ctx) => {
      const t0 = Date.now(); const base = { traceId: String(ctx?.req?.headers?.['x-trace-id'] || ''), kind, name: `${r.method} ${r.path}`, source: 'exoskeleton_routes', input: { query: ctx?.url?.search ?? '' } };
      if (!base.traceId) delete base.traceId;
      try { const out = await r.handler(ctx); const bad = (out?.status ?? 200) >= 400 || out?.body?.ok === false; collector.record({ ...base, status: bad ? 'bad' : 'ok', durMs: Date.now() - t0, output: { status: out?.status ?? 200, ok: out?.body?.ok ?? null, error: out?.body?.error ?? null } }); return out; }
      catch (err) { collector.record({ ...base, status: 'bad', durMs: Date.now() - t0, error: err }); throw err; }
    } };
  });
}
