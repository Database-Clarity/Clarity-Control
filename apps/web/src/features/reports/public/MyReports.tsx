import { SkeletonBoundary } from '../../../ui/Skeleton';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { languageLabel } from '../../../languageLabels';
import { myReports, type MyReport } from '../../../services/reportAccount';
import { useAuthStore } from '../../../stores/auth';
import { When } from '../../../ui/When';
import { IdentityStatus } from '../../auth/AuthStatus';
import account from '../../navigation/IdentityMenu.module.scss';
import { closedText, statusLabel } from './ReportReceipt';
import { reportCatalog } from './catalogCache';
import { changedSince, markSeen } from './seen';
import styles from './ReportPage.module.scss';
import { plainError } from '../../../services/httpError';
import { InlineAlert } from '../../../ui/InlineAlert';
import { feedbackPath, feedbackUrl, useReportBase } from './feedbackRoutes';

/** #/report/mine: the signed-in account's reports, newest first; changed ones carry a dot. */
export function MyReports() {
  const base = useReportBase();
  const standalone = base === feedbackPath;
  const heading = standalone ? 'My feedback' : 'My reports';
  const user = useAuthStore((state) => state.user);
  const loading = useAuthStore((state) => state.loading);
  const [rows, setRows] = useState<MyReport[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    myReports(controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        setChanged(changedSince(list));
        setRows(list);
        markSeen(list);
      },
      (error: unknown) =>
        !controller.signal.aborted &&
        setProblem(error instanceof TypeError ? 'Check your connection.' : plainError(error)),
    );
    return () => controller.abort();
  }, [user, attempt]);

  useEffect(() => {
    if (!rows?.length) return;
    let live = true;
    reportCatalog().then(
      (catalog) => {
        if (!live) return;
        const byOwner: Record<string, string> = {};
        for (const [hash, item] of Object.entries(catalog.items))
          if (Number(hash) === item.owner || !byOwner[item.owner]) byOwner[item.owner] = item.name;
        setNames(byOwner);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [rows]);

  if (loading)
    return (
      <div className={styles.page}>
        <p role="status" className={styles.muted}>
          Checking sign-in…
        </p>
      </div>
    );
  if (!user)
    return (
      <div className={`${styles.page} ${styles.receipt}`}>
        <h1 className={styles.pageTitle}>{heading}</h1>
        <p>
          Sign in to see feedback you sent under your name. Use receipt links to find feedback you
          sent anonymously.
        </p>
        {standalone && (
          <div className={`${account.menu} ${styles.signIn}`}>
            <IdentityStatus feedback />
          </div>
        )}
      </div>
    );
  return (
    <div className={`${styles.page} ${styles.mine}`}>
      <div className={styles.mineHead}>
        <h1 className={standalone ? styles.pageTitle : styles.visuallyHidden}>{heading}</h1>
        {standalone ? (
          <Link className={styles.button} to={base}>
            Send feedback
          </Link>
        ) : (
          <a className={styles.button} href={feedbackUrl()}>
            Send feedback
          </a>
        )}
      </div>
      {problem && (
        <InlineAlert
          onRetry={() => {
            setProblem(null);
            setAttempt((value) => value + 1);
          }}
        >
          Your feedback could not load. {problem}
        </InlineAlert>
      )}
      <SkeletonBoundary
        pending={!rows}
        error={!!problem}
        label="Loading your feedback…"
        shape="rows"
      >
        {rows?.length === 0 && <p className={styles.muted}>You have not sent feedback yet.</p>}
        {rows && rows.length > 0 && (
          <ul className={styles.rows}>
            {rows.map((row) => (
              <li key={row.id}>
                <Link className={styles.mineRow} to={`${base}/r/${row.id}`}>
                  <span className={styles.mineName}>
                    {changed.has(row.id) && (
                      <span className={styles.mineDot}>
                        <span className={styles.visuallyHidden}>
                          Changed since your last visit:{' '}
                        </span>
                      </span>
                    )}
                    {names[row.owner_hash] ?? `Tooltip ${row.owner_hash}`}
                  </span>
                  <span className={styles.mineMeta}>
                    <When value={row.created_at * 1000} /> · {languageLabel(row.lang)} · {row.id}
                  </span>
                  <span className={styles.status} data-status={statusLabel(row.status)}>
                    {statusLabel(row.status)}
                  </span>
                  {row.closed_note && (
                    <span className={styles.mineNote}>{closedText(row.closed_note)}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SkeletonBoundary>
    </div>
  );
}
