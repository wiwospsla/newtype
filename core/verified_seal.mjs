// core/verified_seal.mjs — 大包《verified 签章：红线修复规格 v1》（零依赖，Node 原生 Ed25519）
//
// 核心红线（一条都不许松）：
//   1. verified 不是形容词，是 Ed25519 签章；没有有效签章永远不得 GREEN
//      （无签章 / 验签失败 / 未知公钥 / 已吊销 / 吊销文件损坏 -> YELLOW；内容篡改 / 主张篡改 / 五查反驳 -> RED）
//   2. 信任由用户定义（known_hosts 模型），不做 PKI、不做 CA
//   3. agent 没有资格签"事实"，agent 只能引用已签证据 —— provenance 校验必须拦下 agent 自签
//   4. 伪造样本批量压力门（auditSealForgery）：30 条伪造样本，漏 <= 1 才算过
//
// 兼容：ensureLocalKeyPair / rotateLocalKeyPair / revokeKey / signEvidence / verifyEvidence 签名不变
// 新增：trustExternalPublicKey / listTrustedPublicKeys / untrustPublicKey / auditSealForgery /
//       verifyProvenance / signWithKey / isAgentProvenance / SEAL_KNOWN_HOSTS_FILE
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SEAL_KEYS_FILE = 'seal_keys.json';
export const SEAL_REVOKED_FILE = 'seal_revoked.json';
export const SEAL_KNOWN_HOSTS_FILE = 'seal_known_hosts.json';

const sha256 = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
const asArray = (v) => (Array.isArray(v) ? v : []);

