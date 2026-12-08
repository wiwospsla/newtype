// tests/host_tools_and_cognition.test.mjs — 本机工具探测 + 工程师工具链 + 复盘审计 + 只读端点 + 自观察参数（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectHostTools } from '../tools/detect_host_tools.mjs';
import { createToolExecutor, runCagedCodingTask, foldBigReads } from '../tools/caged_coder.mjs';
import { runPostCodeAudit } from '../tools/post_code_audit.mjs';
import { handleMcpMessage } from '../tools/mcp_server.mjs';
import { createCageApp } from '../cage-app/proxy.mjs';
import { createSceneWorld, growSceneNode, compressSceneNode, observeSelf } from '../core/scene_world_kernel.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `ht-${p}-`));
const snap = (d) => fs.readdirSync(d).sort().join('|');

test('① tools/detect_host_tools.mjs <=120 行且零 npm 依赖', () => {
  const src = fs.readFileSync(path.join(REPO, 'tools/detect_host_tools.mjs'), 'utf8');
  assert.ok(src.split('\n').length <= 120, `行数 ${src.split('\n').length}`);
  const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const s of specs) assert.ok(s.startsWith('node:') || /^(child_process|os|path|fs|url)$/.test(s), `出现非内置依赖 ${s}`);
});

test('② detectHostTools：node 真可用带版本；假命令 available:false 不抛错；CLI 真能跑', () => {
  const r = detectHostTools();
  const node = r.tools.find((t) => t.id === 'node');
  assert.ok(node, '必须探测 node');
  assert.equal(node.available, true);
  assert.match(node.version, /v?\d+\.\d+/);
  assert.ok(r.availableIds.includes('node'));
  let fake;
  assert.doesNotThrow(() => { fake = detectHostTools({ probes: [{ id: 'fake_zz', cmd: 'definitely-not-a-real-cmd-zz9', args: ['--version'], capabilities: [] }] }); });
  assert.equal(fake.tools[0].available, false);
  assert.deepEqual(fake.unavailableIds, ['fake_zz']);
  const out = execFileSync(process.execPath, [path.join(REPO, 'tools/detect_host_tools.mjs'), '--timeout', '3000'], { encoding: 'utf8', timeout: 30000 });
  assert.ok(/"id"\s*:\s*"node"/.test(out) || /node/.test(out), 'CLI 必须输出 node 条目');
});

test('③ createToolExecutor：grep_code 单文件/目录、inspect_exports、detect_host_tools、写 .mjs 语法预检', (t) => {
  const ws = mk('ws'); const data = mk('data');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(ws, 'core'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'core', 'alpha.mjs'), 'export function alphaFn() { return 1; }\nexport const BETA_CONST = 2;\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'core', 'other.mjs'), '// nothing here\nexport const gamma = 3;\n', 'utf8');
  const ex = createToolExecutor({ workspace: ws, dataDir: data });
  const dir = ex.execTool('grep_code', { pattern: 'alphaFn', rel_dir: 'core' });
  assert.match(dir, /alpha\.mjs/);
  const one = ex.execTool('grep_code', { pattern: 'BETA_CONST', rel_dir: 'core/alpha.mjs' });
  assert.match(one, /BETA_CONST/);
  const exps = ex.execTool('inspect_exports', { rel_dir: 'core' });
  assert.match(exps, /alphaFn/);
  assert.match(exps, /BETA_CONST/);
  const host = JSON.parse(ex.execTool('detect_host_tools', {}));
  assert.ok(host.availableIds.includes('node'));
  const bad = ex.execTool('write_file', { rel_path: 'core/broken.mjs', content: 'export function ( {\n' });
  assert.match(bad, /语法预检失败/);
  const good = ex.execTool('write_file', { rel_path: 'core/fine.mjs', content: 'export const ok = 1;\n' });
  assert.ok(!/语法预检失败/.test(good), good);
});

