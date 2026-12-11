// tests/regression/anti_recurrence_gates.test.mjs — 防复发门禁回归：BUG-2026-1211-002 / 003 + L0/L2 必红必绿
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runL0Checks, stripJsComments } from '../../gates/l0_precommit.mjs';
import { runL1Checks } from '../../gates/l1_ci.mjs';
import { runL2FrozenCheck, runL2Checks } from '../../gates/l2_release.mjs';
import { parseBuglog } from '../../gates/buglog.mjs';
import { loadClosureLedger, saveClosureLedger } from '../../core/closure_ledger.mjs';
import http from 'node:http';
import { deriveGatewayChains, applyL2ToolMask } from '../../cage-app/l2_gateway_bridge.mjs';
import { writeMode } from '../../cage-app/cage_mode.mjs';
import { createWorldFacade } from '../../core/world_facade.mjs';
import { createCageApp } from '../../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const FACADE = 'core/world_facade.mjs';

/** 造一个最小仓库夹具：facade + frozen.json（哈希与 facade 一致）+ BUGLOG */
function fixture(buglog) {
  const d = mk('anti-rec-');
  fs.mkdirSync(path.join(d, 'core'), { recursive: true });
  fs.mkdirSync(path.join(d, 'gates'), { recursive: true });
  fs.writeFileSync(path.join(d, FACADE), 'export const v = 1;\n');
  fs.writeFileSync(path.join(d, 'gates', 'frozen.json'), JSON.stringify({ version: 1, files: { [FACADE]: { sha256: sha(fs.readFileSync(path.join(d, FACADE))), reason: 't', bugId: 'B' } } }));
  fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), buglog ?? 'bugs:\n  - id: BUG-X\n    status: open\n    file: core/world_facade.mjs\n    severity: P2\n');
  return d;
}

test('① saveClosureLedger 遇 corrupt 拒写，磁盘原文件字节 100% 不变', () => {
  const d = mk('anti-rec-ledger-');
  try {
    const f = path.join(d, 'closure_ledger.json');
    fs.writeFileSync(f, Buffer.from('{"loops":[ 损坏 \u0000 {{'));
    const before = fs.readFileSync(f);
    const l = loadClosureLedger(f);
    assert.equal(l.corrupt, true);
    assert.deepEqual(saveClosureLedger(f, l), { ok: false, error: 'REFUSE_OVERWRITE_CORRUPT' });
    const after = fs.readFileSync(f);
    assert.equal(Buffer.compare(before, after), 0);
    assert.deepEqual(fs.readdirSync(d), ['closure_ledger.json'], '不许留下 .tmp 残渣');
  } finally { rm(d); }
});

test('② 冻结文件逃生：默认必红 FROZEN_HASH_MISMATCH；FROZEN_UPDATE=1 + BUGLOG 关联条目变绿并更新哈希；无关联条目仍红', () => {
  const d = fixture();
  try {
    assert.equal(runL2FrozenCheck(d, { env: {} }).error, 'FROZEN_P2_DEBT_BLOCKED', '开放 P2 债普通模式必红');
    fs.writeFileSync(path.join(d, FACADE), 'export const v = 2;\n');
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-X\n    status: fixed\n    file: core/world_facade.mjs\n    severity: P2\n');
    const red = runL2FrozenCheck(d, { env: {} });
    assert.equal(red.ok, false); assert.equal(red.error, 'FROZEN_HASH_MISMATCH');
    assert.equal(runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '0' } }).error, 'FROZEN_HASH_MISMATCH', '只认 FROZEN_UPDATE=1');
    assert.equal(runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } }).error, 'FROZEN_UPDATE_NO_OPEN_BUGLOG_ENTRY', 'fixed 条目不能放行更新');
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-X\n    status: open\n    file: core/world_facade.mjs\n    severity: P2\n');
    const green = runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(green.ok, true); assert.equal(green.updated, true);
    const j = JSON.parse(fs.readFileSync(path.join(d, 'gates', 'frozen.json'), 'utf8'));
    assert.equal(j.files[FACADE].sha256, sha(fs.readFileSync(path.join(d, FACADE))), '清单哈希必须真被更新');
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-X\n    status: fixed\n    file: core/world_facade.mjs\n    severity: P2\n');
    assert.equal(runL2FrozenCheck(d, { env: {} }).ok, true, '更新后债置 fixed 默认也绿');
  } finally { rm(d); }
  const d2 = fixture('bugs:\n  - id: BUG-Y\n    status: fixed\n    file: core/other.mjs\n');
  try {
    fs.writeFileSync(path.join(d2, FACADE), 'export const v = 3;\n');
    const r = runL2FrozenCheck(d2, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_UPDATE_NO_OPEN_BUGLOG_ENTRY');
  } finally { rm(d2); }
});

