/** A place in the shown list: which group (0 or 1), and the index among its rows. */
export interface Slot {
  group: number;
  index: number;
}

/** What the drag measured once: a row's height, and each group's heading (with an open field). */
export interface ListShape {
  row: number;
  heads: readonly number[];
}

type Counts = readonly number[];

/** An empty group still takes one line: its "None". */
const groupHeight = ({ row }: ListShape, count: number) => Math.max(1, count) * row;

/** The top of a row's place, from the top of the list, with `counts` rows in the groups. */
export function slotTop(shape: ListShape, counts: Counts, { group, index }: Slot): number {
  return (
    shape.heads[0] +
    (group ? groupHeight(shape, counts[0]) + shape.heads[1] : 0) +
    index * shape.row
  );
}

/** The place nearest to a dragged row's top. `counts` leaves the dragged row out. */
export function nearestSlot(shape: ListShape, counts: Counts, top: number): Slot {
  let nearest: Slot = { group: 0, index: 0 };
  let distance = Infinity;
  counts.forEach((count, group) => {
    for (let index = 0; index <= count; index++) {
      const away = Math.abs(slotTop(shape, counts, { group, index }) - top);
      if (away < distance) {
        distance = away;
        nearest = { group, index };
      }
    }
  });
  return nearest;
}

/** How far everything else moves to make room while the row at `from` hovers over `to`. */
export function makeRoom(shape: ListShape, counts: Counts, from: Slot, to: Slot) {
  const after = counts.map(
    (count, group) => count - Number(group === from.group) + Number(group === to.group),
  );
  const grown = (group: number) =>
    groupHeight(shape, after[group]) - groupHeight(shape, counts[group]);
  return {
    row(at: Slot): number {
      const others = at.index - Number(at.group === from.group && at.index > from.index);
      const index = others + Number(at.group === to.group && others >= to.index);
      return slotTop(shape, after, { group: at.group, index }) - slotTop(shape, counts, at);
    },
    /** The second group's heading. */
    head: grown(0),
    /** What follows the list. */
    tail: grown(0) + grown(1),
  };
}
