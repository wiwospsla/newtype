// core/cognitive_exoskeleton.mjs — 认知外骨骼纯核（零外部依赖 · 零相对 import · <=175 行）
// 绝对自由延展：肢体类/言语行为/滑轨检测器/肢体本身都是运行时可注册的开放注册表，没有封闭枚举，没有剪枝。 translateUtteranceToContract：言语行为 + 承诺 + 省略前提 + 红线 mustPreserve + 100% 保留全部肢体的动作空间体检。 translateSelfState：4 槽反向翻译镜 + Empirica 知识态封顶。 auditActionAgainstContract：事后对账 + 自定义滑轨检测器。
// 纯函数：不读盘不写盘；返回冻结对象。
export const CONTRACT = Object.freeze({ extensible: true, neverAmputate: true, caps: Object.freeze({ unreadFiles: 0.45, noCommand: 0.55, noImpact: 0.5 }) });
const BASE = { perceive: ['感知/读取', /读|查|搜|看|检索|分析|read|search|grep|find|inspect/i, /read|search|grep|glob|fetch|view|ls|find/i],
  execute: ['执行/运行', /跑|运行|测试|执行|验收|run|test|exec/i, /bash|shell|exec|run|test|terminal/i],
  modify: ['修改/写入', /改|写|修|新增|落地|重构|edit|write|patch|refactor/i, /write|edit|patch|apply|create|str_replace/i],
  connect: ['连接/外联', /接入|连接|联网|接口|调用|http|api|mcp|connect/i, /mcp|http|api|web|net|connect|fetch/i],
  reflect: ['反思/记录', /复盘|反思|总结|记录|汇报|review|reflect|note/i, /memory|note|think|plan|review|reflect/i],
  recover: ['恢复/回退', /回滚|恢复|撤|备份|rollback|restore|backup|undo/i, /backup|rollback|restore|undo|git|snapshot/i], };
const ACTS = { prohibition: /别|不要|不许|不准|禁止|严禁|don'?t|never/i, commitment: /必须|一定|保证|务必|承诺|must|shall/i,
  question: /[吗？?]|怎么|为什么|是否|how |why /i, request: /请|帮我|麻烦|直接|完成|落地|按|please|make |fix |add /i, };
const PRESERVE = /自由|别删|不删|不会删|不许删|不准删|不许缩|不许截|完整|保留|不要删|绝不|严禁|never delete|keep all/i;
const NEG = /不|别|勿|绝不|严禁|不会|不要|never|don'?t/i; // 否定词：含它的承诺句是红线/禁令，不是「要做」的承诺
const DESTRUCTIVE = /delete|remove|rm\b|drop|unlink|truncate|prune|strip/i;
const str = (v) => String(v ?? '').trim(); const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const clauses = (t) => str(t).split(/[。；;！!？?\n]+|[，,](?=\s*(?:并|且|然后|但|不许|别|必须))|(?:并且|而且|同时|另外)/u).map(str).filter(Boolean); const limbOf = (l) => (typeof l === 'string' ? { id: l, name: l } : { ...(l ?? {}) });
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

