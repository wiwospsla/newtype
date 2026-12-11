// core/world_facade.mjs — 统一薄转接口（零外部依赖 · 只转接不实现 · <=205 行）
// 4 个端口：planTurn / verifyAndCommit / runSleep / checkArchitectureHealth。
// 铁律：core/ 只许被 cage-app/tools 依赖，本文件绝不 import cage-app/ 或 tools/；业务逻辑留在各自模块里。
import fs from 'node:fs';
import path from 'node:path';
import { splitScenario } from './scenario_splitter.mjs';
import { createUcbRanker } from './ucb_ranker.mjs';
import { createWorldGraph, ingestToWorldGraph, queryWorldGraph } from './world_experience_graph.mjs';
import { runPropertyCheck, runMutationCheck, runMetamorphicCheck, ddmin } from './verify_gate.mjs';
import { createThinkingSession } from './thinking_engine.mjs';
import { recordDecisionA, selectPolicyA, runReviewB } from './ab_loop.mjs';
import { runSleepConsolidation } from './sleep_consolidation.mjs';
import { createWorldModel, runBehaviorTree } from './world_model_bt.mjs';
import { createGlassBoxEngine } from './engine.mjs';
import { recordEulerField, readEulerField, recordGrowthStep, verifyGrowthEvidence } from './euler_growth.mjs';
import { buildZoomView, computeDynamicsMode, appendDeadLetter, readDeadLetters } from './world_zoom.mjs';
import { CONTRACT_VER, appendHashChained, verifyHashChain, assertConservationInvariants, bootstrapContractFiles } from './data_contract.mjs';
import { createTapeRecorder, forkTapeAt, replayTape } from './tape.mjs';
import { updateBedResistance, rewireMethodEdge, stepReplicatorPool, assignCausalCredit } from './dynamics_pool.mjs';
import { buildUserProjection, parseNaturalFeedback } from './user_projection.mjs';
import { probeUnknownRepo, computeMerkleRoot, mergeCrdtItems } from './portable_sync.mjs';
import { createEngineerAgent } from './engineer_agent.mjs';
import { COMPUTE_OPS, stripAndParse, buildOperatorPrompt, routeCapability } from './compute_stripper.mjs';
import { composeModes, MODES, MODE_IDS } from './mode_stack.mjs';
import { createSceneWorld, growSceneNode, compressSceneNode, expandSceneNode, attachViewpoint, queryByAngle, observeSelf, saveSceneWorld, loadSceneWorld, applyOverlayLayer, removeOverlayLayer, resolveSceneNode } from './scene_world_kernel.mjs';
import { FLOWS_CONTRACT, createAttentionBank, stimulateAndSpread, decayAndEvict, chunkSlowTraceToFast, runThreeFlowsCycle } from './three_flows.mjs';
import { createBeliefStore, assertBelief, retractPremise, quarantineAndDigest, snapshotBeliefs, saveBeliefStore, loadBeliefStore } from './belief_digest.mjs';
import { createStateLedger, ingestEventAndEvolve, compileStateView, demoLedger, saveStateLedger, loadStateLedger } from './state_compiler.mjs';
import { createFlowBus } from './flow_bus.mjs';

export const ENVELOPE_VER = 1;
export { CONTRACT_VER, appendHashChained, verifyHashChain, assertConservationInvariants };
export { createTapeRecorder, forkTapeAt, replayTape };
/** 安全初始化/补齐生产目录里缺的 6 个契约文件；已存在的一律不动（wx 独占创建）。 */
export const bootstrapProductionData = (dataDir) => bootstrapContractFiles(dataDir);
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
const FORBIDDEN_DIRS = ['cage-app', 'tools'];
/** 唯一合法的真实运行期入口：网关 + 工程师执行器。被 facade / tests 引用不算通电，只有从这两个入口走得到才算。 */
const REAL_ENTRIES = ['cage-app/proxy.mjs', 'tools/caged_coder.mjs'];

