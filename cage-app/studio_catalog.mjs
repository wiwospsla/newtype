// cage-app/studio_catalog.mjs — Glass-Box Studio 的 7 个可调模块：元信息（目录 + 参数 schema）与单步透明执行器（零依赖）
// 执行器只调用既有只读/沙盒能力：不写本体、不改配置。policy_plane 会向 decision_log.jsonl 追加 1 行审计（与 /api/cockpit/purpose 同口径）。
import { evaluateViewSense } from './view_sense_engine.mjs';
import { searchAndClassify } from './cockpit_search.mjs';
import { detectHostTools } from '../tools/detect_host_tools.mjs';

export const GROUPS = ['输入与读取', '认知平面', '主动探测工具', '输出与检索'];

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
  { id: 'active_probe', group: '主动探测工具', name: '主动谦卑试探与 4 感循环', desc: '跑一轮试探：假设 → 探测本机工具 → 更新信心，输出距离/刻度/进度/退路 4 感。',
    input: { purpose: '把经验检索页做成三栏透明工作台', desiredEntities: ['studio', 'catalog'], actualEntities: ['catalog'] },
    params: [rng('expectedDrop', '预期距离下降 expectedDrop', 0, 1, 0.01, 0.1, '本轮假设能把距离 D 压低多少，越大越激进')] },
  { id: 'view_sense', group: '认知平面', name: '递归好视图神经拓扑与 β1 环洞', desc: '多视图一致性推演：注意力、视差、高置信冲突告警、β1 环洞。',
    input: { views: SAMPLE_VIEWS, probes: [], targets: [], bridges: [] },
    params: [rng('tau', '高置信阈值 tau', 0.1, 1, 0.05, 0.7, '置信度 ≥ tau 才参与冲突判定'), rng('c0', '先验置信 c0', 0.05, 1, 0.05, 0.5)] },
  { id: 'cockpit_search', group: '输出与检索', name: '经验/教训 4 维智能分类检索', desc: '只读检索经验/教训/规则，按 kind/scene/severity/lengthBucket 分类。',
    input: { q: '' },
    params: [sel('kind', '类别 kind', ['', 'experience', 'lesson', 'rule'], ''), sel('severity', '严重度 severity', ['', 'high', 'medium', 'low'], ''), sel('sort', '排序 sort', ['recent', 'hits', 'severity', 'shortest'], 'recent'), sw('cleanOnly', '仅干净条目 cleanOnly', true, '过滤自动采集的噪音'), numb('pageSize', '每页条数 pageSize', 1, 100, 10)] },
  { id: 'purpose_loop', group: '输入与读取', name: '双向目的编译与 Policy 预检', desc: '把一句目的编译成约束，并用策略平面预检红线（只预览，不入库）。',
    input: { purpose: '帮我整理经验库，但不要删除任何文件' },
    params: [sel('mode', '模式 mode', ['preview'], 'preview', '工作台只允许 preview，确认入库需口令')] },
  { id: 'policy_plane', group: '认知平面', name: '五维非补偿策略 PDP 仿真', desc: '五维罗盘 P/C/O/L/I 各自独立对照阈值，任一维不达标即否决。',
    input: { model: 'claude-sonnet', compass: { P: 0.8, C: 0.7, O: 0.6, L: 0.9, I: 0.5 } },
    params: [rng('overrideI', '覆盖 I 维分数', 0, 1, 0.05, 0.5, '临时改写 compass.I，观察非补偿否决'), sw('applyOverride', '启用 I 维覆盖', false)] },
  { id: 'state_plane', group: '认知平面', name: '三本账只读快照与对账', desc: '收据 / 信念 / 闭环三本账的只读快照与对齐检查。',
    input: {},
    params: [sw('includeSnapshot', '附带完整快照', true)] },
  { id: 'host_tools', group: '输入与读取', name: '本机可用工具能力边界雷达', desc: '探测本机 node/git/python 等是否可用（只读版本探针）。',
    input: { probes: null },
    params: [numb('timeoutMs', '单探针超时 timeoutMs', 200, 5000, 2000)] },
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
