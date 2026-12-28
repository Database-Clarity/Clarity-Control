import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatNumbers, writeVariable, type Lang } from '@clarity/core';
import { ReadingSlots } from '../preview/ReadingTooltip';
import { TermLayer, type Mark, type SpanSource } from '../terms/TermLayer';
import { translationView } from '../terms/insert';
import { useNumberDocument } from '../editor/numbers/documents';
import { insertSourceNumber, insertSourceVariable } from '../editor/numbers/state';
import {
  numberContext,
  numberVersions,
  sourceDeclarations,
  type NumberSource,
} from '../editor/numbers/model';
import type { PreviewMode } from '../preview/previewMode';
import previewStyles from '../preview/TooltipPreview.module.scss';
import styles from './NumberEnglishSource.module.scss';
import { useStore } from 'zustand';
import { createPortal } from 'react-dom';

/** Raw after-side pieces keep their exact source offsets, including split WordDiff runs. */
export function numberAfter(source: NumberSource, text: string, offset: number): ReactNode {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const slot of source.slots) {
    const from = Math.max(0, slot.from - offset),
      to = Math.min(text.length, slot.to - offset);
    if (to <= from) continue;
    if (from > at) parts.push(text.slice(at, from));
    parts.push(
      <span key={`${slot.id}:${from}`} data-slot={slot.id}>
        {text.slice(from, to)}
      </span>,
    );
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

export function NumberEnglishSource({
  hash,
  lang,
  enabled,
  canInsert,
  stepping,
  text,
  raw = false,
  changes = false,
  hasEnhanced = false,
  version = 'base',
  children,
}: {
  hash: number;
  lang: Lang;
  enabled: boolean;
  canInsert: boolean;
  stepping: boolean;
  text: string;
  raw?: boolean;
  changes?: boolean;
  hasEnhanced?: boolean;
  version?: PreviewMode;
  children(renderAfter?: (text: string, offset: number) => ReactNode): ReactNode;
}) {
  const store = useNumberDocument(hash, lang);
  const currentSource = useStore(store, (state) => state.source);
  const source = currentSource?.text === text ? currentSource : null;
  const root = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<readonly number[]>([]);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const slotContext = useMemo(
    () => (source ? { text, ids: source.slots.map((slot) => slot.id), hash } : undefined),
    [source, text, hash],
  );
  useLayoutEffect(() => {
    let frame = 0;
    const reveal = (event: Event) => {
      const detail = (event as CustomEvent<{ hash: number; id: number }>).detail;
      if (detail?.hash !== hash || !source?.byId.has(detail.id)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const span = root.current?.querySelector<HTMLElement>(`[data-slot="${detail.id}"]`);
          if (!span) return;
          span.scrollIntoView({ block: 'center', inline: 'nearest' });
          span.tabIndex = -1;
          span.focus({ preventScroll: true });
        });
      });
    };
    window.addEventListener('clarity-number-reveal', reveal);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('clarity-number-reveal', reveal);
    };
  }, [hash, source]);
  const renderAfter = useCallback(
    (text: string, offset: number) => (source ? numberAfter(source, text, offset) : text),
    [source],
  );
  const spanSource: SpanSource = useCallback(
    (element) => {
      if (!source) return [];
      return [...element.querySelectorAll<HTMLElement>('[data-slot], [data-source-variable]')]
        .filter((span) => !span.closest('[role=tooltip]'))
        .flatMap((span): Mark[] => {
          const range = document.createRange();
          range.selectNodeContents(span);
          const variable = span.dataset.sourceVariable;
          if (variable) {
            if (!sourceDeclarations(source).some((declaration) => declaration.name === variable))
              return [];
            const token = writeVariable(variable);
            return [
              {
                range,
                term: {
                  en: variable,
                  kind: 'number',
                  official: [token],
                  insertOnClick: true,
                  number: {
                    kind: 'Variable',
                    context: raw ? token : (span.textContent ?? token),
                    scope: 'Variable reference',
                    insert: () => {
                      const view = translationView(hash);
                      return !!view && insertSourceVariable(view, variable);
                    },
                  },
                },
              },
            ];
          }
          const slot = source.byId.get(Number(span.dataset.slot));
          if (!slot) return [];
          const variant =
            raw || changes || !hasEnhanced
              ? ''
              : version !== 'compare'
                ? version === 'enhanced'
                  ? 'Enhanced'
                  : 'Base'
                : span.closest(`.${previewStyles.now}, [data-kind="added"]`)
                  ? 'Enhanced'
                  : span.closest(`.${previewStyles.was}, [data-kind="removed"]`)
                    ? 'Base'
                    : '';
          const rendered = !raw && !changes && !span.hasAttribute('data-hidden-number');
          const value =
            rendered && span.textContent ? formatNumbers(span.textContent, lang) : slot.display;
          return [
            {
              range,
              term: {
                en: value,
                kind: 'number',
                official: [value],
                insertOnClick: true,
                number: {
                  kind: { N: 'Number', S: 'Stacked', M: 'Formula' }[slot.kind],
                  context: numberContext(slot, value),
                  scope: [variant, slot.breadcrumb, `#${slot.id}`].filter(Boolean).join(' · '),
                  token: `#{=${slot.id}}`,
                  details: [numberVersions(slot), slot.kind === 'M' ? slot.value : ''].filter(
                    Boolean,
                  ),
                  insert: () => {
                    const view = translationView(hash);
                    return !!view && insertSourceNumber(view, slot.id);
                  },
                },
              },
            },
          ];
        });
    },
    [source, hash, raw, changes, lang, hasEnhanced, version],
  );
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !source || stepping || raw) {
      setHidden((previous) => (previous.length ? [] : previous));
      return;
    }
    const find = () => {
      setPane(element.querySelector<HTMLElement>('[data-number-source]'));
      if (changes && !element.querySelector('[data-number-source]')) {
        setHidden((previous) => (previous.length ? [] : previous));
        return;
      }
      const visible = new Set(
        [...element.querySelectorAll<HTMLElement>('[data-slot]:not([data-hidden-number])')]
          .filter((span) => !span.closest('[role=tooltip]'))
          .map((span) => Number(span.dataset.slot)),
      );
      const next = source.slots.filter((slot) => !visible.has(slot.id)).map((slot) => slot.id);
      setHidden((previous) => (previous.join(',') === next.join(',') ? previous : next));
    };
    find();
    const observer = new MutationObserver(find);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [source, stepping, raw, changes]);

  // Root-approved §4.5 exception: style existing spans to avoid global Highlight repainting.
  // Element identities stay installed while typing; only changed states write an attribute.
  useLayoutEffect(() => {
    if (!root.current || stepping || !source) return;
    let pointed: number | undefined;
    let spans: { element: HTMLElement; id: number }[] = [];
    const apply = () => {
      const snapshot = store.getSnapshot();
      for (const { element, id } of spans) {
        const name =
          id === (pointed ?? snapshot.next) ? 'next' : snapshot.used.has(id) ? 'used' : 'todo';
        if (element.dataset.numberState !== name) element.dataset.numberState = name;
      }
    };
    const rebuild = () => {
      const next = [...root.current!.querySelectorAll<HTMLElement>('[data-slot]')]
        .filter(
          (element) =>
            !element.closest('[role="tooltip"]') && source.byId.has(Number(element.dataset.slot)),
        )
        .map((element) => ({ element, id: Number(element.dataset.slot) }));
      const retained = new Set(next.map(({ element }) => element));
      for (const { element } of spans) {
        if (!retained.has(element)) delete element.dataset.numberState;
      }
      spans = next;
      apply();
    };
    rebuild();
    const point = (event: Event) => {
      const detail = (event as CustomEvent<{ hash: number; id?: number }>).detail;
      if (detail?.hash !== hash) return;
      pointed = detail.id;
      apply();
      if (pointed !== undefined)
        root.current
          ?.querySelector<HTMLElement>(`[data-slot="${pointed}"]`)
          ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    window.addEventListener('clarity-number-point', point);
    // CodeMirror may reuse a span and strip externally applied attributes when
    // the phone opens its pane again. Restore its state even when the node survives.
    const observer = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.attributeName !== 'data-number-state')) rebuild();
      else apply();
    });
    observer.observe(root.current, {
      childList: true,
      subtree: true,
      attributeFilter: ['data-slot', 'data-number-state'],
    });
    const unsubscribe = store.subscribe(apply);
    return () => {
      unsubscribe();
      window.removeEventListener('clarity-number-point', point);
      observer.disconnect();
      for (const { element } of spans) delete element.dataset.numberState;
    };
  }, [source, stepping, spanSource, store, hidden, raw, hash]);
  return (
    <ReadingSlots.Provider value={slotContext}>
      <div ref={root} className={styles.source} data-entry-text>
        <TermLayer
          hash={hash}
          lang={lang}
          enabled={enabled && !changes}
          markupSource={raw}
          canInsert={canInsert}
          stepping={stepping}
          spanSource={source ? spanSource : undefined}
        >
          {children(source ? renderAfter : undefined)}
          {!raw &&
            pane &&
            hidden.length > 0 &&
            createPortal(
              <p className={styles.hidden}>
                Not shown in the text:{' '}
                {hidden.map((id, index) => (
                  <span key={id}>
                    {index > 0 && ', '}
                    {source?.byId.get(id)?.variable && `${source.byId.get(id)!.variable} = `}
                    <span data-slot={id} data-hidden-number>
                      {source?.byId.get(id)?.kind === 'M'
                        ? source.byId.get(id)?.display
                        : source?.byId.get(id)?.value}
                    </span>
                  </span>
                ))}
              </p>,
              pane,
            )}
        </TermLayer>
      </div>
    </ReadingSlots.Provider>
  );
}
