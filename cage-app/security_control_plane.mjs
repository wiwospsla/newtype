// cage-app/security_control_plane.mjs — 生产级安全控制平面（零外部依赖）
// ① 安全响应头 ② 密钥脱敏 DLP ③ 全局急停 Kill-Switch ④ SHA-256 哈希链审计日志 ⑤ 高危动作人工审批票据
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault, readJsonOr, writeJsonAtomic } from '../core/safe_io.mjs';

const MAX_AUDIT_BYTES = 16 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_AUDIT_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

export const GENESIS = 'GENESIS';
const TERMINAL = new Set(['completed', 'aborted', 'failed']);

export const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'self'",
});

/** 给每个响应统一加安全头（writeHead 会与 setHeader 的头合并） */
export function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  return res;
}

// 顺序重要：更具体的 sk-ant- 必须排在通用 sk- 之前
const SECRET_RULES = [
  { kind: 'private_key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'anthropic_key', re: /sk-ant-[a-zA-Z0-9_-]{16,}/g },
  { kind: 'openai_key', re: /sk-[a-zA-Z0-9_-]{16,}/g },
  { kind: 'github_token', re: /ghp_[a-zA-Z0-9]{20,}/g },
  { kind: 'aws_access_key', re: /AKIA[0-9A-Z]{16}/g },
  { kind: 'bearer_token', re: /Bearer [a-zA-Z0-9._-]{20,}/g },
];

function redactString(s, acc) {
  let out = s;
  for (const { kind, re } of SECRET_RULES) {
    out = out.replace(re, () => { acc.count += 1; acc.kinds.add(kind); return `[REDACTED:${kind}]`; });
  }
  return out;
}
function redactDeep(v, acc, depth) {
  if (typeof v === 'string') return redactString(v, acc);
  if (depth > 12 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, acc, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) o[redactString(String(k), acc)] = redactDeep(x, acc, depth + 1);
  return o;
}

/** 确定性密钥脱敏：字符串或任意 JSON 结构；返回 { clean, redactedCount, kinds } */
export function redactSecrets(input) {
  const acc = { count: 0, kinds: new Set() };
  const clean = redactDeep(input, acc, 0);
  return { clean, redactedCount: acc.count, kinds: [...acc.kinds] };
}

const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
};
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const chainHash = (prevHash, body) => sha256(`${prevHash}\n${canonical(body)}`);
const bodyOf = (e) => ({ ts: e.ts, action: e.action, actor: e.actor, target: e.target, outcome: e.outcome, detail: e.detail });
const clip = (s, n) => String(s ?? '').slice(0, n);

