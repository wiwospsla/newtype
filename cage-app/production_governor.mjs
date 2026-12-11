// cage-app/production_governor.mjs — 生产治理核（零依赖、核心零相对 import）：滑窗分位数 / 并发舱壁 / 灰度熔断回滚 / W3C traceparent + OTLP 导出
const TP_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ALL_ZERO = /^0+$/;
const num = (v, d) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

function randHex(bytes) {
  for (;;) {
    const b = new Uint8Array(bytes); globalThis.crypto.getRandomValues(b);
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    if (!ALL_ZERO.test(h)) return h; // W3C 规定全 0 的 trace-id / span-id 非法
  }
}
// 最近邻（nearest-rank）精确分位数：p 取 0~100
export function percentile(values, p) {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
const pcts = (vals) => ({ p50: percentile(vals, 50), p95: percentile(vals, 95), p99: percentile(vals, 99) });
// 有界环形缓冲：满了覆盖最老的，内存永远 <= cap
export function createRing(cap) {
  const buf = []; let head = 0;
  return { push(v) { if (buf.length < cap) buf.push(v); else { buf[head] = v; head = (head + 1) % cap; } }, values: () => [...buf.slice(head), ...buf.slice(0, head)], size: () => buf.length };
}
// 确定性哈希（FNV-1a + 雪崩）→ [0,1)：同一个 seed 永远落同一条车道
function unitHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}
const mkLane = () => ({ n: 0, err: 0, lat: createRing(200) });
const laneStats = (l) => ({ count: l.n, errors: l.err, errorRate: l.n ? l.err / l.n : 0, p99: percentile(l.lat.values(), 99) });

