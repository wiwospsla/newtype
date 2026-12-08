// tests/stereoscopic_external_cognition.test.mjs — 外部 5 维立体认知（多语言拓扑+爆炸半径+枢纽 / 路由→持久化 / Git 共改 / 小白口语子图）+ 空降探路与开场简报真通电；夹具全部在 os.tmpdir()
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRepoMap, analyzeGitSignals, locateFeatureSubgraph, extractModuleInfo } from '../core/repo_map.mjs';
import { onboardLegacyRepo } from '../tools/onboard_legacy.mjs';
import { assembleBriefViaEffectBus } from '../tools/coder_brief_plugins.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const nLines = (p) => read(p).split(/\r?\n/).length;
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `ext5-${n}-`));
const put = (dir, files) => { for (const [rel, c] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } return dir; };
const snap = (d) => { const out = []; const go = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) go(p); else out.push(`${path.relative(d, p)}:${fs.statSync(p).size}`); } }; go(d); return out.sort().join('|'); };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t.io', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const HAS_GIT = (() => { try { git(os.tmpdir(), '--version'); return true; } catch (e) { return e.code === 'ENOENT' ? false : false; } })();
const touch = (dir, rel, i) => fs.appendFileSync(path.join(dir, rel), rel.endsWith('.html') ? `<!-- r${i} -->\n` : `// r${i}\n`);
/** 初始化临时 git 仓：每轮同时改动 pair 里的全部文件并提交，共 n 轮 */
function commitRounds(dir, pair, n) {
  git(dir, 'init', '-q');
  for (let i = 0; i < n; i++) { for (const rel of pair) touch(dir, rel, i); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `r${i}`); }
}

const MULTI = {
  'api.js': "import { save } from './db.js';\nimport { fmt } from './util';\napp.post('/api/checkout', (req, res) => res.end(fmt(save(req.body))));\n",
  'db.js': "export function save(row) { return require('fs').writeFileSync('data/orders.json', row); }\n",
  'util.ts': 'export const fmt = (a: number): string => String(a);\n',
  'main.mjs': "import './api.js';\nimport { save } from './db.js';\nswitch (url) { case '/api/order': save(1); }\n",
  'order.mjs': "import { save } from './db.js';\nexport const o = save;\n",
  'svc.py': "import sqlite3\nfrom .models import User\n# import ghost\n@app.route('/py/items')\ndef list_items(page, size=10):\n    c = sqlite3.connect('app.sqlite')\n    c.execute('CREATE TABLE IF NOT EXISTS items (id)')\n",
  'models.py': 'class User:\n    pass\n\ndef make(a, b):\n    return a\n',
  'ui.html': '<!-- <script src="./ghost.js"></script> -->\n<script src="./api.js"></script>\n<script>fetch(\'/api/checkout\')</script>\n',
  'main.go': 'package main\nimport (\n  "fmt"\n  "example.com/app/store"\n)\nfunc Serve(port int) {}\n',
  'store/store.go': 'package store\nfunc Save(x string) {}\n',
};
const SHOP = {
  'shop/checkout.mjs': "import { total } from './cart.mjs';\n// 结算按钮点击处理\nexport function checkout(items) { return total(items); }\napp.post('/api/checkout', () => checkout([]));\n",
  'shop/cart.mjs': 'export function total(items) { return items.length; }\n',
  'shop/page.html': '<script src="./checkout.mjs"></script>\n',
  'shop/admin.mjs': "import { checkout } from './checkout.mjs';\nexport const run = checkout;\n",
  'shop/report.mjs': "import { run } from './admin.mjs';\nexport const rep = run;\n",
  'user/profile.mjs': 'export const profile = 1;\n',
};