function listMjs(dir) {
  const out = [];
  const walk = (d) => {
    let es = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.name.endsWith('.mjs')) out.push(p);
    }
  };
  walk(dir);
  return out;
}
const importsOf = (file) => {
  let src = '';
  try { src = fs.readFileSync(file, 'utf8'); } catch { return []; }
  // 整行 // 注释里写的 import 不算接线（防“在注释里 import 一下”假通电）
  return [...src.replace(/^\s*\/\/.*$/gm, '').matchAll(IMPORT_RE)].map((m) => m[1]).filter((s) => s.startsWith('.'))
    .map((s) => path.resolve(path.dirname(file), s));
};
/** 真通电正向 BFS：只从 REAL_ENTRIES 出发，沿 import（静态 + import('字面量')）走 core|cage-app|tools 下的文件，返回可达集。 */
function reachableFromEntries(root) {
  const live = ['core', 'cage-app', 'tools'].map((d) => path.join(root, d) + path.sep);
  const seen = new Set();
  const queue = REAL_ENTRIES.map((e) => path.join(root, e)).filter((f) => fs.existsSync(f));
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const t of importsOf(f)) if (!seen.has(t) && live.some((d) => t.startsWith(d))) queue.push(t);
  }
  return seen;
}

/** 防臃肿红灯：① core/ 反向依赖 cage-app|tools ② core/ 零入度孤儿（无人 import，且不是 facade 入口）
 *  ③ fakeWired：core/ 文件不在真实入口（proxy / caged_coder）可达集里——哪怕被 facade 或 tests import 过也算假接入。 */
export function checkArchitectureHealth(rootDir, { entrypoints = ['world_facade.mjs'] } = {}) {
  const root = path.resolve(String(rootDir));
  const coreDir = path.join(root, 'core');
  const coreFiles = listMjs(coreDir);
  const reverseDeps = [];
  for (const f of coreFiles) {
    for (const target of importsOf(f)) {
      const hit = FORBIDDEN_DIRS.find((d) => target === path.join(root, d) || target.startsWith(path.join(root, d) + path.sep));
      if (hit) reverseDeps.push({ file: path.relative(root, f).replaceAll('\\', '/'), imports: path.relative(root, target).replaceAll('\\', '/'), forbidden: hit });
    }
  }
  const imported = new Set();
  const scanDirs = ['core', 'cage-app', 'tools', 'src'].map((d) => path.join(root, d));
  const scanFiles = [...scanDirs.flatMap(listMjs), ...fs.readdirSync(root).filter((n) => n.endsWith('.mjs')).map((n) => path.join(root, n))];
  for (const f of scanFiles) for (const t of importsOf(f)) if (f !== t) imported.add(t);
  const orphans = coreFiles.filter((f) => !imported.has(f) && !entrypoints.includes(path.basename(f)))
    .map((f) => path.relative(root, f).replaceAll('\\', '/'));
  const reach = reachableFromEntries(root);
  const fakeWired = coreFiles.filter((f) => !reach.has(f)).map((f) => path.relative(root, f).replaceAll('\\', '/'));
  return { ok: reverseDeps.length === 0 && orphans.length === 0 && fakeWired.length === 0, reverseDeps, orphans, fakeWired };
}

