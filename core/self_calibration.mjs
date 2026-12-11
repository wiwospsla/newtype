// core/self_calibration.mjs — LLM 自认知外部校准核（零 import · 纯函数 · <=195 行；Mode A 断言保守 + Mode B 提议反坍缩 可同工程并行）
// 根治 RLHF 过度自信：嘴上说的置信度不算数，由「原文证据 / 环境就绪 / 多采样一致率 / 历史胜率」物理封顶，再用 Brier 分数持续记账抓惯性吹牛。
// 依据：CMU《Confidence as Control》（置信度只有驱动动作才有意义）+ Semantic Entropy（多次采样的语义分歧度）+ Brier 校正。
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v, d) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const r4 = (v) => Math.round(v * 1e4) / 1e4;

export const NO_EVIDENCE_CAP = 0.45;
export const ENV_NOT_READY_CAP = 0.35;
export const PROCEED_THRESHOLD = 0.5;
export const MISCALIBRATED_BRIER = 0.25;

export const CALIBRATION_CONTRACT = Object.freeze({
  caps: Object.freeze({ noVerbatimEvidence: NO_EVIDENCE_CAP, envNotReady: ENV_NOT_READY_CAP }),
  controlActions: Object.freeze({
    ABSTAIN_DEFER: 'envReady=false：环境缺依赖/条件不具备，先停手请示或补环境',
    PROBE_FIRST: 'calibrated<0.5：先发起低成本认知探针拿证据，禁止盲写',
    PROCEED: 'calibrated>=0.5：可以动手',
  }),
  brier: Object.freeze({ miscalibratedAbove: MISCALIBRATED_BRIER, formula: '(predicted - (actual ? 1 : 0)) ** 2' }),
  history: 'domainHistory.n>=3 时用 0.6*经验胜率+0.4*agreement 压低虚高的 verbalConfidence',
});

/** 稳定键：字符串去空白大小写；对象按 key 排序后序列化，让「同一个结论」落进同一个簇 */
const canon = (v) => {
  if (typeof v === 'string') return v.trim().replace(/\s+/g, ' ').toLowerCase();
  const sortKeys = (x) => (Array.isArray(x) ? x.map(sortKeys) : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sortKeys(x[k])])) : x);
  return JSON.stringify(sortKeys(v)) ?? String(v);
};

/** ① 语义分歧度：主簇占比 = 一致率；dispersion = 1 - agreement。空输入视为完全无共识 */
export function measureAgreement(samples = []) {
  const list = arr(samples);
  if (!list.length) return { agreement: 0, dispersion: 1, samples: 0 };
  const counts = new Map();
  for (const s of list) { const k = canon(s); counts.set(k, (counts.get(k) ?? 0) + 1); }
  const agreement = Math.max(...counts.values()) / list.length;
  return { agreement: r4(agreement), dispersion: r4(1 - agreement), samples: list.length };
}

/** ② 扒皮校准 + 控制门禁：先按多采样一致率与历史胜率压低，再按证据/环境物理封顶，最后给硬动作裁决 */
export function calibrateSelfConfidence(o) { const { verbalConfidence = 0.9, domainHistory = { n: 0, wins: 0 }, agreement = 1, envReady = true, hasVerbatimEvidence = false } = o && typeof o === 'object' ? o : {};
  const verbal = clamp01(num(verbalConfidence, 0.9));
  const agree = clamp01(num(agreement, 1));
  const capsApplied = [];
  let calibrated = verbal;
  if (agree < 1) { calibrated *= agree; capsApplied.push('AGREEMENT_DISCOUNT'); }
  const n = Math.max(0, num(domainHistory?.n, 0));
  if (n >= 3) {
    const rate = clamp01(num(domainHistory?.wins, 0) / n);
    const blended = 0.6 * rate + 0.4 * agree;
    if (blended < calibrated) { calibrated = blended; capsApplied.push('HISTORY_WEIGHTED'); }
  }
  if (hasVerbatimEvidence === false && calibrated > NO_EVIDENCE_CAP) { calibrated = NO_EVIDENCE_CAP; capsApplied.push('NO_VERBATIM_EVIDENCE_CAP'); }
  if (envReady === false && calibrated > ENV_NOT_READY_CAP) { calibrated = ENV_NOT_READY_CAP; capsApplied.push('ENV_NOT_READY_CAP'); }
  calibrated = r4(Math.min(calibrated, verbal));
  const controlAction = envReady === false ? 'ABSTAIN_DEFER' : calibrated < PROCEED_THRESHOLD ? 'PROBE_FIRST' : 'PROCEED';
  return { ok: true, verbalConfidence: verbal, calibrated, overconfidenceGap: r4(Math.max(0, verbal - calibrated)), controlAction, capsApplied };
}

