import { useContext, useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { numberProse, numberSlots, numberTargetRanges, variableReferences } from '@clarity/core';
import { ReadingSlots, readingSlotsFor } from '../preview/ReadingTooltip';
import { clarityHighlighting, clarityLanguage } from '../editor/language';
import styles from './EnglishRaw.module.scss';

/**
 * The English as its markup source (translate mode's Raw): read-only, highlighted like the editor
 * (the same language and highlight style), selectable and copyable.
 */
export function EnglishRaw({ text, sourceHash }: { text: string; sourceHash?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const slots = readingSlotsFor(useContext(ReadingSlots), text, sourceHash);
  const marks = useRef(new Compartment());
  const decorated = useRef(false);
  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          // Focusable though not editable, so Ctrl+A selects just the markup, ready to copy.
          EditorView.contentAttributes.of({
            'aria-label': 'English markup',
            'aria-readonly': 'true',
            role: 'textbox',
            tabindex: '0',
            lang: 'en',
          }),
          EditorView.domEventHandlers({
            keydown(event, view) {
              if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a')
                return false;
              event.preventDefault();
              window.getSelection()?.selectAllChildren(view.contentDOM);
              return true;
            },
          }),
          clarityLanguage,
          clarityHighlighting,
          marks.current.of(EditorView.decorations.of(Decoration.none)),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
      decorated.current = false;
    };
    // The text is swapped in place below; the view lives as long as the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const numbers = slots ? numberSlots(text) : [];
    const ranges = numbers.flatMap((slot, index) =>
      slots?.[index] === undefined
        ? []
        : [
            Decoration.mark({ attributes: { 'data-slot': String(slots[index]) } }).range(
              slot.from,
              slot.to,
            ),
          ],
    );
    if (slots) {
      let offset = 0;
      for (const line of numberProse(text).split('\n')) {
        if (!/^\s*(?:var |import |(?:title|export) .+\($)/.test(line)) {
          const targets = numberTargetRanges(line);
          for (const ref of variableReferences(line, offset)) {
            if (
              ref.name === 'e' ||
              numbers.some((slot) => slot.from <= ref.from && slot.to >= ref.to) ||
              targets.some(
                (target) => offset + target.from <= ref.from && offset + target.to >= ref.to,
              )
            )
              continue;
            ranges.push(
              Decoration.mark({ attributes: { 'data-source-variable': ref.name } }).range(
                ref.from,
                ref.to,
              ),
            );
          }
        }
        offset += line.length + 1;
      }
    }
    const textChanged = editor.state.doc.toString() !== text;
    // An indexed source can arrive after the pane mounts. Leave its initial empty
    // decorations alone until there is something to add or clear.
    const decorationsChanged = decorated.current || ranges.length > 0;
    if (!textChanged && !decorationsChanged) return;
    editor.dispatch({
      changes: textChanged ? { from: 0, to: editor.state.doc.length, insert: text } : undefined,
      effects: decorationsChanged
        ? marks.current.reconfigure(EditorView.decorations.of(Decoration.set(ranges, true)))
        : undefined,
    });
    decorated.current = ranges.length > 0;
  }, [text, slots]);
  return <div ref={host} className={styles.raw} data-english-raw="" />;
}
