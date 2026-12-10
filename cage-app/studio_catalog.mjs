// cage-app/studio_catalog.mjs — Glass-Box Studio 的 7 个可调模块：元信息（目录 + 参数 schema）与单步透明执行器（零依赖）
// 执行器只调用既有只读/沙盒能力：不写本体、不改配置。policy_plane 会向 decision_log.jsonl 追加 1 行审计（与 /api/cockpit/purpose 同口径）。
import { evaluateViewSense } from './view_sense_engine.mjs';
import { searchAndClassify } from './cockpit_search.mjs';
import { detectHostTools } from '../tools/detect_host_tools.mjs';

export const GROUPS = ['我有什么与要做什么', '检查与把关', '自动探测', '查询与结果'];

const rng = (key, label, min, max, step, def, hint = '') => ({ key, label, type: 'range', min, max, step, default: def, hint });
const sw = (key, label, def, hint = '') => ({ key, label, type: 'switch', default: def, hint });
const sel = (key, label, options, def, hint = '') => ({ key, label, type: 'select', options, default: def, hint });
const numb = (key, label, min, max, def, hint = '') => ({ key, label, type: 'number', min, max, step: 1, default: def, hint });

const SAMPLE_VIEWS = [
  { id: 'intent', observations: { purpose: { c: 0.9, s: 0.9 }, evidence: { c: 0.8, s: 0.2 } } },
  { id: 'struct', observations: { evidence: { c: 0.85, s: 0.9 }, reversibility: { c: 0.6, s: 0.7 } } },
  { id: 'runtime', observations: { outcome: { c: 0.7, s: 0.6 }, stability: { c: 0.9, s: 0.8 } } },
  { id: 'memory', observations: { evidence: { c: 0.5, s: 0.5 }, outcome: { c: 0.6, s: 0.55 } } },
];

export const STUDIO_NODES = [
  { id: 'active_probe', group: '自动探测', name: '自动试探与进度测速', desc: '让系统自己试探一轮：看看离目标还差多远、推进快不快、有没有卡住，需不需要换工具。',
    input: { purpose: '把经验检索页做成三栏透明工作台', desiredEntities: ['studio', 'catalog'], actualEntities: ['catalog'] },
    params: [rng('expectedDrop', '预期这一轮能缩近多少距离', 0, 1, 0.01, 0.1, '数值越大表示期望这一步进步越大')] },
  { id: 'view_sense', group: '检查与把关', name: '多角度交叉查冲突与盲区', desc: '把不同来源的信息放一起比对：找出互相打架的地方和还没盖住的盲区。',
    input: { views: SAMPLE_VIEWS, probes: [], targets: [], bridges: [] },
    params: [rng('tau', '多确信才算真冲突', 0.1, 1, 0.05, 0.7, '可信度高于这个值才会拉响冲突警报'), rng('c0', '基础起步成本', 0.05, 1, 0.05, 0.5, '防止免费工具无限抢跑的最小固定成本')] },
  { id: 'cockpit_search', group: '查询与结果', name: '经验与教训分类搜索', desc: '按类型、场景、重要程度和长短，快速搜历史经验和踩过的坑。',
    input: { q: '' },
    params: [sel('kind', '查哪一类', ['', 'experience', 'lesson', 'rule'], ''), sel('severity', '重要程度', ['', 'high', 'medium', 'low'], ''), sel('sort', '怎么排序', ['recent', 'hits', 'severity', 'shortest'], 'recent'), sw('cleanOnly', '只看清爽人话（隐藏系统噪音）', true, '自动隐藏程序抓进来的长串报错堆栈'), numb('pageSize', '每页显示几条', 1, 100, 10)] },
  { id: 'purpose_loop', group: '我有什么与要做什么', name: '目标翻译与红线预检', desc: '把你的一句大白话翻译成清晰要求，提前检查有没有撞红线（只预览，绝不乱改数据）。',
    input: { purpose: '帮我整理经验库，但不要删除任何文件' },
    params: [sel('mode', '运行方式', ['preview'], 'preview', '工作台默认只预览不落盘，安全无副作用')] },
  { id: 'policy_plane', group: '检查与把关', name: '五项红线逐条把关', desc: '目的、证据、操作、退路、主动权五项各自独立检查，任何一项不达标就拦下来，不能拿别的项凑数。',
    input: { model: 'claude-sonnet', compass: { P: 0.8, C: 0.7, O: 0.6, L: 0.9, I: 0.5 } },
    params: [rng('overrideI', '临时调整第 5 项（主动权）分数', 0, 1, 0.05, 0.5, '拉低到 0.3 以下试试看会不会立刻被拦下'), sw('applyOverride', '启用临时调整', false)] },
  { id: 'state_plane', group: '检查与把关', name: '三本账只读对账', desc: '只看不改，把执行记录、已确认事实和待办收口三本账核对一遍，看看有没有对不上或损坏的行。',
    input: {},
    params: [sw('includeSnapshot', '同时显示详细快照', true)] },
  { id: 'host_tools', group: '我有什么与要做什么', name: '检查电脑上有哪些工具可用', desc: '只读检查本机装没装 node、git、python、docker 等常用命令行工具。',
    input: { probes: null },
    params: [numb('timeoutMs', '单个工具检查超时（毫秒）', 200, 5000, 2000)] },
];

