export { reviewStamp } from './model';
import {
  draftGroups,
  draftItems,
  draftUpdateDone,
  draftUpdateItems,
  parityItems,
  parityOpen,
  savedItems,
  worklistAvailable,
  worklistStamp,
} from './savedSources';
import { loadWorklist } from './worklists';
import { type CompendiumData, type Lang, type Tooltip } from '@clarity/core';
import { savedParityState } from '../translations/parity';
import { translatableGlobals } from '../translations/queue';
import type { User } from '../../services/api';
import type { Drafts } from '../../services/draftStorage';
import type { EditorData } from '../../stores/data';
import { isDismissed } from '../lost-text/decisions';
import type { LostText } from '../lost-text/model';
import { reviewStamp, merged, type QueueItem, type QueueSourceId, type WorkQueue } from './model';
import type { TopRow } from './WorkThroughBar';
import { marksQueue } from '../marks/source';
import { trialChangeDone } from './trialChangesDone';
import {
  changedSources,
  filterLinkedSources,
  type LinkedSource,
} from '../compendium/linkedSources';
import type { SharedDecisions } from '../compendium/sharedDecisions';
import { compendiumChanges } from '../compendium/tracking';
import { entryDrift } from '../drift/review';
import { openCount, useReportsIndex } from '../reports/pane/indexStore';
import { reportsKey, useTooltipReports } from '../reports/pane/reportsCache';

export interface SourceContext {
  data: EditorData;
  user: User | null | undefined;
  /** Lost text's local dismissals for this account. */
  decisions: Record<string, string>;
  /** Draft updates this account undid completely (features/ai/rejectedDrafts.ts). */
  rejectedDrafts?: Record<string, string>;
  /** The loaded Compendium sheet; null until it arrives. */
  compendium?: CompendiumData | null;
  /** Undefined while shared marks are unavailable. */
  sharedCompendiumDecisions?: SharedDecisions;
}

export interface QueueSource {
  /** The list's name, as its tab says it: the queue control's label and its way back. */
  label: string;
  /** Where an item is worked on. */
  path(item: QueueItem): string;
  /** The phone's More row back to the list ("Leave queue" by default). */
  backText?: string;
  /**
   * The list's completion test, prepared once per data set: whether `item` is finished given the
   * current drafts. Called for every item on every draft change, so it must be cheap.
   */
  done(
    context: SourceContext,
    origin?: WorkQueue['origin'],
  ): (item: QueueItem, drafts: Drafts) => boolean;
  /**
   * The list again with the queue's filters (Rebuild queue): every row it shows now, or the
   * selected ones it still shows. Items already in the queue keep their own record.
   */
  rebuild(queue: WorkQueue, context: SourceContext, drafts: Drafts): Promise<QueueItem[]>;
}

const current = (hash: number, data: EditorData, drafts: Drafts): Tooltip | undefined =>
  drafts[hash]?.next ?? data.bundle.tooltips[hash];

// ---- Review changes: done once the change is saved again (a new version of what a push
// publishes), compared with the saved version the queue took in. A push from Review is not
// counted here; the list itself drops pushed rows. ----

export interface ReviewRestore {
  query: string;
  category: string;
  /** The change open in the list. */
  hash: string | null;
  /** The list's collapsed groups, for Rebuild queue's "shown". */
  collapsed: string[];
  markerOpen: boolean;
  /** The publish selection; on Leave only rows still saved as they were are picked again. */
  selected: number[];
  /** The selected rows' saved versions (reviewStamp) when the queue began. */
  stamps: Record<string, string>;
  scroll: number;
}

const review: QueueSource = {
  label: 'Review changes',
  path: (item) => item.path ?? `/t/${item.hash}`,
  done({ data }) {
    const answers = new Map<number, boolean>();
    return (item) => {
      let answer = answers.get(item.hash);
      if (answer === undefined)
        answers.set(
          item.hash,
          (answer = reviewStamp(data.bundle.tooltips[item.hash], data.aliases) !== item.detail),
        );
      return answer;
    };
  },
  async rebuild(queue, { data }) {
    const [{ preparedPending, pendingTooltips }, { acknowledgedMarkers }, { reviewRows }] =
      await Promise.all([
        import('../review/model'),
        import('../review/session'),
        import('./reviewRows'),
      ]);
    const markers = acknowledgedMarkers(data);
    const entries = preparedPending(data, markers) ?? (await pendingTooltips(data, markers));
    return merged(queue, reviewRows(entries, data, queue.origin.restore as ReviewRestore));
  },
};

