import { isTerminal, type PublishOp } from '../../services/publisher/opStore';
import { languageLabel } from '../../languageLabels';
import { translationKey } from '../../services/translationPublish';
import {
  needsPublishReceipt,
  owedRows,
  publishTiming,
  regroupRefusals,
  remainder,
} from './publishDriver';

export type Tone = 'busy' | 'ok' | 'warn' | 'bad';
export interface OpView {
  opId: string;
  tone: Tone;
  /** Short status chip, fixed width in the UI. */
  chip: string;
  /** What the line says after the count. */
  detail: string;
  /** Tooltip count or confirmed progress. */
  lead: string;
  /** A queued part still has no result after the Retry threshold. */
  waiting: boolean;
  /** Finished: can be dismissed. */
  finished: boolean;
}

/** Formats a timestamp for display: the shared formatter with the user's date settings. */
export type When = (ms: number) => string;

function elapsed(start: number, end: number): string {
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const changeCount = (op: PublishOp) =>
  op.translations?.length ?? op.hashes.length + (op.globals?.length ?? 0);

const changeNoun = (op: PublishOp) =>
  op.translations ? 'translations' : op.globals ? 'changes' : 'tooltips';

/** "3 German translations", or "3 translations" of several languages. */
function translationNames(op: PublishOp): string {
  const n = changeCount(op);
  const langs = new Set(op.translations!.map(({ row }) => row.lang));
  const language = langs.size === 1 ? `${languageLabel([...langs][0]!)} ` : '';
  return `${n} ${language}translation${n === 1 ? '' : 's'}`;
}

/** "3 tooltips", with the globals by name ("G_refill and 3 tooltips"; four or more are counted). */
function changeNames(op: PublishOp): string {
  if (op.translations) return translationNames(op);
  const { hashes, globals = [] } = op;
  const tooltips = `${hashes.length} tooltip${hashes.length === 1 ? '' : 's'}`;
  return new Intl.ListFormat('en').format([
    ...(globals.length > 3 ? [`${globals.length} globals`] : globals.map(({ name }) => name)),
    ...(hashes.length || !globals.length ? [tooltips] : []),
  ]);
}

/**
 * Whether a part is still queued after the Worker's automatic retries (autoRetry.ts), and this
 * browser kicked none in the last few minutes: one run serves every part, and may be starting.
 */
const stalledNow = (parts: readonly PublishOp[], now: number) => {
  const pending = parts.filter((op) => op.status === 'pending');
  return (
    pending.some((op) => op.stalled) &&
    !pending.some(({ kickedAt }) => kickedAt && now - kickedAt < publishTiming.waitingMs)
  );
};

/** A request still queued after the Worker's automatic retries. */
const stalledDetail =
  'The publish job did not start after 3 automatic tries. Nothing went live yet; Retry starts it again.';

const notPublished = (refused: readonly { name: string; error: string }[]) =>
  `Not published: ${refused.map(({ name, error }) => `${name} (${error.replace(/[.]$/, '')})`).join('; ')}.`;

/**
 * The one place statuses become words. Wording keeps "nothing went live" explicit when true.
 * `combining`: every part has finished and the group is reading receipts or combining refusals, so
 * nothing is queued and Retry would do nothing.
 */
export function describeOp(
  op: PublishOp & { unsent?: number },
  note: string | undefined,
  now: number,
  when: When,
  combining = false,
  liveCount?: number,
): OpView {
  const count = changeCount(op);
  const startedAt = op.groupCreatedAt ?? op.createdAt;
  const tooltipCount = changeNames(op);
  const lead =
    liveCount !== undefined && !isTerminal(op.status)
      ? `${liveCount} of ${count} ${changeNoun(op)} live.`
      : op.status === 'done' || op.status === 'pending'
        ? tooltipCount
        : `${tooltipCount} · ${when(startedAt)}`;
  const base = { opId: op.opId, lead, waiting: false, finished: isTerminal(op.status) };
  if (op.whole) return describeWhole(op, base, note, now, when);
  // What a finished request left out waits in Review; the rest is live.
  if (op.refusedGlobals?.length && (op.status === 'done' || op.status === 'unchanged'))
    return { ...base, tone: 'warn', chip: 'Partly live', detail: notPublished(op.refusedGlobals) };
  if (op.refusedRows?.length && isTerminal(op.status)) {
    const detail = `${notPublished(op.refusedRows)}${
      op.unsent ? ` ${op.unsent} more not sent; publish them again.` : ''
    }`;
    return op.status === 'done' || op.status === 'unchanged'
      ? { ...base, tone: 'warn', chip: 'Partly live', detail }
      : { ...base, tone: 'bad', chip: 'Refused', detail };
  }
  switch (op.status) {
    case 'created':
      return {
        ...base,
        tone: 'busy',
        chip: 'Sending…',
        detail: note ?? 'Sending the publish request.',
      };
    case 'pending': {
      if (combining)
        return { ...base, tone: 'busy', chip: 'Checking…', detail: note ?? 'Checking results.' };
      if (stalledNow([op], now))
        return {
          ...base,
          waiting: true,
          tone: 'bad',
          chip: 'Failed',
          detail: note ?? stalledDetail,
        };
      const acceptedAt = op.acceptedAt ?? op.createdAt;
      const waiting = now - acceptedAt >= publishTiming.waitingMs;
      return waiting
        ? {
            ...base,
            waiting,
            tone: 'warn',
            chip: 'Waiting',
            detail: note ?? `Queued ${when(acceptedAt)}.`,
          }
        : {
            ...base,
            tone: 'busy',
            chip: 'Queued',
            detail: note ?? 'Waiting for confirmation.',
          };
    }
    case 'done':
      return {
        ...base,
        tone: 'ok',
        chip: 'Published',
        detail: `Confirmed live after ${elapsed(startedAt, op.updatedAt)}.`,
      };
    case 'unchanged':
      return {
        ...base,
        tone: 'ok',
        chip: 'Already live',
        detail: `Live already matched these ${changeNoun(op)}.`,
      };
    case 'stale':
      return {
        ...base,
        tone: 'warn',
        chip: 'Changed',
        detail:
          op.error ??
          'Saved text changed since review. Nothing from this request went live; review and publish again.',
      };
    case 'rejected':
      return {
        ...base,
        tone: 'bad',
        chip: 'Rejected',
        detail:
          op.error ??
          `The publisher refused this request. Nothing went live; check the ${op.translations ? 'translations' : 'tooltips'}.`,
      };
    case 'failed':
      return {
        ...base,
        tone: 'bad',
        chip: 'Failed',
        detail:
          op.error ?? 'The publish run failed. Check live status before publishing these again.',
      };
  }
}

/**
 * One request for the whole selection: the words of the fast-handoff plan. Once the Worker holds
 * it the tab can close; held rows wait in Review with their reasons.
 */
function describeWhole(
  op: PublishOp,
  base: Pick<OpView, 'opId' | 'lead' | 'waiting' | 'finished'>,
  note: string | undefined,
  now: number,
  when: When,
): OpView {
  const attention = (detail: string): OpView => ({
    ...base,
    tone: op.status === 'done' || op.status === 'unchanged' ? 'warn' : 'bad',
    chip: op.status === 'done' || op.status === 'unchanged' ? 'Partly live' : 'Attention',
    // The chip says it needs attention: the clamped line goes straight to what did not go live.
    detail,
  });
  const notLive = [
    ...(op.held ?? []).map(({ name, reason }) => ({ name, error: reason })),
    ...(op.refusedGlobals ?? []),
  ];
  if (notLive.length)
    return attention(
      `${notPublished(notLive)}${
        op.status === 'done' || op.status === 'unchanged' ? ' The rest is live.' : ''
      }`,
    );
  switch (op.status) {
    case 'created':
      return {
        ...base,
        tone: 'busy',
        chip: 'Sending…',
        detail: note ?? 'Sending publish request…',
      };
    case 'pending': {
      if (stalledNow([op], now))
        return {
          ...base,
          waiting: true,
          tone: 'bad',
          chip: 'Failed',
          detail: note ?? stalledDetail,
        };
      const acceptedAt = op.acceptedAt ?? op.createdAt;
      return now - acceptedAt >= publishTiming.waitingMs
        ? {
            ...base,
            waiting: true,
            tone: 'warn',
            chip: 'Waiting',
            detail: note ?? `Publish is still queued (since ${when(acceptedAt)}).`,
          }
        : {
            ...base,
            tone: 'busy',
            chip: 'Publishing',
            detail: note ?? 'Publishing, safe to close.',
          };
    }
    case 'done':
      return {
        ...base,
        tone: 'ok',
        chip: 'Published',
        detail: `Confirmed live after ${elapsed(op.createdAt, op.updatedAt)}.`,
      };
    case 'unchanged':
      return { ...base, tone: 'ok', chip: 'Already live', detail: 'Live already matched these.' };
    default:
      return attention(
        op.error ?? op.refusal ?? 'Nothing from this request went live; review and publish again.',
      );
  }
}

/** Entries the bundle reports in the Worker's publish queue that are not this account's own. */
export function foreignWaiting(
  queue: readonly { opId: string; createdAt?: string; invalid?: true }[] | undefined,
  ownIds: ReadonlySet<string>,
  now: number,
): { count: number; since: number; opId: string } | undefined {
  const waiting = (queue ?? [])
    .filter((entry): entry is { opId: string; createdAt: string } =>
      Boolean(entry.createdAt && !entry.invalid && !ownIds.has(entry.opId)),
    )
    .map((entry) => ({ opId: entry.opId, since: Date.parse(entry.createdAt) }))
    .filter((entry) => Number.isFinite(entry.since) && now - entry.since >= publishTiming.waitingMs)
    .sort((a, b) => a.since - b.since);
  return waiting.length
    ? { count: waiting.length, since: waiting[0]!.since, opId: waiting[0]!.opId }
    : undefined;
}

/** A translator's publish as one action: the parts it went out in stay invisible. */
function groupTranslations(
  members: PublishOp[],
  now: number,
): ReturnType<typeof groupPublishes>[number] {
  const first = members[0]!;
  const owed = members.some((op) => owedRows(op, members, now).length > 0);
  const unsent = owed ? 0 : members.reduce((n, op) => n + remainder(op, members).length, 0);
  const unfinished =
    members.find((op) => op.status === 'pending') ?? members.find((op) => !isTerminal(op.status));
  const checking = !unfinished && (owed || members.some(needsPublishReceipt));
  const refusedRows = members.flatMap((op) => op.refusedRows ?? []);
  const live = members.filter((op) => op.status === 'done' || op.status === 'unchanged');
  const failed = members.find(
    (op) => isTerminal(op.status) && !live.includes(op) && !op.refusedRows?.length,
  );
  const liveCount = live.reduce((total, op) => total + changeCount(op), 0);
  // Every row once: a resent row belongs to the request it was last sent with.
  const translations = [
    ...new Map(
      members
        .flatMap((op) => op.translations ?? [])
        .map((entry) => [translationKey(entry.row), entry]),
    ).values(),
  ];
  return {
    members,
    liveCount: members.length > 1 ? liveCount : undefined,
    checking,
    op: {
      ...first,
      groupCreatedAt: Math.min(...members.map((op) => op.groupCreatedAt ?? op.createdAt)),
      updatedAt: Math.max(...members.map((op) => op.updatedAt)),
      acceptedAt: unfinished ? (unfinished.acceptedAt ?? unfinished.createdAt) : first.acceptedAt,
      stalled: stalledNow(members, now) || undefined,
      kickedAt: undefined,
      translations,
      refusedRows: refusedRows.length && !failed ? refusedRows : undefined,
      ...(unsent ? { unsent } : {}),
      status: unfinished
        ? unfinished.status
        : checking
          ? 'pending'
          : failed
            ? failed.status
            : live.length
              ? live.every((op) => op.status === 'unchanged') && !refusedRows.length
                ? 'unchanged'
                : 'done'
              : 'rejected',
      error:
        failed && (live.length || refusedRows.length)
          ? `${liveCount} of ${translations.length} translations confirmed live. ${
              refusedRows.length ? `${notPublished(refusedRows)} ` : ''
            }${failed.error ?? 'Check the live text before publishing the rest again.'}`
          : failed?.error,
    },
  };
}

/**
 * Present one confirmed action; a queued part wins over one still sending, and both win over
 * partial success or failure. `checking`: combining with every part finished (nothing to kick).
 */
export function groupPublishes(
  ops: readonly PublishOp[],
  now = Date.now(),
): {
  op: PublishOp & { unsent?: number };
  members: PublishOp[];
  liveCount?: number;
  checking?: boolean;
}[] {
  const groups = new Map<string, PublishOp[]>();
  for (const op of ops) {
    const id = op.groupId ?? op.opId;
    const members = groups.get(id) ?? [];
    members.push(op);
    groups.set(id, members);
  }
  return [...groups.values()].map((members) => {
    if (members.some((op) => op.translations)) return groupTranslations(members, now);
    const first = members[0]!;
    const tooltips = members.reduce((total, op) => total + op.hashes.length, 0);
    const count = members.reduce((total, op) => total + changeCount(op), 0);
    const globals = members.flatMap((op) => op.globals ?? []);
    const refusedGlobals = members.flatMap((op) => op.refusedGlobals ?? []);
    const missing =
      first.groupHashCount === undefined
        ? members.length < (first.groupSize ?? members.length)
        : tooltips !== first.groupHashCount;
    const unfinished =
      members.find((op) => op.status === 'pending') ?? members.find((op) => !isTerminal(op.status));
    const combining =
      (unfinished?.round ?? 0) > 0 ||
      members.some(needsPublishReceipt) ||
      (members.some((op) => op.refusal !== undefined) && regroupRefusals(members).length > 0);
    if (members.length === 1 && !missing && !combining) return { op: first, members };
    const failures = members.filter(
      (op) => isTerminal(op.status) && op.status !== 'done' && op.status !== 'unchanged',
    );
    const failed = failures[0];
    const refused = failures.flatMap((op) =>
      op.refusal !== undefined && op.error ? [op.error] : [],
    );
    const successful = members
      .filter((op) => op.status === 'done' || op.status === 'unchanged')
      .reduce((count, op) => count + changeCount(op) - (op.refusedGlobals?.length ?? 0), 0);
    return {
      members,
      liveCount: first.groupId ? successful : undefined,
      checking: combining && !unfinished,
      op: {
        ...first,
        groupCreatedAt: Math.min(...members.map((op) => op.groupCreatedAt ?? op.createdAt)),
        updatedAt: Math.max(...members.map((op) => op.updatedAt)),
        // Waiting (and Retry) is timed from the queued part, e.g. a resent combination.
        acceptedAt: unfinished ? (unfinished.acceptedAt ?? unfinished.createdAt) : first.acceptedAt,
        // Any queued part the Worker stopped retrying shows the group as failed.
        stalled: stalledNow(members, now) || undefined,
        kickedAt: undefined,
        hashes: members.flatMap((op) => op.hashes),
        ...(globals.length ? { globals } : {}),
        ...(refusedGlobals.length ? { refusedGlobals } : {}),
        status: missing
          ? 'failed'
          : unfinished
            ? unfinished.status
            : combining
              ? 'pending'
              : failed
                ? 'failed'
                : members.every((op) => op.status === 'unchanged')
                  ? 'unchanged'
                  : 'done',
        error: missing
          ? 'Some local publish records are unavailable. Check live status before publishing again.'
          : failed
            ? `Publish incomplete: ${successful} of ${count} ${globals.length ? 'changes' : 'tooltips'} confirmed live.${
                // The first failed part's own reason (e.g. the Worker's error), so the grouped
                // row still says why; it describes that part only, never the whole group.
                // Each refusal names at most ten tooltips; list three parts, then count the rest.
                refused.length
                  ? ` ${refused.slice(0, 3).join(' ')}${
                      refused.length > 3 ? ` ${refused.length - 3} more parts were refused.` : ''
                    }`
                  : failed.error
                    ? ` First failed part (${failed.hashes.length} tooltips): ${failed.error}`
                    : ''
              }${refusedGlobals.length ? ` ${notPublished(refusedGlobals)}` : ''} Check live status before publishing again.`
            : undefined,
      },
    };
  });
}
