// P6 Six Institutional Hubs + Kernel 3 Institutional Grammars (T0..T9 Acceptance Suite)
// Covers: Correction Entry syntax, Constitution Integrity Seal, Versioned Clause Refs,
// Registrar, Institution Pulse, Constitution Journal, Appeal Review, Institution Scorecard (4th ledger), Nine-Step Driver, + HTTP APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeFacade } from '../runtime/facade.mjs';
import { createV3Server } from '../adapters/http.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const KEY_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'journal_hmac.key'), 'utf8'));
const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-p6-'));

test('P6-1 Kernel 三语法(institution_grammar)：append-only 更正条目 + 总纲完整性封印 + 版本绑定悬空检测', async () => {
  const G = await import('../kernel/institution_grammar.mjs');
  // 1) 更正条目语法：原件不改，更正条目独立验封并与原件 sha256 对照
  const origSha = G.sha256Text('original_veto_payload');
  const corr = G.createCorrectionEntry({
    correctsId: 'veto-001', reasonRef: 'appeal-001', originalSha: origSha, payload: { overturned: true }, prevSeal: 'GENESIS',
  });
  assert.equal(corr.type, 'correction');
  assert.equal(G.verifyCorrectionEntry(corr, origSha, 'GENESIS').ok, true);
  assert.equal(G.verifyCorrectionEntry({ ...corr, payload: { overturned: false } }, origSha, 'GENESIS').ok, false, '篡改更正条目必被验封拦截');

  // 2) 完整性封印：完整文本通过，截断文本或缺少附录必拒
  const fullText = '第一章\n附录 A\n附录 B\n附录 C\n终章完';
  const seal = G.createIntegritySeal({ clauseRange: [1, 44], appendix: ['A', 'B', 'C'], text: fullText });
  assert.equal(G.verifyIntegritySeal(seal, fullText).ok, true);
  assert.equal(G.verifyIntegritySeal(seal, fullText.slice(0, -3)).ok, false, '截断文本必须触发完整性封印失败');

  // 3) 版本绑定引用：条文升级后自动检出悬空引用
  const refs = [
    G.createVersionedRef({ refClause: '14', boundVersion: 'v1' }),
    G.createVersionedRef({ refClause: '27', boundVersion: 'v2' }),
  ];
  const dangling = G.findDanglingRefs(refs, { 14: 'v2', 27: 'v2' });
  assert.deepEqual(dangling.map((x) => x.refClause), ['14']);
});

