import { SkeletonSuspense } from '../../../ui/Skeleton';
import { LoadBoundary } from '../../../ui/LoadBoundary';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useRoutes } from 'react-router-dom';
import { useAuthStore } from '../../../stores/auth';
import { phoneQuery, useMedia } from '../../../ui/useMedia';
import { Brand, BrandMark } from '../../navigation/Brand';
import { requestReportCatalog } from '../../../services/reportCatalogRequest';
import { ReportIdentityMenu } from './ReportIdentityMenu';
import { feedbackPath, feedbackUrl, useReportBase } from './feedbackRoutes';
const MyReports = lazy(() => import('./MyReports').then((m) => ({ default: m.MyReports })));
const loadForm = () => import('./ReportForm').then(({ ReportForm }) => ({ default: ReportForm }));
const ReportForm = lazy(loadForm);
const ReportPicker = lazy(() =>
  import('./ReportPicker').then((m) => ({ default: m.ReportPicker })),
);
const ReportReceipt = lazy(() =>
  import('./ReportReceipt').then((m) => ({ default: m.ReportReceipt })),
);
import styles from './ReportPage.module.scss';

export function warmFeedbackItemRoute(hash: string) {
  // Only the form's own address: elsewhere nobody would take the early catalog.
  if (!/^#\/feedback\/\d+\/?(?:\?|$)/.test(hash)) return;
  requestReportCatalog();
  void loadForm().catch(() => undefined);
}

/** The picker's height before its catalog arrives, so the form never moves when it mounts. */
const pickerSlot = (
  <div className={`${styles.page} ${styles.entryPicker}`} aria-hidden="true">
    <div className={styles.pickerSlot} />
  </div>
);

/**
 * A new item gets a fresh form (its own draft, render, and human check). The picker above it stays
 * mounted from item to item, so switching entries within a group is one pick. On a cold visit it
 * loads only once the form has settled: its code and catalog never compete with the tooltip.
 */
function FormForItem() {
  const { hash } = useParams();
  const [picker, setPicker] = useState(false);
  const settled = useCallback(() => setPicker(true), []);
  return (
    <>
      {picker ? (
        <LoadBoundary what="the list of items">
          <Suspense fallback={pickerSlot}>
            <ReportPicker embedded />
          </Suspense>
        </LoadBoundary>
      ) : (
        pickerSlot
      )}
      <LoadBoundary key={hash}>
        <ReportForm onSettled={settled} />
      </LoadBoundary>
    </>
  );
}

function LegacyFeedbackLink() {
  const { '*': path = '' } = useParams();
  const { search } = useLocation();
  const item = /^(\d+)\/?$/.exec(path)?.[1];
  return (
    <div className={styles.page}>
      <a
        href={feedbackUrl(item && Number(item) !== showcaseTooltipHash ? `/${item}${search}` : '')}
      >
        Send feedback at feedback.d2clarity.com
      </a>
    </div>
  );
}

/** Receipt and My reports state belongs to one report and one account: either change starts afresh. */
const useAccount = () => useAuthStore((state) => state.user?.login ?? '');

export function ReceiptForReport() {
  const { id } = useParams();
  const account = useAccount();
  return (
    <SkeletonSuspense label="Loading feedback…">
      <ReportReceipt key={`${id}:${account}`} />
    </SkeletonSuspense>
  );
}

export function MyReportsForAccount() {
  const account = useAccount();
  return (
    <SkeletonSuspense label="Loading feedback…">
      <MyReports key={account} />
    </SkeletonSuspense>
  );
}

/** The key: another page is tried afresh, not shown as failed too. */
const page = (key: string, element: ReactNode) => <LoadBoundary key={key}>{element}</LoadBoundary>;
const accountRoutes = [
  { path: 'mine', element: page('mine', <MyReportsForAccount />) },
  { path: 'r/:id', element: page('receipt', <ReceiptForReport />) },
];
const feedbackRoutes = [
  { index: true, element: page('picker', <ReportPicker />) },
  ...accountRoutes,
  { path: ':hash', element: <FormForItem /> },
];
const legacyRoutes = [...accountRoutes, { path: '*', element: <LegacyFeedbackLink /> }];

/**
 * The public report pages (#/report/*), mounted outside the editor workspace: a minimal header
 * (lockup, page title, the one sign-in control) and the picker, form, receipt, or My reports. It
 * loads neither the editor bundle nor the generator data.
 */
export function ReportPublicPage() {
  const phone = useMedia(phoneQuery);
  const base = useReportBase();
  const standalone = base === feedbackPath;
  const { pathname } = useLocation();
  const route = pathname.slice(base.length);
  const title = /^\/mine\/?$/.test(route)
    ? standalone
      ? 'My feedback'
      : 'My reports'
    : route.startsWith('/r/')
      ? 'Feedback receipt'
      : 'Feedback';
  const element = useRoutes(standalone ? feedbackRoutes : legacyRoutes);
  useEffect(() => {
    document.title = `${title} · Clarity`;
  }, [title]);
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        {standalone ? (
          <Link to={base} className={styles.brandLink} aria-label="Feedback home">
            <BrandMark />
          </Link>
        ) : (
          <a href={feedbackUrl()} className={styles.brandLink} aria-label="Feedback home">
            <Brand compact={phone} />
          </a>
        )}
        <span className={styles.title}>{title}</span>
        <span className={styles.headerEnd}>
          <ReportIdentityMenu />
        </span>
      </header>
      <main className={styles.main}>
        <SkeletonSuspense label="Loading feedback…">{element}</SkeletonSuspense>
      </main>
    </div>
  );
}

export default ReportPublicPage;
