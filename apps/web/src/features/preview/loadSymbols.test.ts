// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { sparesData } from '../../services/iconFiles';

vi.mock('../../services/iconFiles', () => ({ sparesData: vi.fn() }));
const asked = vi.fn();
const drawn = () => document.documentElement.style.getPropertyValue('--symbol-arc');
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.resetModules();
  asked.mockReset();
  document.documentElement.removeAttribute('style');
  vi.doMock('./symbolPictures', () => {
    asked();
    return { symbolPictures: { arc: 'data:image/webp;base64,AA' } };
  });
});

it('gets the symbols beside the data, and draws them only with it', async () => {
  vi.mocked(sparesData).mockReturnValue(false);
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('beside data');
  await settled();
  expect(asked).toHaveBeenCalledTimes(1);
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
  vi.doMock('./symbolPictures', () => {
    throw new Error('offline');
  });
  const { loadSymbols, showSymbols } = await import('./loadSymbols');
  loadSymbols('after data');
  showSymbols();
  await settled();
  expect(drawn()).toBe('');
});
