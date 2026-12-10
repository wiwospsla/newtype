// cage-app/active_view_loop.mjs — 主动谦卑试探与多模态视图循环中枢（零外部 npm 依赖）
// 每轮：能力/盲区自定位 → 谦卑假设卡 → 选 1 个生成器产出新好视图 → 重算 → 4 感 + 谦卑更新 + 统御官回报。
// 数学（逐字）：p=min(.95,max(.05,p0)); x=D_prev-D_now; predError=|x-h|/max(h,eps); stall=|x|<=eps?prev+1:0;
//   shouldSwitch=(x<-eps)||(stall>=5)（切换后 stall 归 0）; sPlus=min(1,max(0,x/eps-1)); sMinus=min(1,max(0,-x/eps-1));
//   pNext=p+(.95-p)*sPlus-.5*p*sMinus。K=((1+wp)/2)*(S/(1+S))，S=D+m+beta1+q；进度条非补偿 4 维，allClosed 为唯一全闭闸门。
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { fetchEmbeddingDistance, buildComfyWorkflow, dispatchComfyDiffusion } from '../tools/multimodal_runtime_adapter.mjs';
import { evaluateViewSense } from './view_sense_engine.mjs';
import { evaluateSupervisorQuota } from '../core/blueprint_reconciler.mjs';
import { sourceFromViewSense } from '../core/mediator_governor.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { assessOpenSelfPosition } from '../core/self_calibration.mjs';
import { runExplorationStep, REGIMES } from '../core/exploration_gene.mjs';

export const GENERATORS = Object.freeze(['struct_probe', 'runtime_probe', 'multimodal_semantic_probe', 'memory_probe']);
export const SCALES = Object.freeze(['entity', 'view', 'cross_view', 'system']);
export const STALL_LIMIT = 5;
const EPS_DEFAULT = 0.02;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const finite = (x, d) => (Number.isFinite(Number(x)) ? Number(x) : d);
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** 谦卑更新：超额改善不算失败；噪声带连停 5 步或退化 x<-eps 才切换；噪声带内置信不动 */
export function humbleStep({ p0 = 0.5, x = 0, h = 0.1, eps = EPS_DEFAULT, prevStall = 0 } = {}) {
  const e = finite(eps, EPS_DEFAULT) > 0 ? finite(eps, EPS_DEFAULT) : EPS_DEFAULT;
  const hh = finite(h, 0.1) > 0 ? finite(h, 0.1) : 0.1;
  const xx = finite(x, 0); const p = Math.min(0.95, Math.max(0.05, finite(p0, 0.5)));
  const predError = Math.abs(xx - hh) / Math.max(hh, e);
  const rawStall = Math.abs(xx) <= e ? finite(prevStall, 0) + 1 : 0;
  const shouldSwitch = (xx < -e) || (rawStall >= STALL_LIMIT);
  const sPlus = Math.min(1, Math.max(0, xx / e - 1)); const sMinus = Math.min(1, Math.max(0, -xx / e - 1));
  const pNext = p + (0.95 - p) * sPlus - 0.5 * p * sMinus;
  const verdict = xx < -e ? 'DEGRADED_SWITCH' : shouldSwitch ? 'STALLED_SWITCH' : xx > e ? 'PROGRESSING' : 'NOISE_HOLD';
  return { x: xx, h: hh, eps: e, predError, rawStall, stallCount: shouldSwitch ? 0 : rawStall, shouldSwitch, confidenceBefore: p, confidenceAfter: pNext, sPlus, sMinus, verdict };
}

/** 主观动势能 K（恒 <1、无奇点）+ 非补偿 4 维进度条 + 并列瓶颈维度全返回 */
export function kineticSenses({ D = 1, m = 0, beta1 = 0, q = 0, wp = 0.5, eps = EPS_DEFAULT } = {}) {
  const Dt = clamp(finite(D, 1), 0, 1); const M = Math.max(0, finite(m, 0)); const B = Math.max(0, finite(beta1, 0)); const Q = Math.max(0, finite(q, 0));
  const R = M + B + Q; const S = Dt + R; const w = clamp(finite(wp, 0.5), 0, 1);
  const K = ((1 + w) / 2) * (S / (1 + S));
  const progress = { distance: 1 - Dt, coverage: 1 / (1 + M), topology: 1 / (1 + B), consistency: 1 / (1 + Q) };
  const lo = Math.min(...Object.values(progress));
  const bottlenecks = Object.keys(progress).filter((k) => progress[k] === lo);
  const e = finite(eps, EPS_DEFAULT) > 0 ? finite(eps, EPS_DEFAULT) : EPS_DEFAULT;
  const allClosed = Dt <= e && M === 0 && B === 0 && Q === 0;
  return { D: Dt, m: M, beta1: B, q: Q, R, S, K, progress, bottlenecks, allClosed };
}

