import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { feedbackPath, useReportBase } from './feedbackRoutes';
import styles from './MyReportsEntry.module.scss';

/**
 * "My reports" in the account sheet, for signed-in accounts. It reads `/reports/mine` only while
 * the sheet is open (one request per opening) and loads the report client on demand, so the
 * editor's own bundle carries this link and nothing else.
 */
export function MyReportsEntry({ onNavigate }: { onNavigate?: () => void }) {
  const base = useReportBase();
  const label = base === feedbackPath ? 'My feedback' : 'My reports';
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([import('../../../services/reportAccount'), import('./seen')])
      .then(([{ myReports }, { changedSince }]) => myReports(controller.signal).then(changedSince))
      .then((ids) => setChanged(ids.size > 0))
      .catch(() => setChanged(false));
    return () => controller.abort();
  }, []);
  return (
    <Link
      to={`${base}/mine`}
      onClick={onNavigate}
      aria-label={changed ? `${label}, updated since your last visit` : undefined}
    >
      {label}
      {changed && <span className={styles.dot} aria-hidden="true" />}
    </Link>
  );
}