test('⑥ read_file 默认 limit 放开：600 行文件默认 1 次读完（lines 1-600 of 600），不再截断在 220 行', (t) => {
  const ws = mk('ws6'); const data = mk('data6');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(ws, 'big.js'), Array.from({ length: 600 }, (_, i) => `// line ${i + 1}`).join('\n'), 'utf8');
  const ex = createToolExecutor({ workspace: ws, dataDir: data });
  const out = ex.execTool('read_file', { rel_path: 'big.js' });
  assert.match(out, /lines 1-600 of 600/, out.slice(0, 120));
  assert.match(out, /600: \/\/ line 600/);
});

test('⑥b foldBigReads 永不复发：同一文件「最新一次」read_file 不被抹成摘要，只折更早的重复读；默认预算 64000、keepTail 10', () => {
  const src = fs.readFileSync(path.join(REPO, 'tools', 'caged_coder.mjs'), 'utf8');
  assert.match(src, /CAGE_FOLD_CHARS \|\| 64000/);
  assert.match(src, /foldBigReads\(messages, keepTail = 10\)/);
  const big = (tag) => `${tag}\n` + 'x'.repeat(16500);
  const rc = (id, rel) => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ rel_path: rel }) } }] });
  const messages = [
    { role: 'user', content: 'fix dns' },
    rc('c1', 'lib/interceptor/dns.js'), { role: 'tool', tool_call_id: 'c1', content: big('OLD-DNS') },
    rc('c2', 'lib/interceptor/dns.js'), { role: 'tool', tool_call_id: 'c2', content: big('NEW-DNS') },
    rc('c3', 'repro_5974.test.mjs'), { role: 'tool', tool_call_id: 'c3', content: big('REPRO') },
    ...Array.from({ length: 12 }, (_, i) => ({ role: 'user', content: `filler ${i}` })),
  ];
  const folded = foldBigReads(messages);
  assert.equal(folded, 1, `只应折叠 1 条旧重复读，实际 ${folded}`);
  assert.ok(messages[2].content.length <= 120 && messages[2].content.startsWith('[已折叠 read_file lib/interceptor/dns.js'), messages[2].content);
  assert.equal(messages[4].content.length, 'NEW-DNS\n'.length + 16500, '最新一次 dns.js 读取被误折叠');
  assert.ok(messages[4].content.startsWith('NEW-DNS'));
  assert.equal(messages[6].content.length, 'REPRO\n'.length + 16500, '只读过一次的大文件被误折叠');
  assert.equal(foldBigReads(messages), 0, '折过的不应重复折');
});

test('⑦ runCagedCodingTask 首条提示词真带 [世界模型·工作区真实地图]（含根目录真实文件）和 [五维定位罗盘]', async (t) => {
  const ws = mk('ws7'); const dd = mk('dd7');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(ws, 'repro_5974.test.mjs'), '// repro\n', 'utf8');
  fs.mkdirSync(path.join(ws, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dd, 'scene_world.json'), JSON.stringify({ nodes: [{ id: 'n_entry', rawRefs: ['lib/index.js'] }] }), 'utf8');
  const bodies = [];
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { role: 'assistant', content: '只读看看' } }] }) }; };
  await runCagedCodingTask({ task: '看一下 repro_5974.test.mjs 为什么红', workspace: ws, dataDir: dd, maxSteps: 2, fetchImpl });
  assert.ok(bodies.length >= 1, '上游一次都没被调用');
  const first = bodies[0].messages.find((m) => m.role === 'user').content;
  assert.match(first, /\[世界模型·工作区真实地图\]/, first.slice(0, 400));
  assert.match(first, /repro_5974\.test\.mjs/, '根目录真实文件名必须出现在地图里');
  assert.match(first, /lib\//, '顶层子目录必须出现');
  assert.match(first, /n_entry/, 'scene_world.json 的节点必须被提炼进地图');
  assert.match(first, /\[五维定位罗盘\] 象限=[A-Z_]+/, first.slice(0, 400));
});

