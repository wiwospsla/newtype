// tests/_probe_layout.test.mjs — 只读探针：谁引用了 engine.mjs / world_model_bt.mjs
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', '.git', 'data', 'data_review', '全部_大包']);
function* walk(d) {
  let es = [];
  try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of es) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p); else if (/\.(mjs|js|cmd|json)$/.test(e.name)) yield p;
  }
}
test('probe: who references', () => {
  for (const f of walk(root)) {
    if (f.endsWith('_probe_layout.test.mjs')) continue;
    let src = ''; try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
    src.split('\n').forEach((l, i) => { if (/engine\.mjs|world_model_bt/.test(l) && /import|require|from/.test(l)) console.log(`REF ${path.relative(root, f)}:${i + 1}: ${l.trim().slice(0, 140)}`); });
  }
});
