// cage-app/l2_gateway_bridge.mjs — 聊天路径 L2 桥：按请求文本动态派生候选链 + 把 planTurn 裁决变成非空执行策略（零外部依赖 · <=75 行；工具只读观测）
import fs from 'node:fs';
import path from 'node:path';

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
