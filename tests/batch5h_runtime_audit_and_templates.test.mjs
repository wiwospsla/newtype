// Batch 5H 反假绿硬验收：H-01/H-02 原生 inspector 命中审计（含夹具校准）、H-03 三模板真实子进程重启持久化、H-04 跨应用零串扰与撤销保护用户数据 SHA-256
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import inspector from 'node:inspector';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { run91CoresRuntimeAudit, summarizeCoverageForFile, staticExports } from '../tools/audit_91cores_runtime_hits.mjs';
import { createWishAmplifier, operateWishApp } from '../cage-app/wish_amplifier_engine.mjs';
import { routeTemplate } from '../cage-app/wish_ledger_store.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const post = (s, m, p) => new Promise((res, rej) => s.post(m, p, (e, r) => (e ? rej(e) : res(r))));

function fixtureRoot() {
  const root = tmpDir('audit-fixture-'); fs.mkdirSync(path.join(root, 'core'));
  fs.writeFileSync(path.join(root, 'core', 'only_loaded.mjs'), 'export function neverCalled() { return 1; }\nexport const alsoNever = () => 2;\n');
  fs.writeFileSync(path.join(root, 'core', 'counted.mjs'), 'export function fnA() { return 1; }\nexport function fnB() { return 2; }\nfor (let i = 0; i < 3; i += 1) fnA();\n');
  fs.writeFileSync(path.join(root, 'core', 'untouched.mjs'), 'export function z() { return 0; }\n');
  return root;
}

test('H-01 全量审计：三态合计 91、活跃>0、SHA 合法；仅 import 的夹具判 LOADED_ONLY', async () => {
  const out = path.join(tmpDir('audit-out-'), 'a.json');
  const r = await run91CoresRuntimeAudit({ rootDir: ROOT, outFile: out });
  assert.equal(r.exitCode, 0); assert.ok(r.scenarios.every((s) => s.ok), JSON.stringify(r.scenarios.filter((s) => !s.ok)));
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'tools', 'audit_91cores_runtime_hits.mjs'), 'utf8'), /\.\.\/core\//);
  const bad = await run91CoresRuntimeAudit({ rootDir: ROOT, skipDefaultScenario: true, extraScenario: async () => { throw new Error('boom'); } }); assert.equal(bad.exitCode, 1);
  assert.equal(r.totalCores, 91); assert.equal(r.activeCalledCount + r.loadedOnlyCount + r.zeroHitCount, 91);
  assert.ok(r.activeCalledCount > 0); assert.match(r.artifactSha256, /^[0-9a-f]{64}$/); assert.equal(r.perCore.length, 91);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).artifactSha256, r.artifactSha256);
  const root = fixtureRoot();
  const f = await run91CoresRuntimeAudit({ rootDir: root, skipDefaultScenario: true, extraScenario: async () => { await import(pathToFileURL(path.join(root, 'core', 'only_loaded.mjs')).href); await import(pathToFileURL(path.join(root, 'core', 'counted.mjs')).href); } });
  const by = Object.fromEntries(f.perCore.map((c) => [path.basename(c.file), c]));
  assert.equal(by['only_loaded.mjs'].status, 'LOADED_ONLY'); assert.equal(by['only_loaded.mjs'].exportCallCount, 0); assert.equal(by['only_loaded.mjs'].loaded, true);
  assert.equal(by['counted.mjs'].status, 'ACTIVE_CALLED'); assert.equal(by['untouched.mjs'].status, 'ZERO_HIT');
});

