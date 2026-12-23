import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as C from '../dims/C.mjs';
import * as O from '../dims/O.mjs';
import * as T from '../dims/T.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m5a-'));
const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));

test('M5A-1 dims/C.mjs：Dung 基底论辩（互攻/证据攻击/3-环/顺序置换不变/promotedToFact=false）+ Wille FCA 闭包（含空对象集）', () => {
  // 1) 互攻 H1 <-> H2 全 undecided；E -> H1 使 H2 胜出但 promotedToFact=false
  const r1 = C.computeDungGrounded({ args: ['H1', 'H2'], attacks: [['H1', 'H2'], ['H2', 'H1']] });
  assert.deepEqual(r1.accepted, []);
  assert.deepEqual(r1.undecided.sort(), ['H1', 'H2']);
  assert.equal(r1.promotedToFact, false);

  const r2 = C.computeDungGrounded({ args: ['H2', 'H1', 'E'], attacks: [['E', 'H1'], ['H1', 'H2'], ['H2', 'H1']] });
  assert.deepEqual(r2.accepted.sort(), ['E', 'H2']);
  assert.deepEqual(r2.rejected, ['H1']);
  assert.equal(r2.promotedToFact, false, '论辩胜出绝不能自动升格为客观事实');

  // 3-环 A->B->C->A 有限步收敛全 undecided
  const r3 = C.computeDungGrounded({ args: ['A', 'B', 'C'], attacks: [['A', 'B'], ['B', 'C'], ['C', 'A']] });
  assert.deepEqual(r3.accepted, []);
  assert.deepEqual(r3.rejected, []);
  assert.deepEqual(r3.undecided.sort(), ['A', 'B', 'C']);

  // 2) Wille FCA 闭包：扩张性、单调性、幂等性 + 空对象集 ∅' = 全属性集
  const ctx = {
    objects: ['o1', 'o2', 'o3'],
    attributes: ['a', 'b', 'c'],
    incidence: { o1: ['a', 'b'], o2: ['a', 'b', 'c'], o3: ['a'] },
  };
  const clEmpty = C.computeFcaClosure(ctx, []);
  assert.deepEqual(clEmpty, ['a'], '空属性集闭包 = 全部对象共有属性');
  const clB = C.computeFcaClosure(ctx, ['b']);
  assert.deepEqual(clB.sort(), ['a', 'b']);
  assert.deepEqual(C.computeFcaClosure(ctx, clB).sort(), clB.sort(), 'FCA 闭包必须满足幂等性');

  const emptyObjCtx = { objects: [], attributes: ['x', 'y'], incidence: {} };
  assert.deepEqual(C.computeFcaClosure(emptyObjCtx, []).sort(), ['x', 'y'], '空对象集的共同属性必须等于全属性集');
});

test('M5A-2 dims/O.mjs：反应式行为树 Tick（sequence/selector/共享DAG不误报/真自引用环阻断/未知节点拒收）', () => {
  const sharedLeaf = { type: 'action', id: 'shared', run: (bb) => { bb.hits = (bb.hits || 0) + 1; return 'SUCCESS'; } };
  const dagTree = { type: 'sequence', id: 'root', children: [sharedLeaf, sharedLeaf] };
  const bb = {};
  const okDag = O.tickBehaviorTree(dagTree, bb);
  assert.equal(okDag.status, 'SUCCESS', '合法共享 DAG 子树不得误报环');
  assert.equal(bb.hits, 2);

  // 真自引用环 -> BT_CYCLE_OR_DEPTH_EXCEEDED
  const cyc = { type: 'sequence', id: 'loop', children: [] };
  cyc.children.push(cyc);
  const badCyc = O.tickBehaviorTree(cyc, {});
  assert.equal(badCyc.status, 'FAILURE');
  assert.equal(badCyc.code, 'BT_CYCLE_OR_DEPTH_EXCEEDED');

  // 未知节点类型
  const unk = O.tickBehaviorTree({ type: 'alien_node', id: 'u' }, {});
  assert.equal(unk.status, 'FAILURE');
  assert.equal(unk.code, 'UNKNOWN_BT_NODE');
});