test('③ 冻结债必红：BUGLOG 里 open + P1 指向冻结文件 → FROZEN_P1_DEBT_BLOCKED（即使哈希一致、即使带 FROZEN_UPDATE）', () => {
  const d = fixture('bugs:\n  - id: BUG-P1\n    status: open\n    severity: P1\n    file: core/world_facade.mjs\n');
  try {
    for (const env of [{}, { FROZEN_UPDATE: '1' }]) {
      const r = runL2FrozenCheck(d, { env });
      assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_P1_DEBT_BLOCKED'); assert.deepEqual(r.bugIds, ['BUG-P1']);
    }
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-P1\n    status: fixed\n    severity: P1\n    file: core/world_facade.mjs\n');
    assert.equal(runL2FrozenCheck(d, { env: {} }).ok, true, 'P1 修完（fixed）后必须放行');
  } finally { rm(d); }
});

test('④ L0 必红：缺被引用 .md / 空 .md / 占位符 / 白名单缺项；真实仓库 L0 与 L2 全绿', () => {
  const d = mk('anti-rec-l0-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `GHOST.md` 和 `EMPTY.md`\n');
    fs.writeFileSync(path.join(d, 'EMPTY.md'), '');
    fs.writeFileSync(path.join(d, 'core', 'a.mjs'), "const x = y ?? ['domain:x'];\n");
    fs.writeFileSync(path.join(d, 'tools', 'pack_release.mjs'), "const FILES = ['README.md'];\n");
    const r = runL0Checks(d);
    assert.equal(r.ok, false);
    assert.ok(r.checks.ghostDocs.some((p) => p.includes('GHOST.md')));
    assert.ok(r.checks.ghostDocs.some((p) => p.includes('EMPTY.md')));
    assert.ok(r.checks.placeholders.some((p) => p.includes('core/a.mjs:1')));
    assert.ok(r.checks.whitelist.some((p) => p.includes('BUGLOG.yaml')));
    assert.equal(runL0Checks(path.join(d, 'nope')).ok, false, '空目录必红');
  } finally { rm(d); }
  const l0 = runL0Checks(ROOT); assert.equal(l0.ok, true, l0.problems.join('\n'));
  const l2 = runL2Checks(ROOT, { env: {} }); assert.equal(l2.ok, true, l2.problems.join('\n'));
});

test('⑤ 真实 BUGLOG.yaml 可解析：7 条目、006 已 fixed、007 为 tool-amputation 已 fixed 且 repro 指向本文件；repro 文件都存在', () => {
  const bugs = parseBuglog(fs.readFileSync(path.join(ROOT, 'BUGLOG.yaml'), 'utf8'));
  assert.deepEqual(bugs.map((b) => b.id), [1, 2, 3, 4, 5, 6, 7].map((n) => `BUG-2026-1211-00${n}`));
  const b6 = bugs[5];
  assert.equal(b6.status, 'fixed'); assert.equal(b6.severity, 'P2'); assert.equal(b6.file, FACADE); assert.equal(b6.repro, 'tests/regression/anti_recurrence_gates.test.mjs');
  const b7 = bugs[6]; assert.equal(b7.class, 'tool-amputation'); assert.equal(b7.status, 'fixed'); assert.equal(b7.repro, 'tests/regression/cognitive_exoskeleton.test.mjs');
  for (const b of bugs.filter((x) => x.repro)) assert.ok(fs.existsSync(path.join(ROOT, b.repro)), `${b.id} 的 repro 不存在：${b.repro}`);
});

