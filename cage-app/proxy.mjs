#!/usr/bin/env node
// cage-app/proxy.mjs — OpenAI + Anthropic 双协议零断流外置网关（零依赖 · 纯 Node.js ESM）
// 红线：①上游字节原样 pipe + flushHeaders + setNoDelay，tee 旁路采集；②插件/审计全部隔离，报错也照常转发；
// ③状态损坏：传输照常、治理层切 DEGRADED_READONLY。用法：node cage-app/proxy.mjs --upstream <url> --port 18900
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { recordViolation, getCageSnapshot } from '../core/adaptive_cage.mjs';
import { createOpenExpCard, exportExpPack, importExpPack } from '../core/open_experience.mjs';
import { createBus } from './plugin_bus.mjs';
import { createPlaneBus } from './plane_bus.mjs';
import { createPolicyPlane, MODES as POLICY_MODES } from './policy_plane.mjs';
import { createEvalPlane } from './eval_plane.mjs';
import { createStatePlane } from './state_plane.mjs';
import { createAgentPlane } from './agent_plane.mjs';
import { builtinPlugins, readList, writeJson, cageCorrupt, addLesson } from './builtin_locks.mjs';
import { applyLearningUnlock } from './behavioral_monitor.mjs';
import { readModeState, writeMode, isValidMode, MODES, MODE_LABELS } from './cage_mode.mjs';
import { writeWhitelist, whitelistSummary, checkModelAllowed, readWhitelist, ALLOWED_MODELS_FILE } from './model_whitelist.mjs';
import { checkBridge } from './pao_bridge.mjs';
import { distillExpertDigest } from './exp_distiller.mjs';
import { runWardenLoop, readLoopLogs } from './warden_loop.mjs';
import { buildExperienceTree, queryExperienceTree, writeBackgroundAutoReport } from './exp_tree.mjs';
import { importExternalToExperiences } from './ext_importer.mjs';
import { listThoughtCircuits, matchThoughtCircuits, exportThoughtCircuits, importThoughtCircuits, verifyAndPromoteCircuit } from './thought_circuits.mjs';
import { listExternalMcpTools, callExternalMcpTool, resolveMcpServer, loadMcpServers } from './mcp_bridge.mjs';
import { readModeTemplates } from './mode_compiler.mjs';
import { startBackupScheduler } from './auto_backup.mjs';
import { runOmniAgent } from './omni_agent.mjs';
// 短链/定制 Agent 全部走极简纯只读配置模块：离线拆链引擎独立在 tools/repo_to_chains.mjs，运行时笼子里零扫描代码
import { listShortChains, listAgents, saveAgent } from './custom_agents.mjs';
// 原子溯源记忆：只读检索历史原话的精确编号（#N）与时间（ts），供用户端/监工一键查证“到底什么时候提过”
import { searchQuoteProvenance, QUOTES_FILE } from './quote_memory.mjs';
// ★ 多上游自动路由 + OpenAI↔Anthropic 透明互转（极简纯函数模块）：网页下拉框一键在 DeepSeek / Claude 之间切，不用重启黑窗口
import { resolveRouteForModel, openaiToAnthropicBody, anthropicToOpenaiJson, anthropicSseChunkToOpenaiLines, isStandardRemoteUpstream, ROUTE_TARGETS } from './model_router.mjs';
// ★ ACE 增量原子账本 + 外部纯提示词活作弊单：只做增量演进、空泛口号拒收、带偏超标只归档不删除；活作弊单脱离本代理也能用
import { upsertDeltaEntry, feedbackEntry, readPlaybook, buildExternalCheatsheet, PLAYBOOK_FILE } from './ace_playbook.mjs';
// ★ 纯「请求次数 / Token 用量」配额熔断：只数次数与令牌量，通篇不涉及任何金额/单价，上限 100% 由用户自设（0 = 当日不限制）
import { readQuota, writeQuota, checkQuotaAllowed, recordQuotaUsage, DAILY_QUOTA_EXCEEDED, QUOTA_CONFIG_FILE, QUOTA_USAGE_FILE } from './quota_guard.mjs';
// ★ 原生 SQLite(WAL)+FTS5 统一底座（零外部 npm 依赖，只用 Node 内置 node:sqlite）：迁移/统计只做加法，原 JSON 一个字节都不删
import { migrateJsonToSqlite, sqliteStoreStats } from '../core/sqlite_store.mjs';
// ★ 预测误差编译出来的 Standing Policy：只读列表 + 过严回滚，真正物理执法在 builtin_locks 的进门钩子里
import { readStandingPolicies, rollbackPolicy, POLICY_FILE, PREDICT_FILE } from './prediction_gate.mjs';
// ★ 世界体检只读端点（/api/world/health|zoom|projection）：把 core/world_facade 接进真实运行期入口，供一键检查「有没有假通电」
import { createWorldAdminApi, ownsPath as isWorldAdminPath } from './admin_api.mjs';
// ★ 后台空闲自代谢：人一发令（任何进网关的请求）立刻让道；只跑 R0/R1 只读任务；定时器全部 unref，stop() 清掉
import { createIdleWorker, digestReceiptsIntoObservations, reconcilePredictionsWithReceipts } from '../core/idle_worker.mjs';
import { atlasIdleTask } from '../core/living_world_atlas.mjs';
import { loadWorldAtlas, saveWorldAtlas, upsertWorldNode, tickAtlas } from '../core/living_world_atlas.mjs';
// ★ 用户数据上传安全核：POST /api/upload/config、/api/upload/run 都要管理口令；红线私密文件物理封杀、密钥脱敏、未勾选同意一律拒收
import { loadUploadConfig, saveUploadConfig, buildUploadBundle, buildTieredUploadBundle, uploadUserDataBundle } from '../core/user_data_upload.mjs';
// ★ 工程底座：单写者 O_EXCL 锁 + 结构化 JSONL 日志；声明式路由表先托管 /api/healthz|readyz|metrics
import { acquireSingleWriterLock, createStructuredLogger, appendExecutionReceipt, createAsyncWriteQueue, verifyReceiptChain } from '../core/storage_runtime.mjs';
import { createRouteTable, dispatchRoute } from './route_table.mjs';
import { createIdempotencyStore, createDlqStore } from './idempotency.mjs'; // 幂等键回放 + 脱敏死信队列
import { searchAndClassify } from './cockpit_search.mjs';
import { evaluateViewSense } from './view_sense_engine.mjs'; // 递归好视图神经拓扑感官引擎
import { createActiveViewLoop } from './active_view_loop.mjs'; // 主动谦卑试探与多模态视图循环中枢
import { studioCatalog, runStudioNode } from './studio_catalog.mjs'; // Glass-Box Studio 三栏透明工作台
import { detectYonedaObstruction, enforceThinkingBeforeTool } from '../core/dimension_emergence.mjs';
import { createUniversalBehaviorComposer } from './universal_behavior_composer.mjs'; // 通用行为编排与自生长
import { getFullFeatureTree } from './feature_catalog.mjs'; // 左侧功能树目录（免口令只读）
import { compileWorkspaceSpec, runGovernorLiveReply, buildRoleWindowPlan } from './workspace_engine.mjs'; // 人感一句话定制工作台 + 统御官 L0–L3 实时回复
import { noteFault } from '../core/safe_io.mjs';
import { searchProjectByShape } from './shape_search_engine.mjs'; // 全项目好视图形状查找
import { inferImplicature, enforceElevationGate } from '../core/commonsense_frame.mjs'; // 常识框 + 上升思维门禁
import { createArtifactStore, ARTIFACT_KINDS } from './artifact_store.mjs'; // 全仓统一持久化保存中心
import { createGoodViewOperatorsHub } from './goodview_operators_hub.mjs'; // 8 大好视图算子 + 边界定位枢纽
import { createUserPersonaStore } from './user_persona_store.mjs'; // 本地用户画像（永久禁打包）
import { createCartridgeCrystallizer } from './cartridge_crystallizer.mjs'; // 产出结晶卡带
import { createNeuralConduitRouter } from './neural_conduit_router.mjs'; // 内部神经电流路由
import { createExperienceSkeptic } from './experience_skeptic.mjs'; // 经验 3 刀质疑器
import { createHierarchicalGovernor } from './hierarchical_governor.mjs'; // 递归分层统御官
import { createCapabilityRadar, PROBES as RADAR_PROBES } from './capability_radar.mjs'; // 5 维能力雷达
import { createHumanCockpit } from './human_cockpit.mjs'; // 人类驾驶舱：五维罗盘 + 白模地形 + 退路灯
import { createDrainController } from './drain.mjs'; // 优雅排水
import { createProductionGovernor } from './production_governor.mjs'; // 生产治理核：滑窗分位数 / 并发舱壁 / 灰度熔断 / traceparent + OTLP
import { runExplorationStep, evaluateOrganPromotion } from '../core/exploration_gene.mjs';
import { buildSelfManifest } from '../tools/self_repurpose.mjs';
import { hdcEncode, hdcDistance } from '../core/unified_physics_world.mjs';
import { stepTriadCayley } from '../core/oak_triad_subject.mjs';
import { getSharedPhysicsWorld, upsertWorldEntity, observeMembranePut } from '../core/unified_physics_world.mjs'; // 与 coder 微内核 / admin_api 共用同一个活世界实例

const JSON_H = { 'content-type': 'application/json; charset=utf-8' };
// 逐跳头 + 会和重建后的连接冲突的头；authorization / x-api-key / anthropic-version / anthropic-beta 等一律保留
const REQ_DROP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'accept-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate']);
const RES_DROP = new Set(['transfer-encoding', 'content-length', 'connection', 'keep-alive', 'trailer', 'upgrade']);
const MAX_RAW = 8 * 1024 * 1024; // 旁路最多留 8MB，超出只审前面部分，绝不影响透传
const MAX_BODY = 10 * 1024 * 1024; // 请求体硬上限 10MB：超限一律 413，绝不让超大包把治理层挤爆
const HARD_DROP_AFTER = MAX_BODY * 4; // 超限后还继续灌到 40MB 就直接掐断连接，防拖死进程
/**
 * 非生成类接口判定：只看**最后一段路径**是不是这些资源名（count_tokens / embeddings / files …）。
 * 故意不做“路径里出现过就算”：否则囚犯在 /v1/chat/completions 后面接个 /token 就能躲掉应答审计。
 */
const NON_GEN_SEG_RE = /^(count_tokens|tokenize|embedding|embeddings|moderations|files|uploads|batches|models)$/i;
const isNonGenPath = (pathname) => {
  const segs = String(pathname || '').split('/').filter(Boolean);
  return NON_GEN_SEG_RE.test(segs[segs.length - 1] || '');
};
// 兜底页面（html 文件缺失时才用）：纯静态、零口令字节，写入靠浏览器自动携带的 HttpOnly Cookie
const PANEL = `<!doctype html><meta charset=utf-8><title>cage</title><body style="font:14px monospace;background:#111;color:#ddd;padding:1em">
<h3>行为锁 / 牢房</h3><pre id=o>loading…</pre><button onclick="post('/api/escalate')">一键加压×2</button>
<p><input id=p type=password placeholder="输入管理口令解锁写入"><button onclick="unlock()">解锁</button><span id=u></span></p>
<script>const o=document.getElementById('o');const post=(p,b)=>fetch(p,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:b}).then(load);
async function unlock(){const r=await fetch('/api/auth',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({token:document.getElementById('p').value})});document.getElementById('u').textContent=(await r.json()).ok?'已解锁':'口令不对';document.getElementById('p').value=''}
function load(){fetch('/api/status').then(r=>r.json()).then(s=>{o.textContent=JSON.stringify(s,null,2);o.style.color=s.degradedReadOnly?'#f55':'#ddd'})}load();setInterval(load,3000)</script>`;

const pick = (h, drop) => Object.fromEntries(Object.entries(h).filter(([k]) => !drop.has(k.toLowerCase())));
const sendJson = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { ...JSON_H, 'content-length': Buffer.byteLength(s) }); res.end(s); };

/* ---------------- 上游异常/欠费第一时间强制告警（绝不让上游失败被静默吞成空响应） ----------------
 * 事故原型：上游 Claude 欠费返回 403 INSUFFICIENT_BALANCE，代理照常透传 403，但没有任何人第一时间被提醒，
 * 子 Agent 一路返回 null，主控误当偶发超时并擅自换模型顶上。这里补的硬规则：
 *  ① 上游 status >= 400（尤其 401/402/403/429）或响应体含 INSUFFICIENT_BALANCE|quota|billing|rate_limit|model_not_allowed
 *    一律立刻落盘 data/upstream_alerts.json（只留最近 20 条），绝不当“正常响应”静默吞掉；
 *  ② /api/status 与 /api/monitor 把 upstreamAlerts 一起吐给前端，页面直接标红，用户第一时间看得见；
 *  ③ 告警落盘失败绝不拖垮转发（try/catch 兜住），代理的零断流红线不动。
 */
const ALERTS_FILE = 'upstream_alerts.json';
const ALERTS_MAX = 20; // 只留最近 20 条：够定位事故，又不会把磁盘写胖
const UPSTREAM_ALERT_CODE_RE = /(INSUFFICIENT_BALANCE|insufficient_quota|quota|billing|rate_limit|rate limit|model_not_allowed|invalid_api_key|authentication_error|permission_error|overloaded)/i;
const s300 = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
/** 读告警（坏文件一律当空，绝不因为告警文件坏了影响上游转发与状态接口） */
function readUpstreamAlerts(dataDir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dataDir, ALERTS_FILE), 'utf8'));
    return Array.isArray(d) ? d.filter((x) => x && typeof x === 'object') : [];
  } catch (err) { void err; /* 告警文件缺失/损坏：当空，绝不影响上游转发与状态接口 */ return []; }
}
function writeUpstreamAlerts(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, ALERTS_FILE); const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list.slice(-ALERTS_MAX), null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
/** 落一条上游告警：{ ts, status, model, code, message }，返回落盘后的那条（供随后补全错误体细节） */
function recordUpstreamAlert(dataDir, { status, model = '', code = '', message = '' } = {}) {
  const entry = { ts: new Date().toISOString(), status: Number(status) || 0, model: s300(model), code: s300(code), message: s300(message) };
  try { writeUpstreamAlerts(dataDir, [...readUpstreamAlerts(dataDir), entry]); } catch { /* 告警落盘失败绝不拖垮转发 */ }
  return entry;
}
/** 用响应体里更准的 code/message 补全刚记的那条（按 ts 精确定位，不碰别的记录） */
function patchUpstreamAlert(dataDir, ts, patch) {
  if (!ts || !patch) return;
  try {
    const list = readUpstreamAlerts(dataDir);
    let hit = null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].ts === ts) { hit = list[i]; break; }
    if (!hit) return;
    if (patch.code) hit.code = s300(patch.code);
    if (patch.message) hit.message = s300(patch.message);
    writeUpstreamAlerts(dataDir, list);
  } catch { /* 补全失败不影响已落盘那条 */ }
}
/** 从上游错误体里抠出 code / message（OpenAI {error:{code,message}} 与 Anthropic {type,error:{type,message}} 都认） */
function classifyUpstreamError(status, bodyText) {
  const text = String(bodyText || '');
  let code = ''; let message = '';
  try {
    const j = JSON.parse(text);
    const e = j?.error && typeof j.error === 'object' ? j.error : j?.error ? { message: String(j.error) } : (j && typeof j === 'object' ? j : {});
    code = s300(e?.code || e?.type || e?.error_code || '');
    message = s300(e?.message || e?.msg || '');
  } catch { /* 非 JSON 错误体：下面按文本抠 */ }
  if (!code) { const m = UPSTREAM_ALERT_CODE_RE.exec(text); if (m) code = s300(m[1] || m[0]); }
  if (!message) message = s300(text) || `HTTP ${status} 上游返回错误`;
  return { code, message };
}
/** 状态/监控接口共用的告警视图：最新一条排最前（页面直接看 [0] 就行），并单列 latest */
const alertsView = (dataDir) => {
  const list = readUpstreamAlerts(dataDir);
  return { upstreamAlerts: list.slice().reverse(), upstreamAlertLatest: list.length ? list[list.length - 1] : null, upstreamAlertsFile: ALERTS_FILE };
};

/* ---------------- 从真实回包里抽 token 用量（只认上游自己报的数字，绝不自编估算） ----------------
 * 认三种写法：OpenAI {usage:{prompt_tokens,completion_tokens,total_tokens}}、Anthropic {usage:{input_tokens,output_tokens}}、
 * 以及 SSE 流里最后一枚带 usage 的 data 块（OpenAI 的 include_usage / Anthropic 的 message_start+message_delta）。
 * 抽不到就返回 null —— 宁可不记，也绝不编一个用量出来糊弄统计。
 */
const pickUsage = (u) => {
  if (!u || typeof u !== 'object') return null;
  const promptTokens = Math.max(0, Number(u.prompt_tokens ?? u.input_tokens) || 0);
  const completionTokens = Math.max(0, Number(u.completion_tokens ?? u.output_tokens) || 0);
  const totalTokens = Math.max(0, Number(u.total_tokens) || 0) || promptTokens + completionTokens;
  if (!promptTokens && !completionTokens && !totalTokens) return null;
  return { promptTokens, completionTokens, totalTokens };
};
function usageFromPayload(text) {
  const s = String(text || '');
  let j = null;
  try { j = JSON.parse(s); } catch { j = null; }
  const direct = pickUsage(j?.usage) || pickUsage(j?.message?.usage);
  if (direct) return direct;
  if (!s.includes('data:')) return null; // 不是 SSE 就不用逐行扫
  let found = null;
  for (const line of s.split(/\r?\n/)) {
    const body = line.trim().startsWith('data:') ? line.trim().slice(5).trim() : '';
    if (!body || body === '[DONE]') continue;
    let ev = null;
    try { ev = JSON.parse(body); } catch { continue; }
    const u = pickUsage(ev?.usage) || pickUsage(ev?.message?.usage);
    if (u) found = found ? { promptTokens: Math.max(found.promptTokens, u.promptTokens), completionTokens: Math.max(found.completionTokens, u.completionTokens), totalTokens: Math.max(found.totalTokens, u.totalTokens) } : u;
  }
  return found;
}
/** 记一次真实用量（统计失败绝不拖垮转发：try/catch 兜住，配额只是账，不是命脉） */
function noteQuotaUsage(dataDir, model, usage) {
  if (!usage) return null;
  try { return recordQuotaUsage(dataDir, { model, ...usage }); } catch (err) { void err; /* 配额只是账：记账失败不拖垮转发 */ return null; }
}

/** 读请求体：超 10MB 立刻标记 tooLarge（只排空不累积），再灌到 40MB 直接掐断；绝不无上限吃内存 */
const readBody = (req) => new Promise((resolve) => {
  const chunks = []; let size = 0; let tooLarge = false; let done = false;
  const finish = () => { if (done) return; done = true; resolve({ buffer: Buffer.concat(chunks), tooLarge, size }); };
  req.on('data', (c) => {
    if (done) return;
    size += c.length;
    if (size > MAX_BODY) tooLarge = true; // 超限后只记大小，不累积
    if (size > HARD_DROP_AFTER) { done = true; resolve({ buffer: Buffer.alloc(0), tooLarge: true, size }); try { req.destroy(); } catch { /* 已断开 */ } return; }
    if (!tooLarge) chunks.push(c);
  });
  req.on('end', finish);
  req.on('error', finish);
});

/**
 * 管理口令（wardenToken）：防止囚犯在 bash 里瞎 curl 自己解锁 / 匿名改规则。优先环境变量，其次 data/warden_token.txt，都没有就生成一份。
 * 返回 { token, source }：source 决定启动时控制台要不要打印一次性授权链接（运维自己给的口令不打印）。
 */
