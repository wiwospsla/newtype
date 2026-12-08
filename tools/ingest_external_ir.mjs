// tools/ingest_external_ir.mjs — 外部异构原石接入口（零 npm 依赖 · 只组合 core 现成件 · <=145 行）
// 吃 IBM Docling / Crawl4AI / SCIP 等外部结构化 JSON 导出（统一成 { items: [...] }，或直接一个数组）：
//   每条先过圈 1 filterRawStone（缺 verbatimRef / 低惊奇冗余噪音 → 剔除并计入 rejected），
//   通过的走 flowBus.emitProductionEvent 真实落盘 state_ledger.json + beliefs.json + scene_world.json。
// CLI：node tools/ingest_external_ir.mjs --file <ir.json> --data-dir <dir> [--source docling|crawl4ai|scip]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorldFacade } from '../core/world_facade.mjs';
import { filterRawStone } from '../core/niche_restructurer.mjs';

const txt = (x) => (typeof x === 'string' ? x.trim() : '');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 把外部 IR 取成条目数组：{ items: [...] } 或裸数组；其余形状 = null。 */
const itemsOf = (ir) => (Array.isArray(ir) ? ir : isObj(ir) && Array.isArray(ir.items) ? ir.items : null);

/**
 * 返回 { ok:true, sourceType, ingestedCount, filteredCount, rejected:[{index,id,reason}] }。
 * 形状非法 / 缺 dataDir 返回 { ok:false, error }；单条坏数据只计入 rejected，不拖死整批。
 */
export function ingestExternalIR(irPayload, { dataDir, sourceType = 'docling' } = {}) {
  if (!txt(dataDir)) return { ok: false, error: 'MISSING_DATA_DIR' };
  const items = itemsOf(irPayload);
  if (!items) return { ok: false, error: 'BAD_IR_PAYLOAD' };
  const source = txt(sourceType) || 'docling';
  const facade = createWorldFacade(dataDir);
  const seenCues = [];
  const rejected = [];
  let ingestedCount = 0;
  items.forEach((raw, index) => {
    const it = isObj(raw) ? raw : {};
    const id = txt(it.id) || `${source}:${index}`;
    const reject = (reason) => rejected.push({ index, id, reason });
    const gate = filterRawStone(it, seenCues); // 圈 1：先过原石门控
    if (!gate.keep) return reject(gate.reason);
    if (![it.cue, it.action, it.outcome].every(txt)) return reject('BAD_ARGS'); // 账本要求 cue/action/outcome 齐全，先拦住免得只落半条
    const r = facade.flowBus.emitProductionEvent({
      id, cue: it.cue, action: it.action, outcome: it.outcome, contextKey: txt(it.contextKey) || 'default',
      verbatimRef: it.verbatimRef, scope: it.scope, claim: it.claim, nodeId: it.nodeId, label: it.label,
      profile: isObj(it.profile) ? it.profile : undefined, passed: it.passed !== false,
    });
    if (!r.ok) return reject(r.error);
    if (r.fannedOut.ledger?.ok === false) return reject(`LEDGER_${r.fannedOut.ledger.error}`);
    seenCues.push(txt(it.cue)); // 同批里同一个 cue 再来就是冗余，除非它自带惊奇/干预
    ingestedCount += 1;
  });
  return { ok: true, sourceType: source, ingestedCount, filteredCount: rejected.length, rejected };
}

/** CLI 入口：只在被直接执行时跑，被 import 时零副作用。 */
function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const file = arg('--file'); const dataDir = arg('--data-dir');
  if (!file || !dataDir) { console.error('用法: node tools/ingest_external_ir.mjs --file <ir.json> --data-dir <dir> [--source docling]'); return 2; }
  let ir;
  try { ir = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); } catch (e) { console.error(JSON.stringify({ ok: false, error: `READ_FAIL: ${e.message}` })); return 1; }
  const r = ingestExternalIR(ir, { dataDir: path.resolve(dataDir), sourceType: arg('--source') });
  console.log(JSON.stringify(r, null, 1));
  return r.ok ? 0 : 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
