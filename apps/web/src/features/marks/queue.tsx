import { useLocation, useNavigate } from 'react-router-dom';
import { useMemo } from 'react';
import type { EditorData } from '../../stores/data';
import { usePreviewReviewStore } from '../../stores/previewReview';
import { tooltipPath } from '../navigation/stepping';
import type { WorkQueue } from '../queue/model';
import { startQueue } from '../queue/start';
import { markTypeFromGroup } from './finder';
import { useMarksStore } from './store';
import { markTypeVisible, useMarkView } from './scope';
import { markedQueueItems } from './source';
import styles from './marks.module.scss';

/** Keep frozen members while the type is visible in this view. */
export function useMarkedQueueScope(queue: WorkQueue | undefined) {
  const { search } = useLocation();
  const { role, lang } = useMarkView(search);
  const typeId = queue?.source === 'marks' ? queue.items[0]?.detail : undefined;
  const type = useMarksStore((state) =>
    typeId === undefined ? undefined : state.marks.types.find((item) => item.id === typeId),
  );
  return queue?.source !== 'marks' || (!!type && markTypeVisible(type, role, lang));
}

export function useMarkedQueueBits(queue: WorkQueue | undefined): string {
  const marks = useMarksStore((state) => state.marks);
  const items = queue?.items;
  const source = queue?.source;
  return useMemo(
    () =>
      source === 'marks'
        ? items!
            .map((item) =>
              marks.entries[item.hash]?.some((mark) => mark.type === item.detail) ? '0' : '1',
            )
            .join('')
        : '',
    [marks, items, source],
  );
}
export function MarkedWorkThrough({
  data,
  group,
  all,
  query,
  onStart,
}: {
  data: EditorData;
  group: string;
  all: boolean;
  query: string;
  onStart?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const type = markTypeFromGroup(group);
  const selected = useMarksStore((state) => state.marks.types.find((item) => item.id === type));
  const { role, lang } = useMarkView(location.search);
  if (!type || all || !selected || !markTypeVisible(selected, role, lang)) return null;
  return (
    <button
      type="button"
      aria-label="Work through marked entries"
      onMouseDown={(event) => event.preventDefault()}
      className={styles.queueButton}
      onClick={() => {
        const search = location.search;
        const items = markedQueueItems(data, type, search, query, lang);
        const first = items[0];
        if (!first) return;
        first.path = tooltipPath(first.hash, search, group);
        if (
          !usePreviewReviewStore
            .getState()
            .requestLeave(location.pathname, first.path.split('?')[0])
        )
          return;
        const target = startQueue({
          source: 'marks',
          scope: 'shown',
          items,
          first,
          origin: {
            path: location.pathname + location.search,
            restore: { type, search, query, lang },
          },
          focus: true,
        });
        navigate(target.to, { state: target.state });
        onStart?.();
      }}
    >
      Work through
    </button>
  );
}