/** ③ Brier 记账：每次「预测置信度 vs 实际成败」追加一条；返回整本账的平均 Brier 与「说很稳却翻车」比例 */
export function recordCalibrationOutcome(ledger, o) { const { predicted, actual, domain = 'general' } = o && typeof o === 'object' ? o : {}; if (!ledger || typeof ledger !== 'object') ledger = {};
  if (!Array.isArray(ledger.records)) ledger.records = [];
  const p = clamp01(num(predicted, 0.5));
  const hit = actual ? 1 : 0;
  ledger.records.push({ domain: String(domain), predicted: p, actual: Boolean(actual), brier: r4((p - hit) ** 2) });
  const count = ledger.records.length;
  const brierScore = r4(ledger.records.reduce((s, x) => s + (x.predicted - (x.actual ? 1 : 0)) ** 2, 0) / count);
  const overconfidentRate = r4(ledger.records.filter((x) => x.predicted > PROCEED_THRESHOLD && !x.actual).length / count);
  return { brierScore, overconfidentRate, count, verdict: brierScore > MISCALIBRATED_BRIER ? 'MISCALIBRATED' : 'CALIBRATED' };
}

/** 工程师自我模型 → 各领域校准快照（只读纯计算）：用 domains[*] 里的 n/wins（或 attempts/passes）算历史胜率，再校准一个假想的「嘴上 0.9」 */
export function snapshotFromSelfModel(selfModel = {}, o) { const { verbalConfidence = 0.9, envReady = true } = o && typeof o === 'object' ? o : {};
  const domains = selfModel && typeof selfModel.domains === 'object' && selfModel.domains ? selfModel.domains : {};
  const rows = Object.entries(domains).map(([domain, d]) => {
    const n = num(d?.n ?? d?.attempts, 0); const wins = num(d?.wins ?? d?.passes ?? d?.success, 0);
    const c = calibrateSelfConfidence({ verbalConfidence, domainHistory: { n, wins }, envReady, hasVerbatimEvidence: true });
    return { domain, n, wins, winRate: n > 0 ? r4(wins / n) : null, calibrated: c.calibrated, overconfidenceGap: c.overconfidenceGap, controlAction: c.controlAction, capsApplied: c.capsApplied };
  });
  return { domainCount: rows.length, assumedVerbal: verbalConfidence, domains: rows };
}

/** Mode B 反模式坍缩检测：不考对错，只测多样度（互异提议数 / 总数）。低于 minDiversity = 变异产生器雷同坍缩，必须升温并松弛假设 */
export function detectProposerCollapse(proposals = [], o) { const { minDiversity = 0.4 } = o && typeof o === 'object' ? o : {};
  const list = arr(proposals);
  const floor = clamp01(num(minDiversity, 0.4));
  if (!list.length) return { ok: true, collapsed: false, diversity: 0, samples: 0, minDiversity: floor, action: 'AWAIT_PROPOSALS' };
  const diversity = r4(new Set(list.map(canon)).size / list.length);
  const collapsed = diversity < floor;
  return { ok: true, collapsed, diversity, samples: list.length, minDiversity: floor, action: collapsed ? 'RAISE_TEMP_AND_RELAX_ASSUMPTION' : 'KEEP_EXPLORING' };
}

const CHANNEL_LABELS = Object.freeze({ read_file: '文件原文(只读)', grep_code: '全仓正则检索', run_node_test: '0/1物理测试裁判', lookup_experience: '历史经验库', query_world_graph: '场景依赖图', pre_act_check: '动作前风险预演', checkpoint_workspace: '多文件事务快照' });

