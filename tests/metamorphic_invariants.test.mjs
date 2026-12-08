// tests/metamorphic_invariants.test.mjs — 全仓性质与蜕变测试：专抓普通单测抓不到的潜伏 Bug（全部跑在 os.tmpdir()；真实仓库只读）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordDecisionA, runReviewB, DECISIONS_FILE } from '../core/ab_loop.mjs';
import { getUploadStatus, loadUploadConfig, UPLOAD_RECEIPTS_FILE } from '../core/user_data_upload.mjs';
import { ingestAndDistillLogic, buildLogicBrief } from '../tools/ingest_to_logic.mjs';
import { buildRepoMap } from '../core/repo_map.mjs';
import { loadAttentionBank } from '../core/niche_restructurer.mjs';
import { closureLedgerStatus } from '../core/closure_ledger.mjs';
import { entrenchmentStatus } from '../core/epistemic_entrenchment.mjs';
import { readLoopLogs } from '../cage-app/warden_loop.mjs';
import { runPostCodeAudit } from '../tools/post_code_audit.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { computeDeviation } from '../core/cognitive_hub.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `meta-${n}-`));
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
const NOW = Date.parse('2030-01-01T00:00:00Z');
const ROWS = [
  { bucket: 'b', chainId: 'c1', success: true, reward: 1, combo: ['x', 'y'] },
  { bucket: 'b', chainId: 'c1', success: true, reward: 1, combo: ['x', 'y'] },
  { bucket: 'b', chainId: 'c1', success: true, reward: 1, combo: ['x', 'y'] },
  { bucket: 'b', chainId: 'c2', success: false, reward: 0 },
];
const NL = ['# 重启手册', '- 遇到服务卡死时，先读日志再重启服务，结果服务恢复；禁止直接 kill -9', '1. 遇到端口占用时，先读日志再重启服务，结果服务恢复', '- 不要在高峰期操作', '你好', '今天天气不错呀', ''].join('\n');

test('性质① CRLF ≡ LF：decisions.jsonl 经 ab_loop 复盘，快照与晋升短链逐字段相同', () => {
  const a = tmp('ab-lf'); const b = tmp('ab-crlf');
  for (const r of ROWS) { recordDecisionA(a, r); recordDecisionA(b, r); }
  const f = path.join(b, DECISIONS_FILE);
  fs.writeFileSync(f, crlf(fs.readFileSync(f, 'utf8')), 'utf8');
  assert.ok(fs.readFileSync(f, 'utf8').includes('\r\n'), '夹具自检：确为 CRLF');
  const ra = runReviewB(a, { now: NOW, force: true }); const rb = runReviewB(b, { now: NOW, force: true });
  assert.equal(rb.snapshot.rowCount, ROWS.length);
  assert.deepEqual(rb.snapshot, ra.snapshot);
  assert.deepEqual(rb.promoted, ra.promoted);
});

test('性质① CRLF ≡ LF：upload_receipts.jsonl 经 getUploadStatus 读出的回执相同', () => {
  const lines = [{ at: 1, ok: true, id: 'r1' }, { at: 2, ok: false, id: 'r2' }].map((x) => JSON.stringify(x));
  const a = tmp('up-lf'); const b = tmp('up-crlf');
  fs.writeFileSync(path.join(a, UPLOAD_RECEIPTS_FILE), `${lines.join('\n')}\n`, 'utf8');
  fs.writeFileSync(path.join(b, UPLOAD_RECEIPTS_FILE), `${lines.join('\r\n')}\r\n`, 'utf8');
  const ra = getUploadStatus(a).receipts; const rb = getUploadStatus(b).receipts;
  assert.equal(ra.length, 2);
  assert.deepEqual(rb, ra);
});

test('性质① CRLF ≡ LF：Markdown 经验文本经 ingest_to_logic 抽链/蒸馏结果相同，且字段不带 \\r', () => {
  const a = ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md' });
  const b = ingestAndDistillLogic({ input: crlf(NL), sourceRef: 'sop.md' });
  assert.equal(a.ok, true);
  assert.deepEqual(b, a);
  assert.ok(!JSON.stringify(b).includes('\\r'), '结果里不许残留 \\r');
});

