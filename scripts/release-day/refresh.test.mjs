import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { allOrNothing, checkRevision, testsNote } from './refresh.mjs';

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

test("a typed revision has to be on the item generator's v2 branch", async () => {
  const revision = 'a'.repeat(40);
  const asked = [];
  const answer = (status) => async (url) => {
    asked.push(url);
    return { status };
  };
  await checkRevision(revision, answer('behind'));
  await checkRevision(revision, answer('identical'));
  assert.match(asked[0], new RegExp(`/compare/v2\\.\\.\\.${revision}$`));
  for (const status of ['ahead', 'diverged'])
    await assert.rejects(checkRevision(revision, answer(status)), /not on .* v2 branch/);
});

test('failed tests say that the refreshed files are kept, and how to undo them', () => {
  assert.equal(testsNote(false, ['a.json']), 'Tests: passed');
  assert.equal(testsNote(true, []), 'Tests: FAILED, see above');
  const note = testsNote(true, ['a.json', 'b.gz']);
  assert.match(note, /FAILED, see above\nThe refreshed files are still there\./);
  assert.match(note, /git restore a\.json b\.gz$/);
});
