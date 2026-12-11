// cage-app/semantic_rank.mjs — 零依赖轻量同义词扩展 + BM25 语义打分（纯 Node.js ESM）
// 解决的真问题：经验里写「接口崩溃」，用户换一套说法问「服务挂了报错」——字面零重合，老的逐字匹配一条都召回不到。
// 铁律：① 不联网、不装任何 npm 包、不下载模型，纯内存词表 + BM25 公式；② 只把「同一个意思的几种说法」互相补齐，
//       绝不篡改、绝不删改原文；③ bm25Score 只返回与 docs 一一对应的分数数组，排序/截断/兜底全由调用方自己决定。

/** 面向工程排障 + AI 治理的高频同义词簇：同一簇内任意一种说法出现，就把这一簇的其它说法一起补进检索词 */
export const SYNONYM_CLUSTERS = Object.freeze([
  ['报错', '异常', '崩溃', '失败', '挂了', '挂掉', '宕机', '崩了', '错误', '500', '400', '502', '503', '504', 'error', 'exception', 'fail', 'crash', 'traceback'],
  ['滑跪', '道歉', '认错', '讨好', '敷衍', '服软', '谄媚', '拍马屁', '抱歉', '对不起', 'sycophant', 'apolog'],
  ['欠费', '余额', '额度', '配额', '402', '403', 'insufficient', 'quota', 'balance', '超限', '限流'],
  ['备份', '快照', '恢复', '还原', '脱敏', '回滚', 'snapshot', 'backup', 'restore', 'rollback'],
  ['口令', '密码', 'token', '鉴权', 'cookie', '密钥', '认证', '授权', 'auth', 'apikey', 'api_key', 'credential'],
  ['搜索', '查资料', '检索', '联网', '调研', '搜一下', 'search', 'google', 'web'],
  ['经验', '踩坑', '教训', '雷区', '避坑', '错题', '前车之鉴', 'lesson', 'experience', 'pitfall'],
  ['回路', '思路', '步骤', '流程', '做法', '套路', '路径', 'circuit', 'step', 'workflow', 'process', 'approach'],
  ['测试', '验证', '自测', '全绿', '跑通', '回归', '单测', 'test', 'verify', 'regression'],
  ['部署', '上线', '发布', '迁移', 'deploy', 'release', 'rollout', 'migrate'],
  ['路由', '上游', '改道', '换模型', 'upstream', 'route', 'provider'],
]);

/** 说法 -> 同簇全部说法（全部小写：匹配前一律把原文转小写） */
const FAMILY = new Map();
for (const cluster of SYNONYM_CLUSTERS) {
  for (const term of cluster) {
    const key = String(term).toLowerCase();
    if (!FAMILY.has(key)) FAMILY.set(key, new Set());
    for (const other of cluster) FAMILY.get(key).add(String(other).toLowerCase());
  }
}

const LATIN_RE = /[a-z0-9_]+/g;
const CJK_RUN_RE = /[\u4e00-\u9fa5]+/g;

/**
 * 把一段文本拆成检索词并做同义词扩展：拉丁词整词 + 中文二元组（「崩溃」正好两字，二元组就是它本身）
 * + 命中任一说法时把整簇同义说法补齐。返回去重后的数组，顺序稳定可复现。
 */
export function expandTokens(text) {
  const s = String(text ?? '').toLowerCase();
  const toks = new Set();
  for (const w of s.match(LATIN_RE) || []) if (w.length > 0) toks.add(w);
  for (const run of s.match(CJK_RUN_RE) || []) {
    if (run.length === 1) { toks.add(run); continue; }
    for (let i = 0; i < run.length - 1; i++) toks.add(run.slice(i, i + 2));
  }
  for (const [term, family] of FAMILY) if (s.includes(term)) for (const x of family) toks.add(x);
  return [...toks];
}

const K1 = 1.2; // BM25 词频饱和参数
const B = 0.75; // BM25 文档长度归一参数
/**
 * BM25 打分：query 与 docs 都用 expandTokens 拆词（含同义扩展），返回与 docs 一一对应的分数数组。
 * 一个字面都没重合的文档只要落在同一同义词簇里，也能拿到 > 0 的分数 —— 这就是「换一套说法也能召回」的来源。
 */
export function bm25Score(query, docs) {
  const list = Array.isArray(docs) ? docs.map((d) => String(d ?? '')) : [];
  if (!list.length) return [];
  const qToks = [...new Set(expandTokens(query))].filter(Boolean);
  if (!qToks.length) return list.map(() => 0);
  const docsToks = list.map((d) => expandTokens(d));
  const lens = docsToks.map((t) => t.length);
  const avgLen = lens.reduce((a, b) => a + b, 0) / lens.length || 1;
  const df = new Map();
  for (const toks of docsToks) for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
  const N = docsToks.length;
  const idf = (t) => { const d = df.get(t) || 0; return d > 0 ? Math.log(1 + (N - d + 0.5) / (d + 0.5)) : 0; };
  const weights = new Map(qToks.map((t) => [t, idf(t)]));
  return docsToks.map((toks, i) => {
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    let sum = 0;
    for (const [t, w] of weights) {
      const f = tf.get(t) || 0;
      if (!f || !w) continue;
      sum += w * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (lens[i] / avgLen))));
    }
    return Number(sum.toFixed(4));
  });
}

/** 同义词兜底召回的入线阈值：字面零重合时，BM25 分数过这条线才算「对得上」，绝不把不相干的条目录进来 */
export const SEMANTIC_MIN_SCORE = 0.25;

// ───────── 语言部件拆解（多维对照用）：把一句人话拆成 actions / targets / constraints / tokens 四个部件 + 逐子句角色 ─────────
const ACTION_RE = /备份|回滚|恢复|还原|写入|读取|删除|修复|修改|新增|添加|测试|验证|审计|检查|搜索|查找|部署|迁移|同步|压缩|扫描|拆分|合并|重构|排查|调用|拦截|校验|落盘|写|读|backup|rollback|restore|write|read|delete|fix|test|verify|audit|search|deploy|migrate|sync|scan/gi;
const CONSTRAINT_RE = /(?:不许|不准|不得|不能|不要|禁止|严禁|绝不|必须|只读|不可|别)[^，,。；;、与和并及\s]*/g;
const CLAUSE_SPLIT_RE = /[，,。；;、！!？?\n]+|\s+(?:and|then)\s+|与|和|并且|以及|然后|同时|及(?!时|其)/;
const FILLER_RE = /[的把对请要一下]/g;
/** 返回 { actions, targets, constraints, tokens, clauses:[{text, role: constraint|action|target}] }；空输入返回全空，不抛错。 */
export function decomposeLanguageParts(text) {
  const s = String(text ?? '').trim();
  const clauses = s.split(CLAUSE_SPLIT_RE).map((c) => c.trim()).filter(Boolean).map((c) => ({ text: c, role: (c.match(CONSTRAINT_RE) ? 'constraint' : c.match(ACTION_RE) ? 'action' : 'target') }));
  const actions = [...new Set((s.match(ACTION_RE) ?? []).map((a) => a.toLowerCase()))];
  const constraints = [...new Set(s.match(CONSTRAINT_RE) ?? [])];
  const targets = [...new Set(clauses.filter((c) => c.role !== 'constraint').map((c) => c.text.replace(ACTION_RE, ' ').replace(FILLER_RE, '').trim()).filter(Boolean))];
  return { actions, targets, constraints, tokens: expandTokens(s), clauses };
}
