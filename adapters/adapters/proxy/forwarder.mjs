// adapters/proxy/forwarder.mjs - transparent /v1/* forwarder with optional live steering and response observation.
import {
  extractToolProposalsFromJson, extractToolProposalsFromSse, extractReasoningFromJson, extractReasoningFromSse,
} from '../../runtime/metronome.mjs';
import { optimizeLlmAttention } from '../../runtime/supervisor_brief.mjs';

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

// Preserve the original Buffer byte-exact unless a steering directive or attention optimization applies.
function injectDirectiveAndAttention(body, ctx, onAttention) {
  const directive = typeof ctx === 'string' ? ctx : (ctx?.directive || '');
  const rootGoal = typeof ctx === 'object' && ctx ? (ctx.rootGoal || '') : '';
  const taboos = typeof ctx === 'object' && ctx && Array.isArray(ctx.taboos) ? ctx.taboos : [];
  const contradictions = typeof ctx === 'object' && ctx && Array.isArray(ctx.contradictions) ? ctx.contradictions : [];
  const openDebts = typeof ctx === 'object' && ctx && Array.isArray(ctx.openDebts) ? ctx.openDebts : [];
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    if (!Array.isArray(parsed?.messages)) return body;
    const opt = optimizeLlmAttention(parsed.messages, { rootGoal, directive, taboos, contradictions, openDebts });
    if (typeof onAttention === 'function') onAttention(opt.report);
    const hasCtx = Boolean(directive || rootGoal || taboos.length > 0 || contradictions.length > 0 || openDebts.length > 0);
    if (!hasCtx && opt.report.dedupedCount === 0 && opt.report.droppedInfo.length === 0) return body;
    parsed.messages = opt.messages;
    return Buffer.from(JSON.stringify(parsed), 'utf8');
  } catch (_err) {
    return body;
  }
}

export function createForwarder({
  upstream, guard, onObserve = null, getDirective = null, onReasoning = null, onAttention = null,
}) {
  const observe = (ev) => {
    if (typeof onObserve !== 'function') return;
    try {
      onObserve(ev);
    } catch (err) {
      guard.appendDlq({ url: 'observe', method: 'OBSERVE', status: 0, error: String(err?.message ?? err), headers: {}, body: '' });
    }
  };
  const captureReasoning = (projectId, mode, text) => {
    if (typeof onReasoning !== 'function') return;
    const report = (err) => {
      guard.appendDlq({ url: 'reasoning', method: 'REASONING', status: 0, error: String(err?.message ?? err), headers: {}, body: '' });
    };
    try {
      const reasoningText = mode === 'sse' ? extractReasoningFromSse(text) : extractReasoningFromJson(text);
      if (typeof reasoningText !== 'string' || reasoningText.length === 0) return;
      Promise.resolve(onReasoning({ projectId, mode, reasoningText })).catch(report);
    } catch (err) {
      report(err);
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
    let outBody = body;
    if (method === 'POST' && url.startsWith('/v1/chat/completions') && typeof getDirective === 'function') {
      try {
        let latestUserText = '';
        try {
          const parsedReq = JSON.parse(body.toString('utf8'));
          const lastUser = Array.isArray(parsedReq?.messages)
            ? [...parsedReq.messages].reverse().find((m) => m?.role === 'user')
            : null;
          if (typeof lastUser?.content === 'string') latestUserText = lastUser.content;
        } catch (_e) { latestUserText = ''; }
        const ctx = await getDirective(projectId, latestUserText, headers);
        outBody = injectDirectiveAndAttention(body, ctx, (report) => {
          if (typeof onAttention === 'function') onAttention(projectId, report);
        });
      } catch (err) {
        guard.appendDlq({
          url: 'directive', method: 'DIRECTIVE', status: 0, error: String(err?.message ?? err), headers: {}, body: '',
        });
      }
    }
    let res;
    try {
      res = await fetch(new URL(url, upstream), { method, headers: forwardHeaders(headers), body: hasBody ? outBody : undefined });
    } catch (err) {
      guard.appendDlq({ url, method, status: 502, error: String(err?.message ?? err), headers, body });
      observe({ projectId, mode: 'error', status: 502, url, verdict: 'UPSTREAM_UNREACHABLE', truncated: false });
      return { status: 502, headers: {}, body: JSON.stringify({ error: 'UPSTREAM_UNREACHABLE' }) };
    }
    if (clientRes && (res.headers.get('content-type') ?? '').includes('text/event-stream') && res.body) {
      await pipeSse(res, clientRes, active, (text, truncated) => {
        observe({
          projectId, mode: 'sse', toolProposals: extractToolProposalsFromSse(text), verdict: 'OBSERVED', truncated,
        });
        captureReasoning(projectId, 'sse', text);
      });
      return { streamed: true };
    }
    const text = await res.text();
    const out = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' }, body: text };
    if (!res.ok) {
      guard.appendDlq({ url, method, status: res.status, headers, body, response: text });
      observe({ projectId, mode: 'error', status: res.status, url, verdict: 'UPSTREAM_ERROR', truncated: false });
    } else {
      guard.remember(scopedKey, body, out);
      observe({ projectId, mode: 'json', toolProposals: extractToolProposalsFromJson(text), verdict: 'OBSERVED', truncated: false });
      captureReasoning(projectId, 'json', text);
    }
    return out;
  };
  forward.activeSse = active;
  return forward;
}
