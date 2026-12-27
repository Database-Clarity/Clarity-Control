import { afterEach, describe, expect, it, vi } from 'vitest';
import { globalDocument, type Tooltip } from '@clarity/core';
import { type EditorData, useDataStore } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { newGlobalBase } from '../../../services/draftKeys';
import { entryFor, FindClient } from './client';
import { type FindEntry, FindIndex, type FindOptions, resultLimit, snippetFor } from './index';
import { EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';

describe("client", () => {
const tooltip: Tooltip = {
  hash: 1,
  associated: [],
  custom: { name: 'Custom', categoryId: 'perk' },
  text: {
    en: { text: 'cat', updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'test' },
  },
};

const data = {
  bundle: { tooltips: { 1: tooltip } },
  items: {},
  aliases: {},
  categories: [{ id: 'perk', label: 'Perks' }],
} as unknown as EditorData;

afterEach(() => {
  useDataStore.setState({ data: null });
  useDraftStore.setState({ drafts: {} });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A worker that answers from a real index; returns every message sent to it. */
function findWorker() {
  const messages: { type: string; entries: FindEntry[]; removed: number[] }[] = [];
  class WorkerMock {
    index = new FindIndex();
    onmessage?: (event: { data: unknown }) => void;
    postMessage(message: {
      type: string;
      entries: Parameters<FindIndex['update']>[0];
      removed: number[];
      id: number;
      options: Parameters<FindIndex['query']>[0];
    }) {
      messages.push(message);
      if (message.type === 'update') this.index.update(message.entries, message.removed);
      else
        queueMicrotask(() =>
          this.onmessage?.({ data: { id: message.id, ...this.index.query(message.options) } }),
        );
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', WorkerMock);
  return messages;
}

it('reports a worker startup failure to a query opened after the failed idle build', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new Error('Worker unavailable');
      }
    },
  );
  const client = new FindClient('en');
  await vi.runAllTimersAsync();
  const failed = vi.fn();
  client.onError = failed;
  client.query({ search: 'cat', caseSensitive: false, wholeWord: false, raw: false }, vi.fn());
  expect(failed).toHaveBeenCalledOnce();
  client.destroy();
});

it('uses the view language or English, and preserves deliberately empty translation drafts', () => {
  expect(entryFor(tooltip, data, 'de')).toMatchObject({
    lang: 'en',
    text: 'cat',
    category: 'Perks',
  });
  expect(
    entryFor({ ...tooltip, custom: { name: 'Globals', categoryId: 'none' } }, data, 'en'),
  ).toMatchObject({ category: 'Other: none' });
  expect(
    entryFor(
      { ...tooltip, text: { ...tooltip.text, de: { ...tooltip.text.en!, text: '' } } },
      data,
      'de',
    ),
  ).toMatchObject({ lang: 'de', text: '' });
});

it('builds off the input path, overlays drafts, and refreshes results after discard', async () => {
  vi.useFakeTimers();
  const messages = findWorker();
  useDataStore.setState({ data });
  const client = new FindClient('en');
  const receive = vi.fn();
  client.query({ search: 'draft', caseSensitive: false, wholeWord: false, raw: false }, receive);
  expect(messages).toHaveLength(0);
  useDraftStore.setState({
    drafts: {
      1: {
        base: tooltip,
        next: { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'draft' } } },
      },
    },
  });
  await vi.runAllTimersAsync();
  expect(receive).toHaveBeenLastCalledWith(
    expect.objectContaining({ results: [expect.objectContaining({ matched: 'draft' })] }),
  );
  useDraftStore.setState({ drafts: {} });
  await vi.runAllTimersAsync();
  expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ results: [] }));
  client.destroy();
});

