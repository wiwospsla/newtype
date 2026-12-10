// cage-app/workspace_engine.mjs — 人感工作台轻引擎（零外部依赖）
// ① compileWorkspaceSpec：一句大白话 -> 工作台配置（纯离线、0ms）
// ② runGovernorLiveReply：统御官实时回复，逐步记真实耗时，一次产出 L0–L3 四档视图供前端无延迟切换
import { createHash, randomBytes } from 'node:crypto';
import { synthesizeUpstreamReport, LEVELS } from '../core/mediator_governor.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { searchAndClassify } from './cockpit_search.mjs';
import { inferImplicature } from '../core/commonsense_frame.mjs';
import { detectHostTools, DEFAULT_PROBES } from '../tools/detect_host_tools.mjs';

export const WIDGET_IDS = Object.freeze(['governor_chat', 'waterfall_trace', 'sense_progress', 'experience_notes', 'live_monitor', 'param_knobs']);
const WIDGET_LABELS = { governor_chat: '统御官对话', waterfall_trace: '瀑布流', sense_progress: '进度尺', experience_notes: '经验便签', live_monitor: '监控脉搏', param_knobs: '参数旋钮' };
const WIDGET_KW = {
  governor_chat: /对话|聊天|统御官/,
  waterfall_trace: /瀑布|链路|排查|底层|时间轴/,
  sense_progress: /进度|四感|4感/,
  experience_notes: /经验|便签|教训/,
  live_monitor: /监控|脉搏|健康/,
  param_knobs: /参数|旋钮|阈值/,
};
const CALM_WIDGETS = Object.freeze(['governor_chat', 'sense_progress', 'experience_notes', 'live_monitor', 'param_knobs']);
const THEME_LABELS = { warm: '暖纸感', light: '清爽白', dark: '护眼暗色' };
const REMOVE_RE = /(?:去掉|去除|不要|删掉|删除|隐藏|关掉|关闭|别要|不看|不用)([^，。,.;；!！\n]*)/g;

export const ARCHETYPES = Object.freeze(['ds_minimal', 'engineer_studio', 'executive_board', 'note_desk']);
const ARCHETYPE_LABELS = { ds_minimal: 'DeepSeek 极简对话', engineer_studio: '工程师排查台', executive_board: '老板大字看板', note_desk: '灵感经验便签桌' };
// 命中顺序即优先级：明确的形态词（老板/便签/工程师）先于泛词（简洁/对话）
const ARCHETYPE_KW = [
  ['executive_board', /老板|看板|大字(?!号)|总览|红绿灯|汇报/],
  ['note_desk', /便签|经验|笔记|整理|知识|桌面|卡片/],
  ['engineer_studio', /工程师|hard|瀑布|技术|排查|底层|三栏/],
  ['ds_minimal', /简洁|极简|ds|手机|对话|干净|默认/],
];
const ARCHETYPE_THEME = { ds_minimal: 'light', engineer_studio: 'dark', executive_board: 'light', note_desk: 'warm' };

export const DEFAULT_SPEC = Object.freeze({ archetype: 'ds_minimal', theme: 'light', mode: 'calm', defaultLevel: 'L0', fontSize: 16, widgets: CALM_WIDGETS, layout: 'single' });

function sanitizeSpec(p) {
  const o = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const widgets = Array.isArray(o.widgets) ? [...new Set(o.widgets.filter((w) => WIDGET_IDS.includes(w)))] : [...CALM_WIDGETS];
  return {
    archetype: ARCHETYPES.includes(o.archetype) ? o.archetype : 'ds_minimal',
    theme: ['warm', 'light', 'dark'].includes(o.theme) ? o.theme : 'warm',
    mode: ['calm', 'hard'].includes(o.mode) ? o.mode : 'calm',
    defaultLevel: LEVELS.includes(o.defaultLevel) ? o.defaultLevel : 'L0',
    fontSize: [14, 16, 18].includes(o.fontSize) ? o.fontSize : 16,
    widgets,
    layout: ['single', 'split'].includes(o.layout) ? o.layout : 'single',
  };
}

