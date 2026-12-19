// runtime/secret_memorial.mjs - E1 secret memorial channel: write-only ledger; chancery sees placeholders, censor sees full text.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createSecretMemorial({ dataDir, now = () => Date.now() }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'secret_memorial.jsonl');
  const readAll = () => {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  };

  const TTL = { URGENT: 2 * 3600 * 1000, PUBLIC: 24 * 3600 * 1000, SECRET: 48 * 3600 * 1000 };
  const EMPTY = new Set(['已收到', '已阅', '收到', 'ok', 'ack']);
  const gfile = path.join(dataDir, 'grievance_book.jsonl');
  const append = (f, row) => fs.appendFileSync(f, `${JSON.stringify(row)}\n`);

  function submit({ fromNode, subject, body, channel = 'SECRET' } = {}) {
    if (!(channel in TTL)) return { ok: false, code: 'INVALID_CHANNEL' };
    if (!fromNode || typeof body !== 'string' || !body.trim()) return { ok: false, code: 'INVALID_MEMORIAL' };
    const memorialId = `mem-${crypto.randomUUID()}`;
    append(file, { memorialId, fromNode, subject, body, channel, dueAt: now() + TTL[channel], at: now() });
    return { ok: true, memorialId };
  }

  const listChanceryPlaceholders = () => readAll().filter((r) => !r.type).map(({ memorialId, at }) => ({ memorialId, at }));
  const listCensorFull = () => readAll().filter((r) => !r.type);

  function reply({ memorialId, handler, opinion, expectedDoneAt = null } = {}) {
    const text = typeof opinion === 'string' ? opinion.trim() : '';
    if (!handler || text.length < 4 || EMPTY.has(text.toLowerCase())) return { ok: false, code: 'EMPTY_REPLY_FORBIDDEN' };
    if (!readAll().some((r) => r.memorialId === memorialId && !r.type)) return { ok: false, code: 'UNKNOWN_MEMORIAL' };
    append(file, { type: 'reply', memorialId, handler, opinion: text, expectedDoneAt, at: now() });
    return { ok: true };
  }

  function checkOverdueEscalations() {
    const all = readAll();
    const out = [];
    for (const m of all.filter((r) => !r.type && r.dueAt)) {
      if (all.some((r) => r.type === 'reply' && r.memorialId === m.memorialId) || now() <= m.dueAt) continue;
      const prev = all.filter((r) => r.type === 'escalate' && r.memorialId === m.memorialId).length;
      if (prev > 0) continue;
      append(file, { type: 'escalate', memorialId: m.memorialId, escalatedLevel: prev + 1, at: now() });
      out.push({ memorialId: m.memorialId, escalatedLevel: prev + 1 });
    }
    return out;
  }

  const readG = () => (fs.existsSync(gfile)
    ? fs.readFileSync(gfile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []);
  const getGrievance = (id) => readG().filter((g) => g.grievanceId === id && g.status).pop() ?? null;

  function fileGrievance({ reporter, summary } = {}) {
    if (!reporter || !summary) return { ok: false, code: 'INVALID_GRIEVANCE' };
    const grievanceId = `gr-${crypto.randomUUID()}`;
    append(gfile, { grievanceId, reporter, summary, status: 'OPEN', at: now() });
    return { ok: true, grievanceId };
  }

  function closeGrievance({ grievanceId, actor, resolutionType = null, evidenceRef = null } = {}) {
    if (!getGrievance(grievanceId)) return { ok: false, code: 'UNKNOWN_GRIEVANCE' };
    if (!['RESOLVED', 'INVALID', 'ARCHIVED'].includes(resolutionType) || !evidenceRef) {
      append(gfile, { grievanceId, actor, violation: 'SILENT_CLOSE', status: 'OPEN', at: now() });
      return { ok: false, code: 'SILENT_CLOSE_FORBIDDEN' };
    }
    append(gfile, { grievanceId, actor, resolutionType, evidenceRef, status: 'CLOSED', at: now() });
    return { ok: true };
  }

  return {
    submit, listChanceryPlaceholders, listCensorFull, reply, checkOverdueEscalations, fileGrievance, closeGrievance, getGrievance,
  };
}
