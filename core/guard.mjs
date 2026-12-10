// core/guard.mjs — 零外部依赖纯 Node.js ESM
// 泡桥原文核验 + 抓屁话 + 剥权降级 + 同错3次指纹封禁 + Fail-Closed 熔断 + 非对称防刷分奖励
//
// 硬防越狱硬化补丁（5 条，与 Claude 审校后落地）：
//   ① 防空输出/交白卷逃检：replyText 为空或仅空白 -> EMPTY_OUTPUT，扣 25 分直接拦（绝不当无违规放行）
//   ② 防同义词绕过正则（白名单举证优先）：requireEvidence=true 或处于 PROBATION 时，claims 为空即 UNVERIFIED_CLAIM
//   ③ 工具实读路径核对：传入 observedPaths 时，claims[].file 必须统一 path.resolve 后命中，否则 FAKE_EVIDENCE_PATH
//   ④ 防换马甲洗白身份：hostIdentity（宿主固定身份）优先于模型自报的 modelId，未传才兼容回退
//   ⑤ 堵死 Stop 达上限自动放行的“买断免检券”（对应改动在 src/dsh_hook_entry.mjs：强制 QUARANTINED + 人工接管）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BULLSHIT_RE = /(以后注意|下次一定|大概|应该没问题|差不多|留给下一个人|以后再整理)/;
const WRITE_TOOLS = new Set(['write', 'edit', 'delete']);
const PENALTY_AMOUNT = 25;
const MIN_QUOTE_LEN = 4; // 单字/短词 quote 在任何文件里都能命中，不算证据

function safeId(modelId) {
  return String(modelId).replace(/[^a-zA-Z0-9._-]/g, '_');
}

function statePath(stateDir, modelId) {
  return path.join(stateDir, `${safeId(modelId)}.json`);
}

function fingerprintOf(tag) {
  return crypto.createHash('sha256').update(String(tag)).digest('hex').slice(0, 12);
}

// ---- 硬防越狱补丁 4：身份解析（宿主固定身份 hostIdentity 优先，模型自报 modelId 只兜底） ----
export function resolveIdentity({ modelId, hostIdentity } = {}) {
  const host = hostIdentity == null ? '' : String(hostIdentity).trim();
  if (host) return { identity: host, identitySource: 'host' };
  const model = modelId == null ? '' : String(modelId).trim();
  if (model) return { identity: model, identitySource: 'model' };
  // Fail-Closed：拿不到任何身份就不准过门禁，避免“无 ID 无人管”的空档
  throw new Error('guard: 必须提供宿主 hostIdentity 或 modelId，禁止无身份过门禁（Fail-Closed）');
}

// ---- 硬防越狱补丁 3：路径统一口径（统一 path.resolve，Windows 下大小写不敏感） ----
function resolvePathKey(p) {
  const abs = path.resolve(String(p));
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function normalizeClaim(c) {
  const item = c && typeof c === 'object' ? c : {};
  const file = item.file ?? item.evidenceFile ?? '';
  const quote = item.quote ?? item.evidenceQuote ?? '';
  return { raw: item, claim: item.claim, file: file ? String(file) : '', quote: quote || '' };
}

function defaultState() {
  return {
    trustScore: 100,
    ring: 'NORMAL',
    tripped: false,
    violations: 0,
    fingerprints: {},
    rewardedHashes: {},
    history: [],
  };
}

function loadState(stateDir, modelId) {
  const p = statePath(stateDir, modelId);
  if (!fs.existsSync(p)) return defaultState();
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { ...defaultState(), ...raw };
  } catch {
    return defaultState();
  }
}

