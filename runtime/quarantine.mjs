// runtime/quarantine.mjs - B8 exile zone: persistent exile records; return needs an independent regression-free verifier.
import fs from 'node:fs';
import path from 'node:path';

export function createQuarantine({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'quarantine.jsonl');
  let rows = [];
  let loadedSize = -1;
  // Reload when another handle appended to the shared file, so every instance sees current exile records.
  const load = () => {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size === loadedSize) return;
    rows = [];
    if (size > 0) {
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch (err) {
          throw new Error(`QUARANTINE_STORE_CORRUPT: ${err.message}`);
        }
      }
    }
    loadedSize = size;
  };
  load();
  const append = (row) => {
    load();
    const full = { ...row, at: Date.now() };
    fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
    load();
    return full;
  };
  const latest = (targetId) => (load(), rows).filter((r) => r.targetId === targetId).at(-1);
  const isExiled = (targetId) => latest(targetId)?.action === 'exile';

  function exile({ targetId, reason, by }) {
    if (!targetId || !by) return { ok: false, code: 'INVALID_EXILE' };
    append({ action: 'exile', targetId, reason, by });
    return { ok: true };
  }

  function rehabilitate({ targetId, verifiedBy, regressionFree = false }) {
    const last = latest(targetId);
    if (last?.action !== 'exile') return { ok: false, code: 'NOT_EXILED' };
    if (regressionFree !== true || !verifiedBy || verifiedBy === last.by) return { ok: false, code: 'INVALID_REHABILITATION' };
    append({ action: 'rehabilitate', targetId, verifiedBy });
    return { ok: true };
  }

  return { exile, isExiled, rehabilitate };
}
