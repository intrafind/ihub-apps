// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the IntraFind look migration does to one `ui.json` (#4223). Not a
 * migration itself: `V276__intrafind_look.js` ("iHub 6", #4229) calls
 * {@link migrateUiToIntrafindLook}, and `server/defaults/config/ui.json` holds
 * its result on the 5.x defaults.
 *
 * Like the other files in `support/`, this is a snapshot: it imports nothing,
 * so the migration stays reproducible when application code changes later.
 * The stock values below are those of `shared/theme/themeDefaults.js` and
 * `server/defaults/config/ui.json` before the IntraFind look.
 *
 * The rules (concepts/ifinder-design-alignment/README.md, "What the migration
 * does with existing installs"):
 *
 * | The install has…                         | The function does |
 * |------------------------------------------|-------------------|
 * | stock theme values                       | removes them, so the look supplies its own |
 * | theme colours an admin changed           | keeps them |
 * | a changed `header.defaultColor`          | copies it into `theme.primaryColor` while that is still stock (a safe colour only; the stock primary goes to `cssVariables['ih-primary']`) |
 * | custom CSS (`customStyles.css`, more than comments), no look | keeps it, sets `theme.look` to `classic` and `theme.lookSetBy` to `migration` |
 * | nothing of the above                     | leaves `theme.look` unset: the IntraFind look |
 *
 * A look an admin chose (`theme.look: 'classic'` or `'intrafind'`, as nightly
 * and demo installs could) is kept, with or without custom CSS.
 * `server/defaults/config/ui.json` ships no `theme.look`, and a missing look
 * means IntraFind (`resolveLook()` in shared/looks.js).
 *
 * `theme.lookSetBy: 'migration'` marks a Classic look this function chose, so
 * Theme & styles can say why the install is on Classic. The Style Editor drops
 * the marker when an admin picks a look.
 *
 * @module migrations/support/intrafindLookMigration
 */

/** The stock `theme.*` values per mode (shared/theme/themeDefaults.js, frozen copy). */
export const STOCK_THEME = Object.freeze({
  light: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#f5f7f8',
    surfaceColor: '#ffffff',
    textColor: '#1a1a2e',
    textMutedColor: '#6b7280'
  }),
  dark: Object.freeze({
    primaryColor: '#4f46e5',
    primaryDark: '#4338ca',
    accentColor: '#10b981',
    backgroundColor: '#1a1a2e',
    surfaceColor: '#16213e',
    textColor: '#f5f5f5',
    textMutedColor: '#a0a0a0'
  })
});

/** The stock header colour, IntraFind navy. */
export const STOCK_HEADER_COLOR = 'rgb(0, 53, 87)';

/**
 * @typedef {Object} MigrationAction
 * @property {'removed-stock'|'kept-custom'|'header-to-primary'|'header-to-css-variable'|'skipped-header-colour'|'look-classic'} type
 * @property {string} path - The `ui.json` path the action concerns, e.g. `theme.primaryColor`
 * @property {string} [value] - The value written (for `header-to-primary`, `look-classic`)
 */

/**
 * A colour as lowercase `#rrggbb` when it is a hex or an opaque `rgb()`
 * colour (comma or space syntax, optional alpha of 1), else its trimmed
 * lowercase text with the spaces around `,`, `/` and parentheses removed and
 * other runs of spaces collapsed. Two spellings of one colour compare equal:
 * `rgb(0, 53, 87)`, `rgb(0 53 87)`, `rgb(0 53 87 / 100%)` and `#003557`.
 *
 * @param {unknown} value
 * @returns {string} '' for a non-string or empty value
 */
