import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backup, openDb, setPlayers, getPlayers } from '../src/db.ts';

test('backup writes one readable copy a day and keeps the newest 14', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dawgs-'));
  const db = openDb(join(dir, 'dawgs.db'));
  setPlayers(db, ['A#NA1']);
  const out = join(dir, 'backups');
  const made = backup(db, out, 14, new Date('2026-12-03T05:00:00Z'));
  assert.equal(made, join(out, 'dawgs-2026-12-03.db'));
  assert.equal(backup(db, out, 14, new Date('2026-12-03T23:00:00Z')), undefined);
  assert.deepEqual(getPlayers(new DatabaseSync(made!), []), ['A#NA1']);

  for (let d = 1; d <= 20; d++) writeFileSync(join(out, `dawgs-2026-11-${String(d).padStart(2, '0')}.db`), '');
  backup(db, out, 14, new Date('2026-12-04T05:00:00Z'));
  const kept = readdirSync(out).sort();
  assert.equal(kept.length, 14);
  assert.equal(kept.at(-1), 'dawgs-2026-12-04.db');
});
