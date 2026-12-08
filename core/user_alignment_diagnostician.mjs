// core/user_alignment_diagnostician.mjs — 统御官反向诊断：不是等用户纠错，而是先拿磁盘/红线/自认知盲区去反查用户这句指令哪里错位。
// 依据：Drift-Bench (arXiv:2602.02455)、FPCO-Dialog (arXiv:2609.03331)、LLM-as-an-Investigator (arXiv:2606.13220)。
// 纯函数：零 import、不读盘不写盘、不吞错；入参全由调用方（插件 / 只读 API）喂入。
export const MISALIGNMENT_KINDS = Object.freeze(['FALSE_PREMISE', 'SELF_CONTRADICTION', 'HIDDEN_BLAST_RADIUS', 'BLIND_SPOT_BLOCKER', 'VALUE_TRADEOFF_GAP']);

const list = (v) => (Array.isArray(v) ? v : []);
const uniq = (a) => [...new Set(a)];
const txt = (v) => (v && typeof v === 'object' ? String(v.pattern ?? v.text ?? v.gap ?? v.question ?? v.claim ?? '') : String(v ?? '')).trim();
const norm = (p) => String(p ?? '').replace(/\\/g, '/');
const extOf = (f) => f.slice(f.lastIndexOf('.') + 1).toLowerCase();
const words = (s) => uniq(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && w !== 'api'));
const ROUTE_RE = /\/api\/[a-z0-9_/-]+/gi;
const FILE_RE = /[\w.-]+\.(?:mjs|jsx|js|ts|tsx|py|go|html|json)\b/g;

/** 抽出用户点名的路由与文件名，去重；路由统一小写并去掉尾部 / 或 - */
function mentions(cmd) {
  const routes = uniq((cmd.match(ROUTE_RE) ?? []).map((r) => r.toLowerCase().replace(/[/-]+$/, '')).filter((r) => r !== '/api'));
  const files = uniq(cmd.match(FILE_RE) ?? []);
  return { routes, files };
}

