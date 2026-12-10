// cage-app/feature_catalog.mjs — 全仓功能目录（零依赖、纯内存常量）：左侧竖列树的唯一数据源
// 每项 { id, group, label, desc, tier:'easy'|'normal'|'hard', method, path, sampleBody?, view? }
// view 只在“有专属主区”的项出现（chat / layers / waterfall / vault），其余项一律走单一功能透明面板。
export const FEATURE_GROUPS = [
  { id: 'g1', label: '💬 日常办事与统御' },
  { id: 'g2', label: '📦 仓库储存与分类搜索' },
  { id: 'g3', label: '🛡️ 规则、拦截与实时监控' },
  { id: 'g4', label: '🧭 四大控制平面' },
  { id: 'g5', label: '🔬 底层世界模型与 76 核器官' },
];

const f = (id, group, tier, label, desc, method, path, extra = {}) => ({ id, group, label, desc, tier, method, path, ...extra });

const G1 = [
  f('chat', 'g1', 'easy', '统御官实时对话', '直接说需求，先给结论，点 L0–L3 逐层展开因果与原文。', 'POST', '/api/governor/reply', { view: 'chat', sampleBody: { text: '现在项目整体状态怎么样', level: 'L0' } }),
  f('layers', 'g1', 'easy', '全项目 5 层总览', '5 层红黄绿灯与待处理事项，点开某层看子模块。', 'GET', '/api/governor/tree', { view: 'layers' }),
  f('waterfall', 'g1', 'easy', '毫秒瀑布流', '最近一次统御官回复里每一步的耗时、状态与原文。', 'GET', '/api/governor/tree', { view: 'waterfall' }),
  f('retreat', 'g1', 'easy', '我的退路与撤回', '看现在有哪些操作可以撤回。', 'GET', '/api/cockpit/overview'),
  f('omni-run', 'g1', 'easy', '全流程一次跑通 /api/omni-run', '一句话触发完整流程，结果逐步展开。', 'POST', '/api/omni-run', { sampleBody: { text: '检查当前项目健康度' } }),
  f('handoff', 'g1', 'normal', '任务交接 /api/handoff', '新接手者 1 秒看懂的交接包（禁忌/规则/经验/黑板）。', 'GET', '/api/handoff'),
  f('active-probe', 'g1', 'normal', '主动谦卑试探 /api/cockpit/active-probe', '系统先试探自己哪里没把握，再请你确认。', 'POST', '/api/cockpit/active-probe', { sampleBody: { text: '帮我重构登录模块' } }),
  f('exploration-gene', 'g1', 'normal', '🧬 探索基因与三态人格（EXPLORE/REPAIR/COMPLETE）(/api/exploration/grow)', '按好视图状态切换修复/探索/收口，世界有空缺时不提前收口；行为库覆盖不了就要求自生长新器官。', 'POST', '/api/exploration/grow', { sampleBody: { q: 0, gaps: ['view:runtime'], D: 0.4, candidates: [{ id: 'runtime_probe', cover: ['view:runtime'], delta: 0.1 }], triedIds: [] } }),
  f('behavior-compose', 'g1', 'normal', '🌱 通用行为编排与自生长（吃饭/菜谱/开方/任意行为）(/api/behavior/compose)', '说出任意现实行为，自动招募全仓积木真实执行；遇到空缺就长出新技能积木，下次直接复用。', 'POST', '/api/behavior/compose', { sampleBody: { behavior: '厨师设计一道新菜谱', requiredCapabilities: [], context: {} } }),
  f('emerge-dimension', 'g1', 'hard', '🌌 好视图维度涌现与强制思维门禁 (/api/world/emerge-dimension)', '两张不可换算的好视图反复碰撞留下不可化约残差，堆叠到临界就长出新轴 A⊗B；出手前必须先交思维推演，缺项拦下。', 'POST', '/api/world/emerge-dimension', { sampleBody: { axisA: '并发度', axisB: '锁粒度', observations: [{ residual: 0.4 }, { residual: 0.5 }, { residual: 0.6 }], criticalStack: 3, proposedName: '争用热区', thoughtFrame: { viewStack: ['并发度', '锁粒度'], irreducibleTension: '并发高时粗锁拖慢、细锁增加开销，两轴无汇率', candidateNewAxis: '争用热区', whyNotJustTool: '单跑压测看不出两轴交叉处的残差' } } }),
  f('goodview-ops', 'g1', 'hard', '🧮 8 大好视图算子 + 边界定位 (/api/world/goodview-ops)', '拉普拉斯升维/周期震荡/AGM 世界耦合等 8 算子与四区边界定位，机会主义按需唤醒，产出可直接注入 AI 的动作信号。', 'POST', '/api/world/goodview-ops', { sampleBody: { boundary: { id: 'demo', validRanges: { D: [0, 1] } }, state: { D: 0.5 }, situation: { series: [0.01, 0.99, 0.02, 1.01, 0, 0.98] } } }),
  f('user-persona', 'g1', 'normal', '🧑 本地用户画像 (/api/user/persona)', '从你的原话抽口癖/爱好/沟通风格，双层熟悉度与时间衰减回忆，只存本机，可一键清空。', 'GET', '/api/user/persona'),
  f('cartridge-crystallize', 'g2', 'normal', '💎 产出结晶卡带 (/api/cartridge/crystallize)', '把任意产出结晶成可迁移的专家好视图卡带，带向上抽象链接。', 'POST', '/api/cartridge/crystallize', { sampleBody: { title: '修复前先复现', output: '1. 先读日志取证\n2. 必须先写失败测试再改代码，否则无法验证\n3. 跑测试看真实输出' } }),
  f('conduit-route', 'g2', 'normal', '⚡ 内部神经电流路由（最小动作传导记忆）(/api/conduit/route)', '按态势与历史成败，算出该先导通哪个项目部件/最小动作；执行后用 /api/conduit/feedback 回写成败。', 'POST', '/api/conduit/route', { sampleBody: { situation: '测试失败', candidates: ['read_log', 'rerun_test'] } }),
  f('conduit-status', 'g2', 'normal', '🔌 神经传导网状态 (/api/conduit/status)', '活跃突触数、最强兴奋通路 Top5、抑制通路与已存 routing_conduit 数。', 'GET', '/api/conduit/status'),
  f('cartridge-list', 'g2', 'normal', '💎 卡带库 /api/cartridge/list', '已结晶的专家好视图卡带清单。', 'GET', '/api/cartridge/list'),
  f('cartridge-boost', 'g2', 'normal', '🚀 低智 AI 开智挂载包 /api/cartridge/boost-prompt', '按任务挑卡带，拼成弱模型可直接照做的提示。', 'GET', '/api/cartridge/boost-prompt?goal=修复'),
  f('experience-challenge', 'g2', 'normal', '🔪 经验 3 刀质疑 (/api/experience/challenge)', '语境刀/反例刀/证据刀质疑一条经验，判 VALID/STALE_CONTEXT_SUSPECT/DISPUTED/DEPRECATED。', 'POST', '/api/experience/challenge', { sampleBody: { experience: { id: 'exp1', claim: '先备份再部署', context: { env: 'prod' }, confirmations: 3, failures: 0 }, currentContext: { env: 'prod' } } }),
  f('experience-challenges', 'g2', 'normal', '🔪 质疑记录 /api/experience/challenges', '历史质疑结论与各结论计数。', 'GET', '/api/experience/challenges'),
  f('behavior-skills', 'g1', 'normal', '🧱 全仓积木与自生长技能库 (/api/behavior/skills)', '内置 9 块标准积木、已自生长的技能和 core 模块零孤岛统计。', 'GET', '/api/behavior/skills'),
  f('views', 'g1', 'normal', '多角度冲突体检 /api/cockpit/views', '从多个视角检查目标之间有没有冲突。', 'GET', '/api/cockpit/views'),
  f('radar-probe', 'g1', 'normal', 'AI 5 维能力雷达 /api/radar/probe', '探测当前模型在 5 个维度上的真实能力。', 'POST', '/api/radar/probe', { sampleBody: {} }),
  f('plan-dag', 'g1', 'normal', '计划图 /api/plan-dag', '把任务拆成有依赖关系的计划图。', 'POST', '/api/plan-dag', { sampleBody: { goal: '上线新功能' } }),
  f('cockpit-overview', 'g1', 'normal', '驾驶舱总览 /api/cockpit/overview', '实时驾驶舱整体概览。', 'GET', '/api/cockpit/overview'),
  f('agents', 'g1', 'normal', '已有智能体一览 /api/agents', '列出所有可用的智能体。', 'GET', '/api/agents'),
  f('projects', 'g1', 'easy', '📁 项目目录识别与数据隔离 (/api/projects)', '选择项目目录，自动识别语言/框架并推断构建与测试命令；每个项目的配置、任务历史、笔记按目录物理隔离。', 'GET', '/api/projects'),
  f('tasks', 'g1', 'easy', '⏯️ 任务闭环控制（暂停/恢复/终止）(/api/tasks)', '任务独立于 HTTP 请求运行：queued→running↔paused→completed|aborted|failed，可暂停、继续、终止。', 'GET', '/api/tasks'),
  f('task-split', 'g1', 'normal', '✂️ 任务流拆分与重组 (/api/tasks/split)', '把大任务拆成带依赖与检查点的原子步骤 DAG，可重排/删改/插入，并只重跑被改动的下游（/api/tasks/recompose）。', 'POST', '/api/tasks/split', { sampleBody: { title: '验证项目', goal: '跑通测试', stack: { language: 'Node.js', markers: ['package.json'] } } }),
  f('security-audit', 'g1', 'normal', '🛡️ 项目安全边界体检 (/api/projects/security-audit)', '检查构建/测试命令是否过白名单、有无敏感文件，给出最小权限建议与 A/B/C 评级。', 'POST', '/api/projects/security-audit', { sampleBody: { stack: { language: 'Node.js' }, config: { testCommand: 'npm test' } } }),
];

