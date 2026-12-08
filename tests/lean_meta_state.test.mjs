// tests/lean_meta_state.test.mjs — Lean 4【元】6 齿轮 + atlas 精化/胶合/sorry 升级（全部夹具跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as L from '../core/lean_meta_state.mjs';
import { createWorldAtlas, upsertWorldNode, tickAtlas, readUmweltFromAtlas, elaborateExternalIntoAtlas, saveWorldAtlas, loadWorldAtlas } from '../core/living_world_atlas.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `lean-${n}-`));
const rm = (...ds) => () => ds.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
const noRelImport = (s) => !/^\s*import\b/m.test(s) && !/\bimport\s*\(|\brequire\(/.test(s);

test('① 行数门禁 + 零 import（lean 核）+ 零相对 import（atlas 核）+ world_facade 未动', () => {
  const s = src('core/lean_meta_state.mjs'); const a = src('core/living_world_atlas.mjs');
  assert.ok(s.split(/\r?\n/).length <= 245, `${s.split(/\r?\n/).length} 行`);
  assert.ok(noRelImport(s), 'lean_meta_state 必须零 import');
  assert.ok(a.split(/\r?\n/).length <= 265, `${a.split(/\r?\n/).length} 行`);
  assert.ok(!/^\s*import\b[^;]*from\s+['"]\.{1,2}\//m.test(a) && !/\bimport\s*\(|\brequire\(/.test(a));
  assert.ok(!/lean_meta_state|living_world_atlas/.test(src('core/world_facade.mjs')), 'world_facade.mjs 必须保持不碰');
  assert.deepEqual(L.TRANSPARENCY_MODES, ['reducible', 'instances', 'default', 'all']);
  assert.ok(Object.isFrozen(L.TRANSPARENCY_MODES));
});

test('② TransparencyMode：4 级裁剪 + 非法 mode 拒收 + all 为深拷贝', () => {
  const node = { id: 'n', label: 'N', domain: 'd', scope: 's', pre: ['a'], post: ['b'], constraints: ['c'], action: 'x', summary: 'sum', reliability: 0.5, metaType: 'WorldClaim', rawRefs: ['r'], evidenceRefs: ['e'], edges: [{ type: 'causes' }], isSorry: true };
  const keys = (m) => Object.keys(L.applyTransparency(node, m)).sort();
  assert.deepEqual(keys('reducible'), ['domain', 'id', 'isSorry', 'label', 'scope']);
  assert.deepEqual(keys('instances'), ['constraints', 'domain', 'id', 'isSorry', 'label', 'post', 'pre', 'scope']);
  assert.deepEqual(keys('default'), ['action', 'constraints', 'domain', 'id', 'isSorry', 'label', 'metaType', 'post', 'pre', 'reliability', 'scope', 'summary']);
  assert.deepEqual(keys(undefined), keys('default'));
  const all = L.applyTransparency(node, 'all');
  assert.deepEqual(all, node); all.pre.push('zzz'); all.edges.push(1);
  assert.deepEqual(node.pre, ['a']); assert.equal(node.edges.length, 1, 'all 必须是深拷贝');
  assert.deepEqual(L.applyTransparency(node, 'full'), { ok: false, error: 'INVALID_TRANSPARENCY' });
  assert.equal(L.applyTransparency({ id: 'q' }, 'reducible').isSorry, false);
});

test('③ Coercion：4 种默认桥接 + 自定义注册 + 无路径拒收', () => {
  const st = L.createMetaState();
  const c = (raw, t) => L.coerceExternalData(st, raw, t);
  const w = c({ kind: 'raw_text', text: '临期要打折', ref: 'doc-1' }, 'WorldClaim');
  assert.deepEqual([w.ok, w.item.metaType, w.item.evidenceRefs], [true, 'WorldClaim', ['doc-1']]);
  const f = c({ kind: 'error_log', error: 'ENOENT x', evidenceRef: 'log-9' }, 'FailureCase');
  assert.deepEqual([f.ok, f.item.metaType, f.item.text], [true, 'FailureCase', 'ENOENT x']);
  const r = c({ kind: 'repo_artifact', path: 'core/a.mjs', summary: '导出 f' }, 'StructuralFact');
  assert.deepEqual([r.ok, r.item.metaType, r.item.evidenceRefs], [true, 'StructuralFact', ['core/a.mjs']]);
  const u = c({ kind: 'chat_turn', text: '预算要严格', turnId: 't1' }, 'UserConstraint');
  assert.deepEqual([u.ok, u.item.metaType, u.item.origin, u.item.constraints, u.item.evidenceRefs], [true, 'UserConstraint', 'user', ['预算要严格'], ['t1']]);
  assert.deepEqual(c({ kind: 'raw_text', text: 'x' }, 'FailureCase'), { ok: false, error: 'NO_COERCION_PATH' });
  assert.deepEqual(c({ kind: 'sensor', v: 5 }, 'Reading'), { ok: false, error: 'NO_COERCION_PATH' });
  assert.equal(L.registerCoercion(st, { from: 'sensor', to: 'Reading' }).ok, false);
  assert.equal(L.registerCoercion(st, { from: 'sensor', to: 'Reading', bridge: (x) => ({ text: `temp ${x.v}`, evidenceRef: 's1' }) }).ok, true);
  const s = c({ kind: 'sensor', v: 5 }, 'Reading');
  assert.deepEqual([s.ok, s.item.metaType, s.item.text], [true, 'Reading', 'temp 5']);
  assert.deepEqual(c({ kind: 'raw_text', text: '  ！！  ' }, 'WorldClaim'), { ok: false, error: 'EMPTY_ITEM' });
});

test('④ WHNF + E-graph：3 条不同措辞合成 1 类，evidenceRefs 累加，count/aliases 累计', () => {
  assert.equal(L.normalizeWHNF('ERROR: build timeout 30s'), 'build timeout');
  assert.equal(L.normalizeWHNF('build 超时 5000ms'), 'build timeout');
  assert.equal(L.normalizeWHNF('[CI] Build Time out 12 minutes!'), 'build timeout');
  assert.equal(L.normalizeWHNF('CRLF  换行符 问题'), 'eol eol 问题');
  assert.equal(L.normalizeWHNF('预算 Budget'), 'budget budget');
  const eg = { classes: {} };
  const mk3 = (t, ref) => ({ text: t, domain: 'ci', evidenceRefs: [ref] });
  const r = L.mergeIntoEGraph(eg, [mk3('ERROR: build timeout 30s', 'a'), mk3('build 超时 5000ms', 'b'), mk3('[CI] Build Time out 12 minutes!', 'a'), { text: 'build timeout', domain: 'other', evidenceRefs: ['z'] }]);
  assert.deepEqual([r.ok, r.classCount, r.mergedDuplicates], [true, 2, 2]);
  const cls = r.classes.find((x) => x.domain === 'ci');
  assert.deepEqual([cls.count, cls.evidenceRefs.sort(), cls.aliases.length], [3, ['a', 'b'], 2]);
  assert.equal(cls.canonical.text, 'ERROR: build timeout 30s');
  assert.deepEqual(L.mergeIntoEGraph(null, []), { ok: false, error: 'INVALID_EGRAPH' });
});

test('⑤ LocalContext 与 ScopedEnvExtension 严格隔离；跨作用域零串味', () => {
  const st = L.createMetaState();
  L.openScope(st, 'A'); L.openScope(st, 'B');
  L.addScopedFact(st, 'A', { id: 'fa', label: 'A 的事实' }); L.addScopedFact(st, 'B', { id: 'fb', label: 'B 的事实' });
  const scopedBefore = JSON.stringify(st.scopedExtensions);
  L.addLocalHyp(st, { id: 'h1', label: '临时假设' });
  assert.equal(JSON.stringify(st.scopedExtensions), scopedBefore, 'localContext 绝不写进 scopedExtensions');
  assert.deepEqual(L.queryActiveFacts(st).facts.map((f) => f.id).sort(), ['fa', 'fb', 'h1']);
  L.closeScope(st, 'B');
  assert.deepEqual(L.queryActiveFacts(st).facts.map((f) => f.id).sort(), ['fa', 'h1'], '关闭的作用域严格静音');
  assert.ok(!JSON.stringify(L.queryActiveFacts(st)).includes('B 的事实'));
  assert.deepEqual(L.clearLocalContext(st), { ok: true, cleared: 1 });
  assert.deepEqual(L.queryActiveFacts(st).facts.map((f) => f.id), ['fa']);
  assert.equal(JSON.stringify(st.scopedExtensions), scopedBefore, 'clearLocalContext 不脏 scopedExtensions');
  assert.deepEqual(Object.keys(L.queryActiveFacts(st, { transparency: 'reducible' }).facts[0]).sort(), ['domain', 'id', 'isSorry', 'label', 'scope'].filter((k) => k !== 'domain'));
  assert.equal(L.queryActiveFacts(st, { transparency: 'bad' }).error, 'INVALID_TRANSPARENCY');
  assert.equal(L.openScope(st, '__proto__').ok, false);
});

test('⑥ save/restore 完整回滚 + runMetaPipeline 分流 committed / sorryHoles / rejected', () => {
  const st = L.createMetaState();
  const snap = L.saveMetaState(st);
  L.openScope(st, 'x'); L.addScopedFact(st, 'x', { id: 'f' }); L.addLocalHyp(st, { id: 'h' });
  assert.deepEqual(snap.openScopes, [], '快照不被后续修改污染');
  const back = L.restoreMetaState(snap);
  assert.deepEqual([back.openScopes, back.localContext, back.scopedExtensions], [[], [], {}]);
  assert.equal(Object.keys(back.coercions).length, 4);
  assert.equal(L.restoreMetaState({}).ok, false);

  const p = L.createMetaState();
  const out = L.runMetaPipeline(p, [
    { kind: 'raw_text', text: 'ERROR: build timeout 30s', evidenceRef: 'log-1', domain: 'ci' },
    { kind: 'raw_text', text: 'build 超时 5000ms', evidenceRef: 'log-2', domain: 'ci' },
    { kind: 'raw_text', text: '[CI] Build Time out 12 minutes!', evidenceRef: 'log-3', domain: 'ci' },
    { kind: 'raw_text', text: '预算 必须严格', domain: 'ci' },
    { kind: 'raw_text', text: 'ai 瞎编的结论', evidenceRef: 'r', origin: 'ai_generated', domain: 'ci' },
    { kind: 'nope', text: 'zzz' }, null,
  ], { scope: 'ci' });
  assert.deepEqual([out.ok, out.scope, out.committedCount, out.sorryHoles.length, out.mergedDuplicates, out.rejected.length], [true, 'ci', 1, 2, 2, 2]);
  assert.ok(out.sorryHoles.every((h) => h.isSorry === true));
  assert.deepEqual(out.rejected.map((x) => x.error).sort(), ['EMPTY_ITEM', 'NO_COERCION_PATH']);
  assert.deepEqual(p.scopedExtensions.ci.map((f) => [f.isSorry, f.evidenceRefs.length]), [[false, 3]], 'sorry 绝不冒充已证实写进 scopedExtensions');
  assert.equal(out.activeView.length, 1);
  const before = JSON.stringify(L.saveMetaState(p));
  assert.throws(() => L.runMetaPipeline(p, [{ kind: 'raw_text', text: 'new fact', evidenceRef: 'q' }], { scope: 'ci', kernelCheck: () => { throw new Error('kernel boom'); } }), /kernel boom/);
  assert.equal(JSON.stringify(L.saveMetaState(p)), before, '内核抛错必须整体回滚');
  const strict = L.runMetaPipeline(L.createMetaState(), [{ kind: 'raw_text', text: 'only sorry', evidenceRef: 'q' }], { kernelCheck: () => false });
  assert.deepEqual([strict.committedCount, strict.sorryHoles.length], [0, 1]);
  assert.equal(L.runMetaPipeline(p, 'x').error, 'INVALID_PIPELINE_INPUT');
});

test('⑦ atlas：elaborateExternalIntoAtlas 的 sorry 占坑进 foragingQueue 与 activeSorryHoles，真 ref 证实后自动出洞', () => {
  const a = createWorldAtlas();
  upsertWorldNode(a, 'shop', { id: 'k1', label: '临期折扣规则', tags: ['stock_expiry'], action: 'discount', ref: 'doc:1', constraints: ['budget_strict'] });
  const r = elaborateExternalIntoAtlas(a, 'shop', [
    { id: 'hole1', label: '待证 临期折扣上限', tags: ['stock_expiry'] },
    { id: 'real1', label: '已证 临期折扣', tags: ['stock_expiry'], ref: 'doc:2', constraints: ['require:wood'] },
    { label: '没有 id 也没有 ref' }, null,
  ]);
  assert.deepEqual([r.ok, r.committed, r.sorryAdded, r.rejected.length], [true, 1, 1, 2]);
  const hole = a.worlds.shop.nodes.hole1;
  assert.deepEqual([hole.isSorry, hole.epistemic, hole.reliability], [true, { b: 0, d: 0, u: 1 }, 0]);
  assert.deepEqual(a.worlds.shop.nodes.real1.constraints, ['require:wood']);
  assert.deepEqual(a.sorryHoles.map((h) => h.id), ['hole1']);
  tickAtlas(a, { now: 1 });
  const q = a.foragingQueue.find((x) => x.id === 'hole1');
  assert.deepEqual([q.isSorry, q.reason], [true, 'SORRY_HOLE']);
  const um = readUmweltFromAtlas(a, { intent: 'stock_expiry 临期折扣' });
  assert.deepEqual(um.activeSorryHoles.map((h) => h.id), ['hole1']);
  assert.equal(um.activeSorryHoles[0].isSorry, true);
  assert.ok(Array.isArray(um.affordances) && Array.isArray(um.epistemicGaps), '旧字段仍在');
  assert.deepEqual(Object.keys(readUmweltFromAtlas(a, { intent: 'stock_expiry', transparency: 'reducible' }).activeSorryHoles[0]).filter((k) => ['pre', 'reliability'].includes(k)), []);
  assert.equal(readUmweltFromAtlas(a, { intent: 'x', transparency: 'bad' }).error, 'INVALID_TRANSPARENCY');
  upsertWorldNode(a, 'shop', { id: 'hole1', label: '待证 临期折扣上限', tags: ['stock_expiry'], ref: 'doc:3' });
  tickAtlas(a, { now: 2 });
  assert.deepEqual([a.worlds.shop.nodes.hole1.isSorry, a.sorryHoles.length], [false, 0], '真 ref 写入后占坑被证实');
  assert.equal(elaborateExternalIntoAtlas(null, 'shop', []).error, 'INVALID_ATLAS');
  assert.equal(elaborateExternalIntoAtlas(a, '__proto__', []).error, 'INVALID_ELABORATION_INPUT');
});

test('⑧ atlas：Typed 局部保真胶合——require:wood vs forbid:wood 阻断伪涌现；无冲突照常涌现；磁盘往返保留 isSorry', () => {
  const mkAtlas = (ca, cb) => {
    const a = createWorldAtlas();
    upsertWorldNode(a, 'carpentry', { id: 'c1', label: '木工打样', tags: ['wood'], pre: ['wood'], action: 'cut', ref: 'r:c', constraints: ca });
    upsertWorldNode(a, 'forest', { id: 'f1', label: '林地保护', tags: ['wood'], pre: ['wood'], action: 'protect', ref: 'r:f', constraints: cb });
    return a;
  };
  const bad = mkAtlas(['require:wood'], ['forbid:wood']);
  const t = tickAtlas(bad, { now: 1 });
  assert.deepEqual(t.emergentDomains, [], '互斥约束必须阻断伪涌现');
  assert.ok(!Object.keys(bad.worlds).some((d) => d.startsWith('emergent:')));
  assert.deepEqual([bad.worlds.carpentry.nodes.c1.gluingConflict, bad.worlds.forest.nodes.f1.gluingConflict], [true, true]);
  assert.equal(bad.gluingConflicts.length, 1);
  assert.equal(bad.gluingConflicts[0].kind, 'constraint_clash');
  assert.ok(bad.foragingQueue.some((x) => x.reason === 'GLUING_CONFLICT'));
  const neg = mkAtlas(['budget_strict'], ['!budget_strict']);
  assert.equal(tickAtlas(neg, { now: 1 }).emergentDomains.length, 0, "'x' vs '!x' 同样阻断");
  const ok = mkAtlas(['require:wood'], ['require:wood']);
  assert.equal(tickAtlas(ok, { now: 1 }).emergentDomains.length, 1, '无冲突仍然涌现');
  assert.equal(ok.gluingConflicts.length, 0);
  const dir = mk('atlas'); const f = path.join(dir, 'atlas.json');
  try {
    const a = createWorldAtlas(); elaborateExternalIntoAtlas(a, 'shop', [{ id: 'h', label: '占坑', constraints: ['forbid:x'] }]);
    saveWorldAtlas(f, a);
    const back = loadWorldAtlas(f);
    assert.deepEqual([back.worlds.shop.nodes.h.isSorry, back.worlds.shop.nodes.h.constraints], [true, ['forbid:x']]);
    assert.deepEqual(fs.readdirSync(dir), ['atlas.json'], '原子写盘不留临时文件');
  } finally { rm(dir)(); }
});

test('⑦ abduceFromSmallClue：空线索拒收；微小线索反推全局不变量猜想 + 低成本探针；不改 state', () => {
  const st = L.createMetaState();
  assert.deepEqual(L.abduceFromSmallClue(st, { clue: '  ' }), { ok: false, error: 'EMPTY_CLUE' });
  assert.deepEqual(L.abduceFromSmallClue(st), { ok: false, error: 'EMPTY_CLUE' });
  const before = JSON.stringify(L.saveMetaState(st));
  const a = L.abduceFromSmallClue(st, { clue: 'ERROR: 解析失败 CRLF 多了一个 \\r', domain: 'win' });
  assert.equal(a.ok, true);
  assert.match(a.whnf, /\beol\b/);
  assert.ok(a.conjectures.length >= 1 && a.conjectures.length <= 3);
  for (const c of a.conjectures) assert.deepEqual([c.isSorry, typeof c.id, !!c.hypothesis, !!c.orthogonalAxis, !!c.lowCostProbe], [true, 'string', true, true, true]);
  assert.match(a.conjectures[0].hypothesis, /换行契约/);
  assert.match(a.jumpSuggestion, /探针/);
  assert.match(L.abduceFromSmallClue(st, { clue: '请求超过上限 budget' }).conjectures[0].hypothesis, /帕累托/);
  assert.match(L.abduceFromSmallClue(st, { clue: 'file 不存在' }).conjectures[0].hypothesis, /真值源漂移/);
  assert.match(L.abduceFromSmallClue(st, { clue: '怪事发生了' }).conjectures[0].hypothesis, /作用域边界缺失/);
  assert.equal(JSON.stringify(L.saveMetaState(st)), before, '溯因是纯函数，不许改 state');
  assert.deepEqual(L.abduceFromSmallClue({}, { clue: 'x' }), { ok: false, error: 'INVALID_STATE' });
});
