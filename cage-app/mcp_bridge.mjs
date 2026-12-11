#!/usr/bin/env node
// cage-app/mcp_bridge.mjs — 标准 MCP (JSON-RPC 2.0 over stdio) 双向桥（零外部 npm 依赖）。
// 方向A：node cage-app/mcp_bridge.mjs --serve --data-dir <dir> 起标准 stdio MCP Server，处理 initialize / notifications/initialized /
//   tools/list / tools/call，暴露 query_experience_tree（四层经验树避坑）与 verify_pao_bridge（泡桥核验文件原文与哈希），DSH/ClaudeCode/Cline/Cursor 直连。
//   协议层严格按 JSON-RPC 2.0：带 id 却缺 `jsonrpc: "2.0"` / method 非法的包一律回标准 -32600 Invalid Request（不许装死）。
// 方向B：spawn 外部 MCP Server 子进程，同样走 initialize -> notifications/initialized -> tools/list | tools/call，拿真实结果后干净关掉。
// 安全红线（三条，缺一条就等于后门）：
//   ① 外部服务器只认 dataDir/mcp_servers.json 注册的 serverId + 命令白名单；HTTP 侧永远只传 serverId，绝不接受任意 command（防 RCE）。
//   ② 子进程环境变量只给最小白名单（MCP_ENV_WHITELIST），CAGE_WARDEN_TOKEN / CAGE_UPSTREAM_KEY / WUYING_API_KEY 等密钥一个字节都不透传，
//      除非 data/mcp_servers.json 里显式声明了该 server 的 env —— 所以真正的边界是那份 JSON 的磁盘写权限，白名单只挡 HTTP 侧参数夹带。
//   ③ spawn + handshake 在同一个 try/finally 里：外层在 spawn 出来那一刻就持有 child 句柄，无论握手超时还是任何抛错，
//      finally 都先杀子进程（Windows 用 taskkill /PID <pid> /T /F 清整棵进程树），绝不留孤儿 PID。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { appendExecutionReceipt } from '../core/storage_runtime.mjs';
import { queryExperienceTree } from './exp_tree.mjs';
import { checkBridge } from './pao_bridge.mjs';
import { noteFault } from '../core/safe_io.mjs';
export const MCP_SERVERS_FILE = 'mcp_servers.json', MCP_PROTOCOL_VERSION = '2024-11-05', SERVER_INFO = { name: 'cage-mcp-bridge', version: '1.0.0' };
/** 命令白名单：只允许这些可执行名（CAGE_MCP_ALLOWED_COMMANDS 逗号追加）；未登记的一律拒启动 */
export const DEFAULT_ALLOWED_COMMANDS = ['node', 'nodejs', 'python', 'python3', 'uvx', 'uv', 'deno', 'bun', 'npx'];
export const allowedCommands = () => new Set([...DEFAULT_ALLOWED_COMMANDS, ...String(process.env.CAGE_MCP_ALLOWED_COMMANDS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)]);
export function assertCommandAllowed(command) { // 只校验“可执行名”本身（去路径、去 .exe）：白名单外一律拒，堵死从配置塞 sh -c / cmd /c 的绕法
  const base = path.basename(String(command || '').trim()).toLowerCase().replace(/\.exe$/, '');
  if (base && allowedCommands().has(base)) return base;
  throw Object.assign(new Error(`mcp_command_not_allowed: 命令「${command}」不在白名单（${[...allowedCommands()].join('/')}）内，拒绝启动外部 MCP Server`), { code: 'MCP_COMMAND_NOT_ALLOWED' });
}
export function loadMcpServers(dataDir) { // 读注册表 dataDir/mcp_servers.json（[{id,command,args,env?}] 或 {servers:[...]}），坏文件当空表
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(String(dataDir), MCP_SERVERS_FILE), 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.servers) ? raw.servers : [];
    return list.filter((s) => s && typeof s.id === 'string' && s.id).map((s) => ({ id: s.id, command: String(s.command || ''), args: Array.isArray(s.args) ? s.args.map(String) : [], ...(s.env && typeof s.env === 'object' ? { env: s.env } : {}) }));
  } catch (e) { return noteFault('mcp_bridge#1', e, []); }
}
export function resolveMcpServer(dataDir, serverId) { // 只按 serverId 从注册表取服务器：未注册直接抛错，HTTP 传进来的 command 永远进不了 spawn
  const id = String(serverId || '').trim();
  const srv = loadMcpServers(dataDir).find((s) => s.id === id);
  if (!srv) throw Object.assign(new Error(`mcp_server_not_registered: serverId「${id}」未登记在 ${MCP_SERVERS_FILE}，拒绝执行`), { code: 'MCP_SERVER_NOT_REGISTERED' });
  assertCommandAllowed(srv.command);
  return srv;
}

