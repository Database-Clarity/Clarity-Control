import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const claimPath = (kind: string, name: string) =>
  `globals/names/${kind}/${createHash('sha256').update(`${kind}:${name}`).digest('hex')}.json`;

describe('undo-claims.mjs', () => {
  it('gives a renamed name and a name taken again each their own claim', () => {
    const dir = mkdtempSync(join(tmpdir(), 'undo-claims-'));
    roots.push(dir);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', dir, ...args], {
        encoding: 'utf8',
      }).trim();
    const put = (path: string, value: unknown) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);
    };
    git('init', '-q', '-b', 'editor-data');
    // A was renamed to B (the old id), then a new global took A. The claim of A still names the old id.
    put('globals/entries/g_old.json', { id: 'g_old', kind: 'variables', name: 'B' });
    put('globals/entries/g_new.json', { id: 'g_new', kind: 'variables', name: 'A' });
    put('globals/entries/g_gone.json', {
      id: 'g_gone',
      kind: 'variables',
      name: 'C',
      tombstone: true,
    });
    put(claimPath('variables', 'A'), { id: 'g_old', kind: 'variables', name: 'A' });
    git('add', '.');
    git('commit', '-q', '-m', 'Seed');
    // CI has no git identity; the script's commit needs one.
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    execFileSync(
      process.execPath,
      [resolve('scripts/publisher/undo-claims.mjs'), join(dir, '.git'), 'editor-data'],
      { env },
    );
    const claim = (name: string) =>
      JSON.parse(git('show', `editor-data:${claimPath('variables', name)}`)) as unknown;
    expect(claim('A')).toEqual({ id: 'g_new', kind: 'variables', name: 'A' });
    expect(claim('B')).toEqual({ id: 'g_old', kind: 'variables', name: 'B' });
    expect(() => claim('C')).toThrow();
    expect(git('rev-list', '--count', 'editor-data')).toBe('2');
  });
});
