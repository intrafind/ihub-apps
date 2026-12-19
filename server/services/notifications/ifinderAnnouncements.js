// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Announcements from iFinder: an iFinder admin publishes news once
 * (a broadcast notification of type `ADMIN_ANNOUNCEMENT`, iFinder 6.9) and it
 * shows in iHub too, beside iHub's own announcements.
 *
 * iHub reads them as the person, from iFinder's public API
 * (`GET /public-api/notifications/api/v0/my-notifications`), with the person's
 * iFinder token (`iFinderTokenProvider`) through `throttledFetch` →
 * `httpFetch` (SSL whitelist, proxy, outbound metrics). It keeps only
 * broadcast admin announcements; iFinder's targeted notifications stay in
 * iFinder. Read and hide go to iFinder (`_read`, `_dismiss`), so one read
 * state serves both products: iHub stores nothing of them.
 *
 * An answer is kept per person for {@link CACHE_MS}. When iFinder does not
 * answer, or the person has no iFinder token, the list goes on without
 * iFinder's announcements and `ihub.notifications.source.errors` counts it.
 *
 * Off when iFinder is not configured, or when `platform.notifications.
 * ifinderAnnouncements` is `false`.
 *
 * @module services/notifications/ifinderAnnouncements
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { throttledFetch } from '../../requestThrottler.js';
import { recordNotificationSourceError } from '../../telemetry/metrics.js';
import iFinderTokenProvider from '../integrations/iFinderTokenProvider.js';
import { mayUseIFinder } from '../integrations/ifinderGrant.js';
import { OAuthRefreshError } from '../integrations/oauthRefreshError.js';
import {
  getIFinderConfig,
  interactiveTimeoutMs,
  isIFinderConfigured
} from '../integrations/ifinderConfig.js';

const COMPONENT = 'IFinderAnnouncements';

/** The path of iFinder's notifications of the caller. */
export const MY_NOTIFICATIONS_PATH = '/public-api/notifications/api/v0/my-notifications';

/** The prefix of an iFinder announcement's id in iHub. */
export const IFINDER_ID_PREFIX = 'ifinder:';

/** How long an answer of iFinder is kept per person. */
export const CACHE_MS = 5 * 60 * 1000;

/** How long a failed answer from iFinder is kept before iFinder is asked again. */
export const FAILURE_CACHE_MS = 45 * 1000;

/** The most people whose answer is kept at once; the oldest go first. */
const MAX_CACHED = 2000;

/** The throttle bucket of these calls (dependency `ifinder`). */
const THROTTLE_ID = 'iFinderNotifications';

/** The longest text taken from iFinder, in characters. */
const MAX_TEXT = 2000;

const ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The person's `Authorization` header for iFinder. */
const defaultAuthorize = user => iFinderTokenProvider.getAuthorizationHeader(user);

/** userId → `{ at, language, items }` */
const cache = new Map();

/**
 * person id → the generation of their kept answer: a read, a hide or a refusal
 * starts a new one, and a read under way checks it before it keeps its answer.
 * Generations come from one counter and are never used twice; a person whose
 * entry was evicted gets the highest evicted one, so an eviction can never
 * make an old generation current again.
 */
const generations = new Map();
/** person id → the generation in which iFinder last refused them. */
const refusals = new Map();
let lastGeneration = 0;
let generationFloor = 0;
let refusalFloor = 0;

const generationOf = key => generations.get(key) ?? generationFloor;
/** Whether iFinder refused the person since this generation. */
const refusedSince = (key, generation) => (refusals.get(key) ?? refusalFloor) > generation;

/** Whether iHub shows iFinder's announcements. */
export function ifinderAnnouncementsEnabled(
  platform = configCache.getPlatform() || {},
  cfg = getIFinderConfig()
) {
  return isIFinderConfigured(cfg) && platform?.notifications?.ifinderAnnouncements !== false;
}

