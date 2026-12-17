import { z } from 'zod';
import { permissionsSchema } from '@clarity/core';
import { HttpError, json } from './http.js';
import { historySchema } from './history.js';
import { requireAccess } from './permissions.js';
import { currentSaveRoles } from './save.js';
import { entrySchema, paths } from './globals/model.js';
import type { GitHub } from './github.js';
import type { Identity } from './types.js';

export const isGlobalsPath = (path: string) => path === '/globals' || path.startsWith('/globals/');

const oid = z.string().regex(/^[a-f0-9]{40}$/);

/**
 * GET /globals/:id/history?page=N lists commits that touched the entry record;
 * GET /globals/:id/history?commit=<sha> returns that commit's record. Globals are saved by
 * `/save` with the tooltips, and a restore is an ordinary edit.
 */
async function entryHistory(request: Request, github: GitHub, user: Identity, id: string) {
  if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed');
  const {
    head,
    files: [permissions],
  } = await github.publishSnapshot(['config/permissions.json']);
  if (!permissions) throw new HttpError(502, 'Required repository file is missing');
  requireAccess(permissionsSchema.parse(permissions.value), user, currentSaveRoles);
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some((key) => key !== 'page' && key !== 'commit'))
    throw new HttpError(400, 'Invalid history query');
  const path = paths.entry(id);
  const commit = url.searchParams.get('commit');
  if (commit !== null) {
    if (!oid.safeParse(commit).success) throw new HttpError(400, 'Invalid commit SHA');
    const file = await github.file(path, commit);
    if (!file) throw new HttpError(404, 'Global entry did not exist at that commit');
    const entry = entrySchema.safeParse(file.value);
    if (!entry.success || entry.data.id !== id)
      throw new HttpError(502, 'This saved version cannot be read');
    return json({ kind: 'ok', value: { head, commit, entry: entry.data } });
  }
  const page = Number(url.searchParams.get('page') ?? '1');
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new HttpError(400, 'Invalid page');
  const query = new URLSearchParams({ sha: head, path, per_page: '30', page: String(page) });
  const commits = historySchema.parse(
    await github.immutable(JSON.stringify(['global-commits', head, id, page]), () =>
      github.result(`/commits?${query}`),
    ),
  );
  return json({
    kind: 'ok',
    value: {
      head,
      page,
      commits: commits.map((entry) => ({
        commit: entry.sha,
        author: entry.author?.login ?? entry.commit.author?.name ?? null,
        login: entry.author?.login ?? null,
        avatar: entry.author?.avatar_url ?? null,
        date: entry.commit.author?.date ?? null,
        message: entry.commit.message,
      })),
    },
  });
}

/** History of one global. Every other /globals route belongs to a web build from before `/save`. */
export async function globalsRoute(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  try {
    const id = /^\/globals\/(g_[a-zA-Z0-9_-]{8,80})\/history$/.exec(
      new URL(request.url).pathname,
    )?.[1];
    if (id) return await entryHistory(request, github, user, id);
    throw new HttpError(410, 'The site was updated. Reload the page to save; your draft is kept.');
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    const kind = error.status === 403 ? 'forbidden' : error.status >= 500 ? 'retry' : 'invalid';
    return json({ kind, message: error.message }, error.status);
  }
}
