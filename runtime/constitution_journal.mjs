// runtime/constitution_journal.mjs - constitution revision history: unbroken version chain plus integrity seal per revision.
import fs from 'node:fs';
import path from 'node:path';
import { createIntegritySeal } from '../kernel/institution_grammar.mjs';

export function createConstitutionJournal({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'constitution_journal.jsonl');
  const rows = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`CONSTITUTION_JOURNAL_CORRUPT: ${err.message}`);
      }
    }
  }

  function recordRevision({ versionFrom, versionTo, drafter, signer, text, clauseRange, appendix, supersededClauses, deprecatesRefs }) {
    const deprecated = Array.isArray(deprecatesRefs) ? deprecatesRefs : supersededClauses;
    if (!Array.isArray(deprecated)) return { ok: false, code: 'MISSING_DEPRECATION_LIST' };
    const last = rows[rows.length - 1];
    const chainOk = last ? versionFrom === last.versionTo : versionFrom === 'v0';
    if (!chainOk) return { ok: false, code: 'VERSION_CHAIN_BROKEN' };
    if (typeof text !== 'string' || !text.trim() || !drafter || !signer || !versionTo) return { ok: false, code: 'INVALID_REVISION' };
    const seal = { ...createIntegritySeal({ clauseRange, appendix, text }), deprecatesRefs: deprecated };
    const entry = {
      versionFrom, versionTo, drafter, signer, clauseRange, appendix, supersededClauses: deprecated,
      deprecatesRefs: deprecated, seal, at: Date.now(),
    };
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
    rows.push(entry);
    return { ok: true, entry };
  }

  return { recordRevision, listRevisions: () => rows.map((r) => ({ ...r })) };
}
