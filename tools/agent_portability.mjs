// tools/agent_portability.mjs — 大包《Agent 携号转网 终极规划 v1》（独立外置工具 · 零依赖）
//
// 大包第 2 节五个部件，本文件承载 ①②⑤ 三个：
//   ① Spec      统一 agent.json —— agent 的"SIM 卡"        → exportAgentSim / AGENT_SPEC_VERSION
//   ② Adapter   从 Dify 等导入导出                          → importExternalAgentToSim（含裸字符串工具名）
//   ⑤ Plugin    能力插件，独立 semver 版本，随时更新        → validatePluginDeps（插件像 npm 包，agent 像 package.json）
// 大包第 4 节：插件声明"依赖哪些插件、什么版本范围"，插件更新不影响 agent 本身 → semver 范围校验 + 缺失/不兼容逐条列出。
// 大包第 6 节风险②：spec 表达不全，搬过去会丢东西 → 必须诚实标注"损耗率" → lossReport。
// 本文件另加 roundTripPortabilityCheck：导出→导入→再导出，逐字段比对，证明"搬家不丢件"不是嘴上说说。
//
// 红线（一次都不许破）：任何出口的字符串都先过 redactSecrets；SIM 卡与损耗报告里零明文密钥。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readUserLayer, saveUserProfile, upsertUserLink } from '../core/user_links.mjs';
import { redactSecrets } from '../cage-app/auto_backup.mjs';

export const AGENT_SPEC_VERSION = 'agent.sim.v1';
const sha12 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const scrubStr = (v) => redactSecrets(String(v ?? '')).text;
const scrubObj = (v) => JSON.parse(redactSecrets(JSON.stringify(v ?? null)).text);

/** 插件清单规范化：接受 ['a','b@1.2.3'] / [{name,version}] / {a:'^1.0.0'} 三种形态，全部收敛成 [{name, version}] */
export function normalizePlugins(plugins) {
  const out = [];
  const push = (name, version) => {
    const n = scrubStr(name).trim();
    if (!n) return;
    out.push({ name: n, version: scrubStr(version ?? '*').trim() || '*' });
  };
  if (Array.isArray(plugins)) {
    for (const p of plugins) {
      if (typeof p === 'string') {
        const at = p.lastIndexOf('@');
        if (at > 0) push(p.slice(0, at), p.slice(at + 1)); else push(p, '*');
      } else if (p && typeof p === 'object') push(p.name ?? p.id ?? p.plugin, p.version ?? p.range ?? p.semver);
    }
  } else if (plugins && typeof plugins === 'object') {
    for (const [k, v] of Object.entries(plugins)) push(k, typeof v === 'string' ? v : (v?.version ?? '*'));
  }
  // 同名插件只留最后一条声明（后写的覆盖先写的），绝不因为重复声明就把同一插件算两遍
  const map = new Map();
  for (const p of out) map.set(p.name, p);
  return [...map.values()];
}

/** 解析 semver：接受 1 / 1.2 / 1.2.3，可带 -prerelease；非法返回 null（不猜、不兜底成 0.0.0） */
export function parseSemver(v) {
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?\s*$/.exec(String(v ?? ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2] ?? 0), patch: Number(m[3] ?? 0), prerelease: m[4] || '' };
}
const cmpSemver = (a, b) => (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch);

/**
 * 独立 semver 版本范围校验（零依赖，绝不引第三方包）：
 * 支持 `*` / `1.2.3`（精确） / `^1.2.3` / `~1.2.3` / `>=1.2.0 <2.0.0`（空格=且，`||`=或）。
 * 任一侧解析失败 → 一律 false（绝不"看不懂就当通过"，那等于没校验）。
 */
export function satisfiesSemver(version, range = '*') {
  const v = parseSemver(version);
  if (!v) return false;
  const test = (clause) => {
    const c = String(clause || '*').trim();
    if (!c || c === '*' || c === 'x' || c === 'latest') return true;
    const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(c);
    if (!m) return false;
    const target = parseSemver(m[2]);
    if (!target) return false;
    const op = m[1] || '=';
    const d = cmpSemver(v, target);
    switch (op) {
      case '=': return d === 0;
      case '>=': return d >= 0;
      case '<=': return d <= 0;
      case '>': return d > 0;
      case '<': return d < 0;
      case '^': {
        if (d < 0) return false;
        if (target.major > 0) return v.major === target.major;
        if (target.minor > 0) return v.major === 0 && v.minor === target.minor;
        return d === 0;
      }
      case '~': return d >= 0 && v.major === target.major && v.minor === target.minor;
      default: return false;
    }
  };
  for (const g of String(range).split('||')) {
    const clauses = g.trim().split(/\s+/).filter(Boolean);
    if (clauses.length === 0) return true;
    if (clauses.every(test)) return true;
  }
  return false;
}

