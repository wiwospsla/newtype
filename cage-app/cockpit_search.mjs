// cage-app/cockpit_search.mjs — 综合搜索与智能分类（零外部依赖 · 只读 · 复用 core/safe_io.mjs）
// 聚合 experiences_data.json / scold_lessons.json / custom_rules.json（及可选原话），每条打 4 维标签：kind / scene / severity / lengthBucket。
import path from 'node:path';
import { readJsonOr } from '../core/safe_io.mjs';
import { classifyMemoryTier } from './dynamic_storage.mjs';

export const SCENES = ['工具执行', '测试验证', '架构红线', '文件读写', '路由协议', '界面交互', '其他'];
const SCENE_RULES = [
  ['架构红线', /红线|world_facade|本体|禁忌|绝对禁|不准改|不许改|架构|SWALLOWED_CATCH|零依赖/i],
  ['测试验证', /测试|test|断言|assert|验真|验收|GREEN|全绿|校验|回读/i],
  ['文件读写', /文件|读写|写入|落盘|目录|路径|\.json|\.mjs|编码|utf-?8|tar|解压|file|path/i],
  ['路由协议', /路由|协议|route|proxy|端口|端点|api\/|http|上游|upstream|模型|token|口令|csrf/i],
  ['界面交互', /界面|面板|按钮|页面|前端|\bUI\b|html|DOM|快捷键|交互|展示/i],
  ['工具执行', /工具|命令|执行|shell|powershell|bash|npm|node |调用|报错|exit|进程|tool/i],
];
const NOISE_SOURCE_RE = /^auto-harvest:/i;
const STACK_RE = /(^|\n)\s*at\s+\S+.*\(.*:\d+:\d+\)|\b(ENOENT|EACCES|EPERM|ECONNREFUSED|ERR_[A-Z_]+)\b.*(errno|syscall|code)|Traceback \(most recent call last\)|Uncaught\s+\w*Error|\w+Error:.*\n\s*at\s/i;
const HIGH_RE = /红线|致命|fatal|critical|绝对禁|绝不|严禁/i;
const MID_RE = /必须|不准|不许|禁止|失败|报错|踩坑|不对|重复|丢失|错误/i;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const oneLine = (s) => str(s).replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const t = oneLine(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const normKey = (s) => oneLine(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 80);
const lengthBucketOf = (n) => (n <= 60 ? 'short' : n <= 200 ? 'medium' : 'long');
const sceneOf = (t) => { for (const [name, re] of SCENE_RULES) if (re.test(t)) return name; return '其他'; };
const readArr = (dir, name) => { const a = readJsonOr(path.join(dir, name), [], 'cockpit_search'); return Array.isArray(a) ? a : []; };
const tsMs = (v) => { const n = Date.parse(str(v)); return Number.isFinite(n) ? n : 0; };
const isNoise = (it) => NOISE_SOURCE_RE.test(it.source) || STACK_RE.test(it.text);

function collect(dir, opts) {
  const out = [];
  readArr(dir, 'experiences_data.json').forEach((e, i) => {
    if (!e || typeof e !== 'object') return;
    const head = str(e.title || e.scene);
    const text = [head, e.trap && `坑：${str(e.trap)}`, e.howToSucceed && `解法：${str(e.howToSucceed)}`].filter(Boolean).join('｜');
    if (!text) return;
    out.push({ id: str(e.id || e.contentHash || `exp-${i}`), kind: 'experience', title: head, text, source: str(e.source), ts: str(e.createdAt || e.ts), hits: Math.max(0, Number(e.hits) || 0), base: Math.max(1, Number(e.repeatCount) || 1) });
  });
  readArr(dir, 'scold_lessons.json').forEach((l, i) => {
    if (!l || typeof l !== 'object') return;
    const text = str(l.userScold || l.text || l.lesson);
    if (!text) return;
    out.push({ id: str(l.id || `les-${i}`), kind: 'lesson', title: text, text, source: str(l.source), ts: str(l.ts), hits: Math.max(0, Number(l.hits) || 0), base: Math.max(1, Number(l.count || l.repeatCount) || 1) });
  });
  readArr(dir, 'custom_rules.json').forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const text = str(r.text || r.rule);
    if (!text) return;
    out.push({ id: str(r.id || `rule-${i}`), kind: 'rule', title: text, text, source: str(r.source), ts: str(r.ts), hits: Math.max(0, Number(r.hits) || 0), base: 1, pinned: !!r.pinned, enabled: r.enabled !== false });
  });
  if (Array.isArray(opts.quotes)) opts.quotes.forEach((q, i) => { const text = str(q); if (text.trim()) out.push({ id: `quote-${i}`, kind: 'lesson', title: text, text, source: 'quote', ts: '', hits: 0, base: 1 }); });
  return out;
}

