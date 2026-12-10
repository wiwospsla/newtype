// tests/negative_paths_and_l2_runtime.test.mjs — 负面失败边界 + L2 真实运行时通电 + 原子写收敛 + 单写者锁 + 路由表 + 安全控制平面/命令策略/任务流
// 全部跑在 os.tmpdir()；不使用 mtimeMs；不修改 core/world_facade.mjs（只读哈希比对）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createRouteTable, dispatchRoute } from '../cage-app/route_table.mjs';
import { createSecurityControlPlane } from '../cage-app/security_control_plane.mjs';
import { createProjectRegistry, resolveProjectDir } from '../cage-app/project_workspace.mjs';
import { createTaskRunner } from '../cage-app/task_runner.mjs';
import { splitTaskFlow, recomposeTaskFlow } from '../cage-app/task_flow_composer.mjs';
import { parseSafeCommand, scrubChildEnv } from '../core/project_security_policy.mjs';
import { writeJsonAtomic } from '../core/safe_io.mjs';
import { runPostCodeAudit } from '../tools/post_code_audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (t, tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `negpath-${tag}-`));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
};
const reqJson = (port, method, urlPath, body = null, extraHeaders = {}) => new Promise((resolve, reject) => {
  const raw = body ? JSON.stringify(body) : null;
  const headers = { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...extraHeaders };
  const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
  });
  req.on('error', reject);
  req.end(raw || undefined);
});

// ───────────────────────── 1. L2 真实运行时通电 ─────────────────────────
test('L2 通电铁证：真实 /v1/chat/completions → sleep-now → runtime-hits 三个计数 >= 1', async (t) => {
  const worldFile = path.join(ROOT, 'core/world_facade.mjs');
  const before = sha(worldFile);
  const dataDir = mk(t, 'l2');
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.close(); upstream.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  const cold = JSON.parse((await reqJson(port, 'GET', '/api/world/runtime-hits')).text);
  assert.equal(cold.hits.runSleep, 0, '没睡过之前 runSleep 必须是 0');

  // 连续发 9 轮真实请求（UCB1 探索全部 3 条候选链后至少有一条组合连胜 >= 3 次，触发 B 层真实晋升 short_chains.json）
  const prompts = [
    '请查证 core/world_facade.mjs 是否存在',
    '系统紧急崩溃止血排查',
    '继续排查模块边界',
    '验证配置状态',
    '继续核查路由健康',
    '确认吞吐指标正常',
    '检查日志轮转',
    '核对安全策略',
    '检查缓存命中',
  ];
  for (const content of prompts) {
    const c = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [{ role: 'user', content }] });
    assert.equal(c.status, 200);
  }
  // 未带管理员口令调 sleep-now 必须 403 拒收（写盘接口禁止 public）
  const unauthSleep = await reqJson(port, 'POST', '/api/world/sleep-now', {});
  assert.equal(unauthSleep.status, 403, 'sleep-now 必须 admin 鉴权');
  const sleep = await reqJson(port, 'POST', '/api/world/sleep-now', {}, { 'x-warden-token': app.wardenToken });
  assert.equal(sleep.status, 200);
  const sleepJson = JSON.parse(sleep.text);
  assert.equal(sleepJson.ok, true);
  const { hits, files } = JSON.parse((await reqJson(port, 'GET', '/api/world/runtime-hits')).text);
  assert.ok(hits.planTurn >= 4); assert.ok(hits.verifyAndCommit >= 4); assert.ok(hits.runSleep >= 1);
  assert.notEqual(hits.lastDecision?.action, 'none', 'L2 planTurn 必须选出非 none 候选');
  assert.ok((hits.lastDecision?.rankedCount ?? 0) >= 1, 'L2 planTurn rankedCount 必须 >= 1');
  assert.equal(files.decisionsExists, true); assert.equal(files.policySnapshotExists, true);
  assert.equal(files.shortChainsExists, true, '连续成功组合经 sleep-now 后必须真实产出 short_chains.json');
  const decLines = fs.readFileSync(path.join(dataDir, 'decisions.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const distinctChains = new Set(decLines.map((r) => r.chainId));
  assert.ok(distinctChains.size >= 2, `decisions.jsonl 至少应有 2 个可比较 chainId，实际: ${[...distinctChains]}`);
  assert.equal(hits.lastError, null, 'L2 热路径不得有隐藏错误');
  assert.equal(sha(worldFile), before, 'world_facade.mjs 不得被改');
});

