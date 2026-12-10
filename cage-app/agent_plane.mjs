// cage-app/agent_plane.mjs — Agent 平面：最小运行时 DAG + 单向状态机 + 幂等 Saga 补偿 + 环检测（零依赖）。
// 状态：pending -> running -> done | failed；done -> compensating -> compensated | stuck。每次变迁追加写 <dataDir>/agent/runs.jsonl（事件溯源）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault } from '../core/safe_io.mjs';
import { appendJsonl } from './plane_bus.mjs';

const COMP_RETRIES = 2; // 补偿自身失败最多再重试 2 次（共 3 次尝试），仍失败标 stuck，不递归补偿

export function createAgentPlane({ dataDir, bus = null, dlqStore = null, maxNodes = 32, defaultTimeoutMs = 15000 } = {}) {
  if (!dataDir) throw new Error('createAgentPlane: 缺少 dataDir');
  const runsFile = path.join(path.resolve(String(dataDir)), 'agent', 'runs.jsonl');
  const workers = new Map();
  const runs = new Map(); // runId -> run
  const compDone = new Set(); // 幂等键 `${runId}|${nodeId}|comp`

  const registerWorker = (name, fn) => {
    if (!name || typeof fn !== 'function') return false;
    workers.set(String(name), fn); return true;
  };

  function transition(run, node, to, extra = {}) {
    const from = node.state; node.state = to;
    const ev = { runId: run.runId, nodeId: node.id, kind: 'node_transition', from, to, ts: new Date().toISOString(), ...extra };
    appendJsonl(runsFile, ev);
    bus?.emit({ plane: 'agent', kind: 'node_transition', subject: { agentId: node.worker }, data: { runId: run.runId, nodeId: node.id, from, to } });
  }
  const runEvent = (runId, kind, extra = {}) => appendJsonl(runsFile, { runId, kind, ts: new Date().toISOString(), ...extra });

  /** Kahn 拓扑分层；返回 { layers } 或 { error } */
  function plan(spec) {
    const nodes = spec?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > maxNodes) return { error: 'DAG_INVALID', detail: 'nodes_empty_or_over_max' };
    const ids = new Set();
    for (const n of nodes) {
      if (!n || typeof n.id !== 'string' || !n.id || ids.has(n.id)) return { error: 'DAG_INVALID', detail: 'bad_or_duplicate_id' };
      if (!workers.has(String(n.worker))) return { error: 'DAG_INVALID', detail: `unknown_worker:${n.worker}` };
      if (n.deps != null && !Array.isArray(n.deps)) return { error: 'DAG_INVALID', detail: 'deps_not_array' };
      ids.add(n.id);
    }
    const indeg = new Map(); const out = new Map();
    for (const n of nodes) { indeg.set(n.id, 0); out.set(n.id, []); }
    for (const n of nodes) {
      for (const d of new Set(n.deps || [])) {
        if (!ids.has(d)) return { error: 'DAG_INVALID', detail: `unknown_dep:${d}` };
        indeg.set(n.id, indeg.get(n.id) + 1); out.get(d).push(n.id);
      }
    }
    const layers = []; let cur = [...indeg].filter(([, v]) => v === 0).map(([k]) => k); let seen = 0;
    while (cur.length) {
      layers.push(cur); seen += cur.length; const next = [];
      for (const id of cur) for (const m of out.get(id)) { indeg.set(m, indeg.get(m) - 1); if (indeg.get(m) === 0) next.push(m); }
      cur = next;
    }
    if (seen !== nodes.length) return { error: 'DAG_CYCLE_DETECTED' };
    return { layers };
  }

  function withTimeout(promiseFn, ms) {
    let timer = null;
    const t = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`NODE_TIMEOUT_${ms}ms`)), ms); });
    return Promise.race([Promise.resolve().then(promiseFn), t]).finally(() => clearTimeout(timer));
  }

  async function compensateNode(run, node, comp) {
    const key = `${run.runId}|${node.id}|comp`;
    if (compDone.has(key) || node.state === 'compensated') return true; // 幂等：已补偿直接跳过
    transition(run, node, 'compensating');
    let lastErr = null;
    for (let attempt = 0; attempt <= COMP_RETRIES; attempt++) {
      try {
        if (typeof comp === 'function') await withTimeout(() => comp({ runId: run.runId, nodeId: node.id, output: run.outputs[node.id], input: node.input, attempt }), run.timeoutMs);
        else if (typeof comp === 'string' && workers.has(comp)) await withTimeout(() => workers.get(comp)({ runId: run.runId, nodeId: node.id, input: node.input, output: run.outputs[node.id], compensate: true, attempt }), run.timeoutMs);
        compDone.add(key);
        transition(run, node, 'compensated', { attempt });
        return true;
      } catch (e) { lastErr = e; noteFault(`agent_plane.compensate:${node.id}`, e, null); }
    }
    transition(run, node, 'stuck', { error: String(lastErr?.message || lastErr) });
    if (dlqStore?.enqueue) {
      try { dlqStore.enqueue({ path: `agent:${run.runId}:${node.id}`, method: 'COMPENSATE', body: { runId: run.runId, nodeId: node.id }, status: 0, error: lastErr, attempts: COMP_RETRIES + 1 }); }
      catch (e) { noteFault('agent_plane.dlq_enqueue', e, null); }
    }
    return false;
  }

  function summarize(run) {
    const nodes = {}; const compensatedIds = []; const stuckIds = [];
    for (const n of run.nodes) { nodes[n.id] = n.state; if (n.state === 'compensated') compensatedIds.push(n.id); if (n.state === 'stuck') stuckIds.push(n.id); }
    return { ok: run.status === 'done', runId: run.runId, status: run.status, nodes, outputs: run.outputs, compensatedIds, stuckIds, ...(run.error ? { error: run.error } : {}) };
  }

  async function runDag(spec = {}) {
    const p = plan(spec);
    if (p.error) return { ok: false, error: p.error, detail: p.detail };
    const runId = String(spec.runId || crypto.randomUUID());
    const memRun = runs.get(runId);
    if (memRun && memRun.status === 'running') return { ok: false, error: 'RUN_IN_FLIGHT', runId };
    const known = memRun || getRun(runId);
    if (known && known.status === 'running') return { ok: false, error: 'RUN_INTERRUPTED', runId, status: 'running', recovered: true }; // 磁盘回放见 running：上次进程在 run_end 前崩溃，不静默重跑副作用节点
    if (known && known.status !== 'running') return { ...known, replayed: true }; // 同 runId 重放：不重复执行
    const timeoutMs = Number(spec.timeoutMs) > 0 ? Number(spec.timeoutMs) : defaultTimeoutMs;
    const run = { runId, status: 'running', timeoutMs, outputs: {}, completion: [], nodes: spec.nodes.map((n) => ({ id: n.id, worker: String(n.worker), deps: n.deps || [], input: n.input, compensate: n.compensate, state: 'pending' })) };
    runs.set(runId, run);
    const byId = new Map(run.nodes.map((n) => [n.id, n]));
    runEvent(runId, 'run_start', { nodes: run.nodes.map((n) => ({ id: n.id, worker: n.worker, deps: n.deps })) });
    let failure = null;
    for (const layer of p.layers) {
      await Promise.all(layer.map(async (id) => {
        const node = byId.get(id);
        transition(run, node, 'running');
        try {
          const deps = Object.fromEntries(node.deps.map((d) => [d, run.outputs[d]]));
          const out = await withTimeout(() => workers.get(node.worker)({ runId, nodeId: id, input: node.input, deps }), timeoutMs);
          run.outputs[id] = out === undefined ? null : out; run.completion.push(id);
          transition(run, node, 'done', { output: out === undefined ? null : out });
        } catch (e) {
          if (!failure) failure = { nodeId: id, error: String(e?.message || e) };
          transition(run, node, 'failed', { error: String(e?.message || e) });
        }
      }));
      if (failure) break;
    }
    if (failure) {
      run.error = failure;
      await compensateAll(run);
    } else run.status = 'done';
    runEvent(runId, 'run_end', { status: run.status, error: run.error || null });
    return summarize(run);
  }

  async function compensateAll(run) {
    const order = [...run.completion].reverse(); // 逆序补偿
    const byId = new Map(run.nodes.map((n) => [n.id, n]));
    for (const id of order) {
      const node = byId.get(id);
      if (node.state === 'compensated') continue;
      await compensateNode(run, node, node.compensate); // 补偿失败只标 stuck，不再递归补偿
    }
    run.status = run.nodes.some((n) => n.state === 'stuck') ? 'stuck' : 'compensated';
  }

  /** 事件溯源：内存优先，否则回放 runs.jsonl */
  function getRun(runId) {
    const mem = runs.get(String(runId));
    if (mem) return summarize(mem);
    let raw = null;
    try { raw = fs.readFileSync(runsFile, 'utf8'); } catch (e) { noteFault('agent_plane.read_runs', e, null); }
    if (!raw) return null;
    let found = false; const nodes = {}; const outputs = {}; let status = 'running'; let error = null;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ev; try { ev = JSON.parse(line); } catch (e) { noteFault('agent_plane.runs_line', e, null); continue; }
      if (ev.runId !== String(runId)) continue;
      found = true;
      if (ev.kind === 'run_start') for (const n of ev.nodes || []) nodes[n.id] = 'pending';
      else if (ev.kind === 'node_transition') { nodes[ev.nodeId] = ev.to; if (ev.to === 'done') outputs[ev.nodeId] = ev.output ?? null; }
      else if (ev.kind === 'run_end') { status = ev.status; error = ev.error; }
    }
    if (!found) return null;
    const compensatedIds = Object.keys(nodes).filter((k) => nodes[k] === 'compensated');
    const stuckIds = Object.keys(nodes).filter((k) => nodes[k] === 'stuck');
    return { ok: status === 'done', runId: String(runId), status, nodes, outputs, compensatedIds, stuckIds, ...(error ? { error } : {}), recovered: true };
  }

  function listRuns(limit = 50) {
    const ids = new Set(runs.keys());
    try {
      for (const line of fs.readFileSync(runsFile, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try { const ev = JSON.parse(line); if (ev.runId) ids.add(ev.runId); } catch (e) { noteFault('agent_plane.list_line', e, null); }
      }
    } catch (e) { noteFault('agent_plane.list_read', e, null); }
    return [...ids].slice(-Math.max(1, limit)).map((id) => { const r = getRun(id); return r ? { runId: id, status: r.status, nodes: r.nodes } : null; }).filter(Boolean);
  }

  return { registerWorker, runDag, getRun, listRuns, runsFile };
}
