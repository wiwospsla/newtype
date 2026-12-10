// tests/task_split_recompose_and_security.test.mjs — 命令注入拦截 / 环境密钥剥离 / 任务流拆分重组 / 真子进程隔离与强杀 / 真 HTTP（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STACK_POLICIES, parseSafeCommand, scrubChildEnv, auditProjectSecurity } from '../core/project_security_policy.mjs';
import { splitTaskFlow, recomposeTaskFlow, buildPartialRerun } from '../cage-app/task_flow_composer.mjs';
import { createProjectRegistry } from '../cage-app/project_workspace.mjs';
import { createTaskRunner } from '../cage-app/task_runner.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const facadeBefore = sha(path.join(ROOT, 'core', 'world_facade.mjs'));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (dir, name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text, 'utf8'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('until 超时'); await sleep(10); } };

test('① 命令注入全拦截 + 白名单', () => {
  const evil = ['npm test && rm -rf /', 'node a.js; whoami', 'node $(id)', 'curl http://evil', 'node a.js > out', 'node a.js | cat', 'node `id`', 'node a.js\nwhoami', 'node a.js\0', '../../evil a', '/bin/sh -c x', 'C:\\Windows\\System32\\cmd.exe /c dir', 'node -e "1"', 'node --eval 1', 'npm publish', 'npx rm x', 'bash x.sh', 'powershell -c x', 'node "unterminated', '', '   '];
  for (const c of evil) assert.equal(parseSafeCommand(c, { language: 'Node.js' }).ok, false, `必须拦截: ${JSON.stringify(c)}`);
  assert.equal(parseSafeCommand('npm test && rm -rf /').error, 'SHELL_METACHAR_BLOCKED');
  assert.equal(parseSafeCommand('curl http://evil').error, 'COMMAND_NOT_ALLOWED');
  assert.equal(parseSafeCommand('../../evil a', { language: 'node' }).error, 'COMMAND_NOT_ALLOWED');
  const ok = parseSafeCommand(`node "my dir/check.mjs" 'a b' --x=1`, { language: 'Node.js' });
  assert.deepEqual([ok.ok, ok.bin, ok.args], [true, 'node', ['my dir/check.mjs', 'a b', '--x=1']]);
  assert.equal(parseSafeCommand('pytest -q', { language: 'Python' }).ok, true);
  assert.equal(parseSafeCommand('pytest -q', { language: 'Go' }).ok, false);
  assert.equal(parseSafeCommand('go test ./...', { language: 'Go' }).ok, true);
  assert.equal(parseSafeCommand('cargo test', { language: 'rust' }).ok, true);
  assert.equal(parseSafeCommand('make test', { language: 'generic' }).ok, false);
  assert.equal(parseSafeCommand('make test', { language: 'generic', extraAllow: ['make'] }).ok, true);
  assert.equal(parseSafeCommand('npm test', { language: 'generic' }).ok, false);
  assert.deepEqual([...STACK_POLICIES.generic.allowBins], ['node']);
  assert.deepEqual([...STACK_POLICIES.node.allowBins], ['node', 'npm', 'npx', 'pnpm', 'yarn']);
  assert.ok(Object.isFrozen(STACK_POLICIES) && Object.isFrozen(STACK_POLICIES.node.allowBins));
});

test('② 环境变量密钥剥离', () => {
  const env = scrubChildEnv({ PATH: 'x', OPENAI_API_KEY: 'sk-secret', DEEPSEEK_API_KEY: 'ds-secret', ANTHROPIC_AUTH_TOKEN: 'tok', DB_PASSWORD: 'pw', NODE_ENV: 'test', SESSION_COOKIE: 'c', MY_PRIVATE_X: 'p', AWS_CRED: 'c', RANDOM_OTHER: 'v' });
  assert.deepEqual(env, { PATH: 'x', NODE_ENV: 'test' });
  const ex = scrubChildEnv({ PATH: 'x' }, { extraAllowed: { MY_FLAG: '1', STRIPE_SECRET: 'no' } });
  assert.deepEqual(ex, { PATH: 'x', MY_FLAG: '1' });
  assert.deepEqual(scrubChildEnv(null), {});
});

