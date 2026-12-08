// tests/p0_p1_p2_arch_hardening.test.mjs — P0 原子写/单写者锁/进程兜底 · P1 声明式路由表 · P2 契约校验/结构化日志/泡桥只读证据；全部落盘在 os.tmpdir()
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson, atomicWriteFile, acquireSingleWriterLock, validateModuleContract, createStructuredLogger } from '../core/storage_runtime.mjs';
import { createRouteTable, dispatchRoute } from '../cage-app/route_table.mjs';
import { createCageApp, installProcessGuards } from '../cage-app/proxy.mjs';
import { checkBridge } from '../cage-app/pao_bridge.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `p0p1p2-${tag}-`)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const deadPid = () => { const r = spawnSync(process.execPath, ['-e', '']); assert.ok(r.pid > 0); return r.pid; }; // 已退出的子进程 pid = 一个确定已死的 pid
const jsonl = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

test('① 单写者锁：同目录第二次抢锁 DATA_DIR_LOCKED；release 后可再抢；release 幂等', (t) => {
  const dir = mk(t, 'lock');
  const a = acquireSingleWriterLock(dir);
  assert.equal(a.ok, true);
  assert.equal(a.lockPath, path.join(dir, '.cage.lock'));
  assert.equal(JSON.parse(fs.readFileSync(a.lockPath, 'utf8')).pid, process.pid);
  const b = acquireSingleWriterLock(dir);
  assert.equal(b.ok, false); assert.equal(b.code, 'DATA_DIR_LOCKED'); assert.equal(b.holderPid, process.pid);
  assert.equal(fs.existsSync(a.lockPath), true, '被拒的第二个抢锁者不能把别人的锁删了');
  assert.equal(a.release(), true); assert.equal(fs.existsSync(a.lockPath), false);
  assert.equal(a.release(), false, 'release 第二次是空操作');
  const c = acquireSingleWriterLock(dir); assert.equal(c.ok, true); c.release();
});

test('① 陈旧锁：持有者 pid 已死 / 锁内容损坏 → 自动清理并抢锁成功；自定义 lockName 生效', (t) => {
  const dir = mk(t, 'stale');
  fs.writeFileSync(path.join(dir, '.cage.lock'), JSON.stringify({ pid: deadPid(), startedAt: 'x' }));
  const a = acquireSingleWriterLock(dir);
  assert.equal(a.ok, true); assert.equal(JSON.parse(fs.readFileSync(a.lockPath, 'utf8')).pid, process.pid); a.release();
  fs.writeFileSync(path.join(dir, '.cage.lock'), '{{not json');
  const b = acquireSingleWriterLock(dir); assert.equal(b.ok, true); b.release();
  const c = acquireSingleWriterLock(dir, { lockName: '.other.lock' });
  assert.equal(path.basename(c.lockPath), '.other.lock'); assert.equal(acquireSingleWriterLock(dir, { lockName: '.other.lock' }).ok, false); c.release();
});

test('① release 只删自己的锁：锁被别人接管后 release 不得误删', (t) => {
  const dir = mk(t, 'takeover');
  const a = acquireSingleWriterLock(dir);
  fs.writeFileSync(a.lockPath, JSON.stringify({ pid: process.pid, token: 'someone-else' }));
  assert.equal(a.release(), false); assert.equal(fs.existsSync(a.lockPath), true);
});

test('② atomicWriteJson / atomicWriteFile：内容正确、无残留 .tmp、覆盖旧文件、自动建目录；失败时旧文件完好且无 tmp', (t) => {
  const dir = mk(t, 'atomic');
  const f = path.join(dir, 'sub', 'a.json');
  atomicWriteJson(f, { n: 1, 中: '文' }); atomicWriteJson(f, { n: 2 });
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { n: 2 });
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['a.json'], '目录里不许有 .tmp 残留');
  atomicWriteFile(path.join(dir, 'b.txt'), Buffer.from('raw')); assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'raw');
  assert.throws(() => atomicWriteJson(f, undefined), TypeError);
  fs.mkdirSync(path.join(dir, 'isdir'));
  assert.throws(() => atomicWriteFile(path.join(dir, 'isdir'), 'x'), 'rename 到目录上必失败并抛出');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], '失败后 tmp 必须被清掉');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { n: 2 });
});

