import goldenTricorn from '../history/fixtures/golden-tricorn.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Aliases,
  globalsInPlaceSaveIssue,
  type InactiveMoves,
  inactivePublishableHash,
  inactiveRemovalHash,
  parseMarkup,
  publishableHash,
  setBonusHoldMessage,
  showcaseCategory,
  showcaseName,
  showcaseText,
  showcaseTooltipHash,
  type Tooltip,
  translationPublishBodySchema,
  translationPublishContract,
  type TranslationPublishRow,
} from '@clarity/core';
import { type FingerprintRequest, fingerprints } from './fingerprints';
import {
  canPush,
  type PendingTooltip,
  pendingTooltips,
  preparedPending,
  publishableHashes,
  publishSelection,
  selectedPending,
  sidebarChanges,
  stepIndex,
  toggleSelection,
} from './model';
import type { EditorData } from '../../stores/data';
import { compareDiffOutput } from '../history/renderedDiff';
import {
  changedLines,
  classifyRows,
  type Kind,
  kindCounts,
  kindOf,
  localKind,
  publishedKind,
  rowWord,
  type RowWord,
  textLanguages,
  useKinds,
  wordMatches,
  wordText,
} from './kinds';
import { exportedText } from './published';
import { importGlobals, tooltipImports } from '../../services/tooltipImports';
import { validateChanges } from '../../services/save/validation';
import { markerGroup, type QueueGroup, queueView, stepRow } from './queueModel';
import { describeOp, foreignWaiting, groupPublishes } from './publishStatus';
import {
  createMemoryOpStore,
  type OpStore,
  type PublishOp,
} from '../../services/publisher/opStore';
import {
  activeGlobals,
  activeHashes,
  activeTranslations,
  type DriverDeps,
  hashList,
  type PublishApi,
  publishChunks,
  PublishDriver,
  publishingAlready,
  publishTiming,
  usePublishState,
} from './publishDriver';
import { translationContract } from '../../services/apiAuth';
import { bundleSchema } from '../../services/bundleSchema';
import {
  type PublishAnswer,
  PublishHttpError,
  type RemoteStatus,
} from '../../services/publisher/api';
import { independentLanes, type LaneEntry } from './lanes';
import { attentionText, needsAttention } from './publishAttention';

describe('fingerprints', () => {
  afterEach(() => vi.unstubAllGlobals());

  const tooltip: Tooltip = {
    hash: 101,
    associated: [
      { hash: 3, kind: 'related' as const },
      { hash: 2, kind: 'related' as const },
    ],
    text: {
      en: { text: 'English', updatedAt: '2026-06-01T00:00:00Z', updatedBy: 'a' },
      de: {
        text: 'Deutsch',
        updatedAt: '2026-01-01T00:00:00Z',
        updatedBy: 'b',
        sourceUpdatedAt: '2026-01-01T00:00:00Z',
      },
    },
  };

  it('keeps the pending set identical to uncached publishable hashes across saved revisions and alias changes', async () => {
    const aliases = {
      10: { to: 101, kind: 'frame' as const },
      11: { to: 10, kind: 'frame' as const },
    };
    const original = structuredClone(tooltip);
    const pushed = { 101: await publishableHash(original, aliases) };
    const revisions: Tooltip[] = [
      original,
      {
        ...original,
        text: { ...original.text, en: { ...original.text.en!, updatedBy: 'metadata-only' } },
      },
      {
        ...original,
        associated: [
          { hash: 2, kind: 'related' as const },
          { hash: 3, kind: 'related' as const },
        ],
      },
      { ...original, custom: { name: 'Custom', categoryId: 'perk' } },
      {
        ...original,
        text: {
          ...original.text,
          de: { ...original.text.de!, sourceUpdatedAt: original.text.en!.updatedAt },
        },
      },
      {
        ...original,
        text: { ...original.text, en: { ...original.text.en!, text: 'New English' } },
      },
    ];
    const aliasSnapshots: Aliases[] = [aliases, {}, { 10: { to: 101, kind: 'frame' } }];
    for (const aliasSnapshot of aliasSnapshots) {
      for (const revision of revisions) {
        const state = {
          items: {},
          categories: [],
          aliases: aliasSnapshot,
          bundle: { tooltips: { 101: revision }, pushed },
        } as unknown as EditorData;
        const expected =
          (await publishableHash(revision, aliasSnapshot)) === pushed[101] ? [] : [101];
        expect((await pendingTooltips(state)).map((entry) => entry.tooltip.hash)).toEqual(expected);
        expect((await pendingTooltips(state)).map((entry) => entry.tooltip.hash)).toEqual(expected);
      }
    }
  });

  it('runs the real worker protocol with exact core digests and reuses unchanged revisions', async () => {
    const posted: unknown[] = [];
    const workerScope = { onmessage: undefined as unknown, postMessage: vi.fn() };
    vi.stubGlobal('self', workerScope);
    await import('./fingerprints.worker');
    class TestWorker {
      onmessage?: (event: { data: unknown }) => void;
      postMessage(data: unknown) {
        posted.push(data);
        workerScope.postMessage.mockImplementation((response) =>
          this.onmessage?.({ data: response }),
        );
        void (workerScope.onmessage as (event: { data: unknown }) => Promise<void>)({
          data: structuredClone(data),
        });
      }
    }
    vi.stubGlobal('Worker', TestWorker);
    const original = structuredClone(tooltip);
    const aliases = { 10: { to: 101, kind: 'frame' as const } };
    original.bungieSnapshot = {
      description: 'Metadata that is not published',
      snapshotAt: '2026-01-01T00:00:00Z',
    };
    expect(await fingerprints([original], aliases)).toEqual([
      await publishableHash(original, aliases),
    ]);
    expect(await fingerprints([original], aliases)).toEqual([
      await publishableHash(original, aliases),
    ]);
    expect(posted).toHaveLength(1);
    expect((posted[0] as FingerprintRequest).tooltips[0]).not.toHaveProperty('bungieSnapshot');
    const changed = { ...original, associated: [{ hash: 99, kind: 'related' as const }] };
    expect(await fingerprints([changed], aliases)).toEqual([
      await publishableHash(changed, aliases),
    ]);
    expect(await fingerprints([original], {})).toEqual([await publishableHash(original)]);
    expect(posted).toHaveLength(3);
  });
});

describe('inactiveMoves', () => {
  const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };

  const tooltip: Tooltip = {
    hash: 123,
    associated: [],
    text: {
      en: { text: 'Original text', updatedAt: stamp.at, updatedBy: 'alice' },
    },
  };

  function data(
    moves: InactiveMoves,
    pushed: Record<string, string>,
    withTooltip = true,
  ): EditorData {
    return {
      items: {
        123: {
          hash: 123,
          name: 'Perk',
          categoryId: 'weapon-perk',
          icon: '',
          inGameDescription: '',
        },
      },
      categories: [],
      aliases: { 789: { to: 123, kind: 'frame' } },
      bundle: {
        sourceCommit: 'fixture',
        generatedAt: stamp.at,
        tooltips: withTooltip ? { 123: tooltip } : {},
        permissions: { users: {} },
        pushed,
        inactiveMoves: moves,
      },
    };
  }

  it('lists an inactive item as a pending removal, and hides it only after its removal marker lands', async () => {
    const current = data({ 123: stamp }, {});
    current.bundle.pushed[123] = await publishableHash(tooltip, current.aliases);
    const [entry] = await pendingTooltips(current);
    expect(entry).toMatchObject({ inactiveChange: 'remove', markerOnly: false });
    expect(entry.tooltip).toBe(tooltip);
    expect(publishableHashes([entry])).toEqual([123]);
    const published = data({ 123: stamp }, { 123: await inactiveRemovalHash(123) });
    expect(await pendingTooltips(published)).toEqual([]);
  });

  it('shows a pending re-add after move-out, then returns to ordinary edits after publishing', async () => {
    const restored = data(
      { 123: { ...stamp, inactive: false } },
      { 123: await inactiveRemovalHash(123) },
    );
    expect((await pendingTooltips(restored))[0]).toMatchObject({
      inactiveChange: 'restore',
      markerOnly: false,
    });
    restored.bundle.pushed = {
      123: await inactivePublishableHash(tooltip, restored.aliases, restored.bundle.inactiveMoves),
    };
    expect(await pendingTooltips(restored)).toEqual([]);
  });

  it('makes textless or unstored removals selectable without creating a tooltip document', async () => {
    const current = data({ 123: stamp }, {}, false);
    const entries = await pendingTooltips(current);
    expect(entries[0]).toMatchObject({
      inactiveChange: 'remove',
      tooltip: { hash: 123, text: {} },
    });
    expect(selectedPending(new Set([123]), entries)).toEqual([123]);
    expect(publishableHashes(entries)).toEqual([123]);
    expect(current.bundle.tooltips).toEqual({});
  });

  it('hides a textless re-add until there is real saved content to export', async () => {
    const restored = data(
      { 123: { ...stamp, inactive: false } },
      { 123: await inactiveRemovalHash(123) },
      false,
    );
    expect(await pendingTooltips(restored)).toEqual([]);
    const edited = data(restored.bundle.inactiveMoves!, restored.bundle.pushed, true);
    const entries = await pendingTooltips(edited);
    expect(entries[0].inactiveChange).toBe('restore');
    expect(selectedPending(new Set([123]), entries)).toEqual([123]);
  });

  it('reviews an alias-only removal and re-add on its canonical row instead of hiding it as marker-only', async () => {
    const moved = data({ 789: stamp }, {});
    moved.bundle.pushed[123] = await publishableHash(tooltip, moved.aliases);
    expect((await pendingTooltips(moved))[0]).toMatchObject({
      inactiveAliases: [789],
      markerOnly: false,
    });
    const digest = await inactivePublishableHash(
      tooltip,
      moved.aliases,
      moved.bundle.inactiveMoves,
    );
    const restored = data({ 789: { ...stamp, inactive: false } }, { 123: digest });
    expect((await pendingTooltips(restored))[0]).toMatchObject({
      inactiveAliases: [789],
      markerOnly: false,
    });
    expect(restored.bundle.tooltips[123]).toBe(tooltip);
  });
});

