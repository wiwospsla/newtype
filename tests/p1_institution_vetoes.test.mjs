import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openJournal, loadProjectState, currentRevision } from '../kernel/journal.mjs';
import { runPipeline } from '../kernel/pipeline.mjs';
import { createWorld, addLayer } from '../kernel/world.mjs';
import { createRawStore } from '../kernel/boundary_codec.mjs';
import { createFractalTree, createEvidenceDag, addEvidenceNode } from '../kernel/fractal_tree.mjs';
import * as S from '../dims/S.mjs';
import { commitProposal, permitFor } from '../kernel/commit.mjs';
import { digestAction } from '../kernel/capability.mjs';
import { createMandateAuthority } from '../kernel/capability.mjs';
import { openSealChannel } from '../kernel/audit_seal_chain.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createBridgeHub } from '../adapters/bridge.mjs';
import { stageAndApplyFileEffect } from '../runtime/outbox_recovery.mjs';

const KEY_CFG = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'data', 'journal_hmac.key'), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'p1-veto-'));
const prop = (n) => ({
  projectId: 'p', subjectId: 's', coord: 'c', expectedRevision: n - 1, receiptId: `r${n}`, patch: { n },
});

test('P1-1 forged or mis-bound gatePermit is rejected by commitProposal', () => {
  const j = openJournal(path.join(tmp(), 'j.sqlite'));
  try {
    const secret = 'S'.repeat(32);
    const good = prop(1);
    const bad = [
      { ...good, gatePermit: { ...permitFor(good, 'other-secret-other-secret-xxxxxx') } },
      { ...good, gatePermit: { ...permitFor({ ...good, receiptId: 'zzz' }, secret) } },
      { ...good, gatePermit: { ...permitFor(good, secret), expiresAt: 1 } },
      { ...good, gatePermit: { permitId: 'x', sig: 'ab' } },
    ];
    for (const b of bad) assert.equal(commitProposal(j, b, { permitSecret: secret }).code, 'INVALID_GATE_PERMIT');
    assert.equal(commitProposal(j, { ...good, gatePermit: permitFor(good, secret) }, { permitSecret: secret }).ok, true);
  } finally {
    j.close();
  }
});

test('P1-2 tampering a middle events row breaks loadProjectState with JOURNAL_SEAL_BROKEN', () => {
  const j = openJournal(path.join(tmp(), 'j.sqlite'));
  try {
    const secret = 'S'.repeat(32);
    for (const n of [1, 2, 3]) {
      const p = prop(n);
      assert.equal(commitProposal(j, { ...p, gatePermit: permitFor(p, secret) }, { permitSecret: secret }).ok, true);
    }
    assert.equal(loadProjectState(j, 'p').revision, 3);
    j.db.prepare("UPDATE events SET patch_json = '{\"n\":99}' WHERE revision = 2").run();
    assert.throws(() => loadProjectState(j, 'p'), /JOURNAL_SEAL_BROKEN/);
  } finally {
    j.close();
  }
});

test('P1-3 seal channel detects a tampered line', () => {
  const file = path.join(tmp(), 'seals.jsonl');
  const ch = openSealChannel(file);
  for (const i of [1, 2, 3]) ch.appendSeal({ table: 'gate_verdict', i, selfAuditNodeId: 'n' });
  assert.equal(ch.verifySealedLog().ok, true);
  assert.equal('update' in ch || 'delete' in ch, false);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  lines[1] = lines[1].replace('"i":2', '"i":7');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const v = ch.verifySealedLog();
  assert.equal(v.ok, false);
  assert.equal(v.code, 'AUDIT_SEAL_BROKEN');
  assert.equal(v.brokenSeq, 2);
});

test('P1-4 bridge rejects missing action.type and outbox rejects missing content', async () => {
  const hub = createBridgeHub();
  assert.equal((await hub.execute({ id: 'b1', action: {} })).code, 'INVALID_ACTION_TYPE');
  assert.equal((await hub.execute({ id: 'b1' })).code, 'INVALID_ACTION_TYPE');
  const j = openJournal(path.join(tmp(), 'j.sqlite'));
  try {
    const r = stageAndApplyFileEffect(j, { effectId: 'e', projectId: 'p', targetPath: path.join(tmp(), 'f.txt') });
    assert.equal(r.code, 'MISSING_CONTENT');
  } finally {
    j.close();
  }
});

