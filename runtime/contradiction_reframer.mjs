// runtime/contradiction_reframer.mjs - Reframing open contradictions (A⊥B) via out-of-frame shifts.
// Grounded in TRIZ Contradiction Separation (time / space / condition / system-level)
// + Koestler Bisociation + Cybernetic Orthogonal Channel Separation.
// Converts stuck "either A or B" deadlocks into concrete, falsifiable, immediately testable engineering moves
// tied directly to NewType v3's REAL open contradictions & live runtime modules (zero fantasy abstractions).
// Zero external dependencies; strict <= 180L, <= 140 cols, no raw newline split, no empty catch.

const SEPARATION_OPERATORS = Object.freeze([
  { id: 'time', label: '时间分离', q: '能不能让 A 和 B 不在同一时刻争抢？' },
  { id: 'space', label: '空间/层分离', q: '能不能把 A 放底层/默认态，把 B 放外层/显式态？' },
  { id: 'condition', label: '条件分离', q: '能不能按输入状态/作用域决定走 A 还是走 B？' },
  { id: 'super_system', label: '升维改判据', q: '是不是原来的指标本身定错了，换个新不变量 A 与 B 同时成立？' },
]);

const KNOWN_REFRAMES = Object.freeze({
  HISTORIC_FILE_CAP_VS_LIVE_MODULES: {
    axis: ['老测试硬上限(<=58/<=61)', '真实可达生产模块数(78)'],
    hiddenPremise: '把“所有生产代码文件总数”当成了“架构有没有变乱/变膨胀”的唯一尺子。',
    separation: 'super_system',
    shift: '从“数文件个数”升维成“数单模块复杂度 + 不可达死代码 + 越界依赖数”。',
    concreteMove: '不删功能、不硬压文件，改为校验：deadFiles=0、>300L=0、>140列=0、fanOut>8=仅存留名单并递减。',
    actionableNow: true,
    verifyRef: 'node gates/arch_fitness.mjs && node gates/institution_gate.mjs',
  },
  L4_SEAM_SELFTEST_VS_REAL_HOST_SEAM: {
    axis: ['进程内自检(/api/plugins/seam-check)', '宿主级独立子进程可替换证明'],
    hiddenPremise: '默认“要证明 L4 就必须改造整个宿主主循环”，于是卡死不敢动。',
    separation: 'space',
    shift: '把“插件实现”剥离成独立磁盘 .mjs 模块，由子进程按环境变量动态加载 v1/v2 并测回滚。',
    concreteMove: '用两份最小独立插件文件 + node 子进程证明：零改核代码，切换 PLUGIN_IMPL 即改变 /api/brief 行为且可回滚。',
    actionableNow: true,
    verifyRef: 'tests/plugin_runner.test.mjs + runtime/plugin_runner.mjs',
  },
  DEMO_YELLOW_DEBT_HONEST_OPEN: {
    axis: ['诚实保留未完成项(0.3 YELLOW)', '想要界面清爽别天天挂黄灯'],
    hiddenPremise: '以为“黄灯未完”和“清爽推进”必须在同一层互相覆盖。',
    separation: 'condition',
    shift: '按“当前可做 / 阻塞待条件”分流：缺外部密钥/人拍板的泊车到 parked，不再天天占主屏报警。',
    concreteMove: '先立刻把可本机闭环的那一半做完并附证据核销；真缺外部条件的显式标 BLOCKED_ON_EXTERNAL 并给唤醒条件。',
    actionableNow: true,
    verifyRef: 'GET /api/attention/stack?projectId=demo',
  },
  SINGLE_POINT_BENCHMARK_VS_SYSTEM_INTEGRATION: {
    axis: ['单点测试单能跑通', '真实任务里几十个部件按顺序咬合不炸'],
    hiddenPremise: '把“每个模块单独绿灯”当成“整条流水线咬合成功”。',
    separation: 'super_system',
    shift: '把验收单位从“单个模块/文件”换成“一条端到端真实事件链 + 回滚演练”。',
    concreteMove: '维持 stigmergy_live_flow 这类“进门→拦截→改写→观察→回执”闭环测试，每新增一个部件必挂进主链。',
    actionableNow: true,
    verifyRef: 'tests/stigmergy_live_flow.test.mjs',
  },
  EDGE_SHORTCUT_VS_VOLUMETRIC_CLOSURE: {
    axis: ['快速交付单点', '完整证据不动点与零未决剩余 r'],
    hiddenPremise: '把“快”理解成“跳过独立核验直接报完成”。',
    separation: 'time',
    shift: '先做“可验证最小闭环”立即交付，同时把剩余未验证项 r 写入账本挂后台/下轮验证。',
    concreteMove: '交付分两栏：本轮实证已闭环（带命令退出码/截图）/ 未验证剩余 r（绝不静音吞掉）。',
    actionableNow: true,
    verifyRef: 'GET /api/ego/representation?projectId=demo',
  },
  UNFINISHED_PROMISE_VS_CONTEXT_DRIFT: {
    axis: ['已承诺的长程任务不丢', '有限上下文窗口与新话题切入'],
    hiddenPremise: '靠模型自己的上下文记忆扛长程承诺。',
    separation: 'space',
    shift: '把承诺与欠账搬出对话框，存进独立持久账本（attention_stack + goal），每次只按作用域注入 <=3 条。',
    concreteMove: '每轮自动注入 goal/activeTask/parked debts；完成必须附 evidenceRef，防忘也防长文稀释注意力。',
    actionableNow: true,
    verifyRef: 'GET /api/supervisor/brief?projectId=demo',
  },
  PASS_THROUGH_BYTE_EXACT_VS_ALWAYS_ON_EGO_DIRECTIVE: {
    axis: ['透明代理逐字节原样透传', '默认挂载 Ego 自用指令与经验召回'],
    hiddenPremise: '争论“默认到底开还是关”，忽略了不同调用方的意图本来就不一样。',
    separation: 'condition',
    shift: '按请求头与状态条件分流：无纠偏无上下文严格透传；有纠偏/禁忌/x-nt-ego:1 时才注入（且 taboos<=5）。',
    concreteMove: '已在 adapters/http.mjs 落地并实测通过，M7-06/PROXY-STEER-1/SPINE-2 全部共存。',
    actionableNow: false,
    verifyRef: 'tests/proxy_live_steer_injection.test.mjs',
  },
  CALM_HUMAN_VIEW_VS_AUDIT_RESIDUAL: {
    axis: ['人类界面简洁直观', '二阶审视不漏掉任何未照到的剩余 r'],
    hiddenPremise: '以为简洁就必须删掉底层信息。',
    separation: 'space',
    shift: '默认单屏只露 3 张重点卡，但顶栏常驻一枚“未照到剩余 r：N 项”胶囊，一键切 AI 控制台全量看。',
    concreteMove: '已在 public/index.html 落地双透镜切换，无信息丢失也不刷屏。',
    actionableNow: false,
    verifyRef: 'GET /api/ego/representation?projectId=demo',
  },
});

