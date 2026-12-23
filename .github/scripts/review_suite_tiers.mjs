import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Paths that can affect every heavy test (dependency, test, TypeScript, or CI gate config).
 * Erring wide: any touch here runs the full tier.
 */
export const GLOBAL_TRIGGERS = [
  'package.json',
  'package-lock.json',
  'vitest.config.ts',
  'tsconfig.json',
  '.github/workflows/review-suite.yml',
  '.github/workflows/review-suite-blacksmith.yml',
  '.github/scripts/review_suite_*',
];

const EXPORT_TRIGGERS = ['packages/export/**', 'packages/core/**', 'config/**'];
const EXPORT_SITE_TRIGGERS = [
  'packages/export/**',
  'packages/core/**',
  'apps/worker/**',
  'config/**',
];
const PUBLISHER_TRIGGERS = [
  'scripts/publisher/**',
  'scripts/build-report-items.mjs',
  'scripts/reports/**',
  'scripts/migrate/**',
  // Bundled into the publisher template (publisher.ts, selection.ts).
  'scripts/schedule-prepare/**',
  'apps/web/src/features/review/**',
  // Global usages precomputed by the publisher (bundleAt).
  'scripts/globals/census.ts',
  'apps/web/src/features/globals/usages.ts',
  'apps/web/src/features/globals/usageStamp.ts',
  'apps/web/src/services/draftKeys.ts',
  'apps/web/src/services/globalDrafts.ts',
  'apps/web/src/features/navigation/canonicalHash.ts',
  'apps/web/src/features/editor/references.ts',
  'apps/web/src/services/tooltipImports.ts',
  'apps/web/src/services/translationAge.ts',
  // Feedback item lists built by the publisher (bundleAt).
  'apps/web/src/features/reports/reportItems.ts',
  'apps/web/src/features/navigation/catalogItem.ts',
  'apps/web/src/features/tooltip/variantForm.ts',
  'packages/core/**',
  'packages/export/**',
  'apps/worker/**',
  'config/**',
];
const WORKER_REPORTS_TRIGGERS = [
  'apps/worker/**',
  'packages/core/**',
  'scripts/reports/**',
  'config/**',
];
// The mounted web flow tests import most of the app (features, ui, the converter): any web change.
const WEB_APP_TRIGGERS = ['apps/web/**', 'packages/core/**', 'packages/export/**', 'config/**'];

/**
 * Full-tier heavy test files: today's SLOW_FILES plus every file over ~15 s on CI.
 * Each entry maps the repo-relative test path to its shard bin-packing weight (seconds)
 * and the repo-relative path globs whose changes must trigger it.
 */
