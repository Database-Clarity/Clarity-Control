import { z } from 'zod';
import {
  type Aliases,
  aliasGroupsPath,
  languages,
  carryNumberTranslations,
  clearsEnglish,
  compendiumContent,
  hashSchema,
  globalChangeSchema,
  globalsInPlacePath,
  globalsUnavailableMessage,
  ignoreCopyTimes,
  isTranslatable,
  merge3,
  permissionsSchema,
  pinVersion,
  reconcileNumberMap,
  refreshNumberFallbacks,
  removedLinesPath,
  resolveAlias,
  sandboxPointersPath,
  stableStringify,
  showcaseTooltipHash,
  tooltipSchema,
  translationStateOf,
  withReplacedEnglish,
  type GlobalRecord,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { translationRevisionsSchema } from '../../../packages/core/src/translationRevision.js';
import { loadAliases } from './catalog.js';
import {
  exporter,
  needsLowering,
  publisherPinPath,
  refuseUnlowerable,
  replacedNumberFields,
} from './elementTags.js';
import { RefRace, SaveTiming, type GitHub } from './github.js';
import { consumerAliasScope, withSandboxPointers } from './sandboxPointers.js';
import { body, HttpError, json } from './http.js';
import {
  canEditLanguage,
  clearedSaveMessage,
  checkEdit,
  checkEnglishRevision,
  checkLanguageLines,
  checkTranslationStamps,
  keepsTranslationRevision,
  requireAccess,
  type Access,
} from './permissions.js';
import type { Identity } from './types.js';
import { refuseInPlaceSave } from './globals/inPlace.js';
import { limits as globalLimits } from './globals/model.js';
import { globalEntryPaths, planDirectGlobals } from './globals/save.js';
import { globalsTrailer, type GlobalPlan, type GlobalSaveConflict } from './globals/plan.js';
import { clearedStates } from './inactiveMoves.js';
import {
  ageRule,
  refuseNewUses,
  savedTooltips,
  withStoredRecord,
  type AgeRule,
} from './translationAge.js';

export const currentSaveRoles: Access['role'][] = ['maintainer', 'editor', 'trial', 'translator'];

export interface SaveTrailers {
  kept: number[];
  changed: string[];
  carried: string[];
  marked: string[];
  restored: string[];
}

type PrepareSavePart = (
  plan: { writes: Record<string, Tooltip>; tooltips: Tooltip[]; trailers: SaveTrailers },
  snapshot: { head: string; tree: string; generator: string },
) => Promise<{ proof: string; payload: string }>;

const changeSchema = z
  .object({
    hash: hashSchema,
    base: tooltipSchema.nullable(),
    next: tooltipSchema,
    translationRevisions: translationRevisionsSchema.optional(),
  })
  .strict()
  .refine(({ hash, base, next }) => next.hash === hash && (!base || base.hash === hash), {
    message: 'Change hash, base hash and next hash must agree',
  });
const savedChanges = z
  .object({
    changes: z
      .array(changeSchema)
      .refine(
        (changes) => new Set(changes.map(({ hash }) => hash)).size === changes.length,
        'Duplicate tooltip hash',
      ),
    message: z.string().trim().min(1).max(500),
    // "No translation impact" (TR3): English wording changes keep their English revision.
    // Sent only when ticked; ignored for saves without such a change (checkEnglishRevision).
    noTranslationImpact: z.boolean().optional(),
    /** Globals saved with these tooltips, in the same commit. */
    globals: z
      .array(globalChangeSchema)
      .refine((all) => new Set(all.map(({ id }) => id)).size === all.length, 'Duplicate global')
      .optional(),
  })
  .strict();
const notEmpty = ({ changes, globals }: z.infer<typeof savedChanges>) =>
  changes.length > 0 || !!globals?.length;
export const savedChangesSchema = savedChanges.refine(notEmpty, 'Nothing to save');
const saveSchema = savedChanges
  .extend({
    changes: savedChanges.shape.changes.max(100),
    // More than this lands through the Action (limits.causes).
    globals: savedChanges.shape.globals.unwrap().max(globalLimits.causes).optional(),
  })
  .refine(notEmpty, 'Nothing to save');
/** One part of a save of tooltips alone; globals never travel in parts (see saveParts.ts). */
export const savedPartSchema = savedChanges
  .omit({ globals: true })
  .extend({ changes: savedChanges.shape.changes.min(1).max(100) });
export async function save(request: Request, github: GitHub, user: Identity): Promise<Response> {
  const timing = new SaveTiming();
  github.saveTiming = timing;
  const done = timing.start('total');
  let response: Response | undefined;
  try {
    const result = await saveChanges(github, user, await body(request, saveSchema));
    response = 'conflicts' in result ? json(result, 409) : json(result);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    response = json(
      { error: error.message, ...(error.details === undefined ? {} : { details: error.details }) },
      error.status,
    );
  } finally {
    done();
    const header = timing.header();
    response?.headers.set('Server-Timing', header);
    console.info('POST /save timing', header);
  }
  return response;
}

async function timed<T>(github: GitHub, name: string, run: () => Promise<T>): Promise<T> {
  const stop = github.saveTiming?.start(name);
  try {
    return await run();
  } finally {
    stop?.();
  }
}

export type SaveInput = z.infer<typeof savedChangesSchema>;
export type SaveResult =
  | { commit: string; tooltips: Tooltip[]; globals?: GlobalRecord[]; savedAt: number }
  | {
      conflicts: {
        hash: number;
        base: Tooltip | null;
        head: Tooltip | null;
        next: Tooltip;
        fields: string[];
        translationRevisions?: SaveInput['changes'][number]['translationRevisions'];
        headCommit?: string;
      }[];
      globalConflicts?: GlobalSaveConflict[];
    };
type SaveConflicts = Extract<SaveResult, { conflicts: unknown }>;
type SavePlan =
  | SaveConflicts
  | {
      writes: Record<string, Tooltip>;
      tooltips: Tooltip[];
      /** What is saved now, in the order of `tooltips`. */
      before: (Tooltip | null)[];
      message: string;
    };

const saveMetadata = ['config/permissions.json', globalsInPlacePath, removedLinesPath];
const parsedPermissions = new WeakMap<
  GitHub['env'],
  { sha: string; value: z.infer<typeof permissionsSchema> }
>();

function createdContent(tooltip: Tooltip): string {
  const { text, bungieSnapshot, compendium, ...fields } = tooltip;
  return stableStringify({
    ...fields,
    compendium: compendiumContent(compendium),
    bungieName: bungieSnapshot?.name,
    bungieDescription: bungieSnapshot?.description,
    text: Object.fromEntries(Object.entries(text).map(([lang, entry]) => [lang, entry.text])),
  });
}

/**
 * The /save pipeline (merge, every write check, server-owned maps, CAS commit authored by `user`).
 * `authorize` adds a caller's own rule against the access read at each attempt's head (rollback).
 */
export function saveChanges(
  github: GitHub,
  user: Identity,
  input: SaveInput,
  authorize?: (access: Access) => void,
): Promise<SaveResult>;
export function saveChanges(
  github: GitHub,
  user: Identity,
  input: SaveInput,
  authorize: undefined,
  preparePart: PrepareSavePart,
): Promise<SaveConflicts | Awaited<ReturnType<PrepareSavePart>>>;
export async function saveChanges(
  github: GitHub,
  user: Identity,
  input: SaveInput,
  authorize?: (access: Access) => void,
  preparePart?: PrepareSavePart,
) {
  let aliases: Aliases | undefined;
  const proofFiles = new Map<string, Tooltip | null>();
  const verifiedCommits = new Set<string>();
  let verifiedHead: string | undefined;
  const clears = input.changes.filter(({ base, next }) => clearsEnglish(base, next));
  const hashes = input.changes.map(({ hash }) => hash);
  const globals = input.globals ?? [];
  const globalPaths = globalEntryPaths(globals);
  const publisher = exporter.publisherEnabled();
  // Carry the active exporter's PIN with the current copies whenever submitted markup needs it.
  const needsPin = (tooltip: Tooltip) => tooltip.hash === showcaseTooltipHash || needsLowering(tooltip);
  const readsPin =
    (publisher && input.changes.some(({ next }) => needsPin(next))) || globals.length > 0;
  const paths = [
    ...hashes.map((hash) => `tooltips/${hash}.json`),
    ...(readsPin ? [publisherPinPath] : []),
    ...globalPaths,
    sandboxPointersPath,
    aliasGroupsPath,
  ];
  let combine =
    !!github.saveTiming &&
    // Larger parts can exceed the response cap due to stored tooltip and alias data.
    // Keep their original read path so they do not pay for a discarded GraphQL query.
    hashes.length + globals.length <= 20 &&
    !clears.length &&
    !input.changes.some(
      ({ hash, translationRevisions }) =>
        (hash >= 1 && hash <= 3) || translationRevisions !== undefined,
    );
  for (let attempt = 0; attempt < 3; attempt++) {
    // The item list's commit is read beside the head and files; one token serves both reads.
    if (combine) await github.prepareSaveReads();
    const generatorRequest = combine && !preparePart ? github.generatorRevision() : undefined;
    // A failed read refuses the save where it is used, after the access check.
    generatorRequest?.catch(() => undefined);
    const snapshotRequest = combine
      ? timed(github, 'head_files', () => github.saveSnapshot(saveMetadata, paths))
      : undefined;
    const partInputs = preparePart
      ? await Promise.all([snapshotRequest, github.generatorRevision()])
      : undefined;
    const combined = partInputs ? partInputs[0] : await snapshotRequest;
    const generator = partInputs?.[1];
    if (!combined) combine = false;
    const snapshot =
      combined ?? (await timed(github, 'head', () => github.publishSnapshot(saveMetadata)));
    const headCommit = snapshot.head;
    const permissionFile = snapshot.files[0];
    if (!permissionFile)
      throw new HttpError(502, 'Missing repository file: config/permissions.json');
    let permissions = parsedPermissions.get(github.env);
    if (permissions?.sha !== permissionFile.sha) {
      permissions = {
        sha: permissionFile.sha,
        value: permissionsSchema.parse(permissionFile.value),
      };
      parsedPermissions.set(github.env, permissions);
    }
    const access = requireAccess(permissions.value, user, currentSaveRoles);
    authorize?.(access);
    const current =
      combined?.read() ?? (await timed(github, 'files', () => github.files(paths, headCommit)));
    const saveAliases = await timed(github, 'generator', async () => {
      // A picked shared sandbox perk is an alias of its target, exactly as push and publish see it.
      const groups = current.at(-1);
      const pointersFile = current.at(-2);
      if (groups)
        return (await consumerAliasScope(
          github,
          groups,
          pointersFile,
          [...hashes, showcaseTooltipHash],
          false,
          {
            cachePinnedInputs: combine,
            revision: generator ?? (await generatorRequest),
          },
        ))!.aliases;
      // Both legacy reads use the moving generator branch. Preserve their order.
      aliases ??= await loadAliases(github.env, github, generator);
      return withSandboxPointers(github, aliases, pointersFile, undefined, undefined, generator);
    });
    let pin: { value: unknown } | undefined = readsPin
      ? { value: current[input.changes.length]?.value }
      : undefined;
    // The PIN of the active exporter, if this save needs a publisher version.
    const exporterPin = async (tooltip: Tooltip) => {
      if (!publisher || !needsPin(tooltip)) return undefined;
      // A form only the merge brought in (another save at the head): read the PIN now.
      pin ??= { value: (await github.files([publisherPinPath], headCommit))[0]?.value };
      return pin;
    };
    const isAncestor = async (commit: string) => {
      if (commit === headCommit) return true;
      const response = await github.request(`/compare/${headCommit}...${commit}?per_page=1`);
      if (response.status === 404 || response.status === 422) return false;
      if (!response.ok) throw new HttpError(502, 'Cannot check translation revision history');
      const { status } = z.object({ status: z.string() }).parse(await response.json());
      return status === 'behind' || status === 'identical';
    };
    const readRevision = async (commit: string, hash: number): Promise<Tooltip | null> => {
      if (verifiedHead !== headCommit) {
        if (verifiedHead && !(await isAncestor(verifiedHead))) verifiedCommits.clear();
        verifiedHead = headCommit;
      }
      if (!verifiedCommits.has(commit)) {
        if (!(await isAncestor(commit))) return null;
        verifiedCommits.add(commit);
      }
      const key = `${commit}:${hash}`;
      if (commit === headCommit) {
        const file = current[input.changes.findIndex((change) => change.hash === hash)];
        return file ? tooltipSchema.parse(file.value) : null;
      }
      if (!proofFiles.has(key)) {
        const missing = input.changes.flatMap((change) =>
          [
            ...new Set(
              Object.values(change.translationRevisions ?? {}).map((proof) => proof.commit),
            ),
          ]
            .filter((ref) => ref !== headCommit && !proofFiles.has(`${ref}:${change.hash}`))
            .map((ref) => ({
              ref,
              path: `tooltips/${change.hash}.json`,
              key: `${ref}:${change.hash}`,
            })),
        );
        const files = await github.blobs(missing);
        for (const [index, { key }] of missing.entries()) {
          const file = files[index];
          proofFiles.set(key, file ? tooltipSchema.parse(file.value) : null);
        }
      }
      return proofFiles.get(key) ?? null;
    };
    const age = ageRule(
      snapshot.files[1]?.value,
      snapshot.files[2]?.value,
      github.env.LIVE_BRANCH,
      savedTooltips(github, headCommit),
    );
    const trailers = preparePart && {
      kept: [],
      changed: [],
      carried: [],
      marked: [],
      restored: [],
    };
    const plan = await timed(github, 'validation', async () => {
      const plan = await planSaveChanges(
        input,
        access,
        current,
        saveAliases,
        exporterPin,
        Date.now(),
        {
          login: user.login,
          headCommit,
          read: readRevision,
        },
        trailers,
        !!age,
      );
      if ('conflicts' in plan) return plan;
      const cleared = await clearedStates(
        github,
        headCommit,
        clears.map(({ next }) => next),
        {},
      );
      for (const { hash } of clears)
        if (cleared.get(hash)?.state !== 'removal')
          throw new HttpError(422, clearedSaveMessage(hash), { hash });
      if (snapshot.files[1])
        for (const tooltip of plan.tooltips)
          try {
            refuseInPlaceSave(tooltip);
          } catch (error) {
            throw partRefusal(error, tooltip.hash);
          }
      return plan;
    });
    if (globals.length) {
      if (
        (snapshot.files[1]?.value as { state?: unknown } | undefined)?.state !== 'active' ||
        pinVersion(pin?.value) < 1
      )
        throw new HttpError(503, globalsUnavailableMessage);
    }
    const planned = globals.length
      ? await planDirectGlobals(
          globals,
          current.slice(input.changes.length + 1, input.changes.length + 1 + globalPaths.length),
          access,
          user.login,
          headCommit,
          saveAliases,
          age,
        )
      : undefined;
    const globalConflicts = planned && 'conflicts' in planned ? planned.conflicts : undefined;
    if ('conflicts' in plan || globalConflicts)
      return {
        conflicts: 'conflicts' in plan ? plan.conflicts : [],
        ...(globalConflicts && { globalConflicts }),
      };
    const landed = planned && 'plans' in planned ? planned : undefined;
    await refuseRemovedLines(age, plan, landed?.plans ?? [], saveAliases);
    if (preparePart && trailers && generator)
      return preparePart(
        { ...plan, trailers },
        { head: headCommit, tree: snapshot.tree, generator },
      );
    const files = { ...plan.writes, ...landed?.files };
    const saved = {
      tooltips: plan.tooltips,
      ...(landed && { globals: landed.plans.map(({ entry }) => entry) }),
    };
    if (!Object.keys(files).length) return { commit: headCommit, ...saved, savedAt: Date.now() };
    try {
      const message = `${plan.message}${globalsTrailer(landed?.plans.filter(({ changed }) => changed) ?? [])}`;
      const commit = await github.commit(headCommit, files, message, user, {
        baseTree: snapshot.tree,
      });
      // Explicit body time is readable cross-origin without exposing response headers.
      return { commit, ...saved, savedAt: Date.now() };
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; reload and retry your save');
}

interface RevisionHistory {
  login: string;
  headCommit: string;
  read(commit: string, hash: number): Promise<Tooltip | null> | Tooltip | null;
}

/** Names the refused tooltip, so the rest of the save can go ahead without it. */
function partRefusal(error: unknown, hash: number | undefined): unknown {
  return hash !== undefined && error instanceof HttpError && [403, 422].includes(error.status)
    ? new HttpError(error.status, error.message, { hash })
    : error;
}

/** Stamp-only requests must name a real revision of this exact translation in data history. */
async function verifyTranslationRevisions(
  change: SaveInput['changes'][number],
  head: Tooltip | null,
  merged: Tooltip,
  access: Access,
  now: number,
  history: RevisionHistory | undefined,
) {
  const verified: Lang[] = [];
  const marked: Lang[] = [];
  const restored: Lang[] = [];
  const revisions = change.translationRevisions;
  if (!revisions) return { verified, marked, restored };
  const invalid = (lang: Lang) =>
    new HttpError(422, `Tooltip ${change.hash}: invalid ${lang} translation revision`);
  const snapshots = new Map<string, Tooltip | null>();
  for (const lang of languages) {
    if (lang === 'en') continue;
    const proof = revisions[lang];
    if (!proof) continue;
    if (!canEditLanguage(access, lang))
      throw new HttpError(403, 'You may confirm only languages you can edit');
    const before = head?.text[lang];
    const submitted = change.base?.text[lang];
    const after = merged.text[lang];
    if (
      !history ||
      !before ||
      !head?.text.en ||
      !submitted ||
      !after ||
      !merged.text.en ||
      after.updatedBy !== history.login ||
      Date.parse(after.updatedAt) > now + 5 * 60_000 ||
      after.sourceUpdatedAt !== proof.sourceUpdatedAt ||
      Date.parse(proof.sourceUpdatedAt) > Date.parse(merged.text.en!.updatedAt) ||
      Date.parse(proof.sourceUpdatedAt) > Date.parse(head.text.en.updatedAt) ||
      stableStringify({
        ...after,
        updatedAt: before.updatedAt,
        updatedBy: before.updatedBy,
        sourceUpdatedAt: before.sourceUpdatedAt,
      }) !== stableStringify(before) ||
      submitted.text !== after.text
    )
      throw invalid(lang);
    if (!snapshots.has(proof.commit))
      snapshots.set(proof.commit, await history.read(proof.commit, change.hash));
    const reviewed = snapshots.get(proof.commit);
    if (
      !reviewed ||
      reviewed.hash !== change.hash ||
      !reviewed.text.en ||
      reviewed.text[lang]?.text !== after.text
    )
      throw invalid(lang);
    const reviewedEnglish = reviewed.text.en!.updatedAt;
    if (proof.restore) {
      if ((reviewed.text[lang]?.sourceUpdatedAt ?? reviewedEnglish) !== proof.sourceUpdatedAt)
        throw invalid(lang);
      if (
        Date.parse(before.sourceUpdatedAt ?? head.text.en.updatedAt) ===
        Date.parse(proof.sourceUpdatedAt)
      ) {
        merged.text[lang] = before;
        continue;
      }
      restored.push(lang);
    } else {
      const state = translationStateOf(reviewed, lang);
      if (
        !isTranslatable(reviewed) ||
        reviewedEnglish !== proof.sourceUpdatedAt ||
        state.state !== 'outdated' ||
        state.reason === 'numbers'
      )
        throw invalid(lang);
      if (!isTranslatable(merged) || translationStateOf(merged, lang).reason === 'numbers') {
        merged.text[lang] = before;
        verified.push(lang);
        continue;
      }
      // A later confirmation (or a retry of this one) already covers what was reviewed.
      if (Date.parse(before.sourceUpdatedAt ?? '') >= Date.parse(proof.sourceUpdatedAt)) {
        merged.text[lang] = before;
        continue;
      }
      marked.push(lang);
    }
    verified.push(lang);
  }
  return { verified, marked, restored };
}

/** No text of a planned save starts to use a line that English has removed. */
export async function refuseRemovedLines(
  age: AgeRule | undefined,
  { tooltips, before }: Pick<Exclude<SavePlan, SaveConflicts>, 'tooltips' | 'before'>,
  globals: readonly GlobalPlan[],
  aliases: Aliases,
): Promise<void> {
  await refuseNewUses(
    age,
    tooltips.map((after, index) => ({ before: before[index], after })),
    aliases,
    { tooltips, globals: globals.map(({ entry }) => entry) },
  );
}

/** Validate and merge against one pinned head for either the Worker or the publisher Action. */
export async function planSaveChanges(
  input: SaveInput,
  access: Access,
  current: readonly ({ value: unknown } | null)[],
  saveAliases: Aliases,
  exporterPin: (
    tooltip: Tooltip,
  ) => { value: unknown } | undefined | Promise<{ value: unknown } | undefined>,
  now = Date.now(),
  revisionHistory?: RevisionHistory,
  partTrailers?: SaveTrailers,
  /** The translation age rule is on: English keeps the record of when it was replaced. */
  aged = false,
): Promise<SavePlan> {
  const conflicts: SaveConflicts['conflicts'] = [];
  const tooltips: Tooltip[] = [];
  const before: (Tooltip | null)[] = [];
  const writes: Record<string, Tooltip> = {};
  const changed: string[] = [];
  const carried: string[] = [];
  const kept: number[] = [];
  const marked: string[] = [];
  const restored: string[] = [];
  let reviewingHash: number | undefined;
  try {
    for (const [index, change] of input.changes.entries()) {
      reviewingHash = change.hash;
      const canonical = resolveAlias(change.hash, saveAliases);
      if (canonical !== change.hash) {
        throw new HttpError(
          422,
          `Tooltip ${change.hash} is an alias; edit canonical tooltip ${canonical}`,
        );
      }
      checkEdit(access, change.base, change.next, undefined, saveAliases);
      const file = current[index];
      const head = file ? tooltipSchema.parse(file.value) : null;
      if (head && head.hash !== change.hash)
        throw new HttpError(502, 'Stored tooltip hash mismatch');
      // Maps are server-owned. Preserve the submitted base's map for the merge, so a stale
      // client map cannot turn an otherwise untouched English entry into a competing edit.
      const sides = head && change.base && ignoreCopyTimes(change.base, head, change.next);
      const next = structuredClone((sides || change).next);
      if (next.text.en) {
        delete next.text.en.numbers;
        if (change.base?.text.en?.numbers) next.text.en.numbers = change.base.text.en.numbers;
      }
      const stored = head?.text.en;
      // Taking English out leaves an empty text (below). To take it out again is no change.
      if (aged && stored && !stored.text.trim() && !next.text.en) next.text.en = stored;
      let merged = next;
      let rebased = false;
      if (head && sides) {
        // Both inputs were already validated. Byte equality also avoids hashing and
        // reparsing the same tooltip twice solely to decide whether a merge is needed.
        rebased = stableStringify(head) !== stableStringify(change.base);
        const result = rebased
          ? merge3(withStoredRecord(head, sides.base), head, withStoredRecord(head, next))
          : { ok: true as const, merged: next };
        if (!result.ok) {
          // The merged sides, so that the browser finds exactly these conflicts.
          conflicts.push({
            ...change,
            base: sides.base,
            next,
            head,
            fields: result.conflicts.map(({ field }) => field),
            ...(revisionHistory && { headCommit: revisionHistory.headCommit }),
          });
          continue;
        }
        merged = result.merged;
      } else if (head && createdContent(head) === createdContent(next)) {
        // A new tooltip may have landed even when the browser never received its response.
        tooltips.push(head);
        before.push(head);
        continue;
      } else if (head || change.base) {
        conflicts.push({
          ...change,
          head,
          fields: ['$exists'],
          ...(head && revisionHistory && { headCommit: revisionHistory.headCommit }),
        });
        continue;
      }
      if (rebased) checkEdit(access, head, merged, undefined, saveAliases);
      // Against the real head, after the merge: what this commit does to the English revision.
      if (
        checkEnglishRevision(access, head, merged, input.noTranslationImpact === true, now) ===
        'kept'
      )
        kept.push(merged.hash);
      const english = merged.text.en;
      if (english) {
        const numbers =
          head?.text.en?.text === english.text
            ? structuredClone(head.text.en.numbers)
            : reconcileNumberMap(head?.text.en, english, merged);
        delete english.numbers;
        if (numbers) english.numbers = numbers;
      }
      // English that is taken out stays as an empty text, as the editor clears it: its record of
      // earlier revisions has to outlast it.
      if (aged && stored && !merged.text.en)
        merged.text.en = {
          text: '',
          updatedAt: new Date(Math.max(now, Date.parse(stored.updatedAt) + 1)).toISOString(),
          updatedBy: revisionHistory?.login ?? stored.updatedBy,
        };
      merged = withReplacedEnglish(head, merged, aged ? now : undefined);
      // Authorization above covers the submitted edits, before server-owned map changes.
      for (const lang of languages)
        if (lang !== 'en' && merged.text[lang]?.text !== head?.text[lang]?.text)
          refreshNumberFallbacks(merged, lang);
      if (rebased && head && sides) {
        const fields = replacedNumberFields(merged, head);
        if (fields.length) {
          conflicts.push({
            ...change,
            base: sides.base,
            next,
            head,
            fields,
            ...(revisionHistory && { headCommit: revisionHistory.headCommit }),
          });
          continue;
        }
        // Next to the newer English, my edit can be only markup: the translation stays as old as it
        // was.
        for (const lang of languages) {
          const entry = merged.text[lang];
          const before = head.text[lang];
          if (
            lang !== 'en' &&
            entry &&
            before &&
            !change.translationRevisions?.[lang] &&
            keepsTranslationRevision(head, lang, entry.text, merged.text.en)
          )
            merged.text[lang] = { ...before, text: entry.text };
        }
      }
      const revisions = await verifyTranslationRevisions(
        change,
        head,
        merged,
        access,
        now,
        revisionHistory,
      );
      checkTranslationStamps(head, merged, merged.text.en, revisions.verified);
      checkLanguageLines(head, merged);
      if (
        change.translationRevisions &&
        head &&
        stableStringify(head) === stableStringify(merged)
      ) {
        tooltips.push(merged);
        before.push(head);
        continue;
      }
      if (revisions.marked.length) marked.push(`${merged.hash}=${revisions.marked.join(',')}`);
      if (revisions.restored.length)
        restored.push(`${merged.hash}=${revisions.restored.join(',')}`);
      refuseUnlowerable(merged, await exporterPin(merged), 'saved', head);
      if (
        head &&
        head.text.en?.text !== merged.text.en?.text &&
        Object.keys(merged.text).some((lang) => lang !== 'en')
      ) {
        const result = carryNumberTranslations(head, merged, revisions.verified);
        merged = result.tooltip;
        if (result.carried.length) carried.push(`${merged.hash}=${result.carried.join(',')}`);
      }
      tooltips.push(merged);
      before.push(head);
      // Per-tooltip hints avoid attributing another item in a batch to this file.
      // Display only: permissions and the committed payload are unchanged.
      const fields = [
        ...languages.filter(
          (language) =>
            JSON.stringify(head?.text[language]) !== JSON.stringify(merged.text[language]),
        ),
        ...(['associated', 'custom', 'archive', 'compendium'] as const)
          .filter(
            (field) =>
              JSON.stringify(head?.[field] ?? (field === 'associated' ? [] : null)) !==
              JSON.stringify(merged[field] ?? (field === 'associated' ? [] : null)),
          )
          .map((field) => (field === 'associated' ? 'associations' : field)),
      ];
      if (
        (rebased || change.translationRevisions) &&
        !fields.length &&
        head &&
        stableStringify(head) === stableStringify(merged)
      )
        continue;
      writes[`tooltips/${merged.hash}.json`] = merged;
      changed.push(`${merged.hash}=${fields.join(',') || 'none'}`);
    }
  } catch (error) {
    throw partRefusal(error, reviewingHash);
  }
  if (conflicts.length) return { conflicts };
  if (partTrailers) Object.assign(partTrailers, { kept, changed, carried, marked, restored });
  return {
    writes,
    tooltips,
    before,
    // Carried languages are attributed per tooltip, immediately after Clarity-Changed.
    message: `${input.message}\n\n${kept.length ? `Clarity-No-Translation-Impact: ${kept.join(',')}\n` : ''}Clarity-Changed: ${changed.join(';') || 'none'}${carried.length ? `\nClarity-Carried: ${carried.join(';')}` : ''}${marked.length ? `\nClarity-Still-Correct: ${marked.join(';')}` : ''}${restored.length ? `\nClarity-Restored-Translation-Revision: ${restored.join(';')}` : ''}`,
  };
}
