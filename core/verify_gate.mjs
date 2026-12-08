// core/verify_gate.mjs — 验证闸（零依赖 · 零相对 import · 独立可拆卸 · <=155 行）
// 四件套：属性测试 / 变异测试(抓假绿) / 变形测试(无标准答案) / ddmin(最小复现核)。
// 全部纯函数、确定性（固定 seed），不碰文件、不碰网络。
const BOUNDARY = [0, -1, 1, -0.5, 0.5, 2 ** 31, -(2 ** 31), Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER];

/** mulberry32：固定 seed 的确定性 PRNG，返回 [0,1)。 */
function makeRng(seed) {
  let a = Number(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 默认生成器：前 N 个走边界值，之后走 [-1e6,1e6] 随机整数。 */
const defaultGen = (rng, i) => (i < BOUNDARY.length ? BOUNDARY[i] : Math.floor(rng() * 2e6) - 1e6);

/**
 * 属性测试：任一输入违反 invariant(input, output) 即返回 { ok:false, failedAt, input, output }。
 * fn 抛错也算违反（output 为 undefined，附 error）。
 */
export function runPropertyCheck(fn, invariant, { seed = 42, trials = 50, gen = defaultGen } = {}) {
  const rng = makeRng(seed);
  for (let i = 0; i < trials; i++) {
    const input = gen(rng, i);
    let output;
    try { output = fn(input); } catch (e) { return { ok: false, failedAt: i, input, output: undefined, error: String(e?.message ?? e) }; }
    let held = false;
    try { held = invariant(input, output) === true; } catch { held = false; }
    if (!held) return { ok: false, failedAt: i, input, output };
  }
  return { ok: true, trials, seed };
}

/** 找第 1 个 if (...) 的括号配对，返回 [ifStart, openParen, closeParen] 或 null。 */
function findFirstIf(src) {
  const m = /\bif\s*\(/.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return [m.index, open, i];
  }
  return null;
}

/**
 * 位置保留式剥注释：把 // 行注释和 块注释 换成等长空格（换行保留），字符串/模板/正则字面量原样放行。
 * 返回串与原串等长、下标一一对应，只用来“定位可变异的代码区间”，改动一律写回原码。
 * 正则字面量靠“前一个有效字符”启发式识别（不处理 return /re/ 这类关键字后的正则）。
 */
export function maskComments(src) {
  const s = String(src); let out = ''; let i = 0; let q = ''; let prev = '';
  while (i < s.length) {
    const c = s[i]; const d = s[i + 1];
    if (q) {
      out += c;
      if (c === '\\') { out += s[i + 1] ?? ''; i += 2; continue; }
      if (c === q || (c === '\n' && q !== '`')) q = '';
      i++; continue;
    }
    if (c === '/' && d === '/') { let j = s.indexOf('\n', i); if (j < 0) j = s.length; out += ' '.repeat(j - i); i = j; continue; }
    if (c === '/' && d === '*') { let j = s.indexOf('*/', i + 2); j = j < 0 ? s.length : j + 2; out += s.slice(i, j).replace(/[^\n]/g, ' '); i = j; continue; }
    if (c === '/' && d !== '/' && d !== '*' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      let j = i + 1; let cls = false;
      while (j < s.length && s[j] !== '\n' && (cls || s[j] !== '/')) { if (s[j] === '\\') j++; else if (s[j] === '[') cls = true; else if (s[j] === ']') cls = false; j++; }
      out += s.slice(i, j + 1); i = j + 1; prev = '/'; continue;
    }
    if (c === '"' || c === "'" || c === '`') q = c;
    out += c; if (!/\s/.test(c)) prev = c; i++;
  }
  return out;
}

/** 3 类变异：> → >=、=== → !==、让首个 if 保护恒不触发。没有可变异点的类别不生成。注释里的符号绝不当代码变异。 */
export function generateMutants(src) {
  const code = String(src);
  const mask = maskComments(code); // 只在 mask 上找位置，拼接用原码
  const out = [];
  const gt = /(?<![=>\-])>(?![=>])/.exec(mask);
  if (gt) out.push({ kind: 'gt_to_gte', code: code.slice(0, gt.index) + '>=' + code.slice(gt.index + 1) });
  const eq = mask.indexOf('===');
  if (eq >= 0) out.push({ kind: 'eq_to_neq', code: code.slice(0, eq) + '!==' + code.slice(eq + 3) });
  const ifs = findFirstIf(mask);
  if (ifs) {
    const [, open, close] = ifs;
    const inner = code.slice(open + 1, close);
    const nl = /\/\/[^\n]*$/.test(inner) ? '\n' : ''; // 条件末尾带行注释时补换行，免得吞掉右括号
    out.push({ kind: 'drop_first_if_guard', code: `${code.slice(0, open + 1)}false && (${inner}${nl})${code.slice(close)}` });
  }
  return out;
}

/**
 * 变异测试：testRunner(code) 返回 true 表示“测试通过”。
 * 原码必须先绿（否则 BASELINE_RED）；任一变异体居然也通过 => FAKE_GREEN。runner 抛错视为变异体被杀。
 */
export function runMutationCheck(sourceCode, testRunner) {
  const pass = (code) => { try { return testRunner(code) === true; } catch { return false; } };
  if (!pass(String(sourceCode))) return { ok: false, verdict: 'BASELINE_RED', survivedMutants: [] };
  const mutants = generateMutants(sourceCode);
  if (!mutants.length) return { ok: false, verdict: 'NO_MUTANTS', survivedMutants: [] };
  const survivedMutants = mutants.filter((m) => pass(m.code)).map(({ kind, code }) => ({ kind, code }));
  return survivedMutants.length
    ? { ok: false, verdict: 'FAKE_GREEN', survivedMutants, total: mutants.length }
    : { ok: true, verdict: 'ALL_KILLED', survivedMutants: [], total: mutants.length };
}

/** 变形测试：relation(fn(x), fn(transform(x)), x) 必须成立；违反返回 { ok:false, failedAt, input, outputs }。 */
export function runMetamorphicCheck(fn, inputs, transform, relation) {
  const list = Array.isArray(inputs) ? inputs : [];
  for (let i = 0; i < list.length; i++) {
    const input = list[i];
    let o1; let o2;
    try { o1 = fn(input); o2 = fn(transform(input)); } catch (e) { return { ok: false, failedAt: i, input, error: String(e?.message ?? e) }; }
    let held = false;
    try { held = relation(o1, o2, input) === true; } catch { held = false; }
    if (!held) return { ok: false, failedAt: i, input, outputs: [o1, o2] };
  }
  return { ok: true, checked: list.length };
}

/**
 * ddmin（Zeller）：isFailing(subset) 为 true 表示该子集仍触发故障。
 * 返回 1-minimal 子集；items 本身不触发故障则返回 null（没有可缩的东西）。
 */
export function ddmin(items, isFailing) {
  let cur = Array.isArray(items) ? [...items] : [];
  if (!isFailing(cur)) return null;
  let n = 2;
  while (cur.length >= 2) {
    const size = Math.ceil(cur.length / n);
    const chunks = [];
    for (let i = 0; i < cur.length; i += size) chunks.push(cur.slice(i, i + size));
    const sub = chunks.find((c) => isFailing(c));
    if (sub) { cur = sub; n = 2; continue; }
    const ci = chunks.findIndex((_, i) => isFailing(chunks.filter((__, j) => j !== i).flat()));
    if (ci >= 0) { cur = chunks.filter((_, j) => j !== ci).flat(); n = Math.max(n - 1, 2); continue; }
    if (n >= cur.length) break;
    n = Math.min(cur.length, n * 2);
  }
  return cur;
}

// 兼容别名（任务书里写作 unPropertyCheck/unMutationCheck/unMetamorphicCheck）
export { runPropertyCheck as unPropertyCheck, runMutationCheck as unMutationCheck, runMetamorphicCheck as unMetamorphicCheck };