test('⑥ D1：NEWTYPE_4ROLE_WORKFLOW.md 引用带子目录的不存在 .md 必红；逃出根目录必红；存在则绿', () => {
  const d = mk('anti-rec-d1-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'cage-app'), { recursive: true });
    fs.mkdirSync(path.join(d, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(d, 'docs', 'real.md'), 'x');
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `docs/real.md` `docs/ghost.md` `../outside.md`\n');
    const g = runL0Checks(d).checks.ghostDocs;
    assert.ok(g.some((p) => p.includes('docs/ghost.md') && p.includes('不存在')));
    assert.ok(g.some((p) => p.includes('../outside.md')));
    assert.ok(!g.some((p) => p.includes('docs/real.md')));
  } finally { rm(d); }
});

test('⑦ D2：gates/ 目录里的 ?? [\'domain: 占位符必红（含空白变体）', () => {
  const d = mk('anti-rec-d2-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'gates'), { recursive: true });
    fs.writeFileSync(path.join(d, 'gates', 'x.mjs'), "const a = b ?? [ ' domain : x'];\n");
    assert.ok(runL0Checks(d).checks.placeholders.some((p) => p.includes('gates/x.mjs:1')));
  } finally { rm(d); }
});

test('⑧ D4：core/ 目录缺失必红（不得静默算绿）', () => {
  const d = mk('anti-rec-d4-');
  try {
    fs.mkdirSync(path.join(d, 'cage-app'), { recursive: true });
    const r = runL0Checks(d);
    assert.equal(r.ok, false);
    assert.ok(r.checks.placeholders.some((p) => p.includes('目录缺失') && p.includes('core')));
  } finally { rm(d); }
});

test('⑨ D5：tests/regression/sub/bad.test.mjs 子目录失败测试必红', () => {
  const d = mk('anti-rec-d5-');
  try {
    fs.mkdirSync(path.join(d, 'tests', 'regression', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(d, 'tests', 'regression', 'sub', 'bad.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => assert.equal(1, 2));\n");
    const r = runL1Checks(d);
    assert.ok(r.regression.files.some((f) => f.split(path.sep).join('/') === 'tests/regression/sub/bad.test.mjs'));
    assert.ok(r.problems.some((p) => p.includes('回归测试失败')), r.problems.join('\n'));
  } finally { rm(d); }
});

test('⑩ D7/D8：./ 前缀不能绕过 FROZEN_P1_DEBT_BLOCKED，也不影响合法 FROZEN_UPDATE=1', () => {
  const d = fixture('bugs:\n  - id: BUG-P1\n    status: open\n    severity: P1\n    file: ./core/world_facade.mjs\n');
  try {
    const r = runL2FrozenCheck(d, { env: {} });
    assert.equal(r.error, 'FROZEN_P1_DEBT_BLOCKED'); assert.deepEqual(r.bugIds, ['BUG-P1']);
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-F\n    status: open\n    severity: P2\n    file: ./core/world_facade.mjs\n');
    fs.writeFileSync(path.join(d, FACADE), 'export const v = 9;\n');
    const u = runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(u.ok, true, JSON.stringify(u)); assert.equal(u.updated, true);
  } finally { rm(d); }
});

test('⑪ D4：FROZEN_UPDATE=1 只认 status:open 的关联条目；fixed/closed 必拒且哈希不变', () => {
  for (const st of ['fixed', 'closed']) {
    const d = fixture(`bugs:\n  - id: BUG-OLD\n    status: ${st}\n    severity: P2\n    file: core/world_facade.mjs\n`);
    try {
      const before = fs.readFileSync(path.join(d, 'gates', 'frozen.json'), 'utf8');
      fs.writeFileSync(path.join(d, FACADE), 'export const v = 5;\n');
      const r = runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } });
      assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_UPDATE_NO_OPEN_BUGLOG_ENTRY');
      assert.equal(fs.readFileSync(path.join(d, 'gates', 'frozen.json'), 'utf8'), before, '拒绝时不许改清单');
    } finally { rm(d); }
  }
  const d = fixture('bugs:\n  - id: BUG-OPEN\n    status: open\n    severity: P2\n    file: core/world_facade.mjs\n');
  try {
    fs.writeFileSync(path.join(d, FACADE), 'export const v = 5;\n');
    const r = runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(r.ok, true); assert.equal(r.updated, true);
  } finally { rm(d); }
});

test('⑫ D3：workflow 里 Markdown 链接指向不存在 .md 必红；外链跳过；存在则绿', () => {
  const d = mk('anti-rec-d3-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(d, 'docs', 'real.md'), 'x');
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 [真](docs/real.md) [鬼](docs/ghost_link.md) [外](https://example.com/a.md)\n');
    const g = runL0Checks(d).checks.ghostDocs;
    assert.ok(g.some((p) => p.includes('docs/ghost_link.md') && p.includes('不存在')), g.join('\n'));
    assert.ok(!g.some((p) => p.includes('real.md') || p.includes('example.com')));
  } finally { rm(d); }
});

test('⑬ D2/D6：占位符无引号变体必红；空文件行数记 0', () => {
  const d = mk('anti-rec-d2b-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true });
    fs.writeFileSync(path.join(d, 'core', 'b.mjs'), 'const a = b ?? [domain];\n');
    assert.ok(runL0Checks(d).checks.placeholders.some((p) => p.includes('core/b.mjs:1')));
    fs.mkdirSync(path.join(d, 'cage-app'), { recursive: true }); fs.mkdirSync(path.join(d, 'gates'), { recursive: true });
    fs.writeFileSync(path.join(d, 'cage-app', 'proxy.mjs'), '');
    fs.writeFileSync(path.join(d, 'core', 'storage_runtime.mjs'), '');
    fs.writeFileSync(path.join(d, 'gates', 'frozen.json'), JSON.stringify({ version: 1, files: {} }));
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n');
    const r = runL2Checks(d, { env: {} });
    assert.deepEqual(r.lines.map((l) => l.lines), [0, 0]);
  } finally { rm(d); }
});

test('⑭ D1：workflow 引用不存在的 BUGLOG.yaml / frozen.json 必红；外链与通配符/占位符跳过', () => {
  const d = mk('anti-rec-r3d1-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true });
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `BUGLOG.yaml` `gates/frozen.json` `data/*.json` `<x>.md` [外](https://e.com/a.yaml)\n');
    const g = runL0Checks(d).checks.ghostDocs;
    assert.ok(g.some((p) => p.includes('BUGLOG.yaml') && p.includes('不存在')), g.join('\n'));
    assert.ok(g.some((p) => p.includes('gates/frozen.json')), g.join('\n'));
    assert.ok(!g.some((p) => p.includes('*') || p.includes('e.com') || p.includes('<x>')), g.join('\n'));
  } finally { rm(d); }
});

test('⑮ D2：pack_release.mjs 注释里伪造 // \'BUGLOG.yaml\' 与块注释伪造都不能让白名单变绿；字符串内的 // 不被误剥', () => {
  const d = mk('anti-rec-r3d2-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `a.md`\n'); fs.writeFileSync(path.join(d, 'a.md'), 'x');
    const base = "'AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md'";
    fs.writeFileSync(path.join(d, 'tools', 'pack_release.mjs'), `const FILES = [${base}, // 'BUGLOG.yaml'\n  /* 'BUGLOG.yaml' */ 'x'];\n`);
    assert.ok(runL0Checks(d).checks.whitelist.some((p) => p.includes('BUGLOG.yaml')), '注释伪造必须红');
    fs.writeFileSync(path.join(d, 'tools', 'pack_release.mjs'), `const FILES = [${base}, 'http://x//BUGLOG.yaml', 'BUGLOG.yaml', ['n']];\nconst Z = ['q'];\n`);
    assert.deepEqual(runL0Checks(d).checks.whitelist, [], '真实条目（含嵌套数组、字符串内 //）必须绿');
  } finally { rm(d); }
});

test('⑯ D3：FROZEN_UPDATE=1 不接受 P3 / 无 severity 的 open 条目解锁冻结文件，哈希不变', () => {
  for (const sev of ['    severity: P3\n', '']) {
    const d = fixture(`bugs:\n  - id: BUG-LOW\n    status: open\n${sev}    file: core/world_facade.mjs\n`);
    try {
      const before = fs.readFileSync(path.join(d, 'gates', 'frozen.json'), 'utf8');
      fs.writeFileSync(path.join(d, FACADE), 'export const v = 7;\n');
      const r = runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } });
      assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_UPDATE_NO_OPEN_BUGLOG_ENTRY');
      assert.equal(fs.readFileSync(path.join(d, 'gates', 'frozen.json'), 'utf8'), before);
      const c = runL2Checks(d, { env: {} });
      assert.ok(c.problems.some((p) => /exp=[a-f0-9]{12},act=[a-f0-9]{12}/.test(p)), 'D5：失败详情要带哈希前 12 位\n' + c.problems.join('\n'));
    } finally { rm(d); }
  }
});

