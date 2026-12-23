// runtime/attention_stack.mjs - Multi-task Focus/Park/Resume stack, Contradiction-vs-Conflict classifier,
// Baseline Drift detector (immutable t0 anchor), and Strategic Hierarchy (Strategy -> Campaign -> Tactic).
// Ch25: Conflict (冲突) has right/wrong & emotion — it is the *breakthrough alarm*, NOT the problem itself.
//       Contradiction (矛盾) is the underlying *structural problem* (A ⊥ B) closed only via evidence.
// Ch26: Attention loss goes unnoticed because of *baseline drift*; repeated local tactic conflicts on the
//       same contradiction must escalate upward to STRATEGY_REVISION_REQUIRED (cure for LLM myopia).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const atomicWrite = (target, data) => {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
};

const CONTRADICTION_RULES = [
  {
    re: /没做到|漏|忘|没干完|欠|任务怎么回事|重建/,
    code: 'UNFINISHED_PROMISE_VS_CONTEXT_DRIFT',
    tensionPair: ['已承诺的长程任务不丢失', '有限上下文窗口与新话题切入'],
    breakthrough: '把未完成项挂进 attention_stack 持久欠账，关闭前必验 evidence',
  },
  {
    re: /层层叠|重复|膨胀|旧代码|删旧|重写/,
    code: 'NEW_PATCH_VS_LEGACY_FUSION',
    tensionPair: ['保留旧骨架兼容不重写', '新增能力零重复不膨胀'],
    breakthrough: '停写平行实现，回到旧骨架函数上做融合瘦身',
  },
  {
    re: /注意力|偏移|快餐|刷屏|拖累|操心|上下文|基线/,
    code: 'HIGH_NOISE_INPUT_VS_FINITE_ATTENTION',
    tensionPair: ['高信噪比抓住核心问题', '重复信息与长上下文稀释注意力'],
    breakthrough: '锚定 t0 不可变基线 + 去重降噪 + U型首尾锚定 + 矛盾置顶',
  },
  {
    re: /早闭合|撒谎|假绿|糊弄|偷懒/,
    code: 'EDGE_SHORTCUT_VS_VOLUMETRIC_CLOSURE',
    tensionPair: ['快速收口交付', '完整证据不动点与零未决剩余 r'],
    breakthrough: '回退到 assertClosurePoint，核对证据不动点与剩余维度 r',
  },
  {
    re: /冲突|矛盾|饭圈|对错|策略|短视/,
    code: 'CONFLICT_SURFACE_VS_STRUCTURAL_CONTRADICTION',
    tensionPair: ['冲突报警(有对错/定位破口)', '结构矛盾(无情绪/待解问题A⊥B)'],
    breakthrough: '保留冲突作突破口报警，反复出现即上抬到策略层修订',
  },
];

// Decompose raw user feedback into conflictSignal (alarm) vs contradiction (structural problem A⊥B).
export function decomposeConflictAndContradiction({ text = '', kind = 'scold', context = 'default', evidenceId = '' } = {}) {
  const raw = String(text ?? '').trim();
  const isConflict = kind === 'scold' || kind === 'reject_plan';
  const hit = CONTRADICTION_RULES.find((r) => r.re.test(raw));
  const code = hit ? hit.code : (evidenceId ? 'EVIDENCE_BOUND_DISCREPANCY' : 'UNRESOLVED_TENSION_NEEDS_GROUNDING');
  const tensionPair = hit ? hit.tensionPair : ['当前目标约束', evidenceId ? `证据 ${evidenceId} 已失效或冲突` : '未定位的具体障碍'];
  const breakthrough = hit ? hit.breakthrough
    : (evidenceId ? `复查并按需撤回证据 ${evidenceId}` : '先定位具体源码/契约/断言，勿凭情绪瞎改');
  return {
    isConflict,
    conflictSignal: {
      kind, context, raw, hasRightWrong: isConflict,
      role: isConflict ? 'breakthrough_alarm' : 'direct_adjustment',
      neverTreatAsRootProblem: true,
    },
    contradiction: {
      code, status: 'open', isProblem: true, tensionPair, breakthrough,
      evidenceId: evidenceId || null,
      closureCheck: '需给出解决 A ⊥ B 矛盾的结构改动与验证证据，而非安抚情绪',
    },
    rule: '冲突有对错、只是暴露矛盾的突破口；矛盾是待解问题(A⊥B)、必须落到结构闭环',
  };
}

