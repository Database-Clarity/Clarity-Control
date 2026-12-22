import { z } from 'zod';
import {
  affectedAliasCanonicals,
  aliasGroupBasis,
  aliasGroupFactsDigest,
  aliasGroupsPath,
  aliasGroupsRequestSchema,
  aliasGroupsResponseSchema,
  aliasGroupsSchema,
  aliasesSchema,
  composeAliases,
  effectiveAliases,
  pinVersion,
  emptyAliasGroups,
  forgetJoined,
  hashSchema,
  historicalCategoryKey,
  inactiveMovesPath,
  isMovedInactive,
  languages,
  markupImports,
  pushedSchema,
  resolveAlias,
  sameGroupText,
  sandboxConflictsSchema,
  sharedSandboxPerks,
  sandboxPointersPath,
  stableStringify,
  tooltipSchema,
  usesEnglishFallback,
  validateTextWithReads,
  type AliasGroupArchive,
  type AliasGroupOperation,
  type AliasGroups,
  type AliasGroupsResponse,
  type AliasItems,
  type AliasJoinPreview,
  type Aliases,
  type SandboxConflicts,
  type SandboxPointers,
  type Tooltip,
} from '@clarity/core';
import { aliasInputs, checkGroupedItems, scopedAliases } from './catalog.js';
import { exporter, publisherPinPath } from './elementTags.js';
import { RefRace, type GitHub, type RepoFile } from './github.js';
import { body, HttpError, json, upstreamJson } from './http.js';
import { storedInactiveMoves } from './inactiveMoves.js';
import { permissions, requireAccess } from './permissions.js';
import { storedSandboxPointers } from './sandboxPointers.js';
import type { Identity } from './types.js';

const itemSchema = z.object({
  hash: hashSchema,
  name: z.string(),
  categoryId: z.string(),
  inGameDescription: z.string(),
  isEnhanced: z.boolean().optional(),
  exotic: z.boolean().optional(),
  plugCategoryHash: hashSchema.optional(),
  baseHash: hashSchema.optional(),
  dimBaseHash: hashSchema.optional(),
  itemHash: hashSchema.optional(),
  owners: z.array(hashSchema).optional(),
  sandboxPerkHashes: z.array(hashSchema).optional(),
});

/** Resolve the public generator once, then read every fact at that immutable commit. */
async function generatorFacts(github: GitHub) {
  const env = github.env;
  const repo = `${encodeURIComponent(env.GENERATOR_OWNER)}/${encodeURIComponent(env.GENERATOR_REPO)}`;
  let ref = env.GENERATOR_BRANCH;
  if (!/^[0-9a-f]{40}$/.test(ref)) {
    github.spend();
    const commit = await fetch(
      `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(ref)}`,
      {
        headers: { 'User-Agent': 'clarity-editor', Accept: 'application/vnd.github+json' },
      },
    ).then(upstreamJson);
    ref = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }).parse(commit).sha;
  }
  const root = `https://raw.githubusercontent.com/${repo}/${ref}/templates/v2`;
  github.spend(4);
  const [items, generated, conflicts, categories] = await Promise.all([
    fetch(`${root}/items.json`)
      .then(upstreamJson)
      .then((v) => z.record(z.string(), itemSchema).parse(v)),
    fetch(`${root}/aliases.json`)
      .then(upstreamJson)
      .then((v) => aliasesSchema.parse(v)),
    fetch(`${root}/sandboxConflicts.json`)
      .then(upstreamJson)
      .then((v) => sandboxConflictsSchema.parse(v)),
    fetch(`${root}/categories.json`)
      .then(upstreamJson)
      .then((v) =>
        z.array(z.object({ id: z.string(), legacyType: z.string().optional() })).parse(v),
      ),
  ]);
  for (const [hash, item] of Object.entries(items))
    if (String(item.hash) !== hash) throw new HttpError(502, 'Generator item hash mismatch');
  return {
    items,
    generated,
    conflicts,
    types: new Map(
      categories.map(({ id, legacyType }) => [
        historicalCategoryKey(id),
        legacyType ?? historicalCategoryKey(id),
      ]),
    ),
  };
}

export function storedAliasGroups(file: RepoFile | null | undefined): AliasGroups {
  if (!file) return emptyAliasGroups();
  const parsed = aliasGroupsSchema.safeParse(file.value);
  if (!parsed.success) throw new HttpError(502, `Invalid ${aliasGroupsPath} in editor data`);
  return parsed.data;
}

function tooltip(file: RepoFile | null | undefined, hash: number): Tooltip | null {
  if (!file) return null;
  const result = tooltipSchema.parse(file.value);
  if (result.hash !== hash) throw new HttpError(502, 'Stored tooltip hash mismatch');
  return result;
}

const tooltipPath = (hash: number | string) => `tooltips/${hash}.json`;
const retainedPath = (archive: AliasGroupArchive, hash: string) =>
  `${archive.path.slice(0, -5)}/${hash}.json`;

/** Metadata and associations are part of a selected document too. */
const metadata = (value: Tooltip | null) => value && { ...value, hash: 0, text: {} };
const sameCellText = (a: Tooltip['text']['en'], b: Tooltip['text']['en']) =>
  a?.text === b?.text &&
  stableStringify(a?.numbers ?? null) === stableStringify(b?.numbers ?? null);

/** Whether a tooltip that gives way says something else than the one that stays. */
const disagrees = (gone: Tooltip, kept: Tooltip | null) =>
  stableStringify(metadata(gone)) !== stableStringify(metadata(kept)) ||
  Object.entries(gone.text).some(
    ([lang, entry]) =>
      entry.text.trim() && !sameCellText(entry, kept?.text[lang as keyof Tooltip['text']]),
  );