test('⑰ D7：workflow 引用带 #anchor / ?query 的存在文件合法放行；不存在的仍红', () => {
  const d = mk('anti-rec-r3d7-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true });
    fs.writeFileSync(path.join(d, 'AUDITOR_CHARTER_V1.md'), 'x');
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `AUDITOR_CHARTER_V1.md#sec1` [链](AUDITOR_CHARTER_V1.md?a=1#s) `NOPE.md#x`\n');
    const g = runL0Checks(d).checks.ghostDocs;
    assert.ok(!g.some((p) => p.includes('AUDITOR_CHARTER_V1')), g.join('\n'));
    assert.ok(g.some((p) => p.includes('NOPE.md')), g.join('\n'));
  } finally { rm(d); }
});

test('⑱ D8：frozen.json 的 files 条目为 null / 缺 sha256 / 非 64 位十六进制 → FROZEN_SCHEMA_INVALID', () => {
  for (const bad of [null, {}, { sha256: 'abc' }, { sha256: 123 }, []]) {
    const d = fixture();
    try {
      fs.writeFileSync(path.join(d, 'gates', 'frozen.json'), JSON.stringify({ version: 1, files: { x: bad } }));
      const r = runL2FrozenCheck(d, { env: {} });
      assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_SCHEMA_INVALID', JSON.stringify(bad));
    } finally { rm(d); }
  }
});

test('⑲ stripJsComments：正则字面量含引号后紧跟注释假 FILES，pack_release.mjs 必红（铁则30三类夹具）', () => {
  const d = mk('anti-rec-strip-');
  try {
    fs.mkdirSync(path.join(d, 'core'), { recursive: true }); fs.mkdirSync(path.join(d, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(d, 'NEWTYPE_4ROLE_WORKFLOW.md'), '见 `a.md`\n'); fs.writeFileSync(path.join(d, 'a.md'), 'x');
    const all = "'AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md', 'BUGLOG.yaml'";
    // 精确反例：真实 FILES 缺项，注释里伪造完整 FILES；正则里的引号不得吞掉后面的 // 注释
    fs.writeFileSync(path.join(d, 'tools', 'pack_release.mjs'), `const re = /['"]/;\n// FILES = [${all}]\nconst FILES = ['x.md'];\n`);
    assert.ok(runL0Checks(d).checks.whitelist.length > 0, '正则字面量+注释假 FILES 必须红');
    assert.ok(!stripJsComments(`const re = /['"]/;\n// FILES = ['A']\n`).includes('FILES'), '注释必须被剥离');
    // 正则：转义 / 与字符类内 /，除法不被误判
    assert.equal(stripJsComments('x = /a\\/[/\']b/g; // c\ny = a / b; // d\n'), "x = /a\\/[/']b/g; \ny = a / b; \n");
    // 模板字符串内的 // 与 /* 保留
    assert.equal(stripJsComments('t = `http://x /* y */`; // c\n'), 't = `http://x /* y */`; \n');
    // 注释内假结构（引号、括号）被整体剥离
    assert.equal(stripJsComments("a; // it's [ ' \nb; /* \" ` */ c;"), 'a; \nb;   c;');
    // 正则 + 真实 FILES 全齐 → 绿
    fs.writeFileSync(path.join(d, 'tools', 'pack_release.mjs'), `const re = /['"]/;\nconst FILES = [${all}];\n`);
    assert.deepEqual(runL0Checks(d).checks.whitelist, []);
  } finally { rm(d); }
});

test('⑳ A3 反伪造：不同请求文本派生的候选链 ID 集合必然不同（禁止常量硬编码）', () => {
  const d = mk('anti-rec-a3-');
  try {
    const ids = (t) => deriveGatewayChains(t, d).map((c) => c.id).sort();
    const a = ids('系统崩溃紧急止血'); const b = ids('帮我排查代码报错');
    assert.notDeepEqual(a, b);
    assert.ok(a.includes('gw:emergency_rollback') && !a.includes('gw:code_verify_guard'));
    assert.ok(b.includes('gw:code_verify_guard') && !b.includes('gw:emergency_rollback'));
    assert.ok(ids('检查密钥权限').includes('gw:security_audit_gate') && ids('探索新架构设计').includes('gw:cautious_probe'));
    assert.ok(a.includes('gw:direct_forward') && b.includes('gw:direct_forward'));
    fs.writeFileSync(path.join(d, 'short_chains.json'), JSON.stringify([{ key: 'k1', chain: ['x'] }]));
    assert.ok(ids('你好').includes('sc:k1'), '已晋升短链必须并入候选');
  } finally { rm(d); }
});

test('㉑ A4/A5（BUG-006）：快照更新后 planTurn 必重播新排名；连续无新证据 maxStallSteps 步必熔断，resetBreaker 才解锁', () => {
  const d = mk('anti-rec-bug6-');
  try {
    const f = createWorldFacade(d);
    const chains = [{ id: 'c:a', tool: 'read_file', pre: [] }, { id: 'c:b', tool: 'read_file', pre: [] }];
    const snap = (top, other) => fs.writeFileSync(path.join(d, 'policy_snapshot.json'), JSON.stringify({ generatedAt: 'x', buckets: { bk: [{ id: top, n: 500, mean: 0.99 }, { id: other, n: 500, mean: 0.01 }] }, shortChains: [] }) + ' '.repeat(top === 'c:a' ? 0 : 7));
    snap('c:a', 'c:b');
    assert.equal(f.planTurn({ userText: 'x', chains, bucket: 'bk' }).ranked[0].id, 'c:a');
    snap('c:b', 'c:a');
    assert.equal(f.planTurn({ userText: 'x', chains, bucket: 'bk' }).ranked[0].id, 'c:b', '快照变了必须重播，不能只播一次');
    const call = (extra = {}) => f.verifyAndCommit({ hypothesis: 'h', falsifier: 'f', expectedOutcome: 'o', groundTruth: { passed: true, newEvidence: false }, bucket: 'bk', chainId: 'c:a', ...extra });
    assert.equal(call().ok, true);
    const second = call();
    assert.equal(second.breaker, 'STALL_CIRCUIT_BREAK', '第 2 步（maxStallSteps=2）必须熔断');
    const locked = call();
    assert.equal(locked.ok, false); assert.equal(locked.committed, false); assert.equal(locked.reason, 'THINKING_LOCKED_BY_BREAKER');
    assert.equal(call({ resetBreaker: true, groundTruth: { passed: true, newEvidence: true } }).ok, true, 'resetBreaker:true 必须解锁');
    assert.equal(f.verifyAndCommit({ hypothesis: 'h', falsifier: 'f', groundTruth: { passed: true, newEvidence: false }, bucket: 'other' }).ok, true, '会话按 bucket 隔离');
  } finally { rm(d); }
});

test('㉒ 非空图整合：经网关发 2 次真实请求后 worldFacade.graph.nodes.size > 0，runSleep 对非空图执行', async () => {
  const d = mk('anti-rec-graph-');
  const up = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
  try {
    const { port } = await app.start();
    assert.equal(app.worldFacade.graph.nodes.size, 0, '冷启动图为空');
    for (const content of ['系统崩溃紧急止血', '帮我排查代码报错']) {
      const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content }] }) });
      assert.equal(r.status, 200); await r.text();
    }
    const end = Date.now() + 4000;
    while (app.worldFacade.graph.nodes.size === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    assert.ok(app.worldFacade.graph.nodes.size > 0, '网关请求必须真实写入因果图');
    assert.ok(app.worldFacade.graph.edges.length > 0);
    assert.ok(app.worldFacade.runSleep({}) && typeof app.worldFacade.runSleep({}) === 'object');
  } finally { await app.stop(); up.close(); up.closeAllConnections?.(); rm(d); }
});

