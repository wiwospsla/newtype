// cage-app/user_data_replay_engine.mjs — 用户数据上传 + 读盘项目 统一复盘引擎（零外部依赖）
// 上传数据与本地项目同一条管线分析；文本过 redactText 脱敏，但不丢任何过程节点；复盘摘要有界落盘 replay_history.jsonl。
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../core/user_data_upload.mjs';
import { composeGlobalGoodView } from '../core/cognitive_exoskeleton.mjs';
import { scanRepoFacts } from '../tools/shishan_scanner.mjs';
import { REQUIRED_NODE_KINDS } from './data_collector_engine.mjs';

export const REPLAY_HISTORY_FILE = 'replay_history.jsonl';
const LOCAL_FILES = ['collector_events.jsonl', 'execution_receipts.jsonl', 'decisions.jsonl', 'plane_events.jsonl'];
const READ_MAX = 512 * 1024; const MAX_EVENTS = 5000; const HISTORY_MAX = 4 * 1024 * 1024; const SLOW_MS = 500; const DETAIL_MAX = 2000;

/** 有界读尾：只读文件最后 READ_MAX 字节，并丢掉被截断的首行 */
function readTail(file) {
  try {
    const st = fs.statSync(file); const start = Math.max(0, st.size - READ_MAX); const fd = fs.openSync(file, 'r');
    try { const buf = Buffer.alloc(st.size - start); fs.readSync(fd, buf, 0, buf.length, start); let t = buf.toString('utf8'); if (start > 0) t = t.slice(t.indexOf('\n') + 1); return t; } finally { fs.closeSync(fd); }
  } catch { return ''; }
}
const redact = (s) => redactText(s);
function parseLines(text, origin) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.trim(); if (!t) continue;
    try { const v = JSON.parse(t); if (v && typeof v === 'object') { out.push({ ...v, _origin: origin }); continue; } } catch { /* 非 JSON 行按文本处理 */ }
    out.push({ kind: 'text', name: t.slice(0, 120), summary: t, _origin: origin });
  }
  return out;
}
/** 任意上传内容 → 事件数组：对象/数组/JSONL/纯文本/{files:[{name,content}]} */
function ingestUpload(data, text) {
  const evs = [];
  const fromValue = (v, origin) => { if (Array.isArray(v)) v.forEach((x) => evs.push(x && typeof x === 'object' ? { ...x, _origin: origin } : { kind: 'text', name: String(x).slice(0, 120), summary: String(x), _origin: origin })); else if (v && typeof v === 'object') { if (Array.isArray(v.files)) for (const f of v.files) fromText(String(f?.content ?? ''), `upload:${String(f?.name ?? 'file')}`); else evs.push({ ...v, _origin: origin }); } };
  const fromText = (t, origin) => { const s = String(t); try { const v = JSON.parse(s); if (v && typeof v === 'object') return fromValue(v, origin); } catch { /* JSONL 或纯文本 */ } evs.push(...parseLines(s, origin)); };
  if (data !== null && data !== undefined) { if (typeof data === 'string') fromText(data, 'upload'); else fromValue(data, 'upload'); }
  if (text) fromText(text, 'upload_text');
  return evs;
}
function normalize(ev, i) {
  const raw = redact(JSON.stringify(ev) ?? '').text.slice(0, DETAIL_MAX);
  const status = ev.status === 'bad' || ev.error || (Number(ev.status) >= 400) || ev.ok === false ? 'bad' : ev.status === 'warn' ? 'warn' : 'ok';
  const kind = String(ev.kind || ev.plane || ev.type || 'event'); const name = String(ev.name || ev.kind || ev.action || ev.type || `event-${i}`);
  const summary = redact(String(ev.summary || ev.finding || ev.message || ev.error || `${kind} ${name} ${status}`)).text.slice(0, 300);
  return { stepIndex: i, nodeId: String(ev.nodeId || ev.traceId || `step-${i}`), kind, name: redact(name).text.slice(0, 200), status, durMs: Number(ev.durMs) || 0, ts: ev.ts ?? null, origin: ev._origin, summary, rawDetail: raw };
}
function readLocal(dataDir, rootDir) {
  const evs = []; const sources = [];
  for (const f of LOCAL_FILES) { const t = readTail(path.join(dataDir ?? '', f)); if (t) { const e = parseLines(t, `disk:${f}`); evs.push(...e); sources.push({ file: f, events: e.length }); } }
  const bug = readTail(path.join(rootDir ?? '', 'BUGLOG.yaml')); if (bug) { const open = (bug.match(/status:\s*open/g) || []).length; evs.push({ kind: 'bug_engine', name: 'BUGLOG.yaml', status: open ? 'warn' : 'ok', summary: `BUGLOG 尾部 open 条目 ${open}`, _origin: 'disk:BUGLOG.yaml' }); sources.push({ file: 'BUGLOG.yaml', events: 1 }); }
  return { evs, sources };
}
function tensionOf(rootDir, collector) {
  try { const facts = scanRepoFacts(rootDir); const v = composeGlobalGoodView(facts, null); return { totalIssues: v.totalIssues, globalTensions: (v.globalTensions ?? []).slice(0, 10), zone: v.globalGoodViewZone ?? null }; } catch (e) { return { error: String(e?.message ?? e), globalTensions: [] }; }
}

