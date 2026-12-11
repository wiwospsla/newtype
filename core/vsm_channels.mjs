// core/vsm_channels.mjs — VSM 5 通道双向纵流核（零 import · 纯内存确定性函数 · <=175 行）
// 向下：amplifyDownward 把目标放大成有界自治信封 -> unclogSystem2 疏通/防震荡；
// 向上：probeSystem3Star 独立黑盒抽检 -> attenuateUpward 降噪汇总（强制 verbatimRef + 核销漏项）；evaluateAlgedonic 痛觉直通线绕过中间缓冲。
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => String(v ?? '').trim();
const slash = (v) => str(v).replaceAll('\\', '/');
const uniq = (v) => [...new Set(arr(v).map(str).filter(Boolean))];
const posInt = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 1 ? Math.floor(Number(v)) : d);
const fnv = (s) => { let h = 0x811c9dc5; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0; return h.toString(16).padStart(8, '0'); };

export const VSM_CONTRACT = Object.freeze({
  channels: Object.freeze([
    Object.freeze({ id: 1, api: 'amplifyDownward', direction: 'down', rule: '空 goal 拒收；签发带确定性 commitId / targetOutputs / capabilityScope / taboos / backpressure 的有界自治信封' }),
    Object.freeze({ id: 2, api: 'unclogSystem2', direction: 'down', rule: '末 3 项 A-B-A 报 OSCILLATION_AB；偏差末 3 项非严格递减且仍大于 0 报 DEVIATION_STALL；errorRate 不小于 0.5 报 BACKPRESSURE_THROTTLE 并降并发为 1' }),
    Object.freeze({ id: 3, api: 'probeSystem3Star', direction: 'up', rule: '不信自述，按物理核验列全部 failures：MISSING_OUTPUT / TEST_FAILED / FAKE_GREEN / WIRING_BROKEN' }),
    Object.freeze({ id: 4, api: 'attenuateUpward', direction: 'up', rule: '只留 surprisal 不小于 0.5 或 interventional 或 failed 或带 commitId 的事件；缺 verbatimRef 进 unverified；对照 expectedCommitIds 核销 omittedIds' }),
    Object.freeze({ id: 5, api: 'evaluateAlgedonic', direction: 'bypass', rule: '撞红线 / 震荡未解 / 抽检失败 / 确认度 C 低于 0.5 任一命中，跳过中间缓冲直接 HALT_AND_NOTIFY_HUMAN' }),
  ]),
});

/** 通道 1 · 向下分流放大：把一句目标放大成带物理交付物、最小能力边界、禁忌和背压上限的自治信封 */
export function amplifyDownward(goal, { targetOutputs = [], capabilityScope = [], taboos = [], maxParallel = 4, maxSteps = 12 } = {}) {
  const g = str(goal);
  if (!g) return { ok: false, error: 'EMPTY_GOAL' };
  const outs = uniq(arr(targetOutputs).map(slash)); const scope = uniq(capabilityScope);
  return {
    ok: true, commitId: `commit:${fnv(JSON.stringify([g, outs, scope]))}`, goal: g, targetOutputs: outs, capabilityScope: scope, taboos: uniq(taboos),
    backpressure: { maxParallel: posInt(maxParallel, 4), maxSteps: posInt(maxSteps, 12) },
  };
}

/** 通道 2 · 疏通与防震荡（VSM System 2）：只看末 3 项趋势与错误率，产出阻尼动作与允许并发数 */
export function unclogSystem2(_o = {}) { const { stateHashes = [], magnitudes = [], errorRate = 0, maxParallel = 4 } = _o ?? {};
  const h = arr(stateHashes).map(str); const m = arr(magnitudes).map(Number); const n = h.length; const k = m.length;
  const reasons = []; const dampingActions = []; let allowedParallel = posInt(maxParallel, 4);
  if (n >= 3 && h[n - 1] === h[n - 3] && h[n - 1] !== h[n - 2]) { reasons.push('OSCILLATION_AB'); dampingActions.push(`FREEZE_STATE: 锁定 ${h[n - 1]} 不再来回切换，合并 A/B 两侧改动后再动手`); }
  if (k >= 3 && m[k - 1] > 0 && !(m[k - 3] > m[k - 2] && m[k - 2] > m[k - 1])) { reasons.push('DEVIATION_STALL'); dampingActions.push('SWITCH_PATH: 偏差连续 3 步未严格缩小，放弃当前路径，换工具或换切入点'); }
  if (Number(errorRate) >= 0.5) { reasons.push('BACKPRESSURE_THROTTLE'); allowedParallel = 1; dampingActions.push('THROTTLE: 错误率过半，并发降为 1，先串行修通再放开'); }
  return { clogged: reasons.length > 0, reasons, dampingActions, allowedParallel };
}

