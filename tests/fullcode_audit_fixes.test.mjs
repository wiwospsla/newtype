// Verified Real Bugs from 58-File Full-Source Audit (DS + GPT Step 15 Confirmed!)
//   FC-1: Proxy Idempotency Namespace Isolation (adapters/proxy/guard_rails.mjs + forwarder.mjs):
//         same idempotency-key + same body sent to DIFFERENT url/method/projectId MUST NOT replay cross-endpoint response!
//   FC-2: Safe onDisk statSync degradation (runtime/ingest.mjs):
//         wrapped in try/catch so transient/permission errors never crash ingestLocalRepo.
//   FC-3: Real haste sensing on governance trace (runtime/behavior.mjs):
//         governanceTraceToTrajectory derives hasPrecheck from trace evidence (t.hasPrecheck === true || non-empty evidenceRef),
//         NOT hardcoded true — so unverified OBSERVED traces without precheck genuinely register haste!
//   FC-4: Honest UNKNOWN metabolismRate on 0 exiles (runtime/institution_pulse.mjs):
//         zero exiles returns 'UNKNOWN' instead of inflating overall with fake 100!
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createGuardRails } from '../adapters/proxy/guard_rails.mjs';
import { createForwarder } from '../adapters/proxy/forwarder.mjs';
import { governanceTraceToTrajectory, computeFiveHearts } from '../runtime/behavior.mjs';
import { computeInstitutionalVitality } from '../runtime/institution_pulse.mjs';
import { openJournal, appendEvent } from '../kernel/journal.mjs';

const mkDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-fc-'));

test('FC-1 代理幂等键命名空间隔离(guard_rails + forwarder)：同 key 同 body 打不同端点/项目绝不串返旧响应', async () => {
  const d = mkDir();
  const up = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ path: req.url, proj: req.headers['x-nt-project'] || 'none' }));
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  try {
    const port = up.address().port;
    const guard = createGuardRails({ dataDir: d });
    const forward = createForwarder({ upstream: `http://127.0.0.1:${port}`, guard });
    const body = JSON.stringify({ prompt: 'hi' });

    const r1 = await forward({
      method: 'POST', url: '/v1/chat/completions',
      headers: { 'idempotency-key': 'k-shared', 'x-nt-project': 'proj-A' }, body,
    });
    assert.equal(JSON.parse(r1.body).path, '/v1/chat/completions');
    assert.equal(JSON.parse(r1.body).proj, 'proj-A');

    // 同 key 同 body，但发往不同 URL -> 绝不能误命中缓存返回 /v1/chat/completions！
    const r2 = await forward({
      method: 'POST', url: '/v1/responses',
      headers: { 'idempotency-key': 'k-shared', 'x-nt-project': 'proj-A' }, body,
    });
    assert.equal(JSON.parse(r2.body).path, '/v1/responses', '同幂等键打不同 URL 绝不得串返旧端点响应');

    // 同 key 同 body 同 URL，但不同 x-nt-project -> 绝不能跨项目串返！
    const r3 = await forward({
      method: 'POST', url: '/v1/chat/completions',
      headers: { 'idempotency-key': 'k-shared', 'x-nt-project': 'proj-B' }, body,
    });
    assert.equal(JSON.parse(r3.body).proj, 'proj-B', '同幂等键跨项目绝不得串返 proj-A 响应');
  } finally {
    await new Promise((r) => up.close(r));
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('FC-2 五心自省真实 haste 感知(behavior)：governanceTraceToTrajectory 不再写死 hasPrecheck:true，无前置证据轨迹真实触发 haste', () => {
  const trajNoPrecheck = governanceTraceToTrajectory([
    { verdict: 'OBSERVED', toolProposals: ['write_file'] },
    { verdict: 'OBSERVED', toolProposals: ['write_file'] },
  ]);
  const hearts = computeFiveHearts(trajNoPrecheck);
  assert.ok(hearts.haste > 0.5, `无前置预检标记的未证实轨迹应触发 haste > 0.5，实际 ${hearts.haste}`);

  const trajChecked = governanceTraceToTrajectory([
    { verdict: 'ALLOW', toolProposals: ['read_file'], hasPrecheck: true },
  ]);
  assert.equal(computeFiveHearts(trajChecked).haste, 0, '带显式 hasPrecheck:true 的合法轨迹 haste 应为 0');
});

test('FC-3 零流放不再假满分100(institution_pulse)：有账本样本但 0 次流放时 metabolismRate 必须为 UNKNOWN 而非 100', () => {
  const d = mkDir();
  const j = openJournal(path.join(d, 'newtype_v3.sqlite'));
  try {
    appendEvent(j, { projectId: 'p1', subjectId: 'u1', coord: 'c1', revision: 1, receiptId: 'r1', patch: { ok: 1 } });
  } finally {
    j.close();
  }
  try {
    const v = computeInstitutionalVitality({ dataDir: d });
    assert.equal(v.metabolismRate, 'UNKNOWN', `零流放记录时 metabolismRate 应为 UNKNOWN，不得伪造 100，实际 ${v.metabolismRate}`);
  } finally {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
