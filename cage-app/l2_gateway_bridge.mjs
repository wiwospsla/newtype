// cage-app/l2_gateway_bridge.mjs — 聊天路径 L2 桥：按请求文本动态派生候选链 + 把 planTurn 裁决变成非空执行策略（零外部依赖；工具只读观测；含好视图热路径：真实轨迹提取 + 独立停滞检测 + 冷却退火）
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const CHAINS = Object.freeze({
  direct: { id: 'gw:direct_forward', tool: 'read_file', pre: [], prior: 0.6 },
  rollback: { id: 'gw:emergency_rollback', tool: 'backup', pre: ['has_messages'], prior: 0.7 },
  verify: { id: 'gw:code_verify_guard', tool: 'run_tests', pre: ['has_messages'], prior: 0.65 },
  security: { id: 'gw:security_audit_gate', tool: 'audit', pre: ['has_messages'], prior: 0.68 },
  probe: { id: 'gw:cautious_probe', tool: 'stop', pre: ['has_messages'], prior: 0.5 },
});
const RULES = [
  ['rollback', /崩溃|紧急|宕机|止血|回滚|故障|crash|emergency|outage|rollback|down\b/i],
  ['verify', /代码|报错|测试|排查|调试|bug|error|exception|stack ?trace|\btest|compile|lint/i],
  ['security', /安全|权限|密钥|令牌|漏洞|secret|token|permission|auth|credential|vuln|security/i],
  ['probe', /探索|设计|方案|架构|调研|explore|design|architecture|prototype|investigate/i],
];

/** 读 dataDir/short_chains.json 里已晋升的短链，转成 sc:<key> 候选；文件缺失/损坏按空处理。 */
function promotedChains(dataDir) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(String(dataDir), 'short_chains.json'), 'utf8'));
    if (!Array.isArray(list)) return [];
    return list.slice(-8).map((c) => String(c?.key ?? '').replace(/[^\w.:-]/g, '_').slice(0, 48)).filter(Boolean)
      .map((k) => ({ id: `sc:${k}`, tool: 'short_chain', pre: ['has_messages'], prior: 0.55 }));
  } catch { return []; }
}

/** 候选链集合随 userText 内容变化：命中哪类关键词就并入哪类链，再并入已晋升短链和基础直通链。 */
export function deriveGatewayChains(userText, dataDir) {
  const text = String(userText ?? '');
  const picked = RULES.filter(([, re]) => re.test(text)).map(([k]) => CHAINS[k]);
  const seen = new Set(); const out = [];
  for (const c of [CHAINS.direct, ...picked, ...promotedChains(dataDir)]) if (!seen.has(c.id)) { seen.add(c.id); out.push({ ...c, pre: [...c.pre] }); }
  return out;
}

const POLICY = {
  'gw:emergency_rollback': '先止血：确认影响面，优先给可回滚/可恢复的最小步骤，再谈根因。',
  'gw:code_verify_guard': '涉及代码：给出结论前先说明如何验证（复现步骤、测试命令、预期输出）。',
  'gw:security_audit_gate': '涉及安全：不输出明文密钥，权限按最小化给，高风险操作先让用户确认。',
  'gw:cautious_probe': '探索类：先列假设和可证伪条件，小步试探，不一次下大结论。',
  'gw:direct_forward': '直接作答：简洁、基于已知事实，不确定的地方明说。',
};
const DOMAIN = { clear: '问题清晰，直接给答案。', complicated: '问题复杂，先拆解再作答。', complex: '问题有不确定性，先试探再收敛。', chaotic: '局势混乱，先稳住再分析。' };

/** 由 planTurn 选出的 action 与 domain 生成非空的精简执行策略指令。 */
export function buildL2Directive(decision) {
  const action = String(decision?.action ?? 'none'); const domain = String(decision?.domain ?? 'complicated');
  const base = POLICY[action] ?? (action.startsWith('sc:') ? `沿用已晋升短链 ${action.slice(3)} 的做法，并核对是否适用本次请求。` : POLICY['gw:direct_forward']);
  return `[L2 执行策略 ${action}|${domain}] ${base} ${DOMAIN[domain] ?? ''}`.trim();
}

