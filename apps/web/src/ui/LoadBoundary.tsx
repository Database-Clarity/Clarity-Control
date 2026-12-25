import { Component, type ErrorInfo, type ReactNode } from 'react';
import { missingCode, plainError } from '../services/httpError';
import { reloadPage } from '../services/reload';
import { InlineAlert } from './InlineAlert';

/**
 * Around every page and panel whose code loads later: when that fails, the message takes its place
 * and the rest of the page stays. There is no Retry: WebKit remembers a file that failed, and after
 * an update of the site the file is gone. The page never reloads by itself. A crash while it draws
 * is caught too, and says so: it must not pass for an update of the site.
 */
export class LoadBoundary extends Component<
  {
    children: ReactNode;
    /** As in the middle of a sentence: "this page". */
    what?: string;
    /** Nobody asked for it yet: a missing file and a crash both wait until somebody does. */
    quiet?: boolean;
    onFail?(): void;
  },
  { failure?: { error: unknown } }
> {
  state: { failure?: { error: unknown } } = {};
  static getDerivedStateFromError(error: unknown) {
    return { failure: { error } };
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    // React writes the error to the console itself. Preact, which Feedback runs on, does not, and
    // it gives no stack.
    if (!info.componentStack) console.error(error);
    this.props.onFail?.();
  }
  render() {
    const { failure } = this.state;
    if (!failure) return this.props.children;
    if (this.props.quiet) return null;
    return <PartFailed error={failure.error} what={this.props.what} />;
  }
}

export function PartFailed({ error, what = 'this page' }: { error: unknown; what?: string }) {
  return (
    <InlineAlert onRetry={() => void reloadPage()} retryLabel="Reload">
      {missingCode(error)
        ? `${what[0]!.toUpperCase()}${what.slice(1)} could not be loaded. The site may have been updated since you opened it.`
        : `Something went wrong, and ${what} stopped working.`}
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
    <PartFailed error={error} what={what} />
  ) : (
    <InlineAlert onRetry={onRetry}>{plainError(error)}</InlineAlert>
  );
}