export const HEAVY_TESTS = {
  // Export site dry-run harness tests (split from build.test.ts for parallel CI sharding)
  'packages/export/test/site/build-pins.test.ts': { weight: 52, triggers: EXPORT_SITE_TRIGGERS },
  'packages/export/test/site/build-retention.test.ts': {
    weight: 68,
    triggers: EXPORT_SITE_TRIGGERS,
  },
  'packages/export/test/site/build-outcomes.test.ts': {
    weight: 64,
    triggers: EXPORT_SITE_TRIGGERS,
  },

  // Export parity, format v2, element tags, alias groups, and set-bonus real-data tests
  'packages/export/test/v2.test.ts': { weight: 20, triggers: EXPORT_TRIGGERS },
  'packages/export/test/alias-groups.test.ts': { weight: 15, triggers: EXPORT_TRIGGERS },
  'packages/export/test/element-tags.test.ts': { weight: 8, triggers: EXPORT_TRIGGERS },
  'packages/export/test/parity-editor-data.test.ts': { weight: 8, triggers: EXPORT_TRIGGERS },
  'packages/export/test/parity-live.test.ts': { weight: 7, triggers: EXPORT_TRIGGERS },
  'packages/export/test/set-bonus-real-1.test.ts': { weight: 4, triggers: EXPORT_TRIGGERS },
  'packages/export/test/set-bonus-real-2.test.ts': { weight: 4, triggers: EXPORT_TRIGGERS },
  'packages/export/test/set-bonus-real-3.test.ts': { weight: 3, triggers: EXPORT_TRIGGERS },
  'packages/export/test/set-bonus-real-4.test.ts': { weight: 3, triggers: EXPORT_TRIGGERS },

  // Publisher repository, batch, template, and handoff contracts (contract suites split for CI sharding)
  'scripts/publisher/publisher-remote-1.test.ts': { weight: 65, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/publisher-remote-2.test.ts': { weight: 65, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/publisher-remote-3.test.ts': { weight: 65, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/publisher-simulator-1.test.ts': { weight: 55, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/publisher-simulator-2.test.ts': { weight: 55, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/batch.test.ts': { weight: 57, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/remote.test.ts': { weight: 7, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/template.test.ts': { weight: 20, triggers: PUBLISHER_TRIGGERS },
  'scripts/publisher/handoff.test.ts': { weight: 17, triggers: PUBLISHER_TRIGGERS },

  // Worker local D1 reports suite
  'apps/worker/test/reports.test.ts': { weight: 36, triggers: WORKER_REPORTS_TRIGGERS },

  // Heavy web tests (previous SLOW_FILES and >15 s baseline files; ignored if removed by web lane)
  'apps/web/src/features/exports/previewCore.test.ts': {
    weight: 8,
    triggers: [
      'apps/web/src/features/exports/**',
      'apps/web/package.json',
      'apps/web/tsconfig.json',
      'apps/web/vite.config.*',
      'packages/export/**',
      'packages/core/**',
      'config/**',
    ],
  },
  'apps/web/src/features/queue/worklistStepping.test.tsx': {
    weight: 19,
    triggers: WEB_APP_TRIGGERS,
  },
  'apps/web/src/features/tooltip/TooltipPage.upcoming.test.tsx': {
    weight: 17,
    triggers: WEB_APP_TRIGGERS,
  },
};

export const HEAVY_WEIGHTS = Object.fromEntries(
  Object.entries(HEAVY_TESTS).map(([file, entry]) => [file, entry.weight]),
);

const FULL_COMMIT_FLAG = /\[(?:ci-full|full-suite)\]/i;

/** Match a repo-relative POSIX path against one glob pattern. */
export function matchPath(filePath, pattern) {
  const normalized = filePath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (posix.matchesGlob(normalized, pattern)) return true;
  // Support `dir/**` matching direct children as well as nested files.
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -2);
    if (normalized.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Decide which heavy files run and which are skipped for a list of changed paths.
 * Existing files only are reported so renames/removals in parallel lanes stay safe.
 */
export function planTier({
  changedFiles,
  forceFull = false,
  ref = '',
  commitMessage = '',
  existingCheck = existsSync,
}) {
  const existingHeavy = Object.keys(HEAVY_TESTS)
    .filter((file) => existingCheck(file))
    .sort();

  const fullReason = forceFull
    ? 'manual-full'
    : ref.startsWith('refs/heads/review/full/') || ref.startsWith('review/full/')
      ? 'branch-full'
      : FULL_COMMIT_FLAG.test(commitMessage)
        ? 'commit-flag'
        : changedFiles === null
          ? 'diff-unavailable'
          : null;

  if (fullReason) {
    return {
      tier: 'full',
      reason: fullReason,
      runHeavyFiles: existingHeavy,
      skipFiles: [],
    };
  }

  const globalHit = changedFiles.some((changed) =>
    GLOBAL_TRIGGERS.some((pattern) => matchPath(changed, pattern)),
  );
  if (globalHit) {
    return {
      tier: 'full',
      reason: 'global-trigger',
      runHeavyFiles: existingHeavy,
      skipFiles: [],
    };
  }

  const runHeavyFiles = [];
  const skipFiles = [];
  for (const file of existingHeavy) {
    const triggers = HEAVY_TESTS[file].triggers;
    const hit = changedFiles.some(
      (changed) =>
        changed === file || triggers.some((pattern) => matchPath(changed, pattern)),
    );
    if (hit) runHeavyFiles.push(file);
    else skipFiles.push(file);
  }

  return {
    tier: skipFiles.length === 0 ? 'full' : 'fast',
    reason: skipFiles.length === 0 ? 'all-heavy-triggered' : 'diff-filtered',
    runHeavyFiles,
    skipFiles,
  };
}

function gitStdout(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function changedFilesFromBase(baseRef) {
  try {
    const mergeBase = gitStdout(['merge-base', baseRef, 'HEAD']);
    if (!/^[0-9a-f]{40}$/.test(mergeBase)) return null;
    const out = gitStdout(['diff', '--name-only', `${mergeBase}..HEAD`]);
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  } catch {
    return null;
  }
}

function readHeadCommitMessage() {
  try {
    return gitStdout(['log', '-1', '--format=%B', 'HEAD']);
  } catch {
    return '';
  }
}

function main() {
  const args = process.argv.slice(2);
  let baseRef = 'origin/v2';
  let forceFull = process.env.REVIEW_SUITE_FORCE_FULL === '1';
  let ref = process.env.GITHUB_REF ?? '';
  let githubOutput = process.env.GITHUB_OUTPUT ?? '';
  let githubEnv = process.env.GITHUB_ENV ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--full') forceFull = true;
    else if (arg === '--base' && args[i + 1]) baseRef = args[++i];
    else if (arg === '--ref' && args[i + 1]) ref = args[++i];
    else if (arg === '--github-output' && args[i + 1]) githubOutput = args[++i];
    else if (arg === '--github-env' && args[i + 1]) githubEnv = args[++i];
  }

  const commitMessage = readHeadCommitMessage();
  const changedFiles = forceFull ? [] : changedFilesFromBase(baseRef);
  const plan = planTier({ changedFiles, forceFull, ref, commitMessage });
  const skippedCsv = plan.skipFiles.length > 0 ? plan.skipFiles.join(',') : 'none';

  if (githubOutput) {
    appendFileSync(
      githubOutput,
      `tier=${plan.tier}\nreason=${plan.reason}\nskipped=${skippedCsv}\nskip_files=${plan.skipFiles.join(',')}\n`,
    );
  }
  if (githubEnv) {
    appendFileSync(
      githubEnv,
      `REVIEW_SUITE_TIER=${plan.tier}\nREVIEW_SUITE_SKIPPED=${skippedCsv}\nREVIEW_SUITE_SKIP_FILES=${plan.skipFiles.join(',')}\n`,
    );
  }

  console.log(
    JSON.stringify({
      ...plan,
      baseRef,
      changedCount: changedFiles === null ? null : changedFiles.length,
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
