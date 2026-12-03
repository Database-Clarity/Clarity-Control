import { EditorSelection, Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap } from '@codemirror/view';

/**
 * Tab stops left over after a snippet is inserted. The first stop is selected by the insertion;
 * Tab and Shift+Tab move between the rest, and Esc, an edit elsewhere, or Tab past the last one
 * ends it. On touch, Enter steps forward too (past the last stop it leaves the caret after the
 * snippet), and the on-screen keyboard's Enter reads "next" or "done" meanwhile. The stops are
 * marked with a background and underline only (no padding or border), so the text they sit in
 * never moves.
 */
export interface StopRange {
  from: number;
  to: number;
}
interface Stops {
  ranges: StopRange[];
  active: number;
  /** Where the inserted snippet ends. */
  end: number;
}

/** `end`: where the inserted snippet ends (the last stop's end when absent). */
export const setStops = StateEffect.define<{ ranges: StopRange[]; end?: number }>();
const clearStops = StateEffect.define<null>();
const activateStop = StateEffect.define<number>();

export const stopsField = StateField.define<Stops | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setStops)) {
        const { ranges, end } = effect.value;
        return ranges.length > 1
          ? { ranges, active: 0, end: end ?? ranges[ranges.length - 1]!.to }
          : null;
      }
      if (effect.is(clearStops)) return null;
    }
    if (!value) return value;
    const activated = transaction.effects.find((effect) => effect.is(activateStop));
    const active = activated ? (activated.value as number) : value.active;
    const ranges = transaction.docChanged
      ? value.ranges.map((range) => ({
          from: transaction.changes.mapPos(range.from, -1),
          to: transaction.changes.mapPos(range.to, 1),
        }))
      : value.ranges;
    const end = transaction.docChanged ? transaction.changes.mapPos(value.end, 1) : value.end;
    // Selecting somewhere outside every stop means the author has moved on.
    const main = transaction.state.selection.main;
    const inside = ranges.some((range) => main.from >= range.from && main.to <= range.to);
    return inside ? { ranges, active, end } : null;
  },
});

/** Step to the next or previous stop; past the last one, finish at `finish` (or the stop's end). */
function go(view: EditorView, step: 1 | -1, finish?: 'snippet'): boolean {
  const stops = view.state.field(stopsField, false);
  if (!stops) return false;
  const next = stops.active + step;
  const target = stops.ranges[next];
  if (!target) {
    // Past the last stop: finish where that stop (or, for Enter, the snippet) ends.
    const last = stops.ranges[stops.ranges.length - 1]!;
    view.dispatch({
      selection: EditorSelection.cursor(finish === 'snippet' ? stops.end : last.to),
      effects: clearStops.of(null),
      scrollIntoView: true,
    });
    return step === 1;
  }
  view.dispatch({
    selection: EditorSelection.range(target.from, target.to),
    effects: activateStop.of(next),
    scrollIntoView: true,
  });
  return true;
}

/** Touch keyboards have no Tab: there, Enter steps through a snippet's stops. */
const touch = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;

/** Enter during a stop session on touch: the next stop, or done after the last. */
export function enterStop(view: EditorView, isTouch = touch()): boolean {
  if (!isTouch || !view.state.field(stopsField, false)) return false;
  return go(view, 1, 'snippet');
}

export function stopsExtension(): Extension {
  return [
    stopsField,
    EditorView.decorations.from(stopsField, (stops) =>
      stops
        ? Decoration.set(
            stops.ranges
              .filter((range) => range.to > range.from)
              .map((range) =>
                Decoration.mark({ class: 'cm-suggestStop' }).range(range.from, range.to),
              ),
            true,
          )
        : Decoration.none,
    ),
    // On-screen keyboards label their Enter key from this while a session runs.
    EditorView.contentAttributes.of((view): Record<string, string> => {
      const stops = view.state.field(stopsField, false);
      if (!stops) return {};
      return { enterkeyhint: stops.active < stops.ranges.length - 1 ? 'next' : 'done' };
    }),
    Prec.high(
      keymap.of([
        { key: 'Tab', run: (view) => go(view, 1) },
        { key: 'Shift-Tab', run: (view) => go(view, -1) },
        { key: 'Enter', run: (view) => enterStop(view) },
        {
          key: 'Escape',
          run: (view) => {
            if (!view.state.field(stopsField, false)) return false;
            view.dispatch({ effects: clearStops.of(null) });
            return true;
          },
        },
      ]),
    ),
  ];
}