test('M5A-3 dims/T.mjs：L1->L2->L3 认知抽象飞轮（缺证据拒收、同类压缩L2、冲突按contextKey分叉L3）', () => {
  const fw = T.createAbstractionFlywheel();
  assert.equal(T.mountL1Case(fw, { id: 'bad', cue: 'c', action: 'a', outcome: 'ok', contextKey: 'x' }).code, 'MISSING_EVIDENCE_REF');

  T.mountL1Case(fw, { id: 'c1', cue: 'disk', action: 'atomic', outcome: 'ok', contextKey: 'ssd', evidenceRef: 'ev1' });
  T.mountL1Case(fw, { id: 'c2', cue: 'disk', action: 'atomic', outcome: 'ok', contextKey: 'ssd', evidenceRef: 'ev2' });
  T.mountL1Case(fw, { id: 'c3', cue: 'disk', action: 'atomic', outcome: 'fail', contextKey: 'readonly', evidenceRef: 'ev3' });
  const comp = T.runSleepCompression(fw);
  assert.equal(comp.ok, true);
  assert.ok(fw.l2.length >= 1, '同因同果 >=2 条 L1 应压缩为 L2 原语');
  assert.ok(fw.l3.length >= 1 && fw.l3[0].splitAxis === 'contextKey', '同因异果且 contextKey 不同应分叉为 L3 原理');
});

test('M5A-4 adapters/proxy SSE 真实流式逐块透传 + 在途请求优雅排干（正常排干 & 超时显式终止帧）', async () => {
  const d = mkDir();
  const up = http.createServer((req, res) => {
    if (req.url === '/v1/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: chunk1\n\n');
      setTimeout(() => { res.write('data: chunk2\n\n'); res.end(); }, 40);
      return;
    }
    if (req.url === '/v1/endless') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: first\n\n');
      return;
    }
    if (req.url === '/v1/slow') {
      setTimeout(() => { res.writeHead(200); res.end('{"done":true}'); }, 120);
      return;
    }
    res.writeHead(200); res.end('{}');
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;

    // 1) SSE 流式透传：收到 text/event-stream 与全部 data chunk
    const sseRes = await fetch(`${base}/v1/sse`, { method: 'POST', body: '{}' });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const sseTxt = await sseRes.text();
    assert.ok(sseTxt.includes('data: chunk1') && sseTxt.includes('data: chunk2'));

    // 2) 在途请求优雅排干：发起慢请求后立刻调用 stop({ drainTimeoutMs: 2000 })，慢请求必须正常拿到 200
    const slowP = fetch(`${base}/v1/slow`, { method: 'POST', body: '{}' });
    await new Promise((r) => setTimeout(r, 20));
    const stopRes = await srv.stop({ drainTimeoutMs: 2000 });
    const slowResp = await slowP;
    assert.equal(slowResp.status, 200, '在途请求必须在排干期间正常完成');
    assert.equal(stopRes.drainedCleanly, true);

    // 3) 持续 SSE 上游 + 短排干超时：必须强制终止并下发 event: server_shutdown 终止帧
    const srv2 = createV3Server({ facade, upstream: `http://127.0.0.1:${up.address().port}`, dataDir: d });
    const { port: port2 } = await srv2.start(0);
    const endless = await fetch(`http://127.0.0.1:${port2}/v1/endless`, { method: 'POST', body: '{}' });
    assert.equal(endless.status, 200);
    const reader = endless.body.getReader();
    const dec = new TextDecoder();
    let seen = dec.decode((await reader.read()).value);
    assert.ok(seen.includes('data: first'));
    const forced = await srv2.stop({ drainTimeoutMs: 80 });
    assert.equal(forced.drainedCleanly, false);
    assert.equal(forced.forcedConnections, true);
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) seen += dec.decode(chunk.value);
    assert.ok(seen.includes('event: server_shutdown'), 'timeout must emit the server_shutdown terminal frame');
  } finally {
    facade.close();
    up.close();
    up.closeAllConnections?.();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
