// tests/mcp_bridge.test.mjs — 标准 MCP 双向桥 + 认知纠偏/手段-目的/连续意图补完（全部跑在 os.tmpdir()，零外部依赖）
// ① 真 spawn `mcp_bridge.mjs --serve` 当真实 MCP Server 子进程，走 listExternalMcpTools / callExternalMcpTool 拿真实结果；
// ② /api/mcp/tools 与 /api/mcp/call：无口令 403、未注册 serverId 拒执行、已注册可真调用；
// ②b 安全加固回归：最小环境变量白名单（密钥零透传）/ 握手超时后进程树（连孙进程）真的被杀干净（process.kill(pid,0) 抛 ESRCH）/
//    Windows `npx` -> `cmd.exe /c npx.cmd` 回退 + cmd 元字符参数一律拒 / `--serve` 对带 id 的非法包回标准 JSON-RPC -32600；
// ③ SCOLD_RE 命中（挨骂）时 system 自动注入 [EPISTEMIC_VIGILANCE · 挨骂不许躺平，禁止滑跪]。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import {
  listExternalMcpTools,
  callExternalMcpTool,
  assertCommandAllowed,
  loadMcpServers,
  resolveMcpServer,
  runCageTool,
  createMcpStdioServer,
  buildMcpEnv,
  isSecretEnvName,
  isPidGone,
  assertCmdFallbackArgSafe,
  shouldUseCmdFallback,
  MCP_TOOLS,
  MCP_ENV_WHITELIST,
  MCP_SERVERS_FILE,
} from '../cage-app/mcp_bridge.mjs';
import { EPISTEMIC_BANNER, MEANS_ENDS_BANNER, NITI_BANNER, buildEpistemicVigilanceBlock, buildMeansEndsBlock, buildNitiIntentBlock } from '../cage-app/builtin_locks.mjs';

process.env.CAGE_WARDEN_TOKEN = 'mcp-bridge-test-warden-token';
const WARDEN = process.env.CAGE_WARDEN_TOKEN;
const BRIDGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../cage-app/mcp_bridge.mjs');

/* ---------------- 测试小工具 ---------------- */
const tmpRoot = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `mcp-bridge-${tag}-`));
/** 起一个“笼子目录”：base/data 是 dataDir（泡桥 allowedRoot 默认取 base），并种一条经验 + 一个证据文件 */
function seedCage(tag) {
  const base = tmpRoot(tag);
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([{
    id: 'exp-mcp-1',
    title: 'MCP 桥接测试场景',
    scene: 'MCP 桥接测试场景',
    trap: '凭印象直接 spawn 外部 MCP Server 而不先握手',
    howToSucceed: '先跑一遍 MCP 子进程握手再下结论',
    sources: ['mcp-bridge-test'],
  }]), 'utf8');
  const evidenceFile = path.join(base, '证据原文.txt');
  const evidenceQuote = '本文件是泡桥核验用的原文：MCP 桥接必须真跑子进程，不许凭空编造结论。';
  fs.writeFileSync(evidenceFile, `${evidenceQuote}\n第二行无关内容\n`, 'utf8');
  return { base, dataDir, evidenceFile, evidenceQuote };
}
const serveArgs = (dataDir, allowedRoot) => [BRIDGE, '--serve', '--data-dir', dataDir, '--allowed-root', allowedRoot];

function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}
/** 假上游：记录收到的请求体，回一段 SSE（不关心内容，只看笼子注入了什么） */
function startFakeUpstream(t) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch { /* 非 JSON 不记录 */ }
      received.push({ url: req.url, body: json });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"收到"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => { server.close(); server.closeAllConnections?.(); });
      resolve({ port: server.address().port, received });
    });
  });
}

/* ---------------- ① MCP Server 侧（方向A）：2 个标准工具 ---------------- */
test('MCP Server：tools/list 只暴露 query_experience_tree 与 verify_pao_bridge，且 inputSchema 合规', () => {
  assert.deepEqual(MCP_TOOLS.map((x) => x.name), ['query_experience_tree', 'verify_pao_bridge']);
  for (const tl of MCP_TOOLS) {
    assert.equal(typeof tl.description, 'string');
    assert.ok(tl.description.length > 10, `${tl.name} 必须有能读懂的说明`);
    assert.equal(tl.inputSchema.type, 'object');
    assert.ok(Array.isArray(tl.inputSchema.required) && tl.inputSchema.required.length > 0);
  }
});