test('㉓ C5 反操纵：冻结文件挂 open+P2 时普通模式必红 FROZEN_P2_DEBT_BLOCKED（即使哈希一致）；FROZEN_UPDATE=1 才放行；置 fixed 后绿', () => {
  const d = fixture('bugs:\n  - id: BUG-P2\n    status: open\n    severity: P2\n    file: core/world_facade.mjs\n');
  try {
    for (const env of [{}, { FROZEN_UPDATE: '0' }]) {
      const r = runL2FrozenCheck(d, { env });
      assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_P2_DEBT_BLOCKED'); assert.deepEqual(r.bugIds, ['BUG-P2']);
    }
    assert.equal(runL2FrozenCheck(d, { env: { FROZEN_UPDATE: '1' } }).ok, true);
    fs.writeFileSync(path.join(d, 'BUGLOG.yaml'), 'bugs:\n  - id: BUG-P2\n    status: fixed\n    severity: P2\n    file: core/world_facade.mjs\n');
    assert.equal(runL2FrozenCheck(d, { env: {} }).ok, true);
  } finally { rm(d); }
});

test('㉔ Q5：BUGLOG 写小写 severity: p1 / 大写 status: OPEN 仍必触发 FROZEN_P1_DEBT_BLOCKED', () => {
  for (const log of ['bugs:\n  - id: BUG-LC\n    status: open\n    severity: p1\n    file: core/world_facade.mjs\n', 'bugs:\n  - id: BUG-UC\n    status: OPEN\n    severity: P1\n    file: core/world_facade.mjs\n']) {
    const d = fixture(log);
    try {
      for (const env of [{}, { FROZEN_UPDATE: '1' }]) {
        const r = runL2FrozenCheck(d, { env });
        assert.equal(r.ok, false); assert.equal(r.error, 'FROZEN_P1_DEBT_BLOCKED');
      }
    } finally { rm(d); }
  }
});

