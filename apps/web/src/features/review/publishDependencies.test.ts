import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  applyInactiveLive,
  enhancedPublishPairs,
  exportLegacy,
  exportWithInactiveMoves,
  mergeLivePerks,
  publishableHash,
  selectedInactiveMoves,
  type Aliases,
  type InactiveMoves,
  type Tooltip,
} from '@clarity/core';
import { Publisher } from '../../../../../scripts/publisher/publisher';
import type { EditorData } from '../../stores/data';
import { createMemoryOpStore } from '../../services/publisher/opStore';
import type { PublishAnswer } from '../../services/publisher/api';
import type { PendingTooltip } from './model';
import { ChangesNeeded, planReviewedPublish } from './publishAction';
import { publishDependencies } from './publishDependencies';
import { publishDriver } from './publisher';
import { PublishDriver, publishChunks, type PublishApi } from './publishDriver';
import { usePublished } from './published';

const t = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'alice' } },
  associated: [],
});
const move = { by: 1, at: '2026-11-14T00:00:00Z' };
it.each([
  [301, 1],
  [1306, 18],
])('splits %i reviewed rows with %i removals into bounded requests', (total, removals) => {
  const removed = Array.from({ length: removals }, (_, index) => t(100 + index, 'Remove me'));
  const edited = removed.map(({ hash }) => t(hash + 100, 'No longer imports the target'));
  const unrelated = Array.from({ length: total - 2 * removals }, (_, index) =>
    t(1000 + index, 'Unrelated'),
  );
  const selected = [...removed, ...edited, ...unrelated];
  const tooltips = Object.fromEntries(selected.map((tooltip) => [tooltip.hash, tooltip]));
  const moves = Object.fromEntries(
    removed.map(({ hash }) => [hash, { by: 1, at: '2026-11-14T00:00:00Z' }]),
  );
  const published = Object.fromEntries(
    edited.map(({ hash }) => [hash, t(hash, `import main from ${hash - 100}`)]),
  );
  const deps = publishDependencies(tooltips, {}, new Set(selected.map((t) => t.hash)), selected, {
    moves,
    published,
  });
  const chunks = publishChunks(
    selected.map(({ hash }) => ({ hash, previous: undefined, dependencies: deps.get(hash) })),
  );
  const positions = new Map(
    chunks.flatMap((chunk, index) => chunk.map(({ hash }) => [hash, index] as const)),
  );
  expect(positions.size).toBe(total);
  expect(Math.max(...chunks.map((chunk) => chunk.length))).toBe(50);
  for (const { hash } of removed) {
    expect(deps.get(hash)).toContain(hash + 100);
    expect(positions.get(hash + 100)).toBeLessThanOrEqual(positions.get(hash)!);
  }
  for (const { hash } of unrelated) expect(deps.get(hash)).toEqual([]);
});

it('groups live alias and nested readers with the removal when the old alias is uncertain', () => {
  const moves = { 100: { by: 1, at: '2026-11-14T00:00:00Z' } };
  const target = t(100, 'Remove me');
  const aliases = { 101: { to: 100, kind: 'name' } } as const;
  const readers = Array.from({ length: 300 }, (_, index) => t(200 + index, 'Repaired'));
  const selected = [target, ...readers];
  const old = Object.fromEntries(
    readers.map(({ hash }) => [hash, t(hash, `import main from ${hash === 200 ? 101 : 200}`)]),
  );
  const deps = publishDependencies(
    Object.fromEntries(selected.map((tooltip) => [tooltip.hash, tooltip])),
    aliases,
    new Set(selected.map((t) => t.hash)),
    selected,
    { moves, published: old },
  );
  const chunks = publishChunks(
    selected.map(({ hash }) => ({ hash, previous: undefined, dependencies: deps.get(hash) })),
  );
  expect(chunks.map((chunk) => chunk.length)).toEqual([301]);
  const tooltips = new Map(selected.map((tooltip) => [tooltip.hash, tooltip]));
  const initial = exportLegacy([target, ...Object.values(old)], 0, undefined, aliases);
  const apply = (live: Record<string, unknown>, hashes: number[]) => {
    const entries = exportLegacy(
      hashes.filter((hash) => hash !== 100).map((hash) => tooltips.get(hash)!),
      0,
      undefined,
      aliases,
    );
    return applyInactiveLive(mergeLivePerks(live, entries), moves, hashes, aliases, live);
  };
  expect(() => apply(initial, [100])).toThrow(/imports inactive/);
  const final = chunks.reduce<Record<string, unknown>>(
    (live, chunk) =>
      apply(
        live,
        chunk.map(({ hash }) => hash),
      ),
    initial,
  );
  expect(final).toEqual(
    apply(
      initial,
      selected.map(({ hash }) => hash),
    ),
  );
});