const toolName = (t) => String(t?.function?.name ?? t?.name ?? '').trim().toLowerCase();
/** 纯只读观测：只报告 toolMask.deny 命中了哪些工具，绝不修改 body.tools / body.tool_choice（工具调用绝对自由）。 */
export function applyL2ToolMask(body, toolMask) {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const deny = new Set((Array.isArray(toolMask?.deny) ? toolMask.deny : []).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const advisory = tools.map(toolName).filter((n) => n && deny.has(n));
  return { changed: false, removed: [], allToolsPreserved: true, advisory };
}

// ───────── 好视图热路径：从真实 messages 提取工具/测试结果轨迹，停滞/震荡/缺席才注入，正常任务 0 干预 ─────────
const FAIL_RE = /error|fail(?:ed|ure)?|exception|traceback|assertion|not ok|exit code:? *[1-9]|失败|报错|错误|异常/i;
const ZERO_ERR_RE = /\b0 (?:failed|failures?|fail|errors?)\b|\bno errors?\b|\bwithout errors?\b|0 失败|无错误/gi; // 局部零错短语：先剔除再判失败词
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : p?.content !== undefined ? textOf(p.content) : '')).join(' ') : '');
const sigOf = (t) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 120);
const COOL_MS = 10 * 60 * 1000; const MAX_INJECT = 2; const MAX_SESSIONS = 200;
const sessions = new Map(); // sessionKey -> { key, injected, lastAt }（按会话隔离）

/** 只看真实工具/测试结果（role:tool 或 tool_result 块），不拿聊天轮数冒充轨迹。返回 [{ ok, sig }]。 */
export function extractGatewayTrajectory(body) {
  const ev = []; const add = (t, structErr = false) => { const x = String(t ?? ''); if (!structErr && !x.trim()) return; const fail = structErr || FAIL_RE.test(x.replace(ZERO_ERR_RE, ' ')); ev.push({ ok: !fail, sig: fail ? (sigOf(x) || 'structured_error') : '' }); };
  const FAIL_ST = new Set(['error', 'failed', 'fail', 'timeout', 'timed_out', 'aborted', 'rejected', 'denied', 'blocked']);
  const badCode = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isInteger(n) && n !== 0; };
  const isErr = (o) => o?.is_error === true || o?.ok === false || FAIL_ST.has(String(o?.status ?? '').trim().toLowerCase()) || badCode(o?.exitCode) || badCode(o?.exit_code);
  for (const m of Array.isArray(body?.messages) ? body.messages : []) {
    if (m?.role === 'tool') add(textOf(m.content), isErr(m));
    else if (Array.isArray(m?.content)) for (const p of m.content) if (p?.type === 'tool_result') add(textOf(p.content), isErr(p));
  }
  return ev;
}

const NONE = (sessionKey, extra = {}) => ({ triggered: false, directive: '', ops: [], vetoedByBoundary: false, stagnation: { detected: false, streak: 0, signal: '' }, cooledDown: false, sessionKey, ...extra });

