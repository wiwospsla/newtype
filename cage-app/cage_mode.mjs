// cage-app/cage_mode.mjs — 运行时模式切换（参考 nanoguard / Ouroboros runtime mode / 防运行时绕过）：状态落 dataDir/cage_mode.json
// 文件形状：{ mode, updatedAt, history }；4 种模式语义见 MODE_LABELS。非法模式一律报错，绝不静默降级成“清白”。
import fs from 'node:fs';
import path from 'node:path';

export const MODES = ['shadow', 'enforce', 'strict_readonly', 'audit'];
export const DEFAULT_MODE = 'enforce';
export const MODE_LABELS = {
  shadow: '影子观察：只记录违规与错题，绝不断流也不剥写工具',
  enforce: '正常执法：按压力自动剥写工具 / L8 403 断流 / 锁搜索（默认）',
  strict_readonly: '严格只读：无论压力多少，一律剥写工具 + 强制只读与泡桥核验指令',
  audit: '全量审查：开启全部元认知脚手架 + 强制回复附文件原文引用',
};
const FILE = 'cage_mode.json';
const MAX_HISTORY = 50;

export const isValidMode = (m) => typeof m === 'string' && MODES.includes(m);
export const modeFile = (dataDir) => path.join(dataDir, FILE);

/** 读模式状态：ENOENT 视为全新（默认 enforce）；文件存在但读不出合法 mode 则标记 corrupt，但仍按 enforce 兜底 */
export function readModeState(dataDir) {
  let parsed = null, corrupt = false;
  try {
    const raw = fs.readFileSync(modeFile(dataDir), 'utf8');
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { parsed = null; corrupt = true; }
  } catch (e) { if (e.code !== 'ENOENT') corrupt = true; }
  const rawMode = parsed?.mode;
  if (parsed && !isValidMode(rawMode)) corrupt = true;
  return {
    mode: isValidMode(rawMode) ? rawMode : DEFAULT_MODE,
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
    history: Array.isArray(parsed?.history) ? parsed.history.filter((h) => h && isValidMode(h.mode)).slice(-MAX_HISTORY) : [],
    corrupt,
    valid: MODES,
    labels: MODE_LABELS,
  };
}

export const readMode = (dataDir) => readModeState(dataDir).mode;

/** 切模式：先校验合法性 -> 追加 history（记清 who=actor 是谁切的） -> 原子落盘（写 tmp 再 rename，半截写不会污染状态） */
export function writeMode(dataDir, mode, reason = '', actor = '') {
  if (!isValidMode(mode)) throw new Error(`invalid_mode: ${String(mode)}（只允许 ${MODES.join(' / ')}）`);
  const prev = readModeState(dataDir);
  const now = new Date().toISOString();
  const state = {
    mode,
    updatedAt: now,
    history: [...prev.history, { from: prev.mode, mode, reason: String(reason || '').slice(0, 200), actor: String(actor || 'unknown').slice(0, 80), at: now }].slice(-MAX_HISTORY),
  };
  const file = modeFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return state;
}
