import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  emptyGitTree,
  globalLayoutSchema,
  globalPublishedSchema,
  globalsReleasePaths,
  reconcileGlobalStore,
} from '../../packages/core/src/globalsRelease/index.js';
import {
  heldNameMessage,
  unpublishedGlobalLimit,
  type GlobalChange,
} from '../../packages/core/src/globals/document.js';
import { type GlobalRecord, type GlobalStore } from '../../packages/core/src/globals/model.js';
import { projectGlobals } from '../../packages/core/src/globals/projection.js';
import { assertGlobalTransition } from '../../packages/core/src/globals/transition.js';
import { globalSourceText } from '../../packages/core/src/globals/source.js';
import {
  assertHistoricalSecondaries,
  globalsFence,
  requireGlobalsMode,
  liveGlobalsInput,
  withdrawalIssue,
} from './globalsInPlace.js';
import { rewriteGlobalRenames, rewriteTooltipGlobals } from '../../packages/core/src/globals/references.js';
import { markupDefinitions } from '../../packages/core/src/markup/clashes.js';
import { showcaseTooltipHash } from '../../packages/core/src/markup/showcase.js';
import { extractBlocks } from '../../packages/core/src/markup/syntax.js';
import {
  enhancedArrowMarkup,
  lowerConsumerMarkup,
  markupFingerprintText,
} from '../../packages/core/src/markup/braces.js';
import { languages } from '../../packages/core/src/languages.js';
import { definesLine } from '../../packages/core/src/removedLines.js';
import { tooltipSchema, type Tooltip } from '../../packages/core/src/schemas.js';
import { stableStringify } from '../../packages/core/src/contentHash.js';
import { exportLegacy, usesEnglishFallback } from '../../packages/core/src/exportLegacy.js';
import { resolveAlias, type Aliases } from '../../packages/core/src/aliases.js';
import type { GlobalImpactSnapshot } from '../../packages/core/src/globals/impactModel.js';
import {
  batchMemberSchema,
  batchSchema,
  isOpenStatus,
  schedulePaths,
} from '../../packages/core/src/schedule/schemas.js';
import {
  entrySchema,
  globalFileBytes,
  limits,
  pendingCauseSchema,
  syncSchema,
  type SyncState,
  catalogSchema,
  pageSchema,
  paths as entryPaths,
  publicGlobalSync,
} from '../../apps/worker/src/globals/model.js';
import {
  newLines,
  planGlobalChange,
  type GlobalPlan,
  type GlobalSaveConflict,
} from '../../apps/worker/src/globals/plan.js';
import { HttpError } from '../../apps/worker/src/http.js';
import type { Access } from '../../apps/worker/src/permissions.js';
import { removedLinesAt } from './removedLines.js';
import { appCredits, RefRace, type Tree } from './git.js';
import type { Publisher } from './publisher.js';

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const livePerksSchema = z.record(z.string(), z.record(z.string(), z.unknown()));
const currentSync = {
  version: 1,
  status: 'current',
  causeIds: [],
  causeEntries: {},
  lastFailure: null,
};
export const hasGlobals = (tree: Tree) =>
  Object.keys(tree).some((path) => path.startsWith('globals/'));

/**
 * The editor's catalogue (bundle.json `globals`): every entry in catalogue page order and the
 * public sync header, both at this tree. The Worker serves the opened entry and writes.
 * Throws on any malformed or inconsistent catalogue file.
 */
