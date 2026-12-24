// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../../services/api';
import type { PaneReport } from './api';

const calls = vi.hoisted(() => ({
  fetch: [] as { hash: number; lang: string }[],
  actions: [] as { id: string; expected: number; action: unknown }[],
  reports: [] as unknown[],
  actionResult: null as null | (() => unknown),
  shots: {} as Record<number, string>,
}));
vi.mock('./api', async (original) => {
  const actual = await original<typeof import('./api')>();
  return {
    ...actual,
    fetchTooltipReports: vi.fn(async (hash: number, lang: string) => {
      calls.fetch.push({ hash, lang });
      return { reports: structuredClone(calls.reports), cursor: null };
    }),
    postReportAction: vi.fn(async (id: string, expected: number, action: { action: string }) => {
      calls.actions.push({ id, expected, action });
      if (calls.actionResult) return calls.actionResult();
      const status =
        action.action === 'reject'
          ? 'rejected'
          : action.action === 'reopen'
            ? 'open'
            : action.action === 'close'
              ? 'closed'
              : 'triaged';
      return { id, status, version: expected + 1 };
    }),
    deleteReport: vi.fn(async () => undefined),
  };
});
vi.mock('../fileClient', () => ({
  fetchScreenshot: vi.fn(async (_id: string, n: number) =>
    calls.shots[n] ? { url: calls.shots[n], name: '', note: '' } : null,
  ),
}));
vi.mock('./indexStore', async (original) => ({
  ...(await original<typeof import('./indexStore')>()),
  refreshReportsIndex: vi.fn(),
}));

import { ReportsHttpError } from './api';
import { ReportsDetail, ReportsPane, useReportActivity, type PaneQueue } from './ReportsPane';
import { useAdvanceSetting } from '../../compendium/advanceSetting';
import { reportCatalog } from '../public/catalogCache';
import { useReportsIndex } from './indexStore';
import { useTooltipReports } from './reportsCache';
import { useReportsTab } from './tabStore';

const report = (id: string, patch: Partial<PaneReport> = {}): PaneReport => ({
  id,
  owner_hash: 10,
  viewed_hash: 10,
  variant: 'base',
  lang: 'en',
  seen_lang: null,
  rev: 'a'.repeat(16),
  data_commit: '1'.repeat(40),
  status: 'open',
  version: 3,
  category: 'wrong-value',
  note: '',
  source_url: null,
  src: null,
  reporter_id: null,
  reporter_login: null,
  trust: 'anonymous',
  created_at: Math.floor(Date.now() / 1000) - 3 * 86400,
  updated_at: Math.floor(Date.now() / 1000),
  claimed_by: null,
  links: [],
  files_count: 0,
  duplicate_of: null,
  same_count: 0,
  closed_note: null,
  notes: [
    {
      n: 1,
      category: 'wrong-value',
      text: 'Gives 10%, not 7.5%.',
      exact: '7.5% Light',
      prefix: '',
      suffix: '',
      start: 0,
      end: 10,
      line: 0,
      whole: 0,
      rev: 'a'.repeat(16),
    },
  ],
  reporter_history: null,
  ...patch,
});

let host: HTMLDivElement;
let root: Root;
const maintainer: User = { id: 1, login: 'owner', role: 'maintainer' };
const editor: User = { id: 2, login: 'hazel', role: 'editor' };

async function settle() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
}
async function render(
  user: User,
  options: {
    count: number;
    suspended?: boolean;
    text?: string;
    variants?: { hash: number; text: string; globals: { variables: string; titles: string } }[];
  } = { count: 2 },
) {
  useReportsIndex.setState({ open: new Map([[10, { en: options.count }]]), owner: 'x' });
  await act(async () =>
    root.render(
      <ReportsPane
        hash={10}
        lang="en"
        user={user}
        text={options.text ?? '7.5% Light'}
        globals={{ variables: '', titles: '' }}
        variants={options.variants}
        previewHost={createRef()}
        suspended={options.suspended ?? false}
        ready
      />,
    ),
  );
  await settle();
}
const buttons = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
    (button) => button.textContent?.trim() === label,
  );