/** 立体自认知：① 我能拿到哪些一手证据通道 ② 此刻盲什么 ③ 怎么补盲 ④ 历史准度封顶后的置信度与硬动作。纯函数，不读盘 */
export function buildStereoscopicSelfModel(o) { const { availableTools = [], hasTests = true, hasSpatialTool = false, hasNetwork = false, userSpecClear = true, domainHistory = { n: 0, wins: 0 }, verbalConfidence = 0.85 } = o && typeof o === 'object' ? o : {};
  const tools = [...new Set(arr(availableTools).map(String))];
  const observableChannels = tools.map((tool) => ({ tool, channel: Object.hasOwn(CHANNEL_LABELS, tool) ? CHANNEL_LABELS[tool] : tool }));
  const hits = [
    [!hasTests, 'BLIND_RUNTIME_BEHAVIOR', '看不到代码跑起来对不对', '先写最小冒烟测试再改业务代码'],
    [!hasSpatialTool, 'BLIND_SPATIAL_GEOMETRY', '无肉眼/2D几何碰撞感知', '用脚本做数学/碰撞/边界自检，严禁靠文字盲猜坐标'],
    [!hasNetwork, 'BLIND_EXTERNAL_LIVE_STATE', '看不到外部实时服务/网页', '只基于本地磁盘事实与已有测试下结论'],
    [!userSpecClear, 'BLIND_USER_INTENT', '用户隐含约束未明', '先问1句反例确认再动手'],
    [!tools.includes('read_file'), 'BLIND_SOURCE_CODE', '看不到源码原文', '停止盲写，先申请读权限'],
  ].filter(([hit]) => hit);
  const blindSpots = hits.map(([, code, meaning]) => ({ code, meaning }));
  const acquisitionPlaybook = hits.map(([, code, , action]) => ({ blind: code, action }));
  const confidence = calibrateSelfConfidence({ verbalConfidence, domainHistory, hasVerbatimEvidence: tools.includes('read_file') });
  const seen = observableChannels.map((c) => (c.tool === c.channel ? c.tool : `${c.tool}=${c.channel}`)).join('、') || '无';
  const briefLine = `[立体自认知] 能获:${seen}｜盲区:${blindSpots.map((b) => b.code).join(',') || '无'}｜补盲:${acquisitionPlaybook.map((p) => p.action).join('；') || '无'}`;
  return { ok: true, observableChannels, blindSpots, acquisitionPlaybook, confidence, briefLine };
}

