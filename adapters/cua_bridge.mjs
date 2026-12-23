// adapters/cua_bridge.mjs - CUA desktop bridge: own session, one-time tokens, redacted audit. The driver is injected, never spawned.
import {
  createBridgeSession, probeBridge, attachBridge, takeBridgeSnapshot, executeBridgeAction, rollbackBridge,
} from '../runtime/breaker.mjs';

const READ_OPS = new Set(['read_window', 'screenshot']);

export function createCuaBridge({ driver = null } = {}) {
  const session = createBridgeSession('cua_desktop');
  const usedConfirmTokens = new Set();
  const usedReadTokens = new Set();
  const auditLog = [];

  const audit = (entry) => auditLog.push({ at: new Date().toISOString(), ...entry });
  const isolate = () => {
    session.state = 'ISOLATED';
    return { ok: false, state: 'ISOLATED', code: 'CUA_DRIVER_ERROR' };
  };
  const tokenOf = (v) => (typeof v === 'string' ? v : '');
  const isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';

  function probe() {
    if (!driver) return { ok: false, state: 'DEGRADED', code: 'CUA_DRIVER_NOT_CONFIGURED' };
    let health;
    try {
      health = driver.probe();
    } catch (err) {
      session.state = 'DISCONNECTED';
      return { ok: false, state: 'DEGRADED', code: 'CUA_PROBE_FAILED', message: String(err?.message ?? err) };
    }
    const r = probeBridge(session, { healthy: health?.healthy === true });
    return r.ok ? { ok: true, state: session.state } : { ok: false, state: 'DEGRADED', code: 'CUA_DRIVER_UNHEALTHY' };
  }

  function attach() {
    const r = attachBridge(session);
    return r.ok ? { ok: true, state: session.state } : { ok: false, state: session.state, code: r.code };
  }

  function executeRead({ op, params, requireReadApproval, approvalToken }) {
    const token = tokenOf(approvalToken);
    if (requireReadApproval === true && (token === '' || usedReadTokens.has(token))) {
      return { ok: false, code: 'GATE_DENIED' };
    }
    if (session.state !== 'ATTACHED') return { ok: false, state: session.state, code: 'NOT_ATTACHED' };
    if (requireReadApproval === true) usedReadTokens.add(token);
    const fail = () => {
      audit({ op, ok: false, code: 'CUA_DRIVER_ERROR', redacted: true });
      return isolate();
    };
    const succeed = (result) => {
      audit({ op, ok: true, sensitiveWindowWarning: true, redacted: true });
      return { ok: true, op, sensitiveWindowWarning: true, result };
    };
    let result;
    try {
      result = driver.invoke(op, params);
    } catch (err) {
      return fail();
    }
    if (isThenable(result)) return Promise.resolve(result).then(succeed, fail);
    return succeed(result);
  }

  function executeWrite({ op, params, confirmToken }) {
    const token = tokenOf(confirmToken);
    if (token === '') return { ok: false, code: 'GATE_DENIED', irreversible: true, reversibility: 'R2' };
    if (usedConfirmTokens.has(token)) return { ok: false, code: 'REPLAYED_CONFIRM_TOKEN' };
    if (session.state !== 'ATTACHED') return { ok: false, state: session.state, code: 'NOT_ATTACHED' };
    usedConfirmTokens.add(token);
    const snap = takeBridgeSnapshot(session, { op });
    if (!snap.ok) return { ok: false, code: snap.code };
    const out = executeBridgeAction(session, { type: op, irreversible: true }, () => driver.invoke(op, params), {
      snapshotId: snap.snapshotId,
    });
    const failed = { ok: false, state: session.state, code: 'CUA_DRIVER_ERROR' };
    const finish = (resolved) => {
      if (!resolved || !resolved.ok) {
        audit({ op, ok: false, code: 'CUA_DRIVER_ERROR', irreversible: true, reversibility: 'R2', redacted: true });
        return resolved && resolved.state ? { ok: false, state: resolved.state, code: 'CUA_DRIVER_ERROR' } : failed;
      }
      audit({ op, ok: true, irreversible: true, reversibility: 'R2', redacted: true });
      return { ok: true, op, irreversible: true, reversibility: 'R2', snapshotId: snap.snapshotId, result: resolved.result };
    };
    if (isThenable(out)) return Promise.resolve(out).then(finish);
    return finish(out);
  }

  function execute({ op, params = {}, requireReadApproval = false, approvalToken = '', confirmToken = '' } = {}) {
    if (!driver) return { ok: false, state: 'DEGRADED', code: 'CUA_DRIVER_NOT_CONFIGURED' };
    if (typeof op !== 'string' || op === '') return { ok: false, code: 'INVALID_OP' };
    if (READ_OPS.has(op)) return executeRead({ op, params, requireReadApproval, approvalToken });
    return executeWrite({ op, params, confirmToken });
  }

  function rollback({ snapshotId } = {}) {
    const r = rollbackBridge(session, snapshotId);
    return r.ok ? { ok: true, state: session.state } : { ok: false, code: r.code };
  }

  const getAudit = () => ({ ok: true, state: session.state, logs: [...auditLog] });

  return { probe, attach, execute, rollback, getAudit };
}