export function bundleGlobals(tree: Tree, read: (tree: Tree, path: string) => unknown) {
  const catalog = catalogSchema.parse(read(tree, 'globals/catalog.json'));
  const entries: GlobalRecord[] = [];
  const cursors = new Set<string>();
  const ids = new Set<string>();
  for (let cursor: string | null = 'p0'; cursor !== null;) {
    if (!/^p\d{1,5}$/.test(cursor) || cursors.has(cursor) || cursors.size > catalog.lastPage)
      throw new Error('Invalid global catalog pages');
    cursors.add(cursor);
    const page = pageSchema.parse(read(tree, entryPaths.page(cursor)));
    for (const id of page.ids) {
      const entry = entrySchema.parse(read(tree, entryPaths.entry(id)));
      if (entry.id !== id || ids.has(id)) throw new Error('Invalid global catalog identity');
      ids.add(id);
      entries.push(entry);
    }
    cursor = page.nextCursor;
  }
  if (cursors.size !== catalog.lastPage + 1) throw new Error('Invalid global catalog tail');
  return { entries, sync: publicGlobalSync(syncSchema.parse(read(tree, entryPaths.sync))) };
}
export interface GlobalReleaseReceipt {
  version: 1;
  roots: number[];
  sources: Record<string, string>;
  digest: string;
  published: z.infer<typeof globalPublishedSchema>;
  /** Immutable signed scheduling source; never an Action-selected replacement pin. */
  batchSource?: string;
}

function globalTreeEntries(tree: Tree, prefix: string, modes: Record<string, string> = {}) {
  const entries = Object.entries(tree).filter(([path]) => path.startsWith(`${prefix}/`));
  const files = new Map<string, string>(),
    directories = new Set<string>();
  for (const [path, oid] of entries) {
    const rest = path.slice(prefix.length + 1),
      slash = rest.indexOf('/');
    if (slash < 0) files.set(rest, oid);
    else directories.add(rest.slice(0, slash));
  }
  return [
    ...[...files].map(([name, oid]) => ({
      name,
      oid,
      mode: modes[`${prefix}/${name}`] ?? '100644',
    })),
    ...[...directories].map((name) => ({
      name,
      oid: globalTreeOid(tree, `${prefix}/${name}`, modes),
      mode: '40000',
    })),
  ];
}

/** Exact Git tree OID from the repository's flat blob tree, without shelling out or reading blobs. */
export function globalTreeOid(
  tree: Tree,
  prefix: string,
  modes: Record<string, string> = {},
): string {
  const parts = globalTreeEntries(tree, prefix, modes).sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.name + (a.mode === '40000' ? '/' : '')),
      Buffer.from(b.name + (b.mode === '40000' ? '/' : '')),
    ),
  );
  if (!parts.length) return emptyGitTree;
  const bytes = Buffer.concat(
    parts.map(({ name, oid, mode }) =>
      Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, 'hex')]),
    ),
  );
  return createHash('sha1').update(`tree ${bytes.length}\0`).update(bytes).digest('hex');
}

