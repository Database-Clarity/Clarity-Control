import { LoadingSkeleton, useSkeletonVisible } from '../../ui/Skeleton';
import { LoadBoundary } from '../../ui/LoadBoundary';
import { offersBaseEnhanced, type ScopedMarkupGlobals } from './markupScope';
import { listDot } from './listDot';
import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  toggleComment,
} from '@codemirror/commands';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import {
  draftReferenceHistory,
  draftReferencesIn,
  removeDraftReferences,
  type DraftReferences,
} from './numbers/englishStructure';
import { search, searchKeymap } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorState,
  Transaction,
  type Extension,
} from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  drawSelection,
} from '@codemirror/view';
import {
  countConflicts,
  fixAllRetired,
  glyphWarnings,
  canReplaceGlyph,
  markupLanguage,
  type Association,
  type Lang,
  type MarkupGlobals,
  type NumberMap,
  type RetiredFix,
  type RetiredOccurrence,
  type RequireEnglish,
  type ValidationIssue,
} from '@clarity/core';
import { clarityHighlighting, clarityLanguage } from './language';
import { numberSource } from './numbers/model';
import {
  createNumberStore,
  dismissNumberOffer,
  numberExtension,
  numberHost,
  tabNumber,
} from './numbers/state';
import { NumberReadout, NumbersPanel, startFromEnglish } from './numbers/NumberTools';
import { registerNumbers } from './numbers/documents';
import { easeRoom, roomVar } from './overlayRoom';
import { editorScrollMargins, entryTopScroll, keepParagraphInView } from './scrollMargins';
import { followKeyboard, visibleBand } from '../../ui/useKeyboardInset';
import { findWidgetExtension, findWidgetPanel, openReplace } from './findWidget';
import { globalFindExtension } from './globalFind/host';
import { rememberSearch, restoreSearch } from './searchMemory';
import { rawMode, switchedOnTag, symbolExtensions, toggleRaw, toggleRawView } from './symbols';
import { tagDeletion } from './tagDelete';
import { hasImportDependencies, validationDiagnostics } from './diagnostics';
import { useEditorDiagnostics } from './useEditorDiagnostics';
import { useTooltipTerms } from '../terms/useTooltipTerms';
import { insertAtCaret } from '../terms/insert';
import { TermsPanel } from '../terms/TermsPanel';
import { setTermUsage } from '../terms/usage';
import { RetiredPanel, retiredIn } from './RetiredPanel';
import { createCursorPosition } from './cursorPosition';
import { createTagSelectionStore, tagSelection } from './elementTags';
import { EditorText } from './markupRow/AllPopover';
import { MarkupRow } from './markupRow/MarkupRow';
import { SuggestChip } from './markupRow/SuggestChip';
import { linkFieldsExtension, type OpenLink } from './linkFields';
import { LinkPopover } from './LinkPopover';
import { chipHost, chipsExtension, type Chip } from './markupRow/chips';
import { useSteppingActivity } from '../navigation/steppingActivity';
import { useDataStore } from '../../stores/data';
import { useSettingsStore, type SuggestAccept } from '../../stores/settings';
import {
  ConflictPanel,
  GlyphPanel,
  IssuesPanel,
  ParityPanel,
  CursorStatusBar,
  type PreviewStatus,
  type StatusPanel,
} from './StatusBar';
import { WorkingDiffPanel } from './WorkingDiffPanel';
import { fieldsChanged, textChanged, type WorkingDiffSource } from './workingDiff';
import { CompareView, type CompareData } from '../conflicts/CompareView';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import {
  conflictExtensions,
  conflictHost,
  conflictsOf,
  jumpToConflict,
  resolveBlock,
} from './conflicts';
import { clearHunks, hunkExtensions, hunkHost } from '../ai/hunks';
import { recordDecisions, rejectsStoredDraft } from '../ai/hunkStore';
import { hunkReporter } from '../ai/hunkReporter';
import { AiNotesPanel } from '../ai/AiNotesPanel';
import { useAiNotes } from '../ai/notes';
import { referenceExtensions, type ReferenceHost, type TooltipTarget } from './referenceActions';
import { SuggestMenu } from './suggest/SuggestMenu';
import {
  openSuggest,
  suggestConfiguration,
  suggestExtension,
  takeSuggestion,
  type SuggestSnapshot,
} from './suggest/state';
import { helpIdForSuggestion } from './help/reference';
import type { UsageCorpus } from './suggest/usage';
import type { ReferenceSources } from './references';
import {
  closeSaveSnippet,
  loadSnippetCatalogue,
  snippetCatalogue,
  useSaveSnippet,
} from './suggest/custom';
import { SaveSnippetDialog } from '../snippets/SaveSnippetDialog';
import { useAuthStore } from '../../stores/auth';
import { nativeTouchSelection, preserveNativeSelection, selectedText } from './selectedText';
import styles from './ClarityEditor.module.scss';

// The markup help is code only its first open needs. Once the editor has been input-quiet for a
// while, in idle time, the help loads, parses its examples, and builds its sheet hidden, so F1
// only reveals it. Any key or press restarts the wait; nothing runs on the typing path itself.
const loadHelp = () => import('./help/MarkupHelp');
const MarkupHelp = lazy(loadHelp);
const quietMs = 1500;
/** One parked sheet per page: the first editor to go quiet builds it. */
let helpParkClaimed = false;
function parkHelpWhenQuiet(ready: () => boolean, park: () => void): () => void {
  if (typeof requestIdleCallback !== 'function') return () => undefined;
  let lastInput = performance.now();
  let generation = 0;
  let timer = 0;
  let idle = 0;
  let stopped = false;
  const onInput = () => {
    lastInput = performance.now();
    generation += 1;
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    if (idle) cancelIdleCallback(idle);
    removeEventListener('keydown', onInput, true);
    removeEventListener('pointerdown', onInput, true);
  };
  // Each step runs in its own idle period, and only while no input came since the wait began.
  const step = (mine: number, run: (deadline: IdleDeadline) => void) => {
    idle = requestIdleCallback((deadline) => {
      idle = 0;
      if (stopped) return;
      if (mine !== generation || !ready()) wait();
      else run(deadline);
    });
  };
  const wait = () => {
    const left = quietMs - (performance.now() - lastInput);
    timer = window.setTimeout(
      () => {
        if (performance.now() - lastInput < quietMs) return wait();
        const mine = generation;
        step(
          mine,
          () =>
            void loadHelp().then(
              ({ warmHelp }) => {
                if (stopped) return;
                // The examples parse over as many idle periods as they need, then the sheet builds.
                const warm = (deadline: IdleDeadline) => {
                  if (!warmHelp(deadline)) return step(mine, warm);
                  step(mine, () => {
                    if (helpParkClaimed) return stop();
                    helpParkClaimed = true;
                    stop();
                    park();
                  });
                };
                step(mine, warm);
              },
              () => stop(),
            ),
        );
      },
      Math.max(0, left),
    );
  };
  addEventListener('keydown', onInput, true);
  addEventListener('pointerdown', onInput, true);
  wait();
  return stop;
}

