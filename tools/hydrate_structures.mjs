// tools/hydrate_structures.mjs — 外部灌装脚本（零外部依赖 · 独立可拆卸）
//
// 真问题：dataDir 下已有 experiences_data.json / scold_lessons.json / custom_rules.json，
// 但 5 个新结构（negative_space / ace_playbook / short_chains / user_links / sheaf_sections）全是空的。
// 本脚本只做一件事：把已有经验一次性真实提纯、灌进这 5 个结构，且每条落点都能溯源回原始条目。
//
// 铁律（一次都不许破）：
//   1. 绝不静默丢件：每条输入要么落进某个结构，要么记进 skippedNoise / rejected 并写清原因，一条都不许凭空消失。
//   2. 空泛口号不进账本：走 addAntiChain / upsertDeltaEntry 的正规闸门，闸门拒收的如实记进 rejected。
//   3. 幂等：重复跑不产生重复条目（底层模块本身按 key/contentHash 去重，short_chains 自己按 contentHash 去重）。
//   4. 零 cwd 依赖：所有模块用相对本文件的路径导入，dataDir 一律走参数/CLI，临时目录也能跑（对口经验1）。
//   5. 写盘前 mkdirSync(recursive)（对口经验1：子目录不存在时 execFileSync/写文件直接 ENOENT）。
//   6. 空目录也必须把 5 个结构初始化成空结构落盘：底层模块全是"懒创建"（读不到返回空数组、从不主动写文件），
//      否则空目录跑完只有 short_chains / hydrate_report 两个文件，其余结构下游一读就是 MISSING 而不是"有 0 条"。
//      这一条只在本脚本里补一次（组件外置），绝不去改 core 模块给每个加 ensureXxx——笼子只严不胖。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { addAntiChain, addTaboo, readNegativeSpace, NEGATIVE_FILE } from '../core/negative_space.mjs';
import { upsertUserLink, readUserLayer, LINKS_FILE } from '../core/user_links.mjs';
import { createLocalSection, recordSection, querySectionsByScope, SECTIONS_FILE } from '../core/sheaf_glue.mjs';
import { upsertDeltaEntry, readPlaybook, PLAYBOOK_FILE } from '../cage-app/ace_playbook.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LEGACY_FILES = Object.freeze(['experiences_data.json', 'scold_lessons.json', 'custom_rules.json']);
export const SHORT_CHAINS_FILE = 'short_chains.json';
export const HYDRATE_REPORT_FILE = 'hydrate_report.json';

/** 5 个新结构的空形态（与各模块 readXxx 读到的默认值逐字同形，下游读到的就是"0 条"而不是"文件不存在"） */
export const EMPTY_STRUCTURES = Object.freeze({
  [NEGATIVE_FILE]: { antiChains: [], taboos: [] },
  [PLAYBOOK_FILE]: [],
  [LINKS_FILE]: [],
  [SECTIONS_FILE]: [],
  [SHORT_CHAINS_FILE]: [],
});

const hash12 = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const txt = (v, n = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);
const num = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);

/** 噪音判定：只有排期/演示/SLO 字眼、且没有任何明确做法或雷区的条目 → 不是经验，是排期表。
 *  锚点：scene 只含「12天」「90秒demo」「冷启动」这类内容时，写进 5 个结构全是污染。 */
