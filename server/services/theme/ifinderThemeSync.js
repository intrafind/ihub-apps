// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder theme sync (#4233, Phase 5 of #4212): iHub fetches a customer's
 * iFinder colours from iFinder and applies them like an imported theme file.
 *
 * What it does, in order:
 *
 * 1. Checks that the iFinder integration is set up (`ifinderConfig.js`).
 * 2. Signs in to iFinder the way every other iHub → iFinder call does
 *    (`iFinderTokenProvider.getAuthorizationHeader`): an iHub-signed JWT, or
 *    the shared OIDC provider's token exchange. iFinder's token address needs
 *    an authenticated user and iHub has no service account for iFinder, so the
 *    sync signs in as a person: the admin who clicks **Sync now** (or saves
 *    with the sync on), and the daily run as the last admin whose sync worked
 *    while the sync was on. That admin is kept, server-only, in
 *    `contents/data/ifinder-theme-sync.json` (never in `ui.json`, which every
 *    visitor can read), only after iFinder accepted the sign-in, and is
 *    removed when the sync is switched off (`forgetThemeSyncIdentity`). It is
 *    looked up again on every run, exactly like the owner of a scheduled task
 *    (`scheduler/tasks/ownerPrincipal.js`): a deleted or deactivated account,
 *    or one that is no longer an admin, stops the daily sync.
 * 3. `GET <base>/public-api/theme/api/v0/tokens` through `httpFetch()`, so the
 *    SSL whitelist (`ssl.ignoreInvalidCertificates` + `ssl.domainWhitelist`)
 *    and the proxy apply; with a timeout, `If-None-Match` from the last
 *    sync, no redirects, and a size cap on the answer.
 * 4. Validates and maps the tokens with the same rules as the file import
 *    (`validateIfinderTokens`, `guardContrast` over every look, as the save
 *    validation and `/api/theme.css` do) and stores them as
 *    `theme.imported = { source: 'ifinder-sync', importedAt, tokens }`, so
 *    `/api/theme.css` applies them with no further change.
 * 5. Stores how it went in `theme.sync` (`lastSyncedAt`, `lastAttemptAt`,
 *    `lastStatus`, `lastReason`). A failed or invalid sync changes only these:
 *    the colours of the last good sync stay. The daily run retries a failure
 *    after one hour, at most {@link MAX_HOURLY_RETRIES} times in a row for the
 *    same reason; then only at the daily slot, until a sync works or an admin
 *    syncs by hand. A daily-run failure that repeats the stored one leaves
 *    `ui.json` as it is: only the server-only state records the attempt.
 *
 * Telemetry: a `ui.theme.sync` span (a root span for the daily run) with the
 * `GET` CLIENT span of the HTTP instrumentation under it,
 * `ihub.outbound.request.duration` (`ihub.dependency.kind=ifinder`, with
 * `error.type`), and `ihub.ui.theme.syncs` / `ihub.ui.theme.sync.duration`
 * by outcome and trigger. No host, URL, user or token on any signal.
 *
 * @module services/theme/ifinderThemeSync
 */

import configCache from '../../configCache.js';
import configStore from '../config/ConfigStore.js';
import { httpFetch } from '../../utils/httpConfig.js';
import logger from '../../utils/logger.js';
import { getIFinderConfig, isIFinderConfigured } from '../integrations/ifinderConfig.js';
import iFinderTokenProvider from '../integrations/iFinderTokenProvider.js';
import { ownerSnapshot, resolveOwnerPrincipal } from '../scheduler/tasks/ownerPrincipal.js';
import { isAbortedRequest, networkErrorClass } from '../../telemetry/networkErrors.js';
import { recordThemeSync } from '../../telemetry/metrics.js';
import { withThemeSyncSpan } from '../../telemetry/traces.js';
import { isAdmin } from '../../utils/authorization.js';
import { guardContrast, validateIfinderTokens } from '../../../shared/theme/ifinderTokens.js';
import { IMPORT_SOURCE_SYNC } from '../../../shared/theme/ifinderThemeImport.js';
import {
  IFINDER_THEME_TOKENS_PATH,
  isSyncedTheme,
  readTokenResponse
} from '../../../shared/theme/ifinderThemeSync.js';

const COMPONENT = 'IfinderThemeSync';