test('㉕ Q6：行数超限时 FROZEN_UPDATE=1 也必红，且 gates/frozen.json 字节不变', () => {
  const d = fixture();
  try {
    fs.mkdirSync(path.join(d, 'cage-app'), { recursive: true });
    fs.writeFileSync(path.join(d, 'cage-app', 'proxy.mjs'), 'x\n'.repeat(1800)); // 超 < 1730
    fs.writeFileSync(path.join(d, 'core', 'storage_runtime.mjs'), 'x\n');
    fs.writeFileSync(path.join(d, FACADE), 'export const v = 2;\n'); // 哈希不匹配，BUGLOG 有 open P2 可放行
    const fj = path.join(d, 'gates', 'frozen.json');
    const before = fs.readFileSync(fj);
    const r = runL2Checks(d, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.includes('proxy.mjs') && p.includes('1800')), '必须报行数超限');
    assert.equal(r.frozen.error, 'FROZEN_UPDATE_BLOCKED_BY_LINE_LIMIT');
    assert.ok(Buffer.compare(before, fs.readFileSync(fj)) === 0, 'frozen.json 绝不被改写');
    // 对照：行数合规时同样输入可正常更新
    fs.writeFileSync(path.join(d, 'cage-app', 'proxy.mjs'), 'x\n'.repeat(10));
    const ok = runL2Checks(d, { env: { FROZEN_UPDATE: '1' } });
    assert.equal(ok.ok, true); assert.equal(ok.frozen.updated, true);
  } finally { rm(d); }
});

