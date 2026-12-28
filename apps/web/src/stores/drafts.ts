import { create } from 'zustand';
import {
  stableStringify,
  type Association,
  type CompendiumLink,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import type { TranslationRevisions } from '../../../../packages/core/src/translationRevision';
import {
  draftStorage,
  retainedCompendiumReview,
  retainedRevisions,
  sameDraftContent,
  UnreadableDrafts,
  type Drafts,
  type DraftStorage,
} from '../services/draftStorage';
import { isCurrentKey, type DraftKey } from '../services/draftKeys';
import { fillCopies } from '../services/compendiumCopies';
import { errorMessage } from '../services/http';
import { beforeReload } from '../services/reload';
import { sameContent } from '../services/sameContent';
import { reconcileDrafts } from '../features/conflicts/rebase';

export interface AdoptionResult {
  adopted: number;
  left: number;
}
/** Whether a tooltip needs an answer before another tab's change to it may replace it here. */
type AskAbout = (key: string) => boolean;
type EditAssociations = (associated: readonly Association[]) => Association[];
/** One new text of a tooltip. */
export interface TextEdit {
  base: Tooltip;
  lang: Lang;
  text: string;
  author: string;
  associations?: EditAssociations;
}

interface DraftState {
  drafts: Drafts;
  hydrated: boolean;
  pending: number;
  error: string | null;
  /** A failed write of an account we already left. Shown, but never blocks the current account. */
  previousAccountError: string | null;
  /** Account whose drafts are loaded; null = signed out (the unowned bucket). */
  owner: string | null;
  /** Bumped on every account switch, so long operations can tell the drafts they started with. */
  generation: number;
  /** Unowned drafts waiting for an adopt / keep-separate decision (only while signed in). */
  unowned: number;
  /**
   * This tab and another one changed the same tooltips (`clashes`), and nothing replaces either
   * version until the user answers Reload or Keep mine. Everything else merges by itself.
   */
  external: boolean;
  /** The keys of those tooltips. */
  clashes: readonly string[];
  /** Whether trying the failed read or write again (`error`) can help. */
  canRetry: boolean;
  /**
   * The drafts as this tab last read or wrote them in storage: the common ancestor for a merge.
   * For a clash it is what the tooltip was before both tabs changed it.
   */
  stored: Drafts;
  /** Start of the latest successful storage read, for cross-tab conflict orphan checks. */
  readStartedAt: number;
  /** Successful reads, including reads whose wall-clock timestamps are equal. */
  readRevision: number;
  hydrate(): Promise<void>;
  /** Switches to the drafts of this account (null = signed out). Same account: no-op. */
  activate(userId: string | number | null): Promise<void>;
  /** Moves unowned drafts into the signed-in account. Never overwrites or drops a draft. */
  adopt(): Promise<AdoptionResult>;
  keepSeparate(): void;
  dismissPreviousAccountError(): void;
  edit(
    base: Tooltip,
    lang: Lang,
    text: string,
    author: string,
    associations?: EditAssociations,
  ): void;
  /** `edit` for many tooltips in one step: one change of the store, one write. */
  editMany(edits: readonly TextEdit[]): void;
  setTranslationRevision(
    base: Tooltip,
    lang: Exclude<Lang, 'en'>,
    revision: TranslationRevisions[Exclude<Lang, 'en'>],
    /** A global's stable ID; a tooltip's draft goes by its hash. */
    key?: string,
  ): void;
  updateDraft(base: Tooltip, update: (tooltip: Tooltip) => Tooltip): void;
  updateDrafts(updates: { base: Tooltip; update: (tooltip: Tooltip) => Tooltip }[]): void;
  stageCompendiumReview(base: Tooltip, snapshot: CompendiumLink): void;
  undoCompendiumReview(hash: number): void;
  discard(key: DraftKey): void;
  /** `discard` for many in one step. */
  discardMany(keys: readonly DraftKey[]): void;
  /**
   * The same three by draft key. The Current store keys a tooltip draft by its hash (`edit` =
   * `editAt` with `String(base.hash)`) and a global's by its stable ID; the batch draft store (services/scheduled/batchDrafts.ts) keys
   * `batch:<batchId>:<hash>`. The key must name `base.hash`; the storage schema checks it.
   */
  editAt(
    key: string,
    base: Tooltip,
    lang: Lang,
    text: string,
    author: string,
    associations?: EditAssociations,
  ): void;
  updateDraftsAt(
    updates: { key: string; base: Tooltip; update: (tooltip: Tooltip) => Tooltip }[],
  ): void;
  discardAt(key: string): void;
  /**
   * Answers the question about the `clashes` with Reload: merges both versions
   * (`merge(ancestor, mine, theirs)`, the clashes only), then stores the result.
   */
  reloadFromStorage(
    merge: (ancestor: Drafts, mine: Drafts, theirs: Drafts) => Drafts,
  ): Promise<void>;
  /** ...or with Keep mine: this tab's version of the `clashes` replaces the other tab's. */
  keepMine(): Promise<void>;
  /** Asks about a tooltip for which this says so, although only the other tab changed it. */
  askAbout(ask: AskAbout): () => void;
  /** Calls back after drafts are deliberately discarded (not when saved or reverted). */
  onDiscard(listener: (keys: readonly DraftKey[]) => void): () => void;
  /** Runs after a bound account write, before it is considered safely stored. */
  onStored(listener: (owner: string | null, drafts: Drafts) => void): () => void;
  /**
   * Whether `key` is a key of this store for tooltip `hash`: Current keys are the hash itself (or
   * the stable ID of a global),
   * batch keys `batch:<batchId>:<hash>`. Every keyed write checks it before changing anything, so
   * a misrouted key can never reach storage (where the bucket's schema would then refuse the
   * whole bucket on the next read).
   */
  ownsKey(key: string, hash: number): boolean;
  retry(): void;
  flush(): Promise<void>;
}

const separateKey = (owner: string) => `clarity-drafts-keep-separate:${owner}`;
function keptSeparate(owner: string): boolean {
  try {
    return sessionStorage.getItem(separateKey(owner)) === '1';
  } catch {
    return false;
  }
}
function rememberSeparate(owner: string) {
  try {
    sessionStorage.setItem(separateKey(owner), '1');
  } catch {
    // Without session storage the choice is asked again next load. Nothing is lost.
  }
}

/** Shown with Reload and Keep mine (features/navigation/useShellNotices.ts names the tooltips). */
export const clashError =
  'Another tab changed a tooltip that you also changed here. Your version is NOT safely stored until you choose Reload or Keep mine.';

const sameTooltip = 'another tab changed the same tooltip';
/** What to do when the stored copy cannot be read: trying again cannot help. */
const copyFirst = 'Copy the text you changed here to a safe place, then reload the page.';

/** `target` with these keys as `source` has them: absent there, absent here. */
function withKeys(target: Drafts, keys: readonly string[], source: Drafts): Drafts {
  if (!keys.length) return target;
  const out = { ...target };
  for (const key of keys) {
    if (source[key]) out[key] = source[key];
    else delete out[key];
  }
  return out;
}

const sameDraft = (a: Drafts[string] | undefined, b: Drafts[string] | undefined) =>
  a === b || (!!a && !!b && sameDraftContent(a, b));

/** All that is stored of a draft, with when it was changed. */
const sameStored: typeof sameDraft = sameContent;

/** The keys whose drafts differ. */
const changedKeys = (a: Drafts, b: Drafts, same: typeof sameDraft) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !same(a[key], b[key]));

