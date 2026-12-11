// tools/auto_audit_fix_loop.mjs — 全自动无人值守「DS 审计 → Claude 修复 → L1 验真」闭环（零外部依赖 · 任何一步都不走 shell:true）
// 用法：node tools/auto_audit_fix_loop.mjs --files a.mjs,b.mjs [--max-rounds 3] [--follow-consequences] [--dry-run] [--release --commit-msg "..."]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createTopologyFiber } from '../cage-app/topology_fiber.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRED_FILES = [process.env.DSH_CREDENTIALS_FILE, path.join(ROOT, '.credentials.yaml'), path.join(os.homedir(), '.dsh', '.credentials.yaml')].filter(Boolean);
const RETRACTED = /已撤回|此条撤回|撤回|非缺陷|疑点区|疑似|不进缺陷表/;

/** 截出「缺陷表」一节正文：从含“缺陷表”的 #/## 标题到下一个同级或更高级标题；找不到返回 '' */
function defectSection(md) {
  const lines = String(md ?? '').split(/\r?\n/);
  let start = -1; let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,2})\s+(.*)$/);
    if (h && /缺陷表/.test(h[2])) { start = i + 1; level = h[1].length; break; }
  }
  if (start < 0) return '';
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,2})\s+/);
    if (h && h[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

/**
 * 纯函数：从 DS 审计报告 Markdown 提取未撤回的 P1/P2 缺陷。
 * 支持两种写法：① `### Dn — 标题` 小节（含「影响：P1/P2」行）；② 缺陷表里的 `| ... | P1/P2 | ... |` 行。
 * 状态/标题/行内出现“已撤回/非缺陷/疑似”的一律过滤；疑点区、伪造检查表等其他章节不看。返回 [{ id, severity, title, text }]。
 */
export function extractActionableBugs(auditMarkdown) {
  const body = defectSection(auditMarkdown);
  if (!body) return [];
  const bugs = [];
  const blocks = body.split(/^###\s+/m).slice(1);
  for (const blk of blocks) {
    const [head, ...rest] = blk.split(/\r?\n/);
    const text = rest.join('\n');
    const sev = text.match(/影响[^\n]*?\*{0,2}[：:]\s*\*{0,2}\s*(P[123])\b/) || text.match(/\b影响[^\n]*?\b(P[123])\b/);
    if (!sev || sev[1] === 'P3') continue;
    const status = (text.match(/状态[^\n]*/) || [''])[0];
    if (RETRACTED.test(head) || RETRACTED.test(status)) continue;
    const id = (head.match(/^\s*([A-Za-z]+\d+)\b/) || [])[1] || head.trim().slice(0, 20);
    bugs.push({ id, severity: sev[1], title: head.trim(), text: `### ${head}\n${text}`.trim() });
  }
  // 表格行写法（仅当没有小节写法命中时才补，避免同一缺陷重复）
  if (!bugs.length) {
    for (const ln of body.split(/\r?\n/)) {
      if (!/^\s*\|/.test(ln) || /^\s*\|[\s:|-]+\|\s*$/.test(ln)) continue;
      const cells = ln.split('|').slice(1, -1).map((c) => c.trim());
      const sev = cells.find((c) => /^\**P[12]\**$/.test(c));
      if (!sev || RETRACTED.test(ln)) continue;
      bugs.push({ id: cells[0].slice(0, 20), severity: sev.replace(/\*/g, ''), title: cells.join(' | ').slice(0, 120), text: ln });
    }
  }
  return bugs;
}

export function parseArgs(argv) {
  const o = { files: [], maxRounds: 3, dryRun: false, release: false, commitMsg: '', followConsequences: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') o.files = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--max-rounds') o.maxRounds = Math.max(1, parseInt(argv[++i], 10) || 3);
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--release') o.release = true;
    else if (a === '--follow-consequences') o.followConsequences = true;
    else if (a === '--commit-msg') o.commitMsg = String(argv[++i] ?? '');
  }
  return o;
}

/** 从 .credentials.yaml 读 LMUAI_API_KEY；读不到返回 ''（调用方决定是否报错） */
export function readLmuaiKey(env = process.env, files = CRED_FILES) {
  if (env.LMUAI_API_KEY) return String(env.LMUAI_API_KEY).trim();
  for (const f of files) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const m = t.match(/^\s*LMUAI_API_KEY\s*:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/m);
    if (m) return m[1].trim();
  }
  return '';
}

/** 去掉首尾引号与全部换行/空白，避免 key 带杂质导致 401 */
const cleanVal = (s) => String(s ?? '').replace(/[\r\n]/g, '').trim().replace(/^["']+|["']+$/g, '').trim();

/** 构造 claude-local.cmd 子进程 env：同一把 LMUAI key 同时注入 AUTH_TOKEN 与 API_KEY（cmd 内默认占位 token 不会再生效） */
export function buildClaudeEnv(key, baseEnv = process.env) {
  const k = cleanVal(key);
  if (!k) throw new Error('缺少 LMUAI_API_KEY（环境变量或 .credentials.yaml）');
  return {
    ...baseEnv,
    LMUAI_API_KEY: k,
    ANTHROPIC_AUTH_TOKEN: k,
    ANTHROPIC_API_KEY: k,
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:18900',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}

/** 不走 shell:true 的子进程封装；.cmd 在 Windows 上经 cmd.exe /d /s /c 启动（参数已限定为无 shell 元字符） */
function run(cmd, args, { env, cwd = ROOT } = {}) {
  let c = cmd; let a = args;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)) { c = process.env.ComSpec || 'cmd.exe'; a = ['/d', '/s', '/c', cmd, ...args]; }
  const r = spawnSync(c, a, { cwd, encoding: 'utf8', env: env ?? process.env, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, error: r.error, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const safeText = (s) => String(s).replace(/[&|<>^%"'`\r\n]/g, ' ');

const QUEUE_CAP = 10;
/** 二阶后果队列：对本轮目标文件 attachPoint，取 tactile.secondOrderConsequences，按「自身感知视角命中数」降序（高危优先），去重并排除已在目标内的文件。 */
export function buildSecondOrderQueue(fiber, targets, cap = QUEUE_CAP) {
  const own = new Set(targets.map((t) => t.replace(/\\/g, '/'))); const seen = new Map();
  for (const t of own) for (const c of fiber.attachPoint({ point: t, processPhase: 'audit' }).tactile.secondOrderConsequences) if (!own.has(c.file) && !seen.has(c.file)) seen.set(c.file, { file: c.file, hop: c.hop, from: t });
  return [...seen.values()].map((x) => ({ ...x, hits: fiber.attachPoint({ point: x.file, processPhase: 'audit' }).tactile.perspectiveHits.length })).sort((a, b) => b.hits - a.hits || a.hop - b.hop || a.file.localeCompare(b.file)).slice(0, cap);
}

/** 闭环主体。runner 可注入（测试用）：(cmd,args,opts) => { status, stdout, stderr, error } */
export function runLoop(opts, { runner = run, log = console.log, readFile = (f) => fs.readFileSync(f, 'utf8'), fiber = null } = {}) {
  if (!opts.files.length) throw new Error('缺少 --files');
  if (opts.release && !opts.commitMsg) throw new Error('--release 必须带 --commit-msg');
  const node = process.execPath; const rounds = []; let targets = [...opts.files]; let fib = fiber;
  let converged = false;
  for (let r = 1; r <= opts.maxRounds; r++) {
    log(`▶ 第 ${r} 轮：DS 审计（清空上下文，仅章程）`);
    const a = runner(node, ['tools/ds_audit_cycle.mjs', '--files', targets.join(','), '--out-dir', 'data', '--reflect', '--apply-rules']);
    if (a.status !== 0) throw new Error(`DS 审计失败（exit ${a.status}）：${(a.stderr || a.stdout || String(a.error ?? '')).slice(-500)}`);
    const auditFile = (a.stdout.match(/审计已落盘:\s*(.+)/) || [])[1]?.trim();
    if (!auditFile) throw new Error('未从 ds_audit_cycle 输出中取得审计文件路径');
    const bugs = extractActionableBugs(readFile(path.resolve(ROOT, auditFile)));
    const round = { round: r, auditFile, bugs: bugs.length, fixed: false };
    rounds.push(round);
    try { fib ??= createTopologyFiber({ rootDir: ROOT }); round.secondOrderQueue = buildSecondOrderQueue(fib, targets); } catch (e) { round.secondOrderQueue = []; round.secondOrderError = String(e?.message ?? e); }
    if (opts.followConsequences && round.secondOrderQueue.length) { round.followed = round.secondOrderQueue.map((q) => q.file); targets = [...new Set([...targets, ...round.followed])]; }
    log(`  未撤回 P1/P2 缺陷：${bugs.length}`);
    if (bugs.length === 0) { converged = true; break; }
    if (opts.dryRun) { log('  --dry-run：不修代码，停止'); break; }
    const taskFile = path.join('data', `claude_auto_fix_round_${r}.md`);
    fs.writeFileSync(path.resolve(ROOT, taskFile), `# DS 第 ${r} 轮缺陷表（P1/P2，未撤回）\n\n涉及文件：${opts.files.join(', ')}\n\n${bugs.map((b) => b.text).join('\n\n---\n\n')}\n`, 'utf8');
    const key = readLmuaiKey();
    if (!key) throw new Error('缺少 LMUAI_API_KEY（环境变量或 .credentials.yaml）');
    const prompt = safeText(`读取 ${taskFile.replace(/\\/g, '/')} 严格按 PROGRAMMER_IRON_LAWS.md 修复其中全部缺陷并补回归测试 然后运行 node gates/l1_ci.mjs 确认 exit 0`);
    const c = runner(path.join(ROOT, 'tools', 'claude-local.cmd'), ['--model', 'claude-sonnet-5-5', '-p', prompt, '--permission-mode', 'bypassPermissions', '--output-format', 'text'], { env: buildClaudeEnv(key) });
    if (c.status !== 0) throw new Error(`Claude Code 修复失败（exit ${c.status}）：${(c.stderr || c.stdout || String(c.error ?? '')).slice(-500)}`);
    const g = runner(node, ['gates/l1_ci.mjs']);
    round.fixed = true; round.l1 = g.status;
    if (g.status !== 0) throw new Error(`修复后 L1 未过（exit ${g.status}）：${(g.stderr || g.stdout).slice(-500)}`);
    log(`  第 ${r} 轮修复并通过 L1，进入下一轮复审`);
  }
  let released = false;
  if (converged && opts.release && !opts.dryRun) {
    const rel = runner(node, ['tools/release_gate.mjs', '--push', '--commit-msg', opts.commitMsg]);
    if (rel.status !== 0) throw new Error(`release_gate 失败（exit ${rel.status}）：${(rel.stderr || rel.stdout).slice(-500)}`);
    released = true;
  }
  return { converged, released, rounds };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const res = runLoop(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.converged || parseArgs(process.argv.slice(2)).dryRun ? 0 : 1);
  } catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
}
