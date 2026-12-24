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

/** By icon path. While the page keeps the picture, a new `<img>` of it is drawn in its first frame. */
const pictures = new Map<string, HTMLImageElement>();
const loads = new Map<string, Promise<boolean>>();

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

/** The address of a picture that is ready to be drawn, if it is. */
export function loadedIcon(icon: string | undefined): string | undefined {
  return icon ? pictures.get(icon)?.src : undefined;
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

async function load(name: string): Promise<void> {
  const file = await read(name);
  let at = 4 + new DataView(file).getUint32(0, true);
  const list = (
    JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, at - 4))) as [string, number][]
  ).map(([path, bytes]) => ({ path, bytes: new Uint8Array(file, (at += bytes) - bytes, bytes) }));
  list.sort((a, b) => Number(next.has(b.path)) - Number(next.has(a.path)));
  const ready: Promise<void>[] = [];
  let until = await rest();
  for (const { path, bytes } of list) {
    if (performance.now() >= until) {
      // A file that is wanted sooner goes first.
      while (first && first !== name) await new Promise((resolve) => setTimeout(resolve, 20));
      until = await rest();
    }
    const type = path.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([bytes], { type }));
    ready.push(
      new Promise((resolve) => {
        image.onload = () => {
          pictures.set(path, image);
          resolve();
        };
        image.onerror = () => resolve();
      }),
    );
  }
  await Promise.all(ready);
  asked.clear();
}

let queue: string[] = [];
/** The file that the newest call waits for. */
let first: string | undefined;
/**
 * Loads files one after the other. A newer call takes over: its files come next, in its order.
 * Resolves with whether they are all there. A file that fails is tried again when asked again.
 */
export async function loadIconFiles(names: Iterable<string>): Promise<boolean> {
  const own = (queue = [...new Set(names)]);
  let complete = true;
  for (const name of own) {
    if (queue !== own) return false;
    if (!loads.has(name))
      loads.set(
        name,
        load(name).then(
          () => true,
          async () => {
            loads.delete(name);
            // A stored copy that cannot be read would fail on every visit.
            await (await openStorage())?.delete(folder + name).catch(() => undefined);
            return false;
          },
        ),
      );
    first = name;
    if (!(await loads.get(name))) complete = false;
    if (first === name) first = undefined;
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
  loads.clear();
  asked.clear();
  next.clear();
}
