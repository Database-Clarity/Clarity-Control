import {
  FinderWorklistScope,
  FinderWorklistRow,
  finderWorklistKey,
  useFinderWorklists,
} from '../queue/FinderWorklists';
import { LoadingSkeleton, useSkeletonVisible } from '../../ui/Skeleton';
import { useGlobalCatalog, useGlobalHover } from '../globals/useGlobals';
import { globalPath, type GlobalDefinition } from '../globals/model';
import { globalsEnabled } from '../../services/globalsFlag';
import type { DraftKey } from '../../services/draftKeys';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import {
  aggregateGlobalRoute,
  globalEntryPath,
  globalIdOf,
  identityDefinitions,
  useGlobalIdentities,
  type GlobalIdentity,
} from '../../stores/globalIdentities';
import { useCompendiumStore } from '../compendium/store';
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent,
  type MutableRefObject,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { createPortal, flushSync } from 'react-dom';
import type { EditorData } from '../../stores/data';
import type { Item } from '../../services/generator';
import { useDraftStore } from '../../stores/drafts';
import {
  useWorkspaceShortcutOwner,
  workspaceShortcutOwners,
  workspaceShortcutsBlocked,
} from '../../ui/interaction';
import {
  classifiedCategory,
  exoticWeaponKind,
  finderCategoryId,
  frameGroupSize,
  groupedSection,
  itemFor,
  listName,
  navigationGroups,
  sharedPerkLabel,
  sharesAllOwners,
  variantHashes,
  type CategorySection,
  type GroupedSection,
} from './catalog';
import { enhancedPairs } from '../tooltip/variants';
import {
  categoryPosition,
  createStepping,
  entryKey,
  keyOf,
  parseScope,
  positionLabel,
  createWheelStepper,
  resolvePlace,
  stepTarget,
  target as stepRoute,
  tooltipPath,
  wheelStep,
  type Entry,
  type StepTarget,
} from './stepping';
import { swipeStep } from './swipeStep';
import { useSettingsStore } from '../../stores/settings';
import { FinderSheetCloseContext, FinderSheetContext } from './FinderSheetContext';
import {
  beginSteppingFrame,
  clearSteppingTarget,
  holdSteppingKey,
  jumpTo,
  onEndStep,
  pulseStepping,
  publishSteppingTarget,
  useSteppingActivity,
} from './steppingActivity';
import { touchQuery, useMedia } from '../../ui/useMedia';
import { focusOnOpen } from '../../ui/focus';
import { useScaleFactor } from '../../ui/usePaneDivider';
import styles from './TooltipFinder.module.scss';
import { FinderPicker, overlayPartAttribute, type PickerSection } from './FinderPicker';
import {
  applyPlacement,
  followPlacement,
  placeAnchored,
  visibleArea,
} from '../../ui/anchorPlacement';
import { expectIcons } from '../../services/iconFiles';
import { afterPaint, FinderIcon } from './FinderIcon';
import { stepIcons } from './stepIcons';
import { useCategoryIcons } from './useCategoryIcons';
import {
  FinderField,
  FinderFrame,
  FinderHint,
  FinderListbox,
  FinderListButton,
  FinderOptionView,
  FinderVirtualRows,
} from './FinderView';
import { finderRowsWidth, useFinderPopupWidth } from './useFinderPopupWidth';
import {
  finderActiveIndex,
  finderWindow,
  retainedFinderRows as retainedRowLimit,
} from './finderWindow';
export { FinderOptionView } from './FinderView';
import { FinderMarkers } from './FinderMarkers';
import {
  markedRouteCategory,
  markedRowScope,
  markedScopeValue as scopeValue,
} from '../marks/finder';
import { FinderEntryMarks } from '../marks/FinderEntryMarks';
import type { MarkDisplay } from '../marks/finder';
import { useMarkedFinder } from '../marks/useMarkedFinder';
import { MarkedWorkThrough } from '../marks/queue';
import { useLeftQueue } from '../queue/useQueue';
import { FinderMarkGroup } from '../marks/FinderMarkGroup';
import { prepareFinderMarkers, rollupFinderMarkers, type MarkerIndex } from './finderMarkerState';
import { defaultLanguage } from '../tooltip/language';
import { WorkspaceLanguageContext } from '../tooltip/WorkspaceLanguage';
import { useAuthStore } from '../../stores/auth';
import { useUnsavedWork } from '../../stores/leaveGuard';
import { exoticArmourRowIcon } from './groupIcons';
import {
  clearStepStates,
  finishQueue,
  flushPassed,
  notePassed,
  pendingVisit,
  queueEdges,
  queueStepTarget,
  rememberStep,
  stepStateFor,
  useQueueStepper,
  type QueueStepper,
} from '../queue/worklistStepping';

const noIdentities: Record<string, GlobalIdentity> = {};

interface Row {
  global?: GlobalDefinition;
  hash: number;
  /** Row identity: the hash, or hash:group where a hash is listed under several groups. */
  key: string;
  /** The group the row is listed under ('' in a category without groups). */
  group: string;
  name: string;
  /** The perk an exotic armour entry opens, or the entry of a weapon/activity row in All scope. */
  perk?: string;
  /** Weapon entry kind (Frame, Perk, Catalyst, Part), shown before the hash. */
  kind?: string;
  /** Replaces the generic shared-perk mark on a grouped row: "also X" in a group, "shared" in All. */
  extra?: string;
  /** The entry's own name, for the two-line phone form of a grouped row. */
  entry?: string;
  /** The row sits in an All-scope list: committing it keeps the All scope. */
  all?: boolean;
  /**
   * The row needs no shared-perk mark: its name already lists several pieces, or every entry of
   * its category shares the same owners (sharesAllOwners).
   */
  listsPieces?: boolean;
  /** An Exotic Armor row's piece icon ('' = empty box); undefined = the item's own icon. */
  icon?: string;
  category: string;
}

const noItems: never[] = [];
const noMarkers: MarkerIndex = new Map();

/** The draft keys a finder row stands for: a global's own, or every variant of a tooltip. */
const draftKeysOf = (hash: number, global: string | undefined, data: EditorData): DraftKey[] =>
  global ? [global] : variantHashes(hash, data);

function FinderDraftIndicator({
  hash,
  global,
  data,
}: {
  hash: number;
  global?: string;
  data: EditorData;
}) {
  const dirty = useDraftStore((state) =>
    draftKeysOf(hash, global, data).some((key) => state.drafts[key]),
  );
  return dirty ? <span className={styles.draftDot} role="img" aria-label="Unsaved draft" /> : null;
}

