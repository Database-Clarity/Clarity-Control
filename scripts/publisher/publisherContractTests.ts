import { activateGlobalsFixture, pinGlobalsFixture } from './testGlobals.js';
import { Fixture, makePrivateKey } from '../../apps/worker/test/fixture.js';
import { seedPushGroups, pushTime } from '../../apps/worker/test/push-fixture.js';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RemoteRepository } from './remote.js';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, describe, expect, it as vitestIt, onTestFinished, vi } from 'vitest';
import {
  stableStringify,
  showcaseCategory,
  showcaseName,
  showcasePublicationCapability,
  showcaseText,
  showcaseTooltipHash,
  baseEnhancedPublishMessage,
  enhancedPairPublishMessage,
  enhancedPublishPairs,
  enhancedMarkupType,
  setBonusHoldMessage,
  publishIntentDigest,
  publishableHash,
  legacyPublishableHash,
  inactivePublishableHash,
  inactiveRemovalHash,
  archivedReviewHash,
  clearedReviewHash,
  currentSaveStagePaths,
  globalsInPlacePath,
  globalsInPlacePublishContract,
  exportLegacy,
  exportEnginePath,
  exportEnginePinPath,
  exportEngineCapabilitiesPath,
  missingElementTagsEngineCapability,
  missingEnhancedEngineCapability,
  missingEnhancedOriginEngineCapability,
  translationPublishCapability,
  translationPublishIntentDigest,
  type TranslationPublishPayload,
  type TranslationPublishRow,
  classifyPublishIntent,
  validatePublishBody,
  type PublishPayload,
  type PublishImpact,
  publishImpactPagePath,
  publishImpactProgressPath,
  publishContentDigest,
  publishSelectionPartPath,
  publishSelectionPartSize,
  type Tooltip,
  type AliasGroups,
  type Aliases,
  type LegacyEntry,
} from '../../packages/core/src/index.js';
import { LocalRepository, RefRace, requesterCredits, type Tree } from './git.js';
import { ConsumerOutputRejected, Publisher, paths, type Options } from './publisher.js';
import { comparePublishImpact } from './consumerOutput.js';
import { createRequest } from './request.js';
import { changesPublished } from './selection.js';
import { runPipeline } from './pipeline.js';
import publisherConfig from '../../config/publisher.json';
import * as converter from '../../packages/export/src/legacy.js';
import { buildLegacy, legacyPresets, type LegacyInput } from '../../packages/export/src/legacy.js';
import { compile } from '../../packages/export/src/v2/compile.js';
import { newStyleFile } from '../../packages/export/src/v2/styles.js';
import { bundleTranslations, translationRoots, translationRootsPath } from './translations.js';

// These fixtures run the publisher and the Worker's legacy push-live (the golden oracle) with the
// build switch OFF, as before PUB-ENABLE turned the checked-in switch ON; a test flips it itself.
vi.mock('../../config/publisher.json', () => ({ default: { enabled: false } }));
// Configure before registering the Git subprocess tests (Windows runs exceed 20 seconds).
vi.setConfig({ testTimeout: 300_000 });

/** A test that watches another run through its own transport must not reuse an answer. */
const lookAgain = (git: LocalRepository) => {
  if (git instanceof RemoteRepository) git.forget();
};

