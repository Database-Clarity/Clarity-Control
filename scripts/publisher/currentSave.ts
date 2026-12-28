import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import {
  clearsEnglish,
  currentSaveIntent,
  currentSavePartBytes,
  currentSavePath,
  currentSaveStageLifetime,
  currentSaveRefusal,
  currentSaveStagePaths as paths,
  currentSaveStageRecord,
  currentSaveStagingCapability,
  currentSaveUploadUsage,
  globalsInPlacePath,
  permissionsSchema,
  publishOpIdSchema,
  removedLinesPath,
  stableStringify,
  tooltipSchema,
  type CurrentSaveStageRecord,
} from '@clarity/core';
import type { Publisher } from './publisher.js';
import { appCredits, RefRace, requesterCredits, type Tree } from './git.js';
import { json } from './batch.js';
import { GlobalsPublisher, hasGlobals } from './globals.js';
import { activeGlobalsFence, assertInPlaceDocuments, publishedGlobals } from './globalsInPlace.js';
import {
  planSaveChanges,
  refuseRemovedLines,
  savedChangesSchema,
  currentSaveRoles,
} from '../../apps/worker/src/save.js';
import { globalAggregatePath } from '../../apps/worker/src/github.js';
import { clearedSaveMessage, requireAccess } from '../../apps/worker/src/permissions.js';
import { globalsTrailer, type GlobalPlan } from '../../apps/worker/src/globals/plan.js';
import { HttpError } from '../../apps/worker/src/http.js';
import { ageRule } from '../../apps/worker/src/translationAge.js';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const pinSchema = z.object({
  sourceSha: z.string(),
  sha256: z.string(),
  // Any value: pinVersion judges it, and reads an unknown one as no version at all.
  publisherVersion: z.unknown().optional(),
  capabilities: z.array(z.string()),
});

function readSubmission(
  pub: Publisher,
  head: string,
  id: string,
  record: Extract<CurrentSaveStageRecord, { status: 'queued' }>,
) {
  const { payload, sig } = record.envelope;
  const key = createPublicKey(pub.options.publicKey);
  if (
    sha256(key.export({ type: 'spki', format: 'der' })) !== pub.options.keyFingerprint ||
    !verify(null, Buffer.from(payload), key, Buffer.from(sig, 'base64'))
  )
    throw new Error('Invalid staged Current save signature');
  const intent = currentSaveIntent.parse(JSON.parse(payload));
  if (
    stableStringify(intent) !== payload ||
    intent.requestId !== id ||
    intent.repo !== pub.options.repo ||
    intent.branch !== pub.options.dataBranch ||
    intent.parts !== record.parts ||
    stableStringify(intent.requester) !== stableStringify(record.requester) ||
    !pub.git.ancestor(intent.sourceCommit, head)
  )
    throw new Error('Staged Current save source identity changed');

  const source = pub.git.tree(intent.sourceCommit);
  const staged = currentSaveStageRecord.parse(pub.read(source, paths.record(id)));
  if (
    staged.status !== 'uploading' ||
    staged.parts !== intent.parts ||
    stableStringify(staged.requester) !== stableStringify(intent.requester)
  )
    throw new Error('Staged Current save manifest does not match its source');
  const chunks: Buffer[] = [];
  for (let part = 0; part < intent.parts; part++) {
    const raw = pub.read(source, paths.part(id, part));
    if (typeof raw !== 'string') throw new Error('Missing staged Current save part');
    const bytes = Buffer.from(raw, 'base64');
    if (!bytes.length || bytes.length > currentSavePartBytes || bytes.toString('base64') !== raw)
      throw new Error('Invalid staged Current save part');
    chunks.push(bytes);
  }
  const bytes = Buffer.concat(chunks);
  if (sha256(bytes) !== intent.digest) throw new Error('Staged Current save content changed');
  return savedChangesSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
}

function requestIds(tree: Tree) {
  return Object.keys(tree)
    .flatMap((path) => {
      if (!path.startsWith(currentSavePath) || !path.endsWith('/request.json')) return [];
      const id = publishOpIdSchema.safeParse(
        path.slice(currentSavePath.length, -'/request.json'.length),
      );
      return id.success ? [id.data] : [];
    })
    .sort();
}

function discardStage(tree: Tree, id: string) {
  for (const path of Object.keys(tree)) if (path.startsWith(paths.prefix(id))) delete tree[path];
  delete tree[paths.kick(id)];
}