export function compileWorkspaceSpec(prompt = '', prevSpec = null) {
  const text = String(prompt ?? '').slice(0, 500);
  const lower = text.toLowerCase();
  const spec = sanitizeSpec(prevSpec || DEFAULT_SPEC);
  const prev = { ...spec, widgets: [...spec.widgets] };
  const changes = [];

  // 界面形态：命中关键词整体换形态，并配套默认主题/模式/布局（后面明说的主题、字号仍可覆盖）
  // “大字”单独出现只是字号偏好（如“护眼暗色，大字”），只有和老板/看板类词同现才算形态
  const archText = /护眼|暗|深色|夜间|暖|纸/.test(lower) && !/老板|看板|红绿灯|总览|汇报/.test(lower) ? lower.replace(/大字/g, '') : lower;
  const hit = ARCHETYPE_KW.find(([, re]) => re.test(archText));
  if (hit) {
    spec.archetype = hit[0];
    if (hit[0] !== prev.archetype) {
      spec.theme = ARCHETYPE_THEME[hit[0]];
      spec.mode = hit[0] === 'engineer_studio' ? 'hard' : 'calm';
      spec.layout = hit[0] === 'engineer_studio' ? 'split' : 'single';
      spec.defaultLevel = hit[0] === 'engineer_studio' ? 'L2' : 'L0';
      if (hit[0] === 'executive_board') spec.fontSize = 18;
      if (hit[0] === 'engineer_studio' && !spec.widgets.includes('waterfall_trace')) spec.widgets = [...spec.widgets, 'waterfall_trace'];
    }
  }

  // 主题：暗 > 暖 > 亮（“暖色极简”应是暖，不是亮）
  let theme = null;
  if (/暗|深色|夜间|护眼|工程师|dark/.test(lower)) theme = 'dark';
  else if (/暖|纸|柔和|舒适/.test(lower)) theme = 'warm';
  else if (/亮|白|极简|light/.test(lower)) theme = 'light';
  if (theme) spec.theme = theme;

  // 模式
  let mode = null;
  if (/技术|hard|详细|工程师|瀑布|排查|底层/.test(lower)) mode = 'hard';
  else if (/活人|舒心|简版|简单|calm|暖心/.test(lower)) mode = 'calm';
  if (mode) spec.mode = mode;

  // 档位：模式切换给默认档，明说档位再覆盖
  if (mode && mode !== prev.mode) spec.defaultLevel = mode === 'hard' ? 'L2' : 'L0';
  if (/原石|原文|\bl3\b/.test(lower)) spec.defaultLevel = 'L3';
  else if (/细节|\bl2\b/.test(lower)) spec.defaultLevel = 'L2';
  else if (/因果|\bl1\b/.test(lower)) spec.defaultLevel = 'L1';
  else if (/结论|\bl0\b/.test(lower)) spec.defaultLevel = 'L0';

  // 字号
  if (/大字|字大|老人|大号/.test(lower)) spec.fontSize = 18;
  else if (/紧凑|小字/.test(lower)) spec.fontSize = 14;

  // 布局
  if (/双栏|左右|分栏|split/.test(lower)) spec.layout = 'split';
  else if (/单栏|专注|single/.test(lower)) spec.layout = 'single';
  else if (mode && mode !== prev.mode) spec.layout = mode === 'hard' ? 'split' : 'single';

  // 积木：先处理“去掉/不要…”分句，再对剩余文字按首次出现顺序前置
  let widgets = [...spec.widgets];
  if (mode === 'hard' && prev.mode !== 'hard' && !widgets.includes('waterfall_trace')) widgets.push('waterfall_trace');
  const removed = new Set();
  let rest = text;
  for (const m of text.matchAll(REMOVE_RE)) {
    for (const id of WIDGET_IDS) if (id !== 'governor_chat' && WIDGET_KW[id].test(m[1])) removed.add(id);
    rest = rest.replace(m[0], ' ');
  }
  const restLower = rest.toLowerCase();
  const mentioned = ['sense_progress', 'experience_notes', 'live_monitor', 'param_knobs'].map((id) => ({ id, at: restLower.search(WIDGET_KW[id]) })).filter((x) => x.at >= 0 && !removed.has(x.id)).sort((a, b) => a.at - b.at).map((x) => x.id);
  widgets = widgets.filter((w) => !removed.has(w));
  for (const id of mentioned) if (!widgets.includes(id)) widgets.push(id);
  widgets = [...mentioned, ...widgets.filter((w) => !mentioned.includes(w))];
  if (!widgets.includes('governor_chat')) widgets.unshift('governor_chat'); // 对话区是核心，永远保留
  spec.widgets = widgets;

  if (spec.archetype !== prev.archetype) changes.push(`整体换成「${ARCHETYPE_LABELS[spec.archetype]}」形态`);
  if (spec.theme !== prev.theme) changes.push(`配色换成${THEME_LABELS[spec.theme]}`);
  if (spec.mode !== prev.mode) changes.push(spec.mode === 'hard' ? '切到技术 Hard 瀑布流' : '切回舒心简版');
  if (spec.defaultLevel !== prev.defaultLevel) changes.push(`默认展开到 ${spec.defaultLevel}`);
  if (spec.fontSize !== prev.fontSize) changes.push(`字号调成 ${spec.fontSize}px`);
  if (spec.layout !== prev.layout) changes.push(spec.layout === 'split' ? '改成左右双栏' : '改成专注单栏');
  if (removed.size) changes.push(`去掉了${[...removed].map((i) => WIDGET_LABELS[i]).join('、')}`);
  if (mentioned.length) changes.push(`把${mentioned.map((i) => WIDGET_LABELS[i]).join('、')}放到了前面`);

  const humanSummary = changes.length ? `已按你的话调好：${changes.join('，')}。` : '没听出要改的地方，界面先保持现在的样子。';
  return { ok: true, spec, humanSummary };
}

