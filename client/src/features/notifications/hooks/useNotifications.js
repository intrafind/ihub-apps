// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import * as authContext from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { isEmbedMode } from '../../../utils/embedMode';
import {
  fetchAnnouncements,
  fetchNotificationMutes,
  fetchNotificationSummary,
  fetchNotifications,
  hideAnnouncement,
  markAnnouncementRead,
  markNotificationUnread,
  markNotificationsRead,
  removeNotification,
  setNotificationMute
} from '../../../api';

/** How often the bell asks whether something changed. */
export const SUMMARY_POLL_MS = 60_000;

/** How many notifications one read of the list takes. */
export const LIST_LIMIT = 50;

function useViewerAuth() {
  if (typeof authContext.useOptionalAuth === 'function') return authContext.useOptionalAuth() || {};
  return authContext.useAuth?.() || {};
}

/**
 * Whether the notification center is there for the viewer: the feature
 * `notifications` is on, they are signed in, and iHub is not embedded.
 *
 * @returns {boolean}
 */
export function useNotificationsAvailable() {
  const featureFlags = useFeatureFlags();
  const { isAuthenticated } = useViewerAuth();
  return (
    featureFlags.isEnabled('notifications', false) && isAuthenticated === true && !isEmbedMode()
  );
}

/**
 * What `/activity/notifications` renders: wait for the config and auth status.
 *
 * @returns {'loading'|'unavailable'|'ready'}
 */
export function useNotificationsRouteState() {
  const { isLoading: platformLoading } = usePlatformConfig() || {};
  const { isLoading: authLoading } = useViewerAuth();
  const available = useNotificationsAvailable();
  if (platformLoading || authLoading) return 'loading';
  return available ? 'ready' : 'unavailable';
}

// ── one store for the bell, the panel, the page and the banner ───────────────

const EMPTY = Object.freeze({
  ownerId: null,
  unread: null,
  latestId: null,
  items: [],
  nextCursor: null,
  announcements: [],
  mutes: {},
  loaded: false,
  error: null
});

let state = EMPTY;
let language = 'en';
const listeners = new Set();
let consumers = 0;
let timer = null;
let listWanted = 0;

const emit = () => listeners.forEach(listener => listener());
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => state;
const set = patch => {
  state = { ...state, ...patch };
  emit();
};
const tabHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** Listeners told of notifications that arrived since the last look (the toasts). */
const arrivals = new Set();

/** Subscribe to new notifications as they arrive; returns the unsubscribe. */
export function onNotificationsArrived(listener) {
  arrivals.add(listener);
  return () => arrivals.delete(listener);
}

function switchOwner(ownerId) {
  if (state.ownerId === ownerId) return;
  state = { ...EMPTY, ownerId };
  emit();
}

const mutesOf = items =>
  Object.fromEntries(
    (Array.isArray(items) ? items : []).map(item => [
      `${item.sourceType}:${item.sourceId}`,
      item.mode
    ])
  );

/** Read the list and the announcements again. */
export async function refreshNotifications() {
  const ownerId = state.ownerId;
  if (!ownerId) return;
  try {
    const [page, shown, muted, summary] = await Promise.all([
      fetchNotifications({ limit: LIST_LIMIT }),
      fetchAnnouncements(language),
      fetchNotificationMutes().catch(() => null),
      fetchNotificationSummary().catch(() => null)
    ]);
    if (state.ownerId !== ownerId) return;
    const before = new Set(state.items.map(item => item.id));
    const items = Array.isArray(page?.items) ? page.items : [];
    const fresh = state.loaded ? items.filter(item => !item.read && !before.has(item.id)) : [];
    set({
      items,
      nextCursor: page?.nextCursor ?? null,
      announcements: Array.isArray(shown?.items) ? shown.items : [],
      mutes: muted ? mutesOf(muted.items) : state.mutes,
      loaded: true,
      error: null,
      // The server counts past the first page; the list is the fallback.
      unread:
        summary?.unread ??
        items.filter(item => !item.read).length +
          (shown?.items || []).filter(item => !item.read).length,
      latestId: summary ? (summary.latestId ?? null) : (items[0]?.id ?? null)
    });
    if (fresh.length > 0) arrivals.forEach(listener => listener(fresh));
  } catch (error) {
    if (state.ownerId !== ownerId) return;
    set({ loaded: true, error: error || new Error('failed') });
  }
}

/** Read the next page of the list (the notifications page's "Show more"). */
export async function loadMoreNotifications() {
  const { ownerId, nextCursor } = state;
  if (!ownerId || !nextCursor) return;
  const page = await fetchNotifications({ limit: LIST_LIMIT, cursor: nextCursor });
  if (state.ownerId !== ownerId) return;
  const known = new Set(state.items.map(item => item.id));
  const added = (Array.isArray(page?.items) ? page.items : []).filter(item => !known.has(item.id));
  set({ items: [...state.items, ...added], nextCursor: page?.nextCursor ?? null });
}