/** `ui.json`, relative to `contents/`. */
export const UI_FILE = 'config/ui.json';

/** The server-only state of the sync (the admin it signs in as, the last ETag). */
export const SYNC_STATE_FILE = 'data/ifinder-theme-sync.json';

/** How long iHub waits for iFinder's answer, headers and body: 10 seconds. */
export const SYNC_TIMEOUT_MS = 10_000;

/**
 * The largest answer iHub reads: 64 KB. The answer holds at most 64 tokens of
 * at most 128 characters each (shared/theme/ifinderTokens.js), well under 16 KB.
 */
export const MAX_RESPONSE_BYTES = 64 * 1024;

/** The daily run: 24 hours after the last attempt. */
export const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** After a failed or invalid daily run, the next attempt comes after 1 hour. */
export const SYNC_RETRY_MS = 60 * 60 * 1000;

/**
 * How many times in a row the same failure is retried hourly. After that the
 * daily run waits for its daily slot, until a sync works or an admin syncs.
 */
export const MAX_HOURLY_RETRIES = 3;

/**
 * The server-only sync state as last read or written in this process, for
 * {@link nextSyncAt} (which the scheduler calls synchronously). Only the
 * scheduler-lock owner runs the daily sync, and it reads the file before each
 * tick, so another process's copy is never used to schedule.
 * @type {{ runAs?: Object, etag?: string, retry?: { key: string, count: number, at: string } }|null}
 */
let cachedState = null;

/**
 * A sync that did not get usable values from iFinder.
 * `status` is `failed` or `invalid`, `reason` one of `THEME_SYNC_REASONS`.
 */
export class ThemeSyncError extends Error {
  /**
   * @param {'failed'|'invalid'} status
   * @param {string} reason - One of `THEME_SYNC_REASONS` (shared/theme/ifinderThemeSync.js)
   */
  constructor(status, reason) {
    super(`iFinder theme sync ${status}: ${reason}`);
    this.name = 'ThemeSyncError';
    this.status = status;
    this.reason = reason;
  }
}

/** The reason of an HTTP status that is not a success. */
function reasonOfStatus(status) {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  return 'http_error';
}

/** The reason of a request that got no answer. */
function reasonOfNetworkError(error, signal) {
  if (isAbortedRequest(error) && signal?.aborted) return 'timeout';
  const { type } = networkErrorClass(error);
  if (type === 'timeout') return 'timeout';
  if (type === 'tls') return 'tls';
  return 'unreachable';
}

/**
 * Reads a body with a byte cap, under the request's deadline.
 * @returns {Promise<string>}
 * @throws {ThemeSyncError} `too_large` or `timeout`
 */
async function readCappedText(response, maxBytes, signal) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.body?.destroy?.();
    throw new ThemeSyncError('invalid', 'too_large');
  }
  const chunks = [];
  let received = 0;
  try {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > maxBytes) {
        response.body.destroy?.();
        throw new ThemeSyncError('invalid', 'too_large');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof ThemeSyncError) throw error;
    throw new ThemeSyncError('failed', reasonOfNetworkError(error, signal));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fetches iFinder's token values.
 *
 * @param {Object} request
 * @param {string} request.baseUrl - The iFinder base URL (`getIFinderConfig().baseUrl`)
 * @param {string} request.authorization - The `Authorization` header value; never logged
 * @param {string|null} [request.etag] - The `ETag` of the last sync, sent as `If-None-Match`
 * @param {number} [request.timeoutMs]
 * @param {number} [request.maxBytes]
 * @returns {Promise<{ notModified: true, etag: string|null }|{ notModified: false, tokens: Record<string, unknown>, etag: string|null }>}
 * @throws {ThemeSyncError} when iFinder cannot be asked, refuses, or answers with nothing usable
 * @example
 * const answer = await fetchIfinderThemeTokens({ baseUrl: 'https://ifinder.example', authorization: 'Bearer …' });
 * if (!answer.notModified) validateIfinderTokens(answer.tokens);
 */
