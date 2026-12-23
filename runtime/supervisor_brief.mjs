// runtime/supervisor_brief.mjs - Supervisor-of-Supervisors: lossless low-attention brief + scoped feedback dedup.
// Grounded in Addy Osmani's cognitive-limit / comprehension-debt findings: cap human attention at <=3 cards
// while keeping exact raw codes/refs intact and blocking silent delivery on any RED issue.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const atomicWrite = (target, data) => {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data); fs.renameSync(tmp, target);
};
export { createAttentionStackStore, decomposeConflictAndContradiction,
  detectBaselineDrift, computeEpistemicConfidence } from './attention_stack.mjs';
import { decomposeConflictAndContradiction } from './attention_stack.mjs';
// Scoped feedback observation store: deduplicates repeated scolds/praises per eventId,
// NEVER auto-promotes a single emotional scold into a global taboo.
export function recordScopedFeedback(dataDir, projectId, input = {}, hooks = null) {
  const file = path.join(dataDir, 'scoped_feedback.json');
  const read = () => {
    if (!fs.existsSync(file)) return { events: [], seen: [] };
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { throw new Error('SCOPED_FEEDBACK_CORRUPT: ' + err.message); }
  };
  const pid = String(projectId || 'default');
  const eventId = String(input.eventId || '').trim();
  const kind = String(input.kind || 'scold').trim();
  const dim = String(input.feedbackDim || (kind === 'word_fix' ? 'precision' : (kind === 'reject_plan' ? 'strategy' : 'attitude'))).trim();
  const text = String(input.text || '').trim();
  const context = String(input.context || 'default').trim();
  const evidenceId = String(input.evidenceId || '').trim();
  const fingerprint = `${pid}|${eventId || text}|${kind}|${dim}`;
  const decomposed = decomposeConflictAndContradiction({ text, kind, context, evidenceId });
  const doc = read();
  if (doc.seen.includes(fingerprint)) {
    const prev = doc.events.find((e) => e.fingerprint === fingerprint);
    if (prev) {
      prev.conflictRepeatCount = (prev.conflictRepeatCount || 1) + 1;
      prev.lastSeenAt = Date.now();
      fs.mkdirSync(dataDir, { recursive: true });
      atomicWrite(file, Buffer.from(JSON.stringify(doc), 'utf8'));
    }
    return {
      ok: true, counted: false, duplicateOf: fingerprint, promotedGlobalTaboo: false,
      conflictRepeatCount: prev?.conflictRepeatCount || 2,
      conflictSignal: prev?.conflictSignal || decomposed.conflictSignal,
      contradiction: prev?.contradiction || decomposed.contradiction,
      routedActions: [], totalSamples: doc.events.length,
    };
  }
  const routedActions = [];
  if (hooks && typeof hooks === 'object') {
    if (kind === 'scold') {
      if (typeof hooks.addLesson === 'function' && text) {
        hooks.addLesson(pid, { id: `fb_${Date.now()}`, category: 'attitude', text: `[${context}] ${text}`, severity: 'high' });
        routedActions.push('vault.lesson');
      }
      if (evidenceId && typeof hooks.retractEvidence === 'function') {
        hooks.retractEvidence(pid, evidenceId, `scold:${eventId || text.slice(0, 40)}`);
        routedActions.push(`retract:${evidenceId}`);
      }
    } else if (kind === 'word_fix') {
      if (typeof hooks.postCorrection === 'function' && text) {
        hooks.postCorrection(pid, { kind: 'precision', directive: text, taboo: input.taboo || null, priority: 'high' });
        routedActions.push('steer.correct');
      }
    } else if (kind === 'reject_plan') {
      const rule = String(input.taboo || text).trim();
      if (rule && typeof hooks.addTaboo === 'function') {
        hooks.addTaboo(pid, `${context}:${rule}`);
        routedActions.push('legitimacy.scoped_taboo');
      }
      if (evidenceId && typeof hooks.retractEvidence === 'function') {
        hooks.retractEvidence(pid, evidenceId, `plan_rejected:${rule.slice(0, 40)}`);
        routedActions.push(`retract:${evidenceId}`);
      }
    } else if (kind === 'praise') {
      if (typeof hooks.switchState === 'function' && typeof hooks.updateState === 'function') {
        const sw = hooks.switchState(pid, { stateId: `holdout_cand_${String(input.taskFamily || 'general')}` });
        if (sw?.ok) {
          hooks.updateState(pid, {
            handle: { stateId: sw.stateId, epoch: sw.epoch },
            learnedEntry: { rule: text || 'candidate_praise', status: 'pending_holdout', at: Date.now() },
          });
          routedActions.push('learning.holdout_candidate');
        }
      }
    }
    if (decomposed.isConflict && typeof hooks.focusContradiction === 'function') {
      const c = decomposed.contradiction;
      hooks.focusContradiction(pid, {
        taskId: `contra_${c.code.toLowerCase()}`,
        title: c.tensionPair.join(' ⊥ '),
        nextDebt: c.breakthrough,
        contradiction: c.code,
      });
      routedActions.push(`attention.contradiction:${c.code}`);
    }
  }
  const entry = {
    fingerprint, projectId: pid, eventId: eventId || null,
    taskFamily: String(input.taskFamily || 'general'),
    context, feedbackDim: dim, kind, text, evidenceId: evidenceId || null,
    version: Number(input.version) || 1, ts: Date.now(),
    conflictRepeatCount: 1, promotedGlobalTaboo: false, routedActions,
    conflictSignal: decomposed.conflictSignal, contradiction: decomposed.contradiction,
  };
  doc.seen.push(fingerprint);
  doc.events.push(entry);
  doc.events = doc.events.slice(-300);
  doc.seen = doc.seen.slice(-300);
  fs.mkdirSync(dataDir, { recursive: true });
  atomicWrite(file, Buffer.from(JSON.stringify(doc), 'utf8'));
  return {
    ok: true, counted: true, entry, promotedGlobalTaboo: false,
    conflictSignal: decomposed.conflictSignal, contradiction: decomposed.contradiction,
    routedActions, totalSamples: doc.events.length,
  };
}

