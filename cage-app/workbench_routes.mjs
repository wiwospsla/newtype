// cage-app/workbench_routes.mjs — 工作台 / 治理 / 项目 / 任务等「控制平面」路由装配（从 proxy.mjs 抽离）
// proxy.mjs 只保留核心 AI API 转发网关；这里通过 registerWorkbenchRoutes(routeTable, deps) 把外围接口注册进同一张路由表。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchAndClassify } from './cockpit_search.mjs';
import { evaluateViewSense } from './view_sense_engine.mjs';
import { studioCatalog, runStudioNode } from './studio_catalog.mjs';
import { detectYonedaObstruction, enforceThinkingBeforeTool } from '../core/dimension_emergence.mjs';
import { getFullFeatureTree } from './feature_catalog.mjs';
import { compileWorkspaceSpec, runGovernorLiveReply, buildRoleWindowPlan } from './workspace_engine.mjs';
import { searchProjectByShape } from './shape_search_engine.mjs';
import { inferImplicature, enforceElevationGate } from '../core/commonsense_frame.mjs';
import { ARTIFACT_KINDS } from './artifact_store.mjs';
import { PROBES as RADAR_PROBES } from './capability_radar.mjs';
import { runExplorationStep, evaluateOrganPromotion } from '../core/exploration_gene.mjs';
import { buildSelfManifest } from '../tools/self_repurpose.mjs';
import { BUILTIN_ACTIONS } from './task_runner.mjs';
import { splitTaskFlow, recomposeTaskFlow, buildPartialRerun, flowToTaskSteps } from './task_flow_composer.mjs';
import { redactSecrets } from './security_control_plane.mjs';
import { auditProjectSecurity } from '../core/project_security_policy.mjs';
import { buildExoskeletonRoutes } from './exoskeleton_routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function registerWorkbenchRoutes(routeTable, deps) {
  const { dataDir, readJsonBody, csrfViolation, humanCockpit, activeViewLoop, policyPlane, statePlane, artifactStore, behaviorComposer, goodViewHub, userPersonaStore, cartridgeCrystallizer, conduitRouter, experienceSkeptic, capabilityRadar, hierGovernor, buildLiveViews, radarRunnerFactory, projectRegistry, taskRunner, securityPlane, l2Runtime } = deps;
  const projectRoutes = buildProjectTaskRoutes({ readJsonBody, projectRegistry, taskRunner });
  const securityRoutes = securityPlane ? buildSecurityRoutes({ readJsonBody, securityPlane }) : [];
  const l2Routes = l2Runtime ? buildL2RuntimeRoutes({ dataDir, l2Runtime }) : [];
  routeTable.add([
  ...l2Routes,
  ...buildExoskeletonRoutes({ dataDir, readJsonBody, projectRegistry }), // 认知外骨骼：translate / self-check / limbs catalog
  // 人类驾驶舱：总览与目的预检只读（免口令，绝不写本体）；确认 / 撤销走 wardenTokenOk（auth:'admin'）+ CSRF
  { method: 'GET', path: '/api/cockpit/overview', auth: 'public', handler: (ctx) => {
    const q = ctx?.url?.searchParams; const list = (k) => String(q?.get(k) || '').split(',').map((s) => s.trim()).filter(Boolean);
    const locks = list('locks').map((s) => { const [from, to] = s.split('>'); return { from, to, kind: 'depends' }; });
    return { body: humanCockpit.buildOverview({ purpose: String(q?.get('purpose') || ''), desiredEntities: list('desired'), actualEntities: list('actual'), locks }) };
  } },
  // 综合搜索与智能分类：免口令只读（只读三份经验/教训/规则文件）
  { method: 'GET', path: '/api/cockpit/search', auth: 'public', handler: (ctx) => {
    const q = ctx?.url?.searchParams; const g = (k) => q?.get(k) ?? undefined;
    return { body: searchAndClassify(dataDir, { q: g('q'), kind: g('kind'), scene: g('scene'), severity: g('severity'), lengthBucket: g('lengthBucket'), cleanOnly: g('cleanOnly'), sort: g('sort'), page: g('page'), pageSize: g('pageSize') }) };
  } },
  // 全项目好视图形状查找（免口令只读）：默认 sub 搜同类坑，eq 找同构模块
  { method: 'POST', path: '/api/search/shape', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    return { body: searchProjectByShape({ rootDir, dataDir, queryFeatures: Array.isArray(v.queryFeatures) ? v.queryFeatures.map(String) : [], queryVector: v.queryVector && typeof v.queryVector === 'object' ? v.queryVector : {}, mode: v.mode === 'eq' ? 'eq' : 'sub', minScore: Number.isFinite(Number(v.minScore)) ? Number(v.minScore) : 0.5, limit: Number(v.limit) || 30 }) };
  } },
  // 常识框与话外之意提炼（免口令只读）：可选带 proposal 过上升思维门禁
  { method: 'POST', path: '/api/commonsense/infer', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    const inf = inferImplicature({ utterance: String(v.utterance || v.text || '').slice(0, 4000), views: Array.isArray(v.views) ? v.views : [], userProfile: v.userProfile || {}, projectLayout: v.projectLayout || {} });
    return { body: { ...inf, elevation: enforceElevationGate(v.proposal || {}) } };
  } },
  // 好视图神经拓扑感官：GET 从 4 个真实平面组装 intent/struct/runtime/memory 四视图（只读，不写盘）；POST 允许传入自定义 views/probes 现场推演
  { method: 'GET', path: '/api/cockpit/views', auth: 'public', handler: () => ({ body: evaluateViewSense({ views: buildLiveViews(), tau: 0.7 }) }) },
  { method: 'POST', path: '/api/cockpit/views', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    return { body: evaluateViewSense({ views: Array.isArray(v.views) ? v.views : [], probes: v.probes, tau: v.tau, c0: v.c0, previousSnapshot: v.previousSnapshot ?? null, targets: v.targets, bridges: v.bridges }) };
  } },
  // 主动谦卑试探：POST 跑一轮（免口令，只读推演，不写本体）；GET 只读返回最新一帧 4 感
  // 探索基因：免口令只读推演。grow 按 V 算三态人格并选反贪婪动作（可选新器官晋升裁决）；status 返回最新一轮探索基因态与人格分布
  { method: 'POST', path: '/api/exploration/grow', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    const step = runExplorationStep({ q: v.q, gaps: v.gaps, D: v.D, candidates: v.candidates, triedIds: v.triedIds });
    const organ = v.organStats && typeof v.organStats === 'object' ? evaluateOrganPromotion(v.organStats) : null;
    return { body: { ok: true, explorationGene: step, ...step, organPromotion: organ } };
  } },
  // 通用行为编排：免口令。compose 把任意现实行为拆成能力需求、招募积木真实执行、有空缺则自生长并持久化；skills 列出积木、自生长技能与 core 零孤岛统计
  { method: 'POST', path: '/api/behavior/compose', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    return { body: behaviorComposer.composeAndRun({ behavior: v.behavior, requiredCapabilities: v.requiredCapabilities, context: v.context, allowAutogrow: v.allowAutogrow !== false, probeStats: v.probeStats, thoughtFrame: v.thoughtFrame, axisCollisions: v.axisCollisions }) };
  } },
  // 维度涌现与思维先于工具门禁：免口令。可只检测 Yoneda 障碍（detectOnly）、涌现新轴并持久化、或只校验 thoughtFrame
  { method: 'POST', path: '/api/world/emerge-dimension', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    const body = { ok: true };
    if (v.thoughtFrame !== undefined) {
      body.thinkingGate = enforceThinkingBeforeTool(v.thoughtFrame);
      if (!body.thinkingGate.ok) { body.ok = false; body.verdict = body.thinkingGate.verdict; body.missing = body.thinkingGate.missing; return { status: 422, body }; }
    }
    if (v.axisA !== undefined || v.axisB !== undefined) {
      body.obstruction = detectYonedaObstruction({ axisA: v.axisA, axisB: v.axisB, observations: v.observations, residualThreshold: v.residualThreshold });
      if (v.detectOnly !== true) body.emergence = behaviorComposer.emergeAndPersist({ axisA: v.axisA, axisB: v.axisB, observations: v.observations, criticalStack: v.criticalStack, residualThreshold: v.residualThreshold, proposedName: v.proposedName });
    }
    return { body };
  } },
  // 好视图 8 算子 + 边界定位（免口令）：不给 opName = 机会主义按需唤醒；给 opName = 点名单个算子；返回汇总 actionSignals 与可注入 injectPrompt
  { method: 'POST', path: '/api/world/goodview-ops', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    const r = goodViewHub.evaluateSituation({ boundary: v.boundary, state: v.state, situation: v.situation, opName: v.opName, opArgs: v.opArgs, nowMs: v.nowMs, observedAtMs: v.observedAtMs });
    return { status: r.ok ? 200 : 400, body: r };
  } },
  // 本地用户画像（免口令）：口癖/爱好/沟通风格 + 双层熟悉度；DELETE 一键清空
  { method: 'GET', path: '/api/user/persona', auth: 'public', handler: () => ({ body: userPersonaStore.getPersona() }) },
  { method: 'POST', path: '/api/user/persona', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {};
    if (typeof v.utterance === 'string') { const r = userPersonaStore.observeUtterance(v.utterance); return { status: r.ok ? 200 : 400, body: r }; }
    const r = userPersonaStore.updatePersona(v.patch ?? v); return { status: r.ok ? 200 : 500, body: r };
  } },
  { method: 'DELETE', path: '/api/user/persona', auth: 'public', handler: () => { const r = userPersonaStore.clearPersona(); return { status: r.ok ? 200 : 500, body: r }; } },
  // 产出结晶卡带（免口令）
  { method: 'POST', path: '/api/cartridge/crystallize', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const r = cartridgeCrystallizer.crystallize({ title: v.title, output: v.output, tags: v.tags, source: v.source });
    return { status: r.ok ? 200 : 400, body: r };
  } },
  { method: 'GET', path: '/api/cartridge/list', auth: 'public', handler: (ctx) => ({ body: cartridgeCrystallizer.listCartridges({ q: String(ctx?.url?.searchParams?.get('q') || '') }) }) },
  { method: 'GET', path: '/api/cartridge/boost-prompt', auth: 'public', handler: (ctx) => { const q = ctx?.url?.searchParams; return { body: cartridgeCrystallizer.buildWeakAiBoostPrompt({ goal: String(q?.get('goal') || ''), ids: String(q?.get('ids') || '').split(',').filter(Boolean) }) }; } },
  // 内部神经电流路由（免口令）
  { method: 'POST', path: '/api/conduit/route', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; return { body: conduitRouter.routeAction({ situation: v.situation, tags: v.tags, candidates: v.candidates }) };
  } },
  { method: 'POST', path: '/api/conduit/feedback', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const r = conduitRouter.recordFeedback({ situation: v.situation, actionId: v.actionId, success: v.success !== false, latencyMs: v.latencyMs, note: v.note });
    return { status: r.ok ? 200 : 400, body: r };
  } },
  { method: 'GET', path: '/api/conduit/status', auth: 'public', handler: () => ({ body: conduitRouter.getStatus() }) },
  // 经验 3 刀质疑（免口令）
  { method: 'POST', path: '/api/experience/challenge', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const r = experienceSkeptic.challengeExperience({ experience: v.experience, currentContext: v.currentContext, counterexamples: v.counterexamples });
    return { status: r.ok ? 200 : 400, body: r };
  } },
  { method: 'GET', path: '/api/experience/challenges', auth: 'public', handler: (ctx) => { const q = ctx?.url?.searchParams; return { body: { ...experienceSkeptic.listChallenges({ experienceId: String(q?.get('experienceId') || ''), verdict: String(q?.get('verdict') || '') }), status: experienceSkeptic.getStatus() } }; } },
  { method: 'GET', path: '/api/behavior/skills', auth: 'public', handler: () => ({ body: behaviorComposer.listSkills() }) },
  { method: 'GET', path: '/api/exploration/status', auth: 'public', handler: () => ({ body: activeViewLoop.getExplorationStatus() }) },
  { method: 'GET', path: '/api/cockpit/active-probe', auth: 'public', handler: () => ({ body: activeViewLoop.getStatus() }) },
  { method: 'POST', path: '/api/cockpit/active-probe', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const arr = (x) => (Array.isArray(x) ? x : []);
    return { body: await activeViewLoop.runProbeRound({ purpose: String(v.purpose || ''), expectedDrop: v.expectedDrop, desiredEntities: arr(v.desiredEntities), actualEntities: arr(v.actualEntities), hostProbes: Array.isArray(v.hostProbes) ? v.hostProbes : null, customViews: Array.isArray(v.customViews) ? v.customViews : null, taskComplexity: v.taskComplexity ?? null, unknownTools: arr(v.unknownTools), missingModalities: Array.isArray(v.missingModalities) ? v.missingModalities : null, currentModel: String(v.currentModel || 'local'), availableModels: arr(v.availableModels) }) };
  } },
  { method: 'POST', path: '/api/cockpit/purpose', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    return { body: humanCockpit.translatePurpose({ purpose: String(b.value?.purpose || ''), mode: String(b.value?.mode || 'preview') }) };
  } },
  { method: 'POST', path: '/api/cockpit/summon', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    return { body: humanCockpit.summonWidget({ text: String(b.value?.text || ''), lastAction: b.value?.lastAction || null, desiredEntities: b.value?.desiredEntities, actualEntities: b.value?.actualEntities, locks: b.value?.locks }) };
  } },
  { method: 'GET', path: '/api/workspace/features', auth: 'public', handler: () => ({ body: getFullFeatureTree() }) },
  { method: 'POST', path: '/api/workspace/customize', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    return { body: compileWorkspaceSpec(String(b.value?.prompt || ''), b.value?.prevSpec || null) };
  } },
  // 多窗口分工 / 一键 DS·本机模型接管路由 / 一句话挂载视窗：免口令；save:true 时直接存成命名 Mode（workspace_spec）
  { method: 'POST', path: '/api/workspace/mode-plan', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const prompt = String(v.prompt || '').slice(0, 500);
    const plan = buildRoleWindowPlan({ prompt, modelRouting: v.modelRouting ?? null, windows: Array.isArray(v.windows) ? v.windows : null, deps: { skipHostDetect: v.probeHost === false } });
    // 视窗新增 / 模型接管类分句交给 buildRoleWindowPlan；其余分句才是外观定制（避免“经验”“ds”误触发整体换形态）
    const looks = prompt.split(/[，,；;。\n]/).filter((c) => !/(加一个|加上|加个|新增|添加|挂载|挂一个|开一个|开个|增加|接管|路由|本机|本地|电脑模型|ollama|deepseek|模型|窗口)/i.test(c)).join('，');
    const spec = compileWorkspaceSpec(looks, v.prevSpec || null);
    const body = { ...plan, spec: spec.spec, specSummary: spec.humanSummary, saved: null };
    if (v.save === true) {
      const name = String(v.name || '').trim().slice(0, 60) || ('Mode · ' + (prompt.slice(0, 24) || '多窗口分工'));
      const r = artifactStore.saveArtifact({ kind: 'workspace_spec', name, payload: { spec: spec.spec, roleWindows: plan.roleWindows, routing: plan.routing, addedPanels: plan.addedPanels, takeover: plan.takeover, prompt, source: 'mode-plan' }, tags: ['workspace', 'mode'] });
      if (!r.ok) return { status: r.error === 'PAYLOAD_TOO_LARGE' ? 413 : (r.error === 'WRITE_FAILED' ? 500 : 400), body: { ...body, ok: false, error: r.error, saved: r } };
      body.saved = { id: r.id, name: r.name, kind: r.kind };
    }
    return { body };
  } },
  { method: 'POST', path: '/api/governor/reply', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const r = await runGovernorLiveReply({ text: String(b.value?.text || ''), level: String(b.value?.level || 'L0'), deps: { humanCockpit, activeViewLoop, statePlane, dataDir, capabilityRadar, userPersonaStore, currentModelId: String(b.value?.modelId || '') } });
    return r.ok ? { body: r } : { status: 400, body: r };
  } },
  // 统一保存中心：免口令；/api/artifacts/:id 在 handle() 里改写成 ?id=
  { method: 'GET', path: '/api/artifacts', auth: 'public', handler: (ctx) => {
    const q = ctx?.url?.searchParams; const id = q?.get('id');
    if (id) { const r = artifactStore.getArtifact(id); return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : 400), body: r }; }
    return { body: { ...artifactStore.listArtifacts({ kind: String(q?.get('kind') || ''), q: String(q?.get('q') || '') }), kinds: [...ARTIFACT_KINDS] } };
  } },
  { method: 'POST', path: '/api/artifacts', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const r = artifactStore.saveArtifact({ kind: b.value?.kind, name: b.value?.name, payload: b.value?.payload, tags: b.value?.tags });
    return { status: r.ok ? 200 : (r.error === 'WRITE_FAILED' ? 500 : (r.error === 'PAYLOAD_TOO_LARGE' ? 413 : 400)), body: r };
  } },
  { method: 'DELETE', path: '/api/artifacts', auth: 'public', handler: (ctx) => {
    const r = artifactStore.deleteArtifact(String(ctx?.url?.searchParams?.get('id') || ''));
    return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : (r.error === 'INVALID_ID' ? 400 : 500)), body: r };
  } },
  { method: 'GET', path: '/api/self/manifest', auth: 'public', handler: () => ({ body: buildSelfManifest({ dataDir }) }) },
  // 递归分层统御官
  { method: 'GET', path: '/api/governor/tree', auth: 'public', handler: () => ({ body: hierGovernor.buildProjectTree() }) },
  { method: 'GET', path: '/api/governor/layer', auth: 'public', handler: (ctx) => {
    const r = hierGovernor.inspectLayer(String(ctx?.url?.searchParams?.get('id') || ''));
    return { status: r.ok ? 200 : 404, body: r };
  } },
  // 5 维能力雷达：body { modelId, save, answers? }；answers = { <probeId>: '模型的回答' } 可测任意外部模型；缺省离线基准
  { method: 'GET', path: '/api/radar/profiles', auth: 'public', handler: () => ({ body: { ok: true, profiles: capabilityRadar.listProfiles() } }) },
  { method: 'POST', path: '/api/radar/probe', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const v = b.value || {}; const modelId = String(v.modelId || 'local-baseline').slice(0, 80);
    let runner = null;
    if (v.answers && typeof v.answers === 'object' && !Array.isArray(v.answers)) { const by = new Map(RADAR_PROBES.map((p) => [p.prompt, String(v.answers[p.id] ?? '')])); runner = (prompt) => by.get(prompt) ?? ''; }
    else if (typeof radarRunnerFactory === 'function') runner = radarRunnerFactory({ modelId }) || null;
    return { body: await capabilityRadar.runDiagnosticProbe({ modelId, runner, save: v.save !== false }) };
  } },
  // Glass-Box Studio：目录只读；run-node 单步透明执行 7 个模块（免口令，不写本体）
  { method: 'GET', path: '/api/studio/catalog', auth: 'public', handler: () => ({ body: studioCatalog() }) },
  { method: 'POST', path: '/api/studio/run-node', auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    return runStudioNode(b.value, { dataDir, activeViewLoop, humanCockpit, policyPlane, statePlane });
  } },
  { method: 'POST', path: '/api/cockpit/confirm', auth: 'admin', handler: async (ctx) => {
    const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const r = humanCockpit.confirmAction({ actor: String(b.value?.actor || 'human'), summary: String(b.value?.summary || ''), payload: b.value?.payload, reversibleMs: b.value?.reversibleMs });
    return { status: r.ok ? 200 : 500, body: r };
  } },
  { method: 'POST', path: '/api/cockpit/undo', auth: 'admin', handler: async (ctx) => {
    const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    const r = humanCockpit.undoConfirmation(String(b.value?.id || ''));
    return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : 409), body: r };
  } },

  ...projectRoutes,
  ...securityRoutes,
  ]);
  return routeTable;
}

