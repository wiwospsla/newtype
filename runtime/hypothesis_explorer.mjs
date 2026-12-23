// runtime/hypothesis_explorer.mjs - Flexible Thinking & Reversible Exploration Engine.
// Hard gates protect safety & truth, NOT thinking:
//   - Hard constraints (secret leak, broken gate, unverified fake-green) stay rigid.
//   - Everything else (approach, structure, trade-offs, UI, experiments) stays open in
//     multiple genuinely different hypotheses (pragmatic / structural / divergent),
//     each with a falsification probe, rollback cost, and explicit remaining unknowns `r`.
// Also supports adaptive posture selection (EXPLORE vs VERIFY vs DIAGNOSE vs REFACTOR)
// instead of forcing one rigid checklist on every task.
// Zero external dependencies; strict <= 170L, <= 140 cols, no raw newline split, no empty catch.

import { locateImpactAndRootCause } from './impact_locator.mjs';
import { reframeContradictionSet } from './contradiction_reframer.mjs';

const POSTURES = Object.freeze({
  EXPLORE: {
    id: 'EXPLORE',
    label: '发散探索态',
    rule: '先铺 3 条异质路径（最小可行 / 结构治本 / 跳出框架），保留不确定性，不急着压成唯一解。',
    allowedRisk: 'sandbox_reversible',
  },
  DIAGNOSE: {
    id: 'DIAGNOSE',
    label: '定点排障态',
    rule: '沿调用图与报错栈缩小根因范围，先写复现/证伪点，禁止盲改高扇出中枢。',
    allowedRisk: 'read_then_minimal_patch',
  },
  VERIFY: {
    id: 'VERIFY',
    label: '实证验收态',
    rule: '停止发散，用真实退出码、接口回执、截图与反例检验结论；缺证据就标未验证。',
    allowedRisk: 'evidence_strict',
  },
  REFACTOR: {
    id: 'REFACTOR',
    label: '结构瘦身态',
    rule: '锁定既有行为测试，外提小模块并保留回滚接缝，不删旧能力、不叠平行层。',
    allowedRisk: 'contract_preserving',
  },
});

function detectPosture(problemText) {
  const t = String(problemText || '').trim();
  if (/报错|失败|崩|timeout|bug|卡死|错|异常|遮挡|溢出|401|404|500|FAIL/i.test(t)) return POSTURES.DIAGNOSE;
  if (/验收|截图|测试|上线|推送|核查|确认|是不是真|完成/i.test(t)) return POSTURES.VERIFY;
  if (/重构|瘦身|拆|扇出|合并|重复|清理|耦合/i.test(t)) return POSTURES.REFACTOR;
  return POSTURES.EXPLORE;
}

function extractAnchorToken(problemText) {
  const m = String(problemText || '').match(/[a-zA-Z0-9_/-]+\.mjs|\/api\/[a-z0-9_/-]+/i);
  return m ? m[0] : '';
}

