// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The look on the page: `<html data-look="intrafind|classic">`.
 *
 * The server resolves the look from the internal switch `features.intrafindLook`
 * and `ui.json` `theme.look` and sends it as `look` with `/api/configs/ui`
 * (shared/looks.js). The client writes it to `<html>` and caches it as `ih-look`,
 * so the inline script in `client/index.html` can set it before the first paint
 * of the next visit. Outside embed mode the cache is `localStorage`; in embed
 * mode it is the tab's `sessionStorage`, like the dark-mode preference
 * (themePreference.js). `tests/unit/client/theme-prepaint-sync.test.jsx` keeps
 * the inline copy in step with this module.
 *
 * @module utils/look
 */

import { FALLBACK_LOOK, parseLook, resolveLook } from '../../../shared/looks.js';
import { getSessionValue, isEmbedMode, setSessionValue } from './embedMode';

export { resolveLook };

/** Storage key of the cached look. */
export const LOOK_STORAGE_KEY = 'ih-look';

/**
 * The look a UI configuration asks for.
 * @param {{ look?: string }|null|undefined} uiConfig - The `/api/configs/ui` response
 * @returns {'intrafind'|'classic'} Classic when the response carries no valid look
 */
export function lookFromUiConfig(uiConfig) {
  return parseLook(uiConfig?.look) ?? FALLBACK_LOOK;
}

/**
 * The cached look of the last visit.
 * @returns {'intrafind'|'classic'|null} null when nothing valid is cached
 */
export function getStoredLook() {
  try {
    const stored = isEmbedMode()
      ? getSessionValue(LOOK_STORAGE_KEY)
      : localStorage.getItem(LOOK_STORAGE_KEY);
    return parseLook(stored);
  } catch {
    return null;
  }
}

/**
 * Cache the look where {@link getStoredLook} and the pre-paint script read it.
 * @param {'intrafind'|'classic'} look
 */
export function storeLook(look) {
  if (isEmbedMode()) {
    setSessionValue(LOOK_STORAGE_KEY, look);
    return;
  }
  try {
    localStorage.setItem(LOOK_STORAGE_KEY, look);
  } catch {
    // localStorage may be unavailable; the next visit starts Classic until the config loads.
  }
}

/**
 * Write a look to an element, `<html>` by default.
 * @param {'intrafind'|'classic'} look
 * @param {HTMLElement} [element]
 */
export function applyLookToDocument(look, element) {
  if (typeof document === 'undefined') return;
  (element || document.documentElement).setAttribute('data-look', parseLook(look) ?? FALLBACK_LOOK);
}

/**
 * Apply the look of a UI configuration to `<html>` and cache it.
 *
 * @param {{ look?: string }|null|undefined} uiConfig - The `/api/configs/ui` response
 * @returns {'intrafind'|'classic'} the look applied
 * @example
 * const uiConfig = await fetchUIConfig();
 * applyLookFromUiConfig(uiConfig);
 */
export function applyLookFromUiConfig(uiConfig) {
  const look = lookFromUiConfig(uiConfig);
  applyLookToDocument(look);
  storeLook(look);
  return look;
}
