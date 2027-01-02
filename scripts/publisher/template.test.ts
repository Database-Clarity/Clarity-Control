import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { langSchema } from '../../packages/core/src/languages.js';
import { publisherVersion1Capabilities } from '../../packages/core/src/publisherVersion.js';
import { verifyRuntime } from './pipeline.js';
import { maxBuffer } from './childProcess.mjs';

it('ignores upload-only editor-data pushes and triggers for manifests and mixed pushes', () => {
  const workflow = readFileSync(
    'scripts/publisher/template/.github/workflows/pipeline.yml',
    'utf8',
  );
  const {
    on: { push },
  } = createRequire(import.meta.url)('js-yaml').load(workflow) as {
    on: { push: { branches: string[]; 'paths-ignore': string[]; paths?: string[] } };
  };
  expect(push.branches).toEqual(['editor-data']);
  expect(push.paths).toBeUndefined();
  expect(push['paths-ignore']).toEqual([
    'exports/**',
    'glossary/**',
    'snippets/**',
    'config/marks.json',
    'current-saves/**',
    'publish/selection/**',
  ]);
  const upload = 'publish/selection/1/01M11111111111111111111111/0.json';
  const manifest = 'publish/requests/01M11111111111111111111111.json';
  const triggers = (...paths: string[]) =>
    paths.some((path) => !push['paths-ignore'].some((pattern) => matchesGlob(path, pattern)));
  expect(triggers(upload, upload.replace('/0.json', '/1.json'))).toBe(false);
  expect(triggers(manifest)).toBe(true);
  expect(triggers(upload, manifest)).toBe(true);
  expect(triggers(upload, 'tooltips/123.json')).toBe(true);
});

it('gates both production jobs on a confirmed handoff and retains existing reusable callers', () => {
  const caller = readFileSync('scripts/publisher/template/production-job.yml', 'utf8');
  expect(caller).toContain("if: needs.pipeline.outputs.production_push == 'true'");
  expect(caller).toContain('publication: ${{ needs.pipeline.outputs.publication }}');
  expect(caller).toContain('secrets: inherit');
  const workflow = readFileSync(
    'scripts/publisher/template/.github/workflows/build-outputs.yml',
    'utf8',
  );
  expect(workflow).toContain("default: ''");
  expect(workflow).toContain("ref: ${{ needs.handoff.outputs.converter || 'converter' }}");
  expect(workflow).toContain("ref: ${{ needs.handoff.outputs.record || 'editor-data' }}");
  expect(workflow).toContain("ref: ${{ needs.handoff.outputs.generator || 'v2' }}");
  expect(workflow).toContain(
    'node producer/.publisher/verify-publication.mjs converter producer pins live',
  );
  expect(workflow).toContain("(inputs.publication == '' || needs.legacy.result == 'success')");
});

it('takes the newest item list before it publishes, and never fails the run over it', () => {
  const workflow = readFileSync(
    'scripts/publisher/template/.github/workflows/publisher-run.yml',
    'utf8',
  );
  const { steps } = (
    createRequire(import.meta.url)('js-yaml').load(workflow) as {
      jobs: { pipeline: { steps: Record<string, unknown>[] } };
    }
  ).jobs.pipeline;
  const step = steps.findIndex(({ name }) => name === 'Take the newest item list');
  expect(steps[step]).toEqual({
    name: 'Take the newest item list',
    'timeout-minutes': 10,
    'continue-on-error': true,
    run: 'node .publisher/publisher.mjs --item-list .',
  });
  expect(steps[step + 1]!.id).toBe('publish');
});

