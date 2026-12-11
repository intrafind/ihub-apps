// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The look picker and the theme preview in Admin → UI Customization → Theme &
 * styles: which look the draft configuration asks for, and how a preview box
 * shows the draft colours on top of a look.
 *
 * A preview box carries `data-look` (and `data-theme="dark"` for dark mode), so
 * the token values of that look apply inside it (client/src/styles/tokens.css,
 * looks/intrafind.css). The draft's own colours go in as `--ih-*` variables on
 * the box, exactly as `/api/theme.css` sets them for the page: a value an admin
 * changed, or `initial` so the look's default shows. An imported iFinder theme
 * (`theme.imported`) joins in the same way as on the page
 * (`shared/theme/importedTheme.js`).
 *
 * @module features/admin/utils/lookPreview
 */

import {
  DEFAULT_LOOK,
  INTRAFIND_THEME_DEFAULTS,
  LOOKS,
  parseLook
} from '../../../../../shared/looks.js';
import {
  DARK_INHERITS_LIGHT,
  THEME_KEY_VARIABLES,
  isCustomisedThemeValue
} from '../../../../../shared/theme/themeDefaults.js';
import { isAppliedThemeValue } from '../../../../../shared/theme/themeValidation.js';
import { importedThemeLayers } from '../../../../../shared/theme/importedTheme.js';

export { LOOKS };

/**
 * The look the draft configuration asks for. A missing `theme.look` means
 * IntraFind, as on the server.
 *
 * @param {{ look?: string }|null|undefined} theme - The draft `ui.json` `theme`
 * @returns {'intrafind'|'classic'}
 */
export function draftLook(theme) {
  return parseLook(theme?.look) ?? DEFAULT_LOOK;
}

/**
 * The draft configuration with another look.
 *
 * @param {Object} config - The draft `ui.json`
 * @param {'intrafind'|'classic'} look
 * @returns {Object} a new configuration object; `config` is not changed
 */
export function withLook(config, look) {
  return { ...config, theme: { ...(config?.theme || {}), look } };
}

/**
 * The colour a theme field shows on screen while the admin has not changed it,
 * when that differs from the shipped value: the IntraFind look's own colour.
 *
 * @param {'intrafind'|'classic'} look - The draft look (Classic when the switch is off)
 * @param {'light'|'dark'} mode
 * @param {string} key - A `theme` colour key, e.g. `primaryColor`
 * @param {unknown} value - The configured value (`theme[key]` or `theme.darkMode[key]`)
 * @returns {string|null} the look's colour, or null when the field shows its own value
 * @example
 * lookColourFor('intrafind', 'light', 'primaryColor', '#4f46e5'); // '#2e843d'
 * lookColourFor('intrafind', 'light', 'primaryColor', '#e30613'); // null
 */
export function lookColourFor(look, mode, key, value) {
  if (look !== 'intrafind' || isCustomisedThemeValue(mode, key, value)) return null;
  return INTRAFIND_THEME_DEFAULTS[mode]?.[key] ?? null;
}

/**
 * The `--ih-*` variables of a preview box for the draft theme, in one mode:
 * the values `/api/theme.css` would apply (changed and a valid colour).
 *
 * @param {Object|null|undefined} theme - The draft `ui.json` `theme`
 * @param {'light'|'dark'} mode
 * @returns {Record<string, string>} an inline style object, e.g. `{ '--ih-primary': '#e30613', '--ih-bg': 'initial', … }`
 * @example
 * <div data-look="intrafind" style={previewThemeVariables(config.theme, 'light')}>…</div>
 */
export function previewThemeVariables(theme, mode) {
  const values = mode === 'dark' ? theme?.darkMode || {} : theme || {};
  const imported = importedThemeLayers(theme);
  const style = {};
  for (const [key, variable] of Object.entries(THEME_KEY_VARIABLES)) {
    let value = isAppliedThemeValue(mode, key, values[key]) ? values[key] : null;
    if (!value && mode === 'light') value = imported.themeValues[key] || null;
    if (!value && mode === 'dark' && DARK_INHERITS_LIGHT.includes(key)) {
      value = isAppliedThemeValue('light', key, theme?.[key])
        ? theme[key]
        : imported.themeValues[key] || null;
    }
    style[variable] = value || 'initial';
  }
  Object.assign(style, imported.allModes);
  if (mode === 'light') Object.assign(style, imported.light);
  return style;
}