/** 开放式注册表：默认 6 类基础肢体，调用方可随时 registerXxx 向更大空间生长；同 id 再注册 = 覆盖，不封顶。 */
export function createExoskeletonRegistry(opts) { opts = opts && typeof opts === 'object' ? opts : {}; const { baseLimbClasses, speechActRules, driftDetectors } = opts;
  const classes = new Map(); const acts = new Map(); const detectors = new Map(); const limbs = new Map(); const modes = new Map(); const perspectives = new Map(); const trans = new Map();
  const reg = {
    registerMode(id, fn) { if (!str(id) || typeof fn !== 'function') throw new TypeError('mode needs id + fn'); modes.set(str(id), fn); return reg; },
    registerPerspective(id, fn) { if (!str(id) || typeof fn !== 'function') throw new TypeError('perspective needs id + fn'); perspectives.set(str(id), fn); return reg; },
    registerTransition(from, to, map) { if (!str(from) || !str(to) || typeof map !== 'function') throw new TypeError('transition needs from + to + fn'); trans.set(`${str(from)}->${str(to)}`, { from: str(from), to: str(to), map }); return reg; },
    modes: () => [...modes.entries()], perspectives: () => [...perspectives.entries()], transitions: () => [...trans.entries()],
    registerLimbClass(id, meta = {}) { const k = str(id); if (!k) throw new TypeError('limb class id required'); classes.set(k, { id: k, label: str(meta.label) || k, cues: meta.cues instanceof RegExp ? meta.cues : null, toolPattern: meta.toolPattern instanceof RegExp ? meta.toolPattern : null }); return reg; },
    registerSpeechAct(id, matcher) { if (!str(id) || !(matcher instanceof RegExp || typeof matcher === 'function')) throw new TypeError('speech act needs id + RegExp|fn'); acts.set(str(id), matcher); return reg; },
    registerDriftDetector(id, fn) { if (!str(id) || typeof fn !== 'function') throw new TypeError('detector needs id + fn'); detectors.set(str(id), fn); return reg; },
    registerLimb(limb) { const l = limbOf(limb); const id = str(l.id ?? l.name); if (!id) throw new TypeError('limb id required'); limbs.set(id, { ...l, id }); return reg; },
    classes: () => [...classes.values()], speechActs: () => [...acts.entries()], driftDetectors: () => [...detectors.entries()], limbs: () => [...limbs.values()],
    snapshot: () => ({ extensible: true, limbClasses: [...classes.keys()], speechActs: [...acts.keys()], driftDetectors: [...detectors.keys()], modes: [...modes.keys()], perspectives: [...perspectives.keys()], transitions: [...trans.keys()], limbs: [...limbs.keys()] }),
  };
  for (const [id, [label, cues, toolPattern]] of Object.entries(BASE)) reg.registerLimbClass(id, { label, cues, toolPattern });
  for (const [id, m] of Object.entries(ACTS)) reg.registerSpeechAct(id, m);
  for (const [id, m] of Object.entries(baseLimbClasses ?? {})) reg.registerLimbClass(id, m);
  for (const [id, m] of Object.entries(speechActRules ?? {})) reg.registerSpeechAct(id, m);
  for (const [id, f] of Object.entries(driftDetectors ?? {})) reg.registerDriftDetector(id, f);
  for (const [id, f] of Object.entries(MODES)) reg.registerMode(id, f);
  for (const [id, f] of Object.entries(PERSPECTIVES)) reg.registerPerspective(id, f);
  for (const [a, b] of CORE_TRANSITIONS) reg.registerTransition(a, b, (xs) => xs.map((x) => ({ ...x, issue: `经通路 ${a}→${b}：${x.issue}` })));
  return reg;
}

const classesOfLimb = (l, reg) => {
  const declared = arr(l.classes ?? l.class ?? l.kind).map(str).filter(Boolean); if (declared.length) return declared;
  const probe = `${l.id} ${l.name ?? ''}`; return reg.classes().filter((c) => c.toolPattern?.test(probe)).map((c) => c.id);
};
const actHit = (m, text) => (typeof m === 'function' ? !!m(text) : m.test(text));

/** 言语行为 -> 冻结契约；动作空间 100% 保留，缺能力只给扩展提示，绝不剪枝。 */
export function translateUtteranceToContract(opts) { opts = opts && typeof opts === 'object' ? opts : {}; const { utterance = '', userTaboos = [], availableLimbs = [], registry = null } = opts;
  const reg = registry ?? createExoskeletonRegistry(); const text = str(utterance); const parts = clauses(text);
  const speechActs = reg.speechActs().filter(([, m]) => actHit(m, text)).map(([id]) => id);
  const actsOf = (k) => reg.speechActs().filter(([id]) => id.includes(k)).map(([, m]) => m); const commitActs = actsOf('commit'); const prohibitActs = actsOf('prohibit'); // 查注册表：含 commit/prohibit 的自定义规则同样生效
  const explicitCommitments = parts.filter((c) => commitActs.some((m) => actHit(m, c)) && !NEG.test(c)); const prohibitions = parts.filter((c) => NEG.test(c) || prohibitActs.some((m) => actHit(m, c)));
  const mustPreserve = [...new Set([...parts.filter((c) => PRESERVE.test(c) || (NEG.test(c) && ACTS.commitment.test(c))), ...arr(userTaboos).map(str).filter(Boolean)])];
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
  return deepFreeze({ extensible: true, utterance: text, speechActs, explicitCommitments, prohibitions, presuppositions, mustPreserve,
    actionSpace: { allLimbsOpen: true, removedLimbs: [], totalLimbs: limbs.length, matchedLimbs, coveredClasses, neededClasses: needed, missingCapabilities, expansionHints } });
}

