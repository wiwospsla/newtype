// cage-app/workspace_engine.mjs — 人感工作台轻引擎（零外部依赖）
// ① compileWorkspaceSpec：一句大白话 -> 工作台配置（纯离线、0ms）
// ② runGovernorLiveReply：统御官实时回复，逐步记真实耗时，一次产出 L0–L3 四档视图供前端无延迟切换
import { createHash, randomBytes } from 'node:crypto';
import { synthesizeUpstreamReport, LEVELS } from '../core/mediator_governor.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { searchAndClassify } from './cockpit_search.mjs';
import { inferImplicature } from '../core/commonsense_frame.mjs';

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

  const levels = {};
  for (const lv of LEVELS) levels[lv] = synthesizeUpstreamReport(sources, { level: lv, prefs: { conclusionsFirst: true, hideJargon: lv === 'L0' } });
  const alerts = levels.L0.unresolvedAlerts || [];
  const failed = steps.filter((s) => s.status === 'failed').length;
  const baseHeadline = alerts.length ? `有 ${alerts.length} 处要留意：${alerts.map((a) => a.risk).filter(Boolean).slice(0, 2).join('；')}` : '一切正常，我这边都核对过了。';
  const headline = [baseHeadline + (advice || ''), commonsenseAdvice].filter(Boolean).join(' ');
  const overviewRaw = steps.find((s) => s.name === 'overview')?.raw;
  const retreatCount = Number(overviewRaw?.retreat?.count ?? overviewRaw?.retreat?.pending ?? overviewRaw?.retreatLight?.count ?? 0) || 0;
  return {
    ok: true, traceId, durationMs: Date.now() - t0, headline, retreatCount, failedSteps: failed,
    level, levels, implicatures, openSelfPosition: osp, breakoutAdvice: advice, waterfall: steps, raw: { text: q, sources: sources.map((s) => ({ id: s.id, verbatimRef: s.verbatimRef, status: s.status })) },
  };
}
