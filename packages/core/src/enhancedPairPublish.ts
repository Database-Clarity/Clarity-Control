import { removeMarkupComments } from './markup/comments.js';
import { markupBlocks } from './markup/syntax.js';

/** The two separate enhanced sources switching to shared English before cut-over. */
export const enhancedPublishPairs = [
  {
    name: 'Adhesive Ordnance',
    base: 3252937884,
    enhanced: 122204356,
    movedBlock: 'enhanced (\nvar pve = 410\nvar pvp = ?\n)',
  },
  {
    name: 'Carrion Munitions',
    base: 3018257738,
    enhanced: 843406310,
    movedBlock:
      'enhanced (\n//Enhanced Version\n<enhanced/> Insectoid robot damage is increased by ?%\n)',
  },
] as const;

export type EnhancedPublishPair = (typeof enhancedPublishPairs)[number];
export const enhancedPairPublishCapability = 'enhancedPairPublishV1';

export function sharedEnhancedEnglish(pair: EnhancedPublishPair, english: string | undefined) {
  return english?.trim() === `import main from ${pair.base}`;
}

function hasMovedBlock(pair: EnhancedPublishPair, base: string | undefined) {
  if (base === undefined) return false;
  // A source comment can change without changing the enhanced content that moved to the base.
  const source = removeMarkupComments(base);
  const moved = removeMarkupComments(pair.movedBlock);
  for (const { from, to } of markupBlocks(source, /^enhanced \($/gm))
    if (source.slice(from, to) === moved) return true;
  return false;
}

/** The moved block keeps the fence active if the saved enhanced import changes after review. */
export function switchingEnhancedPair(
  pair: EnhancedPublishPair,
  base: string | undefined,
  enhanced: string | undefined,
  liveEnhanced: string | undefined,
) {
  return (
    !sharedEnhancedEnglish(pair, liveEnhanced) &&
    (sharedEnhancedEnglish(pair, enhanced) || hasMovedBlock(pair, base))
  );
}

/** A publication can select both members yet carry only one new English source. */
export function splitComposedEnhancedPair(
  pair: EnhancedPublishPair,
  base: string | undefined,
  enhanced: string | undefined,
  liveBase: string | undefined,
  liveEnhanced: string | undefined,
) {
  // A spelling or markup change can alter English bytes without switching its source.
  const baseMoved = switchingEnhancedPair(pair, base, undefined, liveEnhanced);
  const enhancedMoved = switchingEnhancedPair(pair, undefined, enhanced, liveEnhanced);
  return baseMoved !== enhancedMoved || (base !== liveBase) !== (enhanced !== liveEnhanced);
}

export const enhancedPairPublishMessage = ({ name }: EnhancedPublishPair) =>
  `${name} (base) and ${name} (enhanced) must publish together.`;
