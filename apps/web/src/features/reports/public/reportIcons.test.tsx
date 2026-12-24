// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadedIcon, loadIconFiles, sparesData } from '../../../services/iconFiles';
import type { Entry } from './feedbackFinderCatalog';
import { ItemIdentity, loadedIcons } from './ItemIdentity';
import { useReportIcons, type PickerCatalog } from './reportIcons';

vi.mock('../../../services/iconFiles', async (original) => ({
  ...(await original<object>()),
  loadIconFiles: vi.fn(async () => false),
  sparesData: vi.fn(() => false),
}));

const ids = ['trait', 'mod', 'super', 'ghost'];
const catalog: PickerCatalog = {
  entries: new Map(ids.map((categoryId, hash) => [hash, { hash, categoryId } as Entry])),
  sections: ids.map((id, hash) => ({
    id,
    label: id,
    heading: '',
    order: hash,
    // One section with groups, as the projection has them.
    ...(hash === 1
      ? { groups: [{ id: 'g', label: 'g', rows: [{ hash }] }] }
      : { rows: [{ hash }] }),
  })),
};
const fetch = vi.fn();
let root: Root;
const asked = () => vi.mocked(loadIconFiles).mock.calls.map(([names]) => [...names]);

function Picker({ ready, at, open }: { ready: boolean; at?: number; open: boolean }) {
  useReportIcons(
    ready ? catalog : undefined,
    at === undefined ? undefined : catalog.sections[at],
    open,
  );
  return null;
}
const show = async (props: Parameters<typeof Picker>[0]) => {
  await act(async () => root.render(<Picker {...props} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetch);
  fetch.mockImplementation(async () =>
    Response.json(ids.map((id) => ({ id, icons: [`${id}.bin`] }))),
  );
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('asks for nothing before the catalog, and then only for the files near the category', async () => {
  await show({ ready: false, open: false });
  expect(fetch).not.toHaveBeenCalled();
  await show({ ready: true, at: 1, open: true });
  expect(asked()).toEqual([['mod.bin', 'super.bin', 'trait.bin']]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('loads the others once the list of all categories opens, but not on a phone', async () => {
  await show({ ready: true, open: false });
  expect(asked()).toEqual([['trait.bin', 'mod.bin']]);
  await show({ ready: true, open: true });
  expect(new Set(asked().at(-1))).toEqual(new Set(ids.map((id) => `${id}.bin`)));
  vi.mocked(sparesData).mockReturnValue(true);
  await show({ ready: true, at: 3, open: true });
  expect(asked().at(-1)).toEqual(['ghost.bin', 'super.bin']);
});

it('leaves the icons to Bungie when the list of files cannot be read', async () => {
  fetch.mockRejectedValue(new Error('offline'));
  await show({ ready: true, open: true });
  expect(asked()).toEqual([]);
});

it('gives the item header a loaded picture, and otherwise the one from Bungie', () => {
  expect(loadedIcons.find).toBe(loadedIcon);
  const host = document.createElement('div');
  const source = (icon: string) => {
    act(() => root.render(<ItemIdentity item={{ name: 'A', icon } as never} category="B" />));
    return host.querySelector('img')?.getAttribute('src');
  };
  act(() => root.unmount());
  root = createRoot(host);
  loadedIcons.find = (icon) => (icon === '/a.png' ? 'blob:a' : undefined);
  expect([source('/b.png'), source('/a.png')]).toEqual(['https://www.bungie.net/b.png', 'blob:a']);
  loadedIcons.find = loadedIcon;
});
