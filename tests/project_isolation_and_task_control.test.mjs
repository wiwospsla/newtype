// tests/project_isolation_and_task_control.test.mjs — 项目识别 / 多项目隔离 / 任务暂停继续终止 / 网关拆分（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { detectProjectStack, createProjectRegistry } from '../cage-app/project_workspace.mjs';
import { createTaskRunner } from '../cage-app/task_runner.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const facadeBefore = sha(path.join(ROOT, 'core', 'world_facade.mjs'));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (dir, name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text, 'utf8'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until 超时'); await sleep(10); } };

test('① 多语言栈识别：Node/TS/Vite、Python/pytest、Go', () => {
  const a = tmp('ps-ts-');
  put(a, 'package.json', JSON.stringify({ scripts: { build: 'vite build', test: 'vitest run' }, dependencies: { react: '1' }, devDependencies: { vite: '5', typescript: '5' } }));
  put(a, 'tsconfig.json', '{}');
  const ra = detectProjectStack(a);
  assert.equal(ra.language, 'TypeScript'); assert.ok(ra.languages.includes('Node.js'));
  assert.ok(ra.frameworks.includes('React') && ra.frameworks.includes('Vite'));
  assert.equal(ra.buildCommand, 'npm run build'); assert.equal(ra.testCommand, 'npm test');

  const p = tmp('ps-py-');
  put(p, 'pyproject.toml', '[project]\ndependencies=["fastapi"]\n[tool.pytest.ini_options]\n');
  put(p, 'requirements.txt', 'pytest\nfastapi\n');
  const rp = detectProjectStack(p);
  assert.equal(rp.language, 'Python'); assert.ok(rp.frameworks.includes('pytest') && rp.frameworks.includes('FastAPI'));
  assert.equal(rp.testCommand, 'pytest');

  const g = tmp('ps-go-'); put(g, 'go.mod', 'module x\n');
  const rg = detectProjectStack(g);
  assert.equal(rg.language, 'Go'); assert.equal(rg.buildCommand, 'go build ./...'); assert.equal(rg.testCommand, 'go test ./...');

  assert.throws(() => detectProjectStack(path.join(g, 'nope')), /NOT_FOUND/);
  assert.throws(() => detectProjectStack(path.join(g, 'go.mod')), /NOT_DIRECTORY/);
});

test('② 多项目数据物理隔离', async () => {
  const data = tmp('iso-data-'); const A = tmp('iso-a-'); const B = tmp('iso-b-');
  put(A, 'go.mod', 'module a\n'); put(B, 'Cargo.toml', '[package]\n');
  const reg = createProjectRegistry(data); const runner = createTaskRunner({ projectRegistry: reg, dataDir: data });
  const pa = reg.openProject({ projectDir: A, name: 'A' }); const pb = reg.openProject({ projectDir: B, name: 'B' });
  assert.notEqual(pa.projectId, pb.projectId);
  assert.match(pa.projectId, /^[a-z0-9-]+-[0-9a-f]{8}$/);
  assert.equal(reg.getActiveProject().projectId, pb.projectId);
  const da = reg.getProjectDataDir(pa.projectId); const db = reg.getProjectDataDir(pb.projectId);
  assert.notEqual(da, db); assert.equal(da, path.join(data, 'projects', pa.projectId));
  reg.updateProjectConfig(pa.projectId, { buildCommand: 'make a', testCommand: 'make test-a', notes: 'note-A' });
  reg.updateProjectConfig(pb.projectId, { buildCommand: 'make b', testCommand: 'make test-b' });
  const ta = runner.startTask({ projectId: pa.projectId, title: 'task-A', steps: ['detect_stack'] });
  const tb = runner.startTask({ projectId: pb.projectId, title: 'task-B', steps: ['detect_stack'] });
  await runner.waitTask(ta.taskId); await runner.waitTask(tb.taskId);
  const fileA = fs.readFileSync(path.join(da, 'tasks.jsonl'), 'utf8'); const fileB = fs.readFileSync(path.join(db, 'tasks.jsonl'), 'utf8');
  assert.ok(fileA.includes(ta.taskId) && !fileA.includes(tb.taskId));
  assert.ok(fileB.includes(tb.taskId) && !fileB.includes(ta.taskId));
  assert.deepEqual(runner.listTasks({ projectId: pa.projectId }).map((x) => x.title), ['task-A']);
  assert.deepEqual(runner.listTasks({ projectId: pb.projectId }).map((x) => x.title), ['task-B']);
  const cfgA = JSON.parse(fs.readFileSync(path.join(da, 'config.json'), 'utf8')); const cfgB = JSON.parse(fs.readFileSync(path.join(db, 'config.json'), 'utf8'));
  assert.equal(cfgA.buildCommand, 'make a'); assert.equal(cfgB.buildCommand, 'make b');
  assert.equal(JSON.parse(fs.readFileSync(path.join(da, 'notes.json'), 'utf8')).notes, 'note-A');
  assert.equal(JSON.parse(fs.readFileSync(path.join(db, 'notes.json'), 'utf8')).notes, '');
  assert.ok(fs.existsSync(path.join(data, 'projects_registry.json')));
  assert.throws(() => reg.getProjectDataDir('../etc'), /PROJECT_NOT_FOUND/);
  assert.throws(() => reg.updateProjectConfig(pa.projectId, { buildCommand: 'x\ny' }), /INVALID/);
});