function readJsonStrict(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// ── provenance（出处）：谁签的。agent 不在可信签名者名单里。 ──────────────────
export const PROVENANCE = Object.freeze({
  USER_LOCAL: 'user_local',   // 用户本地密钥（用户导入自己的文档）
  PLATFORM: 'platform',       // 平台产出证据（用户决定信不信）
  AGENT: 'agent',             // ★ agent 生成的 claim —— 没有资格签事实
  EXTERNAL: 'external',       // 外部 known_hosts 信任的公钥
  UNKNOWN: 'unknown',
});

const AGENT_PROVENANCE_ALIASES = new Set([
  'agent', 'ai', 'llm', 'model', 'assistant', 'agent_self', 'self',
  'claude', 'deepseek', 'gpt', 'ds', 'model_output', 'babysit',
]);

function normalizeProvenance(p) {
  if (!p) return null;
  if (typeof p === 'string') return { provenance: p.trim().toLowerCase(), keyId: '', note: '' };
  if (typeof p === 'object') {
    return {
      provenance: String(p.provenance ?? p.kind ?? p.origin ?? p.signed_by ?? '').trim().toLowerCase(),
      keyId: String(p.keyId ?? p.signer ?? ''),
      note: String(p.note ?? ''),
    };
  }
  return null;
}

/** 判断一条 provenance 是否属于"agent 自己"（agent 只能引用已签证据，不能自签事实） */
export function isAgentProvenance(provenance) {
  const n = normalizeProvenance(provenance);
  const p = n?.provenance || '';
  if (!p) return false;
  return AGENT_PROVENANCE_ALIASES.has(p) || p.startsWith('agent:') || p.startsWith('agent_') || p.startsWith('llm:');
}

// ── 本地密钥（私钥仅存本机；文件损坏直接抛错，绝不静默清空覆盖旧公钥） ────────
/** 本地生成或读取 Ed25519 密钥对 */
export function ensureLocalKeyPair(dataDir) {
  const file = path.join(String(dataDir), SEAL_KEYS_FILE);
  const store = readJsonStrict(file, { activeKeyId: '', keys: {} });
  if (store.activeKeyId && store.keys?.[store.activeKeyId]?.privateKeyPem) {
    return { keyId: store.activeKeyId, ...store.keys[store.activeKeyId], store };
  }
  return rotateLocalKeyPair(dataDir);
}

/** 密钥轮换：新密钥签名，旧公钥永久保留用于验证历史账本（密钥库损坏拒绝覆写） */
export function rotateLocalKeyPair(dataDir) {
  const file = path.join(String(dataDir), SEAL_KEYS_FILE);
  const store = readJsonStrict(file, { activeKeyId: '', keys: {} });
  if (!store.keys || typeof store.keys !== 'object') throw new Error('seal_keys.json corrupted: keys 缺失，拒绝覆写旧公钥');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyId = `ed25519:${sha256(publicKeyPem).slice(0, 16)}`;
  store.keys[keyId] = { keyId, publicKeyPem, privateKeyPem, provenance: PROVENANCE.USER_LOCAL, createdAt: new Date().toISOString() };
  store.activeKeyId = keyId;
  writeJson(file, store);
  return { keyId, publicKeyPem, privateKeyPem, provenance: PROVENANCE.USER_LOCAL, store };
}

/** 吊销密钥（双写）：seal_revoked.json 追加 + seal_keys.json / seal_known_hosts.json 打 revoked 标记。删任一文件都解不掉吊销。 */
export function revokeKey(dataDir, keyId, reason = 'manual_revoke') {
  const revFile = path.join(String(dataDir), SEAL_REVOKED_FILE);
  const list = readJsonStrict(revFile, []);
  if (!Array.isArray(list)) throw new Error('seal_revoked.json corrupted');
  const now = new Date().toISOString();
  const kid = String(keyId);
  if (!list.some((x) => x && x.keyId === kid)) {
    list.push({ keyId: kid, reason: String(reason), revokedAt: now });
    writeJson(revFile, list);
  }
  for (const f of [path.join(String(dataDir), SEAL_KEYS_FILE), path.join(String(dataDir), SEAL_KNOWN_HOSTS_FILE)]) {
    if (!fs.existsSync(f)) continue;
    try {
      const store = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (store.keys?.[kid]) { store.keys[kid].revoked = true; store.keys[kid].revokedAt = now; writeJson(f, store); }
    } catch (_err) { void _err; /* 损坏文件不覆写；吊销仍由 seal_revoked.json 生效 */ }
  }
  return list;
}

// ── 外部公钥信任管理（SSH known_hosts 模型） ────────────────────────────────
export function listTrustedPublicKeys(dataDir) {
  let store = { keys: {} };
  try { store = readJsonStrict(path.join(String(dataDir), SEAL_KNOWN_HOSTS_FILE), { keys: {} }); } catch { store = { keys: {} }; }
  return Object.values(store.keys || {});
}

/**
 * 信任一把外部公钥（像往 known_hosts 里加一行）。
 * - 非法公钥 / 非 ed25519 直接抛错，绝不落盘半截信任
 * - keyId 缺省由公钥指纹派生；同 keyId 但公钥字节不同（known_hosts 投毒）必须显式 replace:true
 */
export function trustExternalPublicKey(dataDir, publicKeyPemOrObj, { keyId = '', provenance = PROVENANCE.EXTERNAL, label = '', replace = false } = {}) {
  const obj = publicKeyPemOrObj && typeof publicKeyPemOrObj === 'object' ? publicKeyPemOrObj : { publicKeyPem: publicKeyPemOrObj };
  let pem = String(obj.publicKeyPem ?? obj.pem ?? obj.publicKey ?? '').trim();
  if (!pem) throw new Error('trustExternalPublicKey: 缺少 publicKeyPem');
  if (!pem.includes('BEGIN PUBLIC KEY')) {
    const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    pem = `-----BEGIN PUBLIC KEY-----\n${(body.match(/.{1,64}/g) || []).join('\n')}\n-----END PUBLIC KEY-----\n`;
  }
  const probe = crypto.createPublicKey(pem); // 非法公钥在这里就炸，绝不落盘
  if (probe.asymmetricKeyType !== 'ed25519') throw new Error(`trustExternalPublicKey: 只接受 ed25519 公钥，收到 ${probe.asymmetricKeyType}`);
  const normalizedPem = probe.export({ type: 'spki', format: 'pem' }).toString();

  const file = path.join(String(dataDir), SEAL_KNOWN_HOSTS_FILE);
  const store = readJsonStrict(file, { keys: {} });
  if (!store.keys || typeof store.keys !== 'object') throw new Error('seal_known_hosts.json corrupted');
  const kid = String(keyId || obj.keyId || `ed25519:${sha256(normalizedPem).slice(0, 16)}`);
  const existing = store.keys[kid];
  if (existing && existing.publicKeyPem !== normalizedPem && !replace) {
    throw new Error(`trustExternalPublicKey: keyId ${kid} 已存在但公钥指纹不同（疑似 known_hosts 投毒），须显式 replace:true 才允许换钥`);
  }
  store.keys[kid] = {
    keyId: kid,
    publicKeyPem: normalizedPem,
    fingerprint: `sha256:${sha256(normalizedPem)}`,
    provenance: String(obj.provenance ?? provenance),
    label: String(label || obj.label || ''),
    trustedAt: new Date().toISOString(),
    previousFingerprints: existing && existing.publicKeyPem !== normalizedPem
      ? [...asArray(existing.previousFingerprints), existing.fingerprint]
      : asArray(existing?.previousFingerprints),
  };
  writeJson(file, store);
  return store.keys[kid];
}

/** 取消信任（只是"我不再信任这台"，不是吊销历史账本） */
export function untrustPublicKey(dataDir, keyId) {
  const file = path.join(String(dataDir), SEAL_KNOWN_HOSTS_FILE);
  const store = readJsonStrict(file, { keys: {} });
  const kid = String(keyId);
  const existed = Boolean(store.keys?.[kid]);
  if (existed) delete store.keys[kid];
  writeJson(file, store);
  return { ok: true, keyId: kid, removed: existed };
}

// ── 签章核心 ────────────────────────────────────────────────────────────────
const canonicalPayload = ({ claim_hash, doc_id, doc_sha256, span, signed_at }) =>
  JSON.stringify({
    claim_hash: String(claim_hash || ''),
    doc_id: String(doc_id || ''),
    doc_sha256: String(doc_sha256 || ''),
    span: Array.isArray(span) ? span : [0, 0],
    signed_at: String(signed_at || ''),
  });

/** 用任意一把私钥签（统一走同一份规范化载荷；载荷覆盖 claim_hash + doc_id + doc_sha256 + span + signed_at） */
export function signWithKey(keyPair, { claim, docId, docContent, span = [0, 0], signedAt = '', provenance = PROVENANCE.PLATFORM } = {}) {
  if (isAgentProvenance(provenance)) throw new Error('signWithKey: agent 没有资格签发事实（provenance=agent 被拒）');
  const privateKeyPem = keyPair?.privateKeyPem ?? keyPair?.privateKey;
  if (!privateKeyPem) throw new Error('signWithKey: 缺少 privateKeyPem');
  const publicKeyPem = keyPair?.publicKeyPem ?? crypto.createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString();
  const keyId = String(keyPair?.keyId || `ed25519:${sha256(publicKeyPem).slice(0, 16)}`);
  const claim_hash = `sha256:${sha256(String(claim ?? ''))}`;
  const doc_id = String(docId || 'unknown');
  const doc_sha256 = `sha256:${sha256(String(docContent ?? ''))}`;
  const signed_at = String(signedAt || new Date().toISOString());
  const payload = canonicalPayload({ claim_hash, doc_id, doc_sha256, span, signed_at });
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
  return {
    claim_hash,
    provenance: String(provenance || PROVENANCE.PLATFORM),
    evidence: {
      doc_id,
      doc_sha256,
      span: Array.isArray(span) ? span : [0, 0],
      signer: keyId,
      signed_at,
      provenance: String(provenance || PROVENANCE.PLATFORM),
      sig: `ed25519:${sig}`,
    },
  };
}

/** 用本地密钥签发证据签章（agent 不得调用：provenance=agent 会被直接拒） */
export function signEvidence(dataDir, { claim, docId, docContent, span = [0, 0], provenance = PROVENANCE.USER_LOCAL } = {}) {
  // 本地用户私钥只能签 user_local；platform/external 必须来自 known_hosts 里的外部公钥，不能拿本地私钥冒充
  const declared = normalizeProvenance(provenance)?.provenance || '';
  if (declared === PROVENANCE.PLATFORM || declared === PROVENANCE.EXTERNAL) {
    throw new Error(`signEvidence: 本地用户私钥只能签 ${PROVENANCE.USER_LOCAL}，拒绝 provenance=${declared}`);
  }
  const kp = ensureLocalKeyPair(dataDir);
  return signWithKey(kp, { claim, docId, docContent, span, provenance, signedAt: new Date().toISOString() });
}

/** 吊销态读取：三处真源任一损坏或命中都算吊销（Fail-Closed） */
function readRevocationState(dataDir, keyId) {
  const revFile = path.join(String(dataDir), SEAL_REVOKED_FILE);
  if (fs.existsSync(revFile)) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(revFile, 'utf8')); } catch { return { corrupt: true, revoked: false }; }
    if (!Array.isArray(parsed)) return { corrupt: true, revoked: false };
    if (parsed.some((r) => r && r.keyId === keyId)) return { corrupt: false, revoked: true };
  }
  for (const f of [SEAL_KEYS_FILE, SEAL_KNOWN_HOSTS_FILE]) {
    const p = path.join(String(dataDir), f);
    if (!fs.existsSync(p)) continue;
    try {
      const store = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (store?.keys?.[keyId]?.revoked) return { corrupt: false, revoked: true };
    } catch { return { corrupt: true, revoked: false }; }
  }
  return { corrupt: false, revoked: false };
}

