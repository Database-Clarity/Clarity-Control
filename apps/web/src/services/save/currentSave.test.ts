import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { clearSavedOverlay } from '../../stores/savedOverlay';
import * as storage from '../draftStorage';
import type { Change } from '../api';
import { saveChunks } from './chunks';
import { saveCurrent } from './currentSave';
import { atomicSave } from './atomicSave';
import { editorData, english } from './fixtures.testSupport';
import { combinedDraftBase } from './openReview';
import { fitsSaveRequest, metadataOnly, saveChangeCost, saveRequestLimits } from './requestSize';
import * as staged from './stagedCurrentSave';
import { reviewSaveChanges, useSaveState } from './state';

const post = vi.hoisted(() => vi.fn());
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  apiUrl: '',
  save: post,
}));
vi.mock('./atomicSave', async (original) => ({
  ...(await original<typeof import('./atomicSave')>()),
  atomicSave: vi.fn(),
}));
const atomicPost = vi.mocked(atomicSave);
vi.mock('../apiAuth', async (original) => ({
  ...(await original<object>()),
  apiRequest: (path: string, init: RequestInit) => fetch(`https://worker.test${path}`, init),
}));
vi.mock('./validationWorker', async () => {
  const { saveChunks } = await import('./chunks');
  return { requestSaveChunks: saveChunks };
});

const makeTooltip = (hash: number, text = 'Description'): Tooltip => ({
  hash,
  associated: [],
  text: { en: { ...english, text } },
});
const real = JSON.parse(
  gunzipSync(
    readFileSync(
      new URL('../../../../../packages/core/src/numbers/fixtures/english.json.gz', import.meta.url),
    ),
  ).toString('utf8'),
).english as { hash: number; text: string }[];
const catalogue = Object.fromEntries(real.map(({ hash, text }) => [hash, makeTooltip(hash, text)]));
const target = real.find(({ hash }) => hash > 3)!.hash;
const realChanges = (count: number): Change[] =>
  Object.values(catalogue)
    .filter(({ hash }) => hash > 3 && hash !== target)
    .slice(0, count)
    .map((base) => ({
      hash: base.hash,
      base,
      next: { ...base, associated: [{ hash: target, kind: 'related' as const }] },
    }));
const loaded = () => ({
  ...editorData(),
  aliases: {},
  bundle: { ...editorData().bundle, tooltips: catalogue },
});

