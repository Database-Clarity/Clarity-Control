// Undo step for GLOBALS-SAVE: the older Worker and publisher need a name claim
// for every global that is not removed. Adds missing ones and replaces stale ones in one commit on <branch>.
// Usage: node scripts/publisher/undo-claims.mjs <editor-data git dir> editor-data
// Pass a bare clone, or run `git reset --hard` in a checkout whose branch this updated.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [gitDir, branch] = process.argv.slice(2);
if (!gitDir || !branch)
  throw new Error('Usage: node scripts/publisher/undo-claims.mjs <git dir> <branch>');
const git = (args, input) =>
  execFileSync('git', ['--git-dir', gitDir, ...args], { input, encoding: 'utf8' }).trim();
const head = git(['rev-parse', `refs/heads/${branch}`]);
const paths = new Set(git(['ls-tree', '-r', '--name-only', head, 'globals/']).split('\n'));
const scratch = mkdtempSync(join(tmpdir(), 'undo-claims-'));
const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
const indexed = (args) =>
  execFileSync('git', ['--git-dir', gitDir, ...args], { env, encoding: 'utf8' }).trim();
const holds = (claim) => {
  const path = `globals/entries/${claim.id}.json`;
  if (claim.intentId || !paths.has(path)) return false;
  const entry = JSON.parse(git(['show', `${head}:${path}`]));
  return !entry.tombstone && entry.kind === claim.kind && entry.name === claim.name;
};
try {
  indexed(['read-tree', head]);
  const added = [];
  for (const path of [...paths].filter((p) => /^globals\/entries\/[^/]+\.json$/.test(p))) {
    const entry = JSON.parse(git(['show', `${head}:${path}`]));
    if (entry.tombstone) continue;
    const key = createHash('sha256').update(`${entry.kind}:${entry.name}`).digest('hex');
    const claim = `globals/names/${entry.kind}/${key}.json`;
    // Kept only while its entry still holds the name: the old publisher's releaseObsoleteClaims test.
    if (paths.has(claim) && holds(JSON.parse(git(['show', `${head}:${claim}`])))) continue;
    const body = `${JSON.stringify({ id: entry.id, kind: entry.kind, name: entry.name }, null, 2)}\n`;
    const oid = git(['hash-object', '-w', '--stdin'], body);
    indexed(['update-index', '--add', '--cacheinfo', `100644,${oid},${claim}`]);
    added.push(`${entry.kind}:${entry.name}`);
  }
  if (!added.length) {
    console.log('Every global already has its claim.');
  } else {
    const tree = indexed(['write-tree']);
    const message = 'Add global name claims for the older publisher';
    const commit = git(['commit-tree', tree, '-p', head, '-m', message]);
    git(['update-ref', `refs/heads/${branch}`, commit, head]);
    console.log('Added', added.join(', '), 'in', commit);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