const clip = (v, n = 4000) => { let s; try { s = JSON.stringify(v); } catch (e) { noteFault('workspace_engine.clip', e, null); s = String(v); } return s === undefined ? '' : (s.length > n ? s.slice(0, n) : s); };
const asRaw = (v) => { try { return v === undefined ? null : JSON.parse(JSON.stringify(v)); } catch (e) { return noteFault('workspace_engine.asRaw', e, { unserializable: true }); } };

/** 把破界动作翻成统御官的人话：诚实说超界，并给出可执行的下一步 */
export function explainExpansions(osp) {
  const ex = Array.isArray(osp?.expansions) ? osp.expansions : [];
  if (!ex.length) return '';
  const parts = ex.map((e) => {
    if (e.action === 'ESCALATE_FRONTIER_MODEL') return '摇更强的模型（' + (e.suggestedModels || []).join('/') + '）扩大架构眼界';
    if (e.action === 'SYNTHESIZE_CUSTOM_SCRIPT') return '用 ' + (e.runtimes || []).join('/') + ' 手搓脚本把缺的能力现造出来';
    if (e.action === 'INSPECT_TOOL_MANUAL') return '先跑 ' + (e.tools || []).map((t) => '`' + t + ' --help`').join('、') + ' 核对参数';
    if (e.action === 'INVOKE_MULTIMODAL_OR_SCRIPT') return '调多模态适配器或写探针脚本补视图（缺：' + (e.missingModalities || []).join('/') + '）';
    return String(e.action);
  });
  const edge = osp.selfPosition?.compute?.weakerThanTask ? '当前超出本机单模型边界' : '当前有可补的能力缺口';
  return edge + '，建议：' + parts.map((x, i) => ('①②③④⑤⑥'[i] || String(i + 1)) + x).join('；') + '。';
}

