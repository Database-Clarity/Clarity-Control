// build-site (spec section 3): builds data.d2clarity.com from the effective publish pin and the
// project configs, into a folder the workflow then deploys (one atomic Pages deployment).
//
//   build-site.mjs locate --out <state.json> (--pages-project <name> | --pages-sim <dir>)
//   build-site.mjs build  --state <state.json> --converter <dir> --live <dir> --pins <dir>
//                         --exports <dir> --generator <dir> --out <dir> [--result <file>]
//                         [--manifest-file <cached-pinned-Bungie-manifest.json>]
//   build-site.mjs child  (internal: one build process of the pool)
//
// Configs are data only: they are read from files by Node and never reach a shell, a workflow
// expression, or an eval. Nothing here commits to any repository.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type * as Engine from '../index.js';
import type * as ConfigModule from '../config.js';
import type { ExportConfig, ExportFile } from '../v2/config.js';
import { isCategoryValueMarker, markerChange, markerSet } from '../v2/markers.js';
import { configurableFormatVersion } from '../v2/vocabulary.js';
import { formatChange } from './format-change.js';
import { locatePages, locateSim, type SiteState } from './pages.js';
import { effectivePin, isPinId, type Pin } from './pins.js';
import { BuildPool, childMain, type BuildJob, type BuildResult } from './pool.js';
import { referenceProject } from './reference/project.js';
import { referenceSite } from './reference/site.js';
import { readReferenceInventory } from './reference/manifest.js';
import {
  ensureCommit,
  fetchBytes,
  git,
  gitShow,
  intOption,
  json,
  parseArgs,
  readJson,
  required,
  sha256,
  stepSummary,
  writeFile,
} from './util.js';

/** Limits (spec section 3). */
export const siteLimits = {
  projects: 40,
  maxBytes: 25 * 1024 * 1024,
  fileTimeoutMs: 20_000,
  pool: 2,
  carryAfterMs: 8 * 60_000,
  budgetMs: 10 * 60_000,
  snapshotsCarried: 3,
};

export const manifestVersion = 1;
export type ManifestFile = {
  sha256: string;
  bytes: number;
  /** ISO time the bytes last changed. */
  lastUpdate: string;
  /** ISO time of the last successful build (rotation: least recently built first). */
  lastBuilt?: string;
  outcome: 'built' | 'carried' | 'frozen';
  /** Retained old URL: keeps updating until then. */
  retainUntil?: string;
  /** This URL has been served with the active Bungie-identical exclusion. */
  omitsBungieIdentical?: true;
  /** Vocabulary of the published bytes (spec section 5). */
  markers?: string[];
  /** Languages the published bytes hold (index.json keeps them while the bytes are carried). */
  languages?: string[];
  /** Retained entries: the vocabulary on the day the URL was retained. */
  baseline?: string[];
};
export type Manifest = {
  manifestVersion: 1;
  buildId: string;
  builtAt: string;
  pinId: string;
  files: Record<string, ManifestFile>;
  /**
   * ISO time each path last started a build, whatever its outcome (published or not): rotation
   * order, so failures, freezes, and new files never starve the rest.
   */
  attempts?: Record<string, string>;
  snapshots: { buildId: string; files: Record<string, string> }[];
};
export type SiteNotice = {
  project?: string;
  file?: string;
  path?: string;
  kind:
    | 'invalid-config'
    | 'over-limit'
    | 'build-failed'
    | 'carried-forward'
    | 'not-published'
    | 'frozen'
    | 'retained-ends'
    | 'budget'
    | 'compile'
    | 'invalid-changelog';
  message: string;
  /** The engine's own notice (kind `compile`), as index.json lists it. */
  detail?: Record<string, unknown>;
  /** A file that did not update: since when, the run that says why, and whether trying again helps. */
  failed?: { since: string; run?: string; retry: boolean };
};

/** Kinds that mean a file did not update. A freeze is protection, not a failure. */
const failureKinds = new Set<SiteNotice['kind']>([
  'invalid-config',
  'over-limit',
  'build-failed',
  'carried-forward',
  'not-published',
  'budget',
]);

const snapshotNames = ['engine.mjs', 'input.json', 'identical.json', 'catalog.json'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isIsoTime = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));
const isStrings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const isManifestFile = (file: unknown) =>
  isRecord(file) &&
  typeof file.sha256 === 'string' &&
  /^[0-9a-f]{64}$/.test(file.sha256) &&
  Number.isSafeInteger(file.bytes) &&
  (file.bytes as number) >= 0 &&
  isIsoTime(file.lastUpdate) &&
  (file.lastBuilt === undefined || isIsoTime(file.lastBuilt)) &&
  ['built', 'carried', 'frozen'].includes(file.outcome as string) &&
  (file.retainUntil === undefined || typeof file.retainUntil === 'string') &&
  (file.omitsBungieIdentical === undefined || file.omitsBungieIdentical === true) &&
  (file.markers === undefined || isStrings(file.markers)) &&
  (file.languages === undefined || isStrings(file.languages)) &&
  (file.baseline === undefined || isStrings(file.baseline));

