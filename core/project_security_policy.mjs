// core/project_security_policy.mjs — 项目安全策略（零依赖 · 零相对 import · 纯 node 内置）
// 三件事：① 命令白名单 + shell 元字符拒收（OWASP Command Injection）② 子进程环境变量白名单清洗 ③ 项目安全体检。
// 本文件不执行任何命令；执行方（task_runner）必须 shell:false 并只用 parseSafeCommand 的 { bin, args }。
import fs from 'node:fs';
import path from 'node:path';

const READ_ONLY = ['.git', '.env', '.env.local', 'node_modules/.bin'];
const mk = (allowBins, extra = {}) => Object.freeze({ allowBins: Object.freeze(allowBins), readOnly: Object.freeze([...READ_ONLY, ...(extra.readOnly || [])]), denyWrite: Object.freeze(['~/.ssh', '~/.aws', '~/.npmrc', ...(extra.denyWrite || [])]) });

/** 按项目类型的最小权限：可调用的二进制 + 只读区 + 禁止写区 */
export const STACK_POLICIES = Object.freeze({
  node: mk(['node', 'npm', 'npx', 'pnpm', 'yarn'], { readOnly: ['package-lock.json'] }),
  python: mk(['python', 'python3', 'pytest', 'uv'], { readOnly: ['.venv'] }),
  go: mk(['go'], { readOnly: ['go.sum'] }),
  rust: mk(['cargo', 'rustc'], { readOnly: ['Cargo.lock'] }),
  java: mk(['mvn', 'gradle', 'java'], { readOnly: ['.mvn'] }),
  generic: mk(['node']),
});