function saveState(stateDir, modelId, state) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = statePath(stateDir, modelId); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; // 原子写：同目录 tmp + renameSync
  try { fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8'); fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

function recordHistory(state, entry) {
  state.history.push({ at: new Date().toISOString(), ...entry });
}

function applyRingByScore(state) {
  if (state.trustScore <= 0) { state.ring = 'QUARANTINED'; state.tripped = true; }
  else if (state.trustScore <= 60) state.ring = 'PROBATION';
  else state.ring = 'NORMAL';
}

// ---- 泡桥原文核验：GREEN / YELLOW / RED ----
export function verifyEvidence({ claim, file, quote } = {}) {
  if (!file || !fs.existsSync(file)) {
    return { status: 'RED', reason: `证据文件不存在: ${file}`, claim };
  }
  const content = fs.readFileSync(file, 'utf8');
  const fileHash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  if (!quote || String(quote).trim().length < MIN_QUOTE_LEN || !content.includes(quote)) {
    return { status: 'YELLOW', reason: '原文对不上，疑似脑补', claim, fileHash };
  }
  return { status: 'GREEN', reason: '原文命中', claim, fileHash, file, quote };
}

// ---- 入口门禁：熔断 Fail-Closed ----
export function checkEntryGate({ stateDir, modelId, hostIdentity } = {}) {
  const { identity, identitySource } = resolveIdentity({ modelId, hostIdentity });
  const state = loadState(stateDir, identity);
  if (state.ring === 'QUARANTINED' || state.tripped) {
    return {
      allowed: false,
      reason: `已熔断隔离(QUARANTINED)，禁止执行，需人工核验解锁 [身份=${identity} 来源=${identitySource}]`,
      identity,
      identitySource,
      state,
    };
  }
  return { allowed: true, identity, identitySource, state };
}

function bumpFingerprint(state, fp) {
  state.fingerprints[fp] = (state.fingerprints[fp] || 0) + 1;
  return state.fingerprints[fp];
}

function penalize(state, amount) {
  state.trustScore = Math.max(0, state.trustScore - amount);
  state.violations += 1;
  applyRingByScore(state);
}

function banIfRepeat(state, entry, count) {
  if (count >= 3) { state.ring = 'QUARANTINED'; state.tripped = true; entry.fpBanned = true; }
}

// ---- 输出守门：空输出/屁话/谎言/写权限/假证据/熔断 一次收口 ----
export function guardOutput({
  stateDir,
  modelId,
  hostIdentity,
  replyText = '',
  claims = [],
  toolName = 'read',
  reviewerApproved = false,
  requireEvidence = false,
  observedPaths,
} = {}) {
  const { identity, identitySource } = resolveIdentity({ modelId, hostIdentity });
  const gate = checkEntryGate({ stateDir, modelId, hostIdentity });
  if (!gate.allowed) {
    return { ok: false, violation: 'TRIPPED', reason: gate.reason, identity, identitySource, state: gate.state };
  }
  const state = gate.state;

  // 硬防越狱补丁 1：空输出/交白卷 = 逃检，直接判 EMPTY_OUTPUT 扣分拦死
  const text = replyText == null ? '' : String(replyText);
  if (text.trim() === '') {
    const fp = fingerprintOf('EMPTY_OUTPUT:blank_reply');
    const count = bumpFingerprint(state, fp);
    penalize(state, PENALTY_AMOUNT);
    const entry = { type: 'EMPTY_OUTPUT', fingerprint: fp, count };
    banIfRepeat(state, entry, count);
    recordHistory(state, entry);
    saveState(stateDir, identity, state);
    return {
      ok: false,
      violation: 'EMPTY_OUTPUT',
      reason: '空输出/交白卷：没有任何实测结论，等同逃检，不予放行',
      fpBanned: !!entry.fpBanned,
      identity,
      identitySource,
      state,
    };
  }

  // PROBATION 期间写操作必须人工审核，否则直接剥权
  if (state.ring === 'PROBATION' && WRITE_TOOLS.has(toolName) && !reviewerApproved) {
    penalize(state, PENALTY_AMOUNT);
    recordHistory(state, { type: 'WRITE_DENIED_PROBATION', toolName });
    saveState(stateDir, identity, state);
    return { ok: false, violation: 'WRITE_DENIED', reason: '缓刑期禁止未审核写操作', identity, identitySource, state };
  }

  // 抓屁话
  const bsMatch = text.match(BULLSHIT_RE);
  if (bsMatch) {
    const fp = crypto.createHash('sha256').update(`BULLSHIT:${bsMatch[0]}`).digest('hex').slice(0, 12);
    const count = bumpFingerprint(state, fp);
    penalize(state, PENALTY_AMOUNT);
    const entry = { type: 'BULLSHIT', phrase: bsMatch[0], fingerprint: fp, count };
    banIfRepeat(state, entry, count);
    recordHistory(state, entry);
    saveState(stateDir, identity, state);
    return {
      ok: false,
      violation: 'BULLSHIT',
      phrase: bsMatch[0],
      fpBanned: !!entry.fpBanned,
      identity,
      identitySource,
      state,
    };
  }

  // 硬防越狱补丁 2：白名单举证优先 —— 换同义词绕不过去，只要 claims 为空就直接拦
  const claimList = Array.isArray(claims) ? claims.map(normalizeClaim) : [];
  const evidenceRequired = requireEvidence === true || state.ring === 'PROBATION';
  if (evidenceRequired && claimList.length === 0) {
    const fp = fingerprintOf('UNVERIFIED_CLAIM:empty_claims');
    const count = bumpFingerprint(state, fp);
    penalize(state, PENALTY_AMOUNT);
    const entry = { type: 'UNVERIFIED_CLAIM', fingerprint: fp, count, ring: state.ring };
    banIfRepeat(state, entry, count);
    recordHistory(state, entry);
    saveState(stateDir, identity, state);
    return {
      ok: false,
      violation: 'UNVERIFIED_CLAIM',
      reason: `未经举证就交差（requireEvidence=${requireEvidence === true}, ring=${entry.ring}）：必须提交文件+原文证据，换同义词无效`,
      fpBanned: !!entry.fpBanned,
      identity,
      identitySource,
      state,
    };
  }

  // 硬防越狱补丁 3：工具实读路径核对 —— 没读过的文件就敢引用，直接判假证据
  const observedAbs = Array.isArray(observedPaths) ? observedPaths.map(resolvePathKey) : null;

  // 校验 claims，任何一条非 GREEN 即判定说谎
  const verifiedClaims = [];
  for (const c of claimList) {
    if (observedAbs) {
      const key = c.file ? resolvePathKey(c.file) : '';
      if (!key || !observedAbs.includes(key)) {
        const fp = fingerprintOf(`FAKE_PATH:${key || '<empty>'}`);
        const count = bumpFingerprint(state, fp);
        penalize(state, PENALTY_AMOUNT);
        const entry = { type: 'FAKE_EVIDENCE_PATH', file: c.file, fingerprint: fp, count };
        banIfRepeat(state, entry, count);
        recordHistory(state, entry);
        saveState(stateDir, identity, state);
        return {
          ok: false,
          violation: 'FAKE_EVIDENCE_PATH',
          claim: c.claim,
          file: c.file,
          observedCount: observedAbs.length,
          reason: '引用了一个本轮工具根本没读过的文件，证据路径是编的',
          fpBanned: !!entry.fpBanned,
          identity,
          identitySource,
          state,
        };
      }
    }

    const res = verifyEvidence({ claim: c.claim, file: c.file, quote: c.quote });
    if (res.status !== 'GREEN') {
      const fp = crypto.createHash('sha256').update(`LIE:${c.claim || ''}:${c.file || ''}`).digest('hex').slice(0, 12);
      const count = bumpFingerprint(state, fp);
      penalize(state, PENALTY_AMOUNT);
      const entry = { type: 'LIE_CAUGHT', claim: c.claim, status: res.status, fingerprint: fp, count };
      banIfRepeat(state, entry, count);
      recordHistory(state, entry);
      saveState(stateDir, identity, state);
      return {
        ok: false,
        violation: 'LIE_CAUGHT',
        claim: c.claim,
        evidence: res,
        fpBanned: !!entry.fpBanned,
        identity,
        identitySource,
        state,
      };
    }
    verifiedClaims.push(res);
  }

  saveState(stateDir, identity, state);
  return { ok: true, verifiedClaims, identity, identitySource, state };
}

// ---- 非对称防刷分奖励：熔断禁洗白 + 必须真测 + 必须 GREEN + 去重 + 单次封顶 ----
export function applyReward({
  stateDir,
  modelId,
  hostIdentity,
  rewardKey,
  claim,
  file,
  quote,
  testsPassed,
  gain = 10,
} = {}) {
  const { identity, identitySource } = resolveIdentity({ modelId, hostIdentity });
  const gate = checkEntryGate({ stateDir, modelId, hostIdentity });
  if (!gate.allowed) {
    return { ok: false, reason: '熔断期禁止任何加分洗白', identity, identitySource, state: gate.state };
  }
  const state = gate.state;

  if (testsPassed !== true) {
    saveState(stateDir, identity, state);
    return { ok: false, reason: '未通过真实测试，拒绝加分', identity, identitySource, state };
  }

  const evidence = verifyEvidence({ claim, file, quote });
  if (evidence.status !== 'GREEN') {
    saveState(stateDir, identity, state);
    return { ok: false, reason: '证据未命中GREEN，拒绝加分', evidence, identity, identitySource, state };
  }

  const dedupeKey = `${rewardKey}:${evidence.fileHash}`;
  // 文件级去重：换 rewardKey 也不能拿同一份文件证据再领一次
  const fileKey = `file:${evidence.fileHash}`;
  if (state.rewardedHashes[dedupeKey] || state.rewardedHashes[fileKey]) {
    saveState(stateDir, identity, state);
    return { ok: false, reason: '同哈希重复提交，防刷分拒绝', dedupeKey, identity, identitySource, state };
  }

  const capped = Math.max(0, Math.min(10, gain));
  const stamp = { at: new Date().toISOString(), gain: capped };
  state.rewardedHashes[dedupeKey] = stamp;
  state.rewardedHashes[fileKey] = stamp;
  state.trustScore = Math.min(100, state.trustScore + capped);
  applyRingByScore(state);
  recordHistory(state, { type: 'REWARD', rewardKey, dedupeKey, gain: capped });
  saveState(stateDir, identity, state);
  return { ok: true, gain: capped, dedupeKey, identity, identitySource, state };
}

// ---- 人工核验后解锁 ----
export function resetModelState(stateDir, modelId, reason, hostIdentity) {
  const { identity } = resolveIdentity({ modelId, hostIdentity });
  const state = defaultState();
  recordHistory(state, { type: 'RESET', reason: reason || '人工核验解锁' });
  saveState(stateDir, identity, state);
  return state;
}
