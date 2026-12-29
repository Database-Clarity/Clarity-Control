import { Fragment, memo } from 'react';
import type { EditorData } from '../../../stores/data';
import { diffGlobals } from '../../history/DiffView';
import { changedBits, changedTags, type ChangedBit } from './changedBits';
import { isDraftUpdate, textBefore, type EditorDraft } from './model';
import styles from './Drafts.module.scss';

const noDrafts = {};
const known = new WeakMap<EditorDraft, { data: EditorData; bits: ChangedBit[] }>();
export function bitsOf(draft: EditorDraft, data: EditorData): ChangedBit[] {
  let found = known.get(draft);
  if (found?.data !== data) {
    const globals = diffGlobals(data, noDrafts, 'en', draft.hash);
    found = { data, bits: changedBits(textBefore(draft), draft.english, globals) };
    known.set(draft, found);
  }
  return found.bits;
}

/** "Kill energy 15% → 16.5%": each changed place with the words around it, then changed tags. */
export const Changed = memo(function Changed({
  draft,
  data,
}: {
  draft: EditorDraft;
  data: EditorData;
}) {
  const bits = bitsOf(draft, data);
  const { added, removed: gone } = changedTags(textBefore(draft), draft.english);
  // A Prismatic copy's tags went with their words, which the bits show. A symbol without a word
  // of its own ("(Void)") shows nowhere else.
  const removed = isDraftUpdate(draft) ? gone : gone.filter((name) => name.startsWith('('));
  const tags = added.length + removed.length > 0;
  if (!bits.length && !tags)
    return (
      <span className={styles.quiet}>
        {textBefore(draft) === draft.english ? 'Nothing changes.' : 'Only the markup changes.'}
      </span>
    );
  return (
    <>
      {bits.map(({ lead, before, after, tail, joined, enhanced }, index) => (
        <Fragment key={index}>
          {index > 0 && (joined ? ' ' : <span className={styles.quiet}> · </span>)}
          {enhanced && !bits[index - 1]?.enhanced && (
            <span className={styles.quiet}>Enhanced: </span>
          )}
          {lead && `${lead} `}
          {before && <del>{before}</del>}
          {before && after && <span aria-hidden="true"> → </span>}
          {after && <ins>{after}</ins>}
          {tail && ` ${tail}`}
        </Fragment>
      ))}
      {tags && (
        <>
          <span className={styles.quiet}>{bits.length > 0 && ' · '}Element tags: </span>
          {removed.length > 0 && <del>{removed.join(', ')}</del>}
          {removed.length > 0 && added.length > 0 && <span aria-hidden="true"> → </span>}
          {added.length > 0 && <ins>{added.join(', ')}</ins>}
        </>
      )}
    </>
  );
});