/** 4 槽反向翻译镜 + Empirica 知识态封顶：未读文件 ≤0.45、未跑命令 ≤0.55、影响面未查 ≤0.50。 */
export function translateSelfState(opts) { opts = opts && typeof opts === 'object' ? opts : {}; const { proposal = '', readFiles = [], unreadFiles = [], ranCommands = [], impactFiles = [], verbalConfidence = 0.85, customSlots = {} } = opts;
  const ran = arr(ranCommands).map((c) => (c && typeof c === 'object' ? { cmd: str(c.cmd ?? c.command), exitCode: c.exitCode ?? null, ok: c.ok === true } : { cmd: str(c), exitCode: null, ok: false })).filter((c) => c.cmd);
  const ranOk = ran.some((c) => c.ok || (c.exitCode != null && Number(c.exitCode) === 0)); // 只有真实 exit 0 / 显式 ok 才算跑过；纯字符串、非 0 退出码不解封
  const unread = arr(unreadFiles).map(str).filter(Boolean); const impact = arr(impactFiles).map(str).filter(Boolean); const read = arr(readFiles).map(str).filter(Boolean);
  const verbal = Math.max(0, Math.min(1, Number(verbalConfidence) || 0));
  const readSet = new Set(read); const impactVerified = impact.length > 0 && impact.every((f) => readSet.has(f)); // 只列文件名不算：每个影响文件都必须真读过
  const cap = Math.min(unread.length ? CONTRACT.caps.unreadFiles : 1, ranOk ? 1 : CONTRACT.caps.noCommand, impactVerified ? 1 : CONTRACT.caps.noImpact);
  const goodViewZone = unread.length > 0 ? 'OUT_OF_DOMAIN' : !ranOk || !impactVerified ? 'NEAR_BOUNDARY' : 'CORE_INSIDE'; // 对齐 view_boundary 四区语义
  const calibratedConfidence = Math.round(Math.min(verbal, cap) * 100) / 100; const overconfidenceGap = Math.round((verbal - calibratedConfidence) * 100) / 100;
  const epistemicVerdict = unread.length ? 'READ_MORE_FIRST' : !ranOk || !impactVerified ? 'PROBE_BEFORE_WRITE' : 'READY_TO_ACT';
  const slots = {
    explicitCommitments: clauses(proposal).filter((c) => /将|会|要|必须|改|新增|删|写/.test(c)),
    hiddenAssumptions: [...unread.map((f) => `假设未读的 ${f} 与我的想象一致`), ...(ranOk ? [] : ['假设没跑成功（exit 0）过命令的结论在真实环境也成立']), ...(impact.length && !impactVerified ? ['列了影响文件但未读源码'] : [])],
    secondOrderConsequences: impact.length ? impact.map((f) => `改动会波及 ${f}`) : ['影响面还没查，连带后果未知'],
    blindSpots: [...unread.map((f) => `未读：${f}`), ...(ranOk ? [] : [ran.length ? '命令未以 exit 0 验证' : '未运行任何命令']), ...(impact.length ? [] : ['未核对影响面'])],
  };
  const custom = {};
  for (const [id, v] of Object.entries(customSlots && typeof customSlots === 'object' ? customSlots : {})) { try { custom[id] = typeof v === 'function' ? v({ proposal, read, unread, ran, impact }) : v; } catch (e) { custom[id] = `槽位计算失败：${e?.message ?? e}`; } }
  const md = (t, l) => `**${t}**\n${l.length ? l.map((x) => `- ${x}`).join('\n') : '- （无）'}`;
  const mirrorMarkdown = [`置信度 口头 ${verbal} → 校准 ${calibratedConfidence}（${epistemicVerdict}）`, md('我明说要做的', slots.explicitCommitments), md('我悄悄假设的', slots.hiddenAssumptions), md('二阶后果', slots.secondOrderConsequences), md('我的盲区', slots.blindSpots),
    ...Object.entries(custom).map(([k, v]) => md(k, arr(v).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))))].join('\n\n');
  return deepFreeze({ extensible: true, ...slots, customSlots: custom, calibratedConfidence, overconfidenceGap, epistemicVerdict, goodViewZone, mirrorMarkdown });
}

