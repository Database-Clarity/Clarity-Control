import { Fragment, memo } from 'react';
import type { EditorData } from '../../../stores/data';
import { diffGlobals } from '../../history/DiffView';
import { changedBits, type ChangedBit } from './changedBits';
import type { EditorDraftUpdate } from './model';
import styles from './Drafts.module.scss';

const noDrafts = {};
const known = new WeakMap<EditorDraftUpdate, { data: EditorData; bits: ChangedBit[] }>();
function bitsOf(draft: EditorDraftUpdate, data: EditorData): ChangedBit[] {
  let found = known.get(draft);
  if (found?.data !== data) {
    const globals = diffGlobals(data, noDrafts, 'en', draft.hash);
    found = { data, bits: changedBits(draft.basedOn, draft.english, globals) };
    known.set(draft, found);
  }
  return found.bits;
}

/** More than a row can show anyway. */
const shownBits = 8;

/** "Kill energy 15% → 16.5%": each changed place with the words around it. */
export const Changed = memo(function Changed({
  draft,
  data,
}: {
  draft: EditorDraftUpdate;
  data: EditorData;
}) {
  const bits = bitsOf(draft, data);
  if (!bits.length) return <span className={styles.quiet}>Only the markup changes.</span>;
  return (
    <>
      {bits.slice(0, shownBits).map(({ lead, before, after, tail, enhanced }, index) => (
        <Fragment key={index}>
          {index > 0 && <span className={styles.quiet}> · </span>}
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
    </>
  );
});