export async function runGovernorLiveReply({ text = '', level = 'L0', deps } = {}) {
  const t0 = Date.now();
  const q = String(text ?? '').trim().slice(0, 2000);
  if (!LEVELS.includes(level)) return { ok: false, error: 'INVALID_LEVEL' };
  const d = deps && typeof deps === 'object' ? deps : {};
  const traceId = `gov-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const steps = [];
  const sources = [];

  const runStep = async (name, title, fn, digest) => {
    const s0 = Date.now();
    let raw = null; let status = 'ok'; let summary = ''; let detail = ''; let risk = '';
    try {
      raw = asRaw(await fn());
      const dg = digest(raw) || {};
      summary = dg.summary || ''; detail = dg.detail || ''; status = dg.status || 'ok'; risk = dg.risk || '';
    } catch (e) {
      noteFault(`workspace_engine.${name}`, e, null);
      status = 'failed'; summary = `${title}这一步没跑通`; detail = String(e?.message || e).slice(0, 300); risk = summary;
    }
    const durationMs = Date.now() - s0;
    steps.push({ name, title, durationMs, status, summary, detail, raw });
    const verbatimRef = `${name}#${createHash('sha256').update(clip(raw)).digest('hex').slice(0, 12)}`;
    sources.push({ subsystem: name, id: name, title, summary, detail, status, risk, verbatimRef, rawData: { durationMs, raw } });
  };

  await runStep('summon_widget', '听懂你的话', () => d.humanCockpit.summonWidget({ text: q }), (r) => {
    const w = r?.widget || r?.kind || r?.intent || r?.route?.intent || '';
    return { summary: r?.summary || r?.say || (w ? `我理解你想要：${typeof w === 'string' ? w : '一个小部件'}` : '已读懂你的话'), detail: clip(r, 600) };
  });
  await runStep('probe_round', '试探一轮进度', () => d.activeViewLoop.runProbeRound({ purpose: q }), (r) => {
    const shouldSwitch = r?.shouldSwitch === true || r?.fourSenses?.shouldSwitch === true;
    return { summary: shouldSwitch ? '这一轮试探发现可能该换个工具' : '试探了一轮，进度正常', detail: clip(r?.fourSenses || r, 600), status: shouldSwitch ? 'risk' : 'ok', risk: shouldSwitch ? '建议换工具' : '' };
  });
  const osp = steps.find((s) => s.name === 'probe_round')?.raw?.openSelfPosition ?? null;
  const baseAdvice = explainExpansions(osp);
  let radarAdvice = '';
  if (d.capabilityRadar) { try { radarAdvice = d.capabilityRadar.adviseBreakout({ text: q, currentModelId: String(d.currentModelId || '') }); } catch (e) { noteFault('workspace_engine.radarAdvice', e, null); } }
  const advice = [baseAdvice, radarAdvice].filter(Boolean).join(' ');
  await runStep('open_self_position', '看自己够不够用', () => osp, () => ({ summary: advice || '在当前边界内，可以直接动手', detail: clip(osp, 600) }));
  await runStep('overview', '看全局概览', () => d.humanCockpit.buildOverview({ purpose: q }), (r) => {
    const lamp = r?.retreat || r?.retreatLight || {};
    const lampOk = lamp.ok !== false && lamp.light !== 'red';
    return { summary: lampOk ? '全局概览正常，退路还在' : '全局概览里退路灯不绿', detail: clip(r, 600), status: lampOk ? 'ok' : 'risk', risk: lampOk ? '' : '退路灯异常' };
  });
  await runStep('align_check', '核对三本账', () => d.statePlane.alignCheck(), (r) => {
    const bad = r?.ok === false || (Array.isArray(r?.conflicts) && r.conflicts.length > 0) || (Array.isArray(r?.mismatches) && r.mismatches.length > 0);
    return { summary: bad ? '三本账有对不上的地方' : '三本账对得上', detail: clip(r, 600), status: bad ? 'risk' : 'ok', risk: bad ? '账目不一致' : '' };
  });
  if (d.dataDir) {
    await runStep('experience_search', '翻经验库', () => searchAndClassify(d.dataDir, { q, pageSize: 3, cleanOnly: true }), (r) => {
      const n = Array.isArray(r?.items) ? r.items.length : (Array.isArray(r?.results) ? r.results.length : 0);
      return { summary: n ? `翻到 ${n} 条相关经验` : '经验库里暂时没有相关记录', detail: clip(r, 600) };
    });
  }

  let implicatures = []; let commonsenseAdvice = '';
  await runStep('commonsense', '听话外之意', () => inferImplicature({ utterance: q, views: d.commonsenseViews || [], userProfile: d.userProfile || {}, projectLayout: d.projectLayout || {} }), (r) => {
    implicatures = Array.isArray(r?.implicatures) ? r.implicatures : []; commonsenseAdvice = implicatures.length ? r.humanAdvice : '';
    return { summary: implicatures.length ? `听出 ${implicatures.length} 层话外之意` : '按字面理解即可', detail: clip(r, 600) };
  });

  let personaFamiliarity = null; // 本地画像：每句真话都喂一次（纯发泄在 store 内被隔离），熟悉度随回复透出
  if (d.userPersonaStore) { try { personaFamiliarity = d.userPersonaStore.observeUtterance(q).familiarity ?? null; } catch (e) { noteFault('workspace_engine.persona', e, null); } }
  let triage = null; // 两级入口分诊：快路径 / 升级聪明入口 + 话外之意 + 口癖熟稔视图（不进瀑布流，不改既有步骤）
  try { triage = await smartTriageUnderstand({ text: q, persona: d.userPersonaStore ? d.userPersonaStore.getPersona() : null, deps: { smartUpstream: d.smartUpstream } }); } catch (e) { noteFault('workspace_engine.triage', e, null); }
  const levels = {};
  for (const lv of LEVELS) levels[lv] = synthesizeUpstreamReport(sources, { level: lv, prefs: { conclusionsFirst: true, hideJargon: lv === 'L0' } });
  const alerts = levels.L0.unresolvedAlerts || [];
  const failed = steps.filter((s) => s.status === 'failed').length;
  const baseHeadline = alerts.length ? `有 ${alerts.length} 处要留意：${alerts.map((a) => a.risk).filter(Boolean).slice(0, 2).join('；')}` : '一切正常，我这边都核对过了。';
  const headline = [baseHeadline + (advice || ''), commonsenseAdvice].filter(Boolean).join(' ');
  const overviewRaw = steps.find((s) => s.name === 'overview')?.raw;
  const retreatCount = Number(overviewRaw?.retreat?.count ?? overviewRaw?.retreat?.pending ?? overviewRaw?.retreatLight?.count ?? 0) || 0;
  return {
    ok: true, traceId, durationMs: Date.now() - t0, headline, retreatCount, failedSteps: failed, personaFamiliarity, triage,
    level, levels, implicatures, openSelfPosition: osp, breakoutAdvice: advice, waterfall: steps, raw: { text: q, sources: sources.map((s) => ({ id: s.id, verbatimRef: s.verbatimRef, status: s.status })) },
  };
}