/** Selection retains a complete member document. Acknowledgement cannot drop a locale. */
function checkSelection(
  canonical: number,
  members: number[],
  files: ReadonlyMap<number, RepoFile | null>,
  acknowledged: boolean,
  bulk: boolean,
  items: AliasItems,
) {
  const chosen = tooltip(files.get(canonical), canonical);
  let conflict = false;
  for (const hash of members) {
    const other = tooltip(files.get(hash), hash);
    if (!other) continue;
    for (const lang of Object.keys(other.text))
      if (!chosen?.text[lang as keyof Tooltip['text']])
        throw new HttpError(
          422,
          `Canonical ${canonical} lacks ${lang} from ${hash}; author it before grouping`,
        );
    conflict ||= disagrees(other, chosen);
  }
  if (
    bulk &&
    (conflict ||
      members.some(
        (hash) => items[hash]?.inGameDescription !== items[canonical]?.inGameDescription,
      ))
  )
    throw new HttpError(
      422,
      'Bulk acceptance requires identical in-game text and no tooltip conflicts',
    );
  if (conflict && !acknowledged)
    throw new HttpError(
      422,
      'Select a complete canonical tooltip and acknowledge conflicting content',
    );
}

/** Read the bounded tooltip census at the approval head. Actual resolver reads identify
 * incoming consumers, including title preparation and synthesized/nested imports.
 * Validate the proposed complete snapshot, not intermediate batch states.
 */
async function checkImports(
  github: GitHub,
  head: string,
  roots: ReadonlySet<number>,
  changed: ReadonlyMap<number, RepoFile | null>,
  beforeAliases: Aliases,
  afterAliases: Aliases,
  items: AliasItems,
  types: ReadonlyMap<string, string>,
) {
  if (!changed.size) return;
  const snapshot = await github.publishSnapshot([], [], [{ path: 'tooltips', depth: 1 }]);
  if (snapshot.head !== head)
    throw new HttpError(409, 'Data branch moved; review alias groups again');
  const hashes = (snapshot.trees[0] ?? [])
    .filter(({ name }) => /^(0|[1-9]\d*)\.json$/.test(name))
    .map(({ name }) => hashSchema.parse(Number(name.slice(0, -5))));
  const read = await github.files(hashes.map(tooltipPath), head);
  const before = new Map(hashes.map((hash, i) => [hash, tooltip(read[i], hash)]));
  const after = new Map(before);
  for (const [hash, file] of changed) after.set(hash, tooltip(file, hash));
  for (const lang of languages) {
    const catalog = (view: ReadonlyMap<number, Tooltip | null>, aliases: Aliases) =>
      new Proxy<Record<string, string>>(
        {},
        {
          get: (_target, key) => {
            if (typeof key !== 'string') return undefined;
            const hash = key === 'global' ? 1 : Number(key);
            if (!Number.isInteger(hash)) return undefined;
            const value = view.get(resolveAlias(hash, aliases));
            return value
              ? ((usesEnglishFallback(value, lang)
                  ? value.text.en?.text
                  : value.text[lang]?.text) ?? '')
              : undefined;
          },
        },
      );
    const oldCatalog = catalog(before, beforeAliases),
      newCatalog = catalog(after, afterAliases);
    const validate = (value: Tooltip, aliases: Aliases, imports: Record<string, string>) =>
      validateTextWithReads(
        (usesEnglishFallback(value, lang) ? value.text.en?.text : value.text[lang]?.text) ?? '',
        lang,
        {
          imports,
          variables: imports[2] ?? '',
          titles: imports[3] ?? '',
          type: types.get(
            historicalCategoryKey(items[value.hash]?.categoryId ?? value.custom?.categoryId ?? ''),
          ),
          lang,
        },
        false,
        value.hash,
        aliases,
      );
    for (const [hash, value] of after) {
      if (!value?.text[lang] || resolveAlias(hash, afterAliases) !== hash) continue;
      const old = before.get(hash);
      const prior = old?.text[lang] ? validate(old, beforeAliases, oldCatalog) : undefined;
      if (
        !roots.has(hash) &&
        ![...(prior?.reads.imports ?? [])].some(
          ([key, source]) =>
            changed.has(source) ||
            resolveAlias(key === 'global' ? 1 : Number(key), afterAliases) !== source,
        )
      )
        continue;
      const priorErrors = new Set(
        prior?.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message),
      );
      const errors = validate(value, afterAliases, newCatalog).issues.filter(
        (issue) =>
          issue.severity === 'error' && (roots.has(hash) || !priorErrors.has(issue.message)),
      );
      if (errors.length)
        throw new HttpError(
          422,
          `Tooltip ${hash} (${lang}) has invalid markup after grouping`,
          errors,
        );
    }
  }
}

function requirePublisher(pin: RepoFile | null | undefined, version: number, message: string) {
  if (!exporter.publisherEnabled() || pinVersion(pin?.value) < version)
    throw new HttpError(409, message);
}

/** The newest archive that can restore exactly this membership. */
function restorationArchive(config: AliasGroups, members: number[]) {
  return [...(config.archives ?? [])]
    .reverse()
    .find(
      (entry) =>
        Object.keys(entry.files).length === members.length &&
        members.every((hash) => Object.hasOwn(entry.files, hash)),
    );
}

const archivePath = (head: string, canonical: number) =>
  `migration-archives/alias-groups/${head}/${canonical}.json`;

/** Keep the original blobs of a group's members (null: it had none), so it can be restored. */
function addArchive(
  next: AliasGroups,
  head: string,
  canonical: number,
  files: AliasGroupArchive['files'],
  writes: Record<string, unknown>,
  blobRefs: Record<string, string>,
) {
  const archive: AliasGroupArchive = { path: archivePath(head, canonical), files };
  if (next.archives?.some((entry) => entry.path === archive.path))
    throw new HttpError(409, 'Archive already exists; refusing to overwrite it');
  writes[archive.path] = archive;
  next.archives = [...(next.archives ?? []), archive];
  for (const [hash, sha] of Object.entries(files))
    if (sha) blobRefs[retainedPath(archive, hash)] = sha;
}

