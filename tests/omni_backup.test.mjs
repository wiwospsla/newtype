// tests/omni_backup.test.mjs — 后台定时备份 + 全能 Agent 底座的实测（全部跑在 os.tmpdir() 临时目录）
// 断言口径：① 真实复制 + sha256 manifest + 绝不复制明文 warden_token.txt + 超 keepMax 自动清最旧；
// ② 短间隔定时真的多次自动备份、stop() 之后不再新增（runNow 也只回 scheduler_stopped）；
// ③ GET /api/backups 与 POST /api/backups/run 无口令 403、有口令 200；
// ④ 专才路由 + 经验树 + 思维回路同时命中，runOmniAgent 真跑闭环，未授权模型被白名单拦成 0 请求；
// ⑤-⑧ 最安全备份标准（3-2-1-1-0 / Restic / Borg）：内容级脱敏、独立验真 + 防篡改恢复、AES-256-GCM 加密、绝不删好留坏。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runBackupSnapshot, startBackupScheduler, verifyBackupSnapshot, restoreBackupSnapshot, pruneOld } from '../cage-app/auto_backup.mjs';
import { planOmniExecution, runOmniAgent } from '../cage-app/omni_agent.mjs';
import { writeWhitelist } from '../cage-app/model_whitelist.mjs';
import { distillThoughtCircuit } from '../cage-app/thought_circuits.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
/** 造一套「上级目录 + dataDir」的最小真实数据目录（含明文口令，用来验证备份绝不泄漏） */
function seedDataDir(root) {
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const core = {
    'experiences_data.json': '[{"scene":"测试经验"}]',
    'scold_lessons.json': '[]',
    'thought_circuits.json': '[]',
    'evolved_guards.json': '[]',
    'custom_rules.json': '[]',
    'adaptive_cage.json': '{"pressure":0}',
    'allowed_models.json': '{"enforced":false}',
    'warden_runs.json': '[]',
    'latest_report.md': '# 后台巡检报告\n',
  };
  for (const [n, c] of Object.entries(core)) fs.writeFileSync(path.join(dataDir, n), c, 'utf8');
  fs.writeFileSync(path.join(root, 'user原话全集.txt'), '用户原话原文的第一句\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'warden_token.txt'), 'SECRET-TOKEN-MUST-NEVER-BE-BACKED-UP', 'utf8');
  return { dataDir, core };
}
const backupDirs = (backupRoot) => {
  try { return fs.readdirSync(backupRoot).filter((n) => n.startsWith('backup-')).sort(); } catch { return []; }
};
function reqJson(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body === null || body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { ...(raw ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) } : {}), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (raw) req.end(raw); else req.end();
  });
}
const bodyOf = (r) => { try { return JSON.parse(r.text); } catch { return null; } };
/** 只数请求数的假服务（给 runOmniAgent 当假笼子 / 假上游，证明「一个请求都没发出去」） */
async function countingServer(t) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      hits.push({ url: req.url, raw: Buffer.concat(chunks).toString('utf8') });
      const payload = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"pass":true,"critique":"ok","experience":{"scene":"写代码前先查证真实文件原文","trap":"凭记忆改代码","howToSucceed":"先读原文再改"}}' } }] });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return { hits, base: `http://127.0.0.1:${server.address().port}/v1` };
}

