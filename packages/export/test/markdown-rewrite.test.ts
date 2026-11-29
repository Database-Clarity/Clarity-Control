import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { git } from './site/harness.js';

test('the dry run rewrites active standard Markdown links only', () => {
  const root = mkdtempSync(join(tmpdir(), 'export-rewrite-test-'));
  try {
    const markdown = ['[', ']', '(', ')'];
    const wrapped = ['[', ']', '(<', '>)'];
    const file = (id: string, preset: string, pattern: string[]) => ({
      id,
      preset,
      format: { links: { mode: 'replace', pattern } },
    });
    const config = {
      files: [
        file('normal', 'markdown', markdown),
        file('discord', 'discord', markdown),
        file('custom', 'markdown', ['[', ']', ': ', '']),
        file('wrapped', 'markdown', wrapped),
        file('other-style', 'structured', markdown),
      ],
      retained: [{ path: 'test/v2/old.json', snapshot: file('old', 'discord', markdown) }],
    };
    const path = 'exports/projects/test.json';
    const original = JSON.stringify(config, null, 2) + '\n';
    git(root, ['init', '--quiet']);
    git(root, ['config', 'core.autocrlf', 'false']);
    mkdirSync(join(root, 'exports', 'projects'), { recursive: true });
    writeFileSync(join(root, path), original);
    git(root, ['add', path]);
    git(root, ['commit', '--quiet', '-m', 'fixture']);
    const head = git(root, ['rev-parse', 'HEAD']);
    const script = fileURLToPath(new URL('../../../scripts/export-markdown-rewrite.mjs', import.meta.url));
    const patch = execFileSync(process.execPath, [script, root, head], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(readFileSync(join(root, path), 'utf8')).toBe(original);
    expect(git(root, ['diff', '--cached'])).toBe('');
    git(root, ['apply', '--index', '-'], patch);
    expect(JSON.parse(readFileSync(join(root, path), 'utf8'))).toEqual({
      ...config,
      files: [
        file('normal', 'markdown', wrapped),
        file('discord', 'markdown', wrapped),
        ...config.files.slice(2),
      ],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
