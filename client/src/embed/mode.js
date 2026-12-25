// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parseModeParam, setThemePreference } from '../utils/themePreference';

/**
 * Applies the element's `mode` attribute (`light`, `dark`, `auto` or `family`),
 * like the `mode` URL parameter outside embed mode: it is saved like a click on
 * the dark-mode toggle, so the app keeps it while it runs. `family`, iHub's
 * hosted mode, is the light scheme here; the element keeps iHub's own layout.
 * Without the attribute, or with another value, the saved choice stays.
 *
 * @param {string|null} value - the attribute's value
 * @returns {'auto'|'light'|'dark'|null} the scheme applied, or null
 */
export function applyModeAttribute(value) {
  const mode = parseModeParam(value);
  if (mode) setThemePreference(mode);
  return mode;
}
