// 一次性探针（test 形态，只为拿真实输出）
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hydrateStructures, normalizeEntry, extractTaboos } from '../tools/hydrate_structures.mjs';
import { readNegativeSpace } from '../core/negative_space.mjs';

const EXPERIENCES = [
  { id: 'e1', title: 'Windows 下 execFileSync 找不到模块', trap: '用 cwd 解析相对路径导入模块', howToSucceed: '一律用 pathToFileURL + 相对本文件的绝对路径导入', thinkingAngle: '先分清相对谁', domain: 'coding', hits: 5 },
  { id: 'e2', title: '写文件前不建目录', trap: '临时 dataDir 不存在直接写盘导致 ENOENT', howToSucceed: '任何写盘动作前先 fs.mkdirSync(dir, { recursive: true })', domain: 'coding', hits: 3 },
  { id: 'e3', title: '12天 90秒demo 冷启动排期', scene: '12天 90秒demo 冷启动', domain: 'coding' },
  { id: 'e4', title: '空口口号', trap: '', howToSucceed: '', domain: 'coding' },
];
const RULES = [
  { id: 'r1', rule: '禁止调用 wuying 付费通道', reason: '禁止付费通道', scope: 'user' },
  { id: 'r2', pattern: 'sk-|Bearer', reason: '密钥明文进日志', scope: 'global' },
];

test('PROBE', () => {
  // PROBE2 占位
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const write = (f, d) => fs.writeFileSync(path.join(dir, f), JSON.stringify(d, null, 2), 'utf8');
  write('experiences_data.json', EXPERIENCES);
  write('custom_rules.json', RULES);
  for (const raw of [...EXPERIENCES, ...RULES]) {
    const atom = normalizeEntry(raw, 1);
    console.log(raw.id, '=> trap:', JSON.stringify(atom.trap), '| action:', JSON.stringify(atom.action), '| taboos:', JSON.stringify(extractTaboos(atom)));
  }
  const r = hydrateStructures(dir);
  const ns = readNegativeSpace(dir);
  console.log('counts.taboos =', r.counts.taboos, '| 落盘 taboos =', ns.taboos.length, '| antiChains =', ns.antiChains.length);
  console.log('taboos patterns:', JSON.stringify(ns.taboos.map((t) => t.pattern)));
  console.log('antiChain actions:', JSON.stringify(ns.antiChains.map((a) => a.action)));
});
