// tools/ds_audit_cycle.mjs — 全自动 DeepSeek 自进化审计循环（零外部依赖 · 无 system · 三条短问对抗审查）
// 用法：node tools/ds_audit_cycle.mjs --files core/a.mjs,core/b.mjs [--out-dir data] [--reflect|--no-reflect] [--apply-rules] [--with-exoskeleton]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = 'https://api.deepseek.com/chat/completions';
const CRED_FILE = process.env.DSH_CREDENTIALS_FILE || path.join(os.homedir(), '.dsh', '.credentials.yaml');

/** 三条短问：无预设立场、不让 DS 修 Bug，只扮演测试员/用户提问 */
export const SHORT_ADVERSARIAL_QUESTIONS = Object.freeze([
  '读全部代码，按功能和模块分类查出真实问题；正常评测结论与四段论挑刺（1.真实缺陷 2.隐藏前提 3.二阶后果 4.盲区）分开写。',
  '哪些公式真连到了执行器（改工具/参数/拦截），哪些只是输出文本或打分？',
  '刚才你哪里查漏了或没听懂？给自己和开发者各立 1 条短规则。',
]);
/** 向后兼容旧导出名：指向第 1 条短问 */
export const REQUIRED_SECTIONS_PROMPT = SHORT_ADVERSARIAL_QUESTIONS[0];

/** 读 Key：环境变量优先，回退 .credentials.yaml 里的 DEEPSEEK_API_KEY；都没有返回 ''（调用方负责报错） */
export function readApiKey(env = process.env, credFile = CRED_FILE) {
  if (env.DEEPSEEK_API_KEY) return String(env.DEEPSEEK_API_KEY).trim();
  let text = '';
  try { text = fs.readFileSync(credFile, 'utf8'); } catch { return ''; }
  const m = text.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/m);
  return m ? m[1].trim() : '';
}

/** 外骨骼参考：真实静态扫描事实（file:line），只摘与被审文件相关的命中；是事实清单，不是结论，DS 仍须自己读代码核实 */
export async function buildExoskeletonContext(rootDir, relFiles) { // 动态 import：本文件静态依赖仍只有 node: 内置，扫描器只在 --with-exoskeleton 时才加载
  const { runShishanScan } = await import('./shishan_scanner.mjs');
  const want = new Set(relFiles.map((r) => r.replaceAll('\\', '/'))); const { report, facts } = runShishanScan(rootDir);
  const hits = Object.entries(report.byPerspective).flatMap(([p, xs]) => xs.filter((x) => want.has(x.file)).map((x) => `- [${p}] ${x.file}:${x.line} ${x.issue}`));
  const conflicts = report.crossConflicts.filter((c) => want.has(c.file)).map((c) => `- ${c.file} 同时触发 ${c.perspectives.join('+')}`);
  return ['【外骨骼参考：全仓静态扫描的真实事实，不是结论】', `全仓 ${facts.filesScanned} 个 .mjs，共 ${report.totalIssues} 条命中；被审文件相关 ${hits.length} 条：`, ...(hits.length ? hits : ['- （被审文件无命中，不代表没有问题）']), ...(conflicts.length ? ['跨视角冲突：', ...conflicts] : [])].join('\n');
}

/** 纯函数：system 为空（不传）；user = 第 1 条测试员短问 + 完整源码（带文件名分隔）。任一文件读不到直接抛错，不静默跳过 */
export function buildAuditPayload(rootDir, relFiles, { exoskeletonContext = '' } = {}) {
  const files = (Array.isArray(relFiles) ? relFiles : String(relFiles || '').split(',')).map((s) => String(s).trim()).filter(Boolean);
  if (!files.length) throw new Error('buildAuditPayload: 没有指定任何文件（--files）');
  const code = files.map((rel) => `===== FILE: ${rel.replaceAll('\\', '/')} =====\n${fs.readFileSync(path.join(rootDir, rel), 'utf8')}`).join('\n\n');
  const exo = exoskeletonContext ? `${exoskeletonContext}\n\n` : '';
  return { system: '', user: `${SHORT_ADVERSARIAL_QUESTIONS[0]}\n\n${exo}${code}`, files, questions: SHORT_ADVERSARIAL_QUESTIONS };
}