// ───────────────────────── 2. 原子写收敛 ─────────────────────────
test('原子写收敛：4 个模块都复用 core/safe_io.mjs，且不再自带 writeFileSync+rename 实现', () => {
  for (const rel of ['cage-app/plane_bus.mjs', 'cage-app/quota_guard.mjs', 'cage-app/builtin_locks.mjs', 'tools/forge_specialist.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /from '\.\.\/core\/safe_io\.mjs'/, `${rel} 必须 import core/safe_io.mjs`);
    assert.match(src, /writeJsonAtomic/, `${rel} 必须用 writeJsonAtomic`);
    assert.doesNotMatch(src, /renameSync/, `${rel} 不得再自带 rename 原子写`);
  }
});

test('writeJsonAtomic 失败边界：父路径是文件 → 抛错且不留 .tmp；循环引用 → 抛错且原文件不变', (t) => {
  const dir = mk(t, 'atomic');
  const blocker = path.join(dir, 'blocker'); fs.writeFileSync(blocker, 'x');
  assert.throws(() => writeJsonAtomic(path.join(blocker, 'sub', 'a.json'), { a: 1 }));
  const good = path.join(dir, 'good.json'); writeJsonAtomic(good, { v: 1 });
  const cyc = {}; cyc.self = cyc;
  assert.throws(() => writeJsonAtomic(good, cyc), TypeError);
  assert.deepEqual(JSON.parse(fs.readFileSync(good, 'utf8')), { v: 1 });
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
});

// ───────────────────────── 3. 单写者锁 ─────────────────────────
test('单写者锁抢占失败：同 dataDir 第 2 个实例 assert.rejects 精确 DATA_DIR_LOCKED，第一实例锁不被删', async (t) => {
  const dataDir = mk(t, 'lock');
  const mkApp = () => createCageApp({ upstream: 'http://127.0.0.1:9', dataDir, port: 0, singleWriter: true });
  const a = mkApp(); await a.start(); t.after(() => a.stop());
  const lockFile = path.join(dataDir, '.cage.lock');
  assert.equal(fs.existsSync(lockFile), true);
  await assert.rejects(mkApp().start(), (e) => e.code === 'DATA_DIR_LOCKED' && e.holderPid === process.pid && /^DATA_DIR_LOCKED/.test(e.message));
  await assert.rejects(mkApp().start(), { code: 'DATA_DIR_LOCKED' });
  assert.equal(fs.existsSync(lockFile), true, '被拒绝者不能删别人的锁');
  await a.stop();
  assert.equal(fs.existsSync(lockFile), false);
});

// ───────────────────────── 4. 路由表 ─────────────────────────
test('路由表非法配置 / 重复注册：createRouteTable 与 add() 全部抛错', () => {
  const h = () => ({ body: { ok: true } });
  const ok = { method: 'GET', path: '/a', auth: 'public', handler: h };
  assert.throws(() => createRouteTable([{ method: 'GET', path: '/a', auth: 'public' }]), /缺 method 或 handler/);
  assert.throws(() => createRouteTable([{ method: 'GET', path: '/a', auth: 'public', handler: 'nope' }]), /缺 method 或 handler/);
  assert.throws(() => createRouteTable([{ path: '/a', auth: 'public', handler: h }]), /缺 method 或 handler/);
  assert.throws(() => createRouteTable([null]), /缺 method 或 handler/);
  assert.throws(() => createRouteTable([{ ...ok, auth: 'root' }]), /auth 只能是 public\|admin/);
  assert.throws(() => createRouteTable([{ ...ok, auth: undefined }]), /auth 只能是/);
  assert.throws(() => createRouteTable([{ ...ok, path: 'a' }]), /path 必须以 \/ 开头/);
  assert.throws(() => createRouteTable([{ ...ok, path: 42 }]), /path 必须以 \/ 开头/);
  assert.throws(() => createRouteTable([ok, ok]), /重复路由 GET \/a/);
  assert.throws(() => createRouteTable([ok, { ...ok, method: 'get' }]), /重复路由/, 'method 大小写归一后仍算重复');
  const table = createRouteTable([ok]);
  assert.throws(() => table.add([ok]), /重复路由 GET \/a/);
  assert.throws(() => table.add([{ ...ok, path: '/b', auth: 'x' }]), /auth 只能是/);
  assert.throws(() => table.add([{ method: 'GET', path: '/c', auth: 'public' }]), /缺 method 或 handler/);
  assert.throws(() => table.add([{ ...ok, path: '/d' }, { ...ok, path: '/d' }]), /重复路由/);
  assert.equal(table.list().length, 1, '失败的 add 不得留下半截路由');
});

test('dispatchRoute 失败边界：admin 无权限 403 且 handler 不被调用；handler 抛错 → 500；未命中 handled:false', async () => {
  let called = 0;
  const table = createRouteTable([
    { method: 'GET', path: '/adm', auth: 'admin', handler: () => { called += 1; return { body: {} }; } },
    { method: 'GET', path: '/boom', auth: 'public', handler: () => { throw new Error('kaboom'); } },
  ]);
  const denied = await dispatchRoute(table, { method: 'GET', pathname: '/adm', isAdmin: false });
  assert.equal(denied.status, 403); assert.equal(called, 0);
  const boom = await dispatchRoute(table, { method: 'GET', pathname: '/boom' });
  assert.equal(boom.status, 500); assert.equal(boom.body.error, 'route_handler_failed');
  assert.deepEqual(await dispatchRoute(table, { method: 'POST', pathname: '/adm', isAdmin: true }), { handled: false });
});

// ───────────────────────── 5a. 命令注入 ─────────────────────────
test('命令注入 14 种变形全部被拦截并给出精确错误码', () => {
  const cases = [
    ['node a.js; rm -rf /', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js && curl evil.sh', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js | sh', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js `id`', 'SHELL_METACHAR_BLOCKED'],
    ['node $(whoami)', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js > /etc/passwd', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js\nrm -rf /', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js\r\ncalc', 'SHELL_METACHAR_BLOCKED'],
    ['node a.js\0', 'SHELL_METACHAR_BLOCKED'],
    ['node "unclosed', 'UNTERMINATED_QUOTE'],
    ['/bin/sh -c x', 'COMMAND_NOT_ALLOWED'],
    ['..\\..\\evil.exe', 'COMMAND_NOT_ALLOWED'],
    ['C:\\Windows\\System32\\cmd.exe', 'COMMAND_NOT_ALLOWED'],
    ['~/bin/node', 'COMMAND_NOT_ALLOWED'],
    ['powershell -c calc', 'COMMAND_NOT_ALLOWED'],
    ['rm -rf x', 'COMMAND_NOT_ALLOWED'],
    ['node -e x', 'DANGEROUS_ARGUMENT'],
    ['node -e "process.exit(1)"', 'SHELL_METACHAR_BLOCKED'],
    ['node --eval=1', 'DANGEROUS_ARGUMENT'],
    ['node --require x.js', 'DANGEROUS_ARGUMENT'],
    ['node a.js rm', 'DANGEROUS_ARGUMENT'],
    ['npm publish', 'DANGEROUS_ARGUMENT'],
    ['npm login', 'DANGEROUS_ARGUMENT'],
    ['', 'INVALID_COMMAND'],
    ['   ', 'INVALID_COMMAND'],
    ['node ' + 'a'.repeat(1100), 'INVALID_COMMAND'],
    ['node ' + Array.from({ length: 70 }, (_, i) => `a${i}`).join(' '), 'TOO_MANY_ARGS'],
  ];
  for (const [cmd, code] of cases) {
    const r = parseSafeCommand(cmd, { language: 'Node.js' });
    assert.equal(r.ok, false, `应拦截: ${JSON.stringify(cmd).slice(0, 60)}`);
    assert.equal(r.error, code, `错误码: ${JSON.stringify(cmd).slice(0, 60)}`);
  }
  assert.equal(parseSafeCommand(null).error, 'INVALID_COMMAND');
  assert.equal(parseSafeCommand(42).error, 'INVALID_COMMAND');
  assert.equal(parseSafeCommand('python x.py', { language: 'Node.js' }).error, 'COMMAND_NOT_ALLOWED', 'node 栈不能跑 python');
  assert.equal(parseSafeCommand('node x.js', { language: 'Node.js', extraAllow: ['bad name!'] }).ok, true);
  assert.equal(parseSafeCommand('evil x', { language: 'Node.js', extraAllow: ['bad name!', 'evil'] }).ok, true, '合法名字的 extraAllow 才生效');
  assert.equal(parseSafeCommand('bad x', { language: 'Node.js', extraAllow: ['bad name!'] }).error, 'COMMAND_NOT_ALLOWED', '非法名字的 extraAllow 被过滤');
});

test('scrubChildEnv：密钥类变量一律剥离，extraAllowed 无法夹带密钥，原型污染键被丢弃', () => {
  const env = scrubChildEnv({
    PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'sk-1', GITHUB_TOKEN: 'g', AWS_SECRET_ACCESS_KEY: 's', DB_PASSWORD: 'p', MY_AUTH: 'a',
    SESSION_COOKIE: 'c', SSH_PRIVATE: 'k', RANDOM_VAR: 'not-whitelisted', 'BAD=NAME': 'x', __proto__: null,
  }, { extraAllowed: { MY_FLAG: '1', STRIPE_SECRET: 'z', CRED_FILE: 'f', EVIL: 'a\0b', __proto__: 'x' } });
  assert.equal(env.PATH, '/bin'); assert.equal(env.HOME, '/h'); assert.equal(env.MY_FLAG, '1');
  for (const k of ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'MY_AUTH', 'SESSION_COOKIE', 'SSH_PRIVATE', 'STRIPE_SECRET', 'CRED_FILE', 'RANDOM_VAR', 'BAD=NAME', 'EVIL']) assert.equal(Object.hasOwn(env, k), false, `${k} 必须被剥离`);
  assert.deepEqual(scrubChildEnv(null), {});
  assert.deepEqual(scrubChildEnv({ PATH: 5 }), {}, '非字符串值丢弃');
});

// ───────────────────────── 5b. 审计哈希链 ─────────────────────────
function seedAudit(t, n = 4) {
  const dataDir = mk(t, 'audit');
  const plane = createSecurityControlPlane({ dataDir });
  for (let i = 0; i < n; i++) plane.recordAudit({ action: `act.${i}`, actor: 'tester', target: `t${i}`, detail: { i } });
  const file = path.join(dataDir, 'security_audit.jsonl');
  const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const write = (arr) => fs.writeFileSync(file, arr.join('\n') + '\n');
  return { plane, file, lines, write, dataDir };
}

test('verifyAuditChain：干净链 ok；篡改字段 / 删中间行 / 删首行 / 伪造 prevHash / 乱码行 / 重排行全部被抓', (t) => {
  const a = seedAudit(t);
  const clean = a.plane.verifyAuditChain();
  assert.equal(clean.ok, true); assert.equal(clean.entries, 4);

  let L = a.lines(); const e1 = JSON.parse(L[1]); e1.outcome = 'forged'; L[1] = JSON.stringify(e1); a.write(L);
  let v = a.plane.verifyAuditChain();
  assert.equal(v.ok, false); assert.equal(v.brokenAtIndex, 1); assert.equal(v.reason, 'HASH_MISMATCH'); assert.notEqual(v.expectedHash, v.actualHash);

  const b = seedAudit(t); L = b.lines(); L.splice(1, 1); b.write(L);
  v = b.plane.verifyAuditChain(); assert.equal(v.ok, false); assert.equal(v.brokenAtIndex, 1); assert.equal(v.reason, 'PREV_HASH_MISMATCH');

  const c = seedAudit(t); L = c.lines(); L.shift(); c.write(L);
  v = c.plane.verifyAuditChain(); assert.equal(v.ok, false); assert.equal(v.brokenAtIndex, 0); assert.equal(v.reason, 'PREV_HASH_MISMATCH');

  const d = seedAudit(t); L = d.lines(); const e2 = JSON.parse(L[2]); e2.prevHash = 'f'.repeat(64); L[2] = JSON.stringify(e2); d.write(L);
  v = d.plane.verifyAuditChain(); assert.equal(v.ok, false); assert.equal(v.brokenAtIndex, 2); assert.equal(v.reason, 'PREV_HASH_MISMATCH');

  const e = seedAudit(t); L = e.lines(); L[3] = '{not json'; e.write(L);
  v = e.plane.verifyAuditChain(); assert.equal(v.ok, false); assert.equal(v.brokenAtIndex, 3); assert.equal(v.reason, 'UNPARSEABLE_LINE');

  const f = seedAudit(t); L = f.lines(); [L[1], L[2]] = [L[2], L[1]]; f.write(L);
  v = f.plane.verifyAuditChain(); assert.equal(v.ok, false); assert.equal(v.reason, 'PREV_HASH_MISMATCH');

  const g = seedAudit(t); L = g.lines(); L[2] = 'null'; g.write(L);
  assert.equal(g.plane.verifyAuditChain().reason, 'UNPARSEABLE_LINE');

  const h = seedAudit(t); L = h.lines(); const e0 = JSON.parse(L[0]); e0.detail = { i: 999 }; L[0] = JSON.stringify(e0); h.write(L);
  v = h.plane.verifyAuditChain(); assert.equal(v.brokenAtIndex, 0); assert.equal(v.reason, 'HASH_MISMATCH');
});

test('审计落盘前先脱敏：detail 里的密钥不会出现在链文件中', (t) => {
  const a = seedAudit(t, 0);
  a.plane.recordAudit({ action: 'leak', detail: { k: 'sk-abcdefghijklmnopqrstuvwxyz', h: 'Bearer abcdefghijklmnopqrstuvwxyz0123' } });
  const raw = fs.readFileSync(a.file, 'utf8');
  assert.doesNotMatch(raw, /sk-abcdefgh/); assert.doesNotMatch(raw, /Bearer abcdefgh/);
  assert.match(raw, /REDACTED:openai_key/);
  assert.equal(a.plane.verifyAuditChain().ok, true);
});

test('createSecurityControlPlane 缺 dataDir 直接抛错', () => {
  assert.throws(() => createSecurityControlPlane(), /缺少 dataDir/);
  assert.throws(() => createSecurityControlPlane({}), /缺少 dataDir/);
});

// ───────────────────────── 5c. 审批票据 ─────────────────────────
test('审批票据：缺 action / 非法 decision / 不存在 / 二次重放 / 过期 全部精确错误码', (t) => {
  const dataDir = mk(t, 'apv');
  const plane = createSecurityControlPlane({ dataDir });
  assert.deepEqual(plane.requestApproval({}), { ok: false, error: 'ACTION_REQUIRED' });
  assert.deepEqual(plane.requestApproval({ action: '   ' }), { ok: false, error: 'ACTION_REQUIRED' });
  assert.deepEqual(plane.requestApproval({ action: 42 }), { ok: false, error: 'ACTION_REQUIRED' });

  const { ticket } = plane.requestApproval({ action: 'deploy', target: 'prod' });
  assert.equal(plane.decideApproval(ticket.id, { decision: 'maybe' }).error, 'INVALID_DECISION');
  assert.equal(plane.decideApproval(ticket.id, {}).error, 'INVALID_DECISION');
  assert.equal(plane.decideApproval('apv-nope', { decision: 'approved' }).error, 'TICKET_NOT_FOUND');
  assert.equal(plane.decideApproval('', { decision: 'approved' }).error, 'TICKET_NOT_FOUND');

  assert.equal(plane.decideApproval(ticket.id, { decision: 'approved' }).ok, true);
  assert.equal(plane.decideApproval(ticket.id, { decision: 'approved' }).error, 'ALREADY_DECIDED', '同决定重放');
  assert.equal(plane.decideApproval(ticket.id, { decision: 'rejected' }).error, 'ALREADY_DECIDED', '反向决定重放');
  assert.equal(plane.listApprovals({ status: 'approved' }).length, 1);

  const t2 = plane.requestApproval({ action: 'rotate-key', ttlMs: 1000 }).ticket;
  const file = path.join(dataDir, 'security_approvals.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.tickets.find((x) => x.id === t2.id).expiresAt = new Date(Date.now() - 5000).toISOString();
  fs.writeFileSync(file, JSON.stringify(doc));
  const exp = plane.decideApproval(t2.id, { decision: 'approved' });
  assert.equal(exp.ok, false); assert.equal(exp.error, 'TICKET_EXPIRED'); assert.equal(exp.ticket.status, 'expired');
  assert.equal(plane.decideApproval(t2.id, { decision: 'approved' }).error, 'TICKET_EXPIRED', '过期后再批仍失败');
  assert.equal(plane.listApprovals({ status: 'pending' }).length, 0);
  assert.equal(plane.verifyAuditChain().ok, true, '失败路径也不能破坏审计链');
});

// ───────────────────────── 5d. 任务流 / 项目隔离 ─────────────────────────
function setupRunner(t) {
  const dataDir = mk(t, 'tr'); const proj = mk(t, 'proj');
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -v' } }));
  const reg = createProjectRegistry(dataDir);
  const p = reg.openProject({ projectDir: proj });
  const runner = createTaskRunner({ projectRegistry: reg, dataDir });
  return { dataDir, proj, reg, runner, pid: p.projectId };
}

test('任务启动失败边界：步数超限 / 空步骤 / 非法 step / 未知 action / 不存在项目 → assert.throws 精确码', (t) => {
  const { runner, pid } = setupRunner(t);
  const noop = { name: 'n', run: async () => 1 };
  assert.throws(() => runner.startTask({ projectId: pid, steps: [] }), /INVALID_STEPS/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: 'nope' }), /INVALID_STEPS/);
  assert.throws(() => runner.startTask({ projectId: pid }), /INVALID_STEPS/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: Array.from({ length: 51 }, () => noop) }), /INVALID_STEPS/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: [42] }), /INVALID_STEP/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: [null] }), /INVALID_STEP/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: ['rm_everything'] }), /INVALID_STEP/);
  assert.throws(() => runner.startTask({ projectId: pid, steps: [{ action: 'constructor' }] }), /INVALID_STEP/);
  assert.throws(() => runner.startTask({ projectId: 'ghost-00000000', steps: [noop] }), /PROJECT_NOT_FOUND/);
  assert.throws(() => runner.startTask({ projectId: '../../etc', steps: [noop] }), /PROJECT_NOT_FOUND/);
  assert.throws(() => createTaskRunner({}), /缺 projectRegistry|projectRegistry/);
  assert.equal(runner.listTasks().length, 0, '全部失败的启动不得留下任务');
});