export class GlobalsPublisher {
  constructor(readonly publisher: Publisher) {}
  get git() {
    return this.publisher.git;
  }
  get options() {
    return this.publisher.options;
  }
  read(tree: Tree, path: string): unknown {
    return this.publisher.read(tree, path);
  }
  write(tree: Tree, path: string, value: unknown, maximum = limits.fileBytes): void {
    if (globalFileBytes(value) > maximum) throw new Error('Global metadata exceeds its byte limit');
    tree[path] = this.git.writeBlob(json(value));
  }
  store(tree: Tree): GlobalStore {
    const layout = globalLayoutSchema.parse(this.read(tree, globalsReleasePaths.layout));
    const entries = Object.keys(tree)
      .filter((path) => /^globals\/entries\/g_[\w-]+\.json$/.test(path))
      .sort()
      .map((path) => {
        const entry = entrySchema.parse(this.read(tree, path));
        if (path !== globalsReleasePaths.entry(entry.id))
          throw new Error('Global identity mismatch');
        return entry;
      });
    return reconcileGlobalStore(layout.aggregates, entries, {
      preserveNewLanguageSourceStamp: true,
    });
  }
  documents(tree: Tree, prefix: string, skipUnreadable = false): Record<string, Tooltip> {
    return Object.fromEntries(
      Object.keys(tree)
        .filter((path) => path.startsWith(`${prefix}/`))
        .flatMap((path) => {
          try {
            const document = tooltipSchema.parse(this.read(tree, path));
            if (path !== `${prefix}/${document.hash}.json`)
              throw new Error('Global consumer identity mismatch');
            return document.hash === showcaseTooltipHash ? [] : [[document.hash, document] as const];
          } catch (cause) {
            if (!skipUnreadable) throw new Error(`Cannot read tooltip source ${path}.`, { cause });
            return [];
          }
        }),
    );
  }
  canonicalDocuments(tree: Tree, prefix: string, aliases: Aliases) {
    return Object.fromEntries(
      Object.entries(this.documents(tree, prefix)).filter(
        ([, document]) => resolveAlias(document.hash, aliases) === document.hash,
      ),
    );
  }
  /**
   * The bases, and the proposals, of each batch that can still reach Current or live. A cancelled
   * or published batch is final: no Worker route or publisher step reopens it, and what it
   * published is in Current and live. The exception is a member with an open activation conflict,
   * whose stored proposal the resolve route can still write to Current. A batch that does not
   * prove its final status counts.
   */
  upcoming(tree: Tree): Record<string, Tooltip>[] {
    const batches = new Map<string, { final: boolean; sides: Record<string, Tooltip>[] }>();
    for (const path of Object.keys(tree)) {
      const id = /^schedule\/batches\/([^/]+)\/tooltips\/\d+\.json$/.exec(path)?.[1];
      if (!id) continue;
      const member = batchMemberSchema.parse(this.read(tree, path));
      if (member.hash === showcaseTooltipHash) continue;
      let batch = batches.get(id);
      if (!batch) {
        const stored = batchSchema.safeParse(this.read(tree, schedulePaths.batch(id)));
        batch = {
          final: stored.success && stored.data.id === id && !isOpenStatus(stored.data.status),
          sides: [{}, {}],
        };
        batches.set(id, batch);
      }
      if (batch.final && !tree[schedulePaths.conflict(member.hash)]) continue;
      if (member.base) batch.sides[0][member.hash] = member.base;
      batch.sides[1][member.hash] = member.proposed;
    }
    return [...batches.values()].flatMap(({ sides }) =>
      sides.filter((documents) => Object.keys(documents).length),
    );
  }
  private liveSnapshot(
    revision: string,
    perks: z.infer<typeof livePerksSchema>,
    documents: Record<string, Tooltip>,
    types: GlobalImpactSnapshot['types'],
  ): GlobalImpactSnapshot {
    const tooltips: Record<string, Tooltip> = {};
    const aliases: Aliases = {};
    const liveTypes = { ...types };
    for (const [hash, value] of Object.entries(perks)) {
      if (typeof value.type === 'string') liveTypes[hash] = value.type;
      if (value.aliasOf === undefined) {
        if (!documents[hash])
          throw new Error('Missing last-published consumer snapshot');
        tooltips[hash] = documents[hash];
      } else {
        const { aliasOf, aliasKind } = value;
        if (
          typeof aliasOf !== 'number' ||
          (aliasKind !== 'name' && aliasKind !== 'sandbox' && aliasKind !== 'frame')
        )
          throw new Error('Unknown live alias provenance');
        aliases[hash] = { to: aliasOf, kind: aliasKind };
      }
    }
    if (!tooltips[2] || !tooltips[3]) throw new Error('Missing last-published global library');
    return {
      repository: this.options.repo,
      revision,
      aliases,
      types: liveTypes,
      tooltips,
      mode: 'live',
    };
  }
  capture(tree: Tree, revision: string, liveCommit: string) {
    const published = globalPublishedSchema.parse(
      this.read(tree, globalsReleasePaths.published(this.options.liveBranch)),
    );
    if (published.destination !== this.options.liveBranch)
      throw new Error('Published global destination mismatch');
    const saved = this.store(tree);
    const aliases = this.publisher.aliasesAt(tree);
    const types = Object.fromEntries(
      Object.entries(this.options.facts).map(([hash, fact]) => [hash, fact.type]),
    );
    const livePerks = z
      .object({ perks: livePerksSchema })
      .parse(this.publisher.read(this.git.tree(liveCommit), 'liveDescriptions.json')).perks;
    const inPlace = globalsFence(this.publisher, tree)?.state === 'active';
    const live = this.liveSnapshot(
      revision,
      livePerks,
      {
        ...(inPlace ? { 1: { hash: 1, associated: [], text: {} } } : {}),
        ...this.documents(tree, 'live/tooltips'),
        ...projectGlobals(published.store),
      },
      types,
    );
    const exported = inPlace
      ? {}
      : exportLegacy(Object.values(live.tooltips), 0, this.options.facts, live.aliases);
    for (const [hash, value] of Object.entries(exported)) {
      if ('aliasOf' in value) continue;
      // V2 authors main only; secondary is derived by exportLegacy. Historical secondary
      // values are not a source identity input. Compare every other field strictly, and
      // never rewrite the actual live bytes as part of this read-compatibility rule.
      const expectedEditor = structuredClone(value.editor);
      const actualEditor = structuredClone(livePerks[hash]?.editor ?? null) as Record<
        string,
        Record<string, unknown>
      > | null;
      for (const editor of [expectedEditor, actualEditor])
        if (editor && typeof editor === 'object' && !Array.isArray(editor))
          for (const cell of Object.values(editor)) {
            if (!cell || typeof cell !== 'object' || Array.isArray(cell)) continue;
            delete cell.secondary;
            if (typeof cell.main !== 'string') continue;
            cell.main = cell.main.includes(enhancedArrowMarkup)
              ? markupFingerprintText(cell.main)
              : lowerConsumerMarkup(cell.main);
          }
      if (stableStringify(expectedEditor) !== stableStringify(actualEditor))
        throw new Error(
          'The stored published texts do not match the published data. Nothing was saved. Ask a maintainer to check the last publish.',
        );
    }
    return {
      saved,
      published: published.store,
      authored: {
        repository: this.options.repo,
        revision,
        aliases,
        types,
        tooltips: {
          ...this.canonicalDocuments(tree, 'tooltips', aliases),
          ...projectGlobals(saved),
        },
        mode: 'authored',
      } satisfies GlobalImpactSnapshot,
      live,
      livePerks,
    };
  }
  private assertPendingChanges(tree: Tree, sync: SyncState) {
    for (const id of sync.causeIds) {
      const cause = pendingCauseSchema.parse(this.read(tree, `globals/causes/${id}.json`));
      if (cause.id !== id || cause.globalId !== sync.causeEntries[id])
        throw new Error('Global cause identity mismatch');
      const beforeTree = this.git.tree(cause.expectedHead);
      if (cause.before) {
        const before = entrySchema.parse(JSON.parse(this.git.blob(cause.before.blob)));
        if (
          beforeTree[cause.before.path] !== cause.before.blob ||
          before.id !== cause.globalId ||
          before.revision !== cause.before.revision
        )
          throw new Error('Unproven before global identity');
      } else if (beforeTree[globalsReleasePaths.entry(cause.globalId)])
        throw new Error('Unproven global creation');
      const after = entrySchema.parse(JSON.parse(this.git.blob(cause.after.blob)));
      if (
        after.id !== cause.globalId ||
        after.revision !== cause.after.revision ||
        cause.after.path !== globalsReleasePaths.entry(cause.globalId)
      )
        throw new Error('Unproven after global identity');
      entrySchema.parse(this.read(tree, globalsReleasePaths.entry(cause.globalId)));
    }
  }
  /** A run of an outgoing or a newer publisher never touches the globals. */
  private assertInstalled(tree: Tree) {
    const pin = this.publisher.read<{ sourceSha: string; sha256: string }>(tree, '.publisher/PIN');
    if (
      pin?.sourceSha !== this.options.publisherSha ||
      pin.sha256 !== this.options.publisherDigest
    )
      throw new Error('Installed publisher does not match the running one');
  }
  /** Refresh the compatibility documents after direct saves, in one DATA commit. */
  async maintainAuthored(expectedHead?: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const head = this.publisher.head(this.options.dataBranch);
      if (expectedHead !== undefined && head !== expectedHead)
        throw new RefRace('Authored global source moved');
      const original = this.git.tree(head);
      requireGlobalsMode(this.publisher, original);
      this.assertInstalled(original);
      const tree = { ...original };
      const sync = syncSchema.parse(this.read(tree, globalsReleasePaths.sync));
      try {
        const unfinished = Object.keys(tree).find((path) =>
          /^globals\/(?:retries|intents)\//.test(path),
        );
        if (unfinished)
          throw new Error(
            `A change of a global from before this publisher is unfinished (${unfinished}). Let the earlier publisher finish it, then install this one again.`,
          );
        this.assertPendingChanges(tree, sync);
        this.project(tree, this.store(tree));
        // Causes are done; the rest belonged to the save path before globals joined /save.
        for (const path of Object.keys(tree))
          if (/^globals\/(?:causes|projections|proofs)\//.test(path))
            delete tree[path];
        this.write(tree, globalsReleasePaths.sync, syncSchema.parse(currentSync));
        if (stableStringify(tree) === stableStringify(original)) return head;
        const commit = this.git.commit(head, tree, 'Update authored globals', appCredits);
        this.git.cas(`refs/heads/${this.options.dataBranch}`, head, commit);
        return commit;
      } catch (error) {
        if (error instanceof RefRace) continue;
        throw error;
      }
    }
    throw new RefRace('Authored global inputs kept moving');
  }

