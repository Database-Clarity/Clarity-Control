import { permissionsSchema, type Permissions } from '@clarity/core';
import type { GitHub, RepoFile } from './github.js';
import { HttpError } from './http.js';

/**
 * The current head, the permissions at it, and `paths` at the same commit, in ONE GitHub read.
 * The two reads this replaces (the head, then a file at it) had to wait for each other.
 */
export async function currentPermissions(
  github: GitHub,
  paths: readonly string[] = [],
): Promise<{ head: string; config: Permissions; files: (RepoFile | null)[] }> {
  const { head, files } = await github.publishSnapshot(['config/permissions.json', ...paths]);
  const [file, ...rest] = files;
  if (!file)
    throw new HttpError(502, 'Required repository file is missing: config/permissions.json');
  return { head, config: permissionsSchema.parse(file.value), files: rest };
}
