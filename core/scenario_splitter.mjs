// core/scenario_splitter.mjs — 大包《场景三层拆分 + 显式槽位表》（零依赖 · 独立可拆卸）
//
// 核心铁律：
//   1. 空白不是"没有"，是"没人说"：AbsenceBench 式盲区靠显式槽位表 [FILLED]/[EMPTY] 逐格点名，不靠模型自觉。
//   2. 三层：macro（目的桩 + Cynefin 域 + 工具掩码 + 禁忌）→ meso（已有前态 + 缺口）→ micro（候选 + 负空间剪掉的）。
//   3. Cynefin 域决定能用什么工具：混乱域只留止血工具；复杂域禁写大代码（先探针后动手）。
//   4. 拆掉本层，检索照跑；本层只裁剪、只点名缺口，不替人做决定。
import { isDeadEnd, readNegativeSpace } from './negative_space.mjs';

export const CYNEFIN_DOMAINS = ['chaotic', 'clear', 'complicated', 'complex'];
export const SLOT_FILLED = '[FILLED]';
export const SLOT_EMPTY = '[EMPTY]';

const norm = (s) => String(s ?? '').trim().toLowerCase();
const asArray = (v) => (Array.isArray(v) ? v : []);

// 判域顺序有意义：先看是否着火，再看是否未知，再看是否一步到位
const DOMAIN_RULES = [
  ['chaotic', /崩溃|宕机|紧急|止血|数据丢失|线上炸|outage|crash|urgent|on fire/i],
  ['complex', /探索|调研|不确定|未知|从零设计|首次|research|explore|novel|unknown/i],
  ['clear', /重命名|查看|读取|列出|打印|rename|list files|show|print/i],
];

export const TOOL_MASKS = Object.freeze({
  chaotic: { allow: ['rollback', 'restart', 'stop', 'backup', 'read_file'], deny: ['write_big_code', 'refactor'] },
  complex: { allow: '*', deny: ['write_big_code'] },
  clear: { allow: '*', deny: [] },
  complicated: { allow: '*', deny: [] },
});

export function classifyCynefin(text) {
  const t = String(text ?? '');
  for (const [domain, re] of DOMAIN_RULES) if (re.test(t)) return domain;
  return 'complicated';
}

export function toolAllowed(mask, tool) {
  const name = norm(tool);
  if (!name) return true;
  if (asArray(mask?.deny).map(norm).includes(name)) return false;
  return mask?.allow === '*' || asArray(mask?.allow).map(norm).includes(name);
}

/**
 * 场景三层拆分。
 * @returns {{ macro:{goalPost,cynefinDomain,toolMask,taboos}, meso:{preState,gaps}, micro:{candidates,prunedByNegative,prunedByMask} }}
 */
export function splitScenario({ userText = '', preState = [], chains = [], dataDir = '' } = {}) {
  const text = String(userText ?? '');
  const cynefinDomain = classifyCynefin(text);
  const toolMask = TOOL_MASKS[cynefinDomain];
  const taboos = dataDir ? readNegativeSpace(dataDir).taboos.map((t) => t.pattern) : [];
  const have = new Set(asArray(preState).map(norm));

  const candidates = [];
  const prunedByNegative = [];
  const prunedByMask = [];
  const gaps = [];
  for (const c of asArray(chains)) {
    const id = String(c?.id ?? c?.name ?? c?.chainId ?? '');
    const action = String(c?.action ?? c?.tool ?? id);
    const tool = String(c?.tool ?? c?.action ?? id);
    const pre = asArray(c?.pre);
    if (!toolAllowed(toolMask, tool)) { prunedByMask.push({ id, tool, domain: cynefinDomain }); continue; }
    if (dataDir) {
      const d = isDeadEnd(dataDir, { pre, action });
      if (d.dead) { prunedByNegative.push({ id, kind: d.kind, reason: d.reason || '' }); continue; }
    }
    const missing = pre.filter((p) => !have.has(norm(p)));
    for (const m of missing) if (!gaps.includes(m)) gaps.push(m);
    candidates.push({ id, tool, missing });
  }

  return {
    macro: { goalPost: text.split(/[。！？!?\n]/)[0].trim().slice(0, 80), cynefinDomain, toolMask, taboos },
    meso: { preState: asArray(preState), gaps },
    micro: { candidates, prunedByNegative, prunedByMask },
  };
}

/**
 * 显式槽位表：期望槽位逐格对照现有模块，缺的一格一格标 [EMPTY]。
 * expectedSlots: ['ranker'] 或 [{ slot:'ranker', module:'ucb_ranker' }]；existingModules: ['ucb_ranker', ...]（可带 .mjs）
 */
export function auditSlotGaps(expectedSlots = [], existingModules = []) {
  const have = new Set(asArray(existingModules).map((m) => norm(m).replace(/\.mjs$/, '')));
  const table = asArray(expectedSlots).map((s) => {
    const slot = String(typeof s === 'string' ? s : s?.slot ?? '');
    const module = String((typeof s === 'string' ? s : s?.module) || slot);
    const filled = have.has(norm(module).replace(/\.mjs$/, ''));
    return { slot, module, status: filled ? SLOT_FILLED : SLOT_EMPTY };
  });
  return {
    table,
    empty: table.filter((r) => r.status === SLOT_EMPTY).map((r) => r.slot),
    filled: table.filter((r) => r.status === SLOT_FILLED).map((r) => r.slot),
    text: table.map((r) => `${r.status} ${r.slot} <- ${r.module}`).join('\n'),
  };
}
export const uditSlotGaps = auditSlotGaps; // 任务书里该名字首字母被转义吞掉，两个名字都保留
