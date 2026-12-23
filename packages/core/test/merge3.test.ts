import { expect, test } from 'vitest';
import { merge3 } from '../src/merge3.js';
import { tooltip } from './helpers.js';

test('independent language and atomic-field edits merge without mutating input', () => {
  const base = tooltip();
  const head = structuredClone(base);
  const next = structuredClone(base);
  head.text.de = { ...head.text.en!, text: 'Deutsch' };
  next.text.en!.text = 'Changed';
  next.custom = { name: 'Verb', categoryId: 'verbs' };
  const original = structuredClone([base, head, next]);
  expect(merge3(base, head, next)).toEqual({
    ok: true, merged: { ...next, text: { ...next.text, de: head.text.de } },
  });
  expect([base, head, next]).toEqual(original);
});
test('identical edits and unchanged branches merge', () => {
  const base = tooltip();
  const head = { ...tooltip(), custom: { name: 'Verb', categoryId: 'verbs' } };
  expect(merge3(base, head, head)).toEqual({ ok: true, merged: head });
  expect(merge3(base, head, base)).toEqual({ ok: true, merged: head });
  expect(merge3(base, base, head)).toEqual({ ok: true, merged: head });
});
test('reports all same-language and atomic conflicts, not partial success', () => {
  const base = tooltip();
  const head = structuredClone(base);
  const next = structuredClone(base);
  head.text.en!.text = 'Theirs';
  next.text.en!.text = 'Mine';
  head.custom = { name: 'Theirs', categoryId: 'verbs' };
  next.custom = { name: 'Mine', categoryId: 'verbs' };
  const result = merge3(base, head, next);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.conflicts.map((conflict) => conflict.field).sort()).toEqual(['custom', 'text.en']);
  expect(result).not.toHaveProperty('merged');
});
test('association additions union and removals win for existing members', () => {
  const base = { ...tooltip(), associated: [1, 2] };
  const head = { ...base, associated: [2, 3] };
  const next = { ...base, associated: [1, 4] };
  expect(merge3(base, head, next)).toEqual({
    ok: true, merged: { ...base, associated: [{ hash: 4, kind: 'related' as const }, { hash: 3, kind: 'related' as const }] },
  });
});
test('association reorder merges with an untouched side in either direction', () => {
  const base = { ...tooltip(), associated: [1, 2, 3] };
  const reordered = {
    ...base,
    associated: [3, 1, 2].map((hash) => ({ hash, kind: 'related' as const })),
  };
  expect(merge3(base, base, reordered)).toEqual({ ok: true, merged: reordered });
  expect(merge3(base, reordered, base)).toEqual({ ok: true, merged: reordered });
});
test('a kind edit merges with an independent reorder and conflicts with removal', () => {
  const base = { ...tooltip(), associated: [1, 2] };
  const next = { ...base, associated: [{ hash: 1, kind: 'key-context' as const }, 2] };
  expect(merge3(base, { ...base, associated: [2, 1] }, next)).toEqual({
    ok: true,
    merged: {
      ...base,
      associated: [{ hash: 2, kind: 'related' }, { hash: 1, kind: 'key-context' }],
    },
  });
  expect(merge3(base, { ...base, associated: [2] }, next)).toMatchObject({
    ok: false,
    conflicts: [{ field: 'associated' }],
  });
  expect(merge3({ ...base, associated: [] }, base, next)).toMatchObject({
    ok: false,
    conflicts: [{ field: 'associated' }],
  });
});
test('association reorder keeps its order and appends the other side additions', () => {
  const base = { ...tooltip(), associated: [1, 2, 3] };
  const head = { ...base, associated: [1, 2, 3, 4, 5] };
  const next = { ...base, associated: [3, 2, 1] };
  expect(merge3(base, head, next)).toEqual({
    ok: true, merged: { ...base, associated: [{ hash: 3, kind: 'related' as const }, { hash: 2, kind: 'related' as const }, { hash: 1, kind: 'related' as const }, { hash: 4, kind: 'related' as const }, { hash: 5, kind: 'related' as const }] },
  });
});
test('association reorder on both sides never conflicts and keeps mine', () => {
  const base = { ...tooltip(), associated: [1, 2, 3] };
  const head = { ...base, associated: [2, 3, 1] };
  const next = { ...base, associated: [3, 1, 2] };
  expect(merge3(base, head, next)).toEqual({
    ok: true, merged: { ...base, associated: [{ hash: 3, kind: 'related' as const }, { hash: 1, kind: 'related' as const }, { hash: 2, kind: 'related' as const }] },
  });
});
test('association removal merges with a reorder on the other side', () => {
  const base = { ...tooltip(), associated: [1, 2, 3] };
  const removed = { ...base, associated: [1, 3] };
  const reordered = { ...base, associated: [3, 2, 1] };
  expect(merge3(base, removed, reordered)).toEqual({
    ok: true, merged: { ...base, associated: [{ hash: 3, kind: 'related' as const }, { hash: 1, kind: 'related' as const }] },
  });
  expect(merge3(base, reordered, removed)).toEqual({
    ok: true, merged: { ...base, associated: [{ hash: 1, kind: 'related' as const }, { hash: 3, kind: 'related' as const }] },
  });
});
test('deletion merges with unchanged but conflicts with editing the deleted field', () => {
  const base = { ...tooltip(), custom: { name: 'Verb', categoryId: 'verbs' } };
  const head = tooltip();
  expect(merge3(base, head, base)).toEqual({ ok: true, merged: head });
  expect(merge3(base, head, { ...base, custom: { name: 'Changed', categoryId: 'verbs' } }).ok).toBe(false);
  const removedLanguage = { ...base, text: {} };
  expect(merge3(base, removedLanguage, base).ok).toBe(true);
  const edited = structuredClone(base);
  edited.text.en!.text = 'new';
  expect(merge3(base, removedLanguage, edited).ok).toBe(false);
});
test('rejects cross-tooltip merges', () => {
  expect(() => merge3(tooltip(), tooltip(), { ...tooltip(), hash: 99 })).toThrow('different tooltip');
});

