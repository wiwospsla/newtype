// cage-app/plugin_bus.mjs — 插件总线（零依赖）：架构级强制全透明。
// 插件 = { name, label?, description?, canDisable?, onRequest(ctx)?, onResponseComplete(ctx)? }。同名注册即替换（热更新）。
// 总线在每个插件调用前后自动快照 ctx（system / messages / tools / tool_choice / response_format / blockResponse / violation / traceNotes），
// 对比出 changes 落盘 dataDir/live_traces.json（最近 30 轮）；插件开关落 dataDir/plugin_toggles.json。插件自己一行日志都不用写。
// 任一插件抛错/超时只记入 errors，绝不影响正常转发。把 .mjs 文件放进 plugins 目录即可热加载。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { noteFault } from '../core/safe_io.mjs';

const HOOK_TIMEOUT_MS = 3000;
const SCAN_INTERVAL_MS = 1000;
const MAX_ERRORS = 50;
const MAX_ROUNDS = 30;
export const TRACES_FILE = 'live_traces.json';
export const TOGGLES_FILE = 'plugin_toggles.json';

const cap = (s, n) => String(s ?? '').slice(0, n), j = (v, n = 600) => (v === undefined || v === null || v === '' ? '' : cap(typeof v === 'string' ? v : JSON.stringify(v), n));
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : '');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };

/** 对 ctx 拍快照：只取会被插件改动的那些字段 */
const hash12 = (v) => { let s = ''; try { s = JSON.stringify(v) ?? ''; } catch { s = String(v); } return crypto.createHash('sha256').update(s).digest('hex').slice(0, 12); };
function snap(ctx) {
  const b = ctx.body || {}, msgs = Array.isArray(b.messages) ? b.messages : [];
  const system = [textOf(b.system), ...msgs.filter((m) => m && /^(system|developer)$/.test(m.role)).map((m) => textOf(m.content))].filter(Boolean).join('\n');
  return {
    // messagesHash：全部 messages 的内容指纹。插件原地改写某条消息而条数不变时，条数对比看不出来，靠它兜住白盒盲区
    messagesHash: hash12(msgs), nonSystemHash: hash12(msgs.filter((m) => !(m && /^(system|developer)$/.test(m.role)))),
    system, messages: msgs.length, model: j(b.model),
    tools: (Array.isArray(b.tools) ? b.tools : []).map((t) => t?.function?.name || t?.name || '?'),
    tool_choice: j(b.tool_choice), response_format: j(b.response_format),
    blockResponse: j(ctx.blockResponse, 300), violation: j(ctx.violation, 400), traceNotes: j(ctx.traceNotes, 20000),
  };
}
/** 前后快照对比 -> changes[]；system 用公共前后缀算出真正新增/被剥掉的原文 */
function diff(a, b) {
  const out = [];
  if (a.system !== b.system) {
    const m = Math.min(a.system.length, b.system.length); let p = 0, s = 0;
    if (b.system.startsWith(a.system)) p = a.system.length; // 纯追加
    else if (b.system.endsWith(a.system)) s = a.system.length; // 纯前插
    else {
      while (p < m && a.system[p] === b.system[p]) p++;
      while (s < m - p && a.system[a.system.length - 1 - s] === b.system[b.system.length - 1 - s]) s++;
    }
    const c = { field: 'system', before: `${a.system.length}字`, after: `${b.system.length}字`, addedText: cap(b.system.slice(p, b.system.length - s), 8000) };
    const gone = a.system.slice(p, a.system.length - s);
    if (gone) c.removedText = cap(gone, 2000);
    out.push(c);
  }
  if (a.messages !== b.messages) out.push({ field: 'messages', before: a.messages, after: b.messages });
  // 仅 system 文本被改（已由 system 字段给出原文 diff）不重复报；其余原地改写一律捕获
  else if (a.messagesHash !== b.messagesHash && (a.nonSystemHash !== b.nonSystemHash || a.system === b.system)) out.push({ field: 'messages_content_modified', before: a.messagesHash, after: b.messagesHash, count: b.messages });
  const added = b.tools.filter((x) => !a.tools.includes(x)), removed = a.tools.filter((x) => !b.tools.includes(x));
  if (added.length || removed.length) out.push({ field: 'tools', before: a.tools.join(','), after: b.tools.join(','), added, removed });
  for (const f of ['model', 'tool_choice', 'response_format', 'blockResponse', 'violation']) if (a[f] !== b[f]) out.push({ field: f, before: a[f], after: b[f] });
  // traceNotes 是「审计让位/豁免」的唯一凭据：一旦被截断（2400 字上限）或超长，就不该只出现在 changes 里等用户翻，
  // 所以这里用 traceNoteFull 报出全文（不截断），否则「豁免 NO_PREMISE_REVISION」这条留痕会在长轨迹下被前段吃掉
  if (a.traceNotes !== b.traceNotes) out.push({ field: 'traceNoteFull', before: a.traceNotes, after: b.traceNotes });
  return out;
}

