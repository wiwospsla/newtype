// gates/l1_ci.mjs — L1 CI 门禁：L0 + L2 + node --test tests/regression/*.test.mjs，任一失败 exit 1（零依赖）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runL0Checks } from './l0_precommit.mjs';
import { runL2Checks } from './l2_release.mjs';

function collectTests(dir) {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...collectTests(p)); }
    else if (e.isFile() && e.name.endsWith('.test.mjs')) out.push(p);
  }
  return out.sort();
}

/** 返回 { ok, problems, regression }；回归测试目录缺失或没有测试文件也算红（空跑不算绿） */
export function runL1Checks(rootDir) {
  const problems = [];
  const l0 = runL0Checks(rootDir); problems.push(...l0.problems.map((p) => 'L0: ' + p));
  const l2 = runL2Checks(rootDir); problems.push(...l2.problems.map((p) => 'L2: ' + p));
  const dir = path.join(rootDir, 'tests', 'regression');
  const files = collectTests(dir).map((f) => path.relative(rootDir, f));
  let regression = { status: null, files };
  if (!files.length) problems.push('tests/regression/ 下没有任何 *.test.mjs');
  else {
    const r = spawnSync(process.execPath, ['--test', ...files], { cwd: rootDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60 * 1000, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')) });
    regression = { status: r.status, files, tail: `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/).slice(-20).join('\n') };
    if (r.error || r.signal) problems.push(`回归测试未正常结束（${r.error ? r.error.code || r.error.message : '信号 ' + r.signal}，疑似超时）`);
    else if (r.status !== 0) problems.push(`回归测试失败（exit ${r.status}）`);
  }
  return { ok: problems.length === 0, problems, regression };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = runL1Checks(root);
  if (r.ok) { console.log(`✅ L1 通过：L0 + L2 + ${r.regression.files.length} 个回归测试文件全绿`); process.exit(0); }
  console.error('❌ L1 失败：');
  for (const p of r.problems) console.error('  - ' + p);
  if (r.regression.tail) console.error(r.regression.tail);
  process.exit(1);
}
