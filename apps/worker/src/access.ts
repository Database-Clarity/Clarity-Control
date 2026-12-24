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
  const snapshot = await github
    .publishSnapshot(['config/permissions.json', ...paths])
    .catch((error: unknown) => {
      if (paths.length && error instanceof HttpError && error.status === 502) return undefined;
      throw error;
    });
  if (!snapshot) {
    // GitHub cuts long files in a combined read; `file` reads them whole at the same head.
    const { head, config } = await currentPermissions(github);
    const files = await Promise.all(paths.map((path) => github.file(path, head)));
    return { head, config, files };
  }
  const [file, ...files] = snapshot.files;
  if (!file)
    throw new HttpError(502, 'Required repository file is missing: config/permissions.json');
  return { head: snapshot.head, config: permissionsSchema.parse(file.value), files };
}