/* ==================== 安全边界①：最小环境变量白名单（绝不 { ...process.env } 全量透传） ==================== */
// 只把“子进程能跑起来”需要的系统变量传出去；密钥类变量一个都不透传。
// 想给某个外部 server 传额外变量（含密钥），只能在 data/mcp_servers.json 里显式写该 server 的 env —— 磁盘写权限才是真边界。
export const MCP_ENV_WHITELIST = Object.freeze(['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'NODE_ENV']);
export const SECRET_ENV_NAMES = Object.freeze(['CAGE_WARDEN_TOKEN', 'CAGE_UPSTREAM_KEY', 'WUYING_API_KEY']);
const SECRET_ENV_RE = /(?:^|_)(?:TOKEN|TOKENS|KEY|KEYS|APIKEY|SECRET|SECRETS|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|AUTH|PRIVATE_KEY)(?:_|$)/i;
/** 名字像不像密钥（密钥名哪怕混进白名单也绝不透传） */
export function isSecretEnvName(name) {
  const k = String(name || '').trim();
  return SECRET_ENV_NAMES.some((s) => s.toLowerCase() === k.toLowerCase()) || SECRET_ENV_RE.test(k);
}
/** 组装子进程环境变量 = 白名单系统变量（大小写不敏感匹配，Windows 上 Path/PATH 都算） + 注册表里显式声明的 env */
export function buildMcpEnv(explicitEnv = {}) {
  const allow = new Set(MCP_ENV_WHITELIST.map((k) => k.toLowerCase()));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || v === null) continue;
    if (!allow.has(k.toLowerCase())) continue; // 白名单外一律不透传
    if (isSecretEnvName(k)) continue; // 双保险：密钥名哪怕被塞进白名单也不传
    env[k] = String(v);
  }
  for (const [k, v] of Object.entries(explicitEnv && typeof explicitEnv === 'object' ? explicitEnv : {})) { // 唯一放行通道：磁盘上的 mcp_servers.json 显式声明
    if (v === undefined || v === null) continue;
    env[String(k)] = String(v);
  }
  return env;
}

/* ==================== 安全边界②：进程树清理（Windows taskkill /T /F 兜底，绝不留孤儿 PID） ==================== */
const CLOSE_GRACE_MS = 1500;
function taskkillPath() {
  const root = process.env.SystemRoot || process.env.windir || '';
  const abs = root ? path.join(root, 'System32', 'taskkill.exe') : '';
  try { if (abs && fs.existsSync(abs)) return abs; } catch (e) { noteFault('mcp_bridge.swallowed#1', e, null); /* 退回 PATH 查找 */ }
  return 'taskkill';
}
/** 干掉整棵进程树：Windows 用 taskkill /PID <pid> /T /F（父+子+孙一起），POSIX 用进程组 -pid SIGKILL 再补一刀 */
export function killProcessTree(child, { evenIfExited = false } = {}) {
  const pid = Number(child?.pid) || 0;
  if (!child || !pid) return false;
  const alreadyExited = child.exitCode !== null || child.signalCode !== null;
  if (alreadyExited && !evenIfExited) return false;
  if (process.platform === 'win32') {
    try { spawnSync(taskkillPath(), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); } catch (e) { noteFault('mcp_bridge.swallowed#2', e, null); /* taskkill 不在也继续补刀 */ }
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch (e) { noteFault('mcp_bridge.swallowed#3', e, null); /* 不是组长 / 已退 */ }
  }
  if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL'); } catch (e) { noteFault('mcp_bridge.swallowed#4', e, null); /* 已退 */ } }
  return true;
}
/** 等子进程真的退出（拿不到 close 事件就超时返回 false），绝不用“大概退了”糊过去 */
export function waitExit(child, ms = 3000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve(true);
    let done = false, timer = null;
    const finish = (v) => { if (done) return; done = true; if (timer) clearTimeout(timer); try { child.removeListener('close', onClose); child.removeListener('exit', onClose); } catch (e) { noteFault('mcp_bridge.swallowed#5', e, null); /* 已移除 */ } resolve(v); };
    const onClose = () => finish(true);
    timer = setTimeout(() => finish(false), ms);
    timer.unref?.();
    child.once('close', onClose); child.once('exit', onClose);
  });
}
/** 子进程真的没了才算数：process.kill(pid, 0) 抛 ESRCH 才是“已退出” */
export function isPidGone(pid) {
  const p = Number(pid) || 0;
  if (!p) return true;
  try { process.kill(p, 0); return false; } catch (e) { return e?.code === 'ESRCH'; }
}