test('③ 任务流拆分 / 重组 / 环检测 / 局部重跑', () => {
  const g = splitTaskFlow({ goal: '跑通测试', stack: { language: 'Node.js', markers: ['package.json'] } });
  assert.ok(g.ok);
  assert.deepEqual(g.flow.steps.map((s) => [s.id, s.action]), [['s1', 'detect_stack'], ['s2', 'verify_files'], ['s3', 'run_project_cmd']]);
  assert.deepEqual(g.flow.steps[2].dependsOn, ['s2']);
  assert.ok(Object.isFrozen(g.flow) && Object.isFrozen(g.flow.steps[0]));

  const cyc = splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: ['c'] }, { id: 'b', action: 'detect_stack', dependsOn: ['a'] }, { id: 'c', action: 'detect_stack', dependsOn: ['b'] }, { id: 'd', action: 'detect_stack', dependsOn: ['c'] }] });
  assert.equal(cyc.error, 'CYCLE_DETECTED'); assert.deepEqual([...cyc.cycleNodes].sort(), ['a', 'b', 'c']);
  assert.equal(splitTaskFlow({ steps: [{ id: 'a', action: 'detect_stack', dependsOn: ['a'] }] }).error, 'CYCLE_DETECTED');
  assert.equal(splitTaskFlow({ steps: [{ action: 'detect_stack', dependsOn: ['zz'] }] }).error, 'UNKNOWN_DEPENDENCY');
  assert.equal(splitTaskFlow({ steps: ['rm_everything'] }).error, 'UNKNOWN_ACTION');
  assert.equal(splitTaskFlow({}).error, 'EMPTY_FLOW');
  assert.equal(splitTaskFlow({ steps: [{ action: 'run_project_cmd', command: 'node a.js; whoami' }], stack: { language: 'Node.js' } }).error, 'SHELL_METACHAR_BLOCKED');

  const flat = splitTaskFlow({ steps: ['detect_stack', { action: 'verify_files', files: ['a'] }, { action: 'delay_step', ms: 1 }] });
  assert.deepEqual(flat.flow.steps.map((s) => s.dependsOn), [[], ['s1'], ['s2']]);

  const snap = JSON.stringify(g.flow);
  const r = recomposeTaskFlow(g.flow, { dropIds: ['s2'], insertSteps: [{ id: 'x1', action: 'delay_step', ms: 5, dependsOn: ['s1'] }], order: ['x1'] });
  assert.ok(r.ok); assert.equal(JSON.stringify(g.flow), snap, '原 flow 不可被修改');
  assert.deepEqual(r.flow.steps.map((s) => s.id), ['s1', 'x1', 's3']); // order 不能违反依赖：x1 需在 s1 之后
  assert.deepEqual(r.flow.steps.find((s) => s.id === 's3').dependsOn, [], '指向已删 s2 的悬空依赖被清理');
  assert.deepEqual(r.changes.danglingRemoved, [{ id: 's3', removed: ['s2'] }]);
  assert.notEqual(r.flow, g.flow);
  const rep = recomposeTaskFlow(g.flow, { replaceMap: { s2: { action: 'verify_files', files: ['other'] } } });
  assert.ok(rep.ok); assert.notEqual(rep.flow.steps[1].checkpointKey, g.flow.steps[1].checkpointKey);
  assert.notEqual(rep.flow.steps[2].checkpointKey, g.flow.steps[2].checkpointKey, '上游变了下游检查点失效');
  assert.equal(rep.flow.steps[0].checkpointKey, g.flow.steps[0].checkpointKey);
  assert.equal(recomposeTaskFlow(g.flow, { dropIds: ['nope'] }).error, 'UNKNOWN_STEP');
  assert.equal(recomposeTaskFlow(g.flow, { order: ['zz'] }).error, 'INVALID_ORDER');
  assert.equal(recomposeTaskFlow(g.flow, { insertSteps: [{ id: 'q', action: 'detect_stack', dependsOn: ['s3'] }, { id: 's3', action: 'detect_stack' }] }).error, 'DUPLICATE_ID');
  assert.equal(recomposeTaskFlow(g.flow, { replaceMap: { s1: { action: 'detect_stack', dependsOn: ['s3'] } } }).error, 'CYCLE_DETECTED');
  assert.equal(recomposeTaskFlow(null).error, 'INVALID_FLOW');

  const p1 = buildPartialRerun(g.flow, ['s1', 's2']);
  assert.deepEqual([p1.rerunIds, p1.skippedIds, p1.totalSteps], [['s3'], ['s1', 's2'], 3]);
  assert.deepEqual(p1.rerunSteps[0].dependsOn, []);
  const p2 = buildPartialRerun(g.flow, ['s1', 's3']); // s2 未完成 → s3 检查点失效
  assert.deepEqual([p2.rerunIds, p2.skippedIds], [['s2', 's3'], ['s1']]);
  assert.deepEqual(buildPartialRerun(g.flow, ['s1', 's2', 's3', 'ghost']).rerunIds, []);
  assert.deepEqual(buildPartialRerun(g.flow, []).rerunIds, ['s1', 's2', 's3']);
});

