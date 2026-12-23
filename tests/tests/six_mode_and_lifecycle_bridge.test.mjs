// RED test: 6-mode self-awareness (CORRECT integrated into runtime/sop_machine.mjs),
// broken-promise detection, theory-wiring check, and cross-repo lifecycle contract alignment (Z1-Z4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CORRECT,
  COGNITIVE_MODES,
  MODE_CONTRACTS,
  detectModeTransition,
  assertTurnPromiseFulfilled,
  checkLifecycleContract,
  createCognitiveModeMachine,
} from '../runtime/sop_machine.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CONTRACT = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'lifecycle_contract.json'), 'utf8'));

test('SIX-MODE-Z1 CORRECT is wired into COGNITIVE_MODES, failure forces CORRECT, and unverified fix stays locked in CORRECT', () => {
  assert.equal(CORRECT, 'CORRECT');
  assert.equal(COGNITIVE_MODES.length, 6);
  assert.ok(COGNITIVE_MODES.includes('CORRECT'));
  assert.equal(MODE_CONTRACTS.CORRECT.exit, 'verifiedFix');

  // Failure in AUDIT MUST enter CORRECT
  assert.equal(detectModeTransition({ mode: 'AUDIT' }, { failed: true }), 'CORRECT');
  // Ready signal alone while in CORRECT MUST NOT bypass verifiedFix!
  assert.equal(detectModeTransition({ mode: 'CORRECT' }, { ready: true }), 'CORRECT');
  // Only verifiedFix unlocks CORRECT -> AUDIT
  assert.equal(detectModeTransition({ mode: 'CORRECT' }, { verifiedFix: true }), 'AUDIT');
  // Broken promise also forces CORRECT
  assert.equal(detectModeTransition({ mode: 'COMMIT' }, { brokenPromise: true }), 'CORRECT');
  // Normal flow
  assert.equal(detectModeTransition({ mode: 'AUDIT' }, { passed: true }), 'REFLECT');
  assert.equal(detectModeTransition({ mode: 'COMMIT' }, { actionReceipt: 'rc-1' }), 'AUDIT');
  assert.equal(detectModeTransition({ mode: 'EXPLORE' }, { ready: true }), 'COMMIT');
  assert.equal(detectModeTransition({ mode: 'EXPLORE' }, { blocked: true }), 'SUSPEND');

  // Machine supports escalating directly to CORRECT with reason
  const cm = createCognitiveModeMachine();
  const esc = cm.enterCorrect('audit_failed');
  assert.equal(esc.ok, true);
  assert.equal(esc.mode, 'CORRECT');
});

test('PROMISE-Z2 verbal commitment without tool receipt triggers BROKEN_PROMISE', () => {
  const bad = assertTurnPromiseFulfilled({ text: '接下来我立刻开跑这 4 步', toolReceipts: [] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'BROKEN_PROMISE');
  assert.equal(bad.nextMode, 'CORRECT');

  const ok = assertTurnPromiseFulfilled({ text: '接下来我立刻开跑这 4 步', toolReceipts: ['pwsh-call-1'] });
  assert.equal(ok.ok, true);

  const plain = assertTurnPromiseFulfilled({ text: '已核查完成，结果如下。', toolReceipts: [] });
  assert.equal(plain.ok, true);
});

test('LIFECYCLE-Z3/Z4 detects unwired theory docs and cross-repo contract drift', () => {
  // Real NewType contract passes
  const good = checkLifecycleContract(CONTRACT, { baseline: CONTRACT });
  assert.equal(good.ok, true);

  // Z3: theory doc without handler or test fails THEORY_UNWIRED
  const unwired = structuredClone(CONTRACT);
  unwired.theories.push({ id: 'orphan_theory', doc: 'new.txt', stage: 'S2_RED_PROOF', handler: '', test: '', status: 'pending' });
  const z3 = checkLifecycleContract(unwired, { baseline: CONTRACT });
  assert.equal(z3.ok, false);
  assert.equal(z3.code, 'THEORY_UNWIRED');

  // Z4: older version or missing CORRECT mode fails CONTRACT_DRIFT
  const oldVer = { ...CONTRACT, version: 5 };
  assert.equal(checkLifecycleContract(oldVer, { baseline: CONTRACT }).code, 'CONTRACT_DRIFT');
  const droppedMode = { ...CONTRACT, modes: CONTRACT.modes.filter((m) => m !== 'CORRECT') };
  assert.equal(checkLifecycleContract(droppedMode, { baseline: CONTRACT }).code, 'CONTRACT_DRIFT');
});