// Loading another saved/draft document must never call the authoring callback.
const documentLoad = Annotation.define<boolean>();
const noTagSelection = { kind: 'none' } as const;

export type RawMarkupControl = { active: boolean; toggle(): void };

export interface ClarityEditorProps {
  value: string;
  lang: Lang;
  onChange: (value: string, references?: DraftReferences) => void;
  draftReferencesFor?: (entries: readonly Association[]) => readonly Association[];
  globals: ScopedMarkupGlobals;
  readOnly?: boolean;
  pending?: boolean;
  requireEnglish?: RequireEnglish;
  highlightLine?: number;
  /** Why the text cannot be edited, shown in the status bar. */
  readOnlyReason?: string | null;
  /** The preview column's state, for the status bar (desktop page only). */
  preview?: PreviewStatus;
  /** Shows the markup row at the top of the editor (the page decides; Ctrl+. flips it). */
  markupRow?: boolean;
  /**
   * Read-only only for a moment (another tab changed the drafts; the page asks what to do): the
   * markup row stays, disabled, so the text below it never moves.
   */
  paused?: boolean;
  /**
   * The versions an open conflict started from, for Compare. Without them Compare still shows
   * mine and theirs from the marker block itself.
   */
  conflictSource?: CompareData;
  /**
   * The saved version and the work in progress, for the status bar's Changes view (Ctrl+K, D).
   * Without it (archive pages, stored forms) the bar has no Changes item.
   */
  workingDiff?: WorkingDiffSource;
  /** Hash of the tooltip being edited; definitions inside it are selected, not navigated to. */
  tooltipHash?: number;
  /** Where every tooltip's text lives, for hover previews and go-to-definition across tooltips. */
  referenceSources?: ReferenceSources;
  /** Go-to-definition in another tooltip. Without it only same-document jumps are offered. */
  onOpenTooltip?: (target: TooltipTarget) => void;
  /** Saved English tooltips, for the suggestion menu's usage counts. */
  usage?: UsageCorpus;
  /** Draws icon and colour tags as symbols (Ctrl+Shift+. shows the raw markup). Off for stored forms. */
  symbols?: boolean;
  /** Moves the raw markup toggle to the editor pane's touch toolbar. */
  rawControlRef?: Ref<RawMarkupControl>;
  /** Carries find and replace across tooltips in this tab. Off for stored forms (a second editor). */
  findMemory?: boolean;
  /** Detach the expensive editor surface while selection input is still arriving. */
  suspended?: boolean;
  /** Navigation keeps the text live without moving the DOM selection on each step. */
  stepping?: boolean;
  /**
   * The saved English text of this tooltip while translating: on a phone the docked markup bar
   * leads with the entries it uses. Undefined for English.
   */
  sourceText?: string;
  sourceNumbers?: NumberMap;
  /**
   * Translate mode in a language the account may translate: the Terms list (in-game names for the
   * English's terms, Ctrl+K then G). The English pane shows the same terms as marks.
   */
  terms?: boolean;
}

/** The reference host's live getters, plus the English a translation is checked against. */
type EditorReferences = Omit<ReferenceHost, 'lang' | 'globals'> & {
  sourceText(): string | undefined;
  sourceNumbers(): NumberMap | undefined;
};

/** The same markup to offer and draw; the texts other drafts lend to imports may differ. */
const sameDefinitions = (a: MarkupGlobals, b: MarkupGlobals) =>
  a.variables === b.variables &&
  a.titles === b.titles &&
  a.type === b.type &&
  offersBaseEnhanced(a) === offersBaseEnhanced(b);

function configuration(
  lang: Lang,
  globals: MarkupGlobals,
  readOnly: boolean,
  requireEnglish: RequireEnglish,
  references: EditorReferences,
  onSuggest: (snapshot: SuggestSnapshot | null) => void,
  chips: { acceptKey(): SuggestAccept; onChange(chip: Chip | null): void },
) {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({
      // Keep CodeMirror's keyboard shortcuts reachable in the read-only editor.
      ...(readOnly ? { tabindex: '0' } : {}),
      spellcheck: 'true',
      lang: markupLanguage(lang),
      autocorrect: 'on',
      autocapitalize: 'off',
      'aria-label': 'Clarity markup',
      'aria-multiline': 'true',
    }),
    suggestConfiguration({ globals, onChange: onSuggest }, lang),
    chipHost.of({ globals, ...chips }),
    validationDiagnostics(
      lang,
      globals,
      requireEnglish,
      references.selfHash,
      references.sourceText,
      references.sourceNumbers,
    ),
    referenceExtensions({ ...references, lang, globals }),
    globalFindExtension({ ...references, lang, globals }),
  ];
}

