import { SkeletonBoundary } from '../../../ui/Skeleton';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { languageLabel } from '../../../languageLabels';
import {
  reportReceipt,
  viewOwnReport,
  withdrawReport,
  type ReporterDetail,
  type ReportReceipt as Receipt,
} from '../../../services/reportAccount';
import { ReportApiError } from '../../../services/reports';
import { useAuthStore } from '../../../stores/auth';
import { Popover } from '../../../ui/Popover';
import { rememberSecret, storedSecret } from './draft';
import type { ReceiptState } from './ReportForm';
import { reportCatalog } from './catalogCache';
import { reportVersion } from './versions';
import styles from './ReportPage.module.scss';
import { plainError } from '../../../services/httpError';
import { InlineAlert } from '../../../ui/InlineAlert';
import { reportRejectReasons } from '../../../../../../packages/core/src/reports/schemas';
import { ReportScreenshots } from '../ReportScreenshots';
import { categoryLabels } from './draft';
import { feedbackPath, feedbackUrl, useReportBase } from './feedbackRoutes';

/** What the status means, after its word. */
export const statusText: Record<string, string> = {
  open: 'Editors see it the next time they work on this tooltip.',
  triaged: 'An editor has looked at it and will work on it.',
  fixed: 'The corrected text goes live with the next publish.',
  closed: '',
  rejected: 'Closed without a change.',
  duplicate: 'Closed because someone already sent the same feedback.',
  spam: '',
  withdrawn: 'Its text, links, and screenshots were deleted.',
};
/** The editors' closing reason in words; their own text stays as written. */
export const closedText = (note: string) =>
  Object.hasOwn(reportRejectReasons, note)
    ? reportRejectReasons[note as keyof typeof reportRejectReasons]
    : note;

/** What the reporter sees as the status word (spam reads as closed). */
export const statusLabel = (status: string) => (status === 'spam' ? 'closed' : status);
export const withdrawable = (status: string) => status === 'open' || status === 'triaged';

/** The canonical receipt link: the only key to an anonymous report. */
export function receiptLink(id: string, secret: string): string {
  return feedbackUrl(`/r/${encodeURIComponent(id)}?w=${encodeURIComponent(secret)}`);
}