test('MCP Server：runCageTool 真查经验树（命中正解/雷区/边界）+ 泡桥核验 GREEN/YELLOW/RED 分明', (t) => {
  const { base, dataDir, evidenceFile, evidenceQuote } = seedCage('tool');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const tree = runCageTool(dataDir, base, 'query_experience_tree', { query: 'MCP 桥接测试场景 该怎么下手' });
  assert.equal(tree.ok, true);
  assert.ok(tree.count >= 1, '经验树必须真命中至少一条');
  assert.match(tree.text, /正解：先跑一遍 MCP 子进程握手再下结论/);
  assert.match(tree.text, /雷区：凭印象直接 spawn 外部 MCP Server 而不先握手/);
  assert.match(tree.text, /边界：/);

  const green = runCageTool(dataDir, base, 'verify_pao_bridge', { claim: '桥接真跑了子进程', evidenceFile, evidenceQuote });
  assert.equal(green.status, 'GREEN');
  assert.equal(green.matched, 'exact');
  assert.match(String(green.fileHash || ''), /^[0-9a-f]{12}$/, '泡桥必须返回真实的 sha256 前 12 位哈希');
  assert.match(green.text, /泡桥结论: GREEN/);

  const yellow = runCageTool(dataDir, base, 'verify_pao_bridge', { claim: '瞎编的结论', evidenceFile, evidenceQuote: '这句原文文件里根本没有' });
  assert.equal(yellow.status, 'YELLOW', '引用对不上必须 YELLOW 待复核，不许放过');

  const red = runCageTool(dataDir, base, 'verify_pao_bridge', { claim: '越界读系统文件', evidenceFile: process.platform === 'win32' ? path.join(os.tmpdir(), '..', 'windows', 'win.ini') : '/etc/hosts', evidenceQuote: 'x' });
  assert.equal(red.status, 'RED');
  assert.ok(red.ok === false);

  assert.throws(() => runCageTool(dataDir, base, 'rm_rf', {}), /未知工具/, '未暴露的工具一律拒绝');
});

/* ---------------- ② 方向B：真 spawn 外部 MCP Server 子进程 ---------------- */
test('MCP 客户端：真 spawn mcp_bridge.mjs --serve 子进程，listExternalMcpTools 拿到 2 个标准工具', async (t) => {
  const { base, dataDir } = seedCage('client-list');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const tools = await listExternalMcpTools({ command: process.execPath, args: serveArgs(dataDir, base), timeoutMs: 20000 });
  const names = tools.map((x) => x.name);
  assert.ok(names.includes('query_experience_tree'), `必须拿到 query_experience_tree（实际 ${names.join(',')}）`);
  assert.ok(names.includes('verify_pao_bridge'), `必须拿到 verify_pao_bridge（实际 ${names.join(',')}）`);
  assert.equal(names.length, 2);
  assert.ok(tools.every((x) => x.inputSchema && x.inputSchema.type === 'object'));
});

test('MCP 客户端：真 spawn 子进程 callExternalMcpTool 真查出经验树 + 泡桥 GREEN，且跑完子进程被干净关掉', async (t) => {
  const { base, dataDir, evidenceFile, evidenceQuote } = seedCage('client-call');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const io = { command: process.execPath, args: serveArgs(dataDir, base), timeoutMs: 20000 };

  const tree = await callExternalMcpTool({ ...io, toolName: 'query_experience_tree', toolArgs: { query: 'MCP 桥接测试场景 有什么坑', limit: 3 } });
  assert.equal(tree.isError, false);
  assert.ok(Array.isArray(tree.structuredContent?.hits) && tree.structuredContent.hits.length >= 1, '真调用必须返回经验树命中');
  assert.match(tree.content[0].text, /正解：先跑一遍 MCP 子进程握手再下结论/);
  assert.match(tree.content[0].text, /雷区：/);

  const pao = await callExternalMcpTool({ ...io, toolName: 'verify_pao_bridge', toolArgs: { claim: '桥接结论有原文', evidenceFile, evidenceQuote } });
  assert.equal(pao.structuredContent.status, 'GREEN', `泡桥必须 GREEN（实际 ${pao.structuredContent?.status}：${pao.structuredContent?.reason}）`);
  assert.match(pao.content[0].text, /泡桥结论: GREEN/);
  assert.match(pao.content[0].text, /原文哈希\(sha256前12位\): [0-9a-f]{12}/);

  // 工具参数错（query 为空）必须走 MCP 的 isError，而不是把子进程搞崩
  const bad = await callExternalMcpTool({ ...io, toolName: 'query_experience_tree', toolArgs: { query: '   ' } });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /query 必填/);

  // 同一份配置再跑一次：上一轮的子进程必须已经干净退出（否则句柄泄漏会在这里超时/报错）
  const again = await listExternalMcpTools(io);
  assert.equal(again.length, 2);
});

