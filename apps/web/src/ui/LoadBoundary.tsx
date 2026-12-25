import { Component, type ReactNode } from 'react';
import { missingCode, plainError } from '../services/httpError';
import { reloadPage } from '../services/reload';
import { InlineAlert } from './InlineAlert';

/**
 * Around every page and panel whose code loads later: when that fails, the message takes its place
 * and the rest of the page stays. There is no Retry: WebKit remembers a file that failed, and after
 * an update of the site the file is gone. The page never reloads by itself.
 */
export class LoadBoundary extends Component<
  {
    children: ReactNode;
    what?: string;
    /** Nobody asked for it yet. */
    quiet?: boolean;
    onFail?(): void;
  },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail?.();
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.quiet) return null;
    return <LoadFailed what={this.props.what} />;
  }
}

function LoadFailed({ what = 'This page' }: { what?: string }) {
  return (
    <InlineAlert onRetry={() => void reloadPage()} retryLabel="Reload">
      {what} could not be loaded. The site may have been updated since you opened it.
    </InlineAlert>
  );
}

/** For work that loads code on its way: a missing file gets the same message as above. */
export function ErrorAlert({
  error,
  what,
  onRetry,
}: {
  error: unknown;
  what?: string;
  onRetry?(): void;
}) {
  return missingCode(error) ? (
    <LoadFailed what={what} />
  ) : (
    <InlineAlert onRetry={onRetry}>{plainError(error)}</InlineAlert>
  );
}