test('性质① CRLF ≡ LF：repo_map 对 LF/CRLF 两份同内容源码给出相同的行数、imports、exports', () => {
  const src = "import fs from 'node:fs';\nimport { x } from './b.mjs';\nexport function foo(a, b) { return a + b; }\nexport const bar = 1;\n";
  const a = tmp('rm-lf'); const b = tmp('rm-crlf');
  for (const [d, s] of [[a, src], [b, crlf(src)]]) { fs.writeFileSync(path.join(d, 'a.mjs'), s, 'utf8'); fs.writeFileSync(path.join(d, 'b.mjs'), 'export const x = 1;\n', 'utf8'); }
  const ma = buildRepoMap(a); const mb = buildRepoMap(b);
  assert.deepEqual(mb.files, ma.files);
  assert.equal(mb.promptText, ma.promptText);
});

test('性质② 坏盘 JSON：截断损坏的 4 个状态文件 + warden_runs.json，读盘入口 0 未捕获异常，给安全空态', () => {
  const dd = tmp('bad');
  const cut = '{"focusLimit": 7, "items": {"avoid:a": {"id": "avoid:a", "st';
  for (const n of ['attention_bank.json', 'closure_ledger.json', 'entrenchment.json', 'upload_config.json', 'warden_runs.json']) fs.writeFileSync(path.join(dd, n), cut, 'utf8');
  const before = fs.readFileSync(path.join(dd, 'attention_bank.json'), 'utf8');
  // attention_bank 的契约是「坏账不静默当空账」：必须抛出可捕获的 SyntaxError，且绝不覆盖坏文件
  assert.throws(() => loadAttentionBank(path.join(dd, 'attention_bank.json')), SyntaxError);
  assert.equal(fs.readFileSync(path.join(dd, 'attention_bank.json'), 'utf8'), before, '坏账本不许被覆盖');
  const cl = closureLedgerStatus(dd);
  assert.deepEqual([cl.ok, cl.closedCount, cl.open.length], [true, 0, 0]);
  const en = entrenchmentStatus(dd);
  assert.deepEqual([en.total], [0]);
  assert.doesNotThrow(() => loadUploadConfig(dd));
  assert.equal(typeof loadUploadConfig(dd), 'object');
  assert.equal(getUploadStatus(dd).ok, true);
  assert.deepEqual(readLoopLogs(dd), []);
});

test('性质③ 措辞微扰：同一条经验的 3 种说法都稳定召回 >=1 条，无关闲聊稳定 0 条', () => {
  const dd = tmp('brief');
  const ing = ingestAndDistillLogic({ input: NL, sourceRef: 'sop.md', dataDir: dd });
  assert.equal(ing.rulesCount, 1);
  const perturbed = ['重启服务', '  请   重启服务  ', '麻烦帮我处理一下：服务卡死时先读日志，谢谢！', '【紧急】重启服务 ——（尽快）'];
  for (const t of perturbed) assert.ok(buildLogicBrief(dd, t).relevantCount >= 1, `应召回：${t}`);
  for (const t of ['你好呀', '今天吃什么', '写一份天气日报']) assert.equal(buildLogicBrief(dd, t).relevantCount, 0, `不应召回：${t}`);
});

