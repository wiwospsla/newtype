// tests/belief_digest.test.mjs — belief_digest 成组推导 supportGroups：(A∧B)∨(C∧D)，组内 every、组间 some，且 derivedFrom 旧语义 100% 不变（纯内存 + os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBeliefStore, assertBelief, retractPremise, saveBeliefStore, loadBeliefStore } from '../core/belief_digest.mjs';

const put = (s, id, extra = {}) => assertBelief(s, { id, claim: `claim-${id}`, scope: `scope-${id}`, verbatimRef: `ref-${id}`, now: 1, ...extra });
const mk = (groups, extra = {}) => {
  const s = createBeliefStore();
  for (const id of ['A', 'B', 'C', 'D']) put(s, id);
  assert.equal(put(s, 'X', { supportGroups: groups, ...extra }).ok, true);
  return s;
};

test('① (A∧B)∨(C∧D)：撤 A 后 C∧D 整组仍在 => X 存活；再撤 C 两组各缺一项（B、D 仍在）=> X 必须级联撤销', () => {
  const s = mk([['A', 'B'], ['C', 'D']]);
  const r1 = retractPremise(s, 'A', 2);
  assert.deepEqual(r1.retractedIds, ['A']); assert.deepEqual(r1.preservedIds, ['X']);
  assert.equal(s.beliefs.X.validTo, null);
  const r2 = retractPremise(s, 'C', 3);
  assert.deepEqual(r2.retractedIds, ['C', 'X']);
  assert.equal(s.beliefs.B.validTo, null); assert.equal(s.beliefs.D.validTo, null);
  assert.equal(s.beliefs.X.validTo, 3); assert.equal(s.active['scope-X'], undefined, '失效的派生信念必须移出 active');
});

test('② 组内是 every 不是 some：单组 [A,B] 撤 A => X 立刻失效；撤不相关的 D 不误伤', () => {
  const s = mk([['A', 'B']]);
  assert.deepEqual(retractPremise(s, 'D', 2).retractedIds, ['D']);
  assert.equal(s.beliefs.X.validTo, null);
  assert.deepEqual(retractPremise(s, 'A', 3).retractedIds, ['A', 'X']);
});

test('③ 级联继续向下：X 失效后依赖 X 的 Y（derivedFrom）也跟着失效', () => {
  const s = mk([['A', 'B'], ['C', 'D']]);
  assert.equal(put(s, 'Y', { derivedFrom: ['X'] }).ok, true);
  retractPremise(s, 'B', 2);
  assert.deepEqual(retractPremise(s, 'D', 3).retractedIds, ['D', 'X', 'Y']);
});

test('④ 旧 derivedFrom 100% 兼容：任一前提在即保留（some），全撤才失效；与 supportGroups 并存时任一路径撑住即可', () => {
  const s = createBeliefStore();
  for (const id of ['P', 'Q', 'R', 'S']) put(s, id);
  put(s, 'Y', { derivedFrom: ['P', 'Q'] });
  assert.deepEqual(retractPremise(s, 'P', 2).preservedIds, ['Y']);
  assert.deepEqual(retractPremise(s, 'Q', 3).retractedIds, ['Q', 'Y']);
  put(s, 'Z', { derivedFrom: ['R'], supportGroups: [['S']] });
  assert.deepEqual(retractPremise(s, 'R', 4).preservedIds, ['Z'], '旧 derivedFrom 失效但 supportGroups 整组仍在');
  assert.deepEqual(retractPremise(s, 'S', 5).retractedIds, ['S', 'Z']);
});

test('⑤ 脏 supportGroups（非数组 / 空组 / 空白 id）被忽略：不写字段、不崩溃、等同根信念不参与级联', () => {
  const s = createBeliefStore();
  put(s, 'A');
  assert.equal(put(s, 'X', { supportGroups: 'oops' }).ok, true);
  assert.equal(put(s, 'W', { supportGroups: [[], ['  '], 'A']  }).ok, true);
  assert.equal('supportGroups' in s.beliefs.X, false); assert.equal('supportGroups' in s.beliefs.W, false);
  assert.deepEqual(retractPremise(s, 'A', 2).retractedIds, ['A']);
});

test('⑦ 读盘/手改带进来的空支持组不算“全部有效”：[[], [A]] 撤 A 后 X 必须失效（空组 every 恒真会让它永生）', () => {
  const s = createBeliefStore();
  put(s, 'A'); put(s, 'X');
  s.beliefs.X.supportGroups = [[], ['A']];
  assert.deepEqual(retractPremise(s, 'A', 2).retractedIds, ['A', 'X']);
});

test('⑧ 缺 verbatimRef / 缺字段 / 重复 id 仍被拒收（旧守卫不被成组推导削弱）', () => {
  const s = createBeliefStore();
  assert.deepEqual(assertBelief(s, { id: 'N', claim: 'c', scope: 's', supportGroups: [['A']] }), { ok: false, error: 'MISSING_VERBATIM_REF' });
  assert.equal(assertBelief(s, { id: 'N', claim: '', scope: 's', verbatimRef: 'r' }).error, 'MISSING_FIELDS');
  assert.equal(put(s, 'N').ok, true);
  assert.equal(put(s, 'N').error, 'DUPLICATE_ID');
  assert.deepEqual(Object.keys(s.beliefs), ['N']);
});

test('⑥ supportGroups 随原子落盘 / 读盘往返保留，读回后撤销语义不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'belief-groups-'));
  const file = path.join(dir, 'beliefs.json');
  saveBeliefStore(file, mk([['A', 'B'], ['C', 'D']]));
  const s = loadBeliefStore(file);
  assert.deepEqual(s.beliefs.X.supportGroups, [['A', 'B'], ['C', 'D']]);
  assert.deepEqual(retractPremise(s, 'A', 2).preservedIds, ['X']);
  assert.deepEqual(retractPremise(s, 'C', 3).retractedIds, ['C', 'X']);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
