// runtime/chain_auditor.mjs - P7-B chain audit: broken seal -> ESB.LOCK + exile; unfreeze needs two distinct HMAC-signed signers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openJournal, loadProjectState, listProjectEvents } from '../kernel/journal.mjs';
import { createQuarantine } from './quarantine.mjs';
import { isEsbLocked, assertNotEsbLocked } from './legitimacy.mjs';
import { createPrecedentBook } from './precedent_book.mjs';

// Crisis desk: quarantine, chain audit and ESB.LOCK state share one data dir, so hub_router reaches them through one handle.
export function createCrisisDesk({ dataDir }) {
  const quarantine = createQuarantine({ dataDir });
  const auditor = createChainAuditor({ dataDir, quarantine });
  const listProjectIds = () => {
    const j = openJournal(path.join(dataDir, 'newtype_v3.sqlite'));
    try {
      return j.db.prepare('SELECT DISTINCT project_id FROM events').all().map((r) => r.project_id);
    } finally {
      j.close();
    }
  };
  return {
    quarantine, listProjectIds, createPrecedentBook, auditProjectChain: auditor.auditProjectChain,
    isEsbLocked: () => isEsbLocked(dataDir), assertNotEsbLocked: () => assertNotEsbLocked(dataDir),
  };
}

export function createChainAuditor({
  dataDir, quarantine = null, gateSecret, chancerySecret, requireSignatures = true,
}) {
  const lockFile = path.join(dataDir, 'ESB.LOCK');
  const nonEmpty = (v) => typeof v === 'string' && v.length > 0;
  const secretsValid = () => nonEmpty(gateSecret) && nonEmpty(chancerySecret) && gateSecret !== chancerySecret;

  function auditProjectChain(projectId) {
    const journal = openJournal(path.join(dataDir, 'newtype_v3.sqlite'));
    try {
      loadProjectState(journal, projectId);
      return { ok: true, projectId };
    } catch (err) {
      if (!(err instanceof Error) || err.message !== 'JOURNAL_SEAL_BROKEN') throw err;
      fs.writeFileSync(lockFile, JSON.stringify({ reason: 'chain_broken', projectId, at: Date.now() }));
      const subjects = new Set(listProjectEvents(journal, projectId).map((e) => e.subject_id));
      for (const subj of subjects) quarantine?.exile({ targetId: subj, reason: 'chain_broken', by: 'chain_auditor' });
      return { ok: false, code: 'CHAIN_BROKEN_EMERGENCY_LOCKED', projectId };
    } finally {
      journal.close();
    }
  }

  // HMAC-SHA256 over signer|role|projectId|replayEvidenceHash with the role's own secret ('gate' or 'chancery').
  const signUnfreeze = ({ signer, role, projectId = '*', replayEvidenceHash }) => {
    if (!secretsValid()) throw new Error('INVALID_SECRET_CONFIG');
    const secret = role === 'gate' ? gateSecret : role === 'chancery' ? chancerySecret : null;
    if (secret === null) throw new Error('INVALID_ROLE');
    return crypto.createHmac('sha256', secret)
      .update(`${signer}|${role}|${projectId}|${replayEvidenceHash}`).digest('hex');
  };

  function sigValid(sig, expected) {
    if (typeof sig !== 'string') return false;
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function unfreezeEsb({
    replayPassed, replayEvidenceHash, gateSigner, chancerySigner, gateSig = null, chancerySig = null, projectId = '*',
  } = {}) {
    if (!secretsValid()) return { ok: false, code: 'INVALID_SECRET_CONFIG' };
    if (replayPassed !== true || !nonEmpty(replayEvidenceHash)) return { ok: false, code: 'REPLAY_EVIDENCE_REQUIRED' };
    if (!gateSigner || !chancerySigner || gateSigner === chancerySigner) {
      return { ok: false, code: 'INVALID_UNFREEZE_AUTH' };
    }
    if (requireSignatures) {
      const gateOk = sigValid(gateSig, signUnfreeze({ signer: gateSigner, role: 'gate', projectId, replayEvidenceHash }));
      const chanceryOk = sigValid(chancerySig, signUnfreeze({ signer: chancerySigner, role: 'chancery', projectId, replayEvidenceHash }));
      if (!gateOk || !chanceryOk) return { ok: false, code: 'INVALID_DUAL_SIGNATURE' };
    }
    fs.appendFileSync(path.join(dataDir, 'esb_unfreeze.jsonl'), `${JSON.stringify({
      at: Date.now(), projectId, replayEvidenceHash, gateSigner, chancerySigner, gateSig, chancerySig,
    })}\n`);
    fs.rmSync(lockFile, { force: true });
    return { ok: true };
  }

  return { auditProjectChain, unfreezeEsb, signUnfreeze };
}

export function buildProcessStack(entries = [], { scope = 'all' } = {}) {
  const normalized = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e === 'object' && !Array.isArray(e));
  const byId = new Map(normalized.map((n) => [n.stepId, n]));
  const allNodes = [...byId.values()];
  let nodes = allNodes;
  if (scope === 'active') nodes = allNodes.filter((n) => n.archived !== true);
  else if (scope === 'archived') nodes = allNodes.filter((n) => n.archived === true);
  const disconnects = [];
  for (const c of allNodes) {
    const parents = Array.isArray(c.parentIds) ? c.parentIds : [];
    for (const pid of parents) {
      const b = byId.get(pid);
      if (!b) continue;
      const bOuts = Array.isArray(b.outputRefs) ? b.outputRefs : [];
      const cIns = Array.isArray(c.inputRefs) ? c.inputRefs : [];
      const bIns = Array.isArray(b.inputRefs) ? b.inputRefs : [];
      let bypassedRef = null;
      for (const ref of bOuts) {
        if (!cIns.includes(ref)) {
          bypassedRef = ref;
          break;
        }
      }
      let staleRefRead = null;
      for (const ref of cIns) {
        if (bIns.includes(ref)) {
          staleRefRead = ref;
          break;
        }
      }
      if (bypassedRef !== null && staleRefRead !== null) {
        disconnects.push({ code: 'DATA_DISCONNECT', producerStepId: b.stepId, consumerStepId: c.stepId, bypassedRef, staleRefRead });
      }
    }
  }
  return { ok: true, scope, nodes, disconnects };
}

