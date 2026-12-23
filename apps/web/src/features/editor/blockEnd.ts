import { markupCommentContext, type ValidationIssue } from '@clarity/core';

const blockOpen = /^(?:enhanced|catalyst|exotic perk|(?:title|export) .+) \($/;

export const blockEndMessage =
  'The ) that ends an enhanced block must stand alone on its line. With anything after it, the block does not end: base versions show the enhanced text, or lose the text before the next block.';

/**
 * Text after the `)` of an enhanced block: the converter ends a block only at a `)` alone on its
 * line, so the block stays open: a base version shows its text, or loses what stands before the
 * next block. `fix` puts the text on a line of its own. A block that still ends before the next one
 * starts is read as written: no issue.
 */
export function blockEndIssues(text: string): ValidationIssue[] {
  if (!/^\)[^\n]/m.test(text)) return [];
  const { comments } = markupCommentContext(text);
  const issues: ValidationIssue[] = [];
  let open = false;
  let end: ValidationIssue | undefined;
  // The block ran into the next one (or the end of the text) without a `)` of its own.
  const unended = () => {
    if (end) issues.push(end);
    end = undefined;
  };
  let from = 0;
  for (const line of text.split('\n')) {
    const at = from;
    from += line.length + 1;
    if (blockOpen.test(line)) {
      unended();
      open =
        line === 'enhanced (' && !comments.some((comment) => at >= comment.from && at < comment.to);
    } else if (line === ')') {
      open = false;
      end = undefined;
    } else if (open && !end && line.startsWith(')')) {
      const after = line.slice(1).trim();
      end = {
        severity: 'warning',
        message: blockEndMessage,
        from: at + 1,
        to: at + line.length,
        fix: after && `\n${after}`,
      };
    }
  }
  unended();
  return issues;
}