/** 只读查手册：仅白名单工具 + 固定 --help 参数，无 shell、2s 超时、截断 400 字；绝不执行任意命令 */
export const HELP_WHITELIST = Object.freeze(['node', 'git', 'python', 'rg', 'tar', 'gh', 'docker', 'curl', 'pwsh']);
export function readToolHelp(tool) {
  const id = String(tool ?? '');
  if (!HELP_WHITELIST.includes(id)) return { tool: id, ok: false, reason: 'NOT_WHITELISTED' };
  try {
    const r = spawnSync(id, ['--help'], { encoding: 'utf8', timeout: 2000, windowsHide: true, shell: false });
    const text = String(r.stdout || r.stderr || '').split(/\r?\n/).slice(0, 8).join('\n').slice(0, 400);
    return { tool: id, ok: !r.error && Boolean(text), snippet: text };
  } catch (e) { return noteFault('active_view_loop.readToolHelp', e, { tool: id, ok: false, reason: 'SPAWN_FAILED' }); }
}

const withTimeout = (p, ms, label) => {
  let timer = null;
  return Promise.race([
    Promise.resolve(p).finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label}_TIMEOUT`)), ms); }),
  ]);
};

const mergeViews = (base, extra) => {
  const out = (Array.isArray(base) ? base : []).map((v) => ({ ...v, observations: { ...(v?.observations && !Array.isArray(v.observations) ? v.observations : {}) } }));
  for (const v of Array.isArray(extra) ? extra : []) {
    if (!v || typeof v !== 'object' || Array.isArray(v.observations)) continue;
    const hit = out.find((o) => o.id === v.id);
    if (hit) hit.observations = { ...hit.observations, ...(v.observations || {}) }; else out.push({ ...v, observations: { ...(v.observations || {}) } });
  }
  return out;
};
const senseOf = (vs) => ({ m: vs.nextProbe?.absentViews?.length ?? 0, beta1: vs.nerveTopology?.betti1 ?? 0, q: vs.alerts?.length ?? 0, D: vs.blueprint?.D ?? 1 });

export function createActiveViewLoop({ dataDir, getBaseViews = () => [], embeddingUrl = process.env.CAGE_EMBEDDING_URL || '', comfyUrl = process.env.CAGE_COMFY_URL || '' } = {}) {
  const history = []; const generated = []; let confidence = 0.5; let stallCount = 0; let scale = 0; let lastTool = null; let last = null; const triedGenerators = []; const regimeCounts = Object.fromEntries(REGIMES.map((r) => [r, 0])); let lastGene = null;
  const baseViews = () => { try { return getBaseViews() || []; } catch (e) { return noteFault('active_view_loop.getBaseViews', e, []); } };
  const evalAll = (extra, prev) => evaluateViewSense({ views: mergeViews(mergeViews(baseViews(), generated), extra), tau: 0.7, previousSnapshot: prev });

  const gens = {
    struct_probe: ({ desiredEntities, actualEntities }) => {
      const have = new Set(actualEntities); const obs = {};
      for (const e of desiredEntities) obs[e] = { c: 0.8, s: have.has(e) ? 0.9 : 0.2 };
      return [{ id: 'struct', observations: { struct_alignment: { c: 0.8, s: desiredEntities.length ? desiredEntities.filter((e) => have.has(e)).length / desiredEntities.length : 0.5 }, ...obs } }];
    },
    runtime_probe: ({ host }) => [{ id: 'runtime', observations: { host_tools: { c: 0.8, s: host.totalProbed ? host.availableCount / host.totalProbed : 0 }, node_runtime: { c: 0.9, s: host.availableIds.includes('node') ? 1 : 0 } } }],
    memory_probe: () => {
      let n = 0; try { n = fs.readdirSync(String(dataDir)).length; } catch (e) { noteFault('active_view_loop.memory_probe', e, 0); }
      return [{ id: 'memory', observations: { memory_store: { c: n / (n + 3), s: n > 0 ? 1 : 0 } } }];
    },
    multimodal_semantic_probe: async ({ purpose, desiredEntities, actualEntities }) => {
      const out = []; const goal = purpose || desiredEntities.join(' ');
      try {
        const r = await withTimeout(fetchEmbeddingDistance({ baseUrl: embeddingUrl, model: 'nomic-embed-text', textA: goal, textB: actualEntities.join(' ') || goal }), 15000, 'EMBEDDING');
        out.push({ id: 'intent', observations: { semantic_alignment: { c: 0.7, s: 1 - r.distance } } });
        if (comfyUrl) {
          const wf = buildComfyWorkflow({ prompt: goal, cfg: 5 + 4 * r.distance });
          const d = await withTimeout(dispatchComfyDiffusion({ comfyUrl, workflow: wf }), 15000, 'COMFYUI');
          out.push({ id: 'intent', observations: { visual_sketch: { c: 0.6, s: d.ok ? 1 : 0 } } });
        }
      } catch (e) { noteFault('active_view_loop.multimodal', e, null); }
      return out;
    },
  };
  const usable = (g, a, host) => (g === 'runtime_probe' ? host.availableCount > 0 : g === 'multimodal_semantic_probe' ? Boolean(a.purpose || a.desiredEntities.length) : true);
  const pick = (bottlenecks, absent, a, host, avoid) => {
    const viewGen = { intent: 'multimodal_semantic_probe', struct: 'struct_probe', runtime: 'runtime_probe', memory: 'memory_probe' };
    const byDim = { distance: 'multimodal_semantic_probe', coverage: viewGen[absent[0]] || 'struct_probe', topology: 'struct_probe', consistency: 'runtime_probe' };
    const order = [...new Set([...bottlenecks.map((b) => byDim[b]), ...absent.map((v) => viewGen[v]), ...GENERATORS])].filter(Boolean);
    const ok = order.filter((g) => usable(g, a, host));
    return ok.find((g) => g !== avoid) ?? ok[0] ?? 'struct_probe';
  };

  async function runProbeRound({ purpose = '', expectedDrop = 0.1, desiredEntities = [], actualEntities = [], hostProbes = null, customViews = null, taskComplexity = null, unknownTools = [], missingModalities = null, currentModel = 'local', availableModels = [] } = {}) {
    const a = { purpose: String(purpose ?? ''), desiredEntities: (Array.isArray(desiredEntities) ? desiredEntities : []).map(String), actualEntities: (Array.isArray(actualEntities) ? actualEntities : []).map(String) };
    const host = detectHostTools(Array.isArray(hostProbes) ? { probes: hostProbes } : {});
    const before = evalAll(null, null); const sb = senseOf(before);
    if (!history.length) history.push({ t: 0, D: sb.D, stateSig: 'init' });
    const fsBefore = kineticSenses({ ...sb, wp: confidence });
    const avoid = last?.humbleUpdate?.shouldSwitch ? lastTool : null;
    const selectedGenerator = pick(fsBefore.bottlenecks, before.nextProbe?.absentViews ?? [], a, host, avoid);
    const hypothesis = { priorConfidence: Math.min(0.95, confidence), expectedDrop: finite(expectedDrop, 0.1), selectedGenerator, bottlenecks: fsBefore.bottlenecks, falsifier: `D 未下降超过噪声带（连 ${STALL_LIMIT} 步）或 D 回升 > eps 即证伪并换工具/跨刻度`, hostAvailable: host.availableIds };
    let produced = [];
    try { produced = (await gens[selectedGenerator]({ ...a, host })) || []; } catch (e) { noteFault(`active_view_loop.${selectedGenerator}`, e, null); }
    generated.push(...produced);
    const vs = evalAll(customViews, before); const sn = senseOf(vs);
    const hu = humbleStep({ p0: confidence, x: sb.D - sn.D, h: hypothesis.expectedDrop, prevStall: stallCount });
    history.push({ t: history.length, D: sn.D, stateSig: JSON.stringify(vs.snapshot?.states ?? {}) });
    const quota = evaluateSupervisorQuota({ history: history.map((f) => ({ D: f.D, stateSig: f.stateSig })) });
    confidence = hu.confidenceAfter; stallCount = hu.stallCount; if (hu.shouldSwitch) scale = (scale + 1) % SCALES.length; lastTool = selectedGenerator;
    const ks = kineticSenses({ ...sn, wp: confidence });
    const fourSenses = { distance: ks.D, scale: { index: scale, name: SCALES[scale] }, progress: ks.progress, velocity: quota.v, accel: quota.accel, tau: quota.tau, K: ks.K, allClosed: ks.allClosed, bottlenecks: ks.bottlenecks };
    const humbleUpdate = { x: r6(hu.x), predError: r6(hu.predError), stallCount: hu.stallCount, shouldSwitch: hu.shouldSwitch, confidenceBefore: hu.confidenceBefore, confidenceAfter: r6(hu.confidenceAfter), verdict: hu.verdict };
    const governorSource = sourceFromViewSense(vs, { ...fourSenses, shouldSwitch: hu.shouldSwitch });
    const absent = vs.nextProbe?.absentViews ?? []; const strs = (v) => (Array.isArray(v) ? v.map(String) : []);
    const complexity = taskComplexity == null ? Math.min(1, 0.3 + 0.1 * a.desiredEntities.length + a.purpose.length / 200) : finite(taskComplexity, 0.5);
    const unknown = strs(unknownTools);
    const openSelfPosition = assessOpenSelfPosition({ taskComplexity: complexity, currentModel, availableModels: strs(availableModels), hostTools: host.availableIds, modalities: (vs.snapshot?.states ? Object.keys(vs.snapshot.states) : []).filter((k) => !absent.includes(k)), missingModalities: missingModalities == null ? absent : strs(missingModalities), unknownTools: unknown, confidence });
    const toolHelp = unknown.slice(0, 3).map(readToolHelp);
    // 探索基因：q=冲突数；gaps=缺席视图 + 未覆盖目标实体；候选=本机可用生成器及其能补的视图空缺（不能补实体空缺，诚实报 BLOCKED）
    const viewOf = { struct_probe: 'struct', runtime_probe: 'runtime', memory_probe: 'memory', multimodal_semantic_probe: 'intent' };
    const haveEntities = new Set(a.actualEntities);
    const gaps = [...absent.map((v) => `view:${v}`), ...a.desiredEntities.filter((e) => !haveEntities.has(e)).map((e) => `entity:${e}`)];
    const candidates = GENERATORS.filter((g) => usable(g, a, host)).map((g) => ({ id: g, cover: [`view:${viewOf[g]}`], delta: finite(expectedDrop, 0.1) }));
    const explorationGene = runExplorationStep({ q: sn.q, gaps, D: sn.D, candidates, triedIds: triedGenerators });
    regimeCounts[explorationGene.regime] += 1; lastGene = explorationGene;
    if (!triedGenerators.includes(selectedGenerator)) triedGenerators.push(selectedGenerator);
    last = { ok: true, t: history.length - 1, explorationGene, openSelfPosition, toolHelp, hypothesis, fourSenses, humbleUpdate, governorSource, host: { availableIds: host.availableIds, totalProbed: host.totalProbed }, quota: { status: quota.status, nextQuota: quota.nextQuota }, produced: produced.length, viewSense: { K: vs.K, alerts: vs.alerts.length, absentViews: vs.nextProbe?.absentViews ?? [] } };
    return last;
  }
  const getStatus = () => ({ ok: true, rounds: Math.max(0, history.length - 1), historyLength: history.length, confidence, stallCount, scale: { index: scale, name: SCALES[scale] }, lastTool, fourSenses: last?.fourSenses ?? null, humbleUpdate: last?.humbleUpdate ?? null });
  const getExplorationStatus = () => ({ ok: true, rounds: regimeCounts.REPAIR + regimeCounts.EXPLORE + regimeCounts.COMPLETE + regimeCounts.CONVERGED, explorationGene: lastGene, regimeDistribution: { ...regimeCounts }, triedIds: [...triedGenerators] });
  return { runProbeRound, getStatus, getExplorationStatus };
}
