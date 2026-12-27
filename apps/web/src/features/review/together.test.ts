import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { together } from './together';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('hands the last answer on at once, and the ones before it every 100 ms, each only once', () => {
  const handed: string[][] = [];
  let open = 4;
  const answers = together<string, true>(
    (arrived) => handed.push([...arrived.keys()]),
    (waiting) => waiting === open,
  );
  const add = (key: string) => {
    const before = handed.length;
    answers.add(key, true);
    open -= handed.slice(before).flat().length;
  };
  add('a');
  expect(handed).toEqual([['a']]);
  add('b');
  add('c');
  expect(handed).toEqual([['a']]);
  add('d');
  expect(handed).toEqual([['a'], ['b', 'c', 'd']]);
  vi.advanceTimersByTime(500);
  expect(handed).toHaveLength(2);
});