// ---- Bungie drift: done once the saved tooltip no longer drifts (marked reviewed, or an English
// save took a new snapshot). ----

export interface DriftRestore {
  query: string;
  selected: number[];
  scroll: number;
}

const drift: QueueSource = {
  label: 'Bungie drift',
  path: (item) => item.path ?? `/t/${item.hash}`,
  done({ data }) {
    const answers = new Map<number, boolean>();
    return (item) => {
      let answer = answers.get(item.hash);
      if (answer === undefined)
        answers.set(item.hash, (answer = !entryDrift(item.hash, data).length));
      return answer;
    };
  },
  async rebuild(queue, { data }) {
    const { driftRows } = await import('./rows');
    return merged(queue, driftRows(data, (queue.origin.restore as DriftRestore).query));
  },
};

// ---- Lost text: done once the language has text again (recovered as a draft, or written) or
// the record is dismissed. ----

export interface LostRestore {
  query: string;
  classFilter: string;
  showDismissed: boolean;
  selected: string[];
  /** The record open in the list's detail, if any. */
  item: string | null;
  scroll: number;
  /** The row first in view (rows out of view are not rendered, so a pixel offset is not exact). */
  top?: TopRow;
}

const lost: QueueSource = {
  label: 'Lost text',
  path: (item) => item.path ?? `/t/${item.hash}?lang=${item.lang ?? 'en'}`,
  done({ data, decisions }) {
    return (item, drafts) => {
      const record = item.detail as LostText;
      const tooltip = current(item.hash, data, drafts);
      return (
        !tooltip ||
        Boolean(tooltip.text[record.lang]?.text.trim()) ||
        isDismissed(decisions, record)
      );
    };
  },
  async rebuild(queue, { data, decisions }) {
    const [{ default: artifact }, { artifactSchema }, { lostRows, lostItem }] = await Promise.all([
      import('../lost-text/lost-text.json'),
      import('../lost-text/model'),
      import('./lostRows'),
    ]);
    const parsed = artifactSchema.safeParse(artifact);
    if (!parsed.success) return queue.items;
    const restore = queue.origin.restore as LostRestore;
    return merged(
      queue,
      lostRows(parsed.data.records, data, decisions, restore).map((record) =>
        lostItem(record, data),
      ),
    );
  },
};

// ---- Archive: done once an archive action is staged or saved on the item (confirmed, restored,
// or associated with a successor), compared with how it stood when the queue took it in. ----

export interface ArchiveRestore {
  returned: boolean;
  query: string;
  selected: number[];
  scroll: number;
}

/** The part of a tooltip the Archive's actions change. */
export const archiveState = (tooltip: Tooltip | undefined) =>
  !tooltip ? 'gone' : tooltip.archive ? `archived:${tooltip.archive.successor ?? ''}` : 'live';

const archive: QueueSource = {
  label: 'Archive',
  path: (item) => `/archive?item=${item.hash}`,
  done({ data }) {
    return (item, drafts) => archiveState(current(item.hash, data, drafts)) !== item.detail;
  },
  async rebuild(queue, { data }, drafts) {
    const { archiveRows, archiveItem } = await import('./rows');
    return merged(
      queue,
      archiveRows(data, queue.origin.restore as ArchiveRestore).map((tooltip) =>
        archiveItem(tooltip, data, drafts),
      ),
    );
  },
};

// ---- Translations: done once the saved translation is current again (the tab's own rule, so a
// saved entry reads "Done" at once). ----

export interface TranslationsRestore {
  language: Lang;
  state: 'outdated' | 'missing' | null;
  category: string | null;
  query: string;
  /** The list's scroll position and selected row, for Leave. */
  top: number;
  selectedRow: string | null;
  /** The view in words, for the phone's More sheet ("German, all categories"). */
  summary: string;
}