/* ---------------- ① 快照：真复制 + sha256 manifest + 绝不复制 warden_token.txt + 超 keepMax 清最旧 ---------------- */
test('① runBackupSnapshot：真实复制核心资产 + sha256 manifest + 绝不复制明文 warden_token.txt + 超 keepMax 自动清理最旧', (t) => {
  const root = tmpRoot(t);
  const { dataDir, core } = seedDataDir(root);
  const backupRoot = path.join(root, 'backups');

  const made = [];
  for (let i = 0; i < 4; i++) made.push(runBackupSnapshot(dataDir, { backupRoot, keepMax: 2 }));

  // ①-a keepMax=2：目录只剩最近 2 个，最旧的两个被物理删掉（绝不无限堆盘）
  const names = backupDirs(backupRoot);
  assert.equal(names.length, 2, 'keepMax=2 必须只留 2 个备份目录');
  const kept = names.map((n) => path.join(backupRoot, n));
  assert.deepEqual(kept, [made[2].backupDir, made[3].backupDir], '留的必须是最新的两个（名字=创建顺序）');
  assert.equal(fs.existsSync(made[0].backupDir), false, '最旧备份必须被物理清理');
  assert.equal(fs.existsSync(made[1].backupDir), false, '第 2 旧备份也必须被清理（留 2 份就只留最新的 2 份）');
  assert.equal(fs.existsSync(made[2].backupDir), true, '倒数第二个还在 keepMax 内，不许误删');
  assert.deepEqual(made[3].pruned, [made[1].name], '第 4 次快照必须报出它清掉了哪一个');

  // ①-b 每个核心资产都真被复制，manifest 里的 sha256 / 字节数与原文逐字节对得上
  const latest = made[3];
  const manifest = JSON.parse(fs.readFileSync(path.join(latest.backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.backupName, latest.name);
  assert.equal(manifest.files.length, 10, '9 个 dataDir 核心资产 + 上级目录 user原话全集.txt 必须都在 manifest 里');
  for (const [n, c] of Object.entries(core)) {
    const entry = manifest.files.find((f) => f.file === n);
    assert.ok(entry, `manifest 必须记录 ${n}`);
    assert.equal(entry.bytes, Buffer.byteLength(c, 'utf8'), `${n} 的字节数必须是真实字节数`);
    assert.equal(entry.sha256, sha256(Buffer.from(c, 'utf8')), `${n} 的 sha256 必须与原文一致`);
    assert.equal(fs.readFileSync(path.join(latest.backupDir, n), 'utf8'), c, `备份里的 ${n} 必须与原文逐字节一致`);
  }
  const parentCopy = manifest.files.find((f) => f.file === 'user原话全集.txt');
  assert.ok(parentCopy && parentCopy.bytes > 0, '上级目录的 user原话全集.txt 必须一起备份');
  assert.equal(fs.readFileSync(path.join(latest.backupDir, 'user原话全集.txt'), 'utf8'), '用户原话原文的第一句\n');

  // ①-c ★ 明文口令绝不许进备份：目录里没有、manifest 里没有、连内容都不许出现
  for (const dir of kept) {
    assert.equal(fs.existsSync(path.join(dir, 'warden_token.txt')), false, '绝不许复制明文 warden_token.txt');
    assert.ok(!fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').includes('SECRET-TOKEN-MUST-NEVER-BE-BACKED-UP'), 'manifest 里绝不许出现口令明文');
  }
  assert.equal(latest.files.some((f) => f.file === 'warden_token.txt'), false, 'files 清单里绝不许有 warden_token.txt');
  assert.ok(latest.skippedSecrets.includes('warden_token.txt'), 'skippedSecrets 必须留痕：口令是被明确挡下的');
  assert.ok(manifest.excludedSecrets.includes('warden_token.txt'));
  assert.ok(fs.existsSync(path.join(dataDir, 'warden_token.txt')), '源目录里的口令文件必须原样不动（备份不删源）');
});

/* ---------------- ② 定时调度：启动立即快照 + 短间隔自动多次备份 + stop() 后不再新增 ---------------- */
test('② startBackupScheduler：启动立即快照 + 60ms 短间隔自动多次备份，stop() 之后不再新增任何备份', async (t) => {
  const root = tmpRoot(t);
  const { dataDir } = seedDataDir(root);
  const backupRoot = path.join(root, 'bk');
  const sched = startBackupScheduler(dataDir, { backupRoot, intervalMs: 60, keepMax: 10 });
  t.after(() => sched.stop());

  // ②-a 启动立即做一次（绝不等第一个周期到）
  assert.equal(backupDirs(backupRoot).length, 1, '启动必须立即做一次快照');
  assert.ok(sched.stats().lastBackupAt, 'stats 必须给出最近一次备份时间');

  // ②-b 定时器真的在自动跑：60ms 间隔等 320ms，至少要多出 2 次
  await sleep(320);
  const grown = backupDirs(backupRoot).length;
  assert.ok(grown >= 3, `60ms 间隔必须自动触发多次备份，实际只有 ${grown} 份`);
  assert.ok(sched.stats().backupsCount >= 3);
  assert.ok(sched.stats().runs >= 3, 'runNow 调用次数必须跟着涨');

  // ②-c stop() 干净停掉：之后不许再新增，手动 runNow() 也只能回 scheduler_stopped
  const runsBefore = sched.stats().runs;
  sched.stop();
  assert.equal(sched.isStopped(), true, 'stop() 必须让调度器进入 stopped 状态');
  const afterStop = backupDirs(backupRoot).length;
  const staleRun = sched.runNow();
  assert.equal(staleRun.ok, false, 'stop() 之后 runNow() 必须拒绝执行');
  assert.equal(staleRun.error, 'scheduler_stopped');
  assert.equal(sched.stats().runs, runsBefore, 'stop() 之后 runNow() 绝不许真的落一份备份');
  await sleep(260);
  assert.equal(backupDirs(backupRoot).length, afterStop, 'stop() 之后绝不许再自动备份');
  // listBackups 与磁盘一致（最新在前由接口负责，这里按名字=创建顺序）
  assert.equal(sched.listBackups().length, afterStop);
  assert.equal(sched.listBackups().at(-1).at, sched.stats().lastBackupAt, '清单最后一条就是最近一次快照');
});

/* ---------------- ③ 接入 proxy：GET /api/backups 与 POST /api/backups/run 无口令 403、有口令 200 ---------------- */
test('③ proxy 接入：GET /api/backups + POST /api/backups/run 无口令/跨站 403、有口令 200，/api/monitor 回显 backupsCount 与 lastBackupAt', async (t) => {
  const root = tmpRoot(t);
  const { dataDir } = seedDataDir(root);
  let upstreamHits = 0;
  const server = http.createServer((req, res) => { upstreamHits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"choices":[{"message":{"content":"ok"}}]}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  const app = createCageApp({ upstream: `http://127.0.0.1:${server.address().port}/v1`, dataDir, port: 0, allowedRoot: dataDir });
  const { port } = await app.start();
  t.after(() => app.stop());
  const WARDEN = app.wardenToken;
  const authed = (u, b) => reqJson(port, 'POST', u, b, { 'x-warden-token': WARDEN });

  // ③-a 启动即备份：清单里有 1 份，最近一次备份时间是可解析的 ISO 时间
  const nakedList = await reqJson(port, 'GET', '/api/backups', null, { 'x-warden-token': '' });
  assert.equal(nakedList.status, 403, '无口令读备份清单必须 403');
  assert.equal(bodyOf(nakedList)?.ok, false);
  const list1 = await reqJson(port, 'GET', '/api/backups', null, { 'x-warden-token': WARDEN });
  assert.equal(list1.status, 200, '有口令读备份清单必须 200');
  const b1 = bodyOf(list1);
  assert.equal(b1.ok, true);
  assert.ok(b1.backupsCount >= 1, 'proxy 启动必须已经自动备份过至少 1 份');
  assert.equal(b1.backups.length, b1.backupsCount);
  assert.ok(!Number.isNaN(Date.parse(b1.lastBackupAt)), 'lastBackupAt 必须是可解析的真实时间');
  assert.ok(b1.backups[0].files >= 1, '备份里必须有真实文件（latest_report.md 至少 1 个）');

  // ③-b 手动备份：裸 curl 403 且绝不新增，带口令 200 且真的多出一份
  const nakedRun = await reqJson(port, 'POST', '/api/backups/run', {}, { 'x-warden-token': '' });
  assert.equal(nakedRun.status, 403, '无口令手动备份必须 403');
  assert.equal(backupDirs(path.join(dataDir, 'backups')).length, b1.backupsCount, '403 之后绝不许偷偷备份');
  const run1 = await authed('/api/backups/run', {});
  assert.equal(run1.status, 200, '有口令手动备份必须 200');
  const r1 = bodyOf(run1);
  assert.equal(r1.ok, true);
  assert.equal(r1.backupsCount, b1.backupsCount + 1, '手动备份必须真的多出一份');
  assert.ok(fs.existsSync(r1.backup.backupDir), '返回的备份目录必须真实存在');
  assert.ok(r1.backup.files.some((f) => f.file === 'experiences_data.json'), '手动备份必须拷到核心资产');

  // ③-c 跨站 CSRF：会话 Cookie + 非 application/json 一律 403（浏览器自动带 Cookie 也顶不进来）
  const auth = await reqJson(port, 'POST', '/api/auth', { token: WARDEN }, { 'content-type': 'application/json' });
  assert.equal(auth.status, 200);
  const ck = [].concat(auth.headers['set-cookie'] || []).join('; ').match(/cage_warden=([0-9a-fA-F]+)/)[1];
  const csrf = await reqJson(port, 'POST', '/api/backups/run', { x: 1 }, { cookie: `cage_warden=${ck}`, 'content-type': 'text/plain' });
  assert.equal(csrf.status, 403, 'Cookie 鉴权 + 非 JSON 必须 403');
  assert.equal(bodyOf(csrf)?.error, 'csrf_content_type_required');
  const viaCookie = await reqJson(port, 'POST', '/api/backups/run', {}, { cookie: `cage_warden=${ck}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` });
  assert.equal(viaCookie.status, 200, '同站 Cookie + application/json 必须 200');
  assert.equal(upstreamHits, 0, '备份接口一个字节都不许打到上游');

  // ③-d /api/monitor 回显 backupsCount 与 lastBackupAt
  const mon = bodyOf(await reqJson(port, 'GET', '/api/monitor'));
  assert.equal(mon.backupsCount, bodyOf(await reqJson(port, 'GET', '/api/backups', null, { 'x-warden-token': WARDEN })).backupsCount, '/api/monitor 的 backupsCount 必须与备份清单一致');
  assert.ok(!Number.isNaN(Date.parse(mon.lastBackupAt)), '/api/monitor 必须回显 lastBackupAt');

  // ③-e 集成层再验一次：备份目录里绝没有明文口令（源码目录里确实有）
  assert.ok(fs.existsSync(path.join(dataDir, 'warden_token.txt')));
  for (const dir of backupDirs(path.join(dataDir, 'backups')).map((n) => path.join(dataDir, 'backups', n))) {
    assert.equal(fs.existsSync(path.join(dir, 'warden_token.txt')), false, '集成备份也绝不许带明文口令');
  }
});

/* ---------------- ④ 全能 Agent：专才路由 + 经验树 + 回路同时命中；真跑闭环；未授权模型 0 请求 ---------------- */
test('④ planOmniExecution 正确路由专才 + 同时命中经验树与思维回路；runOmniAgent 跑通假上游闭环；未授权模型被白名单拦成 0 请求', async (t) => {
  const root = tmpRoot(t);
  const { dataDir } = seedDataDir(root);
  // 种一条经验卡（情境与任务高度重合）+ 一条思维回路（触发条件能命中任务）
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([{
    id: 'exp-1', scene: '写代码前先查证真实文件原文', trap: '凭记忆改代码不读原文', howToSucceed: '先读真实文件原文再改', source: 'test-seed',
  }]), 'utf8');
  distillThoughtCircuit(dataDir, {
    problemType: '写代码前先查证真实文件原文',
    triggerPattern: '写代码',
    steps: ['先读真实文件原文', '改完跑真实验证命令', '拿出输出证明再交付'],
    antiTrap: '凭记忆改代码不读原文',
    sourceModel: 'test-seed',
  });

  // ④-a 专才路由：代码 / 审计 / 调研 / 通用总管 各走各的
  const coder = planOmniExecution(dataDir, '写代码前先查证真实文件原文再改');
  assert.equal(coder.role, 'coder', '写代码类任务必须路由到 coder 专才');
  assert.equal(coder.routed, true);
  assert.ok(coder.boundary.length >= 2, '专才必须带边界约束');
  assert.ok(coder.treeHits.length >= 1, '必须命中经验树前置避坑情境');
  assert.ok(coder.circuits.length >= 1, '必须命中可移植思维回路');
  assert.match(coder.executionPack.enrichedTask, /经验树命中前置情境/, '执行包必须明牌注入经验树');
  assert.match(coder.executionPack.enrichedTask, /思维回路/, '执行包必须明牌注入思维回路');
  assert.match(coder.executionPack.enrichedTask, /角色边界必须守住/);
  assert.equal(planOmniExecution(dataDir, '审计这段代码的安全漏洞与越权风险').role, 'auditor', '审计类任务必须路由到 auditor');
  assert.equal(planOmniExecution(dataDir, '调研开源 Agent 框架的论文与对比选型').role, 'researcher', '调研类任务必须路由到 researcher');
  assert.equal(planOmniExecution(dataDir, '今天天气怎么样').role, 'general', '无专才信号必须落到 general 总管');

  // ④-b runOmniAgent 真跑闭环（假笼子 + 假上游都在计数）
  const cage = await countingServer(t);
  const real = await countingServer(t);
  writeWhitelist(dataDir, { enforced: true, allowedModels: ['deepseek-v4-flash'], blockedUpstreams: [] });
  const out = await runOmniAgent({
    task: '写代码前先查证真实文件原文再改', dataDir, cageBaseUrl: cage.base, upstreamBaseUrl: real.base,
    inmateModel: 'deepseek-v4-flash', wardenModel: 'deepseek-v4-flash', rotateRoles: false, maxRounds: 1,
  });
  assert.equal(out.ok, true);
  assert.equal(out.plan.role, 'coder');
  assert.equal(out.result.accepted, true, '监工放行后 accepted 必须为 true');
  assert.ok(out.result.circuitId, '过关必须自动提炼一条可移植思维回路');
  assert.ok(cage.hits.length > 0 && real.hits.length > 0, '授权模型必须真的发出请求（笼子 + 上游各一次）');
  assert.match(cage.hits[0].raw, /总管派活/, '囚犯收到的必须是总管拼好的执行包');
  assert.ok(fs.existsSync(path.join(dataDir, 'latest_report.md')), '跑完必须自动刷一次后台巡检汇报');
  assert.match(fs.readFileSync(path.join(dataDir, 'latest_report.md'), 'utf8'), /后台持续自动巡检汇报/);

  // ④-c 未授权模型：白名单在发任何请求之前拦住 => 0 请求，绝不许先跑起来再拦
  const cage2 = await countingServer(t);
  const real2 = await countingServer(t);
  await assert.rejects(
    () => runOmniAgent({ task: '写代码前先查证真实文件原文再改', dataDir, cageBaseUrl: cage2.base, upstreamBaseUrl: real2.base, inmateModel: 'deepseek-v4-flash', wardenModel: 'qwen3.7-plus', rotateRoles: false, maxRounds: 1 }),
    (e) => {
      assert.match(String(e.message), /MODEL_NOT_AUTHORIZED/);
      assert.equal(e.code, 'MODEL_NOT_AUTHORIZED');
      return true;
    },
  );
  assert.equal(cage2.hits.length, 0, '未授权模型：假笼子必须收到 0 个请求');
  assert.equal(real2.hits.length, 0, '未授权模型：假上游必须收到 0 个请求（一分钱不花）');
});

/* ---------------- ⑤ 最安全备份标准 · 内容级密钥脱敏：日志/原话里混进的密钥一律 [REDACTED_SECRET] ---------------- */
test('⑤ 内容级密钥脱敏：原话/日志里混入的 sk-、Bearer、?auth= 明文密钥全部变成 [REDACTED_SECRET]，备份内零明文泄漏', (t) => {
  const root = tmpRoot(t);
  const { dataDir } = seedDataDir(root);
  const backupRoot = path.join(root, 'bk-redact');
  const LEAKS = ['sk-secret1234567890', 'tok1234567890ab', '0123456789abcdef0123456789abcdef', 'abc123456789xyz'];
  fs.writeFileSync(path.join(root, 'user原话全集.txt'), `用户原话：我的 key 是 sk-secret1234567890，别外传\n日志：Authorization: Bearer tok1234567890ab\n回调：https://cage.local/api/auth?auth=0123456789abcdef0123456789abcdef\n`, 'utf8');
  fs.writeFileSync(path.join(dataDir, 'latest_report.md'), `# 后台巡检报告\n拿货凭证 sk-secret1234567890 都写进日志了\n网关密钥 DEEPSEEK_API_KEY=abc123456789xyz 也在日志里\n`, 'utf8');

  const made = runBackupSnapshot(dataDir, { backupRoot });
  assert.equal(made.ok, true);
  assert.ok(made.redactedCount >= 5, `脱敏计数必须真实统计（原话 3 处 + 报告 2 处），实际 ${made.redactedCount}`);

  const manifest = JSON.parse(fs.readFileSync(path.join(made.backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.redactedCount, made.redactedCount, 'manifest 必须记下 redactedCount');
  const reportEntry = manifest.files.find((f) => f.file === 'latest_report.md');
  assert.equal(reportEntry.redacted, 2, 'manifest 必须逐文件记下脱敏次数（报告里 2 处）');
  assert.equal(reportEntry.bytes, Buffer.byteLength(fs.readFileSync(path.join(made.backupDir, 'latest_report.md'), 'utf8'), 'utf8'), '字节数必须是脱敏后真实落盘的字节数');

  // ⑤-a ★ 备份目录里每一个文件（含 manifest.json）都不许出现任何一处明文密钥
  const stored = fs.readdirSync(made.backupDir);
  assert.ok(stored.length >= 10, '备份目录里必须有真实文件');
  for (const n of stored) {
    const buf = fs.readFileSync(path.join(made.backupDir, n));
    for (const leak of LEAKS) assert.equal(buf.includes(Buffer.from(leak, 'utf8')), false, `${n} 里绝不许出现明文密钥 ${leak}`);
  }
  // ⑤-b 敏感处全成 [REDACTED_SECRET]，非密钥正文原样保留（脱敏不许毁数据）
  const report = fs.readFileSync(path.join(made.backupDir, 'latest_report.md'), 'utf8');
  const words = fs.readFileSync(path.join(made.backupDir, 'user原话全集.txt'), 'utf8');
  assert.equal((report.match(/\[REDACTED_SECRET\]/g) || []).length, 2, '报告里 2 处密钥必须全部脱敏');
  assert.equal((words.match(/\[REDACTED_SECRET\]/g) || []).length, 3, '原话里 3 处密钥必须全部脱敏');
  assert.ok(report.includes('也在日志里') && report.includes('都写进日志了'), '非密钥正文必须原样保留');
  assert.ok(words.includes('别外传') && words.includes('Authorization'), '原话正文必须原样保留');
  // ⑤-c 脱敏后的备份依然是完整可验真的备份（脱敏不改坏备份的可恢复性）
  const v = verifyBackupSnapshot(made.backupDir);
  assert.equal(v.ok, true);
  assert.equal(v.verifiedFiles, 10);
});

/* ---------------- ⑥ 独立验真 + 防篡改恢复：完整备份验真并原子还原；改坏 1 字节立刻判 tampered 且拒绝恢复 ---------------- */
test('⑥ verifyBackupSnapshot + restoreBackupSnapshot：完整备份验真通过并原子还原；改坏 1 字节立刻 tampered 且拒绝恢复', (t) => {
  const root = tmpRoot(t);
  const { dataDir, core } = seedDataDir(root);
  const backupRoot = path.join(root, 'bk-verify');
  const made = runBackupSnapshot(dataDir, { backupRoot });

  // ⑥-a 完整备份：验真通过 + 逐文件核对
  const v = verifyBackupSnapshot(made.backupDir);
  assert.equal(v.ok, true, '刚自验过再验一次也必须 100% 通过');
  assert.equal(v.verifiedFiles, 10, '9 个核心资产 + 原话全集.txt 全都要验到');
  assert.deepEqual(v.tampered, []);
  assert.deepEqual(v.missing, []);
  assert.equal(v.encrypted, false, '没传口令就是明文脱敏备份');

  // ⑥-b 原子还原：逐字节一致，且绝不许连带造出口令文件
  const restored = path.join(root, 'restored');
  const rs = restoreBackupSnapshot(made.backupDir, restored);
  assert.equal(rs.ok, true);
  assert.equal(rs.restoredCount, 10);
  for (const [n, c] of Object.entries(core)) assert.equal(fs.readFileSync(path.join(restored, n), 'utf8'), c, `还原的 ${n} 必须与原文逐字节一致`);
  assert.equal(fs.readFileSync(path.join(restored, 'user原话全集.txt'), 'utf8'), '用户原话原文的第一句\n');
  assert.equal(fs.existsSync(path.join(restored, 'warden_token.txt')), false, '还原也绝不许凭空造出口令文件');

  // ⑥-c ★ 故意改坏备份里 1 个字节：verify 立刻判 ok:false + tampered 非空，restore 直接拒绝
  const victim = path.join(made.backupDir, 'experiences_data.json');
  const bad = fs.readFileSync(victim);
  bad[3] = bad[3] ^ 0xff;
  fs.writeFileSync(victim, bad);
  const v2 = verifyBackupSnapshot(made.backupDir);
  assert.equal(v2.ok, false, '改坏 1 字节必须立刻验真失败');
  assert.deepEqual(v2.tampered, ['experiences_data.json'], 'tampered 必须精确点名被改坏的文件');
  assert.equal(v2.verifiedFiles, 9);
  const target2 = path.join(root, 'restored-corrupt');
  const rs2 = restoreBackupSnapshot(made.backupDir, target2);
  assert.equal(rs2.ok, false, '被篡改的备份必须拒绝恢复');
  assert.equal(rs2.error, 'BACKUP_INTEGRITY_FAILED');
  assert.deepEqual(rs2.tampered, ['experiences_data.json']);
  assert.equal(fs.existsSync(target2), false, '拒绝恢复时绝不许留下半截目录');

  // ⑥-d 缺文件同样拒绝恢复（missing 非空）
  fs.rmSync(path.join(made.backupDir, 'allowed_models.json'), { force: true });
  const v3 = verifyBackupSnapshot(made.backupDir);
  assert.equal(v3.ok, false);
  assert.ok(v3.missing.includes('allowed_models.json'), 'missing 必须点名缺失的文件');
  const rs3 = restoreBackupSnapshot(made.backupDir, path.join(root, 'restored-missing'));
  assert.equal(rs3.error, 'BACKUP_INTEGRITY_FAILED');
  assert.deepEqual(rs3.missing, ['allowed_models.json']);
  assert.equal(fs.existsSync(path.join(root, 'restored-missing')), false);

  // ⑥-e 原子暂存：验真发布后不留 .staging-*；中途报错必须抛错并清掉暂存，绝不留下半截坏备份
  assert.deepEqual(fs.readdirSync(backupRoot).filter((n) => n.startsWith('.staging-')), [], '发布成功后绝不许留下暂存目录');
  const blocker = path.join(root, 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const brokenRoot = path.join(blocker, 'backups');
  assert.throws(() => runBackupSnapshot(dataDir, { backupRoot: brokenRoot }), '备份失败必须抛错，绝不许假装备份成功');
  assert.equal(fs.existsSync(brokenRoot), false, '失败的备份绝不许在备份目录里占坑');
  assert.deepEqual(fs.readdirSync(root).filter((n) => n.startsWith('.staging-')), [], '中途报错必须清掉暂存，绝不留半截坏备份');
});

/* ---------------- ⑦ AES-256-GCM 静态加密：磁盘零明文、错口令验真失败、正确口令验真并 100% 还原 ---------------- */
test('⑦ AES-256-GCM 加密备份：传 passphrase 时磁盘文件不含明文、错口令解密失败、正确口令验真并 100% 还原原文', (t) => {
  const root = tmpRoot(t);
  const { dataDir, core } = seedDataDir(root);
  const backupRoot = path.join(root, 'bk-enc');
  const PASS = 'cage-backup-passphrase-2024';

  const made = runBackupSnapshot(dataDir, { backupRoot, passphrase: PASS });
  assert.equal(made.ok, true);
  assert.equal(made.encrypted, true, '传了 passphrase 就必须是加密备份');

  // ⑦-a 每个核心资产都存成 .enc，原名明文文件一个都不许有
  const listing = fs.readdirSync(made.backupDir);
  for (const n of Object.keys(core)) {
    assert.ok(listing.includes(`${n}.enc`), `${n} 必须加密存成 ${n}.enc`);
    assert.equal(listing.includes(n), false, `${n} 绝不许以明文原名落盘`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(made.backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.encrypted, true);
  // ⑦-b ★ 磁盘上零明文可读：整目录按字节扫，任何原文片段都找不到
  for (const n of listing.filter((x) => x.endsWith('.enc'))) {
    const buf = fs.readFileSync(path.join(made.backupDir, n));
    for (const marker of ['测试经验', '后台巡检报告', '用户原话原文', 'pressure']) {
      assert.equal(buf.includes(Buffer.from(marker, 'utf8')), false, `${n} 里绝不许出现明文 ${marker}`);
    }
  }
  const ct = fs.readFileSync(path.join(made.backupDir, 'experiences_data.json.enc'));
  assert.ok(ct.length > Buffer.byteLength(core['experiences_data.json'], 'utf8') + 40, '密文必须带 salt(16)+iv(12)+authTag(16) 头');

  // ⑦-c 验真：正确口令通过；错口令一定失败（GCM authTag 校验拦死）
  const vOk = verifyBackupSnapshot(made.backupDir, { passphrase: PASS });
  assert.equal(vOk.ok, true);
  assert.equal(vOk.encrypted, true);
  assert.equal(vOk.verifiedFiles, 10);
  const vWrong = verifyBackupSnapshot(made.backupDir, { passphrase: 'wrong-passphrase' });
  assert.equal(vWrong.ok, false, '错口令必须验真失败');
  assert.ok(vWrong.tampered.length > 0, '错口令算出的哈希对不上，必须点名 tampered');

  // ⑦-d 正确口令 100% 还原原文；错口令恢复直接拒绝
  const plain = path.join(root, 'decrypted');
  const rs = restoreBackupSnapshot(made.backupDir, plain, { passphrase: PASS });
  assert.equal(rs.ok, true);
  for (const [n, c] of Object.entries(core)) assert.equal(fs.readFileSync(path.join(plain, n), 'utf8'), c, `正确口令必须 100% 还原 ${n} 原文`);
  assert.equal(fs.readFileSync(path.join(plain, 'user原话全集.txt'), 'utf8'), '用户原话原文的第一句\n');
  const rsWrong = restoreBackupSnapshot(made.backupDir, path.join(root, 'wrong'), { passphrase: 'wrong-passphrase' });
  assert.equal(rsWrong.ok, false);
  assert.equal(rsWrong.error, 'BACKUP_INTEGRITY_FAILED');
  assert.equal(fs.existsSync(path.join(root, 'wrong')), false, '错口令绝不许留下半截还原目录');

  // ⑦-e 环境变量 CAGE_BACKUP_PASSPHRASE 等价生效（不传 passphrase 也自动加密）
  process.env.CAGE_BACKUP_PASSPHRASE = 'env-passphrase-2024';
  try {
    const envMade = runBackupSnapshot(dataDir, { backupRoot: path.join(root, 'bk-env') });
    assert.equal(envMade.encrypted, true, '环境变量口令必须让备份自动加密');
    assert.equal(verifyBackupSnapshot(envMade.backupDir).ok, true, '环境变量口令也必须能验真');
  } finally { delete process.env.CAGE_BACKUP_PASSPHRASE; }
});

/* ---------------- ⑧ 绝不删好留坏：keepMax 只数完整备份，唯一一份完整的有效备份永不删 ---------------- */
test('⑧ 绝不删好留坏：1 个损坏目录 + 1 个完整备份，keepMax=1 清理后完整备份必须存活不被误删', (t) => {
  const root = tmpRoot(t);
  const { dataDir } = seedDataDir(root);
  const backupRoot = path.join(root, 'bk-prune');
  const good = runBackupSnapshot(dataDir, { backupRoot });
  assert.equal(verifyBackupSnapshot(good.backupDir).ok, true);

  // 造一个「名字排序更靠后（按名字看更新）」的损坏备份：只按名字留最新一份的旧逻辑会删掉唯一完整备份
  const badName = 'backup-99999999999999999-9999';
  const badDir = path.join(backupRoot, badName);
  fs.cpSync(good.backupDir, badDir, { recursive: true });
  const victim = path.join(badDir, 'experiences_data.json');
  const buf = fs.readFileSync(victim);
  buf[0] = buf[0] ^ 0xff;
  fs.writeFileSync(victim, buf);
  assert.equal(verifyBackupSnapshot(badDir).ok, false, '造出来的必须是真损坏的备份');
  assert.ok(backupDirs(backupRoot).includes(badName));

  const pruned = pruneOld(backupRoot, 1);
  assert.deepEqual(pruned, [badName], 'keepMax=1 只许清掉损坏的那一份');
  assert.equal(fs.existsSync(good.backupDir), true, '★ 唯一一份完整有效备份绝不许被误删');
  assert.equal(fs.existsSync(badDir), false, '损坏备份必须被清掉');
  assert.equal(verifyBackupSnapshot(good.backupDir).ok, true, '清理完完整备份还必须能验真');

  // 极端情况：目录里一份完整有效备份都没有 → 一份都不删（绝不把备份删空）
  const lonely = path.join(root, 'bk-lonely');
  fs.mkdirSync(lonely, { recursive: true });
  fs.cpSync(good.backupDir, path.join(lonely, badName), { recursive: true });
  fs.writeFileSync(path.join(lonely, badName, 'latest_report.md'), 'tampered-bytes');
  assert.deepEqual(pruneOld(lonely, 1), [], '没有完整备份时清理必须一份都不删');
  assert.equal(fs.existsSync(path.join(lonely, badName)), true, '一份完整备份都没有时，绝不把备份目录删空');

  // 再来一次正常快照：keepMax 只数完整备份，绝不因为损坏目录占位而多留
  const next = runBackupSnapshot(dataDir, { backupRoot, keepMax: 1 });
  assert.equal(next.ok, true);
  const survivors = backupDirs(backupRoot);
  assert.equal(survivors.length, 1, 'keepMax=1 只许留 1 份');
  assert.deepEqual(survivors, [next.name]);
  assert.equal(verifyBackupSnapshot(next.backupDir).ok, true, '留下来的必须是验真通过的完整备份');
});
