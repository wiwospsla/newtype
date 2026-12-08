// tests/worked_example_distiller.test.mjs — 弱模型 3 行可抄例：清场 / 蒸馏 / 渐进披露 / 真通电（跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearRivalFacts, distillWorkedExample, packWeakModelFeed } from '../core/worked_example_distiller.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { createWorldFacade } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worked-ex-'));
const R = 'sha256:abc';

test('① 行数 <= 155、零相对 import、world_facade 没被接线', () => {
  const src = read('core/worked_example_distiller.mjs');
  assert.ok(src.replace(/\n$/, '').split('\n').length <= 155);
  assert.equal(src.split('\n').filter((l) => /^\s*import\s/.test(l)).length, 0);
  assert.doesNotMatch(src, /from\s+['"]\./);
  assert.doesNotMatch(read('core/world_facade.mjs'), /worked_example/);
  assert.match(read('tools/caged_coder.mjs'), /^import \{ packWeakModelFeed \} from '\.\.\/core\/worked_example_distiller\.mjs';/m);
  assert.match(read('tools/coder_microkernel_sources.mjs'), /id: 'worked_example_jit'/);
  assert.match(read('cage-app/admin_api.mjs'), /^import \{ packWeakModelFeed \} from '\.\.\/core\/worked_example_distiller\.mjs';/m);
});

test('② clearRivalFacts：过时/无出处被清场，同 cue 竞争只留唯一胜出项', () => {
  const a = { id: 'a', cue: 'c1', verbatimRef: R, sti: 1, contextKey: 'x' };
  const b = { id: 'b', cue: 'c1', verbatimRef: R, sti: 5, contextKey: 'y' };
  const exp = { id: 'e', cue: 'c2', verbatimRef: R, validTo: '2024-01-01' };
  const noref = { id: 'n', cue: 'c3' };
  const withCtx = clearRivalFacts([a, b, exp, noref], { contextKey: 'x' });
  assert.deepEqual(withCtx.kept.map((i) => i.id), ['a']); // 匹配 contextKey 压过更高 sti
  assert.deepEqual(withCtx.clearedRivals.map((c) => [c.id, c.reason]).sort(), [['b', 'RIVAL_LOST:cue:c1'], ['e', 'EXPIRED'], ['n', 'MISSING_VERBATIM_REF']]);
  assert.deepEqual(clearRivalFacts([a, b]).kept.map((i) => i.id), ['b']); // 没有 contextKey 时 sti 高者胜
  assert.deepEqual(clearRivalFacts([exp], { dropExpired: false }).kept.map((i) => i.id), ['e']);
  assert.deepEqual(clearRivalFacts([exp], { dropExpired: true }).kept, []);
  // 同 scope 不同 cue：sti 平局看 confidence，再平局看 samples
  const s1 = { id: 's1', cue: 'k1', scope: 'S', verbatimRef: R, sti: 2, confidence: 0.5, samples: 9 };
  const s2 = { id: 's2', cue: 'k2', scope: 'S', verbatimRef: R, sti: 2, confidence: 0.9, samples: 1 };
  const s3 = { id: 's3', cue: 'k3', scope: 'S', verbatimRef: R, sti: 2, confidence: 0.9, samples: 4 };
  const r = clearRivalFacts([s1, s2, s3]);
  assert.deepEqual(r.kept.map((i) => i.id), ['s3']);
  assert.equal(r.clearedRivals.length, 2);
  assert.deepEqual(clearRivalFacts([{ id: 'p', cue: 'z', verbatimRef: R }, { id: 'q', cue: 'z2', verbatimRef: R }]).kept.length, 2); // 无冲突全留
  assert.deepEqual(clearRivalFacts(null), { kept: [], clearedRivals: [] });
  const t1 = { id: 't1', cue: 'tie', verbatimRef: R, sti: 2, confidence: 0.5, samples: 3 };
  const t2 = { id: 't2', cue: 'tie', verbatimRef: R, sti: 2, confidence: 0.5, samples: 3 };
  assert.deepEqual(clearRivalFacts([t1, t2]).kept.map((i) => i.id), ['t1']); // 完全平局：先到者留
  assert.deepEqual(clearRivalFacts([t2, t1]).kept.map((i) => i.id), ['t2']);
  const junk = clearRivalFacts([null, 'abc', [1], 7, a]);
  assert.deepEqual(junk.kept.map((i) => i.id), ['a']);
  assert.deepEqual(junk.clearedRivals.map((c) => c.reason), ['NOT_AN_OBJECT', 'NOT_AN_OBJECT', 'NOT_AN_OBJECT', 'NOT_AN_OBJECT']);
  assert.equal(clearRivalFacts([a, b]).kept[0], b); // 返回原对象引用，不改原数据
  assert.equal(b.sti, 5);
});

test('③ distillWorkedExample：缺出处拒收；长文被压成 3 行且每行 <= maxLineChars', () => {
  assert.deepEqual(distillWorkedExample({ id: 'x' }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(distillWorkedExample(null), { ok: false, error: 'MISSING_VERBATIM_REF' });
  const long = 'z'.repeat(400);
  const d = distillWorkedExample({ id: 'L', scene: long, trap: long, howToSucceed: long, verbatimRef: R }, { maxLineChars: 30 });
  assert.equal(d.ok, true);
  assert.equal(d.lines.length, 3);
  assert.match(d.lines[0], /^\[遇到\] /); assert.match(d.lines[1], /^\[别做\] /); assert.match(d.lines[2], /^\[照做\] /);
  for (const l of d.lines) assert.ok(l.length <= 30, `${l.length}`);
  assert.equal(d.verbatimRef, R); assert.equal(d.id, 'L');
  const exact = distillWorkedExample({ id: 'E', scene: 'x'.repeat(30), verbatimRef: R }, { maxLineChars: 30 });
  assert.equal(exact.when, 'x'.repeat(30)); // 恰好等长不截断
  const two = distillWorkedExample({ id: 'T', scene: '第一句。第二句不该出现', trap: '别硬重启；别删库', howToSucceed: '先看日志', verbatimRef: R });
  assert.equal(two.when, '第一句'); assert.equal(two.avoid, '别硬重启'); assert.equal(two.doInstead, '先看日志');
  assert.match(distillWorkedExample({ id: 'D', verbatimRef: R }).doInstead, /run_node_test/); // 缺字段有兜底
  assert.equal(distillWorkedExample({ cue: 'cc', verbatimRef: R }).id, 'cc');
});

test('④ packWeakModelFeed：<= maxItems、triggerError 顶出对症、清场计数', () => {
  const mk = (i, text, sti) => ({ id: `avoid:${i}`, cue: `avoid:${i}`, kind: 'avoid', text, sti, verbatimRef: R });
  const pool = [mk(1, '磁盘满了', 9), mk(2, '语法错误 SyntaxError', 8), mk(3, 'ECONNRESET on proxy', 1), mk(4, '路径越界', 7), mk(5, '超时', 6),
    { id: 'old', cue: 'old', text: '过时', verbatimRef: R, validTo: 'x' }, { id: 'noref', cue: 'noref', text: '无据' }];
  const plain = packWeakModelFeed(pool, { maxItems: 2 });
  assert.equal(plain.ok, true); assert.equal(plain.count, 2); assert.equal(plain.examples.length, 2); assert.equal(plain.clearedCount, 2);
  assert.deepEqual(plain.examples.map((e) => e.id), ['avoid:1', 'avoid:2']); // 无 triggerError：按 sti 高低
  const hit = packWeakModelFeed(pool, { maxItems: 2, triggerError: 'run_node_test:Error ECONNRESET proxy' });
  assert.equal(hit.examples[0].id, 'avoid:3'); // 对症但 sti 最低也排第一
  assert.equal(packWeakModelFeed(pool, { maxItems: 5, triggerError: 'ECONNRESET', minHit: 1 }).count, 1);
  assert.equal(packWeakModelFeed(pool, { maxItems: 0 }).count, 0);
  assert.equal(packWeakModelFeed(pool).count, 3); // 默认 3
  assert.ok(hit.promptText.includes('[遇到]') && hit.promptText.includes('---'));
  assert.deepEqual(packWeakModelFeed([]), { ok: true, count: 0, clearedCount: 0, clearedRivals: [], examples: [], promptText: '' });
  for (const e of packWeakModelFeed(pool, { maxLineChars: 12 }).examples) for (const l of e.lines) assert.ok(l.length <= 12);
});

test('⑤ GET /api/world/worked-examples 真实可调且不写盘；体检全绿', async () => {
  const dir = tmp();
  const bankFile = path.join(dir, 'attention_bank.json');
  const bank = { focusLimit: 7, items: { 'avoid:t1': { id: 'avoid:t1', cue: 'avoid:t1', kind: 'avoid', sti: 3, text: 'ECONNRESET 连接被重置', verbatimRef: R }, 'avoid:t2': { id: 'avoid:t2', cue: 'avoid:t2', kind: 'avoid', sti: 5, text: '路径越界', verbatimRef: R }, 'note:n': { id: 'note:n', kind: 'note', sti: 9, verbatimRef: R } }, archived: {} };
  fs.writeFileSync(bankFile, JSON.stringify(bank));
  const before = fs.readFileSync(bankFile, 'utf8');
  const api = createWorldAdminApi({ dataDir: dir });
  const call = async (url) => { let code; let body; const res = { writeHead: (c) => { code = c; }, end: (s) => { body = JSON.parse(s); } }; const handled = await api.handle({ method: 'GET' }, res, new URL(url, 'http://x')); return { handled, code, body }; };
  const r = await call('/api/world/worked-examples?max=3');
  assert.equal(r.handled, true); assert.equal(r.code, 200);
  assert.equal(r.body.readOnly, true); assert.equal(r.body.persisted, true); assert.equal(r.body.count, 2);
  assert.deepEqual(r.body.examples.map((e) => e.id), ['avoid:t2', 'avoid:t1']);
  const e = await call('/api/world/worked-examples?error=ECONNRESET&max=1');
  assert.equal(e.body.count, 1); assert.equal(e.body.examples[0].id, 'avoid:t1');
  assert.equal(fs.readFileSync(bankFile, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['attention_bank.json']);
  const empty = tmp();
  const none = await (async () => { let b; await createWorldAdminApi({ dataDir: empty }).handle({ method: 'GET' }, { writeHead() {}, end: (s) => { b = JSON.parse(s); } }, new URL('/api/world/worked-examples', 'http://x')); return b; })();
  assert.equal(none.count, 0); assert.equal(none.persisted, false); assert.deepEqual(fs.readdirSync(empty), []);
  const h = createWorldFacade(tmp()).checkArchitectureHealth(ROOT);
  assert.equal(h.ok, true); assert.deepEqual(h.reverseDeps, []); assert.deepEqual(h.orphans, []); assert.deepEqual(h.fakeWired, []);
});
