// runtime/hub_router.mjs - thin aggregator of the six institutional hubs; keeps adapters/http.mjs fan-out low.
import { createRegistrar } from './registrar.mjs';
import { createInstitutionPulse, computeInstitutionalVitality } from './institution_pulse.mjs';
import { createConstitutionJournal } from './constitution_journal.mjs';
import { createAppealReview } from './precedent_book.mjs';
import { createNineStepDriver } from './sop_machine.mjs';
import { createInstitutionScorecard } from './node_scorecard_engine.mjs';
import { createCrisisDesk } from './chain_auditor.mjs';
import { createSecretMemorial } from './secret_memorial.mjs';

export function createHubRouter({ dataDir, repoRoot, highConcurrency = false }) {
  const registrar = createRegistrar({ dataDir, repoRoot });
  const pulse = createInstitutionPulse({ dataDir });
  const journal = createConstitutionJournal({ dataDir });
  const appeal = createAppealReview({ dataDir });
  const nineStep = createNineStepDriver({ dataDir });
  const scorecard = createInstitutionScorecard({ dataDir });
  const desk = createCrisisDesk({ dataDir });
  const memorial = createSecretMemorial({ dataDir });
  const crisis = {
    quarantine: desk.quarantine,
    createPrecedentBook: desk.createPrecedentBook,
    isEsbLocked: desk.isEsbLocked,
    assertNotEsbLocked: desk.assertNotEsbLocked,
    submitMemorial: (input) => memorial.submit(input),
    listMemorials: (view) => (view === 'chancery'
      ? { ok: true, view, placeholders: memorial.listChanceryPlaceholders() }
      : { ok: true, view: 'censor', memorials: memorial.listCensorFull() }),
    vitality: () => ({ ok: true, vitality: computeInstitutionalVitality({ dataDir }) }),
  };
  // Periodic chain audit cadence: 24h normally, 1h under high concurrency; re-declared only when the period changes.
  const auditPeriodMs = (highConcurrency ? 1 : 24) * 3600 * 1000;
  if (pulse.orgStatus('chain_audit')?.expectedPeriodMs !== auditPeriodMs) {
    pulse.declare({ orgId: 'chain_audit', cadence: highConcurrency ? 'HOURLY' : 'DAILY', expectedPeriodMs: auditPeriodMs });
  }
  function runChainAudit(projectId) {
    if (typeof projectId !== 'string' || !projectId.trim()) return { ok: false, code: 'EMPTY_PROJECT_ID' };
    const result = desk.auditProjectChain(projectId);
    pulse.beat('chain_audit');
    return result;
  }
  // Background scheduler: audits every project on a timer without manual calls; stop() clears it.
  function startPeriodicAudit({ intervalMs = auditPeriodMs, projectIds = () => [] } = {}) {
    const timer = setInterval(() => {
      try { for (const id of projectIds()) runChainAudit(id); } catch { /* next tick retries */ }
    }, intervalMs);
    timer.unref();
    return { stop: () => clearInterval(timer) };
  }
  const views = {
    registrar: () => ({ audit: registrar.auditExistence() }),
    pulse: () => ({ pulses: pulse.list() }),
    journal: () => ({ revisions: journal.listRevisions() }),
    appeal: () => ({ appeals: appeal.listAppeals() }),
    'nine-step': () => ({ steps: nineStep.listSteps() }),
    'institution-scorecard': () => ({ records: scorecard.list() }),
  };

  // Read-only state of one hub; unknown kinds report UNKNOWN_HUB.
  function snapshot(kind) {
    const view = views[kind];
    return view ? { ok: true, kind, ...view() } : { ok: false, code: 'UNKNOWN_HUB' };
  }

  return { snapshot, kinds: () => Object.keys(views), crisis, runChainAudit, startPeriodicAudit, listProjectIds: desk.listProjectIds };
}