/** An archive is only as good as its blobs: they must still be the ones it names. */
function requireArchived(
  stored: readonly (RepoFile | null | undefined)[],
  shas: readonly (string | null | undefined)[],
) {
  if (shas.some((sha, i) => stored[i]?.sha !== sha))
    throw new HttpError(409, 'Group archive is missing or changed');
}

/** One atomic CAS on the reviewed head; a lost race is never replayed. */
async function commitDecisions(
  github: GitHub,
  head: string,
  writes: Record<string, unknown>,
  count: number,
  user: Identity,
  options: { blobRefs: Record<string, string>; deletions: string[] },
) {
  const message = `Update alias group decisions (${count}) by ${user.login}`;
  try {
    return await github.commit(head, writes, message, user, options);
  } catch (error) {
    if (error instanceof RefRace)
      throw new HttpError(409, 'Data branch moved; reload alias groups and review again');
    throw error;
  }
}

/** Whether a group's main entry changed so that this member does not belong with it any more. */
function mainChanged(
  canonical: number,
  member: number,
  group: AliasGroups['groups'][string],
  generated: Aliases,
  items: AliasItems,
) {
  const only = <T>(values: Readonly<Record<string, T>>) =>
    Object.fromEntries(
      [canonical, member].flatMap((hash) =>
        Object.hasOwn(values, hash) ? [[hash, values[hash]!]] : [],
      ),
    );
  return effectiveAliases(
    only(generated),
    {
      version: 1,
      groups: { [canonical]: { ...group, members: [canonical, member] } },
      rejected: {},
    },
    only(items),
  ).issues.some((issue) => issue.member === undefined);
}

/** The members of every group that pairs with these perks, by base pointer or by name, also
 * through generator aliases. */
function pairedMembers(
  hashes: readonly number[],
  config: AliasGroups,
  generated: Aliases,
  items: AliasItems,
): number[] {
  const reach = new Set(hashes);
  for (const key of Object.keys(generated))
    if (reach.has(resolveAlias(Number(key), generated))) reach.add(Number(key));
  const named = (hash: number) => items[hash]?.name.trim().toLowerCase();
  const names = new Set([...reach].map(named));
  return Object.values(config.groups).flatMap(({ members }) =>
    members.some((hash) => reach.has(items[hash]?.baseHash ?? -1) || names.has(named(hash)))
      ? members
      : [],
  );
}

/**
 * One member leaves its group with a copy of the current document, or with its own saved text. Unlike the batch operations it
 * stays on the scoped alias path of grouped saves (Workers Free CPU). It needs no import census:
 * readers of the member already resolved to this text, with the same outgoing imports.
 */
