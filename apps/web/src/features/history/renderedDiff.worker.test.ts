import { afterAll, expect, it, vi } from 'vitest';
import type { MarkupGlobals } from '@clarity/core';
import { compareDiffOutput, renderedDiff, type DiffLine, type DiffSpan } from './renderedDiff';
import type { RenderedDiffReply, RenderedDiffRequest } from './renderedDiff.worker';
import { analyzeSourceOnly } from './sourceOnlyChanges';

const globals: MarkupGlobals = { variables: '', titles: '' };
const replies: RenderedDiffReply[] = [];
const waiters: (() => void)[] = [];
const scope = {
  onmessage: undefined as ((event: { data: RenderedDiffRequest }) => void) | undefined,
  postMessage(reply: RenderedDiffReply) {
    replies.push(reply);
    waiters.splice(0).forEach((wake) => wake());
  },
};
vi.stubGlobal('self', scope);
await import('./renderedDiff.worker');
afterAll(() => vi.unstubAllGlobals());

const send = (data: RenderedDiffRequest) => scope.onmessage!({ data });
const until = (done: () => boolean) =>
  new Promise<void>((resolve) => {
    const check = () => (done() ? resolve() : waiters.push(check));
    check();
  });
const of = (id: number) => replies.filter((reply) => reply.id === id);
// Hidden comment edits: every one is a source part the check must account for.
const comments = (count: number, word: string) =>
  Array.from({ length: count }, (_, i) => `// ${word} ${i}\nSame ${i}`).join('\n');
const covered = (reply?: RenderedDiffReply) =>
  reply?.sourceAnalysis?.markers.reduce((total, marker) => total + marker.hunks, 0);
const markedText = (lines: DiffLine[]) =>
  lines.flatMap((line) =>
    ((line.linesContent ?? []) as DiffSpan[])
      .filter((span) => span.diffKind)
      .map((span) => span.text),
  );

it('posts the diff first, then a complete check of every part', async () => {
  send({ id: 1, before: comments(90, 'old'), after: comments(90, 'new'), globals });
  await until(() => of(1).length === 2);
  const [diff, check] = of(1);
  expect(diff.result?.after.length).toBeGreaterThan(0);
  expect(diff.sourceAnalysis).toBeUndefined();
  expect(covered(check)).toBe(90);
  expect(Object.keys(check.sourceAnalysis!)).toEqual(['markers']);
});

it('drops a cancelled check, running or queued, and serves the next request', async () => {
  // Long enough to need several slices, so the first call yields mid-check.
  send({ id: 2, before: comments(400, 'old'), after: comments(400, 'new'), globals });
  send({ id: 3, before: 'Queued old', after: 'Queued new', globals });
  expect(of(2).map((reply) => Object.keys(reply))).toEqual([['id', 'result']]);
  send({ cancel: 2 });
  send({ cancel: 3 });
  send({ id: 4, before: comments(5, 'old'), after: comments(5, 'new'), globals });
  await until(() => of(4).length === 2);
  expect(covered(of(4)[1])).toBe(5);
  expect(of(2)).toHaveLength(1);
  expect(of(3)).toHaveLength(0);
});

// Adhesive Ordnance (3252937884), saved revisions 8a3dacf8 and ddaa20a4.
const adhesiveOrdnance = `Picking up an Ammo Brick chambers a round from thin air and causes your next shot to attach a Sticky Bomb on impact.

Sticky Bomb detonates after 0.8 seconds, dealing up to <pve (varying) /> <enhanced/><pvp [\${70+#d}] /> <kinetic Kinetic /> damage and Exhausting targets in a 6 meter radius. Damage falls off to 50% at the edge of the radius.

Base damage dealt against PvE Combatants:
• Hand Cannons and Scout Rifles: {{766}{843}}
• Sniper Rifles: {{1044}{1149}}

Sticky Bombs inherit the weapon's <link Combatant Damage Scaling [#CombatantScaling] /> and count as <kinetic Kinetic /> weapon damage.

enhanced (
var d = 7
<enhanced/> Increases Sticky Bomb damage.
)`;
const adhesiveGlobals = {
  ...globals,
  variables: 'var e = 🡅\nvar CombatantScaling = https://url.d2clarity.com/combatant-scaling',
};
const changedDamage = adhesiveOrdnance.replace(
  'Sticky Bomb damage.',
  'Sticky Bomb damage by ~10%.',
);

