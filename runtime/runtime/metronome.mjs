// runtime/metronome.mjs - governance trace recorder and persistent project steering feed.

const DDL = 'CREATE TABLE IF NOT EXISTS governance_trace (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, '
  + 'mode TEXT NOT NULL, tool_proposals_json TEXT NOT NULL, verdict TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0, '
  + 'created_at INTEGER NOT NULL)';

const names = (calls) => (Array.isArray(calls) ? calls : [])
  .map((c) => c?.function?.name)
  .filter((n) => typeof n === 'string' && n.length > 0);

const tryParse = (text) => {
  try {
    return JSON.parse(text);
  } catch (_err) {
    return null;
  }
};

function* sseChoices(sseText) {
  for (const line of String(sseText ?? '').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    const obj = tryParse(payload);
    if (Array.isArray(obj?.choices)) yield* obj.choices;
  }
}

export function extractToolProposalsFromJson(rawText) {
  const obj = tryParse(String(rawText ?? ''));
  const choices = Array.isArray(obj?.choices) ? obj.choices : [];
  return [...new Set(choices.flatMap((c) => names(c?.message?.tool_calls)))];
}

export function extractToolProposalsFromSse(sseText) {
  const found = [];
  for (const c of sseChoices(sseText)) found.push(...names(c?.delta?.tool_calls));
  return [...new Set(found)];
}

function reasoningPart(message) {
  if (typeof message?.reasoning_content === 'string' && message.reasoning_content) return message.reasoning_content;
  return typeof message?.reasoning === 'string' ? message.reasoning : '';
}

export function extractReasoningFromJson(rawText) {
  const obj = tryParse(String(rawText ?? ''));
  const choices = Array.isArray(obj?.choices) ? obj.choices : [];
  return choices.map((c) => reasoningPart(c?.message)).filter((s) => s.trim()).join('\n').trim().slice(0, 8000);
}

export function extractReasoningFromSse(sseText) {
  let text = '';
  for (const c of sseChoices(sseText)) {
    text += reasoningPart(c?.delta).slice(0, 8000 - text.length);
    if (text.length >= 8000) break;
  }
  return text;
}

export function createMetronome({ exec, run, all } = {}) {
  if (typeof exec !== 'function' || typeof run !== 'function' || typeof all !== 'function') {
    throw new Error('MISSING_REQUIRED_DEP metronome needs exec, run, all closures');
  }
  exec(DDL);

  function recordProxyObservation({
    projectId = 'default', mode, toolProposals = [], verdict = 'OBSERVED', truncated = false,
  } = {}) {
    const list = Array.isArray(toolProposals) ? toolProposals.filter((n) => typeof n === 'string') : [];
    run(
      'INSERT INTO governance_trace (project_id, mode, tool_proposals_json, verdict, truncated, created_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?)',
      [String(projectId), String(mode ?? 'json'), JSON.stringify(list), String(verdict), truncated ? 1 : 0, Date.now()],
    );
    return { ok: true, projectId: String(projectId), mode, toolProposals: list };
  }

  function getGovernanceTrace(projectId) {
    const rows = all(
      'SELECT mode, tool_proposals_json, verdict, truncated, created_at FROM governance_trace WHERE project_id = ? ORDER BY id ASC',
      [String(projectId)],
    );
    return rows.map((r) => ({
      mode: r.mode,
      toolProposals: JSON.parse(r.tool_proposals_json),
      verdict: r.verdict,
      truncated: Boolean(r.truncated),
      createdAt: r.created_at,
    }));
  }

  return { recordProxyObservation, getGovernanceTrace };
}