/** Where a row opens (an override opens on its base's page), kept with the item. */
export interface TranslationDetail {
  path: string;
  /** The row is this global, not a tooltip. */
  global?: string;
  batchId?: string;
}

const translations: QueueSource = {
  label: 'Translations',
  backText: 'Back to queue',
  path: (item) => (item.detail as TranslationDetail).path,
  done({ data }) {
    // Saved data only: answers hold for this data set (a save brings a new one).
    const answers = new Map<string, boolean>();
    return (item) => {
      let answer = answers.get(item.key);
      if (answer === undefined) {
        const global = (item.detail as TranslationDetail | undefined)?.global;
        const tooltip = global
          ? translatableGlobals(data).get(global)
          : data.bundle.tooltips[item.hash];
        answer = !tooltip || savedParityState(tooltip, item.lang!, data).state === 'current';
        answers.set(item.key, answer);
      }
      return answer;
    };
  },
  async rebuild(queue, context) {
    if (queue.destination && import.meta.env.VITE_SCHEDULED_ENABLED === '1')
      return (await import('./batchQueue')).rebuild(queue, context);
    const { data } = context;
    const { translationRows } = await import('./translationRows');
    return merged(queue, translationRows(data, queue.origin.restore as TranslationsRestore));
  },
};

export const customSource: QueueSource = {
  label: 'Worklists',
  path: (item) => item.path ?? `/t/${item.hash}`,
  done({ data }) {
    // Saved data changes only on save/load: typing must not digest every saved entry again.
    const answers = new Map<QueueItem, boolean>();
    return (item) => {
      if (!answers.has(item)) {
        const stamp = worklistAvailable(item.hash, data)
          ? worklistStamp(item.hash, data)
          : undefined;
        answers.set(
          item,
          stamp !== undefined && typeof item.detail === 'string' && stamp !== item.detail,
        );
      }
      return answers.get(item)!;
    };
  },
  async rebuild(queue, { data }) {
    const id = (queue.origin.restore as { worklistId?: string }).worklistId;
    const list = id ? await loadWorklist(id, true) : undefined;
    if (!list) throw new Error('The saved worklist was deleted; this run still keeps its items.');
    const previous = new Map(queue.items.map((item) => [item.key, item]));
    return savedItems(list.items, data).map((item) => previous.get(item.key) ?? item);
  },
};
/** A Drafts run of corrections to saved texts, not of drafts for empty tooltips. */
export const listsUpdates = (queue: WorkQueue): boolean =>
  queue.source === 'drafts' && !!(queue.origin.restore as DraftsRestore | undefined)?.updates;
/** The queue's own list name: its label, and "Draft updates" for a run of those. */
export const queueLabel = (queue: WorkQueue): string =>
  listsUpdates(queue) ? 'Draft updates' : queueSources[queue.source].label;
interface DraftsRestore {
  category?: string;
  /** The run lists draft updates, not drafts for empty tooltips. */
  updates?: true;
}
export const draftsSource: QueueSource = {
  label: 'Drafts',
  path: customSource.path,
  done({ data, rejectedDrafts = {} }, origin) {
    if (!(origin?.restore as DraftsRestore | undefined)?.updates)
      return (item) => !!data.bundle.tooltips[item.hash]?.text.en?.text.trim();
    // Saved data and rejections only: typing must not digest every saved text again.
    const answers = new Map<QueueItem, boolean>();
    return (item) => {
      if (!answers.has(item)) answers.set(item, draftUpdateDone(item, data, rejectedDrafts));
      return answers.get(item)!;
    };
  },
  async rebuild(queue, { data, rejectedDrafts = {} }) {
    const { category, updates } = queue.origin.restore as DraftsRestore;
    const items = updates ? await draftUpdateItems(data, rejectedDrafts) : await draftItems(data);
    // A category's Drafts worklist rebuilds to that category only.
    if (category === undefined) return items;
    return draftGroups(items, data).find((group) => group.id === category)?.items ?? [];
  },
};

// ---- Compendium parity: done once the saved link is as its source again (an English save or a
// review renewed its snapshot), or the entry has no link any more. ----

