import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('probe', () => {
  const lines = fs.readFileSync(path.join(root, 'cage-app/user_ui.html'), 'utf8').split('\n');
  lines.forEach((l, i) => { if (/warden_token/i.test(l)) console.log('PROBE_HIT ' + (i + 1) + ': ' + l.slice(0, 220)); });
  console.log('PROBE_TOTAL_LINES ' + lines.length);
});