it('ships the reviewed v2 template with a matching integrity pin and documentation', () => {
  const root = 'scripts/publisher/template/.publisher';
  const pin = verifyRuntime(root);
  expect(pin).toEqual({
    sourceSha: '3b66d41303f2aa170e40889a41eb370314163ff2',
    sha256: '8d1a960347289db790ad3278c78d33569a060915480ba8d4834264c5fc997c69',
    verifierSha256: 'd960337b7435cb3a8464f03aa8221476c3bc571da341d683ab4dc3e58a2a304f',
    publisherVersion: 6,
    capabilities: [
      'elementTags',
      'sandboxPointers',
      'scheduledBatches',
      'markupBraces',
      'prismaticTags',
      'inactiveMoves',
      'arrowSymbol',
      'numberTokens',
      'aliasGroups',
      'globalsRelease',
      'globalsExportsV1',
      'globalsConfigWithoutMarksV1',
      'globalsSaveV1',
      'scheduledGlobalsV1',
      'schedulePreparationV1',
      'savedChangesAcknowledgementV1',
      'draftBatchStagingV1',
      'scheduledBatchStagingV1',
      'currentSaveStagingV1',
      'exoticTags',
      'aliasGroupRemovals',
      'globalsInPlaceV1',
      'translationPublishV1',
      'clearedRemovals',
      'wholeSelectionV1',
      'enhancedSymbolV1',
      'enhancedPairPublishV1',
      'generatedPublishImpactV1',
      'stagedPublishV1',
      'aliasUploadStampV1',
      'testNativeBaseEnhancedV1',
      'dormantAssociationsV1',
      'editableShowcaseV1',
      'referenceUploadStampV1',
    ],
  });
  expect(
    createHash('sha256')
      .update(readFileSync(`${root}/publisher.mjs`))
      .digest('hex'),
  ).toBe(pin.sha256);
  for (const file of ['README.md', 'E2-RUNBOOK.md']) {
    const doc = readFileSync(`scripts/publisher/${file}`, 'utf8');
    expect(doc).toContain(pin.sourceSha);
    expect(doc).toContain(pin.sha256);
  }
});

it('initializes bundled report schemas without reading globals or performing I/O', () => {
  const runtime = readFileSync('scripts/publisher/template/.publisher/publisher.mjs', 'utf8');
  const start = runtime.indexOf('// packages/core/src/reports/schemas.ts\n');
  // The report section ends at the next bundled module's header (esbuild's `// <path>` line).
  const next = /^\/\/ (?:packages|apps|scripts)\/\S+$/gm;
  next.lastIndex = start + 1;
  const end = next.exec(runtime)?.index ?? -1;
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  // zod and languages are lazily initialised bundle modules since the request union imports the
  // schedule subpath on demand: their init calls are the bundle's own, satisfied by the globals.
  const globals: Record<string, unknown> = {
    external_exports: z,
    langSchema,
    init_zod: () => undefined,
    init_languages: () => undefined,
  };
  const context = new Proxy(globals, {
    get(target, key) {
      if (typeof key === 'string' && Object.hasOwn(target, key)) return target[key];
      throw new Error(`Unexpected global read: ${String(key)}`);
    },
  });
  // Only the report section is executed; the CLI entrypoint is deliberately excluded.
  expect(() =>
    runInNewContext(runtime.slice(start, end), context, { timeout: 1000 }),
  ).not.toThrow();
});

// Git subprocess fixtures exceed 20 seconds on Windows.
vi.setConfig({ testTimeout: 300_000 });

/** The `run:` script of the named template pipeline step, dedented the way YAML does it. */
function stepScript(name: string, workflow = 'pipeline.yml') {
  const lines = readFileSync(`scripts/publisher/template/.github/workflows/${workflow}`, 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(start).toBeGreaterThan(0);
  const run = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const indent = lines[run + 1].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) < indent) break;
    body.push(line.slice(indent));
  }
  // Workflow expressions stay in env blocks, never interpolated into a script.
  expect(body.join('\n')).not.toContain('${{');
  return body.join('\n') + '\n';
}

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

it('runs the publisher alone: its bundle commit carries the Feedback item lists', () => {
  const workflow = readFileSync(
    'scripts/publisher/template/.github/workflows/pipeline.yml',
    'utf8',
  );
  const { jobs } = createRequire(import.meta.url)('js-yaml').load(workflow) as {
    jobs: Record<string, unknown>;
  };
  expect(Object.keys(jobs)).toEqual(['pipeline']);
  expect(workflow).not.toContain('report-items');
});

