// runtime/breaker.mjs - process-tree circuit breaker and 10-state external software bridge state machine.
import { execFileSync } from 'node:child_process';

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
};

function forceKill(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
    return null;
  } catch (err) {
    return String(err?.message ?? err);
  }
}

export function createProcessBreaker() {
  const pids = new Set();
  let tripped = false;
  let tripReason = null;
  return {
    registerProcess(pid) {
      if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      return { ok: Number.isInteger(pid) && pid > 0, count: pids.size };
    },
    canDispatch() {
      return tripped ? { ok: false, code: 'BREAKER_TRIPPED', reason: tripReason } : { ok: true };
    },
    tripAndKillAll(reason) {
      tripped = true;
      tripReason = reason ?? 'unspecified';
      const killedPids = [];
      const alreadyExitedPids = [];
      const killErrors = [];
      for (const pid of pids) {
        if (!isAlive(pid)) { alreadyExitedPids.push(pid); continue; }
        const err = forceKill(pid);
        if (err) killErrors.push({ pid, error: err });
        killedPids.push(pid);
      }
      const settle = Date.now() + 2000;
      let residual = killedPids.filter(isAlive);
      while (residual.length > 0 && Date.now() < settle) residual = residual.filter(isAlive);
      return { tripped, reason: tripReason, killedPids, alreadyExitedPids, residualAlive: residual.length, killErrors };
    },
  };
}

export const BRIDGE_STATES = Object.freeze([
  'DISCONNECTED', 'PROBING', 'READY', 'ATTACHING', 'ATTACHED',
  'SNAPSHOTTING', 'EXECUTING', 'ROLLING_BACK', 'ISOLATED', 'DETACHING',
]);

export function createBridgeSession(id) {
  return { id, state: 'DISCONNECTED', snapshots: [], applied: new Map(), actionLog: [] };
}

export function probeBridge(s, { healthy } = {}) {
  s.state = healthy === true ? 'READY' : 'DISCONNECTED';
  return { ok: healthy === true, session: s };
}

export function attachBridge(s) {
  if (s.state !== 'READY') return { ok: false, code: 'NOT_READY', session: s };
  s.state = 'ATTACHED';
  return { ok: true, session: s };
}

export function takeBridgeSnapshot(s, data) {
  if (s.state !== 'ATTACHED') return { ok: false, code: 'NOT_ATTACHED' };
  const snapshotId = `snap-${s.snapshots.length + 1}`;
  s.snapshots.push({ snapshotId, data, logIndex: s.actionLog.length });
  return { ok: true, snapshotId };
}

export function executeBridgeAction(s, action, handler, { snapshotId } = {}) {
  if (s.state !== 'ATTACHED') return { ok: false, code: 'NOT_ATTACHED' };
  const key = action?.idempotencyKey;
  if (key !== undefined && s.applied.has(key)) {
    const prev = s.applied.get(key);
    return { ok: true, replayed: true, result: prev.result, snapshotId: prev.snapshotId };
  }
  s.state = 'EXECUTING';
  const commit = (result) => {
    s.state = 'ATTACHED';
    s.actionLog.push({ type: action?.type, irreversible: action?.irreversible === true, key });
    if (key !== undefined) s.applied.set(key, { result, snapshotId });
    return { ok: true, replayed: false, result };
  };
  try {
    const out = handler(action);
    if (typeof out?.then === 'function') {
      // Async handler: cache only after resolve; a rejection isolates the session immediately.
      return out.then(commit, (error) => {
        s.state = 'ISOLATED';
        return { ok: false, code: 'ADAPTER_ISOLATED', error: String(error?.message ?? error) };
      });
    }
    return commit(out);
  } catch (error) {
    s.state = 'ISOLATED';
    return { ok: false, code: 'ADAPTER_FAILED', error: String(error?.message ?? error) };
  }
}

export function rollbackBridge(s, snapshotId) {
  const snap = s.snapshots.find((x) => x.snapshotId === snapshotId);
  if (!snap) return { ok: false, code: 'SNAPSHOT_NOT_FOUND' };
  if (s.actionLog.slice(snap.logIndex).some((a) => a.irreversible)) return { ok: false, code: 'NOT_REVERSIBLE' };
  // Drop idempotency entries of rolled-back actions so the same key can execute again.
  for (const entry of s.actionLog.slice(snap.logIndex)) {
    if (entry.key !== undefined) s.applied.delete(entry.key);
  }
  s.actionLog.length = snap.logIndex;
  return { ok: true, restored: snap.data };
}

export function detachBridge(s) {
  s.state = 'DISCONNECTED';
  s.applied.clear();
  return { ok: true, session: s };
}
