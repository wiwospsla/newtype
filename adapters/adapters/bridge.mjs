// adapters/bridge.mjs - pure thin multi-session external software bridge on top of runtime/breaker.mjs.
// Zero duplicated Dijkstra/projection/collapse logic (those live in runtime/legitimacy.mjs & runtime/thinking_engine.mjs).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createBridgeSession, probeBridge, attachBridge, takeBridgeSnapshot, executeBridgeAction, rollbackBridge, detachBridge,
} from '../runtime/breaker.mjs';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const CI = process.platform === 'win32';
const fold = (p) => (CI ? p.toLowerCase() : p);

function inside(root, candidate) {
  const r = fold(root);
  const c = fold(candidate);
  return c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function atomicWrite(target, data) {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
}

// Returns { resolved } or { error } after path normalisation, symlink-aware root confinement and directory checks.
function checkFileTarget(targetPath, allowedRootDir) {
  const resolved = path.resolve(String(targetPath));
  let exists = false;
  try {
    const st = fs.lstatSync(resolved);
    exists = true;
    if (st.isDirectory()) return { error: { ok: false, code: 'INVALID_TARGET_PATH' } };
  } catch (err) {
    if (err?.code !== 'ENOENT') return { error: { ok: false, code: 'INVALID_TARGET_PATH' } };
  }
  if (allowedRootDir) {
    try {
      const realRoot = fs.realpathSync(allowedRootDir);
      const realDir = fs.realpathSync(path.dirname(resolved));
      const realTarget = exists ? fs.realpathSync(resolved) : path.join(realDir, path.basename(resolved));
      if (!inside(realRoot, realDir) || !inside(realRoot, realTarget)) return { error: { ok: false, code: 'PATH_OUTSIDE_ALLOWED_ROOT' } };
    } catch (_e) {
      return { error: { ok: false, code: 'PATH_OUTSIDE_ALLOWED_ROOT' } };
    }
  }
  return { resolved };
}

export function createBridgeHub({ allowedRootDir = null } = {}) {
  const sessions = new Map();
  const sessionOf = (id) => {
    if (!sessions.has(id)) sessions.set(id, createBridgeSession(id));
    return sessions.get(id);
  };
  const need = (id) => (typeof id === 'string' && id.length > 0 ? null : { ok: false, code: 'MISSING_ID' });
  const view = (s) => ({ id: s.id, state: s.state, snapshots: s.snapshots.length, actions: s.actionLog.length });

  return {
    list: () => ({ ok: true, bridges: [...sessions.values()].map(view) }),
    probe({ id, healthy } = {}) {
      return need(id) ?? { ...probeBridge(sessionOf(id), { healthy }), session: undefined, state: sessionOf(id).state };
    },
    attach({ id } = {}) {
      const r = need(id) ?? attachBridge(sessionOf(id));
      return { ok: r.ok, code: r.code, state: sessions.get(id)?.state };
    },
    async execute({ id, action } = {}) {
      const bad = need(id);
      if (bad) return bad;
      if (!action || typeof action.type !== 'string' || !action.type.trim()) return { ok: false, code: 'INVALID_ACTION_TYPE' };
      const s = sessionOf(id);
      const key = action.idempotencyKey;
      if (key !== undefined && s.applied.has(key)) {
        return { ok: true, replayed: true, ...s.applied.get(key) };
      }
      const isFile = action?.type === 'file_write' && action.targetPath !== undefined;
      let data = { actionCount: s.actionLog.length };
      if (isFile) {
        const chk = checkFileTarget(action.targetPath, allowedRootDir);
        if (chk.error) return chk.error;
        const existed = fs.existsSync(chk.resolved);
        data = { ...data, targetPath: chk.resolved, existed, prevContent: existed ? fs.readFileSync(chk.resolved) : null };
      }
      const snap = takeBridgeSnapshot(s, data);
      if (!snap.ok) return { ok: false, code: snap.code };
      const handler = (a) => {
        if (!isFile) return { applied: a.type };
        const body = Buffer.from(String(a.content ?? ''), 'utf8');
        atomicWrite(data.targetPath, body);
        data.postSha256 = sha256(body);
        return { applied: 'file_write', targetPath: data.targetPath, postSha256: data.postSha256 };
      };
      const res = await executeBridgeAction(s, action, handler, { snapshotId: snap.snapshotId });
      if (!res.ok) {
        s.snapshots = s.snapshots.filter((x) => x.snapshotId !== snap.snapshotId);
        return { ...res, snapshotId: snap.snapshotId };
      }
      if (res.replayed) s.snapshots = s.snapshots.filter((x) => x.snapshotId !== snap.snapshotId);
      return { ...res, snapshotId: res.replayed ? res.snapshotId : snap.snapshotId };
    },
    rollback({ id, snapshotId } = {}) {
      const bad = need(id);
      if (bad) return bad;
      const s = sessionOf(id);
      const snap = s.snapshots.find((x) => x.snapshotId === snapshotId);
      const d = snap?.data;
      const fileSnap = d && typeof d.targetPath === 'string' && typeof d.postSha256 === 'string';
      const irreversible = snap ? s.actionLog.slice(snap.logIndex).some((a) => a.irreversible) : false;
      if (!fileSnap || irreversible) return rollbackBridge(s, snapshotId);
      const now = fs.existsSync(d.targetPath) ? sha256(fs.readFileSync(d.targetPath)) : null;
      if (now !== d.postSha256) return { ok: false, code: 'ROLLBACK_DISK_CONFLICT' };
      const res = rollbackBridge(s, snapshotId);
      if (!res.ok) return res;
      if (d.existed) atomicWrite(d.targetPath, d.prevContent);
      else fs.unlinkSync(d.targetPath);
      return { ok: true, restored: { targetPath: d.targetPath, existed: d.existed } };
    },
    detach({ id } = {}) {
      const r = need(id) ?? detachBridge(sessionOf(id));
      return { ok: r.ok, state: sessions.get(id)?.state };
    },
  };
}

export function buildAdapterPresets(baseUrl = 'http://127.0.0.1:18911') {
  const url = String(baseUrl || 'http://127.0.0.1:18911').replace(/\/+$/, '');
  return {
    ok: true, baseUrl: url,
    presets: [
      {
        id: 'openai_compat', baseURL: url + '/v1', extraHeaders: { 'x-nt-project': 'demo' },
        notes: 'OpenAI 兼容客户端：Cursor / Cherry Studio / Cline / NextChat / ChatBox。将 demo 替换为项目 ID。',
      },
      {
        id: 'claude_mcp', mcpEndpoint: url + '/api/mcp/call', toolsList: url + '/api/mcp/tools',
        manual: url + '/api/manual/ai', notes: 'Claude Code / MCP 客户端：先获取工具列表，再按手册调用工具。',
      },
      {
        id: 'dify_agent', openApiHint: url + '/api/manual/ai', steerEndpoint: url + '/api/steer/feed',
        alignEndpoint: url + '/api/steer/align', notes: 'Dify / Coze / 工作流外部工具：按手册配置反馈与对齐接口。',
      },
      {
        id: 'dsh_sidecar', hookScript: 'D:\\newtype_v3\\tools\\dsh_external_brain_hook.mjs',
        timeoutMs: 2000, mode: 'fail_open', healthUrl: url + '/health',
        notes: 'DeepSeek Harness 零崩溃外置旁路：超时或服务不可用时放行主流程。',
      },
    ],
  };
}
