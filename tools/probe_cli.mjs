// tools/probe_cli.mjs — newtype probe 子命令：对目录跑主动谦卑试探（只读，不写目标目录）。零外部依赖。
// 用法：newtype probe [dir] [--purpose "..."] [--rounds N]
import fs from 'node:fs';
import path from 'node:path';
import { createActiveViewLoop } from '../cage-app/active_view_loop.mjs';
import { synthesizeUpstreamReport } from '../core/mediator_governor.mjs';
import { noteFault } from '../core/safe_io.mjs';

const CAVITIES = ['entry', 'core', 'data', 'tests'];
const has = (dir, names) => names.some((n) => { try { return fs.existsSync(path.join(dir, n)); } catch (e) { return noteFault('probe_cli.exists', e, false); } });
const PRESENT = { entry: ['index.mjs', 'main.mjs', 'cli.mjs', 'index.js', 'app.mjs', 'src/index.mjs', 'package.json'], core: ['src', 'core', 'lib'], data: ['data', 'db'], tests: ['tests', 'test', '__tests__'] };

/** 跑 rounds 轮主动谦卑试探；目标目录只读。返回最后一轮 4 感 / 谦卑更新 / 统御官 L1 汇报 */
export async function runProbe({ targetDir = '.', purpose = '', rounds = 1, embeddingUrl = '', comfyUrl = '' } = {}) {
  const dir = path.resolve(String(targetDir));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { ok: false, error: 'TARGET_NOT_DIR' };
  const loop = createActiveViewLoop({ dataDir: dir, getBaseViews: () => [], embeddingUrl, comfyUrl });
  const actualEntities = CAVITIES.filter((c) => has(dir, PRESENT[c]));
  const n = Math.max(1, Math.min(10, Math.floor(Number(rounds)) || 1)); let r = null;
  for (let i = 0; i < n; i++) r = await loop.runProbeRound({ purpose, desiredEntities: CAVITIES, actualEntities });
  const report = synthesizeUpstreamReport([r.governorSource], { level: 'L1' });
  return { ok: true, targetDir: dir, rounds: n, actualEntities, hypothesis: r.hypothesis, fourSenses: r.fourSenses, humbleUpdate: r.humbleUpdate, governorSource: r.governorSource, report, status: loop.getStatus() };
}

export async function mainProbe(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2); const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; }
    } else pos.push(argv[i]);
  }
  const r = await runProbe({ targetDir: pos[0] ?? '.', purpose: typeof flags.purpose === 'string' ? flags.purpose : '', rounds: Number(flags.rounds ?? 1), embeddingUrl: process.env.CAGE_EMBEDDING_URL || '', comfyUrl: process.env.CAGE_COMFY_URL || '' });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`); return r.ok ? 0 : 1;
}
