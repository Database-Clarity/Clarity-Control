import { z } from 'zod';
import { permissionsSchema, stableStringify, tooltipSchema, type Permissions } from '@clarity/core';
import { aiAccessPath, aiGrantsSchema, teamGrants, type AiGrants } from '@clarity/core/aiAccess';
import { currentPermissions } from './access.js';
import { deleteAiKeys, grantFile } from './ai.js';
import { blobContent, blobSha, RefRace, type GitHub } from './github.js';
import { body, hashParam, HttpError, json } from './http.js';
import { requireAccess } from './permissions.js';
import type { Identity } from './types.js';
import { historySchema, pushedVersion } from './history.js';

const permissionsUpdateSchema = z
  .object({
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    permissions: permissionsSchema,
    /** AI grants (ai/access.json) and that file's blob SHA when loaded (null: no file). */
    ai: z
      .object({
        revision: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .nullable(),
        users: aiGrantsSchema,
      })
      .strict()
      .optional(),
  })
  .strict();

/** Who may use AI with their own key: maintainers always, anyone else only when granted. */
const aiUsers = (config: Permissions, grants: AiGrants) =>
  Object.keys(config.users).filter(
    (id) => config.users[id]!.role === 'maintainer' || grants[id] === 'own-key',
  );

/**
 * GET returns the permissions with the blob SHA they were read at (`revision`). PUT must send that
 * revision back; if the stored permissions have since changed - checked again on every ref-race
 * retry - the update is refused with 409 rather than overwriting (and so un-revoking) newer access.
 */
export async function managePermissions(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  const input = request.method === 'PUT' ? await body(request, permissionsUpdateSchema) : null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const head = await github.head();
    const file = await github.requiredFile('config/permissions.json', head);
    const current = permissionsSchema.parse(file.value);
    requireAccess(current, user, ['maintainer']);
    const stored = await grantFile(github, head);
    if (!input)
      return json({
        revision: file.sha,
        permissions: current,
        ai: { revision: stored.sha, users: stored.grants },
      });
    if (input.revision !== file.sha || (input.ai && input.ai.revision !== stored.sha)) {
      throw new HttpError(409, 'Permissions changed since they were loaded; reload and retry');
    }
    // An older client's save has no `worklists` block (built-in worklist visibility): it keeps the
    // stored block rather than erasing it. A client that sends the block replaces it.
    const next =
      input.permissions.worklists === undefined && current.worklists !== undefined
        ? { ...input.permissions, worklists: current.worklists }
        : input.permissions;
    // Partner membership changes only through PUT /exports/projects/:id/partners (logins resolved
    // to ids there). A client that drops or edits `partners` here (an older bundle) is refused.
    if (stableStringify(next.partners ?? null) !== stableStringify(current.partners ?? null)) {
      throw new HttpError(400, 'Export partners are managed on the exports page');
    }
    if (!Object.values(next.users).some((access) => access.role === 'maintainer')) {
      throw new HttpError(400, 'At least one maintainer must remain');
    }
    // An older client sends no grant map: the stored grants stay. Either way only people still
    // on the team keep one, and maintainers are never listed (they always have access).
    const grants = teamGrants(input.ai?.users ?? stored.grants, next.users);
    for (const id of Object.keys(grants))
      if (next.users[id]?.role === 'maintainer') delete grants[id];
    const grantsChanged = stableStringify(grants) !== stableStringify(stored.grants);
    const grantFileValue = { schemaVersion: 1, users: grants };
    try {
      const commit = await github.commit(
        head,
        {
          'config/permissions.json': next,
          ...(grantsChanged ? { [aiAccessPath]: grantFileValue } : {}),
        },
        `Update editor permissions by ${user.login}`,
        user,
      );
      const saved = await github.requiredFile('config/permissions.json', commit);
      // People who lost AI access lose their stored keys, after the commit succeeded.
      const kept = new Set(aiUsers(next, grants));
      await deleteAiKeys(
        github.env,
        aiUsers(current, stored.grants).filter((id) => !kept.has(id)),
      );
      return json({
        commit,
        revision: saved.sha,
        permissions: next,
        // The commit writes exactly blobContent(value), so its blob SHA is known without a read.
        ai: {
          revision: grantsChanged ? await blobSha(blobContent(grantFileValue)) : stored.sha,
          users: grants,
        },
      });
    } catch (error) {
      if (!(error instanceof RefRace)) throw error;
    }
  }
  throw new HttpError(409, 'Data branch kept moving; reload permissions and retry');
}

export async function history(
  request: Request,
  github: GitHub,
  user: Identity,
  rawHash: string,
): Promise<Response> {
  const hash = hashParam(rawHash);
  const url = new URL(request.url);
  const commit = url.searchParams.get('commit');
  const live = url.searchParams.get('live') === '1';
  const page = Number(url.searchParams.get('page') ?? '1');
  const path = `tooltips/${hash}.json`;
  // The version or the list starts beside the access check; nothing of it is sent before that.
  await github.prepareSaveReads();
  const version =
    !live && commit && /^[0-9a-f]{40}$/.test(commit) ? github.file(path, commit) : undefined;
  const list =
    !live && !commit && Number.isInteger(page) && page >= 1 && page <= 10000
      ? github.result(
          `/commits?${new URLSearchParams({
            sha: github.env.DATA_BRANCH,
            path,
            per_page: '30',
            page: String(page),
          })}`,
        )
      : undefined;
  for (const early of [version, list]) early?.catch(() => undefined);
  const { head, config } = await currentPermissions(github);
  requireAccess(config, user, ['maintainer', 'editor', 'trial', 'translator']);
  if (live) return pushedVersion(github, hash, head);
  if (commit) {
    if (!version) throw new HttpError(400, 'Invalid commit SHA');
    const file = await version;
    if (!file) throw new HttpError(404, 'Tooltip did not exist at that commit');
    const tooltip = tooltipSchema.parse(file.value);
    if (tooltip.hash !== hash) throw new HttpError(502, 'Stored tooltip hash mismatch');
    return json({ commit, tooltip });
  }
  if (!list) throw new HttpError(400, 'Invalid page');
  const commits = historySchema.parse(await list);
  return json({
    page,
    commits: commits.map((entry) => ({
      commit: entry.sha,
      author: entry.author?.login ?? entry.commit.author?.name ?? null,
      login: entry.author?.login ?? null,
      avatar: entry.author?.avatar_url ?? null,
      date: entry.commit.author?.date ?? null,
      message: entry.commit.message,
    })),
  });
}