it.each([
  {
    id: 5,
    name: 'the reported Enhanced edit',
    before: adhesiveOrdnance,
    after: changedDamage,
    enhancedChanged: true,
    markerKinds: [],
  },
  {
    id: 6,
    name: 'an unused declaration in the Enhanced block',
    before: adhesiveOrdnance,
    after: adhesiveOrdnance.replace('var d = 7', 'var d = 7\nvar unused = 1'),
    enhancedChanged: false,
    markerKinds: ['enhanced'],
  },
  {
    id: 7,
    name: 'the reported Enhanced edit and an independent comment',
    before: `${adhesiveOrdnance}\n// Previous note`,
    after: `${changedDamage}\n// Current note`,
    enhancedChanged: true,
    markerKinds: ['comment'],
  },
  {
    id: 8,
    name: 'the Enhanced edit and an equivalent variable rename elsewhere',
    before: `${adhesiveOrdnance.replace('Sticky Bombs inherit', '#old inherit')}\n\nvar old = Sticky Bombs`,
    after: `${changedDamage.replace('Sticky Bombs inherit', '#new inherit')}\n\nvar new = Sticky Bombs`,
    enhancedChanged: true,
    markerKinds: ['source', 'variable'],
  },
  {
    id: 10,
    name: 'the Enhanced edit and an independent comment inside its block',
    before: adhesiveOrdnance.replace('var d = 7', 'var d = 7\n// Previous note'),
    after: changedDamage.replace('var d = 7', 'var d = 7\n// Current note'),
    enhancedChanged: true,
    markerKinds: ['comment'],
  },
  {
    id: 11,
    name: 'the Enhanced edit and a newly inserted comment inside its block',
    before: adhesiveOrdnance,
    after: changedDamage.replace('var d = 7', 'var d = 7\n// Current note'),
    enhancedChanged: true,
    markerKinds: ['comment'],
  },
])('accounts for $name in worker and synchronous analysis', async (test) => {
  const { id, before, after, enhancedChanged, markerKinds } = test;
  send({ id, before, after, globals: adhesiveGlobals });
  await until(() => of(id).length === 2);
  const [diff, check] = of(id);
  expect(diff.result?.output).toEqual({
    base: false,
    enhanced: enhancedChanged,
    variantsDiffer: true,
  });
  if (enhancedChanged) {
    expect(markedText(diff.result!.enhanced!.before)).toEqual(['damage.']);
    expect(markedText(diff.result!.enhanced!.after)).toEqual(['damage by ~10%.']);
  }
  const sync = analyzeSourceOnly(
    before,
    after,
    adhesiveGlobals,
    renderedDiff(before, after, adhesiveGlobals),
  );
  expect(check.sourceAnalysis).toEqual(sync);
  expect(sync.markers.flatMap((marker) => marker.parts.map((part) => part.kind))).toEqual(
    markerKinds,
  );
});

let nextId = 12;
async function checkComparison(before: string, after: string, context = globals) {
  const id = nextId++;
  send({ id, before, after, globals: context });
  await until(() => of(id).length === 2);
  const [diff, check] = of(id);
  const sync = analyzeSourceOnly(before, after, context, renderedDiff(before, after, context));
  expect(check.sourceAnalysis).toEqual(sync);
  expect(sync.markers).toHaveLength(1);
  const [marker] = sync.markers;
  const old = marker.parts.map(({ from, to }) => before.slice(from, to)).filter(Boolean);
  const next = marker.parts
    .map(({ nextFrom, nextTo }) => after.slice(nextFrom, nextTo))
    .filter(Boolean);
  return { diff: diff.result!, marker, old, next };
}

const withNote = (source: string, note: string) => source.replace('\n)', `${note}\n)`);
it.each([
  ['standalone', '\n// Previous note', '', 14, 13],
  ['inline', ' // Previous note', '', 13, 13],
  ['inline replacement', ' // Previous note', ' // Current note', 13, 13],
] as const)(
  'keeps both raw halves of the %s note in both directions',
  async (_label, a, b, aLine, bLine) => {
    const old = withNote(adhesiveOrdnance, a);
    const next = withNote(changedDamage, b);
    for (const [before, after, beforeNote, afterNote, previous, current, removed, added] of [
      [old, next, a, b, aLine, bLine, 'damage.', 'damage by ~10%.'],
      [next, old, b, a, bLine, aLine, 'damage by ~10%.', 'damage.'],
    ] as const) {
      const checked = await checkComparison(before, after, adhesiveGlobals);
      expect(checked.diff.output).toEqual({ base: false, enhanced: true, variantsDiffer: true });
      expect(markedText(checked.diff.enhanced!.before)).toEqual([removed]);
      expect(markedText(checked.diff.enhanced!.after)).toEqual([added]);
      expect(checked.marker).toMatchObject({
        position: 9,
        previous: [previous, previous],
        current: [current, current],
      });
      expect(checked.marker.parts.every(({ kind }) => kind === 'comment')).toBe(true);
      expect(checked.old).toEqual(beforeNote ? [beforeNote] : []);
      expect(checked.next).toEqual(afterNote ? [afterNote] : []);
    }
  },
);

