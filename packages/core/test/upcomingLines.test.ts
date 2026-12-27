import { expect, it } from 'vitest';
import { resolveActivation, upcomingOf } from '../src/schedule/index.js';
import type { Tooltip } from '../src/index.js';

const cell = (text: string, updatedAt: string) => ({ text, updatedAt, updatedBy: 'x' });

it('shows a stale batch text over the English of Current, whatever its exported lines', () => {
  const line = 'export Info (\nLine\n)';
  const [first, second, third] = ['01', '02', '03'].map(
    (day) => `2026-10-${day}T00:00:00.000Z`,
  ) as [string, string, string];
  const custom = (name: string) => ({ name, categoryId: 'perks' });
  const base: Tooltip = {
    hash: 1000,
    associated: [],
    custom: custom('a'),
    text: { en: cell(`A\n${line}`, first), de: cell('B', first) },
  };
  const proposed: Tooltip = {
    ...base,
    custom: custom('b'),
    text: { ...base.text, de: cell(`B2\n${line}`, second) },
  };
  const current: Tooltip = {
    ...base,
    custom: custom('c'),
    text: { ...base.text, en: cell('Newest', third) },
  };
  const { tooltip, stale } = upcomingOf({ base, proposed }, current);
  expect(tooltip.text.en!.text).toBe('Newest');
  expect(tooltip.custom!.name).toBe('b');
  expect(stale).toEqual(['custom']);
  // A real resolution still asks.
  expect(
    resolveActivation({ base, current, proposed, choices: { custom: 'upcoming' } }),
  ).toMatchObject({ ok: false, missing: ['text.de'] });
  // Neither may a German-only batch drop a line that English got back.
  const back = { ...current, text: { en: base.text.en!, de: cell(`B\n${line}`, first) } };
  const without = {
    base: { ...base, text: back.text },
    proposed: { ...proposed, text: { ...back.text, de: cell('B2', second) } },
  };
  expect(
    resolveActivation({ ...without, current: back, choices: { custom: 'current' } }),
  ).toMatchObject({ ok: false, missing: ['text.de'] });
});
