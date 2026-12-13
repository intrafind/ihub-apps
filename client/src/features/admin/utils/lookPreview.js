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
import {
  DERIVED_FILL_VARIABLES,
  buildThemeDeclarations
} from '../../../../../shared/theme/themeCss.js';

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

/** The `theme.lookSetBy` value of a Classic look the iHub 5.8 upgrade chose (V276). */
export const LOOK_SET_BY_MIGRATION = 'migration';

/**
 * Whether Theme & styles suggests the IntraFind look: the upgrade to iHub 5.8
 * put the install on Classic because of its custom CSS (`theme.lookSetBy:
 * 'migration'`, written by V276), and no admin has picked a look since. A
 * Classic look an admin chose gets no note.
 *
 * @param {Object|null|undefined} config - The draft `ui.json`
 * @returns {boolean}
 * @example
 * suggestsIntrafindLook({ theme: { look: 'classic', lookSetBy: 'migration' } }); // true
 * suggestsIntrafindLook({ theme: { look: 'classic' } });                         // false
 */
export function suggestsIntrafindLook(config) {
  const theme = config?.theme;
  return draftLook(theme) === 'classic' && theme?.lookSetBy === LOOK_SET_BY_MIGRATION;
}

/**
 * The draft configuration with another look. The admin's choice replaces one
 * the upgrade made, so `theme.lookSetBy` goes.
 *
 * @param {Object} config - The draft `ui.json`
 * @param {'intrafind'|'classic'} look
 * @returns {Object} a new configuration object; `config` is not changed
 */
export function withLook(config, look) {
  const { lookSetBy: _upgradeMarker, ...theme } = config?.theme || {};
  return { ...config, theme: { ...theme, look } };
}

/**
 * What an unset theme colour field shows in the IntraFind look, and why.
 *
 * - A dark Primary, Primary dark or Accent field without its own value shows
 *   the light value an admin set: dark mode uses it (`DARK_INHERITS_LIGHT`).
 * - Any other field without an applied value shows the IntraFind colour.
 *
 * "Without a value" follows the server (`isAppliedThemeValue`): the shipped
 * Classic value counts as not set, because every install stores it. So an
 * admin who types the Classic default (#4f46e5) in the IntraFind look keeps the
 * look's colour; `isClassicDefaultIgnored` tells the editor to say so. A field
 * the admin edits in this session shows what they typed, never the hint.
 *
 * @param {Object} options
 * @param {'intrafind'|'classic'} options.look - The draft look (`theme.look`; IntraFind when unset)
 * @param {'light'|'dark'} options.mode
 * @param {string} options.key - A `theme` colour key, e.g. `primaryColor`
 * @param {Object|null|undefined} options.theme - The draft `ui.json` `theme`
 * @param {boolean} [options.edited=false] - The admin changed this field in this session
 * @returns {{colour: string, source: 'look'|'light'}|null} null in Classic, or when the field shows its own value
 * @example
 * inheritedColourFor({ look: 'intrafind', mode: 'light', key: 'primaryColor', theme: {} });
 * // { colour: '#2e843d', source: 'look' }
 */
export function inheritedColourFor({ look, mode, key, theme, edited = false }) {
  if (look !== 'intrafind' || edited) return null;
  const value = mode === 'dark' ? theme?.darkMode?.[key] : theme?.[key];
  if (isAppliedThemeValue(mode, key, value)) return null;
  if (
    mode === 'dark' &&
    DARK_INHERITS_LIGHT.includes(key) &&
    isAppliedThemeValue('light', key, theme?.[key])
  ) {
    return { colour: String(theme[key]).trim(), source: 'light' };
  }
  const colour = INTRAFIND_THEME_DEFAULTS[mode]?.[key];
  return colour ? { colour, source: 'look' } : null;
}

/**
 * Whether a value the admin typed is the shipped Classic default, which the
 * IntraFind look does not apply (see `inheritedColourFor`).
 *
 * @param {'intrafind'|'classic'} look
 * @param {'light'|'dark'} mode
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isClassicDefaultIgnored(look, mode, key, value) {
  return (
    look === 'intrafind' &&
    typeof value === 'string' &&
    value.trim() !== '' &&
    !isCustomisedThemeValue(mode, key, value)
  );
}

/** Every `--ih-*` variable `/api/theme.css` can set: cleared on a preview box unless the draft sets it. */
const PREVIEW_IH_VARIABLES = [
  ...Object.values(THEME_KEY_VARIABLES),
  ...Object.values(DERIVED_FILL_VARIABLES).flatMap(derived => Object.keys(derived))
];

/**
 * The variables of a preview box for the draft theme, in one mode: exactly the
 * declarations `/api/theme.css` would make for it (`buildThemeDeclarations` in
 * shared/theme/themeCss.js), the derived ones (muted text, fills, borders,
 * primary ramp) included. Dark mode lays the dark rule over the light one, as
 * the page does. Every other `--ih-*` variable is `initial`, so nothing leaks
 * in from the theme the page has saved.
 *
 * @param {Object|null|undefined} theme - The draft `ui.json` `theme`
 * @param {'light'|'dark'} mode
 * @param {'intrafind'|'classic'} look - The look of the preview box: the
 *   derived shares are sized for it, as `/api/theme.css` sizes them for the
 *   look the page shows
 * @returns {Record<string, string>} an inline style object, e.g. `{ '--ih-primary': '#e30613', '--ih-bg': 'initial', … }`
 * @example
 * <div data-look="intrafind" style={previewThemeVariables(config.theme, 'light', 'intrafind')}>…</div>
 */
export function previewThemeVariables(theme, mode, look) {
  const light = theme && typeof theme === 'object' ? theme : {};
  const dark = light.darkMode && typeof light.darkMode === 'object' ? light.darkMode : {};
  const imported = importedThemeLayers(theme);
  const style = Object.fromEntries(PREVIEW_IH_VARIABLES.map(name => [name, 'initial']));
  const rules = [buildThemeDeclarations('light', light, light, look, imported.themeValues)];
  if (mode === 'dark') {
    rules.push(buildThemeDeclarations('dark', dark, light, look, imported.themeValues));
  }
  for (const declarations of rules) {
    for (const [name, value] of declarations) style[name] = value;
  }
  Object.assign(style, imported.allModes);
  if (mode === 'light') Object.assign(style, imported.light);
  return style;
}
