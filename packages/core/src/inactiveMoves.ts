import { z } from 'zod';
import { resolveAlias, type Aliases } from './aliases.js';
import { associationSchema } from './associations.js';
import { stableStringify } from './contentHash.js';
import {
  exportLegacy,
  isLegacyAliasStub,
  usesEnglishFallback,
  type LegacyExportEntry,
  type LegacyExportOptions,
} from './exportLegacy.js';
import { languages } from './languages.js';
import type { LegacyCatalog } from './legacy.js';
import { lowerConsumerMarkup } from './markup/braces.js';
import { publishableHash } from './publishableHash.js';
import { tooltipSchema, type Tooltip, type TooltipInput } from './schemas.js';
import { validateTextWithReads } from './validation/index.js';

export const inactiveMovesPath = 'config/inactive.json';
export const inactiveHashKey = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .refine((value) => Number(value) <= 0xffffffff);
export const inactiveMovesSchema = z.record(
  inactiveHashKey,
  z
    .object({
      by: z.number().int().positive(),
      at: z.string().datetime({ offset: true }),
      note: z.string().trim().max(1000).optional(),
      /** Retain a move-out marker so a partial publish can restore this item's stubs. */
      inactive: z.literal(false).optional(),
    })
    .strict(),
);
/**
 * `derived` is never stored: it marks a removal derived from the saved tooltip (`withDerivedMoves`),
 * so the same removal path applies and its refusals name the reason. `cleared`: its English was
 * cleared. `removed`: the game no longer has the perk, and a maintainer confirmed that in Archive.
 */
export type DerivedRemoval = 'cleared' | 'removed';
export type InactiveMoves = Record<
  string,
  z.infer<typeof inactiveMovesSchema>[string] & { derived?: DerivedRemoval }
>;

/** Item identity is deliberate: moving an alias suppresses that stub alone. */
export function isMovedInactive(hash: number, moves: InactiveMoves | undefined): boolean {
  return !!moves && Object.hasOwn(moves, String(hash)) && moves[String(hash)]?.inactive !== false;
}

/** Only a selected canonical row publishes its own move and the decisions for its stubs. */
export function selectedInactiveMoves(
  moves: InactiveMoves,
  hashes: Iterable<number>,
  aliases: Aliases,
): InactiveMoves {
  const selected = new Set(hashes);
  return Object.fromEntries(
    Object.entries(moves).filter(([hash]) => selected.has(resolveAlias(Number(hash), aliases))),
  );
}

/** Empty files preserve old digests; active rows change when their incoming stubs change. */
export async function inactivePublishableHash(
  tooltip: Tooltip,
  aliases: Aliases,
  moves: InactiveMoves = {},
): Promise<string> {
  if (isMovedInactive(tooltip.hash, moves)) {
    return inactiveRemovalHash(tooltip.hash);
  }
  return publishableHash(tooltip, activeAliases(aliases, moves));
}

/** The published removal marker is the SHA-256 of this text. */
export const inactiveRemovalInput = (hash: number) => stableStringify({ inactive: hash });