/**
 * 插件依赖声明与独立版本校验：
 * declared = agent.json 里写的 [{name,version}]；resolved = 环境里实际可用的 [{name,version}]（或 {name:version}）。
 * 返回 { ok, satisfied, missing, incompatible, extraPlugins }；ok 的条件是「一个都不缺、一个都不版本不符」。
 */
export function validatePluginDeps(declared, resolved = []) {
  const want = normalizePlugins(declared);
  const have = new Map(normalizePlugins(resolved).map((p) => [p.name, p]));
  const satisfied = [];
  const missing = [];
  const incompatible = [];
  for (const w of want) {
    const got = have.get(w.name);
    if (!got) { missing.push({ name: w.name, version: w.version, reason: 'plugin_not_installed' }); continue; }
    if (satisfiesSemver(got.version, w.version)) satisfied.push({ name: w.name, version: w.version, resolved: got.version });
    else incompatible.push({ name: w.name, version: w.version, resolved: got.version, reason: 'version_out_of_range' });
  }
  const used = new Set(want.map((w) => w.name));
  return {
    ok: missing.length === 0 && incompatible.length === 0,
    satisfied, missing, incompatible,
    extraPlugins: [...have.values()].filter((p) => !used.has(p.name)),
    declaredCount: want.length,
  };
}

/** 导出本地 Agent 为标准可携号转网的 agent.json（SIM 卡），全字段递归脱敏，零明文密钥 */
export function exportAgentSim(dataDir, { name = 'newtype-agent', persona = '', model = 'deepseek-chat', chainIds = [], plugins = [] } = {}) {
  const dir = dataDir ? String(dataDir) : '';
  const layer = dir ? readUserLayer(dir) : { me: {}, preferences: {}, links: [] };
  const specCore = scrubObj({
    specVersion: AGENT_SPEC_VERSION,
    name: String(name),
    persona: String(persona || ''),
    model: String(model),
    userLayer: { me: layer.me, preferences: layer.preferences },
    links: (Array.isArray(layer.links) ? layer.links : []).slice(-50),
    chainIds: Array.isArray(chainIds) ? chainIds : [],
    // ⑤ 插件像 npm 包：能力独立版本，agent 只声明依赖与版本范围，插件更新不动 agent 本身
    plugins: normalizePlugins(plugins),
    connectors: { protocols: ['openai', 'anthropic', 'mcp-stdio'] },
    boundaries: { zeroReward: true, noUnauthorizedSwitch: true },
  });
  return { ...specCore, contentHash: sha12(specCore), exportedAt: new Date().toISOString() };
}

/**
 * 外部平台 Agent（Dify DSL / 通用 JSON / 标准 agent.sim.v1）搬家导入本地，产出精确搬家损耗报告。
 * 原则：① 任何字段都先脱敏再落地；② 认不出的字段一律记进 lostFields，绝不静默丢件；
 *      ③ 导入的 links 走 upsertUserLink，单条非法就跳过并记进 lostFields（坏一条不许炸整次搬家）。
 */
