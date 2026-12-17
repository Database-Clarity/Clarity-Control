import type { Tooltip } from '@clarity/core';

/** What a draft row stands for: a tooltip by its hash, or a global by its stable ID. */
export type DraftKey = number | string;

export const isGlobalKey = (key: DraftKey): key is string =>
  typeof key === 'string' && /^g_[A-Za-z0-9_-]{8,80}$/.test(key);

/** A key of the Current draft store as rows use it. */
export const draftKey = (key: string): DraftKey => (isGlobalKey(key) ? key : Number(key));

/** The key of a change or conflict: `global` is set only for a global. */
export const changeKey = ({ hash, global }: { hash: number; global?: string }): DraftKey =>
  global ?? hash;

/** A tooltip's draft sits under its hash; a global's (a document of hash 1, 2, or 3) under its ID. */
export const isCurrentKey = (key: string, hash: number) =>
  key === String(hash) || (hash >= 1 && hash <= 3 && isGlobalKey(key));

/** The base of a draft for a global nobody has saved yet: it has no name. */
export const newGlobalBase = (hash: number): Tooltip => ({ hash, associated: [], text: {} });

/** The stable ID of a global created here; the save keeps it. */
export const newGlobalId = () => `g_${crypto.randomUUID()}`;