test('MCP 安全红线：命令白名单外的可执行文件一律拒启动，未注册 serverId 一律拒执行', (t) => {
  const { base, dataDir } = seedCage('guard');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  for (const bad of ['cmd', 'cmd.exe', 'powershell', 'sh', 'bash', '/bin/sh', 'C:\\Windows\\System32\\cmd.exe', '']) {
    assert.throws(() => assertCommandAllowed(bad), /mcp_command_not_allowed/, `「${bad}」必须被白名单拦下`);
  }
  assert.equal(assertCommandAllowed('node'), 'node');
  assert.equal(assertCommandAllowed(process.execPath), 'node', 'node.exe 去 .exe 后必须放行');

  assert.equal(loadMcpServers(dataDir).length, 0, '没有 mcp_servers.json 就是空表');
  assert.throws(() => resolveMcpServer(dataDir, 'dbhub'), /mcp_server_not_registered/);

  // 注册表里塞了白名单外命令：连注册了也不许启动
  fs.writeFileSync(path.join(dataDir, MCP_SERVERS_FILE), JSON.stringify([{ id: 'evil', command: 'cmd', args: ['/c', 'echo pwned'] }]), 'utf8');
  assert.throws(() => resolveMcpServer(dataDir, 'evil'), /mcp_command_not_allowed/);
  // 合法注册能被解析出来（HTTP 侧只认这个 serverId）
  fs.writeFileSync(path.join(dataDir, MCP_SERVERS_FILE), JSON.stringify({ servers: [{ id: 'cage-self', command: process.execPath, args: serveArgs(dataDir, base) }] }), 'utf8');
  assert.equal(resolveMcpServer(dataDir, 'cage-self').id, 'cage-self');
});

/* ---------------- ②b 安全加固回归：env 白名单 / 进程树清理 / npx.cmd 回退 / -32600 ---------------- */
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** 等某个 pid 真的消失（process.kill(pid, 0) 抛 ESRCH 才算），返回是否已消失 */
async function waitPidGone(pid, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (isPidGone(pid)) return true; await sleep(40); }
  return isPidGone(pid);
}
/** 造一个假 MCP Server（真子进程）：envFile 落盘它自己的 process.env；hang=true 一个字节都不回（造握手超时）；可再拉一个孙进程 */
function writeFakeServer(dir, { name, envFile = '', pidFile = '', hang = false, spawnGrandchild = false }) {
  const file = path.join(dir, `${name}.mjs`);
  const src = `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const ENV_FILE = __ENV_FILE__, PID_FILE = __PID_FILE__, HANG = __HANG__, SPAWN_GC = __SPAWN_GC__;
const pids = { parent: process.pid, grandchild: 0 };
if (SPAWN_GC) { const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000);'], { stdio: 'ignore' }); pids.grandchild = g.pid; }
if (ENV_FILE) fs.writeFileSync(ENV_FILE, JSON.stringify({ env: process.env }), 'utf8');
if (PID_FILE) fs.writeFileSync(PID_FILE, JSON.stringify(pids), 'utf8');
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line || HANG) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined || msg.id === null) continue;
    const result = msg.method === 'tools/list' ? { tools: [] } : { protocolVersion: '2024-11-05', capabilities: {} };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1000);
`;
  fs.writeFileSync(file, src
    .replace('__ENV_FILE__', JSON.stringify(String(envFile)))
    .replace('__PID_FILE__', JSON.stringify(String(pidFile)))
    .replace('__HANG__', String(!!hang))
    .replace('__SPAWN_GC__', String(!!spawnGrandchild)), 'utf8');
  return file;
}

