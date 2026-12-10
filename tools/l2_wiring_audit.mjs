// tools/l2_wiring_audit.mjs — L2 认知层「实调」核验（零依赖 · 只读）
// 只认生产入口里真实的对象方法调用点 `.planTurn(` `.verifyAndCommit(` `.runSleep(`；world_facade.mjs 里的 import / 定义不算通电。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

export const METHOD_PORTS = ['planTurn', 'verifyAndCommit', 'runSleep'];
export const L2_FILES = ['cage-app/proxy.mjs', 'cage-app/workbench_routes.mjs'];

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return noteFault('l2_wiring_audit.read', e, ''); } };
/** 剥整行注释、行内块注释、行尾 // 注释：注释里写一句 `.planTurn(` 不算调用 */
export const stripComments = (src) => src.split(/\r?\n/).filter((ln) => !/^\s*(?:\/\/|\*|\/\*)/.test(ln)).map((ln) => ln.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/.*$/, '')).join('\n');

/** 对象方法调用扫描：{ planTurn: [文件...], verifyAndCommit: [...], runSleep: [...] } */
export function scanMethodCalls(root, files = L2_FILES) {
  const out = Object.fromEntries(METHOD_PORTS.map((n) => [n, []]));
  for (const rel of files) {
    const src = stripComments(readText(path.join(root, rel)));
    for (const name of METHOD_PORTS) if (new RegExp(`\\.${name}\\s*\\(`).test(src)) out[name].push(rel);
  }
  return out;
}

/** { ok, called: [...], missing: [...], sites } */
export function checkL2RuntimeWiring(root) {
  const sites = scanMethodCalls(root);
  return { ok: METHOD_PORTS.every((n) => sites[n].length > 0), called: METHOD_PORTS.filter((n) => sites[n].length > 0), missing: METHOD_PORTS.filter((n) => sites[n].length === 0), sites };
}