// Lossless attention-compression brief: surfaces at most 3 high-signal cards to the human.
// Separates Conflict alarms (有对错/破口) from Contradictions (待解结构问题 A⊥B) and parked debts.
export function buildSupervisorBrief({
  alignment = null, closure = null, pendingCorrections = [], maturity = null,
  openDebts = [], activeContradictions = [], baselineDrift = null, epistemicConfidence = null,
} = {}) {
  const cards = [];
  if (baselineDrift && baselineDrift.drifted === true) {
    cards.push({
      id: 'card_baseline', kind: 'BASELINE_DRIFT', severity: baselineDrift.severity === 'RED' ? 'RED' : 'YELLOW',
      layer: 'baseline_drift',
      title: baselineDrift.goalDrifted ? '基线漂移：根目标已偏离 t0 锚点' : '基线漂移：禁忌或必交项出现缺口',
      rawCode: 'BASELINE_DRIFT',
      detail: {
        driftScore: baselineDrift.driftScore, goalDrifted: baselineDrift.goalDrifted,
        missingTaboos: baselineDrift.missingTaboos || [],
        missingDeliverables: baselineDrift.missingDeliverables || [],
      },
      actionHint: '对照 t0 不可变基线逐项补齐，禁止缩小问题范围或静默换题',
    });
  }
  if (closure && closure.ok === false) {
    cards.push({
      id: 'card_closure', kind: 'PREMATURE_CLOSURE', severity: 'RED', layer: 'contradiction',
      title: '过早闭合已被拦截',
      rawCode: String(closure.code || 'CLOSURE_BLOCKED'),
      detail: {
        ungrounded: closure.ungrounded || [],
        unrefutedEarlier: closure.unrefutedEarlier || [],
        openResidualKeys: closure.openResidualKeys || [],
      },
      actionHint: '补齐证据/否证更早候选或显式处理剩余维度 r 后再收口',
    });
  }
  if (alignment && alignment.status && alignment.status !== 'GREEN') {
    const isRed = alignment.status === 'RED';
    cards.push({
      id: 'card_intent', kind: 'INTENT_DRIFT', severity: isRed ? 'RED' : 'YELLOW', layer: 'conflict_alarm',
      title: isRed ? '冲突报警：用户与 AI 意图发生偏移' : '冲突报警：存在未覆盖意图缺口',
      rawCode: `INTENT_${alignment.status}`,
      detail: {
        gaps: alignment.gaps || [],
        overreach: alignment.overreach || [],
        conceptSwaps: alignment.conceptSwaps || [],
      },
      actionHint: '这是暴露矛盾的突破口，请核对背后结构问题并逐项拍板',
    });
  }
  if (Array.isArray(pendingCorrections) && pendingCorrections.length > 0 && cards.length < 3) {
    cards.push({
      id: 'card_steer', kind: 'PENDING_STEER', severity: 'YELLOW', layer: 'conflict_alarm',
      title: `仍有 ${pendingCorrections.length} 条实时纠偏待执行`,
      rawCode: 'PENDING_CORRECTIONS',
      detail: { ids: pendingCorrections.map((c) => c.id), first: pendingCorrections[0]?.directive || '' },
      actionHint: '确认 AI 下一步已接收并附证据 ack',
    });
  }
  const debtList = Array.isArray(openDebts) ? openDebts : [];
  const contraList = Array.isArray(activeContradictions) ? activeContradictions : [];
  if ((debtList.length > 0 || contraList.length > 0) && cards.length < 3) {
    cards.push({
      id: 'card_contradiction', kind: 'OPEN_CONTRADICTION', severity: 'YELLOW', layer: 'contradiction',
      title: `待解结构矛盾 ${contraList.length} 项 ｜ 挂起长程欠账 ${debtList.length} 项`,
      rawCode: 'OPEN_CONTRADICTIONS_AND_DEBTS',
      detail: { contradictions: contraList.slice(0, 5), openDebts: debtList.slice(0, 5) },
      actionHint: '只针对 A⊥B 矛盾给验证闭环，切忌哄情绪或丢弃旧欠账',
    });
  }
  const hasRed = cards.some((c) => c.severity === 'RED');
  const attentionLevel = hasRed ? 'RED' : (cards.length > 0 ? 'YELLOW' : 'GREEN');
  return {
    ok: true, attentionLevel, autoBlocked: hasRed, lossless: true, humanBudgetCap: 3,
    conflictAlarmCount: cards.filter((c) => c.layer === 'conflict_alarm').length,
    openContradictionCount: contraList.length, openDebtCount: debtList.length,
    baselineDrift: baselineDrift || null, epistemicConfidence: epistemicConfidence || null,
    maturitySummary: maturity ? `${maturity.label} (${maturity.gapCount ?? 0} gaps)` : 'UNKNOWN',
    cards: cards.slice(0, 3),
  };
}