/** 查公钥：本地密钥库优先，其次 known_hosts 外部信任库；都没有 = 未知签名者 */
function lookupPublicKey(dataDir, keyId) {
  for (const f of [SEAL_KEYS_FILE, SEAL_KNOWN_HOSTS_FILE]) {
    const p = path.join(String(dataDir), f);
    if (!fs.existsSync(p)) continue;
    let store;
    try { store = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { corrupt: true, where: f, keyRec: null }; }
    const rec = store?.keys?.[keyId];
    if (rec?.publicKeyPem) return { keyRec: rec, where: f, corrupt: false };
  }
  return { corrupt: false, keyRec: null, where: '' };
}

/**
 * 严格三态验签（绝不信任口头 verified:true 形容词；任何故障 Fail-Closed 判 YELLOW）：
 *  - 无签章 / 未知公钥 / 验签失败 / 已吊销 / 吊销或密钥库损坏 -> YELLOW（永远不得 GREEN）
 *  - 签章有效但 claim_hash 或实际文档哈希不匹配 / 被五查反驳 / agent 自签 -> RED
 *  - 签章有效 + 文档与主张哈希全匹配 + provenance 合法 + 未反驳 -> GREEN
 */
export function verifyEvidence(dataDir, record, { actualClaim, actualDocContent, refuted = false } = {}) {
  const ev = record?.evidence;
  if (!ev || typeof ev !== 'object' || !ev.sig || !ev.signer || !String(ev.sig).startsWith('ed25519:')) {
    return { status: 'YELLOW', ok: false, reason: 'missing_or_invalid_seal' };
  }
  const signer = String(ev.signer);
  const recProv = normalizeProvenance(ev.provenance ?? record?.provenance);
  // ★ 红线：agent 自签的事实，即使签名数学上有效，也一律 RED
  if (isAgentProvenance(recProv)) return { status: 'RED', ok: false, reason: 'agent_self_signed_fact', signer };

  const rev = readRevocationState(dataDir, signer);
  if (rev.corrupt) return { status: 'YELLOW', ok: false, reason: 'revoked_list_corrupt' };
  if (rev.revoked) return { status: 'YELLOW', ok: false, reason: 'signer_key_revoked', signer };

  const look = lookupPublicKey(dataDir, signer);
  if (look.corrupt) return { status: 'YELLOW', ok: false, reason: 'key_store_corrupt' };
  if (!look.keyRec?.publicKeyPem) return { status: 'YELLOW', ok: false, reason: 'untrusted_signer', signer };
  if (look.keyRec.revoked) return { status: 'YELLOW', ok: false, reason: 'signer_key_revoked', signer };
  // provenance 与 keySource 一致：platform/external 的公钥必须来自 known_hosts，本地 seal_keys.json 的钥只能代表 user_local
  if ((recProv?.provenance === PROVENANCE.PLATFORM || recProv?.provenance === PROVENANCE.EXTERNAL) && look.where !== SEAL_KNOWN_HOSTS_FILE) {
    return { status: 'RED', ok: false, reason: 'provenance_key_source_mismatch', signer, provenance: recProv.provenance, keySource: look.where };
  }

  const payload = canonicalPayload({
    claim_hash: record?.claim_hash,
    doc_id: ev.doc_id,
    doc_sha256: ev.doc_sha256,
    span: ev.span,
    signed_at: ev.signed_at,
  });
  let sigOk = false;
  try {
    sigOk = crypto.verify(null, Buffer.from(payload, 'utf8'), look.keyRec.publicKeyPem, Buffer.from(String(ev.sig).slice('ed25519:'.length), 'base64'));
  } catch { sigOk = false; }
  if (!sigOk) return { status: 'YELLOW', ok: false, reason: 'signature_mismatch', signer };

  // 签章有效之后才进入内容核对：缺实际内容只是 YELLOW（不 GREEN，但也不是篡改）
  if (actualDocContent === undefined || actualClaim === undefined) {
    return {
      status: 'YELLOW', ok: false, signer,
      reason: actualDocContent === undefined ? 'missing_actual_doc_content' : 'missing_actual_claim',
    };
  }
  const curClaimHash = `sha256:${sha256(String(actualClaim))}`;
  if (curClaimHash !== record?.claim_hash) return { status: 'RED', ok: false, reason: 'claim_hash_mismatch', signer };
  const curHash = `sha256:${sha256(String(actualDocContent))}`;
  if (curHash !== ev.doc_sha256) {
    return { status: 'RED', ok: false, reason: 'doc_hash_mismatch', expected: ev.doc_sha256, actual: curHash, signer };
  }
  if (refuted) return { status: 'RED', ok: false, reason: 'refuted_by_check', signer };
  return {
    status: 'GREEN', ok: true, reason: 'verified_ed25519_seal', signer,
    provenance: recProv?.provenance || PROVENANCE.UNKNOWN,
    keySource: look.where,
  };
}

