import { useEffect } from 'react';
import { useRouteError } from 'react-router-dom';
import { reloadPage } from './services/reload';
import { InlineAlert } from './ui/InlineAlert';

/** In place of the whole site, when nothing closer caught the error. */
export function SiteError() {
  const error = useRouteError();
  useEffect(() => console.error(error), [error]);
  return (
    <main style={{ padding: '1rem' }}>
      <InlineAlert onRetry={() => void reloadPage()} retryLabel="Reload">
        Something went wrong, and this page stopped working.
      </InlineAlert>
    </main>
  );
}
