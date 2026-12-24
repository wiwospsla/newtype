// runtime/agent_loop.mjs - Real executable Agent Loop (LLM <-> Local Tools <-> Grounded Feedback).
// Zero external dependencies; strict <= 220L, <= 140 cols, no raw newline split, no empty catch.

import fs from 'node:fs';
import path from 'node:path';
import { ingestMetabolicEvents } from './metabolic_intake.mjs';
import {
  walkList, searchCode, readSlice, runSafeCheck, proposePatch, applyStagedPatchWithRollback,
} from './agent_tools.mjs';

export { applyStagedPatchWithRollback };

const DEFAULT_MAX_STEPS = 5;
const SYSTEM_PROMPT = [
  '你是 NewType v3 的外置一线工程师执行核（遵循铁桩协议 IRONPILE）。',
  '你必须只输出一个合法 JSON 对象，不要 markdown 代码围栏，不要多余解释。',
  '可用 action（严格选一）：',
  '1) {"action":"list_files","dir":"runtime","thought":"..."}',
  '2) {"action":"search_code","query":"关键词","dir":"runtime","thought":"..."}',
  '3) {"action":"read_file","path":"runtime/xxx.mjs","startLine":1,"maxLines":80,"thought":"..."}',
  '4) {"action":"run_check","check":"inventory_gate|arch_fitness|institution_gate|ironpile_check|node_test",',
  '    "testPath":"tests/xxx.test.mjs","thought":"..."}',
  '5) {"action":"propose_patch","path":"相对路径","oldText":"精确原文","newText":"替换文本","thought":"..."}',
  '6) {"action":"finish","summary":"基于已获证据的结论","residuals":["未验证或剩余问题"],"thought":"..."}',
  '7) {"action":"ask_human","question":"具体卡点与需要拍板的选项","residuals":["..."],"thought":"..."}',
  '铁律：没跑过工具拿回真实退出码/原文前，禁止声称完成；找不到就如实说。',
].join('\n');

function parseActionJson(rawText) {
  const txt = String(rawText || '').trim();
  const stripped = txt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return { ok: true, obj: JSON.parse(stripped) };
  } catch {
    const m = stripped.match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, code: 'NON_JSON_ACTION', raw: stripped.slice(0, 220) };
    try {
      return { ok: true, obj: JSON.parse(m[0]) };
    } catch {
      return { ok: false, code: 'INVALID_JSON_ACTION', raw: stripped.slice(0, 220) };
    }
  }
}

function resolveLlmConfig(override = {}) {
  const baseUrl = String(override.baseUrl || process.env.NT_AGENT_BASE_URL || process.env.OPENSKYDIVE_API_BASE || '')
    .trim().replace(/\/+$/, '');
  const model = String(override.model || process.env.NT_AGENT_MODEL || process.env.OPENSKYDIVE_MODEL || '').trim();
  const apiKey = String(override.apiKey || process.env.NT_AGENT_API_KEY || process.env.OPENSKYDIVE_API_KEY || '').trim();
  return { baseUrl, model, apiKey };
}

async function defaultCallLlm({ baseUrl, model, apiKey, messages }) {
  const endpoint = baseUrl.endsWith('/v1') ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, temperature: 0.2 }),
    signal: AbortSignal.timeout(45_000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`LLM_HTTP_${resp.status}: ${text.slice(0, 200)}`);
  const data = JSON.parse(text);
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('LLM_EMPTY_CONTENT');
  return { content: String(content), usage: data?.usage || null };
}

function persistRun(dataDir, record) {
  if (!dataDir) return;
  const file = path.join(dataDir, 'agent_runs.json');
  fs.mkdirSync(dataDir, { recursive: true });
  let list = [];
  if (fs.existsSync(file)) {
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
  }
  list.push(record);
  fs.writeFileSync(file, JSON.stringify(list.slice(-20), null, 2), 'utf8');
}

export function listAgentRuns(dataDir) {
  if (!dataDir) return [];
  const file = path.join(dataDir, 'agent_runs.json');
  if (!fs.existsSync(file)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list.slice().reverse() : [];
  } catch {
    return [];
  }
}

export async function dispatchAgentRoute({ method, p, req, input, dataDir, repoRoot, sendJson, res }) {
  if (method === 'GET' && p === '/api/agent/runs') {
    const runs = listAgentRuns(dataDir);
    sendJson(res, 200, { ok: true, count: runs.length, runs });
    return true;
  }
  if (method === 'POST' && p === '/api/agent/apply-patch') {
    const runs = listAgentRuns(dataDir);
    const run = runs.find((r) => r.runId === String(input?.runId || '')) || null;
    const idx = Math.max(0, Number(input?.patchIndex) || 0);
    const patch = run?.stagedPatches?.[idx] || input?.patch || null;
    const out = await applyStagedPatchWithRollback(repoRoot, patch, {
      checkName: String(input?.check || 'arch_fitness'),
      testPath: String(input?.testPath || ''),
    });
    sendJson(res, out.ok ? 200 : (out.code === 'PATCH_ROLLED_BACK' ? 409 : 400), out);
    return true;
  }
  if (method === 'POST' && p === '/api/agent/run') {
    const out = await runAgentLoop({
      goal: input?.goal ?? input?.task ?? '',
      repoRoot,
      dataDir,
      maxSteps: input?.maxSteps,
      applyPatch: Boolean(input?.applyPatch),
      llm: {
        baseUrl: input?.baseUrl || '',
        model: input?.model || '',
        apiKey: req?.headers?.['x-agent-key'] || input?.apiKey || '',
      },
    });
    sendJson(res, out.code === 'EMPTY_GOAL' || out.code === 'MISSING_LLM_CONFIG' ? 400 : 200, out);
    return true;
  }
  return false;
}

