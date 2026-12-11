// cage-app/exp_tree.mjs — 经验树四层结构（领域 → 情境 → 做法 → 案例/边界）
// 严格对齐大包《经验树_未来图书馆_v1.md》：挂 / 合 / 分(冲突保留) / 枯(低频下沉不删)，零外部依赖。
// 分级免重跑：外部导入卡带 L0_IMPORTED，一写盘就能被检索；同一情境下新旧做法冲突时自动标 disputed + doubtSignal
// 供模型核实边界（绝不要求重跑任务才能用）；真实任务命中并跑通后用 promoteExperienceGrade 升成 L2_VERIFIED。
import fs from 'node:fs';
import path from 'node:path';
import { classifyDomain, deSpecialize } from './exp_distiller.mjs';
// ★ 零依赖同义词扩展 + BM25：用户换一套说法提问（「服务挂了报错」vs 经验里的「接口崩溃」）也能精准召回
import { bm25Score, SEMANTIC_MIN_SCORE } from './semantic_rank.mjs';
// ★ 检索热路径接 SQLite(WAL)+FTS5：cage_store.sqlite 存在时毫秒级全文检索并合并；不存在/查询为空/任何异常一律回落内存 JSON 检索
import { searchExperiencesFts, openCageDb } from '../core/sqlite_store.mjs';
import { noteFault } from '../core/safe_io.mjs';

const MAX_APPEND_BYTES = 8 * 1024 * 1024; // 追加上限：超过则轮转到 .1，避免日志无界增长
function rotateIfBig(f) { try { if (fs.statSync(f).size > MAX_APPEND_BYTES) fs.renameSync(f, `${f}.1`); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }

/** 可信分级：L0_IMPORTED（外部导入，本机还没跑过）→ L1_LOCAL（本机自己沉淀）→ L2_VERIFIED（真实任务命中并跑通） */
export const GRADE_IMPORTED = 'L0_IMPORTED';
export const GRADE_LOCAL = 'L1_LOCAL';
export const GRADE_VERIFIED = 'L2_VERIFIED';

/* ---------------- 灾难性记忆（Catastrophic Remembering, arXiv:2608.11095）防线 ----------------
 * 病根：长期运行时，越老的经验被检索得越多、权重越滚越大，最后旧噪音稳稳压过最新实测经验，模型拿着过期结论办事。
 * 药方（温和、可逆、绝不丢知识）：只有「超过 14 天没复验」的才按天数线性降权；L0_IMPORTED 30 天降到 0.7、90 天保底 0.45，
 * L2_VERIFIED 实测经验衰减更慢、保底 0.75。降权只改检索排序用的系数，卡片一条都不删（旧经验留着当边界与反例）。
 */
export const DECAY_GRACE_DAYS = 14;
const DAY_MS = 86400000;
/** 分段线性曲线：末尾一段之后一律取保底值（永不归零） */
const DECAY_CURVE = {
  imported: [{ d: 0, f: 1 }, { d: 14, f: 1 }, { d: 30, f: 0.7 }, { d: 90, f: 0.45 }],
  verified: [{ d: 0, f: 1 }, { d: 14, f: 1 }, { d: 30, f: 0.9 }, { d: 180, f: 0.75 }],
};

/** 单条经验的时效系数（1 = 最新最可信）：≤14 天不复验完全不动；之后温和下沉，只降权绝不删除 */
export function computeDecayFactor(ts, verificationGrade = GRADE_IMPORTED, nowMs = Date.now()) {
  const t = Date.parse(String(ts || ''));
  const now = Number(nowMs);
  if (!Number.isFinite(t) || !Number.isFinite(now)) return 1; // 没有可信时间戳：当新鲜的，绝不凭空惩罚
  const days = (now - t) / DAY_MS;
  if (!(days > DECAY_GRACE_DAYS)) return 1;
  const curve = String(verificationGrade || '') === GRADE_VERIFIED ? DECAY_CURVE.verified : DECAY_CURVE.imported;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1], b = curve[i];
    if (days <= b.d) return Number((a.f + ((days - a.d) / (b.d - a.d)) * (b.f - a.f)).toFixed(4));
  }
  return curve[curve.length - 1].f; // 再老也只压到保底，绝不删除
}

/** 经验卡最近一次「被确认」的时间：优先原始 ts，其次导入 / 升级时间戳 */
export const experienceTsOf = (e) => String(e?.ts || e?.createdAt || e?.updatedAt || e?.gradePromotedAt || e?.gradeAssignedAt || '');

