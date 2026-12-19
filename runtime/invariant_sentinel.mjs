// runtime/invariant_sentinel.mjs - every "ought" has a probe: silent when healthy, loud on violation, self-checks via heartbeat.

export function createInvariantSentinel({ yellowBoard = null, now = () => Date.now(), heartbeatTimeoutMs = 30000 } = {}) {
  const probes = new Map();

  function registerProbe({ nodeId, name, maxMs = 5000, expectOk = true }) {
    probes.set(nodeId, { nodeId, name, maxMs, expectOk, lastBeat: now() });
  }

  function observe({ nodeId, bodyId, ok, durationMs = 0 }) {
    const probe = probes.get(nodeId);
    if (!probe) return { anomaly: false };
    const failed = probe.expectOk && !ok;
    const slow = durationMs > probe.maxMs;
    if (!failed && !slow) return { anomaly: false };
    const code = failed ? 'INVARIANT_FAILED' : 'LATENCY_EXCEEDED';
    const reason = `${code} node=${nodeId} probe=${probe.name} durationMs=${durationMs}`;
    yellowBoard?.publish({ kind: 'SENTINEL_ANOMALY', bodyId, reason });
    return { anomaly: true, code, nodeId, bodyId };
  }

  function heartbeat(nodeId) {
    const probe = probes.get(nodeId);
    if (!probe) return { ok: false, code: 'PROBE_NOT_REGISTERED' };
    probe.lastBeat = now();
    return { ok: true };
  }

  function checkHeartbeats() {
    const lostNodes = [...probes.values()].filter((p) => now() - p.lastBeat > heartbeatTimeoutMs).map((p) => p.nodeId);
    if (lostNodes.length) return { ok: false, code: 'SENTINEL_HEARTBEAT_LOST', lostNodes };
    return { ok: true, lostNodes };
  }

  return { registerProbe, observe, heartbeat, checkHeartbeats };
}
