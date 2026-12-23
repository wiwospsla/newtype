// Tests for Scoped Learning Loop & Minimum Viable Autonomous Engineer Brain (L2 self-check / self-needs / gated distill)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScopedLearningStore } from '../runtime/scoped_learning_loop.mjs';
import { createEngineerBrainStore, computeSubsumptionLadder } from '../runtime/engineer_brain.mjs';
import { buildUnifiedEgoDirective } from '../runtime/cognitive_spine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = { keyId: 'k-brn', secret: 'engineer-brain-secret-0123456789abc', scopes: ['read', 'write'] };

test('SCOPED-LOOP-1 recalls in matching domain, blocks cross-context bleed, and narrows boundary on misuse', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-sll-'));
  try {
    const store = createScopedLearningStore(d);
    const d1 = store.distill({
      ruleId: 'ui_scroll_top',
      rule: '切换对话内容时强制 scrollTop = 0 防止截断开头',
      boundary: 'ui_layout',
      triggers: ['截断', '对话框'],
      evidenceRef: 'ev_ch38_scroll',
    });
    assert.equal(d1.ok, true);

    // Same domain -> recalled!
    const okRec = store.recall({ text: 'UI 对话框布局又被截断了', boundary: 'ui_layout' });
    assert.equal(okRec.recalled.length, 1);
    assert.equal(okRec.blockedCrossContext.length, 0);

    // Different domain (sqlite persistence) -> BLOCKED! (prevents wrong-place reuse)
    const blkRec = store.recall({ text: 'sqlite 数据库迁移结果被截断', boundary: 'persistence_db' });
    assert.equal(blkRec.recalled.length, 0);
    assert.equal(blkRec.blockedCrossContext.length, 1);

    // Record misapplication -> rule preserved, boundary narrowed, verdict = WRONG_CONTEXT_NOT_RULE_FLAW
    const mis = store.recordMisapplication({
      ruleId: 'ui_scroll_top',
      actualBoundary: 'persistence_db',
      reason: '把 UI 滚动经验套到数据库查询上',
      narrowToBoundary: 'ui_layout',
    });
    assert.equal(mis.ok, true);
    assert.equal(mis.verdict, 'WRONG_CONTEXT_NOT_RULE_FLAW');
    assert.equal(mis.rulePreserved, true);

    // Directive injected into /v1 proxy includes scoped recall line
    const dir = buildUnifiedEgoDirective({
      dataDir: d, repoRoot: ROOT, pid: 'sll-p', latestUtterance: 'UI 对话框又被截断了',
    });
    assert.ok(dir.includes('作用域召回'));
    assert.ok(dir.includes('scrollTop = 0'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('BRAIN-1 rejects unverified guesses, promotes evidence-backed fixes, and synthesizes autoBacklog on tick', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-brn-'));
  try {
    const brain = createEngineerBrainStore(d);
    const rej = brain.observe({
      kind: 'test_fail', symptom: '门禁报错 fan-out 超限', fixRule: '随便删掉 import', verified: false,
    });
    assert.equal(rej.ok, true);
    assert.equal(rej.rejectedReason, 'MISSING_VERIFICATION_EVIDENCE');
    assert.equal(rej.distilled, null);

    const acc = brain.observe({
      kind: 'test_fail', symptom: '门禁报错 fan-out 超限',
      fixRule: '新逻辑外提到独立模块并经统一脊柱转发', verified: true, evidenceRef: 'ev_gate_ch42',
    });
    assert.equal(acc.ok, true);
    assert.ok(acc.distilled && acc.distilled.ok);

    const t = brain.tick({
      repoRoot: ROOT,
      contradictions: ['A_VS_B'],
      maturity: { label: 'L3', gaps: [{ id: 'extension_seams', name: '第二实现替换' }] },
      baselineDrift: { drifted: true, driftScore: 0.4, missingTaboos: ['no_cut'] },
    });
    assert.equal(t.ok, true);
    assert.equal(t.readiness.level, 'L2_VIABLE_ENGINEER');
    assert.equal(t.autoBacklog.length, 3);
    assert.equal(t.autoBacklog[0].priority, 'P0');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('BRAIN-2 HTTP routes /api/ego/learning-* & /api/ego/brain/* work end-to-end', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-brn-http-'));
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  const { port } = await srv.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const dist = await (await fetch(`${base}/api/ego/learning-distill`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rule: '修改代理前先检查去重和空上下文透传', boundary: 'proxy_llm', triggers: ['代理'] }),
    })).json();
    assert.equal(dist.ok, true);

    const obs = await (await fetch(`${base}/api/ego/brain/observe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symptom: '代理 401 报错', fixRule: '检查 Bearer Key', verified: true, evidenceRef: 'ev_401' }),
    })).json();
    assert.equal(obs.ok, true);
    assert.ok(obs.distilled && obs.distilled.ok);

    const tk = await (await fetch(`${base}/api/ego/brain/tick`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'brn-p' }),
    })).json();
    assert.equal(tk.ok, true);
    assert.equal(tk.readiness.level, 'L2_VIABLE_ENGINEER');
    assert.ok(tk.ladder && tk.ladder.schema === 'newtype.subsumption_ladder.v1');
    assert.ok(tk.learningSummary.ruleCount >= 2);

    const blk = await (await fetch(`${base}/api/ego/ladder?projectId=brn-p&proposedLayer=3`)).json();
    assert.equal(blk.ok, true);
    assert.equal(blk.jumpCheck.allowed, false);
    assert.equal(blk.jumpCheck.code, 'JUMP_STEP_BLOCKED');

    const unit = computeSubsumptionLadder({
      gatesPassed: true, ruleCount: 26, recallCount: 1, blockedCount: 1, heartbeatCount: 2,
      openDebts: [], contradictions: [], baselineDrift: { drifted: false }, proposedLayer: 3,
    });
    assert.equal(unit.currentLayer, 3);
    assert.equal(unit.jumpCheck.allowed, true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
