import type { CompendiumSheet } from '@clarity/core';
import { isPickerSeparator } from './pickerSeparators';

/**
 * A run of neighbouring columns sized as one: `empty` (no text: a sliver), `fit` (short lines,
 * e.g. names: as wide as its longest line), or `fill` (long text: shares the width left).
 */
export type PickerTrack = {
  first: number;
  last: number;
  kind: 'empty' | 'fit' | 'fill';
  /** Width of an empty or fit track, in rem (desktop). */
  rem: number;
  /** Longest line of the track, in characters (fit and fill tracks). */
  longest: number;
};
export type PickerTracks = { columns: number; tracks: PickerTrack[] };

const longestLine = (plain: string) =>
  Math.max(0, ...plain.split('\n').map((line) => line.trim().length));
// Sheet text is 12-13px: about 0.4rem per character on average, plus the cell's padding.
const perChar = 0.4;
const padding = 1.25;
const tracks = new WeakMap<CompendiumSheet, PickerTracks>();

/**
 * A tab's column tracks from its cell text alone (no DOM measuring), cached with the sheet. Two
 * neighbouring columns share a track when more text cells cross their boundary than end at it, so
 * a description merged across C:F is sized as one column.
 */
export function pickerTracks(tab: CompendiumSheet): PickerTracks {
  const cached = tracks.get(tab);
  if (cached) return cached;
  const grid = (tab.grid ?? []).filter((entry) => !isPickerSeparator(entry.cell));
  const columns = Math.max(1, ...(tab.grid ?? []).map((entry) => entry.col + (entry.colSpan ?? 1)));
  const cross = new Array<number>(columns).fill(0);
  const edge = new Array<number>(columns).fill(0);
  for (const entry of grid) {
    const end = entry.col + (entry.colSpan ?? 1) - 1;
    for (let boundary = entry.col + 1; boundary <= end; boundary++) cross[boundary]++;
    edge[entry.col]++;
    if (end + 1 < columns) edge[end + 1]++;
  }
  const result: PickerTrack[] = [];
  for (let col = 0; col < columns; col++) {
    const last = result.at(-1);
    if (last && cross[col] > edge[col]) last.last = col;
    else result.push({ first: col, last: col, kind: 'empty', rem: 0.75, longest: 0 });
  }
  for (const track of result) {
    const lines = grid
      .filter(
        (entry) => entry.col >= track.first && entry.col + (entry.colSpan ?? 1) - 1 <= track.last,
      )
      .map((entry) => longestLine(entry.cell.plain))
      .sort((a, b) => a - b);
    if (!lines.length) continue;
    const p90 = lines[Math.min(lines.length - 1, Math.floor(lines.length * 0.9))];
    track.longest = lines.at(-1)!;
    if (p90 <= 30) {
      track.kind = 'fit';
      track.rem = Math.min(15, Math.max(3.5, Math.min(track.longest, 34) * perChar + padding));
    } else track.kind = 'fill';
  }
  const value = { columns, tracks: result };
  tracks.set(tab, value);
  return value;
}

/**
 * Column widths in rem for a sheet region `available` rem wide (after the row numbers). Fit tracks
 * keep their width (narrower on phones, where names wrap); fill tracks share what is left, each at
 * least `fillMin` and at most its longest line. A track's width is split evenly over its columns.
 */
export function pickerColumnWidths(layout: PickerTracks, available: number, phone: boolean) {
  const fillMin = phone ? 10.4 : 20;
  const fitWidth = (track: PickerTrack) =>
    track.kind === 'fit' ? Math.min(phone ? 6.5 : 15, track.rem) : track.rem;
  const fills = layout.tracks.filter((track) => track.kind === 'fill');
  const fixed = layout.tracks
    .filter((track) => track.kind !== 'fill')
    .reduce((sum, track) => sum + fitWidth(track), 0);
  const most = (track: PickerTrack) =>
    Math.max(fillMin, Math.min(60, track.longest * perChar + padding));
  const share = new Map(fills.map((track) => [track, fillMin]));
  let left = available - fixed - fills.length * fillMin;
  let open = fills;
  while (left > 0.01 && open.length) {
    const each = left / open.length;
    const next: PickerTrack[] = [];
    for (const track of open) {
      const add = Math.min(each, most(track) - share.get(track)!);
      share.set(track, share.get(track)! + add);
      left -= add;
      if (most(track) - share.get(track)! > 0.01) next.push(track);
    }
    open = next;
  }
  // Every fill track at its longest line and room to spare: the rest still goes to them, so the
  // sheet spans the stage instead of leaving a strip.
  if (left > 0.01 && fills.length)
    for (const track of fills) share.set(track, share.get(track)! + left / fills.length);
  const widths = new Array<number>(layout.columns).fill(0);
  for (const track of layout.tracks) {
    const total = track.kind === 'fill' ? share.get(track)! : fitWidth(track);
    for (let col = track.first; col <= track.last; col++)
      widths[col] = total / (track.last - track.first + 1);
  }
  return widths;
}