const TABOO_ALIASES = Object.freeze({
  blind_rewrite: /重写|删旧|砍.*功能|rewrite/i,
  fake_green: /假绿|假完成|嘴上说|口头|伪完成|fake.?green/i,
});

const isTabooSatisfied = (baseKey, activeList, activeSet) => {
  if (activeSet.has(baseKey)) return true;
  const re = TABOO_ALIASES[baseKey];
  return re ? activeList.some((item) => re.test(item)) : false;
};

// Detect subtle cumulative drift against immutable t0 baseline anchor (never shrinks gaps!).
export function detectBaselineDrift(baseline = null, current = {}) {
  if (!baseline || typeof baseline !== 'object') {
    return { ok: true, hasBaseline: false, drifted: false, severity: 'UNKNOWN', driftScore: 0,
      goalDrifted: false, missingTaboos: [], missingDeliverables: [], reason: 'NO_BASELINE_ANCHOR' };
  }
  const baseGoal = String(baseline.rootGoal ?? '').trim();
  const curGoal = current.currentGoal !== undefined ? String(current.currentGoal ?? '').trim() : baseGoal;
  const goalDrifted = Boolean(baseGoal && curGoal && baseGoal !== curGoal);
  const baseTaboos = [...new Set((baseline.taboos || []).map(String).filter(Boolean))];
  const activeList = [...new Set((current.activeTaboos || []).map(String).filter(Boolean))];
  const curTaboos = new Set(activeList);
  const missingTaboos = baseTaboos.filter((t) => !isTabooSatisfied(t, activeList, curTaboos));
  const baseDel = [...new Set((baseline.requiredDeliverables || []).map(String).filter(Boolean))];
  const curDel = new Set((current.delivered || []).map(String).filter(Boolean));
  const missingDeliverables = baseDel.filter((d) => !curDel.has(d));
  const droppedCount = Math.max(0, Number(current.droppedCount) || 0);
  const driftScore = Number(Math.min(1,
    (goalDrifted ? 0.5 : 0) + missingTaboos.length * 0.25 + missingDeliverables.length * 0.15 + droppedCount * 0.1,
  ).toFixed(2));
  const drifted = goalDrifted || missingTaboos.length > 0 || missingDeliverables.length > 0 || droppedCount > 0;
  const severity = goalDrifted || missingTaboos.length > 0 ? 'RED' : (drifted ? 'YELLOW' : 'GREEN');
  return {
    ok: true, hasBaseline: true, drifted, severity, driftScore,
    goalDrifted, missingTaboos, missingDeliverables, droppedCount,
    baseGoal, currentGoal: curGoal,
  };
}

// Honest epistemic confidence: LOW/BLIND when strategy layer is missing, suspect, or unverified.
export function computeEpistemicConfidence({ strategies = [], activeStrategyId = null, tasks = [] } = {}) {
  const list = Array.isArray(strategies) ? strategies : [];
  const reasons = [];
  if (list.length === 0) {
    return { score: 0.2, level: 'BLIND', hasStrategyLayer: false, reasons: ['MISSING_STRATEGY_LAYER'] };
  }
  let score = 0.55;
  const suspectCount = list.filter((s) => s.status === 'suspect').length;
  const verifiedCount = list.filter((s) => s.status === 'verified').length;
  const openDebtCount = (Array.isArray(tasks) ? tasks : []).filter((t) => t.status !== 'closed' && t.nextDebt).length;
  if (verifiedCount > 0) score += Math.min(0.35, verifiedCount * 0.15);
  if (suspectCount > 0) { score -= Math.min(0.35, suspectCount * 0.2); reasons.push(`SUSPECT_STRATEGIES:${suspectCount}`); }
  if (openDebtCount > 0) { score -= Math.min(0.25, openDebtCount * 0.05); reasons.push(`OPEN_DEBTS:${openDebtCount}`); }
  if (activeStrategyId && list.some((s) => s.strategyId === activeStrategyId && s.status === 'suspect')) {
    score -= 0.15; reasons.push('ACTIVE_STRATEGY_SUSPECT');
  }
  score = Number(Math.max(0.05, Math.min(0.95, score)).toFixed(2));
  const level = score < 0.36 ? 'BLIND' : (score < 0.65 ? 'CAUTIOUS' : 'CALIBRATED');
  return { score, level, hasStrategyLayer: true, suspectCount, verifiedCount, openDebtCount, reasons };
}