const click = async (element: HTMLElement | undefined) => {
  await act(async () => element!.click());
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  calls.fetch.length = 0;
  calls.actions.length = 0;
  calls.actionResult = null;
  calls.shots = {};
  vi.stubGlobal('URL', Object.assign(URL, { revokeObjectURL: vi.fn() }));
  calls.reports = [
    report('r-aaaaaaaa'),
    report('r-bbbbbbbb', {
      status: 'triaged',
      claimed_by: 'hazel',
      category: 'outdated',
      trust: 'account',
      reporter_login: 'kyber3000',
      reporter_history: { filed: 4, accepted: 3, rejected: 0 },
      links: ['https://youtu.be/x9Qa'],
    }),
    report('r-cccccccc', { status: 'closed' }),
  ];
  useTooltipReports.getState().clear();
  useReportActivity.setState({ scope: null, message: '', undo: null });
  useReportsTab.getState().setOpen(false);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Reports pane', () => {
  it('refreshes the active tab without changing the selected report', async () => {
    await render(editor);
    await click(host.querySelector<HTMLElement>('[data-report="r-bbbbbbbb"]')!);
    calls.reports = [report('r-dddddddd'), ...calls.reports];
    await act(async () => useReportsTab.getState().setOpen(true));
    await settle();
    expect(calls.fetch).toEqual([
      { hash: 10, lang: 'en' },
      { hash: 10, lang: 'en' },
    ]);
    expect(host.querySelector('[aria-selected="true"]')?.getAttribute('data-report')).toBe(
      'r-bbbbbbbb',
    );
    expect(host.querySelector('[data-report="r-dddddddd"]')).not.toBeNull();
  });
  it('makes no request for a tooltip whose index count is 0, until resolved ones are asked for', async () => {
    await render(editor, { count: 0 });
    expect(calls.fetch).toEqual([]);
    expect(host.textContent).toContain('No open reports in English');
    await click(buttons('Show resolved reports')[0]);
    expect(calls.fetch).toEqual([{ hash: 10, lang: 'en' }]);
  });

  it('focuses the list when opened by Alt+R or the header entry, even before it mounts', async () => {
    act(() => useReportsTab.getState().openAndFocus());
    await render(editor);
    expect(document.activeElement?.getAttribute('role')).toBe('listbox');
    expect(useReportsTab.getState().focusPending).toBe(false);
  });

  it('waits for the stepper to settle before fetching', async () => {
    await render(editor, { count: 2, suspended: true });
    expect(calls.fetch).toEqual([]);
    expect(host.textContent).toContain('2 open reports');
    await render(editor, { count: 2 });
    expect(calls.fetch).toEqual([{ hash: 10, lang: 'en' }]);
  });

  it('lists open reports with notes and the trust signal; resolved ones on request', async () => {
    await render(editor);
    const rows = [...host.querySelectorAll('[role="option"]')];
    expect(rows.map((row) => row.getAttribute('data-report'))).toEqual([
      'r-aaaaaaaa',
      'r-bbbbbbbb',
    ]);
    expect(rows[0]!.getAttribute('aria-selected')).toBe('true');
    expect(rows[0]!.textContent).toMatch(/○\s+anonymous/);
    expect(rows[0]!.textContent).toContain('Gives 10%, not 7.5%.');
    expect(rows[1]!.textContent).toMatch(/●\s+kyber3000/);
    expect(rows[1]!.textContent).toContain('Claimed by hazel · 4 filed, 3 accepted');

    const video = rows[1]!.querySelector('a')!;
    expect(video.getAttribute('rel')).toBe('noopener noreferrer');
    await click(buttons('Show 1 resolved')[0]);
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(3);
  });

  it('identifies the stored source of each mixed report note without labeling legacy notes', async () => {
    const id = 'r-aaaaaaaa';
    const original = report(id).notes[0];
    calls.reports = [
      report(id, {
        notes: [
          { ...original, text: 'First note', source: { viewed_hash: 10, variant: 'base' } },
          {
            ...original,
            n: 2,
            text: 'Second note',
            source: { viewed_hash: 11, variant: 'enhanced' },
          },
          { ...original, n: 3, text: 'Third note' },
        ],
      }),
    ];
    await render(editor, { count: 1 });
    const textOf = (note: string) =>
      [...host.querySelectorAll(`[data-report="${id}"] p`)].find(
        (paragraph) => paragraph.textContent === note,
      )?.parentElement?.textContent;
    expect(textOf('First note')).toContain(' · Base');
    expect(textOf('Second note')).toContain(' · Enhanced');
    expect(textOf('Third note')).toContain('7.5% Light');
    expect(textOf('Third note')).not.toMatch(/Base|Enhanced/);
  });

  it('offers maintainer-only actions to maintainers only', async () => {
    await render(editor);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="More report actions"]')!);
    expect(buttons('Close')).toHaveLength(1);
    expect(buttons('Spam')).toHaveLength(0);
    expect(buttons('Delete…')).toHaveLength(0);
    act(() => root.unmount());
    root = createRoot(host);
    await render(maintainer);
    await click(document.querySelector<HTMLButtonElement>('[aria-label="More report actions"]')!);
    expect(buttons('Spam')).toHaveLength(1);
    expect(buttons('Delete…')).toHaveLength(1);
  });

  it('acts with the expected version, keeps the result, and undoes with the new version', async () => {
    await render(editor);
    await click(buttons('Triage')[0]);
    expect(calls.actions[0]).toEqual({
      id: 'r-aaaaaaaa',
      expected: 3,
      action: { action: 'triage' },
    });
    expect(host.querySelector('[data-report="r-aaaaaaaa"]')?.textContent).toContain('triaged');
    // Reject with a reason (version 4 now), then Undo = reopen expecting version 5.
    await click(buttons('Reject ▾')[0]);
    await click(buttons('Works as described')[0]);
    expect(calls.actions[1]).toEqual({
      id: 'r-aaaaaaaa',
      expected: 4,
      action: { action: 'reject', reason: 'works-as-described' },
    });
    expect(host.textContent).toContain('r-aaaaaaaa rejected.');
    await click(buttons('Undo')[0]);
    expect(calls.actions[2]).toEqual({
      id: 'r-aaaaaaaa',
      expected: 5,
      action: { action: 'reopen' },
    });
  });

  it('a 409 (someone changed it first) reloads the reports', async () => {
    await render(editor);
    calls.actionResult = () => {
      throw new ReportsHttpError(409, 'Report changed; reload');
    };
    await click(buttons('Claim')[0]);
    expect(host.textContent).toContain('r-aaaaaaaa: Report changed; reload. Reloaded.');
    expect(calls.fetch).toHaveLength(2);
  });

  it('says that undoing spam restores the status only', async () => {
    await render(maintainer);
    calls.actionResult = () => ({ id: 'r-aaaaaaaa', status: 'spam', version: 4 });
    await click(document.querySelector<HTMLButtonElement>('[aria-label="More report actions"]')!);
    await click(buttons('Spam')[0]);
    expect(host.textContent).toContain(
      'r-aaaaaaaa marked spam; its screenshots are deleted. Undo restores the status only.',
    );
  });

  it('keys reach the list only from the list: T in the screenshot lightbox posts nothing', async () => {
    calls.reports = [report('r-aaaaaaaa', { files_count: 1 })];
    calls.shots = { 2: 'blob:shot-2' };
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    await render(editor, { count: 1 });
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
    await click(buttons('▸ 1 screenshot')[0]);
    // Slot 1 was deleted: the one that survives is slot 2, shown under its own number.
    const thumb = document.querySelector<HTMLButtonElement>('[aria-label="Open screenshot 2"]');
    expect(thumb).not.toBeNull();
    await click(thumb!);
    const dialog = document.querySelector<HTMLElement>('dialog')!;
    expect(dialog).not.toBeNull();
    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
      thumb!.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    });
    await settle();
    expect(calls.actions).toHaveLength(0);
    // On the list itself, T triages.
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    });
    await settle();
    expect(calls.actions).toEqual([
      { id: 'r-aaaaaaaa', expected: 3, action: { action: 'triage' } },
    ]);
  });

  it('spam drops the screenshots from the cached report and the row', async () => {
    calls.reports = [report('r-aaaaaaaa', { files_count: 2 })];
    calls.shots = { 1: 'blob:1', 2: 'blob:2' };
    await render(maintainer, { count: 1 });
    await click(buttons('▸ 2 screenshots')[0]);
    calls.actionResult = () => ({ id: 'r-aaaaaaaa', status: 'spam', version: 4 });
    await click(document.querySelector<HTMLButtonElement>('[aria-label="More report actions"]')!);
    await click(buttons('Spam')[0]);
    const cached = useTooltipReports.getState().entries['10:en']!.reports!;
    expect(cached[0]).toMatchObject({ status: 'spam', files_count: 0 });
    expect(document.querySelector('[aria-label^="Open screenshot"]')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:2');
  });

  it('anchors a note to the version it was made on; resolved notes get a state too', async () => {
    calls.reports = [
      // Quotes the enhanced version's text, which the base does not have.
      report('r-aaaaaaaa', {
        variant: 'enhanced',
        viewed_hash: 11,
        notes: [{ ...report('x').notes[0]!, exact: 'Heavy 12%', start: 0, end: 9 }],
      }),
      // Resolved, and its quote is gone from today's base text.
      report('r-cccccccc', {
        status: 'closed',
        notes: [{ ...report('x').notes[0]!, exact: 'Vanished words', start: 20, end: 34 }],
      }),
    ];
    await render(editor, {
      count: 1,
      text: 'Base text only',
      variants: [{ hash: 11, text: 'Heavy 12%', globals: { variables: '', titles: '' } }],
    });
    const enhanced = host.querySelector('[data-report="r-aaaaaaaa"]')!;
    expect(enhanced.textContent).toContain('Heavy 12%');
    expect(enhanced.textContent).not.toContain('Text changed since this report.');
    await click(buttons('Show 1 resolved')[0]);
    expect(host.querySelector('[data-report="r-cccccccc"]')!.textContent).toContain(
      'Text changed since this report.',
    );
  });
});