const NOISE_WORDS = ['12天', '90秒demo', '冷启动', '排期', '演示大纲', 'demo', '路演', '里程碑'];
const NOISE_RE = new RegExp(NOISE_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
const LESSON_FIELDS = ['trap', 'howToSucceed', 'temptingTrap', 'action', 'failReason', 'thinkingAngle', 'pivotPoint'];

/** 从各种历史形态里抽出统一规整的原子：{ id, domain, trigger, trap, action, pivot, scene, quote, hits, disputed } */
export function normalizeEntry(raw = {}, idx = 0) {
  const trap = txt(raw.trap ?? raw.temptingTrap ?? raw.failReason ?? raw.pitfall, 300);
  const action = txt(raw.howToSucceed ?? raw.action ?? raw.fix ?? raw.solution, 400);
  const pivot = txt(raw.thinkingAngle ?? raw.pivotPoint, 240);
  const trigger = txt(raw.title ?? raw.scene ?? raw.trigger ?? raw.topic, 120);
  const scene = txt(raw.scene ?? raw.context ?? '', 240);
  return {
    id: String(raw.id ?? raw.contentHash ?? `legacy-${idx}`),
    domain: txt(raw.domain ?? raw.area ?? raw.category ?? 'general', 40).toLowerCase() || 'general',
    trigger,
    trap,
    action,
    pivot,
    scene,
    quote: txt(raw.quote ?? raw.quoteRef ?? raw.sourceQuote ?? '', 120),
    hits: Math.max(1, num(raw.hits, 1)),
    disputed: raw.disputed === true || raw.archive === true || raw.archived === true,
    raw,
  };
}

/** 噪音：有 scene/trigger 命中排期演示词，且全条目没有任何 lesson 字段有实质内容 */
export function isNoise(atom = {}) {
  const hay = `${atom.scene} ${atom.trigger}`;
  if (!NOISE_RE.test(hay)) return false;
  const hasSubstance = LESSON_FIELDS.some((k) => txt(atom.raw?.[k], 400).length >= 4);
  return !hasSubstance;
}

/** 禁令抽取：custom_rules 里的禁令/红线条目 → { pattern, reason, scope } */
export function extractTaboos(atom = {}) {
  const out = [];
  const r = atom.raw || {};
  const pat = txt(r.pattern ?? r.forbid ?? r.forbidden ?? r.ban ?? '', 200);
  if (pat) out.push({ pattern: pat, reason: txt(r.reason ?? atom.trap ?? atom.action ?? '禁令', 200), scope: txt(r.scope ?? r.level ?? 'global', 20) || 'global' });
  // 形如「禁止 X / 不许 Y / 绝不 Z」的规则正文，把动词后的短语当禁忌子串（只做安全子串匹配，不生造正则）
  const body = txt(r.rule ?? r.content ?? atom.action, 400);
  const collect = (text, reasonText) => {
    // 一条正文里可能有多处禁令（禁止 A，不许 B），全收，不许只取第一个就丢后面
    const re = /(?:禁止|不许|绝不|严禁|不得|不要|别)\s*([^，。；;,.\n]{2,40})/g;
    let m;
    while ((m = re.exec(String(text ?? ''))) !== null) {
      const frag = m[1].trim();
      // 按 pattern 去重：显式 pattern 已覆盖该片段、或片段过短（单字噪音）则不重复收
      const dup = out.some((it) => it.pattern === frag || it.pattern.includes(frag) || frag.includes(it.pattern));
      if (!dup && frag.length >= 2) out.push({ pattern: frag, reason: reasonText, scope: 'global' });
    }
  };
  // 显式 pattern 与正文抽出的禁忌都要收（原来 if(!pat&&m) 会在有 pattern 时整条丢掉正文禁令 = 静默缩小）
  collect(body, body);
  // 真实失败根因：trap（雷区）本身就是一条「已知死路」，只当反链不当禁忌 → 禁忌账本漏件。
  // 有 trap 就必须同时落一条禁忌，让下游 isDeadEnd 的 taboo 分支也能当场认出这条死路。
  // reason 一律带溯源；trap 过短（纯口号，如 e4 的空 trap 或 1~3 字）不生造条目。
  const trapText = txt(atom.trap, 300);
  if (trapText.length >= 4) {
    const dup = out.some((it) => it.pattern === trapText || it.pattern.includes(trapText) || trapText.includes(it.pattern));
    if (!dup) out.push({ pattern: trapText, reason: `雷区：${txt(r.reason ?? atom.action ?? '', 160) || trapText}`, scope: 'global' });
    collect(trapText, `雷区：${trapText}`); // trap 正文里写「禁止 X」时，把 X 也收成独立禁忌子串
  }
  return out;
}

const readJsonArr = (file) => {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(d)) return d;
    for (const k of ['entries', 'items', 'data', 'experiences', 'lessons', 'rules']) if (Array.isArray(d?.[k])) return d[k];
    return [];
  } catch { return []; }
};

