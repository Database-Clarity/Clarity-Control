import { useEffect } from 'react';
import { useRouteError } from 'react-router-dom';
import { PartFailed } from './ui/LoadBoundary';

/** In place of the whole site, when nothing closer caught the error. */
export function SiteError() {
  const error = useRouteError();
  useEffect(() => console.error(error), [error]);
  return (
    <main style={{ padding: '1rem' }}>
      <PartFailed error={error} />
    </main>
  );
}
