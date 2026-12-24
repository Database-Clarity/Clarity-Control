import type { Lang } from '@clarity/core';
import type { ReactNode } from 'react';
import { ReadingCompare } from '../preview/ReadingCompare';
import { ReadingTooltip } from '../preview/ReadingTooltip';
import type { PreviewMode } from '../preview/previewMode';
import { NumberEnglishSource } from './NumberEnglishSource';
import { EnglishDiffContent } from '../translations/EnglishDiff';
import { useSteppingActivity } from '../navigation/steppingActivity';
import { useSettingsStore } from '../../stores/settings';
import { RightPane, RightPaneHeader, Segmented } from '../../ui/RightPane';
import { EnglishRaw } from './EnglishRaw';
import styles from './TooltipPage.module.scss';

/**
 * The English the translation follows, in the right pane: rendered text, or, when the English
 * has changed since the translation, what changed. "Shows" picks which; the last pick is kept on
 * this device and Settings gives the default until then.
 *
 * Markup shows the source document, including any embedded enhanced section. In the rendered
 * view, Compare is the default for items with enhanced text. Both picks are device preferences.
 */
export function TranslationSource({
  text,
  diff,
  hash,
  enhanced,
  terms,
  actions,
}: {
  text: string | undefined;
  hash?: number;
  diff?: { hash: number; sourceUpdatedAt: string; current: string };
  /** The English of the item's enhanced version (owner 2026-11-14: translators must see it). */
  enhanced?: { hash: number; text: string; sourceHash?: number };
  /**
   * Official game names over the current English (TR2): `enabled` for a language the account may
   * translate (its names file loads lazily), `canInsert` while the translation can be edited.
   */
  terms?: { lang: Lang; enabled: boolean; canInsert: boolean; steps: boolean };
  actions?: ReactNode;
}) {
  const remembered = useSettingsStore((state) => state.device.remembered.englishSource);
  const fallback = useSettingsStore((state) => state.settings.englishSource);
  const chosenVersion = useSettingsStore((state) => state.device.remembered.englishVersion);
  const raw = useSettingsStore((state) => state.device.remembered.englishRaw) ?? true;
  const remember = useSettingsStore((state) => state.remember);
  const stepping = useSteppingActivity((state) => !!terms?.steps && state.documentStepping);
  const showChanges = Boolean(diff) && (remembered ?? fallback) === 'changes';
  const version: PreviewMode = enhanced ? (chosenVersion ?? 'compare') : 'base';

  const rendered = !text ? null : version === 'compare' && enhanced && hash !== undefined ? (
    <ReadingCompare
      baseText={text}
      baseHash={hash}
      enhancedText={enhanced.text}
      enhancedHash={enhanced.hash}
      enhancedSourceHash={enhanced.sourceHash}
    />
  ) : version === 'enhanced' && enhanced ? (
    <ReadingTooltip text={enhanced.text} hash={enhanced.hash} sourceHash={enhanced.sourceHash} />
  ) : (
    <ReadingTooltip text={text} hash={hash} />
  );
  const content = (renderAfter?: (text: string, offset: number) => ReactNode) =>
    diff && showChanges ? (
      <EnglishDiffContent {...diff} renderAfter={renderAfter} />
    ) : raw && text ? (
      version === 'enhanced' && enhanced && enhanced.text !== text ? (
        <EnglishRaw text={enhanced.text} sourceHash={enhanced.sourceHash ?? enhanced.hash} />
      ) : (
        <EnglishRaw text={text} sourceHash={hash} />
      )
    ) : (
      (rendered ?? <p>This tooltip has no English text yet.</p>)
    );

  return (
    <RightPane
      label="English source"
      entryText
      header={
        <RightPaneHeader title="English">
          {diff && (
            <label className={styles.showsLabel}>
              <span>Shows:</span>
              <select
                aria-label="English shows"
                value={showChanges ? 'changes' : 'current'}
                onChange={(event) =>
                  remember({
                    englishSource: event.target.value === 'changes' ? 'changes' : 'current',
                  })
                }
              >
                <option value="changes">Changes since translation</option>
                <option value="current">Current English</option>
              </select>
            </label>
          )}
        </RightPaneHeader>
      }
    >
      {!showChanges && text && (
        // Its own row under the header: the header also holds the pane tabs, and a 384px pane
        // cannot fit both (visual review 2026-11-14).
        <div className={styles.englishBar} data-entry-controls>
          <Segmented<PreviewMode>
            label="English version"
            value={version}
            disabled={raw}
            options={[
              { value: 'base', label: 'Base' },
              { value: 'enhanced', label: 'Enhanced', disabled: !enhanced },
              { value: 'compare', label: 'Compare', disabled: !enhanced },
            ]}
            onChange={(next) => remember({ englishVersion: next })}
          />
          <button
            type="button"
            role="switch"
            aria-label="English markup"
            aria-checked={raw}
            className={styles.markupToggle}
            onClick={() => remember({ englishRaw: !raw })}
          >
            Markup
          </button>
        </div>
      )}
      {actions}
      {text && terms && hash !== undefined ? (
        <NumberEnglishSource
          lang={terms.lang}
          hash={hash}
          text={text}
          enabled={terms.enabled}
          canInsert={terms.canInsert}
          stepping={stepping}
          raw={raw && !showChanges}
          hasEnhanced={Boolean(enhanced)}
          version={version}
          changes={showChanges}
        >
          {content}
        </NumberEnglishSource>
      ) : (
        content()
      )}
    </RightPane>
  );
}