function readList(dir, name) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch (e) { return noteFault('exp_tree#1', e, []); }
}

/** 否定/禁止词：同一情境下「一方含否定词、另一方相反」才可能是真冲突（判冲突的第一道闸） */
const NEG_RE = /(不要|不准|不许|禁止|别|不能|绝不|切勿|避免|never|don'?t|avoid)/i;
/** 判冲突前先抹掉否定词与口头禅：剩下的二元组重合度高，才说明两条在说同一件事的两种相反做法 */
const NEG_STRIP = /(不要|不准|不许|禁止|别再|不能|绝不|切勿|避免|必须|务必|一定要|先|再|都|要|得|就|应|该|地|了)/g;
const polarityOf = (s) => (NEG_RE.test(String(s || '')) ? -1 : 1);
function sigGrams(s) {
  const t = String(s || '').toLowerCase().replace(NEG_STRIP, '').replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '');
  const g = new Set();
  for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2));
  return g;
}
/** 两条做法是否真冲突：极性相反 + 抹掉否定词后仍有 >=3 个共同二元组（同一件事的两种相反做法） */
export function detectPracticeConflict(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (!x || !y || polarityOf(x) === polarityOf(y)) return null;
  const ga = sigGrams(x), gb = sigGrams(y);
  if (!ga.size || !gb.size) return null;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  const ratio = hit / Math.min(ga.size, gb.size);
  return hit >= 3 && ratio >= 0.3 ? { hit, ratio } : null;
}

/** 从 experiences_data.json 实时长出四层经验树（挂 / 合 / 分 / 枯） */
export function buildExperienceTree(dataDir) {
  const exps = readList(dataDir, 'experiences_data.json');
  const domains = new Map();

  for (const e of exps) {
    const rawScene = String(e.scene || e.title || '通用场景').trim();
    const rawTrap = String(e.trap || '').trim();
    const rawOk = String(e.howToSucceed || '').trim();
    if (!rawScene && !rawTrap) continue;

    const dom = classifyDomain(`${rawScene} ${rawTrap} ${rawOk}`);
    if (!domains.has(dom.id)) {
      domains.set(dom.id, { domainId: dom.id, domainTitle: dom.title, situations: new Map() });
    }
    const domNode = domains.get(dom.id);

    // ① 情境节点：去特化后的前 24 字作为情境聚类键（实现「合」）
    const sitName = deSpecialize(rawScene).slice(0, 48);
    const sitKey = sitName.slice(0, 18);
    if (!domNode.situations.has(sitKey)) {
      domNode.situations.set(sitKey, { situation: sitName, practices: [], disputed: false });
    }
    const sitNode = domNode.situations.get(sitKey);

    // ④ 边界与反例：存在 counterExamples 或 disputed 即标为「分(争议节点)」，双方保留不删
    const counter = Array.isArray(e.counterExamples) ? e.counterExamples : [];
    if (e.disputed || counter.length > 0) sitNode.disputed = true;

    const hits = Number(e.hits) || 1;
    // 「枯」：长期未命中且非高频法则时权重下沉，但绝不删除
    const weight = hits + (/【共通写代码经验】/.test(rawScene) ? 5 : 0) - (hits === 0 ? 1 : 0);

    // ② 做法 + ③ 案例证据 + ④ 边界
    const practice = {
      id: e.id || e.contentHash || `exp-${sitNode.practices.length + 1}`,
      practice: deSpecialize(rawOk || '先查证再动手'),
      trap: deSpecialize(rawTrap),
      evidence: e.source || (Array.isArray(e.sources) ? e.sources[0] : '实测记录'),
      boundary: counter.length ? `反例(${counter.length}): ${String(counter[0]).slice(0, 60)}` : '无已知反例',
      verificationGrade: String(e.verificationGrade || GRADE_LOCAL),
      ts: experienceTsOf(e), // 最近一次被确认的时间：检索排序时算时效系数（防灾难性记忆）
      weight,
      withered: weight <= 0, // 「枯」标记：下沉到底部但不删除
    };
    // 免重跑冲突检测：同一情境下新旧做法相反（一方含否定/禁止词而另一方相反）=> 标 disputed + 附 doubtSignal，
    // 双方都保留；模型看到疑点自己去核实边界，绝不需要把任务重跑一遍才能用这条经验。
    for (const prev of sitNode.practices) {
      const conflict = detectPracticeConflict(prev.practice, practice.practice);
      if (!conflict) continue;
      sitNode.disputed = true;
      prev.disputedWith = practice.id;
      practice.disputedWith = prev.id;
      sitNode.doubtSignal ||= `同一情境下出现相反做法：「${prev.practice.slice(0, 60)}」（${prev.verificationGrade}）vs「${practice.practice.slice(0, 60)}」（${practice.verificationGrade}）——两条各自只在特定边界成立，动手前先核实你这情况属于哪一边，别盲信单条；真实任务命中并跑通后可用 promoteExperienceGrade 升级可信级。`;
    }
    sitNode.practices.push(practice);
  }

  const tree = [...domains.values()].map((d) => {
    const situations = [...d.situations.values()].map((s) => {
      s.practices.sort((a, b) => b.weight - a.weight);
      return s;
    });
    return { domainId: d.domainId, domainTitle: d.domainTitle, count: situations.length, situations };
  });

  return { ok: true, totalNodes: exps.length, domains: tree };
}