test('③ 任务闭环：暂停 / 继续 / 终止', async () => {
  const data = tmp('tr-data-'); const A = tmp('tr-a-'); put(A, 'go.mod', 'module a\n');
  const reg = createProjectRegistry(data); const runner = createTaskRunner({ projectRegistry: reg, dataDir: data });
  const p = reg.openProject({ projectDir: A });
  const ran = []; let gate1;
  const step = (n) => async () => { ran.push(n); await sleep(30); return n; };
  const first = async () => { ran.push(1); await new Promise((r) => { gate1 = r; }); };
  const t = runner.startTask({ projectId: p.projectId, title: 'four', steps: [first, step(2), step(3), step(4)] });
  assert.equal(t.status, 'queued');
  await until(() => gate1); assert.equal(runner.getTask(t.taskId).status, 'running');
  assert.equal(runner.pauseTask(t.taskId).ok, true);
  gate1(); await sleep(150);
  assert.equal(runner.getTask(t.taskId).status, 'paused'); assert.deepEqual(ran, [1]); // 停住，没有继续第 2 步
  assert.equal(runner.pauseTask(t.taskId).ok, false);
  assert.equal(runner.resumeTask(t.taskId).ok, true);
  const done = await runner.waitTask(t.taskId);
  assert.equal(done.status, 'completed'); assert.deepEqual(ran, [1, 2, 3, 4]);
  assert.ok(done.steps.every((s) => s.status === 'done' && s.durationMs >= 0));

  const seen = []; let sigAborted = false;
  const slow = async ({ signal }) => { seen.push('s1'); await new Promise((res) => { signal.addEventListener('abort', () => { sigAborted = true; res(); }, { once: true }); }); };
  const t2 = runner.startTask({ projectId: p.projectId, title: 'abort', steps: [slow, async () => { seen.push('s2'); }, async () => { seen.push('s3'); }] });
  await until(() => seen.includes('s1'));
  assert.equal(runner.abortTask(t2.taskId, 'test_abort').ok, true);
  const ab = await runner.waitTask(t2.taskId);
  assert.equal(sigAborted, true); assert.equal(ab.status, 'aborted'); assert.equal(ab.abortReason, 'test_abort');
  assert.deepEqual(seen, ['s1']); assert.equal(runner.abortTask(t2.taskId).ok, false);

  // 暂停期间终止：立刻收敛为 aborted，不执行后续
  const t3 = runner.startTask({ projectId: p.projectId, title: 'pause-abort', steps: [{ action: 'delay_step', ms: 80 }, async () => { seen.push('late'); }] });
  runner.pauseTask(t3.taskId); await sleep(200);
  runner.abortTask(t3.taskId); assert.equal((await runner.waitTask(t3.taskId)).status, 'aborted'); assert.ok(!seen.includes('late'));
  const failed = runner.startTask({ projectId: p.projectId, steps: [async () => { throw new Error('boom'); }] });
  assert.equal((await runner.waitTask(failed.taskId)).status, 'failed');
  assert.ok(fs.readFileSync(path.join(reg.getProjectDataDir(p.projectId), 'tasks.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).length >= 8);
});

const post = (port, p, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body || {});
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8') || '{}') }));
  }); req.on('error', reject); req.end(data);
});
const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8') || '{}') })); }).on('error', reject);
});

test('④ 网关拆分 + 真 HTTP', async (t) => {
  const proxySrc = fs.readFileSync(path.join(ROOT, 'cage-app', 'proxy.mjs'), 'utf8');
  assert.ok(fs.existsSync(path.join(ROOT, 'cage-app', 'workbench_routes.mjs')));
  assert.ok(/registerWorkbenchRoutes\(routeTable,/.test(proxySrc));
  assert.ok(proxySrc.split(/\r?\n/).length < 1730, `proxy 行数 ${proxySrc.split(/\r?\n/).length}`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies, {});

  const dir = tmp('pi-http-'); const proj = tmp('pi-proj-'); put(proj, 'go.mod', 'module h\n');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const bad = await post(port, '/api/projects/open', { projectDir: path.join(proj, 'missing') });
  assert.equal(bad.status, 400);
  const o = await post(port, '/api/projects/open', { projectDir: proj, name: 'h' });
  assert.equal(o.status, 200); assert.equal(o.json.project.stack.language, 'Go');
  const pid = o.json.project.projectId;
  const c = await post(port, '/api/projects/config', { projectId: pid, buildCommand: 'go build ./cmd', testCommand: 'go test ./...' });
  assert.equal(c.status, 200); assert.equal(c.json.project.config.buildCommand, 'go build ./cmd');
  assert.equal((await get(port, '/api/projects')).json.projects.length, 1);

  const s = await post(port, '/api/tasks/start', { title: 'http', steps: ['detect_stack', { action: 'delay_step', ms: 300 }, { action: 'delay_step', ms: 300 }] });
  assert.equal(s.status, 200); const id = s.json.task.taskId;
  assert.equal((await post(port, '/api/tasks/pause', { taskId: id })).status, 200);
  assert.equal((await post(port, '/api/tasks/resume', { taskId: id })).status, 200);
  assert.equal((await post(port, '/api/tasks/abort', { taskId: id, reason: 'http' })).status, 200);
  await until(() => true); await sleep(100);
  const list = await get(port, '/api/tasks'); assert.equal(list.status, 200);
  assert.equal(list.json.tasks.find((x) => x.taskId === id).status, 'aborted');
  assert.equal((await post(port, '/api/tasks/pause', { taskId: 'nope' })).status, 404);
  assert.equal((await post(port, '/api/tasks/start', { steps: [{ action: 'rm -rf' }] })).status, 400);
  assert.equal(sha(path.join(ROOT, 'core', 'world_facade.mjs')), facadeBefore);
});
