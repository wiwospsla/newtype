// cage-app/governor_forecast.mjs — 统御官「可能性与预测」模块（零依赖 · 纯只读不写盘 · <=120 行）
// 神经符号混合搜 Bug 思路：静态张力图谱(CPG) + Co-change 趋势 + 属性/变异验证 + 泡壁流速 + 对抗复核。
// 概率来源：启发式先验 + 实测信号线性加权（动量/压差/错误率/张力），未做历史回测；只用于排序与风险提示，不是频率统计，且钳在 [0.05, 0.95]。
import { detectMotionTrends } from './spiderweb_host.mjs';
import { measureBoundaryFlow } from './topology_fiber.mjs';
import { dispatchDownstreamCommand } from '../core/mediator_governor.mjs';

const r3 = (x) => Math.round(x * 1000) / 1000;
export const clampP = (x) => r3(Math.min(0.95, Math.max(0.05, Number.isFinite(x) ? x : 0.05)));
const risk = (p) => (p >= 0.6 ? 'high' : p >= 0.35 ? 'medium' : 'low');
export const CALIBRATION = { source: 'heuristic-prior+live-signals', backtested: false, note: '启发式先验 + 实测信号加权，未经历史回测；仅供排序与风险提示，不代表真实发生频率' };

export function forecastGovernorPossibilities(rootDir, { dataDir = null, utterance = '', windowMs = 3600000 } = {}) {
  const win = Number(windowMs) > 0 ? Number(windowMs) : 3600000; const text = typeof utterance === 'string' ? utterance.trim() : '';
  const t = detectMotionTrends(rootDir, { dataDir, windowMs: win }); const f = measureBoundaryFlow(rootDir, { dataDir, windowMs: win });
  const gov = text ? dispatchDownstreamCommand(text) : null; const w = f.worldLocalization; const ev = f.runtimeFlux;
  const lat = t.latentTargets; const movers = t.activeMovers; const topLat = lat.slice(0, 3); const topMom = topLat.length ? topLat.reduce((s, x) => s + x.momentum, 0) / topLat.length : 0;
  const tensionN = lat.filter((x) => /张力/.test(x.whyLatent)).length; const kindsOf = (xs) => [...new Set(xs.map((x) => x.kind))];
  const ids = (xs, n = 5) => xs.slice(0, n).map((x) => x.id); const hours = r3(win / 3600000);
  const horizon = `下一轮改动（约 ${hours}h 窗口内）`;
  const wallLat = lat.filter((x) => x.layer === 'wall');
  const raw = [
    { id: 'P_LATENT_EXTENSION', title: '潜在延伸对象被连带改动', p: 0.15 + 0.65 * topMom + (t.trendVectors.length ? 0.08 : 0), horizon, triggerCondition: `已在动节点 ${movers.length} 个，1 跳邻居/张力/共变把动量传给 ${lat.length} 个潜在对象`, nodes: ids(lat), action: topLat[0]?.nextExtension ?? '先读在动节点的 1 跳邻居，再决定是否扩大改动面' },
    { id: 'P_CROSS_KIND_DRIFT', title: '只改单一类，测试/文档/UI 口径漂移', p: t.narrowVisionWarning ? 0.58 + 0.1 * Math.min(1, lat.length / 12) : 0.12 + 0.15 * Math.min(1, kindsOf(lat).length / 4), horizon, triggerCondition: t.narrowVisionWarning ?? '动量跨多类但仍有未同步的绑定测试/文档', nodes: ids(lat.filter((x) => x.kind !== (t.activeKinds[0] ?? ''))), action: '改完代码后同步跑绑定测试，并核对 rule_doc / ui 的口径' },
    { id: 'P_WALL_REGRESSION', title: '泡壁入口（路由/UI/配置）出现回归或错误回执', p: 0.08 + 0.45 * w.pressureGradient + 0.25 * ev.errorRate + 0.2 * (f.wallActiveRatio ?? 0), horizon, triggerCondition: `流态 ${w.flowRegime}，压差 ${w.pressureGradient}，错误率 ${ev.errorRate}（事件 ${ev.recentEvents}）`, nodes: ids(wallLat.length ? wallLat : f.changeFlux.hotspots), action: w.positioningAdvice },
    { id: 'P_TENSION_AMPLIFIED', title: '跨视角张力在改动后被放大', p: 0.1 + 0.1 * Math.min(4, tensionN) + 0.1 * (movers.length ? 1 : 0), horizon, triggerCondition: `潜在对象中有 ${tensionN} 个命中跨视角张力`, nodes: ids(lat.filter((x) => /张力/.test(x.whyLatent))), action: '先清张力文件的最小问题，再扩展新改动，避免在冲突上叠加' },
  ];
  if (gov) raw.push({ id: 'P_INTENT_SCOPE_CREEP', title: '用户新意图拆出的子任务范围蔓延', p: 0.15 + 0.1 * Math.min(4, Math.max(0, gov.subTasks.length - 1)) + (gov.needConfirm ? 0.2 : 0), horizon, triggerCondition: `指令拆出 ${gov.subTasks.length} 个子任务${gov.needConfirm ? '，且需要先确认' : ''}`, nodes: ids(lat, 3), action: gov.needConfirm ? gov.confirmQuestion : '按 commitId 逐条对账，一次只推进 1 个子任务' });
  else raw.push({ id: 'P_STABLE_NO_CHANGE', title: '短期内保持平稳，无明显新增改动', p: 0.6 - 0.5 * Math.max(...raw.map((x) => clampP(x.p))), horizon, triggerCondition: '动量、压差、错误率都低于阈值', nodes: [], action: '维持现状，按需跑门禁即可，不必主动扩大改动面' });
  const possibilities = raw.map(({ p, nodes, action, ...rest }) => ({ ...rest, probability: clampP(p), expectedImpactNodes: nodes, riskLevel: risk(clampP(p)), recommendedAction: action, calibration: CALIBRATION.source })).sort((a, b) => b.probability - a.probability || a.id.localeCompare(b.id)).slice(0, 5);
  const seen = new Set(); const hot = [...lat, ...movers].sort((a, b) => b.momentum - a.momentum || a.id.localeCompare(b.id)).filter((x) => !seen.has(x.id) && seen.add(x.id)).slice(0, 5);
  const modes = [
    { mode: 'SYNC_DRIFT', likelihood: clampP(t.narrowVisionWarning ? 0.6 : 0.2), evidence: t.narrowVisionWarning ?? '动量覆盖多类', guard: '改代码必同步绑定测试与文档' },
    { mode: 'WALL_ERROR_BURST', likelihood: clampP(0.08 + 0.5 * ev.errorRate + 0.3 * w.pressureGradient), evidence: `${w.flowRegime} · 错误率 ${ev.errorRate} · 压差 ${w.pressureGradient}`, guard: '先查错误回执定位出错入口，修稳再继续' },
    { mode: 'TENSION_STACKING', likelihood: clampP(0.1 + 0.1 * Math.min(4, tensionN)), evidence: `潜在对象张力命中 ${tensionN}`, guard: '先清张力再叠加新改动' },
    { mode: 'OVERTHINK_SPREAD', likelihood: clampP(0.1 + 0.05 * Math.min(6, lat.length) + (gov?.subTasks.length > 3 ? 0.15 : 0)), evidence: `潜在对象 ${lat.length} 个，改动面易越扩越大`, guard: '防越想越傻：连续 3 步无新证据即停' },
  ].sort((a, b) => b.likelihood - a.likelihood).slice(0, 4);
  const v0 = t.trendVectors[0]; const evidence = (movers.length ? 1 : 0) + (ev.recentEvents > 0 ? 1 : 0) + (v0 ? 1 : 0) + (t.gitCoChange?.available ? 1 : 0);
  const predictions = { nextLikelyHotspots: hot.map((x) => ({ id: x.id, kind: x.kind, layer: x.layer, momentum: x.momentum, probability: clampP(0.1 + 0.8 * x.momentum), reason: x.whyLatent || '近期已被修改，仍在动' })), nextLikelyFailureModes: modes, dominantTrend: v0 ? `${v0.fromCluster}→${v0.towardKinds[0]}（强度 ${v0.strength}）` : `无明显延伸方向（${w.flowRegime}）`, confidence: clampP(0.25 + 0.15 * evidence), antiOverthinkLimit: 3 };
  const bugHuntBlueprint = [
    { layer: 1, name: '1.静态张力与跨类图谱', focus: ids(lat.filter((x) => /张力/.test(x.whyLatent)), 3), action: '扫 8 类异构节点图 + 跨视角张力，圈出可疑文件与调用环' },
    { layer: 2, name: '2.共变趋势潜在对象预检', focus: ids(lat, 3), action: `读 git 共变 + 1 跳邻居；共变记录${t.gitCoChange?.available ? `可用（${t.gitCoChange.commits} 个提交）` : '不可用，退化为邻域传播'}` },
    { layer: 3, name: '3.边界/属性/变异反向测试', focus: ids(movers, 3), action: '对在动节点构造边界值、不变量属性与变异体，期望测试必红再转绿' },
    { layer: 4, name: '4.泡壁运行时流速与错误归因', focus: ids(wallLat.length ? wallLat : f.changeFlux.hotspots, 3), action: `按回执错误率 ${ev.errorRate} 归因到泡壁入口，区分外侧冲击与内部缺陷` },
    { layer: 5, name: '5.无长提示词 DS 四段论对抗复核', focus: [], action: '把候选问题交 DS 做「主张/证据/反例/结论」四段论，只收有文件原文证据的缺陷' },
  ];
  return { ok: true, readOnly: true, rootDir: t.rootDir, windowMs: win, utterance: text, governor: gov && { ledgerId: gov.ledgerId, subTaskCount: gov.subTasks.length, needConfirm: gov.needConfirm, confirmQuestion: gov.confirmQuestion }, calibration: CALIBRATION,
    signals: { flowRegime: w.flowRegime, pressureGradient: w.pressureGradient, errorRate: ev.errorRate, activeMovers: movers.length, latentTargets: lat.length, trendVectors: t.trendVectors.length, narrowVision: !!t.narrowVisionWarning, gitCoChangeAvailable: !!t.gitCoChange?.available },
    possibilities, predictions, bugHuntBlueprint };
}
