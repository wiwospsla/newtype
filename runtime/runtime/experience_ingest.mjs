// runtime/experience_ingest.mjs - Strict Experience Schema v1 validator, idempotent seeder & batch importer.
// Refuses vague venting, missing scope boundaries, missing root causes, or missing evidenceRefs.
// Also bridges live blackboard utterances into schema-checked candidate reports without auto-poisoning active rules.
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { createScopedLearningStore } from './scoped_learning_loop.mjs';

const VALID_BOUNDARIES = new Set([
  'global', 'ui_layout', 'proxy_llm', 'persistence_db',
  'narrative_rp', 'arch_gates', 'spatial_ego', 'communication',
]);
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2']);
const VALID_STATUSES = new Set(['ACTIVE', 'NARROWED', 'REVOKED']);
const VALID_POLARITIES = new Set(['lesson', 'experience']);
const VALID_ROLES = new Set(['human_engineer', 'operator', 'agent']);
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

function inferPolarity(raw) {
  if (VALID_POLARITIES.has(raw.polarity)) return raw.polarity;
  const id = String(raw.ruleId || '');
  const txt = `${raw.rule || ''} ${raw.antiPattern || ''}`;
  if (/^exp_anti_|不准|严禁|禁止|不许|拒绝/.test(id + txt)) return 'lesson';
  return 'experience';
}

function inferRole(raw) {
  if (VALID_ROLES.has(raw.role)) return raw.role;
  const b = String(raw.boundary || '');
  if (b === 'arch_gates' || b === 'spatial_ego' || b === 'persistence_db') return 'human_engineer';
  if (b === 'ui_layout' || b === 'communication') return 'operator';
  return 'agent';
}

export function validateExperienceEntry(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'NOT_AN_OBJECT' };
  }
  const missing = [];
  for (const key of ['ruleId', 'boundary', 'severity', 'symptom', 'rootCause', 'antiPattern', 'rule', 'evidenceRef', 'status']) {
    if (!nonEmpty(raw[key])) missing.push(key);
  }
  if (!Array.isArray(raw.triggers) || raw.triggers.filter(nonEmpty).length < 1) missing.push('triggers');
  if (!Array.isArray(raw.counterexamples) || raw.counterexamples.filter(nonEmpty).length < 1) {
    missing.push('counterexamples');
  }
  if (missing.length > 0) {
    return { ok: false, code: 'SCHEMA_MISSING_FIELDS', missing };
  }
  if (!VALID_BOUNDARIES.has(raw.boundary)) {
    return { ok: false, code: 'INVALID_BOUNDARY', boundary: raw.boundary };
  }
  if (!VALID_SEVERITIES.has(raw.severity)) {
    return { ok: false, code: 'INVALID_SEVERITY', severity: raw.severity };
  }
  if (!VALID_STATUSES.has(raw.status)) {
    return { ok: false, code: 'INVALID_STATUS', status: raw.status };
  }
  const entry = {
    ruleId: raw.ruleId.trim().slice(0, 64),
    boundary: raw.boundary.trim(),
    severity: raw.severity.trim(),
    polarity: inferPolarity(raw),
    role: inferRole(raw),
    symptom: raw.symptom.trim().slice(0, 220),
    rootCause: raw.rootCause.trim().slice(0, 220),
    antiPattern: raw.antiPattern.trim().slice(0, 220),
    rule: raw.rule.trim().slice(0, 260),
    triggers: [...new Set(raw.triggers.map((t) => String(t).trim()).filter(Boolean))].slice(0, 8),
    evidenceRef: raw.evidenceRef.trim().slice(0, 120),
    status: raw.status.trim(),
    counterexamples: raw.counterexamples.map((c) => String(c).trim()).filter(Boolean).slice(0, 4),
    rawExcerpt: nonEmpty(raw.rawExcerpt) ? raw.rawExcerpt.trim().slice(0, 120) : '',
  };
  return { ok: true, entry };
}

