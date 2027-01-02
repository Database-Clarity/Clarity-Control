import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { parseMarkup, type Lang, type MarkupGlobals } from '@clarity/core';
import { Popover } from '../../ui/Popover';
import { When } from '../../ui/When';
import { TooltipPreview } from '../preview';
import { compareRenders } from '../preview/compare';
import { CompareLines } from '../preview/CompareLines';
import { SourceRef } from '../compendium/SourceRef';
import { sourceHref } from '../compendium/sourceLocation';
import { useCompendiumStore } from '../compendium/store';
import {
  loadSandboxPerkText,
  manifestDescription,
  manifestText,
  useSandboxPerkText,
} from '../manifest/manifestText';
import { itemFor } from '../navigation/catalog';
import { useSteppingActivity } from '../navigation/steppingActivity';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import {
  editorDraft,
  editorDraftIndex,
  isDraftUpdate,
  knownDraft,
  knownDraftIndex,
  knownDraftUpdates,
  manifestSourceChanged,
  manifestSourced,
  sourceChanged,
  type EditorDraft,
} from '../../services/editorDrafts';
import { hasAiAccess } from '../ai/AiDraft';
import { blobSha } from '../ai/styleGuide';
import { originNote } from '../review/drafts/model';
import { useAiHunks } from '../ai/hunkStore';
import pageStyles from './TooltipPage.module.scss';
import styles from './DraftLoader.module.scss';
import { translationView } from '../terms/insert';
import { englishStructure, replaceDraftBody } from '../editor/numbers/englishStructure';
import { languageLabel } from '../../languageLabels';
import { useShowEditor } from './VariantWorkspace';
import type { EditorView } from '@codemirror/view';

const similar: Partial<Record<Lang, Lang>> = {
  es: 'es-mx',
  'es-mx': 'es',
  'zh-chs': 'zh-cht',
  'zh-cht': 'zh-chs',
};

export function similarLanguage(lang: Lang): Lang | undefined {
  return similar[lang];
}

export function TranslationDraftActions({
  hash,
  lang,
  english,
  translation,
  similarText,
}: {
  hash: number;
  lang: Lang;
  english?: string;
  translation: string;
  similarText?: string;
}) {
  const showEditor = useShowEditor();
  const structure = useMemo(() => (english ? englishStructure(english) : ''), [english]);
  const from = similarLanguage(lang);
  const importLabel = from && similarText?.trim() ? `Import from ${languageLabel(from)}` : null;
  const empty = !translation.trim();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const pendingRequest = useRef<object | null>(null);
  useLayoutEffect(
    () => () => {
      pendingRequest.current = null;
    },
    [],
  );

  const focusDraft = (view: EditorView) => {
    showEditor();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (translationView(hash) === view && !view.state.readOnly) view.focus();
      }),
    );
  };

  const load = async (close?: (restoreFocus?: boolean) => void) => {
    const view = translationView(hash);
    if (!view || view.state.readOnly || !similarText || pendingRequest.current) return;
    const expected = view.state.doc;
    if (view.state.sliceDoc() !== translation.replace(/\r\n?/g, '\n')) return;
    const request = {};
    pendingRequest.current = request;
    setPending(true);
    setMessage('');
    try {
      const text =
        lang === 'zh-chs' || lang === 'zh-cht'
          ? await (await import('./chineseDraft')).convertChineseDraft(similarText, lang)
          : similarText;
      if (pendingRequest.current !== request) return;
      if (translationView(hash) !== view || view.state.doc !== expected || view.state.readOnly) {
        setMessage('The editor changed. Try importing again.');
        return;
      }
      if (replaceDraftBody(view, text, expected)) {
        close?.(false);
        focusDraft(view);
      } else setMessage('The editor already contains this text.');
    } catch {
      if (pendingRequest.current === request) setMessage('Could not import the text. Try again.');
    } finally {
      if (pendingRequest.current === request) {
        pendingRequest.current = null;
        setPending(false);
      }
    }
  };

  if ((!empty || !structure) && !importLabel) return null;
  return (
    <div className={styles.translationActions}>
      {empty && structure && (
        <button
          type="button"
          className={pageStyles.ghost}
          disabled={pending}
          aria-keyshortcuts="Control+K S"
          onClick={() => {
            const view = translationView(hash);
            if (view && !view.state.sliceDoc().trim() && replaceDraftBody(view, structure))
              focusDraft(view);
          }}
        >
          Start from English structure
        </button>
      )}
      {importLabel &&
        (empty ? (
          <button
            type="button"
            className={pageStyles.ghost}
            disabled={pending}
            onClick={() => void load()}
          >
            {importLabel}
          </button>
        ) : (
          <Popover
            label={importLabel}
            trigger={importLabel}
            className={pageStyles.ghost}
            width={300}
            onOpenChange={(open) => {
              if (open) return;
              pendingRequest.current = null;
              setPending(false);
              setMessage('');
            }}
          >
            {(close) => (
              <>
                <p className={styles.note}>
                  Replace the editor text with an unsaved draft. Undo restores your previous text.
                </p>
                <button
                  type="button"
                  className={styles.load}
                  disabled={pending}
                  onClick={() => void load(close)}
                >
                  Replace editor text
                </button>
              </>
            )}
          </Popover>
        ))}
      {(pending || message) && <span role="status">{pending ? 'Importing…' : message}</span>}
    </div>
  );
}

