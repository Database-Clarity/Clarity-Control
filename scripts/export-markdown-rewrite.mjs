// Dry run: node scripts/export-markdown-rewrite.mjs <data repo> <editor-data commit>
// Prints the census to stderr and an apply-ready patch to stdout. Writes only to scratch.
// Rewrites the standard Markdown link pattern on active files. Kept URLs carry their original
// vocabulary until expiry, so the script reports their Markdown rules without changing them.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [repo, ref, ...extra] = process.argv.slice(2);
if (!repo || !/^[a-f0-9]{40}$/.test(ref ?? '') || extra.length)
  throw new Error('Usage: node scripts/export-markdown-rewrite.mjs <data repo> <full commit SHA>');

const git = (...args) =>
  execFileSync('git', ['-C', resolve(repo), ...args], { encoding: 'utf8' });
git('cat-file', '-e', `${ref}^{commit}`);
const paths = git('ls-tree', '-rz', '--name-only', ref, '--', 'exports/projects/')
  .split('\0')
  .filter((path) => /^exports\/projects\/[a-z][a-z0-9-]*\.json$/.test(path));
const diffs = [];
mkdirSync('.agents', { recursive: true });
const scratch = mkdtempSync(join('.agents', 'export-markdown-'));
try {
  for (const path of paths) {
    const original = git('show', `${ref}:${path}`);
    const project = JSON.parse(original);
    const slots = [
      ...project.files.map((file) => ({ label: file.id, file, retained: false })),
      ...(project.retained ?? []).map(({ path, snapshot }) => ({
        label: path,
        file: snapshot,
        retained: true,
      })),
    ];
    console.error(`${path}: ${project.files.length} active, ${project.retained?.length ?? 0} retained`);
    let edited = false;
    for (const { label, file, retained } of slots) {
      if (file.preset !== 'markdown' && file.preset !== 'discord') continue;
      const links = file.format.links;
      console.error(`  ${label}: ${file.preset}, links ${JSON.stringify(links)}${retained ? ' (retained)' : ''}`);
      if (
        retained ||
        links.mode !== 'replace' ||
        JSON.stringify(links.pattern) !== JSON.stringify(['[', ']', '(', ')'])
      )
        continue;
      file.preset = 'markdown';
      links.pattern = ['[', ']', '(<', '>)'];
      edited = true;
    }
    if (!edited) continue;
    writeFileSync(join(scratch, 'before'), original);
    writeFileSync(join(scratch, 'after'), JSON.stringify(project, null, 2) + '\n');
    const diff = spawnSync(
      'git',
      ['diff', '--no-index', '--no-ext-diff', '--no-color', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', '--', 'before', 'after'],
      { cwd: scratch, encoding: 'utf8' },
    );
    if (diff.status !== 1) throw diff.error ?? new Error(diff.stderr);
    diffs.push(
      diff.stdout.replace(/^(diff --git |--- |\+\+\+ ).+$/gm, (header) =>
        header.replace('a/before', `a/${path}`).replace('b/after', `b/${path}`),
      ),
    );
  }
  console.error(`${ref}: ${paths.length} projects, ${diffs.length} changed`);
  process.stdout.write(diffs.join(''));
} finally {
  rmSync(join(scratch, 'before'), { force: true });
  rmSync(join(scratch, 'after'), { force: true });
  rmdirSync(scratch);
}
