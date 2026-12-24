import { phoneQuery } from '../ui/useMedia';
import { generatorSource } from './generatorSource';

/**
 * The game's icons, from the item generator: one file per category that holds Bungie's own
 * pictures, unchanged (the generator's src/v2/icons.ts writes them). `icons` of a category names
 * the files it needs. Each name holds a hash of the content, so the browser's own storage keeps a
 * file for as long as the item list names it, and a later visit asks for nothing.
 */
const folder = `${generatorSource}/icons/`;
const storage = 'clarity-icons-v1';
/** Milliseconds of work in one go, so that a key press never waits longer. */
const slice = 8;

/** Pictures held ready besides those of the open category. Chrome takes some 55 KB for each. */
const maxReady = 600;

interface Picture {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
  url?: string;
}
/** By icon path, as they are in the files: about 16 MB for all of them. */
const pictures = new Map<string, Picture>();
/** The ones a new `<img>` can draw in its first frame without any work, the last used at the end. */
const ready = new Map<string, HTMLImageElement>();
const loads = new Map<string, Promise<string[]>>();
/** Whether this browser also draws a data address in its first frame. Safari does not. */
let drawsData: Promise<boolean> | undefined;
let dataDraws = false;

/** What a step shows next. It is prepared first, and asked from Bungie while its file downloads. */
let next = new Set<string>();
let downloads = 0;
const asked = new Map<string, HTMLImageElement>();
function askBungie() {
  for (const icon of next) {
    const url = pictures.has(icon) || asked.has(icon) ? undefined : bungieIcon(icon);
    if (!url) continue;
    const image = new Image();
    image.fetchPriority = 'low';
    image.src = url;
    asked.set(icon, image);
  }
}
export function expectIcons(icons: Iterable<string>): void {
  next = new Set(icons);
  if (downloads) askBungie();
}

const bungie = 'https://www.bungie.net';
/** An icon's own address: a manifest path on bungie.net, or an https URL. */
export function bungieIcon(icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  const url = icon.startsWith('/') ? `${bungie}${icon}` : icon;
  return /^https:\/\//i.test(url) ? url : undefined;
}

/** An address that a new `<img>` draws in its first frame, if this icon has one. */
export function loadedIcon(icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  const image = ready.get(icon);
  if (image) return image.src;
  const picture = dataDraws ? pictures.get(icon) : undefined;
  return picture && (picture.url ??= dataUrl(picture));
}
function dataUrl({ bytes, type }: Picture): string {
  let text = '';
  // In parts: a call takes only so many arguments.
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return `data:${type};base64,${btoa(text)}`;
}
async function testData(): Promise<boolean> {
  const image = new Image();
  image.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
  // The microtasks after a commit run before its frame is drawn.
  await null;
  await null;
  return (dataDraws = image.complete && image.naturalWidth > 0);
}

/** Phones, slow lines, and "save data" load only what a person is close to. */
export function sparesData(): boolean {
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return (
    !!connection?.saveData ||
    /^(slow-2g|2g|3g)$/.test(connection?.effectiveType ?? '') ||
    !!globalThis.matchMedia?.(phoneQuery).matches
  );
}

/**
 * Resolves when the page has nothing else to do. An idle callback would leave long pauses between
 * the slices; Safari has neither.
 */
const rest = () =>
  new Promise<number>((resolve) => {
    const { scheduler } = window as unknown as {
      scheduler?: { postTask?(run: () => void, options: { priority: 'background' }): unknown };
    };
    const run = () => resolve(performance.now() + slice);
    if (scheduler?.postTask) void scheduler.postTask(run, { priority: 'background' });
    else setTimeout(run, 20);
  });

/** Blocked or full storage only means that the next visit downloads the file again. */
const openStorage = () => globalThis.caches?.open(storage).catch(() => undefined);

