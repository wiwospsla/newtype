// tests/circle12_niche_restructure.test.mjs — 圈 1 挑原石门控 + 圈 2 生态位自重构 / ECAN 账本持久化 / 反事实信用 + 真插进 caged_coder / admin_api（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterRawStone, saveAttentionBank, loadAttentionBank, restructureStorageNiche, assignCounterfactualCredit, focusWindow, bumpAttention, topAvoidItems, nicheHealth } from '../core/niche_restructurer.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { runCagedCodingTask } from '../tools/caged_coder.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `c12-${n}-`));
const src = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const nLines = (rel) => src(rel).split('\n').length;
const getJson = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8')) }));
}).on('error', reject));
const snap = (d) => fs.readdirSync(d).sort().map((n) => `${n}:${fs.statSync(path.join(d, n)).size}`).join(',');

test('① niche_restructurer <= 165 行、零相对 import / 零 npm 依赖；world_facade 未被塞新核；两个真实入口静态 import', () => {
  assert.ok(nLines('core/niche_restructurer.mjs') <= 165, `${nLines('core/niche_restructurer.mjs')} 行`);
  const s = src('core/niche_restructurer.mjs');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(s), '不许相对 import');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^.n][^'"]*['"]/.test(s), '不许 npm 依赖');
  assert.ok(nLines('core/world_facade.mjs') <= 220 && !/niche_restructurer/.test(src('core/world_facade.mjs')), 'facade 不许膨胀、不许塞新核');
  for (const f of ['tools/caged_coder.mjs', 'cage-app/admin_api.mjs']) assert.match(src(f), /^import \{[^}]*\} from '\.\.\/core\/niche_restructurer\.mjs';$/m, `${f} 缺静态 import`);
});

test('② filterRawStone：缺 verbatimRef 拒收；惊奇(>=0.5 含边界)/干预/新盲区放行；重复低惊奇噪音过滤', () => {
  assert.deepEqual(filterRawStone({ surprisal: 0.9, interventional: true, cue: 'x' }, []), { keep: false, reason: 'MISSING_VERBATIM_REF' });
  assert.equal(filterRawStone({ verbatimRef: '  ', surprisal: 1 }).reason, 'MISSING_VERBATIM_REF', '空白 ref 也算缺');
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0.5, cue: 'a' }, ['a']), { keep: true, reason: 'SURPRISAL' }, '0.5 边界放行');
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0.49, cue: 'a' }, ['a']), { keep: false, reason: 'REDUNDANT_NOISE' }, '0.49 不够');
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0.1, interventional: true, cue: 'a' }, ['a']), { keep: true, reason: 'INTERVENTIONAL' });
  assert.equal(filterRawStone({ verbatimRef: 'r#1', surprisal: 0.1, interventional: 'yes', cue: 'a' }, ['a']).keep, false, '干预必须严格 === true');
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0, cue: 'new' }, ['a', 'b']), { keep: true, reason: 'NEW_CORE_COVERAGE' });
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0, cue: 'a' }, ['a', 'b']), { keep: false, reason: 'REDUNDANT_NOISE' });
  assert.equal(filterRawStone({ verbatimRef: 'r#1', surprisal: 0 }, []).keep, false, '没 cue 又没惊奇/干预 = 噪音');
  for (const bad of [null, undefined, 'x', 7, []]) assert.equal(filterRawStone(bad).reason, 'MISSING_VERBATIM_REF', '脏输入不崩');
  assert.equal(filterRawStone({ verbatimRef: 'r', cue: 'z' }, 'notarray').keep, true, 'existingCues 非数组当空');
});