describe('kinds', () => {
  const globals = { variables: 'var e = 🡅', titles: '' };

  const tooltip = (en: string, extra: Partial<Tooltip> = {}): Tooltip => ({
    hash: 7,
    text: { en: { text: en, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'fixture' } },
    associated: [],
    ...extra,
  });

  const entry = (saved: Tooltip, extra: Partial<PendingTooltip> = {}): PendingTooltip => ({
    tooltip: saved,
    name: 'Golden Tricorn',
    category: 'Weapon Perks',
    categoryId: 'weapon-perks',
    categoryOrder: 0,
    markerOnly: false,
    isNew: false,
    pushed: 'marker',
    ...extra,
  });

  /** The real rendered check for each changed language, as the worker answers it. */
  const outputs = (before: Tooltip, after: Tooltip) =>
    textLanguages(before, after).map((lang) =>
      compareDiffOutput(before.text[lang]?.text ?? '', after.text[lang]?.text ?? '', globals),
    );

  const kind = (before: Tooltip | null, after: Tooltip) =>
    publishedKind(before, after, before ? outputs(before, after) : []);

  describe('row words known without the published text', () => {
    it('names removals, restores, holds, leftovers, and new tooltips at once', () => {
      const saved = tooltip('Text');
      expect(localKind(entry(saved, { inactiveChange: 'remove' }))?.kind).toBe('Removed');
      expect(localKind(entry(saved, { inactiveChange: 'restore' }))?.kind).toBe('Restored');
      expect(localKind(entry(saved, { unpublishable: 'Set bonuses wait.' }))?.kind).toBe('On hold');
      expect(localKind(entry(saved, { markerOnly: true }))?.kind).toBe('Leftover');
      expect(localKind(entry(saved, { isNew: true, pushed: undefined }))?.kind).toBe('New');
      // A published change waits for its published text: never a guess.
      expect(localKind(entry(saved))).toBeUndefined();
      expect(kindOf(entry(saved), undefined, {})).toBeUndefined();
      expect(kindOf(entry(saved), { status: 'loading' }, {})).toBeUndefined();
      expect(kindOf(entry(saved), { status: 'error', error: 'x' }, {})).toBeUndefined();
      expect(kindOf(entry(saved), { status: 'missing' }, {})).toBeUndefined();
      // The server has no published version: new.
      expect(kindOf(entry(saved), { status: 'ready', tooltip: null }, {})?.kind).toBe('New');
    });
  });

  describe('row words from the published text (real renderer)', () => {
    const before = tooltip(goldenTricorn.before);
    const after = tooltip(goldenTricorn.after);

    it('reads a markup-only migration as no visible change, with its changed lines', () => {
      const result = kind(before, after);
      expect(result).toMatchObject({ kind: 'No visible change' });
      expect(result?.markupLines).toBe(changedLines(goldenTricorn.before, goldenTricorn.after));
      expect(result?.markupLines).toBeGreaterThan(0);
    });

    it('names which perk a text change reaches', () => {
      const enhancedOnly = tooltip(goldenTricorn.after.replace('8 seconds', '9 seconds'));
      expect(kind(after, enhancedOnly)).toMatchObject({
        kind: 'Text changed',
        scope: 'enhanced',
        variants: true,
        languages: ['en'],
      });
      const baseOnly = tooltip(
        goldenTricorn.after.replace(
          'var refresh = refresh the buff duration.',
          'var refresh = renew the buff duration.',
        ),
      );
      expect(kind(after, baseOnly)).toMatchObject({ kind: 'Text changed', scope: 'base' });
      // A text with one form: just "Text changed".
      expect(kind(tooltip('Lasts 2 seconds.'), tooltip('Lasts 3 seconds.'))).toEqual({
        kind: 'Text changed',
        languages: ['en'],
        variants: false,
      });
    });

    it('lists the languages whose rendered text changed', () => {
      const base = tooltip('Same', {
        text: {
          en: { text: 'Same', updatedAt: '', updatedBy: '' },
          de: { text: 'Alt', updatedAt: '', updatedBy: '' },
        },
      });
      const german = structuredClone(base);
      german.text.de!.text = 'Neu';
      expect(kind(base, german)).toMatchObject({ kind: 'Text changed', languages: ['de'] });
    });

    it('reads links-only and comment-only edits, and lets a text change win', () => {
      const saved = tooltip('Same');
      const associated = [{ hash: 1596513538, kind: 'related' as const }];
      expect(kind(saved, { ...saved, associated })).toEqual({ kind: 'Associations changed' });
      expect(
        kind(saved, { ...saved, associated, custom: { categoryId: 'effects' } } as Tooltip),
      ).toEqual({ kind: 'Links changed' });
      // A kind change or a reorder is an association change too.
      const two = { ...saved, associated: [...associated, { hash: 1, kind: 'related' as const }] };
      expect(
        kind(two, {
          ...two,
          associated: [{ ...associated[0]!, kind: 'key-context' as const }, two.associated[1]!],
        }),
      ).toEqual({ kind: 'Associations changed' });
      expect(kind(two, { ...two, associated: [...two.associated].reverse() })).toEqual({
        kind: 'Associations changed',
      });
      expect(kind(saved, { ...saved, custom: { categoryId: 'effects' } } as Tooltip)?.kind).toBe(
        'Links changed',
      );
      expect(kind(tooltip('Same\n// old'), tooltip('Same\n// new'))).toMatchObject({
        kind: 'No visible change',
        markupLines: 1,
      });
      expect(
        kind(saved, tooltip('Different', { associated: [{ hash: 1, kind: 'related' as const }] })),
      ).toMatchObject({ kind: 'Text changed' });
      expect(kind(null, saved)?.kind).toBe('New');
    });

    it('keeps the association signal apart from the text check, holds included', () => {
      const live = tooltip('Live');
      const saved = tooltip('Saved', { associated: [{ hash: 1, kind: 'related' as const }] });
      const published = { status: 'ready' as const, tooltip: live };
      const text = { kind: 'Text changed' as const };
      // Mixed: its kind plus the association bit; filtered by either word.
      const mixed = rowWord(entry(saved), published, text);
      expect(wordText(mixed)).toBe('Text changed · Associations');
      expect(wordMatches(mixed, 'Text changed')).toBe(true);
      expect(wordMatches(mixed, 'Associations changed')).toBe(true);
      // Still being checked (or the check failed): the association change still shows and filters.
      const checking = rowWord(entry(saved), published, undefined);
      expect(wordText(checking)).toBe('Associations');
      expect(wordMatches(checking, 'Associations changed')).toBe(true);
      // A hold keeps its word and gains the signal.
      const held = entry(saved, { unpublishable: 'No generator entry' });
      expect(wordText(rowWord(held, published, localKind(held)))).toBe('On hold · Associations');
      // Association-only rows read the plain word once; text-only rows carry no signal.
      const only = rowWord(entry({ ...live, associated: saved.associated }), published, {
        kind: 'Associations changed',
      });
      expect(wordText(only)).toBe('Associations changed');
      expect(wordText(rowWord(entry(tooltip('Other')), published, text))).toBe('Text changed');
      // Removals and rows without a published version carry no signal.
      const removal = entry(saved, { inactiveChange: 'remove' });
      expect(rowWord(removal, published, localKind(removal))?.associations).toBe(false);
      expect(rowWord(entry(saved), { status: 'loading' }, undefined)).toBeUndefined();
    });

    it('leaves the row without a word when the rendered check failed', () => {
      expect(publishedKind(tooltip('a'), tooltip('b'), [undefined])).toBeUndefined();
    });

    it('classifies in the background and keeps the result for exactly that text', async () => {
      const saved = tooltip(goldenTricorn.after);
      const row = entry(saved);
      const published = { status: 'ready' as const, tooltip: before };
      const data = {
        bundle: { tooltips: { 2: tooltip(globals.variables, { hash: 2 }), 7: saved } },
        items: {},
        aliases: {},
        categories: [],
      } as unknown as EditorData;
      useKinds.setState({ byHash: {} });
      classifyRows([{ entry: row, published }], data);
      await expect
        .poll(() => kindOf(row, published, useKinds.getState().byHash)?.kind)
        .toBe('No visible change');
      // A newer saved text is not the classified one: unknown until it is checked again.
      const newer = entry(tooltip(goldenTricorn.after + '\nMore'));
      expect(kindOf(newer, published, useKinds.getState().byHash)).toBeUndefined();
    });

    it('checks translated output against the same fallback variables as Review detail', async () => {
      const before = tooltip('Same');
      const fresh = { ...before.text.en!, sourceUpdatedAt: before.text.en!.updatedAt };
      before.text.de = { ...fresh, text: '#damage' };
      const saved = { ...before, text: { ...before.text, de: { ...fresh, text: '5' } } };
      const variables: Tooltip = {
        hash: 2,
        associated: [],
        text: {
          en: { ...fresh, text: 'var damage = 10' },
          de: { ...fresh, text: 'var damage = 5', sourceUpdatedAt: '2025-01-01T00:00:00Z' },
        },
      };
      const row = entry(saved);
      const published = { status: 'ready' as const, tooltip: before };
      const data = {
        bundle: { tooltips: { 2: variables, 7: saved } },
        items: {},
        aliases: {},
        categories: [],
      } as unknown as EditorData;
      useKinds.setState({ byHash: {} });
      classifyRows([{ entry: row, published }], data);
      await expect
        .poll(() => kindOf(row, published, useKinds.getState().byHash))
        .toMatchObject({ kind: 'Text changed', languages: ['de'] });
    });
  });

  it('reads what goes live: a fallback flip and a number change are text changes', () => {
    // Security review 1 finding 1.
    const english = { text: 'English text', updatedAt: '2026-06-01T00:00:00Z', updatedBy: 'x' };
    const french = (sourceUpdatedAt: string) => ({
      text: 'Texte français',
      updatedAt: '2026-06-01T00:00:00Z',
      updatedBy: 'x',
      sourceUpdatedAt,
    });
    // Before: the French text is over 90 days behind English, so French players read English.
    const before = { ...tooltip('x'), text: { en: english, fr: french('2026-01-01T00:00:00Z') } };
    // After: the translation is current again; the French words themselves did not change.
    const after = { ...tooltip('x'), text: { en: english, fr: french('2026-06-01T00:00:00Z') } };
    const outputs = textLanguages(before, after).map((lang) =>
      compareDiffOutput(exportedText(before, lang), exportedText(after, lang), globals),
    );
    expect(publishedKind(before, after, outputs)).toMatchObject({
      kind: 'Text changed',
      languages: ['fr'],
    });
    // Only the stored number values change.
    const numbered = (next: number): Tooltip => ({
      ...tooltip('Deals damage.'),
      text: {
        en: {
          text: 'Deals damage.',
          updatedAt: '',
          updatedBy: '',
          numbers: { ids: ['1'], next: String(next), retired: {} } as never,
        },
      },
    });
    expect(publishedKind(numbered(1), numbered(2), [])).toMatchObject({
      kind: 'Text changed',
      numbers: true,
    });
  });

  it('a check that throws leaves the row without a word, and is not left running', async () => {
    const saved = tooltip('New');
    const row = entry(saved);
    const published = { status: 'ready' as const, tooltip: tooltip('Old') };
    const data = {
      bundle: { tooltips: { 7: saved } },
      get items(): never {
        throw new Error('unreadable');
      },
      aliases: {},
      get categories(): never {
        throw new Error('unreadable');
      },
    } as unknown as EditorData;
    Object.defineProperty(data.bundle, 'globalsPending', {
      get() {
        throw new Error('unreadable');
      },
    });
    useKinds.setState({ byHash: {} });
    classifyRows([{ entry: row, published }], data);
    await expect.poll(() => Object.values(useKinds.getState().byHash)).toHaveLength(1);
    expect(kindOf(row, published, useKinds.getState().byHash)).toBeUndefined();
  });

  it('keeps the answer for the latest imports when they change during a running check', async () => {
    // Code review 1 finding 1: hash 7 shows hash 8's text; hash 8 changes while 7 is checked.
    const published = { status: 'ready' as const, tooltip: tooltip('Old') };
    const saved = tooltip('import main from 8');
    const row = entry(saved);
    const snapshot = (text: string) =>
      ({
        bundle: { tooltips: { 7: saved, 8: { ...tooltip(text), hash: 8 } } },
        items: {},
        aliases: {},
        categories: [],
      }) as unknown as EditorData;
    useKinds.setState({ byHash: {} });
    classifyRows([{ entry: row, published }], snapshot('Old'));
    classifyRows([{ entry: row, published }], snapshot('New'));
    await expect
      .poll(() => kindOf(row, published, useKinds.getState().byHash)?.kind)
      .toBe('Text changed');
    // The older check finished too, and never replaced the newer answer.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(kindOf(row, published, useKinds.getState().byHash)?.kind).toBe('Text changed');
  });

  it('checks many rows in few updates and gives each its own word', async () => {
    const rows = Array.from({ length: 300 }, (_, index) => {
      const hash = 1000 + index;
      const saved = { ...tooltip('Same'), hash };
      const before = index % 2 ? saved.text.en!.text : 'Old';
      return {
        entry: { ...entry(saved), tooltip: saved },
        published: { status: 'ready' as const, tooltip: { ...tooltip(before), hash } },
      };
    });
    const data = {
      bundle: {
        tooltips: Object.fromEntries(rows.map(({ entry: row }) => [row.tooltip.hash, row.tooltip])),
      },
      items: {},
      aliases: {},
      categories: [],
    } as unknown as EditorData;
    useKinds.setState({ byHash: {} });
    let updates = 0;
    const stop = useKinds.subscribe(() => updates++);
    classifyRows(rows, data);
    // Asked again while they run (the page draws again): no second check.
    classifyRows(rows, data);
    await expect.poll(() => Object.keys(useKinds.getState().byHash).length).toBe(300);
    stop();
    expect(updates).toBeLessThan(40);
    const words = rows.map(
      ({ entry: row, published }) => kindOf(row, published, useKinds.getState().byHash)?.kind,
    );
    expect(words).toEqual(
      rows.map((_, index) => (index % 2 ? 'No visible change' : 'Text changed')),
    );
  });

  it('refreshes Review output when an alias alone changes its fallback source', async () => {
    const before = tooltip('Same');
    const fresh = { ...before.text.en!, sourceUpdatedAt: before.text.en!.updatedAt };
    before.text.de = { ...fresh, text: 'import main from 20' };
    const saved = { ...before, text: { ...before.text, de: { ...fresh, text: '5' } } };
    const row = entry(saved);
    const published = { status: 'ready' as const, tooltip: before };
    const rows = [{ entry: row, published }];
    const data = {
      bundle: {
        tooltips: {
          7: saved,
          8: {
            ...tooltip('5'),
            hash: 8,
            text: { en: { ...fresh, text: '5' }, de: { ...fresh, text: '5' } },
          },
          9: {
            ...tooltip('10'),
            hash: 9,
            text: {
              en: { ...fresh, text: '10' },
              de: { ...fresh, text: '5', sourceUpdatedAt: '2025-01-01T00:00:00Z' },
            },
          },
        },
      },
      items: {},
      aliases: { 20: { to: 8, kind: 'sandbox' } },
      categories: [],
    } as unknown as EditorData;
    const moved: EditorData = { ...data, aliases: { 20: { to: 9, kind: 'sandbox' } } };
    const word = () => kindOf(row, published, useKinds.getState().byHash)?.kind;
    useKinds.setState({ byHash: {} });
    classifyRows(rows, data);
    await expect.poll(word).toBe('No visible change');

    classifyRows(rows, moved);
    await expect.poll(word).toBe('Text changed');

    // The alias moves back and then returns to the already checked target before the check replies.
    classifyRows(rows, data);
    classifyRows(rows, moved);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(word()).toBe('Text changed');

    // Different aliases also supersede an in-flight check before any result has been cached.
    useKinds.setState({ byHash: {} });
    classifyRows(rows, data);
    classifyRows(rows, moved);
    await expect.poll(word).toBe('Text changed');
  });

  it('counts a publish by kind, with the Oxford comma', () => {
    expect(kindCounts(['New', 'New', 'No visible change'])).toBe(
      '2 new tooltips and 1 with no visible change',
    );
    expect(kindCounts(['Text changed', 'New', 'Removed'])).toBe(
      '1 new tooltip, 1 with changed text, and 1 removed',
    );
    expect(kindCounts(['Text changed', 'Text changed'])).toBe('2 tooltips with changed text');
    expect(kindCounts(['New'])).toBe('1 new tooltip');
    // A row still being checked is a tooltip like the others.
    expect(kindCounts([undefined])).toBe('1 tooltip');
    expect(kindCounts([undefined, undefined])).toBe('2 tooltips');
    expect(kindCounts([undefined, 'New', undefined])).toBe('1 new tooltip and 2 more');
  });
});

describe('markerOnly', () => {
  const stamp = { updatedAt: '2026-06-01T00:00:00Z', updatedBy: 'a' };

  const tooltip = (hash: number, text = 'English'): Tooltip => ({
    hash,
    associated: [],
    text: { en: { text, ...stamp } },
  });

  function editor(tooltips: Tooltip[], aliases: Aliases, pushed: Record<number, string>) {
    return {
      items: Object.fromEntries(
        tooltips.map((t) => [
          t.hash,
          { hash: t.hash, name: `Tooltip ${t.hash}`, categoryId: 'perk', icon: '' },
        ]),
      ),
      categories: [],
      aliases,
      bundle: {
        tooltips: Object.fromEntries(tooltips.map((t) => [t.hash, t])),
        pushed,
      },
    } as unknown as EditorData;
  }

  describe('marker-only classification', () => {
    // 10 is an alias of 101: tooltip 101 carries an incoming-alias marker in its digest.
    const aliases: Aliases = { 10: { to: 101, kind: 'frame' } };

    it('separates alias-marker leftovers from content changes and never-pushed tooltips', async () => {
      const left = tooltip(101);
      const edited = tooltip(102, 'Edited after the push');
      const fresh = tooltip(103);
      const pushed = {
        // Pushed before the alias existed: only the marker differs now.
        101: await publishableHash(left),
        // Pushed with other text: a real content change.
        102: await publishableHash(tooltip(102, 'Original')),
      };
      const entries = await pendingTooltips(
        editor([left, edited, fresh], { ...aliases, 11: { to: 102, kind: 'frame' } }, pushed),
      );
      const byHash = Object.fromEntries(entries.map((e) => [e.tooltip.hash, e]));
      expect(byHash[101]).toMatchObject({ markerOnly: true, isNew: false });
      expect(byHash[102]).toMatchObject({ markerOnly: false, isNew: false });
      expect(byHash[103]).toMatchObject({ markerOnly: false, isNew: true });
    });

    it('never calls an entry without incoming aliases marker-only', async () => {
      const plain = tooltip(5);
      const entries = await pendingTooltips(
        editor([plain], {}, { 5: await publishableHash(tooltip(5, 'Other')) }),
      );
      expect(entries[0].markerOnly).toBe(false);
    });

    it('keeps leftovers out of Select page and the sidebar list', async () => {
      const left = tooltip(101);
      const edited = tooltip(102, 'Edited');
      const entries = await pendingTooltips(
        editor([left, edited], aliases, {
          101: await publishableHash(left),
          102: await publishableHash(tooltip(102, 'Original')),
        }),
      );
      expect(publishableHashes(entries)).toEqual([102]);
      expect(sidebarChanges(entries).map((change) => change.hash)).toEqual([102]);
    });
  });
});

