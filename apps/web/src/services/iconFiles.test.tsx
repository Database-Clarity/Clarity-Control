// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FinderIcon, GameIcon } from '../features/navigation/FinderIcon';
import { useCategoryIcons } from '../features/navigation/useCategoryIcons';
import type { CategorySection } from '../features/navigation/catalog';
import type { EditorData } from '../stores/data';
import { generatorSource } from './generatorSource';
import {
  dropOldIconFiles,
  expectIcons,
  loadedIcon,
  loadIconFiles,
  resetIconFilesForTests,
} from './iconFiles';

/** A file as the generator writes it (its src/v2/icons.ts). */
function iconFile(icons: Record<string, string>): Uint8Array<ArrayBuffer> {
  const encode = (text: string) => new TextEncoder().encode(text);
  const bodies = Object.values(icons).map(encode);
  const list = encode(JSON.stringify(Object.keys(icons).map((p, i) => [p, bodies[i]!.length, 7])));
  const file = new Uint8Array(4 + list.length + bodies.reduce((sum, b) => sum + b.length, 0));
  new DataView(file.buffer).setUint32(0, list.length, true);
  let at = 4;
  for (const part of [list, ...bodies]) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}
const many = (kind: string, count: number) =>
  iconFile(Object.fromEntries(Array.from({ length: count }, (_, i) => [`/${kind}${i}.png`, kind])));
const address = (name: string) => `${generatorSource}/icons/${name}`;
const files = {
  '1.trait.bin': iconFile({ '/a.png': 'picture a', '/b.jpg': 'picture b' }),
  '2.mod.bin': iconFile({ '/m.png': 'picture m' }),
  '3.super.bin': iconFile({ '/s.png': 'broken' }),
  '4.ghost.bin': iconFile({ '/g.png': 'picture g' }),
  '5.mixed.bin': iconFile({ '/broken.png': 'broken', '/ok.png': 'picture ok' }),
  '6.big.bin': many('big', 500),
  '7.new.bin': many('new', 200),
  '8.huge.bin': many('huge', 700),
};