const G2 = [
  f('vault', 'g2', 'easy', '统一仓库分类搜索（经验/教训/规则/作弊单/已保存/备份/原话）', '一个面板浏览并筛选全仓所有储存，支持分类标签与关键字实时搜索。', 'GET', '/api/status', { view: 'vault' }),
  f('artifacts', 'g2', 'easy', '已保存工作台与档案 /api/artifacts', '所有已保存的布局与档案。', 'GET', '/api/artifacts'),
  f('exp-tree', 'g2', 'easy', '经验树 /api/exp-tree', '经验按场景组成的树，可加 ?q= 检索。', 'GET', '/api/exp-tree'),
  f('backups', 'g2', 'easy', '备份列表 /api/backups', '定时备份清单与最近一次备份状态（需管理授权）。', 'GET', '/api/backups'),
  f('playbook', 'g2', 'normal', '活作弊单账本 /api/playbook', '诱人错路 → 分叉点 → 正解动作的账本。', 'GET', '/api/playbook'),
  f('shape-search', 'g2', 'normal', '🔎 全项目好视图形状查找 (/api/search/shape)', '按特征形状搜全仓同类坑或同构模块（sub 子形状包含 / eq 等价）。', 'POST', '/api/search/shape', { sampleBody: { queryFeatures: ['full_file_read', 'jsonl_unindexed'], mode: 'sub', minScore: 0.5, limit: 10 } }),
  f('commonsense', 'g2', 'normal', '🧭 常识框与话外之意提炼 (/api/commonsense/infer)', '多个独立好视图重叠，提炼你没明说的话外之意，并过上升思维门禁。', 'POST', '/api/commonsense/infer', { sampleBody: { utterance: '界面又乱了，整理一下', proposal: {} } }),
  f('quotes', 'g2', 'normal', '原话检索 /api/quotes/search', '按关键词精确查你历史上说过的原话（#编号）。', 'GET', '/api/quotes/search?q=规则'),
];

