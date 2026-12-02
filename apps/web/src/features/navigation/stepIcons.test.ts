import { afterEach, expect, it, vi } from 'vitest';
import type { EditorData } from '../../stores/data';
import { warmStepIcons } from './stepIcons';

const item = (hash: number, icon: string) => ({
  hash,
  name: `Item ${hash}`,
  icon,
  categoryId: 'armor-mod-general',
  inGameDescription: '',
});
const data = (items: EditorData['items'], aliases: EditorData['aliases'] = {}) =>
  ({ items, aliases, bundle: { tooltips: {} } }) as EditorData;
const warm = (catalog: EditorData, hash: number) =>
  warmStepIcons(
    catalog,
    [
      { hash: 0, group: '' },
      { hash, group: '' },
    ],
    0,
    undefined,
    '',
  );

function captureImages(decode = vi.fn().mockResolvedValue(undefined)) {
  const requested: string[] = [];
  vi.stubGlobal(
    'Image',
    class {
      set src(url: string) {
        requested.push(url);
      }
      decode = decode;
    },
  );
  return requested;
}

afterEach(() => vi.unstubAllGlobals());

it('warms both the finder alias and its canonical preview icon', () => {
  const requested = captureImages();
  const catalog = data(
    { 10: item(10, '/common/step-alias.png'), 11: item(11, '/common/step-canonical.png') },
    { 10: { to: 11, kind: 'name' } },
  );
  warm(catalog, 10);
  expect(requested).toEqual([
    'https://www.bungie.net/common/step-alias.png',
    'https://www.bungie.net/common/step-canonical.png',
  ]);
});

it('handles a speculative decode rejection alongside other icons', async () => {
  const decode = vi
    .fn()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue(undefined);
  const requested = captureImages(decode);
  const catalog = data({
    21: item(21, '/common/step-rejected.png'),
    22: item(22, '/common/step-decodes.png'),
  });
  warm(catalog, 21);
  await Promise.resolve();
  warm(catalog, 22);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(requested).toHaveLength(2);
});

it('releases the oldest image after warming more than 64 URLs', () => {
  const requested = captureImages();
  const catalog = data(
    Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [i + 1, item(i + 1, `/common/step-evict-${i}.png`)]),
    ),
  );
  for (let hash = 1; hash <= 65; hash += 1) warm(catalog, hash);
  warm(catalog, 65);
  expect(requested).toHaveLength(65);
  warm(catalog, 1);
  expect(requested).toHaveLength(66);
  expect(requested.at(-1)).toBe(requested[0]);
});