test('a retried save that re-stamped identical text is not a conflict and keeps the first stamps', () => {
  const base = tooltip();
  const first = structuredClone(base);
  first.text.en = { text: 'Edited', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'alice' };
  first.bungieSnapshot = { description: 'Game text', snapshotAt: '2026-11-01T00:00:00Z' };
  const retry = structuredClone(first);
  retry.text.en = { text: 'Edited', updatedAt: '2026-11-01T00:05:00Z', updatedBy: 'alice' };
  retry.bungieSnapshot = { description: 'Game text', snapshotAt: '2026-11-01T00:05:00Z' };
  expect(merge3(base, first, retry)).toEqual({ ok: true, merged: first });
  // Different text is still a conflict.
  retry.text.en!.text = 'Edited differently';
  expect(merge3(base, first, retry)).toMatchObject({ ok: false });
});
test('two reviews of the same rename are not a conflict; a different name is', () => {
  const base = tooltip();
  base.bungieSnapshot = { name: 'Old', description: 'Text', snapshotAt: '2026-11-01T00:00:00Z' };
  const reviewed = (name: string, snapshotAt: string) => ({
    ...structuredClone(base),
    bungieSnapshot: { name, description: 'Text', snapshotAt },
  });
  const first = reviewed('New', '2026-11-02T00:00:00Z');
  expect(merge3(base, first, reviewed('New', '2026-11-02T00:05:00Z'))).toEqual({
    ok: true,
    merged: first,
  });
  expect(merge3(base, first, reviewed('Other', '2026-11-02T00:05:00Z'))).toMatchObject({
    ok: false,
  });
});
test('a retried save of an item Bungie did not change keeps the first snapshot time', () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00Z`;
  const base = tooltip();
  base.bungieSnapshot = { name: 'Perk', description: 'Text', snapshotAt: at(1) };
  const saved = (day: number, more = {}) => {
    const next = structuredClone(base);
    next.text.en = { text: 'Edited', updatedAt: at(day), updatedBy: 'alice' };
    next.bungieSnapshot = { ...base.bungieSnapshot!, snapshotAt: at(day), ...more };
    return next;
  };
  expect(merge3(base, saved(2), saved(3))).toEqual({ ok: true, merged: saved(2) });
  // The first save after a review still renews the time, and a real difference still conflicts.
  expect(merge3(base, base, saved(3))).toEqual({ ok: true, merged: saved(3) });
  for (const more of [{ name: 'Other' }, { description: 'Other' }])
    expect(merge3(base, saved(2), saved(3, more))).toMatchObject({
      ok: false,
      conflicts: [{ field: 'bungieSnapshot' }],
    });
});
test('a client from before names never drops or changes a stored name', () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00Z`;
  // It read the stored snapshot without the name it does not know.
  const base = tooltip();
  base.bungieSnapshot = { description: 'Text', snapshotAt: at(1) };
  const head = structuredClone(base);
  head.bungieSnapshot = { name: 'Perk', description: 'Text', snapshotAt: at(1) };
  const translated = structuredClone(base);
  translated.text.de = { text: 'Neu', updatedAt: at(2), updatedBy: 'dan' };
  const result = merge3(base, head, translated);
  expect(result.ok && result.merged.bungieSnapshot).toEqual(head.bungieSnapshot);
  expect(result.ok && result.merged.text.de?.text).toBe('Neu');
  const english = structuredClone(base);
  english.bungieSnapshot = { description: 'Text', snapshotAt: at(2) };
  expect(merge3(base, head, english)).toMatchObject({
    ok: false,
    conflicts: [{ field: 'bungieSnapshot' }],
  });
});
test('a metadata-only change on an unchanged text is still applied', () => {
  const base = tooltip();
  const next = structuredClone(base);
  next.text.en!.updatedBy = 'bob';
  expect(merge3(base, base, next)).toEqual({ ok: true, merged: next });
});

