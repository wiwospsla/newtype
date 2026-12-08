// tests/engineering_debt_hardening.test.mjs — 四笔工程债回归：① 核心状态原子写 ② SQLite FTS5 接进检索热路径 ③ 泡桥结构化 code
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryExperienceTree, writeBackgroundAutoReport } from '../cage-app/exp_tree.mjs';
import { migrateJsonToSqlite } from '../core/sqlite_store.mjs';
import { checkBridge } from '../cage-app/pao_bridge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_STATE_MODULES = ['core/adaptive_cage.mjs', 'core/engine.mjs', 'core/forced_learning.mjs', 'core/guard.mjs', 'core/memory.mjs', 'cage-app/model_whitelist.mjs', 'tools/self_evolving_loop.mjs'];
const mkTmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'debt_hardening_')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('债① 7 个核心状态模块：有 renameSync，且每个 writeFileSync 的目标都是 tmp（无裸覆盖写）', () => {
  for (const rel of CORE_STATE_MODULES) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/);
    assert.ok(lines.some((l) => /fs\.renameSync\(/.test(l)), `${rel} 必须用 renameSync 原子替换`);
    const writes = [];
    for (const l of lines) for (const m of l.matchAll(/fs\.writeFileSync\(\s*([^,]+),/g)) writes.push(m[1].trim());
    assert.ok(writes.length > 0, `${rel} 应至少有一处落盘`);
    for (const target of writes) assert.match(target, /^m?tmp$/, `${rel} 出现裸覆盖写 writeFileSync(${target}, ...)`);
    assert.ok(lines.some((l) => /process\.pid\}\.\$\{Date\.now\(\)\}\.tmp/.test(l)), `${rel} tmp 名必须带 pid + 时间戳`);
  }
  assert.ok(fs.readFileSync(path.join(ROOT, 'tools/self_evolving_loop.mjs'), 'utf8').split(/\r?\n/).length <= 166, 'self_evolving_loop.mjs 必须保持 <= 165 行');
});

test('债① latest_report.md 原子写：写完存在，目录里不留 .tmp 残渣', (t) => {
  const dataDir = path.join(mkTmp(t), 'data');
  const r = writeBackgroundAutoReport(dataDir);
  assert.equal(r.ok, true, r.error);
  assert.match(fs.readFileSync(path.join(dataDir, 'latest_report.md'), 'utf8'), /后台持续自动巡检汇报/);
  assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp')), []);
});

function seedExperiences(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'experiences_data.json'), JSON.stringify([
    { id: 'EXP-001', scene: '部署前必须核对端口占用情况', trap: '直接启动服务导致端口冲突', howToSucceed: '先用 netstat 查端口再启动', verificationGrade: 'L1_LOCAL', ts: new Date().toISOString() },
    { id: 'EXP-002', scene: '合并代码前该怎么验证', trap: '只跑单测漏掉集成', howToSucceed: '合并前跑全量测试', verificationGrade: 'L1_LOCAL', ts: new Date().toISOString() },
  ], null, 2), 'utf8');
}

test('债② cage_store.sqlite 存在时检索热路径真实走 FTS5（via: sqlite_fts5）', (t) => {
  const dataDir = path.join(mkTmp(t), 'data');
  seedExperiences(dataDir);
  const mig = migrateJsonToSqlite(dataDir);
  assert.equal(mig.ok, true);
  assert.equal(mig.ftsReady, true);
  assert.ok(fs.existsSync(path.join(dataDir, 'cage_store.sqlite')));
  const hits = queryExperienceTree(dataDir, '端口占用', 5);
  assert.ok(hits.length >= 1, 'FTS5 路径必须有结果');
  const fts = hits.find((h) => h.via === 'sqlite_fts5');
  assert.ok(fts, `必须有命中标 via=sqlite_fts5，实际：${JSON.stringify(hits.map((h) => h.via))}`);
  assert.match(`${fts.situation}${fts.practice}${fts.trap}`, /端口/);
});

test('债② 没有 sqlite 或查询为空：无缝回落内存 JSON 检索，不偷偷建库、不带 via', (t) => {
  const dataDir = path.join(mkTmp(t), 'data');
  seedExperiences(dataDir);
  const hits = queryExperienceTree(dataDir, '端口占用', 5);
  assert.ok(hits.length >= 1, '纯 JSON 检索必须照旧命中');
  assert.ok(hits.every((h) => h.via === undefined), '没有 sqlite 时不许出现 via');
  assert.equal(fs.existsSync(path.join(dataDir, 'cage_store.sqlite')), false, '检索绝不偷偷建库');
  migrateJsonToSqlite(dataDir);
  const empty = queryExperienceTree(dataDir, '', 5); // 空查询沿用原口径（不过滤），但绝不走 FTS
  assert.ok(empty.length >= 1 && empty.every((h) => h.via === undefined), '空查询：保持原 JSON 行为，不带 via');
});

test('债③ pao_bridge.checkBridge：缺文件 / 越界 / 不存在 / 命中各自返回精确 code', (t) => {
  const root = mkTmp(t);
  fs.writeFileSync(path.join(root, 'real.txt'), 'hello 原文 world', 'utf8');
  const miss = checkBridge({ claim: 'c', evidenceFile: '', evidenceQuote: 'x', allowedRoot: root });
  assert.equal(miss.status, 'RED'); assert.equal(miss.code, 'PAO_MISSING_FILE');
  const esc = checkBridge({ claim: 'c', evidenceFile: '../outside_secret.txt', evidenceQuote: 'x', allowedRoot: root });
  assert.equal(esc.status, 'RED'); assert.equal(esc.code, 'PAO_PATH_ESCAPE');
  const nf = checkBridge({ claim: 'c', evidenceFile: 'nope.txt', evidenceQuote: 'x', allowedRoot: root });
  assert.equal(nf.status, 'RED'); assert.equal(nf.code, 'PAO_FILE_NOT_FOUND');
  const ok = checkBridge({ claim: 'c', evidenceFile: 'real.txt', evidenceQuote: '原文', allowedRoot: root });
  assert.equal(ok.status, 'GREEN'); assert.equal(ok.code, null);
  assert.equal(ok.truncated, false, '小文件读全了，truncated 必须是 false（size === bytesRead 不算截断）');
  assert.equal(ok.size, ok.bytesRead);
  // 根目录本身不存在（Windows 上找一个没挂载的盘符）：realTarget 向上爬到顶必须靠 up === cur 守卫终止，不能死循环
  const ghostRoot = process.platform === 'win32'
    ? `${[...'ZYXWVUTSRQP'].find((d) => !fs.existsSync(`${d}:\\`)) || 'Q'}:\\no_such_root`
    : '/__no_such_root__';
  const ghost = checkBridge({ claim: 'c', evidenceFile: 'a.txt', evidenceQuote: 'x', allowedRoot: ghostRoot });
  assert.equal(ghost.status, 'RED'); assert.equal(ghost.code, 'PAO_FILE_NOT_FOUND');
  assert.ok(fs.readFileSync(path.join(ROOT, 'cage-app/pao_bridge.mjs'), 'utf8').split(/\r?\n/).length <= 76, 'pao_bridge.mjs 必须保持 <= 75 行');
});
