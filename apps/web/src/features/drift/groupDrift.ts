import { resolveAlias } from '@clarity/core';
import type { EditorData } from '../../stores/data';

/** A perk that no longer fits its group, or a group whose main entry does not. */
export interface GroupDrift {
  hash: number;
  text: string;
  /** Set when the main entry changed: every member that now opens on its own. */
  members?: number[];
}

type DriftData = Pick<EditorData, 'aliasGroupIssues' | 'items' | 'aliases'> & {
  bundle: Pick<EditorData['bundle'], 'aliasGroups' | 'pushed'>;
};

/** What maintainers are told about each grouped perk Bungie changed (none of it saves anything). */
export function groupDrift(data: DriftData): GroupDrift[] {
  return (data.aliasGroupIssues ?? []).flatMap(({ canonical, member, reason }) => {
    const group = data.bundle.aliasGroups?.groups[canonical];
    if (!group) return [];
    const hash = member ?? canonical;
    const item = data.items[hash];
    const perk = `${item?.name.trim() || group.basis.name} (${hash})`;
    const change = item ? 'no longer matches' : 'is no longer in the game data, so it left';
    // The bundle leaves out the marker of a perk that live shows as a pointer, so a member has
    // one only once its own text is published.
    const shown = !!data.bundle.pushed[canonical];
    const follows = (of: number) => shown && !data.bundle.pushed[of];
    if (reason === 'Generated alias takes precedence') {
      const to = resolveAlias(hash, data.aliases);
      // The game data joined it to its own main entry: nothing changed for it.
      if (to === canonical) return [];
      const target = `${data.items[to]?.name.trim() || 'Tooltip'} (${to})`;
      return [
        {
          hash,
          text:
            `${perk} now belongs to ${target} in the game data, so it left its group ${group.basis.name}.` +
            (follows(hash)
              ? " Nothing published changed. Apps still show the group's text for it."
              : ''),
        },
      ];
    }
    if (member !== undefined)
      return [
        {
          hash,
          text:
            `${perk} ${change} its group ${group.basis.name}${item ? ', so it left the group' : ''}.` +
            (follows(member)
              ? ` Nothing published changed. Apps still show the group's text for it${item ? ' until its own text is published' : ''}.`
              : ''),
        },
      ];
    // A member with exactly its sandbox perks behaves like it and stays.
    const members = group.members.filter(
      (other) => other !== canonical && resolveAlias(other, data.aliases) !== canonical,
    );
    return [
      {
        hash,
        members,
        text:
          `${perk}, the main entry of its group, ${item ? 'no longer matches the group' : 'is no longer in the game data'}, so ${members.length === group.members.length - 1 ? "the group's other perks now open on their own" : 'the perks below left it'}.` +
          (members.some(follows)
            ? ' Nothing published changed. Apps still show its published text for them, so a changed text for it is held until they leave the group and publish their own.'
            : ''),
      },
    ];
  });
}

/** The line for one entry: its own, or the one about its group's main entry. */
export function groupDriftOf(hash: number, data: DriftData): string | undefined {
  if (!data.aliasGroupIssues?.length) return undefined;
  const drift = groupDrift(data);
  return (
    drift.find((entry) => entry.hash === hash) ??
    drift.find((entry) => entry.members?.includes(hash))
  )?.text;
}
