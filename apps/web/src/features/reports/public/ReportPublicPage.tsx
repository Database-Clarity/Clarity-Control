import { SkeletonSuspense } from '../../../ui/Skeleton';
import { LoadBoundary } from '../../../ui/LoadBoundary';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useParams, useRoutes } from 'react-router-dom';
import { useAuthStore } from '../../../stores/auth';
import { compactQuery, phoneQuery, useMedia } from '../../../ui/useMedia';
import { Brand } from '../../navigation/Brand';
import { finderCategoryId, groupings } from '../../navigation/finderCategories';
import { ClarityLogo } from './ClarityLogo';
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

/** The header's place for an open item's picker on wide windows, as in the editor's header. */
const HeaderFinder = createContext<RefObject<HTMLDivElement | null> | null>(null);

/** The picker's height before its catalog arrives, so the form never moves when it mounts. */
const pickerSlot = (grouped: boolean) => (
  <div className={`${styles.page} ${styles.entryPicker}`} aria-hidden="true">
    <div className={styles.pickerSlot} data-grouped={grouped || undefined} />
  </div>
);

/**
 * A new item gets a fresh form (its own draft, render, and human check). The picker above it stays
 * mounted from item to item, so switching entries within a group is one pick. Wide windows show it in
 * the header, so the page starts with the tooltip. On a cold visit it loads only once the form has settled: its code and catalog never compete with the tooltip.
 */
function FormForItem() {
  const { hash } = useParams();
  const { search } = useLocation();
  const [picker, setPicker] = useState(false);
  const settled = useCallback(() => setPicker(true), []);
  const compact = useMedia(compactQuery);
  // What was typed in the finder: it is another one after a change of width.
  const typed = useRef('');
  // Read once the form has settled: the header is mounted long before.
  const header = useContext(HeaderFinder)?.current;
  const category = finderCategoryId(new URLSearchParams(search).get('category') ?? '');
  const slot = compact ? pickerSlot(Object.hasOwn(groupings, category)) : null;
  const finder = picker ? (
    <LoadBoundary what="the list of items">
      <Suspense fallback={slot}>
        <ReportPicker embedded typed={typed} />
      </Suspense>
    </LoadBoundary>
  ) : (
    slot
  );
  return (
    <>
      {compact ? finder : picker && header && createPortal(finder, header)}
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
 * (logo, page title, the one sign-in control) and the picker, form, receipt, or My reports. It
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
  const finder = useRef<HTMLDivElement>(null);
  const element = useRoutes(standalone ? feedbackRoutes : legacyRoutes);
  useEffect(() => {
    document.title = `${title} · Clarity`;
  }, [title]);
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerRow}>
          {standalone ? (
            <Link to={base} className={styles.brandLink} aria-label="Feedback home">
              <ClarityLogo />
              <span className={styles.title}>Feedback</span>
            </Link>
          ) : (
            <>
              <a href={feedbackUrl()} className={styles.brandLink} aria-label="Feedback home">
                <Brand compact={phone} />
              </a>
              <span className={styles.title}>{title}</span>
            </>
          )}
          <div className={styles.headerFinder} ref={finder} />
          <span className={styles.headerEnd}>
            <ReportIdentityMenu />
          </span>
        </div>
      </header>
      <HeaderFinder.Provider value={finder}>
        <main className={styles.main}>
          <SkeletonSuspense label="Loading feedback…">{element}</SkeletonSuspense>
        </main>
      </HeaderFinder.Provider>
    </div>
  );
}

export default ReportPublicPage;
