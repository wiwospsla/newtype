// tests/production_security_control_plane.test.mjs — 安全响应头 / 密钥脱敏 / 审计哈希链 / 全局急停 / 人工审批（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createSecurityControlPlane, redactSecrets } from '../cage-app/security_control_plane.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const facadeBefore = sha(path.join(ROOT, 'core', 'world_facade.mjs'));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON（HTML） */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

async function startApp(t, dir) {
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { app, port };
}

test('① 安全响应头：/workspace 与 /api/security/status', async (t) => {
  const { port } = await startApp(t, tmp('sec-hdr-'));
  for (const p of ['/workspace', '/api/security/status']) {
    const r = await req(port, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['x-frame-options'], 'SAMEORIGIN');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.ok(/frame-ancestors 'self'/.test(r.headers['content-security-policy']));
    assert.ok(!/https?:\/\//.test(r.headers['content-security-policy']));
  }
  const html = (await req(port, 'GET', '/workspace')).text;
  assert.ok(html.includes('id="killSwitchBtn"') && html.includes('id="appShellTop"'));
});

test('② 密钥脱敏', async (t) => {
  const text = [
    'openai sk-abcdefghij1234567890XYZ', 'anthropic sk-ant-api03-abcdefghijklmnop1234', 'gh ghp_abcdefghijklmnopqrstuvwx1234',
    'aws AKIAABCDEFGHIJKLMNOP', 'hdr Bearer abcdefghijklmnopqrstuvwxyz.012345',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const r = redactSecrets(text);
  assert.ok(r.redactedCount >= 5, String(r.redactedCount));
  for (const leak of ['sk-abcdefghij', 'sk-ant-api03', 'ghp_abcdef', 'AKIAABCDEFGHIJKLMNOP', 'Bearer abcdefghijkl', 'MIIEabc']) assert.ok(!r.clean.includes(leak), leak);
  assert.ok(['openai_key', 'anthropic_key', 'github_token', 'aws_access_key', 'bearer_token', 'private_key'].every((k) => r.kinds.includes(k)));
  assert.deepEqual(redactSecrets({ a: ['sk-abcdefghij1234567890'] }).clean, { a: ['[REDACTED:openai_key]'] });
  // HTTP 端点同样生效
  const { port } = await startApp(t, tmp('sec-red-'));
  const h = await req(port, 'POST', '/api/security/redact', { text });
  assert.equal(h.status, 200); assert.ok(h.json.redactedCount >= 5);
});

test('③ SHA-256 哈希链：篡改第 2 行精准定位', () => {
  const dir = tmp('sec-chain-');
  const plane = createSecurityControlPlane({ dataDir: dir });
  for (let i = 0; i < 4; i += 1) plane.recordAudit({ action: `act${i}`, actor: 'tester', detail: { i, key: 'sk-abcdefghij1234567890' } });
  const ok = plane.verifyAuditChain();
  assert.equal(ok.ok, true); assert.equal(ok.entries, 4); assert.ok(/^[0-9a-f]{64}$/.test(ok.headHash));
  const file = path.join(dir, 'security_audit.jsonl');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('sk-abcdefghij'), '审计详情必须已脱敏');
  const lines = raw.split(/\r?\n/);
  lines[1] = lines[1].replace('act1', 'acx1');
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  const bad = plane.verifyAuditChain();
  assert.equal(bad.ok, false); assert.equal(bad.brokenAtIndex, 1);
  assert.ok(bad.expectedHash && bad.actualHash && bad.expectedHash !== bad.actualHash);
  // 删除一行也会被发现
  const del = [lines[0], lines[2], lines[3]].join('\n') + '\n';
  fs.writeFileSync(file, del, 'utf8');
  assert.equal(plane.verifyAuditChain().brokenAtIndex, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('④ 急停：强杀任务 + 503 阻断 + 持久化 + 解除恢复', async (t) => {
  const dir = tmp('sec-halt-'); const proj = tmp('sec-proj-'); fs.writeFileSync(path.join(proj, 'go.mod'), 'module x\n');
  const { app, port } = await startApp(t, dir);
  assert.equal((await req(port, 'POST', '/api/projects/open', { projectDir: proj, name: 'p' })).status, 200);
  const s = await req(port, 'POST', '/api/tasks/start', { title: 'long', steps: [{ action: 'delay_step', ms: 5000 }, { action: 'delay_step', ms: 5000 }] });
  assert.equal(s.status, 200); const id = s.json.task.taskId;
  await sleep(50);

  assert.equal((await req(port, 'POST', '/api/security/kill-switch', { engaged: 'yes' })).status, 400);
  const k = await req(port, 'POST', '/api/security/kill-switch', { engaged: true, reason: 'drill' });
  assert.equal(k.status, 200); assert.equal(k.json.halted, true); assert.ok(k.json.abortedTasks.includes(id));
  await sleep(150);
  assert.equal((await req(port, 'GET', '/api/tasks')).json.tasks.find((x) => x.taskId === id).status, 'aborted');

  const blocked = await req(port, 'POST', '/api/tasks/start', { title: 'x', steps: ['detect_stack'] });
  assert.equal(blocked.status, 503); assert.equal(blocked.json.error, 'EMERGENCY_HALT'); assert.equal(blocked.json.reason, 'drill');
  assert.equal((await req(port, 'POST', '/v1/chat/completions', { model: 'm', messages: [] })).status, 503);
  // 放行项
  assert.equal((await req(port, 'GET', '/api/healthz')).status, 200);
  assert.equal((await req(port, 'GET', '/workspace')).status, 200);
  assert.equal((await req(port, 'GET', '/api/security/status')).json.halted, true);
  // 急停态落盘，新实例重启后仍在
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'kill_switch.json'), 'utf8')).halted, true);
  assert.equal(createSecurityControlPlane({ dataDir: dir }).isHalted(), true);

  const r = await req(port, 'POST', '/api/security/kill-switch', { engaged: false, reason: 'drill_over' });
  assert.equal(r.status, 200); assert.equal(r.json.halted, false);
  const again = await req(port, 'POST', '/api/tasks/start', { title: 'x', steps: ['detect_stack'] });
  assert.equal(again.status, 200);
  assert.equal((await req(port, 'GET', '/api/security/audit/verify')).json.ok, true);
  assert.ok(app.securityPlane.verifyAuditChain().entries >= 2);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('⑤ 人工审批流 + 审计 + world_facade 未变', async (t) => {
  const { port } = await startApp(t, tmp('sec-apv-'));
  assert.equal((await req(port, 'POST', '/api/security/approvals', { action: '' })).status, 400);
  const a = await req(port, 'POST', '/api/security/approvals', { action: 'deploy_prod', target: 'svc', reason: 'use sk-abcdefghij1234567890' });
  assert.equal(a.status, 200); assert.equal(a.json.ticket.status, 'pending'); assert.ok(!a.json.ticket.reason.includes('sk-abcdefghij'));
  const b = await req(port, 'POST', '/api/security/approvals', { action: 'drop_table' });
  assert.equal((await req(port, 'POST', '/api/security/approvals', { id: a.json.ticket.id, decision: 'maybe' })).status, 400);
  const ok = await req(port, 'POST', '/api/security/approvals', { id: a.json.ticket.id, decision: 'approved', note: 'ok' });
  assert.equal(ok.status, 200); assert.equal(ok.json.ticket.status, 'approved');
  assert.equal((await req(port, 'POST', '/api/security/approvals', { id: a.json.ticket.id, decision: 'rejected' })).status, 409);
  assert.equal((await req(port, 'POST', '/api/security/approvals', { id: b.json.ticket.id, decision: 'rejected' })).json.ticket.status, 'rejected');
  assert.equal((await req(port, 'GET', '/api/security/approvals?status=pending')).json.approvals.length, 0);
  assert.equal((await req(port, 'GET', '/api/security/approvals')).json.approvals.length, 2);
  assert.equal((await req(port, 'POST', '/api/security/approvals', { id: 'nope', decision: 'approved' })).status, 404);
  const v = (await req(port, 'GET', '/api/security/audit/verify')).json;
  assert.equal(v.ok, true); assert.ok(v.entries >= 4);
  const st = (await req(port, 'GET', '/api/security/status')).json; assert.equal(st.pendingApprovals, 0); assert.equal(st.audit.headHash, v.headHash);
  assert.equal(sha(path.join(ROOT, 'core', 'world_facade.mjs')), facadeBefore);
});

test('⑥ 过期票据不可批准', async () => {
  const dir = tmp('sec-exp-'); const plane = createSecurityControlPlane({ dataDir: dir });
  const { ticket } = plane.requestApproval({ action: 'x', ttlMs: 1000 });
  await sleep(1100);
  assert.equal(plane.decideApproval(ticket.id, { decision: 'approved' }).error, 'TICKET_EXPIRED');
  assert.equal(plane.listApprovals({ status: 'expired' }).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
