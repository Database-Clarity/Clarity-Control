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

/** The moved block keeps the fence active if the saved enhanced import changes after review. */
export function switchingEnhancedPair(
  pair: EnhancedPublishPair,
  base: string | undefined,
  enhanced: string | undefined,
  liveEnhanced: string | undefined,
) {
  return (
    !sharedEnhancedEnglish(pair, liveEnhanced) &&
    (sharedEnhancedEnglish(pair, enhanced) ||
      !!base?.replaceAll('\r\n', '\n').includes(pair.movedBlock))
  );
}

/** A batch can select both members yet compose only one new English source. */
export function splitComposedEnhancedPair(
  base: string | undefined,
  enhanced: string | undefined,
  liveBase: string | undefined,
  liveEnhanced: string | undefined,
) {
  return (base !== liveBase) !== (enhanced !== liveEnhanced);
}

export const enhancedPairPublishMessage = ({ name }: EnhancedPublishPair) =>
  `${name} (base) and ${name} (enhanced) must publish together.`;
