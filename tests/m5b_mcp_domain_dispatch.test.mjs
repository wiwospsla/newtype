import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';
import { createMcpRegistry, stripUtf8Bom } from '../adapters/mcp/registry.mjs';

const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));
const INV = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'contracts/inventory/mcp26.json'), 'utf8'));
const NAMES = INV.map((x) => x.id.replace(/^mcp\//, '')).sort();

test('M5B-1 stripUtf8Bom removes a leading BOM only', () => {
  assert.equal(stripUtf8Bom('﻿{"a":1}'), '{"a":1}');
  assert.equal(stripUtf8Bom('{"a":1}'), '{"a":1}');
  assert.equal(stripUtf8Bom(42), 42);
});

test('M5B-2 all 27 MCP tools dispatch to real domains via registry and HTTP', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m5b-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m5b-repo-'));
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    for (const [i, goal] of ['alpha', 'beta'].entries()) {
      facade.runTask({ projectId: 'p5b', subjectId: `s${i}`, receiptId: `r${i}`, goal, action: { type: 'noop' } });
    }
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    const registry = createMcpRegistry({ facade });
    assert.equal(INV.length, 27);
    assert.equal(INV.every((x) => x.behaviorVerified === true), true);
    assert.deepEqual(registry.list().tools.map((t) => t.name).sort(), NAMES);

    const results = {};
    for (const name of NAMES) {
      const args = name === 'ingest_to_logic' ? { rootDir: repo } : { projectId: 'p5b' };
      const direct = registry.call(name, args);
      const res = await (await fetch(`${base}/api/mcp/call`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }),
      })).json();
      assert.equal(direct.ok, true, `${name} registry ok`);
      assert.equal(res.ok, true, `${name} http ok`);
      assert.equal(res.result.tool, name);
      assert.equal(res.result.domainKind, direct.result.domainKind);
      results[name] = res.result;
    }

    const dims = new Set(Object.values(results).map((r) => r.dimension));
    assert.deepEqual([...dims].sort(), ['C', 'E', 'G', 'I', 'L', 'O', 'P', 'S', 'T']);

    const kinds = Object.values(results).map((r) => r.domainKind);
    assert.equal(new Set(kinds).size, 27, 'every tool has a distinct domainKind');

    const shape = (n) => Object.keys(results[n]).filter((k) => !['tool', 'dimension', 'domainKind'].includes(k)).sort().join(',');
    const picks = ['guard', 'five_d_locate', 'belief_digest_status', 'conduit_net_status', 'shift_board_status', 'handoff', 'world_health'];
    assert.equal(new Set(picks.map(shape)).size, picks.length, 'domain-specific field sets differ');
    assert.equal(results.guard.verdict.allow, true);
    assert.equal(results.cage_morph_eval.table.length, 4);
    assert.ok(Array.isArray(results.five_d_locate.frontier));
    assert.ok('metrics' in results.belief_digest_status);
    assert.ok('reynolds' in results.shift_board_status);
    assert.ok('conservationOk' in results.handoff);
    assert.equal(results.ingest_to_logic.fileCount >= 1, true);
  } finally {
    await srv.stop?.();
    facade.close?.();
    fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('M5B-3 counterfactuals for B1-B4: real args consumed, one shared gate, 9-dimension production trace', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-m5b-cf-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG });
  try {
    const registry = createMcpRegistry({ facade });
    const call = (name, args) => registry.call(name, args).result;
    const act = (capability, reversibility, extra = {}) => ({ capability, target: 'x', reversibility, ...extra });

    // 1) duplicate + conflicting cases on the same coordinate must compress to L2 and fork to L3
    const mk = (id, outcome, contextKey) => ({ id, cue: 'disk', action: 'atomic', outcome, contextKey, evidenceRef: `ev-${id}` });
    const cases = [mk('a', 'ok', 'ssd'), mk('b', 'ok', 'ssd'), mk('c', 'fail', 'readonly')];
    const coh = call('del_coherence_check', { projectId: 'cf', cases });
    assert.ok(coh.compression.l2 >= 1 && coh.compression.l3 >= 1, JSON.stringify(coh.compression));
    assert.equal(call('redescribe_logic', { projectId: 'cf', cases }).caseCount, 3);

    // 2) one production gate: local_write allowed, write denied, confirmToken shared with runTask
    assert.equal(call('guard', { action: act('local_write', 'R0') }).verdict.allow, true);
    assert.equal(call('guard', { action: act('write', 'R0') }).verdict.allow, false);
    const tok = act('local_write', 'R2', { confirmToken: 'tok-shared' });
    assert.equal(call('guard', { action: tok }).verdict.allow, true);
    // W1-1: guard is a pure verdict; the token is consumed only by the first committed runTask, then replay is refused.
    const first = facade.runTask({ projectId: 'cf', subjectId: 's', receiptId: 'rr0', branchId: 'b-tok', goal: 'g', action: tok });
    assert.equal(first.ok, true, JSON.stringify(first));
    const replay = facade.runTask({ projectId: 'cf', subjectId: 's', receiptId: 'rr', goal: 'g', action: tok });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'REPLAYED_CONFIRM_TOKEN');

    // 3) umwelt_plan consumes the supplied adjacency
    const cut = call('umwelt_plan', { adjacency: { a: ['b'], b: [], c: ['d'] }, start: 'a', goal: 'd' });
    const conn = call('umwelt_plan', { adjacency: { a: ['b'], b: ['c'], c: ['d'] }, start: 'a', goal: 'd' });
    assert.equal(cut.reachable, false);
    assert.equal(conn.reachable, true);

    // 4) production runTask schedules all nine dimensions
    const run = facade.runTask({ projectId: 'cf', subjectId: 's', receiptId: 'r9', branchId: 'b-9', goal: 'g', action: act('local_write', 'R0') });
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.equal(run.trace.order.length, 9);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true });
  }
});
