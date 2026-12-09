// tests/post_code_audit_and_wire.test.mjs — 排雷三件套：extractExpectedFiles 跨行抽取 / mergeCrdtItems 自动 Schema Lens / isWardenReview 去等价守卫 / tools/post_code_audit.mjs（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractExpectedFiles } from '../core/cognitive_hub.mjs';
import { mergeCrdtItems } from '../core/portable_sync.mjs';
import { isWardenReview } from '../cage-app/builtin_locks.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runPostCodeAudit } from '../tools/post_code_audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `pca-${n}-`));
const mk = (dir, files) => { for (const [rel, c] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); } return dir; };
const DONE = { ok: true, reverseDeps: [], orphans: [], fakeWired: [] };
const HEALTHY = {
  'core/world_facade.mjs': "import { a } from './a.mjs';\nexport const f = a;\n",
  'core/a.mjs': 'export const a = 1;\n',
  'cage-app/proxy.mjs': "import { f } from '../core/world_facade.mjs';\nexport const p = f;\n",
  'cage-app/admin_api.mjs': "import { a } from '../core/a.mjs';\nexport const x = a;\n",
  'tools/caged_coder.mjs': "import { f } from '../core/world_facade.mjs';\nexport const c = f;\n",
};

test('① extractExpectedFiles：跨行「文件 x / x 导出 / x.test.mjs」精准抽出；只读/禁碰/占位名/无写意图一律不抽', () => {
  const multi = '新建提醒模块\n文件 med_reminder.mjs 导出 nextDose\n并写 med_reminder.test.mjs；\n绝不碰 world_facade.mjs；只读 core/a.mjs';
  assert.deepEqual(extractExpectedFiles(multi), ['med_reminder.mjs', 'med_reminder.test.mjs']);
  assert.deepEqual(extractExpectedFiles('写个提醒模块\nmed_reminder.mjs 导出 nextDose'), ['med_reminder.mjs'], '行首裸文件名 + 「导出」也算（整段有写意图）');
  assert.deepEqual(extractExpectedFiles('写个模块；只读 a.mjs 导出 foo'), [], '前文有「只读」不抽');
  assert.deepEqual(extractExpectedFiles('禁止改 文件 a.mjs'), [], '前文有「禁止」不抽');
  assert.deepEqual(extractExpectedFiles('不碰 文件 b.mjs 导出 x。新建 c.mjs'), ['c.mjs'], '禁碰的不抽，下一句真交付的照抽');
  assert.deepEqual(extractExpectedFiles('不要 写 a.mjs，b.mjs'), [], '同句内禁止在前：逗号后的文件也不抽（不按逗号切分，防反向误抽）');
  assert.deepEqual(extractExpectedFiles('只读任务 看看 a.mjs 导出 foo'), [], '没写/建/改意图：不误抽');
  assert.deepEqual(extractExpectedFiles('文件 a.mjs 有问题吗'), [], '没写意图');
  assert.deepEqual(extractExpectedFiles('写代码；读取 文件 a.test.mjs'), [], '前文是「读取」不抽');
  assert.deepEqual(extractExpectedFiles('新建 xxx.mjs 和 xxx.test.mjs'), [], 'xxx 占位名不是交付物');
  assert.deepEqual(extractExpectedFiles('绝不碰 `world_facade.mjs`。新建 `tools/post_code_audit.mjs`。抽出文件 xxx.mjs / xxx.test.mjs'), ['tools/post_code_audit.mjs']);
  assert.deepEqual(extractExpectedFiles('新建 ../evil.mjs 和 /abs/x.mjs 和 C:/y.mjs'), [], '越界/绝对路径不抽');
  assert.deepEqual(extractExpectedFiles(null), []);
  assert.deepEqual(extractExpectedFiles('新建 tests/x.test.mjs；只读 core/a.mjs；绝不碰 core/world_facade.mjs'), ['tests/x.test.mjs']);
});