test('H-02 已知调用次数夹具：fnA 恰 3 次、fnB 恰 0 次（原生 inspector 实测）', async () => {
  const root = fixtureRoot(); const url = pathToFileURL(path.join(root, 'core', 'counted.mjs')).href;
  const s = new inspector.Session(); s.connect(); await post(s, 'Profiler.enable'); await post(s, 'Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await import(url); const { result } = await post(s, 'Profiler.takePreciseCoverage'); await post(s, 'Profiler.stopPreciseCoverage'); s.disconnect();
  const fns = result.find((x) => x.url === url).functions; const cnt = (n) => fns.find((x) => x.functionName === n).ranges[0].count;
  assert.equal(cnt('fnA'), 3); assert.equal(cnt('fnB'), 0);
  const sum = summarizeCoverageForFile(url, fns, staticExports(fs.readFileSync(path.join(root, 'core', 'counted.mjs'), 'utf8')));
  assert.equal(sum.exportCallCount, 3); assert.deepEqual(sum.calledFunctions.map((x) => x.name), ['fnA']); assert.equal(sum.calledFunctions[0].callCount, 3);
  assert.ok(!sum.calledFunctions.some((x) => x.name === 'fnB')); assert.equal(sum.status, 'ACTIVE_CALLED');
  const url2 = pathToFileURL(path.join(root, 'core', 'only_loaded.mjs')).href; const s2 = new inspector.Session(); s2.connect(); await post(s2, 'Profiler.enable'); await post(s2, 'Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await import(url2); const cov2 = (await post(s2, 'Profiler.takePreciseCoverage')).result; await post(s2, 'Profiler.stopPreciseCoverage'); s2.disconnect();
  const lo = summarizeCoverageForFile(url2, cov2.find((x) => x.url === url2).functions, staticExports(fs.readFileSync(path.join(root, 'core', 'only_loaded.mjs'), 'utf8')));
  assert.equal(lo.exportCallCount, 0); assert.equal(lo.status, 'LOADED_ONLY'); assert.equal(summarizeCoverageForFile('x', undefined, ['a']).status, 'ZERO_HIT');
  const f = await run91CoresRuntimeAudit({ rootDir: root, skipDefaultScenario: true, extraScenario: async () => { await import(`${url}?again`); } });
  const c = f.perCore.find((x) => x.file.endsWith('counted.mjs')); assert.ok(c); // 带 query 的二次加载是另一个 script url，不会误计到本文件
});

const RUNNER = `import { pathToFileURL } from 'node:url';
const store = await import(pathToFileURL(process.argv[2]).href); const [dir, ops] = [process.argv[3], JSON.parse(process.argv[4])]; const out = []; const ctx = {};
for (const o of ops) { const a = JSON.parse(JSON.stringify(o).replace(/"\\$(\\w+)"/g, (m, k) => JSON.stringify(ctx[k] ?? null))); const r = store.dataOp(dir, a); if (o.save) ctx[o.save] = r.card?.id ?? r.note?.id ?? r.added?.id; out.push(r); }
console.log(JSON.stringify(out));`;
const child = (runnerDir, dir, ops) => {
  const r = spawnSync(process.execPath, [path.join(runnerDir, 'runner.mjs'), path.join(ROOT, 'cage-app', 'wish_ledger_store.mjs'), dir, JSON.stringify(ops)], { encoding: 'utf8', cwd: runnerDir });
  assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout);
};
const wishDir = (dataDir, id) => path.join(dataDir, 'wishes', id);
function setup() {
  const dataDir = tmpDir('wish5h-'); const runnerDir = tmpDir('runner5h-'); fs.writeFileSync(path.join(runnerDir, 'runner.mjs'), RUNNER);
  const amp = createWishAmplifier({ dataDir, rootDir: ROOT }); const wishes = {};
  for (const [sent, tpl] of [['做个个人记账本', 'ledger'], ['做个个人待办任务看板', 'kanban'], ['做个本地学习笔记知识库', 'notes']]) { assert.equal(routeTemplate(sent), tpl); const r = amp.createWish({ wish: sent }); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300)); assert.equal(r.amplifiedSpec.appType, tpl); assert.equal(r.config.template, tpl); wishes[tpl] = r.wishId; }
  return { dataDir, runnerDir, amp, wishes };
}

test('H-03 三模板：自然语言路由 + 两个先后独立子进程（写入 → 重启读回）', () => {
  const { dataDir, runnerDir, wishes } = setup();
  const L = wishDir(dataDir, wishes.ledger); const K = wishDir(dataDir, wishes.kanban); const N = wishDir(dataDir, wishes.notes); const day = new Date().toISOString().slice(0, 10);
  const l1 = child(runnerDir, L, [{ op: 'add', entry: { amount: 30, merchant: '星巴克咖啡', date: day }, save: 'a' }, { op: 'add', entry: { amount: 50, merchant: '滴滴打车', date: day }, save: 'b' }, { op: 'delete', entryId: '$b' }]);
  assert.equal(l1[2].count, 1);
  const k1 = child(runnerDir, K, [{ op: 'createCard', title: '写周报', save: 'c' }, { op: 'createCard', title: '买菜' }, { op: 'editCard', cardId: '$c', title: '写月报' }, { op: 'moveCard', cardId: '$c', to: 'doing' }, { op: 'moveCard', cardId: '$c', to: 'done' }]);
  assert.deepEqual(k1[4].columns, { todo: 1, doing: 0, done: 1 });
  const n1 = child(runnerDir, N, [{ op: 'createNote', title: '量子力学', body: '薛定谔方程', save: 'n' }, { op: 'editNote', noteId: '$n', body: '薛定谔方程与波函数' }, { op: 'tagNote', noteId: '$n', tags: ['物理', '笔记'] }]);
  assert.deepEqual(n1[2].note.tags, ['物理', '笔记']);
  // 进程 2：全新进程从磁盘读回
  const l2 = child(runnerDir, L, [{ op: 'list' }])[0]; assert.equal(l2.count, 1); assert.equal(l2.monthTotal, 30); assert.equal(l2.byCategory['餐饮'], 30);
  const k2 = child(runnerDir, K, [{ op: 'list' }])[0]; assert.deepEqual(k2.columns, { todo: 1, doing: 0, done: 1 }); assert.equal(k2.cards.find((c) => c.column === 'done').title, '写月报');
  const n2 = child(runnerDir, N, [{ op: 'searchNotes', query: '波函数' }, { op: 'searchNotes', query: '物理' }, { op: 'searchNotes', query: '不存在的词' }]);
  assert.equal(n2[0].count, 1); assert.equal(n2[1].count, 1); assert.equal(n2[2].count, 0);
  assert.equal(operateWishApp(wishes.notes, { op: 'list' }, { dataDir }).count, 1); // 经引擎统一接口读回同一份磁盘数据
  assert.equal(operateWishApp('wnotexist1', { op: 'list' }, { dataDir }).ok, false);
});

