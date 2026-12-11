// core/goodview_ops_algebra.mjs — 好视图代数类算子 4 个（零 import · 纯确定性函数 · <=195 行）
// functorialBridgeMigrate 函子桥迁移 / negativeSpaceInvert 负空间反演 / bisociateBlend 双联想混合 / couplePossibleWorlds AGM 可能世界耦合核
// 每个算子都产出 actionSignal { whatToDo, whichTool, expectedBehavior, injectPrompt }。
const str = (v) => String(v ?? '').trim();
const arr = (v) => (Array.isArray(v) ? v : []);
const sig = (op, whatToDo, whichTool, expectedBehavior) => ({ whatToDo, whichTool, expectedBehavior, injectPrompt: `[好视图算子·${op}] ${whatToDo}（建议工具：${whichTool}；期望行为：${expectedBehavior}）` });
const bad = (op, error) => ({ ok: false, error, actionSignal: sig(op, `输入不合法(${error})，补全参数后重算，不要凭空下结论`, op, '带上完整参数重新调用该算子') });
const mapOf = (o) => { const m = new Map(); for (const [k, v] of Object.entries(o && typeof o === 'object' ? o : {})) if (k !== '__proto__') m.set(k, str(v)); return m; };
const edgeKey = (a, b, l) => `${a}\u0000${b}\u0000${str(l)}`;

/**
 * 函子桥迁移：把源领域 C 的做法经 F 迁到目标领域 D。source/target = { objects:[], morphisms:[{from,to,label}] }，mapping = { 源对象: 目标对象 }。
 * 检查：对象全有像；每条源态射的像 F(a)→F(b) 在目标里有同名态射（保结构）；源里可复合的 a→b→c 若有 a→c，像也必须有 F(a)→F(c)（保复合）。
 */
export function functorialBridgeMigrate(o) { const { source = {}, target = {}, mapping = {} } = o && typeof o === 'object' ? o : {};
  const sObj = arr(source.objects).map(str).filter(Boolean); const tObj = new Set(arr(target.objects).map(str));
  const F = mapOf(mapping);
  if (!sObj.length || !tObj.size) return bad('functorialBridgeMigrate', 'NEED_SOURCE_AND_TARGET_OBJECTS');
  const unmappedObjects = sObj.filter((o) => !F.has(o) || !tObj.has(F.get(o)));
  const tEdges = new Set(arr(target.morphisms).map((m) => edgeKey(str(m?.from), str(m?.to), m?.label)));
  const tPairs = new Set(arr(target.morphisms).map((m) => `${str(m?.from)}\u0000${str(m?.to)}`));
  const sMor = arr(source.morphisms).filter((m) => m && str(m.from) && str(m.to));
  const migrated = []; const broken = [];
  for (const m of sMor) {
    const a = F.get(str(m.from)); const b = F.get(str(m.to));
    const ok = a !== undefined && b !== undefined && tEdges.has(edgeKey(a, b, m.label));
    (ok ? migrated : broken).push({ from: str(m.from), to: str(m.to), label: str(m.label), image: a !== undefined && b !== undefined ? [a, b] : null });
  }
  const srcPairs = new Set(sMor.map((m) => `${str(m.from)}\u0000${str(m.to)}`)); const compositionViolations = [];
  for (const f of sMor) for (const g of sMor) {
    if (str(f.to) !== str(g.from) || !srcPairs.has(`${str(f.from)}\u0000${str(g.to)}`)) continue;
    const a = F.get(str(f.from)); const c = F.get(str(g.to));
    if (a === undefined || c === undefined || !tPairs.has(`${a}\u0000${c}`)) compositionViolations.push(`${str(f.from)}→${str(f.to)}→${str(g.to)}`);
  }
  const faithful = !unmappedObjects.length && !broken.length && !compositionViolations.length;
  const preserved = sMor.length ? migrated.length / sMor.length : 1;
  const actionSignal = faithful
    ? sig('functorialBridgeMigrate', '源领域的做法结构完整对应到目标领域，可按映射逐步照搬并验证', 'functorialBridgeMigrate', `按映射迁移 ${migrated.length} 条步骤，每条迁完跑一次验证`)
    : sig('functorialBridgeMigrate', `迁移有缺口：未映射对象 ${unmappedObjects.length}、断裂关系 ${broken.length}、复合违例 ${compositionViolations.length}；先补这些缺口再迁，禁止硬套`, 'read_file', '只迁移已保结构的部分，缺口处先向目标领域取证再动手');
  return { ok: true, faithful, preserved, migrated, broken, unmappedObjects, compositionViolations, actionSignal };
}

