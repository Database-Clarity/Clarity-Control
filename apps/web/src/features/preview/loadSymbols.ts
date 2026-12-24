import { sparesData } from '../../services/iconFiles';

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
  import('./symbolPictures').then(
    ({ symbolPictures }) => {
      pictures = symbolPictures;
      show();
    },
    () => undefined,
  );
}

/** Goes with the commit that shows the data: a change of its own would cost one more frame. */
export function showSymbols(): void {
  wanted = true;
  show();
}