export async function fetchIfinderThemeTokens({
  baseUrl,
  authorization,
  etag = null,
  timeoutMs = SYNC_TIMEOUT_MS,
  maxBytes = MAX_RESPONSE_BYTES
}) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}${IFINDER_THEME_TOKENS_PATH}`;
  const headers = { Accept: 'application/json', Authorization: authorization };
  if (etag) headers['If-None-Match'] = etag;
  const signal = AbortSignal.timeout(timeoutMs);

  let response;
  try {
    response = await httpFetch(url, {
      method: 'GET',
      headers,
      signal,
      // A redirect would carry the sign-in to wherever it points.
      redirect: 'manual',
      dependency: 'ifinder'
    });
  } catch (error) {
    throw new ThemeSyncError('failed', reasonOfNetworkError(error, signal));
  }

  if (response.status === 304) {
    response.body?.resume?.();
    return { notModified: true, etag: response.headers.get('etag') || etag };
  }
  if (response.status < 200 || response.status >= 300) {
    response.body?.resume?.();
    throw new ThemeSyncError('failed', reasonOfStatus(response.status));
  }

  const text = await readCappedText(response, maxBytes, signal);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ThemeSyncError('invalid', 'not_json');
  }
  const read = readTokenResponse(body);
  if (read.reason) throw new ThemeSyncError('invalid', read.reason);
  return { notModified: false, tokens: read.tokens, etag: response.headers.get('etag') || null };
}

/**
 * Reads the server-only sync state.
 * @returns {Promise<{ runAs?: Object, etag?: string }>}
 */
export async function readSyncState() {
  const state = await configStore.readJson(SYNC_STATE_FILE);
  cachedState = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
  return cachedState;
}

/**
 * Updates the server-only sync state.
 * @param {Object} changes - Fields to set; `undefined` removes a field
 */
async function updateSyncState(changes) {
  const { data } = await configStore.updateJson(SYNC_STATE_FILE, current => {
    const next = { ...(current && typeof current === 'object' ? current : {}) };
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    return next;
  });
  if (data && typeof data === 'object') cachedState = data;
}

/**
 * The identity the daily run signs in as, reduced to what signing in needs:
 * the id (lookup of the account and of a stored iFinder token), user name and
 * email (either can be the JWT subject, `jwtSubjectField`), the groups (an
 * external account's admin rights and permissions, which iHub cannot look up
 * without a sign-in), the sign-in mode and provider (which token exchange),
 * whether `users.json` held the account, and the name the box shows.
 *
 * @param {Object} user - `req.user` of the admin
 * @returns {Object}
 */
function identitySnapshot(user) {
  const { identityMode: _identityMode, ...snapshot } = ownerSnapshot(user, 'default');
  return snapshot;
}

/**
 * Removes the identity the daily run signs in as, and its retry state: called
 * when the sync is switched off. Writes nothing when none is stored.
 *
 * @returns {Promise<boolean>} whether an identity was removed
 */
export async function forgetThemeSyncIdentity() {
  const state = await readSyncState();
  if (!state.runAs && !state.retry) return false;
  await updateSyncState({ runAs: undefined, retry: undefined });
  return Boolean(state.runAs);
}

/**
 * The user the sync signs in to iFinder as.
 *
 * @param {Object|null} user - The admin who started the sync, or null for the daily run
 * @param {Object} state - The server-only state
 * @returns {Object} the principal
 * @throws {ThemeSyncError} `no_identity` when the daily run has nobody to sign in as
 */
function principalFor(user, state) {
  if (user && user.id && user.id !== 'anonymous') return user;
  if (!state.runAs) throw new ThemeSyncError('failed', 'no_identity');
  const resolved = resolveOwnerPrincipal({ owner: state.runAs });
  if (!resolved.ok) throw new ThemeSyncError('failed', 'no_identity');
  // Rights as of now: a local account's groups come from users.json, an
  // external account's from the snapshot of its last sync.
  if (!isAdmin(resolved.user)) throw new ThemeSyncError('failed', 'no_identity');
  return resolved.user;
}

/**
 * Writes the outcome into `ui.json`: the status fields of `theme.sync`, and
 * for `synced` the new `theme.imported`.
 *
 * @param {Object} outcome
 * @param {'synced'|'not_modified'|'failed'|'invalid'} outcome.status
 * @param {string} [outcome.reason]
 * @param {Record<string, string>} [outcome.tokens] - For `synced`
 * @param {string} outcome.at - ISO time of the attempt
 * @param {boolean} outcome.requireEnabled - The daily run writes only while the sync is on
 * @returns {Promise<{ written: boolean, theme: Object|null }>}
 */
async function writeOutcome({ status, reason, tokens, at, requireEnabled }) {
  const { data, written } = await configStore.updateJson(UI_FILE, current => {
    if (!current || typeof current !== 'object') return undefined;
    const theme = current.theme && typeof current.theme === 'object' ? current.theme : {};
    if (requireEnabled && theme.sync?.enabled !== true) return undefined;
    const sync = { ...(theme.sync || {}), enabled: theme.sync?.enabled === true };
    sync.lastAttemptAt = at;
    sync.lastStatus = status;
    if (reason) sync.lastReason = reason;
    else delete sync.lastReason;
    const nextTheme = { ...theme, sync };
    if (status === 'synced' || status === 'not_modified') sync.lastSyncedAt = at;
    if (status === 'synced') {
      nextTheme.imported = { source: IMPORT_SOURCE_SYNC, importedAt: at, tokens };
    }
    return { ...current, theme: nextTheme };
  });
  if (written) await configCache.refreshCacheEntry(UI_FILE);
  return { written, theme: data?.theme ?? null };
}

/**
 * @typedef {Object} ThemeSyncResult
 * @property {'synced'|'not_modified'|'failed'|'invalid'|'disabled'} outcome
 * @property {string} [reason] - For `failed` and `invalid`
 * @property {number} [accepted] - How many iHub tokens iHub took (`synced`)
 * @property {number} [rejected] - How many iFinder tokens iHub refused (`synced`)
 * @property {number} [fallbacks] - How many contrast pairs keep iHub's own value (`synced`)
 * @property {Object|null} theme - `theme.imported` and `theme.sync` as stored afterwards
 */

/**
 * One sync, without the span and the metrics.
 * @returns {Promise<ThemeSyncResult>}
 */
async function runSync({ trigger, user, now }) {
  const scheduled = trigger === 'schedule';
  const ui = configCache.getUI?.()?.data || {};
  if (scheduled && ui.theme?.sync?.enabled !== true) return { outcome: 'disabled', theme: null };

  const at = now().toISOString();
  const state = await readSyncState();

  const fail = async error => {
    const key = `${error.status}:${error.reason}`;
    // A manual sync starts the hourly retries afresh; the daily run counts
    // the same failure in a row.
    const count = !scheduled ? 1 : state.retry?.key === key ? state.retry.count + 1 : 1;
    await updateSyncState({ retry: { key, count, at } });
    const stored = ui.theme?.sync || {};
    if (
      scheduled &&
      count > 1 &&
      stored.lastStatus === error.status &&
      stored.lastReason === error.reason
    ) {
      // Nothing an admin sees changed: leave ui.json alone.
      return { outcome: error.status, reason: error.reason, theme: ui.theme ?? null };
    }
    const { written, theme } = await writeOutcome({
      status: error.status,
      reason: error.reason,
      at,
      requireEnabled: scheduled
    });
    if (scheduled && !written) return { outcome: 'disabled', theme };
    return { outcome: error.status, reason: error.reason, theme };
  };

  /**
   * After iFinder accepted the sign-in: forget the retries, and keep the admin
   * who synced as the daily run's identity while the sync is on.
   * @param {Object|null} theme - The stored theme
   * @param {Object} [changes] - Further state changes (the ETag)
   */
  const succeeded = async (theme, changes = {}) => {
    const next = { retry: undefined, ...changes };
    if (user && theme?.sync?.enabled === true) next.runAs = identitySnapshot(user);
    await updateSyncState(next);
  };

  const ifinder = getIFinderConfig();
  if (!isIFinderConfigured(ifinder)) return fail(new ThemeSyncError('failed', 'not_configured'));

  let principal;
  try {
    principal = principalFor(user, state);
  } catch (error) {
    return fail(error);
  }

  let authorization;
  try {
    authorization = await iFinderTokenProvider.getAuthorizationHeader(principal);
  } catch (error) {
    // The code only: the message of a token exchange can quote the provider.
    logger.warn('iFinder theme sync could not sign in to iFinder', {
      component: COMPONENT,
      trigger,
      code: typeof error?.code === 'string' ? error.code : undefined
    });
    return fail(new ThemeSyncError('failed', 'auth_unavailable'));
  }

  let answer;
  try {
    answer = await fetchIfinderThemeTokens({
      baseUrl: ifinder.baseUrl,
      authorization,
      etag: isSyncedTheme(ui.theme) ? state.etag || null : null
    });
  } catch (error) {
    if (!(error instanceof ThemeSyncError)) throw error;
    logger.warn('iFinder theme sync did not get usable values', {
      component: COMPONENT,
      trigger,
      status: error.status,
      reason: error.reason
    });
    return fail(error);
  }

  if (answer.notModified) {
    const { written, theme } = await writeOutcome({
      status: 'not_modified',
      at,
      requireEnabled: scheduled
    });
    if (scheduled && !written) return { outcome: 'disabled', theme };
    await succeeded(theme);
    return { outcome: 'not_modified', theme };
  }

  const { accepted, rejected } = validateIfinderTokens(answer.tokens);
  if (Object.keys(accepted).length === 0) {
    const tooMany = rejected.some(entry => entry.reason === 'too-many');
    return fail(new ThemeSyncError('invalid', tooMany ? 'too_many' : 'no_tokens'));
  }
  // Every look, as the save validation and /api/theme.css guard it: the
  // stored tokens, the counts and what renders agree whichever look is chosen.
  const guarded = guardContrast(accepted);
  if (Object.keys(guarded.tokens).length === 0) {
    return fail(new ThemeSyncError('invalid', 'no_tokens'));
  }
  const { written, theme } = await writeOutcome({
    status: 'synced',
    tokens: guarded.tokens,
    at,
    requireEnabled: scheduled
  });
  if (scheduled && !written) return { outcome: 'disabled', theme };
  await succeeded(theme, { etag: answer.etag || undefined });
  logger.info('iFinder theme synced', {
    component: COMPONENT,
    trigger,
    accepted: Object.keys(guarded.tokens).length,
    rejected: rejected.length,
    fallbacks: guarded.fallbacks.length
  });
  return {
    outcome: 'synced',
    accepted: Object.keys(guarded.tokens).length,
    rejected: rejected.length,
    fallbacks: guarded.fallbacks.length,
    theme
  };
}

/** The sync in flight in this process, so two triggers never run at once. */
let inFlight = null;

/**
 * Syncs the theme from iFinder now.
 *
 * A second call while a sync runs in this process gets that sync's result.
 *
 * @param {Object} [options]
 * @param {'manual'|'schedule'} [options.trigger='manual']
 * @param {Object|null} [options.user] - The admin who asked (`req.user`); the
 *   daily run passes none and signs in as the admin who last synced
 * @param {() => Date} [options.now]
 * @returns {Promise<ThemeSyncResult>}
 * @example
 * const result = await syncThemeFromIfinder({ trigger: 'manual', user: req.user });
 * if (result.outcome === 'failed') console.log(result.reason); // e.g. 'unauthorized'
 */
export function syncThemeFromIfinder({
  trigger = 'manual',
  user = null,
  now = () => new Date()
} = {}) {
  if (inFlight) return inFlight;
  inFlight = withThemeSyncSpan({ trigger }, async span => {
    const startedAt = performance.now();
    let result = { outcome: 'failed', theme: null };
    try {
      result = await runSync({ trigger, user, now });
      return result;
    } finally {
      span.setAttributes({ 'ihub.theme_sync.outcome': result.outcome });
      if (result.outcome === 'failed' || result.outcome === 'invalid') {
        span.setAttributes({ 'error.type': result.reason || 'unknown' });
      }
      recordThemeSync({
        outcome: result.outcome,
        trigger,
        seconds: (performance.now() - startedAt) / 1000
      });
    }
  }).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * When the daily run is due next, or null when it does not run: the sync is
 * off, or no iFinder integration is set up.
 *
 * 24 hours after the last attempt; after a failure 1 hour, until the same
 * failure came {@link MAX_HOURLY_RETRIES} times in a row: then 24 hours again.
 * The last attempt is the later of `theme.sync.lastAttemptAt` and the
 * server-only retry record (a repeated failure does not rewrite `ui.json`).
 *
 * @param {Object} [options]
 * @param {Object} [options.ui] - `ui.json`
 * @param {Object} [options.ifinder] - `getIFinderConfig()`
 * @param {Object|null} [options.state] - The server-only state (default: as last read)
 * @returns {number|null} epoch milliseconds; 0 when it has never run
 */
export function nextSyncAt({
  ui = configCache.getUI?.()?.data,
  ifinder = getIFinderConfig(),
  state = cachedState
} = {}) {
  const sync = ui?.theme?.sync;
  if (sync?.enabled !== true || !isIFinderConfigured(ifinder)) return null;
  const attempted = Date.parse(sync.lastAttemptAt || '');
  if (Number.isNaN(attempted)) return 0;
  const failed = sync.lastStatus === 'failed' || sync.lastStatus === 'invalid';
  if (!failed) return attempted + SYNC_INTERVAL_MS;
  const retry = state?.retry;
  const retried = Date.parse(retry?.at || '');
  const last = Number.isNaN(retried) ? attempted : Math.max(attempted, retried);
  const backedOff = (retry?.count ?? 0) >= MAX_HOURLY_RETRIES;
  return last + (backedOff ? SYNC_INTERVAL_MS : SYNC_RETRY_MS);
}

/**
 * The state the admin UI shows: whether the sync can be used, whether it is
 * on, how the last attempt went, and as whom the daily run signs in.
 *
 * @returns {Promise<{ available: boolean, enabled: boolean, lastSyncedAt: string|null,
 *   lastAttemptAt: string|null, lastStatus: string|null, lastReason: string|null,
 *   nextSyncAt: string|null, runAsName: string|null }>}
 */
export async function describeThemeSync() {
  const ui = configCache.getUI?.()?.data || {};
  const sync = ui.theme?.sync || {};
  const state = await readSyncState();
  const next = nextSyncAt({ ui, state });
  return {
    available: isIFinderConfigured(),
    enabled: sync.enabled === true,
    lastSyncedAt: sync.lastSyncedAt || null,
    lastAttemptAt: sync.lastAttemptAt || null,
    lastStatus: sync.lastStatus || null,
    lastReason: sync.lastReason || null,
    nextSyncAt: next === null ? null : new Date(next).toISOString(),
    runAsName: state.runAs?.name || null
  };
}

/** The id of the scheduler source. */
export const THEME_SYNC_SOURCE_ID = 'ifinder-theme-sync';

/**
 * The daily run, as a source of the process-wide scheduler
 * (`services/scheduler/SchedulerService.js`): only the scheduler-lock owner
 * ticks it, so one process in a cluster syncs. It does nothing while the sync
 * is off; there is no timer to register or remove when an admin switches it.
 */
export class IfinderThemeSyncSource {
  /**
   * @param {Object} [options]
   * @param {typeof syncThemeFromIfinder} [options.sync] - Injectable for tests
   * @param {typeof nextSyncAt} [options.nextAt] - Injectable for tests
   * @param {() => Promise<unknown>} [options.refresh] - Reads the server-only
   *   state before a tick, so {@link nextSyncAt} sees this process's retries
   */
  constructor({ sync = syncThemeFromIfinder, nextAt = nextSyncAt, refresh = readSyncState } = {}) {
    this.id = THEME_SYNC_SOURCE_ID;
    this.sync = sync;
    this.nextAt = nextAt;
    this.refresh = refresh;
    this.running = null;
  }

  /** Nothing to index: the due time is read from `ui.json` on every tick. */
  async rebuild() {}

  /**
   * Starts the sync when it is due. Does not wait for it, so a slow iFinder
   * does not hold up the other sources of the tick.
   * @param {{ now: number }} ctx
   */
  async runDue({ now }) {
    if (this.running) return;
    try {
      await this.refresh();
    } catch (error) {
      logger.warn('iFinder theme sync could not read its state', {
        component: COMPONENT,
        error: error.message
      });
      return;
    }
    const due = this.nextAt();
    if (due === null || due > now) return;
    this.running = Promise.resolve()
      .then(() => this.sync({ trigger: 'schedule' }))
      .catch(error =>
        logger.error('iFinder theme sync failed', { component: COMPONENT, error: error.message })
      )
      .finally(() => {
        this.running = null;
      });
  }

  /** What is scheduled, for the admin view. */
  describe() {
    const due = this.nextAt();
    return due === null
      ? []
      : [{ id: THEME_SYNC_SOURCE_ID, nextRunAt: new Date(due || Date.now()).toISOString() }];
  }
}
