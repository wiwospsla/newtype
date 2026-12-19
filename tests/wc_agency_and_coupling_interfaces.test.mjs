// W-C Blue-Team Falsification Suite: Unified Position-Agency Commitment Slip & Four Coupling Interfaces
//   WC-1: Unified Commitment Slip + 3-line rationale (basisX / excludedY / falsifierZ == invalidationCondition, maxLoss > 0):
//         single schema serving both Commitment & Rationale views, deep-frozen, rejects missing/blank fields or non-positive maxLoss.
//   WC-2: Three-Color Coupling Signal Gate (emitter only, never punishes or takes over):
//         strictly binds to slip.maxLoss (no default maxLoss=1 masking!), priority RED > YELLOW > GREEN > STEADY;
//         invalid numeric inputs fail closed; RED routes to CALIBRATION_ZONE (no penalty); YELLOW never hard-stops;
//         GREEN outputs structured reuseCondition (with expiresAt & invalidatedBy, never bare pass:true).
//   WC-3: Calibration Zone Attribution (outputs ONLY modelUpdate & constraintUpdate, rejects embedded action commands)
//         + full production wiring through facade (zero orphans, zero facade.mjs line growth!).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCommitmentSlip } from '../runtime/behavior.mjs';
import { evaluateCouplingGate, recordCalibrationAttribution } from '../runtime/institution_pulse.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-wc-'));

test('WC-1 承诺单与职位能动性三行留痕合一(behavior)：单源双视图深冻结，拒空白与非法 maxLoss', () => {
  // 1) 非法 maxLoss <= 0 或缺失三行留痕 -> 硬拒 INCOMPLETE_COMMITMENT_SLIP
  const badLoss = createCommitmentSlip({
    bet: 'try_cache', basisX: 'read_trace:12', excludedY: 'no_full_scan', falsifierZ: 'stale_hit>0', maxLoss: 0,
  });
  assert.equal(badLoss.ok, false);
  assert.equal(badLoss.code, 'INCOMPLETE_COMMITMENT_SLIP');

  const badBlank = createCommitmentSlip({
    bet: 'try_cache', basisX: '  ', excludedY: 'no_full_scan', falsifierZ: 'stale_hit>0', maxLoss: 10,
  });
  assert.equal(badBlank.ok, false);

  // 2) 合法一次填写 -> 同时满足承诺视图(bet/invalidationCondition/maxLoss)与留痕视图(basisX/excludedY/falsifierZ)
  const good = createCommitmentSlip({
    bet: 'try_cache', basisX: 'read_trace:12', excludedY: 'no_full_scan', falsifierZ: 'stale_hit>0', maxLoss: 0.2,
  });
  assert.equal(good.ok, true);
  assert.equal(good.slip.invalidationCondition, 'stale_hit>0', 'falsifierZ 与 invalidationCondition 必须同源');
  assert.equal(good.slip.falsifierZ, 'stale_hit>0');
  assert.equal(good.slip.maxLoss, 0.2);
  assert.equal(Object.isFrozen(good.slip), true);
});

test('WC-2 三色信号闸门(institution_pulse)：严绑原承诺 maxLoss、优先级 RED>YELLOW>GREEN>STEADY、只发信号不接管不惩罚', () => {
  const slip = createCommitmentSlip({
    bet: 'try_cache', basisX: 'trace:1', excludedY: 'no_rewrite', falsifierZ: 'err>0', maxLoss: 0.2,
  }).slip;

  // 反例 Z：即使 consecutiveClean=3，但 loss=0.5 > slip.maxLoss(0.2) -> 必须 RED(绝不得因默认 maxLoss=1 误升 GREEN！)
  const red = evaluateCouplingGate({ slip, loss: 0.5, repeatErrors: 0, consecutiveClean: 3, cleanThreshold: 3 });
  assert.equal(red.ok, true);
  assert.equal(red.color, 'RED');
  assert.equal(red.route, 'CALIBRATION_ZONE');
  assert.equal(red.punitive, false, '红灯只转校准区复盘，绝不顺手惩罚');

  // 边界值：loss === slip.maxLoss (0.2) 或 repeatErrors >= 2 -> YELLOW 且不强停(hardStop:false)
  const yellow = evaluateCouplingGate({ slip, loss: 0.2, repeatErrors: 0, consecutiveClean: 0, cleanThreshold: 3 });
  assert.equal(yellow.ok, true);
  assert.equal(yellow.color, 'YELLOW');
  assert.equal(yellow.hardStop, false, '黄灯只发重校准信号，绝不强停');

  // GREEN：连续达标且低损失 -> 产出结构化 reuseCondition(含 expiresAt 与 invalidatedBy，绝无布尔 pass)
  const green = evaluateCouplingGate({
    slip, loss: 0, repeatErrors: 0, consecutiveClean: 3, cleanThreshold: 3,
    reuseTtlMs: 3600_000, invalidatedBy: ['schema_changed'],
  });
  assert.equal(green.ok, true);
  assert.equal(green.color, 'GREEN');
  assert.ok(green.reuseCondition && Number.isFinite(green.reuseCondition.expiresAt));
  assert.deepEqual(green.reuseCondition.invalidatedBy, ['schema_changed']);
  assert.equal('pass' in green.reuseCondition, false, '绿灯禁止存裸布尔 pass');

  // 非法输入(缺 slip / NaN loss / 负计数) -> fail-closed 绝不落入 GREEN
  const bad = evaluateCouplingGate({ loss: Number.NaN, consecutiveClean: 5 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'INVALID_GATE_INPUT');
});

test('WC-3 校准区只产判据修正(禁直产行动) + 生产 facade 全链路贯通(零孤岛)', () => {
  // 1) 校准区归因若夹带行动指令 action -> 硬拒 CALIBRATION_MUST_NOT_ACT
  const badAttr = recordCalibrationAttribution({
    source: 'RED_GATE', signal: 'RED', rootCause: 'cache_stale',
    modelUpdate: 'mark_cache_volatile', constraintUpdate: 'lower_ttl', action: 'delete_files',
  });
  assert.equal(badAttr.ok, false);
  assert.equal(badAttr.code, 'CALIBRATION_MUST_NOT_ACT');

  // 2) 通过生产 facade 完整走通：立承诺单 -> 评三色闸门 -> 记校准区归因
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const s = facade.issueCommitmentSlip({
      bet: 'probe_api', basisX: 'doc:v2', excludedY: 'no_blind_write', falsifierZ: 'http_500', maxLoss: 1,
    });
    assert.equal(s.ok, true);
    const g = facade.evaluateCouplingGate({ slip: s.slip, loss: 2, repeatErrors: 2, consecutiveClean: 0 });
    assert.equal(g.ok, true);
    assert.equal(g.color, 'RED');
    const c = facade.recordCalibrationAttribution({
      source: 'RED_GATE', signal: g.color, rootCause: 'upstream_500',
      modelUpdate: 'mark_endpoint_flaky', constraintUpdate: 'add_backoff_bound',
    });
    assert.equal(c.ok, true);
    assert.equal(c.entry.modelUpdate, 'mark_endpoint_flaky');
    assert.equal(c.entry.constraintUpdate, 'add_backoff_bound');
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