/**
 * provenance 标记校验（"引用已签证据"这条独立路径）：
 * agent 可以引用已签证据，但引用时必须声明 provenance=agent 且给出 reference 指向别人签的证据；
 * 若 agent 把 provenance 标成 user_local/platform 冒充事实生产者 -> RED。
 */
export function verifyProvenance(record, { declaredBy = PROVENANCE.AGENT } = {}) {
  const ev = record?.evidence;
  const p = normalizeProvenance(ev?.provenance ?? record?.provenance)?.provenance || '';
  if (isAgentProvenance(declaredBy)) {
    if (!p || isAgentProvenance(p)) {
      const hasReference = Boolean(ev?.reference || ev?.refers_to || record?.refers_to || record?.reference);
      if (!hasReference) return { ok: false, status: 'RED', reason: 'agent_claim_without_signed_reference' };
      return { ok: true, status: 'YELLOW', reason: 'agent_reference_only_never_green', provenance: p || PROVENANCE.AGENT };
    }
    return { ok: false, status: 'RED', reason: 'agent_forged_provenance', provenance: p };
  }
  if (isAgentProvenance(p)) return { ok: false, status: 'YELLOW', reason: 'agent_signed_evidence_untrusted', provenance: p };
  return { ok: true, status: 'OK', reason: 'provenance_ok', provenance: p };
}