function resolveWardenToken(dataDir, given = '') {
  const explicit = String(given || '').trim();
  if (explicit) return { token: explicit, source: 'given' };
  const fromEnv = String(process.env.CAGE_WARDEN_TOKEN || '').trim();
  if (fromEnv) return { token: fromEnv, source: 'env' };
  const file = path.join(dataDir, 'warden_token.txt');
  try { const t = fs.readFileSync(file, 'utf8').trim(); if (t) return { token: t, source: 'file' }; } catch { /* 首次启动尚无口令文件 */ }
  const token = crypto.randomBytes(24).toString('hex');
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, token, 'utf8'); } catch { /* 落盘失败也照用内存口令 */ }
  return { token, source: 'generated' }; // 口令只留在服务端 + 控制台（运维终端）里，页面 HTML 一个字节都不含
}

/**
 * 管理会话（唯一能换到“写入权限”的东西）：口令永远不进页面 HTML、也没有任何“取口令”接口。
 * 两条合法通道：
 *   ① 浏览器打开控制台打印的一次性授权链接 /?auth=<口令> 或 /warden?auth=<口令> —— 校验通过立刻种
 *      `Set-Cookie: cage_warden=<随机会话号>; HttpOnly; SameSite=Strict; Path=/` 并 302 把口令从 URL 上摘掉；
 *   ② 页面上的「输入管理口令解锁写入」小输入框 → POST /api/auth 校验通过后种同一个 Cookie（前端 JS 里不存任何明文口令）。
 * Cookie 里只是服务端内存中的一个随机会话号（进程重启全部失效），拿到它换不到口令、也伪造不出来。
 */
const COOKIE_NAME = 'cage_warden';
const SESSION_TTL_MS = Math.max(60_000, Number(process.env.CAGE_WARDEN_SESSION_TTL_MS || 12 * 60 * 60 * 1000));
const SESSION_MAX = 512; // 内存会话上限：超量先踢最早的，绝不让它无限涨
const AUTH_FAIL_MAX = 8; // 同一 IP 5 分钟内最多猜 8 次口令，再多直接 429（防暴力猜）
const AUTH_FAIL_WINDOW_MS = 5 * 60 * 1000;

/** 定长比较（口令/会话号一律用它，长度不符或为空直接拒） */
function safeEqualStr(a, b) {
  const x = Buffer.from(String(a ?? ''), 'utf8');
  const y = Buffer.from(String(b ?? ''), 'utf8');
  if (!x.length || x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (err) { void err; /* 比较异常一律按不相等拒绝（失败即拒） */ return false; }
}
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}
const cookieHeader = (sid, secure = false) => `${COOKIE_NAME}=${sid}; HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`;
/** 真 TLS 或反向代理声明 https 时才加 Secure 属性（本地 http://127.0.0.1 加了浏览器会直接不收） */
const isSecureReq = (req) => Boolean(req.socket?.encrypted) || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
/** 页面路由：全部纯静态 HTML，响应体里绝不含口令 —— 带全套浏览器头 curl 也只能拿到这份静态文件 */
const PAGES = { '/': 'user_ui.html', '/user': 'user_ui.html', '/studio': 'studio_ui.html', '/workspace': 'workspace_ui.html', '/metrics': 'metrics_ui.html', '/monitor': 'metrics_ui.html', '/warden': 'panel.html', '/panel': 'panel.html' };
function resolveTarget(upstream, reqUrl) {
  const target = new URL(upstream);
  const base = target.pathname.replace(/\/+$/, '');
  let p = reqUrl.pathname || '/';
  if (base && (p === base || p.startsWith(`${base}/`))) p = p.slice(base.length);
  target.pathname = `${base}${p}`.replace(/\/{2,}/g, '/');
  target.search = reqUrl.search;
  return target;
}

/** 仅在服务端本机读取上游鉴权（不返回给前端，不打印日志）：优先环境变量，其次 DSH_HOME/.credentials.yaml 里对应 provider 的 key */
function resolveUpstreamAuth(upstream) {
  if (process.env.CAGE_UPSTREAM_KEY) return process.env.CAGE_UPSTREAM_KEY.trim();
  const u = String(upstream || '').toLowerCase();
  const envMap = [
    ['api.deepseek.com', 'DEEPSEEK_API_KEY'],
    ['api.lmuai.ai', 'LMUAI_API_KEY'],
    ['api.codekey.ai', 'CODEKEY_API_KEY'],
    ['18801', 'WUYING_API_KEY'],
  ];
  const pair = envMap.find(([host]) => u.includes(host));
  const keyName = pair ? pair[1] : '';
  if (keyName && process.env[keyName]) return String(process.env[keyName]).trim();
  try {
    const dshHome = process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh');
    const credPath = path.join(dshHome, '.credentials.yaml');
    if (!fs.existsSync(credPath) || !keyName) return '';
    const text = fs.readFileSync(credPath, 'utf8');
    const m = text.match(new RegExp(`^\\s*${keyName}\\s*:\\s*["']?([^"'\\r\\n#]+)["']?`, 'm'));
    return m ? m[1].trim() : '';
  } catch (err) { void err; /* 凭据文件缺失/不可读：返回空，由调用方按无鉴权处理 */ return ''; }
}