async function read(name: string): Promise<ArrayBuffer> {
  const url = folder + name;
  const kept = await openStorage();
  const found = await kept?.match(url).catch(() => undefined);
  if (found) return found.arrayBuffer();
  downloads++;
  askBungie();
  try {
    // `no-store`: a second copy in the browser's HTTP cache would only take up room.
    const response = await fetch(url, { cache: 'no-store', priority: 'low' });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    await kept?.put(url, new Response(bytes)).catch(() => undefined);
    return bytes;
  } finally {
    downloads--;
  }
}

async function load(name: string): Promise<string[]> {
  const file = await read(name);
  let at = 4 + new DataView(file).getUint32(0, true);
  const list = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, at - 4))) as [
    path: string,
    bytes: number,
  ][];
  for (const [path, bytes] of list) {
    const type = path.endsWith('.png') ? 'image/png' : 'image/jpeg';
    pictures.set(path, { bytes: new Uint8Array(file, at, bytes), type });
    at += bytes;
  }
  asked.clear();
  return list.map(([path]) => path);
}

/** A stored copy that cannot be read would fail on every visit. */
async function forget(name: string, error: unknown): Promise<never> {
  loads.delete(name);
  await (await openStorage())?.delete(folder + name).catch(() => undefined);
  throw error;
}

let queue: string[] = [];

/** Makes pictures ready, the next ones first, until a newer call of `loadIconFiles` takes over. */
async function prepare(paths: string[], own: string[]): Promise<void> {
  const waits: Promise<void>[] = [];
  let until = 0;
  for (const path of paths.sort((a, b) => Number(next.has(b)) - Number(next.has(a)))) {
    const kept = ready.get(path);
    if (kept) {
      ready.delete(path);
      ready.set(path, kept);
      continue;
    }
    if (performance.now() >= until) until = await rest();
    if (queue !== own) return;
    const picture = pictures.get(path);
    // A damaged one was dropped the first time: it comes from Bungie.
    if (!picture) continue;
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([picture.bytes], { type: picture.type }));
    waits.push(
      new Promise((resolve) => {
        image.onload = () => {
          ready.set(path, image);
          resolve();
        };
        image.onerror = () => {
          pictures.delete(path);
          resolve();
        };
      }),
    );
  }
  await Promise.all(waits);
}

function start(name: string): Promise<string[]> {
  let file = loads.get(name);
  if (!file) {
    file = load(name).catch((error) => forget(name, error));
    loads.set(name, file);
  }
  return file;
}
async function startStored(name: string): Promise<void> {
  if (await (await openStorage())?.match(folder + name)) await start(name);
}

/**
 * Loads files one after the other, and holds the pictures of the files in `open` ready. A newer
 * call takes over: its files come next, in its order. Resolves with whether they are all there. A
 * file that fails is tried again when asked again.
 */
export async function loadIconFiles(
  names: Iterable<string>,
  open: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  const own = (queue = [...new Set(names)]);
  const all = !(await (drawsData ??= testData()));
  const current = new Set<string>();
  let complete = true;
  // A list draws from the bytes, so none of its stored files waits until another's pictures are
  // ready. Downloads stay in turn: together, each would take longer.
  for (const name of open) startStored(name).catch(() => undefined);
  for (const name of own) {
    if (queue !== own) return false;
    try {
      const paths = await start(name);
      if (!all && !open.has(name)) continue;
      paths.forEach((path) => current.add(path));
      await prepare([...paths], own);
    } catch {
      complete = false;
    }
  }
  if (queue !== own) return false;
  for (const [path, image] of ready) {
    if (all || ready.size <= maxReady) break;
    if (current.has(path)) continue;
    ready.delete(path);
    URL.revokeObjectURL(image.src);
  }
  return complete;
}

/** Removes stored files that the item list no longer names. */
export async function dropOldIconFiles(current: ReadonlySet<string>): Promise<void> {
  const kept = await openStorage();
  for (const request of (await kept?.keys().catch(() => undefined)) ?? [])
    if (!current.has(request.url.slice(folder.length))) await kept!.delete(request);
}

/** Tests only. */
export function resetIconFilesForTests(): void {
  pictures.clear();
  ready.clear();
  loads.clear();
  drawsData = undefined;
  dataDraws = false;
  asked.clear();
  next.clear();
}
