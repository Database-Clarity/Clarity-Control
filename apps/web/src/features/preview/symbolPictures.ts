import kinetic from './assets/symbols/kinetic.webp?inline';
import arc from './assets/symbols/arc.webp?inline';
import solar from './assets/symbols/solar.webp?inline';
import voidSymbol from './assets/symbols/void.webp?inline';
import stasis from './assets/symbols/stasis.webp?inline';
import strand from './assets/symbols/strand.webp?inline';
import primary from './assets/symbols/primary.webp?inline';
import special from './assets/symbols/special.webp?inline';
import heavy from './assets/symbols/heavy.webp?inline';
import barrier from './assets/symbols/barrier.webp?inline';
import overload from './assets/symbols/overload.webp?inline';
import unstoppable from './assets/symbols/unstoppable.webp?inline';

/**
 * The game's own symbols: Bungie's pictures, pixel for pixel, as lossless WebP (28 KB together).
 * TooltipPreview.module.scss draws them, and names Bungie's file of each.
 */
export const symbolPictures = {
  kinetic,
  arc,
  solar,
  void: voidSymbol,
  stasis,
  strand,
  primary,
  special,
  heavy,
  barrier,
  overload,
  unstoppable,
};
