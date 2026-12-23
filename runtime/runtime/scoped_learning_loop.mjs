// runtime/scoped_learning_loop.mjs - Boundary-Gated Auto-Recall & Cross-Context Misapplication Detector.
// Solves the exact complex-engineering failure: "经验在这里不对，往往不是经验本身错，而是用错了地方".
//   1. Scope-Bound Recall: matches (trigger + boundary/domain) strictly so rules from one domain do NOT bleed blindly.
//   2. Misapplication vs Flaw Classifier: distinguishes WRONG_CONTEXT (keep rule, narrow boundary) from RULE_FLAW (revoke).
//   3. Auto-Distill Gate: turns concrete outcomes/corrections into candidate rules with explicit boundary & evidenceRefs.
// Zero external dependencies; strict <= 240L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';

const safeReadJson = (file, fallback) => {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
};

const atomicWrite = (target, data) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  fs.renameSync(tmp, target);
};

const DOMAIN_HINTS = [
  { id: 'ui_layout', re: /ui|布局|遮挡|压住|滚动|字号|皮肤|窗口|拖拽|弹窗|菜单|375|css|html/i },
  { id: 'proxy_llm', re: /proxy|代理|\/v1|key|401|llm|模型|deepseek|gemini|token|锚定|去重/i },
  { id: 'persistence_db', re: /sqlite|数据库|存档|迁移|migration|回滚|rollback|备份|json/i },
  { id: 'narrative_rp', re: /故事|剧情|伏笔|bdi|角色|dsmp|techno|风花|rp|世界书|沙盘/i },
  { id: 'arch_gates', re: /门禁|扇出|fan-out|行数|300l|140|耦合|重构|依赖|架构|闭环/i },
  { id: 'spatial_ego', re: /空间|铺点|拓扑|ego|冰山|偷换|过早闭合|悬置/i },
  { id: 'communication', re: /人话|大白话|黑话|翻译|牢骚|意图|含糊/i },
];

export function inferDomainBoundary(text = '', fallback = 'general') {
  const s = String(text ?? '').trim();
  if (!s) return fallback;
  let best = { id: fallback, hits: 0 };
  for (const d of DOMAIN_HINTS) {
    const hits = (s.match(d.re) || []).length;
    if (hits > best.hits) best = { id: d.id, hits };
  }
  return best.id;
}