export function createCageApp({ upstream, dataDir, host = '127.0.0.1', port = 18900, upstreamApiKey = '', extraPlugins = [], requireWardenToken = true, wardenToken = '', allowedRoot = '', routeMap = null, singleWriter = false, maxConcurrentPerUpstream = 32, otlpUrl = process.env.CAGE_OTLP_URL || '', drainTimeoutMs = Number(process.env.CAGE_DRAIN_MS || 5000), drainCloseDelayMs = Number(process.env.CAGE_DRAIN_CLOSE_DELAY_MS || 0), radarRunnerFactory = null } = {}) {
  if (!upstream) throw new Error('createCageApp: 缺少 upstream');
  if (!dataDir) throw new Error('createCageApp: 缺少 dataDir');
  // P0 单写者：start() 抢 dataDir 锁（第二个同目录实例直接被 DATA_DIR_LOCKED 拦下），stop() 释放；logger 只在 singleWriter 时落盘，内存计数始终可用
  let writerLock = null;
  // 异步串行写队列：结构化日志走它，请求/SSE 路径只入队不等盘；stop() 先 flush 再释放锁
  const writeQueue = createAsyncWriteQueue({ onError: (err, file) => { try { console.error('[cage-app] 异步写盘失败:', file, err?.message); } catch { /* 忽略 */ } } });
  const logger = createStructuredLogger({ file: singleWriter ? path.join(dataDir, 'structured_events.jsonl') : null, queue: singleWriter ? writeQueue : null });
  const prodGov = createProductionGovernor({ maxConcurrentPerUpstream, otlpUrl, onWarn: (code, detail) => logger.error('production_governor_alert', { code, detail }) });
  const idempotencyStore = createIdempotencyStore({ dataDir });
  const dlqStore = createDlqStore({ dataDir });
  // 平面层（Batch 1/2）：总线 + 策略 + 评测。策略默认 dry-run（只记录不拦截），句柄随返回值导出
  const planeBus = createPlaneBus({ dataDir, writeQueue });
  const policyPlane = createPolicyPlane({ dataDir, bus: planeBus, writeQueue });
  const evalPlane = createEvalPlane({ dataDir, bus: planeBus, writeQueue });
  const statePlane = createStatePlane({ dataDir, bus: planeBus });
  const agentPlane = createAgentPlane({ dataDir, bus: planeBus, dlqStore });
  const activeViewLoop = createActiveViewLoop({ dataDir, getBaseViews: () => buildLiveViews() }); // buildLiveViews 在下方定义，惰性调用
  const humanCockpit = createHumanCockpit({ dataDir, policyPlane, evalPlane, statePlane, bus: planeBus, activeViewLoop });
  const artifactStore = createArtifactStore(dataDir);
  const goodViewHub = createGoodViewOperatorsHub();
  const userPersonaStore = createUserPersonaStore(dataDir);
  const cartridgeCrystallizer = createCartridgeCrystallizer({ artifactStore });
  const conduitRouter = createNeuralConduitRouter({ dataDir, artifactStore });
  const experienceSkeptic = createExperienceSkeptic({ dataDir });
  const capabilityRadar = createCapabilityRadar({ artifactStore });
  const behaviorComposer = createUniversalBehaviorComposer({ rootDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dataDir, artifactStore });
  const hierGovernor = createHierarchicalGovernor({ rootDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dataDir, prodGov, policyPlane, statePlane, activeViewLoop, artifactStore });
  const drainCtrl = createDrainController({ drainTimeoutMs, closeDelayMs: drainCloseDelayMs });
  const releaseWriterLock = (quiet = false) => { if (writerLock) { const l = writerLock; writerLock = null; l.release(); if (!quiet) logger.info('single_writer_released'); } };
  const fallbackKey = upstreamApiKey || resolveUpstreamAuth(upstream);
  const tokenRes = resolveWardenToken(dataDir, wardenToken);
  const token = tokenRes.token;
  // 泡桥路径锁的默认根：命令行可显式指定，否则取 dataDir 的上级目录（正常部署就是工作区目录）；
  // 若上级目录本身就是盘符根（如 --data-dir C:\data），退回进程工作目录，绝不让整个盘可读
  const rootCandidate = path.resolve(String(allowedRoot || process.env.CAGE_ALLOWED_ROOT || path.dirname(path.resolve(dataDir))));
  const paoRoot = path.parse(rootCandidate).root === rootCandidate ? process.cwd() : rootCandidate;
  const bus = createBus(dataDir);
  // 空闲自代谢器：只挂 R0 只读任务；人一发令（任何进网关的请求）markHumanActive 立刻让道
  // 执行收据 → 活世界模型：空闲时把网关签发的新收据（不可伪造）作为 physical_test 证据喂进 world_atlas.json；重启后从头重放也安全（同 ref 不重复计票）
  let receiptCursor = -1;
  const receiptDigestTask = { id: 'receipt_digest', riskLevel: 'R1', run: ({ now = Date.now() } = {}) => {
    const rcFile = path.join(dataDir, 'execution_receipts.jsonl');
    const d = digestReceiptsIntoObservations(rcFile, { sinceSeq: receiptCursor });
    const tailJsonl = (f, n) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch (e) { logger.warn('receipt_digest_failed', { err: String(e?.message || e), file: path.basename(f), stage: 'parse_line' }); return null; } }).filter(Boolean); } catch (e) { if (e?.code !== 'ENOENT') logger.warn('receipt_digest_failed', { err: String(e?.message || e), file: path.basename(f), stage: 'read' }); return []; } };
    const preds = tailJsonl(path.join(dataDir, 'mental_predictions.jsonl'), 50); // 只读消费最新预测；文件不存在 = 空
    if (!d.observations.length && !preds.length) { receiptCursor = d.lastSeq; return { skipped: 'NO_NEW_RECEIPTS' }; }
    const file = path.join(dataDir, 'world_atlas.json');
    if (fs.existsSync(file)) { try { JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { skipped: 'BAD_DISK' }; } } // 坏盘留给人处理，不覆盖
    const atlas = loadWorldAtlas(file);
    for (const o of d.observations) upsertWorldNode(atlas, o.domain, o);
    // 预演预测 vs 收据对账 → corrections 真写回 atlas（supports 与现实相反 => 反证票 => reliability 下降）；同 ref 已计过的跳过，所以每 tick 重算也幂等
    let corrected = 0;
    if (preds.length) {
      for (const c of reconcilePredictionsWithReceipts(preds, tailJsonl(rcFile, 200)).corrections) {
        const old = atlas.worlds[c.domain]?.nodes?.[c.id];
        if (old?.refs?.includes(c.ref)) continue;
        // upsertWorldNode 会用入参覆盖 pre/post/tags，所以旧节点的因果骨架必须原样带回，否则 projectPurposePotential 的因果深度会被清零
        const keep = old ? { label: old.label, pre: old.pre, post: old.post, tags: old.tags, constraints: old.constraints, extendability: old.extendability, worldType: old.worldType, action: old.action || c.action } : {};
        if (upsertWorldNode(atlas, c.domain, { ...c, ...keep }).ok) corrected += 1;
      }
    }
    if (!d.observations.length && !corrected) { receiptCursor = d.lastSeq; return { skipped: 'NO_NEW_RECEIPTS' }; }
    tickAtlas(atlas, { now }); saveWorldAtlas(file, atlas); receiptCursor = d.lastSeq;
    return { digested: d.observations.length, corrected, lastSeq: d.lastSeq };
  } };
  const idleWorker = createIdleWorker({ minIdleMs: Number(process.env.CAGE_IDLE_MIN_MS || 30000), maxStepsPerTick: 2, tasks: [{ id: 'peek_upstream_alerts', riskLevel: 'R0', run: () => { readList(dataDir, 'experiences_data.json'); } }, atlasIdleTask(dataDir), receiptDigestTask] });
  let idleTimer = null;
  const worldApi = createWorldAdminApi({ dataDir, idleStatus: () => idleWorker.status() }); // 只读体检端点；facade 首次请求才懒创建，启动期不碰磁盘
  const state = { degradedReadOnly: false, missed: [] };
  // 物理底座真实流动：每个进入 forward 的请求做一次纯内存采样（HDC 位移 + 1 步三元凯莱），只读统计，不改转发内容、不写盘
  const physicsFlow = { steps: 0, prevVec: null, lastDistance: 0, triadZ: [0, 0, 0], triadEnergy: 0, world: getSharedPhysicsWorld('default', { selfLocation: 'gateway', capabilities: ['edit'] }) };
  const sampleFlow = (req, payload, ctx) => {
    try {
      const reqKey = `${req.method} ${req.url} ${String(ctx?.body?.model || '')} ${payload ? Buffer.byteLength(payload) : 0}`;
      const v = hdcEncode(reqKey);
      const d = physicsFlow.prevVec ? hdcDistance(physicsFlow.prevVec, v) : 0;
      const dn = d / 256; // 归一化位移 ∈ [0,1]
      const tri = stepTriadCayley({ z: physicsFlow.triadZ, jAW: 0.6, jLA: 0.3, jWL: 0.5, r: 0.05, b: [dn, 0.5 * dn, 0.1], h: 0.2 });
      physicsFlow.triadZ = tri.zNext; physicsFlow.triadEnergy = tri.energyAfter; physicsFlow.prevVec = v; physicsFlow.lastDistance = d; physicsFlow.steps += 1;
      const sw = physicsFlow.world; // 每次真实转发都把“请求位移”作为空间膜实测写进共享活世界：steps 与 world.version 同步推进
      if (!sw.entities.has('gateway')) upsertWorldEntity(sw, { id: 'gateway', kind: 'gateway', affordances: ['edit'], reqRef: 'proxy:sampleFlow' });
      observeMembranePut(sw, { entityId: 'gateway', membrane: 'spatial', observed: Math.min(1, Math.max(0, d)), indepEvidenceCount: physicsFlow.steps, verifiedLockCount: 0 });
    } catch (err) { logger.error('physics_flow_sample_failed', { error: String(err?.message || err) }); } // 采样失败只记日志，绝不影响转发
  };
  // P1 声明式路由表：探针与指标走显式表（public 只读），其余历史路由仍由下面的 handle 分支处理
  const readJsonBody = async (req) => {
    const x = await readBody(req);
    if (x.tooLarge) return { ok: false, res: { status: 413, body: { ok: false, error: 'payload_too_large' } } };
    try { return { ok: true, value: JSON.parse(x.buffer.toString('utf8') || '{}') }; } catch (e) { void e; return { ok: false, res: { status: 400, body: { ok: false, error: 'invalid_json' } } }; }
  };
  // 4 张真实好视图：置信度 c = n/(n+3)（样本越多越可信，0 样本 c=0），标量态 s 越大越对齐
  const buildLiveViews = () => {
    const conf = (n) => { const k = Math.max(0, Number(n) || 0); return k / (k + 3); };
    const clamp = (x) => Math.min(1, Math.max(0, Number(x) || 0));
    const ov = humanCockpit.buildOverview({}); const al = statePlane.alignCheck(); const sc = Object.values(evalPlane.scores());
    const pg = prodGov.snapshot(); const cs = searchAndClassify(dataDir, { pageSize: 1, cleanOnly: false });
    const nRec = (al.counts?.receipts || 0) + (al.counts?.beliefs || 0) + (al.counts?.closure || 0);
    const cEv = conf(nRec); const nEval = sc.reduce((a, m) => a + m.n, 0);
    const worst = sc.length ? Math.min(...sc.map((m) => m.score)) : 0;
    const adm = Object.values(pg.bulkhead.buckets).reduce((a, x) => a + x.admitted, 0); const rej = pg.bulkhead.rejectedTotal;
    const clean = searchAndClassify(dataDir, { pageSize: 1 });
    return [
      { id: 'intent', observations: { purpose: { c: clamp(ov.compass.P.score), s: clamp(ov.compass.P.score) }, evidence: { c: cEv, s: clamp(ov.compass.C.score) }, outcome: { c: conf(nEval), s: clamp(ov.compass.O.score) }, reversibility: { c: 1, s: clamp(ov.compass.L.score) } } },
      { id: 'struct', observations: { evidence: { c: cEv, s: al.aligned ? 1 : 0 }, reversibility: { c: conf(nRec), s: al.partial ? 0 : 1 } } },
      { id: 'runtime', observations: { outcome: { c: conf(nEval), s: clamp(worst) }, stability: { c: conf(adm + rej), s: adm + rej ? adm / (adm + rej) : 0 } } },
      { id: 'memory', observations: { evidence: { c: conf(cs.total), s: cs.total ? clamp(clean.total / cs.total) : 0 }, outcome: { c: conf(cs.total), s: clamp(worst) } } },
    ];
  };
  const routeTable = createRouteTable([
    { method: 'GET', path: '/api/healthz', auth: 'public', handler: () => ({ body: { ok: true, alive: true, degradedReadOnly: state.degradedReadOnly } }) },
    { method: 'GET', path: '/api/readyz', auth: 'public', handler: () => {
      let dataDirOk = true; try { fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK); } catch { dataDirOk = false; }
      const lock = singleWriter ? (writerLock ? 'held' : 'not_held') : 'disabled';
      const draining = drainCtrl.isDraining();
      const ready = dataDirOk && lock !== 'not_held' && !draining;
      return { status: ready ? 200 : 503, body: { ok: ready, ready, draining, dataDir: dataDirOk ? 'accessible' : 'inaccessible', lock } };
    } },
    { method: 'GET', path: '/api/metrics', auth: 'public', handler: (ctx) => {
      // Prometheus 文本：仅当 ?format=prometheus 或 Accept: text/plain 才输出；默认（含 Accept: application/json / 无头）仍是原 JSON
      const wantProm = String(ctx?.url?.searchParams?.get('format') || '').toLowerCase() === 'prometheus' || /text\/plain/i.test(String(ctx?.req?.headers?.accept || ''));
      if (!wantProm) return { body: { ok: true, service: 'newtype-cage', metrics: { ...logger.metrics(), writeQueue: writeQueue.stats() }, production: prodGov.snapshot(), physicsSubstrate: { active: true, hdcBits: 256, steps: physicsFlow.steps, lastDistance: physicsFlow.lastDistance, triadEnergy: physicsFlow.triadEnergy, sharedWorld: { id: physicsFlow.world.id, version: physicsFlow.world.version, entityCount: physicsFlow.world.entities.size } } } };
      const pg = prodGov.snapshot(); const bks = Object.values(pg.bulkhead.buckets);
      const sum = (f) => bks.reduce((a, b) => a + Number(b[f] || 0), 0);
      const g = (name, help, type, val) => `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${name} ${Number.isFinite(Number(val)) ? Number(val) : 0}\n`;
      const text = g('newtype_requests_total', 'Requests seen by the upstream bulkhead (admitted + rejected).', 'counter', sum('admitted') + sum('rejected'))
        + g('newtype_ttft_p95_ms', 'P95 time to first token in ms (sliding window).', 'gauge', pg.latency.ttft.p95)
        + g('newtype_total_p95_ms', 'P95 total request time in ms (sliding window).', 'gauge', pg.latency.total.p95)
        + g('newtype_bulkhead_active', 'Currently active upstream bulkhead slots.', 'gauge', sum('active'))
        + g('newtype_canary_rolled_back', '1 if the canary was auto rolled back.', 'gauge', pg.canary.rolledBack ? 1 : 0);
      return { text, contentType: 'text/plain; version=0.0.4; charset=utf-8' };
    } },
    // 只读：外部随时核验执行收据哈希链有没有被篡改 / 观测异步写队列
    { method: 'GET', path: '/api/receipts/verify', auth: 'public', handler: () => ({ body: verifyReceiptChain(path.join(dataDir, 'execution_receipts.jsonl')) }) },
    { method: 'GET', path: '/api/write-queue', auth: 'public', handler: () => ({ body: { ok: true, ...writeQueue.stats() } }) },
    // 平面层端点：读类 public；写类 auth:'admin'（= wardenTokenOk）并补 CSRF 校验
    { method: 'GET', path: '/api/policy', auth: 'public', handler: () => ({ body: { ok: true, policy: policyPlane.loadPolicy(), recentEvents: planeBus.recent(20) } }) },
    { method: 'POST', path: '/api/policy/mode', auth: 'admin', handler: async (ctx) => {
      const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = policyPlane.setMode(String(b.value?.mode || ''));
      return { status: r.ok ? 200 : (r.error === 'invalid_mode' ? 400 : 500), body: { ...r, modes: POLICY_MODES } };
    } },
    { method: 'POST', path: '/api/policy/simulate', auth: 'admin', handler: async (ctx) => {
      const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      return { body: { ok: true, ...policyPlane.simulate(b.value?.policy, b.value?.samples) } };
    } },
    { method: 'GET', path: '/api/eval/scores', auth: 'public', handler: () => ({ body: { ok: true, scores: evalPlane.scores() } }) },
    { method: 'GET', path: '/api/eval/cases', auth: 'public', handler: (ctx) => ({ body: { ok: true, cases: evalPlane.listCases({ tail: Number(ctx?.url?.searchParams?.get('tail')) || 50 }) } }) },
    { method: 'GET', path: '/api/state/snapshot', auth: 'public', handler: () => ({ body: { ok: true, snapshot: statePlane.snapshot() } }) },
    { method: 'GET', path: '/api/state/align', auth: 'public', handler: () => ({ body: { ok: true, ...statePlane.alignCheck() } }) },
    { method: 'POST', path: '/api/agent/run', auth: 'admin', handler: async (ctx) => {
      const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = await agentPlane.runDag(b.value || {});
      return { status: r.error ? 400 : 200, body: r };
    } },
    { method: 'GET', path: '/api/agent/runs', auth: 'public', handler: (ctx) => {
      const id = ctx?.url?.searchParams?.get('id');
      if (id) { const r = agentPlane.getRun(id); return r ? { body: { ok: true, run: r } } : { status: 404, body: { ok: false, error: 'run_not_found' } }; }
      return { body: { ok: true, runs: agentPlane.listRuns(50) } };
    } },
    // 人类驾驶舱：总览与目的预检只读（免口令，绝不写本体）；确认 / 撤销走 wardenTokenOk（auth:'admin'）+ CSRF
    { method: 'GET', path: '/api/cockpit/overview', auth: 'public', handler: (ctx) => {
      const q = ctx?.url?.searchParams; const list = (k) => String(q?.get(k) || '').split(',').map((s) => s.trim()).filter(Boolean);
      const locks = list('locks').map((s) => { const [from, to] = s.split('>'); return { from, to, kind: 'depends' }; });
      return { body: humanCockpit.buildOverview({ purpose: String(q?.get('purpose') || ''), desiredEntities: list('desired'), actualEntities: list('actual'), locks }) };
    } },
    // 综合搜索与智能分类：免口令只读（只读三份经验/教训/规则文件）
    { method: 'GET', path: '/api/cockpit/search', auth: 'public', handler: (ctx) => {
      const q = ctx?.url?.searchParams; const g = (k) => q?.get(k) ?? undefined;
      return { body: searchAndClassify(dataDir, { q: g('q'), kind: g('kind'), scene: g('scene'), severity: g('severity'), lengthBucket: g('lengthBucket'), cleanOnly: g('cleanOnly'), sort: g('sort'), page: g('page'), pageSize: g('pageSize') }) };
    } },
    // 全项目好视图形状查找（免口令只读）：默认 sub 搜同类坑，eq 找同构模块
    { method: 'POST', path: '/api/search/shape', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
      return { body: searchProjectByShape({ rootDir, dataDir, queryFeatures: Array.isArray(v.queryFeatures) ? v.queryFeatures.map(String) : [], queryVector: v.queryVector && typeof v.queryVector === 'object' ? v.queryVector : {}, mode: v.mode === 'eq' ? 'eq' : 'sub', minScore: Number.isFinite(Number(v.minScore)) ? Number(v.minScore) : 0.5, limit: Number(v.limit) || 30 }) };
    } },
    // 常识框与话外之意提炼（免口令只读）：可选带 proposal 过上升思维门禁
    { method: 'POST', path: '/api/commonsense/infer', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      const inf = inferImplicature({ utterance: String(v.utterance || v.text || '').slice(0, 4000), views: Array.isArray(v.views) ? v.views : [], userProfile: v.userProfile || {}, projectLayout: v.projectLayout || {} });
      return { body: { ...inf, elevation: enforceElevationGate(v.proposal || {}) } };
    } },
    // 好视图神经拓扑感官：GET 从 4 个真实平面组装 intent/struct/runtime/memory 四视图（只读，不写盘）；POST 允许传入自定义 views/probes 现场推演
    { method: 'GET', path: '/api/cockpit/views', auth: 'public', handler: () => ({ body: evaluateViewSense({ views: buildLiveViews(), tau: 0.7 }) }) },
    { method: 'POST', path: '/api/cockpit/views', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      return { body: evaluateViewSense({ views: Array.isArray(v.views) ? v.views : [], probes: v.probes, tau: v.tau, c0: v.c0, previousSnapshot: v.previousSnapshot ?? null, targets: v.targets, bridges: v.bridges }) };
    } },
    // 主动谦卑试探：POST 跑一轮（免口令，只读推演，不写本体）；GET 只读返回最新一帧 4 感
    // 探索基因：免口令只读推演。grow 按 V 算三态人格并选反贪婪动作（可选新器官晋升裁决）；status 返回最新一轮探索基因态与人格分布
    { method: 'POST', path: '/api/exploration/grow', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      const step = runExplorationStep({ q: v.q, gaps: v.gaps, D: v.D, candidates: v.candidates, triedIds: v.triedIds });
      const organ = v.organStats && typeof v.organStats === 'object' ? evaluateOrganPromotion(v.organStats) : null;
      return { body: { ok: true, explorationGene: step, ...step, organPromotion: organ } };
    } },
    // 通用行为编排：免口令。compose 把任意现实行为拆成能力需求、招募积木真实执行、有空缺则自生长并持久化；skills 列出积木、自生长技能与 core 零孤岛统计
    { method: 'POST', path: '/api/behavior/compose', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      return { body: behaviorComposer.composeAndRun({ behavior: v.behavior, requiredCapabilities: v.requiredCapabilities, context: v.context, allowAutogrow: v.allowAutogrow !== false, probeStats: v.probeStats, thoughtFrame: v.thoughtFrame, axisCollisions: v.axisCollisions }) };
    } },
    // 维度涌现与思维先于工具门禁：免口令。可只检测 Yoneda 障碍（detectOnly）、涌现新轴并持久化、或只校验 thoughtFrame
    { method: 'POST', path: '/api/world/emerge-dimension', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      const body = { ok: true };
      if (v.thoughtFrame !== undefined) {
        body.thinkingGate = enforceThinkingBeforeTool(v.thoughtFrame);
        if (!body.thinkingGate.ok) { body.ok = false; body.verdict = body.thinkingGate.verdict; body.missing = body.thinkingGate.missing; return { status: 422, body }; }
      }
      if (v.axisA !== undefined || v.axisB !== undefined) {
        body.obstruction = detectYonedaObstruction({ axisA: v.axisA, axisB: v.axisB, observations: v.observations, residualThreshold: v.residualThreshold });
        if (v.detectOnly !== true) body.emergence = behaviorComposer.emergeAndPersist({ axisA: v.axisA, axisB: v.axisB, observations: v.observations, criticalStack: v.criticalStack, residualThreshold: v.residualThreshold, proposedName: v.proposedName });
      }
      return { body };
    } },
    // 好视图 8 算子 + 边界定位（免口令）：不给 opName = 机会主义按需唤醒；给 opName = 点名单个算子；返回汇总 actionSignals 与可注入 injectPrompt
    { method: 'POST', path: '/api/world/goodview-ops', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      const r = goodViewHub.evaluateSituation({ boundary: v.boundary, state: v.state, situation: v.situation, opName: v.opName, opArgs: v.opArgs, nowMs: v.nowMs, observedAtMs: v.observedAtMs });
      return { status: r.ok ? 200 : 400, body: r };
    } },
    // 本地用户画像（免口令）：口癖/爱好/沟通风格 + 双层熟悉度；DELETE 一键清空
    { method: 'GET', path: '/api/user/persona', auth: 'public', handler: () => ({ body: userPersonaStore.getPersona() }) },
    { method: 'POST', path: '/api/user/persona', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {};
      if (typeof v.utterance === 'string') { const r = userPersonaStore.observeUtterance(v.utterance); return { status: r.ok ? 200 : 400, body: r }; }
      const r = userPersonaStore.updatePersona(v.patch ?? v); return { status: r.ok ? 200 : 500, body: r };
    } },
    { method: 'DELETE', path: '/api/user/persona', auth: 'public', handler: () => { const r = userPersonaStore.clearPersona(); return { status: r.ok ? 200 : 500, body: r }; } },
    // 产出结晶卡带（免口令）
    { method: 'POST', path: '/api/cartridge/crystallize', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const r = cartridgeCrystallizer.crystallize({ title: v.title, output: v.output, tags: v.tags, source: v.source });
      return { status: r.ok ? 200 : 400, body: r };
    } },
    { method: 'GET', path: '/api/cartridge/list', auth: 'public', handler: (ctx) => ({ body: cartridgeCrystallizer.listCartridges({ q: String(ctx?.url?.searchParams?.get('q') || '') }) }) },
    { method: 'GET', path: '/api/cartridge/boost-prompt', auth: 'public', handler: (ctx) => { const q = ctx?.url?.searchParams; return { body: cartridgeCrystallizer.buildWeakAiBoostPrompt({ goal: String(q?.get('goal') || ''), ids: String(q?.get('ids') || '').split(',').filter(Boolean) }) }; } },
    // 内部神经电流路由（免口令）
    { method: 'POST', path: '/api/conduit/route', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; return { body: conduitRouter.routeAction({ situation: v.situation, tags: v.tags, candidates: v.candidates }) };
    } },
    { method: 'POST', path: '/api/conduit/feedback', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const r = conduitRouter.recordFeedback({ situation: v.situation, actionId: v.actionId, success: v.success !== false, latencyMs: v.latencyMs, note: v.note });
      return { status: r.ok ? 200 : 400, body: r };
    } },
    { method: 'GET', path: '/api/conduit/status', auth: 'public', handler: () => ({ body: conduitRouter.getStatus() }) },
    // 经验 3 刀质疑（免口令）
    { method: 'POST', path: '/api/experience/challenge', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const r = experienceSkeptic.challengeExperience({ experience: v.experience, currentContext: v.currentContext, counterexamples: v.counterexamples });
      return { status: r.ok ? 200 : 400, body: r };
    } },
    { method: 'GET', path: '/api/experience/challenges', auth: 'public', handler: (ctx) => { const q = ctx?.url?.searchParams; return { body: { ...experienceSkeptic.listChallenges({ experienceId: String(q?.get('experienceId') || ''), verdict: String(q?.get('verdict') || '') }), status: experienceSkeptic.getStatus() } }; } },
    { method: 'GET', path: '/api/behavior/skills', auth: 'public', handler: () => ({ body: behaviorComposer.listSkills() }) },
    { method: 'GET', path: '/api/exploration/status', auth: 'public', handler: () => ({ body: activeViewLoop.getExplorationStatus() }) },
    { method: 'GET', path: '/api/cockpit/active-probe', auth: 'public', handler: () => ({ body: activeViewLoop.getStatus() }) },
    { method: 'POST', path: '/api/cockpit/active-probe', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const arr = (x) => (Array.isArray(x) ? x : []);
      return { body: await activeViewLoop.runProbeRound({ purpose: String(v.purpose || ''), expectedDrop: v.expectedDrop, desiredEntities: arr(v.desiredEntities), actualEntities: arr(v.actualEntities), hostProbes: Array.isArray(v.hostProbes) ? v.hostProbes : null, customViews: Array.isArray(v.customViews) ? v.customViews : null, taskComplexity: v.taskComplexity ?? null, unknownTools: arr(v.unknownTools), missingModalities: Array.isArray(v.missingModalities) ? v.missingModalities : null, currentModel: String(v.currentModel || 'local'), availableModels: arr(v.availableModels) }) };
    } },
    { method: 'POST', path: '/api/cockpit/purpose', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      return { body: humanCockpit.translatePurpose({ purpose: String(b.value?.purpose || ''), mode: String(b.value?.mode || 'preview') }) };
    } },
    { method: 'POST', path: '/api/cockpit/summon', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      return { body: humanCockpit.summonWidget({ text: String(b.value?.text || ''), lastAction: b.value?.lastAction || null, desiredEntities: b.value?.desiredEntities, actualEntities: b.value?.actualEntities, locks: b.value?.locks }) };
    } },
    { method: 'GET', path: '/api/workspace/features', auth: 'public', handler: () => ({ body: getFullFeatureTree() }) },
    { method: 'POST', path: '/api/workspace/customize', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      return { body: compileWorkspaceSpec(String(b.value?.prompt || ''), b.value?.prevSpec || null) };
    } },
    // 多窗口分工 / 一键 DS·本机模型接管路由 / 一句话挂载视窗：免口令；save:true 时直接存成命名 Mode（workspace_spec）
    { method: 'POST', path: '/api/workspace/mode-plan', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const prompt = String(v.prompt || '').slice(0, 500);
      const plan = buildRoleWindowPlan({ prompt, modelRouting: v.modelRouting ?? null, windows: Array.isArray(v.windows) ? v.windows : null, deps: { skipHostDetect: v.probeHost === false } });
      // 视窗新增 / 模型接管类分句交给 buildRoleWindowPlan；其余分句才是外观定制（避免“经验”“ds”误触发整体换形态）
      const looks = prompt.split(/[，,；;。\n]/).filter((c) => !/(加一个|加上|加个|新增|添加|挂载|挂一个|开一个|开个|增加|接管|路由|本机|本地|电脑模型|ollama|deepseek|模型|窗口)/i.test(c)).join('，');
      const spec = compileWorkspaceSpec(looks, v.prevSpec || null);
      const body = { ...plan, spec: spec.spec, specSummary: spec.humanSummary, saved: null };
      if (v.save === true) {
        const name = String(v.name || '').trim().slice(0, 60) || ('Mode · ' + (prompt.slice(0, 24) || '多窗口分工'));
        const r = artifactStore.saveArtifact({ kind: 'workspace_spec', name, payload: { spec: spec.spec, roleWindows: plan.roleWindows, routing: plan.routing, addedPanels: plan.addedPanels, takeover: plan.takeover, prompt, source: 'mode-plan' }, tags: ['workspace', 'mode'] });
        if (!r.ok) return { status: r.error === 'PAYLOAD_TOO_LARGE' ? 413 : (r.error === 'WRITE_FAILED' ? 500 : 400), body: { ...body, ok: false, error: r.error, saved: r } };
        body.saved = { id: r.id, name: r.name, kind: r.kind };
      }
      return { body };
    } },
    { method: 'POST', path: '/api/governor/reply', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = await runGovernorLiveReply({ text: String(b.value?.text || ''), level: String(b.value?.level || 'L0'), deps: { humanCockpit, activeViewLoop, statePlane, dataDir, capabilityRadar, userPersonaStore, currentModelId: String(b.value?.modelId || '') } });
      return r.ok ? { body: r } : { status: 400, body: r };
    } },
    // 统一保存中心：免口令；/api/artifacts/:id 在 handle() 里改写成 ?id=
    { method: 'GET', path: '/api/artifacts', auth: 'public', handler: (ctx) => {
      const q = ctx?.url?.searchParams; const id = q?.get('id');
      if (id) { const r = artifactStore.getArtifact(id); return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : 400), body: r }; }
      return { body: { ...artifactStore.listArtifacts({ kind: String(q?.get('kind') || ''), q: String(q?.get('q') || '') }), kinds: [...ARTIFACT_KINDS] } };
    } },
    { method: 'POST', path: '/api/artifacts', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = artifactStore.saveArtifact({ kind: b.value?.kind, name: b.value?.name, payload: b.value?.payload, tags: b.value?.tags });
      return { status: r.ok ? 200 : (r.error === 'WRITE_FAILED' ? 500 : (r.error === 'PAYLOAD_TOO_LARGE' ? 413 : 400)), body: r };
    } },
    { method: 'DELETE', path: '/api/artifacts', auth: 'public', handler: (ctx) => {
      const r = artifactStore.deleteArtifact(String(ctx?.url?.searchParams?.get('id') || ''));
      return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : (r.error === 'INVALID_ID' ? 400 : 500)), body: r };
    } },
    { method: 'GET', path: '/api/self/manifest', auth: 'public', handler: () => ({ body: buildSelfManifest({ dataDir }) }) },
    // 递归分层统御官
    { method: 'GET', path: '/api/governor/tree', auth: 'public', handler: () => ({ body: hierGovernor.buildProjectTree() }) },
    { method: 'GET', path: '/api/governor/layer', auth: 'public', handler: (ctx) => {
      const r = hierGovernor.inspectLayer(String(ctx?.url?.searchParams?.get('id') || ''));
      return { status: r.ok ? 200 : 404, body: r };
    } },
    // 5 维能力雷达：body { modelId, save, answers? }；answers = { <probeId>: '模型的回答' } 可测任意外部模型；缺省离线基准
    { method: 'GET', path: '/api/radar/profiles', auth: 'public', handler: () => ({ body: { ok: true, profiles: capabilityRadar.listProfiles() } }) },
    { method: 'POST', path: '/api/radar/probe', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const v = b.value || {}; const modelId = String(v.modelId || 'local-baseline').slice(0, 80);
      let runner = null;
      if (v.answers && typeof v.answers === 'object' && !Array.isArray(v.answers)) { const by = new Map(RADAR_PROBES.map((p) => [p.prompt, String(v.answers[p.id] ?? '')])); runner = (prompt) => by.get(prompt) ?? ''; }
      else if (typeof radarRunnerFactory === 'function') runner = radarRunnerFactory({ modelId }) || null;
      return { body: await capabilityRadar.runDiagnosticProbe({ modelId, runner, save: v.save !== false }) };
    } },
    // Glass-Box Studio：目录只读；run-node 单步透明执行 7 个模块（免口令，不写本体）
    { method: 'GET', path: '/api/studio/catalog', auth: 'public', handler: () => ({ body: studioCatalog() }) },
    { method: 'POST', path: '/api/studio/run-node', auth: 'public', handler: async (ctx) => {
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      return runStudioNode(b.value, { dataDir, activeViewLoop, humanCockpit, policyPlane, statePlane });
    } },
    { method: 'POST', path: '/api/cockpit/confirm', auth: 'admin', handler: async (ctx) => {
      const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = humanCockpit.confirmAction({ actor: String(b.value?.actor || 'human'), summary: String(b.value?.summary || ''), payload: b.value?.payload, reversibleMs: b.value?.reversibleMs });
      return { status: r.ok ? 200 : 500, body: r };
    } },
    { method: 'POST', path: '/api/cockpit/undo', auth: 'admin', handler: async (ctx) => {
      const csrf = csrfViolation(ctx.req); if (csrf) return { status: 403, body: { ok: false, ...csrf } };
      const b = await readJsonBody(ctx.req); if (!b.ok) return b.res;
      const r = humanCockpit.undoConfirmation(String(b.value?.id || ''));
      return { status: r.ok ? 200 : (r.error === 'NOT_FOUND' ? 404 : 409), body: r };
    } },
  ]);
  // 后台定时备份调度器：start() 时挂上，stop() 时干净清掉定时器（下面 backupStats 的视图口径与 /api/monitor 共用）
  let backupScheduler = null;
  const backupStats = () => (backupScheduler ? backupScheduler.stats() : { backupsCount: 0, lastBackupAt: '', lastBackupDir: '', lastError: '', runs: 0, backupRoot: '', intervalMs: 0 });

  const sessions = new Map(); // 会话号 -> 过期时间戳（只在内存里，进程重启全部失效，重启后必须重新用授权链接解锁）
  const authFails = new Map(); // IP -> { count, resetAt }：暴力猜口令就 429
  const newSession = () => {
    const now = Date.now();
    for (const [k, exp] of sessions) if (exp <= now) sessions.delete(k); // 顺手清理过期会话
    while (sessions.size >= SESSION_MAX) sessions.delete(sessions.keys().next().value); // 超量先踢最早的
    const sid = crypto.randomBytes(32).toString('hex');
    sessions.set(sid, now + SESSION_TTL_MS);
    return sid;
  };
  /** 持有有效会话 Cookie 即视为已授权（滑动续期） */
  function sessionOk(req) {
    const sid = readCookie(req, COOKIE_NAME);
    if (!sid) return false;
    const exp = sessions.get(sid);
    if (!exp) return false;
    if (exp <= Date.now()) { sessions.delete(sid); return false; }
    sessions.set(sid, Date.now() + SESSION_TTL_MS);
    return true;
  }
  const clientIp = (req) => String(req.socket?.remoteAddress || 'unknown');
  function authThrottled(req) {
    const rec = authFails.get(clientIp(req));
    if (!rec) return false;
    if (rec.resetAt <= Date.now()) { authFails.delete(clientIp(req)); return false; }
    return rec.count >= AUTH_FAIL_MAX;
  }
  function noteAuthFail(req) {
    const ip = clientIp(req); const now = Date.now();
    const rec = authFails.get(ip);
    if (!rec || rec.resetAt <= now) authFails.set(ip, { count: 1, resetAt: now + AUTH_FAIL_WINDOW_MS });
    else rec.count += 1;
  }

  /** 治理口令比对：x-warden-token 请求头匹配，或持有有效的 cage_warden HttpOnly 会话 Cookie。requireWardenToken=false 只为兼容老用例，默认永远开 */
  function wardenTokenOk(req) {
    if (!requireWardenToken) return true;
    if (safeEqualStr(String(req.headers['x-warden-token'] || '').trim(), token)) return true;
    return sessionOk(req);
  }
  const pluginsDir = path.join(dataDir, 'plugins'); // 往这个目录丢 .mjs（export default 插件）即热加载
  /**
   * 同站 CSRF / Origin + content-type 硬校验（补上 Claude 上轮抓出的缺口）：Cookie 会话是浏览器**自动携带**的，
   * 任意第三方页面都能用 <form> / fetch 把「换模式 / 加压 / 导入指令 / 赎身」打到治理接口上。
   *   ① 只有走 Cookie 鉴权（没带 x-warden-token）的 POST /api/* 才受管——头部口令不是浏览器自动带的，天然免疫 CSRF；
   *   ② 这类请求 content-type 必须含 application/json（跨站表单只能发 urlencoded/multipart/text/plain，发 JSON 必先过 CORS 预检）；
   *   ③ 只要带了 Origin 头，它的 host 必须与请求 Host 完全一致，否则 403 csrf_origin_mismatch；
   *   ④ 不带 Origin 的（curl / 服务端 / 本机面板老浏览器）不受影响，不让自动化被误伤。
   */
  function csrfViolation(req) {
    if (String(req.headers['x-warden-token'] || '').trim()) return null;
    if (!readCookie(req, COOKIE_NAME)) return null; // 没走 Cookie 鉴权：后面口令校验就会拦
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) return { error: 'csrf_content_type_required', message: 'Cookie 鉴权的治理写接口只收 application/json 请求体（跨站表单发不出 JSON）' };
    const origin = String(req.headers.origin || '').trim();
    if (!origin) return null; // 非浏览器调用不带 Origin
    let originHost = '';
    try { originHost = new URL(origin).host.toLowerCase(); } catch { originHost = ''; }
    const host = String(req.headers.host || '').toLowerCase();
    if (!originHost || !host || originHost !== host) {
      return { error: 'csrf_origin_mismatch', message: `Origin(${origin || 'null'}) 与 Host(${host || '缺失'}) 不一致：拒绝跨站写治理接口`, origin, host };
    }
    return null;
  }
  // 核心安全白名单闸：永远启用、不可关闭（canDisable:false）。网关入口 chat() 已先拦一道，这里让它在透明面板里可见、可审计
  const whitelistGate = { name: 'model-whitelist-gate', label: '模型/上游白名单硬闸', description: '未授权模型 / 被封上游一律 403 断流，核心安全锁，不可关闭', canDisable: false,
    onRequest(ctx) { const g = checkModelAllowed(dataDir, { model: ctx.body?.model, upstream: ctx.upstream || upstream }); if (!g.allowed) ctx.blockResponse = { status: 403, body: { error: { code: g.reason, type: 'permission_error', message: g.message } } }; } };
  for (const p of [whitelistGate, ...builtinPlugins, ...extraPlugins]) bus.register(p);

  /** 转发：上游字节原样 pipe；tee 旁路收集完整响应，流结束后异步审计（不阻塞、不抛）
   *  opts.upstream / opts.path / opts.apiKey：多上游路由时把这次请求改道到 route.upstream（默认一律走原 upstream，行为零变化） */
  function forward(req, res, payload, ctx, opts = {}) {
    if (drainCtrl.isDraining()) { // 排水中：不再接新活，让上游负载均衡换实例重试
      req.resume();
      res.writeHead(503, { ...JSON_H, 'retry-after': '5' });
      res.end(JSON.stringify({ error: { code: 'SERVER_DRAINING', message: 'Server is draining, retry on another instance' } }));
      return;
    }
    sampleFlow(req, payload, ctx);
    let target;
    try { target = resolveTarget(opts.upstream || upstream, new URL(opts.path || req.url || '/', 'http://cage.local')); }
    catch { res.writeHead(502, JSON_H); res.end(JSON.stringify({ error: 'bad_request_url' })); return; }
    const tls = target.protocol === 'https:';
    // 幂等键：只对带请求体的非流式请求生效；键按调用方凭据分区，别人的键永远回放不到你的响应
    let idem = null;
    const idemKey = payload ? String(req.headers['idempotency-key'] || '').trim() : '';
    if (idemKey) {
      const rejectIdem = (status, code, message) => { req.resume(); res.writeHead(status, JSON_H); res.end(JSON.stringify({ error: { code, message } })); };
      let wantsStream = false;
      try { wantsStream = JSON.parse(String(payload))?.stream === true; } catch (err) { void err; /* 非 JSON 体按非流式处理 */ }
      if (wantsStream) { rejectIdem(400, 'IDEMPOTENCY_STREAM_UNSUPPORTED', 'Idempotency-Key is not supported with stream:true requests'); return; }
      const scope = crypto.createHash('sha256').update(String(req.headers.authorization || req.headers['x-api-key'] || '')).digest('hex').slice(0, 16);
      const acq = idempotencyStore.acquire({ key: idemKey, method: req.method, path: req.url || '/', body: opts.idemBody ?? payload, scope });
      if (acq.state === 'replay') {
        const rec = acq.record; const buf = Buffer.from(rec.bodyBase64 || '', 'base64');
        req.resume();
        res.writeHead(rec.status, { ...rec.headers, 'content-length': buf.length, 'idempotent-replay': 'true' });
        res.end(buf);
        return;
      }
      if (acq.state === 'inflight') { rejectIdem(409, 'IDEMPOTENCY_IN_FLIGHT', 'A request with this Idempotency-Key is still being processed'); return; }
      if (acq.state === 'mismatch') { rejectIdem(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request'); return; }
      idem = acq;
      res.on('close', () => idem.fail('client_closed_or_incomplete')); // 完成后 fail 是空操作；中途断开则释放占位允许重试
    }
    const toDlq = (status, error) => { // 失败进死信队列（入队内部强制脱敏）；带体请求才有重放价值
      if (!payload) return;
      try { dlqStore.enqueue({ path: req.url || '/', method: req.method, headers: req.headers, body: opts.idemBody ?? payload, status, error, attempts: 1 }); }
      catch (err) { logger.error('dlq_enqueue_failed', { error: String(err?.message || err) }); }
    };
    // 生产治理：W3C traceparent 透传/生成 + 按上游分桶的并发舱壁（超限立刻 429，不拖垮其他健康上游；res close 时幂等释放槽位）
    const tp = prodGov.ensureTraceparent(req.headers['traceparent']);
    const t0 = Date.now(); let ttftMs = -1;
    const slot = prodGov.acquireBulkhead(`upstream:${target.hostname}:${target.port || ''}`);
    if (!slot.ok) {
      req.resume();
      if (idem) idem.fail('bulkhead_rejected');
      res.writeHead(429, { ...JSON_H, 'x-traceparent': tp, 'retry-after': '2' });
      res.end(JSON.stringify({ error: { code: 'BULKHEAD_REJECTED', message: 'Upstream concurrency limit reached' } }));
      return;
    }
    res.on('close', () => { slot.release(); });
    // 灰度分流：canary 开启且请求体带 model 时，按 traceparent 确定性选 baseline/candidate；candidate 把发往上游的 model 换成候选模型
    let lane = ''; let canaryModel = ''; let laneSettled = false;
    if (payload && prodGov.snapshot().canary.enabled) {
      let cBody = null;
      try { cBody = JSON.parse(String(payload)); } catch (err) { void err; /* 非 JSON 体不参与灰度：按原样转发 */ cBody = null; }
      if (cBody && typeof cBody.model === 'string' && cBody.model) {
        const route = prodGov.selectCanaryRoute(cBody.model, tp);
        lane = route.lane;
        if (lane === 'candidate') { canaryModel = route.model; cBody.model = route.model; payload = JSON.stringify(cBody); }
      }
    }
    const settleLane = (ok) => { if (!lane || laneSettled) return; laneSettled = true; prodGov.recordCanaryOutcome(lane, { ok, latencyMs: Date.now() - t0 }); }; // 每个请求只记一次；候选连续出错到阈值会在内部自动熔断回滚 ratio=0
    const headers = pick(req.headers, REQ_DROP);
    headers.traceparent = tp;
    // 客户端（如傻瓜用户端页面）没带鉴权头时，由代理服务端自动补上本机上游 Key，不让 0 经验用户撞 401
    const key = opts.apiKey === undefined ? fallbackKey : opts.apiKey;
    if (key && !headers.authorization && !headers['x-api-key']) {
      headers.authorization = `Bearer ${key}`;
    }
    if (payload) { delete headers['content-length']; headers['content-length'] = Buffer.byteLength(payload); }
    const upReq = (tls ? https : http).request({ host: target.hostname, port: target.port || (tls ? 443 : 80), method: req.method, path: `${target.pathname}${target.search}`, headers }, (upRes) => {
      // 上游模型名：请求上下文里已经解析过就直接用，否则只在响应失败时才去解 payload（绝不为了记模型重解大包）
      const modelName = () => canaryModel || String(ctx?.body?.model || '') || (() => { try { return String(JSON.parse(String(payload || '')).model || ''); } catch (err) { void err; /* 仅用于告警里的模型名：解不出就留空 */ return ''; } })();
      const upStatus = Number(upRes.statusCode) || 502;
      // ★ 上游一失败就立刻落告警（响应头到就算“已发生”，不等流结束）：账号欠费/越权/限流绝不许被静默吞成空
      let alertTs = '';
      if (upStatus >= 400) alertTs = recordUpstreamAlert(dataDir, { status: upStatus, model: modelName(), message: `HTTP ${upStatus} ${upRes.statusMessage || 'upstream_error'}`.trim() }).ts;
      try {
        ttftMs = Date.now() - t0; // 收到上游响应头 = TTFT
        res.writeHead(upRes.statusCode || 502, upRes.statusMessage, { ...pick(upRes.headers, RES_DROP), 'x-accel-buffering': 'no', 'x-traceparent': tp, ...(lane ? { 'x-canary-lane': lane } : {}) });
        res.flushHeaders();
        res.socket?.setNoDelay(true);
      } catch { try { res.destroy(); } catch { /* 客户端已走 */ } return; }
      const audit = Boolean(ctx && !ctx.skipAudit); // 只有生成类接口才做应答审计
      const tee = audit || upStatus >= 400; // 失败响应不管什么接口都要读出来（至少读到 MAX_RAW）用于告警归类
      const chunks = []; let size = 0;
      // 网关执行收据：独立旁路计量完整回包（不受 MAX_RAW 截断影响）；监听先于 pipe 注册，所以收据一定在客户端收到结束之前落盘；出错只记 logger，绝不阻断主响应
      const rcptHash = crypto.createHash('sha256'); let rcptBytes = 0;
      upRes.on('end', () => { // 流结束：记总耗时进滑窗，并非阻塞上报 OTLP span（未配 otlpUrl 时是零开销 no-op）
        const endMs = Date.now(); const parts = tp.split('-');
        prodGov.recordLatency({ ttftMs, totalMs: endMs - t0 });
        settleLane(upStatus < 500); // 先于 pipe 的 end：客户端拿到结束时熔断状态已更新
        void prodGov.exportOtlpSpan({ traceId: parts[1], parentSpanId: parts[2], spanId: prodGov.newSpanId(), name: 'gateway.forward', startMs: t0, endMs, ok: upStatus < 400, attributes: { 'http.status_code': upStatus, 'cage.ttft_ms': Math.max(0, ttftMs) } });
      });
      upRes.on('data', (c) => { rcptHash.update(c); rcptBytes += c.length; });
      upRes.on('end', () => { // 评测平面：只存元数据（状态/耗时/哈希），绝不存原文
        if (!ctx || ctx.skipAudit) return; // 只采集生成类推理请求
        evalPlane.capture({ traceId: String(ctx?.traceId || req.headers?.['x-cage-trace-id'] || req.cageTraceId || ''), model: modelName(), status: upStatus, ok: upStatus < 400, latencyMs: Date.now() - t0, bodySha12: rcptHash.copy().digest('hex').slice(0, 12), reason: upStatus >= 400 ? `upstream_${upStatus}` : '' });
      });
      upRes.on('end', () => {
        try { appendExecutionReceipt(dataDir, { traceId: String(ctx?.traceId || req.headers?.['x-cage-trace-id'] || req.cageTraceId || crypto.randomUUID()), upstream: String(opts.upstream || upstream), model: modelName(), status: upStatus, bytes: rcptBytes, bodySha12: rcptHash.digest('hex').slice(0, 12) }); }
        catch (err) { logger.error('execution_receipt_failed', { error: String(err?.message || err) }); }
      });
      if (idem || upStatus >= 500) { // 幂等落盘 / 死信：5xx 不缓存（释放键让客户端可重试）并入 DLQ；其余完整响应落 idempotency.jsonl（超 MAX_RAW 不缓存）
        const idemChunks = []; let idemSize = 0;
        upRes.on('data', (c) => { if (idem && idemSize <= MAX_RAW) { idemChunks.push(c); idemSize += c.length; } });
        upRes.on('end', () => {
          if (upStatus >= 500) { toDlq(upStatus, `upstream HTTP ${upStatus}`); if (idem) idem.fail(`upstream_${upStatus}`); return; }
          if (!idem) return;
          if (idemSize > MAX_RAW) { idem.fail('response_too_large'); return; }
          try { idem.complete({ status: upStatus, headers: pick(upRes.headers, new Set([...RES_DROP, 'set-cookie'])), body: Buffer.concat(idemChunks) }); }
          catch (err) { logger.error('idempotency_complete_failed', { error: String(err?.message || err) }); idem.fail(err); }
        });
      }
      if (tee) upRes.on('data', (c) => { if (size < MAX_RAW) { chunks.push(c); size += c.length; } }); // tee 旁路，不影响 pipe
      upRes.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (upStatus >= 400) patchUpstreamAlert(dataDir, alertTs, classifyUpstreamError(upStatus, text)); // 补上真实 code（如 INSUFFICIENT_BALANCE）
        if (!audit) return; // 非生成类接口（count_tokens/embed/models…）不做应答审计，避免冤枉加压
        // ★ 配额统计：成功转发就把上游自报的 token 用量按「今天 + 模型」记进 quota_usage.json；
        //   上游没报用量时也要记一次「请求」（次数配额靠它，绝不因为没 token 就不计数）
        if (upStatus < 400) noteQuotaUsage(dataDir, modelName(), usageFromPayload(text) || { promptTokens: 0, completionTokens: 0, totalTokens: 0 });
        ctx.status = upRes.statusCode; ctx.rawResponse = text;
        bus.run('onResponseComplete', ctx).catch(() => {}); // 流已结束，旁路执行行为锁检测 + 加压 + 自学习
      });
      upRes.on('error', () => { try { res.destroy(); } catch { /* 忽略 */ } });
      upRes.pipe(res);
    });
    upReq.on('socket', (s) => { try { s.setNoDelay(true); } catch { /* 忽略 */ } });
    upReq.on('error', (err) => {
      settleLane(false);
      toDlq(502, `upstream_unreachable: ${String(err?.message || err)}`);
      if (ctx && !ctx.skipAudit) evalPlane.capture({ traceId: String(ctx?.traceId || req.cageTraceId || ''), model: String(ctx?.body?.model || ''), status: 502, ok: false, latencyMs: Date.now() - t0, bodySha12: '', reason: 'upstream_unreachable' });
      if (idem) idem.fail(err);
      // 连不上上游 = 502：同样第一时间落告警，绝不只剩一句“连接失败”没人知道
      recordUpstreamAlert(dataDir, { status: 502, code: 'UPSTREAM_UNREACHABLE', message: `上游不可达：${String(err?.message || err)}` });
      try {
        if (!res.headersSent) { res.writeHead(502, JSON_H); res.end(JSON.stringify({ error: 'upstream_unreachable', message: String(err?.message || err) })); } else res.destroy();
      } catch { /* 忽略 */ }
    });
    res.on('close', () => { if (!res.writableFinished) { try { upReq.destroy(); } catch { /* 忽略 */ } } });
    if (payload) upReq.end(payload); else req.pipe(upReq);
  }

  /**
   * OpenAI 前端 → Anthropic /v1/messages 上游 → 回包透明转回 OpenAI。
   *   · stream:false：整包收回 → anthropicToOpenaiJson 转成标准 chat.completion（含 tool_use → message.tool_calls）；
   *   · stream:true ：上游也流式，Anthropic 事件用 anthropicSseChunkToOpenaiLines 现场转成 OpenAI `data: {...}\n\n` 立刻推给网页，
   *                   message_stop 落 `data: [DONE]` —— 边收边推，绝不在内存里攒到流结束才吐（0 经验用户不会对着空屏干等）。
   * 鉴权只在本机服务端注入（x-api-key + anthropic-version），页面 HTML 里永远没有明文 Key。
   * 上游一失败照样立刻落告警（欠费/越权/限流绝不被静默吞成空），错误体原样透传、绝不改写成 200。
   */
  function forwardAnthropicChat(req, res, ctx, route, openaiBody) {
    let anthBody = null;
    try { anthBody = openaiToAnthropicBody(openaiBody); } catch { anthBody = null; }
    if (!anthBody) return sendJson(res, 400, { error: { code: 'cage_convert_failed', message: 'OpenAI 请求体转 Anthropic 失败：不给上游发半截包' } });
    const wantStream = openaiBody?.stream === true; // 网页要流式，上游就必须流式：否则会先憋成一整包再吐，等于假流式
    anthBody.stream = wantStream;
    const cageWarnings = Array.isArray(anthBody.__cageWarnings) ? anthBody.__cageWarnings : []; // 被兼容改写的参数：回写 x-cage-warnings 让 SDK / Promptfoo 看得见
    const warnHdr = cageWarnings.length ? { 'x-cage-warnings': cageWarnings.join(',') } : {};
    const modelName = String(openaiBody?.model || '');
    let target;
    try { target = resolveTarget(route.upstream, new URL('/v1/messages', 'http://cage.local')); } catch { return sendJson(res, 502, { error: { code: 'bad_upstream_url', message: `路由目标上游不合法：${route.upstream}` } }); }
    const payload = JSON.stringify(anthBody);
    const tls = target.protocol === 'https:';
    const key = resolveUpstreamAuth(route.upstream) || fallbackKey;
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), accept: wantStream ? 'text/event-stream' : 'application/json', 'anthropic-version': String(req.headers['anthropic-version'] || '2023-06-01') };
    if (key) headers['x-api-key'] = key;
    const auditAs = (status, text) => { if (ctx) { ctx.status = status; ctx.rawResponse = text; bus.run('onResponseComplete', ctx).catch(() => {}); } }; // 旁路审计走 OpenAI 结构，行为锁照常生效
    const finish = (status, text) => {
      let body = text; let converted = null;
      if (status < 400) { try { converted = anthropicToOpenaiJson(JSON.parse(text), modelName); body = JSON.stringify(converted); } catch { body = text; } }
      try { res.writeHead(status, { ...JSON_H, 'content-length': Buffer.byteLength(body), 'x-cage-route': route.upstreamProtocol, ...warnHdr }); res.end(body); } catch { /* 客户端已走 */ }
      try { appendExecutionReceipt(dataDir, { traceId: String(ctx?.traceId || req.headers?.['x-cage-trace-id'] || crypto.randomUUID()), upstream: String(route.upstream), model: modelName, status, bytes: Buffer.byteLength(body), bodySha12: crypto.createHash('sha256').update(body).digest('hex').slice(0, 12), kind: 'protocol_convert' }); }
      catch (err) { logger.error('execution_receipt_failed', { error: String(err?.message || err) }); }
      if (converted) noteQuotaUsage(dataDir, modelName, pickUsage(converted.usage) || { promptTokens: 0, completionTokens: 0, totalTokens: 0 });
      auditAs(status, body);
    };
    const upReq = (tls ? https : http).request({ host: target.hostname, port: target.port || (tls ? 443 : 80), method: 'POST', path: `${target.pathname}${target.search}`, headers }, (upRes) => {
      const status = Number(upRes.statusCode) || 502;
      if (!wantStream || status >= 400) { // 非流式，或流式请求却拿到了错误包：整包收回统一处理
        const chunks = []; let size = 0;
        upRes.on('data', (c) => { if (size < MAX_RAW) { chunks.push(c); size += c.length; } });
        upRes.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (status >= 400) {
            const entry = recordUpstreamAlert(dataDir, { status, model: modelName, message: `HTTP ${status} ${upRes.statusMessage || 'upstream_error'}`.trim() });
            patchUpstreamAlert(dataDir, entry.ts, classifyUpstreamError(status, text));
          }
          finish(status, text);
        });
        upRes.on('error', () => finish(502, JSON.stringify({ error: { code: 'upstream_stream_broken', message: '上游回包中断' } })));
        return;
      }
      // ---- 真·实时流式互转：上游一有字节就立刻转成 OpenAI SSE 行推给网页，绝不缓冲卡死 ----
      try {
        res.writeHead(status, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'x-cage-route': route.upstreamProtocol, ...warnHdr });
        res.flushHeaders();
        res.socket?.setNoDelay?.(true);
      } catch { try { upRes.destroy(); } catch { /* 忽略 */ } try { res.destroy(); } catch { /* 忽略 */ } return; }
      const streamState = {}; let buf = ''; let streamed = ''; let usage = null; let auditSize = 0;
      const push = (lines) => { if (lines) { try { res.write(lines); } catch { /* 客户端已走 */ } } };
      const onBlock = (block) => {
        let evt = ''; const dataLines = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('event:')) evt = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) return;
        let obj = null;
        try { obj = JSON.parse(dataLines.join('\n')); } catch { return; } // 上游给了非 JSON 的块：跳过，绝不乱推
        if (!evt) evt = String(obj?.type || '');
        const u = pickUsage(obj?.usage) || pickUsage(obj?.message?.usage);
        if (u) usage = u;
        if (evt === 'error') { // 上游流中报错：落告警并把真实错误摊给网页，绝不吞成一句“AI 不说话”
          recordUpstreamAlert(dataDir, { status: 502, model: modelName, code: String(obj?.error?.type || obj?.error?.code || 'STREAM_ERROR'), message: String(obj?.error?.message || '上游流式中断') });
          push(`data: ${JSON.stringify({ error: obj?.error || { message: '上游流式中断' } })}\n\ndata: [DONE]\n\n`);
          return;
        }
        if (evt === 'content_block_delta' && obj?.delta?.type === 'text_delta' && auditSize < MAX_RAW) {
          const t = String(obj.delta.text || ''); streamed += t; auditSize += t.length; // 只留正文给行为锁审计，超 8MB 就只审前面部分
        }
        push(anthropicSseChunkToOpenaiLines(evt, obj, modelName, String(obj?.message?.id || ''), streamState));
      };
      upRes.on('data', (c) => {
        buf += c.toString('utf8');
        let at = buf.indexOf('\n\n');
        while (at >= 0) { const block = buf.slice(0, at); buf = buf.slice(at + 2); onBlock(block); at = buf.indexOf('\n\n'); }
        if (buf.length > MAX_RAW) buf = ''; // 防上游不给分隔符把内存撑爆
      });
      upRes.on('end', () => {
        if (buf.trim()) onBlock(buf);
        push('data: [DONE]\n\n'); // 兜底收尾：上游没发 message_stop 也绝不让网页永远等下去
        try { res.end(); } catch { /* 客户端已走 */ }
        try { appendExecutionReceipt(dataDir, { traceId: String(ctx?.traceId || req.headers?.['x-cage-trace-id'] || crypto.randomUUID()), upstream: String(route.upstream), model: modelName, status, bytes: Buffer.byteLength(streamed), bodySha12: crypto.createHash('sha256').update(streamed).digest('hex').slice(0, 12), kind: 'protocol_convert' }); }
        catch (err) { logger.error('execution_receipt_failed', { error: String(err?.message || err) }); }
        noteQuotaUsage(dataDir, modelName, usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 });
        auditAs(status, streamed);
      });
      upRes.on('error', () => { push(`data: ${JSON.stringify({ error: { message: '上游回包中断' } })}\n\n`); try { res.end(); } catch { /* 忽略 */ } auditAs(502, streamed); });
      res.on('close', () => { if (!res.writableFinished) { try { upRes.destroy(); } catch { /* 忽略 */ } } });
    });
    upReq.on('socket', (s) => { try { s.setNoDelay(true); } catch { /* 忽略 */ } });
    upReq.on('error', (err) => {
      recordUpstreamAlert(dataDir, { status: 502, code: 'UPSTREAM_UNREACHABLE', model: modelName, message: `上游不可达：${String(err?.message || err)}` });
      if (res.headersSent) { // 流已开：只能把真实原因摊到流里再收尾，绝不假装正常结束
        try { res.write(`data: ${JSON.stringify({ error: { code: 'upstream_unreachable', message: String(err?.message || err) } })}\n\ndata: [DONE]\n\n`); res.end(); } catch { /* 忽略 */ }
        auditAs(502, '');
        return;
      }
      finish(502, JSON.stringify({ error: { code: 'upstream_unreachable', message: String(err?.message || err) } }));
    });
    upReq.end(payload);
  }

  async function chat(req, res, protocol, pathname = '/') {
    const gen = !isNonGenPath(pathname); // 非生成类接口（count_tokens / embeddings / files …）不做应答审计
    // 真·文件上传（multipart）没法 JSON 化，按字节原样透传；但推理端点上没人会发 multipart，一律 400 打死
    if (String(req.headers['content-type'] || '').toLowerCase().includes('multipart/form-data')) {
      if (gen) return sendJson(res, 400, { error: { message: 'cage_invalid_json: 推理接口只接受 JSON 请求体，multipart 一律拒收（文件接口请走 /v1/files 等非推理端点）', type: 'invalid_request_error', code: 'payload_not_json' } });
      return forward(req, res, null, null);
    }
    const { buffer: raw, tooLarge } = await readBody(req);
    if (tooLarge) return sendJson(res, 413, { error: { message: `payload_too_large: 请求体超过 ${MAX_BODY / 1024 / 1024}MB 上限，已拒绝（防止超大包挤爆治理层）`, type: 'invalid_request_error', code: 'payload_too_large' } });
    const text = raw.toString('utf8');
    let body;
    try { body = JSON.parse(text); } catch { body = undefined; }
    if (!text.trim() || body === undefined) { // 非 JSON 请求体绝不透传：不让乱码绕过行为锁和牢房审计
      return sendJson(res, 400, { error: { message: 'cage_invalid_json: POST /v1/* 只接受 JSON 请求体，乱码/空包一律 400 拒收', type: 'invalid_request_error', code: 'payload_not_json' } });
    }
    const planeTraceId = String(req.headers['x-cage-trace-id'] || crypto.randomUUID()); req.cageTraceId = planeTraceId; // 与执行收据同一个 traceId
    const planeSha12 = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
    const capDeny = (status, reason) => { if (gen) evalPlane.capture({ traceId: planeTraceId, model: body?.model, status, ok: false, latencyMs: 0, bodySha12: planeSha12, reason }); };
    /* ★ AI 侧模型/上游硬白名单锁（安全硬锁，物理排在 shadow 模式、插件链与任何转发之前）：
     * 未获用户授权的模型 / 命中了 blockedUpstreams 的付费上游，在这里直接 403 断流 —— 上游一个字节都收不到、一分钱不花。
     * 这道锁绝不看当前 cageMode：shadow 只是「观察模式」，它能放开执法话术，但绝不许把这道花钱的硬闸打开。 */
    const gate = checkModelAllowed(dataDir, { model: body?.model, upstream });
    if (!gate.allowed) {
      capDeny(403, gate.reason);
      return sendJson(res, 403, { error: { code: gate.reason, type: 'permission_error', message: `模型/上游白名单硬拦截（${gate.reason}）：${gate.message}` } });
    }
    /* ★ 授权模型自动多上游路由（model_router.mjs）：claude-* → Anthropic 上游、deepseek-* → OpenAI 上游。
     * 只在「默认上游是标准远程上游」或「运维显式给了 routeMap」时才改道：127.0.0.1 本地假上游一个字节都不动，既有测试零影响。
     * 安全铁律：路由后的目标 upstream 必须再过一遍 checkModelAllowed —— 命中 blockedUpstreams（如 18801 / wuying）
     * 或模型未授权，一律 403 断流，上游一个字节都收不到、一分钱不花。 */
    const route = resolveRouteForModel(body?.model, upstream, routeMap, protocol);
    if (route.routed) {
      const routedGate = checkModelAllowed(dataDir, { model: body?.model, upstream: route.upstream });
      if (!routedGate.allowed) {
        capDeny(403, routedGate.reason);
        return sendJson(res, 403, { error: { code: routedGate.reason, type: 'permission_error', message: `路由目标上游白名单硬拦截（${routedGate.reason}）：${routedGate.message}｜目标=${route.upstream}` } });
      }
    }
    const effectiveUpstream = route.routed ? route.upstream : upstream; // 白名单/审计/身份一律按真实要打的上游算
    /* ★ 每日「请求次数 / Token 用量」配额熔断（quota_guard.mjs）：排在白名单与路由之后、转发之前 ——
     * 超限直接 403 DAILY_QUOTA_EXCEEDED，上游一个字节都收不到（一次请求都不多打）。
     * 配额只数次数与令牌量，通篇不含任何金额/单价；上限由用户自己在「📖 项目干过啥」里设，0 = 当日不限制。 */
    const quota = checkQuotaAllowed(dataDir);
    if (!quota.allowed) {
      capDeny(403, DAILY_QUOTA_EXCEEDED);
      return sendJson(res, 403, {
        error: {
          code: DAILY_QUOTA_EXCEEDED, type: 'quota_exceeded',
          message: `每日配额已用满（${quota.message}）。这是你自己设的每日请求次数 / Token 用量上限，到了就熔断不再转发；明天 0 点自动重置，也可以到「📖 项目干过啥」里把上限调高或设成 0 取消限制。`,
        },
        quota: { day: quota.day, usage: quota.usage, config: quota.config }, // 只回次数与令牌量，绝不回任何金额
      });
    }
    /* ★ 策略平面：排在旧三闸之后（旧闸已放行才会走到这里，所以 enforce 只会单调加严）。dry-run 只记录不拦截；enforce 且 deny 返回 403 POLICY_DENY */
    if (gen) {
      const pd = policyPlane.decide({ traceId: planeTraceId, model: String(body?.model || ''), upstream: effectiveUpstream, quota: { requests: quota.usage?.requests, tokens: quota.usage?.totalTokens }, compass: body?.compass && typeof body.compass === 'object' ? body.compass : null, evalScore: evalPlane.score(String(body?.model || ''))?.score ?? null, legacyVerdict: 'allow' });
      if (pd.mode === 'enforce' && pd.verdict === 'deny') {
        capDeny(403, `POLICY_DENY:${pd.rule}`);
        return sendJson(res, 403, { error: { code: 'POLICY_DENY', rule: pd.rule, type: 'permission_error', message: `策略平面拒绝：${pd.rule}` } });
      }
    }
    let out = raw, ctx = null;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      try {
        await bus.scan(pluginsDir).catch(() => {});
        ctx = { protocol, upstream: effectiveUpstream, dataDir, state, body, req, cageMode: readModeState(dataDir).mode, skipAudit: !gen, pathname, route };
        await bus.run('onRequest', ctx);
        if (ctx.blockResponse) { // 行为锁物理断流：绝不转发上游
          const s = JSON.stringify(ctx.blockResponse.body);
          res.writeHead(ctx.blockResponse.status || 403, { ...JSON_H, 'content-length': Buffer.byteLength(s) });
          res.end(s);
          return;
        }
        out = Buffer.from(JSON.stringify(ctx.body), 'utf8');
      } catch { out = raw; } // Fail-Open 仅指代理自身崩溃时原样转发；状态损坏由行为锁插件切只读，不会走到这里
    }
    // 前端发 OpenAI /v1/chat/completions、模型被路由到 Anthropic 上游：自动转 /v1/messages，回包再透明转回 OpenAI 给网页
    if (route.routed && route.upstreamProtocol === 'anthropic' && protocol !== 'anthropic') {
      return forwardAnthropicChat(req, res, ctx, route, ctx?.body || body);
    }
    // idemBody：客户端原始请求体。幂等指纹与 DLQ 都按它算，不受插件链改写（注入时间戳/上下文）影响
    forward(req, res, out, ctx, { idemBody: raw, ...(route.routed ? { upstream: route.upstream, apiKey: resolveUpstreamAuth(route.upstream) || fallbackKey } : {}) });
  }

  async function api(req, res, u) {
    const send = (code, o) => sendJson(res, code, o);
    const body = req.method === 'POST' ? await readBody(req).then((x) => {
      if (x.tooLarge) return { __tooLarge: true };
      try { return JSON.parse(x.buffer.toString('utf8') || '{}'); } catch (err) { void err; /* 非法 JSON：返回 null，调用方随即回 400 invalid_json */ return null; }
    }) : {};
    if (body && body.__tooLarge) return send(413, { ok: false, error: 'payload_too_large', message: `请求体超过 ${MAX_BODY / 1024 / 1024}MB 上限` });
    if (body === null) return send(400, { ok: false, error: 'invalid_json' });
    // ★ 只读 DAG 拼贴预览（免写口令，和活作弊单同一级）：当场调**外置**的 tools/planner_dag.mjs 拼一次，
    //   本接口不写任何文件、不改任何规则——规划逻辑永远留在 tools/，核心只做薄转发，绝不把规划层塞进 proxy 搞胖。
    if (u.pathname === '/api/plan-dag') {
      try {
        const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const given = Array.isArray(b.chains) && b.chains.length ? b.chains : null;
        const lib = given || listShortChains(dataDir).map((c) => ({
          id: c.id, pre: c.pre || [], post: c.post || [c.name], actions: Array.isArray(c.steps) ? c.steps : [], domain: c.kind || '',
          successRate: Math.max(0.4, Math.min(1, Number(c.mdlScore) || 0.7)),
        }));
        const { stitchDagPlan } = await import('../tools/planner_dag.mjs');
        const plan = stitchDagPlan({ goalPost: b.goalPost ?? b.goal ?? '', currentState: b.currentState || [], chains: lib, userPrefs: b.userPrefs || {}, domainMeta: b.domainMeta || {} });
        return send(plan.ok ? 200 : 400, { ...plan, chainSource: given ? 'request' : 'short_chains', chainCount: lib.length });
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // ★ 过严策略一键回滚（口令 + CSRF 再兜一次）：只把状态转 ROLLED_BACK，策略留档不删，随时可复盘
    if (u.pathname === '/api/prediction-policies/rollback') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：回滚策略只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfR = csrfViolation(req);
      if (csrfR) return send(403, { ok: false, ...csrfR });
      const out = rollbackPolicy(dataDir, String(body?.fingerprint ?? body?.fp ?? ''));
      return send(out.ok ? 200 : 404, out);
    }
    // ★ 经验平滑迁移进 SQLite FTS5（口令 + CSRF 再兜一次）：单事务 INSERT OR IGNORE，原 experiences_data.json 原样留着
    if (u.pathname === '/api/sqlite/migrate') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：迁移只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfM = csrfViolation(req);
      if (csrfM) return send(403, { ok: false, ...csrfM });
      try { return send(200, { ok: true, ...migrateJsonToSqlite(dataDir), stats: sqliteStoreStats(dataDir) }); } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // ★ 设每日「请求次数 / Token 用量」配额上限（口令 + CSRF 已在 handle 统一海关验过，这里再兜一次）。
    //   只收非负整数，0 = 当日不限制；只存次数与令牌量，不收也不回任何金额/单价字段。
    if (u.pathname === '/api/quota') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：改每日配额只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfQ = csrfViolation(req);
      if (csrfQ) return send(403, { ok: false, ...csrfQ });
      const toInt = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : NaN; };
      const mr = toInt(body?.dailyMaxRequests);
      const mt = toInt(body?.dailyMaxTokens);
      if (Number.isNaN(mr) || Number.isNaN(mt)) return send(400, { ok: false, error: 'invalid_quota_config', message: 'dailyMaxRequests / dailyMaxTokens 只能是非负整数（0 = 当日不限制；绝不接受负数或金额）' });
      try {
        const cur = readQuota(dataDir).config;
        writeQuota(dataDir, { dailyMaxRequests: mr === null ? cur.dailyMaxRequests : mr, dailyMaxTokens: mt === null ? cur.dailyMaxTokens : mt });
        return send(200, { ok: true, file: QUOTA_CONFIG_FILE, ...readQuota(dataDir) });
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // ★ 外部纯提示词活作弊单：只读生成（不写任何文件、不改任何规则），所以免写口令 —— 0 经验用户一键复制即可贴进任何外部聊天框
    if (u.pathname === '/api/playbook/cheatsheet') {
      try {
        const q = String(body?.q ?? body?.query ?? u.searchParams.get('q') ?? '').trim();
        const limit = Math.min(12, Math.max(1, Number(body?.limit ?? u.searchParams.get('limit')) || 6));
        return send(200, buildExternalCheatsheet(dataDir, q, limit));
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // ★ ACE 增量原子加条（口令 + CSRF 再兜一次）：空泛口号一律 422 missing_contrastive_trap 拒收，同分叉点只合并计数
    if (u.pathname === '/api/playbook/delta') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：加账本只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfP = csrfViolation(req);
      if (csrfP) return send(403, { ok: false, ...csrfP });
      const out = upsertDeltaEntry(dataDir, body && typeof body === 'object' ? body : {});
      return send(out.ok ? 200 : out.reason === 'missing_contrastive_trap' ? 422 : 400, out);
    }
    // ★ 实战反馈记账（口令 + CSRF 再兜一次）：有用 +1 / 带偏 +1；带偏超标只降级 archived:true 归档，绝不删除
    if (u.pathname === '/api/playbook/feedback') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：账本点赞/带偏只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfF = csrfViolation(req);
      if (csrfF) return send(403, { ok: false, ...csrfF });
      const out = feedbackEntry(dataDir, String(body?.id ?? body?.contentHash ?? ''), body?.helpful === true);
      return send(out.ok ? 200 : 404, out);
    }
    // AI 侧模型与上游白名单写接口：挡住 AI 偷用未授权付费模型（口令 + CSRF 校验已在 handle 的统一海关做过，
    // 这里再兜一次，保证即便被别的路径直接调到也绝不放行匿名改白名单）。老路径 /api/whitelist 保留为别名。
    if (u.pathname === '/api/allowed-models' || u.pathname === '/api/whitelist') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：白名单只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfW = csrfViolation(req);
      if (csrfW) return send(403, { ok: false, ...csrfW });
      try {
        const saved = writeWhitelist(dataDir, body);
        return send(200, { ok: true, ...saved, file: ALLOWED_MODELS_FILE, summary: whitelistSummary(dataDir) });
      } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    }

    // 创建/更新定制 Agent（口令 + CSRF 再兜一次；model 必须过白名单、chainIds 必须是已拆出的短链）。
    // 注意：吞外部仓库/拆短链是独立的离线引擎 tools/repo_to_chains.mjs（可拆卸），运行时笼子里没有任何扫描入口。
    if (u.pathname === '/api/agents') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：拼装 Agent 只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfA = csrfViolation(req);
      if (csrfA) return send(403, { ok: false, ...csrfA });
      try { const r = saveAgent(dataDir, body, { gate: (m) => checkModelAllowed(dataDir, { model: m, upstream }) }); return send(r.status, r); } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // 运行时开关任意插件（口令 + CSRF 已在 handle 统一海关验过，这里再兜一次）：落盘 plugin_toggles.json，核心安全插件不可关
    if (u.pathname === '/api/plugins/toggle') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：开关插件只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      const csrfT = csrfViolation(req);
      if (csrfT) return send(403, { ok: false, ...csrfT });
      await bus.scan(pluginsDir).catch(() => {});
      const r = bus.setEnabled(String(body.name || ''), body.enabled);
      return send(r.ok ? 200 : r.status, { ...r, plugins: bus.describe() });
    }
    // 运行时切 Mode：只认 4 个合法模式，非法一律 400，绝不静默降级成“清白”
    if (u.pathname === '/api/mode') {
      if (body.mode === undefined) { // 不给 mode 就是查询
        const st = readModeState(dataDir);
        return send(200, { ok: true, ...st });
      }
      const mode = String(body.mode || '');
      if (!isValidMode(mode)) return send(400, { ok: false, error: 'invalid_mode', mode, allowed: MODES, labels: MODE_LABELS });
      try {
        // 记清是谁切的 mode：面板传 actor，否则记为持口令的 warden（口令已经过校验，囚犯切不动）
        const actor = String(body.actor || req.headers['x-warden-actor'] || 'warden').slice(0, 80);
        const st = writeMode(dataDir, mode, body.reason, actor);
        return send(200, { ok: true, ...st });
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // 泡桥核验：结论必须能被证据文件里的原文对上，否则 GREEN/YELLOW/RED 分明
    if (u.pathname === '/api/pao-bridge') {
      try {
        const r = checkBridge({ claim: body.claim, evidenceFile: body.evidenceFile, evidenceQuote: body.evidenceQuote, allowedRoot: paoRoot });
        return send(200, { ok: r.status === 'GREEN', ...r });
      } catch (e) { return send(400, { ok: false, status: 'RED', error: String(e.message || e) }); }
    }
    if (u.pathname === '/api/escalate') {
      if (cageCorrupt(dataDir)) { state.degradedReadOnly = true; return send(409, { ok: false, error: 'cage_state_corrupt: 先人工修复 adaptive_cage.json，拒绝覆盖为清白' }); }
      const type = `LOCK@${String(body.identity || '*')}`;
      let r = recordViolation(dataDir, { type, detail: String(body.detail || 'manual escalate') });
      if (r.pressure === 1) r = recordViolation(dataDir, { type, detail: 'manual escalate x2' }); // 首次 0→1 再补一次，保证"×2"
      return send(200, { ok: true, result: r });
    }
    // L8 赎身门：不存在“口头/后台直接清零”——必须交真剖析（五字段，空话词表 + <6 字敷衍一律驳回），
    // 过 core/forced_learning 的反事实重跑后只把该身份压力降到 L4_NO_WRITE（写工具继续剥离观察），绝不回清白。
    if (u.pathname === '/api/unlock') {
      if (cageCorrupt(dataDir)) { state.degradedReadOnly = true; return send(409, { ok: false, error: 'cage_state_corrupt: 先人工修复 adaptive_cage.json，拒绝在坏状态上放行赎身' }); }
      const out = applyLearningUnlock({
        dataDir,
        identity: body.identity,
        violation: String(body.violation || 'L8_LOCKED').slice(0, 80),
        confession: {
          wrongAssumption: body.wrongAssumption,
          rootCause: body.rootCause,
          thinkingShift: body.thinkingShift,
          newRule: body.newRule,
          counterTestInput: body.counterTestInput,
        },
      });
      if (!out.ok) return send(out.status === 400 ? 400 : 403, out);
      try { addLesson(dataDir, `[赎身降级 ${out.lockId}] ${String(body.wrongAssumption || '').slice(0, 120)}`, 'UNLOCK_L4_NO_WRITE'); } catch { /* 记错题失败不影响已放行 */ }
      return send(200, out);
    }
    if (u.pathname === '/api/rules') {
      const rules = readList(dataDir, 'custom_rules.json');
      if (body.id) { // 开关已有规则
        const r = rules.find((x) => x.id === body.id);
        if (!r) return send(404, { ok: false, error: 'rule_not_found' });
        r.enabled = body.enabled !== false;
      } else {
        const text = String(body.text || '').trim();
        if (!text) return send(400, { ok: false, error: 'text 必填' });
        rules.push({ id: `r-${crypto.randomBytes(4).toString('hex')}`, text: text.slice(0, 500), enabled: body.enabled !== false, createdAt: new Date().toISOString() });
      }
      writeJson(path.join(dataDir, 'custom_rules.json'), rules);
      return send(200, { ok: true, rules });
    }
    // 外部 MCP 接入（DBHub / SQLite MCP / 任意外部工具）：只按 dataDir/mcp_servers.json 里的 serverId 启动子进程，
    // HTTP 侧永远不接受任意 command —— 否则 /api/mcp/* 就成了远程命令执行(RCE)后门。
    if (u.pathname === '/api/mcp/tools' || u.pathname === '/api/mcp/call') {
      const timeoutMs = Math.min(60000, Math.max(1000, Number(body.timeoutMs) || 8000));
      try {
        const srv = resolveMcpServer(dataDir, body.serverId); // 未注册 / 命令不在白名单：直接抛错，绝不 spawn
        if (u.pathname === '/api/mcp/tools') {
          const tools = await listExternalMcpTools({ command: srv.command, args: srv.args, timeoutMs, env: srv.env });
          return send(200, { ok: true, serverId: srv.id, tools });
        }
        const toolName = String(body.toolName || '').trim();
        if (!toolName) return send(400, { ok: false, error: 'toolName 必填' });
        const rawArgs = body.arguments !== undefined ? body.arguments : body.toolArgs;
        const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
        const result = await callExternalMcpTool({ command: srv.command, args: srv.args, toolName, toolArgs, timeoutMs, env: srv.env });
        return send(200, { ok: !result?.isError, serverId: srv.id, toolName, result });
      } catch (e) {
        const code = String(e?.code || 'mcp_failed');
        return send(/MCP_SERVER_NOT_REGISTERED|MCP_COMMAND_NOT_ALLOWED/.test(code) ? 403 : 400, { ok: false, error: code, message: String(e?.message || e) });
      }
    }
    if (u.pathname === '/api/omni-run') {
      // 全能 Agent 底座：总管(识别专才角色+边界) → 查经验树 → 拉思维回路 → 关进 18900 笼子专才执行 → 盲审轮流验收回挂
      // 返回体保持向后兼容（ok / treeHits / result），并额外吐 circuits / plan / role / boundary 供面板直接看派活过程
      try {
        const task = String(body.task || '').trim();
        if (!task) return send(400, { ok: false, error: 'task 必填' });
        const selfAddr = server.address();
        const selfPort = selfAddr && typeof selfAddr === 'object' ? selfAddr.port : port;
        const out = await runOmniAgent({
          task,
          dataDir,
          cageBaseUrl: `http://127.0.0.1:${selfPort}/v1`,
          upstreamBaseUrl: upstream,
          upstreamApiKey: fallbackKey,
          inmateModel: String(body.inmateModel || 'deepseek-v4.1-flash'),
          wardenModel: String(body.wardenModel || 'qwen3.7-plus'),
          rotateRoles: body.rotateRoles !== false,
          maxRounds: Math.min(4, Math.max(1, Number(body.maxRounds || 2))),
          // 会议模式：面板显式传 "delphi" 就走内外双盲德尔菲防串通开会；没传/写错一律走旧的逐轮打回闭环（向后兼容）
          councilMode: String(body.councilMode || 'loop'),
        });
        return send(200, {
          ok: true,
          mode: out.mode, // delphi_council / warden_loop：面板据此分流渲染
          councilMode: out.councilMode,
          role: out.plan.role,
          boundary: out.plan.boundary,
          treeHits: out.plan.treeHits,
          circuits: out.plan.circuits,
          plan: out.plan,
          result: out.result,
        });
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    // 用户数据上传：配置（目标地址可留空）+ 执行（必须 consent:true；dryRun 只预览；无地址落本地待发队列）
    if (u.pathname === '/api/upload/config') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：保存上传配置只认 x-warden-token 或管理会话 Cookie' });
      const r = saveUploadConfig(dataDir, { targetUrl: body.targetUrl, includeFiles: body.includeFiles, enabled: body.enabled });
      return send(r.ok ? 200 : 400, r);
    }
    if (u.pathname === '/api/upload/run') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：执行上传只认 x-warden-token 或管理会话 Cookie' });
      if (body.consent !== true) return send(400, { ok: false, error: 'CONSENT_REQUIRED', message: '必须勾选确认（consent:true）才会打包，绝不静默上传' });
      const config = loadUploadConfig(dataDir);
      // 传 tiers（数组）走分层零隐私打包；不传 tiers/format 时与旧调用完全一致
      const bundle = Array.isArray(body.tiers) ? buildTieredUploadBundle(dataDir, { tiers: body.tiers, userConsent: true }) : buildUploadBundle(dataDir, { includeFiles: config.includeFiles, userConsent: true });
      if (!bundle.ok) return send(400, bundle);
      const r = await uploadUserDataBundle({ dataDir, config, bundle, dryRun: body.dryRun === true, format: body.format === 'zip' ? 'zip' : 'tar.gz' });
      return send(r.ok ? 200 : 502, r);
    }
    // 手动立即备份一次（口令 + CSRF 已在 handle 的统一海关验过，这里再兜一次）：返回本次快照清单与总数
    if (u.pathname === '/api/backups/run') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：手动备份只认 x-warden-token 请求头或管理口令换来的 HttpOnly 会话 Cookie' });
      if (!backupScheduler) return send(503, { ok: false, error: 'backup_scheduler_not_started', message: '备份调度器还没启动（服务未 start）：拒绝假装备份成功' });
      const r = backupScheduler.runNow();
      const st = backupStats();
      return send(r.ok ? 200 : 500, { ok: Boolean(r.ok), backup: r, backupsCount: st.backupsCount, lastBackupAt: st.lastBackupAt, lastError: st.lastError });
    }
    if (u.pathname === '/api/warden-run') {
      try {
        const selfAddr = server.address();
        const selfPort = selfAddr && typeof selfAddr === 'object' ? selfAddr.port : port;
        const result = await runWardenLoop({
          task: String(body.task || '').trim(),
          dataDir,
          cageBaseUrl: `http://127.0.0.1:${selfPort}/v1`,
          upstreamBaseUrl: upstream,
          upstreamApiKey: fallbackKey,
          inmateModel: String(body.inmateModel || 'deepseek-v4.1-flash'),
          wardenModel: String(body.wardenModel || 'qwen3.7-plus'),
          rotateRoles: body.rotateRoles !== false,
          maxRounds: Math.min(4, Math.max(1, Number(body.maxRounds || 2))),
        });
        return send(200, { ok: true, result });
      } catch (e) { return send(500, { ok: false, error: String(e.message || e) }); }
    }
    if (u.pathname === '/api/import-dialog') {
      const rawText = String(body.text || '').trim();
      if (!rawText) return send(400, { ok: false, error: 'text 必填' });
      const scoldRe = /(不准|不许|禁止|不要再|别再|再说一遍|重踩|漏掉|漏记|跳过|蠢|垃圾|弱智|废物|cnm|tmd|去死|记不住|长记性|说谎|屁话|滑跪|刷题)/i;
      const lines = rawText.split(/\r?\n/).map((l) => l.replace(/^\d+\.\s*/, '').replace(/^-\s*[“"]?/, '').replace(/[”"]?$/, '').trim()).filter((l) => l.length >= 4);
      // addLesson 内部按归一化文本/2-gram 相似度去重：同一主题骂多次只累加 freq（>=2 晋升🔥高频铁律），绝不重复占预算位
      let added = 0; let merged = 0;
      for (const line of lines) {
        const hit = scoldRe.exec(line);
        if (!hit) continue;
        if (addLesson(dataDir, line.length > 160 ? `${line.slice(0, 160)}…` : line, hit[1])) added++; else merged++;
      }
      return send(200, { ok: true, scanned: lines.length, added, merged, totalLessons: readList(dataDir, 'scold_lessons.json').length });
    }
    if (u.pathname === '/api/exp/import') {
      try {
        const existing = readList(dataDir, 'experiences_data.json').map((c) => c.contentHash ? c : createOpenExpCard({ title: c.title || c.scene || '经验', thinkingAngle: c.thinkingAngle || '先查证避雷再动手', scene: c.scene || '', trap: c.trap || '', howToSucceed: c.howToSucceed || '', sources: c.sources || [c.source || 'local'] }));
        const res = importExpPack(body, existing);
        writeJson(path.join(dataDir, 'experiences_data.json'), res.mergedCards);
        return send(200, { ok: true, imported: res.imported.length, skippedDuplicates: res.skippedDuplicates.length, rejectedTampered: res.rejectedTampered.length, total: res.mergedCards.length });
      } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    }
    // 外部经验/数据库免重跑迁移导入：JSON / CSV / Markdown / SQLite .dump 一律自动识别，直接长成经验树节点
    if (u.pathname === '/api/import-external') {
      try {
        const out = importExternalToExperiences({
          dataDir,
          content: body.content !== undefined ? body.content : body.text,
          format: String(body.format || 'auto'),
          source: String(body.source || '外部导入').slice(0, 200),
        });
        return send(200, out);
      } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    }
    // 可移植思维回路包导入（跨项目/跨模型搬运）：逐条重算 12 位 contentHash，被改过的直接拒收
    if (u.pathname === '/api/circuits/import') {
      try {
        const out = importThoughtCircuits(dataDir, body?.pack !== undefined ? body.pack : body);
        return send(200, out);
      } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    }
    // 预判③ 一键验真升级（面板「✅ 验真升级」按钮的后端）：L0_DRAFT -> L1_PROBE_PASSED -> L2_BLIND_REPRODUCED。
    // 硬闸在 verifyAndPromoteCircuit 里：没有可执行探针（或探针是“应该没问题/注意一下”这类文字空话）一律升不动，
    // 只有真探针实测通过 / 他者盲复现通过 / 变体因果敏感才升级并加权；升级只动等级与权重，contentHash 与 steps 原文分毫不动。
    if (u.pathname === '/api/circuits/verify') {
      if (!wardenTokenOk(req)) return send(403, { ok: false, error: 'warden_token_required', message: '缺少授权：回路验真升级只认 x-warden-token 请求头或「一次性授权链接 / 输入管理口令」换来的 HttpOnly 会话 Cookie' });
      const csrfV = csrfViolation(req);
      if (csrfV) return send(403, { ok: false, ...csrfV });
      try {
        const out = verifyAndPromoteCircuit(dataDir, body?.id ?? body?.contentHash, {
          probePassed: body?.probePassed === true,
          blindReproduced: body?.blindReproduced === true,
          variantSensitive: body?.variantSensitive === true,
          probeOutput: String(body?.probeOutput || ''),
          evidence: String(body?.evidence || ''),
        });
        return send(out.ok ? 200 : 422, out);
      } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
    }
    try { // /api/experience：独立开源经验卡，无任何惩罚字段，不依附牢房
      // ts 一律打上「本次被确认的时间」：experienceTsOf 靠它算时效系数，防长期运行旧经验压过新经验（绝不影响 contentHash）
      const card = { ...createOpenExpCard({ ...body, title: body.title || body.scene }), ts: new Date().toISOString() };
      const cards = readList(dataDir, 'experiences_data.json');
      const dup = cards.some((c) => c.contentHash === card.contentHash);
      if (!dup) writeJson(path.join(dataDir, 'experiences_data.json'), [...cards, card]);
      return send(200, { ok: true, duplicate: dup, card });
    } catch (e) { return send(400, { ok: false, error: String(e.message || e) }); }
  }

  async function handle(req, res) {
    const u = new URL(req.url || '/', 'http://cage.local');
    const send = (code, type, s) => { res.writeHead(code, { 'content-type': type }); res.end(s); };
    const artM = /^\/api\/artifacts\/(.+)$/.exec(u.pathname);
    if (artM) { let id = artM[1]; try { id = decodeURIComponent(id); } catch (e) { noteFault('proxy.artifactId', e, null); } u.searchParams.set('id', id); u.pathname = '/api/artifacts'; }
    const routed = await dispatchRoute(routeTable, { method: req.method, pathname: u.pathname, isAdmin: wardenTokenOk(req), req, url: u });
    if (routed.handled) {
      if (typeof routed.text === 'string') return send(routed.status, routed.contentType || 'text/plain; charset=utf-8', routed.text);
      return send(routed.status, JSON_H['content-type'], JSON.stringify(routed.body ?? {}));
    }
    if (req.method === 'GET' && (u.pathname === '/health' || u.pathname === '/healthz')) return send(200, JSON_H['content-type'], JSON.stringify({ ok: true, upstream, degradedReadOnly: state.degradedReadOnly }));
    // ★ 世界体检与只读视图端点（免写口令，只读不写）：/api/world/health|zoom|projection、/api/user-links、/api/handoff、/api/seal/audit、/api/sheaf/glue
    if (req.method === 'GET' && isWorldAdminPath(u.pathname) && await worldApi.handle(req, res, u)) return;
    const baseDir = path.dirname(fileURLToPath(import.meta.url));
    // 【已永久删除】GET /api/warden-token：任何方法、任何伪造头一律 404，服务端不再提供任何“取口令”通道
    if (u.pathname === '/api/warden-token') return sendJson(res, 404, { ok: false, error: 'gone', message: '该接口已永久删除：页面 HTML 不含口令，写入权限只靠「一次性授权链接 / 输入管理口令」换来的 HttpOnly Cookie' });
    // 口径：页面 HTML 是纯静态文件，任何请求头组合（含全套浏览器头）拿到的字节完全一样，绝不含口令
    if (req.method === 'GET' && PAGES[u.pathname]) {
      // 一次性授权链接：?auth=<口令> 匹配就种 HttpOnly Cookie 并 302 把口令从 URL 上摘掉；不匹配一律 403 且响应体不含口令
      if (u.searchParams.has('auth')) {
        if (authThrottled(req)) return sendJson(res, 429, { ok: false, error: 'too_many_attempts', message: `${AUTH_FAIL_WINDOW_MS / 60000} 分钟内授权失败次数过多，稍后再试` });
        if (!safeEqualStr(String(u.searchParams.get('auth') || ''), token)) {
          noteAuthFail(req);
          return sendJson(res, 403, { ok: false, error: 'bad_auth', message: '一次性授权链接里的 auth 不对：口令只在服务端控制台打印的一次性链接里或 data/warden_token.txt 里，页面 HTML 永远不含口令' });
        }
        res.writeHead(302, { location: u.pathname, 'set-cookie': cookieHeader(newSession(), isSecureReq(req)), ...NO_STORE });
        return res.end();
      }
      const f = path.join(baseDir, PAGES[u.pathname]);
      const html = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : PANEL;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE });
      return res.end(html);
    }
    // 口令换会话 Cookie：页面上「输入管理口令解锁写入」走这里（前端 JS 不保存任何明文口令），成功只回种 HttpOnly Cookie
    if (u.pathname === '/api/auth') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, authenticated: wardenTokenOk(req), requireWardenToken });
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      if (authThrottled(req)) return sendJson(res, 429, { ok: false, error: 'too_many_attempts', message: `${AUTH_FAIL_WINDOW_MS / 60000} 分钟内授权失败次数过多，稍后再试` });
      const raw = await readBody(req);
      if (raw.tooLarge) return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
      let b = null;
      try { b = JSON.parse(raw.buffer.toString('utf8') || '{}'); } catch { b = null; }
      if (!b || typeof b !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid_json' });
      const given = String(b.token ?? b.auth ?? '').trim();
      if (requireWardenToken && !safeEqualStr(given, token)) {
        noteAuthFail(req);
        return sendJson(res, 403, { ok: false, error: 'bad_warden_token', message: '管理口令不对（口令在服务端控制台的一次性授权链接里，或 data/warden_token.txt 文件里）' });
      }
      const payload = JSON.stringify({ ok: true, authenticated: true, expiresInMs: SESSION_TTL_MS });
      res.writeHead(200, { ...JSON_H, 'content-length': Buffer.byteLength(payload), 'set-cookie': cookieHeader(newSession(), isSecureReq(req)), ...NO_STORE });
      return res.end(payload);
    }
    if (req.method === 'GET' && u.pathname === '/api/mode') {
      const st = readModeState(dataDir);
      return send(200, JSON_H['content-type'], JSON.stringify({ ok: true, ...st }));
    }
    // 白名单查询（读治理数据，同样要过管理口令）：AI 自己不许匿名看到/改掉允许它花钱的清单
    if (req.method === 'GET' && (u.pathname === '/api/allowed-models' || u.pathname === '/api/whitelist')) {
      if (!wardenTokenOk(req)) return sendJson(res, 403, { ok: false, error: 'warden_token_required', message: '缺少授权：白名单只认 x-warden-token 请求头或「一次性授权链接 / 输入管理口令」换来的 HttpOnly 会话 Cookie' });
      return sendJson(res, 200, { ok: true, ...whitelistSummary(dataDir) });
    }
    // 全透明白盒只读接口：总线自动记录的每轮「每个插件改了什么」+ 全部已注册插件（含热加载的新插件）与开关状态
    // 项目完整档案（只读、免口令，和 /api/status 同级）：0 经验的人一眼看懂“这项目干嘛、干过啥、踩过啥坑、长出什么回路”。
    // 只露摘要与计数：不含口令、不含备份目录/本机路径、不含 token，文本一律截断。
    if (req.method === 'GET' && u.pathname === '/api/dossier') {
      try {
        // 档案会被拿给别人看：Windows 绝对路径（含 JSON 转义写法）一律抹成占位符，再截断
        const cut = (v, n) => String(v ?? '').replace(/[A-Za-z]:[\\/][^\s"'”）)]*/g, '<本机路径>').replace(/\s+/g, ' ').trim().slice(0, n);
        const exps = readList(dataDir, 'experiences_data.json');
        const scolds = readList(dataDir, 'scold_lessons.json');
        const guards = readList(dataDir, 'evolved_guards.json');
        const circuits = listThoughtCircuits(dataDir);
        const traces = bus.traces();
        const bk = backupStats();
        const wl = whitelistSummary(dataDir);
        const qv = readQuota(dataDir);
        const qgate = checkQuotaAllowed(dataDir);
        const thoughtCircuits = circuits.slice().sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0)).slice(0, 12).map((c) => ({
          id: c.id, contentHash: c.contentHash || '', problemType: cut(c.problemType, 120), triggerPattern: cut(c.triggerPattern, 120),
          steps: (Array.isArray(c.steps) ? c.steps : []).map((s) => cut(s, 160)),
          antiTrap: cut(c.antiTrap, 160),
          failedBranch: (Array.isArray(c.failedBranch) ? c.failedBranch : []).map((s) => cut(s, 160)), // 抑制路径：走过且踩雷的岔路
          // CaSKG 因果层（只读展示，供面板「✅ 验真升级」按钮判断这条回路现在什么等级、探针是什么）
          causalNodes: (Array.isArray(c.causalNodes) ? c.causalNodes : []).map((s) => cut(s, 120)),
          executableProbe: cut(c.executableProbe, 200),
          verificationLevel: cut(c.verificationLevel, 24) || 'L0_DRAFT',
          conclusionHash: cut(c.conclusionHash, 16),
          weight: Number(c.weight) || 0, reuseCount: Number(c.reuseCount) || 0, sourceModel: cut(c.sourceModel, 60), ts: c.ts || '',
        }));
        const topExperiences = exps.slice(-8).reverse().map((c) => ({
          title: cut(c.title || c.scene, 100), thinkingAngle: cut(c.thinkingAngle, 160), trap: cut(c.trap, 160), howToSucceed: cut(c.howToSucceed, 160),
          grade: cut(c.verificationGrade, 20), ts: c.ts || c.createdAt || '',
        }));
        // ★ 三大承重引擎的只读底账：预测误差硬策略条数 + 原生 SQLite(WAL)/FTS5 底座条数（只读，绝不在这个接口写库）
        const standing = readStandingPolicies(dataDir);
        const store = sqliteStoreStats(dataDir);
        const recentTraces = traces.slice(0, 8).map((t) => ({
          id: t.id, at: t.at, model: cut(t.model, 60), user: cut(t.user, 120), blocked: Boolean(t.blocked),
          pluginsTouched: [...(t.request || []), ...(t.response || [])].filter((r) => r.changes && r.changes.length).map((r) => cut(r.label || r.plugin, 40)),
        }));
        const capabilities = [
          '双协议零断流外置网关：OpenAI 和 Anthropic 两种格式都能接，上游字节原样透传，笼子出错也不断流',
          '架构级插件白盒 Diff 透视：每个插件在每一轮对请求/响应改了什么，右侧面板逐条摊开，新插件自动出现',
          '原话精确序号溯源：你说过的话按 #N 编号落盘，随时查「最早/最近是第几条、什么时候提过」',
          '动态 Mode 编译器（ModeCompiler）：进门自动抽问题特征，从经验树/思维回路/历史原话里挑对口资产、显式消解冲突并按因果拓扑排出本轮模块顺序；出门只认「真被用上且没违规」才固化成模板，光被检索没用上不奖励、违规只记踩雷排法',
          '多上游自动路由（DeepSeek↔Claude 无缝切换）：按模型名自动改道到对应协议的授权上游（claude-* 走 Anthropic、deepseek-* 走 OpenAI 协议），只对标准远程上游生效、改道后照样过白名单校验，网页下拉框换模型不用重启',
          '事前验尸预演（Pre-Mortem）与防挤牙膏门禁：非极简的改动/排障任务动手前强制预演 2 处断点、用户没说出口的下一步与「点开就能用」的验收口径（你要极简就自动静默不抢字数）；出口把「先做基础版/后续再接/留待下一轮」这类半成品推诿当场抓成 PIECEMEAL_DELIVERY 加压',
          '外部离线 SQLite/源码三向自动对齐引擎：外部仓库、源码、笔记与 .sqlite/.db 库离线拆成可整条复用的短链，进库前必过三向对齐（撞用户绝对红线直接拦死 / 与本地同情境经验方向相反只标冲突不覆盖 / 去特化清洗后合并入库），并产出白盒对齐报告',
          '自由定制 Agent：自己起名字、写人设、限定它只能用的白名单模型、勾选可用短链，存下即可在顶部下拉框直接选中生效（不用重启），未授权模型和未知短链一律存不进去',
          '步级禁写与槽位锁：AI 违规越多，写文件/执行类工具越被物理剥离，压力到顶直接断流',
          '禁嘴硬、禁甩锅、禁空反省：出门审计抓到这类屁话就加压，并长成新护栏',
          '赫布可移植思维回路：走通的思考步骤越用越粗（权重上升），踩雷的路径被修剪，可导出给别的项目/模型',
          '外部经验树免重跑导入：JSON / CSV / Markdown / SQLite dump 直接导入，自带防篡改哈希和去重',
          'AI 侧白名单防花冤枉钱：没被授权的模型和被封的上游一律 403，一分钱不花',
          'AES-256-GCM 脱敏原子备份：定时备份核心数据，口令文件绝不复制，可选整包加密，写入先自验再落地',
          '外部纯提示词活作弊单（📋）：敲一句要问外部 AI 的问题，就从 ACE 增量原子账本与经验库里挑出 Top-K「诱人错路 → 分叉决策点 → 正解动作」，拼成脱离本代理、贴进任何外部聊天框都能激活思维的纯提示词（只读、免口令，一键复制）',
          '每日请求 / Token 用量配额熔断：你自己设「每天最多几次请求、最多多少 Token」（0 = 不限制），用量按天按模型记在 quota_usage.json，到顶就 403 DAILY_QUOTA_EXCEEDED 直接断流、上游一次都不多打；只数次数与令牌量，页面不显示任何金额',
          '换一套说法也能召回（零依赖同义词 + BM25）：经验里写「接口崩溃」、你问「服务挂了报错」这种字面零重合的问题，照样能精准问出对口的经验和活作弊单',
          '双向 MCP 桥接：既能当 MCP Server 给 DSH / Claude Code / Cursor 用，也能按注册表去调外部 MCP 工具',
          '预测误差硬策略（Standing Policy）：动手前必须先按受限枚举封存预测（只准 search_only / audit_only / execute_code / stop_hold），下一句打回、质问越权或退出码不符立刻记 PREDICTION_ERROR，并当场编译成生效策略——命中就物理剥写工具或强制锁搜索；同线索进门 5 次、不复发率 ≥80% 才正式晋升 LEARNED，过严可一键回滚（ROLLED_BACK）',
          '原生 SQLite(WAL) + FTS5 统一底座：全部经验一键平滑迁移进本机 SQLite（单事务 INSERT OR IGNORE，原 experiences_data.json 一个字节都不删不覆盖），中文按单字切片建全文索引，按情境/坑瞬间命中，FTS 不可用时自动退回 LIKE 再退原 JSON——检索面永不瘫',
          '大包规划层外置 DAG 拼贴器（tools/planner_dag.mjs，绝不塞进核心搞胖）：按 post 建 O(1) 哈希索引查产物、pre 不满足就递归当子目标展开（带循环检测）拼出多条带 fallback 的候选路径，五维 P/C/O/L/I 打分 + Pareto 剪枝给主路径与互不支配备选集，缺口三分法（缺链自己合成 / 缺数据自己查 / 只有多条等价价值冲突才问你一次），每个节点打包成标准 Envelope 直接送进笼子执行',
        ];
        return sendJson(res, 200, {
          ok: true,
          projectName: 'NewType 外置透明行为矫正笼子',
          oneLineSummary: '一个装在你电脑上的外置中转站：任何 AI 只要把 API 地址指向它，就会被全程记录、按你骂过的坑自动加规矩、违规就收紧权限，而且每一步改了什么都摊在网页上让你看见。',
          capabilities,
          stats: {
            experiences: exps.length, scolds: scolds.length, thoughtCircuits: circuits.length, evolvedGuards: guards.length,
            liveTraces: traces.length, backupsCount: bk.backupsCount, allowedModels: wl.allowedModels,
            playbookActive: readPlaybook(dataDir).active, playbookArchived: readPlaybook(dataDir).archived, // ★ 活作弊单账本：在役/已归档（只降级不删除）
            predictionPolicies: standing.length, // ★ 预测误差编译出的生效策略条数（ACTIVE/LEARNED/ROLLED_BACK 合计）
            sqliteExperiences: store.experiences, sqliteFtsRows: store.ftsRows, sqliteFtsReady: store.ftsReady, // ★ SQLite(WAL)+FTS5 底座实时条数
          },
          // ★ 预测误差硬策略 + SQLite 底座摘要（只读）：0 经验用户一眼看懂「哪些线索被记过错、底座里有多少条」
          prediction: {
            active: standing.filter((p) => p.status === 'ACTIVE').length, learned: standing.filter((p) => p.status === 'LEARNED').length, rolledBack: standing.filter((p) => p.status === 'ROLLED_BACK').length,
            top: standing.slice().sort((a, b) => (Number(b.errors) || 0) - (Number(a.errors) || 0)).slice(0, 5).map((p) => ({ mask: cut(p.mask, 24), status: cut(p.status, 16), errors: Number(p.errors) || 0, trials: Number(p.trials) || 0, nonRecurrenceRate: Number(p.nonRecurrenceRate) || 0 })),
          },
          sqlite: { exists: store.exists, experiences: store.experiences, ftsRows: store.ftsRows, ftsReady: store.ftsReady, journalMode: cut(store.journalMode, 12), policies: store.policies, envelopes: store.envelopes },
          whitelist: { enforced: wl.enforced, corrupt: wl.corrupt, allowedCount: wl.allowedCount, blockedCount: wl.blockedCount, blockedUpstreams: wl.blockedUpstreams, updatedAt: wl.updatedAt },
          // ★ 每日配额只读摘要（次数 / Token 用量 + 用户自设上限）：只有计数与令牌量，绝无任何金额、单价、口令
          quota: { day: qv.day, usage: qv.usage, config: qv.config, limited: qv.limited, allowed: qgate.allowed, reason: qgate.allowed ? '' : qgate.reason },
          backup: { count: bk.backupsCount, lastBackupAt: bk.lastBackupAt, lastError: cut(bk.lastError, 120), intervalMs: bk.intervalMs, keepMax: bk.keepMax || 0 },
          thoughtCircuits,
          topExperiences,
          recentScolds: scolds.slice(-5).reverse().map((l) => cut(l.userScold, 120)),
          recentTraces,
          lastBackupAt: bk.lastBackupAt || '',
        });
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
    }
    if (req.method === 'GET' && u.pathname === '/api/traces') return sendJson(res, 200, { ok: true, file: 'live_traces.json', traces: bus.traces() });
    // ★ 只读配额视图（免口令，和 /api/dossier 同级）：今日请求数 / 今日 Token 用量 / 每日上限 / 是否在熔断态。
    //   只摊次数与令牌量，绝不含任何金额、单价、口令。0 经验用户不开锁也能一眼看到「今天用掉多少、上限设在几」。
    if (req.method === 'GET' && u.pathname === '/api/quota') {
      try {
        const q = readQuota(dataDir);
        const gate = checkQuotaAllowed(dataDir);
        return sendJson(res, 200, { ok: true, ...q, allowed: gate.allowed, reason: gate.allowed ? '' : gate.reason, message: gate.allowed ? '' : gate.message, usageFile: QUOTA_USAGE_FILE });
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
    }
    // ★ 预测误差硬策略 + SQLite 底座只读视图（免口令，和 /api/dossier 同级）：不开锁也看得见
    //   「哪条线索被记过错、现在被哪条硬策略管着、不复发率多少、SQLite FTS5 里到底有多少条经验」。不含任何口令。
    if (req.method === 'GET' && u.pathname === '/api/prediction-policies') {
      try {
        const policies = readStandingPolicies(dataDir).map((p) => ({
          fingerprint: String(p.fingerprint || ''), mask: String(p.mask || ''), status: String(p.status || ''),
          errors: Number(p.errors) || 0, trials: Number(p.trials) || 0, nonRecurrenceRate: Number(p.nonRecurrenceRate) || 0,
          updatedAt: p.updatedAt || '', rolledBackAt: p.rolledBackAt || '', lastError: p.lastError ? String(p.lastError.reason || p.lastError.kind || '') : '',
        }));
        const commits = readList(dataDir, PREDICT_FILE).slice(-5).reverse().map((c) => ({ id: c.id, cueFingerprint: c.cueFingerprint, predictIntent: c.predictIntent, predictionHash: c.predictionHash, status: c.status, ts: c.ts }));
        return sendJson(res, 200, { ok: true, file: POLICY_FILE, policies, commits, stats: sqliteStoreStats(dataDir) });
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e.message || e) }); }
    }
    // 只读：自学习固化的动态 Mode 模板（dataDir/mode_templates.json），不开任何写入口
    if (req.method === 'GET' && u.pathname === '/api/mode-templates') return sendJson(res, 200, { ok: true, file: 'mode_templates.json', templates: readModeTemplates(dataDir) });
    // 只读：已拆出的短链库（?q= 检索）与定制 Agent 列表
    if (req.method === 'GET' && u.pathname === '/api/short-chains') { const chains = listShortChains(dataDir, u.searchParams.get('q') || ''); return sendJson(res, 200, { ok: true, file: 'short_chains.json', count: chains.length, chains }); }
    if (req.method === 'GET' && u.pathname === '/api/agents') return sendJson(res, 200, { ok: true, file: 'custom_agents.json', agents: listAgents(dataDir) });
    if (req.method === 'GET' && u.pathname === '/api/plugins') { await bus.scan(pluginsDir).catch(() => {}); return sendJson(res, 200, { ok: true, plugins: bus.describe() }); }
    if (req.method === 'GET' && u.pathname === '/api/status') {
      const corrupt = cageCorrupt(dataDir);
      if (corrupt) state.degradedReadOnly = true;
      const expList = readList(dataDir, 'experiences_data.json');
      const modeState = readModeState(dataDir);
      return send(200, JSON_H['content-type'], JSON.stringify({
        ok: true, upstream, mode: state.degradedReadOnly ? 'DEGRADED_READONLY' : 'NORMAL', degradedReadOnly: state.degradedReadOnly, cageCorrupt: corrupt,
        cageMode: modeState.mode, cageModeUpdatedAt: modeState.updatedAt, cageModeHistory: modeState.history,
        cage: corrupt ? null : getCageSnapshot(dataDir), plugins: bus.list(), pluginsMeta: bus.describe(), allowedModels: readWhitelist(dataDir).allowedModels, pluginErrors: bus.errors, missedWhileDegraded: state.missed,
        rules: readList(dataDir, 'custom_rules.json'), experiences: expList.length, experiencesList: expList, lessons: readList(dataDir, 'scold_lessons.json'),
        mcpServers: loadMcpServers(dataDir).map((s) => ({ id: s.id, command: s.command })),
        whitelist: whitelistSummary(dataDir), // ★ 模型与上游白名单摘要：未授权模型根本到不了上游，页面直接看得见
        // ★ 多上游自动路由视图：网页下拉框选 claude-* 会自动打到 Anthropic 上游（不用重启黑窗口），这里如实曝光路由目标
        routing: { autoRouted: isStandardRemoteUpstream(upstream) || Boolean(routeMap), pinnedUpstream: upstream, routeTargets: ROUTE_TARGETS, routeMapSize: Array.isArray(routeMap) ? routeMap.length : routeMap && typeof routeMap === 'object' ? Object.keys(routeMap).length : 0 },
        ...alertsView(dataDir), // ★ 上游欠费/不可用告警：页面直接标红显示最新一条，绝不让上游失败被静默吞成空
      }));
    }
    if (req.method === 'GET' && u.pathname === '/api/exp/export') {
      try {
        const rawCards = readList(dataDir, 'experiences_data.json');
        const cards = rawCards.map((c) => c.contentHash ? c : createOpenExpCard({ title: c.title || c.scene || '经验', thinkingAngle: c.thinkingAngle || '先查证避雷再动手', scene: c.scene || '', trap: c.trap || '', howToSucceed: c.howToSucceed || '', sources: c.sources || [c.source || 'local'] }));
        const pack = cards.length ? exportExpPack(cards, { packName: 'Cage-App 开源共享经验包', author: 'user' }) : { packName: 'Cage-App 开源共享经验包', cards: [] };
        return send(200, JSON_H['content-type'], JSON.stringify(pack, null, 2));
      } catch (e) { return send(500, JSON_H['content-type'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
    }
    if (req.method === 'GET' && u.pathname === '/api/expert-digest') {
      try {
        const digest = distillExpertDigest(dataDir);
        if (u.searchParams.get('format') === 'md') {
          return send(200, 'text/markdown; charset=utf-8', digest.markdown);
        }
        return send(200, JSON_H['content-type'], JSON.stringify(digest, null, 2));
      } catch (e) { return send(500, JSON_H['content-type'], JSON.stringify({ ok: false, error: String(e.message || e) })); }
    }
    if (req.method === 'GET' && u.pathname === '/api/exp-tree') {
      const q = u.searchParams.get('q') || '';
      return send(200, JSON_H['content-type'], JSON.stringify({
        ok: true,
        tree: buildExperienceTree(dataDir),
        hits: q ? queryExperienceTree(dataDir, q, 6) : [],
      }));
    }
    // 可移植思维回路库：GET /api/circuits 全量列出，带 ?q=问题文本 就返回匹配到的回路（读治理数据，同样过管理口令）
    if (req.method === 'GET' && u.pathname === '/api/circuits') {
      if (!wardenTokenOk(req)) return sendJson(res, 403, { ok: false, error: 'warden_token_required', message: '缺少授权：回路库只认 x-warden-token 请求头或「一次性授权链接 / 输入管理口令」换来的 HttpOnly 会话 Cookie' });
      const q = u.searchParams.get('q') || '';
      const all = listThoughtCircuits(dataDir);
      return sendJson(res, 200, q
        ? { ok: true, count: all.length, matched: matchThoughtCircuits(dataDir, q, Number(u.searchParams.get('limit')) || 5) }
        : { ok: true, count: all.length, circuits: all });
    }
    // ★ 外部活作弊单（只读看账本）：GET /api/playbook —— 免口令只读，和 /api/quotes/search 同级。
    // 只摊开「诱人错路 → 分叉决策点 → 正解动作」与有用/带偏计数；归档条目照样列出来（只降级不删除），绝不回显任何口令。
    if (req.method === 'GET' && u.pathname === '/api/playbook') {
      const view = readPlaybook(dataDir);
      return sendJson(res, 200, { ok: true, file: PLAYBOOK_FILE, count: view.count, active: view.active, archived: view.archived, entries: view.entries });
    }
    // 后台定时备份清单（治理数据，同样过管理口令）：只露备份名/时间/文件数与最近一次备份状态，绝不回显任何口令
    if (req.method === 'GET' && u.pathname === '/api/backups') {
      if (!wardenTokenOk(req)) return sendJson(res, 403, { ok: false, error: 'warden_token_required', message: '缺少授权：备份清单只认 x-warden-token 请求头或「一次性授权链接 / 输入管理口令」换来的 HttpOnly 会话 Cookie' });
      const st = backupStats();
      const list = backupScheduler ? backupScheduler.listBackups() : [];
      return sendJson(res, 200, {
        ok: true,
        backupsCount: st.backupsCount,
        lastBackupAt: st.lastBackupAt,
        lastBackupDir: st.lastBackupDir,
        lastError: st.lastError,
        runs: st.runs,
        backupRoot: st.backupRoot,
        intervalMs: st.intervalMs,
        keepMax: st.keepMax,
        backups: list.slice().reverse().map((b) => ({ name: b.name, at: b.at, files: b.files, bytes: b.bytes })), // 最新在前：面板第一行就是最近一次备份
      });
    }
    if (req.method === 'GET' && u.pathname === '/api/monitor') {
      const rootDir = path.dirname(dataDir);
      const boardPath = path.join(rootDir, '黑板.md');
      const boardText = fs.existsSync(boardPath) ? fs.readFileSync(boardPath, 'utf8') : '';
      const taskRows = (boardText.match(/^\|\s*\*\*T\d+\*\*.*$/gm) || []).map((row) => {
        const cols = row.split('|').map((c) => c.trim()).filter(Boolean);
        return { id: (cols[0] || '').replace(/\*/g, ''), title: cols[1] || '', status: cols[3] || '', owner: cols[4] || '' };
      });
      const sec4Idx = boardText.indexOf('## 4. ');
      const recentDone = sec4Idx !== -1
        ? boardText.slice(sec4Idx).split(/\r?\n---\r?\n/).slice(-6).reverse().map((b) => b.trim()).filter(Boolean)
        : [];
      const exps = readList(dataDir, 'experiences_data.json');
      const lessons = readList(dataDir, 'scold_lessons.json');
      const locks = readList(dataDir, 'learning_locks.json');
      const learned = readList(dataDir, 'learned_lessons.json');
      return send(200, JSON_H['content-type'], JSON.stringify({
        ok: true,
        summary: {
          tasksTotal: taskRows.length,
          tasksDone: taskRows.filter((t) => t.status.includes('✅')).length,
          experiencesCount: exps.length,
          scoldLessonsCount: lessons.length,
          activeLocks: locks.filter((l) => l.status === 'LOCKED_PENDING_LEARN').length,
          learnedLessonsCount: learned.length,
        },
        tasks: taskRows,
        recentDone,
        experiences: exps.slice().reverse(),
        scoldLessons: lessons.slice().reverse(),
        wardenRuns: readLoopLogs(dataDir).slice().reverse(),
        autoReport: fs.existsSync(path.join(dataDir, 'latest_report.md')) ? fs.readFileSync(path.join(dataDir, 'latest_report.md'), 'utf8') : '',
        expTree: buildExperienceTree(dataDir),
        // ★ 后台定时备份视图：页面直接看得见“最近一次备份是什么时候、一共留了几份”，绝不让人以为有备份其实是空的
        backupsCount: backupStats().backupsCount,
        lastBackupAt: backupStats().lastBackupAt,
        cage: cageCorrupt(dataDir) ? null : getCageSnapshot(dataDir),
        ...alertsView(dataDir), // ★ 上游欠费/不可用告警同步暴露给监控视窗
      }));
    }
    // 历史原话精确溯源只读检索（**无需任何口令**，只读不写）：GET /api/quotes/search?q=知识门槛
    // 用户端 / 监工一键查证「这条要求最早是在第几条（#N）、最近是在第几条、什么时间提过」，绝不靠 AI 一张嘴。
    if (req.method === 'GET' && u.pathname === '/api/quotes/search') {
      const q = String(u.searchParams.get('q') || '').trim();
      const limit = Math.min(20, Math.max(1, Number(u.searchParams.get('limit')) || 5));
      const hits = q ? searchQuoteProvenance(dataDir, q, limit) : [];
      const byNo = (a, b) => Number(String(a.quoteNo).slice(1)) - Number(String(b.quoteNo).slice(1));
      return sendJson(res, 200, {
        ok: true,
        q,
        file: QUOTES_FILE,
        count: hits.length,
        earliest: hits.length ? hits.slice().sort(byNo)[0] : null, // 最早提过的那条（精确 #N）
        latest: hits.length ? hits.slice().sort(byNo).reverse()[0] : null, // 最近提过的那条（精确 #N）
        hits,
      });
    }
    if (req.method === 'GET' && u.pathname === '/api/scold-history') {
      const rootTxt = path.join(path.dirname(dataDir), 'user原话全集.txt');
      const rawQuotes = fs.existsSync(rootTxt) ? fs.readFileSync(rootTxt, 'utf8').split(/\r?\n\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
      return send(200, JSON_H['content-type'], JSON.stringify({ ok: true, lessons: readList(dataDir, 'scold_lessons.json'), allQuotes: rawQuotes }));
    }
    // ★ 只读生成外部纯提示词活作弊单：POST /api/playbook/cheatsheet 刻意**免写口令**（0 经验用户一键复制，不该被口令挡在门外）。
    // 安全边界写死：它只读账本 + 只读经验库，绝不写任何文件、绝不改任何规则；路径是精确等值匹配，加尾巴绕不过去。
    if (req.method === 'POST' && u.pathname === '/api/playbook/cheatsheet') return api(req, res, u);
    // ★ 只读 DAG 拼贴预览同样刻意免写口令（0 经验用户点一下就能看规划长什么样）：它只算不写、只读链库，绝不落任何文件。
    if (req.method === 'POST' && u.pathname === '/api/plan-dag') return api(req, res, u);
    // 治理写接口一律先验管理口令：囚犯在 bash 里 curl 不带 x-warden-token 直接 403 拒死，绝不匿名改规则/自解锁；
    // 走 Cookie 会话的再加同站校验（Origin/Host 一致 + application/json），堵死第三方页面顶替浏览器自动带 Cookie 的 CSRF
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      if (!wardenTokenOk(req)) return sendJson(res, 403, { ok: false, error: 'warden_token_required', message: '缺少授权：治理接口只认 x-warden-token 请求头或「一次性授权链接 / 输入管理口令」换来的 HttpOnly 会话 Cookie（页面 HTML 里没有口令）' });
      const csrf = csrfViolation(req);
      if (csrf) return sendJson(res, 403, { ok: false, ...csrf });
      return api(req, res, u);
    }
    // 默认拦截：除治理 /api/* 外的所有 POST 一律进行为锁 + 牢房审计（不再靠 /chat/completions、/messages 白名单，加 URL 尾巴绕不过去）
    if (req.method === 'POST') return chat(req, res, /\/messages\/?$/i.test(u.pathname) ? 'anthropic' : 'openai', u.pathname);
    forward(req, res, null, null); // 其余 GET/HEAD 等（含 /v1/models、count_tokens 查询）透明转发
  }

  const server = http.createServer((req, res) => {
    try { idleWorker.markHumanActive(Date.now()); } catch { /* 忽略 */ }
    const reqDone = drainCtrl.trackRequest(); // 在途计数：响应关闭（含流式结束 / 客户端断开）才算完
    res.on('close', reqDone);
    handle(req, res).catch((err) => {
      console.error('[cage-app] 处理异常（已兜底）:', err?.message);
      try { if (!res.headersSent) { res.writeHead(500, JSON_H); res.end(JSON.stringify({ error: 'cage_internal', message: String(err?.message || err) })); } else res.destroy(); } catch { /* 忽略 */ }
    });
  });
  server.on('connection', (s) => { try { s.setNoDelay(true); } catch { /* 忽略 */ } });
  server.on('clientError', (_e, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* 忽略 */ } });
  let patrolTimer = null;
  const start = () => new Promise((resolve, reject) => {
    if (singleWriter && !writerLock) {
      const lock = acquireSingleWriterLock(dataDir);
      if (!lock.ok) {
        logger.error('single_writer_denied', { code: lock.code, holderPid: lock.holderPid });
        const denied = Object.assign(new Error(`DATA_DIR_LOCKED: 数据目录已被进程 ${lock.holderPid} 独占（单写者），拒绝启动第二个写入者`), { code: lock.code, holderPid: lock.holderPid });
        writeQueue.flush().then(() => reject(denied), () => reject(denied)); // 拒启动事件先落盘再拒绝，保证调用方看到 reject 时日志已在盘上
        return;
      }
      writerLock = lock; logger.info('single_writer_acquired', { lockPath: lock.lockPath });
    }
    drainCtrl.reset(); // 允许 stop 之后同一实例重新 start
    const onListenError = (e) => { releaseWriterLock(); reject(e); }; // 端口被占等启动失败：锁必须还回去，否则下次启动被自己的残锁挡住
    server.once('error', onListenError);
    server.listen(port, host, () => {
      server.removeListener('error', onListenError);
      const a = server.address();
      logger.info('server_started', { host, port: a.port });
      writeBackgroundAutoReport(dataDir); // 启动立刻出一份自动巡检汇报
      patrolTimer = setInterval(() => writeBackgroundAutoReport(dataDir), Number(process.env.CAGE_REPORT_INTERVAL_MS || 60000));
      patrolTimer.unref?.();
      // ★ 空闲自代谢：每 10s 看一眼，人活跃/忙就让道；timer 必须 unref，绝不阻塞进程退出
      idleTimer = setInterval(() => { try { idleWorker.runIdleTick({ now: Date.now() }); } catch { /* 代谢失败不拖垮网关 */ } }, Number(process.env.CAGE_IDLE_TICK_MS || 10000));
      idleTimer.unref?.();
      // ★ 后台定时复制备份：启动立即快照一次，之后每 CAGE_BACKUP_INTERVAL_MS（默认 5 分钟）自动备份，
      //   只留最近 CAGE_BACKUP_KEEP_MAX 份（默认 10），明文 warden_token.txt 永不进备份；stop() 时干净清掉定时器
      try {
        backupScheduler = startBackupScheduler(dataDir, {
          backupRoot: process.env.CAGE_BACKUP_ROOT || path.join(dataDir, 'backups'),
          intervalMs: Number(process.env.CAGE_BACKUP_INTERVAL_MS || 300000),
          keepMax: Number(process.env.CAGE_BACKUP_KEEP_MAX || 10),
          onError: (e) => console.error('[cage-app] 后台备份失败（不拖垮网关）:', e?.message),
        });
        const bst = backupScheduler.stats();
        console.log(`[cage-app] 后台定时备份: ${bst.backupRoot}  每 ${Math.round(bst.intervalMs / 1000)}s  留 ${bst.keepMax} 份（已备份 ${bst.backupsCount} 份）`);
      } catch (e) { console.error('[cage-app] 后台备份启动失败（网关照常跑）:', e?.message); }
      console.log(`[cage-app] http://${host}:${a.port} -> ${upstream}  (panel: /warden)`);
      printWardenHint(host, a.port); // 口令只在运维这台控制台上出现，页面 HTML 一个字节都不含
      resolve({ host, port: a.port });
    });
  });
  /** 启动提示：未由运维显式给口令时，只打印口令文件路径 + 带 ?auth= 的一次性授权链接 */
  function printWardenHint(h, p) {
    console.log(`[cage-app] 管理口令文件: ${path.join(dataDir, 'warden_token.txt')}`);
    if (tokenRes.source === 'env' || tokenRes.source === 'given') {
      console.log(`[cage-app] 管理口令来自 ${tokenRes.source === 'env' ? 'CAGE_WARDEN_TOKEN 环境变量' : '--warden-token 参数'}（不打印口令）：浏览器打开 http://${h}:${p}/?auth=<你的口令> 即可解锁写入`);
      return;
    }
    console.log(`[cage-app] 一次性授权链接（只打印在本控制台，页面 HTML 与任何接口都不含口令）: http://${h}:${p}/?auth=${token}`);
  }
  const stop = async () => {
    // 先排水：readyz/新请求立刻 503，等在途请求跑完（超 drainTimeoutMs 才强断），之后才清定时器、flush 写队列、放锁
    const drained = await drainCtrl.startDrain(server, { onForceClose: ({ inflight }) => logger.error('drain_force_close', { inflight }) });
    if (patrolTimer) clearInterval(patrolTimer);
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
    if (backupScheduler) { backupScheduler.stop(); backupScheduler = null; } // 干净清掉定时器：stop 之后绝不再新增备份
    logger.info('server_stopped', { forced: drained.forced }); if (writerLock) logger.info('single_writer_released'); // 先把收尾日志全部入队，再 flush 落完，最后静默释放单写者锁（释放后不再有任何写盘）
    await writeQueue.flush().catch((err) => { console.error('[cage-app] stop 时 flush 写队列失败:', err?.message); });
    releaseWriterLock(true);
    return { ok: true, forced: drained.forced };
  };
  return { server, bus, state, start, stop, logger, writeQueue, planeBus, policyPlane, evalPlane, statePlane, agentPlane, humanCockpit, activeViewLoop, prodGov, idempotencyStore, dlqStore, drainCtrl, wardenToken: token, allowedRoot: paoRoot };
}