export async function runAgentLoop({
  goal = '',
  repoRoot,
  dataDir = null,
  maxSteps = DEFAULT_MAX_STEPS,
  applyPatch = false,
  llm = {},
  callLlmFn = null,
} = {}) {
  const cleanGoal = String(goal || '').trim();
  if (!cleanGoal) return { ok: false, code: 'EMPTY_GOAL' };
  const cfg = resolveLlmConfig(llm);
  const caller = callLlmFn || defaultCallLlm;
  if (!callLlmFn && (!cfg.baseUrl || !cfg.model || !cfg.apiKey)) {
    return { ok: false, code: 'MISSING_LLM_CONFIG', need: ['baseUrl', 'model', 'apiKey'] };
  }
  const stepsCap = Math.max(1, Math.min(8, Number(maxSteps) || DEFAULT_MAX_STEPS));
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `目标：${cleanGoal}\n允许最大步数：${stepsCap}\napplyPatch：${Boolean(applyPatch)}` },
  ];
  const trace = [];
  const stagedPatches = [];
  let status = 'max_steps_reached';
  let summary = '';
  let residuals = [];
  let question = null;
  let fedFailures = 0;

  for (let step = 1; step <= stepsCap; step += 1) {
    let reply;
    try {
      reply = await caller({ ...cfg, messages });
    } catch (err) {
      status = 'llm_error';
      summary = String(err?.message || err);
      residuals.push('LLM 调用失败，未完成任务');
      break;
    }
    const parsed = parseActionJson(reply.content);
    if (!parsed.ok) {
      trace.push({ step, action: 'parse_error', ok: false, code: parsed.code });
      messages.push({ role: 'assistant', content: String(reply.content).slice(0, 800) });
      messages.push({ role: 'user', content: `解析失败(${parsed.code})，请严格只返回一个合法 JSON action。` });
      continue;
    }
    const act = parsed.obj || {};
    const name = String(act.action || '').trim();
    if (name === 'finish') {
      status = 'finished';
      summary = String(act.summary || '').trim();
      residuals = Array.isArray(act.residuals) ? act.residuals.map(String).slice(0, 8) : [];
      trace.push({ step, action: 'finish', ok: true, thought: String(act.thought || '').slice(0, 140) });
      break;
    }
    if (name === 'ask_human') {
      status = 'needs_human';
      question = String(act.question || '').trim();
      residuals = Array.isArray(act.residuals) ? act.residuals.map(String).slice(0, 8) : [];
      trace.push({ step, action: 'ask_human', ok: true, question });
      break;
    }
    let result;
    if (name === 'list_files') result = walkList(repoRoot, act.dir || '.');
    else if (name === 'search_code') result = searchCode(repoRoot, act.query, act.dir || '.');
    else if (name === 'read_file') result = readSlice(repoRoot, act.path, act.startLine, act.maxLines);
    else if (name === 'run_check') result = await runSafeCheck(repoRoot, act.check, act.testPath);
    else if (name === 'propose_patch') {
      result = proposePatch(repoRoot, {
        relPath: act.path, oldText: act.oldText, newText: act.newText, applyPatch,
      });
      if (result.ok) stagedPatches.push(result);
    } else {
      result = { ok: false, code: 'UNKNOWN_ACTION', action: name };
    }
    // Feed ONLY real executed check failures (with numeric exitCode) into metabolic_intake.
    if (name === 'run_check' && result.ok === false && typeof result.exitCode === 'number' && dataDir) {
      const fed = ingestMetabolicEvents({
        dataDir,
        events: [{
          source: /gate/i.test(String(act.check)) ? 'gate_violation' : 'test_fail',
          symptom: `agent_loop check=${act.check} exit=${result.exitCode}: ${String(result.stderr || result.stdout).slice(0, 120)}`,
          evidenceRef: `agent_loop:${act.check}#step=${step}#exit=${result.exitCode}`,
          verified: true,
        }],
      });
      if (fed.acceptedCount > 0) fedFailures += fed.acceptedCount;
    }
    trace.push({
      step, action: name, ok: Boolean(result.ok),
      thought: String(act.thought || '').slice(0, 140),
      target: act.path || act.check || act.query || act.dir || null,
      exitCode: result.exitCode ?? null,
      code: result.code || null,
    });
    messages.push({ role: 'assistant', content: JSON.stringify(act).slice(0, 1200) });
    messages.push({ role: 'user', content: `TOOL_RESULT(${name}): ${JSON.stringify(result).slice(0, 4200)}` });
  }

  const record = {
    ok: status === 'finished',
    schema: 'newtype.agent_loop_run.v1',
    runId: `run_${Date.now()}`,
    at: new Date().toISOString(),
    goal: cleanGoal,
    model: cfg.model || 'injected_test_llm',
    status,
    stepsUsed: trace.length,
    stepsCap,
    applyPatch: Boolean(applyPatch),
    summary,
    question,
    residuals,
    stagedPatches,
    fedFailures,
    trace,
  };
  persistRun(dataDir, record);
  return record;
}