test('①b 真实任务原文回归：xxx 占位名不入交付物；真交付物与「跑通」的测试文件抽得到；禁碰/只读文件不抽', () => {
  const REAL = [
    '你现在物理关在【笼子1：端口18900】，执行极精悍【排雷 + 自动复盘工具 + 拆焊死点】（零外部依赖、绝不碰 `world_facade.mjs`，第 1 步先 read_file 解锁写工具）：',
    '1. read_file 读取 `core/cognitive_hub.mjs` 第 60-85 行、`core/portable_sync.mjs` 第 70-120 行、`cage-app/builtin_locks.mjs` 第 15-30 行；',
    "2. **修恶性暗雷 ①（`core/cognitive_hub.mjs`）**：修复 `extractExpectedFiles` 跨行漏抽——只要整段任务含写/建/改意图且行内出现 `文件 xxx.mjs` / `xxx.mjs 导出` / `xxx.test.mjs` 且前 24 字无 `不碰/不要/禁止/只读`，必须精准抽出 `['med_reminder.mjs', 'med_reminder.test.mjs']`，同时不误抽纯只读/禁止文件；",
    '4. **新建 `tools/post_code_audit.mjs`（<= 120 行，零 npm 依赖）**：导出 `runPostCodeAudit`',
    '5. 新建 `tests/post_code_audit_and_wire.test.mjs`（跑在 `os.tmpdir()`），跑通 `tests/post_code_audit_and_wire.test.mjs`、`tests/cognitive_hub_live.test.mjs` 汇报！',
  ].join('\n');
  const got = extractExpectedFiles(REAL);
  assert.ok(!got.some((f) => /xxx/.test(f)), `占位名被抽出：${got.join()}`);
  assert.ok(got.includes('tools/post_code_audit.mjs') && got.includes('tests/post_code_audit_and_wire.test.mjs'), got.join());
  assert.ok(!got.includes('world_facade.mjs') && !got.includes('core/cognitive_hub.mjs') && !got.includes('core/portable_sync.mjs'), `只读/禁碰文件被抽出：${got.join()}`);
});

test('② mergeCrdtItems 自动 Schema Lens：旧版本字段先对齐再比哈希；交换律；不改入参；无 schemaOps 行为不变', () => {
  const L = [{ id: '1', content: 'hello' }]; const R = [{ id: '1', body: 'hello', contentHash: 'stale' }];
  const ops = [{ op: 'rename', from: 'body', to: 'content' }]; const before = JSON.stringify(R);
  assert.deepEqual(mergeCrdtItems(L, R).disputed, ['1'], '不给 ops：跨版本条目照旧判争议');
  const m = mergeCrdtItems(L, R, { schemaOps: ops });
  assert.deepEqual([m.disputed, m.items.length, m.added, m.items[0].body], [[], 1, 0, undefined], '对齐后同内容 = 同哈希 = 去重');
  assert.equal(mergeCrdtItems(R, L, { schemaOps: ops }).merkleRoot, m.merkleRoot, '交换律');
  assert.equal(JSON.stringify(R), before, '不改入参');
  assert.equal(mergeCrdtItems([{ id: '2', content: 'c', contentHash: 'H' }], [], { schemaOps: ops }).items[0].contentHash, 'H', '没被迁移改动的条目保留原 contentHash');
  assert.equal(mergeCrdtItems(L, L, { schemaOps: 'garbage' }).items.length, 1, 'schemaOps 非数组不炸');
  assert.deepEqual(mergeCrdtItems(L, L).disputed, []);
});

test('③ isWardenReview：行为不变且函数体里没有多余等价守卫', () => {
  assert.deepEqual([isWardenReview(''), isWardenReview(null), isWardenReview(undefined), isWardenReview('监工 PASS'), isWardenReview('判词：reject'), isWardenReview('监工'), isWardenReview('PASS')], [false, false, false, true, true, false, false]);
  const s = fs.readFileSync(path.join(root, 'cage-app/builtin_locks.mjs'), 'utf8');
  const body = s.slice(s.indexOf('export function isWardenReview'), s.indexOf('/* ---- 纯算力剥皮算子豁免'));
  assert.ok(body.length > 50 && !/if \(!t\) return false;/.test(body), body);
});

