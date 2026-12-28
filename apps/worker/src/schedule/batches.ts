import { z } from 'zod';
import {
  batchSaveChangeSchema,
  overlay,
  parseMember,
  sameTooltip,
  validateBatchSave,
} from './validation.js';
import {
  hashSchema,
  languages,
  aliasGroupsPath,
  globalsInPlacePath,
  removedLinesPath,
  sandboxPointersPath,
  stableStringify,
  tooltipSchema,
  type Aliases,
} from '@clarity/core';
import {
  reconcileScheduledNumbers,
  batchIdSchema,
  batchRemoveChunkSize,
  batchMemberSchema,
  batchSchema,
  batchStatusSchema,
  changedFields,
  initialRevisions,
  isContentChange,
  isOpenStatus,
  nextRevisions,
  withoutTranslations,
  schedulePaths,
  type Batch,
  type BatchMember,
} from '@clarity/core/schedule';
import { loadAliases } from '../catalog.js';
import { refuseUnlowerable } from '../elementTags.js';
import { RefRace, type GitHub, type TreeNode } from '../github.js';
import { body, HttpError, json } from '../http.js';
import {
  canEditLanguage,
  checkEdit,
  checkEnglishRevision,
  checkLanguageLines,
  checkTranslationStamps,
  sameTranslation,
  type Access,
} from '../permissions.js';
import { consumerAliasScope, withSandboxPointers } from '../sandboxPointers.js';
import { ageRule, refuseNewUses, savedTooltips } from '../translationAge.js';
import type { Identity } from '../types.js';
import {
  appendEvent,
  pushedHashes,
  refuseAliases,
  archivedCounter,
  by,
  checkedBatch,
  child,
  indexEntry,
  memberHashes,
  newUlid,
  readRoles,
  readState,
  saveChangeCap,
  scheduledSaveChangeCap,
  refuseClaimed,
  globalsListing,
  refuseGlobalScheduling,
  refuseOpenCap,
  refuseRevision,
  requireBatch,
  scheduleRoles,
  switches,
  withIndexEntry,
  type ScheduleState,
} from './store.js';

const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const messageSchema = z.string().trim().min(1).max(500);
const uniqueHashes = (list: readonly { hash: number }[]) =>
  new Set(list.map(({ hash }) => hash)).size === list.length;
const saveSchema = z
  .object({
    revision: revisionSchema,
    changes: z
      .array(batchSaveChangeSchema)
      .min(1)
      .max(saveChangeCap)
      .refine(uniqueHashes, 'Duplicate tooltip hash'),
    message: messageSchema,
  })
  .strict();
const rebaseSchema = z
  .object({
    revision: revisionSchema,
    hash: hashSchema,
    base: tooltipSchema.nullable(),
    next: tooltipSchema,
  })
  .strict()
  .refine(({ hash, base, next }) => next.hash === hash && (!base || base.hash === hash), {
    message: 'Change hash, base hash and next hash must agree',
  });
const removeSchema = z
  .object({
    revision: revisionSchema,
    hashes: z
      .array(hashSchema)
      .min(1)
      .max(batchRemoveChunkSize)
      .refine((list) => new Set(list).size === list.length, 'Duplicate tooltip hash'),
  })
  .strict();
// Names land in commit subjects and the UI: no control, format, or bidi characters.
const createSchema = z
  .object({
    name: batchSchema.shape.name.refine(
      (name) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name),
      'Name has control or formatting characters',
    ),
  })
  .strict();
/** Request bodies of batch writes (spec "Free-plan budget": ≤300 KiB, as /publish). */
const maxBody = 300 * 1024;

const batchDir = (batchId: string) => `schedule/batches/${batchId}`;
const tooltipPath = (hash: number) => `tooltips/${hash}.json`;
/** Q2 reads only what it decides on from another batch's batch.json (CPU, full histories). */
const holderSchema = z.looseObject({
  id: batchIdSchema,
  name: batchSchema.shape.name,
  status: batchStatusSchema,
});

/**
 * The PIN the active exporter's lowering is judged by, as /save decides (elementTags.ts): none
 * while push-live exports (it lowers element tags, `#{d}`, and `<enhanced/>`), else the data head's.
 */
