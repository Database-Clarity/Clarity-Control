import { describe, expect, it } from 'vitest';
import type { Tooltip } from '../schemas.js';
import { numberValues, reconcileNumberMap } from '../numbers/map.js';
import { usesEnglishFallback } from '../exportLegacy.js';
import { translationStateOf } from '../status/index.js';
import {
  activate,
  changedFields,
  compose,
  existsField,
  missingSnapshotReason,
  nonTranslationChanges,
  resolveActivation,
} from './index.js';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-02-01T00:00:00.000Z';
const T2 = '2026-03-01T00:00:00.000Z';
const entry = (text: string, updatedAt = T0, extra: object = {}) => ({
  text,
  updatedAt,
  updatedBy: 'a',
  ...extra,
});

const omit = (text: Tooltip['text'], lang: keyof Tooltip['text']) =>
  Object.fromEntries(Object.entries(text).filter(([key]) => key !== lang)) as Tooltip['text'];

/** A published tooltip: English, German, French, two associations. */
const live: Tooltip = {
  hash: 7,
  text: {
    en: entry('Old'),
    de: entry('Alt', T0, { sourceUpdatedAt: T0 }),
    fr: entry('Vieux', T0, { sourceUpdatedAt: T0 }),
  },
  associated: [
    { hash: 1, kind: 'related' as const },
    { hash: 2, kind: 'related' as const },
  ],
};
/** Current saved = live + unpublished saved work (custom name, Italian). */
const current: Tooltip = {
  ...live,
  custom: { name: 'Unpublished', categoryId: 'c' },
  text: { ...live.text, it: entry('Vecchio', T1, { sourceUpdatedAt: T0 }) },
};
/** The batch: new English, reworked German, one more association. */
const proposed: Tooltip = {
  ...current,
  text: { ...current.text, en: entry('New', T1), de: entry('Neu', T1, { sourceUpdatedAt: T1 }) },
  associated: [
    { hash: 1, kind: 'related' as const },
    { hash: 2, kind: 'related' as const },
    { hash: 3, kind: 'related' as const },
  ],
};

describe('changed-field set (R17)', () => {
  it('treats English number-map identity as publish-relevant content', () => {
    const before: Tooltip = { ...live, text: { en: entry('Damage 10.') } };
    const after = {
      ...before,
      text: { en: { ...before.text.en!, numbers: { ids: [2], next: 3, retired: {} } } },
    };
    expect(changedFields(before, after)).toEqual(['text.en']);
  });
  it('is every merge3 key that differs, stamps ignored', () => {
    expect(changedFields(current, proposed)).toEqual(['text.en', 'text.de', 'associated']);
    expect(changedFields(current, current)).toEqual([]);
    const restamped: Tooltip = {
      ...current,
      text: {
        ...current.text,
        en: entry('Old', T2, { updatedBy: 'b' }),
        de: entry('Alt', T2, { sourceUpdatedAt: T2 }),
      },
      bungieSnapshot: undefined,
    };
    expect(changedFields(current, restamped)).toEqual([]);
    const snapA = { ...current, bungieSnapshot: { description: 'x', snapshotAt: T0 } };
    expect(
      changedFields(snapA, { ...snapA, bungieSnapshot: { description: 'x', snapshotAt: T2 } }),
    ).toEqual([]);
    expect(
      changedFields(snapA, { ...snapA, bungieSnapshot: { description: 'y', snapshotAt: T0 } }),
    ).toEqual(['bungieSnapshot']);
    expect(
      changedFields(snapA, {
        ...snapA,
        bungieSnapshot: { name: 'n', description: 'x', snapshotAt: T0 },
      }),
    ).toEqual(['bungieSnapshot']);
    expect(changedFields(current, { ...current, legacy: { uploadedBy: 'x' } })).toEqual(['legacy']);
    expect(
      changedFields(current, {
        ...current,
        associated: [
          { hash: 2, kind: 'related' as const },
          { hash: 1, kind: 'related' as const },
        ],
      }),
    ).toEqual(['associated']);
    const withoutFr = omit(current.text, 'fr');
    expect(changedFields(current, { ...current, text: withoutFr })).toEqual(['text.fr']);
    expect(changedFields(null, { hash: 7, text: { en: entry('A') }, associated: [] })).toEqual([
      'text.en',
    ]);
    expect(nonTranslationChanges(current, proposed)).toEqual(['text.en', 'associated']);
  });
});

