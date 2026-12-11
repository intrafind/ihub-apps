// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The enhanced-contrast preference: where it is stored and how it reaches the document.
 *
 * Values: `auto` (follow the system's `prefers-contrast: more`), `more` or `standard`. The
 * effective value is written as `<html data-contrast="more">` (the attribute is removed for
 * standard contrast). Only the IntraFind look has an enhanced variant
 * (`client/src/styles/looks/intrafind.css`); Classic keeps its own `prefers-contrast` rules.
 *
 * Outside embed mode the choice lives in `localStorage` (`ih-contrast`). In embed mode it lives in
 * the tab's `sessionStorage`, like the dark-mode preference (themePreference.js), so an embedding
 * host never changes what a direct visit shows. The inline script in `client/index.html` applies
 * the stored preference before the first paint; `tests/unit/client/theme-prepaint-sync.test.jsx`
 * keeps the two in step. `useContrastPreference()` is the React face of this module.
 *
 * @module utils/contrastPreference
 */

import { getSessionValue, isEmbedMode, setSessionValue } from './embedMode';

export const CONTRAST_STORAGE_KEY = 'ih-contrast';

export const VALID_CONTRAST_PREFERENCES = new Set(['auto', 'more', 'standard']);

const CONTRAST_QUERY = '(prefers-contrast: more)';

/**
 * The saved preference: the tab's own in embed mode, the browser's otherwise.
 * @returns {'auto'|'more'|'standard'} `auto` when there is none
 */
export function getStoredContrastPreference() {
  try {
    const stored = isEmbedMode()
      ? getSessionValue(CONTRAST_STORAGE_KEY)
      : localStorage.getItem(CONTRAST_STORAGE_KEY);
    if (stored && VALID_CONTRAST_PREFERENCES.has(stored)) return stored;
  } catch {
    // localStorage may be unavailable
  }
  return 'auto';
}

/**
 * Save the preference where {@link getStoredContrastPreference} reads it.
 * @param {'auto'|'more'|'standard'} preference
 */
export function storeContrastPreference(preference) {
  if (isEmbedMode()) {
    setSessionValue(CONTRAST_STORAGE_KEY, preference);
    return;
  }
  try {
    localStorage.setItem(CONTRAST_STORAGE_KEY, preference);
  } catch {
    // localStorage may be unavailable
  }
}

/**
 * Whether the system asks for more contrast.
 * @returns {boolean}
 */
export function getSystemPrefersMoreContrast() {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.(CONTRAST_QUERY).matches ?? false;
}

/**
 * Whether enhanced contrast is in effect for a preference.
 * @param {'auto'|'more'|'standard'} preference
 * @returns {boolean}
 */
export function resolveIsMoreContrast(preference) {
  if (preference === 'more') return true;
  if (preference === 'standard') return false;
  return getSystemPrefersMoreContrast();
}

/**
 * Write the effective contrast to `<html>`.
 * @param {boolean} more
 */
export function applyContrastToDocument(more) {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;
  if (more) html.setAttribute('data-contrast', 'more');
  else html.removeAttribute('data-contrast');
}

/*
 * The shared contrast store, the same pattern as the theme store in themePreference.js: every
 * `useContrastPreference()` caller reads one snapshot, and one `prefers-contrast` listener
 * follows the system while the preference is `auto`.
 */

/** @typedef {{ preference: 'auto'|'more'|'standard', isMore: boolean }} ContrastSnapshot */

const listeners = new Set();
/** @type {ContrastSnapshot|null} */
let snapshot = null;
let systemQuery = null;

function updateSnapshot(preference, isMore) {
  if (snapshot && snapshot.preference === preference && snapshot.isMore === isMore) return false;
  snapshot = { preference, isMore };
  return true;
}

function notify() {
  listeners.forEach(listener => listener());
}

function handleSystemChange(event) {
  if (!snapshot || snapshot.preference !== 'auto') return;
  const more = Boolean(event.matches);
  applyContrastToDocument(more);
  if (updateSnapshot('auto', more)) notify();
}

function watchSystem() {
  if (systemQuery || typeof window === 'undefined') return;
  const query = window.matchMedia?.(CONTRAST_QUERY);
  if (!query) return;
  if (query.addEventListener) query.addEventListener('change', handleSystemChange);
  else if (query.addListener) query.addListener(handleSystemChange);
  else return;
  systemQuery = query;
}

function unwatchSystem() {
  if (!systemQuery) return;
  if (systemQuery.removeEventListener)
    systemQuery.removeEventListener('change', handleSystemChange);
  else if (systemQuery.removeListener) systemQuery.removeListener(handleSystemChange);
  systemQuery = null;
}

/**
 * The current preference and whether enhanced contrast is in effect. The same object is
 * returned until something changes, as `useSyncExternalStore` requires.
 * @returns {ContrastSnapshot}
 */
export function getContrastSnapshot() {
  if (snapshot === null || listeners.size === 0) {
    const preference = getStoredContrastPreference();
    updateSnapshot(preference, resolveIsMoreContrast(preference));
  }
  return snapshot;
}

/**
 * Be told whenever the contrast changes.
 * @param {() => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function subscribeContrast(listener) {
  if (listeners.size === 0) getContrastSnapshot();
  listeners.add(listener);
  watchSystem();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unwatchSystem();
  };
}

/**
 * Save a preference, apply it to the document and tell every subscriber.
 * @param {'auto'|'more'|'standard'} preference
 * @returns {boolean} False (and nothing changes) when the value is not valid.
 */
export function setContrastPreference(preference) {
  if (!VALID_CONTRAST_PREFERENCES.has(preference)) {
    console.warn(`Invalid contrast preference: ${preference}`);
    return false;
  }
  storeContrastPreference(preference);
  const more = resolveIsMoreContrast(preference);
  applyContrastToDocument(more);
  if (updateSnapshot(preference, more)) notify();
  return true;
}

/**
 * Apply the stored preference to the document, for surfaces without the pre-paint script
 * (embeds, the Outlook add-in, the extension).
 * @returns {boolean} whether enhanced contrast is in effect
 */
export function applyStoredContrast() {
  const more = resolveIsMoreContrast(getStoredContrastPreference());
  applyContrastToDocument(more);
  return more;
}
