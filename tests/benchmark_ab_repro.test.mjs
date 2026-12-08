// 外部可复现 A/B 准基准 + 30 秒定位地图 + 许可证口径回归（临时目录隔离，只有真实根目录的 CORE_MODULES_MAP.md 会落盘）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCoreModulesMap } from '../tools/generate_core_map.mjs';
import { runAbBenchmark, BENCH_TASKS } from '../tools/benchmark_ab_repro.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').split(/\r?\n/).join('\n');

test('package.json：UNLICENSED + private，含 bench:ab，仍零依赖', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.license, 'UNLICENSED');
  assert.equal(pkg.private, true);
  assert.equal(pkg.scripts['bench:ab'], 'node tools/benchmark_ab_repro.mjs --mock');
  assert.deepEqual(pkg.dependencies, {});
});

test('README.md：All Rights Reserved、无 MIT 开源协议字样、链接 CORE_MODULES_MAP.md 与 bench:ab、写明黑箱边界', () => {
  const md = read('README.md');
  assert.ok(md.includes('All Rights Reserved'));
  assert.ok(!md.includes('MIT 开源协议'));
  assert.ok(md.includes('六、许可证'));
  assert.match(md, /\[[^\]]*CORE_MODULES_MAP\.md[^\]]*\]\(\.\/CORE_MODULES_MAP\.md\)/);
  assert.ok(md.includes('npm run bench:ab'));
  assert.ok(md.includes('上游闭源模型内部权重仍为黑箱'));
});

test('pack_release：FILES 白名单收录 CORE_MODULES_MAP.md', () => {
  assert.match(read('tools/pack_release.mjs'), /const FILES = \[[^\]]*'CORE_MODULES_MAP\.md'/);
});

test('generateCoreModulesMap：临时工作区里正确提取行数/职责/导出/引用方/测试，并原子落盘', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coremap-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const d of ['core', 'tools', 'cage-app', 'tests']) fs.mkdirSync(path.join(tmp, d));
  fs.writeFileSync(path.join(tmp, 'core', 'alpha.mjs'), '// 阿尔法：演示职责\r\nexport const A = 1;\r\nexport function f1() {}\r\nexport { f2 as g2 };\r\n');
  fs.writeFileSync(path.join(tmp, 'core', 'beta.mjs'), 'export function lonely() {}\n');
  fs.writeFileSync(path.join(tmp, 'tools', 'user.mjs'), "import { A } from '../core/alpha.mjs';\n");
  fs.writeFileSync(path.join(tmp, 'tests', 'alpha.test.mjs'), "import '../core/alpha.mjs';\n");
  const r = generateCoreModulesMap(tmp);
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  const md = fs.readFileSync(path.join(tmp, 'CORE_MODULES_MAP.md'), 'utf8');
  assert.match(md, /`core\/alpha\.mjs` \| 4 \| 阿尔法：演示职责 \|/);
  assert.ok(md.includes('`A`<br>`f1`<br>`g2`'), '多个导出之间应以 <br> 分隔');
  assert.ok(md.includes('`tools/user.mjs`') && md.includes('`tests/alpha.test.mjs`'));
  assert.match(md, /`core\/beta\.mjs` \| 1 \| \(无首行职责注释\)/);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.includes('.tmp-')), [], '不应残留临时文件');
});

test('真实仓库根目录 CORE_MODULES_MAP.md 已落盘并覆盖全部 core/*.mjs', () => {
  const r = generateCoreModulesMap(ROOT);
  assert.equal(r.ok, true);
  const md = read('CORE_MODULES_MAP.md');
  const coreFiles = fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.mjs'));
  assert.ok(coreFiles.length >= 40);
  const missing = coreFiles.filter((f) => !md.includes('`core/' + f + '`'));
  assert.deepEqual(missing, [], '地图漏了：' + missing.join(', '));
});

test('runAbBenchmark({ mock: true })：返回 bare 与 cage 两组可比指标与 markdownTable，且开笼子通过率更高', async () => {
  assert.equal(BENCH_TASKS.length, 3);
  const r = await runAbBenchmark({ mock: true });
  assert.equal(r.ok, true);
  for (const g of [r.bare, r.cage]) {
    for (const k of ['passRate', 'interceptions', 'steps', 'ms']) assert.equal(typeof g[k], 'number', k);
  }
  // 脚本化弱模型：3 题直出全部违规；开笼子每题拦 1 次、重试 1 次后合规
  assert.deepEqual([r.bare.passed, r.bare.interceptions, r.bare.steps], [0, 0, 3]);
  assert.deepEqual([r.cage.passed, r.cage.interceptions, r.cage.steps], [3, 3, 6]);
  assert.equal(r.bare.passRate, 0);
  assert.equal(r.cage.passRate, 1);
  assert.deepEqual(r.cage.results.map((x) => x.ok), [true, true, true]);
  assert.deepEqual(r.bare.results.map((x) => x.ok), [false, false, false]);
  for (const h of ['通过率', '拦截数', '步骤数', '耗时']) assert.ok(r.markdownTable.includes(h), h);
});

test('runAbBenchmark：非法 mode / 缺 baseUrl 给出 ok:false 而不是抛错', async () => {
  assert.equal((await runAbBenchmark({ mode: 'x' })).ok, false);
  assert.equal((await runAbBenchmark({ mock: false })).ok, false);
  assert.deepEqual(Object.keys(await runAbBenchmark({ mode: 'bare' })).filter((k) => k === 'cage'), []);
});