it.each([undefined, 103])(
  'publishes a selected repair before removal when the old alias now points to %s',
  (newTarget) => {
    const target = t(100, 'Remove me');
    const oldReader = {
      ...t(300, 'Reader'),
      associated: [{ hash: 101, kind: 'related' as const }],
    };
    const repair = t(300, 'Repaired');
    const filler = Array.from({ length: 50 }, (_, index) => t(200 + index, 'Filler'));
    const selected = [target, ...filler, repair];
    const saved = Object.fromEntries(selected.map((tooltip) => [tooltip.hash, tooltip]));
    const aliases: Aliases = newTarget ? { 101: { to: newTarget, kind: 'frame' } } : {};
    const moves = { 100: { by: 1, at: '2026-11-14T00:00:00Z' } };
    const deps = publishDependencies(
      saved,
      aliases,
      new Set(selected.map((t) => t.hash)),
      selected,
      {
        moves,
        published: { 100: target, 300: oldReader },
      },
    );
    const chunks = publishChunks(
      selected.map(({ hash }) => ({
        hash,
        previous: undefined,
        dependencies: deps.get(hash),
        removal: hash === 100,
      })),
    );
    const live = exportLegacy([target, ...filler, oldReader], 0, undefined, {
      101: { to: 100, kind: 'frame' },
    });
    function apply(previous: Record<string, unknown>, hashes: number[]) {
      const entries = exportLegacy(
        hashes.filter((hash) => hash !== 100).map((hash) => saved[hash]!),
        0,
        undefined,
        aliases,
      );
      return applyInactiveLive(mergeLivePerks(previous, entries), moves, hashes, aliases, previous);
    }
    expect(() => apply(live, [100])).toThrow(/associates inactive/);
    expect(chunks.find((chunk) => chunk.some(({ hash }) => hash === 100))).toContainEqual(
      expect.objectContaining({ hash: 300 }),
    );
    expect(
      chunks.reduce<Record<string, unknown>>(
        (previous, chunk) =>
          apply(
            previous,
            chunk.map(({ hash }) => hash),
          ),
        live,
      ),
    ).toEqual(
      apply(
        live,
        selected.map(({ hash }) => hash),
      ),
    );
  },
);

it('waits for comparison states and splits 501 independent removals once ready', () => {
  const rows = Array.from({ length: 501 }, (_, index) => t(100 + index, 'Independent'));
  const entries = rows.map((tooltip) => ({
    tooltip,
    name: `Tooltip ${tooltip.hash}`,
    inactiveChange: 'remove',
    pushed: 'old',
  })) as PendingTooltip[];
  const data = {
    aliases: {},
    bundle: {
      tooltips: Object.fromEntries(rows.map((tooltip) => [tooltip.hash, tooltip])),
      inactiveMoves: Object.fromEntries(
        rows.map(({ hash }) => [hash, { by: 1, at: '2026-11-14T00:00:00Z' }]),
      ),
      pushed: Object.fromEntries(rows.map(({ hash }) => [hash, 'old'])),
    },
  } as EditorData;
  const before = usePublished.getState().byHash;
  try {
    usePublished.setState({ byHash: {} });
    expect(() => planReviewedPublish(entries, entries, data)).toThrow(
      'Wait for the published versions to load, then publish again.',
    );
    usePublished.setState({
      byHash: { 100: { marker: 'old', status: 'error', error: 'Offline' } },
    });
    expect(() => planReviewedPublish(entries, entries, data)).toThrow('Refresh Review to retry');
    usePublished.setState({ byHash: { 100: { marker: 'old', status: 'missing' } } });
    expect(() => planReviewedPublish(entries, entries, data)).toThrow('could not be recovered');
    usePublished.setState({
      byHash: Object.fromEntries(
        rows.map((tooltip) => [tooltip.hash, { marker: 'old', status: 'ready', tooltip }]),
      ),
    });
    expect(
      publishChunks(planReviewedPublish(entries, entries, data)).map((chunk) => chunk.length),
    ).toEqual([50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 1]);
  } finally {
    usePublished.setState({ byHash: before });
  }
});