export interface ParityRestore {
  /** The Source changes view this run opened from. Absent for the global parity worklist. */
  sourceChanges?: { query: string; category: string };
}

export function sourceChangesItems(rows: LinkedSource[], data: EditorData): QueueItem[] {
  return savedItems(
    rows.map(({ hash, name }) => ({ hash, name })),
    data,
  );
}

const parity: QueueSource = {
  label: 'Compendium parity',
  path: customSource.path,
  done({ data, compendium, sharedCompendiumDecisions }, origin) {
    if (compendium && (origin?.restore as ParityRestore | undefined)?.sourceChanges) {
      // A moved-only source still belongs to Source changes. Check the same membership used
      // there so the global parity completion rule does not skip it on the first pass.
      const open = new Set(
        compendiumChanges(data, compendium, sharedCompendiumDecisions).map(({ hash }) => hash),
      );
      return (item) => !open.has(item.hash);
    }
    const answers = new Map<number, boolean>();
    return (item) => {
      if (!compendium) return false;
      let answer = answers.get(item.hash);
      if (answer === undefined)
        answers.set(
          item.hash,
          (answer = !parityOpen(item.hash, data, compendium, sharedCompendiumDecisions)),
        );
      return answer;
    };
  },
  async rebuild(queue, { data, compendium, sharedCompendiumDecisions }) {
    if (!compendium) throw new Error('The Compendium is not loaded yet.');
    const view = (queue.origin.restore as ParityRestore).sourceChanges;
    if (view) {
      const rows = filterLinkedSources(
        changedSources(data, compendium, sharedCompendiumDecisions),
        view.query,
        view.category,
      );
      return sourceChangesItems(rows, data);
    }
    return parityItems(data, compendium, sharedCompendiumDecisions);
  },
};

/** Trial editor changes: done once the change is published or someone else saved over it. */
export interface TrialChangesRestore {
  login: string;
}
const trialChanges: QueueSource = {
  label: 'Trial editor changes',
  path: customSource.path,
  done({ data }, origin) {
    const login = (origin?.restore as TrialChangesRestore | undefined)?.login ?? '';
    return (item) => trialChangeDone(data, login, item.hash);
  },
  async rebuild(queue, { data }) {
    const { login } = queue.origin.restore as TrialChangesRestore;
    const { trialChangeGroups } = await import('./trialChanges');
    return (await trialChangeGroups(data)).find((group) => group.login === login)?.items ?? [];
  },
};

// ---- Reports: done once the tooltip has no report left in the lane the run started from
// (triaged, rejected, marked duplicate, or fixed with a save). The pane's session copy answers;
// before it has the tooltip's reports, the marker index does for the open lanes. ----

export interface ReportsRestore {
  lane: 'open' | 'triaged' | 'fixed';
}

const reports: QueueSource = {
  label: 'Reports',
  backText: 'Back to Reports',
  path: (item) => item.path ?? `/t/${item.hash}?lang=${item.lang ?? 'en'}`,
  done(_context, origin) {
    const lane = (origin?.restore as ReportsRestore | undefined)?.lane ?? 'open';
    const { entries } = useTooltipReports.getState();
    const { open } = useReportsIndex.getState();
    return (item) => {
      const lang = item.lang ?? 'en';
      const entry = entries[reportsKey(item.hash, lang)];
      // A first page with more to load is not the whole list: only a lane report on it answers.
      if (entry?.reports?.some((report) => report.status === lane)) return false;
      if (entry?.reports && !entry.cursor) return true;
      return lane !== 'fixed' && openCount(open, item.hash, lang) === 0;
    };
  },
  async rebuild(queue) {
    // The page's rows are the list: a run keeps its frozen items (Rebuild asks the page again).
    const { reportItems } = await import('../reports/queue/workThrough');
    return merged(queue, reportItems(queue.origin.restore as ReportsRestore) ?? queue.items);
  },
};

export const queueSources: Record<QueueSourceId, QueueSource> = {
  custom: customSource,
  drafts: draftsSource,
  parity,
  'trial-changes': trialChanges,
  marks: marksQueue,
  review,
  drift,
  'lost-text': lost,
  archive,
  translations,
  reports,
};
