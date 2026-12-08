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
const FILE_RE = /[\w.-]+\.(?:mjs|js|ts|tsx|py|go|html|json)\b/g;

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
  const files = list(repoMap.allFiles ?? repoMap.files).map((f) => norm(f?.file ?? f));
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
    if (!knownExt.has(extOf(name)) || files.some((f) => f === name || f.endsWith(`/${name}`))) continue;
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