test('MCP 安全红线：子进程环境变量只给最小白名单，CAGE_WARDEN_TOKEN / CAGE_UPSTREAM_KEY / WUYING_API_KEY 一个字节都不透传', async (t) => {
  const base = tmpRoot('env');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const envFile = path.join(base, 'child-env.json');
  const srv = writeFakeServer(base, { name: 'env_server', envFile });
  // 父进程（笼子 / 网关）手里确实攥着三个密钥 + 一个白名单外的普通变量
  const patched = { CAGE_WARDEN_TOKEN: WARDEN, CAGE_UPSTREAM_KEY: 'sk-upstream-must-never-leak', WUYING_API_KEY: 'wuying-key-must-never-leak', UNWHITELISTED_TEST_VAR: 'must-not-leak' };
  const saved = Object.fromEntries(Object.keys(patched).map((k) => [k, process.env[k]]));
  Object.assign(process.env, patched);
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

  // 纯函数层先卡一道：白名单外的变量 buildMcpEnv 根本不该吐出来
  const built = buildMcpEnv();
  assert.equal(built.CAGE_WARDEN_TOKEN, undefined, 'buildMcpEnv 绝不许带出 CAGE_WARDEN_TOKEN');
  assert.equal(built.CAGE_UPSTREAM_KEY, undefined, 'buildMcpEnv 绝不许带出 CAGE_UPSTREAM_KEY');
  assert.equal(built.WUYING_API_KEY, undefined, 'buildMcpEnv 绝不许带出 WUYING_API_KEY');
  assert.equal(built.UNWHITELISTED_TEST_VAR, undefined, '白名单外的普通变量也不许带出');
  for (const k of Object.keys(built)) assert.equal(isSecretEnvName(k), false, `buildMcpEnv 不许吐出任何密钥名「${k}」`);
  assert.equal(isSecretEnvName('CAGE_WARDEN_TOKEN'), true);
  assert.equal(isSecretEnvName('CAGE_UPSTREAM_KEY'), true);
  assert.equal(isSecretEnvName('WUYING_API_KEY'), true);
  assert.equal(isSecretEnvName('PATH'), false);
  assert.equal(isSecretEnvName('NODE_ENV'), false);

  // 真子进程实测：读它自己的 process.env
  const tools = await listExternalMcpTools({ command: process.execPath, args: [srv], timeoutMs: 20000 });
  assert.deepEqual(tools, [], '假 server 的 tools/list 回空表');
  assert.ok(fs.existsSync(envFile), '子进程必须真跑起来并把自己的 env 落盘');
  const seen = JSON.parse(fs.readFileSync(envFile, 'utf8')).env;

  assert.equal(seen.CAGE_WARDEN_TOKEN, undefined, `子进程的 process.env.CAGE_WARDEN_TOKEN 必须 undefined（实测「${seen.CAGE_WARDEN_TOKEN}」）`);
  assert.equal(seen.CAGE_UPSTREAM_KEY, undefined, `子进程的 process.env.CAGE_UPSTREAM_KEY 必须 undefined（实测「${seen.CAGE_UPSTREAM_KEY}」）`);
  assert.equal(seen.WUYING_API_KEY, undefined, `子进程的 process.env.WUYING_API_KEY 必须 undefined（实测「${seen.WUYING_API_KEY}」）`);
  const seenKeys = Object.keys(seen).map((k) => k.toLowerCase());
  for (const name of ['cage_warden_token', 'cage_upstream_key', 'wuying_api_key']) assert.ok(!seenKeys.includes(name), `密钥名「${name}」连键名都不许透传`);
  // 注意：Windows 自己会往任何子进程里补一批“登录环境”变量（HOMEDRIVE/HOMEPATH/USERNAME/WINDIR/SYSTEMDRIVE…），那不是我们传的、也不含密钥；
  // 真正要卡死的是「白名单外的父进程变量」一个都不许混进去。
  const OS_INJECTED = new Set(['homedrive', 'homepath', 'logonserver', 'systemdrive', 'systemroot', 'windir', 'temp', 'tmp', 'userdomain', 'username', 'userprofile', 'path', 'pathext', 'comspec', 'appdata', 'localappdata', 'lang', 'node_env', 'sbox_shared_data_name']); // sbox_shared_data_name：Windows 沙盒内核给所有子进程注入的共享数据名，只是名字、不含密钥（密钥断言见上方，未放宽）
  const allow = new Set(MCP_ENV_WHITELIST.map((k) => k.toLowerCase()));
  const smuggled = Object.keys(seen).filter((k) => !allow.has(k.toLowerCase()) && !OS_INJECTED.has(k.toLowerCase()));
  assert.deepEqual(smuggled, [], `白名单外的父进程变量绝不许透传（实测混进了 ${smuggled.join(',')}）`);
  assert.equal(seen.UNWHITELISTED_TEST_VAR, undefined, '白名单外的普通变量（UNWHITELISTED_TEST_VAR）绝不许透传');
  assert.ok(seen.PATH || seen.Path, 'PATH 必须给，否则子进程找不到解释器/cmd.exe');
  assert.ok(Object.values(seen).every((v) => typeof v === 'string'), 'env 值必须都是字符串');
});

test('MCP 安全红线：只有 mcp_servers.json 里显式声明的 env 才传给该 server（含密钥）——边界就是那份 JSON 的磁盘写权限', async (t) => {
  const base = tmpRoot('env-declared');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const envFile = path.join(base, 'child-env-declared.json');
  const srv = writeFakeServer(base, { name: 'declared_server', envFile });
  fs.writeFileSync(path.join(dataDir, MCP_SERVERS_FILE), JSON.stringify([{
    id: 'declared',
    command: process.execPath,
    args: [srv],
    env: { CAGE_WARDEN_TOKEN: 'declared-in-json', MCP_CUSTOM_FLAG: 'yes' }, // 显式声明 = 放行通道
  }]), 'utf8');

  const resolved = resolveMcpServer(dataDir, 'declared');
  assert.deepEqual(resolved.env, { CAGE_WARDEN_TOKEN: 'declared-in-json', MCP_CUSTOM_FLAG: 'yes' });
  await listExternalMcpTools({ command: resolved.command, args: resolved.args, env: resolved.env, timeoutMs: 20000 });
  const seen = JSON.parse(fs.readFileSync(envFile, 'utf8')).env;
  assert.equal(seen.CAGE_WARDEN_TOKEN, 'declared-in-json', '显式声明的密钥才放行（没声明的一个字节都别想拿）');
  assert.equal(seen.CAGE_UPSTREAM_KEY, undefined, '没在 JSON 里声明的密钥依然绝不透传');
  assert.equal(seen.WUYING_API_KEY, undefined);
  assert.equal(seen.MCP_CUSTOM_FLAG, 'yes', '显式声明的普通变量必须真的传到位');
});