/** After the workspace is ready, the session's one index request waits this long. */
const indexDelay = 1500;
/** A tooltip must stay open this long before its draft is requested (stepping past asks nothing). */
const draftDelay = 250;

/**
 * What the header shows for this tooltip's agent-written draft while `enabled` (an English tooltip
 * an editor or maintainer can edit): "Load draft…" when the session's index lists it, a hidden slot
 * of the same size when the index was not known yet as the tooltip opened (so its answer moves
 * nothing), else nothing. The slot is decided before the header paints, never after.
 */
export type DraftOffer =
  { slot: 'none' } | { slot: 'reserve' } | { slot: 'draft'; draft: EditorDraft | null | undefined };

/**
 * Asks for the session's index once, then, only while `settled` (not stepping), for the draft of a
 * tooltip that stays open; one that arrived before shows at once. `draft` is undefined until it
 * arrives and null when it failed. An update for another text than `saved` holds a hidden slot.
 */
export function useEditorDraft(
  hash: number,
  enabled: boolean,
  settled = true,
  saved = '',
  /** Holds the button's room also while an empty tooltip has typed text (not `enabled`). */
  place = enabled,
): DraftOffer {
  const written = /\S/.test(saved);
  const [found, setFound] = useState<{ hash: number; draft: EditorDraft | null }>();
  // Whether the index was in memory when this tooltip opened (a render-time reset per tooltip).
  const [opened, setOpened] = useState({ hash, knew: knownDraftIndex() !== undefined });
  let knew = opened.knew;
  if (opened.hash !== hash) {
    knew = knownDraftIndex() !== undefined;
    setOpened({ hash, knew });
  }
  const arrived = knownDraft(hash);
  const fetching = enabled && settled && !arrived;
  useEffect(() => {
    if (!fetching) return;
    let live = true;
    const listed = () => (written ? knownDraftUpdates() : knownDraftIndex())?.has(hash);
    const index = knownDraftIndex();
    if (index && !listed()) return;
    const timer = setTimeout(
      () =>
        void editorDraftIndex()
          .then(() => (live && listed() ? editorDraft(hash) : null))
          .then((draft) => {
            if (live) setFound({ hash, draft });
          }),
      index ? draftDelay : indexDelay,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hash, fetching, written]);
  const draft = arrived ?? (found?.hash === hash ? found.draft : undefined);
  const loaded = useDraftStore(
    (state) => !!draft && state.drafts[hash]?.next.text.en?.text === draft.english,
  );
  // An update the index lists is offered at once, like a first draft, so the button does not go and
  // come back on a step. Its digest says within a moment when it is for another text.
  const basedOnSha = enabled && written ? knownDraftUpdates().get(hash)?.basedOnSha : undefined;
  const [outdated, setOutdated] = useState<{ saved: string; basedOnSha: string }>();
  useEffect(() => {
    if (!basedOnSha) return;
    let live = true;
    void blobSha(new TextEncoder().encode(saved)).then((sha) => {
      if (live && sha !== basedOnSha) setOutdated({ saved, basedOnSha });
    });
    return () => {
      live = false;
    };
  }, [saved, basedOnSha]);
  // The room the tooltip opened with stays when its text comes.
  if (!enabled)
    return place && (!knew || knownDraftIndex()?.has(hash))
      ? { slot: 'reserve' }
      : { slot: 'none' };
  if (loaded) return { slot: 'reserve' };
  if (written) {
    if (draft && draft.basedOn === saved) return { slot: 'draft', draft };
    if (basedOnSha)
      return draft !== undefined ||
        (outdated?.saved === saved && outdated.basedOnSha === basedOnSha)
        ? { slot: 'reserve' }
        : { slot: 'draft', draft };
  } else if (knownDraftIndex()?.has(hash))
    return { slot: 'draft', draft: draft && isDraftUpdate(draft) ? null : draft };
  return knew ? { slot: 'none' } : { slot: 'reserve' };
}

/** Renders `children` with this tooltip's draft offer; adds no element. */
export function WithEditorDraft({
  hash,
  enabled,
  place,
  steps,
  saved,
  children,
}: {
  hash: number;
  /** An English tooltip that an editor or maintainer can edit. */
  enabled: boolean;
  /** Holds the button's room also while nothing can be offered; never offers. */
  place: boolean;
  /** Its saved English. */
  saved: string;
  /** The page steps through entries: the draft itself is requested once that rests. */
  steps: boolean;
  children(offer: DraftOffer): ReactNode;
}) {
  const settled = useSteppingActivity((state) => !steps || !state.documentStepping);
  return children(useEditorDraft(hash, enabled, settled, saved, place));
}

/** The hidden stand-in for "Load draft…": the same button, so it takes exactly its room. */
export function DraftSlot({ hash }: { hash: number }) {
  const undecided = useAiHunks((state) => state.counts[hash] ?? 0) > 0;
  const ai = useAuthStore((state) => hasAiAccess(state.user));
  // Undecided changes have their own control, in this place. With AI access that control was in the
  // row before them, so the room stays too: the buttons after it never move.
  if (undecided && !ai) return null;
  return (
    <button
      type="button"
      className={pageStyles.ghost}
      style={{ visibility: 'hidden' }}
      aria-hidden="true"
      tabIndex={-1}
    >
      Load draft…
    </button>
  );
}

/**
 * "Load draft…": a draft written from this tooltip's Compendium match (or its in-game description),
 * previewed in a popover with its source; Load puts it in the editor as an ordinary unsaved edit
 * (undo, Discard, and Save work as for typed text; nothing is saved here). A draft for a tooltip
 * with text loads as changes to keep or reject, whose own header control then takes over.
 *
 * The button stays from entry to entry, so a step leaves the keyboard focus on it; its popover
 * belongs to the entry it was opened for.
 */
export function DraftLoader({
  hash,
  draft,
  name,
  categoryLabel,
  globals,
  enhancedGlobals,
  onLoad,
}: {
  hash: number;
  /** Undefined while it loads. */
  draft: EditorDraft | undefined;
  name: string;
  categoryLabel?: string;
  globals: MarkupGlobals;
  /** For an entry whose enhanced version renders this same text. */
  enhancedGlobals?: MarkupGlobals;
  /** False when the editor could not take the draft. */
  onLoad(draft: EditorDraft): boolean;
}) {
  const undecided = useAiHunks((state) => state.counts[hash] ?? 0);
  const [openFor, setOpenFor] = useState<number | null>(null);
  if (openFor !== null && (openFor !== hash || undecided)) setOpenFor(null);
  if (undecided) return <DraftSlot hash={hash} />;
  return (
    <Popover
      label="Draft for this tooltip"
      open={openFor === hash}
      onOpenChange={(open) => setOpenFor(open ? hash : null)}
      className={`${pageStyles.ghost} ${pageStyles.entryControl}`}
      trigger="Load draft…"
      triggerTitle={`Preview the draft written from this tooltip's ${
        draft && manifestSourced(draft) ? 'in-game description' : 'Compendium entry'
      }, then load it into the editor`}
    >
      {(close) =>
        !draft ? (
          <p className={styles.note} role="status">
            Loading the draft…
          </p>
        ) : (
          <DraftSummary
            draft={draft}
            name={name}
            categoryLabel={categoryLabel}
            globals={globals}
            enhancedGlobals={enhancedGlobals}
            onLoad={() => {
              const loaded = onLoad(draft);
              if (loaded) close(false);
              return loaded;
            }}
          />
        )
      }
    </Popover>
  );
}

function DraftSummary({
  draft,
  name,
  categoryLabel,
  globals,
  enhancedGlobals,
  onLoad,
}: {
  draft: EditorDraft;
  name: string;
  categoryLabel?: string;
  globals: MarkupGlobals;
  enhancedGlobals?: MarkupGlobals;
  onLoad(): boolean;
}) {
  const [failed, setFailed] = useState(false);
  const update = isDraftUpdate(draft);
  const manifest = manifestSourced(draft);
  const compendium = useCompendiumStore((state) => state.data);
  const data = useDataStore((state) => state.data);
  const perks = useSandboxPerkText();
  // The change check needs the current source; the page usually loaded it already.
  useEffect(() => {
    if (manifest) void loadSandboxPerkText();
    else if (!compendium) void useCompendiumStore.getState().load();
  }, [manifest, compendium]);
  const item = data ? itemFor(draft.hash, data) : undefined;
  const changed = manifest
    ? manifestSourceChanged(draft, manifestDescription(manifestText(item, perks)))
    : sourceChanged(draft, compendium);
  const origin = data && originNote(draft, data);
  const { tab, gid, range } = draft.source;
  // An update that leaves the base render as it is would show no difference: base and enhanced then.
  const comparison = useMemo(() => {
    if (!enhancedGlobals || !isDraftUpdate(draft)) return undefined;
    const base = parseMarkup(draft.english, globals).lines;
    if (compareRenders(parseMarkup(draft.basedOn, globals).lines, base).changes) return undefined;
    return compareRenders(base, parseMarkup(draft.english, enhancedGlobals).lines);
  }, [draft, globals, enhancedGlobals]);
  return (
    <div className={styles.summary}>
      <TooltipPreview
        text={draft.english}
        lang="en"
        name={name}
        categoryLabel={categoryLabel}
        globals={globals}
        tooltipHash={draft.hash}
      >
        {comparison && <CompareLines comparison={comparison} preview />}
      </TooltipPreview>
      <div className={styles.side}>
        <div className={styles.source}>
          {manifest ? (
            <span className={styles.from}>From the in-game description</span>
          ) : (
            <>
              <span className={styles.from}>From</span>
              <SourceRef
                location={{
                  tab,
                  gid,
                  range,
                  label: `${tab} · ${range}`,
                  href: sourceHref(gid, range),
                }}
              />
            </>
          )}
          <span className={styles.from}>
            Written <When value={draft.createdAt} nowrap />
          </span>
        </div>
        {origin && <p className={styles.note}>{origin}</p>}
        {draft.question && (
          <section aria-label="Open question">
            <p className={styles.note}>Open question</p>
            <p className={styles.why}>{draft.question}</p>
          </section>
        )}
        {update && (
          <section aria-label="Why the text changed">
            <p className={styles.note}>Why the text changed</p>
            <p className={styles.why}>{draft.mismatchNote}</p>
          </section>
        )}
        {changed && (
          <p className={styles.changed} role="status">
            {manifest ? 'The in-game description' : 'The Compendium cell'} changed after this draft
            was written.
          </p>
        )}
        <button type="button" className={styles.load} onClick={() => setFailed(!onLoad())}>
          Load draft
        </button>
        {failed && (
          <p className={styles.note} role="status">
            The editor is not open for editing.
          </p>
        )}
        <p className={styles.note}>
          {update
            ? 'Loads as changes in the text: keep or reject each one, then save.'
            : 'Loads as an unsaved edit: undo or Discard removes it.'}
        </p>
      </div>
    </div>
  );
}
