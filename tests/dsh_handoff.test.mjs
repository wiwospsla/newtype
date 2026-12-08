// dsh_handoff.test.mjs —— dsh_handoff.mjs 的最小测试。
// 黑板第2节坑4：测试必须用临时目录，不准污染正式目录。
// 测试1/2在 os.tmpdir() 下的随机子目录里跑；测试3调用正式根目录的 交接.mjs（只读，不改任何文件）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { buildDshHandoffContext } from '../src/dsh_handoff.mjs';

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-handoff-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SAMPLE_BOARD = `# 黑板

## 0. 活儿清单（谁上都行，认领一条就干）
| 编号 | 要干什么 | 验收 | 状态 | 认领人 |
|---|---|---|---|---|
| **T1** | 写个测试 | 测试全绿 | ✅ 完成 | Agent-X |
| **T2** | 写个脚本 | 能跑 | ⬜ 待认领 |  |

## 1. 用户原话
- "别啰嗦"

## 4. 做到哪了 & 刚才干了啥（四行记录）
- **改了什么**：第一条老记录，不应该出现在最近2条里。
- **为什么**：占位。
- **下次注意**：占位。
- **证据**：占位。

---
- **改了什么**：第二条记录，应该出现。
- **为什么**：占位2。
- **下次注意**：占位2。
- **证据**：占位2。

---
- **改了什么**：第三条也是最新的记录，应该出现。
- **为什么**：占位3。
- **下次注意**：占位3。
- **证据**：占位3。
`;

function writeSampleFiles(dir) {
  mkdirSync(join(dir, 'data'), { recursive: true });

  writeFileSync(
    join(dir, 'data', 'user_data.json'),
    JSON.stringify(
      {
        profile: {},
        taboos: ['不准用表格', '不准用表格', '不准反问用户'],
        preferences: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'],
      },
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, 'data', 'custom_rules.json'),
    JSON.stringify(
      [
        { id: 'R-001', raw: '启用中的规则A', enabled: true },
        { id: 'R-002', raw: '已关闭的规则B', enabled: false },
      ],
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, 'data', 'experiences_data.json'),
    JSON.stringify(
      [
        {
          id: 'EXP-001',
          scene: '场景X',
          trap: '雷区X',
          howToSucceed: '正确做法X',
          bridgeStatus: 'GREEN',
        },
        {
          id: 'EXP-002',
          scene: '场景Y-未验证',
          trap: '雷区Y',
          howToSucceed: '做法Y',
          bridgeStatus: 'YELLOW',
        },
      ],
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, 'data', 'broadcast.jsonl'),
    [
      '{"ts":"t1","type":"LESSON_FIXED","lesson":"旧广播1"}',
      '{"ts":"t2","type":"LESSON_FIXED","lesson":"旧广播2"}',
      '{"ts":"t3","type":"LESSON_FIXED","lesson":"广播3"}',
      '{"ts":"t4","type":"LESSON_FIXED","lesson":"广播4"}',
      '{"ts":"t5","type":"LESSON_FIXED","lesson":"广播5"}',
      '{"ts":"t6","type":"LESSON_FIXED","lesson":"最新广播6"}',
    ].join('\n'),
    'utf8',
  );

  writeFileSync(join(dir, '黑板.md'), SAMPLE_BOARD, 'utf8');
}

test('测试1：临时目录全量数据，按优先级包含各板块，关闭规则不混入', () => {
  withTempDir((dir) => {
    writeSampleFiles(dir);

    const { text, stats } = buildDshHandoffContext(dir);

    // 优先级顺序：绝对禁忌 -> 定制规则 -> 历史避雷经验 -> 最近广播 -> 活儿清单与最新交接
    const idxTaboo = text.indexOf('绝对禁忌');
    const idxRules = text.indexOf('定制规则');
    const idxExp = text.indexOf('历史避雷经验');
    const idxBroadcast = text.indexOf('最近');
    const idxBroadcastSection = text.indexOf('条广播');
    const idxTaskList = text.indexOf('活儿清单');
    const idxLatestHandoff = text.indexOf('最新交接');

    assert.ok(idxTaboo >= 0, '应包含绝对禁忌板块');
    assert.ok(idxRules > idxTaboo, '定制规则应在绝对禁忌之后');
    assert.ok(idxExp > idxRules, '历史避雷经验应在定制规则之后');
    assert.ok(idxBroadcastSection > idxExp, '最近广播应在历史避雷经验之后');
    assert.ok(idxTaskList > idxBroadcastSection, '活儿清单应在最近广播之后');
    assert.ok(idxLatestHandoff > idxTaskList, '最新交接应在活儿清单之后');
    assert.ok(idxBroadcast >= 0);

    // 禁忌去重
    assert.equal(stats.taboos, 2);
    assert.ok(text.includes('不准用表格'));
    assert.ok(text.includes('不准反问用户'));

    // 关闭的规则不混入
    assert.ok(text.includes('启用中的规则A'));
    assert.ok(!text.includes('已关闭的规则B'));
    assert.equal(stats.rules, 1);

    // 只有 GREEN 的经验进来
    assert.ok(text.includes('场景X'));
    assert.ok(text.includes('雷区X'));
    assert.ok(text.includes('正确做法X'));
    assert.ok(!text.includes('场景Y-未验证'));
    assert.equal(stats.experiences, 1);

    // 最近5条广播（6条里丢最早的一条"旧广播1"）
    assert.ok(!text.includes('旧广播1'));
    assert.ok(text.includes('旧广播2'));
    assert.ok(text.includes('最新广播6'));
    assert.equal(stats.broadcasts, 5);

    // 活儿清单表格
    assert.ok(text.includes('T1'));
    assert.ok(text.includes('T2'));

    // 最新2条四行记录（3条里丢最早的"第一条老记录"）
    assert.ok(!text.includes('第一条老记录'));
    assert.ok(text.includes('第二条记录'));
    assert.ok(text.includes('第三条也是最新的记录'));

    // 最近5条偏好（6条里丢最早的"p1"）
    assert.ok(!text.includes('p1'));
    assert.ok(text.includes('p2'));
    assert.ok(text.includes('p6'));

    assert.equal(stats.charLength, text.length);
    assert.ok(stats.charLength > 0);
  });
});

test('测试2：空目录（所有文件都不存在）调用不报错，优雅返回空交接包', () => {
  withTempDir((dir) => {
    const { text, stats } = buildDshHandoffContext(dir);
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 0);
    assert.ok(text.includes('暂无任何历史交接数据'));
    assert.equal(stats.taboos, 0);
    assert.equal(stats.rules, 0);
    assert.equal(stats.experiences, 0);
    assert.equal(stats.broadcasts, 0);
    assert.equal(stats.charLength, text.length);
  });
});

test('测试3：execFileSync 跑 node 交接.mjs --json 在正式根目录输出合法 JSON 且 taboos > 0', () => {
  const rootDir = join(import.meta.dirname, '..');
  const out = execFileSync('node', ['交接.mjs', '--json'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out);
  assert.equal(typeof parsed.text, 'string');
  assert.ok(parsed.text.length > 0);
  assert.ok(parsed.stats.taboos > 0);
  assert.ok(typeof parsed.stats.charLength === 'number' && parsed.stats.charLength > 0);
});