describe('model', () => {
  const tooltip: Tooltip = {
    hash: 123,
    text: { en: { text: 'Original', updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'alice' } },
    associated: [],
  };

  function data(tooltips: Tooltip[], pushed: Record<string, string> = {}): EditorData {
    return {
      items: {
        123: { hash: 123, name: 'Demo', categoryId: 'perk', icon: '', inGameDescription: '' },
      },
      categories: [{ id: 'perk', label: 'Perks', group: 'Weapons', order: 1 }],
      aliases: {},
      bundle: {
        sourceCommit: 'abc',
        generatedAt: '2026-01-01T00:00:00Z',
        tooltips: Object.fromEntries(tooltips.map((entry) => [entry.hash, entry])),
        pushed,
        permissions: { users: {} },
      },
    };
  }

  describe('review pending content', () => {
    const sample: Tooltip = {
      ...tooltip,
      hash: showcaseTooltipHash,
      custom: { name: showcaseName, categoryId: showcaseCategory },
      text: { en: { ...tooltip.text.en!, text: showcaseText } },
    };
    it('keeps the showcase out of both import catalogues and validation', () => {
      const state = data([sample, tooltip]);
      state.aliases = { 321: { to: sample.hash, kind: 'name' } };
      const source = `import Showcase from ${sample.hash}\nOrdinary tooltip.`;
      const imports = importGlobals(state, {}, 'en').imports!;
      const draftImports = tooltipImports(
        { 123: tooltip },
        { [sample.hash]: { base: sample, next: sample } },
        'en',
        state.aliases,
      );
      const lookup = tooltipImports(state.bundle.tooltips, {}, 'en', state.aliases, {
        lookupOnly: true,
      });
      for (const catalogue of [imports, draftImports, lookup]) {
        expect(catalogue[sample.hash]).toBeUndefined();
        expect(catalogue[321]).toBeUndefined();
        expect(Object.keys(catalogue)).not.toContain(String(sample.hash));
        expect(Object.keys(catalogue)).not.toContain('321');
      }
      expect(
        parseMarkup(source, { variables: '', titles: '', imports }).diagnostics,
      ).toContainEqual(expect.objectContaining({ severity: 'error' }));
      const next = { ...tooltip, text: { en: { ...tooltip.text.en!, text: source } } };
      expect(validateChanges([{ hash: tooltip.hash, base: tooltip, next }], state)).toContainEqual(
        expect.objectContaining({ severity: 'error' }),
      );
      expect(globalsInPlaceSaveIssue(source)).toBe('The Feature showcase cannot be imported.');
    });
    it('lists the showcase in its own category, not in the one it is saved with', async () => {
      const [entry] = await pendingTooltips(data([sample]));
      expect(entry).toMatchObject({ category: showcaseName, categoryId: 'feature-showcase' });
    });
    it('clears the settled showcase row', async () => {
      const state = data([sample], { [sample.hash]: await publishableHash(sample) });
      expect(await pendingTooltips(state)).toEqual([]);
    });
    it('excludes raw global aggregate rows from Review', async () => {
      const hashes = [1, 2, 3];
      const state = data([0, ...hashes].map((hash) => ({ ...tooltip, hash })));
      for (const hash of [0, ...hashes])
        state.items[hash] = { ...state.items[123], hash, categoryId: 'none' };
      const entries = await pendingTooltips(state);
      expect(entries.map((entry) => entry.category)).toEqual(['Other: none']);
      expect(
        queueView(entries, '', '', new Set(), 'hidden').items.filter(
          ({ kind }) => kind === 'group',
        ),
      ).toMatchObject([{ label: 'Other: none', publishable: [0] }]);
    });
    it('lists never-pushed and content changes, not metadata-only changes', async () => {
      const pushed = { 123: await publishableHash(tooltip) };
      expect(await pendingTooltips(data([tooltip], pushed))).toEqual([]);
      const metadata = structuredClone(tooltip);
      metadata.text.en!.updatedBy = 'bob';
      metadata.bungieSnapshot = { description: 'changed', snapshotAt: '2026-10-27T00:00:00Z' };
      expect(await pendingTooltips(data([metadata], pushed))).toEqual([]);
      expect((await pendingTooltips(data([tooltip]))).map((entry) => entry.tooltip.hash)).toEqual([
        123,
      ]);
      metadata.text.en!.text = 'Changed';
      expect(await pendingTooltips(data([metadata], pushed))).toHaveLength(1);
    });
    it('includes association/custom changes and excludes aliases', async () => {
      const changed = { ...tooltip, associated: [{ hash: 456, kind: 'related' as const }] };
      const state = data([changed, { ...tooltip, hash: 456 }], {
        123: await publishableHash(tooltip),
      });
      state.aliases = { 456: { to: 123, kind: 'frame' } };
      const entries = await pendingTooltips(state);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ name: 'Demo', category: 'Perks', tooltip: { hash: 123 } });
    });
    it('lists a canonical again when a new alias must reach live', async () => {
      const state = data([tooltip], { 123: await publishableHash(tooltip) });
      expect(await pendingTooltips(state)).toEqual([]);
      state.aliases = { 456: { to: 123, kind: 'frame' } };
      expect((await pendingTooltips(state)).map((entry) => entry.tooltip.hash)).toEqual([123]);
      const pushed = { 123: await publishableHash(tooltip, state.aliases) };
      expect(await pendingTooltips(state, pushed)).toEqual([]);
      state.aliases = { 457: { to: 123, kind: 'frame' } };
      expect(await pendingTooltips(state, pushed)).toHaveLength(1);
    });
    it('discards a prepared comparison when a mutable marker map changes in place', async () => {
      const state = data([tooltip]);
      const entries = await pendingTooltips(state);
      expect(preparedPending(state)).toBe(entries);

      state.bundle.pushed[tooltip.hash] = await publishableHash(tooltip);

      expect(preparedPending(state)).toBeUndefined();
      expect(await pendingTooltips(state)).toEqual([]);
    });
    it('keeps canonical enhanced tooltips even when navigation pairs them with a base', async () => {
      const state = data([tooltip, { ...tooltip, hash: 456 }]);
      state.items[456] = { ...state.items[123], hash: 456, name: 'Enhanced', baseHash: 123 };
      expect(await pendingTooltips(state)).toHaveLength(2);
    });
  });

  describe('unpublishable rows', () => {
    it('flags tooltips with no generator entry unless custom, and never selects them', async () => {
      const orphan = { ...tooltip, hash: 777 };
      const custom = {
        ...tooltip,
        hash: 888,
        custom: { name: 'Mine', categoryId: 'perk' },
      } as Tooltip;
      const entries = await pendingTooltips(data([tooltip, orphan, custom]));
      const flagged = Object.fromEntries(
        entries.map((entry) => [entry.tooltip.hash, Boolean(entry.unpublishable)]),
      );
      expect(flagged).toEqual({ 123: false, 777: true, 888: false });
      const all = new Set([123, 777, 888]);
      expect(selectedPending(all, entries).sort()).toEqual([123, 888]);
      expect(publishableHashes(entries).sort()).toEqual([123, 888]);
    });
    it('holds set bonuses until cut-over: listed, with the reason, never selected', async () => {
      const generator = { ...tooltip, hash: 900 };
      const custom = {
        ...tooltip,
        hash: 901,
        custom: { name: 'Example Set (2 pc): Bonus', categoryId: 'armor-set-bonus' },
      } as Tooltip;
      const state = data([tooltip, generator, custom]);
      state.items[900] = {
        hash: 900,
        name: 'Example Set (4 pc): Bonus',
        categoryId: 'armor-set-bonus',
        icon: '',
        inGameDescription: '',
      };
      const entries = await pendingTooltips(state);
      const reasons = Object.fromEntries(
        entries.map((entry) => [entry.tooltip.hash, entry.unpublishable]),
      );
      expect(reasons).toEqual({
        123: undefined,
        900: `${setBonusHoldMessage}.`,
        901: `${setBonusHoldMessage}.`,
      });
      const all = new Set([123, 900, 901]);
      expect(selectedPending(all, entries)).toEqual([123]);
      expect(publishableHashes(entries)).toEqual([123]);
    });
  });

  describe('review selection and navigation', () => {
    it('toggles without mutation and only submits still-pending hashes', async () => {
      const original = new Set([123, 999]);
      expect(toggleSelection(original, 123)).toEqual(new Set([999]));
      expect(original).toEqual(new Set([123, 999]));
      expect(toggleSelection(original, 456)).toEqual(new Set([123, 456, 999]));
      expect(selectedPending(original, await pendingTooltips(data([tooltip])))).toEqual([123]);
    });
    it('publishes exactly the included rows: still pending, publishable, not running, list order', () => {
      const row = (hash: number, extra: Partial<PendingTooltip> = {}): PendingTooltip => ({
        tooltip: { ...tooltip, hash },
        name: `Row ${hash}`,
        category: 'Perks',
        categoryId: 'perk',
        categoryOrder: 1,
        markerOnly: false,
        isNew: false,
        ...extra,
      });
      const pending = [
        row(1),
        row(2),
        row(3, { unpublishable: 'Set bonuses wait.' }),
        row(4, { markerOnly: true }),
        row(5),
        row(6, { tooltip: { hash: 6, text: {}, associated: [] } }),
      ];
      // Ticked: 5, 1, 3 (held), 4 (a leftover ticked by hand), 6 (no text), 9 (no longer pending),
      // and 2 inside a running publish. Nothing is included that was not ticked.
      const sent = publishSelection(new Set([5, 1, 3, 4, 6, 9, 2]), pending, new Set([2]));
      expect(sent.map(({ tooltip }) => tooltip.hash)).toEqual([1, 4, 5]);
      expect(publishSelection(new Set(), pending, new Set())).toEqual([]);
      // The entries are the pending rows themselves (the confirm dialog's list and the payload).
      expect(sent[0]).toBe(pending[0]);
    });
    it('bounds previous/next including empty lists', () => {
      expect(stepIndex(0, -1, 2)).toBe(0);
      expect(stepIndex(1, 1, 2)).toBe(1);
      expect(stepIndex(0, 1, 2)).toBe(1);
      expect(stepIndex(0, 1, 0)).toBe(0);
    });
    it.each(['trial', 'translator', null] as const)('does not let %s publish', (role) => {
      expect(canPush({ id: 1, login: 'user', role })).toBe(false);
    });
    it('allows only editor and maintainer', () => {
      expect(canPush(null)).toBe(false);
      expect(canPush({ id: 1, login: 'user', role: 'editor' })).toBe(true);
      expect(canPush({ id: 1, login: 'user', role: 'maintainer' })).toBe(true);
    });
  });

  it('keeps text-less records out of Review and selection, then includes them after text is added', async () => {
    const empty = { ...tooltip, text: {} };
    expect(await pendingTooltips(data([empty]))).toEqual([]);
    const written = await pendingTooltips(data([tooltip]));
    expect(publishableHashes(written)).toEqual([123]);
    expect(selectedPending(new Set([123]), written)).toEqual([123]);
    const injected = written.map((entry) => ({ ...entry, tooltip: empty }));
    expect(publishableHashes(injected)).toEqual([]);
    expect(selectedPending(new Set([123]), injected)).toEqual([]);
  });

  it('keeps an emptied reserved global library out of Review and selection', async () => {
    const global = {
      ...tooltip,
      hash: 2,
      text: {},
      custom: { name: 'Variables', categoryId: 'global' },
    };
    const entries = await pendingTooltips(data([global]));
    expect(entries).toEqual([]);
    expect(selectedPending(new Set([2]), entries)).toEqual([]);
  });
});

describe('publishStatus', () => {
  const base: PublishOp = {
    opId: '01M6GMFKG0JPP01N49ZMR9Z9TS',
    userId: '1',
    createdAt: 1_000_000,
    hashes: [1, 2, 3],
    expected: {},
    previous: {},
    status: 'created',
    updatedAt: 1_000_000,
  };

  const view = (patch: Partial<PublishOp>, now = base.createdAt + 1000, note?: string) =>
    describeOp({ ...base, ...patch }, note, now, (ms) => `@${ms}`);

  it('words every status, and says plainly when nothing went live', () => {
    expect(view({}).chip).toBe('Sending…');
    expect(view({ status: 'pending' }).chip).toBe('Queued');
    expect(view({ status: 'done' })).toMatchObject({
      chip: 'Published',
      tone: 'ok',
      finished: true,
    });
    expect(view({ status: 'unchanged' }).chip).toBe('Already live');
    expect(view({ status: 'stale' })).toMatchObject({ chip: 'Changed', tone: 'warn' });
    expect(view({ status: 'stale' }).detail).toContain('Nothing from this request went live');
    expect(view({ status: 'rejected' })).toMatchObject({ chip: 'Rejected', tone: 'bad' });
    expect(view({ status: 'failed' })).toMatchObject({ chip: 'Failed', tone: 'bad' });
    expect(view({ status: 'failed', error: 'Dropped.' }).detail).toBe('Dropped.');
    expect(view({ status: 'pending' }).lead).toBe('3 tooltips');
  });

  it('turns a pending operation into Waiting (with Retry) after three minutes, and a note wins the detail', () => {
    const early = view({ status: 'pending', acceptedAt: base.createdAt }, base.createdAt + 60_000);
    expect(early.waiting).toBe(false);
    const late = view(
      { status: 'pending', acceptedAt: base.createdAt },
      base.createdAt + publishTiming.waitingMs,
    );
    expect(late).toMatchObject({ waiting: true, chip: 'Waiting' });
    expect(view({}, base.createdAt, 'Offline; retrying.').detail).toBe('Offline; retrying.');
    expect(view({ status: 'done' }).waiting).toBe(false);
  });

  it('shows a request the Worker stopped retrying as failed, with the reason and Retry', () => {
    const stalled = view({ status: 'pending', acceptedAt: base.createdAt, stalled: true });
    expect(stalled).toMatchObject({ chip: 'Failed', tone: 'bad', waiting: true, finished: false });
    expect(stalled.detail).toBe(
      'The publish job did not start after 3 automatic tries. Nothing went live yet; Retry starts it again.',
    );
    // Any queued part of a group carries it to the group's line; a finished one never shows it.
    const part = { ...base, groupId: 'G', groupSize: 3, status: 'done' as const };
    const queued = { ...part, opId: 'B', status: 'pending' as const };
    const stuck = { ...queued, opId: 'C', stalled: true as const };
    expect(groupPublishes([part, queued, stuck], 1)[0]!.op.stalled).toBe(true);
    expect(view({ status: 'done', stalled: true }).chip).toBe('Published');
    // Just kicked from here (Retry): the run may be starting, so it reads as waiting meanwhile.
    const now = base.createdAt + publishTiming.waitingMs * 2;
    const kicked = {
      status: 'pending' as const,
      acceptedAt: base.createdAt,
      stalled: true as const,
    };
    expect(view({ ...kicked, kickedAt: now - 1000 }, now).chip).toBe('Waiting');
    expect(view({ ...kicked, kickedAt: now - publishTiming.waitingMs }, now).chip).toBe('Failed');
    expect(
      groupPublishes([part, queued, { ...stuck, kickedAt: now - 1000 }], now)[0]!.op.stalled,
    ).toBeUndefined();
  });

  it("counts only other people's old, valid queue entries", () => {
    const now = Date.parse('2026-11-03T12:30:00Z');
    const old = '2026-11-03T12:00:00Z';
    const queue = [
      { opId: 'A', requester: { id: 2, login: 'x' }, hashes: [1], createdAt: old },
      {
        opId: 'B',
        requester: { id: 3, login: 'y' },
        hashes: [1],
        createdAt: '2026-11-03T12:29:00Z',
      },
      {
        opId: 'C',
        requester: { id: 4, login: 'z' },
        hashes: [1],
        createdAt: '2026-11-03T11:00:00Z',
      },
      { opId: 'D', invalid: true as const },
      { opId: 'MINE', requester: { id: 1, login: 'me' }, hashes: [1], createdAt: old },
    ];
    expect(foreignWaiting(queue, new Set(['MINE']), now)).toEqual({
      count: 2,
      since: Date.parse('2026-11-03T11:00:00Z'),
      opId: 'C',
    });
    expect(foreignWaiting(undefined, new Set(), now)).toBeUndefined();
    expect(foreignWaiting([queue[1]!], new Set(), now)).toBeUndefined();
  });

  it('aggregates partial success as pending, then incomplete when another chunk fails', () => {
    const base = {
      opId: 'A',
      groupId: 'A',
      userId: '1',
      createdAt: 1,
      updatedAt: 1,
      hashes: [1],
      expected: {},
      previous: {},
      status: 'done' as const,
    };
    const pending = { ...base, opId: 'B', hashes: [2], status: 'pending' as const };
    expect(groupPublishes([base, pending])[0]!).toMatchObject({
      op: { status: 'pending' },
      liveCount: 1,
    });
    const failed = groupPublishes([base, { ...pending, status: 'stale' }])[0]!.op;
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('1 of 2 tooltips confirmed live');
    const done = groupPublishes([base, { ...pending, status: 'done', updatedAt: 67_001 }])[0]!.op;
    expect(describeOp(done, undefined, 68_000, String).detail).toBe('Confirmed live after 1:07.');
  });

  it("PUBLISH-502: a grouped failure keeps the first failed part's own reason", () => {
    const base = {
      opId: 'A',
      groupId: 'A',
      groupSize: 3,
      userId: '1',
      createdAt: 1,
      updatedAt: 1,
      hashes: [1, 2],
      expected: {},
      previous: {},
      status: 'failed' as const,
      error:
        'Worker error (HTTP 502: GitHub batch read failed); the Worker holds no request for these tooltips. Publish again later, or report this error.',
    };
    const all = groupPublishes([base, { ...base, opId: 'B' }, { ...base, opId: 'C', hashes: [3] }]);
    expect(all[0]!.op.error).toBe(
      `Publish incomplete: 0 of 5 tooltips confirmed live. First failed part (2 tooltips): ${base.error} Check live status before publishing again.`,
    );
    // Mixed: one part went live; the reason names only the failed part, never the whole group.
    const mixed = groupPublishes([
      { ...base, status: 'done' as const, error: undefined },
      { ...base, opId: 'B', hashes: [3] },
      { ...base, opId: 'C', hashes: [4], status: 'unchanged' as const, error: undefined },
    ])[0]!.op;
    expect(mixed.status).toBe('failed');
    expect(mixed.error).toMatch(
      /^Publish incomplete: 3 of 4 tooltips confirmed live\. First failed part \(1 tooltips\): Worker error \(HTTP 502: GitHub batch read failed\)/,
    );
  });

  it('offers Retry only for a queued part, and keeps long final reasons whole', () => {
    const part = {
      opId: 'A',
      groupId: 'A',
      groupHashCount: 2,
      round: 1,
      userId: '1',
      createdAt: 1,
      updatedAt: 1,
      hashes: [1],
      expected: {},
      previous: {},
      status: 'done' as const,
    };
    const now = 10 * publishTiming.waitingMs;
    const describe = (members: PublishOp[]) => {
      const group = groupPublishes(members)[0]!;
      return describeOp(group.op, undefined, now, String, group.checking);
    };
    // Still sending: nothing the Worker could kick yet.
    expect(describe([part, { ...part, opId: 'B', hashes: [2], status: 'created' }])).toMatchObject({
      chip: 'Sending…',
      waiting: false,
    });
    // Queued long ago: Retry kicks it. Accepted just now: not waiting yet.
    const queued = { ...part, opId: 'B', hashes: [2], status: 'pending' as const, acceptedAt: 1 };
    expect(describe([part, queued]).waiting).toBe(true);
    expect(describe([part, { ...queued, acceptedAt: now - 1000 }]).waiting).toBe(false);
    // Every part finished, one receipt unread: the real state, no Retry.
    const unread = { ...part, opId: 'B', hashes: [2], status: 'rejected' as const };
    expect(describe([part, unread])).toMatchObject({ chip: 'Checking…', waiting: false });

    // Five refused 50-row parts with ten-digit hashes: every sentence and the reason survive.
    const refusedParts = Array.from({ length: 5 }, (_, index) => {
      const hashes = Array.from({ length: 50 }, (__, i) => 3_000_000_000 + index * 50 + i);
      return {
        ...part,
        opId: `P${index}`,
        hashes,
        groupHashCount: 250,
        consumers: 400,
        status: 'rejected' as const,
        receiptChecked: true as const,
        refusal: 'Missing export "Charge"',
        error: `Tooltips ${hashList(hashes)}: Missing export "Charge"`,
      };
    });
    const final = describe(refusedParts);
    expect(final.chip).toBe('Failed');
    expect(final.detail).toContain('3000000009 and 40 more: Missing export "Charge"');
    expect(final.detail).toContain('2 more parts were refused.');
    expect(final.detail.endsWith('Check live status before publishing again.')).toBe(true);
    expect(final.detail.length).toBeLessThan(800);
  });

  it('never labels an incomplete local group as published', () => {
    const only = {
      opId: 'A',
      groupId: 'A',
      groupSize: 2,
      userId: '1',
      createdAt: 1,
      updatedAt: 1,
      hashes: [1],
      expected: {},
      previous: {},
      status: 'done' as const,
    };
    expect(groupPublishes([only])[0]!.op.status).toBe('failed');
  });
});