export function createSecurityControlPlane({ dataDir, taskRunner = null, planeBus = null } = {}) {
  if (!dataDir) throw new Error('createSecurityControlPlane: 缺少 dataDir');
  const killFile = path.join(dataDir, 'kill_switch.json');
  const auditFile = path.join(dataDir, 'security_audit.jsonl');
  const approvalFile = path.join(dataDir, 'security_approvals.json');

  // ---- 审计哈希链 ----
  const readAuditLines = () => {
    let text = '';
    try { text = fs.readFileSync(auditFile, 'utf8'); } catch (e) { noteFault('security.audit.read', e, ''); }
    return text.split(/\r?\n/).filter((l) => l.trim());
  };
  let head = GENESIS; let entries = 0;
  for (const line of readAuditLines()) {
    try { const e = JSON.parse(line); if (typeof e?.hash === 'string') head = e.hash; } catch (e) { noteFault('security.audit.init', e, null); }
    entries += 1;
  }

  function recordAudit({ action, actor = 'system', target = '', outcome = 'ok', detail = {} } = {}) {
    const red = redactSecrets(detail ?? {});
    const body = { ts: new Date().toISOString(), action: clip(action, 120), actor: clip(actor, 80), target: clip(redactSecrets(target).clean, 300), outcome: clip(outcome, 40), detail: red.clean };
    const entry = { ...body, prevHash: head, hash: chainHash(head, body) };
    fs.mkdirSync(path.dirname(auditFile), { recursive: true });
    rotateIfBig(auditFile); fs.appendFileSync(auditFile, JSON.stringify(entry) + '\n', 'utf8');
    head = entry.hash; entries += 1;
    return entry;
  }

  function verifyAuditChain() {
    const lines = readAuditLines();
    if (lines.length === 0 && (entries > 0 || head !== GENESIS)) {
      return { ok: false, brokenAtIndex: 0, expectedHash: head, actualHash: GENESIS, reason: 'AUDIT_LOG_DELETED_OR_TRUNCATED' };
    }
    let prev = GENESIS;
    for (let i = 0; i < lines.length; i += 1) {
      let e = null;
      try { e = JSON.parse(lines[i]); } catch (err) { noteFault('security.audit.verify', err, null); }
      if (!e || typeof e !== 'object') return { ok: false, brokenAtIndex: i, expectedHash: '', actualHash: '', reason: 'UNPARSEABLE_LINE' };
      const expectedHash = chainHash(prev, bodyOf(e));
      if (e.prevHash !== prev || e.hash !== expectedHash) return { ok: false, brokenAtIndex: i, expectedHash, actualHash: String(e.hash ?? ''), reason: e.prevHash !== prev ? 'PREV_HASH_MISMATCH' : 'HASH_MISMATCH' };
      prev = e.hash;
    }
    if (entries > 0 && lines.length < entries) {
      return { ok: false, brokenAtIndex: lines.length, expectedHash: head, actualHash: prev, reason: 'AUDIT_LOG_TRUNCATED' };
    }
    return { ok: true, entries: lines.length, headHash: prev };
  }

  // ---- 急停（fail-closed：若 kill_switch.json 存在但损坏/不可读，绝不静默解除急停，保守上锁！）----
  const idleKill = { halted: false, reason: '', actor: '', since: '', abortedTasks: [] };
  let kill = { ...idleKill };
  if (fs.existsSync(killFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(killFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.halted === 'boolean') kill = { ...idleKill, ...parsed };
      else kill = { ...idleKill, halted: true, reason: 'KILL_FILE_CORRUPTED', actor: 'system', since: new Date().toISOString() };
    } catch (e) {
      noteFault('security.kill.read', e, null);
      kill = { ...idleKill, halted: true, reason: 'KILL_FILE_UNREADABLE', actor: 'system', since: new Date().toISOString() };
    }
  }
  const persistKill = () => writeJsonAtomic(killFile, kill);
  const emit = (kind, data) => { if (planeBus?.emit) { try { planeBus.emit({ plane: 'security', kind, data }); } catch (e) { noteFault('security.planeBus', e, null); } } };

  function engageKillSwitch({ reason = 'manual_emergency_stop', actor = 'human' } = {}) {
    const aborted = [];
    if (taskRunner) {
      for (const t of taskRunner.listTasks()) {
        if (TERMINAL.has(t.status)) continue;
        const r = taskRunner.abortTask(t.taskId, `EMERGENCY_HALT:${clip(reason, 100)}`);
        if (r.ok) aborted.push(t.taskId);
      }
    }
    kill = { halted: true, reason: clip(reason, 200), actor: clip(actor, 80), since: new Date().toISOString(), abortedTasks: aborted };
    persistKill();
    recordAudit({ action: 'kill_switch.engage', actor, outcome: 'halted', detail: { reason, abortedTasks: aborted } });
    emit('kill_switch.engaged', { reason: kill.reason, actor: kill.actor, abortedTasks: aborted });
    return { ok: true, ...getStatus() };
  }
  function releaseKillSwitch({ reason = 'manual_resume', actor = 'human' } = {}) {
    kill = { halted: false, reason: '', actor: clip(actor, 80), since: new Date().toISOString(), abortedTasks: [] };
    persistKill();
    recordAudit({ action: 'kill_switch.release', actor, outcome: 'resumed', detail: { reason } });
    emit('kill_switch.released', { reason: clip(reason, 200), actor: kill.actor });
    return { ok: true, ...getStatus() };
  }
  const isHalted = () => kill.halted === true;

  // ---- 审批 ----
  const readTickets = () => { const d = readJsonOr(approvalFile, { tickets: [] }, 'security.approvals.read'); return Array.isArray(d?.tickets) ? d.tickets : []; };
  const writeTickets = (tickets) => writeJsonAtomic(approvalFile, { tickets });
  const effStatus = (t) => (t.status === 'pending' && Date.parse(t.expiresAt) <= Date.now() ? 'expired' : t.status);

  function requestApproval({ action, target = '', reason = '', ttlMs = 300000 } = {}) {
    if (typeof action !== 'string' || !action.trim()) return { ok: false, error: 'ACTION_REQUIRED' };
    const ttl = Math.min(Math.max(Number(ttlMs) || 300000, 1000), 24 * 3600 * 1000);
    const now = Date.now();
    const ticket = {
      id: `apv-${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`, status: 'pending',
      action: clip(redactSecrets(action).clean, 120), target: clip(redactSecrets(target).clean, 300), reason: clip(redactSecrets(reason).clean, 500),
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ttl).toISOString(),
    };
    writeTickets([...readTickets(), ticket]);
    recordAudit({ action: 'approval.request', target: ticket.id, outcome: 'pending', detail: { action: ticket.action, target: ticket.target, expiresAt: ticket.expiresAt } });
    return { ok: true, ticket };
  }
  function decideApproval(id, { decision, actor = 'human', note = '' } = {}) {
    if (decision !== 'approved' && decision !== 'rejected') return { ok: false, error: 'INVALID_DECISION' };
    const tickets = readTickets(); const t = tickets.find((x) => x.id === String(id));
    if (!t) return { ok: false, error: 'TICKET_NOT_FOUND' };
    if (effStatus(t) === 'expired') {
      t.status = 'expired'; writeTickets(tickets);
      recordAudit({ action: 'approval.expired', actor, target: t.id, outcome: 'expired', detail: { decision } });
      return { ok: false, error: 'TICKET_EXPIRED', ticket: t };
    }
    if (t.status !== 'pending') return { ok: false, error: 'ALREADY_DECIDED', ticket: t };
    t.status = decision; t.decidedBy = clip(actor, 80); t.decidedAt = new Date().toISOString(); t.note = clip(redactSecrets(note).clean, 500);
    writeTickets(tickets);
    recordAudit({ action: `approval.${decision}`, actor, target: t.id, outcome: decision, detail: { action: t.action, note: t.note } });
    return { ok: true, ticket: t };
  }
  function listApprovals({ status = '' } = {}) {
    const all = readTickets().map((t) => ({ ...t, status: effStatus(t) }));
    return status ? all.filter((t) => t.status === status) : all;
  }

  function getStatus() {
    return {
      halted: kill.halted === true, reason: kill.reason, actor: kill.actor, since: kill.since, abortedTasks: kill.abortedTasks || [],
      pendingApprovals: listApprovals({ status: 'pending' }).length,
      audit: { entries, headHash: head },
    };
  }

  return { engageKillSwitch, releaseKillSwitch, isHalted, getStatus, recordAudit, verifyAuditChain, requestApproval, decideApproval, listApprovals };
}