test('③ 账本原子落盘往返 / 坏 JSON 抛错 / 缺文件空账本；restructureStorageNiche 扣租金 + 冷归档不删除 + 焦点窗 <= focusLimit', () => {
  const dir = tmp('bank'); const f = path.join(dir, 'sub', 'attention_bank.json');
  assert.deepEqual(loadAttentionBank(f, { focusLimit: 4 }), { focusLimit: 4, items: {}, archived: {} }, '缺文件 = 空账本');
  assert.equal(loadAttentionBank(f).focusLimit, 7, '默认焦点窗 7');
  const bank = { focusLimit: 2, items: { a: { id: 'a', sti: 10 }, b: { id: 'b', sti: 8 }, c: { id: 'c', sti: 2 }, d: { id: 'd', sti: 1.5 }, e: { id: 'e', sti: 1 } }, archived: { old: { id: 'old', sti: 0 } } };
  saveAttentionBank(f, bank);
  assert.deepEqual(loadAttentionBank(f), bank, '往返一致');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['attention_bank.json'], '不留临时文件');
  fs.writeFileSync(f, '{坏'); assert.throws(() => loadAttentionBank(f), SyntaxError);
  fs.writeFileSync(f, '[1]'); assert.throws(() => loadAttentionBank(f), /格式非法/);
  const keepBad = fs.readFileSync(f, 'utf8'); assert.throws(() => saveAttentionBank(path.join(dir, 'sub'), bank)); assert.equal(fs.readFileSync(f, 'utf8'), keepBad, '落盘失败不污染旧账');
  const r = restructureStorageNiche(bank);
  assert.deepEqual(r, { kept: 3, archivedNow: ['d', 'e'], focusIds: ['a', 'b'] }, '焦点窗外扣租金 1：c=1 边界留下，d=0.5 / e=0 归档');
  assert.deepEqual(Object.keys(bank.items).sort(), ['a', 'b', 'c']);
  assert.deepEqual([bank.items.a.sti, bank.items.b.sti, bank.items.c.sti], [10, 8, 1], '焦点窗内不扣租金');
  assert.deepEqual([bank.archived.d.sti, bank.archived.e.sti, Object.keys(bank.archived).sort().join()], [0.5, 0, 'd,e,old'], '只搬不删，旧归档保留');
  assert.ok(r.focusIds.length <= bank.focusLimit);
  const big = { focusLimit: 3, items: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, { id: `k${i}`, sti: 50 + i }])), archived: {} };
  const r2 = restructureStorageNiche(big, { rent: 2, coldThreshold: 40 });
  assert.deepEqual(r2.focusIds, ['k8', 'k7', 'k6'], '按 sti 降序'); assert.ok(r2.focusIds.length <= 3);
  assert.deepEqual([r2.kept, r2.archivedNow.length], [9, 0]);
  const tie = { focusLimit: 2, items: { z: { id: 'z', sti: 5 }, m: { id: 'm', sti: 5 }, q: { id: 'q', sti: 5 } }, archived: {} };
  assert.deepEqual(focusWindow(tie), ['m', 'q'], '同分按 id 字典序，结果稳定');
  assert.deepEqual(restructureStorageNiche({ focusLimit: 1, items: { x: { id: 'x', sti: 3 }, y: { id: 'y', sti: 3 } }, archived: {} }, { rent: 0 }).kept, 2, 'rent=0 不扣');
  const b2 = { focusLimit: 2, items: {}, archived: { gone: { id: 'gone', sti: 0, kind: 'avoid', text: 't' } } };
  assert.equal(bumpAttention(b2, 'gone', 4).sti, 4); assert.deepEqual([Object.keys(b2.items), Object.keys(b2.archived)], [['gone'], []], '冷归档被再次冒泡原样复活');
  assert.equal(bumpAttention(b2, 'gone', -99).sti, 0, 'sti 不低于 0');
  assert.deepEqual(topAvoidItems({ focusLimit: 3, items: { a: { id: 'a', sti: 5, kind: 'avoid' }, b: { id: 'b', sti: 9, kind: 'note' }, c: { id: 'c', sti: 1, kind: 'avoid' }, d: { id: 'd', sti: 2, kind: 'avoid' } }, archived: {} }).map((i) => i.id), ['a', 'd'], '只取 avoid 且 sti>=2');
  assert.deepEqual(nicheHealth({ focusLimit: 1, items: { a: {}, b: {}, c: {}, d: {} }, archived: { x: {} } }), { activeCount: 4, coldArchived: 1, focusLimit: 1, status: 'BLOATED' });
  assert.equal(nicheHealth({ focusLimit: 1, items: { a: {}, b: {}, c: {} }, archived: {} }).status, 'HEALTHY'); assert.equal(nicheHealth({ focusLimit: 1, items: {}, archived: {} }).status, 'EMPTY');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('③b includeFocus：默认 false 焦点窗不扣租；true 时焦点窗内冷条目也扣租并归档', () => {
  const mk = () => ({ focusLimit: 3, items: { a: { id: 'a', sti: 1 }, b: { id: 'b', sti: 5 }, c: { id: 'c', sti: 3 } }, archived: {} });
  const d = mk(); const rd = restructureStorageNiche(d);
  assert.deepEqual([rd.archivedNow, d.items.a.sti], [[], 1], '默认：a 在焦点窗内不扣租、不归档');
  const w = mk(); const rw = restructureStorageNiche(w, { includeFocus: true });
  assert.deepEqual(rw.archivedNow, ['a'], 'includeFocus：a 扣租到 0 后归档');
  assert.deepEqual([w.items.b.sti, w.items.c.sti, w.archived.a.sti], [4, 2, 0], '焦点窗内 b 也扣租');
  const s = mk(); assert.deepEqual(restructureStorageNiche(s, { includeFocus: 'yes' }).archivedNow, [], '必须严格 === true');
});