export function importExternalAgentToSim(rawObj, dataDir) {
  if (!rawObj || typeof rawObj !== 'object') throw new Error('importExternalAgentToSim: 无效的外部 Agent 对象');
  const isSim = rawObj.specVersion === AGENT_SPEC_VERSION;
  const mappedFields = [];
  const lostFields = [];

  let name = 'imported-agent';
  let persona = '';
  let model = 'deepseek-chat';
  let chainIds = [];
  let preferences = {};
  let plugins = [];
  let pluginReport = null;

  if (isSim) {
    name = scrubStr(rawObj.name || name); mappedFields.push('name');
    persona = scrubStr(rawObj.persona || ''); mappedFields.push('persona');
    model = scrubStr(rawObj.model || model); mappedFields.push('model');
    chainIds = scrubObj(Array.isArray(rawObj.chainIds) ? rawObj.chainIds : []); mappedFields.push('chainIds');
    const safeMe = scrubObj(rawObj.userLayer?.me || {});
    preferences = scrubObj(rawObj.userLayer?.preferences || {}); mappedFields.push('userLayer.preferences');
    if (rawObj.userLayer?.me) mappedFields.push('userLayer.me');
    if (Array.isArray(rawObj.links)) mappedFields.push('links');
    if (Array.isArray(rawObj.plugins)) { plugins = normalizePlugins(rawObj.plugins); mappedFields.push('plugins'); }
    // 插件依赖校验：声明了却拿不到 → 这条必须说出来，不许搬完才发现跑不起来
    if (plugins.length) pluginReport = validatePluginDeps(plugins, rawObj.pluginResolved || []);
    if (dataDir) {
      saveUserProfile(dataDir, { me: safeMe, preferences });
      for (const l of scrubObj(Array.isArray(rawObj.links) ? rawObj.links : [])) {
        if (!l?.chainId) { lostFields.push('links[no chainId]'); continue; }
        try { upsertUserLink(dataDir, l); } catch (e) { lostFields.push(`links[${l.chainId}]:${String(e?.message || e).slice(0, 40)}`); }
      }
    }
  } else {
    // Dify / 通用外部平台字段映射（全字段强制脱敏）
    const appName = rawObj.app?.name || rawObj.name;
    if (appName) { name = redactSecrets(String(appName)).text; mappedFields.push('name'); }
    const promptText = rawObj.model_config?.pre_prompt || rawObj.system_prompt || rawObj.instructions || '';
    if (promptText) { persona = redactSecrets(String(promptText)).text; mappedFields.push('persona'); }
    const extModel = rawObj.model_config?.model?.name || rawObj.model;
    if (extModel) { model = redactSecrets(String(extModel)).text; mappedFields.push('model'); }
    const tools = rawObj.model_config?.agent_mode?.tools || rawObj.tools || [];
    if (Array.isArray(tools) && tools.length) {
      // 三种真实形态都要接住，绝不静默丢件：① {tool_name} ② {name} ③ 裸字符串（不少平台直接给 "query_db"）
      const toolName = (t, i) => {
        if (typeof t === 'string' || typeof t === 'number') return String(t); // ★ 裸字符串不许被当成 undefined 丢掉
        const got = t?.tool_name ?? t?.name ?? t?.tool ?? t?.id;
        return got === undefined || got === null || got === '' ? `ext-tool-${i + 1}` : String(got); // 占位名只给真的没名字的
      };
      chainIds = scrubObj(tools.map((t, i) => toolName(t, i))); // 逐元素脱敏，含裸字符串
      mappedFields.push('tools->chainIds');
    }
    // 外部平台若已声明插件，同样接住并校验（⑤ 插件独立版本在对岸也要能搬）
    const extPlugins = rawObj.plugins || rawObj.plugin_list || rawObj.dependencies;
    if (extPlugins) {
      plugins = normalizePlugins(extPlugins);
      if (plugins.length) { mappedFields.push('plugins'); pluginReport = validatePluginDeps(plugins, rawObj.pluginResolved || []); }
    }
    // 识别无法直接搬家的平台私有字段记入损耗（绝不静默丢弃！）
    const knownTop = new Set(['app', 'name', 'model_config', 'system_prompt', 'instructions', 'model', 'tools', 'version', 'kind', 'plugins', 'plugin_list', 'dependencies', 'pluginResolved']);
    for (const k of Object.keys(rawObj)) if (!knownTop.has(k)) lostFields.push(k);
    if (rawObj.model_config?.speech_to_text) lostFields.push('model_config.speech_to_text');
    if (rawObj.model_config?.text_to_speech) lostFields.push('model_config.text_to_speech');
    if (dataDir) saveUserProfile(dataDir, { me: { importedFrom: rawObj.kind || 'external' } });
  }

  const totalFields = Math.max(1, mappedFields.length + lostFields.length);
  const coverage = Number((mappedFields.length / totalFields).toFixed(3));
  const lossRate = Number((lostFields.length / totalFields).toFixed(3));
  const sim = exportAgentSim(dataDir || '', { name, persona, model, chainIds, plugins });
  if (!dataDir && isSim) {
    if (rawObj.userLayer) sim.userLayer = scrubObj(rawObj.userLayer);
    if (Array.isArray(rawObj.links)) sim.links = scrubObj(rawObj.links);
  }
  return {
    ok: true,
    sim,
    pluginReport,
    lossReport: {
      sourceFormat: isSim ? AGENT_SPEC_VERSION : (rawObj.app ? 'dify_dsl' : 'generic_json'),
      mappedFields,
      lostFields,
      fieldCoverage: coverage,
      lossRate,
      passTarget: coverage >= 0.6 && lossRate < 0.4,
      pluginsResolved: pluginReport ? pluginReport.ok : null,
    },
  };
}

