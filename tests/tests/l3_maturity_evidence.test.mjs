// Verify true L3 upgrade: physical DROP COLUMN down-migration + independent read-only subprocess runner + L4 gap honestly open
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openJournal, getSchemaStatus, rollbackSchemaTo, appendEvent } from '../kernel/journal.mjs';
import { evaluateMaturitySnapshot } from '../runtime/self_cognition.mjs';

test('L3-PHYSICAL-DOWN-AND-RO-RUNNER proves real physical rollback, read-only isolation, and honest L3 (L4 seam still open)', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ntv3-l3-real-'));
  const dbPath = path.join(d, 'm.sqlite');
  let j = openJournal(dbPath);
  try {
    assert.equal(getSchemaStatus(j).currentVersion, 3);
    assert.equal(j.db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'event_seal'), true);

    // Physical down-migration MUST actually drop the column from SQLite!
    const rb = rollbackSchemaTo(j, 2, { physical: true });
    assert.equal(rb.ok, true);
    assert.equal(rb.physical, true);
    assert.equal(j.db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'event_seal'), false);
    assert.equal(getSchemaStatus(j).currentVersion, 2);
    j.close();

    // Reopen re-applies v3 cleanly & restores physical column!
    j = openJournal(dbPath);
    assert.equal(getSchemaStatus(j).currentVersion, 3);
    assert.equal(j.db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'event_seal'), true);
    appendEvent(j, { projectId: 'ro', subjectId: 's', coord: 'c', revision: 1, receiptId: 'r1', patch: { ok: 1 } });
    j.close();
    j = null;

    // Independent read-only subprocess runner: can read, CANNOT mutate!
    const script = [
      "import { DatabaseSync } from 'node:sqlite';",
      `const db = new DatabaseSync(${JSON.stringify(dbPath)}, { readOnly: true });`,
      "const cnt = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;",
      "let writeBlocked = false;",
      "try { db.exec(\"INSERT INTO schema_migrations VALUES (99, 'hack', 0)\"); } catch { writeBlocked = true; }",
      "console.log(JSON.stringify({ cnt, writeBlocked }));",
    ].join(' ');
    const roOut = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
    assert.equal(roOut.cnt, 1);
    assert.equal(roOut.writeBlocked, true, 'independent read-only runner must be physically unable to write');

    // Maturity now legitimately derives L3 while keeping L4 (extension_seams) honestly open!
    const snap = evaluateMaturitySnapshot();
    assert.equal(snap.ok, true);
    assert.equal(snap.label, 'L3');
    assert.equal(snap.derivedLevel, 3);
    assert.ok(snap.gaps.some((g) => g.id === 'extension_seams'));
  } finally {
    j?.close();
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