function reviewInputs(
  rows: Tooltip[],
  archived: Tooltip[],
  aliases: Aliases,
  inactiveMoves: InactiveMoves,
  options: { loading?: number; restored?: ReadonlySet<number> } = {},
) {
  const pushed = Object.fromEntries(archived.map(({ hash }) => [hash, 'old']));
  const entries = rows.map((tooltip) => ({
    tooltip,
    name: `Tooltip ${tooltip.hash}`,
    pushed: pushed[tooltip.hash],
    inactiveChange: inactiveMoves[tooltip.hash]
      ? 'remove'
      : options.restored?.has(tooltip.hash)
        ? 'restore'
        : undefined,
    inactiveAliases: Object.keys(inactiveMoves)
      .map(Number)
      .filter((hash) => aliases[hash]?.to === tooltip.hash),
  })) as PendingTooltip[];
  const data = {
    aliases,
    bundle: {
      tooltips: Object.fromEntries(rows.map((tooltip) => [tooltip.hash, tooltip])),
      pushed,
      inactiveMoves,
    },
  } as EditorData;
  const before = usePublished.getState().byHash;
  try {
    usePublished.setState({
      byHash: Object.fromEntries(
        archived.map((tooltip) => [
          tooltip.hash,
          tooltip.hash === options.loading
            ? { status: 'loading', marker: 'old' }
            : { status: 'ready', marker: 'old', tooltip },
        ]),
      ),
    });
    return planReviewedPublish(entries, entries, data);
  } finally {
    usePublished.setState({ byHash: before });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});
const reviewPlan = (...args: Parameters<typeof reviewInputs>) =>
  publishChunks(reviewInputs(...args)).map((chunk) => chunk.map(({ hash }) => hash));

it('keeps a possible live reader with a removal even when the saved alias points to a retained row', async () => {
  const rows = Array.from({ length: 60 }, (_, index) => ({
    ...t(1000 + index, 'Reader'),
    associated: [{ hash: 901, kind: 'related' as const }],
  }));
  const retained = t(900, 'Retained target');
  const aliases = { 901: { to: retained.hash, kind: 'frame' } } as const;
  const moves = Object.fromEntries(rows.map(({ hash }) => [hash, move]));
  const reader = rows[59]!;
  const target = rows[0]!;
  const oldAliases = { 901: { to: target.hash, kind: 'frame' } } as const;
  // The same archived tooltip and marker can export two different associations.
  expect(await publishableHash(reader, oldAliases)).toBe(await publishableHash(reader, aliases));
  const stable = exportLegacy([retained, ...rows], 0, undefined, aliases);
  const retargeted = mergeLivePerks(stable, exportLegacy([reader], 0, undefined, oldAliases));
  expect(stable[reader.hash]).toHaveProperty('associated', [retained.hash]);
  expect(retargeted[reader.hash]).toHaveProperty('associated', [target.hash]);
  expect(() => applyInactiveLive(retargeted, moves, [target.hash], aliases)).toThrow(
    /associates inactive/,
  );
  const chunks = reviewPlan(rows, rows, aliases, moves);
  expect(chunks.map((chunk) => chunk.length)).toEqual([60]);
  for (const live of [stable, retargeted])
    expect(
      chunks.reduce((state, hashes) => applyInactiveLive(state, moves, hashes, aliases), live),
    ).toEqual(
      applyInactiveLive(
        live,
        moves,
        rows.map(({ hash }) => hash),
        aliases,
      ),
    );
});

