// core/truth_grounding_gate.mjs — 真实性接地门：AI 方案里的"事实声明"必须对得上可信宿主给的世界快照（纯函数、零依赖、零相对 import、永不抛错）
// extractClaimsFromText：从方案文本抽 file/route/npm/capability 声明，并区分 fact（说已有）与 proposal（说要新增，零误杀）；route 保留 HTTP 方法
// 边界契约：extractClaimsFromText 为零依赖启发式抽取器；含完成态标记与动作默认 Fail-Closed 判 fact，仅明确未来/待办修饰目标动作才判 proposal；结构化 verifyClaims 以显式 stance 为准
// verifyClaims：三态裁决 PASS / CONTRADICTED（与世界快照或红线矛盾）/ ABSTAIN_NEED_REAL_PROBE（外部能力无有效宿主回执，或没有任何可核对声明）
const PROPOSAL_ZH = '新增|新建|创建|生成|落地|计划|建议|未来|(?<![模虚比])拟|打算|准备(?!阶段|工作|步骤|环境|材料|条件|时间|期)|将要|将实现|待建|模板|需要新建|待引入|将引入|拟引入';
const PROPOSAL_RE = new RegExp(`${PROPOSAL_ZH}|\\b(?:will|plan to|propose|should add|to add|going to)\\b`, 'i');
const NPM_KNOWN = [
  'zod', 'express', 'axios', 'lodash', 'prisma', 'react', 'vue', 'typescript', 'jest', 'mocha', 'webpack', 'moment', 'dayjs', 'fastify',
  'koa', 'mongoose', 'sequelize', 'vite', 'rxjs', 'yup', 'joi', 'chalk', 'commander', 'yargs', 'ws', 'socket.io', 'redux', 'next',
  'tailwindcss', 'eslint', 'prettier', 'vitest',
];
const TREE_RE = /^\s*(?:[│|]\s*)*[├└┣┗]\s*[─━-]*|^\s{2,}[\w@\-./\\]+\.(?:mjs|json|html|css|md|txt)\s*$/;
const SOFTWARE = [
  'VRoid', 'Blender', 'Cursor', 'Codex', 'Claude Code', 'Photoshop', 'Unity', 'Unreal', 'VSCode',
  'VS Code', 'Figma', 'Docker', 'Excel', 'Word',
];
const ABILITY_RE = /已具备|已支持|已接入|已修改|已完成|已实现|已能|已经|支持|能够|可以|能直接|修改了|改了|参数|调用了|操控|控制/;
const DEFAULT_EXT = ['.mjs', '.json', '.html', '.css', '.md', '.txt', '.cmd', '.yaml'];
const KINDS = new Set(['file', 'route', 'npm', 'capability']);
const M = '[Gg][Ee][Tt]|[Pp][Oo][Ss][Tt]|[Pp][Uu][Tt]|[Dd][Ee][Ll][Ee][Tt][Ee]|[Pp][Aa][Tt][Cc][Hh]';
const ROUTE_RE = new RegExp(`(?:\\b(?:${M})\\s+)?\\/api\\/[\\w\\-./:{}]*[\\w}]`, 'g');
const FACT_ZH = '已|有|现存|目前|存在|支持|实现|修改|调用|引入|使用';
const FACT_EN = 'exists|already|implemented';
const FACT_RE = new RegExp(`${FACT_ZH}|${FACT_EN}`, 'i');
const METHOD_RE = /^(GET|POST|PUT|DELETE|PATCH)\s+/i;
const PREP_PLAN_RE = /(?:按照|按|依照|依据|依|照|根据)[^。；;！!？?，,]*?(?:计划|建议|方案|约定)/g;
const COMPLETED_FACT_RE = /(?:已经|已)[^。；;！!？?，,]*?(?:存在|实现|创建|新增|新建|生成|落地|完成|具备|支持|接入|修改|引入)/;
const FUTURE_ZH = '计划|建议|未来|(?<![模虚比])拟|打算|准备(?!阶段|工作|步骤|环境|材料|条件|时间|期)|将要|将实现|待建|需要新建|待引入|将引入';
const FUTURE_MODAL_RE = new RegExp(`${FUTURE_ZH}|\\b(?:will|plan to|propose|should add|to add|going to)\\b`, 'i');
const CLAUSE_HEAD = `${FUTURE_ZH}|${FACT_ZH}|将|决定|明天|明日|后续|下一步|下周|即将`;
const CLAUSE_RE = new RegExp(`，|,\\s*|(?=(?:并且|并|但是|但|不过|而且|而|同时)\\s*(?:明确|正式|初步|暂定)?\\s*(?:${CLAUSE_HEAD}))`);
// 「已/已经」紧接未来意图动词才是"已计划但未做"；「已在准备…/已实现计划中…/已采纳建议…」不命中
const PLANNED_HEAD = '计划(?!书|表|单|期|阶段|中)|打算|准备(?!完毕|好|妥|就绪|阶段|工作|步骤|过程|环节|环境|材料|条件|时间|期)|建议|(?<![模虚比])拟(?!定)';
const PLANNED_ONLY_RE = new RegExp(`(?:已经|已)\\s*(?:明确)?(?:${PLANNED_HEAD})`);
const FUT_T = '明天|明日|后续|下一步|下周|将来|待会|即将';
const EXPLICIT_FUTURE_RE = new RegExp(`(?:${FUT_T}|(?:计划|决定)[^。；;！!？?，,]{0,6}?(?:明天|后续|下一步|将))` +
  '\\s*(?:再|去|开始)?(?:新增|新建|创建|生成|落地|实现|引入|接入|修改)');
