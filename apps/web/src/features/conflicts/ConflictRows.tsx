import { useState } from 'react';
import {
  languages,
  type CompendiumData,
  type CompendiumLink,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { RichCell } from '../compendium/RichCell';
import { SheetCell } from '../compendium/sheetSurface';
import { SourceRef } from '../compendium/SourceRef';
import { linkLocation } from '../compendium/sourceLocation';
import { useCompendiumStore } from '../compendium/store';
import { languageLabel } from '../../languageLabels';
import {
  useConflictStore,
  usePausedForOtherTab,
  type ConflictSession,
  type RowChoice,
} from '../../stores/conflicts';
import { useDraftStore } from '../../stores/drafts';
import type { DraftKey } from '../../services/draftKeys';
import { PanelRow } from '../../ui/PanelRow';
import { fieldValue } from './reducer';
import { markersIn } from './summary';
import styles from './ConflictRows.module.scss';

const fieldNames: Record<string, string> = {
  compendium: 'Compendium link',
  custom: 'Custom name',
  bungieSnapshot: 'Bungie text',
  archive: 'Archive note',
};

const short = (value: unknown) => {
  const text = value === undefined ? 'none' : JSON.stringify(value);
  return text.length > 36 ? `${text.slice(0, 35)}…` : text;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function describe(session: ConflictSession, field: string, source: CompendiumData | null) {
  if (field === '$exists' && session.global) {
    if (session.mine.archive)
      return {
        label: 'Changed on the server',
        summary: 'Someone changed this global while you removed it.',
        mine: 'Remove it anyway',
        theirs: 'Keep the global and discard my removal',
      };
    return session.head === null
      ? {
          label: 'Removed on the server',
          summary: 'Someone removed this global while you edited it.',
          mine: 'Keep mine and save it as a new global',
          theirs: 'Accept the removal and discard my draft',
        }
      : {
          label: 'Created on the server',
          summary: 'This global was already saved with other text.',
          mine: 'Keep mine and save over it',
          theirs: 'Use the saved one and discard my draft',
        };
  }
  if (field === '$exists') {
    return session.head === null
      ? {
          label: 'Deleted on the server',
          summary: 'Someone deleted this tooltip while you edited it.',
          mine: 'Keep mine and save it again',
          theirs: 'Accept the deletion and discard my draft',
        }
      : {
          label: 'Created on the server',
          summary: 'Someone created this tooltip while you did.',
          mine: 'Keep mine and save over theirs',
          theirs: 'Use theirs and discard my draft',
        };
  }
  const read = (tooltip: Tooltip | null) => (tooltip ? fieldValue(tooltip, field) : undefined);
  if (field === 'compendium') {
    // A Compendium link reads as its sheet location (tab · section · range) with a link to it,
    // never as raw JSON with a gid.
    const place = (tooltip: Tooltip | null) => {
      const link = read(tooltip) as CompendiumLink | undefined;
      return link ? linkLocation(link, source) : undefined;
    };
    const mine = place(session.mine);
    const theirs = place(session.head);
    if (mine && theirs && mine.label === theirs.label)
      // The place says nothing here: the two copies of its text are what to choose from.
      return {
        label: fieldNames[field],
        summary: 'You and someone else saved different text from the same Compendium cells.',
        copies: {
          mine: session.mine.compendium!.snapshot,
          theirs: session.head!.compendium!.snapshot,
        },
        mine: 'Keep my copy',
        theirs: 'Use their copy',
      };
    return {
      label: fieldNames[field],
      summary: `Mine ${mine?.label ?? 'none'} · theirs ${theirs?.label ?? 'none'}`,
      detail: (
        <>
          Mine {mine ? <SourceRef location={mine} /> : 'none'} · theirs{' '}
          {theirs ? <SourceRef location={theirs} /> : 'none'}
        </>
      ),
      mine: 'Keep my value',
      theirs: 'Use their value',
    };
  }
  if (field === 'custom' && session.global)
    return {
      label: 'Name',
      summary: `Mine ${session.mine.custom?.name} · theirs ${session.head?.custom?.name}`,
      mine: 'Keep my name',
      theirs: 'Use their name',
    };
  return {
    label: fieldNames[field] ?? field,
    summary: `Mine ${short(read(session.mine))} · theirs ${short(read(session.head))}`,
    mine: 'Keep my value',
    theirs: 'Use their value',
  };
}

type Copies = Record<RowChoice, CompendiumLink['snapshot']>;

function CopyChoice({ sentence, copies }: { sentence: string; copies: Copies }) {
  return (
    <>
      <p className={styles.sentence}>{sentence}</p>
      <div className={styles.copies}>
        {(['mine', 'theirs'] as const).map((side) => (
          <section key={side} aria-label={side === 'mine' ? 'Mine' : 'Theirs'}>
            <h4>{side === 'mine' ? 'Mine' : 'Theirs'}</h4>
            <SheetCell>
              <RichCell cell={copies[side]} />
            </SheetCell>
          </section>
        ))}
      </div>
    </>
  );
}

/**
 * What a conflict leaves besides the text blocks: a row per non-text field that still needs a
 * choice (mine or theirs), and a pointer to other languages whose text carries marker blocks.
 * Pinned under the preview with the other rows.
 */
export function ConflictRows({
  hash,
  lang,
  onLanguage,
  onMoved,
}: {
  /** A tooltip's hash, or a global's stable ID. */
  hash: DraftKey;
  lang: Lang;
  onLanguage(lang: Lang): void;
  /** Keeping mine made the draft a new global, under this ID. */
  onMoved?(key: DraftKey): void;
}) {
  const session = useConflictStore((state) => state.sessions[hash]);
  const source = useCompendiumStore((state) => state.data);
  const answer = useConflictStore((state) => state.choose);
  const choose = (field: string, choice: RowChoice) => {
    const moved = answer(hash, field, choice);
    if (moved) onMoved?.(moved);
  };
  const paused = usePausedForOtherTab();
  const [copiesOpen, setCopiesOpen] = useState(true);
  const draft = useDraftStore((state) => state.drafts[hash]);
  const markers = draft ? markersIn(draft.next) : {};
  const others = languages.filter((other) => other !== lang && markers[other]);
  const here = markers[lang] ?? 0;
  const open = session ? Object.entries(session.rows).filter(([, choice]) => choice === null) : [];
  if (!here && !others.length && !open.length) return null;
  return (
    <section aria-label="Conflicts" data-conflict-rows>
      {here > 0 && <PanelRow label="Conflicts" summary={`${plural(here, 'conflict')} · F8 next`} />}
      {others.map((other) => (
        <PanelRow
          key={other}
          label={languageLabel(other)}
          summary={`${plural(markers[other]!, 'conflict')} in the text`}
          actions={
            <button type="button" onClick={() => onLanguage(other)}>
              Open
            </button>
          }
        />
      ))}
      {session &&
        open.map(([field]) => {
          const text = describe(session, field, source);
          const copies = 'copies' in text ? text.copies : undefined;
          return (
            <PanelRow
              key={field}
              label={
                <span title={text.summary} data-entry-text>
                  {text.label}
                </span>
              }
              // The explanation is the label's tooltip; a one-line summary only where it can fit.
              summary={
                field === '$exists' || copies
                  ? undefined
                  : 'detail' in text
                    ? text.detail
                    : text.summary
              }
              {...(copies && { open: copiesOpen, onOpenChange: setCopiesOpen })}
              actions={
                <>
                  <button
                    type="button"
                    aria-label={`${text.mine} (${text.label})`}
                    title={text.mine}
                    disabled={paused}
                    onClick={() => choose(field, 'mine')}
                  >
                    Mine
                  </button>
                  <button
                    type="button"
                    aria-label={`${text.theirs} (${text.label})`}
                    title={text.theirs}
                    disabled={paused}
                    onClick={() => choose(field, 'theirs')}
                  >
                    Theirs
                  </button>
                </>
              }
            >
              {copies && <CopyChoice sentence={text.summary} copies={copies} />}
            </PanelRow>
          );
        })}
    </section>
  );
}