const ERR_STATUS = { PROJECT_NOT_FOUND: 404, TASK_NOT_FOUND: 404, INVALID_STATE: 409 };
const failBody = (e) => { if (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError) return { status: 500, body: { ok: false, error: 'INTERNAL_ERROR' } }; const code = String(e?.message || e); return { status: ERR_STATUS[code] || 400, body: { ok: false, error: code } }; };

/** /api/projects/* 与 /api/tasks/*：免口令（本地单人），所有输入在 registry / runner 内校验 */
function buildProjectTaskRoutes({ readJsonBody, projectRegistry, taskRunner }) {
  const post = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    try { return await fn(b.value || {}); } catch (e) { return failBody(e); }
  } });
  const taskAct = (p, act) => post(p, (v) => { const r = act(String(v.taskId || ''), v); return r.ok ? { body: r } : { status: ERR_STATUS[r.error] || 400, body: r }; });
  return [
    { method: 'GET', path: '/api/projects', auth: 'public', handler: () => ({ body: { ok: true, active: projectRegistry.getActiveProject()?.projectId || '', projects: projectRegistry.listProjects() } }) },
    post('/api/projects/open', (v) => ({ body: { ok: true, project: projectRegistry.openProject({ projectDir: v.projectDir, name: v.name }) } })),
    post('/api/projects/config', (v) => ({ body: { ok: true, project: projectRegistry.updateProjectConfig(String(v.projectId || projectRegistry.getActiveProject()?.projectId || ''), { buildCommand: v.buildCommand, testCommand: v.testCommand, notes: v.notes }) } })),
    { method: 'GET', path: '/api/tasks', auth: 'public', handler: (ctx) => { const pid = ctx?.url?.searchParams?.get('projectId') || null; return { body: { ok: true, builtinActions: BUILTIN_ACTIONS, tasks: taskRunner.listTasks({ projectId: pid }) } }; } },
    post('/api/tasks/start', (v) => ({ body: { ok: true, task: taskRunner.startTask({ projectId: v.projectId || null, title: v.title, steps: Array.isArray(v.steps) ? v.steps.filter((s) => typeof s === 'string' || (s && typeof s === 'object' && typeof s.run !== 'function')) : [] }) } })),
    // 任务流拆分 / 重组 / 局部重跑（纯计算，不执行任何命令）
    post('/api/tasks/split', (v) => {
      const pid = v.projectId || (v.stack ? '' : projectRegistry.getActiveProject()?.projectId) || '';
      const stack = v.stack && typeof v.stack === 'object' ? v.stack : (pid ? projectRegistry.getProject(pid)?.stack : null);
      const r = splitTaskFlow({ title: v.title, steps: v.steps, goal: v.goal, stack });
      return r.ok ? { body: { ...r, taskSteps: flowToTaskSteps(r.flow) } } : { status: 400, body: r };
    }),
    post('/api/tasks/recompose', (v) => {
      const r = recomposeTaskFlow(v.flow, { order: v.order ?? null, dropIds: v.dropIds, insertSteps: v.insertSteps, replaceMap: v.replaceMap });
      if (!r.ok) return { status: 400, body: r };
      const body = { ...r, taskSteps: flowToTaskSteps(r.flow) };
      if (Array.isArray(v.completedStepIds)) body.partialRerun = buildPartialRerun(r.flow, v.completedStepIds);
      return { body };
    }),
    // 项目安全边界体检：只接受已登记项目（projectId / 活动项目）的目录，不接受任意路径
    post('/api/projects/security-audit', (v) => {
      const pid = String(v.projectId || projectRegistry.getActiveProject()?.projectId || '');
      const proj = pid ? projectRegistry.getProject(pid) : null;
      if (pid && !proj) throw new Error('PROJECT_NOT_FOUND');
      if (!pid && !(v.stack && typeof v.stack === 'object')) return { status: 400, body: { ok: false, error: 'PROJECT_DIR_REQUIRED' } };
      const stack = proj ? { ...proj.stack, buildCommand: proj.config?.buildCommand, testCommand: proj.config?.testCommand } : (v.stack && typeof v.stack === 'object' ? v.stack : {});
      const config = v.config && typeof v.config === 'object' ? v.config : (proj?.config || {});
      return { body: { ...auditProjectSecurity({ projectDir: proj?.projectDir || '', stack, config }), projectId: proj?.projectId || '' } };
    }),
    taskAct('/api/tasks/pause', (id) => taskRunner.pauseTask(id)),
    taskAct('/api/tasks/resume', (id) => taskRunner.resumeTask(id)),
    taskAct('/api/tasks/abort', (id, v) => taskRunner.abortTask(id, v.reason || 'user_abort')),
  ];
}