  /** Every name declared inside an authored, live, or upcoming text, in any language. */
  private localNames(tree: Tree, captured: ReturnType<GlobalsPublisher['capture']>) {
    const documents = [
      ...Object.values(this.documents(tree, 'tooltips')),
      ...Object.values(captured.live.tooltips),
      ...Object.values(projectGlobals(captured.saved)),
      ...this.upcoming(tree).flatMap((documents) => Object.values(documents)),
    ];
    const localNames = new Set<string>();
    // Finish the ENTIRE authored/live/upcoming fallback census before writing any
    // proof. All import sources are included, including stored alias archives.
    for (const document of documents)
      for (const mode of ['authored', 'live'] as const)
        for (const lang of languages) {
          const source = globalSourceText(document, lang, mode) ?? '';
          const localSources =
            document.hash === 2
              ? []
              : document.hash === 3 || document.hash === 1
                ? Object.values(extractBlocks(source, document.hash === 1 ? 'export' : 'title'))
                : [source];
          for (const text of localSources) {
            for (const name of Object.keys(extractBlocks(text, 'export')))
              localNames.add(`export:${name}`);
            for (const definition of markupDefinitions(text))
              localNames.add(`${definition.kind}:${definition.name}`);
          }
        }
    return localNames;
  }

  /** The translation age rule, where it is on, with the lines English has removed. */
  private age(tree: Tree) {
    return globalsFence(this.publisher, tree)?.translationAge
      ? { lines: removedLinesAt(this.publisher, tree) }
      : undefined;
  }
  /** Merges the globals of one staged save into their saved entries; writes nothing. */
  planSave(
    tree: Tree,
    globals: readonly GlobalChange[],
    access: Access,
    login: string,
    aliases: Aliases,
  ): { conflicts: GlobalSaveConflict[] } | { plans: GlobalPlan[] } {
    const at = new Date(this.options.now()).toISOString();
    const plans: GlobalPlan[] = [];
    const conflicts: GlobalSaveConflict[] = [];
    const age = this.age(tree);
    for (const change of globals) {
      const stored = this.read(tree, entryPaths.entry(change.id));
      try {
        const plan = planGlobalChange(
          change,
          stored === undefined ? null : entrySchema.parse(stored),
          access,
          login,
          at,
          randomUUID(),
          aliases,
          age,
        );
        if ('conflict' in plan) conflicts.push(plan.conflict);
        else plans.push(plan);
      } catch (error) {
        throw error instanceof HttpError
          ? new HttpError(error.status, error.message, { global: change.id })
          : error;
      }
    }
    return conflicts.length ? { conflicts } : { plans };
  }
  /**
   * Applies planned globals to `tree` after the save's tooltip writes. Renames rewrite the old
   * names in every saved text; removals and new names are checked against that result and
   * everything live or upcoming. Nothing is committed: the caller lands the tree, or drops it
   * with the thrown refusal, which names the global.
   */
  applySave(tree: Tree, head: string, live: string, plans: readonly GlobalPlan[]): void {
    const captured = this.capture(tree, head, live);
    const before = captured.saved;
    const stored = new Map(before.entries.map((entry) => [entry.id, entry]));
    const refuse = (global: string, message: string) => new HttpError(422, message, { global });
    const changed = plans.filter((plan) => plan.changed);

    const planned = new Map(changed.map((plan) => [plan.entry.id, plan]));
    const named = changed.filter(
      ({ before, entry }) => !entry.tombstone && before?.name !== entry.name,
    );
    const localNames = named.length ? this.localNames(tree, captured) : new Set<string>();
    const isPublished = new Set(
      captured.published.entries.flatMap(({ id, tombstone }) => (tombstone ? [] : [id])),
    );
    const waiting = before.entries.filter(
      ({ id, tombstone }) => !tombstone && !isPublished.has(id),
    ).length;
    const beyond = changed.filter((plan) => !plan.before)[
      Math.max(0, unpublishedGlobalLimit - waiting)
    ];
    if (beyond)
      throw refuse(
        beyond.entry.id,
        `${beyond.entry.name}: ${unpublishedGlobalLimit} new globals already wait to be published. Publish some in Review or remove some first.`,
      );
    const taken = new Set<string>();
    for (const { entry } of named) {
      const key = `${entry.kind}:${entry.name}`;
      // Names held before this save stay held: freeing and reusing one in the same save would
      // leave it open which global an old reference means.
      const holds = (other: GlobalRecord) =>
        other.id !== entry.id &&
        !other.tombstone &&
        other.kind === entry.kind &&
        other.name === entry.name;
      if (taken.has(key) || before.entries.some(holds))
        throw refuse(entry.id, `Another global is already named ${entry.name}.`);
      const owner = captured.published.entries.find(holds);
      if (owner)
        throw refuse(entry.id, heldNameMessage(entry.name, !!stored.get(owner.id)?.tombstone));
      taken.add(key);
      const local = { variables: 'variable', titles: 'title', exports: 'export' }[entry.kind];
      if (localNames.has(`${local}:${entry.name}`))
        throw refuse(
          entry.id,
          `${entry.name} is already defined inside a saved, published, or scheduled tooltip.`,
        );
    }

    const renames = named.flatMap(({ before, entry }) =>
      before ? [{ kind: entry.kind, from: before.name, to: entry.name }] : [],
    );
    const documents = this.documents(tree, 'tooltips');
    const entries = [
      ...before.entries.map((entry) => planned.get(entry.id)?.entry ?? entry),
      ...changed.flatMap((plan) => (plan.before ? [] : [plan.entry])),
    ].map((entry) => structuredClone(entry));
    if (renames.length) {
      const revision = randomUUID();
      for (const entry of entries)
        for (const definition of entry.tombstone ? [] : Object.values(entry.definitions)) {
          const body = rewriteGlobalRenames(definition.body, renames);
          if (body === definition.body) continue;
          definition.body = body;
          definition.revision = revision;
          entry.revision = revision;
        }
      for (const [hash, document] of Object.entries(documents)) {
        if (Number(hash) <= 3) continue;
        const rewritten = rewriteTooltipGlobals(document, renames);
        if (rewritten === document) continue;
        documents[hash] = rewritten;
        tree[`tooltips/${hash}.json`] = this.git.writeBlob(json(rewritten));
      }
    }
    const after = reconcileGlobalStore(before.aggregates, entries, {
      preserveNewLanguageSourceStamp: true,
    });
    assertGlobalTransition(before, after, documents);

    const age = this.age(tree);
    for (const plan of changed)
      for (const { line, lang } of newLines(plan, age?.lines ?? [], captured.authored.aliases)) {
        const restored =
          line.kind === 'tooltip'
            ? definesLine(documents[line.hash], line)
            : after.entries.some(
                ({ id, kind, name, tombstone, definitions }) =>
                  !tombstone &&
                  !!definitions.en &&
                  (id === line.id || (kind === line.kind && name === line.name)),
              );
        if (!restored)
          throw refuse(
            plan.entry.id,
            `${plan.entry.name}${lang === 'en' ? '' : ` (${lang})`} uses ${line.name}, which was removed in English. Remove it from the text.`,
          );
      }
    const withdrawn = changed.filter(
      ({ before, entry }) =>
        entry.tombstone || (before?.definitions.en && !entry.definitions.en),
    );
    // Row 4 of the removed-line table: one language loses its text while that language still uses it.
    for (const { before: old, entry } of age ? changed : []) {
      if (!old || withdrawn.some((plan) => plan.entry === entry)) continue;
      for (const lang of languages) {
        if (!old.definitions[lang] || entry.definitions[lang]) continue;
        const readers = Object.values(documents).filter(
          (document) => document.hash > 3 && !usesEnglishFallback(document, lang, this.options.now()),
        );
        const used = withdrawalIssue(
          entry,
          old,
          after,
          after,
          readers,
          liveGlobalsInput(this.publisher, live),
          lang,
        );
        if (used) throw refuse(entry.id, used.replace(/\.$/, ` in ${lang}.`));
      }
    }
    if (withdrawn.length) {
      const liveInput = liveGlobalsInput(this.publisher, live);
      const tooltips = (sides: readonly Record<string, Tooltip>[]) =>
        sides.flatMap(Object.values<Tooltip>).filter(({ hash }) => hash > 3);
      const saved = tooltips([documents]);
      const elsewhere = tooltips([captured.live.tooltips, ...this.upcoming(tree)]);
      for (const { entry } of withdrawn) {
        const previous = captured.published.entries.find(({ id }) => id === entry.id) ?? entry;
        const issue = (texts: readonly Tooltip[]) =>
          withdrawalIssue(
            entry,
            previous.tombstone ? { ...previous, tombstone: undefined } : previous,
            after,
            captured.published,
            texts,
            liveInput,
            // Other languages may keep the removed text for a while (removedLines.ts).
            age && 'en',
          );
        const used = issue(saved);
        if (used) throw refuse(entry.id, used);
        const published = issue(elsewhere);
        if (published)
          throw refuse(entry.id, `${published} This is its published or scheduled version.`);
        try {
          assertHistoricalSecondaries(this.publisher, tree, liveInput, [entry], age && 'en');
        } catch (error) {
          throw refuse(entry.id, error instanceof Error ? error.message : String(error));
        }
      }
    }

    for (const entry of after.entries) {
      if (stableStringify(entry) === stableStringify(stored.get(entry.id) ?? null)) continue;
      this.write(tree, entryPaths.entry(entry.id), entrySchema.parse(entry));
    }
    this.append(tree, changed.flatMap((plan) => (plan.before ? [] : [plan.entry.id])));
    this.project(tree, after);
  }
  /** New globals go to the end of the catalogue. */
  private append(tree: Tree, ids: readonly string[]) {
    if (!ids.length) return;
    let { lastPage } = catalogSchema.parse(this.read(tree, 'globals/catalog.json'));
    let page = pageSchema.parse(this.read(tree, entryPaths.page(`p${lastPage}`)));
    if (page.nextCursor !== null) throw new Error('Invalid global catalog tail');
    for (const id of ids) {
      if (page.ids.length < limits.page) page = { ...page, ids: [...page.ids, id] };
      else {
        const nextCursor = `p${lastPage + 1}`;
        this.write(tree, entryPaths.page(`p${lastPage}`), { ...page, nextCursor });
        lastPage++;
        page = { version: 1, ids: [id], nextCursor: null };
      }
      this.write(tree, entryPaths.page(`p${lastPage}`), page);
    }
    this.write(tree, 'globals/catalog.json', { version: 1, lastPage });
  }
  /** The compatibility documents (tooltips 1, 2, and 3) and their recipe, from the entries. */
  private project(tree: Tree, store: GlobalStore) {
    tree[globalsReleasePaths.layout] = this.git.writeBlob(
      json(globalLayoutSchema.parse({ version: 1, aggregates: store.aggregates })),
    );
    for (const [hash, document] of Object.entries(projectGlobals(store)))
      tree[`tooltips/${hash}.json`] = this.git.writeBlob(json(document));
  }
}