describe('number-safe activation and composition', () => {
  it('refuses translation-only recreation that would change id1 from 10 to 5', () => {
    const base: Tooltip = {
      hash: 7,
      associated: [],
      text: {
        en: entry('Duration 5.\nDamage 10.', T0, {
          numbers: { ids: [2, 1], next: 3, retired: {} },
        }),
        de: entry('Schaden #{=1}.', T0, { sourceUpdatedAt: T0 }),
      },
    };
    const proposed = {
      ...base,
      text: { ...base.text, de: entry('Verursacht #{=1} Schaden.', T1, { sourceUpdatedAt: T0 }) },
    };
    expect(numberValues(proposed.text.en!).get(1)).toBe('10');
    expect(
      resolveActivation({ base, current: null, proposed, choices: { $exists: 'upcoming' } }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Tooltip 7: English number identities changed'),
    });
  });
  const before: Tooltip = {
    hash: 7,
    associated: [],
    text: {
      en: entry('Deals 10 damage over 5 seconds.'),
      de: entry('#{=1} Schaden, #{=2} Sekunden.', T0, { sourceUpdatedAt: T0 }),
    },
  };
  const insertion: Tooltip = {
    ...before,
    text: {
      ...before.text,
      en: entry('Hits 3 times: 10 damage over 5 seconds.', T1, {
        numbers: { ids: [1, 2, 3], next: 4, retired: {} },
      }),
    },
  };
  // Activation reads a stored, server-reconciled proposal; raw client forgery is tested on
  // the Worker proposal routes, where those maps are removed before reaching core activation.
  insertion.text.en!.numbers = reconcileNumberMap(before.text.en, insertion.text.en!, insertion);
  it('preserves a created proposal chain, and refuses unsafe recreation onto an empty source', () => {
    const staged: Tooltip = {
      hash: 7,
      associated: [],
      text: {
        en: entry('Duration 5.\nDamage 10.', T1, {
          numbers: { ids: [2, 1], next: 3, retired: {} },
        }),
        de: entry('#{=1} Schaden, #{=2} Sekunden.', T1, { sourceUpdatedAt: T1 }),
      },
    };
    const created = activate({ base: null, current: null, proposed: staged });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.reason);
    expect(numberValues(created.tooltip.text.en!).get(1)).toBe('10');
    expect(numberValues(created.tooltip.text.en!).get(2)).toBe('5');
    const whole = compose({ hash: 7, base: null, proposed: staged, snapshot: null, pushed: false });
    expect(whole.status).toBe('whole');
    if (whole.status === 'stale') throw new Error(whole.reason);
    expect(numberValues(whole.tooltip.text.en!).get(1)).toBe('10');
    const old: Tooltip = {
      ...staged,
      text: { ...staged.text, en: entry('Damage 10.\nDuration 5.') },
    };
    expect(
      resolveActivation({
        base: old,
        current: null,
        proposed: staged,
        choices: { $exists: 'upcoming' },
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('Tooltip 7') });
  });
  it('refuses moved-source resolution instead of reassigning a staged live or retired id', () => {
    const staged: Tooltip = {
      ...before,
      text: {
        en: entry('Deals 10 damage over 5 seconds.\nHits 3.', T1, {
          numbers: { ids: [1, 2, 4], next: 5, retired: { 3: '7' } },
        }),
        de: entry('Schaden #{=1}, #{=2} Sekunden, #{=3} Stapel.', T1, { sourceUpdatedAt: T1 }),
      },
    };
    const moved: Tooltip = {
      ...before,
      text: { ...before.text, en: entry('Deals 20 damage over 5 seconds.', T2) },
    };
    expect(
      resolveActivation({
        base: before,
        current: moved,
        proposed: staged,
        choices: { 'text.en': 'upcoming' },
      }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Tooltip 7: English number identities changed'),
    });
    const result = compose({
      hash: 7,
      base: before,
      proposed: staged,
      snapshot: before,
      pushed: true,
    });
    expect(result).toMatchObject({
      status: 'stale',
      reason: expect.stringContaining('Number #{=3} was removed'),
    });
  });
  it('activation reconciles from current, never silently changing German 10 to 3', () => {
    const result = activate({ base: before, current: before, proposed: insertion });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unexpected conflict');
    expect(numberValues(result.tooltip.text.en!).get(1)).toBe('10');
    expect(result.tooltip.text.en!.numbers!.ids[0]).not.toBe(1);
  });
  it.each([before, null])('composition reconciles its published/base source (%j)', (snapshot) => {
    const result = compose({
      hash: 7,
      base: before,
      proposed: insertion,
      snapshot,
      pushed: snapshot !== null,
    });
    expect(result.status).not.toBe('stale');
    if (result.status === 'stale') throw new Error(result.reason);
    expect(numberValues(result.tooltip.text.en!).get(1)).toBe('10');
  });
  it('a translation of current keeps its numbers when the batch English is chosen', () => {
    const head = {
      ...before,
      text: { ...before.text, en: entry('Deals 20 damage over 5 seconds.', T2) },
    };
    const result = resolveActivation({
      base: before,
      current: head,
      proposed: insertion,
      choices: { 'text.en': 'upcoming' },
    });
    // The batch leaves German alone, so its ids are those of current's English.
    if (!result.ok || !result.tooltip) throw new Error('Expected a clean resolution');
    expect(result.tooltip.text.de).toEqual(head.text.de);
    expect(numberValues(result.tooltip.text.en!).get(1)).toBe('20');
    expect(numberValues(result.tooltip.text.en!).get(2)).toBe('5');
    expect(translationStateOf(result.tooltip, 'de').state).toBe('outdated');
  });
  it('activation and resolution refuse a new retired reference even when English is unchanged', () => {
    const head: Tooltip = {
      ...before,
      text: {
        en: entry('Damage 5.', T1, { numbers: { ids: [2], next: 3, retired: { 1: '10' } } }),
        de: entry('Schaden #{=2}.', T1, { sourceUpdatedAt: T1 }),
      },
    };
    const next = {
      ...head,
      text: { ...head.text, de: entry('Schaden #{=1}.', T2, { sourceUpdatedAt: T1 }) },
    };
    expect(activate({ base: head, current: head, proposed: next })).toMatchObject({
      ok: false,
      fields: ['text.de'],
    });
    expect(
      resolveActivation({
        base: head,
        current: head,
        proposed: next,
        choices: { 'text.de': 'upcoming' },
      }),
    ).toMatchObject({ ok: false, missing: ['text.de'] });
  });
});

