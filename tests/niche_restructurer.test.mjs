// tests/niche_restructurer.test.mjs — 经验因果账本 recordExperienceLift / 定向电流 topRelevantAvoidItems 的边界与体量约束（纯内存，不写盘）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterRawStone, lexTokens, tokenOverlap, topAvoidItems, topRelevantAvoidItems, recordExperienceLift } from '../core/niche_restructurer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (items) => ({ focusLimit: 7, items, archived: {} });
const av = (id, sti, text, extra = {}) => ({ id, kind: 'avoid', sti, text, ...extra });

test('① niche_restructurer <= 135 行、零相对 import、零 npm 依赖、旧导出 topAvoidItems 仍在', () => {
  const s = fs.readFileSync(path.join(root, 'core', 'niche_restructurer.mjs'), 'utf8');
  assert.ok(s.split('\n').length <= 135, `${s.split('\n').length} 行`);
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]\.{1,2}\//.test(s), '不许相对 import');
  assert.ok(!/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^.n][^'"]*['"]/.test(s), '不许 npm 依赖');
  assert.deepEqual(topAvoidItems(mk({ a: av('a', 5, 'x') })).map((i) => i.id), ['a']);
});

test('② 分词：英文词(>=2位) + 中文 2-gram；无关文本重合为 0', () => {
  assert.deepEqual([...lexTokens('Fix CRLF 造桥屈曲')].sort(), ['fix', 'crlf', '造桥', '桥屈', '屈曲'].sort());
  assert.equal(tokenOverlap('造桥屈曲', '给造桥设计优化木杆长度'), 1);
  assert.equal(tokenOverlap('Windows CRLF', '今天中午吃什么'), 0);
  assert.equal(tokenOverlap(null, undefined), 0, '脏输入不崩');
});

test('③ topRelevantAvoidItems：重合度权重压过纯 sti；n / minSti 生效；meanLift>0 加分；非 avoid 不进', () => {
  const bank = mk({
    hi: av('hi', 5, 'bridge 木杆 屈曲 一次重合'), // 得分 1*3+5=8；two=2*3+3=9；proven=2*3+3+2=11
    two: av('two', 3, 'bridge buckling 两次重合', {}),
    lowsti: av('lowsti', 1, 'bridge buckling'),
    note: { id: 'note', kind: 'note', sti: 20, text: 'bridge buckling' },
    proven: av('proven', 3, 'bridge buckling', { causalStats: { meanLift: 0.5 } }),
  });
  const ids = (q, o) => topRelevantAvoidItems(bank, q, o).map((i) => i.id);
  assert.deepEqual(ids('bridge buckling'), ['proven', 'two', 'hi'], '重合 2 次的低 sti 条目压过重合 1 次的高 sti 条目');
  assert.deepEqual(ids('bridge buckling', { n: 1 }), ['proven'], 'meanLift>0 同分加 2 排前');
  assert.ok(!ids('bridge buckling').includes('lowsti') && !ids('bridge buckling').includes('note'));
  assert.deepEqual(ids('bridge buckling', { minSti: 0, n: 10 }).includes('lowsti'), true, 'minSti 可放宽');
  assert.deepEqual(ids('今天吃什么'), []);
});

test('③b meanLift 恰为 0 不加分（严格 >0）：sti 高 1 的零提升条目压过 sti 低但 meanLift>0 以外的同重合条目只差 2 分时必须输给正提升', () => {
  const bank = mk({
    zero: av('zero', 4, 'bridge buckling', { causalStats: { meanLift: 0 } }), // 分 = 2*3+4 = 10（不加 2）
    pos: av('pos', 3, 'bridge buckling', { causalStats: { meanLift: 0.5 } }), // 分 = 2*3+3+2 = 11
  });
  assert.deepEqual(topRelevantAvoidItems(bank, 'bridge buckling').map((i) => i.id), ['pos', 'zero'], 'meanLift===0 不得被当成正提升');
});

test('③c filterRawStone：缺逐字证据即使高惊奇 + 带干预 + 新 cue 也必须拒收（首道守卫）', () => {
  assert.deepEqual(filterRawStone({ surprisal: 0.9, interventional: true, cue: 'x' }, []), { keep: false, reason: 'MISSING_VERBATIM_REF' });
  assert.deepEqual(filterRawStone({ verbatimRef: 'r#1', surprisal: 0.9 }, []), { keep: true, reason: 'SURPRISAL' });
});

test('④ recordExperienceLift：先负后正均值回正不判污染；归档条目就地更新；injected=false / 脏分数 / 缺条目', () => {
  const bank = mk({ a: av('a', 10, 't') }); bank.archived.old = av('old', 0, 'o');
  recordExperienceLift(bank, 'a', { scoreBefore: 1, scoreAfter: 0 });
  const r = recordExperienceLift(bank, 'a', { scoreBefore: 0, scoreAfter: 3 });
  assert.deepEqual([r.causalGrade, r.causalStats.meanLift, r.causalStats.harms], ['PROVEN_LIFT', 1, 1], '均值>=0 不算污染');
  const o = recordExperienceLift(bank, 'old', { scoreBefore: 0, scoreAfter: 1 });
  assert.deepEqual([bank.archived.old === o, 'old' in bank.items], [true, false], '冷归档不复活');
  assert.equal(recordExperienceLift(bank, 'a', { scoreBefore: 1, scoreAfter: 0, injected: false }).causalStats.uses, 2);
  assert.equal(recordExperienceLift(bank, 'nope', { scoreBefore: 0, scoreAfter: 1 }), null);
  for (const bad of [{}, { scoreBefore: 1 }, { scoreBefore: '1', scoreAfter: 2 }, { scoreBefore: Infinity, scoreAfter: 1 }]) assert.throws(() => recordExperienceLift(bank, 'a', bad), TypeError);
  const z = mk({ z: av('z', 0, 't') }); assert.equal(recordExperienceLift(z, 'z', { scoreBefore: 1, scoreAfter: 0 }).sti, 0, 'sti 不低于 0');
});
