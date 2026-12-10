// cage-app/eval_plane.mjs — 评测平面（零依赖）：采集脱敏 case、实时模型质量分、回放对比
// 铁律：只落 { traceId, model, status, ok, latencyMs, bodySha12, reason, ts }，绝不落请求/响应原文或任何密钥。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';
import { redactSensitive } from './idempotency.mjs';
import { appendJsonl, writeJsonAtomic } from './plane_bus.mjs';

const SK_RE = /\bsk-[A-Za-z0-9_-]*/g;
const BEARER_RE = /Bearer\s+\S+/gi;
const cleanStr = (v, max = 200) => String(v ?? '').replace(BEARER_RE, '[REDACTED]').replace(SK_RE, '[REDACTED]').replace(/[\r\n]+/g, ' ').slice(0, max);
const numOr0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function createEvalPlane({ dataDir, bus = null, writeQueue = null } = {}) {
  const dir = path.join(String(dataDir || ''), 'eval');
  const casesFile = path.join(dir, 'cases.jsonl');
  const scoresFile = path.join(dir, 'scores.json');
  let table = null; // model -> { n, ok, latencySum }
  const loadTable = () => {
    if (table) return table;
    table = {};
    try {
      const j = JSON.parse(fs.readFileSync(scoresFile, 'utf8'));
      const mObj = j?.models;
      if (mObj && (typeof mObj !== 'object' || Array.isArray(mObj))) throw new Error('CORRUPT_SCORES_MODELS');
      for (const [m, s] of Object.entries(mObj || {})) table[m] = { n: numOr0(s?.n), ok: numOr0(s?.ok), latencySum: numOr0(s?.avgLatencyMs) * numOr0(s?.n) };
    }
    catch (e) { noteFault(`eval_plane.loadScores:${scoresFile}`, e, null); }
    return table;
  };
  const view = (s) => ({ n: s.n, ok: s.ok, okRate: s.n ? s.ok / s.n : 0, avgLatencyMs: s.n ? Math.round(s.latencySum / s.n) : 0, score: s.n ? Math.round((s.ok / s.n) * 1000) / 1000 : 0 });
  function capture(ev = {}) {
    const safe = redactSensitive(ev && typeof ev === 'object' ? ev : {}); // 先脱敏，再按白名单取字段：未知字段（含 authorization / body）一律丢弃
    const status = numOr0(safe.status);
    const rec = {
      traceId: cleanStr(safe.traceId, 80), model: cleanStr(safe.model, 80), status,
      ok: typeof safe.ok === 'boolean' ? safe.ok : (status >= 200 && status < 400),
      latencyMs: numOr0(safe.latencyMs), bodySha12: cleanStr(safe.bodySha12, 12), reason: cleanStr(safe.reason), ts: new Date().toISOString(),
    };
    appendJsonl(casesFile, rec, writeQueue);
    const t = loadTable(); const s = t[rec.model || 'unknown'] || (t[rec.model || 'unknown'] = { n: 0, ok: 0, latencySum: 0 });
    s.n += 1; if (rec.ok) s.ok += 1; s.latencySum += rec.latencyMs;
    const models = Object.fromEntries(Object.entries(t).map(([m, v]) => [m, view(v)]));
    if (writeQueue?.enqueueJson) void writeQueue.enqueueJson(scoresFile, { updatedAt: rec.ts, models }); else writeJsonAtomic(scoresFile, { updatedAt: rec.ts, models });
    bus?.emit({ plane: 'eval', kind: 'captured', traceId: rec.traceId, subject: { model: rec.model }, data: { status: rec.status, ok: rec.ok, score: view(s).score } });
    return rec;
  }
  const scores = () => Object.fromEntries(Object.entries(loadTable()).map(([m, v]) => [m, view(v)]));
  const score = (model) => scores()[String(model)] || null;
  function listCases({ tail = 50 } = {}) {
    let text = '';
    try { text = fs.readFileSync(casesFile, 'utf8'); } catch (e) { noteFault(`eval_plane.listCases:${casesFile}`, e, ''); }
    const out = [];
    for (const ln of text.split(/\r?\n/)) {
      if (!ln.trim()) continue;
      try { out.push(JSON.parse(ln)); } catch (e) { noteFault('eval_plane.badLine', e, null); } // 半行/坏行丢弃
    }
    const n = Math.max(0, Math.min(1000, Number(tail) || 0));
    return n ? out.slice(-n) : [];
  }
  /** 回放：runnerFn(case) → boolean | { ok }；抛错算失败。返回 passRate 与相对原采集结果的 delta */
  async function replay(cases = [], runnerFn = async () => true) {
    const list = Array.isArray(cases) ? cases : []; let passed = 0; let baseOk = 0;
    for (const c of list) {
      if (c?.ok) baseOk += 1;
      try { const r = await runnerFn(c); if (r === true || r?.ok === true) passed += 1; } catch (e) { noteFault('eval_plane.replayRunner', e, null); }
    }
    const total = list.length; const passRate = total ? passed / total : 0; const baselineRate = total ? baseOk / total : 0;
    const out = { total, passed, passRate, baselineRate, delta: passRate - baselineRate };
    bus?.emit({ plane: 'eval', kind: 'replayed', data: out });
    return out;
  }
  return { capture, score, scores, listCases, replay, casesFile, scoresFile };
}