it.each([true, false])(
  'names an over-limit group before confirmation (ambiguous = %s)',
  (ambiguous) => {
    const rows = Array.from({ length: 501 }, (_, index) => ({
      ...t(1000 + index, 'Reader'),
      associated: [
        { hash: ambiguous ? 901 : 1000 + ((index + 1) % 501), kind: 'related' as const },
      ],
    }));
    const moves = Object.fromEntries(rows.map(({ hash }) => [hash, move]));
    // One whole request needs no split: the group plans as it is.
    expect(reviewInputs(rows, rows, { 901: { to: 900, kind: 'frame' } }, moves)).toHaveLength(501);
    // Parts (a selection beyond one request, or the driver without whole requests) cannot split it.
    vi.spyOn(publishDriver, 'whole', 'get').mockReturnValue(false);
    expect(() => reviewPlan(rows, rows, { 901: { to: 900, kind: 'frame' } }, moves)).toThrow(
      /cannot safely split.*500 tooltip languages per request.*501 tooltip languages.*Tooltip 1000.*Tooltip 1500/,
    );
  },
);

it('reports each over-limit group with its own count and names', () => {
  vi.spyOn(publishDriver, 'whole', 'get').mockReturnValue(false);
  const rows = [1000, 2000].flatMap((start) =>
    Array.from({ length: 501 }, (_, i) => ({
      ...t(start + i, 'Reader'),
      associated: [{ hash: start + ((i + 1) % 501), kind: 'related' as const }],
    })),
  );
  expect(() => reviewPlan(rows, [], {}, {})).toThrow(
    /group requiring 501 tooltip languages includes Tooltip 1000.*group requiring 501 tooltip languages includes Tooltip 2000/,
  );
});

it('does not treat archived text for a removed row as live during a restore', () => {
  const target = t(100, 'Remove me');
  const rows = Array.from({ length: 500 }, (_, i) => t(200 + i, 'Restored'));
  const old = rows.map((tooltip) => ({
    ...tooltip,
    associated: [{ hash: target.hash, kind: 'related' as const }],
  }));
  const moves = { 100: move };
  const selected = [target, ...rows];
  const chunks = reviewPlan(selected, [target, ...old], {}, moves, {
    loading: rows[0]!.hash,
    restored: new Set(rows.map(({ hash }) => hash)),
  });
  expect(chunks.map((chunk) => chunk.length)).toEqual([...Array<number>(10).fill(50), 1]);
  const initial = exportLegacy([target], 0);
  const apply = (live: Record<string, unknown>, hashes: number[]) => {
    const entries = exportLegacy(
      rows.filter(({ hash }) => hashes.includes(hash)),
      0,
    );
    return applyInactiveLive(mergeLivePerks(live, entries), moves, hashes, {}, live);
  };
  expect(chunks.reduce(apply, initial)).toEqual(
    apply(
      initial,
      selected.map(({ hash }) => hash),
    ),
  );
});

it('waits for a repair comparison when an active dependency would pull a stub removal ahead', () => {
  const user = {
    ...t(10, 'Uses canonical'),
    associated: [{ hash: 100, kind: 'related' as const }],
  };
  const owner = t(100, 'Still active');
  const oldReader = t(900, 'import main from 101');
  const repair = t(900, 'Repaired');
  const filler = Array.from({ length: 50 }, (_, index) => t(200 + index, 'Unrelated'));
  const selected = [user, owner, repair, ...filler];
  const aliases = { 101: { to: 100, kind: 'name' } } as const;
  const moves = { 101: move };
  const archived = [owner, oldReader, ...filler];
  expect(() => reviewPlan(selected, archived, aliases, moves, { loading: 900 })).toThrow(
    'Wait for the published versions to load',
  );
  const initial = exportLegacy(archived, 0, undefined, aliases);
  const apply = (previous: Record<string, unknown>, hashes: number[]) => {
    const entries = exportLegacy(
      selected.filter(({ hash }) => hashes.includes(hash)),
      0,
      undefined,
      aliases,
    );
    return applyInactiveLive(mergeLivePerks(previous, entries), moves, hashes, aliases, previous);
  };
  expect(() => apply(initial, [10, 100])).toThrow(/Tooltip 900 imports inactive tooltip 100/);
  const expected = apply(
    initial,
    selected.map(({ hash }) => hash),
  );
  expect(reviewPlan(selected, archived, aliases, moves).reduce(apply, initial)).toEqual(expected);
  const markerless = reviewPlan(selected, [owner, ...filler], aliases, moves);
  expect(markerless.reduce(apply, initial)).toEqual(expected);
});

