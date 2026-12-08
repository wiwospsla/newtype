// core/mode_stack.mjs — 多 Mode 正交叠加（零依赖 · 零相对 import · 纯函数 · <=135 行）
// 8 个正交 Mode，每个只管一件事：给多少工具（tools）+ 必过哪些门禁（gates）+ 严格度（strict 0..3）。
// 叠加规则：工具取并集；门禁取并集；严格度取最大值（最严者说了算）；只读 Mode 的"禁写"会压过别人的写权限。
// 自动叠加：builder => 必叠 qa + cicd；touchedUi => 必叠 sim_user。结果与 modeIds 顺序无关（确定性）。

const READ = ['read_file', 'lookup_experience', 'query_world_graph'];
const WRITE = ['edit_file', 'write_file', 'rollback_file'];

/** 8 个正交 Mode。readonly:true 表示该 Mode 自带禁写门禁。 */
export const MODES = Object.freeze({
  product:    { id: 'product',    desc: '把需求写成可验收的一句话',       tools: [...READ, 'route_compute_op'],                          gates: ['ACCEPTANCE_SENTENCE'],                          strict: 1, readonly: true },
  builder:    { id: 'builder',    desc: '动手改代码',                    tools: [...READ, ...WRITE, 'run_node_test'],                    gates: ['READ_BEFORE_WRITE', 'DELIVERY_GATE'],           strict: 2, readonly: false },
  qa:         { id: 'qa',         desc: '真跑测试 + 变异防假绿',          tools: [...READ, 'run_node_test', 'run_mutation_verify'],       gates: ['GREEN_TEST', 'MUTATION_ALL_KILLED'],            strict: 3, readonly: true },
  cicd:       { id: 'cicd',       desc: '真通电体检 + 行数/依赖守卫',     tools: [...READ, 'run_node_test', 'check_real_wiring'],         gates: ['WIRING_EMPTY', 'LINE_LIMIT', 'ZERO_EXT_DEPS'],  strict: 3, readonly: true },
  sim_user:   { id: 'sim_user',   desc: '以用户视角走一遍真实入口',       tools: [...READ, 'run_node_test'],                              gates: ['USER_PATH_WALKED'],                             strict: 2, readonly: true },
  librarian:  { id: 'librarian',  desc: '查经验/禁忌/图谱，沉淀证据',     tools: [...READ, 'record_verified_lesson'],                     gates: ['EVIDENCE_QUOTED'],                              strict: 1, readonly: true },
  postmortem: { id: 'postmortem', desc: '终局复盘：只认真输出',           tools: [...READ, 'record_verified_lesson'],                     gates: ['EVIDENCE_QUOTED', 'NO_SELF_PRAISE'],            strict: 2, readonly: true },
  architect:  { id: 'architect',  desc: '看依赖/孤儿/假接入，不直接改',   tools: [...READ, 'check_real_wiring'],                          gates: ['WIRING_EMPTY', 'NO_REVERSE_DEPS'],              strict: 2, readonly: true },
});

export const MODE_IDS = Object.freeze(Object.keys(MODES));
/** 触发条件 -> 自动叠加的 Mode */
const AUTO = Object.freeze({ builder: ['qa', 'cicd'] });
const UI_AUTO = Object.freeze(['sim_user']);

const uniq = (a) => [...new Set(a)];
const asIds = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => String(s ?? '').trim()).filter(Boolean);

/**
 * 叠加若干 Mode。
 * 返回 { ok, modes, autoAdded, tools, gates, strict, writable, unknown }。
 * - 传入未知 id：ok:false 且 unknown 列出，不静默吞掉（吞了等于门禁悄悄变松）。
 * - 空列表：ok:false（没有 Mode 就没有门禁，不放行）。
 * - writable：只有"含 builder 且没被别的只读 Mode 之外的东西否决"才是 true；这里规则很简单：
 *   必须有带写工具的 Mode（builder）才可写，其余 Mode 叠上去不会给出写权限。
 */
export function composeModes(modeIds, { touchedUi = false } = {}) {
  const asked = uniq(asIds(modeIds));
  const unknown = asked.filter((id) => !Object.hasOwn(MODES, id));
  const known = asked.filter((id) => Object.hasOwn(MODES, id));
  const auto = [];
  for (const id of known) for (const extra of AUTO[id] ?? []) auto.push(extra);
  if (touchedUi === true) auto.push(...UI_AUTO);
  const autoAdded = uniq(auto).filter((id) => !known.includes(id));
  const modes = MODE_IDS.filter((id) => known.includes(id) || autoAdded.includes(id)); // 固定按定义顺序，结果与入参顺序无关
  const picked = modes.map((id) => MODES[id]);
  const tools = uniq(picked.flatMap((m) => m.tools)).sort();
  const gates = uniq(picked.flatMap((m) => m.gates)).sort();
  const strict = picked.reduce((mx, m) => Math.max(mx, m.strict), 0);
  const writable = picked.some((m) => m.readonly === false);
  return { ok: unknown.length === 0 && modes.length > 0, modes, autoAdded, tools, gates, strict, writable, unknown };
}