/** 通道 3 · 独立黑盒抽检（System 3*）：绝不轻信自述，物理核验交付物 / 测试 / 变异 / 接线 */
export function probeSystem3Star(_o = {}) { const { expectedFiles = [], presentFiles = [], testPassed = true, mutationVerdict = 'SKIPPED', requireMutation = false, wiringOk = true } = _o ?? {};
  const have = new Set(arr(presentFiles).map(slash));
  const failures = uniq(arr(expectedFiles).map(slash)).filter((f) => !have.has(f)).map((f) => `MISSING_OUTPUT:${f}`);
  if (testPassed !== true) failures.push('TEST_FAILED');
  if (mutationVerdict === 'FAKE_GREEN' || (requireMutation === true && mutationVerdict !== 'ALL_KILLED')) failures.push('FAKE_GREEN');
  if (wiringOk !== true) failures.push('WIRING_BROKEN');
  const ok = failures.length === 0;
  return { ok, verdict: ok ? 'PASS' : 'FAIL', failures, algedonicTrigger: !ok };
}

/** 通道 4 · 向上降噪汇总：滤掉低惊奇常规噪音；缺 verbatimRef 的只进 unverified；对照承诺 id 核销漏项 */
export function attenuateUpward(rawEvents = [], expectedCommitIds = []) {
  const items = []; const unverified = []; let droppedCount = 0;
  for (const raw of arr(rawEvents)) {
    const e = raw && typeof raw === 'object' ? raw : {}; const commitId = str(e.commitId);
    if (!(Number(e.surprisal) >= 0.5 || e.interventional || e.failed || commitId)) { droppedCount += 1; continue; }
    const row = { commitId, verbatimRef: str(e.verbatimRef), surprisal: Number(e.surprisal) || 0, interventional: Boolean(e.interventional), failed: Boolean(e.failed), text: str(e.text ?? e.summary).slice(0, 200) };
    (row.verbatimRef ? items : unverified).push(row);
  }
  const proven = new Set(items.map((i) => i.commitId));
  return { ok: true, keptCount: items.length + unverified.length, droppedCount, items, unverified, omittedIds: uniq(expectedCommitIds).filter((id) => !proven.has(id)) };
}

/** 通道 5 · 痛觉直通线：任一硬信号命中立即上抛，不经任何中间缓冲 */
export function evaluateAlgedonic(_o = {}) { const { redlineHit = false, oscillationUnresolved = false, auditFailed = false, confirmationC = 1 } = _o ?? {};
  const signals = [];
  if (redlineHit) signals.push('REDLINE_HIT');
  if (oscillationUnresolved) signals.push('OSCILLATION_UNRESOLVED');
  if (auditFailed) signals.push('AUDIT_FAILED');
  if (Number(confirmationC) < 0.5) signals.push('LOW_CONFIRMATION');
  return signals.length ? { escalate: true, signals, action: 'HALT_AND_NOTIFY_HUMAN' } : { escalate: false, signals: [], action: 'CONTINUE' };
}

/** 内存自检/演示（GET /api/world/vsm 用）：5 通道各跑一组样例，绝不写盘 */
export function vsmSelfCheck() {
  const bad = amplifyDownward('  '); const env = amplifyDownward('demo:wire_vsm', { targetOutputs: ['core/x.mjs'], capabilityScope: ['read_file'], taboos: ['rm -rf', 'rm -rf'] });
  const clog = unclogSystem2({ stateHashes: ['a', 'b', 'a'], magnitudes: [2, 2, 2], errorRate: 0.6 });
  const probe = probeSystem3Star({ expectedFiles: ['core/x.mjs'], presentFiles: [], testPassed: false, requireMutation: true });
  const up = attenuateUpward([{ commitId: env.commitId, verbatimRef: 'demo#1' }, { surprisal: 0.1 }, { failed: true }], [env.commitId, 'commit:missing']);
  const pain = evaluateAlgedonic({ redlineHit: true });
  const ok = bad.error === 'EMPTY_GOAL' && env.ok && clog.allowedParallel === 1 && clog.reasons.length === 3 && probe.verdict === 'FAIL'
    && up.omittedIds.length === 1 && up.unverified.length === 1 && up.droppedCount === 1 && pain.escalate === true;
  return { ok, samples: { rejected: bad, envelope: env, unclog: clog, probe, upward: up, algedonic: pain } };
}
