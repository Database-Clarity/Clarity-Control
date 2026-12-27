import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { draftKey } from '../draftKeys';
import type { Drafts } from '../draftStorage';
import { browserId, openSaves, useLateSaves, type LateSave } from './lateSaves';
import { tooltipName } from './saveGroups';

const list = new Intl.ListFormat('en');
const number = new Intl.NumberFormat('en');

/** "A", "A, B, and C", or "A, B, and 1,234 more". */
function namesOf({ keys, more }: LateSave, data: EditorData, drafts: Drafts): string {
  const total = keys.length + more;
  const names = keys
    .slice(0, total > 3 ? 2 : 3)
    .map((key) => tooltipName(draftKey(key), data, drafts[key]));
  const rest = total - names.length;
  return list.format([
    ...names,
    ...(rest ? [`${number.format(rest)} ${names.length ? 'more' : 'tooltips'}`] : []),
  ]);
}

function whyOf({ ended, reason, keys, more }: LateSave): string {
  if (ended === 'changed')
    return keys.length + more === 1
      ? 'somebody else changed it first'
      : 'somebody else changed one of them first';
  const unknown = ended === 'lost' ? 'how it ended is not known' : 'the server had a problem';
  return reason?.replace(/\.+$/, '') || unknown;
}

/** One sentence per outcome, and where the texts are. */
export function lateSaveText(
  saves: readonly LateSave[],
  data: EditorData,
  drafts: Drafts,
  here: string | null,
): string {
  const shown = saves.slice(0, 3);
  const group = (lead: string, rows: LateSave[]) =>
    rows.length
      ? [
          `${lead}: ${rows.map((save) => `${namesOf(save, data, drafts)} (${whyOf(save)})`).join('; ')}.`,
        ]
      : [];
  const rest = saves.length - shown.length;
  const local = saves.filter(({ browser }) => browser !== null && browser === here).length;
  const one = saves.length === 1 && saves[0]!.keys.length + saves[0]!.more === 1;
  return [
    ...group(
      'Not saved',
      shown.filter(({ ended }) => ended !== 'lost'),
    ),
    ...group(
      'Maybe not saved',
      shown.filter(({ ended }) => ended === 'lost'),
    ),
    ...(rest ? [`${rest} more ${rest === 1 ? 'save' : 'saves'} failed.`] : []),
    local === saves.length
      ? `${one ? 'The draft is' : 'The drafts are'} still here: review and save again.`
      : local
        ? 'Some of the texts are still drafts here, the others in the browser where you saved them.'
        : one
          ? 'The text is still a draft in the browser where you saved it.'
          : 'The texts are still drafts in the browser where you saved them.',
  ].join(' ');
}

/**
 * The notice about saves that failed after their page had closed; null when there is none. In the
 * browser that has the drafts, a tooltip without one was saved or given up since.
 */
export function useLateSaveText(): string | null {
  const saves = useLateSaves(useShallow(openSaves));
  const data = useDataStore((state) => state.data);
  const here = browserId();
  const local = ({ browser }: LateSave) => browser !== null && browser === here;
  /** The tooltips of saves made here that still have their draft. */
  const drafted = useDraftStore(
    useShallow(({ drafts }) =>
      saves.filter(local).flatMap(({ keys }) => keys.filter((key) => drafts[key])),
    ),
  );
  const settled = useDraftStore((state) => state.hydrated && !state.error);
  const left = saves
    .map((save) =>
      local(save) ? { ...save, keys: save.keys.filter((key) => drafted.includes(key)) } : save,
    )
    .filter((save) => save.keys.length || !local(save));
  const gone = saves.filter(({ id }) => !left.some((save) => save.id === id)).map(({ id }) => id);
  const answered = settled ? gone.join() : '';
  useEffect(() => {
    if (answered) useLateSaves.getState().seen(answered.split(','));
  }, [answered]);
  return left.length && data
    ? lateSaveText(left, data, useDraftStore.getState().drafts, here)
    : null;
}
