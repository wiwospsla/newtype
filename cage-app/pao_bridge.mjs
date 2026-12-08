// cage-app/pao_bridge.mjs — 精简泡桥（独立实现, <=75 行, 零依赖）：只查“你引用的原文在证据文件里到底有没有”，不查玄学。
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const MAX_READ = 2 * 1024 * 1024; // 只读前 2MB，超大文件也不拖死网关
const rootOf = (allowedRoot) => path.resolve(String(allowedRoot || process.env.CAGE_ALLOWED_ROOT || process.cwd()));
const sha12 = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const realOf = (p) => { try { return fs.realpathSync(String(p)); } catch { return String(p); } }; // 物理路径：解软链接/junction，失败原样返回交给存在性判定
const outside = (root, target) => { const rel = path.relative(root, target); return rel.startsWith('..') || path.isAbsolute(rel); };
/** 目标物理路径：文件不存在就回退到最深的「已存在父目录」做 realpathSync 再拼回剩余名字，绝不拿词法路径冒充物理路径 */
const realTarget = (abs) => {
  let cur = String(abs); const tail = [];
  while (!fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) return String(abs);
    tail.push(path.basename(cur)); cur = up;
  }
  return path.join(realOf(cur), ...tail.reverse());
};
/** 路径锁：① 词法 resolve 吃 `..` 先判一次；② root 与目标都换 realpathSync 物理路径再判一次 —— 软链接/junction 指向工作区外一律拒 */
function lockPath(file, allowedRoot) {
  const root = realOf(rootOf(allowedRoot));
  let abs; try { abs = path.resolve(root, String(file)); } catch { return { ok: false, root, reason: `证据路径非法: ${String(file)}` }; }
  if (outside(root, abs)) return { ok: false, root, abs, reason: `证据路径越界：只允许读 ${root} 内的文件，拒绝读工作区外系统文件（${abs}）` };
  const real = realTarget(abs);
  if (outside(root, real)) return { ok: false, root, abs, real, reason: `证据路径越界：${abs} 的真实物理路径 ${real} 不在 ${root} 内（软链接/junction 穿透一律拒读）` };
  return { ok: true, root, abs: real, real };
}
/** 真分段读：先 openSync（NONBLOCK 防 FIFO 挂死），再对**同一个 fd** fstatSync 校验普通文件与真实大小 —— stat→open 之间被换文件（TOCTOU）也骗不过；只读前 2MB */
function readHead(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) { const e = new Error('not a regular file'); e.code = 'PAO_NOT_REGULAR'; throw e; }
    const want = Math.min(fst.size, MAX_READ); const buf = Buffer.alloc(want); let got = 0;
    while (got < want) { const n = fs.readSync(fd, buf, got, want - got, got); if (n <= 0) break; got += n; }
    return { text: buf.subarray(0, got).toString('utf8'), bytes: got, size: fst.size };
  } finally { fs.closeSync(fd); }
}
/** 泡：给什么输入就只用什么输入，跑完只吐「结论 + 证据文件 + 原文引用」，不偷看别处上下文 */
export function runBubble(name, input, fn) {
  const snapshot = JSON.parse(JSON.stringify(input ?? {})); const out = (typeof fn === 'function' ? fn(snapshot) : null) || {};
  return { bubble: String(name || 'bubble'), at: new Date().toISOString(), claim: String(out.claim || ''), evidenceFile: String(out.evidenceFile || ''), evidenceQuote: String(out.evidenceQuote || '') };
}
/** 桥：GREEN=原文命中可追溯 / YELLOW=文件在但引用对不上（待人工复核）/ RED=越界、不存在或读不了（防 AI 瞎编）。readonlyEvidenceDirs 非空 = 证据必须落在这些只读目录内（防模型自产证据） */
export function checkBridge({ claim = '', evidenceFile = '', evidenceQuote = '', allowedRoot = '', readonlyEvidenceDirs = [] } = {}) {
  const base = { ok: false, status: 'RED', claim: String(claim), evidenceFile: String(evidenceFile), evidenceQuote: String(evidenceQuote), fileHash: null, matched: false, allowedRoot: rootOf(allowedRoot), size: 0, bytesRead: 0, truncated: false, code: null }; // code：RED 时的结构化错误码，门禁按它分支，别再匹配中文文案
  if (!String(evidenceFile || '')) return { ...base, code: 'PAO_MISSING_FILE', reason: '缺少 evidenceFile：没有证据文件一律拦下（禁止空口交差）' };
  const lock = lockPath(evidenceFile, allowedRoot);
  if (!lock.ok) return { ...base, code: 'PAO_PATH_ESCAPE', allowedRoot: lock.root, realPath: lock.real || null, reason: lock.reason };
  if (Array.isArray(readonlyEvidenceDirs) && readonlyEvidenceDirs.length && !readonlyEvidenceDirs.some((d) => !outside(realOf(path.resolve(String(d))), lock.abs))) {
    return { ...base, code: 'PAO_SELF_DEALING_FORBIDDEN', realPath: lock.abs, reason: `证据文件 ${lock.abs} 不在只读证据目录内（模型可写区的文件不能当证据，防自产自证）` };
  }
  let st; try { st = fs.statSync(lock.abs); } catch (e) { return { ...base, code: e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'PAO_FILE_NOT_FOUND' : 'PAO_READ_ERROR', reason: `证据文件不存在或读不了: ${lock.abs} (${e?.code || e?.message || 'error'})` }; }
  if (!st.isFile()) return { ...base, code: 'PAO_READ_ERROR', reason: `证据路径不是普通文件: ${lock.abs}` };
  let head; try { head = readHead(lock.abs); } catch (e) { return { ...base, code: 'PAO_READ_ERROR', size: st.size, reason: `证据文件读取失败: ${lock.abs} (${e?.code || e?.message || 'error'})` }; }
  const meta = { size: head.size, bytesRead: head.bytes, truncated: head.size > head.bytes, realPath: lock.abs };
  const fileHash = sha12(head.text); const quote = String(evidenceQuote ?? '');
  if (!quote.trim()) return { ...base, ...meta, status: 'YELLOW', fileHash, reason: '文件存在，但没给 evidenceQuote，无法核对原文（防脑补）' };
  if (head.text.includes(quote)) return { ...base, ...meta, ok: true, status: 'GREEN', fileHash, matched: 'exact', reason: '证据原文命中，可追溯、不黑箱' };
  if (norm(head.text).includes(norm(quote))) return { ...base, ...meta, ok: true, status: 'GREEN', fileHash, matched: 'normalized', reason: '原文命中（仅空白/换行差异，已归一化比对）' };
  return { ...base, ...meta, status: 'YELLOW', fileHash, reason: meta.truncated ? `文件超过 2MB，只核了前 2MB，引用的原话对不上，需要人工复核` : '文件存在，但引用的原话在文件里对不上，需要人工复核' };
}
