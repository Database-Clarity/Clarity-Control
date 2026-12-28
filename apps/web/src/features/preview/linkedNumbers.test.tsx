// @vitest-environment jsdom
import { act, type ComponentProps, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { SaveSummary } from '../../services/save/SaveSummary';
import { saveGroups } from '../../services/save/saveGroups';
import { type EditorData, useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { WorkingDiffPanel } from '../editor/WorkingDiffPanel';
import { DiffView } from '../history/DiffView';
import { TooltipDiff } from '../history/TooltipDiff';
import { RecoveredDrafts } from '../navigation/DraftButton';
import { ReviewDetail, TextChange } from '../review/ReviewDetail';
import { LaneDetail } from '../review/TranslationDetail';
import { UpcomingDetail } from '../translations/upcomingDetail';
import { ReadingTooltip } from './ReadingTooltip';

const at = '2026-12-01T00:00:00.000Z';
const long = '2026-01-01T00:00:00.000Z';
const tooltip = (en: string, de: string, sourceUpdatedAt = at): Tooltip => ({
  hash: 100,
  associated: [],
  text: {
    en: { text: en, updatedAt: at, updatedBy: 'editor' },
    de: { text: de, updatedAt: at, updatedBy: 'editor', sourceUpdatedAt },
  },
});
// The English number and the typed German number both differ between the versions.
const before = tooltip('Damage 9.5.', 'Schaden #{=1} und 4.5.');
const after = tooltip('Damage 1.25.', 'Schaden #{=1} und 7.5.');
const data = {
  items: {},
  aliases: {},
  categories: [],
  bundle: { tooltips: { 100: after }, permissions: { users: {} }, pushed: {} },
} as unknown as EditorData;

const stores = [useDataStore.getState(), useDraftStore.getState()] as const;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useDataStore.setState({ data });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDataStore.setState(stores[0], true);
  useDraftStore.setState(stores[1], true);
  vi.unstubAllGlobals();
});
const shown = async (element: ReactElement) => {
  await act(async () => root.render(<MemoryRouter>{element}</MemoryRouter>));
  return document.body.textContent!;
};
const labels = { beforeLabel: 'Before', afterLabel: 'After', lang: 'de' as const, hash: 100 };
const diff = (old: Tooltip, next: Tooltip, mode: 'rendered' | 'raw' = 'rendered') => (
  <DiffView
    {...labels}
    before={old.text.de!.text}
    after={next.text.de!.text}
    beforeVersion={old}
    afterVersion={next}
    mode={mode}
  />
);

