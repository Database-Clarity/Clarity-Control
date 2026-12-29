import { elementTagNames } from '@clarity/core';

/**
 * How long something lasts, as saved tooltips write it: "for 10 seconds", "for 7s", "for
 * ${10+#d} seconds", or "lasts up to <pve 9 /> <pvp [3] /> seconds", each also with what a Fragment
 * makes of it: "(15 with <void Echo of Persistence />)".
 */
const value = String.raw`(?:~?\d[\d.,|?+]*(?![\d.,|?+])|\?|<enhanced\/>|#\w+|\$\{[^{}\n]+(?:\{[^{}\n]+\}[^{}\n]*)?\}|\{\{[^{}\n]+\}\{[^{}\n]+\}\})`;
const amount = String.raw`(?:(?:${value}|<pv[ep] \[?${value}\]? \/>) ?){1,4}`;
const unit = String.raw`(?:seconds?|minutes?|s)\b`;
const element = `(?:${elementTagNames.join('|')})`;
/** By name: another spelling is an edit of words. */
const lengthener =
  '(?:Echo of Persistence|Ember of Solace|Thread of Continuity|Whisper of (?:Durance|Rime))';
const fragment = String.raw` \((?:<${element}\/>)?${amount}(?:${unit} )?with (?:<${element}(?:\/>| ))?${lengthener} ?(?:\/>)?\)`;
const phrase = new RegExp(
  String.raw`(?:,? for|,? lasting|(?<!\bthe) lasts?(?: for)?|^lasts(?: for)?)(?: up to| an additional| another| the next)? ${amount}${unit}(?:${fragment})?(\.(?=\s|$))?`,
  'gimu',
);

/**
 * Words before it in its part of the sentence that make it something else: a condition ("after
 * sprinting for 2 seconds") or a cooldown ("cannot trigger again for 5 seconds").
 */
const other =
  /\b(?:after|if|when|without|hold|still|stand|once|not|no|cannot|again|cooldown|immune|requires?|prevents?|below|above|disabled|ha(?:s|ve) been)\b|n['’]t\b|\b(?:until|being|combat|one time|crouched|airborne|inactive|\w+(?<!\b(?:handl|lightn|follow))ing)$/i;
/** "While aiming down sights for 2 seconds, you gain …": what the player has to do first. */
const doing = /^\s*(?:(?:\w+ly )?\w+ing|while|with|as long as)\b/i;
/**
 * What may follow it: "for 2 seconds grants" and "for 1 second to load a round" tell what has to
 * happen first. After "to" only the one who gets it may stand.
 */
const follows =
  /^(?:$|[.,;:)\n]| (?:and|or|to (?:the|you|all|enem\w+|all(?:y|ies)|target\w*|combat\w*)|in|on|upon|when|per|for each)\b| \()/;

/** The text without the time phrases that say how long something lasts; unclear ones stay. */
export const withoutDurations = (text: string) =>
  text.replace(phrase, (found, stop: string | undefined, at: number) => {
    const after = text.slice(at + found.length, at + found.length + 20);
    const before = text
      .slice(Math.max(0, at - 160), at)
      .split(/[.,;:](?:\s|$)|\n/)
      .at(-1)!;
    if (
      other.test(before) ||
      (after.startsWith(',') && doing.test(before)) ||
      !(stop || follows.test(after))
    )
      return found;
    // A sentence that says nothing else goes with its full stop.
    return before.trim() ? (stop ?? '') : '';
  });
