import type { EditorData } from '../../stores/data';
import type { Lang } from '@clarity/core';
import { useAuthStore } from '../../stores/auth';
import { navigationGroups } from '../navigation/catalog';
import { defaultLanguage } from '../tooltip/language';
import { merged, type QueueItem } from '../queue/model';
import type { QueueSource } from '../queue/sources';
import { useMarksStore } from './store';
import { tooltipPath } from '../navigation/stepping';
import { markSearchMatches } from './finder';
import { scopedMarks } from './scope';

export function markedQueueItems(
  data: EditorData,
  type: string,
  search = '',
  query = '',
  language?: Lang,
): QueueItem[] {
  const { marks: stored, index: indexed } = useMarksStore.getState();
  const { user } = useAuthStore.getState();
  const lang = language ?? defaultLanguage(user, new URLSearchParams(search), undefined);
  const { marks, index } = scopedMarks(stored, indexed, user?.role, lang);
  const matching = query.trim()
    ? new Set([
        ...markSearchMatches(index, query),
        ...navigationGroups(data, query).flatMap((group) =>
          group.sections.flatMap((section) => section.items.map((item) => item.hash)),
        ),
      ])
    : undefined;
  const items = new Map(
    navigationGroups(data, '').flatMap((group) =>
      group.sections.flatMap((section) => section.items.map((item) => [item.hash, item] as const)),
    ),
  );
  return Object.entries(marks.entries)
    .filter(
      ([hash, entries]) =>
        items.has(Number(hash)) &&
        (!matching || matching.has(Number(hash))) &&
        entries.some((entry) => entry.type === type),
    )
    .map(([hash]) => ({
      key: hash,
      hash: Number(hash),
      name: items.get(Number(hash))!.name,
      detail: type,
      path: tooltipPath(Number(hash), search, `mark.${type}`),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.hash - b.hash);
}
export const marksQueue: QueueSource = {
  label: 'Marked entries',
  path: (item) => item.path ?? `/t/${item.hash}`,
  done: () => (item) =>
    useMarksStore.getState().ready &&
    !useMarksStore.getState().marks.entries[item.hash]?.some((mark) => mark.type === item.detail),
  async rebuild(queue, { data }) {
    const { ready, error } = useMarksStore.getState();
    if (!ready) throw new Error(error ?? 'Entry marks are not loaded yet.');
    const restore = queue.origin.restore as {
      type: string;
      search?: string;
      query?: string;
      lang?: Lang;
    };
    return merged(
      queue,
      markedQueueItems(data, restore.type, restore.search, restore.query, restore.lang),
    );
  },
};