test('④ assignCounterfactualCredit：CAUSAL_HELP(+1) / CAUSAL_HARM(-1) / NO_CAUSAL_EFFECT(0)', () => {
  assert.deepEqual(assignCounterfactualCredit({ passed: true }, { passed: false }), { delta: 1, verdict: 'CAUSAL_HELP' });
  assert.deepEqual(assignCounterfactualCredit('pass', 'fail'), { delta: 1, verdict: 'CAUSAL_HELP' });
  assert.deepEqual(assignCounterfactualCredit({ passed: false }, { passed: true }), { delta: -1, verdict: 'CAUSAL_HARM' });
  assert.deepEqual(assignCounterfactualCredit(false, true), { delta: -1, verdict: 'CAUSAL_HARM' });
  assert.deepEqual(assignCounterfactualCredit({ ok: true }, { outcome: 'pass' }), { delta: 0, verdict: 'NO_CAUSAL_EFFECT' }, '躺赢不记功');
  assert.deepEqual(assignCounterfactualCredit({ passed: false }, { passed: false }), { delta: 0, verdict: 'NO_CAUSAL_EFFECT' }, '一起输不背锅');
  assert.deepEqual(assignCounterfactualCredit(undefined, null), { delta: 0, verdict: 'NO_CAUSAL_EFFECT' });
});

