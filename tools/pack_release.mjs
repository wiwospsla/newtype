// tools/pack_release.mjs — 一键打出可分发交付包（零外部 npm 依赖 · 纯 Node.js ESM）
// 红线：warden_token.txt / backups/ / live_traces.json / upstream_alerts.json / adaptive_cage.json / .staging-* / 全部_大包
//       一个字节都不许进包；文本 JSON/MD 一律再过一遍 redactSecrets 内容级密钥脱敏；
//       打完必须 tar -tzf 回读清单验真，口令文件一旦出现在清单里就非 0 退出（绝不假装备份成功）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../cage-app/auto_backup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.env.CAGE_PACK_OUT || path.join(path.dirname(ROOT), 'newtype_release.tar.gz'));
const DIRS = ['cage-app', 'core', 'tools', 'tests', 'gates', '.gate-meta', '.github', 'rules'];
const FILES = ['package.json', 'LICENSE', 'README.md', 'PROJECT_INTRO.txt', 'PROJECT_TREE.md', 'CORE_MODULES_MAP.md', 'DESIGN.md', 'DSH_STYLE_INTRO.md','NEWTYPE_4ROLE_WORKFLOW.md', '极简上手指南.md', '详细上手指南.md', 'NewType_全量思想理论与工程架构总纲_v3.txt', 'AI_AND_CONTRIBUTOR_MAINTENANCE_GUIDE.txt', '项目排查与修复速查手册.txt', '启动笼子面板.cmd', '.coderabbit.yaml', '专家级项目复盘与共通经验合集.md', 'Dockerfile', 'docker-compose.yml', '.env.example', 'AUDITOR_CHARTER_V1.md', 'PROGRAMMER_IRON_LAWS.md', 'ANTI_GOODHART_LAWS.md', 'BUGLOG.yaml', 'docs/外部软件接入与使用说明.txt'];
// .claude 只点名收 agents/skills 两个子目录里的 .md（审查员与技能文档）；.claude 根目录的 settings*.json / 本地缓存一概不碰
const CLAUDE_DIRS = ['.claude/agents', '.claude/skills'];
const CLAUDE_EXT = new Set(['.md']);
const DATA = ['experiences_data.json', 'thought_circuits.json', 'evolved_guards.json', 'custom_rules.json', 'allowed_models.json', 'mode_templates.json', 'short_chains.json', 'ace_playbook.json'];
const BANNED = ['warden_token.txt', 'live_traces.json', 'upstream_alerts.json', 'adaptive_cage.json', 'backups', '全部_大包', 'user原话全集.txt', '黑板.md', 'user_data.json', 'quotes.sqlite', 'scold_lessons.json', 'experience_challenges.json', 'kill_switch.json', 'security_audit.jsonl', 'security_approvals.json'];
const TEXT_EXT = new Set(['.json', '.md', '.txt', '.csv']);
const isBanned = (name) => name.startsWith('.staging-') || BANNED.includes(name);
const mb = (n) => (n / 1048576).toFixed(2) + ' MB';
// Windows 自带 bsdtar 按系统 ANSI 代码页写中文条目名（这台机器是 CP936）：先按 UTF-8 解，解出坏码就退回 GBK，清单统计才不会乱码
const decodeListing = (buf) => { const u = buf.toString('utf8'); return u.includes('\uFFFD') ? new TextDecoder('gbk').decode(buf) : u; };