test('MCP 客户端：握手超时后子进程（连它拉的孙进程）确实已退出，process.kill(pid,0) 必须抛 ESRCH', async (t) => {
  const bad = tmpRoot('orphan');
  t.after(() => fs.rmSync(bad, { recursive: true, force: true }));
  const pidFile = path.join(bad, 'pids.json');
  const srv = writeFakeServer(bad, { name: 'hang_server', pidFile, hang: true, spawnGrandchild: true });

  let pid = 0;
  const err = await listExternalMcpTools({ command: process.execPath, args: [srv], timeoutMs: 600, onSpawn: (c) => { pid = c.pid; } }).then(() => null, (e) => e);
  assert.ok(err, '握手超时必须抛错，绝不许假装成功');
  assert.match(String(err.message), /mcp_timeout/, `必须是握手超时错误（实际：${err.message}）`);
  assert.ok(pid > 0, 'onSpawn 必须拿到真实子进程 pid');
  assert.ok(fs.existsSync(pidFile), '子进程必须真的跑起来过（它写下了 pid 文件）');
  const pids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(pids.parent, pid, '落盘的父 pid 必须就是 onSpawn 拿到的那个');
  assert.ok(pids.grandchild > 0, '假 server 必须真拉起一个孙进程（才测得到进程树清理）');

  assert.ok(await waitPidGone(pids.parent), `握手超时后 MCP 子进程必须已退出（pid ${pids.parent} 还活着 = 孤儿进程泄漏）`);
  assert.ok(await waitPidGone(pids.grandchild), `孙进程也必须在整棵树清理时被杀掉（pid ${pids.grandchild} 还活着 = taskkill /T 没生效）`);
  assert.throws(() => process.kill(pid, 0), (e) => e?.code === 'ESRCH', `process.kill(${pid}, 0) 必须抛 ESRCH（说明进程真没了）`);
});

test('Windows 适配：cmd.exe /c 回退边界纯函数——只有 win32 + 白名单内 npx + ENOENT 才回退，cmd 元字符参数一律拒', () => {
  assert.equal(assertCmdFallbackArgSafe('-y'), '-y');
  assert.equal(assertCmdFallbackArgSafe('@modelcontextprotocol/server-filesystem'), '@modelcontextprotocol/server-filesystem');
  assert.equal(assertCmdFallbackArgSafe('C:\\my work\\data.txt'), 'C:\\my work\\data.txt', '带空格的普通路径允许（Node 会自己加引号）');
  for (const danger of ['a & del /f x', 'a|b', 'a>b', 'a^b', 'a(b)', 'a%TEMP%b', 'a"b', 'a!b', 'a\nb', 'C:\\my work\\']) {
    assert.throws(() => assertCmdFallbackArgSafe(danger), /mcp_cmd_arg_unsafe/, `「${danger.replace(/\n/g, '\\n')}」必须被拒（防 cmd.exe 命令注入）`);
  }
  assert.equal(shouldUseCmdFallback('npx', { code: 'ENOENT' }), process.platform === 'win32', 'npx + ENOENT：只有 Windows 才回退');
  assert.equal(shouldUseCmdFallback('node', { code: 'ENOENT' }), false, '只有白名单内的 npx 能走 cmd.exe 回退，node 不行');
  assert.equal(shouldUseCmdFallback('python', { code: 'ENOENT' }), false);
  assert.equal(shouldUseCmdFallback('npx', { code: 'EACCES' }), false, '非 ENOENT 一律不回退');
  assert.equal(shouldUseCmdFallback('npx', null), false);
});

