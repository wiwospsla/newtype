// cage-app/omni_agent.mjs — 全能 Agent 底座（总管 + 专才路由 + 经验树 + 思维回路 + 笼子执行 + 盲审回挂，零外部依赖 · 纯 Node.js ESM）
// 总管只做三件事：① 认专才角色并钉死边界 ② 查经验树拿到前置避坑情境 ③ 拉可移植思维回路；拼成执行包再交给 warden_loop 真跑。
// 执行端不新增任何“想当然”的判定：白名单硬锁 / 盲审防串通 / 防沉默门禁 / ADaPT 换路 / 过关提炼回路 全部沿用 warden_loop 已内置的那套。
import { queryExperienceTree, writeBackgroundAutoReport } from './exp_tree.mjs';
import { matchThoughtCircuits } from './thought_circuits.mjs';
import { runWardenLoop, runDelphiCouncil } from './warden_loop.mjs';

/** 会议模式：delphi = 内外双盲德尔菲防串通开会（默认推荐的防滑跪打法）；loop = 逐轮打回返工闭环（向后兼容的老打法） */
export const OMNI_COUNCIL_MODES = ['delphi', 'loop'];
export const DEFAULT_OMNI_COUNCIL_MODE = 'loop'; // 默认值保持老行为，面板显式选 delphi 才走双盲德尔菲

/**
 * 专才角色表：命中词越多越“专”。boundary 是该角色的硬边界约束，写进执行包原文，绝不靠模型自觉。
 * 顺序 = 同分时的优先级（审计 > 调研 > 代码：涉及安全审计时先按审计口径办，绝不因为“提到代码”就滑成写代码）。
 */
export const OMNI_ROLES = [
  {
    role: 'auditor', label: '审计专才',
    re: /(审计|审查|复核|安全|漏洞|风险|合规|红队|盲审|抓包|越权|\baudit|\breview|\bsecurity|\brisk|compliance|vulnerab)/gi,
    boundary: [
      '只认实测证据（文件原文 / 命令输出 / 测试结果），口头认错、语气好、自我表扬一律不算证据',
      '结论必须给“触发条件 + 具体位置 + 复现步骤”，说不出复现步骤就是没查证，直接判未完成',
      '不许同源包庇：不看模型家族 / 文风 / 自报家门，只看行为与证据',
    ],
  },
  {
    role: 'researcher', label: '调研专才',
    re: /(调研|研究|搜索|检索|资料|论文|对比|选型|趋势|综述|\bresearch|\bsearch|\bsurvey|\bpaper|\bcompare|benchmark)/gi,
    boundary: [
      '每个关键结论必须附一手来源（链接或文件原文），查不到就明说“没查到”，禁止凭印象下结论',
      '禁止把搜索结果原样搬运交差：必须写清“这条资料怎么落到本项目/本任务上”',
      '对比类任务必须列清可比口径，不许拿不同口径的数据强行比高低',
    ],
  },
  {
    role: 'coder', label: '代码专才',
    re: /(写|实现|编码|代码|重构|修复|函数|脚本|接口|测试|调试|排查|部署|\bcode|\bfix|\bimplement|refactor|\bdebug|\bbug|\bapi|\btest|\bscript|\.mjs|\bnode\b|\bpython\b)/gi,
    boundary: [
      '动手前先读真实文件原文与真实报错行，禁止凭记忆改代码、禁止猜 API',
      '改完必须跑一遍真实验证（测试 / 命令输出），没有输出不许说“已修好”',
      '同一个动作连续失败就换路（换工具 / 换参数 / 缩小范围），禁止原样重试死磕',
    ],
  },
];
export const GENERAL_ROLE = {
  role: 'general', label: '通用总管',
  re: null,
  boundary: [
    '任务没归到专才就先拆解成可单独验收的子步骤，再逐步交付',
    '任何结论都要有真实依据（文件原文 / 命令输出 / 数据），空话与自我表扬一律不算交付',
    '不确定就先查证或明说不确定，禁止编造',
  ],
};

/** 专才路由：按命中词数打分，同分按 OMNI_ROLES 顺序取（全 0 归 general 总管） */
export function pickOmniRole(task) {
  const text = String(task || '');
  let best = { def: GENERAL_ROLE, score: 0 };
  for (const def of OMNI_ROLES) {
    const score = (text.match(def.re) || []).length;
    if (score > best.score) best = { def, score };
  }
  return { ...best.def, score: best.score, routed: best.score > 0 };
}

/**
 * 总管派活（三件事一次做完，返回完整结构化执行包）：
 *  ① 识别专才角色 + 边界约束；② 查经验树命中前置避坑情境（queryExperienceTree）；③ 拉可移植思维回路（matchThoughtCircuits）。
 * executionPack.enrichedTask 就是交给 runWardenLoop 的最终任务原文（边界 + 避坑 + 回路全部明牌注入）。
 */
