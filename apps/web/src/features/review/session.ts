import { create } from 'zustand';
import {
  baseEnhancedPublishMessage,
  inactivePublishableHash,
  setBonusHoldMessage,
  type FallbackReview,
} from '@clarity/core';
import { pushSelected } from '../../services/history';
import { errorMessage } from '../../services/http';
import { translationKey } from '../../services/translationPublish';
import { sameUser, useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { canPushLive } from '../auth/permissions';
import type { PendingTooltip } from './model';
import { useReviewQueue } from './queueStore';

interface Acknowledgment {
  digest: string;
  previous: string | undefined;
  fallback?: FallbackReview['tooltips'][string];
  fallbackBeforeAt?: number;
}
interface ReviewSession {
  acknowledgments: Record<string, Acknowledgment>;
  /** Published globals, by id: the definition digest that went live. */
  globals: Record<string, string>;
  globalFallbackBeforeAt: Record<string, number | null>;
  /** Translations this session published, by row: the saved text's digest that went live. */
  translations: Record<string, string>;
  pushing: boolean;
  notice: string | undefined;
  error: string | undefined;
}

// Tab-memory only. Unlike the route, this survives Layout's loading/error gates.
export const useReviewSession = create<ReviewSession>(() => ({
  acknowledgments: {},
  globals: {},
  globalFallbackBeforeAt: {},
  translations: {},
  pushing: false,
  notice: undefined,
  error: undefined,
}));
let identityVersion = 0;
useAuthStore.subscribe((state, previous) => {
  if (state.user === previous.user || sameUser(state.user, previous.user)) return;
  identityVersion++;
  useReviewSession.setState({ notice: undefined, error: undefined });
});

/** Globals this session published that the loaded bundle still lists with that definition. */
export function acknowledgedGlobals(data: EditorData): ReadonlySet<string> {
  const { globals, globalFallbackBeforeAt } = useReviewSession.getState();
  const fallbacks = data.bundle.translationFallbacks;
  const waiting = Object.entries(globals).filter(([id, digest]) =>
    data.bundle.globalsPending?.some((entry) => entry.id === id && entry.digest === digest) ||
      (!!fallbacks && Object.hasOwn(globalFallbackBeforeAt, id) &&
        globalFallbackBeforeAt[id] === (fallbacks.globals[id] ?? null)),
  );
  // A bundle that caught up, or a newer definition, retires it: the same text can be pending again.
  if (waiting.length !== Object.keys(globals).length)
    useReviewSession.setState({
      globals: Object.fromEntries(waiting),
      globalFallbackBeforeAt: Object.fromEntries(
        waiting.flatMap(([id]) =>
          Object.hasOwn(globalFallbackBeforeAt, id) ? [[id, globalFallbackBeforeAt[id]]] : [],
        ),
      ),
    });
  return new Set(waiting.map(([id]) => id));
}

/**
 * Rows this session published that the loaded bundle still lists with that saved text. Read while
 * rendering, so it never updates the store: `retireTranslations` does.
 */
export function acknowledgedTranslations(data: EditorData): ReadonlySet<string> {
  const { translations } = useReviewSession.getState();
  const acknowledged = Object.entries(translations);
  // Only a complete bundle can say that one has caught up.
  if (!acknowledged.length || !data.bundle.translationPublish)
    return new Set(Object.keys(translations));
  const rows = new Map(
    Object.values(data.bundle.translationPublish?.lanes ?? {})
      .flat()
      .map((row) => [translationKey(row!), row!]),
  );
  const waiting = acknowledged.filter(([key, expected]) => {
    const row = rows.get(key);
    return row?.status === 'ready' && row.expected === expected;
  });
  return new Set(waiting.map(([key]) => key));
}

/** Forgets the rows a complete bundle has caught up with, or lists with another text. */
export function retireTranslations(data: EditorData) {
  const { translations } = useReviewSession.getState();
  const waiting = acknowledgedTranslations(data);
  const kept = Object.entries(translations).filter(([key]) => waiting.has(key));
  if (kept.length !== Object.keys(translations).length)
    useReviewSession.setState({ translations: Object.fromEntries(kept) });
}

export function acknowledgedMarkers(data: EditorData): Readonly<Record<string, string>> {
  const { acknowledgments } = useReviewSession.getState();
  const overlays = Object.entries(acknowledgments);
  if (!overlays.length) return data.bundle.pushed;
  const markers = { ...data.bundle.pushed };
  const retained: Record<string, Acknowledgment> = {};
  for (const [hash, acknowledgment] of overlays) {
    // Equal = caught up. Different from the pre-push marker = superseding server state.
    // Deleted tooltips also retire the overlay. Never overlay a later authoritative marker.
    const sameMarker = markers[hash] === acknowledgment.previous;
    const fallbackCaughtUp = acknowledgment.fallback !== undefined &&
      markers[hash] === acknowledgment.digest &&
      data.bundle.translationFallbacks?.tooltips[hash]?.evaluatedAt !== acknowledgment.fallbackBeforeAt;
    if (data.bundle.tooltips[hash] && sameMarker && !fallbackCaughtUp) {
      retained[hash] = acknowledgment;
      markers[hash] = acknowledgment.digest;
    }
  }
  if (Object.keys(retained).length !== overlays.length)
    useReviewSession.setState({ acknowledgments: retained });
  return markers;
}

export async function publishReviewed(
  entries: PendingTooltip[],
  data: EditorData,
  isMounted: () => boolean,
): Promise<boolean> {
  const user = useAuthStore.getState().user;
  const version = identityVersion;
  const current = () => version === identityVersion;
  if (!canPushLive(user) || !entries.length || useReviewSession.getState().pushing) return false;
  if (entries.some(({ part }) => part?.pending)) {
    useReviewSession.setState({ error: 'Globals cannot be published from this build.' });
    return false;
  }
  useReviewSession.setState({ pushing: true, notice: undefined, error: undefined });
  try {
    const expected = Object.fromEntries(
      await Promise.all(
        entries.map(
          async ({ tooltip }) =>
            [
              tooltip.hash,
              await inactivePublishableHash(tooltip, data.aliases, data.bundle.inactiveMoves),
            ] as const,
        ),
      ),
    );
    // Hashing is asynchronous: never submit after leaving the page, changing account/role,
    // or replacing the reviewed saved snapshot. The server also verifies these exact digests.
    if (!isMounted() || !current() || useDataStore.getState().data !== data) return false;
    const result = await pushSelected(
      entries.map(({ tooltip }) => tooltip.hash),
      expected,
    );
    useReviewQueue.getState().removePublished(
      entries.filter(({ tooltip }) => result.pushed[tooltip.hash] === expected[tooltip.hash]),
    );
    useReviewSession.setState((state) => ({
      acknowledgments: {
        ...state.acknowledgments,
        ...Object.fromEntries(
          Object.entries(result.pushed).map(([hash, digest]) => [
            hash,
            { digest, previous: data.bundle.pushed[hash] },
          ]),
        ),
      },
      ...(current()
        ? {
            notice: `Pushed ${entries.length} tooltip(s) to ${result.branch}.`,
          }
        : {}),
    }));
    // Deliberately no bundle reload here: bundle.json is rebuilt by CI and cached by the CDN, so it
    // usually predates this tab's saves. Reloading would resurrect pre-save text and re-list the
    // just-pushed tooltips. The acknowledgment overlay above already marks them as pushed.
    return true;
  } catch (reason) {
    if (current()) {
      const message = errorMessage(reason);
      // Pre-write refusals: the converter cannot express it yet, or it waits for cut-over.
      const refusals = [baseEnhancedPublishMessage, setBonusHoldMessage];
      let refusal = refusals.find((text) => text === message);
      // The legacy API client wraps errors as text. Recognize only the Worker's exact
      // pre-write refusal; partial-write details and every other error stay visible.
      const prefix = 'API HTTP 422: ';
      if (message.startsWith(prefix)) {
        try {
          const value: unknown = JSON.parse(message.slice(prefix.length));
          refusal = refusals.find(
            (text) =>
              value !== null &&
              typeof value === 'object' &&
              Object.keys(value).length === 1 &&
              'error' in value &&
              value.error === text,
          );
        } catch {
          /* Keep the original error and its write-status warning. */
        }
      }
      useReviewSession.setState({
        error: refusal
          ? `Not pushed: ${refusal}.`
          : `${message.replace(/[.!?]*$/, '.')} A failed push may have written live data; check the error details before retrying.`,
      });
    }
    return false;
  } finally {
    useReviewSession.setState({ pushing: false });
  }
}