describe('Deciding several reports at once', () => {
  it('sends each ticked report with its own version and says how many went through', async () => {
    calls.reports = [
      report('r-aaaaaaaa', { version: 3 }),
      report('r-bbbbbbbb', { version: 7 }),
      report('r-cccccccc', { version: 9 }),
    ];
    let n = 0;
    calls.actionResult = () => {
      n++;
      if (n === 2) throw new ReportsHttpError(409, 'Report changed');
      return { id: 'x', status: 'triaged', version: 99 };
    };
    await render(editor, { count: 3 });
    for (const id of ['r-aaaaaaaa', 'r-bbbbbbbb', 'r-cccccccc'])
      await click(host.querySelector<HTMLInputElement>(`[aria-label="Tick ${id}"]`)!);
    expect(host.textContent).toContain('3 reports ticked');
    await click(buttons('Triage 3')[0]);
    // In order, each with its own expected version; the run stops at the first refusal.
    expect(calls.actions.map(({ id, expected }) => [id, expected])).toEqual([
      ['r-aaaaaaaa', 3],
      ['r-bbbbbbbb', 7],
    ]);
    expect(host.querySelector('[role="status"]')!.textContent).toContain(
      '1 of 3 triaged; the rest were not changed. r-bbbbbbbb: Report changed. Reloaded.',
    );
  });
});

