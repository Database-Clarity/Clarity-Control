// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Lang, Tooltip } from '@clarity/core';
import { editorData } from '../../services/save/fixtures.testSupport';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { publishedCell } from './globalsPending';
import { classifyTooltip } from './kinds';
import type { PendingTooltip } from './model';
import { ReviewDetail } from './ReviewDetail';

const exports = vi.hoisted(() => ({ count: 0 }));
vi.mock('@clarity/core', async (load) => {
  const core = await load<typeof import('@clarity/core')>();
  return {
    ...core,
    exportLegacy: (...args: Parameters<typeof core.exportLegacy>) => {
      exports.count++;
      return core.exportLegacy(...args);
    },
  };
});

const version = (text: Partial<Record<Lang, string>>): Tooltip => ({
  hash: 12,
  text: Object.fromEntries(
    Object.entries(text).map(([lang, text]) => [
      lang,
      { text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' },
    ]),
  ),
  associated: [],
});
const before = version({ en: 'Old', de: 'Alt', fr: 'Ancien' });
const saved = version({ en: 'New', de: 'Neu', fr: 'Nouveau' });
const entry: PendingTooltip = {
  tooltip: saved,
  name: 'Perk',
  category: 'Fixture',
  categoryId: 'fixture',
  categoryOrder: 0,
  markerOnly: false,
  isNew: false,
};
let data: EditorData;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fixture = editorData();
  data = {
    ...fixture,
    bundle: { ...fixture.bundle, globalsPending: [], tooltips: { 12: saved } },
  };
  useDataStore.setState({ data, status: 'ready' });
  useAuthStore.setState({ user: null });
  exports.count = 0;
});

it('exports each side once to compare all its languages', async () => {
  expect(await classifyTooltip(data, before, saved)).toMatchObject({
    kind: 'Text changed',
    languages: ['en', 'de', 'fr'],
  });
  expect(exports.count).toBe(2);
});

it('exports each side of the open row once, however often it is drawn', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const draw = (name: string, tooltip = saved) =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <ReviewDetail
            entry={{ ...entry, name, tooltip }}
            published={{ status: 'ready', tooltip: before }}
            classification={{ kind: 'Text changed', languages: ['en', 'de', 'fr'] }}
            raw={false}
            onRetry={() => {}}
          />
        </MemoryRouter>,
      ),
    );
  await draw('Perk');
  expect(host.textContent).toContain('Nouveau');
  expect(exports.count).toBe(2);
  await draw('Perk, renamed');
  expect(exports.count).toBe(2);
  // A newer save of the same tooltip is never answered from the older one.
  await draw('Perk', version({ en: 'New', de: 'Neu', fr: 'Encore' }));
  expect(host.textContent).toContain('Encore');
  expect(host.textContent).not.toContain('Nouveau');
  expect(exports.count).toBe(3);
  await act(async () => root.unmount());
});

it('shows every language as written when one of them cannot be published', () => {
  const broken = version({ en: 'Value: ((x', de: 'Zahl', fr: 'import missing from global' });
  for (const lang of ['en', 'de', 'fr'] as const)
    expect(publishedCell(data, broken, lang, 'next')).toEqual({
      text: broken.text[lang]!.text,
      language: lang,
    });
});
