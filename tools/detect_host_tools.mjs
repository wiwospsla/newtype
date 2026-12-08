// tools/detect_host_tools.mjs — 一键检测本机可用命令行工具（零外部 npm 依赖 · 只读不写盘 · <=120 行）
// 用法：node tools/detect_host_tools.mjs [--timeout 2000]
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export const DEFAULT_PROBES = Object.freeze([
  { id: 'node', cmd: 'node', args: ['-v'], capabilities: ['runtime', 'js', 'test'] },
  { id: 'git', cmd: 'git', args: ['--version'], capabilities: ['vcs', 'diff', 'clone'] },
  { id: 'python', cmd: 'python', args: ['--version'], capabilities: ['runtime', 'python', 'data'] },
  { id: 'rg', cmd: 'rg', args: ['--version'], capabilities: ['search', 'grep', 'fast_scan'] },
  { id: 'tar', cmd: 'tar', args: ['--version'], capabilities: ['archive', 'pack'] },
  { id: 'gh', cmd: 'gh', args: ['--version'], capabilities: ['github', 'pr', 'issue'] },
  { id: 'docker', cmd: 'docker', args: ['--version'], capabilities: ['sandbox', 'container'] },
  { id: 'pwsh', cmd: 'pwsh', args: ['-v'], capabilities: ['shell', 'windows'] },
  { id: 'curl', cmd: 'curl', args: ['--version'], capabilities: ['http', 'probe'] },
]);

function firstLine(s) {
  return String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function probeOne(p, timeoutMs) {
  const id = String(p?.id || p?.cmd || '').trim();
  const cmd = String(p?.cmd || '').trim();
  const args = Array.isArray(p?.args) ? p.args.map(String) : ['--version'];
  const capabilities = Array.isArray(p?.capabilities) ? p.capabilities.map(String) : [];
  if (!id || !cmd) return { id: id || 'unknown', cmd, available: false, version: '', capabilities };
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    const ok = !r.error && r.status === 0;
    const version = ok ? firstLine(r.stdout || r.stderr).slice(0, 80) : '';
    return { id, cmd, available: ok, version, capabilities };
  } catch {
    return { id, cmd, available: false, version: '', capabilities };
  }
}

export function detectHostTools({ probes = DEFAULT_PROBES, timeoutMs = 2000 } = {}) {
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Math.floor(Number(timeoutMs)) : 2000;
  const list = Array.isArray(probes) ? probes : DEFAULT_PROBES;
  const tools = list.map((p) => probeOne(p, ms));
  const availableIds = tools.filter((t) => t.available).map((t) => t.id);
  const unavailableIds = tools.filter((t) => !t.available).map((t) => t.id);
  return {
    ok: true,
    readOnly: true,
    platform: process.platform,
    availableCount: availableIds.length,
    totalProbed: tools.length,
    availableIds,
    unavailableIds,
    tools,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const a = process.argv.slice(2);
  const i = a.indexOf('--timeout');
  const timeoutMs = i >= 0 && a[i + 1] ? Number(a[i + 1]) : 2000;
  console.log(JSON.stringify(detectHostTools({ timeoutMs }), null, 2));
}