/** 事后对账：真实偏离 driftReasons 与检测器自身故障 detectorErrors 分开；回滚只由严重偏离或测试非 0 触发，检测器抛错绝不触发回滚。 */
export function auditActionAgainstContract(opts) { opts = opts && typeof opts === 'object' ? opts : {}; const { contract, toolCalls = [], filesChanged = [], testExitCode = null, registry = null } = opts;
  const reg = registry ?? createExoskeletonRegistry(); const driftReasons = []; const severe = []; const detectorErrors = []; const calls = arr(toolCalls).map((c) => (typeof c === 'string' ? { name: c } : c ?? {}));
  const destructive = calls.filter((c) => DESTRUCTIVE.test(`${str(c.name)} ${JSON.stringify(c.args ?? c.params ?? c.input ?? '')}`)); // 名字 + 参数都查
  if (contract?.mustPreserve?.length && destructive.length) severe.push(`契约有红线（${contract.mustPreserve[0]}），却调用了破坏性工具：${destructive.map((c) => c.name).join(',')}`);
  if (contract?.actionSpace?.removedLimbs?.length) severe.push('动作空间被剪枝：removedLimbs 非空');
  const testFailed = testExitCode !== null && Number(testExitCode) !== 0; if (testFailed) driftReasons.push(`测试退出码 ${testExitCode} ≠ 0`);
  for (const [id, fn] of reg.driftDetectors()) { try { const r = fn({ contract, toolCalls: calls, filesChanged: arr(filesChanged), testExitCode }); driftReasons.push(...arr(r === true ? `${id} 判定偏离` : r).filter(Boolean).map(str)); } catch (e) { detectorErrors.push({ id, error: str(e?.message ?? e) }); } }
  driftReasons.unshift(...severe);
  return deepFreeze({ aligned: !driftReasons.length, driftReasons, detectorErrors, severeDrift: severe.length > 0, rollbackRecommended: severe.length > 0 || testFailed });
}

/** 5 种内置自翻译 Mode（插件）：intent 意图译码 / consequence 二阶后果 / epistemic 实证校准 / perspective 多视角对撞 / rectify 复盘纠偏。runTranslationMode 可跑运行时注册的第 6、N 种。 */
const ss = (i) => translateSelfState({ ...i, proposal: i.proposal ?? i.text }); const MODES = {
  intent: (i, reg) => translateUtteranceToContract({ utterance: i.text ?? i.utterance, userTaboos: i.userTaboos, availableLimbs: i.availableLimbs, registry: reg }),
  consequence: (i) => { const s = ss(i); return { secondOrderConsequences: s.secondOrderConsequences, blindSpots: s.blindSpots }; },
  epistemic: (i) => { const s = ss(i); return { calibratedConfidence: s.calibratedConfidence, overconfidenceGap: s.overconfidenceGap, epistemicVerdict: s.epistemicVerdict, hiddenAssumptions: s.hiddenAssumptions }; },
  perspective: (i, reg) => composeGlobalGoodView(i.facts ?? {}, reg),
  rectify: (i, reg) => auditActionAgainstContract({ ...i, contract: i.contract ?? translateUtteranceToContract({ utterance: i.text, userTaboos: i.userTaboos, registry: reg }), registry: reg }),
};
export function runTranslationMode(modeId, input = {}, registry = null) {
  const reg = registry ?? createExoskeletonRegistry(); const fn = reg.modes().find(([id]) => id === str(modeId))?.[1];
  if (!fn) throw new RangeError(`unknown translation mode: ${str(modeId)}`);
  return Object.freeze({ mode: str(modeId), output: fn(input ?? {}, reg) });
}