/** 空结构初始化：文件不存在才写空形态；已存在（哪怕内容坏了）一律不碰——绝不覆盖已有数据。
 *  只做"补位"，不做"修复"：坏 JSON 是另一个问题，不能用一个空数组把它静默抹掉。 */
export function ensureStructureFiles(dataDir) {
  const created = [];
  const existed = [];
  for (const [file, empty] of Object.entries(EMPTY_STRUCTURES)) {
    const full = path.join(dataDir, file);
    if (fs.existsSync(full)) { existed.push(file); continue; }
    const tmp = `${full}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(empty, null, 2), 'utf8');
    fs.renameSync(tmp, full);
    created.push(file);
  }
  return { created, existed };
}

/** 短链编译：带明确动作的经验 → 标准短链（post 供 planner 的 O(1) 索引） */
export function compileShortChain(atom = {}) {
  if (!atom.action || atom.action.length < 4) return null;
  const pre = [atom.domain ? `domain:${atom.domain}` : 'domain:general'];
  if (atom.trigger) pre.push(`trigger:${atom.trigger.slice(0, 40)}`);
  const post = [`solved:${hash12(atom.trap || atom.action).slice(0, 8)}`];
  const core = {
    id: `sc-${hash12({ d: atom.domain, t: atom.trap, a: atom.action }).slice(0, 10)}`,
    name: txt(atom.trigger || atom.domain, 60) || 'short-chain',
    pre,
    steps: [txt(atom.pivot || '识别诱人错路', 120), atom.action],
    post,
    fallback: txt(atom.trap ? `避开：${atom.trap}` : '无已知死路，失败后回退到人工复核', 200),
    purposeHints: asArray(atom.trigger ? [atom.domain, atom.trigger] : [atom.domain]).slice(0, 4),
    source: `legacy:${atom.id}`,
    contentHash: hash12({ d: atom.domain, t: atom.trap, a: atom.action }),
  };
  return core;
}

/**
 * 主灌装：读三个历史文件 → 提纯 → 灌 5 个结构 + short_chains.json。
 * 返回 { ok, dataDir, counts, skippedNoise[], rejected[], conflicts[], shortChainsWritten, initialized }
 */
export function hydrateStructures(dataDir, { dryRun = false } = {}) {
  const dir = String(dataDir || '');
  if (!dir) throw new Error('hydrateStructures: 缺少 dataDir');
  if (!dryRun) fs.mkdirSync(dir, { recursive: true }); // 对口经验1：目录不存在先建，否则写盘 ENOENT

  const skippedNoise = [];
  const rejected = [];
  const conflicts = [];
  const atoms = [];
  const inputFiles = [];

  for (const file of LEGACY_FILES) {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) continue;
    inputFiles.push({ file, exists: true });
    const list = readJsonArr(full);
    list.forEach((raw, i) => {
      const atom = normalizeEntry(raw, i);
      // 逐字段取：custom_rules 的规则正文常在 rule/content 里，normalizeEntry 已把它收进 action
      if (isNoise(atom)) { skippedNoise.push({ file, id: atom.id, reason: 'schedule_demo_noise', scene: atom.scene || atom.trigger }); return; }
      atoms.push({ ...atom, file });
    });
  }

  const counts = { input: atoms.length + skippedNoise.length, noise: skippedNoise.length, atoms: atoms.length, antiChains: 0, taboos: 0, tabooAntiChains: 0, ace: 0, aceRejected: 0, shortChains: 0, links: 0, sections: 0 };

  // ① negative_space：高危踩坑反链（有 trap 且不是纯口号）
  for (const a of atoms) {
    if (!a.trap || a.trap.length < 4) continue;
    const pre = [a.domain ? `domain:${a.domain}` : 'domain:general'];
    if (a.trigger) pre.push(`trigger:${a.trigger.slice(0, 40)}`);
    if (!dryRun) {
      const r = addAntiChain(dir, { pre, action: a.trap, failReason: a.action || a.trap, source: `legacy:${a.file}#${a.id}`, net: a.domain });
      if (r?.ok) counts.antiChains += 1;
    } else counts.antiChains += 1;
  }

  // ② negative_space：custom_rules 禁令
  for (const a of atoms) {
    for (const t of extractTaboos(a)) {
      if (!t.pattern || t.pattern.length < 2) continue;
      if (!dryRun) {
        addTaboo(dir, t);
      }
      counts.taboos += 1;
    }
  }

  // ②′ negative_space：禁令同时落一条反链（★ 修真实丢件：禁令「禁止 X」本身就是一条已知死路，
  //    只塞进 taboos 等于让反链账本漏掉它——下游 isDeadEnd 的 anti_chain 分支永远查不到这条）。
  //    鉴权字段：action = 禁令正文（走这条路就是撞红线），failReason = 禁令理由，source 溯源回原条目。
  for (const a of atoms) {
    for (const t of extractTaboos(a)) {
      if (!t.pattern || t.pattern.length < 2) continue;
      const pre = [a.domain ? `domain:${a.domain}` : 'domain:general', `taboo:${t.scope}`];
      if (!dryRun) {
        const r = addAntiChain(dir, { pre, action: t.pattern, failReason: t.reason || '命中禁忌', source: `legacy:${a.file}#${a.id}`, net: a.domain });
        if (r?.ok) counts.tabooAntiChains += 1;
      } else counts.tabooAntiChains += 1;
    }
  }

  // ③ ace_playbook：有明确雷区 + 正解的经验。闸门拒收的如实记进 rejected（绝不静默丢）
  for (const a of atoms) {
    if (a.disputed) { rejected.push({ file: a.file, id: a.id, reason: 'disputed' }); continue; }
    if (!a.trap || !a.action) continue; // 缺一侧分叉的不算"雷区+正解"，不计入 rejected（本就不合格）
    const entry = {
      id: `ace-legacy-${hash12({ d: a.domain, t: a.trap, x: a.action }).slice(0, 10)}`,
      trigger: a.trigger, temptingTrap: a.trap, pivotPoint: a.pivot, action: a.action,
      anchor: a.file, helpfulCount: a.hits, quoteRef: a.quote || `${a.file}#${a.id}`,
    };
    if (dryRun) { counts.ace += 1; continue; }
    const r = upsertDeltaEntry(dir, entry);
    if (r?.ok) counts.ace += 1;
    else { counts.aceRejected += 1; rejected.push({ file: a.file, id: a.id, reason: r?.reason || 'upsert_rejected', message: r?.message || '' }); }
  }

  // ④ short_chains.json：标准短链，按 contentHash 去重后原子落盘
  const chainMap = new Map();
  if (!dryRun && fs.existsSync(path.join(dir, SHORT_CHAINS_FILE))) {
    // 已有条目一律保留：优先 contentHash，其次 ab_loop 的 key / id；原来只认 contentHash，会把别处晋升的短链静默抹掉
    for (const c of readJsonArr(path.join(dir, SHORT_CHAINS_FILE))) {
      const k = c?.contentHash ?? c?.key ?? c?.id;
      if (k) chainMap.set(String(k), c);
    }
  }
  for (const a of atoms) {
    const c = compileShortChain(a);
    if (!c) continue;
    if (!chainMap.has(c.contentHash)) { chainMap.set(c.contentHash, c); counts.shortChains += 1; }
  }
  if (!dryRun) {
    const file = path.join(dir, SHORT_CHAINS_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify([...chainMap.values()], null, 2), 'utf8');
    fs.renameSync(tmp, file); // 原子替换，绝不留半截 JSON
  }

  // ⑤ user_links：按领域建经验链（同一 领域+chainId 幂等累加 confirmed）
  const byDomain = new Map();
  for (const a of atoms) {
    if (!a.action) continue;
    const arr = byDomain.get(a.domain) || [];
    arr.push(a);
    byDomain.set(a.domain, arr);
  }
  for (const [domain, list] of byDomain) {
    const chainId = `sc-domain-${domain}`;
    if (!dryRun) {
      upsertUserLink(dir, {
        type: 'experience',
        context: { domain, task: 'legacy-hydration' },
        chainId,
        params: { sourceFiles: [...new Set(list.map((x) => x.file))], lessonCount: list.length },
        confirmed: Math.max(1, list.reduce((n, x) => n + x.hits, 0)),
        cost: 1,
        source: 'hydrate_structures',
        dependsOn: list.map((x) => `legacy:${x.file}#${x.id}`).slice(0, 20),
      });
    }
    counts.links += 1;
  }

  // ⑥ sheaf_sections：按领域记录局部截面（scope = 该领域命中的结构名，values = 各结构条目数）
  for (const [domain, list] of byDomain) {
    const scope = [domain];
    const values = {
      [domain]: {
        lessons: list.length,
        domains: domain,
        sourceFiles: [...new Set(list.map((x) => x.file))],
        hydration: new Date().toISOString(),
      },
    };
    // ★ createLocalSection 会把 scope 归一成小写；键必须与 scope 同形，否则 values 会被裁空
    const key = domain.toLowerCase();
    const section = createLocalSection({ source: 'hydrate_structures', scope: scope.map((s) => s.toLowerCase()), values: { [key]: values[domain] }, chart: 'default' });
    if (!dryRun) recordSection(dir, section);
    counts.sections += 1;
  }

  // ⑦ ★ 空结构补位（修真实断点：空目录/无输入时上面 4 个模块一次都没被调用 → 文件根本不生成 → 下游读成 MISSING）
  //    放最后：已有内容的文件一律不动，只补缺失的；dryRun 一个字节都不落。
  const initialized = dryRun ? { created: [], existed: Object.keys(EMPTY_STRUCTURES) } : ensureStructureFiles(dir);

  const report = {
    ok: true,
    dataDir: dir,
    dryRun,
    inputFiles,
    counts,
    skippedNoise,
    rejected,
    conflicts,
    initialized,
    // 真实回读校验：证明结构里确实有东西（不是"写了个函数就算完成"）
    verified: dryRun ? null : {
      antiChains: readNegativeSpace(dir).antiChains.length,
      taboos: readNegativeSpace(dir).taboos.length,
      aceEntries: readPlaybook(dir).count,
      shortChains: readJsonArr(path.join(dir, SHORT_CHAINS_FILE)).length,
      links: readUserLayer(dir).links.length,
      sections: readJsonArr(path.join(dir, SECTIONS_FILE)).length,
      sectionsForFirstDomain: byDomain.size ? querySectionsByScope(dir, [...byDomain.keys()][0].toLowerCase()).length : 0,
    },
  };
  if (!dryRun) {
    const rf = path.join(dir, HYDRATE_REPORT_FILE);
    fs.writeFileSync(`${rf}.${process.pid}.tmp`, JSON.stringify(report, null, 2), 'utf8');
    fs.renameSync(`${rf}.${process.pid}.tmp`, rf);
  }
  return report;
}

/** CLI：node tools/hydrate_structures.mjs --data-dir <dir> [--dry-run] */
export function main(argv = process.argv.slice(2)) {
  const argOf = (name, fb = '') => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fb;
  };
  const dataDir = argOf('--data-dir', path.join(HERE, '..', 'data'));
  const dryRun = argv.includes('--dry-run');
  const report = hydrateStructures(dataDir, { dryRun });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