test('⑧ 工具遥测 + 幂等信念：toolStats 随返回挂出；同一测试连续两次跑绿不再报 belief:fail(SAME_CLAIM_ACTIVE)；/api/world/tool-telemetry 200 且不写盘', async (t) => {
  const ws = mk('ws8'); const dd = mk('dd8');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(dd, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(ws, 'green.test.mjs'), "import test from 'node:test';\ntest('g', () => {});\n", 'utf8');
  const toolCall = (id) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'run_node_test', arguments: JSON.stringify({ test_files: ['green.test.mjs'] }) } }] } }] });
  const replies = [toolCall('c1'), toolCall('c2'), { choices: [{ message: { role: 'assistant', content: '跑完了' } }] }];
  const bodies = [];
  const fetchImpl = async (_u, init) => { bodies.push(JSON.parse(init.body)); const r = replies[Math.min(bodies.length - 1, replies.length - 1)]; return { ok: true, status: 200, text: async () => JSON.stringify(r) }; };
  const r = await runCagedCodingTask({ task: '把绿测试跑两遍', workspace: ws, dataDir: dd, maxSteps: 5, fetchImpl });
  assert.ok(r.toolStats && r.toolStats.run_node_test, `返回缺 toolStats: ${JSON.stringify(r.toolStats)}`);
  assert.equal(r.toolStats.run_node_test.calls, 2);
  assert.equal(r.toolStats.run_node_test.fails, 0);
  assert.ok(r.toolStats.run_node_test.totalMs >= 0);
  const toolMsgs = bodies.flatMap((b) => b.messages).filter((m) => m.role === 'tool').map((m) => String(m.content));
  assert.ok(toolMsgs.some((c) => /\[三流扇出\]/.test(c)), '应至少有一次三流扇出输出：' + toolMsgs.map((c) => c.slice(-200)).join('||'));
  assert.ok(!toolMsgs.some((c) => /SAME_CLAIM_ACTIVE/.test(c)), '重复跑绿不许再出现 SAME_CLAIM_ACTIVE：' + toolMsgs.map((c) => c.slice(-200)).join('||'));
  assert.ok(!toolMsgs.some((c) => /belief:fail/.test(c)), '不许出现 belief:fail');
  const disk = JSON.parse(fs.readFileSync(path.join(dd, 'tool_telemetry.json'), 'utf8'));
  assert.equal(disk.run_node_test.calls, 2);
  assert.deepEqual(Object.keys(disk.run_node_test).sort(), ['calls', 'fails', 'totalMs'], '遥测只许存次数/失败/耗时');

  const app = createCageApp({ dataDir: dd, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); });
  const before = snap(dd); const bytes = fs.readFileSync(path.join(dd, 'tool_telemetry.json'), 'utf8');
  const res = await fetch(`http://127.0.0.1:${port}/api/world/tool-telemetry`);
  assert.equal(res.status, 200);
  const j = await res.json();
  const row = j.tools.find((x) => x.name === 'run_node_test');
  assert.ok(row && row.calls === 2 && row.failRate === 0, JSON.stringify(j));
  assert.equal(snap(dd), before, 'tool-telemetry 端点不许新增文件');
  assert.equal(fs.readFileSync(path.join(dd, 'tool_telemetry.json'), 'utf8'), bytes, 'tool-telemetry 端点不许改写遥测文件');
});

