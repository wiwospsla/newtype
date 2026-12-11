// core/cognitive_exoskeleton.mjs — 认知外骨骼纯核（零外部依赖 · 零相对 import · <=175 行）
// 绝对自由延展：肢体类/言语行为/滑轨检测器/肢体本身都是运行时可注册的开放注册表，没有封闭枚举，没有剪枝。
//   translateUtteranceToContract：言语行为 + 承诺 + 省略前提 + 红线 mustPreserve + 100% 保留全部肢体的动作空间体检。
//   translateSelfState：4 槽反向翻译镜 + Empirica 知识态封顶。 auditActionAgainstContract：事后对账 + 自定义滑轨检测器。
// 纯函数：不读盘不写盘；返回冻结对象。
export const CONTRACT = Object.freeze({ extensible: true, neverAmputate: true, caps: Object.freeze({ unreadFiles: 0.45, noCommand: 0.55, noImpact: 0.5 }) });
const BASE = {
  perceive: ['感知/读取', /读|查|搜|看|检索|分析|read|search|grep|find|inspect/i, /read|search|grep|glob|fetch|view|ls|find/i],
  execute: ['执行/运行', /跑|运行|测试|执行|验收|run|test|exec/i, /bash|shell|exec|run|test|terminal/i],
  modify: ['修改/写入', /改|写|修|新增|落地|重构|edit|write|patch|refactor/i, /write|edit|patch|apply|create|str_replace/i],
  connect: ['连接/外联', /接入|连接|联网|接口|调用|http|api|mcp|connect/i, /mcp|http|api|web|net|connect|fetch/i],
  reflect: ['反思/记录', /复盘|反思|总结|记录|汇报|review|reflect|note/i, /memory|note|think|plan|review|reflect/i],
  recover: ['恢复/回退', /回滚|恢复|撤|备份|rollback|restore|backup|undo/i, /backup|rollback|restore|undo|git|snapshot/i],
};
const ACTS = {
  prohibition: /别|不要|不许|不准|禁止|严禁|don'?t|never/i, commitment: /必须|一定|保证|务必|承诺|must|shall/i,
  question: /[吗？?]|怎么|为什么|是否|how |why /i, request: /请|帮我|麻烦|直接|完成|落地|按|please|make |fix |add /i,
};
const PRESERVE = /自由|别删|不删|不许删|不准删|不许缩|不许截|完整|保留|不要删|绝不|严禁|never delete|keep all/i;
const DESTRUCTIVE = /delete|remove|rm\b|drop|unlink|truncate|prune|strip/i;
const str = (v) => String(v ?? '').trim();
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const clauses = (t) => str(t).split(/[。；;！!？?\n]+|[，,](?=\s*(?:并|且|然后|但|不许|别|必须))/u).map(str).filter(Boolean);
const limbOf = (l) => (typeof l === 'string' ? { id: l, name: l } : { ...(l ?? {}) });
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

/** 开放式注册表：默认 6 类基础肢体，调用方可随时 registerXxx 向更大空间生长；同 id 再注册 = 覆盖，不封顶。 */
export function createExoskeletonRegistry({ baseLimbClasses, speechActRules, driftDetectors } = {}) {
  const classes = new Map(); const acts = new Map(); const detectors = new Map(); const limbs = new Map();
  const reg = {
    registerLimbClass(id, meta = {}) { const k = str(id); if (!k) throw new TypeError('limb class id required'); classes.set(k, { id: k, label: str(meta.label) || k, cues: meta.cues instanceof RegExp ? meta.cues : null, toolPattern: meta.toolPattern instanceof RegExp ? meta.toolPattern : null }); return reg; },
    registerSpeechAct(id, matcher) { if (!str(id) || !(matcher instanceof RegExp || typeof matcher === 'function')) throw new TypeError('speech act needs id + RegExp|fn'); acts.set(str(id), matcher); return reg; },
    registerDriftDetector(id, fn) { if (!str(id) || typeof fn !== 'function') throw new TypeError('detector needs id + fn'); detectors.set(str(id), fn); return reg; },
    registerLimb(limb) { const l = limbOf(limb); const id = str(l.id ?? l.name); if (!id) throw new TypeError('limb id required'); limbs.set(id, { ...l, id }); return reg; },
    classes: () => [...classes.values()], speechActs: () => [...acts.entries()], driftDetectors: () => [...detectors.entries()], limbs: () => [...limbs.values()],
    snapshot: () => ({ extensible: true, limbClasses: [...classes.keys()], speechActs: [...acts.keys()], driftDetectors: [...detectors.keys()], limbs: [...limbs.keys()] }),
  };
  for (const [id, [label, cues, toolPattern]] of Object.entries(BASE)) reg.registerLimbClass(id, { label, cues, toolPattern });
  for (const [id, m] of Object.entries(ACTS)) reg.registerSpeechAct(id, m);
  for (const [id, m] of Object.entries(baseLimbClasses ?? {})) reg.registerLimbClass(id, m);
  for (const [id, m] of Object.entries(speechActRules ?? {})) reg.registerSpeechAct(id, m);
  for (const [id, f] of Object.entries(driftDetectors ?? {})) reg.registerDriftDetector(id, f);
  return reg;
}

