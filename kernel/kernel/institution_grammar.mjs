// kernel/institution_grammar.mjs - three institutional grammars: correction entry, integrity seal, versioned clause refs.
import crypto from 'node:crypto';

export const sha256Text = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

const correctionSha = (e) => sha256Text(
  `${e.prevSeal}|${e.correctsId}|${e.reasonRef}|${e.originalSha}|${JSON.stringify(e.payload)}`,
);

// Append-only correction: the original record is never edited; this entry points at it by id and sha256.
export function createCorrectionEntry({ correctsId, reasonRef, originalSha, payload, prevSeal = 'GENESIS' }) {
  const body = { correctsId, reasonRef, originalSha, payload, prevSeal };
  return Object.freeze({ type: 'correction', ...body, sealedAt: Date.now(), sealSha: correctionSha(body) });
}

export function verifyCorrectionEntry(entry, expectedOrigSha, expectedPrevSeal = 'GENESIS') {
  const ok = entry?.type === 'correction'
    && entry.originalSha === expectedOrigSha
    && entry.prevSeal === expectedPrevSeal
    && entry.sealSha === correctionSha(entry);
  return ok ? { ok: true } : { ok: false, code: 'CORRECTION_SEAL_INVALID' };
}

const integritySha = (clauseRange, appendix, text) => sha256Text(`${JSON.stringify([clauseRange, appendix])}|${text}`);

export function createIntegritySeal({ clauseRange, appendix = [], text }) {
  return {
    type: 'integrity_seal', clauseRange, appendix, seqContinuity: true, sealSha: integritySha(clauseRange, appendix, text),
  };
}

export function verifyIntegritySeal(seal, text) {
  const ok = seal?.type === 'integrity_seal' && seal.sealSha === integritySha(seal.clauseRange, seal.appendix, text);
  return ok ? { ok: true } : { ok: false, code: 'INTEGRITY_SEAL_BROKEN' };
}

export const createVersionedRef = ({ refClause, boundVersion }) => ({ refClause, boundVersion });

export const findDanglingRefs = (refs = [], currentVersions = {}) => refs.filter((r) => currentVersions[r.refClause] !== r.boundVersion);

// Article 19: Three-tier evidence admissibility gate (HARD / SOFT / ORAL) - no tier mixing or silent upgrades.
export function evaluateEvidenceTier({ tier, sealVerified = false, independentVerified = false, kexleyOk = false } = {}) {
  if (tier === 'HARD') {
    const ok = Boolean(sealVerified && independentVerified && kexleyOk);
    return ok
      ? { tier: 'HARD', admissibleForVerdict: true, recordOnly: false, code: 'OK' }
      : { tier: 'HARD', admissibleForVerdict: false, recordOnly: false, code: 'HARD_EVIDENCE_INCOMPLETE' };
  }
  if (tier === 'SOFT') {
    if (!sealVerified) return { tier: 'SOFT', admissibleForVerdict: false, recordOnly: false, code: 'SOFT_EVIDENCE_UNSEALED' };
    if (!independentVerified) {
      return { tier: 'SOFT', admissibleForVerdict: false, recordOnly: false, code: 'SOFT_EVIDENCE_NEEDS_REVIEW' };
    }
    return { tier: 'SOFT', admissibleForVerdict: true, recordOnly: false, code: 'OK' };
  }
  if (tier === 'ORAL') {
    return { tier: 'ORAL', admissibleForVerdict: false, recordOnly: true, code: 'ORAL_RECORD_ONLY' };
  }
  return { tier: 'INVALID', admissibleForVerdict: false, recordOnly: false, code: 'INVALID_EVIDENCE_TIER' };
}

const resealSha = (origSha, trace, text) => sha256Text(`${origSha}|${JSON.stringify(trace)}|${text}`);

// Articles 39-40: Unsealing and resealing must permanently preserve original seal digest and unseal trace.
export function unsealAndReseal({ originalSeal, reason, expiresAt, owner, newText } = {}) {
  const validOrig = originalSeal?.type === 'integrity_seal' && typeof originalSeal.sealSha === 'string';
  const validCreds = typeof reason === 'string' && reason.trim() && Number.isFinite(expiresAt) && expiresAt > 0
    && typeof owner === 'string' && owner.trim() && typeof newText === 'string';
  if (!validOrig || !validCreds) return { ok: false, code: 'UNSEAL_CREDENTIALS_MISSING' };
  const unsealTrace = Object.freeze({ reason: reason.trim(), expiresAt, owner: owner.trim(), at: Date.now() });
  const reseal = Object.freeze({
    type: 'integrity_reseal',
    originalSealSha: originalSeal.sealSha,
    unsealTrace,
    sealSha: resealSha(originalSeal.sealSha, unsealTrace, newText),
  });
  return { ok: true, reseal };
}

export function verifyReseal(reseal, text) {
  const ok = reseal?.type === 'integrity_reseal'
    && typeof reseal.originalSealSha === 'string'
    && reseal.unsealTrace
    && reseal.sealSha === resealSha(reseal.originalSealSha, reseal.unsealTrace, text);
  return ok ? { ok: true } : { ok: false, code: 'RESEAL_VERIFICATION_FAILED' };
}