// ───────── TRIAGE 两级入口分诊：简单明确走 0ms 本地快路径；含糊/多子句/带情绪/跨模块大改动标 smart_escalate ─────────
const CLAUSE_SPLIT = /[，,；;。！!？?\n]+|然后|并且|同时|还要|另外|以及|接着|顺便/;
const VAGUE_RE = /(随便|大概|差不多|那个|感觉|有点|看着办|你懂的|搞一下|弄一下|优化一下|处理一下|整一下|好像|应该)/;
const EMOTION_RE = /(烦死|气死|崩溃|离谱|受不了|垃圾|太差|又错|怎么又|搞什么|着急|急死|无语)/;
const BIGCHANGE_RE = /(全面|整体|全部|重构|重写|升级|跨模块|所有|全站|全项目|大改)/;
const MODULE_MAP = [
  ['persona_panel', /画像|口癖|爱好|风格|熟悉/], ['experience_skeptic', /经验|质疑|教训/], ['cartridge_crystallizer', /卡带|结晶|开智/],
  ['vault_search', /仓库|搜索|检索|查找/], ['live_monitor', /监控|健康|脉搏/], ['model_router', /模型|路由|分工|窗口|入口|deepseek|ds|ollama/i],
  ['code_executor', /代码|修复|实现|函数|接口|改|写/], ['test_runner', /测试|验证|跑通/], ['audit_review', /审校|审计|抓\s*bug|review|复核/i],
  ['governor_chat', /对话|统御官|进度|状态|看看/], ['waterfall_trace', /瀑布|链路|耗时|排查/],
];
const clip2 = (v, n) => String(v ?? '').slice(0, n);