/** 6 个正交视角插件：输入真实 facts（每条带 file:line），输出 [{file,line,issue}]；facts 缺哪类就不报哪类，不臆造。 */
const mk = (list, f) => arr(list).map((x) => ({ file: x?.file ?? '', line: x?.line ?? 0, issue: f(x ?? {}) }));
const PERSPECTIVES = {
  user_freedom: (f) => mk(f.toolStrips, (x) => `删工具/截肢点：${str(x.text)}`),
  real_consumer: (f) => mk(f.deadExports, (x) => `生产零调用导出：${x.name}`),
  fault_persist: (f) => [...mk(f.silentCatches, () => '静默吞错 catch {}'), ...mk(f.nonAtomicJsonWrites, () => '非原子写 .json（无 tmp+rename）'), ...mk(f.unboundedAppends, () => '无界 append（无轮转/上限）')],
  coldstart_pack: (f) => [...mk(f.hardcodedPaths, (x) => `硬编码本地绝对路径：${str(x.text)}`), ...mk(f.ghostDocs, (x) => `幽灵文档引用：${x.ref}`)],
  bloat_dup: (f) => [...arr(f.duplicateHelpers).flatMap((d) => mk(d.locations, () => `重复 helper ${d.name}（共 ${arr(d.locations).length} 处）`)), ...mk(f.largeFiles, (x) => `文件超标：${x.lines} 行`)],
  doc_honesty: (f) => { const d = f.docClaims; return d && d.claimed != null && d.actual != null && d.claimed !== d.actual ? mk([d], (x) => `文档宣称 core 模块 ${x.claimed} 个，实测 ${x.actual} 个`) : []; },
};
/** 跑遍全部已注册视角。normalReport（正常输出）与 fourSlotAudit（四段论自查）严格分字段；插件抛错进 perspectiveErrors，不吞。 */
export function crossCheckPerspectives(facts = {}, registry = null) {
  const reg = registry ?? createExoskeletonRegistry(); const byPerspective = {}; const perspectiveErrors = [];
  for (const [id, fn] of reg.perspectives()) { try { byPerspective[id] = arr(fn(facts ?? {})).map((x) => ({ file: '', line: 0, ...(typeof x === 'string' ? { issue: x } : x) })); } catch (e) { byPerspective[id] = []; perspectiveErrors.push({ id, error: str(e?.message ?? e) }); } }
  const all = Object.entries(byPerspective).flatMap(([p, xs]) => xs.map((x) => ({ ...x, perspective: p }))); const at = (x) => `${x.file}${x.line ? `:${x.line}` : ''}`.trim();
  const byFile = {}; for (const x of all) if (x.file) (byFile[x.file] ??= new Set()).add(x.perspective);
  const crossConflicts = Object.entries(byFile).filter(([, s]) => s.size >= 2).map(([file, s]) => ({ file, perspectives: [...s] }));
  const normalReport = all.length ? all.map((x) => `- [${x.perspective}] ${at(x)} ${x.issue}`).join('\n') : '（所有视角均未发现问题）';
  const fourSlotAudit = { omittedDefectCount: Math.max(0, all.length - 20), realDefects: [...all].sort((a, b) => (byFile[b.file]?.size ?? 0) - (byFile[a.file]?.size ?? 0)).slice(0, 20).map((x) => `${at(x)} ${x.issue}`), hiddenPremises: ['静态正则只认字面模式：漏报不等于没问题', '视角只看 facts 里给出的类别：没给的类别按「未检查」而非「无问题」'],
    secondOrderConsequences: crossConflicts.map((c) => `${c.file} 同时触发 ${c.perspectives.join('+')}，只修一处可能牵动另一处`), blindSpots: [...perspectiveErrors.map((e) => `视角 ${e.id} 抛错：${e.error}`), '运行时行为、动态 import、跨进程调用未覆盖'] };
  return deepFreeze({ ok: all.length === 0 && !perspectiveErrors.length, totalIssues: all.length, byPerspective, perspectiveErrors, crossConflicts, normalReport, fourSlotAudit });
}

/** 全局复合好视图：每个视角本身就是一张好视图（Property×Behavior 投影）。同文件命中 ≥2 视角 → 按 ISO/IEC/IEEE 42010 对应规则识别罗生门张力并按优先级排序。 */
const TENSIONS = [['FREEDOM_VS_GUARD_TENSION', 4, (s) => s.has('user_freedom')], ['CLAIM_VS_REALITY_TENSION', 3, (s) => s.has('doc_honesty')], ['DEAD_BLOAT_TENSION', 2, (s) => s.has('real_consumer') && s.has('bloat_dup')]];
export function composeGlobalGoodView(facts = {}, registry = null) {
  const base = crossCheckPerspectives(facts, registry);
  const globalTensions = base.crossConflicts.map(({ file, perspectives }) => { const s = new Set(perspectives); const [type, priority] = TENSIONS.find(([, , hit]) => hit(s)) ?? ['MULTI_VIEW_TENSION', 1]; return { file, type, priority, perspectives }; }).sort((a, b) => b.priority - a.priority || a.file.localeCompare(b.file));
  const freedomCut = (base.byPerspective.user_freedom ?? []).length > 0;
  const globalGoodViewZone = freedomCut || globalTensions.some((t) => t.priority >= 3) ? 'OUT_OF_DOMAIN' : base.totalIssues > 0 || base.perspectiveErrors.length ? 'NEAR_BOUNDARY' : 'CORE_INSIDE';
  const perspectiveCounts = Object.fromEntries(Object.entries(base.byPerspective).map(([p, xs]) => [p, xs.length]));
  const fourSlotAudit = { ...base.fourSlotAudit, secondOrderConsequences: [...globalTensions.map((t) => `${t.type}：${t.file} 同时命中 ${t.perspectives.join('+')}`), ...base.fourSlotAudit.secondOrderConsequences.filter((x) => !globalTensions.length || !/同时触发/.test(x))] };
  return deepFreeze({ ...base, perspectiveCounts, globalTensions, globalGoodViewZone, fourSlotAudit });
}

