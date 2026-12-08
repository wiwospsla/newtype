// tests/oc_world_app.test.mjs — OC 与世界观小本本：增删改查 / 防悬空引用红线 / Markdown 导出 / 属性测试 / Easy 验收卡
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, checkData } from '../examples/oc_world_app/store.mjs';
import { runPropertyCheck } from '../core/verify_gate.mjs';
import { buildUserProjection } from '../core/user_projection.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc_world_app_'));
let seq = 0;
const newFile = () => path.join(root, `d${seq++}`, 'data.json');
const fresh = () => { const file = newFile(); return { file, st: createStore(file) }; };
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('增删改查：新增 / 读取 / 修改 / 删除，id 自动递增', () => {
  const { st } = fresh();
  const a = st.add('ocs', { name: '小明', tags: '剑客，北方人', traits: ['嘴硬'], bio: '爱吃面' });
  const b = st.add('ocs', { name: '小红', relations: [{ to: a.id, label: '青梅竹马' }] });
  assert.deepEqual([a.id, b.id], ['oc_1', 'oc_2']);
  assert.deepEqual(a.tags, ['剑客', '北方人']);
  assert.equal(st.get('ocs', 'oc_2').relations[0].to, 'oc_1');
  assert.equal(st.get('ocs', 'oc_9'), null);
  const u = st.update('ocs', 'oc_1', { bio: '改过的简介' });
  assert.equal(u.bio, '改过的简介');
  assert.equal(st.get('ocs', 'oc_1').name, '小明', '没改的字段保持原样');
  const w = st.add('worlds', { title: '魔法体系', category: '力量', rules: '魔力来自月光\n夜里更强', linkedOcs: ['oc_1'] });
  assert.equal(w.id, 'w_1');
  assert.deepEqual(w.rules, ['魔力来自月光', '夜里更强']);
  st.remove('worlds', 'w_1');
  assert.equal(st.list('worlds').length, 0);
  assert.equal(st.list('ocs').length, 2);
});

test('空名字、未知类型、找不到的 id 都抛错，且不写盘', () => {
  const { st, file } = fresh();
  assert.throws(() => st.add('ocs', { name: '  ' }), /不能为空/);
  assert.throws(() => st.add('worlds', {}), /不能为空/);
  assert.throws(() => st.list('ghosts'), /未知类型/);
  assert.throws(() => st.update('ocs', 'oc_7', { name: 'x' }), /找不到/);
  assert.throws(() => st.remove('ocs', 'oc_7'), /找不到/);
  assert.equal(fs.existsSync(file), false, '失败的操作不能留下文件');
});

test('红线：悬空引用一律拒绝，且文件内容一个字节都不变', () => {
  const { st, file } = fresh();
  st.add('ocs', { name: '甲' });
  st.add('ocs', { name: '乙', relations: [{ to: 'oc_1', label: '朋友' }] });
  st.add('worlds', { title: '王国', linkedOcs: ['oc_2'] });
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => st.add('ocs', { name: '丙', relations: [{ to: 'oc_99' }] }), /悬空引用/);
  assert.throws(() => st.add('worlds', { title: '海', linkedOcs: ['oc_99'] }), /悬空引用/);
  assert.throws(() => st.update('ocs', 'oc_1', { relations: [{ to: 'oc_1' }] }), /悬空引用/, '不能和自己建关系');
  assert.throws(() => st.remove('ocs', 'oc_1'), /悬空引用/, '被引用的角色默认删不掉');
  assert.throws(() => st.remove('ocs', 'oc_2'), /悬空引用/, '被设定牵涉的角色默认删不掉');
  assert.throws(() => st.importJson(JSON.stringify({ ocs: [], worlds: [{ id: 'w_1', title: 'x', linkedOcs: ['oc_5'] }] })), /悬空引用/);
  assert.throws(() => st.importJson('{"ocs":[]}'), /必须含/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, '所有失败操作都不能改动磁盘上的数据');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['data.json'], '不能留下临时文件');
});

test('cascade:true 才会连带清理引用，清理后数据仍合法', () => {
  const { st } = fresh();
  st.add('ocs', { name: '甲' });
  st.add('ocs', { name: '乙', relations: [{ to: 'oc_1', label: '朋友' }] });
  st.add('worlds', { title: '王国', linkedOcs: ['oc_1', 'oc_2'] });
  st.remove('ocs', 'oc_1', { cascade: true });
  assert.equal(st.list('ocs').length, 1);
  assert.deepEqual(st.get('ocs', 'oc_2').relations, []);
  assert.deepEqual(st.get('worlds', 'w_1').linkedOcs, ['oc_2']);
  checkData({ ocs: st.list('ocs'), worlds: st.list('worlds') });
});

test('checkData 直接拒绝重复 id 和缺失 id', () => {
  const oc = (id) => ({ id, name: 'n', relations: [] });
  assert.throws(() => checkData({ ocs: [oc('oc_1'), oc('oc_1')], worlds: [] }), /id 重复/);
  assert.throws(() => checkData({ ocs: [oc('')], worlds: [] }), /缺少 id/);
});

