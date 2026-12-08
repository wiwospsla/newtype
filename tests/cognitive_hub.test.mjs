// tests/cognitive_hub.test.mjs — extractExpectedFiles 回归：任务里顺口提到的示例/假文件名不是必交付物（纯函数，不写盘）
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractExpectedFiles } from '../core/cognitive_hub.mjs';

test('extractExpectedFiles 反例：「跑了 tests/none.test.mjs 必然红灯」只抽 tests/a.test.mjs，不误抽 none', () => {
  const got = extractExpectedFiles('修 tests/a.test.mjs（里面跑了 tests/none.test.mjs 必然红灯）');
  assert.deepEqual(got, ['tests/a.test.mjs']);
  assert.ok(!got.some((f) => /none/.test(f)));
});

test('extractExpectedFiles 占位名 none/nope/missing/fake/dummy/sample 一律不算交付物', () => {
  for (const n of ['none', 'nope', 'missing', 'fake', 'dummy', 'sample']) {
    assert.deepEqual(extractExpectedFiles(`新建 tests/${n}.test.mjs`), [], n);
  }
  assert.deepEqual(extractExpectedFiles('新建 tests/real.test.mjs'), ['tests/real.test.mjs']);
});

test('extractExpectedFiles 反例：运行期数据文件 warden_runs.json / attention_bank.json 不是仓库根必交付物', () => {
  const got = extractExpectedFiles('修 cage-app/warden_loop.mjs 写 warden_runs.json，测坏盘 attention_bank.json');
  assert.ok(!got.includes('warden_runs.json'), JSON.stringify(got));
  assert.ok(!got.includes('attention_bank.json'), JSON.stringify(got));
  for (const n of ['x_bank.json', 'x_runs.json', 'x_ledger.json', 'x_config.json', 'x_logic.json', 'entrenchment.json']) {
    assert.ok(!extractExpectedFiles(`新建 ${n}`).includes(n), n);
  }
  assert.ok(extractExpectedFiles('新建 manifest.json').includes('manifest.json')); // 明确「新建 x.json」且非数据名模式仍算交付物
});

test('extractExpectedFiles 反例：dataDir/ 开头的占位路径（dataDir/world_atlas.json）不是仓库交付物，真路径仍保留', () => {
  const got = extractExpectedFiles('新建 core/real_one.mjs，写入 dataDir/world_atlas.json 和 dataDir/x/y.md');
  assert.ok(!got.some((f) => f.startsWith('dataDir/')), JSON.stringify(got));
  assert.ok(got.includes('core/real_one.mjs'), JSON.stringify(got));
});

test('extractExpectedFiles 反例：「不再把根目录 acceptance.test.mjs 误报成死零件」里举例提到的文件不是必交文件，真交付仍保留', () => {
  const got = extractExpectedFiles('不再把根目录 acceptance.test.mjs 误报成死零件，只改 core/repo_map.mjs');
  assert.ok(!got.includes('acceptance.test.mjs'), JSON.stringify(got));
  assert.ok(!extractExpectedFiles('测试里举例提一句 `acceptance.test.mjs`，新建 tests/real.test.mjs').includes('acceptance.test.mjs'));
  assert.ok(extractExpectedFiles('补 1 条测试：断言结果必须不包含 `acceptance.test.mjs`，只改 core/repo_map.mjs').every((f) => f !== 'acceptance.test.mjs'), '「必须不包含 x」也是反例');
  assert.ok(extractExpectedFiles('新建 tests/real.test.mjs').includes('tests/real.test.mjs'));
});

test('extractExpectedFiles 真实任务书原文：多处只是举例/断言反例提到 acceptance.test.mjs，整段抽取仍不含它，真交付文件保留', () => {
  const task = [
    '修清 2 颗真 Bug（绝不碰 world_facade.mjs）：',
    '2. 修真 Bug ①（`core/repo_map.mjs`，保持 <= 225 行）：避免把 `todoServer.js` 误报成死零件！',
    '3. 修真 Bug ②（`core/cognitive_hub.mjs`）：杜绝测试里举例提一句 `acceptance.test.mjs` 就被当成漏交文件导致 `devBounce`！',
    '4. 在 `tests/cognitive_hub.test.mjs` 补 1 条测试：`extractExpectedFiles(\'不再把根目录 acceptance.test.mjs 误报成死零件，只改 core/repo_map.mjs\')` 必须不包含 `acceptance.test.mjs`！',
  ].join('\n');
  const got = extractExpectedFiles(task);
  assert.ok(!got.includes('acceptance.test.mjs'), JSON.stringify(got));
  assert.ok(!got.includes('todoServer.js') && !got.includes('world_facade.mjs'), JSON.stringify(got)); // 举例/禁碰的文件都不抽
  assert.deepEqual(got, ['tests/cognitive_hub.test.mjs'], '只剩任务书真要求补测试的那个文件');
});