const META_RE = /[;&|`$<>()\r\n\0]/;
const MAX_CMD_LEN = 1000;
const MAX_ARGS = 64;
const DENY_WORDS = new Set(['rm', 'del', 'erase', 'rmdir', 'rd', 'format', 'curl', 'wget', 'powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh', 'mkfs', 'dd', 'shutdown', 'reg']);
const NODE_EVAL = new Set(['-e', '--eval', '-p', '--print', '--input-type', '-r', '--require', '--import']);
const PKG_MGR_DENY = new Set(['publish', 'login', 'logout', 'adduser', 'token', 'config', 'owner', 'access', 'unpublish', 'deprecate']);
const SENSITIVE_RE = /(KEY|TOKEN|SECRET|PASS|AUTH|CRED|COOKIE|PRIVATE)/i;
const ENV_BASE = new Set(['PATH', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC', 'LANG', 'LC_ALL', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'CI']);
const SENSITIVE_FILES = [/^\.env(\..+)?$/i, /\.(pem|key|p12|pfx|jks)$/i, /^id_(rsa|dsa|ecdsa|ed25519)$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^credentials(\.json)?$/i, /^secrets?\.(json|ya?ml)$/i];

const bad = (error, extra = {}) => ({ ok: false, error, ...extra });

/** 把 detectProjectStack 的语言名（Node.js / TypeScript / Python ...）归一成 STACK_POLICIES 的键 */
export function policyKeyOf(language) {
  const l = String(language || '').toLowerCase();
  if (/^(node|typescript|javascript|deno|bun)/.test(l)) return 'node';
  if (l.startsWith('python')) return 'python';
  if (l === 'go' || l === 'golang') return 'go';
  if (l.startsWith('rust')) return 'rust';
  if (/^(java|kotlin|scala)/.test(l)) return 'java';
  return Object.hasOwn(STACK_POLICIES, l) ? l : 'generic';
}

/** 简单引号分词：支持 '...' 与 "..."，引号未闭合直接失败，不做任何展开 */
function tokenize(s) {
  const out = []; let cur = ''; let q = ''; let has = false;
  for (const ch of s) {
    if (q) { if (ch === q) q = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
    if (ch === ' ' || ch === '\t') { if (has || cur) out.push(cur); cur = ''; has = false; continue; }
    cur += ch; has = true;
  }
  if (q) return null;
  if (has || cur) out.push(cur);
  return out;
}

const baseName = (t) => String(t).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/i, '');

/**
 * 解析并校验一条命令。通过则返回 { ok: true, bin, args, policy }，否则 { ok: false, error }。
 * error: INVALID_COMMAND / SHELL_METACHAR_BLOCKED / COMMAND_NOT_ALLOWED / UNTERMINATED_QUOTE / TOO_MANY_ARGS / DANGEROUS_ARGUMENT
 */
export function parseSafeCommand(rawCmd, { language = 'generic', extraAllow = [] } = {}) {
  if (typeof rawCmd !== 'string' || !rawCmd.trim() || rawCmd.length > MAX_CMD_LEN) return bad('INVALID_COMMAND');
  if (META_RE.test(rawCmd)) return bad('SHELL_METACHAR_BLOCKED');
  const toks = tokenize(rawCmd);
  if (!toks) return bad('UNTERMINATED_QUOTE');
  if (!toks.length || toks.some((t) => t.includes('\0'))) return bad('INVALID_COMMAND');
  if (toks.length - 1 > MAX_ARGS) return bad('TOO_MANY_ARGS');
  const key = policyKeyOf(language);
  const extra = (Array.isArray(extraAllow) ? extraAllow : []).map(String).filter((b) => /^[A-Za-z0-9_-]+$/.test(b));
  const allow = new Set([...STACK_POLICIES[key].allowBins, ...extra]);
  const rawBin = toks[0];
  // 二进制必须是纯名字：禁止路径分隔符、盘符、.. 与 ~ 前缀（防 ../../evil、C:\\x、/bin/sh 逃逸）
  if (/[\\/:]/.test(rawBin) || rawBin.includes('..') || rawBin.startsWith('~')) return bad('COMMAND_NOT_ALLOWED', { bin: rawBin });
  const bin = baseName(rawBin);
  if (DENY_WORDS.has(bin) || !allow.has(bin)) return bad('COMMAND_NOT_ALLOWED', { bin: rawBin });
  const args = toks.slice(1);
  for (const a of args) if (DENY_WORDS.has(baseName(a))) return bad('DANGEROUS_ARGUMENT', { arg: a.slice(0, 80) });
  if ((bin === 'node' || bin === 'npx') && args.some((a) => NODE_EVAL.has(a.split('=')[0]))) return bad('DANGEROUS_ARGUMENT', { arg: 'node eval/require' });
  if (['npm', 'pnpm', 'yarn'].includes(bin)) {
    for (const a of args) {
      const low = String(a).toLowerCase();
      const flag = low.split('=')[0];
      if (PKG_MGR_DENY.has(low) || ['--registry', '--cwd', '-c', '--prefix', '--userconfig', '--globalconfig'].includes(flag)) {
        return bad('DANGEROUS_ARGUMENT', { arg: a.slice(0, 80) });
      }
    }
  }
  return { ok: true, bin, args, policy: key };
}

/**
 * 子进程环境变量清洗：白名单保留安全基础键；名字含 KEY/TOKEN/SECRET/PASS/AUTH/CRED/COOKIE/PRIVATE 的一律剔除。
 * extraAllowed 是调用方显式追加的 { 名: 值 }，同样过敏感名检查（无法借它夹带密钥）。
 */
export function scrubChildEnv(baseEnv = process.env, { extraAllowed = {} } = {}) {
  const out = {};
  const put = (k, v, needBase) => {
    if (typeof v !== 'string' || !k || k === '__proto__' || k.includes('=') || k.includes('\0') || v.includes('\0')) return;
    if (SENSITIVE_RE.test(k)) return;
    if (needBase && !ENV_BASE.has(k.toUpperCase())) return;
    out[k] = v;
  };
  for (const [k, v] of Object.entries(baseEnv || {})) put(k, v, true);
  for (const [k, v] of Object.entries(extraAllowed || {})) put(k, v, false);
  return out;
}

/** 项目安全体检：命令是否过白名单、有无敏感文件、给出最小权限建议 */
export function auditProjectSecurity(opts) {
  const { projectDir = '', stack = {}, config = {} } = opts ?? {};
  const st = stack && typeof stack === 'object' ? stack : {};
  const cfg = config && typeof config === 'object' ? config : {};
  const language = st.language || 'generic';
  const key = policyKeyOf(language);
  const check = (cmd) => {
    const command = String(cmd || '').trim();
    if (!command) return { command: '', configured: false, ok: true };
    const r = parseSafeCommand(command, { language });
    return r.ok ? { command, configured: true, ok: true, bin: r.bin } : { command, configured: true, ok: false, error: r.error };
  };
  const commandChecks = { build: check(cfg.buildCommand ?? st.buildCommand), test: check(cfg.testCommand ?? st.testCommand) };
  const sensitiveFiles = []; let scanError = '';
  const dir = String(projectDir || '');
  if (dir && !dir.includes('\0') && fs.existsSync(dir)) {
    try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isFile() && SENSITIVE_FILES.some((re) => re.test(e.name))) sensitiveFiles.push(e.name); } catch (e) { scanError = String(e?.code || e?.name || 'SCAN_FAILED'); }
  }
  const recommendations = [];
  for (const [k, c] of Object.entries(commandChecks)) if (!c.ok) recommendations.push(`${k} 命令未通过白名单（${c.error}）：改成 ${STACK_POLICIES[key].allowBins.join('/')} 开头的单条命令，不要含 ; & | $ \` > < ( )`);
  if (sensitiveFiles.length) recommendations.push(`项目根含敏感文件 ${sensitiveFiles.join(', ')}：不要提交，子进程已自动剥离宿主机密钥环境变量`);
  if (scanError) recommendations.push(`目录扫描失败（${scanError}），敏感文件风险未能评估`);
  if (key === 'generic') recommendations.push('未识别项目类型，只放行 node；请在项目配置里确认语言后再放行对应工具链');
  if (!commandChecks.build.configured && !commandChecks.test.configured) recommendations.push('未配置构建/测试命令，闭环任务无法自动验证');
  recommendations.push(`只读区：${STACK_POLICIES[key].readOnly.join(', ')}；禁止写：${STACK_POLICIES[key].denyWrite.join(', ')}`);
  const anyBlocked = Object.values(commandChecks).some((c) => !c.ok);
  const grade = anyBlocked ? 'C' : (sensitiveFiles.length || scanError || key === 'generic' ? 'B' : 'A');
  return { ok: true, grade, policy: key, allowedBins: [...STACK_POLICIES[key].allowBins], commandChecks, sensitiveFiles, recommendations };
}