test('④ post_code_audit：精准抓出裸 catch {} 夹具报 SWALLOWED_CATCH，干净夹具不报', (t) => {
  const root = mk('audit'); const data = mk('auditdata');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  for (const d of ['core', 'tools', 'cage-app', 'tests']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'swallow.mjs'), 'export function f() {\n  try { JSON.parse("{"); } catch {}\n}\n', 'utf8');
  const r = runPostCodeAudit({ rootDir: root, dataDir: data });
  const hit = (r.findings || []).filter((f) => f.kind === 'SWALLOWED_CATCH');
  assert.ok(hit.length >= 1, `必须报 SWALLOWED_CATCH，实际 ${JSON.stringify(r.findings)}`);
  assert.ok(r.swallowedCatches.some((s) => /swallow\.mjs/.test(s.file) && s.line === 2), JSON.stringify(r.swallowedCatches));
  fs.writeFileSync(path.join(root, 'core', 'swallow.mjs'), 'export function f() {\n  try { JSON.parse("{"); } catch (e) { return String(e); }\n}\n', 'utf8');
  const clean = runPostCodeAudit({ rootDir: root, dataDir: data });
  assert.equal(clean.swallowedCatches.length, 0, JSON.stringify(clean.swallowedCatches));
});

test('⑤ host-tools 端点与 MCP 真可调不写盘；observeSelf 支持 maxSummaryBytes；真接线全空', async (t) => {
  const dir = mk('app');
  const app = createCageApp({ dataDir: dir, upstream: 'http://127.0.0.1:9/v1', port: 0, modelWhitelist: [] });
  const { port } = await app.start();
  t.after(async () => { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const before = snap(dir);
  const res = await fetch(`http://127.0.0.1:${port}/api/world/host-tools`);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.ok(j.availableIds.includes('node'));
  assert.equal(snap(dir), before, 'host-tools 端点不许写盘');

  const mdir = mk('mcp'); t.after(() => fs.rmSync(mdir, { recursive: true, force: true }));
  const rep = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'detect_host_tools', arguments: {} } }, { dataDir: mdir, rootDir: REPO });
  const mj = JSON.parse(rep.result.content[0].text);
  assert.ok(mj.availableIds.includes('node'));
  assert.equal(fs.readdirSync(mdir).length, 0, 'MCP detect_host_tools 不许写盘');

  const w = createSceneWorld();
  const g = growSceneNode(w, { id: 'n1', parentId: null, scale: 1, rawRefs: ['r#1-' + 'x'.repeat(120)] });
  assert.equal(g.ok, true, JSON.stringify(g));
  const loose = observeSelf(w, { maxSummaryBytes: 2000 });
  const tight = observeSelf(w, { maxSummaryBytes: 10 });
  assert.equal(loose.bloatedNodes.length, 0, JSON.stringify(loose));
  assert.ok(tight.bloatedNodes.includes('n1'), JSON.stringify(tight));

  const h = checkArchitectureHealth(REPO);
  assert.deepEqual(h.reverseDeps, []);
  assert.deepEqual(h.orphans, []);
  assert.deepEqual(h.fakeWired, []);
});

test('⑦ edit_file：磁盘是 CRLF、LLM 传 LF 的 old_string 也必须命中，且落盘仍是 CRLF（Windows 克隆仓库回归锁）', (t) => {
  const ws = mk('crlf'); const data = mk('crlf-data');
  t.after(() => { fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  const file = path.join(ws, 'dns.js');
  fs.writeFileSync(file, 'function a() {\r\n  return 1;\r\n}\r\nfunction b() {\r\n  return 2;\r\n}\r\n', 'utf8');
  const ex = createToolExecutor({ workspace: ws, dataDir: data });
  ex.execTool('read_file', { rel_path: 'dns.js' });
  const r = ex.execTool('edit_file', { rel_path: 'dns.js', old_string: 'function b() {\n  return 2;\n}', new_string: 'function b() {\n  return 22;\n  // edited\n}' });
  assert.match(r, /^OK: edited/, r);
  const out = fs.readFileSync(file, 'utf8');
  assert.equal(out, 'function a() {\r\n  return 1;\r\n}\r\nfunction b() {\r\n  return 22;\r\n  // edited\r\n}\r\n');
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, '不许混入裸 LF');
  const miss = ex.execTool('edit_file', { rel_path: 'dns.js', old_string: '12: function zzz() {\n', new_string: 'x' });
  assert.match(miss, /未在 dns\.js 中找到/);
  assert.match(miss, /行号前缀/);
});
