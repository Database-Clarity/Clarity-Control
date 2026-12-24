import { sparesData } from '../../services/iconFiles';

/**
 * Loads the pictures of the text symbols (28 KB), so that they are there before the first text.
 * They come beside the editor's data, or, on a phone and a slow line, once that has arrived: they
 * must not hold up the first screen. Without them a symbol comes from Bungie, as on the Feedback
 * site, which shows one text and does without this file.
 */
export function loadSymbols(when: 'beside data' | 'after data'): void {
  if (when === 'beside data' && sparesData()) return;
  import('./symbols.scss').catch(() => undefined);
}
