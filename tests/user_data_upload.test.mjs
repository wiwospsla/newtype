// tests/user_data_upload.test.mjs — 用户数据上传核：行数/零 import、打包红线、上传四路径、真 HTTP 端点、UI 接线（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  buildUploadBundle, uploadUserDataBundle, loadUploadConfig, REDACTED,
  UPLOAD_OUTBOX_DIR, UPLOAD_RECEIPTS_FILE,
} from '../core/user_data_upload.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'sk-secret1234567890abcdef';
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `upl-${p}-`));
const snap = (d) => fs.readdirSync(d).sort().join('|');

function seed(dir) {
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), JSON.stringify({ note: `key=${SECRET}`, ok: 1 }), 'utf8');
  fs.writeFileSync(path.join(dir, 'warden_token.txt'), 'TOKEN-XYZ', 'utf8');
  fs.writeFileSync(path.join(dir, 'user原话全集.txt'), '私密原话', 'utf8');
  fs.writeFileSync(path.join(dir, 'scold_lessons.json'), '[]', 'utf8');
}

test('① core/user_data_upload.mjs <=215 行且零相对 import；world_facade 未被塞入上传核', () => {
  const src = fs.readFileSync(path.join(REPO, 'core/user_data_upload.mjs'), 'utf8');
  const lines = src.split('\n').length;
  assert.ok(lines <= 215, `行数 ${lines} 超过 215`);
  assert.equal(/^\s*import[^'"]*from\s*['"]\.{1,2}\//m.test(src), false, '不许有相对 import');
  assert.equal(/^\s*import\s*['"]\.{1,2}\//m.test(src), false);
  const facade = fs.readFileSync(path.join(REPO, 'core/world_facade.mjs'), 'utf8');
  assert.equal(/user_data_upload/.test(facade), false, 'world_facade 不许被塞入上传核');
});

test('②b 大小边界：恰好 5MiB 放行，5MiB+1 字节进 TOO_LARGE（杀 > 变 >= 变异体）', (t) => {
  const dir = mk('edge'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const MAX = 5 * 1024 * 1024;
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), 'a'.repeat(MAX), 'utf8');
  fs.writeFileSync(path.join(dir, 'short_chains.json'), 'a'.repeat(MAX + 1), 'utf8');
  const b = buildUploadBundle(dir, { userConsent: true, includeFiles: ['experiences_data.json', 'short_chains.json'] });
  assert.equal(b.ok, true);
  assert.deepEqual(b.files.map((f) => f.name), ['experiences_data.json'], '恰好等于上限必须放行');
  assert.deepEqual(b.blocked, [{ file: 'short_chains.json', reason: 'TOO_LARGE' }], '超 1 字节必须拦');
});

test('② buildUploadBundle：未同意拒收；红线与越界进 blocked；密钥脱敏', (t) => {
  const dir = mk('b'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  seed(dir);
  const no = buildUploadBundle(dir, { includeFiles: ['experiences_data.json'] });
  assert.equal(no.ok, false);
  assert.equal(no.error, 'CONSENT_REQUIRED');
  const no2 = buildUploadBundle(dir, { includeFiles: ['experiences_data.json'], userConsent: false });
  assert.equal(no2.error, 'CONSENT_REQUIRED');
  const b = buildUploadBundle(dir, {
    userConsent: true,
    includeFiles: ['experiences_data.json', 'warden_token.txt', 'user原话全集.txt', 'scold_lessons.json', '../evil.txt'],
  });
  assert.equal(b.ok, true);
  const blockedNames = b.blocked.map((x) => x.file);
  for (const n of ['warden_token.txt', 'user原话全集.txt', 'scold_lessons.json', '../evil.txt']) {
    assert.ok(blockedNames.includes(n), `${n} 必须进 blocked，实际 ${JSON.stringify(b.blocked)}`);
  }
  assert.deepEqual(b.files.map((f) => f.name), ['experiences_data.json']);
  const content = b.files[0].content;
  assert.ok(content.includes(REDACTED), '密钥必须替换为 [REDACTED_SECRET]');
  assert.equal(content.includes(SECRET), false, '明文密钥不许残留');
  assert.equal(JSON.stringify(b).includes('TOKEN-XYZ'), false, '口令明文不许进包');
  assert.ok(b.redactedCount >= 1);
});

test('③ uploadUserDataBundle：dryRun 不写盘不发网；空目标暂存 outbox；file:// 拒收；真 POST 送达并写回执', async (t) => {
  const dir = mk('u'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  seed(dir);
  const bundle = buildUploadBundle(dir, { includeFiles: ['experiences_data.json'], userConsent: true });
  assert.equal(bundle.ok, true);
  const before = snap(dir);
  let netCalls = 0;
  const spyFetch = async () => { netCalls++; return { ok: true, status: 200 }; };
  const dry = await uploadUserDataBundle({ dataDir: dir, config: { targetUrl: 'http://127.0.0.1:9/x', headers: {} }, bundle, fetchImpl: spyFetch, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.mode, 'dry_run');
  assert.equal(netCalls, 0, 'dryRun 不许发网');
  assert.equal(snap(dir), before, 'dryRun 不许写盘');
  const dry2 = await uploadUserDataBundle({ dataDir: dir, config: { targetUrl: '', headers: {} }, bundle, dryRun: true });
  assert.equal(dry2.mode, 'dry_run');
  assert.equal(snap(dir), before);

  const q = await uploadUserDataBundle({ dataDir: dir, config: { targetUrl: '', headers: {} }, bundle, asArchive: false, fetchImpl: spyFetch });
  assert.equal(q.ok, true);
  assert.equal(q.mode, 'queued_local');
  assert.equal(netCalls, 0, '空目标不许发网');
  assert.ok(fs.existsSync(path.join(dir, UPLOAD_OUTBOX_DIR)), '必须暂存到 upload_outbox/');
  assert.ok(fs.readdirSync(path.join(dir, UPLOAD_OUTBOX_DIR)).length >= 1);

  const bad = await uploadUserDataBundle({ dataDir: dir, config: { targetUrl: 'file:///etc/passwd', headers: {} }, bundle, fetchImpl: spyFetch });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'INVALID_PROTOCOL');
  assert.equal(netCalls, 0);

  const got = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { got.push({ method: req.method, body: raw }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}/ingest`;
  const real = await uploadUserDataBundle({ dataDir: dir, config: { targetUrl: url, headers: {} }, bundle });
  assert.equal(real.ok, true, JSON.stringify(real));
  assert.equal(real.mode, 'uploaded');
  assert.equal(real.status, 200);
  assert.equal(got.length, 1, 'mock 服务器必须真收到 1 次请求');
  assert.equal(got[0].method, 'POST');
  assert.ok(got[0].body.includes(REDACTED), '送达内容必须是脱敏后的');
  assert.equal(got[0].body.includes(SECRET), false);
  const receipts = fs.readFileSync(path.join(dir, UPLOAD_RECEIPTS_FILE), 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(receipts.length >= 1, '必须写 upload_receipts.jsonl');
  assert.equal(JSON.parse(receipts.at(-1)).bundleId, bundle.bundleId);
  assert.equal(typeof loadUploadConfig(dir), 'object');
});

test('③b packUploadArchive：真 .tar.gz 含 manifest+脱敏文件、无红线；空目标默认打包；status 露出 archives', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const M = await import('../core/user_data_upload.mjs');
  const dir = mk('arc'); const ex = mk('ext');
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(ex, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'experiences_data.json'), JSON.stringify({ k: `key ${SECRET}` }));
  const bundle = M.buildUploadBundle(dir, { includeFiles: ['experiences_data.json'], userConsent: true });
  assert.equal(bundle.ok, true);
  assert.deepEqual(M.packUploadArchive(dir, null), { ok: false, error: 'INVALID_BUNDLE' });
  assert.deepEqual(M.packUploadArchive(dir, { ok: true, files: 'x' }), { ok: false, error: 'INVALID_BUNDLE' });
  assert.deepEqual(M.packUploadArchive(dir, { ok: false, files: [] }), { ok: false, error: 'INVALID_BUNDLE' });
  const evil = { ...bundle, files: [{ name: M.BANNED_UPLOAD_FILES[0], content: 'x' }] };
  assert.equal(M.packUploadArchive(dir, evil).error, 'UNSAFE_FILE_NAME');
  assert.equal(fs.existsSync(path.join(dir, 'upload_outbox')), false, '被拒收时不得留下 outbox');
  const r = M.packUploadArchive(dir, bundle);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'archived_local');
  assert.equal(r.bundleId, bundle.bundleId);
  assert.equal(r.sha256, bundle.sha256);
  assert.equal(r.archivePath, path.join(dir, 'upload_outbox', `${bundle.bundleId}.tar.gz`));
  assert.ok(r.archiveBytes > 0 && fs.statSync(r.archivePath).size === r.archiveBytes);
  assert.equal(r.entriesCount, 2);
  const names = execFileSync('tar', ['-tzf', r.archivePath], { encoding: 'utf8' }).split(/\r?\n/).map((s) => s.replace(/^\.\//, '')).filter((s) => s && !s.endsWith('/'));
  assert.deepEqual(names.sort(), ['experiences_data.json', 'manifest.json']);
  for (const b of M.BANNED_UPLOAD_FILES) assert.ok(!names.includes(b), `压缩包不得含 ${b}`);
  execFileSync('tar', ['-xzf', r.archivePath, '-C', ex]);
  const man = JSON.parse(fs.readFileSync(path.join(ex, 'manifest.json'), 'utf8'));
  assert.equal(man.bundleId, bundle.bundleId); assert.equal(man.sha256, bundle.sha256);
  assert.equal(man.fileCount, 1); assert.equal(man.redactedCount, bundle.redactedCount);
  assert.ok(man.redactedCount >= 1 && typeof man.createdAt === 'string');
  const body = fs.readFileSync(path.join(ex, 'experiences_data.json'), 'utf8');
  assert.ok(!body.includes(SECRET) && body.includes(M.REDACTED));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'upload_outbox')), [`${bundle.bundleId}.tar.gz`], '不得残留 .tmp');
  const d2 = mk('arc2'); t.after(() => fs.rmSync(d2, { recursive: true, force: true }));
  fs.writeFileSync(path.join(d2, 'experiences_data.json'), '{"a":1}');
  const b2 = M.buildUploadBundle(d2, { includeFiles: ['experiences_data.json'], userConsent: true });
  const up = await M.uploadUserDataBundle({ dataDir: d2, config: { targetUrl: '', headers: {} }, bundle: b2 });
  assert.equal(up.mode, 'archived_local'); assert.equal(up.reason, 'NO_TARGET_URL');
  assert.ok(fs.existsSync(up.archivePath));
  const before = snap(d2);
  const st = M.getUploadStatus(d2);
  assert.deepEqual(st.archives, [`${b2.bundleId}.tar.gz`]);
  assert.equal(st.outboxCount, 1);
  assert.equal(snap(d2), before, 'getUploadStatus 只读不写盘');
  assert.deepEqual(M.getUploadStatus(mk('empty')).archives, []);
});

test('④ 真启动 createCageApp：upload-status 免口令只读；upload/run 无口令 403、有口令+consent 成功；UI 含两个端点', async (t) => {
  const dir = mk('app'); seed(dir);
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  const token = fs.readFileSync(path.join(dir, 'warden_token.txt'), 'utf8').trim();
  assert.ok(token.length > 0, '口令文件必须有内容');

  const before = snap(dir);
  const st = await fetch(`${base}/api/world/upload-status`);
  assert.equal(st.status, 200);
  const sj = await st.json();
  assert.equal(sj.readOnly, true);
  assert.equal(snap(dir), before, 'upload-status 不许写盘');

  const body = JSON.stringify({ consent: true, includeFiles: ['experiences_data.json'] });
  const noTok = await fetch(`${base}/api/upload/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal(noTok.status, 403);
  const noConsent = await fetch(`${base}/api/upload/run`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-warden-token': token }, body: JSON.stringify({ includeFiles: ['experiences_data.json'] }) });
  assert.equal(noConsent.status, 400);
  const ok = await fetch(`${base}/api/upload/run`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-warden-token': token }, body });
  assert.equal(ok.status, 200);
  const oj = await ok.json();
  assert.equal(oj.ok, true, JSON.stringify(oj));

  const html = fs.readFileSync(path.join(REPO, 'cage-app/user_ui.html'), 'utf8');
  assert.ok(html.includes('/api/upload/run'));
  assert.ok(html.includes('/api/world/upload-status'));
});
