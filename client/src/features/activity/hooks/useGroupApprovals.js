// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useSyncExternalStore } from 'react';
import * as authContext from '../../../shared/contexts/AuthContext';
import { fetchPendingInteractions } from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';

/** How often the list is asked while the Notifications page or the panel shows it. */
export const APPROVALS_POLL_MS = 30_000;

/** How often the bell asks. */
export const APPROVALS_BADGE_POLL_MS = 60_000;

const EMPTY = Object.freeze({ ownerId: null, items: [], loaded: false });

// One store for the bell, the panel and the Notifications page, so an answer on the
// page also lowers the number on the bell. `ownerId` is whose questions these
// are: the next account never sees the previous one's.
let state = EMPTY;
/** Raised by an answer and by a change of the viewer: older requests are not used. */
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

function useViewerId() {
  const auth =
    typeof authContext.useOptionalAuth === 'function'
      ? authContext.useOptionalAuth()
      : authContext.useAuth?.();
  return auth?.user?.id ?? null;
}

function switchOwner(ownerId) {
  if (state.ownerId === ownerId) return;
  generation += 1;
  state = { ...EMPTY, ownerId };
  emit();
}

/** Ask now. What is listed stays when the request fails; the next one corrects it. */
async function load() {
  const asked = generation;
  try {
    const body = await fetchPendingInteractions({ role: 'approver' });
    if (asked !== generation) return;
    state = { ...state, items: Array.isArray(body?.items) ? body.items : [], loaded: true };
    emit();
  } catch {
    // The next read corrects it.
  }
}

function onVisible() {
  if (!tabHidden() && intervals.size > 0) void load();
}

function reschedule() {
  const next = intervals.size > 0 ? Math.min(...intervals.values()) : null;
  if (next === timerMs) return;
  if (timer) clearInterval(timer);
  timer = null;
  timerMs = next;
  document.removeEventListener('visibilitychange', onVisible);
  if (next === null) return;
  timer = setInterval(() => {
    if (!tabHidden()) void load();
  }, next);
  document.addEventListener('visibilitychange', onVisible);
}

/**
 * Take an answered question off the list at once, and ask the server again.
 * An answer to a request asked before does not bring it back.
 *
 * @param {string} id
 */
export function settleGroupApproval(id) {
  generation += 1;
  state = { ...state, items: state.items.filter(item => item.id !== id) };
  emit();
  void load();
}

/**
 * The questions workflow runs ask a group the viewer is in
 * (`GET /api/interactions/pending?role=approver`), also of runs the viewer
 * did not start and cannot open. Asked while a consumer is mounted and the tab
 * is visible.
 *
 * @param {Object} [options]
 * @param {number} [options.pollMs=APPROVALS_BADGE_POLL_MS]
 * @param {boolean} [options.enabled=true] - False: no request, an empty list
 * @returns {Object[]}
 */
export function useGroupApprovals({ pollMs = APPROVALS_BADGE_POLL_MS, enabled = true } = {}) {
  const consumerId = useId();
  const viewerId = useViewerId();
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    if (!enabled || !viewerId) return undefined;
    switchOwner(viewerId);
    const first = intervals.size === 0 || !state.loaded;
    intervals.set(consumerId, pollMs);
    reschedule();
    if (first || pollMs < APPROVALS_BADGE_POLL_MS) void load();
    return () => {
      intervals.delete(consumerId);
      reschedule();
    };
  }, [enabled, viewerId, pollMs, consumerId]);

  return enabled && viewerId !== null && current.ownerId === viewerId ? current.items : EMPTY.items;
}

/**
 * The name of the workflow that asks, in the reader's language.
 *
 * @param {Object} interaction
 * @param {string} [language]
 * @returns {string}
 */
export function askingWorkflow(interaction, language) {
  return (
    getLocalizedContent(interaction.workflow?.name, language) || interaction.workflow?.id || ''
  );
}

/** For tests: forget everything the store holds and stop its poll. */
export function resetGroupApprovalsStore() {
  intervals.clear();
  reschedule();
  generation += 1;
  state = EMPTY;
  emit();
}