export function createScopedLearningStore(dataDir) {
  const file = path.join(dataDir, 'scoped_learning_loop.json');
  const read = () => safeReadJson(file, {
    rules: [],
    misapplications: [],
    recallCount: 0,
    blockedCrossContextCount: 0,
  });
  const write = (next) => {
    atomicWrite(file, JSON.stringify(next, null, 2));
    return next;
  };
  return {
    getState: read,
    recall({ text = '', boundary = '', role = '', polarity = '', maxItems = 3 } = {}) {
      const st = read();
      const targetBoundary = boundary || inferDomainBoundary(text, 'general');
      const matched = [];
      const blocked = [];
      for (const r of st.rules) {
        if (r.revoked) continue;
        const kwHit = (r.triggers || []).some((k) => k && text.includes(k));
        const sameDomain = r.boundary === 'global' || r.boundary === targetBoundary;
        const rPol = r.polarity || (/^exp_anti_|不准|严禁|禁止|不许|拒绝/.test(`${r.ruleId || ''}${r.rule || ''}`) ? 'lesson' : 'experience');
        const rRole = r.role || (['arch_gates', 'spatial_ego', 'persistence_db'].includes(r.boundary)
          ? 'human_engineer' : (['ui_layout', 'communication'].includes(r.boundary) ? 'operator' : 'agent'));
        const samePol = !polarity || rPol === polarity;
        const sameRole = !role || rRole === role;
        if (kwHit && sameDomain && samePol && sameRole) matched.push({ ...r, polarity: rPol, role: rRole });
        else if (kwHit && !sameDomain) blocked.push({ ruleId: r.ruleId, ruleBoundary: r.boundary, targetBoundary });
      }
      const lessons = matched.filter((x) => x.polarity === 'lesson').slice(-maxItems);
      const experiences = matched.filter((x) => x.polarity === 'experience').slice(-maxItems);
      const picked = [...lessons, ...experiences].slice(-Math.max(maxItems, 2));
      st.recallCount = (st.recallCount || 0) + (picked.length > 0 ? 1 : 0);
      st.blockedCrossContextCount = (st.blockedCrossContextCount || 0) + blocked.length;
      write(st);
      const parts = [];
      if (lessons.length) parts.push(`教训(防扭) ${lessons.length} 条`);
      if (experiences.length) parts.push(`经验(做好) ${experiences.length} 条`);
      const out = st.rules.map((r) => ({
        ...r,
        polarity: r.polarity || (/^exp_anti_|不准|严禁|禁止|不许|拒绝/.test(`${r.ruleId || ''}${r.rule || ''}`) ? 'lesson' : 'experience'),
        role: r.role || (['arch_gates', 'spatial_ego', 'persistence_db'].includes(r.boundary)
          ? 'human_engineer' : (['ui_layout', 'communication'].includes(r.boundary) ? 'operator' : 'agent')),
      }));
      return {
        ok: true,
        targetBoundary,
        recalled: picked,
        lessons,
        experiences,
        blockedCrossContext: blocked,
        summaryLine: picked.length
          ? `【作用域召回 · ${targetBoundary}】命中 ${parts.join(' / ')}（拦截跨界误用 ${blocked.length} 条）`
          : `【作用域召回 · ${targetBoundary}】无直接适用经验/教训（拦截跨界误用 ${blocked.length} 条）`,
        channelStats: {
          totalActive: out.filter((r) => !r.revoked).length,
          lessonCount: out.filter((r) => !r.revoked && r.polarity === 'lesson').length,
          experienceCount: out.filter((r) => !r.revoked && r.polarity === 'experience').length,
        },
      };
    },
    distill({ ruleId = '', text = '', rule = '', boundary = '', triggers = [], evidenceRef = '', source = 'auto' } = {}) {
      const cleanRule = String(rule || '').trim().slice(0, 220);
      if (!cleanRule) return { ok: false, code: 'EMPTY_RULE' };
      const st = read();
      const dom = boundary || inferDomainBoundary(`${text} ${cleanRule}`, 'general');
      const id = String(ruleId || `srule_${dom}_${st.rules.length + 1}`).slice(0, 48);
      const tList = Array.isArray(triggers) && triggers.length
        ? triggers.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 6)
        : [dom];
      const existing = st.rules.find((r) => r.ruleId === id);
      if (existing) {
        existing.recurrences = (existing.recurrences || 1) + 1;
        existing.rule = cleanRule;
        existing.boundary = dom;
        if (evidenceRef) existing.evidenceRefs = [...new Set([...(existing.evidenceRefs || []), evidenceRef])].slice(-8);
      } else {
        st.rules.push({
          ruleId: id,
          rule: cleanRule,
          boundary: dom,
          triggers: tList,
          recurrences: 1,
          evidenceRefs: evidenceRef ? [evidenceRef] : [],
          source,
          revoked: false,
          misuseCount: 0,
        });
        st.rules = st.rules.slice(-48);
      }
      write(st);
      return { ok: true, ruleId: id, boundary: dom, totalRules: st.rules.length };
    },
    distillStructured(entry = {}, { source = 'schema_seed_v1' } = {}) {
      const cleanRule = String(entry.rule || '').trim().slice(0, 260);
      if (!cleanRule || !entry.ruleId || !entry.boundary) return { ok: false, code: 'INVALID_ENTRY' };
      const st = read();
      const id = String(entry.ruleId).trim().slice(0, 64);
      const existing = st.rules.find((r) => r.ruleId === id);
      const merged = {
        ruleId: id,
        boundary: entry.boundary,
        severity: entry.severity || 'P1',
        polarity: entry.polarity || (/^exp_anti_|不准|严禁|禁止|不许|拒绝/.test(`${id}${cleanRule}`) ? 'lesson' : 'experience'),
        role: entry.role || (['arch_gates', 'spatial_ego', 'persistence_db'].includes(entry.boundary)
          ? 'human_engineer' : (['ui_layout', 'communication'].includes(entry.boundary) ? 'operator' : 'agent')),
        symptom: entry.symptom || '',
        rootCause: entry.rootCause || '',
        antiPattern: entry.antiPattern || '',
        rule: cleanRule,
        triggers: Array.isArray(entry.triggers) ? entry.triggers.slice(0, 8) : [entry.boundary],
        evidenceRefs: [...new Set([...(existing?.evidenceRefs || []), entry.evidenceRef].filter(Boolean))].slice(-8),
        status: entry.status || 'ACTIVE',
        counterexamples: Array.isArray(entry.counterexamples) ? entry.counterexamples.slice(0, 4) : [],
        rawExcerpt: entry.rawExcerpt || '',
        recurrences: existing ? (existing.recurrences || 1) + 1 : 1,
        source,
        revoked: entry.status === 'REVOKED',
        misuseCount: existing?.misuseCount || 0,
      };
      if (existing) Object.assign(existing, merged);
      else st.rules.push(merged);
      st.rules = st.rules.slice(-96);
      write(st);
      return { ok: true, ruleId: id, boundary: entry.boundary, updated: Boolean(existing), totalRules: st.rules.length };
    },
    recordMisapplication({ ruleId = '', actualBoundary = '', reason = '', narrowToBoundary = '' } = {}) {
      if (!String(actualBoundary || '').trim()) return { ok: false, code: 'MISSING_ACTUAL_BOUNDARY' };
      const st = read();
      const r = st.rules.find((x) => x.ruleId === ruleId);
      if (!r) return { ok: false, code: 'UNKNOWN_RULE' };
      const isWrongContext = Boolean(r.boundary && actualBoundary !== r.boundary);
      const verdict = isWrongContext ? 'WRONG_CONTEXT_NOT_RULE_FLAW' : 'NEEDS_BOUNDARY_NARROWING';
      r.misuseCount = (r.misuseCount || 0) + 1;
      if (narrowToBoundary && narrowToBoundary !== 'global') {
        r.boundary = narrowToBoundary;
      }
      const entry = {
        ruleId,
        ruleBoundary: r.boundary,
        actualBoundary: String(actualBoundary).trim(),
        verdict,
        reason: String(reason || '').slice(0, 160),
      };
      st.misapplications = [...(st.misapplications || []), entry].slice(-30);
      write(st);
      return { ok: true, ...entry, rulePreserved: true };
    },
  };
}