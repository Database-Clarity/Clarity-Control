// Release day: refreshes every game-data copy the editor repository ships, from one generator
// revision, with the scripts that own them, then runs the tests that read them.
//   npm run refresh:game-data [generator commit]
// It writes files only: committing, installing the publisher, and deploying stay with you.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootUrl = new URL('../../', import.meta.url);
const root = fileURLToPath(rootUrl);
const features = 'apps/web/src/features';
const generator = 'Database-Clarity/Description-data-generator';
// Each file and the map of entries it holds. The match cache has no such map.
const files = {
  [`${features}/compendium/manifest-facts.json`]: 'items',
  [`${features}/navigation/exotic-weapon-icons.json`]: 'icons',
  [`${features}/navigation/exotic-armor-icons.json`]: 'icons',
  [`${features}/manifest/investment-stats.json`]: 'items',
  [`${features}/manifest/sandbox-perks.json`]: 'perks',
  [`${features}/compendium/precomputed.v1.json`]: null,
  [`${features}/compendium/precomputed.v1.json.gz`]: null,
};
// In this order: the icon files and the match cache read the new manifest facts.
const scripts = [
  'scripts/compendium-guidance/manifest-facts.mjs',
  'scripts/compendium-guidance/exotic-weapon-icons.mjs',
  'scripts/compendium-guidance/exotic-armor-icons.mjs',
  'scripts/manifest/investment-stats.mjs',
  'scripts/manifest/sandbox-perks.mjs',
  'scripts/compendium-guidance/precompute.mjs',
];
const tests = ['compendium', 'manifest', 'navigation', 'preview'].map(
  (name) => `${features}/${name}`,
);

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
// Through git, so a checkout's line endings are no change.
const changed = () =>
  git('-c', 'core.safecrlf=false', 'diff', '--name-only', 'HEAD', '--', ...Object.keys(files))
    .split('\n')
    .filter(Boolean);
const read = () =>
  Object.fromEntries(
    Object.keys(files).map((file) => [file, readFileSync(new URL(file, rootUrl))]),
  );
/** Runs `write`. If it fails, puts the files back, or names those it could not, and fails too. */
export async function allOrNothing(before, base, write) {
  try {
    return await write();
  } catch (error) {
    const left = Object.entries(before).flatMap(([file, bytes]) => {
      try {
        writeFileSync(new URL(file, base), bytes);
        return [];
      } catch {
        return [file];
      }
    });
    const note = left.length
      ? `Could not restore: ${left.join(', ')}`
      : 'Every game-data file was restored.';
    throw new Error(`${error.message}\n${note}`, { cause: error });
  }
}
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

/** Refuses a commit that is not on the item generator's v2 branch. */
export async function checkRevision(revision, get = getJson) {
  const { status } = await get(
    `https://api.github.com/repos/${generator}/compare/v2...${revision}`,
  );
  if (!['identical', 'behind'].includes(status))
    throw new Error(`${revision} is not on the item generator's v2 branch`);
}

/** How the tests ended; after a failure, also that `touched` keeps the new data. */
export function testsNote(failed, touched) {
  if (!failed) return 'Tests: passed';
  if (!touched.length) return 'Tests: FAILED, see above';
  return `Tests: FAILED, see above
The refreshed files are still there. To put the old ones back:
  git restore ${touched.join(' ')}`;
}

/** What changed between two versions of one file that git reports as changed, in one line. */
function describeChange(before, after, map) {
  if (!map) return `changed (${before.length} to ${after.length} bytes)`;
  const [old, now] = [before, after].map((bytes) => JSON.parse(bytes.toString('utf8'))[map]);
  const same = (key) => JSON.stringify(old[key]) === JSON.stringify(now[key]);
  const added = Object.keys(now).filter((key) => !Object.hasOwn(old, key)).length;
  const removed = Object.keys(old).filter((key) => !Object.hasOwn(now, key)).length;
  const edited = Object.keys(now).filter((key) => Object.hasOwn(old, key) && !same(key)).length;
  return added || removed || edited
    ? `${added} added, ${removed} removed, ${edited} changed`
    : 'same entries; only its source note changed';
}

async function main() {
  if (changed().length)
    throw new Error('A game-data file already has changes; commit or restore it first');
  if (process.argv[2]) await checkRevision(process.argv[2]);
  const revision =
    process.argv[2] ??
    git('ls-remote', `https://github.com/${generator}.git`, 'refs/heads/v2').split('\t')[0];
  process.env.GENERATOR_REVISION = revision;
  const { manifestUrl } = await import('./pin-generator.mjs');
  const { manifestVersion: version } = await getJson(
    `https://raw.githubusercontent.com/${generator}/${revision}/templates/v2/coverage.json`,
  );
  const live = (await getJson(manifestUrl)).Response?.version;
  console.log(`Generator ${revision}\nItem list ${version}\nBungie    ${live}\n`);
  if (live !== version)
    throw new Error(
      "The item list is not on Bungie's version yet; refresh it first (Bungie drift page)",
    );

  const before = read();
  // CI: the tests must not rewrite their snapshots.
  const env = { ...process.env, CI: '1' };
  const node = (...args) =>
    spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' }).status;
  const pin = new URL('./pin-generator.mjs', import.meta.url).href;
  const after = await allOrNothing(before, rootUrl, () => {
    for (const script of scripts)
      if (node('--import', pin, script) !== 0) throw new Error(`${script} failed`);
    // The icon files are kept in the repository's own format.
    const icons = Object.keys(files).filter((file) => files[file] === 'icons');
    if (node('node_modules/prettier/bin/prettier.cjs', '--write', ...icons) !== 0)
      throw new Error('Formatting the icon files failed');
    const written = read();
    for (const [file, map] of Object.entries(files))
      if (map && JSON.parse(written[file].toString('utf8')).source.manifestVersion !== version)
        throw new Error(`${file} is from another Bungie version; run this again`);
    return written;
  });

  // Both run, so one failure does not hide another.
  const failed = [
    node(
      '--test',
      'scripts/compendium-guidance/manifest-facts.test.mjs',
      'scripts/manifest/sandbox-perks.test.mjs',
    ),
    node('node_modules/vitest/vitest.mjs', 'run', ...tests),
  ].some((status) => status !== 0);

  console.log('\nWhat changed');
  const touched = changed();
  for (const [file, map] of Object.entries(files)) {
    const note = touched.includes(file)
      ? describeChange(before[file], after[file], map)
      : 'unchanged';
    console.log(`  ${file}: ${note}`);
  }
  console.log(`\n${testsNote(failed, touched)}`);
  console.log(`\nLeft to do
  1. ${failed ? 'Fix the failing tests. A changed count in the shipped precomputed census follows the links saved since the last refresh: check it, then update the test.' : 'Read the diff and commit it.'}
  2. Install the publisher, so it uses the new item list (scripts/publisher/README.md).
  3. Deploy the web app.`);
  if (failed) process.exitCode = 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