it('the pipeline step publishes for real only when the installed config says publishWritesEnabled: true', () => {
  const step = stepScript('Prepare editor bundle and publish (or simulate)', 'publisher-run.yml');
  // The former inline preview step, before extracting it into a reusable workflow.
  expect(createHash('sha256').update(step).digest('hex')).toBe(
    'bf431a7d75f50ce32e9ee29686015b0f6cfaadd06e1de3b2aa30e7da8e316385',
  );
  const cases: [unknown, string][] = [
    [true, '--pipeline-publish'],
    [false, '--pipeline-dry-run'],
    ['true', '--pipeline-dry-run'],
    [undefined, '--pipeline-dry-run'],
  ];
  for (const [value, mode] of cases) {
    const ws = mkdtempSync(join(tmpdir(), 'pipeline-mode-'));
    roots.push(ws);
    mkdirSync(join(ws, '.publisher'));
    writeFileSync(
      join(ws, '.publisher/config.json'),
      JSON.stringify(value === undefined ? {} : { publishWritesEnabled: value }),
    );
    // Stand-in runtime: prints the arguments the workflow gave it.
    writeFileSync(
      join(ws, '.publisher/publisher.mjs'),
      "console.log('ARGS ' + process.argv.slice(2).join(' '));\n",
    );
    const result = spawnSync('bash', ['-c', step], {
      cwd: ws,
      encoding: 'utf8',
      env: { ...process.env, ARTIFACT_DIR: 'out' },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`ARGS ${mode} . .publisher/config.json out\n`);
  }
});

describe('install.mjs', () => {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false'];
  /** A clean editor-data checkout whose origin names the data repository (never contacted). */
  /** `installed`: the installed PIN, or (as before the version) just its capability names. */
  function checkout(installed?: string[] | object) {
    const dir = mkdtempSync(join(tmpdir(), 'install-checkout-'));
    roots.push(dir);
    const git = (...args: string[]) => execFileSync('git', [...identity, '-C', dir, ...args]);
    git('init', '-q', '-b', 'editor-data');
    writeFileSync(join(dir, 'README.md'), 'data\n');
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/bundle.yml'), 'name: bundle\n');
    mkdirSync(join(dir, 'scripts'));
    writeFileSync(join(dir, 'scripts/build-report-items.mjs'), '// report-items job\n');
    git('add', '.');
    git('commit', '-q', '-m', 'Seed');
    git('remote', 'add', 'origin', 'https://github.com/Database-Clarity/Live-Clarity-Database.git');
    if (installed) {
      const pin = Array.isArray(installed) ? { capabilities: installed } : installed;
      mkdirSync(join(dir, '.publisher'));
      writeFileSync(join(dir, '.publisher/PIN'), JSON.stringify(pin));
      git('add', '.publisher/PIN');
      git('commit', '-q', '-m', 'Install publisher floor');
    }
    return dir;
  }
  function install(
    cwd: string,
    publishWritesEnabled: unknown,
    mode = '--plan',
    installed?: string[] | object,
    targetArg?: string,
    liveBranch = 'converter-v2-test',
    previousBranch?: string,
    extraArgs: string[] = [],
    overrides: Record<string, unknown> = {},
  ) {
    const pin = JSON.parse(
      readFileSync(join(cwd, 'scripts/publisher/template/.publisher/PIN'), 'utf8'),
    );
    const example = JSON.parse(
      readFileSync('scripts/publisher/template/.publisher/config.example.json', 'utf8'),
    );
    const config = {
      ...example,
      liveBranch,
      publishWritesEnabled,
      keyEndpoint: 'https://worker.invalid/publish/key',
      keyFingerprint: 'a'.repeat(64),
      publisherSha: pin.sourceSha,
      generatorSha: 'b'.repeat(40),
      facts: { 1: { name: 'Perk é🡅', type: 'Trait' } },
      aliasFacts: {
        generatorSha: 'b'.repeat(40),
        items: { 1: { hash: 1, name: 'Perk', icon: '/1.png', categoryId: 'weapon-trait' } },
        categories: [{ id: 'weapon-trait', legacyType: 'Weapon Trait' }],
      },
      runUrl: 'https://github.com/Database-Clarity/Live-Clarity-Database/actions',
      ...overrides,
    };
    const dir = mkdtempSync(join(tmpdir(), 'install-config-'));
    roots.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
    const target = checkout(installed);
    if (previousBranch) {
      mkdirSync(join(target, '.publisher'), { recursive: true });
      writeFileSync(
        join(target, '.publisher/config.json'),
        JSON.stringify({ liveBranch: previousBranch }),
      );
      execFileSync('git', [...identity, '-C', target, 'add', '.publisher/config.json']);
      execFileSync('git', [...identity, '-C', target, 'commit', '-q', '-m', 'Previous target']);
    }
    const result = spawnSync(
      process.execPath,
      [
        resolve('scripts/publisher/install.mjs'),
        target,
        join(dir, 'config.json'),
        mode,
        ...(targetArg ? [targetArg] : []),
        ...extraArgs,
      ],
      { cwd, encoding: 'utf8', maxBuffer },
    );
    return { ...result, target, configPath: join(dir, 'config.json') };
  }

  it('installs publish writes from the enable build, byte-exact and LF', () => {
    const result = install('.', true, '--apply-local');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('PUBLISH WRITES ENABLED');
    const installed = readFileSync(join(result.target, '.github/workflows/pipeline.yml'));
    expect(installed.includes('\r')).toBe(false);
    expect(installed.toString('utf8').replace(/\r\n/g, '\n')).toBe(
      readFileSync('scripts/publisher/template/.github/workflows/pipeline.yml', 'utf8').replace(
        /\r\n/g,
        '\n',
      ),
    );
    expect(
      JSON.parse(readFileSync(join(result.target, '.publisher/config.json'), 'utf8'))
        .publishWritesEnabled,
    ).toBe(true);
    const config = readFileSync(join(result.target, '.publisher/config.json'));
    const metadata = readFileSync(join(result.target, '.publisher/installed.json'));
    expect(metadata.includes('\r')).toBe(false);
    expect(metadata.byteLength).toBeLessThan(1024);
    expect(JSON.parse(metadata.toString('utf8'))).toEqual({
      version: 1,
      configOid: execFileSync('git', ['-C', result.target, 'hash-object', '--stdin'], {
        input: config,
        encoding: 'utf8',
      }).trim(),
      generatorSha: JSON.parse(config.toString('utf8')).generatorSha,
    });
  });

  it('refuses a config without the generator items and categories the Feedback lists need', () => {
    const generatorSha = 'b'.repeat(40);
    const items = { 1: { hash: 1, name: 'Perk', icon: '/1.png', categoryId: 'weapon-trait' } };
    const categories = [{ id: 'weapon-trait' }];
    for (const aliasFacts of [
      undefined,
      { generatorSha, items },
      { generatorSha, items, categories: [] },
      { generatorSha, items, categories: [null] },
      { generatorSha, items, categories: [{}] },
      { generatorSha, items, categories: [{ id: 'weapon-trait', legacyType: 1 }] },
      { generatorSha, items: {}, categories },
      { generatorSha, items: [], categories },
      { generatorSha, items: { 1: { ...items[1], icon: undefined } }, categories },
      { generatorSha: 'c'.repeat(40), items, categories },
    ]) {
      const result = install('.', false, '--plan', undefined, undefined, undefined, undefined, [], {
        aliasFacts,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Complete verified public config required');
    }
  });

  it('keeps a dry-run install possible and refuses a non-boolean switch', () => {
    const dry = install('.', false);
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stderr).toContain('Publish transport remains dry-run');
    expect(existsSync(join(dry.target, '.publisher/installed.json'))).toBe(false);
    const loose = install('.', 'true');
    expect(loose.status).not.toBe(0);
    expect(loose.stderr).toContain('publishWritesEnabled must be true or false');
  });
  it.each(['test', 'production'])(
    'prints the exact applicable %s installation diff without changing the checkout',
    (plan) => {
      const live = plan === 'test' ? 'converter-v2-test' : 'converter';
      const result = install('.', true, '--plan', undefined, `--target=${plan}`, live);
      expect(result.status, result.stderr).toBe(0);
      const patch = result.stdout.slice(result.stdout.indexOf('diff --git '));
      expect(patch).toContain('diff --git ');
      expect(
        execFileSync('git', ['-C', result.target, 'status', '--porcelain'], { encoding: 'utf8' }),
      ).toBe('');
      execFileSync(
        'git',
        ['-c', 'core.autocrlf=false', '-C', result.target, 'apply', '--check', '-'],
        { input: patch },
      );
      execFileSync('git', ['-c', 'core.autocrlf=false', '-C', result.target, 'apply', '-'], {
        input: patch,
      });
      const patched = readFileSync(join(result.target, '.publisher/config.json'));
      expect(JSON.parse(patched.toString()).liveBranch).toBe(live);
      const applied = install('.', true, '--apply-local', undefined, `--target=${plan}`, live);
      expect(applied.status, applied.stderr).toBe(0);
      const workflow = readFileSync(
        join(applied.target, '.github/workflows/publisher-run.yml'),
        'utf8',
      );
      const caller = readFileSync(join(applied.target, '.github/workflows/pipeline.yml'), 'utf8');
      const call =
        'uses: Database-Clarity/Live-Clarity-Database/.github/workflows/build-outputs.yml@converter';
      expect(caller).toContain('uses: ./.github/workflows/publisher-run.yml');
      if (plan === 'test') {
        expect(workflow).not.toContain(call);
        expect(caller).not.toContain('secrets: inherit');
      } else {
        expect(workflow).toContain(call);
        expect(workflow).toContain('\n  outputs:\n    needs: pipeline\n');
        expect(caller).toContain('secrets: inherit');
      }
      for (const file of [
        '.publisher/config.json',
        '.publisher/installed.json',
        '.publisher/PIN',
        '.publisher/publisher.mjs',
        '.github/workflows/pipeline.yml',
        '.github/workflows/publisher-run.yml',
      ])
        expect(readFileSync(join(result.target, file))).toEqual(
          readFileSync(join(applied.target, file)),
        );
      expect(existsSync(join(result.target, '.github/workflows/bundle.yml'))).toBe(false);
      expect(existsSync(join(result.target, 'scripts/build-report-items.mjs'))).toBe(false);
      const git = (...args: string[]) =>
        execFileSync('git', [...identity, '-C', result.target, ...args], {
          encoding: 'utf8',
        }).trim();
      const before = git('rev-parse', 'HEAD^{tree}');
      git('add', '--all');
      git('commit', '-q', '-m', 'Install publisher workflows');
      const verify = spawnSync(
        process.execPath,
        [
          resolve('scripts/publisher/install.mjs'),
          result.target,
          result.configPath,
          '--verify',
          `--target=${plan}`,
        ],
        { encoding: 'utf8' },
      );
      expect(verify.status, verify.stderr).toBe(0);
      git('revert', '--no-edit', 'HEAD');
      expect(git('rev-parse', 'HEAD^{tree}')).toBe(before);
    },
  );
  it.each([
    ['pipeline.yml', false],
    ['publisher-run.yml', false],
    ['publisher-run.yml', true],
  ] as const)('refuses a committed pair missing %s (inline caller=%s)', (file, inline) => {
    const result = install('.', true, '--apply-local');
    expect(result.status, result.stderr).toBe(0);
    rmSync(join(result.target, '.github/workflows', file));
    if (inline)
      writeFileSync(
        join(result.target, '.github/workflows/pipeline.yml'),
        'on: [workflow_dispatch]\njobs:\n  pipeline: { uses: ./.github/workflows/publisher-run.yml }\n',
      );
    const git = (...args: string[]) =>
      execFileSync('git', [...identity, '-C', result.target, ...args]);
    git('add', '--all');
    git('commit', '-q', '-m', 'Install only half of the workflow pair');
    for (const mode of ['--plan', '--apply-local', '--verify']) {
      const failed = spawnSync(
        process.execPath,
        [resolve('scripts/publisher/install.mjs'), result.target, result.configPath, mode],
        { encoding: 'utf8' },
      );
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain('Incomplete publisher workflow pair at HEAD');
    }
  });
  it('refuses unknown plans, config disagreements, and implicit target rollback', () => {
    for (const [flag, live] of [
      [undefined, 'converter'],
      ['--target=live', 'live'],
      ['--target=test', 'converter'],
      ['production', 'converter'],
    ]) {
      const result = install('.', false, '--plan', undefined, flag, live);
      expect(result.status).not.toBe(0);
    }
    const implicit = install(
      '.',
      false,
      '--plan',
      undefined,
      undefined,
      'converter-v2-test',
      'converter',
    );
    expect(implicit.status).not.toBe(0);
    expect(implicit.stderr).toContain('Target switch requires an explicit --target plan');
    const rollback = install(
      '.',
      false,
      '--plan',
      undefined,
      '--target=test',
      'converter-v2-test',
      'converter',
    );
    expect(rollback.status, rollback.stderr).toBe(0);
  });
  it('keeps the installed publisher version and refuses installing a lower one', () => {
    // The live install declares names only; with every version 1 name it reads as version 1.
    for (const installed of [
      { capabilities: publisherVersion1Capabilities },
      { publisherVersion: 2 },
      { publisherVersion: 3 },
      { publisherVersion: 6 },
    ]) {
      const same = install('.', false, '--plan', installed);
      expect(same.status, same.stderr).toBe(0);
      expect(same.stderr).not.toContain('Lowering');
    }
    const older = install('.', false, '--plan', ['schedulePreparationV1', 'globalsRelease']);
    expect(older.status, older.stderr).toBe(0);
    const downgrade = install('.', false, '--plan', { publisherVersion: 7 });
    expect(downgrade.status).not.toBe(0);
    expect(downgrade.stderr).toContain('cannot lower the installed publisher version 7 to 6');
    expect(downgrade.stderr).not.toContain('Lowering');
    // Neither a version nor names, or a present but invalid version: no readable floor.
    const flag = ['--allow-capability-drop'];
    for (const installed of [
      { sourceSha: 'a'.repeat(40) },
      { publisherVersion: null, capabilities: publisherVersion1Capabilities },
      { publisherVersion: '2' },
      { publisherVersion: 0 },
      { publisherVersion: -1 },
      { publisherVersion: 1.5 },
    ]) {
      const unreadable = install(
        '.',
        false,
        '--plan',
        installed,
        undefined,
        undefined,
        undefined,
        flag,
      );
      expect(unreadable.status, JSON.stringify(installed)).not.toBe(0);
      expect(unreadable.stderr).toContain('cannot read the installed publisher version');
    }
  });
  it('preserves an unknown installed capability name and refuses replacing it', () => {
    const downgrade = install('.', false, '--plan', ['futureCapability']);
    expect(downgrade.status).not.toBe(0);
    expect(downgrade.stderr).toContain('cannot drop installed capability floors');
    expect(downgrade.stderr).not.toContain('Dropping installed capabilities');
    const floors = [...publisherVersion1Capabilities, 'futureCapability', 'otherFuture'];
    const flag = ['--allow-capability-drop'];
    const dropped = install('.', false, '--plan', floors, undefined, undefined, undefined, flag);
    expect(dropped.status, dropped.stderr).toBe(0);
    expect(dropped.stderr).toContain(
      'Dropping installed capabilities: futureCapability, otherFuture\n',
    );
    expect(dropped.stderr).not.toContain('Lowering');
  });
  it('lowers the installed version only with --allow-capability-drop, and says so', () => {
    const newer = { publisherVersion: 7 };
    const refused = install('.', false, '--apply-local', newer);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('cannot lower the installed publisher version 7 to 6');
    const flag = ['--allow-capability-drop'];
    const plan = install('.', false, '--plan', newer, undefined, undefined, undefined, flag);
    expect(plan.status, plan.stderr).toBe(0);
    expect(plan.stdout.startsWith('diff --git ')).toBe(true);
    const applied = install(
      '.',
      false,
      '--apply-local',
      newer,
      undefined,
      undefined,
      undefined,
      flag,
    );
    expect(applied.status, applied.stderr).toBe(0);
    expect(applied.stderr).toContain('Lowering the installed publisher version 7 to 6\n');
    const pin = JSON.parse(readFileSync(join(applied.target, '.publisher/PIN'), 'utf8'));
    expect(pin.publisherVersion).toBe(6);
    const kept = install(
      '.',
      false,
      '--plan',
      { publisherVersion: 1 },
      undefined,
      undefined,
      undefined,
      flag,
    );
    expect(kept.status, kept.stderr).toBe(0);
    expect(kept.stderr).not.toContain('Lowering');
  });
  it('produces identical committed-tree plans from LF and CRLF working checkouts', () => {
    const first = install('.', false, '--plan', ['globalsRelease']);
    expect(first.status, first.stderr).toBe(0);
    execFileSync('git', ['-C', first.target, 'config', 'core.autocrlf', 'true']);
    writeFileSync(join(first.target, '.git/info/attributes'), '* text eol=crlf\n');
    for (const file of ['README.md', '.github/workflows/bundle.yml'])
      rmSync(join(first.target, file));
    execFileSync('git', ['-C', first.target, 'checkout-index', '--all', '--force']);
    execFileSync('git', ['-C', first.target, 'add', '--renormalize', '.']);
    execFileSync('git', ['-C', first.target, 'diff', '--cached', '--exit-code']);
    expect(readFileSync(join(first.target, 'README.md'), 'utf8')).toContain('\r\n');
    const status = execFileSync('git', ['-C', first.target, 'status', '--porcelain'], {
      encoding: 'utf8',
    });
    expect(status).toBe('');
    const crlf = spawnSync(
      process.execPath,
      [resolve('scripts/publisher/install.mjs'), first.target, first.configPath, '--plan'],
      { encoding: 'utf8', maxBuffer },
    );
    expect(crlf.status, crlf.stderr).toBe(0);
    expect(crlf.stdout).toBe(first.stdout);
    expect(crlf.stdout.startsWith('diff --git ')).toBe(true);
  });
  it.each(['queue: single', 'cancel-in-progress: true', 'queue: [invalid'])(
    'refuses unsupported production workflow policy: %s',
    (replacement) => {
      const root = mkdtempSync(join(tmpdir(), 'install-policy-'));
      roots.push(root);
      cpSync('scripts/publisher/template', join(root, 'scripts/publisher/template'), {
        recursive: true,
      });
      const workflow = join(root, 'scripts/publisher/template/.github/workflows/build-outputs.yml');
      const original = readFileSync(workflow, 'utf8');
      writeFileSync(
        workflow,
        original.replace(
          replacement.startsWith('cancel') ? 'cancel-in-progress: false' : 'queue: max',
          replacement,
        ),
      );
      const result = install(root, false, '--plan', undefined, '--target=production', 'converter');
      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain('diff --git ');
    },
  );

  it('refuses publish writes for a build whose baked switch is OFF', () => {
    const root = mkdtempSync(join(tmpdir(), 'install-off-'));
    roots.push(root);
    const publisher = join(root, 'scripts/publisher');
    cpSync('scripts/publisher/template', join(publisher, 'template'), { recursive: true });
    for (const file of ['install.mjs', 'childProcess.mjs'])
      cpSync(`scripts/publisher/${file}`, join(publisher, file));
    const runtimePath = join(publisher, 'template/.publisher/publisher.mjs');
    const off = readFileSync(runtimePath, 'utf8').replace(
      /(\/\/ config\/publisher\.json\r?\nvar publisher_default = \{\r?\n {2}enabled: )true/,
      '$1false',
    );
    expect(off).toMatch(/var publisher_default = \{\r?\n {2}enabled: false/);
    writeFileSync(runtimePath, off);
    const pinPath = join(publisher, 'template/.publisher/PIN');
    const pin = JSON.parse(readFileSync(pinPath, 'utf8'));
    pin.sha256 = createHash('sha256').update(off).digest('hex');
    writeFileSync(pinPath, JSON.stringify(pin));
    const refused = install(root, true);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('publishWritesEnabled needs a build');
    const dry = install(root, false);
    expect(dry.status, dry.stderr).toBe(0);
  });
});
