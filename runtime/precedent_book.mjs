// runtime/precedent_book.mjs - P7-B precedent book: same-case-same-verdict, audited deviations, recused overturn (append-only JSONL).
import fs from 'node:fs';
import path from 'node:path';
import { createCorrectionEntry } from '../kernel/institution_grammar.mjs';

const REASONS = ['NEW_LAW_SUPERSEDES_OLD', 'FACTS_MATERIALLY_DIFFERENT', 'PRECEDENT_MARKED_DOUBTFUL'];
const BASES = ['NEW_FACTS', 'LAW_MISAPPLIED', 'INVALID_DEVIATION'];

export function createPrecedentBook({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'precedent_book.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        if (err instanceof SyntaxError) throw new Error('PRECEDENT_STORE_CORRUPT: ' + err.message);
        throw err;
      }
    }
  }
  const persist = (row) => {
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    rows.push(row);
  };
  const decisions = () => rows.filter((r) => r.type === 'decision');
  const overturned = (caseId) => rows.some((r) => r.type === 'overturn' && r.caseId === caseId);
  const validPrecedents = (category) => decisions().filter((d) => d.category === category && !overturned(d.caseId));
  const normRefs = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean);

  function recordDecision(input = {}) {
    const { caseId, category, facts, lawRef, verdict, owner, isFirstCase = false, citedPrecedentId = null, deviation = null } = input;
    const evidenceRefs = normRefs(input.evidenceRefs);
    const counterexampleRefs = normRefs(input.counterexampleRefs);
    if (!caseId || !category || !verdict || !owner || decisions().some((d) => d.caseId === caseId)) {
      return { ok: false, code: 'INVALID_DECISION' };
    }
    const existing = validPrecedents(category);
    if (existing.length > 0 || !isFirstCase) {
      if (existing.length > 0) {
        const cited = existing.find((d) => d.caseId === citedPrecedentId);
        if (!cited) return { ok: false, code: 'CITATION_REQUIRED' };
        const legal = deviation && REASONS.includes(deviation.reasonType) && deviation.approvedBy;
        if (cited.verdict !== verdict && !legal) return { ok: false, code: 'INVALID_DEVIATION' };
      }
    }
    const entry = { type: 'decision', caseId, category, facts, lawRef, verdict, owner, citedPrecedentId, deviation,
      evidenceRefs, counterexampleRefs, at: Date.now() };
    persist(entry);
    return { ok: true, entry };
  }

  function overturn({ caseId, reviewer, basis, newVerdict } = {}) {
    const orig = decisions().find((d) => d.caseId === caseId);
    if (!orig) return { ok: false, code: 'UNKNOWN_CASE' };
    if (reviewer === orig.owner) return { ok: false, code: 'SELF_OVERTURN_FORBIDDEN' };
    if (!reviewer || !BASES.includes(basis) || !newVerdict) return { ok: false, code: 'INVALID_OVERTURN_BASIS' };
    persist({ type: 'overturn', caseId, reviewer, basis, newVerdict, at: Date.now() });
    return { ok: true };
  }

  function exportRefs({ category = null } = {}) {
    const matching = decisions().filter((d) => !category || d.category === category);
    const uniq = (arr) => [...new Set(arr)];
    const ids = new Set(matching.map((d) => d.caseId));
    return {
      category,
      precedentIds: uniq(matching.filter((d) => !overturned(d.caseId)).map((d) => d.caseId)),
      evidenceRefs: uniq(matching.flatMap((d) => normRefs(d.evidenceRefs))),
      counterexampleRefs: uniq(matching.flatMap((d) => normRefs(d.counterexampleRefs))),
      overturnedCases: rows.filter((r) => r.type === 'overturn' && ids.has(r.caseId))
        .map((r) => ({ caseId: r.caseId, basis: r.basis, newVerdict: r.newVerdict })),
    };
  }

  const list = () => rows.map((r) => ({ ...r }));
  return { recordDecision, overturn, list, exportRefs };
}

// Appeal ledger: a different person reviews a veto; overturns add an append-only correction entry.
const VERDICTS = new Set(['UPHOLD', 'OVERTURN']);

export function createAppealReview({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'appeal_ledger.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`APPEAL_LEDGER_CORRUPT: ${err.message}`);
      }
    }
  }
  const lastSeal = () => rows.filter((r) => r.correctionEntry).map((r) => r.correctionEntry.sealSha).pop() ?? 'GENESIS';

  function review({ appealId, originalVetoId, originalVetoer, originalSha, appellant, reviewer, verdict }) {
    if (!appealId || !originalVetoId || !reviewer || !VERDICTS.has(verdict)) return { ok: false, code: 'INVALID_APPEAL' };
    if (reviewer === originalVetoer) return { ok: false, code: 'SELF_REVIEW_FORBIDDEN' };
    const entry = { type: 'appeal', appealId, originalVetoId, originalVetoer, originalSha, appellant, reviewer, verdict, at: Date.now() };
    const correctionEntry = verdict === 'OVERTURN'
      ? createCorrectionEntry({
        correctsId: originalVetoId, reasonRef: appealId, originalSha, payload: { overturned: true, reviewer }, prevSeal: lastSeal(),
      })
      : null;
    const row = correctionEntry ? { ...entry, correctionEntry } : entry;
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    rows.push(row);
    return correctionEntry ? { ok: true, entry, correctionEntry } : { ok: true, entry };
  }

  return { review, listAppeals: () => rows.map((r) => ({ ...r })) };
}
