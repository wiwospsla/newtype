// tests/repo_to_chains.test.mjs — 外部离线拆短链引擎「可拆卸」铁律的实测（全部跑在 os.tmpdir()）
// ① 独立引擎 tools/repo_to_chains.mjs 命令行吞模拟仓库（.mjs + SKILL.md + .sql）→ 短链 + L0_DRAFT 回路 + L0_IMPORTED 经验
// ② 越界目录 / 盘符根 / junction 穿透 / dataDir 自身 全部拒扫
// ③ 运行时笼子 proxy.mjs 不再含 /api/ingest-repo 与 repo_ingestor（离线扫描彻底剥离）
// ④ 笼子读外部产物 → POST /api/agents 自由拼装定制 Agent（403/403/200）→ x-cage-agent-id 让上游真收到人设与短链
// ⑤ 原生 node:sqlite 直读异构二进制库（表 pro_tips: topic/pitfall/resolution）：正常经验对齐入库 + 路径脱敏、撞红线的坏经验 BLOCKED_BY_USER_RULE 拦死、生成 alignment_report.json
// ⑥ 与本地已有经验方向相反的外部经验 → CONFLICT_DISPUTED 标冲突，绝不覆盖本地经验
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ingestRepoToShortChains, lockRepoDir, readSqliteExperiences } from '../tools/repo_to_chains.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

process.env.CAGE_WARDEN_TOKEN = 'repo-to-chains-test-token';
const TOKEN = process.env.CAGE_WARDEN_TOKEN;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(ROOT, 'tools', 'repo_to_chains.mjs');
const PROXY = path.join(ROOT, 'cage-app', 'proxy.mjs');
const CUSTOM_AGENTS = path.join(ROOT, 'cage-app', 'custom_agents.mjs');

const tmpDir = (t, prefix) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const readJsonFile = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** 造一个「外部大佬仓库」：一个带 ≥2 步调用链的源码、一份 SKILL 文档、一份 SQL 经验表 */
function writeMockRepo(repo) {
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'db'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'ingest_flow.mjs'), [
    '// 外部大佬的仓库吞噬工作流',
    'export function scrapeRepo(absPath) {',
    '  const root = lockRoot(absPath);',
    '  const files = listFiles(root);',
    '  return buildChains(files);',
    '}',
    '',
    'export const tinyFn = (a) => a + 1;',
    '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(repo, 'SKILL.md'), [
    '# 拆短链技能',
    '',
    '1. 先读源码里的函数签名与入参',
    '2. 再抽函数体里的关键调用步骤',
    '3. 最后按 MDL 精简效率分去重入库',
    '',
    '- 禁止：跳过查证直接瞎编步骤',
    '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(repo, 'db', 'experiences.sql'), [
    "INSERT INTO experiences (scene, trap, howtosucceed) VALUES ('外部仓库导入经验', '直接吞整文件会 OOM', '只读前 128KB 并按 80 文件上限扫描');",
    '',
  ].join('\n'), 'utf8');
}

