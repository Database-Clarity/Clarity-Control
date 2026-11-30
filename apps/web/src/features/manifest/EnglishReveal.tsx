import { markupLanguage, type Lang } from '@clarity/core';
import type { ReactNode } from 'react';
import { Popover } from '../../ui/Popover';
import styles from './EnglishReveal.module.scss';

/**
 * A localised text's English original, in the shared anchored popup (hover, keyboard, click, and
 * tap). English text, or a translation equal to it, is plain text: a reveal that repeats what is
 * already on screen is noise.
 */
export function EnglishReveal({
  english,
  translated,
  lang,
  showTranslation = false,
  content,
  enhanced,
}: {
  english: string;
  translated: string | undefined;
  lang: Lang;
  /** Names may be ellipsised: the reveal also shows the full translated spelling. */
  showTranslation?: boolean;
  /** Optional marked presentation of the same displayed wording. */
  content?: ReactNode;
  /** The other source when a Manifest pair shares one inline trigger. */
  enhanced?: { english: string; translated: string };
}) {
  const localised =
    lang !== 'en' &&
    ((!!translated?.trim() && translated !== english) ||
      (enhanced && enhanced.translated !== enhanced.english));
  if (!localised) return <>{content ?? english}</>;
  const shown =
    enhanced && enhanced.translated !== translated
      ? `${translated} / ${enhanced.translated}`
      : translated;
  return (
    <Popover
      key={JSON.stringify([lang, english, enhanced?.english])}
      label="English original"
      trigger={<span lang={markupLanguage(lang)}>{content ?? translated}</span>}
      triggerLabel={`${shown} — show English original`}
      openOnHover
      className={showTranslation ? `${styles.trigger} ${styles.nameTrigger}` : styles.trigger}
      width={400}
    >
      {showTranslation && (
        <div className={`${styles.original} ${styles.translation}`} lang={markupLanguage(lang)}>
          {translated}
        </div>
      )}
      <div className={styles.original} lang="en">
        {enhanced ? `Base: ${english}` : english}
      </div>
      {enhanced && (
        <div className={styles.original} lang="en">
          Enhanced: {enhanced.english}
        </div>
      )}
    </Popover>
  );
}
