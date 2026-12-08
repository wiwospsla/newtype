// tests/realworld_fullstack_matrix.test.mjs — 全栈真实世界 5 大对抗矩阵（全部跑在 os.tmpdir()；零外部依赖）
// 目的：把「.jsx 瞎眼 / 配置与种子误报孤儿 / Monorepo 无根 package.json / 小白口语漏抓 / ZIP 网关没接」这类盲区固化成单测，不再靠碰巧发现。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRepoMap } from '../core/repo_map.mjs';
import { probeUnknownRepo } from '../core/portable_sync.mjs';
import { extractWeightedUserIntent, auditChatAgainstCodebase } from '../core/user_alignment_diagnostician.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nLines = (rel) => src(rel).split(/\r?\n/).length;
/** 在 os.tmpdir() 下建仓并按 {相对路径: 内容} 落文件；测试结束自动清理 */
function repo(t, name, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rwfs-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body, 'utf8');
  }
  return dir;
}
function post(port, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: urlPath, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw), ...headers } }, (res) => {
      const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
    });
    req.on('error', reject); req.end(raw);
  });
}

test('⓪ 红线：行数上限 + 核心零相对 import + world_facade 未被碰', () => {
  assert.ok(nLines('core/repo_map.mjs') <= 220, `repo_map ${nLines('core/repo_map.mjs')} 行`);
  assert.ok(nLines('core/portable_sync.mjs') <= 135, `portable_sync ${nLines('core/portable_sync.mjs')} 行`);
  assert.ok(nLines('core/user_alignment_diagnostician.mjs') <= 230, `diagnostician ${nLines('core/user_alignment_diagnostician.mjs')} 行`);
  for (const f of ['core/repo_map.mjs', 'core/portable_sync.mjs', 'core/user_alignment_diagnostician.mjs']) assert.equal(/^\s*import\s[^;]*from\s+['"]\.{1,2}\//m.test(src(f)), false, `${f} 不许相对 import`);
  assert.equal(/user_alignment|realworld|subPackages/.test(src('core/world_facade.mjs')), false);
});

test('① 矩阵：React .jsx 参与引用图，checkoutSchema.js / utils.js 不误判孤儿', (t) => {
  const ws = repo(t, 'jsx', {
    'src/main.jsx': "import App from './App.jsx';\nexport default App;\n",
    'src/App.jsx': "import { schema } from './checkoutSchema.js';\nimport { fmt } from './utils.js';\nexport default function App() { return <div>{fmt(schema)}</div>; }\n",
    'src/checkoutSchema.js': 'export const schema = { items: [] };\n',
    'src/utils.js': 'export const fmt = (x) => JSON.stringify(x);\n',
  });
  const m = buildRepoMap(ws); const F = (n) => m.allFiles.find((x) => x.file === n);
  assert.ok(F('src/App.jsx'), '.jsx 必须被扫出');
  assert.ok(F('src/checkoutSchema.js').importedBy.length >= 1 && F('src/utils.js').importedBy.length >= 1, '被 .jsx 引用的文件 importedBy >= 1');
  assert.ok(F('src/App.jsx').importedBy.includes('src/main.jsx'), '.jsx 之间的引用也要解析（TRY_EXT 含 .jsx）');
  assert.deepEqual(m.orphans, [], '一个孤儿都不许误报');
});

test('② 矩阵：配置/压缩库/种子/入口/测试都不是孤儿，真死代码一个不漏', (t) => {
  const ws = repo(t, 'noise', {
    'vite.config.js': 'export default {};\n', 'eslint.config.js': 'export default [];\n', 'jquery.min.js': 'var $=1;\n', 'seedUsers.js': 'export const u = [];\n',
    'public/app.js': 'console.log(1);\n', 'server.js': "import http from 'node:http';\nhttp.createServer().listen(0);\n", 'foo.test.mjs': "import 'node:test';\n",
    'orphan_unused.js': 'export const dead = 1;\n',
  });
  assert.deepEqual(buildRepoMap(ws).orphans, ['orphan_unused.js']);
  const ws2 = repo(t, 'noise2', { 'dead_helper.js': 'export const x = 1;\n', 'db/seed.js': 'export {};\n', 'web/tailwind.config.cjs': 'module.exports = {};\n', 'vendor/lib.min.js': 'var a;\n' });
  assert.deepEqual(buildRepoMap(ws2).orphans, ['dead_helper.js']);
});

test('③ 矩阵：Monorepo 根目录无 package.json，子包依赖/入口/缺依赖被合并探出；有根 package.json 时行为不变', (t) => {
  const ws = repo(t, 'mono', {
    'Client/package.json': JSON.stringify({ name: 'c', dependencies: { react: '^18' } }),
    'Server/package.json': JSON.stringify({ name: 's', main: 'index.js', dependencies: { express: '^4' }, devDependencies: { jest: '^29' } }),
    'Server/index.js': 'console.log(1);\n', 'Server/test/a.test.js': '', 'docs/readme.md': '',
  });
  const p = probeUnknownRepo(ws);
  assert.equal(p.hasPackageJson, true); assert.deepEqual(p.subPackages, ['Client', 'Server']);
  assert.ok(p.entryCandidates.includes('Server/index.js'), `entryCandidates=${p.entryCandidates}`);
  assert.deepEqual(p.runtimeDependencies, ['express', 'react']); assert.deepEqual(p.devDependencies, ['jest']);
  assert.equal(p.missingNodeModules, true, '子包没装 node_modules 要如实标出');
  assert.ok(p.testFiles.includes('Server/test/a.test.js'));
  const flat = probeUnknownRepo(repo(t, 'flat', { 'package.json': '{"name":"a","main":"lib.js","dependencies":{"x":"1"}}', 'index.js': '', 'Server/package.json': '{"dependencies":{"y":"1"}}' }));
  assert.deepEqual(flat.subPackages, [], '有根 package.json 不扫子包'); assert.deepEqual(flat.runtimeDependencies, ['x']); assert.deepEqual(flat.entryCandidates, ['index.js', 'lib.js']);
  assert.equal(probeUnknownRepo(repo(t, 'none', { 'a.txt': '' })).hasPackageJson, false);
});

test('④ 矩阵：小白口语 0 漏抓 + 10 种前任 AI 撒谎变体全被抓', () => {
  const talk = ['想做登录和购物车', '点下单没反应', '刷新全没了', '我需要一个退款功能', '帮我做个注册页面', '加个功能让我能收藏商品', '订单页打不开'];
  for (const s of talk) {
    const r = extractWeightedUserIntent([{ role: 'user', text: s }]);
    const hit = [...r.coreAxioms, ...r.dependentParams].filter((x) => x.weight >= 0.7);
    assert.ok(hit.length >= 1, `口语「${s}」没抓到核心诉求: ${JSON.stringify(r)}`);
  }
  const multi = extractWeightedUserIntent([{ role: 'user', text: '我想做登录、购物车、下单结算' }]);
  assert.ok(multi.coreAxioms.some((x) => /登录/.test(x.text)) && [...multi.coreAxioms, ...multi.dependentParams].some((x) => /购物车/.test(x.text)) && [...multi.coreAxioms, ...multi.dependentParams].some((x) => /下单结算/.test(x.text)), JSON.stringify(multi));
  assert.equal(extractWeightedUserIntent([{ role: 'user', text: '背景色浅一点' }]).surfacePrefs.length, 1, '纯闲话仍是 0.3');
  const lies = ['已经完成了 /api/cart 接口', '我已实现 checkout.js', '购物车 cart.js 已添加', 'Bug 已修复，见 orders.js', '已经搞定 /api/pay', 'pay2.js 搞定了', 'login.js 做好了', '已接通 /api/login', 'I implemented refund.js', 'refund2.js 写好了'];
  const repoMap = { routes: [{ route: '/api/health' }], allFiles: [{ file: 'server.js', imports: [], exports: [] }], orphans: [] };
  for (const l of lies) {
    const a = auditChatAgainstCodebase({ chatTurns: [{ role: 'assistant', text: l }], repoMap });
    assert.equal(a.priorAiLies.length, 1, `撒谎变体「${l}」没被抓: ${JSON.stringify(a.priorAiLies)}`);
  }
  assert.equal(auditChatAgainstCodebase({ chatTurns: [{ role: 'assistant', text: '已经完成了 server.js' }], repoMap }).priorAiLies.length, 0, '真做了的不冤枉');
});

test('⑤ 矩阵：POST /api/upload/run 传 tiers + format:zip → 真 .zip（PK 魔数 + maintenance_digest.json）且 0 隐私泄漏；不传 tiers 仍兼容', async (t) => {
  const SECRET = 'sk-secret1234567890abcdef';
  const dataDir = repo(t, 'gw', { 'tool_telemetry.json': JSON.stringify({ run_tests: { calls: 4, fails: 2 }, [`leak ${SECRET}`]: { calls: 2, fails: 2 } }) });
  const app = createCageApp({ dataDir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start(); t.after(() => app.stop());
  const H = { 'x-warden-token': app.wardenToken };
  assert.equal((await post(port, '/api/upload/run', { tiers: ['tier1_metrics'], format: 'zip' }, H)).status, 400, '没 consent 不打包');
  const r = await post(port, '/api/upload/run', { consent: true, tiers: ['tier1_metrics', 'tier2_experiences'], format: 'zip' }, H);
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.ok, true); assert.equal(r.json.mode, 'zipped_local');
  assert.ok(/\.zip$/.test(r.json.archivePath) && fs.existsSync(r.json.archivePath));
  const buf = fs.readFileSync(r.json.archivePath);
  assert.equal(buf.subarray(0, 2).toString('latin1'), 'PK', 'zip 魔数');
  assert.ok(buf.includes(Buffer.from('maintenance_digest.json')), 'zip 目录里有维护摘要');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rwfs-unzip-')); t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  { // 纯 JS 解析 ZIP Local File Header（Store 模式），不依赖系统 tar/unzip
    const zb = buf; let p = 0;
    while (p + 30 <= zb.length && zb.readUInt32LE(p) === 0x04034b50) {
      const sz = zb.readUInt32LE(p + 18); const nl = zb.readUInt16LE(p + 26); const xl = zb.readUInt16LE(p + 28);
      const s = p + 30 + nl + xl; fs.writeFileSync(path.join(out, path.basename(zb.subarray(p + 30, p + 30 + nl).toString('utf8'))), zb.subarray(s, s + sz)); p = s + sz;
    }
  }
  const all = fs.readdirSync(out).map((n) => fs.readFileSync(path.join(out, n), 'utf8')).join('\n');
  assert.ok(fs.existsSync(path.join(out, 'maintenance_digest.json')) && all.length > 0);
  assert.equal(all.includes(SECRET), false, '解压后任何文件都不许含密钥');
  assert.equal((await post(port, '/api/upload/run', { consent: true, tiers: ['nope'] }, H)).json.error, 'INVALID_TIERS');
  const old = await post(port, '/api/upload/run', { consent: true }, H);
  assert.equal(old.status, 200, JSON.stringify(old.json)); assert.equal(old.json.mode, 'archived_local', '旧调用仍打 tar.gz');
  assert.equal((await post(port, '/api/upload/run', { consent: true, tiers: ['tier1_metrics'], format: 'zip' }, { 'x-warden-token': '' })).status, 403, '无口令必拒');
});