test('终止态任务 pause/resume/abort → INVALID_STATE；未知 id → TASK_NOT_FOUND；running 不能 resume', async (t) => {
  const { runner, pid } = setupRunner(t);
  const task = runner.startTask({ projectId: pid, title: 'ok', steps: [{ name: 'quick', run: async () => 'done' }] });
  assert.equal(task.status, 'queued');
  assert.equal((await runner.waitTask(task.taskId)).status, 'completed');
  assert.deepEqual(runner.pauseTask(task.taskId), { ok: false, error: 'INVALID_STATE' });
  assert.deepEqual(runner.resumeTask(task.taskId), { ok: false, error: 'INVALID_STATE' });
  assert.deepEqual(runner.abortTask(task.taskId), { ok: false, error: 'INVALID_STATE' });
  for (const fn of ['pauseTask', 'resumeTask', 'abortTask']) assert.deepEqual(runner[fn]('t-ghost'), { ok: false, error: 'TASK_NOT_FOUND' });
  assert.equal(runner.getTask('t-ghost'), null);
  assert.equal((await runner.waitTask('t-ghost')), null);

  const long = runner.startTask({ projectId: pid, steps: [{ name: 'slow', run: ({ signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('stop')))) }] });
  assert.ok(await until(() => runner.getTask(long.taskId).status === 'running'));
  assert.deepEqual(runner.resumeTask(long.taskId), { ok: false, error: 'INVALID_STATE' }, '没暂停不能 resume');
  assert.equal(runner.abortTask(long.taskId, 'neg-test').ok, true);
  assert.equal((await runner.waitTask(long.taskId)).status, 'aborted');
  assert.deepEqual(runner.abortTask(long.taskId), { ok: false, error: 'INVALID_STATE' }, '二次 abort');
  assert.deepEqual(runner.pauseTask(long.taskId), { ok: false, error: 'INVALID_STATE' });
});

