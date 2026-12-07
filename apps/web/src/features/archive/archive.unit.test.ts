import { describe, expect, it } from 'vitest';
import type { CompendiumData, Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { itemFor } from '../navigation/catalog';
import { reviewEvidence } from '../compendium/reviewQueue';
import { archivedItemFor, associateArchive } from './archive';
import { archiveChangeLine, formatArchiveDate } from './archiveFormat';
import { createDraftStore } from '../../stores/drafts';

describe("archive.scope", () => {
const time = '2026-11-02T00:00:00Z';

const text = { en: { text: 'Removed words', updatedAt: time, updatedBy: 'old' } };

const present: Tooltip = { hash: 10, text, associated: [] };

const removed: Tooltip = {
  hash: 4000000000,
  text,
  associated: [],
  archive: {
    removedAt: time,
    lastSeen: { name: 'Gone', categoryId: 'trait', manifestVersion: 'v1' },
  },
};

const orphan: Tooltip = { hash: 4000000001, text, associated: [] };

function data(tooltips: Tooltip[]): EditorData {
  return {
    categories: [],
    items: {
      10: { hash: 10, name: 'Present', categoryId: 'trait', inGameDescription: '', icon: '' },
    },
    aliases: {},
    bundle: {
      sourceCommit: 'abc',
      generatedAt: time,
      tooltips: Object.fromEntries(tooltips.map((tooltip) => [tooltip.hash, tooltip])),
      permissions: { users: {} },
      pushed: {},
    },
  };
}

const source: CompendiumData = { fetchedAt: time, tabs: [] };


it('keeps the shared itemFor (Compendium missing-link list, review fingerprints) blind to removed and orphan tooltips', () => {
  const editor = data([present, removed, orphan]);
  // CompendiumPage builds its missing-link list from `itemFor(hash) → !!item`.
  expect(itemFor(removed.hash, editor)).toBeUndefined();
  expect(itemFor(orphan.hash, editor)).toBeUndefined();
  expect(itemFor(10, editor)?.name).toBe('Present');
  // The Archive/tooltip-page helper is the only one that synthesizes an identity.
  expect(archivedItemFor(removed.hash, editor)?.name).toBe('Gone');
  expect(archivedItemFor(orphan.hash, editor)?.hash).toBe(orphan.hash);
  expect(archivedItemFor(2, editor)).toBeUndefined();
  expect(archivedItemFor(10, editor)).toBe(editor.items[10]);
});


it('leaves archived tooltips out of review evidence and treats them as ordinary orphans otherwise', () => {
  const withArchive = reviewEvidence(data([present, removed]), source, {}, 'fp');
  const withoutArchive = reviewEvidence(
    data([present, { ...removed, archive: undefined }]),
    source,
    {},
    'fp',
  );
  expect(withArchive).toEqual(withoutArchive.filter((entry) => entry.hash !== removed.hash));
  const entry = withoutArchive.find((candidate) => candidate.hash === removed.hash)!;
  expect(entry.name).toBe(String(removed.hash));
  expect(entry.category).toBe('other');
});


it('formats dates and archive history lines readably', () => {
  const utcDay = { dateFormat: 'dmy', timeDisplay: 'date', timeZone: 'UTC' } as const;
  expect(formatArchiveDate('2026-02-15T00:00:00Z', utcDay)).toBe('15 Feb 2026');
  expect(formatArchiveDate('not a date', utcDay)).toBe('not a date');
  expect(archiveChangeLine(undefined, undefined)).toBeUndefined();
  expect(archiveChangeLine(undefined, removed.archive, utcDay)).toBe(
    'Archive: archived as "Gone" (removed 2 Nov 2026)',
  );
  expect(archiveChangeLine(removed.archive, undefined)).toContain('restored');
  expect(archiveChangeLine(removed.archive, { ...removed.archive!, successor: 11 })).toBe(
    'Archive: successor set to 11',
  );
  expect(archiveChangeLine(undefined, removed.archive)).not.toContain('{');
});
});

describe("archive", () => {
const now = '2026-11-02T00:00:00Z';

const source: Tooltip = {
  hash: 10,
  text: {
    en: { text: 'Archived English', updatedAt: now, updatedBy: 'old' },
    fr: { text: 'French', updatedAt: now, updatedBy: 'old' },
  },
  associated: [],
  archive: {
    removedAt: now,
    lastSeen: { name: 'Removed', categoryId: 'trait', manifestVersion: 'v1' },
  },
};

const target: Tooltip = {
  hash: 11,
  text: { en: { text: 'Destination', updatedAt: now, updatedBy: 'other' } },
  associated: [{ hash: 12, kind: 'related' as const }],
};

it('stages exactly one destination draft plus successor metadata without changing source text or other target fields', async () => {
  const store = createDraftStore({ read: async () => ({}), write: async () => {} });
  await store.getState().hydrate();
  const result = associateArchive(source, target, ['fr'], 'maintainer', now);
  store.getState().updateDrafts([
    { base: source, update: () => result.source },
    { base: target, update: () => result.target },
  ]);
  const drafts = store.getState().drafts;
  expect(Object.keys(drafts)).toEqual(['10', '11']);
  expect(drafts[10].next.text).toEqual(source.text);
  expect(drafts[10].next.archive?.successor).toBe(11);
  expect(drafts[11].next.text.en).toEqual(target.text.en);
  expect(drafts[11].next.text.fr?.text).toBe('French');
  expect(drafts[11].next.associated).toEqual([{ hash: 12, kind: 'related' as const }]);
  expect(source.archive?.successor).toBeUndefined();
  expect(target.text.fr).toBeUndefined();
});

it('requires explicit archival confirmation, a different target, and selected nonempty languages', () => {
  expect(() =>
    associateArchive({ ...source, archive: undefined }, target, ['en'], 'x', now),
  ).toThrow('Confirm archival');
  expect(() => associateArchive(source, source, ['en'], 'x', now)).toThrow('different hash');
  expect(() => associateArchive(source, target, ['de'], 'x', now)).toThrow('non-empty');
});
});
