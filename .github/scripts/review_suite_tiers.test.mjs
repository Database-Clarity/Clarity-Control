import { describe, expect, it } from 'vitest';
import { HEAVY_TESTS, matchPath, planTier } from './review_suite_tiers.mjs';

const allExist = () => true;

describe('review_suite_tiers', () => {
  it('matches nested and direct children with /** globs', () => {
    expect(matchPath('packages/export/src/index.ts', 'packages/export/**')).toBe(true);
    expect(matchPath('packages/export/build.mjs', 'packages/export/**')).toBe(true);
    expect(matchPath('apps/web/src/App.tsx', 'packages/export/**')).toBe(false);
    expect(matchPath('.github/scripts/review_suite_tiers.mjs', '.github/scripts/review_suite_*')).toBe(
      true,
    );
  });

  it('skips all heavy files on an unrelated web-only change', () => {
    const plan = planTier({
      changedFiles: ['apps/web/src/features/compendium/CompendiumPanel.tsx'],
      existingCheck: allExist,
    });
    expect(plan.tier).toBe('fast');
    expect(plan.reason).toBe('diff-filtered');
    expect(plan.runHeavyFiles).toEqual([]);
    expect(plan.skipFiles).toEqual(Object.keys(HEAVY_TESTS).sort());
  });

  it('triggers export, publisher, and web previewCore on a packages/export change', () => {
    const plan = planTier({
      changedFiles: ['packages/export/src/v2/compile.ts'],
      existingCheck: allExist,
    });
    expect(plan.tier).toBe('fast');
    expect(plan.runHeavyFiles).toContain('packages/export/test/v2.test.ts');
    expect(plan.runHeavyFiles).toContain('packages/export/test/site/build-pins.test.ts');
    expect(plan.runHeavyFiles).toContain('scripts/publisher/publisher-remote-1.test.ts');
    expect(plan.runHeavyFiles).toContain('apps/web/src/features/exports/previewCore.test.ts');
    expect(plan.skipFiles).toContain('apps/worker/test/reports.test.ts');
    expect(plan.skipFiles).toContain('apps/web/src/features/history/HistoryEntry.test.tsx');
  });

  it('triggers worker, publisher, and export site builds on an apps/worker change', () => {
    const plan = planTier({
      changedFiles: ['apps/worker/src/reports.ts'],
      existingCheck: allExist,
    });
    expect(plan.tier).toBe('fast');
    expect(plan.runHeavyFiles).toContain('apps/worker/test/reports.test.ts');
    expect(plan.runHeavyFiles).toContain('scripts/publisher/publisher-remote-1.test.ts');
    expect(plan.runHeavyFiles).toContain('packages/export/test/site/build-outcomes.test.ts');
    expect(plan.skipFiles).toContain('packages/export/test/parity-live.test.ts');
  });

  it('runs full tier on global triggers, --full, review/full/*, [ci-full], or missing diff', () => {
    const cases = [
      { changedFiles: ['vitest.config.ts'], expectedReason: 'global-trigger' },
      { changedFiles: ['.github/workflows/review-suite.yml'], expectedReason: 'global-trigger' },
      { changedFiles: ['apps/web/src/App.tsx'], forceFull: true, expectedReason: 'manual-full' },
      {
        changedFiles: ['apps/web/src/App.tsx'],
        ref: 'refs/heads/review/full/deploy-check',
        expectedReason: 'branch-full',
      },
      {
        changedFiles: ['apps/web/src/App.tsx'],
        commitMessage: 'Deploy prep [ci-full]',
        expectedReason: 'commit-flag',
      },
      { changedFiles: null, expectedReason: 'diff-unavailable' },
    ];
    for (const c of cases) {
      const plan = planTier({ ...c, existingCheck: allExist });
      expect(plan.tier, c.expectedReason).toBe('full');
      expect(plan.reason).toBe(c.expectedReason);
      expect(plan.skipFiles).toEqual([]);
      expect(plan.runHeavyFiles).toEqual(Object.keys(HEAVY_TESTS).sort());
    }
  });

  it('ignores non-existent heavy files so parallel web-lane deletions never break gating', () => {
    const plan = planTier({
      changedFiles: ['apps/web/src/features/compendium/CompendiumPanel.tsx'],
      existingCheck: (path) => !path.startsWith('apps/web/'),
    });
    expect(plan.skipFiles.some((f) => f.startsWith('apps/web/'))).toBe(false);
    expect(plan.skipFiles).toContain('packages/export/test/v2.test.ts');
  });
});
