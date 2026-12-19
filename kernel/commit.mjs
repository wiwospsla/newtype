// Sole write entry: hard gate, single-transaction CAS, receipt idempotency, shared-source events.

import { appendEvent, currentRevision, findReceipt, isConfirmTokenUsed, recordConfirmToken } from './journal.mjs';
import { ALLOWED_KINDS } from './contract.mjs';
import { digestAction, issueGatePermit, verifyGatePermit } from './capability.mjs';

const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

const ALLOWED_EVENT_TYPES = ALLOWED_KINDS;

const validate = (p) => {
  if (p.eventType !== undefined && !ALLOWED_EVENT_TYPES.includes(p.eventType)) {
    return fail('INVALID_EVENT_TYPE', `eventType not allowed: ${String(p.eventType)}`);
  }
  const missing = ['projectId', 'subjectId', 'coord', 'receiptId'].filter((k) => !p[k]);
  if (missing.length > 0) return fail('INVALID_PROPOSAL', `missing: ${missing.join(',')}`);
  if (!Number.isInteger(p.expectedRevision)) return fail('INVALID_PROPOSAL', 'expectedRevision must be an integer');
  if (p.patch === null || typeof p.patch !== 'object') return fail('INVALID_PROPOSAL', 'patch must be an object');
  return null;
};

function applyInTx(journal, p) {
  const seen = findReceipt(journal, p.projectId, p.receiptId);
  if (seen) return fail('REPLAYED_RECEIPT', 'receipt already committed', { revision: seen.revision });
  const hasToken = typeof p.confirmToken === 'string' && p.confirmToken.length > 0;
  if (hasToken && isConfirmTokenUsed(journal, p.confirmToken)) return fail('REPLAYED_CONFIRM_TOKEN', 'confirm token already consumed');
  const head = currentRevision(journal, p.projectId);
  if (head !== p.expectedRevision) {
    return fail('STALE_REVISION_CAS', `expected ${p.expectedRevision}, head ${head}`, { revision: head });
  }
  const revision = head + 1;
  appendEvent(journal, { ...p, eventType: p.eventType ?? 'WORLD_PATCH', revision });
  if (hasToken) recordConfirmToken(journal, { token: p.confirmToken, projectId: p.projectId, receiptId: p.receiptId });
  return { ok: true, revision, receiptId: p.receiptId };
}

const isBusy = (e) => /SQLITE_BUSY|database is locked|SQLITE_LOCKED/i.test(`${e?.code} ${e?.errstr} ${e?.message}`);

// busy_timeout covers most waits; this adds bounded exponential backoff on top.
function beginImmediate(journal, maxAttempts = 50) {
  for (let i = 0; ; i++) {
    try {
      journal.db.exec('BEGIN IMMEDIATE');
      return;
    } catch (e) {
      if (!isBusy(e) || i >= maxAttempts) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(5 * 2 ** Math.min(i, 5), 100));
    }
  }
}

// Helpers so the pipeline needs no direct capability dependency, which keeps it secret-free and its fan-out low.
export const actionDigestOf = digestAction;

// Mint the permit for a gate-approved proposal; commitProposal re-verifies it against the same secret.
export const permitFor = (proposal, secret) => issueGatePermit({
  projectId: proposal.projectId, receiptId: proposal.receiptId, actionDigest: digestAction(proposal), secret,
});

// Only a signed gatePermit is accepted. Verification uses opts.verifyPermit (or opts.permitSecret), never the proposal itself.
function checkGate(proposal, opts) {
  if (proposal.verifyPermit !== undefined) {
    return fail('CALLBACK_INJECTION_FORBIDDEN', 'proposal must not carry its own verifyPermit callback');
  }
  if (proposal.gatePermit === undefined) return fail('GATE_PERMIT_REQUIRED', 'a signed gatePermit is required');
  const ctx = {
    projectId: proposal.projectId, receiptId: proposal.receiptId, actionDigest: proposal.actionDigest ?? digestAction(proposal),
  };
  if (typeof opts.verifyPermit === 'function') {
    const injected = opts.verifyPermit(proposal.gatePermit, ctx);
    return injected?.ok === true ? null : fail('INVALID_GATE_PERMIT', 'gate permit failed verification');
  }
  const v = verifyGatePermit(proposal.gatePermit, { ...ctx, secret: opts.permitSecret });
  return v.ok ? null : fail(v.code, 'gate permit failed verification');
}

// B2 same-office prohibition: proposer, seal and verifier must be three distinct non-empty offices.
function checkSigners(p) {
  const { proposer, seal, verifier } = p.signers ?? {};
  const ids = [proposer, seal, verifier];
  if (!ids.every((v) => typeof v === 'string' && v.trim()) || new Set(ids).size !== 3) {
    return fail('SAME_OFFICE_FORBIDDEN', 'proposer, seal and verifier must be three distinct offices');
  }
  return null;
}

export function commitProposal(journal, rawProposal, opts = {}) {
  let proposal = rawProposal;
  if (proposal?.signers !== undefined) {
    const sameOffice = checkSigners(proposal);
    if (sameOffice) return sameOffice;
    proposal = { ...proposal, subjectId: proposal.subjectId || 'system', coord: proposal.coord || proposal.branchId || 'main' };
  }
  const bad = validate(proposal);
  if (bad) return bad;
  const denied = checkGate(proposal, opts);
  if (denied) return denied;
  beginImmediate(journal);
  try {
    const result = applyInTx(journal, proposal);
    journal.db.exec(result.ok ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (err) {
    journal.db.exec('ROLLBACK');
    throw err;
  }
}