// LLM attention corrector addressing Lost-in-the-Middle & Context Rot:
// 1. Deduplicates identical middle turns (honestly logged in droppedInfo).
// 2. U-shaped anchoring: pins rootGoal + taboos + open contradictions + parked debts at head,
//    and reinforces steering + breakthrough action at tail (never repeats raw conflict emotion!).
export function optimizeLlmAttention(rawMessages = [], {
  rootGoal = '', directive = '', taboos = [], contradictions = [], openDebts = [], maxMessages = 24,
} = {}) {
  const input = Array.isArray(rawMessages) ? rawMessages : [];
  const droppedInfo = [];
  const seenMiddle = new Set();
  const body = [];
  const lastIdx = input.length - 1;
  input.forEach((m, idx) => {
    if (!m || typeof m !== 'object') return;
    const isEdge = idx === lastIdx && m.role === 'user';
    const key = `${m.role}|${String(m.content ?? '').trim()}`;
    if (!isEdge && m.role !== 'system' && key.length > 0 && seenMiddle.has(key)) {
      droppedInfo.push({ index: idx, role: m.role, reason: 'DUPLICATE_CONTENT' });
      return;
    }
    if (m.role !== 'system' && key.length > 0) seenMiddle.add(key);
    body.push(m);
  });
  let capped = body;
  const cap = Number.isInteger(maxMessages) && maxMessages >= 2 ? maxMessages : 24;
  if (body.length > cap) {
    const keepHead = body.slice(0, 1);
    const keepTail = body.slice(-(cap - 1));
    for (let i = 0; i < body.length - keepHead.length - keepTail.length; i += 1) {
      droppedInfo.push({ index: i + 1, role: body[i + 1]?.role ?? 'message', reason: 'CONTEXT_BUDGET_CAP' });
    }
    capped = [...keepHead, ...keepTail];
  }
  const contraList = (Array.isArray(contradictions) ? contradictions : []).map((c) =>
    (typeof c === 'string' ? c : `${c.code}: ${c.breakthrough || ''}`)).filter(Boolean);
  const debtList = (Array.isArray(openDebts) ? openDebts : []).map((d) =>
    (typeof d === 'string' ? d : `${d.taskId}: ${d.nextDebt || ''}`)).filter(Boolean);
  const headParts = [];
  if (rootGoal && String(rootGoal).trim()) headParts.push(`【根目标锚点】${String(rootGoal).trim()}`);
  const tabooList = (Array.isArray(taboos) ? taboos : []).map(String).filter(Boolean);
  if (tabooList.length > 0) headParts.push(`【硬禁忌】${tabooList.join('、')}`);
  if (contraList.length > 0) headParts.push(`【待解结构矛盾(A⊥B·非情绪对错)】${contraList.join('；')}`);
  if (debtList.length > 0) headParts.push(`【长程挂起欠账(禁丢)】${debtList.join('；')}`);
  if (directive && String(directive).trim()) headParts.push(String(directive).trim());
  const tailParts = [];
  if (directive && String(directive).trim()) tailParts.push(String(directive).trim());
  if (contraList.length > 0) tailParts.push(`突破口锚定：${contraList[0]}`);
  const anchoredHead = headParts.length > 0;
  const anchoredTail = tailParts.length > 0;
  const out = [...capped];
  if (anchoredHead) out.unshift({ role: 'system', content: headParts.join('\n') });
  if (anchoredTail) out.push({ role: 'system', content: `【尾部防失焦重申 · 紧贴最新指令】\n${tailParts.join('\n')}` });
  const dedupedCount = droppedInfo.filter((x) => x.reason === 'DUPLICATE_CONTENT').length;
  return {
    messages: out,
    report: {
      originalCount: input.length, finalCount: out.length, dedupedCount,
      anchoredHead, anchoredTail, contradictionCount: contraList.length,
      openDebtCount: debtList.length, droppedInfo, at: Date.now(),
    },
  };
}

