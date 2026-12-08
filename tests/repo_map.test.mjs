// tests/repo_map.test.mjs — 结构依赖图核 core/repo_map.mjs + runVerify 吞摘要修复 + 三处真通电（全部跑在 os.tmpdir()）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRepoMap } from '../core/repo_map.mjs';
import { runSelfEvolvingLoop } from '../tools/self_evolving_loop.mjs';
import { runCagedCodingTask, createToolExecutor } from '../tools/caged_coder.mjs';
import { createWorldAdminApi } from '../cage-app/admin_api.mjs';
import { checkArchitectureHealth } from '../core/world_facade.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `rm-${n}-`));
const snap = (d) => fs.readdirSync(d).sort().map((f) => `${f}:${fs.statSync(path.join(d, f)).size}`).join('|');
const put = (root, rel, txt) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, txt); };
function project() {
  const ws = tmp('proj');
  put(ws, 'a.mjs', "import { helper } from './lib/b.mjs';\n// import { fake } from './comment.mjs';\nexport function createWorld({ name }, opts = {}) { return helper(name); }\nexport const VERSION = 3;\nexport class Engine {}\nexport const mk = (x, y) => x + y;\n");
  put(ws, 'lib/b.mjs', "export function helper(n) { return n; }\n");
  put(ws, 'c.js', "const a = require('./a.mjs');\nmodule.exports = { run, other };\nfunction run() {}\n");
  put(ws, 'node_modules/x/i.mjs', "export const nm = 1;\n");
  put(ws, 'tests/t.test.mjs', "export const tt = 1;\n");
  return ws;
}
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const say = (toolCalls, content = null) => ({ role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) });
function scripted(script) {
  const seen = []; let i = 0;
  const fetchImpl = async (_u, init) => { seen.push(JSON.parse(init.body).messages.map((m) => ({ ...m }))); const message = script[Math.min(i++, script.length - 1)]; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message }] }) }; };
  return { fetchImpl, seen };
}

test('① repo_map.mjs <=220 行（5 维立体认知升级，旧上限 130 已放宽）、零相对 import；world_facade.mjs 没塞新核也未被改动', () => {
  const src = read('core/repo_map.mjs');
  assert.ok(src.split(/\r?\n/).length <= 220, `行数 ${src.split(/\r?\n/).length}`);
  const specs = [...src.matchAll(/^import\s.*from\s+'([^']+)'/gm)].map((m) => m[1]);
  assert.ok(specs.length >= 2);
  for (const s of specs) assert.ok(s.startsWith('node:'), `非 node: 依赖 ${s}`);
  assert.ok(!/repo_map|repo-map/.test(read('core/world_facade.mjs')));
  try { assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'core/world_facade.mjs'], { cwd: ROOT, encoding: 'utf8' }).trim(), '', 'world_facade.mjs 有未提交改动'); }
  catch (e) { if (e.code !== 'ENOENT' && e.status === undefined) throw e; }
});