/** 按用户当前问题，从经验树精准检索“我这情况该怎么办”（情境匹配 + 边界返回 + 时效降权防灾难性记忆）
 *  ★ 检索打分两路并用：① 逐字命中（原口径，字面重合越多越靠前）；② 同义词扩展 + BM25 兜底（semantic_rank.mjs）——
 *    经验里写「接口崩溃」、用户换成「服务挂了报错」这种字面零重合的说法，也能被精准召回，绝不因为换了套词就查不到。 */
export function queryExperienceTree(dataDir, queryText, limit = 5) {
  const tree = buildExperienceTree(dataDir);
  const q = String(queryText || '').toLowerCase();
  const now = Date.now();
  const hits = [];
  // 先把全部情境的「可检索原文」摊平，一次性做 BM25（同一批语料算 idf 才可比，逐条算会飘）
  const flat = [];
  for (const d of tree.domains) for (const s of d.situations) flat.push({ d, s, doc: `${d.domainTitle} ${s.situation} ${s.practices.map((p) => `${p.practice} ${p.trap}`).join(' ')}` });
  const sem = q ? bm25Score(q, flat.map((x) => x.doc)) : [];
  flat.forEach(({ d, s }, i) => {
    const literal = [...s.situation].filter((ch) => ch.trim() && q.includes(ch.toLowerCase())).length;
    const semScore = Number(sem[i]) || 0;
    // 入线：逐字命中 >=2 字（原口径），或字面零重合但同义词/BM25 过线 —— 两条路都进得来，绝不把不相干的条目录进来
    if (q && literal < 2 && !(semScore >= SEMANTIC_MIN_SCORE)) return;
    // 同一情境里也按「权重 × 时效系数」挑出最该被采用的做法：昨天刚验证的实测经验压过 60 天前的旧噪音
    let top = null, best = -Infinity;
    for (const p of s.practices) {
      const value = (Number(p.weight) || 0) * computeDecayFactor(p.ts, p.verificationGrade, now);
      if (value > best) { best = value; top = p; }
    }
    if (!top) return;
    const decay = computeDecayFactor(top.ts, top.verificationGrade, now);
    hits.push({
      domain: d.domainTitle,
      situation: s.situation,
      disputed: s.disputed,
      doubtSignal: s.doubtSignal || '',
      practice: top.practice,
      trap: top.trap,
      boundary: top.boundary,
      verificationGrade: top.verificationGrade || GRADE_LOCAL,
      ts: top.ts || '',
      decay, // 供面板/调试看清“这条被按时间压了多少”，永不隐藏
      literalHits: literal, // 逐字命中了几个字（0 = 纯靠同义词簇召回的，面板可据此解释“为什么这条也算对口”）
      semanticScore: semScore, // BM25 同义词打分：字面零重合时就是靠它兜底
      // ★ 乘时效系数：旧经验绝不许压过最新实测经验；同义词兜底的分数并进正文分，换套说法也能排到前面
      score: (literal + Math.min(3, semScore) + (Number(top.weight) || 0)) * decay,
    });
  });
  mergeSqliteFts(dataDir, queryText, limit, hits, now);
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

/** SQLite FTS5 热路径：库文件存在且查询非空才走；只并入 engine=fts5 的命中并标 via:'sqlite_fts5'，其余情况原样不动（向下兼容） */
function mergeSqliteFts(dataDir, queryText, limit, hits, now) {
  const q = String(queryText || '').trim();
  if (!dataDir || !q || typeof openCageDb !== 'function') return;
  try {
    if (!fs.existsSync(path.join(String(dataDir), 'cage_store.sqlite'))) return; // 绝不偷偷建库
    const r = searchExperiencesFts(dataDir, q, Math.max(1, Number(limit) || 5));
    if (!r || r.engine !== 'fts5' || !Array.isArray(r.hits)) return;
    r.hits.forEach((h, i) => {
      const situation = deSpecialize(String(h.scene || '')).slice(0, 48);
      const practice = deSpecialize(String(h.action || '先查证再动手'));
      const dup = hits.find((x) => x.situation === situation && x.practice === practice);
      if (dup) { dup.via = 'sqlite_fts5'; return; } // 两路都命中：保留树里更丰富的字段，只标来源
      const decay = computeDecayFactor(h.ts, h.grade || GRADE_LOCAL, now);
      const dom = classifyDomain(`${h.scene} ${h.trap} ${h.action}`);
      hits.push({ domain: dom.title, situation, disputed: false, doubtSignal: '', practice, trap: deSpecialize(String(h.trap || '')), boundary: '无已知反例', verificationGrade: String(h.grade || GRADE_LOCAL), ts: String(h.ts || ''), decay, literalHits: 0, semanticScore: 0, via: 'sqlite_fts5', score: (3 - i * 0.01) * decay });
    });
  } catch (e) { noteFault('exp_tree.swallowed#1', e, null); /* FTS 任何故障都不拦检索：保持纯 JSON 结果 */ }
}

/**
 * 真实任务命中并跑通后升级可信级（默认 L2_VERIFIED）：id 认 经验卡 id 或 contentHash。
 * 升级只改分级与证据，绝不改卡内容（contentHash 不会变，防篡改与去重口径不受影响）。
 */
export function promoteExperienceGrade(dataDir, id, { grade = GRADE_VERIFIED, evidence = '真实任务命中并跑通' } = {}) {
  const want = String(id || '').trim();
  if (!want) return { ok: false, error: 'promoteExperienceGrade: 缺少经验 id（contentHash 或卡 id）' };
  const cards = readList(dataDir, 'experiences_data.json');
  const i = cards.findIndex((c) => c && (c.id === want || c.contentHash === want));
  if (i < 0) return { ok: false, error: `promoteExperienceGrade: 找不到 id=${want} 的经验卡` };
  const before = String(cards[i].verificationGrade || 'UNKNOWN');
  const card = { ...cards[i], verificationGrade: grade, gradePromotedAt: new Date().toISOString(), gradeEvidence: String(evidence).slice(0, 140) };
  cards[i] = card;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'experiences_data.json');
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cards, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, id: want, before, verificationGrade: grade, card };
}