// Closed-loop overlap (GCD intersection): single-loop claims stay EDGE_HYPOTHESIS;
// claims corroborated across >=2 independent loops promote to FACE_OVERLAP;
// claims present in ALL loops form gcdAllLoops (the invariant core).
export function computeLoopOverlap(loops = []) {
  const list = Array.isArray(loops) ? loops.filter((l) => l && Array.isArray(l.claims)) : [];
  const counts = new Map();
  for (const loop of list) {
    const uniq = new Set(loop.claims.map((c) => String(c ?? '').trim()).filter(Boolean));
    for (const c of uniq) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const n = list.length; const gcdAllLoops = []; const faceOverlap = []; const edgeHypotheses = [];
  for (const [claim, cnt] of counts.entries()) {
    if (n > 0 && cnt === n) gcdAllLoops.push(claim);
    if (cnt >= 2) faceOverlap.push(claim); else edgeHypotheses.push(claim);
  }
  return { ok: true, loopCount: n, gcdAllLoops, faceOverlap, edgeHypotheses };
}
// Strategic context compression: rootGoal -> strategies -> contradictions -> openDebts -> decisions.
export function compressContextToKeyPoints(messages = [], {
  rootGoal = '', strategies = [], contradictions = [], openDebts = [], taboos = [],
} = {}) {
  const input = Array.isArray(messages) ? messages : [];
  const decisionRe = /决策|决定|定死|最终|策略|方案|禁止|必须|不许|baseline|decision|must|never/i;
  const seen = new Set(); const decisions = []; let droppedCount = 0; let origChars = 0;
  for (const m of input) {
    const txt = String(m?.content ?? '').trim(); origChars += txt.length;
    if (!txt || seen.has(txt)) { droppedCount += 1; continue; }
    seen.add(txt);
    if (decisionRe.test(txt) && decisions.length < 8) decisions.push(txt.slice(0, 160)); else droppedCount += 1;
  }
  const keyPoints = {
    rootGoal: String(rootGoal || '').trim(), taboos: [...new Set((taboos || []).map(String).filter(Boolean))].slice(0, 8),
    strategies: (strategies || []).slice(0, 5), contradictions: (contradictions || []).slice(0, 6),
    openDebts: (openDebts || []).slice(0, 8), decisions,
  };
  const compressionRatio = origChars > 0 ? Number((JSON.stringify(keyPoints).length / origChars).toFixed(2)) : 0;
  return { ok: true, originalCount: input.length, droppedCount, compressionRatio, keyPoints };
}