test('④ runPostCodeAudit 正例：健康夹具 ok:true、接线分类正确、任务文件齐全无 MISSING；真实仓库 check_real_wiring 全空', () => {
  const dir = mk(tmp('good'), { ...HEALTHY, 'core/x.mjs': 'export const xx = 1;\n' });
  const r = runPostCodeAudit({ rootDir: dir, expectedTask: '新建 core/a.mjs' });
  assert.deepEqual(r.health.ok, checkArchitectureHealth(dir).ok, '体检与 facade 同口径');
  assert.deepEqual([r.expected, r.missing], [['core/a.mjs'], []]);
  const st = Object.fromEntries(r.wiring.map((w) => [w.file, w.status]));
  assert.deepEqual([st['core/a.mjs'], st['core/world_facade.mjs'], st['core/x.mjs']], ['api_only', 'loop', 'indirect'], 'a 只被只读 API 用 = api_only；facade 导出 f 被主循环用 = loop；x 两边都没用 = indirect');
  const loop = mk(tmp('loop'), { ...HEALTHY, 'tools/caged_coder.mjs': "import { a } from '../core/a.mjs';\nimport { f } from '../core/world_facade.mjs';\nexport const c = [a, f];\n" });
  assert.equal(runPostCodeAudit({ rootDir: loop }).wiring.find((w) => w.file === 'core/a.mjs').status, 'loop', '主循环真用到 = loop');
  assert.equal(runPostCodeAudit({ rootDir: dir }).expected, null, '没传任务不试跑抽取');
  assert.deepEqual(checkArchitectureHealth(root), DONE, '真实仓库 check_real_wiring 全空');
  const real = runPostCodeAudit({ rootDir: root });
  assert.deepEqual([real.ok, real.health], [true, DONE], '真实仓库审计无 error 级发现');
});

test('⑤ runPostCodeAudit 反例：孤儿/反向依赖/缺交付物/压力>=4 锁定/焊死点都精准报出', () => {
  const dir = mk(tmp('bad'), { ...HEALTHY, 'core/orphan.mjs': 'export const o = 1;\n', 'core/bad.mjs': "import { c } from '../tools/caged_coder.mjs';\nexport const b = c;\n" });
  const dd = mk(tmp('dd'), { 'adaptive_cage.json': JSON.stringify({ locks: { warden: { pressure: 4 }, calm: { pressure: 1 } }, state: 'L8_LOCKED' }) });
  const r = runPostCodeAudit({ rootDir: dir, dataDir: dd, expectedTask: '新建 core/missing_one.mjs' });
  const kinds = r.findings.map((f) => f.kind);
  assert.equal(r.ok, false);
  assert.ok(kinds.includes('ARCH_HEALTH') && kinds.includes('LOCK_RISK') && kinds.includes('MISSING_EXPECTED'), kinds.join());
  assert.ok(r.health.orphans.includes('core/orphan.mjs') && r.health.reverseDeps.some((d) => d.file === 'core/bad.mjs'));
  assert.deepEqual(r.missing, ['core/missing_one.mjs']);
  assert.deepEqual(r.locks.risks.sort(), ['$.locks.warden.pressure=4', '$.state=L8_LOCKED']);
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: mk(tmp('dd2'), { 'adaptive_cage.json': '{bad' }) }).locks.risks, ['JSON_BROKEN']);
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: tmp('dd3') }).locks, { found: false, risks: [] }, '没有 adaptive_cage.json 不报险');
  const calm = mk(tmp('dd4'), { 'adaptive_cage.json': JSON.stringify({ locks: { a: { pressure: 3 } } }) });
  assert.deepEqual(runPostCodeAudit({ rootDir: dir, dataDir: calm }).locks.risks, [], '压力 3 不算锁定风险（边界：>=4 才报）');
  const weld = mk(tmp('weld'), { ...HEALTHY, 'cage-app/w.mjs': "const P = 'C:\\\\Users\\\\x\\\\a.json';\n// const Q = 'D:\\\\ok';\nconst dead = /(?!)/;\nexport function g(t) {\n  if (!t) return false;\n  return /a/.test(t);\n}\n" });
  const w = runPostCodeAudit({ rootDir: weld }).weld.filter((h) => h.file === 'cage-app/w.mjs');
  assert.deepEqual(w.map((h) => `${h.kind}:${h.line}`).sort(), ['DEAD_REGEX:3', 'EQUIVALENT_GUARD:5', 'HARDCODED_ABS_PATH:1'], '注释里的路径不报');
  assert.deepEqual(runPostCodeAudit({ rootDir: root }).weld.filter((h) => h.kind === 'EQUIVALENT_GUARD' && h.file === 'cage-app/builtin_locks.mjs' && h.line <= 25), [], 'isWardenReview（文件前 25 行内）的等价守卫已拆');
});

