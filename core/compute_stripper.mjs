// core/compute_stripper.mjs — 反 LLM 黑箱·纯算力剥皮核（零外部依赖 · 零相对 import · <=155 行）
// 模型只当「强类型算子」用：允许它在 scratch 标签或 _think 槽里推演保智商，剥皮器当场整段丢弃，
// 只抽取并修复合法 JSON，再按算子签名严校验。BAML SAP（宽进修复）+ CRANE（推演/答案分段）+ Instructor（1 行精准重试提示）+ DSPy 签名。
const op = (id, inputs, fieldTypes, requiredFields, maxInputChars) => ({ id, inputs, requiredFields, fieldTypes, maxInputChars });
/** 6 个纯算力算子。fieldTypes 里不在 requiredFields 的字段是可选字段；inputs 是喂给模型的输入槽。 */
export const COMPUTE_OPS = Object.freeze({
  parse_intent: op('parse_intent', ['text'], { goal: 'string', constraints: 'array', ambiguities: 'array' }, ['goal', 'constraints', 'ambiguities'], 2000),
  locate_cause: op('locate_cause', ['error', 'code'], { file: 'string', cause: 'string', evidence: 'string', line: 'number' }, ['file', 'cause', 'evidence'], 4000),
  emit_patch: op('emit_patch', ['file', 'cause', 'code'], { file: 'string', old: 'string', new: 'string' }, ['file', 'old', 'new'], 6000),
  extract_rule: op('extract_rule', ['episode'], { rule: 'string', scope: 'string', evidence: 'string' }, ['rule', 'scope', 'evidence'], 3000),
  check_contradiction: op('check_contradiction', ['rule', 'existing'], { contradicts: 'boolean', conflictWith: 'array', reason: 'string' }, ['contradicts', 'conflictWith', 'reason'], 4000),
  render_plain: op('render_plain', ['facts'], { summary: 'string', nextStep: 'string' }, ['summary', 'nextStep'], 3000),
});
const has = (opId) => typeof opId === 'string' && Object.hasOwn(COMPUTE_OPS, opId);
const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const sig = (s) => `{${Object.entries(s.fieldTypes).map(([k, t]) => `${k}${s.requiredFields.includes(k) ? '' : '?'}:${t}`).join(',')}}`;
const THINK_KEYS = ['_think', 'scratch']; // 允许模型把推演塞进这些槽：剥皮时整槽丢弃

/** BAML SAP 式宽进修复：只在严格 JSON.parse 失败后才用（智能引号 / 无引号键 / 单引号串 / 尾逗号）。 */
const repair = (s) => s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
  .replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":')
  .replace(/'([^'"\n]*)'/g, '"$1"')
  .replace(/,\s*([}\]])/g, '$1');
function parseLoose(s) {
  for (const t of [s, repair(s)]) {
    try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch (_err) { void _err; /* 换修复版再试 */ }
  }
  return null;
}
/** 括号配平地切出所有顶层 {...} 候选（识别字符串内的括号与转义）。 */
function candidates(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0; let quote = ''; let esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (quote) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { out.push(s.slice(i, j + 1)); i = j; break; }
    }
  }
  return out;
}
const fail = (opId, error) => {
  const s = has(opId) ? COMPUTE_OPS[opId] : null;
  return { ok: false, opId, error, retryHint: `${opId} ${error}; 只输出 ${s ? sig(s) : '已注册算子 id'}` };
};

/** 双段剥皮：先丢 scratch/think 标签推演块与围栏标记，再取最后一个能解析的 JSON 对象，丢 _think 槽，最后按签名严校验。 */
export function stripAndParse(rawText, opId) {
  if (!has(opId)) return fail(opId, `unknown_op:${String(opId)}`);
  const spec = COMPUTE_OPS[opId];
  const raw = String(rawText ?? '');
  const body = raw.replace(/<(scratch|think)>[\s\S]*?<\/\1>/gi, '').replace(/<\/?(?:scratch|think)>/gi, '').replace(/```[A-Za-z0-9_-]*/g, '');
  let picked = null; let jsonText = '';
  for (const c of candidates(body)) { const v = parseLoose(c); if (v) { picked = v; jsonText = c; } }
  if (!picked) return fail(opId, 'no_json_object');
  let dropped = 0;
  for (const k of THINK_KEYS) if (Object.hasOwn(picked, k)) { dropped += JSON.stringify(picked[k] ?? '').length; delete picked[k]; }
  for (const k of spec.requiredFields) if (!Object.hasOwn(picked, k)) return fail(opId, `missing:${k}`);
  for (const k of Object.keys(picked)) {
    if (!Object.hasOwn(spec.fieldTypes, k)) return fail(opId, `undeclared:${k}`);
    if (typeOf(picked[k]) !== spec.fieldTypes[k]) return fail(opId, `type:${k} expect ${spec.fieldTypes[k]} got ${typeOf(picked[k])}`);
  }
  return { ok: true, opId, data: picked, strippedChars: raw.length - jsonText.length + dropped };
}

/** DSPy 签名式极简指令：指令头 <= 500 字，只声明输入槽 / 可选推演区 / 严格输出字段，无聊天人格。输入值在 '---' 之后，按 maxInputChars 截断。 */
export function buildOperatorPrompt(opId, payload = {}) {
  if (!has(opId)) throw new Error(`unknown_op:${String(opId)}`);
  const s = COMPUTE_OPS[opId];
  const input = {};
  for (const k of s.inputs) { const v = payload?.[k]; input[k] = (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v)).slice(0, s.maxInputChars); }
  const head = `[${s.id}] 纯算力算子，无人格，不寒暄不道歉。\n输入字段: ${s.inputs.join(',')}\n可先在 <scratch>…</scratch> 内推演（会被丢弃）。\n最后只输出一个 JSON 对象，字段: ${sig(s)}；禁止多余字段、围栏、解释。`;
  return `${head}\n---\n${JSON.stringify(input)}`;
}

const FALLBACK = { parse_intent: 'render_plain', locate_cause: 'parse_intent', emit_patch: 'render_plain', extract_rule: 'render_plain', check_contradiction: 'render_plain', render_plain: null };
const MIN_SAMPLES = 3; const MIN_RATE = 0.4;
/** stats[opId] 可以是 0..1 的胜率数字，或 { pass, total }（total < 3 视为样本不足，不降级）。 */
const rateOf = (s) => (typeof s === 'number' ? s : s && s.total >= MIN_SAMPLES ? s.pass / s.total : null);

/** 机器自己分能力：按任务特征出算子序列，再按各算子历史实测胜率把差的降级到备选。 */
export function routeCapability(frame = {}, stats = {}) {
  const f = frame ?? {};
  const want = [];
  if (f.isVagueText) want.push('parse_intent');
  if (f.hasError) want.push('locate_cause');
  if (f.hasError && f.hasCode) want.push('emit_patch');
  if (f.isNewRule) want.push('check_contradiction', 'extract_rule');
  if (f.needUserSummary) want.push('render_plain');
  if (!want.length) want.push('parse_intent');
  const ops = []; const degraded = [];
  for (const id of want) {
    const r = rateOf(stats?.[id]);
    const use = r !== null && r < MIN_RATE ? FALLBACK[id] ?? id : id;
    if (use !== id) degraded.push({ op: id, rate: r, use });
    if (!ops.includes(use)) ops.push(use);
  }
  const fallback = Object.fromEntries(ops.filter((o) => FALLBACK[o]).map((o) => [o, FALLBACK[o]]));
  return { ops, fallback, degraded };
}
