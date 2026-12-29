import { afterEach, expect, it, vi } from 'vitest';
import { blobSha } from '../features/ai/styleGuide';
import { byHash, prismaticCopy, realDrafts } from '../features/review/drafts/testData.testSupport';
import {
  allEditorDrafts,
  forgetEditorDrafts,
  knownDraft,
  setEditorDraftFetch,
  type EditorDraft,
} from './editorDrafts';

const update = realDrafts[0]!;
const other = realDrafts[1]!;
const first = realDrafts.at(-1)!;
/** The branch as its files; a missing one is a 404. */
let files: Record<string, unknown>;
const fetcher = vi.fn(async (path: string) =>
  path in files ? Response.json(files[path]) : new Response(null, { status: 404 }),
);
async function branch(all: readonly EditorDraft[] | undefined, single = realDrafts) {
  files = {
    'index.json': {
      schemaVersion: 1,
      hashes: [first.hash],
      dates: { [first.hash]: first.createdAt },
      updates: await Promise.all(
        single
          .filter(({ basedOn }) => basedOn !== undefined)
          .map(async ({ hash, basedOn, createdAt }) => ({
            hash,
            createdAt,
            basedOnSha: await blobSha(new TextEncoder().encode(basedOn)),
          })),
      ),
    },
    ...(all && { 'all.json': { schemaVersion: 1, drafts: all } }),
    ...Object.fromEntries(single.map((draft) => [`drafts/${draft.hash}.json`, draft])),
  };
  fetcher.mockClear();
  setEditorDraftFetch(fetcher);
}
const requests = () => fetcher.mock.calls.map(([path]) => path);
afterEach(() => setEditorDraftFetch(undefined));

it('reads every draft with two requests, and the editor then offers them without another', async () => {
  await branch(realDrafts);
  const { drafts, unread } = await allEditorDrafts();
  expect(drafts).toEqual(byHash());
  expect(unread).toEqual([]);
  expect(requests()).toEqual(['index.json', 'all.json']);
  expect(knownDraft(update.hash)).toEqual(update);
});
it('reads the single file where the copy is missing, damaged, older, or for another text', async () => {
  const [, , third, fourth] = realDrafts;
  await branch([
    { ...update, createdAt: '2026-01-01T00:00:00.000Z' },
    { ...other, basedOn: 'Another saved text' },
    { ...third!, english: '' },
    { ...first, createdAt: '2026-01-01T00:00:00.000Z' },
    ...realDrafts.slice(4, -1),
  ]);
  const { drafts, unread } = await allEditorDrafts();
  expect(drafts).toEqual(byHash());
  expect(unread).toEqual([]);
  expect(requests().slice(2).sort()).toEqual(
    [update, other, third!, fourth!, first].map(({ hash }) => `drafts/${hash}.json`).sort(),
  );
});
it('keeps the original and the question of a first draft, and drops a field it does not know', async () => {
  const copy = { ...first, copyOf: prismaticCopy.copyOf, question: 'Is it 10 or 12?' };
  await branch([...realDrafts.slice(0, -1), { ...copy, later: 1 } as EditorDraft]);
  const { drafts, unread } = await allEditorDrafts();
  // A tab from before these two fields drops them like this one, and reads the rest.
  expect(drafts.get(first.hash)).toEqual(copy);
  expect(unread).toEqual([]);
});
it('works without the combined file, and never lists a draft that the index dropped', async () => {
  await branch(undefined);
  expect((await allEditorDrafts()).drafts.size).toBe(realDrafts.length);
  await branch([...realDrafts, { ...update, hash: 77 }]);
  expect((await allEditorDrafts()).drafts.has(77)).toBe(false);
});
it('counts a draft that cannot be read, and reads a changed one again on Refresh', async () => {
  await branch(realDrafts.slice(1));
  delete files[`drafts/${update.hash}.json`];
  expect((await allEditorDrafts()).unread).toEqual([update.hash]);
  const newer = { ...update, english: 'Newer', createdAt: '2026-12-26T00:00:00.000Z' };
  const before = files;
  await branch(realDrafts, [newer, ...realDrafts.slice(1)]);
  Object.assign(before, files);
  forgetEditorDrafts();
  const again = await allEditorDrafts();
  expect(again.unread).toEqual([]);
  expect(again.drafts.get(update.hash)).toEqual(newer);
});
it('fails without the index instead of showing an empty list, and asks again', async () => {
  await branch(realDrafts);
  const index = files['index.json'];
  delete files['index.json'];
  await expect(allEditorDrafts()).rejects.toThrow('The list of drafts could not be loaded');
  files['index.json'] = index;
  expect((await allEditorDrafts()).drafts.size).toBe(realDrafts.length);
});