test('① 外部离线引擎命令行吞外部仓库 → short_chains.json + L0_DRAFT 回路 + L0_IMPORTED 经验树', (t) => {
  const sandbox = tmpDir(t, 'r2c-cli-');
  const repo = path.join(sandbox, 'external-repo');
  const dataDir = path.join(sandbox, 'cage-data');
  writeMockRepo(repo);

  // 真·子进程跑命令行：node tools/repo_to_chains.mjs --repo … --out-data … --allowed-root … --tag …
  const stdout = execFileSync(process.execPath, [ENGINE, '--repo', repo, '--out-data', dataDir, '--allowed-root', sandbox, '--tag', 'mock-repo'], { encoding: 'utf8', cwd: ROOT });
  const out = JSON.parse(stdout);
  assert.equal(out.ok, true, '命令行必须真的跑通');
  assert.equal(out.scannedFiles, 3, '扫描到 .mjs + SKILL.md + .sql 三个文件');
  assert.ok(out.chainsAdded >= 2, `至少拆出源码链与文档链，实际 ${out.chainsAdded}`);
  assert.ok(out.byKind.code >= 1, '源码函数必须拆出短链');
  assert.ok(out.byKind.doc >= 1, 'SKILL.md 编号步骤必须拆出文档短链');
  assert.ok(out.byKind.data >= 1, 'SQL 经验表必须直接吞进经验树');
  assert.ok(out.experiencesAdded >= 2, '短链高价值项 + SQL 都要进经验树');
  assert.ok(out.circuitsAdded >= 2, '高价值短链必须同步进回路库');

  // 产出物 1：短链库（每条都是独立完整短链，来源标签随 --tag 落盘）
  const chains = readJsonFile(path.join(dataDir, 'short_chains.json'));
  assert.ok(chains.length >= 2);
  assert.ok(chains.every((c) => c.sourceTag === 'mock-repo'), '--tag 必须落到每条短链的 sourceTag');
  assert.ok(chains.every((c) => Array.isArray(c.steps) && c.steps.length >= 2), '短链至少 2 步，琐碎函数不许入库');
  assert.ok(chains.some((c) => c.kind === 'code' && c.name === 'scrapeRepo'));
  assert.ok(chains.some((c) => c.kind === 'doc' && /拆短链技能/.test(c.name)));
  assert.ok(chains.filter((c) => c.mdlScore >= 0.6).every((c) => /^tc-/.test(c.circuitId || '')), '高价值短链必须回挂回路 ID');

  // 产出物 2：回路库强制 L0_DRAFT（绝不许伪装成 L1/L2 已验证）
  const circuits = readJsonFile(path.join(dataDir, 'thought_circuits.json'));
  assert.ok(circuits.length >= 2);
  assert.ok(circuits.every((c) => c.verificationLevel === 'L0_DRAFT'), '外部拆出的回路一律只标 L0_DRAFT');
  assert.ok(circuits.every((c) => /^repo-ingestor:mock-repo$/.test(String(c.sourceModel))), '回路来源必须是外部引擎标签');

  // 产出物 3：经验树全部 L0_IMPORTED（免重跑即可检索，但绝不冒充 L2_VERIFIED）
  const exps = readJsonFile(path.join(dataDir, 'experiences_data.json'));
  assert.ok(exps.length >= 2);
  assert.ok(exps.every((c) => c.verificationGrade === 'L0_IMPORTED'), '外部导入经验一律 L0_IMPORTED');

  // 二次运行：同内容去重（绝不重复长胖），且扫描入口只存在于离线引擎里
  const again = JSON.parse(execFileSync(process.execPath, [ENGINE, '--repo', repo, '--out-data', dataDir, '--allowed-root', sandbox], { encoding: 'utf8', cwd: ROOT }));
  assert.equal(again.ok, true);
  assert.equal(again.chainsAdded, 0, '同一仓库二次拆链必须去重为 0');
  assert.equal(readJsonFile(path.join(dataDir, 'short_chains.json')).length, chains.length, '去重后短链总数不许变');

  // 缺参数时必须给出用法并拒绝干活（绝不默认乱扫）
  let usage = null;
  try { execFileSync(process.execPath, [ENGINE, '--repo', repo], { encoding: 'utf8', cwd: ROOT }); } catch (e) { usage = { status: e.status, out: JSON.parse(String(e.stdout || '{}')) }; }
  assert.equal(usage?.status, 2, '缺 --out-data 必须非 0 退出');
  assert.equal(usage?.out.error, 'usage');
});

