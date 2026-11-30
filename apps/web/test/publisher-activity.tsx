import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Tooltip } from '@clarity/core';
import { Layout } from '../src/features/navigation/Layout';
import { ReviewPage } from '../src/features/review/ReviewPage';
import { hashList, usePublishState } from '../src/features/review/publishDriver';
import { useAuthStore } from '../src/stores/auth';
import { useDataStore, type EditorData } from '../src/stores/data';
import { useDraftStore } from '../src/stores/drafts';
import type { PublishOp } from '../src/services/publisher/opStore';
import { applyTheme } from '../src/ui/theme';
import { appliedUiScale } from '../src/ui/uiScale';
import '../src/ui/global.scss';

// Static render fixture. Only read-only inspection requests reach the fake API.
window.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.pathname === '/publish' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body));
    if (body.impact === 'inspect')
      return Response.json({ opId: body.opId, status: 'pending' }, { status: 202 });
  }
  if (url.pathname === '/publish/status') {
    const opId = url.searchParams.get('opId');
    await new Promise<void>((resolve) => {
      window.__releaseImpact = resolve;
    });
    const ready = window.__impactMode !== 'unavailable';
    return Response.json({
      operations: [
        {
          opId,
          status: ready ? 'done' : 'rejected',
          ...(ready
            ? {
                impact: {
                  approval: { opId, scope: 'b'.repeat(64) },
                  total: window.__impactMode === 'truncated' ? 2 : 1,
                  rows: [
                    {
                      hash: 1266037485,
                      name: 'Frenzy Refit',
                      dependent: true,
                      descriptions: ['dim', 'foundry'],
                      metadata: [],
                    },
                  ],
                },
              }
            : {}),
        },
      ],
    });
  }
  throw new Error('Network blocked by the publisher render fixture');
};
const now = Date.now();
const timestamp = '2026-11-01T00:00:00Z';
const tooltips: Record<number, Tooltip> = {};
const items: EditorData['items'] = {};
for (let hash = 100; hash < 124; hash++) {
  tooltips[hash] = {
    hash,
    associated: [],
    text: { en: { text: `Saved edit ${hash}`, updatedAt: timestamp, updatedBy: 'fixture' } },
  };
  items[hash] = {
    hash,
    name:
      hash === 103
        ? 'A deliberately long tooltip name that must not push controls apart'
        : `Sample ${hash}`,
    icon: '',
    categoryId: 'fixture',
    inGameDescription: 'Synthetic',
  };
}
const queued = new Date(now - 12 * 60_000).toISOString();
const data: EditorData = {
  categories: [{ id: 'fixture', label: 'Synthetic category', group: 'Fixture', order: 1 }],
  items,
  aliases: {},
  bundle: {
    sourceCommit: 'synthetic',
    generatedAt: timestamp,
    tooltips,
    permissions: { users: {} },
    pushed: {},
    publishQueue: [
      {
        opId: '01M6GMFKGZJPP01N49ZMR9Z9TS',
        requester: { id: 9, login: 'other' },
        hashes: [100],
        createdAt: queued,
      },
    ],
  },
};
const op = (n: number, status: PublishOp['status'], patch: Partial<PublishOp> = {}): PublishOp => ({
  opId: `01M6GMFKG${n}JPP01N49ZMR9Z9TS`.slice(0, 26),
  userId: '1',
  createdAt: now - n * 60_000,
  hashes: Array.from({ length: n + 1 }, (_, i) => 100 + i),
  expected: {},
  previous: {},
  status,
  updatedAt: now,
  ...patch,
});
const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'all';
const states: PublishOp[] =
  mode === 'one'
    ? [op(1, 'pending', { acceptedAt: now - 20_000 })]
    : [
        op(0, 'created'),
        op(1, 'pending', { acceptedAt: now - 20_000 }),
        op(5, 'pending', { acceptedAt: now - 5 * 60_000 }),
        op(2, 'done'),
        op(3, 'unchanged'),
        op(4, 'stale'),
        op(6, 'rejected', {
          error:
            'The publisher refused this request: a tooltip with no generator entry cannot be published.',
        }),
        op(7, 'failed', {
          error:
            'The publish run failed after repeated attempts; check the run log, then publish these tooltips again.',
        }),
        // An older tab recorded this refusal without its reason; the receipt is still unread.
        op(8, 'rejected', { round: 0, hashes: [901] }),
        // Two refused 50-row parts that cannot be combined, as the receipt path stores them.
        ...[0, 1].map((index) => {
          const hashes = Array.from({ length: 50 }, (_, i) => 3_000_000_000 + index * 50 + i);
          return op(9, 'rejected', {
            opId: `01M6GMFKG9JPP01N49ZMR9Z9T${index}`,
            groupId: 'refused-group',
            groupIndex: index,
            groupHashCount: 100,
            round: 0,
            consumers: 400,
            hashes,
            receiptChecked: true,
            refusal: 'Missing export "Charge"',
            error: `Tooltips ${hashList(hashes)}: Missing export "Charge"`,
          });
        }),
      ];
useDataStore.setState({ data, status: 'ready', error: null, load: async () => {} });
useAuthStore.setState({
  user: { id: 1, login: 'fixture', role: 'maintainer' },
  loading: false,
  error: null,
  load: async () => {},
});
useDraftStore.setState({
  drafts: {},
  hydrated: true,
  pending: 0,
  error: null,
  hydrate: async () => {},
  activate: async () => {},
});
usePublishState.setState({
  userId: '1',
  hydrated: true,
  ops: states,
  notes: { [states[0]!.opId]: 'Offline; retrying.' },
  storageError: undefined,
});
declare global {
  interface Window {
    __setOpStatus?: (index: number, status: PublishOp['status']) => void;
    __impactMode?: 'unavailable' | 'truncated';
    __releaseImpact?: () => void;
    __setPublishAppearance?: (theme: 'light' | 'dark', scale: number) => void;
    __refreshReview?: () => void;
  }
}
window.__setOpStatus = (index, status) =>
  usePublishState.setState((state) => ({
    ops: state.ops.map((entry, i) => (i === index ? { ...entry, status } : entry)),
  }));
window.__setPublishAppearance = (theme, scale) => {
  applyTheme(theme);
  const root = document.documentElement;
  const applied = appliedUiScale(scale, window.innerWidth);
  root.style.fontSize = `${applied}%`;
  root.dataset.uiScale = String(applied);
  window.dispatchEvent(new Event('clarity-ui-scale'));
};
window.__refreshReview = () => useDataStore.setState(({ data }) => ({ data: { ...data! } }));
createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={['/review?hash=117']}>
    <Routes>
      <Route element={<Layout />}>
        <Route path="review" element={<ReviewPage />} />
      </Route>
    </Routes>
  </MemoryRouter>,
);
document.body.dataset.ready = '1';