async function removeMember(
  github: GitHub,
  user: Identity,
  head: string,
  { canonical, member }: Extract<AliasGroupOperation, { op: 'removeMember' }>,
  config: AliasGroups,
  picks: SandboxPointers | null,
) {
  const group = config.groups[canonical];
  const grouped = Object.values(config.groups).some(({ members }) => members.includes(member));
  if (!grouped && config.removed?.[member]?.canonical === canonical) {
    // A retry after a lost response: the removal is already saved, so answer it without writing.
    const [file] = await github.files([tooltipPath(member)], head);
    const stored = tooltip(file, member);
    return json({
      head,
      config,
      issues: [],
      affectedCanonicals: [],
      ...(stored ? { tooltip: stored } : {}),
    } satisfies AliasGroupsResponse);
  }
  if (!group?.members.includes(member))
    throw new HttpError(422, `${member} is not a member of this group`);
  const inputs = await aliasInputs(github);
  const items = inputs.items as AliasItems;
  // A member Bungie removed has no facts, and can still leave its group.
  const facts = itemSchema.optional().safeParse(items[member]);
  if (!facts.success || (facts.data && facts.data.hash !== member))
    throw new HttpError(409, 'Alias facts changed; reload and retry');
  const generated = inputs.aliases as Aliases;
  const related = pairedMembers(group.members, config, generated, items);
  const scope = (groups: AliasGroups) => {
    const composed = scopedAliases(inputs, groups, picks);
    composed.extend([...group.members, ...related]);
    return composed;
  };
  let prior: ReturnType<typeof scope> | undefined;
  // A perk that still fits shares its sandbox perk, so it stays, unless it was joined by hand.
  // One that no longer fits behaves differently from this group: what it shares elsewhere does
  // not matter (owner 2026-12-20).
  const shared = sharedSandboxPerks(
    member,
    facts.data ? { [member]: facts.data } : {},
    generated,
    inputs.conflicts as SandboxConflicts,
  );
  if (
    shared.length &&
    !config.joined?.[member] &&
    resolveAlias(member, (prior = scope(config)).aliases) === canonical
  )
    throw new HttpError(
      422,
      `Sandbox perk ${shared.join(', ')} is shared with another inventory item; ${member} stays grouped`,
    );
  const remaining = group.members.filter((hash) => hash !== member);
  const archive = restorationArchive(config, group.members);
  const kept = archive ? remaining.filter((hash) => archive.files[hash]) : [];
  const [source, snapshot, existing, occupied, pushed, ...blobs] = await github.files(
    [
      tooltipPath(canonical),
      `live/${tooltipPath(canonical)}`,
      tooltipPath(member),
      archivePath(head, canonical),
      'live/pushed.json',
      ...kept.map((hash) => retainedPath(archive!, String(hash))),
    ],
    head,
  );
  const own = tooltip(existing, member);
  const next: AliasGroups = { ...config, groups: { ...config.groups } };
  forgetJoined(next, [member]);
  const writes: Record<string, unknown> = {},
    blobRefs: Record<string, string> = {};
  next.removed = {
    ...next.removed,
    [member]: {
      canonical,
      by: { id: String(user.id), login: user.login },
      at: new Date().toISOString(),
    },
  };
  const markers = pushedSchema.parse(pushed?.value ?? {});
  // Every language with its stamps, so no translation turns outdated. A group without a
  // document leaves the member without one. A main entry that no longer fits its group may
  // already be saved as another perk: apps show its published text for the member.
  const changedMain = mainChanged(canonical, member, group, generated, items);
  const published = changedMain && markers[canonical] ? tooltip(snapshot, canonical) : null;
  const current = published ?? tooltip(source, canonical);
  // The game data shows this one as another entry: it has no text of its own to start with.
  const elsewhere = Object.hasOwn(generated, member);
  const copy: Tooltip | null = own || elsewhere ? null : current && { ...current, hash: member };
  // The reviewed name and description belong to the canonical item: they only carry over when
  // the member's are the same.
  const reviewed = published
    ? published.bungieSnapshot
    : items[canonical] && {
        name: items[canonical].name,
        description: items[canonical].inGameDescription,
      };
  if (
    copy &&
    (!facts.data ||
      reviewed?.description !== facts.data.inGameDescription ||
      (reviewed.name ?? facts.data.name) !== facts.data.name)
  )
    delete copy.bungieSnapshot;
  if (copy) writes[tooltipPath(member)] = copy;
  // A publish marker from before the grouping would make the new entry look already published:
  // live still holds its stub, so Review must list it as new. Its own saved text keeps its marker.
  // So does a perk joined by hand: a publish of the entry clears it, so until then apps still show
  // the perk's own text.
  if (!own && !config.joined?.[member] && Object.hasOwn(markers, member)) {
    delete markers[member];
    writes['live/pushed.json'] = markers;
  }
  if (remaining.length < 2) delete next.groups[canonical];
  else {
    next.groups[canonical] = { ...group, members: remaining };
    if (archive) {
      // The remaining group stays restorable from the same original blobs.
      if (occupied) throw new HttpError(409, 'Archive already exists; refusing to overwrite it');
      requireArchived(
        blobs,
        kept.map((hash) => archive.files[hash]),
      );
      const originals = remaining.map((hash) => [hash, archive.files[hash] ?? null] as const);
      addArchive(next, head, canonical, Object.fromEntries(originals), writes, blobRefs);
    }
  }
  // Revalidate what is left and every group that pairs with it: removing a base member must not
  // silently disable an accepted enhanced group.
  const { aliases: after, issues } = scope(next);
  // Perks that already left a group must not keep a maintainer from cleaning it up.
  if (issues.length) {
    prior ??= scope(config);
    const known = new Set(prior.issues.map((issue) => stableStringify(issue)));
    const added = issues.filter((issue) => !known.has(stableStringify(issue)));
    if (added.some(({ reason }) => reason.startsWith('Enhanced member no longer shares')))
      throw new HttpError(
        422,
        `${member} is the base of a grouped enhanced version; remove that enhanced version from its group first`,
      );
    if (added.length)
      throw new HttpError(422, 'Operation would invalidate another accepted group', added);
  }
  if (!elsewhere && resolveAlias(member, after) !== member)
    throw new HttpError(409, `${member} has no entry of its own; reload and retry`);
  // The generator can alias the main entry to this member, which then already resolved to itself.
  // Work out the answer before the write: nothing may fail once it is saved.
  const before: Aliases =
    elsewhere || resolveAlias(canonical, after) === member
      ? after
      : { ...after, [member]: { to: canonical, kind: 'name' } };
  const affectedCanonicals = affectedAliasCanonicals(before, after, items);
  writes[aliasGroupsPath] = aliasGroupsSchema.parse(next);
  const commit = await commitDecisions(github, head, writes, 1, user, { blobRefs, deletions: [] });
  return json({
    head: commit,
    config: next,
    issues: [],
    affectedCanonicals,
    ...((own ?? copy) ? { tooltip: (own ?? copy)! } : {}),
  } satisfies AliasGroupsResponse);
}

const joinIntentSchema = z.object({ member: hashSchema, canonical: hashSchema });
type JoinIntent = z.infer<typeof joinIntentSchema>;

/**
 * A perk Bungie renamed joins the entry that already has its new name, with the enhanced versions
 * that fit. The entry's saved text wins in every language; the perk's own file is archived, as an
 * accept does. The fit rules are accept's (composeAliases). Like a removal it stays on the scoped
 * alias path (Workers Free CPU), so it has no census of the tooltips that import the perk: the
 * site names those, and the publisher holds a publish that would break one.
 */