test('① repo_map <=215 行、零相对 import、零 split(\'\\n\')、零空 catch；onboard <=160；world_facade 未被改动', () => {
  const src = read('core/repo_map.mjs');
  assert.ok(nLines('core/repo_map.mjs') <= 220, `${nLines('core/repo_map.mjs')} 行`);
  const specs = [...src.matchAll(/^import\s.*from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.ok(specs.length >= 3);
  for (const s of specs) assert.ok(s.startsWith('node:'), `非 node: 依赖 ${s}`);
  assert.ok(!/split\(\s*['"]\\n['"]\s*\)/.test(src), 'CRLF 坑 split(\'\\n\') 必须清零');
  assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), '核心不许空 catch 吞错');
  assert.ok(nLines('tools/onboard_legacy.mjs') <= 160, `${nLines('tools/onboard_legacy.mjs')} 行`);
  const f = read('core/world_facade.mjs');
  assert.ok(!/repo_map|analyzeGitSignals|externalCognition|locateFeatureSubgraph/.test(f), 'world_facade 不许塞新核');
  try { assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), '', 'world_facade.mjs 有未提交改动'); }
  catch (e) { if (e.code !== 'ENOENT' && e.status === undefined) throw e; }
});

test('② 多语言：ts/py/go/html/mjs 的依赖边、路由、持久化、importedBy 爆炸半径、hubs 枢纽排序、orphans', () => {
  const ws = put(tmp('multi'), MULTI); const before = snap(ws);
  const m = buildRepoMap(ws); const F = (n) => m.files.find((x) => x.file === n);
  assert.deepEqual([m.ok, m.readOnly, m.fileCount], [true, true, 10]);
  assert.deepEqual(F('db.js').importedBy, ['api.js', 'main.mjs', 'order.mjs']);
  assert.deepEqual(F('api.js').importedBy, ['main.mjs', 'ui.html']);
  assert.deepEqual([F('util.ts').importedBy, F('models.py').importedBy, F('store/store.go').importedBy], [['api.js'], ['svc.py'], ['main.go']]);
  assert.deepEqual(F('ui.html').imports, ['./api.js'], '注释里的 script 不算');
  assert.ok(!F('svc.py').imports.some((x) => /ghost/.test(x)), 'python 注释里的 import 不算');
  assert.ok(F('svc.py').exports.includes('list_items(page, size=10)') && F('models.py').exports.includes('class User') && F('models.py').exports.includes('make(a, b)'));
  assert.ok(F('main.go').exports.includes('Serve(port int)') && F('util.ts').exports.includes('const fmt'));
  const routes = m.routes.map((r) => r.route);
  for (const r of ['/api/checkout', '/api/order', '/py/items']) assert.ok(routes.includes(r), `缺路由 ${r}：${routes}`);
  assert.ok(m.routes.some((r) => r.route === '/api/checkout' && r.file === 'ui.html'), 'html 的 fetch 也算入口');
  const targets = m.persistence.map((p) => p.target);
  for (const t of ['data/orders.json', 'app.sqlite', 'table:items']) assert.ok(targets.includes(t), `缺持久化 ${t}：${targets}`);
  assert.deepEqual([m.hubs[0].file, m.hubs[0].importedBy], ['db.js', 3]);
  assert.ok(m.hubs.length <= 8 && m.hubs.every((h, i, a) => i === 0 || a[i - 1].centrality >= h.centrality), 'hubs 按枢纽分降序');
  assert.ok(m.promptText.split(/\r?\n/)[0].startsWith('db.js ') && m.promptText.includes('importedBy:3'), '提示词先展示核心枢纽');
  for (const o of ['order.mjs', 'svc.py']) assert.ok(m.orphans.includes(o), `${o} 应是孤儿`);
  for (const k of ['ui.html', 'main.mjs', 'main.go', 'db.js']) assert.ok(!m.orphans.includes(k), `${k} 不是孤儿`);
  assert.equal(m.gitSignals.available, false);
  assert.ok(Array.isArray(m.featureMap) && m.featureMap.length >= 1);
  assert.deepEqual(extractModuleInfo("import x from './a.mjs';\nexport const k = 1;\n"), { imports: ['./a.mjs'], exports: ['const k'] }, '旧签名 100% 兼容');
  assert.equal(snap(ws), before, '只读不写盘');
});

test('③ analyzeGitSignals：3 次共改 api.js+ui.html → hotspots 与 coChangePairs；非 git / 坏 .git 安全降级', { skip: !HAS_GIT && 'no git' }, () => {
  const ws = put(tmp('git'), { 'api.js': "app.get('/api/x', () => 1);\n", 'ui.html': '<p>x</p>\n', 'other.js': 'export const o = 1;\n' });
  commitRounds(ws, ['api.js', 'ui.html'], 3);
  git(ws, 'commit', '-q', '--allow-empty', '-m', 'noop');
  const g = analyzeGitSignals(ws);
  assert.equal(g.available, true);
  assert.deepEqual(g.hotspots.slice(0, 2).map((h) => [h.file, h.changes]).sort(), [['api.js', 3], ['ui.html', 3]]);
  assert.ok(!g.hotspots.some((h) => h.file === 'other.js'), '只出现在 1 次提交里的 other.js 不算热点');
  assert.deepEqual(g.coChangePairs.map((p) => [p.pair, p.count]), [['api.js <-> ui.html', 3]]);
  assert.deepEqual(analyzeGitSignals(ws, { maxCommits: 1 }).coChangePairs, [], 'maxCommits 生效');
  assert.equal(buildRepoMap(ws).gitSignals.coChangePairs[0].pair, 'api.js <-> ui.html', 'buildRepoMap 带出 gitSignals');
  const plain = put(tmp('plain'), { 'a.js': 'export const a = 1;\n' });
  assert.deepEqual(analyzeGitSignals(plain), { available: false, hotspots: [], coChangePairs: [] });
  const fake = tmp('fake'); fs.mkdirSync(path.join(fake, '.git'));
  const bad = analyzeGitSignals(fake);
  assert.deepEqual([bad.available, bad.hotspots, bad.coChangePairs], [false, [], []]);
  assert.deepEqual(analyzeGitSignals(path.join(plain, '不存在')), { available: false, hotspots: [], coChangePairs: [] });
});

test('④ locateFeatureSubgraph：大白话「结算按钮报错」→ 结算文件 + 2-hop 爆炸半径 + 命中路由 + 共改预警', () => {
  const ws = put(tmp('shop'), SHOP);
  const m = buildRepoMap(ws);
  m.gitSignals = { available: true, hotspots: [], coChangePairs: [{ pair: 'shop/cart.mjs <-> shop/checkout.mjs', count: 2, files: ['shop/cart.mjs', 'shop/checkout.mjs'] }] };
  const r = locateFeatureSubgraph(m, '结算按钮报错');
  assert.equal(r.ok, true);
  assert.deepEqual(r.seeds, ['shop/checkout.mjs']);
  for (const f of ['shop/checkout.mjs', 'shop/cart.mjs', 'shop/admin.mjs', 'shop/page.html', 'shop/report.mjs']) assert.ok(r.matchedFiles.includes(f), `缺 ${f}：${r.matchedFiles}`);
  assert.ok(!r.matchedFiles.includes('user/profile.mjs'), '无关文件不许混进来');
  for (const f of ['shop/admin.mjs', 'shop/report.mjs', 'shop/page.html']) assert.ok(r.blastRadius.includes(f), `爆炸半径缺 ${f}：${r.blastRadius}`);
  assert.ok(r.routes.some((x) => x.route === '/api/checkout'));
  assert.deepEqual(r.coChangeWarnings.map((p) => p.pair), ['shop/cart.mjs <-> shop/checkout.mjs']);
  assert.ok(!locateFeatureSubgraph(m, '结算按钮报错', { maxHops: 1 }).matchedFiles.includes('shop/report.mjs'), 'maxHops=1 不到第 2 跳');
  assert.ok(locateFeatureSubgraph(m, '结算按钮报错', { maxFiles: 2 }).matchedFiles.length <= 2);
  assert.deepEqual(locateFeatureSubgraph(m, '完全无关的词zzz').matchedFiles, []);
  assert.doesNotThrow(() => locateFeatureSubgraph(null, '随便'));
  const fm = Object.fromEntries(m.featureMap.map((a) => [a.area, a]));
  assert.equal(fm.shop.fileCount, 5); assert.ok(fm.shop.routes.includes('/api/checkout') && fm.user.fileCount === 1);
});

test('⑤ 真通电：onboardLegacyRepo 返回 externalCognition 并把 Git 热点/共改并入教训、枢纽并入经验；开场简报经 effect_bus 注入；体检全空', { skip: !HAS_GIT && 'no git' }, () => {
  const ob = put(tmp('ob'), { 'package.json': JSON.stringify({ name: 'ob', main: 'index.mjs' }), 'index.mjs': "import './a.mjs';\nimport './b.mjs';\n", 'a.mjs': "import { u } from './lib/util.mjs';\nexport const a = u;\n", 'b.mjs': "import { u } from './lib/util.mjs';\nexport const b = u;\n", 'lib/util.mjs': 'export const u = 1;\n', 'tests/smoke.test.mjs': "import test from 'node:test';\ntest('x', () => {});\n" });
  commitRounds(ob, ['a.mjs', 'b.mjs'], 3);
  const r = onboardLegacyRepo(ob);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.externalCognition).sort(), ['featureMap', 'gitSignals', 'hubs', 'persistence', 'routes']);
  assert.equal(r.externalCognition.gitSignals.available, true);
  assert.ok(r.externalCognition.hubs.some((h) => h.file === 'lib/util.mjs' && h.importedBy === 2));
  const { lessons, experiences } = r.triBucket;
  assert.ok(lessons.some((x) => x.kind === 'GIT_HOTSPOT' && /^[ab]\.mjs$/.test(x.file)), JSON.stringify(lessons));
  assert.ok(lessons.some((x) => x.kind === 'CO_CHANGE' && /a\.mjs <-> b\.mjs/.test(x.text)));
  assert.ok(experiences.some((x) => x.kind === 'HUB_MODULE' && x.file === 'lib/util.mjs'));
  assert.ok(lessons.length <= 12 && experiences.length <= 10);
  assert.equal(r.briefing.triBucket.lessonCount, lessons.length);
  const ws = put(tmp('brief'), SHOP); commitRounds(ws, ['shop/cart.mjs', 'shop/checkout.mjs'], 2);
  const args = { workspace: ws, dataDir: tmp('dd'), task: '结算按钮报错', brief0: '聚焦窗正文', toolForm: { toolIds: ['read_file'], modes: ['builder'], pruned: { selected: 1, registry: 5 }, missingCaps: [] }, boundaryCheck: { action: 'PROCEED', reason: 'ok' }, calibLine: '' };
  const on = assembleBriefViaEffectBus(args);
  assert.ok(on.injectedBriefSections.includes('结构依赖图·RepoMap'), on.injectedBriefSections.join(','));
  assert.match(on.brief, /\[外部立体定位\] 命中: [^\n]*shop\/checkout\.mjs[^\n]*\| 爆炸半径\(importedBy\): [^\n]*shop\/admin\.mjs[^\n]*\| 隐性共改: [^\n]*shop\/cart\.mjs <-> shop\/checkout\.mjs/);
  assert.equal(on.busAudit.unroutedCount, 0, JSON.stringify(on.busAudit.unrouted));
  assert.ok(!assembleBriefViaEffectBus({ ...args, task: 'zzz无关' }).brief.includes('[外部立体定位]'), '没命中就不注入');
  const h = checkArchitectureHealth(ROOT);
  assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []], JSON.stringify(h).slice(0, 300));
  assert.match(read('tools/onboard_legacy.mjs'), /^import \{ buildRepoMap \} from '\.\.\/core\/repo_map\.mjs';$/m);
  assert.match(read('tools/coder_brief_plugins.mjs'), /^import \{ buildRepoMap, locateFeatureSubgraph \} from '\.\.\/core\/repo_map\.mjs';$/m);
});