export function canonicalColour(value) {
  if (typeof value !== 'string') return '';
  const text = value
    .trim()
    .toLowerCase()
    .replaceAll(/\s*([,()/])\s*/g, '$1')
    .replaceAll(/\s+/g, ' ');
  if (!text) return '';
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map(d => d + d).join('') : hex[1];
    return `#${digits}`;
  }
  const rgb = /^rgba?\((\d{1,3})[, ](\d{1,3})[, ](\d{1,3})(?:[,/](1|1\.0+|100%))?\)$/.exec(text);
  if (rgb) {
    const channels = rgb.slice(1, 4).map(Number);
    if (channels.every(c => c <= 255)) {
      return `#${channels.map(c => c.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return text;
}

/**
 * Whether a header colour is safe to copy into `theme.primaryColor`: a hex
 * colour, a named colour, or one `rgb()`/`hsl()` function of numbers. A
 * frozen, self-contained subset of `isSafeCssColor()` (shared/theme/contrast.js),
 * so this snapshot imports nothing.
 *
 * @param {string} canonical - From {@link canonicalColour}
 * @returns {boolean}
 */
export function isCopyableColour(canonical) {
  if (/^#[0-9a-f]{6}$/.test(canonical)) return true;
  if (/^[a-z]{3,20}$/.test(canonical))
    return !['inherit', 'initial', 'unset', 'currentcolor'].includes(canonical);
  return /^(rgba?|hsla?)\([0-9.,% /deg]+\)$/.test(canonical);
}

/** Whether `value` is set and differs from `stock`. */
const isChanged = (value, stock) =>
  canonicalColour(value) !== '' && canonicalColour(value) !== canonicalColour(stock);

/** Whether `value` is a plain object. */
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Removes the stock values of one mode from a theme object, recording what it
 * removes and keeps.
 *
 * @param {Object} values - `theme` or `theme.darkMode` (changed in place)
 * @param {'light'|'dark'} mode
 * @param {string} prefix - `theme` or `theme.darkMode`
 * @param {MigrationAction[]} actions
 */
function removeStockValues(values, mode, prefix, actions) {
  for (const [key, stock] of Object.entries(STOCK_THEME[mode])) {
    if (!Object.hasOwn(values, key)) continue;
    const path = `${prefix}.${key}`;
    if (isChanged(values[key], stock)) {
      actions.push({ type: 'kept-custom', path });
    } else {
      delete values[key];
      actions.push({ type: 'removed-stock', path });
    }
  }
}

/**
 * Whether custom CSS holds anything but comments and white space. CSS that
 * only holds comments (`/* todo *\/`) changes nothing on screen, so it does not
 * keep an install on Classic. An unclosed comment runs to the end, as in CSS.
 *
 * @param {unknown} css - `customStyles.css`
 * @returns {boolean}
 * @example
 * hasCustomCss('/* todo *\/'); // false
 * hasCustomCss('/* brand *\/ header { color: red; }'); // true
 */
export function hasCustomCss(css) {
  if (typeof css !== 'string') return false;
  return css.replaceAll(/\/\*[\s\S]*?(?:\*\/|$)/g, '').trim() !== '';
}

/**
 * Moves a `ui.json` to the IntraFind look, keeping what an admin customised.
 * Pure and idempotent: the input is not changed, and a second run returns an
 * equal object with no `removed-stock`, `header-to-primary` or `look-classic`
 * action.
 *
 * @param {Object} uiConfig - The stored `ui.json`
 * @returns {{ config: Object, actions: MigrationAction[] }} the new `ui.json` and what was done
 * @example
 * const { config, actions } = migrateUiToIntrafindLook(await ctx.readJson('config/ui.json'));
 * if (actions.some(a => a.type !== 'kept-custom')) await ctx.writeJson('config/ui.json', config);
 */
export function migrateUiToIntrafindLook(uiConfig) {
  if (!isObject(uiConfig)) return { config: uiConfig, actions: [] };
  const config = structuredClone(uiConfig);
  const actions = [];

  const theme = isObject(config.theme) ? config.theme : {};
  // Read before the stock values go: whether the admin changed the primary.
  const primaryChanged = isChanged(theme.primaryColor, STOCK_THEME.light.primaryColor);
  removeStockValues(theme, 'light', 'theme', actions);
  if (isObject(theme.darkMode)) {
    removeStockValues(theme.darkMode, 'dark', 'theme.darkMode', actions);
    if (Object.keys(theme.darkMode).length === 0) delete theme.darkMode;
  }

  // Custom CSS was written for the Classic look; keep the install on it.
  const lookChosen = theme.look === 'classic' || theme.look === 'intrafind';
  if (hasCustomCss(config.customStyles?.css) && !lookChosen) {
    theme.look = 'classic';
    theme.lookSetBy = 'migration';
    actions.push({ type: 'look-classic', path: 'theme.look', value: 'classic' });
  }

  // The header colour was the only colour that took effect before the token
  // layer. A changed one is the customer's brand: it becomes the primary.
  // Not on Classic: there the header colour only ever coloured the header,
  // and the buttons, links and focus rings keep the earlier indigo.
  const headerColour = config.header?.defaultColor;
  if (isChanged(headerColour, STOCK_HEADER_COLOR) && !primaryChanged && theme.look !== 'classic') {
    const canonical = canonicalColour(headerColour);
    if (!isCopyableColour(canonical)) {
      actions.push({ type: 'skipped-header-colour', path: 'header.defaultColor' });
    } else if (canonical === canonicalColour(STOCK_THEME.light.primaryColor)) {
      // The stock primary as `primaryColor` would mean "not customised", and
      // the look's colour would show. Keep the brand through the CSS variable
      // the primary token reads, which a second run sees and leaves alone.
      const variables = isObject(theme.cssVariables) ? theme.cssVariables : {};
      if (!Object.hasOwn(variables, 'ih-primary') && !Object.hasOwn(variables, '--ih-primary')) {
        theme.cssVariables = { ...variables, 'ih-primary': canonical };
        actions.push({
          type: 'header-to-css-variable',
          path: 'theme.cssVariables.ih-primary',
          value: canonical
        });
      }
    } else {
      theme.primaryColor = canonical;
      actions.push({ type: 'header-to-primary', path: 'theme.primaryColor', value: canonical });
    }
  }

  if (Object.keys(theme).length > 0 || isObject(config.theme)) config.theme = theme;
  return { config, actions };
}