export function registerPublisherContractTests(
  transport: 'simulator' | 'remote',
  part = 0,
  parts = 1,
) {
  let slot = 0;
  const take = () => slot++ % parts === part;
  const noop = () => {};
  const makeEach = (base: { each: typeof vitestIt.each }) =>
    ((cases: readonly unknown[]) =>
      take() ? base.each(cases as never) : noop) as unknown as typeof vitestIt.each;
  const it = Object.assign(
    ((...args: Parameters<typeof vitestIt>) =>
      take() ? vitestIt(...args) : undefined) as unknown as typeof vitestIt,
    {
      each: makeEach(vitestIt),
      skipIf: (condition: unknown) => {
        const skipped = vitestIt.skipIf(condition);
        return Object.assign(
          ((...args: Parameters<typeof vitestIt>) =>
            take() ? skipped(...args) : undefined) as unknown as typeof vitestIt,
          { each: makeEach(skipped) },
        );
      },
    },
  );
  it.each([false, true])(
    'pipeline bundles real heads, isolates publish writes, and catches up (bad key=%s)',
    async (badKey) => {
      const f = await setup();
      const repo = 'Database-Clarity/Live-Clarity-Database';
      await f.request(A, [123], undefined, { repo });
      const originalLive = f.git.head(L);
      const checkoutRoot = mkdtempSync(join(tmpdir(), 'pipeline-checkout-'));
      const checkout = join(checkoutRoot, 'checkout');
      roots.push(checkoutRoot);
      execFileSync(
        'git',
        [
          'clone',
          '--depth=1',
          '--branch',
          'editor-data',
          '--',
          pathToFileURL(f.upstream).href,
          checkout,
        ],
        { stdio: 'pipe' },
      );
      const bundleRef = 'refs/heads/editor-data-bundle';
      // A report push wins the initial bundle lease, after the pipeline snapshot.
      f.pub.bundle();
      f.change(D, { 'notes.json': { changed: true } });
      const origin = new LocalRepository(f.upstream);
      const reportBase = f.git.head(bundleRef)!;
      const reportTree = {
        ...origin.tree(reportBase),
        'report-items.json': origin.writeBlob('catalog bytes'),
      };
      const reportCommit = origin.commit(reportBase, reportTree, 'Concurrent report update');
      const hook = join(checkout, '.git', 'hooks', 'pre-push');
      vi.stubEnv('PUBLISHER_FIXTURE_ORIGIN', f.upstream.replace(/\\/g, '/'));
      writeFileSync(
        hook,
        `#!/bin/sh\ngit --git-dir "$PUBLISHER_FIXTURE_ORIGIN" update-ref ${bundleRef} ${reportCommit} ${reportBase} 2>/dev/null || true\n`,
      );
      chmodSync(hook, 0o755);
      let latest = f.git.head(D)!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          latest = f.change(D, {
            'tooltips/123.json': {
              ...f.tooltip,
              associated: [{ hash: 456, kind: 'related' as const }],
            },
          });
          return new Response(
            JSON.stringify({
              algorithm: 'Ed25519',
              publicKey: f.options.publicKey,
              fingerprint: badKey ? 'bad' : f.options.keyFingerprint,
            }),
          );
        }),
      );
      const out = join(checkout, 'artifacts');
      const task = runPipeline(
        checkout,
        { ...f.options, repo, keyEndpoint: 'https://worker.invalid/publish/key' },
        out,
      );
      if (badKey) await expect(task).rejects.toThrow('fingerprint');
      else await task;
      expect(f.git.head(D)).toBe(latest);
      expect(f.git.head(L)).toBe(originalLive);
      expect(f.git.tree(latest)[paths(A).request]).toBeDefined();
      expect(f.git.tree(latest)[paths(A).log]).toBeUndefined();
      expect(f.git.head(paths(A).candidate)).toBeUndefined();
      const bundle = f.pub.read<{
        sourceCommit: string;
        publishQueue: {
          opId: string;
          requester: { id: number; login: string };
          hashes: number[];
          createdAt: string;
        }[];
      }>(f.git.tree(f.git.head(bundleRef)!), 'bundle.json')!;
      expect(f.git.ancestor(reportCommit, f.git.head(bundleRef)!)).toBe(true);
      expect(f.git.tree(f.git.head(bundleRef)!)['report-items.json']).toBe(
        reportTree['report-items.json'],
      );
      expect(bundle.sourceCommit).toBe(latest);
      expect(bundle.publishQueue.map((p) => p.opId)).toEqual([A]);
      expect(Object.keys(bundle.publishQueue[0]).sort()).toEqual([
        'createdAt',
        'hashes',
        'opId',
        'requester',
      ]);
      expect(bundle.publishQueue[0].hashes).toEqual([123]);
      expect(bundle.publishQueue[0].requester.id).toBeTypeOf('number');
      const report = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
      expect(report.publishWritesEnabled).toBe(false);
      expect(report.reports).toHaveLength(2);
      const manifest = JSON.parse(readFileSync(join(out, 'would-be-commits.json'), 'utf8'));
      expect(manifest.commits > 0).toBe(!badKey);
      expect(existsSync(join(out, 'would-be-commits.bundle'))).toBe(!badKey);
      if (badKey) return;
      const artifact = join(checkout, 'inspect.git');
      execFileSync('git', ['clone', '--bare', f.upstream, artifact], {
        stdio: 'pipe',
      });
      execFileSync(
        'git',
        [
          '--git-dir',
          artifact,
          'fetch',
          join(out, 'would-be-commits.bundle'),
          '+refs/heads/*:refs/heads/*',
        ],
        { stdio: 'pipe' },
      );
      const simulatedLog = execFileSync(
        'git',
        ['--git-dir', artifact, 'ls-tree', '-r', 'refs/heads/editor-data'],
        { encoding: 'utf8' },
      );
      expect(simulatedLog.includes(paths(A).log)).toBe(!badKey);
    },
  );

  it.skipIf(transport !== 'remote').each(['save', 'failure', 'pins'] as const)(
    'a publishing run copies the branches it reads, whole, and once (%s during the run)',
    async (during) => {
      const liveBranch = during === 'pins' ? 'converter' : 'converter-v2-test';
      const f = await setup(liveBranch);
      const upstream = new LocalRepository(f.upstream);
      const liveRef = `refs/heads/${liveBranch}`;
      const pinsRef = 'refs/heads/export-pins';
      const runtime = '// pinned fixture publisher\n';
      const digest = createHash('sha256').update(runtime).digest('hex');
      const config = {
        ...f.options,
        repo: 'Database-Clarity/Live-Clarity-Database',
        keyEndpoint: 'https://worker.invalid/publish/key',
        publishWritesEnabled: true,
        publisherDigest: digest,
        verifierDigest: createHash('sha256').update('// verifier\n').digest('hex'),
      };
      f.options.repo = config.repo;
      const land = (ref: string, files: Record<string, string>, message: string) => {
        const head = upstream.head(ref);
        const tree = head ? upstream.tree(head) : {};
        for (const [path, text] of Object.entries(files)) tree[path] = upstream.writeBlob(text);
        const next = upstream.commit(head, tree, message);
        upstream.cas(ref, head, next);
        return next;
      };
      if (during === 'pins') {
        const engine = '// engine\n';
        const pin = 'c'.repeat(40) + '\n';
        land(
          liveRef,
          {
            [exportEnginePinPath]: pin,
            [exportEnginePath]: engine,
            [exportEngineCapabilitiesPath]: encode({
              version: 1,
              enhancedSymbol: true,
              engineOid: upstream.writeBlob(engine),
              pinOid: upstream.writeBlob(pin),
            }),
          },
          'Install fixture engine',
        );
      }
      land(
        D,
        {
          '.publisher/config.json': encode(config),
          '.publisher/PIN': encode({
            sourceSha: config.publisherSha,
            sha256: digest,
            capabilities: ['globalsRelease', 'globalsInPlaceV1'],
          }),
          '.publisher/publisher.mjs': runtime,
          '.publisher/verify-publication.mjs': '// verifier\n',
        },
        'Install fixture publisher',
      );
      land('refs/heads/agents/unrelated', { file: 'not for the publisher' }, 'Unrelated branch');
      land(pinsRef, { 'pins/latest.json': encode({}) }, 'Older pin');
      lookAgain(f.git);
      f.pub.bundle();
      await f.request(A);
      const root = mkdtempSync(join(tmpdir(), 'one-copy-'));
      roots.push(root);
      const checkout = join(root, 'checkout');
      execFileSync(
        'git',
        ['clone', '--depth=1', '-b', 'editor-data', pathToFileURL(f.upstream).href, checkout],
        { stdio: 'pipe' },
      );
      const output = join(root, 'github-output');
      vi.stubEnv('GITHUB_TOKEN', 'fixture-token');
      vi.stubEnv('GITHUB_OUTPUT', output);
      vi.stubGlobal('fetch', async () =>
        Response.json({
          algorithm: 'Ed25519',
          publicKey: f.options.publicKey,
          fingerprint: f.options.keyFingerprint,
        }),
      );
      let saved: string | undefined;
      let failing = during === 'failure';
      const copies = new Set<string>();
      const remoteGit = RemoteRepository.prototype.remoteGit;
      const spy = vi.spyOn(RemoteRepository.prototype, 'remoteGit').mockImplementation(function (
        this: RemoteRepository,
        args,
      ) {
        copies.add(basename(this.path));
        const publish = args[0] === 'push' && args.includes('--atomic');
        if (publish && failing) {
          failing = false;
          throw new Error('Rejected push');
        }
        // The bundle write after the publication: somebody saves in the same moment.
        const bundled = args[0] === 'push' && args.at(-1)?.endsWith('editor-data-bundle');
        const result = remoteGit.call(
          this,
          args.map((arg) =>
            arg === `https://github.com/${config.repo}.git` ? pathToFileURL(f.upstream).href : arg,
          ),
        );
        const landed = Object.hasOwn(upstream.tree(upstream.head(liveRef)!), paths(A).receipt);
        if (bundled && landed && !saved) {
          saved = land(D, { 'tooltips/456.json': encode({ ...f.tooltip, hash: 456 }) }, 'Save');
          if (during === 'pins') {
            const input = upstream.blob(
              upstream.tree(upstream.head(liveRef)!)['liveDescriptions.json'],
            );
            land(
              pinsRef,
              {
                'pins/latest.json': encode({
                  inputSha256: createHash('sha256').update(input).digest('hex'),
                  engine: 'c'.repeat(40),
                  generatorSha: config.generatorSha,
                }),
              },
              'The outputs were built during the run',
            );
          }
        }
        return result;
      });
      publisherConfig.enabled = true;
      try {
        const run = () => runPipeline(checkout, config, join(root, 'out'), true);
        if (during === 'failure') {
          await expect(run()).rejects.toThrow('Rejected push');
          expect(upstream.tree(upstream.head(D)!)[paths(A).log]).toBeUndefined();
          // After a failure the copy may lack what GitHub has: only then a second one is made.
          expect([...copies]).toEqual(['initial.git', 'catch-up.git']);
          copies.clear();
        }
        await run();
        expect([...copies]).toEqual(['initial.git']);
        lookAgain(f.git);
        const log = f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log);
        expect(log).toMatchObject({
          candidateCommit: upstream.head(liveRef),
          result: { status: 'done' },
        });
        expect(saved).toBeDefined();
        const bundle = upstream.tree(upstream.head('refs/heads/editor-data-bundle')!);
        const { sourceCommit, tooltips } = JSON.parse(upstream.blob(bundle['bundle.json']));
        expect(sourceCommit).toBe(upstream.head(D));
        expect(tooltips).toHaveProperty('456');
        if (during === 'pins')
          expect(readFileSync(output, 'utf8')).toBe('production_push=false\npublication=\n');
        const inCheckout = (...args: string[]) =>
          execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
        expect(
          inCheckout('for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin').split(
            '\n',
          ),
        ).toEqual(
          expect.arrayContaining(['editor-data', 'editor-data-bundle', 'export-pins', liveBranch]),
        );
        expect(inCheckout('for-each-ref', 'refs/remotes/origin/agents')).toBe('');
        expect(inCheckout('rev-parse', '--is-shallow-repository')).toBe('false');
        for (const branch of ['editor-data', liveBranch]) {
          const seen = inCheckout('rev-parse', `refs/remotes/origin/${branch}`);
          expect(inCheckout('rev-list', '--count', seen)).toBe(
            upstream.git(['rev-list', '--count', seen]).trim(),
          );
        }
      } finally {
        publisherConfig.enabled = false;
        spy.mockRestore();
      }
    },
  );

  describe('conversion of the old and the new live file', () => {
    const row = (hash: number, main: string, extra: object = {}) => ({
      hash,
      editor: { en: { main, secondary: '' } },
      ...extra,
    });
    async function withLive(rows: Record<string, object>) {
      const f = await setup();
      const old = f.pub.read<{ perks: object }>(
        f.git.tree(f.git.head(L)!),
        'liveDescriptions.json',
      )!;
      f.change(L, { 'liveDescriptions.json': { ...old, perks: { ...old.perks, ...rows } } });
      const real = buildLegacy;
      /** A fault the converter would find in one row's text. */
      const convert = vi
        .spyOn(converter, 'buildLegacy')
        .mockImplementation((input, preset, options) => {
          const left = new Set([...(options?.identical ?? [])].map(String));
          for (const [hash, value] of Object.entries(input.perks))
            if (!left.has(hash) && 'editor' in value && value.editor.en?.main.includes('FAULT'))
              throw new Error(`fault in ${hash}`);
          return real(input, preset, options);
        });
      onTestFinished(() => convert.mockRestore());
      const result = (id: string) =>
        f.pub.read<{ result: { status: string; error?: string } }>(
          f.git.tree(f.git.head(D)!),
          paths(id).log,
        )!.result;
      return { ...f, convert, result };
    }

    it('a fault in the new text of any row stops the publish', async () => {
      const f = await withLive({ 123: row(123, 'Fine.') });
      const live = f.git.head(L);
      f.tooltip.text.en!.text = 'A new FAULT.';
      f.change(D, { 'tooltips/123.json': f.tooltip });
      await f.request(A);
      await f.pub.run();
      expect(f.result(A)).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('conversion failed: Error: fault in 123'),
      });
      expect(f.git.head(L)).toBe(live);
    });

    it("a fault in a row nobody publishes, old and new, still stops it, and is not the proposal's", async () => {
      const f = await withLive({ 200: row(200, 'An old FAULT.') });
      const live = f.git.head(L);
      const merge = vi.spyOn(f.pub, 'merge');
      await f.request(A);
      await f.pub.run();
      expect(f.result(A)).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('conversion failed: Error: fault in 200'),
      });
      const [first] = merge.mock.results;
      expect(first.type).toBe('throw');
      expect((first.value as Error).constructor).toBe(ConsumerOutputRejected);
      expect(f.git.head(L)).toBe(live);
    });

    it('a fault only in the old text does not stop the text that repairs it', async () => {
      const f = await withLive({ 123: row(123, 'An old FAULT.') });
      await f.request(A);
      await f.pub.run();
      f.assertDone();
    });

    it('a row that was empty before stays allowed, also a pointer whose target has text', async () => {
      // The pointer's own type hides the only line its target shows.
      const f = await withLive({
        300: row(300, ''),
        301: row(301, 'export only (\nhidden\n)'),
        400: row(400, 'enhanced (\nShown.\n)', { type: enhancedMarkupType }),
        401: { hash: 401, aliasOf: 400, aliasKind: 'name', type: 'Weapon Trait' },
      });
      // A move asks for the eighth format, the only one that writes pointers.
      f.change(D, {
        'config/inactive.json': { 999: { by: 1, at: '2026-11-14T00:00:00Z' } },
      });
      await f.request(A);
      await f.pub.run();
      f.assertDone();
      // Each conversion of the old file leaves out exactly the rows that cannot matter.
      const partial = f.convert.mock.calls.filter(([, , options]) => options?.identical);
      expect(partial.length).toBeGreaterThan(0);
      for (const [input, preset, options] of partial) {
        const parse = (bytes: Uint8Array) =>
          JSON.parse(new TextDecoder().decode(bytes)) as Record<string, object>;
        const whole = parse(buildLegacy(input, preset));
        const part = parse(buildLegacy(input, preset, options));
        const left = new Set([...options!.identical!].map(String));
        for (const hash of Object.keys(input.perks))
          if (!left.has(hash)) expect(part[hash]).toEqual(whole[hash]);
      }
      expect(partial.some(([, preset]) => preset === 'clarityV2')).toBe(true);
    });
  });

  it('rebuilds a raced publisher bundle on the winning report commit', async () => {
    const f = await setup();
    const bundleRef = 'refs/heads/editor-data-bundle';
    f.pub.bundle();
    const old = f.git.head(bundleRef)!;
    const data = f.change(D, { 'notes.json': { changed: true } });
    const writes = f.git.cas.bind(f.git);
    const origin = new LocalRepository(f.upstream);
    const catalog = origin.writeBlob('report contents');
    const report = origin.commit(
      old,
      { ...origin.tree(old), 'report-items.json': catalog },
      'Concurrent report update',
    );
    const cas = vi.spyOn(f.git, 'cas').mockImplementationOnce((ref, base, next) => {
      expect(ref).toBe(bundleRef);
      origin.cas(ref, old, report);
      writes(ref, base, next);
    });
    f.pub.bundle();
    const head = f.git.head(bundleRef)!;
    expect(f.git.git(['rev-parse', `${head}^`]).trim()).toBe(report);
    const tree = f.git.tree(head);
    expect(tree['report-items.json']).toBe(catalog);
    expect(f.pub.read(tree, 'bundle.json')).toHaveProperty('sourceCommit', data);
    expect(cas).toHaveBeenCalledTimes(2);
    cas.mockRestore();
  });

  it('invalid bundle inputs preserve the prior bundle, including the remote pipeline bundle', async () => {
    const f = await setup();
    f.pub.bundle();
    const ref = 'refs/heads/editor-data-bundle',
      old = f.git.head(ref);
    const base = f.git.tree(f.git.head(D)!);
    const invalid = [
      { 'tooltips/123.json': { ...f.tooltip, hash: 234 } },
      { 'tooltips/123.json': { hash: 123, text: 'bad schema' } },
      { 'tooltips/0123.json': f.tooltip },
      { 'tooltips/nested/123.json': f.tooltip },
      { 'config/permissions.json': { users: [] } },
      { 'live/pushed.json': { 123: 'invalid digest' } },
    ];
    for (const files of invalid) {
      const tree = { ...base };
      for (const [path, value] of Object.entries(files))
        tree[path] = f.git.writeBlob(encode(value));
      const h = f.git.head(D)!;
      f.git.cas(D, h, f.git.commit(h, tree, 'Invalid bundle fixture'));
      expect(() => f.pub.bundle()).toThrow();
      expect(f.git.head(ref)).toBe(old);
    }
    const empty = { ...base };
    for (const path of Object.keys(empty)) if (path.startsWith('tooltips/')) delete empty[path];
    f.git.cas(D, f.git.head(D), f.git.commit(f.git.head(D), empty, 'Empty tooltips'));
    expect(() => f.pub.bundle()).toThrow('No tooltips');
    expect(f.git.head(ref)).toBe(old);
    const checkoutRoot = mkdtempSync(join(tmpdir(), 'invalid-pipeline-'));
    roots.push(checkoutRoot);
    const checkout = join(checkoutRoot, 'checkout');
    execFileSync('git', ['clone', '--branch', 'editor-data', f.upstream, checkout], {
      stdio: 'pipe',
    });
    vi.stubGlobal('fetch', vi.fn());
    await expect(
      runPipeline(
        checkout,
        {
          ...f.options,
          repo: 'Database-Clarity/Live-Clarity-Database',
          keyEndpoint: 'https://worker.invalid/publish/key',
        },
        join(checkoutRoot, 'artifacts'),
      ),
    ).rejects.toThrow('No tooltips');
    expect(f.git.head(ref)).toBe(old);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a correctly signed link-only request without live or push-marker writes', async () => {
    const f = await setup();
    const empty = { ...f.tooltip, text: {} };
    f.change(D, { 'tooltips/123.json': empty });
    await f.request(A, [123], { 123: await publishableHash(empty) });
    const live = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(live);
    const tree = f.git.tree(f.git.head(D)!);
    expect(f.pub.read(tree, paths(A).log)).toMatchObject({ result: { status: 'rejected' } });
    expect(f.pub.read(tree, 'live/pushed.json')).toEqual({});
    expect(tree['live/tooltips/123.json']).toBeUndefined();
  });

  it('publishes the reviewed showcase through the normal receipt and leaves every legacy output exact', async () => {
    const f = await setup();
    const hash = showcaseTooltipHash;
    const sample: Tooltip = {
      hash,
      custom: { name: showcaseName, categoryId: showcaseCategory },
      text: { en: { ...f.tooltip.text.en!, text: showcaseText } },
      associated: [],
    };
    const data = f.git.tree(f.git.head(D)!);
    const pin = f.pub.read<{ capabilities: string[] }>(data, '.publisher/PIN')!;
    f.change(D, {
      '.publisher/PIN': {
        ...pin,
        capabilities: [...pin.capabilities, showcasePublicationCapability],
      },
      [`tooltips/${hash}.json`]: sample,
    });
    const live = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const before = live();
    await f.request(A, [hash], { [hash]: await publishableHash(sample) });
    await f.pub.run();
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: expect.stringContaining('Only maintainers') },
    });
    expect(live()).toEqual(before);
    f.change(D, {
      'config/permissions.json': { users: { '1': { login: 'alice', role: 'maintainer' } } },
    });
    await f.request(B, [hash], { [hash]: await publishableHash(sample) });
    await f.pub.run();
    f.assertDone(B);
    const after = live();
    expect(after).toEqual({ ...before, showcase: { name: showcaseName, text: showcaseText } });
    expect(after.perks[hash]).toBeUndefined();
    for (const preset of legacyPresets)
      expect(buildLegacy(after, preset)).toEqual(buildLegacy(before, preset));

    // A formatting-only change can affect v2; its receipt must bind the raw source bytes.
    const next = structuredClone(sample);
    next.text.en!.text = showcaseText.replace('<arc Jolt />', '<arc/>Jolt');
    expect(await publishableHash(next)).not.toBe(await publishableHash(sample));
    f.change(D, { [`tooltips/${hash}.json`]: next });
    await f.request(C, [123]);
    await f.pub.run();
    f.assertDone(C);
    expect(live().showcase).toEqual(after.showcase);
    const staleOp = A.slice(0, -1) + '4';
    await f.request(staleOp, [hash], { [hash]: await publishableHash(sample) });
    const beforeStale = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(beforeStale);
    expect(live().showcase).toEqual(after.showcase);
  });

  it('publishes the associated tooltips of the showcase, and links each one once it is published', async () => {
    const f = await setup();
    const hash = showcaseTooltipHash;
    f.options.facts[125] = { name: 'Target', type: 'perk' };
    f.options.facts[456] = { name: 'Target alias', type: 'perk' };
    f.options.aliases[456] = { to: 125, kind: 'frame' };
    const sample: Tooltip = {
      hash,
      custom: { name: showcaseName, categoryId: showcaseCategory },
      text: { en: { ...f.tooltip.text.en!, text: showcaseText } },
      associated: [
        { hash: 456, kind: 'key-context' },
        { hash: 123, kind: 'related' },
      ],
    };
    const target: Tooltip = { ...f.tooltip, hash: 125 };
    const pin = f.pub.read<{ capabilities: string[] }>(
      f.git.tree(f.git.head(D)!),
      '.publisher/PIN',
    )!;
    f.change(D, {
      'config/permissions.json': { users: { '1': { login: 'alice', role: 'maintainer' } } },
      '.publisher/PIN': {
        ...pin,
        capabilities: [...pin.capabilities, showcasePublicationCapability, 'dormantAssociationsV1'],
      },
      [`tooltips/${hash}.json`]: sample,
      'tooltips/125.json': target,
    });
    const live = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const links = () => {
      const file = newStyleFile('example', 'structured');
      file.data.categories = ['perk'];
      file.data.keys = ['references'];
      file.data.includeShowcase = true;
      const items = Object.fromEntries([123, 125, 456].map((id) => [id, { categoryId: 'perk' }]));
      const { expanded } = compile(live(), file, {
        catalog: { items, categories: [{ id: 'perk' }] },
      });
      const { buildsOn, references } = expanded!['-1']!;
      return { buildsOn, references };
    };
    await f.request(A, [123]);
    await f.pub.run();
    f.assertDone(A);
    const before = live();
    await f.request(B, [hash], { [hash]: await publishableHash(sample, f.options.aliases) });
    await f.pub.run();
    f.assertDone(B);
    const associated = [
      { hash: 125, kind: 'key-context' },
      { hash: 123, kind: 'related' },
    ];
    expect(live()).toEqual({
      ...before,
      showcase: { name: showcaseName, text: showcaseText, associated },
    });
    for (const preset of legacyPresets)
      expect(buildLegacy(live(), preset)).toEqual(buildLegacy(before, preset));
    // Tooltip 125 is saved but not published yet.
    expect(links()).toEqual({ buildsOn: undefined, references: [123] });
    await f.request(C, [125], { 125: await publishableHash(target, f.options.aliases) });
    await f.pub.run();
    f.assertDone(C);
    expect(live().showcase!.associated).toEqual(associated);
    expect(links()).toEqual({ buildsOn: [125], references: [123] });
  });

  it.each([125, 456])(
    'rejects association-race after target %s becomes text-less',
    async (target) => {
      const f = await setup();
      f.options.aliases = { 456: { to: 125, kind: 'frame' } };
      const root = { ...f.tooltip, associated: [{ hash: target, kind: 'related' as const }] };
      const associated: Tooltip = {
        ...f.tooltip,
        hash: 125,
        custom: { name: 'Associated', categoryId: 'perk' },
      };
      f.change(D, { 'tooltips/123.json': root, 'tooltips/125.json': associated });
      await f.request(A, [123], { 123: await publishableHash(root, f.options.aliases) });
      f.change(D, { 'tooltips/125.json': { ...associated, text: {} } });
      const live = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(live);
      const tree = f.git.tree(f.git.head(D)!);
      expect(f.pub.read(tree, paths(A).log)).toMatchObject({ result: { status: 'rejected' } });
      expect(f.pub.read(tree, 'live/pushed.json')).toEqual({});
    },
  );

  it.each(['later', 'together', 'missing-engine', 'held-target'] as const)(
    'projects a known dormant reference only with published target text (%s)',
    async (mode) => {
      const f = await setup();
      const pin = f.pub.read<{ capabilities: string[] }>(
        f.git.tree(f.git.head(D)!),
        '.publisher/PIN',
      )!;
      f.options.facts[125] = { name: 'Reference target', type: 'perk' };
      f.options.aliases[456] = { to: 125, kind: 'frame' };
      f.options.facts[456] = { name: 'Reference alias', type: 'perk' };
      const parent = f.git.head(L)!;
      const live = f.git.tree(parent);
      live[exportEnginePath] = f.git.writeBlob('fixture converter runtime');
      live[exportEnginePinPath] = f.git.writeBlob('fixture converter source');
      if (mode !== 'missing-engine')
        live[exportEngineCapabilitiesPath] = f.git.writeBlob(
          JSON.stringify({
            version: 1,
            dormantAssociations: true,
            engineOid: live[exportEnginePath],
            pinOid: live[exportEnginePinPath],
          }),
        );
      f.git.cas(L, parent, f.git.commit(parent, live, 'Install reference-capable fixture engine'));
      f.change(D, {
        '.publisher/PIN': {
          ...pin,
          capabilities: [
            ...pin.capabilities,
            translationPublishCapability,
            'dormantAssociationsV1',
            'wholeSelectionV1',
          ],
        },
      });
      await f.request(A);
      await f.pub.operation(A);
      f.assertDone(A);
      const bytes = () => f.git.blob(f.git.tree(f.git.head(L)!)['liveDescriptions.json']!);
      const before = bytes();
      const reader: Tooltip = {
        ...f.tooltip,
        associated: [
          { hash: 456, kind: 'key-context' },
          { hash: 125, kind: 'related' },
        ],
      };
      const target = {
        ...f.tooltip,
        hash: 125,
        text: { en: { ...f.tooltip.text.en!, text: 'New target' } },
      };
      f.change(D, { 'tooltips/123.json': reader, 'tooltips/125.json': target });
      const readerDigest = await publishableHash(reader, f.options.aliases);
      const targetDigest = await publishableHash(target, f.options.aliases);
      const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };
      if (mode === 'later') {
        f.change(D, { 'config/inactive.json': { 125: stamp } });
        await f.request(B, [123], { 123: readerDigest });
        await f.pub.operation(B);
        f.assertDone(B);
        expect(bytes()).toBe(before);
        const savedButUnapproved = { ...reader, associated: [], text: target.text };
        f.change(D, {
          'tooltips/123.json': savedButUnapproved,
          'config/inactive.json': { 125: { ...stamp, inactive: false } },
        });
        await f.request(C, [125], { 125: targetDigest });
      } else if (mode === 'held-target') {
        const empty = { ...target, text: {} };
        f.change(D, { 'tooltips/125.json': empty });
        await f.request(
          C,
          [123, 125],
          {
            123: readerDigest,
            125: await publishableHash(empty, f.options.aliases),
          },
          { selection: 'whole' },
        );
      } else {
        await f.request(C, [123, 125], { 123: readerDigest, 125: targetDigest });
      }
      await f.pub.operation(C);
      if (mode === 'missing-engine') {
        expect(bytes()).toBe(before);
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(C).log)).toMatchObject({
          result: {
            status: 'rejected',
            error: expect.stringContaining('compatible export engine'),
          },
        });
        return;
      }
      f.assertDone(C);
      if (mode === 'held-target') {
        expect(bytes()).toBe(before);
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(C).log)).toMatchObject({
          result: { held: [{ hash: 125, code: 'refused' }] },
        });
        return;
      }
      const previous = JSON.parse(before).perks[123];
      const after = JSON.parse(bytes()).perks;
      const visible = [{ hash: 125, kind: 'key-context' }];
      expect(after[123].associated).toEqual(visible);
      expect(after[123].editor).toEqual(previous.editor);
      expect(after[123].updateTracker).toEqual(previous.updateTracker);
      if (mode === 'later') {
        expect(after[123]).toEqual({ ...previous, associated: visible });
        f.change(D, { 'config/inactive.json': { 125: stamp } });
        const removal = A.slice(0, -1) + 'D';
        await f.request(removal, [125], { 125: await inactiveRemovalHash(125) });
        await f.pub.operation(removal);
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(removal).log)).toMatchObject({
          result: { status: 'rejected', error: expect.stringContaining('associates inactive') },
        });
        expect(JSON.parse(bytes()).perks[123]).toEqual(after[123]);
        expect(JSON.parse(bytes()).perks[125]).toEqual(after[125]);
      }
    },
  );

  it.each(['native', 'transitive'] as const)(
    'checks only direct associations, ignoring an unselected target draft (%s)',
    async (mode) => {
      const f = await setup();
      const published = {
        hash: 125,
        editor: { en: { main: 'Published', secondary: 'Published' } },
      };
      f.change(L, {
        'liveDescriptions.json': {
          perks: {
            ...f.pub.read<{ perks: Record<string, unknown> }>(
              f.git.tree(f.git.head(L)!),
              'liveDescriptions.json',
            )!.perks,
            125: published,
          },
          databaseSettings: {},
        },
      });
      const root = { ...f.tooltip, associated: [{ hash: 125, kind: 'related' as const }] };
      f.change(D, {
        'tooltips/123.json': root,
        'tooltips/125.json': {
          ...f.tooltip,
          hash: 125,
          associated: mode === 'transitive' ? [{ hash: 126, kind: 'related' as const }] : [],
          text: {
            en: {
              ...f.tooltip.text.en!,
              text: mode === 'native' ? '{{base|enhanced}}' : 'Written draft',
            },
          },
        },
        'tooltips/126.json': { ...f.tooltip, hash: 126, text: {} },
      });
      await f.request(A, [123], { 123: await publishableHash(root) });
      await f.pub.run();
      const live = f.pub.read<{ perks: Record<string, unknown> }>(
        f.git.tree(f.git.head(L)!),
        'liveDescriptions.json',
      )!;
      expect(live.perks[125]).toEqual(published);
      expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
        result: { status: 'done' },
      });
    },
  );

  const A = '01K95H00000000000000000001',
    B = '01K95H00000000000000000002';
  const D = 'refs/heads/editor-data',
    L = 'refs/heads/converter-v2-test';
  const encode = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
  const roots: string[] = [];
  const templateRepos = new Map<string, string>();
  const sharedKeys = generateKeyPairSync('ed25519');
  const sharedPublicKey = sharedKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const sharedKeyFingerprint = createHash('sha256')
    .update(sharedKeys.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  afterAll(() => {
    for (const dir of templateRepos.values()) rmSync(dir, { recursive: true, force: true });
    templateRepos.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  });
  it('refuses a new computed text-less Nail, Meet Hammer row before committing any candidate', async () => {
    const f = await setup();
    const source = {
      ...f.tooltip,
      hash: 1209885908,
      custom: { name: 'Nail, Meet Hammer', categoryId: 'perk' },
      text: { en: { ...f.tooltip.text.en!, text: 'import main from 2152442764' } },
    };
    const target = { hash: 2152442764, editor: { en: { main: '', secondary: '' } } };
    const old = f.pub.read<{ perks: Record<string, unknown>; databaseSettings: unknown }>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!;
    f.change(L, {
      'liveDescriptions.json': { ...old, perks: { ...old.perks, 2152442764: target } },
    });
    f.change(D, { 'tooltips/1209885908.json': source });
    await f.request(A, [source.hash], { [source.hash]: await publishableHash(source) });
    f.change(D, {
      'config/permissions.json': {
        users: { '1': { login: 'alice', role: 'editor' }, '2': { login: 'bob', role: 'editor' } },
      },
    });
    await f.request(B, [123], undefined, { requester: { id: 2, login: 'bob' } });
    const live = f.git.head(L);
    await f.pub.operation(A);
    expect(f.git.head(L)).toBe(live);
    const rejected = f.git.head(D)!;
    expect(f.pub.read(f.git.tree(rejected), paths(A).log)).toMatchObject({
      result: {
        status: 'rejected',
        error: expect.stringMatching(/TextlessConsumerOutput.*1209885908/),
      },
    });
    expect(f.git.git(['show', '-s', '--format=%an <%ae>|%cn <%ce>', rejected]).trim()).toBe(
      'alice <1+alice@users.noreply.github.com>|clarity-editor-backend[bot] <clarity-editor-backend[bot]@users.noreply.github.com>',
    );
    expect(f.git.head(paths(A).candidate)).toBeUndefined();
    await f.pub.run();
    f.assertDone(B);
    expect(
      f.pub.read<Record<string, string>>(f.git.tree(f.git.head(D)!), 'live/pushed.json'),
    ).not.toHaveProperty('1209885908');
  });

  it('credits Publish, Record, and bundle commits from the signed requester and app', async () => {
    const f = await setup();
    await f.request();
    await f.pub.operation(A);
    const live = f.git.head(L)!;
    const identity = (commit: string) =>
      f.git.git(['show', '-s', '--format=%an <%ae>|%cn <%ce>', commit]).trim();
    const expected =
      'alice <1+alice@users.noreply.github.com>|clarity-editor-backend[bot] <clarity-editor-backend[bot]@users.noreply.github.com>';
    expect(identity(live)).toBe(expected);
    expect(identity(f.git.head(D)!)).toBe(expected);
    // Closing a retried request is still attributable to its signed requester.
    await f.request();
    await f.pub.operation(A);
    expect(identity(f.git.head(D)!)).toBe(expected);
    expect(f.git.head(L)).toBe(live);
    f.pub.bundle();
    expect(identity(f.git.head('refs/heads/editor-data-bundle')!)).toBe(
      'clarity-editor-backend[bot] <clarity-editor-backend[bot]@users.noreply.github.com>|clarity-editor-backend[bot] <clarity-editor-backend[bot]@users.noreply.github.com>',
    );
  });

  it('does not credit a forged requester, and rejects identity injection', async () => {
    const f = await setup();
    const { envelope } = await f.request();
    const forged = JSON.parse(envelope.payload);
    forged.requester.login = 'forged';
    f.change(D, { [paths(A).request]: { ...envelope, payload: stableStringify(forged) } });
    const live = f.git.head(L);
    await f.pub.operation(A);
    expect(f.git.head(L)).toBe(live);
    expect(f.git.git(['show', '-s', '--format=%an', f.git.head(D)!]).trim()).toBe(
      'clarity-editor-backend[bot]',
    );
    for (const login of ['bad\nInjected', 'bad <email>', 'name@example.com', ''])
      expect(() => requesterCredits({ id: 1, login })).toThrow('Invalid publisher requester');
  });

  it('does not allow simulator defaults on a GitHub transport', async () => {
    const f = await setup();
    const remote = new RemoteRepository(f.git.path, {
      repo: 'Database-Clarity/Live-Clarity-Database',
      token: 'local-test-only',
    });
    expect(() => remote.commit(undefined, {}, 'Unattributed')).toThrow(
      'Remote commits require explicit credits',
    );
  });

  it('allows historical computed text-less rows while publishing unrelated text', async () => {
    const f = await setup();
    const old = f.pub.read<{ perks: Record<string, unknown>; databaseSettings: unknown }>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!;
    f.change(L, {
      'liveDescriptions.json': {
        ...old,
        perks: {
          ...old.perks,
          999: {
            hash: 999,
            editor: { en: { main: 'import main from 1000', secondary: 'import main from 1000' } },
          },
          1000: { hash: 1000, editor: { en: { main: '', secondary: '' } } },
        },
      },
    });
    await f.request();
    await f.pub.operation(A);
    f.assertDone();
  });

  it('rejects an unsafe stored candidate before live CAS and continues the queue', async () => {
    const f = await setup();
    await f.request();
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = () => {
      throw new Error('stop before atomic publication');
    };
    await expect(f.pub.operation(A)).rejects.toThrow('stop before atomic publication');
    f.git.casMany = atomic;
    const live = f.git.head(L),
      candidate = f.git.head(paths(A).candidate)!;
    const tree = f.git.tree(candidate);
    tree['liveDescriptions.json'] = f.git.writeBlob(encode({ perks: {}, databaseSettings: {} }));
    const unsafe = f.git.commit(live, tree, 'Simulate an older unsafe candidate');
    f.git.cas(paths(A).candidate, candidate, unsafe);
    await f.request(B);
    await f.pub.operation(A);
    expect(f.git.head(L)).toBe(live);
    expect(f.git.head(paths(A).candidate)).toBeUndefined();
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: expect.stringContaining('stored candidate differs') },
    });
    await f.pub.run();
    f.assertDone(B);
  });

  it.each([false, true])(
    'rejects a candidate with the wrong signed marker (inactive=%s)',
    async (inactive) => {
      const f = await setup();
      if (inactive) {
        f.change(D, {
          'config/inactive.json': { 123: { by: 1, at: '2026-11-14T00:00:00Z' } },
        });
        await f.request(A, [123], { 123: await inactiveRemovalHash(123) });
      } else await f.request(A);
      const create = f.pub.createCandidate.bind(f.pub);
      f.pub.createCandidate = (opId, blob, live, receipt) => {
        receipt.entries[0].digest = '0'.repeat(64);
        return create(opId, blob, live, receipt);
      };
      const before = f.git.head(L);
      await f.pub.operation(A);
      expect(f.git.head(L)).toBe(before);
      expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
        result: {
          status: 'rejected',
          error: expect.stringContaining('Tooltip 123 would publish a different revision'),
        },
      });
    },
  );

  it('recovers a signed alias marker using the generator at the frozen source', async () => {
    const f = await setup();
    f.options.aliases = { 555: { to: 123, kind: 'frame' } };
    f.options.facts[555] = { name: 'Frame alias', type: 'perk' };
    f.change(D, {
      '.publisher/config.json': {
        generatorSha: f.options.generatorSha,
        aliases: f.options.aliases,
        facts: f.options.facts,
      },
    });
    const digest = await inactivePublishableHash(f.tooltip, f.options.aliases);
    await f.request(A, [555], { 555: digest });
    const create = f.pub.createCandidate.bind(f.pub);
    f.pub.createCandidate = (opId, blob, live, receipt) => {
      const candidate = create(opId, blob, live, receipt);
      f.git.cas(L, live, candidate.c);
      f.options.generatorSha = 'c'.repeat(40);
      f.options.aliases = {};
      return candidate;
    };
    await f.pub.operation(A);
    const { result } = f.pub.read<{ result: { status: string; error?: string } }>(
      f.git.tree(f.git.head(D)!),
      paths(A).log,
    )!;
    expect(result.status, result.error).toMatch(/done|unchanged/);
    f.assertDone(A);
    expect(f.pub.read(f.git.tree(f.git.head(D)!), 'live/pushed.json')).toMatchObject({
      123: digest,
    });
  });

  it.each([
    ['snapshot', false],
    ['metadata', false],
    ['export', false],
    ['export', true],
  ] as const)(
    'fails closed for a receipt with a valid signed marker and a mismatched %s (landed=%s)',
    async (part, landed) => {
      const f = await setup();
      await f.request(A);
      const create = f.pub.createCandidate.bind(f.pub);
      f.pub.createCandidate = (opId, blob, live, receipt) => {
        const changed = structuredClone(f.tooltip);
        if (part === 'metadata') changed.text.en!.updatedBy = 'someone-else';
        else changed.text.en!.text = 'different text';
        if (part !== 'export') receipt.entries[0].tooltipBlob = f.git.writeBlob(encode(changed));
        if (part !== 'snapshot')
          receipt.exported = exportLegacy([changed], receipt.now, f.options.facts);
        const candidate = create(opId, blob, live, receipt);
        if (landed) f.git.cas(L, live, candidate.c);
        return candidate;
      };
      const live = f.git.head(L);
      if (landed) {
        await expect(f.pub.operation(A)).rejects.toThrow(
          'Publication already landed. Operator required',
        );
        expect(f.git.tree(f.git.head(D)!)[paths(A).log]).toBeUndefined();
        expect(f.git.tree(f.git.head(D)!)[paths(A).request]).toBeDefined();
      } else {
        await f.pub.operation(A);
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
          result: {
            status: 'rejected',
            error: expect.stringMatching(
              /receipt marker|frozen source snapshot|export or upload markers/,
            ),
          },
        });
      }
      expect(f.git.head(L) === live).toBe(!landed);
      expect(f.pub.read(f.git.tree(f.git.head(D)!), 'live/pushed.json')).toEqual({});
    },
  );

  it.each([true, false])(
    'inactive: an unrelated publish cannot restore an absent pick stub (inactive=%s)',
    async (inactive) => {
      const f = await setup();
      f.options.sandboxConflicts = { 700: [123, 124] };
      f.options.facts[124] = { name: 'Other', type: 'perk' };
      const other = {
        ...f.tooltip,
        hash: 124,
        text: { en: { ...f.tooltip.text.en!, text: 'Other' } },
      };
      f.change(D, {
        'tooltips/124.json': other,
        'config/sandbox-pointers.json': {
          version: 1,
          pointers: { 700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-14T00:00:00Z' } },
        },
        'config/inactive.json': {
          700: { by: 1, at: '2026-11-14T00:00:00Z', ...(!inactive ? { inactive: false } : {}) },
        },
      });
      const before = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      f.change(L, {
        'liveDescriptions.json': {
          ...before,
          perks: { ...before.perks, ...exportLegacy([f.tooltip], pushTime, f.options.facts) },
        },
      });
      await f.request(A, [124], { 124: await publishableHash(other) });
      await f.pub.run();
      f.assertDone(A);
      const after = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      expect(after.perks[123]).toBeDefined();
      expect(after.perks[124]).toBeDefined();
      expect(after.perks[700]).toBeUndefined();
    },
  );

  it.each(['{', 'null'])(
    'inactive: malformed JSON %s is rejected terminally without wedging bundle or later requests',
    async (raw) => {
      const f = await setup();
      await f.request(A);
      await f.request(B);
      const h = f.git.head(D)!,
        tree = f.git.tree(h);
      tree['config/inactive.json'] = f.git.writeBlob(raw);
      f.git.cas(D, h, f.git.commit(h, tree, 'Invalid inactive fixture'));
      const before = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      for (const id of [A, B])
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(id).log)).toMatchObject({
          result: { status: 'rejected', error: expect.stringContaining('config/inactive.json') },
        });
      const bundle = f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
      expect(bundle.inactiveMoves).toBeUndefined();
      f.change(D, { 'config/inactive.json': {} });
      const C = A.slice(0, -1) + '3';
      await f.request(C);
      await f.pub.run();
      f.assertDone(C);
    },
  );

  it('inactive: publishes only selected removals and re-adds, with exact eight-format output and unchanged saved text', async () => {
    const f = await setup();
    f.options.aliases[789] = { to: 123, kind: 'frame' };
    f.options.facts[789] = { name: 'Frame copy', type: 'perk' };
    f.options.facts[124] = { name: 'Retained', type: 'perk' };
    const other = {
      ...f.tooltip,
      hash: 124,
      text: { en: { ...f.tooltip.text.en!, text: 'Retained' } },
    };
    f.change(D, { 'tooltips/124.json': other });
    await f.request(A, [123, 124], {
      123: await publishableHash(f.tooltip, f.options.aliases),
      124: await publishableHash(other, f.options.aliases),
    });
    await f.pub.run();
    f.assertDone(A);
    const readLive = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const before = readLive();
    const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };
    const moves = { 123: stamp, 124: stamp };
    f.change(D, { 'config/inactive.json': moves });
    expect(readLive()).toEqual(before);
    await f.request(B, [123], { 123: await inactiveRemovalHash(123) });
    await f.pub.run();
    f.assertDone(B);
    const after = readLive();
    expect(after.perks[123]).toBeUndefined();
    expect(after.perks[789]).toBeUndefined();
    expect(after.perks[124]).toEqual(before.perks[124]);
    for (const preset of legacyPresets) {
      const original = JSON.parse(new TextDecoder().decode(buildLegacy(before, preset)));
      const actual = JSON.parse(new TextDecoder().decode(buildLegacy(after, preset)));
      delete original[123];
      delete original[789];
      expect(actual, preset).toEqual(original);
    }
    expect(f.pub.read(f.git.tree(f.git.head(D)!), 'tooltips/123.json')).toEqual(f.tooltip);
    const restored = { ...moves, 123: { ...stamp, inactive: false as const } };
    f.change(D, { 'config/inactive.json': restored });
    const C = A.slice(0, -1) + '3';
    await f.request(C, [123], {
      123: await inactivePublishableHash(f.tooltip, f.options.aliases, restored),
    });
    await f.pub.run();
    f.assertDone(C);
    expect(readLive().perks[123]).toBeDefined();
    expect(readLive().perks[789]).toBeDefined();
    expect(readLive().perks[124]).toEqual(before.perks[124]);
  });

  it('inactive: refuses retained live importers before any candidate, then accepts an atomic importer edit and removal', async () => {
    const f = await setup();
    f.options.facts[125] = { name: 'Importer', type: 'perk' };
    const importer = {
      ...f.tooltip,
      hash: 125,
      text: { en: { ...f.tooltip.text.en!, text: 'import main from 123' } },
    };
    const edited = { ...importer, text: { en: { ...importer.text.en!, text: 'No import now' } } };
    const originalLive = f.pub.read<LegacyInput>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!;
    f.change(L, {
      'liveDescriptions.json': {
        ...originalLive,
        perks: {
          ...originalLive.perks,
          ...exportLegacy([f.tooltip, importer], pushTime, f.options.facts),
        },
      },
    });
    f.change(D, {
      'tooltips/125.json': edited,
      'config/inactive.json': { 123: { by: 1, at: '2026-11-14T00:00:00Z' } },
    });
    const before = f.git.head(L);
    await f.request(A, [123], { 123: await inactiveRemovalHash(123) });
    await f.pub.run();
    expect(f.git.head(L)).toBe(before);
    expect(f.git.head(paths(A).candidate)).toBeUndefined();
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: expect.stringContaining('imports inactive') },
    });
    await f.request(B, [123, 125], {
      123: await inactiveRemovalHash(123),
      125: await publishableHash(edited),
    });
    await f.pub.run();
    f.assertDone(B);
    const live = f.pub.read<{ perks: Record<string, unknown> }>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!;
    expect(live.perks[123]).toBeUndefined();
    expect(live.perks[125]).toBeDefined();
  });

  it('inactive: refuses malformed storage terminally, and permits a textless item removal without a tooltip file', async () => {
    const f = await setup();
    f.change(D, { 'config/inactive.json': { 123: { by: 'bad' } } });
    await f.request(A);
    const before = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(before);
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: expect.stringContaining('config/inactive.json') },
    });
    f.change(D, { 'config/inactive.json': { 555: { by: 1, at: '2026-11-14T00:00:00Z' } } });
    await f.request(B, [555], { 555: await inactiveRemovalHash(555) });
    await f.pub.run();
    f.assertDone(B);
    expect(f.git.tree(f.git.head(D)!)['tooltips/555.json']).toBeUndefined();
  });

  it('inactive: rebase rejects a live importer added after candidate creation', async () => {
    const f = await setup();
    const seed = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    f.change(L, {
      'liveDescriptions.json': {
        ...seed,
        perks: { ...seed.perks, ...exportLegacy([f.tooltip], pushTime, f.options.facts) },
      },
    });
    f.change(D, { 'config/inactive.json': { 123: { by: 1, at: '2026-11-14T00:00:00Z' } } });
    await f.request(A, [123], { 123: await inactiveRemovalHash(123) });
    const atomic = f.git.casMany.bind(f.git);
    let race = true;
    const spy = vi.spyOn(f.git, 'casMany').mockImplementation((updates) => {
      if (race) {
        race = false;
        const live = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
        f.options.facts[125] = { name: 'Concurrent importer', type: 'perk' };
        const importer = {
          ...f.tooltip,
          hash: 125,
          text: { en: { ...f.tooltip.text.en!, text: 'import main from 123' } },
        };
        f.change(L, {
          'liveDescriptions.json': {
            ...live,
            perks: { ...live.perks, ...exportLegacy([importer], pushTime, f.options.facts) },
          },
        });
      }
      atomic(updates);
    });
    try {
      await f.pub.run();
    } finally {
      spy.mockRestore();
    }
    expect(race).toBe(false);
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: expect.stringContaining('imports inactive') },
    });
    const live = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    expect(live.perks[123]).toBeDefined();
    expect(live.perks[125]).toBeDefined();
  });

  it('inactive: a frozen candidate rechecks its move when the data file changes before landing', async () => {
    const f = await setup();
    const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };
    f.change(D, { 'config/inactive.json': { 123: stamp } });
    await f.request(A, [123], { 123: await inactiveRemovalHash(123) });
    const cas = f.git.cas.bind(f.git);
    let changed = false;
    const spy = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      cas(ref, old, next);
      if (ref === paths(A).candidate && !changed) {
        changed = true;
        f.change(D, { 'config/inactive.json': { 123: { ...stamp, inactive: false } } });
      }
    });
    try {
      await f.pub.run();
    } finally {
      spy.mockRestore();
    }
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
      result: { status: 'rejected', code: 'selected-rows-changed' },
    });
    expect(changed).toBe(true);
    expect(
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!.perks[123],
    ).toBeUndefined();
    expect(f.pub.read(f.git.tree(f.git.head(D)!), 'config/inactive.json')).toEqual({
      123: { ...stamp, inactive: false },
    });
  });

  const C = A.slice(0, -1) + '3';
  const E = A.slice(0, -1) + '4';
  const at = (minute: number) => `2026-11-14T00:0${minute}:00Z`;
  const clear = (tooltip: Tooltip): Tooltip => ({
    ...tooltip,
    text: { ...tooltip.text, en: { ...tooltip.text.en!, text: '', updatedAt: at(1) } },
  });
  type Setup = Awaited<ReturnType<typeof setup>>;
  const perks = (f: Setup) =>
    f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!.perks;
  const data = <T>(f: Setup, path: string) => f.pub.read<T>(f.git.tree(f.git.head(D)!), path);
  /** What Review names for the clear it shows: the saved text and the published marker. */
  const reviewed = (f: Setup, saved = data<Tooltip>(f, 'tooltips/123.json')!) =>
    clearedReviewHash(saved, data<Record<string, string>>(f, 'live/pushed.json')![123]);
  const result = (f: Setup, id: string) => data<{ result: object }>(f, paths(id).log)!.result;
  const englishChanged = (f: Setup) => {
    f.pub.bundle();
    const head = f.git.head('refs/heads/editor-data-bundle')!;
    return f.pub.read<{ englishChanged?: number[] }>(f.git.tree(head), 'bundle.json')!
      .englishChanged;
  };
  /** 123 published with English and German, with a frame stub, next to an unrelated 124. */
  async function clearedSetup() {
    const f = await setup();
    f.options.aliases[789] = { to: 123, kind: 'frame' };
    f.options.facts[789] = { name: 'Frame copy', type: 'perk' };
    f.options.facts[124] = { name: 'Retained', type: 'perk' };
    const en = f.tooltip.text.en!;
    const first: Tooltip = {
      ...f.tooltip,
      text: { en, de: { ...en, text: 'Deutsch', sourceUpdatedAt: en.updatedAt } },
    };
    const other: Tooltip = { ...f.tooltip, hash: 124, text: { en: { ...en, text: 'Retained' } } };
    f.change(D, { 'tooltips/123.json': first, 'tooltips/124.json': other });
    await f.request(A, [123, 124], {
      123: await publishableHash(first, f.options.aliases),
      124: await publishableHash(other, f.options.aliases),
    });
    await f.pub.run();
    f.assertDone(A);
    return { f, first, other };
  }

  it('cleared: publishes the removal of only the cleared row, and its English brings it back', async () => {
    const { f, first } = await clearedSetup();
    const readLive = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const before = readLive();
    expect(before.perks[789]).toBeDefined();
    expect(englishChanged(f)).toBeUndefined();
    const cleared = clear(first);
    f.change(D, { 'tooltips/123.json': cleared });
    expect(englishChanged(f)).toEqual([123]);
    const marker = await inactiveRemovalHash(123);
    await f.request(B, [123], { 123: await reviewed(f) });
    await f.pub.run();
    f.assertDone(B);
    const after = readLive();
    expect(after).toEqual({
      ...before,
      perks: Object.fromEntries(
        Object.entries(before.perks).filter(([hash]) => hash !== '123' && hash !== '789'),
      ),
    });
    for (const preset of legacyPresets) {
      const original = JSON.parse(new TextDecoder().decode(buildLegacy(before, preset)));
      delete original[123];
      delete original[789];
      expect(JSON.parse(new TextDecoder().decode(buildLegacy(after, preset))), preset).toEqual(
        original,
      );
    }
    expect(data(f, 'tooltips/123.json')).toEqual(cleared);
    expect(data(f, 'live/tooltips/123.json')).toEqual(cleared);
    expect(data(f, 'live/pushed.json')).toMatchObject({ 123: marker });
    expect(data(f, 'config/inactive.json')).toBeUndefined();
    expect(englishChanged(f)).toBeUndefined();

    // A later translation has nothing to publish, whichever way it is asked for.
    const german = {
      ...cleared,
      text: { ...cleared.text, de: { ...cleared.text.de!, text: 'Neu' } },
    };
    f.change(D, { 'tooltips/123.json': german });
    await f.request(C, [123], { 123: await publishableHash(german, f.options.aliases) });
    await f.pub.run();
    expect(result(f, C)).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('no text'),
    });
    expect(readLive()).toEqual(after);

    const back = {
      ...german,
      text: { ...german.text, en: { ...first.text.en!, text: 'Back', updatedAt: at(2) } },
    };
    f.change(D, { 'tooltips/123.json': back });
    expect(englishChanged(f)).toEqual([123]);
    await f.request(E, [123], { 123: await publishableHash(back, f.options.aliases) });
    await f.pub.run();
    f.assertDone(E);
    expect(readLive().perks[123]).toMatchObject({ editor: { en: { main: 'Back' } } });
    expect(readLive().perks[789]).toEqual(before.perks[789]);
    expect(readLive().perks[124]).toEqual(before.perks[124]);
  });

  it.each(['import main from 123', 'association'] as const)(
    'cleared: refuses a retained live reader (%s), then publishes its edit and the removal together',
    async (kind) => {
      const { f, first, other } = await clearedSetup();
      const reader: Tooltip =
        kind === 'association'
          ? { ...other, associated: [{ hash: 123, kind: 'related' as const }] }
          : { ...other, text: { en: { ...other.text.en!, text: kind } } };
      const live = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      f.change(L, {
        'liveDescriptions.json': {
          ...live,
          perks: { ...live.perks, ...exportLegacy([reader], pushTime, f.options.facts) },
        },
      });
      f.change(D, { 'tooltips/123.json': clear(first), 'live/tooltips/124.json': reader });
      const before = f.git.head(L);
      const marker = await reviewed(f);
      await f.request(B, [123], { 123: marker });
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(result(f, B)).toMatchObject({
        status: 'rejected',
        error: expect.stringMatching(/(imports|associates) cleared tooltip 123/),
      });
      // The saved reader still reads it: refused together too.
      f.change(D, { 'tooltips/124.json': reader });
      await f.request(C, [123, 124], { 123: marker, 124: await publishableHash(reader) });
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(result(f, C)).toMatchObject({ status: 'rejected' });
      f.change(D, { 'tooltips/124.json': other });
      await f.request(E, [123, 124], { 123: marker, 124: await publishableHash(other) });
      await f.pub.run();
      f.assertDone(E);
      expect(perks(f)[123]).toBeUndefined();
      expect(perks(f)[124]).toBeDefined();
    },
  );

  it('cleared: a save or a publish that moved on refuses the queued request', async () => {
    const { f, first } = await clearedSetup();
    const marker = await reviewed(f, clear(first));
    const edited = {
      ...first,
      text: { ...first.text, en: { ...first.text.en!, text: 'Edited', updatedAt: at(1) } },
    };
    // Cleared while a publish of its text waits.
    f.change(D, { 'tooltips/123.json': edited });
    await f.request(B, [123], { 123: await publishableHash(edited, f.options.aliases) });
    f.change(D, { 'tooltips/123.json': clear(first) });
    const live = f.git.head(L);
    await f.pub.run();
    expect(result(f, B)).toMatchObject({ status: 'stale' });
    // Typed back while its removal waits.
    await f.request(C, [123], { 123: marker });
    f.change(D, { 'tooltips/123.json': first });
    await f.pub.run();
    expect(result(f, C)).toMatchObject({ status: 'stale' });
    expect(f.git.head(L)).toBe(live);
    // Two people publish the same removal.
    f.change(D, { 'tooltips/123.json': clear(first) });
    await f.request(E, [123], { 123: marker });
    const F = A.slice(0, -1) + '5';
    await f.request(F, [123], { 123: marker });
    await f.pub.run();
    f.assertDone(E);
    expect(result(f, F)).toMatchObject({ status: 'stale' });
    expect(perks(f)[123]).toBeUndefined();
  });

  it('cleared: publishes only the saved text and the published version that were reviewed', async () => {
    const { f, first } = await clearedSetup();
    const live = f.git.head(L);
    const refused = async (id: string, expected: string) => {
      await f.request(id, [123], { 123: expected });
      await f.pub.run();
      expect(result(f, id)).toMatchObject({ status: 'stale' });
      expect(f.git.head(L)).toBe(live);
    };
    f.change(D, { 'tooltips/123.json': clear(first) });
    // The removal marker alone names no review.
    await refused(B, await inactiveRemovalHash(123));
    // Another version was published since.
    const before = await reviewed(f);
    const refreshed: Tooltip = {
      ...first,
      text: { ...first.text, de: { ...first.text.de!, text: 'Neue Übersetzung' } },
    };
    const markers = data<Record<string, string>>(f, 'live/pushed.json')!;
    f.change(D, {
      'live/pushed.json': { ...markers, 123: await publishableHash(refreshed, f.options.aliases) },
      'live/tooltips/123.json': refreshed,
    });
    await refused(C, before);
    // Typed back and cleared again by someone else.
    const reviewedClear = await reviewed(f);
    const again = clear(first);
    again.text.en = { ...again.text.en!, updatedAt: at(3) };
    f.change(D, { 'tooltips/123.json': again });
    await refused(E, reviewedClear);
  });

  it('cleared: a refill of the published text in the same part does not keep the row', async () => {
    const { f, first } = await clearedSetup();
    const parent = f.git.head(L)!;
    const sourceCommit = f.change(D, { 'tooltips/123.json': clear(first) });
    const { perks: merged } = JSON.parse(
      f.pub.merge(parent, {
        opId: B,
        liveParent: parent,
        sourceCommit,
        now: pushTime,
        entries: [
          {
            hash: 123,
            digest: await inactiveRemovalHash(123),
            tooltipBlob: f.git.tree(sourceCommit)['tooltips/123.json'],
          },
        ],
        exported: { 123: perks(f)[123] },
        changed: [123],
        requester: { id: 2, login: 'bob' },
        inPlace: { globals: [], refills: [123] },
      } as unknown as Parameters<Publisher['merge']>[1]).bytes,
    ) as { perks: Record<string, unknown> };
    expect(merged[123]).toBeUndefined();
    expect(merged[789]).toBeUndefined();
  });

  it('cleared: a frozen candidate is refused when the text comes back before landing', async () => {
    const { f, first } = await clearedSetup();
    f.change(D, { 'tooltips/123.json': clear(first) });
    await f.request(B, [123], { 123: await reviewed(f) });
    const cas = f.git.cas.bind(f.git);
    let changed = false;
    const spy = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
      cas(ref, old, next);
      if (ref === paths(B).candidate && !changed) {
        changed = true;
        f.change(D, { 'tooltips/123.json': first });
      }
    });
    try {
      await f.pub.run();
    } finally {
      spy.mockRestore();
    }
    expect(changed).toBe(true);
    expect(result(f, B)).toMatchObject({ status: 'rejected', code: 'selected-rows-changed' });
    expect(perks(f)[123]).toBeDefined();
  });

  it('cleared: an entry published without English, or never published, is never a removal', async () => {
    const { f, first } = await clearedSetup();
    const empty: Tooltip = { ...clear(first), text: { en: clear(first).text.en! } };
    const marker = await inactiveRemovalHash(123);
    f.change(D, {
      'tooltips/123.json': { ...empty, associated: [{ hash: 124, kind: 'related' as const }] },
      'live/tooltips/123.json': empty,
      'live/pushed.json': { 123: await publishableHash(empty) },
    });
    const live = f.git.head(L);
    expect(englishChanged(f)).toBeUndefined();
    await f.request(B, [123], { 123: marker });
    await f.pub.run();
    expect(result(f, B)).toMatchObject({ status: 'stale' });
    f.change(D, { 'tooltips/123.json': empty, 'live/pushed.json': {} });
    await f.request(C, [123], { 123: marker });
    await f.pub.run();
    expect(result(f, C)).toMatchObject({ status: 'stale' });
    expect(f.git.head(L)).toBe(live);
    // A malformed published version does not stop the bundle.
    f.change(D, {
      'live/tooltips/123.json': { hash: 123 },
      'live/pushed.json': { 123: await publishableHash(first) },
    });
    expect(englishChanged(f)).toBeUndefined();
    const malformed = f.git.tree(f.git.head(D)!);
    malformed['live/tooltips/123.json'] = f.git.writeBlob('{');
    f.git.cas(D, f.git.head(D), f.git.commit(f.git.head(D), malformed, 'Unreadable snapshot'));
    expect(englishChanged(f)).toBeUndefined();
    f.change(D, { 'live/tooltips/123.json': empty });
    // Its first English lists as gained, so a later clear in the same tab is not a removal.
    f.change(D, {
      'tooltips/123.json': first,
      'live/pushed.json': { 123: await publishableHash(empty) },
    });
    expect(englishChanged(f)).toEqual([123]);
  });

  it('cleared: an Inactive move of the same tooltip decides first', async () => {
    const { f, first } = await clearedSetup();
    f.change(D, {
      'tooltips/123.json': clear(first),
      'config/inactive.json': { 123: { by: 1, at: at(1) } },
    });
    await f.request(B, [123], { 123: await inactiveRemovalHash(123) });
    await f.pub.run();
    f.assertDone(B);
    expect(perks(f)[123]).toBeUndefined();
    // Moved back out without English: nothing to publish.
    const moves = { 123: { by: 1, at: at(2), inactive: false as const } };
    f.change(D, { 'config/inactive.json': moves });
    await f.request(C, [123], {
      123: await inactivePublishableHash(clear(first), f.options.aliases, moves),
    });
    await f.pub.run();
    expect(result(f, C)).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('no text'),
    });
  });

  async function aliasSetup() {
    const f = await setup();
    const items = Object.fromEntries(
      [123, 124].map((hash) => [
        hash,
        {
          hash,
          name: 'Thing',
          categoryId: 'weapon-trait',
          inGameDescription: 'In game',
          plugCategoryHash: 20,
          isEnhanced: false,
          exotic: false,
        },
      ]),
    );
    f.options.aliasFacts = { generatorSha: f.options.generatorSha, items };
    f.options.facts = Object.fromEntries(
      [123, 124].map((hash) => [hash, { name: 'Thing', type: 'Weapon Trait' }]),
    );
    const groups = (canonical = 123): AliasGroups => ({
      version: 1,
      rejected: {},
      groups: {
        [canonical]: {
          members: [123, 124],
          kind: 'S',
          basis: { name: 'Thing', categoryId: 'weapon-trait' },
          by: { id: '1', login: 'alice' },
          at: '2026-11-15T00:00:00Z',
        },
      },
    });
    const config = groups();
    f.change(D, { 'config/alias-groups.json': config });
    const live = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!.perks;
    const aliases = () => f.pub.aliasesAt(f.git.tree(f.git.head(D)!));
    const log = (id: string) =>
      f.pub.read<{ result: { status: string; error?: string } }>(
        f.git.tree(f.git.head(D)!),
        paths(id).log,
      )!.result;
    return { ...f, groups, config, live, aliases, log };
  }

  it('the bundle lists alias-group members for Feedback under their group, once categories are pinned', async () => {
    const f = await aliasSetup();
    const ref = 'refs/heads/editor-data-bundle';
    const files = () => {
      const tree = f.git.tree(f.git.head(ref)!);
      return ['report-items.json', 'report-items.worker.json'].map((p) =>
        tree[p] ? f.git.blob(tree[p]) : undefined,
      );
    };
    // Without pinned categories the previous lists (none here) carry forward.
    f.pub.bundle();
    expect(files()).toEqual([undefined, undefined]);
    // Pinned generator items carry their icons, like the real alias facts.
    const { items } = f.options.aliasFacts!;
    const icon = (hash: number, path: string) => ({ ...items[hash]!, icon: path });
    f.options.aliasFacts = {
      generatorSha: f.options.generatorSha,
      items: { 123: icon(123, '/a.png'), 124: icon(124, '/b.png') },
      categories: [{ id: 'weapon-trait', legacyType: 'Weapon Trait' }],
    };
    const head = f.change(D, { 'notes.json': { changed: true } });
    f.pub.bundle();
    const [picker, worker] = files().map((text) => JSON.parse(text!));
    const envelope = { v: 1, sourceCommit: head, generatorCommit: f.options.generatorSha };
    // 124 has no tooltip of its own: it shows its group's text, so it is listed under 123.
    const entry = { owner: 123, langs: ['en'], variant: 'base' };
    expect(worker).toEqual({ ...envelope, items: { 123: entry, 124: entry } });
    expect(picker.items[124]).toEqual({
      owner: 123,
      langs: ['en'],
      variant: 'base',
      name: 'Thing',
      icon: '/b.png',
      category: 'weapon-trait',
      type: 'Weapon Trait',
    });
    expect(files()[0]).toBe(JSON.stringify(picker) + '\n');
    // A build that fails (here an item without its icon) keeps the previous lists, while the
    // bundle for the new head still lands.
    const built = files();
    f.options.aliasFacts!.items = { ...f.options.aliasFacts!.items, 124: items[124]! };
    const next = f.change(D, { 'notes.json': { changed: 2 } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    f.pub.bundle();
    expect(warn).toHaveBeenCalledWith('::warning::Feedback item lists not rebuilt');
    warn.mockRestore();
    expect(files()).toEqual(built);
    expect(
      f.pub.read<{ sourceCommit: string }>(f.git.tree(f.git.head(ref)!), 'bundle.json')!
        .sourceCommit,
    ).toBe(next);
    // A list whose perks lost their names dissolves no group here either: usages and lists stay.
    const bundled = f.git.head(ref)!;
    const usages = f.git.writeBlob('{"kept":true}\n');
    const kept = { ...f.git.tree(bundled), 'global-usages.json': usages };
    f.git.cas(ref, bundled, f.git.commit(bundled, kept, 'Earlier usages'));
    f.options.aliasFacts!.items = { 123: icon(123, '/a.png'), 124: icon(124, '/c.png') };
    for (const item of Object.values(f.options.aliasFacts!.items)) item!.name = '';
    f.change(D, { 'notes.json': { changed: 3 } });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    f.pub.bundle();
    expect(warned).toHaveBeenCalledWith(
      '::warning::Global usages and Feedback item lists not rebuilt',
    );
    warned.mockRestore();
    expect(files()).toEqual(built);
    expect(f.git.tree(f.git.head(ref)!)['global-usages.json']).toBe(usages);
  });

  it('alias groups: reject stale review, publish members, recanonicalize, and restore ungrouped text', async () => {
    const f = await aliasSetup();
    await f.request(A);
    await f.pub.run();
    expect(f.log(A).status).toBe('stale');
    await f.request(B, [124], { 124: await publishableHash(f.tooltip, f.aliases()) });
    await f.pub.run();
    f.assertDone(B);
    expect(f.live()[124]).toMatchObject({ aliasOf: 123, aliasKind: 'name' });
    const replacement = { ...f.tooltip, hash: 124 };
    f.change(D, { 'config/alias-groups.json': f.groups(124), 'tooltips/124.json': replacement });
    const C = A.slice(0, -1) + '3';
    await f.request(C, [123], { 123: await publishableHash(replacement, f.aliases()) });
    await f.pub.run();
    f.assertDone(C);
    expect(f.live()[123]).toMatchObject({ aliasOf: 124, aliasKind: 'name' });
    expect(f.live()[124]).not.toHaveProperty('aliasOf');
    f.change(D, {
      'config/alias-groups.json': { version: 1, groups: {}, rejected: {} },
      'tooltips/123.json': f.tooltip,
    });
    const E = A.slice(0, -1) + '4';
    await f.request(E, [124], { 124: await publishableHash(replacement, {}) });
    await f.pub.run();
    f.assertDone(E);
    expect(f.live()).not.toHaveProperty('123');
    const F = A.slice(0, -1) + '5';
    await f.request(F, [123], { 123: await publishableHash(f.tooltip, {}) });
    await f.pub.run();
    f.assertDone(F);
    expect(f.live()[123]).not.toHaveProperty('aliasOf');
    expect(f.live()[124]).not.toHaveProperty('aliasOf');
  });

  it('alias groups: a removed member stays live through other publishes until its own', async () => {
    const f = await aliasSetup();
    f.options.aliases = { 700: { to: 124, kind: 'sandbox' } };
    await f.request(A, [123], { 123: await publishableHash(f.tooltip, f.aliases()) });
    await f.pub.run();
    f.assertDone(A);
    expect(f.live()).toMatchObject({ 124: { aliasOf: 123 }, 700: { aliasOf: 123 } });
    const copy = { ...f.tooltip, hash: 124 };
    f.change(D, {
      'config/alias-groups.json': {
        version: 1,
        groups: {},
        rejected: {},
        removed: {
          124: { canonical: 123, by: { id: '1', login: 'alice' }, at: '2026-11-23T00:00:00Z' },
        },
      },
      'tooltips/124.json': copy,
    });
    const before = { 124: f.live()[124], 700: f.live()[700] };
    await f.request(B, [123], { 123: await publishableHash(f.tooltip, f.aliases()) });
    await f.pub.run();
    f.assertDone(B);
    expect({ 124: f.live()[124], 700: f.live()[700] }).toEqual(before);
    const C = A.slice(0, -1) + '3';
    await f.request(C, [124], { 124: await publishableHash(copy, f.aliases()) });
    await f.pub.run();
    f.assertDone(C);
    expect(f.live()[124]).not.toHaveProperty('aliasOf');
    expect(f.live()[700]).toMatchObject({ aliasOf: 124, aliasKind: 'sandbox' });
  });

  /** Group 123 (124, 125), group 130 (131), enhanced group 140 (141) on 123 and 124, and 200. */
  async function driftSetup() {
    const f = await aliasSetup();
    const trait = f.options.aliasFacts!.items[123]!;
    const items: Record<string, typeof trait> = {};
    const groups: AliasGroups['groups'] = {};
    const group = (name: string, members: number[], extra: Partial<typeof trait> = {}) => {
      for (const hash of members) {
        items[hash] = { ...trait, hash, name, ...extra };
        f.options.facts[hash] = { name, type: 'Weapon Trait' };
      }
      groups[members[0]!] = {
        ...f.config.groups[123]!,
        members,
        basis: { name, categoryId: items[members[0]!]!.categoryId },
      };
    };
    group('Thing', [123, 124, 125]);
    group('Second', [130, 131]);
    group('Better', [140, 141], { categoryId: 'weapon-trait-enhanced', isEnhanced: true });
    items[140]!.baseHash = 123;
    items[141]!.baseHash = 124;
    // Enough unchanged groups for two missing perks to be drift, not a short item list.
    for (let hash = 1000; hash < 1040; hash += 2) group(`Filler ${hash}`, [hash, hash + 1]);
    items[200] = { ...trait, hash: 200, name: 'Alone' };
    f.options.facts[200] = { name: 'Alone', type: 'Weapon Trait' };
    f.options.aliasFacts!.items = items;
    const doc = (hash: number, text = `Text ${hash}`): Tooltip => ({
      ...f.tooltip,
      hash,
      text: { en: { ...f.tooltip.text.en!, text } },
    });
    f.change(D, {
      'config/alias-groups.json': { version: 1, groups, rejected: {} },
      ...Object.fromEntries(
        [123, 130, 140, 200].map((hash) => [`tooltips/${hash}.json`, doc(hash)]),
      ),
    });
    const lose = (...hashes: number[]) => {
      for (const hash of hashes) {
        delete items[hash];
        delete f.options.facts[hash];
      }
    };
    const rename = (hash: number) => {
      items[hash] = { ...items[hash]!, name: 'Renamed' };
      f.options.facts[hash] = { ...f.options.facts[hash]!, name: 'Renamed' };
    };
    /** Save (when given) and publish whole, as Review does. */
    const publish = async (id: string, ...docs: Tooltip[]) => {
      f.change(D, Object.fromEntries(docs.map((d) => [`tooltips/${d.hash}.json`, d])));
      const expected = Object.fromEntries(
        await Promise.all(
          docs.map(async (d) => [d.hash, await publishableHash(d, f.aliases())] as const),
        ),
      );
      await f.request(
        id,
        docs.map(({ hash }) => hash),
        expected,
        { selection: 'whole' },
      );
      await f.pub.run();
      return f.log(id) as ReturnType<typeof f.log> & { held?: { hash: number; reason: string }[] };
    };
    /** Every output row of these hashes, from the seven legacy files and clarityV2. */
    const outputs = (hashes: number[]) => {
      const input = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      return legacyPresets.map((preset) => {
        const file = JSON.parse(new TextDecoder().decode(buildLegacy(input, preset)));
        return JSON.stringify(hashes.map((hash) => file[hash]));
      });
    };
    expect((await publish(A, doc(123), doc(130), doc(140))).status).toBe('done');
    expect(f.live()).toMatchObject({
      124: { aliasOf: 123 },
      125: { aliasOf: 123 },
      131: { aliasOf: 130 },
      141: { aliasOf: 140 },
    });
    /** What removeMember writes: the member is out of the group with its own saved text. */
    const remove = (...copies: Tooltip[]) => {
      const tree = f.git.tree(f.git.head(D)!);
      const config = f.pub.read<AliasGroups>(tree, 'config/alias-groups.json')!;
      const { by, at } = f.config.groups[123]!;
      for (const { hash } of copies) {
        const [main, left] = Object.entries(config.groups).find(([, g]) =>
          g.members.includes(hash),
        )!;
        left.members = left.members.filter((member) => member !== hash);
        if (left.members.length < 2) delete config.groups[main];
        config.removed = { ...config.removed, [hash]: { canonical: Number(main), by, at } };
      }
      f.change(D, {
        'config/alias-groups.json': config,
        ...Object.fromEntries(copies.map((copy) => [`tooltips/${copy.hash}.json`, copy])),
      });
    };
    const bundle = () => {
      f.pub.bundle();
      return f.pub.read<{ pushed: Record<string, string> }>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
    };
    return { ...f, items, lose, rename, doc, publish, outputs, remove, bundle };
  }
  type Drifted = Awaited<ReturnType<typeof driftSetup>>;

  it.each<[string, (f: Drifted) => void, number[]]>([
    ['a member is missing', (f) => f.lose(124), [141]],
    ['a member is renamed', (f) => f.rename(124), [141]],
    ['a main entry is missing', (f) => f.lose(130), []],
    ['a main entry is renamed', (f) => f.rename(130), []],
    ['two groups changed', (f) => (f.lose(131), f.rename(125)), []],
  ])('alias groups: %s and an unrelated tooltip still publishes', async (_name, drift, also) => {
    const f = await driftSetup();
    const before = f.live();
    const rows = [123, 124, 125, 130, 131, 140, 141];
    const published = f.outputs(rows);
    drift(f);
    // An enhanced member leaves with its base.
    for (const hash of also) expect(f.aliases()).not.toHaveProperty(String(hash));
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    f.assertDone(B);
    expect(f.live()[200]).toMatchObject({ editor: { en: { main: 'Text 200' } } });
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    expect(f.outputs(rows)).toEqual(published);
  });

  it('alias groups: a changed member keeps following its main entry until it publishes its own', async () => {
    const f = await driftSetup();
    const before = f.live();
    f.rename(124);
    expect((await f.publish(B, f.doc(123, 'New text'))).status).toBe('done');
    expect(f.live()[124]).toEqual(before[124]);
    expect(f.live()[123]).toMatchObject({ editor: { en: { main: 'New text' } } });
    // Its marker no longer names the member, and its translations stay publishable.
    const live = f.git.head(L)!;
    const tree = f.git.tree(f.git.head(D)!);
    const input = f.pub.read<LegacyInput>(f.git.tree(live), 'liveDescriptions.json')!;
    expect(translationRoots(f.pub, tree, live, input).roots).toHaveProperty('123');
    expect((await f.publish(C, f.doc(124, 'Own text'))).status).toBe('done');
    expect(f.live()[124]).toMatchObject({ name: 'Renamed', editor: { en: { main: 'Own text' } } });
  });

  it('alias groups: holds only a changed main entry while its former members show its text', async () => {
    const f = await driftSetup();
    const before = f.live();
    f.rename(123);
    const { status, held } = await f.publish(B, f.doc(123, 'Another perk'), f.doc(200));
    expect(status).toBe('done');
    expect(held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(held![0]!.reason).toBe(
      'Apps still show the published text of Renamed (123) for Thing (124), Thing (125), which no longer belong with it. Take those perks out of the group, then publish them before or together with the changed text.',
    );
    expect(f.live()[200]).toBeDefined();
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    // A request without held rows is refused with the same reason.
    const changed = f.doc(123, 'Another perk');
    await f.request(C, [123], { 123: await publishableHash(changed, f.aliases()) });
    await f.pub.run();
    expect(f.log(C)).toMatchObject({ status: 'rejected', error: held![0]!.reason });
    // Giving every former member its own text in the same publish clears it.
    const all = await f.publish(E, changed, f.doc(124), f.doc(125));
    expect(all).toMatchObject({ status: 'done' });
    expect(all.held ?? []).toEqual([]);
    expect(f.live()[123]).toMatchObject({ editor: { en: { main: 'Another perk' } } });
  });

  it('alias groups: a main entry is held only for a change apps would show', async () => {
    const f = await driftSetup();
    f.rename(123);
    const published = f.doc(123);
    const same: Tooltip = {
      ...published,
      bungieSnapshot: { description: 'New', snapshotAt: '2026-12-01T00:00:00Z' },
      text: { en: { ...published.text.en!, updatedAt: '2026-12-01T00:00:00Z' } },
    };
    const unchanged = await f.publish(C, same);
    expect(unchanged.status).toMatch(/done|unchanged/);
    expect(unchanged.held ?? []).toEqual([]);
    // Another spelling of the same markup exports the same bytes.
    const live = { read: () => f.doc(123, '<solar/>Scorch') as never };
    expect(changesPublished(live, {}, f.doc(123, '<solar Scorch />'), {})).toBe(false);
    expect(changesPublished(live, {}, f.doc(123, '<solar Ignition />'), {})).toBe(true);
    // Taking it offline would drop its text from the former members too.
    const moves = { 123: { by: 1, at: '2026-12-02T00:00:00Z' } };
    f.change(D, { 'config/inactive.json': moves });
    await f.request(E, [123], { 123: await inactiveRemovalHash(123) }, { selection: 'whole' });
    await f.pub.run();
    expect(f.log(E)).toMatchObject({ held: [{ hash: 123, code: 'refused' }] });
    expect(f.live()[124]).toMatchObject({ aliasOf: 123 });
  });

  it('alias groups: the hold outlives taking the members out, until their own text is published', async () => {
    const f = await driftSetup();
    f.rename(123);
    const changed = f.doc(123, 'Another perk');
    f.remove(f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    const before = f.live();
    const alone = await f.publish(B, changed, f.doc(200));
    expect(alone.held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(alone.held![0]!.reason).toBe(
      'Apps still show the published text of Renamed (123) for Thing (124), Thing (125), which no longer belong with it. Publish those perks before or together with the changed text.',
    );
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    const shown = f.outputs([124, 125]);
    const together = await f.publish(C, changed, f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    expect(together.status).toBe('done');
    expect(together.held ?? []).toEqual([]);
    expect(f.live()[123]).toMatchObject({ editor: { en: { main: 'Another perk' } } });
    for (const hash of [124, 125])
      expect(f.live()[hash]).toMatchObject({ editor: { en: { main: 'Text 123' } } });
    // clarityV2 wrote pointers before, so compare the seven files that repeat the text.
    const text = (rows: string[]) => rows.map((row) => row.match(/Text 123/g)?.length);
    expect(text(f.outputs([124, 125])).slice(0, 7)).toEqual(text(shown).slice(0, 7));
  });

  it('alias groups: taking out a perk that still fits holds nothing', async () => {
    const f = await driftSetup();
    // The enhanced pair leaves first, as removeMember requires.
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, 'Text 123'));
    const result = await f.publish(B, f.doc(123, 'New text'), f.doc(140, 'New enhanced'));
    expect(result.status).toBe('done');
    expect(result.held ?? []).toEqual([]);
    expect(f.live()).toMatchObject({ 124: { aliasOf: 123 }, 141: { aliasOf: 140 } });
    // Once such a perk changes itself, the other entry's new text is no longer right for it.
    f.rename(124);
    const held = (await f.publish(C, f.doc(123, 'Newer text'))).held;
    expect(held).toMatchObject([{ hash: 123, code: 'refused' }]);
  });

  it.each([false, true])(
    "alias groups: a member's own published text survives leaving the group (change reverted first: %s)",
    async (reverted) => {
      const f = await driftSetup();
      const { items } = f.options.aliasFacts!;
      const fact = f.options.facts[124]!;
      const item = items[124]!;
      f.rename(124);
      const own = f.doc(124, 'Own text');
      expect((await f.publish(B, own)).status).toBe('done');
      const row = f.live()[124];
      const revert = () => {
        f.options.facts[124] = fact;
        Object.assign(items, { 124: item });
      };
      if (reverted) {
        revert();
        expect((await f.publish(C, f.doc(200))).status).toBe('done');
        // Only a publish of its main entry ends its own text, and Review lists that entry.
        expect(f.live()[124]).toEqual(row);
        expect(f.bundle().pushed).toHaveProperty('124');
      }
      f.remove(own);
      if (!reverted) {
        revert();
        expect((await f.publish(C, f.doc(200))).status).toBe('done');
        expect(f.live()[124]).toEqual(row);
        return;
      }
      expect((await f.publish(E, own)).status).toMatch(/done|unchanged/);
      expect(f.live()[124]).toMatchObject({ editor: { en: { main: 'Own text' } } });
      expect(f.bundle().pushed).toHaveProperty('124');
    },
  );

  const G = A.slice(0, -1) + '5';
  const H = A.slice(0, -1) + '6';
  /**
   * The drift fixture with 80 more saved tooltips, so one to four missing perks are no outage, and
   * without the enhanced items' base pointers: Archive never lists a perk another item names.
   */
  async function removedSetup() {
    const f = await driftSetup();
    for (const hash of [140, 141]) delete f.items[hash]!.baseHash;
    const fill = Array.from({ length: 80 }, (_, index) => 2000 + index);
    for (const hash of fill) {
      f.items[hash] = { ...f.items[200]!, hash, name: `Filler ${hash}` };
      f.options.facts[hash] = { name: `Filler ${hash}`, type: 'Weapon Trait' };
    }
    f.change(D, Object.fromEntries(fill.map((hash) => [`tooltips/${hash}.json`, f.doc(hash)])));
    /** Archive's Confirm, saved. */
    const confirm = (doc: Tooltip): Tooltip => {
      const next: Tooltip = {
        ...doc,
        archive: {
          removedAt: at(1),
          lastSeen: { name: 'Last name', categoryId: 'weapon-trait', manifestVersion: 'v1' },
        },
      };
      f.change(D, { [`tooltips/${doc.hash}.json`]: next });
      return next;
    };
    /** Publishes these confirmed removals whole, with other saved rows, as Review does. */
    const removal = async (id: string, gone: Tooltip[], ...docs: Tooltip[]) => {
      f.change(D, Object.fromEntries(docs.map((doc) => [`tooltips/${doc.hash}.json`, doc])));
      const expected = Object.fromEntries([
        ...(await Promise.all(
          docs.map(async (doc) => [doc.hash, await publishableHash(doc, f.aliases())] as const),
        )),
        ...(await Promise.all(
          gone.map(async (doc) => [doc.hash, await archivedReviewHash(doc)] as const),
        )),
      ]);
      await f.request(id, Object.keys(expected).map(Number), expected, { selection: 'whole' });
      await f.pub.run();
      return f.log(id) as ReturnType<typeof f.log> & { held?: { hash: number; reason: string }[] };
    };
    const without = (rows: object, ...hashes: number[]) =>
      JSON.stringify({ ...rows, ...Object.fromEntries(hashes.map((hash) => [hash, undefined])) });
    const gone = () => (f.bundle() as { removedPerks?: number[] }).removedPerks;
    return { ...f, confirm, removal, without, gone };
  }

  it('removed: a perk gone from the game keeps its row in every file until that is published', async () => {
    const f = await removedSetup();
    f.options.aliases = { 700: { to: 200, kind: 'sandbox' }, 701: { to: 124, kind: 'sandbox' } };
    expect((await f.publish(B, f.doc(200), f.doc(123), f.doc(2002))).status).toBe('done');
    expect(f.gone()).toBeUndefined();
    const before = f.live();
    expect(before).toMatchObject({ 700: { aliasOf: 200 }, 701: { aliasOf: 123 } });
    const rows = [200, 700, 701, 123, 124, 125, 130, 131, 140, 141];
    const published = f.outputs(rows);
    // The next publisher install: an own row, a group member, and a main entry left the game.
    f.lose(200, 124, 130);
    f.options.aliases = {};
    const unchanged = () => {
      expect(f.without(f.live(), 2000, 2001, 2002)).toBe(f.without(before, 2000, 2001, 2002));
      expect(f.outputs(rows)).toEqual(published);
    };
    expect((await f.publish(C, f.doc(2000))).status).toBe('done');
    unchanged();
    expect(f.gone()).toEqual([130, 200]);
    // Taking the member out of its group, with the copy removeMember writes.
    f.remove(f.doc(124, 'Text 123'));
    expect((await f.publish(E, f.doc(2001))).status).toBe('done');
    unchanged();
    expect(f.gone()).toEqual([124, 130, 200]);
    // Its text does not follow a later edit of the main entry either.
    const held = (await f.publish(G, f.doc(123, 'New text'), f.doc(2002, 'Again'))).held;
    expect(held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(held![0]!.reason).toContain(
      'Thing (124) is no longer in the game: confirm it in Archive and publish its removal before or together with the changed text.',
    );
    unchanged();
    // Saving the confirmation alone takes nothing out.
    f.confirm(f.doc(200));
    expect((await f.publish(H, f.doc(2000, 'Again'))).status).toBe('done');
    unchanged();
  });

  it('removed: publishing a confirmed removal takes out its row and pointers, and Restore brings them back', async () => {
    const f = await removedSetup();
    const generated: Aliases = { 700: { to: 200, kind: 'sandbox' } };
    f.options.aliases = generated;
    expect((await f.publish(B, f.doc(200), f.doc(2000))).status).toBe('done');
    const before = f.live();
    const saved = { item: f.items[200]!, fact: f.options.facts[200]! };
    f.lose(200);
    f.options.aliases = {};
    const archived = f.confirm(f.doc(200));
    expect(f.gone()).toEqual([200]);
    expect(await f.removal(C, [archived])).toMatchObject({ status: 'done' });
    f.assertDone(C);
    expect(Object.keys(before)).toEqual(expect.arrayContaining(['200', '700']));
    expect(JSON.stringify(f.live())).toBe(f.without(before, 200, 700));
    expect(f.outputs([200, 700])).toEqual(legacyPresets.map(() => '[null,null]'));
    expect(data(f, 'tooltips/200.json')).toEqual(archived);
    expect(data(f, 'live/pushed.json')).toMatchObject({ 200: await inactiveRemovalHash(200) });
    expect(data(f, 'config/inactive.json')).toBeUndefined();
    expect(f.gone()).toBeUndefined();
    // Back in the game: nothing returns until it is restored and published.
    f.items[200] = saved.item;
    f.options.facts[200] = saved.fact;
    f.options.aliases = generated;
    expect((await f.publish(E, f.doc(2000, 'Again'))).status).toBe('done');
    expect(f.live()).not.toHaveProperty('200');
    expect(f.live()).not.toHaveProperty('700');
    expect((await f.publish(G, f.doc(200))).status).toBe('done');
    const row = { ...(before[200] as LegacyEntry) };
    expect(f.live()[200]).toEqual({ ...row, lastUpload: expect.any(Number) });
    expect(f.live()[700]).toEqual(before[700]);
  });

  it('removed: a group member leaves alone, with its own sandbox pointer', async () => {
    const f = await removedSetup();
    f.options.aliases = { 701: { to: 124, kind: 'sandbox' }, 702: { to: 125, kind: 'sandbox' } };
    f.items[125]!.sandboxPerkHashes = [702];
    expect((await f.publish(B, f.doc(123), f.doc(200))).status).toBe('done');
    const before = f.live();
    expect(before).toMatchObject({ 701: { aliasOf: 123 }, 702: { aliasOf: 123 } });
    f.lose(124);
    f.options.aliases = { 702: { to: 125, kind: 'sandbox' } };
    f.remove(f.doc(124, 'Text 123'));
    const archived = f.confirm(f.doc(124, 'Text 123'));
    expect(await f.removal(C, [archived])).toMatchObject({ status: 'done' });
    expect(JSON.stringify(f.live())).toBe(f.without(before, 124, 701));
    expect((await f.publish(E, f.doc(200, 'Again'))).status).toBe('done');
    expect(f.live()).not.toHaveProperty('124');
    expect(f.live()).toMatchObject({ 125: { aliasOf: 123 }, 702: { aliasOf: 123 } });
  });

  it('removed: a main entry waits for every other perk that shows its text', async () => {
    const f = await removedSetup();
    f.options.aliases = { 800: { to: 200, kind: 'frame' } };
    f.options.facts[800] = { name: 'Frame copy', type: 'Weapon Frame' };
    f.items[800] = { ...f.items[200]!, hash: 800, name: 'Frame copy' };
    expect((await f.publish(B, f.doc(200), f.doc(2000))).status).toBe('done');
    const before = f.live();
    expect(before).toMatchObject({ 800: { aliasOf: 200 }, 131: { aliasOf: 130 } });
    f.lose(123, 125, 200);
    f.options.aliases = {};
    const [main, alone] = [f.confirm(f.doc(123)), f.confirm(f.doc(200))];
    const { status, held } = await f.removal(C, [main, alone], f.doc(2000, 'Again'));
    expect(status).toBe('done');
    expect(held).toMatchObject([
      { hash: 123, code: 'refused' },
      { hash: 200, code: 'refused' },
    ]);
    expect(held!.map(({ reason }) => reason)).toEqual([
      'Apps still show the published text of Thing (123) for Thing (124), Thing (125), which no longer belong with it. Take Thing (124) out of the group, then publish it before or together with this removal. Thing (125) is no longer in the game: take it out of the group, confirm it in Archive, and publish its removal before or together with this removal.',
      'Apps still show the published text of Alone (200) for Frame copy (800), which no longer belongs with it. Write a text for that perk and publish it, or move it to Inactive and publish its removal, before or together with this removal.',
    ]);
    expect(f.without(f.live(), 2000)).toBe(f.without(before, 2000));
    // An ordinary request gives the same reason.
    await f.request(E, [200], { 200: await archivedReviewHash(alone) });
    await f.pub.run();
    expect(f.log(E)).toMatchObject({ status: 'rejected', error: held![1]!.reason });
    // Their own text, or their own removal, in the same publish clears it.
    f.remove(f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    const member = f.confirm(f.doc(125, 'Text 123'));
    const all = await f.removal(
      G,
      [main, member, alone],
      f.doc(124, 'Text 123'),
      f.doc(800, 'Text 200'),
    );
    expect(all).toMatchObject({ status: 'done' });
    expect(all.held ?? []).toEqual([]);
    for (const hash of [123, 125, 200]) expect(f.live()).not.toHaveProperty(String(hash));
    expect(f.live()).toMatchObject({
      124: { editor: { en: { main: 'Text 123' } } },
      800: { editor: { en: { main: 'Text 200' } } },
    });
    expect(f.without(f.live(), 123, 124, 125, 200, 800, 2000)).toBe(
      f.without(before, 123, 124, 125, 200, 800, 2000),
    );
  });

  it('removed: a perk without a text lets go of its entry through Inactive', async () => {
    const f = await removedSetup();
    f.options.aliases = { 800: { to: 200, kind: 'frame' } };
    f.options.facts[800] = { name: 'Frame copy', type: 'Weapon Frame' };
    f.items[800] = { ...f.items[200]!, hash: 800, name: 'Frame copy' };
    expect((await f.publish(B, f.doc(200), f.doc(2000))).status).toBe('done');
    const before = f.live();
    f.lose(200);
    f.options.aliases = {};
    const alone = f.confirm(f.doc(200));
    const reason = async (id: string) =>
      (await f.removal(id, [alone], f.doc(2000, id))).held![0]!.reason;
    expect(await reason(C)).toContain(
      'Write a text for that perk and publish it, or move it to Inactive and publish its removal,',
    );
    // With a saved text, publishing it is all there is to do.
    f.change(D, { 'tooltips/800.json': f.doc(800) });
    expect(await reason(E)).toContain('Publish that perk before or together with this removal.');
    // The other way out, as the message says.
    const tree = f.git.tree(f.git.head(D)!);
    delete tree['tooltips/800.json'];
    f.git.cas(D, f.git.head(D)!, f.git.commit(f.git.head(D)!, tree, 'No text'));
    f.change(D, { 'config/inactive.json': { 800: { by: 1, at: '2026-12-02T00:00:00Z' } } });
    const expected = {
      200: await archivedReviewHash(alone),
      800: await inactiveRemovalHash(800),
    };
    await f.request(G, [200, 800], expected, { selection: 'whole' });
    await f.pub.run();
    expect(f.log(G)).toMatchObject({ status: 'done' });
    expect((f.log(G) as { held?: unknown[] }).held ?? []).toEqual([]);
    expect(f.without(f.live(), 2000)).toBe(f.without(before, 200, 800, 2000));
  });

  it('removed: a pointer the item list moves to another entry waits for that text', async () => {
    const f = await removedSetup();
    f.options.aliases = { 800: { to: 200, kind: 'frame' } };
    f.options.facts[800] = { name: 'Frame copy', type: 'Weapon Frame' };
    f.items[800] = { ...f.items[200]!, hash: 800, name: 'Frame copy' };
    expect((await f.publish(B, f.doc(200), f.doc(2000))).status).toBe('done');
    const before = f.live();
    f.lose(200);
    f.options.aliases = { 800: { to: 2001, kind: 'frame' } };
    const alone = f.confirm(f.doc(200));
    const { held } = await f.removal(C, [alone], f.doc(2000, 'Again'));
    expect(held).toMatchObject([
      {
        hash: 200,
        reason:
          'Apps still show the published text of Alone (200) for Frame copy (800), which no longer belongs with it. Publish Filler 2001 (2001) before or together with this removal.',
      },
    ]);
    expect(f.without(f.live(), 2000)).toBe(f.without(before, 2000));
    const both = await f.removal(E, [alone], f.doc(2001, 'New'));
    expect(both).toMatchObject({ status: 'done' });
    expect(both.held ?? []).toEqual([]);
    expect(f.live()).not.toHaveProperty('200');
    expect(f.live()).toMatchObject({ 800: { aliasOf: 2001, aliasKind: 'frame' } });
  });

  it.each(['import main from 200', 'association'] as const)(
    'removed: a tooltip that reads it (%s) publishes before, and has to let go first',
    async (kind) => {
      const f = await removedSetup();
      const reader = (text = 'Own'): Tooltip =>
        kind === 'association'
          ? { ...f.doc(2000, text), associated: [{ hash: 200, kind: 'related' as const }] }
          : f.doc(2000, `${kind}\n${text}`);
      expect((await f.publish(B, f.doc(200), reader(), f.doc(2001))).status).toBe('done');
      f.lose(200);
      const edit = await f.publish(C, reader('Edited'));
      expect(edit).toMatchObject({ status: 'done' });
      expect(edit.held ?? []).toEqual([]);
      const before = f.live();
      const archived = f.confirm(f.doc(200));
      const { held } = await f.removal(E, [archived], f.doc(2001, 'Again'));
      expect(held).toMatchObject([
        {
          hash: 200,
          reason: `Filler 2000 (2000) still ${kind === 'association' ? 'associates' : 'imports'} this text. Change it, or remove it too, and publish that before or together with this removal.`,
        },
      ]);
      expect(f.without(f.live(), 2001)).toBe(f.without(before, 2001));
      expect((await f.removal(G, [archived], f.doc(2000, 'Free'))).held ?? []).toEqual([]);
      expect(f.live()).not.toHaveProperty('200');
      expect(f.live()[2000]).toMatchObject({ editor: { en: { main: 'Free' } } });
    },
  );

  it.each([
    ['import main from 700', 'live'],
    ['association', 'live'],
    ['import main from 700', 'edited'],
    ['association', 'edited'],
  ] as const)(
    'removed: only that removal waits for a tooltip that reads its pointer (%s, %s)',
    async (kind, when) => {
      const f = await removedSetup();
      // The installed publisher and engine resolve associations against the published rows.
      const parent = f.git.head(L)!;
      const engine = f.git.tree(parent);
      engine[exportEnginePath] = f.git.writeBlob('fixture converter runtime');
      engine[exportEnginePinPath] = f.git.writeBlob('fixture converter source');
      engine[exportEngineCapabilitiesPath] = f.git.writeBlob(
        JSON.stringify({
          version: 1,
          dormantAssociations: true,
          engineOid: engine[exportEnginePath],
          pinOid: engine[exportEnginePinPath],
        }),
      );
      f.git.cas(L, parent, f.git.commit(parent, engine, 'Install the export engine'));
      const pin = data(f, '.publisher/PIN') as { capabilities: string[] };
      f.change(D, {
        '.publisher/PIN': {
          ...pin,
          capabilities: [...new Set([...pin.capabilities, 'dormantAssociationsV1'])],
        },
      });
      f.options.aliases = { 700: { to: 200, kind: 'sandbox' } };
      const reader = (text: string): Tooltip =>
        kind === 'association'
          ? { ...f.doc(2000, text), associated: [{ hash: 700, kind: 'related' as const }] }
          : f.doc(2000, `${kind}\n${text}`);
      expect((await f.publish(B, f.doc(200), f.doc(2001))).status).toBe('done');
      expect((await f.publish(C, reader('Own'))).status).toBe('done');
      const before = f.live();
      f.lose(200, 2002);
      f.options.aliases = {};
      const gone = [f.confirm(f.doc(200))];
      const edits = [f.doc(2001, 'Again'), ...(when === 'edited' ? [reader('Edited')] : [])];
      const { status, held } = await f.removal(E, gone, ...edits);
      expect(status).toBe('done');
      expect(held).toMatchObject([
        {
          hash: 200,
          code: 'refused',
          reason: `Filler 2000 (2000) still ${kind === 'association' ? 'associates' : 'imports'} this text. Change it, or remove it too, and publish that before or together with this removal.`,
        },
      ]);
      expect(f.live()[2001]).toMatchObject({ editor: { en: { main: 'Again' } } });
      if (when === 'edited')
        expect(f.live()[2000]).toMatchObject({
          editor: { en: { main: expect.stringContaining('Edited') } },
        });
      expect(f.without(f.live(), 2000, 2001)).toBe(f.without(before, 2000, 2001));
      expect(await f.removal(G, gone, f.doc(2000, 'Free'))).toMatchObject({ status: 'done' });
      for (const hash of [200, 700]) expect(f.live()).not.toHaveProperty(String(hash));
    },
  );

  it('removed: a member waits for a tooltip that reads its own sandbox pointer', async () => {
    const f = await removedSetup();
    f.options.aliases = { 701: { to: 124, kind: 'sandbox' } };
    expect((await f.publish(B, f.doc(123), f.doc(200))).status).toBe('done');
    expect((await f.publish(C, f.doc(2000, 'import main from 701\nOwn'))).status).toBe('done');
    const before = f.live();
    expect(before).toMatchObject({ 701: { aliasOf: 123 } });
    f.lose(124);
    f.options.aliases = {};
    f.remove(f.doc(124, 'Text 123'));
    const member = f.confirm(f.doc(124, 'Text 123'));
    const { status, held } = await f.removal(E, [member], f.doc(200, 'Again'));
    expect(status).toBe('done');
    expect(held).toMatchObject([{ hash: 124, code: 'refused' }]);
    expect(held![0]!.reason).toContain('Filler 2000 (2000) still imports this text.');
    expect(f.without(f.live(), 200)).toBe(f.without(before, 200));
  });

  it('removed: one held removal holds only what really reads it', async () => {
    const f = await removedSetup();
    f.options.aliases = { 700: { to: 2006, kind: 'sandbox' } };
    expect(
      (
        await f.publish(
          B,
          f.doc(200),
          f.doc(2000, 'import main from 200\nOwn'),
          f.doc(2003, 'import main from 2004\nOwn'),
          f.doc(2004),
          f.doc(2005),
          f.doc(2006),
        )
      ).status,
    ).toBe('done');
    // Its published text reads a pointer the item list no longer has.
    expect((await f.publish(C, f.doc(2002, 'import main from 700\nOwn'))).status).toBe('done');
    // One from before publish markers, and published empty.
    const pushed = { ...(data(f, 'live/pushed.json') as Record<string, string>) };
    delete pushed[2005];
    f.change(D, { 'live/pushed.json': pushed });
    const input = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const cell = { main: '', secondary: '' };
    const empty = { ...(input.perks[2005] as LegacyEntry), editor: { en: cell } };
    f.change(L, {
      'liveDescriptions.json': { ...input, perks: { ...input.perks, 2005: empty } },
    });
    f.lose(200, 2002, 2005);
    f.options.aliases = {};
    const gone = [f.confirm(f.doc(200)), f.confirm(f.doc(2005))];
    gone.push(f.confirm(f.doc(2002, 'import main from 700\nOwn')));
    // 2000 still reads 200. The other two removals, an edit, and a new tooltip go on.
    const result = await f.removal(E, gone, f.doc(2003, 'Edited'), f.doc(2001, 'New'));
    expect(result.status).toBe('done');
    expect(result.held).toMatchObject([{ hash: 200, code: 'refused' }]);
    expect(result.held).toHaveLength(1);
    expect(f.live()).toHaveProperty('200');
    for (const hash of [2002, 2005]) expect(f.live()).not.toHaveProperty(String(hash));
    expect(f.live()).toMatchObject({
      2001: { editor: { en: { main: 'New' } } },
      2003: { editor: { en: { main: 'Edited' } } },
    });
  });

  it('removed: a removal still waits for the edit that stops reading it', async () => {
    const f = await removedSetup();
    const reader = f.doc(2000, 'import main from 200\nOwn');
    expect((await f.publish(B, f.doc(200), reader, f.doc(2001))).status).toBe('done');
    f.lose(200);
    const archived = f.confirm(f.doc(200));
    const changed = f.doc(2000, 'Free');
    f.change(D, { 'tooltips/2000.json': changed });
    const expected = {
      200: await archivedReviewHash(archived),
      // Reviewed at another text: the edit is held, and the removal with it.
      2000: await publishableHash(f.doc(2000, 'Other'), f.aliases()),
      2001: await publishableHash(f.doc(2001), f.aliases()),
    };
    await f.request(C, [200, 2000, 2001], expected, { selection: 'whole' });
    await f.pub.run();
    expect(f.log(C)).toMatchObject({
      held: [
        { hash: 200, code: 'dependency', on: 2000 },
        { hash: 2000, code: 'changed' },
      ],
    });
    expect(f.live()).toHaveProperty('200');
  });

  it('removed: a frame copy holds its entry without any alias groups', async () => {
    const f = await removedSetup();
    f.options.aliases = { 800: { to: 200, kind: 'frame' } };
    f.options.facts[800] = { name: 'Frame copy', type: 'Weapon Frame' };
    f.items[800] = { ...f.items[200]!, hash: 800, name: 'Frame copy' };
    expect((await f.publish(B, f.doc(200), f.doc(2000))).status).toBe('done');
    const head = f.git.head(D)!;
    const tree = f.git.tree(head);
    delete tree['config/alias-groups.json'];
    f.git.cas(D, head, f.git.commit(head, tree, 'No alias groups'));
    expect(data(f, 'config/alias-groups.json')).toBeUndefined();
    f.lose(200);
    f.options.aliases = {};
    const { held } = await f.removal(C, [f.confirm(f.doc(200))], f.doc(2000, 'Again'));
    expect(held).toMatchObject([{ hash: 200, code: 'refused' }]);
    expect(held![0]!.reason).toContain('for Frame copy (800), which no longer belongs with it.');
    expect(f.live()).toMatchObject({ 800: { aliasOf: 200 }, 200: { editor: {} } });
  });

  /** The generator names no half of a pair it does not have. */
  it.each([
    ['the base', [2000]],
    ['the enhanced version', [2001]],
    ['both halves', [2000, 2001]],
  ])('removed: %s of a pair leaves alone', async (_name, lost) => {
    const f = await removedSetup();
    f.items[2000] = { ...f.items[2000]!, enhancedHash: 2001 } as (typeof f.items)[string];
    f.items[2001] = {
      ...f.items[2001]!,
      categoryId: 'weapon-trait-enhanced',
      isEnhanced: true,
      baseHash: 2000,
    };
    expect((await f.publish(B, f.doc(2000), f.doc(2001), f.doc(2002))).status).toBe('done');
    const before = f.live();
    const rows = [2000, 2001];
    const published = f.outputs(rows);
    f.lose(...lost);
    if (f.items[2000]) delete (f.items[2000] as { enhancedHash?: number }).enhancedHash;
    if (f.items[2001]) delete f.items[2001]!.baseHash;
    expect((await f.publish(C, f.doc(2002, 'Again'))).status).toBe('done');
    expect(f.gone()).toEqual(lost);
    expect(f.without(f.live(), 2002)).toBe(f.without(before, 2002));
    expect(f.outputs(rows)).toEqual(published);
    const result = await f.removal(
      E,
      lost.map((hash) => f.confirm(f.doc(hash))),
    );
    expect(result).toMatchObject({ status: 'done' });
    expect(result.held ?? []).toEqual([]);
    expect(f.without(f.live(), 2002)).toBe(f.without(before, 2002, ...lost));
  });

  it('removed: a base waits for an enhanced version that imports its text', async () => {
    const f = await removedSetup();
    expect((await f.publish(B, f.doc(2000), f.doc(2001, 'import main from 2000'))).status).toBe(
      'done',
    );
    f.lose(2000);
    const { held } = await f.removal(C, [f.confirm(f.doc(2000))], f.doc(2002));
    expect(held).toMatchObject([{ hash: 2000, code: 'refused' }]);
    expect(held![0]!.reason).toContain('Filler 2001 (2001) still imports this text.');
  });

  it('removed: nothing is listed or taken out while too many perks are missing at once', async () => {
    const f = await removedSetup();
    expect((await f.publish(B, f.doc(200), f.doc(2010))).status).toBe('done');
    const archived = f.confirm(f.doc(200));
    const before = f.live();
    f.lose(200, 2000, 2001, 2002, 2003, 2004);
    expect(f.gone()).toBeUndefined();
    const { held } = await f.removal(C, [archived], f.doc(2010, 'Again'));
    expect(held).toMatchObject([
      {
        hash: 200,
        reason: 'The item list misses too many perks at once, so no removal can be published.',
      },
    ]);
    await f.request(E, [200], { 200: await archivedReviewHash(archived) });
    await f.pub.run();
    expect(f.log(E)).toMatchObject({ status: 'stale' });
    expect(f.without(f.live(), 2010)).toBe(f.without(before, 2010));
  });

  /** A maintainer makes 124 the main entry of Thing instead of 123, saved and not published. */
  function newMain(f: Awaited<ReturnType<typeof removedSetup>>) {
    const head = f.git.head(D)!;
    const tree = f.git.tree(head);
    const config = f.pub.read<AliasGroups>(tree, 'config/alias-groups.json')!;
    const group = config.groups[123]!;
    delete config.groups[123];
    config.groups[124] = { ...group, members: [124, 123, 125] };
    tree['config/alias-groups.json'] = f.git.writeBlob(encode(config));
    tree['tooltips/124.json'] = f.git.writeBlob(encode(f.doc(124, 'Text 123')));
    f.git.cas(D, head, f.git.commit(head, tree, 'New main entry'));
  }

  it.each([
    ['the member alone', 'Text 123', {}],
    ['the member and its sandbox pointer', 'Text 123', { 702: { to: 125, kind: 'sandbox' } }],
    ['a chain of two pointers', 'Text 123', { 703: { to: 125, kind: 'frame' } }],
    ['the member, with the main text edited', 'New text', { 702: { to: 125, kind: 'sandbox' } }],
  ] as const)(
    'removed: a perk gone from a group keeps its row when another main entry publishes (%s)',
    async (_name, text, generated) => {
      const f = await removedSetup();
      f.options.aliases = { ...generated } as Aliases;
      for (const hash of Object.keys(generated)) {
        f.options.facts[hash] = { name: 'Copy', type: 'Weapon Trait' };
        f.items[hash] = { ...f.items[200]!, hash: Number(hash), name: 'Copy' };
      }
      f.items[125]!.sandboxPerkHashes = Object.keys(generated).map(Number);
      expect((await f.publish(B, f.doc(123), f.doc(2000))).status).toBe('done');
      const before = f.live();
      for (const hash of [125, ...Object.keys(generated).map(Number)])
        expect(before[hash]).toMatchObject({ aliasOf: 123 });
      const rows = [123, 124, 125, 702, 703];
      const published = f.outputs(rows);
      newMain(f);
      // The copy of a chain is the removed perk's own: it leaves the item list with it.
      f.lose(125, ...(703 in generated ? [703] : []));
      f.options.aliases = {};
      const result = await f.publish(C, f.doc(124, text), f.doc(2001));
      expect(result.status).toBe('done');
      expect(result.held).toMatchObject([{ hash: 124, code: 'refused' }]);
      expect(result.held![0]!.reason).toBe(
        'Apps still show the published text of Thing (123) for Thing (125), which no longer belongs with it. Thing (125) is no longer in the game: take it out of the group, confirm it in Archive, and publish its removal before or together with Thing (124), which would replace it.',
      );
      expect(f.without(f.live(), 2001)).toBe(f.without(before, 2001));
      expect(f.outputs(rows)).toEqual(published);
      // An unrelated publish keeps them too.
      expect((await f.publish(E, f.doc(2002))).held ?? []).toEqual([]);
      expect(f.without(f.live(), 2001, 2002)).toBe(f.without(before, 2001, 2002));
      // Taken out, confirmed, and removed together with the new main entry.
      f.remove(f.doc(125, 'Text 123'));
      const gone = f.confirm(f.doc(125, 'Text 123'));
      const both = await f.removal(G, [gone], f.doc(124, text));
      expect(both).toMatchObject({ status: 'done' });
      expect(both.held ?? []).toEqual([]);
      for (const hash of [125, 702]) expect(f.live()).not.toHaveProperty(String(hash));
      // Not confirmed, so the copy stays, and follows its entry like any pointer.
      if (703 in generated) expect(f.live()[703]).toMatchObject({ aliasOf: 124 });
      expect(f.live()).toMatchObject({
        123: { aliasOf: 124 },
        124: { editor: { en: { main: text } } },
      });
    },
  );

  it('removed: the reason blames the item list only while it is paused', async () => {
    const f = await removedSetup();
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    f.lose(200);
    // Another perk still names it, so it is not listed.
    f.items[2000]!.baseHash = 200;
    const { held } = await f.removal(C, [f.confirm(f.doc(200))], f.doc(2001));
    expect(held).toMatchObject([{ hash: 200, reason: 'Saved text changed after review.' }]);
    expect(f.live()).toHaveProperty('200');
  });

  it('removed: only a confirmed perk that is gone can be taken out, as it was reviewed', async () => {
    const f = await removedSetup();
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    const before = f.live();
    const live = f.git.head(L);
    const archived = f.confirm(f.doc(200));
    // Still in the game.
    expect(await f.removal(C, [archived])).toMatchObject({ held: [{ hash: 200 }] });
    f.lose(200);
    // Gone, and not confirmed.
    f.change(D, { 'tooltips/200.json': f.doc(200) });
    expect(await f.removal(E, [archived])).toMatchObject({ held: [{ hash: 200 }] });
    // Confirmed, and saved again after the review.
    f.confirm(f.doc(200, 'Edited'));
    expect(await f.removal(G, [archived])).toMatchObject({ held: [{ hash: 200 }] });
    expect(f.git.head(L)).toBe(live);
    expect(f.live()).toEqual(before);
  });

  /** Second (130) has the new name of Alone (200), which joins it. Returns the saved join. */
  function joinPerks(f: Drifted, main: number, ...members: number[]) {
    const head = f.git.head(D)!;
    const tree = f.git.tree(head);
    const config = f.pub.read<AliasGroups>(tree, 'config/alias-groups.json')!;
    const { by, at, kind } = f.config.groups[123]!;
    for (const member of members) {
      f.items[member] = { ...f.items[main]!, hash: member };
      f.options.facts[member] = { ...f.options.facts[main]! };
      for (const [key, group] of Object.entries(config.groups)) {
        group.members = group.members.filter((hash) => hash !== member);
        if (group.members.length < 2) delete config.groups[key];
      }
      delete tree[`tooltips/${member}.json`];
      config.joined = { ...config.joined, [member]: { by, at } };
    }
    const { name, categoryId } = f.items[main]!;
    config.groups[main] = {
      kind,
      by,
      at,
      basis: { name, categoryId },
      members: [...(config.groups[main]?.members ?? [main]), ...members],
    };
    tree['config/alias-groups.json'] = f.git.writeBlob(encode(config));
    f.git.cas(D, head, f.git.commit(head, tree, 'Join'));
  }

  it('alias groups: a joined perk keeps its published text until its entry publishes', async () => {
    const f = await driftSetup();
    expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
    const before = f.live();
    const rows = [130, 131, 200];
    const published = f.outputs(rows);
    joinPerks(f, 130, 200);
    expect((await f.publish(C, f.doc(123, 'New text'))).status).toBe('done');
    expect(f.live()[200]).toEqual(before[200]);
    expect(data(f, 'live/pushed.json')).toHaveProperty('200');
    expect(f.outputs(rows)).toEqual(published);
    // Review lists the entry: its perk still has a publish marker, and its own digest changed.
    const { pushed } = f.bundle();
    expect(pushed).toHaveProperty('200');
    expect(pushed[130]).not.toBe(await publishableHash(f.doc(130), f.aliases()));
    const result = await f.publish(E, f.doc(130));
    expect(result).toMatchObject({ status: 'done' });
    expect(result.held ?? []).toEqual([]);
    expect(f.live()[200]).toMatchObject({ aliasOf: 130, aliasKind: 'name' });
    expect(f.bundle().pushed).not.toHaveProperty('200');
    // The Worker's undo of a join goes by the stored one.
    expect(data(f, 'live/pushed.json')).not.toHaveProperty('200');
  });

  it('alias groups: clearing an entry takes the row of a perk that waited for it', async () => {
    const f = await driftSetup();
    expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
    joinPerks(f, 130, 200);
    const marker = f.pub.read<Record<string, string>>(
      f.git.tree(f.git.head(D)!),
      'live/pushed.json',
    )![130]!;
    const cleared = { ...f.doc(130, ''), text: {} };
    f.change(D, { 'tooltips/130.json': cleared });
    const row = f.live()[123];
    await f.request(E, [130], { 130: await clearedReviewHash(cleared, marker) });
    await f.pub.run();
    expect(f.log(E)).toMatchObject({ status: 'done' });
    expect(f.live()[130]).toBeUndefined();
    expect(f.live()[131]).toBeUndefined();
    expect(f.live()[200]).toBeUndefined();
    expect(f.live()[123]).toEqual(row);
  });

  it.each(['moved to Inactive', 'cleared', 'removed from the game'])(
    'alias groups: undoing a join into an entry that is %s keeps the marker only with the row',
    async (how) => {
      const f = await removedSetup();
      const text = f.doc(200, 'Same text');
      const entry = f.doc(2001, 'Same text');
      expect((await f.publish(B, text, entry)).status).toBe('done');
      // The mark of a removal that was published itself has no row either, and stays.
      f.change(D, { 'config/inactive.json': { 2000: { by: 1, at: at(1) } } });
      const inactive = data<Record<string, string>>(f, 'live/pushed.json')!;
      f.change(D, { 'live/pushed.json': { ...inactive, 2000: await inactiveRemovalHash(2000) } });
      joinPerks(f, 2001, 200);
      if (how === 'cleared') await clearEntry(f, E, 2001);
      else if (how === 'removed from the game') {
        f.lose(2001);
        await f.removal(E, [f.confirm(entry)]);
      } else {
        f.change(D, {
          'config/inactive.json': {
            2001: { by: 1, at: at(2) },
            2000: { by: 1, at: at(1) },
          },
        });
        await f.request(E, [2001], { 2001: await inactiveRemovalHash(2001) });
        await f.pub.run();
      }
      expect(f.log(E)).toMatchObject({ status: 'done' });
      // A removal confirmed in Archive leaves the joined perk its own row.
      const stays = how === 'removed from the game';
      expect(!!f.live()[200]).toBe(stays);
      // The Worker's undo keeps the stored marker of a joined perk, and gives it the entry's text.
      f.remove(text);
      const config = data<AliasGroups>(f, 'config/alias-groups.json')!;
      delete config.joined;
      f.change(D, { 'config/alias-groups.json': config });
      const { pushed } = f.bundle();
      expect('200' in pushed).toBe(stays);
      expect(pushed).toHaveProperty('2001');
      expect(pushed).toHaveProperty('2000');
    },
  );

  it('alias groups: a joined perk with its own text keeps the marker of its own removal', async () => {
    const f = await driftSetup();
    joinPerks(f, 130, 200);
    // Renamed again, it no longer fits its group, which still lists it.
    f.rename(200);
    expect((await f.publish(B, f.doc(200, 'Own text'))).status).toBe('done');
    f.change(D, { 'config/inactive.json': { 200: { by: 1, at: at(1) } } });
    const removal = await inactiveRemovalHash(200);
    await f.request(C, [200], { 200: removal });
    await f.pub.run();
    expect(f.log(C)).toMatchObject({ status: 'done' });
    expect(f.live()[200]).toBeUndefined();
    expect(data(f, 'live/pushed.json')).toMatchObject({ 200: removal });
  });

  /** Save the entry without text and publish that, as Review does. */
  async function clearEntry(f: Drifted, id: string, hash: number, ...others: Tooltip[]) {
    const pushed = f.pub.read<Record<string, string>>(
      f.git.tree(f.git.head(D)!),
      'live/pushed.json',
    )!;
    const cleared = { ...f.doc(hash, ''), text: {} };
    f.change(D, {
      [`tooltips/${hash}.json`]: cleared,
      ...Object.fromEntries(others.map((doc) => [`tooltips/${doc.hash}.json`, doc])),
    });
    const expected = {
      [hash]: await clearedReviewHash(cleared, pushed[hash]!),
      ...Object.fromEntries(
        await Promise.all(
          others.map(async (doc) => [doc.hash, await publishableHash(doc, f.aliases())] as const),
        ),
      ),
    };
    const hashes = [hash, ...others.map((doc) => doc.hash)];
    await f.request(id, hashes, expected, { selection: 'whole' });
    await f.pub.run();
    return f.log(id) as Awaited<ReturnType<Drifted['publish']>>;
  }

  /** A maintainer points the shared sandbox perk 700 at this perk. */
  function pickSandbox(f: Drifted, to: number) {
    const candidates = [to, 1000];
    f.options.sandboxConflicts = { 700: candidates };
    f.change(D, {
      'config/sandbox-pointers.json': {
        version: 1,
        pointers: { 700: { to, candidates, by: 1, at: '2026-12-01T00:00:00Z' } },
      },
    });
  }

  it.each<[string, (f: Drifted) => [entry: Tooltip, shown: number]]>([
    ['a published entry', (f) => (joinPerks(f, 130, 200), [f.doc(130), 200])],
    [
      'an entry that just left its group',
      (f) => {
        f.remove(f.doc(141, 'Text 140'));
        f.remove(f.doc(124, 'Text 123'));
        joinPerks(f, 124, 200);
        return [f.doc(124, 'Text 123'), 200];
      },
    ],
    [
      'an entry that was never published',
      (f) => {
        f.items[210] = { ...f.items[200]!, hash: 210, name: 'Fresh' };
        f.options.facts[210] = { name: 'Fresh', type: 'Weapon Trait' };
        f.change(D, { 'tooltips/210.json': f.doc(210) });
        joinPerks(f, 210, 200);
        return [f.doc(210), 200];
      },
    ],
    [
      'a new entry while it is still a pointer to its old one',
      (f) => (joinPerks(f, 130, 124), [f.doc(130), 123]),
    ],
  ])('alias groups: a sandbox pick of a perk that waits for %s waits too', async (_name, join) => {
    const f = await driftSetup();
    pickSandbox(f, _name.startsWith('a new') ? 124 : 200);
    expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
    const [entry, shown] = join(f);
    const before = f.live();
    expect(before[700]).toMatchObject({ aliasOf: shown, aliasKind: 'sandbox' });
    const unrelated = await f.publish(C, f.doc(1000, 'New text'));
    expect(unrelated).toMatchObject({ status: 'done' });
    expect(unrelated.held ?? []).toEqual([]);
    const after = f.live();
    for (const hash of Object.keys(before).map(Number))
      if (![1000, 1001].includes(hash)) expect(after[hash], `${hash}`).toEqual(before[hash]);
    expect((await f.publish(E, entry)).held ?? []).toEqual([]);
    expect(f.live()[700]).toMatchObject({ aliasOf: entry.hash, aliasKind: 'sandbox' });
  });

  it.each([
    ['sandbox pick', (f: Drifted) => pickSandbox(f, 124)],
    [
      'generated sandbox pointer',
      (f: Drifted) => {
        f.options.aliases = { 700: { to: 124, kind: 'sandbox' } };
      },
    ],
  ])(
    'alias groups: clearing an entry takes the %s of a perk that is still a pointer',
    async (_name, point) => {
      const f = await driftSetup();
      point(f);
      expect((await f.publish(B, f.doc(123, 'New text'))).status).toBe('done');
      joinPerks(f, 130, 124);
      const before = f.live();
      expect(before[700]).toMatchObject({ aliasOf: 123 });
      const result = await clearEntry(f, C, 130);
      expect(result).toMatchObject({ status: 'done' });
      expect(result.held ?? []).toEqual([]);
      const after = f.live();
      for (const hash of [124, 130, 131, 700]) expect(after[hash], `${hash}`).toBeUndefined();
      for (const hash of [123, 125]) expect(after[hash], `${hash}`).toEqual(before[hash]);
    },
  );

  it('alias groups: a clear is held while a perk taken out of the joined one shows its text', async () => {
    const f = await driftSetup();
    expect((await f.publish(E, f.doc(200, 'Old text'))).status).toBe('done');
    // Thing (123) and its members all get the name of Second (130); only 123 joins it.
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    joinPerks(f, 130, 123);
    for (const hash of [124, 125]) {
      f.items[hash] = { ...f.items[130]!, hash };
      f.options.facts[hash] = { ...f.options.facts[130]! };
    }
    const before = f.live();
    const { held } = await clearEntry(f, B, 130, f.doc(200, 'New text'));
    expect(held).toMatchObject([{ hash: 130, code: 'refused' }]);
    expect(held![0]!.reason).toContain('Publish those perks before or together with Second (130)');
    expect({ ...f.live(), 200: undefined }).toEqual({ ...before, 200: undefined });
    const own = [f.doc(124, 'Text 123'), f.doc(125, 'Text 123')];
    expect((await clearEntry(f, C, 130, ...own)).held ?? []).toEqual([]);
    const after = f.live();
    for (const hash of [123, 130]) expect(after[hash], `${hash}`).toBeUndefined();
    for (const hash of [124, 125])
      expect(after[hash]).toMatchObject({ editor: { en: { main: 'Text 123' } } });
  });

  it('alias groups: a clear is held while a perk taken out of that group shows its text', async () => {
    const f = await driftSetup();
    expect((await f.publish(E, f.doc(200, 'Old text'))).status).toBe('done');
    f.remove(f.doc(131, 'Text 130'));
    const before = f.live();
    const { status, held } = await clearEntry(f, B, 130, f.doc(200, 'New text'));
    expect(status).toBe('done');
    expect(held).toMatchObject([{ hash: 130, code: 'refused' }]);
    expect(held![0]!.reason).toBe(
      'Apps still show the published text of Second (130) for Second (131), which no longer belongs with it. Publish that perk before or together with the changed text.',
    );
    expect({ ...f.live(), 200: undefined }).toEqual({ ...before, 200: undefined });
    expect((await clearEntry(f, C, 130, f.doc(131, 'Text 130'))).held ?? []).toEqual([]);
    expect(f.live()[130]).toBeUndefined();
    expect(f.live()[131]).toMatchObject({ editor: { en: { main: 'Text 130' } } });
  });

  it.each([
    ['alone', false, false],
    ['with an unrelated edit', true, false],
    ['after an accept', false, true],
  ])(
    'alias groups: clearing an entry takes the pointers to a waiting perk, %s',
    async (_name, edit, accepted) => {
      const f = await driftSetup();
      f.options.aliases = { 700: { to: 200, kind: 'sandbox' }, 701: { to: 200, kind: 'frame' } };
      f.options.facts[701] = { name: 'Alone', type: 'Weapon Frame' };
      f.items[701] = { ...f.items[200]!, hash: 701, categoryId: 'weapon-frame' };
      expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
      expect(f.live()).toMatchObject({ 700: { aliasOf: 200 }, 701: { aliasOf: 200 } });
      joinPerks(f, 130, 200);
      const read = <T>(path: string) => f.pub.read<T>(f.git.tree(f.git.head(D)!), path)!;
      if (accepted) {
        const config = read<AliasGroups>('config/alias-groups.json');
        delete config.joined;
        f.change(D, { 'config/alias-groups.json': config });
      }
      const marker = read<Record<string, string>>('live/pushed.json')[130]!;
      const cleared = { ...f.doc(130, ''), text: {} };
      const other = f.doc(123, 'New text');
      f.change(D, { 'tooltips/130.json': cleared, ...(edit && { 'tooltips/123.json': other }) });
      const expected = {
        130: await clearedReviewHash(cleared, marker),
        ...(edit && { 123: await publishableHash(other, f.aliases()) }),
      };
      await f.request(E, edit ? [123, 130] : [130], expected, { selection: 'whole' });
      await f.pub.run();
      expect(f.log(E)).toMatchObject({ status: 'done' });
      expect((f.log(E) as { held?: unknown[] }).held ?? []).toEqual([]);
      for (const hash of [130, 131, 200, 700, 701])
        expect(f.live()[hash], `${hash}`).toBeUndefined();
      expect(f.live()[123]).toMatchObject({
        editor: { en: { main: edit ? 'New text' : 'Text 123' } },
      });
    },
  );

  it('alias groups: a joined perk keeps its row when the old group of its entry publishes', async () => {
    const f = await driftSetup();
    expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, 'Text 123'));
    joinPerks(f, 124, 200);
    const before = f.live();
    // Taking 124 out makes 123 pending by itself, with the same text: that changes no row.
    const same = await f.publish(C, f.doc(123));
    expect(same).toMatchObject({ status: 'unchanged' });
    expect(same.held ?? []).toEqual([]);
    expect(f.live()).toEqual(before);
    expect(f.bundle().pushed[123]).toBe(await publishableHash(f.doc(123), f.aliases()));
    expect((await f.publish(E, f.doc(124, 'Text 123'))).held ?? []).toEqual([]);
    expect(f.live()).toMatchObject({
      124: { editor: { en: { main: 'Text 123' } } },
      200: { aliasOf: 124, aliasKind: 'name' },
    });
  });

  it('alias groups: the old text of a perk that is a pointer by now holds nothing', async () => {
    const f = await driftSetup();
    const source = f.doc(1000, 'Text\nexport Extra (\nMore\n)');
    expect((await f.publish(B, source)).status).toBe('done');
    expect((await f.publish(C, f.doc(200, 'import Extra from 1000\nOld'))).status).toBe('done');
    joinPerks(f, 130, 200);
    expect((await f.publish(E, f.doc(130))).status).toBe('done');
    expect(f.live()[200]).toMatchObject({ aliasOf: 130 });
    const result = await f.publish(A.slice(0, -1) + '5', f.doc(1000, 'No part'));
    expect(result).toMatchObject({ status: 'done' });
    expect(result.held ?? []).toEqual([]);
    expect(f.live()[1000]).toMatchObject({ editor: { en: { main: 'No part' } } });
  });

  it('alias groups: joining an entry that was never published blocks nothing', async () => {
    const f = await driftSetup();
    f.items[210] = { ...f.items[200]!, hash: 210, name: 'Fresh' };
    f.options.facts[210] = { name: 'Fresh', type: 'Weapon Trait' };
    expect((await f.publish(B, f.doc(200, 'Old text'))).status).toBe('done');
    const row = f.live()[200];
    f.change(D, { 'tooltips/210.json': f.doc(210) });
    joinPerks(f, 210, 200);
    const other = await f.publish(C, f.doc(123, 'New text'));
    expect(other).toMatchObject({ status: 'done' });
    expect(other.held ?? []).toEqual([]);
    expect(f.live()[200]).toEqual(row);
    expect((await f.publish(E, f.doc(210))).status).toBe('done');
    expect(f.live()).toMatchObject({
      200: { aliasOf: 210 },
      210: { editor: { en: { main: 'Text 210' } } },
    });
  });

  it('alias groups: a perk joined from another group waits for its new entry', async () => {
    const f = await driftSetup();
    const row = f.live()[124];
    joinPerks(f, 130, 124);
    const alone = await f.publish(B, f.doc(123, 'New text'), f.doc(200));
    expect(alone.held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(alone.held![0]!.reason).toBe(
      'Apps still show the published text of Thing (123) for Second (124), which no longer belongs with it. Publish Second (130) before or together with the changed text.',
    );
    expect(f.live()[200]).toBeDefined();
    expect(f.live()[124]).toEqual(row);
    const both = await f.publish(C, f.doc(123, 'New text'), f.doc(130));
    expect(both).toMatchObject({ status: 'done' });
    expect(both.held ?? []).toEqual([]);
    expect(f.live()[124]).toMatchObject({ aliasOf: 130 });
  });

  /** 125 is a pointer to 123, joins this entry, and is taken out before the entry publishes. */
  function undoneJoin(f: Drifted, main: number) {
    if (main === 210) {
      f.items[210] = { ...f.items[200]!, hash: 210, name: 'Fresh' };
      f.options.facts[210] = { name: 'Fresh', type: 'Weapon Trait' };
      f.change(D, { 'tooltips/210.json': f.doc(210) });
    }
    joinPerks(f, main, 125);
    f.remove(f.doc(125, 'Text 123'));
    const config = f.pub.read<AliasGroups>(f.git.tree(f.git.head(D)!), 'config/alias-groups.json')!;
    delete config.joined;
    f.change(D, { 'config/alias-groups.json': config });
    expect(config.removed).toMatchObject({ 125: { canonical: main } });
  }

  it.each([
    ['a new entry', 210],
    ['a published entry', 130],
  ])(
    'alias groups: an undone join into %s leaves the row of the perk as it is',
    async (_, main) => {
      const f = await driftSetup();
      const before = f.live();
      expect(before[125]).toMatchObject({ aliasOf: 123 });
      undoneJoin(f, main);
      const result = await f.publish(B, f.doc(200));
      expect(result).toMatchObject({ status: 'done' });
      expect(result.held ?? []).toEqual([]);
      // Only its name follows the game data, as for every perk that was taken out.
      const { name } = f.options.facts[125]!;
      expect({ ...f.live(), 200: undefined }).toEqual({
        ...before,
        125: { ...(before[125] as object), name },
        200: undefined,
      });
    },
  );

  it('alias groups: an undone join leaves the pointers to the perk as they are', async () => {
    const f = await driftSetup();
    pickSandbox(f, 125);
    f.options.aliases = { 701: { to: 125, kind: 'sandbox' } };
    expect((await f.publish(C, f.doc(123, 'New text'))).status).toBe('done');
    const before = f.live();
    expect(before).toMatchObject({ 700: { aliasOf: 123 }, 701: { aliasOf: 123 } });
    undoneJoin(f, 210);
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    for (const hash of [123, 700, 701]) expect(f.live()[hash], `${hash}`).toEqual(before[hash]);
  });

  it('alias groups: after an undone join, the perk holds its old entry until it publishes', async () => {
    const f = await driftSetup();
    undoneJoin(f, 210);
    const changed = f.doc(123, 'New text');
    const alone = await f.publish(B, changed, f.doc(200));
    expect(alone.held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(alone.held![0]!.reason).toContain('Thing (123) for Fresh (125)');
    expect(f.live()[125]).toMatchObject({ aliasOf: 123 });
    const own = await f.publish(C, f.doc(125, 'Text 123'));
    expect(own).toMatchObject({ status: 'done' });
    expect(own.held ?? []).toEqual([]);
    expect(f.live()[125]).not.toHaveProperty('aliasOf');
    expect(f.live()[125]).toMatchObject({ editor: { en: { main: 'Text 123' } } });
    expect((await f.publish(E, changed)).held ?? []).toEqual([]);
    expect(f.live()[123]).toMatchObject({ editor: { en: { main: 'New text' } } });
  });

  it('alias groups: an entry is held while a perk taken out of the joined one shows its text', async () => {
    const f = await driftSetup();
    // Thing (123) loses its last member, gets the name of Second (130), and joins it.
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    joinPerks(f, 130, 123);
    const before = f.live();
    const { held } = await f.publish(B, f.doc(130), f.doc(200));
    expect(held).toMatchObject([{ hash: 130, code: 'refused' }]);
    expect(held![0]!.reason).toBe(
      'Apps still show the published text of Second (123) for Thing (124), Thing (125), which no longer belong with it. Publish those perks before or together with Second (130), which would replace it.',
    );
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    const all = await f.publish(C, f.doc(130), f.doc(124, 'Text 123'), f.doc(125, 'Text 123'));
    expect(all.held ?? []).toEqual([]);
    expect(f.live()).toMatchObject({
      123: { aliasOf: 130 },
      124: { editor: { en: { main: 'Text 123' } } },
    });
  });

  it('alias groups: holds only a join that would break a tooltip, whatever the site showed', async () => {
    const f = await driftSetup();
    const source = f.doc(200, 'Old text\nexport Extra (\nMore\n)');
    expect((await f.publish(B, source)).status).toBe('done');
    const reader = f.doc(1000, 'import Extra from 200\nReader');
    expect((await f.publish(C, reader)).status).toBe('done');
    joinPerks(f, 130, 200);
    const before = f.live();
    const { status, held } = await f.publish(E, f.doc(130), f.doc(123, 'New text'));
    expect(status).toBe('done');
    expect(held).toMatchObject([{ hash: 130, code: 'refused' }]);
    expect(held![0]!.reason).toBe(
      'Tooltip 1000 imports Extra from tooltip 200 on live, which would show this text, and this text has no Extra.',
    );
    expect(f.live()[123]).toMatchObject({ editor: { en: { main: 'New text' } } });
    for (const hash of [130, 200, 1000]) expect(f.live()[hash]).toEqual(before[hash]);
    // With that part, the join publishes.
    const fixed = f.doc(130, 'Text 130\nexport Extra (\nMore\n)');
    const F = A.slice(0, -1) + '5';
    expect((await f.publish(F, fixed)).held ?? []).toEqual([]);
    expect(f.live()[200]).toMatchObject({ aliasOf: 130 });
  });

  it('alias groups: a member the game data points elsewhere is held until it is taken out', async () => {
    const f = await driftSetup();
    const before = f.live();
    f.options.aliases = { 125: { to: 130, kind: 'name' } };
    const { held } = await f.publish(B, f.doc(123, 'New text'), f.doc(200));
    expect(held).toMatchObject([{ hash: 123, code: 'refused' }]);
    expect(held![0]!.reason).toContain(
      'Take that perk out of the group, then publish Second (130) before or together',
    );
    expect(f.live()[125]).toEqual(before[125]);
    // Taking it out copies no text, and its row follows with the entry Review lists.
    const config = f.pub.read<AliasGroups>(f.git.tree(f.git.head(D)!), 'config/alias-groups.json')!;
    const { by, at } = f.config.groups[123]!;
    config.groups[123]!.members = [123, 124];
    config.removed = { 125: { canonical: 123, by, at } };
    f.change(D, { 'config/alias-groups.json': config });
    const both = await f.publish(C, f.doc(123, 'New text'), f.doc(130));
    expect(both.held ?? []).toEqual([]);
    expect(f.live()).toMatchObject({ 124: { aliasOf: 123 }, 125: { aliasOf: 130 } });
  });

  it('alias groups: another main entry holds nothing for a perk that was taken out and fits', async () => {
    const f = await driftSetup();
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, 'Text 123'));
    const config = f.pub.read<AliasGroups>(f.git.tree(f.git.head(D)!), 'config/alias-groups.json')!;
    const { [123]: old, ...rest } = config.groups;
    config.groups = { ...rest, 125: old! };
    const tree = f.git.tree(f.git.head(D)!);
    delete tree['tooltips/123.json'];
    tree['config/alias-groups.json'] = f.git.writeBlob(encode(config));
    const head = f.git.head(D)!;
    f.git.cas(D, head, f.git.commit(head, tree, 'New main entry'));
    const result = await f.publish(B, f.doc(125, 'New text'));
    expect(result).toMatchObject({ status: 'done' });
    expect(result.held ?? []).toEqual([]);
    expect(f.live()).toMatchObject({ 123: { aliasOf: 125 }, 124: { aliasOf: 125 } });
  });

  it('alias groups: a clear reviewed from an old marker never removes a pointer', async () => {
    const f = await driftSetup();
    const old = f.doc(124, 'Before grouping');
    const marker = await publishableHash(old, {});
    const tree = f.git.tree(f.git.head(D)!);
    const pushed = f.pub.read<Record<string, string>>(tree, 'live/pushed.json')!;
    f.remove(f.doc(141, 'Text 140'));
    f.remove(f.doc(124, ''));
    f.change(D, {
      'live/pushed.json': {
        ...pushed,
        124: marker,
        200: await publishableHash(f.doc(200, 'Published'), {}),
      },
      'live/tooltips/124.json': old,
      'live/tooltips/200.json': f.doc(200, 'Published'),
      'tooltips/200.json': f.doc(200),
    });
    const pointer = f.live()[124];
    const expected = {
      124: await clearedReviewHash(f.doc(124, ''), marker),
      200: await publishableHash(f.doc(200), f.aliases()),
    };
    // First: the publish below clears the old marker.
    await f.request(C, [124], { 124: expected[124] });
    await f.pub.run();
    expect(f.log(C)).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('Reload the editor'),
    });
    await f.request(B, [124, 200], expected, { selection: 'whole' });
    await f.pub.run();
    expect(f.log(B)).toMatchObject({
      status: 'done',
      held: [{ hash: 124, code: 'refused', reason: expect.stringContaining('Reload the editor') }],
    });
    expect(f.live()[124]).toEqual(pointer);
  });

  it('alias groups: a rename with the same sandbox perks holds nothing', async () => {
    const f = await driftSetup();
    const before = f.live();
    for (const hash of [123, 124, 125]) f.items[hash]!.sandboxPerkHashes = [900];
    f.rename(123);
    const result = await f.publish(B, f.doc(123, 'New text'));
    expect(result.status).toBe('done');
    expect(result.held ?? []).toEqual([]);
    expect(f.live()[124]).toEqual(before[124]);
  });

  it('alias groups: a marker from before the grouping counts for nothing in the editor', async () => {
    const f = await driftSetup();
    const tree = () => f.git.tree(f.git.head(D)!);
    const old = f.doc(124, 'Before grouping');
    f.change(D, {
      'live/pushed.json': {
        ...f.pub.read<Record<string, string>>(tree(), 'live/pushed.json'),
        124: await publishableHash(old, {}),
      },
      'live/tooltips/124.json': old,
    });
    f.rename(124);
    const pointer = f.live()[124];
    // Without a marker Review lists its text as new, and a cleared text as nothing to publish
    // (cleared.test.ts), so a publish from the site never names it.
    f.change(D, { 'tooltips/124.json': f.doc(124, 'First own text') });
    expect(f.bundle().pushed).not.toHaveProperty('124');
    f.change(D, { 'tooltips/124.json': f.doc(124, '') });
    expect(f.bundle().pushed).not.toHaveProperty('124');
    expect(f.bundle().pushed).toHaveProperty('123');
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    expect(f.live()[124]).toEqual(pointer);
  });

  it('alias groups: a publish clears the old markers of perks that show another text, once', async () => {
    const f = await driftSetup();
    const markers = () => data<Record<string, string>>(f, 'live/pushed.json')!;
    const old = f.doc(124, 'Before grouping');
    const own = f.doc(2000, 'Not in the live file');
    const stale = await publishableHash(old, {});
    f.change(D, {
      'live/pushed.json': { ...markers(), 124: stale, 141: stale, 2000: stale },
      'live/tooltips/124.json': old,
      'tooltips/2000.json': own,
    });
    const before = { live: f.live(), pushed: markers() };
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    const rest = { ...before.pushed };
    for (const hash of [124, 141]) delete rest[hash];
    const cleared = markers();
    // Every other marker stays, also of a perk without a published row, and so do the rows.
    expect(cleared).toEqual({ ...rest, 200: expect.any(String) });
    expect(cleared).toMatchObject({ 123: rest[123], 130: rest[130], 140: rest[140], 2000: stale });
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before.live));
    expect(data(f, 'live/tooltips/124.json')).toEqual(old);
    // Nothing is left for the next one.
    expect((await f.publish(C, f.doc(200, 'Again'))).status).toBe('done');
    expect(markers()).toEqual({ ...cleared, 200: expect.any(String) });
    // A grouped perk that still shows its own text keeps its marker until its row changes.
    f.rename(124);
    expect((await f.publish(E, f.doc(124, 'Own text'))).status).toBe('done');
    expect(markers()).toHaveProperty('124');
    expect((await f.publish(G, f.doc(200, 'More'))).status).toBe('done');
    expect(f.live()[124]).toMatchObject({ editor: { en: { main: 'Own text' } } });
    expect(markers()).toHaveProperty('124');
  });

  it('alias groups: many real renames publish, a list without names does not', async () => {
    const f = await driftSetup();
    const before = f.live();
    for (let hash = 1000; hash < 1040; hash++) f.rename(hash);
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    for (const item of Object.values(f.items)) item.name = '';
    const live = f.git.head(L);
    await f.request(C, [200], { 200: await publishableHash(f.doc(200), {}) });
    await f.pub.run();
    expect(f.log(C)).toMatchObject({
      status: 'rejected',
      error: expect.stringContaining('grouped perks, or their name or plug category'),
    });
    expect(f.git.head(L)).toBe(live);
  });

  it.each([124, 123])('alias groups: %s fits again when the change is reverted', async (hash) => {
    const f = await driftSetup();
    const before = f.live();
    const { items } = f.options.aliasFacts!;
    const saved = { item: items[hash]!, fact: f.options.facts[hash]! };
    f.rename(hash);
    expect((await f.publish(B, f.doc(200))).status).toBe('done');
    f.options.facts[hash] = saved.fact;
    Object.assign(items, { [hash]: saved.item });
    expect(f.aliases()[124]).toEqual({ to: 123, kind: 'name' });
    expect((await f.publish(C, f.doc(200, 'Again'))).status).toBe('done');
    expect(JSON.stringify({ ...f.live(), 200: undefined })).toBe(JSON.stringify(before));
    const main = await f.publish(E, f.doc(123, 'New text'));
    expect(main).toMatchObject({ status: 'done' });
    expect(main.held ?? []).toEqual([]);
    expect(f.live()[124]).toEqual(before[124]);
  });

  it.each(['missing', 'revision', 'partial', 'short', 'shape', 'config', 'json'] as const)(
    'alias groups: fail closed on %s facts/config without touching live',
    async (invalid) => {
      const f = await aliasSetup();
      const before = f.git.head(L);
      if (invalid === 'missing') delete f.options.aliasFacts;
      if (invalid === 'revision') f.options.aliasFacts!.generatorSha = 'c'.repeat(40);
      if (invalid === 'partial')
        f.options.aliasFacts!.items = { 123: f.options.aliasFacts!.items[123]! };
      if (invalid === 'shape')
        f.options.aliasFacts!.items = {
          ...f.options.aliasFacts!.items,
          124: { ...f.options.aliasFacts!.items[124]!, categoryId: undefined as unknown as string },
        };
      if (invalid === 'short') {
        f.options.aliasFacts!.items = {};
        f.options.facts = {};
      }
      if (invalid === 'config') f.change(D, { 'config/alias-groups.json': { version: 2 } });
      if (invalid === 'json') {
        const h = f.git.head(D)!,
          t = f.git.tree(h);
        t['config/alias-groups.json'] = f.git.writeBlob('{');
        f.git.cas(D, h, f.git.commit(h, t, 'Invalid config'));
      }
      await f.request(A);
      await f.pub.run();
      expect(f.log(A)).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('Invalid alias configuration'),
      });
      expect(f.git.head(L)).toBe(before);
      const bundle = f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
      expect(bundle).toHaveProperty(
        'aliasGroups',
        invalid === 'json' ? null : invalid === 'config' ? { version: 2 } : f.config,
      );
    },
  );

  it.each(['beforeS', 'liveRace', 'recovery'] as const)(
    'alias groups: recheck the current config on %s change',
    async (phase) => {
      const f = await aliasSetup();
      await f.request(A, [124], { 124: await publishableHash(f.tooltip, f.aliases()) });
      if (phase === 'beforeS') {
        f.change(D, { 'config/alias-groups.json': { version: 1, groups: {}, rejected: {} } });
        await f.pub.run();
        expect(f.log(A).status).toMatch(/stale|rejected/);
        return;
      }
      const cas = f.git.cas.bind(f.git);
      const atomic = f.git.casMany.bind(f.git);
      let changed = false;
      f.git.cas = (ref, old, next) => {
        cas(ref, old, next);
        if (phase === 'liveRace' && ref === paths(A).candidate && !changed) {
          changed = true;
          f.change(D, { 'config/alias-groups.json': { version: 1, groups: {}, rejected: {} } });
          if (phase === 'liveRace')
            f.change(L, {
              'liveDescriptions.json': { perks: { ...f.live() }, databaseSettings: { race: true } },
            });
        }
      };
      if (phase === 'recovery') {
        f.git.casMany = () => {
          throw new Error('runner crash');
        };
        await expect(f.pub.run()).rejects.toThrow('runner crash');
        f.git.cas = cas;
        f.git.casMany = atomic;
        f.change(D, { 'config/alias-groups.json': { version: 1, groups: {}, rejected: {} } });
      }
      await f.pub.run();
      f.git.cas = cas;
      expect(f.log(A).status).toMatch(/stale|rejected/);
      expect(f.pub.receipt(f.git.head(L)!, A)).toBeUndefined();
      expect(f.pub.read(f.git.tree(f.git.head(D)!), 'config/alias-groups.json')).toEqual({
        version: 1,
        groups: {},
        rejected: {},
      });
      const bundle = f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
      expect(bundle.sourceCommit).toBe(f.git.head(D));
      expect(bundle.aliasGroups).toEqual({ version: 1, groups: {}, rejected: {} });
    },
  );

  function getSeededTemplate(liveBranch: string, options: Options, tooltip: Tooltip) {
    let dir = templateRepos.get(liveBranch);
    if (dir) return dir;
    const liveRef = `refs/heads/${liveBranch}`;
    dir = mkdtempSync(join(tmpdir(), 'publisher-template-'));
    templateRepos.set(liveBranch, dir);
    execFileSync('git', ['init', '--bare', dir], { stdio: 'pipe' });
    execFileSync('git', ['--git-dir', dir, 'config', 'publisher.simulator', 'true']);
    const seedGit = new LocalRepository(dir);
    const seedPub = new Publisher(seedGit, options);
    const initial: Tree = {};
    for (const [p, v] of Object.entries({
      'config/permissions.json': { users: { '1': { login: 'alice', role: 'editor' } } },
      'tooltips/123.json': tooltip,
      'live/pushed.json': {},
    }))
      initial[p] = seedGit.writeBlob(encode(v));
    seedGit.cas(D, undefined, seedGit.commit(undefined, initial, 'Seed data'));
    seedGit.cas(
      liveRef,
      undefined,
      seedGit.commit(
        undefined,
        {
          'liveDescriptions.json': seedGit.writeBlob(
            encode({
              perks: Object.fromEntries(
                [1, 2, 3].map((hash) => [
                  hash,
                  { hash, editor: { en: { main: '', secondary: '' } } },
                ]),
              ),
              databaseSettings: {},
            }),
          ),
        },
        'Seed live',
      ),
    );
    activateGlobalsFixture(seedPub);
    return dir;
  }

  // The 7 old files leave out Clarity's keywords (owner 2026-12-29). Publishing one still counts.
  async function publishKeyword(text: string) {
    const f = await setup();
    f.options.facts[3078132110] = { name: 'Devour', type: 'verbs' };
    const keyword = {
      ...f.tooltip,
      hash: 3078132110,
      text: { en: { ...f.tooltip.text.en!, text } },
    };
    const before = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    f.change(D, { 'tooltips/3078132110.json': keyword });
    const expected = { [keyword.hash]: await publishableHash(keyword) };
    await f.request(A, [keyword.hash], expected);
    await f.pub.run();
    const result = (id: string) =>
      f.pub.read<{ result: { status: string; error?: string } }>(
        f.git.tree(f.git.head(D)!),
        paths(id).log,
      )!.result;
    const live = () =>
      f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    return { ...f, keyword, expected, before, result, live };
  }
  it('publishes a keyword, which only the new file shows, and has nothing left to publish', async () => {
    const f = await publishKeyword('Kills heal you.');
    f.assertDone();
    expect(f.result(A).status).toBe('done');
    const after = f.live();
    expect(after.perks[3078132110]).toMatchObject({ type: 'verbs' });
    const has = (preset: (typeof legacyPresets)[number]) =>
      '3078132110' in JSON.parse(new TextDecoder().decode(buildLegacy(after, preset)));
    expect(legacyPresets.filter(has)).toEqual(['clarityV2']);
    // Review's list of output changes names the keyword, with the new format alone.
    expect(comparePublishImpact(buildLegacy, f.before, after, new Set([3078132110]))).toEqual([
      expect.objectContaining({
        hash: 3078132110,
        dependent: false,
        descriptions: ['clarityV2'],
      }),
    ]);
    await f.request(B, [f.keyword.hash], f.expected);
    await f.pub.run();
    f.assertDone(B);
    expect(f.result(B).status).toBe('unchanged');
    expect(f.live()).toEqual(after);
  });
  it('still refuses a keyword that would show no text', async () => {
    const f = await publishKeyword('enhanced (\nShown.\n)');
    expect(f.result(A)).toMatchObject({
      status: 'rejected',
      error: expect.stringMatching(/TextlessConsumerOutput.*3078132110/),
    });
    expect(f.live()).toEqual(f.before);
  });

  async function setup(liveBranch = 'converter-v2-test') {
    const liveRef = `refs/heads/${liveBranch}`;
    const keys = sharedKeys;
    const publicKey = sharedPublicKey;
    const options: Options = {
      repo: 'test/local',
      dataBranch: 'editor-data',
      liveBranch,
      publicKey,
      keyFingerprint: sharedKeyFingerprint,
      publisherSha: 'a'.repeat(40),
      publisherDigest: 'c'.repeat(64),
      generatorSha: 'b'.repeat(40),
      aliases: {},
      facts: { 123: { name: 'Thing', type: 'perk' } },
      now: () => pushTime,
      runUrl: 'local://fixture',
    };
    const tooltip: Tooltip = {
      hash: 123,
      text: { en: { text: 'reviewed', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'alice' } },
      associated: [],
    };
    const template = getSeededTemplate(liveBranch, options, tooltip);
    const root = mkdtempSync(join(tmpdir(), 'publisher-fixture-'));
    roots.push(root);
    cpSync(template, root, { recursive: true });
    let cache = '';
    if (transport === 'remote') {
      cache = mkdtempSync(join(tmpdir(), 'publisher-cache-'));
      roots.push(cache);
      cpSync(template, cache, { recursive: true });
    }
    const git =
      transport === 'simulator'
        ? new LocalRepository(root)
        : new RemoteRepository(cache, {
            fileUrl: pathToFileURL(root).href,
            liveBranch: liveBranch as 'converter' | 'converter-v2-test',
          });
    const pub = new Publisher(git, options);
    function change(ref: string, files: Record<string, unknown>) {
      const h = git.head(ref)!,
        tree = git.tree(h);
      for (const [p, v] of Object.entries(files)) tree[p] = git.writeBlob(encode(v));
      const c = git.commit(h, tree, 'Save fixture');
      git.cas(ref, h, c);
      return c;
    }
    async function request(
      id = A,
      hashes = [123],
      expected?: Record<string, string>,
      overrides: Partial<PublishPayload> = {},
    ) {
      const payload: PublishPayload = {
        opId: id,
        kind: 'push',
        repo: options.repo,
        dataBranch: options.dataBranch,
        liveBranch: options.liveBranch,
        requester: { id: 1, login: 'alice' },
        createdAt: '2026-11-03T12:00:00.000Z',
        hashes,
        expected: expected ?? { 123: await publishableHash(tooltip, options.aliases) },
        intentDigest: '0'.repeat(64),
        ...overrides,
      };
      payload.intentDigest = await publishIntentDigest(payload);
      const bytes = stableStringify(payload),
        envelope = {
          payload: bytes,
          sig: sign(null, Buffer.from(bytes), keys.privateKey).toString('base64'),
        };
      change(D, { [paths(id).request]: envelope });
      return { payload, envelope };
    }
    function assertDone(id = A) {
      const t = git.tree(git.head(D)!);
      expect(t[paths(id).request]).toBeUndefined();
      const log = pub.read<{
        candidateCommit: string;
        liveCommit: string;
        result: { status: string };
      }>(t, paths(id).log)!;
      expect(log.result.status, JSON.stringify(log.result)).toMatch(/done|unchanged/);
      expect(git.ancestor(log.liveCommit, git.head(liveRef)!)).toBe(true);
      const receipt = pub.receipt(log.candidateCommit, id)!;
      expect(receipt.opId).toBe(id);
      for (const e of receipt.entries) {
        expect(t[`live/tooltips/${e.hash}.json`]).toBe(e.tooltipBlob);
        expect(pub.read<Record<string, string>>(t, 'live/pushed.json')![e.hash]).toBe(e.digest);
      }
      const introduced = git
        .history(git.head(liveRef)!)
        .filter(
          (c, i, all) =>
            git.tree(c)[paths(id).receipt] && (!i || !git.tree(all[i - 1])[paths(id).receipt]),
        );
      expect(introduced).toHaveLength(1);
      expect(Object.keys(t).filter((p) => p === paths(id).log)).toHaveLength(1);
    }
    return {
      upstream: root,
      signingKey: keys.privateKey,
      git,
      pub,
      options,
      tooltip,
      change,
      request,
      assertDone,
      sign: (p: string) => sign(null, Buffer.from(p), keys.privateKey).toString('base64'),
    };
  }

  it('publishes and records exactly the reviewed blobs', async () => {
    const f = await setup();
    await f.request();
    await f.pub.run();
    f.assertDone();
  });

  it.each(['old-engine', 'stale-capability', 'native-engine'] as const)(
    'requires native arrow support in the engine at the target head (%s)',
    async (installed) => {
      const f = await setup();
      const tooltip = {
        ...f.tooltip,
        text: { en: { ...f.tooltip.text.en!, text: '<enhanced/> Reviewed.' } },
      };
      f.change(D, { 'tooltips/123.json': tooltip });
      await f.request(A, [123], { 123: await publishableHash(tooltip, {}) });
      const parent = f.git.head(L)!;
      const pin = f.git.writeBlob(`${'b'.repeat(40)}\n`);
      const oldEngine = f.git.writeBlob('Pre-A5 engine');
      const newEngine = f.git.writeBlob('A5 engine');
      const tree: Tree = {
        ...f.git.tree(parent),
        [exportEnginePath]: installed === 'native-engine' ? newEngine : oldEngine,
        [exportEnginePinPath]: pin,
      };
      if (installed !== 'old-engine')
        tree[exportEngineCapabilitiesPath] = f.git.writeBlob(
          encode({ version: 1, enhancedSymbol: true, engineOid: newEngine, pinOid: pin }),
        );
      const liveBase = f.git.commit(parent, tree, 'Install converter fixture');
      f.git.cas(L, parent, liveBase);

      if (installed === 'native-engine') {
        await f.pub.operation(A);
        f.assertDone();
        const live = f.git.tree(f.git.head(L)!);
        expect(f.git.blob(live['liveDescriptions.json'])).toContain('<enhanced/> Reviewed.');
      } else {
        const refs = new LocalRepository(f.upstream).git(['show-ref']);
        await expect(f.pub.operation(A)).rejects.toThrow(missingEnhancedEngineCapability);
        expect(new LocalRepository(f.upstream).git(['show-ref'])).toBe(refs);
        expect(f.git.head(L)).toBe(liveBase);
        expect(f.git.head(paths(A).candidate)).toBeUndefined();
        const current = f.git.tree(f.git.head(D)!);
        expect(f.pub.read(current, 'live/pushed.json')).toEqual({});
        expect(current[paths(A).log]).toBeUndefined();
      }
    },
  );

  describe('whole-selection publishes', () => {
    const whole = { selection: 'whole' as const };
    it('persists the complete multi-page inspection atomically and refuses a missing page', async () => {
      const f = await setup();
      const before = f.git.head(L)!;
      const parent = f.git.commit(
        before,
        {
          ...f.git.tree(before),
          [exportEnginePinPath]: f.git.writeBlob('a'.repeat(40) + '\n'),
          [exportEnginePath]: f.git.writeBlob(`
          export const buildLegacy = ({perks}) => Buffer.from(JSON.stringify(
            Object.fromEntries(Array.from({length: 81}, (_, i) => [
              i + 300, {name: 'Reader ' + i, descriptions: {en: perks[123]?.editor.en.main || 'old'}},
            ])),
          ));
        `),
        },
        'Install multi-page converter',
      );
      f.git.cas(L, before, parent);
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      await f.pub.operation(A);
      const inspected = f.git.head(D)!;
      const tree = f.git.tree(inspected);
      const first = f.pub.read<{ result: { impact: PublishImpact } }>(tree, paths(A).log)!.result
        .impact;
      const next = f.pub.read<PublishImpact>(tree, publishImpactPagePath(A, 1));
      expect(first).toMatchObject({ page: 0, total: 81 });
      expect(first.rows).toHaveLength(80);
      expect(next).toMatchObject({
        page: 1,
        total: 81,
        approval: first.approval,
        rows: [{ hash: 380 }],
      });
      delete tree[publishImpactPagePath(A, 1)];
      f.git.cas(D, inspected, f.git.commit(inspected, tree, 'Lose inspection page'));
      await f.request(B, [123], undefined, { ...whole, impact: first.approval });
      await f.pub.operation(B);
      expect(log(f, B).result.status).toBe('rejected');
      expect(f.git.head(L)).toBe(parent);
      expect(f.git.head(paths(B).candidate)).toBeUndefined();
    });
    it.each([false, true])(
      'recovers an ordinary request across the PIN switch (materialized=%s)',
      async (materialized) => {
        const f = await setup();
        await f.request(A, [123], undefined, whole);
        const parent = f.git.head(L);
        if (materialized) {
          const atomic = vi.spyOn(f.git, 'casMany').mockImplementationOnce(() => {
            throw new Error('runner crash before LIVE update');
          });
          await expect(f.pub.operation(A)).rejects.toThrow('runner crash');
          atomic.mockRestore();
          expect(f.git.head(paths(A).candidate)).toBeDefined();
        }
        expect(f.git.head(L)).toBe(parent);
        const pin = f.pub.read<{ capabilities: string[] }>(
          f.git.tree(f.git.head(D)!),
          '.publisher/PIN',
        )!;
        f.options.publisherSha = 'd'.repeat(40);
        f.options.publisherDigest = 'e'.repeat(64);
        f.change(D, {
          '.publisher/PIN': {
            ...pin,
            sourceSha: f.options.publisherSha,
            sha256: f.options.publisherDigest,
          },
        });
        await f.pub.operation(A);
        f.assertDone();
        expect(f.pub.receipt(f.git.head(L)!, A)?.publisherSha).toBe(f.options.publisherSha);
      },
    );

    it('closes an unusable converter inspection and leaves later publish requests runnable', async () => {
      const f = await setup();
      const oldLive = f.git.head(L)!;
      const parent = f.git.commit(
        oldLive,
        {
          ...f.git.tree(oldLive),
          [exportEnginePinPath]: f.git.writeBlob('a'.repeat(40) + '\n'),
          [exportEnginePath]: f.git.writeBlob('export const buildLegacy = null'),
        },
        'Install unusable converter',
      );
      f.git.cas(L, oldLive, parent);
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      await f.request(B, [123], undefined, whole);
      await f.pub.operation(A);
      const tree = f.git.tree(f.git.head(D)!);
      expect(tree[paths(A).request]).toBeUndefined();
      expect(f.pub.read(tree, paths(A).log)).toMatchObject({
        result: { status: 'rejected', error: expect.stringContaining('unavailable') },
      });
      expect(f.git.head(L)).toBe(parent);
      expect(f.git.head(paths(A).candidate)).toBeUndefined();
      await f.pub.operation(B);
      f.assertDone(B);
    });
    const row = (hash: number, text: string, f: Awaited<ReturnType<typeof setup>>): Tooltip => {
      f.options.facts[hash] = { name: `Row ${hash}`, type: 'perk' };
      return { ...f.tooltip, hash, text: { en: { ...f.tooltip.text.en!, text } } };
    };
    async function rows(f: Awaited<ReturnType<typeof setup>>, texts: Record<number, string>) {
      const documents = Object.entries(texts).map(([hash, text]) => row(Number(hash), text, f));
      f.change(D, Object.fromEntries(documents.map((d) => [`tooltips/${d.hash}.json`, d])));
      return Object.fromEntries(
        await Promise.all(
          documents.map(async (d) => [d.hash, await publishableHash(d, f.options.aliases)]),
        ),
      ) as Record<string, string>;
    }
    const log = (f: Awaited<ReturnType<typeof setup>>, id = A) =>
      f.pub.read<{
        result: { status: string; held?: { hash: number; code: string; on?: number }[] };
      }>(f.git.tree(f.git.head(D)!), paths(id).log)!;
    const live = (f: Awaited<ReturnType<typeof setup>>) =>
      f.pub.read<Record<string, string>>(f.git.tree(f.git.head(D)!), 'live/pushed.json')!;
    function installMarkupBraces(f: Awaited<ReturnType<typeof setup>>) {
      const pin = f.pub.read<{ capabilities: string[] }>(
        f.git.tree(f.git.head(D)!),
        '.publisher/PIN',
      )!;
      f.change(D, {
        // The Worker's checks (here and inside the runtime) read the version; the runtime the names.
        '.publisher/PIN': {
          ...pin,
          publisherVersion: 1,
          capabilities: [...pin.capabilities, 'markupBraces'],
        },
      });
    }
    function impactEngine(f: Awaited<ReturnType<typeof setup>>, count?: number) {
      const oldLive = f.git.head(L)!;
      const pinOid = f.git.writeBlob('a'.repeat(40) + '\n');
      const engineOid = f.git.writeBlob(
        count
          ? `export const buildLegacy = ({ perks }, preset) => {
              globalThis.impactFixtureConversions?.push(preset);
              return Buffer.from(JSON.stringify(perks[123] ? Object.fromEntries(Array.from({ length: ${count} }, (_, i) => [1000 + i, perks[123]])) : {}));
            };`
          : 'export const buildLegacy = input => Buffer.from(JSON.stringify(input.perks));',
      );
      const parent = f.git.commit(
        oldLive,
        {
          ...f.git.tree(oldLive),
          [exportEnginePinPath]: pinOid,
          [exportEnginePath]: engineOid,
          [exportEngineCapabilitiesPath]: f.git.writeBlob(
            encode({ version: 1, enhancedSymbol: true, elementTags: true, engineOid, pinOid }),
          ),
        },
        'Install impact fixture converter',
      );
      f.git.cas(L, oldLive, parent);
      return parent;
    }
    const inspection = (f: Awaited<ReturnType<typeof setup>>, id = A) =>
      f.pub.read<{ result: { status: string; impact: PublishImpact } }>(
        f.git.tree(f.git.head(D)!),
        paths(id).log,
      )!.result;
    it.each(['converter-v2-test', 'converter'])(
      'publishes native markup only with a bound release on %s',
      async (branch) => {
        const liveRef = `refs/heads/${branch}`;
        const f = await setup(branch);
        const production = branch === 'converter';
        const release = production ? 'production' : 'test';
        f.options.repo = 'Database-Clarity/Live-Clarity-Database';
        const installed = f.pub.read<object>(f.git.tree(f.git.head(D)!), '.publisher/PIN')!;
        const version = (publisherVersion: number) =>
          f.git.tree(f.change(D, { '.publisher/PIN': { ...installed, publisherVersion } }));
        const source = version(production ? 5 : 0);
        const active = version(production ? 6 : 1);
        const oldLive = f.git.head(liveRef)!;
        const tree = f.git.tree(oldLive);
        const engineOid = f.git.writeBlob('export const engine = true;');
        const pinOid = f.git.writeBlob('a'.repeat(40) + '\n');
        const withCapability = (engine: string, released = production) =>
          f.git.commit(
            oldLive,
            {
              ...tree,
              [exportEnginePath]: engine,
              [exportEnginePinPath]: pinOid,
              [exportEngineCapabilitiesPath]: f.git.writeBlob(
                JSON.stringify({
                  version: 1,
                  nativeBaseEnhanced: true,
                  ...(released && { productionPublishHolds: true }),
                  engineOid,
                  pinOid,
                }),
              ),
            },
            'Install native engine capability',
          );
        const parent = withCapability(engineOid);
        expect(f.pub.publishHoldsAt(source, parent)).toBeUndefined();
        expect(f.pub.publishHoldsAt(active, oldLive)).toBeUndefined();
        expect(
          f.pub.publishHoldsAt(active, withCapability(f.git.writeBlob('other engine'))),
        ).toBeUndefined();
        expect(
          new Publisher(f.git, {
            ...f.options,
            liveBranch: production ? 'converter-v2-test' : 'converter',
          }).publishHoldsAt(active, parent),
        ).toBe(production ? 'test' : undefined);
        expect(
          new Publisher(f.git, { ...f.options, repo: 'test/local' }).publishHoldsAt(active, parent),
        ).toBeUndefined();
        if (production)
          expect(f.pub.publishHoldsAt(active, withCapability(engineOid, false))).toBeUndefined();
        expect(f.pub.publishHoldsAt(active, parent)).toBe(release);
        f.git.cas(liveRef, oldLive, parent);
        const texts: Record<number, string> = {
          123: 'Duration: {{10 seconds}{11 seconds}}.',
          124: 'import main from 123',
        };
        if (production) texts[125] = 'Set bonus example.';
        const expected = await rows(f, texts);
        f.options.facts[123].type = 'Weapon Trait';
        f.options.facts[124].type = 'Weapon Trait Enhanced';
        if (production) f.options.facts[125].type = 'Armor Set Bonus';
        await f.request(A, production ? [123, 124, 125] : [123, 124], expected, whole);
        await f.pub.operation(A);
        f.assertDone();
        const committed = f.git.head(liveRef)!;
        const receipt = f.pub.receipt(committed, A)!;
        const mismatched = withCapability(f.git.writeBlob('rolled-back engine'));
        expect(() => f.pub.merge(mismatched, receipt)).toThrow(baseEnhancedPublishMessage);
        const result = f.pub.read<LegacyInput>(f.git.tree(committed), 'liveDescriptions.json')!;
        for (const preset of legacyPresets) {
          const converted = JSON.parse(new TextDecoder().decode(buildLegacy(result, preset)));
          expect(JSON.stringify(converted[123].descriptions.en)).toContain('10 seconds');
          expect(JSON.stringify(converted[123].descriptions.en)).not.toContain('11 seconds');
          expect(JSON.stringify(converted[124].descriptions.en)).toContain('11 seconds');
          expect(JSON.stringify(converted[124].descriptions.en)).not.toContain('10 seconds');
          if (production) {
            if (preset === 'dim' || preset === 'lightGG')
              expect(converted[125]).not.toHaveProperty('type');
            else expect(converted[125].type).toBe('Armor Set Bonus');
            expect(JSON.stringify(converted[125].descriptions.en)).toContain('Set bonus example.');
          }
        }
      },
    );
    it('refuses production set bonuses without a bound release, including receipt replay', async () => {
      const f = await setup('converter');
      f.options.repo = 'Database-Clarity/Live-Clarity-Database';
      const ref = 'refs/heads/converter';
      const source = f.git.tree(f.git.head(D)!);
      const publisherPin = f.pub.read<object>(source, '.publisher/PIN')!;
      f.change(D, { '.publisher/PIN': { ...publisherPin, publisherVersion: 6 } });
      const expected = await rows(f, { 125: 'Reviewed armor bonus.' });
      f.options.facts[125].type = 'Armor Set Bonus';
      const engineOid = f.git.writeBlob('set-bonus fixture engine');
      const pinOid = f.git.writeBlob('c'.repeat(40) + '\n');
      const install = (at: string, released: boolean) =>
        f.git.commit(
          at,
          {
            ...f.git.tree(at),
            [exportEnginePath]: engineOid,
            [exportEnginePinPath]: pinOid,
            [exportEngineCapabilitiesPath]: f.git.writeBlob(
              JSON.stringify({
                version: 1,
                nativeBaseEnhanced: true,
                ...(released && { productionPublishHolds: true }),
                engineOid,
                pinOid,
              }),
            ),
          },
          'Install fixture set-bonus engine',
        );
      const original = f.git.head(ref)!;
      const held = install(original, false);
      f.git.cas(ref, original, held);
      await f.request(A, [125], expected);
      await f.pub.operation(A);
      expect(log(f, A).result).toMatchObject({ status: 'rejected', error: setBonusHoldMessage });
      expect(f.git.head(ref)).toBe(held);
      expect(f.pub.receipt(held, A)).toBeUndefined();

      const released = install(held, true);
      f.git.cas(ref, held, released);
      await f.request(B, [125], expected);
      const interruptRecord = vi
        .spyOn(f.pub, 'record')
        .mockImplementationOnce(async (_opId, receipt, candidate) => {
          if (!receipt || !candidate) throw new Error('Expected a publish candidate');
          expect(() => f.pub.merge(held, receipt)).toThrow(setBonusHoldMessage);
          // Model an already-landed, unrecorded receipt from a publisher that lacked the guard.
          const downgraded = install(released, false);
          f.git.cas(ref, released, downgraded);
          const observed = f.git.commit(
            downgraded,
            {
              ...f.git.tree(downgraded),
              'liveDescriptions.json': f.git.tree(candidate)['liveDescriptions.json'],
              [paths(B).receipt]: f.git.writeBlob(encode({ ...receipt, liveParent: downgraded })),
            },
            'Land a receipt before RECORD with the hold still closed',
          );
          f.git.cas(ref, downgraded, observed);
          throw new Error('Interrupted after LIVE landed');
        });
      await expect(f.pub.operation(B)).rejects.toThrow('Interrupted after LIVE landed');
      interruptRecord.mockRestore();
      const landed = f.git.head(ref)!;
      const data = f.git.head(D)!;
      await expect(f.pub.operation(B)).rejects.toMatchObject({
        message: 'Publication already landed. Operator required to finish RECORD.',
        cause: expect.objectContaining({ message: expect.stringContaining(setBonusHoldMessage) }),
      });
      expect(f.git.head(ref)).toBe(landed);
      expect(f.git.head(D)).toBe(data);
      expect(f.git.tree(data)[paths(B).log]).toBeUndefined();
      expect(f.git.tree(data)[paths(B).request]).toBeDefined();
    });
    it.each([true, false])(
      'stamps a row only for its non-reference changes (reference rule=%s)',
      async (capable) => {
        const f = await setup();
        const docs = [123, 124, 125, 126, 128].map((hash) => ({ ...f.tooltip, hash }));
        f.options.facts = Object.fromEntries([
          ...docs.map(({ hash }) => [hash, { name: `Thing ${hash}`, type: 'perk' }]),
          [127, { name: 'Keyword', type: 'perk' }],
        ]);
        const text = (doc: Tooltip, value: string) => ({
          ...doc,
          text: { en: { ...doc.text.en!, text: value } },
        });
        // Published rows and snapshots carry no references; 127 has no text, so the new
        // reference stays out of every output. 126 has text, so a reference to it is visible.
        const published = docs.map((doc) => text(doc, '<solar/>Scorch'));
        const reference = [{ hash: 127, kind: 'key-context' as const }];
        const [rewrite, edited, plainEdit, referenceOnly, visibleOnly] = published;
        // 123: an equivalent text rewrite whose marker is already current, plus a reference.
        const tagged = text(rewrite!, '<solar Scorch />');
        const current = [
          { ...tagged, associated: reference },
          { ...text(edited!, 'authored edit'), associated: reference },
          text(plainEdit!, 'authored edit'),
          { ...referenceOnly!, associated: reference },
          { ...visibleOnly!, associated: [{ hash: 126, kind: 'related' as const }] },
        ];
        const parent = f.git.head(L)!;
        const live = f.git.tree(parent);
        live[exportEnginePath] = f.git.writeBlob('fixture converter runtime');
        live[exportEnginePinPath] = f.git.writeBlob('fixture converter source');
        live[exportEngineCapabilitiesPath] = f.git.writeBlob(
          JSON.stringify({
            version: 1,
            dormantAssociations: true,
            elementTags: true,
            engineOid: live[exportEnginePath],
            pinOid: live[exportEnginePinPath],
          }),
        );
        f.git.cas(
          L,
          parent,
          f.git.commit(parent, live, 'Install reference-capable fixture engine'),
        );
        const baseline = f.pub.read<LegacyInput>(
          f.git.tree(f.git.head(L)!),
          'liveDescriptions.json',
        )!;
        const historical = published.map((doc) => ({
          ...doc,
          legacy: { lastUpload: pushTime - 1000, uploadedBy: 'original' },
        }));
        f.change(L, {
          'liveDescriptions.json': {
            ...baseline,
            perks: { ...baseline.perks, ...exportLegacy(historical, pushTime, f.options.facts) },
          },
        });
        const pin = f.pub.read<{ capabilities: string[] }>(
          f.git.tree(f.git.head(D)!),
          '.publisher/PIN',
        )!;
        f.change(D, {
          '.publisher/PIN': {
            ...pin,
            publisherVersion: 1,
            capabilities: [
              ...pin.capabilities,
              'elementTags',
              'aliasUploadStampV1',
              'dormantAssociationsV1',
              ...(capable ? ['referenceUploadStampV1'] : []),
            ],
          },
          'live/pushed.json': {
            123: await publishableHash(tagged),
            ...Object.fromEntries(
              await Promise.all(
                published.slice(1).map(async (doc) => [doc.hash, await publishableHash(doc)]),
              ),
            ),
          },
          ...Object.fromEntries(published.map((doc) => [`live/tooltips/${doc.hash}.json`, doc])),
          ...Object.fromEntries(current.map((doc) => [`tooltips/${doc.hash}.json`, doc])),
          'tooltips/127.json': { ...f.tooltip, hash: 127, text: {} },
          // The published snapshots belong to the current LIVE parent.
          [translationRootsPath]: {
            destination: f.options.liveBranch,
            liveCommit: f.git.head(L)!,
            roots: {},
          },
        });
        const hashes = current.map(({ hash }) => hash);
        const expected = Object.fromEntries(
          await Promise.all(current.map(async (doc) => [doc.hash, await publishableHash(doc)])),
        );
        await f.request(A, hashes, expected, whole);
        await f.pub.operation(A);
        f.assertDone(A);
        const landed = f.git.head(L)!;
        // A held reference change (128) stamps in the merge, where its reference becomes visible.
        expect(f.pub.receipt(landed, A)?.changed).toEqual(capable ? [124, 125] : hashes);
        const { perks } = f.pub.read<LegacyInput>(f.git.tree(landed), 'liveDescriptions.json')!;
        const kept = { lastUpload: pushTime - 1000, uploadedBy: 'original' };
        const stamped = { lastUpload: pushTime, uploadedBy: 'alice' };
        expect(perks[123]).toMatchObject(capable ? kept : stamped);
        expect(perks[124]).toMatchObject(stamped);
        expect(perks[125]).toMatchObject(stamped);
        // Unchanged text with a dormant reference keeps its stamp under either rule (AC3).
        expect(perks[126]).toMatchObject(kept);
        expect(perks[128]).toMatchObject({ ...stamped, associated: [126] });
        for (const hash of [123, 124, 125, 126])
          expect(perks[hash]).not.toHaveProperty('associated');
      },
    );
    it.each([false, true])(
      'publishes element tags only to an engine that reads them (declared=%s)',
      async (declared) => {
        const f = await setup();
        const saved = structuredClone(f.tooltip);
        saved.text.en!.text = 'Gain <arc/><arc Jolt /> and <prismatic Transcendence />.';
        const published = structuredClone(saved);
        published.text.en!.text = 'Gain <arc/><arc/>Jolt and <prismatic/>Transcendence.';
        // The published row and its marker are from before tags were kept.
        const digest = await publishableHash(saved);
        expect(digest).toBe(await publishableHash(published));
        const parent = f.git.head(L)!;
        const live = f.git.tree(parent);
        live[exportEnginePath] = f.git.writeBlob('fixture converter runtime');
        live[exportEnginePinPath] = f.git.writeBlob('fixture converter source');
        live[exportEngineCapabilitiesPath] = f.git.writeBlob(
          JSON.stringify({
            version: 1,
            enhancedSymbol: true,
            ...(declared ? { elementTags: true } : {}),
            engineOid: live[exportEnginePath],
            pinOid: live[exportEnginePinPath],
          }),
        );
        f.git.cas(L, parent, f.git.commit(parent, live, 'Install fixture engine'));
        const input = () =>
          f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
        const historical = {
          ...published,
          legacy: { lastUpload: pushTime - 1000, uploadedBy: 'original' },
        };
        const baseline = input();
        f.change(L, {
          'liveDescriptions.json': {
            ...baseline,
            perks: { ...baseline.perks, ...exportLegacy([historical], pushTime, f.options.facts) },
          },
        });
        const pin = f.pub.read<{ capabilities: string[] }>(
          f.git.tree(f.git.head(D)!),
          '.publisher/PIN',
        )!;
        f.change(D, {
          '.publisher/PIN': {
            ...pin,
            publisherVersion: 1,
            capabilities: [...pin.capabilities, 'aliasUploadStampV1'],
          },
          'tooltips/123.json': saved,
          'live/tooltips/123.json': published,
          'live/pushed.json': { 123: digest },
          [translationRootsPath]: {
            destination: f.options.liveBranch,
            liveCommit: f.git.head(L)!,
            roots: {},
          },
        });
        const files = () =>
          legacyPresets.map((preset) => Buffer.from(buildLegacy(input(), preset)).toString());
        const head = f.git.head(L)!;
        const before = files();
        await f.request(A, [123], { 123: digest }, { selection: 'whole' });
        await f.pub.run();
        const row = input().perks[123] as LegacyEntry;
        if (declared) {
          f.assertDone(A);
          expect(row.editor.en!.main).toBe(saved.text.en!.text);
        } else {
          expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
            result: {
              status: 'rejected',
              error: expect.stringContaining(missingElementTagsEngineCapability),
            },
          });
          expect(f.git.head(L)).toBe(head);
          expect(row.editor.en!.main).toBe(published.text.en!.text);
        }
        // The legacy files and the upload date stay, whichever form the row has.
        expect(files()).toEqual(before);
        expect(row).toMatchObject({ lastUpload: pushTime - 1000, uploadedBy: 'original' });
      },
    );
    it('keeps alias-only stamps while previewing and publishing real edits and uncertain history', async () => {
      const f = await setup();
      f.tooltip.text.en!.text = '<solar Scorch />';
      const docs = [123, 124, 125, 126].map((hash) => ({ ...f.tooltip, hash }));
      const marker = await publishableHash(f.tooltip);
      const historicalMarker = await legacyPublishableHash(f.tooltip);
      expect(historicalMarker).not.toBe(marker);
      const [unchanged, edited, noSnapshot, unknown] = docs;
      const candidate = {
        ...edited!,
        text: { en: { ...edited!.text.en!, text: 'authored edit' } },
      };
      f.options.facts = Object.fromEntries(
        docs.map(({ hash }) => [hash, { name: `Thing ${hash}`, type: 'perk' }]),
      );
      f.options.aliases = Object.fromEntries(
        docs.map(({ hash }) => [hash + 1000, { to: hash, kind: 'sandbox' }]),
      );
      const baseline = f.pub.read<LegacyInput>(
        f.git.tree(f.git.head(L)!),
        'liveDescriptions.json',
      )!;
      const historical = docs.map((doc) => ({
        ...doc,
        legacy: { lastUpload: pushTime - 1000, uploadedBy: 'original' },
      }));
      f.change(L, {
        'liveDescriptions.json': {
          ...baseline,
          perks: { ...baseline.perks, ...exportLegacy(historical, pushTime, f.options.facts) },
        },
      });
      const pin = f.pub.read<{ capabilities: string[] }>(
        f.git.tree(f.git.head(D)!),
        '.publisher/PIN',
      )!;
      f.change(D, {
        '.publisher/PIN': {
          ...pin,
          publisherVersion: 1,
          capabilities: [...pin.capabilities, 'elementTags', 'aliasUploadStampV1'],
        },
        'live/pushed.json': {
          123: historicalMarker,
          124: marker,
          125: marker,
          126: 'f'.repeat(64),
        },
        'live/tooltips/123.json': unchanged,
        'live/tooltips/124.json': edited,
        'tooltips/123.json': unchanged,
        'tooltips/124.json': candidate,
        'tooltips/125.json': noSnapshot,
        'tooltips/126.json': unknown,
      });
      const parent = impactEngine(f);
      const current = [unchanged!, candidate, noSnapshot!, unknown!];
      const hashes = current.map(({ hash }) => hash);
      const expected = Object.fromEntries(
        await Promise.all(
          current.map(async (doc) => [doc.hash, await publishableHash(doc, f.options.aliases)]),
        ),
      );

      const merge = vi.spyOn(f.pub, 'merge');
      await f.request(A, hashes, expected, { ...whole, impact: 'inspect' });
      await f.pub.operation(A);
      expect(f.git.head(L)).toBe(parent);
      const preview = merge.mock.results.at(-1)?.value.bytes;
      const { impact } = inspection(f);
      expect(impact.partial).toBeUndefined();
      const generated = impact.rows.flatMap((row) => ('hash' in row ? [row.hash] : []));
      expect(generated).toEqual(expect.arrayContaining([124, 1123, 1124, 1125, 1126]));
      await f.request(B, hashes, expected, { ...whole, impact: impact.approval });
      await f.pub.operation(B);
      f.assertDone(B);
      const landed = f.git.head(L)!;
      expect(f.pub.receipt(landed, B)?.changed).toEqual([124, 126]);
      const bytes = f.git.blob(f.git.tree(landed)['liveDescriptions.json']);
      expect(bytes).toBe(preview);
      const { perks } = JSON.parse(bytes);
      for (const hash of hashes) {
        expect(perks[hash]).toMatchObject(
          hash === 123 || hash === 125
            ? { lastUpload: pushTime - 1000, uploadedBy: 'original' }
            : { lastUpload: pushTime, uploadedBy: 'alice' },
        );
        expect(perks[hash + 1000]).toMatchObject({ aliasOf: hash, aliasKind: 'sandbox' });
      }
      expect(perks[124].editor.en.main).toBe('authored edit');
    });
    it.each([false, true])(
      'inspects without publication and binds confirmation (stale=%s)',
      async (stale) => {
        const f = await setup();
        // The exact deployed converter runs in the retained real-data replay. Here its
        // module boundary stays disposable and deterministic so this test can run in CI.
        const parent = impactEngine(f);
        await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
        await f.pub.operation(A);
        expect(f.git.head(L)).toBe(parent);
        expect(f.git.head(paths(A).candidate)).toBeUndefined();
        expect(live(f)).toEqual({});
        const data = f.git.tree(f.git.head(D)!);
        expect(data['live/tooltips/123.json']).toBeUndefined();
        const preview = inspection(f);
        expect(preview).toMatchObject({
          status: 'done',
          impact: { total: 1, rows: [{ hash: 123, dependent: false }] },
        });
        if (stale) f.change(D, { 'notes.json': { changed: true } });
        await f.request(B, [123], undefined, {
          ...whole,
          impact: preview.impact.approval,
        });
        await f.pub.operation(B);
        if (stale) {
          expect(log(f, B).result.status).toBe('rejected');
          expect(f.git.head(L)).toBe(parent);
          expect(f.git.head(paths(B).candidate)).toBeUndefined();
          expect(live(f)).toEqual({});
        } else f.assertDone(B);
      },
    );
    it.each([false, true])(
      'binds a partial impact to the kept and held rows (stale=%s)',
      async (stale) => {
        const f = await setup();
        const parent = impactEngine(f);
        const expected = await rows(f, {
          123: 'kept',
          456: 'reviewed',
          789: 'import main from 456',
        });
        const hashes = [123, 456, 789];
        f.change(D, { 'tooltips/456.json': row(456, 'edited after review', f) });
        await f.request(A, hashes, expected, { ...whole, impact: 'inspect' });
        await f.pub.operation(A);
        const preview = inspection(f);
        expect(preview).toMatchObject({
          status: 'done',
          impact: {
            partial: { kept: 1, held: 2 },
            total: 4,
            rows: [
              { disposition: 'held', id: '456', reason: 'Saved text changed after review.' },
              {
                disposition: 'held',
                id: '789',
                reason: 'Publishes together with held tooltip 456.',
              },
              { disposition: 'kept', id: '123' },
              { hash: 123, dependent: false },
            ],
          },
        });
        expect(f.git.head(L)).toBe(parent);
        expect(live(f)).toEqual({});
        if (stale) f.change(D, { 'tooltips/456.json': row(456, 'reviewed', f) });
        await f.request(B, hashes, expected, { ...whole, impact: preview.impact.approval });
        await f.pub.operation(B);
        if (stale) {
          expect(log(f, B).result.status).toBe('rejected');
          expect(f.git.head(L)).toBe(parent);
          expect(live(f)).toEqual({});
        } else {
          f.assertDone(B);
          expect(log(f, B).result.held?.map(({ hash }) => hash)).toEqual([456, 789]);
          expect(Object.keys(live(f))).toEqual(['123']);
        }
      },
    );
    it('reports an all-held impact without approving a publish', async () => {
      const f = await setup();
      const parent = f.git.head(L);
      const expected = await rows(f, { 123: 'reviewed' });
      f.change(D, { 'tooltips/123.json': row(123, 'edited after review', f) });
      await f.request(A, [123], expected, { ...whole, impact: 'inspect' });
      await f.pub.operation(A);
      const preview = inspection(f);
      expect(preview).toMatchObject({
        status: 'done',
        impact: {
          partial: { kept: 0, held: 1 },
          rows: [{ disposition: 'held', id: '123', reason: 'Saved text changed after review.' }],
        },
      });
      await f.request(B, [123], expected, { ...whole, impact: preview.impact.approval });
      await f.pub.operation(B);
      expect(log(f, B).result.status).toBe('rejected');
      expect(f.git.head(L)).toBe(parent);
      expect(live(f)).toEqual({});
    });
    it.each([false, true])(
      'verifies persisted rows before publishing a paged impact (tampered=%s)',
      async (tampered) => {
        const f = await setup();
        const parent = impactEngine(f, 81);
        await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
        await f.pub.operation(A);
        const preview = inspection(f);
        expect(preview).toMatchObject({ status: 'done', impact: { total: 81 } });
        const path = publishImpactPagePath(A, 1);
        const page = f.pub.read<PublishImpact>(f.git.tree(f.git.head(D)!), path)!;
        expect(page.rows).toMatchObject([{ hash: 1080 }]);
        if (tampered) f.change(D, { [path]: { ...page, rows: [preview.impact.rows[0]] } });
        await f.request(B, [123], undefined, { ...whole, impact: preview.impact.approval });
        await f.pub.operation(B);
        if (tampered) {
          expect(log(f, B).result.status).toBe('rejected');
          expect(f.git.head(L)).toBe(parent);
          expect(live(f)).toEqual({});
        } else f.assertDone(B);
      },
    );
    it('resumes a checkpointed impact with all pages beyond the old bound', async () => {
      const f = await setup();
      const parent = impactEngine(f, 4001);
      const conversions: string[] = [];
      vi.stubGlobal('impactFixtureConversions', conversions);
      // Each consumer (two conversions) takes the ten seconds after which progress is stored.
      f.options.now = () => pushTime + conversions.length * 5_000;
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      const original = f.git.cas.bind(f.git);
      let checkpoints = 0;
      let compared = 0;
      let interruptedComparison = false;
      const page = publishImpactPagePath(A, 1);
      const fail = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
        if (ref === D && next) {
          const progress = f.pub.read<{ pages: number; compared?: number }>(
            f.git.tree(next),
            publishImpactProgressPath(A),
          );
          if (progress?.compared) {
            if (!interruptedComparison && progress.compared === 2 * 4001) {
              interruptedComparison = true;
              throw new Error('Interrupted comparison checkpoint');
            }
            compared = progress.compared;
          }
          if (progress?.pages) {
            checkpoints += 1;
            if (checkpoints === 2) throw new Error('Interrupted page write');
          }
        }
        return original(ref, old, next);
      });
      await expect(f.pub.operation(A)).rejects.toThrow(
        'Impact comparison checkpoint could not be saved',
      );
      const comparing = f.git.tree(f.git.head(D)!);
      expect(comparing[paths(A).log]).toBeUndefined();
      expect(f.pub.read(comparing, publishImpactProgressPath(A))).toMatchObject({ compared: 4001 });
      expect(conversions).toEqual(legacyPresets.slice(0, 2).flatMap((preset) => [preset, preset]));
      const restarted = () =>
        new Publisher(f.git, { ...f.options, now: () => f.options.now() + 5_000 });
      await expect(restarted().operation(A)).rejects.toThrow('Interrupted page write');
      const interrupted = f.git.tree(f.git.head(D)!);
      expect(interrupted[paths(A).log]).toBeUndefined();
      expect(interrupted[page]).toBeDefined();
      expect(compared).toBe(8 * 4001);
      expect(conversions.slice(4)).toEqual(
        legacyPresets.slice(1).flatMap((preset) => [preset, preset]),
      );
      const beforePageRetry = conversions.length;
      fail.mockClear();
      await restarted().operation(A);
      expect(conversions).toHaveLength(beforePageRetry);
      expect(checkpoints).toBe(3);
      fail.mockRestore();
      const preview = inspection(f);
      expect(preview).toMatchObject({ status: 'done', impact: { total: 4001 } });
      const final = f.git.tree(f.git.head(D)!);
      expect(final[page]).toBe(interrupted[page]);
      expect(final[publishImpactProgressPath(A)]).toBeUndefined();
      expect(Object.keys(final).some((path) => path.startsWith('publish/impact-work/'))).toBe(
        false,
      );
      expect(f.pub.read(final, publishImpactPagePath(A, 50))).toMatchObject({
        rows: [{ hash: 5000 }],
      });
      expect(f.git.head(L)).toBe(parent);
      expect(live(f)).toEqual({});
      await f.request(B, [123], undefined, { ...whole, impact: preview.impact.approval });
      await f.pub.operation(B);
      f.assertDone(B);
    });
    it('does not resume impact comparison from a changed authored snapshot', async () => {
      const f = await setup();
      const parent = impactEngine(f, 81);
      const conversions: string[] = [];
      vi.stubGlobal('impactFixtureConversions', conversions);
      // Each consumer (two conversions) takes the ten seconds after which progress is stored.
      f.options.now = () => pushTime + conversions.length * 5_000;
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      const original = f.git.cas.bind(f.git);
      const fail = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
        if (ref === D && next) {
          const progress = f.pub.read<{ compared?: number }>(
            f.git.tree(next),
            publishImpactProgressPath(A),
          );
          if (progress?.compared === 162) throw new Error('Interrupted comparison checkpoint');
        }
        return original(ref, old, next);
      });
      await expect(f.pub.operation(A)).rejects.toThrow(
        'Impact comparison checkpoint could not be saved',
      );
      fail.mockRestore();
      const oldProgress = f.pub.read<{ scope: string }>(
        f.git.tree(f.git.head(D)!),
        publishImpactProgressPath(A),
      );
      f.change(D, { 'notes.json': { changed: true } });
      const progressScopes: string[] = [];
      const writes = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
        if (ref === D && next) {
          const progress = f.pub.read<{ scope: string }>(
            f.git.tree(next),
            publishImpactProgressPath(A),
          );
          if (progress) progressScopes.push(progress.scope);
        }
        return original(ref, old, next);
      });
      await new Publisher(f.git, f.options).operation(A);
      writes.mockRestore();
      expect(conversions.slice(4)).toEqual(legacyPresets.flatMap((preset) => [preset, preset]));
      expect(progressScopes[0]).not.toBe(oldProgress?.scope);
      expect(inspection(f)).toMatchObject({ status: 'done', impact: { total: 81 } });
      expect(f.git.head(L)).toBe(parent);
    });
    it('stores no progress for a comparison under ten seconds', async () => {
      const f = await setup();
      impactEngine(f, 81);
      const conversions: string[] = [];
      vi.stubGlobal('impactFixtureConversions', conversions);
      // The last consumer ends one millisecond before the ten seconds.
      f.options.now = () => pushTime + Math.floor((conversions.length * 9_999) / 16);
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      const requested = f.git.head(D)!;
      await f.pub.operation(A);
      expect(conversions).toHaveLength(2 * legacyPresets.length);
      expect(inspection(f)).toMatchObject({ status: 'done', impact: { total: 81 } });
      // Its record is the only commit.
      const recorded = f.git.head(D)!;
      expect(f.git.history(recorded).at(-2)).toBe(requested);
    });
    it('stores every consumer compared so far with the first progress after ten seconds', async () => {
      const f = await setup();
      impactEngine(f, 81);
      const conversions: string[] = [];
      vi.stubGlobal('impactFixtureConversions', conversions);
      // Four seconds each: the third consumer is the first one after ten seconds.
      f.options.now = () => pushTime + conversions.length * 2_000;
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      const original = f.git.cas.bind(f.git);
      const compared: number[] = [];
      const fail = vi.spyOn(f.git, 'cas').mockImplementation((ref, old, next) => {
        const progress =
          ref === D && next
            ? f.pub.read<{ compared: number }>(f.git.tree(next), publishImpactProgressPath(A))
            : undefined;
        if (progress?.compared === 5 * 81) throw new Error('Interrupted comparison checkpoint');
        if (progress) compared.push(progress.compared);
        return original(ref, old, next);
      });
      await expect(f.pub.operation(A)).rejects.toThrow(
        'Impact comparison checkpoint could not be saved',
      );
      fail.mockRestore();
      expect(compared).toEqual([3 * 81, 4 * 81]);
      const before = conversions.length;
      await new Publisher(f.git, f.options).operation(A);
      expect(conversions.slice(before)).toEqual(
        legacyPresets.slice(4).flatMap((preset) => [preset, preset]),
      );
      expect(inspection(f)).toMatchObject({ status: 'done', impact: { total: 81 } });
    });
    it.each(['changed', 'answered'])(
      'notices a request that was %s during a comparison without progress',
      async (event) => {
        const f = await setup();
        impactEngine(f, 81);
        const conversions: string[] = [];
        vi.stubGlobal('impactFixtureConversions', conversions);
        await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
        const answer = { result: { status: 'cancelled' } };
        let head = '';
        conversions.push = (...presets) => {
          if (!conversions.length)
            head = f.change(
              D,
              event === 'changed'
                ? { [paths(A).request]: { payload: 'other', sig: 'other' } }
                : { [paths(A).log]: answer },
            );
          return Array.prototype.push.apply(conversions, presets);
        };
        const run = f.pub.operation(A);
        if (event === 'changed')
          await expect(run).rejects.toThrow('Impact comparison checkpoint could not be saved');
        else await run;
        expect(conversions).toHaveLength(2 * legacyPresets.length);
        expect(f.git.head(D)).toBe(head);
      },
    );
    it('assembles a staged selection as a single inspected and approved publish', async () => {
      const f = await setup();
      const parent = impactEngine(f);
      const rows = [
        { hash: 123, expected: await publishableHash(f.tooltip, f.options.aliases) },
        ...Array.from({ length: 1000 }, (_, i) => ({ hash: i + 2000, expected: 'a'.repeat(64) })),
      ];
      const parts = Array.from(
        { length: Math.ceil(rows.length / publishSelectionPartSize) },
        (_, i) => rows.slice(i * publishSelectionPartSize, (i + 1) * publishSelectionPartSize),
      );
      const root = await publishContentDigest(await Promise.all(parts.map(publishContentDigest)));
      async function stage(opId: string, impact: NonNullable<PublishPayload['impact']>) {
        const intent = {
          opId,
          kind: 'push',
          repo: f.options.repo,
          dataBranch: f.options.dataBranch,
          liveBranch: f.options.liveBranch,
          requester: { id: 1, login: 'alice' },
          impact,
          staged: { parts: parts.length, root, tooltips: rows.length, globals: 0 },
        };
        const payload = stableStringify({
          ...intent,
          createdAt: '2026-11-03T12:00:00.000Z',
          intentDigest: await publishContentDigest(intent),
        });
        f.change(D, {
          ...Object.fromEntries(
            parts.map((part, i) => [publishSelectionPartPath(1, opId, i), part]),
          ),
          [paths(opId).request]: { payload, sig: f.sign(payload) },
        });
      }
      await stage(A, 'inspect');
      await f.pub.operation(A);
      const preview = inspection(f);
      expect(preview).toMatchObject({
        status: 'done',
        impact: { partial: { kept: 1, held: 1000 } },
      });
      expect(f.git.head(L)).toBe(parent);
      const tampered = `${B.slice(0, -1)}3`;
      await stage(tampered, preview.impact.approval);
      f.change(D, {
        [publishSelectionPartPath(1, tampered, 0)]: [
          { ...parts[0][0], expected: 'b'.repeat(64) },
          ...parts[0].slice(1),
        ],
      });
      await f.pub.operation(tampered);
      expect(log(f, tampered).result).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('Staged publish selection digest mismatch'),
      });
      expect(f.git.head(L)).toBe(parent);
      await stage(B, preview.impact.approval);
      await f.pub.operation(B);
      f.assertDone(B);
      expect(Object.keys(live(f))).toEqual(['123']);
    });
    it('recovers a landed impact approval after the installed publisher changes', async () => {
      const f = await setup();
      const base = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
      f.change(L, {
        'liveDescriptions.json': {
          ...base,
          perks: { ...base.perks, ...exportLegacy([f.tooltip], pushTime - 1000, f.options.facts) },
        },
      });
      f.change(D, {
        'live/pushed.json': { 123: await publishableHash(f.tooltip) },
        'live/tooltips/123.json': f.tooltip,
      });
      f.options.aliases = { 456: { to: 123, kind: 'sandbox' } };
      const parent = impactEngine(f);
      await f.request(A, [123], undefined, { ...whole, impact: 'inspect' });
      await f.pub.operation(A);
      await f.request(B, [123], undefined, { ...whole, impact: inspection(f).impact.approval });
      const write = vi
        .spyOn(f.pub, 'record')
        .mockImplementationOnce(async (_opId, receipt, candidate) => {
          expect(receipt).toBeDefined();
          f.git.cas(L, parent, candidate!);
          throw new Error('Record interrupted after LIVE landed');
        });
      await expect(f.pub.operation(B)).rejects.toThrow('Record interrupted after LIVE landed');
      write.mockRestore();
      const pin = f.pub.read<{ sourceSha: string; sha256: string; capabilities: string[] }>(
        f.git.tree(f.git.head(D)!),
        '.publisher/PIN',
      )!;
      const landed = f.git.head(L);
      expect(f.pub.receipt(landed!, B)?.changed).toEqual([123]);
      const repin = {
        ...pin,
        sourceSha: 'b'.repeat(40),
        sha256: 'c'.repeat(64),
        capabilities: [...pin.capabilities, 'aliasUploadStampV1'],
      };
      f.change(D, { '.publisher/PIN': repin });
      await new Publisher(f.git, {
        ...f.options,
        publisherSha: repin.sourceSha,
        publisherDigest: repin.sha256,
      }).operation(B);
      f.assertDone(B);
      expect(f.git.head(L)).toBe(landed);
    });
    const entry = (opId = A) => ({
      opId,
      createdAt: '2026-11-03T12:00:00.000Z',
      rows: 3,
      globals: 0,
      status: 'pending',
      held: 0,
      updatedAt: '2026-11-03T12:00:00.000Z',
    });

    it.each([
      ['whole', enhancedPublishPairs[0]],
      [undefined, enhancedPublishPairs[1]],
    ] as const)(
      'records an alias-only pair refusal for the initiating account without publishing (%s, %j)',
      async (selection, pair) => {
        const f = await setup();
        const { base, enhanced } = pair;
        const worker = new Fixture(await makePrivateKey());
        worker.env.PUBLISH_SIGNING_KEY = f.signingKey
          .export({ type: 'pkcs8', format: 'pem' })
          .toString();
        f.options.repo = `${worker.env.GITHUB_OWNER}/${worker.env.GITHUB_REPO}`;
        const now = [...A.slice(0, 10)].reduce(
          (time, digit) => time * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(digit),
          0,
        );
        vi.useFakeTimers({ toFake: ['Date'], now });
        f.options.now = () => now;
        f.options.aliases[200] = { to: enhanced, kind: 'sandbox' };
        const expected = await rows(f, {
          [base]: `Base\n\n${pair.movedBlock}`,
          [enhanced]: `import main from ${base}`,
        });
        const enhancedPath = `live/tooltips/${enhanced}.json`;
        f.change(D, { [enhancedPath]: row(enhanced, 'separate', f) });
        const source = f.git.tree(f.git.head(D)!);
        const pin = f.pub.read<{ capabilities: string[] }>(source, '.publisher/PIN')!;
        worker.moveData({
          [globalsInPlacePath]: f.pub.read(source, globalsInPlacePath),
          '.publisher/PIN': {
            ...pin,
            publisherVersion: 1,
            capabilities: [...pin.capabilities, 'wholeSelectionV1'],
          },
        });
        const endpoint = `/publish?contract=${globalsInPlacePublishContract}`;
        const body = { opId: A, hashes: [200], expected: { 200: expected[enhanced]! }, selection };
        const enabled = publisherConfig.enabled;
        publisherConfig.enabled = true;
        try {
          const admitted = await worker.request(endpoint, 'POST', body);
          expect(admitted.status, await admitted.clone().text()).toBe(202);
          const account = worker.current()['publish/accounts/1.json'];
          f.change(D, {
            [paths(A).request]: worker.current()[paths(A).request],
            ...(account ? { 'publish/accounts/1.json': account } : {}),
          });
          const before = f.git.head(L);
          await f.pub.run();
          expect(f.git.head(L)).toBe(before);
          const reason = enhancedPairPublishMessage(pair);
          const held = [{ hash: enhanced, code: 'refused', reason }];
          expect(log(f).result).toMatchObject({
            status: 'rejected',
            error: `ConsumerOutputRejected: ${reason}`,
            held,
          });
          const tree = f.git.tree(f.git.head(D)!);
          expect(tree[paths(A).request]).toBeUndefined();
          worker.moveData({
            [paths(A).request]: undefined,
            [paths(A).log]: f.pub.read(tree, paths(A).log),
            'publish/accounts/1.json': f.pub.read(tree, 'publish/accounts/1.json'),
          });
          const mine = await worker.request('/publish/mine');
          expect(await mine.json()).toMatchObject({
            entries: [{ opId: A, rows: 1, status: 'rejected', held: 1 }],
          });
          const status = await worker.request(`/publish/status?opId=${A}`);
          expect(await status.json()).toEqual({
            operations: [{ opId: A, status: 'rejected', held }],
          });
          const replay = await worker.request(endpoint, 'POST', body);
          expect(await replay.json()).toMatchObject({
            result: { status: 'rejected', error: `ConsumerOutputRejected: ${reason}` },
          });
        } finally {
          publisherConfig.enabled = enabled;
          vi.unstubAllGlobals();
        }
      },
    );

    it('holds the base with a comment-edited moved block when the enhanced import changes after review', async () => {
      const f = await setup();
      installMarkupBraces(f);
      const pair = enhancedPublishPairs[1];
      const { base, enhanced } = pair;
      const expected = await rows(f, {
        123: 'unrelated',
        [base]: `Base\n\n${pair.movedBlock.replace('//Enhanced Version\n', '')}`,
        [enhanced]: `import main from ${base}`,
      });
      f.change(D, { [`live/tooltips/${enhanced}.json`]: row(enhanced, 'separate', f) });
      await f.request(A, [123, base, enhanced], expected, whole);
      f.change(D, { [`tooltips/${enhanced}.json`]: row(enhanced, 'edited after review', f) });
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        { hash: enhanced, code: 'changed', reason: 'Saved text changed after review.' },
        { hash: base, code: 'dependency', reason: enhancedPairPublishMessage(pair), on: enhanced },
      ]);
      expect(Object.keys(live(f))).toEqual(['123']);
    });

    it.each([
      ['whole', 'base', false],
      ['whole', 'enhanced', false],
      [undefined, 'base', false],
      [undefined, 'enhanced', false],
      ['whole', 'base', true],
      ['whole', 'enhanced', true],
    ] as const)(
      'rejects a %s request when only the %s switches English with unrelated English bytes changed: %s',
      async (selection, switched, changedBytes) => {
        const f = await setup();
        const pair = enhancedPublishPairs[0];
        const { base, enhanced } = pair;
        const originalBase = row(base, 'Base', f);
        const originalEnhanced = row(enhanced, 'Separate enhanced', f);
        const edited = switched === 'base' ? originalEnhanced : originalBase;
        const translated = {
          ...edited,
          text: {
            en: {
              ...edited.text.en!,
              text: changedBytes ? edited.text.en!.text + '\n' : edited.text.en!.text,
            },
            de: { ...edited.text.en!, text: 'Probe' },
          },
        };
        const merged =
          switched === 'base'
            ? row(base, `Base\n\n${pair.movedBlock}`, f)
            : row(enhanced, `import main from ${base}`, f);
        f.change(D, {
          [`live/tooltips/${base}.json`]: originalBase,
          [`live/tooltips/${enhanced}.json`]: originalEnhanced,
          [`tooltips/${merged.hash}.json`]: merged,
          [`tooltips/${translated.hash}.json`]: translated,
        });
        await f.request(
          A,
          [base, enhanced],
          {
            [merged.hash]: await publishableHash(merged, f.options.aliases),
            [translated.hash]: await publishableHash(translated, f.options.aliases),
          },
          { selection },
        );
        const before = f.git.head(L);
        await f.pub.run();
        expect(f.git.head(L)).toBe(before);
        expect(log(f).result).toMatchObject({
          status: 'rejected',
          error: `ConsumerOutputRejected: ${enhancedPairPublishMessage(pair)}`,
        });
      },
    );

    it.each(enhancedPublishPairs)(
      'inspects and publishes the $name switch, then accepts a later base-only edit',
      async ({ base, enhanced, movedBlock }) => {
        const f = await setup();
        installMarkupBraces(f);
        const parent = impactEngine(f);
        const block = movedBlock.replace('//Enhanced Version\n', '');
        const expected = await rows(f, {
          [base]: `Base\n\n${block}`,
          [enhanced]: `import main from ${base}`,
        });
        f.change(D, { [`live/tooltips/${enhanced}.json`]: row(enhanced, 'separate', f) });
        await f.request(A, [base, enhanced], expected, { ...whole, impact: 'inspect' });
        await f.pub.operation(A);
        const preview = inspection(f);
        expect(preview).toMatchObject({ status: 'done', impact: { total: 2 } });
        expect(preview.impact.rows).toEqual(
          expect.arrayContaining([base, enhanced].map((hash) => expect.objectContaining({ hash }))),
        );
        expect(f.git.head(L)).toBe(parent);
        await f.request(B, [base, enhanced], expected, {
          ...whole,
          impact: preview.impact.approval,
        });
        await f.pub.operation(B);
        f.assertDone(B);
        expect(Object.keys(live(f)).map(Number)).toEqual([base, enhanced].sort((a, b) => a - b));
        const updated = await rows(f, { [base]: `Updated base\n\n${block}` });
        const C = A.slice(0, -1) + '3';
        await f.request(C, [base], updated, whole);
        await f.pub.operation(C);
        f.assertDone(C);
      },
    );

    it('holds a row changed after review with its importer, publishes the rest, and records the account outcome', async () => {
      const f = await setup();
      const expected = await rows(f, {
        123: 'first',
        456: 'changed later',
        789: 'import main from 456',
        790: 'last',
      });
      f.change(D, { 'publish/accounts/1.json': { entries: [entry()] } });
      await f.request(A, [123, 456, 789, 790], expected, whole);
      // Saved again after review: 456 is stale, and 789 publishes what 456 holds.
      f.change(D, { 'tooltips/456.json': row(456, 'edited after review', f) });
      await f.pub.run();
      f.assertDone();
      expect(log(f).result).toMatchObject({
        status: 'done',
        held: [
          { hash: 456, code: 'changed' },
          { hash: 789, code: 'dependency', on: 456 },
        ],
      });
      expect(Object.keys(live(f)).sort()).toEqual(['123', '790']);
      expect(f.pub.read(f.git.tree(f.git.head(D)!), 'publish/accounts/1.json')).toMatchObject({
        entries: [{ opId: A, status: 'done', held: 2 }],
      });
    });

    it('holds a row a check refuses and an activation conflict, with the Worker reason', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'fine', 456: 'base {{enhanced}}', 457: 'blocked' });
      f.change(D, { 'schedule/activation-conflicts/457.json': { hash: 457 } });
      await f.request(A, [123, 456, 457], expected, whole);
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        { hash: 456, code: 'refused', reason: baseEnhancedPublishMessage },
        { hash: 457, code: 'activation', reason: expect.stringContaining('activation conflict') },
      ]);
      expect(Object.keys(live(f))).toEqual(['123']);
    });

    it('closes the request without publishing when every row is held', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'reviewed' });
      f.change(D, { 'publish/accounts/1.json': { entries: [entry()] } });
      await f.request(A, [123], expected, whole);
      f.change(D, { 'tooltips/123.json': row(123, 'edited after review', f) });
      const before = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(log(f).result).toMatchObject({ status: 'stale', held: [{ hash: 123 }] });
      expect(f.pub.read(f.git.tree(f.git.head(D)!), 'publish/accounts/1.json')).toMatchObject({
        entries: [{ opId: A, status: 'stale', held: 1 }],
      });
    });

    it('publishes the same consumer output as the same rows sent in parts', async () => {
      const texts = { 123: 'one', 456: 'two', 789: 'import main from 456', 790: 'four' };
      const one = await setup();
      const expected = await rows(one, texts);
      await one.request(A, [123, 456, 789, 790], expected, whole);
      await one.pub.run();
      one.assertDone();
      const parts = await setup();
      await rows(parts, texts);
      await parts.request(A, [123, 790], { 123: expected[123]!, 790: expected[790]! });
      await parts.request(B, [456, 789], { 456: expected[456]!, 789: expected[789]! });
      await parts.pub.run();
      parts.assertDone(A);
      parts.assertDone(B);
      const output = (f: typeof one) =>
        f.git.blob(f.git.tree(f.git.head(L)!)['liveDescriptions.json']!);
      expect(output(one)).toBe(output(parts));
      expect(live(one)).toEqual(live(parts));
    });

    it('refuses a receipt whose held rows differ from the signed selection', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'one', 456: 'two' });
      await f.request(A, [123, 456], expected, whole);
      const create = f.pub.createCandidate.bind(f.pub);
      f.pub.createCandidate = (opId, blob, liveParent, receipt) => {
        receipt.held = [{ hash: 456, code: 'changed', reason: 'Saved text changed after review.' }];
        receipt.entries = receipt.entries.filter(({ hash }) => hash !== 456);
        return create(opId, blob, liveParent, receipt);
      };
      const before = f.git.head(L);
      await f.pub.operation(A);
      expect(f.git.head(L)).toBe(before);
      expect(log(f).result).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('Receipt held rows differ'),
      });
    });

    it('holds a cleared removal whose held reader still imports it on live', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'fine', 456: 'no longer imports it' });
      const cleared: Tooltip = { hash: 900, text: {}, associated: [] };
      f.options.facts[900] = { name: 'Cleared', type: 'perk' };
      const published = row(900, 'was published', f);
      f.change(D, {
        'tooltips/900.json': cleared,
        'live/tooltips/900.json': published,
        'live/tooltips/456.json': row(456, 'import main from 900', f),
        // 123 has a published version that reads nothing: Review does not tie it to the removal.
        'live/tooltips/123.json': row(123, 'was live', f),
        'live/pushed.json': { 900: 'f'.repeat(64), 456: 'e'.repeat(64), 123: 'd'.repeat(64) },
      });
      expected[900] = await clearedReviewHash(cleared, 'f'.repeat(64));
      await f.request(A, [123, 456, 900], expected, whole);
      f.change(D, { 'tooltips/456.json': row(456, 'edited after review', f) });
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        { hash: 456, code: 'changed', reason: 'Saved text changed after review.' },
        {
          hash: 900,
          code: 'dependency',
          reason: 'Publishes together with held tooltip 456.',
          on: 456,
        },
      ]);
      expect(live(f)).toMatchObject({ 900: 'f'.repeat(64), 456: 'e'.repeat(64) });
      expect(live(f)[123]).toBe(expected[123]);
    });

    it('rejects a whole selection whose requester lost the role, recording the account outcome', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'one' });
      f.change(D, { 'publish/accounts/1.json': { entries: [entry()] } });
      await f.request(A, [123], expected, whole);
      f.change(D, {
        'config/permissions.json': { users: { '1': { login: 'alice', role: 'trial' } } },
      });
      const before = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(log(f).result).toMatchObject({
        status: 'rejected',
        error: expect.stringContaining('revoked'),
      });
      expect(f.pub.read(f.git.tree(f.git.head(D)!), 'publish/accounts/1.json')).toMatchObject({
        entries: [{ opId: A, status: 'rejected' }],
      });
    });

    it('holds a row associated with a held row and publishes the unrelated one', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'associated source', 456: 'reader', 789: 'unrelated' });
      const reader = {
        ...row(456, 'reader', f),
        associated: [{ hash: 123, kind: 'related' as const }],
      };
      f.change(D, { 'tooltips/456.json': reader });
      expected[456] = await publishableHash(reader, f.options.aliases);
      await f.request(A, [123, 456, 789], expected, whole);
      f.change(D, { 'tooltips/123.json': row(123, 'changed after review', f) });
      await f.pub.run();
      f.assertDone();
      expect(log(f).result).toMatchObject({
        status: 'done',
        held: [
          { hash: 123, code: 'changed' },
          { hash: 456, code: 'dependency', on: 123 },
        ],
      });
      expect(Object.keys(live(f))).toEqual(['789']);
    });

    it('holds a generator set bonus by its facts and publishes the other row', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'set bonus', 456: 'unrelated' });
      f.options.facts[123] = { name: 'Set bonus', type: 'Armor Set Bonus' };
      await f.request(A, [123, 456], expected, whole);
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        { hash: 123, code: 'refused', reason: setBonusHoldMessage },
      ]);
      expect(Object.keys(live(f))).toEqual(['456']);
    });

    it('holds an Inactive removal an unselected live row still imports, and publishes the rest', async () => {
      const f = await setup();
      const expected = await rows(f, { 456: 'independent' });
      f.options.facts[125] = { name: 'Reader', type: 'perk' };
      f.change(D, {
        'config/inactive.json': { 123: { by: 1, at: '2026-11-14T00:00:00Z' } },
        // Saved without the import, but not selected: LIVE keeps reading 123.
        'tooltips/125.json': row(125, 'no import any more', f),
        'live/tooltips/125.json': row(125, 'import main from 123', f),
        'live/tooltips/123.json': f.tooltip,
        // 456 has a published version: Review does not tie it to the removal.
        'live/tooltips/456.json': row(456, 'was live', f),
        'live/pushed.json': { 123: 'c'.repeat(64), 125: 'b'.repeat(64), 456: 'a'.repeat(64) },
      });
      expected[123] = await inactiveRemovalHash(123);
      await f.request(A, [123, 456], expected, whole);
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        {
          hash: 123,
          code: 'refused',
          reason: 'Tooltip 125 imports inactive tooltip 123 on live.',
        },
      ]);
      expect(live(f)[456]).toBe(expected[456]);
      expect(live(f)[123]).toBe('c'.repeat(64));
    });

    it('holds an edit that drops an export a held reader still imports on live', async () => {
      const f = await setup();
      const expected = await rows(f, {
        123: 'export New (\nnew text\n)',
        456: 'import Old from 123',
        789: 'independent',
      });
      f.change(D, {
        'live/tooltips/123.json': row(123, 'export Old (\nold text\n)', f),
        'live/tooltips/456.json': row(456, 'import Old from 123', f),
        'live/pushed.json': { 123: 'c'.repeat(64), 456: 'b'.repeat(64) },
      });
      await f.request(A, [123, 456, 789], expected, whole);
      f.change(D, {
        'tooltips/456.json': row(456, 'import Old from 123\nchanged after review', f),
      });
      await f.pub.run();
      f.assertDone();
      expect(log(f).result.held).toEqual([
        {
          hash: 123,
          code: 'refused',
          reason: 'Tooltip 456 imports Old from this tooltip on live, which this edit removes.',
        },
        { hash: 456, code: 'changed', reason: 'Saved text changed after review.' },
      ]);
      expect(live(f)[789]).toBe(expected[789]);
    });

    it('treats another account index write before RECORD as bookkeeping', async () => {
      const f = await setup();
      const expected = await rows(f, { 123: 'one' });
      await f.request(A, [123], expected, whole);
      const create = f.pub.createCandidate.bind(f.pub);
      f.pub.createCandidate = (opId, blob, liveParent, receipt) => {
        const candidate = create(opId, blob, liveParent, receipt);
        f.change(D, { 'publish/accounts/2.json': { entries: [entry(B)] } });
        return candidate;
      };
      await f.pub.operation(A);
      f.assertDone();
      expect(log(f).result.status).toMatch(/done|unchanged/);
    });
  });

  it('publishes reviewed translation lanes atomically and preserves an ordinary publish', async () => {
    const f = await setup();
    await f.request();
    await f.pub.operation(A);
    const before = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    const de = { text: 'Geprüft', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'dora' };
    const fr = { ...de, text: 'Vérifié', updatedBy: 'fabien' };
    const current = { ...f.tooltip, text: { ...f.tooltip.text, de, fr } };
    const pin = f.pub.read<{ capabilities: string[] }>(
      f.git.tree(f.git.head(D)!),
      '.publisher/PIN',
    )!;
    const permissions = {
      users: {
        '1': { login: 'alice', role: 'editor' },
        '2': { login: 'dora', role: 'translator', languages: ['de'], manages: ['de'] },
        '3': { login: 'fabien', role: 'translator', languages: ['fr'] },
        '4': { login: 'dan', role: 'translator', languages: ['de'] },
      },
    };
    f.change(D, {
      '.publisher/PIN': {
        ...pin,
        capabilities: [...pin.capabilities, translationPublishCapability],
      },
      'config/permissions.json': permissions,
      'tooltips/123.json': current,
    });
    const rows = async (tooltip = current) => {
      const bundle = await bundleTranslations(f.pub, f.git.tree(f.git.head(D)!), f.git.head(L)!, {
        123: tooltip,
      });
      return bundle.lanes;
    };
    const submit = async (
      opId: string,
      ready: NonNullable<Awaited<ReturnType<typeof rows>>['de']>[number],
      id: number,
    ) => {
      expect(ready.status).toBe('ready');
      if (ready.status !== 'ready') throw new Error('Missing review');
      const { kind, lang, expected, english, before, effects } = ready;
      const row: TranslationPublishRow =
        kind === 'tooltip'
          ? { kind, hash: ready.hash, lang, expected, english, before, effects }
          : {
              kind,
              id: ready.id,
              lang,
              expected,
              english,
              before,
              effects,
              affected: ready.affected,
            };
      const payload: TranslationPublishPayload = {
        kind: 'push',
        scope: 'translations',
        rows: [row],
        opId,
        repo: f.options.repo,
        dataBranch: f.options.dataBranch,
        liveBranch: f.options.liveBranch,
        requester: { id, login: id === 2 ? 'dora' : id === 3 ? 'fabien' : 'dan' },
        createdAt: '2026-11-03T12:00:00.000Z',
        intentDigest: '',
      };
      payload.intentDigest = await translationPublishIntentDigest(payload);
      const bytes = stableStringify(payload);
      f.change(D, { [paths(opId).request]: { payload: bytes, sig: f.sign(bytes) } });
    };
    const result = (id: string) =>
      f.pub.read<{ result: unknown }>(f.git.tree(f.git.head(D)!), paths(id).log)!.result;
    const next = (digit: number) => A.slice(0, -1) + digit;
    const reviewed = await rows();
    await submit(B, reviewed.de![0], 2);
    await submit(next(3), reviewed.fr![0], 3);
    await submit(next(4), reviewed.de![0], 4);
    expect(f.pub.queue(f.git.head(D)!)).toEqual([B, next(3), next(4)]);
    await f.pub.operation(B);
    const german = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    expect(result(B)).toMatchObject({
      status: 'done',
      rows: [{ hash: 123, lang: 'de', status: 'published' }],
    });
    expect(result(B)).not.toMatchObject({ error: expect.any(String) });
    expect(german.perks[123]).toMatchObject({
      ...before.perks[123],
      editor: { en: { main: 'reviewed' }, de: { main: de.text } },
    });
    expect(german.perks[123]).not.toHaveProperty('editor.fr');
    const publishedDe = f.pub.read<Tooltip>(f.git.tree(f.git.head(D)!), 'live/tooltips/123.json')!;
    expect(publishedDe).toEqual({ ...f.tooltip, text: { ...f.tooltip.text, de } });
    const candidate = f.git.head(L)!;
    await f.pub.verifyTranslationReceipt(f.pub.receipt(candidate, B)!, candidate);
    expect(f.pub.read(f.git.tree(f.git.head(D)!), translationRootsPath)).toMatchObject({
      destination: f.options.liveBranch,
      liveCommit: candidate,
      roots: { 123: f.git.tree(f.git.head(D)!)['live/tooltips/123.json'] },
    });
    await f.pub.operation(next(3));
    await f.pub.operation(next(4));
    expect(result(next(3))).toMatchObject({ status: 'done' });
    expect(result(next(4))).toMatchObject({ status: 'unchanged' });
    const pending = { ...current, text: { ...current.text, de: { ...de, text: 'Neu' } } };
    f.change(D, { 'tooltips/123.json': pending });
    const pendingRows = await rows(pending);
    await submit(next(5), pendingRows.de![0], 2);
    const englishPending = {
      ...pending,
      text: {
        ...pending.text,
        en: { ...current.text.en!, text: 'Pending English', updatedAt: '2026-11-02T00:00:00Z' },
      },
    };
    f.change(D, { 'tooltips/123.json': englishPending });
    await f.pub.operation(next(5));
    expect(result(next(5))).toMatchObject({
      status: 'rejected',
      rows: [{ reason: 'english-pending' }],
    });
    await f.request(next(6), [123], { 123: await publishableHash(englishPending) });
    await f.pub.operation(next(6));
    expect(result(next(6))).toMatchObject({ status: 'done' });
    const withdrawn = { ...englishPending, text: { en: englishPending.text.en, fr } };
    f.change(D, { 'tooltips/123.json': withdrawn });
    const removal = await rows(withdrawn as typeof current);
    await submit(next(7), removal.de![0], 2);
    await f.pub.operation(next(7));
    expect(result(next(7))).toMatchObject({ status: 'done' });
    const after = f.pub.read<LegacyInput>(f.git.tree(f.git.head(L)!), 'liveDescriptions.json')!;
    expect(after.perks[123]).not.toHaveProperty('editor.de');
    expect(after.perks[123]).not.toHaveProperty('updateTracker.descriptions.de');
    expect(after.perks[123]).toHaveProperty('editor.fr.main', fr.text);
  });
  it.skipIf(transport !== 'simulator').each(['hold', 'undo'] as const)(
    'preserves staged Current uploads when migration %s wins during the key fetch',
    async (transition) => {
      const f = await setup();
      const upstream = new LocalRepository(f.upstream);
      const active = f.pub.read<object>(upstream.tree(upstream.head(D)!), globalsInPlacePath)!;
      const stagedPath = currentSaveStagePaths.record(A);
      f.change(D, {
        [stagedPath]: {
          requester: { id: 1, login: 'alice' },
          status: 'uploading',
          parts: 1,
          updatedAt: '2020-01-01T00:00:00Z',
        },
      });
      const root = mkdtempSync(join(tmpdir(), 'publisher-hold-'));
      roots.push(root);
      const checkout = join(root, 'checkout');
      execFileSync('git', ['clone', '--branch', 'editor-data', f.upstream, checkout], {
        stdio: 'pipe',
      });
      let heldRefs: string | undefined;
      vi.stubEnv('GITHUB_TOKEN', 'fixture-token');
      vi.stubGlobal('fetch', async () => {
        if (transition === 'hold') {
          f.change(D, { [globalsInPlacePath]: { ...active, state: 'hold' } });
        } else {
          const head = upstream.head(D)!;
          const tree = upstream.tree(head);
          delete tree[globalsInPlacePath];
          upstream.cas(D, head, upstream.commit(head, tree, 'Undo the migration fence'));
        }
        heldRefs = upstream.git(['show-ref']);
        return Response.json({
          algorithm: 'Ed25519',
          publicKey: f.options.publicKey,
          fingerprint: f.options.keyFingerprint,
        });
      });
      const remoteGit = RemoteRepository.prototype.remoteGit;
      const transportStub = vi
        .spyOn(RemoteRepository.prototype, 'remoteGit')
        .mockImplementation(function (this: RemoteRepository, args) {
          return remoteGit.call(
            this,
            args.map((arg) =>
              arg === 'https://github.com/Database-Clarity/Live-Clarity-Database.git'
                ? pathToFileURL(f.upstream).href
                : arg,
            ),
          );
        });
      publisherConfig.enabled = true;
      try {
        const run = runPipeline(
          checkout,
          {
            ...f.options,
            repo: 'Database-Clarity/Live-Clarity-Database',
            keyEndpoint: 'https://worker.invalid/publish/key',
            publishWritesEnabled: true,
          },
          join(root, 'out'),
          true,
        );
        if (transition === 'hold') await run;
        else await expect(run).rejects.toThrow('requires an active config/globals-in-place.json');
        expect(heldRefs).toBeDefined();
        expect(upstream.git(['show-ref'])).toBe(heldRefs);
        expect(upstream.tree(upstream.head(D)!)[stagedPath]).toBeDefined();
      } finally {
        publisherConfig.enabled = false;
        transportStub.mockRestore();
      }
    },
  );
  const handoffCases = [
    'test',
    'production',
    'old-engine',
    'rejected',
    'atomic-failure',
    'stale',
    'concurrent',
  ] as const;
  it.each(handoffCases)(
    'cutover handoff: %s checks the installed converter before publishing',
    async (scenario) => {
      const liveBranch = scenario === 'test' ? 'converter-v2-test' : 'converter';
      const liveRef = `refs/heads/${liveBranch}`;
      const f = await setup(liveBranch);
      const engine = '// pinned fixture engine\n';
      const runtime = '// pinned fixture publisher\n';
      const digest = createHash('sha256').update(runtime).digest('hex');
      const verifier = readFileSync(
        'scripts/publisher/template/.publisher/verify-publication.mjs',
        'utf8',
      );
      f.options.verifierDigest = createHash('sha256').update(verifier).digest('hex');
      // Production installs its engine separately at G4, before enabling G5.
      if (liveBranch === 'converter') {
        const head = f.git.head(liveRef)!;
        const pinOid = f.git.writeBlob('c'.repeat(40) + '\n');
        const engineOid = f.git.writeBlob(engine);
        f.git.cas(
          liveRef,
          head,
          f.git.commit(
            head,
            {
              ...f.git.tree(head),
              [exportEnginePinPath]: pinOid,
              [exportEnginePath]: engineOid,
              ...(scenario === 'old-engine'
                ? {}
                : {
                    [exportEngineCapabilitiesPath]: f.git.writeBlob(
                      encode({ version: 1, enhancedSymbol: true, engineOid, pinOid }),
                    ),
                  }),
            },
            'Install fixture engine',
          ),
        );
      }
      const config = {
        ...f.options,
        repo: 'Database-Clarity/Live-Clarity-Database',
        keyEndpoint: 'https://worker.invalid/publish/key',
        publishWritesEnabled: true,
        publisherDigest: digest,
      };
      f.options.repo = config.repo;
      const data = f.git.head(D)!;
      f.git.cas(
        D,
        data,
        f.git.commit(
          data,
          {
            ...f.git.tree(data),
            '.publisher/config.json': f.git.writeBlob(encode(config)),
            '.publisher/PIN': f.git.writeBlob(
              encode({
                sourceSha: config.publisherSha,
                sha256: digest,
                capabilities: ['globalsRelease', 'globalsInPlaceV1'],
              }),
            ),
            '.publisher/publisher.mjs': f.git.writeBlob(runtime),
            '.publisher/verify-publication.mjs': f.git.writeBlob(verifier),
          },
          'Install fixture publisher',
        ),
      );
      if (scenario === 'old-engine' || scenario === 'production') {
        f.tooltip.text.en!.text = '<enhanced/> Reviewed.';
        f.change(D, { 'tooltips/123.json': f.tooltip });
      }
      await f.request(A, [123], scenario === 'rejected' ? { 123: '0'.repeat(64) } : undefined);
      const root = mkdtempSync(join(tmpdir(), 'cutover-handoff-'));
      roots.push(root);
      const checkout = join(root, 'checkout');
      execFileSync('git', ['clone', '--branch', 'editor-data', f.upstream, checkout], {
        stdio: 'pipe',
      });
      const out = join(root, 'out');
      const output = join(root, 'github-output');
      vi.stubEnv('GITHUB_TOKEN', 'fixture-token');
      vi.stubEnv('GITHUB_OUTPUT', output);
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                algorithm: 'Ed25519',
                publicKey: f.options.publicKey,
                fingerprint: f.options.keyFingerprint,
              }),
            ),
        ),
      );
      let inject = true;
      const remoteGit = RemoteRepository.prototype.remoteGit;
      const transport = vi
        .spyOn(RemoteRepository.prototype, 'remoteGit')
        .mockImplementation(function (this: RemoteRepository, args) {
          const publish = args[0] === 'push' && args.includes('--atomic');
          if (inject && scenario === 'atomic-failure' && publish) throw new Error('Rejected push');
          if (inject && scenario === 'concurrent' && publish) {
            inject = false;
            lookAgain(f.git);
            f.change(liveRef, { 'concurrent.json': { retained: true } });
          }
          const result = remoteGit.call(
            this,
            args.map((arg) =>
              arg === 'https://github.com/Database-Clarity/Live-Clarity-Database.git'
                ? pathToFileURL(f.upstream).href
                : arg,
            ),
          );
          if (inject && scenario === 'stale' && publish) {
            inject = false;
            lookAgain(f.git);
            f.change(liveRef, { 'later.json': { retained: true } });
          }
          return result;
        });
      publisherConfig.enabled = true;
      try {
        const upstream = new LocalRepository(f.upstream);
        const refs = upstream.git(['show-ref']);
        const task = runPipeline(checkout, config, out, true);
        if (scenario === 'old-engine') {
          await expect(task).rejects.toThrow(missingEnhancedEngineCapability);
          expect(upstream.git(['show-ref'])).toBe(refs);
          expect(fetch).not.toHaveBeenCalled();
          expect(existsSync(output)).toBe(false);
          return;
        }
        if (scenario === 'atomic-failure') {
          await expect(task).rejects.toThrow();
          expect(existsSync(output)).toBe(false);
          lookAgain(f.git);
          expect(f.pub.receipt(f.git.head(liveRef)!, A)).toBeUndefined();
          inject = false;
          await runPipeline(checkout, config, out, true);
        } else await task;
        lookAgain(f.git);
        const lines = readFileSync(output, 'utf8');
        const production = liveBranch === 'converter' && !['rejected', 'stale'].includes(scenario);
        expect(lines).toContain(`production_push=${production}\n`);
        const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
        if (['rejected', 'stale'].includes(scenario)) {
          expect(result.publications).toEqual([]);
          return;
        }
        expect(result.publications).toHaveLength(1);
        const identity = result.publications[0];
        expect(identity).toMatchObject({
          commit: f.git.head(liveRef),
          opId: A,
          generatorSha: config.generatorSha,
          publisherSha: config.publisherSha,
          publisherDigest: digest,
          enginePin: liveBranch === 'converter' ? 'c'.repeat(40) : null,
        });
        expect(identity.inputBlob).toBe(f.git.tree(identity.commit)['liveDescriptions.json']);
        if (scenario === 'production')
          expect(f.git.blob(identity.inputBlob)).toContain('<enhanced/> Reviewed.');
        if (scenario === 'concurrent')
          expect(f.git.tree(identity.commit)['concurrent.json']).toBeDefined();
        if (production) {
          execFileSync('git', ['-C', checkout, 'fetch', 'origin'], { stdio: 'pipe' });
          const producer = join(root, 'producer');
          const converter = join(root, 'converter');
          for (const [dir, commit] of [
            [producer, identity.recordCommit],
            [converter, identity.commit],
          ]) {
            execFileSync('git', ['clone', '--no-checkout', f.upstream, dir], { stdio: 'pipe' });
            execFileSync('git', ['-c', 'core.autocrlf=false', '-C', dir, 'checkout', commit], {
              stdio: 'pipe',
            });
          }
          const verify = (value: unknown) =>
            execFileSync(
              process.execPath,
              ['scripts/publisher/template/.publisher/verify-publication.mjs', converter, producer],
              { env: { ...process.env, PUBLICATION: JSON.stringify(value) }, stdio: 'pipe' },
            );
          expect(() => verify(identity)).not.toThrow();
          for (const key of [
            'commit',
            'receiptBlob',
            'inputBlob',
            'inputSha256',
            'enginePin',
            'engineSha256',
            'generatorSha',
            'publisherDigest',
            'verifierSha256',
          ])
            expect(() =>
              verify({ ...identity, [key]: '0'.repeat(identity[key].length) }),
            ).toThrow();
        }
        // A crash after RECORD or a failed downstream job leaves no pending request.
        // Until an export pin confirms these inputs, a queue-less Retry re-emits them.
        writeFileSync(output, '');
        await runPipeline(checkout, config, out, true);
        expect(readFileSync(output, 'utf8')).toContain(`production_push=${production}\n`);
        if (production) {
          const pins = new LocalRepository(f.upstream);
          const ref = 'refs/heads/export-pins';
          pins.cas(
            ref,
            undefined,
            pins.commit(
              undefined,
              {
                'pins/latest.json': pins.writeBlob(
                  encode({
                    converterSha: identity.commit,
                    inputSha256: identity.inputSha256,
                    engine: identity.enginePin,
                    generatorSha: identity.generatorSha,
                  }),
                ),
              },
              'Confirm output fixture',
            ),
          );
          // Byte-identical publication has a receipt but reuses the existing output pin.
          lookAgain(f.git);
          await f.request(B);
        }
        writeFileSync(output, '');
        await runPipeline(checkout, config, out, true);
        expect(readFileSync(output, 'utf8')).toContain('production_push=false\n');
      } finally {
        transport.mockRestore();
        publisherConfig.enabled = false;
        vi.unstubAllEnvs();
      }
    },
  );
  it('rejects native pairs hidden by stale translations and continues the publish queue', async () => {
    const f = await setup();
    const current: Tooltip = {
      ...f.tooltip,
      text: {
        en: { ...f.tooltip.text.en!, updatedAt: '2026-10-01T00:00:00Z' },
        fr: {
          text: 'old translation',
          updatedAt: '2026-01-01T00:00:00Z',
          updatedBy: 'alice',
          sourceUpdatedAt: '2026-01-01T00:00:00Z',
        },
      },
    };
    const edited = structuredClone(current);
    edited.text.fr!.text = '{{un}{deux}}';
    expect(await publishableHash(edited)).toBe(await publishableHash(current));
    f.change(D, { 'tooltips/123.json': current });
    await f.request(A, [123], { 123: await publishableHash(current) });
    f.change(D, { 'tooltips/123.json': edited });
    const live = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(live);
    const tree = f.git.tree(f.git.head(D)!);
    expect(tree[paths(A).request]).toBeUndefined();
    expect(f.pub.read(tree, paths(A).log)).toMatchObject({
      result: { status: 'rejected', error: baseEnhancedPublishMessage },
    });
    f.change(D, { 'tooltips/123.json': f.tooltip });
    await f.request(B);
    await f.pub.run();
    f.assertDone(B);
  });

  it('pinned runtime refuses native pairs and leaves later requests runnable', async () => {
    const f = await setup();
    pinGlobalsFixture(f.pub, 'scripts/publisher/template/.publisher');
    const paired = { ...f.tooltip, text: { en: { ...f.tooltip.text.en!, text: '{{a}{b}}' } } };
    f.change(D, { 'tooltips/123.json': paired });
    await f.request(A, [123], { 123: await publishableHash(paired) });
    const plain = { ...f.tooltip, hash: 124 };
    f.options.facts[124] = { name: 'Plain', type: 'perk' };
    f.change(D, { 'tooltips/124.json': plain });
    await f.request(B, [124], { 124: await publishableHash(plain) });
    const root = mkdtempSync(join(tmpdir(), 'native-pinned-runtime-'));
    roots.push(root);
    const config = join(root, 'config.json'),
      out = join(root, 'artifacts'),
      replay = join(root, 'replay.git');
    writeFileSync(config, JSON.stringify(f.options));
    execFileSync(
      process.execPath,
      [
        resolve('scripts/publisher/template/.publisher/publisher.mjs'),
        '--dry-run',
        f.upstream,
        config,
        out,
      ],
      { stdio: 'pipe' },
    );
    const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
    expect(result.error).toBeNull();
    expect(result.liveHead).not.toBe(f.git.head(L));
    execFileSync('git', ['clone', '--mirror', join(out, 'would-be-commits.bundle'), replay], {
      stdio: 'pipe',
    });
    const log = JSON.parse(
      execFileSync('git', ['--git-dir', replay, 'show', `${result.dataHead}:${paths(A).log}`], {
        encoding: 'utf8',
      }),
    );
    expect(log.result).toMatchObject({ status: 'rejected', error: baseEnhancedPublishMessage });
    const nextLog = JSON.parse(
      execFileSync('git', ['--git-dir', replay, 'show', `${result.dataHead}:${paths(B).log}`], {
        encoding: 'utf8',
      }),
    );
    expect(nextLog.result.status).toMatch(/done|unchanged/);
    const live = JSON.parse(
      execFileSync(
        'git',
        ['--git-dir', replay, 'show', `${result.liveHead}:liveDescriptions.json`],
        { encoding: 'utf8' },
      ),
    );
    expect(live.perks[123]).toBeUndefined();
    expect(live.perks[124].editor.en.main).toBe('reviewed');
    expect(() =>
      execFileSync('git', ['--git-dir', replay, 'show', `${result.dataHead}:${paths(A).request}`], {
        stdio: 'pipe',
      }),
    ).toThrow();
  });

  it('malformed request JSON cannot block receipt recovery or later valid requests', async () => {
    const f = await setup();
    await f.request();
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = () => {
      throw new Error('RECORD unavailable');
    };
    await expect(f.pub.run()).rejects.toThrow('RECORD unavailable');
    const landed = f.git.head(L);
    f.git.casMany = atomic;
    await f.request(B);
    const h = f.git.head(D)!,
      tree = f.git.tree(h);
    tree[paths(B).request] = f.git.writeBlob('{malformed');
    f.git.cas(D, h, f.git.commit(h, tree, 'Inject malformed envelope'));
    const c = '01K95H00000000000000000003';
    await f.request(c);
    f.pub.bundle();
    const bundle = f.pub.read<{ publishQueue: unknown[] }>(
      f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
      'bundle.json',
    )!;
    expect(bundle.publishQueue).toContainEqual({ opId: B, invalid: true });
    await f.pub.run();
    f.assertDone(A);
    f.assertDone(c);
    expect(f.git.ancestor(landed!, f.git.head(L)!)).toBe(true);
    expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(B).log)).toMatchObject({
      result: { status: 'rejected' },
    });
    expect(f.pub.receipt(f.git.head(L)!, B)).toBeUndefined();
  });
  it.each([false, true])(
    'RECORD closes a changed request blob as duplicate/conflict (conflict=%s)',
    async (conflict) => {
      const f = await setup();
      const { envelope, payload } = await f.request();
      await f.pub.operation(A);
      f.change(D, {
        [paths(A).request]: {
          ...envelope,
          payload: stableStringify({
            ...payload,
            createdAt: '2027-01-01T00:00:00.000Z',
            intentDigest: conflict ? 'f'.repeat(64) : payload.intentDigest,
          }),
        },
      });
      await f.pub.operation(A);
      f.assertDone();
      expect(
        f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log.replace('.json', '.dup-1.json')),
      ).toMatchObject({ status: conflict ? 'conflict' : 'duplicate' });
    },
  );
  it('pinned runtime accepts additive partners and rejects invalid permissions without source writes', async () => {
    const f = await setup();
    pinGlobalsFixture(f.pub, 'scripts/publisher/template/.publisher');
    const users = { '1': { login: 'alice', role: 'editor' } };
    const partner = { login: 'bob', projects: ['dim', 'clarity'] };
    const cases = [
      { permissions: { users }, valid: true },
      { permissions: { users, partners: {} }, valid: true },
      { permissions: { users, partners: { '2': partner } }, valid: true },
      { permissions: { users: {}, partners: { '2': partner } }, valid: true },
      { permissions: { users, partners: { '02': partner } }, valid: false },
      { permissions: { users, partners: { '2': { ...partner, projects: [] } } }, valid: false },
      {
        permissions: { users, partners: { '2': { ...partner, projects: ['dim', 'dim'] } } },
        valid: false,
      },
      {
        permissions: { users, partners: { '2': { ...partner, projects: ['../dim'] } } },
        valid: false,
      },
      { permissions: { users, partners: { '2': { ...partner, login: '' } } }, valid: false },
      { permissions: { users, partners: { '2': { ...partner, role: 'editor' } } }, valid: false },
      { permissions: { users, extra: true }, valid: false },
      { permissions: { users: { '1': { login: 'alice', role: 'partner' } } }, valid: false },
    ];
    const root = mkdtempSync(join(tmpdir(), 'publisher-permissions-cli-'));
    roots.push(root);
    const config = join(root, 'config.json');
    writeFileSync(config, JSON.stringify(f.options));
    for (const [index, { permissions, valid }] of cases.entries()) {
      f.change(D, { 'config/permissions.json': permissions });
      const before = f.git.git(['show-ref']);
      const out = join(root, `case-${index}`);
      const run = () =>
        execFileSync(
          process.execPath,
          [
            'scripts/publisher/template/.publisher/publisher.mjs',
            '--dry-run',
            f.upstream,
            config,
            out,
          ],
          { stdio: 'pipe' },
        );
      if (valid) expect(run).not.toThrow();
      else expect(run).toThrow();
      const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
      expect(result).toMatchObject({ dryRun: true, writesEnabled: false });
      if (valid) expect(result.error).toBeNull();
      else {
        expect(JSON.parse(result.error)).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: expect.any(String) })]),
        );
      }
      expect(f.git.git(['show-ref'])).toBe(before);
    }
  });
  it.each(['set-bonus', 'link-only'] as const)(
    'plain-node dry-run CLI emits artifacts and never changes its input refs (%s)',
    async (kind) => {
      const f = await setup();
      if (kind === 'set-bonus') f.options.facts[123].type = 'armor-set-bonus';
      f.change(D, {
        'tooltips/123.json': {
          ...f.tooltip,
          custom: { name: 'Set bonus', categoryId: 'armor-set-bonus' },
          compendium: {
            gid: '1287885342',
            rowKey: 'set-bonus',
            snapshot: { plain: 'Set bonus', runs: [{ text: 'Set bonus' }] },
            snapshotAt: '2026-11-03T00:00:00Z',
            setBonusPieces: 2,
          },
        },
      });
      if (kind === 'link-only') f.change(D, { 'tooltips/123.json': { ...f.tooltip, text: {} } });
      const currentTooltip = f.pub.read<Tooltip>(f.git.tree(f.git.head(D)!), 'tooltips/123.json')!;
      await f.request(A, [123], { 123: await publishableHash(currentTooltip, f.options.aliases) });
      const root = mkdtempSync(join(tmpdir(), 'publisher-cli-'));
      roots.push(root);
      const dist = join(root, 'dist');
      execFileSync(process.execPath, ['scripts/publisher/build.mjs'], {
        stdio: 'pipe',
        env: { ...process.env, PUBLISHER_DIST: dist },
      });
      for (const directory of [dist, 'scripts/publisher/template/.publisher']) {
        pinGlobalsFixture(f.pub, directory);
        const before = f.git.git(['show-ref']);
        writeFileSync(join(root, 'config.json'), JSON.stringify(f.options));
        execFileSync(
          process.execPath,
          [
            join(directory, 'publisher.mjs'),
            '--dry-run',
            f.upstream,
            join(root, 'config.json'),
            join(root, 'out'),
          ],
          { stdio: 'pipe' },
        );
        expect(f.git.git(['show-ref'])).toBe(before);
        expect(JSON.parse(readFileSync(join(root, 'out', 'result.json'), 'utf8'))).toMatchObject({
          dryRun: true,
          writesEnabled: false,
          error: null,
        });
        expect(readFileSync(join(root, 'out', 'would-be-commits.bundle')).length).toBeGreaterThan(
          0,
        );
        const result = JSON.parse(readFileSync(join(root, 'out', 'result.json'), 'utf8'));
        expect(result.liveHead).toBe(f.git.head(L));
        const replay = join(root, directory === dist ? 'dist.git' : 'template.git');
        execFileSync(
          'git',
          ['clone', '--mirror', join(root, 'out', 'would-be-commits.bundle'), replay],
          {
            stdio: 'pipe',
          },
        );
        const readResult = (path: string) =>
          JSON.parse(
            execFileSync('git', ['--git-dir', replay, 'show', `${result.dataHead}:${path}`], {
              encoding: 'utf8',
            }),
          );
        expect(readResult(paths(A).log)).toMatchObject({
          result: {
            status: 'rejected',
            error: kind === 'set-bonus' ? setBonusHoldMessage : 'Tooltip has no text to publish',
          },
        });
        expect(readResult('live/pushed.json')).toEqual({});
      }
    },
  );
  it('unresolved atomic publication blocks later work and resumes the exact candidate', async () => {
    const f = await setup();
    await f.request();
    await f.request(B);
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = () => {
      throw new Error('disconnect');
    };
    await expect(f.pub.run()).rejects.toThrow('disconnect');
    const c = f.git.head(paths(A).candidate);
    expect(c).toBeTruthy();
    expect(f.git.head(paths(B).candidate)).toBeUndefined();
    f.git.casMany = atomic;
    await f.pub.run();
    f.assertDone();
    f.assertDone(B);
    expect(
      f.pub.read<{ candidateCommit: string }>(f.git.tree(f.git.head(D)!), paths(A).log)!
        .candidateCommit,
    ).toBe(c);
  });
  it.each([true, false])(
    'reconciles a lost atomic acknowledgement and rechecks authority when unlanded (%s)',
    async (landed) => {
      const f = await setup();
      await f.request();
      const atomic = f.git.casMany.bind(f.git);
      f.git.casMany = (updates) => {
        if (landed) atomic(updates);
        throw new Error('disconnect');
      };
      await expect(f.pub.run()).rejects.toThrow('disconnect');
      const candidate = f.git.head(paths(A).candidate)!;
      expect(candidate).toBeTruthy();
      f.git.casMany = atomic;
      f.change(D, { 'config/permissions.json': { users: {} } });
      await f.pub.run();
      if (landed) f.assertDone();
      else {
        expect(f.pub.receipt(f.git.head(L)!, A)).toBeUndefined();
        expect(f.pub.read(f.git.tree(f.git.head(D)!), paths(A).log)).toMatchObject({
          result: { status: 'rejected' },
        });
      }
    },
  );
  it.each([false, true])(
    'checks existing enhanced origin alias variants after an engine-only LIVE change (landed %s)',
    async (landed) => {
      const f = await setup();
      const parent = f.git.head(L)!;
      const engineOid = f.git.writeBlob('Fixture engine');
      const pinOid = f.git.writeBlob('b'.repeat(40) + '\n');
      const capability = { version: 1, enhancedSymbol: true, engineOid, pinOid };
      const live = f.pub.read<LegacyInput>(f.git.tree(parent), 'liveDescriptions.json')!;
      const old = f.git.commit(
        parent,
        {
          ...f.git.tree(parent),
          [exportEnginePath]: engineOid,
          [exportEnginePinPath]: pinOid,
          [exportEngineCapabilitiesPath]: f.git.writeBlob(
            encode({ ...capability, enhancedOriginVariant: true }),
          ),
          'liveDescriptions.json': f.git.writeBlob(
            encode({
              ...live,
              perks: {
                ...live.perks,
                998: {
                  hash: 998,
                  aliasOf: 999,
                  aliasKind: 'frame',
                  type: 'Weapon Trait Origin',
                  isEnhancedOrigin: true,
                },
                999: {
                  hash: 999,
                  name: 'Source',
                  type: 'Weapon Trait Origin',
                  editor: { en: { main: 'Plain.\n\nenhanced (\nEnhanced.\n)', secondary: '' } },
                },
              },
            }),
          ),
        },
        'Install held fixture converter with a published enhanced origin alias',
      );
      f.git.cas(L, parent, old);
      await f.request(A, [123], undefined, { selection: 'whole' });
      const atomic = f.git.casMany.bind(f.git);
      f.git.casMany = () => {
        if (landed) f.git.cas(L, old, f.git.head(paths(A).candidate)!);
        throw new Error('disconnect');
      };
      await expect(f.pub.run()).rejects.toThrow('disconnect');
      expect(f.git.head(paths(A).candidate)).toBeTruthy();
      f.git.casMany = atomic;
      const rolledBack = f.change(L, { [exportEngineCapabilitiesPath]: capability });
      if (landed) {
        await expect(f.pub.run()).rejects.toMatchObject({
          cause: expect.objectContaining({ message: missingEnhancedOriginEngineCapability }),
        });
        const data = f.git.tree(f.git.head(D)!);
        expect(f.pub.read(data, paths(A).log)).toBeUndefined();
        expect(f.pub.read(data, 'live/pushed.json')).toEqual({});
      } else {
        await f.pub.run();
        const data = f.git.tree(f.git.head(D)!);
        expect(f.pub.read(data, paths(A).log)).toMatchObject({
          result: {
            status: 'rejected',
            error: expect.stringContaining(missingEnhancedOriginEngineCapability),
          },
        });
        expect(f.pub.read(data, 'live/pushed.json')).toEqual({});
      }
      expect(f.git.head(L)).toBe(rolledBack);
    },
  );
  it.each(['ambiguous', 'exists'])('uses persisted candidate: %s', async (mode) => {
    const f = await setup();
    await f.request();
    const cas = f.git.cas.bind(f.git);
    let stored = '';
    const atomic = f.git.casMany.bind(f.git);
    f.git.cas = (ref, old, next) => {
      if (ref === paths(A).candidate && !stored) {
        stored = next!;
        cas(ref, old, next);
        throw new Error(mode);
      }
      cas(ref, old, next);
    };
    if (mode === 'exists') {
      f.git.casMany = () => {
        throw new Error('crash');
      };
      await expect(f.pub.run()).rejects.toThrow();
      expect(f.pub.receipt(f.git.head(L)!, A)).toBeUndefined();
      expect(f.git.head(paths(A).candidate)).toBe(stored);
      f.git.casMany = atomic;
    }
    await f.pub.run();
    f.assertDone();
    expect(
      f.pub.read<{ candidateCommit: string }>(f.git.tree(f.git.head(D)!), paths(A).log)!
        .candidateCommit,
    ).toBe(stored);
  });
  it('stops for an existing candidate whose receipt does not match', async () => {
    const f = await setup();
    await f.request();
    f.git.cas(paths(A).candidate, undefined, f.git.head(L));
    const before = f.git.head(L);
    await expect(f.pub.run()).rejects.toThrow('Candidate mismatch');
    expect(f.git.head(L)).toBe(before);
  });
  it('rebases only after LIVE advances and rejects a late original push', async () => {
    const f = await setup();
    await f.request();
    const atomic = f.git.casMany.bind(f.git);
    let delayed: (() => void) | undefined;
    f.git.casMany = (updates) => {
      if (!delayed) {
        delayed = () => atomic(updates);
        f.change(L, { 'other.json': { other: true } });
      }
      atomic(updates);
    };
    await f.pub.run();
    f.assertDone();
    expect(() => delayed!()).toThrow(RefRace);
    expect(f.git.tree(f.git.head(L)!)['other.json']).toBeTruthy();
  });
  it('RECORD ref race preserves a concurrent unrelated save and records the approved tooltip', async () => {
    const f = await setup();
    await f.request();
    const source = f.git.head(D)!;
    const atomic = f.git.casMany.bind(f.git);
    let raced = false;
    f.git.casMany = (updates) => {
      if (!raced) {
        raced = true;
        f.change(D, { 'tooltips/124.json': { ...f.tooltip, hash: 124 } });
      }
      atomic(updates);
    };
    await f.pub.run(false);
    f.assertDone();
    const tree = f.git.tree(f.git.head(D)!);
    expect(tree['live/tooltips/123.json']).toBe(f.git.tree(source)['tooltips/123.json']);
    expect(tree['tooltips/124.json']).toBeDefined();
    expect(tree['live/tooltips/124.json']).toBeUndefined();
  });
  it('failed first atomic transaction prevents all LIVE writes, then recovers both in committed order', async () => {
    const f = await setup();
    await f.request(B);
    await f.request(A);
    expect(f.pub.queue(f.git.head(D)!)).toEqual([B, A]);
    const atomic = f.git.casMany.bind(f.git);
    f.git.casMany = () => {
      throw new Error('record unavailable');
    };
    await expect(f.pub.run()).rejects.toThrow('record unavailable');
    expect(f.pub.receipt(f.git.head(L)!, B)).toBeUndefined();
    expect(f.pub.receipt(f.git.head(L)!, A)).toBeUndefined();
    f.git.casMany = atomic;
    await f.pub.run();
    f.assertDone(A);
    f.assertDone(B);
  });
  it('byte-identical output still has a durable receipt-only commit', async () => {
    const f = await setup();
    await f.request();
    await f.pub.run();
    const before = f.git.tree(f.git.head(L)!)['liveDescriptions.json'];
    await f.request(B);
    await f.pub.run();
    f.assertDone(B);
    expect(f.git.tree(f.git.head(L)!)['liveDescriptions.json']).toBe(before);
    expect(f.pub.receipt(f.git.head(L)!, B)!.outcome).toBe('unchanged');
  });
  it.each(['bad-signature', 'wrong-branch', 'revoked'])(
    'rejects forged or edited request: %s',
    async (kind) => {
      const f = await setup();
      const { envelope } = await f.request(
        A,
        [123],
        undefined,
        kind === 'wrong-branch' ? { liveBranch: 'forged' } : {},
      );
      if (kind === 'bad-signature')
        f.change(D, {
          [paths(A).request]: {
            ...envelope,
            payload: envelope.payload.replace('alice', 'mallory'),
          },
        });
      if (kind === 'revoked')
        f.change(D, {
          'config/permissions.json': { users: { '1': { login: 'alice', role: 'trial' } } },
        });
      const before = f.git.head(L);
      await f.pub.run();
      expect(f.git.head(L)).toBe(before);
      expect(
        f.pub.read<{ result: { status: string } }>(f.git.tree(f.git.head(D)!), paths(A).log)!.result
          .status,
      ).toBe('rejected');
    },
  );
  it('parses permissions with the export partners map; a partner-only requester is refused', async () => {
    const partners = {
      '1': { login: 'alice', projects: ['dim'] },
      '9': { login: 'p', projects: ['x1'] },
    };
    const f = await setup();
    f.change(D, {
      'config/permissions.json': { users: { '1': { login: 'alice', role: 'editor' } }, partners },
    });
    await f.request();
    await f.pub.run();
    f.assertDone();
    const g = await setup();
    g.change(D, { 'config/permissions.json': { users: {}, partners } });
    await g.request();
    const before = g.git.head(L);
    await g.pub.run();
    expect(g.git.head(L)).toBe(before);
    expect(
      g.pub.read<{ result: { status: string } }>(g.git.tree(g.git.head(D)!), paths(A).log)!.result
        .status,
    ).toBe('rejected');
  });
  it('aliases canonicalize and one stale member rejects the whole request', async () => {
    const f = await setup();
    f.options.aliases = { 789: { to: 123, kind: 'sandbox' } };
    const t2 = { ...f.tooltip, hash: 234 };
    f.change(D, { 'tooltips/234.json': t2 });
    await f.request(A, [789, 234], {
      789: await publishableHash(f.tooltip, f.options.aliases),
      234: '0'.repeat(64),
    });
    const before = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(before);
    expect(
      f.pub.read<{ result: unknown }>(f.git.tree(f.git.head(D)!), paths(A).log)!.result,
    ).toMatchObject({
      status: 'stale',
      outcomes: [
        { hash: 123, status: 'accepted' },
        { hash: 234, status: 'stale' },
      ],
    });
  });
  it('merges maintainer sandbox picks: stub for a pick, none for "no tooltip", picked digest', async () => {
    const f = await setup();
    f.options.sandboxConflicts = { 700: [123, 124], 701: [123, 125], 702: [123, 126] };
    const pointers = {
      version: 1,
      pointers: {
        700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-12T20:00:00Z' },
        701: { none: true, candidates: [123, 125], by: 1, at: '2026-11-12T20:00:00Z' },
        // The generator's set changed since the pick: it keeps working (owner 2026-11-12).
        702: { to: 123, candidates: [123], by: 1, at: '2026-11-12T20:00:00Z' },
      },
    };
    f.change(D, { 'config/sandbox-pointers.json': pointers });
    const merged = {
      700: { to: 123, kind: 'sandbox' as const },
      702: { to: 123, kind: 'sandbox' as const },
    };
    // A review made without the picks is stale against the picked aliases.
    await f.request(A, [123], { 123: await publishableHash(f.tooltip, {}) });
    await f.pub.run();
    expect(
      f.pub.read<{ result: { status: string } }>(f.git.tree(f.git.head(D)!), paths(A).log)!.result
        .status,
    ).toBe('stale');
    await f.request(B, [123], { 123: await publishableHash(f.tooltip, merged) });
    await f.pub.run();
    f.assertDone(B);
    const perks = f.pub.read<{ perks: Record<string, unknown> }>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!.perks;
    expect(perks['700']).toEqual({ hash: 700, aliasOf: 123, aliasKind: 'sandbox' });
    expect(perks['702']).toEqual({ hash: 702, aliasOf: 123, aliasKind: 'sandbox' });
    expect(perks).not.toHaveProperty('701');
  });
  it('recomputes an undone pick to absent on the next publish, keeping other records', async () => {
    const f = await setup();
    f.options.sandboxConflicts = { 700: [123, 124], 701: [123, 125] };
    const pick = (to: number) => ({
      to,
      candidates: [123, 124],
      by: 1,
      at: '2026-11-12T20:00:00Z',
    });
    f.change(D, {
      'config/sandbox-pointers.json': { version: 1, pointers: { 700: pick(123), 701: pick(123) } },
    });
    const both = {
      700: { to: 123, kind: 'sandbox' as const },
      701: { to: 123, kind: 'sandbox' as const },
    };
    await f.request(A, [123], { 123: await publishableHash(f.tooltip, both) });
    await f.pub.run();
    f.assertDone(A);
    // 700 is undone (a tombstone): publishing 123 again recomputes it to absent; 701 stays.
    f.change(D, {
      'config/sandbox-pointers.json': {
        version: 1,
        pointers: {
          700: { state: 'undone', by: 1, at: '2026-11-12T21:00:00Z' },
          701: pick(123),
        },
      },
    });
    await f.request(B, [123], { 123: await publishableHash(f.tooltip, { 701: both[701] }) });
    await f.pub.run();
    f.assertDone(B);
    const perks = f.pub.read<{ perks: Record<string, unknown> }>(
      f.git.tree(f.git.head(L)!),
      'liveDescriptions.json',
    )!.perks;
    expect(perks).not.toHaveProperty('700');
    expect(perks['701']).toEqual({ hash: 701, aliasOf: 123, aliasKind: 'sandbox' });
    expect(perks).toHaveProperty('123');
  });
  it.skipIf(transport !== 'simulator').each(['absent', 'picks', 'groups'] as const)(
    'parity verifies %s config at the receipt snapshot and matches the live bytes',
    async (mode) => {
      const f = mode === 'groups' ? await aliasSetup() : await setup();
      if (mode === 'picks') {
        f.options.sandboxConflicts = { 700: [123, 124] };
        f.change(D, {
          'config/sandbox-pointers.json': {
            version: 1,
            pointers: {
              700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-12T20:00:00Z' },
            },
          },
        });
      }
      await f.request(A, [123], {
        123: await publishableHash(f.tooltip, f.pub.aliasesAt(f.git.tree(f.git.head(D)!))),
      });
      await f.pub.run();
      f.assertDone(A);
      if (mode === 'groups')
        f.change(D, { 'config/alias-groups.json': { version: 1, groups: {}, rejected: {} } });
      const dir = mkdtempSync(join(tmpdir(), 'parity-picks-'));
      roots.push(dir);
      const config = join(dir, 'config.json');
      writeFileSync(config, JSON.stringify(f.options));
      const previous = process.argv;
      process.argv = [
        'node',
        'parity',
        f.upstream,
        f.git.head(L)!,
        paths(A).receipt,
        config,
        join(dir, 'missing-adapters.mjs'),
        join(dir, 'out'),
      ];
      try {
        // It stops at the (absent) converter adapters, after the digest check and the live bytes.
        vi.resetModules();
        await expect(import('./parity.js')).rejects.toThrow(/missing-adapters|Cannot find|ERR_/);
      } finally {
        process.argv = previous;
      }
      expect(readFileSync(join(dir, 'out', 'expected-liveDescriptions.json'), 'utf8')).toBe(
        readFileSync(join(dir, 'out', 'actual-liveDescriptions.json'), 'utf8'),
      );
    },
  );
  it('moves Compendium copies to their own file in the same commit, and stores them as before', async () => {
    const f = await setup();
    const compendium = {
      gid: '1',
      rowKey: 'Row',
      snapshot: { plain: 'Copy', runs: [{ text: 'Copy' }] },
      snapshotAt: '2026-11-03T00:00:00Z',
    };
    f.change(D, { 'tooltips/123.json': { ...f.tooltip, compendium } });
    const head = f.git.head(D)!;
    f.pub.bundle();
    const tree = f.git.tree(f.git.head('refs/heads/editor-data-bundle')!);
    const bundle = f.pub.read<{
      dataVersion: number;
      sourceCommit: string;
      tooltips: Record<string, object>;
      compendiumLinks: Record<string, { copy: string }>;
    }>(tree, 'bundle.json')!;
    const file = f.pub.read<{ sourceCommit: string; copies: Record<string, object> }>(
      tree,
      'compendium-copies.json',
    )!;
    expect(bundle.dataVersion).toBe(1);
    expect([bundle.sourceCommit, file.sourceCommit]).toEqual([head, head]);
    expect(bundle.tooltips[123]).not.toHaveProperty('compendium');
    const { copy, ...link } = bundle.compendiumLinks[123]!;
    expect({ ...link, snapshot: file.copies[copy] }).toEqual(compendium);
    expect(f.git.head(D)).toBe(head);
  });
  it('bundle.json never copies entry marks', async () => {
    const f = await setup();
    for (const marks of [
      {
        types: [],
        entries: { 123: [{ note: 'Retest' }] },
        compendium: { 123: { kind: 'no-match', by: 1, at: '2026-11-23T00:00:00Z' } },
      },
      'malformed',
    ]) {
      f.change(D, { 'config/marks.json': marks });
      f.pub.bundle();
      const bundle = f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
      expect(bundle).not.toHaveProperty('marks');
      expect(JSON.stringify(bundle)).not.toContain('Retest');
      expect(JSON.stringify(bundle)).not.toContain('no-match');
      expect(JSON.stringify(bundle)).not.toContain('malformed');
    }
  });

  it('publishes byte-identical output and digests with or without Compendium decisions', async () => {
    const publish = async (withDecisions: boolean) => {
      const f = await setup();
      if (withDecisions)
        f.change(D, {
          'config/marks.json': {
            types: [],
            entries: {},
            compendium: { 123: { kind: 'not-needed', by: 1, at: '2026-11-23T00:00:00Z' } },
          },
        });
      await f.request();
      await f.pub.operation(A);
      f.assertDone();
      return {
        live: f.git.tree(f.git.head(L)!)['liveDescriptions.json'],
        pushed: f.git.tree(f.git.head(D)!)['live/pushed.json'],
      };
    };
    expect(await publish(true)).toEqual(await publish(false));
  });

  it('bundle.json carries the globals catalogue at its head, in page order, with public sync', async () => {
    const f = await setup();
    const bundle = () =>
      f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
    const usages = () =>
      f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'global-usages.json',
      );
    f.pub.bundle();
    expect(bundle().globals).toBeNull();
    expect(usages()).toBeUndefined();
    const record = (id: string, name: string) => ({
      version: 1,
      id,
      kind: 'variables',
      name,
      revision: 'r1',
      nameHistory: [],
      definitions: {
        en: { body: name, revision: 'r1', updatedAt: '2026-11-18T00:00:00Z', updatedBy: 'a' },
      },
    });
    const [b, a, c] = [
      record('g_bbbbbbbb', 'Beta'),
      record('g_aaaaaaaa', 'Alpha'),
      record('g_cccccccc', 'Gamma'),
    ];
    const secret = 'producer detail: token=not-public';
    f.change(D, {
      'globals/catalog.json': { version: 1, lastPage: 1 },
      'globals/pages/p0.json': { version: 1, ids: [b.id, a.id], nextCursor: 'p1' },
      'globals/pages/p1.json': { version: 1, ids: [c.id], nextCursor: null },
      ...Object.fromEntries([a, b, c].map((entry) => [`globals/entries/${entry.id}.json`, entry])),
      'globals/sync.json': {
        version: 1,
        status: 'sync-failed',
        causeIds: ['cause1'],
        causeEntries: { cause1: b.id },
        lastFailure: secret,
      },
    });
    f.pub.bundle();
    expect(bundle().sourceCommit).toBe(f.git.head(D));
    expect(bundle().globals).toEqual({
      entries: [b, a, c],
      sync: {
        status: 'sync-failed',
        causeIds: ['cause1'],
        lastFailure: 'Sync failed.',
        causeEntries: { cause1: b.id },
      },
    });
    expect(JSON.stringify(bundle())).not.toContain(secret);
    f.options.aliasFacts = { generatorSha: f.options.generatorSha, items: {} };
    f.change(D, {
      'tooltips/123.json': {
        ...f.tooltip,
        text: { en: { ...f.tooltip.text.en!, text: 'Uses #Alpha' } },
      },
    });
    f.pub.bundle();
    expect(bundle().globals).not.toHaveProperty('usages');
    expect(usages()).toMatchObject({
      stamp: {
        version: 1,
        sourceCommit: f.git.head(D),
        itemsHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        aliasesHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      usages: {
        [b.id]: { tooltips: [], globals: [] },
        [a.id]: {
          tooltips: [
            {
              hash: 123,
              open: { variant: 123, lang: 'en', line: 1 },
              langs: ['en'],
              direct: true,
              members: 1,
              via: [],
            },
          ],
          globals: [],
        },
        [c.id]: { tooltips: [], globals: [] },
      },
    });
    // A broken catalogue is unavailable (null), never a partial list; tooltips still update.
    f.change(D, { 'globals/pages/p1.json': { version: 1, ids: ['g_dddddddd'], nextCursor: null } });
    f.pub.bundle();
    expect(bundle().sourceCommit).toBe(f.git.head(D));
    expect(bundle().globals).toBeNull();
    expect(usages()).toBeUndefined();
    expect(Object.keys(bundle().tooltips as object).length).toBeGreaterThan(0);
  });

  it('bundle.json carries maintainer sandbox picks only while the file holds some', async () => {
    const f = await setup();
    const bundle = () =>
      f.pub.read<Record<string, unknown>>(
        f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
        'bundle.json',
      )!;
    f.pub.bundle();
    expect(bundle()).not.toHaveProperty('sandboxPointers');
    f.change(D, { 'config/sandbox-pointers.json': { version: 1, pointers: {} } });
    f.pub.bundle();
    expect(bundle()).not.toHaveProperty('sandboxPointers');
    const picks = {
      version: 1,
      pointers: { 700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-12T20:00:00Z' } },
    };
    f.change(D, { 'config/sandbox-pointers.json': picks });
    f.pub.bundle();
    expect(bundle().sandboxPointers).toEqual(picks);
  });
  it('rejects a request terminally when the picks file is malformed', async () => {
    const f = await setup();
    f.change(D, { 'config/sandbox-pointers.json': { version: 1, pointers: { 700: { to: 1 } } } });
    await f.request();
    const before = f.git.head(L);
    await f.pub.run();
    expect(f.git.head(L)).toBe(before);
    expect(
      f.pub.read<{ result: { status: string; error: string } }>(
        f.git.tree(f.git.head(D)!),
        paths(A).log,
      )!.result,
    ).toMatchObject({ status: 'rejected', error: expect.stringContaining('sandbox-pointers') });
    // The bundle still updates; it leaves the malformed picks out.
    const bundle = f.pub.read<Record<string, unknown>>(
      f.git.tree(f.git.head('refs/heads/editor-data-bundle')!),
      'bundle.json',
    )!;
    expect(bundle.sourceCommit).toBe(f.git.head(D));
    expect(bundle).not.toHaveProperty('sandboxPointers');
  });
  it.each([false, true])(
    'guard closes a stray request (conflict=%s) without changing original log',
    async (conflict) => {
      const f = await setup();
      const original = await f.request();
      await f.pub.run();
      const head = f.git.head(L),
        log = f.git.tree(f.git.head(D)!)[paths(A).log];
      if (conflict) await f.request(A, [123], { 123: '0'.repeat(64) });
      else f.change(D, { [paths(A).request]: original.envelope });
      await f.pub.run();
      expect(f.git.head(L)).toBe(head);
      const t = f.git.tree(f.git.head(D)!);
      expect(t[paths(A).log]).toBe(log);
      expect(f.pub.read(t, paths(A).log.replace('.json', '.dup-1.json'))).toMatchObject({
        status: conflict ? 'conflict' : 'duplicate',
      });
    },
  );
  it('CAS request creation reconciles duplicate/lost-202, delayed create after RECORD, and landed timeout', async () => {
    const f = await setup();
    const h = f.git.head(D)!;
    const { payload, envelope } = await f.request();
    const requestHead = f.git.head(D)!;
    const renamed = {
      ...payload,
      createdAt: '2027-01-01T00:00:00.000Z',
      requester: { id: 1, login: 'renamed' },
    };
    expect(await publishIntentDigest(renamed)).toBe(payload.intentDigest);
    expect(classifyPublishIntent(payload.intentDigest, payload).status).toBe('pending');
    expect(classifyPublishIntent('f'.repeat(64), payload).status).toBe('conflict');
    expect(() =>
      validatePublishBody(
        { opId: A, hashes: payload.hashes, expected: payload.expected },
        pushTime,
        false,
      ),
    ).not.toThrow();
    // A second creator prepared on the same H is delayed until after RECORD deletes the request.
    const delayed = f.git.commit(
      h,
      { ...f.git.tree(h), [paths(A).request]: f.git.writeBlob(encode(envelope)) },
      'Delayed duplicate',
    );
    await f.pub.run();
    f.assertDone();
    expect(() => f.git.cas(D, h, delayed)).toThrow(RefRace);
    const log = f.pub.read<{ intentDigest: string; result: unknown }>(
      f.git.tree(f.git.head(D)!),
      paths(A).log,
    )!;
    expect(classifyPublishIntent(payload.intentDigest, undefined, log)).toEqual({
      status: 'complete',
      result: log.result,
    });
    expect(f.git.tree(f.git.head(D)!)[paths(A).request]).toBeUndefined();
    // The timed-out create landed at requestHead: reread that authoritative head, no new write.
    expect(
      classifyPublishIntent(
        payload.intentDigest,
        JSON.parse(
          f.pub.read<{ payload: string }>(f.git.tree(requestHead), paths(A).request)!.payload,
        ),
      ).status,
    ).toBe('pending');
  });
  it('bundle repairs after an empty run and refuses a source regression', async () => {
    const f = await setup();
    await f.pub.run();
    const first = f.git.head('refs/heads/editor-data-bundle')!;
    f.change(D, { 'save.json': 1 });
    await f.pub.run();
    const newer = f.git.head('refs/heads/editor-data-bundle')!;
    expect(newer).not.toBe(first);
    const bundle = f.pub.read<{ sourceCommit: string }>(f.git.tree(newer), 'bundle.json')!;
    expect(bundle.sourceCommit).toBe(f.git.head(D));
    const unrelated = f.git.commit(undefined, f.git.tree(f.git.head(D)!), 'Unrelated data');
    if (transport === 'remote') {
      expect(() => f.git.cas(D, f.git.head(D), unrelated)).toThrow('monotonically');
      return;
    }
    f.git.cas(D, f.git.head(D), unrelated);
    expect(() => f.pub.bundle()).toThrow('backwards');
    expect(f.git.head('refs/heads/editor-data-bundle')).toBe(newer);
  });
  it('a bundle push carries both report catalogs forward and adds the sandbox picks', async () => {
    const f = await setup();
    const ref = 'refs/heads/editor-data-bundle',
      source = f.git.head(D)!;
    const catalogs = {
      'report-items.json': `{"v":1,"sourceCommit":"${source}","items":{"123":{"name":"Thing"}}}
`,
      'report-items.worker.json': `{"v":1,"sourceCommit":"${source}","items":{"123":{}}}
`,
    };
    const seeded: Tree = { 'bundle.json': f.git.writeBlob(encode({ sourceCommit: source })) };
    for (const [p, bytes] of Object.entries(catalogs)) seeded[p] = f.git.writeBlob(bytes);
    f.git.cas(ref, undefined, f.git.commit(undefined, seeded, 'Bundle editor data'));
    const picks = {
      version: 1,
      pointers: { 700: { to: 123, candidates: [123, 124], by: 1, at: '2026-11-12T20:00:00Z' } },
    };
    f.change(D, { 'config/sandbox-pointers.json': picks });
    f.pub.bundle();
    const tree = f.git.tree(f.git.head(ref)!);
    expect(Object.keys(tree).sort()).toEqual(
      [
        'bundle.json',
        'compendium-copies.json',
        'report-items.json',
        'report-items.worker.json',
      ].sort(),
    );
    for (const [p, bytes] of Object.entries(catalogs)) expect(f.git.blob(tree[p]!)).toBe(bytes);
    expect(f.pub.read<{ sandboxPointers: unknown }>(tree, 'bundle.json')!.sandboxPointers).toEqual(
      picks,
    );
  });
  it('bundle pushes, dry-run included, carry the report catalogs forward byte-identical', async () => {
    const f = await setup();
    const ref = 'refs/heads/editor-data-bundle',
      source = f.git.head(D)!;
    // The bundle.yml shape: an orphan commit holding bundle.json and both report catalogs.
    const catalogs = {
      'report-items.json': `{"v":1,"sourceCommit":"${source}","items":{"123":{"name":"Thing"}}}\n`,
      'report-items.worker.json': `{"v":1,"sourceCommit":"${source}","items":{"123":{}}}\n`,
    };
    const seeded: Tree = { 'bundle.json': f.git.writeBlob(encode({ sourceCommit: source })) };
    for (const [p, bytes] of Object.entries(catalogs)) seeded[p] = f.git.writeBlob(bytes);
    const prior = f.git.commit(undefined, seeded, 'Bundle editor data');
    f.git.cas(ref, undefined, prior);
    const latest = f.change(D, { 'save.json': 1 });
    const checkoutRoot = mkdtempSync(join(tmpdir(), 'carry-pipeline-'));
    roots.push(checkoutRoot);
    const checkout = join(checkoutRoot, 'checkout');
    execFileSync('git', ['clone', '--branch', 'editor-data', '--', f.upstream, checkout], {
      stdio: 'pipe',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              algorithm: 'Ed25519',
              publicKey: f.options.publicKey,
              fingerprint: f.options.keyFingerprint,
            }),
          ),
      ),
    );
    await runPipeline(
      checkout,
      {
        ...f.options,
        repo: 'Database-Clarity/Live-Clarity-Database',
        keyEndpoint: 'https://worker.invalid/publish/key',
      },
      join(checkoutRoot, 'artifacts'),
    );
    const carried = (next: string, parent: string, sourceCommit: string) => {
      const before = f.git.tree(parent),
        after = f.git.tree(next);
      expect(Object.keys(after).sort()).toEqual(
        [...new Set([...Object.keys(before), 'compendium-copies.json'])].sort(),
      );
      for (const p of Object.keys(catalogs)) {
        expect(after[p]).toBe(before[p]);
        expect(f.git.blob(after[p])).toBe(catalogs[p as keyof typeof catalogs]);
      }
      expect(after['bundle.json']).not.toBe(before['bundle.json']);
      expect(f.pub.read<{ sourceCommit: string }>(after, 'bundle.json')!.sourceCommit).toBe(
        sourceCommit,
      );
      expect(
        execFileSync('git', ['--git-dir', f.upstream, 'rev-parse', `${next}^`], {
          encoding: 'utf8',
        }).trim(),
      ).toBe(parent);
    };
    const dryRun = f.git.head(ref)!;
    carried(dryRun, prior, latest);
    // The direct bundle path (the remote transport's CAS included) carries them forward, too.
    const newer = f.change(D, { 'save.json': 2 });
    f.pub.bundle();
    carried(f.git.head(ref)!, dryRun, newer);
  });
  it.each([false, true])(
    'create transport timeout rereads authoritative head (landed=%s)',
    async (landed) => {
      const f = await setup();
      const { payload } = await f.request();
      const t = f.git.tree(f.git.head(D)!);
      delete t[paths(A).request];
      f.git.cas(D, f.git.head(D), f.git.commit(f.git.head(D), t, 'Remove seed request'));
      const cas = f.git.cas.bind(f.git);
      let calls = 0;
      f.git.cas = (ref, old, next) => {
        if (ref === D && ++calls === 1) {
          if (landed) cas(ref, old, next);
          throw new Error('create timeout');
        }
        cas(ref, old, next);
      };
      // This fixture's opId timestamp, rather than the publisher clock, bounds initial creation.
      // Use the exact ULID time derived from its Crockford prefix.
      const time = [...A.slice(0, 10)].reduce(
        (n, c) => n * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(c),
        0,
      );
      expect(await createRequest(f.git, payload, () => time, f.sign)).toEqual({
        status: 'pending',
      });
      const before = f.git.head(D);
      expect(
        await createRequest(
          f.git,
          { ...payload, requester: { id: 1, login: 'renamed' } },
          () => time + 999999999,
          f.sign,
        ),
      ).toEqual({ status: 'pending' });
      expect(f.git.head(D)).toBe(before);
      expect(
        await createRequest(
          f.git,
          { ...payload, expected: { 123: '0'.repeat(64) } },
          () => time,
          f.sign,
        ),
      ).toEqual({ status: 'conflict' });
      await f.pub.run();
      f.assertDone();
      expect((await createRequest(f.git, payload, () => time + 999999999, f.sign)).status).toBe(
        'complete',
      );
    },
  );
  it('fixed-now golden matches guarded pushLive byte for byte and pushed map', async () => {
    // Retain the afa1e8e stamp oracle; re-pin push.ts for its reviewed native refusal
    // and budget checks, the link-only empty-description guard, and the set-bonus hold; the
    // element-tag export hold is lifted (exportLegacy lowers; untagged pushes write the same bytes).
    // Re-pin S3's head-coherent selection, pick cleanup scope, and absent-config fast path.
    // Re-pinned for sandbox picks: push merges config/sandbox-pointers.json (core
    // mergeSandboxPointers) like the publisher, and merges live perks with core mergeLivePerks
    // (keys the picks file names are recomputed); with no picks file, as here, every byte is the same.
    // Re-pinned for error-log redaction, and removal of the unused publisher PIN read.
    // Re-pinned for global-metadata detection and refusal of the non-atomic fallback
    // writer. With no global metadata, the golden consumer bytes remain unchanged.
    // Re-pinned for alias group removals: an unpublished removed member keeps its live stub. With
    // no removals in the config, as here, every byte is the same.
    // Re-pinned for cleared removals: this route refuses a published tooltip whose English was
    // cleared. With no cleared tooltip, as here, every byte is the same.
    // Re-pinned for the engine check on native enhanced markup. This fixture still exercises
    // the file-SHA writer and verifies consumer byte parity.
    // Re-pinned for groups a perk has left: push passes the config's groups to mergeLivePerks, so
    // that perk keeps its live stub. With every grouped perk still fitting, as here, every byte is
    // the same.
    // Re-pinned for a removed member's retained stub: push widens its aliases by the entry the
    // stub shows, not the removal record's group. With no removals in the config, as here, every
    // byte is the same.
    // Re-pinned for element tags: exportLegacy keeps them for the publisher, so push asks it to
    // lower them, as before. An untagged push writes the same bytes.
    for (const [path, expected] of [
      ['apps/worker/src/push.ts', '9869256bc1eff83791af2d9999967b9cfae52fe7'],
      ['apps/worker/src/stamp.ts', 'debdbefc1657c970f27b1304e4c8ea509c54b4a1'],
    ]) {
      const content = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
      expect(
        createHash('sha1')
          .update(`blob ${Buffer.byteLength(content)}\0`)
          .update(content)
          .digest('hex'),
      ).toBe(expected);
    }
    vi.useFakeTimers({ toFake: ['Date'], now: pushTime });
    const worker = new Fixture(await makePrivateKey());
    const values = await seedPushGroups(worker);
    const f = await setup();
    f.options.aliases = worker.aliases;
    f.options.facts = {
      123: { name: 'Demo perk', type: 'Weapon Perk', itemHash: 456, itemName: 'Demo item' },
      234: { name: 'Member 234', type: 'Weapon Perk', itemHash: 2234 },
      345: { name: 'Member 345', type: 'Weapon Perk', itemHash: 2345 },
      456: { name: 'Member 456', type: 'Weapon Perk', itemHash: 2456 },
    };
    f.change(D, worker.current());
    worker.live.perks = {
      ...f.pub.read<{ perks: Record<string, unknown> }>(
        f.git.tree(f.git.head(L)!),
        'liveDescriptions.json',
      )!.perks,
      ...(worker.live.perks as Record<string, unknown>),
    };
    // This oracle now crosses the real consumer boundary, which reads both editor forms.
    for (const perk of Object.values(
      worker.live.perks as Record<
        string,
        { editor?: Record<string, { main: string; secondary?: string }> }
      >,
    ))
      for (const text of Object.values(perk.editor ?? {})) text.secondary ??= text.main;
    f.change(L, { 'liveDescriptions.json': worker.live });
    const expected = {
      123: await publishableHash(values.changed, worker.aliases),
      234: await publishableHash(values.unchanged, worker.aliases),
    };
    await f.request(A, [123, 234], expected);
    const response = await worker.request(
      '/push-live',
      'POST',
      { hashes: [123, 234], expected },
      1,
    );
    expect(response.status).toBe(200);
    await f.pub.run();
    f.assertDone();
    expect(f.git.blob(f.git.tree(f.git.head(L)!)['liveDescriptions.json'])).toBe(
      encode(worker.live),
    );
    expect(f.pub.read(f.git.tree(f.git.head(D)!), 'live/pushed.json')).toEqual(
      worker.current()['live/pushed.json'],
    );
  });
  it.each([
    ['stale', false],
    ['stale', true],
    ['rejected', false],
    ['rejected', true],
  ] as const)(
    'RECORD closes a replacement while recording %s (same intent=%s)',
    async (status, sameIntent) => {
      const f = await setup();
      const original = await f.request();
      const oldBlob = f.git.tree(f.git.head(D)!)[paths(A).request];
      await f.request(A, [123], sameIntent ? undefined : { 123: 'b'.repeat(64) }, {
        createdAt: '2026-11-03T13:00:00.000Z',
      });
      const replaced = f.git.tree(f.git.head(D)!)[paths(A).request];
      expect(replaced).not.toBe(oldBlob);
      await f.pub.record(A, undefined, undefined, { status }, oldBlob);
      const tree = f.git.tree(f.git.head(D)!);
      expect(tree[paths(A).request]).toBeUndefined();
      expect(
        f.pub.read<{ status: string; requestBlob: string }>(
          tree,
          paths(A).log.replace('.json', '.dup-1.json'),
        ),
      ).toEqual({ status: sameIntent ? 'duplicate' : 'conflict', requestBlob: replaced });
      expect(f.pub.read<{ intentDigest: string }>(tree, paths(A).log)?.intentDigest).toBe(
        original.payload.intentDigest,
      );
    },
  );

  it('preserves executable, symlink and gitlink modes (simulator fails closed)', async () => {
    const f = await setup();
    await f.request();
    const store = (text: string) => f.git.git(['hash-object', '-w', '--stdin'], text).trim();
    for (const ref of [D, L]) {
      const h = f.git.head(ref)!;
      f.git.git(['read-tree', h]);
      f.git.git(
        ['update-index', '-z', '--index-info'],
        `100755 ${store('exec bytes')}\texecutable\0` +
          `120000 ${store('executable')}\tlink\0` +
          `160000 ${h}\tmodule\0`,
      );
      const root = f.git.git(['write-tree']).trim();
      const c = f.git.git(['commit-tree', root, '-p', h], 'Modes').trim();
      f.git.cas(ref, h, c);
    }
    if (transport === 'simulator') {
      expect(() => f.git.tree(f.git.head(D)!)).toThrow('Only plain blob');
      return;
    }
    await f.pub.run();
    f.assertDone();
    for (const ref of [D, L]) {
      const entries = f.git.git(['ls-tree', f.git.head(ref)!]);
      expect(entries).toMatch(/100755 blob [a-f0-9]+\texecutable/);
      expect(entries).toMatch(/120000 blob [a-f0-9]+\tlink/);
      expect(entries).toMatch(/160000 commit [a-f0-9]+\tmodule/);
    }
  });
  it.each(['landed', 'not-landed'] as const)(
    'subprocess boundary disconnect: %s',
    async (fault) => {
      const f = await setup();
      if (!(f.git instanceof RemoteRepository)) return;
      await f.request();
      const remoteGit = f.git.remoteGit.bind(f.git);
      let injected = false;
      f.git.remoteGit = (args) => {
        if (!injected && args[0] === 'push' && args.at(-1)?.endsWith(`:${L}`)) {
          injected = true;
          if (fault === 'landed') remoteGit(args);
          throw new Error('Injected disconnect after receive-pack');
        }
        return remoteGit(args);
      };
      if (fault === 'not-landed') {
        await expect(f.pub.run()).rejects.toThrow('Injected disconnect');
        expect(f.pub.receipt(f.git.head(L)!, A)).toBeUndefined();
        expect(f.git.head(paths(A).candidate)).toBeDefined();
      }
      await f.pub.run();
      expect(injected).toBe(true);
      f.assertDone();
    },
  );
  it('fails closed before credentials or network access when remote config is OFF', async () => {
    const f = await setup();
    const tokenRead = vi.fn(),
      networkFetch = vi.fn();
    vi.stubGlobal('fetch', networkFetch);
    const remoteGit = vi.spyOn(RemoteRepository.prototype, 'remoteGit');
    const originalEnv = process.env;
    process.env = new Proxy(originalEnv, {
      get(target, key) {
        if (key === 'GITHUB_TOKEN') tokenRead();
        return Reflect.get(target, key);
      },
    });
    try {
      await expect(
        runPipeline(
          '.',
          {
            ...f.options,
            repo: 'Database-Clarity/Live-Clarity-Database',
            keyEndpoint: 'https://worker.invalid',
            publishWritesEnabled: true,
          },
          join(f.upstream, 'out'),
          true,
        ),
      ).rejects.toThrow('disabled by config');
      expect(tokenRead).not.toHaveBeenCalled();
      expect(networkFetch).not.toHaveBeenCalled();
      expect(remoteGit).not.toHaveBeenCalled();
      expect(existsSync(join(f.upstream, 'out'))).toBe(false);
    } finally {
      process.env = originalEnv;
      remoteGit.mockRestore();
    }
  });
  it('fails closed the same way when the build is ON but the installed config is not', async () => {
    publisherConfig.enabled = true;
    const f = await setup();
    const tokenRead = vi.fn(),
      networkFetch = vi.fn();
    vi.stubGlobal('fetch', networkFetch);
    const remoteGit = vi.spyOn(RemoteRepository.prototype, 'remoteGit');
    const originalEnv = process.env;
    process.env = new Proxy(originalEnv, {
      get(target, key) {
        if (key === 'GITHUB_TOKEN') tokenRead();
        return Reflect.get(target, key);
      },
    });
    try {
      await expect(
        runPipeline(
          '.',
          {
            ...f.options,
            repo: 'Database-Clarity/Live-Clarity-Database',
            keyEndpoint: 'https://worker.invalid',
            publishWritesEnabled: false,
          },
          join(f.upstream, 'out'),
          true,
        ),
      ).rejects.toThrow('disabled by config');
      expect(tokenRead).not.toHaveBeenCalled();
      expect(networkFetch).not.toHaveBeenCalled();
      expect(remoteGit).not.toHaveBeenCalled();
      expect(existsSync(join(f.upstream, 'out'))).toBe(false);
    } finally {
      process.env = originalEnv;
      publisherConfig.enabled = false;
      remoteGit.mockRestore();
    }
  });
}