/** The writes of a save, tooltips and globals, and their receipt become visible through one data ref CAS. */
export async function drainCurrentSaves(pub: Publisher) {
  const ref = `refs/heads/${pub.options.dataBranch}`;
  const initial = pub.git.tree(pub.head(pub.options.dataBranch));
  if (!activeGlobalsFence(pub, initial)) return;
  for (const id of requestIds(initial)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const head = pub.head(pub.options.dataBranch);
      const tree = { ...pub.git.tree(head) };
      if (!activeGlobalsFence(pub, tree)) return;
      const record = currentSaveStageRecord.safeParse(pub.read(tree, paths.record(id)));
      if (!record.success) break;
      const started = record.data;
      const now = pub.options.now();
      if (
        started.status !== 'queued' &&
        now - Date.parse(started.updatedAt) < currentSaveStageLifetime
      )
        break;
      discardStage(tree, id);
      if (started.status === 'uploading') {
        const path = paths.usage(started.requester.id);
        const usage = currentSaveUploadUsage.safeParse(pub.read(tree, path));
        if (usage.success && usage.data.active?.requestId === id)
          tree[path] = pub.writeBlob(json({ ...usage.data, active: null }));
      }
      const outcome = { requester: started.requester, updatedAt: new Date(now).toISOString() };
      let parent = head;
      if (started.status === 'queued') {
        let plan: Awaited<ReturnType<typeof planSaveChanges>> | undefined;
        let globals: GlobalPlan[] = [];
        let landed = tree;
        try {
          const input = readSubmission(pub, head, id, started);
          const access = requireAccess(
            permissionsSchema.parse(pub.read(tree, 'config/permissions.json')),
            started.requester,
            currentSaveRoles,
          );
          const pin = pinSchema.parse(pub.read(tree, '.publisher/PIN'));
          if (
            pin.sourceSha !== pub.options.publisherSha ||
            pin.sha256 !== pub.options.publisherDigest ||
            !pin.capabilities.includes(currentSaveStagingCapability)
          )
            throw new Error(
              'Installed publisher does not match the staged Current save capability',
            );
          const current = input.changes.map(({ hash }) => {
            const value = pub.read(tree, `tooltips/${hash}.json`);
            return value === undefined ? null : { value };
          });
          const age = ageRule(
            pub.read(tree, globalsInPlacePath),
            pub.read(tree, removedLinesPath),
            pub.options.liveBranch,
            (hashes) =>
              hashes.map((hash) => {
                const value = pub.read(tree, `tooltips/${hash}.json`);
                return value === undefined ? null : tooltipSchema.parse(value);
              }),
          );
          const validated = await planSaveChanges(
            input,
            access,
            current,
            pub.aliasesAt(tree),
            () => ({ value: pin }),
            now,
            {
              login: started.requester.login,
              headCommit: head,
              read(commit, hash) {
                if (!pub.git.ancestor(commit, head)) return null;
                const value = pub.read(pub.git.tree(commit), `tooltips/${hash}.json`);
                return value === undefined ? null : tooltipSchema.parse(value);
              },
            },
            undefined,
            !!age,
          );
          if (
            !('conflicts' in validated) &&
            Object.keys(validated.writes).some((path) => globalAggregatePath.test(path)) &&
            hasGlobals(tree)
          )
            throw new HttpError(409, 'Shared text documents change only through their globals');
          const store = new GlobalsPublisher(pub);
          const merged = store.planSave(
            tree,
            input.globals ?? [],
            access,
            started.requester.login,
            pub.aliasesAt(tree),
          );
          if ('conflicts' in merged)
            plan = {
              conflicts: 'conflicts' in validated ? validated.conflicts : [],
              globalConflicts: merged.conflicts,
            };
          else if (!('conflicts' in validated)) {
            await refuseRemovedLines(age, validated, merged.plans, pub.aliasesAt(tree));
            globals = merged.plans.filter(({ changed }) => changed);
            landed = { ...tree };
            for (const [path, tooltip] of Object.entries(validated.writes))
              landed[path] = pub.writeBlob(json(tooltip));
            if (globals.length)
              store.applySave(landed, head, pub.head(pub.options.liveBranch), globals);
            // Read back: a rename in the same save may have rewritten these texts.
            const published = publishedGlobals(pub, landed);
            for (const { hash } of validated.tooltips) {
              const tooltip = tooltipSchema.parse(pub.read(landed, `tooltips/${hash}.json`));
              try {
                assertInPlaceDocuments([tooltip], published);
              } catch (error) {
                throw new HttpError(422, error instanceof Error ? error.message : String(error), {
                  hash,
                });
              }
            }
          }
          const clears = input.changes.filter(({ base, next }) => clearsEnglish(base, next));
          const cleared = pub.clearedStates(
            tree,
            clears.map(({ next }) => next),
            {},
          );
          for (const { hash } of clears)
            if (cleared.get(hash) !== 'removal')
              throw new HttpError(422, clearedSaveMessage(hash), { hash });
          plan ??= validated;
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          plan = undefined;
          const refused = currentSaveRefusal.safeParse(
            error instanceof HttpError ? error.details : undefined,
          );
          tree[paths.record(id)] = pub.writeBlob(
            json({
              ...outcome,
              status: 'failed',
              error: error.message.slice(0, 2000),
              ...(refused.success && { details: refused.data }),
            }),
          );
        }
        if (plan) {
          if ('conflicts' in plan) {
            tree[paths.conflicts(id)] = pub.writeBlob(json(plan));
            tree[paths.record(id)] = pub.writeBlob(json({ ...outcome, status: 'conflicts' }));
          } else {
            if (Object.keys(plan.writes).length || globals.length) {
              Object.assign(tree, landed);
              parent = pub.git.commit(
                head,
                tree,
                `${plan.message}${globalsTrailer(globals)}`,
                requesterCredits(started.requester),
              );
            }
            tree[paths.record(id)] = pub.writeBlob(
              json({ ...outcome, status: 'saved', commit: parent, savedAt: pub.options.now() }),
            );
          }
        }
      }
      try {
        const receipt = pub.git.commit(
          parent,
          tree,
          `Record staged Current save ${id}`,
          appCredits,
        );
        pub.git.cas(ref, head, receipt);
        break;
      } catch (error) {
        if (!(error instanceof RefRace)) throw error;
      }
    }
  }
}