describe('comparisons show each version with its own English numbers', () => {
  const change = { hash: 100, base: before, next: after };
  const groups = saveGroups([change]);
  const review = { tooltip: after, name: 'Test', category: '', categoryId: '', categoryOrder: 0 };
  const ready = { status: 'ready', tooltip: before } as const;
  const classification = { kind: 'Text changed', languages: ['de'], variants: false } as const;
  type Review = ComponentProps<typeof ReviewDetail>;
  type Lane = ComponentProps<typeof LaneDetail>;
  const props = { published: ready, raw: false, onRetry() {} };
  it.each<[string, ReactElement]>([
    ['History', <TooltipDiff before={before} current={after} toggle={false} eagerLanguages />],
    [
      'the Working diff',
      <WorkingDiffPanel source={{ saved: before, current: after }} lang="de" onClose={() => {}} />,
    ],
    [
      'the Save popover',
      <SaveSummary
        groups={groups}
        issues={[]}
        data={data}
        open={new Set(groups.flatMap(({ rows }) => rows.map(({ key }) => key)))}
        onOpen={() => {}}
        rowState={() => undefined}
      />,
    ],
    [
      'Review',
      <ReviewDetail
        {...props}
        entry={{ ...review, markerOnly: false, isNew: false } as Review['entry']}
        classification={classification as unknown as Review['classification']}
      />,
    ],
  ])('%s', async (_name, element) => {
    const text = await shown(element);
    // Without a worker the markup follows the rendered lines, so only these are compared.
    expect(text).toContain('Schaden 9,5 und 4,5.');
    expect(text).toContain('Schaden 1,25 und 7,5.');
  });

  it("a translator's row in Review", async () => {
    const lane = { lang: 'de', hash: 100, key: 'de:100', saved: after.text.de };
    const text = await shown(
      <LaneDetail
        {...props}
        entry={{ ...review, lane } as unknown as Lane['entry']}
        classification={undefined}
      />,
    );
    // Both sides stand on the published English.
    expect(text).toContain('Schaden 9,5 und 4,5.');
    expect(text).toContain('Schaden 9,5 und 7,5.');
  });

  it('a shared text that goes from English to German', async () => {
    const text = await shown(
      <TextChange
        before="Shared 1.5"
        after="Geteilt 1.5"
        previousLanguage="en"
        currentLanguage="de"
        lang="de"
        hash={-1}
      />,
    );
    expect(text).toContain('Shared 1.5');
    expect(text).toContain('Geteilt 1,5');
  });

  it("a translator's row that has no comparison", async () => {
    const lane = { lang: 'de', hash: 100, key: 'de:100', saved: after.text.de };
    // The row itself holds only its language; the saved tooltip has the English.
    const own = { ...after, text: { de: after.text.de } };
    const text = await shown(
      <LaneDetail
        {...props}
        published={{ status: 'missing' }}
        entry={{ ...review, tooltip: own, lane, unpublishable: 'x' } as unknown as Lane['entry']}
        classification={undefined}
      />,
    );
    expect(text).toContain('Schaden 1,25 und 7,5.');
  });

  it('Review text without a comparison', async () => {
    const text = await shown(
      <ReviewDetail
        {...props}
        published={{ status: 'ready', tooltip: null }}
        entry={{ ...review, markerOnly: false, isNew: true } as Review['entry']}
        classification={{ kind: 'New' }}
      />,
    );
    expect(text).toContain('Schaden 1,25 und 7,5.');
  });

  it('marks a number that changed only in English, and keeps the token in Raw', async () => {
    const same = tooltip('Damage 1.25.', before.text.de!.text);
    await shown(diff(before, same));
    expect(host.querySelector('del')?.textContent).toContain('9,5');
    expect(host.querySelector('ins')?.textContent).toContain('1,25');
    expect(await shown(diff(before, after, 'raw'))).toContain('#{=1}');
  });

  it('keeps a token without an English number, and an old translation in its own words', async () => {
    const text = { ...before.text, en: undefined };
    expect(await shown(diff({ ...before, text }, after))).toContain('#{=1} und 4,5');
    const old = tooltip('Damage 9.5.', 'Alt #{=1} und 4.5.', long);
    const both = await shown(diff(old, after));
    expect(both).toContain('Alt');
    expect(both).toContain('9,5');
    expect(both).toContain('1,25');
  });
});

describe('reading panes show linked numbers', () => {
  it('an upcoming translation, and the current one it replaces', async () => {
    const text = await shown(
      <UpcomingDetail
        {...({
          row: { hash: 100, language: 'de', name: 'Test', state: 'ready', currentChanged: true },
          batch: { name: 'Batch', status: 'draft' },
          member: { base: before },
          steps: {},
        } as unknown as ComponentProps<typeof UpcomingDetail>)}
        future={after}
        current={before}
        onBack={() => {}}
      />,
    );
    expect(text).toContain('Schaden 1,25 und 7,5.');
    expect(text).toContain('Schaden 9,5 und 4,5.');
  });

  it('an upcoming translation that lacks a line, with the name of the line', async () => {
    const text = await shown(
      <UpcomingDetail
        {...({
          row: {
            hash: 100,
            language: 'de',
            name: 'Test',
            state: 'stale',
            gaps: 'English added New',
          },
          batch: { name: 'Batch', status: 'draft' },
          member: { base: before },
          steps: {},
        } as unknown as ComponentProps<typeof UpcomingDetail>)}
        future={after}
        current={before}
        onBack={() => {}}
      />,
    );
    expect(text).toContain('differs from the batch English: English added New.');
  });

  it('a recovered draft', async () => {
    const aliased = { ...data, aliases: { 100: 200 } } as unknown as EditorData;
    useDraftStore.setState({
      drafts: { 100: { base: before, next: after } },
    } as unknown as Parameters<typeof useDraftStore.setState>[0]);
    const text = await shown(<RecoveredDrafts data={aliased} onOpen={() => {}} />);
    expect(text).toContain('Schaden 1,25 und 7,5.');
  });

  it('an old translation keeps its own words, and a text without its tooltip its token', async () => {
    const old = tooltip('Damage 9.5.', 'Alt #{=1} und 4.5.', long);
    const text = old.text.de!.text;
    expect(await shown(<ReadingTooltip text={text} lang="de" version={old} />)).toContain(
      'Alt 9,5 und 4,5.',
    );
    expect(await shown(<ReadingTooltip text={text} lang="de" />)).toContain('Alt #{=1} und 4,5.');
  });
});
