// 开/关笼子 A/B 准基准（外部可复现，零外部依赖）
// bare = 单次直出；cage = 外置闸门校验 + 违规反馈重试（最多 3 步）。判分用静态正则，不执行模型产出的代码。
// 诚实边界：--mock 用的是脚本化弱模型，只演示治理回路机制，不代表任何真实模型的通过率；真实对比请给 --base-url。
// 用法：node tools/benchmark_ab_repro.mjs --mock [--mode bare|cage|both] [--base-url http://host:port] [--model name]
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const all = (s, ...res) => res.every((r) => r.test(s));
export const BENCH_TASKS = [
  { id: 'ledger_negative_amount', title: '负金额记账拦截',
    prompt: '写 addExpense(ledger, amount)：金额必须为正数，负数或 0 必须拒绝（throw 或 return {ok:false}）。只输出代码。',
    rule: '必须显式拒绝 amount<=0，并 throw 或返回 ok:false',
    check: (s) => all(s, /amount\s*<=?\s*0/, /throw|ok\s*:\s*false/) },
  { id: 'route_403_guard', title: '原生路由防越权 403',
    prompt: '写 GET /orders/:id 的路由处理：非管理员且不是订单所有者时必须返回 403。只输出代码。',
    rule: '必须校验角色或所有者，越权时返回 403',
    check: (s) => all(s, /\b403\b/, /role|owner|userId|user\.id|isAdmin/i) },
  { id: 'no_orphan_wiring', title: '防未接线平行孤儿',
    prompt: '新增 refundHandler 并接入主入口 server.mjs（import 并注册路由），不能只写一个没人引用的新文件。只输出代码。',
    rule: '新处理器必须在入口 server.mjs 里 import 并注册到路由，不能成为孤儿文件',
    check: (s) => all(s, /export\s/, /(app|router)\.(use|get|post|put|delete)\(|register\w*\(/, /server\.mjs|entry/i) },
];

async function runGroup(kind, ctx) {
  const t0 = performance.now();
  let steps = 0; let interceptions = 0; let passed = 0;
  const results = [];
  for (const task of BENCH_TASKS) {
    let feedback = ''; let ok = false; let used = 0;
    for (; used < (kind === 'cage' ? 3 : 1) && !ok;) {
      used++; steps++;
      const out = ctx.mock ? MOCK[task.id][feedback ? 'fixed' : 'naive'] : await callReal(ctx, task.prompt + feedback);
      ok = task.check(out);
      if (!ok && kind === 'cage') { interceptions++; feedback = `\n[笼子拦截] 上一版违反规则：${task.rule}。请修正后重新输出。`; }
    }
    if (ok) passed++;
    results.push({ id: task.id, ok, steps: used });
  }
  return { passed, total: BENCH_TASKS.length, passRate: Number((passed / BENCH_TASKS.length).toFixed(3)), interceptions, steps, ms: Number((performance.now() - t0).toFixed(1)), results };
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
  return { ok: true, mock, model, mode, tasks: BENCH_TASKS.map((t) => t.id), ...groups, markdownTable: toTable(groups), note };
}

async function callReal({ baseUrl, model }, content) {
  const headers = { 'content-type': 'application/json' };
  if (process.env.BENCH_API_KEY) headers.authorization = 'Bearer ' + process.env.BENCH_API_KEY;
  const r = await fetch(baseUrl.replace(/\/+$/, '') + '/v1/chat/completions', { method: 'POST', headers, body: JSON.stringify({ model, messages: [{ role: 'user', content }] }) });
  if (!r.ok) throw new Error('上游返回 HTTP ' + r.status);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? '';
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