describe('The Reports page around the pane', () => {
  const queue = (patch: Partial<PaneQueue> = {}) => {
    const onMoved = vi.fn();
    return {
      lane: 'open' as const,
      expected: 2,
      prepareMove: () => onMoved,
      onMoved,
      onStep: vi.fn(),
      onOpenEditor: vi.fn(),
      onFocusList: vi.fn(),
      focus: false,
      onFocused: vi.fn(),
      ...patch,
    };
  };
  async function renderPage(
    q: PaneQueue,
    { hash = 10, user = editor, lang = 'en' as 'en' | 'de' } = {},
  ) {
    useReportsIndex.setState({ open: new Map([[hash, { [lang]: 2 }]]), owner: 'x' });
    await act(async () =>
      root.render(
        <ReportsDetail
          key={hash}
          hash={hash}
          lang={lang}
          user={user}
          text="7.5% Light"
          globals={{ variables: '', titles: '' }}
          queue={q}
        />,
      ),
    );
    await settle();
  }

  it('keeps comparing the saved German text where apps already show English', async () => {
    const item = { owner: 10, langs: ['en', 'de'], variant: 'base', name: 'Perk', icon: '' };
    const type = { category: 'weapon-trait', type: 'Weapon Trait' };
    const catalog = {
      ...{ v: 1, sourceCommit: 'c'.repeat(40), english: { 10: ['de'] } },
      items: { 10: { ...item, ...type }, 11: { ...item, ...type, variant: 'enhanced' } },
    };
    const text = { en: { text: 'English words' }, de: { text: 'Deutsche Worte' } };
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(url.includes('report-items.json') ? catalog : { text }),
    );
    // Other tests may have asked for the lists already.
    await reportCatalog(true);
    await renderPage(queue(), { lang: 'de' });
    // The digest of the text and the comparison's code do not wait for the fake timers.
    const compare = () =>
      host.querySelector('[aria-label="Compare Base and Enhanced tooltip text"]');
    vi.useRealTimers();
    for (let i = 0; i < 100 && !compare(); i++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(compare()?.textContent).toContain('Deutsche Worte');
    expect(host.textContent).not.toContain('English words');
  });

  it('triage moves to the next new report, then tells the page the lane lost one', async () => {
    useAdvanceSetting.setState({ ms: 0 });
    calls.reports = [
      report('r-aaaaaaaa'),
      report('r-bbbbbbbb'),
      report('r-zzzzzzzz', { status: 'triaged' }),
    ];
    const q = queue();
    await renderPage(q);
    expect(host.querySelector('[aria-selected="true"]')?.getAttribute('data-report')).toBe(
      'r-aaaaaaaa',
    );
    await click(host.querySelector<HTMLElement>('[data-keys~="enter"]')!);
    expect(calls.actions[0]).toMatchObject({ id: 'r-aaaaaaaa', action: { action: 'triage' } });
    expect(q.onMoved).toHaveBeenCalledWith('triaged', 1);
    expect(host.querySelector('[aria-selected="true"]')?.getAttribute('data-report')).toBe(
      'r-bbbbbbbb',
    );
    // U undoes the triage: a reopen with the version the triage returned (the Worker allows it
    // only to whoever triaged, while nothing else changed).
    await click(host.querySelector<HTMLElement>('[data-keys~="u"]')!);
    expect(calls.actions[1]).toEqual({
      id: 'r-aaaaaaaa',
      expected: 4,
      action: { action: 'reopen' },
    });
  });

  it('a list that disagrees with the page reloads once; Skip past the last moves to the next tooltip', async () => {
    calls.reports = [report('r-aaaaaaaa')];
    useTooltipReports.setState({
      entries: { '10:en': { reports: [], loading: false, error: null } },
      owner: null,
    });
    const q = queue({ expected: 1 });
    await renderPage(q);
    expect(calls.fetch).toHaveLength(1);
    await click(host.querySelector<HTMLElement>('[data-keys~="s"]')!);
    expect(q.onStep).toHaveBeenCalledWith(1);
  });

  it('Undo made on one tooltip reopens that tooltip’s copy from another one', async () => {
    useAdvanceSetting.setState({ ms: 0 });
    calls.reports = [report('r-aaaaaaaa'), report('r-bbbbbbbb')];
    await renderPage(queue());
    await click(host.querySelector<HTMLElement>('[data-keys~="enter"]')!);
    expect(useTooltipReports.getState().entries['10:en']?.reports?.[0]?.status).toBe('triaged');
    // The page moved on to tooltip 11; U there still undoes the triage made on 10.
    await renderPage(queue(), { hash: 11 });
    await click(host.querySelector<HTMLElement>('[data-keys~="u"]')!);
    expect(calls.actions.at(-1)).toEqual({
      id: 'r-aaaaaaaa',
      expected: 4,
      action: { action: 'reopen' },
    });
    expect(useTooltipReports.getState().entries['10:en']?.reports?.[0]?.status).toBe('open');
  });

  it('Claim out of To triage moves the lane, as any status change does', async () => {
    useAdvanceSetting.setState({ ms: 0 });
    calls.reports = [report('r-aaaaaaaa')];
    const q = queue({ expected: 1 });
    await renderPage(q);
    await click(buttons('⋯')[0]);
    await click(buttons('Claim')[0]);
    expect(calls.actions[0]).toMatchObject({ action: { action: 'claim' } });
    expect(q.onMoved).toHaveBeenCalledWith('triaged', 1);
  });

  it('keeps only the reports actually restored by a quick partial Undo in the lane', async () => {
    useAdvanceSetting.setState({ ms: 10_000 });
    const a = report('r-aaaaaaaa');
    const b = report('r-bbbbbbbb');
    calls.reports = [a, b];
    const q = queue();
    await renderPage(q);
    for (const id of [a.id, b.id])
      await click(host.querySelector<HTMLInputElement>(`[aria-label="Tick ${id}"]`)!);
    expect(host.textContent).toContain('2 reports ticked');
    await click(host.querySelector<HTMLElement>('[data-keys~="enter"]')!);
    const reopened = { ...a, status: 'open', version: 5 };
    const stillTriaged = { ...b, status: 'triaged', version: 5 };
    calls.reports = [reopened, stillTriaged];
    calls.actionResult = () => {
      if (calls.actions.at(-1)?.id === b.id) throw new ReportsHttpError(409, 'Report changed');
      return reopened;
    };
    await click(host.querySelector<HTMLElement>('[data-keys~="u"]')!);
    await act(async () => root.render(<></>));
    expect(q.onMoved.mock.calls).toEqual([['triaged', 1]]);
  });

  it('Delete of a lane report moves the lane', async () => {
    calls.reports = [report('r-aaaaaaaa')];
    const q = queue({ expected: 1 });
    await renderPage(q, { user: maintainer });
    await click(buttons('⋯')[0]);
    await click(buttons('Delete…')[0]);
    await click(buttons('Delete report')[0]);
    expect(q.onMoved).toHaveBeenCalledWith(null, 1);
  });

  it('a move still pending when the tooltip goes (a key during the pause) is not dropped', async () => {
    useAdvanceSetting.setState({ ms: 10_000 });
    calls.reports = [report('r-aaaaaaaa'), report('r-bbbbbbbb')];
    const q = queue();
    await renderPage(q);
    await click(host.querySelector<HTMLElement>('[data-keys~="enter"]')!);
    expect(q.onMoved).not.toHaveBeenCalled();
    await act(async () => root.render(<></>));
    expect(q.onMoved).toHaveBeenCalledWith('triaged', 1);
  });

  it('the report the page selects is the one the editor’s pane opens on', async () => {
    calls.reports = [report('r-aaaaaaaa'), report('r-bbbbbbbb', { status: 'triaged' })];
    await renderPage(queue({ lane: 'triaged', expected: 1 }));
    expect(useTooltipReports.getState().entries['10:en']?.selectedId).toBe('r-bbbbbbbb');
  });
});
