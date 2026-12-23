import fs from 'node:fs';
import path from 'node:path';

const INV_DIR = path.resolve(import.meta.dirname, '..', 'contracts', 'inventory');
const VALID_STATUS = new Set(['mapped', 'merged', 'deferred', 'dropped']);
const VALID_MS = new Set(['M0', 'M1', 'M2', 'M3', 'M4']);

const frozenPath = path.join(INV_DIR, 'old_baseline_frozen.json');
if (!fs.existsSync(frozenPath)) {
  console.error('INVENTORY_FAIL: missing old_baseline_frozen.json');
  process.exit(1);
}
const frozen = JSON.parse(fs.readFileSync(frozenPath, 'utf8'));
const pairs = [
  ['core91', 'core91.json'],
  ['app99', 'app99.json'],
  ['mcp26', 'mcp26.json'],
  ['pages10', 'pages10.json'],
];

const errors = [];
for (const [key, file] of pairs) {
  const baseList = frozen[key] || [];
  const ledgerPath = path.join(INV_DIR, file);
  if (!fs.existsSync(ledgerPath)) { errors.push(`missing ${file}`); continue; }
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const baseIds = new Set(baseList.map((x) => x.id));
  const ledIds = new Set(ledger.map((x) => x.id));
  if (ledger.length !== ledIds.size) errors.push(`${file}: duplicate ids`);
  for (const id of baseIds) if (!ledIds.has(id)) errors.push(`${file}: missing ${id}`);
  for (const id of ledIds) if (!baseIds.has(id)) errors.push(`${file}: extra ${id}`);
  for (const row of ledger) {
    if (!VALID_STATUS.has(row.status)) errors.push(`${file}:${row.id} bad status`);
    if (!VALID_MS.has(row.milestone)) errors.push(`${file}:${row.id} bad milestone`);
    if (!row.owner || !row.target || !row.acceptanceId) errors.push(`${file}:${row.id} missing required field`);
    if (row.status === 'dropped' && (!row.signedBy || !row.signedAt || !row.signReason)) {
      errors.push(`${file}:${row.id} dropped without signedBy/signedAt/signReason`);
    }
  }
}

if (errors.length) {
  console.error('INVENTORY_GATE_FAIL:\n' + errors.slice(0, 20).join('\n'));
  process.exit(1);
}
console.log('INVENTORY_GATE_PASS', JSON.stringify(frozen.counts));
