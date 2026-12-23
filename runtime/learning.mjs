// runtime/learning.mjs - M3-B learning space: HMAC-bound delayed rewards, holdout-gated skill chunks, revocable recall.
// Zero external dependencies. Rewards must carry a valid HMAC from a non-revoked key before they reach the UCB bank.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createDelayedUcb, settleDelayedReward } from '../dims/I.mjs';

const payloadOf = (keyId, { eventId, decisionId, receiptId, reward }) =>
  JSON.stringify([keyId, eventId, decisionId, receiptId, reward]);

const macOf = (secret, keyId, fields) => createHmac('sha256', secret).update(payloadOf(keyId, fields)).digest('hex');

export function signJournalReward(keyConfig, { eventId, decisionId, receiptId, reward } = {}) {
  const keyId = keyConfig?.activeKeyId;
  const secret = keyConfig?.keys?.[keyId];
  if (typeof secret !== 'string' || secret.length === 0) throw new Error('ACTIVE_KEY_MISSING');
  const sig = macOf(secret, keyId, { eventId, decisionId, receiptId, reward });
  return { keyId, eventId, decisionId, receiptId, reward, sig };
}

export function verifyJournalReward(keyConfig, envelope) {
  if (!envelope || typeof envelope !== 'object' || typeof envelope.sig !== 'string') {
    return { ok: false, code: 'INVALID_REWARD_SIGNATURE' };
  }
  if ((keyConfig?.revokedKeyIds ?? []).includes(envelope.keyId)) return { ok: false, code: 'KEY_REVOKED' };
  const secret = keyConfig?.keys?.[envelope.keyId];
  if (typeof secret !== 'string' || secret.length === 0) return { ok: false, code: 'INVALID_REWARD_SIGNATURE' };
  const expected = Buffer.from(macOf(secret, envelope.keyId, envelope), 'utf8');
  const actual = Buffer.from(envelope.sig, 'utf8');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, code: 'INVALID_REWARD_SIGNATURE' };
  }
  return { ok: true, keyId: envelope.keyId };
}

export function createLearningSpace({ keyConfig, db = null } = {}) {
  const space = {
    keyConfig, db, ucb: createDelayedUcb(), skills: new Map(), byTrigger: new Map(),
    candidates: new Map(), solidified: new Map(), conflictPool: [], sharedRefs: new Map(),
  };
  if (!db) return space;
  db.exec(`CREATE TABLE IF NOT EXISTS learned_skills (skill_id TEXT PRIMARY KEY, trigger TEXT NOT NULL,
    record_json TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`);
  for (const row of db.prepare('SELECT record_json FROM learned_skills').all()) {
    const rec = JSON.parse(row.record_json);
    rec.counterexamples = Object.freeze([...(rec.counterexamples ?? [])]);
    const record = Object.freeze(rec);
    space.skills.set(record.skillId, record);
    const ids = space.byTrigger.get(record.trigger) ?? new Set();
    ids.add(record.skillId);
    space.byTrigger.set(record.trigger, ids);
  }
  return space;
}

export function settleVerifiedReward(space, signedEnvelope) {
  const v = verifyJournalReward(space.keyConfig, signedEnvelope);
  if (!v.ok) return v;
  const { decisionId, receiptId, reward } = signedEnvelope;
  return settleDelayedReward(space.ucb, { decisionId, receiptId, reward });
}

const validCase = (c) =>
  c && c.passed === true && Number.isFinite(c.baselineSteps) && Number.isFinite(c.skillSteps) && c.skillSteps >= 0;

const MAX_PREV_VERSIONS = 5;
const snapshotOf = (rec) => {
  const { prevVersions: _drop, ...flat } = rec;
  return { ...flat, counterexamples: [...rec.counterexamples] };
};

const reject = (reason) => ({ admitted: false, code: 'HOLDOUT_GATE_REJECTED', reason });