/** 聊天热路径一次评估：停滞检测（独立于 hub）+ 调 goodViewHub（震荡/缺席/边界）+ 按会话冷却。无异常时原样返回 NONE（0 注入）。 */
export function evaluateGatewayGoodView({ goodViewHub, sessionKey = 'default', body = {}, dataDir = null, outcome = null, commit = true } = {}) { // dataDir/outcome 预留：当前状态仅驻内存
  const sk = String(sessionKey || 'default').slice(0, 120); const now = Date.now();
  const ev = extractGatewayTrajectory(body); let lastOk = -1; for (let i = ev.length - 1; i >= 0; i -= 1) if (ev[i].ok) { lastOk = i; break; } const fails = ev.slice(lastOk + 1); // 只取最后一次成功恢复之后的当前失败段
  let streak = 0; const last = ev[ev.length - 1];
  if (last && !last.ok) for (let i = ev.length - 1; i >= 0 && !ev[i].ok && ev[i].sig === last.sig; i -= 1) streak += 1;
  const ids = new Map(); const series = fails.slice(-12).map((e) => { if (!ids.has(e.sig)) ids.set(e.sig, ids.size + 1); return ids.get(e.sig); });
  const gv = body?.metadata?.goodview ?? {}; const acc = gv.acceptance ?? body?.metadata?.acceptance;
  const stagnation = streak >= 3 ? { detected: true, streak, signal: `[好视图·停滞破局] 同一错误已连续出现 ${streak} 次，停止重复修改，先换假设或独立核验调用入口` } : { detected: false, streak, signal: '' };
  let hub = null;
  if (goodViewHub && (series.length >= 6 || (acc && Array.isArray(acc.universe)) || gv.boundary)) {
    try {
      const situation = {}; if (series.length >= 6) situation.series = series; if (acc && Array.isArray(acc.universe)) situation.negativeSpace = { universe: acc.universe, present: acc.present ?? [] };
      hub = goodViewHub.evaluateSituation({ boundary: gv.boundary ?? null, state: gv.state ?? {}, situation, observedAtMs: gv.observedAtMs, nowMs: now });
    } catch (e) { hub = gv.boundary ? { ok: false, error: 'BOUNDARY_FAILED', detail: String(e?.message ?? e).slice(0, 160), vetoedByBoundary: true } : null; } // 有 boundary 时 hub 自身抛异常 = 边界失败，必须阻断，不能退化成 null 放行停滞指令
  }
  if (hub && (hub.ok === false || hub.error === 'BOUNDARY_FAILED')) return NONE(sk, { triggered: false, directive: '', ops: [], vetoedByBoundary: true, boundaryFailed: true, error: hub.error || 'BOUNDARY_FAILED', hub }); // 边界失败：即便独立停滞命中也不生成指令
  const sigs = hub?.actionSignals ?? [];
  if (hub?.vetoedByBoundary) return { triggered: true, directive: String(sigs[0]?.injectPrompt ?? '').slice(0, 300), ops: sigs.map((x) => x.op), vetoedByBoundary: true, stagnation, cooledDown: false, sessionKey: sk, blockedOps: hub.blockedOps ?? [] };
  const problemKey = stagnation.detected ? `stag:${last.sig}` : sigs.length ? `gv:${sigs.map((x) => x.op).join(',')}:${[...ids.keys()].join('|')}` : '';
  if (!problemKey) { if (commit) sessions.delete(sk); return NONE(sk); } // 问题消失 = 退火复位（只读评估 commit:false 绝不改 sessions）
  if (liveRec(sk, problemKey, now).injected >= MAX_INJECT) return NONE(sk, { stagnation, cooledDown: true });
  if (commit) commitGatewayGoodViewInjection({ sessionKey: sk, key: problemKey });
  const directive = (stagnation.detected ? stagnation.signal : String(sigs[0]?.injectPrompt ?? '')).slice(0, 300);
  return { triggered: Boolean(directive), directive, ops: sigs.map((x) => x.op), vetoedByBoundary: false, stagnation, cooledDown: false, sessionKey: sk, commitKey: problemKey };
}

const liveRec = (sk, key, now) => { const st = sessions.get(sk); return st && st.key === key && now - st.lastAt <= COOL_MS ? st : { key, injected: 0, lastAt: now }; };
/** 指令真正注入上游请求后才调用：消耗一次冷却额度（评估 commit:false 不记账）。 */
export function commitGatewayGoodViewInjection({ sessionKey, key } = {}) {
  const sk = String(sessionKey || '').slice(0, 120); const k = String(key || ''); if (!sk || !k) return false;
  const now = Date.now(); const rec = liveRec(sk, k, now); sessions.set(sk, { ...rec, injected: rec.injected + 1, lastAt: now });
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  return true;
}

/** 会话键只取独立会话标识；无标识匿名请求每次独立临时键，绝不共享 default。 */
export function resolveGatewaySessionKey(req, body) {
  for (const v of [req?.headers?.['x-session-id'], body?.metadata?.sessionId, body?.metadata?.session_id, body?.session_id, body?.conversation_id]) if (typeof v === 'string' || typeof v === 'number') { const t = String(v).trim(); if (t) return t.slice(0, 120); }
  return `anon:${randomUUID()}`;
}
