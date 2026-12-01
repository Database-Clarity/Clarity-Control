import { useMemo } from 'react';
import { AnnotatedTooltip, type VisibleReportMark, type LineKey } from './AnnotatedTooltip';
import { compareReportMarks, projectReportMark } from './compareMarks';
import type { DraftNote, Mark } from './draft';
import type { RenderLine, ReportRender } from './tooltipRender';
import { sameRendition } from './versions';
import type { PublicAnchor, ReportCatalog } from '../../../services/reports';
import styles from './ReportPage.module.scss';
import extras from './FormExtras.module.scss';

export type ReportCompareNote = DraftNote & { sourceLabel?: string; number?: number };

export function ReportCompare({
  base,
  enhanced,
  primary,
  notes,
  existing = [],
  catalog,
  counterpartStatus,
  onTap,
  onSelect,
  onLineKey,
  onMarked,
  reserved = false,
}: {
  base?: ReportRender;
  enhanced?: ReportRender;
  primary: number;
  notes: ReportCompareNote[];
  existing?: PublicAnchor[];
  catalog?: ReportCatalog;
  counterpartStatus?: 'loading' | 'unavailable';
  reserved?: boolean;
  onMarked?(id: string): void;
  onTap?(render: ReportRender, line: RenderLine, offset: number): void;
  onSelect?(render: ReportRender, mark: Mark, extend: boolean): void;
  onLineKey?(render: ReportRender, line: RenderLine, key: LineKey): void;
}) {
  const changes = useMemo(
    () => (base && enhanced ? compareReportMarks(base, enhanced).changes : []),
    [base, enhanced],
  );
  const baseArm = ['base', base, 'Base'] as const;
  const enhancedArm = ['enhanced', enhanced, 'Enhanced'] as const;
  const arms =
    reserved && primary === enhanced?.viewed ? [enhancedArm, baseArm] : [baseArm, enhancedArm];
  return (
    <div role="group" aria-label="Compare Base and Enhanced tooltip text" data-compare="">
      {arms.map(([side, render, label], index) => {
        if (!render)
          return reserved ? (
            <div className={styles.pairSlot} key={side}>
              {counterpartStatus && (
                <p className={styles.muted} role="status">
                  {counterpartStatus === 'loading'
                    ? `Loading ${label} text…`
                    : `${label} text is unavailable in this language.`}
                </p>
              )}
            </div>
          ) : null;
        const projected = notes
          .map((note, index) => ({
            note,
            n: note.number ?? index + 1,
            viewed: note.source?.viewed_hash ?? primary,
          }))
          // A mark authored on this side stays selectable if a paired projection overlaps it.
          .sort((a, b) => Number(b.viewed === render.viewed) - Number(a.viewed === render.viewed))
          .flatMap<VisibleReportMark>(({ note, n, viewed }) => {
            if (!note.mark) return [];
            const source =
              viewed === base?.viewed
                ? 'base'
                : viewed === enhanced?.viewed
                  ? 'enhanced'
                  : undefined;
            if (!source) return [];
            return projectReportMark(changes, source, note.mark, side).map((mark) => ({
              note: { ...note, mark },
              n,
              sourceLabel: note.sourceLabel,
            }));
          });
        const rendered = (
          <AnnotatedTooltip
            render={render}
            projected={projected}
            modified={{
              ranges: changes.flatMap((change) => (change[side] ? [change[side]] : [])),
              side,
            }}
            onMarked={onMarked}
            existing={existing.flatMap((anchor) => {
              const from = arms.find(
                ([, part]) =>
                  part &&
                  anchor.variant === part.item.variant &&
                  (anchor.viewed_hash === undefined ||
                    anchor.viewed_hash === part.viewed ||
                    (catalog &&
                      sameRendition(catalog, anchor.viewed_hash, anchor.variant, part.item))),
              );
              if (
                !from ||
                anchor.rev !== from[1]?.rev ||
                anchor.start === null ||
                anchor.end === null
              )
                return [];
              return projectReportMark(
                changes,
                from[0],
                { start: anchor.start, end: anchor.end },
                side,
              ).map((mark) => ({ ...anchor, ...mark, rev: render.rev }));
            })}
            onTap={onTap && ((line, offset) => onTap(render, line, offset))}
            onSelect={onSelect && ((mark, extend) => onSelect(render, mark, extend))}
            onLineKey={onLineKey && ((line, key) => onLineKey(render, line, key))}
          />
        );
        return reserved && index === 1 ? (
          <div className={styles.pairSlot} key={side}>
            <section aria-label={`${label} version`} className={extras.otherVersion}>
              <h2 className={extras.versionHead}>{label}</h2>
              <div
                className={extras.versionText}
                tabIndex={0}
                role="region"
                aria-label={`${label} text`}
              >
                {rendered}
              </div>
            </section>
          </div>
        ) : (
          <section aria-label={`${label} version`} key={side}>
            <h2 className={styles.hint}>{label}</h2>
            {rendered}
          </section>
        );
      })}
    </div>
  );
}