describe('composition C1-C4', () => {
  it('C1/C2: published snapshot + batch-changed fields only (golden)', () => {
    const result = compose({ hash: 7, base: current, proposed, snapshot: live, pushed: true });
    expect(result).toEqual({
      status: 'overlay',
      changed: ['text.en', 'text.de', 'associated'],
      unpublished: [],
      tooltip: {
        hash: 7,
        text: {
          en: entry('New', T1),
          de: entry('Neu', T1, { sourceUpdatedAt: T1 }),
          fr: live.text.fr,
        },
        associated: [
          { hash: 1, kind: 'related' as const },
          { hash: 2, kind: 'related' as const },
          { hash: 3, kind: 'related' as const },
        ],
      },
    });
    // I3: the saved-but-unpublished custom name and Italian never publish through the batch.
    if (result.status !== 'overlay') throw new Error();
    expect(result.tooltip.custom).toBeUndefined();
    expect(result.tooltip.text.it).toBeUndefined();
  });
  it.each([90 * 86400000, 90 * 86400000 + 1])(
    'keeps future sources outdated and real fallback gaps unchanged (%s ms)',
    (gap) => {
      const snapshot = {
        ...live,
        text: {
          ...live.text,
          fr: entry('Vieux', T0, { sourceUpdatedAt: new Date(Date.parse(T0) - gap).toISOString() }),
        },
      };
      const next: Tooltip = {
        ...snapshot,
        text: { ...snapshot.text, de: entry('Neu', T2, { sourceUpdatedAt: T2 }) },
      };
      const result = compose({ hash: 7, base: snapshot, proposed: next, snapshot, pushed: true });
      expect(result.status).toBe('overlay');
      if (result.status !== 'overlay') throw new Error();
      expect(result.tooltip.text.en).toEqual(snapshot.text.en);
      expect(result.tooltip.text.de).toEqual({
        ...next.text.de,
        sourceUpdatedAt: new Date(Date.parse(T0) - 1).toISOString(),
      });
      expect(result.tooltip.text.fr).toEqual(snapshot.text.fr);
      expect(usesEnglishFallback(result.tooltip, 'de')).toBe(false);
      expect(usesEnglishFallback(result.tooltip, 'fr')).toBe(gap > 90 * 86400000);
      expect(next.text.de?.sourceUpdatedAt).toBe(T2);
    },
  );

  it('C2 removes a field the batch removed', () => {
    const text = omit(proposed.text, 'fr');
    const result = compose({
      hash: 7,
      base: current,
      proposed: { ...proposed, text },
      snapshot: live,
      pushed: true,
    });
    expect(result.status === 'overlay' && result.tooltip.text.fr).toBeUndefined();
  });
  it('flags changed fields that carry saved-but-unpublished work (sec MUST 2)', () => {
    // English and association 2 were saved after the last publish, then the batch edited both.
    const saved: Tooltip = {
      ...live,
      text: { ...live.text, en: entry('Saved', T1) },
      associated: [
        { hash: 1, kind: 'related' as const },
        { hash: 2, kind: 'related' as const },
      ],
    };
    const next: Tooltip = {
      ...saved,
      text: { ...saved.text, en: entry('Batch', T2) },
      associated: [
        { hash: 1, kind: 'related' as const },
        { hash: 2, kind: 'related' as const },
        { hash: 3, kind: 'related' as const },
      ],
    };
    const result = compose({
      hash: 7,
      base: saved,
      proposed: next,
      snapshot: { ...live, associated: [{ hash: 1, kind: 'related' as const }] },
      pushed: true,
    });
    // Base-only association 2 stays out of live: the batch adds 3 to the snapshot (sec r2 MUST 1).
    expect(result).toMatchObject({
      status: 'overlay',
      changed: ['text.en', 'associated'],
      unpublished: ['text.en'],
      tooltip: {
        associated: [
          { hash: 1, kind: 'related' as const },
          { hash: 3, kind: 'related' as const },
        ],
      },
    });
  });
  it('composes associations exactly as activation merges them (sec r2 MUST 1)', () => {
    // Association 5 was added and published after the batch's base; the batch adds 6.
    const base: Tooltip = { ...live, associated: [{ hash: 1, kind: 'related' as const }] };
    const published: Tooltip = {
      ...live,
      associated: [
        { hash: 1, kind: 'related' as const },
        { hash: 5, kind: 'related' as const },
      ],
    };
    const next: Tooltip = {
      ...base,
      associated: [
        { hash: 1, kind: 'related' as const },
        { hash: 6, kind: 'related' as const },
      ],
    };
    const composed = compose({ hash: 7, base, proposed: next, snapshot: published, pushed: true });
    const activated = activate({ base, current: published, proposed: next });
    expect(composed).toMatchObject({
      status: 'overlay',
      unpublished: [],
      tooltip: {
        associated: [
          { hash: 1, kind: 'related' as const },
          { hash: 6, kind: 'related' as const },
          { hash: 5, kind: 'related' as const },
        ],
      },
    });
    expect(activated.ok && activated.tooltip.associated).toEqual([
      { hash: 1, kind: 'related' as const },
      { hash: 6, kind: 'related' as const },
      { hash: 5, kind: 'related' as const },
    ]);
    // A batch removal applies to live, too.
    const removal = compose({
      hash: 7,
      base: published,
      proposed: { ...published, associated: [{ hash: 5, kind: 'related' as const }] },
      snapshot: {
        ...live,
        associated: [
          { hash: 1, kind: 'related' as const },
          { hash: 5, kind: 'related' as const },
          { hash: 8, kind: 'related' as const },
        ],
      },
      pushed: true,
    });
    expect(removal.status === 'overlay' && removal.tooltip.associated).toEqual([
      { hash: 5, kind: 'related' as const },
      { hash: 8, kind: 'related' as const },
    ]);
  });
  it('base null consults publication history first (code F1)', () => {
    const created: Tooltip = { hash: 7, text: { en: entry('Brand new') }, associated: [] };
    expect(
      compose({ hash: 7, base: null, proposed: created, snapshot: null, pushed: true }),
    ).toEqual({
      status: 'stale',
      reason: missingSnapshotReason,
    });
    const result = compose({
      hash: 7,
      base: null,
      proposed: created,
      snapshot: live,
      pushed: true,
    });
    expect(result).toEqual({
      status: 'overlay',
      changed: ['text.en'],
      unpublished: ['text.en'],
      tooltip: { ...live, text: { ...live.text, en: created.text.en } },
    });
  });
  it('C3: pushed without a snapshot is stale', () => {
    expect(compose({ hash: 7, base: current, proposed, snapshot: null, pushed: true })).toEqual({
      status: 'stale',
      reason: missingSnapshotReason,
    });
  });
  it('C4: an old snapshot without a marker (removed from an alias group) is no published text', () => {
    // The member's stored copy of its group's text, its pre-group snapshot, and a German-only batch.
    const copy: Tooltip = { hash: 7, text: { en: entry('Group text', T1) }, associated: [] };
    const proposed: Tooltip = { ...copy, text: { ...copy.text, de: entry('Gruppe', T2) } };
    const snapshot = { ...live, text: { en: entry('import main from 8') } };
    const result = compose({ hash: 7, base: copy, proposed, snapshot, pushed: false });
    expect(result).toEqual(
      compose({ hash: 7, base: copy, proposed, snapshot: null, pushed: false }),
    );
    expect(result.status).toBe('whole');
    if (result.status !== 'stale') expect(result.tooltip.text.en).toEqual(copy.text.en);
    // The same snapshot with its marker stays the published source.
    const published = compose({ hash: 7, base: copy, proposed, snapshot, pushed: true });
    expect(published.status).toBe('overlay');
  });

  it('C4: never published, or created by the batch, publishes the whole proposal', () => {
    expect(compose({ hash: 7, base: current, proposed, snapshot: null, pushed: false })).toEqual({
      status: 'whole',
      tooltip: proposed,
      changed: ['text.en', 'text.de', 'associated'],
    });
    const created: Tooltip = { hash: 9, text: { en: entry('Brand new') }, associated: [] };
    expect(
      compose({ hash: 9, base: null, proposed: created, snapshot: null, pushed: false }),
    ).toMatchObject({
      status: 'whole',
      tooltip: created,
    });
  });
  it('refuses tooltips of another hash', () => {
    expect(() =>
      compose({ hash: 8, base: current, proposed, snapshot: live, pushed: true }),
    ).toThrow();
  });
});