describe('publishTranslations', () => {
  const digest = (letter: string) => letter.repeat(64);

  const row = (hash: number, lang: 'de' | 'fr' = 'de'): TranslationPublishRow => ({
    kind: 'tooltip',
    hash,
    lang,
    expected: digest('a'),
    english: digest('b'),
    before: digest('c'),
    effects: digest('d'),
  });

  const items = (...hashes: number[]) =>
    hashes.map((hash) => ({ row: row(hash), name: `Tooltip ${hash}` }));

  function tab(store = createMemoryOpStore()) {
    const api = {
      post: vi.fn<PublishApi['post']>(async () => ({ status: 'pending' })),
      postTranslations: vi.fn<PublishApi['postTranslations']>(async () => ({ status: 'pending' })),
      status: vi.fn<PublishApi['status']>(async () => 'pending'),
      translationStatus: vi.fn<PublishApi['translationStatus']>(async () => ({
        status: 'pending',
      })),
      kick: vi.fn<PublishApi['kick']>(async () => undefined),
    };
    const acked: string[] = [];
    const forbidden = vi.fn();
    const driver = new PublishDriver({
      store,
      api,
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      visible: () => true,
      broadcast: () => undefined,
      acknowledge: (op) =>
        acked.push(...op.translations!.map(({ row }) => `${'hash' in row && row.hash}`)),
      forbidden,
    });
    return { store, api, driver, acked, forbidden };
  }

  const ops = () => usePublishState.getState().ops;

  const sent = (api: ReturnType<typeof tab>['api']) =>
    api.postTranslations.mock.calls.map(([body]) =>
      body.rows.map((entry) => entry.kind === 'tooltip' && entry.hash),
    );

  const refuse = (...hashes: number[]): PublishAnswer => ({
    status: 'rejected',
    rows: hashes.map((hash) => ({ key: `${hash}:de`, error: 'Review it again.' })),
  });

  const view = (list: PublishOp[]) => {
    const { op, checking, liveCount } = groupPublishes(list)[0]!;
    return describeOp(op, undefined, Date.now(), () => 'now', checking, liveCount);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the same contract as core', () => {
    expect(translationContract).toBe(translationPublishContract);
  });

  it('sends automatic parts of the size the Worker takes, as one publish', async () => {
    const { driver, api, acked } = tab();
    await driver.start('1', ['de']);
    await driver.createTranslations(items(11, 12, 13, 14, 15), 2);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent(api)).toEqual([[11, 12], [13, 14], [15]]);
    for (const [body] of api.postTranslations.mock.calls)
      expect(translationPublishBodySchema.safeParse(body).success).toBe(true);
    expect(groupPublishes(ops())).toHaveLength(1);
    expect(view(ops()).lead).toBe('0 of 5 translations live.');
    api.translationStatus.mockResolvedValue({ status: 'done' });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0));
    expect(api.status).not.toHaveBeenCalled();
    expect(acked.sort()).toEqual(['11', '12', '13', '14', '15']);
    expect(view(ops())).toMatchObject({ chip: 'Published', lead: '5 German translations' });
  });

  it('sends the rest of a refused part again without its refused rows, until it lands', async () => {
    const { driver, api, acked } = tab();
    api.postTranslations
      .mockResolvedValueOnce(refuse(2))
      .mockRejectedValueOnce(
        new PublishHttpError(409, 'Review it again.', true, undefined, refuse(3).rows),
      )
      .mockResolvedValue({ status: 'done' });
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1, 2, 3), 12);
    await vi.advanceTimersByTimeAsync(0);
    // The rows that go out again stay held meanwhile, and nothing reads as finished.
    expect([...activeTranslations(ops())]).toEqual(['1:de', '3:de']);
    expect(view(ops())).toMatchObject({ chip: 'Checking…', finished: false });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent(api)).toEqual([[1, 2, 3], [1, 3], [1]]);
    expect(acked).toEqual(['1']);
    expect(activeTranslations(ops()).size).toBe(0);
    expect(view(ops())).toMatchObject({
      chip: 'Partly live',
      lead: expect.stringContaining('3 German translations'),
      detail: 'Not published: Tooltip 2 (Review it again); Tooltip 3 (Review it again).',
    });
  });

  it('reads a polled refusal from its own status, and says so when nothing went live', async () => {
    const { driver, api } = tab();
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1), 12);
    await vi.advanceTimersByTimeAsync(0);
    api.translationStatus.mockResolvedValue(refuse(1));
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0));
    expect(view(ops())).toMatchObject({
      chip: 'Refused',
      detail: 'Not published: Tooltip 1 (Review it again).',
      finished: true,
    });
    expect(sent(api)).toEqual([[1]]);
  });

  it('two tabs and a reload send the rest once', async () => {
    const first = tab();
    first.api.postTranslations.mockResolvedValueOnce(refuse(2));
    await first.driver.start('1', ['de']);
    await first.driver.createTranslations(items(1, 2), 12);
    await vi.advanceTimersByTimeAsync(0);
    first.driver.stop();
    const second = tab(first.store);
    const third = tab(first.store);
    await Promise.all([second.driver.start('1', ['de']), third.driver.start('1', ['de'])]);
    await vi.advanceTimersByTimeAsync(1_000);
    const resends = [...first.store.records.values()].filter(({ resends }) => resends);
    expect(resends).toHaveLength(1);
    const bodies = [...sent(second.api), ...sent(third.api)];
    expect(bodies.every((hashes) => hashes.join() === '1')).toBe(true);
  });

  it('keeps a language the account lost out of every later request', async () => {
    const { driver, api, forbidden } = tab();
    api.postTranslations.mockRejectedValue(
      new PublishHttpError(403, 'Publish only translations in your assigned languages', true),
    );
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1, 2, 3), 2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.postTranslations).toHaveBeenCalledTimes(1);
    // The account's assignments are read again at once.
    expect(forbidden).toHaveBeenCalledTimes(1);
    expect(view(ops())).toMatchObject({
      tone: 'bad',
      detail: expect.stringContaining('not yours to publish'),
    });
  });

  it('refuses rows that another publish of this account already holds', async () => {
    const { driver } = tab();
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1), 12);
    await expect(driver.createTranslations(items(1, 2), 12)).rejects.toThrow(
      'already being published',
    );
  });

  it('a translator’s tab never resumes a whole publish of the same account', async () => {
    const { driver, store, api } = tab();
    await driver.start('1');
    await driver.create([{ hash: 10, digest: digest('a'), previous: undefined }]);
    const before = api.post.mock.calls.length;
    await driver.start('1', ['de']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ops()).toEqual([]);
    expect(api.post).toHaveBeenCalledTimes(before);
    expect(api.kick).not.toHaveBeenCalled();
    expect(store.records.size).toBe(1);
  });

  it('an editor’s tab never resumes translations of the same account', async () => {
    const { driver, api } = tab();
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1), 12);
    await vi.advanceTimersByTimeAsync(0);
    const before = api.postTranslations.mock.calls.length;
    await driver.start('1');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ops()).toEqual([]);
    expect(api.postTranslations).toHaveBeenCalledTimes(before);
    expect(api.translationStatus).not.toHaveBeenCalled();
  });

  it('parks a stored part once the account loses one of its languages', async () => {
    const { driver, api, store } = tab();
    const both = [...items(1), { row: row(2, 'fr'), name: 'Tooltip 2' }];
    // Never acknowledged: only the Worker can say it did not arrive, and nothing is sent again.
    api.postTranslations.mockRejectedValue(new PublishHttpError(0, 'Offline'));
    await driver.start('1', ['de', 'fr']);
    await driver.createTranslations(both, 12);
    await vi.advanceTimersByTimeAsync(0);
    const posts = api.postTranslations.mock.calls.length;
    api.translationStatus.mockResolvedValue({ status: 'unknown' });
    await driver.start('1', ['de']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.postTranslations).toHaveBeenCalledTimes(posts);
    expect(view(ops())).toMatchObject({
      tone: 'bad',
      detail: expect.stringContaining('One of its languages is no longer yours'),
    });
    expect(activeTranslations(ops()).size).toBe(0);
    // An accepted one is still followed to its result, but never kicked.
    store.records.clear();
    await driver.start('1', ['de', 'fr']);
    api.postTranslations.mockResolvedValue({ status: 'pending' });
    api.translationStatus.mockResolvedValue({ status: 'pending' });
    await driver.createTranslations(both, 12);
    await vi.advanceTimersByTimeAsync(0);
    const accepted = api.postTranslations.mock.calls.length;
    await driver.start('1', ['de']);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await driver.kickWaiting(ops()[0]!.opId);
    expect(api.kick).not.toHaveBeenCalled();
    api.translationStatus.mockResolvedValue({
      status: 'rejected',
      rows: [{ key: '2:fr', error: 'Not yours.' }],
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(api.postTranslations).toHaveBeenCalledTimes(accepted);
    expect(view(ops())).toMatchObject({
      chip: 'Refused',
      detail: 'Not published: Tooltip 2 (Not yours). 1 more not sent; publish them again.',
    });
  });

  it('never kicks an operation whose account or languages changed while its claim was stored', async () => {
    const { driver, api, store, forbidden } = tab();
    await driver.start('1', ['de', 'fr']);
    await driver.createTranslations([{ row: row(2, 'fr'), name: 'Tooltip 2' }], 12);
    await vi.advanceTimersByTimeAsync(0);
    const { opId } = ops()[0]!;
    const update = store.update.bind(store);
    let release = () => {};
    store.update = async (...args) => {
      const result = await update(...args);
      await new Promise<void>((done) => (release = done));
      return result;
    };
    const retry = driver.kickWaiting(opId);
    await vi.advanceTimersByTimeAsync(0);
    const held = release;
    store.update = update;
    await driver.start('1', ['de']);
    held();
    await retry;
    expect(api.kick).not.toHaveBeenCalled();
    await driver.kickWaiting(opId);
    expect(api.kick).not.toHaveBeenCalled();
    // A refused kick reads the account's assignments again.
    await driver.start('1', ['de', 'fr']);
    await vi.advanceTimersByTimeAsync(publishTiming.manualKickGapMs);
    api.kick.mockRejectedValue(new PublishHttpError(403, 'Permission denied', true));
    await driver.kickWaiting(opId);
    expect(api.kick).toHaveBeenCalledTimes(1);
    expect(forbidden).toHaveBeenCalledTimes(1);
  });

  it('never writes a claim on another account’s operation', async () => {
    const { driver, store } = tab();
    await driver.start('1', ['de']);
    await driver.createTranslations(items(1), 12);
    await vi.advanceTimersByTimeAsync(0);
    const { opId } = ops()[0]!;
    const update = store.update.bind(store);
    let release = () => {};
    store.update = async (...args) => {
      await new Promise<void>((done) => (release = done));
      return update(...args);
    };
    const retry = driver.kickWaiting(opId);
    await vi.advanceTimersByTimeAsync(0);
    const held = release;
    store.update = update;
    // Another account with the very same languages.
    await driver.start('2', ['de']);
    held();
    await retry;
    expect(store.records.get(opId)?.kickedAt).toBeUndefined();
  });

  it('releases the rest of a refused part once it is too late to send it by itself', async () => {
    const first = tab();
    first.api.postTranslations.mockResolvedValueOnce(refuse(2));
    await first.driver.start('1', ['de']);
    await first.driver.createTranslations(items(1, 2), 12);
    await vi.advanceTimersByTimeAsync(0);
    first.driver.stop();
    vi.setSystemTime(Date.now() + publishTiming.ackWindowMs + 1_000);
    const later = tab(first.store);
    await later.driver.start('1', ['de']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(later.api.postTranslations).not.toHaveBeenCalled();
    expect(activeTranslations(ops()).size).toBe(0);
    expect(view(ops())).toMatchObject({
      chip: 'Refused',
      finished: true,
      detail: 'Not published: Tooltip 2 (Review it again). 1 more not sent; publish them again.',
    });
  });

  it('publishes rows of one language that change the same tooltip one after the other', () => {
    const lane = (hash: number, lang: 'de' | 'fr', affectedHashes: number[]) =>
      ({
        name: `${hash}:${lang}`,
        lane: { hash, lang, row: { status: 'ready', affectedHashes } },
      }) as unknown as LaneEntry;
    const reader = lane(10, 'de', []);
    const source = lane(20, 'de', [10, 30]);
    const other = lane(30, 'fr', []);
    const { sending, held } = independentLanes([reader, source, other]);
    expect(sending).toEqual([reader, other]);
    expect(held.get(source)).toBe(reader);
  });

  it('reads only a bundle of this contract, and never mixes up languages', () => {
    const ready = {
      ...row(10),
      status: 'ready',
      removed: false,
      englishFallback: false,
      affectedHashes: [],
    };
    const parse = (translationPublish: unknown) =>
      bundleSchema.parse({
        sourceCommit: 'a',
        generatedAt: '2026-01-01T00:00:00Z',
        tooltips: {},
        pushed: {},
        permissions: { users: {} },
        translationPublish,
      }).translationPublish;
    const value = {
      version: translationPublishContract,
      liveCommit: 'a',
      lanes: { de: [ready] },
      only: { tooltips: [10], globals: [] },
    };
    expect(parse(value)?.lanes.de).toHaveLength(1);
    expect(parse({ ...value, only: 'broken' })).toMatchObject({ only: undefined });
    expect(parse({ ...value, version: 'translation-publish-v2' })).toBeUndefined();
    expect(parse({ ...value, lanes: { fr: [ready] } })).toBeUndefined();
    expect(parse({ ...value, lanes: { en: [{ ...ready, lang: 'en' }] } })).toBeUndefined();
    expect(parse({ ...value, lanes: { de: [{ ...ready, before: 'x' }] } })).toBeUndefined();
  });
});

describe('publishWhole', () => {
  const digest = (n: number) => String(n).repeat(64).slice(0, 64);

  const inputs = Array.from({ length: 148 }, (_, i) => ({
    hash: 1000 + i,
    digest: digest((i % 9) + 1),
    previous: undefined,
    name: `Row ${1000 + i}`,
  }));

  const when = (ms: number) => new Date(ms).toISOString();

  function make(store = createMemoryOpStore(), wholeSelection = true) {
    const api = {
      post: vi.fn<PublishApi['post']>(async () => ({ status: 'pending' })),
      postTranslations: vi.fn<PublishApi['postTranslations']>(async () => ({ status: 'pending' })),
      translationStatus: vi.fn<PublishApi['translationStatus']>(async () => ({
        status: 'pending',
      })),
      status: vi.fn<PublishApi['status']>(
        async () => 'pending' as RemoteStatus | 'unknown' | 'stalled',
      ),
      kick: vi.fn<PublishApi['kick']>(async () => undefined),
      ack: vi.fn<NonNullable<PublishApi['ack']>>(async () => undefined),
    };
    const acknowledged: PublishOp[] = [];
    const deps: DriverDeps = {
      store,
      api,
      now: () => Date.now(),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      visible: () => true,
      broadcast: () => undefined,
      acknowledge: (op) => acknowledged.push(op),
      wholeSelection,
    };
    return { driver: new PublishDriver(deps), api, store, acknowledged };
  }

  const settle = () => vi.advanceTimersByTimeAsync(0);

  const ops = () => usePublishState.getState().ops;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends 148 rows as one stored whole request and reads "Publishing, safe to close" at 202', async () => {
    const { driver, api, store } = make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    expect(api.post).toHaveBeenCalledTimes(1);
    const body = api.post.mock.calls[0]![0];
    expect(body).toMatchObject({ opId: created.opId, selection: 'whole' });
    expect(body.hashes).toHaveLength(148);
    expect(store.records.get(created.opId)).toMatchObject({ whole: true, status: 'pending' });
    expect(ops()).toHaveLength(1);
    const view = describeOp(ops()[0]!, undefined, Date.now(), when);
    expect([view.chip, view.detail]).toEqual(['Publishing', 'Publishing, safe to close.']);
    // Still queued after the waiting threshold.
    const later = describeOp(ops()[0]!, undefined, Date.now() + publishTiming.waitingMs, when);
    expect(later.detail).toMatch(/^Publish is still queued/);
  });

  it('stores a stalled report, shows it as failed with Retry, and settles normally once drained', async () => {
    const { driver, api, store } = make();
    await driver.start('1');
    const created = await driver.create(inputs.slice(0, 3));
    await settle();
    api.status.mockResolvedValue('stalled');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    expect(store.records.get(created.opId)).toMatchObject({ status: 'pending', stalled: true });
    const shown = groupPublishes(ops())[0]!;
    expect(describeOp(shown.op, undefined, Date.now(), when)).toMatchObject({
      chip: 'Failed',
      waiting: true,
    });
    await driver.kickWaiting(created.opId);
    expect(api.kick).toHaveBeenCalledWith(created.opId);
    // At once, before the next poll: the clicked row leaves Failed for its normal pending words
    // (a fresh request here, so "Publishing"; an old one reads "Waiting").
    expect(describeOp(groupPublishes(ops())[0]!.op, undefined, Date.now(), when).chip).toBe(
      'Publishing',
    );
    // A later run drains it: no longer stalled, and the outcome is the real one.
    api.status.mockResolvedValue('pending');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(60_000) + 1);
    expect(store.records.get(created.opId)?.stalled).toBeUndefined();
    api.status.mockResolvedValue('done');
    api.post.mockResolvedValue({ status: 'done' });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(120_000) + 1);
    expect(describeOp(ops()[0]!, undefined, Date.now(), when).chip).toBe('Published');
  });

  it('says it is checking after a lost reply, and resends the same id and body', async () => {
    const { driver, api } = make();
    await driver.start('1');
    api.post.mockRejectedValueOnce(new PublishHttpError(0, 'Network error'));
    const created = await driver.create(inputs.slice(0, 3));
    await settle();
    expect(usePublishState.getState().notes[created.opId]).toBe(
      'Checking whether the publish was received.',
    );
    expect(describeOp(ops()[0]!, undefined, Date.now(), when).detail).toBe(
      'Sending publish request…',
    );
    await vi.advanceTimersByTimeAsync(publishTiming.sendBackoffMs(0) + 1);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post.mock.calls[1]![0]).toEqual(api.post.mock.calls[0]![0]);
    expect(ops()[0]!.status).toBe('pending');
  });

  it('names the held rows, acknowledges only the rest, frees the held rows, and acks on dismiss', async () => {
    const { driver, api, acknowledged } = make();
    await driver.start('1');
    const created = await driver.create(inputs.slice(0, 3));
    await settle();
    api.status.mockResolvedValue('done');
    api.post.mockResolvedValue({
      status: 'done',
      held: [{ hash: 1001, reason: 'Saved text changed after review.' }],
    });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    const finished = ops()[0]!;
    expect(finished).toMatchObject({
      status: 'done',
      held: [{ hash: 1001, name: 'Row 1001', reason: 'Saved text changed after review.' }],
    });
    expect(acknowledged.map(({ opId }) => opId)).toEqual([created.opId]);
    expect(activeHashes(ops()).size).toBe(0);
    const view = describeOp(finished, undefined, Date.now(), when);
    expect(view.chip).toBe('Partly live');
    expect(view.detail).toBe(
      'Not published: Row 1001 (Saved text changed after review). The rest is live.',
    );
    await driver.dismiss(created.opId);
    expect(api.ack).toHaveBeenCalledWith(created.opId);
  });

  it('reports a publisher without one-request publishes and sends nothing else', async () => {
    const { driver, api } = make();
    await driver.start('1');
    api.post.mockRejectedValueOnce(
      new PublishHttpError(
        409,
        'Update the installed publisher before publishing in one request.',
        true,
        'whole-selection-unavailable',
      ),
    );
    await driver.create(inputs.slice(0, 2));
    await settle();
    expect(ops()[0]).toMatchObject({
      status: 'failed',
      error: 'Update the installed publisher before publishing in one request.',
    });
    expect(describeOp(ops()[0]!, undefined, Date.now(), when).detail).toBe(
      'Update the installed publisher before publishing in one request.',
    );
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('still resumes a stored grouped publish from the previous client', async () => {
    const store = createMemoryOpStore();
    const old = make(store, false);
    await old.driver.start('1');
    await old.driver.create(
      Array.from({ length: 60 }, (_, i) => ({
        hash: 2000 + i,
        digest: digest(1),
        previous: undefined,
      })),
    );
    await settle();
    old.driver.stop();
    const grouped = [...store.records.values()];
    expect(grouped).toHaveLength(2);
    expect(grouped.every((op) => op.groupId && !op.whole)).toBe(true);
    const next = make(store);
    next.api.status.mockResolvedValue('done');
    await next.driver.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    expect([...store.records.values()].map(({ status }) => status)).toEqual(['done', 'done']);
    expect(next.api.post).not.toHaveBeenCalled();
  });

  it('words the shell notice for one or several publishes that need attention', () => {
    const entry = {
      opId: '01MBZ000000000000000000001',
      createdAt: '2026-11-26T12:00:00.000Z',
      rows: 148,
      globals: 0,
      status: 'done' as const,
      held: 2,
    };
    expect(needsAttention(entry)).toBe(true);
    expect(needsAttention({ ...entry, held: 0 })).toBe(false);
    expect(needsAttention({ ...entry, held: 0, status: 'pending' })).toBe(false);
    expect(attentionText([entry])).toBe(
      'Publish needs attention: 2 of 148 changes were held back. The rest is live.',
    );
    expect(attentionText([{ ...entry, held: 0, status: 'rejected' }])).toBe(
      'Publish needs attention: nothing from a publish of 148 changes went live.',
    );
    expect(attentionText([entry, entry])).toBe(
      'Publish needs attention: 2 publishes did not fully go live.',
    );
  });

  it('keeps checking a whole request after a day and finishes it from its receipt', async () => {
    const { driver, api } = make();
    await driver.start('1');
    await driver.create(inputs.slice(0, 2));
    await settle();
    expect(ops()[0]!.status).toBe('pending');
    await vi.advanceTimersByTimeAsync(publishTiming.pollGiveUpMs + 1);
    api.status.mockResolvedValue('done');
    api.post.mockResolvedValue({ status: 'done' });
    await vi.advanceTimersByTimeAsync(publishTiming.slowPollMs + 1);
    expect(ops()[0]!.status).toBe('done');
  });

  it('ends the result read on a definitive refusal and refreshes the role on 403', async () => {
    const { driver, api } = make();
    const forbidden = vi.fn();
    (driver as unknown as { deps: DriverDeps }).deps.forbidden = forbidden;
    await driver.start('1');
    await driver.create(inputs.slice(0, 2));
    await settle();
    api.status.mockResolvedValue('rejected');
    api.post.mockRejectedValue(new PublishHttpError(403, 'Permission denied', true));
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    const finished = ops()[0]!;
    expect(finished).toMatchObject({ status: 'rejected', receiptChecked: true });
    expect(forbidden).toHaveBeenCalled();
    const posts = api.post.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(api.post.mock.calls.length).toBe(posts);
    expect(describeOp(finished, undefined, Date.now(), when).chip).toBe('Attention');
  });

  it('never reads an unreadable held list as all live', async () => {
    const { driver, api, acknowledged } = make();
    await driver.start('1');
    await driver.create(inputs.slice(0, 2));
    await settle();
    api.status.mockResolvedValue('done');
    api.post.mockResolvedValue({
      status: 'failed',
      refusal: 'The publish finished, but which tooltips it held could not be read.',
    });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    expect(ops()[0]).toMatchObject({
      status: 'failed',
      error: 'The publish finished, but which tooltips it held could not be read.',
    });
    expect(acknowledged).toEqual([]);
  });

  it('keeps a whole request that needs attention past the retention day until dismissed', async () => {
    const { driver, api, store } = make();
    await driver.start('1');
    const created = await driver.create(inputs.slice(0, 2));
    await settle();
    api.status.mockResolvedValue('done');
    api.post.mockResolvedValue({ status: 'done', held: [{ hash: 1000, reason: 'Changed.' }] });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 1);
    await vi.advanceTimersByTimeAsync(publishTiming.retainMs + 60_000);
    await driver.refresh();
    expect(store.records.has(created.opId)).toBe(true);
    expect(ops().map(({ opId }) => opId)).toEqual([created.opId]);
  });
});