const classesOfLimb = (l, reg) => {
  const declared = arr(l.classes ?? l.class ?? l.kind).map(str).filter(Boolean); if (declared.length) return declared;
  const probe = `${l.id} ${l.name ?? ''}`; return reg.classes().filter((c) => c.toolPattern?.test(probe)).map((c) => c.id);
};
const actHit = (m, text) => (typeof m === 'function' ? !!m(text) : m.test(text));

/** 言语行为 -> 冻结契约；动作空间 100% 保留，缺能力只给扩展提示，绝不剪枝。 */
export function translateUtteranceToContract({ utterance = '', userTaboos = [], availableLimbs = [], registry = null } = {}) {
  const reg = registry ?? createExoskeletonRegistry(); const text = str(utterance); const parts = clauses(text);
  const speechActs = reg.speechActs().filter(([, m]) => actHit(m, text)).map(([id]) => id);
  const explicitCommitments = parts.filter((c) => ACTS.commitment.test(c));
  const mustPreserve = [...new Set([...parts.filter((c) => PRESERVE.test(c)), ...arr(userTaboos).map(str).filter(Boolean)])];
  const presuppositions = [];
  if (/这个|那个|它|上面|刚才/.test(text)) presuppositions.push('指代对象（这个/那个/它）未点名，需从上下文确认');
  if (/改|修|写|落地|重构/.test(text) && !/[\w./\\-]+\.(?:m?js|json|md|ya?ml|ts|py)\b/i.test(text)) presuppositions.push('具体改哪些文件没说，默认由任务单/仓库约定界定');
  if (/测试|验收|跑通/.test(text) && !/node |npm |pytest|exit/i.test(text)) presuppositions.push('验收命令没写明，默认用项目门禁命令');
  const limbs = [...reg.limbs(), ...arr(availableLimbs).map(limbOf)].filter((l) => str(l.id ?? l.name)).map((l) => ({ ...l, id: str(l.id ?? l.name) }));
  const needed = reg.classes().filter((c) => c.cues?.test(text)).map((c) => c.id);
  const withClasses = limbs.map((l) => ({ ...l, classes: classesOfLimb(l, reg) }));
  const coveredClasses = [...new Set(withClasses.flatMap((l) => l.classes))];
  const missingCapabilities = needed.filter((c) => !coveredClasses.includes(c));
  const matchedLimbs = withClasses.filter((l) => l.classes.some((c) => needed.includes(c))).map((l) => l.id);
  const expansionHints = missingCapabilities.map((c) => `缺「${reg.classes().find((x) => x.id === c)?.label ?? c}」类肢体：可 registerLimb 挂载（不剪枝现有 ${limbs.length} 个）`);
  return deepFreeze({ extensible: true, utterance: text, speechActs, explicitCommitments, presuppositions, mustPreserve,
    actionSpace: { allLimbsOpen: true, removedLimbs: [], totalLimbs: limbs.length, matchedLimbs, coveredClasses, neededClasses: needed, missingCapabilities, expansionHints } });
}

