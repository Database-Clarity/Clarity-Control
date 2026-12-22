import { describe, expect, it } from 'vitest';
import { blobContent } from '../../apps/worker/src/github.js';
import { assertOnlySnapshotAdded, assertTarget, planBaseline } from './plan.js';

const at = '2026-12-20T12:00:00.000Z';
const old = '2026-01-01T00:00:00.000Z';
const en = { text: 'English', updatedAt: old, updatedBy: 'editor' };
const file = (hash: number, more: object = {}) =>
  blobContent({ associated: [], hash, text: { en }, ...more });
const items = Object.fromEntries(
  [1, 2, 3, 4, 5].map((hash) => [hash, { name: 'Pulse Monitor', inGameDescription: 'Now.' }]),
);
const plan = (files: Record<string, string>) => planBaseline(files, items, at);

describe('the Bungie baseline', () => {
  it('adds a whole snapshot, changing no existing line', () => {
    const before = file(1);
    const [change] = plan({ 'tooltips/1.json': before }).changes;
    expect(change!.kind).toBe('added');
    expect(JSON.parse(change!.after)).toEqual({
      ...JSON.parse(before),
      bungieSnapshot: { name: 'Pulse Monitor', description: 'Now.', snapshotAt: at },
    });
    expect(Object.keys(JSON.parse(change!.after))).toEqual([
      'associated',
      'hash',
      'bungieSnapshot',
      'text',
    ]);
  });

  it('adds only the name to a snapshot, and keeps a description that already differs', () => {
    const snapshot = { description: 'Before.', snapshotAt: old };
    const result = plan({ 'tooltips/2.json': file(2, { bungieSnapshot: snapshot }) });
    expect(result.openDrift).toEqual([2]);
    expect(result.changes[0]!.kind).toBe('named');
    expect(JSON.parse(result.changes[0]!.after).bungieSnapshot).toEqual({
      name: 'Pulse Monitor',
      ...snapshot,
    });
  });

  it('leaves complete, textless, and custom entries alone', () => {
    const bungieSnapshot = { name: 'Underdog', description: 'Now.', snapshotAt: old };
    const result = plan({
      'tooltips/3.json': file(3, { bungieSnapshot }),
      'tooltips/4.json': file(4, { text: {} }),
      'tooltips/9.json': file(9),
    });
    expect(result).toEqual({
      changes: [],
      openDrift: [],
      skipped: { complete: 1, withoutEnglish: 1, notInGame: [9] },
    });
  });

  it('plans the same whatever order the files are read in', () => {
    const files = Object.entries({
      'tooltips/1.json': file(1),
      'tooltips/2.json': file(2),
      'tooltips/8.json': file(8),
      'tooltips/9.json': file(9),
    });
    const result = plan(Object.fromEntries(files));
    expect(plan(Object.fromEntries(files.reverse()))).toEqual(result);
    expect(result.skipped.notInGame).toEqual([8, 9]);
  });

  it('writes only to the real repository, or to the named rehearsal', () => {
    const real = 'https://github.com/Database-Clarity/Live-Clarity-Database.git';
    const copy = 'C:/rehearsal.git';
    expect(() => assertTarget([real, real])).not.toThrow();
    // A different push URL is checked too.
    expect(() => assertTarget([real, copy])).toThrow('origin is not Live-Clarity-Database');
    expect(() => assertTarget([real.replace('Database-Clarity', 'fork')])).toThrow();
    expect(() => assertTarget([copy, copy], copy)).not.toThrow();
    expect(() => assertTarget([copy, real], copy)).toThrow();
  });

  it.each([
    'https://github.com/Database-Clarity/Live-Clarity-Database.git',
    'git@github.com:Database-Clarity/Live-Clarity-Database.git',
    'ssh://git@GitHub.com/Database-Clarity/Live-Clarity-Database.git',
  ])('never takes a GitHub address as the rehearsal: %s', (url) => {
    expect(() => assertTarget([url, url], url)).toThrow('A rehearsal never uses GitHub');
  });

  it('never takes an empty rehearsal address for a real run', () => {
    const real = 'https://github.com/Database-Clarity/Live-Clarity-Database.git';
    expect(() => assertTarget([real, real], '')).toThrow('A rehearsal never uses GitHub');
  });

  it('refuses a file it cannot rewrite byte for byte, and any other change', () => {
    expect(() => plan({ 'tooltips/1.json': JSON.stringify(JSON.parse(file(1))) })).toThrow(
      'Unexpected file layout',
    );
    const before = file(1);
    expect(() => assertOnlySnapshotAdded(before, before.replace('English', 'Other'))).toThrow();
    expect(() => assertOnlySnapshotAdded(before, file(1, { legacy: {} }))).toThrow();
  });
});
