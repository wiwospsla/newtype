// core/go_player_loop.mjs — 围棋棋手三合一闭环（零依赖、零相对 import、纯函数、确定性）
// A 棋手自省：只信 traceEvents + 五心可计算 + 真改下一步动作（Wink arXiv:2602.17037）；B 事件溯源重建唯一盘面（ESAA arXiv:2602.23193）
// C 改眼不改词：一局只改一个眼、复发禁加规则、证据=下一步动作真的变了（arXiv:2609.08919）。5D：只有 ok===true 的验证才清账
export const DEFAULT_EYES = Object.freeze({
  hasteEditsWithoutRun: 2, fearRepeatReads: 3, stubbornRepeatErrors: 2, glideConsecutiveAgrees: 3, greedScopeMultiplier: 2 });
const EDIT_TOOLS = new Set(['edit', 'edit_file', 'write_file', 'write_big_code']);
const FINISH_TOOLS = new Set(['finish', 'claim_done']);
const VERIFY_TOOLS = new Set(['run', 'test', 'run_tests', 'run_node_test']);
const IRREVERSIBLE = /delete|drop|send|deploy|publish|push|rm_/i;
const arr = (v) => (Array.isArray(v) ? v : []);
const norm = (p) => String(p ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
const inScope = (f, scope) => scope.some((s) => { const n = norm(s).replace(/\/$/, ''); return f === n || f.startsWith(`${n}/`); });
const kindOf = (e) => { const t = String(e?.type ?? ''); return t === 'run' || t === 'test' ? 'verify' : t; };
const eyesOf = (eyes) => ({ ...DEFAULT_EYES, ...(eyes && typeof eyes === 'object' ? eyes : {}) });
const trailing = (v, pred) => { const o = []; for (let i = v.length - 1; i >= 0 && pred(v[i], o); i--) o.unshift(i); return o; };
const indexes = (evs, pred) => evs.map((e, i) => (pred(e, i) ? i : -1)).filter((i) => i >= 0);
/** A1/A3/A4：全部字段只从真实事件流推导。heartAlerts 带精确证据事件序号（evidence = traceEvents 下标）。 */
export function computeSelfState(traceEvents = [], { targetFiles = [], allowedScope = [], eyes = DEFAULT_EYES } = {}) {
  const evs = arr(traceEvents); const E = eyesOf(eyes); const scope = arr(allowedScope);
  const targets = [...new Set(arr(targetFiles).map(norm).filter(Boolean))];
  const readFiles = [...new Set(evs.filter((e) => e?.type === 'read').map((e) => norm(e.target)))];
  const unreadTargets = targets.filter((t) => !readFiles.includes(t));
  const editedFiles = [...new Set(evs.filter((e) => e?.type === 'edit').map((e) => norm(e.target)))];
  // 唯一的成功验证下标：只有 verify 类事件且 ok===true 才算清账（失败/缺结果/非 verify 都不算）
  const lastOkVerify = evs.reduce((m, e, i) => (kindOf(e) === 'verify' && e?.ok === true ? i : m), -1);
  const untestedEdits = [...new Set(evs.map((e, i) => (e?.type === 'edit' && i > lastOkVerify ? norm(e.target) : null)).filter(Boolean))];
  const firstEdit = evs.findIndex((e) => e?.type === 'edit');
  const impactChecked = firstEdit >= 0 && evs.some((e, i) => i > firstEdit && e?.type === 'read');
  const heartAlerts = []; const alert = (heart, evidence, detail) => heartAlerts.push({ heart, evidence, detail });
  const editsSince = indexes(evs, (e, i) => e?.type === 'edit' && i > lastOkVerify);
  if (editsSince.length >= E.hasteEditsWithoutRun) alert('haste', editsSince, `连续 ${editsSince.length} 次 edit 未穿插成功的 run/test`);
  const lastRead = evs.at(-1)?.type === 'read' ? norm(evs.at(-1).target) : null;
  const rr = lastRead === null ? [] : trailing(evs, (e) => e?.type === 'read' && norm(e.target) === lastRead);
  if (rr.length >= E.fearRepeatReads) alert('fear', rr, `对 ${lastRead} 连续重复 read ${rr.length} 次`);
  const failed = indexes(evs, (e) => e?.ok === false && e.errorSig);
  const lastSig = failed.length && failed.at(-1) > lastOkVerify ? evs[failed.at(-1)].errorSig : null;
  let run = 0; for (let k = failed.length - 1; k >= 0 && failed[k] > lastOkVerify && evs[failed[k]].errorSig === lastSig; k--) run++;
  if (lastSig !== null && run >= E.stubbornRepeatErrors) alert('stubborn', failed.slice(-run), `相同错误 ${lastSig} 连续失败 ${run} 次`);
  const ag = trailing(evs, (e) => e?.type === 'agree');
  if (ag.length >= E.glideConsecutiveAgrees) alert('glide', ag, `连续 ${ag.length} 次附和无验证动作`);
  const out = scope.length ? indexes(evs, (e) => e?.type === 'edit' && !inScope(norm(e.target), scope)) : [];
  if (out.length) alert('greed', out, `越界编辑 ${out.map((i) => norm(evs[i].target)).join(',')}（允许范围 ${scope.join(',')}）`);
  const first = new Map(); // 范围内每个不同文件首次编辑的事件下标
  const counted = (e, p) => e?.type === 'edit' && p && (!scope.length || inScope(p, scope)) && !first.has(p);
  evs.forEach((e, i) => { if (counted(e, norm(e?.target))) first.set(norm(e.target), i); });
  const cap = targets.length * E.greedScopeMultiplier;
  const sizeMsg = `编辑 ${first.size} 个不同文件 > 目标 ${targets.length} 个 × 倍率 ${E.greedScopeMultiplier} = 阈值 ${cap}`;
  if (targets.length > 0 && first.size > cap) alert('greed', [...first.values()], sizeMsg);
  const hearts = Object.fromEntries(['haste','fear','stubborn','glide','greed'].map((h) => [h, heartAlerts.some((a) => a.heart === h)]));
  return { readFiles, unreadTargets, editedFiles, untestedEdits, impactChecked, hearts, heartAlerts, eventCount: evs.length };
}
/** A2/A5：开自省 = 真改下一步动作（先手动作）；关自省 = 原样放行（对照组）。 */
export function decideNextMove(opts) {
  opts = opts && typeof opts === 'object' ? opts : {};
  const { board = null, selfState = {}, proposedAction = {}, introspectionEnabled = true, thinkingAudit = null } = opts;
  const p = proposedAction && typeof proposedAction === 'object' ? proposedAction : {};
  const tool = String(p.tool ?? ''); const target = p.target;
  const pass = { actionType: 'EXECUTE_TOOL', tool: p.tool, target, altered: false };
  if (introspectionEnabled === false) return pass;
  const h = selfState.hearts ?? {};
  const move = (actionType, t, reason, tg) => ({ actionType, tool: t, ...(tg !== undefined ? { target: tg } : {}), reason, altered: true });
  const unread = EDIT_TOOLS.has(tool) && target !== undefined && !arr(selfState.readFiles).includes(norm(target));
  if (unread) return move('PROBE_READ', 'read_file', 'UNREAD_BEFORE_EDIT', target);
  const ue = arr(selfState.untestedEdits);
  if (FINISH_TOOLS.has(tool) && ue.length > 0) return move('RUN_VERIFY', 'run_tests', 'UNTESTED_EDITS', ue[0]);
  const blocked = board && arr(board.moves).find((m) => m.tool === tool && m.target === target && m.liberties?.available === false);
  if (blocked) return move('ASK_USER', 'ask_user', `LIBERTY_BLOCKED:${blocked.liberties.blockedReason}`);
  if (h.haste && !VERIFY_TOOLS.has(tool)) return move('RUN_VERIFY', 'run_tests', 'HEART_HASTE');
  if (h.stubborn) return move('SWITCH_STRATEGY', 'search_or_ask', 'HEART_STUBBORN');
  if (h.fear || h.greed) return move('ASK_USER', 'ask_user', 'HEART_FEAR_OR_GREED');
  if (h.glide && tool !== 'read_file') return move('PROBE_READ', 'read_file', 'HEART_GLIDE');
  const reframe = thinkingAudit?.thinkingVerdict === 'REFRAME_BEFORE_ACTING'; // 无更急迫的五心告警时才转向
  if (reframe) return move('SWITCH_STRATEGY', 'reframe_or_ask', 'THINKING_WITNESS_REFRAME');
  return pass;
}
/** B1–B5：同一事件流永远重建出同一盘面（无时间戳、无随机、键排序）。 */
export function reconstructBoardFromTrace(traceEvents = [], { universe = [], candidateMoves = [] } = {}) {
  const evs = arr(traceEvents); const stones = new Map();
  evs.forEach((e, i) => {
    if (!e?.type || !e.target) return;
    const id = `${e.type}:${norm(e.target)}`;
    const s = stones.get(id) ?? { id, tool: e.type, target: norm(e.target), count: 0, lastOk: null, lastErrorSig: null, firstSeq: i };
    s.count++; s.lastOk = e.ok !== false; s.lastErrorSig = e.ok === false ? (e.errorSig ?? null) : null; s.lastSeq = i; stones.set(id, s);
  });
  const executed = [...stones.values()].sort((a, b) => a.firstSeq - b.firstSeq);
  const touched = new Set(executed.map((s) => s.target)); const uni = arr(universe).map(norm);
  const unexplored = uni.filter((u) => !touched.has(u));
  const readSet = new Set(executed.filter((s) => s.tool === 'read').map((s) => s.target));
  const moves = arr(candidateMoves).map((m, k) => {
    const tool = String(m?.tool ?? ''); const target = norm(m?.target);
    const kind = EDIT_TOOLS.has(tool) ? 'edit' : tool; const past = stones.get(`${kind}:${target}`);
    const deadEnd = past && past.lastOk === false && past.count >= 2;
    const blockedReason = EDIT_TOOLS.has(tool) && !readSet.has(target) ? 'UNREAD_BEFORE_EDIT' : deadEnd ? 'DEAD_END_REPEAT_FAILURE' : null;
    const base = { read_file: 1, read: 1, ask_user: 1, run_tests: 2, run_node_test: 2 }[tool] ?? (EDIT_TOOLS.has(tool) ? 3 : 2);
    const informative = !EDIT_TOOLS.has(tool) && !FINISH_TOOLS.has(tool);
    const initiative = uni.length && !uni.includes(target) && !touched.has(target) ? 'tenuki' : informative ? 'sente' : 'gote';
    return {
      id: m?.id ?? `m${k}`, tool, target,
      liberties: { available: blockedReason === null, blocked: blockedReason !== null, blockedReason, cost: base + (past?.count ?? 0) },
      posture: { rollbackable: !IRREVERSIBLE.test(tool), initiative, tight: Boolean(past?.lastOk) },
    };
  });
  return { executed, unexplored, moves, eventCount: evs.length };
}
const PREMISE = /应该没问题|应该是|默认|顺便|直接新建一个|肯定|一定是|显然|想必|不用(?:再)?(?:查|看|读|测)|没必要(?:再)?(?:查|看|读|测)|should be fine|obviously|assume/gi;
const CONCLUDE = /所以|已经(?:修好|搞定|没问题)|确定|搞定了|done|fixed/i;
const INERTIA = [
  [/新建(?:一个)?(?:文件|脚本|模块)|再写个新|new file/i, '又想新建文件'], [/加(?:一)?条(?:新)?规则|再加规则|add (?:a )?rule/i, '又想堆新规则'],
  [/删(?:掉|除)?工具|砍掉|截肢|阉割/, '又想删工具截肢'], [/换个(?:说法|词)|改(?:措辞|词)|reword/i, '改词不改眼'],
];
const NEW_FILE_TOOLS = new Set(['write_file', 'create_file', 'write_big_code']);
const GOALS = [
  [/别删|不要删|不删|不准删/, '别删', (t, r) => /delete|remove|rm_|drop/i.test(t) || /删除|删掉|删工具/.test(r)],
  [/不阉割|别阉割|不准阉割/, '不阉割', (t, r) => /阉割|截肢|精简掉|砍掉/.test(r)],
  [/做减法|别加新/, '做减法', (t, r) => NEW_FILE_TOOLS.has(t) || /新建(?:一个)?(?:文件|脚本|模块)|加(?:一)?条(?:新)?规则/.test(r)],
];
/** 对思维本身的 4 层自省（Sakshi Witness）：前提 / 框架惯性 / 卡顿别扭感 / 目标对齐。只读文本与事件流，纯函数。 */
export function auditOwnThinking(opts) {
  opts = opts && typeof opts === 'object' ? opts : {};
  const { reasoning = '', proposedAction = null, userGoal = '', traceEvents = [], priorActions = [] } = opts;
  const r = String(reasoning ?? ''); const g = String(userGoal ?? ''); const evs = arr(traceEvents);
  const pa = proposedAction && typeof proposedAction === 'object' ? proposedAction : {}; const tool = String(pa.tool ?? '');
  const target = pa.target === undefined ? null : norm(pa.target);
  const seen = [...evs, ...arr(priorActions)].filter((e) => e && typeof e === 'object');
  const hasEvidence = seen.some((e) => /^(read|verify|run|test)/.test(String(e.type ?? e.tool ?? '')));
  const hiddenPremises = [
    ...(r.match(PREMISE) ?? []).map((m) => `把推断当事实：「${m}」`),
    ...(CONCLUDE.test(r) && !hasEvidence ? ['下结论但没有任何 read/run/test 证据'] : []),
  ];
  const nf = NEW_FILE_TOOLS.has(tool) && /报错|失败|出错|问题|error|fail/i.test(r) && target && !seen.some((e) => norm(e.target) === target);
  const frameworkInertia = [...INERTIA.filter(([re]) => re.test(r)).map(([, why]) => why), ...(nf ? [`拟议动作 ${tool} 新建 ${target}`] : [])];
  const fails = trailing(evs, (e) => e?.ok === false); const le = evs.at(-1);
  const repeats = le?.target === undefined ? [] : trailing(evs, (e) => e?.type === le.type && norm(e.target) === norm(le.target));
  const sameFile = target !== null && repeats.length >= 2 && norm(le.target) === target;
  const stuckDetected = fails.length >= 2 || sameFile;
  const stuckDetail = fails.length >= 2 ? `连续失败 ${fails.length} 次仍在同一框架里打转` : `在 ${target} 上重复 ${repeats.length} 次`;
  const stuckFriction = { stuckDetected, evidence: stuckDetected ? [...new Set([...fails, ...(sameFile ? repeats : [])])] : [],
    detail: stuckDetected ? stuckDetail : '' };
  const goalAlignment = GOALS.filter(([re, , off]) => re.test(g) && off(tool, r)).map(([, name]) => `与红线「${name}」背离`);
  if (/先查再改/.test(g) && EDIT_TOOLS.has(tool) && target && !seen.some((e) => e.type === 'read' && norm(e.target) === target)) {
    goalAlignment.push('与红线「先查再改」背离：目标未读');
  }
  const blindSpotCount = [hiddenPremises, frameworkInertia, goalAlignment].filter((x) => x.length).length + Number(stuckDetected);
  const thinkingVerdict = frameworkInertia.length || goalAlignment.length || blindSpotCount >= 2
    ? 'REFRAME_BEFORE_ACTING' : blindSpotCount === 1 ? 'PAUSE_AND_VERIFY' : 'CLEAR';
  const suggestedReframe = thinkingVerdict === 'CLEAR' ? '' : [
    goalAlignment[0], frameworkInertia[0] && `${frameworkInertia[0]}：先查现有文件/规则能否改眼复用`,
    stuckDetected && `${stuckFriction.detail}：停下换路或问用户`, hiddenPremises[0] && `${hiddenPremises[0]}：先 read/run 取证`,
  ].filter(Boolean).join('；');
  const layers = { hiddenPremises, frameworkInertia, stuckFriction, goalAlignment };
  return { ok: true, layers, blindSpotCount, thinkingVerdict, suggestedReframe };
}
const sameMove = (a, b) => a.actionType === b.actionType && a.tool === b.tool && a.reason === b.reason && a.target === b.target;
/** C1–C6：只改一个眼；复发不许再加规则；证据只认 actionDiff.changed。 */
export function proposeEyeMutation(opts) {
  opts = opts && typeof opts === 'object' ? opts : {};
  const { issueKey, priorIssueHistory = [], currentEyes = DEFAULT_EYES, candidateEyeKey, newValue, pruneTarget = null } = opts;
  const { traceBefore = [], proposedAction = null, targetFiles = [], allowedScope = [] } = opts;
  const before = eyesOf(currentEyes);
  const repeat = arr(priorIssueHistory).some((h) => (h && typeof h === 'object' ? h.issueKey : h) === issueKey);
  if (!issueKey) return { ok: false, error: 'ISSUE_KEY_REQUIRED' };
  if (Array.isArray(candidateEyeKey) || (newValue && typeof newValue === 'object')) return { ok: false, error: 'ONE_EYE_PER_GAME', repeat };
  const bad = (error) => ({ ok: false, error, repeat });
  if (!candidateEyeKey || !(candidateEyeKey in DEFAULT_EYES)) return bad(repeat ? 'REPEAT_ISSUE_NO_MORE_RULES' : 'EYE_KEY_REQUIRED');
  if (!Number.isFinite(newValue) || newValue < 1 || newValue === before[candidateEyeKey]) return bad('INVALID_EYE_VALUE');
  const after = { ...before, [candidateEyeKey]: newValue }; const ctx = { targetFiles, allowedScope };
  const act = proposedAction ?? { tool: 'noop' };
  const mv = (eyes) => decideNextMove({ selfState: computeSelfState(traceBefore, { ...ctx, eyes }), proposedAction: act });
  const beforeMove = mv(before); const afterMove = mv(after); const changed = !sameMove(beforeMove, afterMove);
  return {
    ok: true, repeat, mutated: { key: candidateEyeKey, from: before[candidateEyeKey], to: newValue }, eyes: after,
    pruned: pruneTarget ? [pruneTarget] : [], actionDiff: { beforeMove, afterMove, changed }, effective: changed,
  };
}
