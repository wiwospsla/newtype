// core/thinking_engine.mjs — 大包《真思维内核：反例先行闸 + 客观地面裁决 + 顺滑打断器》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. 反例先行闸：submitHypothesis 缺 falsifier（可证伪反例）物理拒收，不准只给结论。
//   2. 客观地面裁决：adjudicateWithGroundTruth 只认 { passed, actualOutcome, newEvidence } 实测结果；
//      passed===false 强制把当前假设标记 REFUTED，必须换假设重猜，不允许事后合理化硬撑旧结论。
//   3. 顺滑打断器：单步解释超 maxWordsPerStep => FLUENCY_INTERRUPTED；连续 maxStallSteps 步无新证据 => STALL_CIRCUIT_BREAK。
//   4. 本层纯内存、不碰文件和网络；拆掉它，调用方业务照跑，只是没有强制纠偏。
const asStr = (v) => String(v ?? '');
// 中文按字符、英文按空白分词，取较大值，防止用一种写法绕过字数上限
const wordCount = (t) => {
  const s = asStr(t).trim();
  return s ? Math.max(s.replace(/\s+/g, '').length, s.split(/\s+/).length) : 0;
};

export const STATUS = Object.freeze({ ACTIVE: 'ACTIVE', REFUTED: 'REFUTED', CONFIRMED: 'CONFIRMED' });
export const BREAKER = Object.freeze({
  NONE: 'NONE', FLUENCY_INTERRUPTED: 'FLUENCY_INTERRUPTED', STALL_CIRCUIT_BREAK: 'STALL_CIRCUIT_BREAK',
});

/** maxWordsPerStep：单步解释字数上限；maxStallSteps：允许连续无新证据的步数。 */
export function createThinkingSession(o) { const { maxWordsPerStep = 200, maxStallSteps = 2 } = o && typeof o === 'object' ? o : {};
  const hypotheses = [];
  const trajectory = [];
  let currentId = null;
  let stallRun = 0;
  let breaker = BREAKER.NONE;

  const assertUnlocked = () => {
    if (breaker !== BREAKER.NONE) throw new Error(`THINKING_LOCKED_BY_BREAKER:${breaker} 先 resetBreaker 并换思路`);
  };

  return {
    /** 缺 hypothesis 或 falsifier 一律拒收。 */
    submitHypothesis({ hypothesis, falsifier, expectedOutcome } = {}) {
      assertUnlocked();
      const h = asStr(hypothesis).trim();
      const f = asStr(falsifier).trim();
      if (!h) throw new Error('REJECTED_NO_HYPOTHESIS: 结论不是假设，必须写清要验证什么');
      if (!f) throw new Error('REJECTED_NO_FALSIFIER: 缺可证伪反例(falsifier)，不准只给结论不给打脸条件');
      const prev = hypotheses.find((x) => x.id === currentId && x.status === STATUS.ACTIVE);
      if (prev) prev.status = STATUS.REFUTED;
      const rec = {
        id: `h${hypotheses.length + 1}`, hypothesis: h, falsifier: f,
        expectedOutcome: asStr(expectedOutcome), status: STATUS.ACTIVE,
      };
      hypotheses.push(rec);
      currentId = rec.id; // 不重置 stallRun：连续无新证据计数跨假设累积，只有 newEvidence 或 resetBreaker 能清零
      return { ...rec };
    },

    /** 只认实测：passed 必须是布尔值；explanationText 仅用于顺滑打断检测，不影响判定。 */
    adjudicateWithGroundTruth(stepResult = {}, explanationText = '') {
      assertUnlocked();
      const h = hypotheses.find((x) => x.id === currentId);
      if (!h) throw new Error('NO_ACTIVE_HYPOTHESIS: 上一个假设已被推翻或尚未提出，必须先 submitHypothesis 换新假设');
      const words = wordCount(explanationText);
      if (words > maxWordsPerStep) {
        breaker = BREAKER.FLUENCY_INTERRUPTED;
        const step = { hypId: h.id, passed: null, newEvidence: false, status: h.status, breaker, words };
        trajectory.push(step);
        return { ...step, message: `FLUENCY_INTERRUPTED: 解释 ${words} 字超过上限 ${maxWordsPerStep}，精简后再裁决` };
      }
      const { passed, actualOutcome = null, newEvidence = false } = stepResult ?? {};
      if (typeof passed !== 'boolean') throw new Error('REJECTED_NO_GROUND_TRUTH: passed 必须是实测布尔值');
      if (passed) h.status = STATUS.CONFIRMED;
      else { h.status = STATUS.REFUTED; currentId = null; }
      stallRun = newEvidence ? 0 : stallRun + 1;
      if (stallRun >= maxStallSteps) breaker = BREAKER.STALL_CIRCUIT_BREAK;
      const step = { hypId: h.id, passed, actualOutcome, newEvidence: !!newEvidence, status: h.status, breaker, words };
      trajectory.push(step);
      return {
        ...step,
        message: breaker !== BREAKER.NONE ? `${breaker}: 连续 ${stallRun} 步无新证据，强制换路`
          : passed ? 'CONFIRMED' : 'REFUTED: 旧假设作废，必须换假设重猜',
      };
    },

    /** 显式放行：熔断/打断后必须人为调用，不会自动解锁。 */
    resetBreaker() { breaker = BREAKER.NONE; stallRun = 0; return breaker; },

    getState() {
      return {
        hypotheses: hypotheses.map((h) => ({ ...h })),
        trajectory: trajectory.map((s) => ({ ...s })),
        currentId, stallRun, breaker,
      };
    },
  };
}

/** 外部复核思维回路健康度；会话不能自己给自己打分。 */
export function verifyThinkingTrajectory(session) {
  if (!session || typeof session.getState !== 'function') return { ok: false, error: 'INVALID_SESSION' };
  const st = session.getState();
  const count = (fn) => st.trajectory.filter(fn).length;
  const evidenceSteps = count((s) => s.newEvidence);
  const fluencyInterrupts = count((s) => s.breaker === BREAKER.FLUENCY_INTERRUPTED);
  const stalled = st.breaker === BREAKER.STALL_CIRCUIT_BREAK;
  const healthy = st.trajectory.length > 0 && evidenceSteps > 0 && !stalled && fluencyInterrupts === 0;
  return {
    healthy,
    totalSteps: st.trajectory.length,
    hypothesesTried: st.hypotheses.length,
    refuted: st.hypotheses.filter((h) => h.status === STATUS.REFUTED).length,
    confirmed: st.hypotheses.filter((h) => h.status === STATUS.CONFIRMED).length,
    evidenceSteps, fluencyInterrupts,
    currentBreaker: st.breaker,
    verdict: healthy ? 'LIVE_REASONING: 有反例闸、有新证据、无熔断' : 'NEEDS_ATTENTION: 存在熔断/打断/零新证据',
  };
}