it('reads only what changed again, and always finds the newest text', async () => {
  vi.useFakeTimers();
  findWorker();
  // Counts how often a tooltip is classified (each reading asks for its item once).
  let read: number[] = [];
  const items = new Proxy({} as EditorData['items'], {
    get: (_target, hash) => void read.push(Number(hash)),
  });
  const written = (hash: number, text: string, name = `Entry ${hash}`): Tooltip => ({
    ...tooltip,
    hash,
    custom: { name, categoryId: 'perk' },
    text: { en: { ...tooltip.text.en!, text } },
  });
  const saved = { 1: written(1, 'one'), 4: written(4, 'four'), 5: written(5, 'five') };
  const load = (tooltips: Record<string, Tooltip>) =>
    useDataStore.setState({ data: { ...data, items, bundle: { tooltips } } as EditorData });
  load(saved);
  const client = new FindClient('en');
  const find = async (search: string) => {
    let names: string[] = [];
    client.query({ search, caseSensitive: false, wholeWord: false, raw: true }, ({ results }) => {
      names = results.map(({ name }) => name);
    });
    await vi.runAllTimersAsync();
    return names;
  };
  expect(await find('four')).toEqual(['Entry 4']);
  expect(read).toEqual([1, 4, 5]);

  // Your own draft, one more key, and a discard: only that tooltip is read.
  read = [];
  const draft = (text: string) =>
    useDraftStore.setState({ drafts: { 4: { base: saved[4], next: written(4, text) } } });
  draft('fourth');
  expect(await find('fourth')).toEqual(['Entry 4']);
  draft('fourteen');
  expect(await find('fourth')).toEqual([]);
  expect(await find('fourteen')).toEqual(['Entry 4']);
  useDraftStore.setState({ drafts: {} });
  expect(await find('fourteen')).toEqual([]);
  expect(await find('four')).toEqual(['Entry 4']);
  expect(read).toEqual([4, 4, 4]);

  // A draft typed while the last change is still being read.
  draft('first');
  await vi.advanceTimersByTimeAsync(200);
  draft('second');
  expect(await find('second')).toEqual(['Entry 4']);
  expect(await find('first')).toEqual([]);
  useDraftStore.setState({ drafts: {} });

  // Somebody else's save, with a new name, a new entry, and a removed one.
  load({ 1: written(1, 'one, saved elsewhere', 'Renamed'), 4: saved[4], 6: written(6, 'six') });
  expect(await find('elsewhere')).toEqual(['Renamed']);
  expect(await find('six')).toEqual(['Entry 6']);
  expect(await find('five')).toEqual([]);

  // An entry that loses its text, and gets it back.
  useDraftStore.setState({ drafts: { 4: { base: saved[4], next: { ...saved[4], text: {} } } } });
  expect(await find('four')).toEqual([]);
  useDraftStore.setState({ drafts: {} });
  expect(await find('four')).toEqual(['Entry 4']);

  // A pass cut short: it read a draft that is gone again before the next one starts.
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
  read = [];
  useDraftStore.setState({
    drafts: {
      4: { base: saved[4], next: written(4, 'cut short') },
      6: { base: written(6, 'six'), next: written(6, 'never read') },
    },
  });
  while (!read.length) await vi.advanceTimersByTimeAsync(1);
  expect(read).toEqual([4]);
  useDraftStore.setState({ drafts: {} });
  expect(await find('cut short')).toEqual([]);
  expect(await find('four')).toEqual(['Entry 4']);
  clock.mockRestore();
  client.destroy();
});

it('finds a drafted global where the previews read it', async () => {
  vi.useFakeTimers();
  findWorker();
  useDataStore.setState({ data: { ...data, bundle: { tooltips: {} } } as unknown as EditorData });
  const id = 'g_12345678';
  const global = (body: string) =>
    globalDocument({
      version: 1,
      revision: '',
      nameHistory: [],
      id,
      kind: 'variables',
      name: 'Harm',
      definitions: { en: { body, revision: '', updatedAt: tooltip.text.en!.updatedAt, updatedBy: 'test' } },
    });
  const client = new FindClient('en');
  const find = async (search: string) => {
    let hashes: number[] = [];
    client.query({ search, caseSensitive: false, wholeWord: false, raw: true }, ({ results }) => {
      hashes = results.map(({ hash }) => hash);
    });
    await vi.runAllTimersAsync();
    return hashes;
  };
  for (const body of ['20%', '25%']) {
    useDraftStore.setState({
      drafts: { [id]: { base: newGlobalBase(2), next: global(body) } },
    });
    expect(await find(`Harm = ${body}`)).toEqual([2]);
  }
  expect(await find('20%')).toEqual([]);
  client.destroy();
});
});

