// runtime/rumination_and_grounding.mjs - Sleep-time Rumination Loop, Calm Human Draft Queue,
// Reality/Commonsense Grounding Anchors, and Single-Call AI Context-Pack Builder.
// Bridges the gap between internal Ego/Topology theory and everyday real-world usability:
//   - Sleep-time Rumination: periodically clusters uncovered user_data items + checks rule conflicts
//     and stages <= 3 calm "Approve / Dismiss" decision cards (Mixed-Initiative, never auto-poisons!).
//   - Commonsense Anchors: 5 unfakeable physical/engineering & social/pragmatic reality checks.
//   - AI Context-Pack: ONE endpoint (/api/ego/context-pack) giving any external Agent the complete
//     grounded brief (goal + commonsense + RSA intent + scoped lessons + contradictions + repo hotspots).
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { createScopedLearningStore } from './scoped_learning_loop.mjs';
import { mineUncoveredExperiences } from './experience_miner.mjs';
import { validateExperienceEntry } from './experience_ingest.mjs';
import { buildSpatialEgoField, createSpatialEgoStore, collectLocalUtterances } from './spatial_ego_field.mjs';
import { diagnosePragmaticIntent } from './llm_defect_atlas.mjs';
import { expandIcebergWavefront } from './iceberg_navigator.mjs';
import { scanRepoTopologySpread } from './ego_bubble_and_generalize.mjs';

export const COMMONSENSE_ANCHORS = Object.freeze([
  Object.freeze({ id: 'cs_restart', dim: 'physical', check: '改完后端代码必须重启对应进程，改完前端要清缓存/强刷，别拿旧进程当新代码测。' }),
  Object.freeze({ id: 'cs_visual', dim: 'physical', check: 'UI 是否遮挡、压字、溢出、可点，必须靠真实视口截图与 DOM/尺寸断言，不靠脑补。' }),
  Object.freeze({ id: 'cs_receipt', dim: 'epistemic', check: '没有运行退出码、真实接口返回值或文件哈希证据，严禁口头宣布“已完成”。' }),
  Object.freeze({ id: 'cs_secret', dim: 'security', check: '任何 API Key / Token 只准驻留环境变量或内存请求头，绝不写入代码/HTML/Git。' }),
  Object.freeze({ id: 'cs_scope', dim: 'social', check: '经验用错地方不等于经验本身错；跨域撞词先拦截并收窄边界，不误杀好规则。' }),
  Object.freeze({ id: 'cs_attention_cost', dim: 'pragmatic', check: '人类注意力稀缺且易打断：后台默默干低风险可逆事，前台只推 ≤3 张必须拍板的卡。' }),
]);

// Build an externalized Long-Horizon Attention Allocation Budget grounded on the Ego/World substrate.
// Splits scarce attention into 4 explicit lanes so urgent noise never starves long-horizon goals or commonsense checks:
//   1. focal_now (当前聚焦, 40-50%)  2. guard_commonsense (常识与禁忌护栏, 20-25%)
//   3. open_horizon (长程欠账与未决矛盾, 20-30%)  4. rumination_bg (睡眠反刍与沉淀, 5-15% — offloaded from human!)
export function buildAttentionBudget({
  openDebts = [], contradictions = [], baselineDrift = null, pendingCards = [],
  activeQuery = '', scopedBoundary = 'general',
} = {}) {
  const hasDrift = Boolean(baselineDrift?.drifted);
  const debtN = Array.isArray(openDebts) ? openDebts.length : 0;
  const contraN = Array.isArray(contradictions) ? contradictions.length : 0;
  const cardN = Array.isArray(pendingCards) ? pendingCards.length : 0;

  let guardPct = 20 + (hasDrift ? 12 : 0);
  let horizonPct = Math.min(35, 18 + contraN * 5 + Math.min(debtN, 4) * 2);
  const bgPct = cardN > 0 ? 12 : 8;
  const focalPct = Math.max(25, 100 - guardPct - horizonPct - bgPct);
  const sum = focalPct + guardPct + horizonPct + bgPct;
  guardPct += (100 - sum);

  const lanes = [
    {
      id: 'focal_now', label: '当前聚焦（主线干活）', sharePct: focalPct, owner: 'human+ai',
      items: [activeQuery ? `正在处理 [${scopedBoundary}]：${String(activeQuery).slice(0, 48)}` : '等待当前单点焦点任务'],
      rule: '一次只盯 1 个主焦点，不让 14 条轨道同时抢眼睛。',
    },
    {
      id: 'guard_commonsense', label: '常识与红线护栏（底线防翻车）', sharePct: guardPct, owner: 'auto_gate',
      items: hasDrift
        ? [`⚠ 基线漂移分数 ${baselineDrift.driftScore}：优先补齐缺失禁忌/必交项`, ...COMMONSENSE_ANCHORS.slice(0, 2).map((c) => c.check)]
        : COMMONSENSE_ANCHORS.slice(0, 3).map((c) => c.check),
      rule: '低层常识靠门禁与代理自动守，不靠人脑记。',
    },
    {
      id: 'open_horizon', label: '长程账本与悬置矛盾（防失忆/早闭合）', sharePct: horizonPct, owner: 'ego_stack',
      items: [
        `悬置矛盾 A⊥B：${contraN} 条`,
        `未闭环长程欠账：${debtN} 项`,
        ...(contraN > 0 ? [`优先钉住：${contradictions.slice(0, 2).join('、')}`] : []),
      ],
      rule: '允许带着未决张力往前走，严禁静默抹平或报假绿。',
    },
    {
      id: 'rumination_bg', label: '睡眠反刍与待审队列（卸下人肉负担）', sharePct: bgPct, owner: 'background_loop',
      items: [`待人拍板草稿卡：${cardN} 张（≤3 张静默呈现，点采纳/跳过即可）`],
      rule: '去重、聚类、扫热点全部后台做，不打断前台专注。',
    },
  ];
  return {
    ok: true,
    schema: 'newtype.attention_budget.v1',
    mode: hasDrift ? 'DRIFT_ALERT_REBALANCED' : (contraN >= 2 ? 'HORIZON_PROTECTED' : 'CALM_BALANCED'),
    totalPct: lanes.reduce((n, l) => n + l.sharePct, 0),
    lanes,
    summaryZh: `注意力分配（${hasDrift ? '漂移拉警报' : (contraN >= 2 ? '长程护航' : '平静均衡')}）：`
      + lanes.map((l) => `${l.label.split('（')[0]} ${l.sharePct}%`).join(' ｜ '),
  };
}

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