/** The base URL without trailing slashes. */
function baseOf(cfg) {
  let value = String(cfg.baseUrl || '');
  while (value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

function plain(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

/**
 * An iFinder notification as an iHub announcement, or null when it is not a
 * broadcast admin announcement.
 *
 * @param {Object} item - a `UserNotification` of iFinder
 * @param {string} language - the language iFinder translated it into
 * @returns {Object|null}
 */
export function announcementOfIFinder(item, language) {
  if (!item || item.scope !== 'BROADCAST' || item.type !== 'ADMIN_ANNOUNCEMENT') return null;
  if (typeof item.id !== 'string' || !ID.test(item.id)) return null;
  const body = plain(item.body);
  const title = plain(item.title);
  if (!body && !title) return null;
  return {
    id: `${IFINDER_ID_PREFIX}${item.id}`,
    source: 'ifinder',
    // iFinder has no level yet; a `data.level` of `maintenance` is honoured
    // once iFinder publishes one (proposed to its Core team).
    level: item.data?.level === 'maintenance' ? 'maintenance' : 'info',
    title: title ? { [language]: title } : null,
    text: { [language]: body || title },
    link: null,
    startsAt: item.active_from || item.created_at || null,
    endsAt: item.expires_at || null,
    read: item.read === true || item.dismissed === true,
    hidden: item.dismissed === true
  };
}

function reasonOf(error) {
  if (error?.name === 'AbortError' || error?.type === 'request-timeout') return 'timeout';
  // The person has no iFinder token to exchange or refresh.
  if (error instanceof OAuthRefreshError) return 'no_token';
  return 'network';
}

/**
 * The person's iFinder announcements, from the cache when it is fresh.
 * Never throws: on any failure the answer is an empty list.
 *
 * @param {Object} user - the signed-in person (`req.user`)
 * @param {Object} [options]
 * @param {string} [options.language='en']
 * @param {boolean} [options.fresh] - ask iFinder even when the cache is fresh
 * @param {Function} [options.fetch] - `(id, url, init) => Promise<Response>` (tests)
 * @param {Function} [options.authorize] - `(user) => Promise<string>`, the header (tests)
 * @param {() => number} [options.now]
 * @returns {Promise<Object[]>}
 */
export async function ifinderAnnouncementsFor(user, options = {}) {
  const {
    language = 'en',
    fresh = false,
    fetch = throttledFetch,
    authorize = defaultAuthorize,
    now = Date.now,
    mayUse = mayUseIFinder
  } = options;
  if (!user?.id || user.id === 'anonymous' || !ifinderAnnouncementsEnabled()) return [];
  // The same grant as the iFinder browser: without it iHub asks iFinder for nothing.
  if (!mayUse(user)) return [];
  const key = String(user.id);
  const cached = cache.get(key);
  const current = item => !item.endsAt || Date.parse(item.endsAt) > now();
  if (!fresh && cached && cached.language === language && now() - cached.at < cached.ttl) {
    // A kept failure holds back new asks, but its items only as long as the
    // answer they came from is fresh.
    if (cached.goodAt !== undefined && now() - cached.goodAt >= CACHE_MS) return [];
    return cached.items.filter(current);
  }
  // When iFinder fails, the kept answer stands in while it is fresh, without
  // the announcements that ended meanwhile. The failure is kept for a short
  // while too, so the badge polls of every tab do not each wait on an iFinder
  // that is down; a missing token for longer.
  const fallback = (reason = 'failed') => {
    // When the kept items were last read from iFinder: a failure keeps their time.
    // Only an answer in the same language stands in.
    const usable = cached && cached.language === language;
    const goodAt = usable ? (cached.goodAt ?? cached.at) : 0;
    const items = usable && now() - goodAt < CACHE_MS ? cached.items.filter(current) : [];
    if (refusedSince(key, generation)) return [];
    if (generationOf(key) === generation) {
      remember(key, {
        at: now(),
        goodAt,
        language,
        items,
        ttl: reason === 'no_token' ? CACHE_MS : FAILURE_CACHE_MS
      });
    }
    return items;
  };
  // A read or hide since this request began makes its answer stale: not kept.
  const generation = generationOf(key);
  const cfg = getIFinderConfig();
  const url = `${baseOf(cfg)}${MY_NOTIFICATIONS_PATH}?${new URLSearchParams({
    include_read: 'true',
    include_dismissed: 'true',
    page_size: '50'
  })}`;
  let items = [];
  try {
    const authorization = await authorize(user);
    const response = await fetch(THROTTLE_ID, url, {
      method: 'GET',
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        'Accept-Language': language
      },
      timeout: interactiveTimeoutMs(cfg)
    });
    if (!response.ok) {
      const unauthorized = response.status === 401 || response.status === 403;
      recordNotificationSourceError('ifinder', unauthorized ? 'unauthorized' : 'status');
      logger.warn('iFinder did not return its announcements', {
        component: COMPONENT,
        status: response.status
      });
      // iFinder no longer lets this person read them: nothing kept is shown.
      // A read under way that began before keeps nothing either.
      if (unauthorized) {
        forget(key, { refused: true });
        return [];
      }
      return fallback();
    }
    let body;
    try {
      body = await response.json();
    } catch {
      recordNotificationSourceError('ifinder', 'invalid_body');
      return fallback();
    }
    const list = Array.isArray(body?.notifications) ? body.notifications : [];
    items = list
      .map(item => announcementOfIFinder(item, language))
      .filter(item => item && current(item));
  } catch (error) {
    recordNotificationSourceError('ifinder', reasonOf(error));
    logger.warn('iFinder announcements could not be read', {
      component: COMPONENT,
      reason: reasonOf(error)
    });
    return fallback(reasonOf(error));
  }
  // Refused meanwhile: what was read before is not shown either.
  if (refusedSince(key, generation)) return [];
  if (generationOf(key) !== generation) return items;
  remember(key, { at: now(), language, items, ttl: CACHE_MS });
  return items;
}

/** Keep an answer, the newest last, within the cache's size. */
function remember(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
}

/**
 * Read or hide one of iFinder's announcements for the person, in iFinder.
 *
 * @param {Object} user
 * @param {string} id - the iHub id (`ifinder:<iFinder id>`)
 * @param {'read'|'hidden'} mark
 * @param {Object} [options]
 * @param {Function} [options.fetch]
 * @returns {Promise<'done'|'not_found'|'failed'>}
 */
export async function markIFinderAnnouncement(
  user,
  id,
  mark,
  { fetch = throttledFetch, authorize = defaultAuthorize, mayUse = mayUseIFinder } = {}
) {
  const iFinderId = String(id).slice(IFINDER_ID_PREFIX.length);
  if (!ifinderAnnouncementsEnabled() || !ID.test(iFinderId)) return 'not_found';
  if (!mayUse(user)) return 'not_found';
  const cfg = getIFinderConfig();
  const action = mark === 'hidden' ? '_dismiss' : '_read';
  const url = `${baseOf(cfg)}${MY_NOTIFICATIONS_PATH}/${encodeURIComponent(iFinderId)}/${action}`;
  try {
    const authorization = await authorize(user);
    forget(String(user.id));
    const response = await fetch(THROTTLE_ID, url, {
      method: 'POST',
      headers: { Authorization: authorization, Accept: 'application/json' },
      timeout: interactiveTimeoutMs(cfg)
    });
    // The next read asks iFinder again, so both products agree at once, and
    // a read that began before this mark does not keep its older answer.
    forget(String(user.id));
    if (response.status === 404) return 'not_found';
    if (!response.ok) {
      recordNotificationSourceError(
        'ifinder',
        response.status === 401 || response.status === 403 ? 'unauthorized' : 'status'
      );
      return 'failed';
    }
    return 'done';
  } catch (error) {
    recordNotificationSourceError('ifinder', reasonOf(error));
    return 'failed';
  }
}

/** Drop a person's kept answer and make every read under way not keep its own. */
function forget(key, { refused = false } = {}) {
  cache.delete(key);
  lastGeneration += 1;
  generationFloor = bump(generations, key, lastGeneration, generationFloor);
  if (refused) refusalFloor = bump(refusals, key, lastGeneration, refusalFloor);
}

/** Set a person's generation, newest last; returns the floor raised by what was evicted. */
function bump(map, key, value, floor) {
  map.delete(key);
  map.set(key, value);
  let raised = floor;
  while (map.size > MAX_CACHED) {
    const [oldest, evicted] = map.entries().next().value;
    map.delete(oldest);
    raised = Math.max(raised, evicted);
  }
  return raised;
}

/** Forget every kept answer (tests). */
export function clearIFinderAnnouncementCache() {
  cache.clear();
  generations.clear();
  refusals.clear();
  lastGeneration = 0;
  generationFloor = 0;
  refusalFloor = 0;
}