export function createAttentionStackStore(dataDir) {
  const file = path.join(dataDir, 'attention_stack.json');
  const readAll = () => {
    if (!fs.existsSync(file)) return {};
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { throw new Error('ATTENTION_STACK_CORRUPT: ' + err.message); }
  };
  const writeAll = (doc) => {
    fs.mkdirSync(dataDir, { recursive: true });
    atomicWrite(file, Buffer.from(JSON.stringify(doc), 'utf8'));
  };
  const empty = () => ({
    activeTaskId: null, activeStrategyId: null, baseline: null,
    tasks: [], strategies: [], scopedMemories: [], conflictCounts: {},
  });
  const norm = (s) => ({ ...empty(), ...(s || {}) });
  const view = (pid, st) => {
    const openDebts = st.tasks.filter((t) => t.status !== 'closed' && t.nextDebt).map((t) => ({
      taskId: t.taskId, status: t.status, nextDebt: t.nextDebt, contradiction: t.contradiction || null,
    }));
    const epistemicConfidence = computeEpistemicConfidence(st);
    const activeTaboos = st.scopedMemories.filter((m) => m.kind === 'taboo').map((m) => m.rule);
    const delivered = st.tasks.filter((t) => t.status === 'closed').map((t) => t.taskId);
    const baselineDrift = detectBaselineDrift(st.baseline, {
      currentGoal: st.strategies.find((s) => s.strategyId === st.activeStrategyId)?.goal,
      activeTaboos, delivered,
    });
    return {
      ok: true, projectId: pid, activeTaskId: st.activeTaskId, activeStrategyId: st.activeStrategyId,
      baseline: st.baseline, baselineDrift, tasks: st.tasks, strategies: st.strategies,
      scopedMemories: st.scopedMemories, openDebts, epistemicConfidence,
    };
  };
  return {
    getStack(pid) {
      const key = String(pid || 'default');
      const all = readAll();
      return view(key, norm(Object.hasOwn(all, key) ? all[key] : null));
    },
    mutate(pid, input = {}) {
      const key = String(pid || 'default');
      const op = String(input.op || '').trim();
      const taskId = String(input.taskId || input.strategyId || '').trim();
      if (!taskId) return { ok: false, code: 'EMPTY_TASK_ID' };
      const all = readAll();
      const st = norm(Object.hasOwn(all, key) ? all[key] : null);
      const now = Date.now();
      let escalation = null;
      if (op === 'focus') {
        if (st.activeTaskId && st.activeTaskId !== taskId) {
          const prev = st.tasks.find((t) => t.taskId === st.activeTaskId && t.status === 'active');
          if (prev) { prev.status = 'parked'; prev.parkedAt = now; }
        }
        let cur = st.tasks.find((t) => t.taskId === taskId);
        if (!cur) {
          cur = {
            taskId, title: String(input.title || taskId).trim(),
            nextDebt: String(input.nextDebt || '').trim(),
            contradiction: input.contradiction ? String(input.contradiction).trim() : null,
            status: 'active', evidence: null, createdAt: now, updatedAt: now,
          };
          st.tasks.push(cur);
        } else {
          cur.status = 'active';
          if (input.title) cur.title = String(input.title).trim();
          if (input.nextDebt !== undefined) cur.nextDebt = String(input.nextDebt).trim();
          if (input.contradiction !== undefined) cur.contradiction = String(input.contradiction || '').trim() || null;
          cur.updatedAt = now;
        }
        st.activeTaskId = taskId;
      } else if (op === 'close') {
        const evidence = String(input.evidence || '').trim();
        if (!evidence) return { ok: false, code: 'PREMATURE_CLOSE_MISSING_EVIDENCE' };
        const cur = st.tasks.find((t) => t.taskId === taskId);
        if (!cur) return { ok: false, code: 'UNKNOWN_TASK' };
        cur.status = 'closed'; cur.evidence = evidence; cur.closedAt = now; cur.updatedAt = now;
        if (st.activeTaskId === taskId) {
          const next = [...st.tasks].reverse().find((t) => t.status === 'parked');
          if (next) { next.status = 'active'; next.updatedAt = now; st.activeTaskId = next.taskId; }
          else st.activeTaskId = null;
        }
      } else if (op === 'baseline_set') {
        st.baseline = {
          rootGoal: String(input.rootGoal || '').trim(),
          taboos: [...new Set((input.taboos || []).map(String).filter(Boolean))],
          requiredDeliverables: [...new Set((input.requiredDeliverables || []).map(String).filter(Boolean))],
          anchoredAt: now,
        };
      } else if (op === 'strategy_set') {
        const sid = String(input.strategyId || taskId).trim();
        let s = st.strategies.find((x) => x.strategyId === sid);
        if (!s) {
          s = { strategyId: sid, goal: String(input.goal || '').trim(), hypothesis: String(input.hypothesis || '').trim(),
            campaignId: String(input.campaignId || 'default'), status: 'active', evidence: null, updatedAt: now };
          st.strategies.push(s);
        } else {
          if (input.goal) s.goal = String(input.goal).trim();
          if (input.hypothesis) s.hypothesis = String(input.hypothesis).trim();
          if (input.campaignId) s.campaignId = String(input.campaignId).trim();
          s.status = 'active'; s.updatedAt = now;
        }
        st.activeStrategyId = sid;
      } else if (op === 'strategy_memory') {
        const sid = String(input.strategyId || st.activeStrategyId || taskId).trim();
        st.scopedMemories.push({
          strategyId: sid, kind: String(input.kind || 'rule'), rule: String(input.rule || '').trim(), at: now,
        });
        st.scopedMemories = st.scopedMemories.slice(-100);
      } else if (op === 'tactic_conflict') {
        const sid = String(input.strategyId || st.activeStrategyId || 'unassigned').trim();
        const dec = decomposeConflictAndContradiction({ text: input.text || '', kind: 'scold', context: input.campaignId || 'tactic' });
        const ck = `${sid}|${dec.contradiction.code}`;
        st.conflictCounts[ck] = (st.conflictCounts[ck] || 0) + 1;
        const threshold = Math.max(2, Number(input.threshold) || 2);
        escalation = st.conflictCounts[ck] >= threshold ? 'STRATEGY_REVISION_REQUIRED' : 'TACTIC_ADJUST';
        if (escalation === 'STRATEGY_REVISION_REQUIRED') {
          const s = st.strategies.find((x) => x.strategyId === sid);
          if (s) { s.status = 'suspect'; s.lastContradiction = dec.contradiction.code; s.updatedAt = now; }
        }
      } else if (op === 'strategy_resolve') {
        const evidence = String(input.evidence || '').trim();
        if (!evidence) return { ok: false, code: 'PREMATURE_CLOSE_MISSING_EVIDENCE' };
        const sid = String(input.strategyId || taskId).trim();
        const s = st.strategies.find((x) => x.strategyId === sid);
        if (!s) return { ok: false, code: 'UNKNOWN_STRATEGY' };
        s.status = 'verified'; s.evidence = evidence; s.updatedAt = now;
        for (const k of Object.keys(st.conflictCounts)) if (k.startsWith(`${sid}|`)) delete st.conflictCounts[k];
      } else {
        return { ok: false, code: 'INVALID_ATTENTION_OP' };
      }
      st.tasks = st.tasks.slice(-100);
      st.strategies = st.strategies.slice(-40);
      Object.defineProperty(all, key, { value: st, enumerable: true, writable: true, configurable: true });
      writeAll(all);
      return { ok: true, ...(escalation ? { escalation } : {}), stack: view(key, st) };
    },
  };
}