async function planJoin(
  github: GitHub,
  user: Identity,
  head: string,
  { canonical, member }: JoinIntent,
  config: AliasGroups,
  picks: SandboxPointers | null,
) {
  const inputs = await aliasInputs(github);
  const items = inputs.items as AliasItems;
  const generated = inputs.aliases as Aliases;
  const conflicts = inputs.conflicts as SandboxConflicts;
  const named = (hash: number) => `${items[hash]?.name ?? 'Tooltip'} (${hash})`;
  const refuse = (message: string, detail?: unknown): never => {
    throw new HttpError(422, message, detail);
  };
  for (const hash of [member, canonical]) {
    if (!Object.hasOwn(items, hash)) refuse(`Tooltip ${hash} is not in the game data`);
    const facts = itemSchema.safeParse(items[hash]);
    if (!facts.success || facts.data.hash !== hash)
      throw new HttpError(502, `Invalid game data for tooltip ${hash}`);
  }
  const versions = (bases: readonly number[]) =>
    Object.values(items).flatMap(({ hash, baseHash }) =>
      baseHash !== undefined && bases.includes(baseHash) ? hash : [],
    );
  const own = versions([member]);
  const others = versions(config.groups[canonical]?.members ?? [canonical]);
  const home = new Map(
    Object.entries(config.groups).flatMap(([main, { members }]) =>
      members.map((hash) => [hash, Number(main)] as const),
    ),
  );
  const touched = [...new Set([member, canonical, ...own, ...others])];
  const reach = [
    ...touched,
    ...touched.flatMap((hash) => config.groups[home.get(hash) ?? -1]?.members ?? []),
  ];
  const related = pairedMembers(reach, config, generated, items);
  const compose = (groups: AliasGroups) => {
    const composed = scopedAliases(inputs, groups, picks);
    composed.extend([...reach, ...related]);
    return composed;
  };
  const prior = compose(config);
  const entryOf = (hash: number) => resolveAlias(hash, prior.aliases);
  if (entryOf(canonical) !== canonical)
    refuse(`${named(canonical)} shows the text of ${named(entryOf(canonical))}; join that entry`);
  if (entryOf(member) !== member)
    refuse(
      `${named(member)} already shows the text of ${named(entryOf(member))}. Reload the editor data`,
    );
  for (const hash of [member, canonical])
    if (Object.hasOwn(conflicts, hash)) refuse(`${named(hash)} is a shared sandbox perk`);
  /** The main entry of a group cannot leave it while others follow it. */
  const requireFree = (hash: number) => {
    const members = config.groups[hash]?.members.filter((other) => other !== hash);
    if (members)
      refuse(
        `${named(hash)} is the main entry of its group. Take these perks out of it first: ${members.map(named).join(', ')}`,
      );
  };
  requireFree(member);
  /** An entry that others join must lead its own group, or stand alone. */
  const requireSettled = (hash: number) => {
    const main = home.get(hash);
    if (main !== undefined && main !== hash)
      refuse(
        `${named(hash)} no longer fits the group of ${named(main)}. Take it out of that group first`,
      );
    if (prior.issues.some((issue) => issue.canonical === hash && issue.member === undefined))
      refuse(
        `${named(hash)} no longer fits its own group. Take these perks out of it first: ${config.groups[
          hash
        ]!.members.filter((other) => entryOf(other) !== hash)
          .map(named)
          .join(', ')}`,
      );
  };
  requireSettled(canonical);

  // Which enhanced versions come along, and why the others stay.
  const notes: string[] = [];
  const stays = (hash: number, why: string) =>
    notes.push(`The enhanced version ${named(hash)} keeps its own text: ${why}.`);
  const targets = [...new Set(others.map(entryOf))];
  const enhanced = targets.length === 1 ? targets[0]! : undefined;
  let along: number[] = [];
  for (const hash of own) {
    if (entryOf(hash) === enhanced) continue;
    if (enhanced === undefined)
      stays(
        hash,
        `${named(canonical)} has ${targets.length ? 'several enhanced versions' : 'no enhanced version'}`,
      );
    else if (entryOf(hash) !== hash) stays(hash, `it belongs to ${named(entryOf(hash))}`);
    else {
      requireFree(hash);
      along.push(hash);
    }
  }
  const wanted = [member, canonical, ...(enhanced === undefined ? [] : [enhanced, ...along])];
  const [movesFile, ...read] = await github.files(
    [inactiveMovesPath, ...wanted.map(tooltipPath)],
    head,
  );
  const files = new Map(wanted.map((hash, i) => [hash, read[i] ?? null]));
  const saved = (hash: number) => tooltip(files.get(hash), hash);
  const moves = storedInactiveMoves(movesFile);
  /** The languages with a text that the entry lacks. */
  const lost = (hash: number, main: number) => {
    const text = saved(main)?.text ?? {};
    return languages.filter(
      (lang) => saved(hash)?.text[lang]?.text.trim() && !text[lang]?.text.trim(),
    );
  };
  for (const hash of [member, canonical])
    if (isMovedInactive(hash, moves)) refuse(`${named(hash)} is in Inactive. Move it out first`);
  if (lost(member, canonical).includes('en'))
    refuse(`${named(canonical)} has no English text yet. Write it first, or keep both entries`);
  along = along.filter((hash) => {
    const why = [hash, enhanced!].some((other) => isMovedInactive(other, moves))
      ? 'one of the two is in Inactive'
      : [hash, enhanced!].some((other) => Object.hasOwn(conflicts, other))
        ? 'it is a shared sandbox perk'
        : lost(hash, enhanced!).includes('en')
          ? `${named(enhanced!)} has no English text`
          : !sameGroupText(items[hash]!, items[enhanced!]!)
            ? `it does not match ${named(enhanced!)} in the game`
            : undefined;
    if (why) stays(hash, why);
    return !why;
  });
  if (along.length) requireSettled(enhanced!);

  const { groups } = config;
  const made = {
    by: { id: String(user.id), login: user.login },
    at: new Date().toISOString(),
  };
  const attempt = (hashes: readonly number[]) => {
    const pairs = [
      { member, canonical },
      ...hashes.map((hash) => ({ member: hash, canonical: enhanced! })),
    ];
    const next: AliasGroups = { ...config, groups: { ...groups } };
    const changed = new Set<number>();
    for (const pair of pairs) {
      const old = home.get(pair.member);
      // Its base kept it out of this group until now.
      if (old === pair.canonical) {
        if (files.get(pair.member)) changed.add(old);
        continue;
      }
      if (old !== undefined) {
        const members = next.groups[old]!.members.filter((hash) => hash !== pair.member);
        if (members.length < 2) delete next.groups[old];
        else next.groups[old] = { ...next.groups[old]!, members };
        changed.add(old);
      }
      const group = next.groups[pair.canonical];
      const members = [...(group?.members ?? [pair.canonical]), pair.member];
      const basis = aliasGroupBasis(pair.canonical, members, items)!;
      next.groups[pair.canonical] = { ...(group ?? { kind: 'S', ...made }), members, basis };
      changed.add(pair.canonical);
    }
    next.joined = {
      ...next.joined,
      ...Object.fromEntries(pairs.map((pair) => [pair.member, made])),
    };
    if (next.removed) {
      next.removed = { ...next.removed };
      for (const pair of pairs) delete next.removed[pair.member];
      if (!Object.keys(next.removed).length) delete next.removed;
    }
    return { pairs, next, changed, after: compose(next) };
  };
  let plan = attempt(along);
  const follows = (hash: number) => resolveAlias(hash, plan.after.aliases);
  const matches = (hash: number, main: number) =>
    follows(hash) === main && sameGroupText(items[hash]!, items[main]!);
  const misfits = along.filter((hash) => !matches(hash, enhanced!));
  if (misfits.length) {
    for (const hash of misfits) stays(hash, `it does not match ${named(enhanced!)} in the game`);
    along = along.filter((hash) => !misfits.includes(hash));
    plan = attempt(along);
  }
  if (!matches(member, canonical))
    refuse(
      `${named(member)} does not fit ${named(canonical)}: both need the same name, category, and kind in the game`,
      plan.after.issues,
    );
  const known = new Set(prior.issues.map((issue) => stableStringify(issue)));
  const added = plan.after.issues.filter((issue) => !known.has(stableStringify(issue)));
  if (added.length)
    refuse(
      `This would break the group of ${[...new Set(added.map((issue) => named(issue.canonical)))].join(', ')}. Change that group first`,
      added,
    );
  const members = new Set(plan.pairs.map((pair) => pair.member));
  for (const main of new Set(plan.pairs.map((pair) => pair.canonical)))
    for (const { text } of Object.values(saved(main)?.text ?? {}))
      for (const line of markupImports(text)) {
        const from = Number(/ from (\d+) *$/.exec(line)?.[1]);
        if (members.has(from))
          refuse(`The text of ${named(main)} imports ${named(from)}. Change that text first`);
      }
  return {
    ...plan,
    notes,
    files,
    missing: [...new Set(plan.pairs.flatMap((pair) => lost(pair.member, pair.canonical)))],
    /** Whether a saved text gives way that says something else than the entry. */
    conflict: plan.pairs.some((pair) => {
      const before = saved(pair.member);
      return !!before && disagrees(before, saved(pair.canonical));
    }),
    saved,
    affectedCanonicals: affectedAliasCanonicals(prior.aliases, plan.after.aliases, items),
  };
}

