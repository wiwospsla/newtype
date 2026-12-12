// tests/regression/spec_alignment_loop.test.mjs — 需求→现实对齐闭环：核纯度 / 5 维矩阵 + 4 种缩水 / 自迭代闭环（剥夺自证完成权）/ 真 HTTP POST /api/align/audit
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freezeUserSpec, evaluateCoverageMatrix, runAlignmentLoop, DIMENSIONS } from '../../core/spec_alignment_loop.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const CORE = path.join(ROOT, 'core', 'spec_alignment_loop.mjs');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const savedKey = process.env.DEEPSEEK_API_KEY; const savedHome = process.env.DSH_HOME; const emptyHome = mk('align-home-'); delete process.env.DEEPSEEK_API_KEY; process.env.DSH_HOME = emptyHome;
test.after(() => { if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey; if (savedHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedHome; fs.rmSync(emptyHome, { recursive: true, force: true }); });

const SPEC = '1) 通用发票生成器支持任意模板并真实执行落盘\n2) 发票页面要有交互界面\n3) 持续自动迭代对账闭环';
const FAKE_SHELL = { scannedFiles: ['invoice_template.html'], summaryByFile: { 'invoice_template.html': '通用发票生成器 静态展示模板 示例' }, exportsByFile: {}, routes: [], uiPages: [], tests: [], runnableChecks: [], missingOrBroken: [] };
const REAL = { summaryByFile: { 'core/invoice_generator.mjs': '通用发票生成器：支持任意模板，真实执行并落盘', 'core/invoice_loop.mjs': '持续自动迭代对账闭环', 'ui/invoice_page.html': '发票页面 交互界面', 'tests/invoice_generator.test.mjs': '通用发票生成器 真实执行落盘 回归', 'tests/invoice_error_cases.test.mjs': '发票页面 交互界面 异常错误失败用例', 'tests/invoice_loop.test.mjs': '持续自动迭代对账闭环 回归' }, scannedFiles: ['core/invoice_generator.mjs', 'core/invoice_loop.mjs', 'ui/invoice_page.html', 'tests/invoice_generator.test.mjs', 'tests/invoice_error_cases.test.mjs', 'tests/invoice_loop.test.mjs'],
  exportsByFile: { 'core/invoice_generator.mjs': ['generateInvoice', 'safeTemplate'], 'core/invoice_loop.mjs': ['runInvoiceLoop', 'reconcileRound'] }, routes: ['/api/invoice/generate', '/api/invoice/reconcile'], uiPages: ['ui/invoice_page.html'],
  tests: ['tests/invoice_generator.test.mjs', 'tests/invoice_error_cases.test.mjs', 'tests/invoice_loop.test.mjs'], runnableChecks: [{ cmd: 'node --test tests/', exitCode: 0 }], missingOrBroken: [], importsByFile: { 'core/invoice_loop.mjs': ['./invoice_generator.mjs'] } };

test('核纯度：<=175 行、零 import、无字面量换行切分、动态探针 0 崩溃', async () => {
  const src = fs.readFileSync(CORE, 'utf8'); assert.ok(src.split(/\r?\n/).length <= 175, '行数超限'); assert.equal(/^\s*import\s/m.test(src) || /\bfrom\s+['"]\./.test(src) || /require\(/.test(src), false, '不得有 import/require');
  assert.equal(/\.split\(\s*['"]\\n['"]\s*\)/.test(src), false);
  const junk = [undefined, null, 0, NaN, '', '   ', [], {}, [null, 1, {}], { requirements: 'x' }, { requirements: [null, 5] }, 'x'.repeat(100000), Symbol.iterator.description, { scannedFiles: 'a', exportsByFile: 5, routes: [null, {}], tests: 7, runnableChecks: [null, { exitCode: 1 }] }];
  let crashes = 0;
  for (const j of junk) { try { const s = freezeUserSpec(j); evaluateCoverageMatrix(s, j); evaluateCoverageMatrix(j, j); evaluateCoverageMatrix(freezeUserSpec(SPEC), j); await runAlignmentLoop(j, j); await runAlignmentLoop({ rawRequirements: SPEC }, { scan: () => { throw new Error('boom'); }, execute: () => { throw new Error('boom'); }, verify: j }); } catch { crashes++; } }
  assert.equal(crashes, 0); assert.equal(evaluateCoverageMatrix(freezeUserSpec(''), {}).allPassed, false, '无需求不得判通过');
});

test('freezeUserSpec：稳定 ID R1..Rn、深度冻结、同输入同哈希', () => {
  const a = freezeUserSpec(SPEC); const b = freezeUserSpec(SPEC); assert.deepEqual(a.requirements.map((r) => r.id), ['R1', 'R2', 'R3']); assert.equal(a.hash, b.hash); assert.notEqual(freezeUserSpec(`${SPEC}\n4) 多一条`).hash, a.hash);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.requirements[0]) && Object.isFrozen(a.requirements[0].flags)); assert.throws(() => { 'use strict'; a.requirements[0].text = '偷改验收标准'; }, TypeError);
  assert.match(a.requirements[0].text, /^通用发票生成器/);
});

test('假壳现实（只有静态展示、无测试、单模板）→ RED 格 + DEPTH_SHRINK + SCOPE_SHRINK，allPassed=false', () => {
  const r = evaluateCoverageMatrix(freezeUserSpec(SPEC), FAKE_SHELL); assert.equal(r.allPassed, false);
  for (const row of r.matrix) assert.deepEqual(Object.keys(row.cells), [...DIMENSIONS]);
  const r1 = r.matrix[0].cells; assert.equal(r1.real_verification.status, 'RED'); assert.ok(r1.real_verification.reason); assert.ok(r.counts.red >= 3);
  const types = r.shrinkages.map((s) => `${s.reqId}:${s.type}`); assert.ok(types.includes('R1:SCOPE_SHRINK'), types.join()); assert.ok(types.includes('R1:DEPTH_SHRINK'), types.join()); assert.equal(r.matrix[1].cells.ux_interaction.status, 'RED');
  assert.ok(r.nextFixTasks.length >= r.counts.red);
});

test('RELATION_SHRINK / TIME_SHRINK：孤立模块、一次性动作各自精准命中；真实现实不误报', () => {
  const rel = evaluateCoverageMatrix(freezeUserSpec('发票生成器 invoice_generator 必须挂载到路由并联动'), { scannedFiles: ['core/invoice_generator.mjs'], exportsByFile: { 'core/invoice_generator.mjs': ['generateInvoice'] }, tests: ['tests/invoice_generator.test.mjs'] });
  assert.ok(rel.shrinkages.some((s) => s.type === 'RELATION_SHRINK'));
  const time = evaluateCoverageMatrix(freezeUserSpec('invoice_checker 持续自动迭代对账'), { scannedFiles: ['core/invoice_checker.mjs'], exportsByFile: { 'core/invoice_checker.mjs': ['checkOnce'] }, tests: ['tests/invoice_checker.test.mjs'] });
  assert.ok(time.shrinkages.some((s) => s.type === 'TIME_SHRINK'));
  const good = evaluateCoverageMatrix(freezeUserSpec(SPEC), REAL); assert.deepEqual(good.shrinkages, []); assert.equal(good.counts.red, 0); assert.equal(good.allPassed, true);
});

test('禁止平均覆盖率掩盖红格：4 条需求全绿 + 1 条缺失 → allPassed=false；missingOrBroken 命中即 RED', () => {
  const spec = freezeUserSpec(`${SPEC}\n4) 神秘 quantum_zebra_engine 必须存在`); const r = evaluateCoverageMatrix(spec, REAL); assert.equal(r.matrix[3].cells.core_feature.status, 'RED'); assert.equal(r.allPassed, false); assert.ok(r.counts.green > r.counts.red);
  const broken = evaluateCoverageMatrix(freezeUserSpec(SPEC), { ...REAL, missingOrBroken: ['通用发票生成器 导出崩溃'] }); assert.equal(broken.allPassed, false); assert.equal(broken.matrix[0].cells.core_feature.status, 'RED');
  assert.equal(evaluateCoverageMatrix(freezeUserSpec(SPEC), { ...REAL, missingOrBroken: ['完全无关的全局故障'] }).allPassed, false);
});

test('runAlignmentLoop：第 1 轮打回并补执行与测试，第 2 轮重扫红格清零才 ALIGNED_PASS', async () => {
  let built = false; const calls = []; const services = { scan: () => (built ? REAL : FAKE_SHELL), execute: ({ round, gaps }) => { calls.push({ round, gaps: gaps.length }); built = true; return ['补执行与测试']; }, verify: () => ({ ok: true }) };
  const r = await runAlignmentLoop({ rawRequirements: SPEC, maxRounds: 3 }, services); assert.equal(r.status, 'ALIGNED_PASS'); assert.equal(r.rounds.length, 2); assert.ok(r.rounds[0].redCount > 0 && r.rounds[0].shrinkages.length > 0); assert.deepEqual(r.rounds[0].executedTasks, ['补执行与测试']);
  assert.equal(r.rounds[1].redCount, 0); assert.equal(calls.length, 1); assert.equal(r.verdictSource, 'rescan_matrix');
});

test('施工方口头说做完但重扫仍有红格 → 停步 UNFINISHED_GAPS_REMAIN 并列全部未清红格（剥夺自证完成权）', async () => {
  const r = await runAlignmentLoop({ rawRequirements: SPEC, maxRounds: 5 }, { scan: () => FAKE_SHELL, execute: () => ['我已经全部完成了！'], verify: () => ({ ok: true, claimed: 'done' }) });
  assert.equal(r.status, 'UNFINISHED_GAPS_REMAIN'); assert.equal(r.stalled, true); assert.equal(r.rounds.length, 3, '连续两轮无下降即停，不空转到 maxRounds'); assert.ok(r.unresolved.length > 0 && r.shrinkages.length > 0);
  const capped = await runAlignmentLoop({ rawRequirements: SPEC, maxRounds: 1 }, { scan: () => FAKE_SHELL }); assert.equal(capped.status, 'UNFINISHED_GAPS_REMAIN'); assert.equal(capped.rounds.length, 1);
  const noSvc = await runAlignmentLoop({ rawRequirements: SPEC }, {}); assert.equal(noSvc.status, 'UNFINISHED_GAPS_REMAIN');
});

test('真 HTTP POST /api/align/audit：真实仓库 D:\\newtype 与临时杂乱目录（含圈定文件）均 200 并产出 whatWasBuilt + 5 维 matrix；坏入参 400；只读', async () => {
  const d = mk('align-data-'); const mess = mk('align-mess-'); fs.mkdirSync(path.join(mess, 'sub')); fs.writeFileSync(path.join(mess, '随手写.html'), '<html>发票</html>'); fs.writeFileSync(path.join(mess, 'sub', 'helper.mjs'), 'export function parseInvoice(x) { return x; }\n'); fs.writeFileSync(path.join(mess, 'notes.md'), '# 乱笔记');
  const up = (await import('node:http')).createServer((q, s) => { s.writeHead(200); s.end('{}'); }); await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 }); const before = fs.readdirSync(mess, { recursive: true }).sort().join('|');
  try {
    const { port } = await app.start(); const post = async (body) => { const res = await fetch(`http://127.0.0.1:${port}/api/align/audit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, j: await res.json() }; };
    const repo = await post({ requirements: '1) 新增 core/spec_alignment_loop.mjs 对齐闭环\n2) 挂载 POST /api/align/audit' }); assert.equal(repo.status, 200); assert.equal(repo.j.ok, true); assert.ok(repo.j.whatWasBuilt.fileCount > 100); assert.ok(repo.j.whatWasBuilt.testCount > 5); assert.ok(repo.j.whatWasBuilt.routeCount > 10);
    assert.equal(repo.j.matrix.length, 2); for (const row of repo.j.matrix) assert.deepEqual(Object.keys(row.cells), [...DIMENSIONS]); assert.equal(repo.j.matrix[0].cells.core_feature.status, 'GREEN'); assert.equal(typeof repo.j.humanSummary, 'string'); assert.ok(Array.isArray(repo.j.nextFixTasks));
    const m = await post({ targetDir: mess, requirements: '通用发票解析 parseInvoice 支持任意文件并真实执行' }); assert.equal(m.status, 200); assert.equal(m.j.whatWasBuilt.fileCount, 3); assert.equal(m.j.whatWasBuilt.uiCount, 1); assert.equal(m.j.whatWasBuilt.testCount, 0); assert.equal(m.j.allPassed, false); assert.equal(m.j.matrix[0].cells.real_verification.status, 'RED'); assert.equal(m.j.mode, 'directory');
    const sel = await post({ targetDir: mess, selectedFiles: ['sub/helper.mjs', 'nope.mjs'], requirements: 'parseInvoice 解析发票' }); assert.equal(sel.status, 200); assert.equal(sel.j.mode, 'selected_files'); assert.equal(sel.j.whatWasBuilt.fileCount, 1); assert.deepEqual(sel.j.whatWasBuilt.sampleFiles, ['sub/helper.mjs']);
    assert.equal((await post({ targetDir: path.join(mess, 'missing'), requirements: 'x yz' })).status, 400); assert.equal((await post({ targetDir: mess, requirements: '' })).status, 400);
    assert.equal(fs.readdirSync(mess, { recursive: true }).sort().join('|'), before, '只读：不得改动被审目录');
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(mess, { recursive: true, force: true }); }
});
