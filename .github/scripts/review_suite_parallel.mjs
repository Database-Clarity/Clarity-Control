import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Run independent workspace/script typecheck or build tasks in parallel on CI,
 * keeping package.json as the single source of truth for what runs.
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function workspacePackages(rootPkg) {
  const names = [];
  for (const pattern of rootPkg.workspaces ?? []) {
    const base = pattern.replace(/\/\*$/, '');
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(base, entry.name, 'package.json');
      if (!existsSync(pkgPath)) continue;
      names.push(readJson(pkgPath));
    }
  }
  return names;
}

function runCommand(label, command, args) {
  return new Promise((resolve) => {
    const start = Date.now();
    const isWin = process.platform === 'win32';
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(command, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('close', (code) => {
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);
      const output = Buffer.concat(chunks).toString('utf8');
      resolve({ label, code: code ?? 1, elapsed, output });
    });
  });
}

function tasksForMode(mode) {
  const rootPkg = readJson('package.json');
  const workspaces = workspacePackages(rootPkg);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  if (mode === 'typecheck') {
    const tasks = workspaces
      .filter((pkg) => pkg.scripts?.typecheck)
      .map((pkg) => ({
        label: `typecheck:${pkg.name}`,
        command: npm,
        args: ['run', 'typecheck', '--workspace', pkg.name],
      }));
    const script = rootPkg.scripts?.typecheck ?? '';
    for (const match of script.matchAll(/tsc\s+--noEmit\s+-p\s+(\S+)/g)) {
      tasks.push({
        label: `typecheck:${match[1]}`,
        command: npx,
        args: ['tsc', '--noEmit', '-p', match[1]],
      });
    }
    return tasks;
  }

  if (mode === 'build') {
    const tasks = workspaces
      .filter((pkg) => pkg.scripts?.build)
      .map((pkg) => ({
        label: `build:${pkg.name}`,
        command: npm,
        args: ['run', 'build', '--workspace', pkg.name],
      }));
    if (rootPkg.scripts?.['build:publisher']) {
      tasks.push({
        label: 'build:publisher',
        command: npm,
        args: ['run', 'build:publisher'],
      });
    }
    return tasks;
  }

  throw new Error(`Unknown mode: ${mode}`);
}

const mode = process.argv[2];
if (mode !== 'typecheck' && mode !== 'build') {
  console.error('Usage: node .github/scripts/review_suite_parallel.mjs <typecheck|build>');
  process.exit(2);
}

const tasks = tasksForMode(mode);
const results = await Promise.all(
  tasks.map((task) => runCommand(task.label, task.command, task.args)),
);

let failed = false;
for (const result of results) {
  const status = result.code === 0 ? 'ok' : 'FAIL';
  console.log(`[${status}] ${result.label} (${result.elapsed}s)`);
  if (result.code !== 0) {
    failed = true;
    if (result.output.trim()) process.stderr.write(result.output + '\n');
  }
}

process.exit(failed ? 1 : 0);
