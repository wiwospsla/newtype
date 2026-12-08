// tools/route_external_lib.mjs — 外部专家经验库懒加载路由寻路器（Don't Retrieve, Navigate: arXiv:2604.14572 / SkillRouter 2603.22455 / SKILLBROWSER 2610.23554）。
// 本体只存轻量索引清单（零数据膨胀）；按问题路由到 Top 2-3 个对口库，并只读渐进披露 Top 3 条精简卡片。零 npm 依赖，不吞错。
// CLI: node tools/route_external_lib.mjs "<问题>" [--repo <dir>] [--path <文件或目录>]...
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankForagedResults } from '../core/epistemic_refinery.mjs';

const LOCAL = '专家级项目复盘与共通经验合集.md';
const STOP = new Set(['怎么', '么办', '如何', '什么', '一个', '可以', '需要', '怎样', '为什']);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lib = (id, repo, tags, metaType, navHints, aliases = '') => Object.freeze({ id, repo, tags: Object.freeze(tags), metaType, navHints: Object.freeze(navHints), aliases });

/** 英文词 + 中文 2-gram（滤掉疑问套话），支持纯小白大白话 */
export function tokenize(s) {
  const src = String(s ?? '').trim().toLowerCase(); const out = new Set();
  for (const w of src.match(/[a-z0-9]{2,}/g) ?? []) out.add(w);
  for (const run of src.match(/[\u4e00-\u9fff]+/g) ?? []) for (let i = 0; i < run.length - 1; i += 1) { const g = run.slice(i, i + 2); if (!STOP.has(g)) out.add(g); }
  return out;
}

/** 只存轻量元数据：绝不把外部库数据塞进仓库，用时按 navHints 稀疏只读拉取 */
export const EXPERT_LIBRARY_MANIFEST = Object.freeze([
  lib('local_expert_postmortem', null, ['前端', '后端', '架构', '全栈', '调试', '测试', '并发', '权限'], 'ProbabilisticHeuristic', [LOCAL], '复盘 踩坑 经验 报错 页面 代码'),
  lib('owasp_cheatsheets', 'OWASP/CheatSheetSeries', ['安全', '鉴权', '权限', 'XSS', 'CSRF', 'SQL注入', 'JWT', 'API'], 'ValueNormative', ['cheatsheets/'], '被黑 漏洞 攻击 密码 登录 加密 防护 防御 越权 token'),
  lib('node_best_practices', 'goldbergyoni/nodebestpractices', ['Node', '后端', '异步', '错误处理', '日志', '性能', '测试'], 'ProbabilisticHeuristic', ['sections/'], 'javascript 接口 服务 异常 express 变慢'),
  lib('danluu_postmortems', 'danluu/post-mortems', ['故障', '宕机', '线上事故', '并发', '死锁', '缓存', '数据库'], 'NonlinearDynamic', ['README.md'], '崩了 挂了 事故 数据丢失 雪崩 超时 回滚 线上'),
  lib('system_design_primer', 'donnemartin/system-design-primer', ['架构', '高并发', '分布式', '缓存', '队列', '分库'], 'NonlinearDynamic', ['README.md', 'solutions/'], '扛不住 扩容 负载 设计 微服务 大流量 数据量'),
  lib('mathlib4_counterexamples', 'leanprover-community/mathlib4', ['数学', '形式化', 'Lean', '反例', '证明'], 'FormalProof', ['Counterexamples/'], '定理 引理 命题 公式 lean4'),
  lib('tldr_pages', 'tldr-pages/tldr', ['CLI', '命令行', 'Git', 'Docker', '运维', '脚本'], 'FormalProof', ['pages/common/', 'pages/linux/'], '命令 终端 linux shell bash 部署 撤销'),
  lib('awesome_anti_slop', 'dislop-ai/dislop', ['写作', '审美', '文风', '设计', '去AI味', '交互'], 'TacitEmbodied', ['README.md'], 'AI味 文案 排版 好看 界面 套话 空话 水文 文章'),
]);

/** 一键按需只读拉取命令：浅克隆 + 稀疏检出，不逼用户克隆全库 */
function fetchCmd(m) {
  if (!m.repo) return `read_file ${m.navHints[0]}（本地文件，直接只读）`;
  const dirs = m.navHints.filter((h) => h.endsWith('/'));
  const clone = `git clone --depth 1 --filter=blob:none --sparse https://github.com/${m.repo}.git`;
  return dirs.length ? `${clone} && git -C ${m.repo.split('/')[1]} sparse-checkout set ${dirs.join(' ')}` : `${clone}（根目录文件 ${m.navHints.join(' ')} 默认已含）`;
}