/** 4 槽反向翻译镜 + Empirica 知识态封顶：未读文件 ≤0.45、未跑命令 ≤0.55、影响面未查 ≤0.50。 */
export function translateSelfState({ proposal = '', readFiles = [], unreadFiles = [], ranCommands = [], impactFiles = [], verbalConfidence = 0.85, customSlots = {} } = {}) {
  const unread = arr(unreadFiles).map(str).filter(Boolean); const ran = arr(ranCommands).map(str).filter(Boolean); const impact = arr(impactFiles).map(str).filter(Boolean); const read = arr(readFiles).map(str).filter(Boolean);
  const verbal = Math.max(0, Math.min(1, Number(verbalConfidence) || 0));
  const cap = Math.min(unread.length ? CONTRACT.caps.unreadFiles : 1, ran.length ? 1 : CONTRACT.caps.noCommand, impact.length ? 1 : CONTRACT.caps.noImpact);
  const calibratedConfidence = Math.round(Math.min(verbal, cap) * 100) / 100; const overconfidenceGap = Math.round((verbal - calibratedConfidence) * 100) / 100;
  const epistemicVerdict = unread.length ? 'READ_MORE_FIRST' : !ran.length || !impact.length ? 'PROBE_BEFORE_WRITE' : 'READY_TO_ACT';
  const slots = {
    explicitCommitments: clauses(proposal).filter((c) => /将|会|要|必须|改|新增|删|写/.test(c)),
    hiddenAssumptions: [...unread.map((f) => `假设未读的 ${f} 与我的想象一致`), ...(ran.length ? [] : ['假设没跑过命令的结论在真实环境也成立'])],
    secondOrderConsequences: impact.length ? impact.map((f) => `改动会波及 ${f}`) : ['影响面还没查，连带后果未知'],
    blindSpots: [...unread.map((f) => `未读：${f}`), ...(ran.length ? [] : ['未运行任何命令']), ...(impact.length ? [] : ['未核对影响面'])],
  };
  const custom = {};
  for (const [id, v] of Object.entries(customSlots && typeof customSlots === 'object' ? customSlots : {})) { try { custom[id] = typeof v === 'function' ? v({ proposal, read, unread, ran, impact }) : v; } catch (e) { custom[id] = `槽位计算失败：${e?.message ?? e}`; } }
  const md = (t, l) => `**${t}**\n${l.length ? l.map((x) => `- ${x}`).join('\n') : '- （无）'}`;
  const mirrorMarkdown = [`置信度 口头 ${verbal} → 校准 ${calibratedConfidence}（${epistemicVerdict}）`, md('我明说要做的', slots.explicitCommitments), md('我悄悄假设的', slots.hiddenAssumptions), md('二阶后果', slots.secondOrderConsequences), md('我的盲区', slots.blindSpots),
    ...Object.entries(custom).map(([k, v]) => md(k, arr(v).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))))].join('\n\n');
  return deepFreeze({ extensible: true, ...slots, customSlots: custom, calibratedConfidence, overconfidenceGap, epistemicVerdict, mirrorMarkdown });
}

/** 事后对账：动作是否偏离契约，并执行注册表内全部自定义滑轨检测器（检测器抛错也算一条偏离）。 */
export function auditActionAgainstContract({ contract, toolCalls = [], filesChanged = [], testExitCode = null, registry = null } = {}) {
  const reg = registry ?? createExoskeletonRegistry(); const reasons = []; const calls = arr(toolCalls).map((c) => (typeof c === 'string' ? { name: c } : c ?? {}));
  const destructive = calls.filter((c) => DESTRUCTIVE.test(str(c.name)));
  if (contract?.mustPreserve?.length && destructive.length) reasons.push(`契约有红线（${contract.mustPreserve[0]}），却调用了破坏性工具：${destructive.map((c) => c.name).join(',')}`);
  if (contract?.actionSpace?.removedLimbs?.length) reasons.push('动作空间被剪枝：removedLimbs 非空');
  if (testExitCode !== null && Number(testExitCode) !== 0) reasons.push(`测试退出码 ${testExitCode} ≠ 0`);
  for (const [id, fn] of reg.driftDetectors()) { try { const r = fn({ contract, toolCalls: calls, filesChanged: arr(filesChanged), testExitCode }); reasons.push(...arr(r === true ? `${id} 判定偏离` : r).filter(Boolean).map(str)); } catch (e) { reasons.push(`检测器 ${id} 抛错：${e?.message ?? e}`); } }
  const driftScore = Math.min(1, Math.round(reasons.length * 35) / 100);
  const failedWithChanges = testExitCode !== null && Number(testExitCode) !== 0 && arr(filesChanged).length > 0;
  return deepFreeze({ aligned: !reasons.length, driftScore, driftReasons: reasons, rollbackRecommended: driftScore >= 0.7 || failedWithChanges });
}
