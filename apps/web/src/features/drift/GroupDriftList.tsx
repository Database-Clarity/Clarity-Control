import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../../stores/auth';
import type { EditorData } from '../../stores/data';
import { GroupRemoveControl } from '../tooltip/GroupRemoveControl';
import { groupDrift } from './groupDrift';
import styles from './Status.module.scss';

/** Maintainers: grouped perks that Bungie changed so that they no longer fit their group. */
export function GroupDriftList({ data }: { data: EditorData }) {
  const maintainer = useAuthStore((state) => state.user?.role === 'maintainer');
  const drift = useMemo(() => (maintainer ? groupDrift(data) : []), [data, maintainer]);
  if (!drift.length) return null;
  return (
    <section className={styles.card} aria-label="Changed groups">
      <h2>Changed groups</h2>
      {drift.map(({ hash, text, members }) => (
        <div key={hash}>
          <p>
            {text}
            {(data.items[hash] || data.bundle.tooltips[hash]) && (
              <>
                {' '}
                <Link to={`/t/${hash}`}>Open</Link>
              </>
            )}
          </p>
          {(members ?? [hash]).map((member) => {
            const name = data.items[member]?.name ?? '';
            return (
              <div key={member} className={styles.withAction}>
                {members && (
                  <span>
                    {name || 'Tooltip'} ({member})
                  </span>
                )}
                <GroupRemoveControl hash={member} name={name} />
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
