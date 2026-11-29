import { expect, it } from 'vitest';
import { exportLegacy, type Tooltip } from '../../packages/core/src/index.js';
import { applyPublicationDelta } from '../r1128-enhanced-arrow/consumer-proof.js';

it('detects an after-only export change and keeps unrelated held rows', () => {
  const tooltip: Tooltip = {
    hash: 123,
    text: { en: { text: 'Before.', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'alice' } },
    associated: [],
  };
  const before = exportLegacy([tooltip], 0);
  const next = structuredClone(tooltip);
  next.text.en!.text = 'After.';
  const after = exportLegacy([next], 0);
  const unrelated = { hash: 10, aliasOf: 123, aliasKind: 'name' };
  const live = { perks: { ...before, 10: unrelated }, databaseSettings: {} };
  const held = Buffer.from(JSON.stringify(live, null, 2));

  expect(applyPublicationDelta(held, before, before)).toBe(held);
  const changed = applyPublicationDelta(held, before, after);
  expect(changed.equals(held)).toBe(false);
  expect(JSON.parse(changed.toString()).perks).toEqual({ ...after, 10: unrelated });
});
