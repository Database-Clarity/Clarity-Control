import { EditorView } from '@codemirror/view';
import type { EditorData } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import { gapText, placesOf, type LineGap, type Place } from '../translations/parity';
import { useShowEditor } from './VariantWorkspace';
import styles from './TranslationBanner.module.scss';
import pageStyles from './TooltipPage.module.scss';

const excerptLength = 60;
/** The line a place stands on, as the person sees it. */
function lineOf(text: string, { from }: Place) {
  const start = text.lastIndexOf('\n', from - 1) + 1;
  const end = text.indexOf('\n', from);
  const line = text.slice(start, end < 0 ? undefined : end).trim();
  return {
    number: text.slice(0, from).split('\n').length,
    excerpt: line.length > excerptLength ? `${line.slice(0, excerptLength)}…` : line,
  };
}

/** What to do about a line that has no place in the text yet. */
const addHint = (gap: LineGap) => `Translate the block "export ${gap.name}" from the English text.`;

/**
 * Leads to the places where a translation still uses what English no longer has: straight there for
 * a single one, else through a list. It never changes the text, since only the translator knows
 * what the sentence needs.
 */
export function LineGapsControl({
  gaps,
  text,
  data,
  view: editor,
}: {
  gaps: readonly LineGap[];
  /** The text being judged, with \n line ends as in the editor. */
  text: string;
  data: EditorData;
  view(): EditorView | null;
}) {
  const showEditor = useShowEditor();
  const show = (gap: LineGap, index: number) => {
    showEditor();
    // On a phone the editor can be behind another tab: it lays out first.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const view = editor();
        // Found again in the live text, so a click after typing lands on the right place.
        const place = view && placesOf(view.state.sliceDoc(), gap, data)[index];
        if (!view || !place) return;
        view.dispatch({
          selection: { anchor: place.from, head: place.to },
          effects: EditorView.scrollIntoView(place.from, { y: 'center' }),
        });
        view.focus();
      }),
    );
  };
  const listed = gaps.map((gap) => ({ gap, places: placesOf(text, gap, data) }));
  if (listed.length === 1 && listed[0]!.places.length === 1)
    return (
      <button type="button" className={pageStyles.ghost} onClick={() => show(listed[0]!.gap, 0)}>
        Show
      </button>
    );
  return (
    <Popover
      label="Differences from English"
      trigger="Show"
      className={pageStyles.ghost}
      width={360}
    >
      {(close) => (
        <ul className={styles.gaps}>
          {listed.map(({ gap, places }) => (
            <li key={`${gap.change}/${JSON.stringify(gap.use)}/${gap.name}`}>
              <p>{gapText(gap)}</p>
              {gap.change === 'added' && <p className={styles.hint}>{addHint(gap)}</p>}
              {places.map((place, index) => {
                const { number, excerpt } = lineOf(text, place);
                return (
                  <button
                    key={place.from}
                    type="button"
                    onClick={() => {
                      close(false);
                      show(gap, index);
                    }}
                  >
                    <span>Line {number}</span>
                    <span className={styles.excerpt}>{excerpt}</span>
                  </button>
                );
              })}
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