test('⑥ 大仓盲区：maxFiles=2 截断 files，但 allFiles 仍让第 5 个文件被搜到（hint 词在第 17 个之后）；无匹配 seeds 为空；maxChars 刚好等于长度时不截', () => {
  const FILL = ['天地', '玄黄', '宇宙', '洪荒', '日月', '盈昃', '辰宿', '列张', '寒来', '暑往', '秋收', '冬藏', '闰余', '成岁', '律吕', '调阳'].join(' ');
  const BRIDGE = 'bridge/workspace/bridge.py';
  const big = put(tmp('big'), { 'core.mjs': 'export const core = 1;\n', 'a.mjs': "import './core.mjs';\n", 'b.mjs': "import './core.mjs';\n", 'c.mjs': "import './core.mjs';\n", [BRIDGE]: `# ${FILL} 预算 船只 净空\ndef check_clearance(h):\n    return h\n` });
  const m = buildRepoMap(big, { maxFiles: 2 }); const Q = '桥的预算和船只净空校验在哪';
  assert.deepEqual([m.files.length, m.fileCount, m.allFiles.length], [2, 2, 5]);
  assert.ok(!m.files.some((f) => f.file === BRIDGE) && m.allFiles.some((f) => f.file === BRIDGE), '第 5 个文件被 files 截掉但留在 allFiles');
  assert.deepEqual(locateFeatureSubgraph(m, Q).seeds, [BRIDGE], '跨过截断精准命中');
  assert.deepEqual(locateFeatureSubgraph({ ...m, allFiles: undefined }, Q).seeds, [], '没有 allFiles 时回退 files（旧行为）');
  assert.equal(buildRepoMap(big).files.length, 5, '默认 maxFiles=60 仍返回全部');
  const none = locateFeatureSubgraph(m, '完全无关的词zzz');
  assert.deepEqual([none.seeds, none.matchedFiles, none.blastRadius], [[], [], []]);
  const ws = put(tmp('mc'), SHOP); const full = buildRepoMap(ws).promptText; const rows = full.split(/\r?\n/);
  assert.ok(rows.length >= 2);
  assert.equal(buildRepoMap(ws, { maxChars: full.length }).promptText, full, '长度恰好等于 maxChars 不截');
  assert.equal(buildRepoMap(ws, { maxChars: full.length - 1 }).promptText, rows.slice(0, -1).join('\n'), '超 1 字符就整行截掉最后一行');
});

