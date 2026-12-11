// cage-app/custom_agents.mjs — 运行时笼子的极简纯只读/配置模块（零离线扫描 · 零外部依赖 · 纯 Node.js ESM）
// 架构铁律：这里只做两件事 —— ① 只读检索 short_chains.json；② 读写 custom_agents.json（自由拼装定制 Agent）。
// 吞外部仓库/拆短链的离线引擎独立在 tools/repo_to_chains.mjs（含 realpath 越界锁、128KB 上限、80 文件上限），
// 运行时笼子里一个字节的离线扫描代码都不许留：proxy.mjs 只挂 GET /api/short-chains 与 GET/POST /api/agents。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { noteFault, writeJsonAtomic } from '../core/safe_io.mjs';

export const CHAINS_FILE = 'short_chains.json';
export const AGENTS_FILE = 'custom_agents.json';
const MAX_AGENTS = 100;
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const fileOf = (dir, name) => path.join(String(dir || ''), name);
const readList = (dir, name) => { try { const a = JSON.parse(fs.readFileSync(fileOf(dir, name), 'utf8')); return Array.isArray(a) ? a : []; } catch (e) { return noteFault('custom_agents#1', e, []); } };
const writeList = (dir, name, data) => writeJsonAtomic(fileOf(dir, name), data); // 统一复用 core/safe_io 的唯一原子写
/** 严格读：缺文件 => []；文件存在但不是可解析数组 => corrupt（调用方必须拒绝覆盖） */
const readListStrict = (dir, name) => { try { const a = JSON.parse(fs.readFileSync(fileOf(dir, name), 'utf8')); return Array.isArray(a) ? { list: a } : { corrupt: true }; } catch (e) { return e?.code === 'ENOENT' ? { list: [] } : (noteFault('custom_agents#2', e, null), { corrupt: true }); } };

/** 短链检索：q 按空白切词，命中词越多越靠前，同分按 MDL 分排（纯读，绝不写盘） */
export function listShortChains(dataDir, q = '') {
  const all = readList(dataDir, CHAINS_FILE), ws = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!ws.length) return all;
  return all.map((c) => { const h = `${c.name} ${(c.purposeHints || []).join(' ')} ${(c.steps || []).join(' ')} ${c.sourceFile}`.toLowerCase(); return { c, s: ws.filter((w) => h.includes(w)).length }; }).filter((x) => x.s).sort((a, b) => b.s - a.s || (Number(b.c.mdlScore) || 0) - (Number(a.c.mdlScore) || 0)).map((x) => x.c);
}
export const listAgents = (dataDir) => readList(dataDir, AGENTS_FILE);
export const resolveAgent = (dataDir, id) => { const k = String(id ?? '').trim(); return k ? listAgents(dataDir).find((a) => a && a.id === k) || null : null; };

/** 创建/更新：name/model 必填且必须是字符串，model 必须过白名单 gate，chainIds 必须是已拆出的短链（严格白名单校验） */
export function saveAgent(dataDir, b = {}, { gate } = {}) {
  const src = b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  const name = clip(src.name, 80), model = typeof src.model === 'string' ? src.model.trim() : '';
  const strict = readListStrict(dataDir, AGENTS_FILE);
  if (strict.corrupt) return { status: 409, ok: false, error: 'CORRUPT_AGENTS_STORE', message: 'custom_agents.json 已损坏，拒绝覆盖现场' };
  const list = strict.list, old = src.id ? list.find((a) => a && a.id === String(src.id)) : null;
  if (!name) return { status: 400, ok: false, error: 'name_required' };
  if (!model) return { status: 400, ok: false, error: 'model_required', message: 'model 必须是非空字符串：不许用数组/对象/空值把未授权模型洗进白名单' };
  if (src.id && !old) return { status: 404, ok: false, error: 'agent_not_found' };
  const g = gate ? gate(model) : { allowed: true };
  if (!g.allowed) return { status: 403, ok: false, error: g.reason || 'MODEL_NOT_AUTHORIZED', message: g.message };
  const known = new Set(readList(dataDir, CHAINS_FILE).map((c) => c && c.id));
  const rawIds = src.chainIds === undefined ? [] : src.chainIds;
  if (!Array.isArray(rawIds)) return { status: 400, ok: false, error: 'chainIds_must_be_array' };
  const ids = [...new Set(rawIds.map((i) => String(i)))], unknown = ids.filter((i) => !known.has(i));
  if (unknown.length) return { status: 400, ok: false, error: 'unknown_chain_ids', unknown };
  const p = src.plugins && typeof src.plugins === 'object' ? (Array.isArray(src.plugins) ? src.plugins.map((n) => [n, true]) : Object.entries(src.plugins)) : [];
  const rules = (Array.isArray(src.rules) ? src.rules : String(src.rules || '').split(/\r?\n/)).map((r) => clip(r, 300)).filter(Boolean).slice(0, 30);
  const now = new Date().toISOString();
  const agent = { id: old?.id || `ag-${crypto.randomBytes(4).toString('hex')}`, name, persona: clip(src.persona, 2000), model, chainIds: ids,
    plugins: Object.fromEntries(p.map(([k, v]) => [clip(k, 60), Boolean(v)])), rules, createdAt: old?.createdAt || now, updatedAt: now };
  writeList(dataDir, AGENTS_FILE, old ? list.map((a) => (a?.id === agent.id ? agent : a)) : [...list, agent].slice(-MAX_AGENTS));
  return { status: 200, ok: true, agent };
}

/** 把某个定制 Agent 的人设 + 专属规则 + 勾选短链组装成 system 注入块（builtin_locks 的 x-cage-agent-id 分支用） */
export function buildAgentBlock(dataDir, a) {
  const all = readList(dataDir, CHAINS_FILE), chains = ((a && a.chainIds) || []).map((id) => all.find((c) => c && c.id === id)).filter(Boolean);
  return [`[定制 Agent「${a?.name || ''}」· 只按下面的人设、专属规则和短链行事]`, a?.persona ? `人设：${a.persona}` : '',
    ...(a?.rules?.length ? ['专属规则：', ...a.rules.map((r, i) => `${i + 1}. ${r}`)] : []),
    ...(chains.length ? ['可调用短链（每条都是独立完整、可复用的步骤，直接照做，不准跳步）：', ...chains.map((c, i) => `${i + 1}. 「${c.name}」${c.pre ? `前置：${c.pre}｜` : ''}步骤：${(c.steps || []).map((s) => clip(s, 80)).join(' → ')}${c.post ? `｜后置：${c.post}` : ''}｜来源：${c.sourceFile}`)] : [])].filter(Boolean).join('\n');
}