/** What a join would do, for its confirm: read at the head that the confirm then names. */
async function previewJoin(
  github: GitHub,
  user: Identity,
  head: string,
  intent: JoinIntent,
  config: AliasGroups,
  picks: SandboxPointers | null,
) {
  const { pairs, saved, missing, notes } = await planJoin(
    github,
    user,
    head,
    intent,
    config,
    picks,
  );
  return json({
    head,
    pairs: pairs.map((pair) => ({
      ...pair,
      before: saved(pair.member),
      after: saved(pair.canonical),
    })),
    missing,
    notes,
  } satisfies AliasJoinPreview);
}

async function joinMember(
  github: GitHub,
  user: Identity,
  head: string,
  op: Extract<AliasGroupOperation, { op: 'join' }>,
  config: AliasGroups,
  picks: SandboxPointers | null,
) {
  const plan = await planJoin(github, user, head, op, config, picks);
  const along = plan.pairs.slice(1);
  if (
    stableStringify(along.map((pair) => pair.member).sort((a, b) => a - b)) !==
      stableStringify([...(op.enhanced?.members ?? [])].sort((a, b) => a - b)) ||
    (op.enhanced && op.enhanced.canonical !== along[0]?.canonical)
  )
    throw new HttpError(409, 'The enhanced versions changed since review; reload and retry');
  if (plan.conflict && !op.acknowledgeConflicts)
    throw new HttpError(
      422,
      `Another saved text gives way${plan.missing.length ? `, and the entry has no ${plan.missing.join(', ')} text` : ''}; acknowledge it`,
    );
  const { next, files } = plan;
  const writes: Record<string, unknown> = {},
    blobRefs: Record<string, string> = {};
  const joining = new Set(plan.pairs.map((pair) => pair.member));
  // Each changed group stays restorable: the originals it already keeps, and the joined perks'.
  const kept = new Map<string, string>();
  for (const main of plan.changed) {
    const group = next.groups[main];
    if (!group) continue;
    const before = config.groups[main];
    const old = before && restorationArchive(config, before.members);
    const originals: AliasGroupArchive['files'] = {};
    for (const hash of group.members) {
      const current = joining.has(hash) || !before;
      if (!current && !old) continue;
      const own = current ? files.get(hash)?.sha : undefined;
      const sha = (originals[hash] = own ?? old?.files[hash] ?? null);
      if (sha && !own) kept.set(retainedPath(old!, String(hash)), sha);
    }
    // A group without a complete archive gets none here either, but the joined text is kept.
    if (Object.keys(originals).length) addArchive(next, head, main, originals, writes, blobRefs);
  }
  const archives = Object.keys(writes);
  const stored = await github.files([...archives, ...kept.keys()], head);
  if (stored.slice(0, archives.length).some(Boolean))
    throw new HttpError(409, 'Archive already exists; refusing to overwrite it');
  requireArchived(stored.slice(archives.length), [...kept.values()]);
  writes[aliasGroupsPath] = aliasGroupsSchema.parse(next);
  const commit = await commitDecisions(github, head, writes, 1, user, {
    blobRefs,
    deletions: [...joining].filter((hash) => files.get(hash)).map(tooltipPath),
  });
  return json({
    head: commit,
    config: next,
    issues: [],
    affectedCanonicals: plan.affectedCanonicals,
  } satisfies AliasGroupsResponse);
}