// Detect simple rule hygiene issues (overlapping triggers across different domains / stale unused rules).
function inspectRuleHygiene(rules = []) {
  const conflicts = [];
  const active = rules.filter((r) => !r.revoked);
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      if (a.boundary === b.boundary || a.boundary === 'global' || b.boundary === 'global') continue;
      const shared = (a.triggers || []).filter((t) => (b.triggers || []).includes(t));
      if (shared.length > 0) {
        conflicts.push({
          ruleA: a.ruleId, boundaryA: a.boundary,
          ruleB: b.ruleId, boundaryB: b.boundary,
          sharedTriggers: shared,
        });
      }
    }
  }
  return { activeCount: active.length, crossBoundaryTriggerOverlaps: conflicts.slice(0, 8) };
}

export function createRuminationStore(dataDir) {
  const file = path.join(dataDir, 'rumination_queue.json');
  const read = () => safeReadJson(file, {
    runs: 0,
    lastRunAt: null,
    pendingCards: [],
    dismissedIds: [],
    approvedCount: 0,
    dismissedCount: 0,
    hygiene: { activeCount: 0, crossBoundaryTriggerOverlaps: [] },
    coverageRatio: 0,
    uncoveredSubstantiveCount: 0,
  });
  const write = (next) => {
    atomicWrite(file, JSON.stringify(next, null, 2));
    return next;
  };

  return {
    getState: read,

    // Sleep-time Rumination: mines uncovered items, checks rule hygiene, stages up to 3 calm cards for human decision.
    ruminate({ repoRoot, maxCards = 3 } = {}) {
      const st = read();
      const learning = createScopedLearningStore(dataDir).getState();
      const hygiene = inspectRuleHygiene(learning.rules || []);
      const mined = mineUncoveredExperiences({ dataDir, repoRoot, maxDrafts: 16 });
      const dismissed = new Set(st.dismissedIds || []);
      const cap = Math.max(1, Math.min(5, Number(maxCards) || 3));
      const freshByRef = new Map((mined.ok ? (mined.drafts || []) : []).map((d) => [d.evidenceRef, d]));
      const nextPending = (st.pendingCards || [])
        .filter((c) => !dismissed.has(c.ruleId))
        .map((c) => (freshByRef.has(c.evidenceRef) ? freshByRef.get(c.evidenceRef) : c));
      const existingRefs = new Set(nextPending.map((c) => c.evidenceRef));

      if (mined.ok) {
        st.coverageRatio = mined.coverageRatio;
        st.uncoveredSubstantiveCount = mined.uncoveredSubstantiveCount;
        for (const dr of (mined.drafts || [])) {
          if (nextPending.length >= cap) break;
          if (dismissed.has(dr.ruleId) || existingRefs.has(dr.evidenceRef)) continue;
          nextPending.push(dr);
          existingRefs.add(dr.evidenceRef);
        }
      }

      st.runs = (st.runs || 0) + 1;
      st.lastRunAt = Date.now();
      st.hygiene = hygiene;
      st.pendingCards = nextPending.slice(0, 5);
      write(st);
      return {
        ok: true,
        schema: 'newtype.rumination.v1',
        ...st,
        minedOk: Boolean(mined.ok),
      };
    },

    // Mixed-Initiative Human Decision: approve promotes draft -> ACTIVE (after strict Schema v1 validation);
    // dismiss archives it so it never nags the user again.
    decide({ ruleId = '', action = '' } = {}) {
      const id = String(ruleId || '').trim();
      const act = String(action || '').trim().toLowerCase();
      if (!id || !['approve', 'dismiss'].includes(act)) {
        return { ok: false, code: 'INVALID_DECISION' };
      }
      const st = read();
      const idx = (st.pendingCards || []).findIndex((c) => c.ruleId === id);
      if (idx < 0) return { ok: false, code: 'CARD_NOT_FOUND' };
      const [card] = st.pendingCards.splice(idx, 1);

      if (act === 'dismiss') {
        st.dismissedIds = [...new Set([...(st.dismissedIds || []), id])].slice(-120);
        st.dismissedCount = (st.dismissedCount || 0) + 1;
        write(st);
        return { ok: true, action: 'dismiss', ruleId: id, pendingCount: st.pendingCards.length };
      }

      // Promote strictly through Experience Schema v1 validation before entering ACTIVE store.
      const promoted = {
        ...card,
        ruleId: id.replace(/^draft_/, 'exp_mined_'),
        status: 'ACTIVE',
        rootCause: String(card.rootCause || '').replace(/^待审复核：/, '经人工拍板复核：'),
      };
      const v = validateExperienceEntry(promoted);
      if (!v.ok) {
        st.pendingCards.unshift(card);
        return { ok: false, code: v.code, missing: v.missing ?? null };
      }
      const saved = createScopedLearningStore(dataDir).distillStructured(v.entry, { source: 'rumination_approved' });
      if (!saved.ok) return saved;
      st.approvedCount = (st.approvedCount || 0) + 1;
      st.dismissedIds = [...new Set([...(st.dismissedIds || []), id])].slice(-120);
      write(st);
      return { ok: true, action: 'approve', promotedRuleId: saved.ruleId, boundary: saved.boundary, pendingCount: st.pendingCards.length };
    },
  };
}