test('② atomicWriteFile 写到一半失败（fsync 抛错）：已打开的 fd 必须关闭、tmp 必须删掉、旧文件原样保留、错误原样抛出', (t) => {
  const dir = mk(t, 'atomic-fail'); const f = path.join(dir, 'keep.json');
  atomicWriteJson(f, { v: 'old' });
  const realFsync = fs.fsyncSync; const realClose = fs.closeSync; const realOpen = fs.openSync;
  const opened = []; const closed = [];
  fs.openSync = (...a) => { const fd = realOpen(...a); if (String(a[0]).endsWith('.tmp')) opened.push(fd); return fd; };
  fs.closeSync = (fd) => { closed.push(fd); return realClose(fd); };
  fs.fsyncSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try {
    assert.throws(() => atomicWriteJson(f, { v: 'new' }), (e) => e.code === 'ENOSPC');
  } finally { fs.fsyncSync = realFsync; fs.closeSync = realClose; fs.openSync = realOpen; }
  assert.equal(opened.length, 1, '失败路径应该确实打开过一个 tmp fd');
  assert.deepEqual(closed, opened, '失败时必须恰好关闭那个 fd（不泄漏句柄，也不重复关）');
  assert.deepEqual(fs.readdirSync(dir), ['keep.json'], '失败后不许留下 .tmp');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { v: 'old' }, '旧文件必须原样保留');
});

test('② validateModuleContract：齐全 ok；缺 snapshot/restore 或类型不对 → CONTRACT_VIOLATION 并列出全部缺项；自定义 required', () => {
  const good = { id: 'm', run() {}, snapshot() {}, restore() {} };
  assert.deepEqual(validateModuleContract(good), { ok: true, missing: [] });
  assert.deepEqual(validateModuleContract({ id: 'm', run() {} }), { ok: false, code: 'CONTRACT_VIOLATION', missing: ['snapshot', 'restore'] });
  assert.deepEqual(validateModuleContract({ id: '', run: 1, snapshot() {}, restore() {} }).missing, ['id', 'run']);
  assert.equal(validateModuleContract(null).code, 'CONTRACT_VIOLATION');
  assert.deepEqual(validateModuleContract({ run() {} }, { required: ['run'] }), { ok: true, missing: [] });
});

test('② createStructuredLogger：合法 JSONL、字段齐全、保留字段不被覆盖、metrics 计数准确', (t) => {
  const f = path.join(mk(t, 'log'), 'x', 'ev.jsonl');
  const log = createStructuredLogger({ file: f, service: 'svc-test' });
  log.info('boot', { reqId: 'r1', port: 1 }); log.info('boot'); log.warn('slow', { ms: 9, level: 'hacked', service: 'hacked' }); log.error('boom', { code: 'E' });
  const rows = jsonl(f);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.level), ['info', 'info', 'warn', 'error']);
  assert.equal(rows[0].reqId, 'r1'); assert.equal(rows[0].port, 1); assert.equal(rows[1].reqId, null);
  for (const r of rows) { assert.equal(r.service, 'svc-test'); assert.ok(!Number.isNaN(Date.parse(r.ts))); }
  assert.equal(rows[2].level, 'warn'); assert.equal(rows[2].ms, 9);
  const m = log.metrics();
  assert.equal(m.total, 4); assert.deepEqual(m.byEvent, { boot: 2, slow: 1, boom: 1 }); assert.deepEqual(m.byLevel, { info: 2, warn: 1, error: 1 });
  assert.equal(createStructuredLogger().info('mem-only').event, 'mem-only');
});

test('③ createRouteTable / dispatchRoute：命中、未命中、admin 无权 403 且 handler 不执行、handler 抛错 500、非法声明启动期抛错', async () => {
  let adminCalls = 0;
  const table = createRouteTable([
    { method: 'get', path: '/a', auth: 'public', handler: () => ({ body: { hi: 1 } }) },
    { method: 'POST', path: '/adm', auth: 'admin', handler: () => { adminCalls += 1; return { status: 201, body: { done: true } }; } },
    { method: 'GET', path: '/boom', auth: 'public', handler: () => { throw new Error('x'); } },
  ]);
  assert.equal(table.list().length, 3);
  assert.deepEqual(await dispatchRoute(table, { method: 'GET', pathname: '/a' }), { handled: true, status: 200, body: { hi: 1 } });
  assert.deepEqual(await dispatchRoute(table, { method: 'GET', pathname: '/nope' }), { handled: false });
  assert.deepEqual(await dispatchRoute(table, { method: 'POST', pathname: '/a' }), { handled: false }, '方法不同不算命中');
  const denied = await dispatchRoute(table, { method: 'POST', pathname: '/adm', isAdmin: false });
  assert.equal(denied.status, 403); assert.equal(adminCalls, 0);
  assert.equal((await dispatchRoute(table, { method: 'POST', pathname: '/adm', isAdmin: true })).status, 201); assert.equal(adminCalls, 1);
  assert.equal((await dispatchRoute(table, { method: 'GET', pathname: '/boom' })).status, 500);
  const h = () => ({});
  assert.throws(() => createRouteTable([{ method: 'GET', path: '/x', auth: 'root', handler: h }]), /auth/);
  assert.throws(() => createRouteTable([{ method: 'GET', path: 'x', auth: 'public', handler: h }]), /path/);
  assert.throws(() => createRouteTable([{ method: 'GET', path: '/x', auth: 'public' }]), /handler/);
  assert.throws(() => createRouteTable([{ method: 'GET', path: '/x', auth: 'public', handler: h }, { method: 'GET', path: '/x', auth: 'public', handler: h }]), /重复/);
});

