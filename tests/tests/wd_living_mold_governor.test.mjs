// W-D Blue-Team Falsification Suite: Living Mold Governor (Modulator) + Dynamic Banner Project Fix + Dead Code Removal
//   WD-1: modulateLivingMold generates distinct molds for different intents (operations / diagnose / wish_ledger),
//         each carrying { moldId, mappingCondition, tools, requiredToolIds, reopenTrigger }; dead buildCompanyDesk is gone!
//   WD-2: evaluateMoldReopen detects multi-cause reopen simultaneously: intent drift + missing/disabled required tool +
//         mismatch threshold + expiry (now >= expiresAt), returning ALL matching reasons without masking.
//   WD-3: Wired through real production facade.projectUi({ command: 'modulate', ... }) (zero orphans, zero facade.mjs line growth)
//         + public/index.html loadBanner dynamically reads active project ID (no hardcoded projectId=demo!).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Gov from '../runtime/governor_a11y.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-wd-'));

test('WD-1 活模生成器(governor_a11y)：换意图必换活模，携带 mappingCondition/tools/reopenTrigger，且死模具 buildCompanyDesk 已清除', () => {
  assert.equal('buildCompanyDesk' in Gov, false, '闲置死模具 buildCompanyDesk 必须已清理');
  assert.equal(typeof Gov.modulateLivingMold, 'function', 'governor_a11y.mjs 缺少 modulateLivingMold');
  assert.equal(typeof Gov.evaluateMoldReopen, 'function', 'governor_a11y.mjs 缺少 evaluateMoldReopen');

  const mOps = Gov.modulateLivingMold({
    intent: 'operations', viewpoint: 'understand', availableTools: [{ id: 'snapshot', enabled: true }, { id: 'treasury', enabled: true }],
    expiresAt: 2000, now: 1000,
  });
  const mDiag = Gov.modulateLivingMold({
    intent: 'diagnose', viewpoint: 'frugal', availableTools: [{ id: 'chain_audit', enabled: true }, { id: 'residual', enabled: true }],
    expiresAt: 2000, now: 1000,
  });
  assert.notEqual(mOps.moldId, mDiag.moldId, '不同意图必须动态长出不同活模');
  assert.equal(mOps.mappingCondition.intent, 'operations');
  assert.equal(mDiag.mappingCondition.intent, 'diagnose');
  assert.ok(Array.isArray(mOps.requiredToolIds) && mOps.requiredToolIds.length > 0);
  assert.ok(mOps.reopenTrigger && Number.isFinite(mOps.reopenTrigger.maxMismatches));
});

test('WD-2 活模重开多因并发判定(反例Z)：意图变更 + 关键工具禁用 + 失配达阈 + 到期，必须完整返回全部原因', () => {
  const mold = Gov.modulateLivingMold({
    intent: 'operations', viewpoint: 'understand',
    availableTools: [{ id: 'snapshot', enabled: true }, { id: 'treasury', enabled: true }],
    expiresAt: 5000, maxMismatches: 2, now: 1000,
  });

  // 健康条件 -> 无需重开
  const healthy = Gov.evaluateMoldReopen(mold, {
    currentIntent: 'operations',
    availableTools: [{ id: 'snapshot', enabled: true }, { id: 'treasury', enabled: true }],
    mismatchCount: 0, now: 2000,
  });
  assert.equal(healthy.reopen, false);
  assert.deepEqual(healthy.reasons, []);

  // 四因同时触发：意图改为 diagnose + snapshot 被禁用 + mismatchCount=2 + now===expiresAt(5000)
  const stale = Gov.evaluateMoldReopen(mold, {
    currentIntent: 'diagnose',
    availableTools: [{ id: 'snapshot', enabled: false }, { id: 'treasury', enabled: true }],
    mismatchCount: 2, now: 5000,
  });
  assert.equal(stale.reopen, true);
  assert.ok(stale.reasons.includes('INTENT_CHANGED'));
  assert.ok(stale.reasons.includes('REQUIRED_TOOL_UNAVAILABLE'));
  assert.ok(stale.reasons.includes('MISMATCH_THRESHOLD_REACHED'));
  assert.ok(stale.reasons.includes('MOLD_EXPIRED'));
});

test('WD-3 生产 facade.projectUi 活模接入(零孤岛) + public/index.html 横幅不再写死 projectId=demo', () => {
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    const out = facade.projectUi({
      command: 'modulate', projectId: 'p-wd3', intent: 'wish_ledger',
      availableTools: [{ id: 'wish_preview', enabled: true }, { id: 'snapshot', enabled: true }],
    });
    assert.equal(out.ok, true);
    assert.ok(out.mold && out.mold.mappingCondition.intent === 'wish_ledger');
    assert.equal(out.reopenCheck.reopen, false);
  } finally {
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('/api/ui/snapshot?projectId=demo'), false, 'index.html 横幅严禁再写死 projectId=demo');
});
