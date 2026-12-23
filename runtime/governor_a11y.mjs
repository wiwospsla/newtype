// runtime/governor_a11y.mjs - projects a free-form UI command into a deterministic A11y-IR node tree.

export function safeNodeId(prefix, raw) {
  const clean = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  const p = clean(prefix) || 'node';
  const r = clean(raw);
  return r ? `${p}-${r}` : p;
}

export function parseUiCommand(raw) {
  const text = String(raw ?? '').trim();
  const first = text.indexOf(':');
  if (first < 0) return { ok: false, code: 'BAD_COMMAND' };
  const name = text.slice(0, first);
  const rest = text.slice(first + 1);
  if (name === 'run_task') {
    const cut = rest.indexOf(':');
    const projectId = (cut < 0 ? rest : rest.slice(0, cut)).trim();
    const goal = cut < 0 ? '' : rest.slice(cut + 1).trim();
    return projectId ? { ok: true, command: name, projectId, goal } : { ok: false, code: 'BAD_COMMAND' };
  }
  const arg = rest.trim();
  if (!arg) return { ok: false, code: 'BAD_COMMAND' };
  if (name === 'ingest_repo') return { ok: true, command: name, rootDir: arg };
  if (name === 'snapshot') return { ok: true, command: name, projectId: arg };
  return { ok: false, code: 'UNKNOWN_COMMAND' };
}

const node = (id, role, name, state, value, actions) => ({ id, role, name, state, value, actions });

function repoNodes(projectId, rootDir, repoResult) {
  const count = Array.isArray(repoResult?.files) ? repoResult.files.length : (repoResult?.fileCount ?? null);
  const state = repoResult ? (repoResult.ok === false ? 'error' : 'done') : 'ready';
  const summary = repoResult?.code ?? (count === null ? '' : `${count} files`);
  return [
    node(safeNodeId('repo-root', rootDir), 'textbox', 'Repository root', 'readonly', String(rootDir), []),
    node(safeNodeId('repo-ingest', projectId), 'button', 'Ingest repository', state, count === null ? '' : String(count), ['ingest']),
    node(safeNodeId('repo-result', projectId), 'status', 'Ingest result', state, summary, []),
  ];
}

function taskNodes(projectId, goal) {
  return [
    node(safeNodeId('task-project', projectId), 'textbox', 'Project', 'readonly', String(projectId), []),
    node(safeNodeId('task-goal', goal || projectId), 'textbox', 'Goal', goal ? 'filled' : 'empty', String(goal), ['edit']),
    node(safeNodeId('task-run', projectId), 'button', 'Run task', goal ? 'enabled' : 'disabled', '', goal ? ['run'] : []),
    node(safeNodeId('task-log', projectId), 'log', 'Task events', 'idle', '', []),
  ];
}

function snapshotNodes(projectId, snapshot) {
  const rev = snapshot?.revision ?? 0;
  const open = Array.isArray(snapshot?.state?.openResiduals) ? snapshot.state.openResiduals : [];
  return [
    node(safeNodeId('snap-revision', projectId), 'status', 'Revision', snapshot ? 'loaded' : 'empty', String(rev), ['refresh']),
    node(safeNodeId('snap-residuals', projectId), 'list', 'Open residuals', open.length ? 'open' : 'clear', String(open.length), []),
    ...open.map((id) => node(safeNodeId('residual', id), 'listitem', String(id), 'open', String(id), ['resolve'])),
  ];
}

const READ_ONLY = ['read_state', 'run_diagnostics'];
const WRITE_OPS = ['write_state', 'submit_delivery', 'run_task'];

// Four human-readable elements per node: current state, allowed/forbidden, required evidence, liability consequence.
export function deriveFourElements({ esbLocked = false, sopFrozen = false, yellowListed = false } = {}) {
  if (esbLocked) {
    return {
      currentState: 'ESB_LOCKED',
      allowedAndForbidden: { allowed: [...READ_ONLY, 'clear_lock_with_audit'], forbidden: WRITE_OPS },
      requiredEvidence: ['ESB.LOCK release order signed by the human owner', 'chain audit receipt proving the crisis cause was cleared'],
      liabilityConsequence: 'A write under ESB lock is recorded against the acting node; the lock release owner carries liability.',
    };
  }
  if (sopFrozen) {
    return {
      currentState: 'SOP_FROZEN',
      allowedAndForbidden: { allowed: [...READ_ONLY, 'submit_unfreeze_evidence'], forbidden: WRITE_OPS },
      requiredEvidence: ['veto root-cause report', 'fix verification result', 'independent reviewer sign-off', 'human owner approval'],
      liabilityConsequence: 'Delivery while FROZEN is charged to the submitting node; unfreezing without all four proofs, to the approver.',
    };
  }
  if (yellowListed) {
    return {
      currentState: 'YELLOW_LISTED',
      allowedAndForbidden: { allowed: [...READ_ONLY, 'submit_remediation_plan'], forbidden: ['submit_delivery'] },
      requiredEvidence: ['remediation plan with evidence references'],
      liabilityConsequence: 'The yellow-listed node bears the consequence of further misses; escalation goes to its owner.',
    };
  }
  return {
    currentState: 'NORMAL_READY',
    allowedAndForbidden: { allowed: [...READ_ONLY, ...WRITE_OPS], forbidden: ['bypass_gate', 'mutate_reference_goal'] },
    requiredEvidence: ['traceId and verifier for every action'],
    liabilityConsequence: 'An action without evidence is refused and the proposing node answers for the omission.',
  };
}