test('失败任务：run_project_cmd 命令被拦截绝不执行；verify_files 越界路径 → PATH_OUTSIDE_PROJECT；失败后 pause/resume/abort 全 INVALID_STATE', async (t) => {
  const { runner, pid } = setupRunner(t);
  const bad = runner.startTask({ projectId: pid, steps: [{ action: 'run_project_cmd', command: 'node -e x' }] });
  const done = await runner.waitTask(bad.taskId);
  assert.equal(done.status, 'failed'); assert.match(done.error, /COMMAND_BLOCKED:DANGEROUS_ARGUMENT/);
  assert.equal(done.steps[0].status, 'failed');
  for (const fn of ['pauseTask', 'resumeTask', 'abortTask']) assert.equal(runner[fn](bad.taskId).error, 'INVALID_STATE');

  const inj = runner.startTask({ projectId: pid, steps: [{ action: 'run_project_cmd', command: 'node -v; calc' }] });
  assert.match((await runner.waitTask(inj.taskId)).error, /COMMAND_BLOCKED:SHELL_METACHAR_BLOCKED/);

  const v = runner.startTask({ projectId: pid, steps: [{ action: 'verify_files', files: ['../../etc/passwd', '..\\..\\Windows\\win.ini', 'package.json', '', 'a\0b'] }] });
  const vt = await runner.waitTask(v.taskId);
  assert.equal(vt.status, 'completed');
  const r = vt.steps[0].result;
  assert.equal(r.allExist, false);
  assert.equal(r.results[0].error, 'PATH_OUTSIDE_PROJECT'); assert.equal(r.results[1].error, 'PATH_OUTSIDE_PROJECT');
  assert.equal(r.results[2].exists, true);
  assert.equal(r.results[3].error, 'PATH_OUTSIDE_PROJECT'); assert.equal(r.results[4].error, 'PATH_OUTSIDE_PROJECT');

  const boom = runner.startTask({ projectId: pid, steps: [{ name: 'a', run: async () => 1 }, { name: 'b', run: async () => { throw new Error('step-b-broke'); } }, { name: 'c', run: async () => 3 }] });
  const bt = await runner.waitTask(boom.taskId);
  assert.equal(bt.status, 'failed'); assert.deepEqual(bt.steps.map((s) => s.status), ['done', 'failed', 'skipped']);
});

