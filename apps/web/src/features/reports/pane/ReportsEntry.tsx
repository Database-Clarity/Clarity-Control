import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../../../stores/auth';
import { TabLabel } from '../../navigation/TabLabel';
import {
  openPairs,
  refreshReportsIndex,
  reportLanguages,
  seesReports,
  useReportsIndex,
  useReportsIndexLoader,
} from './indexStore';
import styles from './ReportsEntry.module.scss';

/** The page's line when the marker index cannot load, with Retry. */
export function CountsUnavailable({ onRetry = refreshReportsIndex }: { onRetry?(): void }) {
  return (
    <p className={styles.empty}>
      Report counts are unavailable right now.{' '}
      <button type="button" className={styles.retry} onClick={onRetry}>
        Retry
      </button>
    </p>
  );
}

/** Tooltip + language pairs with open (new or triaged) reports this viewer may see. */
function useOpenCount() {
  const user = useAuthStore((state) => state.user);
  const open = useReportsIndex((state) => state.open);
  const failed = useReportsIndex((state) => state.failed && !state.open);
  const count = useMemo(() => openPairs(open, reportLanguages(user)).length, [open, user]);
  return { user, count, loaded: open !== null, failed };
}

/**
 * The header's `Reports n` tab for role holders: a routed tab like its neighbours, opening the
 * Reports page. n = tooltip + language pairs with open reports in the viewer's languages, from
 * the marker index; no badge at 0, `!` when the counts are unavailable.
 */
export function ReportsEntry({
  to,
  current,
  className,
  badgeClassName,
}: {
  to: string;
  current: boolean;
  className: string;
  badgeClassName: string;
}) {
  useReportsIndexLoader();
  const { user, count, loaded, failed } = useOpenCount();
  if (!seesReports(user)) return null;
  return (
    <ReportsEntryView
      to={to}
      current={current}
      className={className}
      badgeClassName={badgeClassName}
      count={count}
      loaded={loaded}
      failed={failed}
    />
  );
}

export function ReportsEntryView({
  to,
  current,
  className,
  badgeClassName,
  count,
  loaded,
  failed,
}: {
  to: string;
  current: boolean;
  className: string;
  badgeClassName: string;
  count: number;
  loaded: boolean;
  failed: boolean;
}) {
  return (
    <li>
      <Link
        to={to}
        className={className}
        aria-current={current ? 'page' : undefined}
        aria-label={
          !loaded && !failed
            ? 'Reports (loading counts)'
            : failed
              ? 'Reports (counts unavailable)'
              : `Reports, ${count} with open reports`
        }
      >
        <TabLabel>Reports</TabLabel>
        {/* A badge only when there is something to say: no reserved space while loading or at 0. */}
        {(failed || count > 0) && (
          <span className={badgeClassName} aria-hidden="true">
            {failed ? '!' : count}
          </span>
        )}
      </Link>
    </li>
  );
}

/** The phone menu's row: opens the Reports page. */
export function ReportsMenuRow({
  to,
  current,
  className,
  badgeClassName,
  onNavigate,
}: {
  to: string;
  current: boolean;
  className: string;
  badgeClassName: string;
  onNavigate(): void;
}) {
  useReportsIndexLoader();
  const { user, count, loaded, failed } = useOpenCount();
  if (!seesReports(user) || (!loaded && !failed)) return null;
  return (
    <ReportsMenuRowView
      to={to}
      current={current}
      className={className}
      badgeClassName={badgeClassName}
      count={count}
      failed={failed}
      onNavigate={onNavigate}
    />
  );
}

export function ReportsMenuRowView({
  to,
  current,
  className,
  badgeClassName,
  count,
  failed,
  onNavigate,
}: {
  to: string;
  current: boolean;
  className: string;
  badgeClassName: string;
  count: number;
  failed: boolean;
  onNavigate(): void;
}) {
  return (
    <Link
      to={to}
      className={className}
      aria-current={current ? 'page' : undefined}
      onClick={onNavigate}
    >
      <span>Reports</span>
      {(failed || count > 0) && (
        <span
          className={badgeClassName}
          aria-label={failed ? 'counts unavailable' : `${count} with open reports`}
        >
          {failed ? '!' : count}
        </span>
      )}
    </Link>
  );
}
