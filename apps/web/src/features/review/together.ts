/** How long the answers after the first one are collected. */
export const togetherMs = 100;

/**
 * Hands many small answers on together. Each answer on its own would draw the whole page again,
 * and 411 waiting changes bring 818 of them. The first is handed on at once, the later ones at
 * most every 100 ms; until then their rows stay unfinished.
 */
export function together<K, V>(receive: (answers: ReadonlyMap<K, V>) => void) {
  let waiting = new Map<K, V>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hand = () => {
    timer = undefined;
    if (!waiting.size) return;
    const answers = waiting;
    waiting = new Map();
    timer = setTimeout(hand, togetherMs);
    receive(answers);
  };
  return {
    add(key: K, value: V) {
      waiting.set(key, value);
      if (timer === undefined) hand();
    },
    clear() {
      waiting.clear();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
