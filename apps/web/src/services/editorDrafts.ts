import { tooltipSchema, type CompendiumData } from '@clarity/core';
import { z } from 'zod';

/**
 * Agent-written drafts ("Load draft"): first drafts for empty tooltips, and updates for tooltips
 * that already have text. They live on the `editor-drafts` branch of Live-Clarity-Database (no
 * workflow runs there): `index.json` lists the hashes that have a draft, and `drafts/<hash>.json`
 * holds one draft. The editor reads the index once per session, after the workspace is ready, and
 * a draft only when its tooltip stays open. Nothing here writes; a loaded draft is a local edit.
 * The format is documented in apps/web/README.md ("Draft loader").
 */
const source =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-drafts';
const blobShaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const hashSchema = z.number().int().nonnegative().max(0xffffffff);

export const editorDraftIndexSchema = z.object({
  schemaVersion: z.literal(1),
  /** Empty tooltips with a first draft. */
  hashes: z.array(hashSchema).max(20000),
  /** Tooltips with text that have a draft update (tabs from before updates ignore the field). */
  updates: z
    .array(
      z.object({
        hash: hashSchema,
        /** Git blob SHA-1 of the draft's `basedOn`, so the worklists need no draft file. */
        basedOnSha: blobShaSchema,
        /** The draft's own `createdAt`: which draft a rejection was about. */
        createdAt: z.string().datetime({ offset: true }),
      }),
    )
    .max(20000)
    .optional(),
});
const editorDraftFields = z.object({
  schemaVersion: z.literal(1),
  hash: hashSchema,
  /** The draft's English Clarity markup. */
  english: z.string().min(1).max(20000),
  /** Ordered associations to add when the draft is loaded. Historic hashes read as Related. */
  references: tooltipSchema.shape.associated.optional(),
  /** The Compendium-data commit the source text was read from (provenance). */
  sourceCommit: z.string().regex(/^[0-9a-f]{7,40}$/),
  source: z.object({
    tab: z.string().min(1),
    gid: z.string().regex(/^-?\d+$/),
    /** A1 range(s) in the sheet: `C12`, `C12:E14`, or several joined by `, `. */
    range: z
      .string()
      .regex(/^[A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?(?:, [A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)*$/),
    /** The source's text when the draft was written: its fingerprint (see rangeText). */
    text: z.string(),
  }),
  /** Version of the owner's style guide the draft was written with. */
  styleGuide: z.string().min(1).max(64),
  createdAt: z.string().datetime({ offset: true }),
  model: z.string().min(1).max(64),
  /** A draft update only: the saved English it was written for, exactly. */
  basedOn: z.string().min(1).max(20000).optional(),
  /** A draft update only: what was mismatched and why the text changed. */
  mismatchNote: z.string().trim().min(1).max(1000).optional(),
  /** A draft update only: git blob SHA-1 of the style guide (the proposal archive needs it). */
  styleGuideSha: blobShaSchema.optional(),
});
export type EditorDraft = z.infer<typeof editorDraftFields>;
/** A draft for a tooltip that has text: it loads as changes to keep or reject. */
export type EditorDraftUpdate = EditorDraft &
  Required<Pick<EditorDraft, 'basedOn' | 'mismatchNote' | 'styleGuideSha'>>;
export const isDraftUpdate = (draft: EditorDraft): draft is EditorDraftUpdate =>
  draft.basedOn !== undefined;
/** The three update fields come together, and an update changes the text. */
export const editorDraftSchema = editorDraftFields.refine(
  ({ basedOn, mismatchNote, styleGuideSha, english }) =>
    basedOn === undefined
      ? mismatchNote === undefined && styleGuideSha === undefined
      : mismatchNote !== undefined && styleGuideSha !== undefined && english !== basedOn,
);

type Fetcher = (path: string) => Promise<Response>;
const network: Fetcher = (path) =>
  fetch(`${source}/${path}`, { credentials: 'omit', cache: 'no-cache' });
let fetcher: Fetcher = network;
let index: Promise<ReadonlySet<number>> | undefined;
let known: ReadonlySet<number> | undefined;
export type DraftUpdates = ReadonlyMap<number, { basedOnSha: string; createdAt: string }>;
let updates: DraftUpdates = new Map();
const drafts = new Map<number, Promise<EditorDraft | null>>();
const arrived = new Map<number, EditorDraft>();

/** Tests and browser fixtures supply their own files; `undefined` restores the network. */
export function setEditorDraftFetch(next: Fetcher | undefined) {
  fetcher = next ?? network;
  index = undefined;
  known = undefined;
  updates = new Map();
  drafts.clear();
  arrived.clear();
}

/**
 * Empty tooltips with a first draft. One request per session; a failure (offline, no branch) is an
 * empty set.
 */
export function editorDraftIndex(): Promise<ReadonlySet<number>> {
  index ??= (async () => {
    try {
      const response = await fetcher('index.json');
      const found = response.ok
        ? editorDraftIndexSchema.parse(await response.json())
        : { hashes: [], updates: undefined };
      updates = new Map(found.updates?.map(({ hash, ...update }) => [hash, update]));
      known = new Set(found.hashes);
    } catch {
      known = new Set<number>();
    }
    return known;
  })();
  return index;
}

/** The index if it has already arrived (no request). */
export function knownDraftIndex() {
  return known;
}

/** One tooltip's draft if it has already arrived and is the one the index lists (no request). */
export function knownDraft(hash: number): EditorDraft | undefined {
  const draft = arrived.get(hash);
  if (!draft) return undefined;
  const listed = isDraftUpdate(draft)
    ? updates.get(hash)?.createdAt === draft.createdAt
    : known?.has(hash);
  return listed ? draft : undefined;
}

/** Tooltips with text that have a draft update; empty until the index has arrived. */
export function knownDraftUpdates() {
  return updates;
}

/** One tooltip's draft, or null (none, failed, or not for this hash). Cached per session. */
export function editorDraft(hash: number): Promise<EditorDraft | null> {
  let found = drafts.get(hash);
  if (!found) {
    found = (async () => {
      try {
        const response = await fetcher(`drafts/${hash}.json`);
        if (!response.ok) return null;
        const draft = editorDraftSchema.parse(await response.json());
        return draft.hash === hash ? draft : null;
      } catch {
        return null;
      }
    })();
    drafts.set(hash, found);
    // A failure is not remembered: the next open of the tooltip asks again.
    void found.then((draft) => {
      if (drafts.get(hash) !== found) return;
      if (draft) arrived.set(hash, draft);
      else drafts.delete(hash);
    });
  }
  return found;
}

/** `C12` -> { row: 12, col: 2 } (rows 1-based, columns 0-based, as in the Compendium grid). */
function cellAddress(a1: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(a1);
  if (!match) return undefined;
  let col = 0;
  for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
  return { row: Number(match[2]), col: col - 1 };
}

/**
 * The text of a range in the current Compendium: the non-blank cells inside it in reading order
 * (row by row, left to right; a merged cell once, at its top-left), their plain text joined by
 * newlines. Undefined when the tab or every cell of the range is gone.
 */
export function rangeText(data: CompendiumData, gid: string, range: string): string | undefined {
  const sheet = data.tabs.find((tab) => tab.gid === gid);
  if (!sheet?.grid) return undefined;
  const parts: string[] = [];
  for (const region of range.split(', ')) {
    const [from, to = from] = region.split(':').map(cellAddress);
    if (!from || !to) return undefined;
    parts.push(
      ...sheet.grid
        .filter(
          (cell) =>
            cell.row >= from.row &&
            cell.row <= to.row &&
            cell.col >= from.col &&
            cell.col <= to.col &&
            cell.cell.plain.trim(),
        )
        .sort((a, b) => a.row - b.row || a.col - b.col)
        .map((cell) => cell.cell.plain),
    );
  }
  return parts.length ? parts.join('\n') : undefined;
}

const normalised = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Whether the draft's Compendium source reads differently now; undefined while unknown. */
export function sourceChanged(draft: EditorDraft, data: CompendiumData | null) {
  if (!data) return undefined;
  const now = rangeText(data, draft.source.gid, draft.source.range);
  return now === undefined || normalised(now) !== normalised(draft.source.text);
}

/** Written from the in-game description (no Compendium row): its gid and range point nowhere. */
export const manifestSourced = (draft: EditorDraft) => draft.source.tab === 'Manifest';

/** sourceChanged for a manifest-sourced draft; undefined while the description is unavailable. */
export function manifestSourceChanged(draft: EditorDraft, description: string) {
  if (!description) return undefined;
  return normalised(description) !== normalised(draft.source.text);
}