test('P1-5 facade.runTask returns real introspection and audit seals verify', () => {
  const f = createRuntimeFacade({ dataDir: tmp(), keyConfig: KEY_CFG });
  try {
    const r = f.runTask({ projectId: 'p5', subjectId: 's', receiptId: 'r1', branchId: 'b1', goal: 'ship p1', lensPatch: { a: 1 } });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(typeof r.introspection, 'object');
    assert.equal(typeof r.introspection.intervened, 'boolean');
    const v = f.verifyAuditSeals();
    assert.equal(v.ok, true);
    assert.equal(v.count, 1);
  } finally {
    f.close();
  }
});

test('P1-6 mandate separates signing from verifying; pipeline holds no secret or issueGatePermit', () => {
  const secret = 'M'.repeat(32);
  const m = createMandateAuthority({ secret });
  assert.deepEqual(Object.keys(m).sort(), ['signPermit', 'verifyPermit']);
  assert.equal('secret' in m, false);
  assert.equal(Object.values(m).some((f) => String(f).includes(secret)), false);
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'kernel', 'pipeline.mjs'), 'utf8');
  assert.equal(/issueGatePermit|permitSecret|permitFor/.test(src), false);
  assert.equal(src.includes('legacyHandles'), false);
  const ctx = { projectId: 'p', receiptId: 'r1', actionDigest: 'd'.repeat(64) };
  const good = m.signPermit(ctx);
  assert.equal(m.verifyPermit(good, ctx).ok, true);
  const forged = [{ ...good, sig: '00'.repeat(32) }, { ...good, receiptId: 'r2' }, { permitId: 'x', sig: 'ab' }];
  for (const f of forged) assert.equal(m.verifyPermit(f, ctx).code, 'INVALID_GATE_PERMIT');
  const other = createMandateAuthority({ secret: 'N'.repeat(32) });
  assert.equal(other.verifyPermit(good, ctx).code, 'INVALID_GATE_PERMIT');
  const j = openJournal(path.join(tmp(), 'j.sqlite'));
  try {
    const p = prop(1);
    const permit = m.signPermit({ projectId: p.projectId, receiptId: p.receiptId, actionDigest: digestAction(p) });
    const forgedP = { ...p, gatePermit: { ...permit, sig: '00'.repeat(32) } };
    assert.equal(commitProposal(j, forgedP, { verifyPermit: m.verifyPermit }).code, 'INVALID_GATE_PERMIT');
    assert.equal(commitProposal(j, { ...p, gatePermit: permit }, { verifyPermit: m.verifyPermit }).ok, true);
  } finally {
    j.close();
  }
  // No fallback issuer: without both handles the pipeline fails closed at the gate with zero ledger growth.
  const jp = openJournal(path.join(tmp(), 'pm.sqlite'));
  try {
    const world = addLayer(createWorld({ projectId: 'p-x', subjectId: 'u1' }), { layerId: 'L1', kind: 'fact', entities: { x: 0 } });
    const dag = createEvidenceDag();
    addEvidenceNode(dag, { id: 'P1', version: 1, supportGroups: [] });
    const base = {
      authorizedWriteKeys: ['x'],
      journal: jp, rawStore: createRawStore(), world, dag, tree: createFractalTree({ rootGoal: 'g', gate: ['read'] }),
      codec: { id: 'json', decode: (x) => JSON.parse(x), encode: (o) => JSON.stringify(o) },
      serverAllowedGate: ['read'], outboundPolicy: { forbiddenKeys: [] }, operators: [S.asSOperator()],
      providers: { ig: () => [{ capabilityId: 'dim-S', metricKind: 'IG', rawValue: 0.9, unit: 'bit', evidenceRef: 'P1', servesRootGoal: true, metrics: { P: 0.9, C: 0.9 } }] },
    };
    const raw = JSON.stringify({ receiptId: 'r1', branchId: 'b1', goal: 'g', lensPatch: { x: 1 } });
    for (const extra of [{}, { issuePermit: m.signPermit }, { verifyPermit: m.verifyPermit }]) {
      const before = currentRevision(jp, 'p-x');
      const r = runPipeline(raw, { ...base, ...extra });
      assert.equal(r.ok, false);
      assert.equal(r.failedStage, 'gate');
      assert.equal(r.code, 'PERMIT_AUTHORITY_MISSING');
      assert.equal(currentRevision(jp, 'p-x'), before);
    }
  } finally {
    jp.close();
  }
});
