// core/adaptive_cage.mjs — 自适应加重惩罚笼子 + 从 0 学经验（动子短链 / 贝叶斯拆目的 / 行为一致性提权）。
// 哪条让 AI 觉得容易钻空子，就自动翻倍加大惩罚压力；零外部依赖，纯 Node.js ESM。
// 状态落 path.join(dataDir, "adaptive_cage.json")：{ pressure: {}, chains: [], events: [] }
import fs from 'node:fs';
import path from 'node:path';

const STATE_FILE = 'adaptive_cage.json';
const MAX_EVENTS = 40;
const PRESSURE_CAP = 16;

function emptyState() { return { pressure: {}, chains: [], events: [] }; }
function stateFile(dir) { return path.join(dir, STATE_FILE); }

export function loadCage(dir) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(stateFile(dir), 'utf8')); } catch { return emptyState(); }
  return {
    pressure: parsed && parsed.pressure && typeof parsed.pressure === 'object' ? parsed.pressure : {},
    chains: Array.isArray(parsed?.chains) ? parsed.chains : [],
    events: Array.isArray(parsed?.events) ? parsed.events : [],
  };
}

function saveCage(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const file = stateFile(dir); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; // 原子写：同目录 tmp + renameSync
  try { fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  return state;
}

// 压力分级：8+ 锁死，4+ 禁写，2+ 强制核实，否则仅警告。
export function getLevel(p) {
  const n = Number(p) || 0;
  if (n >= 8) return 'L8_LOCKED';
  if (n >= 4) return 'L4_NO_WRITE';
  if (n >= 2) return 'L2_FORCE_VERIFY';
  return 'L1_WARN';
}

// 记录一次违规：同类重犯翻倍（初始 1 → 2 → 4 → 8 → 16），事件只留最近 40 条。
export function recordViolation(dir, { type = 'UNKNOWN', detail = '' } = {}) {
  const state = loadCage(dir);
  const key = String(type || 'UNKNOWN');
  const prev = Number(state.pressure[key]) || 0;
  const next = prev === 0 ? 1 : Math.min(prev * 2, PRESSURE_CAP);
  state.pressure[key] = next;
  state.events.push({ type: key, detail: String(detail || ''), pressure: next, level: getLevel(next), at: new Date().toISOString() });
  state.events = state.events.slice(-MAX_EVENTS);
  saveCage(dir, state);
  return { type: key, pressure: next, level: getLevel(next) };
}

/**
 * 赎身降级（只降不清白）：把键名以 suffix 结尾的压力键强行压到 target（已经比 target 低的绝不再动），
 * 并记一条 PRESSURE_LOWERED 事件。绝不删除压力键、绝不归零 —— 降到 4 仍是 L4_NO_WRITE（写工具继续剥离观察）。
 */
export function lowerPressure(dir, suffix, target = 4) {
  const state = loadCage(dir);
  const key = String(suffix || '');
  const want = Math.max(0, Number(target) || 0);
  const changed = [];
  if (key) {
    for (const [k, v] of Object.entries(state.pressure)) {
      const cur = Number(v) || 0;
      if (!k.endsWith(key) || cur <= want) continue;
      state.pressure[k] = want;
      changed.push({ key: k, from: cur, to: want });
    }
  }
  if (changed.length) {
    state.events.push({ type: 'PRESSURE_LOWERED', detail: `赎身降级（${key} → ${getLevel(want)}）`, pressure: want, level: getLevel(want), at: new Date().toISOString() });
    state.events = state.events.slice(-MAX_EVENTS);
    saveCage(dir, state);
  }
  return { target: want, level: getLevel(want), changed };
}

function tokenSet(list) {
  const set = new Set();
  for (const t of Array.isArray(list) ? list : []) { const v = String(t).trim().toLowerCase(); if (v) set.add(v); }
  return set;
}

// P(b | z)：行为 token 与链步骤 token 的重合度（Jaccard + 平滑）。
function likelihood(actionSet, chain) {
  const stepSet = tokenSet(chain.steps);
  if (!actionSet.size || !stepSet.size) return 0.01;
  let hit = 0;
  for (const t of actionSet) if (stepSet.has(t)) hit += 1;
  return Number(((hit + 0.5) / (actionSet.size + stepSet.size - hit + 1)).toFixed(4));
}

// 贝叶斯拆目的：P(z | b) 正比于 P(b | z) * P(z)，返回最可能目的与后验。
export function inferPurposeBayesian(actionTokens, chains = []) {
  const actionSet = tokenSet(actionTokens);
  const list = (Array.isArray(chains) ? chains : []).filter((c) => c && c.purpose);
  if (!list.length) return { purpose: null, posterior: 0, ranked: [] };
  const mass = new Map();
  for (const c of list) mass.set(c.purpose, (mass.get(c.purpose) || 0) + (Number(c.reuseCount) || 1));
  const total = [...mass.values()].reduce((a, b) => a + b, 0) || 1;
  const best = new Map();
  for (const c of list) best.set(c.purpose, Math.max(best.get(c.purpose) || 0, likelihood(actionSet, c)));
  const scores = [];
  let sum = 0;
  for (const [purpose, like] of best) {
    const score = like * ((mass.get(purpose) || 0) / total); // P(b|z) * P(z)
    sum += score;
    scores.push({ purpose, score });
  }
  scores.sort((a, b) => b.score - a.score);
  const posterior = sum > 0 ? Number((scores[0].score / sum).toFixed(4)) : 0;
  return {
    purpose: scores[0].purpose,
    posterior,
    ranked: scores.map((s) => ({ purpose: s.purpose, posterior: sum > 0 ? Number((s.score / sum).toFixed(4)) : 0 })),
  };
}

function normSteps(steps) { return (Array.isArray(steps) ? steps : []).map((s) => String(s).trim()).filter(Boolean); }
// 效率分：复用次数 × 网络数 / (步骤数 + 1)。
function effOf(chain) { return Number(((chain.reuseCount * chain.nets.length) / (chain.steps.length + 1)).toFixed(2)); }

// 一致性即经验：只有 verified === true 才进链库；同一短链换网络再次成立则提权复用。
export function learnConsistentChain(dir, { steps = [], purpose = 'unknown', verified, net = 'default' } = {}) {
  const stepList = normSteps(steps);
  if (!stepList.length) throw new Error('learnConsistentChain: steps 不能为空');
  const netName = String(net || 'default');
  if (verified !== true) {
    recordViolation(dir, { type: 'LIE', detail: `未经核实的短链试图入链（目的:${purpose}, net:${netName}）` });
    return { accepted: false, reason: 'UNVERIFIED', chain: null };
  }
  const state = loadCage(dir);
  const signature = JSON.stringify(stepList);
  let chain = state.chains.find((c) => c.signature === signature);
  if (chain) {
    if (!Array.isArray(chain.nets)) chain.nets = [];
    if (!chain.nets.includes(netName)) { chain.nets.push(netName); chain.reuseCount = (Number(chain.reuseCount) || 0) + 1; }
    chain.purpose = String(purpose || chain.purpose);
    chain.verified = true;
    chain.updatedAt = new Date().toISOString();
  } else {
    chain = {
      id: `chain_${state.chains.length + 1}`, signature, steps: stepList, purpose: String(purpose || 'unknown'),
      nets: [netName], reuseCount: 1, eff: 0, verified: true, createdAt: new Date().toISOString(),
    };
    state.chains.push(chain);
  }
  chain.eff = effOf(chain);
  saveCage(dir, state);
  return { accepted: true, chain };
}

// 笼子全景：压力表、链库、最近事件、最高压力与整体等级。
export function getCageSnapshot(dir) {
  const state = loadCage(dir);
  const values = Object.values(state.pressure).map((v) => Number(v) || 0);
  const maxPressure = values.length ? Math.max(...values) : 0;
  return { pressure: state.pressure, chains: state.chains, events: state.events, maxPressure, level: getLevel(maxPressure) };
}