let requests: string[];
let failing: Set<string>;
let stored: Map<string, Response>;
let blobs: Blob[];
let revoked: string[];
let bungie: string[];
/** Whether the made-up browser draws a data address at once, as Chrome does, and Safari does not. */
let drawsData: boolean;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  resetIconFilesForTests();
  requests = [];
  failing = new Set();
  stored = new Map();
  blobs = [];
  bungie = [];
  drawsData = false;
  vi.stubGlobal('fetch', async (url: string) => {
    const name = url.slice(address('').length);
    requests.push(name);
    if (failing.has(name)) return new Response('', { status: 404 });
    return new Response(files[name as keyof typeof files]);
  });
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (url: string) => stored.get(url)?.clone(),
      put: async (url: string, response: Response) => void stored.set(url, response),
      keys: async () => [...stored.keys()].map((url) => ({ url })),
      delete: async (key: string | { url: string }) =>
        stored.delete(typeof key === 'string' ? key : key.url),
    }),
  });
  // jsdom's own Blob cannot be read back.
  vi.stubGlobal('Blob', NodeBlob);
  revoked = [];
  URL.revokeObjectURL = (url) => void revoked.push(url);
  URL.createObjectURL = (blob) => `blob:${blobs.push(blob as Blob) - 1}`;
  vi.stubGlobal(
    'Image',
    class {
      onload?: () => void;
      onerror?: () => void;
      url = '';
      get complete() {
        return drawsData && this.url.startsWith('data:');
      }
      naturalWidth = 1;
      get src() {
        return this.url;
      }
      set src(url: string) {
        this.url = url;
        if (url.startsWith('https:')) bungie.push(url);
        else if (url.startsWith('blob:'))
          void blobs[Number(url.slice(5))]!.text().then((text) =>
            text === 'broken' ? this.onerror?.() : this.onload?.(),
          );
      }
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const image = () => host.querySelector('img');
const source = () => image()?.getAttribute('src');
/** `blob` for a picture that is held ready, and `data` for one that is only kept in its file. */
const kind = (icon: string) => loadedIcon(icon)?.split(':')[0];
const openFile = (name: string) => loadIconFiles([name], new Set([name]));

it('reads each picture out of its file, once, and a later visit asks for nothing', async () => {
  await Promise.all([loadIconFiles(['1.trait.bin']), loadIconFiles(['1.trait.bin', '2.mod.bin'])]);
  expect(requests).toEqual(['1.trait.bin', '2.mod.bin']);
  const pictures = ['/a.png', '/b.jpg', '/m.png'].map(
    (icon) => blobs[Number(loadedIcon(icon)!.slice(5))]!,
  );
  expect(await Promise.all(pictures.map((blob) => blob.text()))).toEqual([
    'picture a',
    'picture b',
    'picture m',
  ]);
  expect(pictures.map(({ type }) => type)).toEqual(['image/png', 'image/jpeg', 'image/png']);

  resetIconFilesForTests();
  expect(loadedIcon('/a.png')).toBeUndefined();
  await loadIconFiles(['1.trait.bin', '2.mod.bin']);
  expect(loadedIcon('/a.png')).toBeDefined();
  expect(requests).toHaveLength(2);
});

it('drops stored files that the item list no longer names', async () => {
  await loadIconFiles(['1.trait.bin', '2.mod.bin']);
  await dropOldIconFiles(new Set(['2.mod.bin', '9.new.bin']));
  expect([...stored.keys()]).toEqual([address('2.mod.bin')]);
});

it('tries a failed file again when asked again, and works without storage', async () => {
  vi.stubGlobal('caches', { open: async () => Promise.reject(new Error('blocked')) });
  failing.add('1.trait.bin');
  await loadIconFiles(['1.trait.bin', '2.mod.bin']);
  expect(loadedIcon('/a.png')).toBeUndefined();
  expect(loadedIcon('/m.png')).toBeDefined();
  failing.clear();
  await loadIconFiles(['1.trait.bin']);
  expect(loadedIcon('/a.png')).toBeDefined();
  expect(requests).toEqual(['1.trait.bin', '2.mod.bin', '1.trait.bin']);
});

it('uses a file that storage has no room for', async () => {
  const full = { match: async () => undefined, put: async () => Promise.reject(new Error('full')) };
  vi.stubGlobal('caches', { open: async () => full });
  expect(await loadIconFiles(['1.trait.bin'])).toBe(true);
  expect(loadedIcon('/a.png')).toBeDefined();
});

it('downloads a file again whose stored copy is cut off', async () => {
  stored.set(address('1.trait.bin'), new Response(files['1.trait.bin'].slice(0, -3)));
  expect(await loadIconFiles(['1.trait.bin'])).toBe(false);
  expect(await loadIconFiles(['1.trait.bin'])).toBe(true);
  expect(requests).toEqual(['1.trait.bin']);
});

it('lets a newer call go first, and leaves out what it no longer names', async () => {
  const older = loadIconFiles(['1.trait.bin', '2.mod.bin', '3.super.bin']);
  await vi.waitFor(() => expect(requests).toHaveLength(1), { interval: 1 });
  const newer = loadIconFiles(['4.ghost.bin', '2.mod.bin']);
  expect(await Promise.all([older, newer])).toEqual([false, true]);
  expect(requests).toEqual(['1.trait.bin', '4.ghost.bin', '2.mod.bin']);
  failing.add('3.super.bin');
  expect(await loadIconFiles(['3.super.bin'])).toBe(false);
});

it('reads the stored files of the open category before their pictures are ready', async () => {
  drawsData = true;
  const open = ['6.big.bin', '1.trait.bin'];
  await loadIconFiles(open);
  resetIconFilesForTests();
  const done = loadIconFiles([...open, '4.ghost.bin'], new Set(open));
  await vi.waitFor(() => expect(kind('/a.png')).toBe('data'), { interval: 1 });
  expect(kind('/big499.png')).toBe('data');
  expect(await done).toBe(true);
  expect(['/a.png', '/big499.png', '/g.png'].map(kind)).toEqual(['blob', 'blob', 'data']);
  expect(requests).toEqual([...open, '4.ghost.bin']);
});

it('downloads the files of the open category in turn', async () => {
  drawsData = true;
  const open = ['6.big.bin', '1.trait.bin'];
  const done = loadIconFiles(open, new Set(open));
  await vi.waitFor(() => expect(kind('/big499.png')).toBe('data'), { interval: 1 });
  expect(requests).toEqual(['6.big.bin']);
  expect(await done).toBe(true);
  expect(requests).toEqual(open);
});

it('leaves a damaged picture to Bungie, and still prepares the others of its file, each time', async () => {
  drawsData = true;
  await openFile('5.mixed.bin');
  expect([kind('/broken.png'), kind('/ok.png')]).toEqual([undefined, 'blob']);
  await openFile('8.huge.bin');
  expect(kind('/ok.png')).toBe('data');
  await openFile('5.mixed.bin');
  expect([kind('/broken.png'), kind('/ok.png')]).toEqual([undefined, 'blob']);
});

it('stops a file halfway for a newer call, and finishes it when it is asked again', async () => {
  // Every look at the clock ends the slice, so each picture is a slice of its own.
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 100));
  const older = loadIconFiles(['1.trait.bin']);
  await vi.waitFor(() => expect(blobs).toHaveLength(1), { interval: 1 });
  await loadIconFiles(['4.ghost.bin']);
  expect(await older).toBe(false);
  await loadIconFiles(['1.trait.bin']);
  expect(await Promise.all(blobs.map((blob) => blob.text()))).toEqual([
    'picture a',
    'picture g',
    'picture b',
  ]);
  expect(requests).toEqual(['1.trait.bin', '4.ghost.bin']);
});