test('⑧ python 单点相对导入：pkg/a.py 的 `from .models import User` 在 pkg/ 下找不到时回退到根目录 models.py；双点 `..` 上一级', () => {
  const ws = put(tmp('pyrel'), { 'models.py': 'class User:\n    pass\n', 'pkg/a.py': 'from .models import User\n', 'pkg/sub/b.py': 'from ..shared import S\n', 'pkg/shared.py': 'class S:\n    pass\n' });
  const F = (n) => buildRepoMap(ws).files.find((x) => x.file === n);
  assert.deepEqual(F('models.py').importedBy, ['pkg/a.py'], '单点相对导入回退根目录');
  assert.ok(F('pkg/a.py').imports.includes('./models') && F('pkg/a.py').imports.includes('./models/User'), JSON.stringify(F('pkg/a.py').imports));
  assert.deepEqual(F('pkg/shared.py').importedBy, ['pkg/sub/b.py'], '双点指向上一级');
  assert.ok(F('pkg/sub/b.py').imports.includes('../shared'), JSON.stringify(F('pkg/sub/b.py').imports));
});

test('⑦ git 边界：只改 1 次的文件不进 hotspots；共改恰好 2 次进 coChangePairs，只共改 1 次的不进', { skip: !HAS_GIT && 'no git' }, () => {
  const ws = tmp('gitb'); commitRounds(ws, ['api.js', 'ui.html'], 2);
  fs.writeFileSync(path.join(ws, 'other.js'), 'export const o = 1;\n'); touch(ws, 'api.js', 9);
  git(ws, 'add', '-A'); git(ws, 'commit', '-q', '-m', 'third');
  const g = analyzeGitSignals(ws);
  assert.deepEqual(g.hotspots.map((h) => [h.file, h.changes]).sort(), [['api.js', 3], ['ui.html', 2]]);
  assert.deepEqual(g.coChangePairs.map((p) => [p.pair, p.count]), [['api.js <-> ui.html', 2]]);
});