function inferGenericReframe(code, tensionPair = []) {
  const c = String(code || 'UNKNOWN_CONTRADICTION').trim();
  const [a = '约束 A', b = '约束 B'] = tensionPair;
  return {
    code: c,
    axis: [a, b],
    hiddenPremise: `默认必须在“${a}”和“${b}”之间二选一，在同一时间、同一层、同一指标里硬碰硬。`,
    candidates: SEPARATION_OPERATORS.map((op) => ({
      operator: op.id,
      label: op.label,
      question: op.q,
      hypothesis: op.id === 'time'
        ? `先保住「${a}」最小可用，把「${b}」延后到后台/下拍异步闭合（保留剩余 r）。`
        : op.id === 'space'
          ? `把「${a}」放到核心不变层，把「${b}」拆成外层可插拔/按需展开视图。`
          : op.id === 'condition'
            ? `显式按作用域/请求头/前置证据分流：符合条件 1 走「${a}」，条件 2 走「${b}」。`
            : `检查是否把代理指标当成了真目标：换一个更贴近现实结果的新判据，让「${a}」与「${b}」不再打架。`,
    })),
    actionableNow: true,
    verifyRef: 'pick 1 candidate -> minimal prototype -> independent check',
  };
}

export function reframeContradiction(input) {
  const code = typeof input === 'string' ? input.trim() : String(input?.code || '').trim();
  const tensionPair = Array.isArray(input?.tensionPair) ? input.tensionPair : [];
  const known = KNOWN_REFRAMES[code];
  if (known) {
    return {
      ok: true,
      schema: 'newtype.contradiction_reframe.v1',
      code,
      matchedKnown: true,
      ...known,
      separationLabel: SEPARATION_OPERATORS.find((o) => o.id === known.separation)?.label || known.separation,
      allOperators: SEPARATION_OPERATORS.map((o) => ({ id: o.id, label: o.label })),
    };
  }
  return {
    ok: true,
    schema: 'newtype.contradiction_reframe.v1',
    matchedKnown: false,
    ...inferGenericReframe(code, tensionPair),
  };
}

export function reframeContradictionSet(codes = [], { onlyActionable = false } = {}) {
  const uniq = [...new Set((Array.isArray(codes) ? codes : []).map((c) => (
    typeof c === 'string' ? c.trim() : String(c?.code || '').trim()
  )).filter(Boolean))];
  const items = uniq.map((c) => reframeContradiction(c));
  const filtered = onlyActionable ? items.filter((x) => x.actionableNow !== false) : items;
  return {
    ok: true,
    schema: 'newtype.contradiction_reframe_set.v1',
    total: filtered.length,
    operators: SEPARATION_OPERATORS,
    items: filtered,
    summaryZh: filtered.length
      ? `已对 ${filtered.length} 条矛盾生成跳出框架方案（时间/空间/条件/升维四分离），拒绝在旧框里二选一死磕。`
      : '当前无待重框矛盾。',
  };
}

export function listKnownContradictionCodes() {
  return Object.keys(KNOWN_REFRAMES);
}