/** The whole manifest contract; anything else on a project with deployments stops the deploy. */
export function checkManifest(value: unknown): Manifest {
  const manifest = value as Manifest;
  const ok =
    isRecord(value) &&
    manifest.manifestVersion === manifestVersion &&
    typeof manifest.buildId === 'string' &&
    /^[0-9a-f]{16}$/.test(manifest.buildId) &&
    isIsoTime(manifest.builtAt) &&
    isPinId(manifest.pinId) &&
    isRecord(manifest.files) &&
    Object.entries(manifest.files).every(
      ([path, file]) => safeSitePath(path) && isManifestFile(file),
    ) &&
    (manifest.attempts === undefined ||
      (isRecord(manifest.attempts) &&
        Object.entries(manifest.attempts).every(
          ([path, time]) => safeSitePath(path) && isIsoTime(time),
        ))) &&
    Array.isArray(manifest.snapshots) &&
    manifest.snapshots.length > 0 &&
    manifest.snapshots.length <= siteLimits.snapshotsCarried + 1 &&
    manifest.snapshots.every(
      (snapshot) =>
        isRecord(snapshot) &&
        typeof snapshot.buildId === 'string' &&
        /^[0-9a-f]{16}$/.test(snapshot.buildId) &&
        isRecord(snapshot.files) &&
        snapshotNames.every((name) => /^[0-9a-f]{64}$/.test(String(snapshot.files[name] ?? ''))),
    ) &&
    manifest.snapshots[0]!.buildId === manifest.buildId;
  if (!ok) throw new Error('The current site manifest is malformed');
  return manifest;
}

/** Relative site path with plain segments only (no traversal, no absolute paths). */
export const safeSitePath = (path: string) =>
  /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(path) &&
  !path.split('/').includes('..');

// --- locate ------------------------------------------------------------------------------------

async function locate(options: Record<string, string>) {
  const out = required(options, 'out');
  let state: SiteState;
  if (options['pages-sim']) state = locateSim(options['pages-sim']);
  else {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!token || !account)
      throw new Error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required');
    state = await locatePages(account, required(options, 'pages-project'), token);
  }
  writeFile(out, json(state));
  console.log(
    state.zeroDeployments
      ? 'Pages project has zero deployments (bootstrap)'
      : `Served deployment ${state.deployment.id}`,
  );
}

// --- build -------------------------------------------------------------------------------------

type Entry = {
  /** Unique job identity, including distinct retained language subsets in one folder. */
  key?: string;
  project: string;
  /** The file's URL key (engine filePath): its URL, or its language folder. */
  path: string;
  /** The URLs it publishes: one, or one per language. */
  urls: { path: string; languages: string[] }[];
  fileId: string;
  file: ExportFile;
  kind: 'active' | 'retained' | 'expired';
  until?: string;
};

type Outcome = { file: ManifestFile; bytes?: Uint8Array; from?: string };

/**
 * The pinned items, plus the last known item of every published row whose item Bungie removed. The
 * row stays published until a maintainer's removal is, and its category is only in the item list,
 * so it comes from the generator's own history. Without such rows, no history is read. An item that
 * cannot be found fails the build: its row would leave the files without anyone deciding it. A row
 * without English text is in no file, so it needs no item.
 */
export function withRemovedItems(
  generatorDir: string,
  generatorSha: string,
  items: Engine.Catalog['items'],
  perks: Engine.LegacyInput['perks'],
): Engine.Catalog['items'] {
  const lost = new Set<string>();
  for (const [hash, row] of Object.entries(perks)) {
    const owner = 'aliasOf' in row && row.aliasKind === 'sandbox' ? String(row.aliasOf) : hash;
    const source = 'aliasOf' in row ? perks[row.aliasOf] : row;
    const text = source && 'editor' in source && source.editor.en?.main.trim();
    if (text && Number(owner) >= 50 && !items[owner]) lost.add(owner);
  }
  if (!lost.size) return items;
  const path = 'templates/v2/items.json';
  const fail = (why: string) => {
    throw new Error(
      `Published tooltips are missing from the item list (${[...lost].slice(0, 10).join(', ')}${lost.size > 10 ? `, and ${lost.size - 10} more` : ''}), and their last known category cannot be read: ${why}`,
    );
  };
  if (git(generatorDir, ['rev-parse', '--is-shallow-repository']).trim() === 'true')
    fail('the generator checkout is shallow. Check it out with its full history (fetch-depth: 0).');
  const found: Record<string, Engine.Catalog['items'][string]> = {};
  const commits = git(generatorDir, [
    'log',
    '--format=%H',
    '--diff-filter=AM',
    generatorSha,
    '--',
    path,
  ]);
  for (const commit of commits.split(/\r?\n/).filter(Boolean)) {
    const bytes = gitShow(generatorDir, commit, path);
    if (!bytes) fail(`${path} is missing at generator ${commit}.`);
    const older = JSON.parse(bytes!.toString('utf8')) as Engine.Catalog['items'];
    const entries = older && typeof older === 'object' ? Object.entries(older) : [];
    if (
      !entries.length ||
      entries.some(
        ([hash, item]) =>
          !/^\d+$/.test(hash) || typeof item?.categoryId !== 'string' || !item.categoryId,
      )
    )
      fail(`${path} at generator ${commit} is not a list of items with a categoryId.`);
    for (const hash of lost)
      if (older[hash]) {
        found[hash] = older[hash];
        lost.delete(hash);
      }
    if (!lost.size) break;
  }
  if (lost.size) fail(`no version of ${path} in the generator's history has them.`);
  return { ...items, ...found };
}

