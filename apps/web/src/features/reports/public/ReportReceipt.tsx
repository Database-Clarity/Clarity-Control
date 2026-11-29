import { SkeletonBoundary } from '../../../ui/Skeleton';
import { useEffect, useState } from 'react';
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
import { Dialog } from '../../../ui/Dialog';
import { rememberSecret, storedSecret } from './draft';
import type { ReceiptState } from './ReportForm';
import { reportCatalog } from './tooltipRender';
import styles from './ReportPage.module.scss';
import { plainError } from '../../../services/httpError';
import { InlineAlert } from '../../../ui/InlineAlert';
import { reportRejectReasons } from '../../../../../../packages/core/src/reports/schemas';
import { ReportScreenshots } from '../ReportScreenshots';
import { categoryLabels } from './draft';

export const statusText: Record<string, string> = {
  open: 'Editors see it the next time they work on this tooltip.',
  triaged: 'An editor has looked at it and will work on it.',
  fixed: 'Fixed: the corrected text goes live with the next publish.',
  closed: 'Closed.',
  rejected: 'Closed without a change.',
  duplicate: 'Closed as a duplicate of another report.',
  spam: 'Closed.',
  withdrawn: 'Withdrawn: its text, links, and screenshots were deleted.',
};
/** What the reporter sees as the status word (spam reads as closed). */
export const statusLabel = (status: string) => (status === 'spam' ? 'closed' : status);
export const withdrawable = (status: string) => status === 'open' || status === 'triaged';

/** The canonical receipt link: the only key to an anonymous report. */
export function receiptLink(id: string, secret: string): string {
  return `${location.origin}${location.pathname}#/report/r/${id}?w=${encodeURIComponent(secret)}`;
}

/** #/report/r/<id>: status, the editors' note, the receipt link, Withdraw. */
export function ReportReceipt() {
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
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);

  // The secret moves from the location into this tab's storage before anything renders it.
  useEffect(() => {
    if (!fromLink) return;
    rememberSecret(id, fromLink);
    setStored(fromLink);
    navigate({ pathname: `/report/r/${id}`, search: '' }, { replace: true, state: location.state });
  }, [fromLink, id, navigate, location.state]);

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
            ? `There is no report ${id}. It may have been deleted.`
            : error instanceof ReportApiError
              ? error.message
              : 'The report could not load.',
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

  useEffect(() => {
    if (name || !detail) return;
    let live = true;
    reportCatalog().then(
      (catalog) => live && setName(catalog.items[String(detail.viewed_hash)]?.name ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [detail, name]);

  const status = detail?.status ?? receipt?.status;
  const own = Boolean(detail);
  const withdraw = async () => {
    setWithdrawing(true);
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
    } catch (error) {
      setProblem(
        error instanceof ReportApiError ? error.message : 'The report could not be withdrawn.',
      );
      setConfirming(false);
    } finally {
      setWithdrawing(false);
    }
  };

  const link = secret ? receiptLink(id, secret) : null;
  // New fallback reports store the evidence language here. Legacy rows store the request.
  const lang =
    detail?.seen_lang === 'en' ? detail.lang : (detail?.seen_lang ?? detail?.lang ?? sent?.lang);
  const notes = detail?.notes.length ?? sent?.notes;
  const owner = detail?.owner_hash ?? sent?.owner;
  const meta = [
    name,
    lang && languageLabel(lang),
    notes !== undefined && `${notes} ${notes === 1 ? 'note' : 'notes'}`,
  ].filter(Boolean);
  const closedNote = detail?.closed_note ?? receipt?.closed_note;
  const verdict =
    closedNote && Object.hasOwn(reportRejectReasons, closedNote)
      ? reportRejectReasons[closedNote as keyof typeof reportRejectReasons]
      : closedNote;
  const response = detail?.response;
  const showSubmission = detail && detail.status !== 'withdrawn';

  return (
    <div className={`${styles.page} ${styles.receipt}`}>
      <h1 className={styles.receiptTitle}>
        Report {id}
        {sent && status !== 'withdrawn' ? ' sent' : ''}
      </h1>
      {(meta.length > 0 || status) && (
        <p className={styles.receiptMeta}>
          {meta.join(' · ')}
          {status && (
            <>
              {meta.length > 0 && ' · '}
              <span className={styles.status} data-status={statusLabel(status)}>
                {statusLabel(status)}
              </span>
            </>
          )}
        </p>
      )}
      <SkeletonBoundary
        pending={!status}
        error={!!problem}
        identity={id}
        label="Loading the report…"
      >
        {status && <p className={styles.muted}>{statusText[status]}</p>}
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
      {showSubmission && (
        <section className={styles.submitted} aria-label="Submitted report">
          <h2 className={styles.heading}>Submitted report</h2>
          {detail.seen_lang && detail.seen_lang !== detail.lang && (
            <p className={styles.muted}>
              Reported for{' '}
              {languageLabel(detail.seen_lang === 'en' ? detail.lang : detail.seen_lang)} ·{' '}
              {languageLabel(detail.seen_lang === 'en' ? detail.seen_lang : detail.lang)} fallback
            </p>
          )}
          <p className={styles.label}>{categoryLabels[detail.category]}</p>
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
        <>
          <label className={styles.label} htmlFor="receipt-link">
            {sent && status !== 'withdrawn'
              ? 'Check its status any time at this link:'
              : 'Receipt link'}
          </label>
          <textarea
            id="receipt-link"
            className={styles.receiptLink}
            readOnly
            rows={2}
            value={link}
            onFocus={(event) => event.currentTarget.select()}
          />
          {status !== 'withdrawn' && (
            <p className={styles.muted}>
              {user
                ? 'Keep this link to check or withdraw this report; it is also under My reports.'
                : 'Keep this link: it is the only way to check or withdraw an anonymous report.'}
            </p>
          )}
        </>
      )}
      <div className={styles.actions}>
        {link && (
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
        )}
        {owner !== undefined && (
          <Link className={styles.linkButton} to={`/t/${owner}`}>
            View this tooltip
          </Link>
        )}
        {own && status && withdrawable(status) && (
          <button type="button" className={styles.dangerText} onClick={() => setConfirming(true)}>
            Withdraw…
          </button>
        )}
      </div>
      <p className={styles.muted} hidden={!user && status === 'withdrawn'}>
        {user ? (
          <>
            Find every report you sent under <Link to="/report/mine">My reports</Link>.
          </>
        ) : (
          'Anonymous reports have no notifications; sign in next time to find your reports under your name.'
        )}
      </p>
      <Link className={`${styles.button} ${styles.another}`} to="/report">
        Report another issue
      </Link>
      {confirming && (
        <Dialog
          title={`Withdraw report ${id}?`}
          compact
          busy={withdrawing}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <button
                type="button"
                className={styles.danger}
                onClick={() => void withdraw()}
                disabled={withdrawing}
              >
                {withdrawing ? 'Withdrawing…' : 'Withdraw report'}
              </button>
              <button type="button" className={styles.button} onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </>
          }
        >
          <p>Its text, links, and screenshots are deleted now. This cannot be undone.</p>
        </Dialog>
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