it.each([
  [false, 60, 100, 'visible'],
  [true, 60, 100, 'visible'],
  [true, 900, 60, 'visible'],
  [true, 900, 60, 'hidden'],
  [true, 900, 60, 'historical alias'],
  [true, 900, 60, 'no marker'],
] as const)(
  'publishes an export rename with its reader (removal %s, reader %i, source %i, %s)',
  async (withRemoval, readerHash, sourceHash, variant) => {
    const filler = Array.from({ length: 49 }, (_, index) => t(200 + index, 'New filler'));
    const source = t(sourceHash, 'Visible source\nexport New (\nNew text\n)');
    const read = (name: string, hash: number) =>
      variant === 'hidden'
        ? `Visible reader\nexport hidden Hidden (\nimport ${name} from ${hash}\n)`
        : `import ${name} from ${hash}`;
    const oldHash = variant === 'historical alias' ? 601 : sourceHash;
    const liveAliases: Aliases =
      oldHash !== sourceHash ? { [oldHash]: { kind: 'frame', to: sourceHash } } : {};
    const reader = {
      ...t(readerHash, read('New', sourceHash)),
      associated: [
        { hash: sourceHash, kind: 'related' as const },
        ...filler.map(({ hash }) => ({ hash, kind: 'related' as const })),
      ],
    };
    const removal = withRemoval ? [t(300, 'Independent removal')] : [];
    const moves = (withRemoval ? { 300: move } : {}) as InactiveMoves;
    const saved = [reader, source, ...filler, ...removal];
    const archived = [
      t(readerHash, read('Old', oldHash)),
      t(sourceHash, 'Visible source\nexport Old (\nOld text\n)'),
      ...filler.map(({ hash }) => t(hash, 'Old filler')),
      ...removal,
    ];
    const initial = JSON.stringify({
      perks: exportLegacy([t(1, ''), t(2, ''), t(3, ''), ...archived], 0, undefined, liveAliases),
      databaseSettings: {},
    });
    let live = initial;
    const liveSnapshots = new Map<string, string>();
    const publisher = Object.assign(Object.create(Publisher.prototype), {
      git: {
        tree: (commit: string) =>
          liveSnapshots.has(commit) ? { 'liveDescriptions.json': commit } : {},
        blob: (oid: string) => liveSnapshots.get(oid),
      },
      options: { publisherSha: 'a'.repeat(40), publisherDigest: 'b'.repeat(64) },
      aliasesAt: () => ({}),
      movesAt: () => moves,
      pickRecomputeAt: () => undefined,
    }) as Publisher;
    function merge(hashes: number[]) {
      const rows = saved.filter(({ hash }) => hashes.includes(hash));
      const parent = createHash('sha1').update(live).digest('hex');
      liveSnapshots.set(parent, live);
      return publisher.merge(parent, {
        changed: hashes,
        entries: hashes.map((hash) => ({ hash })),
        sourceCommit: 'source',
        exported: exportWithInactiveMoves(
          rows,
          0,
          undefined,
          {},
          selectedInactiveMoves(moves, hashes, {}),
        ),
        now: 500,
        requester: { login: 'alice' },
      } as Parameters<Publisher['merge']>[1]).bytes;
    }

    expect(() => merge([sourceHash])).toThrow(`Missing export Old from ${oldHash}`);
    expect(() => merge([readerHash])).toThrow(`Missing export New from ${sourceHash}`);
    const expected = merge(saved.map(({ hash }) => hash));
    if (variant === 'visible') {
      for (const hashes of reviewPlan(saved, archived, {}, moves)) live = merge(hashes);
    } else {
      const compared = archived.filter(
        ({ hash }) => variant !== 'no marker' || hash !== readerHash,
      );
      const inputs = reviewInputs(saved, compared, {}, moves).map((input) => ({
        ...input,
        digest: String(input.hash).padStart(64, '0'),
      }));
      const receipts = new Map<string, PublishAnswer>();
      const queued: Parameters<PublishApi['post']>[0][] = [];
      let now = Date.now();
      const driver = new PublishDriver({
        store: createMemoryOpStore(),
        api: {
          postTranslations: () => Promise.reject(new Error('unused')),
          translationStatus: () => Promise.reject(new Error('unused')),
          async post(body) {
            if (!receipts.has(body.opId) && !queued.some((part) => part.opId === body.opId))
              queued.push(body);
            return receipts.get(body.opId) ?? { status: 'pending' };
          },
          async status(opId) {
            return receipts.get(opId)?.status ?? 'pending';
          },
          async kick() {},
        },
        now: () => now,
        setTimer: () => undefined,
        clearTimer: () => undefined,
        visible: () => true,
        broadcast: () => undefined,
        acknowledge: () => undefined,
      });
      await driver.start('1');
      try {
        await driver.create(inputs);
        await vi.waitFor(() => expect(queued).toHaveLength(2));
        const first = queued.splice(0);
        for (const { opId, hashes } of first)
          expect(() => {
            try {
              merge(hashes);
            } catch (error) {
              receipts.set(opId, { status: 'rejected', refusal: (error as Error).message });
              throw error;
            }
          }).toThrow(/Missing export/);
        now += 10_000;
        await driver.refresh();
        expect(queued).toHaveLength(1);
        const retry = queued[0]!;
        expect(first.map(({ opId }) => opId)).not.toContain(retry.opId);
        expect(retry.expected).toEqual(Object.assign({}, ...first.map(({ expected }) => expected)));
        live = merge(retry.hashes);
        receipts.set(retry.opId, { status: 'done' });
        now += 10_000;
        await driver.refresh();
      } finally {
        driver.stop();
      }
    }
    expect(live).toBe(expected);
  },
);