function checkFalsePremise(cmd, repoMap) {
  if (!repoMap) return [];
  const out = []; const m = mentions(cmd);
  const routes = list(repoMap.routes).map((r) => String(r?.route ?? r));
  const files = uniq([...list(repoMap.allFiles), ...list(repoMap.files), ...list(repoMap.testFiles)].map((f) => norm(f?.file ?? f).replace(/^\.\//, '')).filter(Boolean)); // allFiles 可能被 maxFiles 截断，files/testFiles 一并合并
  const lowerFiles = files.map((f) => f.toLowerCase());
  const knownExt = new Set(files.map(extOf));
  if (routes.length) {
    for (const r of m.routes) {
      if (routes.some((x) => x === r || x.startsWith(`${r}/`))) continue;
      const ws = words(r); const near = routes.filter((x) => words(x).some((w) => ws.includes(w))).slice(0, 3);
      const real = near.length ? near : routes.slice(0, 3);
      out.push({ kind: 'FALSE_PREMISE', claim: `你提到的路由 ${r} 在仓库里不存在`, evidence: [`磁盘上实际存在的路由: ${real.join(', ')}`], ask: `${r} 在代码里查不到：你要改的是 ${real[0]}，还是要新建 ${r}？` });
    }
  }
  for (const name of m.files) {
    const low = name.toLowerCase().replace(/^\.\//, '');
    if (!knownExt.has(extOf(name)) || lowerFiles.some((f) => f === low || f.endsWith(`/${low}`))) continue;
    const ws = words(name.replace(/\.[^.]+$/, '')); const near = files.filter((f) => words(f.split('/').pop().replace(/\.[^.]+$/, '')).some((w) => ws.includes(w))).slice(0, 3);
    const real = near.length ? near : files.slice(0, 3);
    out.push({ kind: 'FALSE_PREMISE', claim: `你提到的文件 ${name} 在仓库里不存在`, evidence: [`磁盘上实际存在的相近文件: ${real.join(', ')}`], ask: `${name} 不存在：你指的是 ${real[0]}，还是要新建这个文件？` });
  }
  return out;
}

function checkSelfContradiction(cmd, userTaboos, beliefs) {
  const low = cmd.toLowerCase(); const out = [];
  for (const t of list(userTaboos).map(txt).filter(Boolean)) {
    if (low.includes(t.toLowerCase())) out.push({ kind: 'SELF_CONTRADICTION', claim: `这条指令撞上了你自己定的红线「${t}」`, evidence: [`负空间红线: ${t}`], ask: `指令命中红线「${t}」：本次要临时解除这条红线，还是换一种不碰它的做法？` });
  }
  for (const b of list(beliefs)) {
    const kws = [...list(b?.forbidKeywords), ...(Array.isArray(b?.taboo) ? b.taboo : [b?.taboo])].map(txt).filter(Boolean);
    const hit = kws.filter((k) => low.includes(k.toLowerCase()));
    if (hit.length) out.push({ kind: 'SELF_CONTRADICTION', claim: `这条指令与高权重信念冲突：${txt(b.claim)}`, evidence: [`信念「${txt(b.claim)}」(w=${b.weight ?? '?'}) 禁止: ${hit.join('、')}`], ask: `指令含「${hit[0]}」，与信念「${txt(b.claim)}」相反：要推翻这条信念，还是改指令？` });
  }
  return out;
}

function checkBlastRadius(sub) {
  const blast = list(sub?.blastRadius); const co = list(sub?.coChangeWarnings);
  if (!(blast.length >= 2 || co.length > 0)) return [];
  const pairs = co.slice(0, 3).map((p) => p?.pair ?? list(p?.files).join('+'));
  const ev = [];
  if (blast.length) ev.push(`受影响的下游文件(${blast.length}): ${blast.slice(0, 8).join(', ')}`);
  if (pairs.length) ev.push(`历史上总是一起改的文件对: ${pairs.join('; ')}`);
  return [{ kind: 'HIDDEN_BLAST_RADIUS', claim: `这次改动会连带影响 ${blast.length} 个下游文件、${co.length} 组共改文件`, evidence: ev, ask: `改动会波及 ${blast[0] ?? pairs[0]} 等文件：只改目标文件并接受下游可能坏掉，还是连下游一起改并补测试？` }];
}

function checkBlindSpots(selfModel) {
  const codes = list(selfModel?.blindSpots).map((b) => (typeof b === 'string' ? b : b?.code)).filter((c) => c === 'BLIND_RUNTIME_BEHAVIOR' || c === 'BLIND_SOURCE_CODE');
  if (!codes.length) return [];
  const play = list(selfModel?.acquisitionPlaybook);
  const ev = codes.map((c) => `${c}: ${play.filter((p) => p?.blind === c).map((p) => p.action).join('；') || '暂无补盲动作'}`);
  return [{ kind: 'BLIND_SPOT_BLOCKER', claim: `执行者自己有看不见的地方（${codes.join('、')}），现在直接动手可能是盲改`, evidence: ev, ask: `执行者目前${codes.includes('BLIND_SOURCE_CODE') ? '读不到源码' : '没有测试能验证运行结果'}：先补盲再动手，还是你接受未验证交付？` }];
}

function checkValueGaps(valueGaps) {
  const gaps = list(valueGaps).map(txt).filter(Boolean);
  if (!gaps.length) return [];
  return [{ kind: 'VALUE_TRADEOFF_GAP', claim: `有 ${gaps.length} 处价值取舍你还没说清`, evidence: gaps.slice(0, 5), ask: `「${gaps[0]}」两头只能保一头：你优先哪一边？` }];
}

const CORE_RE = /必须|绝不|禁止|严禁|不许|不能|红线|保证|一定|must|never|forbidden|require/i;
const GOAL_RE = /想做|要做|需要|帮我做|加个功能|加一个|实现|打不开|没反应|全没了|用不了|崩了/; // 小白口语目标句：没有「必须/禁止」也是核心诉求
const DEP_RE = /\/api\/[a-z0-9_]|\.(?:mjs|jsx|js|ts|tsx|py|go|html|json)\b|预算|端口|接口|兼容|不超|字段|格式/i;
const DONE_RE = /已(?:经)?(?:完成|实现|添加|修复|创建|加上|搞定|做好|补齐|支持|接通|接入|集成|上线|部署|生效|跑通|写好|改好)|搞定了|做好了|加上了|修好了|写好了|改好了|弄好了|写完了|\b(?:implemented|added|fixed|created|done)\b/i;
const BUILTIN = new Set(['fs', 'path', 'os', 'crypto', 'child_process', 'url', 'util', 'http', 'https', 'events', 'stream', 'zlib', 'assert', 'readline']);
const roleOf = (r) => (/^(assistant|ai)$/i.test(String(r)) ? 'assistant' : /^(user|用户)$/i.test(String(r)) ? 'user' : null);

function normalizeTurns(chatTurns) {
  if (Array.isArray(chatTurns)) return chatTurns.filter((t) => t && typeof t.text === 'string' && roleOf(t.role)).map((t) => ({ role: roleOf(t.role), text: t.text }));
  const turns = [];
  for (const ln of String(chatTurns ?? '').split(/\r?\n/)) {
    const m = /^\s*(user|用户|assistant|ai)\s*[:：]\s*(.*)$/i.exec(ln);
    if (m) turns.push({ role: roleOf(m[1]), text: m[2] });
    else if (ln.trim()) { if (turns.length) turns[turns.length - 1].text += `\n${ln}`; else turns.push({ role: 'user', text: ln }); }
  }
  return turns;
}

/** Lean 元需求权重树：只从 user 发言抽需求（coreAxioms 1.0 / dependentParams 0.7 / surfacePrefs 0.3）；assistant 声称已完成且带路由/文件名的话只进 priorAiClaims（不当真，留给磁盘核验） */
export function extractWeightedUserIntent(chatTurns) {
  const out = { ok: true, coreAxioms: [], dependentParams: [], surfacePrefs: [], priorAiClaims: [] };
  for (const t of normalizeTurns(chatTurns)) {
    if (t.role === 'user') {
      for (const s of t.text.split(/[。！？!?；;\n]+/).map((x) => x.trim()).filter(Boolean)) {
        const goal = GOAL_RE.test(s); // 目标句里「想做登录、购物车」的后续功能点跟着目标走，不降成 0.3 闲话
        for (const c of s.split(/[，,、]+/).map((x) => x.trim()).filter(Boolean)) {
          const [kind, weight] = CORE_RE.test(c) ? ['coreAxioms', 1.0] : GOAL_RE.test(c) && !DEP_RE.test(c) ? ['coreAxioms', 1.0] : DEP_RE.test(c) || goal ? ['dependentParams', 0.7] : ['surfacePrefs', 0.3];
          out[kind].push({ text: c, weight, ...mentions(c) });
        }
      }
    } else {
      for (const s of t.text.split(/[。！？!?；;\n]+/)) { const m = mentions(s); if (DONE_RE.test(s) && (m.routes.length || m.files.length)) out.priorAiClaims.push({ text: s.trim(), ...m }); }
    }
  }
  return out;
}

const normRoute = (r) => String(r ?? '').toLowerCase().replace(/[/-]+$/, '');
function normItems(v, weight) {
  return list(v).map((x) => {
    const text = txt(x); if (!text) return null; // 空项一律过滤
    const m = mentions(text);
    const routes = uniq([...m.routes, ...list(x?.routes).map(normRoute)].filter((r) => r && r !== '/api'));
    const files = uniq([...m.files, ...list(x?.files).map((f) => String(f).trim()).filter(Boolean)]);
    return weight === undefined ? { text, routes, files } : { text, weight, routes, files };
  }).filter(Boolean);
}
/** Neuro-Symbolic 活语义插槽：把活 LLM 统御官吐出的 { coreAxioms, dependentParams, surfacePrefs, priorAiClaims, subtext } 标准化；缺省/非法字段兜底为空数组；权重按桶固定 1.0/0.7/0.3，路由文件名一律由本核重抽并并集（核验永远走磁盘） */
export function normalizeSemanticIntent(rawIntent) {
  const r = rawIntent && typeof rawIntent === 'object' && !Array.isArray(rawIntent) ? rawIntent : {};
  return { ok: true, coreAxioms: normItems(r.coreAxioms, 1.0), dependentParams: normItems(r.dependentParams, 0.7), surfacePrefs: normItems(r.surfacePrefs, 0.3), priorAiClaims: normItems(r.priorAiClaims), subtext: list(r.subtext).map(txt).filter(Boolean) };
}

/** 聊天记录 + 烂代码体检：前任 AI 谎言（声称做了磁盘上没有）/ 意图漂移 / 部件缺陷（triBucket.lessons + orphans）；fixOrder 按 1.0→0.7→0.3；每条结论带磁盘铁证，绝不附和 */
export function auditChatAgainstCodebase({ chatTurns, repoMap, triBucket = null, selfModel = null, userTaboos = [], semanticIntent = null } = {}) {
  if (!repoMap) return { ok: false, error: 'NO_REPO_MAP' };
  const neuro = !!semanticIntent && typeof semanticIntent === 'object' && !Array.isArray(semanticIntent) && Object.keys(semanticIntent).length > 0; // 活统御官优先；无网才回落正则
  const intent = neuro ? normalizeSemanticIntent(semanticIntent) : extractWeightedUserIntent(chatTurns);
  const intentSource = neuro ? 'neuro_semantic' : 'heuristic_fallback'; const subtext = neuro ? intent.subtext : [];
  const fileList = list(repoMap.allFiles ?? repoMap.files);
  const routes = list(repoMap.routes).map((r) => String(r?.route ?? r).toLowerCase());
  const files = fileList.map((f) => norm(f?.file ?? f)); const known = new Set(files.map(extOf));
  const gone = (m) => [...m.routes.filter((r) => !routes.some((x) => x === r || x.startsWith(`${r}/`))), ...m.files.filter((n) => known.has(extOf(n)) && !files.some((f) => f === n || f.endsWith(`/${n}`)))];
  const ev = (m) => `磁盘核验：repoMap 未找到 ${m.join(', ')}（现有路由: ${routes.slice(0, 5).join(', ') || '无'}）`;
  const priorAiLies = intent.priorAiClaims.map((c) => ({ claim: c.text, missing: gone(c) })).filter((x) => x.missing.length).map((x) => ({ ...x, evidence: ev(x.missing) }));
  const specDrifts = [];
  for (const it of [...intent.coreAxioms, ...intent.dependentParams]) {
    const missing = gone(it);
    if (missing.length) specDrifts.push({ kind: 'MISSING_ON_DISK', weight: it.weight, text: it.text, missing, evidence: ev(missing) });
    if (it.weight === 1 && /外部依赖|第三方|npm|external dep/i.test(it.text) && /绝不|禁止|严禁|不许|不能|不要|never|forbidden/i.test(it.text)) {
      const bad = fileList.flatMap((f) => list(f?.imports).map(String).filter((s) => !/^(\.|\/|node:)/.test(s) && !BUILTIN.has(s.split('/')[0])).map((s) => `${norm(f.file)} -> ${s}`));
      if (bad.length) specDrifts.push({ kind: 'REDLINE_VIOLATED', weight: 1, text: it.text, missing: [], evidence: `磁盘上引入了外部依赖: ${bad.slice(0, 5).join('; ')}` });
    }
  }
  for (const c of intent.priorAiClaims) for (const t of list(userTaboos).map(txt).filter(Boolean)) if (c.text.toLowerCase().includes(t.toLowerCase())) specDrifts.push({ kind: 'AI_CLAIM_HITS_TABOO', weight: 1, text: c.text, missing: [], evidence: `前任声称的做法撞红线「${t}」` });
  const componentDefects = [
    ...list(triBucket?.lessons).map((l) => ({ kind: String(l.kind), file: String(l.file ?? '.'), line: l.line ?? 0, text: String(l.text ?? ''), evidence: `${l.file ?? '.'}:${l.line ?? 0} ${l.text ?? ''}` })),
    ...list(repoMap.orphans).map((f) => ({ kind: 'ORPHAN_DEAD_CODE', file: norm(f), line: 0, text: '没有任何文件 import 它且不是入口：前任 AI 写了却没接进主流程', evidence: `repoMap.orphans 含 ${norm(f)}` })),
  ];
  const fixOrder = [
    ...specDrifts.map((d) => ({ weight: d.weight, action: `补齐/修正：${d.text}`, evidence: d.evidence })),
    ...priorAiLies.filter((l) => !specDrifts.some((d) => l.missing.some((m) => d.missing.includes(m)))).map((l) => ({ weight: 0.7, action: `核验并重做前任声称已完成的：${l.claim}`, evidence: l.evidence })),
    ...componentDefects.map((d) => ({ weight: 0.3, action: `处理部件缺陷 ${d.file}：${d.text}`, evidence: d.evidence })),
  ].sort((a, b) => b.weight - a.weight).map((x, i) => ({ order: i + 1, ...x }));
  const blind = list(selfModel?.blindSpots).map((b) => (typeof b === 'string' ? b : b?.code)).filter(Boolean);
  const verdict = priorAiLies.length || specDrifts.length ? 'DRIFTED_FROM_INTENT' : componentDefects.length ? 'ALIGNED_WITH_DEFECTS' : 'ALIGNED';
  const lines = [...priorAiLies.map((l) => `前任 AI 声称「${l.claim}」，但${l.evidence}`), ...specDrifts.map((d) => `你的要求(权重${d.weight})「${d.text}」未满足：${d.evidence}`),
    ...(componentDefects.length ? [`部件缺陷 ${componentDefects.length} 处，例：${componentDefects.slice(0, 3).map((d) => `${d.file}(${d.kind})`).join('、')}`] : []), ...(blind.length ? [`执行者自身盲区：${blind.join('、')}，先补盲再动手`] : [])];
  const anchoredReplyToUser = lines.length ? `只认磁盘核验结果：\n${lines.map((s, i) => `${i + 1}. ${s}`).join('\n')}` : '磁盘与你的要求暂无冲突。';
  return { ok: true, intentSource, subtext, userIntentHierarchy: { coreAxioms: intent.coreAxioms, dependentParams: intent.dependentParams, surfacePrefs: intent.surfacePrefs }, priorAiLies, specDrifts, componentDefects, verdict, anchoredReplyToUser, fixOrder };
}

/** 反向诊断：返回 { ok, aligned, verdict, findings, directFeedbackToUser, highVoIQuestion }；findings 按 MISALIGNMENT_KINDS 优先级排好 */
export function diagnoseUserMisalignment({ rawCommand = '', repoMap = null, locatedSubgraph = null, selfModel = null, userTaboos = [], entrenchedBeliefs = [], valueGaps = [] } = {}) {
  const cmd = String(rawCommand ?? '').trim();
  if (!cmd) return { ok: false, error: 'EMPTY_COMMAND' };
  const findings = [...checkFalsePremise(cmd, repoMap), ...checkSelfContradiction(cmd, userTaboos, entrenchedBeliefs), ...checkBlastRadius(locatedSubgraph), ...checkBlindSpots(selfModel), ...checkValueGaps(valueGaps)];
  const aligned = findings.length === 0;
  const hard = findings.some((f) => f.kind === 'FALSE_PREMISE' || f.kind === 'SELF_CONTRADICTION');
  const verdict = hard ? 'BLOCKED_PREMISE' : aligned ? 'ALIGNED' : 'NEEDS_USER_DECISION';
  const directFeedbackToUser = findings.map((f, i) => `${i + 1}. ${f.claim}。铁证：${f.evidence.join('；')}`).join('\n');
  return { ok: true, aligned, verdict, findings, directFeedbackToUser, highVoIQuestion: aligned ? null : findings[0].ask };
}