export function ClarityEditor({
  value,
  lang,
  onChange,
  draftReferencesFor,
  globals,
  readOnly = false,
  pending = false,
  requireEnglish = true,
  highlightLine,
  readOnlyReason = null,
  preview,
  markupRow = false,
  paused = false,
  conflictSource,
  workingDiff,
  tooltipHash,
  referenceSources,
  onOpenTooltip,
  usage,
  symbols = true,
  rawControlRef,
  findMemory = true,
  suspended = false,
  stepping = false,
  sourceText,
  sourceNumbers,
  terms: termsEnabled = false,
}: ClarityEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  // Held past `pending` until a painted skeleton has had its minimum (ui/Skeleton timing rule).
  const skeletonShown = useSkeletonVisible(pending, 'content', true);
  const view = useRef<EditorView | null>(null);
  const wasSuspended = useRef(false);
  const restoreFocus = useRef(false);
  /** Stepping put another text in the editor, whose caret goes to its start once stepping ends. */
  const steppedOn = useRef(false);
  const scrolled = useRef(false);
  if (suspended && !wasSuspended.current) restoreFocus.current = view.current?.hasFocus ?? false;
  wasSuspended.current = suspended;
  /** Fixed for the editor's lifetime: a stored form never joins the tab's find memory. */
  const remembersFind = useRef(findMemory);
  const callback = useRef(onChange);
  const resolveDraftReferences = useRef(draftReferencesFor);
  const textArea = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<StatusPanel | null>(null);
  const panelOpen = useRef(false);
  panelOpen.current = panel !== null;
  const closePanel = useRef(() => setPanel(null));
  const closeAndFocus = () => setPanel(null);
  // Personal and team snippets (and, translating, the language's words) join the menus once
  // loaded; signed out, a partner, or a failed load: built-ins only, nothing shown here.
  const snippetAccount = useAuthStore((auth) =>
    auth.user?.role ? `${String(auth.user.id)}:${auth.user.role}` : null,
  );
  useEffect(() => {
    void loadSnippetCatalogue(snippetAccount, lang);
  }, [snippetAccount, lang]);
  const savingSnippet = useSaveSnippet((save) => (save.owner === view.current ? save.text : null));
  // The help row to open on, when F1 came over the Ctrl+Space menu; else the caret's markup.
  const [helpStart, setHelpStart] = useState<string | null>(null);
  const helpOpen = useRef(false);
  helpOpen.current = panel === 'help';
  /** F1: the help on the markup under the caret, or on the menu's highlighted option; again closes. */
  const toggleHelp = useRef((editor: EditorView) => {
    if (helpOpen.current) {
      setPanel(null);
      return true;
    }
    const option = takeSuggestion(editor);
    setHelpStart(option ? helpIdForSuggestion(option) : null);
    setPanel('help');
    return true;
  });
  const onPanel = useCallback((next: StatusPanel | null) => {
    setHelpStart(null);
    setPanel(next);
  }, []);
  // The help's sheet, built hidden once the editor is input-quiet (see parkHelpWhenQuiet).
  const [helpParked, setHelpParked] = useState(false);
  const parkedHere = useRef(false);
  // Read only by Insert: a change of globals while typing never re-renders the hidden sheet, nor
  // the markup row, whose buttons follow the definitions alone.
  const liveGlobals = useRef(globals);
  liveGlobals.current = globals;
  const rowGlobals = useRef(globals);
  if (!sameDefinitions(rowGlobals.current, globals)) rowGlobals.current = globals;
  useEffect(() => {
    if (helpParked || suspended) return;
    return parkHelpWhenQuiet(
      () => view.current !== null,
      () => {
        parkedHere.current = true;
        startTransition(() => setHelpParked(true));
      },
    );
  }, [helpParked, suspended]);
  useEffect(
    () => () => {
      if (parkedHere.current) helpParkClaimed = false;
    },
    [],
  );
  // The Changes view. Closed, it costs one string comparison per render (is anything unsaved?);
  // the comparison itself runs only inside the open panel. The other fields keep their object
  // identity while typing, so they are compared again only when one of them is edited.
  const savedVersion = workingDiff?.saved;
  const workingVersion = workingDiff?.current;
  const copies = useDataStore((state) => state.copies);
  const otherFieldsChanged = useMemo(
    () =>
      fieldsChanged(
        {
          associated: savedVersion?.associated ?? [],
          custom: savedVersion?.custom,
          archive: savedVersion?.archive,
          compendium: savedVersion?.compendium,
        },
        {
          associated: workingVersion?.associated ?? [],
          custom: workingVersion?.custom,
          archive: workingVersion?.archive,
          compendium: workingVersion?.compendium,
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a copy arrives inside the same link.
    [
      savedVersion?.associated,
      savedVersion?.custom,
      savedVersion?.archive,
      savedVersion?.compendium,
      workingVersion?.associated,
      workingVersion?.custom,
      workingVersion?.archive,
      workingVersion?.compendium,
      copies,
    ],
  );
  const changed =
    savedVersion !== undefined &&
    workingVersion !== undefined &&
    savedVersion !== workingVersion &&
    (textChanged(savedVersion, workingVersion, lang) || otherFieldsChanged);
  const diffLive = useRef({ panel, changed, available: workingDiff !== undefined });
  diffLive.current = { panel, changed, available: workingDiff !== undefined };
  /** Ctrl+K, D: the same as the bar's Changes item (which does nothing while nothing changed). */
  const toggleDiff = useRef(() => {
    const now = diffLive.current;
    if (!now.available) return false;
    if (now.panel === 'diff') setPanel(null);
    else if (now.changed) setPanel('diff');
    return true;
  });
  const [suggestion, setSuggestion] = useState<SuggestSnapshot | null>(null);
  const onSuggest = useRef((snapshot: SuggestSnapshot | null) => setSuggestion(snapshot));
  const [chip, setChip] = useState<Chip | null>(null);
  const [openLink, setOpenLink] = useState<OpenLink | null>(null);
  const acceptKey = useSettingsStore((state) => state.settings.suggestAccept);
  const acceptKeyRef = useRef(acceptKey);
  acceptKeyRef.current = acceptKey;
  const rawRef = useRef(false);
  const [rawView, setRawView] = useState(false);
  const flipRawView = useCallback(() => view.current && toggleRawView(view.current), []);
  useImperativeHandle(rawControlRef, () => ({ active: rawView, toggle: flipRawView }), [
    rawView,
    flipRawView,
  ]);
  const symbolsOn = useRef(symbols);
  const chipHooks = useRef({
    acceptKey: () => acceptKeyRef.current,
    onChange: (next: Chip | null) => setChip(next),
  });
  const [cursor] = useState(createCursorPosition);
  const [tagMode] = useState(createTagSelectionStore);
  const parityText = lang === 'en' ? undefined : sourceText;
  const numberData = useMemo(
    () =>
      lang !== 'en' && sourceText !== undefined && !(tooltipHash !== undefined && tooltipHash <= 3)
        ? numberSource(sourceText, sourceNumbers, lang, globals)
        : null,
    // Import snapshots change on each draft key; the current source and global definitions do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, sourceText, sourceNumbers, tooltipHash, globals.variables, globals.titles, globals.type],
  );
  const numberConfig = useRef(new Compartment());
  const [numberStore] = useState(createNumberStore);
  const numberLive = useRef({
    source: numberData,
    lang,
    changed: numberStore.changed,
    openPanel: () => setPanel('numbers'),
  });
  numberLive.current = { ...numberLive.current, source: numberData, lang };
  useLayoutEffect(
    () =>
      tooltipHash !== undefined && numberData
        ? registerNumbers(tooltipHash, lang, numberStore)
        : undefined,
    [tooltipHash, lang, numberData, numberStore],
  );
  const toggleNumbers = useRef(() => {
    if (!numberLive.current.source) return false;
    setPanel((current) => (current === 'numbers' ? null : 'numbers'));
    return true;
  });
  const termsOn = termsEnabled && lang !== 'en';
  const tooltipTerms = useTooltipTerms(lang, termsOn && !suspended && !stepping, parityText);
  // One object per change: the status bar is memoised, and a fresh object on every render would
  // re-render it on every key.
  const termsCount = tooltipTerms.terms.length;
  const termsLive = useRef(termsOn);
  termsLive.current = termsOn;
  /** Ctrl+K, G: the same as the bar's Terms item. */
  const toggleTerms = useRef(() => {
    if (!termsLive.current) return false;
    setPanel((current) => (current === 'terms' ? null : 'terms'));
    return true;
  });
  // What a model said about its draft of this text (only English is drafted).
  const notesHash = lang === 'en' ? tooltipHash : undefined;
  const aiNotes = useAiNotes((state) =>
    notesHash === undefined ? undefined : state.byHash[notesHash],
  );
  const notesStatus = useMemo(
    () =>
      aiNotes && {
        doubts: aiNotes.doubts.length,
        words: aiNotes.comment.split('\n', 1)[0]!.slice(0, 300),
      },
    [aiNotes],
  );
  const notesLive = useRef(false);
  notesLive.current = aiNotes !== undefined;
  /** Ctrl+K, A: the same as the bar's AI notes item. */
  const toggleNotes = useRef(() => {
    if (!notesLive.current) return false;
    setPanel((current) => (current === 'notes' ? null : 'notes'));
    return true;
  });
  const insertTerm = useCallback((text: string) => {
    setPanel(null);
    if (view.current) insertAtCaret(view.current, text);
  }, []);
  const referenceLive = useRef({
    tooltipHash,
    referenceSources,
    onOpenTooltip,
    parityText,
    sourceNumbers,
  });
  const references = useRef<EditorReferences>({
    sources: () => referenceLive.current.referenceSources,
    selfHash: () => referenceLive.current.tooltipHash,
    navigate: () => referenceLive.current.onOpenTooltip,
    sourceText: () => referenceLive.current.parityText,
    sourceNumbers: () => referenceLive.current.sourceNumbers,
  });
  const linkHost = useMemo(() => ({ ...references.current, lang, globals }), [lang, globals]);
  const initial = useRef({ value, lang, globals, readOnly, requireEnglish });
  initial.current = { value, lang, globals, readOnly, requireEnglish };
  const document = useRef({ tooltipHash, lang });
  const config = useRef(new Compartment());
  const undo = useRef(new Compartment());
  const historyUsed = useRef(false);
  const extensions = useRef<Extension[]>([]);
  const configured = useRef({ lang, globals, readOnly, requireEnglish });
  // Conflict blocks are checked as "mine" only (same offsets), so markers raise no markup errors.
  const diagnostics = useEditorDiagnostics(
    {
      text: value,
      lang,
      globals,
      requireEnglish,
      selfHash: tooltipHash,
      sourceText: parityText,
      sourceNumbers,
      termCheck: tooltipTerms.check,
    },
    !suspended,
  );
  const missingTerms = useMemo(() => diagnostics.missingTerms ?? [], [diagnostics.missingTerms]);
  useEffect(() => {
    if (tooltipHash !== undefined) setTermUsage(tooltipHash, lang, missingTerms);
  }, [tooltipHash, lang, missingTerms]);
  const termsStatus = useMemo(
    () =>
      termsOn
        ? { count: termsCount, loading: tooltipTerms.loading, missing: missingTerms.length }
        : undefined,
    [termsOn, termsCount, tooltipTerms.loading, missingTerms.length],
  );
  // Retired markup has its own status item and panel; the generic count would double it.
  const issues = useMemo(
    () => diagnostics.issues.filter((issue) => issue.code !== 'retired'),
    [diagnostics.issues],
  );
  const conflictCount = useMemo(() => countConflicts(value), [value]);
  const compact = useMedia(`${phoneQuery}, (pointer: coarse)`);
  // The markup row shows when the page opens it and the text can be edited, or is paused for a
  // moment (then disabled, never removed: the text must not jump); on a phone it docks on the
  // keyboard as a bar (Suggest moves into it, Raw to the status bar).
  const rowShown = markupRow && (!readOnly || pending || paused);
  const phone = useMedia(phoneQuery);
  const docked = phone && rowShown;
  // Read by the document load, which must not run again when only the screen size changes.
  const pageScrolls = useRef(phone);
  pageScrolls.current = phone;
  const suggestHere = useCallback(() => {
    if (view.current) openSuggest(view.current);
  }, []);
  const [compare, setCompare] = useState<CompareData | null>(null);
  const [conflictIndex, setConflictIndex] = useState(0);
  const conflictConfig = useRef(new Compartment());
  const conflictLive = useRef({ conflictSource });
  conflictLive.current = { conflictSource };

  /** Compare for one block: the three versions when known, else the block's own two sides. */
  function openCompare(index: number) {
    const editor = view.current;
    const block = editor ? conflictsOf(editor.state).blocks[index] : undefined;
    const known = conflictLive.current.conflictSource;
    if (known) setCompare(known);
    else if (block)
      setCompare({
        mine: block.mineLines.join('\n'),
        base: null,
        theirs: block.theirsLines.join('\n'),
        theirsLabel: block.label,
      });
  }
  const compareRef = useRef(openCompare);
  compareRef.current = openCompare;
  const conflictHostConfig = useMemo(
    () =>
      conflictHost.of({
        compact,
        onCompare: (index) => compareRef.current(index),
        onPanel(index) {
          setConflictIndex(index);
          setPanel('conflicts');
        },
      }),
    [compact],
  );
  // AI changes (features/ai/hunks.ts): each change's own row holds its note, Keep, and Undo.
  const hunkConfig = useRef(new Compartment());
  const hunkHostConfig = useMemo(
    () =>
      hunkHost.of({
        onDecided: recordDecisions,
        undoEffects: (state, ids) => (rejectsStoredDraft(ids) ? removeDraftReferences(state) : []),
        openNotes: () => notesLive.current && setPanel('notes'),
      }),
    [],
  );
  const glyphs = useMemo(() => {
    const groups = new Map<
      string,
      { warning: ReturnType<typeof glyphWarnings>[number]; count: number }
    >();
    for (const warning of diagnostics.glyphs) {
      const group = groups.get(warning.character);
      if (group) group.count++;
      else groups.set(warning.character, { warning, count: 1 });
    }
    return [...groups.values()];
  }, [diagnostics.glyphs]);

  function replaceGlyph(character: string, replacement: string) {
    const editor = view.current;
    if (!editor || editor.state.readOnly) return;
    const from = editor.state.doc.toString().indexOf(character);
    if (from < 0) return;
    const text = editor.state.doc.toString();
    const warning = glyphWarnings(text.slice(from, from + character.length))[0];
    if (!warning || !canReplaceGlyph(text, { ...warning, from, to: from + character.length }))
      return;
    editor.dispatch({
      changes: { from, to: from + character.length, insert: replacement },
      selection: { anchor: from + replacement.length },
      scrollIntoView: true,
    });
    editor.focus();
  }

  /** One undo step: an issue's own replacement, while the text is the one it was found in. */
  function fixIssue({ from, to, fix }: ValidationIssue) {
    const editor = view.current;
    if (!editor || editor.state.readOnly || fix === undefined) return;
    if (editor.state.doc.toString() !== value) return;
    editor.dispatch({
      changes: { from, to, insert: fix },
      selection: { anchor: from + fix.length },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.fix',
      scrollIntoView: true,
    });
    editor.focus();
  }

  /** One undo step; the occurrence is found again on the live text, so a late click is harmless. */
  function applyRetired(occurrence: RetiredOccurrence, fix: RetiredFix) {
    const editor = view.current;
    if (!editor || editor.state.readOnly) return;
    const live = retiredIn(editor.state.doc.toString())
      .find((found) => found.from === occurrence.from && found.token === occurrence.token)
      ?.fixes.find((candidate) => candidate.id === fix.id);
    if (!live) return;
    editor.dispatch({
      changes: live.edits,
      selection: { anchor: Math.min(...live.edits.map((edit) => edit.from)) },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    editor.focus();
  }

  /** Fix all as one change from the first fixed form to the last, so a single undo restores it. */
  function fixAllRetiredMarkup() {
    const editor = view.current;
    if (!editor || editor.state.readOnly) return;
    const before = editor.state.doc.toString();
    const { text: after, fixed } = fixAllRetired(before, retiredIn);
    if (!fixed) return;
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (
      end < before.length - start &&
      end < after.length - start &&
      before[before.length - 1 - end] === after[after.length - 1 - end]
    )
      end++;
    editor.dispatch({
      changes: {
        from: start,
        to: before.length - end,
        insert: after.slice(start, after.length - end),
      },
      selection: { anchor: start },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    editor.focus();
  }

  useLayoutEffect(() => {
    callback.current = onChange;
    resolveDraftReferences.current = draftReferencesFor;
  }, [onChange, draftReferencesFor]);
  // Stepping to another entry closes the Changes view at the first step, so it never shows the
  // previous entry's changes beside a new entry's name. `stepping` comes later, with the document.
  const leavingDiff = useSteppingActivity((state) => state.active && panel === 'diff');
  useLayoutEffect(() => {
    if (leavingDiff) setPanel(null);
  }, [leavingDiff]);
  useLayoutEffect(() => {
    const editor = view.current;
    const container = host.current;
    if (!editor || !container) return;
    const owner = container.ownerDocument;
    if (suspended) {
      // Keep the view/state (including undo and caret), but take its DOM out of
      // layout so hidden CodeMirror measurements cannot compete with the finder.
      editor.dom.remove();
      const changedFocus = () => {
        restoreFocus.current = false;
      };
      owner.addEventListener('pointerdown', changedFocus, true);
      return () => owner.removeEventListener('pointerdown', changedFocus, true);
    }
    if (editor.dom.parentNode !== container) {
      container.append(editor.dom);
      editor.requestMeasure();
    }
  }, [suspended]);
  useLayoutEffect(() => {
    referenceLive.current = {
      tooltipHash,
      referenceSources,
      onOpenTooltip,
      parityText,
      sourceNumbers,
    };
  }, [tooltipHash, referenceSources, onOpenTooltip, parityText, sourceNumbers]);
  useEffect(() => {
    if (suspended || view.current || !host.current) return;
    const initialConfiguration = config.current.of(
      configuration(
        initial.current.lang,
        initial.current.globals,
        initial.current.readOnly,
        initial.current.requireEnglish,
        references.current,
        onSuggest.current,
        chipHooks.current,
      ),
    );
    const initialConflicts = conflictConfig.current.of(conflictHostConfig);
    extensions.current = [
      lineNumbers(),
      highlightActiveLine(),
      // A touch screen uses the browser's selection and handles (selectedText.ts).
      ...(nativeTouchSelection() ? [] : [drawSelection(), selectedText]),
      EditorView.lineWrapping,
      EditorView.domEventHandlers({
        scroll(_event, editor) {
          scrolled.current = editor.scrollDOM.scrollTop !== 0;
        },
      }),
      editorScrollMargins(),
      conflictExtensions(),
      initialConflicts,
      hunkExtensions(),
      hunkReporter,
      hunkConfig.current.of(hunkHostConfig),
      undo.current.of(history()),
      draftReferenceHistory((entries) => resolveDraftReferences.current?.(entries) ?? []),
      search({ top: true, createPanel: findWidgetPanel }),
      findWidgetExtension,
      indentOnInput(),
      bracketMatching(),
      clarityLanguage,
      listDot,
      clarityHighlighting,
      suggestExtension(),
      chipsExtension(),
      numberExtension(),
      numberConfig.current.of(numberHost.of(numberLive.current)),
      ...(symbolsOn.current
        ? [
            symbolExtensions({ raw: () => rawRef.current }),
            tagDeletion,
            linkFieldsExtension(setOpenLink),
          ]
        : []),
      keymap.of([
        { key: 'Escape', run: dismissNumberOffer },
        {
          key: 'Escape',
          run: () => {
            // Esc closes an open panel first; otherwise it keeps its meaning (leave the editor).
            if (!panelOpen.current) return false;
            closePanel.current();
            return true;
          },
        },
        // VS Code's "Compare with Saved". Ctrl may stay held for the D, as with Ctrl+K Ctrl+I.
        { key: 'Mod-k d', run: () => toggleDiff.current() },
        { key: 'Mod-k Mod-d', run: () => toggleDiff.current() },
        { key: 'Mod-k g', run: () => toggleTerms.current() },
        { key: 'Mod-k Mod-g', run: () => toggleTerms.current() },
        { key: 'Mod-k a', run: () => toggleNotes.current() },
        { key: 'Mod-k Mod-a', run: () => toggleNotes.current() },
        { key: 'Mod-k n', run: () => toggleNumbers.current() },
        { key: 'Mod-k Mod-n', run: () => toggleNumbers.current() },
        { key: 'Mod-k s', run: startFromEnglish },
        { key: 'Mod-k Mod-s', run: startFromEnglish },
        { key: 'F1', run: (editor) => toggleHelp.current(editor), preventDefault: true },
        { key: 'Mod-/', run: toggleComment },
        { key: 'Mod-h', run: openReplace, scope: 'editor search-panel', preventDefault: true },
        ...searchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
        // A bare Tab does nothing: focus stays in the text (snippet blanks and chips take Tab
        // first, at a higher precedence). Esc, then Tab still leaves: CodeMirror lets that Tab
        // through to the page without consulting the keymap.
        {
          key: 'Tab',
          run: (view) => tabNumber(view) || true,
          shift: (view) => tabNumber(view, -1) || true,
          preventDefault: true,
        },
      ]),
      initialConfiguration,
      EditorView.updateListener.of((update) => {
        const loaded = update.transactions.some((tr) => tr.annotation(documentLoad));
        const raw = update.state.field(rawMode, false);
        if (raw !== undefined && raw !== rawRef.current) {
          rawRef.current = raw;
          setRawView(raw);
        }
        if (remembersFind.current) rememberSearch(update);
        // A draft's associations can go without a text change (its new lines were deleted by hand).
        const references = draftReferencesIn(update.transactions);
        if ((update.docChanged || references) && !loaded) {
          const value = update.state.doc.toString();
          if (references) callback.current(value, references);
          else callback.current(value);
        }
        if (update.transactions.length)
          tagMode.setSwitchedOn(switchedOnTag(update.state)?.name ?? null);
        if (update.docChanged || update.selectionSet) {
          if (!loaded) historyUsed.current = true;
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          cursor.set(line.number, head - line.from + 1);
          // The markup row's "Tag selection:" mode; nothing to judge while nothing is selected.
          tagMode.set(
            update.state.selection.ranges.every((range) => range.empty)
              ? noTagSelection
              : tagSelection(update.state),
          );
        }
      }),
    ];
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: initial.current.value, extensions: extensions.current }),
    });
    view.current = editor;
    editor.dom.dataset.tooltipHash = String(referenceLive.current.tooltipHash ?? '');
    document.current = {
      tooltipHash: referenceLive.current.tooltipHash,
      lang: initial.current.lang,
    };
    configured.current = {
      lang: initial.current.lang,
      globals: initial.current.globals,
      readOnly: initial.current.readOnly,
      requireEnglish: initial.current.requireEnglish,
    };
    // Find and replace carries over from the previous tooltip (or page) in this tab.
    if (remembersFind.current) restoreSearch(editor);
  }, [cursor, tagMode, suspended, conflictHostConfig, hunkHostConfig]);
  useEffect(
    () => () => {
      view.current?.destroy();
      view.current = null;
    },
    [],
  );
  // The keyboard opening (a phone) keeps the caret's paragraph in view (ui/useKeyboardInset.ts).
  useEffect(() => {
    const editor = view.current;
    if (suspended || !editor) return;
    return followKeyboard(editor.dom, () => keepParagraphInView(editor, visibleBand()));
  }, [suspended]);
  // A phone's handle drag must pass hidden markup (selectedText.ts).
  useEffect(() => {
    const editor = view.current;
    if (suspended || !editor) return;
    return preserveNativeSelection(editor);
  }, [suspended]);

  useEffect(() => {
    const editor = view.current;
    if (suspended || !editor || conflictConfig.current.get(editor.state) === conflictHostConfig)
      return;
    editor.dispatch({ effects: conflictConfig.current.reconfigure(conflictHostConfig) });
  }, [conflictHostConfig, suspended]);
  useEffect(() => {
    const editor = view.current;
    if (suspended || !editor || hunkConfig.current.get(editor.state) === hunkHostConfig) return;
    editor.dispatch({ effects: hunkConfig.current.reconfigure(hunkHostConfig) });
  }, [hunkHostConfig, suspended]);

  useLayoutEffect(() => {
    if (suspended) return;
    const editor = view.current;
    if (!editor) return;
    const switched = document.current.tooltipHash !== tooltipHash || document.current.lang !== lang;
    document.current = { tooltipHash, lang };
    // A step that never left this text (the leave question stopped it) keeps its caret.
    const endingStep = !stepping && steppedOn.current;
    if (endingStep) steppedOn.current = false;
    if (!switched && editor.state.doc.toString() === value) {
      if (
        endingStep &&
        (editor.state.selection.main.anchor !== 0 ||
          editor.state.selection.main.head !== 0 ||
          scrolled.current)
      )
        editor.dispatch({
          selection: { anchor: 0 },
          effects: pageScrolls.current
            ? entryTopScroll(editor)
            : EditorView.scrollIntoView(0, { y: 'start' }),
          annotations: Transaction.addToHistory.of(false),
        });
      return;
    }
    if (stepping) steppedOn.current = true;
    if (switched) {
      // The markup help is about markup, not this text: stepping on leaves it open, untouched.
      setPanel((now) => (now === 'help' ? now : null));
      setSuggestion(null);
      setChip(null);
      setOpenLink(null);
      setCompare(null);
      setConflictIndex(0);
      cursor.set(1, 1);
      rawRef.current = false;
      setRawView(false);
    }
    const previous = configured.current;
    const reconfigure =
      previous.lang !== lang ||
      previous.globals !== globals ||
      previous.readOnly !== readOnly ||
      previous.requireEnglish !== requireEnglish;
    configured.current = { lang, globals, readOnly, requireEnglish };
    // Ordinary stepping is a single document transaction and retains the same
    // plugins and extensions. Only a used history field needs the extra reset:
    // mapping old undo deletions can resurrect text from another tooltip.
    const reset = historyUsed.current
      ? editor.state.update({ effects: undo.current.reconfigure([]) })
      : undefined;
    const from = reset?.state ?? editor.state;
    const load = from.update({
      changes: { from: 0, to: from.doc.length, insert: value },
      ...(stepping ? {} : { selection: { anchor: 0 } }),
      effects: [
        ...(reset ? [undo.current.reconfigure(history())] : []),
        ...(reconfigure
          ? [
              config.current.reconfigure(
                configuration(
                  lang,
                  globals,
                  readOnly,
                  requireEnglish,
                  references.current,
                  onSuggest.current,
                  chipHooks.current,
                ),
              ),
            ]
          : []),
        ...(switched ? [toggleRaw.of(false)] : []),
        // AI changes belong to the text they were proposed on; the new text is a plain draft.
        clearHunks.of(null),
        // Reading scrollTop during the React commit forces layout of the new
        // document. Let CodeMirror reset a scrolled view in its measure phase.
        // On a phone the page scrolls, not the editor: "start" would scroll the page until the
        // first line meets the top of the screen, under the sticky header and tabs, with the
        // editor's own tools above it (entryTopScroll keeps them in view).
        ...(!stepping || scrolled.current
          ? [
              pageScrolls.current
                ? entryTopScroll(editor)
                : EditorView.scrollIntoView(0, { y: 'start' }),
            ]
          : []),
      ],
      annotations: [documentLoad.of(true), Transaction.addToHistory.of(false)],
    });
    editor.update(reset ? [reset, load] : [load]);
    historyUsed.current = false;
    editor.dom.dataset.tooltipHash = String(tooltipHash ?? '');
  }, [value, lang, globals, readOnly, requireEnglish, tooltipHash, suspended, stepping, cursor]);
  // After the document swap: reading the selection before it would lay the page out twice.
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (stepping) {
      const selection = editor.dom.ownerDocument.getSelection();
      // Retire an old DOM range only when another control owns focus. A focused
      // editor must keep receiving native text/composition input during a burst.
      if (
        !editor.hasFocus &&
        selection?.anchorNode &&
        editor.contentDOM.contains(selection.anchorNode)
      )
        selection.removeAllRanges();
    }
  }, [stepping]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: numberConfig.current.reconfigure(numberHost.of(numberLive.current)),
    });
  }, [numberData, lang, suspended]);

  useLayoutEffect(() => {
    const editor = view.current;
    const owner = host.current?.ownerDocument;
    if (suspended || stepping || !editor || !owner) return;
    // Restore focus only after the landed document is installed. Focusing the
    // previous document first would measure and briefly expose its old caret.
    if (restoreFocus.current && owner.activeElement === owner.body) editor.focus();
    restoreFocus.current = false;
  }, [suspended, stepping, tooltipHash, lang]);

  useEffect(() => {
    if (suspended) return;
    const previous = configured.current;
    // A draft edit changes the imports snapshot even when this document does not import
    // anything. Keep its facets/decorations intact in that case. The live reference source
    // still updates, and typing an import immediately installs the latest snapshot.
    const importFree = !hasImportDependencies(value, globals);
    if (
      previous.lang === lang &&
      (previous.globals === globals ||
        (sameDefinitions(previous.globals, globals) && importFree)) &&
      previous.readOnly === readOnly &&
      previous.requireEnglish === requireEnglish
    )
      return;
    configured.current = { lang, globals, readOnly, requireEnglish };
    view.current?.dispatch({
      effects: config.current.reconfigure(
        configuration(
          lang,
          globals,
          readOnly,
          requireEnglish,
          references.current,
          onSuggest.current,
          chipHooks.current,
        ),
      ),
    });
  }, [lang, globals, readOnly, requireEnglish, value, suspended]);

  useEffect(() => {
    const editor = view.current;
    if (
      !editor ||
      !highlightLine ||
      !Number.isInteger(highlightLine) ||
      highlightLine < 1 ||
      highlightLine > editor.state.doc.lines
    )
      return;
    const line = editor.state.doc.line(highlightLine);
    editor.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true });
    editor.focus();
  }, [highlightLine, tooltipHash, lang]);

  const glyphCount = glyphs.reduce((sum, group) => sum + group.count, 0);
  const retiredCount = diagnostics.retired.length;
  const parityCount = diagnostics.parity.length;
  // A panel for something that has gone away closes itself.
  // The issues panel closes for good at zero issues (a later issue never reopens it over the text);
  // focus it held goes back to the text.
  useLayoutEffect(() => {
    if (panel !== 'issues' || issues.length) return;
    setPanel(null);
    const page = globalThis.document;
    if (page.activeElement === page.body) view.current?.focus();
  }, [panel, issues.length]);
  // The AI notes close for good with their draft (Save, Discard): the next one's never open by
  // themselves.
  useLayoutEffect(() => {
    if (panel === 'notes' && !aiNotes) setPanel(null);
  }, [panel, aiNotes]);
  const open =
    (panel === 'glyphs' && glyphCount === 0) ||
    (panel === 'conflicts' && conflictCount === 0) ||
    (panel === 'retired' && retiredCount === 0) ||
    (panel === 'parity' && parityCount === 0) ||
    (panel === 'terms' && !termsOn) ||
    (panel === 'notes' && !aiNotes) ||
    (panel === 'issues' && issues.length === 0)
      ? null
      : panel;
  // The open Changes view, or the AI notes, covers the bottom of the text. While it is open the text
  // gets that much room below its last line, so the end can always be scrolled, and typed, clear of
  // the view (the scroll margins need somewhere to scroll to). Neither opening nor closing moves
  // visible text: what the scroll position still needs of the room stays until it is scrolled away.
  const covering = open === 'notes' || (open === 'diff' && workingDiff) ? open : null;
  const forgetRoom = useRef<() => void>();
  useLayoutEffect(() => {
    const area = textArea.current;
    const cover = area?.querySelector<HTMLElement>('[data-editor-overlay][data-headed]');
    const editor = view.current;
    if (!covering || !area || !cover || !editor) return;
    forgetRoom.current?.();
    const left = parseFloat(area.style.getPropertyValue(roomVar)) || 0;
    // Where the page scrolls and the editor is as tall as its text (a phone), the room would
    // push the bar and the view down the page instead. There the text area grows no taller than
    // it was for as long as the view is open, and the text scrolls inside it. Only a limit, never
    // a fixed height: a text made shorter still takes the bar and the view up with it. The AI notes
    // stay at the bottom of what is in view, so for them the page has the room and scrolls.
    const inView = cover.hasAttribute('data-low');
    const height = area.getBoundingClientRect().height;
    let covered: number | undefined;
    /** Brings a place in the text back above the view, where the view covers it. */
    const uncover = (pos: number, bottom: number | undefined) => {
      if (bottom !== undefined && bottom > cover.getBoundingClientRect().top)
        editor.dispatch({ effects: EditorView.scrollIntoView(pos) });
    };
    const uncoverCaret = () => {
      const { head } = editor.state.selection.main;
      uncover(head, editor.coordsAtPos(head)?.bottom);
    };
    const fit = () => {
      const grew = covered !== undefined && cover.offsetHeight > covered;
      covered = cover.offsetHeight;
      area.style.setProperty(roomVar, `${Math.max(covered, left)}px`);
      if (!inView && !area.style.maxHeight && area.getBoundingClientRect().height > height + 0.5)
        area.style.maxHeight = `${height}px`;
      editor.requestMeasure();
      // The view grew while open (a longer comparison arrived once typing paused) and may cover the
      // caret now. Never on opening, which moves nothing.
      if (grew && editor.hasFocus) uncoverCaret();
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(cover);
    // Tab brings the focus back to the text, to the caret or to a change's buttons: either may be
    // under the view. A press lands on what is seen, and closing the view moves nothing.
    const text = editor.contentDOM;
    let tabbed = false;
    const onPress = (event: Event) =>
      (tabbed = event instanceof KeyboardEvent && event.key === 'Tab');
    const onFocus = ({ target }: FocusEvent) => {
      if (!tabbed) return;
      if (target === text) uncoverCaret();
      else if (target instanceof HTMLElement)
        uncover(editor.posAtDOM(target), target.getBoundingClientRect().bottom);
    };
    const page = area.ownerDocument;
    page.addEventListener('pointerdown', onPress, true);
    page.addEventListener('keydown', onPress, true);
    text.addEventListener('focusin', onFocus);
    return () => {
      observer?.disconnect();
      page.removeEventListener('pointerdown', onPress, true);
      page.removeEventListener('keydown', onPress, true);
      text.removeEventListener('focusin', onFocus);
      forgetRoom.current = easeRoom(area, editor);
      editor.requestMeasure();
    };
  }, [covering]);
  return (
    <div
      className={styles.editor}
      {...(pending || skeletonShown ? { inert: '' } : {})}
      data-editor-root
      data-docked={docked || undefined}
      data-loading={pending || undefined}
      data-validation-pending={diagnostics.pending || undefined}
    >
      {rowShown && (
        <EditorText.Provider value={value}>
          <MarkupRow
            key={lang}
            lang={lang}
            view={view}
            globals={rowGlobals.current}
            liveGlobals={liveGlobals}
            usage={usage}
            rawView={symbols && !docked && !rawControlRef ? rawView : undefined}
            onRawView={flipRawView}
            docked={docked}
            disabled={readOnly && !pending}
            onSuggest={docked ? suggestHere : undefined}
            sourceText={lang === 'en' ? undefined : sourceText}
            tagSelection={tagMode}
            numbers={numberData ? numberStore : undefined}
            onNumbers={numberLive.current.openPanel}
          />
        </EditorText.Provider>
      )}
      <div ref={textArea} className={styles.textArea}>
        <div ref={host} className={styles.host} />
        {(pending || skeletonShown) && (
          <div className={styles.loadingContent}>
            <LoadingSkeleton label="Loading editor text…" count={12} visible={skeletonShown} />
          </div>
        )}
        {open === 'glyphs' && (
          <GlyphPanel
            groups={glyphs}
            value={value}
            readOnly={readOnly}
            onReplace={replaceGlyph}
            onClose={closeAndFocus}
          />
        )}
        {open === 'retired' && (
          <RetiredPanel
            value={value}
            readOnly={readOnly}
            onApply={applyRetired}
            onFixAll={fixAllRetiredMarkup}
            onClose={closeAndFocus}
          />
        )}
        {open === 'issues' && (
          <IssuesPanel
            issues={issues}
            onFix={readOnly || diagnostics.pending ? undefined : fixIssue}
            onClose={closeAndFocus}
          />
        )}
        {open === 'parity' && <ParityPanel gaps={diagnostics.parity} onClose={closeAndFocus} />}
        {open === 'terms' && (
          <TermsPanel
            key={`${tooltipHash}:${lang}`}
            terms={tooltipTerms.terms}
            missing={missingTerms}
            lang={lang}
            canInsert={!readOnly}
            onInsert={insertTerm}
            onClose={closeAndFocus}
          />
        )}
        {open === 'numbers' && (
          <NumbersPanel
            store={numberStore}
            view={view}
            onClose={closeAndFocus}
            docked={docked}
            readOnly={readOnly}
          />
        )}
        {(open === 'help' || helpParked) && (
          <LoadBoundary what="markup help" quiet={open !== 'help'}>
            <Suspense fallback={null}>
              <MarkupHelp
                open={open === 'help'}
                view={view}
                globals={liveGlobals}
                readOnly={readOnly}
                start={helpStart}
                onClose={closePanel.current}
              />
            </Suspense>
          </LoadBoundary>
        )}
        {open === 'diff' && workingDiff && (
          <WorkingDiffPanel
            key={`${tooltipHash}:${lang}`}
            source={workingDiff}
            lang={lang}
            onClose={closeAndFocus}
          />
        )}
        {open === 'notes' && aiNotes && notesHash !== undefined && (
          <AiNotesPanel hash={notesHash} notes={aiNotes} view={view} onClose={closeAndFocus} />
        )}
        {open === 'conflicts' && (
          <ConflictPanel
            index={Math.min(conflictIndex, conflictCount - 1)}
            count={conflictCount}
            readOnly={readOnly}
            onResolve={(choice) => {
              if (view.current)
                resolveBlock(view.current, Math.min(conflictIndex, conflictCount - 1), choice);
              setPanel(null);
            }}
            onCompare={() => {
              setPanel(null);
              openCompare(conflictIndex);
            }}
            onStep={(direction) => {
              const editor = view.current;
              if (!editor) return;
              jumpToConflict(editor, direction);
              setConflictIndex(conflictsOf(editor.state).active);
            }}
            onClose={closeAndFocus}
          />
        )}
        {compare && (
          <CompareView
            data={compare}
            onClose={() => {
              setCompare(null);
              view.current?.focus();
            }}
          />
        )}
      </div>
      {suggestion && view.current && (
        <SuggestMenu
          snapshot={suggestion}
          view={view.current}
          globals={globals}
          lang={lang}
          usage={usage}
        />
      )}
      {savingSnippet !== null && (
        <SaveSnippetDialog
          text={savingSnippet}
          existingLabels={snippetCatalogue(lang).mine.map((found) => found.snippet.label)}
          onClose={() => {
            closeSaveSnippet();
            view.current?.focus();
          }}
        />
      )}
      {openLink && view.current && !suspended && (
        <LinkPopover open={openLink} view={view.current} host={linkHost} readOnly={readOnly} />
      )}
      {chip && view.current && !suggestion && !openLink && (
        <SuggestChip chip={chip} view={view.current} acceptKey={acceptKey} />
      )}
      {!chip && !suggestion && !openLink && numberData && (
        <NumberReadout store={numberStore} view={view} />
      )}
      <CursorStatusBar
        validating={diagnostics.pending}
        readOnlyReason={readOnlyReason}
        issues={issues}
        glyphCount={glyphCount}
        retiredCount={retiredCount}
        parityCount={parityCount}
        terms={termsStatus}
        notes={notesStatus}
        numbers={numberData ? numberStore : undefined}
        cursor={cursor}
        preview={preview}
        conflicts={
          conflictCount > 0
            ? {
                count: conflictCount,
                onNext() {
                  if (view.current) jumpToConflict(view.current, 1);
                },
              }
            : undefined
        }
        changes={workingDiff ? changed : undefined}
        panel={open}
        onPanel={onPanel}
        // The docked bar carries Suggest; the status bar keeps it otherwise.
        onSuggest={readOnly || docked ? undefined : suggestHere}
        // The touch toolbar owns this toggle when attached. Else use the markup row or status bar.
        rawView={symbols && !rawControlRef && (!rowShown || docked) ? rawView : undefined}
        onRawView={flipRawView}
      />
    </div>
  );
}