/** 工具认知 = 外界 ∩ 自认知 的 Affordance + 调用记忆驱动升维/演化（纯函数）：每把工具消除哪个盲区、作用在世界哪个对象；用得好升 L2 经验，连败提重构，没人桥接的盲区发“造新工具”信号 */
export function evaluateToolCognition(o) { const { toolSpecs = [], worldContext = {}, selfModel = null, usageHistory = [] } = o && typeof o === 'object' ? o : {};
  const blinds = arr(selfModel?.blindSpots).map((b) => ({ code: String(b?.code ?? b), meaning: String(b?.meaning ?? '') }));
  const blindSet = new Set(blinds.map((b) => b.code));
  const world = worldContext && typeof worldContext === 'object' ? worldContext : {};
  const mem = new Map();
  for (const u of arr(usageHistory)) {
    const id = String(u?.toolId ?? ''); const m = mem.get(id) ?? { uses: 0, fails: 0, lift: 0, errs: new Map() };
    m.uses += 1; m.lift += num(u?.lift, 0);
    if (u?.ok === false) { m.fails += 1; const e = String(u?.errorSig ?? 'UNKNOWN'); m.errs.set(e, (m.errs.get(e) ?? 0) + 1); }
    mem.set(id, m);
  }
  const covered = new Set();
  const toolAffordances = arr(toolSpecs).filter((t) => t && String(t.id ?? '')).map((t) => {
    const id = String(t.id);
    const bridges = [].concat(t.bridgesBlindSpot ?? []).map(String).filter((c) => blindSet.has(c));
    bridges.forEach((c) => covered.add(c));
    const m = mem.get(id) ?? { uses: 0, fails: 0, lift: 0, errs: new Map() };
    const raw = m.uses ? m.lift / m.uses : 0;
    const envBound = t.targetsEnv != null && Object.hasOwn(world, String(t.targetsEnv));
    const topError = [...m.errs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const status = m.fails >= 2 || (m.uses >= 2 && raw < 0) ? 'REFINE_OR_RETIRE_TOOL'
      : m.uses >= 2 && raw > 0 ? 'PROMOTE_TO_L2_EXPERIENCE'
        : !bridges.length && m.uses === 0 ? 'IDLE_NOISE_CANDIDATE' : 'KEEP_OBSERVING';
    return { id, bridgesBlindSpot: bridges, targetsEnv: t.targetsEnv ?? null, envBound, intersection: bridges.length > 0 && envBound, cost: num(t.cost, 0), uses: m.uses, fails: m.fails, meanLift: r4(raw), topError, status };
  });
  const pick = (s) => toolAffordances.filter((a) => a.status === s);
  return {
    ok: true, toolAffordances,
    promoteToExperience: pick('PROMOTE_TO_L2_EXPERIENCE').map(({ id, uses, meanLift }) => ({ toolId: id, uses, meanLift })),
    refineToolProposals: pick('REFINE_OR_RETIRE_TOOL').map(({ id, uses, fails, meanLift, topError }) => ({ toolId: id, uses, fails, meanLift, topError })),
    uncoveredBlindSpots: blinds.filter((b) => !covered.has(b.code)).map((b) => ({ ...b, signal: 'NEED_NEW_TOOL' })),
  };
}

/** A/B 双模式同工程并行：A（断言保守）守主干，B（变异提议反坍缩）驱动隔离分支。两者各算各的、互不输入，一边出错也不拖垮另一边 */
export function runDualModeCalibration(o) { const { claimInput = {}, proposerProposals = [], minDiversity = 0.4 } = o && typeof o === 'object' ? o : {};
  const guard = (f) => { try { return f(); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } };
  const mainTrunk = guard(() => calibrateSelfConfidence(claimInput ?? {}));
  const variantBranch = guard(() => detectProposerCollapse(proposerProposals, { minDiversity }));
  return {
    ok: mainTrunk.ok === true && variantBranch.ok === true, concurrent: true, mainTrunk, variantBranch,
    jointDirective: { trunk: mainTrunk.controlAction ?? 'UNKNOWN', branch: variantBranch.action ?? 'UNKNOWN', trunkWritable: mainTrunk.controlAction === 'PROCEED', isolation: '分支提议只能经外部考官放行后并入主干，不能直接改写主干断言' },
  };
}

/** 开放式自定位（算力 × 模态 × 生态 三根轴）：按客观缺口给「破界动作」而不是只停手；纯函数，只给建议、不执行任何命令 */
export function assessOpenSelfPosition(o) { const { taskComplexity = 0.5, currentModel = 'local', availableModels = [], hostTools = [], modalities = [], missingModalities = [], unknownTools = [], computeBudget = { latencyMs: 5000, maxSteps: 10 }, confidence = 0.5 } = o && typeof o === 'object' ? o : {};
  const strs = (v) => [...new Set(arr(v).map(String).filter(Boolean))];
  const [have, miss, unknown, tools] = [strs(modalities), strs(missingModalities), strs(unknownTools), strs(hostTools)];
  const complexity = clamp01(num(taskComplexity, 0.5)); const conf = clamp01(num(confidence, 0.5));
  const overBoundary = complexity > 0.7 && conf < 0.65;
  const runtimes = ['node', 'python'].filter((r) => tools.includes(r));
  const models = strs(availableModels);
  const expansions = [];
  if (unknown.length) expansions.push({ action: 'INSPECT_TOOL_MANUAL', tools: unknown, commandHint: '<tool> --help', reason: '先摸清工具真实用法再出手' });
  if (miss.length) expansions.push({ action: 'INVOKE_MULTIMODAL_OR_SCRIPT', missingModalities: miss, reason: '当前模态盲区需要调多模态适配器或手搓探针脚本补视图' });
  if (overBoundary) expansions.push({ action: 'ESCALATE_FRONTIER_MODEL', suggestedModels: models.length ? models : ['gemini', 'claude-sonnet', 'gpt'], reason: '任务超出当前局部边界，灵活摇外部强模型扩大眼界与架构方案' });
  if (runtimes.length && (unknown.length || miss.length || overBoundary)) expansions.push({ action: 'SYNTHESIZE_CUSTOM_SCRIPT', runtimes, reason: '可直接手搓脚本把缺失能力现造出来' });
  return {
    ok: true, withinBoundary: expansions.length === 0, primaryAction: expansions[0]?.action ?? 'PROCEED', expansions,
    selfPosition: {
      compute: { currentModel: String(currentModel), taskComplexity: complexity, confidence: conf, weakerThanTask: overBoundary, availableModels: models, budget: { latencyMs: num(computeBudget?.latencyMs, 5000), maxSteps: num(computeBudget?.maxSteps, 10) } },
      modality: { have, missing: miss },
      ecosystem: { hostTools: tools, unknownTools: unknown, runtimes },
    },
  };
}
