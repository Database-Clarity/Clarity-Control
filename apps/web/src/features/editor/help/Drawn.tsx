import type { ReactNode } from 'react';
import { elementTextTinted } from '@clarity/core';
import previewStyles from '../../preview/TooltipPreview.module.scss';
import { isLink } from '../links';
import { enhancedArrowSymbol, findSymbols, findTags } from '../symbols';
import styles from './MarkupHelp.module.scss';

/**
 * A text written the way the editor shows it: with Raw off, icons and the enhanced arrow are
 * drawn as their symbols and a colour tag's text takes the tag's tint (the same finders as the
 * editor's symbol view, symbols.ts); with Raw on, the markup as stored. `showMarkup` also shows
 * the tag markup itself (the help sheet teaches it); without it the tags are hidden as in the
 * editor, an element's opening tag drawn as its icon.
 */
export function Drawn({
  text,
  raw,
  showMarkup = true,
  showLinks = showMarkup,
}: {
  text: string;
  raw: boolean;
  showMarkup?: boolean;
  /** The code of links and titles alone (their address is what a review has to show). */
  showLinks?: boolean;
}) {
  if (raw) return <>{text}</>;
  const symbols = findSymbols(text);
  const tags = findTags(text);
  const icon = (name: string, key: number) => (
    <span
      key={key}
      className={`${styles.symbol} ${
        name === enhancedArrowSymbol ? styles.arrow : (previewStyles[name] ?? '')
      }`}
      data-symbol={name}
      aria-label={name === enhancedArrowSymbol ? 'enhanced arrow' : name}
      role="img"
    />
  );
  // Plain text and symbols between two positions (a tag's text holds no other tag: they never nest).
  const plain = (from: number, to: number, out: ReactNode[]) => {
    const pieces: ReactNode[] = [];
    let at = from;
    for (const symbol of symbols) {
      if (symbol.from < at || symbol.to > to) continue;
      if (symbol.from > at) pieces.push(text.slice(at, symbol.from));
      pieces.push(icon(symbol.name, symbol.from));
      at = symbol.to;
    }
    if (at < to) pieces.push(text.slice(at, to));
    glue(pieces, out, from);
  };
  const out: ReactNode[] = [];
  let at = 0;
  for (const tag of tags) {
    if (tag.from < at) continue;
    plain(at, tag.from, out);
    const inner: ReactNode[] = [];
    plain(tag.openTo, tag.closeFrom, inner);
    // The help sheet keeps the tag's own markup (it teaches it); the editor hides it.
    const markup = isLink(tag) ? showLinks : showMarkup;
    if (markup) out.push(text.slice(tag.from, tag.openTo));
    else if (tag.element) out.push(icon(tag.name, tag.from));
    const tinted = !tag.element || elementTextTinted(text.slice(tag.openTo, tag.closeFrom));
    out.push(
      <span
        key={`t${tag.from}`}
        className={
          tinted ? (tag.element ? `${styles.tint} ${styles.elementTint}` : styles.tint) : undefined
        }
        data-tint={tinted ? (tag.name === 'exotic' ? 'yellow' : tag.name) : undefined}
      >
        {inner}
      </span>,
    );
    if (markup) out.push(text.slice(tag.closeFrom, tag.to));
    at = tag.to;
  }
  plain(at, text.length, out);
  return <>{out}</>;
}

/**
 * A symbol never wraps away from the text it touches (PRODUCT 2026-11-27, as the editor and the
 * preview keep it): each run of text and symbols with no space in it is one unbreakable piece.
 */
function glue(pieces: readonly ReactNode[], out: ReactNode[], key: number) {
  let word: ReactNode[] = [];
  let symbol = false;
  const flush = () => {
    if (symbol)
      out.push(
        <span key={`g${key}-${out.length}`} className={styles.glue}>
          {word}
        </span>,
      );
    else out.push(...word);
    word = [];
    symbol = false;
  };
  for (const piece of pieces) {
    if (typeof piece !== 'string') {
      word.push(piece);
      symbol = true;
      continue;
    }
    for (const part of piece.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        flush();
        out.push(part);
      } else word.push(part);
    }
  }
  flush();
}
