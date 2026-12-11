// tests/ui_governor_workbench.test.mjs — 双向统御官客户端：Easy 一句话三连直连 + 系统活状态总览 + Hard 白盒检视（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { checkArchitectureHealth } from '../core/world_facade.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'cage-app/user_ui.html'), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `uigov-${n}-`));
const getRaw = (port, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => {
  const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: Buffer.concat(c) }));
}).on('error', reject));
const ENDPOINTS = ['compass', 'governor-brief', 'microkernel', 'vsm', 'logic', 'creative', 'calibration', 'worked-examples', 'shifts', 'del', 'idle-status'];

test('① 页面零口令明文、零外部 CDN、内联脚本语法可编译', () => {
  assert.ok(!/warden_token\.txt/i.test(html), '页面不许暴露口令文件路径');
  assert.ok(!/(token|password|secret|api[_-]?key)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]/i.test(html), '不许有疑似口令/密钥字面量');
  assert.ok(!/<script[^>]+\bsrc\s*=\s*["'](?!\/assets\/newtype_shell\.js["'])/i.test(html), '不许有外部 <script src>（仅允许同源共享底座 /assets/newtype_shell.js）');
  assert.ok(!/<link[^>]+href\s*=\s*["']https?:/i.test(html) && !/@import\s+url\(\s*["']?https?:/i.test(html), '不许有外部样式');
  assert.ok(!/(?:src|href)\s*=\s*["']https?:\/\//i.test(html), '不许有外部资源引用');
  const js = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new vm.Script(js), '内联脚本必须能编译');
});

test('② Easy 视图：切换器 + 一句话三连直连 + 全部新旧端点接线', () => {
  for (const ep of ENDPOINTS) assert.ok(html.includes(`/api/world/${ep}`) || (html.includes(`'${ep}'`) && html.includes("'/api/world/' +")), `缺端点 /api/world/${ep}`);
  assert.ok(html.includes('/api/world/translate'), '缺 translate');
  for (const s of ['viewEasy', 'viewHard', 'data-lv="L0"', 'data-lv="L1"', 'data-lv="L2"', 'data-lv="L3"', 'L0 大白话', 'L1 普通人', 'L2 进阶', 'L3 专家']) assert.ok(html.includes(s), s);
  for (const s of ['id="govInput"', 'id="govResult"', 'onclick="govAsk()"', 'onclick="govAnswer(true)"', 'onclick="govAnswer(false)"', '对，就这么干', '不对，我补充', 'id="sysOverview"', 'id="organGrid"', 'function loadOverview']) assert.ok(html.includes(s), s);
  const gov = html.slice(html.indexOf('async function govAsk'), html.indexOf('function govAnswer'));
  for (const s of ['/api/world/translate', '/api/world/compass', '/api/world/governor-brief']) assert.ok(gov.includes(s), `govAsk 必须直连 ${s}`);
  assert.ok(html.includes('id="easyView"') && html.includes('body.easy .drawer'), 'Easy 仍收起全部 Hard 抽屉');
});

test('③ Hard 视图：原有面板与功能 100% 健在 + 新增白盒 JSON 检视区', () => {
  const kept = ['advancedDrawer', 'dossierDrawer', 'quotesDrawer', 'pluginsDrawer', 'rulesDrawer', 'importDrawer', 'agentDrawer', 'omniDrawer', 'playbookDrawer',
    'id="glass"', 'id="rounds"', 'id="roundBody"', 'id="chatBox"', 'id="statusTip"', 'id="modeSel"', 'id="modelSel"', 'id="agentSel"', 'id="upstreamAlert"',
    'id="modeTplBox"', 'id="chainLibBox"', 'id="backupBox"', 'id="quotaBox"', 'id="pillarBox"', 'id="dossierBody"', 'id="quoteResult"', 'id="pluginList"', 'id="scoldList"',
    'async function loadTraces', 'async function loadDossier', 'async function searchQuotes', 'async function loadPlugins', 'async function startOmniMeeting',
    'async function syncStatus', 'async function doExtImport', 'async function loadCompass', 'function compassAnswer', 'function toggleDrawer', 'function setView'];
  for (const s of kept) assert.ok(html.includes(s), `Hard 原有项丢失：${s}`);
  for (const d of ['advancedDrawer', 'dossierDrawer', 'quotesDrawer', 'pluginsDrawer', 'rulesDrawer', 'importDrawer', 'agentDrawer', 'omniDrawer', 'playbookDrawer', 'worldJsonDrawer']) assert.ok(html.includes(`'${d}'`), `toggleDrawer 名单缺 ${d}`);
  for (const s of ['id="worldJsonDrawer"', 'id="worldJsonBody"', 'function loadWorldJson', 'const WORLD_JSON']) assert.ok(html.includes(s), s);
});

test('④ 真启动 createCageApp：GET / 200 且字节不含 warden_token；全部 /api/world/* 端点 200 JSON', async (t) => {
  const dir = tmp('app');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const log = console.log; console.log = () => {};
  const { port } = await app.start();
  console.log = log;
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const page = await getRaw(port, '/');
  assert.equal(page.status, 200); assert.ok(page.body.includes(Buffer.from('id="govInput"')), '服务端吐出的就是新版页面');
  const tokenFile = path.join(dir, 'warden_token.txt');
  const realSecret = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : '';
  if (realSecret) assert.ok(!page.body.includes(Buffer.from(realSecret)), '响应字节绝不含真实口令明文');
  const urls = ENDPOINTS.map((e) => (e === 'compass' ? `/api/world/compass?event=${encodeURIComponent('备份改成每天自动做')}` : `/api/world/${e}`));
  urls.push('/api/world/translate?level=L1&text=' + encodeURIComponent('我想加个备份'), '/api/world/projection?mode=easy', '/api/world/niche', '/api/world/self-diagnosis', '/api/world/compile-view');
  for (const u of urls) {
    const r = await getRaw(port, u);
    assert.equal(r.status, 200, `${u} → HTTP ${r.status} ${r.body.toString('utf8').slice(0, 160)}`);
    assert.doesNotThrow(() => JSON.parse(r.body.toString('utf8')), `${u} 必须返回 JSON`);
  }
});

test('⑤ 真通电：core 无反向依赖 / 无孤儿 / 无假接入；world_facade 未被碰', () => {
  assert.deepEqual(checkArchitectureHealth(root), { ok: true, reverseDeps: [], orphans: [], fakeWired: [] });
  assert.ok(!fs.readFileSync(path.join(root, 'core/world_facade.mjs'), 'utf8').includes('user_ui'), 'world_facade 不许引用 UI');
});
