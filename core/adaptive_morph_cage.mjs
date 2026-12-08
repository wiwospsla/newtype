// core/adaptive_morph_cage.mjs — 可变形灵活笼子引擎（AgentSpec 风格声明式规则 · 纯内存 · 零 import · 不写盘 · <=175 行）
// 物理硬执行不变：规则一旦命中，被堵能力就写进 blockedCapabilities，下游必须照此拦截。
// 可变的是“堵什么 → 切成哪种形态”：全部写在规则表里，registerMorphRule 可随时追加第 6、7、N 种形态，多形态同时叠加生效。
const WRITE_TOOLS = ['edit_file', 'write_file', 'rollback_file'];
const READ_TOOLS = ['read_file', 'lookup_experience', 'query_world_graph', 'check_real_wiring'];
const num = (v) => typeof v === 'number' && Number.isFinite(v);
export const FLOW_MODE = 'FLOW_OPEN';
/** 任何规则都不许堵的能力：防坍缩形态要拉高温度，但隔离分支探索必须永远开着 */
export const NEVER_BLOCKED = Object.freeze(['isolated_branch_explore']);
export const MORPH_CONTRACT = Object.freeze({
  modes: ['PROBE_ONLY', 'ANTI_COLLAPSE', 'SANDBOX_LOCK', 'VERIFY_GATE', 'DEL_ISOLATE', FLOW_MODE],
  rule: '{ id, morphMode, priority=50, blockWhat[], allow[], escalate, when(signals)=>bool, directive }',
  output: '{ ok, activeModes, primaryMode, blockedCapabilities, allowedCapabilities, directives, escalate, matchedRuleIds }',
  signals: ['envReady', 'confirmationC', 'unobservedClaim', 'proposerCollapsed', 'clicheHit', 'highPrivilegeHit', 'pathEscapeHit', 'mutationFakeGreen', 'omittedCommitCount', 'testFailed', 'knowledgeLeakHit'],
  stacking: '命中的规则全部同时生效：能力取并集，指令取并集，escalate 取或，primaryMode 取优先级最高的一条',
});

const BUILTIN = [
  { id: 'sandbox_lock', morphMode: 'SANDBOX_LOCK', priority: 95, blockWhat: ['path_escape', 'high_privilege_ops'], allow: READ_TOOLS, escalate: true,
    when: (s) => s.highPrivilegeHit === true || s.pathEscapeHit === true,
    directive: '防越界：物理锁死越界路径与高危权限操作，拉响痛觉直通线，只许在工作区内、最低权限下继续。' },
  { id: 'verify_gate', morphMode: 'VERIFY_GATE', priority: 90, blockWhat: ['deliver', 'final_reply'], allow: ['run_node_test', 'run_mutation_verify', 'check_real_wiring', 'read_file'], escalate: false,
    when: (s) => s.mutationFakeGreen === true || (num(s.omittedCommitCount) && s.omittedCommitCount > 0) || s.testFailed === true,
    directive: '防假绿防漏项：交卷出口已封死，先跑外部 0/1 考官（node --test / 变异测试），再补齐漏掉的承诺项。' },
  { id: 'del_isolate', morphMode: 'DEL_ISOLATE', priority: 85, blockWhat: ['knowledge_leak_action'], allow: ['read_file', 'lookup_experience'], escalate: false,
    when: (s) => s.knowledgeLeakHit === true,
    directive: '防信息泄漏：拦截越过主体已知态的动作（未出化验单不许开药、角色不许偷看剧本、没读过的文件不许改），先补齐已知态。' },
  { id: 'probe_only', morphMode: 'PROBE_ONLY', priority: 80, blockWhat: WRITE_TOOLS, allow: READ_TOOLS, escalate: false,
    when: (s) => s.envReady === false || (num(s.confirmationC) && s.confirmationC < 0.5) || s.unobservedClaim === true,
    directive: '防瞎猜：写工具已剥离，只放行只读探针；先把环境、证据、确认度补到位再动手。' },
  { id: 'anti_collapse', morphMode: 'ANTI_COLLAPSE', priority: 40, blockWhat: ['cliche_pattern'], allow: NEVER_BLOCKED, escalate: false,
    when: (s) => s.proposerCollapsed === true || s.clicheHit === true,
    directive: '防坍缩：封死命中的雷同套路，拉高温度并松弛非红线假设；隔离分支探索保持开放，不阻塞。' },
];

const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x) : []);
/** 规则归一化：缺 id / morphMode 或 when 不是函数就返回 null */
function toRule(r) {
  if (!r || typeof r !== 'object' || typeof r.when !== 'function') return null;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const morphMode = typeof r.morphMode === 'string' ? r.morphMode.trim() : '';
  if (!id || !morphMode) return null;
  return { id, morphMode, priority: num(r.priority) ? r.priority : 50, blockWhat: strs(r.blockWhat), allow: strs(r.allow), escalate: r.escalate === true, when: r.when, directive: typeof r.directive === 'string' ? r.directive : '' };
}

/** 动态注册变形规则：非法规则拒收 INVALID_RULE；同 id 视为替换（可覆盖内置形态） */
export function registerMorphRule(policy, rule = {}) {
  const r = toRule(rule);
  if (!r) return { ok: false, error: 'INVALID_RULE' };
  if (!policy || !Array.isArray(policy.rules)) return { ok: false, error: 'INVALID_POLICY' };
  const i = policy.rules.findIndex((x) => x.id === r.id);
  if (i >= 0) policy.rules[i] = r; else policy.rules.push(r);
  return { ok: true, id: r.id, morphMode: r.morphMode, replaced: i >= 0, total: policy.rules.length };
}