// ① 只按白名单收内容：目录递归收，单文件点名收；撞红线的直接进 skipped 名单，绝不悄悄带上
const picked = []; const skipped = [];
function walk(dir, onlyExt) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const src = path.join(dir, e.name);
    if (isBanned(e.name)) { skipped.push(path.relative(ROOT, src) + '（红线，绝不打包）'); continue; }
    if (e.isDirectory()) { walk(src, onlyExt); continue; }
    if (!e.isFile()) continue;
    if (onlyExt && !onlyExt.has(path.extname(e.name).toLowerCase())) { skipped.push(path.relative(ROOT, src) + '（.claude 只收 .md，不打包）'); continue; }
    if (isDeadTest(src)) continue;
    picked.push(src);
  }
}
// tests/ 里的探针（_probe/_tmp 开头）和顶层 import 了已不存在的 ../src/ 的旧测试，开源包里跑不起来，点名跳过
// 整文件多行匹配：多行 import（import {\n a,\n} from '../src/x'）的路径在后面几行，逐行判断会漏
const OLD_SRC_IMPORT = /^[ \t]*import\b[^;'"]*['"]\.\.\/src\//m;
function isDeadTest(file) {
  const rel = path.relative(ROOT, file);
  const parts = rel.split(path.sep);
  if (parts[0] !== 'tests') return false;
  const name = path.basename(file);
  if (name.startsWith('_probe') || name.startsWith('_tmp')) { skipped.push(rel + '（探针文件，不打包）'); return true; }
  if (!name.endsWith('.mjs')) return false;
  const text = fs.readFileSync(file, 'utf8').split(/\r?\n/).join('\n');
  if (OLD_SRC_IMPORT.test(text)) { skipped.push(rel + '（依赖已不存在的 ../src/，旧死测试）'); return true; }
  const unpacked = unpackedRootRef(name, text);
  if (unpacked) { skipped.push(rel + `（依赖发布包未包含的旧根目录/示例文件 ${unpacked}，外部机器会 ERR_MODULE_NOT_FOUND）`); return true; }
  return false;
}
// 发布包只带 DIRS + FILES 白名单：测试若 import/路径拼接引用了白名单之外的根目录 ../xxx.mjs 或 ../examples/，打进去必炸
// 已知的 5 个旧根目录/示例测试点名兜底（core_handoff 用 PROJECT_ROOT+'cli.mjs' 拼路径，静态正则抓不全）
const LEGACY_ROOT_TESTS = new Set(['dsh_safe_proxy.test.mjs', 'migrate_cli.test.mjs', 'oc_world_app.test.mjs', 'showcase.test.mjs', 'core_handoff.test.mjs']);
const EXAMPLES_REF = /['"]\.\.\/examples\//;                       // import ... from '../examples/...'
const ROOT_MJS_REF = /['"]\.\.\/([^/'"\\]+\.mjs)['"]/g;           // import ... from '../xxx.mjs'
const ROOT_JOIN_REF = /['"]\.\.['"]\s*,\s*['"]([^/'"\\]+\.mjs)['"]/g; // path.resolve(__dirname, '..', 'xxx.mjs')
function unpackedRootRef(name, text) {
  if (LEGACY_ROOT_TESTS.has(name)) return '（旧根目录/示例测试名单）';
  if (EXAMPLES_REF.test(text)) return '../examples/';
  for (const re of [ROOT_MJS_REF, ROOT_JOIN_REF]) {
    for (const m of text.matchAll(re)) if (!FILES.includes(m[1])) return '../' + m[1];
  }
  return '';
}
for (const d of DIRS) { const p = path.join(ROOT, d); if (fs.existsSync(p)) walk(p); else skipped.push(d + '（不存在）'); }
for (const d of CLAUDE_DIRS) { const p = path.join(ROOT, d); if (fs.existsSync(p)) walk(p, CLAUDE_EXT); else skipped.push(d + '（不存在）'); }
for (const f of FILES) { const p = path.join(ROOT, f); if (fs.existsSync(p)) picked.push(p); else skipped.push(f + '（不存在）'); }
// 必带工具点名登记：tools/ 虽整目录递归收，这里再核一遍，缺了直接炸，不悄悄少带
for (const f of ['tools/auto_audit_fix_loop.mjs', 'tools/ds_audit_cycle.mjs', 'tools/release_gate.mjs', 'tools/shishan_scanner.mjs']) { if (!picked.some((p) => path.relative(ROOT, p).split(path.sep).join('/') === f)) throw new Error('发布包缺必带工具：' + f); }
// 统一 UI 静态资产与 3 个新页面点名登记：缺任何一个直接炸（/assets/* 与 /bug-engine /governor /data-replay 路由要读它们）
for (const f of ['cage-app/assets/newtype_theme.css', 'cage-app/assets/newtype_shell.js', 'cage-app/bug_engine_ui.html', 'cage-app/governor_ui.html', 'cage-app/data_replay_ui.html', 'cage-app/data_collector_engine.mjs', 'cage-app/wish_amplifier_engine.mjs', 'cage-app/wish_ledger_store.mjs', 'cage-app/compute_space_hub.mjs', 'cage-app/compute_space_plan.mjs', 'cage-app/wish_preview_ui.html', 'cage-app/user_data_replay_engine.mjs', 'cage-app/governor_taskflow_studio.mjs', 'cage-app/web_body_dispatch.mjs', 'cage-app/smart_context_engine.mjs', 'cage-app/model_health_engine.mjs', 'cage-app/external_bridge_engine.mjs', 'cage-app/mess_to_clarity_engine.mjs', 'cage-app/virtual_commander_engine.mjs', 'cage-app/commander_report_txt.mjs', 'tools/vroid_bridge_adapter.mjs', 'cage-app/vroid_preview_ui.html', 'cage-app/vroid_action_engine.mjs', 'docs/外部软件接入与使用说明.txt']) { if (!picked.some((p) => path.relative(ROOT, p).split(path.sep).join('/') === f)) throw new Error('发布包缺必带 UI 资产/引擎：' + f); }
for (const f of DATA) { const p = path.join(ROOT, 'data', f); if (fs.existsSync(p)) picked.push(p); else skipped.push(`data/${f}（库里还没长出来，跳过）`); }
// 根目录/数据目录里的红线项：存在就点名列进 skipped，证明红线是被真检查过的，不是碰巧没带上
for (const p of ['全部_大包', 'user原话全集.txt', 'data/scold_lessons.json', 'data/backups', 'data/warden_token.txt', 'data/seal_keys.json', 'data/live_traces.json', 'data/upstream_alerts.json', 'data/adaptive_cage.json']) {
  if (fs.existsSync(path.join(ROOT, p))) skipped.push(p + '（红线，绝不打包）');
}

const stageParent = fs.mkdtempSync(path.join(os.tmpdir(), '.staging-pack-'));
const stage = path.join(stageParent, 'newtype');
let exitCode = 0;
try {
  // ② 复制进临时 staging（绝不原地打包、绝不半截发布）
  let copiedBytes = 0;
  for (const src of picked) {
    const dst = path.join(stage, path.relative(ROOT, src));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copiedBytes += fs.statSync(dst).size;
  }
  // ③ 文本 JSON/MD 内容级密钥脱敏（sk-xxx / Bearer / cage_warden= / *_API_KEY= / ?auth= 一律换 [REDACTED_SECRET]）
  let redactedFiles = 0; let redactedCount = 0;
  for (const src of picked) {
    const dst = path.join(stage, path.relative(ROOT, src));
    if (!TEXT_EXT.has(path.extname(dst).toLowerCase())) continue;
    const { text, count } = redactSecrets(fs.readFileSync(dst, 'utf8'));
    if (!count) continue;
    fs.writeFileSync(dst, text); redactedFiles += 1; redactedCount += count;
  }
  // ④ 用系统自带 tar 打包：-C stagingParent newtype，包内根目录就叫 newtype/
  fs.rmSync(OUT, { force: true });
  const pack = spawnSync('tar', ['-czf', path.basename(OUT), '-C', stageParent, 'newtype'], { stdio: 'inherit', cwd: path.dirname(OUT) }); // cwd + 相对名：GNU tar（Git-bash）会把 C: 当远程主机
  if (pack.status !== 0) throw new Error(`tar 打包失败（exit ${pack.status}）`);
  // ⑤ 回读清单验真：stdout 被环境拦下就改成重定向到文件再读，绝不跳过这一步
  const run = spawnSync('tar', ['-tzf', path.basename(OUT)], { maxBuffer: 64 * 1048576, cwd: path.dirname(OUT) });
  let listing = run.stdout ? decodeListing(run.stdout) : '';
  if (run.status !== 0 || !listing) {
    const lf = path.join(stageParent, 'listing.txt');
    const fallback = spawnSync('cmd.exe', ['/d', '/s', '/c', `tar -tzf "${OUT}" > "${lf}"`], { stdio: 'ignore' });
    listing = fallback.status === 0 && fs.existsSync(lf) ? decodeListing(fs.readFileSync(lf)) : '';
  }
  const names = listing.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const leaks = names.filter((n) => n.split('/').some((seg) => isBanned(seg)));
  const size = fs.statSync(OUT).size;
  console.log('📦 交付包已打出：' + OUT);
  console.log(`   包体大小：${size} 字节（${mb(size)}） · tar -tzf 清单 ${names.length} 个条目（含目录） · staging 里 ${picked.length} 个文件 / ${copiedBytes} 字节（${mb(copiedBytes)}）`);
  console.log(`   内容级脱敏：${redactedFiles} 个文本文件命中密钥特征，共替换 ${redactedCount} 处 → [REDACTED_SECRET]`);
  console.log(`   tar -tzf 核验：${names.some((n) => n.endsWith('/warden_token.txt') || n === 'newtype/warden_token.txt') ? '❌ 出现 warden_token.txt' : '✅ 清单里绝不含 warden_token.txt'} · 红线项泄漏 ${leaks.length} 个${leaks.length ? '：' + leaks.join('、') : ''}`);
  console.log(`   包内顶层：${[...new Set(names.map((n) => n.split('/')[1]).filter(Boolean))].sort().join('、')}`);
  if (skipped.length) console.log('   跳过的（不存在或撞红线，如实列出）：' + skipped.join('、'));
  if (!names.length || leaks.length) { exitCode = 1; console.log('❌ 验真没过：包体为空或红线项混进清单，绝不当作打成功了'); }
  else console.log('✅ 验真通过：可分发交付包干净可用');
} catch (e) {
  exitCode = 1;
  console.log('❌ 打包失败：' + (e && e.message ? e.message : e));
} finally {
  fs.rmSync(stageParent, { recursive: true, force: true }); // ⑥ 收工必清暂存目录，绝不留半截 staging
  console.log('🧹 临时 staging 已清掉：' + stageParent);
}
process.exit(exitCode);
