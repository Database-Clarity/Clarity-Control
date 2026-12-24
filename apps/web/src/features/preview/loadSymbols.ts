/**
 * Loads the pictures of the text symbols (28 KB) when the editor's data has arrived: they must not
 * hold up the first screen, and are there before the first text. Without them a symbol comes from
 * Bungie, as on the Feedback site, which shows one text and does without this file.
 */
export function loadSymbols(): void {
  import('./symbols.scss').catch(() => undefined);
}
