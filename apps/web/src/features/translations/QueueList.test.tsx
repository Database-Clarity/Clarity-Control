// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { it, expect } from 'vitest';
import { QueueList, type ListRow } from './QueueList';

it('keeps the selection on the same id after live shrink and reorder (F5)', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const rows = [1, 2, 3].map((hash) => ({ hash, key: String(hash), name: String(hash) }));
  const show = (rows: ListRow[], secondary: ((row: ListRow) => string) | null = () => '') =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <QueueList
            rows={rows}
            signature="same-filter"
            label="Rows"
            linkTo={(row) => ({ to: `/t/${row.hash}`, state: null })}
            secondary={secondary}
            rowState={() => ({ text: '', state: '' })}
          />
        </MemoryRouter>,
      ),
    );
  try {
    await show(rows);
    await act(async () => host.querySelectorAll<HTMLAnchorElement>('a')[2]!.focus());
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/3');
    await show(rows.slice(0, 2));
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/2');
    await show([rows[1]!, rows[0]!]);
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/2');
    // One category shown: the category column is left out, and nothing above the rows acts on
    // the highlighted entry alone (Add to worklist left Translations, owner 2026-11-30).
    await show(rows, null);
    expect(host.querySelector('li[data-single]')).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