/** /api/security/*：安全控制平面（免口令：急停必须在任何人、任何状态下都能拍下与解除） */
function buildSecurityRoutes({ readJsonBody, securityPlane }) {
  const post = (p, fn) => ({ method: 'POST', path: p, auth: 'public', handler: async (ctx) => {
    const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
    return fn(b.value || {});
  } });
  return [
    { method: 'GET', path: '/api/security/status', auth: 'public', handler: () => ({ body: { ok: true, ...securityPlane.getStatus() } }) },
    post('/api/security/kill-switch', (v) => {
      if (typeof v.engaged !== 'boolean') return { status: 400, body: { ok: false, error: 'ENGAGED_BOOLEAN_REQUIRED' } };
      const reason = typeof v.reason === 'string' && v.reason.trim() ? v.reason : undefined;
      return { body: v.engaged ? securityPlane.engageKillSwitch({ reason }) : securityPlane.releaseKillSwitch({ reason }) };
    }),
    { method: 'GET', path: '/api/security/audit/verify', auth: 'public', handler: () => ({ body: securityPlane.verifyAuditChain() }) },
    post('/api/security/redact', (v) => ({ body: { ok: true, ...redactSecrets(v.text ?? v.input ?? '') } })),
    { method: 'GET', path: '/api/security/approvals', auth: 'public', handler: (ctx) => ({ body: { ok: true, approvals: securityPlane.listApprovals({ status: String(ctx?.url?.searchParams?.get('status') || '') }) } }) },
    post('/api/security/approvals', (v) => {
      if (v.id) {
        const r = securityPlane.decideApproval(String(v.id), { decision: v.decision, note: v.note });
        return { status: r.ok ? 200 : (r.error === 'TICKET_NOT_FOUND' ? 404 : (r.error === 'INVALID_DECISION' ? 400 : 409)), body: r };
      }
      const r = securityPlane.requestApproval({ action: v.action, target: v.target, reason: v.reason, ttlMs: v.ttlMs });
      return { status: r.ok ? 200 : 400, body: r };
    }),
  ];
}

/** L2 认知层运行时铁证：runtime-hits 只读免口令；sleep-now 触发 B 层复盘写盘，必须 admin 鉴权防滥用 */
function buildL2RuntimeRoutes({ dataDir, l2Runtime }) {
  const exists = (name) => fs.existsSync(path.join(dataDir, name));
  return [
    { method: 'GET', path: '/api/world/runtime-hits', auth: 'public', handler: () => ({ body: { ok: true, hits: { ...l2Runtime.hits }, files: { decisionsExists: exists('decisions.jsonl'), policySnapshotExists: exists('policy_snapshot.json'), shortChainsExists: exists('short_chains.json') } } }) },
    { method: 'POST', path: '/api/world/sleep-now', auth: 'admin', handler: () => {
      try { const result = l2Runtime.sleep(); return { body: { ok: true, result, hits: { ...l2Runtime.hits }, files: { decisionsExists: exists('decisions.jsonl'), policySnapshotExists: exists('policy_snapshot.json'), shortChainsExists: exists('short_chains.json') } } }; } catch (e) { return { status: 500, body: { ok: false, error: 'SLEEP_FAILED', message: String(e?.message || e) } }; }
    } },
  ];
}