test('搜索能同时命中角色和设定；导出再导入内容不变', () => {
  const { st } = fresh();
  st.add('ocs', { name: '小明', tags: ['剑客'] });
  st.add('worlds', { title: '剑道', rules: ['剑客不得杀无辜'], linkedOcs: ['oc_1'] });
  const r = st.search('剑客');
  assert.equal(r.ocs.length, 1);
  assert.equal(r.worlds.length, 1);
  assert.deepEqual(st.search('不存在的词'), { ocs: [], worlds: [] });
  const json = st.exportJson();
  const other = fresh().st;
  other.importJson(json);
  assert.equal(other.exportJson(), json);
});

test('Markdown 导出：含标题、角色、关系名字（不是 id）、规则编号', () => {
  const { st } = fresh();
  st.add('ocs', { name: '小明', tags: ['剑客'], bio: '爱吃面' });
  st.add('ocs', { name: '小红', relations: [{ to: 'oc_1', label: '青梅竹马' }] });
  st.add('worlds', { title: '魔法体系', category: '力量', rules: ['月光为源', '夜里更强'], linkedOcs: ['oc_1'] });
  const md = st.exportMarkdown();
  assert.match(md, /^# OC 与世界观档案/);
  assert.match(md, /## 角色（2）/);
  assert.match(md, /### 小明（oc_1）/);
  assert.match(md, /- 关系：小明（青梅竹马）/);
  assert.match(md, /### 魔法体系（w_1，力量）/);
  assert.match(md, /1\. 月光为源\n2\. 夜里更强/);
  assert.match(md, /- 关联角色：小明/);
});

// ---- 属性测试：随机操作序列后，磁盘数据永远满足不变量 ----
const stats = { applied: 0, rejected: 0 };
const genOps = (rng) => Array.from({ length: 1 + Math.floor(rng() * 14) }, () => [Math.floor(rng() * 6), Math.floor(rng() * 5), Math.floor(rng() * 5)]);
function runOps(ops) {
  const { st, file } = fresh();
  const id = (n) => `oc_${n + 1}`;
  for (const [k, a, b] of ops) {
    try {
      if (k === 0) st.add('ocs', { name: `角色${a}`, relations: b % 2 ? [{ to: id(a), label: '认识' }] : [] });
      else if (k === 1) st.add('worlds', { title: `设定${a}`, linkedOcs: [id(b)] });
      else if (k === 2) st.remove('ocs', id(a), { cascade: b % 2 === 0 });
      else if (k === 3) st.remove('worlds', `w_${a + 1}`);
      else if (k === 4) st.update('ocs', id(a), { relations: [{ to: id(b), label: '改' }] });
      else st.update('worlds', `w_${a + 1}`, { linkedOcs: [id(b)] });
      stats.applied++;
    } catch { stats.rejected++; }
  }
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { ocs: [], worlds: [] };
}
const holds = (_ops, data) => { checkData(data); return true; };

test('属性测试：任意增删改序列后，磁盘数据永不出现悬空引用', () => {
  const res = runPropertyCheck(runOps, holds, { seed: 7, trials: 80, gen: genOps });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(stats.applied > 20, `成功的操作太少(${stats.applied})，属性测试可能是空转`);
  assert.ok(stats.rejected > 5, `被拒绝的操作太少(${stats.rejected})，说明没有真正撞到红线`);
});

test('防假绿：故意绕过校验写坏数据，同一个属性测试必须报红', () => {
  const broken = (ops) => {
    const d = runOps(ops);
    d.ocs.push({ id: `oc_${d.ocs.length + 100}`, name: '坏', tags: [], traits: [], bio: '', relations: [{ to: 'oc_不存在', label: '' }] });
    return d;
  };
  const res = runPropertyCheck(broken, holds, { seed: 7, trials: 10, gen: genOps });
  assert.equal(res.ok, false);
  assert.equal(res.failedAt, 0);
});

test('Easy 验收卡：3 句大白话 + 1 句验收口，无代码符号；Hard 可退回 Easy', () => {
  const rawTrace = [
    { step: '增删改查', passed: true, touched: ['store.mjs'] },
    { step: '防悬空引用', passed: true, touched: ['store.mjs'] },
    { step: '属性测试', passed: true, touched: [] },
  ];
  const goalTree = { goal: 'OC 与世界观小本本', children: [
    { title: '存储层', status: 'done' }, { title: '网页界面', status: 'done' }, { title: '手册', status: 'done' },
  ] };
  const easy = buildUserProjection({ mode: 'easy', goalTree, rawTrace });
  assert.equal(easy.mode, 'easy');
  assert.equal(easy.resultCard.length, 3);
  assert.match(easy.resultCard[0], /已完成 3 项，共 3 项/);
  assert.match(easy.resultCard[1], /验证通过/);
  assert.match(easy.resultCard[2], /改动了 1 处/);
  assert.ok(easy.acceptance.length > 0);
  assert.doesNotMatch([...easy.resultCard, easy.acceptance].join(''), /[{}\[\]`<>]/);
  const hard = buildUserProjection({ mode: 'hard', goalTree, rawTrace });
  assert.equal(hard.switchTo, 'easy');
  assert.deepEqual(hard.easy, easy);
  console.log('\n===== Easy 验收卡 =====\n' + easy.resultCard.map((l) => '· ' + l).join('\n') + '\n' + easy.acceptance + '\n=======================');
});
