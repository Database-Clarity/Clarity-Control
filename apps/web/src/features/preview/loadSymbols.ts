import { sparesData } from '../../services/iconFiles';

/** Set once a visit has loaded the pictures: they are in the browser's cache from then on. */
const cached = 'clarity-symbols-cached';
let pictures: Record<string, string> | undefined;
let wanted = false;
function show() {
  if (!pictures || !wanted) return;
  for (const [name, picture] of Object.entries(pictures))
    document.documentElement.style.setProperty(`--symbol-${name}`, `url(${picture})`);
  pictures = undefined;
}

/**
 * Loads the pictures of the text symbols (28 KB), so that they are there before the first text.
 * They come beside the editor's data, or, on a phone and a slow line, once that has arrived: they
 * must not hold up the first screen. Without them a symbol comes from Bungie, as on the Feedback
 * site, which shows one text and does without this file.
 */
export function loadSymbols(when: 'beside data' | 'after data'): void {
  if (wanted || typeof document === 'undefined') return;
  if (when === 'beside data' && sparesData()) return;
  load();
}
function load(): void {
  import('./symbolPictures')
    .then(({ symbolPictures }) => {
      pictures = symbolPictures;
      show();
      localStorage.setItem(cached, '1');
    })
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