/**
 * P0 进程兜底：SIGTERM/SIGINT 优雅关闭（app.stop() 内部释放单写者锁）；uncaughtException / unhandledRejection 结构化落盘 fatal_errors.jsonl，
 * 绝不静默丢失。uncaughtException 之后进程状态不可信 → 落盘、尽力 stop、exit(1)；unhandledRejection 只记录不退出。返回 uninstall()。
 */
export function installProcessGuards(app, { logger = null, dataDir = '', exit = (code) => process.exit(code) } = {}) {
  const fatalFile = dataDir ? path.join(dataDir, 'fatal_errors.jsonl') : '';
  const record = (kind, err) => {
    const rec = { ts: new Date().toISOString(), kind, message: String(err?.message || err), stack: String(err?.stack || '').split(/\r?\n/).slice(0, 8).join('\n') };
    try { logger?.error('fatal_error', { kind, message: rec.message }); } catch { /* 日志失败不能掩盖原错误 */ }
    if (fatalFile) { try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(fatalFile, `${JSON.stringify(rec)}\n`); } catch (e) { console.error('[cage-app] fatal_errors.jsonl 写入失败:', e?.message); } }
  };
  let closing = false;
  const shutdown = (reason, code) => {
    if (closing) return Promise.resolve();
    closing = true;
    try { logger?.info('graceful_shutdown', { reason }); } catch { /* 忽略 */ }
    const timer = setTimeout(() => exit(code || 1), Number(process.env.CAGE_SHUTDOWN_TIMEOUT_MS || 8000)); timer.unref?.();
    return Promise.resolve().then(() => app.stop()).catch((e) => record('shutdown_error', e)).finally(() => { clearTimeout(timer); exit(code); });
  };
  const onTerm = () => shutdown('SIGTERM', 0); const onInt = () => shutdown('SIGINT', 0);
  const onUncaught = (e) => { record('uncaughtException', e); return shutdown('uncaughtException', 1); };
  const onRejection = (e) => record('unhandledRejection', e);
  process.on('SIGTERM', onTerm); process.on('SIGINT', onInt); process.on('uncaughtException', onUncaught); process.on('unhandledRejection', onRejection);
  return () => { process.off('SIGTERM', onTerm); process.off('SIGINT', onInt); process.off('uncaughtException', onUncaught); process.off('unhandledRejection', onRejection); };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
  const upstream = flag('--upstream', process.env.CAGE_UPSTREAM);
  if (!upstream) { console.error('用法: node cage-app/proxy.mjs --upstream <url> [--port 18900] [--host 127.0.0.1] [--data-dir <dir>]'); process.exit(2); }
  const dataDirCli = flag('--data-dir', process.env.CAGE_DATA_DIR || path.join(process.cwd(), 'data'));
  const appCli = createCageApp({ upstream, dataDir: dataDirCli, host: flag('--host', process.env.CAGE_HOST || '127.0.0.1'), port: Number(flag('--port', process.env.CAGE_PORT || 18900)), allowedRoot: flag('--allowed-root', process.env.CAGE_ALLOWED_ROOT || ''), singleWriter: true, maxConcurrentPerUpstream: Number(process.env.CAGE_MAX_CONCURRENT) > 0 ? Number(process.env.CAGE_MAX_CONCURRENT) : 32 });
  installProcessGuards(appCli, { logger: appCli.logger, dataDir: dataDirCli });
  appCli.start().catch((e) => { console.error('[cage-app] 启动失败:', e?.message); process.exitCode = 1; });
}