it('keeps the Base separator with the comment in both directions', async () => {
  const plain = 'Sticky Bombs attach on impact.\nDrains targets.';
  const annotated = 'Sticky Bombs attach on impact.\n// Current note\nWeakens targets.';
  for (const [before, after, old, next, previous, current, removed, added] of [
    [plain, annotated, '\n', '\n// Current note\n', 1, 2, 'Drains', 'Weakens'],
    [annotated, plain, '\n// Current note\n', '\n', 2, 1, 'Weakens', 'Drains'],
  ] as const) {
    const checked = await checkComparison(before, after);
    expect(markedText(checked.diff.before)).toEqual([removed]);
    expect(markedText(checked.diff.after)).toEqual([added]);
    expect(checked.marker).toMatchObject({
      position: 0,
      previous: [previous, previous],
      current: [current, current],
    });
    expect(checked.old).toEqual([old]);
    expect(checked.next).toEqual([next]);
    expect(checked.marker.parts).toHaveLength(1);
    const [part] = checked.marker.parts;
    expect(part.kind).toBe('comment');
    const applied = before.slice(0, part.from) + next + before.slice(part.to);
    const undone = after.slice(0, part.nextFrom) + old + after.slice(part.nextTo);
    expect(compareDiffOutput(before, applied, globals).base).toBe(false);
    expect(compareDiffOutput(after, undone, globals).base).toBe(false);
  }
});

const baseText = 'Sticky Bombs attach on impact.';
const enhanced = (body: string) => `${baseText}\n\nenhanced (\n${body}\n)`;
it('keeps an inline note when an Enhanced variable changes value', async () => {
  const line = 'Increases Sticky Bomb damage by #amount.';
  const old = enhanced(`${line}\nvar amount = 7% // Previous note`);
  const next = enhanced(`${line}\nvar amount = 10% // Current note`);
  for (const [before, after, beforeNote, afterNote, removed, added] of [
    [old, next, ' // Previous note', ' // Current note', '7%', '10%'],
    [next, old, ' // Current note', ' // Previous note', '10%', '7%'],
  ] as const) {
    const checked = await checkComparison(before, after);
    expect(checked.diff.output).toEqual({ base: false, enhanced: true, variantsDiffer: true });
    expect(markedText(checked.diff.enhanced!.before)).toEqual([removed]);
    expect(markedText(checked.diff.enhanced!.after)).toEqual([added]);
    expect(checked.marker).toMatchObject({ previous: [5, 5], current: [5, 5] });
    expect(checked.marker.parts.map(({ kind }) => kind)).toEqual(['comment']);
    expect(checked.old).toEqual([beforeNote]);
    expect(checked.next).toEqual([afterNote]);
  }
});
it('keeps an embedded note when the whole Enhanced block is added or removed', async () => {
  const text = enhanced('// Authored note\nIncreases Sticky Bomb damage.');
  const added = await checkComparison(baseText, text);
  const removed = await checkComparison(text, baseText);
  expect(markedText(added.diff.enhanced!.after)).toEqual(['Increases Sticky Bomb damage.']);
  expect(markedText(removed.diff.enhanced!.before)).toEqual(['Increases Sticky Bomb damage.']);
  expect(added.marker).toMatchObject({
    position: 1,
    previous: [1, 1],
    current: [4, 4],
    insertion: [true, false],
  });
  expect(removed.marker).toMatchObject({
    position: 0,
    previous: [4, 4],
    current: [1, 1],
    insertion: [false, true],
  });
  expect([added.old, added.next, removed.old, removed.next]).toEqual([
    [],
    ['// Authored note\n'],
    ['// Authored note\n'],
    [],
  ]);
});

it('retains the declarations of an equivalent variable rename used on the wording line', async () => {
  const before = enhanced('Increases Sticky Bomb damage by #old.\nvar old = 7%');
  const after = enhanced('Increases Sticky Bomb damage by #new and Weakens.\nvar new = 7%');
  const checked = await checkComparison(before, after);
  expect(markedText(checked.diff.enhanced!.before)).toEqual(['7%.']);
  expect(markedText(checked.diff.enhanced!.after)).toEqual(['7% and Weakens.']);
  expect(checked.old).toEqual(['\nvar old = 7%']);
  expect(checked.next).toEqual(['\nvar new = 7%']);
});

it('keeps a source-only edit when its comparison has different globals', async () => {
  const before = 'Deals #damage damage.\n// Before';
  const after = 'Deals #damage damage.\n// After';
  const previous = { ...globals, variables: 'var damage = 7' };
  const current = { ...globals, variables: 'var damage = 8' };
  send({ id: 9, before, after, globals: current, previous });
  await until(() => of(9).length === 2);
  const [diff, check] = of(9);
  expect(diff.result?.output).toEqual({ base: true, enhanced: true, variantsDiffer: false });
  expect(
    check.sourceAnalysis?.markers.flatMap((marker) => marker.parts.map((part) => part.kind)),
  ).toEqual(['comment']);
});