test('H-04 跨应用零串扰 + 撤销只回滚配置、用户新增数据 SHA-256 不变', () => {
  const { dataDir, amp, wishes } = setup(); const P = (id, f) => path.join(wishDir(dataDir, id), f);
  const before = Object.fromEntries(Object.entries(wishes).map(([t, id]) => [t, sha(P(id, 'user_data.json'))]));
  amp.operateWishData(wishes.kanban, { op: 'createCard', title: '只属于看板' });
  assert.equal(sha(P(wishes.ledger, 'user_data.json')), before.ledger); assert.equal(sha(P(wishes.notes, 'user_data.json')), before.notes); assert.notEqual(sha(P(wishes.kanban, 'user_data.json')), before.kanban);
  assert.equal(amp.operateWishData(wishes.ledger, { op: 'createCard', title: 'x' }).ok, false); // 看板操作打不进账本
  const cfg0 = sha(P(wishes.kanban, 'app_config.json')); const rv = amp.reviseWish(wishes.kanban, { instruction: '字大一点' }); assert.equal(rv.ok, true); assert.notEqual(sha(P(wishes.kanban, 'app_config.json')), cfg0);
  amp.operateWishData(wishes.kanban, { op: 'createCard', title: '改界面之后新增的卡片' }); const userAfter = sha(P(wishes.kanban, 'user_data.json'));
  const un = amp.undoWish(wishes.kanban); assert.equal(un.ok, true); assert.equal(sha(P(wishes.kanban, 'app_config.json')), cfg0); assert.equal(un.restoredExactSha256, true);
  assert.equal(sha(P(wishes.kanban, 'user_data.json')), userAfter); assert.equal(amp.operateWishData(wishes.kanban, { op: 'list' }).count, 2);
  assert.equal(sha(P(wishes.ledger, 'user_data.json')), before.ledger); assert.equal(sha(P(wishes.notes, 'user_data.json')), before.notes);
});

test('H-04b 备份快照损坏拒回滚；当前配置损坏而备份完好则精确恢复', () => {
  const { dataDir, amp, wishes } = setup(); const id = wishes.kanban; const P2 = (f) => path.join(wishDir(dataDir, id), f);
  const cfg0 = sha(P2('app_config.json')); assert.equal(amp.reviseWish(id, { instruction: '字大一点' }).ok, true);
  amp.operateWishData(id, { op: 'createCard', title: '改后新增' }); const snapDir = P2('snapshots'); const snapFile = path.join(snapDir, fs.readdirSync(snapDir).find((n) => n.startsWith('snap_')));
  const good = fs.readFileSync(snapFile, 'utf8'); const cfgNow = sha(P2('app_config.json')); const usr = sha(P2('user_data.json'));
  for (const bad of ['', '{not json', JSON.stringify({ config: { title: 'tampered' } })]) {
    fs.writeFileSync(snapFile, bad); const un = amp.undoWish(id);
    assert.equal(un.ok, false); assert.equal(un.error, 'CORRUPT_BACKUP_SNAPSHOT'); assert.equal(sha(P2('app_config.json')), cfgNow); assert.equal(sha(P2('user_data.json')), usr);
  }
  fs.writeFileSync(snapFile, good); fs.writeFileSync(P2('app_config.json'), '{"broken": <<<');
  const un = amp.undoWish(id); assert.equal(un.ok, true, JSON.stringify(un).slice(0, 200)); assert.equal(sha(P2('app_config.json')), cfg0); assert.equal(sha(P2('user_data.json')), usr);
});
