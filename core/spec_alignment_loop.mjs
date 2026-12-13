// core/spec_alignment_loop.mjs — 需求→现实对齐闭环：冻结原话 → 5 维覆盖矩阵 → 4 种缩水检测 → 重扫裁决（纯函数、零依赖、零相对 import、永不抛错）
// freezeUserSpec 冻结带稳定 ID 的需求；evaluateCoverageMatrix 只信 reality 扫描证据；施工方口头"已完成"一律不采信。
// runAlignmentLoop 放行 = 重扫矩阵 allPassed 且（未提供 verify 或本轮 verify 明确成功）；已提供的 verify 失败/抛错/无成功证据一律否决。
// 命中证据靠标识符/中文二字词与文件路径、导出符号、摘要的子串匹配，是启发式而非语义证明：GREEN 表示"有证据"，不表示"实现正确"。
export const DIMENSIONS = Object.freeze(['core_feature', 'ux_interaction', 'error_resilience', 'extensible_arch', 'real_verification']);
export const SHRINK_TYPES = Object.freeze(['SCOPE_SHRINK', 'DEPTH_SHRINK', 'RELATION_SHRINK', 'TIME_SHRINK']);
const FLAGS = {
  general: /任意|通用|所有|全部|各种|\bany\b|arbitrary|generic/i, realExec: /真实执行|真实运行|真跑|执行|运行|落盘|\breal\b|execute/i,
  relation: /挂载|接入|联动|连通|串联|调用|同步|复用|wire|mount|integrat/i, continuous: /持续|自动迭代|迭代|闭环|循环|反复|每轮|continuous|\bloop\b|iterat/i,
  ux: /界面|页面|交互|按钮|面板|体验|透视|可视|\bui\b/i, resilience: /兜底|异常|容错|错误|降级|回滚|崩溃|边界|fallback|robust/i,
  extensible: /扩展|插件|可配置|模块|解耦|extens|plugin|modular/i,
};
const STOP = new Set('the and for with api post get http json file files test tests mjs node core src exit'.split(' '));
const STATIC_EXT = /\.(?:html?|css|md|txt|json|svg)$/i;
const TEMPLATE = /template|demo|sample|mock|fixture|hardcode|static|模板|示例/i;
const LOOPISH = /loop|schedule|iterat|retry|cron|watch|round|replan|reconcile|迭代|循环/i;
const FAIL_TEST = /error|fail|invalid|negative|edge|corrupt|abnormal|异常|错误|失败|边界/i;
const GUARDISH = /safe|guard|valid|fallback|recover|check|sanit/i;
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const slash = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
const isTest = (f) => /(?:^|\/)tests?\/|\.test\.[cm]?js$|\.spec\.[cm]?js$/i.test(f);
const nameOf = (x) => (isObj(x) ? String(x.path ?? x.file ?? x.name ?? x.cmd ?? x.id ?? '') : String(x ?? ''));
const strList = (v, cap = 5000) => (Array.isArray(v) ? v : []).map(nameOf).map(slash).filter(Boolean).slice(0, cap);
const hashOf = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0'); };
const deepFreeze = (o) => { if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o; };
/** 把用户原话（字符串或数组）冻结为 R1..Rn；之后任何环节都不得改写验收标准。 */
export function freezeUserSpec(rawRequirements = '') {
  try {
    const splitter = /\r?\n|[；;]|(?:^|\s)\d+[)）、](?=\D)\s*/;
    const raw = Array.isArray(rawRequirements) ? rawRequirements.map(String) : String(rawRequirements ?? '').split(splitter);
    const texts = raw.map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)）、])\s*/, '').trim()).filter((s) => s.length >= 2).slice(0, 50);
    const flagsOf = (text) => Object.fromEntries(Object.entries(FLAGS).map(([k, re]) => [k, re.test(text)]));
    const requirements = texts.map((text, i) => ({ id: `R${i + 1}`, text: text.slice(0, 600), flags: flagsOf(text) }));
    return deepFreeze({ requirements, count: requirements.length, hash: hashOf(requirements.map((r) => r.text).join('\u0001')) });
  } catch { return deepFreeze({ requirements: [], count: 0, hash: '00000000', error: 'FREEZE_FAILED' }); }
}
function normReality(reality) {
  const r = isObj(reality) ? reality : {}; const exp = isObj(r.exportsByFile) ? r.exportsByFile : {};
  const sum = isObj(r.summaryByFile) ? r.summaryByFile : {}; const imp = isObj(r.importsByFile) ? r.importsByFile : {};
  const files = strList(r.scannedFiles); const checks = Array.isArray(r.runnableChecks) ? r.runnableChecks : [];
  const runnable = checks.filter((c) => !isObj(c) || c.exitCode === 0 || c.exitCode === undefined);
  const strs = (v) => (Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)]);
  const byFile = (m) => Object.fromEntries(Object.entries(m).slice(0, 5000).map(([k, v]) => [slash(k), strs(v)]));
  return {
    files, exports: byFile(exp), summary: byFile(sum), imports: byFile(imp), routes: strList(r.routes), pages: strList(r.uiPages),
    tests: [...new Set([...strList(r.tests), ...files.filter(isTest)])], runnable: strList(runnable, 200),
    broken: strList(r.missingOrBroken, 500),
  };
}
function tokensOf(text) {
  const t = String(text).toLowerCase().replace(/_/g, ' '); const ascii = (t.match(/[a-z][a-z0-9]{2,}/g) ?? []).filter((w) => !STOP.has(w));
  const cjk = (t.match(/[一-鿿]+/g) ?? []).flatMap((s) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  return [...new Set([...ascii, ...cjk.filter((g) => !/^(?:要求|必须|严格|全部|完成|新增|支持|需求|进行|一个|已经)$/.test(g))])].slice(0, 24);
}
function hitsOf(req, R) {
  const toks = tokensOf(req.text); const need = Math.min(2, toks.length);
  const match = (hay) => toks.length > 0 && toks.filter((t) => hay.toLowerCase().includes(t)).length >= need;
  const hay = (f) => `${f} ${(R.exports[f] ?? []).join(' ')} ${(R.summary[f] ?? []).join(' ')}`;
  return {
    toks, files: R.files.filter((f) => !isTest(f) && match(hay(f))), tests: R.tests.filter((f) => match(hay(f))),
    routes: R.routes.filter((x) => match(x)), pages: R.pages.filter((x) => match(`${x} ${(R.summary[x] ?? []).join(' ')}`)),
    broken: R.broken.filter((b) => match(b)), match,
  };
}
const cell = (status, why) => ({ status, ...(status === 'GREEN' || status === 'YELLOW' ? { evidence: why } : { reason: why }) });
const head = (xs, n = 3) => xs.slice(0, n);
function evaluateOne(req, R) {
  const h = hitsOf(req, R); const f = req.flags; const cells = {};
  const exps = h.files.flatMap((x) => R.exports[x] ?? []); const executable = exps.length > 0 || h.routes.length > 0;
  cells.core_feature = h.broken.length ? cell('RED', `missingOrBroken: ${head(h.broken).join(', ')}`)
    : !h.toks.length ? cell('RED', '需求里没有可检索的标识符，无法对照现实')
      : !h.files.length && !h.routes.length ? cell('RED', '扫描范围内找不到对应文件/路由/导出')
        : executable ? cell('GREEN', [...head(h.files), ...head(h.routes, 2)])
          : cell('YELLOW', `只有文件名命中、没有导出符号：${head(h.files).join(', ')}`);
  cells.ux_interaction = !f.ux ? cell('GRAY', '该需求未要求界面/交互')
    : h.pages.length ? cell('GREEN', head(h.pages)) : cell('RED', '要求界面/交互却没有命中的 UI 页');
  const failTests = h.tests.filter((t) => FAIL_TEST.test(t)); const guards = exps.filter((e) => GUARDISH.test(e));
  cells.error_resilience = failTests.length ? cell('GREEN', head(failTests))
    : guards.length ? cell('YELLOW', `仅见防护型导出：${head(guards).join(', ')}`)
      : f.resilience ? cell('RED', '要求异常兜底却没有失败路径测试或防护导出')
        : h.files.length ? cell('YELLOW', '未见异常路径证据') : cell('GRAY', '无可评估的实现');
  const modular = h.files.some((x) => /^(?:core|lib|src|modules?|packages?)\//.test(x));
  cells.extensible_arch = h.files.length >= 2 || (modular && exps.length > 0) ? cell('GREEN', head(h.files))
    : h.files.length && exps.length ? cell('YELLOW', `单文件实现：${h.files[0]}`)
      : f.extensible ? cell('RED', '要求可扩展却没有模块化实现') : cell('GRAY', '该需求未要求可扩展');
  cells.real_verification = h.tests.length && R.runnable.length ? cell('GREEN', [...head(h.tests, 2), ...head(R.runnable, 1)])
    : h.tests.length ? cell('YELLOW', `有测试 ${head(h.tests, 2).join(', ')} 但没有可复跑的验收命令`) : cell('RED', '没有命中的测试，不能证明真的做到');
  const shrinks = []; const add = (type, reason) => shrinks.push({ type, reqId: req.id, reason });
  const allTemplate = h.files.length > 0 && h.files.every((x) => TEMPLATE.test(x));
  if (f.general && h.files.length > 0 && (allTemplate || (h.files.length === 1 && !exps.length))) {
    add('SCOPE_SHRINK', `要求通用/任意，现实只有${allTemplate ? '模板/示例类' : '单个无导出'}文件：${head(h.files).join(', ')}`);
  }
  const noProof = h.files.length > 0 && !h.tests.length && !R.runnable.length;
  if (f.realExec && noProof && (h.files.every((x) => STATIC_EXT.test(x)) || !exps.length)) {
    add('DEPTH_SHRINK', '要求真实执行，却只有静态/占位文件且没有任何测试或可执行验收');
  }
  const stem = (x) => x.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
  const imported = (x) => Object.entries(R.imports).some(([from, specs]) => from !== x && specs.some((s) => s.includes(stem(x))));
  const wired = h.routes.length > 0 || h.files.some(imported);
  if (f.relation && h.files.length > 0 && !wired) add('RELATION_SHRINK', `模块孤立：没有路由或其他文件引用 ${head(h.files).join(', ')}`);
  const loopish = exps.some((e) => LOOPISH.test(e)) || h.files.some((x) => LOOPISH.test(x)) || h.tests.some((x) => LOOPISH.test(x));
  if (f.continuous && h.files.length > 0 && !loopish) add('TIME_SHRINK', '要求持续/自动迭代，现实里没有循环/重试/调度迹象，疑似一次性动作');
  return { id: req.id, text: req.text, cells, shrinks };
}
/** 立体需求×5 维覆盖矩阵 + 4 种缩水。任意 RED 格或任意缩水都令 allPassed=false，不做平均。 */
export function evaluateCoverageMatrix(spec, reality = {}) {
  try {
    const reqs = Array.isArray(spec?.requirements) ? spec.requirements : []; const R = normReality(reality);
    const rows = reqs.map((q) => evaluateOne(q, R));
    const matrix = rows.map(({ shrinks, ...row }) => row); const shrinkages = rows.flatMap((r) => r.shrinks);
    const all = matrix.flatMap((r) => Object.entries(r.cells).map(([dim, c]) => ({ reqId: r.id, dim, ...c })));
    const count = (s) => all.filter((c) => c.status === s).length;
    const counts = { red: count('RED'), yellow: count('YELLOW'), green: count('GREEN'), gray: count('GRAY') };
    const unmatchedBroken = R.broken.filter((b) => !rows.some((r) => hitsOf(reqs.find((q) => q.id === r.id), R).broken.includes(b)));
    const nextFixTasks = [
      ...all.filter((c) => c.status === 'RED').map((c) => ({ reqId: c.reqId, dim: c.dim, task: `补 ${c.reqId}.${c.dim}：${c.reason}` })),
      ...shrinkages.map((s) => ({ reqId: s.reqId, dim: s.type, task: `消除 ${s.type}：${s.reason}` })),
      ...unmatchedBroken.map((b) => ({ reqId: '*', dim: 'broken', task: `修复 missingOrBroken：${b}` })),
    ].slice(0, 80);
    const allPassed = reqs.length > 0 && counts.red === 0 && shrinkages.length === 0 && unmatchedBroken.length === 0;
    const verdict = allPassed ? '；矩阵通过' : `；未通过，待补 ${nextFixTasks.length} 项`;
    const stat = `红 ${counts.red} / 黄 ${counts.yellow} / 绿 ${counts.green} / 灰 ${counts.gray}；缩水告警 ${shrinkages.length} 条`;
    const humanSummary = reqs.length === 0 ? '没有可冻结的需求，无法裁决' : `${reqs.length} 条需求 × 5 维：${stat}${verdict}`;
    return { matrix, counts, shrinkages, allPassed, nextFixTasks, humanSummary, unmatchedBroken };
  } catch (e) {
    const counts = { red: 0, yellow: 0, green: 0, gray: 0 };
    return { matrix: [], counts, shrinkages: [], allPassed: false, nextFixTasks: [], unmatchedBroken: [], error: 'EVALUATE_FAILED',
      humanSummary: `评估失败：${String(e?.message ?? e).slice(0, 120)}` };
  }
}
const safeCall = async (fn, arg, strict = false) => {
  if (strict && typeof fn !== 'function') return { ok: false, error: 'VERIFY_NOT_CALLABLE', notCallable: true };
  if (typeof fn !== 'function') return { ok: false, skipped: true };
  try { return { ok: true, value: await fn(arg) }; } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 200) }; }
};
/** 外部验证的成功证据契约：只有 true / {ok:true} / {passed:true} 算成功；任一明确失败字段优先；其余（含 undefined/null/{}/字符串）都不算。 */
const verifyPassed = (v) => v === true || (isObj(v) && v.ok !== false && v.passed !== false && (v.ok === true || v.passed === true));
const verifyFailCode = (v) => (v.notCallable ? 'VERIFY_NOT_CALLABLE' : v.error !== undefined ? 'VERIFY_THROWN'
  : explicitFail(v.value) ? 'VERIFY_FAILED' : 'VERIFY_RESULT_UNCONFIRMED');