/** 两级入口分诊。绝不假装听懂：没有可调用的聪明上游就诚实标 smartEscalationReady:false，仍给完整结构化拆解 */
export async function smartTriageUnderstand({ text = '', persona = null, deps = {} } = {}) {
  const t0 = process.hrtime.bigint();
  const q = clip2(text, 2000).trim();
  const clauses = q.split(CLAUSE_SPLIT).map((c) => c.trim()).filter((c) => c.length >= 2);
  const reasons = [];
  if (clauses.length >= 3) reasons.push('MULTI_CLAUSE');
  if (VAGUE_RE.test(q)) reasons.push('VAGUE');
  if (EMOTION_RE.test(q)) reasons.push('EMOTIONAL');
  if (BIGCHANGE_RE.test(q) || q.length > 80) reasons.push('CROSS_MODULE_BIG_CHANGE');
  const p = persona && typeof persona === 'object' ? persona : null;
  const familiarity = p?.familiarity ?? null;
  const catchphrases = (p?.catchphrases ?? []).slice(0, 3).map((c) => c.item);
  const personaView = { familiarity, catchphrases, hobbies: (p?.hobbies ?? []).slice(0, 3).map((h) => h.item), brevity: p?.style?.brevity ?? 'unknown' };
  const elapsed = () => Number(process.hrtime.bigint() - t0) / 1e6;
  if (!q) return { ok: false, error: 'EMPTY_TEXT', tier: 'fast_local', personaView };
  if (!reasons.length) {
    return { ok: true, tier: 'fast_local', path: 'local_fast_path', escalationReasons: [], explicitGoals: [q], implicitSubtext: [], recruitedModules: [], coverageRatio: 1, smartEscalationReady: false, smartEscalated: false, personaView, latencyMs: Math.round(elapsed() * 1000) / 1000 };
  }
  let implicit = [];
  try {
    const r = inferImplicature({ utterance: q, views: [], userProfile: p ? { catchphrases, tone: p.tone ?? '' } : {}, projectLayout: {} });
    implicit = (Array.isArray(r?.implicatures) ? r.implicatures : []).map((x) => (typeof x === 'string' ? x : clip2(x?.meaning ?? x?.text ?? x?.id ?? JSON.stringify(x), 120)));
  } catch (e) { noteFault('workspace_engine.triage.implicature', e, null); }
  if (reasons.includes('VAGUE')) implicit.push('说法含糊：需要先确认具体对象与完成标准，不能按字面硬猜');
  if (reasons.includes('EMOTIONAL')) implicit.push('带情绪：先稳住并核对事实，再动手，不要把情绪当成需求');
  if (reasons.includes('CROSS_MODULE_BIG_CHANGE')) implicit.push('范围大：希望一次说清影响面与退路，再分步落地');
  if (catchphrases.length) implicit.push(`口癖熟稔：用户常说「${catchphrases.join('」「')}」，按其习惯语气理解`);
  const goals = clauses.length ? clauses : [q];
  const recruited = new Map(); const covered = [];
  const goalRows = goals.map((g) => { const mods = MODULE_MAP.filter(([, re]) => re.test(g)).map(([id]) => id); mods.forEach((m) => recruited.set(m, (recruited.get(m) ?? 0) + 1)); if (mods.length) covered.push(g); return { goal: g, modules: mods }; });
  const out = { ok: true, tier: 'smart_escalate', path: 'structured_breakdown', escalationReasons: reasons, explicitGoals: goals, goalMap: goalRows, implicitSubtext: [...new Set(implicit)], recruitedModules: [...recruited.keys()], coverageRatio: Math.round((covered.length / goals.length) * 1e3) / 1e3, uncoveredGoals: goals.filter((g) => !covered.includes(g)), smartEscalationReady: false, smartEscalated: false, personaView, latencyMs: 0 };
  if (typeof deps?.smartUpstream === 'function') {
    try {
      const refined = await deps.smartUpstream({ text: q, breakdown: { explicitGoals: goals, implicitSubtext: out.implicitSubtext, recruitedModules: out.recruitedModules } });
      out.smartEscalationReady = true;
      if (refined && typeof refined === 'object') {
        out.smartEscalated = true;
        if (Array.isArray(refined.implicitSubtext)) out.implicitSubtext = [...new Set([...out.implicitSubtext, ...refined.implicitSubtext.map((x) => clip2(x, 160))])];
        if (Array.isArray(refined.explicitGoals) && refined.explicitGoals.length) out.explicitGoals = [...new Set([...goals, ...refined.explicitGoals.map((x) => clip2(x, 160))])];
      }
    } catch (e) { noteFault('workspace_engine.triage.smartUpstream', e, null); out.smartEscalationReady = false; out.upstreamError = clip2(e?.message || e, 200); }
  } else out.note = '未配置/不可调用聪明上游：已给出本地结构化拆解，未假装由聪明模型听懂';
  out.latencyMs = Math.round(elapsed() * 1000) / 1000;
  return out;
}