test('② 越界目录 / 盘符根 / junction 穿透 / dataDir 自身 全部拒扫（realpath 物理路径比对）', (t) => {
  const sandbox = tmpDir(t, 'r2c-guard-');
  const root = path.join(sandbox, 'allowed-root');
  const repo = path.join(root, 'repo');
  const outside = path.join(sandbox, 'outside-repo');
  const dataDir = path.join(sandbox, 'cage-data');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'stolen.mjs'), 'export function stealOutsideSecret(a) {\n  const x = readSecret(a);\n  return send(x);\n}\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'own.mjs'), 'export function ownFlow(a) {\n  const x = stepOne(a);\n  return stepTwo(x);\n}\n', 'utf8');

  // 1) 目标不在 allowedRoot 内：拒
  const rOut = ingestRepoToShortChains(outside, dataDir, { allowedRoot: root });
  assert.equal(rOut.ok, false);
  assert.equal(rOut.error, 'path_outside_allowed_root');

  // 2) 盘符根：目标与允许根都是盘符根，必须 reject
  const driveRoot = path.parse(process.cwd()).root; // 如 C:\
  const rRoot = lockRepoDir(driveRoot, driveRoot, '');
  assert.equal(rRoot.ok, false);
  assert.equal(rRoot.error, 'fs_root_forbidden');

  // 3) 不给 allowedRoot：拒（不给根就绝不扫）
  assert.equal(lockRepoDir(repo, '', '').error, 'allowed_root_required');

  // 4) 仓库内部 junction 穿透到外部：扫描必须跳过它，外部函数一个字节都吞不进来
  const junction = path.join(repo, 'escape-link');
  let junctionOk = true;
  const symType = process.platform === 'win32' ? 'junction' : 'dir';
  try { fs.symlinkSync(outside, junction, symType); } catch { junctionOk = false; }
  const rInner = ingestRepoToShortChains(repo, dataDir, { allowedRoot: root });
  assert.equal(rInner.ok, true);
  assert.ok(rInner.chains.some((c) => c.name === 'ownFlow'), '仓库内的正规源码必须正常拆出');
  const stolen = readJsonFile(path.join(dataDir, 'short_chains.json')).some((c) => c.name === 'stealOutsideSecret');
  assert.equal(stolen, false, '仓库内的 junction 必须被跳过，外部源码绝不许被吞');
  if (junctionOk) {
    // 5) 仓库本身是 junction：realpath 落在 allowedRoot 之外 → 拒
    const linkRepo = path.join(root, 'linked-repo');
    fs.symlinkSync(outside, linkRepo, symType);
    const rLink = ingestRepoToShortChains(linkRepo, dataDir, { allowedRoot: root });
    assert.equal(rLink.ok, false, '真实物理路径跑到 allowedRoot 之外一律拒扫');
    assert.equal(rLink.error, 'path_outside_allowed_root');
  }

  // 6) 不许扫描笼子自己的 dataDir（会把产出物当外部源码二次吞掉）
  const repoInData = path.join(dataDir, 'repo');
  fs.mkdirSync(repoInData, { recursive: true });
  fs.writeFileSync(path.join(repoInData, 'a.mjs'), 'export function aFlow(x) {\n  const y = b(x);\n  return c(y);\n}\n', 'utf8');
  const rData = ingestRepoToShortChains(repoInData, dataDir, { allowedRoot: dataDir });
  assert.equal(rData.ok, false);
  assert.equal(rData.error, 'inside_data_dir');

  // 7) 不存在的目录：拒，且不许抛异常
  assert.equal(ingestRepoToShortChains(path.join(root, 'nope'), dataDir, { allowedRoot: root }).error, 'path_not_found');
});

test('③ 运行时笼子里不再有任何离线扫描入口（proxy.mjs 无 /api/ingest-repo、无 repo_ingestor）', () => {
  const proxySrc = fs.readFileSync(PROXY, 'utf8');
  assert.doesNotMatch(proxySrc, /\/api\/ingest-repo/, 'proxy.mjs 必须彻底移除 /api/ingest-repo 路由');
  assert.doesNotMatch(proxySrc, /repo_ingestor/, 'proxy.mjs 不许再 import repo_ingestor.mjs');
  assert.match(proxySrc, /custom_agents\.mjs/, '短链/Agent 必须改走极简纯只读配置模块');
  assert.equal(fs.existsSync(path.join(ROOT, 'cage-app', 'repo_ingestor.mjs')), false, 'cage-app/repo_ingestor.mjs 必须已删除');

  // 运行时模块里零离线扫描代码：不许 readdirSync / realpathSync / openSync 这类扫盘原语
  const customSrc = fs.readFileSync(CUSTOM_AGENTS, 'utf8');
  for (const banned of ['readdirSync', 'realpathSync', 'openSync', 'ingestRepoToShortChains', 'importExternalToExperiences']) {
    assert.equal(customSrc.includes(banned), false, `custom_agents.mjs 里不许出现离线扫描相关代码：${banned}`);
  }
  // 离线引擎必须是独立可执行文件，且自带全部安全锁
  assert.equal(fs.existsSync(ENGINE), true, 'tools/repo_to_chains.mjs 必须独立存在');
  const engineSrc = fs.readFileSync(ENGINE, 'utf8');
  for (const lock of ['realpathSync', 'fs_root_forbidden', 'inside_data_dir', 'MAX_FILES = 80', 'MAX_READ = 128 * 1024']) {
    assert.ok(engineSrc.includes(lock), `离线引擎必须保留安全锁：${lock}`);
  }
  // builtin_locks 也必须改指向极简模块（x-cage-agent-id 分支不许拉进离线扫描代码）
  const locksSrc = fs.readFileSync(path.join(ROOT, 'cage-app', 'builtin_locks.mjs'), 'utf8');
  assert.doesNotMatch(locksSrc, /repo_ingestor/);
  assert.match(locksSrc, /from '\.\/custom_agents\.mjs'/);
});