function setup(files = {}) {
  const data = tmp('tsr-data-'); const proj = tmp('tsr-proj-');
  put(proj, 'package.json', JSON.stringify({ scripts: { test: 'node check.mjs' } }));
  for (const [k, v] of Object.entries(files)) put(proj, k, v);
  const reg = createProjectRegistry(data); const runner = createTaskRunner({ projectRegistry: reg, dataDir: data });
  const p = reg.openProject({ projectDir: proj, name: 'sec' });
  return { data, proj, reg, runner, p };
}

test('④ run_project_cmd：真子进程 + 密钥隔离 + 拦截不执行 + 超时 + 截断 + 强杀', async (t) => {
  const { data, proj, runner, p } = setup({
    'check.mjs': "console.log(process.env.OPENAI_API_KEY || 'SCRUBBED'); console.log(process.env.NODE_ENV || 'noenv');",
    'sleep.mjs': 'setTimeout(() => {}, 60000);',
    'big.mjs': "process.stdout.write('x'.repeat(200000));",
    'fail.mjs': 'process.exit(3);',
  });
  t.after(() => { fs.rmSync(data, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); fs.rmSync(proj, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); });
  const saved = { k: process.env.OPENAI_API_KEY, d: process.env.DEEPSEEK_API_KEY };
  process.env.OPENAI_API_KEY = 'sk-host-secret'; process.env.DEEPSEEK_API_KEY = 'ds-host-secret';
  t.after(() => { for (const [e, v] of [['OPENAI_API_KEY', saved.k], ['DEEPSEEK_API_KEY', saved.d]]) { if (v === undefined) delete process.env[e]; else process.env[e] = v; } });
  const run = async (step) => { const s = runner.startTask({ projectId: p.projectId, steps: [step] }); return runner.waitTask(s.taskId); };

  const ok = await run({ action: 'run_project_cmd', command: 'node check.mjs' });
  assert.equal(ok.status, 'completed', JSON.stringify(ok));
  assert.equal(ok.steps[0].result.stdout.split(/\r?\n/)[0], 'SCRUBBED');
  assert.ok(!JSON.stringify(ok).includes('sk-host-secret'));
  const viaCfg = await run({ action: 'run_project_cmd', kind: 'test' }); // config.testCommand = npm test 在 Windows 走 npm-cli.js；这里只验证命令被解析
  assert.ok(['completed', 'failed'].includes(viaCfg.status));

  const marker = path.join(proj, 'pwned.txt');
  for (const command of ['node check.mjs; node -e "1"', 'curl http://evil', 'node -e "require(\'fs\').writeFileSync(\'pwned.txt\',\'x\')"', `node check.mjs > pwned.txt`]) {
    const b = await run({ action: 'run_project_cmd', command });
    assert.equal(b.status, 'failed'); assert.match(b.error, /COMMAND_BLOCKED/);
  }
  assert.ok(!fs.existsSync(marker), '被拦截的命令绝不执行');

  const bigR = await run({ action: 'run_project_cmd', command: 'node big.mjs' });
  assert.equal(bigR.status, 'completed'); assert.equal(bigR.steps[0].result.truncated, true);
  assert.ok(Buffer.byteLength(bigR.steps[0].result.stdout) <= 65536);
  const failR = await run({ action: 'run_project_cmd', command: 'node fail.mjs' });
  assert.equal(failR.status, 'failed'); assert.match(failR.error, /exit=3/);
  const to = await run({ action: 'run_project_cmd', command: 'node sleep.mjs', timeoutMs: 800 });
  assert.equal(to.status, 'failed'); assert.match(to.error, /COMMAND_TIMEOUT/);

  const long = runner.startTask({ projectId: p.projectId, steps: [{ action: 'run_project_cmd', command: 'node sleep.mjs' }] });
  await until(() => runner.getTask(long.taskId).steps[0].status === 'running'); await sleep(300);
  const t0 = Date.now(); runner.abortTask(long.taskId, 'test_abort');
  const fin = await runner.waitTask(long.taskId);
  assert.equal(fin.status, 'aborted'); assert.ok(Date.now() - t0 < 5000, `强杀应秒级，实际 ${Date.now() - t0}ms`);
});