export const studioCatalog = () => ({ ok: true, groups: GROUPS, nodes: STUDIO_NODES });

const finite = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
/** 按 schema 校正参数：缺省取 default，数值夹到 [min,max]，select 不在选项内回落默认 */
export function normalizeParams(node, raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const p of node.params) {
    const v = src[p.key];
    if (p.type === 'switch') out[p.key] = typeof v === 'boolean' ? v : p.default;
    else if (p.type === 'select') out[p.key] = p.options.includes(v) ? v : p.default;
    else out[p.key] = Math.min(p.max, Math.max(p.min, finite(v, p.default)));
  }
  return out;
}

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const arr = (x) => (Array.isArray(x) ? x : []);
const cleanViews = (xs) => arr(xs).filter((v) => v && typeof v === 'object' && !Array.isArray(v) && v.observations && typeof v.observations === 'object').slice(0, 64);

/** 单步透明执行：返回 { status, body }。deps = { dataDir, activeViewLoop, humanCockpit, policyPlane, statePlane } */
export async function runStudioNode(req, deps) {
  const body = obj(req);
  const node = STUDIO_NODES.find((n) => n.id === body.nodeId);
  if (!node) return { status: 404, body: { ok: false, error: 'unknown_node', nodeId: String(body.nodeId ?? ''), known: STUDIO_NODES.map((n) => n.id) } };
  const input = body.input && typeof body.input === 'object' ? body.input : {};
  const params = normalizeParams(node, body.params);
  const t0 = process.hrtime.bigint();
  let output;
  try {
    if (node.id === 'active_probe') {
      output = await deps.activeViewLoop.runProbeRound({ purpose: String(input.purpose || ''), expectedDrop: params.expectedDrop, desiredEntities: arr(input.desiredEntities), actualEntities: arr(input.actualEntities), hostProbes: Array.isArray(input.hostProbes) ? input.hostProbes : null, customViews: Array.isArray(input.customViews) ? input.customViews : null });
    } else if (node.id === 'view_sense') {
      output = evaluateViewSense({ views: cleanViews(input.views), probes: arr(input.probes), tau: params.tau, c0: params.c0, targets: arr(input.targets), bridges: arr(input.bridges) });
    } else if (node.id === 'cockpit_search') {
      output = searchAndClassify(deps.dataDir, { q: String(input.q || ''), kind: params.kind, severity: params.severity, sort: params.sort, cleanOnly: params.cleanOnly, pageSize: params.pageSize });
    } else if (node.id === 'purpose_loop') {
      output = deps.humanCockpit.translatePurpose({ purpose: String(input.purpose || ''), mode: params.mode });
    } else if (node.id === 'policy_plane') {
      const compass = { ...obj(input.compass) };
      if (params.applyOverride) compass.I = params.overrideI;
      output = { ...deps.policyPlane.decide({ traceId: 'studio-run-node', model: String(input.model || ''), quota: obj(input.quota), compass }), compassUsed: compass };
    } else if (node.id === 'state_plane') {
      output = { ...deps.statePlane.alignCheck(), ...(params.includeSnapshot ? { snapshot: deps.statePlane.snapshot() } : {}) };
    } else {
      output = detectHostTools({ ...(Array.isArray(input.probes) ? { probes: input.probes } : {}), timeoutMs: params.timeoutMs });
    }
  } catch (err) {
    const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;
    return { status: 500, body: { ok: false, nodeId: node.id, durationMs, inputEcho: input, paramsEcho: params, error: 'node_failed', message: String(err?.message || err) } };
  }
  const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;
  return { status: 200, body: { ok: true, nodeId: node.id, durationMs, inputEcho: input, paramsEcho: params, output } };
}