it('prepares what a step shows next first, and asks Bungie for it only while a file downloads', async () => {
  expectIcons(['/b.jpg', '/m.png']);
  expect(bungie).toEqual([]);
  await loadIconFiles(['1.trait.bin']);
  expect(bungie).toEqual(['https://www.bungie.net/b.jpg', 'https://www.bungie.net/m.png']);
  expect(await blobs[0]!.text()).toBe('picture b');

  bungie = [];
  resetIconFilesForTests();
  expectIcons(['/b.jpg']);
  await loadIconFiles(['1.trait.bin']);
  expectIcons(['/a.png']);
  expect(bungie).toEqual([]);
});

it('where a data address is drawn at once, holds only the open and the last categories ready', async () => {
  drawsData = true;
  await loadIconFiles(['1.trait.bin', '6.big.bin'], new Set(['1.trait.bin']));
  expect([kind('/a.png'), kind('/big0.png')]).toEqual(['blob', 'data']);
  expect(loadedIcon('/big0.png')).toBe(`data:image/png;base64,${btoa('big')}`);
  await openFile('6.big.bin');
  expect([kind('/a.png'), kind('/big0.png')]).toEqual(['blob', 'blob']);

  // Above 600, the ones that were used longest ago go: 102 of the 702, and not the reopened ones.
  await openFile('1.trait.bin');
  const oldest = loadedIcon('/big0.png');
  await openFile('7.new.bin');
  expect(['/big101.png', '/big102.png', '/a.png', '/new0.png'].map(kind)).toEqual([
    'data',
    'blob',
    'blob',
    'blob',
  ]);
  expect(revoked[0]).toBe(oldest);
  expect(revoked).toHaveLength(102);

  // The open category stays whole, whatever its size.
  await openFile('8.huge.bin');
  expect(['/huge0.png', '/huge699.png', '/a.png', '/new199.png'].map(kind)).toEqual([
    'blob',
    'blob',
    'data',
    'data',
  ]);
});

it('holds all of them ready where a data address is drawn later', async () => {
  await loadIconFiles(['6.big.bin', '7.new.bin']);
  await openFile('1.trait.bin');
  expect(['/big0.png', '/new199.png'].map(kind)).toEqual(['blob', 'blob']);
  expect(revoked).toEqual([]);
});

