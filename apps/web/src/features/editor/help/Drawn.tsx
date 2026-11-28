import type { ReactNode } from 'react';
import { elementTextTinted } from '@clarity/core';
import previewStyles from '../../preview/TooltipPreview.module.scss';
import { enhancedArrowSymbol, findSymbols, findTags } from '../symbols';
import styles from './MarkupHelp.module.scss';

/**
 * A help example written the way the editor shows it: with Raw off, icons and the enhanced arrow
 * are drawn as their symbols and a colour tag's text takes the tag's tint, its markup kept as the
 * editor shows it with the caret in the tag (the same finders as the editor's symbol view,
 * symbols.ts); with Raw on, the markup as stored.
 */
export function Drawn({ text, raw }: { text: string; raw: boolean }) {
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
    let at = from;
    for (const symbol of symbols) {
      if (symbol.from < at || symbol.to > to) continue;
      if (symbol.from > at) out.push(text.slice(at, symbol.from));
      out.push(icon(symbol.name, symbol.from));
      at = symbol.to;
    }
    if (at < to) out.push(text.slice(at, to));
  };
  const out: ReactNode[] = [];
  let at = 0;
  for (const tag of tags) {
    if (tag.from < at) continue;
    plain(at, tag.from, out);
    const inner: ReactNode[] = [];
    plain(tag.openTo, tag.closeFrom, inner);
    // The tag's own markup stays: the sheet teaches it (the editor shows it while the caret is in it).
    out.push(text.slice(tag.from, tag.openTo));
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
      text.slice(tag.closeFrom, tag.to),
    );
    at = tag.to;
  }
  plain(at, text.length, out);
  return <>{out}</>;
}
