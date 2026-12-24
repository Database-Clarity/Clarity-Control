/** How long the answers after the first one are collected. */
const togetherMs = 100;

/**
 * Hands many small answers on together. Each answer on its own would draw the whole page again,
 * and 411 waiting changes bring 818 of them. The first is handed on at once, the later ones at
 * most every 100 ms; until then their rows stay unfinished. `last` says that no other answer is on
 * its way when this many wait: then they are handed on at once.
 */
export function together<K, V>(
  receive: (answers: ReadonlyMap<K, V>) => void,
  last: (waiting: number) => boolean,
) {
  let waiting = new Map<K, V>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hand = () => {
    clearTimeout(timer);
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
      if (timer === undefined || last(waiting.size)) hand();
    },
    clear() {
      waiting.clear();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