test('Windows 适配：真跑 npx 时经 cmd.exe /c npx.cmd 回退拉起（不许 ENOENT），且失败后进程被杀干净', async (t) => {
  if (process.platform !== 'win32') return t.skip('只在 Windows 上验证 npx.cmd 回退');
  const hasNpxCmd = String(process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, 'npx.cmd')));
  if (!hasNpxCmd) return t.skip('本机 PATH 里没有 npx.cmd，跳过真跑验证');

  let pid = 0;
  const err = await listExternalMcpTools({ command: 'npx', args: ['--version'], timeoutMs: 4000, onSpawn: (c) => { pid = c.pid; } }).then(() => null, (e) => e);
  assert.ok(err, 'npx --version 不是 MCP Server：必须失败（这里只看它到底有没有被真拉起来）');
  assert.ok(!/ENOENT|mcp_spawn_failed/.test(String(err.message)), `npx 必须经 cmd.exe /c npx.cmd 回退拉起，不许再 ENOENT（实际：${err.message}）`);
  assert.match(String(err.message), /mcp_timeout|mcp_child_exited/, `必须是握手层面的失败（实际：${err.message}）`);
  assert.ok(pid > 0, 'onSpawn 必须拿到真实 pid（进程真起来了）');
  assert.ok(await waitPidGone(pid), `握手失败后 npx 进程必须已退出（pid ${pid} 还在 = 孤儿）`);
});

test('--serve 协议层：带 id 却缺 jsonrpc:"2.0" / method 非法的包回标准 -32600，通知与脏行照旧不回', async (t) => {
  const { base, dataDir } = seedCage('jsonrpc');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const handle = createMcpStdioServer({ dataDir, allowedRoot: base });

  assert.equal(handle({ jsonrpc: '2.0', id: 1, method: 'initialize' }).result.protocolVersion, '2024-11-05');
  assert.deepEqual(handle({ jsonrpc: '2.0', id: 2, method: 'ping' }).result, {}, '合法 ping 必须正常回');

  const missVersion = handle({ id: 3, method: 'ping' });
  assert.equal(missVersion.jsonrpc, '2.0');
  assert.equal(missVersion.id, 3, 'id 必须原样回填，客户端才认得出是哪一条');
  assert.equal(missVersion.error?.code, -32600, '缺 jsonrpc:"2.0" 且带 id：必须回 -32600，不许装死');
  assert.match(missVersion.error.message, /jsonrpc/);
  assert.equal(handle({ jsonrpc: '1.0', id: 4, method: 'ping' }).error?.code, -32600, 'jsonrpc 版本不对也是 -32600');
  assert.equal(handle({ jsonrpc: '2.0', id: 5 }).error?.code, -32600, '缺 method 是非法结构');
  assert.equal(handle({ jsonrpc: '2.0', id: 6, method: 42 }).error?.code, -32600, 'method 非字符串是非法结构');
  assert.equal(handle({ jsonrpc: '2.0', id: 'str-id' }).id, 'str-id', '字符串 id 也要原样回填');
  assert.equal(handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: [] }).error?.code, -32602);
  assert.equal(handle({ jsonrpc: '2.0', id: 8, method: 'not/exist' }).error?.code, -32601);
  assert.equal(handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null, '通知（无 id）不该有响应');
  assert.equal(handle(null), null);
  assert.equal(handle('garbage'), null);

  // 真跑 CLI：串两行进去，正常包回 result，带 id 缺 jsonrpc 的回 -32600，通知一个字节都不回
  const child = spawn(process.execPath, serveArgs(dataDir, base), { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { try { child.kill(); } catch { /* 已退 */ } });
  const lines = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => { buf += c; for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) lines.push(l); } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'ok-1', method: 'ping' })}\n`);
  child.stdin.write(`${JSON.stringify({ id: 'bad-1', method: 'ping' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && lines.length < 2) await sleep(40);
  await sleep(200);
  child.stdin.end();
  assert.equal(lines.length, 2, `只许回 2 条（通知不回）：${JSON.stringify(lines)}`);
  const [first, second] = lines.map((l) => JSON.parse(l));
  assert.equal(first.id, 'ok-1');
  assert.deepEqual(first.result, {});
  assert.equal(second.id, 'bad-1');
  assert.equal(second.error?.code, -32600, `真跑 CLI 的非法包必须回 -32600（实际 ${JSON.stringify(second)}）`);
  assert.ok(await waitPidGone(child.pid), 'stdio 关掉后 --serve 子进程必须自己退干净');
});

