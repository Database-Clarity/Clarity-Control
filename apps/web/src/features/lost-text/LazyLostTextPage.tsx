import { SkeletonSuspense } from '../../ui/Skeleton';
import { lazy, useState, type ComponentType } from 'react';
import { LoadBoundary } from '../../ui/LoadBoundary';

const loadPage = () =>
  import('./LostTextPage').then((module) => ({ default: module.LostTextPage }));

export function LazyLostTextPage({
  load = loadPage,
}: {
  load?: () => Promise<{ default: ComponentType }>;
}) {
  const [Page] = useState(() => lazy(load));
  return (
    <LoadBoundary>
      <SkeletonSuspense label="Loading Lost Text…">
        <Page />
      </SkeletonSuspense>
    </LoadBoundary>
  );
}