// Single-Call Machine View for ANY external AI Agent (DSH / Claude Code / OpenCode / P1):
// packs goal + commonsense anchors + RSA intent + scoped lessons + contradictions + repo hotspots.
export function buildAiContextPack({
  query = '',
  pid = 'default',
  dataDir,
  repoRoot,
  rootGoal = '',
  taboos = [],
  openDebts = [],
  contradictions = [],
  maturity = null,
} = {}) {
  const egoCfg = createSpatialEgoStore(dataDir).getConfig();
  const utterances = collectLocalUtterances(repoRoot, egoCfg.customNotes || []);
  const field = buildSpatialEgoField({
    utterances,
    rootGoal,
    taboos,
    openDebts,
    contradictions,
    perspective: egoCfg.perspective || 'self',
  });
  const targetText = String(query || utterances.at(-1) || '').trim();
  const intent = targetText ? diagnosePragmaticIntent(targetText) : null;
  const scoped = targetText
    ? createScopedLearningStore(dataDir).recall({ text: targetText, maxItems: 4 })
    : { targetBoundary: 'general', recalled: [], blockedCrossContext: [] };
  const iceberg = targetText ? expandIcebergWavefront(targetText, { activeField: field }) : null;
  const repo = scanRepoTopologySpread(repoRoot);
  const rumState = createRuminationStore(dataDir).getState();
  const attentionBudget = buildAttentionBudget({
    openDebts, contradictions, pendingCards: rumState.pendingCards || [],
    activeQuery: targetText, scopedBoundary: scoped.targetBoundary,
  });

  return {
    ok: true,
    schema: 'newtype.ai_context_pack.v1',
    projectId: pid,
    rootGoal: rootGoal || '未设定显式根目标',
    maturityLabel: maturity?.label || 'UNKNOWN',
    maturityGaps: (maturity?.gaps || []).map((g) => g.id),
    commonsenseAnchors: COMMONSENSE_ANCHORS.map((c) => c.check),
    attentionBudget,
    pragmaticIntent: intent?.ok ? {
      primaryAct: intent.primaryAct,
      antiLiteralWarning: intent.antiLiteralWarning,
      actionRule: intent.actionRule,
    } : null,
    activeContradictions: contradictions,
    openDebtCount: openDebts.length,
    scopedBoundary: scoped.targetBoundary,
    applicableLessons: scoped.recalled.map((r) => ({
      ruleId: r.ruleId, boundary: r.boundary, severity: r.severity, rule: r.rule, counterexamples: r.counterexamples || [],
    })),
    blockedCrossContextCount: scoped.blockedCrossContext.length,
    icebergSignpost: iceberg?.ok ? iceberg.signpostLine : null,
    repoHotspotsToAvoid: (repo.bottlenecks || []).slice(0, 3).map((b) => `${b.rel}(fanOut=${b.fanOut})`),
    spatialBaseState: field.baseState,
    taboos: taboos.slice(0, 6),
    usageNote: '开工前调用 1 次 GET /api/ego/context-pack?projectId=...&q=... 即可拿齐全部立体约束与常识锚。',
  };
}
