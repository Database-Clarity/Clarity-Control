import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from '@codemirror/state';
import { Decoration, EditorView, keymap } from '@codemirror/view';
import { closeLinkEffect, hiddenLinkAt, openLinkEffect } from '../linkFields';

/**
 * Tab stops left over after a snippet is inserted. The first stop is selected by the insertion;
 * Tab and Shift+Tab move between the rest, and Esc, an edit elsewhere, or Tab past the last one
 * ends it. On touch, Enter steps forward too (past the last stop it leaves the caret after the
 * snippet), and the on-screen keyboard's Enter reads "next" or "done" meanwhile. The stops are
 * marked with a background and underline only (no padding or border), so the text they sit in
 * never moves. A link's stops are its fields: arriving at one opens them (linkFields.ts).
 */
export interface StopRange {
  from: number;
  to: number;
  /** A link or title with fields to fill in: the placeholder each of them was inserted with. */
  fields?: { text?: string; target?: string };
}
interface Stops {
  ranges: StopRange[];
  active: number;
  /** Where the inserted snippet ends. */
  end: number;
}

/** `end`: where the inserted snippet ends. */
export const setStops = StateEffect.define<{ ranges: StopRange[]; end: number }>();
export const clearStops = StateEffect.define<null>();
const activateStop = StateEffect.define<number>();
/** Where a new title's block starts that comes in with the change: it is no part of a stop. */
export const blockBehindStops = StateEffect.define<number>();

export const stopsField = StateField.define<Stops | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setStops)) {
        const { ranges, end } = effect.value;
        return ranges.length > 1 ? { ranges, active: 0, end } : null;
      }
      if (effect.is(clearStops)) return null;
    }
    // A redo does not know what was a field and what was a new title's block behind it.
    if (!value || transaction.isUserEvent('redo')) return null;
    const activated = transaction.effects.find((effect) => effect.is(activateStop));
    const block = transaction.effects.find((effect) => effect.is(blockBehindStops))?.value as
      number | undefined;
    const endOf = (at: number) => {
      const end = transaction.changes.mapPos(at, 1);
      return block !== undefined && transaction.changes.mapPos(at, -1) <= block
        ? Math.min(end, block)
        : end;
    };
    const ranges = transaction.docChanged
      ? value.ranges.map((range) => ({
          ...range,
          from: transaction.changes.mapPos(range.from, -1),
          to: endOf(range.to),
        }))
      : value.ranges;
    const end = transaction.docChanged ? endOf(value.end) : value.end;
    // Selecting somewhere outside every stop means the author has moved on.
    const main = transaction.state.selection.main;
    const inside = (index: number) =>
      main.from >= ranges[index]!.from && main.to <= ranges[index]!.to;
    // The active stop follows the selection (a tap into another field); a step names it.
    const active = activated
      ? (activated.value as number)
      : inside(value.active)
        ? value.active
        : ranges.findIndex((_, index) => inside(index));
    return active >= 0 ? { ranges, active, end } : null;
  },
});

/**
 * The stops of an insertion that hides its markup: a stop in a link's hidden code cannot be
 * selected, so a link with stops is one stop, its text. `kept`: the selection the insertion put in.
 */
export function visibleStops(
  state: EditorState,
  ranges: readonly StopRange[],
  kept: string,
): StopRange[] {
  const stops: StopRange[] = [];
  for (const range of ranges) {
    const link = hiddenLinkAt(state, range.from);
    if (!link) {
      stops.push(range);
      continue;
    }
    const known = stops.find((stop) => stop.from === link.openTo);
    const stop = known ?? { from: link.openTo, to: link.closeFrom, fields: {} };
    if (!known) stops.push(stop);
    if (range.from >= link.target.from)
      stop.fields = { ...stop.fields, target: state.sliceDoc(link.target.from, link.target.to) };
    else if (!kept.trim() || state.sliceDoc(range.from, range.to) !== kept)
      stop.fields = { ...stop.fields, text: state.sliceDoc(link.openTo, link.closeFrom) };
  }
  return stops;
}

/**
 * Opens a link's fields when the stop is one with some to fill in. `state` holds the text as it is
 * now. A field still on its placeholder opens empty; a filled one, and the words a snippet brings,
 * show (linkFields.ts). `before`: the text before an insertion that this stop is all of.
 */
export const stopEffects = (state: EditorState, stop: StopRange | undefined, before?: Text) => {
  const { text, target } = stop?.fields ?? {};
  const link = stop && (text || target) ? hiddenLinkAt(state, stop.from) : null;
  return link ? [openLinkEffect(link.openTo, {}, text ? 'text' : 'target', before)] : [];
};

/** From a link's fields on to the snippet's next stop, or past its last. False without stops. */
export const leaveStop = (view: EditorView) => {
  if (!go(view, 1, 'snippet')) return false;
  view.focus();
  return true;
};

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
      // The snippet can end where a link does, which alone would keep the link's fields open.
      effects: [clearStops.of(null), closeLinkEffect],
      scrollIntoView: true,
    });
    return step === 1;
  }
  view.dispatch({
    selection: EditorSelection.range(target.from, target.to),
    effects: [activateStop.of(next), closeLinkEffect, ...stopEffects(view.state, target)],
    scrollIntoView: true,
  });
  return true;
}

/** Touch keyboards have no Tab: there, Enter steps through a snippet's stops. */
const touch = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;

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
        { key: 'Enter', run: (view) => touch() && go(view, 1, 'snippet') },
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
