// Append-only hash-chained seal log. The channel exposes no update or delete method.
import crypto from 'node:crypto';
import fs from 'node:fs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sealOf = (prev, seq, at, entry) => sha256(`${prev}|${seq}|${at}|${JSON.stringify(entry)}`);

function readRows(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0).map((l) => {
    try {
      return JSON.parse(l);
    } catch (_e) {
      return null;
    }
  });
}

export function openSealChannel(filePath) {
  const verifySealedLog = () => {
    let prev = 'GENESIS';
    const rows = readRows(filePath);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ok = r && r.seq === i + 1 && r.prevSeal === prev && r.seal === sealOf(prev, r.seq, r.at, r.entry);
      if (!ok) return { ok: false, code: 'AUDIT_SEAL_BROKEN', brokenSeq: i + 1 };
      prev = r.seal;
    }
    return { ok: true, count: rows.length };
  };
  return {
    appendSeal(entry) {
      const rows = readRows(filePath).filter(Boolean);
      const last = rows[rows.length - 1];
      const seq = rows.length + 1;
      const at = new Date().toISOString();
      const prevSeal = last ? last.seal : 'GENESIS';
      const selfAuditNodeId = entry?.selfAuditNodeId ?? 'unspecified';
      const row = { seq, at, prevSeal, selfAuditNodeId, entry, seal: sealOf(prevSeal, seq, at, entry) };
      fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`);
      return { ok: true, seq, seal: row.seal };
    },
    readOnlyDigestLog: () => readRows(filePath).filter(Boolean).map((r) => ({ seq: r.seq, at: r.at, seal: r.seal })),
    verifySealedLog,
  };
}