export function createProductionGovernor({ maxConcurrentPerUpstream = 32, otlpUrl = '', windowSize = 500, fetchImpl = null, serviceName = 'newtype-cage', onWarn = null, sentryDsn = process.env.CAGE_SENTRY_DSN || '' } = {}) {
  const cap = Math.max(1, Math.floor(num(windowSize, 500)));
  const defaultMax = Math.max(1, Math.floor(num(maxConcurrentPerUpstream, 32)));
  const ttftRing = createRing(cap); const totalRing = createRing(cap);
  const alerts = []; let otelExported = 0; let otelFailed = 0; let sentryExported = 0; let sentryFailed = 0;
  // 结构化告警：留在内存（有界）并转给外部 onWarn（proxy 里接 logger），绝不静默
  const warn = (code, detail) => {
    alerts.push({ ts: new Date().toISOString(), code, detail: String(detail) });
    if (alerts.length > 50) alerts.shift();
    if (typeof onWarn === 'function') onWarn(code, String(detail));
  };

  // ① 滑窗延迟：TTFT（收到上游响应头/首块）+ 总耗时
  function recordLatency({ ttftMs, totalMs } = {}) {
    if (Number.isFinite(ttftMs) && ttftMs >= 0) ttftRing.push(ttftMs);
    if (Number.isFinite(totalMs) && totalMs >= 0) totalRing.push(totalMs);
  }
  const latency = () => ({ count: Math.max(ttftRing.size(), totalRing.size()), ttft: pcts(ttftRing.values()), total: pcts(totalRing.values()), windowSize: cap });

  // ② 并发舱壁：按桶限流，超限立刻拒绝（不排队、不拖累别的桶）
  const buckets = new Map();
  // 每个活跃槽位带 expiresAt：异常路径漏调 release 也会在 ttlMs 后被自动回收，不会永久 429
  const sweepBucket = (s, now) => {
    for (const [tok, expiresAt] of s.slots) if (expiresAt <= now) { s.slots.delete(tok); s.active = Math.max(0, s.active - 1); s.expired += 1; }
  };
  function acquireBulkhead(bucket = 'default', maxConcurrent = defaultMax, { ttlMs = 120000 } = {}) {
    const name = String(bucket || 'default');
    let s = buckets.get(name);
    if (!s) { s = { active: 0, maxConcurrent: defaultMax, admitted: 0, rejected: 0, expired: 0, slots: new Map() }; buckets.set(name, s); }
    const max = Math.max(1, Math.floor(num(maxConcurrent, defaultMax)));
    s.maxConcurrent = max;
    const now = Date.now();
    sweepBucket(s, now);
    if (s.active >= max) { s.rejected += 1; return { ok: false, code: 'BULKHEAD_REJECTED', active: s.active, maxConcurrent: max }; }
    const token = Symbol('slot'); s.slots.set(token, now + Math.max(1, num(ttlMs, 120000)));
    s.active += 1; s.admitted += 1;
    let released = false;
    return { ok: true, active: s.active, maxConcurrent: max, release() { if (released) return false; released = true; if (!s.slots.delete(token)) return false; s.active = Math.max(0, s.active - 1); return true; } };
  }

  // ③ 灰度分流 + 自动熔断回滚
  const canary = { enabled: false, candidateModel: '', ratio: 0, maxErrorRate: 0.25, maxP99Ms: 8000, minSamples: 6, rolledBack: false, rollbackReason: '', rolledBackAt: '' };
  const lanes = { baseline: mkLane(), candidate: mkLane() };
  function configureCanary({ enabled = false, candidateModel = '', ratio = 0, maxErrorRate = 0.25, maxP99Ms = 8000, minSamples = 6 } = {}) {
    Object.assign(canary, {
      enabled: Boolean(enabled) && Boolean(candidateModel), candidateModel: String(candidateModel || ''), ratio: Math.min(1, Math.max(0, num(ratio, 0))),
      maxErrorRate: num(maxErrorRate, 0.25), maxP99Ms: num(maxP99Ms, 8000), minSamples: Math.max(1, Math.floor(num(minSamples, 6))),
      rolledBack: false, rollbackReason: '', rolledBackAt: '',
    });
    lanes.baseline = mkLane(); lanes.candidate = mkLane(); // 新一轮灰度从零统计
    return { ...canary };
  }
  function selectCanaryRoute(baseModel, seed) {
    if (!canary.enabled || canary.ratio <= 0) return { lane: 'baseline', model: baseModel };
    const u = seed === undefined || seed === null ? Math.random() : unitHash(String(seed));
    return u < canary.ratio ? { lane: 'candidate', model: canary.candidateModel } : { lane: 'baseline', model: baseModel };
  }
  function recordCanaryOutcome(lane, { ok = true, latencyMs } = {}) {
    const isCand = lane === 'candidate';
    const l = isCand ? lanes.candidate : lanes.baseline;
    l.n += 1; if (!ok) l.err += 1; if (Number.isFinite(latencyMs)) l.lat.push(latencyMs);
    if (!isCand || !canary.enabled || l.n < canary.minSamples) return { rolledBack: false, rollbackReason: '' };
    const st = laneStats(l); let reason = '';
    if (st.errorRate > canary.maxErrorRate) reason = `errorRate ${st.errorRate.toFixed(3)} > ${canary.maxErrorRate}`;
    else if (st.p99 > canary.maxP99Ms) reason = `p99 ${st.p99}ms > ${canary.maxP99Ms}ms`;
    if (!reason) return { rolledBack: false, rollbackReason: '' };
    Object.assign(canary, { enabled: false, ratio: 0, rolledBack: true, rollbackReason: reason, rolledBackAt: new Date().toISOString() });
    warn('CANARY_ROLLBACK', reason);
    void reportSentry('warning', 'CANARY_AUTO_ROLLBACK', { rollbackReason: reason }); // 即发即弃：reportSentry 内部吞不掉也不抛，只记 warn
    return { rolledBack: true, rollbackReason: reason };
  }

  // ④ W3C traceparent：合法就原样透传，缺失/非法就生成
  function parseTraceparent(header) {
    const raw = Array.isArray(header) ? header[0] : header;
    const m = TP_RE.exec(String(raw || '').trim().toLowerCase());
    if (!m || ALL_ZERO.test(m[1]) || ALL_ZERO.test(m[2])) return null;
    return { traceId: m[1], spanId: m[2], flags: m[3] };
  }
  function ensureTraceparent(incomingHeader) {
    const p = parseTraceparent(incomingHeader);
    return p ? `00-${p.traceId}-${p.spanId}-${p.flags}` : `00-${randHex(16)}-${randHex(8)}-01`;
  }
  const newSpanId = () => randHex(8);

  // 标准 OTLP/HTTP JSON span 异步上报：没配 url 零开销；失败只记结构化告警，永不抛、永不阻塞转发
  async function exportOtlpSpan(span = {}, url = otlpUrl) {
    if (!url) return { exported: false, reason: 'no_otlp_url' };
    const okTime = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    if (!okTime(span.startMs) || !okTime(span.endMs) || Number(span.endMs) < Number(span.startMs)) return { exported: false, reason: 'invalid_span_times' }; // 绝不用 Date.now() 补出负时长 span
    try {
      const nano = (ms) => String(BigInt(Math.round(Number(ms))) * 1000000n);
      const attributes = Object.entries(span.attributes || {}).map(([key, v]) => ({ key, value: Number.isInteger(v) ? { intValue: String(v) } : { stringValue: String(v) } }));
      const otlpSpan = { traceId: span.traceId, spanId: span.spanId, name: span.name || 'gateway.forward', kind: span.kind ?? 2, startTimeUnixNano: nano(span.startMs), endTimeUnixNano: nano(span.endMs), attributes, status: { code: span.ok === false ? 2 : 1 } };
      if (span.parentSpanId) otlpSpan.parentSpanId = span.parentSpanId;
      const body = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: serviceName } }] }, scopeSpans: [{ scope: { name: 'newtype.production_governor' }, spans: [otlpSpan] }] }] };
      const r = await (fetchImpl || globalThis.fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(2000) });
      await r.text(); // 读完响应体，释放连接
      if (!r.ok) { otelFailed += 1; warn('OTLP_EXPORT_HTTP_ERROR', `HTTP ${r.status}`); return { exported: false, reason: `http_${r.status}` }; }
      otelExported += 1; return { exported: true };
    } catch (err) {
      otelFailed += 1; warn('OTLP_EXPORT_FAILED', err?.message || err);
      return { exported: false, reason: 'error' };
    }
  }

  // Sentry Envelope 原生上报（零依赖）：没配 DSN 零开销；失败只记 warn，永不抛、永不阻塞主链路
  async function reportSentry(level, message, extra = {}, dsnOverride = '') {
    const dsn = dsnOverride || sentryDsn;
    if (!dsn) return { sent: false, reason: 'no_dsn' };
    let u; try { u = new URL(dsn); } catch (err) { sentryFailed += 1; warn('SENTRY_BAD_DSN', err?.message || err); return { sent: false, reason: 'bad_dsn' }; }
    const projectId = u.pathname.split('/').filter(Boolean).pop();
    if (!u.username || !projectId) { sentryFailed += 1; warn('SENTRY_BAD_DSN', 'missing key or projectId'); return { sent: false, reason: 'bad_dsn' }; }
    const eventId = globalThis.crypto.randomUUID().replace(/-/g, '');
    const event = { event_id: eventId, timestamp: new Date().toISOString(), platform: 'node', level: String(level || 'error'), message: String(message), server_name: serviceName, extra };
    const body = [{ event_id: eventId, sent_at: event.timestamp }, { type: 'event' }, event].map((x) => JSON.stringify(x)).join('\n');
    try {
      const url = `${u.protocol}//${u.host}/api/${projectId}/envelope/?sentry_key=${u.username}&sentry_version=7`;
      const r = await (fetchImpl || globalThis.fetch)(url, { method: 'POST', headers: { 'content-type': 'application/x-sentry-envelope' }, body, signal: AbortSignal.timeout(2000) });
      await r.text();
      if (!r.ok) { sentryFailed += 1; warn('SENTRY_EXPORT_HTTP_ERROR', `HTTP ${r.status}`); return { sent: false, reason: `http_${r.status}` }; }
      sentryExported += 1; return { sent: true, eventId };
    } catch (err) {
      sentryFailed += 1; warn('SENTRY_EXPORT_FAILED', err?.message || err);
      return { sent: false, reason: 'error' };
    }
  }

  function snapshot() {
    const bulk = {}; let rejectedTotal = 0; const now = Date.now();
    for (const [k, s] of buckets) { sweepBucket(s, now); bulk[k] = { active: s.active, maxConcurrent: s.maxConcurrent, admitted: s.admitted, rejected: s.rejected, expired: s.expired }; rejectedTotal += s.rejected; }
    return {
      latency: latency(),
      bulkhead: { defaultMaxConcurrent: defaultMax, rejectedTotal, buckets: bulk },
      canary: { ...canary, lanes: { baseline: laneStats(lanes.baseline), candidate: laneStats(lanes.candidate) } },
      otelExported, otelFailed, otlpConfigured: Boolean(otlpUrl), sentryExported, sentryFailed, sentryConfigured: Boolean(sentryDsn), alertsBuffered: alerts.length, alerts: alerts.slice(-10),
    };
  }
  return { recordLatency, latency, acquireBulkhead, configureCanary, selectCanaryRoute, recordCanaryOutcome, parseTraceparent, ensureTraceparent, newSpanId, exportOtlpSpan, reportSentry, snapshot };
}
