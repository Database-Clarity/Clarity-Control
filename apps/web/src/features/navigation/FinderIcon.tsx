import { memo, useEffect, useState, type ComponentPropsWithoutRef } from 'react';
import { loadedIcon } from '../../services/iconFiles';
import styles from './FinderPicker.module.scss';

const bungie = 'https://www.bungie.net';
/** The icon URL the preview header uses: a manifest path on bungie.net, or an https URL. */
export function finderIconUrl(icon: string | undefined): string | undefined {
  if (!icon) return undefined;
  const url = icon.startsWith('/') ? `${bungie}${icon}` : icon;
  return /^https:\/\//i.test(url) ? url : undefined;
}

/**
 * Icons that mounted in one commit get their image together, once that commit has painted: the
 * frame that opens a list draws the rows (with empty icon boxes) and never waits on image work.
 */
const waiting = new Set<() => void>();
let scheduled = false;
export function afterPaint(show: () => void) {
  waiting.add(show);
  if (scheduled) return;
  scheduled = true;
  const flush = () => {
    scheduled = false;
    const all = [...waiting];
    waiting.clear();
    for (const run of all) run();
  };
  // rAF runs before the next paint; the task it queues runs after that paint.
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => setTimeout(flush, 0));
  else setTimeout(flush, 0);
}

/**
 * A game icon. One whose file has loaded (services/iconFiles.ts) is drawn in the same frame as the
 * things around it. Until then, and for one that no file holds, it comes from Bungie.
 */
export function GameIcon({
  icon,
  alt = '',
  ...props
}: Omit<ComponentPropsWithoutRef<'img'>, 'src' | 'decoding'> & { icon: string | undefined }) {
  const loaded = loadedIcon(icon);
  const url = loaded ?? finderIconUrl(icon);
  // A picture that has yet to arrive gets a new element: the old one would show the last picture.
  return url ? (
    <img
      {...props}
      key={loaded ? 'loaded' : url}
      src={url}
      alt={alt}
      decoding={loaded ? 'sync' : 'async'}
    />
  ) : null;
}

/**
 * A row's icon in a fixed box, so rows never shift. A loaded icon comes with its row. Any other
 * arrives just after the row first paints, is loaded lazily, and is decoded off the main thread;
 * nothing waits for it, and a missing or failed icon leaves the box empty.
 */
export const FinderIcon = memo(function FinderIcon({
  icon,
  immediate = false,
}: {
  icon?: string;
  /** An already visible selection starts loading in the same commit as its label. */
  immediate?: boolean;
}) {
  const url = finderIconUrl(icon);
  const [shown, setShown] = useState(false);
  // A failure belongs to its URL: a recycled row that gets another icon shows it again.
  const [failed, setFailed] = useState<string>();
  const now = immediate || loadedIcon(icon) !== undefined;
  useEffect(() => {
    if (now || shown || !url) return;
    let live = true;
    afterPaint(() => live && setShown(true));
    return () => {
      live = false;
    };
  }, [now, shown, url]);
  return (
    <span className={styles.icon} aria-hidden="true">
      {(now || shown) && url && url !== failed && (
        <GameIcon
          icon={icon}
          loading={now ? 'eager' : 'lazy'}
          draggable={false}
          onError={() => setFailed(url)}
        />
      )}
    </span>
  );
});
