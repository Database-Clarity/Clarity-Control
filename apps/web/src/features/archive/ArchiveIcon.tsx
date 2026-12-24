import { useState } from 'react';
import { bungieIcon } from '../../services/iconFiles';
import { GameIcon } from '../navigation/FinderIcon';

export function ArchiveIcon({ icon }: { icon?: string }) {
  const [failed, setFailed] = useState<string>();
  if (failed === icon || !bungieIcon(icon))
    return (
      <span role="img" aria-label="Icon no longer available" title="Icon no longer available">
        ◇
      </span>
    );
  return (
    <GameIcon
      icon={icon}
      onError={() => setFailed(icon)}
      style={{ width: 48, height: 48, background: 'var(--icon-tile)' }}
    />
  );
}