function buildOptionsForPosture({ posture, problem, anchor, impact, reframes }) {
  const testCmd = impact?.linkedTests?.length
    ? `node --test ${impact.linkedTests.slice(0, 3).join(' ')}`
    : '补 1 条最小可证伪测试并跑出退出码 0';
  const topMove = reframes?.items?.[0]?.concreteMove || '把“速度”与“安全”拆到时间或接缝两侧同时满足';

  const pragmatic = {
    id: 'opt_pragmatic',
    archetype: 'pragmatic_minimal',
    label: '路径 A · 最小可逆实干',
    whenToUse: '想先拿到真实反馈、最快落地且随时可撤回',
    move: anchor
      ? `先只读定位 ${anchor} 的直接命中处，做最小单点改动并用沙盒/测试拿到真实回执。`
      : `把「${problem.slice(0, 36)}」缩成一个 15 分钟内可跑通并看到结果的最小切片。`,
    falsifyBy: testCmd,
    reversible: true,
    cost: 'LOW',
  };

  const structural = {
    id: 'opt_structural',
    archetype: 'structural_root_fix',
    label: '路径 B · 结构治本外提',
    whenToUse: '同样的问题已反复出现 ≥2 次，打补丁只会越叠越乱',
    move: impact?.hubWarnings?.length
      ? `避开高扇出中枢原地堆积，按「独立小模块 + 统一路由/接缝」外提并保留旧行为兼容。`
      : `抽出单一清晰边界（输入→校验→执行→回执），把隐性约定变成可复用的契约或脚本。`,
    falsifyBy: '新增边界正反例单测 + 跑通 inventory/arch_fitness/institution 三门禁',
    reversible: true,
    cost: 'MEDIUM',
  };

  const divergent = {
    id: 'opt_divergent',
    archetype: 'out_of_frame_shift',
    label: '路径 C · 跳出原框重排',
    whenToUse: '前两条都在旧框架里打转、互相卡死（A⊥B）',
    move: `${topMove}；必要时换视角（人类直观 vs AI 执行 vs 二阶审视）重定义问题本身。`,
    falsifyBy: '对照旧方案跑同一组真实场景，看新视角是否同时消除摩擦且未引入新盲区',
    reversible: true,
    cost: 'MEDIUM',
  };

  return posture.id === 'DIAGNOSE'
    ? [pragmatic, structural, divergent]
    : (posture.id === 'REFACTOR'
      ? [structural, pragmatic, divergent]
      : [divergent, pragmatic, structural]);
}

// Generate an adaptive, non-rigid thinking spread for any engineering or design problem.
export function exploreHypotheses({
  problem = '',
  target = '',
  contradictions = [],
  repoRoot = null,
  preferredPosture = '',
} = {}) {
  const cleanProblem = String(problem || '').trim();
  if (!cleanProblem && !String(target || '').trim()) {
    return { ok: false, code: 'EMPTY_PROBLEM' };
  }
  const text = cleanProblem || `围绕 ${target} 的工程方案`;
  const posture = POSTURES[String(preferredPosture || '').toUpperCase()] || detectPosture(text);
  const anchor = String(target || '').trim() || extractAnchorToken(text);
  const impact = repoRoot && anchor ? locateImpactAndRootCause(repoRoot, { target: anchor, maxHops: 1 }) : null;
  const reframes = reframeContradictionSet(contradictions);

  const options = buildOptionsForPosture({
    posture,
    problem: text,
    anchor,
    impact: impact?.ok ? impact : null,
    reframes,
  });

  const hardFloor = [
    '不泄密钥（仅驻留环境变量/内存）',
    '不伪造绿灯（无退出码/返回值/截图不宣称完成）',
    '不丢旧能力（保留回滚与兼容入口）',
  ];
  const openFreedoms = [
    '允许先在隔离分支/临时脚本里大胆试错，不必每步请示死板清单',
    '允许同时保留 3 条异质思路并随时根据真实反馈切换',
    '允许先做小切片验真，再决定要不要升维重构',
  ];
  const remainingUnknowns = [
    anchor ? null : '尚未绑定具体文件/接口锚点，需在开工时补齐目标路径',
    '实际运行环境反馈（延迟/并发/真实用户操作手感）要等动手运行后才会显现',
    posture.id === 'EXPLORE' ? '当前刻意保持开放多解（OPEN_SUPERPOSITION），避免过早闭合' : null,
  ].filter(Boolean);

  return {
    ok: true,
    schema: 'newtype.hypothesis_explorer.v1',
    problem: text,
    posture,
    anchor: anchor || null,
    options,
    hardFloor,
    openFreedoms,
    remainingUnknowns,
    impactSummary: impact?.ok ? impact.summaryZh : null,
    summaryZh: `姿态「${posture.label}」：保留 3 条异质思路（${options.map((o) => o.label.split(' · ')[1]).join(' / ')}），`
      + `只锁 3 条硬底线，其余自由探索。`,
  };
}