describe('activation (I4, Q4, R14, R17)', () => {
  it('applies only batch-changed fields and keeps concurrent current work', () => {
    const later: Tooltip = {
      ...current,
      text: { ...current.text, it: entry('Nuovo', T2, { sourceUpdatedAt: T0 }) },
    };
    const result = activate({ base: current, current: later, proposed });
    expect(result).toEqual({
      ok: true,
      created: false,
      changed: ['text.en', 'text.de', 'associated'],
      tooltip: { ...proposed, text: { ...proposed.text, it: later.text.it } },
    });
  });
  it('a concurrent change to a changed non-translation field is a conflict', () => {
    const later: Tooltip = { ...current, text: { ...current.text, en: entry('Other', T2) } };
    expect(activate({ base: current, current: later, proposed })).toEqual({
      ok: false,
      fields: ['text.en'],
      changed: ['text.en', 'text.de', 'associated'],
    });
  });
  it('Q4: a translation the batch changed wins over a later current edit', () => {
    const later: Tooltip = {
      ...current,
      text: { ...current.text, de: entry('Anders', T2, { sourceUpdatedAt: T0 }) },
    };
    const result = activate({ base: current, current: later, proposed });
    expect(result.ok && result.tooltip.text.de).toEqual(proposed.text.de);
    // A translation the batch removed is removed even if current edited it.
    const text = omit(proposed.text, 'de');
    const removed = activate({ base: current, current: later, proposed: { ...proposed, text } });
    expect(removed.ok && removed.tooltip.text.de).toBeUndefined();
  });
  it('a language the batch did not change keeps current', () => {
    const later: Tooltip = {
      ...current,
      text: { ...current.text, fr: entry('Autre', T2, { sourceUpdatedAt: T0 }) },
    };
    const result = activate({ base: current, current: later, proposed });
    expect(result.ok && result.tooltip.text.fr).toEqual(later.text.fr);
  });
  it('a stamp-only difference never activates and never conflicts', () => {
    const restamped: Tooltip = {
      ...current,
      text: { ...current.text, fr: entry('Vieux', T2, { sourceUpdatedAt: T2 }) },
    };
    const later: Tooltip = {
      ...current,
      text: { ...current.text, fr: entry('Autre', T2, { sourceUpdatedAt: T0 }) },
    };
    const result = activate({ base: current, current: later, proposed: restamped });
    expect(result).toEqual({ ok: true, created: false, changed: [], tooltip: later });
  });
  it('a stamp-only current change never conflicts with a batch change', () => {
    const later: Tooltip = {
      ...current,
      text: { ...current.text, en: entry('Old', T2, { updatedBy: 'b' }) },
    };
    const result = activate({ base: current, current: later, proposed });
    expect(result.ok && result.tooltip.text.en).toEqual(proposed.text.en);
  });
  describe('a Compendium copy taken again with only a new time', () => {
    const link = (text: string, snapshotAt: string, rowKey = 'Edge') => ({
      gid: '1',
      rowKey,
      snapshot: { plain: text, runs: [{ text }] },
      snapshotAt,
    });
    const linked = (tooltip: Tooltip, compendium?: Tooltip['compendium']): Tooltip => ({
      ...tooltip,
      ...(compendium && { compendium }),
    });
    const base = linked(live, link('Cells', T0));
    const now = linked(live, link('Cells', T2));

    it('is clean and keeps the copy of current, at the claim, in RECORD, and on a rebase', () => {
      const next = linked(proposed, link('Cells', T1));
      const input = { base, current: now, proposed: next };
      const result = activate(input);
      expect(result).toMatchObject({ ok: true });
      // `changed` stays the raw set that approvedDigest and the conflict file compare with.
      expect(result.changed).toEqual(changedFields(base, next));
      expect(result.changed).toContain('compendium');
      if (!result.ok) throw new Error('expected clean');
      expect(result.tooltip.compendium).toEqual(now.compendium);
      expect(result.tooltip.text.en?.text).toBe('New');
      expect(activate({ ...input, current: structuredClone(now) })).toEqual(result);
      // RECORD on a retry: current already holds the activated tooltip.
      const again = activate({ ...input, current: result.tooltip });
      expect(again.ok && again.tooltip).toEqual(result.tooltip);
      const rebased = resolveActivation({ ...input, choices: {} });
      expect(rebased.ok && rebased.tooltip?.compendium).toEqual(now.compendium);
      // A choice for the raw changed field is still allowed.
      for (const choice of ['upcoming', 'current'] as const) {
        const chosen = resolveActivation({ ...input, choices: { compendium: choice } });
        expect(chosen.ok && chosen.tooltip?.compendium).toEqual(now.compendium);
      }
    });

    it('still conflicts for other cells or another link', () => {
      for (const theirs of [link('Their cells', T2), link('Cells', T2, 'Another row')]) {
        const input = {
          base,
          current: linked(live, theirs),
          proposed: linked(live, link('My cells', T1)),
        };
        expect(activate(input)).toMatchObject({ ok: false, fields: ['compendium'] });
        expect(resolveActivation({ ...input, choices: {} })).toMatchObject({
          ok: false,
          missing: ['compendium'],
        });
      }
    });

    it('reports an English conflict alone', () => {
      const input = {
        base,
        current: { ...now, text: { ...now.text, en: entry('Theirs', T2) } },
        proposed: linked(proposed, link('Cells', T1)),
      };
      expect(activate(input)).toMatchObject({ ok: false, fields: ['text.en'] });
      expect(resolveActivation({ ...input, choices: {} })).toMatchObject({
        ok: false,
        missing: ['text.en'],
      });
    });

    it('writes a link the batch really changed or removed, and keeps cells only current changed', () => {
      const mine = link('My cells', T1);
      const changed = activate({ base, current: now, proposed: linked(live, mine) });
      expect(changed.ok && changed.tooltip.compendium).toEqual(mine);
      const removed = activate({ base, current: now, proposed: live });
      expect(removed.ok && removed.tooltip.compendium).toBeUndefined();
      const theirs = linked(live, link('Their cells', T2));
      const kept = activate({ base, current: theirs, proposed: linked(live, link('Cells', T1)) });
      expect(kept.ok && kept.tooltip.compendium).toEqual(theirs.compendium);
    });

    it.each([
      [
        'another link is live: it stays',
        link('Other', T2, 'Another row'),
        link('Cells', T1),
        'live',
      ],
      ['the same cells are live: their copy stays', link('Cells', T2), link('Cells', T1), 'live'],
      ['no link is live: there is still none', undefined, link('Cells', T1), 'live'],
      [
        'the batch moves the link: it is written',
        link('Cells', T2),
        link('Mine', T1, 'My row'),
        'mine',
      ],
    ] as const)('composes over what is published when %s', (_, published, mine, wins) => {
      const next = linked(proposed, mine);
      const result = compose({
        hash: 7,
        base,
        proposed: next,
        snapshot: linked(live, published),
        pushed: true,
      });
      if (result.status !== 'overlay') throw new Error('expected an overlay');
      expect(result.tooltip.compendium).toEqual(wins === 'live' ? published : mine);
      expect(result.tooltip.text.en?.text).toBe('New');
      expect(result.unpublished).not.toContain('compendium');
      expect(result.changed).toEqual(changedFields(base, next));
    });
  });

  it('merges associations with merge3 rules', () => {
    const later: Tooltip = {
      ...current,
      associated: [
        { hash: 2, kind: 'related' as const },
        { hash: 1, kind: 'related' as const },
        { hash: 4, kind: 'related' as const },
      ],
    };
    const result = activate({ base: current, current: later, proposed });
    expect(result.ok && result.tooltip.associated).toEqual([
      { hash: 1, kind: 'related' as const },
      { hash: 2, kind: 'related' as const },
      { hash: 3, kind: 'related' as const },
      { hash: 4, kind: 'related' as const },
    ]);
  });
  it('legacy and bungieSnapshot follow merge3 (R17)', () => {
    const base: Tooltip = { ...current, bungieSnapshot: { description: 'd', snapshotAt: T0 } };
    const next: Tooltip = {
      ...base,
      bungieSnapshot: { description: 'e', snapshotAt: T1 },
      legacy: { uploadedBy: 'x' },
    };
    const same = activate({
      base,
      current: { ...base, bungieSnapshot: { description: 'e', snapshotAt: T2 } },
      proposed: next,
    });
    // Both sides made the same content change: merge3 keeps current's stamp.
    expect(same.ok && same.tooltip.bungieSnapshot).toEqual({ description: 'e', snapshotAt: T2 });
    expect(same.ok && same.tooltip.legacy).toEqual({ uploadedBy: 'x' });
    const other = activate({
      base,
      current: { ...base, bungieSnapshot: { description: 'f', snapshotAt: T2 } },
      proposed: next,
    });
    expect(other).toMatchObject({ ok: false, fields: ['bungieSnapshot'] });
    const legacy = activate({
      base,
      current: { ...base, legacy: { uploadedBy: 'y' } },
      proposed: next,
    });
    expect(legacy).toMatchObject({ ok: false, fields: ['legacy'] });
  });
  it('existence rule (R14)', () => {
    const created: Tooltip = { hash: 9, text: { en: entry('Brand new') }, associated: [] };
    expect(activate({ base: null, current: null, proposed: created })).toEqual({
      ok: true,
      created: true,
      tooltip: created,
      changed: ['text.en'],
    });
    expect(activate({ base: null, current: created, proposed: created })).toMatchObject({
      ok: false,
      fields: [existsField],
    });
    expect(activate({ base: current, current: null, proposed })).toMatchObject({
      ok: false,
      fields: [existsField],
    });
  });
});

