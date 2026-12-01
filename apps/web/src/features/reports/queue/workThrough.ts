import type { Lang } from '@clarity/core';
import { useAuthStore } from '../../../stores/auth';
import { useDataStore } from '../../../stores/data';
import type { QueueItem } from '../../queue/model';
import { reportLanguages } from '../pane/indexStore';
import type { LaneId } from './listApi';
import { useReportsQueue } from './laneStore';
import { buildRows, shownRows, type QueueRow } from './rows';

/**
 * "Work through N": the rows shown, in their order, each opening its tooltip in its language
 * (the editor paths are added when the run starts, not on every list change).
 */
export function queueItems(rows: readonly QueueRow[], lane: LaneId): QueueItem[] {
  return rows.map((row) => ({
    key: row.key,
    hash: row.hash,
    lang: row.lang as Lang,
    name: row.name,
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
  return queueItems(shownRows(built, view), lane);
}
