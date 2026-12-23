// runtime/llm_defect_atlas.mjs - Peer-level Formal Structures Atlas for classic LLM failures.
// Connects everyday complaints ("听不懂人话", "判断不准意图", "偷换概念", "假绿/早闭合", "顺手砍旧功能", "不会认错")
// to battle-tested scientific/philosophical structures AND maps each directly onto concrete NewType v3 modules
// and real-time pragmatic intent diagnostics (Rational Speech Act / Gricean speaker-intent separation).
// Zero external dependencies; strict <= 280L, <= 140 cols, no raw newline split, no empty catch.

const ATLAS_ENTRIES = Object.freeze([
  Object.freeze({
    id: 'defect_intent_literalism',
    complaint: '听不懂人话 / 分不清“发牢骚”和“下指令”',
    theory: '理性言语行为（RSA / Grice 语用推理 / 关联理论）',
    mechanism: '把“字面说了什么（Locution）”和“真正想干什么（Illocution）”拆开；先判断话语功能（牢骚/探讨/纠偏/执行），再动手。',
    ntModule: 'runtime/llm_defect_atlas.mjs (diagnosePragmaticIntent) + runtime/plain_translator.mjs',
    status: 'WIRED_HEURISTIC',
    gap: '目前是规则/线索打分，尚未接入真贝叶斯 RSA 后验分布。',
  }),
  Object.freeze({
    id: 'defect_concept_swap',
    complaint: '莫名其妙偷换概念 / 把表层相似当底层一样',
    theory: '概念空间（Gärdenfors）+ 认知地图/网格细胞（Tolman）',
    mechanism: '显式建立质量维度轴（表层⇄底层 / 局部⇄长程 / 策略⇄发散）算距离与盲区，不许低维平面强行合并。',
    ntModule: 'runtime/spatial_ego_field.mjs (/api/ego/field)',
    status: 'WIRED',
    gap: '当前是关键词投影，尚未接神经网络 Embedding / JEPA 隐空间。',
  }),
  Object.freeze({
    id: 'defect_causal_collapse',
    complaint: '说得出漂亮原因，但全是相关凑巧（因果阶梯坍缩）',
    theory: 'Pearl 因果阶梯（关联 → 干预 do(x) → 反事实）',
    mechanism: '区分“同时出现”与“我动手改了 X 才导致 Y”；每次纠偏和修复必须附改动前后独立证据对照。',
    ntModule: 'runtime/thinking_engine.mjs (证据 DAG) + runtime/ego_bubble_and_generalize.mjs (拓扑洞)',
    status: 'PARTIAL',
    gap: '已有证据链与依赖图，尚未做自动反事实 A/B 消融调度。',
  }),
  Object.freeze({
    id: 'defect_belief_amnesia',
    complaint: '改错后不认账 / 新旧设定打架却左右脑互搏',
    theory: 'AGM 信念修正（Expansion / Contraction / Revision）+ 认识论根基排序',
    mechanism: '不同规则分“根基深浅”（用户绝对禁忌 > 长期基线 > 临时推测）；推翻旧证据必须级联停用派生结论。',
    ntModule: 'runtime/learning.mjs (retractEvidenceAndCascade) + runtime/attention_stack.mjs',
    status: 'WIRED',
    gap: '尚未自动扫描并标注冲突旧规则之间的 AGM 根基权重。',
  }),
  Object.freeze({
    id: 'defect_premature_closure',
    complaint: '过早闭合 / 没干完就急着报“已完成”',
    theory: '持续同调与拓扑空洞（TDA）+ 前意识悬置基态 + MAP-Elites',
    mechanism: '显式把未决矛盾 A⊥B 钉成 OPEN_SUPERPOSITION；同时保留异质备选分支，有欠账就硬拒“一切正常”。',
    ntModule: 'runtime/spatial_ego_field.mjs + runtime/supervisor_brief.mjs + runtime/governor_a11y.mjs',
    status: 'WIRED',
    gap: 'P1 与 NewType 的跨会话盲测 4 臂对照尚未实跑。',
  }),
  Object.freeze({
    id: 'defect_affordance_blind',
    complaint: '只管炫技堆功能，不管普通人“怎么下手、哪儿能点”',
    theory: 'Gibson 生态可供性（Affordances）+ 最小公约数接口',
    mechanism: '把“能力是什么、能干啥、不能干啥、点哪一步”直接长在界面显眼处，后台复杂性藏在菜单/抽屉后。',
    ntModule: 'runtime/plain_translator.mjs + public/index.html (nt-compact + 66RPG 窗口)',
    status: 'PARTIAL',
    gap: '展开 14 轨后仍有部分原始 JSON；还缺双击即用启动器。',
  }),
  Object.freeze({
    id: 'defect_fake_confidence',
    complaint: '不知道装知道，语气永远一样自信',
    theory: '保形预测（Conformal Prediction）与认识论置信度校准',
    mechanism: '证据少、漂移高或未实测能力（如 SIMULATED_ONLY）必须强制降级置信度并标出不知道。',
    ntModule: 'runtime/supervisor_brief.mjs (computeEpistemicConfidence) + /api/self/capabilities',
    status: 'WIRED',
    gap: '190/227 历史清单资产仍为 UNVERIFIED，尚未逐项复核。',
  }),
]);

