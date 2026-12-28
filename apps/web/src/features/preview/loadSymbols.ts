import { sparesData } from '../../ui/useMedia';

/** Set once a visit has loaded the pictures: they are in the browser's cache from then on. */
const cached = 'clarity-symbols-cached';
let pictures: Record<string, string> | undefined;
let started = false;
let wanted = false;
function show() {
  if (!pictures || !wanted) return;
  for (const [name, picture] of Object.entries(pictures))
    document.documentElement.style.setProperty(`--symbol-${name}`, `url(${picture})`);
  pictures = undefined;
}

/**
 * Loads the pictures of the text symbols (28 KB), so that they are there before the first text.
 * They come beside the page's data, or, on a phone and a slow line, once that has arrived: they
 * must not hold up the first screen. The Feedback site shows one text, and asks for them only if it
 * has a symbol. Without them a symbol comes from Bungie.
 */
export function loadSymbols(when: 'beside data' | 'after data'): void {
  if (started || typeof document === 'undefined') return;
  if (when === 'beside data' && sparesData()) return;
  load();
}
function load(): void {
  started = true;
  import('./symbolPictures')
    .then(
      ({ symbolPictures }) => {
        pictures = symbolPictures;
        show();
        localStorage.setItem(cached, '1');
      },
      // The next data asks again.
      () => void (started = false),
    )
    .catch(() => undefined);
}

/** Goes with the commit that shows the data: a change of its own would cost one more frame. */
export function showSymbols(): void {
  wanted = true;
  show();
}

// A later visit has them at the very start, for the symbol buttons of the first screen as well.
try {
  if (localStorage.getItem(cached)) {
    wanted = true;
    load();
  }
} catch {
  // No storage, or a blocked one: this visit is like the first.
}