test('② buildRepoMap：抽出 ESM import / CJS require 边 + 完整签名；跳过 node_modules/tests 与注释里的 import', () => {
  const ws = project(); const before = snap(ws);
  const m = buildRepoMap(ws);
  assert.deepEqual([m.ok, m.readOnly], [true, true]);
  assert.deepEqual(m.files.map((f) => f.file).sort(), ['a.mjs', 'c.js', 'lib/b.mjs']);
  const a = m.files.find((f) => f.file === 'a.mjs'); const c = m.files.find((f) => f.file === 'c.js');
  assert.deepEqual(a.imports, ['./lib/b.mjs'], '注释里的 import 不算');
  assert.deepEqual(c.imports, ['./a.mjs']);
  for (const sig of ['createWorld({ name }, opts = {})', 'const VERSION', 'class Engine', 'mk(x, y)']) assert.ok(a.exports.includes(sig), `缺 ${sig}：${a.exports}`);
  assert.deepEqual(c.exports.sort(), ['other', 'run']);
  assert.equal(a.lines, 7); assert.equal(m.fileCount, 3); assert.equal(m.edgeCount, 2);
  assert.match(m.promptText, /^a\.mjs \(7行\) -> imports:\[\.\/lib\/b\.mjs\] \| exports:\[createWorld\(\{ name \}, opts = \{\}\)/m);
  assert.ok(!m.promptText.includes('nm') && !m.promptText.includes('tt'));
  const small = buildRepoMap(ws, { maxChars: 80 }); assert.ok(small.promptText.length <= 80);
  const exact = buildRepoMap(ws, { maxChars: m.promptText.length }); // 边界：正好等于上限时一行都不许丢
  assert.equal(exact.promptText, m.promptText);
  assert.equal(buildRepoMap(ws, { maxChars: m.promptText.length - 1 }).promptText.split('\n').length, 2, '少 1 字符只丢最后一行');
  assert.equal(buildRepoMap(ws, { maxFiles: 1 }).fileCount, 1);
  assert.equal(buildRepoMap(path.join(ws, '不存在')).fileCount, 0);
  assert.equal(snap(ws), before, '只读不写盘');
});

test('③ runVerify 不再吞摘要：verifyFn 返回 { ok:false, summary:"ERR_500" } → 交接单带 ERR_500；error 字段同理', async () => {
  for (const [field, tag] of [['summary', 'ERR_500'], ['error', 'BOOM_E']]) {
    const tasks = [];
    const r = await runSelfEvolvingLoop({ workspace: tmp('v-ws'), dataDir: tmp('v-dd'), goal: 'g', maxRounds: 1,
      verifyFn: () => ({ ok: false, [field]: tag }), coderFn: async ({ task }) => { tasks.push(task); return { ok: false, steps: 1, trace: [] }; } });
    assert.equal(r.ok, false);
    assert.ok(r.history[0].handoffPatch.includes(tag) || r.finalVerify.output === tag, `${field} 摘要丢了：${JSON.stringify(r.history[0])}`);
    assert.equal(r.finalVerify.output, tag);
    assert.ok(tasks.length === 1);
  }
  const t2 = []; await runSelfEvolvingLoop({ workspace: tmp('v2'), dataDir: tmp('v2d'), goal: 'g', maxRounds: 2, verifyFn: () => ({ ok: false, summary: 'ERR_500' }), coderFn: async ({ task }) => { t2.push(task); return { ok: false, trace: [] }; } });
  assert.match(t2[1], /ERR_500/, '第 2 轮交接单必须携带上轮 ERR_500');
});

test('④ GET /api/world/repo-map 200 不写盘；execTool("repo_map") 真可调；开场提示词含 [结构依赖图·RepoMap]', async () => {
  const ws = project(); const dd = tmp('api'); const api = createWorldAdminApi({ dataDir: dd, rootDir: ws });
  const srv = http.createServer((req, res) => { api.handle(req, res, new URL(req.url, 'http://127.0.0.1')).then((h) => { if (!h) { res.writeHead(404); res.end('{}'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const before = snap(dd); const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/world/repo-map`); const j = await res.json();
    assert.equal(res.status, 200); assert.equal(j.readOnly, true); assert.equal(j.fileCount, 3);
    assert.match(j.promptText, /createWorld\(\{ name \}/); assert.equal(snap(dd), before, '只读端点不许写盘');
  } finally { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
  const out = createToolExecutor({ workspace: ws, dataDir: tmp('ex-dd') }).execTool('repo_map', {});
  assert.match(out, /fileCount=3 edgeCount=2/); assert.match(out, /createWorld\(\{ name \}, opts = \{\}\)/);
  const s = scripted([say(null, '看完了')]);
  await runCagedCodingTask({ task: '改 a.mjs', workspace: ws, dataDir: tmp('cc-dd'), fetchImpl: s.fetchImpl, maxSteps: 2 });
  assert.ok(JSON.stringify(s.seen[0]).includes('[结构依赖图·RepoMap]'), '2~60 个文件时开场必须注入');
  const one = tmp('one'); put(one, 'only.mjs', 'export const x = 1;\n');
  const s1 = scripted([say(null, 'ok')]);
  await runCagedCodingTask({ task: '改 only.mjs', workspace: one, dataDir: tmp('cc2'), fetchImpl: s1.fetchImpl, maxSteps: 2 });
  assert.ok(!JSON.stringify(s1.seen[0]).includes('[结构依赖图·RepoMap]'), '只有 1 个文件不注入');
});

test('⑤ check_real_wiring 同款体检：repo_map 有真实入口，reverseDeps/orphans/fakeWired 全空', () => {
  const roots = [ROOT, ...(fs.existsSync('D:/newtype') ? ['D:/newtype'] : [])];
  for (const root of roots) { const h = checkArchitectureHealth(root); assert.deepEqual([h.reverseDeps, h.orphans, h.fakeWired], [[], [], []], `${root}：${JSON.stringify(h).slice(0, 300)}`); }
  assert.match(read('tools/caged_coder.mjs'), /^import \{ buildRepoMap \} from '\.\.\/core\/repo_map\.mjs';$/m);
  assert.match(read('cage-app/admin_api.mjs'), /^import \{ buildRepoMap \} from '\.\.\/core\/repo_map\.mjs';$/m);
});