export function ingestExperiencesIntoStore({ dataDir, entries = [], source = 'schema_seed_v1' } = {}) {
  const store = createScopedLearningStore(dataDir);
  const accepted = [];
  const rejected = [];
  for (const raw of (Array.isArray(entries) ? entries : [])) {
    const v = validateExperienceEntry(raw);
    if (!v.ok) {
      rejected.push({ ruleId: raw?.ruleId ?? null, code: v.code, missing: v.missing ?? null });
      continue;
    }
    const res = store.distillStructured(v.entry, { source });
    if (res.ok) accepted.push({ ruleId: res.ruleId, boundary: res.boundary, updated: Boolean(res.updated) });
    else rejected.push({ ruleId: v.entry.ruleId, code: res.code });
  }
  return {
    ok: true,
    schema: 'newtype.experience.v1',
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    accepted,
    rejected,
    totalRules: store.getState().rules.length,
  };
}

export function loadSeedExperiences(repoRoot) {
  const file = path.join(repoRoot, 'contracts', 'seeded_experiences.json');
  if (!fs.existsSync(file)) return [];
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(doc.entries) ? doc.entries : [];
  } catch {
    return [];
  }
}

export function seedDefaultExperiencesIfEmpty({ dataDir, repoRoot } = {}) {
  const store = createScopedLearningStore(dataDir);
  if ((store.getState().rules || []).length > 0) {
    return { ok: true, skipped: true, totalRules: store.getState().rules.length };
  }
  const entries = loadSeedExperiences(repoRoot);
  return ingestExperiencesIntoStore({ dataDir, entries, source: 'seeded_experiences_v1' });
}

export function exportExperiencePack({ dataDir, polarity = '', role = '', boundary = '' } = {}) {
  const store = createScopedLearningStore(dataDir);
  const st = store.getState();
  const pol = VALID_POLARITIES.has(polarity) ? polarity : '';
  const rl = VALID_ROLES.has(role) ? role : '';
  const bd = VALID_BOUNDARIES.has(boundary) ? boundary : '';
  const all = (st.rules || []).filter((r) => !r.revoked).map((r) => ({
    ruleId: r.ruleId,
    boundary: r.boundary,
    severity: r.severity || 'P1',
    polarity: inferPolarity(r),
    role: inferRole(r),
    symptom: r.symptom || '',
    rootCause: r.rootCause || '',
    antiPattern: r.antiPattern || '',
    rule: r.rule || '',
    triggers: Array.isArray(r.triggers) ? r.triggers : [],
    evidenceRef: (r.evidenceRefs && r.evidenceRefs[0]) || r.evidenceRef || 'local_store',
    status: r.status || 'ACTIVE',
    counterexamples: Array.isArray(r.counterexamples) && r.counterexamples.length ? r.counterexamples : ['不得脱离原作用域套用'],
    rawExcerpt: r.rawExcerpt || '',
  }));
  const filtered = all.filter((r) => (!pol || r.polarity === pol) && (!rl || r.role === rl) && (!bd || r.boundary === bd));
  return {
    ok: true,
    schema: 'newtype.experience_pack.v1',
    filters: { polarity: pol || 'all', role: rl || 'all', boundary: bd || 'all' },
    totalCount: filtered.length,
    lessonCount: filtered.filter((r) => r.polarity === 'lesson').length,
    experienceCount: filtered.filter((r) => r.polarity === 'experience').length,
    entries: filtered,
  };
}

export function importExperiencePack({ dataDir, pack = null, source = 'experience_pack_import' } = {}) {
  const entries = Array.isArray(pack) ? pack : (Array.isArray(pack?.entries) ? pack.entries : null);
  if (!entries) return { ok: false, code: 'INVALID_EXPERIENCE_PACK' };
  const res = ingestExperiencesIntoStore({ dataDir, entries, source });
  return { ...res, packSchema: pack?.schema || 'newtype.experience_pack.v1' };
}