describe("index", () => {
const options: FindOptions = { search: 'cat', caseSensitive: false, wholeWord: false, raw: false };

const entry = (hash: number, text: string, categoryId = 'a'): FindEntry => ({
  hash,
  text,
  categoryId,
  category: categoryId,
  name: `Entry ${hash}`,
  lang: 'en',
});


describe('global text index', () => {
  it('searches every category when the chosen one has no match', () => {
    const index = new FindIndex();
    index.update([entry(1, 'cat', 'a'), entry(2, 'dog', 'b')]);
    const found = (search: string) => {
      const { results, widened } = index.query({ ...options, search, categoryId: 'a' });
      return [results.map(({ hash }) => hash), widened];
    };
    expect(found('cat')).toEqual([[1], undefined]);
    expect(found('dog')).toEqual([[2], true]);
    expect(found('fish')).toEqual([[], undefined]);
  });

  it.each([
    { name: 'punctuation word boundaries', text: 'a(cat)b', search: '(cat)' },
    { name: 'escaped newline', text: 'a\nb', search: String.raw`a\nb` },
    { name: 'escaped tab', text: 'a\tb', search: String.raw`a\tb` },
    { name: 'escaped backslash', text: String.raw`C:\new`, search: String.raw`C:\\new` },
    { name: 'decomposed query', text: 'café', search: 'cafe\u0301' },
    { name: 'decomposed document', text: 'cafe\u0301', search: 'café' },
    { name: 'Unicode compatibility', text: 'Kelvin KELVIN kelvin', search: 'kelvin' },
    { name: 'Unicode word categories', text: '𐐀cat𐐀 cat', search: 'cat' },
    { name: 'CRLF document offsets', text: 'foo\r\ncat', search: 'cat' },
  ])('preserves widget parity for $name', ({ text, search }) => {
    const state = EditorState.create({ doc: text });
    const index = new FindIndex();
    index.update([entry(1, text)]);
    for (const caseSensitive of [false, true])
      for (const wholeWord of [false, true]) {
        const query = new SearchQuery({ search, caseSensitive, wholeWord });
        const expected: { from: number; to: number }[] = [];
        const cursor = query.getCursor(state);
        for (let next = cursor.next(); !next.done; next = cursor.next())
          expected.push({ from: next.value.from, to: next.value.to });
        for (const raw of [false, true]) {
          const results = index.query({ search, caseSensitive, wholeWord, raw }).results;
          expect(results.map(({ from, to }) => ({ from, to }))).toEqual(expected);
          for (const result of results)
            expect(result.matched).toBe(state.doc.sliceString(result.from, result.to));
        }
      }
  });
  it('bounds snippets at words, indicates omitted context, and leaves symbols out', () => {
    const text = 'beginning '.repeat(15) + 'before cat after ' + 'continuation '.repeat(20);
    const from = text.indexOf('cat');
    const snippet = snippetFor(text, from, from + 3);
    expect(snippet.snippet).toMatch(/^…beginning .*continuation…$/);
    expect(snippet.snippet.slice(snippet.markFrom, snippet.markTo)).toBe('cat');
    expect(snippetFor('• \uFFFC cat \uFFFC end', 4, 7).snippet).toBe('• cat end');
    expect(snippetFor('x'.repeat(10000) + 'cat' + 'y'.repeat(10000), 10000, 10003).snippet).toBe(
      '…cat…',
    );
  });
  it('matches case and Unicode whole words, with exact authored offsets', () => {
    const index = new FindIndex();
    index.update([entry(1, 'Cat cat cats écat caté\ncat')]);
    expect(index.query(options).results).toHaveLength(6);
    expect(index.query({ ...options, wholeWord: true }).results.map((match) => match.from)).toEqual(
      [0, 4, 23],
    );
    expect(
      index
        .query({ ...options, caseSensitive: true, wholeWord: true })
        .results.map((match) => match.from),
    ).toEqual([4, 23]);
  });
  it('finds words inside tags, never the code of a tag, with exact authored offsets', () => {
    const index = new FindIndex();
    const text = 'One\n<arc cat /> and <link the cat [https://cat.example] />';
    index.update([entry(1, text)]);
    const result = index.query(options).results;
    expect(result.map(({ from, line, matched }) => [from, line, matched])).toEqual([
      [text.indexOf('cat'), 2, 'cat'],
      [text.indexOf('the cat') + 4, 2, 'cat'],
    ]);
    expect(result[1]!.snippet).toBe('cat and the cat');
    expect(index.query({ ...options, raw: true }).results).toHaveLength(3);
    for (const search of ['arc', 'link', 'https', 'example', '/>'])
      expect(index.query({ ...options, search }).results).toEqual([]);
    // A phrase may run over hidden code: the result selects all of it, as "This entry" does.
    expect(index.query({ ...options, search: 'cat and' }).results[0]!.matched).toBe('cat /> and');
  });
  it('filters category, overlays changed and empty drafts, and removes discarded entries', () => {
    const index = new FindIndex();
    index.update([entry(1, 'cat'), entry(2, 'cat', 'b')]);
    expect(
      index.query({ ...options, categoryId: 'a' }).results.map((result) => result.hash),
    ).toEqual([1]);
    index.update([entry(1, ''), entry(3, 'cat')], [2]);
    expect(index.query(options).results.map((result) => result.hash)).toEqual([3]);
  });
  it('treats regex characters literally and bounds result transfer and DOM size', () => {
    const index = new FindIndex();
    index.update([entry(1, '[cat] '.repeat(resultLimit + 1))]);
    const result = index.query({ ...options, search: '[cat]' });
    expect(result.results).toHaveLength(resultLimit);
    expect(result.capped).toBe(true);
    expect(
      result.results[0].snippet.slice(result.results[0].markFrom, result.results[0].markTo),
    ).toBe('[cat]');
  });
});
});