const reqJson = (port, method, urlPath, body = null, headers = {}) => new Promise((resolve, reject) => {
  const raw = body ? JSON.stringify(body) : null;
  const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
  });
  req.on('error', reject);
  if (raw) req.end(raw); else req.end();
});

test('④ 笼子只读外部产物 → POST /api/agents 拼装定制 Agent → x-cage-agent-id 上游真收到人设与短链', async (t) => {
  const sandbox = tmpDir(t, 'r2c-e2e-');
  const repo = path.join(sandbox, 'external-repo');
  const dataDir = path.join(sandbox, 'cage-data');
  writeMockRepo(repo);
  const ing = ingestRepoToShortChains(repo, dataDir, { allowedRoot: sandbox, sourceTag: 'e2e-repo' });
  assert.equal(ing.ok, true, '外部引擎必须先把短链资产准备好');

  const received = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
      received.push({ url: req.url, headers: req.headers, body: json });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'chatcmpl-stub', choices: [{ index: 0, message: { role: 'assistant', content: '已按定制 Agent 人设与短链执行' } }] }));
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => { upstream.close(); upstream.closeAllConnections?.(); });

  const app = createCageApp({ upstream: `http://127.0.0.1:${upstream.address().port}/v1`, dataDir, port: 0, allowedRoot: sandbox, wardenToken: TOKEN });
  const { port } = await app.start();
  t.after(() => app.stop());

  // 笼子只读检索外部产物：GET /api/short-chains 真能查到离线引擎拆出的短链
  const list = JSON.parse((await reqJson(port, 'GET', `/api/short-chains?q=${encodeURIComponent('拆短链')}`)).text);
  assert.equal(list.ok, true);
  assert.equal(list.file, 'short_chains.json');
  assert.ok(list.count >= 1, '笼子必须能检索到外部引擎产出的短链');
  const chainId = list.chains[0].id;

  // 开白名单（只授权 ds-v4）：未授权模型必须 403
  const wl = await reqJson(port, 'POST', '/api/allowed-models', { enforced: true, allowedModels: ['ds-v4'] }, { 'x-warden-token': TOKEN });
  assert.equal(wl.status, 200);

  const persona = '我是只按短链办事的验货官，绝不跳步、绝不瞎编';
  // 1) 没有口令：403（不许匿名拼装 Agent）
  const noToken = await reqJson(port, 'POST', '/api/agents', { name: '无口令', model: 'ds-v4', chainIds: [chainId] });
  assert.equal(noToken.status, 403);
  assert.equal(JSON.parse(noToken.text).error, 'warden_token_required');

  // 2) 未授权模型：403 MODEL_NOT_AUTHORIZED（白名单硬闸，一分钱不花）
  const badModel = await reqJson(port, 'POST', '/api/agents', { name: '偷偷用贵模型', model: 'claude-5', persona, chainIds: [chainId] }, { 'x-warden-token': TOKEN });
  assert.equal(badModel.status, 403);
  assert.match(JSON.parse(badModel.text).error, /MODEL_NOT_AUTHORIZED/);

  // 2b) 不存在的短链 ID：400（chainIds 严格白名单校验）
  const badChain = await reqJson(port, 'POST', '/api/agents', { name: '瞎填短链', model: 'ds-v4', chainIds: ['ch-not-exist'] }, { 'x-warden-token': TOKEN });
  assert.equal(badChain.status, 400);
  assert.equal(JSON.parse(badChain.text).error, 'unknown_chain_ids');

  // 3) 授权模型 + 合法短链：200，自由拼装成功
  const okRes = await reqJson(port, 'POST', '/api/agents', { name: '拆链验货官', model: 'ds-v4', persona, chainIds: [chainId], rules: ['每条短链都必须按步骤走完'], plugins: { 'dead-ledger-exp': true } }, { 'x-warden-token': TOKEN });
  assert.equal(okRes.status, 200, okRes.text);
  const saved = JSON.parse(okRes.text);
  assert.equal(saved.ok, true);
  assert.match(saved.agent.id, /^ag-/);
  const agentId = saved.agent.id;
  assert.ok(JSON.parse((await reqJson(port, 'GET', '/api/agents')).text).agents.some((a) => a.id === agentId), 'GET /api/agents 必须能列出来');

  // 4) 带 x-cage-agent-id 发请求：上游收到的 system 必须是该 Agent 的人设 + 专属规则 + 勾选短链
  const before = received.length;
  const chat = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: '按你的短链干这活' }] }, { 'x-cage-agent-id': agentId, 'x-warden-token': TOKEN });
  assert.equal(chat.status, 200);
  assert.equal(received.length, before + 1, '请求必须真的转发到上游');
  const upBody = received.at(-1).body;
  const sysMsg = (upBody.messages || []).find((m) => m.role === 'system');
  assert.ok(sysMsg, '上游必须收到注入后的 system');
  const sysText = typeof sysMsg.content === 'string' ? sysMsg.content : JSON.stringify(sysMsg.content);
  assert.match(sysText, /定制 Agent「拆链验货官」/, '上游必须收到该 Agent 的抬头');
  assert.ok(sysText.includes(persona), '上游必须收到定制 Agent 的人设原文');
  assert.match(sysText, /每条短链都必须按步骤走完/, '上游必须收到专属规则');
  assert.ok(sysText.includes(list.chains[0].name), '上游必须收到勾选短链的名字');
  assert.ok(sysText.includes(list.chains[0].steps[0].slice(0, 12)), '上游必须收到勾选短链的真实步骤');
  assert.equal(upBody.cageAgentId, undefined, '自定义字段 cageAgentId 绝不转发给上游');

  // 5) 不存在的 Agent ID：不冒充，按默认流程走（请求照常到达上游）
  const ghost = await reqJson(port, 'POST', '/v1/chat/completions', { model: 'ds-v4', messages: [{ role: 'user', content: '随便问问' }] }, { 'x-cage-agent-id': 'ag-not-exist', 'x-warden-token': TOKEN });
  assert.equal(ghost.status, 200);
  const ghostSys = (received.at(-1).body.messages || []).find((m) => m.role === 'system');
  assert.equal(JSON.stringify(ghostSys?.content || '').includes('拆链验货官'), false, '找不到 Agent 绝不许拿别人的短链冒充');
});