/** 负空间反演：该出现却缺席的东西本身是信号。universe=应有项（可带 weights），present=实际出现项；按权重降序给出最值得补查的缺席项 */
export function negativeSpaceInvert(o) { const { universe = [], present = [], weights = {}, top = 5 } = o && typeof o === 'object' ? o : {};
  const U = [...new Set(arr(universe).map(str).filter(Boolean))];
  if (!U.length) return bad('negativeSpaceInvert', 'NEED_UNIVERSE');
  const P = new Set(arr(present).map(str)); const w = mapOf(weights);
  const wt = (x) => (Number.isFinite(Number(w.get(x))) ? Number(w.get(x)) : 1);
  const absent = U.filter((x) => !P.has(x)).sort((a, b) => wt(b) - wt(a) || (a < b ? -1 : 1));
  const salient = absent.slice(0, Math.max(1, Math.floor(Number(top)) || 5));
  const ratio = absent.length / U.length;
  const actionSignal = absent.length
    ? sig('negativeSpaceInvert', `缺席项 ${salient.join('、')} 本该出现却没有，优先查它们为什么缺席，不要只盯已有的东西`, 'search_shape', '先对缺席项逐个取证(读文件/搜全仓)，确认是真缺失还是被遗漏')
    : sig('negativeSpaceInvert', '应有项全部在场，没有负空间信号', 'negativeSpaceInvert', '继续推进');
  return { ok: true, absent, salient, absentRatio: Math.round(ratio * 1e6) / 1e6, universeSize: U.length, actionSignal };
}

/** 双联想混合：两个互不相干的框架，共享特征 = 泛型空间(桥)，各自独有特征两两配对成候选新点子；无桥时诚实标 bridgeless */
export function bisociateBlend(o) { const { frameA = {}, frameB = {}, maxIdeas = 6 } = o && typeof o === 'object' ? o : {};
  const fa = [...new Set(arr(frameA.features).map(str).filter(Boolean))]; const fb = [...new Set(arr(frameB.features).map(str).filter(Boolean))];
  if (!fa.length || !fb.length) return bad('bisociateBlend', 'NEED_FEATURES_ON_BOTH_FRAMES');
  const sb = new Set(fb); const sa = new Set(fa);
  const shared = fa.filter((x) => sb.has(x)); const onlyA = fa.filter((x) => !sb.has(x)); const onlyB = fb.filter((x) => !sa.has(x));
  const nameA = str(frameA.name) || 'A'; const nameB = str(frameB.name) || 'B';
  const ideas = [];
  for (const a of onlyA) for (const b of onlyB) { if (ideas.length < Math.max(1, Math.floor(Number(maxIdeas)) || 6)) ideas.push({ from: [`${nameA}:${a}`, `${nameB}:${b}`], idea: `把「${nameA}」的${a}嫁接到「${nameB}」的${b}上` }); }
  const bridgeless = shared.length === 0; const union = new Set([...fa, ...fb]).size;
  const actionSignal = ideas.length
    ? sig('bisociateBlend', `${bridgeless ? '两框架没有共同特征，混合只是猜想，需先验证再用；' : `以共同特征 ${shared.join('、')} 为桥，`}从候选混合里挑 1 个最小可验证点子试做`, 'run_node_test', '只做一个最小原型并用真实测试验证，失败就换下一个候选，不堆叠')
    : sig('bisociateBlend', '两框架特征没有可嫁接的独有项，换一个差异更大的框架再混合', 'bisociateBlend', '换框架重算');
  return { ok: true, shared, bridgeless, similarity: Math.round((shared.length / union) * 1e6) / 1e6, ideas, actionSignal };
}