const CORE_TRANSITIONS = [['user_freedom', 'real_consumer'], ['real_consumer', 'bloat_dup'], ['fault_persist', 'coldstart_pack'], ['doc_honesty', 'real_consumer']];
/** 点→射线→视角通路→波前扩展面：种子沿 edges（双向）逐跳外扩，并把已覆盖文件上的 A 视角发现经通路译到 B 视角，译出的新文件并入同一圈。coveredFiles/totalKnownFiles 为数量，清单在 hops[].files。 */
export function expandPerspectiveSurface(opts) { opts = opts && typeof opts === 'object' ? opts : {}; const { seeds = [], edges = [], facts = {}, registry = null, maxHops = 2 } = opts;
  const reg = registry ?? createExoskeletonRegistry(); const adj = new Map(); const link = (a, b) => { if (a && b) (adj.get(a) ?? adj.set(a, new Set()).get(a)).add(b); }; for (const e of arr(edges)) { link(str(e?.from), str(e?.to)); link(str(e?.to), str(e?.from)); }
  const found = crossCheckPerspectives(facts, reg).byPerspective; const seedList = [...new Set(arr(seeds).map(str).filter(Boolean))]; const covered = new Set(); const seen = new Set();
  const known = new Set([...seedList, ...adj.keys(), ...Object.values(found).flat().map((x) => x.file).filter(Boolean)]); const hops = []; const transitionsTriggered = []; const around = (fs) => [...new Set(fs.flatMap((f) => [...(adj.get(f) ?? [])]))].filter((f) => !covered.has(f));
  for (let h = 0, layer = seedList; h <= Math.max(0, Number(maxHops) || 0) && (h === 0 || layer.length); h++) {
    const next = h ? around(layer) : [...seedList]; next.forEach((f) => covered.add(f));
    for (const [key, { from, to, map }] of reg.transitions()) {
      const src = arr(found[from]).filter((x) => covered.has(x.file) && !seen.has(`${key}|${x.file}|${x.line}|${x.issue}`)); if (!src.length) continue; src.forEach((x) => seen.add(`${key}|${x.file}|${x.line}|${x.issue}`));
      try { const out = arr(map(src, facts)); const fresh = [...new Set(out.map((x) => str(x?.file)).filter((f) => f && !covered.has(f)))]; fresh.forEach((f) => { covered.add(f); known.add(f); next.push(f); }); transitionsTriggered.push({ hop: h, from, to, translated: out.length, newFiles: fresh }); } catch (e) { transitionsTriggered.push({ hop: h, from, to, error: str(e?.message ?? e) }); }
    }
    hops.push({ hop: h, files: next }); layer = next; }
  const frontier = around([...covered]); const coveredRatio = known.size ? Math.round((covered.size / known.size) * 100) / 100 : 0; const currentScale = coveredRatio === 1 ? 'full' : covered.size <= seedList.length ? 'point' : transitionsTriggered.some((t) => t.newFiles?.length) ? 'surface' : 'ray'; const nextExpansionStep = frontier.length ? `第 ${hops.length} 圈：沿依赖边外扩 ${frontier.slice(0, 5).join(', ')}${frontier.length > 5 ? ` 等 ${frontier.length} 个` : ''}` : null;
  return deepFreeze({ coveredFiles: covered.size, totalKnownFiles: known.size, coveredRatio, frontier, hops, transitionsTriggered, currentScale, nextExpansionStep });
}
