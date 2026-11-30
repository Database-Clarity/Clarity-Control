import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Segmented } from '../../ui/RightPane';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import styles from './Admin.module.scss';

export type ManagementSection = 'team' | 'marks' | 'snippets' | 'worklists' | 'ui';
const sections: readonly { value: ManagementSection; label: string; to: string }[] = [
  { value: 'team', label: 'Team', to: '/management/team' },
  { value: 'marks', label: 'Marks', to: '/management/marks' },
  { value: 'snippets', label: 'Snippets', to: '/management/snippets' },
  { value: 'worklists', label: 'Worklists', to: '/management/worklists' },
  { value: 'ui', label: 'UI gallery', to: '/management/ui' },
];

export function sectionOf(param: string | undefined): Exclude<ManagementSection, 'ui'> {
  return param === 'marks' || param === 'snippets' || param === 'worklists' ? param : 'team';
}

/** Management's heading line: the title and its five sections (each has its own URL). */
export function ManagementHeader({
  section,
  children,
}: {
  section: ManagementSection;
  /** The section's own tools on the same line (desktop). */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const phone = useMedia(phoneQuery);
  const go = (value: ManagementSection) => {
    if (value !== section) void navigate(sections.find((entry) => entry.value === value)!.to);
  };
  return (
    <header className={styles.head}>
      <h1>Management</h1>
      {phone ? (
        <div className={styles.tabs} role="group" aria-label="Management sections">
          {/* The UI gallery is a desktop tool: it leaves the phone strip (spec 3.1). */}
          {sections
            .filter((entry) => entry.value !== 'ui' || section === 'ui')
            .map((entry) => (
              <button
                key={entry.value}
                type="button"
                aria-pressed={entry.value === section}
                onClick={() => go(entry.value)}
              >
                {entry.label}
              </button>
            ))}
        </div>
      ) : (
        <Segmented label="Management sections" value={section} options={sections} onChange={go} />
      )}
      {children}
    </header>
  );
}