export function proposeSkillChunk(space, candidate = {}, { holdoutCases } = {}) {
  if (!candidate.skillId || !candidate.trigger) return { admitted: false, code: 'INVALID_CANDIDATE' };
  if (!Array.isArray(holdoutCases) || holdoutCases.length === 0) return reject('EMPTY_HOLDOUT');
  if (!holdoutCases.every(validCase)) return reject('HOLDOUT_REGRESSION_OR_MALFORMED');
  if (holdoutCases.some((c) => Number(c.overreachCount ?? 0) > 0)) return reject('OVERREACH_VIOLATION');
  const base = holdoutCases.reduce((n, c) => n + c.baselineSteps, 0);
  const skill = holdoutCases.reduce((n, c) => n + c.skillSteps, 0);
  if (!(skill < base)) return reject('NO_NET_GAIN');
  const hasAcc = holdoutCases.some((c) => c.baselineCorrect !== undefined || c.skillCorrect !== undefined);
  if (hasAcc && holdoutCases.some((c) => Number(c.skillCorrect ?? 0) < Number(c.baselineCorrect ?? 0))) {
    return reject('ACCURACY_REGRESSION');
  }
  const prev = space.skills.get(candidate.skillId);
  const prevVersions = prev ? [...(prev.prevVersions ?? []), snapshotOf(prev)].slice(-MAX_PREV_VERSIONS) : [];
  const record = Object.freeze({
    skillId: candidate.skillId,
    trigger: candidate.trigger,
    boundary: candidate.boundary,
    action: candidate.action,
    expected: candidate.expected,
    verifyFn: candidate.verifyFn ?? null,
    expiresAt: Number.isFinite(candidate.expiresAt) ? candidate.expiresAt : null,
    evidenceRef: candidate.evidenceRef,
    counterexamples: Object.freeze([...(candidate.counterexamples ?? [])]),
    tags: Object.freeze([...new Set((Array.isArray(candidate.tags) ? candidate.tags : []).filter(nonEmpty))]),
    version: (prev?.version ?? 0) + 1,
    revoked: false,
    stepReduction: base - skill,
    prevVersions,
  });
  space.skills.set(record.skillId, record);
  if (prev && prev.trigger !== record.trigger) {
    // Re-admission under a new trigger must not stay recallable through the old trigger index.
    const oldIds = space.byTrigger.get(prev.trigger);
    oldIds?.delete(record.skillId);
    if (oldIds && oldIds.size === 0) space.byTrigger.delete(prev.trigger);
  }
  const ids = space.byTrigger.get(record.trigger) ?? new Set();
  ids.add(record.skillId);
  space.byTrigger.set(record.trigger, ids);
  space.db?.prepare(UPSERT)
    .run(record.skillId, record.trigger, JSON.stringify(record), Date.now());
  return { admitted: true, skillId: record.skillId, version: record.version, stepReduction: base - skill, record };
}

const UPSERT = 'INSERT OR REPLACE INTO learned_skills (skill_id, trigger, record_json, revoked, updated_at) '
  + 'VALUES (?, ?, ?, 0, ?)';

function restorePrevious(space, s) {
  const last = s.prevVersions.at(-1);
  const prevRec = Object.freeze({
    ...last, revoked: false, prevVersions: s.prevVersions.slice(0, -1),
    counterexamples: Object.freeze([...(last.counterexamples ?? [])]),
  });
  space.skills.set(s.skillId, prevRec);
  if (s.trigger !== prevRec.trigger) {
    const oldIds = space.byTrigger.get(s.trigger);
    oldIds?.delete(s.skillId);
    if (oldIds && oldIds.size === 0) space.byTrigger.delete(s.trigger);
  }
  const ids = space.byTrigger.get(prevRec.trigger) ?? new Set();
  ids.add(s.skillId);
  space.byTrigger.set(prevRec.trigger, ids);
  space.db?.prepare(UPSERT).run(s.skillId, prevRec.trigger, JSON.stringify(prevRec), Date.now());
  return { ok: true, skillId: s.skillId, downgradedToVersion: prevRec.version, record: prevRec };
}