function fold(items) {
  const map = new Map();
  for (const it of items) {
    const key = `${it.kind}|${normKey(it.title || it.text)}`;
    const cur = map.get(key);
    if (!cur) { map.set(key, { ...it, repeatCount: it.base }); continue; }
    cur.repeatCount += it.base; cur.hits += it.hits;
    if (tsMs(it.ts) > tsMs(cur.ts)) { cur.ts = it.ts; cur.id = it.id; cur.text = it.text; }
  }
  return [...map.values()];
}

function decorate(it) {
  const len = it.text.length;
  const probe = `${it.text} ${it.source}`;
  const severity = HIGH_RE.test(probe) || it.repeatCount >= 3 ? 'high' : (MID_RE.test(probe) || it.repeatCount >= 2 || it.hits >= 2 || it.pinned) ? 'medium' : 'low';
  return {
    id: it.id, kind: it.kind, scene: sceneOf(probe), severity, lengthBucket: lengthBucketOf(len), length: len,
    summary: clip(it.title || it.text, 80), text: it.text, repeatCount: it.repeatCount, hits: it.hits, ts: it.ts, source: it.source,
    noise: isNoise(it), memoryTier: classifyMemoryTier(it, Date.now()),
  };
}

const SEV_RANK = { high: 3, medium: 2, low: 1 };
const SORTS = {
  recent: (a, b) => tsMs(b.ts) - tsMs(a.ts),
  hits: (a, b) => (b.hits + b.repeatCount) - (a.hits + a.repeatCount) || tsMs(b.ts) - tsMs(a.ts),
  severity: (a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || tsMs(b.ts) - tsMs(a.ts),
  shortest: (a, b) => a.length - b.length || tsMs(b.ts) - tsMs(a.ts),
};
const count = (arr, f, keys) => { const o = Object.fromEntries(keys.map((k) => [k, 0])); for (const x of arr) o[f(x)] += 1; return o; };
const flag = (v, dflt) => (v === undefined || v === null || v === '' ? dflt : !/^(false|0|no|off)$/i.test(String(v)));

/** 综合搜索 + 4 维分类。facets 统计「去噪 + 关键词」之后、维度筛选之前的条数，方便前端胶囊实时计数。 */
export function searchAndClassify(dataDir, opts = {}) {
  const o = opts || {};
  const cleanOnly = flag(o.cleanOnly, true);
  const all = fold(collect(String(dataDir || ''), o)).map(decorate);
  const base = cleanOnly ? all.filter((x) => !x.noise) : all;
  const terms = oneLine(o.q).toLowerCase().split(' ').filter(Boolean);
  const hit = terms.length ? base.filter((x) => { const hay = `${x.text} ${x.scene} ${x.source}`.toLowerCase(); return terms.every((t) => hay.includes(t)); }) : base;
  const facets = {
    kind: count(hit, (x) => x.kind, ['experience', 'lesson', 'rule']),
    scene: count(hit, (x) => x.scene, SCENES),
    severity: count(hit, (x) => x.severity, ['high', 'medium', 'low']),
    lengthBucket: count(hit, (x) => x.lengthBucket, ['short', 'medium', 'long']),
  };
  const want = (k) => str(o[k]).trim();
  const filtered = hit.filter((x) => (!want('kind') || x.kind === want('kind')) && (!want('scene') || x.scene === want('scene')) && (!want('severity') || x.severity === want('severity')) && (!want('lengthBucket') || x.lengthBucket === want('lengthBucket')));
  const sort = SORTS[o.sort] ? o.sort : 'recent';
  filtered.sort(SORTS[sort]);
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(o.pageSize)) || 20));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(o.page)) || 1));
  return { ok: true, total: base.length, matched: filtered.length, page, pageSize, pages, sort, cleanOnly, facets, items: filtered.slice((page - 1) * pageSize, page * pageSize) };
}
