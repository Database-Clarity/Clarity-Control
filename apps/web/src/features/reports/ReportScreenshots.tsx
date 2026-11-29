import { useEffect, useState } from 'react';
import { Dialog } from '../../ui/Dialog';
import { maxReportFiles } from '../../../../../packages/core/src/reports/attachments';
import { fetchScreenshot, type ReportScreenshot } from './fileClient';
import styles from './pane/ReportsPane.module.scss';
export function ReportScreenshots({ id, count }: { id: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [images, setImages] = useState<{ n: number; image: ReportScreenshot | 'error' }[] | null>(
    null,
  );
  const [zoom, setZoom] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const urls: string[] = [];
    // files_count is how many survive, not the highest slot (deleting 1 of 2 leaves slot 2):
    // probe every slot (the Worker keeps at most three) and show the ones that answer.
    void Promise.all(
      Array.from({ length: maxReportFiles }, (_, i) => i + 1).map((n) =>
        fetchScreenshot(id, n).then(
          (image) => {
            if (image && live) urls.push(image.url);
            else if (image) URL.revokeObjectURL(image.url);
            return { n, image };
          },
          () => ({ n, image: 'error' as const }),
        ),
      ),
    ).then((result) => {
      if (live) setImages(result.flatMap(({ n, image }) => (image ? [{ n, image }] : [])));
    });
    return () => {
      live = false;
      for (const url of urls) URL.revokeObjectURL(url);
      setImages(null);
    };
  }, [open, id, count]);
  const shownImage =
    zoom === null ? null : (images?.find((image) => image.n === zoom)?.image ?? null);
  return (
    <div className={styles.shots}>
      <button
        type="button"
        className={styles.linkButton}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        {open ? '▾' : '▸'} {count} {count === 1 ? 'screenshot' : 'screenshots'}
      </button>
      {open && (
        <span className={styles.thumbs}>
          {images === null && <span className={styles.meta}>Loading…</span>}
          {images?.length === 0 && <span className={styles.meta}>Screenshots removed</span>}
          {images?.map(({ n, image }) =>
            image === 'error' ? (
              <span key={n} className={styles.meta}>
                Cannot load {n}
              </span>
            ) : (
              <button
                key={n}
                type="button"
                className={image.name ? styles.namedThumb : styles.thumb}
                aria-label={`Open screenshot ${n}${image.name ? ` (${image.name})` : ''}`}
                onClick={(event) => {
                  event.stopPropagation();
                  setZoom(n);
                }}
              >
                <img src={image.url} alt="" />
                {image.name && <span>{image.name}</span>}
              </button>
            ),
          )}
        </span>
      )}
      {shownImage && shownImage !== 'error' && (
        <Dialog title={shownImage.name || `Screenshot ${zoom}`} onClose={() => setZoom(null)}>
          <img
            className={styles.full}
            src={shownImage.url}
            alt={shownImage.name || `Screenshot ${zoom} of ${id}`}
          />
          {shownImage.note && <p className={styles.noteText}>{shownImage.note}</p>}
        </Dialog>
      )}
    </div>
  );
}
