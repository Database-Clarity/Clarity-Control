// G-PARITY on input (i), the published input today: every preset's bytes equal the held converter's.
import { expect, test } from 'vitest';
import { buildLegacy, legacyPresets } from '../src/index.js';
import { customJsonStringify } from '../src/converter/helpers.js';
import { expected, liveInput, sha256 } from './helpers.js';

const { bytes, input, identical } = liveInput();

test('input (i) is the pinned converter-v2-test file', () => {
  expect(sha256(bytes)).toBe(expected.live.inputSha256);
});

test.each(legacyPresets)(
  '%s differs from the held converter only by Bungie-identical rows',
  (preset) => {
    const active = buildLegacy(input, preset, { identical });
    if (preset !== 'crayon' && preset !== 'vaultZero') {
      expect(sha256(active)).toBe(expected.live.files[preset]);
      return;
    }
    const historical = buildLegacy(input, preset, { identical, retained: true });
    expect(sha256(historical)).toBe(expected.live.files[preset]);
    const rows = JSON.parse(new TextDecoder().decode(historical));
    const removed = identical.filter((hash) => Object.hasOwn(rows, hash));
    expect(removed).toHaveLength(54);
    for (const hash of removed) delete rows[hash];
    expect(new TextDecoder().decode(active)).toBe(
      customJsonStringify(rows, ['stat', 'multiplier', 'weaponTypes', 'classNames']),
    );
  },
  120_000,
);
