import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { allOrNothing } from './refresh.mjs';

test('a refresh that fails halfway puts every file back, or names the ones it could not', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'release-day-'));
  const base = pathToFileURL(directory + '/');
  const before = { 'a.json': Buffer.from('old a\r\n'), 'b.gz': Buffer.from([0, 255, 13, 10]) };
  for (const [file, bytes] of Object.entries(before)) writeFileSync(join(directory, file), bytes);
  const half = () => {
    writeFileSync(join(directory, 'a.json'), 'new a');
    throw new Error('script 2 failed');
  };
  await assert.rejects(allOrNothing(before, base, half), /script 2 failed\nEvery .* restored/);
  for (const [file, bytes] of Object.entries(before))
    assert.deepEqual(readFileSync(join(directory, file)), bytes);
  const lost = { ...before, 'gone/c.json': Buffer.from('c') };
  await assert.rejects(allOrNothing(lost, base, half), /Could not restore: gone\/c\.json/);
  rmSync(directory, { recursive: true });
});
