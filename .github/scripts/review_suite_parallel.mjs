import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { delimiter, join, resolve as resolvePath } from 'node:path';

/**
 * Run independent workspace/script typecheck or build tasks in parallel on CI,
 * keeping package.json as the single source of truth for what runs.
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function workspacePackages(rootPkg) {
  const pkgs = [];
  for (const pattern of rootPkg.workspaces ?? []) {
    const base = pattern.replace(/\/\*$/, '');
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(base, entry.name);
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      pkgs.push({ dir, pkg: readJson(pkgPath) });
    }
  }
  return pkgs;
}

function runCommand(label, command, args, cwd) {
  return new Promise((resolve) => {
    const start = Date.now();
    const isWin = process.platform === 'win32';
    // As npm does: the programs of the workspace come before those of the repository root. The web
    // app is built and deployed with its own Vite, an older one than the root's (for Vitest).
    const binDirs = [resolvePath(cwd ?? '.', 'node_modules/.bin'), resolvePath('node_modules/.bin')];
    const env = {
      ...process.env,
      PATH: [...binDirs, process.env.PATH ?? ''].join(delimiter),
    };
    const child = isWin
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command, ...args], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(command, args, {
          cwd,
          env,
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

async function runPool(tasks, concurrency) {
  const results = new Array(tasks.length);
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const idx = next++;
      const task = tasks[idx];
      results[idx] = await runCommand(task.label, task.command, task.args, task.cwd);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}

function tasksForMode(mode) {
  const rootPkg = readJson('package.json');
  const workspaces = workspacePackages(rootPkg);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  if (mode === 'typecheck') {
    const tasks = workspaces
      .filter(({ pkg }) => pkg.scripts?.typecheck)
      .map(({ pkg }) => ({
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
    // Start the slowest typecheck (@clarity/web) first so smaller projects overlap its tail.
    tasks.sort((a, b) => Number(b.label.endsWith('@clarity/web')) - Number(a.label.endsWith('@clarity/web')));
    return tasks;
  }

  if (mode === 'build') {
    const tasks = [];
    for (const { dir, pkg } of workspaces) {
      if (!pkg.scripts?.build) continue;
      // The checks job already runs `tsc --noEmit` for every workspace; avoid running
      // `@clarity/web`'s slow `tsc --noEmit` a second time inside the build job.
      if (
        pkg.name === '@clarity/web' &&
        pkg.scripts.build.startsWith('tsc --noEmit && ') &&
        pkg.scripts.postbuild
      ) {
        const bundleCmd = pkg.scripts.build.slice('tsc --noEmit && '.length);
        tasks.push({
          label: `build:${pkg.name}`,
          command: process.platform === 'win32' ? 'cmd.exe' : 'bash',
          args:
            process.platform === 'win32'
              ? ['/d', '/s', '/c', `${bundleCmd} && ${pkg.scripts.postbuild}`]
              : ['-c', `${bundleCmd} && ${pkg.scripts.postbuild}`],
          cwd: dir,
        });
      } else {
        tasks.push({
          label: `build:${pkg.name}`,
          command: npm,
          args: ['run', 'build', '--workspace', pkg.name],
        });
      }
      // The Feedback site is deployed too.
      if (pkg.scripts['build:feedback'])
        tasks.push({
          label: `build:feedback:${pkg.name}`,
          command: npm,
          args: ['run', 'build:feedback', '--workspace', pkg.name],
        });
    }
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
const results = await runPool(tasks, 4);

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
