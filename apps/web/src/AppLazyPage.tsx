import { SkeletonSuspense, type LoadingShape } from './ui/Skeleton';
import { lazy, useState, type ComponentType } from 'react';
import { LoadBoundary } from './ui/LoadBoundary';
import { loadedWorkspacePage } from './workspacePreload';

export function AppLazyPage({
  load,
  shape = 'page',
}: {
  load: () => Promise<{ default: ComponentType }>;
  shape?: LoadingShape;
}) {
  const [Page] = useState(() => loadedWorkspacePage(load) ?? lazy(load));
  return (
    <LoadBoundary>
      <SkeletonSuspense label="Loading page…" shape={shape}>
        <Page />
      </SkeletonSuspense>
    </LoadBoundary>
  );
}