describe('queueModel', () => {
  const entry = (
    hash: number,
    categoryId: string,
    { markerOnly = false, unpublishable }: { markerOnly?: boolean; unpublishable?: string } = {},
  ): PendingTooltip => ({
    tooltip: { hash, text: {}, associated: [] },
    name: `Name ${hash}`,
    category: `Label ${categoryId}`,
    categoryId,
    categoryOrder: 0,
    markerOnly,
    isNew: false,
    ...(unpublishable ? { unpublishable } : {}),
  });

  // Entries arrive sorted by category; marker-only rows can sit in any category.
  const entries = [
    entry(1, 'a'),
    entry(2, 'a', { unpublishable: 'No generator entry' }),
    entry(3, 'a', { markerOnly: true }),
    entry(4, 'b'),
    entry(5, 'b', { markerOnly: true }),
  ];

  describe('queueView', () => {
    it('groups changes by category; leftovers stay out until shown, then form one collapsed group', () => {
      const hidden = queueView(entries, '', '', new Set(), 'hidden');
      expect(
        hidden.items.map((item) =>
          item.kind === 'group' ? `[${item.id}]` : item.entry.tooltip.hash,
        ),
      ).toEqual(['[a]', 1, 2, '[b]', 4]);
      expect(hidden).toMatchObject({ contentCount: 3, markerCount: 0 });
      const view = queueView(entries, '', '', new Set(), 'collapsed');
      expect(
        view.items.map((item) =>
          item.kind === 'group' ? `[${item.id}]` : item.entry.tooltip.hash,
        ),
      ).toEqual(['[a]', 1, 2, '[b]', 4, `[${markerGroup}]`]);
      const [a, , , b, , marker] = view.items as QueueGroup[];
      expect(a).toMatchObject({ label: 'Label a', count: 2, publishable: [1] });
      expect(b).toMatchObject({ count: 1, publishable: [4] });
      // The leftovers group never offers a bulk select.
      expect(marker).toMatchObject({
        label: 'Migration leftovers',
        count: 2,
        publishable: [],
        collapsed: true,
      });
      expect(view.ordered.map(({ tooltip }) => tooltip.hash)).toEqual([1, 2, 4, 3, 5]);
      expect([...view.shown]).toEqual([1, 2, 4]);
      expect(view).toMatchObject({ contentCount: 3, markerCount: 2 });
    });

    it('opens the leftovers, collapses a category, filters by find and kind, and caches per state', () => {
      const open = queueView(entries, '', '', new Set(['a']), 'open');
      expect(
        open.items.map((item) =>
          item.kind === 'group' ? `[${item.id}]` : item.entry.tooltip.hash,
        ),
      ).toEqual(['[a]', '[b]', 4, `[${markerGroup}]`, 3, 5]);
      expect(queueView(entries, '', '', new Set(['a']), 'open')).toBe(open);
      const filtered = queueView(entries, 'name 4', '', new Set(), 'hidden');
      expect(filtered.ordered.map(({ tooltip }) => tooltip.hash)).toEqual([4]);
      // Find matches the category too.
      expect(
        queueView(entries, 'label b', '', new Set(), 'hidden').ordered.map(
          ({ tooltip }) => tooltip.hash,
        ),
      ).toEqual([4]);
      // A kind filter shows rows of that word only, never leftovers.
      const word = (kind: Kind) => ({ kind, associations: false });
      const kinds = new Map<number, RowWord>([
        [1, word('New')],
        [2, word('On hold')],
        [4, word('Text changed')],
        [3, word('Leftover')],
        [5, word('Leftover')],
      ]);
      const news = queueView(entries, '', 'New', new Set(), 'open', kinds);
      expect(news.ordered.map(({ tooltip }) => tooltip.hash)).toEqual([1]);
      expect(news.markerCount).toBe(0);
      // New words are a new view (the cache is per words map).
      const later = new Map(kinds).set(4, word('New'));
      expect(
        queueView(entries, '', 'New', new Set(), 'open', later).ordered.map(
          ({ tooltip }) => tooltip.hash,
        ),
      ).toEqual([1, 4]);
    });

    it('steps over rows of collapsed groups, and from a hidden current row', () => {
      const view = queueView(entries, '', '', new Set(['a']), 'collapsed');
      // ordered: 1, 2, 4 | 3, 5 (leftovers collapsed); only 4 is shown.
      expect(stepRow(view, 0, 1)).toBe(2);
      expect(stepRow(view, 2, 1)).toBe(2);
      expect(stepRow(view, 2, -1)).toBe(2);
      const open = queueView(entries, '', '', new Set(), 'open');
      expect(stepRow(open, 2, 1)).toBe(3);
      expect(stepRow(open, 4, 1)).toBe(4);
      expect(stepRow(open, 0, 10)).toBe(4);
    });
  });
});

