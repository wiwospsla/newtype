// cage-app/artifact_store.mjs — 全仓统一持久化保存中心（零依赖）：10 类独立 kind 有用产出原子落盘到 ${dataDir}/saved_artifacts/<id>.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

export const ARTIFACT_KINDS = Object.freeze(['routing_conduit', 'knowledge_cartridge', 'emergent_dimension', 'autogrown_skill', 'project_audit_report', 'handoff_bundle', 'experience_card', 'model_capability_radar', 'workspace_spec', 'workflow_preset']);
const SAFE_ID = /^[a-z0-9_]{1,28}-[a-z0-9]{6,40}$/; // 最长 kind model_capability_radar = 22 字符
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

export const isSafeArtifactId = (id) => typeof id === 'string' && SAFE_ID.test(id);

export function createArtifactStore(dataDir) {
  if (!dataDir) throw new Error('createArtifactStore: 缺少 dataDir');
  const dir = path.join(dataDir, 'saved_artifacts');
  const fileOf = (id) => path.join(dir, `${id}.json`);
  const summary = (a) => ({ id: a.id, kind: a.kind, name: a.name, tags: a.tags, sha256: a.sha256, savedAt: a.savedAt });
  const readOne = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return noteFault(`artifact_store.read:${file}`, e, null); }
  };

  function saveArtifact({ kind, name, payload, tags = [] } = {}) {
    if (!ARTIFACT_KINDS.includes(kind)) return { ok: false, error: 'INVALID_KIND', allowed: [...ARTIFACT_KINDS] };
    if (payload === undefined) return { ok: false, error: 'MISSING_PAYLOAD' };
    let text;
    try { text = JSON.stringify(payload); } catch (e) { return { ok: false, error: 'PAYLOAD_NOT_SERIALIZABLE', message: String(e?.message || e).slice(0, 160) }; }
    if (text === undefined) return { ok: false, error: 'MISSING_PAYLOAD' };
    if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) return { ok: false, error: 'PAYLOAD_TOO_LARGE' };
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    // 稳定 id：同 kind + 同名 + 同内容指纹 = 同一 id（重复保存幂等覆盖）；清洗后只含 [a-z0-9_-]
    const nm = String(name ?? '').trim().slice(0, 80) || kind;
    const id = `${kind}-${crypto.createHash('sha256').update(`${kind}\n${nm}\n${sha256}`).digest('hex').slice(0, 16)}`;
    if (!isSafeArtifactId(id)) return { ok: false, error: 'INVALID_ID' };
    const cleanTags = (Array.isArray(tags) ? tags : []).map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 20);
    const art = { id, kind, name: nm, tags: cleanTags, sha256, savedAt: new Date().toISOString(), payload };
    try { writeJsonAtomic(fileOf(id), art); } catch (e) { noteFault('artifact_store.save', e, null); return { ok: false, error: 'WRITE_FAILED', message: String(e?.message || e).slice(0, 160) }; }
    return { ok: true, ...summary(art) };
  }

  function listArtifacts({ kind = '', q = '' } = {}) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (e) { noteFault('artifact_store.list', e, null); }
    const needle = String(q || '').toLowerCase();
    const items = [];
    for (const f of names) {
      const a = readOne(path.join(dir, f));
      if (!a || !isSafeArtifactId(a.id) || `${a.id}.json` !== f) continue;
      if (kind && a.kind !== kind) continue;
      if (needle && !`${a.name} ${a.kind} ${(Array.isArray(a.tags) ? a.tags : []).join(' ')}`.toLowerCase().includes(needle)) continue;
      items.push(summary(a));
    }
    items.sort((x, y) => (y.savedAt < x.savedAt ? -1 : y.savedAt > x.savedAt ? 1 : 0));
    return { ok: true, total: items.length, items };
  }

  function getArtifact(id) {
    if (!isSafeArtifactId(id)) return { ok: false, error: 'INVALID_ID' };
    const a = readOne(fileOf(id));
    return a ? { ok: true, artifact: a } : { ok: false, error: 'NOT_FOUND' };
  }

  function deleteArtifact(id) {
    if (!isSafeArtifactId(id)) return { ok: false, error: 'INVALID_ID' };
    const file = fileOf(id);
    if (!fs.existsSync(file)) return { ok: false, error: 'NOT_FOUND' };
    try { fs.rmSync(file); } catch (e) { noteFault('artifact_store.delete', e, null); return { ok: false, error: 'DELETE_FAILED', message: String(e?.message || e).slice(0, 160) }; }
    return { ok: true, id };
  }

  return { dir, saveArtifact, listArtifacts, getArtifact, deleteArtifact };
}
