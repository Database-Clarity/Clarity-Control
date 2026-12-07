import goldenTricorn from '../history/fixtures/golden-tricorn.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Aliases, globalsInPlaceSaveIssue, type InactiveMoves, inactivePublishableHash, inactiveRemovalHash, parseMarkup, publishableHash, setBonusHoldMessage, showcaseCategory, showcaseName, showcaseText, showcaseTooltipHash, type Tooltip } from '@clarity/core';
import { type FingerprintRequest, fingerprints } from './fingerprints';
import { canPush, type PendingTooltip, pendingTooltips, preparedPending, publishableHashes, publishSelection, selectedPending, sidebarChanges, stepIndex, toggleSelection } from './model';
import type { EditorData } from '../../stores/data';
import { compareDiffOutput } from '../history/renderedDiff';
import { changedLines, classifyRows, kindCounts, kindOf, localKind, publishedKind, rowWord, textLanguages, useKinds, wordMatches, wordText } from './kinds';
import { exportedText } from './published';
import { importGlobals, tooltipImports } from '../../services/tooltipImports';
import { validateChanges } from '../../services/save/validation';
import { queueView } from './queueModel';
import { describeOp, foreignWaiting, groupPublishes } from './publishStatus';
import type { PublishOp } from '../../services/publisher/opStore';
import { hashList, publishTiming } from './publishDriver';

describe("fingerprints", () => {
afterEach(() => vi.unstubAllGlobals());


const tooltip: Tooltip = {
  hash: 101,
  associated: [{ hash: 3, kind: 'related' as const }, { hash: 2, kind: 'related' as const }],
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
  const aliases = { 10: { to: 101, kind: 'frame' as const }, 11: { to: 10, kind: 'frame' as const } };
  const original = structuredClone(tooltip);
  const pushed = { 101: await publishableHash(original, aliases) };
  const revisions: Tooltip[] = [
    original,
    {
      ...original,
      text: { ...original.text, en: { ...original.text.en!, updatedBy: 'metadata-only' } },
    },
    { ...original, associated: [{ hash: 2, kind: 'related' as const }, { hash: 3, kind: 'related' as const }] },
    { ...original, custom: { name: 'Custom', categoryId: 'perk' } },
    {
      ...original,
      text: {
        ...original.text,
        de: { ...original.text.de!, sourceUpdatedAt: original.text.en!.updatedAt },
      },
    },
    { ...original, text: { ...original.text, en: { ...original.text.en!, text: 'New English' } } },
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
      const expected = (await publishableHash(revision, aliasSnapshot)) === pushed[101] ? [] : [101];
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
  expect(await fingerprints([changed], aliases)).toEqual([await publishableHash(changed, aliases)]);
  expect(await fingerprints([original], {})).toEqual([await publishableHash(original)]);
  expect(posted).toHaveLength(3);
});
});

describe("inactiveMoves", () => {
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
      123: { hash: 123, name: 'Perk', categoryId: 'weapon-perk', icon: '', inGameDescription: '' },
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
  expect(entries[0]).toMatchObject({ inactiveChange: 'remove', tooltip: { hash: 123, text: {} } });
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
  const digest = await inactivePublishableHash(tooltip, moved.aliases, moved.bundle.inactiveMoves);
  const restored = data({ 789: { ...stamp, inactive: false } }, { 123: digest });
  expect((await pendingTooltips(restored))[0]).toMatchObject({
    inactiveAliases: [789],
    markerOnly: false,
  });
  expect(restored.bundle.tooltips[123]).toBe(tooltip);
});
});

describe("kinds", () => {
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
  expect(kindCounts([undefined, undefined])).toBe('2 tooltips not checked yet');
});
});

describe("markerOnly", () => {
const stamp = { updatedAt: '2026-06-01T00:00:00Z', updatedBy: 'a' };

const tooltip = (hash: number, text = 'English'): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, ...stamp } },
});


function editor(tooltips: Tooltip[], aliases: Aliases, pushed: Record<number, string>) {
  return {
    items: Object.fromEntries(
      tooltips.map((t) => [t.hash, { hash: t.hash, name: `Tooltip ${t.hash}`, categoryId: 'perk', icon: '' }]),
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

describe("model", () => {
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
    const lookup = tooltipImports(state.bundle.tooltips, {}, 'en', state.aliases, { lookupOnly: true });
    for (const catalogue of [imports, draftImports, lookup]) {
      expect(catalogue[sample.hash]).toBeUndefined();
      expect(catalogue[321]).toBeUndefined();
      expect(Object.keys(catalogue)).not.toContain(String(sample.hash));
      expect(Object.keys(catalogue)).not.toContain('321');
    }
    expect(parseMarkup(source, { variables: '', titles: '', imports }).diagnostics)
      .toContainEqual(expect.objectContaining({ severity: 'error' }));
    const next = { ...tooltip, text: { en: { ...tooltip.text.en!, text: source } } };
    expect(validateChanges([{ hash: tooltip.hash, base: tooltip, next }], state))
      .toContainEqual(expect.objectContaining({ severity: 'error' }));
    expect(globalsInPlaceSaveIssue(source)).toBe('The Feature showcase cannot be imported.');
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
      queueView(entries, '', '', new Set(), 'hidden').items.filter(({ kind }) => kind === 'group'),
    ).toMatchObject([
      { label: 'Other: none', publishable: [0] },
    ]);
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

describe("publishStatus", () => {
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
  expect(view({ status: 'done' })).toMatchObject({ chip: 'Published', tone: 'ok', finished: true });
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


it("counts only other people's old, valid queue entries", () => {
  const now = Date.parse('2026-11-03T12:30:00Z');
  const old = '2026-11-03T12:00:00Z';
  const queue = [
    { opId: 'A', requester: { id: 2, login: 'x' }, hashes: [1], createdAt: old },
    { opId: 'B', requester: { id: 3, login: 'y' }, hashes: [1], createdAt: '2026-11-03T12:29:00Z' },
    { opId: 'C', requester: { id: 4, login: 'z' }, hashes: [1], createdAt: '2026-11-03T11:00:00Z' },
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