export function createBus(dataDir = '') {
  const plugins = new Map();
  const errors = [];
  const fileMtime = new Map(); // 文件 -> mtime
  const fileOwns = new Map(); // 文件 -> 该文件注册的插件名
  const rounds = []; const roundByCtx = new WeakMap();
  let lastScan = 0, dir = dataDir, loaded = false, seq = 0;

  const fail = (plugin, hook, e) => {
    errors.push({ plugin, hook, error: String((e && e.message) || e), at: new Date().toISOString() });
    if (errors.length > MAX_ERRORS) errors.shift();
  };
  const register = (p) => {
    if (!p || typeof p.name !== 'string' || !p.name) throw new Error('plugin.name 必填');
    plugins.set(p.name, p);
    return p.name;
  };
  const unregister = (name) => plugins.delete(name);
  const toggles = () => (dir ? readJson(path.join(dir, TOGGLES_FILE), {}) : {});
  const load = () => { if (!loaded && dir) { loaded = true; const old = readJson(path.join(dir, TRACES_FILE), []); if (Array.isArray(old)) rounds.unshift(...old.slice(-MAX_ROUNDS)); } };
  const persist = () => { try { if (dir) writeJson(path.join(dir, TRACES_FILE), rounds); } catch (e) { noteFault('plugin_bus.1', e, null); /* 落盘失败绝不影响转发 */ } };
  const describe = () => { const t = toggles(); return [...plugins.values()].map((p) => ({ name: p.name, label: p.label || p.name, description: p.description || '', canDisable: p.canDisable !== false, enabled: p.canDisable === false || t[p.name] !== false })); };

  function roundOf(ctx) {
    let r = roundByCtx.get(ctx);
    if (!r) {
      const b = ctx.body || {}, users = (Array.isArray(b.messages) ? b.messages : []).filter((m) => m?.role === 'user').map((m) => textOf(m.content).trim()).filter(Boolean);
      // traceNotes：插件写入的「豁免/让位/预算裁剪」审计凭据。round 里必须真实持有，否则 diff 只在内存比一下就丢，
      // 用户翻 live_traces.json 永远看不到“为什么这次没判违规”（白盒盲区：靠猜，不可查证）。
      r = { id: `${Date.now().toString(36)}-${++seq}`, at: new Date().toISOString(), model: j(b.model), protocol: ctx.protocol || '', path: ctx.pathname || '', user: cap(users.at(-1), 500), blocked: false, traceNotes: [], request: [], response: [] };
      roundByCtx.set(ctx, r); rounds.push(r);
      if (rounds.length > MAX_ROUNDS) rounds.shift();
    }
    return r;
  }

  async function run(hook, ctx) {
    dir ||= ctx.dataDir || ''; load();
    const round = roundOf(ctx), bucket = hook === 'onRequest' ? round.request : round.response, t = toggles();
    for (const p of [...plugins.values()]) {
      if (typeof p[hook] !== 'function') continue;
      const enabled = p.canDisable === false || t[p.name] !== false;
      const rec = { plugin: p.name, label: p.label || p.name, hook, enabled, skipped: !enabled, durationMs: 0, changes: [], blocked: false, violation: '', error: '' };
      bucket.push(rec);
      if (!enabled) continue; // 被手动关闭：跳过但照样留痕
      const before = snap(ctx), t0 = performance.now(); let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => p[hook](ctx)),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('hook timeout')), HOOK_TIMEOUT_MS); }),
        ]);
      } catch (e) { fail(p.name, hook, e); rec.error = String((e && e.message) || e); } finally { clearTimeout(timer); }
      rec.durationMs = Math.round((performance.now() - t0) * 100) / 100;
      const after = snap(ctx);
      rec.changes = diff(before, after);
      rec.blocked = !before.blockResponse && Boolean(after.blockResponse);
      if (after.violation !== before.violation) rec.violation = after.violation;
      if (hook === 'onRequest' && ctx.blockResponse) { round.blocked = true; break; } // 已物理拦截，后续插件不再处理
    }
    persist();
    return ctx;
  }

  function setEnabled(name, enabled) {
    const p = plugins.get(name);
    if (!p) return { ok: false, status: 404, error: 'plugin_not_found', name };
    if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'enabled_must_be_boolean' };
    if (!enabled && p.canDisable === false) return { ok: false, status: 403, error: 'plugin_not_disableable', name };
    if (!dir) return { ok: false, status: 500, error: 'no_data_dir' };
    fs.mkdirSync(dir, { recursive: true });
    writeJson(path.join(dir, TOGGLES_FILE), { ...toggles(), [name]: enabled });
    return { ok: true, name, enabled };
  }

  // 扫描插件目录：新增/修改的 .mjs 重新 import（带 mtime 破缓存），删除的文件自动注销其插件
  async function scan(pluginDir) {
    if (!pluginDir || Date.now() - lastScan < SCAN_INTERVAL_MS) return;
    lastScan = Date.now();
    let files = [];
    try { files = fs.readdirSync(pluginDir).filter((f) => f.endsWith('.mjs')).map((f) => path.join(pluginDir, f)); } catch (e) { noteFault('plugin_bus.2', e, null); /* 无目录即无插件 */ }
    for (const [file, names] of fileOwns) {
      if (!files.includes(file)) { names.forEach(unregister); fileOwns.delete(file); fileMtime.delete(file); }
    }
    for (const file of [...fileMtime.keys()]) if (!files.includes(file)) fileMtime.delete(file); // 加载失败的文件不在 fileOwns 里，删除后也不留僵尸 mtime
    for (const file of files) {
      let m; try { m = fs.statSync(file).mtimeMs; } catch { continue; }
      if (fileMtime.get(file) === m) continue;
      fileMtime.set(file, m);
      try {
        const mod = await import(`${pathToFileURL(file).href}?v=${m}`);
        fileOwns.set(file, [].concat(mod.default ?? mod.plugin ?? []).map(register));
      } catch (e) { fail(path.basename(file), 'load', e); }
    }
  }

  return { register, unregister, run, scan, errors, setEnabled, describe, list: () => [...plugins.keys()], traces: () => { load(); return rounds.slice().reverse(); } };
}