describe('resolution (R4, R12)', () => {
  const later: Tooltip = {
    ...current,
    custom: { name: 'Renamed', categoryId: 'c' },
    text: {
      ...current.text,
      en: entry('Other', T2),
      de: entry('Anders', T2, { sourceUpdatedAt: T0 }),
    },
  };
  it('requires a choice for every conflicted field', () => {
    expect(resolveActivation({ base: current, current: later, proposed, choices: {} })).toEqual({
      ok: false,
      missing: ['text.en'],
    });
  });
  it('mixed English and translation changes: clean fields take the batch value', () => {
    const result = resolveActivation({
      base: current,
      current: later,
      proposed,
      choices: { 'text.en': 'current' },
    });
    expect(result).toEqual({
      ok: true,
      tooltip: {
        ...later,
        text: { ...later.text, de: proposed.text.de },
        associated: [
          { hash: 1, kind: 'related' as const },
          { hash: 2, kind: 'related' as const },
          { hash: 3, kind: 'related' as const },
        ],
      },
    });
    const upcoming = resolveActivation({
      base: current,
      current: later,
      proposed,
      choices: { 'text.en': 'upcoming' },
    });
    expect(upcoming.ok && upcoming.tooltip?.text.en).toEqual(proposed.text.en);
  });
  it('all-current choices keep current entirely', () => {
    const choices = { 'text.en': 'current', 'text.de': 'current', associated: 'current' } as const;
    expect(resolveActivation({ base: current, current: later, proposed, choices })).toEqual({
      ok: true,
      tooltip: later,
    });
  });
  it('a field that newly conflicts after RECORD needs a choice', () => {
    // The conflict file listed text.en; then current's custom name moved while the batch renames it too.
    const next: Tooltip = { ...proposed, custom: { name: 'Batch', categoryId: 'c' } };
    const result = resolveActivation({
      base: current,
      current: later,
      proposed: next,
      choices: { 'text.en': 'current' },
    });
    expect(result).toEqual({ ok: false, missing: ['custom'] });
    // Associations never conflict: merge3 merges them as sets.
    const edited: Tooltip = { ...later, associated: [{ hash: 2, kind: 'related' as const }] };
    const merged = resolveActivation({
      base: current,
      current: edited,
      proposed,
      choices: { 'text.en': 'current' },
    });
    expect(merged.ok && merged.tooltip?.associated).toEqual([
      { hash: 2, kind: 'related' as const },
      { hash: 3, kind: 'related' as const },
    ]);
  });
  it('several non-language changes', () => {
    const next: Tooltip = {
      ...proposed,
      custom: { name: 'Batch', categoryId: 'c' },
      archive: undefined,
    };
    const result = resolveActivation({
      base: current,
      current: later,
      proposed: next,
      choices: { 'text.en': 'upcoming', custom: 'upcoming' },
    });
    expect(result.ok && result.tooltip).toEqual({
      ...next,
      text: { ...next.text, it: later.text.it },
    });
  });
  it('refuses choices outside the batch-changed fields, and resolves $exists', () => {
    expect(() =>
      resolveActivation({
        base: current,
        current: later,
        proposed,
        choices: { 'text.fr': 'upcoming' },
      }),
    ).toThrow(/does not change/);
    const created: Tooltip = { hash: 9, text: { en: entry('Brand new') }, associated: [] };
    const existing: Tooltip = {
      hash: 9,
      custom: { name: 'Theirs', categoryId: 'c' },
      text: { en: entry('Someone else'), de: entry('Jemand', T0, { sourceUpdatedAt: T0 }) },
      associated: [{ hash: 4, kind: 'related' as const }],
    };
    // Base null with a current: merge against an empty base; current-only fields stay (sec MUST 1).
    expect(
      resolveActivation({ base: null, current: existing, proposed: created, choices: {} }),
    ).toEqual({ ok: false, missing: ['text.en'] });
    expect(
      resolveActivation({
        base: null,
        current: existing,
        proposed: created,
        choices: { 'text.en': 'upcoming' },
      }),
    ).toEqual({
      ok: true,
      tooltip: { ...existing, text: { ...existing.text, en: created.text.en } },
    });
    expect(
      resolveActivation({
        base: null,
        current: existing,
        proposed: created,
        choices: { 'text.en': 'current' },
      }),
    ).toEqual({ ok: true, tooltip: existing });
    expect(() =>
      resolveActivation({
        base: null,
        current: existing,
        proposed: created,
        choices: { $exists: 'upcoming' },
      }),
    ).toThrow(/No existence choice/);
    // A base whose current is gone: $exists decides.
    expect(resolveActivation({ base: current, current: null, proposed, choices: {} })).toEqual({
      ok: false,
      missing: [existsField],
    });
    expect(
      resolveActivation({
        base: current,
        current: null,
        proposed,
        choices: { $exists: 'upcoming' },
      }),
    ).toEqual({ ok: true, tooltip: proposed });
    expect(
      resolveActivation({
        base: current,
        current: null,
        proposed,
        choices: { $exists: 'current' },
      }),
    ).toEqual({ ok: true, tooltip: null });
    // Removed again by the time of resolution: creating it is the batch value.
    expect(
      resolveActivation({ base: null, current: null, proposed: created, choices: {} }),
    ).toEqual({
      ok: true,
      tooltip: created,
    });
  });
});