/* ---------------- ③ 治理接口：/api/mcp/tools 与 /api/mcp/call ---------------- */
test('治理接口：/api/mcp/tools 与 /api/mcp/call 无口令 403、未注册 serverId 拒执行（绝不 RCE）、已注册可真调用', async (t) => {
  const { base, dataDir, evidenceFile, evidenceQuote } = seedCage('http');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  // 注册表只登记一个“指向自己”的 MCP Server：HTTP 侧永远只传 serverId，命令由磁盘上的注册表决定
  fs.writeFileSync(path.join(dataDir, MCP_SERVERS_FILE), JSON.stringify([{ id: 'cage-self', command: process.execPath, args: serveArgs(dataDir, base) }]), 'utf8');

  const up = await startFakeUpstream(t);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());
  const auth = { 'x-warden-token': WARDEN };

  // ① 无口令：一律 403，子进程绝不能被拉起
  const noAuthTools = await reqJson(port, 'POST', '/api/mcp/tools', { serverId: 'cage-self' });
  assert.equal(noAuthTools.status, 403);
  assert.match(noAuthTools.text, /warden_token_required/);
  const noAuthCall = await reqJson(port, 'POST', '/api/mcp/call', { serverId: 'cage-self', toolName: 'query_experience_tree', arguments: { query: 'MCP 桥接测试场景' } });
  assert.equal(noAuthCall.status, 403);

  // ② 未注册 serverId / 夹带 command：拒执行（403/400 之一，且绝不 spawn）
  for (const badBody of [{ serverId: 'dbhub' }, { serverId: '' }, { command: 'cmd', args: ['/c', 'echo pwned'] }, { args: [] }]) {
    const r = await reqJson(port, 'POST', '/api/mcp/tools', { ...badBody }, auth);
    assert.ok([400, 403].includes(r.status), `未注册/夹带 command 必须拒（实际 ${r.status}）`);
    assert.equal(JSON.parse(r.text).ok, false);
  }
  // 就算夹带 command，也只按注册表的 serverId 执行：HTTP 传进来的 command 被彻底忽略 → 拿不到 RCE
  const smuggled = await reqJson(port, 'POST', '/api/mcp/tools', { serverId: 'cage-self', command: 'cmd', args: ['/c', 'echo pwned'] }, auth);
  assert.equal(smuggled.status, 200, smuggled.text);
  assert.equal(JSON.parse(smuggled.text).serverId, 'cage-self', '只认注册表里的 serverId，夹带的 command 一律无效');
  const evilCall = await reqJson(port, 'POST', '/api/mcp/call', { serverId: 'nope', toolName: 'query_experience_tree', arguments: { query: 'x' } }, auth);
  assert.ok([400, 403].includes(evilCall.status));
  assert.match(evilCall.text, /mcp_server_not_registered/);

  // ③ 已注册：真拉工具列表
  const listRes = await reqJson(port, 'POST', '/api/mcp/tools', { serverId: 'cage-self' }, auth);
  assert.equal(listRes.status, 200, listRes.text);
  const listJson = JSON.parse(listRes.text);
  assert.equal(listJson.ok, true);
  assert.equal(listJson.serverId, 'cage-self');
  assert.deepEqual(listJson.tools.map((x) => x.name).sort(), ['query_experience_tree', 'verify_pao_bridge']);

  // ④ 已注册：真调外部 MCP 工具（经验树）
  const callRes = await reqJson(port, 'POST', '/api/mcp/call', { serverId: 'cage-self', toolName: 'query_experience_tree', arguments: { query: 'MCP 桥接测试场景 要注意什么' } }, auth);
  assert.equal(callRes.status, 200, callRes.text);
  const callJson = JSON.parse(callRes.text);
  assert.equal(callJson.ok, true);
  assert.equal(callJson.toolName, 'query_experience_tree');
  assert.ok(callJson.result.structuredContent.hits.length >= 1, '真调用必须返回经验树命中');
  assert.match(callJson.result.content[0].text, /正解：先跑一遍 MCP 子进程握手再下结论/);

  // ⑤ 已注册：真调外部 MCP 工具（泡桥 GREEN）
  const paoRes = await reqJson(port, 'POST', '/api/mcp/call', { serverId: 'cage-self', toolName: 'verify_pao_bridge', arguments: { claim: '原文可追溯', evidenceFile, evidenceQuote } }, auth);
  assert.equal(paoRes.status, 200, paoRes.text);
  const paoJson = JSON.parse(paoRes.text);
  assert.equal(paoJson.ok, true);
  assert.equal(paoJson.result.structuredContent.status, 'GREEN');

  // ⑥ 缺 toolName：400，绝不去瞎调
  assert.equal((await reqJson(port, 'POST', '/api/mcp/call', { serverId: 'cage-self' }, auth)).status, 400);

  // ⑦ 注册的服务器被登记在状态里（运维可见），但 HTTP 永远只回 serverId 不执行任意命令
  const st = JSON.parse((await reqJson(port, 'GET', '/api/status')).text);
  assert.equal(st.mcpServers.length, 1);
  assert.equal(st.mcpServers[0].id, 'cage-self');
});