afterEach(() => {
  useSaveState.getState().close();
  clearSavedOverlay();
  post.mockReset();
  atomicPost.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function enhancedSave(base: Tooltip, enhanced: Tooltip, changes: Change[]) {
  const data = editorData();
  data.items[123] = { ...data.items[123]!, categoryId: 'weapon-perk' };
  data.items[124] = {
    ...data.items[123]!,
    hash: 124,
    baseHash: 123,
    categoryId: 'weapon-perk-enhanced',
  };
  data.bundle.tooltips = { 123: base, 124: enhanced };
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDataStore.setState({ data });
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  expect(combinedDraftBase(124, data)).toBeUndefined();
  return {
    data,
    save: () =>
      saveCurrent({
        prepared: changes,
        review: useSaveState.getState().review!,
        data,
        message: 'Update descriptions',
        noTranslationImpact: false,
        sameSession: () => true,
        accountChanged: () => false,
      }),
  };
}

it.each(['upload', 'admission'])(
  'handles recovery eligibility changing during staged %s',
  async (when) => {
    const base = makeTooltip(123, 'Base.');
    const enhanced = makeTooltip(124, 'Previously authored enhanced text.');
    // Random, so that it needs several parts even when it is packed.
    const german = Buffer.from(crypto.getRandomValues(new Uint8Array(65_000))).toString('hex');
    const next = {
      ...enhanced,
      text: { ...enhanced.text, de: { ...english, text: german + german } },
    };
    const change = { hash: 124, base: enhanced, next };
    const { data, save } = enhancedSave(base, enhanced, [change]);
    const api = await import('../apiAuth');
    const posts: { part?: number; digest?: string }[] = [];
    const commit = 'b'.repeat(40);
    const combinedEnhanced = makeTooltip(124, 'import main from 123');
    const committed = { ...combinedEnhanced, text: { ...combinedEnhanced.text, de: next.text.de } };
    vi.stubGlobal('fetch', async () => Response.json(committed));
    vi.spyOn(api, 'apiRequest').mockImplementation(async (_path, request) => {
      if (!request?.body) return Response.json({ status: 'saved', commit, savedAt: 1 });
      const body = JSON.parse(String(request?.body));
      posts.push(body);
      if (when === 'upload' || body.digest) {
        const combined = {
          ...data,
          bundle: { ...data.bundle, tooltips: { 123: base, 124: combinedEnhanced } },
        };
        useDataStore.setState({ data: combined });
        expect(combinedDraftBase(124, combined)).toBe(123);
      }
      return Response.json(body.digest ? { queued: true } : { accepted: body.part });
    });

    const result = await save();
    expect(posts.some(({ part }) => typeof part === 'number')).toBe(true);
    expect(post).not.toHaveBeenCalled();
    if (when === 'upload') {
      expect(result).toMatchObject({
        kind: 'failed',
        error: expect.stringContaining('Local drafts'),
      });
      expect(posts.some(({ digest }) => digest)).toBe(false);
      expect(useDraftStore.getState().drafts[124]?.next).toEqual(next);
    } else {
      expect(result).toMatchObject({ kind: 'saved', accepted: new Set([124]), commit });
      expect(posts.filter(({ digest }) => digest)).toHaveLength(1);
      expect(useDraftStore.getState().drafts[124]).toBeUndefined();
      expect(useDataStore.getState().data?.bundle.tooltips[124]).toEqual(committed);
    }
  },
);

it('lands the authored Base and Enhanced drafts together without intermediate recovery', async () => {
  const text = 'Existing enhanced description. '.repeat(160);
  const base = makeTooltip(123, 'Old base.');
  const enhanced = makeTooltip(124, text);
  const changes = [
    { hash: 123, base, next: makeTooltip(123, text) },
    { hash: 124, base: enhanced, next: makeTooltip(124, 'New enhanced wording.') },
  ];
  const { data, save } = enhancedSave(base, enhanced, changes);
  expect(saveChunks(changes, data, 'Update descriptions', false)).toEqual([
    [changes[0]],
    [changes[1]],
  ]);
  atomicPost.mockImplementationOnce(async (parts, _message, _impact, beforeWrite) => {
    expect(parts.flat()).toEqual(changes);
    beforeWrite();
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['123', '124']);
    return { kind: 'saved', commit: 'a'.repeat(40), tooltips: changes.map(({ next }) => next) };
  });
  expect(await save()).toMatchObject({ kind: 'saved', accepted: new Set([123, 124]) });
  expect(post).not.toHaveBeenCalled();
  expect(useDraftStore.getState().drafts).toEqual({});
});

it.each([415, 1000])(
  'keeps %i real tooltip records together through the staged save',
  async (count) => {
    const changes = realChanges(count);
    expect(changes).toHaveLength(count);
    const data = loaded();
    useDataStore.setState({ data });
    const submitted = Object.fromEntries(
      changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
    );
    const flush = vi.fn(async () => {});
    useDraftStore.setState({
      drafts: submitted,
      external: false,
      error: null,
      retry: () => {},
      flush,
    });
    reviewSaveChanges(changes, submitted);
    const review = useSaveState.getState().review!;
    const stage = vi.spyOn(staged, 'stageCurrentSave').mockImplementation(async (_id, all) => {
      expect(all).toEqual(changes);
      expect(flush).not.toHaveBeenCalled();
      expect(useDraftStore.getState().drafts).toEqual(submitted);
      return { kind: 'saved', commit: 'a'.repeat(40), tooltips: all.map(({ next }) => next) };
    });
    const result = await saveCurrent({
      prepared: changes,
      data,
      review,
      message: 'Review Compendium links',
      noTranslationImpact: false,
      sameSession: () => true,
      accountChanged: () => false,
    });
    expect(result.kind, result.kind === 'failed' ? result.error : undefined).toBe('saved');
    expect(result.accepted.size).toBe(count);
    expect(useSaveState.getState().progress).toMatchObject({ done: count, total: count });
    expect(useDraftStore.getState().drafts).toEqual({});
    expect(stage).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(atomicPost).not.toHaveBeenCalled();
  },
);

it('fits about 50 real-size Compendium links in one part and keeps text edits unchanged', () => {
  const text = 'Real tooltip text with a few numbers like 25% and 3 seconds. '.repeat(16);
  const base = makeTooltip(10_001, text);
  const run = { text: 'Compendium cell text, 10% more damage for 5 seconds. ', bold: true };
  const compendium = {
    gid: '1',
    rowKey: 'Row',
    snapshot: { runs: Array.from({ length: 24 }, () => run) },
    snapshotAt: '2026-11-21T12:00:00.000Z',
  } as unknown as Tooltip['compendium'];
  const link: Change = { hash: base.hash, base, next: { ...base, compendium } };
  const edit: Change = { hash: base.hash, base, next: makeTooltip(base.hash, `${text}!`) };
  expect(metadataOnly(link)).toBe(true);
  expect(metadataOnly(edit)).toBe(false);
  const linkCost = saveChangeCost(link);
  expect(linkCost.bytes).toBeGreaterThan(3_000);
  expect(Math.floor(saveRequestLimits.work / linkCost.metadataWork!)).toBeGreaterThanOrEqual(40);
  expect(Math.floor(saveRequestLimits.work / linkCost.metadataWork!)).toBeLessThanOrEqual(60);
  const editBytes = JSON.stringify(edit).length + 1;
  expect(saveChangeCost(edit)).toEqual({
    bytes: editBytes,
    work: editBytes + 512 + 2 * (JSON.stringify(text).length + JSON.stringify(`${text}!`).length),
  });
  // A part with any text edit is costed in full, links included (v2 accounting).
  const links = Array.from({ length: 40 }, (_, i) => {
    const tooltip = makeTooltip(20_000 + i, text);
    return { hash: tooltip.hash, base: tooltip, next: { ...tooltip, compendium } };
  });
  const short: Change = { hash: 1, base: makeTooltip(1, 'A'), next: makeTooltip(1, 'B') };
  expect(fitsSaveRequest(links, 'Save', false)).toBe(true);
  expect(fitsSaveRequest([...links, short], 'Save', false)).toBe(false);
  expect(fitsSaveRequest([...links.slice(0, 3), short], 'Save', false)).toBe(true);
});

it('reports a conflict in a big link part, keeps every draft, and saves the remainder', async () => {
  const changes = realChanges(16);
  const data = loaded();
  useDataStore.setState({ data });
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  const conflicted = changes.at(-1)!;
  post
    .mockResolvedValueOnce({
      kind: 'conflicts',
      conflicts: [{ ...conflicted, head: conflicted.base, fields: ['compendium'] }],
    })
    .mockImplementation(async (chunk: Change[]) => ({
      kind: 'saved',
      tooltips: chunk.map(({ next }) => next),
      commit: 'c',
    }));
  const options = {
    message: 'Review Compendium links',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  };
  const review = useSaveState.getState().review!;
  const first = await saveCurrent({ ...options, prepared: changes, review, data });
  expect(first.kind).toBe('conflicts');
  expect(post.mock.calls.map(([chunk]) => (chunk as Change[]).length)).toEqual([16]);
  expect(first.accepted.size).toBe(0);
  expect(first.kind === 'conflicts' && first.kept).toEqual(changes.slice(0, -1));
  expect(useDraftStore.getState().drafts).toEqual(submitted);
  const kept = changes.slice(0, -1);
  useSaveState.setState({
    review: {
      changes: kept,
      submitted: Object.fromEntries(kept.map(({ hash }) => [hash, submitted[hash]])),
    },
  });
  const next = await saveCurrent({
    ...options,
    prepared: kept,
    review: useSaveState.getState().review!,
    data: useDataStore.getState().data!,
  });
  expect(next.kind).toBe('saved');
  expect(useDraftStore.getState().drafts).toEqual({
    [conflicted.hash]: submitted[conflicted.hash],
  });
});

it('keeps the pending receipt of a direct write that may have committed', async () => {
  vi.stubGlobal('indexedDB', {});
  const write = vi.spyOn(storage, 'writeSaveReceipt').mockResolvedValue(undefined);
  const changes = realChanges(6);
  const data = loaded();
  useDataStore.setState({ data });
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDraftStore.setState({
    owner: '1',
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const result = await saveCurrent({
    prepared: changes,
    data,
    review: useSaveState.getState().review!,
    message: 'Review Compendium links',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  });
  expect(result.kind).toBe('failed');
  expect(post.mock.calls.map(([chunk]) => (chunk as Change[]).length)).toEqual([6]);
  const [[, id, pending]] = write.mock.calls;
  expect(pending?.tooltips.map(({ hash }) => hash)).toEqual(changes.map(({ hash }) => hash));
  expect(write.mock.calls.filter((call) => call[1] === id && call.length === 2)).toEqual([]);
});

it('keeps all drafts after a CPU failure and retries together on the next save', async () => {
  const changes = realChanges(9);
  const data = loaded();
  useDataStore.setState({ data });
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  post.mockRejectedValueOnce(new Error('API HTTP 503: error code: 1102')).mockResolvedValueOnce({
    kind: 'saved',
    tooltips: changes.map(({ next }) => next),
    commit: 'c',
  });
  const options = {
    prepared: changes,
    data,
    review: useSaveState.getState().review!,
    message: 'Review Compendium links',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  };
  expect(await saveCurrent(options)).toMatchObject({ kind: 'failed', accepted: new Set() });
  expect(useDraftStore.getState().drafts).toEqual(submitted);
  expect(await saveCurrent(options)).toMatchObject({ kind: 'saved' });
  expect(post.mock.calls.map(([chunk]) => chunk)).toEqual([changes, changes]);
  expect(useDraftStore.getState().drafts).toEqual({});
});

it.each([422, 502])('does not split after a known Worker %i whose body drops', async (status) => {
  const changes = realChanges(2);
  const data = loaded();
  useDataStore.setState({ data });
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  const fetch = vi.fn(async () => {
    const body = new ReadableStream({
      start: (controller) => controller.error(new TypeError('Network error reading body')),
    });
    return new Response(body, { status });
  });
  vi.stubGlobal('fetch', fetch);
  const api = await vi.importActual<typeof import('../api')>('../api');
  post.mockImplementation(api.save);
  const result = await saveCurrent({
    prepared: changes,
    data,
    review: useSaveState.getState().review!,
    message: 'Review Compendium links',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  });
  expect(result).toMatchObject({
    kind: 'failed',
    error: status === 422 ? 'API HTTP 422: ' : 'The server had a problem. Try again in a minute',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(useDraftStore.getState().drafts).toEqual(submitted);
});

it('does not split a text part or a rejected metadata-only part', async () => {
  const data = loaded();
  useDataStore.setState({ data });
  const options = {
    data,
    message: 'Save',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  };
  const edits = realChanges(4).map(({ hash, base }) => ({
    hash,
    base,
    next: makeTooltip(hash, 'Edited text.'),
  }));
  for (const [changes, error] of [
    [edits, new TypeError('Failed to fetch')],
    [realChanges(4), new Error('API HTTP 422: Tooltip rejected')],
    [realChanges(4), new Error('API HTTP 502: {"error":"Stored tooltip hash mismatch"}')],
  ] as const) {
    post.mockReset().mockRejectedValue(error);
    const submitted = Object.fromEntries(
      changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
    );
    useDraftStore.setState({
      drafts: submitted,
      external: false,
      error: null,
      retry: () => {},
      flush: async () => {},
    });
    reviewSaveChanges([...changes], submitted);
    const result = await saveCurrent({
      ...options,
      prepared: [...changes],
      review: useSaveState.getState().review!,
    });
    expect(result.kind).toBe('failed');
    expect(post).toHaveBeenCalledTimes(1);
    expect(useDraftStore.getState().drafts).toEqual(submitted);
    useSaveState.getState().close();
  }
});

it('keeps a real resolver import target with or before its importer', () => {
  const base = makeTooltip(100_001);
  const importer = { ...base, text: { en: { ...english, text: 'import main from 900000' } } };
  const donor = makeTooltip(900_000, 'Imported real text.');
  const changes = [
    { hash: base.hash, base, next: importer },
    ...Array.from({ length: saveRequestLimits.changes }, (_, index) => {
      const next = makeTooltip(200_000 + index);
      return { hash: next.hash, base: null, next };
    }),
    { hash: donor.hash, base: null, next: donor },
  ];
  const chunks = saveChunks(changes, loaded(), 'Save imports', false);
  const chunkOf = (hash: number) =>
    chunks.findIndex((chunk) => chunk.some((item) => item.hash === hash));
  expect(chunkOf(donor.hash)).toBeLessThanOrEqual(chunkOf(base.hash));
  expect(chunks.flat()).toHaveLength(changes.length);
});

it('keeps a translation confirmation when planning save parts', () => {
  const base = makeTooltip(99_001, 'English description. '.repeat(400));
  base.text.de = { ...english, text: 'Deutsch.', sourceUpdatedAt: '2024-01-01T00:00:00Z' };
  const sourceUpdatedAt = base.text.en!.updatedAt;
  const next = { ...base, text: { ...base.text, de: { ...base.text.de, sourceUpdatedAt } } };
  const change = {
    hash: base.hash,
    base,
    next,
    translationRevisions: { de: { commit: 'a'.repeat(40), sourceUpdatedAt } },
  };
  const data = loaded();
  data.bundle.tooltips = { [base.hash]: base };
  expect(fitsSaveRequest([change], 'Confirm German', false)).toBe(false);
  expect(saveChunks([change], data, 'Confirm German', false)).toEqual([[change]]);
});

it('saves the importer repair before removing its old export', () => {
  const text = 'Existing text. '.repeat(120);
  const target = makeTooltip(10_001, `export Detail (\nText\n)\n${text}`);
  const importer = makeTooltip(10_002, `import Detail from ${target.hash}\n${text}`);
  const data = loaded();
  data.bundle.tooltips = { [target.hash]: target, [importer.hash]: importer };
  const changes = [
    { hash: target.hash, base: target, next: makeTooltip(target.hash, `New. ${text}`) },
    { hash: importer.hash, base: importer, next: makeTooltip(importer.hash, `Repaired. ${text}`) },
  ];
  expect(
    saveChunks(changes, data, 'Remove an old export', false).map((chunk) =>
      chunk.map(({ hash }) => hash),
    ),
  ).toEqual([[importer.hash], [target.hash]]);
});

it('keeps a simultaneous export rename and importer repair in one bounded request', () => {
  const text = 'Existing text. '.repeat(120);
  const target = makeTooltip(10_001, `export Old (\nText\n)\n${text}`);
  const importer = makeTooltip(10_002, `import Old from ${target.hash}\n${text}`);
  const data = loaded();
  data.bundle.tooltips = { [target.hash]: target, [importer.hash]: importer };
  const changes = [
    {
      hash: target.hash,
      base: target,
      next: makeTooltip(target.hash, `export New (\nText\n)\n${text}`),
    },
    {
      hash: importer.hash,
      base: importer,
      next: makeTooltip(importer.hash, `import New from ${target.hash}\n${text}`),
    },
  ];
  expect(fitsSaveRequest(changes, 'Rename an export', false)).toBe(false);
  const chunks = saveChunks(changes, data, 'Rename an export', false);
  expect(chunks).toHaveLength(1);
  expect(chunks[0]).toEqual(expect.arrayContaining(changes));
});

it('keeps an oversized closure as drafts while it lands and retries it intact on failure', async () => {
  const text = 'Existing text. '.repeat(1000);
  const target = makeTooltip(10_001, `export Old (\nText\n)\n${text}`);
  const importer = makeTooltip(10_002, `import Old from ${target.hash}\n${text}`);
  const data = loaded();
  data.bundle.tooltips = { [target.hash]: target, [importer.hash]: importer };
  const changes = [
    {
      hash: target.hash,
      base: target,
      next: makeTooltip(target.hash, `export New (\nText\n)\n${text}`),
    },
    {
      hash: importer.hash,
      base: importer,
      next: makeTooltip(importer.hash, `import New from ${target.hash}\n${text}`),
    },
  ];
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base, next }]),
  );
  useDataStore.setState({ data });
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  const stage = vi
    .spyOn(staged, 'stageCurrentSave')
    .mockImplementationOnce(async (_id, chunk, _message, _impact, _proceed, progress) => {
      expect(chunk).toEqual(expect.arrayContaining(changes));
      progress(null);
      expect(useSaveState.getState().progress.phase).toBe('landing');
      expect(useDraftStore.getState().drafts).toEqual(submitted);
      return { kind: 'retry', error: 'Action could not apply these drafts' };
    })
    .mockResolvedValueOnce({
      kind: 'saved',
      commit: 'a'.repeat(40),
      tooltips: changes.map(({ next }) => next),
    });
  const options = {
    prepared: changes,
    data,
    review: useSaveState.getState().review!,
    message: 'Rename export',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  };
  expect(await saveCurrent(options)).toMatchObject({ kind: 'failed' });
  expect(useDraftStore.getState().drafts).toEqual(submitted);
  expect(await saveCurrent(options)).toMatchObject({ kind: 'saved' });
  expect(useDraftStore.getState().drafts).toEqual({});
  expect(stage).toHaveBeenCalledTimes(2);
  expect(post).not.toHaveBeenCalled();
});

it('stages a large save again under a new id when the server cannot take it packed', async () => {
  const change = {
    hash: 9_001,
    base: makeTooltip(9_001, 'Existing text. '.repeat(3000)),
    next: makeTooltip(9_001, 'Existing text. '.repeat(3000) + 'Edited.'),
  };
  const submitted = { [change.hash]: { base: change.base, next: change.next } };
  const data = loaded();
  useDataStore.setState({ data });
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges([change], submitted);
  const saved = { kind: 'saved' as const, commit: 'a'.repeat(40), tooltips: [change.next] };
  const stage = vi
    .spyOn(staged, 'stageCurrentSave')
    .mockReset()
    .mockResolvedValueOnce({ kind: 'stage' })
    .mockResolvedValueOnce(saved);
  const result = await saveCurrent({
    prepared: [change],
    data,
    review: useSaveState.getState().review!,
    message: 'Save',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  });
  expect(result).toMatchObject({ kind: 'saved' });
  const [first, second] = stage.mock.calls.map(([id]) => id);
  expect(second).not.toBe(first);
  stage.mockRestore();
});

it('confirms no rows while the whole oversized save is uploading or landing', async () => {
  const independent = makeTooltip(9_000, 'Independent');
  const text = 'Existing text. '.repeat(1000);
  const target = makeTooltip(10_001, `export Old (\nText\n)\n${text}`);
  const importer = makeTooltip(10_002, `import Old from ${target.hash}\n${text}`);
  const bases = [independent, target, importer];
  const nextText = [
    'Independent revised',
    `export New (\nText\n)\n${text}`,
    `import New from ${target.hash}\n${text}`,
  ];
  const changes = bases.map((base, index) => ({
    hash: base.hash,
    base,
    next: makeTooltip(base.hash, nextText[index]),
  }));
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base, next }]),
  );
  const data = loaded();
  data.bundle.tooltips = Object.fromEntries(bases.map((base) => [base.hash, base]));
  useDataStore.setState({ data });
  useDraftStore.setState({
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  const stage = vi
    .spyOn(staged, 'stageCurrentSave')
    .mockImplementationOnce(async (_id, chunk, _message, _impact, _proceed, progress) => {
      expect(chunk).toEqual(changes);
      progress(1);
      expect(useSaveState.getState().progress).toMatchObject({
        phase: 'staging',
        confirmed: [],
      });
      progress(null);
      expect(useSaveState.getState().progress).toMatchObject({
        phase: 'landing',
        confirmed: [],
      });
      return { kind: 'saved', commit: 'b'.repeat(40), tooltips: chunk.map(({ next }) => next) };
    });
  const result = await saveCurrent({
    prepared: changes,
    data,
    review: useSaveState.getState().review!,
    message: 'Save',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  });
  expect(stage).toHaveBeenCalledTimes(1);
  expect(post).not.toHaveBeenCalled();
  expect(result, result.kind === 'failed' ? result.error : undefined).toMatchObject({
    kind: 'saved',
  });
});

