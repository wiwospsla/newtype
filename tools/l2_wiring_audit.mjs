// tools/l2_wiring_audit.mjs — L2 认知层「实调」核验（零依赖 · 只读）
// 只认生产入口里真实的对象方法调用点 `.planTurn(` `.verifyAndCommit(` `.runSleep(`；world_facade.mjs 里的 import / 定义不算通电。
// planTurn / verifyAndCommit 的返回值必须被消费（赋值 / return / await / 箭头体），裸语句调用算丢弃返回值，不算通电。
import fs from 'node:fs';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

export const METHOD_PORTS = ['planTurn', 'verifyAndCommit', 'runSleep'];
export const RETURN_CONSUMED_PORTS = ['planTurn', 'verifyAndCommit'];
export const L2_FILES = ['cage-app/proxy.mjs', 'cage-app/workbench_routes.mjs'];

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return noteFault('l2_wiring_audit.read', e, ''); } };

/**
 * 状态机剥离：单/双引号字符串内容清空（保留引号）、模板字面量文本清空（模板表达式按代码保留）、
 * 行内双斜杠注释（前面不要求空格）与多行块注释换成空白（保留换行）。
 * 字符串/注释里写 `.planTurn(` 或 `foo.planTurn();// fake` 都不算调用。
 */
export function stripComments(src) {
  const s = String(src ?? '');
  const BS = String.fromCharCode(92); // 反斜杠
  const NL = String.fromCharCode(10);
  let out = ''; let i = 0; let braces = 0;
  const tplStack = []; // 进入模板表达式前的花括号深度
  const readTemplateText = () => {
    while (i < s.length) {
      const c = s[i];
      if (c === BS) { i += 2; continue; }
      if (c === '`') { i += 1; out += '`'; return; }
      if (c === '$' && s[i + 1] === '{') { i += 2; out += '${'; tplStack.push(braces); braces = 0; return; }
      if (c === NL) out += NL;
      i += 1;
    }
  };
  while (i < s.length) {
    const c = s[i]; const n = s[i + 1];
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== NL) i += 1; continue; }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) { if (s[i] === NL) out += NL; i += 1; }
      i += 2; out += ' '; continue;
    }
    if (c === '"' || c === "'") {
      out += c; i += 1;
      while (i < s.length && s[i] !== c && s[i] !== NL) { if (s[i] === BS) i += 1; i += 1; }
      out += c; i += 1; continue;
    }
    if (c === '`') { out += c; i += 1; readTemplateText(); continue; }
    if (c === '{') { braces += 1; out += c; i += 1; continue; }
    if (c === '}') {
      if (tplStack.length && braces === 0) { braces = tplStack.pop(); out += c; i += 1; readTemplateText(); continue; }
      braces -= 1; out += c; i += 1; continue;
    }
    out += c; i += 1;
  }
  return out;
}

/** 返回值被消费：赋值 / return / await / 箭头表达式体 */
const consumedRe = (name) => new RegExp('(?:[^=!<>]=(?!=)|\\breturn\\b|\\bawait\\b|=>)\\s*\\(?\\s*[\\w$.?\\[\\]]*\\.' + name + '\\s*\\(');

/** 对象方法调用扫描：{ planTurn: [文件...], verifyAndCommit: [...], runSleep: [...] } */
export function scanMethodCalls(root, files = L2_FILES) {
  const out = Object.fromEntries(METHOD_PORTS.map((n) => [n, []]));
  for (const rel of files) {
    const src = stripComments(readText(path.join(root, rel)));
    for (const name of METHOD_PORTS) {
      if (!new RegExp('\\.' + name + '\\s*\\(').test(src)) continue;
      if (RETURN_CONSUMED_PORTS.includes(name) && !consumedRe(name).test(src)) continue; // 丢弃返回值 = 假通电
      out[name].push(rel);
    }
  }
  return out;
}

/** { ok, called: [...], missing: [...], sites } */
export function checkL2RuntimeWiring(root) {
  const sites = scanMethodCalls(root);
  return { ok: METHOD_PORTS.every((n) => sites[n].length > 0), called: METHOD_PORTS.filter((n) => sites[n].length > 0), missing: METHOD_PORTS.filter((n) => sites[n].length === 0), sites };
}