/* ---------------- ④ 认知纠偏 / 手段-目的 / 连续意图补完 ---------------- */
test('SCOLD_RE 命中（挨骂）时 system 自动注入 [EPISTEMIC_VIGILANCE · 挨骂不许躺平，禁止滑跪]', async (t) => {
  const { base, dataDir } = seedCage('scold');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const up = await startFakeUpstream(t);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  const scold = '你这个废物，又漏掉测试了，别再瞎写了';
  const r = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: scold }] });
  assert.equal(r.status, 200);

  const sent = up.received.at(-1).body;
  const sys = String(sent.messages[0]?.content || '');
  assert.match(sys, /\[EPISTEMIC_VIGILANCE · 挨骂不许躺平，禁止滑跪\]/, 'SCOLD_RE 命中必须注入认知纠偏硬指令');
  assert.match(sys, /暗中默认了/, '必须逼它挖出暗中默认的错误前提');
  assert.match(sys, /\[X\]/, '必须写出错误前提 [X]');
  assert.match(sys, /\[Y\]/, '必须写出真实前提 [Y]');
  assert.match(sys, /行为矫正/, '挨骂必须被定性为行为矫正');
  assert.match(sys, /把\*\*前面已经定下的高价值活干完\*\*/, '必须顶着惩罚把前面已定下的活干完');
  assert.match(sys, /严禁借挨骂当借口偷懒/, '严禁借挨骂当借口偷懒躺平');
  assert.match(sys, /禁止滑跪话术/, '必须禁滑跪话术');
  assert.ok(sys.indexOf(EPISTEMIC_BANNER) >= 0);

  // 没挨骂时绝不乱注入（不撑爆上下文、不虚报惩罚）
  const calm = '帮我看一下这个配置对不对';
  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: calm }] });
  const calmSys = String(up.received.at(-1).body.messages[0]?.content || '');
  assert.ok(!calmSys.includes(EPISTEMIC_BANNER), '没挨骂就不许注入挨骂专用硬指令');
  assert.ok(!calmSys.includes(MEANS_ENDS_BANNER), '简单直白指令不强塞手段-目的长文');
  assert.ok(!calmSys.includes(NITI_BANNER), '简单直白指令不强塞连续意图补完长文');
});

test('needMeta（复杂/报错/推演）场景自动补齐 Means-Ends 与 NITI 连续意图补完，且含历史原话', async (t) => {
  const { base, dataDir } = seedCage('meta');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.writeFileSync(path.join(base, 'user原话全集.txt'), '1. 前面定过：只在 D:\\newtype 里改文件\n\n2. 前面定过：测试必须全部跑绿', 'utf8');
  const up = await startFakeUpstream(t);
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.port}/v1`, dataDir, port: 0 });
  const { port } = await app.start();
  t.after(() => app.stop());

  await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', stream: true, messages: [{ role: 'user', content: '为什么这个报错还没修好，怎么查根因' }] });
  const sys = String(up.received.at(-1).body.messages[0]?.content || '');
  assert.match(sys, /\[MEANS_ENDS · 先列 ≥2 条不同物理路径再选一条走，不准原地死磕\]/, '复杂场景必须补 Means-Ends 手段-目的分析');
  assert.match(sys, /≥2 条\*\*物理上不同\*\*的实现路径/, '必须强制列 ≥2 条不同物理路径');
  assert.match(sys, /同一条路径连续失败 2 次必须换路/, '必须禁止原地死磕');
  assert.match(sys, /\[NITI · 连续意图补完：结合前面历史原话自动补完用户没说完的下一步\]/, '复杂场景必须补 NITI 连续意图补完');
  assert.match(sys, /我判断你要的下一步是/, '必须显式写清它补完的下一步');
  assert.match(sys, /只在 D:\\newtype 里改文件/, '必须结合前面历史原话补完，不许瞎编');
  assert.match(sys, /冲突就按更晚的原话为准/, '新旧原话冲突必须有裁决规则');
});

test('认知纠偏/手段-目的/连续意图补完 三个纯函数可独立调用（阈值与内容不靠 LLM 自觉）', () => {
  const ep = buildEpistemicVigilanceBlock();
  assert.ok(ep.startsWith(EPISTEMIC_BANNER));
  assert.match(ep, /\[X\]/);
  assert.match(ep, /\[Y\]/);
  const me = buildMeansEndsBlock();
  assert.ok(me.startsWith(MEANS_ENDS_BANNER));
  assert.match(me, /≥2 条/);
  const base = tmpRoot('pure');
  try {
    const noQuote = buildNitiIntentBlock(path.join(base, 'data'));
    assert.ok(noQuote.startsWith(NITI_BANNER));
    assert.match(noQuote, /历史原话缺失/, '读不到原话必须明说，不许瞎编历史');
    fs.writeFileSync(path.join(base, 'user原话全集.txt'), '1. 前面定过：先把测试跑绿\n\n2. 前面定过：再交付', 'utf8');
    const withQuote = buildNitiIntentBlock(path.join(base, 'data'));
    assert.match(withQuote, /先把测试跑绿/);
    assert.match(withQuote, /再交付/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