/* ==================== 方向B：起外部 MCP 子进程（Windows npx.cmd 回退 + 全程 try/finally） ==================== */
/** cmd.exe /c 回退只给白名单里的 npx 用：参数仍按数组逐个传，但含 cmd 元字符的一律拒（防 `a & del x` 这类夹带） */
const CMD_ARG_UNSAFE = /[&|<>^()%"!\r\n\0]/;
export function assertCmdFallbackArgSafe(arg) {
  const s = String(arg);
  if (CMD_ARG_UNSAFE.test(s) || (/\\$/.test(s) && /\s/.test(s))) {
    throw Object.assign(new Error(`mcp_cmd_arg_unsafe: 参数「${s}」含 cmd.exe 元字符/尾反斜杠，拒绝经 cmd.exe /c 回退执行（请把该 server 改成 node/python 直接启动）`), { code: 'MCP_CMD_ARG_UNSAFE' });
  }
  return s;
}
/** 只有 Windows + 白名单内的 npx + ENOENT 三个条件同时成立才允许退回 cmd.exe /c npx.cmd（其余一律直接报错） */
export function shouldUseCmdFallback(baseCommand, err) {
  return process.platform === 'win32' && String(baseCommand || '').toLowerCase() === 'npx' && err?.code === 'ENOENT';
}
const comSpecPath = () => {
  const sysRoot = process.env.SystemRoot || process.env.windir;
  return process.env.ComSpec || (sysRoot ? path.join(sysRoot, 'System32', 'cmd.exe') : 'cmd.exe');
};
function spawnAttempt(exe, argv, { cwd, env }) {
  return spawn(String(exe), argv.map(String), {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(cwd ? { cwd } : {}),
    env,
    windowsHide: true,
    detached: process.platform !== 'win32', // POSIX：自成进程组，失败时按 -pid 整组 SIGKILL（连孙进程一起清）
  });
}
function waitSpawn(child) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { try { child.removeListener('spawn', onSpawn); child.removeListener('error', onError); } catch (e) { noteFault('mcp_bridge.swallowed#6', e, null); /* 已移除 */ } };
    const onSpawn = () => { cleanup(); resolve(child); };
    const onError = (e) => { cleanup(); reject(e); };
    child.once('spawn', onSpawn); child.once('error', onError);
  });
}
/** 把已启动的子进程包装成 JSON-RPC 客户端（一行一条 NDJSON 收发；close 里先杀进程树再等回收） */
function makeMcpClient(child, timeoutMs) {
  const pending = new Map(); let seq = 0, buf = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { noteFault('mcp_bridge.swallowed#7', e, null); continue; } // 脏行/半包直接跳过，绝不崩
      const p = pending.get(msg.id); if (!p) continue; // 通知与别人的响应跳过
      pending.delete(msg.id); clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`mcp_error: ${msg.error.message || JSON.stringify(msg.error)}`)); else p.resolve(msg.result);
    }
  });
  child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
  const failAll = (err) => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); } pending.clear(); };
  child.on('error', (e) => failAll(e));
  child.on('exit', (code, signal) => failAll(new Error(`mcp_child_exited: 子进程提前退出(code=${code} signal=${signal})${stderr ? `（stderr: ${stderr.slice(0, 200)}）` : ''}`)));
  const send = (obj) => { try { child.stdin.write(`${JSON.stringify(obj)}\n`); } catch (e) { noteFault('mcp_bridge.swallowed#8', e, null); /* 子进程已退 */ } };
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`mcp_timeout: ${method} 超过 ${timeoutMs}ms 无响应${stderr ? `（stderr: ${stderr.slice(0, 200)}）` : ''}`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
  });
  // 关停：正常路径先关 stdin 让它自己退（超时才动刀）；出错路径（force）直接杀整棵树再等回收，绝不留 PID 泄漏
  const close = async ({ force = false } = {}) => {
    failAll(new Error('mcp_closed'));
    if (!force) {
      try { child.stdin.end(); } catch (e) { noteFault('mcp_bridge.swallowed#9', e, null); /* 已关 */ }
      if (await waitExit(child, CLOSE_GRACE_MS)) return; // 自己退干净了：不去 taskkill 已经回收的 PID（防 PID 复用误杀）
    }
    killProcessTree(child, { evenIfExited: force }); // 先杀：Windows 上是 taskkill /PID <pid> /T /F 整棵树
    await waitExit(child, 5000); // 再等 OS 回收，拿不到 close 事件就超时返回，绝不空转
  };
  return { child, pid: child.pid, request, notify: (method, params) => send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }), close, stderr: () => stderr };
}
/** 起一个 MCP 子进程：spawn 那一刻就把 child 句柄交给 onSpawn（外层立刻持有），握手/干活都在外层 try/finally 里 */
async function spawnMcp({ command, args = [], timeoutMs = 8000, cwd, env, onSpawn } = {}) {
  const base = assertCommandAllowed(command);
  const argv = args.map(String);
  const childEnv = buildMcpEnv(env); // ← 绝不 { ...process.env }
  const launch = (exe, argv2) => {
    const child = spawnAttempt(exe, argv2, { cwd, env: childEnv });
    onSpawn?.(child); // spawn 出来那一刻外层就持有句柄：后面无论超时还是抛错都杀得掉
    return child;
  };
  let child = launch(command, argv);
  try {
    await waitSpawn(child);
  } catch (e) {
    killProcessTree(child); // 半启动失败：先把可能存在的壳杀掉再决定要不要回退
    if (!shouldUseCmdFallback(base, e)) throw e;
    argv.forEach(assertCmdFallbackArgSafe); // 白名单内的 npx，参数仍按数组传（含 cmd 元字符直接拒）
    child = launch(comSpecPath(), ['/d', '/s', '/c', 'npx.cmd', ...argv]); // Windows 上 npx 其实是 npx.cmd，CreateProcess 不认 .cmd
    try { await waitSpawn(child); } catch (e2) { killProcessTree(child); throw e2; }
  }
  return makeMcpClient(child, timeoutMs);
}
/** 标准握手：initialize 拿能力 -> 发 notifications/initialized（通知无 id，不占响应） */
async function handshake(cli) {
  await cli.request('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: SERVER_INFO });
  cli.notify('notifications/initialized');
  return cli;
}
/** spawn + handshake + 干活 全在一个 try/finally：外层从 spawn 那一刻就持有 child，任何失败路径都先把子进程杀掉（含整个进程树） */
async function runMcpSession(options, run) {
  const held = { child: null };
  const onSpawn = (c) => { held.child = c; options.onSpawn?.(c); };
  let cli = null, ok = false;
  try {
    cli = await spawnMcp({ ...options, onSpawn });
    await handshake(cli);
    const out = await run(cli);
    ok = true;
    return out;
  } finally {
    if (cli) await cli.close({ force: !ok }); // 成功=优雅收尾，失败=直接杀
    if (held.child && held.child.exitCode === null && held.child.signalCode === null) { // 兜底：无论前面哪一步炸了，句柄还在（还活着）就再杀一次整棵树
      killProcessTree(held.child);
      await waitExit(held.child, 5000);
    }
  }
}
/** 方向B①：拉外部 MCP Server 的工具列表（onSpawn 是给回归测试用的 pid 观察钩子） */
export async function listExternalMcpTools({ command, args = [], timeoutMs = 8000, cwd, env, onSpawn } = {}) {
  return runMcpSession({ command, args, timeoutMs, cwd, env, onSpawn }, async (cli) => {
    const r = await cli.request('tools/list', {});
    return Array.isArray(r?.tools) ? r.tools : [];
  });
}
/** 方向B②：调外部 MCP Server 的一个真实工具，返回 MCP 原始 result（content / structuredContent / isError） */
export async function callExternalMcpTool({ command, args = [], toolName, toolArgs = {}, timeoutMs = 8000, cwd, env, onSpawn } = {}) {
  if (!toolName) throw new Error('mcp_tool_name_required: 必须给 toolName');
  return runMcpSession({ command, args, timeoutMs, cwd, env, onSpawn }, async (cli) => cli.request('tools/call', { name: String(toolName), arguments: toolArgs || {} }));
}
export const MCP_TOOLS = [ // 方向A 对外暴露的 2 个标准 MCP 工具（DSH / Claude Code / Cline / Cursor 通用）
  { name: 'query_experience_tree', description: '查笼子四层经验树（领域→情境→做法→案例/边界）：动手前先查对口经验避坑，返回正解 / 雷区 / 边界。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '当前要解决的问题或情境描述' }, limit: { type: 'number', description: '最多返回几条，默认 5' } }, required: ['query'] } },
  { name: 'verify_pao_bridge', description: '泡桥核验：核对 claim 引用的原文片段是否真在 evidenceFile 里（GREEN=命中可追溯 / YELLOW=对不上待复核 / RED=越界或不存在）。', inputSchema: { type: 'object', properties: { claim: { type: 'string', description: '结论一句话' }, evidenceFile: { type: 'string', description: '真实读过的文件绝对路径' }, evidenceQuote: { type: 'string', description: '该文件里一字不改的原文片段' } }, required: ['claim', 'evidenceFile', 'evidenceQuote'] } },
];
/** 执行一个笼子能力；返回 { text, ...结构化数据 }，失败抛错由协议层转 isError。执行成功后由网关侧自动签发 L2 工具执行收据（dataDir 非空且已存在才写；写失败只记 stderr，绝不阻断返回） */
export function runCageTool(dataDir, allowedRoot, name, args = {}) {
  const out = runCageToolCore(dataDir, allowedRoot, name, args);
  try {
    if (dataDir && fs.existsSync(String(dataDir))) {
      const raw = JSON.stringify(out) || '';
      appendExecutionReceipt(dataDir, { traceId: `mcp:${name}:${Date.now().toString(36)}:${crypto.randomBytes(3).toString('hex')}`, upstream: 'local_mcp', model: 'tool_runtime', status: 200, bytes: Buffer.byteLength(raw), bodySha12: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12), kind: 'mcp_tool_exec' });
    }
  } catch (e) { process.stderr.write(`[mcp_bridge] execution_receipt_failed: ${String(e?.message || e)}\n`); }
  return out;
}
function runCageToolCore(dataDir, allowedRoot, name, args = {}) {
  if (name === 'query_experience_tree') {
    const query = String(args?.query || '');
    if (!query.trim()) throw new Error('query 必填：说清你当前要解决的问题，才查得到对口情境');
    const hits = queryExperienceTree(dataDir, query, Math.min(20, Math.max(1, Number(args?.limit) || 5)));
    return { ok: true, count: hits.length, hits, text: hits.length ? hits.map((h, i) => `${i + 1}. [${h.domain}/${h.situation}] 正解：${h.practice} | 雷区：${h.trap} | 边界：${h.boundary}`).join('\n') : '经验树暂无对口情境：先去查一手资料，别凭印象动手' };
  }
  if (name !== 'verify_pao_bridge') throw new Error(`未知工具: ${name}（只暴露 ${MCP_TOOLS.map((t) => t.name).join(' / ')}）`);
  const r = checkBridge({ claim: String(args?.claim || ''), evidenceFile: String(args?.evidenceFile || ''), evidenceQuote: String(args?.evidenceQuote || ''), allowedRoot });
  return { ...r, text: `泡桥结论: ${r.status}\n理由: ${r.reason}\n证据文件: ${r.evidenceFile}\n原文哈希(sha256前12位): ${r.fileHash || '-'}\n命中方式: ${r.matched || '-'}` };
}
/** 纯函数式协议处理：吃一条 JSON-RPC，吐一条响应（通知返回 null；带 id 却结构非法的回标准 -32600） */
export function createMcpStdioServer({ dataDir, allowedRoot = '' } = {}) {
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  return (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null; // 不是 JSON 对象：连 id 都没有，无从回填
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasId && typeof msg.id === 'object') return err(null, -32600, 'Invalid Request: id 只能是 string / number');
    if (!hasId) return null; // 通知（notifications/initialized 等）与无 id 脏包：JSON-RPC 2.0 本来就不该有响应
    const id = msg.id;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method.trim()) {
      return err(id, -32600, 'Invalid Request: 必须带 jsonrpc: "2.0" 且 method 必须是非空字符串');
    }
    if (msg.params !== undefined && (msg.params === null || typeof msg.params !== 'object' || Array.isArray(msg.params))) {
      return err(id, -32602, 'Invalid params: params 必须是 JSON 对象');
    }
    if (msg.method === 'initialize') return ok(id, { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO });
    if (msg.method === 'ping') return ok(id, {});
    if (msg.method === 'tools/list') return ok(id, { tools: MCP_TOOLS }); // 对外只暴露这 2 个标准 MCP 工具
    if (msg.method === 'tools/call') {
      try { const out = runCageTool(dataDir, allowedRoot, String(msg.params?.name || ''), msg.params?.arguments || {}); return ok(id, { content: [{ type: 'text', text: out.text }], structuredContent: out, isError: false }); }
      catch (e) { return ok(id, { content: [{ type: 'text', text: `错误: ${String(e.message || e)}` }], isError: true }); }
    }
    return err(id, -32601, `Method not found: ${msg.method}`);
  };
}
/** stdio 承载：一行一条 JSON-RPC 2.0 */
export function serveStdio({ dataDir, allowedRoot = '', input = process.stdin, output = process.stdout } = {}) {
  const handler = createMcpStdioServer({ dataDir, allowedRoot });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const t = line.trim(); if (!t) return;
    let msg; try { msg = JSON.parse(t); } catch (e) { noteFault('mcp_bridge.swallowed#10', e, null); return; } // 连 JSON 都不是的半包/脏行：没有 id 可回填，直接跳过，绝不崩
    if (Array.isArray(msg)) { const rs = msg.map((m) => handler(m)).filter(Boolean); if (rs.length) output.write(`${JSON.stringify(rs)}\n`); return; } // JSON-RPC 2.0 批次：单个数组一行返回，通知不回，全是通知则不输出
    const r = handler(msg); if (r) output.write(`${JSON.stringify(r)}\n`);
  });
  rl.on('close', () => { try { process.exit(0); } catch (e) { noteFault('mcp_bridge.swallowed#11', e, null); /* 已在退出 */ } });
  return handler;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  if (!argv.includes('--serve')) { console.error('用法: node cage-app/mcp_bridge.mjs --serve --data-dir <dir> [--allowed-root <dir>]'); process.exit(2); }
  const dataDir = path.resolve(flag('--data-dir', process.env.CAGE_DATA_DIR || path.join(process.cwd(), 'data')));
  serveStdio({ dataDir, allowedRoot: path.resolve(flag('--allowed-root', process.env.CAGE_ALLOWED_ROOT || path.dirname(dataDir))) });
}