/** 整词命中标签 +3；英文词/中文 2-gram 与「标签+别名」重合 +1/个；返回 Top maxLibs + navHints + 拉取命令 */
export function routeExpertLibraries(query, { extraManifest = [], maxLibs = 3 } = {}) {
  const q = str(query).toLowerCase();
  if (!q) return { ok: false, error: 'EMPTY_QUERY' };
  const toks = tokenize(q); const rawExtra = Array.isArray(extraManifest) ? extraManifest : [];
  const extras = rawExtra.filter((m) => isRec(m) && str(m.id) && Array.isArray(m.tags) && m.tags.length);
  const all = [...EXPERT_LIBRARY_MANIFEST, ...extras.map((m) => lib(str(m.id), str(m.repo) || null, m.tags.map(String), str(m.metaType) || 'ProbabilisticHeuristic', Array.isArray(m.navHints) && m.navHints.length ? m.navHints.map(String) : ['README.md'], str(m.aliases)))];
  const scored = all.map((m) => {
    const pool = tokenize(`${m.tags.join(' ')} ${m.aliases}`); let score = 0;
    for (const tag of m.tags) if (/[^a-z0-9]/i.test(tag) ? q.includes(tag.toLowerCase()) : toks.has(tag.toLowerCase())) score += 3;
    for (const t of toks) if (pool.has(t)) score += 1;
    return { m, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const n = Number.isInteger(maxLibs) && maxLibs > 0 ? maxLibs : 3;
  const routed = scored.slice(0, n).map(({ m, score }) => ({ id: m.id, repo: m.repo, metaType: m.metaType, score, navHints: [...m.navHints], fetchCmd: fetchCmd(m) }));
  return { ok: true, routed, ignoredExtra: rawExtra.length - extras.length };
}

function collectFiles(p, out, depth = 0) {
  if (fs.statSync(p).isFile()) { if (/\.(md|txt)$/i.test(p)) out.push(p); return out; }
  if (depth > 6) return out;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) if (e.name !== 'node_modules' && e.name !== '.git') collectFiles(path.join(p, e.name), out, depth + 1);
  return out;
}

function sections(text, file) {
  const secs = []; let cur = { heading: path.basename(file), body: [] };
  for (const line of text.split(/\r?\n/)) {
    if (/^#{2,6}\s/.test(line)) { secs.push(cur); cur = { heading: line.replace(/^#+\s*/, '').trim(), body: [] }; } else cur.body.push(line);
  }
  secs.push(cur);
  return secs;
}

/** 渐进披露：先按「标题/文件名」定位章节（标题×3、文件名×2、正文×1），只抽 Top maxCards 张精简卡片 */
export function navigateLocalKnowledgeDir(rootDir, query, { maxCards = 3, maxCharsPerCard = 500 } = {}) {
  const root = str(rootDir); const qt = tokenize(query);
  if (!root || !qt.size) return { ok: false, error: 'INVALID_NAV_INPUT' };
  if (!fs.existsSync(root)) return { ok: false, error: 'ROOT_NOT_FOUND' };
  const nCards = Number.isInteger(maxCards) && maxCards > 0 ? maxCards : 3;
  const nChars = Number.isInteger(maxCharsPerCard) && maxCharsPerCard > 0 ? maxCharsPerCard : 500;
  const cards = [];
  for (const file of collectFiles(root, [])) {
    const nameTok = tokenize(path.basename(file, path.extname(file)));
    for (const s of sections(fs.readFileSync(file, 'utf8'), file)) {
      const ht = tokenize(s.heading); const bt = tokenize(s.body.join('\n')); let score = 0;
      for (const t of qt) score += (ht.has(t) ? 3 : 0) + (nameTok.has(t) ? 2 : 0) + (bt.has(t) ? 1 : 0);
      if (score > 0) cards.push({ sourceFile: file, heading: s.heading, excerpt: s.body.join(' ').replace(/\s+/g, ' ').trim().slice(0, nChars), score });
    }
  }
  cards.sort((a, b) => b.score - a.score || a.sourceFile.localeCompare(b.sourceFile) || a.heading.localeCompare(b.heading));
  return { ok: true, cards: cards.slice(0, nCards) };
}

/** 路由 → 导航本地知识 → rankForagedResults 重排防噪音（ai_generated 记 0 分剔除）→ 瘦简报 */
export function routeAndDistillForTask({ query, repoRoot = null, localKnowledgePaths = [] } = {}) {
  const routed = routeExpertLibraries(query);
  if (!routed.ok) return { ok: false, error: routed.error };
  const paths = (Array.isArray(localKnowledgePaths) ? localKnowledgePaths : []).map(str).filter(Boolean);
  if (str(repoRoot) && routed.routed.some((r) => r.id === 'local_expert_postmortem')) paths.push(path.join(repoRoot, LOCAL));
  const cards = [];
  for (const p of [...new Set(paths)].filter((x) => fs.existsSync(x))) {
    const nav = navigateLocalKnowledgeDir(p, query);
    if (!nav.ok) return { ok: false, error: nav.error };
    cards.push(...nav.cards);
  }
  const docs = cards.map((c, i) => ({ id: `card_${i}`, title: c.heading, text: c.excerpt, origin: c.origin ?? 'human_primary', url: c.sourceFile }));
  const ranked = rankForagedResults(docs, str(query)).ranked.filter((d) => !d.blockedSlop);
  const extractedCards = ranked.slice(0, 3).map((d) => cards[Number(d.id.slice(5))]);
  const lines = [`【对口专家库】${routed.routed.map((r) => `${r.id}(${r.metaType})`).join('、') || '无命中'}`];
  for (const r of routed.routed) lines.push(`- ${r.id}: ${r.fetchCmd}`);
  for (const c of extractedCards) lines.push(`【${path.basename(c.sourceFile)} · ${c.heading}】${c.excerpt}`);
  return { ok: true, routedLibraries: routed.routed, extractedCards, conciseBrief: lines.join('\n') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2); const get = (f) => a.flatMap((v, i) => (v === f && a[i + 1] ? [a[i + 1]] : []));
  const r = routeAndDistillForTask({ query: a.find((v, i) => !v.startsWith('--') && !String(a[i - 1] ?? '').startsWith('--')), repoRoot: get('--repo')[0] ?? null, localKnowledgePaths: get('--path') });
  process.stdout.write(r.ok ? `${r.conciseBrief}\n` : `ERROR ${r.error}\n`);
  process.exitCode = r.ok ? 0 : 1;
}