test('⑤a caged_coder 真主循环：测试失败 → attention_bank.json 落盘避坑项；下一次开场主动冒泡 Top-3；一路绿且账本无项不新增', async (t) => {
  const ws = tmp('ws'); const dd = tmp('dd'); t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  const mk = (msgs, seen) => async (_u, init) => { seen.push(JSON.parse(init.body)); const m = msgs.shift(); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: m }] }) }; };
  const call = { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'run_node_test', arguments: JSON.stringify({ test_files: ['tests/none.test.mjs'] }) } }] };
  const seen1 = [];
  await runCagedCodingTask({ task: '看看 core 并跑测试', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([call, { role: 'assistant', content: '完' }], seen1) });
  assert.doesNotMatch(seen1[0].messages[0].content, /注意力冒泡/, '空账本开场不冒泡');
  const bank = loadAttentionBank(path.join(dd, 'attention_bank.json'));
  const it = bank.items['avoid:tests/none.test.mjs'];
  assert.ok(it && it.kind === 'avoid' && it.sti === 3 && it.verbatimRef.startsWith('sha256:'), JSON.stringify(bank));
  const toolMsg = seen1[1].messages.find((m) => m.role === 'tool').content;
  assert.match(toolMsg, /\[生态位\] 原石:SURPRISAL｜活跃 1｜本轮冷归档 0/, '工具回包带生态位账');
  const seen2 = [];
  await runCagedCodingTask({ task: '看看 core 并跑测试', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ role: 'assistant', content: '没问题' }], seen2) });
  assert.doesNotMatch(seen2[0].messages[0].content, /注意力冒泡/, '任务与避坑项无词元重合：高 STI 也不许跨界冒泡');
  const seen2b = [];
  await runCagedCodingTask({ task: '修复 tests/none.test.mjs 并跑测试', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ role: 'assistant', content: '没问题' }], seen2b) });
  assert.match(seen2b[0].messages[0].content, /\[注意力冒泡·避坑 Top1\] avoid:tests\/none\.test\.mjs\(sti=3\)/, '焦点窗高 STI 避坑项开场冒泡');
  fs.writeFileSync(path.join(dd, 'attention_bank.json'), '{坏');
  const seen3 = [];
  const ok = await runCagedCodingTask({ task: '看看 core 并跑测试', workspace: ws, dataDir: dd, maxSteps: 4, fetchImpl: mk([{ role: 'assistant', content: '好' }], seen3) });
  assert.deepEqual([ok.ok, /注意力冒泡/.test(seen3[0].messages[0].content)], [true, false], '坏账本不拦任务也不冒泡');
});

test('⑤b GET /api/world/niche 真读盘不写盘；坏账 500；缺文件空账本；check_real_wiring 全空', async (t) => {
  const dir = tmp('api'); const empty = tmp('empty'); const bad = tmp('bad');
  saveAttentionBank(path.join(dir, 'attention_bank.json'), { focusLimit: 2, items: { 'avoid:a': { id: 'avoid:a', sti: 6, kind: 'avoid', text: '坑A' }, n1: { id: 'n1', sti: 5, kind: 'note' }, 'avoid:z': { id: 'avoid:z', sti: 1, kind: 'avoid' } }, archived: { x: { id: 'x', sti: 0 }, y: { id: 'y', sti: 0 } } });
  fs.writeFileSync(path.join(bad, 'attention_bank.json'), '{坏');
  const mkApp = (d) => createCageApp({ dataDir: d, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const [a, b, c] = [mkApp(dir), mkApp(empty), mkApp(bad)];
  const [pa, pb, pc] = [(await a.start()).port, (await b.start()).port, (await c.start()).port];
  t.after(async () => { await a.stop(); await b.stop(); await c.stop(); for (const d of [dir, empty, bad]) fs.rmSync(d, { recursive: true, force: true }); });
  const before = snap(dir); const beforeEmpty = snap(empty);
  const r = await getJson(pa, '/api/world/niche');
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.ok, r.json.readOnly, r.json.persisted, r.json.coldArchived, r.json.focusIds], [true, true, true, 2, ['avoid:a', 'n1']]);
  assert.deepEqual(r.json.focus.map((i) => i.id), ['avoid:a'], '焦点窗里只列活跃避坑项');
  assert.deepEqual(r.json.health, { activeCount: 3, coldArchived: 2, focusLimit: 2, status: 'HEALTHY' });
  const e = await getJson(pb, '/api/world/niche');
  assert.deepEqual([e.status, e.json.persisted, e.json.health.status, e.json.coldArchived], [200, false, 'EMPTY', 0]);
  assert.equal((await getJson(pc, '/api/world/niche')).status, 500, '坏 JSON 不静默当空账');
  assert.equal(snap(dir), before, '只读：不许改 dataDir'); assert.equal(snap(empty), beforeEmpty, '空目录也不许被建出文件');
  assert.deepEqual(checkArchitectureHealth('D:/newtype'), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
});