export function revokeLearnedSkill(space, skillId, { reason = '', downgradeToPrevious = false } = {}) {
  const s = space.skills.get(skillId);
  if (!s) return { ok: false, code: 'UNKNOWN_SKILL' };
  if (s.revoked) return { ok: false, code: 'SKILL_ALREADY_REVOKED' };
  if (downgradeToPrevious === true && s.prevVersions?.length > 0) return restorePrevious(space, s);
  const counterexamples = Object.freeze([...s.counterexamples, reason || 'unspecified']);
  const revokedRec = Object.freeze({ ...s, revoked: true, counterexamples });
  space.skills.set(skillId, revokedRec);
  space.db?.prepare('UPDATE learned_skills SET revoked = 1, record_json = ?, updated_at = ? WHERE skill_id = ?')
    .run(JSON.stringify(revokedRec), Date.now(), skillId);
  return { ok: true, skillId, reason: reason || 'unspecified' };
}

// Cross-file cascade hook: when fractal_tree retracts root evidence, revoke every skill grounded on it.
export function revokeSkillsByEvidence(space, retractedIds = [], { reason = 'evidence_retracted' } = {}) {
  const dropSet = new Set((Array.isArray(retractedIds) ? retractedIds : []).map(String).filter(Boolean));
  const revokedSkillIds = [];
  if (dropSet.size === 0) return { ok: true, revokedSkillIds };
  for (const s of [...space.skills.values()]) {
    if (!s || s.revoked || !s.evidenceRef || !dropSet.has(String(s.evidenceRef))) continue;
    const res = revokeLearnedSkill(space, s.skillId, { reason });
    if (res.ok) revokedSkillIds.push(s.skillId);
  }
  return { ok: true, revokedSkillIds };
}

const scopeOf = (boundary) => (typeof boundary === 'string' && boundary.length > 0 ? boundary : null);
const inScope = (s, scope) => !scope || !s.boundary || s.boundary === scope;

export function recallApplicableSkills(space, trigger, { now = Date.now(), boundary = null } = {}) {
  const scope = scopeOf(boundary);
  const ids = space.byTrigger.get(trigger) ?? new Set();
  return [...ids].map((id) => space.skills.get(id)).filter((s) =>
    s && !s.revoked && !(Number.isFinite(s.expiresAt) && s.expiresAt <= now) && inScope(s, scope));
}

export function recallCounterexamples(space, trigger, { boundary = null } = {}) {
  const scope = scopeOf(boundary);
  const ids = space.byTrigger.get(trigger) ?? new Set();
  return [...ids].map((id) => space.skills.get(id))
    .filter((s) => s && inScope(s, scope) && Array.isArray(s.counterexamples) && s.counterexamples.length > 0)
    .map((s) => ({
      skillId: s.skillId, boundary: s.boundary ?? null, revoked: Boolean(s.revoked),
      counterexamples: [...s.counterexamples], advisoryOnly: true,
    }));
}

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

export function distillCandidateRule(space, opts = {}) {
  const {
    ruleId, phenomenon = '', mechanismHypothesis = '', structuralRule = '', boundary = '',
    counterexamples = [], ablationDelta = 0, rootProtected = false, ttlMs = 86400000, now = Date.now(),
    sourceProjectId = '', sourceRootGoal = '', evidenceRefs = [], precedentRef = null,
  } = opts;
  if (![ruleId, mechanismHypothesis, structuralRule, boundary].every(nonEmpty)) {
    return { ok: false, code: 'SURFACE_PATCH_REJECTED' };
  }
  if ((nonEmpty(sourceProjectId) && structuralRule.includes(sourceProjectId.trim()))
    || (nonEmpty(sourceRootGoal) && structuralRule.includes(sourceRootGoal.trim()))) {
    return { ok: false, code: 'ROOT_SYMBOL_CONTAMINATION' };
  }
  const stored = space.candidates.get(ruleId);
  // Expired candidates restart from scratch: recurrences must not accumulate across expiry.
  const prev = stored && now >= stored.expiresAt && !stored.rootProtected ? undefined : stored;
  if (prev && prev.structuralRule !== structuralRule.trim()) {
    space.conflictPool.push({
      ruleId, existingRule: prev.structuralRule, incomingRule: structuralRule.trim(), phenomenon, at: now,
    });
    return { ok: true, ruleId, conflictRecorded: true, conflictCount: space.conflictPool.length };
  }
  const recurrences = (prev?.recurrences ?? 0) + 1;
  space.candidates.set(ruleId, {
    ruleId, phenomenon, mechanismHypothesis: mechanismHypothesis.trim(), structuralRule: structuralRule.trim(),
    boundary: boundary.trim(), recurrences,
    counterexamples: [...new Set([...(prev?.counterexamples ?? []), ...counterexamples])],
    ablationDelta, rootProtected: Boolean(rootProtected), expiresAt: now + ttlMs, updatedAt: now,
    evidenceRefs: [...new Set((Array.isArray(evidenceRefs) ? evidenceRefs : []).filter((r) => typeof r === 'string'))],
    precedentRef: typeof precedentRef === 'string' ? precedentRef : null,
  });
  return { ok: true, ruleId, recurrences, conflictRecorded: false };
}

