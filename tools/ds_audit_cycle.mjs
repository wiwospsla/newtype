// tools/ds_audit_cycle.mjs — 全自动 DeepSeek 自进化审计循环（零外部依赖 · 清空上下文：system 只放章程）
// 用法：node tools/ds_audit_cycle.mjs --files core/a.mjs,core/b.mjs [--out-dir data] [--reflect|--no-reflect]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = 'https://api.deepseek.com/chat/completions';
const CRED_FILE = 'C:\\Users\\admin\\.dsh\\.credentials.yaml';
const REFLECT_Q = '反思你刚才这轮审计哪里做错了，分别给自己和开发者各补 1 条硬规则，不超过 220 字';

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
  const user = files.map((rel) => `===== FILE: ${rel.replaceAll('\\', '/')} =====\n${fs.readFileSync(path.join(rootDir, rel), 'utf8')}`).join('\n\n');
  return { system: charter, user, files };
}

async function chat(fetchImpl, apiKey, messages) {
  const res = await fetchImpl(API_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model: 'deepseek-chat', messages, temperature: 0 }) });
  if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}: ${String(await res.text().catch(() => '')).slice(0, 300)}`);
  const text = (await res.json())?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('DeepSeek 返回空内容');
  return text;
}

/** 主流程：第 1 轮 [system=章程, user=源码]；reflect 时第 2 轮在同一对话后追加自省追问。返回落盘路径 */
export async function runDsAuditCycle({ rootDir = ROOT, files, outDir = 'data', reflect = true, fetchImpl = globalThis.fetch, apiKey = readApiKey(), now = Date.now } = {}) {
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
  return { auditFile, reflectFile, auditText: audit };
}

export function parseArgs(argv) {
  const o = { files: [], outDir: 'data', reflect: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') o.files = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out-dir') o.outDir = argv[++i];
    else if (a === '--reflect') o.reflect = true;
    else if (a === '--no-reflect') o.reflect = false;
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runDsAuditCycle(parseArgs(process.argv.slice(2))).then((r) => { console.log(`审计已落盘: ${r.auditFile}`); if (r.reflectFile) console.log(`自省已落盘: ${r.reflectFile}`); })
    .catch((e) => { console.error(`❌ ${e.message}`); process.exit(1); });
}