/** 逐字段深比对：返回 lost(路径字符串数组) 与 changed([{path,from,to}|{path,kind}])，数组按元素、对象按键递归 */
function diffFields(a, b, prefix = '', diffs = { lost: [], changed: [] }) {
  if (a === b) return diffs;
  const isObj = (x) => x && typeof x === 'object';
  if (!isObj(a) || !isObj(b)) { diffs.changed.push({ path: prefix || '<root>', from: a, to: b }); return diffs; }
  if (Array.isArray(a) !== Array.isArray(b)) { diffs.changed.push({ path: prefix || '<root>', kind: 'shape' }); return diffs; }
  if (Array.isArray(a)) {
    if (a.length !== b.length) diffs.changed.push({ path: `${prefix}.length`, from: a.length, to: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) diffFields(a[i], b[i], `${prefix}[${i}]`, diffs);
    return diffs;
  }
  for (const k of Object.keys(a)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (!(k in b)) diffs.lost.push(p);
    else diffFields(a[k], b[k], p, diffs);
  }
  return diffs;
}

/** 把一条 diff 路径归到它所属的规格字段上（'userLayer.preferences.tone' → 'userLayer.preferences'，'chainIds[0]' → 'chainIds'） */
function rootFieldOf(p) {
  const s = String(p).split('[')[0].split('.');
  return s.length > 1 && ['userLayer', 'connectors', 'boundaries'].includes(s[0]) ? `${s[0]}.${s[1]}` : s[0];
}

/**
 * 导出 / 导入双向无损校验：把 SIM 卡导出去（可选落盘到目标 dataDir），再导入回来，再导出一次，
 * 逐字段比对两版 SIM 卡，给出无损率与丢失/变化清单。
 * - 传 targetDir 时：真走"导入落地 → 从落地数据重建 SIM 卡"的搬家全链路（不是内存里对空气）；
 * - 不传时：走纯内存回环（只验 spec 层映射无损）。
 * 返回 { ok, losslessRate, lost, changed, canonicalFields, verifyHash }
 */
export function roundTripPortabilityCheck(sim, { targetDir } = {}) {
  if (!sim || typeof sim !== 'object') throw new Error('roundTripPortabilityCheck: 缺少待校验的 SIM 卡');
  const source = scrubObj(sim);
  const imp = importExternalAgentToSim(source, targetDir ? String(targetDir) : ''); // 第一跳：导入（可选落地）
  const rebuilt = imp.sim;                                                        // 第二跳：从导入结果再导出
  // 时间戳/内容哈希是"每次生成都不同"的元数据，单独列出核算，不算搬家丢件
  const META = new Set(['contentHash', 'exportedAt', 'updatedAt', 'lastUsed', 'lastUsedMs']);
  const isMetaPath = (p) => {
    const tail = String(p).split('.').pop();
    return META.has(rootFieldOf(p)) || META.has(tail) || /^links\[\d+\]\.id$/.test(String(p));
  };
  const diffs = diffFields(source, rebuilt);
  const lost = diffs.lost.filter((p) => !isMetaPath(p));
  const changed = diffs.changed.filter((c) => !isMetaPath(c.path));
  const metaChanged = ['contentHash', 'exportedAt'].filter((k) => source[k] !== rebuilt[k]);

  // 规格字段清单（大包第 2 节 ① SIM 卡该带的东西）：逐个核，掉一个就点名
  const canonical = ['specVersion', 'name', 'persona', 'model', 'chainIds', 'plugins', 'userLayer.preferences', 'connectors', 'boundaries'];
  const broken = new Set();
  for (const p of lost) { const f = rootFieldOf(p); if (canonical.includes(f)) broken.add(f); }
  for (const c of changed) { const f = rootFieldOf(c.path); if (canonical.includes(f)) broken.add(f); }
  // 规格字段整体缺失（对方直接没这个键）时，diffFields 记在 lost 里；这里再兜一次，防止空对象比空对象算"相等"
  for (const f of canonical) {
    const [head, sub] = f.split('.');
    const present = sub ? (source?.[head] && sub in source[head]) : (head in source);
    if (!present) { broken.add(f); if (!lost.includes(f)) lost.push(f); }
  }
  const brokenFields = [...broken];
  const losslessRate = Number(((canonical.length - brokenFields.length) / canonical.length).toFixed(3));
  return {
    ok: lost.length === 0 && changed.length === 0,
    lossless: brokenFields.length === 0,
    losslessRate,
    checkedFields: canonical.length,
    canonicalFields: canonical,
    brokenFields,
    lost,
    changed,
    metaChanged,
    // 两版卡的内容哈希各自独立（含 exportedAt），这里给出两枚哈希便于人工比对留痕
    sourceHash: sha12(source),
    rebuiltHash: sha12(rebuilt),
    verifyHash: sha12({ source: sha12(source), rebuilt: sha12(rebuilt) }),
    pluginReport: imp.pluginReport,
    lossReport: imp.lossReport,
  };
}

/** 可直接落盘的搬家验收单：跑一次回环校验并把结果写成 JSON（"30 秒搬家 demo"当场给人看） */
export function writePortabilityReport(sim, outDir, fileName = 'portability_report.json') {
  const dir = String(outDir || '');
  if (!dir) throw new Error('writePortabilityReport: 缺少输出目录');
  const roundTrip = roundTripPortabilityCheck(sim, { targetDir: path.join(dir, '.roundtrip_data') });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  fs.writeFileSync(file, JSON.stringify(roundTrip, null, 2), 'utf8');
  return { ok: roundTrip.ok, file, roundTrip };
}