test('项目路径：不存在 / 是文件 / 空 / 含 NUL / 非字符串 → 抛精确错误；路径穿越的 projectId 拒绝', (t) => {
  const base = mk(t, 'paths');
  const file = path.join(base, 'f.txt'); fs.writeFileSync(file, 'x');
  assert.throws(() => resolveProjectDir(path.join(base, 'nope')), /PROJECT_DIR_NOT_FOUND/);
  assert.throws(() => resolveProjectDir(file), /PROJECT_DIR_NOT_DIRECTORY/);
  assert.throws(() => resolveProjectDir(''), /INVALID_PROJECT_DIR/);
  assert.throws(() => resolveProjectDir('   '), /INVALID_PROJECT_DIR/);
  assert.throws(() => resolveProjectDir('a\0b'), /INVALID_PROJECT_DIR/);
  assert.throws(() => resolveProjectDir(null), /INVALID_PROJECT_DIR/);
  assert.throws(() => resolveProjectDir({}), /INVALID_PROJECT_DIR/);
  assert.throws(() => resolveProjectDir(path.join(base, '..', '..', '..', 'definitely-not-here-xyz')), /PROJECT_DIR_NOT_FOUND/);

  const reg = createProjectRegistry(path.join(base, 'data'));
  assert.throws(() => reg.openProject({ projectDir: path.join(base, 'nope') }), /PROJECT_DIR_NOT_FOUND/);
  assert.throws(() => reg.openProject({}), /INVALID_PROJECT_DIR/);
  for (const id of ['../x', '..', '../../etc', 'a/b', 'A_B', '', 'ghost-1']) assert.throws(() => reg.getProjectDataDir(id), /PROJECT_NOT_FOUND/, `id=${id}`);
  assert.equal(reg.getProject('../x'), null);
  assert.throws(() => createProjectRegistry(''), /缺少 dataDir/);
  const p = reg.openProject({ projectDir: base });
  assert.throws(() => reg.updateProjectConfig(p.projectId, { buildCommand: 'node a\nrm -rf /' }), /INVALID_BUILDCOMMAND/);
  assert.throws(() => reg.updateProjectConfig(p.projectId, { testCommand: 'x'.repeat(501) }), /INVALID_TESTCOMMAND/);
  assert.throws(() => reg.updateProjectConfig('../nope', { testCommand: 'node -v' }), /PROJECT_NOT_FOUND/);
});