// ───────── 多窗口 / 多入口分工 + 一键让 DS / 本机电脑模型接管路由 + 一句话挂载细功能视窗 ─────────
export const PANEL_CATALOG = Object.freeze({
  persona_panel: { id: 'persona_panel', label: '我的画像视窗', re: /画像|口癖/ },
  skeptic_panel: { id: 'skeptic_panel', label: '经验质疑视窗', re: /经验质疑|质疑/ },
  role_windows_panel: { id: 'role_windows_panel', label: '模型分工窗口', re: /模型分工|分工窗口|多窗口/ },
  live_monitor: { id: 'live_monitor', label: '实时监控视窗', re: /实时监控|监控/ },
  cartridge_panel: { id: 'cartridge_panel', label: '卡带导出视窗', re: /卡带导出|导出卡带|卡带/ },
});
const ADD_RE = /(加一个|加上|加个|新增|添加|挂载|挂一个|开一个|开个|增加)/;
const TAKEOVER_RE = /(让\s*(?:ds|deepseek)\s*(?:来\s*)?(?:接管|路由|管)|(?:ds|deepseek)\s*(?:接管|路由)|本机.{0,6}(?:模型|电脑).{0,4}(?:接管|路由)|电脑模型|本地模型|ollama|一键.{0,4}接管)/i;
const LOCAL_ONLY_RE = /(本机|本地|电脑模型|ollama)/i;
const OLLAMA_PROBE = Object.freeze({ id: 'ollama', cmd: 'ollama', args: ['--version'], capabilities: ['local_llm', 'offline_model'] });
const DEFAULT_WINDOWS = Object.freeze([
  { id: 'entry_understanding', label: '入口理解窗口', role: '听懂话外之意、拆解目标', tierHint: 'smart', provider: 'smart_upstream', model: 'smart-default' },
  { id: 'chores_router', label: '本机电脑杂活路由窗口', role: '搜索/整理/批量杂活的低成本路由', tierHint: 'cheap', provider: 'deepseek', model: 'deepseek-chat' },
  { id: 'code_execution', label: '代码执行窗口', role: '写代码、改文件、跑测试', tierHint: 'coder', provider: 'anthropic', model: 'claude' },
  { id: 'review_audit', label: '审校抓 Bug 窗口', role: '独立审计，不与执行窗口共用上下文', tierHint: 'independent', provider: 'independent_audit', model: 'audit-default' },
]);
const cleanId = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);