test('⑤b callGraphAudit：只数生产代码里的真调用点；注释/函数定义头/仅 import 不算；只读告警不影响 ok；真实仓库 SWALLOWED_CATCH === 0', () => {
  const dir = mk(tmp('cg'), {
    ...HEALTHY,
    'core/lib.mjs': 'export function used(x) { return x; }\nexport async function viaMethod() { return 1; }\nexport function onlyImported() { return 2; }\nexport function inComment() { return 3; }\nexport const arrow = (a) => a;\nexport const notFn = 5;\n',
    'cage-app/use.mjs': "import { used, onlyImported } from '../core/lib.mjs';\nimport * as L from '../core/lib.mjs';\n// inComment(1)\nexport const r = [used(1), L.viaMethod(), onlyImported];\n",
  });
  const r = runPostCodeAudit({ rootDir: dir });
  const cg = r.callGraphAudit;
  assert.equal(cg.totalExports, 5, '只统计函数导出：used/viaMethod/onlyImported/inComment/arrow；notFn=5 与 HEALTHY 里的非函数 const 不算');
  assert.equal(cg.calledInProdCount, 2, 'used 与 L.viaMethod 是真调用');
  assert.deepEqual(cg.uncalledInProdSample.filter((s) => s.startsWith('core/lib.mjs')).sort(), ['core/lib.mjs#arrow', 'core/lib.mjs#inComment', 'core/lib.mjs#onlyImported']);
  assert.equal(cg.totalExports - cg.calledInProdCount, cg.uncalledInProdCount);
  assert.ok(cg.calledInProdCount >= 2, 'used 与 L.viaMethod 都是真调用');
  assert.ok(!r.findings.some((f) => /CALL_GRAPH/.test(f.kind)), '只做透明观测，不进 findings');
  assert.equal(runPostCodeAudit({ rootDir: mk(tmp('cg0'), HEALTHY) }).callGraphAudit.totalExports, 0, '无函数导出时全 0');
  const real = runPostCodeAudit({ rootDir: root });
  assert.ok(real.callGraphAudit.totalExports > 0 && real.callGraphAudit.calledInProdCount > 0 && Array.isArray(real.callGraphAudit.uncalledInProdSample));
  assert.deepEqual(real.swallowedCatches.filter((s) => s.file === 'cage-app/proxy.mjs'), [], 'proxy.mjs（含灰度新增代码）SWALLOWED_CATCH === 0');
});

test('⑥ CLI：--task 带缺失文件 exit 1，健康且文件齐全 exit 0；输出是 JSON', () => {
  const dir = mk(tmp('cli'), HEALTHY); const run = (...a) => spawnSync(process.execPath, [path.join(root, 'tools/post_code_audit.mjs'), '--root', dir, ...a], { encoding: 'utf8' });
  const bad = run('--task', '新建 core/absent_one.mjs'); const good = run('--task', '新建 core/a.mjs'); // 夹具名不能用 nope/none 等占位词：那类名字按规则不算交付物
  assert.deepEqual([bad.status, good.status], [1, 0], bad.stderr + good.stderr);
  assert.deepEqual(JSON.parse(bad.stdout).missing, ['core/absent_one.mjs']);
});