it('draws a loaded icon with its row, and asks Bungie only for one that no file holds', async () => {
  await loadIconFiles(['1.trait.bin', '3.super.bin']);
  // No paint in between: the picture is there in the commit that adds the row.
  act(() => root.render(<FinderIcon icon="/a.png" />));
  expect(source()).toBe(loadedIcon('/a.png'));
  expect(image()!.getAttribute('decoding')).toBe('sync');
  const first = image();
  act(() => root.render(<FinderIcon icon="/b.jpg" />));
  expect(source()).toBe(loadedIcon('/b.jpg'));
  expect(image()).toBe(first);
  // A picture that has to arrive never shows the last one: it gets an element of its own.
  act(() => root.render(<GameIcon icon="/a.png" />));
  const loaded = image();
  act(() => root.render(<GameIcon icon="/s.png" />));
  expect(source()).toBe('https://www.bungie.net/s.png');
  expect(image()).not.toBe(loaded);
});

function List({ data, open }: { data: EditorData; open: number }) {
  useCategoryIcons(data, sections, sections[open]);
  return null;
}
const section = (id: string, ...categoryIds: string[]) =>
  ({ id, items: categoryIds.map((categoryId) => ({ categoryId })) }) as unknown as CategorySection;
const sections = [
  section('first', 'mod'),
  section('open', 'trait', 'trait-enhanced'),
  section('next', 'super'),
  section('far', 'ghost'),
];
const data = {
  categories: [
    { id: 'trait', icons: ['1.trait.bin'] },
    { id: 'trait-enhanced', icons: ['1.trait.bin'] },
    { id: 'mod', icons: ['2.mod.bin'] },
    { id: 'super', icons: ['3.super.bin'] },
    { id: 'ghost', icons: ['4.ghost.bin'] },
    { id: 'new', icons: [] },
    { id: 'older-list' },
  ],
} as unknown as EditorData;

it('loads the open category first, then its neighbours, and then the others', async () => {
  stored.set(address('0.old.bin'), new Response('outdated'));
  await act(async () => root.render(<List data={data} open={1} />));
  await vi.waitFor(() => expect(stored.has(address('0.old.bin'))).toBe(false));
  expect(requests).toEqual(['1.trait.bin', '3.super.bin', '2.mod.bin', '4.ghost.bin']);
});

it('holds the pictures of the open category ready, and not those of its neighbours', async () => {
  drawsData = true;
  await act(async () => root.render(<List data={data} open={1} />));
  await vi.waitFor(() => expect(kind('/g.png')).toBe('data'));
  expect(['/a.png', '/b.jpg', '/m.png'].map(kind)).toEqual(['blob', 'blob', 'data']);
});

it('loads all of them on a page without categories, such as the Archive', async () => {
  function Page({ data }: { data: EditorData | null }) {
    useCategoryIcons(data);
    return null;
  }
  await act(async () => root.render(<Page data={null} />));
  await act(async () => root.render(<Page data={data} />));
  await vi.waitFor(() => expect(loadedIcon('/g.png')).toBeDefined());
  expect(requests).toEqual(['1.trait.bin', '2.mod.bin', '3.super.bin', '4.ghost.bin']);
});

it.each([
  ['a phone', () => vi.stubGlobal('matchMedia', () => ({ matches: true }))],
  [
    'save data',
    () => {
      vi.stubGlobal('navigator', { connection: { saveData: true } });
    },
  ],
])('on %s, loads only the open category and its neighbours', async (_, spare) => {
  spare();
  await act(async () => root.render(<List data={data} open={1} />));
  await vi.waitFor(() => expect(loadedIcon('/m.png')).toBeDefined());
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(new Set(requests)).toEqual(new Set(['1.trait.bin', '2.mod.bin', '3.super.bin']));
  await act(async () => root.render(<List data={data} open={3} />));
  await vi.waitFor(() => expect(loadedIcon('/g.png')).toBeDefined());
});
