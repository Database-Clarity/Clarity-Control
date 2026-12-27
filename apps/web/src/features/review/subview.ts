/**
 * Review changes: the Saved | Drafts | Batches subview. The choice lives in the URL
 * (`view=drafts` with `draft=<hash>`, `view=batches` with `batch=<id>`), so Back/Forward and
 * reload keep it. Drafts lists what agents wrote, for the people who can load a draft in the editor
 * (maintainers and editors). Batches exist only with the build switch ON (I6) and for the roles that may read them
 * (maintainer, editor, translator; trials get no batch access, Q3): otherwise the view is always
 * Saved and nothing about batches renders or loads. The switch test is inline, so a switch-OFF
 * build drops the Batches chunk.
 */
import { lazy } from 'react';
import type { User } from '../../services/api';
import { canPushLive } from '../auth/permissions';

export type ReviewSubview = 'saved' | 'drafts' | 'batches';

export const batchReaders: readonly NonNullable<User['role']>[] = [
  'maintainer',
  'editor',
  'translator',
];

export function canReadBatches(user: User | null | undefined): boolean {
  return (
    import.meta.env.VITE_SCHEDULED_ENABLED === '1' &&
    !!user?.role &&
    batchReaders.includes(user.role)
  );
}

/** The views `user` can switch between, in order; only Saved needs no switch. */
export function reviewSubviews(user: User | null | undefined): ReviewSubview[] {
  return [
    'saved',
    ...(canPushLive(user) ? (['drafts'] as const) : []),
    ...(canReadBatches(user) ? (['batches'] as const) : []),
  ];
}

export function reviewSubview(
  params: URLSearchParams,
  user: User | null | undefined,
): ReviewSubview {
  return reviewSubviews(user).find((view) => view === params.get('view')) ?? 'saved';
}

/** The URL for a subview: each keeps its own params (filters, open change, draft, or batch). */
export function subviewParams(params: URLSearchParams, view: ReviewSubview): URLSearchParams {
  const next = new URLSearchParams(params);
  if (view === 'saved') next.delete('view');
  else next.set('view', view);
  return next;
}

const draftsChunk = () => import('./drafts/DraftsPane');
/** The Drafts header's counts, Refresh, and Save. */
export const DraftsHeader = lazy(() =>
  draftsChunk().then((module) => ({ default: module.DraftsHeader })),
);
/** The open draft (main column). */
export const DraftsMain = lazy(() =>
  draftsChunk().then((module) => ({ default: module.DraftsMain })),
);
/** The drafts (left column and the phone's list sheet). */
export const DraftsList = lazy(() =>
  draftsChunk().then((module) => ({ default: module.DraftsList })),
);

// The Batches chunk; a switch-OFF build has neither the import nor these components (null).
const chunk = () =>
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? import('./batches/BatchesPane')
    : Promise.reject(new Error('Scheduled changes are off'));

/** The Batches header counts and Refresh. */
export const BatchesHeader =
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? lazy(() => chunk().then((module) => ({ default: module.BatchesHeader })))
    : null;
/** The open batch's detail (main column). */
export const BatchesMain =
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? lazy(() => chunk().then((module) => ({ default: module.BatchesMain })))
    : null;
/** The batch list (left column and the phone's list sheet). */
export const BatchesList =
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? lazy(() => chunk().then((module) => ({ default: module.BatchesList })))
    : null;

/** Starts loading the other views' code early for whoever can open them, so they open at once. */
export function preloadSubviews(user: User | null | undefined) {
  if (canPushLive(user)) void draftsChunk().catch(() => {});
  if (import.meta.env.VITE_SCHEDULED_ENABLED === '1' && canReadBatches(user)) void chunk();
}