// ───────────────────────── 5e. task_flow_composer ─────────────────────────
test('task_flow_composer：环依赖 / 未知依赖 / 重复 id / 未知 action / 非法 id / 空流 / 超限 / 危险命令 全部精确错误码', () => {
  const cyc = splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: ['b'] }, { id: 'b', action: 'detect_stack', dependsOn: ['a'] }] });
  assert.equal(cyc.ok, false); assert.equal(cyc.error, 'CYCLE_DETECTED'); assert.deepEqual([...cyc.cycleNodes].sort(), ['a', 'b']);
  const self = splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: ['a'] }] });
  assert.equal(self.error, 'CYCLE_DETECTED');
  const tri = splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack' }, { id: 'b', action: 'detect_stack', dependsOn: ['c'] }, { id: 'c', action: 'detect_stack', dependsOn: ['b'] }] });
  assert.equal(tri.error, 'CYCLE_DETECTED'); assert.deepEqual([...tri.cycleNodes].sort(), ['b', 'c'], '只报环上节点');
  assert.equal(splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: ['zzz'] }] }).error, 'UNKNOWN_DEPENDENCY');
  assert.equal(splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: 'a' }] }).error, 'INVALID_DEPENDS_ON');
  assert.equal(splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack' }, { id: 'a', action: 'detect_stack' }] }).error, 'DUPLICATE_ID');
  assert.equal(splitTaskFlow({ steps: [{ action: 'format_disk' }] }).error, 'UNKNOWN_ACTION');
  assert.equal(splitTaskFlow({ steps: [{ id: 'bad id!', action: 'detect_stack' }] }).error, 'INVALID_ID');
  assert.equal(splitTaskFlow({ steps: [{ id: '../x', action: 'detect_stack' }] }).error, 'INVALID_ID');
  assert.equal(splitTaskFlow({ steps: [null] }).error, 'INVALID_STEP');
  assert.equal(splitTaskFlow({ steps: [[]] }).error, 'INVALID_STEP');
  assert.equal(splitTaskFlow({ steps: [{ run: () => 1 }] }).error, 'INVALID_STEP', '函数步骤不能进可序列化 flow');
  assert.equal(splitTaskFlow({}).error, 'EMPTY_FLOW');
  assert.equal(splitTaskFlow({ steps: [] }).error, 'EMPTY_FLOW');
  assert.equal(splitTaskFlow({ goal: '   ' }).error, 'EMPTY_FLOW');
  const many = splitTaskFlow({ steps: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}`, action: 'detect_stack' })) });
  assert.equal(many.error, 'TOO_MANY_STEPS'); assert.equal(many.max, 50);
  assert.equal(splitTaskFlow({ steps: [{ action: 'run_project_cmd', command: 'node a.js && curl x' }] }).error, 'SHELL_METACHAR_BLOCKED');
  assert.equal(splitTaskFlow({ steps: [{ action: 'run_project_cmd', command: 'rm -rf /' }] }).error, 'COMMAND_NOT_ALLOWED');
  assert.equal(splitTaskFlow({ steps: [{ action: 'verify_files', spec: { blob: 'x'.repeat(21000) } }] }).error, 'INVALID_SPEC');
});

test('recomposeTaskFlow 失败边界：未知步骤 / 非法 order / 非法 flow / 改出环 / 替换成危险命令', () => {
  const base = splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack' }, { id: 'b', action: 'verify_files', files: ['x'] }, { id: 'c', action: 'delay_step', ms: 1 }] });
  assert.equal(base.ok, true);
  assert.equal(recomposeTaskFlow(null).error, 'INVALID_FLOW');
  assert.equal(recomposeTaskFlow({ steps: [] }).error, 'INVALID_FLOW');
  assert.equal(recomposeTaskFlow(base, { dropIds: ['ghost'] }).error, 'UNKNOWN_STEP');
  assert.equal(recomposeTaskFlow(base, { replaceMap: { ghost: 'detect_stack' } }).error, 'UNKNOWN_STEP');
  assert.equal(recomposeTaskFlow(base, { dropIds: ['a'], replaceMap: { a: 'detect_stack' } }).error, 'UNKNOWN_STEP', '同时删又换');
  assert.equal(recomposeTaskFlow(base, { order: 'abc' }).error, 'INVALID_ORDER');
  assert.equal(recomposeTaskFlow(base, { order: ['a', 'zzz'] }).error, 'INVALID_ORDER');
  assert.equal(recomposeTaskFlow(base, { order: ['a', 'a'] }).error, 'INVALID_ORDER');
  assert.equal(recomposeTaskFlow(base, { replaceMap: { b: { action: 'run_project_cmd', command: 'node $(id)' } } }).error, 'SHELL_METACHAR_BLOCKED');
  assert.equal(recomposeTaskFlow(base, { replaceMap: { b: { action: 'nuke' } } }).error, 'UNKNOWN_ACTION');
  assert.equal(recomposeTaskFlow(base, { insertSteps: [{ action: 'nuke' }] }).error, 'UNKNOWN_ACTION');
  assert.equal(recomposeTaskFlow(base, { insertSteps: [{ id: 'a', action: 'detect_stack' }] }).error, 'DUPLICATE_ID');
  assert.equal(recomposeTaskFlow(base, { replaceMap: { a: { action: 'detect_stack', dependsOn: ['c'] } } }).error, 'CYCLE_DETECTED', '把 a 改成依赖 c 形成环');
  assert.equal(recomposeTaskFlow(base, { dropIds: ['a', 'b', 'c'] }).error, 'EMPTY_FLOW');
  assert.throws(() => { base.flow.steps.push({}); }, TypeError, 'flow 是深冻结的');
  assert.throws(() => { base.flow.steps[0].spec.x = 1; }, TypeError);
});

// ───────────────────────── 6. post_code_audit 自检 ─────────────────────────
test('post_code_audit：真实仓库 l2RuntimeWiring.ok === true 且 world_facade.mjs 哈希未变；空目录则 L2 接线缺失并报 error', (t) => {
  const worldFile = path.join(ROOT, 'core/world_facade.mjs');
  const before = sha(worldFile);
  const r = runPostCodeAudit({ rootDir: ROOT });
  assert.equal(r.l2RuntimeWiring.ok, true);
  assert.deepEqual(r.l2RuntimeWiring.missing, []);
  assert.deepEqual([...r.l2RuntimeWiring.called].sort(), ['planTurn', 'runSleep', 'verifyAndCommit']);
  assert.equal(r.findings.some((f) => f.kind === 'L2_RUNTIME_WIRING_MISSING'), false);
  assert.equal(sha(worldFile), before, '审计是只读的，world_facade.mjs 哈希不得变');

  const empty = mk(t, 'emptyroot');
  fs.mkdirSync(path.join(empty, 'core')); fs.writeFileSync(path.join(empty, 'core', 'world_facade.mjs'), 'export function createWorldFacade(){ return { planTurn(){}, verifyAndCommit(){}, runSleep(){} }; }\n');
  fs.mkdirSync(path.join(empty, 'cage-app')); fs.writeFileSync(path.join(empty, 'cage-app', 'proxy.mjs'), '// .planTurn( 只在注释里\n/* .runSleep( */ export const x = 1;\n');
  const bad = runPostCodeAudit({ rootDir: empty });
  assert.equal(bad.l2RuntimeWiring.ok, false);
  assert.deepEqual([...bad.l2RuntimeWiring.missing].sort(), ['planTurn', 'runSleep', 'verifyAndCommit'], '注释里的调用不算通电');
  assert.equal(bad.ok, false);
  assert.ok(bad.findings.some((f) => f.severity === 'error' && f.kind === 'L2_RUNTIME_WIRING_MISSING'));
  assert.equal(sha(worldFile), before);
});

// ───────────────────────── 7. 复审红牌回归 ─────────────────────────
test('红牌#3 stripComments：字符串字面量 / 无空格行内注释里的调用不算通电；丢弃返回值也不算', async (t) => {
  const { stripComments, checkL2RuntimeWiring } = await import('../tools/l2_wiring_audit.mjs');
  assert.ok(!/planTurn/.test(stripComments("console.log('.planTurn(')")));
  assert.ok(!/planTurn/.test(stripComments('foo();// x.planTurn(')));
  const mkRoot = (code) => {
    const root = mk(t, 'strip');
    fs.mkdirSync(path.join(root, 'cage-app'));
    fs.writeFileSync(path.join(root, 'cage-app', 'proxy.mjs'), code);
    return root;
  };
  const bad = checkL2RuntimeWiring(mkRoot('const s = "x.planTurn(); x.verifyAndCommit(); x.runSleep();";\n'));
  assert.equal(bad.ok, false);
  assert.deepEqual([...bad.missing].sort(), ['planTurn', 'runSleep', 'verifyAndCommit']);
  const discarded = checkL2RuntimeWiring(mkRoot('foo.planTurn({});\nfoo.verifyAndCommit({});\nconst r = foo.runSleep({});\n'));
  assert.equal(discarded.ok, false, '丢弃返回值的裸调用不算通电');
  const good = checkL2RuntimeWiring(mkRoot('const p = foo.planTurn({});\nconst v = foo.verifyAndCommit({});\nconst r = foo.runSleep({});\n'));
  assert.equal(good.ok, true);
});

test('红牌#4 stop() 之后 writeQueue 已关闭，尾随写不落盘', async (t) => {
  const dataDir = mk(t, 'wq');
  const app = createCageApp({ upstream: 'http://127.0.0.1:9', dataDir, port: 0, singleWriter: true });
  await app.start();
  await app.stop();
  assert.equal(app.writeQueue.isClosed(), true);
  const tail = path.join(dataDir, 'tail_after_stop.jsonl');
  assert.equal(await app.writeQueue.enqueueAppend(tail, { late: true }), false);
  assert.equal(await app.writeQueue.enqueueJson(path.join(dataDir, 'tail.json'), { late: true }), false);
  await app.writeQueue.flush();
  assert.equal(fs.existsSync(tail), false, '关闭后不得再写盘');
  assert.equal(fs.existsSync(path.join(dataDir, 'tail.json')), false);
});

test('红牌#1/#2 L2 真通电：lastDecision / lastCommit 非空，响应带 x-newtype-l2-plan 头', async (t) => {
  const dataDir = mk(t, 'l2dec');
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.close(); upstream.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  const raw = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '请查证 core/world_facade.mjs 是否存在' }] });
  const headers = await new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } }, (res) => { res.resume(); res.on('end', () => resolve(res.headers)); });
    rq.on('error', reject); rq.end(raw);
  });
  assert.ok(headers['x-newtype-l2-plan'], '响应必须带 x-newtype-l2-plan');
  const get = async () => JSON.parse((await reqJson(port, 'GET', '/api/world/runtime-hits')).text).hits;
  assert.ok(await until(async () => (await get()).lastCommit), 'lastCommit 必须有真实结果');
  const h = await get();
  assert.ok(h.lastDecision && h.lastDecision.action && typeof h.lastDecision.rankedCount === 'number' && h.lastDecision.ts && h.lastDecision.bucket);
  assert.equal(h.lastCommit.ok, true);
  assert.ok(h.lastCommit.verdict && h.lastCommit.ts);
  assert.equal(h.consecutiveFailures, 0);
  assert.equal(h.lastError, null);
});