/** Stable published removal marker, including for an item with no stored tooltip. */
export async function inactiveRemovalHash(hash: number): Promise<string> {
  return sha256(inactiveRemovalInput(hash));
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** No English of its own. The global libraries (1 to 3) are never descriptions. */
export const withoutEnglish = (tooltip: Tooltip) =>
  tooltip.hash > 3 && !tooltip.text.en?.text.trim();

/**
 * A tooltip whose English was cleared (owner 2026-11-25: "Review lists it as "Removed", and
 * publishing takes it out"): `removal` while the published version still has English, `removed`
 * once its removal is published. Everything else keeps its rules: never published, or published
 * without English. `isMovedInactive` is decided first.
 */
export function clearedState(
  tooltip: Tooltip,
  marker: string | undefined,
  removalMarker: string,
  publishedEnglish: boolean,
): 'removal' | 'removed' | undefined {
  if (!withoutEnglish(tooltip) || marker === undefined) return undefined;
  if (marker === removalMarker) return 'removed';
  return publishedEnglish ? 'removal' : undefined;
}

/** Whether a save clears a tooltip's English. */
export const clearsEnglish = (base: Tooltip | null, next: Tooltip) =>
  !!base && !withoutEnglish(base) && withoutEnglish(next);

/** What a reviewed clear names: the saved text, and the published version it removes. */
export const clearedReviewInput = ({ hash, text }: Tooltip, marker: string | undefined) =>
  stableStringify({ cleared: hash, text, published: marker });

/** The reviewed digest of a clear; its published marker is the removal marker. */
export async function clearedReviewHash(
  tooltip: Tooltip,
  marker: string | undefined,
): Promise<string> {
  return sha256(clearedReviewInput(tooltip, marker));
}

/** The reviewed digest of a removal confirmed in Archive: the saved text and the Archive note. */
export async function archivedReviewHash(tooltip: Tooltip): Promise<string> {
  return sha256(archivedReviewInput(tooltip));
}
export const archivedReviewInput = ({ hash, text, archive }: Tooltip) =>
  stableStringify({ removed: hash, text, archive });

/** The moves a publish of these tooltips applies (selected rows only, never stored). */
export function withDerivedMoves(
  moves: InactiveMoves,
  removals: Iterable<readonly [hash: number, derived: DerivedRemoval]>,
): InactiveMoves {
  const entries = [...removals].map(
    ([hash, derived]) => [hash, { by: 0, at: '', derived }] as const,
  );
  return entries.length ? { ...moves, ...Object.fromEntries(entries) } : moves;
}

/** How a refusal names a removed target. */
const removedKind = (hash: number, moves: InactiveMoves, aliases: Aliases) =>
  (moves[hash] ?? moves[resolveAlias(hash, aliases)])?.derived ?? 'inactive';

export const unreviewedInactiveMessage =
  'Publish inactive move decisions in Review changes before scheduling or publishing this batch';

/** A text batch has no inactive intent: only an already published move may affect its output. */
export async function hasUnpublishedInactiveMove(
  hash: number,
  snapshot: Tooltip | null,
  pushed: string | undefined,
  aliases: Aliases,
  moves: InactiveMoves,
): Promise<boolean> {
  const selected = Object.values(selectedInactiveMoves(moves, [hash], aliases));
  if (!selected.length) return false;
  // Moving a never-published item in and back out has no live decision to review.
  // A published removal still has a pushed marker and must use Review to re-add text.
  if (!snapshot && !pushed && selected.every((move) => move.inactive === false)) return false;
  if (isMovedInactive(hash, moves) || !snapshot || !pushed) return true;
  return (await inactivePublishableHash(snapshot, aliases, moves)) !== pushed;
}

const activeAliasSnapshots = new WeakMap<Aliases, WeakMap<InactiveMoves, Aliases>>();
export function activeAliases(aliases: Aliases, moves: InactiveMoves): Aliases {
  const cached = activeAliasSnapshots.get(aliases)?.get(moves);
  if (cached) return cached;
  const keys = Object.keys(moves);
  if (!keys.some((key) => isMovedInactive(Number(key), moves))) return aliases;
  const active = Object.fromEntries(
    Object.entries(aliases)
      .filter(
        ([key]) =>
          !isMovedInactive(Number(key), moves) &&
          !isMovedInactive(resolveAlias(Number(key), aliases), moves),
      )
      .map(([key, value]) => {
        // Removing an intermediate alias must not change another stub's canonical identity.
        const to = resolveAlias(Number(key), aliases);
        return [key, to === value.to ? value : { ...value, to }];
      }),
  );
  let snapshots = activeAliasSnapshots.get(aliases);
  if (!snapshots) activeAliasSnapshots.set(aliases, (snapshots = new WeakMap()));
  snapshots.set(moves, active);
  return active;
}

/**
 * Resolve against the complete source before removing anything. Importers must be moved too,
 * or edited to stop reading the removed text, before the removal can publish. Nested imports,
 * aliases, and title bodies use the real resolver; global documents are required inputs.
 * `moves` is the candidate's published state, not every staged move in editor data. A partial
 * publisher must apply only its selected rows to the live snapshot before calling this helper.
 */
export function exportWithInactiveMoves(
  inputs: readonly TooltipInput[],
  now: number,
  catalog?: LegacyCatalog,
  aliases: Aliases = {},
  moves: InactiveMoves = {},
  options?: LegacyExportOptions,
): Record<string, LegacyExportEntry> {
  if (!Object.keys(moves).some((hash) => isMovedInactive(Number(hash), moves)))
    return exportLegacy(inputs, now, catalog, aliases, options);
  const tooltips = inputs.map((input) => tooltipSchema.parse(input));
  for (const hash of [1, 2, 3])
    if (isMovedInactive(hash, moves))
      throw new Error(
        `Global tooltip ${hash} is a required output input; move it out of Inactive before publishing`,
      );
  const kept = tooltips.filter((tooltip) => !isMovedInactive(tooltip.hash, moves));
  // Validate what consumers will read, including ordinary imports introduced by a global export.
  const resolved = options?.globalsInPlace
    ? exportLegacy(kept, now, catalog, aliases, options)
    : undefined;
  for (const language of languages) {
    const imports = Object.fromEntries(
      tooltips.map((tooltip) => {
        const entry = resolved?.[tooltip.hash];
        if (entry && !isLegacyAliasStub(entry))
          return [tooltip.hash, entry.editor[language]?.main ?? ''];
        const text = usesEnglishFallback(tooltip, language)
          ? tooltip.text.en
          : tooltip.text[language];
        return [tooltip.hash, lowerConsumerMarkup(text?.text ?? '')];
      }),
    );
    for (const alias of Object.keys(aliases))
      imports[alias] = imports[resolveAlias(Number(alias), aliases)] ?? '';
    for (const tooltip of kept) {
      for (const { hash } of tooltip.associated)
        if (isMovedInactive(resolveAlias(hash, aliases), moves))
          throw new Error(
            `Tooltip ${tooltip.hash} associates ${removedKind(hash, moves, aliases)} tooltip ${hash}`,
          );
      const text = imports[tooltip.hash];
      if (!text) continue;
      const { reads } = validateTextWithReads(
        text,
        language,
        {
          imports,
          variables: imports[2] ?? '',
          titles: imports[3] ?? '',
        },
        false,
        tooltip.hash,
        aliases,
      );
      for (const [key, hash] of reads.imports)
        if (isMovedInactive(hash, moves) || isMovedInactive(Number(key), moves))
          throw new Error(
            `Tooltip ${tooltip.hash} imports ${removedKind(hash, moves, aliases)} tooltip ${hash} (${language})`,
          );
    }
  }
  // Keep the original alias map for canonical identity checks, then suppress moved stubs.
  const entries = resolved ?? exportLegacy(kept, now, catalog, aliases);
  for (const hash of Object.keys(moves))
    if (isMovedInactive(Number(hash), moves)) delete entries[hash];
  return entries;
}

/**
 * Apply only the selected rows' decisions to an already merged live candidate. Other staged
 * moves cannot leak into an unrelated publish. Validate retained live text, not saved drafts:
 * an importer must be edited/published, or removed in the same operation, before its target.
 */
export function applyInactiveLive(
  perks: Readonly<Record<string, unknown>>,
  moves: InactiveMoves,
  hashes: Iterable<number>,
  aliases: Aliases,
  previous: Readonly<Record<string, unknown>> = perks,
): Record<string, unknown> {
  if (!Object.keys(moves).length) return perks as Record<string, unknown>;
  const selected = selectedInactiveMoves(moves, hashes, aliases);
  const result = { ...perks };
  const removed = new Set<number>();
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const erase = (hash: number) => {
    delete result[hash];
    removed.add(hash);
  };
  // Pick recomputation can recreate a missing stub. Only its selected canonical row may
  // re-add it; both move-in and move-out markers retain the pre-merge published absence.
  for (const key of Object.keys(moves))
    if (!Object.hasOwn(selected, key) && !Object.hasOwn(previous, key)) erase(Number(key));
  for (const key of Object.keys(selected)) {
    const hash = Number(key);
    if (!isMovedInactive(hash, selected)) continue;
    if ([1, 2, 3].includes(hash))
      throw new Error(`Global tooltip ${hash} is a required output input`);
    const gone = new Set([hash]);
    // A canonical removal also removes old live stubs, even if the generator no longer lists them.
    if (resolveAlias(hash, aliases) === hash)
      for (const [stub, value] of Object.entries(result))
        if (
          Object.hasOwn(aliases, stub) &&
          // A derived removal takes only its own stubs: a row with its own text is another
          // publication, unless a cleared entry's grouped perk only waited for it to publish. A
          // perk Bungie removed may itself be such a perk, so that exception is for clears alone.
          (!selected[key]!.derived ||
            (selected[key]!.derived === 'cleared' &&
              (aliases[stub]!.kind === 'name' || (record(value) && 'aliasOf' in value)))) &&
          resolveAlias(Number(stub), aliases) === hash
        )
          gone.add(Number(stub));
    // Also the pointers to a perk that waited: they still name it, not this entry.
    for (const [stub, value] of Object.entries(result))
      if (record(value) && gone.has(Number(value.aliasOf))) gone.add(Number(stub));
    gone.forEach(erase);
  }
  // Move-out markers stay absent until their own row re-adds them. Staged move-ins that are
  // still live remain available to unrelated publishers, exactly as the live file says.
  for (const key of Object.keys(moves)) if (!Object.hasOwn(result, key)) removed.add(Number(key));
  if (!removed.size) return result;
  const liveAliases: Aliases = { ...aliases };
  for (const [key, value] of Object.entries(perks))
    if (record(value) && typeof value.aliasOf === 'number')
      liveAliases[key] = { to: value.aliasOf, kind: 'name' };
  for (const language of languages)
    for (const field of ['main', 'secondary'] as const) {
      const imports: Record<string, string> = {};
      for (const [key, value] of Object.entries(result)) {
        if (!record(value) || 'aliasOf' in value) continue;
        const editor = value.editor;
        if (!record(editor)) throw new Error(`Invalid live tooltip ${key}`);
        const translation = editor[language];
        imports[key] =
          record(translation) && typeof translation[field] === 'string' ? translation[field] : '';
      }
      for (const [key, value] of Object.entries(result))
        if (record(value) && typeof value.aliasOf === 'number')
          imports[key] = imports[value.aliasOf] ?? '';
      for (const [key, value] of Object.entries(result)) {
        if (!record(value) || 'aliasOf' in value) continue;
        if (Array.isArray(value.associated))
          for (const entry of value.associated) {
            const target = associationSchema.safeParse(entry);
            if (!target.success) continue;
            const { hash } = target.data;
            if (removed.has(hash) || removed.has(resolveAlias(hash, liveAliases)))
              throw new Error(
                `Tooltip ${key} associates ${removedKind(hash, moves, liveAliases)} tooltip ${hash}`,
              );
          }
        const text = imports[key];
        if (!text) continue;
        const { reads } = validateTextWithReads(
          text,
          language,
          {
            imports,
            variables: imports[2] ?? '',
            titles: imports[3] ?? '',
          },
          false,
          Number(key),
          liveAliases,
        );
        for (const [source, hash] of reads.imports)
          if (removed.has(hash) || removed.has(Number(source)))
            throw new Error(
              `Tooltip ${key} imports ${removedKind(hash, moves, liveAliases)} tooltip ${hash} (${language}, ${field})`,
            );
      }
    }
  return result;
}
