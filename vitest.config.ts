import { relative } from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { HEAVY_WEIGHTS } from './.github/scripts/review_suite_tiers.mjs';

const skipFiles = (process.env.REVIEW_SUITE_SKIP_FILES ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

const baseExclude = ['**/node_modules/**', '**/dist/**', 'legacy/**', ...skipFiles];

class WeightedShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const weighted = files.map((spec) => {
      const path = relative(root, spec.moduleId).replaceAll('\\', '/');
      return { spec, path, weight: HEAVY_WEIGHTS[path] ?? 1 };
    });
    // Heaviest first, then by path, into the lightest shard: every shard
    // job computes the same assignment from the same file list.
    weighted.sort(
      (a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    const loads = new Array<number>(shard.count).fill(0);
    const mine: TestSpecification[] = [];
    for (const file of weighted) {
      const target = loads.indexOf(Math.min(...loads));
      loads[target] += file.weight;
      if (target === shard.index - 1) mine.push(file.spec);
    }
    return mine;
  }
}

export default defineConfig({
  test: {
    // CI runners are slow under a full parallel run; cold dynamic imports exceed 5s.
    testTimeout: 20_000,
    sequence: { sequencer: WeightedShardSequencer },
    projects: [
      {
        test: {
          name: 'isolated',
          testTimeout: 20_000,
          isolate: true,
          include: [
            'apps/**/*.{test,spec}.{ts,tsx}',
            'scripts/publisher/publisher-remote-*.test.ts',
            'scripts/publisher/publisher-simulator-*.test.ts',
          ],
          exclude: baseExclude,
        },
      },
      {
        test: {
          name: 'shared',
          testTimeout: 20_000,
          isolate: false,
          include: [
            'packages/**/*.{test,spec}.{ts,tsx}',
            'scripts/compendium/*.test.mjs',
            'scripts/weapon-section-inventory/*.test.mjs',
            'scripts/lost-text/*.test.mjs',
            'scripts/release-day/*.test.mjs',
            'scripts/publisher/*.test.ts',
            'scripts/globals/*.test.{ts,mjs}',
            'scripts/migrate/aliasGroupsBundle.test.ts',
            'scripts/mult-write/*.test.ts',
            'scripts/enhanced-arrow/*.test.ts',
            'scripts/bungie-baseline/*.test.ts',
            'scripts/cutover/**/*.test.ts',
            'scripts/dev-roles/*.test.mjs',
            'scripts/variant-forms/*.test.mjs',
            'scripts/compendium/coverage/compare.test.ts',
            'tools/local-ai/*.test.mjs',
            '.github/scripts/review_suite_*.test.mjs',
          ],
          exclude: [
            ...baseExclude,
            'scripts/publisher/publisher-remote-*.test.ts',
            'scripts/publisher/publisher-simulator-*.test.ts',
          ],
        },
      },
    ],
  },
});