const txt = (v) => (v === undefined || v === null || v === '' ? '未知' : String(v));
const txtList = (arr) => (Array.isArray(arr) && arr.length > 0 ? arr.map((x) => String(x)).join('、') : '无');
const channelLine = (name, c) => {
  if (!c) return `  - ${name} 通道：未知（无证据，不伪造通过）`;
  if (name === 'O') return `  - O 通道：${c.breached ? '存在漂移缺口' : '未见漂移'}（最大漂移=${txt(c.maxDrift)}，容差=${txt(c.tolerance)}）`;
  if (name === 'C') return `  - C 通道：${c.breached ? '存在未闭合隐性义务' : '未见缺口'}（缺口：${txtList(c.missingH)}）`;
  return `  - 自知通道：${c.breached ? '存在未验证能力' : '未见缺口'}（未验证：${txtList(c.unverified)}）`;
};

// Plain-Chinese 8-section report built purely from authoritative live state; missing evidence stays 未知.
export function buildChineseReportTxt({
  projectId = 'default', snapshot = null, governance = {}, vitality = {}, residual = null,
  maturity = null, brief = null, attention = null,
} = {}) {
  const state = snapshot?.state ?? {};
  const openResiduals = Array.isArray(state.openResiduals) ? state.openResiduals : [];
  const channels = residual?.channels ?? {};
  const overall = txt(vitality?.overall);
  const overallLabel = overall === '未知' ? '未知'
    : (Number(overall) >= 70 ? `${overall}（健康）` : (Number(overall) >= 40 ? `${overall}（偏低，需盯紧）` : `${overall}（告警）`));
  const openDebts = Array.isArray(attention?.openDebts) ? attention.openDebts : [];
  const drift = attention?.baselineDrift ?? brief?.baselineDrift ?? null;
  const conf = attention?.epistemicConfidence ?? brief?.epistemicConfidence ?? null;
  const matLabel = maturity?.label ? `${maturity.label}（缺口 ${maturity.gapCount ?? 0} 项）` : '未知';
  const unverified = Array.isArray(channels?.selfCognition?.unverified) ? channels.selfCognition.unverified : [];
  const residualBlocked = residual?.ok === false || openResiduals.length > 0;
  const driftBlocked = Boolean(drift?.drifted);
  const briefBlocked = Boolean(brief?.autoBlocked || (brief?.attentionLevel && brief.attentionLevel !== 'GREEN'));
  const needsAction = residualBlocked || driftBlocked || briefBlocked || openDebts.length > 0 || unverified.length > 0;
  const blockers = [];
  if (openResiduals.length > 0) blockers.push(`未闭合残差：${txtList(openResiduals)}`);
  if (unverified.length > 0) blockers.push(`未验证能力：${txtList(unverified)}`);
  if (driftBlocked) blockers.push(`基线漂移（得分=${txt(drift.driftScore)}，缺禁忌：${txtList(drift.missingTaboos)}）`);
  if (openDebts.length > 0) blockers.push(`挂起长程欠账：${openDebts.map((d) => d.taskId || d.title || '未命名').join('、')}`);
  if (brief?.autoBlocked) blockers.push(`监督官简报亮红灯（等级=${txt(brief.attentionLevel)}，已阻断静默交付）`);
  const nextStep = needsAction
    ? `暂不可报“全部正常”，请优先处理：${blockers.length > 0 ? blockers.join('；') : '检查三通道缺口'}。`
    : '当前无未闭合残差、无基线漂移、无挂起欠账，可继续按原始愿望推进。';
  const lines = [
    `NewType v3 八节中文汇报（项目：${txt(projectId)}）`,
    '',
    '1. 原始愿望',
    `  ${txt(state.rootGoal)}`,
    '',
    '2. 现状格局',
    `  当前版本：${txt(snapshot?.revision ?? 0)}；急停锁：${governance?.esbLocked === true ? '是' : '否'}；` +
      `SOP 冻结：${governance?.sopFrozen === true ? '是' : '否'}；黄榜隔离：${governance?.yellowListed === true ? '是' : '否'}。`,
    `  成熟度：${matLabel}；监督官简报：${txt(brief?.attentionLevel ?? '未接入')}；认知置信度：${conf ? `${conf.level}（${conf.score}）` : '未知'}。`,
    '',
    '3. 隐性坑',
    `  尚未闭合的隐性义务（残差）：${txtList(openResiduals)}`,
    `  挂起长程欠账（共 ${openDebts.length} 项）：${openDebts.length > 0 ? openDebts.map((d) => `${d.taskId}（${d.status}）`).join('、') : '无'}`,
    '',
    '4. 关键急所',
    `  需要优先处理：${blockers.length > 0 ? blockers.join('；') : '暂无登记在案的阻塞项'}`,
    '',
    '5. 处理方案',
    '  先复核原始愿望与 t0 基线锚点，小步提交可撤销的修改，再依据真实状态重新核验；不静默删除原始数据。',
    '',
    '6. 真实成果',
    `  已提交版本数：${txt(snapshot?.revision ?? 0)}；制度能动度：${overallLabel}；派生等级：${matLabel}`,
    '',
    '7. 缩水与剩余风险',
    `  项目未闭合残差：${txtList(openResiduals)}`,
    `  三通道残差核验（总体通过=${residual ? (residual.ok ? '是' : '否') : '未知'}）：`,
    channelLine('O', channels.O),
    channelLine('C', channels.C),
    channelLine('selfCognition', channels.selfCognition),
    '  说明：以上缺口如实列出，未用平均分或固定满分掩盖。',
    '',
    '8. 撤销与下一步',
    '  撤销：可通过已保存的快照回滚最近一次配置修改，撤销只恢复配置，不删除用户数据。',
    `  下一步：${nextStep}`,
  ];
  return lines.join('\n') + '\n';
}