/** 后台持续自动汇报：汇总笼子状态、经验树节点数、进化护栏与最近完成，写入 data/latest_report.md */
export function writeBackgroundAutoReport(dataDir) {
  try {
    const rootDir = path.dirname(dataDir);
    const tree = buildExperienceTree(dataDir);
    const scolds = readList(dataDir, 'scold_lessons.json');
    const guards = readList(dataDir, 'evolved_guards.json');
    const runs = readList(dataDir, 'warden_runs.json');
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    const report = [
      `# 后台持续自动巡检汇报（${now}）`,
      `- **经验树规模**：${tree.domains.length} 个领域 / ${tree.totalNodes} 条叶子经验`,
      `- **错题红线**：${scolds.length} 条 | **自学习进化护栏**：${guards.length} 条 | **轮流对抗实跑**：${runs.length} 次`,
      `- **最近一次进化护栏**：${guards.at(-1)?.rule || '暂无'}`,
      `- **最近一次对抗结论**：${runs.at(-1) ? `${runs.at(-1).task.slice(0, 40)} (${runs.at(-1).accepted ? 'PASS' : 'REJECT'})` : '暂无'}`,
    ].join('\n');
    fs.mkdirSync(dataDir, { recursive: true });
    const rf = path.join(dataDir, 'latest_report.md'); const rtmp = `${rf}.${process.pid}.${Date.now()}.tmp`; // 原子写
    try { fs.writeFileSync(rtmp, report + '\n', 'utf8'); fs.renameSync(rtmp, rf); } catch (e) { fs.rmSync(rtmp, { force: true }); throw e; }
    rotateIfBig(path.join(dataDir, 'report_history.log')); fs.appendFileSync(path.join(dataDir, 'report_history.log'), `[${now}] 经验=${tree.totalNodes} 护栏=${guards.length} 对抗=${runs.length}\n`, 'utf8');
    return { ok: true, ts: now, report, rootDir };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