test('③ 真实起 createCageApp({ singleWriter:true })：healthz/readyz/metrics 全 200，第二个同目录实例 DATA_DIR_LOCKED，stop 后锁释放', async (t) => {
  const dir = mk(t, 'app'); const dataDir = path.join(dir, 'data'); fs.mkdirSync(dataDir);
  const mkApp = () => createCageApp({ upstream: 'http://127.0.0.1:9', dataDir, port: 0, singleWriter: true });
  const app1 = mkApp(); const { port } = await app1.start();
  t.after(() => app1.stop());
  const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, body: await r.json() }; };
  const hz = await get('/api/healthz'); assert.equal(hz.status, 200); assert.equal(hz.body.alive, true);
  const rz = await get('/api/readyz'); assert.equal(rz.status, 200); assert.equal(rz.body.ready, true); assert.equal(rz.body.lock, 'held'); assert.equal(rz.body.dataDir, 'accessible');
  const mt = await get('/api/metrics'); assert.equal(mt.status, 200); assert.ok(mt.body.metrics.byEvent.server_started >= 1); assert.ok(mt.body.metrics.byEvent.single_writer_acquired >= 1);
  assert.equal((await get('/healthz')).status, 200, '旧 /healthz 保持兼容');
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/metrics`, { method: 'POST' })).status !== 200, true, '路由表只认声明的 method');
  const lockFile = path.join(dataDir, '.cage.lock');
  assert.equal(fs.existsSync(lockFile), true);
  const app2 = mkApp();
  await assert.rejects(app2.start(), (e) => e.code === 'DATA_DIR_LOCKED' && e.holderPid === process.pid);
  assert.equal(fs.existsSync(lockFile), true, '第二实例失败不得删掉第一实例的锁');
  await app1.stop();
  assert.equal(fs.existsSync(lockFile), false, 'stop() 必须释放锁');
  const app3 = mkApp(); await app3.start(); assert.equal(fs.existsSync(lockFile), true); await app3.stop(); assert.equal(fs.existsSync(lockFile), false);
  assert.ok(jsonl(path.join(dataDir, 'structured_events.jsonl')).some((r) => r.event === 'single_writer_denied'), '拒启动必须结构化落盘');
});

test('③ 非 singleWriter 实例：不建锁、readyz 的 lock=disabled（老用法 100% 兼容）', async (t) => {
  const dataDir = mk(t, 'nosw');
  const app = createCageApp({ upstream: 'http://127.0.0.1:9', dataDir, port: 0 });
  const { port } = await app.start(); t.after(() => app.stop());
  const rz = await (await fetch(`http://127.0.0.1:${port}/api/readyz`)).json();
  assert.equal(rz.lock, 'disabled'); assert.equal(fs.existsSync(path.join(dataDir, '.cage.lock')), false);
});

test('③ installProcessGuards：SIGTERM 优雅 stop 后 exit(0)；unhandledRejection 落盘 fatal_errors.jsonl 不退出；uncaughtException 落盘并 exit(1)', async (t) => {
  const dataDir = mk(t, 'guard');
  const saved = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT'), uncaughtException: process.listeners('uncaughtException'), unhandledRejection: process.listeners('unhandledRejection') };
  for (const k of Object.keys(saved)) process.removeAllListeners(k); // 隔离测试运行器自己的兜底，防止误判
  t.after(() => { for (const [k, ls] of Object.entries(saved)) { process.removeAllListeners(k); for (const l of ls) process.on(k, l); } });
  let stops = 0; const exits = []; let resolveExit; const exited = new Promise((r) => { resolveExit = r; });
  const uninstall = installProcessGuards({ stop: async () => { stops += 1; return { ok: true }; } }, { dataDir, exit: (c) => { exits.push(c); resolveExit(c); } });
  process.emit('unhandledRejection', new Error('rej-boom'), Promise.resolve());
  assert.deepEqual(exits, [], 'unhandledRejection 只记录不退出');
  const f = path.join(dataDir, 'fatal_errors.jsonl');
  assert.deepEqual(jsonl(f).map((r) => [r.kind, r.message]), [['unhandledRejection', 'rej-boom']]);
  process.emit('SIGTERM'); process.emit('SIGTERM'); // 二次信号不得重复关闭
  assert.equal(await exited, 0); assert.equal(stops, 1); assert.deepEqual(exits, [0]);
  uninstall(); assert.equal(process.listenerCount('SIGTERM'), 0);

  const exits2 = []; let r2; const exited2 = new Promise((r) => { r2 = r; });
  installProcessGuards({ stop: async () => ({ ok: true }) }, { dataDir, exit: (c) => { exits2.push(c); r2(c); } });
  process.emit('uncaughtException', new Error('uncaught-boom'));
  assert.equal(await exited2, 1);
  assert.deepEqual(jsonl(f).map((r) => r.kind), ['unhandledRejection', 'uncaughtException']);
});