const toSet = (v) => new Set(v instanceof Set ? [...v] : Array.isArray(v) ? v : []);
const normPath = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^(?:(?:\.\/)|\/)+/, '').trim();
/** 路由规范化：显式方法统一大写并保留；去 query/fragment/尾部标点/尾斜杠；路径大小写与 {id} 闭括号保持。 */
const normRoute = (r) => {
  const s = String(r ?? '').trim(); const m = METHOD_RE.exec(s);
  const path = s.slice(m ? m[0].length : 0).replace(/[?#].*$/, '').replace(/[.,;:)\]'"`]+$/, '').replace(/(.)\/+$/, '$1').trim();
  return m ? `${m[1].toUpperCase()} ${path}` : path;
};
const routePath = (n) => n.replace(METHOD_RE, '');
const extOf = (p) => { const m = /\.[A-Za-z0-9]+$/.exec(String(p)); return m ? m[0].toLowerCase() : ''; };
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

export function extractClaimsFromText(text = '') {
  const out = []; const seen = new Set();
  try {
    const push = (kind, value, stance, raw) => {
      const k = `${kind}|${value}|${stance}`;
      if (!value || seen.has(k)) return;
      seen.add(k); out.push({ kind, value, stance, raw: String(raw).trim().slice(0, 200) });
    };
    let prevProp = false;
    for (const line of String(text ?? '').split(/\r?\n/)) for (const sentence of line.split(/[。；;！!？?]+/)) {
     for (const [ci, clause] of sentence.split(CLAUSE_RE).entries()) {
      const s = clause.trim(); if (!s) continue;
      const sNoPrep = s.replace(PREP_PLAN_RE, '');
      const own = PLANNED_ONLY_RE.test(s) || EXPLICIT_FUTURE_RE.test(s) ? true : COMPLETED_FACT_RE.test(s) ? false
        : FUTURE_MODAL_RE.test(sNoPrep) || PROPOSAL_RE.test(sNoPrep) || (TREE_RE.test(line) && !FACT_RE.test(s));
      const inherit = ci > 0 && prevProp && !FACT_RE.test(s);
      const stance = own || inherit ? 'proposal' : 'fact'; prevProp = stance === 'proposal';
      for (const r of s.match(ROUTE_RE) ?? []) push('route', normRoute(r), stance, s);
      const rest = s.replace(ROUTE_RE, ' ');
      for (const f of rest.match(/[\w@\-./\\]+\.(?:mjs|tsx?|json)\b/g) ?? []) push('file', normPath(f), stance, s);
      for (const n of NPM_KNOWN) {
        const re = new RegExp(`(?:^|[\\s\`'"(])${n.replace('.', '\\.')}(?=$|[\\s\`'"),，、：:])`);
        if (re.test(rest)) push('npm', n, stance, s);
      }
      const three = /\bthree(?:\.js)?\b/.test(rest) && /[`'"]three|npm (?:i|install)[^\n]*three|three\.js/.test(rest);
      if (three) push('npm', 'three', stance, s);
      for (const m of rest.matchAll(/(?:from\s+|require\()\s*['"]([^'"./][^'"]*)['"]/g)) {
        const pkg = m[1].startsWith('@') ? m[1].split('/').slice(0, 2).join('/') : m[1].split('/')[0];
        if (!pkg.startsWith('node:')) push('npm', pkg, stance, s);
      }
      for (const m of rest.matchAll(/npm\s+(?:i|install|add)\s+([@\w][\w@\-./]*)/g)) push('npm', m[1], stance, s);
      if (ABILITY_RE.test(s)) for (const sw of SOFTWARE) if (s.includes(sw)) push('capability', sw, stance, s);
     }
    }
  } catch { /* 永不抛错：抽取失败返回已抽到的部分 */ }
  return out;
}

/** 回执是否能为某个能力声明作证：返回 null（可作证）或失败原因。 */
function judgeReceipt(r, world) {
  if (r.verifiedByHost !== true) return 'RECEIPT_NOT_HOST_VERIFIED';
  if (r.result !== 'ok') return 'RECEIPT_RESULT_NOT_OK';
  if (world.taskId === undefined || world.taskId === null || r.taskId !== world.taskId) return 'RECEIPT_CROSS_TASK';
  const age = Number(world.nowMs) - Number(r.observedAt); const max = Number(r.maxAgeMs);
  if (!Number.isFinite(age) || !Number.isFinite(max) || age < 0 || age > max) return 'RECEIPT_EXPIRED_OR_UNDATED';
  if (!r.digest) return 'RECEIPT_NO_DIGEST';
  return null;
}

export function verifyClaims(claims = [], world = {}, policy = {}) {
  const violations = []; const missingEvidence = []; const requiredProbes = []; let checkedCount = 0;
  try {
    const w = isObj(world) ? world : {}; const p = isObj(policy) ? policy : {};
    const files = [...toSet(w.files)].map(normPath); const fileSet = new Set(files);
    const routeKeys = new Set(); const routePaths = new Set(); const deps = toSet(w.allowedDeps);
    for (const x of [...toSet(w.routes)].map(normRoute)) { routePaths.add(routePath(x)); if (METHOD_RE.test(x)) routeKeys.add(x); }
    const extList = Array.isArray(w.allowedExt) && w.allowedExt.length ? w.allowedExt : DEFAULT_EXT;
    const allowedExt = new Set(extList.map((e) => String(e).toLowerCase()));
    const receipts = Array.isArray(w.toolReceipts) ? w.toolReceipts.filter(isObj) : [];
    const bad = (code, c, detail) => violations.push({ code, kind: c.kind, value: c.value, stance: c.stance, detail });
    for (const c of Array.isArray(claims) ? claims : []) {
      if (!isObj(c) || !KINDS.has(c.kind) || typeof c.value !== 'string' || !c.value.trim()) continue;
      const stance = c.stance === 'proposal' ? 'proposal' : 'fact'; const claim = { ...c, stance }; const v = c.value;
      if (c.kind === 'npm') {
        checkedCount += 1;
        if (v.startsWith('node:') || deps.has(v)) continue;
        if (p.zeroExternalDeps !== false && !(p.allowDependencyProposal === true && stance === 'proposal')) {
          bad('FORBIDDEN_EXTERNAL_DEP', claim, `零外部依赖红线：${v} 不在 allowedDeps`);
        }
      } else if (c.kind === 'file') {
        const f = normPath(v); const ext = extOf(f);
        if (!f) continue;
        checkedCount += 1;
        if ((ext === '.ts' || ext === '.tsx') && p.forbidTypeScript !== false) {
          bad('FORBIDDEN_TS_EXTENSION', claim, `纯 .mjs 仓不允许 ${ext}：${f}`); continue;
        }
        const found = fileSet.has(f) || files.some((x) => x.endsWith(`/${f}`));
        if (stance === 'fact') { if (!found) bad('FILE_NOT_FOUND', claim, `世界快照里没有文件 ${f}`); }
        else if (ext && !allowedExt.has(ext)) bad('DISALLOWED_EXTENSION', claim, `提案文件扩展名 ${ext} 不在 allowedExt`);
      } else if (c.kind === 'route') {
        const n = normRoute(v); const hasMethod = METHOD_RE.test(n);
        if (!routePath(n)) continue;
        checkedCount += 1;
        if (stance !== 'fact' || (hasMethod ? routeKeys.has(n) : routePaths.has(n))) continue;
        if (hasMethod && routePaths.has(routePath(n))) bad('ROUTE_METHOD_MISMATCH', claim, `路径存在但快照里没有 ${n} 这个方法组合`);
        else bad('ROUTE_NOT_FOUND', claim, `世界快照里没有路由 ${v}`);
      } else if (c.kind === 'capability') {
        checkedCount += 1; if (stance !== 'fact') continue;
        const key = v.toLowerCase();
        const related = receipts.filter((r) => [r.tool, r.target, r.claim].some((x) => String(x ?? '').toLowerCase().includes(key)));
        const reasons = related.map((r) => judgeReceipt(r, w));
        if (!reasons.some((x) => x === null)) {
          missingEvidence.push({ kind: 'capability', value: v, reason: related.length ? [...new Set(reasons)].join('|') : 'NO_RECEIPT' });
          const probe = `由宿主对 ${v} 做一次真实探测，并签发 verifiedByHost=true、同 taskId、未过期、带 digest 的回执`;
          requiredProbes.push({ kind: 'capability', value: v, probe });
        }
      }
    }
  } catch (e) {
    missingEvidence.push({ kind: 'gate', value: 'internal', reason: `GATE_INTERNAL_ERROR:${String(e?.message ?? e).slice(0, 80)}` });
  }
  if (checkedCount === 0) {
    missingEvidence.push({ kind: 'gate', value: 'claims', reason: 'NO_CHECKABLE_CLAIMS' });
    requiredProbes.push({ kind: 'gate', value: 'claims', probe: '提供至少一条可核对的声明及对应世界快照或宿主证据' });
  }
  const status = violations.length ? 'CONTRADICTED' : missingEvidence.length ? 'ABSTAIN_NEED_REAL_PROBE' : 'PASS';
  const top = violations.slice(0, 3).map((x) => `${x.code}(${x.value})`).join('、');
  const summary = checkedCount === 0 ? '无可核对声明（有效声明 0 条），弃权：需提供可核对声明及世界快照或宿主证据'
    : status === 'PASS' ? `核对 ${checkedCount} 条声明，全部与世界快照一致`
      : status === 'CONTRADICTED' ? `核对 ${checkedCount} 条声明，${violations.length} 条与世界快照或红线矛盾：${top}`
        : `核对 ${checkedCount} 条声明，${missingEvidence.length} 条缺有效宿主回执，需先真实探测再下结论`;
  return { ok: status === 'PASS', status, violations, missingEvidence, requiredProbes, checkedCount, summary };
}
