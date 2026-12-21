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

/** The most one page of the list holds (the server's cap). */
const MAX_LIST_PAGE = 100;

/** Announcements are read again at least this often, so one that ended or changed goes. */
export const ANNOUNCEMENTS_REFRESH_MS = 5 * 60_000;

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
  // One list was read: what comes after it is new. A failed first read is
  // `loaded` (the error shows) but sets no baseline.
  listed: false,
  error: null,
  // Counts the actions the server refused; the toasts tell the viewer.
  failures: 0
});

let state = EMPTY;
let language = 'en';
const listeners = new Set();
let consumers = 0;
let timer = null;
let listWanted = 0;
// Each read of the list takes a number; only the newest one's answer is used.
let readSeq = 0;
// Each local change takes one too: a read that began before it is stale.
let changeSeq = 0;
let announcementsAt = 0;
// Each summary poll takes a number; an older answer never overwrites a newer one.
let summarySeq = 0;
// The actions' requests, one after the other.
let sending = Promise.resolve();
let queued = 0;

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

/**
 * The first page as read now, with the older ones "Show more" loaded kept
 * below it, so a refresh never takes rows away from someone reading them.
 */
function keepLoaded(page, nextCursor) {
  if (state.items.length <= page.length || page.length === 0) return { items: page, nextCursor };
  const shown = new Set(page.map(item => item.id));
  const last = Date.parse(page[page.length - 1].createdAt);
  const older = state.items.filter(
    item => !shown.has(item.id) && !(Date.parse(item.createdAt) > last)
  );
  return { items: [...page, ...older], nextCursor: state.nextCursor };
}

