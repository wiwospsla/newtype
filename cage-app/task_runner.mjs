// cage-app/task_runner.mjs — 独立于 HTTP 连接的闭环任务执行器（零外部依赖，复用 core/safe_io.mjs）
// 状态机：queued -> running <-> paused -> completed | aborted | failed
// 终止走原生 AbortController；暂停在「步与步之间」挂起（Promise），resume / abort 都会放行。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
import { detectProjectStack } from './project_workspace.mjs';

const TERMINAL = new Set(['completed', 'aborted', 'failed']);
const MAX_STEPS = 50;
const MAX_DELAY_MS = 60000;
const MAX_VERIFY_FILES = 200;

class AbortedError extends Error { constructor(reason) { super(reason || 'aborted'); this.name = 'AbortedError'; } }

/** 可被 signal 打断的 sleep */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError(String(signal.reason || 'aborted')));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new AbortedError(String(signal.reason || 'aborted'))); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 安全内置动作：只读 / 只做延时，不执行任何外部命令 */
const BUILTIN = {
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

export function createTaskRunner({ projectRegistry, dataDir } = {}) {
  if (!projectRegistry) throw new Error('createTaskRunner: 缺少 projectRegistry');
  const tasks = new Map(); // taskId -> { task, controller, gate, wake }

  const snapshot = (t) => JSON.parse(JSON.stringify(t));
  const journalFile = (t) => path.join(projectRegistry.getProjectDataDir(t.projectId), 'tasks.jsonl');
  function journal(t, extra = {}) {
    try { fs.appendFileSync(journalFile(t), JSON.stringify({ ts: new Date().toISOString(), taskId: t.taskId, status: t.status, ...extra, task: snapshot(t) }) + '\n', 'utf8'); } catch (e) { noteFault('task_runner.journal', e, null); }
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
          if (e instanceof AbortedError || signal.aborted) { rs.status = 'aborted'; journal(task, { type: 'step', step: i, name: rs.name, stepStatus: 'aborted', durationMs: rs.durationMs }); throw e instanceof AbortedError ? e : new AbortedError(String(signal.reason || 'aborted')); }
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
      if (e instanceof AbortedError || signal.aborted) {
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
