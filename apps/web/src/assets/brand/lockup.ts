/*
 * The header lockup. lk-r2-k75 (owner 2026-11-03: "go with k75 for now but retain j75").
 * Swapping the logo is a one-file change: point these two imports at the other pair
 * (lockup-j75-*.svg is kept) or at final artwork. Brand.tsx and CSS do not change.
 * Source artwork is the owner's, exported from the design round (overhaul-r3-fable/shots/lockups-svg).
 * Light is the outlined version, not an inversion of dark.
 * 2026-11-04: the Control word was rebuilt at Clarity's own scale (lowercase x-height 413.5, Orbitron 800), with
 * the bar lifted into the i-dot band; the viewBox is 6005 x 1020 (was 5512), so the header lockup is ~9% wider.
 * 2026-11-30: Control moved 228 units left, so the word gap is 112 (twice the 56-unit letter spacing);
 * the viewBox is 5777 x 1020.
 */
import dark from './lockup-k75-dark.svg';
import light from './lockup-k75-light.svg';
import markDark from './mark-dark.svg';
import markLight from './mark-light.svg';

export const lockup = { dark, light } as const;

/** The diamond mark alone (the favicon artwork): bare on dark, on its black backdrop on light. */
export const mark = { dark: markDark, light: markLight } as const;
