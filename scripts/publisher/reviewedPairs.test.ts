import { describe, expect, it } from 'vitest';
import { enhancedPublishPairs, type Tooltip } from '../../packages/core/src/index.js';
import { buildLegacy, type LegacyInput } from '../../packages/export/src/legacy.js';
import { proveRewrittenEnhancedPairOutputs } from './consumerOutput.js';
import { composedEnhancedPairRewrites, splitEnhancedPair } from './selection.js';
import type { Tree } from './git.js';

const pair = enhancedPublishPairs[0];
const { base, enhanced } = pair;
const hashes: number[] = [base, enhanced];
const liveBase = 'Old description.\n\nenhanced (\nPrevious bonus.\n)';
const liveEnhanced = 'Separate description.';
const shared = `import main from ${base}`;
const rewrite = 'Rewritten description. {{Base amount}{Enhanced amount}}';
const document = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedBy: 'alice', updatedAt: '2026-11-29T00:00:00Z' } },
});

function selection(baseText: string, enhancedText: string, effective = hashes) {
  const saved = [document(base, baseText), document(enhanced, enhancedText)];
  const files: Record<string, unknown> = {
    [`live/tooltips/${base}.json`]: document(base, liveBase),
    [`live/tooltips/${enhanced}.json`]: document(enhanced, liveEnhanced),
    [`tooltips/${base}.json`]: saved[0],
    [`tooltips/${enhanced}.json`]: saved[1],
  };
  const reader = { read: <T>(_tree: Tree, path: string) => files[path] as T | undefined };
  const proposed = saved.filter(({ hash }) => effective.includes(hash));
  const rewrites = composedEnhancedPairRewrites(reader, {}, effective, {}, proposed);
  return {
    rewrites,
    refused: splitEnhancedPair(reader, {}, effective, {}, proposed),
    withProof: splitEnhancedPair(reader, {}, effective, {}, proposed, rewrites),
  };
}

function intermediate(baseText: string, enhancedText: string): LegacyInput {
  const published = {
    name: pair.name,
    uploadedBy: 'alice',
    lastUpload: 0,
    inLiveDatabase: true,
    uploadToLive: true,
    updateTracker: { descriptions: {} },
  };
  return {
    perks: {
      ...Object.fromEntries(
        [1, 2, 3].map((hash) => [
          hash,
          { ...published, hash, type: 'Weapon Trait' as const, editor: {} },
        ]),
      ),
      [base]: {
        ...published,
        hash: base,
        type: 'Weapon Trait',
        editor: { en: { main: baseText, secondary: baseText } },
      },
      [enhanced]: {
        ...published,
        hash: enhanced,
        type: 'Weapon Trait Enhanced',
        editor: { en: { main: enhancedText, secondary: enhancedText } },
      },
    },
  };
}

describe('reviewed enhanced pair rewrites', () => {
  it.each([rewrite, 'Different prose.\n\nenhanced (\nA new extra benefit.\n)'])(
    'requires converter proof for changed variant wording (%s)',
    (text) => {
      const result = selection(text, shared);
      expect(result.rewrites).toEqual([pair]);
      expect(result.refused?.hash).toBe(base);
      expect(result.withProof).toBeUndefined();
      expect(() =>
        proveRewrittenEnhancedPairOutputs(buildLegacy, intermediate(text, shared), [pair]),
      ).not.toThrow();
    },
  );

  it.each([
    ['unchanged base', liveBase, shared, hashes],
    ['unrelated prose', liveBase.replace('Old description.', 'New description.'), shared, hashes],
    [
      'comments in the old block',
      liveBase.replace('Previous bonus.', '// comment\nPrevious bonus.'),
      shared,
      hashes,
    ],
    ['non-plain enhanced import', rewrite, `${shared}\nvar bonus = 5`, hashes],
    ['unchanged enhanced source', rewrite, liveEnhanced, hashes],
    ['missing enhanced', rewrite, shared, [base]],
    ['missing base', rewrite, shared, [enhanced]],
  ] as const)(
    'refuses a %s case without a converter exception',
    (_label, before, after, effective) => {
      const result = selection(before, after, [...effective]);
      expect(result.rewrites).toEqual([]);
      expect(result.withProof).toBeDefined();
    },
  );

  it('refuses equal or missing English even when both input rows exist', () => {
    expect(() =>
      proveRewrittenEnhancedPairOutputs(buildLegacy, intermediate('Same.', shared), [pair]),
    ).toThrow('Could not prove both versions');
    const wrongPreset: typeof buildLegacy = (input, preset) =>
      preset === 'clarityV2' ? new TextEncoder().encode('{}') : buildLegacy(input, preset);
    expect(() =>
      proveRewrittenEnhancedPairOutputs(wrongPreset, intermediate(rewrite, shared), [pair]),
    ).toThrow('clarityV2');
  });
});