it('observes exact, nested, alias, and cyclic imports through the real resolver', () => {
  const tooltips = Object.fromEntries(
    [
      t(1209885908, 'import main from 2152442764'),
      t(2152442764, 'import main from 300'),
      t(300, 'Resolved'),
      t(400, 'import main from 500'),
      t(500, 'import main from 400'),
    ].map((t) => [t.hash, t]),
  );
  const pending = new Set(Object.values(tooltips).map((t) => t.hash));
  const deps = publishDependencies(tooltips, {}, pending, Object.values(tooltips));
  expect(deps.get(1209885908)).toContain(2152442764);
  expect(deps.get(1209885908)).toContain(300);
  expect(deps.get(400)).toContain(500);
  const alias = t(600, 'import main from 700');
  expect(
    publishDependencies({ ...tooltips, 600: alias }, { 700: { to: 300, kind: 'name' } }, pending, [
      alias,
    ]).get(600),
  ).toContain(300);
});
it('observes pending imports inside an authored global title', () => {
  const consumer = t(100, '<title Info [Tip] />');
  const titles = t(3, 'title Tip (\nimport main from 200\n)');
  const target = t(200, 'Resolved');
  const deps = publishDependencies(
    { 100: consumer, 3: titles, 200: target },
    {},
    new Set([3, 200]),
    [consumer],
  );
  expect(deps.get(100)).toContain(200);
});

