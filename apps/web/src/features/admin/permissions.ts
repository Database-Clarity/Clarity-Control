import {
  defaultWorklistRoles,
  permissionsSchema,
  type Lang,
  type Permissions,
  type WorklistRole,
} from '@clarity/core';
import type { AiGrants } from '@clarity/core/aiAccess';

export type Access = Permissions['users'][string];
export const roles: Access['role'][] = ['maintainer', 'editor', 'trial', 'translator'];

export function maintainerCount(permissions: Permissions): number {
  return Object.values(permissions.users).filter((user) => user.role === 'maintainer').length;
}

/**
 * A translator's languages and managed languages after a change: managing needs the language
 * (and never English), and an empty managed list is left out (the schema needs at least one).
 */
export function translatorAccess(
  access: Access,
  languages: NonNullable<Access['languages']>,
  manages: NonNullable<Access['manages']> = access.manages ?? [],
): Access {
  const kept = manages.filter((lang) => lang !== 'en' && languages.includes(lang));
  const next: Access = { ...access, languages };
  delete next.manages;
  return kept.length ? { ...next, manages: kept } : next;
}

export function changeAccess(
  permissions: Permissions,
  id: string,
  access: Access | undefined,
): Permissions {
  const users = { ...permissions.users };
  if (access) users[id] = access;
  else delete users[id];
  // Spread first: everything besides `users` (the export `partners` map) is kept as loaded.
  const next = permissionsSchema.parse({ ...permissions, users });
  if (!maintainerCount(next)) throw new Error('At least one maintainer must remain.');
  return next;
}

/**
 * The grants a save stores: people on the team who are not maintainers (maintainers always have
 * AI access, so they are never listed).
 */
export function aiGrants(permissions: Permissions, grants: AiGrants): AiGrants {
  return Object.fromEntries(
    Object.entries(grants).filter(
      ([id]) => permissions.users[id] && permissions.users[id].role !== 'maintainer',
    ),
  );
}

/** Whether a person may use AI with their own key: maintainers always, others when ticked. */
export function hasAi(access: Access, id: string, grants: AiGrants | undefined): boolean {
  return access.role === 'maintainer' || grants?.[id] === 'own-key';
}

/**
 * How many people and built-in worklists differ between the loaded and the edited document; a
 * person whose AI tick changed counts once, with any other change to them.
 */
export function changeCount(
  original: Permissions,
  edited: Permissions,
  originalGrants: AiGrants = {},
  editedGrants: AiGrants = originalGrants,
): number {
  const ids = new Set([...Object.keys(original.users), ...Object.keys(edited.users)]);
  let count = 0;
  for (const id of ids)
    if (
      JSON.stringify(original.users[id]) !== JSON.stringify(edited.users[id]) ||
      (edited.users[id] && originalGrants[id] !== editedGrants[id])
    )
      count++;
  for (const list of ['drafts', 'parity'] as const)
    if (
      JSON.stringify(worklistRoles(original, list)) !== JSON.stringify(worklistRoles(edited, list))
    )
      count++;
  return count;
}

/** The roles besides maintainers that see a shared built-in worklist (stored or default). */
export function worklistRoles(
  permissions: Permissions,
  list: 'drafts' | 'parity',
): readonly WorklistRole[] {
  const roles = permissions.worklists?.[list] ?? defaultWorklistRoles;
  return workRoles.filter((role) => roles.includes(role));
}
const workRoles: readonly WorklistRole[] = ['editor', 'trial', 'translator'];

/** The document with `list` shown to `roles` (maintainers always); kept as a stored block. */
export function changeWorklistRoles(
  permissions: Permissions,
  list: 'drafts' | 'parity',
  roles: readonly WorklistRole[],
): Permissions {
  return permissionsSchema.parse({
    ...permissions,
    worklists: {
      drafts: [...worklistRoles(permissions, 'drafts')],
      parity: [...worklistRoles(permissions, 'parity')],
      [list]: workRoles.filter((role) => roles.includes(role)),
    },
  });
}

/** The non-English languages a person works in (maintainers: none listed, they have all). */
export function extraLanguages(access: Access): Lang[] {
  if (access.role === 'maintainer') return [];
  return (access.languages ?? []).filter((lang) => lang !== 'en');
}

/** Whether a person edits or translates English (editors and trials always; translators if set). */
export function worksInEnglish(access: Access): boolean {
  return access.role === 'maintainer' || access.role !== 'translator'
    ? true
    : (access.languages ?? []).includes('en');
}

/** A permissions document with its AI grants (absent from an older Worker). */
export interface Edited {
  permissions: Permissions;
  grants?: AiGrants;
}

/**
 * `theirs` (saved by someone else since `base` was loaded) with my edits put back. A person or
 * built-in worklist they changed too, to something else than mine, stays theirs; `dropped` names
 * those. All of mine are dropped when together they would leave no maintainer.
 */
export function keepEdits(
  base: Edited,
  mine: Edited,
  theirs: Edited,
): { edited: Edited; dropped: string[] } {
  const users = { ...theirs.permissions.users };
  const grants = theirs.grants && { ...theirs.grants };
  const kept: string[] = [];
  const dropped: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const merge = (name: string, [was, now, other]: readonly unknown[], apply: () => void) => {
    if (same(was, now) || same(now, other)) return;
    if (!same(was, other)) dropped.push(name);
    else {
      kept.push(name);
      apply();
    }
  };
  for (const id of new Set([
    ...Object.keys(base.permissions.users),
    ...Object.keys(mine.permissions.users),
  ])) {
    const now = mine.permissions.users[id];
    const person = ({ permissions, grants: ai }: Edited) => [
      permissions.users[id] ?? null,
      // Without a person there is no grant to compare.
      (permissions.users[id] && ai?.[id]) ?? null,
    ];
    merge((now ?? base.permissions.users[id]!).login, [base, mine, theirs].map(person), () => {
      if (now) users[id] = now;
      else delete users[id];
      if (!grants) return;
      const grant = mine.grants?.[id];
      if (grant) grants[id] = grant;
      else delete grants[id];
    });
  }
  let permissions = permissionsSchema.parse({ ...theirs.permissions, users });
  for (const [list, name] of [
    ['drafts', 'the Drafts worklist'],
    ['parity', 'the Compendium parity worklist'],
  ] as const) {
    const shown = [base, mine, theirs].map((side) => worklistRoles(side.permissions, list));
    merge(name, shown, () => {
      permissions = changeWorklistRoles(permissions, list, shown[1]!);
    });
  }
  return maintainerCount(permissions)
    ? { edited: { permissions, grants }, dropped }
    : { edited: theirs, dropped: [...kept, ...dropped] };
}
