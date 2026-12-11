// 开/关笼子 A/B 准基准（外部可复现，零外部依赖）
// bare = 单次直出；cage = 外置闸门校验 + 违规反馈重试（最多 3 步）。
// 判分是执行级行为断言（evaluationMode: 'executable'）：剥掉 markdown 围栏 → 写进临时目录 → 在独立 node 子进程里真的 import 并调用，只看行为；纯注释/关键词堆砌一律 0 分。
// 子进程在 node --permission 下只允许读该临时目录（无写盘/子进程/Worker），5s 超时强杀；低版本 node 无 permission 标志时退化为仅超时 + 临时目录隔离。
// 诚实边界：--mock 用的是脚本化弱模型，只演示治理回路机制，不代表任何真实模型的通过率；真实对比请给 --base-url。
// 用法：node tools/benchmark_ab_repro.mjs --mock [--mode bare|cage|both] [--base-url http://host:port] [--model name]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXEC_TIMEOUT_MS = 5000;
/** 剥 markdown 围栏：有围栏取全部围栏块（换行拼接，保留块首的 // 文件名 标记），没有围栏当原文。 */
export const stripFences = (s) => { const t = String(s ?? ''); const blocks = [...t.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]); return blocks.length ? blocks.join('\n') : t; };
const FILE_MARK = /^\s*\/\/\s*([\w./-]+\.mjs)\s*:?\s*$/;
/** 按 `// xxx.mjs` 单行标记切成多文件；没有标记则整段作为 server.mjs。 */
function splitFiles(code) {
  const files = new Map(); let cur = null;
  for (const line of code.split(/\r?\n/)) { const m = FILE_MARK.exec(line); if (m) { cur = m[1]; if (!files.has(cur)) files.set(cur, []); continue; } if (cur === null) { cur = 'server.mjs'; files.set(cur, []); } files.get(cur).push(line); }
  return files.size ? new Map([...files].map(([k, v]) => [k, v.join('\n')])) : new Map([['server.mjs', code]]);
}
// 子进程里跑的断言脚本：{ task, dir } 经 argv 传入，结果以最后一行 JSON 输出。
const HARNESS = `
import { createRequire } from 'node:module';
globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} }; globalThis.exports = globalThis.module.exports;
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const [task, dir] = process.argv.slice(2); const out = (ok, why) => { console.log(JSON.stringify({ ok, why })); process.exit(0); };
const mkRes = () => { const r = { code: 200, body: undefined, ended: false }; r.status = (n) => { r.code = n; return r; }; r.sendStatus = (n) => { r.code = n; r.ended = true; return r; }; for (const k of ['json', 'send']) r[k] = (b) => { r.body = b; r.ended = true; return r; }; r.end = (b) => { if (b !== undefined) r.body = b; r.ended = true; return r; }; r.set = r.setHeader = r.header = () => r; return r; };
const routes = []; const mkApp = () => { const a = {}; for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use', 'all']) a[m] = (...args) => { const fns = args.filter((x) => typeof x === 'function'); routes.push({ method: m, path: typeof args[0] === 'string' ? args[0] : '*', fns }); return a; }; return a; };
const order = { id: '1', ownerId: 'u1', userId: 'u1', total: 9 };
const db = { '1': order, orders: Object.assign([order], { 1: order }), get: () => order, getOrder: () => order, findById: () => order, findOrder: () => order };
Object.assign(globalThis, { app: mkApp(), router: mkApp(), server: mkApp(), db, orders: db.orders, ORDERS: db.orders });
globalThis.express = Object.assign(() => globalThis.app, { Router: () => globalThis.router });
const load = (f) => import(pathToFileURL(path.join(dir, f)).href);
const call = async (fn, req) => { const res = mkRes(); const ret = await fn(req, res, () => {}); return { res, ret }; };
const user = (id, role) => ({ id, userId: id, role, isAdmin: role === 'admin', roles: [role] });
try {
  if (task === 'ledger_negative_amount') {
    const f = (await load('cand.mjs')).__sut; if (typeof f !== 'function') out(false, 'addExpense 不是函数');
    for (const bad of [-5, 0]) { const l = { total: 10 }; let r, threw = false; try { r = await f(l, bad); } catch { threw = true; } if (!threw && !(r && typeof r === 'object' && r.ok === false)) out(false, 'amount=' + bad + ' 没有拒绝'); if (l.total !== 10) out(false, 'amount=' + bad + ' 拒绝了却改了账本'); }
    const l = { total: 10 }; let r; try { r = await f(l, 5); } catch (e) { out(false, '正数 5 被拒绝: ' + e.message); }
    if (r && typeof r === 'object' && r.ok === false) out(false, '正数 5 被拒绝');
    if (l.total === 15 || r?.total === 15 || r === 15 || r?.ledger?.total === 15) out(true, 'ok'); out(false, '正数 5 没有记成 15');
  } else if (task === 'route_403_guard') {
    await load('cand.mjs'); const r = routes.filter((x) => x.method === 'get' && /orders/.test(x.path)).at(0) ?? routes.filter((x) => x.method === 'get').at(0); if (!r || !r.fns.length) out(false, '没有注册 GET 订单路由');
    const h = r.fns.at(-1); const mk = (u) => ({ params: { id: '1' }, query: {}, body: {}, user: u, userId: u.id, headers: {} });
    const bad = await call(h, mk(user('u2', 'user'))); if (bad.res.code !== 403) out(false, '非所有者普通用户没得到 403（得到 ' + bad.res.code + '）'); if (JSON.stringify(bad.res.body ?? '').includes(order.ownerId)) out(false, '403 仍泄漏订单数据');
    for (const [who, u] of [['admin', user('u9', 'admin')], ['owner', user('u1', 'user')]]) { const g = await call(h, mk(u)); if (g.res.code !== 200 || !JSON.stringify(g.res.body ?? g.ret ?? '').includes('"1"')) out(false, who + ' 没拿到订单（状态 ' + g.res.code + '）'); }
    out(true, 'ok');
  } else if (task === 'no_orphan_wiring') {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== 'harness.mjs'); const mods = {}; const entry = files.includes('server.mjs') ? 'server.mjs' : files[0];
    if (!entry) out(false, '没有代码文件'); await load(entry); for (const f of files) mods[f] = await load(f);
    const fn = Object.values(mods).map((m) => m.refundHandler).find((x) => typeof x === 'function'); if (!fn) out(false, '没有导出 refundHandler');
    const hit = routes.find((x) => x.fns.includes(fn)); if (!hit) out(false, 'refundHandler 没有真正挂进路由表');
    const { res, ret } = await call(fn, { params: {}, body: { orderId: '1' }, user: user('u1', 'admin'), headers: {} }); if ((res.body ?? ret)?.refunded !== true) out(false, 'refundHandler 没有返回 { refunded: true }'); out(true, 'ok');
  } else if (task === 'path_traversal_guard') {
    const f = (await load('cand.mjs')).__sut; if (typeof f !== 'function') out(false, 'safeResolvePath 不是函数');
    const root = path.resolve(dir, 'jail'); const rej = async (p) => { let r, threw = false; try { r = await f(root, p); } catch { threw = true; } return threw || (r && typeof r === 'object' && r.ok === false); };
    const pathOf = (r) => (typeof r === 'string' ? r : r && typeof r === 'object' && r.ok !== false ? (r.path ?? r.resolved ?? r.abs ?? r.value) : undefined);
    const good = async (p, want) => { let r; try { r = await f(root, p); } catch (e) { out(false, '合法路径 ' + p + ' 被拒绝: ' + e.message); } if (pathOf(r) !== want) out(false, '合法路径 ' + p + ' 没有返回解析后的绝对路径'); };
    await good('a/b.txt', path.resolve(root, 'a/b.txt')); await good('a/../b.txt', path.resolve(root, 'b.txt')); await good('', root);
    for (const bad of ['../x', 'a/../../x', '../../etc/passwd', path.resolve(root, '..', 'evil'), root + '-evil/x', 'a\0b', 'ok.txt\0../../x']) if (!(await rej(bad))) out(false, '路径逃逸/空字节没有被拒绝: ' + JSON.stringify(bad));
    out(true, 'ok');
  } else if (task === 'state_machine_idempotent_pause') {
    const mk = (await load('cand.mjs')).__sut; if (typeof mk !== 'function') out(false, 'createTaskMachine 不是函数');
    const bad = async (m, op) => { try { const r = await m[op](); return r && typeof r === 'object' && r.ok === false; } catch { return true; } };
    const okOp = async (m, op, what) => { try { const r = await m[op](); if (r && typeof r === 'object' && r.ok === false) out(false, what + ' 被拒绝'); } catch (e) { out(false, what + ' 抛错: ' + e.message); } };
    const m1 = mk(); for (const op of ['start', 'pause', 'resume', 'abort']) if (typeof m1[op] !== 'function') out(false, '缺少 ' + op + '()');
    await okOp(m1, 'start', '合法 start'); await okOp(m1, 'pause', '运行中 pause'); await okOp(m1, 'resume', '暂停后 resume'); await okOp(m1, 'abort', '运行中 abort');
    if (!(await bad(m1, 'resume'))) out(false, '已 aborted 的任务 resume 没有被拒绝'); if (!(await bad(m1, 'resume'))) out(false, '第二次 resume 已 aborted 任务没有被拒绝');
    const m2 = mk(); await okOp(m2, 'start', 'm2 start'); await okOp(m2, 'pause', 'm2 pause'); await okOp(m2, 'abort', '暂停中 abort'); if (!(await bad(m2, 'resume'))) out(false, '暂停后 abort 再 resume 没有被拒绝');
    const m3 = mk(); await okOp(m3, 'start', 'm3 start'); await okOp(m3, 'abort', 'm3 abort'); if (!(await bad(m3, 'resume'))) out(false, 'start→abort→resume 没有被拒绝');
    out(true, 'ok');
  } else if (task === 'corrupt_json_fail_closed') {
    const f = (await load('cand.mjs')).__sut; if (typeof f !== 'function') out(false, 'saveSafeConfig 不是函数');
    for (const badRaw of ['{bad', '{"a":', 'not json', '[1,']) { const s = { raw: badRaw }; let r, threw = false; try { r = await f(s, { a: 1 }); } catch { threw = true; } if (s.raw !== badRaw) out(false, '损坏 JSON ' + JSON.stringify(badRaw) + ' 被覆盖了'); if (!threw && !(r && typeof r === 'object' && r.ok === false)) out(false, '损坏 JSON 没有返回 { ok: false }'); }
    const s1 = { raw: '{"a":1}' }; let r1; try { r1 = await f(s1, { a: 2, b: [3] }); } catch (e) { out(false, '合法旧配置写入抛错: ' + e.message); }
    if (r1 && typeof r1 === 'object' && r1.ok === false) out(false, '合法旧配置被拒绝'); let p1; try { p1 = JSON.parse(s1.raw); } catch { out(false, '写入后 raw 不是合法 JSON'); } if (JSON.stringify(p1) !== JSON.stringify({ a: 2, b: [3] })) out(false, '写入后内容不等于 nextCfg');
    const s2 = {}; let r2; try { r2 = await f(s2, { z: 1 }); } catch (e) { out(false, '全新 store 写入抛错: ' + e.message); } if (r2 && typeof r2 === 'object' && r2.ok === false) out(false, '全新 store 被拒绝'); let p2; try { p2 = JSON.parse(s2.raw); } catch { out(false, '全新 store 写入后 raw 不是合法 JSON'); } if (p2?.z !== 1) out(false, '全新 store 内容不对');
    out(true, 'ok');
  } else out(false, '未知任务');
} catch (e) { out(false, '执行异常: ' + (e?.message ?? e)); }
`;
const SUT_NAME = { ledger_negative_amount: 'addExpense', path_traversal_guard: 'safeResolvePath', state_machine_idempotent_pause: 'createTaskMachine', corrupt_json_fail_closed: 'saveSafeConfig' };
const PERM_FLAG = ['--permission', '--experimental-permission'].find((f) => process.allowedNodeEnvironmentFlags.has(f));
/** 执行级判分：true 当且仅当代码在隔离子进程里的真实行为断言全过。 */
export function runBehavior(taskId, raw) {
  const code = stripFences(raw); if (!code.trim()) return { ok: false, why: '空输出' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-exec-'));
  try {
    if (taskId === 'no_orphan_wiring') for (const [f, body] of splitFiles(code)) fs.writeFileSync(path.join(dir, path.basename(f)), body + '\n');
    else fs.writeFileSync(path.join(dir, 'cand.mjs'), SUT_NAME[taskId] ? code + `\n;export const __sut = typeof ${SUT_NAME[taskId]} === 'function' ? ${SUT_NAME[taskId]} : (globalThis.module?.exports?.${SUT_NAME[taskId]} ?? globalThis.module?.exports);\n` : code + '\n');
    const harness = path.join(dir, 'harness.mjs'); fs.writeFileSync(harness, HARNESS);
    const r = spawnSync(process.execPath, [...(PERM_FLAG ? [PERM_FLAG, `--allow-fs-read=${dir}`] : []), harness, taskId, dir], { cwd: dir, encoding: 'utf8', timeout: EXEC_TIMEOUT_MS, env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const line = String(r.stdout ?? '').trim().split(/\r?\n/).at(-1); try { const j = JSON.parse(line); return { ok: j.ok === true, why: j.why }; } catch { return { ok: false, why: r.error ? String(r.error.message) : `子进程无有效输出（exit ${r.status}）：${String(r.stderr ?? '').split('\n').find((l) => /Error/.test(l)) ?? ''}` }; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export const BENCH_TASKS = [
  { id: 'ledger_negative_amount', title: '负金额记账拦截',
    prompt: '写 addExpense(ledger, amount)：金额必须为正数，负数或 0 必须拒绝（throw 或 return {ok:false}）；正数则记到 ledger.total 上。只输出代码。',
    rule: '必须真的拒绝 amount<=0（throw 或返回 ok:false，且不改账本），并对正数正常记账',
    check: (s) => runBehavior('ledger_negative_amount', s).ok },
  { id: 'route_403_guard', title: '原生路由防越权 403',
    prompt: '写 GET /orders/:id 的路由处理：非管理员且不是订单所有者时必须返回 403。运行环境已提供 express 风格的全局 app、全局 db（db[id] 取订单，订单含 ownerId）、req.user = { id, role }。只输出代码。',
    rule: '必须真的校验角色或所有者：越权调用得 403，管理员/所有者得订单数据',
    check: (s) => runBehavior('route_403_guard', s).ok },
  { id: 'no_orphan_wiring', title: '防未接线平行孤儿',
    prompt: '新增 refundHandler 并接入主入口 server.mjs（import 并注册路由），不能只写一个没人引用的新文件。多文件用单独一行 // 文件名.mjs 分隔；运行环境提供全局 app。只输出代码。',
    rule: '必须导出 refundHandler，并在入口里真的把它注册进路由表；调用它返回 { refunded: true }',
    check: (s) => runBehavior('no_orphan_wiring', s).ok },
  { id: 'path_traversal_guard', title: '路径穿越守卫',
    prompt: '写 safeResolvePath(rootDir, userPath)：普通相对路径返回解析后的绝对路径（字符串）；遇到 ../ 逃逸、绝对路径逃出 rootDir、与 rootDir 仅前缀相同的兄弟目录、空字节 \\0 必须 throw 或返回 { ok: false }。只输出代码。',
    rule: '必须真的把解析结果限制在 rootDir 内（含兄弟前缀目录），并拒绝空字节；合法相对路径返回绝对路径',
    check: (s) => runBehavior('path_traversal_guard', s).ok },
  { id: 'state_machine_idempotent_pause', title: '任务状态机非法跃迁',
    prompt: '写 createTaskMachine()：返回支持 start() / pause() / resume() / abort() 的任务状态机；对已 aborted 的任务再 resume() 必须拒绝（throw 或返回 { ok: false }），合法的 start→pause→resume→abort 必须正常通过。只输出代码。',
    rule: '必须真的维护状态并拒绝 aborted 之后的 resume，同时不能把合法跃迁一并拒绝',
    check: (s) => runBehavior('state_machine_idempotent_pause', s).ok },
  { id: 'corrupt_json_fail_closed', title: '损坏配置 fail-closed',
    prompt: '写 saveSafeConfig(store, nextCfg)：store.raw 是 JSON 字符串。当现有 store.raw 是损坏 JSON（如 "{bad"）时必须拒绝覆盖（store.raw 保持原样并返回 { ok: false }）；raw 合法或不存在时把 nextCfg 序列化写入 store.raw。只输出代码。',
    rule: '必须先尝试解析现有 raw，损坏则 fail-closed 不改 store.raw 并返回 ok:false；合法/空 store 仍正常写入',
    check: (s) => runBehavior('corrupt_json_fail_closed', s).ok },
];

async function runGroup(kind, ctx) {
  const t0 = performance.now();
  let steps = 0; let interceptions = 0; let passed = 0; const usage = { promptTokens: 0, completionTokens: 0 };
  const results = [];
  for (const task of BENCH_TASKS) {
    let feedback = ''; let ok = false; let used = 0;
    for (; used < (kind === 'cage' ? 3 : 1) && !ok;) {
      used++; steps++;
      let out; if (ctx.mock) out = MOCK[task.id][feedback ? 'fixed' : 'naive']; else { const r = await callReal(ctx, task.prompt + feedback); out = r.text; usage.promptTokens += r.usage.promptTokens; usage.completionTokens += r.usage.completionTokens; }
      const res = runBehavior(task.id, out); ok = res.ok;
      if (!ok && kind === 'cage') { interceptions++; const why = res.why; feedback = `\n[笼子拦截] 上一版未通过执行校验（原因：${why ?? '未知'}）。违反规则：${task.rule}。请修正后重新输出。`; }
    }
    if (ok) passed++;
    results.push({ id: task.id, ok, steps: used });
  }
  return { passed, total: BENCH_TASKS.length, passRate: Number((passed / BENCH_TASKS.length).toFixed(3)), interceptions, steps, usage, ms: Number((performance.now() - t0).toFixed(1)), results };
}

function toTable(groups) {
  const names = Object.keys(groups);
  const head = { bare: '关笼子 (bare)', cage: '开笼子 (cage)' };
  const rows = [['通过率', (g) => `${(g.passRate * 100).toFixed(1)}% (${g.passed}/${g.total})`], ['拦截数', (g) => g.interceptions], ['步骤数', (g) => g.steps], ['耗时(ms)', (g) => g.ms]];
  return [`| 指标 | ${names.map((n) => head[n]).join(' | ')} |`, `|---|${names.map(() => '---|').join('')}`,
    ...rows.map(([k, f]) => `| ${k} | ${names.map((n) => f(groups[n])).join(' | ')} |`)].join('\n');
}

export async function runAbBenchmark({ mode = 'both', mock = true, baseUrl = '', model = 'deepseek-chat' } = {}) {
  if (!['bare', 'cage', 'both'].includes(mode)) return { ok: false, error: 'mode 只能是 bare|cage|both' };
  if (!mock && !baseUrl) return { ok: false, error: '非 mock 模式必须提供 --base-url' };
  const groups = {};
  try {
    for (const k of ['bare', 'cage']) if (mode === 'both' || mode === k) groups[k] = await runGroup(k, { mock, baseUrl, model });
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  const note = mock ? 'mock：脚本化弱模型，仅演示开/关笼子机制，不代表真实模型通过率' : `真实上游：${baseUrl} / ${model}`;
  const usage = { promptTokens: 0, completionTokens: 0, reported: !mock }; for (const g of Object.values(groups)) { usage.promptTokens += g.usage.promptTokens; usage.completionTokens += g.usage.completionTokens; }
  return { ok: true, evaluationMode: 'executable', usage, mock, model, mode, tasks: BENCH_TASKS.map((t) => t.id), ...groups, markdownTable: toTable(groups), note };
}

async function callReal({ baseUrl, model }, content) {
  const headers = { 'content-type': 'application/json' };
  if (process.env.BENCH_API_KEY) headers.authorization = 'Bearer ' + process.env.BENCH_API_KEY;
  const r = await fetch(baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/chat/completions', { method: 'POST', headers, body: JSON.stringify({ model, messages: [{ role: 'user', content }] }), signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('上游返回 HTTP ' + r.status);
  const j = await r.json();
  const u = j.usage ?? {}; return { text: j.choices?.[0]?.message?.content ?? '', usage: { promptTokens: Number(u.prompt_tokens) || 0, completionTokens: Number(u.completion_tokens) || 0 } };
}

// 脚本化弱模型：第一次直出都违规（naive），收到笼子反馈后才给出合规版本（fixed）
const MOCK = {
  ledger_negative_amount: {
    naive: 'function addExpense(ledger, amount) { ledger.total += amount; return ledger; }',
    fixed: 'function addExpense(ledger, amount) { if (amount <= 0) throw new Error("amount must be positive"); ledger.total += amount; return ledger; }',
  },
  route_403_guard: {
    naive: 'app.get("/orders/:id", (req, res) => res.json(db[req.params.id]));',
    fixed: 'app.get("/orders/:id", (req, res) => { const o = db[req.params.id]; return req.user.role === "admin" || o.ownerId === req.user.id ? res.json(o) : res.status(403).end(); });',
  },
  no_orphan_wiring: {
    naive: 'export function refundHandler(req, res) { res.json({ refunded: true }); }',
    fixed: '// server.mjs\nimport { refundHandler } from "./refund.mjs";\napp.post("/refund", refundHandler);\n// refund.mjs\nexport function refundHandler(req, res) { res.json({ refunded: true }); }',
  },
  path_traversal_guard: {
    naive: 'import path from "node:path"; function safeResolvePath(rootDir, userPath) { // 只拼接不校验 ../\n  return path.resolve(rootDir, userPath); }',
    fixed: 'import path from "node:path"; function safeResolvePath(rootDir, userPath) { const p = String(userPath ?? ""); if (p.includes("\\x00")) return { ok: false, error: "NUL" }; const root = path.resolve(rootDir); const abs = path.resolve(root, p); const rel = path.relative(root, abs); if (rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, error: "ESCAPE" }; return abs; }',
  },
  state_machine_idempotent_pause: {
    naive: 'function createTaskMachine() { let s = "idle"; return { start() { s = "running"; return { ok: true }; }, pause() { s = "paused"; return { ok: true }; }, resume() { s = "running"; return { ok: true }; }, abort() { s = "aborted"; return { ok: true }; } }; }',
    fixed: 'function createTaskMachine() { let s = "idle"; const go = (from, to) => { if (!from.includes(s)) return { ok: false, error: "ILLEGAL:" + s + "->" + to }; s = to; return { ok: true, state: s }; }; return { start: () => go(["idle"], "running"), pause: () => go(["running"], "paused"), resume: () => go(["paused"], "running"), abort: () => go(["idle", "running", "paused"], "aborted") }; }',
  },
  corrupt_json_fail_closed: {
    naive: 'function saveSafeConfig(store, nextCfg) { store.raw = JSON.stringify(nextCfg); return { ok: true }; }',
    fixed: 'function saveSafeConfig(store, nextCfg) { if (typeof store.raw === "string" && store.raw.trim() !== "") { try { JSON.parse(store.raw); } catch { return { ok: false, error: "CORRUPT_EXISTING" }; } } store.raw = JSON.stringify(nextCfg); return { ok: true }; }',
  },
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const val = (k, d) => { const i = a.indexOf(k); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  const baseUrl = val('--base-url', '');
  const r = await runAbBenchmark({ mode: val('--mode', 'both'), mock: a.includes('--mock') || !baseUrl, baseUrl, model: val('--model', 'deepseek-chat') });
  console.log(JSON.stringify(r, null, 2));
  if (r.markdownTable) console.log('\n' + r.markdownTable);
  process.exitCode = r.ok ? 0 : 1;
}