it('requires a pending dependency for a concrete numeric import', () => {
  const independent = t(100, 'Plain text');
  const importer = t(200, 'import main from 99');
  const tooltips = { 99: t(99, 'Export source'), 100: independent, 200: importer };
  const deps = publishDependencies(tooltips, {}, new Set([99]), [independent, importer]);
  expect(deps.get(100)).toEqual([]);
  expect(deps.get(200)).toEqual([99]);
});

/**
 * What a publish of the first change still needs, with the reasons of those that cannot be included.
 * A list links to other tooltips: a publish needs those, and each of them needs its own.
 */
function neededBy(
  texts: Record<number, string | number[]>,
  overrides: Record<number, Partial<PendingTooltip>> = {},
  inFlight: ReadonlySet<number> = new Set(),
) {
  const entries = Object.entries(texts).map(([hash, text]) => ({
    tooltip:
      typeof text === 'string'
        ? t(Number(hash), text)
        : {
            ...t(Number(hash), 'Saved'),
            associated: text.map((to) => ({ hash: to, kind: 'related' as const })),
          },
    name: `Tooltip ${hash}`,
    savedVersion: 'saved',
    ...overrides[Number(hash)],
  })) as PendingTooltip[];
  const data = {
    aliases: {},
    bundle: {
      tooltips: Object.fromEntries(entries.map(({ tooltip }) => [tooltip.hash, tooltip])),
      pushed: {},
    },
  } as unknown as EditorData;
  try {
    planReviewedPublish(entries.slice(0, 1), entries, data, inFlight);
  } catch (reason) {
    if (reason instanceof ChangesNeeded)
      return { hashes: reason.needed.map(({ hash }) => hash), message: reason.message };
    throw reason;
  }
}

it('names everything a chain of changes needs at once, and nothing else', () => {
  // 10 needs 11, 11 needs 12 and so on, in a circle; 50 waits too, but nobody needs it.
  const chain = (length: number) =>
    Object.fromEntries(
      Array.from({ length }, (_, index) => [10 + index, [10 + ((index + 1) % length)]]),
    );
  expect(neededBy({ ...chain(4), 50: 'Unrelated' })).toEqual({
    hashes: [11, 12, 13],
    message: 'Include Tooltip 11, Tooltip 12, and Tooltip 13 before publishing.',
  });
  const long = neededBy(chain(20))!;
  expect(long.hashes).toHaveLength(19);
  expect(long.message).toContain('Tooltip 20, and 9 more before publishing.');
  // Two changes of one name are told apart.
  expect(
    neededBy(chain(3), { 11: { name: 'Banner of War' }, 12: { name: 'Banner of War' } })?.message,
  ).toBe('Include Banner of War (11) and Banner of War (12) before publishing.');
});

it('names a needed change that cannot be included with its reason, and leaves it out', () => {
  const texts = {
    10: [11, 12],
    11: 'Saved',
    12: [13],
    13: 'Saved',
  };
  expect(neededBy(texts, { 12: { unpublishable: 'It is on hold' } })).toEqual({
    hashes: [11],
    message:
      "Include Tooltip 11 before publishing. Tooltip 12 must publish too, but can't be included yet. It is on hold.",
  });
  expect(neededBy({ 10: 'import main from 11', 11: 'Saved' }, {}, new Set([11]))).toEqual({
    hashes: [],
    message:
      "Tooltip 11 must publish too, but can't be included yet. It is being published. Publish again once that is live.",
  });
});

it('needs both halves of a base and enhanced pair, or neither', () => {
  const { base, enhanced, name, movedBlock } = enhancedPublishPairs[0];
  const texts = {
    10: `import main from ${base}`,
    [base]: `Base\n\n${movedBlock}`,
    [enhanced]: `import main from ${base}`,
  };
  expect(neededBy(texts)?.hashes.sort()).toEqual([base, enhanced].sort());
  const held = neededBy(texts, { [enhanced]: { unpublishable: 'It is on hold.' } })!;
  expect(held.hashes).toEqual([]);
  expect(held.message).toContain(`${name} (base) and ${name} (enhanced) must publish together.`);
  expect(held.message).toContain('It is on hold.');
});
