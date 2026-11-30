import { describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { PendingTooltip } from '../review/model';

vi.mock('../navigation/catalog', () => ({
  itemFor: (hash: number) => ({ hash, name: `Item ${hash}` }),
  editorName: (item: { name: string }) => item.name,
}));
vi.mock('./savedSources', () => ({
  savedItems: (items: { hash: number; name: string }[]) =>
    items.map((item) => ({ ...item, key: String(item.hash) })),
}));

const { lastSaver, trialGroups } = await import('./trialChanges');

const text = (updatedBy: string, updatedAt: string) => ({ text: 'x', updatedBy, updatedAt });
const tooltip = (hash: number, entries: Tooltip['text']): Tooltip =>
  ({ hash, associated: [], text: entries }) as Tooltip;
const pending = (entry: Tooltip, extra: Partial<PendingTooltip> = {}) =>
  ({ tooltip: entry, markerOnly: false, ...extra }) as PendingTooltip;
const data = {
  bundle: {
    permissions: {
      users: {
        1: { login: 'boss', role: 'maintainer' },
        2: { login: 'tia', role: 'trial' },
        3: { login: 'ari', role: 'trial' },
        4: { login: 'ed', role: 'editor' },
      },
    },
  },
} as unknown as EditorData;

describe('Trial editor changes', () => {
  it('names the saver of the most recently saved text', () => {
    expect(
      lastSaver(
        tooltip(1, {
          en: text('tia', '2026-11-01T00:00:00.000Z'),
          de: text('ed', '2026-11-02T00:00:00.000Z'),
        }),
      ),
    ).toBe('ed');
  });

  it('lists each trial editor with the pending changes they saved last', () => {
    const groups = trialGroups(
      [
        pending(tooltip(10, { en: text('tia', '2026-11-01T00:00:00.000Z') })),
        pending(tooltip(11, { en: text('ed', '2026-11-01T00:00:00.000Z') })),
        // Saved over by an editor: theirs now.
        pending(
          tooltip(12, {
            en: text('tia', '2026-11-01T00:00:00.000Z'),
            de: text('ed', '2026-11-03T00:00:00.000Z'),
          }),
        ),
        // Leftovers and globals are nobody's change; a repeated row (base and enhanced) once.
        pending(tooltip(13, { en: text('ari', '2026-11-01T00:00:00.000Z') }), { markerOnly: true }),
        pending(tooltip(14, { en: text('ari', '2026-11-01T00:00:00.000Z') })),
        pending(tooltip(14, { en: text('ari', '2026-11-01T00:00:00.000Z') })),
      ],
      data,
    );
    expect(groups.map((group) => [group.login, group.items.map((item) => item.hash)])).toEqual([
      ['ari', [14]],
      ['tia', [10]],
    ]);
  });
});