test('④ pao_bridge：readonlyEvidenceDirs 非空时，模型可写区文件 RED+PAO_SELF_DEALING_FORBIDDEN，只读证据目录内 GREEN；不传 100% 兼容', (t) => {
  const root = mk(t, 'pao'); const ro = path.join(root, 'evidence_ro'); const rw = path.join(root, 'model_out');
  fs.mkdirSync(ro); fs.mkdirSync(rw);
  fs.writeFileSync(path.join(ro, 'real.txt'), 'the quick brown fox'); fs.writeFileSync(path.join(rw, 'forged.txt'), 'the quick brown fox');
  const base = { allowedRoot: root, evidenceQuote: 'quick brown' };
  const bad = checkBridge({ ...base, evidenceFile: 'model_out/forged.txt', readonlyEvidenceDirs: [ro] });
  assert.equal(bad.status, 'RED'); assert.equal(bad.code, 'PAO_SELF_DEALING_FORBIDDEN'); assert.equal(bad.ok, false);
  const good = checkBridge({ ...base, evidenceFile: 'evidence_ro/real.txt', readonlyEvidenceDirs: [ro] });
  assert.equal(good.status, 'GREEN'); assert.equal(good.ok, true);
  assert.equal(checkBridge({ ...base, evidenceFile: 'model_out/forged.txt' }).status, 'GREEN', '不传时与旧行为一致');
  assert.equal(checkBridge({ ...base, evidenceFile: 'model_out/forged.txt', readonlyEvidenceDirs: [] }).status, 'GREEN', '空数组等同不传');
  const sib = path.join(root, 'evidence_ro_evil'); fs.mkdirSync(sib); fs.writeFileSync(path.join(sib, 'x.txt'), 'the quick brown fox');
  assert.equal(checkBridge({ ...base, evidenceFile: 'evidence_ro_evil/x.txt', readonlyEvidenceDirs: [ro] }).code, 'PAO_SELF_DEALING_FORBIDDEN', '前缀相同的兄弟目录不算只读证据目录');
  assert.equal(checkBridge({ ...base, evidenceFile: 'evidence_ro/missing.txt', readonlyEvidenceDirs: [ro] }).code, 'PAO_FILE_NOT_FOUND');
  const dirAsFile = checkBridge({ ...base, evidenceFile: 'evidence_ro', readonlyEvidenceDirs: [ro] });
  assert.equal(dirAsFile.status, 'RED'); assert.equal(dirAsFile.code, 'PAO_READ_ERROR');
});

test('④ pao_bridge：readHead 用同一个 fd 做 fstat（TOCTOU 防线），文件 ≤75 行', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'cage-app/pao_bridge.mjs'), 'utf8').split(/\r?\n/);
  assert.ok(lines.length <= 76, `pao_bridge.mjs 行数 ${lines.length} 超过 75`);
  const src = lines.join('\n');
  assert.ok(/fs\.fstatSync\(fd\)/.test(src) && /fs\.openSync\(/.test(src));
});

test('⑤ 架构体检：reverseDeps/orphans/fakeWired 全空；新底座零相对 import；world_facade 未引用新文件', () => {
  assert.deepEqual(checkArchitectureHealth(ROOT), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  const core = fs.readFileSync(path.join(ROOT, 'core/storage_runtime.mjs'), 'utf8').split(/\r?\n/);
  assert.ok(core.length <= 220, `storage_runtime.mjs ${core.length} 行超过 220`); // Cycle 2 加入异步写队列后上限由 155 放宽到 220
  assert.equal(core.filter((l) => /^\s*import\s.*from\s+['"]\.{1,2}\//.test(l)).length, 0, '核心零相对 import');
  const route = fs.readFileSync(path.join(ROOT, 'cage-app/route_table.mjs'), 'utf8').split(/\r?\n/);
  assert.ok(route.length <= 90, `route_table.mjs ${route.length} 行超过 90`);
  const facade = fs.readFileSync(path.join(ROOT, 'core/world_facade.mjs'), 'utf8');
  assert.ok(!/storage_runtime|route_table/.test(facade), 'world_facade.mjs 不得被改动引用新文件');
});
