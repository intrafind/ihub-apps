// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder theme import of Admin → UI Customization → Theme & styles, as
 * pure helpers for the `IfinderThemeImport` component: read a file, prepare the
 * import in the browser, and put it into (or take it out of) the draft `ui.json`.
 *
 * The parsing, validation, mapping and contrast guard live in
 * `shared/theme/ifinderThemeImport.js`, shared with the server's checks.
 *
 * @module features/admin/utils/ifinderImport
 */

import {
  IMPORT_SOURCE_FILE,
  MAX_THEME_FILE_BYTES,
  importIfinderTheme
} from '../../../../../shared/theme/ifinderThemeImport.js';
import { IMPORTED_THEME_KEYS } from '../../../../../shared/theme/importedTheme.js';
import { isAppliedThemeValue } from '../../../../../shared/theme/themeValidation.js';

export { MAX_THEME_FILE_BYTES };

/** The file types the upload accepts. */
export const THEME_FILE_ACCEPT = '.scss,.css,text/css,text/x-scss';

/**
 * The browser's own check of a CSS value, or undefined where `CSS.supports`
 * does not exist (tests, old browsers): the structural checks still apply.
 * @returns {((property: string, value: string) => boolean)|undefined}
 */
function browserCssSupports() {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return undefined;
  return (property, value) => CSS.supports(property, value);
}

/**
 * Prepares an import from the text of a theme file, with the browser's CSS
 * check. The contrast guard checks both looks, as the server does on save,
 * so a later change of the look cannot make the save fail.
 *
 * @param {string} text - The pasted or uploaded file
 * @returns {import('../../../../../shared/theme/ifinderThemeImport.js').IfinderImportResult|{ error: 'too-large' }}
 */
export function prepareIfinderImport(text) {
  try {
    return importIfinderTheme(text, { cssSupports: browserCssSupports() });
  } catch (error) {
    if (error instanceof RangeError) return { error: 'too-large' };
    throw error;
  }
}

/**
 * Whether a chosen file can be read: a .scss or .css name and at most 512 KB.
 *
 * @param {{ name: string, size: number }} file
 * @returns {null|'too-large'|'wrong-type'} null when the file is fine, else why not
 */
export function checkThemeFile(file) {
  if (!/\.(s?css)$/i.test(file?.name || '')) return 'wrong-type';
  if (file.size > MAX_THEME_FILE_BYTES) return 'too-large';
  return null;
}

/**
 * The draft configuration with an imported theme. A file import replaces
 * synced values, so it also switches the iFinder sync off: otherwise the next
 * sync would replace the file's values again.
 *
 * @param {Object} config - The draft `ui.json`
 * @param {Record<string, string>} tokens - The iHub tokens to store (after the contrast guard)
 * @param {Date} [now] - The time of the import
 * @returns {Object} a new configuration; `config` is not changed
 */
export function withImportedTheme(config, tokens, now = new Date()) {
  const theme = {
    ...(config?.theme || {}),
    imported: { source: IMPORT_SOURCE_FILE, importedAt: now.toISOString(), tokens: { ...tokens } }
  };
  if (theme.sync?.enabled === true) theme.sync = { ...theme.sync, enabled: false };
  return { ...config, theme };
}

/**
 * The draft configuration without an imported theme, from a file or synced.
 *
 * Sets `theme.imported` to `null`: the save sends it, and the server removes
 * the stored import. A save without `theme.imported` keeps colours synced from
 * iFinder, so a form opened before a sync does not delete them.
 *
 * @param {Object} config - The draft `ui.json`
 * @returns {Object} a new configuration
 */
export function withoutImportedTheme(config) {
  return { ...config, theme: { ...(config?.theme || {}), imported: null } };
}

/**
 * The configuration as stored after a save: without the `theme.imported: null`
 * that asked to remove the import. Kept in the draft, it would remove colours
 * synced later with the next save.
 *
 * @param {Object|null} config - A saved or draft `ui.json`
 * @returns {Object|null} `config` itself when it has no such marker, else a new configuration
 */
export function withoutImportRemoval(config) {
  if (config?.theme?.imported !== null) return config;
  const theme = { ...config.theme };
  delete theme.imported;
  return { ...config, theme };
}

/**
 * The `theme.*` colours the admin changed (to a valid colour) that win over imported tokens, so
 * the editor can say that the import does not change them.
 *
 * @param {Object|null|undefined} theme - The draft `ui.json` `theme`
 * @param {Record<string, string>} tokens - The imported iHub tokens
 * @returns {string[]} theme keys, e.g. `['primaryColor']`
 */
export function themeColoursOverridingImport(theme, tokens) {
  return Object.entries(IMPORTED_THEME_KEYS)
    .filter(([token]) => Object.hasOwn(tokens || {}, token))
    .map(([, key]) => key)
    .filter(key => isAppliedThemeValue('light', key, theme?.[key]));
}
