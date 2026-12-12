// cage-app/web_body_dispatch.mjs — 统御官身体全知汇报 + 任意点全网全肢体调度（零外部依赖，只读：不删肢体、不改工具）
// getGovernorBodyStatus：立体网铺点 + 全量自由肢体 + 收集器 10 类节点 + 活跃模型 + 最近异常 → 人话总览
// dispatchFromAnyPoint：任意入口（页面或仓内代码节点）输入指令 → 活动空间 + Mode 译码 + 棋手自省 + DeepSeek 经笼子方案 + 全程记账
import fs from 'node:fs';
import path from 'node:path';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { loadMcpServers } from './mcp_bridge.mjs';
import { createTopologyFiber, measureBoundaryFlow } from './topology_fiber.mjs';
import { propagateCausalRipple, computeHolonEnvelope } from './multiscale_navigator.mjs';
import { createExoskeletonRegistry, translateUtteranceToContract, runTranslationMode } from '../core/cognitive_exoskeleton.mjs';
import { auditOwnThinking } from '../core/go_player_loop.mjs';
import { thinkStep } from '../core/human_thinking_atlas.mjs';
import { generatePlanViaCage } from './governor_taskflow_studio.mjs';
import { gatherContext } from './smart_context_engine.mjs';
import { getActiveModelChoice } from './model_health_engine.mjs';

const MODES = ['intent', 'consequence', 'epistemic', 'perspective', 'rectify'];
const MAX_INSTR = 16384; const TAIL_BYTES = 64 * 1024;
const short = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const safe = (fn, fallback) => { try { return fn(); } catch (e) { return { ...fallback, error: short(e?.message ?? e) }; } };

/** 本机 CLI + MCP 注册表 + 内置检索肢体：全部开放，不过滤。 */
function gatherLimbs(rootDir, dataDir) {
  const limbs = []; const sourceErrors = [];
  try { for (const t of detectHostTools().tools ?? []) if (t?.available !== false) limbs.push({ id: `cli:${t.id}`, name: t.id, source: 'host_cli' }); } catch (e) { sourceErrors.push(`host_cli:${short(e?.message ?? e)}`); }
  try { for (const s of loadMcpServers(dataDir)) limbs.push({ id: `mcp:${s.id}`, name: s.id, source: 'mcp_servers' }); } catch (e) { sourceErrors.push(`mcp:${short(e?.message ?? e)}`); }
  limbs.push({ id: 'retrieval:cockpit_search', name: 'cockpit_search', source: 'retrieval', classes: ['perceive', 'reflect'] });
  return limbMetrics(limbs, sourceErrors);
}
/** 诚实肢体指标：registeredCount=MCP 注册数，liveAvailableCount=本机探测到的 CLI + 内置检索数；allLimbsOpen 只在无来源错误或至少有肢体时为真。 */
function limbMetrics(list, sourceErrors) {
  const count = (src) => list.filter((l) => l.source === src).length;
  return { toolsUntouched: true, registeredCount: count('mcp_servers'), liveAvailableCount: count('host_cli') + count('retrieval'), cli: count('host_cli'), mcp: count('mcp_servers'), total: list.length, sourceErrors, allLimbsOpen: sourceErrors.length === 0 || list.length > 0, limbs: list };
}

/** 规整外部传入的肢体信息：collectLimbs() 只返回 { limbs, sourceErrors }，total/cli/mcp 一律由 limbs 数组真实统计，绝不信任缺失或非法的外传计数。 */
function normalizeLimbs(limbs, rootDir, dataDir) {
  if (!limbs || !Array.isArray(limbs.limbs)) return gatherLimbs(rootDir, dataDir);
  const list = limbs.limbs.filter((l) => l && typeof l === 'object');
  return limbMetrics(list, Array.isArray(limbs.sourceErrors) ? limbs.sourceErrors : []);
}