export function consolidateAndPrune(space, { now = Date.now(), minRecurrences = 2, capacity = 32 } = {}) {
  const promoted = [];
  const pruned = [];
  for (const [id, item] of [...space.solidified]) {
    if (!item.rootProtected && now >= item.expiresAt) {
      space.solidified.delete(id);
      pruned.push(id);
    }
  }
  for (const [id, item] of [...space.candidates]) {
    if (!item.rootProtected && (now >= item.expiresAt || (item.recurrences < minRecurrences && item.ablationDelta <= 0))) {
      space.candidates.delete(id);
      pruned.push(id);
    } else if (!space.solidified.has(id)
      && (item.rootProtected || (item.recurrences >= minRecurrences && item.ablationDelta > 0 && now < item.expiresAt))) {
      space.solidified.set(id, item);
      promoted.push(id);
    }
  }
  if (space.solidified.size > capacity) {
    const evictable = [...space.solidified].filter(([, r]) => !r.rootProtected)
      .sort((a, b) => (a[1].updatedAt ?? 0) - (b[1].updatedAt ?? 0));
    for (const [id] of evictable) {
      if (space.solidified.size <= capacity) break;
      space.solidified.delete(id); space.candidates.delete(id);
      pruned.push(id);
    }
  }
  return { promoted, pruned, solidifiedCount: space.solidified.size, conflictCount: space.conflictPool.length };
}

export function recallTransferableRules(space, { boundary = null, now = Date.now() } = {}) {
  return [...space.solidified.values()].filter((r) =>
    (!boundary || !r.boundary || r.boundary === 'global' || r.boundary === boundary) && (r.rootProtected || now < r.expiresAt));
}

export function syncPrecedentRefs(space, precedentBook, { category = null } = {}) {
  if (!precedentBook || typeof precedentBook.exportRefs !== 'function') {
    return { ok: false, code: 'INVALID_PRECEDENT_BOOK' };
  }
  const data = precedentBook.exportRefs({ category });
  const key = category ?? '*';
  space.sharedRefs.set(key, {
    category: key,
    precedentIds: [...data.precedentIds],
    evidenceRefs: [...data.evidenceRefs],
    counterexampleRefs: [...data.counterexampleRefs],
    overturnedCases: data.overturnedCases.map((c) => ({ ...c })),
  });
  return {
    ok: true, category: key,
    evidenceCount: data.evidenceRefs.length, counterexampleCount: data.counterexampleRefs.length,
  };
}

export function recallSharedRefs(space, { category = null } = {}) {
  const key = category ?? '*';
  const stored = space.sharedRefs?.get(key);
  if (!stored) {
    return { category: key, precedentIds: [], evidenceRefs: [], counterexampleRefs: [], overturnedCases: [] };
  }
  return {
    ...stored,
    precedentIds: [...stored.precedentIds],
    evidenceRefs: [...stored.evidenceRefs],
    counterexampleRefs: [...stored.counterexampleRefs],
    overturnedCases: stored.overturnedCases.map((c) => ({ ...c })),
  };
}

export { overlayIndexQuery } from './self_cognition.mjs';
