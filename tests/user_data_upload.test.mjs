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

// 跨平台纯 JS 读 ZIP Local File Header（Store 模式）：返回 [{ name, data }]，不依赖系统 tar/unzip
function readZipEntries(file) {
  const b = fs.readFileSync(file); const out = []; let p = 0;
  while (p + 30 <= b.length && b.readUInt32LE(p) === 0x04034b50) {
    const size = b.readUInt32LE(p + 18); const nl = b.readUInt16LE(p + 26); const xl = b.readUInt16LE(p + 28);
    const name = b.subarray(p + 30, p + 30 + nl).toString('utf8'); const s = p + 30 + nl + xl;
    out.push({ name, data: b.subarray(s, s + size) }); p = s + size;
  }
  return out;
}
const listZipEntries = (file) => readZipEntries(file).map((e) => e.name);

test('① core/user_data_upload.mjs <=330 行且零相对 import；world_facade 未被塞入上传核', () => {
  const src = fs.readFileSync(path.join(REPO, 'core/user_data_upload.mjs'), 'utf8');
  const lines = src.split(/\r?\n/).length;
  assert.ok(lines <= 330, `行数 ${lines} 超过 330`);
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
  const names = execFileSync('tar', ['-tzf', path.basename(r.archivePath)], { cwd: path.dirname(r.archivePath), encoding: 'utf8' }).split(/\r?\n/).map((s) => s.replace(/^\.\//, '')).filter((s) => s && !s.endsWith('/'));
  assert.deepEqual(names.sort(), ['experiences_data.json', 'manifest.json']);
  for (const b of M.BANNED_UPLOAD_FILES) assert.ok(!names.includes(b), `压缩包不得含 ${b}`);
  execFileSync('tar', ['-xzf', path.basename(r.archivePath), '-C', ex.replaceAll('\\', '/')], { cwd: path.dirname(r.archivePath) });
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

test('⑤ PII 100% 清洗 + buildTieredUploadBundle 分层筛选', async (t) => {
  const M = await import('../core/user_data_upload.mjs');
  const dir = mk('tier'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const raw = '手机13812345678 邮箱 bob.l+x@mail.example.com 身份证11010519491231002X 路径C:\\Users\\alice\\secret 与 /home/carol/x 与 13812345678@qq.com';
  const r = M.redactText(raw);
  for (const leak of ['13812345678', 'bob.l', 'mail.example.com', '11010519491231002X', 'alice', 'carol', '@qq.com']) assert.equal(r.text.includes(leak), false, `${leak} 残留：${r.text}`);
  assert.ok(r.text.includes('[REDACTED_PII]') && r.text.includes('[REDACTED_PATH]') && r.count >= 6, r.text);
  assert.equal(M.redactText('订单号 123456789012 与 21345678901234567890').text.includes('REDACTED_PII'), false, '长数字串里的子串不许误杀');
  for (const f of ['tool_telemetry.json', 'experiences_data.json', 'preferences.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ f, who: '13812345678' }));
  const names = (b) => b.files.map((x) => x.name).sort();
  const d1 = M.buildTieredUploadBundle(dir, { userConsent: true });
  assert.deepEqual(names(d1), ['experiences_data.json', 'maintenance_digest.json', 'tool_telemetry.json']);
  assert.deepEqual(d1.tiers, ['tier1_metrics', 'tier2_experiences']);
  assert.equal(JSON.stringify(d1).includes('13812345678'), false, '手机号不许进包');
  assert.deepEqual(names(M.buildTieredUploadBundle(dir, { tiers: ['tier1_metrics'], userConsent: true })), ['maintenance_digest.json', 'tool_telemetry.json']);
  assert.deepEqual(names(M.buildTieredUploadBundle(dir, { tiers: ['tier3_workspace_meta'], userConsent: true })), ['preferences.json']);
  assert.deepEqual(M.buildTieredUploadBundle(dir, { tiers: ['nope'], userConsent: true }), { ok: false, error: 'INVALID_TIERS' });
  assert.deepEqual(M.buildTieredUploadBundle(dir, { tiers: [], userConsent: true }), { ok: false, error: 'INVALID_TIERS' });
  assert.equal(M.buildTieredUploadBundle(dir, {}).error, 'CONSENT_REQUIRED');
});

test('⑥ packUploadZip：真 .zip（PK 魔数）、0 红线文件、自定义路径、非法拒收、format:zip 上传与 status 列出', async (t) => {
  const M = await import('../core/user_data_upload.mjs');
  const dir = mk('zip'); const out = mk('zout'); t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'tool_telemetry.json'), JSON.stringify({ k: `key ${SECRET}` }));
  const bundle = M.buildTieredUploadBundle(dir, { tiers: ['tier1_metrics'], userConsent: true });
  assert.equal(M.packUploadZip(dir, null).error, 'INVALID_BUNDLE');
  assert.equal(M.packUploadZip(dir, { ...bundle, files: [{ name: M.BANNED_UPLOAD_FILES[0], content: 'x' }] }).error, 'UNSAFE_FILE_NAME');
  assert.equal(M.packUploadZip(dir, bundle, { outZipPath: path.join(out, 'x.txt') }).error, 'INVALID_OUT_PATH');
  assert.equal(fs.existsSync(path.join(dir, 'upload_outbox')), false, '被拒收时不得留下 outbox');
  const r = M.packUploadZip(dir, bundle);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, 'zipped_local');
  assert.equal(r.archivePath, path.join(dir, 'upload_outbox', `${bundle.bundleId}.zip`));
  const head = fs.readFileSync(r.archivePath).subarray(0, 2).toString('latin1');
  assert.equal(head, 'PK', '必须是标准 zip 魔数');
  const names = listZipEntries(r.archivePath);
  assert.deepEqual(names.sort(), ['maintenance_digest.json', 'manifest.json', 'tool_telemetry.json']);
  for (const b of M.BANNED_UPLOAD_FILES) assert.ok(!names.includes(b));
  { // 结构自检：每条 CRC32 与独立算法 zlib.crc32 一致；中央目录/EOCD 条目数与偏移自洽；密钥不得出现在任何字节里
    const { crc32: zcrc } = await import('node:zlib'); const zb = fs.readFileSync(r.archivePath);
    const eocd = zb.length - 22; assert.equal(zb.readUInt32LE(eocd), 0x06054b50, 'EOCD 签名');
    assert.equal(zb.readUInt16LE(eocd + 10), names.length, 'EOCD 条目数'); let cp = zb.readUInt32LE(eocd + 16); const cdEnd = cp + zb.readUInt32LE(eocd + 12);
    assert.equal(cdEnd, eocd, '中央目录紧贴 EOCD'); let seen = 0;
    while (cp < cdEnd) {
      assert.equal(zb.readUInt32LE(cp), 0x02014b50, '中央目录签名'); const lho = zb.readUInt32LE(cp + 42); assert.equal(zb.readUInt32LE(lho), 0x04034b50, '偏移必须指向 Local Header');
      const sz = zb.readUInt32LE(lho + 18); const s = lho + 30 + zb.readUInt16LE(lho + 26) + zb.readUInt16LE(lho + 28);
      assert.equal(zb.readUInt32LE(lho + 14), zcrc(zb.subarray(s, s + sz)), 'CRC32 必须与内容一致'); assert.equal(zb.readUInt32LE(cp + 16), zb.readUInt32LE(lho + 14), '中央目录与本地头 CRC 一致');
      cp += 46 + zb.readUInt16LE(cp + 28) + zb.readUInt16LE(cp + 30) + zb.readUInt16LE(cp + 32); seen++;
    }
    assert.equal(seen, names.length); assert.equal(zb.includes(Buffer.from(SECRET)), false, 'zip 字节里不得含密钥');
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'upload_outbox')), [`${bundle.bundleId}.zip`], '不得残留 .tmp');
  const custom = path.join(out, 'sub', 'mine.zip');
  const r2 = M.packUploadZip(dir, bundle, { outZipPath: custom });
  assert.equal(r2.ok, true); assert.equal(r2.archivePath, custom);
  assert.equal(fs.readFileSync(custom).subarray(0, 2).toString('latin1'), 'PK');
  const d2 = mk('zip2'); t.after(() => fs.rmSync(d2, { recursive: true, force: true }));
  fs.writeFileSync(path.join(d2, 'tool_telemetry.json'), '{"a":1}');
  const b2 = M.buildTieredUploadBundle(d2, { tiers: ['tier1_metrics'], userConsent: true });
  const up = await M.uploadUserDataBundle({ dataDir: d2, config: { targetUrl: '', headers: {} }, bundle: b2, format: 'zip' });
  assert.equal(up.mode, 'zipped_local'); assert.ok(up.archivePath.endsWith('.zip'));
  const up2 = await M.uploadUserDataBundle({ dataDir: d2, config: { targetUrl: '', headers: {} }, bundle: b2 });
  assert.equal(up2.mode, 'archived_local', '默认仍是 tar.gz');
  assert.deepEqual(M.getUploadStatus(d2).archives, [`${b2.bundleId}.tar.gz`, `${b2.bundleId}.zip`].sort());
});

test('⑦ buildMaintenanceDigest：高失败工具 + 增益/污染 + 演化健康 + 元类型空白 + 零隐私 + 纯只读；坏盘/缺盘如实标注', async (t) => {
  const M = await import('../core/user_data_upload.mjs');
  const dir = mk('digest'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = (f, o) => fs.writeFileSync(path.join(dir, f), typeof o === 'string' ? o : JSON.stringify(o));
  w('tool_telemetry.json', { run_tests: { calls: 4, fails: 2, totalMs: 9 }, read_file: { calls: 10, fails: 1 }, once: { calls: 1, fails: 1 }, [`leak ${SECRET}`]: { calls: 2, fails: 2 } });
  w('attention_bank.json', { items: { a: { causalGrade: 'PROVEN_LIFT' }, b: { causalGrade: 'POLLUTANT' }, c: { causalGrade: 'NEUTRAL' } }, archived: { d: { causalGrade: 'PROVEN_LIFT' } } });
  w('abstraction_flywheel.json', { l1Cases: [{ metaType: 'FormalProof' }, { id: 'old-no-metaType' }] });
  w('self_evolution_archive.json', { entries: [{ round: 1, score: 40, niche: 'x' }, { round: 2, score: 70, niche: 'y', passed: true }], strategyHistory: [{ verdict: 'COMMITTED' }, { verdict: 'REJECTED_REGRESSION' }, { verdict: 'REJECTED_NO_EVIDENCE' }] });
  const before = snap(dir); const bytes = fs.readFileSync(path.join(dir, 'tool_telemetry.json'), 'utf8');
  const d = M.buildMaintenanceDigest(dir);
  assert.equal(snap(dir), before, '纯只读：不许新增文件'); assert.equal(fs.readFileSync(path.join(dir, 'tool_telemetry.json'), 'utf8'), bytes);
  assert.equal(d.ok, true);
  assert.deepEqual(d.highFailTools.map((x) => [x.name.startsWith('leak') ? 'leak' : x.name, x.calls, x.fails, x.failRate]), [['leak', 2, 2, 1], ['run_tests', 4, 2, 0.5]], '失败率>=25% 且调用>=2；read_file(10%) 与 once(1次) 不算');
  assert.equal(d.provenLiftCount, 2); assert.equal(d.pollutantCount, 1);
  assert.deepEqual(d.evolutionHealth, { committed: 1, rejected: 2, bestScore: 70, nichesCount: 2 });
  assert.deepEqual(d.metaTypeCoverage, { FormalProof: 1, ProbabilisticHeuristic: 1, NonlinearDynamic: 0, TacitEmbodied: 0, ValueNormative: 0 });
  assert.deepEqual(d.metaTypeGaps, ['NonlinearDynamic', 'TacitEmbodied', 'ValueNormative']);
  assert.ok(d.topMaintenanceActions.length >= 1 && d.topMaintenanceActions.length <= 5);
  assert.ok(d.topMaintenanceActions.some((s) => /污染/.test(s)) && d.topMaintenanceActions.some((s) => s.includes('run_tests')));
  assert.equal(JSON.stringify(d).includes(SECRET), false, '密钥不许进摘要');
  const b = M.buildTieredUploadBundle(dir, { tiers: ['tier1_metrics'], userConsent: true });
  const f = b.files.find((x) => x.name === 'maintenance_digest.json');
  assert.ok(f, 'tier1 自动附 maintenance_digest.json'); assert.equal(JSON.parse(f.content).pollutantCount, 1);
  assert.equal(f.content.includes(SECRET), false); assert.ok(b.redactedCount >= 1);
  assert.equal(b.totalBytes, b.files.reduce((s, x) => s + x.bytes, 0), 'totalBytes 含摘要');
  assert.equal(M.buildTieredUploadBundle(dir, { tiers: ['tier3_workspace_meta'], userConsent: true }).files.some((x) => x.name === 'maintenance_digest.json'), false, '不含 tier1 不附');
  const e = mk('digest-empty'); t.after(() => fs.rmSync(e, { recursive: true, force: true })); w2(e, 'attention_bank.json', '{坏');
  const d2 = M.buildMaintenanceDigest(e);
  assert.deepEqual([d2.sources['attention_bank.json'], d2.sources['tool_telemetry.json']], ['corrupt', 'missing']);
  assert.ok(d2.topMaintenanceActions.some((s) => s.includes('attention_bank.json')), '坏盘必须出现在维护建议里');
  assert.deepEqual([d2.highFailTools, d2.provenLiftCount, d2.evolutionHealth.bestScore], [[], 0, null]);
});
function w2(dir, f, text) { fs.writeFileSync(path.join(dir, f), text); }