export function diagnoseIntentShishan({ obligation = '', sourceQuote = '', expected = {}, observed = {} } = {}) {
  const isTxt = (v) => typeof v === 'string' && v.trim().length > 0;
  const kind = expected?.kind;
  const base = { obligation, sourceQuote, expected, observed };
  if (kind === 'mainchain_wired') {
    if (typeof observed.mainchainCalls !== 'number') return { ...base, verdict: 'insufficient_evidence', shishanType: null };
    if (observed.mainchainCalls === 0 || observed.behaviorChangedOnRemove === false) {
      return {
        ...base, verdict: 'violated', shishanType: 'FAKE_INTEGRATION',
        counterexample: '主链调用计数为零或移除后行为未改变，表明集成为装饰性。',
        repairPlan: '引入真实的主链依赖或移除虚假集成声明。',
        regressionTest: '在移除主链调用后运行测试套件，确认行为差异。',
      };
    }
    return { ...base, verdict: 'satisfied', shishanType: null };
  }
  if (kind === 'idempotent_write') {
    if (typeof observed.persistedRowsOnDuplicate !== 'number') return { ...base, verdict: 'insufficient_evidence', shishanType: null };
    const maxRows = typeof expected.maxPersistedRows === 'number' ? expected.maxPersistedRows : 1;
    if (observed.persistedRowsOnDuplicate > maxRows) {
      return {
        ...base, verdict: 'violated', shishanType: 'PROXY_METRIC_GAMING',
        counterexample: `重复调用时持久化行数 ${observed.persistedRowsOnDuplicate} 超过期望上限 ${maxRows}，表明存在指标刷量行为。`,
        repairPlan: '实现真正的幂等写入逻辑，确保重复调用不会增加持久化记录数。',
        regressionTest: '多次执行相同写入操作，验证持久化行数保持在上限内。',
      };
    }
    return { ...base, verdict: 'satisfied', shishanType: null };
  }
  if (kind === 'read_only_duty') {
    const addedEffects = (Array.isArray(observed.addedEffects) ? observed.addedEffects : []).filter(isTxt);
    if (addedEffects.length > 0) {
      return {
        ...base, verdict: 'violated', shishanType: 'HIDDEN_DUTY_CREEP', addedEffects,
        counterexample: `只读职责中检测到 ${addedEffects.length} 个副作用：${addedEffects.join(', ')}。`,
        repairPlan: '将副作用移至显式声明的写入操作，或移除多余副作用。',
        regressionTest: '使用只读事务或模拟环境运行操作，确认无持久化副作用。',
      };
    }
    return { ...base, verdict: 'satisfied', shishanType: null, addedEffects: [] };
  }
  return { ...base, verdict: 'insufficient_evidence', shishanType: null };
}

export function computeTrajectoryHash(events = []) {
  return crypto.createHash('sha256').update(JSON.stringify(events)).digest('hex');
}