test('P6-2 制度存在台账(registrar) + 心律表(institution_pulse)：失联报警、双层阻断登记、漏跑自动记 missed', async () => {
  const { createRegistrar } = await import('../runtime/registrar.mjs');
  const { createInstitutionPulse } = await import('../runtime/institution_pulse.mjs');
  const d = mkDir();
  try {
    const reg = createRegistrar({ dataDir: d, repoRoot: ROOT });
    const r1 = reg.register({
      clauseId: '14', codePath: 'kernel/capability.mjs', handleFn: 'verifyGatePermit', contract: 'dual_layer_block',
    });
    assert.equal(r1.ok, true);
    reg.register({ clauseId: '99', codePath: 'kernel/does_not_exist.mjs', handleFn: 'missingFn' });
    const audit = reg.auditExistence();
    assert.equal(audit.missing.some((m) => m.clauseId === '99'), true, '不存在的代码座落必须报 missing 失联');
    assert.equal(audit.alive.some((a) => a.clauseId === '14'), true);

    // 制度心律表：声明周期，超期未跑自动 append missed
    let nowMs = 1000;
    const pulse = createInstitutionPulse({ dataDir: d, now: () => nowMs });
    pulse.declare({ orgId: 'topology_tour', expectedPeriodMs: 500 });
    pulse.beat('topology_tour');
    assert.equal(pulse.checkMissed().length, 0);
    nowMs = 2000;
    const missed = pulse.checkMissed();
    assert.equal(missed.some((x) => x.orgId === 'topology_tour'), true, '超期漏跑必须显性记录 missed');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P6-3 总纲史册(constitution_journal) + 申诉复核(appeal_review)：版本断尾拒签 + 异人复核 + 更正条目落盘', async () => {
  const { createConstitutionJournal } = await import('../runtime/constitution_journal.mjs');
  const { createAppealReview } = await import('../runtime/precedent_book.mjs');
  const d = mkDir();
  try {
    const cj = createConstitutionJournal({ dataDir: d });
    const okV1 = cj.recordRevision({
      versionFrom: 'v0', versionTo: 'v1', drafter: 'gemini', signer: 'human',
      text: '完整总纲v1 附录A 附录B 附录C', clauseRange: [1, 44], appendix: ['A', 'B', 'C'], supersededClauses: [],
    });
    assert.equal(okV1.ok, true);

    // 跳版本(v1->v3)或空文本必须拒签
    const badJump = cj.recordRevision({
      versionFrom: 'v2', versionTo: 'v3', drafter: 'gemini', signer: 'human',
      text: 'jump', clauseRange: [1, 44], appendix: ['A'], supersededClauses: [],
    });
    assert.equal(badJump.ok, false);
    assert.equal(badJump.code, 'VERSION_CHAIN_BROKEN');

    // 申诉复核：原否决者不得自审，异人推翻原判自动生成 append-only 更正条目
    const ar = createAppealReview({ dataDir: d });
    const selfRev = ar.review({
      appealId: 'ap-1', originalVetoId: 'v-1', originalVetoer: 'gpt', originalSha: 'abc',
      appellant: 'claude', reviewer: 'gpt', verdict: 'OVERTURN',
    });
    assert.equal(selfRev.ok, false);
    assert.equal(selfRev.code, 'SELF_REVIEW_FORBIDDEN');

    const okRev = ar.review({
      appealId: 'ap-1', originalVetoId: 'v-1', originalVetoer: 'gpt', originalSha: 'abc',
      appellant: 'claude', reviewer: 'human_arbiter', verdict: 'OVERTURN',
    });
    assert.equal(okRev.ok, true);
    assert.equal(okRev.correctionEntry.type, 'correction');
    assert.equal(okRev.correctionEntry.correctsId, 'v-1');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P6-4 九步推进司(nine_step_driver) + 制度考成第四簿(institution_scorecard)：三证缺一拒进 + 依赖阻塞 + 跨簿只读复算', async () => {
  const { createNineStepDriver } = await import('../runtime/sop_machine.mjs');
  const { createInstitutionScorecard } = await import('../runtime/node_scorecard_engine.mjs');
  const { createInstitutionPulse } = await import('../runtime/institution_pulse.mjs');
  const { createAppealReview } = await import('../runtime/precedent_book.mjs');
  const d = mkDir();
  try {
    const drv = createNineStepDriver({ dataDir: d });
    // 缺动能证 -> 拒绝推进
    assert.equal(drv.advance({
      roundId: 'R1', stepNo: 1, existenceProof: 'e1', lawProof: 'l1', signedBy: 'gemini', independentVerifiedBy: 'gpt',
    }).ok, false);
    // 依赖未满足(步3依赖步2但步2未过) -> 拒绝阻塞
    const depBlock = drv.advance({
      roundId: 'R1', stepNo: 3, dependsOn: [2],
      existenceProof: 'e3', lawProof: 'l3', momentumProof: 'm3', signedBy: 'gemini', independentVerifiedBy: 'gpt',
    });
    assert.equal(depBlock.ok, false);
    assert.equal(depBlock.code, 'STEP_DEPENDENCY_UNMET');

    // 正常完成步1 -> 步2
    assert.equal(drv.advance({
      roundId: 'R1', stepNo: 1, existenceProof: 'e1', lawProof: 'l1', momentumProof: 'm1',
      signedBy: 'gemini', independentVerifiedBy: 'gpt',
    }).ok, true);
    assert.equal(drv.advance({
      roundId: 'R1', stepNo: 2, dependsOn: [1], existenceProof: 'e2', lawProof: 'l2', momentumProof: 'm2',
      signedBy: 'gemini', independentVerifiedBy: 'gpt',
    }).ok, true);

    // 第四簿跨簿只读复算：先写入 1 条漏跑与 1 条推翻误判，再独立复算
    const pulse = createInstitutionPulse({ dataDir: d, now: () => 2000 });
    pulse.declare({ orgId: 'tour', expectedPeriodMs: 100 });
    pulse.checkMissed();
    const ar = createAppealReview({ dataDir: d });
    ar.review({
      appealId: 'ap-x', originalVetoId: 'v-x', originalVetoer: 'gpt', originalSha: 's',
      appellant: 'claude', reviewer: 'human', verdict: 'OVERTURN',
    });
    const isc = createInstitutionScorecard({ dataDir: d });
    const rep = isc.recompute({ recomputedBy: 'auditor' });
    assert.equal(rep.ok, true);
    assert.ok(rep.summary.missedPulses >= 1 && rep.summary.overturnedVetoes >= 1 && rep.summary.completedSteps >= 2);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P6-5 真实 HTTP 六中枢路由贯通 + facade.mjs 已拆清远低于 300L 红线', async () => {
  const facadeLines = fs.readFileSync(path.join(ROOT, 'runtime', 'facade.mjs'), 'utf8').split(/\r?\n/).length;
  assert.ok(facadeLines <= 220, `T0 拆清后 facade.mjs 应 <= 220L，实际 ${facadeLines}L`);

  const d = mkDir();
  const facade = createRuntimeFacade({ dataDir: d, keyConfig: KEY_CFG, repoRoot: ROOT });
  const srv = createV3Server({ facade, upstream: 'http://127.0.0.1:1', dataDir: d });
  try {
    const { port } = await srv.start(0);
    const base = `http://127.0.0.1:${port}`;
    for (const ep of ['/api/registrar', '/api/pulse', '/api/journal', '/api/appeal', '/api/nine-step', '/api/institution-scorecard']) {
      const r = await fetch(`${base}${ep}`);
      assert.equal(r.status, 200, `GET ${ep} 应返回 200，实际 ${r.status}`);
      const j = await r.json();
      assert.equal(j.ok, true, `GET ${ep} 应返回 ok:true`);
    }
  } finally {
    await srv.stop({ drainTimeoutMs: 500 });
    facade.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P6-6 第19条·三档采信门禁(HARD/SOFT/ORAL)：硬证径采、软证必复验、口证入簿不入断、禁混用', async () => {
  const G = await import('../kernel/institution_grammar.mjs');
  assert.equal(typeof G.evaluateEvidenceTier, 'function', 'kernel 缺少 evaluateEvidenceTier');

  // 硬证：可复算+独立验证+勘合齐备 -> 径行采信
  const hard = G.evaluateEvidenceTier({ tier: 'HARD', sealVerified: true, independentVerified: true, kexleyOk: true });
  assert.equal(hard.admissibleForVerdict, true);
  assert.equal(hard.tier, 'HARD');

  // 软证：未经独立复验 -> 拒绝直接采信，须转复验
  const softUnv = G.evaluateEvidenceTier({ tier: 'SOFT', sealVerified: true, independentVerified: false });
  assert.equal(softUnv.admissibleForVerdict, false);
  assert.equal(softUnv.code, 'SOFT_EVIDENCE_NEEDS_REVIEW');

  // 软证：经独立复验 -> 可采信
  const softOk = G.evaluateEvidenceTier({ tier: 'SOFT', sealVerified: true, independentVerified: true });
  assert.equal(softOk.admissibleForVerdict, true);

  // 口证：无留痕 -> 仅入簿不入断（绝不可用于裁决！）
  const oral = G.evaluateEvidenceTier({ tier: 'ORAL', statement: 'trust me' });
  assert.equal(oral.admissibleForVerdict, false);
  assert.equal(oral.recordOnly, true);
  assert.equal(oral.code, 'ORAL_RECORD_ONLY');
});

test('P6-7 第29/30/35条·日/轮/季三节拍心律与五步修复：失律阻断闭合 + 连错两期加重监察 + 补跑不免责', async () => {
  const { createInstitutionPulse } = await import('../runtime/institution_pulse.mjs');
  const d = mkDir();
  try {
    let nowMs = 1000;
    const pulse = createInstitutionPulse({ dataDir: d, now: () => nowMs });
    pulse.declare({ orgId: 'daily_tour', cadence: 'DAILY', expectedPeriodMs: 500 });
    pulse.beat('daily_tour');

    // 第 1 期失律 -> 阻断闭合
    nowMs = 2000;
    pulse.checkMissed();
    assert.equal(pulse.canCloseDelivery('daily_tour').ok, false, '失律状态必须阻断交付闭合');

    // 第 2 期连续失律 -> 自动触发加重监察 (heightenedOversight: true)
    nowMs = 3000;
    pulse.checkMissed();
    const st2 = pulse.orgStatus('daily_tour');
    assert.equal(st2.heightenedOversight, true, '连续两期心律不齐必须自动触发加重监察');

    // 仅补跑 beat 或重复 declare 均不得洗白失律阻断与加重监察，必须走五步修复闭合
    pulse.beat('daily_tour');
    assert.equal(pulse.canCloseDelivery('daily_tour').ok, false, '仅补跑不走五步修复不得解除阻断');
    pulse.declare({ orgId: 'daily_tour', cadence: 'DAILY', expectedPeriodMs: 500 });
    assert.equal(pulse.canCloseDelivery('daily_tour').ok, false, '重复 declare 绝不得绕过五步修复解除阻断');
    assert.equal(pulse.orgStatus('daily_tour').heightenedOversight, true, '重复 declare 绝不得洗白加重监察');

    const badRep = pulse.repair({ orgId: 'daily_tour', missingBeat: 'DAILY' });
    assert.equal(badRep.ok, false, '缺五步不得闭合修复');

    const okRep = pulse.repair({
      orgId: 'daily_tour', missingBeat: 'DAILY', cause: 'stall', owner: 'gemini', fixAction: 'restart_timer', verifyProof: 'gpt-ok',
    });
    assert.equal(okRep.ok, true);
    assert.equal(pulse.canCloseDelivery('daily_tour').ok, true, '五步修复闭合后解锁交付');
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('P6-8 第39/40条·史册启封重封不灭痕：启封必记依据/期限/责任人，重封链回原封与启封痕永久可复算', async () => {
  const G = await import('../kernel/institution_grammar.mjs');
  assert.equal(typeof G.unsealAndReseal, 'function', 'kernel 缺少 unsealAndReseal');

  const origSeal = G.createIntegritySeal({ clauseRange: [1, 53], appendix: ['A'], text: 'charter_v1' });
  // 缺依据/期限/责任人 -> 拒启封
  const bad = G.unsealAndReseal({ originalSeal: origSeal, reason: '', expiresAt: 0, owner: '', newText: 'charter_v1_fixed' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'UNSEAL_CREDENTIALS_MISSING');

  // 合法启封并重封 -> 永久保留原封摘要与启封痕迹且可复算
  const ok = G.unsealAndReseal({
    originalSeal: origSeal, reason: 'fix_truncation', expiresAt: Date.now() + 60000, owner: 'archivist', newText: 'charter_v1_fixed',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.reseal.originalSealSha, origSeal.sealSha);
  assert.equal(ok.reseal.unsealTrace.owner, 'archivist');
  assert.equal(ok.reseal.unsealTrace.reason, 'fix_truncation');
  assert.equal(G.verifyReseal(ok.reseal, 'charter_v1_fixed').ok, true);
  assert.equal(G.verifyReseal(ok.reseal, 'tampered_text').ok, false);
});