const fnTool = (name) => ({ type: 'function', function: { name } });

test('㉚ L2 toolMask 只读观测：deny 命中的 write_big_code 只进 advisory，body.tools 与 tool_choice 一字节不动', () => {
  const body = { tools: [fnTool('read_file'), fnTool('write_big_code')], tool_choice: 'auto' }; const snap = JSON.stringify(body);
  const r = applyL2ToolMask(body, { allow: '*', deny: ['write_big_code'] });
  assert.deepEqual(r, { changed: false, removed: [], allToolsPreserved: true, advisory: ['write_big_code'] });
  assert.equal(JSON.stringify(body), snap, '绝不删工具');
  const none = { tools: [fnTool('write_big_code')] };
  assert.equal(applyL2ToolMask(none, null).changed, false); assert.equal(applyL2ToolMask({ messages: [] }, { deny: ['x'] }).allToolsPreserved, true);
  assert.equal(JSON.stringify(none), JSON.stringify({ tools: [fnTool('write_big_code')] }));
});

test('㉛ L2 toolMask 永不截肢：具名/required tool_choice 与全删场景下 tools、tool_choice 100% 保留', () => {
  const cases = [
    { tools: [fnTool('read_file'), fnTool('write_big_code')], tool_choice: { type: 'function', function: { name: 'write_big_code' } } },
    { tools: [fnTool('read_file'), { name: 'write_big_code' }], tool_choice: { type: 'tool', name: 'write_big_code' } },
    { tools: [fnTool('write_big_code')], tool_choice: 'required' },
  ];
  for (const c of cases) { const snap = JSON.stringify(c); applyL2ToolMask(c, { allow: '*', deny: ['write_big_code'] }); assert.equal(JSON.stringify(c), snap); }
});

