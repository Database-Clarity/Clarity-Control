import { useEffect } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { draftKey, type DraftKey } from '../draftKeys';
import { readSaveReceipts, type Drafts } from '../draftStorage';
import { browserId, saveSeen, type LateSave } from './notedSave';
import { tooltipName } from './saveGroups';

/** Saves that failed after their page had closed, on this device or another, until seen. */
export const useLateSaves = create<{
  saves: LateSave[];
  /** Takes what the server has for `owner`. `current` says whether the answer is still wanted. */
  adopt(saves: LateSave[], owner: string, current: () => boolean): Promise<void>;
  /** These tooltips were saved now, so an earlier failure no longer matters. */
  saved(keys: Iterable<DraftKey>): void;
  /** Without ids: all of them. */
  seen(ids?: readonly string[]): void;
}>((set, get) => ({
  saves: [],
  async adopt(saves, owner, current) {
    const here = browserId();
    const receipts = saves.some(({ browser }) => browser === here)
      ? await readSaveReceipts(owner).catch(() => [])
      : [];
    if (!current()) return;
    // recovery.ts reports a large save of this browser itself, and offers its conflicts.
    const reported = new Set(receipts.flatMap(({ stageId }) => stageId ?? []));
    set({ saves: saves.filter(({ id }) => !reported.has(id)) });
  },
  saved(keys) {
    const { saves, seen } = get();
    if (!saves.length) return;
    const now = new Set([...keys].map(String));
    const left = saves.map((save) => ({ ...save, keys: save.keys.filter((key) => !now.has(key)) }));
    set({ saves: left });
    const answered = left.filter(({ keys, more }) => !keys.length && !more).map(({ id }) => id);
    if (answered.length) seen(answered);
  },
  seen(ids = get().saves.map(({ id }) => id)) {
    if (!ids.length) return;
    set({ saves: get().saves.filter(({ id }) => !ids.includes(id)) });
    void saveSeen(ids);
  },
}));

const list = new Intl.ListFormat('en');

/** "A", "A, B, and C", or "A, B, and 1,234 more". */
function namesOf({ keys, more }: LateSave, data: EditorData, drafts: Drafts): string {
  const total = keys.length + more;
  const names = keys
    .slice(0, total > 3 ? 2 : 3)
    .map((key) => tooltipName(draftKey(key), data, drafts[key]));
  const rest = total - names.length;
  return list.format([
    ...names,
    ...(rest ? [`${rest.toLocaleString('en')} ${names.length ? 'more' : 'tooltips'}`] : []),
  ]);
}

function whyOf({ ended, reason, keys, more }: LateSave): string {
  if (ended === 'changed')
    return keys.length + more === 1
      ? 'somebody else changed it first'
      : 'somebody else changed one of them first';
  if (ended === 'lost') return 'the server stopped before it was done';
  return reason?.replace(/\.+$/, '') || 'the server had a problem';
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
  const saves = useLateSaves((state) => state.saves);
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