describe('publishDriver', () => {
  const digest = (n: number) => String(n).repeat(64).slice(0, 64);

  const inputs = [
    { hash: 20, digest: digest(2), previous: undefined },
    { hash: 10, digest: digest(1), previous: 'old' },
  ];

  interface Harness {
    store: ReturnType<typeof createMemoryOpStore>;
    api: {
      post: ReturnType<typeof vi.fn<PublishApi['post']>>;
      postTranslations: ReturnType<typeof vi.fn<PublishApi['postTranslations']>>;
      translationStatus: ReturnType<typeof vi.fn<PublishApi['translationStatus']>>;
      status: ReturnType<typeof vi.fn<PublishApi['status']>>;
      kick: ReturnType<typeof vi.fn<PublishApi['kick']>>;
    };
    log: string[];
    acked: string[];
    visible: boolean;
    make(userId?: string): PublishDriver;
  }

  function harness(store = createMemoryOpStore()): Harness {
    const log: string[] = [];
    const api: Harness['api'] = {
      post: vi.fn(async () => ({ status: 'pending' as const })),
      postTranslations: vi.fn<PublishApi['postTranslations']>(async () => ({ status: 'pending' })),
      translationStatus: vi.fn<PublishApi['translationStatus']>(async () => ({
        status: 'pending',
      })),
      status: vi.fn(async () => 'pending' as RemoteStatus | 'unknown'),
      kick: vi.fn(async () => undefined),
    };
    const h: Harness = {
      store,
      api,
      log,
      acked: [],
      visible: true,
      make() {
        const tracked: OpStore = {
          ...store,
          list: (userId) => store.list(userId),
          addMany: async (ops, busy) => {
            log.push('store.add');
            return store.addMany(ops, busy);
          },
        };
        const deps: DriverDeps = {
          store: tracked,
          api,
          now: () => Date.now(),
          setTimer: (run, ms) => setTimeout(run, ms),
          clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
          visible: () => h.visible,
          broadcast: () => undefined,
          acknowledge: (op) => h.acked.push(op.opId),
        };
        api.post.mockImplementation(async (body) => {
          log.push(`post ${body.opId}`);
          return { status: 'pending' as const };
        });
        return new PublishDriver(deps);
      },
    };
    return h;
  }

  const settle = () => vi.advanceTimersByTimeAsync(0);

  const ops = () => usePublishState.getState().ops;

  const op = () => ops()[0]!;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-03T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores the operation before the first request and sends hashes with the reviewed digests', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    expect(h.log[0]).toBe('store.add');
    expect(h.log[1]).toBe(`post ${created.opId}`);
    expect(h.api.post).toHaveBeenCalledWith({
      opId: created.opId,
      hashes: [10, 20],
      expected: { 10: digest(1), 20: digest(2) },
    });
    expect(op().status).toBe('pending');
    expect(h.store.records.get(created.opId)?.previous).toEqual({ 10: 'old', 20: null });
  });

  it('a lost 202 resends the same opId and body, never a new one', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const lost = h.api.post;
    let calls = 0;
    lost.mockImplementation(async () => {
      calls++;
      if (calls < 3) throw new PublishHttpError(0, 'Failed to fetch');
      return { status: 'pending' as const };
    });
    const created = await driver.create(inputs);
    await settle();
    expect(op().status).toBe('created');
    expect(usePublishState.getState().notes[created.opId]).toMatch(/Offline/);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
    expect(new Set(lost.mock.calls.map(([body]) => body.opId))).toEqual(new Set([created.opId]));
    expect(new Set(lost.mock.calls.map(([body]) => JSON.stringify(body))).size).toBe(1);
    expect(op().status).toBe('pending');
  });

  it('retries up to 500 proofs and stops with the refused hashes and reason once no progress is possible', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const reviewed = Array.from({ length: 550 }, (_, hash) => ({
      hash: hash + 1000,
      digest: digest(1),
      previous: undefined,
    }));
    const reason = 'Missing named export';
    let resolved = false;
    h.api.status.mockImplementation(async () => (resolved ? 'rejected' : 'pending'));
    h.api.post.mockImplementation(async (body) =>
      resolved && ops().some((op) => op.opId === body.opId && op.acceptedAt !== undefined)
        ? { status: 'rejected', refusal: reason }
        : { status: 'pending' },
    );
    const first = await driver.create(reviewed);
    await settle();
    expect(h.api.post).toHaveBeenCalledTimes(11);
    resolved = true;
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(ops().map(({ round, consumers }) => [round, consumers])).toEqual([
      [1, 500],
      [1, 50],
    ]);
    expect(ops().every(({ groupId }) => groupId === first.groupId)).toBe(true);
    expect(groupPublishes(ops())[0]?.op.status).toBe('pending');
    expect(h.api.post).toHaveBeenCalledTimes(24); // 11 sends, 11 receipt reads, and 2 new sends.
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    const failed = groupPublishes(ops())[0]?.op;
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain(`1009 and 490 more: ${reason}`);
    expect(failed?.error).toContain(`1509 and 40 more: ${reason}`);
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(h.api.post).toHaveBeenCalledTimes(26);
    driver.stop();
  });

  it.each([false, true])(
    'resumes after reload and preserves successful parts (older tab rejected: %s)',
    async (oldTab) => {
      const h = harness();
      const first = h.make();
      await first.start('1');
      const reviewed = Array.from({ length: 101 }, (_, hash) => ({
        hash: hash + 1000,
        digest: digest(1),
        previous: undefined,
      }));
      const globals = [{ id: 'g_refill-0001', expected: digest(3), name: 'G_refill' }];
      const group = await first.create(reviewed, globals);
      await settle();
      const admitted = h.api.post.mock.calls.map(([body]) => body);
      expect(admitted.map(({ hashes }) => hashes.length)).toEqual([50, 50, 1]);
      // Globals go with the first part, by id and digest only.
      expect(admitted.map((sent) => sent.globals)).toEqual([
        [{ id: 'g_refill-0001', expected: digest(3) }],
        undefined,
        undefined,
      ]);
      first.stop();
      const resumed = h.make();
      const refused = admitted.slice(1);
      if (oldTab)
        for (const { opId } of refused)
          await h.store.update(opId, (op) => ({ ...op, status: 'rejected' }));
      h.api.status.mockImplementation(async (id) =>
        refused.some(({ opId }) => opId === id) ? 'rejected' : 'done',
      );
      h.api.post.mockImplementation(async (body) =>
        refused.some(({ opId }) => opId === body.opId)
          ? { status: 'rejected', refusal: 'Missing import' }
          : body.globals
            ? { status: 'done', globals: { live: ['g_refill-0001'], refused: [] } }
            : { status: 'pending' },
      );
      vi.setSystemTime(Date.now() + 10_000);
      await resumed.start('1');
      // The first part's globals are read from its receipt; that is not a retry.
      const retried = h.api.post.mock.calls
        .slice(3)
        .map(([body]) => body)
        .filter(({ opId }) => opId !== admitted[0]!.opId);
      expect(retried.slice(0, 2)).toEqual(refused);
      expect(retried[2]?.hashes).toEqual(refused.flatMap(({ hashes }) => hashes));
      expect(retried[2]?.expected).toEqual(
        Object.assign({}, ...refused.map(({ expected }) => expected)),
      );
      expect(ops().map(({ groupId, status }) => [groupId, status])).toEqual([
        [group.groupId, 'done'],
        [group.groupId, 'pending'],
      ]);
      await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
      expect(groupPublishes(ops())[0]?.op.status).toBe('done');
      resumed.stop();
    },
  );

  it('publishes globals alone, keeps them across a reload and a refusal, and holds them meanwhile', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const globals = [{ id: 'g_refill-0001', expected: digest(3), name: 'G_refill' }];
    await first.create([], globals);
    await settle();
    const sent = h.api.post.mock.calls[0]![0];
    expect(sent).toEqual({
      opId: op().opId,
      hashes: [],
      expected: {},
      globals: [{ id: 'g_refill-0001', expected: digest(3) }],
    });
    expect(activeGlobals(ops())).toEqual(new Set(['g_refill-0001']));
    await expect(first.create([inputs[0]!], globals)).rejects.toThrow(publishingAlready);
    first.stop();
    const resumed = h.make();
    h.api.status.mockResolvedValue('unknown');
    vi.setSystemTime(Date.now() + 10_000);
    await resumed.start('1');
    expect(h.api.post.mock.calls.at(-1)![0]).toEqual(sent);
    expect(describeOp(op(), undefined, Date.now(), () => 'now').lead).toBe('G_refill');
    h.api.status.mockResolvedValue('rejected');
    h.api.post.mockResolvedValue({ status: 'rejected', refusal: 'Tooltip 10: no.' });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) * 3);
    expect(op()).toMatchObject({ status: 'rejected', error: 'G_refill: Tooltip 10: no.' });
    resumed.stop();
  });

  it('reads which globals a finished request left out, and says so', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const globals = ['a', 'b'].map((name) => ({
      id: `g_${name}0000000`,
      expected: digest(3),
      name,
    }));
    await driver.create([inputs[0]!], globals);
    await settle();
    h.api.status.mockResolvedValue('done');
    h.api.post.mockRejectedValueOnce(new PublishHttpError(503, 'busy'));
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    // Not known yet: nothing is called live, and it asks again.
    expect(op().status).toBe('pending');
    expect(h.acked).toEqual([]);
    h.api.post.mockResolvedValue({
      status: 'done',
      globals: { live: ['g_a0000000'], refused: [{ id: 'g_b0000000', error: 'Tooltip 10: no.' }] },
    });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) * 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(op()).toMatchObject({
      status: 'done',
      refusedGlobals: [{ id: 'g_b0000000', name: 'b', error: 'Tooltip 10: no.' }],
    });
    const view = describeOp(op(), undefined, Date.now(), () => 'now');
    expect(view).toMatchObject({
      chip: 'Partly live',
      detail: 'Not published: b (Tooltip 10: no).',
      finished: true,
    });
    driver.stop();
  });

  it.each([
    ['a lone global without a readable receipt', [], undefined],
    ['a refused receipt read', [inputs[0]!], 409],
    ['an outcome that skips a global', [inputs[0]!], 'other'],
  ] as const)('calls nothing live after %s', async (_name, tooltips, answer) => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create([...tooltips], [{ id: 'g_a0000000', expected: digest(3), name: 'a' }]);
    await settle();
    h.api.status.mockResolvedValue('done');
    if (answer === 409) h.api.post.mockRejectedValue(new PublishHttpError(409, 'conflict', true));
    else
      h.api.post.mockResolvedValue({
        status: 'done',
        ...(answer ? { globals: { live: [answer], refused: [] } } : {}),
      });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(op()).toMatchObject({ status: 'failed' });
    expect(op().error).toContain('could not be read');
    expect(h.acked).toEqual([]);
    driver.stop();
  });

  it('counts and names only what is live when a later part of a group fails', () => {
    const part = (index: number, values: object) =>
      ({
        opId: `p${index}`,
        groupId: 'p0',
        groupSize: 2,
        groupIndex: index,
        groupHashCount: 2,
        consumers: 1,
        userId: '1',
        createdAt: 0,
        hashes: [10 + index],
        expected: {},
        previous: {},
        status: 'done',
        updatedAt: 0,
        ...values,
      }) as ReturnType<typeof ops>[number];
    const [group] = groupPublishes([
      part(0, {
        globals: [
          { id: 'a', expected: '', name: 'a' },
          { id: 'b', expected: '', name: 'b' },
        ],
        refusedGlobals: [{ id: 'b', name: 'b', error: 'Tooltip 10: no.' }],
      }),
      part(1, { status: 'failed', error: 'The run failed.' }),
    ]);
    expect(group!.op.error).toContain('2 of 4 changes confirmed live');
    expect(group!.op.error).toContain('Not published: b (Tooltip 10: no).');
  });

  it('shows a named changed row without resending its part after another part succeeds', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(
      Array.from({ length: 101 }, (_, index) => ({
        hash: index + 1000,
        digest: digest(1),
        previous: undefined,
      })),
    );
    await settle();
    const done = h.api.post.mock.calls[0]![0];
    const failed = h.api.post.mock.calls[1]![0];
    const changed = h.api.post.mock.calls[2]![0];
    const reason = 'Saved text changed after review for Demo Perk.';
    h.api.status.mockImplementation(async (id) =>
      id === done.opId ? 'done' : id === failed.opId ? 'failed' : 'rejected',
    );
    h.api.post.mockResolvedValue({ status: 'rejected', refusal: reason, regroupable: false });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(h.api.post.mock.calls.map(([body]) => body)).toEqual([done, failed, changed, changed]);
    expect(groupPublishes(ops())[0]?.op.error).toContain(reason);
    expect(ops().find((op) => op.opId === changed.opId)?.receiptChecked).toBe(true);
    expect(ops().find((op) => op.opId === done.opId)?.status).toBe('done');
    driver.stop();
  });

  it('records that a rejection without a regroupable reason was checked', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const created = await first.create(inputs);
    await settle();
    first.stop();
    await h.store.update(created.opId, (op) => ({ ...op, status: 'rejected' }));

    const resumed = h.make();
    h.api.post.mockResolvedValue({ status: 'rejected' });
    vi.setSystemTime(Date.now() + 10_000);
    await resumed.start('1');
    expect(op()).toMatchObject({ status: 'rejected', receiptChecked: true });
    expect(h.api.post.mock.calls[1]).toEqual(h.api.post.mock.calls[0]);
    await vi.advanceTimersByTimeAsync(2 * publishTiming.pollMs(0));
    expect(h.api.post).toHaveBeenCalledTimes(2);
    resumed.stop();
  });

  it('reads the named refusal for a pending request stored before round metadata', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const created = await first.create(inputs);
    await settle();
    first.stop();
    const stored = h.store.records.get(created.opId)!;
    delete stored.round;
    const resumed = h.make();
    const reason = 'Saved text changed after review for Demo Perk.';
    h.api.status.mockResolvedValue('rejected');
    h.api.post.mockResolvedValue({ status: 'rejected', refusal: reason, regroupable: false });
    vi.setSystemTime(Date.now() + 10_000);
    await resumed.start('1');
    expect(op()).toMatchObject({ status: 'rejected', error: reason, receiptChecked: true });
    resumed.stop();
  });

  it('holds the whole group while any older-tab receipt is unread, then shows no dead Retry', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const reviewed = Array.from({ length: 51 }, (_, hash) => ({
      hash: hash + 100,
      digest: digest(1),
      previous: undefined,
    }));
    await first.create(reviewed);
    await settle();
    const admitted = h.api.post.mock.calls.map(([body]) => body);
    expect(admitted.map(({ hashes }) => hashes.length)).toEqual([50, 1]);
    first.stop();
    for (const { opId } of admitted)
      await h.store.update(opId, (op) => ({ ...op, status: 'rejected' }));

    const resumed = h.make();
    // The first receipt reads; the second keeps failing for now.
    let unavailable = true;
    h.api.post.mockImplementation(async (body) => {
      if (body.opId === admitted[1]!.opId && unavailable) throw new PublishHttpError(0, 'offline');
      return admitted.some(({ opId }) => opId === body.opId)
        ? { status: 'rejected', refusal: 'Missing export' }
        : { status: 'pending' };
    });
    vi.setSystemTime(Date.now() + 10_000);
    await resumed.start('1');
    expect(ops().map(({ refusal }) => refusal)).toEqual(['Missing export', undefined]);
    expect(activeHashes(ops())).toEqual(new Set(reviewed.map(({ hash }) => hash)));

    // Aged: every part is terminal, so nothing is queued and Retry would do nothing.
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    const group = groupPublishes(ops())[0]!;
    const view = describeOp(group.op, undefined, Date.now(), String, group.checking);
    expect(view).toMatchObject({ chip: 'Checking…', waiting: false, finished: false });
    expect(activeHashes(ops()).size).toBe(51);
    expect(h.api.kick).not.toHaveBeenCalled();

    // Once the last receipt reads, exactly one combined request carries all 51 rows.
    unavailable = false;
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(Infinity) + 100);
    const sent = h.api.post.mock.calls
      .map(([body]) => body)
      .filter(({ opId }) => !admitted.some((original) => original.opId === opId));
    expect(sent.map(({ hashes }) => hashes.length)).toEqual([51]);
    expect(activeHashes(ops()).size).toBe(51);
    resumed.stop();
  });

  it('backs off receipt reads, and stops while signed out until the account signs in again', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const created = await first.create(inputs);
    await settle();
    first.stop();
    await h.store.update(created.opId, (op) => ({ ...op, status: 'rejected' }));
    const reads = () => h.api.post.mock.calls.length - 1;

    const resumed = h.make();
    h.api.post.mockRejectedValue(new PublishHttpError(503, 'unavailable'));
    await resumed.start('1');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Status-poll pacing (4 s, then 10 s, 30 s, and 60 s), not a read every 4 s (150).
    expect(reads()).toBeGreaterThan(10);
    expect(reads()).toBeLessThanOrEqual(51);

    h.api.post.mockRejectedValue(new PublishHttpError(401, 'expired'));
    await vi.advanceTimersByTimeAsync(60_000);
    const signedOut = reads();
    expect(usePublishState.getState().notes[created.opId]).toMatch(/Sign in again/);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reads()).toBe(signedOut);

    h.api.post.mockResolvedValue({ status: 'rejected' });
    await resumed.start('1');
    expect(reads()).toBe(signedOut + 1);
    expect(op()).toMatchObject({ status: 'rejected', receiptChecked: true });
    resumed.stop();
  });

  it('stores nothing for rows another publish already holds (a confirmation that outlived its list)', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const created = await first.create(inputs);
    await settle();
    first.stop();
    // An older tab left this part refused with its receipt unread: the group still holds its rows.
    await h.store.update(created.opId, (op) => ({ ...op, status: 'rejected' }));
    const driver = h.make();
    h.api.post.mockRejectedValue(new PublishHttpError(0, 'offline'));
    await driver.start('1');
    const posts = h.api.post.mock.calls.length;
    await expect(driver.create([inputs[0]!])).rejects.toThrow(publishingAlready);
    expect(await h.store.list('1')).toHaveLength(1);
    expect(h.api.post.mock.calls.slice(posts).every(([body]) => body.opId === created.opId)).toBe(
      true,
    );
    driver.stop();
  });

  it('stores a rejection seen by status polling as an unread receipt: no Retry, no kick', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await settle();
    h.api.status.mockResolvedValue('rejected');
    h.api.post.mockRejectedValue(new PublishHttpError(503, 'busy'));
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(op()).toMatchObject({ status: 'rejected' });
    expect(op().receiptChecked).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const group = groupPublishes(ops())[0]!;
    const view = describeOp(group.op, undefined, Date.now(), String, group.checking);
    expect(view).toMatchObject({ chip: 'Checking…', waiting: false });
    await driver.kickWaiting(op().opId);
    expect(h.api.kick).not.toHaveBeenCalled();
    // Reads back off like any receipt (first POST is the original send).
    expect(h.api.post.mock.calls.length - 1).toBeLessThanOrEqual(51);

    // A 401 pauses the reads; a definite 403 after signing in finishes the part with what is known.
    h.api.post.mockRejectedValue(new PublishHttpError(401, 'expired'));
    await vi.advanceTimersByTimeAsync(60_000);
    const paused = h.api.post.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.api.post.mock.calls.length).toBe(paused);
    h.api.post.mockRejectedValue(new PublishHttpError(403, 'Access revoked', true));
    await driver.start('1');
    expect(op()).toMatchObject({ status: 'rejected', receiptChecked: true });
    expect(op().error).toContain('Its reason could not be read (HTTP 403: Access revoked)');
    const finished = h.api.post.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.api.post.mock.calls.length).toBe(finished);
    expect(h.api.kick).not.toHaveBeenCalled();
    driver.stop();
  });

  it('retries 5xx and 429 with backoff, but gives up on a definite rejection', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValueOnce(new PublishHttpError(503, 'unresolved'));
    const created = await driver.create(inputs);
    await settle();
    expect(op().status).toBe('created');
    await vi.advanceTimersByTimeAsync(publishTiming.sendBackoffMs(0) + 100);
    expect(op().status).toBe('pending');
    // A 422-style rejection is final.
    h.api.post.mockRejectedValueOnce(new PublishHttpError(422, 'nope'));
    await driver.create([{ hash: 30, digest: digest(3), previous: undefined }]);
    await settle();
    expect(ops().find((o) => o.hashes[0] === 30)?.status).toBe('failed');
    expect(created.opId).not.toBe(ops()[1]!.opId);
  });

  it("PUBLISH-502: a Worker's own 502 shows its message, then fails once the Worker has no record", async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(502, 'GitHub batch read failed', true));
    h.api.status.mockResolvedValue('unknown');
    const created = await driver.create(inputs);
    await settle();
    expect(op().status).toBe('created');
    expect(usePublishState.getState().notes[created.opId]).toBe(
      'Worker error (HTTP 502: GitHub batch read failed); retrying.',
    );
    expect(h.api.status).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(
      publishTiming.sendBackoffMs(0) + publishTiming.sendBackoffMs(1) + 200,
    );
    expect(h.api.post).toHaveBeenCalledTimes(publishTiming.workerErrorAttempts);
    expect(h.api.status).toHaveBeenCalledWith(created.opId);
    expect(op().status).toBe('failed');
    expect(op().error).toMatch(/HTTP 502: GitHub batch read failed.*holds no request/);
    // Finished: no further resends.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(h.api.post).toHaveBeenCalledTimes(publishTiming.workerErrorAttempts);
  });

  it('PUBLISH-502: a Worker 502 after a landed create adopts the pending request instead of failing', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(502, 'GitHub batch read failed', true));
    h.api.status.mockResolvedValue('pending');
    await driver.create(inputs);
    await settle();
    await vi.advanceTimersByTimeAsync(
      publishTiming.sendBackoffMs(0) + publishTiming.sendBackoffMs(1) + 200,
    );
    expect(op().status).toBe('pending');
  });

  /** Drives one operation to its third Worker 502, with the status lookup held open. */
  async function heldThirdAttempt(h: Harness, driver: PublishDriver) {
    let answer!: (value: RemoteStatus | 'unknown') => void;
    let refuse!: (reason: unknown) => void;
    h.api.post.mockRejectedValue(new PublishHttpError(502, 'GitHub batch read failed', true));
    h.api.status.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
    );
    const created = await driver.create(inputs);
    await vi.advanceTimersByTimeAsync(
      publishTiming.sendBackoffMs(0) + publishTiming.sendBackoffMs(1) + 200,
    );
    expect(h.api.status).toHaveBeenCalledTimes(1);
    return {
      created,
      answer: (v: RemoteStatus | 'unknown') => answer(v),
      refuse: (r: unknown) => refuse(r),
    };
  }

  it('PUBLISH-502: a status reply from before a same-account restart never settles the resent publish', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const held = await heldThirdAttempt(h, driver);
    // A token refresh restarts the driver for the same account; its resend is accepted.
    h.api.post.mockReset();
    h.api.post.mockResolvedValue({ status: 'pending' as const });
    h.api.status.mockReset();
    h.api.status.mockResolvedValue('pending');
    await driver.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 100);
    expect(op().status).toBe('pending');
    held.answer('unknown');
    await settle();
    expect(op().status).toBe('pending');
    expect(h.store.records.get(held.created.opId)?.status).toBe('pending');
  });

  it('PUBLISH-502: a late "unknown" never fails a record another tab already stored as pending', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const held = await heldThirdAttempt(h, driver);
    // Another tab's resend of the same opId landed and stored `pending`.
    await h.store.update(held.created.opId, (op) => ({
      ...op,
      status: 'pending',
      acceptedAt: Date.now(),
    }));
    h.api.status.mockReset();
    h.api.status.mockResolvedValue('pending');
    held.answer('unknown');
    await settle();
    expect(h.store.records.get(held.created.opId)?.status).toBe('pending');
    expect(op().status).toBe('pending');
    expect(op().error).toBeUndefined();
  });

  it('PUBLISH-502: a status reply from before an account switch has no effect on either account', async () => {
    for (const outcome of ['unknown', 'done', 'pending', 'reject'] as const) {
      const h = harness();
      const driver = h.make();
      await driver.start('1');
      const held = await heldThirdAttempt(h, driver);
      await driver.start('2');
      if (outcome === 'reject') held.refuse(new PublishHttpError(502, 'late', true));
      else held.answer(outcome);
      await settle();
      expect(h.acked, outcome).toEqual([]);
      expect(usePublishState.getState().notes, outcome).toEqual({});
      expect(usePublishState.getState().ops, outcome).toEqual([]);
      expect(h.store.records.get(held.created.opId)?.status, outcome).toBe('created');
      driver.stop();
    }
  });

  it('PUBLISH-502: edge 5xx pages, Worker 503s, and an unreachable status check keep retrying', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    // An edge 502 page has no Worker message: still "busy", never failed by count.
    h.api.post.mockRejectedValue(new PublishHttpError(502, '<html>Bad gateway</html>'));
    const created = await driver.create(inputs);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(op().status).toBe('created');
    expect(usePublishState.getState().notes[created.opId]).toBe(
      'Worker busy (HTTP 502); retrying.',
    );
    expect(h.api.status).not.toHaveBeenCalled();
    // The Worker's 503 means "retry the same opId".
    h.api.post.mockRejectedValue(new PublishHttpError(503, 'Publish create unresolved', true));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(op().status).toBe('created');
    expect(h.api.status).not.toHaveBeenCalled();
    // A Worker 502 whose status check also fails cannot prove nothing was queued: keep retrying.
    h.api.post.mockRejectedValue(new PublishHttpError(502, 'GitHub batch read failed', true));
    h.api.status.mockRejectedValue(new PublishHttpError(502, 'GitHub batch read failed', true));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(h.api.status).toHaveBeenCalled();
    expect(op().status).toBe('created');
    expect(usePublishState.getState().notes[created.opId]).toMatch(/^Worker error \(HTTP 502/);
  });

  it('resumes a stored operation after a reload with the same opId and body', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(0, 'offline'));
    const created = await first.create(inputs);
    await settle();
    first.stop();
    // New "page load": a fresh driver over the same storage.
    h.api.post.mockReset();
    h.api.post.mockResolvedValue({ status: 'pending' as const });
    const second = h.make();
    await second.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 100);
    expect(h.api.post).toHaveBeenCalledTimes(1);
    expect(h.api.post.mock.calls[0]![0]).toEqual({
      opId: created.opId,
      hashes: [10, 20],
      expected: { 10: digest(1), 20: digest(2) },
    });
    expect(ops()).toHaveLength(1);
    expect(op().status).toBe('pending');
  });

  it("does not resume another account's operations", async () => {
    const h = harness();
    const a = h.make();
    await a.start('1');
    await a.create(inputs);
    await settle();
    a.stop();
    const b = h.make();
    await b.start('2');
    expect(ops()).toEqual([]);
    expect(h.api.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['done', true],
    ['unchanged', true],
    ['stale', false],
    ['rejected', false],
    ['failed', false],
  ] as const)('status %s from polling: acknowledged=%s', async (status, acknowledged) => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    h.api.status.mockResolvedValue(status);
    if (status === 'rejected')
      h.api.post.mockResolvedValueOnce({ status, refusal: 'Missing export' });
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(op().status).toBe(status);
    expect(h.acked).toEqual(acknowledged ? [created.opId] : []);
    // Terminal means no more polling or resends after reading a refused operation's receipt.
    const polls = h.api.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.api.status.mock.calls.length).toBe(polls);
    expect(h.api.post).toHaveBeenCalledTimes(status === 'rejected' ? 2 : 1);
    if (status === 'rejected') {
      expect(h.api.post.mock.calls[1]).toEqual(h.api.post.mock.calls[0]);
      expect(op().error).toBe('Tooltips 10, 20: Missing export');
    }
  });

  it('adopts an already-finished answer to the POST itself (duplicate or lost-202 retry)', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockResolvedValue({ status: 'stale' });
    await driver.create(inputs);
    await settle();
    expect(op().status).toBe('stale');
    expect(h.acked).toEqual([]);
  });

  it('a 400 asks for the status instead of making a new opId, then reports the clock', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(400, 'Publish opId outside creation window'));
    h.api.status.mockResolvedValue('unknown');
    const created = await driver.create(inputs);
    await settle();
    expect(h.api.status).toHaveBeenCalledWith(created.opId);
    expect(op().status).toBe('failed');
    expect(op().error).toMatch(/device clock/);
    expect(h.api.post).toHaveBeenCalledTimes(1);
    // But if the Worker does know it, that answer wins.
    h.api.status.mockResolvedValue('done');
    const second = await driver.create([{ hash: 5, digest: digest(5), previous: undefined }]);
    await settle();
    expect(ops().find((o) => o.opId === second.opId)?.status).toBe('done');
  });

  it('pauses on 401 and resumes after the account signs in again', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValueOnce(new PublishHttpError(401, 'expired'));
    await driver.create(inputs);
    await settle();
    expect(usePublishState.getState().notes[op().opId]).toMatch(/Sign in again/);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.api.post).toHaveBeenCalledTimes(1);
    await driver.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 100);
    expect(h.api.post).toHaveBeenCalledTimes(2);
    expect(op().status).toBe('pending');
  });

  it('a pending operation the Worker no longer knows is resent, not dropped', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await settle();
    h.api.status.mockResolvedValueOnce('unknown');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(h.api.post).toHaveBeenCalledTimes(2);
    expect(op().status).toBe('pending');
  });

  it('polls cheaply: bounded requests over ten minutes, none while the tab is hidden', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await settle();
    // 4 s polls for 2 min, 10 s until 3 min, then 30 s.
    const count = () => h.api.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(count()).toBe(29);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count()).toBe(35);
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    expect(count()).toBe(49);
    const before = h.api.status.mock.calls.length;
    h.visible = false;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(h.api.status.mock.calls.length).toBe(before);
  });

  it('shows a publish that lands after a minute within 4 seconds, and never asks twice at once', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await settle();
    const landed = Date.now() + 61_000;
    let open = 0;
    let most = 0;
    // Each answer takes longer than the gap between two requests.
    h.api.status.mockImplementation(async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      open--;
      return 'pending';
    });
    // Another tab's change, or coming back to this one, asks for a refresh at any moment.
    for (let second = 0; second < 40; second++) {
      void driver.refresh();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(h.api.status.mock.calls.length).toBeGreaterThan(3);
    expect(most).toBe(1);
    h.api.status.mockImplementation(async () => (Date.now() >= landed ? 'done' : 'pending'));
    await vi.advanceTimersByTimeAsync(landed - Date.now());
    expect(op().status).toBe('pending');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(op().status).toBe('done');
  });

  it('auto-kicks after five minutes, then waits at least ten more minutes across a reload', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs - 5_000);
    expect(h.api.kick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(h.api.kick).toHaveBeenCalledTimes(1);
    expect(h.api.kick).toHaveBeenCalledWith(created.opId);
    driver.stop();
    const again = h.make();
    await again.start('1');
    const kickedAt = h.store.records.get(created.opId)!.kickedAt!;
    await vi.advanceTimersByTimeAsync(kickedAt + publishTiming.autoKickGapMs - Date.now() - 1);
    expect(h.api.kick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(h.api.kick).toHaveBeenCalledTimes(2);
  });

  it('detects a completed part and shares the kick cooldown across four parts and a reload', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    await first.create(
      Array.from({ length: 151 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs + 30_000);
    const [head, middle] = ops();
    expect(h.api.post).toHaveBeenCalledTimes(4);
    expect(h.api.kick.mock.calls).toEqual([[head!.opId]]);
    first.stop();

    const reloaded = h.make();
    const finished = new Set([head!.opId]);
    h.api.status.mockImplementation(async (id) => (finished.has(id) ? 'done' : 'pending'));
    await reloaded.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickGapMs - 60_000);
    expect(ops()[0]?.status).toBe('done');
    expect(h.api.kick.mock.calls).toEqual([[head!.opId]]);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.api.kick.mock.calls).toEqual([[head!.opId], [middle!.opId]]);
  });

  it('waits five minutes after a new bundle or a part finishes, and requires a successful status check', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const head = await driver.create(
      Array.from({ length: 51 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs - 90_000);
    await h.store.observeBundle(Date.now(), Date.now());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.api.kick).not.toHaveBeenCalled();
    h.api.status.mockImplementation(async (id) => (id === head.opId ? 'done' : 'pending'));
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs - 30_000);
    expect(ops()[0]?.status).toBe('done');
    expect(h.api.kick).not.toHaveBeenCalled();
    h.api.status.mockRejectedValue(new PublishHttpError(0, 'Offline'));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(h.api.kick).not.toHaveBeenCalled();
    h.api.status.mockResolvedValue('pending');
    await vi.advanceTimersByTimeAsync(31_000);
    expect(h.api.kick.mock.calls).toEqual([[ops()[1]!.opId]]);
  });

  it('two tabs share one poll stream and one auto-kick', async () => {
    const h = harness();
    const tabA = h.make();
    await tabA.start('1');
    await tabA.create(inputs);
    await settle();
    const tabB = h.make();
    await tabB.start('1');
    // Same storage, same clock: every poll/kick slot is claimed by exactly one of them.
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs + 60_000);
    expect(h.api.kick).toHaveBeenCalledTimes(1);
    const together = h.api.status.mock.calls.length;
    tabA.stop();
    tabB.stop();
    const single = harness();
    const solo = single.make();
    await solo.start('1');
    await solo.create(inputs);
    await settle();
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs + 60_000);
    expect(together).toBeLessThanOrEqual(single.api.status.mock.calls.length + 2);
  });

  it('shares observed bundle progress with a stale tab after the observing tab closes', async () => {
    const h = harness();
    const tabA = h.make();
    await tabA.start('1');
    const created = await tabA.create(inputs);
    await settle();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await h.store.observeBundle(Date.now() - 30_000, Date.now());
    tabA.stop();

    const tabB = h.make();
    await h.store.observeBundle(created.createdAt, Date.now());
    await tabB.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs - 1);
    expect(h.api.kick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(h.api.kick.mock.calls).toEqual([[created.opId]]);
  });

  it('manual Retry kicks, but not more than once per gap', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    await driver.kickWaiting(created.opId);
    await driver.kickWaiting(created.opId);
    expect(h.api.kick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(publishTiming.manualKickGapMs + 100);
    await driver.kickWaiting(created.opId);
    expect(h.api.kick).toHaveBeenCalledTimes(2);
  });

  it('Retry on a grouped publish marks every waiting part and starts one run', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    const part = {
      ...h.store.records.get(created.opId)!,
      groupId: created.opId,
      groupSize: 2,
      acceptedAt: Date.now() - publishTiming.waitingMs,
      stalled: true as const,
    };
    h.store.records.set(part.opId, part);
    h.store.records.set('B', { ...part, opId: 'B', hashes: [999_999], groupIndex: 1 });
    h.api.status.mockResolvedValue('stalled');
    await driver.tick();
    const chip = () => {
      const [group] = groupPublishes(ops(), Date.now());
      return describeOp(group!.op, undefined, Date.now(), String).chip;
    };
    expect(chip()).toBe('Failed');
    await driver.kickWaiting(part.opId);
    await settle();
    expect(chip()).toBe('Waiting');
    expect(h.api.kick.mock.calls).toEqual([[part.opId]]);
  });

  it('a kick answered "not pending" re-checks the status at once', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    h.api.kick.mockRejectedValue(new PublishHttpError(409, 'Publish request is not pending'));
    h.api.status.mockResolvedValue('done');
    await driver.kickWaiting(created.opId);
    expect(op().status).toBe('done');
  });

  it('rebuilds acknowledgments from finished operations after a reload, once', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    const created = await first.create(inputs);
    h.api.status.mockResolvedValue('done');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(h.acked).toEqual([created.opId]);
    first.stop();
    const second = h.make();
    await second.start('1');
    expect(h.acked).toEqual([created.opId, created.opId]); // tab memory was lost: rebuilt on load
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.acked).toHaveLength(2); // and never re-applied afterwards
  });

  it('dismiss hides a finished operation (but keeps it for the acknowledgment), never a running one', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    await driver.dismiss(created.opId);
    expect(ops()).toHaveLength(1);
    h.api.status.mockResolvedValue('stale');
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    await driver.dismiss(created.opId);
    expect(ops()).toHaveLength(0);
    expect(h.store.records.get(created.opId)?.dismissed).toBe(true);
  });

  it('prunes finished operations after a day', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.status.mockResolvedValue('failed');
    const done = await driver.create(inputs);
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    driver.stop();
    vi.setSystemTime(Date.now() + publishTiming.retainMs + 1000);
    await h.make().start('1');
    expect(h.store.records.has(done.opId)).toBe(false);
  });

  // A lost 202, then the page is reloaded after the creation window: the Worker, not the clock,
  // decides what happened to the original opId.
  async function lostThenOvernight(h: Harness) {
    const first = h.make();
    await first.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(0, 'offline'));
    const created = await first.create(inputs);
    await settle();
    first.stop();
    vi.setSystemTime(Date.now() + publishTiming.sendExpiryMs + 1000);
    const second = h.make();
    h.api.post.mockClear();
    await second.start('1');
    return created;
  }

  it.each(['done', 'unchanged', 'stale', 'pending'] as const)(
    'an old unconfirmed operation adopts the Worker answer (%s) and is never re-posted',
    async (remote) => {
      const h = harness();
      h.api.status.mockResolvedValue(remote);
      const created = await lostThenOvernight(h);
      await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 1000);
      expect(h.api.status).toHaveBeenCalledWith(created.opId);
      expect(h.store.records.get(created.opId)?.status).toBe(remote);
      expect(h.api.post).not.toHaveBeenCalled();
      expect(h.acked.length).toBe(remote === 'done' || remote === 'unchanged' ? 1 : 0);
    },
  );

  it('an old unconfirmed operation stays unresolved while the status lookup fails, then fails only on "unknown"', async () => {
    const h = harness();
    h.api.status.mockRejectedValue(new PublishHttpError(503, 'busy'));
    const created = await lostThenOvernight(h);
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 1000);
    expect(h.store.records.get(created.opId)?.status).toBe('created');
    expect(usePublishState.getState().notes[created.opId]).toMatch(/Could not confirm/);
    expect(h.api.post).not.toHaveBeenCalled();
    h.api.status.mockResolvedValue('unknown');
    await vi.advanceTimersByTimeAsync(publishTiming.sendBackoffMs(9) + 1000);
    expect(h.store.records.get(created.opId)?.status).toBe('failed');
    expect(h.store.records.get(created.opId)?.error).toMatch(/no record/);
    expect(h.api.post).not.toHaveBeenCalled();
  });

  it('refuses to publish, and sends nothing, when the local record cannot be stored', async () => {
    const h = harness();
    h.store.addMany = async () => {
      throw new Error('QuotaExceededError');
    };
    const driver = h.make();
    await driver.start('1');
    await expect(driver.create(inputs)).rejects.toThrow(/Nothing was sent/);
    expect(h.api.post).not.toHaveBeenCalled();
  });

  it('surfaces unreadable storage instead of silently showing no operations', async () => {
    const h = harness();
    h.store.list = async () => {
      throw new Error('blocked');
    };
    const driver = h.make();
    await driver.start('1');
    expect(usePublishState.getState().storageError).toMatch(/blocked/);
  });

  it('does not spin while a request hangs: no storage re-reads once a send is in flight', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockImplementation(() => new Promise(() => undefined));
    const list = vi.spyOn(h.store, 'list');
    await driver.create(inputs);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list.mock.calls.length).toBeLessThan(5);
    expect(h.api.post).toHaveBeenCalledTimes(1);
  });

  it('stores selections over the Worker request size as one group of bounded chunks', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const many = Array.from({ length: 3001 }, (_, i) => ({
      hash: i,
      digest: digest(1),
      previous: undefined,
    }));
    await driver.create(many);
    expect(h.store.records.size).toBe(61);
    expect([...h.store.records.values()].flatMap((op) => op.hashes)).toEqual(
      many.map((row) => row.hash),
    );
  });

  it('only blames the clock for the creation-window rejection; 413 and 403 say what happened', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.status.mockResolvedValue('unknown');
    h.api.post.mockRejectedValueOnce(new PublishHttpError(400, 'Invalid publish body'));
    await driver.create([{ hash: 1, digest: digest(1), previous: undefined }]);
    await settle();
    expect(ops()[0]!.error).not.toMatch(/clock/);
    h.api.post.mockRejectedValueOnce(new PublishHttpError(413, 'too big'));
    await driver.create([{ hash: 2, digest: digest(2), previous: undefined }]);
    await settle();
    expect(ops()[1]!.error).toMatch(/too large/);
    h.api.post.mockRejectedValueOnce(new PublishHttpError(403, 'Forbidden'));
    await driver.create([{ hash: 3, digest: digest(3), previous: undefined }]);
    await settle();
    expect(ops()[2]!.error).toMatch(/may still run; check live status/);
  });

  it("shows the Worker's 409 reason; the old sentence is the fallback without one", async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const reasons: Array<[message: string, fromWorker: boolean]> = [
      ['opId already names another publish intent', true],
      ['Tooltip 20 changed since review; refresh saved changes', true],
      ['Sync pending: complete publication proof required', true],
      ['<html>Bad gateway</html>', false],
    ];
    for (const [i, [message, fromWorker]] of reasons.entries()) {
      h.api.post.mockRejectedValueOnce(new PublishHttpError(409, message, fromWorker));
      await driver.create([{ hash: i + 1, digest: digest(i + 1), previous: undefined }]);
      await settle();
    }
    expect(ops().map((entry) => entry.error)).toEqual([
      'opId already names another publish intent',
      'Tooltip 20 changed since review; refresh saved changes',
      'Sync pending: complete publication proof required',
      'This publish id was already used with different contents. Publish again.',
    ]);
  });

  it('never kicks an operation a pass just found finished', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await settle();
    h.api.status.mockResolvedValue('done');
    await vi.advanceTimersByTimeAsync(publishTiming.autoKickMs + 20_000);
    expect(op().status).toBe('done');
    expect(h.api.kick).not.toHaveBeenCalled();
  });

  it('rebuilds acknowledgments after a reload only from operations finished in the last 15 minutes', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    h.api.status.mockResolvedValue('done');
    await first.create(inputs);
    await vi.advanceTimersByTimeAsync(publishTiming.pollMs(0) + 100);
    expect(h.acked).toHaveLength(1);
    first.stop();
    vi.setSystemTime(Date.now() + publishTiming.ackWindowMs + 60_000);
    const second = h.make();
    await second.start('1');
    expect(h.acked).toHaveLength(1); // not re-applied: the bundle has long since caught up
    expect(ops()).toHaveLength(1); // but the finished line is still listed
  });

  it('stops polling a pending operation after 24 hours and says so', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const created = await driver.create(inputs);
    await settle();
    vi.setSystemTime(Date.now() + publishTiming.pollGiveUpMs + 1000);
    await driver.refresh();
    const polls = h.api.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.api.status.mock.calls.length).toBe(polls);
    expect(usePublishState.getState().notes[created.opId]).toMatch(/Still waiting after 24 hours/);
  });

  it('persists every chunk before sending and reuses each identity after a lost response and reload', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    h.api.post.mockRejectedValue(new Error('Lost response'));
    await first.create(
      Array.from({ length: 101 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await settle();
    const saved = [...h.store.records.values()];
    expect(saved.map((entry) => entry.hashes.length)).toEqual([50, 50, 1]);
    expect(new Set(saved.map((entry) => entry.groupId)).size).toBe(1);
    expect(h.api.post).toHaveBeenCalledTimes(1);
    first.stop();
    const second = h.make();
    h.api.post.mockRejectedValue(new Error('Still offline'));
    await second.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 100);
    expect(new Set(h.api.post.mock.calls.map(([body]) => body.opId))).toEqual(
      new Set([saved[0]!.opId]),
    );
    h.api.post.mockResolvedValue({ status: 'pending' });
    await vi.advanceTimersByTimeAsync(70_000);
    for (const entry of saved)
      expect(h.api.post).toHaveBeenCalledWith({
        opId: entry.opId,
        hashes: entry.hashes,
        expected: entry.expected,
      });
    expect([...h.store.records.keys()]).toEqual(saved.map((entry) => entry.opId));
  });

  it('keeps the Nail, Meet Hammer pending import closure together across the old 50 boundary', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    const many = Array.from({ length: 50 }, (_, i) => ({
      hash: i + 100,
      digest: digest(1),
      previous: undefined,
    }));
    await driver.create([
      ...many,
      { hash: 1209885908, digest: digest(2), previous: undefined, dependencies: [2152442764] },
      { hash: 2152442764, digest: digest(3), previous: undefined },
    ]);
    await settle();
    expect(ops().map((op) => op.hashes)).toEqual([
      many.map((x) => x.hash),
      [1209885908, 2152442764],
    ]);
  });

  it('keeps transitive imports and cycles in one oversize closure, and refuses missing pending selections', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      hash: i,
      digest: digest(1),
      previous: undefined,
      dependencies: [(i + 1) % 60],
    }));
    expect(publishChunks(many).map((chunk) => chunk.length)).toEqual([60]);
    expect(() => publishChunks(many.slice(0, 59))).toThrow(/Select pending imported tooltip 59/);
    expect(() => publishChunks(many.map((row) => ({ ...row, consumers: 9 })))).toThrow(
      /cannot safely split/,
    );
  });

  it('splits a multilingual selection below the Worker publication proof limit', () => {
    const many = Array.from({ length: 100 }, (_, hash) => ({
      hash,
      previous: undefined,
      consumers: 13,
      dependencies: hash === 0 ? [99] : [],
    }));
    const chunks = publishChunks(many);
    expect(chunks.map((chunk) => chunk.length)).toEqual([38, 38, 24]);
    expect(chunks[0]?.map(({ hash }) => hash).slice(0, 2)).toEqual([0, 99]);
  });

  it('sends an acyclic prerequisite before a cycle that fills the proof budget', () => {
    const rows = [
      { hash: 1, consumers: 250, dependencies: [2, 3] },
      { hash: 2, consumers: 250, dependencies: [1] },
      { hash: 3, consumers: 1 },
    ].map((row) => ({ ...row, previous: undefined }));
    expect(publishChunks(rows).map((chunk) => chunk.map(({ hash }) => hash))).toEqual([
      [3],
      [1, 2],
    ]);
  });

  it('does not send later group chunks after a definite earlier POST failure, even after dismissal and reload', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    h.api.post.mockRejectedValue(new PublishHttpError(413, 'Too large'));
    await first.create(
      Array.from({ length: 51 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await settle();
    const saved = [...h.store.records.values()];
    expect(h.api.post).toHaveBeenCalledTimes(1);
    expect(saved.map((entry) => entry.status)).toEqual(['failed', 'failed']);
    expect(saved[1]!.error).toContain('Further sends of this chunk were stopped');
    await first.dismiss(saved[0]!.opId);
    first.stop();
    const second = h.make();
    await second.start('1');
    await settle();
    expect(h.api.post).toHaveBeenCalledTimes(1);
  });

  it('uses persisted chunk order rather than random ULID order after reloading an unsent group', async () => {
    const h = harness();
    const first = h.make();
    await first.start('1');
    h.api.post.mockRejectedValue(new Error('offline'));
    await first.create(
      Array.from({ length: 51 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await settle();
    first.stop();
    const saved = [...h.store.records.values()];
    h.store.records.clear();
    for (const [index, entry] of saved.entries()) {
      entry.opId = entry.opId.slice(0, 10) + (index === 0 ? 'Z' : '0').repeat(16);
      entry.groupId = 'reload-order';
      h.store.records.set(entry.opId, entry);
    }
    const second = h.make();
    h.api.post.mockRejectedValue(new Error('offline'));
    await second.start('1');
    await vi.advanceTimersByTimeAsync(publishTiming.foreignAttemptMs + 100);
    expect(new Set(h.api.post.mock.calls.map(([body]) => body.hashes[0]))).toEqual(new Set([0]));
  });

  it('backs off a group acceptance check when browser storage cannot be read', async () => {
    const h = harness();
    const driver = h.make();
    await driver.start('1');
    h.api.post.mockRejectedValue(new Error('offline'));
    await driver.create(
      Array.from({ length: 51 }, (_, hash) => ({ hash, digest: digest(1), previous: undefined })),
    );
    await settle();
    const list = vi.spyOn(h.store, 'list').mockRejectedValue(new Error('storage unavailable'));
    const posts = h.api.post.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.api.post).toHaveBeenCalledTimes(posts);
    expect(list.mock.calls.length).toBeLessThan(20);
  });

  it('never sends an old account’s operation after switching accounts during the attempt write', async () => {
    const h = harness();
    const update = h.store.update;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.store.update = async (opId, change) => {
      await blocked;
      return update(opId, change);
    };
    const driver = h.make();
    await driver.start('1');
    await driver.create(inputs);
    await driver.start('2');
    release();
    await settle();
    expect(h.api.post).not.toHaveBeenCalled();
  });
});