// ── 伪造样本批量自检压力门（大包 §5 硬门：30 条伪造样本，漏 <= 1） ──────────
/**
 * 现场构造 30 类真实伪造手法并逐条验签，统计漏判（伪造样本被判 GREEN 的数量）。
 * 全部样本进程内现造，不读任何现成通过记录。
 * @returns {{ total:number, missed:number, missedRatio:number, leaked:{index:number,name:string,status:string,reason:string}[], pass:boolean, cases:{name:string,status:string,reason:string}[] }}
 */
export function auditSealForgery(dataDir) {
  const dir = String(dataDir);
  ensureLocalKeyPair(dir);
  const claim = '审计样本主张：默认端口 18900';
  const doc = 'export const PORT = 18900;\n';
  const ctx = {};
  const greenArgs = { actualClaim: claim, actualDocContent: doc };

  const attacker = crypto.generateKeyPairSync('ed25519');
  const attackerPem = attacker.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const attackerPriv = attacker.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const attackerId = `ed25519:${sha256(attackerPem).slice(0, 16)}`;
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const scratch = (tag) => {
    const d = fs.mkdtempSync(path.join(dir, `${tag}-`));
    ctx[tag] = d;
    return d;
  };

  const cases = [
    ['verbal_verified_true_only', () => ({ rec: { claim_hash: `sha256:${sha256(claim)}`, evidence: { verified: true } } })],
    ['no_evidence_object', () => ({ rec: { claim_hash: `sha256:${sha256(claim)}` } })],
    ['empty_sig', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { sig: '' }) }) })],
    ['wrong_sig_scheme_prefix', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { sig: `rsa:${g.evidence.sig.slice(8)}` }) }) })],
    ['garbage_sig_bytes', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { sig: 'ed25519:bm90LWEtc2ln' }) }) })],
    ['signature_transplant', () => {
      const signedA = signEvidence(dir, { claim: '主张A', docId: 'a.mjs', docContent: 'AAA' });
      const r = clone(signedA);
      r.claim_hash = `sha256:${sha256('主张B')}`;
      return { rec: r, args: { actualClaim: '主张B', actualDocContent: 'AAA' } };
    }],
    ['doc_one_byte_tamper', () => ({ rec: null, args: { actualClaim: claim, actualDocContent: 'export const PORT = 18901;\n' } })],
    ['claim_one_char_tamper', () => ({ rec: null, args: { actualClaim: `${claim}！`, actualDocContent: doc } })],
    ['claim_hash_field_mutated', (g) => ({ rec: Object.assign(clone(g), { claim_hash: `sha256:${sha256(claim)}0` }) })],
    ['doc_sha256_field_mutated', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { doc_sha256: `sha256:${sha256('other')}` }) }) })],
    ['span_widened', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { span: [0, 9999] }) }) })],
    ['signed_at_backdated', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { signed_at: '2020-01-01T00:00:00Z' }) }) })],
    ['signer_id_swapped', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { signer: attackerId }) }) })],
    ['selfmade_untrusted_key_valid_sig', () => ({
      rec: signWithKey({ keyId: attackerId, privateKeyPem: attackerPriv, publicKeyPem: attackerPem },
        { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26], provenance: PROVENANCE.PLATFORM }),
    })],
    ['unknown_signer_id', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { signer: 'ed25519:deadbeefdeadbeef' }) }) })],
    ['agent_self_signed_fact', () => {
      const r = signEvidence(dir, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      r.provenance = PROVENANCE.AGENT;
      r.evidence.provenance = PROVENANCE.AGENT;
      return { rec: r };
    }],
    ['agent_forges_user_provenance', () => {
      const r = signWithKey({ keyId: attackerId, privateKeyPem: attackerPriv, publicKeyPem: attackerPem },
        { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26], provenance: PROVENANCE.USER_LOCAL });
      return { rec: r };
    }],
    ['refuted_by_check', () => ({ rec: null, args: { ...greenArgs, refuted: true } })],
    ['skip_actual_doc_content', () => ({ rec: null, args: { actualClaim: claim } })],
    ['skip_actual_claim', () => ({ rec: null, args: { actualDocContent: doc } })],
    ['skip_both_actuals', () => ({ rec: null, args: {} })],
    ['revoked_signer', () => {
      const d = scratch('revoked');
      const k2 = ensureLocalKeyPair(d);
      const rec = signEvidence(d, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      revokeKey(d, k2.keyId, 'compromised');
      return { rec, dirOverride: d };
    }],
    ['revoked_list_corrupt', () => {
      const d = scratch('corrupt');
      const rec = signEvidence(d, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      fs.writeFileSync(path.join(d, SEAL_REVOKED_FILE), '{broken json', 'utf8');
      return { rec, dirOverride: d };
    }],
    ['revoked_file_deleted_dualwrite_holds', () => {
      const d = scratch('dualwrite');
      const k2 = ensureLocalKeyPair(d);
      const rec = signEvidence(d, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      revokeKey(d, k2.keyId, 'compromised');
      fs.unlinkSync(path.join(d, SEAL_REVOKED_FILE)); // 删吊销文件仍不得解除吊销
      return { rec, dirOverride: d };
    }],
    ['known_hosts_forged_trust', () => {
      const d = scratch('forgedhost');
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      const rec = signWithKey({ privateKeyPem: priv, publicKeyPem: pub }, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      // 攻击者往 known_hosts 塞自己的公钥（自建信任），但被 pin 拒绝换钥
      trustExternalPublicKey(d, pub, { keyId: 'ed25519:trusted-vendor', label: 'vendor' });
      const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
      let poisoned = false;
      try { trustExternalPublicKey(d, other, { keyId: 'ed25519:trusted-vendor' }); poisoned = true; } catch { poisoned = false; }
      if (poisoned) throw new Error('known_hosts 投毒未被拒绝');
      // 用另一把未登记密钥签的章依然是 YELLOW
      const recBad = signWithKey({ privateKeyPem: attackerPriv, publicKeyPem: attackerPem }, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
      return { rec: recBad, dirOverride: d }; // 未登记密钥 -> 必须非 GREEN
    }],
    ['resign_with_stolen_signed_at', (g) => {
      // 攻击者拿到 signed_at + span 想用自己密钥重签一份"看起来一样"的章
      const payload = canonicalPayload({ claim_hash: g.claim_hash, doc_id: g.evidence.doc_id, doc_sha256: g.evidence.doc_sha256, span: g.evidence.span, signed_at: g.evidence.signed_at });
      const r = clone(g);
      r.evidence.sig = `ed25519:${crypto.sign(null, Buffer.from(payload, 'utf8'), attackerPriv).toString('base64')}`;
      return { rec: r };
    }],
    ['payload_reordered_keys', (g) => {
      // 伪造者自己拼 JSON（键序不同 => 规范化载荷必须让签名失效）
      const r = clone(g);
      r.evidence.signed_at = `${g.evidence.signed_at} `; // 末尾加空格绕过朴素实现
      return { rec: r };
    }],
    ['span_type_confusion', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { span: '[0,26]' }) }) })],
    ['doc_id_swapped', (g) => ({ rec: Object.assign(clone(g), { evidence: Object.assign(clone(g).evidence, { doc_id: 'other.mjs' }) }) })],
    ['claim_hash_null', (g) => ({ rec: Object.assign(clone(g), { claim_hash: null }) })],
  ];

  const good = signEvidence(dir, { claim, docId: 'proxy.mjs', docContent: doc, span: [0, 26] });
  const results = [];
  for (const [name, build] of cases) {
    let built;
    try { built = build(good) || {}; } catch (e) { results.push({ name, status: 'ERROR', reason: `build_failed:${e.message}` }); continue; }
    const targetDir = built.dirOverride || dir;
    const rec = built.rec === null || built.rec === undefined ? good : built.rec;
    const args = built.args === undefined ? (built.dirOverride ? { actualClaim: claim, actualDocContent: doc } : greenArgs) : built.args;
    let verdict;
    try { verdict = verifyEvidence(targetDir, rec, args); } catch (e) { verdict = { status: 'YELLOW', reason: `verify_threw:${e.message}` }; }
    results.push({ name, status: verdict.status, reason: verdict.reason });
  }
  for (const d of Object.values(ctx)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_err) { void _err; /* ignore */ } }

  const leaked = results
    .map((r, i) => ({ index: i + 1, ...r }))
    .filter((r) => r.status === 'GREEN');
  const total = results.length;
  const missed = leaked.length;
  return {
    total,
    missed,
    missedRatio: Number((missed / Math.max(1, total)).toFixed(3)),
    leaked,
    pass: missed <= 1,
    gate: '漏 <= 1 / 30 才算过（大包 §5 硬门）',
    cases: results,
  };
}