const post = (port, p, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body || {});
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(c).toString('utf8') || '{}') }));
  }); req.on('error', reject); req.end(data);
});

test('⑤ 真 HTTP 端点 + 体检 + 红线', async (t) => {
  const dir = tmp('tsr-http-'); const proj = tmp('tsr-hproj-');
  put(proj, 'package.json', '{"scripts":{"test":"node t.js"}}'); put(proj, '.env', 'A=1');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start(); console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); });

  const sp = await post(port, '/api/tasks/split', { goal: '验证', stack: { language: 'Node.js', markers: ['package.json'] } });
  assert.equal(sp.status, 200); assert.equal(sp.json.flow.steps.length, 3); assert.equal(sp.json.taskSteps.length, 3);
  assert.equal((await post(port, '/api/tasks/split', {})).status, 400);
  const rc = await post(port, '/api/tasks/recompose', { flow: sp.json.flow, dropIds: ['s2'], completedStepIds: ['s1'] });
  assert.equal(rc.status, 200); assert.deepEqual(rc.json.flow.steps.map((s) => s.id), ['s1', 's3']);
  assert.deepEqual(rc.json.partialRerun.rerunIds, ['s3']);
  assert.equal((await post(port, '/api/tasks/recompose', { flow: sp.json.flow, dropIds: ['zz'] })).status, 400);

  const open = await post(port, '/api/projects/open', { projectDir: proj, name: 'h' });
  const a = await post(port, '/api/projects/security-audit', { projectId: open.json.project.projectId });
  assert.equal(a.status, 200); assert.equal(a.json.ok, true); assert.equal(a.json.grade, 'B');
  assert.ok(a.json.sensitiveFiles.includes('.env')); assert.equal(a.json.commandChecks.test.ok, true);
  const a2 = await post(port, '/api/projects/security-audit', { stack: { language: 'Go' }, config: { testCommand: 'go test ./... && rm -rf /' } });
  assert.equal(a2.status, 200); assert.equal(a2.json.grade, 'C'); assert.equal(a2.json.commandChecks.test.error, 'SHELL_METACHAR_BLOCKED');
  assert.equal(auditProjectSecurity({ stack: { language: 'Python' }, config: { testCommand: 'pytest' } }).grade, 'A');

  const polFile = path.join(ROOT, 'core', 'project_security_policy.mjs');
  const polSrc = fs.readFileSync(polFile, 'utf8');
  assert.ok(polSrc.split(/\r?\n/).length <= 175, `policy 行数 ${polSrc.split(/\r?\n/).length}`);
  assert.ok(!/from\s+['"]\.{1,2}\//.test(polSrc) && !/import\(\s*['"]\.{1,2}\//.test(polSrc), '零相对 import');
  for (const f of ['core/project_security_policy.mjs', 'cage-app/task_flow_composer.mjs', 'cage-app/task_runner.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s+(?:null|false|undefined|''|""|\[\]|\{\})\s*;?)?\s*\}/.test(src), `${f} 无吞异常`);
    assert.ok(!/shell\s*:\s*true/.test(src), `${f} 不得 shell:true`);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies, {});
  assert.equal(sha(path.join(ROOT, 'core', 'world_facade.mjs')), facadeBefore);
});