it('keeps all drafts and the planned receipt if the atomic landing response is lost', async () => {
  vi.stubGlobal('indexedDB', {});
  const write = vi.spyOn(storage, 'writeSaveReceipt').mockResolvedValue(undefined);
  const long = 'Existing text. '.repeat(300);
  const changes = [10_101, 10_102].map((hash) => ({
    hash,
    base: makeTooltip(hash, long),
    next: makeTooltip(hash, long + 'Edited.'),
  }));
  const data = loaded();
  useDataStore.setState({ data });
  const submitted = Object.fromEntries(
    changes.map(({ hash, base, next }) => [hash, { base: base!, next }]),
  );
  useDraftStore.setState({
    owner: '1',
    drafts: submitted,
    external: false,
    error: null,
    retry: () => {},
    flush: async () => {},
  });
  reviewSaveChanges(changes, submitted);
  const review = useSaveState.getState().review!;
  const tooltips = changes.map(({ next }) => next);
  atomicPost.mockImplementationOnce(async (parts, _message, _impact, beforeWrite, beforeLand) => {
    expect(parts).toHaveLength(2);
    beforeWrite();
    await beforeLand(tooltips);
    expect(useSaveState.getState().progress.confirmed).toEqual([]);
    throw new TypeError('Connection lost after sending');
  });
  const options = {
    message: 'Save',
    noTranslationImpact: false,
    sameSession: () => true,
    accountChanged: () => false,
  };
  const first = await saveCurrent({ ...options, prepared: changes, review, data });
  expect(first).toMatchObject({ kind: 'failed', accepted: new Set() });
  expect(post).not.toHaveBeenCalled();
  expect(useDraftStore.getState().drafts).toEqual(submitted);
  expect(write.mock.calls).toHaveLength(1);
  expect(write.mock.calls[0][2]).toMatchObject({ tooltips, confirmed: false, submitted });
});

