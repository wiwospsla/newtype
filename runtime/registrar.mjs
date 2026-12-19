// runtime/registrar.mjs - clause-to-code existence ledger. Writes re-read the file and swap it in via .tmp rename.
import fs from 'node:fs';
import path from 'node:path';

export function createRegistrar({ dataDir, repoRoot }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'registrar_ledger.jsonl');
  const load = () => {
    if (!fs.existsSync(file)) return [];
    const rows = [];
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`REGISTRAR_LEDGER_CORRUPT: ${err.message}`);
      }
    }
    return rows;
  };
  let rows = load();

  function register({ clauseId, codePath, handleFn, contract = null }) {
    if (!clauseId || !codePath || !handleFn) return { ok: false, code: 'INVALID_REGISTRATION' };
    const fresh = load();
    const entry = { clauseId, codePath, handleFn, contract, registeredAt: Date.now() };
    const next = [...fresh, entry];
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, next.map((r) => `${JSON.stringify(r)}\n`).join(''));
    fs.renameSync(tmp, file);
    rows = next;
    return { ok: true, entry };
  }

  function auditExistence() {
    const alive = [];
    const missing = [];
    for (const r of rows) (fs.existsSync(path.join(repoRoot, r.codePath)) ? alive : missing).push(r);
    return { alive, missing, total: rows.length };
  }

  return { register, auditExistence, list: () => rows.map((r) => ({ ...r })) };
}