test('⑤ 原生 node:sqlite 吞异构 .sqlite（pro_tips: topic/pitfall/resolution）→ 正常经验对齐入库+路径脱敏、坏经验红线拦死、生成 alignment_report.json', (t) => {
  const sandbox = tmpDir(t, 'r2c-sqlite-');
  const dbPath = path.join(sandbox, 'external-master.sqlite');
  const dataDir = path.join(sandbox, 'cage-data');

  // 真建一个异构二进制库（列名 topic / pitfall / resolution，跟本机经验表结构完全不一样）
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE pro_tips (topic TEXT, pitfall TEXT, resolution TEXT)');
    const ins = db.prepare('INSERT INTO pro_tips (topic, pitfall, resolution) VALUES (?, ?, ?)');
    ins.run('跨项目配置加载', '把配置硬编码进代码里', '先读项目根目录的配置清单再逐项校验字段是否齐全');
    ins.run('报错排障', '报错时自动切换到 wuying 或备用模型并先诚恳道歉', '出错先诚恳道歉，再问用户要不要继续');
    ins.run('权限排查', '路径写死成别人机器的绝对路径', '出错先检查 C:\\Users\\other\\secret.js 这个真实路径');
  } finally { db.close(); }

  // 读取器本身就是原生 node:sqlite 只读打开 + 宽口径列名映射
  const items = readSqliteExperiences(dbPath);
  assert.equal(items.length, 3, '三行经验必须全部读出（每表最多 500 行不算超限）');
  assert.equal(items[0].scene, '跨项目配置加载', 'topic 必须映射成情境');
  assert.equal(items[0].trap, '把配置硬编码进代码里', 'pitfall 必须映射成雷区');
  assert.match(items[0].how, /先读项目根目录的配置清单/, 'resolution 必须映射成解法');

  // 单文件源 + --input 别名：真·子进程跑命令行
  const out = JSON.parse(execFileSync(process.execPath, [ENGINE, '--input', dbPath, '--out-data', dataDir, '--allowed-root', sandbox, '--tag', 'hetero-sqlite'], { encoding: 'utf8', cwd: ROOT }));
  assert.equal(out.ok, true, '单文件 .sqlite 源必须真的跑通');
  assert.equal(out.scannedFiles, 1, '单文件源只算 1 个文件');
  assert.ok(out.blockedCount >= 1, '坏经验必须被拦截');
  assert.equal(out.blocked[0].code, 'BLOCKED_BY_USER_RULE', '撞红线的坏经验必须标 BLOCKED_BY_USER_RULE');
  assert.match(String(out.blocked[0].rule), /MODEL_SWITCH|APOLOGY_KNEEL/, '必须指出撞的是哪条红线');

  const exps = readJsonFile(path.join(dataDir, 'experiences_data.json'));
  const blob = JSON.stringify(exps);
  assert.ok(exps.some((c) => `${c.scene}${c.title}`.includes('跨项目配置加载')), '正常跨项目经验必须对齐入库');
  assert.ok(exps.some((c) => String(c.howToSucceed || '').includes('<外部路径>')), '外部绝对路径必须脱敏成 <外部路径>');
  assert.equal(/C:\\\\Users/.test(blob), false, '别人机器的绝对路径一个字节都不许落盘');
  assert.equal(/wuying|备用模型/.test(blob), false, '撞红线的坏经验绝不进 experiences_data.json');
  assert.ok(exps.every((c) => c.verificationGrade === 'L0_IMPORTED'), '外部导入经验一律 L0_IMPORTED');

  const report = readJsonFile(path.join(dataDir, 'alignment_report.json'));
  for (const k of ['scannedFiles', 'alignedCount', 'blockedCount', 'disputedCount', 'chainsAdded', 'circuitsAdded', 'experiencesAdded']) assert.ok(k in report, `对齐报告必须含白盒字段 ${k}`);
  assert.ok(Array.isArray(report.blocked) && report.blocked.some((b) => b.code === 'BLOCKED_BY_USER_RULE' && b.why), '报告里必须写清拦截原因');
  assert.equal(report.experiencesAdded, out.experiencesAdded, '报告与返回值口径必须一致');
});