export function analyzeUserDataAndProject({ rootDir, dataDir, uploadedData = null, uploadedText = '', readLocalProject = true, collector = null } = {}) {
  let events = ingestUpload(uploadedData, uploadedText); const sources = events.length ? [{ file: 'upload', events: events.length }] : [];
  if (readLocalProject) { const l = readLocal(dataDir, rootDir); events = events.concat(l.evs); sources.push(...l.sources); }
  const truncated = events.length > MAX_EVENTS; events = events.slice(-MAX_EVENTS);
  const steps = events.map(normalize);
  const errors = steps.filter((s) => s.status === 'bad').map((s) => ({ stepIndex: s.stepIndex, nodeId: s.nodeId, kind: s.kind, name: s.name, summary: s.summary, rawDetail: s.rawDetail }));
  const byName = new Map(); for (const s of steps) byName.set(`${s.kind}:${s.name}`, [...(byName.get(`${s.kind}:${s.name}`) ?? []), s]);
  const retries = [...byName.entries()].filter(([, a]) => a.length >= 3 && a.some((x) => x.status === 'bad')).map(([k, a]) => ({ key: k, count: a.length, nodes: a.slice(0, 5).map((x) => x.nodeId) }));
  const has = (re) => steps.filter((s) => re.test(`${s.kind} ${s.name}`));
  const health = collector?.getHealth?.() ?? null;
  const covered = health?.coveredKinds ?? [...new Set(steps.map((s) => s.kind).filter((k) => REQUIRED_NODE_KINDS.includes(k)))];
  const collectorCoverage = { requiredKinds: [...REQUIRED_NODE_KINDS], coveredKinds: covered, missingKinds: REQUIRED_NODE_KINDS.filter((k) => !covered.includes(k)), source: health ? 'live_collector' : 'inferred_from_events' };
  const tension = readLocalProject && rootDir ? tensionOf(rootDir, collector) : { globalTensions: [] };
  const blocked = has(/block|deny|reject|拦截/i); const passed = has(/allow|pass|放行/i);
  const whatHappened = { totalEvents: steps.length, truncated, sources, steps, errors, retries };
  const whatNewtypeDid = {
    l2Planning: has(/l2|plan/i).map((s) => s.summary).slice(0, 20), introspectionReroutes: has(/introspect|go_player|五心|reroute/i).map((s) => s.summary).slice(0, 20),
    goodViewZones: tension.zone, bubbleWallFlow: has(/flow|bubble|泡/i).map((s) => s.summary).slice(0, 20),
    interceptStats: { blocked: blocked.length, passed: passed.length }, collectorCoverage,
  };
  const rec = []; const add = (priority, title, evidenceNodes, why, concreteAction) => rec.push({ priority, title, evidenceNodes: evidenceNodes.slice(0, 8), why, concreteAction });
  const hot = Object.entries(errors.reduce((m, e) => ({ ...m, [e.kind]: (m[e.kind] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  if (hot.length) add(1, `错误热点：${hot[0][0]}`, errors.filter((e) => e.kind === hot[0][0]).map((e) => e.nodeId), `该类节点出错 ${hot[0][1]} 次，占全部错误 ${errors.length} 条`, `先读 rawDetail 原文定位 ${hot[0][0]} 的根因，补一条失败复现测试再修`);
  for (const r of retries.slice(0, 3)) add(1, `高频重试：${r.key}`, r.nodes, `同一节点出现 ${r.count} 次且含失败，疑似原地打转`, '用五心自省的 stubbornRepeatErrors 改道，换路径而不是重试');
  const slow = steps.filter((s) => s.durMs > SLOW_MS).sort((a, b) => b.durMs - a.durMs);
  if (slow.length) add(2, `慢节点（>${SLOW_MS}ms）：${slow[0].name}`, slow.map((s) => s.nodeId), `最慢 ${slow[0].durMs}ms，共 ${slow.length} 个节点超阈值`, '给慢节点加缓存或窗口读取，热路径不做全量同步 I/O');
  if (tension.globalTensions?.length) add(2, '跨视角张力未消', [], `全局好视图报出 ${tension.globalTensions.length} 条罗生门张力`, '按 /api/exoskeleton/global-view 的 globalTensions 逐条核对并收口');
  if (collectorCoverage.missingKinds.length) add(3, '收集器缺失节点', [], `${collectorCoverage.missingKinds.join(', ')} 还没有采集到事件`, `给缺失类别的真实入口接 collector.record/wrapNode：${collectorCoverage.missingKinds.join(', ')}`);
  if (!steps.length) add(3, '没有可复盘的数据', [], '上传内容为空且读盘没有读到任何事件', '检查 dataDir 路径或上传内容格式（JSON/JSONL/文本）');
  rec.sort((a, b) => a.priority - b.priority);
  const result = { ok: true, whatHappened, whatNewtypeDid, whereToOptimize: { slowNodes: slow.slice(0, 10).map((s) => ({ nodeId: s.nodeId, name: s.name, durMs: s.durMs })), tension, recommendations: rec } };
  if (dataDir) result.historyId = appendHistory(dataDir, { ts: new Date().toISOString(), totalEvents: steps.length, errorCount: errors.length, retryCount: retries.length, recommendationCount: rec.length, topRecommendations: rec.slice(0, 3).map((r) => r.title), sources });
  return result;
}

function appendHistory(dataDir, entry) {
  const file = path.join(dataDir, REPLAY_HISTORY_FILE);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    try { if (fs.statSync(file).size > HISTORY_MAX) fs.renameSync(file, `${file}.1`); } catch { /* 文件还不存在 */ }
    const id = `replay-${Date.now().toString(36)}`; fs.appendFileSync(file, JSON.stringify({ id, ...entry }) + '\n', 'utf8'); return id;
  } catch { return null; }
}
export function listReplayHistory(dataDir, { limit = 30 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 30, 1), 200);
  return parseLines(readTail(path.join(dataDir ?? '', REPLAY_HISTORY_FILE)), 'history').slice(-n).reverse().map(({ _origin, ...r }) => r);
}
