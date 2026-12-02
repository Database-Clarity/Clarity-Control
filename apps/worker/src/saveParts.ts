import { z } from 'zod';
import { hashSchema, type Tooltip } from '@clarity/core';
import { base64url, signToken, verifyToken } from './crypto.js';
import { blobContent, RefRace, SaveTiming, type GitHub } from './github.js';
import { body, HttpError, json } from './http.js';
import { savedChangesSchema, saveChanges, type SaveTrailers } from './save.js';
import type { Identity } from './types.js';

const oid = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[\w-]{43}$/);
const attempt = z.uuid();
const hashes = z.array(hashSchema).min(1).max(100);
const encoder = new TextEncoder();

async function checksum(value: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

const planSaveSchema = savedChangesSchema.extend({
  changes: savedChangesSchema.shape.changes.max(100),
  phase: z.literal('plan'),
  attempt,
  set: digest,
});

const landSaveSchema = z.strictObject({
  phase: z.literal('land'),
  parts: z
    .array(
      z.strictObject({
        proof: z.string().min(1).max(4096),
        payload: z.string().min(1),
      }),
    )
    .min(2)
    .max(6),
});

function saveCommitMessage(
  message: string,
  { kept, changed, carried, marked, restored }: SaveTrailers,
) {
  return `${message}\n\n${kept.length ? `Clarity-No-Translation-Impact: ${kept.join(',')}\n` : ''}Clarity-Changed: ${changed.join(';')}${carried.length ? `\nClarity-Carried: ${carried.join(';')}` : ''}${marked.length ? `\nClarity-Still-Correct: ${marked.join(';')}` : ''}${restored.length ? `\nClarity-Restored-Translation-Revision: ${restored.join(';')}` : ''}`;
}

const savePartToken = z.object({
  purpose: z.literal('save-part-v1'),
  user: z.number(),
  login: z.string(),
  noTranslationImpact: z.boolean(),
  attempt,
  set: digest,
  hashes,
  head: oid,
  tree: oid,
  generator: oid,
  payload: digest,
  exp: z.number(),
});

interface PartPayload {
  message: string;
  trailers: SaveTrailers;
  files: { hash: number; raw: string; write: boolean }[];
}

async function signSavePart(
  github: GitHub,
  user: Identity,
  input: {
    attempt: string;
    set: string;
    message: string;
    noTranslationImpact?: boolean;
    changes: readonly { hash: number }[];
  },
  plan: { writes: Record<string, Tooltip>; tooltips: Tooltip[]; trailers: SaveTrailers },
  snapshot: { head: string; tree: string; generator: string },
) {
  const payload = JSON.stringify({
    message: input.message,
    trailers: plan.trailers,
    files: plan.tooltips.map((tooltip) => ({
      hash: tooltip.hash,
      raw: blobContent(tooltip),
      write: Object.hasOwn(plan.writes, `tooltips/${tooltip.hash}.json`),
    })),
  } satisfies PartPayload);
  const proof = await signToken(
    {
      purpose: 'save-part-v1',
      user: user.id,
      login: user.login,
      noTranslationImpact: input.noTranslationImpact === true,
      attempt: input.attempt,
      set: input.set,
      hashes: input.changes.map(({ hash }) => hash),
      ...snapshot,
      payload: await checksum(payload),
      exp: Date.now() + 120_000,
    },
    github.env.SESSION_SECRET,
  );
  return { proof, payload };
}

async function landSaveParts(
  github: GitHub,
  user: Identity,
  { parts }: z.infer<typeof landSaveSchema>,
) {
  const plans = await Promise.all(
    parts.map(async ({ proof, payload }) => {
      const token = await verifyToken(proof, github.env.SESSION_SECRET, savePartToken);
      if (
        token.user !== user.id ||
        token.login !== user.login ||
        token.exp < Date.now() ||
        token.payload !== (await checksum(payload))
      )
        throw new HttpError(401, 'Invalid or expired save plan');
      // These exact bytes were authenticated by the part Worker above.
      return { token, plan: JSON.parse(payload) as PartPayload };
    }),
  );
  const first = plans[0].token;
  const ordered = plans.flatMap(({ token }) => token.hashes);
  const moved = () => new HttpError(409, 'Save inputs moved; prepare the save again');
  if (
    plans.some(
      ({ token }) =>
        token.head !== first.head ||
        token.tree !== first.tree ||
        token.generator !== first.generator,
    )
  )
    throw moved();
  if (
    plans.some(
      ({ token, plan }) =>
        token.attempt !== first.attempt ||
        token.set !== first.set ||
        token.noTranslationImpact !== first.noTranslationImpact ||
        plan.message !== plans[0].plan.message,
    ) ||
    ordered.length > 100 ||
    new Set(ordered).size !== ordered.length ||
    (await checksum(JSON.stringify(ordered))) !== first.set
  )
    throw new HttpError(400, 'Save plan does not cover the ordered edits');

  const tooltips: Tooltip[] = [];
  const rawFiles: Record<string, string> = {};
  const trailers: SaveTrailers = { kept: [], changed: [], carried: [], marked: [], restored: [] };
  const acceptedAt = new Date().toISOString();
  for (const { plan } of plans) {
    for (const { hash, raw, write } of plan.files) {
      const tooltip = JSON.parse(raw) as Tooltip;
      const predecessor = plan.trailers.successorSources?.[hash];
      if (write) {
        // The signed part binds the predecessor and the complete row. This is the first point
        // where the parts can share the timestamp of their atomic acceptance.
        if (predecessor && tooltip.englishSuccessors) {
          tooltip.englishSuccessors[predecessor] = acceptedAt;
          rawFiles[`tooltips/${hash}.json`] = blobContent(tooltip);
        } else rawFiles[`tooltips/${hash}.json`] = raw;
      }
      tooltips.push(tooltip);
    }
    trailers.kept.push(...plan.trailers.kept);
    trailers.changed.push(...plan.trailers.changed);
    trailers.carried.push(...plan.trailers.carried);
    trailers.marked.push(...plan.trailers.marked);
    trailers.restored.push(...plan.trailers.restored);
  }
  // The final ref update is non-forced and uses the exact head that supplied the permissions
  // and base tree. A concurrent forward write cannot be overwritten.
  await github.prepareSaveReads();
  const [head, generator] = await Promise.all([github.head(), github.generatorRevision()]);
  if (head !== first.head || generator !== first.generator) throw moved();
  try {
    const commit = Object.keys(rawFiles).length
      ? await github.commit(
          first.head,
          {},
          saveCommitMessage(plans[0].plan.message, trailers),
          user,
          {
            baseTree: first.tree,
            rawFiles,
          },
        )
      : head;
    return { commit, tooltips, savedAt: Date.now() };
  } catch (error) {
    if (error instanceof RefRace) throw moved();
    throw error;
  }
}

export async function saveMultipart(
  request: Request,
  github: GitHub,
  user: Identity,
  phase: 'plan' | 'land',
): Promise<Response> {
  const timing = new SaveTiming();
  github.saveTiming = timing;
  const done = timing.start('total');
  let response: Response | undefined;
  try {
    if (phase === 'plan') {
      const input = await body(request, planSaveSchema);
      await github.prepareSaveReads();
      const result = await saveChanges(github, user, input, undefined, (plan, snapshot) =>
        signSavePart(github, user, input, plan, snapshot),
      );
      response = json(result, 'conflicts' in result ? 409 : 200);
    } else {
      response = json(await landSaveParts(github, user, await body(request, landSaveSchema)));
    }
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
    console.info(`POST /save ${phase} timing`, header);
  }
  return response;
}