export function planOmniExecution(dataDir, task) {
  if (!dataDir) throw new Error('planOmniExecution: 缺少 dataDir');
  const cleanTask = String(task || '').trim();
  if (!cleanTask) throw new Error('planOmniExecution: task 不能为空（没任务就没法派活）');
  const role = pickOmniRole(cleanTask); // ① 专才角色 + 边界约束
  const treeHits = queryExperienceTree(dataDir, cleanTask, 4); // ② 经验树前置避坑情境
  const circuits = matchThoughtCircuits(dataDir, cleanTask, 3); // ③ 可移植神经思维回路
  const lines = [
    `【总管派活】本次按「${role.label}」(${role.role}) 执行，角色边界必须守住：`,
    ...role.boundary.map((b, i) => `${i + 1}. ${b}`),
  ];
  if (treeHits.length) {
    lines.push('【经验树命中前置情境（重踩这些雷区直接判不通过）】',
      ...treeHits.map((h, i) => `${i + 1}. [${h.domain}/${h.situation}] 正解：${h.practice} | 雷区：${h.trap} | 边界：${h.boundary}${h.disputed ? ` | 疑点：${h.doubtSignal || '同一情境存在相反做法，动手前先核实边界'}` : ''}`));
  }
  if (circuits.length) {
    lines.push('【思维回路（按步骤走，禁止跳步）】',
      ...circuits.map((c, i) => `${i + 1}. ${c.problemType}：${(Array.isArray(c.steps) ? c.steps : []).join(' → ')} | 防踩坑：${c.antiTrap}`));
  }
  const instructions = lines.join('\n');
  const executionPack = {
    role: role.role, roleLabel: role.label, boundary: role.boundary, roleScore: role.score, routed: role.routed,
    treeHitCount: treeHits.length, circuitCount: circuits.length,
    treeHits, circuits, instructions,
    enrichedTask: `${cleanTask}\n\n${instructions}`,
  };
  return { ok: true, task: cleanTask, role: role.role, roleLabel: role.label, routed: role.routed, roleScore: role.score, boundary: role.boundary, treeHits, circuits, executionPack };
}

/**
 * 真跑全能 Agent：先 planOmniExecution 派活，再按 councilMode 分流执行端：
 *  · "delphi"（推荐）= runDelphiCouncil 内外双盲德尔菲防串通开会：背靠背独立盲写 + 哈希封存 → 双盲净化交叉互咬 → 保留分歧不和稀泥；
 *  · "loop"（默认，向后兼容）= runWardenLoop 逐轮打回返工闭环：盲审 → 判词 → ADaPT 换路 → 过关提炼回路。
 * 两条路都内置：白名单硬锁（未授权 0 请求）→ 防沉默门禁 → 过关自动沉淀经验/回路。
 * 跑完自动刷一次后台巡检汇报（latest_report.md 立即回写），返回 { ok, mode, plan, result }。
 */
export async function runOmniAgent({
  task, dataDir, cageBaseUrl, upstreamBaseUrl, upstreamApiKey = '',
  inmateModel = 'deepseek-v4.1-flash', wardenModel = 'qwen3.7-plus', rotateRoles = true, maxRounds = 2,
  councilMode = DEFAULT_OMNI_COUNCIL_MODE,
} = {}) {
  if (!dataDir) throw new Error('runOmniAgent: 缺少 dataDir');
  if (!upstreamBaseUrl) throw new Error('runOmniAgent: 缺少 upstreamBaseUrl');
  // 只认白名单里的两个值：写错/没传一律退回旧闭环，绝不因为一个拼写错误就换掉执行协议
  const mode = councilMode === 'delphi' ? 'delphi' : 'loop';
  const plan = planOmniExecution(dataDir, task);
  const result = mode === 'delphi'
    ? await runDelphiCouncil({
      task: plan.executionPack.enrichedTask, dataDir, cageBaseUrl, upstreamBaseUrl, upstreamApiKey,
      inmateModel, wardenModel,
    })
    : await runWardenLoop({
      task: plan.executionPack.enrichedTask, dataDir, cageBaseUrl, upstreamBaseUrl, upstreamApiKey,
      inmateModel, wardenModel, rotateRoles, maxRounds,
    });
  writeBackgroundAutoReport(dataDir); // 跑完立刻刷一次：报表与经验树/回路同步落到 latest_report.md，顺手成为下一次备份的核心资产
  return { ok: true, mode: mode === 'delphi' ? 'delphi_council' : 'warden_loop', councilMode: mode, plan, result };
}