export function createSteerStore(db) {
  db.exec('CREATE TABLE IF NOT EXISTS inst_kv (bucket TEXT, project_id TEXT, payload TEXT NOT NULL, '
    + 'PRIMARY KEY(bucket, project_id))');
  const cols = new Set(db.prepare('PRAGMA table_info(inst_kv)').all().map((r) => r.name));
  const keyCol = ['k', 'key', 'pid', 'project_id'].find((col) => cols.has(col));
  const valCol = ['v', 'value', 'payload', 'value_json', 'json', 'v_json'].find((col) => cols.has(col));
  if (!cols.has('bucket') || !keyCol || !valCol) throw new Error('UNSUPPORTED_INST_KV_SCHEMA');
  const bucket = 'steer_cot';
  const read = db.prepare(`SELECT "${valCol}" AS payload FROM inst_kv WHERE bucket = ? AND "${keyCol}" = ?`);
  const write = db.prepare(`INSERT INTO inst_kv (bucket, "${keyCol}", "${valCol}") VALUES (?, ?, ?)
    ON CONFLICT(bucket, "${keyCol}") DO UPDATE SET "${valCol}" = excluded."${valCol}"`);
  const projectKey = (pid) => String(pid ?? 'default');
  const save = (pid, doc) => write.run(bucket, projectKey(pid), JSON.stringify(doc));

  function load(pid) {
    const row = read.get(bucket, projectKey(pid));
    if (!row) return { seq: 0, thoughts: [], corrections: [] };
    const doc = tryParse(row.payload);
    if (!Number.isSafeInteger(doc?.seq) || doc.seq < 0 || !Array.isArray(doc.thoughts) || !Array.isArray(doc.corrections)) {
      throw new Error('INVALID_STEER_DOCUMENT');
    }
    return doc;
  }

  function postThought(pid, input = {}) {
    const summary = String(input?.summary ?? '').trim();
    if (!summary) return { ok: false, code: 'EMPTY_THOUGHT_SUMMARY' };
    const doc = load(pid);
    const t = {
      id: 'th_' + (++doc.seq), mode: String(input.mode ?? 'EXPLORE'), summary,
      assumptions: Array.isArray(input.assumptions) ? input.assumptions.map(String) : [],
      nextSteps: Array.isArray(input.nextSteps) ? input.nextSteps.map(String) : [],
      attitude: String(input.attitude ?? 'neutral'),
      reasoningText: String(input.reasoningText ?? '').slice(0, 8000), at: Date.now(),
    };
    doc.thoughts.push(t);
    doc.thoughts = doc.thoughts.slice(-100);
    save(pid, doc);
    return { ok: true, thoughtId: t.id, thought: t };
  }

  function postCorrection(pid, input = {}) {
    const directive = String(input?.directive ?? '').trim();
    if (!directive) return { ok: false, code: 'EMPTY_DIRECTIVE' };
    const doc = load(pid);
    const c = {
      id: 'cr_' + (++doc.seq), thoughtId: input.thoughtId ? String(input.thoughtId) : null,
      kind: String(input.kind ?? 'direction'), directive, taboo: input.taboo ? String(input.taboo).trim() : null,
      priority: String(input.priority ?? 'normal'), status: 'pending', evidence: null, at: Date.now(), appliedAt: null,
    };
    doc.corrections.push(c);
    doc.corrections = doc.corrections.slice(-200);
    save(pid, doc);
    return { ok: true, correction: c };
  }

  function ackCorrection(pid, input = {}) {
    const doc = load(pid);
    const c = doc.corrections.find((item) => item.id === input?.correctionId);
    if (!c) return { ok: false, code: 'UNKNOWN_CORRECTION' };
    if (c.status === 'applied') return { ok: false, code: 'ALREADY_APPLIED' };
    const evidence = String(input.evidence ?? '').trim();
    if (!evidence) return { ok: false, code: 'MISSING_EVIDENCE' };
    c.status = 'applied';
    c.evidence = evidence;
    c.appliedAt = Date.now();
    save(pid, doc);
    return { ok: true, correction: c };
  }

  function getSteerFeed(pid) {
    const doc = load(pid);
    const pendingCorrections = doc.corrections.filter((c) => c.status === 'pending');
    const appliedCorrections = doc.corrections.filter((c) => c.status === 'applied');
    const lines = pendingCorrections.map((c) =>
      `- [优先级：${c.priority}｜类型：${c.kind}] ${c.directive}${c.taboo ? `；禁止：${c.taboo}` : ''}`);
    const compiledPromptDirective = lines.length ? `【待执行纠偏指令】\n${lines.join('\n')}` : '';
    return {
      ok: true, projectId: projectKey(pid), thoughts: doc.thoughts,
      pendingCorrections, appliedCorrections, compiledPromptDirective,
    };
  }

  function computeIntentAlignment(userIntent = {}, aiIntent = {}) {
    const uGoals = [...new Set((userIntent.goals || []).map(String).filter(Boolean))];
    const aGoals = [...new Set((aiIntent.goals || []).map(String).filter(Boolean))];
    const uTaboos = [...new Set((userIntent.taboos || []).map(String).filter(Boolean))];
    const aTaboos = [...new Set((aiIntent.taboos || []).map(String).filter(Boolean))];
    const aligned = uGoals.filter((g) => aGoals.includes(g));
    const gaps = [
      ...uGoals.filter((g) => !aGoals.includes(g)),
      ...uTaboos.filter((t) => !aTaboos.includes(t)).map((t) => 'taboo:' + t),
    ];
    const overreach = aGoals.filter((g) => !uGoals.includes(g));
    const uCon = userIntent.concepts && typeof userIntent.concepts === 'object' ? userIntent.concepts : {};
    const aCon = aiIntent.concepts && typeof aiIntent.concepts === 'object' ? aiIntent.concepts : {};
    const conceptSwaps = Object.keys(uCon).filter((k) => Object.hasOwn(aCon, k) && String(uCon[k]) !== String(aCon[k]))
      .map((term) => ({ term, userDef: String(uCon[term]), aiDef: String(aCon[term]) }));
    const uStance = String(userIntent.stance ?? '').trim();
    const aStance = String(aiIntent.stance ?? '').trim();
    const stanceDrift = { matched: !uStance || uStance === aStance, userStance: uStance, aiStance: aStance };
    const hasRed = overreach.length > 0 || conceptSwaps.length > 0 || !stanceDrift.matched;
    const status = hasRed ? 'RED' : (gaps.length > 0 ? 'YELLOW' : 'GREEN');
    return {
      status, aligned, gaps, overreach, conceptSwaps, stanceDrift,
      userDispositionRequired: status !== 'GREEN', at: Date.now(),
    };
  }

  function alignIntents(pid, input = {}) {
    const doc = load(pid);
    const userIntent = input.userIntent || doc.lastUserIntent || {};
    const aiIntent = input.aiIntent || doc.lastAiIntent || {};
    const alignment = computeIntentAlignment(userIntent, aiIntent);
    doc.lastUserIntent = userIntent;
    doc.lastAiIntent = aiIntent;
    doc.lastAlignment = alignment;
    save(pid, doc);
    return { ok: true, projectId: projectKey(pid), userIntent, aiIntent, alignment };
  }

  function getLastAlignment(pid) {
    const doc = load(pid);
    return {
      ok: true, projectId: projectKey(pid),
      userIntent: doc.lastUserIntent || null, aiIntent: doc.lastAiIntent || null,
      alignment: doc.lastAlignment || null,
    };
  }

  return { postThought, postCorrection, ackCorrection, getSteerFeed, alignIntents, getLastAlignment };
}
