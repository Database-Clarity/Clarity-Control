import type { ReportCatalogItem } from '../../../services/reports';
import { GameIcon } from '../../navigation/FinderIcon';
import styles from './ReportPage.module.scss';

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
  return (
    <div className={styles.item}>
      {item.icon.startsWith('/') ? (
        <GameIcon className={styles.icon} icon={item.icon} width={36} height={36} />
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
