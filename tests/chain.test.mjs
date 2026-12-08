// chain.test.mjs —— 对 chain.mjs 的自测，跑 `node --test chain.test.mjs`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateChain, runChain } from '../src/chain.mjs';

test('validateChain：缺字段必须报错拦下', () => {
  assert.throws(() => validateChain({ pre: ['a'], steps: [() => ({})], post: ['b'] }), /tests/);
  assert.throws(() => validateChain({ steps: [() => ({})], post: ['b'], tests: [() => true] }), /pre/);
  assert.throws(() => validateChain({}), /pre/);
  assert.throws(() => validateChain(null), /对象/);
});

test('validateChain：某字段是空数组也要拦下', () => {
  assert.throws(
    () => validateChain({ pre: [], steps: [() => ({})], post: ['b'], tests: [() => true] }),
    /pre.*空数组/
  );
});

test('validateChain：4 个字段都齐、都非空才放行', () => {
  const chain = {
    pre: ['hasInput'],
    steps: [(s) => ({ ...s, output: 1 })],
    post: ['output'],
    tests: [(r) => r.output === 1],
  };
  assert.equal(validateChain(chain), true);
});

test('runChain：前置条件没满足直接拦下', async () => {
  const chain = {
    pre: ['hasInput'],
    steps: [(s) => ({ ...s, output: 1 })],
    post: ['output'],
    tests: [(r) => r.output === 1],
  };
  const res = await runChain(chain, {});
  assert.equal(res.ok, false);
  assert.match(res.result.error, /前置条件没满足.*hasInput/);
});

test('runChain：跑完缺产出字段要拦下', async () => {
  const chain = {
    pre: ['hasInput'],
    steps: [(s) => ({ ...s })],
    post: ['output'],
    tests: [() => true],
  };
  const res = await runChain(chain, { hasInput: true });
  assert.equal(res.ok, false);
  assert.match(res.result.error, /产出字段没出现.*output/);
});

test('runChain：全齐就跑通，自测全绿', async () => {
  const chain = {
    pre: ['hasInput'],
    steps: [
      (s) => ({ ...s, doubled: s.n * 2 }),
      (s) => ({ ...s, tripled: s.n * 3 }),
    ],
    post: ['doubled', 'tripled'],
    tests: [(r) => r.doubled === 10, (r) => r.tripled === 15],
  };
  const res = await runChain(chain, { hasInput: true, n: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.result.doubled, 10);
  assert.equal(res.result.tripled, 15);
  assert.equal(res.tests.every((t) => t.passed), true);
});

test('runChain：跑通但自测有一项不过，ok 要是 false', async () => {
  const chain = {
    pre: ['hasInput'],
    steps: [(s) => ({ ...s, output: 1 })],
    post: ['output'],
    tests: [(r) => r.output === 1, (r) => r.output === 999],
  };
  const res = await runChain(chain, { hasInput: true });
  assert.equal(res.ok, false);
  assert.equal(res.tests[0].passed, true);
  assert.equal(res.tests[1].passed, false);
});

test('runChain：支持异步 step 和异步 test（补齐之前留下的半成品坑）', async () => {
  const chain = {
    pre: ['hasInput'],
    steps: [
      async (s) => {
        await new Promise((r) => setTimeout(r, 10));
        return { ...s, fetched: 'async-ok' };
      },
    ],
    post: ['fetched'],
    tests: [async (r) => r.fetched === 'async-ok'],
  };
  const res = await runChain(chain, { hasInput: true });
  assert.equal(res.ok, true);
  assert.equal(res.result.fetched, 'async-ok');
});