export async function buildSite(options: Record<string, string>) {
  const started = Date.now();
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('--now must be an ISO time');
  const nowIso = now.toISOString();
  const limits = {
    ...siteLimits,
    projects: intOption(options, 'projects', siteLimits.projects),
    maxBytes: intOption(options, 'max-bytes', siteLimits.maxBytes),
    fileTimeoutMs: intOption(options, 'file-timeout', siteLimits.fileTimeoutMs),
    pool: intOption(options, 'pool', siteLimits.pool) || 1,
    carryAfterMs: intOption(options, 'carry-after', siteLimits.carryAfterMs),
    budgetMs: intOption(options, 'budget', siteLimits.budgetMs),
  };
  const script = options.script ?? fileURLToPath(import.meta.url);
  const out = required(options, 'out');
  const resultPath = options.result;
  const notices: SiteNotice[] = [];
  const finish = (result: Record<string, unknown>) => {
    if (resultPath) writeFile(resultPath, json(result));
    const output = process.env.GITHUB_OUTPUT;
    if (output) writeFile(output, `deploy=${result.deploy === true}\n`);
  };

  const state = readJson<SiteState>(required(options, 'state'));
  const liveDir = required(options, 'live');
  const pinsDir = required(options, 'pins');
  const converterDir = required(options, 'converter');
  const generatorDir = required(options, 'generator');
  const exportsDir = required(options, 'exports');

  // 1. The current site manifest, from the served deployment's own URL. Missing or corrupt on a
  //    project that has deployments: nothing deploys (the previous deployment stays).
  let previous: Manifest | undefined;
  const previousUrl = state.zeroDeployments ? undefined : state.deployment.url;
  if (previousUrl) {
    const bytes = await fetchBytes(`${previousUrl}_build/manifest.json`);
    previous = checkManifest(JSON.parse(new TextDecoder().decode(bytes)));
  }

  // 2. The effective pin (read-only). Before the first pin, a site run waits (bootstrap waits).
  const liveHead = git(liveDir, ['rev-parse', 'HEAD']);
  const effective = effectivePin(pinsDir, liveDir, liveHead);
  if (!effective) {
    console.log('No publish pin yet: the site waits for the first legacy run');
    finish({ deploy: false, reason: 'no-pin' });
    return;
  }
  const pin = effective.pin;

  // 3. The pinned input, catalog, manifest list, and engine: one immutable snapshot.
  ensureCommit(converterDir, pin.converterSha);
  const inputBytes = gitShow(converterDir, pin.converterSha, 'liveDescriptions.json');
  if (!inputBytes || sha256(inputBytes) !== pin.inputSha256)
    throw new Error(`liveDescriptions.json at ${pin.converterSha} does not match the pin`);
  ensureCommit(generatorDir, pin.generatorSha);
  const catalogPart = (name: string) => {
    const bytes = gitShow(generatorDir, pin.generatorSha, `templates/v2/${name}`);
    if (!bytes) throw new Error(`templates/v2/${name} is missing at generator ${pin.generatorSha}`);
    return JSON.parse(bytes.toString('utf8')) as unknown;
  };
  const catalog = {
    items: withRemovedItems(
      generatorDir,
      pin.generatorSha,
      catalogPart('items.json') as Engine.Catalog['items'],
      (JSON.parse(inputBytes.toString('utf8')) as Engine.LegacyInput).perks,
    ),
    categories: catalogPart('categories.json'),
  };
  // The engine the pin names: `.exports/` at pin.converterSha, the copy that built the legacy
  // files (never the installed head copy that runs this script).
  const work = mkdtempSync(join(tmpdir(), 'build-site-'));
  const engineDir = join(work, 'engine');
  const exportsListing = git(converterDir, [
    'ls-tree',
    '--name-only',
    `${pin.converterSha}:.exports`,
  ]);
  for (const name of exportsListing
    .split(/\r?\n/)
    .filter((file) => /^[A-Za-z0-9._-]+$/.test(file))) {
    const bytes = gitShow(converterDir, pin.converterSha, `.exports/${name}`);
    if (bytes) writeFile(join(engineDir, name), bytes);
  }
  if (!existsSync(join(engineDir, 'engine.mjs')) || !existsSync(join(engineDir, 'config.mjs')))
    throw new Error(`.exports/ at converter ${pin.converterSha} has no engine`);
  const enginePin = existsSync(join(engineDir, 'PIN'))
    ? readFileSync(join(engineDir, 'PIN'), 'utf8').trim()
    : '';
  if (enginePin !== pin.engine)
    throw new Error(
      `The engine at ${pin.converterSha} (${enginePin}) is not the pinned one (${pin.engine})`,
    );
  const snapshotBytes: Record<(typeof snapshotNames)[number], Uint8Array> = {
    'engine.mjs': readFileSync(join(engineDir, 'engine.mjs')),
    'input.json': inputBytes,
    'identical.json': new TextEncoder().encode(JSON.stringify(pin.hashes)),
    'catalog.json': new TextEncoder().encode(JSON.stringify(catalog)),
  };
  const snapshotShas = Object.fromEntries(
    snapshotNames.map((name) => [name, sha256(snapshotBytes[name])]),
  ) as Record<(typeof snapshotNames)[number], string>;
  const buildId = sha256(snapshotNames.map((name) => snapshotShas[name]).join('\n')).slice(0, 16);

  const engine = (await import(pathToFileURL(join(engineDir, 'engine.mjs')).href)) as typeof Engine;
  // Config-only builds may run after installation but before a matching legacy publish pin.
  if (
    !engine.supportedFormatVersions?.includes(configurableFormatVersion) ||
    !engine.itemKeys?.includes('parentHash')
  ) {
    console.log('The site waits for a publish pin with the current format v2 vocabulary');
    finish({ deploy: false, reason: 'format-pin' });
    return;
  }
  const config = (await import(
    pathToFileURL(join(engineDir, 'config.mjs')).href
  )) as typeof ConfigModule;
  // Older pins have only protected entries and no deletion-policy export. Script upgrades
  // must keep working with those pins during config-only builds and failed manifest updates.
  const deletesRetained = config.deletesRetained ?? (() => false);

  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
  mkdirSync(out, { recursive: true });
  for (const name of snapshotNames) writeFile(join(work, name), snapshotBytes[name]);

  // 4. Projects (configs read as files; invalid ones carry their published files forward).
  const projectsDir = join(exportsDir, 'projects');
  const configFiles = existsSync(projectsDir)
    ? readdirSync(projectsDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];
  // The project bound covers everything served, built or carried: projects that already have
  // published files take the slots first (their URLs stay), then new ones by id; a project past
  // the bound is neither built nor carried. An invalid config with nothing published takes none.
  const published = (id: string) =>
    Object.keys(previous?.files ?? {}).some((path) => path.startsWith(`${id}/`));
  const parsedConfigs: { id: string; name: string; parsed?: ExportConfig; error?: string }[] = [];
  for (const name of configFiles) {
    const id = name.slice(0, -'.json'.length);
    if (id === 'reference' || !engine.isValidId(id)) {
      notices.push({
        project: id,
        kind: 'invalid-config',
        message: `${name}: not a valid project id`,
      });
      continue;
    }
    try {
      const parsed = config.migrateConfig(
        JSON.parse(readFileSync(join(projectsDir, name), 'utf8')),
      );
      if (parsed.id !== id) throw new Error(`id "${parsed.id}" differs from the file name`);
      parsedConfigs.push({ id, name, parsed });
    } catch (error) {
      parsedConfigs.push({ id, name, error: (error as Error).message.slice(0, 300) });
    }
  }
  parsedConfigs.sort(
    (a, b) => Number(published(b.id)) - Number(published(a.id)) || a.id.localeCompare(b.id),
  );
  const configs: ExportConfig[] = [];
  const brokenProjects: string[] = [];
  let slots = 0;
  for (const { id, name, parsed, error } of parsedConfigs) {
    if (!parsed && !published(id)) {
      notices.push({ project: id, kind: 'invalid-config', message: `${name}: ${error}` });
      continue;
    }
    if (slots >= limits.projects) {
      notices.push({
        project: id,
        kind: 'over-limit',
        message: `More than ${limits.projects} projects: not built or served`,
      });
      continue;
    }
    slots += 1;
    if (!parsed) {
      brokenProjects.push(id);
      notices.push({ project: id, kind: 'invalid-config', message: `${name}: ${error}` });
      continue;
    }
    configs.push(parsed);
    const unknown = config.unknownCategories(
      parsed,
      (catalog.categories as { id: string }[]).map((category) => category.id),
    );
    if (unknown.length)
      notices.push({
        project: id,
        kind: 'compile',
        message: `Categories the pinned catalog lacks: ${unknown.join(', ')}`,
      });
  }

  const reference = structuredClone(referenceProject);
  for (const file of reference.files) {
    if ('data' in file) {
      file.data.categories = (catalog.categories as { id: string }[]).map(
        (category) => category.id,
      );
      file.data.sandboxPerks = [...file.data.categories];
    }
  }
  configs.push(reference);

  const entries: Entry[] = [];
  for (const project of configs) {
    for (const file of project.files)
      entries.push({
        project: project.id,
        path: engine.filePath(project.id, file),
        urls: engine.fileUrls(project.id, file),
        fileId: file.id,
        file,
        kind: 'active',
      });
    for (const entry of project.retained ?? []) {
      const expired = Date.parse(entry.until) <= now.getTime();
      if (expired && deletesRetained(entry)) continue;
      entries.push({
        project: project.id,
        path: entry.path,
        urls: engine.fileUrls(project.id, entry.snapshot),
        fileId: entry.snapshot.id,
        file: entry.snapshot,
        kind: expired ? 'expired' : 'retained',
        until: entry.until,
      });
      if (!expired)
        notices.push({
          project: project.id,
          file: entry.snapshot.id,
          path: entry.path,
          kind: 'retained-ends',
          message: `${engine
            .fileUrls(project.id, entry.snapshot)
            .map((url) => url.path)
            .join(
              ', ',
            )}: keeps updating until ${entry.until}${deletesRetained(entry) ? ', then deleted' : ''}`,
        });
    }
  }
  for (const entry of entries)
    entry.key =
      entry.kind === 'active' || entries.filter((other) => other.path === entry.path).length === 1
        ? entry.path
        : `${entry.path}/_retained-${sha256(entry.urls.map((url) => url.path).join(',')).slice(0, 16)}`;
  for (const entry of entries)
    for (const path of [entry.path, ...entry.urls.map((url) => url.path)])
      if (!safeSitePath(path) || !path.startsWith(`${entry.project}/`))
        throw new Error(`Path ${path} is outside project ${entry.project}`);

  const outcomes = new Map<string, Outcome>();
  const legacyByName = new Map(pin.files.map((file) => [file.name, file]));
  const deployed = new Set<string>(engine.deployedLegacyPresets);
  const hardBungieGate = typeof engine.retainedLegacyIncludesBungieIdentical === 'function';
  const historicalSelection = (entry: Entry, path: string) => {
    const old = previous?.files[path];
    return entry.kind === 'retained' && old !== undefined && !old.omitsBungieIdentical;
  };
  const selectionRecord = (entry: Entry, path: string) =>
    hardBungieGate && !historicalSelection(entry, path)
      ? { omitsBungieIdentical: true as const }
      : {};

  // Carry a published file forward byte for byte, verified; failure stops the deploy.
  const carried = async (path: string): Promise<Uint8Array> => {
    const record = previous!.files[path]!;
    const bytes = await fetchBytes(`${previousUrl}${path}`);
    if (sha256(bytes) !== record.sha256)
      throw new Error(`Carried file ${path} does not match the manifest sha256`);
    return bytes;
  };
  const carryOrDrop = async (
    entry: Pick<Entry, 'project' | 'fileId' | 'path'>,
    kind: SiteNotice['kind'],
    reason: string,
    frozen = false,
  ) => {
    const record = previous?.files[entry.path];
    if (record) {
      const bytes = await carried(entry.path);
      outcomes.set(entry.path, {
        bytes,
        file: { ...record, outcome: frozen ? 'frozen' : 'carried' },
      });
      notices.push({
        project: entry.project,
        file: entry.fileId,
        path: entry.path,
        kind,
        message: `${reason}; the last published file stays`,
      });
    } else {
      notices.push({
        project: entry.project,
        file: entry.fileId,
        path: entry.path,
        kind: 'not-published',
        message: `${reason}; not published yet (404)`,
      });
    }
  };
  /** carryOrDrop for every URL of a file. */
  const carryOrDropAll = async (
    entry: Entry,
    kind: SiteNotice['kind'],
    reason: string,
    frozen = false,
  ) => {
    for (const url of entry.urls)
      await carryOrDrop({ ...entry, path: url.path }, kind, reason, frozen);
  };

  // 5a. Broken projects keep every URL they had.
  for (const project of brokenProjects)
    for (const path of Object.keys(previous?.files ?? {}).filter((path) =>
      path.startsWith(`${project}/`),
    ))
      await carryOrDrop(
        {
          project,
          // `<project>/v<n>/<file>.json`, `<project>/v<n>/<file>/<lang>.json`, or index.json.
          fileId: (path.split('/')[2] ?? path.split('/').pop()!).replace(/\.json$/, ''),
          path,
        },
        'carried-forward',
        'The project config is invalid',
      );

  // 5b. Copy deployed presets from live. Retained URLs that used to include Bungie text
  // need their historical selection and build in the pool with the same pinned inputs.
  const builds: Entry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'expired') {
      await carryOrDropAll(entry, 'frozen', `Retained until ${entry.until}: frozen`, true);
      continue;
    }
    if (engine.isLegacyFile(entry.file) && deployed.has(entry.file.preset)) {
      const name = engine.legacyFileName(entry.file.preset);
      const bytes = gitShow(liveDir, pin.liveCommit, `descriptions/${name}`);
      const record = legacyByName.get(name);
      if (!bytes || !record || sha256(bytes) !== record.sha256) {
        await carryOrDrop(entry, 'build-failed', `live has no pinned ${name} at ${pin.liveCommit}`);
        continue;
      }
      if (engine.retainedLegacyIncludesBungieIdentical?.(entry.file.preset)) {
        // A carried or frozen pin can point to bytes from before this engine's gate.
        if (record.outcome !== 'built') {
          await carryOrDrop(
            entry,
            record.outcome === 'frozen' ? 'frozen' : 'carried-forward',
            `${name} is ${record.outcome} at the legacy pin`,
            record.outcome === 'frozen',
          );
          continue;
        }
        if (historicalSelection(entry, entry.path)) {
          builds.push(entry);
          continue;
        }
      }
      if (bytes.byteLength > limits.maxBytes) {
        await carryOrDrop(
          entry,
          'build-failed',
          `${name} is over the ${limits.maxBytes}-byte limit`,
        );
        continue;
      }
      let markers: string[];
      try {
        markers = engine.markerSet(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
          engine.outputTokens(entry.file),
        );
      } catch (error) {
        await carryOrDrop(
          entry,
          'build-failed',
          `${name} is not valid JSON: ${(error as Error).message}`,
        );
        continue;
      }
      const old = previous?.files[entry.path];
      // A retained URL freezes on a breaking change even when it is a legacy copy (spec section 5):
      // its baseline is the vocabulary it had on the day it was retained.
      let baseline: string[] | undefined;
      if (entry.kind === 'retained') {
        baseline = old?.baseline ?? old?.markers ?? markers;
        const change = engine.markerChange(baseline, markers);
        if (change) {
          await carryOrDrop(entry, 'frozen', breakingMessage(change), true);
          const kept = outcomes.get(entry.path);
          if (kept) kept.file = { ...kept.file, baseline };
          continue;
        }
      }
      const hash = sha256(bytes);
      outcomes.set(entry.path, {
        bytes,
        file: {
          sha256: hash,
          bytes: bytes.byteLength,
          lastUpdate: old?.sha256 === hash ? old.lastUpdate : nowIso,
          lastBuilt: nowIso,
          outcome: record.outcome,
          ...(record.outcome !== 'built' && old?.sha256 === hash
            ? { omitsBungieIdentical: old.omitsBungieIdentical }
            : selectionRecord(entry, entry.path)),
          ...(entry.until ? { retainUntil: entry.until } : {}),
          markers,
          languages: entry.urls[0]!.languages,
          ...(baseline ? { baseline } : {}),
        },
      });
      if (record.outcome !== 'built')
        notices.push({
          project: entry.project,
          file: entry.fileId,
          path: entry.path,
          kind: record.outcome === 'frozen' ? 'frozen' : 'carried-forward',
          message: `${name} is ${record.outcome} at the old URL; this copy matches it`,
        });
      continue;
    }
    builds.push(entry);
  }

  // 5c. Everything else builds in the pool, least recently built first, within the budget:
  //     nothing new starts after `carryAfterMs`, and at `budgetMs` running builds are killed.
  //     The order is the last attempt, whatever its outcome (never attempted first). Attempts are
  //     per file (its URL key); a file split per language builds all its URLs in one job.
  const lastAttempt = (entry: Entry) =>
    previous?.attempts?.[entry.key!] ?? previous?.files[entry.urls[0]!.path]?.lastBuilt ?? '';
  const attempts: Record<string, string> = {};
  builds.sort((a, b) => {
    const at = lastAttempt(a);
    const bt = lastAttempt(b);
    return at === bt ? a.path.localeCompare(b.path) : at < bt ? -1 : 1;
  });
  const pool = new BuildPool(
    script,
    {
      engineDir,
      inputPath: join(work, 'input.json'),
      catalogPath: join(work, 'catalog.json'),
      identicalPath: join(work, 'identical.json'),
    },
    limits.pool,
    limits.fileTimeoutMs,
  );
  const results = new Map<string, BuildResult>();
  let jobs = 0;
  const skipped: Entry[] = [];
  const queue = [...builds];
  const running = new Map<string, Promise<string>>();
  let budgetHit = false;
  const elapsed = () => Date.now() - started;
  try {
    while (queue.length || running.size) {
      while (queue.length && running.size < limits.pool && elapsed() < limits.carryAfterMs) {
        const entry = queue.shift()!;
        attempts[entry.key!] = nowIso;
        const job: BuildJob = {
          key: entry.key!,
          projectId: entry.project,
          urls: entry.urls,
          file: entry.file,
          historicalUrls: entry.urls
            .filter(({ path }) => historicalSelection(entry, path))
            .map(({ path }) => path),
          outPath: join(work, `out-${jobs++}`),
          maxBytes: limits.maxBytes,
        };
        running.set(
          entry.key!,
          pool.run(job).then((result) => {
            results.set(entry.key!, result);
            return entry.key!;
          }),
        );
      }
      if (queue.length && elapsed() >= limits.carryAfterMs) {
        budgetHit = true;
        skipped.push(...queue.splice(0));
      }
      if (!running.size) continue;
      const untilBudget = Math.max(0, limits.budgetMs - elapsed());
      const untilCarry = Math.max(1, limits.carryAfterMs - elapsed());
      const wait = queue.length ? Math.min(untilBudget, untilCarry) : untilBudget;
      let timer: NodeJS.Timeout | undefined;
      const done = await Promise.race([
        ...running.values(),
        new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), wait))),
      ]);
      clearTimeout(timer);
      if (done !== undefined) running.delete(done);
      else if (elapsed() >= limits.budgetMs) {
        budgetHit = true;
        pool.close();
        for (const path of running.keys())
          skipped.push(builds.find((entry) => entry.key === path)!);
        running.clear();
      }
    }
  } finally {
    pool.close();
  }

  /** URLs that failed for want of time or a crashed process: the same input can still build. */
  const retryable = new Set<string>();
  for (const entry of skipped) {
    for (const { path } of entry.urls) retryable.add(path);
    results.delete(entry.key!);
    // Killed at the budget or never started: it keeps its old place (it goes first next run).
    const before = lastAttempt(entry);
    if (before) attempts[entry.key!] = before;
    else delete attempts[entry.key!];
    await carryOrDropAll(
      entry,
      'budget',
      "Not built within this run's time budget (it builds first next run)",
    );
    for (const { path } of entry.urls) {
      const kept = outcomes.get(path);
      // Keep its old build time so the next run starts with it (no starvation).
      if (kept) kept.file = { ...kept.file, lastBuilt: previous?.files[path]?.lastBuilt };
    }
  }
  for (const entry of builds) {
    const result = results.get(entry.key!);
    if (!result) continue;
    if (!result.ok) {
      const label =
        result.reason === 'timeout'
          ? 'Timed out'
          : result.reason === 'invalid'
            ? 'Invalid output'
            : result.reason === 'crashed'
              ? 'Build process crashed'
              : 'Build failed';
      if (result.reason === 'timeout' || result.reason === 'crashed')
        for (const { path } of entry.urls) retryable.add(path);
      await carryOrDropAll(entry, 'build-failed', `${label}: ${result.error}`);
      continue;
    }
    let published = false;
    for (const output of result.outputs) {
      const old = previous?.files[output.path];
      // A retained URL freezes on a breaking change (spec section 5); its baseline is the
      // vocabulary it had on the day it was retained.
      let baseline: string[] | undefined;
      if (entry.kind === 'retained') {
        baseline = old?.baseline ?? old?.markers;
        if (old && !baseline) {
          const retained = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(await carried(output.path)),
          );
          baseline = markerSet(retained, engine.outputTokens(entry.file));
        }
        baseline ??= output.markers;
        // Earlier manifests tracked the category field's shape only. Recover its exact vocabulary
        // from the verified bytes before comparing a retained URL to the new compiler.
        if (
          old &&
          baseline.includes('$.perks.*.category:string') &&
          !baseline.some(isCategoryValueMarker) &&
          output.markers.some(isCategoryValueMarker)
        ) {
          const retained = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(await carried(output.path)),
          );
          baseline = [...baseline, ...markerSet(retained).filter(isCategoryValueMarker)].sort();
        }
        // Anything can first appear after retention begins. Protect what the URL currently
        // serves too, while retaining the original baseline.
        const change = engine.isLegacyFile(entry.file)
          ? markerChange(baseline, output.markers)
          : formatChange(
              [...baseline, ...(old?.markers ?? [])],
              output.markers,
              engine.outputTokens(entry.file),
            );
        if (change) {
          await carryOrDrop(
            { ...entry, path: output.path },
            'frozen',
            breakingMessage(change),
            true,
          );
          const kept = outcomes.get(output.path);
          if (kept) kept.file = { ...kept.file, baseline };
          continue;
        }
      }
      outcomes.set(output.path, {
        from: output.outPath,
        file: {
          sha256: output.sha256,
          bytes: output.bytes,
          lastUpdate: old?.sha256 === output.sha256 ? old.lastUpdate : nowIso,
          lastBuilt: nowIso,
          outcome: 'built',
          ...selectionRecord(entry, output.path),
          ...(entry.until ? { retainUntil: entry.until } : {}),
          markers: output.markers,
          languages: output.languages,
          ...(baseline ? { baseline } : {}),
        },
      });
      published = true;
    }
    if (published)
      for (const notice of result.notices as Record<string, unknown>[])
        notices.push({
          project: entry.project,
          file: entry.fileId,
          path: entry.path,
          kind: 'compile',
          message: JSON.stringify(notice).slice(0, 300),
          detail: notice,
        });
  }

  // 6. Write the site: files, per-project index.json, changelog, snapshot, status, manifest.
  const files: Record<string, ManifestFile> = {};
  const put = (path: string, bytes: Uint8Array) => writeFile(join(out, ...path.split('/')), bytes);
  for (const [path, outcome] of outcomes) {
    const bytes = outcome.bytes ?? readFileSync(outcome.from!);
    if (sha256(bytes) !== outcome.file.sha256) throw new Error(`${path} changed after its build`);
    put(path, bytes);
    files[path] = outcome.file;
  }
  const encoder = new TextEncoder();
  const record = (path: string, bytes: Uint8Array, outcome: ManifestFile['outcome'] = 'built') => {
    if (!safeSitePath(path)) throw new Error(`Generated site path ${path} is not manifest-safe`);
    const old = previous?.files[path];
    const hash = sha256(bytes);
    put(path, bytes);
    files[path] = {
      sha256: hash,
      bytes: bytes.byteLength,
      lastUpdate: old?.sha256 === hash ? old.lastUpdate : nowIso,
      outcome,
    };
  };
  const projectNotices = (project: string) =>
    notices.filter((notice) => notice.project === project && notice.file !== undefined);
  for (const project of configs) {
    const built: Record<string, Engine.BuiltUrl> = {};
    for (const [path, file] of Object.entries(files))
      if (path.startsWith(`${project.id}/`))
        built[path] = {
          sha256: file.sha256,
          bytes: file.bytes,
          lastUpdate: file.lastUpdate,
          outcome: file.outcome,
          languages: file.languages as Engine.ExportLanguage[] | undefined,
        };
    const index = engine.projectIndex(
      project,
      built,
      projectNotices(project.id).map((notice) =>
        notice.detail
          ? ({ ...notice.detail, file: notice.file! } as Engine.FileNotice)
          : { kind: notice.kind, file: notice.file!, message: notice.message },
      ),
    );
    record(`${project.id}/index.json`, encoder.encode(JSON.stringify(index)));
  }
  for (const project of brokenProjects)
    if (previous?.files[`${project}/index.json`]) {
      const path = `${project}/index.json`;
      put(path, await carried(path));
      files[path] = { ...previous.files[path]!, outcome: 'carried' };
    }

  // Docs, artwork, and examples travel with the script installed at the publish pin.
  const hasEnglishReference = outcomes.has('reference/v2/lines/en.json');
  const inventory = hasEnglishReference
    ? await readReferenceInventory(pin.manifestVersion, options['manifest-file'])
    : undefined;
  if (hasEnglishReference && !inventory)
    console.log('Pinned English inventory unavailable for the reference demo type labels');
  for (const [path, bytes] of referenceSite(
    (path) => {
      const outcome = outcomes.get(path);
      return outcome ? (outcome.bytes ?? readFileSync(outcome.from!)) : undefined;
    },
    catalog.items as Record<string, { icon?: string }>,
    inventory,
  ))
    record(path, bytes);

  const changelogPath = join(exportsDir, 'changelog.json');
  const changelog = existsSync(changelogPath)
    ? checkChangelog(readFileSync(changelogPath, 'utf8'))
    : { entries: [] };
  if (changelog) record('changelog.json', encoder.encode(JSON.stringify(changelog)));
  else {
    notices.push({
      kind: 'invalid-changelog',
      message: 'exports/changelog.json is invalid; the published one stays',
    });
    if (previous?.files['changelog.json']) {
      put('changelog.json', await carried('changelog.json'));
      files['changelog.json'] = { ...previous.files['changelog.json'], outcome: 'carried' };
    } else record('changelog.json', encoder.encode(JSON.stringify({ entries: [] })));
  }

  // Content-addressed snapshot for the preview, plus the last three carried (verified).
  const snapshots: Manifest['snapshots'] = [{ buildId, files: snapshotShas }];
  for (const name of snapshotNames) put(`_build/${buildId}/${name}`, snapshotBytes[name]);
  for (const snapshot of previous?.snapshots ?? []) {
    if (snapshots.length > siteLimits.snapshotsCarried) break;
    if (snapshots.some((kept) => kept.buildId === snapshot.buildId)) continue;
    for (const name of snapshotNames) {
      const bytes = await fetchBytes(`${previousUrl}_build/${snapshot.buildId}/${name}`);
      if (sha256(bytes) !== snapshot.files[name])
        throw new Error(`Carried snapshot ${snapshot.buildId}/${name} does not match`);
      put(`_build/${snapshot.buildId}/${name}`, bytes);
    }
    snapshots.push(snapshot);
  }

  const status = {
    buildId,
    builtAt: nowIso,
    files: snapshotShas,
    engine: enginePin,
    converterSha: pin.converterSha,
    generatorSha: pin.generatorSha,
    manifestVersion: pin.manifestVersion,
    pinId: pin.pinId,
    liveCommit: pin.liveCommit,
    legacy: Object.fromEntries(
      pin.files.map((file) => [file.name, { sha256: file.sha256, outcome: file.outcome }]),
    ),
  };
  const manifest: Manifest = {
    manifestVersion,
    buildId,
    builtAt: nowIso,
    pinId: pin.pinId,
    files,
    attempts,
    snapshots,
  };
  const failures = notices.filter((notice) => failureKinds.has(notice.kind));
  if (failures.length) {
    // A failure keeps the time it began while it lasts.
    const before = previousUrl
      ? await fetchBytes(`${previousUrl}_build/notices.json`)
          .then((bytes) => JSON.parse(new TextDecoder().decode(bytes)) as SiteNotice[])
          .catch(() => [])
      : [];
    for (const notice of failures)
      notice.failed = {
        since:
          before.find(
            (old) => old.failed && old.project === notice.project && old.path === notice.path,
          )?.failed?.since ?? nowIso,
        run: process.env.GITHUB_RUN_ID,
        retry: retryable.has(notice.path ?? ''),
      };
  }
  put('_build/status.json', encoder.encode(json(status)));
  put('_build/notices.json', encoder.encode(json(notices)));
  put('_build/manifest.json', encoder.encode(json(manifest)));
  put('_headers', encoder.encode(headersFile(snapshots.map((snapshot) => snapshot.buildId))));
  rmSync(work, { recursive: true, force: true });

  const counts = { built: 0, carried: 0, frozen: 0 };
  for (const [path, file] of Object.entries(files))
    if (!path.endsWith('index.json') && path !== 'changelog.json') counts[file.outcome] += 1;
  const result = {
    deploy: true,
    buildId,
    pinId: pin.pinId,
    pinSource: effective.source,
    bootstrap: state.zeroDeployments,
    budgetHit,
    counts,
    notices: notices.length,
    elapsedMs: Date.now() - started,
  };
  finish(result);
  console.log(JSON.stringify(result));
  stepSummary(
    [
      `### data site build ${buildId}`,
      '',
      `Pin ${pin.pinId} (${effective.source}); built ${counts.built}, carried ${counts.carried}, frozen ${counts.frozen}; ${notices.length} notices.`,
      '',
      ...notices
        .slice(0, 50)
        .map(
          (notice) =>
            `- ${notice.kind} ${notice.path ?? notice.project ?? ''}: ${notice.message.replace(/[\r\n|<>`]/g, ' ')}`,
        ),
    ].join('\n'),
  );
}

const breakingMessage = (change: { added: string[]; removed: string[] }) => {
  const list = (items: string[]) => items.slice(0, 5).join(', ') || 'none';
  return `Breaking change (added ${list(change.added)}; removed ${list(change.removed)})`;
};

/** `exports/changelog.json`: `{ entries: [{ date, text }] }`, plain strings, bounded. */
export function checkChangelog(
  text: string,
): { entries: { date: string; text: string }[] } | undefined {
  try {
    const value = JSON.parse(text) as { entries?: unknown };
    const keys = Object.keys(value ?? {});
    if (keys.length !== 1 || !Array.isArray(value.entries) || value.entries.length > 500)
      return undefined;
    for (const entry of value.entries as Record<string, unknown>[]) {
      if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join() !== 'date,text')
        return undefined;
      if (typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date))
        return undefined;
      if (
        typeof entry.text !== 'string' ||
        entry.text.length > 1000 ||
        // Control characters other than a line break.
        [...entry.text].some((char) => {
          const code = char.charCodeAt(0);
          return (code < 32 && code !== 10) || code === 127;
        })
      )
        return undefined;
    }
    return value as { entries: { date: string; text: string }[] };
  } catch {
    return undefined;
  }
}

/**
 * `_headers` (spec section 3, "Hosting"). Pages joins a header set by two matching rules with a
 * comma, so each specific rule first detaches the general Cache-Control (`! Cache-Control`).
 */
export function headersFile(buildIds: readonly string[]) {
  const rule = (path: string, cache: string, detach: boolean) =>
    [path, ...(detach ? ['  ! Cache-Control'] : []), `  Cache-Control: ${cache}`].join('\n');
  return (
    [
      ['/*', '  Access-Control-Allow-Origin: *', '  Cache-Control: public, max-age=300'].join('\n'),
      ...['status.json', 'manifest.json', 'notices.json'].map((name) =>
        rule(`/_build/${name}`, 'no-cache', true),
      ),
      ...buildIds.map((id) => rule(`/_build/${id}/*`, 'public, max-age=31536000, immutable', true)),
    ].join('\n') + '\n'
  );
}
// --- entry -------------------------------------------------------------------------------------

export async function main(argv = process.argv.slice(2)) {
  const { command, options } = parseArgs(argv);
  if (command === 'child') return childMain();
  if (command === 'locate') return locate(options);
  if (command === 'build') return buildSite(options);
  throw new Error('Usage: build-site.mjs locate|build [--options]');
}
export type { Pin };
