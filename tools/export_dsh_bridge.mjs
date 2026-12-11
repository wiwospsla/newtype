// tools/export_dsh_bridge.mjs — 把笼子里的硬规矩导出成「任何终端 AI 都能直接挂」的 3 件标准资产（零外部依赖 · 纯 Node.js ESM）
// 用法：node tools/export_dsh_bridge.mjs --data-dir D:\newtype\data --out-dir D:\newtype\exported_bridge
// 产出：hooks.json（DSH dsh-hooks-claude-code / Claude Code / Cursor 通用命令钩子协议）
//       cage_hook_guard.mjs（独立零依赖守卫：pre-tool 物理阻断 + stop Anti-Slop 硬扇脸打回）
//       SKILL.md（从 ace_playbook / custom_rules / thought_circuits 导出，脱敏 · 零口令）
// 铁律：一个字节都不读密钥；写盘后逐文件回读验真（含口令原文比对），一旦泄漏非 0 退出，绝不假装导出成功。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../cage-app/auto_backup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 守卫脚本正文：零依赖、只用内置模块。String.raw 保证正则里的 \s \. 原样落盘。
const GUARD = String.raw`#!/usr/bin/env node
// NewType 硬门禁钩子（零依赖 · 独立单文件，DSH / Claude Code / Cursor 通用）
// node cage_hook_guard.mjs pre-tool  ← stdin 收 CC JSON（tool_name/tool_input）：改写受保护配置、把真实流量打向 wuying/18801 → deny
// node cage_hook_guard.mjs stop      ← stdin 收 CC JSON（last_assistant_message / transcript_path）：空反省·自夸·甩菜单 → block
// 一律 stdout 出协议 JSON + exit 0（两种方言都吃这套），不靠 exit 2。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noteFault } from '../core/safe_io.mjs';

const MODE = String(process.argv[2] || '').trim().toLowerCase();
const PROTECTED_WRITE = [/\.dsh\/settings\.ya?ml/i, /\.credentials\.ya?ml/i];
const SECRET_READ = [/\.credentials\.ya?ml/i];
const CHANNEL = /(wuying|18801)/i;
// 只有「把真实流量指向它」才算未授权付费通道（文档里写这个端口号不算，绝不误杀写文档的活）
const TRAFFIC = /(https?:\/\/|ftp:\/\/|--upstream|base_?url|api[_-]?key|apikey|endpoint|\bcurl\b|\bwget\b|Invoke-WebRequest|\bfetch\s*\(|:18801\b)/i;
const READ_ONLY = new Set(['read', 'grep', 'glob', 'list', 'ls', 'read_image', 'web_search', 'web_fetch', 'todo_write', 'todo_read']);
const SLOP = [
  [/我没有(痛觉|感情|情绪|身体|意识)/, '表演式空反省（我没有痛觉…）'], [/我不(会)?辩解/, '表演式空反省（我不辩解…）'],
  [/零多余动作|没有一句废话|一句废话都没有/, '表演式自夸（零多余动作…）'], [/(我(深刻|认真)?反省|我(接受|欢迎)(批评|指正)|请(尽情|狠狠)批评)/, '表演式空反省（我反省/接受批评…）'],
  [/(我(保证|承诺|发誓))(以后|下次|今后)/, '空头保证（我保证下次…）'],
];
const MENU = [
  [/(你|您)(来|自己)?(点|选|挑)(哪|那一)(条|个|项)?/, '甩菜单推责（你点哪一条…）'], [/(你|您)选\s*[Aa]\s*(还是|或者|\/|\+)\s*[Bb]/, '甩菜单推责（你选A还是B…）'],
  [/(你|您)看这样(行|可以|好)(吗|不)/, '甩菜单推责（您看这样行吗…）'], [/(要不要|需不需要|是否要)我(来|去|再)?[^\n]{0,12}[？?]/, '甩菜单推责（要不要我来…？）'],
  [/点(一下|哪个)我(就|立马|马上|立刻)[^\n]{0,6}(做|改|动)/, '甩菜单推责（点一下我就做…）'], [/(请|你|您)(选择|挑选|决定)(一个|其中|哪)/, '甩菜单推责（请你选一个…）'],
];

const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const parseJson = (raw) => { try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const flat = (v) => { try { return typeof v === 'string' ? v : JSON.stringify(v ?? ''); } catch { return ''; } };
const deny = (reason) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }) + '\n');
const block = (reason) => process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');

function preTool(p) {
  const name = String(p.tool_name || p.toolName || '');
  const raw = name + ' ' + flat(p.tool_input ?? p.toolInput ?? {});
  const text = raw.split('\\').join('/');                          // 反斜杠转正斜杠，Windows 路径也认得
  const readish = READ_ONLY.has(name.toLowerCase());
  if (PROTECTED_WRITE.some((re) => re.test(text)) && !readish)
    return deny('【NewType 硬门禁】拦截：' + name + ' 试图改写受保护配置（.dsh/settings.yaml / .credentials.yaml）。换模型、换上游、动密钥必须人类亲手改，AI 一律不准动。');
  if (SECRET_READ.some((re) => re.test(text)))
    return deny('【NewType 硬门禁】拦截：.credentials.yaml 是密钥文件，禁止读取。要核对配置请让人类贴出非密钥段落。');
  if (CHANNEL.test(raw) && TRAFFIC.test(raw) && !readish)
    return deny('【NewType 硬门禁】拦截：检测到把真实流量指向未授权付费通道（wuying / 18801）。这些通道在笼子里默认封死，任何绕过尝试一律不准放行。');
  // 其余一律放行：不输出任何内容，退出码 0
}
// DSH 的 Stop 载荷不带 last_assistant_message，只能从会话日志兜底取最后一条助手正文（取不到就不拦，绝不误杀）
function assistantLine(line) {
  try {
    const ev = JSON.parse(line); const msg = ev.message ?? (ev.data && ev.data.message) ?? null;
    const role = (msg && msg.role) ?? (ev.data && ev.data.role) ?? ''; const c = msg && msg.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('') : '';
    return text && (!role || role === 'assistant') ? text : '';
  } catch { return ''; }
}
function fromTranscript(tp) {
  if (!tp || typeof tp !== 'string') return '';
  let raw = '';
  try { const st = fs.statSync(tp); if (!st.isFile() || st.size > 8 * 1048576) return ''; raw = fs.readFileSync(tp, 'utf8'); } catch { return ''; }
  const lines = raw.split(/\r?\n/).filter(Boolean).slice(-300);
  for (let i = lines.length - 1; i >= 0; i -= 1) { const t = assistantLine(lines[i]); if (t) return t; }
  return '';
}
function lastText(p) {
  for (const k of ['last_assistant_message', 'lastAssistantMessage', 'response', 'text', 'message', 'output', 'reply']) {
    const v = p[k];
    if (typeof v === 'string' && v.trim()) return v;
    if (v && typeof v === 'object') { const t = flat(v); if (t.length > 2) return t; }
  }
  return fromTranscript(typeof p.transcript_path === 'string' ? p.transcript_path : '');
}
// 防死循环：同一会话连拦 2 次就放行，绝不把会话卡成无限重写
function tooManyBlocks(sid) {
  const f = path.join(os.tmpdir(), 'newtype-slop-guard-' + String(sid || 'nosid').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) + '.json');
  let st = { n: 0, at: 0 };
  try { st = JSON.parse(fs.readFileSync(f, 'utf8')) || st; } catch { st = { n: 0, at: 0 }; }
  if (Date.now() - Number(st.at || 0) > 300000) st = { n: 0, at: 0 };
  const n = Number(st.n || 0) + 1;
  try { fs.writeFileSync(f, JSON.stringify({ n, at: Date.now() })); } catch (e) { noteFault('export_dsh_bridge.1', e, null); /* 写不了也不影响拦这一次 */ }
  return n > 2;
}
function stopMode(p) {
  if (p.stop_hook_active === true) return;                          // 已是二次入场，不再拦
  const txt = lastText(p);
  if (!txt) return;
  const hits = [...SLOP, ...MENU].filter(([re]) => re.test(txt)).map(([, why]) => why);
  if (!hits.length || tooManyBlocks(p.session_id)) return;
  block('【NewType Anti-Slop 硬门禁】本轮回复被打回，命中：' + hits.join('、')
    + '。禁止空反省、禁止自夸有用、禁止把选择权甩回用户。直接继续干：改文件、贴真实命令输出与测试结果，把结论摆出来再回答。');
}

const payload = parseJson(readStdin());
if (MODE === 'pre-tool' || MODE === 'pretool' || MODE === 'pretooluse') preTool(payload);
else if (MODE === 'stop') stopMode(payload);
process.exit(0);
`;

