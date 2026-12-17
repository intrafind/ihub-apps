// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useSyncExternalStore } from 'react';
import * as authContext from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { isEmbedMode } from '../../../utils/embedMode';
import { fetchMyActivity } from '../../../api';

/** How often the Activity page asks while it is open. */
export const PAGE_POLL_MS = 10_000;

/** How often the sidebar badge asks. */
export const BADGE_POLL_MS = 60_000;

/** The most rows one request reads; the counts are always of the whole list. */
const PAGE_LIMIT = 200;

/**
 * The auth state, or `{}` outside an AuthProvider. Falls back to `useAuth`
 * where only that is provided (module mocks in tests).
 */
function useViewerAuth() {
  if (typeof authContext.useOptionalAuth === 'function') return authContext.useOptionalAuth() || {};
  return authContext.useAuth?.() || {};
}

/**
 * Whether the Activity page and its sidebar entry are there for the viewer:
 * the feature `activity` is on, the viewer is signed in (an anonymous visitor
 * has no list), and the page is not embedded in another application.
 *
 * @returns {boolean}
 */
export function useActivityAvailable() {
  const featureFlags = useFeatureFlags();
  const { isAuthenticated } = useViewerAuth();
  return featureFlags.isEnabled('activity', false) && isAuthenticated === true && !isEmbedMode();
}

/**
 * What the `/activity` route renders: wait until the platform config and the
 * auth status landed, so a signed-in user is not shown a 404 first.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useActivityRouteState() {
  const { isLoading: platformLoading } = usePlatformConfig() || {};
  const { isLoading: authLoading } = useViewerAuth();
  const available = useActivityAvailable();
  if (platformLoading || authLoading) return 'loading';
  return available ? 'ready' : 'unavailable';
}

// ── one shared store for the page and the badge ──────────────────────────────

const EMPTY = Object.freeze({
  items: [],
  counts: null,
  loaded: false,
  error: null,
  ownerId: null
});

// `ownerId` is whose runs these are: the store outlives a sign-out in the same
// page, and the next account must never be shown the previous one's runs.
let state = EMPTY;
/** The request out now, and the generation it was asked in: `{ promise, generation }`. */
let inflight = null;
/**
 * Raised by a change the page made itself (a stop): an answer to a request
 * asked before it would undo that change, so it is not used, and the next
 * refresh asks anew instead of waiting for it.
 */
let generation = 0;
const listeners = new Set();
/** The poll interval each mounted consumer asks for; the shortest one wins. */
const intervals = new Map();
let timer = null;
let timerMs = null;

const emit = () => listeners.forEach(listener => listener());
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => state;

const tabHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * Start the store over for another viewer (or none), dropping what it held.
 *
 * @param {string|null} ownerId
 */
function switchOwner(ownerId) {
  if (state.ownerId === ownerId) return;
  state = { ...EMPTY, ownerId };
  inflight = null;
  emit();
}

/**
 * Load the list now (shared by every consumer). A failure clears the list and
 * the counts: the badge then shows no number, never a stale one.
 *
 * A request out since before the last change the page made (a stop) is not
 * shared: its answer is dropped, and a new request is asked.
 *
 * @returns {Promise<Object[]>} The rows
 */
export function refreshMyActivity() {
  if (inflight && inflight.generation === generation) return inflight.promise;
  const ownerId = state.ownerId;
  const asked = generation;
  const request = fetchMyActivity({ limit: PAGE_LIMIT })
    .then(data => {
      // A sign-out while this was in flight: the answer is not the new viewer's.
      if (state.ownerId !== ownerId) return [];
      // Asked before a stop: its rows would take the stop's mark back.
      if (asked !== generation) return state.items;
      const items = Array.isArray(data?.items) ? data.items : [];
      const counts = data?.counts || {
        needsYou: items.filter(item => item.section === 'needs_you').length,
        running: items.filter(item => item.section === 'running').length
      };
      state = { items, counts, loaded: true, error: null, ownerId };
      emit();
      return items;
    })
    .catch(error => {
      if (state.ownerId !== ownerId) return [];
      if (asked !== generation) return state.items;
      state = {
        items: [],
        counts: null,
        loaded: true,
        error: error || new Error('failed'),
        ownerId
      };
      emit();
      return [];
    })
    .finally(() => {
      if (inflight?.promise === request) inflight = null;
    });
  inflight = { promise: request, generation: asked };
  return request;
}