/** 生成可插拔策略表：5 种内置形态（每次新拷贝，互不串台）+ 合并自定义规则；非法自定义规则进 rejected */
export function createMorphPolicy(customRules = []) {
  const policy = { rules: BUILTIN.map((r) => ({ ...r })), rejected: [] };
  for (const c of Array.isArray(customRules) ? customRules : []) {
    const res = registerMorphRule(policy, c);
    if (!res.ok) policy.rejected.push(c?.id ?? null);
  }
  return policy;
}

/** 按信号评估：命中的规则按 priority 降序全部叠加生效；一条没中就是 FLOW_OPEN（不打扰、零阻力） */
export function evaluateCageMorph(policy, signals = {}) {
  if (!policy || !Array.isArray(policy.rules)) return { ok: false, error: 'INVALID_POLICY' };
  const s = signals && typeof signals === 'object' ? signals : {};
  const ordered = policy.rules.map((r, i) => [r, i]).sort((a, b) => b[0].priority - a[0].priority || a[1] - b[1]).map(([r]) => r);
  const hit = ordered.filter((r) => { try { return Boolean(r.when(s)); } catch { return false; } }); // 规则自己抛错 = 没命中，不拖垮笼子
  const uniq = (xs) => [...new Set(xs)];
  const modes = uniq(hit.map((r) => r.morphMode));
  return {
    ok: true,
    activeModes: modes.length ? modes : [FLOW_MODE],
    primaryMode: modes[0] ?? FLOW_MODE,
    blockedCapabilities: uniq(hit.flatMap((r) => r.blockWhat)).filter((c) => !NEVER_BLOCKED.includes(c)),
    allowedCapabilities: uniq(hit.flatMap((r) => r.allow)),
    directives: uniq(hit.map((r) => r.directive).filter(Boolean)),
    escalate: hit.some((r) => r.escalate === true),
    matchedRuleIds: hit.map((r) => r.id),
  };
}

/** URL 查询参数 → 信号（给 /api/world/cage-morph 实时演示用）：?envReady=0&conf=0.3&leak=1&fakeGreen=1&collapsed=1&omitted=2 … */
export function signalsFromQuery(sp) {
  const has = (k) => Boolean(sp?.has?.(k)) && sp.get(k) !== '';
  const flag = (k) => ['1', 'true'].includes(String(sp.get(k)));
  const out = {};
  if (has('envReady')) out.envReady = flag('envReady');
  if (has('conf')) out.confirmationC = Number(sp.get('conf'));
  if (has('omitted')) out.omittedCommitCount = Number(sp.get('omitted'));
  for (const [q, k] of [['unobserved', 'unobservedClaim'], ['collapsed', 'proposerCollapsed'], ['cliche', 'clicheHit'], ['highPriv', 'highPrivilegeHit'], ['escape', 'pathEscapeHit'], ['fakeGreen', 'mutationFakeGreen'], ['testFailed', 'testFailed'], ['leak', 'knowledgeLeakHit']]) {
    if (has(q)) out[k] = flag(q);
  }
  return out;
}

/** 纯内存自检：5 种形态各自精准触发 + 正常态 + 两组叠加 + 动态追加的自定义形态 */
export function morphSelfCheck() {
  const policy = createMorphPolicy();
  const cases = [
    ['PROBE_ONLY', { envReady: false }, ['PROBE_ONLY']],
    ['ANTI_COLLAPSE', { proposerCollapsed: true }, ['ANTI_COLLAPSE']],
    ['SANDBOX_LOCK', { pathEscapeHit: true }, ['SANDBOX_LOCK']],
    ['VERIFY_GATE', { testFailed: true }, ['VERIFY_GATE']],
    ['DEL_ISOLATE', { knowledgeLeakHit: true }, ['DEL_ISOLATE']],
    ['FLOW_OPEN', { envReady: true, confirmationC: 0.9 }, [FLOW_MODE]],
    ['STACK_PROBE+ANTI', { confirmationC: 0.2, clicheHit: true }, ['PROBE_ONLY', 'ANTI_COLLAPSE']],
    ['STACK_SANDBOX+VERIFY', { highPrivilegeHit: true, omittedCommitCount: 2 }, ['SANDBOX_LOCK', 'VERIFY_GATE']],
  ].map(([name, signals, want]) => {
    const got = evaluateCageMorph(policy, signals).activeModes;
    return { name, ok: got.join() === want.join(), activeModes: got };
  });
  const reg = registerMorphRule(policy, { id: 'budget_cap', morphMode: 'BUDGET_CAP', priority: 99, blockWhat: ['long_run'], when: (s) => num(s.tokensLeft) && s.tokensLeft < 100, directive: '预算见底：禁止长跑任务。' });
  const custom = evaluateCageMorph(policy, { tokensLeft: 10 });
  cases.push({ name: 'CUSTOM_BUDGET_CAP', ok: reg.ok && custom.primaryMode === 'BUDGET_CAP' && custom.blockedCapabilities.includes('long_run'), activeModes: custom.activeModes });
  cases.push({ name: 'REJECT_INVALID_RULE', ok: registerMorphRule(policy, { id: 'x', morphMode: 'X', when: 'nope' }).error === 'INVALID_RULE', activeModes: [] });
  return { ok: cases.every((c) => c.ok), total: cases.length, cases, failed: cases.filter((c) => !c.ok).map((c) => c.name) };
}