it.each([
  ['other markup', '<solar Scorch />', undefined],
  ['another number map', '<solar/>Scorch', { ids: [], next: 2, retired: {} }],
])('%s on the English of current keeps its revision', (_, text, numbers) => {
  // Current was reworded and set back: German is outdated, and the batch started before that.
  const de = entry('Glut', T0, { sourceUpdatedAt: T0 });
  const base: Tooltip = { ...live, text: { en: entry('<solar/>Scorch'), de } };
  const saved: Tooltip = { ...base, text: { en: entry('<solar/>Scorch', T2), de } };
  const retagged: Tooltip = { ...base, text: { en: entry(text, T0, { numbers }), de } };
  for (const result of [
    activate({ base, current: saved, proposed: retagged }),
    resolveActivation({ base, current: saved, proposed: retagged, choices: {} }),
  ]) {
    if (!result.ok || !result.tooltip) throw new Error('Expected a clean merge');
    expect(result.tooltip.text.en).toMatchObject({ text, updatedAt: T2 });
    expect(result.tooltip.text.de).toEqual(de);
  }
  // A new translation of these words in the batch is current.
  const fresh = entry('Neue Glut', T1, { sourceUpdatedAt: T0 });
  const translated = { ...retagged, text: { ...retagged.text, de: fresh } };
  expect(activate({ base, current: saved, proposed: translated })).toMatchObject({
    tooltip: { text: { de: { ...fresh, sourceUpdatedAt: T2 } } },
  });
});
