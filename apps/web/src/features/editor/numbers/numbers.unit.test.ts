import { describe, expect, it } from 'vitest';
import { missingNumberVariables } from './diagnostics';
import { numberSource } from './model';
import type { Tooltip } from '@clarity/core';
import { stampRevisions } from '../../../services/save/enrichers/metadata';
import { queueSources } from '../../queue/sources';
import type { EditorData } from '../../../stores/data';
import type { QueueItem } from '../../queue/model';

describe("diagnostics", () => {
it('requires local declarations in the English block, including transitive dependencies', () => {
  const english = 'Damage ${5+#d}.\nenhanced (\nvar d = #x\nvar x = 2\n)';
  expect(
    missingNumberVariables('#{=1}', english, undefined, 'de').map((issue) => issue.name),
  ).toEqual(['d', 'x']);
  expect(
    missingNumberVariables('#{=1}\nvar d = #x\nvar x = #{=2}', english, undefined, 'de'),
  ).toHaveLength(2);
  expect(
    missingNumberVariables(
      '#{=1}\nenhanced (\nvar d = #x\nvar x = #{=2}\n)',
      english,
      undefined,
      'de',
    ),
  ).toEqual([]);
});
});

describe("model", () => {
it('cleans nested and split wrapper delimiters through the real number source', () => {
  const source = numberSource('Deal <yellow 5 <arc/> /> <pve 3 />', undefined, 'de');
  expect(source.slots.map((slot) => slot.context)).toEqual(['Deal _', 'Deal _']);
});


it('drops complete and split markup from shared number context snippets', () => {
  const source = numberSource(
    '<strand/>Sever for 10 seconds.\n<pvp [15%] />\n<void/>Weaken for 5 seconds.',
    undefined,
    'de',
  );
  expect(source.slots.map((slot) => slot.context)).toEqual([
    'Sever for _ seconds.',
    '_',
    'Weaken for _ seconds.',
  ]);
  expect(source.slots.every((slot) => !/[<>]/.test(slot.context))).toBe(true);
});


it('adds line numbers to otherwise identical contexts', () => {
  const source = numberSource('Lasts 5 seconds.\nLasts 5 seconds.', undefined, 'de');
  expect(source.slots.map((slot) => slot.breadcrumb)).toEqual([
    'Main text · line 1',
    'Main text · line 2',
  ]);
});


it('names inline arms and table positions in the scope breadcrumb', () => {
  const source = numberSource(
    '<pve 5 /> <pvp 5 />\n< table wide >\n| 10 | 20\n<$>',
    undefined,
    'de',
  );
  expect(source.slots.map((slot) => slot.breadcrumb)).toEqual([
    'PvE',
    'PvP',
    '< table wide > · table row 1 · cell 1',
    '< table wide > · table row 1 · cell 2',
  ]);
});


it('keeps equal values distinct under different headings and formats live values', () => {
  const source = numberSource(
    'PvE:\nLasts 4.5 seconds.\nPvP:\nLasts 4.5 seconds.',
    undefined,
    'de',
  );
  expect(source.slots.map((slot) => slot.display)).toEqual(['4,5', '4,5']);
  expect(source.slots[0].context).toBe(source.slots[1].context);
  expect(source.slots[0].breadcrumb).not.toBe(source.slots[1].breadcrumb);
  expect(source.byDisplay.get('4,5')).toEqual([1, 2]);
});


it('takes formula display values through the real conditional markup resolver', () => {
  const text = 'Damage ${5+#d}.\nvar d = 0\nenhanced (\nvar d = 2\n)';
  const base = numberSource(text, undefined, 'de');
  const enhanced = numberSource(text, undefined, 'de', {
    variables: '',
    titles: '',
    type: 'Weapon Trait Enhanced',
  });
  expect(base.slots[0].display).toBe('5');
  expect(enhanced.slots[0].display).toBe('7');
});


it('never guesses ids while an unsaved English structure has an old map', () => {
  const source = numberSource('Value 5 and new 10.', { ids: [7], next: 8, retired: {} }, 'de');
  expect(source.slots).toEqual([]);
  expect(source.values.size).toBe(0);
  expect(source.issue).toContain('Save English');
});
});

describe("saveFlow", () => {
it('keeps token text through save enrichment and completes the real translation queue rule', () => {
  const before: Tooltip = {
    hash: 7,
    associated: [],
    text: {
      en: {
        text: 'Damage 5 for 10 seconds.',
        updatedAt: '2026-11-14T00:00:00.000Z',
        updatedBy: 'editor',
      },
    },
  };
  const item: QueueItem = { key: '7:de', hash: 7, lang: 'de', name: 'Example' };
  const context = (tooltip: Tooltip) => ({
    data: { aliases: {}, items: {}, bundle: { tooltips: { 7: tooltip } } } as unknown as EditorData,
    user: { id: 1, login: 'translator', role: 'translator' as const, languages: ['de' as const] },
    decisions: {},
  });
  expect(queueSources.translations.done(context(before))(item, {})).toBe(false);
  const text = 'Schaden #{=1} für #{=2} Sekunden.';
  const saved = stampRevisions(
    before,
    {
      ...before,
      text: {
        ...before.text,
        de: { text, updatedAt: '2026-11-15T00:00:00.000Z', updatedBy: 'translator' },
      },
    },
    'translator',
    '2026-11-15T00:00:00.000Z',
  );
  expect(saved.text.de!.text).toBe(text);
  expect(saved.text.de!.sourceUpdatedAt).toBe(before.text.en!.updatedAt);
  expect(queueSources.translations.done(context(saved))(item, {})).toBe(true);
});
});