/**
 * Mark a row as being stopped until the next answer of the server says how it
 * stands. An answer to a request asked before this is not used: it would
 * offer Stop again.
 *
 * @param {string} runId
 */
export function markStopping(runId) {
  generation += 1;
  state = {
    ...state,
    items: state.items.map(item =>
      item.runId === runId ? { ...item, stopping: true, actions: [] } : item
    )
  };
  emit();
}

/**
 * Ask now, from a timer, an event or a click: the answer lands in the store,
 * and so does a failure (`refreshMyActivity` settles it).
 */
function askNow() {
  refreshMyActivity().catch(error =>
    console.warn('Activity could not be refreshed:', error?.message)
  );
}

function onVisible() {
  if (!tabHidden() && intervals.size > 0) askNow();
}

/** Run the poll at the shortest interval any consumer asks for, or not at all. */
function reschedule() {
  const next = intervals.size > 0 ? Math.min(...intervals.values()) : null;
  if (next === timerMs) return;
  if (timer) clearInterval(timer);
  timer = null;
  timerMs = next;
  if (next === null) {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
    return;
  }
  timer = setInterval(() => {
    // Paused while the tab is hidden; it asks again when the tab is shown.
    if (!tabHidden()) askNow();
  }, next);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisible);
    document.addEventListener('visibilitychange', onVisible);
  }
}

/**
 * The viewer's running and waiting runs, polled every `pollMs` while a
 * consumer is mounted and the tab is visible. The page asks every 10 s, the
 * sidebar badge every 60 s; both read the same list.
 *
 * @param {Object} [options]
 * @param {number} [options.pollMs=BADGE_POLL_MS]
 * @param {boolean} [options.enabled=true] - False: no request, an empty list
 * @returns {{items: Object[], counts: {needsYou: number, running: number}|null,
 *   loaded: boolean, error: Error|null, refresh: Function}}
 */
export function useMyActivity({ pollMs = BADGE_POLL_MS, enabled = true } = {}) {
  const consumerId = useId();
  const viewerId = useViewerAuth().user?.id ?? null;
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    switchOwner(enabled ? viewerId : null);
  }, [enabled, viewerId]);

  useEffect(() => {
    if (!enabled || !viewerId) return undefined;
    const first = intervals.size === 0 || !state.loaded;
    intervals.set(consumerId, pollMs);
    reschedule();
    // The page asks at once when it opens; the badge only when nothing has asked yet.
    if (first || pollMs < BADGE_POLL_MS) askNow();
    return () => {
      intervals.delete(consumerId);
      reschedule();
    };
  }, [enabled, viewerId, pollMs, consumerId]);

  const refresh = useCallback(() => askNow(), []);
  const mine = enabled && current.ownerId === viewerId && viewerId !== null;
  return {
    items: mine ? current.items : [],
    counts: mine ? current.counts : null,
    loaded: mine ? current.loaded : false,
    error: mine ? current.error : null,
    refresh
  };
}

/**
 * Ask now when something shows the list (the sidebar's badge, the page), so a
 * change another page saw first, such as a question a workflow run just asked,
 * shows without waiting for the next poll. Asks nothing while nothing shows it,
 * which is also the case while the feature is off.
 */
export function refreshShownActivity() {
  if (intervals.size > 0 && state.ownerId !== null) askNow();
}

/** For tests: forget everything the store holds and stop its poll. */
export function resetMyActivityStore() {
  intervals.clear();
  reschedule();
  state = EMPTY;
  inflight = null;
  emit();
}