/** Read the list and the announcements again. */
export async function refreshNotifications() {
  const ownerId = state.ownerId;
  if (!ownerId) return;
  readSeq += 1;
  const seq = readSeq;
  const changes = changeSeq;
  const stale = () => state.ownerId !== ownerId || seq !== readSeq || changes !== changeSeq;
  try {
    const [page, shown, muted, summary] = await Promise.all([
      fetchNotifications({
        limit: Math.min(MAX_LIST_PAGE, Math.max(LIST_LIMIT, state.items.length))
      }),
      fetchAnnouncements(language),
      fetchNotificationMutes().catch(() => null),
      fetchNotificationSummary(language).catch(() => null)
    ]);
    // A newer read, or a change made meanwhile, wins; the next poll reads again.
    if (stale()) return;
    announcementsAt = Date.now();
    const before = new Set(state.items.map(item => item.id));
    const read = keepLoaded(Array.isArray(page?.items) ? page.items : [], page?.nextCursor ?? null);
    const items = read.items;
    const fresh = state.listed ? items.filter(item => !item.read && !before.has(item.id)) : [];
    set({
      items,
      nextCursor: read.nextCursor,
      announcements: Array.isArray(shown?.items) ? shown.items : [],
      mutes: muted ? mutesOf(muted.items) : state.mutes,
      loaded: true,
      listed: true,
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
    if (stale()) return;
    set({ loaded: true, error: error || new Error('failed') });
  }
}

/** Read the next page of the list (the notifications page's "Show more"). */
export async function loadMoreNotifications() {
  const { ownerId, nextCursor } = state;
  if (!ownerId || !nextCursor) return;
  const head = state.items;
  const page = await fetchNotifications({ limit: LIST_LIMIT, cursor: nextCursor });
  // A refresh replaced the list meanwhile: this page may not follow it. The
  // cursor stays, so "Show more" asks again.
  if (state.ownerId !== ownerId || state.items !== head) return;
  const known = new Set(state.items.map(item => item.id));
  const added = (Array.isArray(page?.items) ? page.items : []).filter(item => !known.has(item.id));
  set({ items: [...state.items, ...added], nextCursor: page?.nextCursor ?? null });
}

/** Ask whether something changed; read the list when it did, or while it is shown. */
async function poll() {
  const ownerId = state.ownerId;
  if (!ownerId || tabHidden()) return;
  summarySeq += 1;
  const seq = summarySeq;
  const changes = changeSeq;
  try {
    const summary = await fetchNotificationSummary(language);
    // Another account, a newer poll, or a change made meanwhile: not this answer.
    if (state.ownerId !== ownerId || seq !== summarySeq || changes !== changeSeq) return;
    const changed = summary?.latestId !== state.latestId || summary?.unread !== state.unread;
    set({ unread: summary?.unread ?? 0 });
    // The summary does not say when an announcement ended or was changed.
    const announcementsOld = Date.now() - announcementsAt >= ANNOUNCEMENTS_REFRESH_MS;
    if (changed || listWanted > 0 || !state.listed || announcementsOld) {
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
    if (!lang) return;
    const next = lang.slice(0, 2);
    // The first consumer to see a new language reads the announcements in it;
    // the newer read makes one in the old language stale.
    if (next === language) return;
    language = next;
    // Also while the first read is under way: this read makes that one stale.
    if (state.ownerId) void refreshNotifications();
  }, [lang]);

  useEffect(() => {
    switchOwner(enabled ? viewerId : null);
  }, [enabled, viewerId]);

  useEffect(() => {
    if (!enabled || !viewerId) return undefined;
    consumers += 1;
    if (withList) listWanted += 1;
    startPolling();
    if (withList || !state.listed) void refreshNotifications();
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

/**
 * Apply a change at once and send it. When the server refuses it, the list is
 * read again so it shows what is stored, and the viewer is told (`failures`).
 *
 * @param {() => void} apply
 * @param {() => Promise<unknown>} send
 */
async function act(apply, send) {
  const ownerId = state.ownerId;
  changeSeq += 1;
  apply();
  // One request at a time, in the order of the actions: the last action on a
  // notification is the one the server keeps.
  // Sent at once when nothing is under way. An action that waited while the
  // account changed is not sent: it would go out as the new account.
  const run = async () => {
    if (state.ownerId !== ownerId) throw new Error('The account changed');
    return send();
  };
  const sent = queued === 0 ? run() : sending.then(run);
  queued += 1;
  sending = sent
    .catch(() => {})
    .finally(() => {
      queued -= 1;
    });
  try {
    await sent;
    // A read that began before the server took the change may not have it.
    changeSeq += 1;
  } catch (error) {
    // An action of an account that signed out meanwhile tells nobody.
    if (state.ownerId === ownerId) {
      set({ failures: state.failures + 1 });
      void refreshNotifications();
    }
    throw error;
  }
}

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
export function markRead(ids) {
  const wanted = new Set(ids);
  return act(
    () => patchItems(item => (wanted.has(item.id) ? { ...item, read: true } : item)),
    () => markNotificationsRead({ ids })
  );
}

/** Mark every notification read, and every announcement shown. */
export function markAllRead() {
  // A browser clock that runs slow must not leave the newest one unread: never
  // earlier than the newest notification shown (the server caps it at its own now).
  const newest = Math.max(0, ...state.items.map(item => Date.parse(item.createdAt) || 0));
  const at = new Date(Math.max(Date.now(), newest)).toISOString();
  const unreadAnnouncements = state.announcements.filter(item => !item.read);
  return act(
    () =>
      set({
        announcements: state.announcements.map(item => ({ ...item, read: true })),
        items: state.items.map(item => ({ ...item, read: true })),
        unread: 0
      }),
    // Every request settles before the next action is sent; then a failure counts.
    async () => {
      const results = await Promise.allSettled([
        markNotificationsRead({ upTo: at }),
        ...unreadAnnouncements.map(item => markAnnouncementRead(item.id))
      ]);
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  );
}

/** Mark one notification unread again. */
export function markUnread(id) {
  return act(
    () => patchItems(item => (item.id === id ? { ...item, read: false } : item)),
    () => markNotificationUnread(id)
  );
}

/** Remove one notification from the list. */
export function remove(id) {
  return act(
    () => {
      const before = state;
      set({ items: state.items.filter(item => item.id !== id) });
      patchItems(item => item, before);
    },
    () => removeNotification(id)
  );
}

/** Choose which notifications of a task, chat or project the viewer gets. */
export function mute(source, mode) {
  const key = `${source.type}:${source.id}`;
  const mutes = { ...state.mutes };
  if (mode === 'all') delete mutes[key];
  else mutes[key] = mode;
  return act(
    () => set({ mutes }),
    () => setNotificationMute(source, mode)
  );
}

function patchAnnouncement(id, change) {
  const before = state;
  set({
    announcements: state.announcements.map(item => (item.id === id ? change(item) : item))
  });
  patchItems(item => item, before);
}

/** Read an announcement. */
export function readAnnouncement(id) {
  return act(
    () => patchAnnouncement(id, item => ({ ...item, read: true })),
    () => markAnnouncementRead(id)
  );
}

/** Hide an announcement (a banner the viewer closed). */
export function hideAnnouncementFor(id) {
  const ownerId = state.ownerId;
  return act(
    () => patchAnnouncement(id, item => ({ ...item, read: true, hidden: true })),
    () => hideAnnouncement(id)
  ).catch(error => {
    // Not hidden: it shows again, also when reading the list again fails too,
    // so the banner can say so and be hidden once more. Only for the account
    // that hid it: another one signed in meanwhile keeps its own state.
    if (state.ownerId === ownerId) patchAnnouncement(id, item => ({ ...item, hidden: false }));
    throw error;
  });
}

/** For tests: forget everything and stop polling. */
export function resetNotificationsStore() {
  stopPolling();
  consumers = 0;
  listWanted = 0;
  arrivals.clear();
  readSeq = 0;
  changeSeq = 0;
  summarySeq = 0;
  sending = Promise.resolve();
  queued = 0;
  announcementsAt = 0;
  language = 'en';
  state = EMPTY;
  emit();
}
