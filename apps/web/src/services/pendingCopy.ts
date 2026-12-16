import type { CompendiumCell, CompendiumLink } from '@clarity/core';

/**
 * A Compendium link whose copy (`snapshot`) is still loading. The link itself is always there, so
 * "not loaded yet" never looks like "not linked"; only the copied cell is a stand-in. `fillCopies`
 * (compendiumCopies.ts) puts the real cell in. Until then nothing may compare, show, or send it:
 * views ask `isPendingLink`, stored drafts keep the copy's name instead (draftStorage.ts), and
 * `assertCopiesLoaded` stops a request that still holds one (the Worker's schema refuses it too).
 */
export interface PendingCell extends CompendiumCell {
  pendingCopy: string;
}
export interface PendingLink extends CompendiumLink {
  snapshot: PendingCell;
}

const text = 'The saved Compendium copy is still loading.';
export const pendingCell = (copy: string): PendingCell => ({
  plain: text,
  runs: [{ text }],
  pendingCopy: copy,
});

export const isPendingLink = (link: CompendiumLink | undefined): link is PendingLink =>
  link !== undefined && 'pendingCopy' in link.snapshot;

/** `body` is a JSON request body: the key cannot appear like this inside a quoted string. */
export function assertCopiesLoaded(body: unknown): void {
  if (typeof body === 'string' && body.includes('"pendingCopy":'))
    throw new Error(
      'The saved Compendium copies are still loading, so nothing was sent. Try again in a moment.',
    );
}
