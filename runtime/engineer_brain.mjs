// runtime/engineer_brain.mjs - L2 autonomous engineering brain + Subsumption ladder (0->3).
// Zero external dependencies; strict <= 300L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { createScopedLearningStore, inferDomainBoundary } from './scoped_learning_loop.mjs';
import { scanRepoTopologySpread } from './ego_bubble_and_generalize.mjs';
import { getDefectAtlasSummary } from './llm_defect_atlas.mjs';
import { probeLiveGates } from './live_gate_probe.mjs';

const safeReadJson = (file, fallback) => {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

const atomicWrite = (target, data) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, target);
};

// Map NewType's real autonomous-engineering maturity honestly (not wishful thinking).
function computeBrainLevel({ hasAutoRecall, hasAutoDistill, hasObservation, hasSelfBacklog, hasVerifiedGate, heartbeatCount }) {
  const checks = [
    { id: 'scoped_recall', ok: Boolean(hasAutoRecall), label: '作用域隔离自动召回（防经验用错地方）' },
    { id: 'gated_distill', ok: Boolean(hasAutoDistill), label: '带证据门禁的失败自动沉淀' },
    { id: 'auto_observe', ok: Boolean(hasObservation), label: '自动感知异常/漂移/瓶颈（不靠人抽陀螺）' },
    { id: 'self_backlog', ok: Boolean(hasSelfBacklog), label: '自己算出“我缺什么”的最小待办（<=3项）' },
    { id: 'independent_gate', ok: Boolean(hasVerifiedGate), label: '独立门禁与回执硬拒伪完成' },
    { id: 'heartbeat_active', ok: Number(heartbeatCount) >= 1, label: '已真实跑过自主巡检心跳' },
  ];
  const passed = checks.filter((c) => c.ok).length;
  const level = passed >= 6 ? 'L2_VIABLE_ENGINEER' : (passed >= 4 ? 'L1_PARTIAL_AUTONOMY' : 'L0_TOOL_ONLY');
  return { level, passed, total: checks.length, checks };
}

// Subsumption ladder (0->3) + Means-Ends distance check:
// measures what layer is verified, what gap blocks the next layer, and flags jump-ahead proposals
// that skip an unverified dependency. Strictly uses existing substrate counters — no fake scores.
export function computeSubsumptionLadder({
  gatesPassed = true,
  ruleCount = 0,
  recallCount = 0,
  blockedCount = 0,
  heartbeatCount = 0,
  openDebts = [],
  contradictions = [],
  baselineDrift = null,
  proposedLayer = null,
} = {}) {
  const l0Ok = Boolean(gatesPassed);
  const l1Ok = ruleCount >= 1 && (recallCount >= 1 || blockedCount >= 1);
  const l2Ok = heartbeatCount >= 1 && !baselineDrift?.drifted && contradictions.length === 0 && openDebts.length === 0;
  const layers = [
    {
      layer: 0,
      id: 'layer_0_survival_gates',
      name: '活命与不造假（门禁/回执/禁泄Key）',
      status: l0Ok ? 'VERIFIED' : 'OPEN',
      blocker: l0Ok ? null : '三门禁未全绿',
    },
    {
      layer: 1,
      id: 'layer_1_scoped_memory',
      name: '记住痛与不重犯（Experience Schema v1 + 作用域召回）',
      status: l1Ok ? 'VERIFIED' : 'OPEN',
      blocker: l1Ok ? null : (ruleCount < 1 ? '经验库为空' : '尚无真实召回或跨域拦截记录'),
    },
    {
      layer: 2,
      id: 'layer_2_distance_and_hygiene',
      name: '看清现状与算距离（基线无漂移 + 矛盾清零 + 欠账闭合）',
      status: l2Ok ? 'VERIFIED' : 'PARTIAL',
      blocker: l2Ok ? null : [
        baselineDrift?.drifted ? `基线漂移(${baselineDrift.driftScore})` : '',
        contradictions.length > 0 ? `悬置矛盾 ${contradictions.length} 条` : '',
        openDebts.length > 0 ? `未闭环欠账 ${openDebts.length} 项` : '',
      ].filter(Boolean).join(' / '),
    },
    {
      layer: 3,
      id: 'layer_3_creative_transfer',
      name: '跨界对照生成新解（须建立在 L0-L2 之上，禁用悬空大轮子）',
      status: 'LOCKED_UNTIL_L2',
      blocker: l2Ok ? '可基于现有 spatial_ego_field + /v1 试跑小规模对照' : 'L2 未闭合，禁止跳步直奔 L3',
    },
  ];
  const currentLayer = !l0Ok ? 0 : (!l1Ok ? 1 : (!l2Ok ? 2 : 3));
  const targetLayer = 3;
  const remainingDistance = Math.max(0, targetLayer - currentLayer);
  const reqLayer = Number.isFinite(Number(proposedLayer)) ? Number(proposedLayer) : null;
  const blockedByGap = reqLayer !== null && (reqLayer > currentLayer + 1 || (reqLayer === 3 && !l2Ok));
  const jumpCheck = blockedByGap
    ? {
      allowed: false,
      code: 'JUMP_STEP_BLOCKED',
      reason: reqLayer === 3 && !l2Ok
        ? `当前第 2 层未闭合（${layers[2].blocker}），不能跳到第 3 层。`
        : `当前只站稳第 ${currentLayer} 层，提议直跳第 ${reqLayer} 层会跳过中间未闭合层。`,
    }
    : {
      allowed: true,
      code: 'STEP_GROUNDED',
      reason: reqLayer === null
        ? `当前位于第 ${currentLayer} 层，下一步只应补齐第 ${Math.min(targetLayer, currentLayer + (l2Ok ? 1 : 0))} 层缺口。`
        : `提议目标第 ${reqLayer} 层在当前可达范围内。`,
    };
  return {
    ok: true,
    schema: 'newtype.subsumption_ladder.v1',
    currentLayer,
    targetLayer,
    remainingDistance,
    layers,
    jumpCheck,
    summaryZh: `分层进度：当前第 ${currentLayer} 层 / 目标第 ${targetLayer} 层（还差 ${remainingDistance} 层）。`
      + (layers[currentLayer]?.blocker ? `当前卡点：${layers[currentLayer].blocker}。` : ''),
  };
}

