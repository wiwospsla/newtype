// core/truth_grounding_gate.mjs — 真实性接地门：AI 方案里的"事实声明"必须对得上可信宿主给的世界快照（纯函数、零依赖、零相对 import、永不抛错）
// extractClaimsFromText：从方案文本抽 file/route/npm/capability 声明，并区分 fact（说已有）与 proposal（说要新增，零误杀）
// verifyClaims：三态裁决 PASS / CONTRADICTED（与世界快照或红线矛盾）/ ABSTAIN_NEED_REAL_PROBE（外部能力无有效宿主回执，弃权并列出要跑的真实探针）
const PROPOSAL_RE = /新增|新建|创建|生成|落地|计划|建议|未来|拟|打算|准备|将要|将实现|待建|模板|目录|结构|需要新建|待引入|将引入|拟引入|\b(?:will|plan to|propose|should add|to add|going to)\b/i;
const NPM_KNOWN = ['zod', 'express', 'axios', 'lodash', 'prisma', 'react', 'vue', 'typescript', 'jest', 'mocha', 'webpack', 'moment', 'dayjs', 'fastify', 'koa', 'mongoose', 'sequelize', 'vite', 'rxjs', 'yup', 'joi', 'chalk', 'commander', 'yargs', 'ws', 'socket.io', 'redux', 'next', 'tailwindcss', 'eslint', 'prettier', 'vitest'];
const TREE_RE = /^\s*(?:[│|]\s*)*[├└┣┗]\s*[─━-]*|^\s{2,}[\w@\-./\\]+\.(?:mjs|json|html|css|md|txt)\s*$/;
const SOFTWARE = ['VRoid', 'Blender', 'Cursor', 'Codex', 'Claude Code', 'Photoshop', 'Unity', 'Unreal', 'VSCode', 'VS Code', 'Figma', 'Docker', 'Excel', 'Word'];
const ABILITY_RE = /已具备|已支持|已接入|已修改|已完成|已实现|已能|已经|支持|能够|可以|能直接|修改了|改了|参数|调用了|操控|控制/;
const DEFAULT_EXT = ['.mjs', '.json', '.html', '.css', '.md', '.txt', '.cmd', '.yaml'];
const toSet = (v) => new Set(v instanceof Set ? [...v] : Array.isArray(v) ? v : []);
const normPath = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim();
const normRoute = (r) => String(r ?? '').replace(/^(?:GET|POST|PUT|DELETE|PATCH)\s+/i, '').replace(/[?#].*$/, '').replace(/[.,;:)\]}'"`]+$/, '').replace(/(.)\/+$/, '$1').trim();
const extOf = (p) => { const m = /\.[A-Za-z0-9]+$/.exec(String(p)); return m ? m[0].toLowerCase() : ''; };
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

export function extractClaimsFromText(text = '') {
  const out = []; const seen = new Set();
  try {
    const push = (kind, value, stance, raw) => { const k = `${kind}|${value}|${stance}`; if (!value || seen.has(k)) return; seen.add(k); out.push({ kind, value, stance, raw: String(raw).trim().slice(0, 200) }); };
    for (const line of String(text ?? '').split(/\r?\n/)) for (const sentence of line.split(/[。；;！!？?]+/)) {
      const s = sentence.trim(); if (!s) continue;
      const stance = PROPOSAL_RE.test(s) || TREE_RE.test(line) ? 'proposal' : 'fact';
      const routes = s.match(/\/api\/[\w\-./:{}]*[\w}]/g) ?? [];
      for (const r of routes) push('route', normRoute(r), stance, s);
      const rest = s.replace(/\/api\/[\w\-./:{}]*[\w}]/g, ' ');
      for (const f of rest.match(/[\w@\-./\\]+\.(?:mjs|tsx?|json)\b/g) ?? []) push('file', normPath(f), stance, s);
      for (const n of NPM_KNOWN) { const re = new RegExp(`(?:^|[\\s\`'"(])${n.replace('.', '\\.')}(?=$|[\\s\`'"),，、：:])`); if (re.test(rest)) push('npm', n, stance, s); }
      if (/\bthree(?:\.js)?\b/.test(rest) && /[`'"]three|npm (?:i|install)[^\n]*three|three\.js/.test(rest)) push('npm', 'three', stance, s);
      for (const m of rest.matchAll(/(?:from\s+|require\()\s*['"]([^'"./][^'"]*)['"]/g)) { const pkg = m[1].startsWith('@') ? m[1].split('/').slice(0, 2).join('/') : m[1].split('/')[0]; if (!pkg.startsWith('node:')) push('npm', pkg, stance, s); }
      for (const m of rest.matchAll(/npm\s+(?:i|install|add)\s+([@\w][\w@\-./]*)/g)) push('npm', m[1], stance, s);
      if (ABILITY_RE.test(s)) for (const sw of SOFTWARE) if (s.includes(sw)) push('capability', sw, stance, s);
    }
  } catch { /* 永不抛错：抽取失败返回已抽到的部分 */ }
  return out;
}

/** 回执是否能为某个能力声明作证：返回 { ok } 或 { ok:false, reason }。 */
function judgeReceipt(r, world, value) {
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
    const routes = new Set([...toSet(w.routes)].map(normRoute)); const deps = toSet(w.allowedDeps);
    const allowedExt = new Set((Array.isArray(w.allowedExt) && w.allowedExt.length ? w.allowedExt : DEFAULT_EXT).map((e) => String(e).toLowerCase()));
    const receipts = Array.isArray(w.toolReceipts) ? w.toolReceipts.filter(isObj) : [];
    const bad = (code, c, detail) => violations.push({ code, kind: c.kind, value: c.value, stance: c.stance, detail });
    for (const c of Array.isArray(claims) ? claims : []) {
      if (!isObj(c) || !c.value) continue; checkedCount += 1;
      const stance = c.stance === 'proposal' ? 'proposal' : 'fact'; const claim = { ...c, stance }; const v = String(c.value);
      if (c.kind === 'npm') {
        if (v.startsWith('node:') || deps.has(v)) continue;
        if (p.zeroExternalDeps !== false && !(p.allowDependencyProposal === true && stance === 'proposal')) bad('FORBIDDEN_EXTERNAL_DEP', claim, `零外部依赖红线：${v} 不在 allowedDeps`);
      } else if (c.kind === 'file') {
        const f = normPath(v); const ext = extOf(f);
        if ((ext === '.ts' || ext === '.tsx') && p.forbidTypeScript !== false) { bad('FORBIDDEN_TS_EXTENSION', claim, `纯 .mjs 仓不允许 ${ext}：${f}`); continue; }
        if (stance === 'fact') { if (!fileSet.has(f) && !files.some((x) => x.endsWith(`/${f}`))) bad('FILE_NOT_FOUND', claim, `世界快照里没有文件 ${f}`); }
        else if (ext && !allowedExt.has(ext)) bad('DISALLOWED_EXTENSION', claim, `提案文件扩展名 ${ext} 不在 allowedExt`);
      } else if (c.kind === 'route') {
        if (stance === 'fact' && !routes.has(normRoute(v))) bad('ROUTE_NOT_FOUND', claim, `世界快照里没有路由 ${v}`);
      } else if (c.kind === 'capability' && stance === 'fact') {
        const key = v.toLowerCase(); const related = receipts.filter((r) => [r.tool, r.target, r.claim].some((x) => String(x ?? '').toLowerCase().includes(key)));
        const reasons = related.map((r) => judgeReceipt(r, w, v)); const good = reasons.some((x) => x === null);
        if (!good) {
          missingEvidence.push({ kind: 'capability', value: v, reason: related.length ? [...new Set(reasons)].join('|') : 'NO_RECEIPT' });
          requiredProbes.push({ kind: 'capability', value: v, probe: `由宿主对 ${v} 做一次真实探测，并签发 verifiedByHost=true、同 taskId、未过期、带 digest 的回执` });
        }
      }
    }
  } catch (e) { missingEvidence.push({ kind: 'gate', value: 'internal', reason: `GATE_INTERNAL_ERROR:${String(e?.message ?? e).slice(0, 80)}` }); }
  const status = violations.length ? 'CONTRADICTED' : missingEvidence.length ? 'ABSTAIN_NEED_REAL_PROBE' : 'PASS';
  const summary = status === 'PASS' ? `核对 ${checkedCount} 条声明，全部与世界快照一致` : status === 'CONTRADICTED' ? `核对 ${checkedCount} 条声明，${violations.length} 条与世界快照或红线矛盾：${violations.slice(0, 3).map((x) => `${x.code}(${x.value})`).join('、')}` : `核对 ${checkedCount} 条声明，${missingEvidence.length} 条缺有效宿主回执，需先真实探测再下结论`;
  return { ok: status === 'PASS', status, violations, missingEvidence, requiredProbes, checkedCount, summary };
}