/** What one account's bucket does not hold yet. */
interface Unsaved {
  /** `stored`, `drafts`, `error`, and `clashes` of this account (see DraftState). */
  ancestor: Drafts;
  drafts: Drafts;
  error: string | null;
  clashes: readonly string[];
  /** The other tab's version of the clashes: it stays in storage until the user answers. */
  theirs: Drafts;
}

/** The user's answer to a question: Reload (with `merge`), or Keep mine. */
interface Answer {
  clashes: readonly string[];
  /** The other tab's versions the question was about. */
  theirs: Drafts;
  merge?: (ancestor: Drafts, mine: Drafts, theirs: Drafts) => Drafts;
}

export interface DraftStoreOptions {
  /**
   * Refuse every edit while signed out (the batch draft store: batch destinations need an
   * account, so its signed-out bucket stays empty).
   */
  requireOwner?: boolean;
  /** The store's key rule (see `ownsKey`); default: the Current rule. */
  ownsKey?: (key: string, hash: number) => boolean;
}

/** Puts one new text into `drafts`; a text back at its saved value leaves no draft. */
function putText(
  drafts: Drafts,
  key: string,
  { base, lang, text, author, associations }: TextEdit,
  changedAt: string,
): void {
  const draft = drafts[key] ?? { base, next: base };
  const next: Tooltip = {
    ...draft.next,
    ...(associations && { associated: associations(draft.next.associated) }),
    text: {
      ...draft.next.text,
      [lang]: {
        text,
        updatedAt: changedAt,
        updatedBy: author,
        ...(lang !== 'en' && draft.next.text.en
          ? { sourceUpdatedAt: draft.next.text.en.updatedAt }
          : {}),
      },
    },
  };
  if (text === (draft.base.text[lang]?.text ?? '')) {
    if (draft.base.text[lang]) next.text[lang] = draft.base.text[lang];
    else delete next.text[lang];
  }
  const translationRevisions = retainedRevisions(draft.translationRevisions, draft.next, next);
  drafts[key] = {
    base: draft.base,
    next,
    changedAt,
    ...(translationRevisions && { translationRevisions }),
    ...retainedCompendiumReview(draft, draft.base, next),
  };
  // Returning text to its base value should not create a metadata-only draft.
  // A changed edited string already proves inequality. Compare all fields
  // only on a return to the saved text, rather than serializing every
  // language and metadata field on each ordinary native keystroke.
  if (
    !translationRevisions &&
    text === (draft.base.text[lang]?.text ?? '') &&
    JSON.stringify(next) === JSON.stringify(draft.base)
  )
    delete drafts[key];
}