async function chat(fetchImpl, apiKey, messages) {
  const res = await fetchImpl(API_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model: 'deepseek-chat', messages, temperature: 0 }) });
  if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}: ${String(await res.text().catch(() => '')).slice(0, 300)}`);
  const text = (await res.json())?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('DeepSeek 返回空内容');
  return text;
}

/** 从自省文本解析「给自己（审计官）」「给开发者」两条规则；解析不到的为 '' */
export function parseReflectRules(text) {
  const s = String(text || '');
  const iSelf = s.search(/给自己/); const iDev = s.search(/给开发者/);
  const seg = (start, others) => {
    if (start < 0) return '';
    const end = Math.min(...others.filter((i) => i > start), s.length);
    return s.slice(start, end).replace(/^[^:：\n]*[:：]/, '').replace(/^[\s*#>\-\d.、)）]+/, '').replace(/\s+/g, ' ').replace(/\s*(?:\d+[.、)）]\s*)?[*#\s]*$/, '').trim();
  };
  return { auditor: seg(iSelf, [iDev]), developer: seg(iDev, [iSelf]) };
}

function appendRule(file, rule, tag) {
  if (!rule) return false;
  const text = fs.readFileSync(file, 'utf8');
  if (text.replace(/\s+/g, '').includes(rule.replace(/\s+/g, ''))) return false; // 不重复追加
  const max = Math.max(0, ...[...text.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1])));
  fs.writeFileSync(file, `${text.replace(/\s*$/, '')}\n${max + 1}. ${rule}（${tag}）\n`, 'utf8');
  return true;
}

/** 把自省规则不重复地追加进两份铁则文件，返回各自是否写入 */
export function applyReflectRules(rootDir, text) {
  const r = parseReflectRules(text);
  return {
    auditor: appendRule(path.join(rootDir, 'AUDITOR_CHARTER_V1.md'), r.auditor, '来自 DS 自省自动立规'),
    developer: appendRule(path.join(rootDir, 'PROGRAMMER_IRON_LAWS.md'), r.developer, '来自 DS 自省自动立规'),
  };
}

/** 主流程：同一会话、无 system，依次问 3 条短问（查问题 → 追问执行器 → 追问自省立规；reflect=false 停在第 2 问）。返回落盘路径 */
export async function runDsAuditCycle({ rootDir = ROOT, files, outDir = 'data', reflect = true, fetchImpl = globalThis.fetch, apiKey = readApiKey(), now = Date.now, applyRules = false, withExoskeleton = false } = {}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY（环境变量或 .credentials.yaml）');
  const list = (Array.isArray(files) ? files : String(files || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  const { user, questions } = buildAuditPayload(rootDir, files, { exoskeletonContext: withExoskeleton ? await buildExoskeletonContext(rootDir, list) : '' });
  const messages = [{ role: 'user', content: user }];
  const a1 = await chat(fetchImpl, apiKey, messages);
  messages.push({ role: 'assistant', content: a1 }, { role: 'user', content: questions[1] });
  const a2 = await chat(fetchImpl, apiKey, messages);
  let a3 = null;
  if (reflect) {
    messages.push({ role: 'assistant', content: a2 }, { role: 'user', content: questions[2] });
    a3 = await chat(fetchImpl, apiKey, messages);
  }
  const dir = path.resolve(rootDir, outDir); fs.mkdirSync(dir, { recursive: true });
  const ts = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const auditText = `${a1}\n\n## 追问（用户）：${questions[1]}\n\n${a2}\n`;
  const auditFile = path.join(dir, `ds_cycle_audit_${ts}.md`); fs.writeFileSync(auditFile, auditText, 'utf8');
  let reflectFile = null;
  if (a3 !== null) { reflectFile = path.join(dir, `ds_cycle_reflect_${ts}.md`); fs.writeFileSync(reflectFile, a3, 'utf8'); } // 只存回答：问句含"给自己/给开发者"会干扰 parseReflectRules
  let applied = null;
  if (applyRules && reflectFile) applied = applyReflectRules(rootDir, a3);
  return { auditFile, reflectFile, auditText, reflectText: a3, applied };
}

export function parseArgs(argv) {
  const o = { files: [], outDir: 'data', reflect: true, applyRules: false, withExoskeleton: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') o.files = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out-dir') o.outDir = argv[++i];
    else if (a === '--reflect') o.reflect = true;
    else if (a === '--apply-rules') o.applyRules = true;
    else if (a === '--no-reflect') o.reflect = false;
    else if (a === '--with-exoskeleton') o.withExoskeleton = true;
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runDsAuditCycle(parseArgs(process.argv.slice(2))).then((r) => { console.log(`审计已落盘: ${r.auditFile}`); if (r.reflectFile) console.log(`自省已落盘: ${r.reflectFile}`); })
    .catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
}