function exporterPin(state: ScheduleState): { value: unknown } | undefined {
  return switches.publisher() ? { value: state.pin } : undefined;
}

function memberFile(member: BatchMember, batchId: string): [string, BatchMember] {
  return [schedulePaths.member(batchId, member.hash), member];
}

/** Writes one batch update (members, deletions, batch.json, index, event archive) by CAS. */
async function commitBatch(
  github: GitHub,
  state: ScheduleState,
  user: Identity,
  {
    batch,
    action,
    hashes,
    members,
    deletions = [],
    membership,
    contentChanged,
    events,
    message,
  }: {
    batch: Batch;
    action: Batch['events'][number]['action'];
    hashes: number[];
    members: BatchMember[];
    deletions?: string[];
    membership: number[];
    contentChanged: boolean;
    events: readonly TreeNode[] | null;
    message: string;
  },
) {
  const now = new Date().toISOString();
  const revisions = nextRevisions(batch, contentChanged);
  const appended = await appendEvent(
    batch,
    { at: now, by: by(user), action, ...revisions, hashes: [...hashes].sort((a, b) => a - b) },
    archivedCounter(github, state.head, batch.id, events),
  );
  const next = checkedBatch({ ...batch, ...revisions, events: appended.events });
  const index = withIndexEntry(state.index, indexEntry(next, membership, now));
  const commit = await github.commit(
    state.head,
    {
      ...Object.fromEntries(members.map((member) => memberFile(member, batch.id))),
      [schedulePaths.batch(batch.id)]: next,
      [schedulePaths.index]: index,
      ...(appended.archive ? { [appended.archive.path]: appended.archive.value } : {}),
    },
    `${message}\n\nClarity-Batch: ${batch.id}`,
    user,
    { baseTree: state.tree, deletions },
  );
  return { commit, batch: next };
}

/** GET /batches: the index at one head; member bodies are fetched from raw at that head. */
export async function listBatches(github: GitHub, user: Identity): Promise<Response> {
  const state = await readState(github, user, readRoles);
  return json({ head: state.head, index: state.index });
}