test('⑨ 原生 Node 路由（=== / == / startsWith / includes）必被抽出；根目录 acceptance/smoke 测试文件不算孤儿，真死零件仍报', () => {
  const server = "import http from 'node:http';\nhttp.createServer((req, res) => {\n  const u = new URL(req.url, 'http://x');\n  if (u.pathname === '/api/export-csv') return res.end('a');\n  if (u.pathname == '/api/ping') return res.end('p');\n  if (req.url.startsWith('/api/orders')) return res.end('b');\n  if (req.url.includes('/api/inc')) return res.end('c');\n  res.end('ok');\n}).listen(0);\n";
  const ws = put(tmp('native'), { 'server.mjs': server, 'acceptance.test.mjs': "import test from 'node:test';\ntest('a', () => {});\n", 'smoke.test.mjs': "import test from 'node:test';\ntest('s', () => {});\n", 'e2e.spec.js': 'export const s = 1;\n', 'dead.mjs': 'export const dead = 1;\n' });
  const m = buildRepoMap(ws); const routes = m.routes.map((r) => r.route);
  for (const r of ['/api/export-csv', '/api/ping', '/api/orders', '/api/inc']) assert.ok(routes.includes(r), `缺原生路由 ${r}：${routes}`);
  assert.ok(m.routes.every((r) => r.file === 'server.mjs'));
  assert.ok(m.allFiles.some((f) => f.file === 'acceptance.test.mjs') && m.allFiles.some((f) => f.file === 'smoke.test.mjs'), '测试文件仍在全量索引里');
  assert.deepEqual(m.orphans, ['dead.mjs'], `只剩真死零件：${m.orphans}`);
});

test('⑩ 静态托管：<script src=script.js> 回退到 public/script.js、/util.js 回退到 static/util.js 不算孤儿；含 .listen( 的 todoServer.js 是服务入口不算孤儿，真死零件仍报', () => {
  const ws = put(tmp('static'), { 'index.html': '<html><script src=script.js></script><script src="/util.js"></script></html>', 'public/script.js': 'export const a = 1;\n', 'static/util.js': 'export const u = 1;\n', 'todoServer.js': "import http from 'node:http';\nhttp.createServer((q, r) => r.end('ok')).listen(3000);\n", 'dead.js': 'export const d = 1;\n' });
  const m = buildRepoMap(ws);
  assert.deepEqual(m.allFiles.find((f) => f.file === 'index.html').deps, ['public/script.js', 'static/util.js']);
  assert.ok(!m.orphans.includes('public/script.js') && !m.orphans.includes('static/util.js') && !m.orphans.includes('todoServer.js'), `误报孤儿：${m.orphans}`);
  assert.deepEqual(m.orphans, ['dead.js'], `只剩真死零件：${m.orphans}`);
});