// Root-cause diagnosis for "why NewType couldn't explain its own purpose".
export const SELF_PURPOSE_ROOT_CAUSES = Object.freeze([
  {
    id: 'rc_inventory_without_affordance',
    cause: '把“模块清单”当成了“用处说明书”',
    lesson: '列 66 个文件名不等于回答“我今天拿它解决什么破事”；必须按用户痛点（骂点）反查能力。',
  },
  {
    id: 'rc_literal_mode_confusion',
    cause: '把“发牢骚/启发类比”当成“字面指令”',
    lesson: '用户贴段牢骚常是在指方向或抓根因，不是叫 AI 照抄牢骚里的口号另起炉灶。',
  },
  {
    id: 'rc_no_external_ego_loop',
    cause: '造了自我模型却没让“自己先读自己”',
    lesson: '只读档案不会产生智能；只有把拓扑/禁忌/未解矛盾喂回每次推理回路，Ego 才真起作用。',
  },
  {
    id: 'rc_overbuilding_before_grounding',
    cause: '用“继续加新概念/新面板”逃避“收口验证和普通人上手”',
    lesson: '每扩一块理论必须同时回答：① 对应哪个老毛病 ② 接进哪个现有模块 ③ 哪些还只是启发式/没做完。',
  },
]);

// Pragmatic Speech-Act & Intent Decoder (RSA-inspired): separates literal words from real speaker purpose.
export function diagnosePragmaticIntent(rawText = '') {
  const text = String(rawText ?? '').trim();
  if (!text) return { ok: false, code: 'EMPTY_TEXT' };

  const scores = {
    vent_for_root_cause: 0,
    execute_build: 0,
    theory_explore: 0,
    correct_drift: 0,
    explain_plain: 0,
  };
  const bump = (k, re, w = 1) => { const m = text.match(re); if (m) scores[k] += m.length * w; };

  bump('vent_for_root_cause', /牢骚|槽|骂|草台|草|cnm|tmd|靠|唉|烂|烦|乱七八糟|莫名其妙/gi, 1.5);
  bump('execute_build', /滚去做|去做|加上|实现|落地|修掉|修复|优化|更新|重构|接上|接入|跑通|测试|推送/g, 1.4);
  bump('theory_explore', /理论|哲学|架构|发散|拓扑|空间|ego|逻辑|模型|神经|扩散|因果|概率|概念|根因/gi, 1.2);
  bump('correct_drift', /不对|别|不许|不准|不是|忘|丢|砍|偷换|过早闭合|含糊|敷衍|假|骗|没做/g, 1.3);
  bump('explain_plain', /人话|大白话|看不懂|什么意思|用处|能干|能做|为啥|为什么|怎么用|先说/g, 1.2);

  const ranked = Object.entries(scores)
    .map(([act, score]) => ({ act, score: Number(score.toFixed(2)) }))
    .sort((a, b) => b.score - a.score);
  const top = ranked[0];
  const labels = {
    vent_for_root_cause: '借牢骚指问题/抓根因（别照字面当需求，去提炼教训）',
    execute_build: '明确施工指令（要真改代码、跑测试、交证据）',
    theory_explore: '发散探讨与找底层理论（先铺空间与文献，再谈落点）',
    correct_drift: '纠偏打断（立刻停下跑偏动作，对照禁忌与原话修正）',
    explain_plain: '索要大白话解释与清晰边界（说清真能做啥、不能做啥）',
  };
  const hasSecondary = ranked[1] && ranked[1].score >= Math.max(1.2, top.score * 0.55);
  const actionRule = top.act === 'vent_for_root_cause'
    ? '先别急着照牢骚字面写代码或迎合情绪；提炼背后的结构性根因和教训，再落最小有效改良。'
    : (top.act === 'correct_drift'
      ? '先承认具体偏在哪，绝不辩解，直接修根因并附前后对照证据。'
      : (top.act === 'theory_explore'
        ? '先搜硬核理论并铺开映射网，诚实区分“已实现”与“只是方向”。'
        : (top.act === 'explain_plain'
          ? '去掉黑话术语，按“真能干啥 / 不能干啥 / 下一步点哪”直说。'
          : '先读目标文件并按最小闭环真改真测，不拿口号凑数。')));

  const matchedAtlas = ATLAS_ENTRIES.filter((e) => {
    if (top.act === 'explain_plain' || top.act === 'vent_for_root_cause') {
      return /intent|affordance|purpose|confidence/.test(e.id);
    }
    if (top.act === 'correct_drift') return /belief|closure|swap|causal/.test(e.id);
    if (top.act === 'theory_explore') return /swap|causal|closure|intent/.test(e.id);
    return /closure|affordance|causal/.test(e.id);
  }).slice(0, 3);

  return {
    ok: true,
    schema: 'newtype.pragmatic_intent.v1',
    primaryAct: { id: top.act, label: labels[top.act], score: top.score },
    secondaryAct: hasSecondary ? { id: ranked[1].act, label: labels[ranked[1].act], score: ranked[1].score } : null,
    antiLiteralWarning: top.act === 'vent_for_root_cause' || (hasSecondary && ranked[1].act === 'vent_for_root_cause')
      ? '检测到情绪/牢骚信号：严禁把比喻或牢骚字面当成字面命令。'
      : '未检测到强反语/牢骚信号，仍需核对上下文禁忌。',
    actionRule,
    matchedDefects: matchedAtlas.map(({ id, complaint, theory, ntModule, status }) => ({
      id, complaint, theory, ntModule, status,
    })),
    disclaimer: '基于启发式语用特征打分（非真贝叶斯 RSA 参数化后验），重要决策仍须以显式禁忌与上下文核实。',
  };
}

export function getDefectAtlasSummary() {
  const wired = ATLAS_ENTRIES.filter((e) => e.status === 'WIRED').length;
  const partial = ATLAS_ENTRIES.filter((e) => e.status !== 'WIRED').length;
  return {
    ok: true,
    schema: 'newtype.llm_defect_atlas.v1',
    total: ATLAS_ENTRIES.length,
    wiredCount: wired,
    partialOrHeuristicCount: partial,
    rootCauses: SELF_PURPOSE_ROOT_CAUSES,
    entries: ATLAS_ENTRIES,
  };
}