test('a translation saved with English that somebody saved before names the kept revision', () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00Z`;
  const base = tooltip();
  base.text.en = { text: 'teh one', updatedAt: at(1), updatedBy: 'alice' };
  base.text.fr = { text: 'un', updatedAt: at(1), updatedBy: 'alice', sourceUpdatedAt: at(1) };
  const head = structuredClone(base);
  head.text.en = { text: 'the one', updatedAt: at(2), updatedBy: 'bob' };
  const mine = (day: number, fr: object) => {
    const next = structuredClone(base);
    next.text.en = { text: 'the one', updatedAt: at(day), updatedBy: 'carol' };
    next.text.fr = { ...next.text.fr!, ...fr };
    return next;
  };
  // Also with a clock that runs behind: the words translated are the words kept.
  for (const day of [3, 1]) {
    const fr = {
      text: 'le premier',
      updatedAt: at(3),
      updatedBy: 'carol',
      sourceUpdatedAt: at(day),
    };
    expect(merge3(base, head, mine(day, fr))).toMatchObject({
      ok: true,
      merged: { text: { en: head.text.en, fr: { ...fr, sourceUpdatedAt: at(2) } } },
    });
  }
  // An untouched or only confirmed translation keeps the revision it names.
  expect(merge3(base, head, mine(1, {}))).toMatchObject({
    ok: true,
    merged: { text: { fr: base.text.fr } },
  });
  const confirmed = { updatedAt: at(3), updatedBy: 'carol', sourceUpdatedAt: at(1) };
  expect(merge3(base, head, mine(1, confirmed))).toMatchObject({
    ok: true,
    merged: { text: { fr: { text: 'un', ...confirmed } } },
  });
});

test('a markup-only edit of a translation keeps the revision that a number carry gave it', () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00Z`;
  const base = tooltip();
  base.text.en = { text: 'Deals 10 damage', updatedAt: at(1), updatedBy: 'alice' };
  const de = (text: string, day: number) => ({
    text,
    updatedAt: at(day),
    updatedBy: 'dan',
    sourceUpdatedAt: at(day),
  });
  base.text.de = de('<solar/>Glut: #{=1} Schaden', 1);
  const head = structuredClone(base);
  head.text.en = { text: 'Deals 12 damage', updatedAt: at(2), updatedBy: 'bob' };
  head.text.de = de(base.text.de.text, 2);
  const mine = (text: string) => ({
    ...base,
    text: { ...base.text, de: { ...base.text.de!, text } },
  });
  expect(merge3(base, head, mine('<solar Glut />: #{=1} Schaden'))).toMatchObject({
    ok: true,
    merged: { text: { de: { ...head.text.de, text: '<solar Glut />: #{=1} Schaden' } } },
  });
  // The old number typed out is not the new one.
  expect(merge3(base, head, mine('<solar/>Glut: 10 Schaden'))).toMatchObject({
    ok: true,
    merged: { text: { de: { sourceUpdatedAt: at(1) } } },
  });
});