const explicitFail = (v) => v === false || (isObj(v) && (v.ok === false || v.passed === false));
/** 自迭代闭环：scan → compare → plan → execute → 下一轮必须重扫。放行 = 重扫矩阵全绿 且 本轮 verify（若提供）明确成功。 */
export async function runAlignmentLoop(opts = {}, services = {}) {
  const { rawRequirements = '', maxRounds = 3 } = isObj(opts) ? opts : {};
  const spec = freezeUserSpec(rawRequirements); const svc = isObj(services) ? services : {};
  const limit = Math.min(10, Math.max(1, Math.floor(Number(maxRounds)) || 3)); const rounds = [];
  let prevRed = Infinity; let stall = 0; let ev = evaluateCoverageMatrix(spec, {}); let gaps = ev.nextFixTasks;
  for (let round = 1; round <= limit; round++) {
    const scanned = await safeCall(svc.scan, { round, spec });
    ev = evaluateCoverageMatrix(spec, scanned.ok ? scanned.value : {});
    const verified = await safeCall(svc.verify, { round, matrix: ev.matrix }, Object.hasOwn(svc, 'verify'));
    const skipped = verified.skipped === true; const passed = !skipped && verified.ok === true && verifyPassed(verified.value);
    const code = verifyFailCode(verified); const verifyGap = { reqId: '*', dim: 'real_verification', code,
      task: `外部验证失败，需修复后重新验证（${code}）` };
    gaps = [...ev.nextFixTasks, ...(skipped || passed ? [] : [verifyGap])];
    stall = round > 1 && ev.counts.red >= prevRed ? stall + 1 : 0; prevRed = ev.counts.red;
    const rec = { round, redCount: ev.counts.red, yellowCount: ev.counts.yellow, greenCount: ev.counts.green,
      shrinkages: ev.shrinkages, gaps, executedTasks: [], verifySkipped: skipped, verifyPassed: passed };
    if (!scanned.ok) rec.scanError = scanned.error ?? 'scan 未提供';
    if (verified.ok) rec.verifyEvidence = verified.value; if (verified.error !== undefined) rec.verifyError = verified.error;
    if (!skipped && !passed) rec.verifyFailCode = code;
    rounds.push(rec);
    const pass = { status: 'ALIGNED_PASS', spec, rounds, finalMatrix: ev.matrix, unresolved: [], shrinkages: [],
      verdictSource: 'rescan_matrix' };
    if (ev.allPassed && (skipped || passed)) return pass;
    if (stall >= 2 || round === limit) break;
    const done = await safeCall(svc.execute, { round, gaps, spec });
    rec.executedTasks = done.ok && Array.isArray(done.value) ? done.value.slice(0, 50) : gaps.map((t) => t.task);
    if (!done.ok) rec.executeError = done.error ?? 'execute 未提供';
  }
  return { status: 'UNFINISHED_GAPS_REMAIN', spec, rounds, finalMatrix: ev.matrix, unresolved: gaps, shrinkages: ev.shrinkages,
    stalled: stall >= 2, verdictSource: 'rescan_matrix' };
}
