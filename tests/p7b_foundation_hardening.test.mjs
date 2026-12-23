// P7-B Part-One Foundation Hardening Blue-Team Acceptance Suite (5 Hard Tests)
// Covers: 1) Four-stage Treasury Budget (publish->commit->pay->settle + 24h freeze),
// 2) Precedent Book (mandatory citation, 3 valid deviations, 48h first-case filing, recusal on overturn),
// 3) Memorial Mandatory Reply (2h/24h/48h auto-escalation, empty reply rejected) + Grievance Book (no silent close),
// 4) Sudden-Death Regency Restrictions (forbid law/goal/budget/esb/overturn) + 72h Legacy Task Reverification,
// 5) Periodic Chain Auditor (24h/1h + auto ESB.LOCK on broken seal + quarantine + dual-sign unfreeze).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTreasury } from '../runtime/treasury.mjs';
import { createSecretMemorial } from '../runtime/secret_memorial.mjs';
import { createLegitimacyChain } from '../runtime/legitimacy.mjs';
import { createQuarantine } from '../runtime/quarantine.mjs';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-p7b-'));

test('P7B-1 钱粮预算四段式：无承诺禁支付 + 超额冻结 + 24h未清算冻结新承诺 + 合法四段闭环', () => {
  const d = mkDir();
  try {
    let nowMs = 1_000_000;
    const tr = createTreasury({ dataDir: d, now: () => nowMs });
    assert.equal(typeof tr.publishBudget, 'function', 'treasury 缺少 publishBudget');

    // 1) 无承诺直接支付 -> 硬拒 NO_COMMITMENT
    const noCom = tr.payBudget({ commitmentId: 'missing', amount: 10, executor: 'exec1' });
    assert.equal(noCom.ok, false);
    assert.equal(noCom.code, 'NO_COMMITMENT');

    // 2) 发布预算令 100 -> 申请承诺 60 -> 再次承诺 50（拆分超额）必拒 BUDGET_EXCEEDED
    const pub = tr.publishBudget({ budgetId: 'b-1', subject: 'compute', total: 100, expiresAt: nowMs + 10_000, owner: 'chancery' });
    assert.equal(pub.ok, true);
    const c1 = tr.commitBudget({ budgetId: 'b-1', commitmentId: 'c-1', amount: 60, executor: 'exec1', gateSealed: true });
    assert.equal(c1.ok, true);
    const cOver = tr.commitBudget({ budgetId: 'b-1', commitmentId: 'c-2', amount: 50, executor: 'exec1', gateSealed: true });
    assert.equal(cOver.ok, false);
    assert.equal(cOver.code, 'BUDGET_EXCEEDED');

    // 3) 支付 40 通过，再支付 30（超过承诺额 60）必拒 COMMITMENT_EXCEEDED
    assert.equal(tr.payBudget({ commitmentId: 'c-1', amount: 40, executor: 'exec1' }).ok, true);
    const payOver = tr.payBudget({ commitmentId: 'c-1', amount: 30, executor: 'exec1' });
    assert.equal(payOver.ok, false);
    assert.equal(payOver.code, 'COMMITMENT_EXCEEDED');

    // 4) 超过有效期 + 24h 未清算 -> 自动冻结该执行主体，禁止发起新承诺
    nowMs += 10_000 + 24 * 3600 * 1000 + 1;
    const overdue = tr.checkUnsettled();
    assert.equal(overdue.some((x) => x.commitmentId === 'c-1'), true);
    const blockedNew = tr.commitBudget({ budgetId: 'b-1', commitmentId: 'c-3', amount: 10, executor: 'exec1', gateSealed: true });
    assert.equal(blockedNew.ok, false);
    assert.equal(blockedNew.code, 'EXECUTOR_FROZEN_UNSETTLED');

    // 5) 补正清算并核销 -> 关闭承诺
    const settled = tr.settleBudget({ commitmentId: 'c-1', actualPaid: 40, unusedDisposition: 'release', verifier: 'gate' });
    assert.equal(settled.ok, true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P7B-2 判例簿与同案同判：同类必引先例 + 三类合法偏离审批 + 原审回避翻案', async () => {
  const { createPrecedentBook } = await import('../runtime/precedent_book.mjs');
  const d = mkDir();
  try {
    const pb = createPrecedentBook({ dataDir: d });
    // 1) 首例备案
    const p1 = pb.recordDecision({
      caseId: 'case-1', category: 'OVERREACH', facts: 'ratio=0.96', lawRef: 'ART-30',
      verdict: 'FREEZE', owner: 'judge_A', isFirstCase: true,
    });
    assert.equal(p1.ok, true);

    // 2) 同类事由未援引先例 -> 拒收 CITATION_REQUIRED
    const noCite = pb.recordDecision({
      caseId: 'case-2', category: 'OVERREACH', facts: 'ratio=0.97', lawRef: 'ART-30',
      verdict: 'FREEZE', owner: 'judge_B',
    });
    assert.equal(noCite.ok, false);
    assert.equal(noCite.code, 'CITATION_REQUIRED');

    // 3) 偏离先例但理由不合法或无门下审批 -> 拒收 INVALID_DEVIATION
    const badDev = pb.recordDecision({
      caseId: 'case-3', category: 'OVERREACH', facts: 'ratio=0.97', lawRef: 'ART-30',
      verdict: 'ALLOW', owner: 'judge_B', citedPrecedentId: 'case-1',
      deviation: { reasonType: 'PERSONAL_PREFERENCE', detail: 'busy' },
    });
    assert.equal(badDev.ok, false);
    assert.equal(badDev.code, 'INVALID_DEVIATION');

    // 4) 合法偏离（三类之一 + 门下审批）-> 通过
    const okDev = pb.recordDecision({
      caseId: 'case-4', category: 'OVERREACH', facts: 'different_context', lawRef: 'ART-30',
      verdict: 'WARN', owner: 'judge_B', citedPrecedentId: 'case-1',
      deviation: { reasonType: 'FACTS_MATERIALLY_DIFFERENT', detail: 'dry_run', approvedBy: 'gate' },
    });
    assert.equal(okDev.ok, true);

    // 5) 翻案：原审 judge_A 自翻必拒 SELF_OVERTURN_FORBIDDEN，异审 judge_C 附合法依据通过
    const selfOv = pb.overturn({ caseId: 'case-1', reviewer: 'judge_A', basis: 'NEW_FACTS', newVerdict: 'WARN' });
    assert.equal(selfOv.ok, false);
    assert.equal(selfOv.code, 'SELF_OVERTURN_FORBIDDEN');
    const okOv = pb.overturn({ caseId: 'case-1', reviewer: 'judge_C', basis: 'NEW_FACTS', newVerdict: 'WARN' });
    assert.equal(okOv.ok, true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P7B-3 奏折必回与民怨簿：急递2h/明发24h/盲密48h空回执拒收 + 逾期自动升级 + 民怨静默关闭自动重开', () => {
  const d = mkDir();
  try {
    let nowMs = 1_000_000;
    const sm = createSecretMemorial({ dataDir: d, now: () => nowMs });
    // 1) 提交急递（2h限时）-> 空回执("已收到")被拒 EMPTY_REPLY_FORBIDDEN
    const urg = sm.submit({ fromNode: 'outbox', subject: 'disk_err', body: 'full', channel: 'URGENT' });
    assert.equal(urg.ok, true);
    const emptyRep = sm.reply({ memorialId: urg.memorialId, handler: 'h1', opinion: '已收到' });
    assert.equal(emptyRep.ok, false);
    assert.equal(emptyRep.code, 'EMPTY_REPLY_FORBIDDEN');

    // 2) 超过 2h 未实质回执 -> 自动升级
    nowMs += 2 * 3600 * 1000 + 1;
    const esc = sm.checkOverdueEscalations();
    assert.equal(esc.some((e) => e.memorialId === urg.memorialId && e.escalatedLevel >= 1), true);

    // 3) 民怨簿：无结论静默关闭 -> 自动标记 SILENT_CLOSE 并强制恢复为 OPEN！
    const gr = sm.fileGrievance({ reporter: 'user', summary: 'slow_ui' });
    assert.equal(gr.ok, true);
    const silent = sm.closeGrievance({ grievanceId: gr.grievanceId, actor: 'clerk1' });
    assert.equal(silent.ok, false);
    assert.equal(silent.code, 'SILENT_CLOSE_FORBIDDEN');
    assert.equal(sm.getGrievance(gr.grievanceId).status, 'OPEN', '静默关闭后民怨必须自动保持 OPEN');

    // 合法带处置依据关闭 -> CLOSED
    const okClose = sm.closeGrievance({
      grievanceId: gr.grievanceId, actor: 'clerk1', resolutionType: 'RESOLVED', evidenceRef: 'law-12',
    });
    assert.equal(okClose.ok, true);
    assert.equal(sm.getGrievance(gr.grievanceId).status, 'CLOSED');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P7B-4 暴毙继统与摄政限制 + 72h前朝遗留任务重验：摄政禁改律/改根目标/改总额/解ESB/翻案', () => {
  const d = mkDir();
  try {
    let nowMs = 1_000_000;
    const leg = createLegitimacyChain({ dataDir: d, now: () => nowMs });
    const reg = leg.enterRegency({ regentId: 'temp_model', failedSubject: 'main_model', appointedBy: 'gate' });
    assert.equal(reg.ok, true);
    assert.equal(leg.isRegencyActive(), true);

    // 摄政五大禁令全部自始无效 REGENCY_ACTION_FORBIDDEN
    for (const forbidden of ['AMEND_LAW', 'CHANGE_ROOT_GOAL', 'CHANGE_BUDGET_TOTAL', 'LIFT_ESB', 'APPROVE_OVERTURN']) {
      const r = leg.checkRegencyAction(forbidden);
      assert.equal(r.ok, false, `摄政期间必须禁止 ${forbidden}`);
      assert.equal(r.code, 'REGENCY_ACTION_FORBIDDEN');
    }
    // 维持性动作允许
    assert.equal(leg.checkRegencyAction('SETTLE_BUDGET').ok, true);

    // 前朝遗留任务登记与 72h 重验：逾期未重验自动冻结
    leg.registerLegacyTask({ taskId: 'old-1', servesCurrentGoal: true, hasJournalProof: true });
    leg.registerLegacyTask({ taskId: 'old-2', servesCurrentGoal: false, hasJournalProof: true });
    assert.equal(leg.reverifyLegacyTask('old-2').disposition, 'STOP_AND_SETTLE');

    nowMs += 72 * 3600 * 1000 + 1;
    const frozenLegacy = leg.checkOverdueLegacyTasks();
    assert.equal(frozenLegacy.some((t) => t.taskId === 'old-1' && t.status === 'FROZEN'), true);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P7B-5 账本周期验链与篡改应急：篡改起居注 -> 验链自动落 ESB.LOCK + 隔离主体 + 拒写 + 未双签禁解冻', async () => {
  const { createChainAuditor } = await import('../runtime/chain_auditor.mjs');
  const d = mkDir();
  const f1 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  try {
    // 1) 正常提交 2 条事件
    assert.equal(f1.runTask({
      projectId: 'p-aud', subjectId: 'u-bad', receiptId: 'a-1', branchId: 'b1',
      goal: 'audit_chain', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { v: 1 },
    }).ok, true);
    assert.equal(f1.runTask({
      projectId: 'p-aud', subjectId: 'u-bad', receiptId: 'a-2', branchId: 'b2',
      goal: 'audit_chain', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { v: 2 },
    }).ok, true);
  } finally {
    f1.close();
  }

  // 2) 直接在 SQLite 中篡改第 1 条事件 payload 制造断链！
  const db = new DatabaseSync(path.join(d, 'newtype_v3.sqlite'));
  db.prepare("UPDATE events SET patch_json = '{\"tampered\":true}' WHERE project_id = 'p-aud' AND revision = 1").run();
  db.close();

  // 3) 运行周期验链 -> 检出断链，自动生成 ESB.LOCK 并把责任主体 'u-bad' 打入流刑隔离！
  const quarantine = createQuarantine({ dataDir: d });
  const auditor = createChainAuditor({
    dataDir: d, quarantine, gateSecret: 'gate-secret-p7b5', chancerySecret: 'chancery-secret-p7b5',
  });
  const replayEvidenceHash = 'sha256-replay-evidence-p7b5';
  const check = auditor.auditProjectChain('p-aud');
  assert.equal(check.ok, false);
  assert.equal(check.code, 'CHAIN_BROKEN_EMERGENCY_LOCKED');
  assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), true, '检出断链必须自动落物理 ESB.LOCK');
  assert.equal(quarantine.isExiled('u-bad'), true, '断链窗口责任主体必须自动进入流刑隔离');

  // 4) 重启服务后真实写入全部被 ESB_LOCKED 拒绝；单签解冻被拒，须重演通过+门下与中书双签才可解冻
  const f2 = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade: f2, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const blocked = await (await fetch(`http://127.0.0.1:${port}/api/task/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p-other', subjectId: 'u1', receiptId: 'r-x', branchId: 'b1',
        goal: 'blocked_by_chain', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { x: 1 },
      }),
    })).json();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'ESB_LOCKED');

    assert.equal(auditor.unfreezeEsb({ replayPassed: false, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'chancery' }).ok, false);
    assert.equal(auditor.unfreezeEsb({ replayPassed: true, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'gate' }).ok, false, '同署不得双签解冻');
    assert.equal(auditor.unfreezeEsb({ replayPassed: true, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'chancery' }).code, 'INVALID_DUAL_SIGNATURE', '默认强制验签：不传签章直接拒绝');
    assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), true);
    const gateSig = auditor.signUnfreeze({ signer: 'gate', role: 'gate', replayEvidenceHash });
    const chancerySig = auditor.signUnfreeze({ signer: 'chancery', role: 'chancery', replayEvidenceHash });
    const noEvidence = auditor.unfreezeEsb({ replayPassed: true, gateSigner: 'gate', chancerySigner: 'chancery', gateSig, chancerySig });
    assert.equal(noEvidence.code, 'REPLAY_EVIDENCE_REQUIRED', '缺 replayEvidenceHash 必拒');
    assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), true);
    assert.equal(fs.existsSync(path.join(d, 'esb_unfreeze.jsonl')), false, '拒绝时不得留解冻痕');
    assert.equal(auditor.unfreezeEsb({ replayPassed: true, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'chancery', gateSig, chancerySig }).ok, true);
    assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), false);
    const trail = fs.readFileSync(path.join(d, 'esb_unfreeze.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(trail.length, 1);
    assert.equal(trail[0].replayEvidenceHash, replayEvidenceHash);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    f2.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P7B-6 实权闭环：摄政禁改根目标(真HTTP) + 双签真HMAC验签 + 验链入心律与HTTP入口', async () => {
  const { createChainAuditor } = await import('../runtime/chain_auditor.mjs');
  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d, auditIntervalMs: 60 });
  const post = async (port, url, body) => (await fetch(`http://127.0.0.1:${port}${url}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  try {
    const { port } = await srv.start(0);
    assert.equal(facade.runTask({
      projectId: 'p-reg', subjectId: 'u1', receiptId: 'g-1', branchId: 'b1',
      goal: 'goal_a', action: { capability: 'read', target: 'a', reversibility: 'R0' }, lensPatch: { v: 1 },
    }).ok, true);

    // ① 摄政态下改根目标被硬拒，哪怕 humanApproved
    const leg = createLegitimacyChain({ dataDir: d });
    assert.equal(leg.enterRegency({ regentId: 'temp', failedSubject: 'main', appointedBy: 'gate' }).ok, true);
    const denied = await post(port, '/api/institution/arbitrate-goal', {
      projectId: 'p-reg', newGoal: 'goal_b', deltaRationale: 'try', humanApproved: true,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'REGENCY_ACTION_FORBIDDEN');

    // ② 强制验签：伪造签章被拒，合法 HMAC 才解冻
    const replayEvidenceHash = 'sha256-replay-evidence-p7b6';
    const bad = createChainAuditor({ dataDir: d, gateSecret: 'same', chancerySecret: 'same' });
    assert.equal(bad.unfreezeEsb({ replayPassed: true, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'chancery' }).code, 'INVALID_SECRET_CONFIG', '两密钥相同必拒');
    const auditor = createChainAuditor({
      dataDir: d, gateSecret: 'gate-secret-p7b6', chancerySecret: 'chancery-secret-p7b6', requireSignatures: true,
    });
    fs.writeFileSync(path.join(d, 'ESB.LOCK'), '{}');
    const base = { replayPassed: true, replayEvidenceHash, gateSigner: 'gate', chancerySigner: 'chancery' };
    assert.equal(auditor.unfreezeEsb({ ...base, gateSig: 'forged', chancerySig: 'forged' }).code, 'INVALID_DUAL_SIGNATURE');
    assert.equal(auditor.unfreezeEsb(base).code, 'INVALID_DUAL_SIGNATURE', '强制模式下缺签章同样被拒');
    assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), true);
    const gateSig = auditor.signUnfreeze({ signer: 'gate', role: 'gate', replayEvidenceHash });
    const chancerySig = auditor.signUnfreeze({ signer: 'chancery', role: 'chancery', replayEvidenceHash });
    const { replayEvidenceHash: _omit, ...noEv } = base;
    assert.equal(auditor.unfreezeEsb({ ...noEv, gateSig, chancerySig }).code, 'REPLAY_EVIDENCE_REQUIRED', '缺 replayEvidenceHash 必拒');
    assert.equal(fs.existsSync(path.join(d, 'esb_unfreeze.jsonl')), false);
    assert.equal(auditor.unfreezeEsb({ ...base, gateSig, chancerySig }).ok, true);
    assert.equal(fs.existsSync(path.join(d, 'ESB.LOCK')), false);
    assert.equal(fs.existsSync(path.join(d, 'esb_unfreeze.jsonl')), true, '解冻留痕须真实落盘');

    // ③a 不人工调接口：后台定时调度自动验链并写 chain_audit beat
    let auto = false;
    for (let i = 0; i < 40 && !auto; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      const pu = await (await fetch(`http://127.0.0.1:${port}/api/pulse`)).json();
      auto = pu.pulses.some((r) => r.orgId === 'chain_audit' && r.type === 'beat');
    }
    assert.equal(auto, true, '周期调度须自动触发验链并 beat');

    // ③ HTTP 触发验链后心律账本留下 chain_audit beat
    const audit = await post(port, '/api/institution/audit-chain', { projectId: 'p-reg' });
    assert.equal(audit.ok, true);
    const pulse = await (await fetch(`http://127.0.0.1:${port}/api/pulse`)).json();
    assert.equal(pulse.pulses.some((r) => r.orgId === 'chain_audit' && r.type === 'declare'), true);
    assert.equal(pulse.pulses.some((r) => r.orgId === 'chain_audit' && r.type === 'beat'), true);
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