export function stagedCompendiumReview(draft: Drafts[string] | undefined): boolean {
  return !!draft && !!retainedCompendiumReview(draft, draft.base, draft.next);
}

export function createDraftStore(storage: DraftStorage, options: DraftStoreOptions = {}) {
  const ownsKey = options.ownsKey ?? isCurrentKey;
  const checkKey = (key: string, hash: number) => {
    if (!ownsKey(key, hash)) throw new Error(`Draft key ${key} does not belong to tooltip ${hash}`);
  };
  let queue = Promise.resolve();
  let hydration: Promise<void> | undefined;
  let owner: string | null = null;
  let generation = 0;
  const bucket = (id: string | null) =>
    id === null ? storage : (storage.forUser?.(id) ?? storage);
  let target = bucket(null);
  let unwatch: (() => void) | undefined;
  /** Resolves when everything queued so far, including writes queued meanwhile, has finished. */
  const settled = async () => {
    for (let last = queue; ; last = queue) {
      await last;
      if (last === queue) return;
    }
  };
  const discardListeners = new Set<(keys: readonly DraftKey[]) => void>();
  const storedListeners = new Set<(owner: string | null, drafts: Drafts) => void>();
  // Keep failed snapshots in this tab until their account can retry them. A switch must
  // not turn a failed write into a successful read of an older disk snapshot.
  const unsaved = new Map<string | null, Unsaved>();
  let askAbout: AskAbout = () => false;
  /** The last `previousAccountError` about edits that are not stored. */
  let reported: string | null = null;
  beforeReload(settled);
  return create<DraftState>((set, get) => {
    /** The account a read or write is for: a later switch must never redirect it. */
    const here = () => ({ owner, bucket: target, generation });
    type Account = ReturnType<typeof here>;
    const left = (account: Account) => account.generation !== generation;

    /**
     * Reads what is stored now and merges it in, also after a switch to another account: the
     * bucket counts these drafts as seen from here on, so the next write would replace them. A
     * tooltip only one tab changed is settled here. One both changed keeps this tab's version and
     * is asked about, unless `answer` settles it. An answer ends with a switch to another
     * account: the question returns with the first one.
     */
    async function read(account: Account, answer?: Answer) {
      const readStartedAt = Date.now();
      const theirs = await account.bucket.read();
      if (left(account) && !unsaved.has(account.owner)) return;
      try {
        bringIn(account, theirs, readStartedAt, left(account) ? undefined : answer);
      } catch (error) {
        // Reload could not merge the clashes. The rest is brought in all the same, and they stay.
        if (answer) bringIn(account, theirs, readStartedAt);
        throw error;
      }
    }
    function bringIn(account: Account, theirs: Drafts, readStartedAt: number, answer?: Answer) {
      const record = unsaved.get(account.owner);
      const merge = answer?.merge;
      // A second click answers nothing once its question is settled. Keep mine replaces the
      // versions the question was about, and a newer one is asked about again.
      const answered = (answer?.clashes ?? []).filter(
        (key) =>
          record?.clashes.includes(key) && (merge || sameDraft(theirs[key], answer!.theirs[key])),
      );
      const mine = (record ?? get()).drafts;
      const seen = record?.ancestor ?? get().stored;
      const ancestor = merge ? seen : withKeys(seen, answered, theirs);
      const changed = changedKeys(ancestor, theirs, sameStored);
      const clashes = changed.filter(
        (key) =>
          !answered.includes(key) &&
          !sameDraft(mine[key], theirs[key]) &&
          !sameDraft(ancestor[key], theirs[key]) &&
          (!sameDraft(ancestor[key], mine[key]) || (!left(account) && askAbout(key))),
      );
      const settled = changed.filter((key) => !clashes.includes(key));
      const pick = (drafts: Drafts) => withKeys({}, settled, drafts);
      const drafts = withKeys(
        mine,
        settled,
        (merge ?? reconcileDrafts)(pick(ancestor), pick(mine), pick(theirs)),
      );
      const stored = withKeys(theirs, clashes, ancestor);
      const failed = record && !record.clashes.length ? record.error : null;
      const error = clashes.length ? clashError : failed;
      if (record || clashes.length)
        unsaved.set(account.owner, {
          ancestor: stored,
          drafts,
          error,
          clashes,
          theirs: withKeys({}, clashes, theirs),
        });
      if (left(account)) return;
      set({
        drafts,
        hydrated: true,
        error,
        external: clashes.length > 0,
        clashes,
        stored,
        readStartedAt,
        readRevision: get().readRevision + 1,
      });
    }
    const reportLeft = (account: Account, reason: string) => {
      reported = `The last edit of your previous account${account.owner ? ` (${account.owner})` : ''} was NOT stored: ${reason}. Keep this tab open, sign back in to that account, and check your drafts.`;
      set({ previousAccountError: reported });
    };
    /** Stores `snapshot`, after merging in what another tab stored first. */
    async function write(account: Account, snapshot: Drafts, queued: Unsaved) {
      for (;;) {
        const record = unsaved.get(account.owner);
        if (!record) return;
        const { clashes, theirs } = record;
        // A merge since then replaced the record: the snapshot lacks what the other tab stored.
        const drafts = record === queued ? snapshot : record.drafts;
        // Everything but the clashes is stored, and those wait for the user's answer.
        if (
          clashes.length &&
          changedKeys(drafts, record.ancestor, sameDraft).every((key) => clashes.includes(key))
        ) {
          if (left(account)) reportLeft(account, sameTooltip);
          return;
        }
        const seen = withKeys(record.ancestor, clashes, theirs);
        try {
          await account.bucket.write(withKeys(drafts, clashes, theirs));
          // Edits made meanwhile, and a merge, start from this write, even after an account switch.
          record.ancestor = withKeys(drafts, clashes, record.ancestor);
          if (!clashes.length)
            for (const listener of storedListeners) listener(account.owner, drafts);
          record.error = clashes.length ? clashError : null;
          if (record.drafts === drafts && !clashes.length) unsaved.delete(account.owner);
          // The browser warns while this is set: every edit it was about is stored now.
          if (!unsaved.size && reported && get().previousAccountError === reported)
            set({ previousAccountError: null });
          if (!left(account)) set({ error: record.error, stored: record.ancestor });
          else if (clashes.length) reportLeft(account, sameTooltip);
          return;
        } catch (error) {
          let reason = errorMessage(error).replace(/\.+$/, '');
          let canRetry = true;
          try {
            await read(account);
            // The write failed because another tab wrote first: it can succeed now.
            const now = unsaved.get(account.owner)!;
            const stored = withKeys(now.ancestor, now.clashes, now.theirs);
            if (changedKeys(stored, seen, sameStored).length) continue;
          } catch (unread) {
            if (unread instanceof UnreadableDrafts) {
              reason = errorMessage(unread).replace(/\.+$/, '');
              canRetry = false;
            }
          }
          const next = canRetry ? 'Keep this tab open and retry.' : copyFirst;
          unsaved.get(account.owner)!.error = `Drafts are NOT safely stored: ${reason}. ${next}`;
          if (left(account)) reportLeft(account, reason);
          else set({ error: unsaved.get(account.owner)!.error, canRetry });
          return;
        }
      }
    }
    /** Stores the unsaved drafts of an account, in order with its other reads and writes. */
    function queueWrite(account: Account) {
      const record = unsaved.get(account.owner);
      if (!record) return;
      const { drafts } = record;
      set((state) => ({ pending: state.pending + 1 }));
      queue = queue
        .then(() => write(account, drafts, record))
        .finally(() => set((state) => ({ pending: state.pending - 1 })));
    }
    function persist(drafts: Drafts) {
      let record = unsaved.get(owner) ?? {
        ancestor: get().stored,
        drafts,
        error: null,
        clashes: [],
        theirs: {},
      };
      record.drafts = drafts;
      // Both tabs agree by now, such as when each discarded the draft: nothing is left to ask.
      const { theirs } = record;
      const agreed = record.clashes.filter((key) => sameDraft(drafts[key], theirs[key]));
      if (agreed.length) {
        const clashes = record.clashes.filter((key) => !agreed.includes(key));
        // A new record, so that a write queued earlier stores these drafts and not its own.
        record = {
          ...record,
          ancestor: withKeys(record.ancestor, agreed, theirs),
          error: clashes.length ? clashError : null,
          clashes,
        };
        set({
          stored: record.ancestor,
          error: record.error,
          external: clashes.length > 0,
          clashes,
        });
      }
      unsaved.set(owner, record);
      queueWrite(here());
    }
    function remove(keys: readonly DraftKey[]) {
      if (!get().hydrated) throw new Error('Drafts must finish recovery before discarding');
      if (options.requireOwner && owner === null)
        throw new Error('Sign in to discard these drafts');
      const drafts: Drafts = { ...get().drafts };
      for (const key of keys) delete drafts[key];
      set({ drafts });
      persist(drafts);
    }
    /** Another tab wrote: brings its drafts in. */
    function watch(account: Account) {
      let looking = false;
      return account.bucket.subscribe?.(() => {
        if (left(account) || looking) return;
        looking = true;
        queue = queue.then(async () => {
          looking = false;
          if (left(account)) return;
          try {
            await read(account);
          } catch {
            // Nothing here is lost: this tab's next write finds the change again, and reports it.
            return;
          }
          queueWrite(account);
        });
      });
    }
    /** Answers the open question. A clash that arrives after the click is asked about too. */
    function answer(failure: string, merge?: Answer['merge']) {
      const account = here();
      const given = { clashes: get().clashes, theirs: unsaved.get(owner)?.theirs ?? {}, merge };
      set((state) => ({ pending: state.pending + 1 }));
      queue = queue
        .then(async () => {
          if (left(account)) return;
          try {
            await read(account, given);
            queueWrite(account);
          } catch (error) {
            const next =
              error instanceof UnreadableDrafts
                ? copyFirst
                : 'Keep this tab open and choose again.';
            if (!left(account))
              set({ error: `${failure}: ${errorMessage(error).replace(/\.+$/, '')}. ${next}` });
          }
        })
        .finally(() => set((state) => ({ pending: state.pending - 1 })));
      return settled();
    }
    return {
      drafts: {},
      hydrated: false,
      pending: 0,
      error: null,
      previousAccountError: null,
      owner: null,
      generation: 0,
      unowned: 0,
      external: false,
      clashes: [],
      canRetry: true,
      stored: {},
      readStartedAt: 0,
      readRevision: 0,
      hydrate() {
        if (hydration) return hydration;
        const mine = generation;
        const account = here();
        // Reading waits for earlier writes, so re-entering an account never sees stale drafts,
        // and later writes wait for it: a read tells the bucket that this tab has seen it all.
        queue = hydration = queue
          .then(() => read(account))
          .then(
            async () => {
              if (mine !== generation) return;
              queueWrite(account);
              unwatch?.();
              unwatch = watch(account);
              if (owner === null || !storage.forUser || keptSeparate(owner)) return;
              try {
                const unowned = Object.keys(await storage.read()).length;
                if (mine === generation) set({ unowned });
              } catch {
                // An unreadable unowned bucket is left untouched, never reset.
              }
            },
            (error: unknown) => {
              if (mine !== generation) return;
              hydration = undefined;
              const canRetry = !(error instanceof UnreadableDrafts);
              set({
                error: `Cannot recover local drafts: ${errorMessage(error).replace(/\.+$/, '')}. Editing is disabled; browsing is read-only.${canRetry ? '' : ' Close the other tabs of this site, then reload the page.'}`,
                canRetry,
              });
            },
          );
        return hydration;
      },
      activate(userId) {
        const next = userId === null ? null : String(userId);
        if (next === owner) return get().hydrate();
        const { error, external } = get();
        if (error && unsaved.has(owner))
          reportLeft(here(), external ? sameTooltip : error.replace(/\.+$/, ''));
        owner = next;
        generation++;
        target = bucket(next);
        hydration = undefined;
        unwatch?.();
        unwatch = undefined;
        set({
          drafts: {},
          hydrated: false,
          error: null,
          owner: next,
          generation,
          unowned: 0,
          external: false,
          clashes: [],
          canRetry: true,
          stored: {},
          readStartedAt: 0,
        });
        return get().hydrate();
      },
      async adopt() {
        const mine = generation;
        const account = owner;
        if (!get().hydrated || account === null || !storage.forUser)
          throw new Error('Sign in and finish draft recovery before adopting drafts');
        // Identical drafts are dropped from the unowned copy, so the account copy must be on disk.
        if (get().error) throw new Error('Fix draft storage (see the alert above) before adopting');
        await queue;
        const stale = { adopted: 0, left: get().unowned };
        if (mine !== generation) return stale;
        // A write queued before the click may have failed meanwhile.
        if (get().error) throw new Error('Fix draft storage (see the alert above) before adopting');
        const unowned = await storage.read();
        if (mine !== generation || get().error) return stale;
        // As the account's own drafts are (draftCopies.ts), so that equal ones compare equal.
        for (const { base, next } of Object.values(unowned)) fillCopies([base, next]);
        const current = get().drafts;
        const moved: Drafts = {};
        const left: Drafts = {};
        const adopted: string[] = [];
        for (const [hash, draft] of Object.entries(unowned)) {
          const existing = current[hash];
          if (!existing) {
            moved[hash] = draft;
            adopted.push(hash);
          } else if (sameDraftContent(existing, draft)) adopted.push(hash);
          else left[hash] = draft; // The account already has its own draft: keep both.
        }
        const merged = Object.keys(moved).length ? { ...current, ...moved } : current;
        if (merged !== current) {
          set({ drafts: merged });
        }
        // Confirm even identical content through CAS: another tab may have changed the account.
        persist(merged);
        let result = stale;
        // Include edits queued during the read, and serialize cleanup with later edits/switches.
        // The adopted drafts must be unchanged and durably stored before deleting their source.
        queue = queue.then(async () => {
          const { drafts, error: failed } = get();
          if (mine !== generation || failed) return;
          if (adopted.some((key) => drafts[key] !== merged[key])) return;
          try {
            await storage.write(left);
          } catch (error) {
            if (mine !== generation) return;
            set({
              error: `Drafts were copied into your account, but the signed-out copy could not be cleared: ${errorMessage(error)}.`,
            });
            return;
          }
          if (mine !== generation || get().error) return;
          rememberSeparate(account);
          set({ unowned: 0 });
          result = { adopted: adopted.length, left: Object.keys(left).length };
        });
        await queue;
        return result;
      },
      dismissPreviousAccountError() {
        set({ previousAccountError: null });
      },
      keepSeparate() {
        if (owner === null) return;
        rememberSeparate(owner);
        set({ unowned: 0 });
      },
      edit(base, lang, text, author, associations) {
        get().editAt(String(base.hash), base, lang, text, author, associations);
      },
      setTranslationRevision(base, lang, revision, key = String(base.hash)) {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before editing');
        checkKey(key, base.hash);
        const draft = get().drafts[key] ?? { base, next: base };
        const translationRevisions = { ...draft.translationRevisions };
        if (revision) translationRevisions[lang] = revision;
        else delete translationRevisions[lang];
        const drafts = { ...get().drafts };
        if (Object.keys(translationRevisions).length)
          drafts[key] = { ...draft, translationRevisions, changedAt: new Date().toISOString() };
        else if (stableStringify(draft.base) === stableStringify(draft.next)) delete drafts[key];
        else drafts[key] = { ...draft, translationRevisions: undefined };
        set({ drafts });
        persist(drafts);
      },
      editAt(key, base, lang, text, author, associations) {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before editing');
        if (options.requireOwner && owner === null) throw new Error('Sign in to edit these drafts');
        checkKey(key, base.hash);
        const drafts: Drafts = { ...get().drafts };
        putText(drafts, key, { base, lang, text, author, associations }, new Date().toISOString());
        set({ drafts });
        persist(drafts);
      },
      editMany(edits) {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before editing');
        if (options.requireOwner && owner === null) throw new Error('Sign in to edit these drafts');
        if (!edits.length) return;
        for (const { base } of edits) checkKey(String(base.hash), base.hash);
        const drafts: Drafts = { ...get().drafts };
        const changedAt = new Date().toISOString();
        for (const one of edits) putText(drafts, String(one.base.hash), one, changedAt);
        set({ drafts });
        persist(drafts);
      },
      updateDraft(base, update) {
        get().updateDrafts([{ base, update }]);
      },
      updateDrafts(updates) {
        get().updateDraftsAt(
          updates.map((update) => ({ ...update, key: String(update.base.hash) })),
        );
      },
      updateDraftsAt(updates) {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before editing');
        if (options.requireOwner && owner === null) throw new Error('Sign in to edit these drafts');
        for (const { key, base } of updates) checkKey(key, base.hash);
        const drafts: Drafts = { ...get().drafts };
        const changedAt = new Date().toISOString();
        for (const { key, base, update } of updates) {
          const draft = drafts[key] ?? { base, next: base };
          const next = update(structuredClone(draft.next));
          if (next.hash !== base.hash)
            throw new Error('A draft update cannot change the tooltip hash');
          const translationRevisions = retainedRevisions(
            draft.translationRevisions,
            draft.next,
            next,
          );
          drafts[key] = {
            base: draft.base,
            next,
            changedAt,
            ...(translationRevisions && { translationRevisions }),
            ...retainedCompendiumReview(draft, draft.base, next),
          };
          if (!translationRevisions && JSON.stringify(next) === JSON.stringify(draft.base))
            delete drafts[key];
        }
        set({ drafts });
        persist(drafts);
      },
      stageCompendiumReview(base, snapshot) {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before editing');
        if (options.requireOwner && owner === null) throw new Error('Sign in to edit these drafts');
        const key = String(base.hash);
        checkKey(key, base.hash);
        if (!base.compendium || get().drafts[key]) return;
        if (stableStringify(base.compendium) === stableStringify(snapshot)) return;
        const drafts: Drafts = {
          ...get().drafts,
          [key]: {
            base,
            next: { ...base, compendium: snapshot },
            changedAt: snapshot.snapshotAt,
            compendiumReviewAt: snapshot.snapshotAt,
          },
        };
        set({ drafts });
        persist(drafts);
      },
      undoCompendiumReview(hash) {
        const draft = get().drafts[hash];
        if (!stagedCompendiumReview(draft)) return;
        get().updateDraft(draft.base, (next) => {
          if (draft.base.compendium) next.compendium = draft.base.compendium;
          else delete next.compendium;
          return next;
        });
      },
      discard(key) {
        get().discardMany([key]);
      },
      discardMany(keys) {
        remove(keys);
        for (const listener of discardListeners) listener(keys);
      },
      discardAt(key) {
        remove([key]);
      },
      reloadFromStorage(merge) {
        return answer('Cannot reload the drafts another tab stored', merge);
      },
      keepMine() {
        return answer('Cannot replace the drafts another tab stored');
      },
      askAbout(ask) {
        askAbout = ask;
        return () => {
          if (askAbout === ask) askAbout = () => false;
        };
      },
      onDiscard(listener) {
        discardListeners.add(listener);
        return () => void discardListeners.delete(listener);
      },
      onStored(listener) {
        storedListeners.add(listener);
        return () => void storedListeners.delete(listener);
      },
      ownsKey,
      retry() {
        if (!get().hydrated) throw new Error('Drafts must finish recovery before retrying storage');
        persist(get().drafts);
      },
      flush: settled,
    };
  });
}

export const useDraftStore = createDraftStore(draftStorage);

// Batch drafts (scheduled changes, spec R6) live in their own store and IndexedDB buckets and
// follow this store's account. With the build switch OFF (production default) this never runs:
// the batch module is not loaded, so nothing reads or writes its buckets (I6).
// The test is inline (not scheduledEnabled()) so Rollup sees a constant and drops the chunk.
if (import.meta.env.VITE_SCHEDULED_ENABLED === '1')
  void import('../services/scheduled/batchDrafts').then(({ linkBatchDrafts, useBatchDraftStore }) =>
    linkBatchDrafts(useDraftStore, useBatchDraftStore),
  );
