// adapters/proxy/forwarder.mjs - transparent /v1/* forwarder. Request bytes pass through untouched (tools, tool_choice).
import { extractToolProposalsFromJson, extractToolProposalsFromSse } from '../../runtime/metronome.mjs';

const HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'idempotency-key']);

const forwardHeaders = (headers) => {
  const out = {};
  for (const [k, v] of Object.entries(headers)) if (!HOP.has(k.toLowerCase())) out[k] = v;
  return out;
};

// Pump an upstream SSE body chunk by chunk to the client; cancel the upstream reader when the client goes away.
const SSE_TAP_LIMIT = 65536;

// Side-buffer a bounded copy of the stream; the client still receives every byte untouched.
function tapChunk(tap, value) {
  const room = SSE_TAP_LIMIT - tap.bytes;
  if (value.length > room) tap.truncated = true;
  if (room <= 0) return;
  const part = value.length > room ? value.subarray(0, room) : value;
  tap.chunks.push(Buffer.from(part));
  tap.bytes += part.length;
}

async function pipeSse(upRes, res, active, onDone) {
  const tap = { chunks: [], bytes: 0, truncated: false };
  const reader = upRes.body.getReader();
  active.add(res);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.once('close', () => { reader.cancel().catch((_e) => null); });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.destroyed || res.writableEnded) break;
      res.write(value);
      tapChunk(tap, value);
    }
  } catch (_err) {
    reader.cancel().catch((_e) => null);
  } finally {
    active.delete(res);
    onDone(Buffer.concat(tap.chunks).toString('utf8'), tap.truncated);
    if (!res.writableEnded) res.end();
  }
}

export function createForwarder({ upstream, guard, onObserve = null }) {
  const observe = (ev) => {
    if (typeof onObserve !== 'function') return;
    try {
      onObserve(ev);
    } catch (err) {
      guard.appendDlq({ url: 'observe', method: 'OBSERVE', status: 0, error: String(err?.message ?? err), headers: {}, body: '' });
    }
  };
  const active = new Set();
  const forward = async function forward({ method, url, headers, body, res: clientRes }) {
    const projectId = String(headers['x-nt-project'] ?? '').trim() || 'proxy-default';
    const key = headers['idempotency-key'];
    const scopedKey = key ? `${projectId}|${method}|${url}|${key}` : '';
    const seen = guard.lookup(scopedKey, body);
    if (seen?.conflict) return { status: 422, headers: {}, body: JSON.stringify({ error: 'IDEMPOTENCY_KEY_CONFLICT' }) };
    if (seen?.replay) return seen.response;
    const hasBody = method !== 'GET' && method !== 'HEAD';
    let res;
    try {
      res = await fetch(new URL(url, upstream), { method, headers: forwardHeaders(headers), body: hasBody ? body : undefined });
    } catch (err) {
      guard.appendDlq({ url, method, status: 502, error: String(err?.message ?? err), headers, body });
      return { status: 502, headers: {}, body: JSON.stringify({ error: 'UPSTREAM_UNREACHABLE' }) };
    }
    if (clientRes && (res.headers.get('content-type') ?? '').includes('text/event-stream') && res.body) {
      await pipeSse(res, clientRes, active, (text, truncated) => observe({
        projectId, mode: 'sse', toolProposals: extractToolProposalsFromSse(text), verdict: 'OBSERVED', truncated,
      }));
      return { streamed: true };
    }
    const text = await res.text();
    const out = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' }, body: text };
    if (!res.ok) guard.appendDlq({ url, method, status: res.status, headers, body, response: text });
    else {
      guard.remember(scopedKey, body, out);
      observe({ projectId, mode: 'json', toolProposals: extractToolProposalsFromJson(text), verdict: 'OBSERVED', truncated: false });
    }
    return out;
  };
  forward.activeSse = active;
  return forward;
}