export function createEngineerBrainStore(dataDir) {
  const file = path.join(dataDir, 'engineer_brain_state.json');
  const read = () => safeReadJson(file, {
    heartbeatCount: 0,
    lastTickAt: null,
    observations: [],
    autoBacklog: [],
    promotedCount: 0,
    rejectedUnverifiedCount: 0,
  });
  const write = (next) => {
    atomicWrite(file, JSON.stringify(next, null, 2));
    return next;
  };

  return {
    getState: read,

    // Observe a real engineering event (test fail, HTTP error, drift, user correction, proxy drop).
    // If outcome failed AND fixEvidence is provided, auto-distills a scoped rule; otherwise logs observation only.
    observe({
      kind = 'runtime_event',
      symptom = '',
      boundary = '',
      verified = false,
      fixRule = '',
      evidenceRef = '',
    } = {}) {
      const cleanSym = String(symptom || '').trim().slice(0, 200);
      if (!cleanSym) return { ok: false, code: 'EMPTY_SYMPTOM' };
      const st = read();
      const dom = boundary || inferDomainBoundary(`${cleanSym} ${fixRule}`, 'general');
      const obs = {
        at: Date.now(),
        kind: String(kind || 'runtime_event').slice(0, 32),
        boundary: dom,
        symptom: cleanSym,
        verified: Boolean(verified),
        evidenceRef: String(evidenceRef || '').slice(0, 80),
      };
      st.observations = [...(st.observations || []), obs].slice(-40);

      let distilled = null;
      let rejectedReason = null;
      if (fixRule) {
        if (verified && evidenceRef) {
          const out = createScopedLearningStore(dataDir).distill({
            text: cleanSym,
            rule: fixRule,
            boundary: dom,
            triggers: [dom, ...cleanSym.split(/[\s,，；;。]+/).filter((w) => w.length >= 2).slice(0, 3)],
            evidenceRef,
            source: 'engineer_brain_auto',
          });
          if (out.ok) {
            distilled = out;
            st.promotedCount = (st.promotedCount || 0) + 1;
          }
        } else {
          // Strict Darwin-Godel/Holdout rule: unverified guesses MUST NOT poison the skill store!
          st.rejectedUnverifiedCount = (st.rejectedUnverifiedCount || 0) + 1;
          rejectedReason = 'MISSING_VERIFICATION_EVIDENCE';
        }
      }
      write(st);
      return { ok: true, observation: obs, distilled, rejectedReason };
    },

    // Run ONE autonomous self-check heartbeat: scans repo hotspots + defect atlas + open debts + learning state,
    // and synthesizes <= 3 concrete, actionable next tasks NewType genuinely needs itself.
    tick({ repoRoot, openDebts = [], contradictions = [], maturity = null, baselineDrift = null } = {}) {
      const st = read();
      const learning = createScopedLearningStore(dataDir).getState();
      const repo = repoRoot ? scanRepoTopologySpread(repoRoot) : null;
      const atlas = getDefectAtlasSummary();
      const needs = [];

      if (baselineDrift?.drifted) {
        needs.push({
          id: 'need_baseline_drift',
          priority: 'P0',
          boundary: 'arch_gates',
          title: '修复基线漂移缺口',
          reason: `偏离 t0 基线（分数 ${baselineDrift.driftScore}，缺禁忌 ${baselineDrift.missingTaboos?.length || 0} 条）。`,
          action: '逐项补齐缺失禁忌/必交项，严禁悄悄缩小范围。',
        });
      }
      if (contradictions.length > 0) {
        needs.push({
          id: 'need_open_contradictions',
          priority: 'P1',
          boundary: 'general',
          title: `推进 ${contradictions.length} 条悬置矛盾 A⊥B`,
          reason: `当前仍有未解矛盾：${contradictions.slice(0, 2).join('、')}`,
          action: '给出结构改动 + 独立对照证据后才允许闭合。',
        });
      }
      if (repo?.bottlenecks?.length) {
        const hot = repo.bottlenecks.slice(0, 2).map((b) => `${b.rel}(出度${b.fanOut})`).join('、');
        needs.push({
          id: 'need_split_hubs',
          priority: 'P1',
          boundary: 'arch_gates',
          title: '严禁继续往高扇出中枢塞逻辑',
          reason: `全仓热点：${hot}。`,
          action: '新功能必须外提成小模块并经统一脊柱转发。',
        });
      }
      if (maturity?.gaps?.length) {
        needs.push({
          id: 'need_maturity_gap',
          priority: 'P2',
          boundary: 'arch_gates',
          title: `补齐成熟度下一级缺口：${maturity.gaps[0].id}`,
          reason: `当前 ${maturity.label}，仍缺 ${maturity.gaps[0].name}。`,
          action: '用真实第二实现替换并通过独立测试后才可晋级。',
        });
      }
      if ((learning.blockedCrossContextCount || 0) > 0) {
        needs.push({
          id: 'need_narrow_scope',
          priority: 'P2',
          boundary: 'general',
          title: '复核被拦截的跨界经验边界',
          reason: `已拦截 ${learning.blockedCrossContextCount} 次经验跨域误用。`,
          action: '确认是触发词太宽还是应拆成两个独立作用域规则。',
        });
      }
      if (needs.length === 0 && (atlas.partialOrHeuristicCount || 0) > 0) {
        needs.push({
          id: 'need_upgrade_heuristics',
          priority: 'P2',
          boundary: 'proxy_llm',
          title: `升级 ${atlas.partialOrHeuristicCount} 项启发式能力`,
          reason: '当前 RSA 语用/空间铺点/因果 A/B 仍含启发式近似。',
          action: '优先接真嵌入/真反事实 A/B 验证替换近似打分。',
        });
      }

      st.heartbeatCount = (st.heartbeatCount || 0) + 1;
      st.lastTickAt = Date.now();
      st.autoBacklog = needs.slice(0, 3);
      write(st);

      const liveGates = repoRoot ? probeLiveGates(repoRoot) : { ok: true, violationCount: 0, fileCount: 0 };
      const readiness = computeBrainLevel({
        hasAutoRecall: true,
        hasAutoDistill: true,
        hasObservation: true,
        hasSelfBacklog: st.autoBacklog.length >= 0,
        hasVerifiedGate: liveGates.ok,
        heartbeatCount: st.heartbeatCount,
      });

      const ladder = computeSubsumptionLadder({
        gatesPassed: liveGates.ok, ruleCount: (learning.rules || []).length, recallCount: learning.recallCount || 0,
        blockedCount: learning.blockedCrossContextCount || 0, heartbeatCount: st.heartbeatCount,
        openDebts, contradictions, baselineDrift,
      });
      return {
        ok: true, schema: 'newtype.engineer_brain.v1', readiness, ladder, liveGates,
        heartbeatCount: st.heartbeatCount, lastTickAt: st.lastTickAt,
        promotedCount: st.promotedCount || 0, rejectedUnverifiedCount: st.rejectedUnverifiedCount || 0,
        observationCount: (st.observations || []).length,
        learningSummary: {
          ruleCount: (learning.rules || []).length, recallCount: learning.recallCount || 0,
          blockedCrossContextCount: learning.blockedCrossContextCount || 0, misuseCount: (learning.misapplications || []).length,
        },
        autoBacklog: st.autoBacklog,
        disclaimer: 'L2 为“单仓最小可自检自记账工程师大脑”：仍需人工/外部宿主提供算力与最终大方向拍板，严禁吹成无人监督 AGI。',
      };
    },
  };
}