/** Ask whether something changed; read the list when it did, or while it is shown. */
async function poll() {
  const ownerId = state.ownerId;
  if (!ownerId || tabHidden()) return;
  try {
    const summary = await fetchNotificationSummary();
    if (state.ownerId !== ownerId) return;
    const changed = summary?.latestId !== state.latestId || summary?.unread !== state.unread;
    set({ unread: summary?.unread ?? 0 });
    if (changed || listWanted > 0 || !state.loaded) {
      // The first read only fills the list: nothing that was there before is new.
      await refreshNotifications();
    }
  } catch {
    // The badge keeps what it had; the next poll tries again.
  }
}

function onVisible() {
  if (!tabHidden() && consumers > 0) void poll();
}

function startPolling() {
  if (timer) return;
  timer = setInterval(poll, SUMMARY_POLL_MS);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
}

function stopPolling() {
  if (timer) clearInterval(timer);
  timer = null;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
}

/**
 * The viewer's notifications and announcements. Polls the summary every 60 s
 * while anything that shows them is mounted; `withList` keeps the list fresh
 * as well (the panel, the page).
 *
 * @param {Object} [options]
 * @param {boolean} [options.enabled=true]
 * @param {boolean} [options.withList=false]
 * @param {string} [options.language]
 */
export function useNotifications({ enabled = true, withList = false, language: lang } = {}) {
  const viewerId = useViewerAuth().user?.id ?? null;
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    if (lang) language = lang.slice(0, 2);
  }, [lang]);

  useEffect(() => {
    switchOwner(enabled ? viewerId : null);
  }, [enabled, viewerId]);

  useEffect(() => {
    if (!enabled || !viewerId) return undefined;
    consumers += 1;
    if (withList) listWanted += 1;
    startPolling();
    if (withList || !state.loaded) void refreshNotifications();
    return () => {
      consumers -= 1;
      if (withList) listWanted -= 1;
      if (consumers === 0) stopPolling();
    };
  }, [enabled, viewerId, withList]);

  const refresh = useCallback(() => refreshNotifications(), []);
  const mine = enabled && viewerId !== null && current.ownerId === viewerId;
  return mine ? { ...current, refresh } : { ...EMPTY, refresh };
}

// ── actions: the store changes at once, the server follows ───────────────────

const unreadIn = ({ items, announcements }) =>
  items.filter(item => !item.read).length + announcements.filter(item => !item.read).length;

/**
 * Change the list, and the unread count by as much as the shown list changed:
 * the count also holds notifications past the first page.
 *
 * @param {(item: Object) => Object} change
 * @param {Object} [before] - The state before an earlier change of the same action
 */
function patchItems(change, before = state) {
  const items = state.items.map(change);
  const delta = unreadIn({ items, announcements: state.announcements }) - unreadIn(before);
  set({ items, unread: Math.max(0, (state.unread ?? 0) + delta) });
}

/** Mark some notifications read. */
export async function markRead(ids) {
  const wanted = new Set(ids);
  patchItems(item => (wanted.has(item.id) ? { ...item, read: true } : item));
  await markNotificationsRead({ ids });
}

/** Mark every notification read, and every announcement shown. */
export async function markAllRead() {
  const at = new Date().toISOString();
  const unreadAnnouncements = state.announcements.filter(item => !item.read);
  set({
    announcements: state.announcements.map(item => ({ ...item, read: true })),
    items: state.items.map(item => ({ ...item, read: true })),
    unread: 0
  });
  await Promise.all([
    markNotificationsRead({ upTo: at }),
    ...unreadAnnouncements.map(item => markAnnouncementRead(item.id).catch(() => null))
  ]);
}

/** Mark one notification unread again. */
export async function markUnread(id) {
  patchItems(item => (item.id === id ? { ...item, read: false } : item));
  await markNotificationUnread(id);
}

/** Remove one notification from the list. */
export async function remove(id) {
  const before = state;
  set({ items: state.items.filter(item => item.id !== id) });
  patchItems(item => item, before);
  await removeNotification(id);
}

/** Choose which notifications of a task, chat or project the viewer gets. */
export async function mute(source, mode) {
  const key = `${source.type}:${source.id}`;
  const mutes = { ...state.mutes };
  if (mode === 'all') delete mutes[key];
  else mutes[key] = mode;
  set({ mutes });
  await setNotificationMute(source, mode);
}

function patchAnnouncement(id, change) {
  const before = state;
  set({
    announcements: state.announcements.map(item => (item.id === id ? change(item) : item))
  });
  patchItems(item => item, before);
}

/** Read an announcement. */
export async function readAnnouncement(id) {
  patchAnnouncement(id, item => ({ ...item, read: true }));
  await markAnnouncementRead(id);
}

/** Hide an announcement (a banner the viewer closed). */
export async function hideAnnouncementFor(id) {
  patchAnnouncement(id, item => ({ ...item, read: true, hidden: true }));
  await hideAnnouncement(id);
}

/** For tests: forget everything and stop polling. */
export function resetNotificationsStore() {
  stopPolling();
  consumers = 0;
  listWanted = 0;
  arrivals.clear();
  state = EMPTY;
  emit();
}