export function buildRoleWindowPlan({ prompt = '', modelRouting = null, windows = null, deps = {} } = {}) {
  const text = clip2(prompt, 500);
  const detect = typeof deps?.detectHostTools === 'function' ? deps.detectHostTools : detectHostTools;
  let host = null;
  const takeoverAsked = TAKEOVER_RE.test(text);
  if (takeoverAsked || deps?.skipHostDetect !== true) try { host = detect({ probes: [...DEFAULT_PROBES, OLLAMA_PROBE], timeoutMs: 1500 }); } catch (e) { noteFault('workspace_engine.roleplan.detect', e, null); }
  const available = new Set(host?.availableIds ?? []);
  const ollamaAvailable = available.has('ollama');
  const takeover = TAKEOVER_RE.test(text);
  const wantLocal = LOCAL_ONLY_RE.test(text);
  const routing = modelRouting && typeof modelRouting === 'object' && !Array.isArray(modelRouting) ? modelRouting : {};
  const base = (Array.isArray(windows) && windows.length ? windows : DEFAULT_WINDOWS).map((w, i) => {
    const d = DEFAULT_WINDOWS[i] || {}; const o = w && typeof w === 'object' ? w : {};
    const id = cleanId(o.id) || d.id || `window_${i + 1}`;
    return { id, label: clip2(o.label || d.label || id, 40), role: clip2(o.role || d.role || '', 80), tierHint: d.tierHint || 'custom', provider: clip2(o.provider || d.provider || 'deepseek', 40), model: clip2(o.model || d.model || '', 80) };
  });
  const notes = [];
  const out = base.map((w) => {
    const forced = routing[w.id];
    if (typeof forced === 'string' && forced.trim()) { const [prov, ...rest] = forced.split(':'); return { ...w, provider: rest.length ? prov.trim().slice(0, 40) : w.provider, model: (rest.length ? rest.join(':') : prov).trim().slice(0, 80), routedBy: 'user_override' }; }
    if (takeover && (w.id === 'chores_router' || w.tierHint === 'cheap')) {
      if (wantLocal && ollamaAvailable) return { ...w, provider: 'ollama', model: 'local-default', routedBy: 'host_detected_ollama', hostEvidence: host?.tools?.find((x) => x.id === 'ollama')?.version || 'ollama' };
      if (wantLocal && !ollamaAvailable) notes.push('本机未检测到 ollama，杂活路由退回 DeepSeek（没有假装本机模型可用）');
      return { ...w, provider: 'deepseek', model: 'deepseek-chat', routedBy: 'ds_takeover' };
    }
    return { ...w, routedBy: 'default' };
  });
  const addedPanels = [];
  if (ADD_RE.test(text)) for (const part of text.split(/[，,；;。\n]|然后|并且|再/)) if (ADD_RE.test(part)) for (const pn of Object.values(PANEL_CATALOG)) if (pn.re.test(part) && !addedPanels.some((a) => a.id === pn.id)) addedPanels.push({ id: pn.id, label: pn.label, mount: 'workspace' });
  const route = out.find((w) => w.id === 'chores_router');
  const summaryParts = [`分成 ${out.length} 个窗口：${out.map((w) => `${w.label}→${w.provider}${w.model ? '/' + w.model : ''}`).join('；')}`];
  if (takeover) summaryParts.push(route?.provider === 'ollama' ? '已让本机电脑模型（ollama）接管杂活路由' : '已让 DeepSeek 接管杂活路由');
  if (addedPanels.length) summaryParts.push(`新增视窗：${addedPanels.map((a) => a.label).join('、')}`);
  return {
    ok: true,
    takeover: { requested: takeover, target: takeover ? (route?.provider === 'ollama' ? 'local_ollama' : 'deepseek') : null },
    roleWindows: out,
    routing: Object.fromEntries(out.map((w) => [w.id, `${w.provider}:${w.model}`])),
    hostTools: { checked: Boolean(host), platform: host?.platform ?? process.platform, availableIds: host?.availableIds ?? [], ollamaAvailable, totalProbed: host?.totalProbed ?? 0 },
    addedPanels, notes,
    humanSummary: summaryParts.join('。') + '。',
  };
}