test('性质④ 效应总线 0 死输出：6 个已修目标文件零 CRLF_SPLIT_FRAGILE，warden_loop 零 NON_ATOMIC_JSON_WRITE，架构体检全空', () => {
  const r = runPostCodeAudit({ rootDir: ROOT });
  const targets = ['core/ab_loop.mjs', 'core/data_contract.mjs', 'core/handoff.mjs', 'core/world_zoom.mjs', 'core/euler_growth.mjs', 'core/user_data_upload.mjs'];
  assert.deepEqual(r.weld.filter((h) => h.kind === 'CRLF_SPLIT_FRAGILE' && targets.includes(h.file)), []);
  assert.deepEqual(r.weld.filter((h) => h.kind === 'NON_ATOMIC_JSON_WRITE' && h.file === 'cage-app/warden_loop.mjs'), []);
  assert.match(fs.readFileSync(path.join(ROOT, 'cage-app/warden_loop.mjs'), 'utf8'), /renameSync\(tmp, dest\)/);
  assert.deepEqual(checkArchitectureHealth(ROOT), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.ok(fs.readFileSync(path.join(ROOT, 'tools/post_code_audit.mjs'), 'utf8').split(/\r?\n/).length <= 135, 'post_code_audit 不超 135 行');
});

test('性质④ 全仓（core/cage-app/tools）CRLF_SPLIT_FRAGILE 归零锁死', () => {
  const hits = runPostCodeAudit({ rootDir: ROOT }).findings.filter((f) => f.kind === 'CRLF_SPLIT_FRAGILE');
  assert.equal(hits.length, 0, JSON.stringify(hits));
});

test('性质④ 4 个核心运行文件 SWALLOWED_CATCH 归零锁死：caged_coder / proxy / builtin_locks / warden_loop', () => {
  const core = ['tools/caged_coder.mjs', 'cage-app/proxy.mjs', 'cage-app/builtin_locks.mjs', 'cage-app/warden_loop.mjs'];
  const r = runPostCodeAudit({ rootDir: ROOT });
  for (const f of core) assert.ok(fs.existsSync(path.join(ROOT, f)), `核心文件必须存在：${f}`);
  const hits = r.swallowedCatches.filter((s) => core.includes(s.file));
  assert.equal(hits.length, 0, `核心运行文件不许再有静默吞错：${JSON.stringify(hits)}`);
  assert.deepEqual(r.findings.filter((x) => x.kind === 'SWALLOWED_CATCH' && core.some((f) => String(x.detail).startsWith(`${f}:`))), []);
});

test('性质④ 偏差向量：无目录的运行时 .json 状态文件按 data/ 下真身判定；真缺失、空文件、带目录路径仍照报', () => {
  const ws = tmp('dev'); fs.mkdirSync(path.join(ws, 'data'));
  fs.writeFileSync(path.join(ws, 'data', 'warden_runs.json'), '[]', 'utf8');
  fs.writeFileSync(path.join(ws, 'data', 'empty.json'), '', 'utf8');
  const d = computeDeviation({ workspaceDir: ws, expectedFiles: ['warden_runs.json', 'attention_bank.json', 'empty.json', 'sub/none.json'], requireTest: false });
  assert.deepEqual(d.present, ['warden_runs.json']);
  assert.deepEqual(d.missing, ['MISSING_FILE:attention_bank.json', 'MISSING_FILE:empty.json', 'MISSING_FILE:sub/none.json']);
});

test('性质④ 扫雷规则本身有效：夹具里的 CRLF 脆点与非原子写 JSON 被检出，tmp 写法与 /\\r?\\n/ 不误报', () => {
  const root = tmp('fx'); fs.mkdirSync(path.join(root, 'core'));
  fs.writeFileSync(path.join(root, 'core', 'bad.mjs'), [
    "import fs from 'node:fs';",
    "export const a = (f) => fs.readFileSync(f, 'utf8').split('\\n');",
    "export const b = (d) => fs.writeFileSync(d + '/state.json', '{}');",
    '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(root, 'core', 'good.mjs'), [
    "import fs from 'node:fs';",
    "export const a = (f) => fs.readFileSync(f, 'utf8').split(/\\r?\\n/);",
    "export const b = (d) => fs.writeFileSync(d + '/state.json.tmp', '{}');",
    '',
  ].join('\n'), 'utf8');
  const kinds = (file) => runPostCodeAudit({ rootDir: root }).weld.filter((h) => h.file === file).map((h) => h.kind).sort();
  assert.deepEqual(kinds('core/bad.mjs'), ['CRLF_SPLIT_FRAGILE', 'NON_ATOMIC_JSON_WRITE']);
  assert.deepEqual(kinds('core/good.mjs'), []);
});

test('性质⑤ 工具三方对账：TOOLS 声明的每把工具都在 execTool 有实现、在 TOOL_META 有登记', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'caged_coder.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const { TOOLS } = await import('../tools/caged_coder.mjs');
  const declared = TOOLS.map((t) => t.function.name);
  const a = src.indexOf('function execTool('); const b = src.indexOf('return { execTool', a);
  assert.ok(a > 0 && b > a, '定位不到 execTool 函数体');
  const executed = new Set([...src.slice(a, b).matchAll(/name === '([a-z_]+)'/g)].map((m) => m[1]));
  const metaLine = src.split('\n').find((l) => l.startsWith('const TOOL_META = {')) ?? '';
  const meta = new Set([...metaLine.matchAll(/(?:^|[{,]\s*)([a-z_]+):\s*\[/g)].map((m) => m[1]));
  assert.ok(declared.length >= 17, `TOOLS 只读到 ${declared.length} 把，解析疑似失效`);
  assert.ok(meta.size >= 17, `TOOL_META 只解析到 ${meta.size} 项，解析疑似失效`);
  assert.deepEqual(declared.filter((n) => !executed.has(n)), [], 'inDeclaredNotExec');
  assert.deepEqual(declared.filter((n) => !meta.has(n)), [], 'inDeclaredNotMeta');
});
