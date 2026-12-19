// Independent gate seal: an HMAC permit bound to projectId + receiptId + actionDigest. Only the holder of the secret can mint one.
import crypto from 'node:crypto';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const INVALID = { ok: false, code: 'INVALID_GATE_PERMIT' };
const isText = (v) => typeof v === 'string' && v.length > 0;

// Digest of the exact write the permit authorizes (event type, coord, subject, patch).
export function digestAction({ eventType, subjectId, coord, patch }) {
  return sha256(JSON.stringify([eventType ?? 'WORLD_PATCH', subjectId, coord, patch]));
}

const sign = (secret, permitId, projectId, receiptId, actionDigest, expiresAt) =>
  crypto.createHmac('sha256', secret).update([permitId, projectId, receiptId, actionDigest, expiresAt].join('|')).digest('hex');

export function issueGatePermit({ projectId, receiptId, actionDigest, secret, ttlMs = 60000 } = {}) {
  if (![projectId, receiptId, actionDigest].every(isText) || !(isText(secret) || Buffer.isBuffer(secret))) {
    throw new Error('GATE_PERMIT_BAD_INPUT');
  }
  const permitId = crypto.randomUUID();
  const expiresAt = Date.now() + ttlMs;
  const sig = sign(secret, permitId, projectId, receiptId, actionDigest, expiresAt);
  return { permitId, projectId, receiptId, actionDigest, expiresAt, sig };
}

export function verifyGatePermit(permit, { projectId, receiptId, actionDigest, secret, now = Date.now() } = {}) {
  if (!permit || typeof permit !== 'object' || !isText(permit.permitId) || !isText(permit.sig)) return { ...INVALID };
  if (!(isText(secret) || Buffer.isBuffer(secret)) || ![projectId, receiptId, actionDigest].every(isText)) return { ...INVALID };
  if (!Number.isFinite(permit.expiresAt) || permit.expiresAt < now) return { ...INVALID };
  if (permit.projectId !== projectId || permit.receiptId !== receiptId || permit.actionDigest !== actionDigest) return { ...INVALID };
  const want = Buffer.from(sign(secret, permit.permitId, projectId, receiptId, actionDigest, permit.expiresAt), 'hex');
  let got;
  try {
    got = Buffer.from(permit.sig, 'hex');
  } catch (_e) {
    return { ...INVALID };
  }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { ...INVALID };
  return { ok: true, permitId: permit.permitId };
}

// Closure-held authority: the secret never leaves this scope; callers get a signing handle and a separate verifying handle.
export function createPermitAuthority({ secret } = {}) {
  if (!(isText(secret) || Buffer.isBuffer(secret))) throw new Error('GATE_PERMIT_BAD_INPUT');
  return {
    signPermit: ({ projectId, receiptId, actionDigest, ttlMs } = {}) =>
      issueGatePermit({ projectId, receiptId, actionDigest, secret, ttlMs }),
    verifyPermit: (permit, { projectId, receiptId, actionDigest, now } = {}) =>
      verifyGatePermit(permit, { projectId, receiptId, actionDigest, secret, now }),
  };
}

// Mandate-authority alias (formerly runtime/mandate.mjs): same closure-held signer and verifier handles.
export const createMandateAuthority = createPermitAuthority;
