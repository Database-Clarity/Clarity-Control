import type { Lang } from '@clarity/core';
import { useAuthStore } from '../../../stores/auth';
import { useDataStore, type EditorData } from '../../../stores/data';
import { editorPath } from '../../queue/editorPath';
import type { QueueItem } from '../../queue/model';
import { reportLanguages } from '../pane/indexStore';
import type { LaneId } from './listApi';
import { useReportsQueue } from './laneStore';
import { buildRows, shownRows, type QueueRow } from './rows';

/** "Work through N": the rows shown, in their order, each opening its tooltip in its language. */
export function queueItems(rows: readonly QueueRow[], data: EditorData, lane: LaneId): QueueItem[] {
  return rows.map((row) => ({
    key: row.key,
    hash: row.hash,
    lang: row.lang as Lang,
    name: row.name,
    path: editorPath(row.hash, data, row.lang as Lang),
    detail: lane,
  }));
}

/** Rebuild queue: the lane's rows the page shows now, or null before the page has loaded them. */
export function reportItems({ lane }: { lane: LaneId }): QueueItem[] | null {
  const { lanes, view } = useReportsQueue.getState();
  const data = useDataStore.getState().data;
  const rows = lanes[lane].rows;
  if (!rows || !data) return null;
  const built = buildRows(rows, data, reportLanguages(useAuthStore.getState().user));
  return queueItems(shownRows(built, view), data, lane);
}