it('marks a line a Retry would bring back after a lost answer, and asks nothing on a normal save', async () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
  const make = (text: string, minute: number): Tooltip => ({
    hash: 123,
    associated: [],
    text: { en: { text, updatedAt: at(minute), updatedBy: 'a' } },
  });
  const [base, mine, head] = [make('one', 0), make('one\nmine', 1), make('one changed', 2)];
  const landed = '1'.repeat(40);
  const requests = vi.fn(async (url: string) =>
    Response.json(
      url.includes('commit=')
        ? { commit: landed, tooltip: mine }
        : { page: 1, commits: [{ commit: landed, author: 'a', date: at(1), message: 'Save' }] },
    ),
  );
  vi.stubGlobal('fetch', requests);
  const start = enhancedSave(base, make('Enhanced', 0), [{ hash: 123, base, next: mine }]);
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  expect((await start.save()).kind).toBe('failed');
  expect(requests).not.toHaveBeenCalled();
  post.mockResolvedValueOnce({
    kind: 'conflicts',
    conflicts: [{ hash: 123, base, head, next: mine, fields: ['text.en'] }],
  });
  const retried = await start.save();
  expect(retried.kind === 'conflicts' && retried.result.conflicts).toMatchObject([
    { hash: 123, returning: ['text.en'] },
  ]);
  expect(requests).toHaveBeenCalledTimes(2);
});