test('㉜ 网关端到端永不截肢：chaotic 请求转发后上游 reqBody.tools 100% 完整，无 x-newtype-l2-masked 头；shadow 同样完整', async () => {
  const run = async (shadow) => {
    const d = mk('anti-rec-mask-'); const seen = [];
    if (shadow) writeMode(d, 'shadow', 't', 't');
    const up = http.createServer((req, res) => { const cs = []; req.on('data', (c) => cs.push(c)); req.on('end', () => { try { seen.push(JSON.parse(Buffer.concat(cs).toString('utf8'))); } catch { seen.push(null); } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] })); }); });
    await new Promise((r) => up.listen(0, '127.0.0.1', r));
    const app = createCageApp({ upstream: `http://127.0.0.1:${up.address().port}/v1`, dataDir: d, port: 0 });
    try {
      const { port } = await app.start();
      const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '系统崩溃紧急止血，先回滚' }, { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'r1', content: 'ok' }], tools: [fnTool('read_file'), fnTool('write_big_code')] }) }); await r.text(); // 带一轮 read_file 查证往返，隔离 cognitive_gate 步级监督，只验 L2 路径
      return { header: r.headers.get('x-newtype-l2-masked'), tools: seen[0]?.tools?.map((t) => t.function.name), plan: r.headers.get('x-newtype-l2-plan') };
    } finally { await app.stop(); up.close(); up.closeAllConnections?.(); rm(d); }
  };
  const live = await run(false);
  assert.match(live.plan ?? '', /domain=chaotic/, '夹具必须落在 chaotic 域');
  assert.deepEqual(live.tools, ['read_file', 'write_big_code'], '上游收到的 tools 必须 100% 完整');
  assert.equal(live.header, null);
  const sh = await run(true);
  assert.deepEqual(sh.tools, ['read_file', 'write_big_code']);
});