/** One approval, one head, one atomic CAS. Ref races never replay an approval. */
export async function aliasGroupsRoute(request: Request, github: GitHub, user: Identity) {
  const head = await github.head();
  requireAccess(await permissions(github, head), user, ['maintainer']);
  // The CAS head alone, for a single removal's confirm (no composed snapshot: Free CPU).
  const query = new URL(request.url).searchParams;
  if (request.method === 'GET' && query.has('head')) return json({ head });
  const input = request.method === 'POST' ? await body(request, aliasGroupsRequestSchema) : null;
  if (input && input.expectedHead !== head)
    throw new HttpError(409, 'Alias groups changed since review; reload and retry');
  const [stored, picksFile, pin] = await github.files(
    [aliasGroupsPath, sandboxPointersPath, publisherPinPath],
    head,
  );
  const config = storedAliasGroups(stored);
  const only = input?.ops.length === 1 ? input.ops[0] : undefined;
  if (only?.op === 'join' || (!input && query.has('join'))) {
    // Older publishers turn the joined perk's row into a pointer with any publish.
    requirePublisher(pin, 2, 'Joining perks needs the updated publisher');
    const picks = storedSandboxPointers(picksFile);
    if (only?.op === 'join') return joinMember(github, user, head, only, config, picks);
    const [member, canonical] = ['join', 'to'].map((name) => Number(query.get(name) || NaN));
    const intent = joinIntentSchema.safeParse({ member, canonical });
    if (!intent.success || member === canonical)
      throw new HttpError(400, 'Name the perk to join and the entry it joins');
    return previewJoin(github, user, head, intent.data, config, picks);
  }
  if (only?.op === 'removeMember') {
    // Older publishers reject the config's `removed` map, so removals wait for the new build.
    requirePublisher(pin, 1, 'Removing a group member needs the updated publisher');
    return removeMember(github, user, head, only, config, storedSandboxPointers(picksFile));
  }
  const { items, generated, conflicts, types } = await generatorFacts(github);
  if (input) checkGroupedItems(config, items);
  const picks = storedSandboxPointers(picksFile);
  const compose = (groups: AliasGroups) => {
    try {
      return composeAliases(generated, groups, items, conflicts, picks);
    } catch (error) {
      throw new HttpError(
        422,
        'Alias groups cannot safely compose with generator aliases and sandbox picks',
        String(error),
      );
    }
  };
  const before = compose(config);
  if (!input)
    return json(
      aliasGroupsResponseSchema.parse({
        head,
        config,
        issues: before.issues,
        affectedCanonicals: [],
      }),
    );
  if (input.ops.some((op) => op.op !== 'reject')) {
    requirePublisher(
      pin,
      1,
      'The active publisher must be version 1 or later before changing accepted groups',
    );
  }
  const next = structuredClone(config);
  const by = { id: String(user.id), login: user.login },
    at = new Date().toISOString();
  const touched = new Set<number>(),
    changedGroups = new Set<number>();
  const roots = new Set<number>();
  const changed = new Map<number, RepoFile | null>();
  const writes: Record<string, unknown> = {},
    blobRefs: Record<string, string> = {};
  const deletions = new Set<string>();
  const selections = input.ops.filter((op) =>
    ['accept', 'split', 'setCanonical'].includes(op.op),
  ).length;
  // Perks that no longer fit leave one by one (removeMember), so that each keeps the text apps
  // show for it.
  const refuseChanged = (canonical: number, members: number[]) => {
    const out = members.filter(
      (hash) => hash !== canonical && resolveAlias(hash, before.aliases) !== canonical,
    );
    if (!out.length) return;
    const named = (hash: number) =>
      `${items[hash]?.name ?? config.groups[canonical]!.basis.name} (${hash})`;
    const main = before.issues.some(
      (issue) => issue.canonical === canonical && issue.member === undefined,
    );
    throw new HttpError(
      422,
      `${main ? `The main entry ${named(canonical)} no longer fits this group` : 'Some perks no longer fit this group'}. Take these perks out of it first: ${out.map(named).join(', ')}`,
    );
  };
  const plans = input.ops.map((op) => {
    if (op.op === 'removeMember') throw new HttpError(422, 'Remove one member per request');
    if (op.op === 'join') throw new HttpError(422, 'Join one perk per request');
    const group = 'canonical' in op ? config.groups[op.canonical] : undefined;
    const members = 'members' in op ? op.members : group?.members;
    if (!members) throw new HttpError(422, 'Alias group does not exist');
    for (const hash of members) {
      if (touched.has(hash))
        throw new HttpError(422, 'Batch operations must have disjoint members');
      touched.add(hash);
    }
    if ((op.op === 'ungroup' || op.op === 'setCanonical') && !group)
      throw new HttpError(422, 'Alias group does not exist');
    if (op.op === 'ungroup' || op.op === 'setCanonical') refuseChanged(op.canonical, members);
    const archive =
      op.op === 'ungroup' || op.op === 'setCanonical'
        ? restorationArchive(config, members)
        : undefined;
    if ((op.op === 'ungroup' || op.op === 'setCanonical') && !archive)
      throw new HttpError(409, 'Group has no complete restoration archive');
    return { op, group, members, archive };
  });
  const read = await github.files([...touched].map(tooltipPath), head);
  const liveFiles = new Map([...touched].map((hash, i) => [hash, read[i] ?? null]));
  const files = new Map(liveFiles);
  const retainedPaths = plans.flatMap(({ archive }) =>
    archive
      ? Object.entries(archive.files)
          .filter(([, sha]) => sha !== null)
          .map(([hash]) => retainedPath(archive, hash))
      : [],
  );
  const retainedRead = await github.files(retainedPaths, head);
  const retainedFiles = new Map(retainedPaths.map((path, i) => [path, retainedRead[i] ?? null]));
  for (const { op, group, members, archive: previousArchive } of plans) {
    if ('factsDigest' in op) {
      if (members.some((hash) => !items[hash]))
        throw new HttpError(409, 'Alias facts changed; reload and retry');
      if ((await aliasGroupFactsDigest(members, items)) !== op.factsDigest)
        throw new HttpError(409, 'Alias facts changed since review; reload and retry');
    }
    if (op.op === 'reject') {
      next.rejected[op.factsDigest] = {
        by,
        at,
        ...(op.reason === undefined ? {} : { reason: op.reason }),
      };
      continue;
    }
    let originals: Record<string, string | null>;
    if (op.op === 'accept' || op.op === 'split') {
      // A manual accept overrides a rejection; keep the rejection entry as history.
      if (
        members.some((hash) =>
          Object.values(config.groups).some((existing) => existing.members.includes(hash)),
        )
      )
        throw new HttpError(422, 'Members already belong to an accepted group');
      originals = Object.fromEntries(members.map((hash) => [hash, files.get(hash)?.sha ?? null]));
    } else {
      const archive = previousArchive;
      if (!archive) throw new HttpError(409, 'Group has no complete restoration archive');
      originals = { ...archive.files };
      const hashes = Object.keys(originals).filter((hash) => originals[hash] !== null);
      const retained = hashes.map((hash) => retainedFiles.get(retainedPath(archive, hash)));
      requireArchived(
        retained,
        hashes.map((hash) => originals[hash]),
      );
      for (const hash of members) {
        if (hash !== op.canonical && files.get(hash))
          throw new HttpError(
            409,
            `Tooltip ${hash} was authored after grouping; refusing to overwrite it`,
          );
      }
      if (op.op === 'ungroup') {
        if ((files.get(op.canonical)?.sha ?? null) !== originals[op.canonical])
          throw new HttpError(
            409,
            'Canonical was authored after grouping; refusing to overwrite it',
          );
        for (const [hash, sha] of Object.entries(originals)) {
          if (sha) blobRefs[tooltipPath(hash)] = sha;
          else if (liveFiles.get(Number(hash))) deletions.add(tooltipPath(hash));
          changed.set(
            Number(hash),
            sha ? (retainedFiles.get(retainedPath(archive, hash)) ?? null) : null,
          );
          roots.add(Number(hash));
        }
        delete next.groups[op.canonical];
        forgetJoined(next, members);
        continue;
      }
      if (!members.includes(op.to))
        throw new HttpError(422, 'New canonical must belong to the group');
      hashes.forEach((hash, i) => {
        if (Number(hash) !== op.canonical) files.set(Number(hash), retained[i] ?? null);
      });
      originals[op.canonical] = files.get(op.canonical)?.sha ?? null;
      delete next.groups[op.canonical];
      forgetJoined(next, [op.to]);
    }
    const canonical = op.op === 'setCanonical' ? op.to : op.canonical;
    checkSelection(
      canonical,
      members,
      files,
      op.acknowledgeConflicts === true,
      selections > 1,
      items,
    );
    const basis = aliasGroupBasis(canonical, members, items);
    if (!basis) throw new HttpError(422, 'Canonical facts are missing');
    // Only a perk that is already grouped may have another name (effectiveAliases).
    if (
      op.op !== 'setCanonical' &&
      members.some((hash) => hash !== canonical && !sameGroupText(items[hash]!, items[canonical]!))
    )
      throw new HttpError(422, 'Selected members do not satisfy alias group rules');
    next.groups[canonical] = {
      members,
      kind: 'S',
      basis,
      by,
      at,
      ...('note' in op && op.note !== undefined
        ? { note: op.note }
        : group?.note === undefined
          ? {}
          : { note: group.note }),
    };
    changedGroups.add(canonical);
    roots.add(canonical);
    // A manual accept of a removed member is the maintainer's explicit decision to regroup it.
    if (next.removed) {
      for (const hash of members) delete next.removed[hash];
      if (!Object.keys(next.removed).length) delete next.removed;
    }
    addArchive(next, head, canonical, originals, writes, blobRefs);
    for (const hash of members) {
      if (hash !== canonical) {
        if (liveFiles.get(hash)) deletions.add(tooltipPath(hash));
        changed.set(hash, null);
      }
    }
    const selected = files.get(canonical);
    changed.set(canonical, selected ?? null);
    if (selected) blobRefs[tooltipPath(canonical)] = selected.sha;
    else if (liveFiles.get(canonical)) deletions.add(tooltipPath(canonical));
  }
  const after = compose(next);
  const issues = after.issues.filter((issue) => changedGroups.has(issue.canonical));
  if (issues.length)
    throw new HttpError(422, 'Selected members do not satisfy alias group rules', issues);
  // Removing a base group must not silently disable another accepted enhanced group.
  const priorIssues = new Set(before.issues.map((issue) => stableStringify(issue)));
  if (after.issues.some((issue) => !priorIssues.has(stableStringify(issue))))
    throw new HttpError(422, 'Operation would invalidate another accepted group', after.issues);
  const archivePaths = [
    ...Object.keys(writes),
    ...Object.keys(blobRefs).filter((path) => path.startsWith('migration-archives/')),
  ];
  if ((await github.files(archivePaths, head)).some(Boolean))
    throw new HttpError(409, 'Archive already exists; refusing to overwrite it');
  await checkImports(github, head, roots, changed, before.aliases, after.aliases, items, types);
  writes[aliasGroupsPath] = aliasGroupsSchema.parse(next);
  const commit = await commitDecisions(github, head, writes, input.ops.length, user, {
    blobRefs,
    deletions: [...deletions],
  });
  return json(
    aliasGroupsResponseSchema.parse({
      head: commit,
      config: next,
      issues: after.issues,
      affectedCanonicals: affectedAliasCanonicals(before.aliases, after.aliases, items),
    }),
  );
}
