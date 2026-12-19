// runtime/metronome.mjs - governance trace recorder for proxy exchanges. Receives restricted SQL closures only, never a db handle.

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

export function extractToolProposalsFromJson(rawText) {
  const obj = tryParse(String(rawText ?? ''));
  const choices = Array.isArray(obj?.choices) ? obj.choices : [];
  return [...new Set(choices.flatMap((c) => names(c?.message?.tool_calls)))];
}

export function extractToolProposalsFromSse(sseText) {
  const found = [];
  for (const line of String(sseText ?? '').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    const obj = tryParse(payload);
    const choices = Array.isArray(obj?.choices) ? obj.choices : [];
    for (const c of choices) found.push(...names(c?.delta?.tool_calls));
  }
  return [...new Set(found)];
}

export function createMetronome({ exec, run, all } = {}) {
  if (typeof exec !== 'function' || typeof run !== 'function' || typeof all !== 'function') {
    throw new Error('MISSING_REQUIRED_DEP metronome needs exec, run, all closures');
  }
  exec(DDL);

  function recordProxyObservation({ projectId = 'default', mode, toolProposals = [], verdict = 'OBSERVED', truncated = false } = {}) {
    const list = Array.isArray(toolProposals) ? toolProposals.filter((n) => typeof n === 'string') : [];
    run(
      'INSERT INTO governance_trace (project_id, mode, tool_proposals_json, verdict, truncated, created_at) VALUES (?, ?, ?, ?, ?, ?)',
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