export function createWorldFacade(dataDir) {
  const dir = String(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const graph = createWorldGraph();
  const ranker = createUcbRanker();
  const seeded = new Map(); const sessions = new Map();

  /** 只读快照预热排序器（A 层只读 policy_snapshot.json，绝不读 decisions.jsonl）；快照 mtimeMs+size 变了就重播该 bucket。 */
  function seedRanker(bucket) {
    let sig = 'none'; try { const st = fs.statSync(path.join(dir, 'policy_snapshot.json')); sig = `${st.mtimeMs}:${st.size}`; } catch { /* 无快照 */ }
    if (seeded.get(bucket) === sig) return; seeded.set(bucket, sig);
    const pol = selectPolicyA(dir, { bucket, k: 1000 });
    if (!pol.ok || !pol.ranking.length) return;
    const cur = ranker.snapshot(); cur.buckets[bucket] = Object.fromEntries(pol.ranking.map((r) => [r.id, { n: r.n, sum: r.mean * r.n }]));
    ranker.restore(cur);
  }

  const facade = {
    graph,
    /** 立体导入：扁平经验 -> 四层图（见 world_experience_graph.ingestToWorldGraph）。 */
    ingest: (flatRecords) => ingestToWorldGraph(graph, flatRecords),

    planTurn({ userText = '', preState = [], chains = [], goalState = '', bucket } = {}) {
      const scenario = splitScenario({ userText, preState, chains, dataDir: dir });
      const b = String(bucket ?? scenario.macro.cynefinDomain);
      seedRanker(b);
      const byId = new Map(chains.map((c) => [String(c?.id ?? c?.name ?? c?.chainId ?? ''), c]));
      const cands = scenario.micro.candidates.map((c) => ({ ...c, cost: c.missing.length, prior: byId.get(c.id)?.prior }));
      const ranked = ranker.run(cands, { bucket: b });
      const causalPath = goalState ? queryWorldGraph(graph, { currentStates: preState, goalState }) : null;
      return { ok: true, envelopeVer: ENVELOPE_VER, bucket: b, scenario, ranked, causalPath, toolMask: scenario.macro.toolMask };
    },

    /** 无反例拒收 -> 地面裁决 -> 落账 decisions.jsonl（A 层只追加）。 */
    verifyAndCommit({ hypothesis, falsifier, expectedOutcome, groundTruth, bucket = 'default', chainId = '', expIds = [], pre, action, post, resetBreaker = false } = {}) {
      if (!sessions.has(bucket)) sessions.set(bucket, createThinkingSession());
      const session = sessions.get(bucket); let verdict;
      if (resetBreaker === true) session.resetBreaker();
      try {
        session.submitHypothesis({ hypothesis, falsifier, expectedOutcome });
        verdict = session.adjudicateWithGroundTruth(groundTruth ?? {}, '');
      } catch (e) {
        return { ok: false, committed: false, reason: String(e.message).split(':')[0], message: e.message };
      }
      const success = verdict.passed === true;
      const combo = Array.isArray(action) ? action : action ? [action] : undefined;
      const { row } = recordDecisionA(dir, { bucket, chainId, success, combo, expIds, pre, post });
      ranker.update(chainId, success ? 1 : 0, { bucket });
      return { ok: true, committed: true, status: verdict.status, passed: success, breaker: verdict.breaker, row };
    },

    /** 离线睡眠：B 层复盘（晋升短链）+ MDL 压缩 + 退化自动回滚。 */
    runSleep({ worldModel = null, graph: g = graph, compress } = {}) {
      const review = runReviewB(dir, { force: true });
      const sleep = runSleepConsolidation({ worldModel, graph: g, ...(compress ? { compress } : {}) });
      return { ...sleep, promoted: review.promoted?.length ?? 0 };
    },

    checkArchitectureHealth,
    bootstrapProductionData: () => bootstrapContractFiles(dir),
    appendHashChained: (file, payload, opts) => appendHashChained(path.join(dir, file), payload, opts),
    verifyHashChain: (file) => verifyHashChain(path.join(dir, file)),
    assertConservationInvariants, createTapeRecorder, forkTapeAt, replayTape,

    // —— 可选薄端口：只转接，拔掉对应模块只影响对应端口 ——
    createWorldModel, runBehaviorTree, createEngine: createGlassBoxEngine, computeDynamicsMode,
    verify_gate: { propertyCheck: runPropertyCheck, mutationCheck: runMutationCheck, metamorphicCheck: runMetamorphicCheck, ddmin },
    recordEulerField: (entry) => recordEulerField(dir, entry),
    readEulerField: () => readEulerField(dir),
    recordGrowthStep: (step) => recordGrowthStep(dir, step),
    verifyGrowthEvidence: (bucket) => verifyGrowthEvidence(dir, bucket),
    appendDeadLetter: (letter) => appendDeadLetter(dir, letter),
    readDeadLetters: () => readDeadLetters(dir),
    dynamics: { updateBedResistance, rewireMethodEdge, stepReplicatorPool, assignCausalCredit },
    userView: buildUserProjection, parseNaturalFeedback,
    sync: { probeUnknownRepo, computeMerkleRoot, mergeCrdtItems },
    /** 有自主性的工程师个体：自我模型/工作记忆/僵局自救/交卷硬闸，经 ports 与欧拉场账、动力学联动。 */
    createEngineer: () => createEngineerAgent({ dataDir: dir, ports: { computeDynamicsMode, recordGrowthStep: (s) => recordGrowthStep(dir, s) } }),
    /** 反黑箱剥皮核：模型只当强类型算子用，推演/废话当场丢弃，只收校验过的 JSON。 */
    stripper: { COMPUTE_OPS, stripAndParse, buildOperatorPrompt, routeCapability },
    /** 8 个正交 Mode 的叠加：builder 自动叠 qa+cicd，touchedUi 自动叠 sim_user，工具取并集、门禁取最严。 */
    modeStack: { composeModes, MODES, MODE_IDS },
    /** 双时态 ATMS 知识消化核：每个 facade 一份内存信念库；缺原文物证拒收、同 scope 冲突确定性失效旧信念、撤前提级联。 */
    beliefs: (() => {
      const store = createBeliefStore();
      /** 写端：读 beliefs.json → quarantineAndDigest → 通过才原子落盘；没通过不写盘（坏盘上文件会抛错，不当空库糊弄）。 */
      const digestAndPersist = (item, counterfactualFn, now) => {
        const file = path.join(dir, 'beliefs.json');
        const disk = loadBeliefStore(file);
        const r = quarantineAndDigest(disk, item, counterfactualFn, now);
        return r.ok ? { ...r, persisted: true, ...saveBeliefStore(file, disk) } : { ...r, persisted: false };
      };
      return { store, assertBelief, retractPremise, quarantineAndDigest, saveBeliefStore, loadBeliefStore, digestAndPersist, snapshot: (s = store) => snapshotBeliefs(s) };
    })(),
    /** 场景/世界模型不失真简化可生长核：嵌套马尔可夫毯场景树 + 多角度视点 + 世界自我观察；盘上文件 dataDir/scene_world.json。 */
    sceneWorld: { createSceneWorld, growSceneNode, compressSceneNode, expandSceneNode, attachViewpoint, queryByAngle, observeSelf, saveSceneWorld, loadSceneWorld, applyOverlayLayer, removeOverlayLayer, resolveSceneNode },
    /** 三流联动闭环：ECAN 注意力冒泡（经验流）+ OpenUSD 临时层推演（思维流）+ SOAR chunking（学习流）；失败死路经 recordDeadEnd 进死信通道。 */
    threeFlows: { FLOWS_CONTRACT, createAttentionBank, stimulateAndSpread, decayAndEvict, chunkSlowTraceToFast,
      runThreeFlowsCycle: (args = {}) => runThreeFlowsCycle({ ...args, ports: { scene: { world: createSceneWorld(), applyOverlayLayer, removeOverlayLayer, resolveSceneNode }, recordDeadEnd: (d) => appendDeadLetter(dir, { source: 'three_flows', raw: d, reason: d.reason }), ...args.ports } }) },
    /** 事件本体 × 多视角索引 × 互模拟合并/分裂 + 读时四元组五维 Pareto 编译；compileView 无 ledger 时用内存演示账本，不写盘。 */
    stateCompiler: { createStateLedger, ingestEventAndEvolve, compileStateView, saveStateLedger, loadStateLedger, demoLedger, compileView: (opts = {}, ledger = demoLedger()) => compileStateView(ledger, opts) },
    zoom: ({ rootDir, level = 4, focus = '' } = {}) =>
      buildZoomView({ rootDir, dataDir: dir, level, focus, health: checkArchitectureHealth(rootDir) }),
  };
  /** 生产三流事件扇出总线：一条真实事件 -> state_ledger.json / beliefs.json / scene_world.json 三个独立落盘节点；端口读-改-原子写，拔掉任一端口其余照跑。 */
  facade.flowBus = createFlowBus({ dataDir: dir, ports: {
    ingestAndSaveLedger: (e) => { const f = path.join(dir, 'state_ledger.json'); const l = loadStateLedger(f); const r = ingestEventAndEvolve(l, e); if (r.ok) saveStateLedger(f, l); return r; },
    digestBelief: (item, cf, now) => facade.beliefs.digestAndPersist(item, cf, now),
    growAndSaveScene: (a) => { const f = path.join(dir, 'scene_world.json'); const w = loadSceneWorld(f); const r = growSceneNode(w, a); if (r.ok) saveSceneWorld(f, w); return r; },
  } });
  return facade;
}