interface FinderViewport {
  top: number;
  height: number;
}
function createFinderViewport() {
  let current: FinderViewport = { top: 0, height: 416 };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(update: FinderViewport | ((previous: FinderViewport) => FinderViewport)) {
      const next = typeof update === 'function' ? update(current) : update;
      if (next.top === current.top && next.height === current.height) return;
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

// Moving the highlight changes two rows, not every catalogue lookup and DOM subtree.
const FinderOption = memo(function FinderOption({
  row,
  index,
  id,
  current,
  active,
  data,
  markerIndex,
  marksIndex,
  source,
  allCategories,
  onActive,
  onCommit,
  total,
  virtual,
  rowHeight,
  twoLine,
  hashQuery,
}: {
  row: Row;
  index: number;
  id: string;
  current: boolean;
  active: boolean;
  data: EditorData;
  markerIndex: MarkerIndex;
  marksIndex: ReadonlyMap<number, readonly MarkDisplay[]>;
  source: ReturnType<typeof useCompendiumStore.getState>['data'];
  allCategories: boolean;
  onActive(index: number): void;
  onCommit: { current(row: Row): void };
  total: number;
  virtual: boolean;
  rowHeight: number;
  /** The phone sheet shows a grouped row as entry over "group · kind · hash". */
  twoLine: boolean;
  /** A digits-only search: rows whose hash it matches show the hash. */
  hashQuery: string;
}) {
  const globalContents = useGlobalHover(row.global, data);
  const item = itemFor(row.hash, data);
  const globalId = row.global?.id;
  const markerHashes = useMemo(
    () => draftKeysOf(row.hash, globalId, data),
    [row.hash, globalId, data],
  );
  const entryMarks = row.global ? undefined : marksIndex.get(row.hash);
  const shared = sharedPerkLabel(row.hash, data, source);
  const frames = frameGroupSize(row.hash, data);
  const enhanced = enhancedPairs(row.hash, data).length > 0;
  const stacked = twoLine && row.entry !== undefined;
  // The hash shows only when the search matched it (owner: the manifest id is not relevant here).
  const tail = [
    stacked && row.all && row.name,
    row.kind,
    hashQuery && String(row.hash).includes(hashQuery) && String(row.hash),
    row.extra,
    shared && !row.listsPieces && !row.group && 'shared perk',
    frames > 1 && `×${frames}`,
    item && allCategories && row.category,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <FinderOptionView
      id={id}
      index={index}
      current={current}
      active={active}
      total={total}
      virtual={virtual}
      rowHeight={rowHeight}
      twoLine={twoLine}
      stacked={stacked}
      title={globalContents ?? shared}
      global={Boolean(row.global)}
      grouped={row.group}
      name={(stacked ? row.entry : row.name) ?? ''}
      category={row.category}
      perk={row.perk}
      allCategories={allCategories}
      enhanced={enhanced}
      tail={tail}
      onActive={onActive}
      onCommit={() => onCommit.current(row)}
      icon={
        <FinderWorklistRow
          hash={row.hash}
          name={row.entry ?? row.name}
          global={Boolean(row.global)}
        >
          <FinderIcon icon={row.icon ?? item?.icon} />
        </FinderWorklistRow>
      }
      markers={
        <>
          <FinderMarkers hashes={markerHashes} flags={row.global ? 0 : markerIndex.get(row.hash)} />
          {!!entryMarks?.length && <FinderEntryMarks entries={entryMarks} />}
        </>
      }
    />
  );
});

interface FinderOptionsProps extends Omit<
  ComponentProps<typeof FinderOption>,
  'row' | 'index' | 'id' | 'current' | 'active' | 'total' | 'virtual'
> {
  rows: Row[];
  active: number;
  hash: number;
  /** The group of the open entry, so a hash listed twice marks only the one the route names. */
  group: string;
  base: string;
  query: string;
  viewportStore: ReturnType<typeof createFinderViewport>;
  listLayout: MutableRefObject<{ top: number } | null>;
  pointerHighlight: MutableRefObject<boolean>;
  revealedActive: MutableRefObject<number | null>;
}

// Native scrolling updates only this boundary. In particular, it must not
// reconcile every category option or the combobox on each window shift.
const FinderOptions = memo(function FinderOptions({
  rows,
  active,
  hash,
  group,
  base,
  query,
  viewportStore,
  listLayout,
  pointerHighlight,
  revealedActive,
  ...rowProps
}: FinderOptionsProps) {
  const viewport = useSyncExternalStore(
    viewportStore.subscribe,
    viewportStore.getSnapshot,
    viewportStore.getSnapshot,
  );
  const { rowHeight } = rowProps;
  const drawn = useRef({ start: 0, keys: [] as number[], next: 0 }).current;
  const option = (row: Row, index: number, key: string | number = row.key) => (
    <FinderOption
      {...rowProps}
      key={key}
      row={row}
      index={index}
      id={`${base}-o${row.key}`}
      current={row.hash === hash && (!row.group || row.group === group)}
      active={index === active}
      total={rows.length}
      virtual={rows.length > retainedRowLimit}
    />
  );
  if (rows.length <= retainedRowLimit) return <>{rows.map((row, index) => option(row, index))}</>;

  // The synchronous external-store subscription fills the destination on every
  // native scroll notification, including jumps larger than this buffer. Keep
  // half a viewport on either side without laying out several hidden screens.
  const initialIndex = query.trim()
    ? 0
    : Math.max(
        0,
        rows.findIndex((row) => row.hash === hash && (!row.group || row.group === group)),
      );
  const targetIndex = listLayout.current ? active : initialIndex;
  const targetTop = targetIndex * rowHeight;
  const baseTop = listLayout.current ? viewport.top : 0;
  const renderTop =
    !pointerHighlight.current && revealedActive.current !== active
      ? targetTop < baseTop
        ? targetTop
        : Math.max(baseTop, targetTop + rowHeight - viewport.height)
      : viewport.top;
  const { size, start, end } = finderWindow(rows.length, rowHeight, viewport.height, renderTop);
  // A row that stays keeps its key and is not touched. Downward, the rows that left come back
  // at the end. Upward that would make React put every other row in again, so those are new.
  // A jump past every drawn row fills all elements in place, and so does a list with new rows
  // (it is not measured yet).
  const moved = listLayout.current ? start - drawn.start : 0;
  const fresh = (count: number) => Array.from({ length: count }, () => drawn.next++);
  const kept = drawn.keys.slice(0, size);
  const keys = [...kept, ...fresh(size - kept.length)];
  if (moved > 0 && moved < size) keys.push(...keys.splice(0, moved));
  else if (moved < 0 && -moved < size) keys.unshift(...fresh(-moved));
  drawn.keys = keys.slice(0, size);
  drawn.start = start;
  const indexes = new Set(Array.from({ length: end - start }, (_, i) => start + i));
  if (rows[active]) indexes.add(active);
  return (
    <FinderVirtualRows height={rows.length * rowHeight}>
      {[...indexes]
        .sort((a, b) => a - b)
        .map((index) => option(rows[index], index, drawn.keys[index - start] ?? 'active'))}
    </FinderVirtualRows>
  );
});

const noRows: Row[] = [];
const noMarks: ReadonlyMap<number, readonly MarkDisplay[]> = new Map();
const plainRow = (item: CategorySection['items'][number], section: CategorySection): Row => ({
  hash: item.hash,
  key: entryKey(item.hash, item.global?.name ?? ''),
  group: item.global?.name ?? '',
  global: item.global,
  // The row names the piece and keeps the perk on the right, so a set's rows stay
  // tellable apart even where the name column truncates.
  name: item.piece ?? item.name,
  perk: item.perkName,
  listsPieces: (item.pieces ?? 1) > 1 || sharesAllOwners(section.items),
  icon: exoticArmourRowIcon(item),
  category: section.label,
});

/**
 * Rows of a grouped category: one weapon's (or activity's) entries, or every group's in All scope.
 * A group row leads with the entry; an All row leads with the group, the anchor of the alphabet,
 * and keeps the entry beside the hash. An entry listed under two weapons names the other one.
 */
function groupedRows(
  section: CategorySection,
  grouped: GroupedSection,
  scope: { all: boolean; group: string },
): Row[] {
  const entries = scope.all ? grouped.all : (grouped.byId.get(scope.group)?.entries ?? []);
  return entries.map((entry): Row => {
    const item = grouped.items.get(entry.hash)!;
    const owners = grouped.owners.get(entry.hash);
    const others = owners?.filter((group) => group.id !== entry.group).map((group) => group.label);
    const label = grouped.byId.get(entry.group)?.label ?? '';
    return {
      hash: entry.hash,
      key: entryKey(entry.hash, entry.group),
      group: entry.group,
      name: scope.all ? label : item.name,
      perk: scope.all ? item.name : undefined,
      kind: grouped.grouping === 'weapon' ? exoticWeaponKind(item) : undefined,
      extra: owners ? (scope.all ? 'shared' : `also ${others?.join(', ')}`) : undefined,
      entry: item.name,
      all: scope.all,
      category: section.label,
    };
  });
}

/**
 * The editor's finder: category, a searchable tooltip combobox (the selector itself) and the
 * position in the category. Typing filters, arrows move the highlighted option, Enter commits,
 * Escape restores the current item and its query and keeps focus. The highlighted option and
 * the selected (current) one are drawn differently. `bar` is the header form; `sheet` the phone
 * form, which adds Previous/Next because touch screens have no Shift+wheel.
 */
type FinderSelection = {
  sourceHash: number;
  targets: readonly Item[];
  excluded: ReadonlySet<number>;
  onSelect(hash: number): void;
  onDismiss(): void;
};

export function TooltipSelectionFinder({
  data,
  ...selection
}: FinderSelection & { data: EditorData }) {
  return <LoadedTooltipNavigation data={data} selection={selection} />;
}

const LoadedTooltipNavigation = memo(function LoadedTooltipNavigation({
  data,
  variant = 'bar',
  selection,
}: {
  data: EditorData;
  variant?: 'bar' | 'sheet';
  selection?: FinderSelection;
}) {
  const selecting = Boolean(selection);
  useLeftQueue(!selecting);
  const compendiumSource = useCompendiumStore((state) => state.data);
  const sheetOpen = useContext(FinderSheetContext);
  const closeSheet = useContext(FinderSheetCloseContext);
  // An association picker opens on Keywords, where most links start. A picker with no keyword
  // targets keeps the old all-categories search rather than opening on an empty category.
  const targets = selection?.targets;
  const hasKeywordTargets = Boolean(targets?.some((item) => item.categoryId === 'verbs'));
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [selectionScope, setSelectionScope] = useState({
    category: selecting && hasKeywordTargets ? 'verbs' : '',
    group: 'all',
  });
  const worklists = useFinderWorklists(open);
  const [active, setActive] = useState(0);
  const [draggingScrollbar, setDraggingScrollbar] = useState(false);
  const draggingScrollbarRef = useRef(false);
  const pointerHighlight = useRef(false);
  const hoverActive = useCallback((index: number) => {
    pointerHighlight.current = true;
    setActive(index);
  }, []);
  const [widenedCategories, setAllCategories] = useState(false);
  const allCategories =
    widenedCategories || Boolean(selecting && !selectionScope.category && query.trim());
  // Widens a weapon's (or an activity's) list to every group of the category.
  const [allGroups, setAllGroups] = useState(false);
  const swapWheel = useSettingsStore((state) => state.settings.finderWheel) === 'groups';
  const swapWheelRef = useRef(swapWheel);
  swapWheelRef.current = swapWheel;
  // Worklist stepping: with a Work-through queue active, the stepping gestures step the queue.
  const worklistStepping = useSettingsStore((state) => state.settings.worklistStepping);
  const worklistSteppingRef = useRef(worklistStepping);
  worklistSteppingRef.current = worklistStepping;
  // "q" + whether the queue can step back and forward; '' when the gestures step the list.
  const queueMode = useQueueStepper((state) => (worklistStepping ? queueEdges(state.current) : ''));
  const base = useId();
  const listId = `${base}-list`;
  const optionId = (row: Row) => `${base}-o${row.key}`;
  const finderLocation = useLocation();
  const globalRole = useAuthStore((state) => state.user?.role);
  const authLoading = useAuthStore((state) => state.loading);
  const canFindShowcase = !authLoading && globalRole === 'maintainer';
  const globalIdentities = useGlobalIdentities((state) =>
    globalsEnabled && globalRole ? state.identities : noIdentities,
  );
  /** The route in aggregate terms: `/globals/:id` reads as `/t/2?global=Name` (or 3). */
  const finderRoute = (path: string, search: string) =>
    (globalsEnabled && aggregateGlobalRoute(path, search, globalIdentities)) || {
      hash: Number(path.split('/')[2]),
      search,
    };
  /** A declaration's route: by stable ID once the globals catalogue knows it (globals on). */
  const declarationPath = (definition: GlobalDefinition, search: string) => {
    const id = globalsEnabled
      ? (definition.id ?? globalIdOf(globalIdentities, definition.kind, definition.name))
      : undefined;
    const lang = new URLSearchParams(search).get('lang');
    return id
      ? `/globals/${id}${lang ? `?lang=${encodeURIComponent(lang)}` : ''}`
      : globalPath(definition, search);
  };
  const catalogActive =
    !selecting &&
    (open ||
      new URLSearchParams(finderLocation.search).has('global') ||
      (globalsEnabled && globalEntryPath.test(finderLocation.pathname)));
  const aggregateDefinitions = useGlobalCatalog(data, catalogActive);
  const identitiesStatus = useGlobalIdentities((state) => (globalsEnabled ? state.status : 'idle'));
  const identitiesError = useGlobalIdentities((state) => (globalsEnabled ? state.error : ''));
  useEffect(() => {
    // Globals on: the finder lists authoritative entries, so load their catalogue when it is needed.
    if (
      import.meta.env.VITE_GLOBALS_ENABLED === '1' &&
      !authLoading &&
      globalRole &&
      catalogActive &&
      useGlobalIdentities.getState().status === 'idle'
    )
      void import('../../stores/globalEntries').then((module) => module.loadGlobalIdentities());
  }, [catalogActive, authLoading, globalRole]);
  // Authoritative entries include new and renamed definitions of every global kind.
  const globalDefinitions = useMemo(
    () =>
      selecting || (globalsEnabled && !globalRole)
        ? []
        : globalsEnabled
          ? identityDefinitions(globalIdentities)
          : aggregateDefinitions,
    [aggregateDefinitions, globalIdentities, globalRole, selecting],
  );
  const baseGroups = useMemo(
    () =>
      navigationGroups(
        data,
        '',
        globalDefinitions,
        !selecting && globalsEnabled && !!globalRole,
        !selecting && canFindShowcase,
        targets,
      ),
    [data, globalDefinitions, globalRole, selecting, canFindShowcase, targets],
  );
  const baseFound = useMemo(
    () =>
      query.trim()
        ? navigationGroups(
            data,
            query,
            globalDefinitions,
            false,
            !selecting && canFindShowcase,
            targets,
          )
        : baseGroups,
    [data, baseGroups, query, globalDefinitions, selecting, canFindShowcase, targets],
  );
  const marked = useMarkedFinder(
    selecting ? noItems : baseGroups,
    selecting ? noItems : baseFound,
    selecting ? '' : query,
    selecting ? '' : finderLocation.search,
  );
  const groups = selecting ? baseGroups : marked.groups;
  const found = selecting ? baseFound : marked.found;
  const marksIndex = selecting ? noMarks : marked.marksIndex;
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const rememberedLanguage = useContext(WorkspaceLanguageContext)?.[0];
  const language = defaultLanguage(user, new URLSearchParams(location.search), rememberedLanguage);
  const [preparedMarkers, setPreparedMarkers] = useState<{
    data: EditorData;
    source: typeof compendiumSource;
    language: typeof language;
    index: MarkerIndex;
  }>();
  useEffect(() => {
    if (selecting) return;
    let cancelled = false;
    void prepareFinderMarkers(data, compendiumSource, language).then((index) => {
      if (!cancelled) setPreparedMarkers({ data, source: compendiumSource, language, index });
    });
    return () => {
      cancelled = true;
    };
  }, [data, compendiumSource, language, selecting]);
  const markerIndex =
    preparedMarkers?.data === data &&
    preparedMarkers.source === compendiumSource &&
    preparedMarkers.language === language
      ? preparedMarkers.index
      : noMarkers;
  const urgentTarget = useSteppingActivity((state) => state.target);
  const route = finderRoute(
    urgentTarget?.split('?')[0] ?? location.pathname,
    urgentTarget ? (urgentTarget.split('?')[1] ?? '') : location.search,
  );
  const hash = selection?.sourceHash ?? route.hash;
  const routeSearch = route.search;
  const sections = useMemo(() => groups.flatMap((group) => group.sections), [groups]);
  const globalName = new URLSearchParams(routeSearch).get('global');
  const selectedGlobal = globalDefinitions.find(
    (entry) => entry.hash === hash && entry.name === globalName,
  );
  const selectedCategory =
    sections.find(
      (category) =>
        category.id ===
        ((selecting
          ? selectionScope.category || undefined
          : markedRouteCategory(hash, routeSearch, sections)) ??
          (globalsEnabled && (hash === 1 || hash === 2 || hash === 3)
            ? `globals-${hash === 1 ? 'exports' : hash === 2 ? 'variables' : 'titles'}`
            : selectedGlobal
              ? `globals-${selectedGlobal.kind}`
              : finderCategoryId(classifiedCategory(itemFor(hash, data), data)?.id ?? ''))),
    ) ?? sections[0];
  const items = selectedCategory?.items ?? noItems;
  const grouped = useMemo(
    () => (selectedCategory ? groupedSection(selectedCategory, data) : undefined),
    [selectedCategory, data],
  );
  const groupedRef = useRef(grouped);
  groupedRef.current = grouped;
  // A category without groups lists its items as entries of no group.
  const plain = useMemo(() => {
    const list: Entry[] =
      selecting || grouped
        ? []
        : items.map((item) => ({ hash: item.hash, group: item.global?.name ?? '' }));
    return { list, index: new Map(list.map((entry, i) => [keyOf(entry), i])) };
  }, [grouped, items, selecting]);
  /** The scope and group of a route: from `?g=`, else the item's first owner. */
  const placeOf = (itemHash: number, search: string) => {
    if (!grouped)
      return {
        all: false,
        group: selectedCategory?.id.startsWith('globals-')
          ? (new URLSearchParams(search).get('global') ?? '')
          : '',
      };
    const param = search ? new URLSearchParams(search).get('g') : null;
    return resolvePlace(parseScope(param), itemHash, grouped.firstGroup, (h, g) =>
      grouped.allIndex.has(entryKey(h, g)),
    );
  };
  /** The entries a scope steps through, and where each sits. */
  const scopeLists = (all: boolean, group: string) => {
    if (!grouped) return plain;
    const own = all ? undefined : grouped.byId.get(group);
    return own
      ? { list: own.entries, index: own.index }
      : { list: grouped.all, index: grouped.allIndex };
  };
  const place = selecting
    ? { all: selectionScope.group === 'all', group: selectionScope.group }
    : placeOf(hash, routeSearch);
  const scope = scopeLists(place.all, place.group);
  const entry: Entry = { hash, group: place.group };
  const position = categoryPosition(entry, scope.list, scope.index);
  useCategoryIcons(data, sections, selectedCategory);
  useEffect(() => {
    if (selecting || queueMode || !position.index || selectedCategory?.id.startsWith('globals-'))
      return;
    let active = true;
    afterPaint(() => {
      if (active)
        expectIcons(stepIcons(data, scope.list, position.index - 1, grouped, place.group));
    });
    return () => {
      active = false;
    };
  }, [
    data,
    scope.list,
    position.index,
    grouped,
    place.group,
    queueMode,
    selectedCategory?.id,
    selecting,
  ]);
  const current = useRef({
    pathname: location.pathname,
    search: location.search,
    state: location.state as unknown,
    key: location.key,
  });
  current.current = {
    pathname: location.pathname,
    search: location.search,
    state: location.state as unknown,
    key: location.key,
  };
  // Stepping lands plain paths; a route a worklist gesture stepped to keeps its queue visit in the
  // history entry's state. The first route of a gesture adds its history entry (stepping.replaces).
  // Landings flush; the end of a gesture, which says itself whether to replace, does not.
  const go = (target: string, replace?: boolean) => {
    if (`${current.current.pathname}${current.current.search}` === target) return;
    navigateRef.current(target, {
      replace: replace ?? stepping.replaces(),
      flushSync: replace === undefined,
      state: stepStateFor(target)?.state,
    });
  };
  const goRef = useRef(go);
  goRef.current = go;
  const field = useRef<HTMLInputElement>(null);
  // The association picker focuses its search on a desktop; on a touch screen the field waits
  // for a tap, so opening Add does not bring the keyboard up.
  useLayoutEffect(() => {
    if (selecting) focusOnOpen(field.current, undefined, { preventScroll: true });
  }, [selecting]);
  useWorkspaceShortcutOwner(field, open && (variant !== 'sheet' || sheetOpen));
  const list = useRef<HTMLUListElement>(null);
  const listObserver = useRef<ResizeObserver | null>(null);
  const revealedActive = useRef<number | null>(null);
  const listLayout = useRef<{ element: HTMLUListElement; top: number; height: number } | null>(
    null,
  );
  const revealActive = useRef<() => void>(() => undefined);
  const scale = useScaleFactor();
  const touchRows = useMedia(touchQuery);
  const touchSize = useSettingsStore((state) => state.device.touchSize);
  // Matches the fixed CSS row geometry at every interface scale, even when a grouped
  // touch row has two lines. Scroll handlers never need to measure a row.
  // Compact is 2.25rem (follows the scale both ways); Large is max(44px, 2.75rem).
  const tap = touchSize === 'large' ? Math.max(44, 44 * scale) : 36 * scale;
  const rowHeight = Math.round((touchRows ? tap : 28 * scale) * 64) / 64;
  const [viewportStore] = useState(createFinderViewport);
  const setViewport = viewportStore.set;
  const root = useRef<HTMLDivElement>(null);
  const selectionPopup = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const leftState = useRef<unknown>(null);
  const goingBack = useRef<ReturnType<typeof setTimeout>>();
  const [stepping] = useState(() =>
    createStepping(
      (target, options) => {
        if (!options.flushSync) return goRef.current(target, options.replace);
        flushSync(() => publishSteppingTarget(target, landNewest, resumeNewest));
        // Identity lands now; route work waits when the document is deferred.
        // A free frame resumes only the newest target.
        if (!useSteppingActivity.getState().deferWorkspace) resumeNewest();
      },
      typeof requestAnimationFrame === 'function'
        ? {
            request: (run) =>
              requestAnimationFrame(() => {
                const finish = beginSteppingFrame();
                try {
                  run();
                } finally {
                  finish();
                }
              }),
            cancel: (id) => cancelAnimationFrame(id),
            end: (committed) => {
              flushPassed();
              clearSteppingTarget(committed);
            },
            allow: () => {
              if (!workspaceShortcutsBlocked(new Event('stepping'))) return true;
              // Phone Previous/Next deliberately belong to the finder sheet itself.
              const sheet =
                variant === 'sheet' ? root.current?.closest('[data-shell-overlay]') : null;
              return (
                Boolean(sheet) &&
                [...workspaceShortcutOwners()].every((owner) => sheet!.contains(owner))
              );
            },
          }
        : undefined,
      // Only where both entries are the same: a list step back onto a queue's item is not. Back
      // closes a dialog (the phone's finder, Settings, Worklists), so an open one is waited for.
      () => {
        const { key } = current.current;
        const back = () => {
          if (
            stepping.target ||
            current.current.key !== key ||
            JSON.stringify(leftState.current) !== JSON.stringify(current.current.state ?? null)
          )
            return;
          if (
            workspaceShortcutsBlocked(new Event('stepping')) ||
            document.querySelector('[role="dialog"]:not([hidden] *)')
          )
            goingBack.current = setTimeout(back, 1000);
          else navigateRef.current(-1);
        };
        back();
      },
    ),
  );
  const landNewest = useCallback(() => {
    if (stepping.target) stepping.flush((target) => goRef.current(target));
    else {
      const target = useSteppingActivity.getState().target;
      if (target) goRef.current(target);
    }
  }, [stepping]);
  const resumeNewest = useCallback(() => {
    const target = stepping.target ?? useSteppingActivity.getState().target;
    if (target) goRef.current(target);
  }, [stepping]);
  const [wheelStepper] = useState(createWheelStepper);
  const step = useRef<(direction: number) => boolean>(() => false);
  const stepGroup = useRef<(direction: number) => boolean>(() => false);
  const canStep = useRef<(direction: number, kind: 'entry' | 'group') => boolean>(() => false);
  const stepLocation = () => {
    const pending = (stepping.target ?? useSteppingActivity.getState().target)?.split('?');
    return pending
      ? { pathname: pending[0], search: pending[1] ? `?${pending[1]}` : '' }
      : current.current;
  };
  const stepAt = () => {
    const where = stepLocation();
    const route = finderRoute(where.pathname, where.search);
    return { where, hash: route.hash, ...placeOf(route.hash, route.search) };
  };
  /**
   * Moves to `target` unless there is none (the scope's end). `state` is the
   * queue visit of a worklist step.
   */
  const stepTo = (target: StepTarget | undefined, state?: unknown) => {
    if (!target) {
      // A free-spin gesture can reach the category boundary long before its wheel
      // packets stop. Keep pending panel work cancelled until the input rests.
      if (useSteppingActivity.getState().active) pulseStepping();
      return false;
    }
    if (!stepping.target && useSteppingActivity.getState().target === undefined) clearStepStates();
    if (!stepping.target) leftState.current = current.current.state ?? null;
    rememberStep(target.to.path, state);
    stepping.step(target.from, target.to.path);
    pulseStepping(landNewest, resumeNewest);
    return true;
  };
  const scopeRoute = (entry: Entry, all: boolean, search: string) =>
    selectedCategory?.id.startsWith('globals-')
      ? declarationPath(
          globalDefinitions.find(
            (definition) => definition.hash === entry.hash && definition.name === entry.group,
          )!,
          search,
        )
      : tooltipPath(
          entry.hash,
          search,
          (grouped && scopeValue(entry, all, grouped.firstGroup)) || null,
        );
  /** The stepping key being handled is an auto-repeat (the key is held). */
  const keyRepeat = useRef(false);
  const queueStepper = () =>
    worklistSteppingRef.current ? useQueueStepper.getState().current : null;
  /** The queue item a gesture is on: its newest pending step, else the route's own. */
  const queueKey = (stepper: QueueStepper) => {
    const pending = pendingVisit(stepping.target ?? useSteppingActivity.getState().target);
    return pending?.id === stepper.queue.id ? pending.key : stepper.visit.key;
  };
  const queueTarget = (stepper: QueueStepper, direction: number) => {
    const key = queueKey(stepper);
    const found = queueStepTarget(stepper, key, direction);
    // Next past the last item ends the queue, but only as a fresh gesture on the route's own item:
    // a spin or a held key (its repeats, even after the history commit) stops on the last item.
    if (
      found?.kind === 'finish' &&
      (key !== stepper.visit.key ||
        keyRepeat.current ||
        stepping.target ||
        useSteppingActivity.getState().active)
    )
      return undefined;
    return found;
  };
  const stepQueue = (stepper: QueueStepper, direction: number) => {
    const found = queueTarget(stepper, direction);
    if (found?.kind === 'finish') {
      finishQueue(stepper, stepper.visit.key);
      return true;
    }
    const key = queueKey(stepper);
    const where = stepLocation();
    const moved = stepTo(
      found && stepRoute(where, { hash: found.item.hash, group: '' }, found.path),
      found?.state,
    );
    if (moved && direction > 0) notePassed(stepper.queue.id, key);
    return moved;
  };
  step.current = (direction) => {
    const stepper = queueStepper();
    if (stepper) return stepQueue(stepper, direction);
    const at = stepAt();
    const { list, index } = scopeLists(at.all, at.group);
    return stepTo(
      stepTarget(at.where, direction, list, index, { hash: at.hash, group: at.group }, (next) =>
        scopeRoute(next, at.all, at.where.search),
      ),
    );
  };
  /** The neighbouring group's first entry; in a group scope that changes the scope. */
  const groupTarget = (direction: number) => {
    const at = stepAt();
    const index = grouped?.groupIndex.get(at.group);
    const next = index === undefined ? undefined : grouped?.groups[index + direction];
    return { at, first: next?.entries[0] };
  };
  stepGroup.current = (direction) => {
    // A queue has no groups: every stepping gesture steps its items.
    const stepper = queueStepper();
    if (stepper) return stepQueue(stepper, direction);
    const { at, first } = groupTarget(direction);
    return stepTo(first && stepRoute(at.where, first, scopeRoute(first, at.all, at.where.search)));
  };
  canStep.current = (direction, kind) => {
    const stepper = queueStepper();
    if (stepper) return queueTarget(stepper, direction) !== undefined;
    if (kind === 'group') return groupTarget(direction).first !== undefined;
    const at = stepAt();
    const { list, index } = scopeLists(at.all, at.group);
    const found = index.get(entryKey(at.hash, at.group));
    return found !== undefined && list[found + direction] !== undefined;
  };

  // The list: the current category by default (a weapon's or an activity's entries in a group
  // scope), every category on request. Only an open list needs rows.
  const excluded = selection?.excluded;
  const searching = Boolean(query.trim());
  const { rows, reach } = useMemo((): { rows: Row[]; reach?: 'groups' | 'categories' } => {
    if (!open) return { rows: noRows };
    const all = found.flatMap((group) => group.sections);
    const list = (everyGroup: boolean, everyCategory: boolean) => {
      const listed =
        everyCategory || !selectedCategory
          ? all
          : all.filter((section) => section.id === selectedCategory.id);
      const rows = listed.flatMap((section) => {
        const grouping = groupedSection(section, data);
        if (!grouping) return section.items.map((item) => plainRow(item, section));
        const own = section.id === selectedCategory?.id && !everyCategory;
        const narrow = own && !everyGroup;
        return groupedRows(section, grouping, { all: !narrow, group: place.group });
      });
      return excluded ? rows.filter((row) => !excluded.has(row.hash)) : rows;
    };
    const everyGroup = allGroups || place.all;
    const own = list(everyGroup, allCategories);
    if (own.length || !searching || allCategories) return { rows: own };
    // Nothing where the search looked: the whole category, then every category. Worked out from
    // the words alone, so the normal list is back as soon as they match there again.
    if (grouped && !everyGroup) {
      const groups = list(true, false);
      if (groups.length) return { rows: groups, reach: 'groups' };
    }
    const everywhere = list(true, true);
    return everywhere.length ? { rows: everywhere, reach: 'categories' } : { rows: noRows };
  }, [
    open,
    found,
    searching,
    allCategories,
    allGroups,
    selectedCategory,
    grouped,
    data,
    place.all,
    place.group,
    excluded,
  ]);
  const showCategories = allCategories || reach === 'categories';
  const currentItem =
    hash === showcaseTooltipHash && !canFindShowcase ? undefined : itemFor(hash, data);
  const currentLabel = selectedGlobal?.name ?? (currentItem ? listName(currentItem, data) : '');
  const currentIcon =
    !open && !selectedCategory?.id.startsWith('globals-') && currentItem
      ? (exoticArmourRowIcon(currentItem) ?? currentItem.icon)
      : undefined;
  const sharedLabel = sharedPerkLabel(hash, data, compendiumSource);
  revealActive.current = () => {
    const layout = listLayout.current;
    if (!layout || pointerHighlight.current || !rows[active]) return;
    const top = active * rowHeight;
    // A list shorter than one row (a phone at a large scale with the keyboard up) keeps the
    // row's top, its name, in view.
    const next =
      top < layout.top || rowHeight > layout.height
        ? top
        : Math.max(layout.top, top + rowHeight - layout.height);
    if (next !== layout.top) {
      layout.element.scrollTop = next;
      layout.top = next;
    }
    revealedActive.current = active;
    if (rows.length > retainedRowLimit) {
      const bucket = Math.floor(layout.top / rowHeight) * rowHeight;
      setViewport({ top: bucket, height: layout.height });
    }
  };
  useLayoutEffect(() => {
    const element = list.current;
    listLayout.current = null;
    revealedActive.current = null;
    if (!open || !element) return;
    let height = 416;
    let lastTop = -1;
    const scroll = () => {
      if (listLayout.current) listLayout.current.top = element.scrollTop;
      if (rows.length <= retainedRowLimit) return;
      // Fill at every row boundary, before paint, without reading row geometry.
      const top = Math.floor(element.scrollTop / rowHeight) * rowHeight;
      if (top === lastTop) return;
      lastTop = top;
      setViewport({ top, height });
    };
    const measure = ([entry]: ResizeObserverEntry[]) => {
      // The observer already has the laid-out content box. Reading clientHeight
      // here (or on mount) flushes the newly opened finder before it can paint.
      height = entry.contentRect.height;
      listLayout.current = { element, top: element.scrollTop, height };
      // Land on already-laid-out rows before paint. Initial windowing is based
      // on the selected row, so this does not mount a distant second window.
      revealActive.current();
      lastTop = Math.floor(listLayout.current.top / rowHeight) * rowHeight;
    };
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    listObserver.current = observer ?? null;
    observer?.observe(element);
    if (!observer) listLayout.current = { element, top: 0, height };
    element.addEventListener('scroll', scroll, { passive: true });
    return () => {
      observer?.disconnect();
      listObserver.current = null;
      element.removeEventListener('scroll', scroll);
      if (listLayout.current?.element === element) listLayout.current = null;
    };
  }, [open, rows, rowHeight, setViewport]);

  useLayoutEffect(() => {
    if (!open) return;
    const finish = () => {
      if (!draggingScrollbarRef.current) return;
      const element = list.current;
      // Restore windowing around the landed viewport in the same update that
      // removes the drag surface, so no intermediate spacer can become visible.
      if (element)
        setViewport({
          top: Math.floor(element.scrollTop / rowHeight) * rowHeight,
          height: viewportStore.getSnapshot().height,
        });
      draggingScrollbarRef.current = false;
      setDraggingScrollbar(false);
    };
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', finish);
      finish();
    };
  }, [open, rowHeight, setViewport, viewportStore]);

  // A new route, or leaving the field, restores the current item and an empty query.
  const restore = useCallback(() => {
    setOpen(false);
    setQuery('');
    setAllCategories(false);
    setAllGroups(false);
  }, []);
  const sheet = variant === 'sheet';
  useEffect(() => {
    if (!open || sheet) return;
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !root.current?.contains(target) &&
        !selectionPopup.current?.contains(target) &&
        !(target instanceof Element ? target : target.parentElement)?.closest(
          `[${overlayPartAttribute}]`,
        )
      )
        restore();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, sheet, restore]);
  // The open phone finder keeps its list: a new category, group, or Previous/Next shows the new
  // place in it (the highlight follows below).
  const keepListRef = useRef(false);
  keepListRef.current = variant === 'sheet' && sheetOpen;
  useEffect(() => {
    if (selecting) return;
    if (!keepListRef.current) setOpen(false);
    setQuery('');
    setAllCategories(false);
    setAllGroups(false);
  }, [location.pathname, selecting]);
  // The phone sheet shows the list as soon as it opens, and starts clean when it closes.
  useEffect(() => {
    if (variant !== 'sheet') return;
    if (sheetOpen) setOpen(true);
    else {
      setOpen(false);
      setQuery('');
      setAllCategories(false);
      setAllGroups(false);
    }
  }, [variant, sheetOpen]);
  useEffect(() => {
    if (selecting) return;
    const returned = (
      location.state as { workThroughReturn?: { type?: unknown; query?: unknown } } | null
    )?.workThroughReturn;
    if (typeof returned?.type !== 'string' || typeof returned.query !== 'string') return;
    setQuery(returned.query);
    setOpen(true);
  }, [location.key, location.state, selecting]);
  const sheetPlace = selecting
    ? `${selectedCategory?.id}:${place.group}`
    : variant === 'sheet'
      ? `${hash}:${place.group}`
      : '';
  useLayoutEffect(() => {
    if (!open) return;
    pointerHighlight.current = false;
    const index = rows.findIndex(
      (row) => row.hash === hash && (!row.group || row.group === place.group),
    );
    setActive(query.trim() ? 0 : Math.max(0, index));
    // Only a new query, scope or opening resets the highlight; route changes close the list
    // (the open phone finder keeps it, and its highlight moves to the new item).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, allCategories, allGroups, sheetPlace, excluded]);
  useLayoutEffect(() => {
    if (!open || pointerHighlight.current) return;
    const element = list.current;
    if (!element || !rows[active]) return;
    // Let layout finish for the prefilled destination before changing scrollTop.
    // Re-observing schedules a fresh delivery even when the box size is unchanged.
    const observer = listObserver.current;
    if (observer) {
      observer.disconnect();
      observer.observe(element);
    } else revealActive.current();
  }, [open, active, rows, rowHeight]);

  useLayoutEffect(() => {
    // A finder list owns wheel interaction while open. Remove the global
    // cancelable listener entirely so its native scrolling stays compositor-led.
    if (open || selecting) return;
    const shiftWheel = (event: WheelEvent) => {
      const wheel = wheelStep(event, {
        swap: swapWheelRef.current,
        grouped: Boolean(groupedRef.current),
      });
      if (!wheel || workspaceShortcutsBlocked(event)) return;
      // The gesture still belongs to stepping at either end of the scope.
      // Letting its default horizontal overscroll escape can navigate Back.
      event.preventDefault();
      if (!canStep.current(wheel.direction, wheel.kind)) {
        // At the boundary the remaining packets still belong to the same gesture.
        // Keep the workspace idle until that physical gesture actually stops.
        if (useSteppingActivity.getState().active) pulseStepping();
        return;
      }
      const stepDirection = wheelStepper.feed(event, event.timeStamp);
      if (stepDirection) (wheel.kind === 'group' ? stepGroup : step).current(stepDirection);
    };
    window.addEventListener('wheel', shiftWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', shiftWheel, true);
  }, [open, wheelStepper, selecting]);

  useEffect(() => {
    const element = field.current;
    if (!element || selecting) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // An open list scrolls itself; the wheel steps only over the closed field.
      if (openRef.current) return;
      event.preventDefault();
      const direction = wheelStepper.feed(event, event.timeStamp);
      if (direction) step.current(direction);
    };
    const pop = () => stepping.cancel();
    const change = (event: Event) => {
      if (event.target instanceof HTMLSelectElement) stepping.commit();
    };
    const explicit = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      if (event.target instanceof Element && event.target.closest('a[href]')) stepping.commit();
    };
    // A step the leave guard stopped is over: its history timer must not try it again later.
    const stopWatching = useUnsavedWork.subscribe((state, before) => {
      if (state.stopped !== before.stopped) stepping.cancel();
    });
    element.addEventListener('wheel', wheel, { passive: false });
    const stopEnding = onEndStep(stepping.commit);
    window.addEventListener('popstate', pop);
    document.addEventListener('click', explicit, true);
    document.addEventListener('change', change, true);
    return () => {
      element.removeEventListener('wheel', wheel);
      window.removeEventListener('popstate', pop);
      document.removeEventListener('click', explicit, true);
      document.removeEventListener('change', change, true);
      stopWatching();
      stopEnding();
      stepping.cancel();
      clearTimeout(goingBack.current);
    };
  }, [stepping, wheelStepper, selecting]);

  // A horizontal swipe on the phone header's finder trigger steps like the sheet's
  // Previous/Next row (the same `step`, queue override included). A tap still opens the sheet:
  // the click a lifted swipe leaves behind is swallowed so the keyboard never opens.
  useEffect(() => {
    if (variant !== 'sheet' || sheetOpen) return;
    let start: { x: number; y: number; time: number; pointer: number } | undefined;
    // A swipe's lift still fires a click. Only that click is swallowed; the next press is a new
    // gesture (a tap), so it clears the flag.
    let swallow = false;
    const down = (event: PointerEvent) => {
      swallow = false;
      // Any new pointer (including a second touch finger) cancels an in-flight swipe.
      start = undefined;
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      if (workspaceShortcutsBlocked(event)) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('[data-tooltip-finder]')) return;
      start = {
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        pointer: event.pointerId,
      };
    };
    const up = (event: PointerEvent) => {
      const from = start;
      start = undefined;
      if (!from || from.pointer !== event.pointerId) return;
      if (workspaceShortcutsBlocked(event)) return;
      const direction = swipeStep(
        from,
        { x: event.clientX, y: event.clientY, time: event.timeStamp },
        window.innerWidth,
      );
      if (!direction) return;
      swallow = true;
      step.current(direction);
    };
    const cancel = () => {
      start = undefined;
    };
    const click = (event: MouseEvent) => {
      if (!swallow) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('[data-tooltip-finder]')) return;
      swallow = false;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('click', click, true);
    };
  }, [variant, sheetOpen]);

  function choose(target: number, scopeParam?: string | null, global?: GlobalDefinition) {
    const path = global
      ? declarationPath(global, location.search)
      : tooltipPath(target, location.search, scopeParam);
    jumpTo(path, () => navigate(path, { flushSync: true }));
  }
  function commit(row: Row | undefined) {
    if (!row) return;
    if (selection) {
      selection.onSelect(row.hash);
      // The field stays for the next one, empty and with its list closed.
      restore();
      // Desktop returns to the search; a touch screen keeps the keyboard down after a choice.
      focusOnOpen(field.current, undefined, { preventScroll: true });
      return;
    }
    restore();
    // On the phone the chosen row opens its item and the sheet closes.
    // A row of an All list keeps the All scope; a weapon's own rows keep the weapon's.
    const scopeParam =
      markedRowScope(row) ??
      (grouped && row.group
        ? (scopeValue({ hash: row.hash, group: row.group }, Boolean(row.all), grouped.firstGroup) ??
          null)
        : null);
    if (variant === 'sheet') closeSheet?.();
    choose(row.hash, scopeParam, row.global);
  }
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  const heldKey = useRef<{ key: string; release(): void }>();
  const releaseKey = useCallback(() => {
    heldKey.current?.release();
    heldKey.current = undefined;
  }, []);
  useEffect(() => releaseKey, [releaseKey]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (!selecting && finderWorklistKey(event, worklists, open, rows[active])) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(event.key))
      pointerHighlight.current = false;
    if (event.key === 'Escape') {
      if (!open && !query && !selection) return;
      // Restore the current item and its query; the focus stays in the field.
      event.preventDefault();
      event.stopPropagation();
      if (selection && !open && !query) selection.onDismiss();
      else restore();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) {
      if (event.altKey && event.key === 'ArrowDown') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === 'F4') {
      event.preventDefault();
      setOpen((value) => !value);
      return;
    }
    if (!open) {
      if (selecting) {
        // Enter adds; on an empty field there is nothing to add yet.
        if (['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) event.preventDefault();
        if (event.key === 'ArrowDown') setOpen(true);
        return;
      }
      const paging =
        (event.key === 'PageDown' || event.key === 'PageUp') && (grouped || queueMode !== '');
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || paging) {
        // Closed, the arrows keep stepping through the category, as the dropdown always did;
        // PageUp/PageDown step the weapons or activities.
        event.preventDefault();
        if (!event.shiftKey) {
          const direction = event.key === 'ArrowDown' || event.key === 'PageDown' ? 1 : -1;
          keyRepeat.current = event.repeat;
          let moved: boolean;
          try {
            moved = (paging ? stepGroup : step).current(direction);
          } finally {
            keyRepeat.current = false;
          }
          if (
            (moved || useSteppingActivity.getState().active) &&
            (!event.repeat || heldKey.current?.key !== event.key)
          ) {
            // Replace even an old, already released latch: keyup/blur may have
            // ended it without another React render.
            const previous = heldKey.current;
            const release = holdSteppingKey(event.key);
            previous?.release();
            heldKey.current = { key: event.key, release };
          }
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    const page = Math.max(1, Math.floor((listLayout.current?.height ?? 416) / rowHeight));
    const next = (value: number) =>
      finderActiveIndex(event.key, value, rows.length, page, Boolean(query) || event.shiftKey);
    if (next(active) !== undefined) {
      event.preventDefault();
      setActive((value) => next(value) ?? value);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commit(rows[active]);
    }
  };

  const trimmed = query.trim();
  // A weapon's (or an activity's) own list; widening shows every group of the category.
  const narrowed = Boolean(grouped) && !place.all && !allGroups && !allCategories;
  // What a search that had to look further says above its rows.
  const searched = [narrowed && grouped?.byId.get(place.group)?.label];
  if (reach === 'categories') searched.push(selectedCategory?.label);
  const reachNote =
    reach &&
    `Nothing ${selecting ? 'to add ' : ''}in ${searched.filter(Boolean).join(' or ')}. From ${
      reach === 'groups' ? grouped?.allLabel.toLowerCase() : 'all categories'
    }:`;
  const widenGroups = grouped && narrowed ? `Search ${grouped.allLabel.toLowerCase()}` : undefined;
  const hashQuery = /^\d+$/.test(trimmed) ? trimmed : '';
  // The header list widens to show its rows whole, up to the viewport: about the width the
  // longest row needs (estimated, as long lists render only the rows in view), never narrower
  // within one opening, so typing does not make it jump. It is sized when the list opens and when
  // its scope changes (category, group, all groups, all categories, or the query emptying), never
  // per keystroke: rows a query filters out of a scope are never wider than the scope's.
  // Rows of a wider search than the list's own scope keep its width too: they come while typing.
  const estimateWidth = () =>
    finderRowsWidth(
      reach ? noRows : rows,
      (row) => row.name.length,
      (row) =>
        (row.perk?.length ?? 0) +
        (row.kind?.length ?? 0) +
        (row.extra?.length ?? 0) +
        (showCategories ? row.category.length : 0),
    );
  useFinderPopupWidth(
    root,
    open && !selecting && variant === 'bar',
    [selectedCategory?.id, place.group, place.all, allGroups, allCategories, !trimmed].join(':'),
    estimateWidth,
  );
  const emptyQuery = !trimmed;
  const selectionWidth = useRef(estimateWidth);
  selectionWidth.current = estimateWidth;
  useLayoutEffect(() => {
    if (!selecting || !open) return;
    const place = () => {
      const popup = selectionPopup.current;
      const input = field.current;
      if (!popup || !input) return;
      const trigger = input.getBoundingClientRect();
      const top = root.current?.parentElement?.getBoundingClientRect().top ?? trigger.top;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const area = visibleArea();
      const cap = Math.min(0.6 * area.layoutHeight, 26 * rem);
      const placed = placeAnchored({
        trigger: { left: trigger.left, right: trigger.right, top, bottom: trigger.bottom },
        area,
        width: Math.max(trigger.width, 30 * rem, selectionWidth.current() * rem),
        // Room for the longest list, not for these rows: typing must not move it to the other side.
        height: cap,
        gap: 2,
      });
      applyPlacement(popup, { ...placed, maxHeight: Math.min(placed.maxHeight, cap) });
    };
    place();
    return followPlacement(() => selectionPopup.current, place);
  }, [selecting, open, allCategories, sheetPlace, allGroups, emptyQuery, scale]);
  const listContents = open && (
    <FinderWorklistScope
      controller={worklists}
      enabled={!selecting}
      className={styles.popup}
      data-variant={selecting ? 'selection' : variant}
    >
      {!selecting && variant === 'bar' && (
        <FinderMarkGroup
          grouped={grouped}
          hash={hash}
          group={place.group}
          all={place.all}
          choose={chooseRef.current}
        />
      )}
      {!selecting && variant === 'bar' && (
        <MarkedWorkThrough
          data={data}
          group={place.group}
          all={place.all}
          query={query}
          onStart={restore}
        />
      )}
      {reachNote && <p className={styles.reach}>{reachNote}</p>}
      <FinderListbox
        listRef={list}
        id={listId}
        count={rows.length}
        rowHeight={rowHeight}
        draggingScrollbar={draggingScrollbar}
        onPointerDown={(event) => {
          const element = event.currentTarget;
          if (
            event.button === 0 &&
            event.target === element &&
            event.nativeEvent.offsetX >= element.clientWidth
          ) {
            // Bounded lists are already laid out; larger lists synchronously
            // fill a smaller window as the native scrollbar moves.
            pointerHighlight.current = true;
            draggingScrollbarRef.current = true;
            setDraggingScrollbar(true);
          }
        }}
      >
        <FinderOptions
          rows={rows}
          active={active}
          hash={hash}
          group={place.group}
          base={base}
          query={query}
          viewportStore={viewportStore}
          listLayout={listLayout}
          pointerHighlight={pointerHighlight}
          revealedActive={revealedActive}
          data={data}
          markerIndex={markerIndex}
          marksIndex={marksIndex}
          source={compendiumSource}
          allCategories={showCategories}
          onActive={hoverActive}
          onCommit={commitRef}
          rowHeight={rowHeight}
          twoLine={touchRows}
          hashQuery={hashQuery}
        />
      </FinderListbox>
      <FinderHint list={list} activeId={rows[active] ? optionId(rows[active]) : undefined} />
      {!selecting && identitiesStatus === 'loading' && (
        <p role="status" className={styles.empty}>
          Loading globals…
        </p>
      )}
      {!selecting && identitiesStatus === 'failed' && (
        <div role="alert" className={styles.empty}>
          {identitiesError}{' '}
          <button
            type="button"
            onClick={() =>
              void import('../../stores/globalEntries').then((module) =>
                module.loadGlobalIdentities(true),
              )
            }
          >
            Retry globals
          </button>
        </div>
      )}
      {!rows.length && (
        <p className={styles.empty}>
          <span>{trimmed ? `No tooltips match “${trimmed}”.` : 'No tooltips available.'}</span>
          {!trimmed && widenGroups && (
            <>
              {' '}
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setAllGroups(true)}
              >
                {widenGroups}
              </button>
            </>
          )}
          {!trimmed && !allCategories && (
            <>
              {' '}
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setAllCategories(true)}
              >
                Search all categories
              </button>
            </>
          )}{' '}
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery('');
              setAllCategories(false);
              setAllGroups(false);
            }}
          >
            Clear
          </button>
        </p>
      )}
      {rows.length > 0 && trimmed && widenGroups && !reach && (
        <button
          type="button"
          className={styles.widen}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setAllGroups(true)}
        >
          {widenGroups}
        </button>
      )}
      {rows.length > 0 && trimmed && !showCategories && (
        <button
          type="button"
          className={styles.widen}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setAllCategories(true)}
        >
          Search all categories
        </button>
      )}
    </FinderWorklistScope>
  );
  const listbox =
    selecting && open
      ? createPortal(
          <div
            ref={selectionPopup}
            className={styles.selectionPopup}
            {...{ [overlayPartAttribute]: '' }}
            onMouseDown={(event) => {
              if (!(event.target instanceof Element && event.target.closest('button')))
                event.preventDefault();
            }}
            onClickCapture={(event) => {
              // A scope action can remove its own button. Keep search focused through that update
              // on desktop; a touch screen leaves focus on the button, so the keyboard stays down.
              if (event.target instanceof Element && event.target.closest('button'))
                focusOnOpen(field.current, undefined, { preventScroll: true });
            }}
          >
            {listContents}
          </div>,
          document.body,
        )
      : listContents;
  const categorySections = useMemo<PickerSection[]>(
    () =>
      groups.map((group) => ({
        label: group.name,
        options: group.sections.map((category) => {
          if (selecting) return { id: category.id, label: category.label };
          const markerHashes = category.items.flatMap((item) =>
            draftKeysOf(item.hash, item.global?.id, data),
          );
          const savedHashes = category.items
            .filter((item) => !item.global)
            .map((item) => item.hash);
          return {
            id: category.id,
            label: category.label,
            markerHashes,
            markerFlags: rollupFinderMarkers(savedHashes, markerIndex),
          };
        }),
      })),
    [groups, data, markerIndex, selecting],
  );
  const selectScope = (category: string, group = 'all') => {
    setSelectionScope({ category, group });
    setAllCategories(false);
    setAllGroups(false);
    setOpen(true);
    // A category choice is not a request to type: a touch screen keeps the keyboard down.
    focusOnOpen(field.current);
  };
  const categoryNode = (
    <FinderPicker
      label="Category"
      className={styles.category}
      sections={categorySections}
      columns={categorySections.length >= 4}
      value={selectedCategory?.id ?? ''}
      empty="No matching categories"
      onChange={(id) => {
        if (selecting) {
          selectScope(id);
          return;
        }
        // A new category opens its first entry, in the scope of every group.
        const next =
          id === 'marked'
            ? marked.loadMarkedSection()
            : sections.find((category) => category.id === id);
        const grouping = next && groupedSection(next, data);
        const first = grouping ? grouping.all[0] : next?.items[0];
        if (!first) {
          if (
            globalsEnabled &&
            ['globals-variables', 'globals-titles', 'globals-exports'].includes(id)
          ) {
            chooseRef.current(
              id === 'globals-exports' ? 1 : id === 'globals-variables' ? 2 : 3,
              null,
            );
          }
          return;
        }
        const scope = grouping ? scopeValue(first as Entry, true, grouping.firstGroup) : null;
        chooseRef.current(first.hash, scope, next?.items[0]?.global);
      }}
    />
  );
  const groupSections = useMemo<PickerSection[]>(
    () =>
      grouped
        ? [
            {
              options: [
                {
                  id: 'all',
                  label: grouped.allLabel,
                  markerHashes: selecting
                    ? undefined
                    : grouped.all.flatMap((entry) => variantHashes(entry.hash, data)),
                  markerFlags: selecting
                    ? undefined
                    : rollupFinderMarkers(
                        grouped.all.map((entry) => entry.hash),
                        markerIndex,
                      ),
                },
                ...grouped.groups.map((group) => ({
                  id: group.id,
                  label: group.label,
                  icon: group.icon,
                  markerHashes: selecting
                    ? undefined
                    : group.entries.flatMap((entry) => variantHashes(entry.hash, data)),
                  markerFlags: selecting
                    ? undefined
                    : rollupFinderMarkers(
                        group.entries.map((entry) => entry.hash),
                        markerIndex,
                      ),
                })),
              ],
            },
          ]
        : [],
    [grouped, data, markerIndex, selecting],
  );
  const groupValue = grouped && !place.all && grouped.byId.has(place.group) ? place.group : 'all';
  const artifactGroup = grouped?.grouping === 'artifact';
  const groupNode = grouped && (
    <FinderPicker
      label={grouped.groupLabel}
      className={artifactGroup ? `${styles.group} ${styles.artifactGroup}` : styles.group}
      sections={groupSections}
      value={groupValue}
      icons={grouped.grouping === 'weapon' || artifactGroup}
      minListWidth={artifactGroup ? 19 : undefined}
      onChange={(id) => {
        if (selecting) {
          selectScope(selectedCategory?.id ?? '', id);
          return;
        }
        const target = id === 'all' ? undefined : grouped.byId.get(id)?.entries[0];
        // "All" widens the scope and keeps the item; a group opens its first entry.
        if (id === 'all') chooseRef.current(hash, scopeValue(entry, true, grouped.firstGroup));
        else if (target)
          chooseRef.current(target.hash, scopeValue(target, false, grouped.firstGroup) ?? null);
      }}
    />
  );
  const neighbourGroup = (direction: number) => {
    const at = grouped?.groupIndex.get(place.group);
    return at === undefined ? undefined : grouped?.groups[at + direction];
  };
  const entryKeys = grouped && swapWheel ? 'Alt+Shift' : 'Shift';
  const groupKeys = swapWheel ? 'Shift' : 'Alt+Shift';
  const positionText = positionLabel(position, grouped ? selectedCategory?.label : undefined);
  // The phone stepper shows "58/138" so it fits beside the category; the status reads in words.
  const positionNode = (
    <span className={styles.position} role="status">
      {sheet && position.index ? (
        <>
          <span aria-hidden="true">{`${position.index}/${position.total}`}</span>
          <span className="sr-only">{positionText}</span>
        </>
      ) : (
        positionText
      )}
    </span>
  );
  const comboNode = (
    <div
      ref={root}
      className={styles.combo}
      onKeyDown={(event) => {
        const popup = selectionPopup.current;
        if (!popup) return;
        if (event.key === 'Escape' && popup.contains(document.activeElement)) {
          event.preventDefault();
          event.stopPropagation();
          field.current?.focus({ preventScroll: true });
          restore();
        }
        if (event.key !== 'Tab') return;
        const buttons = popup.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        if (!buttons.length) return;
        const active = document.activeElement;
        if (!event.shiftKey && active === field.current) {
          event.preventDefault();
          buttons[0].focus();
        } else if (event.shiftKey && active === buttons[0]) {
          event.preventDefault();
          field.current?.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === buttons[buttons.length - 1]) {
          // Resume native Tab after the search field in the original document order.
          field.current?.focus({ preventScroll: true });
        }
      }}
      onBlur={(event) => {
        const inside =
          event.currentTarget.contains(event.relatedTarget) ||
          selectionPopup.current?.contains(event.relatedTarget);
        if (!inside) releaseKey();
        // The sheet keeps its list open while the sheet is; only the header form closes on blur.
        if (!sheet && !inside) restore();
      }}
    >
      <FinderField
        icon={selecting ? undefined : currentIcon}
        indicator={
          selecting ? (
            <FinderListButton
              open={open}
              onToggle={() => {
                if (open) restore();
                else setOpen(true);
                // On a touch screen the list opens without the keyboard.
                focusOnOpen(field.current, undefined, { preventScroll: true });
              }}
            />
          ) : (
            <>
              <FinderDraftIndicator hash={hash} global={selectedGlobal?.id} data={data} />
              {/* The phone sheet's list is always open. */}
              {!sheet && (
                <FinderListButton
                  open={open}
                  onToggle={() => {
                    if (open) restore();
                    else setOpen(true);
                    focusOnOpen(field.current, undefined, { preventScroll: true });
                  }}
                />
              )}
            </>
          )
        }
        fieldRef={field}
        aria-label={selecting ? 'Search associated tooltips' : 'Tooltip'}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && rows[active] ? optionId(rows[active]) : undefined}
        aria-describedby={selecting ? undefined : 'tooltip-stepping-help'}
        title={selecting ? undefined : sharedLabel}
        // The association field is short, and says its whole name to a screen reader.
        placeholder={selecting ? 'Find' : open ? currentLabel : 'Find a tooltip'}
        value={open || selecting ? query : currentLabel}
        disabled={!selecting && !items.length && !found.length}
        onFocus={(event) => event.currentTarget.select()}
        onClick={selecting ? undefined : () => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(!selecting || Boolean(event.target.value.trim()));
        }}
        onKeyDown={onKeyDown}
      />
      {listbox}
      <span role="status" className="sr-only">
        {open
          ? `${reachNote ? `${reachNote} ` : ''}${rows.length} tooltip${rows.length === 1 ? '' : 's'}`
          : ''}
      </span>
    </div>
  );
  if (selecting) {
    return (
      <FinderFrame
        variant="selection"
        onKeyDown={(event) => {
          // Escape on a picker beside the field: the open list goes first, then the whole field.
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          if (open) restore();
          else selection?.onDismiss();
        }}
      >
        {categoryNode}
        {groupNode}
        {comboNode}
      </FinderFrame>
    );
  }
  return (
    <FinderFrame variant={variant}>
      {sheet ? (
        <>
          {/* The controls sit at the top, next to the header title that opened the finder; the
              field and its list follow, and the list takes the rest of the room. */}
          <div className={styles.sheetBar}>
            {categoryNode}
            {/* Touch screens have no Shift+wheel: one compact row steps through the category, beside the category; the group row goes under both. */}
            <div
              role="group"
              aria-label={queueMode ? 'Step through the queue' : 'Step within category'}
              className={styles.stepper}
            >
              <button
                type="button"
                aria-label={queueMode ? 'Previous queue item' : 'Previous tooltip'}
                disabled={queueMode ? queueMode[1] !== '1' : position.previous === undefined}
                onClick={() => step.current(-1)}
              >
                ‹
              </button>
              {positionNode}
              <button
                type="button"
                aria-label={queueMode ? 'Next queue item' : 'Next tooltip'}
                disabled={queueMode ? queueMode[2] !== '1' : position.next === undefined}
                onClick={() => step.current(1)}
              >
                ›
              </button>
            </div>
            {groupNode && (
              <div
                role="group"
                aria-label={`Step ${grouped?.groupLabel.toLowerCase()}`}
                className={styles.groupRow}
              >
                <button
                  type="button"
                  aria-label={`Previous ${grouped?.groupLabel.toLowerCase()}`}
                  disabled={Boolean(queueMode) || !neighbourGroup(-1)}
                  onClick={() => stepGroup.current(-1)}
                >
                  ‹
                </button>
                {groupNode}
                <button
                  type="button"
                  aria-label={`Next ${grouped?.groupLabel.toLowerCase()}`}
                  disabled={Boolean(queueMode) || !neighbourGroup(1)}
                  onClick={() => stepGroup.current(1)}
                >
                  ›
                </button>
              </div>
            )}
          </div>
          <MarkedWorkThrough
            data={data}
            group={place.group}
            all={place.all}
            query={query}
            onStart={closeSheet ?? restore}
          />
          {comboNode}
        </>
      ) : (
        <>
          {categoryNode}
          {selectedCategory?.id !== 'marked' && groupNode}
          {comboNode}
          {positionNode}
        </>
      )}
      {sharedLabel && (
        <small role="note" className={sheet ? styles.note : 'sr-only'}>
          {sharedLabel}
        </small>
      )}
      <small id="tooltip-stepping-help" className="sr-only">
        {queueMode ? (
          <>
            Type to search. Shift+Scroll anywhere steps through the work-through queue&apos;s items
            still to do and stops at its ends; the arrow keys and Page Up/Down step too while the
            list is closed.
          </>
        ) : (
          <>
            Type to search. {entryKeys}+Scroll anywhere steps within this category and stops at its
            ends; the arrow keys step too while the list is closed.
            {grouped &&
              ` ${groupKeys}+Scroll and Page Up/Down step ${grouped.groupLabel.toLowerCase()}s, stopping at the ends.`}
          </>
        )}{' '}
        A square marks unsaved changes.
      </small>
    </FinderFrame>
  );
});

/** The real finder controls occupy the same slots before their catalogue arrives. */
export function TooltipNavigation({
  data,
  variant = 'bar',
}: {
  data: EditorData | null;
  variant?: 'bar' | 'sheet';
}) {
  // A painted position skeleton keeps its minimum after the catalogue arrives.
  const held = useSkeletonVisible(!data, 'catalogue', true);
  if (data && !held) return <LoadedTooltipNavigation data={data} variant={variant} />;
  return (
    <FinderFrame variant={variant}>
      <FinderPicker
        label="Category"
        className={styles.category}
        sections={[]}
        value=""
        empty="Loading…"
        onChange={() => {}}
      />
      <div className={styles.combo}>
        <div className={styles.field}>
          <input
            type="text"
            role="combobox"
            aria-label="Tooltip"
            aria-expanded={false}
            className={styles.input}
            placeholder="Loading tooltips…"
            disabled
          />
        </div>
      </div>
      <span className={styles.position}>
        <LoadingSkeleton label="Loading tooltip position…" count={1} visible={held} />
      </span>
    </FinderFrame>
  );
}
