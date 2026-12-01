import { afterAll, expect, it, vi } from 'vitest';
import type { MarkupGlobals } from '@clarity/core';
import { renderedDiff, type DiffSpan } from './renderedDiff';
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
    const changed = (lines: NonNullable<typeof diff.result>['after']) =>
      lines.flatMap((line) =>
        ((line.linesContent ?? []) as DiffSpan[])
          .filter((span) => span.diffKind)
          .map((span) => span.text),
      );
    expect(changed(diff.result!.enhanced!.before)).toEqual(['damage.']);
    expect(changed(diff.result!.enhanced!.after)).toEqual(['damage by ~10%.']);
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
