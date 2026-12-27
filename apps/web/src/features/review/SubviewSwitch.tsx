import { useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../../stores/auth';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { reviewSubview, reviewSubviews, subviewParams, type ReviewSubview } from './subview';
import styles from './Review.module.scss';

const labels: Record<ReviewSubview, string> = {
  saved: 'Saved',
  drafts: 'Drafts',
  batches: 'Batches',
};

/**
 * Review header: Saved | Drafts | Batches. Each keeps its filters and open row in the URL. Not in
 * their chunks: it must be there in the header's first picture.
 */
export function SubviewSwitch() {
  const [params, setParams] = useSearchParams();
  const phone = useMedia(phoneQuery);
  const user = useAuthStore((state) => state.user);
  const views = reviewSubviews(user);
  const view = reviewSubview(params, user);
  if (views.length < 2) return null;
  return (
    <span className={styles.subviews} role="group" aria-label="Review view">
      {views.map((value) => (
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
          {labels[value]}
        </button>
      ))}
    </span>
  );
}
