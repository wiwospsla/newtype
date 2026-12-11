// tools/ds_audit_cycle.mjs — 全自动 DeepSeek 自进化审计循环（零外部依赖 · 清空上下文：system 只放章程）
// 用法：node tools/ds_audit_cycle.mjs --files core/a.mjs,core/b.mjs [--out-dir data] [--reflect|--no-reflect] [--apply-rules]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = 'https://api.deepseek.com/chat/completions';
const CRED_FILE = 'C:\\Users\\admin\\.dsh\\.credentials.yaml';
const REFLECT_Q = '反思你刚才这轮审计哪里做错了，分别给自己和开发者各补 1 条硬规则，不超过 220 字';

export const REQUIRED_SECTIONS_PROMPT = [
  '【本轮输出必须完整包含以下必要三节，缺一不可，不得偷懒省略】',
  '一、逐行评测代码/项目：严格按章程输出覆盖账本、确定缺陷表（含反例）、伪造检查表、未验证清单。',
  '二、说出来开发者 AI 的问题：基于本批代码反推开发者 AI 的具体系统性毛病。',
  '三、设计/迭代审计流程：针对本批暴露的新盲区，提出可执行的审计动作。',
  '请分析全部代码，每次都读全部代码，然后按照功能分类和模块分类指定各自最全面的角度查。',
].join('\n');

/** 读 Key：环境变量优先，回退 .credentials.yaml 里的 DEEPSEEK_API_KEY；都没有返回 ''（调用方负责报错） */
export function readApiKey(env = process.env, credFile = CRED_FILE) {
  if (env.DEEPSEEK_API_KEY) return String(env.DEEPSEEK_API_KEY).trim();
  let text = '';
  try { text = fs.readFileSync(credFile, 'utf8'); } catch { return ''; }
  const m = text.match(/^\s*DEEPSEEK_API_KEY\s*:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/m);
  return m ? m[1].trim() : '';
}

/** 纯函数：system 只含 AUDITOR_CHARTER_V1.md 原文；user 是 --files 的完整源码（带文件名分隔）。任一文件读不到直接抛错，不静默跳过 */
export function buildAuditPayload(rootDir, relFiles) {
  const files = (Array.isArray(relFiles) ? relFiles : String(relFiles || '').split(',')).map((s) => String(s).trim()).filter(Boolean);
  if (!files.length) throw new Error('buildAuditPayload: 没有指定任何文件（--files）');
  const charter = fs.readFileSync(path.join(rootDir, 'AUDITOR_CHARTER_V1.md'), 'utf8');
  if (!charter.trim()) throw new Error('buildAuditPayload: AUDITOR_CHARTER_V1.md 为空');
  const code = files.map((rel) => `===== FILE: ${rel.replaceAll('\\', '/')} =====\n${fs.readFileSync(path.join(rootDir, rel), 'utf8')}`).join('\n\n');
  const user = `${REQUIRED_SECTIONS_PROMPT}\n\n${code}`;
  return { system: charter, user, files };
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

/** 主流程：第 1 轮 [system=章程, user=源码]；reflect 时第 2 轮在同一对话后追加自省追问。返回落盘路径 */
export async function runDsAuditCycle({ rootDir = ROOT, files, outDir = 'data', reflect = true, fetchImpl = globalThis.fetch, apiKey = readApiKey(), now = Date.now, applyRules = false } = {}) {
  if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY（环境变量或 .credentials.yaml）');
  const { system, user } = buildAuditPayload(rootDir, files);
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const audit = await chat(fetchImpl, apiKey, messages);
  const dir = path.resolve(rootDir, outDir); fs.mkdirSync(dir, { recursive: true });
  const ts = new Date(now()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const auditFile = path.join(dir, `ds_cycle_audit_${ts}.md`); fs.writeFileSync(auditFile, audit, 'utf8');
  let reflectFile = null;
  if (reflect) {
    const text = await chat(fetchImpl, apiKey, [...messages, { role: 'assistant', content: audit }, { role: 'user', content: REFLECT_Q }]);
    reflectFile = path.join(dir, `ds_cycle_reflect_${ts}.md`); fs.writeFileSync(reflectFile, text, 'utf8');
  }
  let applied = null;
  if (applyRules && reflectFile) applied = applyReflectRules(rootDir, fs.readFileSync(reflectFile, 'utf8'));
  return { auditFile, reflectFile, auditText: audit, applied };
}

export function parseArgs(argv) {
  const o = { files: [], outDir: 'data', reflect: true, applyRules: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') o.files = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out-dir') o.outDir = argv[++i];
    else if (a === '--reflect') o.reflect = true;
    else if (a === '--apply-rules') o.applyRules = true;
    else if (a === '--no-reflect') o.reflect = false;
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runDsAuditCycle(parseArgs(process.argv.slice(2))).then((r) => { console.log(`审计已落盘: ${r.auditFile}`); if (r.reflectFile) console.log(`自省已落盘: ${r.reflectFile}`); })
    .catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
}