/** POST /batches {name} */
export async function createBatch(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  const { name } = await body(request, createSchema, 4096);
  const id = newUlid();
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await readState(github, user, scheduleRoles, { batchId: id });
    if (state.batch) throw new HttpError(409, 'Batch id collision; retry');
    refuseOpenCap(state.index);
    const now = new Date().toISOString();
    const batch = batchSchema.parse({
      id,
      name,
      createdBy: by(user),
      createdAt: now,
      ...initialRevisions,
      status: 'draft',
      notBefore: null,
      zone: null,
      opId: null,
      scheduledContentRevision: null,
      claim: null,
      result: null,
      events: [{ at: now, by: by(user), action: 'create', ...initialRevisions }],
    } satisfies Batch);
    const index = withIndexEntry(state.index, indexEntry(batch, [], now));
    try {
      const commit = await github.commit(
        state.head,
        { [schedulePaths.batch(id)]: batch, [schedulePaths.index]: index },
        `Create batch "${name}"\n\nClarity-Batch: ${id}`,
        user,
        { baseTree: state.tree },
      );
      return json({ commit, batch }, 201);
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; retry');
}

/**
 * Q2: refuses hashes that a different OPEN batch already holds, from a names-only listing of
 * schedule/batches/<id>/tooltips at the CAS head (never index.json). Terminal batches keep their
 * member files as history, so a listed batch's status decides (one read at the same head).
 */
async function refuseOtherOpenBatches(
  github: GitHub,
  state: ScheduleState,
  listing: readonly TreeNode[] | null,
  batchId: string,
  hashes: readonly number[],
): Promise<void> {
  if (!hashes.length) return;
  const wanted = new Set(hashes);
  const holders = new Map<string, number[]>();
  for (const dir of listing ?? []) {
    if (dir.name === batchId || !batchIdSchema.safeParse(dir.name).success) continue;
    const held = memberHashes(child(dir.entries, 'tooltips')).filter((hash) => wanted.has(hash));
    if (held.length) holders.set(dir.name, held);
  }
  if (!holders.size) return;
  const ids = [...holders.keys()];
  const files = await github.files(
    ids.map((id) => schedulePaths.batch(id)),
    state.head,
  );
  for (const [index, file] of files.entries()) {
    if (!file) continue; // a directory without batch.json holds no batch
    const other = holderSchema.parse(file.value);
    if (other.id !== ids[index]) throw new HttpError(502, 'Stored batch id mismatch');
    if (isOpenStatus(other.status))
      throw new HttpError(
        409,
        `Tooltip ${holders.get(other.id)![0]} is already in the open batch "${other.name}"; one open batch per tooltip`,
        { hashes: holders.get(other.id), batchId: other.id },
      );
  }
}

/**
 * POST /batches/:id/save {revision, changes, message}: /save semantics against the members'
 * stored proposals (spec "Worker API", "Permissions").
 */
export async function saveBatch(
  request: Request,
  github: GitHub,
  user: Identity,
  batchId: string,
): Promise<Response> {
  const input = await body(request, saveSchema, maxBody);
  let aliases: Aliases | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await readState(github, user, [...scheduleRoles, 'translator'], {
      batchId,
      extra: [sandboxPointersPath, aliasGroupsPath],
      trees: [{ path: batchDir(batchId), depth: 2 }, globalsListing],
    });
    const batch = requireBatch(state, batchId);
    refuseClaimed(batch);
    refuseRevision(batch, input.revision);
    if (batch.draftStaging)
      throw new HttpError(409, 'Finish saving the draft batch before replacing its changes');
    if (batch.status !== 'draft' && input.changes.length > scheduledSaveChangeCap)
      throw new HttpError(
        422,
        `A scheduled batch takes at most ${scheduledSaveChangeCap} changes per save`,
      );
    if (batch.status !== 'draft') refuseGlobalScheduling(state.trees[1] ?? null);
    const access = state.access;
    const ownDir = state.trees[0];
    const own = new Set(memberHashes(child(ownDir, 'tooltips')));
    const adds = input.changes.filter(({ hash }) => !own.has(hash)).map(({ hash }) => hash);
    if (adds.length) {
      if (access.role === 'translator')
        throw new HttpError(403, 'Translators may change only tooltips already in the batch');
      if (batch.status !== 'draft') throw new HttpError(409, 'Unschedule to edit');
    }
    // Every change must name a canonical tooltip, as /save checks (a member the generator has
    // since aliased is refused too: publishing it would export its target instead).
    if (!state.extra[1]) aliases ??= await loadAliases(github.env, github);
    const scope = state.extra[1]
      ? await consumerAliasScope(
          github,
          state.extra[1],
          state.extra[0],
          input.changes.map(({ hash }) => hash),
        )
      : undefined;
    refuseAliases(
      input.changes.map(({ hash }) => hash),
      scope?.aliases ?? (await withSandboxPointers(github, aliases ?? {}, state.extra[0])),
    );
    if (adds.length) {
      // Q2 needs every batch's members: a names-only listing of them all, at the SAME head (a
      // moved head retries the attempt). Edit-only saves never pay for it.
      const listing = await github.publishSnapshot(
        [],
        [],
        [{ path: 'schedule/batches', depth: 3 }],
      );
      if (listing.head !== state.head) continue;
      await refuseOtherOpenBatches(github, state, listing.trees[0] ?? null, batchId, adds);
    }
    // A scheduled batch also reads what composition reads (C1-C4), so a translation save can
    // never make a field `unpublished` behind the signed request (root ruling after P1).
    const scheduled = batch.status !== 'draft';
    const files = await github.files(
      [
        ...input.changes.map(({ hash }) =>
          own.has(hash) ? schedulePaths.member(batchId, hash) : tooltipPath(hash),
        ),
        // Current is the displayed source when this batch does not change English. Pin it to
        // the same CAS head as the member, including on retries.
        ...input.changes.map(({ hash }) => tooltipPath(hash)),
        ...(scheduled
          ? [...input.changes.map(({ hash }) => `live/tooltips/${hash}.json`), 'live/pushed.json']
          : []),
      ],
      state.head,
    );
    const pushed = scheduled ? pushedHashes(files.at(-1)) : undefined;
    const now = new Date().toISOString();
    const { conflicts, before, written } = validateBatchSave({
      batch,
      batchId,
      input,
      own,
      files,
      pushed,
      pin: exporterPin(state),
      access,
      now,
      user,
      head: state.head,
    });
    if (conflicts.length) return json({ conflicts }, 409);
    if (!written.length) return json({ commit: null, batch, members: [] });
    // approvalInput depends only on membership, bases, and the proposals without translations,
    // so a save that adds nothing and keeps every non-translation part is no content change
    // (exact; saves never move a base). Otherwise core decides.
    const contentChanged =
      written.length !== before.length ||
      before.some(
        (stored, index) =>
          stableStringify(withoutTranslations(stored.proposed)) !==
          stableStringify(withoutTranslations(written[index]!.proposed)),
      )
        ? isContentChange(before, written)
        : false;
    // Translation-only edits keep a scheduled batch's signed content (I5).
    if (batch.status !== 'draft' && contentChanged) throw new HttpError(409, 'Unschedule to edit');
    const membership = [...new Set([...own, ...written.map(({ hash }) => hash)])];
    try {
      const result = await commitBatch(github, state, user, {
        batch,
        action: 'save',
        hashes: written.map(({ hash }) => hash),
        members: written,
        membership,
        contentChanged,
        events: child(ownDir, 'events'),
        message: input.message,
      });
      return json({ ...result, members: written, savedAt: Date.now() });
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; reload and retry your save');
}

/** Reads a draft batch and its own listing for a maintainer/editor content write. */
async function draftState(github: GitHub, user: Identity, batchId: string, revision: number) {
  const state = await readState(github, user, scheduleRoles, {
    batchId,
    extra: [sandboxPointersPath, aliasGroupsPath, globalsInPlacePath, removedLinesPath],
    trees: [{ path: batchDir(batchId), depth: 2 }],
  });
  const batch = requireBatch(state, batchId);
  refuseClaimed(batch);
  refuseRevision(batch, revision);
  if (batch.status !== 'draft') throw new HttpError(409, 'Unschedule to edit');
  const own = memberHashes(child(state.trees[0], 'tooltips'));
  return { state, batch, own, events: child(state.trees[0], 'events') };
}

/**
 * POST /batches/:id/rebase {revision, hash, base, next}: maintainer/editor only (a translator can
 * never move a base). The new base is current at this head; `next` is the rebased proposal.
 */
export async function rebaseBatch(
  request: Request,
  github: GitHub,
  user: Identity,
  batchId: string,
): Promise<Response> {
  const input = await body(request, rebaseSchema, maxBody);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, batch, own, events } = await draftState(github, user, batchId, input.revision);
    if (!own.includes(input.hash))
      throw new HttpError(404, `Tooltip ${input.hash} is not in this batch`);
    if (state.extra[0] || state.extra[1]) {
      const scope = state.extra[1]
        ? await consumerAliasScope(github, state.extra[1], state.extra[0], [input.hash])
        : undefined;
      refuseAliases(
        [input.hash],
        scope?.aliases ??
          (await withSandboxPointers(
            github,
            await loadAliases(github.env, github),
            state.extra[0],
          )),
      );
    }
    const [memberRaw, currentRaw] = await github.files(
      [schedulePaths.member(batchId, input.hash), tooltipPath(input.hash)],
      state.head,
    );
    if (!memberRaw) throw new HttpError(502, `Batch member ${input.hash} is unreadable`);
    const stored = parseMember(memberRaw.value, batchId, input.hash);
    const current = currentRaw ? tooltipSchema.parse(currentRaw.value) : null;
    if (current && current.hash !== input.hash)
      throw new HttpError(502, 'Stored tooltip hash mismatch');
    if (!sameTooltip(input.base, current))
      return json({ error: 'Current changed; rebase again', current }, 409);
    // The old proposal can supply an unassigned locale only if the batch changed it.
    const proposedFields = changedFields(stored.base, stored.proposed);
    for (const lang of languages) {
      const next = input.next.text[lang];
      if (
        !canEditLanguage(state.access, lang) &&
        !sameTranslation(current?.text[lang], next) &&
        !(
          proposedFields.includes(`text.${lang}`) &&
          sameTranslation(stored.proposed.text[lang], next)
        )
      )
        throw new HttpError(403, `You do not have permission to edit ${lang} text`);
    }
    checkEdit(state.access, stored.proposed, input.next, current?.text ?? {});
    checkEdit(state.access, current, input.next, stored.proposed.text);
    const changed = changedFields(current, input.next);
    if (!changed.length)
      throw new HttpError(422, 'Nothing left to publish; remove the tooltip from the batch');
    const transfer = reconcileScheduledNumbers(
      stored.base,
      current,
      stored.proposed,
      overlay(current, input.next, changed),
    );
    if (!transfer.ok) throw new HttpError(422, transfer.reason);
    const proposed = transfer.tooltip;
    // Activation commits the proposal's English stamps: same revision rule as a batch save.
    checkEnglishRevision(state.access, current, proposed, false);
    checkTranslationStamps(current, proposed);
    checkLanguageLines(current, proposed, stored);
    refuseUnlowerable(proposed, exporterPin(state), 'saved', current);
    const age = ageRule(
      state.extra[2]?.value,
      state.extra[3]?.value,
      github.env.LIVE_BRANCH,
      async (hashes: number[]) => {
        const inBatch = hashes.filter((hash) => own.includes(hash));
        const files = await github.files(
          inBatch.map((hash) => schedulePaths.member(batchId, hash)),
          state.head,
        );
        const others = hashes.filter((hash) => !own.includes(hash));
        const saved = await savedTooltips(github, state.head)(others);
        const known = new Map([
          ...others.map((hash, index) => [hash, saved[index]!] as const),
          ...inBatch.map((hash, index) => {
            const file = files[index];
            return [hash, file ? parseMember(file.value, batchId, hash).proposed : null] as const;
          }),
        ]);
        return hashes.map((hash) => known.get(hash)!);
      },
    );
    if (age?.lines.length)
      await refuseNewUses(
        age,
        [{ before: current, after: proposed }],
        await loadAliases(github.env, github),
      );
    const member = batchMemberSchema.parse({
      hash: input.hash,
      base: current,
      baseCommit: state.head,
      proposed,
      updatedAt: new Date().toISOString(),
      updatedBy: user.login,
    });
    try {
      const result = await commitBatch(github, state, user, {
        batch,
        action: 'rebase',
        hashes: [input.hash],
        members: [member],
        membership: own,
        contentChanged: isContentChange([stored], [member]),
        events,
        message: `Rebase ${input.hash} in batch "${batch.name}"`,
      });
      return json({ ...result, members: [member] });
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; retry');
}

/** POST /batches/:id/remove {revision, hashes}: maintainer/editor; draft only. */
export async function removeFromBatch(
  request: Request,
  github: GitHub,
  user: Identity,
  batchId: string,
): Promise<Response> {
  const input = await body(request, removeSchema, 64 * 1024);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, batch, own, events } = await draftState(github, user, batchId, input.revision);
    const missing = input.hashes.filter((hash) => !own.includes(hash));
    if (missing.length)
      throw new HttpError(404, `Tooltip ${missing[0]} is not in this batch`, { hashes: missing });
    const files = await github.files(
      input.hashes.map((hash) => schedulePaths.member(batchId, hash)),
      state.head,
    );
    const removed = files.map((file, index) => {
      if (!file) throw new HttpError(502, `Batch member ${input.hashes[index]} is unreadable`);
      return parseMember(file.value, batchId, input.hashes[index]!);
    });
    // Dropping a proposal must be an edit this role could make on the stored member.
    for (const member of removed)
      if (member.base) checkEdit(state.access, member.proposed, member.base);
    const gone = new Set(input.hashes);
    try {
      const result = await commitBatch(github, state, user, {
        batch,
        action: 'remove',
        hashes: input.hashes,
        members: [],
        deletions: input.hashes.map((hash) => schedulePaths.member(batchId, hash)),
        membership: own.filter((hash) => !gone.has(hash)),
        contentChanged: true,
        events,
        message: `Remove ${input.hashes.length} tooltip(s) from batch "${batch.name}"`,
      });
      return json(result);
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; retry');
}

export type { Access };