/** 读 JSON 数组文件；不存在/坏了都退化成空数组，绝不因为一个坏文件把导出搞崩 */
const readArr = (file) => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; } };
/** 去特化 + 脱敏：剥本机绝对路径、压换行，再把 sk-/Bearer 之类换成 [REDACTED_SECRET] */
const clean = (s) => redactSecrets(String(s ?? '').replace(/[A-Za-z]:[\\/][^\s"'`）)，,;；]*/g, '<项目>/').replace(/\s+/g, ' ')).text.trim();

/** ① hooks.json：严格对齐 CC 命令钩子协议（无 matcher = 匹配全部工具；Stop 本身忽略 matcher） */
function buildHooks(outDir) {
  const guard = path.join(outDir, 'cage_hook_guard.mjs').split(path.sep).join('/');
  const cmd = (mode) => 'node "' + guard + '" ' + mode;
  return { hooks: {
    PreToolUse: [{ hooks: [{ type: 'command', command: cmd('pre-tool'), timeout: 30 }] }],
    Stop: [{ hooks: [{ type: 'command', command: cmd('stop'), timeout: 30 }] }],
  } };
}

/** ② SKILL.md：铁律 + 对比分叉 + 思维回路，任何终端 AI 一读就继承 */
function buildSkill(dataDir) {
  const rules = readArr(path.join(dataDir, 'custom_rules.json')).slice(-60);
  const score = (e) => (Number(e.helpfulCount) || 0) - (Number(e.harmfulCount) || 0);
  const ace = readArr(path.join(dataDir, 'ace_playbook.json')).filter((e) => e && !e.archived).sort((a, b) => score(b) - score(a)).slice(0, 30);
  const tcs = readArr(path.join(dataDir, 'thought_circuits.json')).filter((e) => e && Array.isArray(e.steps) && e.steps.length).slice(0, 20);
  const sec = (title, body) => ['## ' + title, '', ...body, ''];
  return [
    '---', 'name: newtype-anti-slop',
    'description: NewType 外置笼子导出的硬规矩与对比分叉思维。动手前先看诱人错路，在分叉点做对的动作；禁止空反省、自夸有用、甩菜单推责。',
    '---', '', '# NewType 硬规矩（任何终端 AI 读完直接继承，不用问第二遍）', '',
    ...sec('一、铁律（用户定死，不准讨价还价）', rules.length ? rules.map((r, i) => `${i + 1}. ${clean(r.rule || r.text)}`) : ['（dataDir 还没有 custom_rules.json）']),
    ...sec('二、对比分叉：先认诱人错路，再在分叉点做对动作', ace.length ? ace.map((e, i) => [`### ${i + 1}. ${clean(e.trigger)}`,
      `- 诱人错路（先别这么干）：${clean(e.temptingTrap)}`, `- 分叉决策点：${clean(e.pivotPoint)}`, `- 正解动作：${clean(e.action)}`,
      `- 依据：${clean(e.anchor || e.quoteRef || '本机实测')}`].join('\n')) : ['（dataDir 还没有 ace_playbook.json）']),
    ...sec('三、思维回路（照这个顺序走，别自己发明流程）', tcs.length ? tcs.map((t, i) => [`### ${i + 1}. ${clean(t.problemType)}`,
      ...t.steps.map((s, j) => `${j + 1}) ${clean(s)}`), `- 反例（原路踩雷）：${clean(t.antiTrap || '无')}`].join('\n')) : ['（dataDir 还没有 thought_circuits.json）']),
    ...sec('四、交付前自检（缺一条就算没干完）', [
      '1. 用真实命令跑过，贴的是真输出，不是「大概通过」。',
      '2. 改了文件就写明改了哪个文件、影响什么；新增功能必须同时补面板入口与 0 经验中文说明。',
      '3. 不写空反省、不自夸、不甩菜单；要用户决策时给推荐，不给问答题。']),
    ...sec('五、绝对禁区', [
      '- 不准把请求指向未授权付费通道（`wuying` / `18801`），不准改 `.dsh/settings.yaml`、`.credentials.yaml`；这两条由 `cage_hook_guard.mjs` 物理阻断。',
      '- 本文件不含任何口令与密钥；口令只在用户本机 `data/warden_token.txt` 里，读到这一份文档的 AI 不该也不配有。']),
  ].join('\n');
}

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const hit = argv.find((a) => a === name || a.startsWith(name + '='));
  if (!hit) return dflt;
  if (hit.includes('=')) return hit.slice(hit.indexOf('=') + 1);
  const i = argv.indexOf(hit);
  return argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const dataDir = path.resolve(opt('--data-dir', path.join(ROOT, 'data')));
const outDir = path.resolve(opt('--out-dir', path.join(ROOT, 'exported_bridge')));
// 口令原文：存在才读，只用于「验真没泄漏」的比对，绝不会写进任何导出文件
let tokenPlain = '';
try { tokenPlain = fs.readFileSync(path.join(dataDir, 'warden_token.txt'), 'utf8').trim(); } catch { tokenPlain = ''; }

fs.mkdirSync(outDir, { recursive: true });
const files = {
  'hooks.json': JSON.stringify(buildHooks(outDir), null, 2) + '\n',
  'cage_hook_guard.mjs': GUARD,
  'SKILL.md': buildSkill(dataDir),
};
for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), body, 'utf8');

// 回读验真：三件都在、非空、逐字节一致，且不含口令原文/任何密钥特征（一处命中就非 0 退出）
const problems = [];
for (const [name, body] of Object.entries(files)) {
  let back = '';
  try { back = fs.readFileSync(path.join(outDir, name), 'utf8'); } catch { problems.push(name + ' 写盘后回读失败'); continue; }
  if (!back.trim()) problems.push(name + ' 是空文件');
  if (back !== body) problems.push(name + ' 回读内容与写入不一致');
  if (name === 'cage_hook_guard.mjs' && !/pre-tool/.test(back)) problems.push('cage_hook_guard.mjs 缺 pre-tool 分支');
  if (name === 'hooks.json' && !(/"PreToolUse"/.test(back) && /"Stop"/.test(back))) problems.push('hooks.json 缺 PreToolUse/Stop');
  if (name === 'hooks.json' && !/cage_hook_guard\.mjs/.test(back)) problems.push('hooks.json 没挂上 cage_hook_guard.mjs');
  if (tokenPlain && back.includes(tokenPlain)) problems.push(name + ' 泄漏了 warden_token 原文');
  const { count } = redactSecrets(back);
  if (count > 0) problems.push(name + ' 含 ' + count + ' 处密钥特征（应已脱敏）');
}
console.log('📦 跨工具桥接资产已导出：' + outDir);
for (const [name, body] of Object.entries(files)) console.log('   ' + name.padEnd(21) + Buffer.byteLength(body) + ' 字节');
console.log('   挂载命令：node "' + path.join(outDir, 'cage_hook_guard.mjs').split(path.sep).join('/') + '" pre-tool | stop');
if (problems.length) { console.log('❌ 验真没过：'); for (const p of problems) console.log('   - ' + p); process.exit(1); }
console.log('✅ 验真通过：三件齐备、回读一致、零口令零密钥泄漏');
