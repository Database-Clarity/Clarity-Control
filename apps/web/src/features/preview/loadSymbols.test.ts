// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { sparesData } from '../../ui/useMedia';

vi.mock('../../ui/useMedia', () => ({ sparesData: vi.fn() }));
const { asked, line } = vi.hoisted(() => ({ asked: vi.fn(), line: { offline: false } }));
// Read anew each time: the module itself is made only once.
vi.mock('./symbolPictures', () => ({
  get symbolPictures() {
    asked();
    if (line.offline) throw new Error('offline');
    return { arc: 'data:image/webp;base64,AA' };
  },
}));
const drawn = () => document.documentElement.style.getPropertyValue('--symbol-arc');
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.resetModules();
  asked.mockReset();
  document.documentElement.removeAttribute('style');
  const notes = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => notes.get(key) ?? null,
    setItem: (key: string, value: string) => void notes.set(key, value),
  });
  line.offline = false;
});

it('gets the symbols beside the data, and draws them only with it', async () => {
  vi.mocked(sparesData).mockReturnValue(false);
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('beside data');
  await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  await settled();
  expect(drawn()).toBe('');
  showSymbols();
  expect(drawn()).toBe('url(data:image/webp;base64,AA)');
});

it('waits for the data on a phone, and draws symbols that come late', async () => {
  vi.mocked(sparesData).mockReturnValue(true);
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('beside data');
  await settled();
  expect(asked).not.toHaveBeenCalled();
  loadSymbols('after data');
  showSymbols();
  expect(drawn()).toBe('');
  await vi.waitFor(() => expect(drawn()).not.toBe(''));
});

it('leaves the symbols to Bungie when they cannot be loaded', async () => {
  line.offline = true;
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('after data');
  showSymbols();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  await settled();
  expect(drawn()).toBe('');
});

it('has them from the start on a later visit, also on a phone, without the data', async () => {
  vi.mocked(sparesData).mockReturnValue(true);
  const first = await import('./loadSymbols');
  first.loadSymbols('after data');
  first.showSymbols();
  await vi.waitFor(() => expect(drawn()).not.toBe(''));

  document.documentElement.removeAttribute('style');
  vi.resetModules();
  await import('./loadSymbols');
  await vi.waitFor(() => expect(drawn()).not.toBe(''));
});

it('asks again with the next data after a failed download, but not after a blocked storage', async () => {
  vi.mocked(sparesData).mockReturnValue(false);
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw new Error('blocked');
    },
  });
  vi.doMock('./symbolPictures', () => {
    throw new Error('offline');
  });
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('beside data');
  await settled();
  vi.doMock('./symbolPictures', () => ({ symbolPictures: { arc: 'data:image/webp;base64,AA' } }));
  // The failed download may still be under way: ask until it is over.
  await vi.waitFor(() => {
    loadSymbols('beside data');
    showSymbols();
    expect(drawn()).toBe('url(data:image/webp;base64,AA)');
  });

  document.documentElement.removeAttribute('style');
  loadSymbols('beside data');
  await settled();
  expect(drawn()).toBe('');
});
