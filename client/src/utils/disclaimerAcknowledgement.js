// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether the viewer has accepted the current version of the disclaimer popup
 * (`ui.json → disclaimer`).
 *
 * A signed-in user's acceptance is kept on the server with their account
 * (`/api/disclaimer/acknowledgements/me`), so they are not asked again in
 * another browser, a private window or after their storage was cleared. An
 * anonymous visitor's acceptance is remembered by the browser only.
 *
 * The browser remembers the version it confirmed, so raising the version under
 * Admin → Disclaimer shows the popup to everybody again. Browsers that confirmed
 * before versions were remembered stored `true`; that counts as the version
 * configured when they next load the page, and a later change asks them again.
 */

export const DISCLAIMER_STORAGE_KEY = 'ihub-disclaimer-acknowledged';

/**
 * Set once a signed-in user's state was read from the server in this browser.
 * Before that, an acceptance this browser remembers is from before the server
 * kept it, and is handed to the server once instead of asking again. After
 * that, the browser's own memory no longer speaks for whoever signs in next.
 */
export const DISCLAIMER_SYNCED_KEY = 'ihub-disclaimer-synced';

/**
 * `<userId>:<version>` of an acceptance the server did not take (the request
 * failed). Sent again the next time that user loads a page here, so they are not
 * asked again in the browser where they accepted it.
 */
export const DISCLAIMER_PENDING_KEY = 'ihub-disclaimer-pending';

/** Fired when the popup opens; `ihub-disclaimer-closed` when it closes or is not needed. */
export const DISCLAIMER_OPENED_EVENT = 'ihub-disclaimer-opened';
export const DISCLAIMER_CLOSED_EVENT = 'ihub-disclaimer-closed';

/** What is stored when the disclaimer has no version. */
const UNVERSIONED = 'true';

export function versionOf(disclaimer) {
  return String(disclaimer?.version ?? '').trim() || UNVERSIONED;
}

/**
 * @param {Object} disclaimer - `ui.json → disclaimer`
 * @returns {boolean} `true` when nothing has to be shown. A browser that cannot
 *   store the answer is not asked at all, rather than on every page.
 */
export function isDisclaimerAcknowledged(disclaimer) {
  try {
    const stored = window.localStorage.getItem(DISCLAIMER_STORAGE_KEY);
    if (!stored) return false;
    const current = versionOf(disclaimer);
    if (stored === UNVERSIONED && current !== UNVERSIONED) {
      window.localStorage.setItem(DISCLAIMER_STORAGE_KEY, current);
      return true;
    }
    return stored === current;
  } catch {
    return true;
  }
}

/** Remember that this browser confirmed the current version. */
export function acknowledgeDisclaimer(disclaimer) {
  try {
    window.localStorage.setItem(DISCLAIMER_STORAGE_KEY, versionOf(disclaimer));
  } catch {
    /* storage can be blocked: the popup then closes for this visit only */
  }
}

function readLocal(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage can be blocked */
  }
}

function removeLocal(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* storage can be blocked */
  }
}

function pendingValue(userId, version) {
  return `${userId}:${version}`;
}

/** Remember an acceptance by `userId` that could not be sent to the server, to send it later. */
export function rememberPendingAcknowledgement(userId, disclaimer) {
  if (userId) writeLocal(DISCLAIMER_PENDING_KEY, pendingValue(userId, versionOf(disclaimer)));
}

/**
 * Decide, for a signed-in user, whether the disclaimer counts as accepted, by
 * the server's record, and keep the server and this browser in step.
 *
 * - The server has the current version: accepted; this browser remembers it too.
 * - This browser accepted before the server kept acceptances (first signed-in
 *   visit here since): handed to the server once, accepted.
 * - This user accepted here, but the server did not take it (a pending
 *   acceptance, see `rememberPendingAcknowledgement`): sent again, accepted.
 * - Otherwise: not accepted, whatever this browser remembers (another person may
 *   have accepted it here).
 * - The server cannot say (request failed, no storage, another version in its
 *   configuration than this page has): this browser decides, as before.
 *
 * @param {Object} disclaimer - `ui.json → disclaimer`
 * @param {Object} api
 * @param {() => Promise<Object>} api.fetchState - `GET /disclaimer/acknowledgements/me`
 * @param {(body: {version: string}) => Promise<*>} api.acknowledge - its `POST`
 * @param {string} [api.userId] - the signed-in user, to match a pending acceptance
 * @returns {Promise<boolean>} `true` when nothing has to be shown
 */
export async function resolveSignedInAcknowledgement(
  disclaimer,
  { fetchState, acknowledge, userId }
) {
  const local = isDisclaimerAcknowledged(disclaimer);
  const version = versionOf(disclaimer);
  // What this browser actually remembers; `local` is also true when storage is blocked.
  const remembered = readLocal(DISCLAIMER_STORAGE_KEY);
  const rememberedCurrent = remembered === version || remembered === UNVERSIONED;
  let state;
  try {
    state = await fetchState();
  } catch {
    return local;
  }
  if (!state?.enabled || !state.stored || state.version !== version) return local;
  const legacy = rememberedCurrent && readLocal(DISCLAIMER_SYNCED_KEY) !== '1';
  const pending =
    Boolean(userId) && readLocal(DISCLAIMER_PENDING_KEY) === pendingValue(userId, version);
  writeLocal(DISCLAIMER_SYNCED_KEY, '1');
  if (state.acknowledged) {
    if (pending) removeLocal(DISCLAIMER_PENDING_KEY);
    writeLocal(DISCLAIMER_STORAGE_KEY, version);
    return true;
  }
  if (legacy || pending) {
    try {
      await acknowledge({ version });
      if (pending) removeLocal(DISCLAIMER_PENDING_KEY);
    } catch {
      // Asked again on another device; not here, where it was accepted.
      if (userId) rememberPendingAcknowledgement(userId, disclaimer);
    }
    return true;
  }
  return false;
}

/** The next version after `version`: `"3"` → `"4"`, `"1.0"` → `"1.1"`, anything else → `"2"`. */
export function nextDisclaimerVersion(version) {
  const match = String(version ?? '')
    .trim()
    .match(/^(.*?)(\d+)$/);
  return match ? `${match[1]}${Number(match[2]) + 1}` : '2';
}