/** 读 collector_events.jsonl 尾部（有界），汇总最近 bad/warn 事件。 */
function recentFaults(dataDir, limit = 5) {
  if (!dataDir) return { status: 'uncollected', items: [], error: null };
  const file = path.join(dataDir, 'collector_events.jsonl'); let fd;
  if (!fs.existsSync(file)) return { status: 'uncollected', items: [], error: null };
  try {
    fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; const len = Math.min(size, TAIL_BYTES); const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean); if (size > len) lines.shift(); // 首行可能被截断
    const out = [];
    for (const l of lines) { try { const r = JSON.parse(l); if (r.status === 'bad' || r.status === 'warn') out.push({ ts: r.ts, kind: r.kind, name: short(r.name, 80), status: r.status, error: short(r.error, 160) }); } catch { /* 坏行跳过 */ }
    }
    return { status: 'ok', items: out.slice(-limit), error: null };
  } catch (e) { return { status: 'read_error', items: [], error: short(e?.message ?? e) }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

/** 统御官身体全知汇报：每个器官一段真实运行态；任一器官失败只标 error，不影响其他器官。 */
export function getGovernorBodyStatus({ rootDir, dataDir, collector = null, limbs = null } = {}) {
  const root = path.resolve(rootDir ?? '.');
  const limbInfo = normalizeLimbs(limbs, root, dataDir);
  const fiber = createTopologyFiber({ rootDir: root, dataDir, limbProvider: () => limbInfo.limbs });
  const web = safe(() => { const w = fiber.plantSentinelWeb(root); return { coveredRatio: w.coveredRatio, seededRatio: w.seededRatio, sentinelCount: w.sentinelCount, trueIslands: w.trueIslands, totalNodes: w.totalNodes, edgeCount: w.edgeCount }; }, { coveredRatio: null, trueIslands: [] });
  const flow = safe(() => { const f = measureBoundaryFlow(root, { dataDir }); return { inBubble: f.inBubble ?? null, boundary: f.boundary ?? null, summary: short(f.summary ?? f.humanSummary ?? '') }; }, {});
  const health = safe(() => collector?.getHealth?.() ?? null, null);
  const model = safe(() => getActiveModelChoice(dataDir), { ok: false, active: null });
  const faultInfo = recentFaults(dataDir); const faults = faultInfo.items;
  const blind = [];
  if (web.coveredRatio !== 1) blind.push(`立体网铺点只覆盖 ${web.coveredRatio == null ? '未知' : Math.round(web.coveredRatio * 1000) / 10 + '%'}`);
  if (web.trueIslands?.length) blind.push(`${web.trueIslands.length} 个真孤岛节点`);
  if (health?.missingKinds?.length) blind.push(`收集器还没见过：${health.missingKinds.join('、')}`);
  if (limbInfo.sourceErrors?.length) blind.push(`肢体来源异常 ${limbInfo.sourceErrors.length} 处`);
  const humanSummary = [
    `立体网铺点覆盖 ${web.coveredRatio == null ? '未知' : Math.round(web.coveredRatio * 1000) / 10 + '%'}（共 ${web.totalNodes ?? '?'} 个节点，真孤岛 ${web.trueIslands?.length ?? 0} 个）。`,
    `自由肢体${limbInfo.allLimbsOpen ? '全部开放' : '来源有异常且一个都没取到'}，共 ${limbInfo.total} 个（本机命令行 ${limbInfo.cli}、MCP ${limbInfo.mcp}）。`,
    health ? `数据收集器已记 ${health.totalRecorded} 条，10 类节点已覆盖 ${health.coveredKinds?.length ?? 0} 类。` : '当前没有接数据收集器。',
    `当前模型：${model.active?.model ?? model.active?.id ?? '未手动切换（走默认）'}。`,
    faultInfo.status === 'read_error' ? `最近异常读取失败：${faultInfo.error}。` : faultInfo.status === 'uncollected' ? '最近异常尚未采集（没有收集器文件）。' : faults.length ? `最近有 ${faults.length} 条异常，最新一条：${faults[faults.length - 1].name} ${faults[faults.length - 1].error}。` : '最近没有记录到异常。',
    blind.length ? `盲点：${blind.join('；')}。` : '没有发现盲点。',
  ].join('');
  return { ok: true, readOnly: true, web, flow, limbs: { toolsUntouched: true, registeredCount: limbInfo.registeredCount, liveAvailableCount: limbInfo.liveAvailableCount, allLimbsOpen: limbInfo.allLimbsOpen, total: limbInfo.total, cli: limbInfo.cli, mcp: limbInfo.mcp, sourceErrors: limbInfo.sourceErrors }, collector: health, model, recentFaults: faults, recentFaultsStatus: faultInfo.status, recentFaultsError: faultInfo.error, blindSpots: blind, humanSummary };
}

const isRepoNode = (root, p) => { const s = String(p ?? '').trim(); if (!s || s.startsWith('/') || /^[a-z]+:/i.test(s)) return false; const abs = path.resolve(root, s); const rel = path.relative(root, abs); return !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(abs) && fs.statSync(abs).isFile(); };
const guessNode = (root, text) => { for (const m of String(text).matchAll(/[\w./-]+\.(?:mjs|js)\b/g)) if (isRepoNode(root, m[0])) return m[0].replace(/^\.\//, ''); return null; };

/** 对外只给精简视图：世界快照里的全量文件/路由清单留在宿主内部，不原样回传。 */
const smartContextView = (c) => { if (!c || c.ok !== true) return c ?? null; const { worldSnapshot, ...rest } = c; return { ...rest, worldSnapshot: { files: worldSnapshot.files.length, routes: worldSnapshot.routes.length, allowedDeps: worldSnapshot.allowedDeps } }; };

/** 任意点输入指令 = 调动全网：活动空间 + Mode 译码 + 棋手自省 + DeepSeek 经笼子方案 + 全程记账。 */
export async function dispatchFromAnyPoint({ entryPoint = '/governor', instruction = '', mode = 'all', model = '', rootDir, dataDir, collector = null, fetchImpl = globalThis.fetch, limbs = null } = {}) {
  const root = path.resolve(rootDir ?? '.'); const text = String(instruction ?? '').trim().slice(0, MAX_INSTR);
  if (!text) return { ok: false, error: 'EMPTY_INSTRUCTION' };
  if (dataDir) { let st = null; let corruptSov = false; try { st = JSON.parse(fs.readFileSync(path.join(path.resolve(dataDir), 'commander_state.json'), 'utf8')); if (st === null || typeof st !== 'object' || Array.isArray(st)) corruptSov = true; } catch (e) { if (e?.code !== 'ENOENT') corruptSov = true; /* 仅 ENOENT=无主权账本保持原行为；损坏/不可读一律 fail-closed */ }
    if (corruptSov) return { ok: false, state: 'HALTED_BY_CORRUPT_SOVEREIGNTY', executed: false, error: 'CORRUPT_SOVEREIGNTY_STATE', reason: '主权账本 commander_state.json 损坏，fail-closed 阻断自动派发' };
    if (st?.takenOver === true) return { ok: false, state: 'HALTED_BY_HUMAN', executed: false, error: 'HUMAN_EMERGENCY_STOP_ACTIVE', reason: '人类已一键接管/紧急停止，停止自动派发' }; } // 实时读盘的人类紧停
  const entry = String(entryPoint ?? '/governor').trim().slice(0, 300) || '/governor'; const modeId = MODES.includes(mode) ? mode : 'all';
  const t0 = Date.now(); const traceId = `web-${t0.toString(36)}-${Math.random().toString(36).slice(2, 7)}`; const organs = []; let parentId = null;
  const step = (kind, name, fn, summarize) => { // 每个器官一步：失败只标 bad，不中断全网调度
    const s = Date.now(); let out; let err = null;
    try { out = fn(); } catch (e) { err = e; out = { error: short(e?.message ?? e) }; }
    const finish = (o) => { const status = err ? 'bad' : (o && (o.ok === false || o.error)) ? 'bad' : (o && o.source === 'local_fallback') ? 'warn' : 'ok'; const rec = safeRecord({ traceId, parentId, kind, name, status, durMs: Date.now() - s, source: 'web_body_dispatch', input: { entryPoint: entry, instruction: short(text, 300) }, output: summarize ? summarize(o) : null, error: err }); if (rec?.nodeId) parentId = rec.nodeId; organs.push({ kind, name, status, durMs: Date.now() - s }); return o; };
    return out && typeof out.then === 'function' ? out.then(finish, (e) => { err = e; return finish({ error: short(e?.message ?? e) }); }) : finish(out);
  };
  const limbInfo = normalizeLimbs(limbs, root, dataDir); const collectorErrors = [];
  const safeRecord = (evt) => { try { return collector?.record?.(evt); } catch (e) { collectorErrors.push(short(e?.message ?? e)); return null; } };
  let resolvedModel = String(model ?? '').trim(); let modelSource = 'explicit';
  if (!resolvedModel) { const ch = safe(() => getActiveModelChoice(dataDir), { ok: false, active: null }); const a = ch?.active; const m = ch?.ok ? String(a?.model ?? a?.id ?? '').trim() : ''; if (m) { resolvedModel = m; modelSource = 'active_choice'; } else { resolvedModel = 'deepseek-chat'; modelSource = 'default'; } }
  step('ingress', `入口 ${entry}`, () => ({ entry }), () => ({ entry, chars: text.length }));
  const node = isRepoNode(root, entry) ? entry.replace(/^\.\//, '') : guessNode(root, text);
  const activitySpace = step('tool_limb', '全量自由肢体 + 因果活动空间', () => ({
    allLimbsOpen: true, entryKind: isRepoNode(root, entry) ? 'repo_node' : node ? 'located_by_instruction' : 'page_or_global', node,
    holon: node ? safe(() => computeHolonEnvelope(root, node, { horizon: 3 }), { ok: false }) : null,
    ripple: node ? safe(() => propagateCausalRipple(root, node, { maxHops: 3 }), { ok: false }) : null,
    flow: node ? null : safe(() => { const f = measureBoundaryFlow(root, { dataDir }); return { summary: short(f.summary ?? f.humanSummary ?? '') || '全局包络' }; }, {}),
  }), (a) => ({ node: a.node, entryKind: a.entryKind, limbs: limbInfo.total }));
  const registry = createExoskeletonRegistry();
  const governorTranslation = step('governor', '统御官分 Mode 译码', () => {
    const contract = translateUtteranceToContract({ utterance: text, userTaboos: [], availableLimbs: limbInfo.limbs, registry });
    const input = { text, userTaboos: [], availableLimbs: limbInfo.limbs };
    const modes = modeId === 'all' ? MODES : [modeId];
    return { mode: modeId, contract, outputs: Object.fromEntries(modes.map((m) => [m, runTranslationMode(m, input, registry).output])) };
  }, (g) => ({ mode: g.mode, modes: Object.keys(g.outputs ?? {}) }));
  const traceEvents = (() => { try { return (collector?.recent?.(50) ?? []).map((e) => ({ type: String(e.kind ?? ''), tool: String(e.name ?? ''), target: e.name, ok: e.status !== 'bad' })); } catch (e) { collectorErrors.push(short(e?.message ?? e)); return []; } })();
  const thinkingAudit = step('go_player', '棋手一念自省', () => auditOwnThinking({ reasoning: text, userGoal: text, traceEvents }), (a) => ({ ok: a?.ok ?? null, keys: Object.keys(a ?? {}).slice(0, 8) }));
  const thinkingAtlas = step('thinking_atlas', '思维地图：看小诊断 + 规律生创', () => thinkStep({ goal: text, currentScope: node ? [node] : [entry], affectedTargets: node ? [node] : [], actions: [{ kind: 'plan' }] }, { maxCandidates: 8 }), (t) => ({ verdict: t.verdict, narrowedProblem: t.narrowedProblem, errors: t.diagnosis.errorCount }));
  const smartContext = step('tool_limb', '个性化 Repo Map + 真实工具回执', () => gatherContext({ task: text, rootDir: root, dataDir, tokenBudget: 4000 }), (c) => ({ ok: c?.ok ?? null, levels: c?.levelsRead, stop: c?.stopReason, tokens: c?.usage?.estimatedTokens }));
  const plan = await step('exoskeleton', 'DeepSeek 经笼子生成深度方案', () => generatePlanViaCage({ prompt: text, mode: modeId, model: resolvedModel, rootDir: root, fetchImpl, contextBundle: { activitySpace, governorTranslation, thinkingAudit, thinkingAtlas: { narrowedProblem: thinkingAtlas.narrowedProblem, expandPlan: thinkingAtlas.expandPlan, candidates: thinkingAtlas.insights.candidates.slice(0, 8) }, smartContext, activeModel: resolvedModel } }), (p) => ({ source: p?.source, nodeCount: p?.nodeCount, ok: p?.ok }));
  const bodyStatus = step('collector', '身体全知汇报', () => getGovernorBodyStatus({ rootDir: root, dataDir, collector, limbs: limbInfo }), (b) => ({ coveredRatio: b?.web?.coveredRatio }));
  const ok = plan?.ok === true && organs.every((o) => o.status !== 'bad') && bodyStatus?.ok === true;
  return { ok, state: ok ? 'PLANNED' : 'FAILED', executed: false, entryPoint: entry, traceId, ms: Date.now() - t0, allLimbsOpen: limbInfo.allLimbsOpen, resolvedModel, modelSource, collectorErrors, activatedOrgans: organs, activitySpace, limbsSummary: { total: limbInfo.total, cli: limbInfo.cli, mcp: limbInfo.mcp, registeredCount: limbInfo.registeredCount, liveAvailableCount: limbInfo.liveAvailableCount, sourceErrors: limbInfo.sourceErrors }, governorTranslation, thinkingAudit, thinkingAtlas, smartContext: smartContextView(smartContext), truthGate: plan?.truthGate ?? null, plan, bodyStatus };
}