const worldId = (w) => (w && typeof w === 'object' ? str(w.id) : str(w));
const hOf = (w, hmap) => { const v = Number(hmap.has(worldId(w)) ? hmap.get(worldId(w)) : w?.h); return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0; };

/**
 * AGM 可能世界耦合核：U=全域候选世界（{id,h?,…}），W⊆U 当前信念层（id 列表），h(w)∈[0,1] 固着度（world.h 或 entrenchment 表），E=新证据。
 * E 可为：函数 world→bool / id 列表（即 [E]）/ {键:值} 匹配对象。A=U∩[E]。
 * revised=min_ρ(A)（优先 A∩W，空则取 A 中固着度最高层）；anomaly=(A 为空)；contracted=W∪min_ρ(U\A)；auditTopEntrenched=argmax_{w∈W} h(w)（并列取最小 id）。
 */
export function couplePossibleWorlds(o) { const { universe = [], current = [], entrenchment = {}, evidence } = o && typeof o === 'object' ? o : {};
  const U = arr(universe).filter((w) => worldId(w)); const hmap = new Map(Object.entries(entrenchment && typeof entrenchment === 'object' ? entrenchment : {}));
  if (!U.length || evidence === undefined || evidence === null) return bad('couplePossibleWorlds', 'NEED_UNIVERSE_AND_EVIDENCE');
  const ids = new Set(U.map(worldId)); const W = new Set(arr(current).map(worldId).filter((x) => ids.has(x)));
  let holds;
  if (typeof evidence === 'function') holds = (w) => evidence(w) === true;
  else if (Array.isArray(evidence)) { const e = new Set(evidence.map(worldId)); holds = (w) => e.has(worldId(w)); }
  else if (typeof evidence === 'object') holds = (w) => Object.entries(evidence).every(([k, v]) => w && typeof w === 'object' && JSON.stringify(w[k]) === JSON.stringify(v));
  else return bad('couplePossibleWorlds', 'BAD_EVIDENCE');
  const A = U.filter(holds); const rest = U.filter((w) => !holds(w));
  const minRho = (S) => {
    if (!S.length) return [];
    const inW = S.filter((w) => W.has(worldId(w))); if (inW.length) return inW.map(worldId);
    const top = Math.max(...S.map((w) => hOf(w, hmap)));
    return S.filter((w) => hOf(w, hmap) === top).map(worldId);
  };
  const anomaly = A.length === 0; const revised = minRho(A);
  const contracted = [...new Set([...W, ...minRho(rest)])];
  const inW = U.filter((w) => W.has(worldId(w)));
  const topH = inW.length ? Math.max(...inW.map((w) => hOf(w, hmap))) : null;
  const auditTopEntrenched = topH === null ? null : inW.filter((w) => hOf(w, hmap) === topH).map(worldId).sort()[0];
  const actionSignal = anomaly
    ? sig('couplePossibleWorlds', `新证据与全部候选世界冲突(anomaly)，不要冒充修正结果；先审查最固着的信念 ${auditTopEntrenched ?? '(无)'} 与证据本身是否有误`, 'read_file', '先核对证据原文与固着信念的出处，确认后再决定改信念还是否决证据')
    : sig('couplePossibleWorlds', `按证据把信念修正为 ${revised.join('、')}；被收缩的旧信念 ${contracted.length} 个需要复核`, 'run_node_test', '用修正后的世界重跑一次验证，旧结论与新证据冲突处不再沿用');
  return { ok: true, revised: anomaly ? [] : revised, anomaly, contracted, auditTopEntrenched, actionSignal };
}