const MOLD_TOOLS = {
  operations: ['snapshot', 'treasury'],
  diagnose: ['chain_audit', 'residual'],
  wish_ledger: ['wish_preview', 'snapshot'],
};

// Living mold: maps an intent/viewpoint to a frozen, reopenable tool shape; required tools stay un-filtered.
export function modulateLivingMold({
  intent = 'general', viewpoint = 'understand', availableTools = [], expiresAt = null, maxMismatches = 2, now = Date.now(),
} = {}) {
  const moldId = `mold:${intent}:${viewpoint}`;
  const requiredToolIds = [...(MOLD_TOOLS[intent] ?? ['snapshot'])];
  const tools = (Array.isArray(availableTools) ? availableTools : []).filter((t) => t && t.enabled !== false);
  return Object.freeze({
    moldId,
    mappingCondition: Object.freeze({ intent, viewpoint }),
    tools: Object.freeze(tools),
    requiredToolIds: Object.freeze(requiredToolIds),
    reopenTrigger: Object.freeze({ maxMismatches, expiresAt }),
    createdAt: now,
  });
}

// Collects every reopen reason (intent drift, missing required tool, mismatch threshold, expiry).
export function evaluateMoldReopen(mold, { currentIntent, availableTools = [], mismatchCount = 0, now = Date.now() } = {}) {
  const reasons = [];
  if (currentIntent !== mold?.mappingCondition?.intent) reasons.push('INTENT_CHANGED');
  const enabledSet = new Set();
  for (const t of Array.isArray(availableTools) ? availableTools : []) {
    if (typeof t === 'string') enabledSet.add(t);
    else if (t && t.enabled !== false && t.id !== undefined && t.id !== null) enabledSet.add(t.id);
  }
  if ((mold?.requiredToolIds ?? []).some((req) => !enabledSet.has(req))) reasons.push('REQUIRED_TOOL_UNAVAILABLE');
  const maxMismatches = mold?.reopenTrigger?.maxMismatches ?? 1;
  if (Number.isFinite(mismatchCount) && mismatchCount >= maxMismatches) reasons.push('MISMATCH_THRESHOLD_REACHED');
  const expiresAt = mold?.reopenTrigger?.expiresAt;
  if (Number.isFinite(expiresAt) && now >= expiresAt) reasons.push('MOLD_EXPIRED');
  return { reopen: reasons.length > 0, reasons };
}

export function projectA11yIr({
  command, projectId = 'demo', goal = '', rootDir = '', snapshot = null, repoResult = null, governanceState = {},
} = {}) {
  let nodes;
  if (command === 'ingest_repo') nodes = repoNodes(projectId, rootDir, repoResult);
  else if (command === 'run_task') nodes = taskNodes(projectId, goal);
  else if (command === 'snapshot') nodes = snapshotNodes(projectId, snapshot);
  else nodes = [node(safeNodeId('unknown', command), 'alert', 'Unknown command', 'error', String(command ?? ''), [])];
  const fourElements = deriveFourElements(governanceState ?? {});
  nodes = nodes.map((n) => ({ ...n, fourElements: { ...fourElements } }));
  return { schemaVersion: 2, command, projectId, landmarks: ['banner', 'form', 'main'], nodes };
}
