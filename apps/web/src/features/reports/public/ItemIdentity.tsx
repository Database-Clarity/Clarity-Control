import type { ReportCatalogItem } from '../../../services/reports';
import styles from './ReportPage.module.scss';

const iconUrl = (icon: string) =>
  icon.startsWith('/') ? `https://www.bungie.net${icon}` : undefined;
/** The picker sets `find` when it loads. The form comes first, so it must not bring that code in. */
export const loadedIcons: { find?: (icon: string) => string | undefined } = {};

/** Icon, name, and "category · hash" for the item a report is about. */
export function ItemIdentity({
  item,
  category,
  hash,
}: {
  item: ReportCatalogItem;
  category: string;
  hash?: number;
}) {
  const loaded = loadedIcons.find?.(item.icon);
  const src = loaded ?? iconUrl(item.icon);
  return (
    <div className={styles.item}>
      {src ? (
        <img
          className={styles.icon}
          src={src}
          alt=""
          width={36}
          height={36}
          decoding={loaded ? 'sync' : undefined}
        />
      ) : (
        <span className={styles.icon} aria-hidden="true" />
      )}
      <div className={styles.itemText}>
        <h1 className={styles.itemName} title={item.name}>
          {item.name}
        </h1>
        <p className={styles.itemMeta} title={hash ? `${category} · ${hash}` : category}>
          {category}
          {hash !== undefined && <span className={styles.itemHash}> · {hash}</span>}
        </p>
      </div>
    </div>
  );
}
