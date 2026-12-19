// adapters/wish.mjs - wish amplifier: config and user data live in separate files; undo only touches the config.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let snapSeq = 0;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const IMMUTABLE_KEYS = new Set(['appId', 'template', 'createdAt', 'version']);
const INVALID_APP = { ok: false, code: 'INVALID_APP_ID' };
const validAppId = (id) => typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id) && id !== '.' && id !== '..' && !id.includes('..');

function appDirOf(dataDir, appId) {
  return path.join(dataDir, 'wish_apps', appId);
}

export function createWishApp({ dataDir, appId, template, title }) {
  if (!validAppId(appId)) return INVALID_APP;
  const appDir = appDirOf(dataDir, appId);
  fs.mkdirSync(path.join(appDir, 'snapshots'), { recursive: true });
  const cfgPath = path.join(appDir, 'app_config.json');
  if (fs.existsSync(cfgPath)) throw new Error('APP_EXISTS');
  fs.writeFileSync(cfgPath, JSON.stringify({ appId, template, title, version: 1 }), 'utf8');
  fs.writeFileSync(path.join(appDir, 'user_data.json'), JSON.stringify({ rows: [] }), 'utf8');
  return { ok: true, appId, appDir };
}

export function reviseWishApp({ dataDir, appId, patch }) {
  if (!validAppId(appId)) return INVALID_APP;
  const appDir = appDirOf(dataDir, appId);
  if (patch && Object.keys(patch).some((k) => IMMUTABLE_KEYS.has(k))) return { ok: false, code: 'IMMUTABLE_CONFIG_FIELD' };
  const cfgPath = path.join(appDir, 'app_config.json');
  const before = fs.readFileSync(cfgPath);
  const snapshotId = 'snap-' + Date.now() + '-' + String(++snapSeq).padStart(6, '0');
  fs.mkdirSync(path.join(appDir, 'snapshots'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'snapshots', `${snapshotId}.json`), before);
  fs.writeFileSync(path.join(appDir, 'snapshots', `${snapshotId}.sha256`), sha(before), 'utf8');
  const cur = JSON.parse(before.toString('utf8'));
  const next = { ...cur, ...(patch ?? {}), version: (cur.version || 1) + 1 };
  fs.writeFileSync(cfgPath, JSON.stringify(next), 'utf8');
  return { ok: true, appId, snapshotId };
}

export function undoWishApp({ dataDir, appId, snapshotId }) {
  if (!validAppId(appId)) return INVALID_APP;
  const appDir = appDirOf(dataDir, appId);
  if (typeof snapshotId !== 'string' || !SAFE_ID.test(snapshotId)) throw new Error('INVALID_SNAPSHOT_ID');
  const snapDir = path.join(appDir, 'snapshots');
  const backup = fs.readFileSync(path.join(snapDir, `${snapshotId}.json`));
  const expected = fs.readFileSync(path.join(snapDir, `${snapshotId}.sha256`), 'utf8').trim();
  if (sha(backup) !== expected) throw new Error('UNDO_SNAPSHOT_CORRUPT');
  const cfgPath = path.join(appDir, 'app_config.json');
  const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, backup);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, cfgPath);
  for (const ext of ['json', 'sha256']) {
    try {
      fs.unlinkSync(path.join(snapDir, `${snapshotId}.${ext}`));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return { ok: true, appId, snapshotId };
}

export function listWishSnapshots({ dataDir, appId }) {
  if (!validAppId(appId)) return INVALID_APP;
  const snapDir = path.join(appDirOf(dataDir, appId), 'snapshots');
  if (!fs.existsSync(snapDir)) return { ok: true, appId, snapshotIds: [], latestSnapshotId: null };
  const snapshotIds = fs.readdirSync(snapDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
    .sort().reverse();
  return { ok: true, appId, snapshotIds, latestSnapshotId: snapshotIds[0] ?? null };
}

// Pure read-only readback: never touches disk, never commits; ambiguity flags force explicit human confirmation.
const AMBIGUOUS_HINTS = [
  '整理', '删除', '删掉', '清空', '清除', '覆盖', '旧账', '旧帐', '重置', '抹掉', '销毁',
  'tidy', 'delete', 'remove', 'clear', 'overwrite', 'reset', 'clean', 'wipe', 'erase',
];

export function previewWishIntent({ appId, wishText = '' } = {}) {
  if (!validAppId(appId)) return INVALID_APP;
  const text = typeof wishText === 'string' ? wishText.trim() : '';
  const lower = text.toLowerCase();
  const requiresConfirmation = AMBIGUOUS_HINTS.some((k) => lower.includes(k));
  const intent = text || '（未填写具体愿望内容）';
  const readbackStory = `我理解你这次的愿望是：“${intent}”。` +
    '在执行前我会先把理解回读给你确认；整理过程将保护原始数据不被静默删除，任何删除、清空或覆盖都必须先得到你的明确同意。';
  const implicitObligations = [
    'ob:data_config_separation',
    'ob:undo_preserves_user_data',
    'ob:restart_persistence',
  ];
  return { ok: true, appId, committed: false, readbackStory, implicitObligations, requiresConfirmation };
}

export function runWishFlywheel({ dataDir, appId, requestedRounds }) {
  if (!validAppId(appId)) return INVALID_APP;
  const appDir = appDirOf(dataDir, appId);
  const roundsExecuted = Math.min(3, Math.max(0, Number(requestedRounds) || 1));
  const cfgPath = path.join(appDir, 'app_config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, flywheelRounds: (cfg.flywheelRounds ?? 0) + roundsExecuted }), 'utf8');
  return { ok: true, appId, roundsExecuted, maxRounds: 3 };
}
