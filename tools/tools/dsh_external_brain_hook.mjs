// Safe fail-open external DSH sidecar hook bridge (2s max timeout, zero host edits).
// Never throws and never blocks DSH even if 18911 is offline or slow.
import { assertTurnPromiseFulfilled } from '../runtime/sop_machine.mjs';

export async function runDshSidecarHook({
  url = 'http://127.0.0.1:18911/api/self/mode-status',
  timeoutMs = 2000,
  event = {},
} = {}) {
  const localPromiseCheck = assertTurnPromiseFulfilled({
    text: String(event.text ?? ''),
    toolReceipts: Array.isArray(event.toolReceipts) ? event.toolReceipts : [],
  });
  const capMs = Math.max(50, Math.min(2000, Number(timeoutMs) || 2000));
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prev: { mode: event.mode ?? 'EXPLORE' },
        cur: { failed: Boolean(event.failed), brokenPromise: !localPromiseCheck.ok },
        text: String(event.text ?? ''),
        toolReceipts: Array.isArray(event.toolReceipts) ? event.toolReceipts : [],
      }),
      signal: AbortSignal.timeout(capMs),
    });
    if (!res.ok) {
      return { allowProceed: true, degraded: true, reason: 'HTTP_' + res.status, localPromiseCheck };
    }
    const payload = await res.json();
    return { allowProceed: true, degraded: false, remote: payload, localPromiseCheck };
  } catch (err) {
    return {
      allowProceed: true,
      degraded: true,
      reason: String(err?.name || err?.message || 'SIDECAR_UNREACHABLE'),
      localPromiseCheck,
    };
  }
}

// Full-surface fail-open DSH sidecar client: pulls brief, attention stack, AI map & vault in one call.
export function createDshBrainClient({
  baseUrl = 'http://127.0.0.1:18911', projectId = 'demo', timeoutMs = 1500,
} = {}) {
  const root = String(baseUrl || '').replace(/\/+$/, '');
  const pid = encodeURIComponent(String(projectId || 'demo'));
  const capMs = Math.max(50, Math.min(2000, Number(timeoutMs) || 1500));
  const getJson = async (p) => {
    const res = await fetch(root + p, { signal: AbortSignal.timeout(capMs) });
    if (!res.ok) throw new Error('HTTP_' + res.status);
    return res.json();
  };
  const compileHeader = (sup, att) => {
    const parts = ['[NT-WAKEUP] project=' + projectId];
    if (att?.activeTaskId) parts.push('activeTask=' + att.activeTaskId);
    if (Array.isArray(att?.openDebts) && att.openDebts.length > 0) {
      parts.push('openDebts=' + att.openDebts.length);
      const contras = [...new Set(att.openDebts.map((d) => d.contradiction).filter(Boolean))];
      if (contras.length > 0) parts.push('contradictions=' + contras.join(','));
    }
    if (sup?.attentionLevel) parts.push('brief=' + sup.attentionLevel);
    return parts.join(' | ');
  };
  return {
    async syncContext() {
      const localPromiseCheck = assertTurnPromiseFulfilled({ text: '', toolReceipts: [] });
      try {
        const [supervisor, attention, aiMap, vault] = await Promise.all([
          getJson('/api/supervisor/brief?projectId=' + pid),
          getJson('/api/attention/stack?projectId=' + pid),
          getJson('/api/company-map?view=ai'),
          getJson('/api/memory/vault?projectId=' + pid),
        ]);
        return {
          ok: true, degraded: false, allowProceed: true,
          supervisor, attention, aiMap, vault,
          compiledWakeupHeader: compileHeader(supervisor, attention),
          localPromiseCheck,
        };
      } catch (err) {
        return {
          ok: false, degraded: true, allowProceed: true,
          reason: String(err?.name || err?.message || 'SIDECAR_UNREACHABLE'),
          supervisor: null, attention: null, aiMap: null, vault: null,
          compiledWakeupHeader: '[NT-WAKEUP] project=' + projectId + ' | degraded=offline',
          localPromiseCheck,
        };
      }
    },
  };
}
