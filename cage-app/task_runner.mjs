// cage-app/task_runner.mjs — 独立于 HTTP 连接的闭环任务执行器（零外部依赖，复用 core/safe_io.mjs）
// 状态机：queued -> running <-> paused -> completed | aborted | failed
// 终止走原生 AbortController；暂停在「步与步之间」挂起（Promise），resume / abort 都会放行。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { parseSafeCommand, scrubChildEnv } from '../core/project_security_policy.mjs';
import { noteFault } from '../core/safe_io.mjs';
import { detectProjectStack } from './project_workspace.mjs';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

const TERMINAL = new Set(['completed', 'aborted', 'failed']);
const MAX_STEPS = 50;
const MAX_DELAY_MS = 60000;
const MAX_VERIFY_FILES = 200;

class AbortedError extends Error { constructor(reason) { super(reason || 'aborted'); this.name = 'AbortedError'; } }
// 识别中止类异常：自有 AbortedError、原生 AbortError（含 DOMException）、Node 的 ABORT_ERR
const isAbortLike = (e) => e instanceof AbortedError || e?.name === 'AbortError' || e?.code === 'ABORT_ERR';

/** 可被 signal 打断的 sleep */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError(String(signal.reason || 'aborted')));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new AbortedError(String(signal.reason || 'aborted'))); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 内置动作：只读 / 延时 / run_project_cmd（仅经 parseSafeCommand 校验的白名单命令，shell:false，环境变量清洗） */
const OUT_CAP = 65536;
const CMD_TIMEOUT_DEFAULT = 30000;
const CMD_TIMEOUT_MAX = 120000;