const G3 = [
  f('kill-switch', 'g3', 'easy', '🛑 全局紧急急停开关 (/api/security/kill-switch)', '一键拍下急停：中止全部运行中任务，并让所有写/执行/转发请求返回 503，重启不丢失；可随时解除。', 'POST', '/api/security/kill-switch', { sampleBody: { engaged: false, reason: 'manual_resume' } }),
  f('audit-verify', 'g3', 'normal', '⛓️ 不可篡改审计链验真 (/api/security/audit/verify)', '现场重算 SHA-256 哈希链，任何一行被删改都会精准报出位置。', 'GET', '/api/security/audit/verify'),
  f('approvals', 'g3', 'normal', '🔐 高危动作人工审批台 (/api/security/approvals)', '高危动作先开票据，人工批准或拒绝，全程写入审计链。', 'GET', '/api/security/approvals'),
  f('traces', 'g3', 'normal', '实时请求 Diff 与追踪 /api/traces', '每次请求被笼子改写前后的差异与追踪。', 'GET', '/api/traces'),
  f('plugins', 'g3', 'normal', '插件开关 /api/plugins', '查看全部插件及其开关状态。', 'GET', '/api/plugins'),
  f('rules', 'g3', 'normal', '定制规则 /api/rules', '新增或开关定制拦截规则（POST）。', 'POST', '/api/rules'),
  f('allowed-models', 'g3', 'normal', '允许模型与白名单 /api/allowed-models', '允许使用的模型与上游白名单。', 'GET', '/api/allowed-models'),
  f('metrics', 'g3', 'normal', '实时运行监控 /api/metrics', '网关运行指标。', 'GET', '/api/metrics'),
  f('mcp-tools', 'g3', 'normal', 'MCP 工具清单 /api/mcp/tools', '查询已注册外部 MCP 工具（POST 传 serverId）。', 'POST', '/api/mcp/tools'),
  f('host-tools', 'g3', 'normal', '本机工具能力 /api/world/host-tools', '一键检测本机可用命令行工具。', 'GET', '/api/world/host-tools'),
];

