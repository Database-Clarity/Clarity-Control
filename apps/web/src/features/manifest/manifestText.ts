import { useSyncExternalStore } from 'react';
import type { Item } from '../../services/generatorSchema';
import { diffWords, type WordChange } from '../../ui/diff/diffWords';

const leadingWord = /^[\p{L}\p{M}\p{N}]+(?:[-'’][\p{L}\p{M}\p{N}]+)*(?=\p{P}*(?:\s|$))/u;

/** Keep a shared word when diffWords sees its trailing punctuation as part of the word. */
export function diffManifestWords(before: string, after: string): WordChange[] {
  const parts = diffWords(before, after);
  const result: WordChange[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const next = parts[index + 1];
    if (part.kind === 'delete' && next?.kind === 'insert') {
      const word = leadingWord.exec(part.text)?.[0];
      if (word && leadingWord.exec(next.text)?.[0] === word) {
        result.push({ kind: 'equal', text: word });
        if (part.text.length > word.length)
          result.push({ kind: 'delete', text: part.text.slice(word.length) });
        if (next.text.length > word.length)
          result.push({ kind: 'insert', text: next.text.slice(word.length) });
        index++;
        continue;
      }
    }
    result.push(part);
  }
  return result;
}

/** Keep replacements readable: whitespace alone must not split a changed phrase. */
export function manifestWordDiff(parts: WordChange[]): WordChange[] {
  const result: WordChange[] = [];
  for (let index = 0; index < parts.length;) {
    if (parts[index].kind === 'equal') {
      result.push(parts[index++]);
      continue;
    }
    let end = index + 1;
    while (end < parts.length && (parts[end].kind !== 'equal' || !parts[end].text.trim())) end++;
    // Keep trailing unchanged whitespace outside the replacement.
    if (parts[end - 1].kind === 'equal') end--;
    const run = parts.slice(index, end);
    const removed = run
      .filter((part) => part.kind !== 'insert')
      .map((part) => part.text)
      .join('');
    const added = run
      .filter((part) => part.kind !== 'delete')
      .map((part) => part.text)
      .join('');
    if (removed) result.push({ kind: 'delete', text: removed });
    if (
      removed &&
      added &&
      !/\s$/u.test(removed) &&
      !/^\s/u.test(added) &&
      !(/^\p{P}/u.test(removed) && /^\p{P}/u.test(added))
    ) {
      result.push({ kind: 'equal', text: ' ' });
    }
    if (added) result.push({ kind: 'insert', text: added });
    index = end;
  }
  return result;
}

/**
 * The share of a word diff's ink that changed, as the Compendium Changes view measures it:
 * (removed + added) / (2 × unchanged + removed + added). Compare with INLINE_MAX_SHARE.
 */
export function changedInkShare(parts: WordChange[]): number {
  let changed = 0;
  let total = 0;
  for (const part of parts) {
    const ink = part.text.replace(/\s+/gu, '').length;
    if (part.kind === 'equal') total += 2 * ink;
    else {
      changed += ink;
      total += ink;
    }
  }
  return total ? changed / total : 0;
}

/**
 * Sandbox perk hash -> [name, description], as written by scripts/manifest/sandbox-perks.mjs. The
 * description is empty for a perk listed only for its name.
 */
export type SandboxPerkText = Record<string, readonly [name: string, description: string]>;

export interface SandboxPerkLine {
  hash: number;
  /** Empty when Bungie's definition has no display name. */
  name: string;
  description: string;
}

export type ManifestText =
  /** The item's own in-game description. */
  | { kind: 'own'; description: string }
  /** No description of its own: what its linked sandbox perks say, in the item's perk order. */
  | { kind: 'sandbox'; perks: SandboxPerkLine[] }
  /** The fallback is needed, and the bundled perk text has not arrived yet. */
  | { kind: 'loading' }
  /** Neither the item nor any linked sandbox perk has a description. */
  | { kind: 'none'; perkHashes: number[] };

/**
 * The manifest text to show for an entry: its own description, else the descriptions of its
 * sandbox perks (artifact perks, armour mods, and fragments describe themselves only there).
 * Pure: `perks` is `undefined` while the bundled perk text is still loading.
 */
export function manifestText(
  item: Pick<Item, 'inGameDescription' | 'sandboxPerkHashes'> | undefined,
  perks: SandboxPerkText | undefined,
): ManifestText {
  const description = item?.inGameDescription?.trim();
  if (description) return { kind: 'own', description };
  const perkHashes = item?.sandboxPerkHashes ?? [];
  if (!perkHashes.length) return { kind: 'none', perkHashes };
  if (!perks) return { kind: 'loading' };
  const lines: SandboxPerkLine[] = [];
  for (const hash of perkHashes) {
    const text = perks[hash];
    // Several items list one perk twice, and several perks repeat one sentence: show each once.
    // A perk listed only for its name has no text to show here.
    if (!text?.[1] || lines.some((line) => line.hash === hash)) continue;
    lines.push({ hash, name: text[0], description: text[1] });
  }
  return lines.length ? { kind: 'sandbox', perks: lines } : { kind: 'none', perkHashes };
}

/**
 * A sandbox perk's own display name: `undefined` when the bundled text does not list the hash,
 * empty when Bungie's definition has no display name.
 */
export function sandboxPerkName(hash: number, perks: SandboxPerkText): string | undefined {
  return perks[hash]?.[0].trim();
}

/** One line for the collapsed row. */
export function manifestSummary(text: ManifestText): string {
  switch (text.kind) {
    case 'own':
      return text.description.replace(/\s*\n\s*/g, ' ');
    case 'sandbox': {
      // Stat lines ("-10 Grenade") say little: lead with the perks that have real text.
      const worded = text.perks.filter((perk) => perk.description !== perk.name);
      const shown = worded.length ? worded : text.perks;
      return `Sandbox ${text.perks.length === 1 ? 'perk' : 'perks'}: ${shown.map((perk) => perk.description.replace(/\s*\n\s*/g, ' ')).join(' / ')}`;
    }
    case 'loading':
      return 'Loading sandbox perk text…';
    case 'none':
      return 'No manifest description';
  }
}

/** Plain manifest descriptions, in perk order, for the base/enhanced word comparison. */
export function manifestDescription(text: ManifestText): string {
  return text.kind === 'own'
    ? text.description
    : text.kind === 'sandbox'
      ? text.perks.map((perk) => perk.description).join('\n')
      : '';
}

// ---- the bundled sandbox perk text: one lazy chunk, fetched once, never per entry ----
let loaded: SandboxPerkText | undefined;
let pending: Promise<void> | undefined;
let failed = false;
const listeners = new Set<() => void>();

function valid(value: unknown): value is { perks: SandboxPerkText } {
  const perks = (value as { perks?: unknown } | null)?.perks;
  if (!perks || typeof perks !== 'object') return false;
  for (const entry of Object.values(perks))
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      typeof entry[1] !== 'string'
    )
      return false;
  return true;
}

/** Starts the one-off load (idempotent). A failed load leaves the perk text empty. */
export function loadSandboxPerkText(
  source: () => Promise<unknown> = () => import('./sandbox-perks.json').then((m) => m.default),
): Promise<void> {
  pending ??= source()
    .then((value) => {
      if (!valid(value)) throw new Error('Unexpected sandbox perk text');
      loaded = value.perks;
    })
    .catch(() => {
      failed = true;
      loaded = {};
    })
    .then(() => {
      for (const listener of listeners) listener();
    });
  return pending;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The perk text once loaded; `undefined` before. */
export function useSandboxPerkText(): SandboxPerkText | undefined {
  return useSyncExternalStore(
    subscribe,
    () => loaded,
    () => undefined,
  );
}

export const sandboxPerkTextFailed = () => failed;

/** Test seam. */
export function resetSandboxPerkText(perks?: SandboxPerkText) {
  loaded = perks;
  pending = perks ? Promise.resolve() : undefined;
  failed = false;
  for (const listener of listeners) listener();
}
