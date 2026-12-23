import { afterEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { BatchMember } from '@clarity/core/schedule';
import { memberView } from '../features/review/batches/model';
import { needsUpdate } from '../features/translations/pendingState';
import type { EditorData } from '../stores/data';
import { loadBundle } from './bundle';
import {
  setTranslationAge,
  translationAgeOn,
  translationQueue,
  translationStateOf,
  usesEnglishFallback,
} from './translationAge';

const at = Date.parse('2026-12-23T00:00:00Z');
const iso = (days: number) => new Date(at - days * 86_400_000).toISOString();
/** English of 200 days ago was replaced `changed` days ago. */
const outdated = (changed: number): Tooltip => ({
  hash: 123,
  associated: [],
  text: {
    en: {
      text: 'New',
      updatedAt: iso(changed),
      updatedBy: 'a',
      replaced: { [iso(200)]: iso(changed) },
    },
    de: { text: 'Alt', updatedAt: iso(200), updatedBy: 'b', sourceUpdatedAt: iso(200) },
  },
});
afterEach(() => {
  setTranslationAge(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('asks the older rule until the data says that the new one is on', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  expect(usesEnglishFallback(outdated(1), 'de')).toBe(true);
  setTranslationAge(true);
  expect(usesEnglishFallback(outdated(1), 'de')).toBe(false);
  expect(usesEnglishFallback(outdated(90), 'de')).toBe(false);
  expect(usesEnglishFallback(outdated(90.1), 'de')).toBe(true);
  expect(translationStateOf(outdated(91), 'de')).toMatchObject({ exportedInEnglish: true });
  expect(translationQueue([outdated(1)], ['de'])[0]).toMatchObject({ exportedInEnglish: false });
});

it('counts for the text of a batch as if it goes live now', () => {
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  const entry = (text: string, days: number) => ({ text, updatedAt: iso(days), updatedBy: 'a' });
  const base: Tooltip = {
    hash: 123,
    associated: [],
    text: { en: entry('Old', 200), de: { ...entry('Alt', 200), sourceUpdatedAt: iso(200) } },
  };
  // Written 150 days ago, still waiting.
  const proposed = { ...base, text: { ...base.text, en: entry('New', 150) } };
  const member: BatchMember = {
    hash: 123,
    base,
    proposed,
    baseCommit: 'a'.repeat(40),
    updatedAt: iso(150),
    updatedBy: 'a',
  };
  const data = {
    categories: [],
    items: {},
    aliases: {},
    bundle: { tooltips: { 123: base } },
  } as unknown as EditorData;
  expect(memberView(member, base, true).upcoming).toEqual(proposed);
  setTranslationAge(true);
  const { upcoming } = memberView(member, base, true);
  expect(upcoming.text.en!.replaced).toEqual({ [iso(200)]: iso(0) });
  expect(usesEnglishFallback(upcoming, 'de')).toBe(false);
  expect(needsUpdate(proposed, undefined, 'de', data)?.exportedInEnglish).toBe(false);
});

it.each([
  ['on', { removedLines: [], readers: {}, english: {}, usableUntil: {} }, true],
  ['absent', undefined, false],
  ['unreadable', { removedLines: 'none' }, false],
])('takes the rule from the loaded data: %s', async (_label, translationAge, on) => {
  const bundle = {
    sourceCommit: 'a'.repeat(40),
    generatedAt: iso(0),
    permissions: { users: {} },
    pushed: {},
    tooltips: {},
    translationAge,
  };
  vi.stubGlobal('fetch', async (url: string) =>
    String(url).includes('bundle.json')
      ? new Response(JSON.stringify(bundle))
      : new Response('', { status: 404 }),
  );
  setTranslationAge(!on);
  const loaded = await loadBundle();
  expect(translationAgeOn()).toBe(on);
  // A field that cannot be read never stops the page.
  expect(loaded.translationAge).toEqual(on ? translationAge : undefined);
});