const G4 = [
  f('policy', 'g4', 'hard', '策略平面 /api/policy', '权限、配额、审计策略总览。', 'GET', '/api/policy'),
  f('eval-cases', 'g4', 'hard', '评测样本与打分 /api/eval/cases', '评测平面的样本与得分。', 'GET', '/api/eval/cases'),
  f('state-snapshot', 'g4', 'hard', '状态三本账快照 /api/state/snapshot', '状态平面三本账的当前快照。', 'GET', '/api/state/snapshot'),
  f('state-align', 'g4', 'hard', '三本账对齐检查 /api/state/align', '检查三本账彼此是否一致。', 'GET', '/api/state/align'),
  f('self-manifest', 'g4', 'normal', '🧬 全仓自描述部件清单 (/api/self/manifest)', '扫描 core/cage-app/tools 的部件、导出与可独立复用性。', 'GET', '/api/self/manifest'),
  f('agent-runs', 'g4', 'hard', '多步编排记录 /api/agent/runs', '智能体平面的历史编排运行记录。', 'GET', '/api/agent/runs'),
];

// [path 尾段, 档位, 人话名, 说明]
const WORLD = [
  ['health', 'normal', '世界健康度', '实时架构体检：反向依赖、孤儿、假接入。'],
  ['atlas', 'normal', '世界总貌（多世界联邦）', '多世界模型联邦只读摘要。'],
  ['beliefs', 'hard', '信念库', '双时态 ATMS 信念库只读视图。'],
  ['compass', 'normal', '五维定位罗盘', '五维定位与 What-If 推演。'],
  ['manifold', 'hard', '认知纤维丛', '6 维认知纤维丛与跨维联络自检。'],
  ['conduit-net', 'hard', '立体神经传导网', '传导网只读摘要与多层粗粒化。'],
  ['field-bridge', 'hard', '场态→链态桥', '压缩映射、拓扑、物理世界等只读演示。'],
  ['lean-meta', 'hard', '心智压舱', '元状态、溯因与 sorry 洞。'],
  ['logic', 'hard', '逻辑再描述', '把链条归纳成规则并定位状态。'],
  ['creative', 'hard', '创造桥', '破固着、跨界招募、4 道硬闸样例。'],
  ['del', 'hard', '多主体 DEL', '信息差与越界自检样例。'],
  ['repo-map', 'normal', '仓库结构地图', '跨文件 import 依赖图与导出签名。'],
  ['calibration', 'normal', '自认知校准', '嘴吹置信度与有据置信度对照。'],
  ['refinery', 'normal', '外部数据炼油厂', '炼油厂只读摘要。'],
  ['lossless-lessons', 'normal', '无损经验结构', '无损经验仓只读摘要。'],
  ['cognitive-flywheel', 'hard', '认知升维飞轮', '抽象飞轮只读摘要。'],
  ['self-evolution', 'hard', '自迭代垫脚石档案', '自我进化档案只读摘要。'],
  ['vsm', 'hard', 'VSM 五通道', '5 通道双向纵流自检。'],
  ['microkernel', 'hard', '微内核黑板', '机会主义调度演示与 5 流走势。'],
  ['effect-bus', 'hard', '效应总线', '统一类型效应总线自检。'],
  ['shifts', 'hard', '并行班次板', '多节点并行班次板摘要。'],
  ['umwelt-plan', 'hard', '规划层·找办法', '基于世界图谱的规划。'],
  ['entrenchment', 'hard', '外部信念固化', '抗骂防滑跪的持久权重。'],
  ['niche', 'hard', '认知生态位', '焦点窗活跃避坑项与健康度。'],
  ['modes', 'normal', '世界模式叠加', '多 Mode 正交叠加。'],
  ['zoom', 'normal', '5 级变焦视图', '从全局到细节的 5 级视图。'],
  ['projection', 'normal', 'Easy/Hard 投影', '声明式投影的真实体检结果。'],
  ['worked-examples', 'normal', '弱模型可抄例', '3 行可抄的避坑范例。'],
  ['engineer', 'normal', '工程师个体快照', '自我模型、工作记忆与下一个空闲探索提案。'],
  ['stripper', 'normal', '纯算力剥皮核', '6 个算子与示例分流。'],
  ['scene-self', 'normal', '场景世界自我观察', '悬空毯口、无证据节点、视点覆盖率。'],
  ['flows', 'normal', '三流闭环', 'ECAN / OpenUSD / SOAR 契约与演示。'],
  ['compile-view', 'normal', '读时视图编译', '四元组五维 Pareto 编译。'],
  ['translate', 'normal', '认知水位翻译', 'L0..L3 水位翻译。'],
  ['self-diagnosis', 'hard', '自诊断', '读决策与死信账做诊断。'],
  ['global-map', 'normal', '全局地图', 'C4 系统上下文与工具形态发现。'],
  ['governor-brief', 'hard', '门卫简报', '四圈快照防漏汇报。'],
  ['hub-state', 'normal', '认知调度中枢', '神经电流、偏差与 3T 仲裁自检。'],
  ['cage-morph', 'hard', '可变形笼子', '按信号计算当前笼子形态。'],
  ['self-loop', 'hard', '自我循环', '测试员与执行者双角色自转状态。'],
  ['alignment-check', 'normal', '指令对齐检查', '反查指令的前提错误与爆炸半径。'],
  ['tool-telemetry', 'hard', '工具遥测', '工具调用频次、失败率、耗时。'],
  ['mental-sim', 'hard', '心理模拟', '路径反事实预演。'],
  ['mouth-prompt', 'normal', '嘴巴提示词预览', '聪明嘴巴建议提示词。'],
  ['conclusion-provenance', 'normal', '结论来源追溯', '按结论文本反查依据原话。'],
  ['closure-ledger', 'hard', '未闭环账本', '防转移注意力的未闭环权重账本。'],
  ['upload-status', 'hard', '上传状态', '用户数据上传配置与回执。'],
  ['idle-status', 'normal', '空闲自代谢', '空闲 worker 契约与实时状态。'],
];
const G5 = WORLD.filter(([k]) => k !== 'host-tools').map(([k, tier, label, desc]) => f(`world-${k}`, 'g5', tier, `${label} /api/world/${k}`, desc, 'GET', `/api/world/${k}`));

/** 返回整棵功能树（每次新对象，调用方随便改不影响常量） */
export function getFullFeatureTree() {
  const items = [...G1, ...G2, ...G3, ...G4, ...G5].map((x) => ({ ...x }));
  const tiers = { easy: 0, normal: 0, hard: 0 };
  for (const it of items) tiers[it.tier] += 1;
  return {
    ok: true,
    groups: FEATURE_GROUPS.map((g) => ({ ...g, count: items.filter((i) => i.group === g.id).length })),
    items,
    counts: { total: items.length, byTier: tiers, worldOrgans: items.filter((i) => i.path.startsWith('/api/world/')).length },
  };
}