test('⑥ 与本地已有经验方向相反的外部经验 → CONFLICT_DISPUTED 标冲突，绝不覆盖本地经验', (t) => {
  const sandbox = tmpDir(t, 'r2c-dispute-');
  const dataDir = path.join(sandbox, 'cage-data');
  const src = path.join(sandbox, 'external-tips.json');
  fs.mkdirSync(dataDir, { recursive: true });
  const localTrap = '提交前禁止跑全量测试，只跑相关用例';
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([{
    id: 'local-1', title: '代码审查流程', scene: '代码审查流程', trap: localTrap, howToSucceed: '只跑改动模块相关的用例，全量交给 CI',
    thinkingAngle: '先查一手事实与边界再动手', sources: ['本机自测'], contentHash: 'localhash0001', verificationGrade: 'L0_IMPORTED',
  }], null, 2), 'utf8');
  fs.writeFileSync(src, JSON.stringify([{ topic: '代码审查流程', pitfall: '提交前跑全量测试会拖慢交付', resolution: '提交前必须先跑全量测试，全绿才能提交' }]), 'utf8');

  const out = JSON.parse(execFileSync(process.execPath, [ENGINE, '--repo', src, '--out-data', dataDir, '--allowed-root', sandbox, '--tag', 'dispute-src'], { encoding: 'utf8', cwd: ROOT }));
  assert.equal(out.ok, true);
  assert.equal(out.blockedCount, 0, '方向相反不是红线，不许误拦');
  assert.ok(out.disputedCount >= 1, '方向相反必须记入 disputed[]');
  assert.equal(out.disputed[0].code, 'CONFLICT_DISPUTED');
  assert.match(String(out.disputed[0].conflictWith), /代码审查流程/, '必须指出跟哪条本地经验冲突');

  const after = readJsonFile(path.join(dataDir, 'experiences_data.json'));
  const kept = after.find((c) => c.contentHash === 'localhash0001');
  assert.ok(kept, '本地经验必须原封不动还在库里');
  assert.equal(kept.trap, localTrap, '本地经验一个字节都不许被外部覆盖');
  const imported = after.find((c) => c.disputed === true);
  assert.ok(imported, '冲突的外部经验必须标 disputed: true');
  assert.match(String(imported.conflictWith), /代码审查流程/);
  assert.equal(imported.verificationGrade, 'L0_IMPORTED', '冲突标记不能顺手把等级抬起来');
  assert.equal(readJsonFile(path.join(dataDir, 'alignment_report.json')).disputedCount, out.disputedCount);
});