/** 只用 shell:false 启动：node 直接用 process.execPath；Windows 的 npm/npx 用 node 跑其 cli js（避开 .cmd 与 CVE-2024-27980）；其余按名字直接 spawn */
function resolveLauncher(parsed) {
  if (parsed.bin === 'node') return { file: process.execPath, args: parsed.args };
  if (process.platform === 'win32' && (parsed.bin === 'npm' || parsed.bin === 'npx')) {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${parsed.bin}-cli.js`);
    if (!fs.existsSync(cli)) throw new Error(`LAUNCHER_UNAVAILABLE:${parsed.bin}`);
    return { file: process.execPath, args: [cli, ...parsed.args] };
  }
  return { file: parsed.bin, args: parsed.args };
}

function runCapped({ file, args, cwd, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError(String(signal.reason || 'aborted')));
    const detached = process.platform !== 'win32';
    const child = spawn(file, args, { cwd, env: scrubChildEnv(process.env), shell: false, windowsHide: true, detached, stdio: ['ignore', 'pipe', 'pipe'] });
    const killTree = () => {
      try { if (detached && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch (e) { noteFault('task_runner.kill', e, null); }
    };
    const out = { stdout: '', stderr: '' }; let truncated = false; let timedOut = false; let settled = false;
    const take = (k) => (chunk) => {
      const room = OUT_CAP - Buffer.byteLength(out[k]);
      if (room <= 0) { truncated = true; return; }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (buf.length > room) { truncated = true; out[k] += buf.subarray(0, room).toString('utf8'); } else out[k] += buf.toString('utf8');
    };
    child.stdout.on('data', take('stdout')); child.stderr.on('data', take('stderr'));
    const done = (fn) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); child.stdout?.removeAllListeners('data'); child.stderr?.removeAllListeners('data'); fn(); };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    const onAbort = () => { killTree(); done(() => reject(new AbortedError(String(signal.reason || 'aborted')))); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => done(() => reject(e)));
    child.on('close', (code, sig) => done(() => {
      if (signal?.aborted) return reject(new AbortedError(String(signal.reason || 'aborted')));
      resolve({ exitCode: code, signal: sig, timedOut, truncated, stdout: out.stdout, stderr: out.stderr });
    }));
  });
}

const BUILTIN = {
  run_project_cmd: async ({ project, spec, signal }) => {
    const cfg = project.config || {};
    const cmd = typeof spec.command === 'string' && spec.command.trim() ? spec.command : (spec.kind === 'build' ? cfg.buildCommand : cfg.testCommand);
    const parsed = parseSafeCommand(cmd, { language: project.stack?.language });
    if (!parsed.ok) throw new Error(`COMMAND_BLOCKED:${parsed.error}`); // 校验不过绝不执行
    const cwd = fs.realpathSync(project.projectDir);
    const timeoutMs = Math.min(CMD_TIMEOUT_MAX, Math.max(1, Number(spec.timeoutMs) || CMD_TIMEOUT_DEFAULT));
    const r = await runCapped({ ...resolveLauncher(parsed), cwd, timeoutMs, signal });
    const result = { command: String(cmd).slice(0, 200), ...r };
    if (r.timedOut) throw new Error(`COMMAND_TIMEOUT:${timeoutMs}ms`);
    if (r.exitCode !== 0) throw new Error(`COMMAND_FAILED:exit=${r.exitCode} ${r.stderr.slice(-150)}`);
    return result;
  },
  detect_stack: async ({ project }) => { const s = detectProjectStack(project.projectDir); return { language: s.language, frameworks: s.frameworks, buildCommand: s.buildCommand, testCommand: s.testCommand }; },
  delay_step: async ({ spec, signal }) => { const ms = Math.min(MAX_DELAY_MS, Math.max(0, Number(spec.ms) || 0)); await sleep(ms, signal); return { waitedMs: ms }; },
  verify_files: async ({ project, spec }) => {
    const files = (Array.isArray(spec.files) ? spec.files : []).slice(0, MAX_VERIFY_FILES).map(String);
    const root = fs.realpathSync(project.projectDir);
    const results = files.map((f) => {
      const abs = path.resolve(root, f);
      const rel = path.relative(root, abs);
      if (!f || f.includes('\0') || rel.startsWith('..') || path.isAbsolute(rel)) return { file: f, exists: false, error: 'PATH_OUTSIDE_PROJECT' };
      if (!fs.existsSync(abs)) return { file: f, exists: false };
      let realAbs = abs;
      try { realAbs = fs.realpathSync(abs); } catch (e) { noteFault('task_runner.verify_files.realpath', e, null); return { file: f, exists: false, error: 'REALPATH_FAILED' }; }
      const realRel = path.relative(root, realAbs);
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) return { file: f, exists: false, error: 'SYMLINK_OUTSIDE_PROJECT' };
      return { file: f, exists: true };
    });
    return { results, allExist: results.every((r) => r.exists) };
  },
};
export const BUILTIN_ACTIONS = Object.keys(BUILTIN);

export function createTaskRunner({ projectRegistry, dataDir, planeBus = null } = {}) {
  if (!projectRegistry) throw new Error('createTaskRunner: 缺少 projectRegistry');
  const tasks = new Map(); // taskId -> { task, controller, gate, wake }

  const snapshot = (t) => JSON.parse(JSON.stringify(t));
  const journalFile = (t) => path.join(projectRegistry.getProjectDataDir(t.projectId), 'tasks.jsonl');
  function journal(t, extra = {}) {
    try { rotateIfBig(journalFile(t)); fs.appendFileSync(journalFile(t), JSON.stringify({ ts: new Date().toISOString(), taskId: t.taskId, status: t.status, ...extra, task: snapshot(t) }) + '\n', 'utf8'); } catch (e) { noteFault('task_runner.journal', e, null); }
    if (planeBus && typeof planeBus.emit === 'function') {
      try { planeBus.emit({ plane: 'agent', kind: `task.${extra.type || 'event'}`, data: { taskId: t.taskId, projectId: t.projectId, status: t.status, title: t.title, step: extra.step ?? null } }); } catch (e) { noteFault('task_runner.planeBus', e, null); }
    }
  }
  const setStatus = (rec, status, extra = {}) => { rec.task.status = status; rec.task.updatedAt = new Date().toISOString(); journal(rec.task, { type: 'status', ...extra }); };

  function normalizeStep(s, i) {
    if (typeof s === 'function') return { name: s.name || `step-${i + 1}`, fn: s };
    if (typeof s === 'string') s = { action: s };
    if (s && typeof s === 'object') {
      if (typeof s.run === 'function') return { name: String(s.name || `step-${i + 1}`), fn: s.run };
      if (typeof s.action === 'string' && Object.hasOwn(BUILTIN, s.action)) return { name: String(s.name || s.action), action: s.action, spec: s };
    }
    throw new Error('INVALID_STEP');
  }

  async function waitIfPaused(rec) {
    while (rec.task.status === 'paused' && !rec.controller.signal.aborted) await new Promise((r) => { rec.wake = r; });
    rec.wake = null;
  }

  async function execute(rec) {
    const { task, controller } = rec; const signal = controller.signal;
    try {
      await waitIfPaused(rec);
      if (signal.aborted) throw new AbortedError(String(signal.reason || 'aborted'));
      if (task.status === 'queued') setStatus(rec, 'running');
      const project = projectRegistry.getProject(task.projectId);
      for (let i = 0; i < rec.steps.length; i++) {
        await waitIfPaused(rec); // 步间挂起
        if (signal.aborted) throw new AbortedError(String(signal.reason || 'aborted'));
        const st = rec.steps[i]; const rs = task.steps[i];
        rs.status = 'running'; rs.startedAt = new Date().toISOString(); const t0 = Date.now();
        journal(task, { type: 'step', step: i, name: rs.name, stepStatus: 'running' });
        try {
          const ctx = { signal, task: snapshot(task), project, step: rs, spec: st.spec || {} };
          rs.result = st.fn ? await st.fn(ctx) : await BUILTIN[st.action](ctx);
          if (signal.aborted) throw new AbortedError(String(signal.reason || 'aborted'));
          rs.status = 'done';
        } catch (e) {
          rs.durationMs = Date.now() - t0;
          // 中止类异常，或 signal 已中止后步骤才抛出的任何错误 → aborted；signal 未中止时抛出的业务异常仍记 failed
          if (isAbortLike(e) || signal.aborted) { rs.status = 'aborted'; journal(task, { type: 'step', step: i, name: rs.name, stepStatus: 'aborted', durationMs: rs.durationMs }); throw e instanceof AbortedError ? e : new AbortedError(String(signal.reason || e?.message || 'aborted')); }
          rs.status = 'failed'; rs.error = String(e?.message || e).slice(0, 300);
          journal(task, { type: 'step', step: i, name: rs.name, stepStatus: 'failed', durationMs: rs.durationMs, error: rs.error });
          throw e;
        }
        rs.durationMs = Date.now() - t0;
        journal(task, { type: 'step', step: i, name: rs.name, stepStatus: 'done', durationMs: rs.durationMs });
        task.currentStep = i + 1;
      }
      task.finishedAt = new Date().toISOString();
      setStatus(rec, 'completed');
    } catch (e) {
      task.finishedAt = new Date().toISOString();
      if (isAbortLike(e) || signal.aborted) {
        task.abortReason = String(signal.reason || e?.message || 'aborted');
        for (const s of task.steps) if (s.status === 'pending') s.status = 'skipped';
        setStatus(rec, 'aborted', { reason: task.abortReason });
      } else { task.error = String(e?.message || e).slice(0, 300); for (const s of task.steps) if (s.status === 'pending') s.status = 'skipped'; setStatus(rec, 'failed', { error: task.error }); }
    } finally { rec.finish(snapshot(task)); }
  }

  function startTask({ projectId = null, title = '', steps = [] } = {}) {
    const pid = projectId || projectRegistry.getActiveProject()?.projectId;
    if (!pid || !projectRegistry.getProject(pid)) throw new Error('PROJECT_NOT_FOUND');
    if (!Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS) throw new Error('INVALID_STEPS');
    const norm = steps.map(normalizeStep);
    const now = new Date().toISOString();
    const task = { taskId: `t-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`, projectId: pid, title: String(title || '').slice(0, 120), status: 'queued', createdAt: now, updatedAt: now, currentStep: 0, steps: norm.map((s) => ({ name: s.name, status: 'pending' })) };
    const rec = { task, steps: norm, controller: new AbortController(), wake: null, finish: null };
    rec.done = new Promise((r) => { rec.finish = r; });
    tasks.set(task.taskId, rec);
    journal(task, { type: 'status' });
    setImmediate(() => { execute(rec).catch((e) => noteFault('task_runner.execute', e, null)); }); // 返回时仍为 queued，真正执行脱离调用栈
    return snapshot(task);
  }

  const bad = (error) => ({ ok: false, error });
  function pauseTask(taskId) {
    const rec = tasks.get(String(taskId)); if (!rec) return bad('TASK_NOT_FOUND');
    if (rec.task.status !== 'running' && rec.task.status !== 'queued') return bad('INVALID_STATE');
    setStatus(rec, 'paused'); return { ok: true, task: snapshot(rec.task) };
  }
  function resumeTask(taskId) {
    const rec = tasks.get(String(taskId)); if (!rec) return bad('TASK_NOT_FOUND');
    if (rec.task.status !== 'paused') return bad('INVALID_STATE');
    setStatus(rec, 'running'); if (rec.wake) rec.wake(); return { ok: true, task: snapshot(rec.task) };
  }
  function abortTask(taskId, reason = 'user_abort') {
    const rec = tasks.get(String(taskId)); if (!rec) return bad('TASK_NOT_FOUND');
    if (TERMINAL.has(rec.task.status)) return bad('INVALID_STATE');
    rec.controller.abort(String(reason || 'user_abort').slice(0, 200));
    if (rec.wake) rec.wake();
    return { ok: true, task: snapshot(rec.task) }; // 状态由执行循环立刻收敛为 aborted
  }
  function getTask(taskId) { const rec = tasks.get(String(taskId)); return rec ? snapshot(rec.task) : null; }

  /** 实时任务 + 项目隔离目录里 tasks.jsonl 的历史（重启后仍能查到） */
  function listTasks({ projectId = null } = {}) {
    const ids = projectId ? [String(projectId)] : projectRegistry.listProjects().map((p) => p.projectId);
    const out = new Map();
    for (const id of ids) {
      if (!projectRegistry.getProject(id)) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(projectRegistry.getProjectDataDir(id), 'tasks.jsonl'), 'utf8'); } catch (e) { noteFault('task_runner.list', e, ''); }
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let r = null; try { r = JSON.parse(line); } catch (e) { noteFault('task_runner.list.parse', e, null); }
        if (r?.task?.taskId && r.task.projectId === id) out.set(r.task.taskId, r.task);
      }
    }
    for (const [tid, rec] of tasks) if (ids.includes(rec.task.projectId)) out.set(tid, snapshot(rec.task));
    return [...out.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  /** 等任务进入终态（测试与脚本用） */
  const waitTask = (taskId) => tasks.get(String(taskId))?.done ?? Promise.resolve(null);
  return { startTask, pauseTask, resumeTask, abortTask, listTasks, getTask, waitTask };
}
