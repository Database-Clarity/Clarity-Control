import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { combineDrafts } from './combine.mjs';
import {
  editorDraftIndexSchema,
  editorDraftSchema,
} from '../../apps/web/src/services/editorDrafts.ts';
import real from '../../apps/web/src/features/review/drafts/fixtures/drafts.json';

const sha = (text) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const drafts = () => new Map(real.map((draft) => [draft.hash, structuredClone(draft)]));
const index = () => ({
  schemaVersion: 1,
  hashes: real.filter((draft) => draft.basedOn === undefined).map(({ hash }) => hash),
  updates: real
    .filter((draft) => draft.basedOn !== undefined)
    .map(({ hash, basedOn, createdAt }) => ({ hash, basedOnSha: sha(basedOn), createdAt })),
});

it('packs every draft unchanged, and dates the first drafts in the index', () => {
  const result = combineDrafts(index(), drafts());
  const all = JSON.parse(result.all);
  expect(new Map(all.drafts.map((draft) => [draft.hash, draft]))).toEqual(drafts());
  for (const draft of all.drafts) editorDraftSchema.parse(draft);
  const first = real.at(-1);
  expect(editorDraftIndexSchema.parse(JSON.parse(result.index))).toEqual({
    ...index(),
    dates: { [first.hash]: first.createdAt },
  });
  // Again from its own result: nothing changes.
  expect(combineDrafts(JSON.parse(result.index), drafts())).toEqual(result);
});
it('keeps the original of a Prismatic copy', () => {
  const list = drafts();
  const first = list.get(real.at(-1).hash);
  first.copyOf = { hash: real[0].hash, text: `${first.english} More.` };
  const { drafts: all } = JSON.parse(combineDrafts(index(), list).all);
  const packed = all.find(({ hash }) => hash === first.hash);
  expect(editorDraftSchema.parse(packed).copyOf).toEqual(first.copyOf);
});
it('names every draft that does not belong to its line in the index', () => {
  const broken = drafts();
  broken.delete(real[0].hash);
  broken.get(real[1].hash).createdAt = '2026-01-01T00:00:00.000Z';
  broken.get(real[2].hash).basedOn += '!';
  broken.set(5, { ...real[3], hash: 5 });
  expect(() => combineDrafts(index(), broken)).toThrow(
    [
      `${real[0].hash}: no draft`,
      `${real[1].hash}: createdAt or basedOnSha differs from index.json`,
      `${real[2].hash}: createdAt or basedOnSha differs from index.json`,
      '5: not listed in index.json',
    ].join('\n'),
  );
});
