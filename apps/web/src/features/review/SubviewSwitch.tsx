import { useSearchParams } from 'react-router-dom';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { subviewParams } from './subview';
import styles from './Review.module.scss';

/**
 * Review header: Saved | Batches. Saved keeps its filters and open change in the URL. Not in the
 * Batches chunk: it must be there in the header's first picture.
 */
export function SubviewSwitch() {
  const [params, setParams] = useSearchParams();
  const phone = useMedia(phoneQuery);
  const view = params.get('view') === 'batches' ? 'batches' : 'saved';
  return (
    <span className={styles.subviews} role="group" aria-label="Review view">
      {(['saved', 'batches'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          data-perf-navigation="true"
          onClick={() => {
            if (view === value) return;
            const next = subviewParams(params, value);
            if (phone && value === 'batches') next.delete('batch');
            setParams(next);
          }}
        >
          {value === 'saved' ? 'Saved' : 'Batches'}
        </button>
      ))}
    </span>
  );
}