/** #/report/r/<id>: status, the editors' note, the receipt link, Withdraw. */
export function ReportReceipt() {
  const base = useReportBase();
  const standalone = base === feedbackPath;
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const sent = (location.state as ReceiptState | null)?.sent
    ? (location.state as ReceiptState)
    : null;
  const user = useAuthStore((state) => state.user);
  const authLoading = useAuthStore((state) => state.loading);
  const fromLink = params.get('w');
  const [stored, setStored] = useState(() => storedSecret(id));
  const secret = fromLink ?? stored;
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [detail, setDetail] = useState<ReporterDetail | null>(null);
  const [name, setName] = useState<string | null>(sent?.name ?? null);
  const [version, setVersion] = useState(sent?.version);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  // After sending, the button that had the focus is gone with the form: the receipt takes it.
  const heading = useRef<HTMLHeadingElement>(null);
  const justSent = Boolean(sent);
  useEffect(() => {
    if (justSent) heading.current?.focus();
  }, [justSent]);

  // The secret moves from the location into this tab's storage before anything renders it.
  useEffect(() => {
    if (!fromLink) return;
    rememberSecret(id, fromLink);
    setStored(fromLink);
    navigate({ pathname: `${base}/r/${id}`, search: '' }, { replace: true, state: location.state });
  }, [base, fromLink, id, navigate, location.state]);

  useEffect(() => {
    if (authLoading) return;
    const controller = new AbortController();
    const live = () => !controller.signal.aborted;
    reportReceipt(id, controller.signal).then(
      (value) => live() && setReceipt(value),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(
          error instanceof ReportApiError && error.status === 404
            ? `Feedback ${id} could not be found. It may have been deleted.`
            : error instanceof ReportApiError
              ? error.message
              : 'Feedback could not load.',
        );
      },
    );
    if (secret || user)
      viewOwnReport(id, secret, controller.signal).then(
        (value) => live() && setDetail(value),
        () => live() && setDetail(null),
      );
    return () => controller.abort();
  }, [id, secret, user, authLoading]);

  // A receipt opened from its link names the item and, for enhanced pairs, the reported version.
  useEffect(() => {
    if (sent || !detail) return;
    let live = true;
    reportCatalog().then(
      (catalog) => {
        if (!live) return;
        setName(catalog.items[String(detail.viewed_hash)]?.name ?? null);
        setVersion(reportVersion(catalog, detail.viewed_hash, detail.variant));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [detail, sent]);

  const status = detail?.status ?? receipt?.status;
  const own = Boolean(detail);
  const withdraw = async () => {
    if (withdrawing) return;
    setWithdrawing(true);
    setRefused(null);
    try {
      const result = await withdrawReport(id, secret);
      setReceipt({ status: result.status, closed_note: null });
      setDetail((current) =>
        current
          ? {
              ...current,
              status: result.status,
              response: null,
              closed_note: null,
              note: '',
              notes: [],
              links: '[]',
              source_url: null,
              files_count: 0,
              reopened_at: null,
              reopened_from: null,
            }
          : current,
      );
      setConfirming(false);
      // Its button goes with the report.
      heading.current?.focus();
    } catch (error) {
      // Said where the button is; the popover stays for another try.
      setRefused(
        error instanceof ReportApiError ? error.message : 'Feedback could not be withdrawn.',
      );
      setConfirming(true);
    } finally {
      setWithdrawing(false);
    }
  };

  const link = secret ? receiptLink(id, secret) : null;
  const lang = detail?.seen_lang ?? detail?.lang ?? sent?.lang;
  const notes = detail?.notes.length ?? sent?.notes ?? 0;
  const overall = detail ? Boolean(detail.note) : sent?.overall;
  const owner = detail?.owner_hash ?? sent?.owner;
  const meta = [
    name,
    version,
    lang && languageLabel(lang),
    notes > 0 && `${notes} ${notes === 1 ? 'note' : 'notes'}`,
    overall && 'Overall note',
  ].filter(Boolean);
  const closedNote = detail?.closed_note ?? receipt?.closed_note;
  const verdict = closedNote && closedText(closedNote);
  const response = detail?.response;
  const showSubmission = detail && detail.status !== 'withdrawn';

  return (
    <div className={`${styles.page} ${styles.receipt}`}>
      <div>
        <h1 className={styles.pageTitle} ref={heading} tabIndex={-1}>
          {sent && status !== 'withdrawn' ? 'Feedback sent' : `Feedback ${id}`}
        </h1>
        {meta.length > 0 && (
          <p className={styles.lead}>
            {meta.join(' · ')}
            {/* The title names it everywhere else. */}
            {sent && status !== 'withdrawn' && (
              <>
                {' · '}
                <span className={styles.reportId}>{id}</span>
              </>
            )}
          </p>
        )}
      </div>
      <SkeletonBoundary pending={!status} error={!!problem} identity={id} label="Loading feedback…">
        {status && (
          <p>
            <span className={styles.status} data-status={statusLabel(status)}>
              {statusLabel(status)}
            </span>
            . {statusText[status]}
          </p>
        )}
        {detail?.reopened_at && status && withdrawable(status) && (
          <p className={styles.muted}>
            Reopened for review
            {detail.reopened_from && ` · previously ${statusLabel(detail.reopened_from)}`}
          </p>
        )}
        {verdict && status !== 'withdrawn' && (
          <p className={styles.closedNote}>
            <span className={styles.label}>
              {status && withdrawable(status) ? 'Previous verdict' : 'Editors’ note'}
            </span>{' '}
            {verdict}
          </p>
        )}
        {response && status !== 'withdrawn' && (
          <div className={styles.closedNote}>
            <span className={styles.label}>Response from {response.by}</span>
            <p className={styles.submittedText}>{response.text}</p>
          </div>
        )}
      </SkeletonBoundary>
      {problem && <InlineAlert>{plainError(problem)}</InlineAlert>}
      {sent && sent.uploads.length > 0 && (
        <InlineAlert>
          {sent.uploads.map((line) => (
            <span key={line} className={styles.alertLine}>
              {line}
            </span>
          ))}
        </InlineAlert>
      )}
      {link && (
        <section className={styles.keep}>
          <label className={styles.label} htmlFor="receipt-link">
            {sent && status !== 'withdrawn'
              ? 'Check its status any time at this link:'
              : 'Receipt link'}
          </label>
          <div className={styles.keepRow}>
            <textarea
              id="receipt-link"
              className={styles.receiptLink}
              readOnly
              rows={2}
              value={link}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className={styles.button}
              onClick={() =>
                void navigator.clipboard?.writeText(link).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          {status !== 'withdrawn' && (
            <p className={styles.muted}>
              {user
                ? 'Use this link or My feedback to check the status or withdraw your feedback.'
                : 'Keep this link. It is the only way to check or withdraw anonymous feedback.'}
            </p>
          )}
        </section>
      )}
      {showSubmission && (
        <section className={styles.submitted} aria-label="Submitted report">
          <h2 className={styles.heading}>Submitted report</h2>
          {detail.seen_lang && detail.seen_lang !== detail.lang && (
            <p className={styles.muted}>
              Reported for {languageLabel(detail.seen_lang)} · {languageLabel(detail.lang)} fallback
            </p>
          )}
          {detail.notes.length === 0 && (
            <p className={styles.label}>{categoryLabels[detail.category]}</p>
          )}
          {detail.notes.length > 0 && (
            <ol>
              {detail.notes.map((note) => (
                <li key={note.n}>
                  <span className={styles.label}>
                    {note.whole ? 'Whole tooltip · ' : ''}
                    {categoryLabels[note.category]}
                  </span>
                  {note.exact && <q className={styles.quote}>{note.exact}</q>}
                  <p className={styles.submittedText}>{note.text}</p>
                </li>
              ))}
            </ol>
          )}
          {detail.note && (
            <div>
              <span className={styles.label}>Overall note</span>
              <p className={styles.submittedText}>{detail.note}</p>
            </div>
          )}
          {receiptLinks(detail.links, detail.source_url).map(([label, url], index) => (
            <p key={`${label}:${index}`} className={styles.submittedText}>
              {label}
              {' · '}
              <a href={url} target="_blank" rel="noopener noreferrer">
                {url}
              </a>
            </p>
          ))}
          {detail.files_count > 0 && <ReportScreenshots id={id} count={detail.files_count} />}
        </section>
      )}
      <div className={styles.actions}>
        {owner !== undefined &&
          (standalone ? (
            <Link
              className={styles.linkButton}
              to={`${base}/${detail?.viewed_hash ?? sent?.viewed ?? owner}`}
            >
              View this tooltip
            </Link>
          ) : (
            <Link className={styles.linkButton} to={`/t/${owner}`}>
              View this tooltip
            </Link>
          ))}
        {own && status && withdrawable(status) && (
          <Popover
            label={`Withdraw feedback ${id}`}
            trigger="Withdraw…"
            className={styles.dangerText}
            align="start"
            width={320}
            contain
            open={confirming}
            onOpenChange={(open) => {
              // It cannot be stopped any more, so it does not look stopped.
              if (withdrawing) return;
              setConfirming(open);
              setRefused(null);
            }}
            contentKey={refused}
          >
            {(close) => (
              <div className={styles.confirm}>
                <p>Its text, links, and screenshots are deleted now. This cannot be undone.</p>
                {refused && <InlineAlert>{plainError(refused)}</InlineAlert>}
                <div className={styles.confirmActions}>
                  <button
                    type="button"
                    data-autofocus
                    className={styles.button}
                    aria-disabled={withdrawing || undefined}
                    onClick={() => !withdrawing && close()}
                  >
                    Keep it
                  </button>
                  <button
                    type="button"
                    className={styles.danger}
                    onClick={() => void withdraw()}
                    aria-disabled={withdrawing || undefined}
                  >
                    {withdrawing ? 'Withdrawing…' : 'Withdraw feedback'}
                  </button>
                </div>
              </div>
            )}
          </Popover>
        )}
      </div>
      <p className={styles.muted} hidden={!user && status === 'withdrawn'}>
        {user ? (
          <>
            Find everything you sent under{' '}
            <Link to={`${base}/mine`}>{standalone ? 'My feedback' : 'My reports'}</Link>.
          </>
        ) : (
          'Sign in next time to find your feedback under your name and see status changes.'
        )}
      </p>
      {standalone ? (
        <Link className={styles.button} to={base}>
          Send more feedback
        </Link>
      ) : (
        <a className={styles.button} href={feedbackUrl()}>
          Send more feedback
        </a>
      )}
    </div>
  );
}

function receiptLinks(links: string | undefined, source: string | null | undefined) {
  let video: unknown = [];
  try {
    if (links) video = JSON.parse(links);
  } catch {
    // An older receipt can omit evidence links.
  }
  const urls: [string, unknown][] = [
    ...(Array.isArray(video) ? video.map((url): [string, unknown] => ['Video', url]) : []),
    ['Source', source],
  ];
  return urls.filter(
    (link): link is [string, string] =>
      typeof link[1] === 'string' && /^https:\/\/\S+$/.test(link[1]),
  );
}
