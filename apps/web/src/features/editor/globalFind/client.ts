import { libraryDrafts } from '../../../services/globalDrafts';
import type { Lang, Tooltip } from '@clarity/core';
import { useDataStore, type EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import type { Drafts } from '../../../services/draftStorage';
import type { FindEntry, FindOptions, FindResult } from './index';
import { classifiedCategory } from '../../navigation/catalog';
import { categoryDisplay } from '../../../services/categoryLabels';

export function entryFor(tooltip: Tooltip, data: EditorData, lang: Lang): FindEntry | undefined {
  const item =
    data.items[tooltip.hash] ??
    tooltip.associated.map(({ hash }) => data.items[hash]).find(Boolean);
  const classified = classifiedCategory(item, data);
  const categoryId =
    tooltip.custom?.categoryId ?? classified?.id ?? tooltip.archive?.lastSeen.categoryId ?? '';
  const language = tooltip.text[lang] ? lang : 'en';
  const text = tooltip.text[language]?.text;
  if (text === undefined) return;
  return {
    hash: tooltip.hash,
    name:
      tooltip.custom?.name ?? item?.name ?? tooltip.archive?.lastSeen.name ?? String(tooltip.hash),
    categoryId,
    category:
      data.categories.find((category) => category.id === categoryId)?.label ??
      classified?.label ??
      categoryDisplay(categoryId).label,
    lang: language,
    text,
  };
}

export interface FindResponse {
  results: FindResult[];
  capped: boolean;
  /** The category had no match: these come from all categories. */
  widened?: boolean;
}

/** Store notifications only reset a timer; snapshots, diffing, and cloning run in idle slices. */
export class FindClient {
  private worker: Worker | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stop: (() => void)[] = [];
  private generation = 0;
  private serial = 0;
  private entries = new Map<number, FindEntry>();
  /** What the entries were read from; none while a pass is under way, so one cut short starts over. */
  private source: { data: EditorData; drafts: Drafts } | undefined;
  private pending: { options: FindOptions; receive: (response: FindResponse) => void } | undefined;
  private receivers = new Map<number, (response: FindResponse) => void>();
  private dirty = true;
  private disposed = false;
  private failed = false;
  onError: () => void = () => undefined;
  onPending: () => void = () => undefined;

  constructor(private lang: Lang) {
    this.stop = [
      useDataStore.subscribe((state, previous) => {
        if (state.data !== previous.data) this.schedule();
      }),
      useDraftStore.subscribe((state, previous) => {
        if (state.drafts !== previous.drafts) this.schedule();
      }),
    ];
    this.schedule();
  }

  private schedule() {
    if (this.failed) {
      this.onError();
      return;
    }
    this.dirty = true;
    this.generation++;
    // A response from the previous snapshot must not resurrect stale rows.
    this.serial++;
    this.receivers.clear();
    this.onPending();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.idle(() => this.rebuild()), 350);
  }

  private idle(run: () => void) {
    const alive = () => {
      if (!this.disposed && !this.failed) run();
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(alive, { timeout: 500 });
    else this.timer = setTimeout(alive, 0);
  }

  private rebuild() {
    if (this.disposed) return;
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }: MessageEvent<FindResponse & { id: number }>) => {
          const receive = this.receivers.get(data.id);
          this.receivers.delete(data.id);
          if (data.id === this.serial) receive?.(data);
        };
        this.worker.onerror = () => this.fail();
      }
      const data = useDataStore.getState().data;
      if (!data) {
        this.dirty = false;
        this.send();
        return;
      }
      const drafts = libraryDrafts(data.bundle.tooltips, useDraftStore.getState().drafts);
      const last = this.source;
      this.source = undefined;
      const drafted = [...Object.keys(last?.drafts ?? {}), ...Object.keys(drafts)];
      // With the same data only a changed draft can change an entry; anything else reads them all.
      const keys = new Set(
        last?.data === data
          ? drafted.filter((key) => last.drafts[key]?.next !== drafts[key]?.next)
          : [...this.entries.keys()].map(String).concat(Object.keys(data.bundle.tooltips), drafted),
      );
      const iterator = keys.values();
      const mine = this.generation;
      const slice = () => {
        if (mine !== this.generation) return;
        const batch: FindEntry[] = [];
        const removed: number[] = [];
        const until = performance.now() + 3;
        let next = iterator.next();
        while (!next.done) {
          const tooltip = drafts[next.value]?.next ?? data.bundle.tooltips[next.value];
          const entry = tooltip && entryFor(tooltip, data, this.lang);
          const hash = Number(next.value);
          const old = this.entries.get(hash);
          if (!entry) {
            if (this.entries.delete(hash)) removed.push(hash);
          } else if (
            !old ||
            old.text !== entry.text ||
            old.name !== entry.name ||
            old.categoryId !== entry.categoryId ||
            old.lang !== entry.lang
          ) {
            batch.push(entry);
            this.entries.set(hash, entry);
          }
          if (performance.now() >= until) break;
          next = iterator.next();
        }
        this.worker!.postMessage({ type: 'update', entries: batch, removed });
        if (!next.done) this.idle(slice);
        else {
          this.source = { data, drafts };
          this.dirty = false;
          this.send();
        }
      };
      slice();
    } catch {
      this.fail();
    }
  }

  private fail() {
    this.failed = true;
    this.pending = undefined;
    this.receivers.clear();
    this.worker?.terminate();
    this.worker = undefined;
    this.entries.clear();
    this.onError();
  }

  query(options: FindOptions, receive: (response: FindResponse) => void) {
    if (this.failed) {
      this.onError();
      return;
    }
    this.pending = { options, receive };
    this.serial++;
    this.receivers.clear();
    if (!this.dirty) this.send();
  }

  private send() {
    if (!this.pending || !this.worker) return;
    const { options, receive } = this.pending;
    const id = ++this.serial;
    this.receivers.set(id, receive);
    this.worker.postMessage({ type: 'query', id, options });
  }

  destroy() {
    this.disposed = true;
    for (const stop of this.stop) stop();
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.receivers.clear();
  }
}
