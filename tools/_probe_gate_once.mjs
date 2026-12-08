// 一次性探针：单独跑 cage_gate 的「反例③·端到端」，把完整 TAP 细节打出来（不参与交付）
import { spawnSync } from 'node:child_process';

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT; // 防嵌套 node --test 静默
const r = spawnSync(process.execPath, [
  '--test',
  '--test-name-pattern=反例③·端到端',
  'tests/cage_gate.test.mjs',
], { encoding: 'utf8', cwd: process.cwd(), env, timeout: 60000 });
console.log('=== STDOUT ===');
console.log(r.stdout || '(empty)');
console.log('=== STDERR ===');
console.log(r.stderr || '(empty)');
console.log('=== STATUS ===', r.status, 'signal:', r.signal, 'err:', r.error && r.error.message);
